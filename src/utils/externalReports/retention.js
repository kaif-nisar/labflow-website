import mongoose from "mongoose";
import { ExternalReportAttachment } from "../../models/externalReportAttachment.model.js";
import { DataRetentionLog } from "../../models/dataRetention.model.js";
import {
    DAY_MS,
    HARD_LIMITS,
    SIXTY_DAYS_MS,
    getExternalReportLimits,
} from "../../config/externalReports.config.js";
import {
    deleteLocalFile,
    listExternalReportStorageEntries,
} from "../localStorage.js";

/**
 * Delete a single claimed or target attachment's backing storage and transition
 * the metadata document to `deleted` (preserving minimal audit tombstone) or
 * `delete_failed` with exponential retry backoff.
 */
export async function deleteAttachmentStorageAndRecord(
    attachmentDoc,
    {
        reason = "expired",
        storageDeleter = deleteLocalFile,
        now = new Date(),
    } = {}
) {
    if (!attachmentDoc?._id) {
        return { ok: false, bytesFreed: 0, error: "Missing attachment document" };
    }

    const limits = getExternalReportLimits();
    const currentBytes = Number(attachmentDoc.storage?.bytes || 0);
    const publicId = attachmentDoc.storage?.publicId;

    try {
        if (publicId) {
            const delResult = await storageDeleter(publicId, {
                resourceType: attachmentDoc.storage?.resourceType || "raw",
                deliveryType: attachmentDoc.storage?.deliveryType || "authenticated",
            });

            const statusStr = String(delResult?.result || "").toLowerCase();
            if (statusStr !== "ok" && statusStr !== "not found") {
                throw new Error(`Unexpected storage delete result: ${JSON.stringify(delResult)}`);
            }
        }

        await ExternalReportAttachment.findByIdAndUpdate(attachmentDoc._id, {
            $set: {
                status: "deleted",
                deletedAt: now,
                deleteLeaseUntil: null,
                nextRetryAt: null,
                lastDeleteError: "",
                deleteReason: reason,
                bytesFreed: currentBytes,
                "storage.bytes": 0,
                notes: "",
                testNames: [],
            },
        });

        return { ok: true, bytesFreed: currentBytes, error: "" };
    } catch (error) {
        const message = String(error?.message || error || "Storage delete failed").slice(0, 400);
        const attempts = Number(attachmentDoc.deleteAttempts || 0) + 1;
        const backoffMs = Math.min(
            limits.retryBackoffMaxMs,
            limits.retryBackoffBaseMs * Math.pow(2, Math.max(0, attempts - 1))
        );
        const nextRetryAt = new Date(now.getTime() + backoffMs);

        await ExternalReportAttachment.findByIdAndUpdate(attachmentDoc._id, {
            $set: {
                status: "delete_failed",
                deleteLeaseUntil: null,
                lastDeleteError: message,
                nextRetryAt,
            },
            $inc: { deleteAttempts: 1 },
        });

        return { ok: false, bytesFreed: 0, error: message };
    }
}

/**
 * Trigger immediate deletion of an expired active attachment (read-time enforcement).
 */
export async function claimAndDeleteExpiredAttachment(attachmentId, options = {}) {
    const now = options.now instanceof Date ? options.now : new Date();
    const limits = getExternalReportLimits();
    const leaseUntil = new Date(now.getTime() + limits.deleteLeaseMs);

    const claimed = await ExternalReportAttachment.findOneAndUpdate(
        {
            _id: attachmentId,
            expiresAt: { $lte: now },
            status: { $in: ["active", "delete_failed"] },
        },
        {
            $set: {
                status: "deleting",
                deleteLeaseUntil: leaseUntil,
            },
        },
        { new: true }
    );

    if (!claimed) {
        return null;
    }

    return deleteAttachmentStorageAndRecord(claimed, {
        reason: options.reason || "expired_on_read",
        storageDeleter: options.storageDeleter || deleteLocalFile,
        now,
    });
}

/**
 * Hourly strict-TTL expiry sweeper. PM2-safe via atomic per-doc lease claim.
 */
export async function runExpiredExternalReportsSweep({
    now = new Date(),
    storageDeleter = deleteLocalFile,
    batchSize = HARD_LIMITS.SWEEP_BATCH_SIZE,
    timeBudgetMs = HARD_LIMITS.SWEEP_TIME_BUDGET_MS,
    recordRetentionLog = true,
} = {}) {
    const startedAt = Date.now();
    const limits = getExternalReportLimits();
    const leaseUntil = new Date(now.getTime() + limits.deleteLeaseMs);

    let claimedCount = 0;
    let deletedCount = 0;
    let failedCount = 0;
    let bytesFreed = 0;

    const deletedItemsLog = [];

    while (claimedCount < batchSize && Date.now() - startedAt < timeBudgetMs) {
        const claimed = await ExternalReportAttachment.findOneAndUpdate(
            {
                expiresAt: { $lte: now },
                $or: [
                    { status: "active" },
                    {
                        status: "delete_failed",
                        $or: [{ nextRetryAt: null }, { nextRetryAt: { $lte: now } }],
                    },
                    {
                        status: "deleting",
                        deleteLeaseUntil: { $lte: now },
                    },
                ],
            },
            {
                $set: {
                    status: "deleting",
                    deleteLeaseUntil: leaseUntil,
                },
            },
            { sort: { expiresAt: 1 }, new: true }
        );

        if (!claimed) {
            break;
        }

        claimedCount += 1;
        const outcome = await deleteAttachmentStorageAndRecord(claimed, {
            reason: "expired_60d",
            storageDeleter,
            now,
        });

        if (outcome.ok) {
            deletedCount += 1;
            bytesFreed += outcome.bytesFreed;
        } else {
            failedCount += 1;
        }

        if (deletedItemsLog.length < 200) {
            deletedItemsLog.push({
                bookingId: String(claimed.bookingId || claimed._id),
                createdAt: claimed.uploadedAt || null,
                status: outcome.ok ? "deleted" : "delete_failed",
                category: "external_report_60d_ttl",
                eligible: true,
                reason: outcome.ok
                    ? `Auto-deleted after 60-day expiry (${claimed.displayLabel || "attachment"})`
                    : `Retry scheduled: ${outcome.error}`.slice(0, 280),
            });
        }
    }

    const durationMs = Date.now() - startedAt;
    console.log(
        `[external-report-sweep] claimed=${claimedCount} deleted=${deletedCount} failed=${failedCount} bytesFreed=${bytesFreed} durationMs=${durationMs}`
    );

    if (recordRetentionLog && (claimedCount > 0 || failedCount > 0)) {
        try {
            await DataRetentionLog.create({
                runId: new mongoose.Types.ObjectId(),
                kind: "external_reports",
                mode: "execute",
                tenantId: null,
                tenantName: "External reports (60d TTL)",
                items: deletedItemsLog,
                counts: {
                    claimed: claimedCount,
                    deleted: deletedCount,
                    failed: failedCount,
                    durationMs,
                },
                bytes: bytesFreed,
                expireAt: new Date(Date.now() + 90 * DAY_MS),
            });
        } catch (err) {
            console.warn("[external-report-sweep] Failed to write DataRetentionLog:", err?.message || err);
        }
    }

    return { claimed: claimedCount, deleted: deletedCount, failed: failedCount, bytesFreed, durationMs };
}

/**
 * Aggregate global and per-tenant external attachment storage + expiring soon +
 * persistent delete failures for the Admin Data Retention view.
 */
export async function getExternalReportRetentionOverview(now = new Date()) {
    const limits = getExternalReportLimits();
    const soonDate = new Date(now.getTime() + limits.expiringSoonDays * DAY_MS);
    const criticalDate = new Date(now.getTime() + limits.criticalExpiringDays * DAY_MS);

    const [perTenantAgg, statusCounts, failedDocs, recentSweeps] = await Promise.all([
        ExternalReportAttachment.aggregate([
            { $match: { status: "active", expiresAt: { $gt: now } } },
            {
                $group: {
                    _id: "$tenantId",
                    activeCount: { $sum: 1 },
                    activeBytes: { $sum: { $ifNull: ["$storage.bytes", 0] } },
                    expiringSoonCount: {
                        $sum: { $cond: [{ $lte: ["$expiresAt", soonDate] }, 1, 0] },
                    },
                    criticalExpiringCount: {
                        $sum: { $cond: [{ $lte: ["$expiresAt", criticalDate] }, 1, 0] },
                    },
                },
            },
            { $sort: { activeBytes: -1 } },
        ]),
        ExternalReportAttachment.aggregate([
            { $group: { _id: "$status", count: { $sum: 1 } } },
        ]),
        ExternalReportAttachment.find({ status: "delete_failed" })
            .sort({ updatedAt: -1 })
            .limit(25)
            .select("tenantId bookingId displayLabel deleteAttempts lastDeleteError nextRetryAt expiresAt")
            .lean(),
        DataRetentionLog.find({ kind: "external_reports" })
            .sort({ createdAt: -1 })
            .limit(5)
            .select("counts bytes createdAt items")
            .lean(),
    ]);

    const statusMap = new Map(statusCounts.map((s) => [s._id, Number(s.count || 0)]));
    let activeCount = 0;
    let activeBytes = 0;
    let expiringSoonCount = 0;
    let criticalExpiringCount = 0;

    const perTenant = perTenantAgg.map((t) => {
        activeCount += Number(t.activeCount || 0);
        activeBytes += Number(t.activeBytes || 0);
        expiringSoonCount += Number(t.expiringSoonCount || 0);
        criticalExpiringCount += Number(t.criticalExpiringCount || 0);
        return {
            tenantId: t._id ? String(t._id) : "",
            activeCount: Number(t.activeCount || 0),
            activeBytes: Number(t.activeBytes || 0),
            quotaBytes: limits.maxTenantActiveBytes,
            expiringSoonCount: Number(t.expiringSoonCount || 0),
            criticalExpiringCount: Number(t.criticalExpiringCount || 0),
        };
    });

    return {
        summary: {
            activeCount,
            activeBytes,
            tenantQuotaBytes: limits.maxTenantActiveBytes,
            expiringSoonCount,
            criticalExpiringCount,
            failedDeleteCount: statusMap.get("delete_failed") || 0,
            deletingCount: statusMap.get("deleting") || 0,
            deletedAuditCount: statusMap.get("deleted") || 0,
        },
        perTenant,
        failedDeletes: failedDocs,
        recentSweeps,
    };
}

function parseExpiryTagDate(tags = []) {
    for (const tag of tags) {
        const match = /^exp-(\d{4}-\d{2}-\d{2})$/i.exec(String(tag || "").trim());
        if (match) {
            const parsed = new Date(`${match[1]}T23:59:59.999Z`);
            if (!Number.isNaN(parsed.getTime())) {
                return parsed;
            }
        }
    }
    return null;
}

/**
 * Daily orphan & overdue storage sweeper across Cloudinary and local disk.
 * Deletes any stored file under external-reports/ that either exceeded 60 days
 * OR has no active/deleting DB record (past the in-flight upload grace window).
 */
export async function runExternalReportOrphanSweep({
    now = new Date(),
    listEntriesFn = listExternalReportStorageEntries,
    storageDeleter = deleteLocalFile,
    graceMs,
} = {}) {
    const startedAt = Date.now();
    const limits = getExternalReportLimits();
    const effectiveGraceMs = Number.isFinite(graceMs) ? graceMs : limits.orphanGraceMs;

    const entries = await listEntriesFn();
    if (!Array.isArray(entries) || entries.length === 0) {
        console.log("[external-report-orphan-sweep] scanned=0 orphanedDeleted=0 expiredTagDeleted=0 failed=0 bytesFreed=0");
        return { scanned: 0, orphanedDeleted: 0, expiredTagDeleted: 0, failed: 0, bytesFreed: 0 };
    }

    const publicIds = entries.map((e) => e.publicId).filter(Boolean);
    const activeRecords = await ExternalReportAttachment.find({
        "storage.publicId": { $in: publicIds },
        status: { $in: ["active", "deleting"] },
    })
        .select("storage.publicId expiresAt")
        .lean();

    const activeMap = new Map(activeRecords.map((doc) => [doc.storage.publicId, doc]));

    let orphanedDeleted = 0;
    let expiredTagDeleted = 0;
    let failed = 0;
    let bytesFreed = 0;

    for (const entry of entries) {
        const activeDoc = activeMap.get(entry.publicId);
        const createdAtMs = entry.createdAt ? new Date(entry.createdAt).getTime() : 0;
        const ageMs = createdAtMs > 0 ? now.getTime() - createdAtMs : 0;
        const tagExpDate = parseExpiryTagDate(entry.tags);

        const isOverSixtyDays =
            ageMs > SIXTY_DAYS_MS ||
            (tagExpDate && now.getTime() - tagExpDate.getTime() > 24 * 60 * 60 * 1000) ||
            (activeDoc?.expiresAt && new Date(activeDoc.expiresAt).getTime() <= now.getTime());

        const isOrphanPastGrace = !activeDoc && ageMs >= effectiveGraceMs;

        if (!isOverSixtyDays && !isOrphanPastGrace) {
            continue;
        }

        try {
            const res = await storageDeleter(entry.publicId, {
                resourceType: entry.resourceType || "raw",
                deliveryType: entry.deliveryType || "authenticated",
            });
            const statusStr = String(res?.result || "").toLowerCase();
            if (statusStr !== "ok" && statusStr !== "not found") {
                throw new Error(`Unexpected result: ${JSON.stringify(res)}`);
            }
            bytesFreed += Number(entry.bytes || 0);
            if (isOverSixtyDays) {
                expiredTagDeleted += 1;
            } else {
                orphanedDeleted += 1;
            }
            if (activeDoc) {
                await ExternalReportAttachment.updateOne(
                    { _id: activeDoc._id },
                    {
                        $set: {
                            status: "deleted",
                            deletedAt: now,
                            deleteReason: "orphan_or_overdue_sweep",
                            bytesFreed: Number(entry.bytes || 0),
                            "storage.bytes": 0,
                        },
                    }
                );
            }
        } catch {
            failed += 1;
        }
    }

    console.log(
        `[external-report-orphan-sweep] scanned=${entries.length} orphanedDeleted=${orphanedDeleted} expiredTagDeleted=${expiredTagDeleted} failed=${failed} bytesFreed=${bytesFreed}`
    );

    return {
        scanned: entries.length,
        orphanedDeleted,
        expiredTagDeleted,
        failed,
        bytesFreed,
        durationMs: Date.now() - startedAt,
    };
}

/**
 * Cascade delete every external attachment tied to one or more deleted/purged bookings.
 */
export async function purgeExternalAttachmentsForBookings({
    tenantId,
    bookingIds = [],
    bookingObjectIds = [],
    reason = "booking_deleted",
    storageDeleter = deleteLocalFile,
} = {}) {
    const orClauses = [];
    if (Array.isArray(bookingIds) && bookingIds.length > 0) {
        orClauses.push({ bookingId: { $in: bookingIds.map(String) } });
    }
    if (Array.isArray(bookingObjectIds) && bookingObjectIds.length > 0) {
        orClauses.push({ bookingObjectId: { $in: bookingObjectIds } });
    }
    if (orClauses.length === 0) {
        return { purged: 0, failed: 0, bytesFreed: 0 };
    }

    const filter = {
        ...(tenantId ? { tenantId } : {}),
        status: { $in: ["active", "delete_failed", "deleting"] },
        $or: orClauses,
    };

    const docs = await ExternalReportAttachment.find(filter).lean();
    let purged = 0;
    let failed = 0;
    let bytesFreed = 0;

    for (const doc of docs) {
        const res = await deleteAttachmentStorageAndRecord(doc, {
            reason,
            storageDeleter,
            now: new Date(),
        });
        if (res.ok) {
            purged += 1;
            bytesFreed += res.bytesFreed;
        } else {
            failed += 1;
        }
    }

    return { purged, failed, bytesFreed };
}

import mongoose from "mongoose";
import { ExternalReportAttachment } from "../../models/externalReportAttachment.model.js";
import {
    HARD_LIMITS,
    computeDaysLeft,
    getExternalReportLimits,
} from "../../config/externalReports.config.js";
import { readExternalReportBuffer } from "../localStorage.js";
import { createZip } from "../zipStore.js";
import {
    buildCombinedReportFilename,
    mergePdfBuffers,
    transformExternalPdfBuffer,
} from "./pdfComposer.js";
import { loadTenantSafeAreaMm } from "./safeArea.js";
import { sanitizeFilenameSegment } from "./validation.js";
import { claimAndDeleteExpiredAttachment } from "./retention.js";
import {
    enforceExternalReportDownloadGates,
    resolveBookingForExternalReport,
} from "./bookingAccess.js";

export function serializeExternalAttachment(doc, { now = new Date() } = {}) {
    if (!doc) return null;
    const limits = getExternalReportLimits();
    const daysLeft = computeDaysLeft(doc.expiresAt, now);
    return {
        _id: String(doc._id),
        bookingId: String(doc.bookingId),
        bookingObjectId: doc.bookingObjectId ? String(doc.bookingObjectId) : "",
        patientSnapshot: {
            name: doc.patientSnapshot?.name || "",
            patientId: doc.patientSnapshot?.patientId || "",
        },
        originalFileName: doc.originalFileName || "",
        displayLabel: doc.displayLabel || doc.originalFileName || "External report",
        sourceLabName: doc.sourceLabName || "Reference lab",
        testNames: Array.isArray(doc.testNames) ? doc.testNames : [],
        notes: doc.notes || "",
        mimeTypeOriginal: doc.mimeTypeOriginal,
        pageCount: Number(doc.pageCount || 1),
        bytes: Number(doc.storage?.bytes || 0),
        provider: doc.storage?.provider || "local",
        letterhead: {
            applyLetterhead: doc.letterhead?.applyLetterhead !== false,
            cropTopMm: Number(doc.letterhead?.cropTopMm || 0),
            cropBottomMm: Number(doc.letterhead?.cropBottomMm || 0),
            fitMode: doc.letterhead?.fitMode === "fit-inside-safe-area"
                ? "fit-inside-safe-area"
                : "overlay",
        },
        includeByDefault: doc.includeByDefault !== false,
        sortOrder: Number(doc.sortOrder || 0),
        uploadedBy: {
            id: doc.uploadedBy?.id ? String(doc.uploadedBy.id) : "",
            role: doc.uploadedBy?.role || "",
            name: doc.uploadedBy?.name || "",
        },
        uploadedAt: doc.uploadedAt,
        expiresAt: doc.expiresAt,
        daysLeft,
        expiringSoon: daysLeft <= limits.expiringSoonDays,
        criticalExpiring: daysLeft <= limits.criticalExpiringDays,
        status: doc.status || "active",
    };
}

/**
 * Summarize tenant external report active storage quota and soon-to-expire count.
 */
export async function getTenantExternalStorageSummary(tenantId, now = new Date()) {
    const limits = getExternalReportLimits();
    if (!tenantId) {
        return {
            activeCount: 0,
            totalBytes: 0,
            quotaBytes: limits.maxTenantActiveBytes,
            expiringSoonCount: 0,
            criticalExpiringCount: 0,
        };
    }

    const soonDate = new Date(now.getTime() + limits.expiringSoonDays * 24 * 60 * 60 * 1000);
    const criticalDate = new Date(now.getTime() + limits.criticalExpiringDays * 24 * 60 * 60 * 1000);

    const rows = await ExternalReportAttachment.aggregate([
        {
            $match: {
                tenantId: new mongoose.Types.ObjectId(tenantId),
                status: "active",
                expiresAt: { $gt: now },
            },
        },
        {
            $group: {
                _id: null,
                activeCount: { $sum: 1 },
                totalBytes: { $sum: { $ifNull: ["$storage.bytes", 0] } },
                expiringSoonCount: {
                    $sum: {
                        $cond: [{ $lte: ["$expiresAt", soonDate] }, 1, 0],
                    },
                },
                criticalExpiringCount: {
                    $sum: {
                        $cond: [{ $lte: ["$expiresAt", criticalDate] }, 1, 0],
                    },
                },
            },
        },
    ]);

    const agg = rows[0] || {};
    return {
        activeCount: Number(agg.activeCount || 0),
        totalBytes: Number(agg.totalBytes || 0),
        quotaBytes: limits.maxTenantActiveBytes,
        expiringSoonCount: Number(agg.expiringSoonCount || 0),
        criticalExpiringCount: Number(agg.criticalExpiringCount || 0),
    };
}

/**
 * Batch active external report counts for multiple bookingIds (no N+1).
 */
export async function getBookingExternalAttachmentCounts(tenantId, bookingIds = [], now = new Date()) {
    const result = new Map();
    if (!tenantId || !Array.isArray(bookingIds) || bookingIds.length === 0) {
        return result;
    }

    const normalizedIds = [...new Set(bookingIds.map((id) => String(id || "").trim()).filter(Boolean))];
    if (normalizedIds.length === 0) {
        return result;
    }

    const limits = getExternalReportLimits();
    const soonDate = new Date(now.getTime() + limits.expiringSoonDays * 24 * 60 * 60 * 1000);
    const criticalDate = new Date(now.getTime() + limits.criticalExpiringDays * 24 * 60 * 60 * 1000);

    const rows = await ExternalReportAttachment.aggregate([
        {
            $match: {
                tenantId: new mongoose.Types.ObjectId(tenantId),
                bookingId: { $in: normalizedIds },
                status: "active",
                expiresAt: { $gt: now },
            },
        },
        {
            $group: {
                _id: "$bookingId",
                count: { $sum: 1 },
                expiringSoonCount: {
                    $sum: {
                        $cond: [{ $lte: ["$expiresAt", soonDate] }, 1, 0],
                    },
                },
                criticalExpiringCount: {
                    $sum: {
                        $cond: [{ $lte: ["$expiresAt", criticalDate] }, 1, 0],
                    },
                },
                defaultCount: {
                    $sum: {
                        $cond: [{ $ne: ["$includeByDefault", false] }, 1, 0],
                    },
                },
            },
        },
    ]);

    for (const row of rows) {
        result.set(String(row._id), {
            count: Number(row.count || 0),
            expiringSoonCount: Number(row.expiringSoonCount || 0),
            criticalExpiringCount: Number(row.criticalExpiringCount || 0),
            defaultCount: Number(row.defaultCount || 0),
        });
    }

    return result;
}

/**
 * Resolve a single attachment by ID under strict tenant + booking isolation AND
 * enforce read-time 60-day expiry (returning 410 Gone and triggering cleanup if expired).
 */
export async function resolveAttachmentWithReadGuard(
    attachmentId,
    reqUser,
    { requireWrite = false, now = new Date() } = {}
) {
    if (!mongoose.Types.ObjectId.isValid(attachmentId)) {
        return { errorStatus: 400, errorPayload: { message: "Invalid attachment ID." } };
    }

    const doc = await ExternalReportAttachment.findById(attachmentId).lean();
    if (!doc) {
        return { errorStatus: 404, errorPayload: { message: "External report attachment not found." } };
    }

    // Tenant + downline check BEFORE exposing expiry state so foreign tenants get 403/404 only.
    const bookingAccess = await resolveBookingForExternalReport(
        reqUser,
        doc.bookingObjectId || doc.bookingId,
        {
            requireWrite,
            requestedTenantId: reqUser?.role === "superAdmin" ? doc.tenantId : null,
        }
    );

    if (bookingAccess.errorStatus) {
        // Distinguish between foreign tenant vs booking already deleted after expiry
        const userTid = reqUser?.tenantId?._id || reqUser?.tenantId;
        if (
            userTid &&
            String(userTid) !== String(doc.tenantId)
        ) {
            return { errorStatus: 404, errorPayload: { message: "External report attachment not found." } };
        }
        // If booking no longer exists for same tenant and doc is already deleted/expired -> 410
        if (bookingAccess.errorStatus === 404 && (doc.status !== "active" || new Date(doc.expiresAt) <= now)) {
            await claimAndDeleteExpiredAttachment(doc._id, { reason: "expired_on_read", now }).catch(() => {});
            return {
                errorStatus: 410,
                errorPayload: {
                    code: "EXTERNAL_REPORT_EXPIRED",
                    message: "This external report has passed its 60-day retention limit and was permanently deleted.",
                },
            };
        }
        return bookingAccess;
    }

    // Enforce strict read-time TTL (even before hourly cron runs)
    if (doc.status === "deleted" || doc.status === "deleting") {
        return {
            errorStatus: 410,
            errorPayload: {
                code: "EXTERNAL_REPORT_EXPIRED",
                message: "This external report has expired or been permanently deleted.",
            },
        };
    }

    if (new Date(doc.expiresAt).getTime() <= now.getTime()) {
        await claimAndDeleteExpiredAttachment(doc._id, { reason: "expired_on_read", now }).catch(() => {});
        return {
            errorStatus: 410,
            errorPayload: {
                code: "EXTERNAL_REPORT_EXPIRED",
                message: "This external report expired after 60 days and has been permanently deleted.",
            },
        };
    }

    if (doc.status === "delete_failed") {
        await claimAndDeleteExpiredAttachment(doc._id, { reason: "expired_on_read_retry", now }).catch(() => {});
        return {
            errorStatus: 410,
            errorPayload: {
                code: "EXTERNAL_REPORT_EXPIRED",
                message: "This external report has expired and is no longer available.",
            },
        };
    }

    return {
        attachment: doc,
        booking: bookingAccess.booking,
        tenantId: bookingAccess.tenantId,
        isLabSide: bookingAccess.isLabSide,
    };
}

/**
 * List active unexpired attachments for a booking and trigger read-time cleanup on any overdue items.
 */
export async function listActiveAttachmentsForBooking(tenantId, bookingId, { now = new Date() } = {}) {
    // Trigger cleanup opportunistically for any overdue docs on this booking
    const overdue = await ExternalReportAttachment.find({
        tenantId,
        bookingId,
        status: "active",
        expiresAt: { $lte: now },
    })
        .select("_id")
        .lean();

    if (overdue.length > 0) {
        await Promise.all(
            overdue.map((item) =>
                claimAndDeleteExpiredAttachment(item._id, { reason: "expired_on_read", now }).catch(() => {})
            )
        );
    }

    const activeDocs = await ExternalReportAttachment.find({
        tenantId,
        bookingId,
        status: "active",
        expiresAt: { $gt: now },
    })
        .sort({ sortOrder: 1, uploadedAt: 1, _id: 1 })
        .lean();

    return activeDocs;
}

/**
 * Render one stored attachment to a PDF buffer applying its crop, fitMode, and letterhead settings.
 */
export async function renderExternalAttachmentPdf({
    attachmentDoc,
    overrideSettings = {},
    firstPageOnly = false,
    resolveLetterheadUrlFn,
    readBufferFn = readExternalReportBuffer,
    cachedLetterheadUrl = undefined,
    cachedSafeArea = undefined,
}) {
    const rawBuffer = await readBufferFn(attachmentDoc.storage);

    const saved = attachmentDoc.letterhead || {};
    const applyLetterhead =
        overrideSettings.applyLetterhead !== undefined
            ? Boolean(overrideSettings.applyLetterhead)
            : saved.applyLetterhead !== false;
    const cropTopMm =
        overrideSettings.cropTopMm !== undefined
            ? Number(overrideSettings.cropTopMm)
            : Number(saved.cropTopMm || 0);
    const cropBottomMm =
        overrideSettings.cropBottomMm !== undefined
            ? Number(overrideSettings.cropBottomMm)
            : Number(saved.cropBottomMm || 0);
    const fitMode =
        overrideSettings.fitMode !== undefined
            ? overrideSettings.fitMode
            : saved.fitMode || "overlay";

    let backgroundTemplateUrl = "";
    if (applyLetterhead) {
        if (cachedLetterheadUrl !== undefined) {
            backgroundTemplateUrl = cachedLetterheadUrl;
        } else if (typeof resolveLetterheadUrlFn === "function") {
            backgroundTemplateUrl = await resolveLetterheadUrlFn(attachmentDoc.tenantId, "");
        }
    }

    let safeAreaMm = cachedSafeArea;
    if (!safeAreaMm && fitMode === "fit-inside-safe-area") {
        safeAreaMm = await loadTenantSafeAreaMm(attachmentDoc.tenantId);
    }

    return transformExternalPdfBuffer(rawBuffer, {
        cropTopMm,
        cropBottomMm,
        fitMode,
        safeAreaMm,
        firstPageOnly,
        applyLetterhead,
        backgroundTemplateUrl,
    });
}

/**
 * Build combined PDF or ZIP on the fly for a booking with full gate enforcement.
 */
export async function buildCombinedBookingReport({
    booking,
    reqUser = null,
    isPublic = false,
    isLabSide = true,
    content = "combined",
    letterhead = "with",
    externalLetterheadMode = "per-attachment",
    order = "ours-first",
    attachmentIds = null,
    customOrderIds = null,
    includeDefaultOnly = false,
    fallbackToExternalIfMissing = false,
    output = "pdf",
    generateOursPdfFn,
    resolveLetterheadUrlFn,
    readBufferFn = readExternalReportBuffer,
    now = new Date(),
}) {
    const normalizedContent = ["ours", "external", "combined"].includes(content) ? content : "combined";
    const normalizedLetterhead = letterhead === "without" ? "without" : "with";
    const normalizedExtLh = ["per-attachment", "with", "without"].includes(externalLetterheadMode)
        ? externalLetterheadMode
        : "per-attachment";
    const normalizedOrder = ["ours-first", "externals-first", "custom"].includes(order)
        ? order
        : "ours-first";
    const normalizedOutput = output === "zip" ? "zip" : "pdf";

    // Enforce wallet hold / sign-off / patient payment gates
    const gate = await enforceExternalReportDownloadGates({
        booking,
        reqUser,
        isPublic,
        isLabSide,
        contentMode: normalizedContent,
    });
    if (gate.blockedStatus) {
        return { blockedStatus: gate.blockedStatus, blockedPayload: gate.blockedPayload };
    }

    const activeAttachments = await listActiveAttachmentsForBooking(booking.tenantId, booking.bookingId, {
        now,
    });

    // Resolve selected attachments
    let selectedAttachments = [];
    if (normalizedContent === "external" || normalizedContent === "combined") {
        if (Array.isArray(attachmentIds)) {
            const byId = new Map(activeAttachments.map((a) => [String(a._id), a]));
            for (const rawId of attachmentIds) {
                const match = byId.get(String(rawId || "").trim());
                if (match && !selectedAttachments.includes(match)) {
                    selectedAttachments.push(match);
                }
            }
        } else if (includeDefaultOnly) {
            selectedAttachments = activeAttachments.filter((a) => a.includeByDefault !== false);
        } else {
            selectedAttachments = activeAttachments;
        }
    }

    if (normalizedContent === "external" && selectedAttachments.length === 0) {
        return {
            errorStatus: 400,
            errorPayload: {
                code: "NO_EXTERNAL_ATTACHMENTS",
                message: "No active external attachments selected for this booking.",
            },
        };
    }

    // Generate our internal report PDF when requested
    let effectiveContent = normalizedContent;
    let oursEntry = null;
    if (normalizedContent === "ours" || normalizedContent === "combined") {
        if (typeof generateOursPdfFn !== "function") {
            throw new Error("generateOursPdfFn is required to render internal lab report");
        }
        const oursBuffer = await generateOursPdfFn({
            booking,
            signOffReport: gate.signOffReport,
            withoutLetterhead: normalizedLetterhead === "without",
        });

        if (!oursBuffer) {
            if (
                normalizedContent === "combined" &&
                fallbackToExternalIfMissing &&
                selectedAttachments.length > 0
            ) {
                effectiveContent = "external";
            } else {
                return {
                    errorStatus: 404,
                    errorPayload: {
                        code: "INTERNAL_REPORT_NOT_READY",
                        message:
                            normalizedContent === "ours"
                                ? "Lab report PDF has not been generated/saved for this booking yet."
                                : "Lab report PDF is not saved for this booking yet. Choose 'External report(s) only' or save the lab report first.",
                    },
                };
            }
        } else {
            oursEntry = {
                kind: "ours",
                key: "__OURS__",
                filenamePart: `${sanitizeFilenameSegment(booking.patientName || "Patient")}_${sanitizeFilenameSegment(booking.bookingId)}_LabReport`,
                buffer: Buffer.isBuffer(oursBuffer) ? oursBuffer : Buffer.from(oursBuffer),
            };
        }
    }

    // Render selected external attachments (sharing tenant letterhead & safe area lookups)
    const needsBg =
        selectedAttachments.length > 0 &&
        (normalizedExtLh === "with" ||
            (normalizedExtLh === "per-attachment" &&
                selectedAttachments.some((a) => a.letterhead?.applyLetterhead !== false)));
    const needsSafeArea = selectedAttachments.some(
        (a) => a.letterhead?.fitMode === "fit-inside-safe-area"
    );

    const [cachedLetterheadUrl, cachedSafeArea] = await Promise.all([
        needsBg && typeof resolveLetterheadUrlFn === "function"
            ? resolveLetterheadUrlFn(booking.tenantId, "")
            : Promise.resolve(""),
        needsSafeArea ? loadTenantSafeAreaMm(booking.tenantId) : Promise.resolve(undefined),
    ]);

    const externalEntries = [];
    for (const att of selectedAttachments) {
        const overrideApply =
            normalizedExtLh === "with"
                ? true
                : normalizedExtLh === "without"
                ? false
                : undefined;

        const renderedBuffer = await renderExternalAttachmentPdf({
            attachmentDoc: att,
            overrideSettings: overrideApply !== undefined ? { applyLetterhead: overrideApply } : {},
            firstPageOnly: false,
            resolveLetterheadUrlFn,
            readBufferFn,
            cachedLetterheadUrl,
            cachedSafeArea,
        });

        externalEntries.push({
            kind: "external",
            key: String(att._id),
            attachment: att,
            filenamePart: sanitizeFilenameSegment(
                `${att.sourceLabName || "External"}_${att.displayLabel || att.originalFileName}`,
                "ExternalReport",
                50
            ),
            buffer: renderedBuffer,
        });
    }

    // Order entries
    let orderedEntries = [];
    if (effectiveContent === "ours") {
        orderedEntries = oursEntry ? [oursEntry] : [];
    } else if (effectiveContent === "external") {
        if (normalizedOrder === "custom" && Array.isArray(customOrderIds) && customOrderIds.length > 0) {
            const extMap = new Map(externalEntries.map((e) => [e.key, e]));
            for (const cid of customOrderIds) {
                const match = extMap.get(String(cid));
                if (match) {
                    orderedEntries.push(match);
                    extMap.delete(String(cid));
                }
            }
            for (const rem of extMap.values()) orderedEntries.push(rem);
        } else {
            orderedEntries = externalEntries;
        }
    } else {
        // Combined
        if (normalizedOrder === "externals-first") {
            orderedEntries = [...externalEntries, ...(oursEntry ? [oursEntry] : [])];
        } else if (normalizedOrder === "custom" && Array.isArray(customOrderIds) && customOrderIds.length > 0) {
            const pool = new Map([
                ...(oursEntry ? [[oursEntry.key, oursEntry]] : []),
                ...externalEntries.map((e) => [e.key, e]),
            ]);
            for (const cid of customOrderIds) {
                const key = String(cid);
                const item = pool.get(key);
                if (item) {
                    orderedEntries.push(item);
                    pool.delete(key);
                }
            }
            for (const leftover of pool.values()) orderedEntries.push(leftover);
        } else {
            orderedEntries = [...(oursEntry ? [oursEntry] : []), ...externalEntries];
        }
    }

    const effectiveLhTag =
        effectiveContent === "external"
            ? normalizedExtLh === "with"
                ? "with"
                : normalizedExtLh === "without"
                ? "without"
                : selectedAttachments.every((a) => a.letterhead?.applyLetterhead !== false)
                ? "with"
                : selectedAttachments.every((a) => a.letterhead?.applyLetterhead === false)
                ? "without"
                : "custom"
            : normalizedLetterhead;

    const filename = buildCombinedReportFilename({
        patientName: booking.patientName || "Patient",
        bookingId: booking.bookingId,
        content: effectiveContent,
        letterheadMode: effectiveLhTag,
        ext: normalizedOutput,
    });

    if (normalizedOutput === "zip") {
        const zipFiles = orderedEntries.map((entry, idx) => ({
            name: `${String(idx + 1).padStart(2, "0")}_${entry.filenamePart}.pdf`,
            data: entry.buffer,
        }));
        const zipBuffer = createZip(zipFiles);
        return {
            contentType: "application/zip",
            filename,
            buffer: zipBuffer,
            attachmentCount: selectedAttachments.length,
        };
    }

    const mergedBuffer = await mergePdfBuffers(orderedEntries.map((e) => e.buffer));
    return {
        contentType: "application/pdf",
        filename,
        buffer: mergedBuffer,
        attachmentCount: selectedAttachments.length,
    };
}

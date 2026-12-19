import fsPromises from "fs/promises";
import path from "path";
import crypto from "crypto";
import mongoose from "mongoose";
import { resolveRuntimePath } from "../utils/runtimePaths.js";
import { ExternalReportAttachment } from "../models/externalReportAttachment.model.js";
import {
    computeExpiresAt,
    getExternalReportLimits,
} from "../config/externalReports.config.js";
import {
    deleteLocalFile,
    storeExternalReportFile,
} from "../utils/localStorage.js";
import {
    ExternalReportValidationError,
    parseValidatedLetterheadSettings,
    sanitizeDisplayText,
    sanitizeFilenameSegment,
    validateAndNormalizeExternalUpload,
} from "../utils/externalReports/validation.js";
import {
    extractUserTenantId,
    PORTAL_EXTERNAL_REPORT_ROLES,
    resolveBookingForExternalReport,
} from "../utils/externalReports/bookingAccess.js";
import { recordExternalReportAudit } from "../utils/externalReports/audit.js";
import { deleteAttachmentStorageAndRecord } from "../utils/externalReports/retention.js";
import {
    buildCombinedBookingReport,
    getBookingExternalAttachmentCounts,
    getTenantExternalStorageSummary,
    listActiveAttachmentsForBooking,
    renderExternalAttachmentPdf,
    resolveAttachmentWithReadGuard,
    serializeExternalAttachment,
} from "../utils/externalReports/service.js";
import {
    generateInternalReportPdfBuffer,
    resolveUsableBackgroundImageUrl,
} from "./pdfgenerator.controller.js";
import { requestOrigin } from "../utils/reportSignOff.js";

const TEMP_DIR = resolveRuntimePath("temp", "external-reports");

async function cleanupMulterTempFiles(files = []) {
    if (!Array.isArray(files) || files.length === 0) return;
    await Promise.all(
        files.map((f) =>
            f?.path ? fsPromises.unlink(f.path).catch(() => {}) : Promise.resolve()
        )
    );
}

/**
 * Guard ran BEFORE multer touches disk on upload route so unauthorized roles
 * or foreign tenants never allocate temp upload files.
 */
export const guardExternalReportUpload = async (req, res, next) => {
    try {
        const requestedTenant = req.query?.tenantId || req.body?.tenantId || null;
        const resolved = await resolveBookingForExternalReport(
            req.user,
            req.params.bookingId,
            { requireWrite: true, requestedTenantId: requestedTenant }
        );
        if (resolved.errorStatus) {
            return res.status(resolved.errorStatus).json(resolved.errorPayload);
        }
        req.externalReportContext = resolved;
        return next();
    } catch (err) {
        console.error("[external-report] Upload access guard failed:", err?.message || err);
        return res.status(500).json({ message: "Failed to verify booking access." });
    }
};

/**
 * POST /api/v1/user/bookings/:bookingId/external-reports
 */
export const uploadExternalReportsController = async (req, res) => {
    const tempUploadPaths = [];
    const storedForRollback = [];

    try {
        const resolved =
            req.externalReportContext ||
            (await resolveBookingForExternalReport(req.user, req.params.bookingId, {
                requireWrite: true,
                requestedTenantId: req.query?.tenantId || req.body?.tenantId || null,
            }));

        if (resolved.errorStatus) {
            return res.status(resolved.errorStatus).json(resolved.errorPayload);
        }

        const { booking, tenantId } = resolved;
        const files = Array.isArray(req.files) ? req.files : [];
        if (files.length === 0) {
            return res.status(400).json({
                code: "NO_FILES",
                message: "Please choose at least one PDF, JPG, or PNG file to attach.",
            });
        }

        const limits = getExternalReportLimits();
        const now = new Date();

        const [existingActiveDocs, tenantSummary] = await Promise.all([
            ExternalReportAttachment.find({
                tenantId,
                bookingId: booking.bookingId,
                status: "active",
                expiresAt: { $gt: now },
            })
                .select("sha256 sortOrder")
                .lean(),
            getTenantExternalStorageSummary(tenantId, now),
        ]);

        if (existingActiveDocs.length + files.length > limits.maxActivePerBooking) {
            return res.status(400).json({
                code: "MAX_BOOKING_ATTACHMENTS_EXCEEDED",
                message: `Maximum ${limits.maxActivePerBooking} active external reports allowed per booking (${existingActiveDocs.length} already attached).`,
            });
        }

        const existingHashes = new Set(existingActiveDocs.map((d) => String(d.sha256)));
        const batchHashes = new Set();
        let runningTenantBytes = tenantSummary.totalBytes;

        // Parse optional metadata applied to this upload batch
        const lhSettings = parseValidatedLetterheadSettings({
            applyLetterhead: req.body?.applyLetterhead,
            cropTopMm: req.body?.cropTopMm,
            cropBottomMm: req.body?.cropBottomMm,
            fitMode: req.body?.fitMode,
        });

        const defaultSourceLab = sanitizeDisplayText(req.body?.sourceLabName || "Reference lab", 120) || "Reference lab";
        const customDisplayLabel = sanitizeDisplayText(req.body?.displayLabel || "", 160);
        const notes = sanitizeDisplayText(req.body?.notes || "", 500);
        let testNames = [];
        if (req.body?.testNames !== undefined) {
            const rawTests = Array.isArray(req.body.testNames)
                ? req.body.testNames
                : String(req.body.testNames || "").split(",");
            testNames = rawTests
                .map((t) => sanitizeDisplayText(t, 80))
                .filter(Boolean)
                .slice(0, 30);
        }

        const includeByDefault =
            req.body?.includeByDefault === "false" || req.body?.includeByDefault === false
                ? false
                : true;

        // Stage 1: Validate every file before uploading anything to storage
        const validatedItems = [];
        for (const file of files) {
            const rawBuffer = await fsPromises.readFile(file.path);
            const validated = await validateAndNormalizeExternalUpload(rawBuffer, limits);

            if (existingHashes.has(validated.sha256) || batchHashes.has(validated.sha256)) {
                return res.status(409).json({
                    code: "DUPLICATE_ATTACHMENT",
                    message: `"${sanitizeDisplayText(file.originalname || "File", 80)}" is already attached to booking ${booking.bookingId}.`,
                });
            }

            if (runningTenantBytes + validated.storedBytes > limits.maxTenantActiveBytes) {
                const capMb = Math.round(limits.maxTenantActiveBytes / (1024 * 1024));
                return res.status(413).json({
                    code: "TENANT_STORAGE_CAP_EXCEEDED",
                    message: `Lab external report storage limit (${capMb} MB) reached. Delete old external reports before uploading more.`,
                });
            }

            batchHashes.add(validated.sha256);
            runningTenantBytes += validated.storedBytes;
            validatedItems.push({ file, validated });
        }

        // Stage 2: Store each normalized PDF and create metadata records with rollback on error
        let nextSortOrder =
            existingActiveDocs.reduce((max, d) => Math.max(max, Number(d.sortOrder || 0)), -1) + 1;

        const createdDocs = [];
        for (let i = 0; i < validatedItems.length; i++) {
            const { file, validated } = validatedItems[i];
            const uploadedAt = new Date();
            const expiresAt = computeExpiresAt(uploadedAt);

            const normalizedTempPath = path.join(
                TEMP_DIR,
                `${Date.now()}-${crypto.randomUUID()}.pdf`
            );
            tempUploadPaths.push(normalizedTempPath);
            await fsPromises.mkdir(TEMP_DIR, { recursive: true });
            await fsPromises.writeFile(normalizedTempPath, validated.pdfBuffer);

            const originalBase = sanitizeDisplayText(file.originalname || "external-report.pdf", 180) || "external-report.pdf";
            const defaultLabel = path.parse(originalBase).name || "External report";
            const finalLabel =
                files.length === 1 && customDisplayLabel
                    ? customDisplayLabel
                    : defaultLabel;

            const stored = await storeExternalReportFile(normalizedTempPath, {
                tenantId,
                bookingId: booking.bookingId,
                fileName: `${finalLabel}.pdf`,
                expiresAt,
                bytes: validated.storedBytes,
            });
            storedForRollback.push(stored);

            const doc = await ExternalReportAttachment.create({
                tenantId,
                bookingObjectId: booking._id,
                bookingId: booking.bookingId,
                patientSnapshot: {
                    name: sanitizeDisplayText(booking.patientName || "", 120),
                    patientId: sanitizeDisplayText(booking.patientId || booking.reg_id || "", 60),
                },
                originalFileName: originalBase,
                displayLabel: finalLabel,
                sourceLabName: defaultSourceLab,
                testNames,
                notes,
                storage: {
                    provider: stored.provider,
                    publicId: stored.publicId,
                    resourceType: stored.resourceType || "raw",
                    deliveryType: stored.deliveryType || (stored.provider === "local" ? "local" : "authenticated"),
                    bytes: stored.bytes,
                },
                mimeTypeOriginal: validated.mimeTypeOriginal,
                pageCount: validated.pageCount,
                sha256: validated.sha256,
                letterhead: {
                    applyLetterhead: lhSettings.applyLetterhead !== undefined ? lhSettings.applyLetterhead : true,
                    cropTopMm: lhSettings.cropTopMm ?? 0,
                    cropBottomMm: lhSettings.cropBottomMm ?? 0,
                    fitMode: lhSettings.fitMode || "fit-inside-safe-area",
                },
                includeByDefault,
                sortOrder: nextSortOrder++,
                uploadedBy: {
                    id: req.user._id,
                    role: req.user.role || "",
                    name: sanitizeDisplayText(req.user.fullName || req.user.username || "", 100),
                },
                uploadedAt,
                expiresAt,
                status: "active",
            });

            createdDocs.push(doc);

            await recordExternalReportAudit({
                actor: req.user,
                activityType: "external_report_upload",
                bookingId: booking.bookingId,
                attachmentId: doc._id,
                details: {
                    displayLabel: doc.displayLabel,
                    sourceLabName: doc.sourceLabName,
                    bytes: doc.storage.bytes,
                    pageCount: doc.pageCount,
                    expiresAt: doc.expiresAt,
                },
            });
        }

        const updatedStorage = await getTenantExternalStorageSummary(tenantId, new Date());
        return res.status(201).json({
            message: `${createdDocs.length} external report${createdDocs.length === 1 ? "" : "s"} attached cleanly.`,
            attachments: createdDocs.map((d) => serializeExternalAttachment(d.toObject ? d.toObject() : d)),
            storage: updatedStorage,
        });
    } catch (error) {
        // Roll back any storage uploads made before failure (e.g. if DB write threw)
        for (const stored of storedForRollback) {
            await deleteLocalFile(stored.publicId, {
                resourceType: stored.resourceType || "raw",
                deliveryType: stored.deliveryType || "authenticated",
            }).catch((rollbackErr) => {
                console.error("[external-report] Rollback storage delete failed:", rollbackErr?.message || rollbackErr);
            });
        }

        if (error instanceof ExternalReportValidationError) {
            return res.status(error.statusCode).json({
                code: error.code,
                message: error.message,
            });
        }

        console.error("[external-report] Upload error:", error?.message || error);
        return res.status(500).json({ message: "Failed to upload external report(s)." });
    } finally {
        await cleanupMulterTempFiles(req.files);
        await Promise.all(tempUploadPaths.map((p) => fsPromises.unlink(p).catch(() => {})));
    }
};

/**
 * GET /api/v1/user/bookings/:bookingId/external-reports
 */
export const listBookingExternalReportsController = async (req, res) => {
    try {
        const resolved = await resolveBookingForExternalReport(req.user, req.params.bookingId, {
            requireWrite: false,
            requestedTenantId: req.query?.tenantId || null,
        });
        if (resolved.errorStatus) {
            return res.status(resolved.errorStatus).json(resolved.errorPayload);
        }

        const { booking, tenantId } = resolved;
        const now = new Date();
        const [docs, storage] = await Promise.all([
            listActiveAttachmentsForBooking(tenantId, booking.bookingId, { now }),
            getTenantExternalStorageSummary(tenantId, now),
        ]);

        return res.status(200).json({
            bookingId: booking.bookingId,
            patientName: booking.patientName || "",
            attachments: docs.map((doc) => serializeExternalAttachment(doc, { now })),
            storage,
        });
    } catch (error) {
        console.error("[external-report] List error:", error?.message || error);
        return res.status(500).json({ message: "Failed to load external reports." });
    }
};

/**
 * PATCH /api/v1/user/external-reports/:id
 */
export const updateExternalReportController = async (req, res) => {
    try {
        const resolved = await resolveAttachmentWithReadGuard(req.params.id, req.user, {
            requireWrite: true,
        });
        if (resolved.errorStatus) {
            return res.status(resolved.errorStatus).json(resolved.errorPayload);
        }

        const { attachment, booking, tenantId } = resolved;
        const updates = {};

        if (req.body?.displayLabel !== undefined) {
            const label = sanitizeDisplayText(req.body.displayLabel, 160);
            if (!label) {
                return res.status(400).json({ message: "Display label cannot be empty." });
            }
            updates.displayLabel = label;
        }

        if (req.body?.sourceLabName !== undefined) {
            const sourceLab = sanitizeDisplayText(req.body.sourceLabName, 120);
            updates.sourceLabName = sourceLab || "Reference lab";
        }

        if (req.body?.notes !== undefined) {
            updates.notes = sanitizeDisplayText(req.body.notes, 500);
        }

        if (req.body?.testNames !== undefined) {
            const rawTests = Array.isArray(req.body.testNames)
                ? req.body.testNames
                : String(req.body.testNames || "").split(",");
            updates.testNames = rawTests
                .map((t) => sanitizeDisplayText(t, 80))
                .filter(Boolean)
                .slice(0, 30);
        }

        if (req.body?.includeByDefault !== undefined) {
            updates.includeByDefault = Boolean(
                req.body.includeByDefault === true ||
                req.body.includeByDefault === "true" ||
                req.body.includeByDefault === 1
            );
        }

        if (req.body?.sortOrder !== undefined) {
            const orderNum = Number(req.body.sortOrder);
            if (!Number.isFinite(orderNum) || orderNum < 0 || orderNum > 10000) {
                return res.status(400).json({ message: "sortOrder must be a valid non-negative number." });
            }
            updates.sortOrder = Math.floor(orderNum);
        }

        const lhInput = req.body?.letterhead && typeof req.body.letterhead === "object"
            ? req.body.letterhead
            : req.body;
        const parsedLh = parseValidatedLetterheadSettings({
            applyLetterhead: lhInput?.applyLetterhead,
            cropTopMm: lhInput?.cropTopMm,
            cropBottomMm: lhInput?.cropBottomMm,
            fitMode: lhInput?.fitMode,
        });

        for (const [key, val] of Object.entries(parsedLh)) {
            updates[`letterhead.${key}`] = val;
        }

        if (Object.keys(updates).length === 0) {
            return res.status(400).json({ message: "No valid fields supplied to update." });
        }

        const updatedDoc = await ExternalReportAttachment.findOneAndUpdate(
            { _id: attachment._id, tenantId, status: "active" },
            { $set: updates },
            { new: true }
        ).lean();

        if (!updatedDoc) {
            return res.status(404).json({ message: "Attachment not found or no longer active." });
        }

        // Optional: apply same letterhead settings across every active attachment in this booking
        if (req.body?.applyLetterheadToAll === true && Object.keys(parsedLh).length > 0) {
            const bulkSet = {};
            for (const [key, val] of Object.entries(parsedLh)) {
                bulkSet[`letterhead.${key}`] = val;
            }
            await ExternalReportAttachment.updateMany(
                {
                    tenantId,
                    bookingId: booking.bookingId,
                    status: "active",
                    _id: { $ne: attachment._id },
                },
                { $set: bulkSet }
            );
        }

        await recordExternalReportAudit({
            actor: req.user,
            activityType: "external_report_settings",
            bookingId: booking.bookingId,
            attachmentId: attachment._id,
            details: {
                updatedKeys: Object.keys(updates),
                applyLetterheadToAll: Boolean(req.body?.applyLetterheadToAll),
            },
        });

        return res.status(200).json({
            attachment: serializeExternalAttachment(updatedDoc),
        });
    } catch (error) {
        if (error instanceof ExternalReportValidationError) {
            return res.status(error.statusCode).json({ code: error.code, message: error.message });
        }
        console.error("[external-report] Update error:", error?.message || error);
        return res.status(500).json({ message: "Failed to update external report." });
    }
};

/**
 * PATCH /api/v1/user/bookings/:bookingId/external-reports/reorder
 */
export const reorderExternalReportsController = async (req, res) => {
    try {
        const resolved = await resolveBookingForExternalReport(req.user, req.params.bookingId, {
            requireWrite: true,
            requestedTenantId: req.query?.tenantId || null,
        });
        if (resolved.errorStatus) {
            return res.status(resolved.errorStatus).json(resolved.errorPayload);
        }

        const { booking, tenantId } = resolved;
        const orderedIds = Array.isArray(req.body?.attachmentIds) ? req.body.attachmentIds : null;
        if (!orderedIds || orderedIds.length === 0) {
            return res.status(400).json({ message: "attachmentIds array is required." });
        }

        for (const id of orderedIds) {
            if (!mongoose.Types.ObjectId.isValid(id)) {
                return res.status(400).json({ message: "Invalid attachment ID in reorder payload." });
            }
        }

        await Promise.all(
            orderedIds.map((id, index) =>
                ExternalReportAttachment.updateOne(
                    {
                        _id: new mongoose.Types.ObjectId(id),
                        tenantId,
                        bookingId: booking.bookingId,
                        status: "active",
                    },
                    { $set: { sortOrder: index } }
                )
            )
        );

        await recordExternalReportAudit({
            actor: req.user,
            activityType: "external_report_settings",
            bookingId: booking.bookingId,
            details: { action: "reorder", count: orderedIds.length },
        });

        const updated = await listActiveAttachmentsForBooking(tenantId, booking.bookingId);
        return res.status(200).json({
            attachments: updated.map((doc) => serializeExternalAttachment(doc)),
        });
    } catch (error) {
        console.error("[external-report] Reorder error:", error?.message || error);
        return res.status(500).json({ message: "Failed to reorder external reports." });
    }
};

/**
 * DELETE /api/v1/user/external-reports/:id
 */
export const deleteExternalReportController = async (req, res) => {
    try {
        const resolved = await resolveAttachmentWithReadGuard(req.params.id, req.user, {
            requireWrite: true,
        });
        if (resolved.errorStatus) {
            return res.status(resolved.errorStatus).json(resolved.errorPayload);
        }

        const { attachment, booking } = resolved;
        const claimed = await ExternalReportAttachment.findOneAndUpdate(
            { _id: attachment._id, status: "active" },
            { $set: { status: "deleting", deleteLeaseUntil: new Date(Date.now() + 60 * 1000) } },
            { new: true }
        );

        if (!claimed) {
            return res.status(410).json({
                code: "EXTERNAL_REPORT_EXPIRED",
                message: "This external report has already been deleted.",
            });
        }

        const outcome = await deleteAttachmentStorageAndRecord(claimed, {
            reason: "manual_delete",
            now: new Date(),
        });

        await recordExternalReportAudit({
            actor: req.user,
            activityType: "external_report_delete",
            bookingId: booking.bookingId,
            attachmentId: attachment._id,
            details: {
                displayLabel: attachment.displayLabel,
                storageOk: outcome.ok,
                bytesFreed: outcome.bytesFreed,
            },
        });

        if (!outcome.ok) {
            return res.status(502).json({
                message: "Could not delete file from remote storage right now; scheduled for automatic retry.",
            });
        }

        return res.status(200).json({
            message: "External report deleted permanently.",
            deletedId: String(attachment._id),
        });
    } catch (error) {
        console.error("[external-report] Delete error:", error?.message || error);
        return res.status(500).json({ message: "Failed to delete external report." });
    }
};

/**
 * GET /api/v1/user/external-reports/:id/file?letterhead=1&preview=1
 */
export const downloadExternalReportFileController = async (req, res) => {
    try {
        const resolved = await resolveAttachmentWithReadGuard(req.params.id, req.user, {
            requireWrite: false,
        });
        if (resolved.errorStatus) {
            return res.status(resolved.errorStatus).json(resolved.errorPayload);
        }

        const { attachment, booking, isLabSide } = resolved;

        // Enforce gates just like external-only combined download
        const gateCheck = await buildCombinedBookingReport({
            booking,
            reqUser: req.user,
            isPublic: false,
            isLabSide,
            content: "external",
            externalLetterheadMode:
                req.query?.letterhead === "1" || req.query?.letterhead === "true"
                    ? "with"
                    : req.query?.letterhead === "0" || req.query?.letterhead === "false"
                    ? "without"
                    : "per-attachment",
            attachmentIds: [String(attachment._id)],
            output: "pdf",
            resolveLetterheadUrlFn: resolveUsableBackgroundImageUrl,
        });

        if (gateCheck.blockedStatus) {
            res.set("Cache-Control", "private, no-store");
            return res.status(gateCheck.blockedStatus).json(gateCheck.blockedPayload);
        }
        if (gateCheck.errorStatus) {
            return res.status(gateCheck.errorStatus).json(gateCheck.errorPayload);
        }

        let outputBuffer;
        const isFirstPagePreview = req.query?.preview === "1" || req.query?.thumb === "1";
        if (isFirstPagePreview) {
            const lhParam = req.query?.letterhead;
            const overrideSettings =
                lhParam === "1" || lhParam === "true"
                    ? { applyLetterhead: true }
                    : lhParam === "0" || lhParam === "false"
                    ? { applyLetterhead: false }
                    : {};
            outputBuffer = await renderExternalAttachmentPdf({
                attachmentDoc: attachment,
                overrideSettings,
                firstPageOnly: true,
                resolveLetterheadUrlFn: resolveUsableBackgroundImageUrl,
            });
        } else {
            outputBuffer = gateCheck.buffer;
        }

        if (!isFirstPagePreview) {
            await recordExternalReportAudit({
                actor: req.user,
                activityType: "external_report_download",
                bookingId: booking.bookingId,
                attachmentId: attachment._id,
                details: {
                    mode: "single_external",
                    letterheadQuery: req.query?.letterhead ?? "saved",
                },
            });
        }

        const safeName = `${sanitizeFilenameSegment(attachment.displayLabel || attachment.originalFileName, "ExternalReport")}.pdf`;
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Cache-Control", "private, no-store");
        res.setHeader(
            "Content-Disposition",
            `${req.query?.inline === "1" || isFirstPagePreview ? "inline" : "attachment"}; filename="${safeName}"`
        );
        res.setHeader("Content-Length", outputBuffer.length);
        return res.end(outputBuffer);
    } catch (error) {
        if (error?.code === "ENOENT") {
            return res.status(410).json({
                code: "EXTERNAL_REPORT_MISSING",
                message: "The underlying external report file could not be found in storage.",
            });
        }
        console.error("[external-report] File stream error:", error?.message || error);
        return res.status(500).json({ message: "Failed to stream external report PDF." });
    }
};

/**
 * POST /api/v1/user/external-reports/:id/preview
 * Renders page 1 with unsaved letterhead/crop/fitMode controls for live iframe preview.
 */
export const previewExternalReportController = async (req, res) => {
    try {
        const resolved = await resolveAttachmentWithReadGuard(req.params.id, req.user, {
            requireWrite: false,
        });
        if (resolved.errorStatus) {
            return res.status(resolved.errorStatus).json(resolved.errorPayload);
        }

        const { attachment } = resolved;
        const parsed = parseValidatedLetterheadSettings({
            applyLetterhead: req.body?.applyLetterhead,
            cropTopMm: req.body?.cropTopMm,
            cropBottomMm: req.body?.cropBottomMm,
            fitMode: req.body?.fitMode,
        });

        const previewBuffer = await renderExternalAttachmentPdf({
            attachmentDoc: attachment,
            overrideSettings: parsed,
            firstPageOnly: true,
            resolveLetterheadUrlFn: resolveUsableBackgroundImageUrl,
        });

        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Cache-Control", "private, no-store");
        res.setHeader("Content-Disposition", 'inline; filename="preview.pdf"');
        res.setHeader("Content-Length", previewBuffer.length);
        return res.end(previewBuffer);
    } catch (error) {
        if (error instanceof ExternalReportValidationError) {
            return res.status(error.statusCode).json({ code: error.code, message: error.message });
        }
        console.error("[external-report] Live preview error:", error?.message || error);
        return res.status(500).json({ message: "Failed to generate live preview." });
    }
};

/**
 * POST /api/v1/user/bookings/:bookingId/combined-report
 * { content: 'ours'|'external'|'combined', letterhead: 'with'|'without',
 *   externalLetterheadMode: 'per-attachment'|'with'|'without',
 *   order: 'ours-first'|'externals-first'|'custom', attachmentIds, customOrderIds, output: 'pdf'|'zip' }
 */
export const downloadCombinedReportController = async (req, res) => {
    try {
        const resolved = await resolveBookingForExternalReport(req.user, req.params.bookingId, {
            requireWrite: false,
            requestedTenantId: req.query?.tenantId || null,
        });
        if (resolved.errorStatus) {
            return res.status(resolved.errorStatus).json(resolved.errorPayload);
        }

        const { booking, isLabSide } = resolved;
        const tenantModelType = String(req.user?.tenantId?.modelType || "");
        const origin = requestOrigin(req);

        const body = req.body || {};
        const attachmentIds = Array.isArray(body.attachmentIds)
            ? body.attachmentIds.filter((id) => mongoose.Types.ObjectId.isValid(id))
            : null;
        if (Array.isArray(body.attachmentIds) && attachmentIds.length !== body.attachmentIds.length) {
            return res.status(400).json({ message: "One or more attachmentIds are invalid." });
        }

        const result = await buildCombinedBookingReport({
            booking,
            reqUser: req.user,
            isPublic: false,
            isLabSide,
            content: body.content || "combined",
            letterhead: body.letterhead || "with",
            externalLetterheadMode: body.externalLetterheadMode || "per-attachment",
            order: body.order || "ours-first",
            attachmentIds,
            customOrderIds: Array.isArray(body.customOrderIds) ? body.customOrderIds : null,
            includeDefaultOnly: Boolean(body.includeDefaultOnly),
            fallbackToExternalIfMissing: Boolean(body.fallbackToExternalIfMissing),
            output: body.output || "pdf",
            resolveLetterheadUrlFn: resolveUsableBackgroundImageUrl,
            generateOursPdfFn: ({ signOffReport, withoutLetterhead }) =>
                generateInternalReportPdfBuffer({
                    reportKey: booking.bookingId,
                    tenantId: booking.tenantId,
                    user: req.user,
                    tenantModelType,
                    origin,
                    withoutLetterhead,
                    signOffReport,
                }),
        });

        if (result.blockedStatus) {
            res.set("Cache-Control", "private, no-store");
            return res.status(result.blockedStatus).json(result.blockedPayload);
        }

        if (result.errorStatus) {
            return res.status(result.errorStatus).json(result.errorPayload);
        }

        await recordExternalReportAudit({
            actor: req.user,
            activityType: "external_report_download",
            bookingId: booking.bookingId,
            details: {
                mode: body.content || "combined",
                output: body.output || "pdf",
                attachmentCount: result.attachmentCount,
                letterhead: body.letterhead || "with",
            },
        });

        res.setHeader("Content-Type", result.contentType);
        res.setHeader("Cache-Control", "private, no-store");
        res.setHeader("Content-Disposition", `attachment; filename="${result.filename}"`);
        res.setHeader("X-Download-Filename", result.filename);
        res.setHeader("X-External-Skipped-Count", String(Number(result.skippedAttachmentCount || 0)));
        res.setHeader("Content-Length", result.buffer.length);
        return res.end(result.buffer);
    } catch (error) {
        console.error("[external-report] Combined download error:", error?.stack || error?.message || error);
        return res.status(500).json({ message: "Failed to build combined report." });
    }
};

/**
 * GET /api/v1/user/bookings/external-report-counts?bookingIds=A,B,C
 */
export const batchExternalReportCountsController = async (req, res) => {
    try {
        if (!req.user || !PORTAL_EXTERNAL_REPORT_ROLES.includes(req.user.role)) {
            return res.status(403).json({ message: "Access denied." });
        }
        if (req.user.role === "staff" && !req.user.permissions?.canViewReports) {
            return res.status(403).json({ message: "Permission denied." });
        }

        const tenantId = extractUserTenantId(req.user);
        if (!tenantId) {
            return res.status(200).json({ counts: {} });
        }

        const rawList = String(req.query?.bookingIds || "")
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
            .slice(0, 250);

        const countsMap = await getBookingExternalAttachmentCounts(tenantId, rawList);
        const counts = {};
        for (const [k, v] of countsMap.entries()) {
            counts[k] = v;
        }
        return res.status(200).json({ counts });
    } catch (error) {
        console.error("[external-report] Batch counts error:", error?.message || error);
        return res.status(500).json({ message: "Failed to fetch external report counts." });
    }
};

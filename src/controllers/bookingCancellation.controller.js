/* ==========================================================================
   Booking cancellation API (All Cases ⋮ menu, Cancelled Bookings page)
     POST /bookings/cancel               cancel (with timer) or instant delete
     POST /bookings/restore              restore cancelled bookings
     POST /bookings/delete-permanently   delete cancelled bookings now
     POST /bookings/cancel-preview       what a cancel / delete would do
     POST /bookings/cancelled            Cancelled tab list + countdown stats
   ========================================================================== */
import mongoose from "mongoose";
import { asyncHandler } from "../utils/asyncHandler.js";
import { newBooking } from "../models/NewBooking.model.js";
import { acceptedBarcode } from "../models/samples.model.js";
import { CANCELLED_STATUS_VALUES, isCancelledStatus } from "../utils/bookingStatus.js";
import { getDownlineIds } from "../utils/franchiseHierarchy.js";
import {
    BookingLifecycleError,
    DEFAULT_RETENTION_DAYS,
    RETENTION_OPTIONS,
    assertCanManage,
    canReachBooking,
    cancelBooking,
    deleteBookingPermanently,
    effectivePurgeAt,
    previewFinancialImpact,
    previewPurge,
    purgeCancelledBooking,
    resolveActor,
    restoreBooking,
} from "../utils/bookingCancellation.js";

const MAX_PER_REQUEST = 100;

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const tenantObjectId = (user) => new mongoose.Types.ObjectId(String(user?.tenantId?._id || user?.tenantId));

/** bookingId or bookingIds from the body, cleaned and capped. */
function readBookingIds(body = {}) {
    const raw = Array.isArray(body.bookingIds) ? body.bookingIds : body.bookingId ? [body.bookingId] : [];
    return [...new Set(raw.map((id) => String(id || "").trim()).filter(Boolean))];
}

async function loadTenantBookings(user, bookingIds) {
    const docs = await newBooking.find({ tenantId: tenantObjectId(user), bookingId: { $in: bookingIds } }).lean();
    const byId = new Map(docs.map((doc) => [doc.bookingId, doc]));
    return bookingIds.map((id) => ({ id, booking: byId.get(id) || null }));
}

/**
 * Runs `work` for each requested booking. A single booking that fails answers
 * with its error status (so simple callers can show the message); several
 * bookings always answer 200 with a per-booking result list.
 */
async function runForEach(req, res, { action, work, successMessage }) {
    const bookingIds = readBookingIds(req.body);
    if (!bookingIds.length) {
        return res.status(400).json({ success: false, message: "Booking ID is required." });
    }
    if (bookingIds.length > MAX_PER_REQUEST) {
        return res.status(400).json({ success: false, message: `At most ${MAX_PER_REQUEST} bookings at a time.` });
    }

    const actor = resolveActor(req.user);
    const results = [];
    for (const { id, booking } of await loadTenantBookings(req.user, bookingIds)) {
        try {
            if (!booking) throw new BookingLifecycleError(404, `Booking ${id} not found.`);
            await assertCanManage(booking, actor, action);
            results.push({ bookingId: id, ok: true, ...(await work(booking, actor)) });
        } catch (error) {
            if (!(error instanceof BookingLifecycleError)) {
                console.error(`[Booking ${action}] ${id} failed:`, error);
            }
            results.push({
                bookingId: id,
                ok: false,
                status: error.statusCode || 500,
                message: error instanceof BookingLifecycleError ? error.message : `Could not ${action} booking ${id}. Please try again.`,
                details: error.details || undefined,
            });
        }
    }

    const okCount = results.filter((r) => r.ok).length;
    if (bookingIds.length === 1 && !results[0].ok) {
        return res.status(results[0].status).json({ success: false, message: results[0].message, results });
    }
    return res.status(200).json({
        success: okCount > 0,
        message: successMessage(okCount, results.length - okCount, results),
        results,
        // legacy callers read data
        data: results.length === 1 ? results[0] : results,
    });
}

const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
const failedSuffix = (failed) => (failed ? ` ${plural(failed, "booking")} could not be processed.` : "");

/* ---------------- cancel / instant delete ---------------- */

export const cancelBookingsController = asyncHandler(async (req, res) => {
    const mode = req.body?.mode === "delete" ? "delete" : "cancel";
    const reason = req.body?.reason || "";

    if (mode === "delete") {
        const ids = readBookingIds(req.body);
        const confirmText = String(req.body?.confirmText || "").trim();
        const expected = ids.length === 1 ? ids[0] : "DELETE";
        if (confirmText.toUpperCase() !== expected.toUpperCase()) {
            return res.status(400).json({
                success: false,
                message: ids.length === 1
                    ? `Type the booking number ${ids[0]} to confirm permanent deletion.`
                    : 'Type DELETE to confirm permanent deletion.',
            });
        }
        return runForEach(req, res, {
            action: "delete",
            work: (booking, actor) => deleteBookingPermanently({ booking, actor, reason }),
            successMessage: (ok, failed) => `${plural(ok, "booking")} permanently deleted with all related data.${failedSuffix(failed)}`,
        });
    }

    return runForEach(req, res, {
        action: "cancel",
        work: (booking, actor) => cancelBooking({ booking, actor, reason, retentionDays: req.body?.retentionDays ?? DEFAULT_RETENTION_DAYS }),
        successMessage: (ok, failed, results) => {
            const first = results.find((r) => r.ok);
            const until = first?.purgeAt ? new Date(first.purgeAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }) : "";
            return `${plural(ok, "booking")} cancelled.${until ? ` Restorable until ${until}, then deleted automatically.` : ""}${failedSuffix(failed)}`;
        },
    });
});

/* ---------------- restore ---------------- */

export const restoreBookingsController = asyncHandler(async (req, res) =>
    runForEach(req, res, {
        action: "restore",
        work: (booking, actor) => restoreBooking({ booking, actor }),
        successMessage: (ok, failed) => `${plural(ok, "booking")} restored to All Cases.${failedSuffix(failed)}`,
    })
);

/* ---------------- delete cancelled now ---------------- */

export const deleteCancelledBookingsController = asyncHandler(async (req, res) => {
    const ids = readBookingIds(req.body);
    const confirmText = String(req.body?.confirmText || "").trim();
    const expected = ids.length === 1 ? ids[0] : "DELETE";
    if (ids.length && confirmText.toUpperCase() !== expected.toUpperCase()) {
        return res.status(400).json({
            success: false,
            message: ids.length === 1 ? `Type the booking number ${ids[0]} to confirm.` : "Type DELETE to confirm.",
        });
    }
    return runForEach(req, res, {
        action: "delete",
        work: async (booking) => {
            if (!isCancelledStatus(booking.status)) {
                throw new BookingLifecycleError(400, `Booking ${booking.bookingId} is not cancelled. Cancel it first, or use "Delete instantly".`);
            }
            return purgeCancelledBooking({ booking });
        },
        successMessage: (ok, failed) => `${plural(ok, "booking")} permanently deleted with all related data.${failedSuffix(failed)}`,
    });
});

/* ---------------- preview for the confirmation dialog ---------------- */

export const cancelPreviewController = asyncHandler(async (req, res) => {
    const [bookingId] = readBookingIds(req.body);
    if (!bookingId) return res.status(400).json({ success: false, message: "Booking ID is required." });
    const booking = await newBooking.findOne({ tenantId: tenantObjectId(req.user), bookingId }).lean();
    if (!booking) return res.status(404).json({ success: false, message: `Booking ${bookingId} not found.` });

    const actor = resolveActor(req.user);
    // a franchise account sees only its own bookings and its network's
    if (!(await canReachBooking(booking, actor))) {
        return res.status(404).json({ success: false, message: `Booking ${bookingId} not found.` });
    }
    const permission = async (action) => {
        try {
            await assertCanManage(booking, actor, action);
            return { allowed: true };
        } catch (error) {
            return { allowed: false, reason: error.message };
        }
    };
    const cancelled = isCancelledStatus(booking.status);
    const [cancelPermission, deletePermission, restorePermission] = await Promise.all([
        cancelled ? { allowed: false, reason: "Already cancelled." } : permission("cancel"),
        permission("delete"),
        cancelled ? permission("restore") : { allowed: false },
    ]);
    const [financial, purge, acceptedDocs] = await Promise.all([
        cancelled ? null : previewFinancialImpact(booking),
        previewPurge(booking),
        acceptedBarcode.find({ tenantId: booking.tenantId, bookingId: booking.bookingId }).select("barcodes.barcode").lean(),
    ]);
    const tests = [...new Set((booking.tableData || []).flatMap((row) => String(row.testName || "").split(",").map((t) => t.trim())).filter(Boolean))];
    const barcodes = [...new Set([
        ...(booking.tableData || []).map((row) => row.barcodeId || row.confirmBarcodeId).filter(Boolean),
        ...acceptedDocs.flatMap((doc) => (doc.barcodes || []).map((b) => b.barcode)),
    ])];

    return res.status(200).json({
        success: true,
        data: {
            booking: {
                bookingId: booking.bookingId,
                patientName: booking.patientName,
                age: booking.year,
                gender: booking.gender,
                status: booking.status,
                total: booking.total,
                createdAt: booking.createdAt,
                reportReady: Boolean(booking.isreportready),
                tests,
                barcodes,
                cancelled,
                cancellation: booking.cancellation || null,
                purgeAt: cancelled ? effectivePurgeAt(booking) : null,
            },
            financial,
            purge,
            permissions: {
                cancel: cancelPermission,
                delete: deletePermission,
                restore: restorePermission,
            },
            retention: { defaultDays: DEFAULT_RETENTION_DAYS, options: RETENTION_OPTIONS },
            serverNow: new Date(),
        },
    });
});

/* ---------------- Cancelled tab list ---------------- */

export const cancelledBookingsListController = asyncHandler(async (req, res) => {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
    const { regNo, patientName, patientPhone, franchisee, doctorName, barcode, reason, expiring } = req.body || {};
    const tenantId = tenantObjectId(req.user);
    const now = new Date();
    const legacyShift = (date) => {
        const d = new Date(date);
        d.setMonth(d.getMonth() - 1);
        return d;
    };
    // cancelled bookings whose (effective) auto-delete date is before `date`
    const purgeBefore = (date) => ({
        $or: [
            { "cancellation.purgeAt": { $lte: date } },
            { "cancellation.purgeAt": { $exists: false }, createdAt: { $lt: legacyShift(date) } },
        ],
    });

    const and = [{ tenantId }, { status: { $in: CANCELLED_STATUS_VALUES } }];
    // a franchise account lists only its own and its network's bookings
    const actor = resolveActor(req.user);
    let scope = {};
    if (!actor.isLabSide) {
        const ownerIds = await getDownlineIds(actor.scopeUserId, tenantId, { includeRoot: true });
        scope = { createdBy: { $in: ownerIds } };
        and.push(scope);
    }
    const contains = (value) => ({ $regex: escapeRegex(String(value).trim()), $options: "i" });
    if (regNo) and.push({ bookingId: contains(regNo) });
    if (patientName) and.push({ patientName: contains(patientName) });
    if (patientPhone) and.push({ patientPhone: contains(patientPhone) });
    if (franchisee) and.push({ createdbyuser: contains(franchisee) });
    if (doctorName) and.push({ doctorName: contains(doctorName) });
    if (reason) and.push({ "cancellation.reason": contains(reason) });
    if (barcode) {
        and.push({
            $or: [
                { "tableData.barcodeId": contains(barcode) },
                { "cancellation.acceptedBarcodes.barcode": contains(barcode) },
            ],
        });
    }
    if (expiring === "24h") and.push(purgeBefore(new Date(now.getTime() + 24 * 3600 * 1000)));
    if (expiring === "7d") and.push(purgeBefore(new Date(now.getTime() + 7 * 24 * 3600 * 1000)));
    const filter = { $and: and };
    const base = { tenantId, status: { $in: CANCELLED_STATUS_VALUES }, ...scope };

    const [docs, total, all, in24h, in7d, restorable] = await Promise.all([
        newBooking
            .find(filter)
            .select("bookingId patientName year gender patientPhone doctorName createdbyuser total status createdAt updatedAt date time tableData.testName tableData.barcodeId isreportready cancellation.cancelledAt cancellation.cancelledByName cancellation.reason cancellation.previousStatus cancellation.purgeAt cancellation.retentionDays cancellation.walletAdjusted cancellation.refundAmount cancellation.restorable")
            .sort({ "cancellation.cancelledAt": -1, updatedAt: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .lean(),
        newBooking.countDocuments(filter),
        newBooking.countDocuments(base),
        newBooking.countDocuments({ $and: [base, purgeBefore(new Date(now.getTime() + 24 * 3600 * 1000))] }),
        newBooking.countDocuments({ $and: [base, purgeBefore(new Date(now.getTime() + 7 * 24 * 3600 * 1000))] }),
        newBooking.countDocuments({ ...base, "cancellation.cancelledAt": { $exists: true }, "cancellation.purgeAt": { $gt: now } }),
    ]);

    const bookings = docs.map((doc) => {
        const tests = [...new Set((doc.tableData || []).flatMap((row) => String(row.testName || "").split(",").map((t) => t.trim())).filter(Boolean))];
        const hasLifecycle = Boolean(doc.cancellation?.cancelledAt);
        const purgeAt = effectivePurgeAt(doc);
        return {
            bookingId: doc.bookingId,
            patientName: doc.patientName,
            age: doc.year,
            gender: doc.gender,
            patientPhone: doc.patientPhone,
            doctorName: doc.doctorName,
            franchisee: doc.createdbyuser,
            total: doc.total,
            bookedAt: doc.createdAt,
            tests,
            barcodes: [...new Set((doc.tableData || []).map((row) => row.barcodeId).filter(Boolean))],
            reportReady: Boolean(doc.isreportready),
            cancelledAt: doc.cancellation?.cancelledAt || doc.updatedAt,
            cancelledBy: doc.cancellation?.cancelledByName || "",
            reason: doc.cancellation?.reason || "",
            previousStatus: doc.cancellation?.previousStatus || "",
            retentionDays: doc.cancellation?.retentionDays || null,
            refundAmount: doc.cancellation?.walletAdjusted ? doc.cancellation.refundAmount : 0,
            purgeAt,
            legacy: !hasLifecycle,
            canRestore: hasLifecycle && doc.cancellation?.restorable !== false && purgeAt > now,
        };
    });

    return res.status(200).json({
        success: true,
        bookings,
        total,
        page,
        limit,
        stats: { cancelled: all, deletingIn24h: in24h, deletingIn7d: in7d, restorable },
        serverNow: now,
    });
});

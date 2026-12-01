import { newBooking } from "../models/NewBooking.model.js";
import { reports } from "../models/reportData.model.js";

/**
 * Booking lifecycle (newBooking.status):
 *
 *   On Hold              -> franchisee booking created, sample not yet accepted by lab
 *   pending              -> booking accepted / created by lab, results not entered yet
 *   Partially Completed  -> results saved but some result rows are still blank
 *   completed            -> all result rows saved, report ready (view/print/download)
 *   Hold / clinical      -> manual flags set from All Cases
 *   cancelled            -> booking cancelled / rejected (terminal)
 *
 * Saving results (labreport page) is what moves a booking to
 * Partially Completed / completed. A cancelled booking never changes status.
 */
const BOOKING_STATUS = Object.freeze({
    onHold: "On Hold",
    pending: "pending",
    partial: "Partially Completed",
    completed: "completed",
    hold: "Hold",
    clinical: "clinical",
    cancelled: "cancelled",
});

const CANCELLED_STATUS_VALUES = ["cancelled", "canceled"];

// Statuses a user may set manually via statusBookingcontroller.
const MANUAL_BOOKING_STATUSES = Object.freeze([BOOKING_STATUS.hold, BOOKING_STATUS.clinical, BOOKING_STATUS.pending]);

const normalizeStatus = (status) => String(status ?? "").trim().toLowerCase();

const isCancelledStatus = (status) => CANCELLED_STATUS_VALUES.includes(normalizeStatus(status));

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Maps a saved report's status to the booking status it implies. */
const resolveBookingStatusFromReport = (reportDoc = {}) => {
    const status = normalizeStatus(reportDoc?.status);
    if (status.includes("partial") || reportDoc?.completionMeta?.hasIncompleteValues) {
        return BOOKING_STATUS.partial;
    }
    return BOOKING_STATUS.completed;
};

/** Exact (case-insensitive) status filter for booking list queries. */
const buildBookingStatusFilter = (status) => {
    const normalized = normalizeStatus(status);
    if (!normalized) return null;
    if (CANCELLED_STATUS_VALUES.includes(normalized)) {
        return { $in: [...CANCELLED_STATUS_VALUES, "Cancelled", "Canceled"] };
    }
    return { $regex: `^${escapeRegex(String(status).trim())}$`, $options: "i" };
};

/**
 * Sets the booking status from its saved report. Never touches cancelled bookings.
 * Returns the updated booking (or null when nothing matched).
 */
const syncBookingStatusFromReport = async ({ bookingId, tenantId, reportDoc = null }) => {
    if (!bookingId) return null;

    const reportFilter = { bookingId };
    if (tenantId) reportFilter.tenantId = tenantId;

    const report = reportDoc || await reports.findOne(reportFilter).select("status completionMeta").lean();
    if (!report) return null;

    const bookingFilter = { bookingId, status: { $nin: [...CANCELLED_STATUS_VALUES, "Cancelled", "Canceled"] } };
    if (tenantId) bookingFilter.tenantId = tenantId;

    return newBooking.findOneAndUpdate(
        bookingFilter,
        { status: resolveBookingStatusFromReport(report), isreportready: true },
        { new: true }
    );
};

export {
    BOOKING_STATUS,
    CANCELLED_STATUS_VALUES,
    MANUAL_BOOKING_STATUSES,
    normalizeStatus,
    isCancelledStatus,
    resolveBookingStatusFromReport,
    buildBookingStatusFilter,
    syncBookingStatusFromReport,
};

/* ==========================================================================
   What belongs to a booking, per collection
   --------------------------------------------------------------------------
   Every target builds its filter from a batch of bookings of ONE tenant, so a
   cleanup never reaches into another tenant's data.
   Ledger entries (financial audit trail), franchisee targets and pre-printed
   barcode stock are intentionally NOT touched.
   ========================================================================== */

export const BOOKINGS_COLLECTION = "testbookings";

/**
 * Selectable scopes. "bookings" means the full cleanup: the booking itself
 * plus everything below (never a booking without its data, which would leave
 * orphans behind).
 */
export const SCOPES = Object.freeze([
    { key: "bookings", label: "Bookings (full - booking + all its data)", collections: [BOOKINGS_COLLECTION] },
    { key: "results", label: "Results (entered test values)", collections: ["bookedtestsvalues"] },
    { key: "reports", label: "Reports (saved report data)", collections: ["reports"] },
    { key: "pdf", label: "Customization / PDF (generated report pages)", collections: ["customizations", "offline_reports"] },
    { key: "invoices", label: "Invoices (saved bill PDFs)", collections: ["invoices"] },
    { key: "barcodes", label: "Sample barcode records", collections: ["acceptedbarcodes"] },
    { key: "messages", label: "Booking messages", collections: ["conversations"] },
    { key: "notifications", label: "Booking notifications", collections: ["notifications"] },
    { key: "links", label: "QR report links", collections: ["qrreportlinks"] },
]);

export const SCOPE_KEYS = Object.freeze(SCOPES.map((s) => s.key));
export const RELATED_SCOPE_KEYS = Object.freeze(SCOPE_KEYS.filter((k) => k !== "bookings"));

/** Normalises a requested scope list. "bookings" pulls in every related scope. */
export function normalizeScope(requested) {
    const list = (Array.isArray(requested) ? requested : [requested])
        .map((k) => String(k || "").trim())
        .filter((k) => SCOPE_KEYS.includes(k));
    const set = new Set(list.length ? list : ["bookings"]);
    if (set.has("bookings")) RELATED_SCOPE_KEYS.forEach((k) => set.add(k));
    return SCOPE_KEYS.filter((k) => set.has(k));
}

export const isFullScope = (scope) => scope.includes("bookings");

/**
 * Delete targets for one batch of bookings of one tenant.
 * batch: { tenantId, bookings: [{ _id, bookingId }], reportIds: [ObjectId] }
 * Returns [{ scope, collection, filter }] in safe deletion order
 * (related data first, the booking documents last).
 */
export function relatedTargets(batch, scope) {
    const { tenantId } = batch;
    const oids = batch.bookings.map((b) => b._id);
    const bookingIds = batch.bookings.map((b) => String(b.bookingId || "")).filter(Boolean);
    const reportIds = batch.reportIds || [];
    const byTenantBooking = { tenantId, bookingId: { $in: bookingIds } };
    const pdfFilter = reportIds.length
        ? { $or: [{ reportId: { $in: reportIds } }, byTenantBooking] }
        : byTenantBooking;

    const all = [
        { scope: "results", collection: "bookedtestsvalues", filter: { BookingId: { $in: oids } } },
        { scope: "pdf", collection: "customizations", filter: pdfFilter },
        { scope: "pdf", collection: "offline_reports", filter: pdfFilter },
        { scope: "reports", collection: "reports", filter: byTenantBooking },
        { scope: "invoices", collection: "invoices", filter: byTenantBooking },
        { scope: "barcodes", collection: "acceptedbarcodes", filter: byTenantBooking },
        { scope: "messages", collection: "conversations", filter: byTenantBooking },
        {
            scope: "notifications",
            collection: "notifications",
            filter: {
                "relatedData.bookingId": { $in: bookingIds },
                $or: [{ tenantId }, { "relatedData.tenantId": tenantId }],
            },
        },
        { scope: "links", collection: "qrreportlinks", filter: byTenantBooking },
        { scope: "bookings", collection: BOOKINGS_COLLECTION, filter: { _id: { $in: oids }, tenantId } },
    ];
    const wanted = new Set(scope);
    return all.filter((t) => wanted.has(t.scope) && (t.collection === BOOKINGS_COLLECTION ? oids.length : bookingIds.length || oids.length));
}

/** Indexes the per-booking lookups rely on (created if missing, never dropped). */
export const REQUIRED_INDEXES = Object.freeze([
    { collection: "bookedtestsvalues", key: { BookingId: 1 } },
    { collection: "reports", key: { tenantId: 1, bookingId: 1 } },
    { collection: "customizations", key: { reportId: 1 } },
    { collection: "customizations", key: { tenantId: 1, bookingId: 1 } },
    { collection: "offline_reports", key: { reportId: 1 } },
    { collection: "offline_reports", key: { tenantId: 1, bookingId: 1 } },
    { collection: "invoices", key: { tenantId: 1, bookingId: 1 } },
    { collection: "acceptedbarcodes", key: { tenantId: 1, bookingId: 1 } },
    { collection: "conversations", key: { tenantId: 1, bookingId: 1 } },
    { collection: "notifications", key: { "relatedData.bookingId": 1 } },
    { collection: "qrreportlinks", key: { tenantId: 1, bookingId: 1 } },
    { collection: BOOKINGS_COLLECTION, key: { tenantId: 1, createdAt: -1 } },
    { collection: BOOKINGS_COLLECTION, key: { createdAt: -1 } },
]);

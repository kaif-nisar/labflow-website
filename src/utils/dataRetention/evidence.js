/* ==========================================================================
   Documented-test evidence for a batch of bookings
   --------------------------------------------------------------------------
   A booking counts as documented when ANY of these says so:
     A  catalog      a booked test / panel / package contains a test with
                     isDocumentedTest = true
     B  results      bookedtestsvalues.EnteredValues has an entry with
                     isDocumented "true" (TestinputId "editorContent-<testId>")
     C  report       reports.CategoryAndTest[].tests[] rows with isDocumented,
                     reports.isdocumented, report test names (uniquetestArray)
     D  PDF          customizations.isdocumented for the booking's report
   Evidence that cannot be tied to a known test never lowers protection: it
   is reported as "unknown documented" and the booking is kept 12 months.

   Only small projections are read (no result values / HTML leave the server).
   ========================================================================== */
import { CatalogResolver } from "./catalog.js";

export const VALUES_COLLECTION = "bookedtestsvalues";
export const REPORTS_COLLECTION = "reports";
export const CUSTOMIZATIONS_COLLECTION = "customizations";

const HEX_IN_TEXT = /[0-9a-f]{24}/i;

// EnteredValues is stored as a Mixed field: normally an array of
// { TestinputId, currentvalue, isDocumented }, sometimes an object map.
const ENTERED_VALUES_ARRAY = {
    $cond: [
        { $isArray: "$EnteredValues" },
        "$EnteredValues",
        {
            $cond: [
                { $eq: [{ $type: "$EnteredValues" }, "object"] },
                { $map: { input: { $objectToArray: "$EnteredValues" }, as: "kv", in: "$$kv.v" } },
                [],
            ],
        },
    ],
};

export const DOCUMENTED_RESULT_IDS = {
    $map: {
        input: {
            $filter: {
                input: ENTERED_VALUES_ARRAY,
                as: "entry",
                cond: {
                    $and: [
                        { $eq: [{ $type: "$$entry" }, "object"] },
                        { $in: ["$$entry.isDocumented", [true, "true"]] },
                    ],
                },
            },
        },
        as: "entry",
        in: { $ifNull: ["$$entry.TestinputId", ""] },
    },
};

export const REPORT_DOCUMENTED_ROWS = {
    $reduce: {
        input: { $cond: [{ $isArray: "$CategoryAndTest" }, "$CategoryAndTest", []] },
        initialValue: 0,
        in: {
            $add: [
                "$$value",
                {
                    $cond: [
                        { $isArray: "$$this.tests" },
                        {
                            $size: {
                                $filter: {
                                    input: "$$this.tests",
                                    as: "row",
                                    cond: { $in: ["$$row.isDocumented", [true, "true"]] },
                                },
                            },
                        },
                        0,
                    ],
                },
            ],
        },
    },
};

const withOptions = (session) => (session ? { session } : {});

function emptyRaw() {
    return {
        resultTestIds: new Set(),
        resultUnknown: 0,
        reports: [],
        reportIds: [],
        customizationFlag: false,
    };
}

/**
 * Loads B, C and D for the given bookings.
 * Returns Map<booking _id string, raw evidence>.
 */
export async function loadRawEvidence(db, bookings, { session = null } = {}) {
    const raw = new Map();
    const byBookingId = new Map();
    bookings.forEach((booking) => {
        const entry = emptyRaw();
        raw.set(String(booking._id), entry);
        if (booking.bookingId) byBookingId.set(String(booking.bookingId), entry);
    });
    if (!bookings.length) return raw;

    const oids = bookings.map((b) => b._id);
    const bookingIds = [...byBookingId.keys()];
    const options = withOptions(session);

    const [values, reportRows] = await Promise.all([
        db.collection(VALUES_COLLECTION).aggregate([
            { $match: { BookingId: { $in: oids } } },
            { $project: { BookingId: 1, ids: DOCUMENTED_RESULT_IDS } },
        ], options).toArray(),
        bookingIds.length
            ? db.collection(REPORTS_COLLECTION).aggregate([
                { $match: { bookingId: { $in: bookingIds } } },
                {
                    $project: {
                        bookingId: 1,
                        tenantId: 1,
                        isdocumented: 1,
                        names: { $cond: [{ $isArray: "$uniquetestArray" }, "$uniquetestArray", []] },
                        docRows: REPORT_DOCUMENTED_ROWS,
                    },
                },
            ], options).toArray()
            : [],
    ]);

    values.forEach((doc) => {
        const entry = raw.get(String(doc.BookingId));
        if (!entry) return;
        (Array.isArray(doc.ids) ? doc.ids : []).forEach((testInputId) => {
            const match = String(testInputId ?? "").match(HEX_IN_TEXT);
            if (match) entry.resultTestIds.add(match[0].toLowerCase());
            else entry.resultUnknown += 1;
        });
    });

    const reportOwner = new Map();
    reportRows.forEach((report) => {
        const entry = byBookingId.get(String(report.bookingId));
        if (!entry) return;
        entry.reports.push({
            _id: report._id,
            tenantId: report.tenantId || null,
            flagged: report.isdocumented === true || report.isdocumented === "true",
            docRows: Number(report.docRows) || 0,
            names: (report.names || []).map((n) => String(n ?? "").trim()).filter(Boolean),
        });
        entry.reportIds.push(report._id);
        reportOwner.set(String(report._id), entry);
    });

    if (reportOwner.size) {
        const flagged = await db.collection(CUSTOMIZATIONS_COLLECTION).find(
            { reportId: { $in: reportRows.map((r) => r._id) }, isdocumented: { $in: [true, "true"] } },
            { projection: { reportId: 1 }, ...options }
        ).toArray();
        flagged.forEach((doc) => {
            const entry = reportOwner.get(String(doc.reportId));
            if (entry) entry.customizationFlag = true;
        });
    }
    return raw;
}

/** Test ids found in documented result entries (to prefetch from the catalog). */
export function resultTestIdsOf(rawMap) {
    const ids = [];
    rawMap.forEach((entry) => entry.resultTestIds.forEach((id) => ids.push(id)));
    return ids;
}

/**
 * Turns catalog resolution + raw evidence into the evidence object that
 * policy.classifyBooking expects.
 */
export function buildEvidence(booking, catalog, raw) {
    const resolved = catalog.resolveBooking(booking);
    const documented = new Map();
    const unknownDocumented = [];

    // A - catalog
    resolved.tests.forEach((test, key) => {
        if (test.documented) documented.set(test.id || key, test);
    });

    const entry = raw || emptyRaw();

    // B - documented result entries
    entry.resultTestIds.forEach((id) => {
        const test = catalog.testById(id);
        if (test) documented.set(test.id, { ...test, source: "result" });
        else unknownDocumented.push({ source: "result", detail: `result entry for unknown test ${id}` });
    });
    if (entry.resultUnknown) {
        unknownDocumented.push({ source: "result", detail: `${entry.resultUnknown} documented result entr${entry.resultUnknown === 1 ? "y" : "ies"} without a test id` });
    }

    // C - report test names that are documented tests
    entry.reports.forEach((report) => {
        catalog.testsByNames(report.tenantId || booking.tenantId, report.names).forEach((test) => {
            if (test.documented) documented.set(test.id, test);
        });
    });

    // C / D - documented rows that no identified test explains
    let rowsNeeded = 0;
    entry.reports.forEach((report) => {
        rowsNeeded = Math.max(rowsNeeded, report.docRows, report.flagged ? 1 : 0);
    });
    if (entry.customizationFlag) rowsNeeded = Math.max(rowsNeeded, 1);
    if (rowsNeeded > documented.size) {
        unknownDocumented.push({
            source: "report",
            detail: `${rowsNeeded - documented.size} documented report row(s) not tied to a known test`,
        });
    }

    return {
        documentedTests: [...documented.values()],
        unknownDocumented,
        unresolvedItems: resolved.unresolved,
    };
}

/** Prefetches everything buildEvidence needs for one tenant batch. */
export async function prepareCatalog(catalog, tenantId, bookings, rawMap) {
    await catalog.loadTenantNames(tenantId);
    await catalog.prefetchIds([...CatalogResolver.idsForBookings(bookings), ...resultTestIdsOf(rawMap)]);
    // report names may belong to a different tenant id on legacy rows
    const extraTenants = new Set();
    rawMap.forEach((entry) => entry.reports.forEach((r) => {
        if (r.tenantId && String(r.tenantId) !== String(tenantId)) extraTenants.add(String(r.tenantId));
    }));
    for (const extra of extraTenants) await catalog.loadTenantNames(extra);
}

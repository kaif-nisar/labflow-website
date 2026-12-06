/* ==========================================================================
   Data retention policy - the single source of truth for what may be deleted
   --------------------------------------------------------------------------
   Booking kind                                         Kept for
   ---------------------------------------------------  -------------------
   normal (no documented test)                          2 months
   documented, but every documented test is WIDAL       2 months
   documented with any other documented test            12 months
   uncertain (a test / result that cannot be identified) 12 months
   cancelled (documented or not)                        2 months, and never
                                                        while its restore
                                                        window is still open

   Safety rules built into this file:
   - The periods are constants. Nothing in the UI, the API or the settings
     can shorten them.
   - Every period gets one extra safety day.
   - Calendar months are clamped (30 Apr - 2 months = 28/29 Feb, not 2 Mar).
   - An independent minimum age in days is checked as well, so a bug in the
     calendar math can never make a young booking deletable.
   - Anything that cannot be identified is treated as documented (12 months).
   - A booking without a valid creation date is never deleted.

   This module is pure (no database access) so it can be unit tested.
   ========================================================================== */

export const DAY_MS = 24 * 60 * 60 * 1000;

export const CATEGORY = Object.freeze({
    NORMAL: "normal",
    WIDAL: "widal",
    DOCUMENTED: "documented",
    UNCERTAIN: "uncertain",
    CANCELLED: "cancelled",
});

export const RETENTION_POLICY = Object.freeze({
    months: Object.freeze({
        [CATEGORY.NORMAL]: 2,
        [CATEGORY.WIDAL]: 2,
        [CATEGORY.CANCELLED]: 2,
        [CATEGORY.DOCUMENTED]: 12,
        [CATEGORY.UNCERTAIN]: 12,
    }),
    // Independent floor: a booking younger than this many days is never
    // deletable, whatever the calendar math says.
    floorDays: Object.freeze({
        [CATEGORY.NORMAL]: 59,
        [CATEGORY.WIDAL]: 59,
        [CATEGORY.CANCELLED]: 59,
        [CATEGORY.DOCUMENTED]: 365,
        [CATEGORY.UNCERTAIN]: 365,
    }),
    safetyMarginDays: 1,
    // A cancelled booking whose cancellation lock is newer than this is being
    // restored / purged by a user right now.
    cancelLockStaleMs: 10 * 60 * 1000,
});

export const CATEGORY_LABELS = Object.freeze({
    [CATEGORY.NORMAL]: "Normal (no documented test)",
    [CATEGORY.WIDAL]: "Documented - WIDAL only",
    [CATEGORY.DOCUMENTED]: "Documented (protected 1 year)",
    [CATEGORY.UNCERTAIN]: "Not identifiable (protected 1 year)",
    [CATEGORY.CANCELLED]: "Cancelled",
});

// Same values as CANCELLED_STATUS_VALUES in ../bookingStatus.js (a unit test
// keeps the two lists in sync). Kept local so this module stays pure.
export const CANCELLED_STATUSES = Object.freeze(["cancelled", "canceled"]);
// Spellings found in stored data (old records were saved capitalised); use
// these in database filters, isCancelledStatus() for decisions.
export const CANCELLED_STATUS_VARIANTS = Object.freeze([
    ...CANCELLED_STATUSES,
    "Cancelled",
    "Canceled",
    "CANCELLED",
    "CANCELED",
]);

export function isCancelledStatus(status) {
    return CANCELLED_STATUSES.includes(String(status ?? "").trim().toLowerCase());
}

const WIDAL_PATTERN = /\bwidal\b/i;

/** True when a test name / short name identifies a WIDAL test. */
export function isWidalName(...names) {
    return names.some((name) => typeof name === "string" && WIDAL_PATTERN.test(name));
}

export function toValidDate(value) {
    if (value === null || value === undefined || value === "") return null;
    const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
    return Number.isFinite(date.getTime()) ? date : null;
}

/** Creation time encoded in a Mongo ObjectId (or its 24 hex string), else null. */
export function objectIdTime(id) {
    if (!id) return null;
    try {
        if (typeof id.getTimestamp === "function") {
            const t = id.getTimestamp().getTime();
            return Number.isFinite(t) ? t : null;
        }
    } catch {
        // fall through to the string form
    }
    const hex = String(id);
    if (!/^[0-9a-f]{24}$/i.test(hex)) return null;
    const seconds = parseInt(hex.slice(0, 8), 16);
    return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

/**
 * Shifts a date by whole calendar months in UTC. The day of month is clamped
 * to the last day of the target month (31 Mar - 1 month = 28/29 Feb).
 */
export function shiftMonthsUTC(date, deltaMonths) {
    const d = toValidDate(date);
    if (!d) return null;
    const monthIndex = d.getUTCMonth() + Number(deltaMonths || 0);
    const year = d.getUTCFullYear() + Math.floor(monthIndex / 12);
    const month = ((monthIndex % 12) + 12) % 12;
    const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    return new Date(Date.UTC(
        year,
        month,
        Math.min(d.getUTCDate(), lastDay),
        d.getUTCHours(),
        d.getUTCMinutes(),
        d.getUTCSeconds(),
        d.getUTCMilliseconds()
    ));
}

/**
 * The age of a booking is measured from the NEWEST of its createdAt and the
 * time inside its _id. A booking whose dates disagree is therefore treated as
 * the younger of the two (never deleted early).
 */
export function bookingReferenceDate(booking) {
    const times = [];
    const created = toValidDate(booking?.createdAt);
    if (created) times.push(created.getTime());
    const fromId = objectIdTime(booking?._id);
    if (fromId) times.push(fromId);
    if (!times.length) return null;
    return new Date(Math.max(...times));
}

/** The moment from which a booking of this category may be deleted. */
export function keepUntilFor(referenceDate, category) {
    const months = RETENTION_POLICY.months[category];
    if (!months) throw new Error(`Unknown retention category: ${category}`);
    const shifted = shiftMonthsUTC(referenceDate, months);
    if (!shifted) return null;
    return new Date(shifted.getTime() + RETENTION_POLICY.safetyMarginDays * DAY_MS);
}

/**
 * Upper bound for database candidate queries: every booking that could be
 * deletable in this category was created before this date. Deliberately a day
 * late (more candidates) - classifyBooking makes the real decision.
 */
export function candidateCutoff(category, now = new Date()) {
    const months = RETENTION_POLICY.months[category];
    const shifted = shiftMonthsUTC(now, -months);
    return new Date(shifted.getTime() + DAY_MS);
}

const formatDay = (date) => (date ? new Date(date).toISOString().slice(0, 10) : "-");

function joinNames(items, max = 4) {
    const names = [...new Set(items.map((t) => String(t.name || t.label || t.id || "?").trim()).filter(Boolean))];
    const shown = names.slice(0, max).join(", ");
    return names.length > max ? `${shown} +${names.length - max} more` : shown;
}

/**
 * Decides whether one booking may be deleted.
 *
 * booking:  { _id, status, createdAt, cancellation: { purgeAt, lockedAt } }
 * evidence: {
 *   documentedTests:   [{ id, name, isWidal, source }]  identified documented tests
 *   unknownDocumented: [{ source, detail }]             documented result that could not be identified
 *   unresolvedItems:   [{ type, id, name }]             booked items missing from the catalog
 *   error:             string                           evidence could not be loaded
 * }
 * Returns { category, eligible, reason, keepUntil, ageDays, hold }.
 */
export function classifyBooking(booking, evidence = {}, now = new Date()) {
    const nowDate = toValidDate(now) || new Date();
    const reference = bookingReferenceDate(booking);
    if (!reference) {
        return {
            category: CATEGORY.UNCERTAIN,
            eligible: false,
            reason: "Booking has no valid creation date - never deleted automatically",
            keepUntil: null,
            ageDays: null,
            hold: "noDate",
        };
    }
    const ageDays = Math.floor((nowDate.getTime() - reference.getTime()) / DAY_MS);

    if (isCancelledStatus(booking?.status)) {
        const keepUntil = keepUntilFor(reference, CATEGORY.CANCELLED);
        if (nowDate < keepUntil || ageDays < RETENTION_POLICY.floorDays[CATEGORY.CANCELLED]) {
            return {
                category: CATEGORY.CANCELLED,
                eligible: false,
                reason: `Cancelled, younger than 2 months - kept until ${formatDay(keepUntil)}`,
                keepUntil,
                ageDays,
                hold: "age",
            };
        }
        const purgeAt = toValidDate(booking?.cancellation?.purgeAt);
        if (purgeAt && purgeAt > nowDate) {
            return {
                category: CATEGORY.CANCELLED,
                eligible: false,
                reason: `Cancelled, restore window open until ${formatDay(purgeAt)}`,
                keepUntil: purgeAt,
                ageDays,
                hold: "restoreWindow",
            };
        }
        const lockedAt = toValidDate(booking?.cancellation?.lockedAt);
        if (lockedAt && nowDate.getTime() - lockedAt.getTime() < RETENTION_POLICY.cancelLockStaleMs) {
            return {
                category: CATEGORY.CANCELLED,
                eligible: false,
                reason: "Cancelled booking is being restored / deleted by a user right now",
                keepUntil,
                ageDays,
                hold: "locked",
            };
        }
        return {
            category: CATEGORY.CANCELLED,
            eligible: true,
            reason: "Cancelled and older than 2 months",
            keepUntil,
            ageDays,
            hold: null,
        };
    }

    if (evidence?.error) {
        return {
            category: CATEGORY.UNCERTAIN,
            eligible: false,
            reason: `Documented tests could not be verified (${evidence.error}) - not deleted`,
            keepUntil: null,
            ageDays,
            hold: "evidenceError",
        };
    }

    const documented = Array.isArray(evidence?.documentedTests) ? evidence.documentedTests : [];
    const unknown = Array.isArray(evidence?.unknownDocumented) ? evidence.unknownDocumented : [];
    const unresolved = Array.isArray(evidence?.unresolvedItems) ? evidence.unresolvedItems : [];
    const nonWidal = documented.filter((t) => !t.isWidal);

    let category;
    let reason;
    if (nonWidal.length) {
        category = CATEGORY.DOCUMENTED;
        reason = `Documented test: ${joinNames(nonWidal)}`;
    } else if (unknown.length || unresolved.length) {
        category = CATEGORY.UNCERTAIN;
        const parts = [];
        if (unknown.length) parts.push(`${unknown.length} documented result(s) not identifiable`);
        if (unresolved.length) parts.push(`test(s) no longer in catalog: ${joinNames(unresolved)}`);
        reason = parts.join("; ");
    } else if (documented.length) {
        category = CATEGORY.WIDAL;
        reason = `Only WIDAL documented: ${joinNames(documented)}`;
    } else {
        category = CATEGORY.NORMAL;
        reason = "No documented test";
    }

    const keepUntil = keepUntilFor(reference, category);
    const eligible = nowDate >= keepUntil && ageDays >= RETENTION_POLICY.floorDays[category];
    return {
        category,
        eligible,
        reason: eligible ? reason : `${reason} - kept until ${formatDay(keepUntil)}`,
        keepUntil,
        ageDays,
        hold: eligible ? null : "age",
    };
}

/** Human readable policy rows for the UI. */
export function describePolicy() {
    return [
        { category: CATEGORY.NORMAL, label: CATEGORY_LABELS[CATEGORY.NORMAL], months: RETENTION_POLICY.months[CATEGORY.NORMAL] },
        { category: CATEGORY.WIDAL, label: CATEGORY_LABELS[CATEGORY.WIDAL], months: RETENTION_POLICY.months[CATEGORY.WIDAL] },
        { category: CATEGORY.CANCELLED, label: CATEGORY_LABELS[CATEGORY.CANCELLED], months: RETENTION_POLICY.months[CATEGORY.CANCELLED] },
        { category: CATEGORY.DOCUMENTED, label: CATEGORY_LABELS[CATEGORY.DOCUMENTED], months: RETENTION_POLICY.months[CATEGORY.DOCUMENTED] },
        { category: CATEGORY.UNCERTAIN, label: CATEGORY_LABELS[CATEGORY.UNCERTAIN], months: RETENTION_POLICY.months[CATEGORY.UNCERTAIN] },
    ];
}

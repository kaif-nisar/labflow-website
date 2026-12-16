/* ==========================================================================
   Report hold for a negative booking wallet
   --------------------------------------------------------------------------
   A franchise books cases on its prepaid booking wallet. While the wallet of
   the account that booked a case is below Rs 0, no report of that booking may
   leave the system as a PDF:
     - not from any portal (the lab, its staff, the franchise network),
     - not from the public QR code / WhatsApp download page,
     - not by email.
   Every report route calls this module on the server, so no page, script or
   hand-made request can skip it.

   The wallet checked is the one the booking was charged to: the account in
   booking.createdBy (a staff account spends its parent's wallet, so a staff
   row is resolved to its parent). A booking made by the lab itself is never
   charged to a wallet and is never held. An overdraft permission does not
   lift the hold: it only lets a booking be made, the report still waits until
   the wallet is back to Rs 0 or more.

   The check reads the live balance every time, so a recharge releases the
   reports immediately. If the check itself fails, the callers refuse the
   download (fail closed) instead of letting the report through.
   ========================================================================== */
import mongoose from "mongoose";
import { reports } from "../models/reportData.model.js";
import { newBooking } from "../models/NewBooking.model.js";
import { User } from "../models/user.model.js";
import { NETWORK_ROLES, ROLE_LABELS, idOf } from "./franchiseHierarchy.js";
import { formatInr, resolveDueContact } from "./reportPaymentGate.js";

export const WALLET_HOLD_CODE = "WALLET_NEGATIVE";

const BOOKING_FIELDS = "bookingId tenantId createdBy patientName date createdAt";
const REPORT_FIELDS = "bookingId tenantId createdBy patientName";
const ACCOUNT_FIELDS = "fullName username role parentUser bookingWallet tenantId";
const LOOKUP_BATCH = 10;

const roundMoney = (value) => {
    const amount = Number(value);
    return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : 0;
};

const titleCase = (value) => String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .replace(/(^|[\s.'-])(\p{L})/gu, (_, sep, ch) => sep + ch.toUpperCase());

const tenantScope = (tenantId) => {
    const id = idOf(tenantId);
    return id ? { tenantId: id } : {};
};

/** Pure decision for one wallet account (null = no wallet behind the booking). */
export function evaluateWalletHold(account) {
    if (!account) return { held: false, reason: "no-wallet" };
    const balance = roundMoney(account.bookingWallet);
    // Math.round(-0.004 * 100) is -0, and -0 < 0 is false: paise noise never holds.
    return balance < 0
        ? { held: true, reason: "negative", balance }
        : { held: false, reason: "ok", balance };
}

/**
 * The report and booking a report key names. The key may be a report _id, a
 * booking ID or a booking _id (the same keys the PDF routes accept). Without
 * a tenant (public / email routes) only the report itself is trusted to say
 * which lab and booking it belongs to.
 */
async function resolveReportKey(reportKey, tenantId = null) {
    const key = String(reportKey ?? "").trim();
    if (!key) return { report: null, booking: null };

    const scope = tenantScope(tenantId);
    const isObjectIdKey = mongoose.isValidObjectId(key);

    let report = null;
    if (isObjectIdKey) {
        report = await reports.findOne({ _id: key, ...scope }).select(REPORT_FIELDS).lean();
    }
    if (!report) {
        report = await reports.findOne({ bookingId: key, ...scope }).select(REPORT_FIELDS).lean();
    }

    const bookingTenant = report?.tenantId || idOf(tenantId) || null;
    let booking = null;
    if (bookingTenant) {
        booking = await newBooking
            .findOne({ tenantId: bookingTenant, bookingId: report?.bookingId || key })
            .select(BOOKING_FIELDS)
            .lean();
        if (!booking && !report && isObjectIdKey) {
            booking = await newBooking.findOne({ _id: key, tenantId: bookingTenant }).select(BOOKING_FIELDS).lean();
        }
    }
    return { report, booking };
}

/** The account whose wallet paid for the booking, or null when none did. */
function loadWalletAccount(ownerId, tenantId, cache) {
    const id = idOf(ownerId);
    if (!id || !mongoose.isValidObjectId(id)) return Promise.resolve(null);

    const cacheKey = `${idOf(tenantId)}:${id}`;
    if (!cache.has(cacheKey)) {
        cache.set(cacheKey, (async () => {
            const scope = tenantScope(tenantId);
            let account = await User.findOne({ _id: id, ...scope }).select(ACCOUNT_FIELDS).lean();
            // Staff book for their parent account and spend the parent's wallet.
            if (account?.role === "staff") {
                const parentId = idOf(account.parentUser);
                account = parentId && mongoose.isValidObjectId(parentId)
                    ? await User.findOne({ _id: parentId, ...scope }).select(ACCOUNT_FIELDS).lean()
                    : null;
            }
            // The lab (admin) never books on a wallet: its cases are never held.
            return account && NETWORK_ROLES.includes(account.role) ? account : null;
        })());
    }
    return cache.get(cacheKey);
}

/**
 * Hold for one booking whose rows are already loaded (the public routes have
 * the booking from the payment gate). Returns null when the report may go out.
 */
export async function getBookingWalletHold({ tenantId = null, booking = null, report = null, cache = new Map() } = {}) {
    const ownerId = booking?.createdBy || report?.createdBy;
    if (!ownerId) return null;

    const scopeTenant = booking?.tenantId || report?.tenantId || tenantId || null;
    const account = await loadWalletAccount(ownerId, scopeTenant, cache);
    const decision = evaluateWalletHold(account);
    if (!decision.held) return null;

    return {
        bookingId: String(booking?.bookingId || report?.bookingId || "").trim(),
        patientName: titleCase(booking?.patientName || report?.patientName),
        account: {
            id: String(account._id),
            name: titleCase(account.fullName) || String(account.username || "").trim(),
            username: String(account.username || "").trim(),
            role: account.role,
            roleLabel: ROLE_LABELS[account.role] || "Franchise",
        },
        balance: decision.balance,
    };
}

/**
 * Holds for every report key given (one per held booking, in key order).
 * tenantId scopes the lookups to the signed-in lab; leave it null only on
 * routes where the report row itself decides the lab.
 */
export async function findReportWalletHolds(reportKeys, { tenantId = null } = {}) {
    const keys = [...new Set(
        (Array.isArray(reportKeys) ? reportKeys : [reportKeys])
            .map((key) => (key && typeof key === "object" && key._id ? String(key._id) : String(key ?? "")).trim())
            .filter(Boolean)
    )];

    const cache = new Map();
    const holds = new Map();
    for (let start = 0; start < keys.length; start += LOOKUP_BATCH) {
        const batch = keys.slice(start, start + LOOKUP_BATCH);
        const results = await Promise.all(batch.map(async (key) => {
            const { report, booking } = await resolveReportKey(key, tenantId);
            return getBookingWalletHold({ tenantId, booking, report, cache });
        }));
        results.forEach((hold, index) => {
            if (hold) holds.set(hold.bookingId || batch[index], hold);
        });
    }
    return [...holds.values()];
}

const describeAccount = (account) => {
    const name = account?.name || "the booking account";
    const details = [account?.roleLabel, account?.username && account.username !== name ? account.username : ""]
        .filter(Boolean)
        .join(", ");
    return details ? `${name} (${details})` : name;
};

const buildPortalMessage = (holds) => {
    if (holds.length === 1) {
        const [hold] = holds;
        return `This report cannot be downloaded because the wallet balance of ${describeAccount(hold.account)}, `
            + `the account that booked it, is negative (${formatInr(hold.balance)}). `
            + `PDF download, print and sharing stay blocked until the wallet is recharged to ${formatInr(0)} or more.`;
    }

    const byAccount = new Map();
    for (const hold of holds) {
        const entry = byAccount.get(hold.account.id) || { account: hold.account, balance: hold.balance, bookings: [] };
        entry.bookings.push(hold.bookingId || "?");
        byAccount.set(hold.account.id, entry);
    }
    const lines = [...byAccount.values()].map((entry) =>
        `${describeAccount(entry.account)}: balance ${formatInr(entry.balance)} (booking ${entry.bookings.join(", ")})`
    );
    return `${holds.length} of the selected reports cannot be downloaded because the wallet balance of the account that booked them is negative. `
        + `${lines.join("; ")}. `
        + `Nothing was downloaded. Recharge the wallet to ${formatInr(0)} or more, or leave these reports out of the selection.`;
};

const buildPublicMessage = (contact) => {
    const who = contact?.phone
        ? ` Please contact ${contact.name || contact.labName || "the lab"} on ${contact.phone}.`
        : " Please contact the lab or collection centre where your sample was taken.";
    return `Your report is on hold and cannot be downloaded right now.${who}`;
};

/**
 * Patient-facing hold for the public routes (QR code / WhatsApp link / email):
 * the 402 body, or null when the report may go out. `booking` is the row the
 * payment gate already loaded (it carries createdBy); without it the report
 * key is resolved here, scoped to tenantId when one is known.
 */
export async function getPublicWalletHoldPayload({ reportKey = "", booking = null, report = null, tenantId = null } = {}) {
    const holds = booking
        ? [await getBookingWalletHold({ booking, report })].filter(Boolean)
        : await findReportWalletHolds([reportKey], { tenantId });
    if (!holds.length) return null;

    let contactBooking = booking;
    let contactReport = report;
    if (!contactBooking) {
        ({ booking: contactBooking, report: contactReport } = await resolveReportKey(reportKey, tenantId));
    }
    const contactTenant = contactBooking?.tenantId || contactReport?.tenantId || tenantId || null;
    const contact = contactTenant
        ? await resolveDueContact({ tenantId: contactTenant, booking: contactBooking, report: contactReport }).catch(() => null)
        : null;
    return buildWalletHoldPayload(holds, { audience: "public", contact });
}

/**
 * JSON body sent with HTTP 402 when a report is held.
 * audience "portal": names the account and its balance (lab and franchise portals).
 * audience "public": patient-facing, never reveals a wallet or a balance.
 */
export function buildWalletHoldPayload(holds, { audience = "portal", contact = null, settingsSaved = false } = {}) {
    const list = Array.isArray(holds) ? holds.filter(Boolean) : [holds].filter(Boolean);
    const first = list[0] || {};
    const booking = { bookingId: first.bookingId || "", patientName: first.patientName || "" };

    if (audience === "public") {
        return {
            success: false,
            code: WALLET_HOLD_CODE,
            title: "Report on hold",
            message: buildPublicMessage(contact),
            booking,
            contact,
        };
    }

    return {
        success: false,
        code: WALLET_HOLD_CODE,
        title: "Report download blocked: wallet balance is negative",
        message: buildPortalMessage(list),
        booking,
        account: first.account || null,
        balance: first.balance ?? null,
        balanceText: first.balance != null ? formatInr(first.balance) : "",
        holds: list.map((hold) => ({ ...hold, balanceText: formatInr(hold.balance) })),
        ...(settingsSaved ? { settingsSaved: true } : {}),
    };
}

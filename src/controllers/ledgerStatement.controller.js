/**
 * Track Ledger — account statement API (page: private/pages/pages/fullLedger.*).
 *
 *   GET /api/v1/user/ledger-statement/accounts
 *       The signed-in account (staff resolve to their parent) and its whole
 *       downline, found through User.createdBy inside the same tenant.
 *
 *   GET /api/v1/user/ledger-statement?account=<id|all>&from=<ISO>&to=<ISO>
 *       Statement for one account of that network, or for all of it together.
 *       The browser sends `from` / `to` as exact instants (its local day
 *       bounds), so the period matches the user's calendar, not the server's.
 *
 * What a statement holds:
 *   entries      ledger rows (plus inventory orders, which take money from the
 *                booking wallet without writing a ledger row), each classified
 *                and given a running wallet balance
 *   bookings     the bookings the entries point to, plus every booking the
 *                account(s) registered in the period, with patient payments
 *   collections  patient payments received in the period
 *   accounts     per account: opening, credits, debits, closing balance
 *
 * Wallet balance rules:
 *   - A ledger row with a stored balanceAfterTransaction changed the wallet;
 *     the stored value is what the wallet really was.
 *   - Inventory orders changed the wallet but store no balance: balance moves
 *     by the order total.
 *   - Any other row (a lab-side booking, a cancellation of one) never touched
 *     a wallet and carries no balance.
 *   - Opening balance = last stored balance before the period; failing that,
 *     the balance before the first wallet row of the period or after it;
 *     failing that, the wallet balance the account has now.
 */
import mongoose from "mongoose";
import { Ledger } from "../models/ledger.model.js";
import { User } from "../models/user.model.js";
import { newBooking } from "../models/NewBooking.model.js";
import { orders } from "../models/order.model.js";
import { computePaymentFields, getNetPayable, roundMoney } from "../utils/bookingPayment.js";
import { isCancelledStatus } from "../utils/bookingStatus.js";

const { Types } = mongoose;

const MAX_RANGE_DAYS = 372; // a full financial year plus a few days
const MAX_ENTRIES = 20000;
const MAX_BOOKINGS = 20000;
const MAX_TREE_DEPTH = 6;
const DAY_MS = 24 * 60 * 60 * 1000;

const NETWORK_ROLES = ["superFranchisee", "franchisee", "subFranchisee"];
const ACCOUNT_SELECT = "_id fullName username role createdBy bookingWallet overdraftAllowed overdraftLimit isActive";
const LEDGER_SELECT = [
    "_id", "userId", "transactionId", "amount", "type", "balanceAfterTransaction",
    "description", "remarks", "receivedFrom", "testDetails", "testName", "sampleBarcodeId",
    "patientName", "createdAt", "discountamount", "discountunit", "caseId",
].join(" ");
const BOOKING_SELECT = [
    "_id", "bookingId", "patientName", "year", "gender", "patientPhone", "doctorName", "savedDoctor",
    "labName", "savedLab", "status", "isreportready", "total", "discountamount", "discountunit",
    "paymentTracked", "paymentMode", "payments", "selectedItems.itemName", "selectedItems.itemType",
    "selectedItems.price", "tableData.testName", "tableData.barcodeId", "cancellation.cancelledAt",
    "cancellation.reason", "createdBy", "createdAt", "subFranchisee",
].join(" ");

const CATEGORY_LABELS = Object.freeze({
    booking: "Booking",
    booking_restored: "Booking restored",
    refund: "Cancellation refund",
    edit_refund: "Refund (tests removed)",
    commission: "Commission",
    commission_reversal: "Commission reversal",
    wallet_in: "Wallet top-up",
    wallet_out: "Wallet transfer",
    inventory: "Inventory order",
    adjustment: "Adjustment",
});

/* ------------------------------------------------------------------ helpers */

const idOf = (value) => (value && value._id ? String(value._id) : value ? String(value) : "");
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const signed = (type, amount) => (type === "credit" ? amount : -amount);
const titleCase = (text) => String(text || "").trim().replace(/\s+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const displayName = (user) => titleCase(user?.fullName) || user?.username || "Unknown account";

class StatementError extends Error {
    constructor(status, message) {
        super(message);
        this.status = status;
    }
}

const ownerIdOf = (user) => (user?.role === "staff" && user?.parentUser ? idOf(user.parentUser) : idOf(user?._id));
const tenantIdOf = (user) => idOf(user?.tenantId);

/** Runs `worker` over `items`, at most `size` at a time. */
async function inChunks(items, size, worker) {
    const out = [];
    for (let i = 0; i < items.length; i += size) {
        out.push(...(await Promise.all(items.slice(i, i + size).map(worker))));
    }
    return out;
}

/** The owner account and its whole downline (breadth first, by createdBy). */
async function loadNetwork(req) {
    const ownerId = ownerIdOf(req.user);
    const tenantId = tenantIdOf(req.user);
    if (!Types.ObjectId.isValid(ownerId) || !Types.ObjectId.isValid(tenantId)) {
        throw new StatementError(400, "Your account is missing its lab details. Sign in again.");
    }

    const owner = await User.findOne({ _id: ownerId, tenantId }).select(ACCOUNT_SELECT).lean();
    if (!owner) throw new StatementError(404, "Account not found.");

    const accounts = [{ ...owner, depth: 0, parentId: null }];
    const seen = new Set([idOf(owner._id)]);
    let frontier = [owner._id];

    for (let depth = 1; depth <= MAX_TREE_DEPTH && frontier.length; depth += 1) {
        const children = await User.find({ tenantId, createdBy: { $in: frontier }, role: { $in: NETWORK_ROLES } })
            .select(ACCOUNT_SELECT)
            .sort({ fullName: 1 })
            .lean();
        frontier = [];
        for (const child of children) {
            const id = idOf(child._id);
            if (seen.has(id)) continue;
            seen.add(id);
            accounts.push({ ...child, depth, parentId: idOf(child.createdBy) });
            frontier.push(child._id);
        }
    }

    // Parent first, then its children (depth-first order for the picker)
    const byParent = new Map();
    accounts.slice(1).forEach((a) => {
        if (!byParent.has(a.parentId)) byParent.set(a.parentId, []);
        byParent.get(a.parentId).push(a);
    });
    const ordered = [];
    const walk = (account) => {
        ordered.push(account);
        (byParent.get(idOf(account._id)) || []).forEach(walk);
    };
    walk(accounts[0]);

    return { owner, tenantId, accounts: ordered };
}

const publicAccount = (a) => ({
    id: idOf(a._id),
    name: displayName(a),
    username: a.username || "",
    role: a.role || "",
    depth: a.depth || 0,
    parentId: a.parentId || null,
    wallet: roundMoney(a.bookingWallet),
    overdraftAllowed: Boolean(a.overdraftAllowed),
    overdraftLimit: roundMoney(a.overdraftLimit),
    isActive: a.isActive !== false,
});

function parsePeriod(query) {
    const from = new Date(String(query.from || ""));
    const to = new Date(String(query.to || ""));
    if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
        throw new StatementError(400, "Choose a valid start and end date.");
    }
    if (from > to) throw new StatementError(400, "The start date must be before the end date.");
    if (to - from > MAX_RANGE_DAYS * DAY_MS) {
        throw new StatementError(400, `Choose a period of at most ${MAX_RANGE_DAYS} days (one financial year).`);
    }
    return { from, to };
}

/* ----------------------------------------------------------- classification */

const isCancelTxn = (txn) => /^#CNL/.test(String(txn || ""));
const isRestoreTxn = (txn) => /^#RST/.test(String(txn || ""));
const isEditTxn = (txn) => /^#EDT/.test(String(txn || ""));

function classify(entry) {
    const credit = entry.type === "credit";
    const txn = entry.transactionId;
    const description = String(entry.description || "");
    if (isCancelTxn(txn)) return credit ? "refund" : "commission_reversal";
    if (isRestoreTxn(txn)) return credit ? "commission" : "booking_restored";
    if (isEditTxn(txn)) {
        // booking edits: rows of the accounts above name the account below
        if (entry.receivedFrom) return credit ? "commission" : "commission_reversal";
        // the booker's wallet: removed tests refunded / added tests charged
        if (isNum(entry.balanceAfterTransaction)) return credit ? "edit_refund" : "booking";
        // the lab's record of a lab booking following its new total
        return "adjustment";
    }
    if (entry.caseId || /^booking for\b/i.test(description)) return credit ? "commission" : "booking";
    // Commission rows of a booking whose caseId was never written
    if (credit && (entry.testDetails || []).some((d) => isNum(d?.commissionAmount))) return "commission";
    if (credit && /(received|amount added|increased|top.?up|recharge|subscription payment)/i.test(description)) return "wallet_in";
    if (!credit && /(transferred|assigned|deduct|withdraw)/i.test(description)) return "wallet_out";
    return "adjustment";
}

const ID_IN_TEXT = /\bID:\s*([a-f0-9]{24})\b/i;

/** Human narration for a row; replaces raw user ids with names. */
function narrate(entry, category, booking, names) {
    const description = String(entry.description || "").trim();
    const bookingNo = booking?.bookingId || description.replace(/^booking for\s*/i, "");
    // edit rows say what changed ("Tests added to booking ...", "Refund for tests removed ...")
    if (isEditTxn(entry.transactionId) && description) return description;
    switch (category) {
        case "booking":
            return `Booking ${bookingNo}`.trim();
        case "commission":
            return isRestoreTxn(entry.transactionId)
                ? `Commission restored · booking ${booking?.bookingId || ""}`.trim()
                : `Commission on booking ${bookingNo}`.trim();
        default: {
            const match = description.match(ID_IN_TEXT);
            if (match && names.has(match[1])) {
                return description.replace(ID_IN_TEXT, names.get(match[1]).name).replace(/\s+/g, " ");
            }
            return description || CATEGORY_LABELS[category] || "Transaction";
        }
    }
}

/** Who the money came from / went to, as far as the row tells. */
function counterpartyOf(entry, category, names, byUsername) {
    const match = String(entry.description || "").match(ID_IN_TEXT);
    if (match && names.has(match[1])) return names.get(match[1]);
    if (entry.receivedFrom) {
        const known = byUsername.get(String(entry.receivedFrom).toLowerCase());
        return known || { id: null, name: entry.receivedFrom, role: "" };
    }
    if (category === "wallet_in" || category === "wallet_out") {
        const text = String(entry.description || "");
        const tail = text.includes(":") ? text.split(":").pop().trim() : "";
        if (tail && !/^[a-f0-9]{24}$/i.test(tail)) return { id: null, name: titleCase(tail), role: "" };
    }
    return null;
}

/* ------------------------------------------------------------------ booking */

function shapeBooking(b, ownIds, period) {
    const cancelled = isCancelledStatus(b.status);
    const items = (Array.isArray(b.selectedItems) && b.selectedItems.length)
        ? b.selectedItems.map((i) => ({ name: i.itemName || "", type: i.itemType || "test", price: roundMoney(i.price) }))
        : (b.tableData || []).filter((t) => t.testName).map((t) => ({ name: t.testName, type: "test", price: null }));
    const barcodes = [...new Set((b.tableData || []).map((t) => t.barcodeId).filter(Boolean))];
    const tracked = Boolean(b.paymentTracked);
    const pay = tracked ? computePaymentFields(b) : null;
    const createdAt = b.createdAt ? new Date(b.createdAt) : null;

    return {
        ref: idOf(b._id),
        bookingId: b.bookingId || "",
        account: idOf(b.createdBy),
        own: ownIds.has(idOf(b.createdBy)) && Boolean(createdAt) && createdAt >= period.from && createdAt <= period.to,
        at: createdAt,
        patient: {
            name: titleCase(b.patientName),
            age: String(b.year || "").trim(),
            gender: String(b.gender || "").trim(),
            phone: b.patientPhone ? String(b.patientPhone) : "",
        },
        doctor: titleCase(b.savedDoctor || b.doctorName),
        lab: titleCase(b.savedLab || b.labName),
        subFranchisee: titleCase(b.subFranchisee),
        status: b.status || "",
        reportReady: Boolean(b.isreportready),
        cancelled,
        cancelledAt: cancelled ? b.cancellation?.cancelledAt || null : null,
        cancelReason: cancelled ? b.cancellation?.reason || "" : "",
        items,
        barcodes,
        gross: roundMoney(b.total),
        discount: roundMoney(Math.min(Math.max(Number(b.discountamount) || 0, 0), Number(b.total) || 0)),
        discountPct: roundMoney(b.discountunit),
        net: getNetPayable(b),
        paymentTracked: tracked,
        paid: tracked ? pay.amountPaid : null,
        due: tracked ? pay.dueAmount : null,
        paymentStatus: tracked ? pay.paymentStatus : "untracked",
        paymentMode: b.paymentMode || "",
        payments: (b.payments || []).map((p) => ({
            at: p.receivedAt || null,
            amount: roundMoney(p.amount),
            mode: p.mode || "Cash",
            note: p.note || "",
            by: titleCase(p.receivedByName),
        })),
    };
}

/* ---------------------------------------------------------------- balances */

async function lastBalanceBefore(userId, from) {
    const row = await Ledger.findOne({ userId, createdAt: { $lt: from }, balanceAfterTransaction: { $type: "number" } })
        .sort({ createdAt: -1, _id: -1 })
        .select("balanceAfterTransaction")
        .lean();
    return row ? row.balanceAfterTransaction : null;
}

async function firstBalanceAfter(userId, to) {
    const row = await Ledger.findOne({ userId, createdAt: { $gt: to }, balanceAfterTransaction: { $type: "number" } })
        .sort({ createdAt: 1, _id: 1 })
        .select("balanceAfterTransaction amount type")
        .lean();
    return row ? row.balanceAfterTransaction - signed(row.type, Number(row.amount) || 0) : null;
}

/* --------------------------------------------------------------- endpoints */

const respondError = (res, error) => {
    if (error instanceof StatementError) return res.status(error.status).json({ success: false, message: error.message });
    console.error("Ledger statement error:", error);
    return res.status(500).json({ success: false, message: "Could not load the statement. Try again." });
};

export const getStatementAccounts = async (req, res) => {
    try {
        const { owner, accounts } = await loadNetwork(req);
        const tenant = req.user?.tenantId || {};
        return res.status(200).json({
            success: true,
            modelType: tenant.modelType || "",
            tenantName: tenant.name || "",
            self: idOf(owner._id),
            accounts: accounts.map(publicAccount),
        });
    } catch (error) {
        return respondError(res, error);
    }
};

export const getLedgerStatement = async (req, res) => {
    try {
        const period = parsePeriod(req.query);
        const { owner, tenantId, accounts } = await loadNetwork(req);
        const requested = String(req.query.account || "").trim() || idOf(owner._id);
        const scope = requested === "all" ? "all" : "account";

        let selected;
        if (scope === "all") {
            selected = accounts;
        } else {
            const match = accounts.find((a) => idOf(a._id) === requested);
            if (!match) throw new StatementError(403, "You can only view your own account or accounts in your network.");
            selected = [match];
        }

        const ids = selected.map((a) => a._id);
        const ownIds = new Set(ids.map(idOf));

        const [entryDocs, ownBookingDocs, collectionDocs, orderDocs] = await Promise.all([
            Ledger.find({ userId: { $in: ids }, createdAt: { $gte: period.from, $lte: period.to } })
                .sort({ createdAt: 1, _id: 1 })
                .limit(MAX_ENTRIES + 1)
                .select(LEDGER_SELECT)
                .lean(),
            newBooking.find({ tenantId, createdBy: { $in: ids }, createdAt: { $gte: period.from, $lte: period.to } })
                .sort({ createdAt: 1 })
                .limit(MAX_BOOKINGS + 1)
                .select(BOOKING_SELECT)
                .lean(),
            newBooking.find({ tenantId, createdBy: { $in: ids }, "payments.receivedAt": { $gte: period.from, $lte: period.to } })
                .limit(MAX_BOOKINGS)
                .select(BOOKING_SELECT)
                .lean(),
            orders.find({ createdBy: { $in: ids }, createdAt: { $gte: period.from, $lte: period.to } })
                .sort({ createdAt: 1 })
                .select("_id invoiceId total products.title products.quantity products.price orderStatus createdBy createdAt")
                .lean(),
        ]);

        const entriesTruncated = entryDocs.length > MAX_ENTRIES;
        const bookingsTruncated = ownBookingDocs.length > MAX_BOOKINGS;
        if (entriesTruncated) entryDocs.length = MAX_ENTRIES;
        if (bookingsTruncated) ownBookingDocs.length = MAX_BOOKINGS;

        // Bookings: the account's own ones, those its ledger rows point to, and those it collected on
        const bookingMap = new Map();
        [...ownBookingDocs, ...collectionDocs].forEach((b) => bookingMap.set(idOf(b._id), b));
        const missingCaseIds = [...new Set(entryDocs.map((e) => idOf(e.caseId)).filter((id) => id && !bookingMap.has(id)))];
        if (missingCaseIds.length) {
            const linked = await newBooking.find({ _id: { $in: missingCaseIds }, tenantId }).select(BOOKING_SELECT).lean();
            linked.forEach((b) => bookingMap.set(idOf(b._id), b));
        }

        // Names for ids / usernames written into ledger rows
        const names = new Map();
        const byUsername = new Map();
        const remember = (u) => {
            const info = { id: idOf(u._id), name: displayName(u), role: u.role || "" };
            names.set(info.id, info);
            if (u.username) byUsername.set(String(u.username).toLowerCase(), info);
        };
        accounts.forEach(remember);
        const unknownIds = new Set();
        const unknownUsernames = new Set();
        entryDocs.forEach((e) => {
            const match = String(e.description || "").match(ID_IN_TEXT);
            if (match && !names.has(match[1])) unknownIds.add(match[1]);
            if (e.receivedFrom && !byUsername.has(String(e.receivedFrom).toLowerCase())) unknownUsernames.add(String(e.receivedFrom).toLowerCase());
        });
        if (unknownIds.size || unknownUsernames.size) {
            const others = await User.find({
                tenantId,
                $or: [{ _id: { $in: [...unknownIds] } }, { username: { $in: [...unknownUsernames] } }],
            }).select("_id fullName username role").lean();
            others.forEach(remember);
        }

        // Opening balance per account
        const firstWalletRow = new Map();
        entryDocs.forEach((e) => {
            const key = idOf(e.userId);
            if (isNum(e.balanceAfterTransaction) && !firstWalletRow.has(key)) firstWalletRow.set(key, e);
        });
        const openings = new Map();
        await inChunks(selected, 20, async (account) => {
            const key = idOf(account._id);
            let opening = await lastBalanceBefore(account._id, period.from);
            if (opening === null && firstWalletRow.has(key)) {
                const first = firstWalletRow.get(key);
                opening = first.balanceAfterTransaction - signed(first.type, Number(first.amount) || 0);
            }
            if (opening === null) opening = await firstBalanceAfter(account._id, period.to);
            if (opening === null) opening = Number(account.bookingWallet) || 0;
            openings.set(key, roundMoney(opening));
        });

        // Rows: ledger entries + inventory orders, in time order
        const rows = entryDocs.map((e) => ({ source: "ledger", at: new Date(e.createdAt), doc: e }));
        orderDocs.forEach((o) => rows.push({ source: "order", at: new Date(o.createdAt), doc: o }));
        rows.sort((a, b) => a.at - b.at);

        const running = new Map(openings);
        const totals = new Map(selected.map((a) => [idOf(a._id), { credits: 0, debits: 0, entries: 0 }]));
        const entries = rows.map(({ source, at, doc }) => {
            if (source === "order") {
                const account = idOf(doc.createdBy);
                const amount = roundMoney(doc.total);
                const balance = roundMoney((running.get(account) || 0) - amount);
                running.set(account, balance);
                const t = totals.get(account);
                if (t) { t.debits += amount; t.entries += 1; }
                return {
                    id: `order-${idOf(doc._id)}`,
                    source,
                    at,
                    account,
                    txn: doc.invoiceId || "",
                    type: "debit",
                    amount,
                    category: "inventory",
                    narration: `Inventory order ${doc.invoiceId || ""}`.trim(),
                    remarks: "",
                    wallet: true,
                    storedBalance: null,
                    balance,
                    counterparty: null,
                    patient: "",
                    barcodes: [],
                    tests: [],
                    discount: { amount: 0, pct: 0 },
                    caseId: null,
                    order: {
                        status: doc.orderStatus || "",
                        items: (doc.products || []).map((p) => ({ title: p.title || "", qty: Number(p.quantity) || 0, price: roundMoney(p.price) })),
                    },
                };
            }

            const account = idOf(doc.userId);
            const amount = roundMoney(doc.amount);
            const category = classify(doc);
            const booking = doc.caseId ? bookingMap.get(idOf(doc.caseId)) : null;
            const stored = isNum(doc.balanceAfterTransaction) ? roundMoney(doc.balanceAfterTransaction) : null;
            const wallet = stored !== null;
            if (wallet) running.set(account, stored);
            const t = totals.get(account);
            if (t) {
                t.entries += 1;
                if (wallet) {
                    if (doc.type === "credit") t.credits += amount;
                    else t.debits += amount;
                }
            }
            const tests = (doc.testDetails || []).map((d) => ({
                name: d.testName || "",
                price: isNum(d.testPrice) ? roundMoney(d.testPrice) : null,
                commission: isNum(d.commissionAmount) ? roundMoney(d.commissionAmount) : null,
            }));
            if (!tests.length && doc.testName) tests.push({ name: doc.testName, price: null, commission: null });

            return {
                id: idOf(doc._id),
                source,
                at,
                account,
                txn: doc.transactionId || "",
                type: doc.type === "credit" ? "credit" : "debit",
                amount,
                category,
                narration: narrate(doc, category, booking, names),
                remarks: doc.remarks && doc.remarks !== doc.description ? doc.remarks : "",
                wallet,
                storedBalance: stored,
                balance: wallet ? stored : null,
                counterparty: counterpartyOf(doc, category, names, byUsername),
                patient: titleCase(doc.patientName || booking?.patientName),
                barcodes: [...new Set((doc.sampleBarcodeId || []).filter(Boolean))],
                tests,
                discount: { amount: roundMoney(doc.discountamount), pct: roundMoney(doc.discountunit) },
                caseId: doc.caseId ? idOf(doc.caseId) : null,
                order: null,
            };
        });

        const accountRows = selected.map((a) => {
            const key = idOf(a._id);
            const t = totals.get(key);
            const opening = openings.get(key) || 0;
            const closing = roundMoney(running.get(key) ?? opening);
            const credits = roundMoney(t.credits);
            const debits = roundMoney(t.debits);
            return {
                ...publicAccount(a),
                opening,
                credits,
                debits,
                closing,
                // Wallet changes the ledger does not explain (made outside it)
                difference: roundMoney(closing - (opening + credits - debits)),
                entryCount: t.entries,
            };
        });
        const sum = (key) => roundMoney(accountRows.reduce((s, a) => s + a[key], 0));

        const collections = [];
        collectionDocs.forEach((b) => {
            (b.payments || []).forEach((p) => {
                const at = p.receivedAt ? new Date(p.receivedAt) : null;
                if (!at || at < period.from || at > period.to) return;
                collections.push({
                    at,
                    amount: roundMoney(p.amount),
                    mode: p.mode || "Cash",
                    note: p.note || "",
                    by: titleCase(p.receivedByName),
                    bookingRef: idOf(b._id),
                    account: idOf(b.createdBy),
                });
            });
        });
        collections.sort((a, b) => a.at - b.at);

        return res.status(200).json({
            success: true,
            generatedAt: new Date(),
            period,
            scope,
            modelType: req.user?.tenantId?.modelType || "",
            tenantName: req.user?.tenantId?.name || "",
            accounts: accountRows,
            totals: {
                opening: sum("opening"),
                credits: sum("credits"),
                debits: sum("debits"),
                closing: sum("closing"),
                difference: sum("difference"),
            },
            entries,
            bookings: [...bookingMap.values()].map((b) => shapeBooking(b, ownIds, period)),
            collections,
            categories: CATEGORY_LABELS,
            truncated: { entries: entriesTruncated, bookings: bookingsTruncated, limit: MAX_ENTRIES },
        });
    } catch (error) {
        return respondError(res, error);
    }
};

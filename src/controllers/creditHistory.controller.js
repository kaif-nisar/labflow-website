/**
 * Credit History — wallet transfers of one account with its network
 * (page: private/pages/pages/Credit_history.*).
 *
 *   GET /api/v1/user/transaction-history?account=<id>&from=<ISO>&to=<ISO>
 *
 * account   the signed-in account (staff: their parent) or any account in its
 *           downline; `userId` is accepted as an older name. Default: own.
 * from, to  exact instants (the browser sends its local day bounds, so the
 *           period follows the user's calendar). Older callers may send
 *           startDate / endDate (YYYY-MM-DD, India time) or timeStamp (days).
 *           Default: the last 30 days.
 *
 * Only wallet transfers are listed: credit given to / taken back from the
 * network, credit received from / taken back by the parent, and lab wallet
 * top-ups. Booking debits, commissions and cancellation rows are on Track
 * Ledger.
 *
 * Each row is classified from the account's side (`kind`):
 *   given      debit  - credit sent to an account below this one
 *   takenBack  credit - credit taken back from an account below this one
 *   received   credit - credit sent by an account above this one
 *   deducted   debit  - credit taken back by an account above this one
 *   topup      credit - the lab added money to its own wallet
 *   other      anything else that moved the wallet as a transfer
 * The transfer journal (WalletTransfer) decides when it has the row; older
 * rows are classified from the other account's role, then from the wording.
 */
import mongoose from "mongoose";
import { Ledger } from "../models/ledger.model.js";
import { User } from "../models/user.model.js";
import { WalletTransfer } from "../models/walletTransfer.model.js";
import { idOf, loadManagedUser, resolvePrincipal, sendApiError } from "../utils/franchiseHierarchy.js";
import { ApiError } from "../utils/apiError.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 732; // two years
const DEFAULT_DAYS = 30;
const MAX_ROWS = 20000;

const ROLE_LEVEL = { admin: 1, superFranchisee: 2, franchisee: 3, subFranchisee: 4 };

// Wording of every transfer row written now or by older versions.
const TRANSFER_DESCRIPTION =
    /(transferred|received from|deducted|amount assigned|amount received|amount added|amount increased|self amount|top.?up|recharge|withdraw)/i;
const TRANSFER_REMARKS = /online payment|wallet transfer/i;
const SELF_TOPUP = /(amount added|self amount|amount increased|top.?up|recharge)/i;
const ID_IN_TEXT = /\bID:\s*([a-f0-9]{24})\b/i;
// "Transferred to Super Franchisee ID: <id>", "Amount assigned to Franchisee: <name>", ...
const ROLE_IN_TEXT = /\b(?:to|from|by)\s+(admin|lab|super\s*franchisee|sub\s*franchisee|franchisee)\b(?:\s*(?:id)?\s*:\s*(.*))?/i;
// Remarks the server writes when the user typed none: not worth showing.
const DEFAULT_REMARKS =
    /^(wallet transfer|online payment|wallet top-?up|amount assignment to franchisee|amount received from admin|amount deducted from franchisee|amount transferred to admin|amount added to booking wallet)$/i;

const ACCOUNT_FIELDS = "fullName username role bookingWallet overdraftAllowed overdraftLimit isActive createdBy parentUser";
const LEDGER_FIELDS = "_id userId transactionId amount type balanceAfterTransaction description remarks createdAt";

const round2 = (value) => {
    const n = Math.round((Number(value) || 0) * 100) / 100;
    return n === 0 ? 0 : n;
};
const isNum = (value) => typeof value === "number" && Number.isFinite(value);
const titleCase = (text) => String(text || "").trim().replace(/\s+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const displayName = (user) => titleCase(user?.fullName) || user?.username || "";

function roleFromWord(word) {
    const w = String(word || "").toLowerCase().replace(/\s+/g, "");
    if (w === "admin" || w === "lab") return "admin";
    if (w === "superfranchisee") return "superFranchisee";
    if (w === "subfranchisee") return "subFranchisee";
    if (w === "franchisee") return "franchisee";
    return "";
}

/** "child" when `otherRole` is below `ownRole` in the network, "parent" when above. */
function relationOf(ownRole, otherRole) {
    const own = ROLE_LEVEL[ownRole];
    const other = ROLE_LEVEL[otherRole];
    if (!own || !other || own === other) return "";
    return other > own ? "child" : "parent";
}

/* ------------------------------------------------------------------ period */

function parseIstDay(value, endOfDay) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ""))) return null;
    const date = new Date(`${value}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}+05:30`);
    return Number.isNaN(date.getTime()) ? null : date;
}

function parsePeriod(query) {
    const now = new Date();
    let from = null;
    let to = null;

    if (query.from || query.to) {
        from = new Date(String(query.from || ""));
        to = new Date(String(query.to || ""));
        if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
            throw new ApiError(400, "Choose a valid start and end date.");
        }
    } else if (query.startDate || query.endDate) {
        from = parseIstDay(query.startDate, false);
        to = parseIstDay(query.endDate, true) || now;
        if (query.startDate && !from) throw new ApiError(400, "Choose a valid start date.");
        if (!from) from = new Date(to.getTime() - DEFAULT_DAYS * DAY_MS);
    } else {
        const days = Math.min(Math.max(Math.round(Number(query.timeStamp)) || DEFAULT_DAYS, 1), MAX_RANGE_DAYS);
        to = now;
        from = new Date(now.getTime() - days * DAY_MS);
    }

    if (from > to) throw new ApiError(400, "The start date must be on or before the end date.");
    if (to - from > (MAX_RANGE_DAYS + 1) * DAY_MS) {
        throw new ApiError(400, `Choose a period of at most ${MAX_RANGE_DAYS} days (two years).`);
    }
    return { from, to };
}

/* --------------------------------------------------------------- counterparty */

function publicUser(user, ownRole) {
    return {
        id: idOf(user._id),
        name: displayName(user) || "Unnamed account",
        username: user.username || "",
        role: user.role || "",
        relation: relationOf(ownRole, user.role),
        active: user.isActive !== false,
        known: true,
    };
}

/** Role and name an older row gives in words ("Amount assigned to Franchisee: Civil Lines"). */
function wordsOf(description) {
    const words = String(description || "").match(ROLE_IN_TEXT);
    if (!words) return { role: "", name: "" };
    const name = String(words[2] || "").trim();
    return { role: roleFromWord(words[1]), name: /^[a-f0-9]{24}$/i.test(name) ? "" : name };
}
const nameKey = (value) => String(value || "").trim().replace(/\s+/g, " ").toLowerCase();

/**
 * The other account of a transfer row, as exactly as the data allows:
 * journal -> user id in the description -> a name in the wording that
 * matches exactly one account of the lab (with the same role, when the
 * wording gives one).
 */
function counterpartyOf(row, accountId, ownRole, journal, users, byName) {
    const description = String(row.description || "");
    let otherId = "";
    if (journal) {
        const actorId = idOf(journal.accountId);
        otherId = actorId === accountId ? idOf(journal.targetId) : actorId;
    }
    if (!otherId) otherId = (description.match(ID_IN_TEXT) || [])[1] || "";
    if (otherId && otherId === accountId) otherId = "";

    if (otherId && users.has(otherId)) return publicUser(users.get(otherId), ownRole);

    let { role, name } = wordsOf(description);
    if (!otherId && name) {
        const match = byName.get(nameKey(name));
        if (match && idOf(match._id) !== accountId && (!role || match.role === role)) return publicUser(match, ownRole);
    }

    // The account is gone (deleted) or the row names it only in words.
    if (journal && idOf(journal.targetId) === otherId && otherId) {
        name = name || journal.targetName || "";
        role = journal.targetRole || role;
    }
    if (!otherId && !name && !role) return null;
    return {
        id: otherId || null,
        name: titleCase(name) || (otherId ? "Deleted account" : "Unknown account"),
        username: "",
        role,
        relation: relationOf(ownRole, role),
        active: false,
        known: false,
    };
}

function classify(row, accountId, journal, counterparty) {
    const credit = row.type === "credit";
    const description = String(row.description || "");

    if (journal) {
        if (journal.kind === "topup") return "topup";
        const actedHere = idOf(journal.accountId) === accountId;
        if (journal.kind === "send") return actedHere ? "given" : "received";
        if (journal.kind === "reclaim") return actedHere ? "takenBack" : "deducted";
    }
    if (credit && !counterparty && SELF_TOPUP.test(description)) return "topup";

    const relation = counterparty?.relation || "";
    if (relation === "child") return credit ? "takenBack" : "given";
    if (relation === "parent") return credit ? "received" : "deducted";

    if (!credit && /(transferred to|assigned to)/i.test(description)) return "given";
    if (!credit && /deducted by/i.test(description)) return "deducted";
    if (credit && /(received from|amount received)/i.test(description)) return "received";
    if (credit && SELF_TOPUP.test(description)) return "topup";
    return "other";
}

/* ------------------------------------------------------------------ endpoint */

export const getCreditHistory = async (req, res) => {
    try {
        const principal = resolvePrincipal(req.user);
        if (!principal.objectId) throw new ApiError(401, "Please sign in again.");

        const requested = String(req.query.account || req.query.userId || "").trim();
        const ownIds = [idOf(req.user?._id), principal.id];
        const targetId = !requested || requested === "undefined" || requested === "null" || ownIds.includes(requested)
            ? principal.id
            : requested;
        const account = await loadManagedUser(principal, targetId, { allowSelf: true, projection: ACCOUNT_FIELDS });
        const accountId = idOf(account._id);
        const period = parsePeriod(req.query);

        const filter = {
            userId: account._id,
            type: { $in: ["credit", "debit"] },
            createdAt: { $gte: period.from, $lte: period.to },
            caseId: null,
            transactionId: { $not: /^#(CNL|RST)/ },
            $or: [{ description: TRANSFER_DESCRIPTION }, { remarks: TRANSFER_REMARKS }],
        };

        const parentId = idOf(account.parentUser) || idOf(account.createdBy);
        const [docs, parentRow] = await Promise.all([
            Ledger.find(filter).sort({ createdAt: -1, _id: -1 }).limit(MAX_ROWS + 1).select(LEDGER_FIELDS).lean(),
            parentId && mongoose.isValidObjectId(parentId)
                ? User.findOne({ _id: parentId, tenantId: principal.tenantId }).select("fullName username role").lean()
                : null,
        ]);
        // Older accounts may point at the staff member who created them.
        const parent = parentRow && ROLE_LEVEL[parentRow.role] ? parentRow : null;
        const truncated = docs.length > MAX_ROWS;
        if (truncated) docs.length = MAX_ROWS;

        // The transfer journal knows the direction and who pressed the button.
        const journalIds = [...new Set(docs.map((d) => d.transactionId).filter((t) => /^#CR/.test(String(t || ""))))];
        const journals = journalIds.length
            ? await WalletTransfer.find({
                transactionId: { $in: journalIds },
                $or: [{ accountId: account._id }, { targetId: account._id }],
            })
                .select("transactionId kind accountId targetId targetName targetRole performedBy performedByName performedByRole")
                .lean()
            : [];
        const journalByTxn = new Map(journals.map((j) => [j.transactionId, j]));

        // Names and roles of the other accounts (same lab only).
        const otherIds = new Set();
        docs.forEach((d) => {
            const match = String(d.description || "").match(ID_IN_TEXT);
            if (match) otherIds.add(match[1]);
        });
        journals.forEach((j) => {
            [j.accountId, j.targetId].forEach((id) => { if (id) otherIds.add(idOf(id)); });
        });
        otherIds.delete(accountId);
        const users = new Map();
        if (otherIds.size) {
            const rows = await User.find({ _id: { $in: [...otherIds] }, tenantId: principal.tenantId })
                .select("fullName username role isActive")
                .lean();
            rows.forEach((u) => users.set(idOf(u._id), u));
        }

        // Older rows that name the other account only in words: match the name
        // (or username) to the one account of the lab that carries it.
        const byName = new Map();
        const namedOnly = docs.some((d) => !journalByTxn.has(d.transactionId)
            && !ID_IN_TEXT.test(String(d.description || "")) && wordsOf(d.description).name);
        if (namedOnly) {
            const labAccounts = await User.find({ tenantId: principal.tenantId, role: { $in: Object.keys(ROLE_LEVEL) } })
                .select("fullName username role isActive")
                .limit(MAX_ROWS)
                .lean();
            const remember = (key, user) => {
                if (!key) return;
                const known = byName.get(key);
                // Two accounts with one name: ambiguous, never guess.
                byName.set(key, known === undefined || (known && idOf(known._id) === idOf(user._id)) ? user : null);
            };
            labAccounts.forEach((u) => {
                remember(nameKey(u.fullName), u);
                remember(nameKey(u.username), u);
            });
        }

        const transactions = docs.map((doc) => {
            const journal = journalByTxn.get(doc.transactionId) || null;
            const found = journal?.kind === "topup" ? null : counterpartyOf(doc, accountId, account.role, journal, users, byName);
            const kind = classify(doc, accountId, journal, found);
            const counterparty = kind === "topup" ? null : found;
            const remarks = String(doc.remarks || "").trim();
            // A staff member who made the transfer for this account (the owner's
            // own transfers need no name; the other side's staff are not shown).
            const madeHere = journal && idOf(journal.accountId) === accountId && journal.performedByName;
            const byStaff = madeHere && (journal.performedByRole === "staff"
                || (journal.performedBy && idOf(journal.performedBy) !== accountId));
            const by = byStaff ? { name: titleCase(journal.performedByName), role: journal.performedByRole || "" } : null;
            return {
                id: idOf(doc._id),
                at: doc.createdAt,
                txn: doc.transactionId || "",
                type: doc.type === "credit" ? "credit" : "debit",
                amount: round2(doc.amount),
                balanceAfter: isNum(doc.balanceAfterTransaction) ? round2(doc.balanceAfterTransaction) : null,
                kind,
                counterparty,
                remarks: DEFAULT_REMARKS.test(remarks) ? "" : remarks,
                description: String(doc.description || ""),
                by,
            };
        });

        return res.status(200).json({
            success: true,
            generatedAt: new Date(),
            period,
            account: {
                id: accountId,
                name: displayName(account) || "Account",
                username: account.username || "",
                role: account.role || "",
                wallet: round2(account.bookingWallet),
                overdraftAllowed: Boolean(account.overdraftAllowed),
                overdraftLimit: round2(account.overdraftLimit),
                active: account.isActive !== false,
                self: accountId === principal.id,
                parent: parent ? { id: idOf(parent._id), name: displayName(parent), role: parent.role || "" } : null,
            },
            transactions,
            truncated,
            limit: MAX_ROWS,
        });
    } catch (error) {
        return sendApiError(res, error, "Could not load the credit history.");
    }
};

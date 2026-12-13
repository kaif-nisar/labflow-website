/* ==========================================================================
   Wallet transfers inside a franchise network
   --------------------------------------------------------------------------
   send    : the acting account pays a user of its network (credit to them)
   reclaim : the acting account takes money back from a user of its network
   topup   : the lab adds money to its own wallet (lab side only)

   Rules:
   - the acting account comes from the session (staff act for their parent);
     ids sent by the browser are never trusted for the paying side;
   - the other user must be in the acting account's network (same lab);
   - the paying wallet is debited with one conditional update, so two clicks
     or two tabs can never spend the same balance twice;
   - journal row, both wallets and both ledger rows are written in one
     MongoDB transaction where the server supports it (replica set). On a
     standalone server (offline desktop install) every finished step is undone
     when a later one fails, so a failure never creates or loses money;
   - a request key from the browser makes a retry safe: the same key returns
     the first result instead of moving the money again;
   - balances are kept at 2 decimals (paise) by the same atomic update, so
     float noise never builds up or blocks a "take full balance".

   Ledger descriptions follow the wording the Track Ledger page classifies:
   "Transferred to <Role> ID: <id>", "Received from <Role> ID: <id>",
   "Deducted by <Role> ID: <id>", "Amount added to lab wallet".
   ========================================================================== */
import crypto from "node:crypto";
import mongoose from "mongoose";
import { User } from "../models/user.model.js";
import { Ledger } from "../models/ledger.model.js";
import { WalletTransfer } from "../models/walletTransfer.model.js";
import { ApiError } from "./apiError.js";
import {
    ROLE_LABELS,
    idOf,
    loadManagedUser,
    parseMoneyAmount,
    resolvePrincipal,
} from "./franchiseHierarchy.js";

export const MAX_TRANSFER_AMOUNT = 10_000_000; // 1 crore per transfer: stops typing mistakes, not business
const BALANCE_TOLERANCE = 0.001; // float noise in old balances, far below one paisa
const REMARKS_MAX = 300;
const REQUEST_KEY_PATTERN = /^[A-Za-z0-9-]{16,64}$/;
const LEGACY_LEDGER_KEEP = 500; // the user document's own top-up list stays bounded

/** Rounds to paise; never returns -0. */
export const money = (value) => {
    const rounded = Math.round((Number(value) || 0) * 100) / 100;
    return rounded === 0 ? 0 : rounded;
};
const formatRupees = (value) => {
    const amount = money(value);
    const text = `₹${Math.abs(amount).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    return amount < 0 ? `-${text}` : text;
};
const makeTransactionId = () => `#CR${Date.now()}${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
const roleLabel = (role) => ROLE_LABELS[role] || "User";
/** Full names are stored lower-case (user model): "gupta lab" -> "Gupta Lab" for people to read. */
export const nameCase = (value) => String(value || "").replace(/(^|[\s(/'-])([a-z])/g, (_m, lead, letter) => `${lead}${letter.toUpperCase()}`);
const displayName = (user) => (user?.fullName ? nameCase(user.fullName) : user?.username || "user");
const cleanRemarks = (value) =>
    String(value ?? "")
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, REMARKS_MAX);

const ACCOUNT_FIELDS = "username fullName role bookingWallet isActive tenantId";

function readRequestKey(value) {
    if (value === undefined || value === null || value === "") return null;
    const key = String(value).trim();
    if (!REQUEST_KEY_PATTERN.test(key)) throw new ApiError(400, "Invalid request key. Please reload the page.");
    return key;
}

function readAmount(value) {
    const amount = parseMoneyAmount(value);
    if (!amount) throw new ApiError(400, "Enter a valid amount greater than 0.");
    if (amount > MAX_TRANSFER_AMOUNT) {
        throw new ApiError(400, `One transfer can be at most ${formatRupees(MAX_TRANSFER_AMOUNT)}.`);
    }
    return amount;
}

/* ------------------------------------------------------------ transactions */

// null = not known yet; learned from the first transfer after start-up.
let transactionsSupported = null;
const isNoTransactionError = (error) =>
    error?.code === 20 || /Transaction numbers are only allowed/i.test(String(error?.message || ""));

/** Runs work(session) in a transaction, or work(null) where the server has none. */
async function inMoneyTransaction(work) {
    if (transactionsSupported !== false) {
        let session = null;
        try {
            session = await mongoose.startSession();
        } catch {
            session = null;
        }
        if (session) {
            try {
                let result;
                await session.withTransaction(async () => {
                    result = await work(session);
                });
                transactionsSupported = true;
                return result;
            } catch (error) {
                if (transactionsSupported === true || !isNoTransactionError(error)) throw error;
                transactionsSupported = false;
            } finally {
                await session.endSession().catch(() => {});
            }
        }
    }
    return work(null);
}

let journalReady = null;
/** The unique request-key index must exist before the first transfer relies on it. */
function ensureJournalReady() {
    if (!journalReady) {
        journalReady = WalletTransfer.init().catch((error) => {
            journalReady = null;
            console.error("Wallet transfer journal indexes could not be built:", error);
        });
    }
    return journalReady;
}

/**
 * Adds `delta` to a wallet in one atomic update and keeps it at 2 decimals.
 * mustCover: only when the wallet holds at least -delta (a debit).
 * Returns the new { bookingWallet } or null when the condition did not match.
 */
async function changeWallet(userId, delta, { mustCover = false, session = null } = {}) {
    const filter = { _id: userId };
    if (mustCover) filter.bookingWallet = { $gte: -delta - BALANCE_TOLERANCE };
    // "+ 0" after rounding: a tiny negative noise would otherwise be stored as -0.
    const row = await User.findOneAndUpdate(
        filter,
        [{ $set: { bookingWallet: { $add: [{ $round: [{ $add: [{ $ifNull: ["$bookingWallet", 0] }, delta] }, 2] }, 0] } } }],
        { new: true, projection: { bookingWallet: 1 }, ...(session ? { session } : {}) }
    ).lean();
    return row ? { bookingWallet: money(row.bookingWallet) } : null;
}

async function rollBack(steps, context) {
    for (const step of steps.reverse()) {
        try {
            await step();
        } catch (error) {
            // Money is out of balance here: log everything needed to fix it by hand.
            console.error("WALLET ROLLBACK STEP FAILED - check this transfer by hand:", context, error);
        }
    }
}

/**
 * Journal row (claims the request key) -> debit payer -> credit payee ->
 * ledger rows -> journal completed. With a session the transaction undoes
 * everything on failure; without one the finished steps are undone here.
 */
async function moveMoney(plan, session) {
    const options = session ? { session } : {};
    const undo = [];
    try {
        const [journal] = await WalletTransfer.create([{ ...plan.journal, status: "pending" }], options);
        undo.push(() => WalletTransfer.deleteOne({ _id: journal._id }));

        let payerAfter = null;
        if (plan.payerId) {
            const debited = await changeWallet(plan.payerId, -plan.amount, { mustCover: true, session });
            if (!debited) throw await plan.insufficient();
            undo.push(() => changeWallet(plan.payerId, plan.amount));
            payerAfter = debited.bookingWallet;
        }

        const credited = await changeWallet(plan.payeeId, plan.amount, { session });
        if (!credited) throw new ApiError(404, "The receiving account was not found. No money was moved.");
        undo.push(() => changeWallet(plan.payeeId, -plan.amount));
        const payeeAfter = credited.bookingWallet;

        await Ledger.insertMany(plan.ledgerRows(payerAfter, payeeAfter), options);
        undo.push(() => Ledger.deleteMany({ transactionId: plan.transactionId }));

        const balances = plan.balances(payerAfter, payeeAfter);
        await WalletTransfer.updateOne({ _id: journal._id }, { $set: { status: "completed", ...balances } }, options);
        return { ...journal.toObject(), status: "completed", ...balances };
    } catch (error) {
        if (!session) await rollBack(undo, { transactionId: plan.transactionId, amount: plan.amount });
        throw error;
    }
}

const isDuplicateRequestKey = (error) =>
    error?.code === 11000 && /requestKey/.test(JSON.stringify(error?.keyPattern || error?.message || ""));

function resultFromJournal(row, duplicate) {
    return {
        transactionId: row.transactionId,
        kind: row.kind,
        amount: money(row.amount),
        actorWallet: money(row.accountBalanceAfter),
        targetWallet: row.targetId ? money(row.targetBalanceAfter) : null,
        target: row.targetId ? { id: idOf(row.targetId), name: row.targetName, role: row.targetRole } : null,
        remarks: row.remarks || "",
        createdAt: row.createdAt,
        duplicate,
    };
}

/** The earlier result for this request key, or null when the key is new. */
async function findReplay(accountId, requestKey, expected) {
    if (!requestKey) return null;
    const row = await WalletTransfer.findOne({ accountId, requestKey }).lean();
    if (!row) return null;
    const same =
        row.kind === expected.kind &&
        money(row.amount) === expected.amount &&
        idOf(row.targetId) === idOf(expected.targetId);
    if (!same) {
        throw new ApiError(409, "This request was already used for a different transfer. Please review the transfer again.");
    }
    if (row.status !== "completed") {
        throw new ApiError(
            409,
            "An earlier attempt of this transfer has not finished. Check the balances and recent transfers, then review it again."
        );
    }
    return resultFromJournal(row, true);
}

async function runOnce({ accountId, requestKey, expected, plan }) {
    const earlier = await findReplay(accountId, requestKey, expected);
    if (earlier) return earlier;
    await ensureJournalReady();
    try {
        return resultFromJournal(await inMoneyTransaction((session) => moveMoney(plan, session)), false);
    } catch (error) {
        if (requestKey && isDuplicateRequestKey(error)) {
            const replay = await findReplay(accountId, requestKey, expected);
            if (replay) return replay;
        }
        throw error;
    }
}

function logStaffActivity(actorUser, action, target, amount) {
    if (actorUser?.role !== "staff") return;
    User.updateOne(
        { _id: actorUser._id },
        {
            $push: {
                activities: {
                    activityType: "payment",
                    details: {
                        staffId: actorUser._id,
                        staffName: actorUser.fullName,
                        action,
                        ...(target ? { franchiseeName: target.fullName, franchiseeId: target._id } : {}),
                        amount,
                    },
                    ...(target ? { reference: { model: "franchisee", id: target._id } } : {}),
                    timestamp: new Date(),
                },
            },
        }
    ).catch((error) => console.error("Staff activity log failed:", error));
}

const performer = (actorUser) => ({
    performedBy: actorUser?._id || null,
    performedByName: String(actorUser?.fullName || actorUser?.username || ""),
    performedByRole: String(actorUser?.role || ""),
});

/* ---------------------------------------------------------------- public */

/**
 * Moves `amount` between the acting account and one user of its network.
 * direction: "send" (acting account pays) | "reclaim" (acting account takes back)
 * Returns { transactionId, kind, amount, actorWallet, targetWallet, target, remarks, createdAt, duplicate }.
 */
export async function transferWithinNetwork({ actorUser, targetId, amount, direction, remarks = "", requestKey = null }) {
    if (!["send", "reclaim"].includes(direction)) {
        throw new ApiError(400, "Unknown transfer type.");
    }

    const principal = resolvePrincipal(actorUser);
    if (!principal.objectId) throw new ApiError(401, "Please sign in again.");

    const value = readAmount(amount);
    const key = readRequestKey(requestKey);

    const [actor, target] = await Promise.all([
        User.findOne({ _id: principal.objectId, tenantId: principal.tenantId }).select(ACCOUNT_FIELDS).lean(),
        loadManagedUser(principal, targetId, { projection: ACCOUNT_FIELDS }),
    ]);
    if (!actor) throw new ApiError(404, "Your account was not found.");

    const payer = direction === "send" ? actor : target;
    const payee = direction === "send" ? target : actor;
    const transactionId = makeTransactionId();
    const note = cleanRemarks(remarks);
    const actorLabel = roleLabel(actor.role);
    const targetLabel = roleLabel(target.role);
    const payerDescription = direction === "send"
        ? `Transferred to ${targetLabel} ID: ${idOf(target._id)}`
        : `Deducted by ${actorLabel} ID: ${idOf(actor._id)}`;
    const payeeDescription = direction === "send"
        ? `Received from ${actorLabel} ID: ${idOf(actor._id)}`
        : `Received from ${targetLabel} ID: ${idOf(target._id)}`;

    const result = await runOnce({
        accountId: actor._id,
        requestKey: key,
        expected: { kind: direction, amount: value, targetId: target._id },
        plan: {
            transactionId,
            amount: value,
            payerId: payer._id,
            payeeId: payee._id,
            journal: {
                tenantId: principal.tenantId,
                transactionId,
                ...(key ? { requestKey: key } : {}),
                kind: direction,
                accountId: actor._id,
                targetId: target._id,
                targetRole: target.role,
                targetName: displayName(target),
                amount: value,
                remarks: note,
                ...performer(actorUser),
            },
            insufficient: async () => {
                const fresh = await User.findById(payer._id).select("bookingWallet").lean();
                const balance = money(fresh?.bookingWallet);
                if (direction === "send") {
                    return new ApiError(400, `Not enough balance. Your wallet has ${formatRupees(balance)}.`);
                }
                return new ApiError(
                    400,
                    balance > 0
                        ? `${displayName(target)} has only ${formatRupees(balance)} in the wallet.`
                        : `${displayName(target)} has no balance to take back (wallet: ${formatRupees(balance)}).`
                );
            },
            ledgerRows: (payerAfter, payeeAfter) => [
                {
                    userId: payer._id,
                    username: `${payer.username}/${payee.username}`,
                    role: payer.role,
                    amount: value,
                    type: "debit",
                    description: payerDescription,
                    balanceAfterTransaction: payerAfter,
                    transactionId,
                    remarks: note || "Wallet Transfer",
                },
                {
                    userId: payee._id,
                    username: `${payee.username}/${payer.username}`,
                    role: payee.role,
                    amount: value,
                    type: "credit",
                    description: payeeDescription,
                    balanceAfterTransaction: payeeAfter,
                    transactionId,
                    remarks: note || "Wallet Transfer",
                },
            ],
            balances: (payerAfter, payeeAfter) => ({
                accountBalanceAfter: direction === "send" ? payerAfter : payeeAfter,
                targetBalanceAfter: direction === "send" ? payeeAfter : payerAfter,
            }),
        },
    });

    if (!result.duplicate) {
        logStaffActivity(
            actorUser,
            direction === "send"
                ? `Staff sent ${formatRupees(value)} to ${displayName(target)}`
                : `Staff took back ${formatRupees(value)} from ${displayName(target)}`,
            target,
            value
        );
    }
    return result;
}

/**
 * The lab adds money to its own wallet (the source of every franchise credit).
 * Returns { transactionId, amount, balance, previousBalance, createdAt, duplicate }.
 */
export async function topUpLabWallet({ actorUser, amount, remarks = "", requestKey = null }) {
    const principal = resolvePrincipal(actorUser);
    if (!principal.objectId) throw new ApiError(401, "Please sign in again.");
    if (!principal.isLabSide) {
        throw new ApiError(403, "Only the lab admin can add money to a wallet. Ask your parent account for credit.");
    }

    const value = readAmount(amount);
    const key = readRequestKey(requestKey);
    const account = await User.findOne({ _id: principal.objectId, tenantId: principal.tenantId })
        .select("username role")
        .lean();
    if (!account) throw new ApiError(404, "Your account was not found.");

    const transactionId = makeTransactionId();
    const note = cleanRemarks(remarks);
    const result = await runOnce({
        accountId: account._id,
        requestKey: key,
        expected: { kind: "topup", amount: value, targetId: null },
        plan: {
            transactionId,
            amount: value,
            payerId: null,
            payeeId: account._id,
            journal: {
                tenantId: principal.tenantId,
                transactionId,
                ...(key ? { requestKey: key } : {}),
                kind: "topup",
                accountId: account._id,
                amount: value,
                remarks: note,
                ...performer(actorUser),
            },
            ledgerRows: (_payerAfter, payeeAfter) => [
                {
                    userId: account._id,
                    username: `${account.username}/${account.username}`,
                    role: account.role,
                    amount: value,
                    type: "credit",
                    description: "Amount added to lab wallet",
                    balanceAfterTransaction: payeeAfter,
                    transactionId,
                    remarks: note || "Wallet top-up",
                },
            ],
            balances: (_payerAfter, payeeAfter) => ({ accountBalanceAfter: payeeAfter }),
        },
    });

    if (!result.duplicate) {
        // The Super Admin wallet tab still reads the user's own (older) top-up list.
        User.updateOne(
            { _id: account._id },
            {
                $push: {
                    bookingLedger: {
                        $each: [{
                            transactionId,
                            type: "credit",
                            amount: value,
                            description: "Amount added to booking wallet",
                            balanceAfterTransaction: result.actorWallet,
                            createdAt: new Date(),
                        }],
                        $slice: -LEGACY_LEDGER_KEEP,
                    },
                },
            }
        ).catch((error) => console.error("Legacy booking ledger push failed:", error));
        logStaffActivity(actorUser, `Staff added ${formatRupees(value)} to the lab wallet`, null, value);
    }

    return {
        transactionId: result.transactionId,
        amount: result.amount,
        balance: result.actorWallet,
        previousBalance: money(result.actorWallet - result.amount),
        remarks: result.remarks,
        createdAt: result.createdAt,
        duplicate: result.duplicate,
    };
}

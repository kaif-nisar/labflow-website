/* ==========================================================================
   Money writes, all or nothing
   --------------------------------------------------------------------------
   Booking money touches several documents: the booker's wallet, the wallets
   of the accounts above it, ledger rows and the booking itself. They must
   change together or not at all.

   - Replica set / Atlas (production): one MongoDB transaction.
   - Standalone mongod (the desktop app): no transactions, so every write
     registers how to undo it, and a failure undoes the writes in reverse.

   Use runMoneyWork() and do every write through the `tx` it hands over
   (changeWallet, addLedgerRow, or your own write + tx.onUndo).
   ========================================================================== */
import mongoose from "mongoose";
import { Ledger } from "../models/ledger.model.js";
import { User } from "../models/user.model.js";

// Only the "this server has no transactions" answers: any other error inside
// a transaction must surface, never be retried outside one.
const NO_TRANSACTIONS = /Transaction numbers are only allowed|does not support transactions|transactions are not supported/i;

export const roundMoney = (value) => {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    return Math.round(num * 100) / 100;
};

/** Runs `work(session)` in a transaction; without one where the server has no replica set. */
export async function withTransaction(work) {
    let session = null;
    try {
        session = await mongoose.startSession();
    } catch {
        return work(null);
    }
    try {
        let result;
        await session.withTransaction(async () => {
            result = await work(session);
        });
        return result;
    } catch (error) {
        if (NO_TRANSACTIONS.test(String(error?.message || ""))) {
            return work(null);
        }
        throw error;
    } finally {
        session.endSession();
    }
}

async function runUndo(undo, cause) {
    for (const step of undo.reverse()) {
        try {
            await step();
        } catch (error) {
            console.error("CRITICAL: a money write could not be undone after a failure", { cause: cause?.message, error });
        }
    }
}

/**
 * Runs `work(tx)` all or nothing. `tx` = { session, opts, onUndo(fn) }:
 * pass `tx.opts` to every write, and register an undo for writes made
 * without the helpers below (onUndo does nothing inside a transaction).
 */
export async function runMoneyWork(work) {
    return withTransaction(async (session) => {
        const undo = [];
        const tx = {
            session,
            opts: session ? { session } : {},
            onUndo(step) {
                if (!session) undo.push(step);
            },
        };
        try {
            return await work(tx);
        } catch (error) {
            if (!session && undo.length) await runUndo(undo, error);
            throw error;
        }
    });
}

/**
 * Adds `delta` to a booking wallet (negative takes money).
 * guard: a debit may not take the wallet below the account's overdraft limit.
 * Returns the new balance, or null when the account is missing or the guard refuses.
 */
export async function changeWallet(tx, { userId, tenantId = null, delta, guard = false }) {
    const amount = roundMoney(delta);
    const filter = { _id: userId };
    if (tenantId) filter.tenantId = tenantId;
    if (guard && amount < 0) {
        filter.$expr = {
            $gte: [
                { $add: [{ $ifNull: ["$bookingWallet", 0] }, amount] },
                {
                    $multiply: [-1, {
                        $cond: [{ $eq: ["$overdraftAllowed", true] }, { $ifNull: ["$overdraftLimit", 0] }, 0],
                    }],
                },
            ],
        };
    }
    const updated = await User.findOneAndUpdate(
        filter,
        { $inc: { bookingWallet: amount } },
        { new: true, projection: { bookingWallet: 1 }, ...tx.opts }
    ).lean();
    if (!updated) return null;
    if (amount) tx.onUndo(() => User.updateOne({ _id: userId }, { $inc: { bookingWallet: -amount } }));
    return roundMoney(updated.bookingWallet);
}

/** Writes one ledger row inside the money work. */
export async function addLedgerRow(tx, row) {
    const [doc] = await Ledger.create([row], tx.opts);
    tx.onUndo(() => Ledger.deleteOne({ _id: doc._id }));
    return doc;
}

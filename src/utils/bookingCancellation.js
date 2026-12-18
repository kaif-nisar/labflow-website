/* ==========================================================================
   Booking cancellation lifecycle
   --------------------------------------------------------------------------
   cancel   -> status "cancelled", money reversed, barcodes released and
               snapshotted, auto-delete date (purgeAt) set. Restorable.
   restore  -> everything above undone (ledger mirrored, wallets re-debited,
               barcodes re-claimed, target re-credited), previous status back.
   purge    -> booking + every record that belongs to it deleted for good.
               Ledger entries are KEPT: they are the financial audit trail and
               the wallets they moved have already been reversed.

   Safety:
   - every operation first claims the booking with an atomic update, so a
     double click, two tabs or two servers can never refund / delete twice;
   - money + status changes run in one MongoDB transaction where the server
     supports it (replica set / Atlas), so a failure never leaves half a refund.
   ========================================================================== */
import mongoose from "mongoose";
import { newBooking } from "../models/NewBooking.model.js";
import { Ledger } from "../models/ledger.model.js";
import { User } from "../models/user.model.js";
import { Target } from "../models/target.model.js";
import { acceptedBarcode } from "../models/samples.model.js";
import { reports } from "../models/reportData.model.js";
import { bookedTestsresult } from "../models/Testvalues.model.js";
import { invoices } from "../models/invoicepdf.model.js";
import { Conversation } from "../models/message.model.js";
import { OfflineReport } from "../models/offlineReport.model.js";
import { customization } from "../models/printsetting.model.js";
import { QrReportLink } from "../models/qrReportLink.model.js";
import { ExternalReportAttachment } from "../models/externalReportAttachment.model.js";
import { purgeExternalAttachmentsForBookings } from "./externalReports/retention.js";
import { PrePrintedBarcode } from "../models/prePrintedBarcode.model.js";
import { CANCELLED_STATUS_VALUES, isCancelledStatus } from "./bookingStatus.js";
import {
    releasePrePrintedBarcodesForBooking,
    syncPrePrintedBarcodesForBooking,
} from "../controllers/barcode.controller.js";
import { addLedgerRow, changeWallet, runMoneyWork, withTransaction } from "./moneyWork.js";
import {
    CANCEL_TXN_PREFIX,
    RESTORE_TXN_PREFIX,
    bookingOwnEntries,
    makeTxnId,
    netByAccount,
    reverseBookingMoney,
} from "./bookingLedger.js";
import { isInDownline } from "./franchiseHierarchy.js";

export { withTransaction };

export const DEFAULT_RETENTION_DAYS = 30;
export const RETENTION_OPTIONS = [7, 15, 30, 60, 90];
// Bookings cancelled before this feature existed keep the old rule:
// deleted one month after the booking was created.
export const LEGACY_RETENTION_MONTHS = 1;
const LOCK_STALE_MS = 10 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export class BookingLifecycleError extends Error {
    constructor(statusCode, message, details = null) {
        super(message);
        this.statusCode = statusCode;
        this.details = details;
    }
}

/* ---------------- helpers ---------------- */

const idOf = (value) => (value && value._id ? String(value._id) : value ? String(value) : "");
const money = (value) => Math.round((Number(value) || 0) * 100) / 100;
const withSession = (query, session) => (session ? query.session(session) : query);

export function normalizeRetentionDays(value) {
    const days = Math.round(Number(value));
    if (!Number.isFinite(days) || days < 1) return DEFAULT_RETENTION_DAYS;
    return Math.min(days, 365);
}

function legacyCutoff(now = new Date()) {
    const cutoff = new Date(now);
    cutoff.setMonth(cutoff.getMonth() - LEGACY_RETENTION_MONTHS);
    return cutoff;
}

/** When this cancelled booking will be deleted automatically. */
export function effectivePurgeAt(booking) {
    if (booking?.cancellation?.purgeAt) return new Date(booking.cancellation.purgeAt);
    const created = new Date(booking?.createdAt || Date.now());
    created.setMonth(created.getMonth() + LEGACY_RETENTION_MONTHS);
    return created;
}

/** Mongo filter: cancelled bookings whose restore window has ended. */
export function expiredFilter(now = new Date()) {
    return {
        $or: [
            { "cancellation.purgeAt": { $lte: now } },
            { "cancellation.purgeAt": { $exists: false }, createdAt: { $lt: legacyCutoff(now) } },
        ],
    };
}

/** Mongo filter: nobody is restoring / purging this booking right now. */
function lockFreeFilter() {
    return {
        $or: [
            { "cancellation.lockedAt": null },
            { "cancellation.lockedAt": { $lt: new Date(Date.now() - LOCK_STALE_MS) } },
        ],
    };
}

/** The person acting: lab side (admin + admin staff) or a franchisee-side user. */
export function resolveActor(user) {
    const role = String(user?.role || "");
    const isLabSide = role === "admin" || (role === "staff" && user?.parentRole === "admin");
    return {
        user,
        role,
        isLabSide,
        actorId: user?._id || null,
        actorName: user?.fullName || user?.username || "",
        // staff act for their parent account
        scopeUserId: role === "staff" && user?.parentUser ? user.parentUser : user?._id || null,
        tenantId: user?.tenantId?._id || user?.tenantId || null,
    };
}

/**
 * Whose bookings a franchise-side actor may see in the cancel dialog and
 * cancel / restore: its own, and those of the accounts in its network (it
 * earned commission on them, the cancel takes that back too).
 */
export async function canReachBooking(booking, actor) {
    if (!booking) return false;
    if (actor.isLabSide) return true;
    const ownerId = idOf(booking.createdBy);
    const scopeId = idOf(actor.scopeUserId);
    if (!ownerId || !scopeId) return false;
    if (ownerId === scopeId) return true;
    return isInDownline(scopeId, ownerId, actor.tenantId);
}

/** Throws when this actor may not run `action` ("cancel" | "restore" | "delete") on this booking. */
export async function assertCanManage(booking, actor, action) {
    if (!booking) throw new BookingLifecycleError(404, "Booking not found.");
    if (actor.isLabSide) return;
    if (action === "delete") {
        throw new BookingLifecycleError(403, "Only the lab can delete bookings permanently.");
    }
    if (!(await canReachBooking(booking, actor))) {
        throw new BookingLifecycleError(403, "You can only manage bookings of your own account or your network.");
    }
    if (action === "cancel" && booking.isreportready) {
        throw new BookingLifecycleError(400, "This booking can't be cancelled because its report has already been processed. Ask the lab to cancel it.");
    }
}

/* ---------------- money ---------------- */

/**
 * Wallet bookings are the ones paid from the booker's wallet: a franchise-side
 * booker AND a booking debit recorded on that booker. A lab booking placed on
 * behalf of a franchise records its debit on the lab account and never moved
 * a wallet, so cancelling it must not move wallets either.
 */
export async function isWalletBooking(booking, session = null) {
    if (!booking.createdBy) return false;
    const booker = await withSession(User.findById(booking.createdBy).select("role"), session).lean();
    if (!booker || booker.role === "admin") return false;
    const bookerDebit = await withSession(
        Ledger.findOne({
            caseId: booking._id,
            userId: booking.createdBy,
            type: "debit",
            transactionId: { $not: /^#(CNL|RST)/ },
        }).select("_id"),
        session
    ).lean();
    return Boolean(bookerDebit);
}

/**
 * Writes the mirror image of `entries` (credit <-> debit) under a new
 * transaction id: restore uses it to undo a cancellation's rows exactly.
 * Wallets move only for wallet bookings; lab bookings never touched a wallet.
 */
async function mirrorLedgerEntries(tx, { entries, booking, transactionId, adjustWallets, describe }) {
    let refund = 0;
    let commission = 0;
    const bookerId = idOf(booking.createdBy);

    for (const entry of entries) {
        if (!["credit", "debit"].includes(entry.type)) continue;
        const amount = money(entry.amount);
        if (!amount) continue;
        const type = entry.type === "debit" ? "credit" : "debit";

        let balanceAfterTransaction;
        if (adjustWallets) {
            // credit = money back to this user, debit = money taken from this user
            const balance = await changeWallet(tx, { userId: entry.userId, delta: type === "credit" ? amount : -amount });
            balanceAfterTransaction = balance === null ? undefined : balance;
        }

        await addLedgerRow(tx, {
            userId: entry.userId,
            username: entry.username,
            role: entry.role,
            amount,
            type,
            transactionId,
            description: describe(entry, type),
            balanceAfterTransaction,
            receivedFrom: entry.receivedFrom,
            testDetails: entry.testDetails,
            sampleBarcodeId: entry.sampleBarcodeId,
            patientName: entry.patientName || booking.patientName,
            discountamount: entry.discountamount || 0,
            discountunit: entry.discountunit || 0,
            caseId: booking._id,
        });

        // booker: + money back; accounts above: + commission given back to them
        if (idOf(entry.userId) === bookerId) refund += type === "credit" ? amount : -amount;
        else commission += type === "credit" ? amount : -amount;
    }
    return { refund: money(refund), commission: money(commission) };
}

/** What a cancellation would refund / reverse — for the confirmation dialog. */
export async function previewFinancialImpact(booking) {
    const [entries, wallet, booker] = await Promise.all([
        bookingOwnEntries(booking._id),
        isWalletBooking(booking),
        booking.createdBy ? User.findById(booking.createdBy).select("username fullName role").lean() : null,
    ]);
    const bookerId = idOf(booking.createdBy);
    let refund = 0;
    let commission = 0;
    netByAccount(entries).forEach((account, key) => {
        if (key === bookerId) refund += -account.net;
        else commission += account.net;
    });
    return {
        walletBooking: wallet,
        bookedBy: booker ? { name: booker.fullName || booker.username || "", role: booker.role } : null,
        walletRefund: wallet ? money(refund) : 0,
        commissionReversal: wallet ? money(commission) : 0,
        patientPaid: booking.paymentTracked ? money(booking.amountPaid) : 0,
    };
}

/* ---------------- targets (franchisee monthly targets) ---------------- */

const bookingNetInTarget = (target, bookingId) =>
    target.history
        .filter((h) => idOf(h.bookingId) === idOf(bookingId))
        .reduce((sum, h) => sum + (Number(h.amount) || 0), 0);

/** Saves a target changed in the money work; without a transaction, the undo puts it back. */
async function saveTargetInWork(tx, target, before) {
    await target.save(tx.opts);
    const pushedId = target.history[target.history.length - 1]?._id;
    tx.onUndo(() => Target.updateOne(
        { _id: target._id },
        { $set: { achieved: before.achieved, status: before.status }, $pull: { history: { _id: pushedId } } }
    ));
}

async function reverseTargetForCancel(tx, booking) {
    const target = await withSession(Target.findOne({ tenantId: booking.tenantId, "history.bookingId": booking._id }), tx.session);
    if (!target) return { targetId: null, amount: 0 };
    const net = money(bookingNetInTarget(target, booking._id));
    if (net <= 0) return { targetId: null, amount: 0 };
    const before = { achieved: target.achieved, status: target.status };
    target.achieved = Math.max(0, money(Number(target.achieved || 0) - net));
    target.history.push({ amount: -net, bookingId: booking._id, description: "Booking cancelled" });
    if (target.status === "achieved" && target.achieved < Number(target.amount || 0)) target.status = "pending";
    target.lastUpdated = new Date();
    await saveTargetInWork(tx, target, before);
    return { targetId: target._id, amount: net };
}

async function reapplyTargetForRestore(tx, booking, targetId, amount) {
    if (!targetId || !amount) return;
    const target = await withSession(Target.findOne({ _id: targetId, tenantId: booking.tenantId }), tx.session);
    if (!target) return;
    const before = { achieved: target.achieved, status: target.status };
    target.achieved = money(Number(target.achieved || 0) + amount);
    target.history.push({ amount, bookingId: booking._id, description: "Booking restored" });
    if (Number(target.amount || 0) > 0 && target.achieved >= Number(target.amount)) target.status = "achieved";
    target.lastUpdated = new Date();
    await saveTargetInWork(tx, target, before);
}

/* ---------------- barcodes ---------------- */

function bookingBarcodes(booking, snapshot = []) {
    const codes = new Set();
    (booking.tableData || []).forEach((row) => {
        const code = String(row?.barcodeId || row?.confirmBarcodeId || "").trim();
        if (code) codes.add(code);
    });
    snapshot.forEach((entry) => {
        const code = String(entry?.barcode || "").trim();
        if (code) codes.add(code);
    });
    return [...codes];
}

/** Barcodes of this booking that another live booking has taken since it was cancelled. */
async function findBarcodeConflicts(booking, codes) {
    if (!codes.length) return [];
    const conflicts = new Map();
    const [accepted, liveBookings, pool] = await Promise.all([
        acceptedBarcode
            .find({ tenantId: booking.tenantId, bookingId: { $ne: booking.bookingId }, "barcodes.barcode": { $in: codes } })
            .select("bookingId barcodes.barcode")
            .lean(),
        newBooking
            .find({
                tenantId: booking.tenantId,
                _id: { $ne: booking._id },
                status: { $nin: CANCELLED_STATUS_VALUES },
                "tableData.barcodeId": { $in: codes },
            })
            .select("bookingId tableData.barcodeId")
            .lean(),
        PrePrintedBarcode.find({
            tenantId: booking.tenantId,
            barcode: { $in: codes },
            status: "used",
            usedInBookingId: { $nin: ["", booking.bookingId] },
        })
            .select("barcode usedInBookingId")
            .lean(),
    ]);
    const wanted = new Set(codes);
    accepted.forEach((doc) => (doc.barcodes || []).forEach((b) => {
        if (wanted.has(b.barcode)) conflicts.set(b.barcode, doc.bookingId);
    }));
    liveBookings.forEach((doc) => (doc.tableData || []).forEach((row) => {
        if (wanted.has(row.barcodeId)) conflicts.set(row.barcodeId, doc.bookingId);
    }));
    pool.forEach((doc) => conflicts.set(doc.barcode, doc.usedInBookingId));
    return [...conflicts.entries()].map(([barcode, usedBy]) => ({ barcode, usedBy }));
}

/* ---------------- cancel ---------------- */

/**
 * Cancels one booking (lean document of the actor's tenant).
 * Returns { purgeAt, refundAmount, commissionReversed, barcodesReleased, ... }.
 */
export async function cancelBooking({ booking, actor, reason = "", retentionDays = DEFAULT_RETENTION_DAYS }) {
    if (isCancelledStatus(booking.status)) {
        throw new BookingLifecycleError(400, `Booking ${booking.bookingId} is already cancelled.`);
    }
    const now = new Date();
    const days = normalizeRetentionDays(retentionDays);
    const purgeAt = new Date(now.getTime() + days * DAY_MS);
    const cleanReason = String(reason || "").replace(/\s+/g, " ").trim().slice(0, 500);
    const previousStatus = booking.status || "pending";

    // 1. claim: only one request can move this exact status to "cancelled"
    const claimed = await newBooking.findOneAndUpdate(
        { _id: booking._id, tenantId: booking.tenantId, status: booking.status ?? null },
        {
            $set: {
                status: "cancelled",
                cancellation: {
                    cancelledAt: now,
                    cancelledBy: actor.actorId,
                    cancelledByName: actor.actorName,
                    reason: cleanReason,
                    previousStatus,
                    retentionDays: days,
                    purgeAt,
                    restorable: true,
                    lockedAt: now,
                },
            },
        },
        { new: true }
    ).lean();
    if (!claimed) {
        throw new BookingLifecycleError(409, `Booking ${booking.bookingId} was changed by someone else just now. Refresh and try again.`);
    }

    // 2. snapshot barcodes (restore puts them back)
    const [acceptedDocs, poolDocs] = await Promise.all([
        acceptedBarcode.find({ tenantId: booking.tenantId, bookingId: booking.bookingId }).lean(),
        PrePrintedBarcode.find({
            tenantId: booking.tenantId,
            status: "used",
            $or: [{ usedInBookingRef: booking._id }, { usedInBookingId: booking.bookingId }],
        }).select("barcode").lean(),
    ]);
    const acceptedSnapshot = acceptedDocs.flatMap((doc) => (doc.barcodes || []).map(({ _id, ...rest }) => rest));

    // 3. money + target + final record, all or nothing
    let outcome;
    try {
        outcome = await runMoneyWork(async (tx) => {
            const { session } = tx;
            const ledgerTransactionId = makeTxnId(CANCEL_TXN_PREFIX);
            const walletAdjusted = await isWalletBooking(booking, session);
            // one row per account: the booker gets back everything it paid (also
            // for tests added by edits), every account above gives back its net commission
            const moneyResult = await reverseBookingMoney(tx, {
                booking,
                entries: await bookingOwnEntries(booking._id, session),
                transactionId: ledgerTransactionId,
                adjustWallets: walletAdjusted,
                describe: ({ isBooker, type }) => {
                    if (isBooker) {
                        return type === "credit"
                            ? `Booking cancellation refund for ${booking.bookingId}`
                            : `Booking cancelled: ${booking.bookingId} adjusted`;
                    }
                    if (!walletAdjusted) {
                        return type === "credit"
                            ? `Booking ${booking.bookingId} cancelled`
                            : `Booking ${booking.bookingId} cancelled: record reversed`;
                    }
                    return type === "debit"
                        ? `Commission reversal for cancelled booking ${booking.bookingId}`
                        : `Booking ${booking.bookingId} cancelled: commission adjusted`;
                },
            });
            const target = await reverseTargetForCancel(tx, booking);
            await newBooking.updateOne(
                { _id: booking._id },
                {
                    $set: {
                        "cancellation.ledgerTransactionId": ledgerTransactionId,
                        "cancellation.walletAdjusted": walletAdjusted,
                        "cancellation.refundAmount": walletAdjusted ? moneyResult.refund : 0,
                        "cancellation.commissionReversed": walletAdjusted ? moneyResult.commission : 0,
                        "cancellation.targetId": target.targetId,
                        "cancellation.targetAmount": target.amount,
                        "cancellation.acceptedBarcodes": acceptedSnapshot,
                        "cancellation.prePrintedBarcodes": poolDocs.map((d) => d.barcode),
                        "cancellation.lockedAt": null,
                    },
                    $push: {
                        cancellationLog: { action: "cancelled", at: now, by: actor.actorId, byName: actor.actorName, reason: cleanReason },
                    },
                },
                session ? { session } : {}
            );
            return { walletAdjusted, ...moneyResult };
        });
    } catch (error) {
        // nothing was reversed: put the booking back exactly as it was
        await newBooking.updateOne(
            { _id: booking._id, status: "cancelled" },
            { $set: { status: previousStatus }, $unset: { cancellation: "" } }
        );
        throw error;
    }

    // 4. free the barcodes for reuse (restore re-claims them)
    await releasePrePrintedBarcodesForBooking({
        tenantId: booking.tenantId,
        bookingDoc: booking,
        bookingId: booking.bookingId,
        cleanupAcceptedBarcodes: true,
    });
    await logStaffActivity(actor, "booking_cancellation", `${actor.actorName} cancelled a booking`, booking);

    return {
        bookingId: booking.bookingId,
        purgeAt,
        retentionDays: days,
        refundAmount: outcome.walletAdjusted ? outcome.refund : 0,
        commissionReversed: outcome.walletAdjusted ? outcome.commission : 0,
        barcodesReleased: bookingBarcodes(booking, acceptedSnapshot).length,
    };
}

/* ---------------- restore ---------------- */

export async function restoreBooking({ booking, actor }) {
    if (!isCancelledStatus(booking.status)) {
        throw new BookingLifecycleError(400, `Booking ${booking.bookingId} is not cancelled.`);
    }
    const c = booking.cancellation;
    if (!c || !c.cancelledAt || c.restorable === false) {
        throw new BookingLifecycleError(400, `Booking ${booking.bookingId} was cancelled before restore was supported, so it can't be restored. Create a new booking instead.`);
    }
    if (c.purgeAt && new Date(c.purgeAt) <= new Date()) {
        throw new BookingLifecycleError(410, `The restore window for booking ${booking.bookingId} has ended.`);
    }

    // claim
    const now = new Date();
    const claimed = await newBooking.findOneAndUpdate(
        { _id: booking._id, tenantId: booking.tenantId, status: { $in: CANCELLED_STATUS_VALUES }, ...lockFreeFilter() },
        { $set: { "cancellation.lockedAt": now } },
        { new: true }
    ).lean();
    if (!claimed) {
        throw new BookingLifecycleError(409, `Booking ${booking.bookingId} is being processed right now. Try again in a moment.`);
    }
    const cc = claimed.cancellation;
    const unlock = () => newBooking.updateOne({ _id: booking._id }, { $set: { "cancellation.lockedAt": null } });
    const snapshot = Array.isArray(cc.acceptedBarcodes) ? cc.acceptedBarcodes : [];

    // 1. read-only checks: barcodes still free, wallet covers the re-debit
    try {
        const conflicts = await findBarcodeConflicts(claimed, bookingBarcodes(claimed, snapshot));
        if (conflicts.length) {
            const list = conflicts.slice(0, 5).map((x) => `${x.barcode} (now in ${x.usedBy})`).join(", ");
            throw new BookingLifecycleError(409, `Can't restore: barcode ${list} is already used by another booking.`, { conflicts });
        }
        if (cc.walletAdjusted && cc.refundAmount > 0) {
            const booker = await User.findById(claimed.createdBy).select("bookingWallet overdraftAllowed overdraftLimit username").lean();
            if (booker) {
                const after = Number(booker.bookingWallet || 0) - Number(cc.refundAmount);
                const overdraftOk = Boolean(booker.overdraftAllowed) && Math.abs(after) <= Number(booker.overdraftLimit || 0);
                if (after < 0 && !overdraftOk) {
                    throw new BookingLifecycleError(402, `Can't restore: ${booker.username || "the booking account"} has ₹${money(booker.bookingWallet)} in wallet but ₹${money(cc.refundAmount)} is needed. Recharge the wallet first.`);
                }
            }
        }
    } catch (error) {
        await unlock();
        throw error;
    }

    // 2. barcodes back in place (undone again if the money step fails)
    if (snapshot.length) {
        await acceptedBarcode.findOneAndUpdate(
            { tenantId: claimed.tenantId, bookingId: claimed.bookingId },
            { $set: { barcodes: snapshot } },
            { upsert: true }
        );
    }
    await syncPrePrintedBarcodesForBooking({
        tenantId: claimed.tenantId,
        bookingDoc: claimed,
        tableData: claimed.tableData,
        actorUser: actor.user,
    });

    // 3. money + target + status, all or nothing
    const previousStatus = cc.previousStatus && !isCancelledStatus(cc.previousStatus) ? cc.previousStatus : "pending";
    try {
        await runMoneyWork(async (tx) => {
            const { session } = tx;
            const cancelEntries = cc.ledgerTransactionId
                ? await withSession(Ledger.find({ caseId: claimed._id, transactionId: cc.ledgerTransactionId }), session).lean()
                : [];
            const bookerId = idOf(claimed.createdBy);
            await mirrorLedgerEntries(tx, {
                entries: cancelEntries,
                booking: claimed,
                transactionId: makeTxnId(RESTORE_TXN_PREFIX),
                adjustWallets: Boolean(cc.walletAdjusted),
                describe: (entry, type) => {
                    if (idOf(entry.userId) === bookerId || !cc.walletAdjusted) {
                        return type === "debit"
                            ? `Booking restored: ${claimed.bookingId} charged again`
                            : `Booking restored: ${claimed.bookingId} adjusted`;
                    }
                    return type === "credit"
                        ? `Commission restored for booking ${claimed.bookingId}`
                        : `Booking restored: ${claimed.bookingId} commission adjusted`;
                },
            });
            await reapplyTargetForRestore(tx, claimed, cc.targetId, cc.targetAmount);
            await newBooking.updateOne(
                { _id: claimed._id },
                {
                    $set: { status: previousStatus },
                    $unset: { cancellation: "" },
                    $push: { cancellationLog: { action: "restored", at: now, by: actor.actorId, byName: actor.actorName } },
                },
                tx.opts
            );
        });
    } catch (error) {
        await releasePrePrintedBarcodesForBooking({
            tenantId: claimed.tenantId,
            bookingDoc: claimed,
            bookingId: claimed.bookingId,
            cleanupAcceptedBarcodes: true,
        });
        await unlock();
        throw error;
    }

    await logStaffActivity(actor, "booking_restored", `${actor.actorName} restored a cancelled booking`, claimed);
    return { bookingId: claimed.bookingId, status: previousStatus, recharged: cc.walletAdjusted ? money(cc.refundAmount) : 0 };
}

/* ---------------- permanent delete ---------------- */

function notificationFilter(booking) {
    return {
        "relatedData.bookingId": booking.bookingId,
        $or: [{ tenantId: booking.tenantId }, { "relatedData.tenantId": booking.tenantId }],
    };
}

/** _ids of the booking's saved reports (PDF settings / offline copies point at them). */
async function bookingReportIds(booking) {
    const rows = await reports.find({ tenantId: booking.tenantId, bookingId: booking.bookingId }).select("_id").lean();
    return rows.map((r) => r._id);
}

// Everything that belongs to one booking. Ledger is deliberately absent.
// The main PDF generator saves customizations by reportId only (no bookingId /
// tenantId), so PDF data is matched by the report ids as well - otherwise those
// documents (the largest in the database) stayed behind as orphans.
function relatedDataTargets(booking, reportIds = []) {
    const scoped = { tenantId: booking.tenantId, bookingId: booking.bookingId };
    const pdfScoped = reportIds.length ? { $or: [{ reportId: { $in: reportIds } }, scoped] } : scoped;
    const notifications = () => mongoose.connection?.db?.collection("notifications") || null;
    return [
        { key: "acceptedBarcodes", label: "Sample barcode records", count: () => acceptedBarcode.countDocuments(scoped), remove: () => acceptedBarcode.deleteMany(scoped) },
        { key: "resultValues", label: "Entered result values", count: () => bookedTestsresult.countDocuments({ BookingId: booking._id }), remove: () => bookedTestsresult.deleteMany({ BookingId: booking._id }) },
        { key: "reports", label: "Saved reports", count: () => reports.countDocuments(scoped), remove: () => reports.deleteMany(scoped) },
        { key: "invoices", label: "Saved bills / invoices", count: () => invoices.countDocuments(scoped), remove: () => invoices.deleteMany(scoped) },
        { key: "conversations", label: "Message threads", count: () => Conversation.countDocuments(scoped), remove: () => Conversation.deleteMany(scoped) },
        { key: "offlineReports", label: "Offline report links", count: () => OfflineReport.countDocuments(pdfScoped), remove: () => OfflineReport.deleteMany(pdfScoped) },
        { key: "qrLinks", label: "QR report links", count: () => QrReportLink.countDocuments(scoped), remove: () => QrReportLink.deleteMany(scoped) },
        {
            key: "externalReports",
            label: "External report attachments",
            count: () => ExternalReportAttachment.countDocuments({
                ...scoped,
                status: { $in: ["active", "deleting", "delete_failed"] },
            }),
            remove: async () => {
                const res = await purgeExternalAttachmentsForBookings({
                    tenantId: booking.tenantId,
                    bookingIds: [booking.bookingId],
                    bookingObjectIds: [booking._id],
                    reason: "cancelled_booking_purged",
                });
                return { deletedCount: res.purged };
            },
        },
        { key: "reportSettings", label: "Report print settings", count: () => customization.countDocuments(pdfScoped), remove: () => customization.deleteMany(pdfScoped) },
        {
            key: "notifications",
            label: "Notifications",
            count: async () => (notifications() ? notifications().countDocuments(notificationFilter(booking)) : 0),
            remove: async () => (notifications() ? notifications().deleteMany(notificationFilter(booking)) : { deletedCount: 0 }),
        },
    ];
}

/** Counts of what a permanent delete would remove (for the confirmation dialog). */
export async function previewPurge(booking) {
    const reportIds = await bookingReportIds(booking).catch(() => []);
    const items = await Promise.all(
        relatedDataTargets(booking, reportIds).map(async (t) => {
            try {
                return { key: t.key, label: t.label, count: Number(await t.count()) || 0 };
            } catch {
                return { key: t.key, label: t.label, count: 0 };
            }
        })
    );
    return [{ key: "booking", label: "Booking", count: 1 }, ...items.filter((i) => i.count > 0)];
}

/**
 * Deletes a CANCELLED booking and every record that belongs to it.
 * expectExpired: only when its restore window has ended (scheduled job).
 * Returns { bookingId, deleted: { key: count }, total } or null when skipped.
 */
export async function purgeCancelledBooking({ booking, expectExpired = false }) {
    const now = new Date();
    const conditions = [{ status: { $in: CANCELLED_STATUS_VALUES } }, lockFreeFilter()];
    if (expectExpired) conditions.push(expiredFilter(now));
    const claimed = await newBooking.findOneAndUpdate(
        { _id: booking._id, tenantId: booking.tenantId, $and: conditions },
        { $set: { "cancellation.lockedAt": now } },
        { new: true }
    ).lean();
    if (!claimed) {
        if (expectExpired) return null; // restored or handled elsewhere meanwhile
        throw new BookingLifecycleError(409, `Booking ${booking.bookingId} is being processed right now. Try again in a moment.`);
    }

    const deleted = {};
    // read before the reports are deleted below
    const reportIds = await bookingReportIds(claimed);
    // pre-printed barcodes back to the pool + accepted barcode docs gone
    await releasePrePrintedBarcodesForBooking({
        tenantId: claimed.tenantId,
        bookingDoc: claimed,
        bookingId: claimed.bookingId,
        cleanupAcceptedBarcodes: true,
    });
    for (const t of relatedDataTargets(claimed, reportIds)) {
        try {
            const result = await t.remove();
            if (result?.deletedCount) deleted[t.key] = result.deletedCount;
        } catch (error) {
            console.error(`[Booking purge] ${claimed.bookingId}: ${t.key} not deleted:`, error?.message || error);
        }
    }
    // stop counting in franchisee targets (also for cancellations made before this feature)
    try {
        const targets = await Target.find({ tenantId: claimed.tenantId, "history.bookingId": claimed._id });
        for (const target of targets) {
            const net = bookingNetInTarget(target, claimed._id);
            target.achieved = Math.max(0, money(Number(target.achieved || 0) - net));
            target.history = target.history.filter((h) => idOf(h.bookingId) !== idOf(claimed._id));
            await target.save();
        }
    } catch (error) {
        console.error(`[Booking purge] ${claimed.bookingId}: target cleanup failed:`, error?.message || error);
    }

    await newBooking.deleteOne({ _id: claimed._id });
    deleted.booking = 1;
    const total = Object.values(deleted).reduce((a, b) => a + b, 0);
    return { bookingId: claimed.bookingId, deleted, total };
}

/** Instant delete: cancels first when needed (so money is reversed), then purges. */
export async function deleteBookingPermanently({ booking, actor, reason = "" }) {
    let cancelled = null;
    let current = booking;
    if (!isCancelledStatus(booking.status)) {
        cancelled = await cancelBooking({ booking, actor, reason: reason || "Deleted permanently", retentionDays: 1 });
        current = await newBooking.findById(booking._id).lean();
    }
    const purged = await purgeCancelledBooking({ booking: current });
    await logStaffActivity(actor, "booking_deleted", `${actor.actorName} permanently deleted a booking`, booking);
    return {
        ...purged,
        refundAmount: cancelled?.refundAmount || 0,
        commissionReversed: cancelled?.commissionReversed || 0,
    };
}

/* ---------------- scheduled purge ---------------- */

/** Deletes every cancelled booking whose restore window has ended. */
export async function purgeExpiredCancelledBookings({ batchSize = 200, maxBatches = 50 } = {}) {
    const summary = { purged: 0, records: 0, failed: 0 };
    const failedIds = new Set();
    for (let batch = 0; batch < maxBatches; batch += 1) {
        const now = new Date();
        const due = await newBooking
            .find({
                _id: { $nin: [...failedIds] },
                $and: [{ status: { $in: CANCELLED_STATUS_VALUES } }, expiredFilter(now), lockFreeFilter()],
            })
            .select("_id bookingId tenantId status createdAt cancellation tableData")
            .limit(batchSize)
            .lean();
        if (!due.length) break;

        for (const booking of due) {
            try {
                const result = await purgeCancelledBooking({ booking, expectExpired: true });
                if (result) {
                    summary.purged += 1;
                    summary.records += result.total;
                }
            } catch (error) {
                summary.failed += 1;
                failedIds.add(booking._id);
                console.error(`[Booking purge] ${booking.bookingId} failed:`, error?.message || error);
            }
        }
        if (due.length < batchSize) break;
    }
    return summary;
}

/* ---------------- misc ---------------- */

async function logStaffActivity(actor, activityType, action, booking) {
    if (actor.role !== "staff" || !actor.actorId) return;
    try {
        await User.findByIdAndUpdate(actor.actorId, {
            $push: {
                activities: {
                    activityType,
                    details: {
                        staffId: actor.actorId,
                        staffName: actor.actorName,
                        action,
                        patientName: booking.patientName,
                        patientBookingId: booking._id,
                        bookingId: booking.bookingId,
                    },
                    reference: { model: "Booking", id: booking._id },
                    timestamp: new Date(),
                },
            },
        });
    } catch (error) {
        console.error("[Booking lifecycle] staff activity not logged:", error?.message || error);
    }
}

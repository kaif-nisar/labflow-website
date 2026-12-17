/* ==========================================================================
   A booking's money in the ledger
   --------------------------------------------------------------------------
   Every ledger row of a booking carries its caseId (the booking _id). What a
   booking has moved, per account, is the sum of those rows:

     net = credits - debits      (its effect on that account's wallet)

   - booker of a franchise booking: net = -(what it paid)  = -(booking total)
   - each account above it:         net = +(commission earned on the booking)
   - lab booking: one record row for the lab account, net = -(booking total),
     no wallet moved (the lab does not pay itself).

   Cancel rows (#CNL) and the restore rows that undo them (#RST) are not part
   of the booking's own money: on a live booking they net to 0.

   Edits append rows (#EDT) instead of changing old ones, so the ledger stays
   an audit trail and the sums above always match the booking.
   ========================================================================== */
import { Ledger } from "../models/ledger.model.js";
import { addLedgerRow, changeWallet, roundMoney } from "./moneyWork.js";

export const CANCEL_TXN_PREFIX = "#CNL";
export const RESTORE_TXN_PREFIX = "#RST";
export const EDIT_TXN_PREFIX = "#EDT";

export const isLifecycleTxn = (transactionId) => /^#(CNL|RST)/.test(String(transactionId || ""));
export const makeTxnId = (prefix) => `${prefix}${Date.now()}${Math.floor(Math.random() * 1000)}`;

const idOf = (value) => (value && value._id ? String(value._id) : value ? String(value) : "");
const withSession = (query, session) => (session ? query.session(session) : query);
const nameKey = (value) => String(value || "").replace(/\s+/g, " ").trim().toLowerCase();

/** The ledger rows that make up the booking itself (no cancel / restore mirrors). */
export async function bookingOwnEntries(bookingId, session = null) {
    const entries = await withSession(Ledger.find({ caseId: bookingId }), session).lean();
    return entries.filter((entry) => ["credit", "debit"].includes(entry.type) && !isLifecycleTxn(entry.transactionId));
}

/**
 * Per account: the net effect of `entries` on its wallet, plus per item what
 * it paid (price) and earned (commission), for readable reversal rows.
 * Returns Map(userId -> { userId, username, role, net, receivedFrom, items })
 */
export function netByAccount(entries = []) {
    const accounts = new Map();
    for (const entry of entries) {
        if (!["credit", "debit"].includes(entry.type)) continue;
        const key = idOf(entry.userId);
        if (!key) continue;
        const sign = entry.type === "credit" ? 1 : -1;
        let account = accounts.get(key);
        if (!account) {
            account = { userId: entry.userId, username: entry.username, role: entry.role, net: 0, receivedFrom: "", items: new Map() };
            accounts.set(key, account);
        }
        account.net = roundMoney(account.net + sign * roundMoney(entry.amount));
        if (!account.receivedFrom && entry.receivedFrom) account.receivedFrom = entry.receivedFrom;
        if (!account.username && entry.username) account.username = entry.username;
        if (!account.role && entry.role) account.role = entry.role;

        for (const line of entry.testDetails || []) {
            const itemKey = line?.itemKey || "";
            const lineKey = itemKey || `name:${nameKey(line?.testName)}`;
            if (lineKey === "name:") continue;
            let item = account.items.get(lineKey);
            if (!item) {
                item = { itemKey, testName: line.testName || "", price: 0, commission: 0, childPrice: null };
                account.items.set(lineKey, item);
            }
            if (!item.testName && line.testName) item.testName = line.testName;
            const hasCommission = Number.isFinite(Number(line.commissionAmount)) && line.commissionAmount !== null;
            if (hasCommission) {
                item.commission = roundMoney(item.commission + sign * roundMoney(line.commissionAmount));
                if (sign > 0 && Number.isFinite(Number(line.testPrice))) item.childPrice = roundMoney(line.testPrice);
            } else if (Number.isFinite(Number(line.testPrice))) {
                item.price = roundMoney(item.price + sign * roundMoney(line.testPrice));
            }
        }
    }
    return accounts;
}

/** Item lines for a row that gives back what an account paid / takes back what it earned. */
function reversalLines(account) {
    const lines = [];
    account.items.forEach((item) => {
        if (account.net < 0 && item.price < 0) {
            lines.push({ testName: item.testName, testPrice: roundMoney(-item.price), ...(item.itemKey ? { itemKey: item.itemKey } : {}) });
        } else if (account.net > 0 && item.commission > 0) {
            lines.push({
                testName: item.testName,
                ...(item.childPrice !== null ? { testPrice: item.childPrice } : {}),
                commissionAmount: item.commission,
                ...(item.itemKey ? { itemKey: item.itemKey } : {}),
            });
        }
    });
    return lines;
}

/**
 * Writes one row per account that undoes everything `entries` moved for it
 * (cancel). Wallets move only when `adjustWallets` (franchise wallet bookings).
 * Returns { refund (to the booker), commission (taken back from the accounts above) }.
 */
export async function reverseBookingMoney(tx, { booking, entries, transactionId, adjustWallets, describe }) {
    const bookerId = idOf(booking.createdBy);
    const accounts = netByAccount(entries);
    let refund = 0;
    let commission = 0;
    let bookerUsername = "";
    accounts.forEach((account, key) => {
        if (key === bookerId && account.username) bookerUsername = account.username;
    });

    for (const [key, account] of accounts) {
        const net = roundMoney(account.net);
        if (!net) continue;
        // credit = money back to this account, debit = money taken from it
        const type = net > 0 ? "debit" : "credit";
        const amount = Math.abs(net);
        let balanceAfterTransaction;
        if (adjustWallets) {
            const balance = await changeWallet(tx, { userId: account.userId, delta: -net });
            balanceAfterTransaction = balance === null ? undefined : balance;
        }
        const isBooker = key === bookerId;
        await addLedgerRow(tx, {
            userId: account.userId,
            username: account.username,
            role: account.role,
            amount,
            type,
            transactionId,
            description: describe({ isBooker, type, amount }),
            balanceAfterTransaction,
            // commission rows name the account below; the statement reads it
            receivedFrom: isBooker ? undefined : (account.receivedFrom || bookerUsername || undefined),
            testDetails: reversalLines(account),
            sampleBarcodeId: (booking.tableData || []).map((row) => row?.barcodeId).filter(Boolean),
            patientName: booking.patientName,
            discountamount: 0,
            discountunit: 0,
            caseId: booking._id,
        });
        if (isBooker) refund = roundMoney(refund + (type === "credit" ? amount : -amount));
        else commission = roundMoney(commission + (type === "debit" ? amount : -amount));
    }
    return { refund, commission };
}

/**
 * Lab bookings (no wallet): the lab's record of the booking must equal the
 * booking total after an edit. Returns the row to write, or null when the
 * record already matches or the booking was never recorded in the ledger.
 */
export function planLabRecordAdjustment({ entries = [], newTotal }) {
    const debits = entries.filter((entry) => entry.type === "debit");
    const recordRow = debits[0] || entries[0];
    if (!recordRow) return null;
    const recordUserId = idOf(recordRow.userId);
    const recorded = roundMoney(entries
        .filter((entry) => idOf(entry.userId) === recordUserId)
        .reduce((sum, entry) => sum + (entry.type === "debit" ? 1 : -1) * roundMoney(entry.amount), 0));
    const delta = roundMoney(roundMoney(newTotal) - recorded);
    if (!delta) return null;
    return {
        userId: recordRow.userId,
        username: recordRow.username,
        role: recordRow.role,
        recorded,
        target: roundMoney(newTotal),
        delta,
    };
}

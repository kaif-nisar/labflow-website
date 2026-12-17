/* ==========================================================================
   Wallet money of franchise bookings
   --------------------------------------------------------------------------
   A franchise account books at its own rate and pays from its booking
   wallet. Every account above it earns (rate of the account below) minus
   (its own rate). This file plans that money for a list of items and reads
   back, per item, what a booking has already charged, so an edit can charge
   an added test and give back exactly what a removed test cost.

   Ledger lines carry `itemKey` ("test:<id>") from now on. Older lines only
   have the item name, so reading falls back to matching by name.
   ========================================================================== */
import { User } from "../models/user.model.js";
import { ApiError } from "./apiError.js";
import { BOOKING_ITEM_MODEL_BY_TYPE } from "./doctorPricing.js";
import { labCommissionLine } from "./labCommission.js";

export const roundMoney = (value) => {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    return Math.round(num * 100) / 100;
};

const idOf = (value) => (value && value._id ? String(value._id) : value ? String(value) : "");

// Cancel / restore entries mirror each other; on an active booking they net to 0.
const LIFECYCLE_TXN = /^#(CNL|RST)/;

export function normalizeBookingItemType(value) {
    const normalized = String(value || "").trim().toLowerCase();
    if (normalized === "test" || normalized === "testschema") return "test";
    if (["panel", "panels", "pannel", "addpannel"].includes(normalized)) return "panel";
    if (normalized === "package" || normalized === "packages") return "package";
    return null;
}

/** "test:<id>" for a booked item, "" when the type or id is missing. */
export function bookingItemKey(itemType, itemId) {
    const type = normalizeBookingItemType(itemType);
    const id = idOf(itemId).trim();
    return type && id ? `${type}:${id}` : "";
}

const normalizeName = (value) => String(value || "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Plans the wallet charge of `items` for `bookingUser` (no writes).
 * Returns the total, the booker's ledger lines, the commission each account
 * above earns, and the lab-commission lines.
 */
export async function planNetworkCharge({ tenantId, bookingUser, items = [] }) {
    const commissionRows = [];
    const testDetails = [];
    const labCommissionLines = [];
    const parentUserCache = new Map();
    let total = 0;

    for (const item of items) {
        const model = BOOKING_ITEM_MODEL_BY_TYPE[item.itemType];
        const catalogDoc = model
            ? await model.findOne({ _id: item.itemId, tenantId }).select("assignedPrices final_price").lean()
            : null;
        if (!catalogDoc) {
            throw new ApiError(404, `Test/Package with ID ${item.itemId} not found`);
        }

        const itemKey = bookingItemKey(item.itemType, item.itemId);
        const assignedPrices = catalogDoc.assignedPrices || [];
        let currentPrice = Number(item.price || 0);
        const chargedPrice = currentPrice;
        let paidToNetwork = 0;
        total += chargedPrice;

        testDetails.push({ testName: item.itemName, testPrice: currentPrice, itemKey });

        let parentId = bookingUser.createdBy;
        let childUsername = bookingUser.username;
        const visited = new Set([idOf(bookingUser._id)]);

        while (parentId && !visited.has(idOf(parentId))) {
            visited.add(idOf(parentId));
            let parentUser = parentUserCache.get(idOf(parentId));
            if (!parentUser) {
                parentUser = await User.findOne({ _id: parentId, tenantId })
                    .select("username role createdBy")
                    .lean();
                if (!parentUser) {
                    console.warn(`Commission chain ends: parent ${parentId} not found.`);
                    break;
                }
                parentUserCache.set(idOf(parentId), parentUser);
            }

            const parentPrice = assignedPrices.find((price) => idOf(price.userId) === idOf(parentUser._id))?.price;
            if (parentPrice === undefined || parentPrice === null) {
                // No price for this account: it earns nothing, the next one up
                // is compared with the same child price.
                parentId = parentUser.createdBy;
                continue;
            }

            const commission = Math.round((currentPrice - Number(parentPrice)) * 100) / 100;
            if (commission > 0) {
                paidToNetwork += commission;
                commissionRows.push({
                    parentId: parentUser._id,
                    parentUsername: parentUser.username,
                    parentRole: parentUser.role,
                    amount: commission,
                    childUsername,
                    childPrice: currentPrice,
                    itemName: item.itemName,
                    itemKey,
                });
            }

            parentId = parentUser.createdBy;
            childUsername = parentUser.username;
            currentPrice = Number(parentPrice);
        }

        labCommissionLines.push(labCommissionLine({
            item,
            chargedPrice,
            paidToNetwork,
            labPrice: catalogDoc.final_price,
        }));
    }

    return {
        total: roundMoney(total),
        commissionRows,
        testDetails,
        labCommissionLines,
    };
}

/**
 * What a booking has charged so far, per item, read from its ledger entries.
 * `items` are the items to report on (any mix of booked / removed ones).
 *
 * Returns Map(itemKey -> {
 *   charged,                                   // net taken from the booker's wallet
 *   commissions: Map(userId -> { userId, username, role, amount }),  // net paid up the network
 * })
 */
export function summarizeItemLedger({ entries = [], bookerId, items = [] }) {
    const summary = new Map();
    const itemsByKey = new Map();
    const keysByName = new Map();

    items.forEach((item) => {
        const key = bookingItemKey(item.itemType, item.itemId);
        if (!key || summary.has(key)) return;
        summary.set(key, { charged: 0, commissions: new Map() });
        itemsByKey.set(key, item);
        const name = normalizeName(item.itemName);
        if (name) keysByName.set(name, [...(keysByName.get(name) || []), key]);
    });

    const resolveKey = (detail) => {
        if (detail?.itemKey) return summary.has(detail.itemKey) ? detail.itemKey : null;
        const keys = keysByName.get(normalizeName(detail?.testName)) || [];
        if (keys.length <= 1) return keys[0] || null;
        // two booked items share a name: the price tells them apart
        return keys.find((key) => roundMoney(itemsByKey.get(key)?.price) === roundMoney(detail?.testPrice)) || keys[0];
    };

    const bookerKey = idOf(bookerId);
    for (const entry of entries) {
        if (!["credit", "debit"].includes(entry?.type)) continue;
        if (LIFECYCLE_TXN.test(String(entry.transactionId || ""))) continue;

        const details = Array.isArray(entry.testDetails) ? entry.testDetails : [];
        const isBooker = idOf(entry.userId) === bookerKey;

        for (const detail of details) {
            const key = resolveKey(detail);
            if (!key) continue;
            const row = summary.get(key);

            if (isBooker) {
                // the booker pays with a debit, gets money back with a credit
                const sign = entry.type === "debit" ? 1 : -1;
                row.charged = roundMoney(row.charged + sign * roundMoney(detail.testPrice));
                continue;
            }

            // an account above earns with a credit, gives it back with a debit
            const sign = entry.type === "credit" ? 1 : -1;
            const amount = detail.commissionAmount !== undefined && detail.commissionAmount !== null
                ? roundMoney(detail.commissionAmount)
                : details.length === 1 ? roundMoney(entry.amount) : 0;
            if (!amount) continue;
            const userKey = idOf(entry.userId);
            const current = row.commissions.get(userKey) || {
                userId: entry.userId,
                username: entry.username || "",
                role: entry.role,
                amount: 0,
            };
            current.amount = roundMoney(current.amount + sign * amount);
            row.commissions.set(userKey, current);
        }
    }

    return summary;
}

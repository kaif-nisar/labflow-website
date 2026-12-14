// The lab's commission on franchise bookings.
//
// A franchise account books at its own rate. Each account above it earns
// (rate of the account below - its own rate), see NewBooking.controller.js.
// The lab keeps the rest: the booker's rate minus those commissions. Its
// commission is what it keeps over the item's own price (final_price, the
// price in Test Database): ₹1300 test given at ₹1326 = ₹26 commission.
// Negative when an account was given a rate below the lab's own price.

const round2 = (value) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const moneyOrNull = (value) => {
    if (value === undefined || value === null || value === "") return null;
    const amount = Number(value);
    return Number.isFinite(amount) ? round2(amount) : null;
};

/** One booked item: `paidToNetwork` is the sum of the commissions paid up the chain for it. */
export function labCommissionLine({ item, chargedPrice, paidToNetwork, labPrice }) {
    const franchiseRate = round2(Number(chargedPrice) || 0);
    const labReceives = round2(franchiseRate - (Number(paidToNetwork) || 0));
    const ownPrice = moneyOrNull(labPrice);
    return {
        itemId: item?.itemId || null,
        itemType: String(item?.itemType || ""),
        itemName: String(item?.itemName || ""),
        franchiseRate,
        labReceives,
        labPrice: ownPrice,
        // no own price: nothing to measure a commission against
        commission: ownPrice === null ? 0 : round2(labReceives - ownPrice),
    };
}

/** The booking's labCommission field from its lines (and lines already stored). */
export function buildLabCommission(lines = [], previous = null) {
    const items = [...(Array.isArray(previous?.items) ? previous.items : []), ...lines];
    return {
        total: round2(items.reduce((sum, line) => sum + (Number(line?.commission) || 0), 0)),
        items,
    };
}

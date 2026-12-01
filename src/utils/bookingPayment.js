/**
 * Patient payment / due tracking for bookings.
 *
 *   net payable  = total - discount
 *   amountPaid   = sum of payments[]
 *   dueAmount    = max(net payable - amountPaid, 0)
 *   paymentStatus: paid | partial | unpaid
 *
 * Bookings created before payment tracking existed have paymentTracked=false;
 * they are excluded from due totals until a payment is recorded on them.
 */

const PAYMENT_MODES = Object.freeze(["Cash", "UPI", "Card", "Online", "Cheque", "Other"]);

const PAYMENT_STATUS = Object.freeze({
    paid: "paid",
    partial: "partial",
    unpaid: "unpaid",
});

const roundMoney = (value) => {
    const num = Number(value);
    if (!Number.isFinite(num)) return 0;
    return Math.round(num * 100) / 100;
};

const normalizePaymentMode = (mode) => {
    const raw = String(mode || "").trim().toLowerCase();
    return PAYMENT_MODES.find((m) => m.toLowerCase() === raw) || "Cash";
};

const getNetPayable = (booking = {}) => {
    const total = roundMoney(booking.total);
    const discount = Math.min(Math.max(roundMoney(booking.discountamount), 0), total);
    return roundMoney(Math.max(total - discount, 0));
};

const sumPayments = (payments = []) => roundMoney(
    (Array.isArray(payments) ? payments : []).reduce((sum, p) => sum + roundMoney(p?.amount), 0)
);

const resolvePaymentStatus = (net, paid) => {
    if (net <= 0 || paid >= net) return PAYMENT_STATUS.paid;
    if (paid > 0) return PAYMENT_STATUS.partial;
    return PAYMENT_STATUS.unpaid;
};

/** Returns the derived payment fields for a booking (plain object or mongoose doc). */
const computePaymentFields = (booking = {}) => {
    const net = getNetPayable(booking);
    const paid = sumPayments(booking.payments);
    return {
        netAmount: net,
        amountPaid: paid,
        dueAmount: roundMoney(Math.max(net - paid, 0)),
        paymentStatus: resolvePaymentStatus(net, paid),
    };
};

/** Mutates a mongoose booking doc (or plain object) with fresh payment fields. */
const applyPaymentFields = (booking) => {
    if (!booking) return booking;
    const fields = computePaymentFields(booking);
    booking.netAmount = fields.netAmount;
    booking.amountPaid = fields.amountPaid;
    booking.dueAmount = fields.dueAmount;
    booking.paymentStatus = fields.paymentStatus;
    return booking;
};

const buildPaymentEntry = ({ amount, mode, note, user } = {}) => ({
    amount: roundMoney(amount),
    mode: normalizePaymentMode(mode),
    note: String(note || "").trim().slice(0, 200),
    receivedAt: new Date(),
    receivedBy: user?._id || undefined,
    receivedByName: String(user?.fullName || user?.username || "").trim(),
});

/**
 * Builds the initial payment fields for a brand-new booking.
 * amountPaid is clamped to the net payable amount.
 */
const buildInitialPaymentState = ({ total, discountamount, amountPaid, paymentMode, paymentNote, user }) => {
    const net = getNetPayable({ total, discountamount });
    const requested = Math.max(roundMoney(amountPaid), 0);
    const received = Math.min(requested, net);
    const payments = received > 0
        ? [buildPaymentEntry({ amount: received, mode: paymentMode, note: paymentNote, user })]
        : [];

    return {
        paymentTracked: true,
        paymentMode: normalizePaymentMode(paymentMode),
        payments,
        ...computePaymentFields({ total, discountamount, payments }),
    };
};

export {
    PAYMENT_MODES,
    PAYMENT_STATUS,
    roundMoney,
    normalizePaymentMode,
    getNetPayable,
    computePaymentFields,
    applyPaymentFields,
    buildPaymentEntry,
    buildInitialPaymentState,
};

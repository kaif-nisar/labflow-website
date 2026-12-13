/**
 * Patient report access gate.
 *
 * A patient may not open or download their report (QR code, WhatsApp link,
 * public download page) while money is still due on the booking. The lab keeps
 * full access from the portal; only the public, unauthenticated routes are
 * gated, and they are gated here on the server, so no client can skip it.
 *
 *   locked = booking.paymentTracked
 *            && booking is not cancelled
 *            && no lab release override (booking.reportRelease.released)
 *            && due (net payable - sum of payments) >= Rs 1
 *
 * The due amount is recomputed from payments[] (the same rule the payment
 * collection endpoint uses) instead of trusting the stored dueAmount, so a
 * payment recorded a second ago unlocks the report immediately.
 *
 * Bookings created before payment tracking existed (paymentTracked=false) and
 * reports whose booking no longer exists (data retention) are never locked:
 * there is no reliable due figure for them.
 */
import mongoose from "mongoose";
import { newBooking } from "../models/NewBooking.model.js";
import { User } from "../models/user.model.js";
import { Tenant } from "../models/tenant.model.js";
import { computePaymentFields, roundMoney } from "./bookingPayment.js";
import { isCancelledStatus } from "./bookingStatus.js";

const PAYMENT_DUE_CODE = "PAYMENT_DUE";
// Paise left over from percentage discounts (e.g. 7% of 999) must not lock a
// report: only a due of one rupee or more does.
const MIN_LOCKING_DUE = 1;

const BOOKING_GATE_FIELDS = [
    "bookingId", "tenantId", "createdBy", "patientName", "date", "createdAt", "status",
    "total", "discountamount", "payments", "paymentTracked", "reportRelease",
].join(" ");

const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2 });
const formatInr = (value) => inr.format(roundMoney(value));

const titleCase = (value) => String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase()
    .replace(/(^|[\s.'-])(\p{L})/gu, (_, sep, ch) => sep + ch.toUpperCase());

const toObjectId = (value) => {
    if (!value) return null;
    if (value instanceof mongoose.Types.ObjectId) return value;
    if (typeof value === "object" && value._id) return toObjectId(value._id);
    return mongoose.Types.ObjectId.isValid(String(value)) ? new mongoose.Types.ObjectId(String(value)) : null;
};

/** Keeps digits only; 0-prefixed / +91 Indian numbers are reduced to 10 digits. */
const normalizePhone = (value) => {
    let digits = String(value ?? "").replace(/\D/g, "");
    if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
    if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
    return digits.length >= 7 && digits.length <= 15 ? digits : "";
};

/** Pure decision: does this booking keep its report locked for the patient? */
const evaluatePaymentLock = (booking) => {
    if (!booking) return { locked: false, reason: "no-booking" };
    if (!booking.paymentTracked) return { locked: false, reason: "untracked" };
    if (isCancelledStatus(booking.status)) return { locked: false, reason: "cancelled" };

    const fields = computePaymentFields(booking);
    const payment = {
        currency: "INR",
        net: fields.netAmount,
        paid: fields.amountPaid,
        due: fields.dueAmount,
        status: fields.paymentStatus,
    };

    if (fields.dueAmount < MIN_LOCKING_DUE) return { locked: false, reason: "paid", payment };
    if (booking.reportRelease?.released) return { locked: false, reason: "released", payment };
    return { locked: true, reason: "due", payment };
};

const ROLE_LABELS = {
    admin: "Laboratory",
    superFranchisee: "Collection centre",
    franchisee: "Collection centre",
    subFranchisee: "Collection centre",
    staff: "Laboratory staff",
};

/**
 * Who the patient should call about the due: the account that registered the
 * booking (it collects the money), then the account that made the report,
 * then the lab owner. The first one with a phone number wins.
 */
const resolveDueContact = async ({ tenantId, booking, report }) => {
    const tenantObjectId = toObjectId(tenantId);
    const tenant = tenantObjectId
        ? await Tenant.findById(tenantObjectId).select("name adminDetails.userId").lean()
        : null;

    const candidateIds = [booking?.createdBy, report?.createdBy, tenant?.adminDetails?.userId]
        .map(toObjectId)
        .filter(Boolean);
    const uniqueIds = [...new Map(candidateIds.map((id) => [String(id), id])).values()];

    const users = uniqueIds.length
        ? await User.find({ _id: { $in: uniqueIds } }).select("fullName phoneNo role tenantId").lean()
        : [];
    const byId = new Map(users.map((u) => [String(u._id), u]));
    const sameTenant = (u) => !tenantObjectId || !u.tenantId || String(u.tenantId) === String(tenantObjectId);

    const ordered = uniqueIds.map((id) => byId.get(String(id))).filter((u) => u && sameTenant(u));
    const withPhone = ordered.find((u) => normalizePhone(u.phoneNo));
    const chosen = withPhone || ordered[0] || null;

    return {
        name: titleCase(chosen?.fullName) || titleCase(tenant?.name) || "",
        role: ROLE_LABELS[chosen?.role] || "Laboratory",
        phone: normalizePhone(withPhone?.phoneNo),
        labName: String(tenant?.name || "").trim(),
    };
};

const loadGateBooking = ({ tenantId, bookingId }) => {
    const tenantObjectId = toObjectId(tenantId);
    const id = String(bookingId || "").trim();
    if (!tenantObjectId || !id) return null;
    return newBooking.findOne({ tenantId: tenantObjectId, bookingId: id }).select(BOOKING_GATE_FIELDS).lean();
};

/**
 * Full access check for one report.
 * Returns { locked, reason, payment, booking, contact? } - contact only when locked.
 */
const checkReportAccess = async ({ tenantId, bookingId, report = null }) => {
    const booking = await loadGateBooking({ tenantId, bookingId });
    const decision = evaluatePaymentLock(booking);
    if (!decision.locked) return { ...decision, booking };

    const contact = await resolveDueContact({ tenantId, booking, report });
    return { ...decision, booking, contact };
};

const buildPaymentDueMessage = ({ payment, contact }) => {
    const who = contact?.phone
        ? ` Please contact ${contact.name || contact.labName || "the lab"} on ${contact.phone} to complete the payment.`
        : " Please contact the lab or collection centre where your sample was taken to complete the payment.";
    return `A payment of ${formatInr(payment?.due)} is pending for this booking. `
        + `Your report will be available to download once the full amount is paid.${who}`;
};

/** JSON body sent with HTTP 402 to the public report routes. Never contains results. */
const buildPaymentDuePayload = (access) => {
    const { booking, payment, contact } = access;
    return {
        success: false,
        code: PAYMENT_DUE_CODE,
        title: "Payment pending",
        message: buildPaymentDueMessage(access),
        booking: {
            bookingId: booking?.bookingId || "",
            patientName: titleCase(booking?.patientName),
            date: booking?.date || booking?.createdAt || null,
        },
        payment,
        contact,
    };
};

export {
    PAYMENT_DUE_CODE,
    evaluatePaymentLock,
    checkReportAccess,
    resolveDueContact,
    buildPaymentDuePayload,
    buildPaymentDueMessage,
    normalizePhone,
    formatInr,
};

/* ==========================================================================
   Booking edit: who may change what
   --------------------------------------------------------------------------
   One place that answers, for the signed-in user and one booking:
   - can they open it at all (lab side: any booking of the lab; a franchise
     account and its staff: only bookings that account made);
   - which parts they may change (tests, doctor, discount, booking ID,
     barcodes of samples already collected);
   - in whose price list new tests are priced. A booking paid from a
     franchise wallet stays in that franchise's rates, also when the lab
     edits it, because added tests are charged to that wallet.

   The edit page reads this through GET /bookings/edit-context and the save
   endpoint enforces the same answers, so the page can never offer an action
   the server would refuse.
   ========================================================================== */
import mongoose from "mongoose";
import { newBooking } from "../models/NewBooking.model.js";
import { User } from "../models/user.model.js";
import { reports } from "../models/reportData.model.js";
import { acceptedBarcode } from "../models/samples.model.js";
import { escapeRegex, idOf, resolvePrincipal, ROLE_LABELS } from "./franchiseHierarchy.js";
import { isWalletBooking } from "./bookingCancellation.js";
import { BOOKING_STATUS, normalizeStatus } from "./bookingStatus.js";

const getTenantObjectId = (req) => req.user?.tenantId?._id || req.user?.tenantId || null;

/** The account a request books for: staff act for their parent. */
export const getEffectiveBookingUserId = (req) => (
    req.user.role === "staff" ? req.user.parentUser : req.user._id
);

/**
 * Lab side (admin, or admin staff allowed to manage bookings) works on every
 * booking of the lab. Franchise accounts and their staff only on their own:
 * a franchise's staff must never reach another franchise's bookings.
 */
export const canManageBookingsAcrossTenant = (req) => {
    if (!resolvePrincipal(req.user).isLabSide) return false;
    return req.user.role === "admin"
        || (req.user.role === "staff" && Boolean(req.user.permissions?.canManageBookings));
};

export const buildBookingAccessQuery = (req, bookingIdentifier, options = {}) => {
    const { useDocumentId = false } = options;
    const query = {
        tenantId: getTenantObjectId(req),
        [useDocumentId ? "_id" : "bookingId"]: bookingIdentifier,
    };

    if (!canManageBookingsAcrossTenant(req)) {
        query.createdBy = getEffectiveBookingUserId(req);
    }

    return query;
};

/** Loads a booking the user may edit: by document id first, then by booking ID. */
export async function findBookingForEdit(req, { id = "", bookingId = "" } = {}) {
    const docId = String(id || "").trim();
    const code = String(bookingId || "").trim();
    let booking = null;

    if (docId && mongoose.Types.ObjectId.isValid(docId)) {
        booking = await newBooking.findOne(buildBookingAccessQuery(req, docId, { useDocumentId: true }));
        // The portals keep query parameters across pages, so a link with only a
        // booking ID can arrive with another booking's _id: the ID decides.
        if (booking && code && String(booking.bookingId || "").toLowerCase() !== code.toLowerCase()) {
            booking = null;
        }
    }
    if (!booking && code) {
        booking = await newBooking.findOne(buildBookingAccessQuery(req, code));
    }
    if (!booking && code) {
        // old links can carry the ID in another letter case
        const query = buildBookingAccessQuery(req, code);
        query.bookingId = { $regex: `^${escapeRegex(code)}$`, $options: "i" };
        booking = await newBooking.findOne(query);
    }
    return booking || null;
}

const MANUAL_FLAG_STATUSES = new Set([normalizeStatus(BOOKING_STATUS.hold), normalizeStatus(BOOKING_STATUS.clinical)]);

/** True for the manual Hold / clinical flags, which an edit never overrides. */
export const isManualFlagStatus = (status) => MANUAL_FLAG_STATUSES.has(normalizeStatus(status));

const displayName = (user) => String(user?.fullName || user?.username || "").trim();

/**
 * Everything the edit page and the save endpoint need to agree on.
 * `booking` may be a mongoose document or a plain object.
 */
export async function resolveEditContext(req, booking) {
    const principal = resolvePrincipal(req.user);
    const tenantId = getTenantObjectId(req);
    const ownerId = idOf(booking.createdBy);

    const [owner, walletBooking, report, acceptedDoc] = await Promise.all([
        ownerId
            ? User.findOne({ _id: ownerId, tenantId })
                .select("username fullName role bookingWallet overdraftAllowed overdraftLimit parentUser parentRole createdBy isActive")
                .lean()
            : null,
        isWalletBooking(booking),
        reports.findOne({ tenantId, bookingId: booking.bookingId }).select("status completionMeta").lean(),
        acceptedBarcode.exists({ tenantId, bookingId: booking.bookingId }),
    ]);

    const isLabSide = principal.isLabSide;
    const actorIsOwner = Boolean(ownerId) && principal.id === ownerId;
    const reportExists = Boolean(report);
    const reportProcessed = reportExists || Boolean(booking.isreportready);
    const onHold = normalizeStatus(booking.status) === normalizeStatus(BOOKING_STATUS.onHold);
    const oneLayer = String(req.user?.tenantId?.modelType || "") === "1layer";
    const ownerName = displayName(owner) || "the booking account";
    const ownerRoleLabel = ROLE_LABELS[owner?.role] || "";

    // A franchise may change tests only where it pays for them: a booking the
    // lab placed for it moved no wallet, so adding there would be free.
    const canEditTests = isLabSide || walletBooking;
    // After results are in, a franchise removing a test would get a refund for
    // work already done: only the lab may remove then.
    const canRemoveBookedTests = canEditTests && (isLabSide || !reportProcessed);
    // Wallet bookings are priced on the owner's rate card: the doctor (whose
    // rates apply) belongs to the owner, so only the owner may change it.
    const canChangeDoctor = !walletBooking || actorIsOwner;
    const permissions = {
        canEditDetails: true,
        canEditTests,
        canAddTests: canEditTests,
        canRemoveBookedTests,
        canChangeDoctor,
        // booked tests keep their booked price; the lab may re-rate a booking
        // that moved no wallet (e.g. after picking the right doctor)
        canReprice: canEditTests && canChangeDoctor && !walletBooking,
        // the new booking page stores a discount only for single-layer labs
        canEditDiscount: isLabSide && oneLayer,
        canChangeBookingId: isLabSide,
        // a franchise may re-label tubes only until the lab accepts them
        canEditBarcodes: isLabSide || onHold,
        canCollectPayment: true,
        canRefundPayment: true,
    };

    const notes = [];
    if (walletBooking && !actorIsOwner) {
        notes.push({
            code: "wallet-owner",
            tone: "info",
            text: `Billed to ${ownerName}${ownerRoleLabel ? ` (${ownerRoleLabel})` : ""}: added tests are charged to their wallet at their rates, removed tests are refunded to it.`,
        });
    } else if (walletBooking) {
        notes.push({
            code: "wallet-self",
            tone: "info",
            text: "Added tests are charged to your booking wallet; removed tests are refunded to it.",
        });
    }
    if (!canEditTests) {
        notes.push({
            code: "tests-locked",
            tone: "warn",
            text: "The lab booked these tests for you, so only the lab can change them. You can still correct patient details.",
        });
    } else if (!canRemoveBookedTests) {
        notes.push({
            code: "remove-locked",
            tone: "warn",
            text: "The report is already being processed: booked tests can no longer be removed. You can still add tests.",
        });
    }
    if (!canChangeDoctor) {
        notes.push({
            code: "doctor-locked",
            tone: "info",
            text: `The referring doctor is fixed: this booking uses ${ownerName}'s rate card.`,
        });
    }
    if (!permissions.canEditBarcodes) {
        notes.push({
            code: "barcodes-locked",
            tone: "info",
            text: "The lab has accepted these samples: barcodes of collected tubes can only be changed by the lab.",
        });
    }
    if (isLabSide && reportExists) {
        notes.push({
            code: "report-exists",
            tone: "warn",
            text: "Results are saved for this booking. Changing tests marks it Partially Completed until the report is saved again.",
        });
    }

    return {
        principal,
        actorIsOwner,
        isLabSide,
        owner,
        ownerName,
        walletBooking,
        report,
        reportExists,
        reportProcessed,
        hasAcceptedBarcodes: Boolean(acceptedDoc),
        onHold,
        permissions,
        notes,
        // price new tests the way the owner would see them
        pricesAsOwner: walletBooking && !actorIsOwner && Boolean(owner),
    };
}

/**
 * The request to price tests with. For a wallet booking edited by someone
 * else (the lab), that is the owner: its assigned rates, its doctors.
 */
export function buildPricingRequest(req, ctx) {
    if (!ctx?.pricesAsOwner) return req;
    return { user: { ...ctx.owner, tenantId: req.user.tenantId } };
}

/** The account whose assigned prices apply (non-lab pricing only). */
export function pricingBookingUserId(req, ctx, booking) {
    if (ctx?.walletBooking) return idOf(booking.createdBy);
    return getEffectiveBookingUserId(req);
}

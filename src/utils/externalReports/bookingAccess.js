import mongoose from "mongoose";
import { newBooking } from "../../models/NewBooking.model.js";
import { isInDownline, resolvePrincipal } from "../franchiseHierarchy.js";
import {
    buildNotSignedOffPayload,
    isEffectivelySignedOff,
    loadReportForSignOff,
} from "../reportSignOff.js";
import {
    buildWalletHoldPayload,
    findReportWalletHolds,
    getPublicWalletHoldPayload,
} from "../reportWalletHold.js";
import {
    buildPaymentDuePayload,
    checkReportAccess,
} from "../reportPaymentGate.js";

export const PORTAL_EXTERNAL_REPORT_ROLES = Object.freeze([
    "admin",
    "superFranchisee",
    "franchisee",
    "subFranchisee",
    "staff",
    "superAdmin",
]);

export function hasExternalReportWritePermission(user) {
    if (!user) return false;
    if (user.role !== "staff") {
        return PORTAL_EXTERNAL_REPORT_ROLES.includes(user.role);
    }
    const perms = user.permissions || {};
    return Boolean(perms.canViewReports) && Boolean(perms.canManageBookings || perms.canManageTest);
}

export function extractUserTenantId(user) {
    if (!user?.tenantId) return null;
    const raw = user.tenantId._id || user.tenantId;
    return mongoose.Types.ObjectId.isValid(raw) ? new mongoose.Types.ObjectId(raw) : null;
}

/**
 * Resolve a booking cleanly under strict tenant + downline isolation.
 * Never trusts client-supplied tenantId unless caller is platform superAdmin with no tenantId.
 */
export async function resolveBookingForExternalReport(
    reqUser,
    bookingIdentifier,
    { requireWrite = false, requestedTenantId = null } = {}
) {
    if (!reqUser) {
        return { errorStatus: 401, errorPayload: { message: "Authentication required." } };
    }

    if (!PORTAL_EXTERNAL_REPORT_ROLES.includes(reqUser.role)) {
        return { errorStatus: 403, errorPayload: { message: "Access denied." } };
    }

    if (reqUser.role === "staff") {
        if (!reqUser.permissions?.canViewReports) {
            return { errorStatus: 403, errorPayload: { message: "Permission denied: canViewReports required." } };
        }
        if (requireWrite && !hasExternalReportWritePermission(reqUser)) {
            return {
                errorStatus: 403,
                errorPayload: {
                    message: "Permission denied: booking or test management permission is required to modify external reports.",
                },
            };
        }
    }

    const trimmed = String(bookingIdentifier || "").trim();
    if (!trimmed) {
        return { errorStatus: 400, errorPayload: { message: "Booking identifier is required." } };
    }

    let tenantId = extractUserTenantId(reqUser);
    if (!tenantId && reqUser.role === "superAdmin" && requestedTenantId && mongoose.Types.ObjectId.isValid(requestedTenantId)) {
        tenantId = new mongoose.Types.ObjectId(requestedTenantId);
    }

    const idOrClauses = [{ bookingId: trimmed }];
    if (mongoose.Types.ObjectId.isValid(trimmed)) {
        idOrClauses.push({ _id: new mongoose.Types.ObjectId(trimmed) });
    }

    if (!tenantId && reqUser.role !== "superAdmin") {
        return { errorStatus: 403, errorPayload: { message: "Tenant context is missing." } };
    }

    if (!tenantId && reqUser.role === "superAdmin" && !mongoose.Types.ObjectId.isValid(trimmed)) {
        return { errorStatus: 400, errorPayload: { message: "tenantId is required for superAdmin bookingId lookup." } };
    }

    const query = {
        ...(tenantId ? { tenantId } : {}),
        status: { $nin: ["cancelled", "canceled"] },
        $or: idOrClauses,
    };

    const booking = await newBooking.findOne(query).lean();
    if (!booking) {
        return { errorStatus: 404, errorPayload: { message: "Booking not found." } };
    }

    // Strict franchise/downline isolation matching reportAccess.js, even when no internal report exists yet
    const principal = reqUser.role === "superAdmin" ? { isLabSide: true, id: null } : resolvePrincipal(reqUser);
    if (reqUser.role !== "superAdmin" && !principal.isLabSide) {
        const ownerIdStr = principal.id ? String(principal.id) : "";
        const creatorStr = booking.createdBy ? String(booking.createdBy) : "";
        if (!ownerIdStr || !creatorStr) {
            return { errorStatus: 403, errorPayload: { message: "Access denied for this booking." } };
        }
        if (ownerIdStr !== creatorStr) {
            const allowed = await isInDownline(principal.id, booking.createdBy, booking.tenantId);
            if (!allowed) {
                return { errorStatus: 403, errorPayload: { message: "Access denied for this booking." } };
            }
        }
    }

    return {
        booking,
        tenantId: booking.tenantId,
        isLabSide: Boolean(principal.isLabSide),
    };
}

/**
 * Enforce wallet hold, sign-off (for non-lab portal roles), and patient payment gate (for public flows)
 * identically to /get-pdf, /merge-pdfs, and /get-pdf-user.
 */
export async function enforceExternalReportDownloadGates({
    booking,
    reqUser = null,
    isPublic = false,
    isLabSide = true,
    contentMode = "combined",
    signOffReportDoc = null,
}) {
    const tenantId = booking?.tenantId;
    const bookingId = booking?.bookingId;

    const signOffReport =
        signOffReportDoc ||
        (await loadReportForSignOff(bookingId, tenantId).catch((err) => {
            throw err;
        })) ||
        (booking?._id ? await loadReportForSignOff(String(booking._id), tenantId).catch(() => null) : null);

    // 1. Public QR / WhatsApp links: enforce patient payment gate first (same as /get-pdf-user)
    if (isPublic) {
        const access = await checkReportAccess({
            tenantId,
            bookingId,
            report: signOffReport,
        });
        if (access?.locked) {
            return {
                blockedStatus: 402,
                blockedPayload: buildPaymentDuePayload(access),
            };
        }

        const walletHold = await getPublicWalletHoldPayload({
            reportKey: bookingId,
            booking,
            tenantId,
        });
        if (walletHold) {
            return {
                blockedStatus: 402,
                blockedPayload: walletHold,
            };
        }

        return { blockedStatus: null, blockedPayload: null, signOffReport };
    }

    // 2. Portal non-lab users (franchises / franchise staff): enforce sign-off
    //    - Combined or ours-only: requires an internal signed-off report (same as /get-pdf).
    //    - External-only: requires sign-off when an internal report document exists;
    //      outsourced-only bookings without any internal report row remain downloadable once wallet passes.
    const tenantModelType = String(reqUser?.tenantId?.modelType || "");
    if (!isLabSide) {
        if (contentMode !== "external") {
            if (!signOffReport) {
                return {
                    blockedStatus: 404,
                    blockedPayload: { message: "Report not found." },
                };
            }
            if (!isEffectivelySignedOff(signOffReport, tenantModelType)) {
                return {
                    blockedStatus: 403,
                    blockedPayload: buildNotSignedOffPayload([signOffReport]),
                };
            }
        } else if (signOffReport && !isEffectivelySignedOff(signOffReport, tenantModelType)) {
            return {
                blockedStatus: 403,
                blockedPayload: buildNotSignedOffPayload([signOffReport]),
            };
        }
    }

    // 3. Wallet hold check (portal, fails closed)
    const walletHolds = await findReportWalletHolds(
        [bookingId, booking?._id, signOffReport?._id, signOffReport?.bookingId],
        { tenantId }
    );
    if (walletHolds.length > 0) {
        return {
            blockedStatus: 402,
            blockedPayload: buildWalletHoldPayload(walletHolds),
        };
    }

    return { blockedStatus: null, blockedPayload: null, signOffReport };
}

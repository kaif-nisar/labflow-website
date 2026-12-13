/* ==========================================================================
   Who may open a report inside the portals
   --------------------------------------------------------------------------
   Lab side (admin + admin staff): every report of the lab.
   A franchise account (or its staff): reports of its own bookings and of the
   bookings of its franchise network (downline) only.
   The public QR / WhatsApp routes keep their own payment gate.
   ========================================================================== */
import mongoose from "mongoose";
import { reports } from "../models/reportData.model.js";
import { newBooking } from "../models/NewBooking.model.js";
import { idOf, isInDownline, resolvePrincipal } from "./franchiseHierarchy.js";

/** null when `user` may open the report / booking `reportKey`, else a message. */
export async function getReportAccessDenial(user, reportKey) {
    const principal = resolvePrincipal(user);
    if (principal.isLabSide) return null;

    const key = String(reportKey || "").trim();
    if (!key) return null; // the controllers answer "id required" themselves

    let booking = await newBooking.findOne({ tenantId: principal.tenantId, bookingId: key }).select("createdBy").lean();
    if (!booking && mongoose.isValidObjectId(key)) {
        const report = await reports.findOne({ _id: key, tenantId: principal.tenantId }).select("bookingId").lean();
        booking = report?.bookingId
            ? await newBooking.findOne({ tenantId: principal.tenantId, bookingId: report.bookingId }).select("createdBy").lean()
            : await newBooking.findOne({ _id: key, tenantId: principal.tenantId }).select("createdBy").lean();
    }
    if (!booking) return "Report not found.";

    const ownerId = idOf(booking.createdBy);
    if (ownerId && ownerId === principal.id) return null;
    if (ownerId && await isInDownline(principal.id, ownerId, principal.tenantId)) return null;
    return "This report belongs to another franchise.";
}

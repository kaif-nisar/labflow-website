/* ==========================================================================
   Radiology: who may do what
   --------------------------------------------------------------------------
   Read (worklist, open a report, PDF, send):  lab side, or a franchise for
       the bookings of its own network (getReportAccessDenial), staff need
       canViewReports.
   Write a draft (text, measurements, images, Form F):  lab side only.
   Sign / amend:  the admin, lab staff with "Manage tests", or a lab staff
       account linked to an active radiologist profile.
   Set-up (studies, templates, phrases, radiologists, settings):  the admin
       or lab staff with "Manage tests".
   ========================================================================== */
import mongoose from "mongoose";
import { resolvePrincipal } from "../franchiseHierarchy.js";
import { Radiologist, RadiologySettings, DEFAULT_RADIOLOGY_SETTINGS } from "../../models/radiology.model.js";

export const tenantOf = (req) => req.user?.tenantId?._id || req.user?.tenantId || null;

export const toObjectId = (value) => {
    const s = String(value?._id || value || "").trim();
    return mongoose.isValidObjectId(s) && /^[a-f0-9]{24}$/i.test(s) ? new mongoose.Types.ObjectId(s) : null;
};

const titleCase = (value) =>
    String(value || "")
        .toLowerCase()
        .replace(/(^|[\s.'-])(\p{L})/gu, (_, sep, ch) => sep + ch.toUpperCase());

export const actorName = (user) => titleCase(user?.fullName || user?.username || "") || "User";

export const isLabSide = (user) => resolvePrincipal(user).isLabSide;

export function requireLabSide(req, res, next) {
    if (!isLabSide(req.user)) {
        return res.status(403).json({ success: false, message: "Radiology reporting is done by the lab. Open the report from All Cases to view or send it." });
    }
    return next();
}

/** Set-up rights: the admin, or lab staff with "Manage tests". */
export const hasSetupRights = (user) => isLabSide(user) && (user?.role !== "staff" || Boolean(user?.permissions?.canManageTest));

export function requireSetupRights(req, res, next) {
    if (!isLabSide(req.user)) {
        return res.status(403).json({ success: false, message: "Only the lab can change radiology set-up." });
    }
    if (req.user?.role === "staff" && !req.user?.permissions?.canManageTest) {
        return res.status(403).json({ success: false, message: "You need the \"Manage tests\" permission to change radiology set-up." });
    }
    return next();
}

/** May this user sign (finalize) or amend radiology reports? */
export async function canSignReports(user, tenantId) {
    if (!user || !isLabSide(user)) return false;
    if (user.role === "admin") return true;
    if (user.role !== "staff") return false;
    if (user.permissions?.canManageTest) return true;
    const linked = await Radiologist.exists({ tenantId, userId: user._id, isActive: true });
    return Boolean(linked);
}

/** Lab settings with defaults for anything not saved yet (never writes). */
export async function loadRadiologySettings(tenantId) {
    const saved = tenantId ? await RadiologySettings.findOne({ tenantId }).lean() : null;
    const merged = { ...DEFAULT_RADIOLOGY_SETTINGS };
    if (saved) {
        for (const [key, value] of Object.entries(saved)) {
            if (value !== undefined && value !== null) merged[key] = value;
        }
    }
    return merged;
}

/** Wraps an async controller: thrown { statusCode, message } errors become JSON answers. */
export const handler = (fn) => async (req, res) => {
    try {
        await fn(req, res);
    } catch (error) {
        const status = Number(error?.statusCode) || (error?.name === "ValidationError" ? 400 : 500);
        if (status >= 500) console.error("[radiology]", req.method, req.path, error?.message || error);
        if (!res.headersSent) {
            res.status(status).json({
                success: false,
                message: status >= 500 ? "Something went wrong. Please try again." : error.message,
                ...(error?.details ? { details: error.details } : {}),
                ...(error?.code && typeof error.code === "string" ? { code: error.code } : {}),
            });
        }
    }
};

export const fail = (statusCode, message, extra = {}) => Object.assign(new Error(message), { statusCode, ...extra });

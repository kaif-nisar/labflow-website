/* ==========================================================================
   Franchise network (admin -> superFranchisee -> franchisee -> subFranchisee)
   --------------------------------------------------------------------------
   One place that answers:
   - who is really acting (staff act for their parent account);
   - which role this account may create, given the lab's layer model;
   - whether a user belongs to this account's network (its downline).

   Every franchise API that takes a user id from the browser must check the
   target with loadManagedUser(): the four portals share one front end, so the
   server is the only place a franchisee can be stopped from touching another
   franchisee's wallet, profile or bookings.
   ========================================================================== */
import mongoose from "mongoose";
import { User } from "../models/user.model.js";
import { ApiError } from "./apiError.js";

export const NETWORK_ROLES = ["superFranchisee", "franchisee", "subFranchisee"];

export const CHILD_ROLE_BY_PARENT = {
    admin: "superFranchisee",
    superFranchisee: "franchisee",
    franchisee: "subFranchisee",
};

export const ROLE_LABELS = {
    admin: "Admin",
    superFranchisee: "Super Franchisee",
    franchisee: "Franchisee",
    subFranchisee: "Sub Franchisee",
    staff: "Staff",
};

// How deep the network may go for each layer model (admin is level 1).
const LAYER_DEPTH = { "1layer": 1, "2layer": 2, "3layer": 3, "4layer": 4 };
const ROLE_LEVEL = { admin: 1, superFranchisee: 2, franchisee: 3, subFranchisee: 4 };

// The network is at most 4 levels; the margin covers legacy rows created by staff.
const MAX_TREE_DEPTH = 8;

// Never send these to a browser, not even for the user's own row.
export const SECRET_USER_FIELDS =
    "-password -refreshToken -refreshTokenHashes -active_sessions -activities -resetPasswordToken -resetPasswordExpires";

export const idOf = (value) => (value && value._id ? String(value._id) : value ? String(value) : "");

export const toObjectId = (value) => {
    const id = idOf(value);
    return mongoose.isValidObjectId(id) ? new mongoose.Types.ObjectId(id) : null;
};

export const getTenantId = (user) => user?.tenantId?._id || user?.tenantId || null;

export const getLayerModel = (user) => String(user?.tenantId?.modelType || "");

/**
 * The account a request acts for: staff act for their parent.
 * isLabSide = admin or admin staff (the lab itself).
 */
export function resolvePrincipal(user) {
    const isStaff = user?.role === "staff";
    const id = isStaff
        ? idOf(user?.parentUser) || idOf(user?.createdBy)
        : idOf(user?._id);
    const role = isStaff
        ? String(user?.parentRole || user?.createdBy?.role || "")
        : String(user?.role || "");
    return {
        id,
        objectId: toObjectId(id),
        role,
        isStaff,
        isLabSide: role === "admin",
        tenantId: getTenantId(user),
        username: isStaff ? String(user?.createdBy?.username || "") : String(user?.username || ""),
    };
}

/** Deepest level allowed by the lab's layer model (0 = unknown model). */
export const getLayerDepth = (modelType) => LAYER_DEPTH[String(modelType || "")] || 0;

/**
 * The only role `parentRole` may create under `modelType`, or null.
 *   2layer: admin -> superFranchisee
 *   3layer: + superFranchisee -> franchisee
 *   4layer: + franchisee -> subFranchisee
 */
export function childRoleFor(parentRole, modelType) {
    const childRole = CHILD_ROLE_BY_PARENT[String(parentRole || "")];
    if (!childRole) return null;
    return ROLE_LEVEL[childRole] <= getLayerDepth(modelType) ? childRole : null;
}

/** True when `ancestorId` is above `targetId` in the createdBy chain (same tenant). */
export async function isInDownline(ancestorId, targetId, tenantId) {
    const ancestorKey = idOf(ancestorId);
    let cursor = toObjectId(targetId);
    const seen = new Set();
    for (let depth = 0; cursor && depth < MAX_TREE_DEPTH; depth += 1) {
        const key = String(cursor);
        if (seen.has(key)) return false; // a loop in bad data must never grant access
        seen.add(key);
        const row = await User.findOne({ _id: cursor, tenantId }).select("createdBy").lean();
        if (!row?.createdBy) return false;
        if (idOf(row.createdBy) === ancestorKey) return true;
        cursor = toObjectId(row.createdBy);
    }
    return false;
}

/**
 * Ids of every network user below `rootId` (children, grandchildren, ...).
 * Staff accounts are not part of the network.
 */
export async function getDownlineIds(rootId, tenantId, { includeRoot = false } = {}) {
    const root = toObjectId(rootId);
    if (!root) return [];
    const seen = new Set([String(root)]);
    const result = [];
    let frontier = [root];
    for (let depth = 0; frontier.length && depth < MAX_TREE_DEPTH; depth += 1) {
        const children = await User.find({
            tenantId,
            createdBy: { $in: frontier },
            role: { $in: NETWORK_ROLES },
        })
            .select("_id")
            .lean();
        frontier = [];
        for (const child of children) {
            const key = String(child._id);
            if (seen.has(key)) continue;
            seen.add(key);
            result.push(child._id);
            frontier.push(child._id);
        }
    }
    return includeRoot ? [root, ...result] : result;
}

/**
 * Loads `targetId` when the principal may manage it, else throws ApiError.
 * - lab side may manage every network user of its tenant;
 * - a franchise account may manage only its own downline;
 * - allowSelf lets the principal's own row through (wallet, history, profile).
 */
export async function loadManagedUser(principal, targetId, { allowSelf = false, projection = SECRET_USER_FIELDS } = {}) {
    const target = toObjectId(targetId);
    if (!target) throw new ApiError(400, "A valid user id is required.");

    // The role decides access: an inclusion projection must still load it.
    const fields = String(projection || "").trim();
    const isInclusion = fields && !fields.split(/\s+/).every((field) => field.startsWith("-"));
    const select = isInclusion ? `${fields} role` : fields;
    const row = await User.findOne({ _id: target, tenantId: principal.tenantId }).select(select).lean();
    if (!row) throw new ApiError(404, "User not found in your lab.");

    if (idOf(row._id) === principal.id) {
        if (allowSelf) return row;
        throw new ApiError(400, "You cannot do this on your own account.");
    }
    if (!NETWORK_ROLES.includes(row.role)) {
        throw new ApiError(403, "Only franchise accounts can be managed here.");
    }
    if (principal.isLabSide) return row;
    if (await isInDownline(principal.id, row._id, principal.tenantId)) return row;
    throw new ApiError(403, "This account is not in your franchise network.");
}

/** First inactive account above `user` (its creators), or null when all are active. */
export async function findInactiveAncestor(user) {
    const tenantId = getTenantId(user);
    let cursor = toObjectId(user?.createdBy);
    const seen = new Set([idOf(user?._id)]);
    for (let depth = 0; cursor && depth < MAX_TREE_DEPTH; depth += 1) {
        const key = String(cursor);
        if (seen.has(key)) return null;
        seen.add(key);
        const row = await User.findOne({ _id: cursor, tenantId })
            .select("role isActive createdBy fullName username")
            .lean();
        if (!row) return null;
        // The lab admin is governed by the tenant subscription checks, not by this walk.
        if (row.role === "admin") return null;
        if (row.isActive === false) return row;
        cursor = toObjectId(row.createdBy);
    }
    return null;
}

/** Positive money amount with at most 2 decimals, or null. */
export function parseMoneyAmount(value) {
    if (value === null || value === undefined || value === "") return null;
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0) return null;
    return Math.round(amount * 100) / 100;
}

export const escapeRegex = (value) => String(value ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Sends an ApiError (or any error) as JSON in the shape the portals read. */
export function sendApiError(res, error, fallbackMessage = "Something went wrong. Please try again.") {
    const statusCode = Number(error?.statusCode) || 500;
    if (statusCode >= 500) console.error(fallbackMessage, error);
    return res.status(statusCode).json({
        success: false,
        statusCode,
        message: statusCode >= 500 ? fallbackMessage : error.message,
    });
}

/* ---------------- deactivation (used on every request) ---------------- */

const STAFF_OR_NETWORK = new Set([...NETWORK_ROLES, "staff"]);
const ANCESTOR_CACHE_MS = 60 * 1000;
const ancestorCache = new Map();

/** Forget cached answers, e.g. right after an account was (de)activated. */
export function clearNetworkStatusCache() {
    ancestorCache.clear();
}

/**
 * Why this signed-in account must not work right now, or null.
 * A franchise account (or any staff) is blocked when it is deactivated itself,
 * or when an account above it in the network is deactivated.
 * The ancestor walk is cached for a minute per account.
 */
export async function getNetworkAccessBlock(user) {
    if (!user || !STAFF_OR_NETWORK.has(String(user.role || ""))) return null;
    if (user.isActive === false) {
        return "Your account has been deactivated. Please contact your parent account.";
    }

    const key = idOf(user._id);
    const cached = ancestorCache.get(key);
    let inactiveAncestor;
    if (cached && cached.expiresAt > Date.now()) {
        inactiveAncestor = cached.value;
    } else {
        inactiveAncestor = await findInactiveAncestor(user);
        if (ancestorCache.size > 5000) ancestorCache.clear();
        ancestorCache.set(key, { value: inactiveAncestor, expiresAt: Date.now() + ANCESTOR_CACHE_MS });
    }
    if (!inactiveAncestor) return null;
    return `Your network account (${inactiveAncestor.fullName || inactiveAncestor.username}) is deactivated. Please contact your ${ROLE_LABELS[inactiveAncestor.role] || "parent account"}.`;
}

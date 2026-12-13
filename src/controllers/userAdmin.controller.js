/* ==========================================================================
   Super Admin -> User management (all users of every lab)
   --------------------------------------------------------------------------
   - list / search / filter every user, with their lab (tenant) and model
   - edit any field of a user (validated by the User schema, only the fields
     that changed are written) and the fields of the user's lab
   - set a new password, sign a user out of every device, wallet adjustments
   - delete (Super Admin account + password, never a user that still has
     users under it) with a full snapshot so it can be restored
   Every change is written to the audit trail (useradminaudits) with the old
   and the new value (never passwords).
   ========================================================================== */
import mongoose from "mongoose";
import bcrypt from "bcryptjs";
import { asyncHandler } from "../utils/asyncHandler.js";
import { User } from "../models/user.model.js";
import { Tenant } from "../models/tenant.model.js";
import { SuperAdmin } from "../models/superAdmin.model.js";
import { UserAdminAudit } from "../models/userAdminAudit.model.js";
import { MACHINE_CONNECTOR_TRIAL_DAYS, PREMIUM_PRICE_INR, machineConnectorAccess } from "../utils/premiumAccess.js";

const { ObjectId } = mongoose.Types;
const HEX = /^[0-9a-f]{24}$/i;
const DAY_MS = 24 * 60 * 60 * 1000;
const EDIT_AUDIT_DAYS = 400;
const DELETE_AUDIT_DAYS = 180;
const ONLINE_WINDOW_MS = 15 * 60 * 1000;
const PATH_RX = /^[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*$/;

// Never editable through "edit": secrets, sessions, logs and money trails.
// (password / sessions / wallet have their own actions)
const PROTECTED_USER_ROOTS = new Set([
    "_id",
    "__v",
    "password",
    "refreshToken",
    "refreshTokenHashes",
    "active_sessions",
    "activities",
    "bookingLedger",
    "commissionLedger",
    "withdrawalRequests",
    "upiScreenshots",
    "resetPasswordToken",
    "resetPasswordExpires",
    "createdAt",
    "updatedAt",
]);
const TENANT_EDITABLE_ROOTS = new Set([
    "name",
    "code",
    "modelType",
    "status",
    "subscriptionPlan",
    "planCatalog",
    "deviceRestriction",
    "branding",
]);
// Fields the detail view loads; heavy arrays come back separately (trimmed).
const DETAIL_EXCLUDE = {
    password: 0,
    refreshToken: 0,
    refreshTokenHashes: 0,
    activities: 0,
    bookingLedger: 0,
    commissionLedger: 0,
    active_sessions: 0,
    withdrawalRequests: 0,
    upiScreenshots: 0,
    resetPasswordToken: 0,
    resetPasswordExpires: 0,
};
const LIST_FIELDS = {
    username: 1,
    email: 1,
    fullName: 1,
    role: 1,
    parentRole: 1,
    phoneNo: 1,
    city: 1,
    district: 1,
    state: 1,
    isActive: 1,
    tenantId: 1,
    parentUser: 1,
    createdBy: 1,
    profileimage: 1,
    bookingWallet: 1,
    commissionWallet: 1,
    lastLogin: 1,
    createdAt: 1,
    updatedAt: 1,
    is_device_restriction_enabled: 1,
    max_allowed_devices: 1,
    "subscription.plan": 1,
    "subscription.planLayer": 1,
    "subscription.endDate": 1,
    "subscription.isActive": 1,
    "subscription.gracePeriod.graceUntil": 1,
    "referral.referralCode": 1,
};
const SORTS = {
    newest: { createdAt: -1, _id: -1 },
    oldest: { createdAt: 1, _id: 1 },
    name: { fullName: 1, _id: 1 },
    lastLogin: { lastLogin: -1, _id: -1 },
    lastSeen: { lastSeen: -1, _id: -1 },
    expiry: { end: 1, _id: 1 },
    wallet: { bookingWallet: -1, _id: -1 },
    role: { role: 1, fullName: 1, _id: 1 },
};

/* ---------------------------------------------------------------- helpers */

class HttpError extends Error {
    constructor(status, message, extra = {}) {
        super(message);
        this.status = status;
        this.extra = extra;
    }
}

const send = (res, status, body) => res.status(status).json(body);

const handle = (fn) => asyncHandler(async (req, res) => {
    try {
        await fn(req, res);
    } catch (error) {
        if (error instanceof HttpError) return send(res, error.status, { success: false, message: error.message, ...error.extra });
        if (error?.code === 11000) {
            const field = Object.keys(error.keyPattern || error.keyValue || {})[0] || "value";
            return send(res, 409, { success: false, message: `This ${field} is already used by another account.` });
        }
        if (error?.name === "ValidationError") {
            const first = Object.values(error.errors || {})[0];
            return send(res, 400, { success: false, message: first?.message || error.message });
        }
        if (error?.name === "CastError") return send(res, 400, { success: false, message: `Invalid value for ${error.path}` });
        console.error("[User management] request failed:", error);
        return send(res, 500, { success: false, message: error?.message || "Something went wrong" });
    }
});

const ok = (res, data, message = "OK") => send(res, 200, { success: true, message, data });

const isOwner = (req) => req.user?.role === "superAdmin";

/** Super Admin account only (super-admin staff are refused). */
function requireOwner(req, what) {
    if (!isOwner(req)) throw new HttpError(403, `Only the Super Admin account can ${what}.`);
}

const actorOf = (req) => ({
    id: req.user?._id || null,
    name: req.user?.fullName || req.user?.username || "Super Admin",
    role: req.user?.role || "",
});

const toId = (value, label = "id") => {
    const text = String(value ?? "").trim();
    if (!HEX.test(text)) throw new HttpError(400, `Invalid ${label}`);
    return new ObjectId(text);
};

const escapeRegex = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const getPath = (obj, path) => String(path).split(".").reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);

/** JSON-safe copy for the audit trail (ObjectIds/Dates as strings, long values cut). */
function auditValue(value) {
    if (value === undefined) return null;
    let out;
    try {
        out = JSON.parse(JSON.stringify(value));
    } catch {
        out = String(value);
    }
    const text = typeof out === "string" ? out : JSON.stringify(out);
    if (text && text.length > 4000) return `${text.slice(0, 4000)}… (${text.length} characters)`;
    return out;
}

const sameValue = (a, b) => JSON.stringify(auditValue(a)) === JSON.stringify(auditValue(b));

// xss-clean may escape the body; a password containing < > & can arrive escaped.
const unescapeXss = (value) => String(value ?? "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, "/")
    .replace(/&amp;/g, "&");

async function assertOwnPassword(req) {
    const password = req.body?.confirmPassword;
    if (!password || typeof password !== "string") throw new HttpError(400, "Enter your Super Admin password to confirm.");
    const admin = await SuperAdmin.findById(req.user._id).select("+password");
    if (!admin) throw new HttpError(401, "Super Admin account not found.");
    for (const candidate of new Set([password, unescapeXss(password)])) {
        if (await admin.isPasswordCorrect(candidate)) return;
    }
    throw new HttpError(401, "Your password is incorrect - nothing was changed.");
}

async function writeAudit(req, action, user, extra = {}) {
    const days = action === "delete" ? DELETE_AUDIT_DAYS : EDIT_AUDIT_DAYS;
    return UserAdminAudit.create({
        action,
        userId: user?._id || null,
        username: user?.username || "",
        fullName: user?.fullName || "",
        role: user?.role || "",
        tenantId: user?.tenantId?._id || user?.tenantId || null,
        tenantName: extra.tenantName || "",
        actor: actorOf(req),
        expireAt: new Date(Date.now() + days * DAY_MS),
        ...extra,
    });
}

const effectiveEndExpr = { $ifNull: ["$subscription.gracePeriod.graceUntil", "$subscription.endDate"] };
const lastSeenExpr = { $max: { $ifNull: ["$active_sessions.last_activity_at", []] } };

const enumValues = (model, path) => model.schema.path(path)?.enumValues || [];

/* ------------------------------------------------------------- list query */

async function tenantIdsMatching(rx) {
    return Tenant.find({ $or: [{ name: rx }, { code: rx }] }).distinct("_id");
}

/** Filters shared by the list and the CSV export. */
async function buildFilters(query) {
    const and = [];
    const role = String(query.role || "").trim();
    if (role) {
        if (!enumValues(User, "role").includes(role)) throw new HttpError(400, "Unknown role");
        and.push({ role });
    }
    if (query.tenantId) and.push({ tenantId: toId(query.tenantId, "lab") });
    const model = String(query.model || "").trim();
    if (model) {
        const ids = await Tenant.find({ modelType: model }).distinct("_id");
        and.push({ tenantId: { $in: ids } });
    }
    const plan = String(query.plan || "").trim();
    if (plan) and.push({ "subscription.plan": plan });
    const layer = String(query.layer || "").trim();
    if (layer) and.push({ "subscription.planLayer": layer });
    if (query.parentId) {
        const parent = toId(query.parentId, "parent");
        and.push({ $or: [{ parentUser: parent }, { createdBy: parent }] });
    }
    const from = query.from ? new Date(query.from) : null;
    const to = query.to ? new Date(query.to) : null;
    if (from && Number.isFinite(from.getTime())) and.push({ createdAt: { $gte: from } });
    if (to && Number.isFinite(to.getTime())) and.push({ createdAt: { $lte: new Date(to.getTime() + DAY_MS - 1) } });

    const search = String(query.search || "").trim().slice(0, 120);
    if (search) {
        const tokens = search.split(/\s+/).filter(Boolean).slice(0, 6);
        for (const token of tokens) {
            const rx = new RegExp(escapeRegex(token), "i");
            const or = [
                { username: rx },
                { email: rx },
                { fullName: rx },
                { city: rx },
                { district: rx },
                { state: rx },
                { address: rx },
                { pinCode: rx },
                { "referral.referralCode": rx },
            ];
            if (HEX.test(token)) {
                const id = new ObjectId(token);
                or.push({ _id: id }, { tenantId: id }, { parentUser: id }, { createdBy: id });
            }
            const digits = token.replace(/[\s+()-]/g, "");
            if (/^\d{3,15}$/.test(digits)) {
                or.push({ $expr: { $regexMatch: { input: { $toString: { $ifNull: ["$phoneNo", ""] } }, regex: digits } } });
            }
            const tenantIds = await tenantIdsMatching(rx);
            if (tenantIds.length) or.push({ tenantId: { $in: tenantIds } });
            and.push({ $or: or });
        }
    }

    // computed after the projection (needs end / lastSeen)
    const post = [];
    const now = new Date();
    const status = String(query.status || "").trim();
    if (status === "active") post.push({ isActive: { $ne: false } });
    else if (status === "inactive") post.push({ isActive: false });
    else if (status === "expired") post.push({ role: { $ne: "staff" }, end: { $lt: now } });
    else if (status === "expiring") post.push({ role: { $ne: "staff" }, end: { $gte: now, $lte: new Date(now.getTime() + 7 * DAY_MS) } });
    else if (status === "online") post.push({ lastSeen: { $gte: new Date(now.getTime() - ONLINE_WINDOW_MS) } });
    else if (status === "never") post.push({ lastLogin: null });
    else if (status) throw new HttpError(400, "Unknown status filter");

    return {
        match: and.length ? { $and: and } : {},
        post: post.length ? { $and: post } : null,
        sort: SORTS[String(query.sort || "newest")] || SORTS.newest,
    };
}

function listPipeline({ match, post, sort }) {
    const pipeline = [
        { $match: match },
        { $project: { ...LIST_FIELDS, end: effectiveEndExpr, lastSeen: lastSeenExpr, sessions: { $size: { $ifNull: ["$active_sessions", []] } } } },
    ];
    if (post) pipeline.push({ $match: post });
    pipeline.push({ $sort: sort });
    return pipeline;
}

/** Compact Premium state of a lab for the list. */
function premiumBadge(tenant) {
    const a = machineConnectorAccess(tenant);
    return { state: a.state, endsAt: a.state === "premium" ? a.premium.endsAt : a.state === "trial" ? a.trial.endsAt : null, requested: Boolean(a.upgradeRequestedAt) && a.state !== "premium" };
}

/** Lab + parent details for a page of rows. */
async function enrichRows(rows) {
    const tenantIds = [...new Set(rows.map((r) => String(r.tenantId || "")).filter((id) => HEX.test(id)))].map((id) => new ObjectId(id));
    const parentIds = [...new Set(rows.map((r) => String(r.parentUser || r.createdBy || "")).filter((id) => HEX.test(id)))].map((id) => new ObjectId(id));
    const [tenants, parents] = await Promise.all([
        tenantIds.length
            ? Tenant.find({ _id: { $in: tenantIds } })
                .select("name code modelType status adminDetails.userId subscriptionPlan.endDate subscriptionPlan.isActive subscriptionPlan.gracePeriod.graceUntil subscriptionPlan.planType premium featureTrials.machineConnector")
                .lean()
            : [],
        parentIds.length ? User.find({ _id: { $in: parentIds } }).select("fullName username role").lean() : [],
    ]);
    const tenantMap = new Map(tenants.map((t) => [String(t._id), t]));
    const parentMap = new Map(parents.map((p) => [String(p._id), p]));
    return rows.map((row) => {
        const tenant = tenantMap.get(String(row.tenantId || "")) || null;
        const parent = parentMap.get(String(row.parentUser || row.createdBy || "")) || null;
        return {
            ...row,
            tenant: tenant
                ? {
                    _id: tenant._id,
                    name: tenant.name,
                    code: tenant.code,
                    modelType: tenant.modelType,
                    status: tenant.status,
                    planType: tenant.subscriptionPlan?.planType || "",
                    end: tenant.subscriptionPlan?.gracePeriod?.graceUntil || tenant.subscriptionPlan?.endDate || null,
                    active: tenant.subscriptionPlan?.isActive !== false,
                    premium: premiumBadge(tenant),
                }
                : null,
            tenantMissing: Boolean(row.tenantId) && !tenant,
            isTenantAdmin: Boolean(tenant && String(tenant.adminDetails?.userId || "") === String(row._id)),
            parent: parent ? { _id: parent._id, fullName: parent.fullName, username: parent.username, role: parent.role } : null,
        };
    });
}

async function userStats() {
    const now = new Date();
    const soon = new Date(now.getTime() + 7 * DAY_MS);
    const onlineSince = new Date(now.getTime() - ONLINE_WINDOW_MS);
    const [row] = await User.aggregate([
        { $project: { role: 1, isActive: 1, lastLogin: 1, end: effectiveEndExpr, lastSeen: lastSeenExpr } },
        {
            $facet: {
                totals: [
                    {
                        $group: {
                            _id: null,
                            total: { $sum: 1 },
                            inactive: { $sum: { $cond: [{ $eq: ["$isActive", false] }, 1, 0] } },
                            expired: { $sum: { $cond: [{ $and: [{ $ne: ["$role", "staff"] }, { $ne: ["$end", null] }, { $lt: ["$end", now] }] }, 1, 0] } },
                            expiring: { $sum: { $cond: [{ $and: [{ $ne: ["$role", "staff"] }, { $gte: ["$end", now] }, { $lte: ["$end", soon] }] }, 1, 0] } },
                            online: { $sum: { $cond: [{ $gte: [{ $ifNull: ["$lastSeen", new Date(0)] }, onlineSince] }, 1, 0] } },
                            never: { $sum: { $cond: [{ $eq: [{ $ifNull: ["$lastLogin", null] }, null] }, 1, 0] } },
                        },
                    },
                ],
                roles: [{ $group: { _id: "$role", count: { $sum: 1 } } }],
            },
        },
    ]).allowDiskUse(true);
    const totals = row?.totals?.[0] || {};
    return {
        total: totals.total || 0,
        active: (totals.total || 0) - (totals.inactive || 0),
        inactive: totals.inactive || 0,
        expired: totals.expired || 0,
        expiring: totals.expiring || 0,
        online: totals.online || 0,
        never: totals.never || 0,
        roles: Object.fromEntries((row?.roles || []).map((r) => [r._id || "none", r.count])),
        tenants: await Tenant.estimatedDocumentCount(),
    };
}

/* ------------------------------------------------------------------- list */

export const listUsers = handle(async (req, res) => {
    const filters = await buildFilters(req.query);
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 25));
    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const pipeline = listPipeline(filters);
    pipeline.push({ $facet: { rows: [{ $skip: (page - 1) * limit }, { $limit: limit }], total: [{ $count: "n" }] } });
    const [result] = await User.aggregate(pipeline).allowDiskUse(true);
    const rows = await enrichRows(result?.rows || []);
    const data = { rows, total: result?.total?.[0]?.n || 0, page, limit };
    if (req.query.stats === "1") data.stats = await userStats();
    return ok(res, data);
});

export const getMeta = handle(async (req, res) => {
    const tenants = await Tenant.find({})
        .select("name code modelType status adminDetails.userId")
        .sort({ name: 1 })
        .lean();
    return ok(res, {
        tenants: tenants.map((t) => ({ _id: t._id, name: t.name, code: t.code, modelType: t.modelType, status: t.status, adminId: t.adminDetails?.userId || null })),
        roles: enumValues(User, "role"),
        parentRoles: enumValues(User, "parentRole"),
        plans: enumValues(User, "subscription.plan"),
        layers: enumValues(User, "subscription.planLayer"),
        modelTypes: enumValues(Tenant, "modelType"),
        tenantStatuses: ["active", "inactive", "suspended"],
        tenantPlanTypes: enumValues(Tenant, "subscriptionPlan.planType"),
        paymentStatuses: enumValues(Tenant, "subscriptionPlan.paymentStatus"),
        themes: enumValues(User, "themePreference"),
        brandTypes: enumValues(User, "branding.brandType"),
        me: { _id: req.user?._id, name: req.user?.fullName || req.user?.username || "", role: req.user?.role || "", isOwner: isOwner(req) },
    });
});

export const exportUsersCsv = handle(async (req, res) => {
    const filters = await buildFilters(req.query);
    const pipeline = listPipeline(filters);
    pipeline.push({ $limit: 50000 });
    const rows = await enrichRows(await User.aggregate(pipeline).allowDiskUse(true));
    const head = ["User ID", "Name", "Username", "Email", "Phone", "Role", "Lab", "Lab code", "Model", "Active", "Plan", "Layer", "Subscription ends", "Booking wallet", "Commission wallet", "Last login", "Created", "City", "District", "State", "Parent"];
    const cell = (v) => {
        let text = v instanceof Date ? v.toISOString() : String(v ?? "");
        if (/^[=+@]/.test(text) || /^-[^\d.]/.test(text)) text = `'${text}`; // no spreadsheet formulas
        return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, "\"\"")}"` : text;
    };
    const lines = [head.join(",")];
    for (const r of rows) {
        lines.push([
            r._id, r.fullName, r.username, r.email, r.phoneNo, r.role, r.tenant?.name, r.tenant?.code, r.tenant?.modelType,
            r.isActive === false ? "no" : "yes", r.subscription?.plan, r.subscription?.planLayer, r.end ? new Date(r.end) : "",
            r.bookingWallet ?? 0, r.commissionWallet ?? 0, r.lastLogin ? new Date(r.lastLogin) : "", r.createdAt ? new Date(r.createdAt) : "",
            r.city, r.district, r.state, r.parent ? `${r.parent.fullName || ""} (${r.parent.username || ""})` : "",
        ].map(cell).join(","));
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="users-${new Date().toISOString().slice(0, 10)}.csv"`);
    return res.send(`﻿${lines.join("\r\n")}`);
});

/* ----------------------------------------------------------------- detail */

async function tenantAdminInfo(user) {
    if (!user?.tenantId) return { tenant: null, isTenantAdmin: false };
    const tenant = await Tenant.findById(user.tenantId).select("-purchasedTests").lean();
    return { tenant, isTenantAdmin: Boolean(tenant && String(tenant.adminDetails?.userId || "") === String(user._id)) };
}

export const getUser = handle(async (req, res) => {
    const id = toId(req.params.id, "user id");
    const user = await User.findById(id, DETAIL_EXCLUDE).lean();
    if (!user) throw new HttpError(404, "User not found");

    const [extras] = await User.aggregate([
        { $match: { _id: id } },
        {
            $project: {
                activitiesCount: { $size: { $ifNull: ["$activities", []] } },
                activities: { $slice: [{ $reverseArray: { $ifNull: ["$activities", []] } }, 25] },
                bookingLedgerCount: { $size: { $ifNull: ["$bookingLedger", []] } },
                bookingLedger: { $slice: [{ $reverseArray: { $ifNull: ["$bookingLedger", []] } }, 25] },
                commissionLedgerCount: { $size: { $ifNull: ["$commissionLedger", []] } },
                commissionLedger: { $slice: [{ $reverseArray: { $ifNull: ["$commissionLedger", []] } }, 25] },
                withdrawalRequests: { $slice: [{ $reverseArray: { $ifNull: ["$withdrawalRequests", []] } }, 25] },
                upiScreenshots: { $slice: [{ $reverseArray: { $ifNull: ["$upiScreenshots", []] } }, 10] },
                sessions: {
                    $map: {
                        input: { $ifNull: ["$active_sessions", []] },
                        as: "s",
                        in: {
                            device: "$$s.device_fingerprint",
                            ip: "$$s.ip_address",
                            userAgent: "$$s.user_agent",
                            location: "$$s.location.label",
                            city: "$$s.location.city",
                            lastActivity: "$$s.last_activity_at",
                            expiresAt: "$$s.expires_at",
                        },
                    },
                },
            },
        },
    ]);

    const { tenant, isTenantAdmin } = await tenantAdminInfo(user);
    const parentIds = [user.parentUser, user.createdBy].filter(Boolean);
    const [related, childrenCount, children, tenantUsers, bookings, tenantBookings, audit] = await Promise.all([
        parentIds.length ? User.find({ _id: { $in: parentIds } }).select("fullName username role").lean() : [],
        User.countDocuments({ _id: { $ne: id }, $or: [{ parentUser: id }, { createdBy: id }] }),
        User.find({ _id: { $ne: id }, $or: [{ parentUser: id }, { createdBy: id }] }).select("fullName username role isActive").sort({ createdAt: -1 }).limit(20).lean(),
        user.tenantId ? User.countDocuments({ tenantId: user.tenantId }) : 0,
        user.tenantId ? mongoose.connection.db.collection("testbookings").countDocuments({ tenantId: user.tenantId, createdBy: id }) : 0,
        isTenantAdmin ? mongoose.connection.db.collection("testbookings").countDocuments({ tenantId: user.tenantId }) : null,
        UserAdminAudit.find({ userId: id }).select("-snapshot").sort({ createdAt: -1 }).limit(40).lean(),
    ]);
    const byId = new Map(related.map((u) => [String(u._id), u]));

    return ok(res, {
        user,
        extras: extras || {},
        premium: tenant ? machineConnectorAccess(tenant) : null,
        tenant: tenant ? { ...tenant, purchasedTests: undefined } : null,
        tenantMissing: Boolean(user.tenantId) && !tenant,
        isTenantAdmin,
        parent: byId.get(String(user.parentUser || "")) || null,
        creator: byId.get(String(user.createdBy || "")) || null,
        childrenCount,
        children,
        tenantUsers,
        bookings,
        tenantBookings,
        audit,
    });
});

/* ------------------------------------------------------------------- edit */

function parseChanges(list, label) {
    if (list === undefined || list === null) return [];
    if (!Array.isArray(list)) throw new HttpError(400, `${label} must be a list`);
    if (list.length > 400) throw new HttpError(400, "Too many changes in one save");
    return list.map((item) => {
        const path = String(item?.path || "").trim();
        if (!PATH_RX.test(path) || path.length > 160) throw new HttpError(400, `Invalid field name: ${path || "(empty)"}`);
        return { path, value: item?.value, unset: item?.unset === true };
    });
}

/** Validates the requested changes against a model and returns $set / $unset with casted values. */
async function prepareUpdate(model, current, changes, isAllowedRoot) {
    const schema = model.schema;
    for (const { path } of changes) {
        const root = path.split(".")[0];
        if (!isAllowedRoot(root)) throw new HttpError(400, `"${path}" cannot be changed here`);
        const type = schema.pathType(path);
        if (type !== "real" && type !== "nested") throw new HttpError(400, `Unknown field: ${path}`);
    }
    const seen = new Set();
    for (const { path } of changes) {
        if (seen.has(path)) throw new HttpError(400, `Field changed twice: ${path}`);
        for (const other of seen) {
            if (other.startsWith(`${path}.`) || path.startsWith(`${other}.`)) throw new HttpError(400, `Conflicting changes: ${other} and ${path}`);
        }
        seen.add(path);
    }

    const doc = model.hydrate(current);
    for (const change of changes) doc.set(change.path, change.unset ? undefined : change.value);
    const toValidate = new Set();
    for (const { path } of changes) {
        Object.keys(schema.paths).forEach((p) => {
            if (p === path || p.startsWith(`${path}.`)) toValidate.add(p);
        });
        if (schema.path(path)) toValidate.add(path);
    }
    await doc.validate([...toValidate]);

    const casted = doc.toObject({ depopulate: true, virtuals: false, getters: false });
    const $set = {};
    const $unset = {};
    const diff = [];
    for (const { path, unset } of changes) {
        const before = getPath(current, path);
        const after = unset ? undefined : getPath(casted, path);
        if (sameValue(before, after)) continue;
        if (after === undefined) $unset[path] = "";
        else $set[path] = after;
        diff.push({ path, from: auditValue(before), to: auditValue(after) });
    }
    return { $set, $unset, diff, casted };
}

async function assertUniqueUserFields(id, $set) {
    const checks = [
        ["username", "username"],
        ["email", "email"],
        ["referral.referralCode", "referral code"],
    ];
    for (const [path, label] of checks) {
        if (!Object.prototype.hasOwnProperty.call($set, path)) continue;
        const value = $set[path];
        if (path === "username" && (!value || /\s/.test(value) || value.length > 60)) throw new HttpError(400, "Username must be 1-60 characters without spaces.");
        if (path === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value || ""))) throw new HttpError(400, "Enter a valid email address.");
        if (value === undefined || value === null || value === "") continue;
        const taken = await User.findOne({ _id: { $ne: id }, [path]: value }).select("username fullName").lean();
        if (taken) throw new HttpError(409, `This ${label} is already used by ${taken.fullName || taken.username}.`);
    }
}

// user subscription -> lab subscription (for the lab's own admin)
const LAB_SYNC = [
    ["subscription.endDate", "subscriptionPlan.endDate"],
    ["subscription.startDate", "subscriptionPlan.startDate"],
    ["subscription.isActive", "subscriptionPlan.isActive"],
    ["subscription.durationDays", "subscriptionPlan.durationDays"],
    ["subscription.amount", "subscriptionPlan.price"],
    ["subscription.gracePeriod.days", "subscriptionPlan.gracePeriod.days"],
    ["subscription.gracePeriod.months", "subscriptionPlan.gracePeriod.months"],
    ["subscription.gracePeriod.hours", "subscriptionPlan.gracePeriod.hours"],
    ["subscription.gracePeriod.isEnabled", "subscriptionPlan.gracePeriod.isEnabled"],
    ["subscription.gracePeriod.graceUntil", "subscriptionPlan.gracePeriod.graceUntil"],
    ["subscription.gracePeriod.note", "subscriptionPlan.gracePeriod.note"],
];

export const updateUser = handle(async (req, res) => {
    const id = toId(req.params.id, "user id");
    const userChanges = parseChanges(req.body?.changes, "changes");
    const tenantChangesIn = parseChanges(req.body?.tenantChanges, "tenantChanges");
    if (!userChanges.length && !tenantChangesIn.length) throw new HttpError(400, "Nothing to save");

    const current = await User.findById(id, DETAIL_EXCLUDE).lean();
    if (!current) throw new HttpError(404, "User not found");

    const userUpdate = userChanges.length
        ? await prepareUpdate(User, current, userChanges, (root) => !PROTECTED_USER_ROOTS.has(root))
        : { $set: {}, $unset: {}, diff: [] };
    await assertUniqueUserFields(id, userUpdate.$set);

    // the lab of the user AFTER the change
    const tenantId = userUpdate.$set.tenantId || current.tenantId;
    if (userUpdate.$set.tenantId) {
        const exists = await Tenant.exists({ _id: userUpdate.$set.tenantId });
        if (!exists) throw new HttpError(400, "That lab does not exist.");
    }
    for (const key of ["parentUser", "createdBy"]) {
        const value = userUpdate.$set[key];
        if (!value) continue;
        if (String(value) === String(id)) throw new HttpError(400, "A user cannot be their own parent.");
        if (!(await User.exists({ _id: value }))) throw new HttpError(400, `The selected ${key === "parentUser" ? "parent" : "creator"} does not exist.`);
    }
    const roleAfter = Object.prototype.hasOwnProperty.call(userUpdate.$set, "role") ? userUpdate.$set.role : current.role;
    const parentAfter = Object.prototype.hasOwnProperty.call(userUpdate.$unset, "parentUser")
        ? null
        : userUpdate.$set.parentUser || current.parentUser;
    const roleOrParentChanged = Object.prototype.hasOwnProperty.call(userUpdate.$set, "role") || Object.prototype.hasOwnProperty.call(userUpdate.$unset, "parentUser");
    if (roleOrParentChanged && roleAfter && roleAfter !== "admin" && !parentAfter) {
        throw new HttpError(400, "Choose who this user works under (parent) - every role except admin needs one.");
    }

    const tenant = tenantId ? await Tenant.findById(tenantId).select("-purchasedTests").lean() : null;
    const isTenantAdmin = Boolean(tenant && String(tenant.adminDetails?.userId || "") === String(id));
    const tenantChanges = [...tenantChangesIn];
    const touched = new Set(tenantChanges.map((c) => c.path));
    if (tenant && isTenantAdmin) {
        if (userUpdate.$set.username && !touched.has("adminDetails.username")) tenantChanges.push({ path: "adminDetails.username", value: userUpdate.$set.username, auto: true });
        if (userUpdate.$set.email && !touched.has("adminDetails.email")) tenantChanges.push({ path: "adminDetails.email", value: userUpdate.$set.email, auto: true });
        if (req.body?.syncLab === true) {
            for (const [userPath, labPath] of LAB_SYNC) {
                if (touched.has(labPath)) continue;
                if (Object.prototype.hasOwnProperty.call(userUpdate.$set, userPath)) tenantChanges.push({ path: labPath, value: userUpdate.$set[userPath], auto: true });
            }
            if (Object.prototype.hasOwnProperty.call(userUpdate.$set, "subscription.plan") && !touched.has("subscriptionPlan.planType")
                && enumValues(Tenant, "subscriptionPlan.planType").includes(userUpdate.$set["subscription.plan"])) {
                tenantChanges.push({ path: "subscriptionPlan.planType", value: userUpdate.$set["subscription.plan"], auto: true });
            }
        }
    }

    let tenantUpdate = { $set: {}, $unset: {}, diff: [] };
    if (tenantChanges.length) {
        if (!tenant) throw new HttpError(400, "This user has no lab to change.");
        const allowed = (root) => TENANT_EDITABLE_ROOTS.has(root) || root === "adminDetails";
        for (const change of tenantChanges) {
            if (change.path.startsWith("adminDetails") && !change.auto) throw new HttpError(400, "Lab admin details follow the admin's username and email.");
        }
        tenantUpdate = await prepareUpdate(Tenant, tenant, tenantChanges, allowed);
        if (tenantUpdate.$set.code) {
            const taken = await Tenant.findOne({ _id: { $ne: tenant._id }, code: tenantUpdate.$set.code }).select("name").lean();
            if (taken) throw new HttpError(409, `Lab code is already used by ${taken.name}.`);
        }
    }

    if (!userUpdate.diff.length && !tenantUpdate.diff.length) return ok(res, { changed: 0 }, "No changes - the values are the same.");

    const now = new Date();
    if (userUpdate.diff.length) {
        const update = { $set: { ...userUpdate.$set, updatedAt: now } };
        if (Object.keys(userUpdate.$unset).length) update.$unset = userUpdate.$unset;
        await User.collection.updateOne({ _id: id }, update);
        if (Object.prototype.hasOwnProperty.call(userUpdate.$set, "max_allowed_devices") || userUpdate.$set.is_device_restriction_enabled === true) {
            const fresh = await User.findById(id).select("max_allowed_devices is_device_restriction_enabled active_sessions").lean();
            const sessions = Array.isArray(fresh?.active_sessions) ? fresh.active_sessions : [];
            const limit = Math.min(4, Math.max(1, Number(fresh?.max_allowed_devices) || 1));
            if (fresh?.is_device_restriction_enabled !== false && sessions.length > limit) {
                const keep = [...sessions].sort((a, b) => new Date(b.last_activity_at || 0) - new Date(a.last_activity_at || 0)).slice(0, limit);
                await User.collection.updateOne({ _id: id }, { $set: { active_sessions: keep } });
            }
        }
    }
    if (tenantUpdate.diff.length) {
        const update = { $set: { ...tenantUpdate.$set, updatedAt: now } };
        if (Object.keys(tenantUpdate.$unset).length) update.$unset = tenantUpdate.$unset;
        await Tenant.collection.updateOne({ _id: tenant._id }, update);
    }

    const after = {
        ...current,
        username: userUpdate.$set.username || current.username,
        fullName: userUpdate.$set.fullName || current.fullName,
        role: roleAfter,
        tenantId,
    };
    await writeAudit(req, "update", after, {
        changes: userUpdate.diff,
        tenantChanges: tenantUpdate.diff,
        tenantName: tenant?.name || "",
        note: String(req.body?.note || "").slice(0, 500),
    });
    return ok(res, { changed: userUpdate.diff.length + tenantUpdate.diff.length, changes: userUpdate.diff, tenantChanges: tenantUpdate.diff }, "Saved");
});

/* ---------------------------------------------------------------- premium */

const addMonths = (date, months) => {
    const d = new Date(date);
    const day = d.getDate();
    d.setMonth(d.getMonth() + months);
    if (d.getDate() < day) d.setDate(0); // 31 Jan + 1 month -> 28/29 Feb
    return d;
};
const fmtDay = (value) => (value ? new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" }) : "");

/**
 * LabFlow Premium of the user's lab: activate / extend, back to Basic, give or
 * end the free trial. Takes effect on the lab's very next request.
 */
export const setPremium = handle(async (req, res) => {
    if (!isOwner(req) && !req.user?.permissions?.canManagePayments) throw new HttpError(403, "You need the payments permission to change a lab's plan.");
    const id = toId(req.params.id, "user id");
    const user = await User.findById(id).select("username fullName role tenantId").lean();
    if (!user) throw new HttpError(404, "User not found");
    if (!user.tenantId) throw new HttpError(400, "This user has no lab. Premium is set for a lab.");
    const tenant = await Tenant.findById(user.tenantId).select("name premium featureTrials").lean();
    if (!tenant) throw new HttpError(400, "This user's lab no longer exists.");

    const action = String(req.body?.action || "");
    const now = new Date();
    const actor = actorOf(req).name;
    const current = machineConnectorAccess(tenant, now.getTime());
    const $set = {};
    let summary = "";

    if (action === "activate") {
        const rawPrice = req.body?.pricePerMonth;
        const price = rawPrice === undefined || rawPrice === null || rawPrice === ""
            ? (Number(tenant.premium?.pricePerMonth) > 0 ? Number(tenant.premium.pricePerMonth) : PREMIUM_PRICE_INR)
            : Number(rawPrice);
        if (!Number.isFinite(price) || price < 0 || price > 1000000) throw new HttpError(400, "Enter a valid price per month.");
        let endsAt = null;
        if (req.body?.noEnd === true) {
            endsAt = null;
        } else if (req.body?.until) {
            endsAt = new Date(req.body.until);
            if (!Number.isFinite(endsAt.getTime())) throw new HttpError(400, "Enter a valid end date.");
            if (endsAt <= now) throw new HttpError(400, "The end date must be in the future.");
        } else {
            const months = Number(req.body?.months);
            if (!Number.isInteger(months) || months < 1 || months > 60) throw new HttpError(400, "Choose how long Premium should run.");
            // Renewing early adds to the remaining time.
            const base = current.premium.active && current.premium.endsAt && new Date(current.premium.endsAt) > now ? new Date(current.premium.endsAt) : now;
            endsAt = addMonths(base, months);
        }
        Object.assign($set, {
            "premium.plan": "premium",
            "premium.startedAt": tenant.premium?.startedAt || now,
            "premium.endsAt": endsAt,
            "premium.endedAt": null,
            "premium.pricePerMonth": Math.round(price),
            "premium.request": { requestedAt: null, byUserId: null, byName: "", phone: "", message: "" },
        });
        summary = `Premium activated${endsAt ? ` until ${fmtDay(endsAt)}` : " (no end date)"} at ₹${Math.round(price)}/month.`;
    } else if (action === "basic") {
        if (tenant.premium?.plan !== "premium") throw new HttpError(400, "This lab is already on the Basic plan.");
        Object.assign($set, { "premium.plan": "basic", "premium.endedAt": now, "premium.startedAt": tenant.premium?.startedAt || now });
        summary = "Switched back to the Basic plan. Machine Connector is locked for this lab.";
    } else if (action === "trial") {
        const days = Number(req.body?.days);
        if (!Number.isInteger(days) || days < 1 || days > 90) throw new HttpError(400, "Trial days must be a whole number from 1 to 90.");
        const ends = new Date(now.getTime() + days * DAY_MS);
        Object.assign($set, {
            "featureTrials.machineConnector.startedAt": tenant.featureTrials?.machineConnector?.startedAt || now,
            "featureTrials.machineConnector.endsAt": ends,
            "featureTrials.machineConnector.startedBy": tenant.featureTrials?.machineConnector?.startedBy || actor,
        });
        summary = `Free trial of Machine Connector set to end on ${fmtDay(ends)} (${days} day${days === 1 ? "" : "s"} from today).`;
    } else if (action === "end-trial") {
        if (!current.trial.active) throw new HttpError(400, "No free trial is running for this lab.");
        $set["featureTrials.machineConnector.endsAt"] = now;
        summary = "Free trial ended by Super Admin.";
    } else {
        throw new HttpError(400, "Unknown action");
    }

    const note = String(req.body?.note ?? "").trim().slice(0, 500);
    if (note) $set["premium.note"] = note;
    const diff = Object.entries($set)
        .map(([path, to]) => ({ path, from: auditValue(getPath(tenant, path)), to: auditValue(to) }))
        .filter((c) => !sameValue(c.from, c.to));
    $set["premium.updatedAt"] = now;
    $set["premium.updatedBy"] = actor;

    await Tenant.updateOne({ _id: tenant._id }, { $set }, { runValidators: true });
    await writeAudit(req, "premium", user, { tenantChanges: diff, tenantName: tenant.name || "", note: note ? `${summary} ${note}` : summary });

    const fresh = await Tenant.findById(tenant._id).select("name premium featureTrials").lean();
    return ok(res, { premium: machineConnectorAccess(fresh), trialDays: MACHINE_CONNECTOR_TRIAL_DAYS }, `${tenant.name || "Lab"}: ${summary}`);
});

/* ------------------------------------------------------ password / devices */

const signOutUpdate = () => ({ $set: { active_sessions: [], refreshTokenHashes: [] }, $unset: { refreshToken: "" } });

export const setPassword = handle(async (req, res) => {
    const id = toId(req.params.id, "user id");
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (password.length < 6) throw new HttpError(400, "The new password must have at least 6 characters.");
    if (password.length > 128) throw new HttpError(400, "The new password is too long.");
    if (password !== password.trim()) throw new HttpError(400, "The password cannot start or end with a space.");
    const user = await User.findById(id).select("username fullName role tenantId").lean();
    if (!user) throw new HttpError(404, "User not found");
    const signOut = req.body?.signOut !== false;
    const hash = await bcrypt.hash(password, 10);
    const update = signOut ? signOutUpdate() : { $set: {} };
    update.$set.password = hash;
    update.$set.updatedAt = new Date();
    await User.collection.updateOne({ _id: id }, update);
    await writeAudit(req, "password", user, { note: signOut ? "Password changed, signed out of every device" : "Password changed" });
    return ok(res, { signedOut: signOut }, "Password changed");
});

export const signOutEverywhere = handle(async (req, res) => {
    const id = toId(req.params.id, "user id");
    const user = await User.findById(id).select("username fullName role tenantId active_sessions").lean();
    if (!user) throw new HttpError(404, "User not found");
    await User.collection.updateOne({ _id: id }, signOutUpdate());
    await writeAudit(req, "signOut", user, { note: `Signed out of ${(user.active_sessions || []).length} device(s)` });
    return ok(res, { devices: (user.active_sessions || []).length }, "Signed out of every device");
});

/* -------------------------------------------------------------- activate */

export const bulkAction = handle(async (req, res) => {
    const action = String(req.body?.action || "");
    if (!["activate", "deactivate", "signOut"].includes(action)) throw new HttpError(400, "Unknown action");
    const ids = [...new Set((Array.isArray(req.body?.ids) ? req.body.ids : []).map((v) => String(v || "").trim()))];
    if (!ids.length) throw new HttpError(400, "Select at least one user");
    if (ids.length > 500) throw new HttpError(400, "At most 500 users at a time");
    const oids = ids.map((v) => toId(v, "user id"));
    const users = await User.find({ _id: { $in: oids } }).select("username fullName role tenantId isActive active_sessions").lean();
    let changed = 0;
    for (const user of users) {
        if (action === "signOut") {
            await User.collection.updateOne({ _id: user._id }, signOutUpdate());
            await writeAudit(req, "signOut", user, { note: `Signed out of ${(user.active_sessions || []).length} device(s)` });
            changed += 1;
            continue;
        }
        const target = action === "activate";
        if ((user.isActive !== false) === target) continue;
        await User.collection.updateOne({ _id: user._id }, { $set: { isActive: target, updatedAt: new Date() } });
        await writeAudit(req, action, user, { changes: [{ path: "isActive", from: user.isActive !== false, to: target }] });
        changed += 1;
    }
    return ok(res, { changed, found: users.length }, `${changed} user(s) updated`);
});

/* ---------------------------------------------------------------- wallets */

export const adjustWallet = handle(async (req, res) => {
    if (!isOwner(req) && !req.user?.permissions?.canManagePayments) throw new HttpError(403, "You need the payments permission to change wallets.");
    const id = toId(req.params.id, "user id");
    const wallet = req.body?.wallet === "commissionWallet" ? "commissionWallet" : req.body?.wallet === "bookingWallet" ? "bookingWallet" : null;
    if (!wallet) throw new HttpError(400, "Choose the booking or the commission wallet.");
    const type = req.body?.type === "debit" ? "debit" : req.body?.type === "credit" ? "credit" : null;
    if (!type) throw new HttpError(400, "Choose add (credit) or deduct (debit).");
    const amount = Math.round(Number(req.body?.amount) * 100) / 100;
    if (!Number.isFinite(amount) || amount <= 0 || amount > 10000000) throw new HttpError(400, "Enter an amount greater than 0.");
    const note = String(req.body?.note || "").trim().slice(0, 300);
    if (!note) throw new HttpError(400, "Write a short reason - it is shown in the user's wallet history.");

    const user = await User.findById(id).select(`username fullName role tenantId ${wallet}`).lean();
    if (!user) throw new HttpError(404, "User not found");
    const delta = type === "credit" ? amount : -amount;
    const updated = await User.findOneAndUpdate({ _id: id }, { $inc: { [wallet]: delta } }, { new: true, projection: { [wallet]: 1 } }).lean();
    const balance = Number(updated?.[wallet]) || 0;
    const entry = {
        transactionId: `SA-${Date.now()}-${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
        type,
        amount,
        description: `Super Admin adjustment: ${note}`,
        balanceAfterTransaction: balance,
        createdAt: new Date(),
    };
    await User.collection.updateOne({ _id: id }, { $push: { [wallet === "bookingWallet" ? "bookingLedger" : "commissionLedger"]: entry } });
    await writeAudit(req, "wallet", user, {
        changes: [{ path: wallet, from: Number(user[wallet]) || 0, to: balance }],
        note: `${type === "credit" ? "Added" : "Deducted"} ${amount}: ${note}`,
    });
    return ok(res, { balance, entry }, "Wallet updated");
});

/* ----------------------------------------------------------------- delete */

async function deleteCheck(id) {
    const user = await User.findById(id).select("username fullName role tenantId bookingWallet commissionWallet withdrawalRequests.status").lean();
    if (!user) throw new HttpError(404, "User not found");
    const { tenant, isTenantAdmin } = await tenantAdminInfo(user);
    const [children, otherTenantUsers, bookings, tenantBookings] = await Promise.all([
        User.find({ _id: { $ne: id }, $or: [{ parentUser: id }, { createdBy: id }] }).select("fullName username role").limit(10).lean(),
        user.tenantId ? User.countDocuments({ tenantId: user.tenantId, _id: { $ne: id } }) : 0,
        user.tenantId ? mongoose.connection.db.collection("testbookings").countDocuments({ tenantId: user.tenantId, createdBy: id }) : 0,
        isTenantAdmin ? mongoose.connection.db.collection("testbookings").countDocuments({ tenantId: user.tenantId }) : 0,
    ]);
    const childrenCount = children.length < 10 ? children.length : await User.countDocuments({ _id: { $ne: id }, $or: [{ parentUser: id }, { createdBy: id }] });
    const blockers = [];
    const warnings = [];
    if (childrenCount) blockers.push(`${childrenCount} user(s) were created under this user (${children.slice(0, 5).map((c) => c.fullName || c.username).join(", ")}${childrenCount > 5 ? ", …" : ""}). Move them to another parent or delete them first.`);
    if (isTenantAdmin && otherTenantUsers) blockers.push(`This is the admin of the lab "${tenant.name}", which still has ${otherTenantUsers} other user(s). Delete or move them first - or deactivate this account instead.`);
    const pendingWithdrawals = (user.withdrawalRequests || []).filter((w) => w.status === "pending").length;
    if (pendingWithdrawals) blockers.push(`${pendingWithdrawals} withdrawal request(s) are still pending. Process them first.`);
    if (Number(user.bookingWallet) || Number(user.commissionWallet)) warnings.push(`Wallet balance: booking ${Number(user.bookingWallet) || 0}, commission ${Number(user.commissionWallet) || 0}. It is kept in the deletion snapshot only.`);
    if (bookings) warnings.push(`${bookings} booking(s) made by this user stay in the lab - they are not deleted.`);
    if (isTenantAdmin && tenantBookings) warnings.push(`The lab has ${tenantBookings} booking(s). Bookings, reports and test data are not deleted here (Data Cleanup rules still apply).`);
    return {
        user: { _id: user._id, username: user.username, fullName: user.fullName, role: user.role },
        tenant: tenant ? { _id: tenant._id, name: tenant.name, code: tenant.code } : null,
        isTenantAdmin,
        canDeleteLab: Boolean(isTenantAdmin && !otherTenantUsers),
        blockers,
        warnings,
    };
}

export const getDeleteCheck = handle(async (req, res) => {
    return ok(res, await deleteCheck(toId(req.params.id, "user id")));
});

/** Full raw document for the restore snapshot (activity log trimmed if the document is huge). */
function snapshotOf(doc) {
    const BSON = mongoose.mongo.BSON;
    const limit = 12 * 1024 * 1024;
    if (BSON.calculateObjectSize(doc) <= limit) return { doc: { ...doc }, trimmed: 0 };
    const activities = Array.isArray(doc.activities) ? doc.activities : [];
    for (const keep of [5000, 1000, 0]) {
        const copy = { ...doc, activities: keep ? activities.slice(-keep) : [] };
        if (keep === 0 || BSON.calculateObjectSize(copy) <= limit) return { doc: copy, trimmed: activities.length - copy.activities.length };
    }
    return { doc: { ...doc, activities: [] }, trimmed: activities.length };
}

export const deleteUser = handle(async (req, res) => {
    requireOwner(req, "delete users");
    const id = toId(req.params.id, "user id");
    await assertOwnPassword(req);
    const check = await deleteCheck(id);
    if (String(req.body?.confirmText || "").trim().toLowerCase() !== String(check.user.username || "").toLowerCase()) {
        throw new HttpError(400, `Type the username "${check.user.username}" to confirm.`);
    }
    if (check.blockers.length) throw new HttpError(409, check.blockers[0], { blockers: check.blockers });
    const deleteLab = req.body?.deleteLab === true;
    if (deleteLab && !check.canDeleteLab) throw new HttpError(400, "The lab can only be deleted together with its admin when it has no other users.");

    const raw = await User.collection.findOne({ _id: id });
    if (!raw) throw new HttpError(404, "User not found");
    const tenantRaw = deleteLab && check.tenant ? await Tenant.collection.findOne({ _id: check.tenant._id }) : null;
    const { doc, trimmed } = snapshotOf(raw);
    const linkedParents = [raw.parentUser, raw.createdBy].filter(Boolean);

    // snapshot first: if anything below fails, the data is still recoverable
    const audit = await writeAudit(req, "delete", raw, {
        tenantName: check.tenant?.name || "",
        note: [deleteLab ? "User and lab deleted" : "User deleted", trimmed ? `${trimmed} old activity entries were not kept` : ""].filter(Boolean).join(" · "),
        snapshot: { user: doc, tenant: tenantRaw, linkedParents },
    });
    await User.collection.deleteOne({ _id: id });
    if (linkedParents.length) await User.collection.updateMany({ _id: { $in: linkedParents } }, { $pull: { createdUsers: id } });
    if (tenantRaw) await Tenant.collection.deleteOne({ _id: tenantRaw._id });
    return ok(res, { auditId: audit._id, labDeleted: Boolean(tenantRaw) }, "User deleted - it can be restored from Recently deleted");
});

export const listDeleted = handle(async (req, res) => {
    const rows = await UserAdminAudit.find({ action: "delete" })
        .select("userId username fullName role tenantName actor note restoredAt restoredBy createdAt expireAt snapshot.tenant._id")
        .sort({ createdAt: -1 })
        .limit(100)
        .lean();
    return ok(res, rows.map((r) => ({ ...r, labDeleted: Boolean(r.snapshot?.tenant), snapshot: undefined })));
});

export const restoreUser = handle(async (req, res) => {
    requireOwner(req, "restore users");
    await assertOwnPassword(req);
    const auditId = toId(req.params.auditId, "entry");
    const entry = await UserAdminAudit.findOne({ _id: auditId, action: "delete" }).lean();
    if (!entry?.snapshot?.user) throw new HttpError(404, "This deleted user can no longer be restored.");
    if (entry.restoredAt) throw new HttpError(409, "This user was already restored.");
    const user = { ...entry.snapshot.user };
    const tenant = entry.snapshot.tenant || null;

    if (await User.exists({ _id: user._id })) throw new HttpError(409, "A user with this id exists again - nothing to restore.");
    const clash = await User.findOne({ $or: [{ username: user.username }, { email: user.email }] }).select("username email fullName").lean();
    if (clash) throw new HttpError(409, `The username or email is now used by ${clash.fullName || clash.username}. Change that account first.`);
    if (user.referral?.referralCode && (await User.exists({ "referral.referralCode": user.referral.referralCode }))) {
        user.referral = { ...user.referral };
        delete user.referral.referralCode;
    }
    if (tenant) {
        if (!(await Tenant.exists({ _id: tenant._id }))) {
            if (await Tenant.exists({ code: tenant.code })) throw new HttpError(409, `The lab code ${tenant.code} is now used by another lab.`);
            await Tenant.collection.insertOne(tenant);
        }
    } else if (user.tenantId && !(await Tenant.exists({ _id: user.tenantId }))) {
        throw new HttpError(409, "The user's lab no longer exists, so the user cannot be restored.");
    }
    await User.collection.insertOne(user);
    const parents = (entry.snapshot.linkedParents || []).filter(Boolean);
    if (parents.length) await User.collection.updateMany({ _id: { $in: parents } }, { $addToSet: { createdUsers: user._id } });
    const actor = actorOf(req);
    await UserAdminAudit.updateOne({ _id: auditId }, { $set: { restoredAt: new Date(), restoredBy: actor } });
    await writeAudit(req, "restore", user, { tenantName: entry.tenantName || "", note: tenant ? "User and lab restored" : "User restored" });
    return ok(res, { userId: user._id }, "User restored");
});

/* ------------------------------------------------------------------ audit */

export const listAudit = handle(async (req, res) => {
    const filter = {};
    if (req.query.userId) filter.userId = toId(req.query.userId, "user id");
    const action = String(req.query.action || "");
    if (action) filter.action = action;
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    const rows = await UserAdminAudit.find(filter).select("-snapshot").sort({ createdAt: -1 }).limit(limit).lean();
    return ok(res, rows);
});

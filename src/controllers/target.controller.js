import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/apiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { Target } from "../models/target.model.js";
import { User } from "../models/user.model.js";
import {
    NETWORK_ROLES,
    ROLE_LABELS,
    getDownlineIds,
    idOf,
    loadManagedUser,
    resolvePrincipal,
    sendApiError,
    toObjectId,
} from "../utils/franchiseHierarchy.js";

/* Monthly targets for the franchise network.
 * Who sees what is decided from the signed-in account, never from the
 * request: the lab sees every target of the lab; a franchise account sees
 * its own target and those of the accounts below it, and assigns targets
 * only to accounts below it. Achievements are recorded by the booking
 * flow on the server; the manual endpoint is for the lab only.
 *
 * What counts towards a target: each wallet booking is added to its owner's
 * row of the month (Target.recordSale). An account's achievement is its own
 * bookings plus those of every account below it, so a super franchisee is
 * measured on the business of its whole network.
 */

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;
const MAX_TARGET_AMOUNT = 1_000_000_000;
const MONTHS_AHEAD = 12;
const IST_OFFSET_MS = 330 * 60 * 1000;
const LAB_ROOT = "lab";

/** The current month (YYYY-MM) in India time. */
const currentIstMonth = (date = new Date()) =>
    new Date(date.getTime() + IST_OFFSET_MS).toISOString().slice(0, 7);

const money = (value) => Math.round((Number(value) || 0) * 100) / 100;

/** "2026-12" moved by `delta` months. */
const shiftMonth = (month, delta) => {
    const [year, mon] = month.split("-").map(Number);
    return new Date(Date.UTC(year, mon - 1 + delta, 1)).toISOString().slice(0, 7);
};

/** Targets are set for this month or up to a year ahead; past months are history. */
const isEditableMonth = (month, current = currentIstMonth()) =>
    month >= current && month <= shiftMonth(current, MONTHS_AHEAD);

const assertEditableMonth = (month) => {
    const current = currentIstMonth();
    if (month < current) {
        throw new ApiError(400, "This month has ended. Targets can be set for this month or a later one.");
    }
    if (month > shiftMonth(current, MONTHS_AHEAD)) {
        throw new ApiError(400, `Targets can be set up to ${MONTHS_AHEAD} months ahead.`);
    }
};

/** Share of the month's whole days already over (India time), 0..1. */
function elapsedShare(month) {
    const istNow = new Date(Date.now() + IST_OFFSET_MS);
    const [year, mon] = month.split("-").map(Number);
    const days = new Date(Date.UTC(year, mon, 0)).getUTCDate();
    return Math.min(1, Math.max(0, (istNow.getUTCDate() - 1) / days));
}

/**
 * Where an account stands against its target:
 * none (no target) | met | missed (month over) | upcoming (month not started)
 * | onTrack / behind (this month, compared with the share of days gone).
 */
function progressOf({ amount, achieved, month, currentMonth }) {
    const target = Number(amount) || 0;
    const done = Number(achieved) || 0;
    if (target <= 0) return { status: "none", percent: null, remaining: 0, expectedByNow: null };
    const percent = Math.round((done / target) * 1000) / 10;
    const remaining = money(Math.max(0, target - done));
    if (done >= target) return { status: "met", percent, remaining: 0, expectedByNow: null };
    if (month < currentMonth) return { status: "missed", percent, remaining, expectedByNow: null };
    if (month > currentMonth) return { status: "upcoming", percent, remaining, expectedByNow: null };
    const expectedByNow = money(target * elapsedShare(month));
    return { status: done >= expectedByNow ? "onTrack" : "behind", percent, remaining, expectedByNow };
}

/**
 * The lab's franchise network as a tree, built from one query.
 * An account's parent is the account that created it; an account created by
 * a staff member belongs to that staff member's account. Accounts whose
 * parent is not a franchise account (the lab, or a removed account) hang
 * under LAB_ROOT.
 */
async function loadNetwork(tenantId) {
    const users = await User.find({ tenantId, role: { $in: [...NETWORK_ROLES, "staff"] } })
        .select("_id fullName username role createdBy parentUser isActive")
        .lean();
    const byId = new Map(users.map((u) => [String(u._id), u]));
    const accounts = new Map(users.filter((u) => NETWORK_ROLES.includes(u.role)).map((u) => [String(u._id), u]));

    const parentKeyOf = (account) => {
        let id = idOf(account.createdBy);
        for (let hop = 0; hop < 3 && id; hop += 1) {
            const row = byId.get(id);
            if (!row || row.role !== "staff") break;
            id = idOf(row.parentUser) || idOf(row.createdBy);
        }
        return id && accounts.has(id) && id !== String(account._id) ? id : LAB_ROOT;
    };

    const parentOf = new Map();
    const children = new Map();
    for (const [id, account] of accounts) {
        const parent = parentKeyOf(account);
        parentOf.set(id, parent);
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent).push(account);
    }

    /** Ids of every account below `rootKey` (not the root itself). */
    const below = (rootKey) => {
        const seen = new Set([rootKey]);
        const result = [];
        let frontier = [rootKey];
        while (frontier.length) {
            const next = [];
            for (const key of frontier) {
                for (const child of children.get(key) || []) {
                    const id = String(child._id);
                    if (seen.has(id)) continue; // a loop in bad data must not hang the request
                    seen.add(id);
                    result.push(id);
                    next.push(id);
                }
            }
            frontier = next;
        }
        return result;
    };

    return { accounts, parentOf, children, below };
}

const accountName = (account) => account?.fullName || account?.username || "";

/** May this signed-in user change targets? (staff need the payments permission, as on the route) */
const canChangeTargets = (user) => user?.role !== "staff" || Boolean(user?.permissions?.canManagePayments);

const parseMonth = (value, { required = false } = {}) => {
    const month = String(value || "").trim();
    if (!month) {
        if (required) throw new ApiError(400, "Choose a month.");
        return currentIstMonth();
    }
    if (!MONTH_PATTERN.test(month)) throw new ApiError(400, "The month must look like 2026-04.");
    return month;
};

const parseTargetAmount = (value) => {
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_TARGET_AMOUNT) {
        throw new ApiError(400, "Enter a target amount greater than 0.");
    }
    return Math.round(amount * 100) / 100;
};

/** null = the whole lab (lab side); otherwise self + every account below. */
async function visibleAccountIds(principal) {
    if (principal.isLabSide) return null;
    return getDownlineIds(principal.id, principal.tenantId, { includeRoot: true });
}

// Assign or update the monthly target of an account below you.
const assignTarget = asyncHandler(async (req, res) => {
    try {
        const principal = resolvePrincipal(req.user);
        const { franchiseeId, month, amount, remarks } = req.body || {};
        if (!franchiseeId) throw new ApiError(400, "Choose a franchise.");
        const targetMonth = parseMonth(month, { required: true });
        assertEditableMonth(targetMonth);
        const targetAmount = parseTargetAmount(amount);
        const account = await loadManagedUser(principal, franchiseeId, { projection: "_id fullName username role" });
        const note = String(remarks ?? "").trim().slice(0, 500);

        const existingTarget = await Target.findOne({
            franchiseeId: account._id,
            month: targetMonth,
            tenantId: principal.tenantId,
        });

        // The month may already have a row from bookings made before any target was set.
        if (existingTarget) {
            existingTarget.amount = targetAmount;
            existingTarget.remarks = note;
            existingTarget.fullName = account.fullName || account.username || existingTarget.fullName;
            existingTarget.assignedBy = principal.objectId;
            existingTarget.status = Target.statusFor(targetAmount, existingTarget.achieved);
            existingTarget.lastUpdated = new Date();
            await existingTarget.save();
            return res.status(200).json(new ApiResponse(200, existingTarget, "Target updated successfully"));
        }

        const target = await Target.create({
            franchiseeId: account._id,
            fullName: account.fullName || account.username || "",
            assignedBy: principal.objectId,
            month: targetMonth,
            amount: targetAmount,
            remarks: note,
            tenantId: principal.tenantId,
        });

        return res.status(201).json(new ApiResponse(201, target, "Target assigned successfully"));
    } catch (error) {
        if (error?.code === 11000) {
            return res.status(409).json({ success: false, message: "A target for this month was just saved. Reload and try again." });
        }
        return sendApiError(res, error, "Could not save the target.");
    }
});

// Take back the target of an account below you for this month or a later one.
// Its bookings stay counted: only the target goes.
const removeTarget = asyncHandler(async (req, res) => {
    try {
        const principal = resolvePrincipal(req.user);
        const { franchiseeId, month } = req.body || {};
        if (!franchiseeId) throw new ApiError(400, "Choose a franchise.");
        const targetMonth = parseMonth(month, { required: true });
        assertEditableMonth(targetMonth);
        const account = await loadManagedUser(principal, franchiseeId, { projection: "_id" });

        const row = await Target.findOne({ franchiseeId: account._id, month: targetMonth, tenantId: principal.tenantId });
        if (!row || !(Number(row.amount) > 0)) {
            throw new ApiError(404, "This account has no target for this month.");
        }
        if (!(Number(row.achieved) > 0) && !(row.history || []).length) {
            await row.deleteOne();
        } else {
            row.amount = 0;
            row.remarks = "";
            row.status = "pending";
            row.lastUpdated = new Date();
            await row.save();
        }
        return res.status(200).json(new ApiResponse(200, null, "Target removed"));
    } catch (error) {
        return sendApiError(res, error, "Could not remove the target.");
    }
});

/*
 * The Targets page: one month of one level of the network.
 * Body: { month: "YYYY-MM", parentId?: account to look inside (default: you) }.
 * Rows are the accounts directly below that level, each with its target and
 * the business of its whole network; `focus` is the viewed account's own
 * target (yours on your first level). Targets can be changed only for the
 * accounts directly below you, for this month or a later one.
 */
const getTargetOverview = asyncHandler(async (req, res) => {
    try {
        const principal = resolvePrincipal(req.user);
        const month = parseMonth(req.body?.month);
        const currentMonth = currentIstMonth();
        const previousMonth = shiftMonth(month, -1);
        const network = await loadNetwork(principal.tenantId);

        const rootKey = principal.isLabSide ? LAB_ROOT : principal.id;
        if (!principal.isLabSide && !network.accounts.has(rootKey)) {
            throw new ApiError(403, "Targets are available to the lab and its franchise accounts.");
        }

        let viewKey = rootKey;
        const requested = idOf(req.body?.parentId);
        if (requested && requested !== rootKey) {
            const visible = principal.isLabSide
                ? network.accounts.has(requested)
                : network.below(rootKey).includes(requested);
            if (!visible) throw new ApiError(403, "This account is not in your franchise network.");
            viewKey = requested;
        }

        // Path from your level down to the viewed account, for the breadcrumb.
        const trail = [];
        for (let key = viewKey, guard = 0; key !== rootKey && key !== LAB_ROOT && guard < 12; guard += 1) {
            const account = network.accounts.get(key);
            if (!account) break;
            trail.unshift({ _id: key, name: accountName(account), role: account.role });
            key = network.parentOf.get(key);
        }

        const scopeIds = viewKey === LAB_ROOT ? null : [viewKey, ...network.below(viewKey)];
        const targetQuery = { tenantId: principal.tenantId, month: { $in: [month, previousMonth] } };
        if (scopeIds) targetQuery.franchiseeId = { $in: scopeIds.map(toObjectId) };
        const targetRows = await Target.find(targetQuery)
            .select("franchiseeId month amount achieved remarks assignedBy lastUpdated updatedAt")
            .populate("assignedBy", "fullName username")
            .lean();

        const rowFor = new Map(targetRows.map((row) => [`${idOf(row.franchiseeId)}|${row.month}`, row]));
        const ownAchieved = (id, forMonth) => Number(rowFor.get(`${id}|${forMonth}`)?.achieved) || 0;
        const networkAchieved = (id, forMonth) =>
            money(network.below(id).reduce((sum, below) => sum + ownAchieved(below, forMonth), ownAchieved(id, forMonth)));

        const describe = (account) => {
            const id = String(account._id);
            const row = rowFor.get(`${id}|${month}`);
            const previous = rowFor.get(`${id}|${previousMonth}`);
            const target = Number(row?.amount) || 0;
            const achieved = networkAchieved(id, month);
            return {
                _id: id,
                name: accountName(account),
                username: account.username || "",
                role: account.role,
                roleLabel: ROLE_LABELS[account.role] || account.role,
                isActive: account.isActive !== false,
                accountsBelow: (network.children.get(id) || []).length,
                target,
                remarks: target > 0 ? row?.remarks || "" : "",
                setBy: target > 0 ? accountName(row?.assignedBy) : "",
                updatedAt: target > 0 ? row?.lastUpdated || row?.updatedAt || null : null,
                achieved,
                ownAchieved: money(ownAchieved(id, month)),
                ...progressOf({ amount: target, achieved, month, currentMonth }),
                lastMonth: {
                    month: previousMonth,
                    target: Number(previous?.amount) || 0,
                    achieved: networkAchieved(id, previousMonth),
                },
            };
        };

        const rows = (network.children.get(viewKey) || [])
            .map(describe)
            .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
        const focus = viewKey === LAB_ROOT ? null : describe(network.accounts.get(viewKey));

        const withTarget = rows.filter((row) => row.target > 0);
        const totalTarget = money(withTarget.reduce((sum, row) => sum + row.target, 0));
        const achievedOnTarget = money(withTarget.reduce((sum, row) => sum + row.achieved, 0));
        const summary = {
            accounts: rows.length,
            withTarget: withTarget.length,
            met: withTarget.filter((row) => row.status === "met").length,
            totalTarget,
            achievedOnTarget,
            totalBusiness: money(rows.reduce((sum, row) => sum + row.achieved, 0)),
            percent: totalTarget > 0 ? Math.round((achievedOnTarget / totalTarget) * 1000) / 10 : null,
        };

        const ownLevel = viewKey === rootKey;
        return res.status(200).json(new ApiResponse(200, {
            month,
            currentMonth,
            maxMonth: shiftMonth(currentMonth, MONTHS_AHEAD),
            isLab: principal.isLabSide,
            view: viewKey === LAB_ROOT ? null : { _id: viewKey, name: focus?.name || "", role: focus?.role || "" },
            trail,
            ownLevel,
            canEdit: ownLevel && isEditableMonth(month, currentMonth) && canChangeTargets(req.user),
            canChangeTargets: canChangeTargets(req.user),
            focus,
            rows,
            summary,
        }, "Targets fetched successfully"));
    } catch (error) {
        return sendApiError(res, error, "Could not load the targets.");
    }
});

// Targets of one month: the whole lab, or your own network.
const getTargets = asyncHandler(async (req, res) => {
    try {
        const principal = resolvePrincipal(req.user);
        const targetMonth = parseMonth(req.body?.month);
        const query = { tenantId: principal.tenantId, month: targetMonth };
        const visible = await visibleAccountIds(principal);
        if (visible) query.franchiseeId = { $in: visible };

        const targets = await Target.find(query)
            .populate("franchiseeId", "username fullName role")
            .populate("assignedBy", "username fullName")
            .sort("-createdAt")
            .lean();

        const summary = {
            totalTarget: targets.reduce((sum, t) => sum + (Number(t.amount) || 0), 0),
            totalAchieved: targets.reduce((sum, t) => sum + (Number(t.achieved) || 0), 0),
            totalFranchisees: targets.length,
            achievedCount: targets.filter((t) => Target.statusFor(t.amount, t.achieved) === "achieved").length,
        };

        return res.status(200).json(new ApiResponse(200, { targets, summary }, "Targets fetched successfully"));
    } catch (error) {
        return sendApiError(res, error, "Could not load the targets.");
    }
});

// Performance history of yourself or an account below you.
const getFranchiseePerformance = asyncHandler(async (req, res) => {
    try {
        const principal = resolvePrincipal(req.user);
        const account = await loadManagedUser(principal, req.params.franchiseeId, { allowSelf: true, projection: "_id" });
        const months = Math.min(Math.max(parseInt(req.params.months, 10) || 6, 1), 24);

        const startDate = new Date();
        startDate.setMonth(startDate.getMonth() - months + 1);
        startDate.setDate(1);
        startDate.setHours(0, 0, 0, 0);

        const performance = await Target.find({
            franchiseeId: account._id,
            tenantId: principal.tenantId,
            createdAt: { $gte: startDate },
        })
            .select("month amount achieved status")
            .sort("month")
            .lean();

        const withTarget = performance.filter((t) => Number(t.amount) > 0);
        const metrics = {
            totalTargets: withTarget.length,
            achievedTargets: withTarget.filter((t) => Number(t.achieved) >= Number(t.amount)).length,
            averageAchievement: withTarget.length
                ? withTarget.reduce((sum, t) => sum + (Number(t.achieved) / Number(t.amount)) * 100, 0) / withTarget.length
                : 0,
        };

        return res.status(200).json(new ApiResponse(200, { performance, metrics }, "Performance data fetched successfully"));
    } catch (error) {
        return sendApiError(res, error, "Could not load the performance history.");
    }
});

// Manual achievement entry: lab only (bookings record achievements themselves).
const updateTargetAchievement = asyncHandler(async (req, res) => {
    try {
        const principal = resolvePrincipal(req.user);
        if (!principal.isLabSide) {
            throw new ApiError(403, "Only the lab can record target achievements.");
        }
        const { franchiseeId, amount, bookingId } = req.body || {};
        const account = await loadManagedUser(principal, franchiseeId, { projection: "_id fullName username" });
        const value = Number(amount);
        if (!Number.isFinite(value) || value === 0 || Math.abs(value) > MAX_TARGET_AMOUNT) {
            throw new ApiError(400, "Enter a valid amount.");
        }
        const currentMonth = currentIstMonth();
        const target = await Target.findOne({
            franchiseeId: account._id,
            month: currentMonth,
            tenantId: principal.tenantId,
        });

        if (!target) {
            const newTarget = await Target.create({
                franchiseeId: account._id,
                fullName: account.fullName || account.username || "",
                assignedBy: principal.objectId,
                month: currentMonth,
                amount: 0,
                achieved: value,
                tenantId: principal.tenantId,
                history: [{
                    amount: value,
                    bookingId,
                    description: "Booking completed (No target set)",
                }],
            });
            return res.status(200).json(new ApiResponse(200, newTarget, "Achievement recorded without target"));
        }

        await target.updateAchieved(value, bookingId);
        return res.status(200).json(new ApiResponse(200, target, "Target achievement updated successfully"));
    } catch (error) {
        return sendApiError(res, error, "Could not record the achievement.");
    }
});

// Your own target for the current month (staff see their parent account's).
// Achieved = your bookings + those of every account below you, as on the Targets page.
const getCurrentMonthTarget = asyncHandler(async (req, res) => {
    const principal = resolvePrincipal(req.user);
    const currentMonth = currentIstMonth();
    const network = await loadNetwork(principal.tenantId);
    const ids = [principal.id, ...(network.accounts.has(principal.id) ? network.below(principal.id) : [])];

    const rows = await Target.find({
        tenantId: principal.tenantId,
        month: currentMonth,
        franchiseeId: { $in: ids.map(toObjectId).filter(Boolean) },
    }).select("franchiseeId amount achieved").lean();

    const own = rows.find((row) => idOf(row.franchiseeId) === principal.id);
    const amount = Number(own?.amount) || 0;
    const achieved = money(rows.reduce((sum, row) => sum + (Number(row.achieved) || 0), 0));

    return res.status(200).json(
        new ApiResponse(200, {
            month: currentMonth,
            amount,
            achieved,
            ownAchieved: money(own?.achieved),
            status: Target.statusFor(amount, achieved),
        }, amount > 0 ? "Current month target fetched successfully" : "No target set for current month")
    );
});

// Trends and top performers: the whole lab, or your own network.
const getTargetAnalytics = asyncHandler(async (req, res) => {
    try {
        const principal = resolvePrincipal(req.user);
        const tenantId = toObjectId(principal.tenantId);
        const { startDate, endDate } = req.query;

        const end = endDate ? new Date(endDate) : new Date();
        const start = startDate ? new Date(startDate) : new Date(end.getFullYear(), end.getMonth() - 5, 1);
        if (Number.isNaN(end.getTime()) || Number.isNaN(start.getTime())) {
            throw new ApiError(400, "Invalid date range.");
        }

        const match = { tenantId, createdAt: { $gte: start, $lte: end } };
        const visible = await visibleAccountIds(principal);
        if (visible) match.franchiseeId = { $in: visible };

        const targets = await Target.find(match).populate("franchiseeId", "username fullName").lean();

        const monthlyData = {};
        targets.forEach((target) => {
            const month = target.month;
            if (!monthlyData[month]) {
                monthlyData[month] = { target: 0, achieved: 0, count: 0 };
            }
            monthlyData[month].target += Number(target.amount) || 0;
            monthlyData[month].achieved += Number(target.achieved) || 0;
            monthlyData[month].count++;
        });

        // Months without a target (amount 0) must not divide by zero.
        const topPerformers = await Target.aggregate([
            { $match: { ...match, amount: { $gt: 0 } } },
            {
                $group: {
                    _id: "$franchiseeId",
                    totalTarget: { $sum: "$amount" },
                    totalAchieved: { $sum: "$achieved" },
                    completionRate: { $avg: { $multiply: [{ $divide: ["$achieved", "$amount"] }, 100] } },
                },
            },
            { $sort: { completionRate: -1 } },
            { $limit: 5 },
        ]);

        const populatedTopPerformers = await User.populate(topPerformers, {
            path: "_id",
            select: "username fullName",
        });

        const withTarget = targets.filter((t) => Number(t.amount) > 0);
        const analytics = {
            monthlyTrends: monthlyData,
            topPerformers: populatedTopPerformers,
            summary: {
                totalTargets: targets.length,
                averageCompletion: withTarget.length
                    ? withTarget.reduce((sum, t) => sum + (Number(t.achieved) / Number(t.amount)) * 100, 0) / withTarget.length
                    : 0,
                totalAmount: targets.reduce((sum, t) => sum + (Number(t.amount) || 0), 0),
                totalAchieved: targets.reduce((sum, t) => sum + (Number(t.achieved) || 0), 0),
            },
        };

        return res.status(200).json(new ApiResponse(200, analytics, "Target analytics fetched successfully"));
    } catch (error) {
        return sendApiError(res, error, "Could not load the target analytics.");
    }
});

export {
    assignTarget,
    removeTarget,
    getTargetOverview,
    getTargets,
    getFranchiseePerformance,
    updateTargetAchievement,
    getTargetAnalytics,
    getCurrentMonthTarget
};

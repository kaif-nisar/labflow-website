/* ==========================================================================
   Data cleanup & storage (Super Admin)
   --------------------------------------------------------------------------
   Safety gates for anything that deletes data:
     1. super admin account only (not super-admin staff)
     2. the super admin's own password + typing DELETE (COMPACT for compact)
     3. booking / orphan / LIS deletions need a completed preview of the SAME
        scope from the last 24 hours, and never delete more than that preview
        found (per tenant for bookings)
   ========================================================================== */
import mongoose from "mongoose";
import { asyncHandler } from "../utils/asyncHandler.js";
import { SuperAdmin } from "../models/superAdmin.model.js";
import { DataRetentionLog, DataRetentionRun, DataRetentionSettings } from "../models/dataRetention.model.js";
import { describePolicy, CATEGORY_LABELS } from "../utils/dataRetention/policy.js";
import { SCOPES, normalizeScope } from "../utils/dataRetention/collections.js";
import { ORPHAN_TARGETS } from "../utils/dataRetention/orphans.js";
import { ACTIVITY_LIMITS } from "../utils/dataRetention/activityLogs.js";
import { overview } from "../utils/dataRetention/storage.js";
import { dropRedundantIndex, indexReport } from "../utils/dataRetention/indexes.js";
import { JOBS, startJob } from "../utils/dataRetention/jobs.js";
import { RunBusyError, currentLock, ensureSettings, markStaleRuns, requestCancel } from "../utils/dataRetention/runner.js";
import { autoModeDisabledHere, indiaClock, insideWindow } from "../utils/dataRetention/scheduler.js";
import { getDb } from "../utils/dataRetention/db.js";
import { getExternalReportRetentionOverview } from "../utils/externalReports/retention.js";

const HEX = /^[0-9a-f]{24}$/i;
const PREVIEW_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const DESTRUCTIVE = new Set(["bookings", "orphans", "lisData", "activityLogs", "compact", "auto"]);
const NEEDS_PREVIEW = new Set(["bookings", "orphans", "lisData"]);

class HttpError extends Error {
    constructor(status, message, extra = {}) {
        super(message);
        this.status = status;
        this.extra = extra;
    }
}

const send = (res, status, body) => res.status(status).json(body);

/** Wraps a handler: HttpError / RunBusyError -> JSON error response. */
const handle = (fn) => asyncHandler(async (req, res) => {
    try {
        await fn(req, res);
    } catch (error) {
        if (error instanceof HttpError) return send(res, error.status, { success: false, message: error.message, ...error.extra });
        if (error instanceof RunBusyError) return send(res, 409, { success: false, message: error.message, lock: error.lock });
        if (error?.statusCode) return send(res, error.statusCode, { success: false, message: error.message });
        console.error("[Data retention] request failed:", error);
        return send(res, 500, { success: false, message: error?.message || "Something went wrong" });
    }
});

/** Only the super admin account itself (not super-admin staff). */
export const requireSuperAdminOwner = (req, res, next) => {
    if (req.user?.role !== "superAdmin") {
        return send(res, 403, { success: false, message: "Only the Super Admin account can use data cleanup." });
    }
    return next();
};

const actorOf = (req) => ({ id: req.user?._id || null, name: req.user?.fullName || req.user?.username || "Super Admin", role: req.user?.role || "" });

// xss-clean escapes request bodies; a password containing < > & arrives escaped.
const unescapeXss = (value) => String(value ?? "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, "/")
    .replace(/&amp;/g, "&");

async function assertPassword(req) {
    const password = req.body?.password;
    if (!password || typeof password !== "string") throw new HttpError(400, "Enter your Super Admin password to confirm.");
    const admin = await SuperAdmin.findById(req.user._id).select("+password");
    if (!admin) throw new HttpError(401, "Super Admin account not found.");
    const candidates = [...new Set([password, unescapeXss(password)])];
    for (const candidate of candidates) {
        if (await admin.isPasswordCorrect(candidate)) return;
    }
    throw new HttpError(401, "Password is incorrect - nothing was changed.");
}

function assertConfirmText(req, expected) {
    if (String(req.body?.confirmText || "").trim() !== expected) {
        throw new HttpError(400, `Type ${expected} to confirm.`);
    }
}

function parseTenantIds(value) {
    const list = (Array.isArray(value) ? value : value ? [value] : []).map((v) => String(v || "").trim()).filter(Boolean);
    const invalid = list.filter((v) => !HEX.test(v));
    if (invalid.length) throw new HttpError(400, `Invalid tenant id: ${invalid[0]}`);
    return [...new Set(list)].sort();
}

function parseScope(kind, body) {
    const tenantIds = parseTenantIds(body.tenantIds);
    const scope = { allTenants: tenantIds.length === 0, tenantIds, collections: [], options: {} };
    if (kind === "bookings") scope.collections = normalizeScope(body.collections);
    if (kind === "orphans") {
        const keys = ORPHAN_TARGETS.map((t) => t.key);
        const list = (Array.isArray(body.collections) ? body.collections : []).filter((k) => keys.includes(k));
        scope.collections = list.length ? keys.filter((k) => list.includes(k)) : [];
    }
    if (kind === "compact") {
        scope.collections = (Array.isArray(body.collections) ? body.collections : [])
            .map((c) => String(c || "").trim())
            .filter((c) => /^[A-Za-z0-9_.-]{1,120}$/.test(c) && !c.startsWith("system."));
    }
    if (kind === "activityLogs") {
        const options = body.options || {};
        if (options.keepMonths !== undefined) scope.options.keepMonths = Number(options.keepMonths);
        if (options.maxEntriesPerUser !== undefined) scope.options.maxEntriesPerUser = Number(options.maxEntriesPerUser);
    }
    return scope;
}

const sameList = (a = [], b = []) => {
    const x = [...a].map(String).sort();
    const y = [...b].map(String).sort();
    return x.length === y.length && x.every((v, i) => v === y[i]);
};

/** The approved preview for an execute request + the budget it allows. */
async function approvedPreview(kind, scope, previewRunId) {
    if (!previewRunId || !HEX.test(String(previewRunId))) {
        throw new HttpError(400, "Run a preview first - deletion is only allowed for what a preview has shown.");
    }
    const preview = await DataRetentionRun.findById(previewRunId).lean();
    if (!preview || preview.kind !== kind || preview.mode !== "preview") throw new HttpError(400, "That preview does not belong to this cleanup.");
    if (preview.status !== "completed") throw new HttpError(400, "That preview did not finish - run the preview again.");
    if (Date.now() - new Date(preview.finishedAt || preview.createdAt).getTime() > PREVIEW_MAX_AGE_MS) {
        throw new HttpError(400, "That preview is older than 24 hours - run a fresh preview.");
    }
    if (preview.summary?.stoppedReason) throw new HttpError(400, "That preview stopped early - run a complete preview first.");
    const previewScope = preview.scope || {};
    const sameTenants = Boolean(previewScope.allTenants) === Boolean(scope.allTenants)
        && (scope.allTenants || sameList(previewScope.tenantIds, scope.tenantIds));
    const sameCollections = sameList(previewScope.collections || [], scope.collections || []);
    if (!sameTenants || !sameCollections) {
        throw new HttpError(400, "The selected tenants / collections differ from the preview - run a preview for exactly this selection.");
    }
    let budget;
    if (kind === "bookings") {
        const perTenant = {};
        (preview.perTenant || []).forEach((t) => {
            const eligible = Object.values(t.eligible || {}).reduce((a, b) => a + (Number(b) || 0), 0);
            if (eligible > 0) perTenant[t.tenantId] = eligible;
        });
        budget = { total: Number(preview.summary?.eligibleTotal) || 0, perTenant };
    } else if (kind === "orphans") {
        budget = {
            total: Number(preview.summary?.eligible) || 0,
            perTarget: Object.fromEntries((preview.summary?.targets || []).map((t) => [t.key, Number(t.eligible) || 0])),
        };
    } else {
        budget = { total: Number(preview.summary?.eligible) || 0 };
    }
    if (!budget.total) throw new HttpError(400, "The preview found nothing to delete.");
    return { preview, budget };
}

/* ------------------------------------------------------------- handlers */

function nextAutoRun(auto, now = new Date()) {
    if (!auto?.enabled) return null;
    for (let h = 0; h <= 48; h += 1) {
        const t = new Date(now.getTime() + h * 3600 * 1000);
        const { day, hour } = indiaClock(t);
        if (day !== auto.lastRunDay && insideWindow(hour, auto.windowStartHour, auto.windowEndHour)) {
            return { day, hour: h === 0 ? hour : auto.windowStartHour };
        }
    }
    return null;
}

const runListProjection = "kind mode trigger status scope.allTenants scope.tenantIds scope.collections startedBy startedAt finishedAt progress summary.bytes summary.processed summary.eligibleTotal summary.protectedTotal summary.eligible summary.deleted summary.entriesRemoved summary.reclaimedBytes summary.totalBytes summary.stoppedReason summary.estimated parentRunId previewRunId cancelRequested";

// The storage numbers need a few aggregations over bookings / users: they are
// reused for a minute unless the page asks for fresh ones (Refresh, after a job).
const OVERVIEW_CACHE_MS = 60 * 1000;
let overviewCache = null;

async function cachedOverview(fresh) {
    if (!fresh && overviewCache && Date.now() - overviewCache.at < OVERVIEW_CACHE_MS) return overviewCache.data;
    const data = await overview(getDb());
    overviewCache = { at: Date.now(), data };
    return data;
}

export const getOverview = handle(async (req, res) => {
    await markStaleRuns();
    const settings = await ensureSettings();
    const [stats, lock, activeRun, recentRuns, latestAnalysis, externalReportsOverview] = await Promise.all([
        cachedOverview(req.query.fresh === "1"),
        currentLock(),
        DataRetentionRun.findOne({ status: "running", parentRunId: null }).sort({ createdAt: -1 }).select(runListProjection).lean(),
        DataRetentionRun.find({ parentRunId: null }).sort({ createdAt: -1 }).limit(8).select(runListProjection).lean(),
        DataRetentionRun.findOne({ kind: "analyze", status: "completed" }).sort({ createdAt: -1 }).select("perTenant summary finishedAt").lean(),
        getExternalReportRetentionOverview().catch(() => null),
    ]);
    send(res, 200, {
        success: true,
        data: {
            ...stats,
            policy: describePolicy(),
            categoryLabels: CATEGORY_LABELS,
            scopes: SCOPES,
            orphanTargets: ORPHAN_TARGETS,
            activityLimits: ACTIVITY_LIMITS,
            settings: { autoMode: settings.autoMode, activityLogs: settings.activityLogs },
            autoModeDisabledHere: autoModeDisabledHere(),
            nextAutoRun: nextAutoRun(settings.autoMode),
            lock,
            activeRun,
            recentRuns,
            latestAnalysis,
            externalReports: externalReportsOverview,
        },
    });
});

export const getSettings = handle(async (req, res) => {
    const settings = await ensureSettings();
    send(res, 200, { success: true, data: { autoMode: settings.autoMode, activityLogs: settings.activityLogs, nextAutoRun: nextAutoRun(settings.autoMode) } });
});

const intIn = (value, min, max) => {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n) || n < min || n > max) return null;
    return n;
};

export const updateSettings = handle(async (req, res) => {
    await assertPassword(req);
    const body = req.body || {};
    const set = {};
    const auto = body.autoMode || {};
    if (auto.enabled !== undefined) set["autoMode.enabled"] = auto.enabled === true || auto.enabled === "true";
    if (auto.windowStartHour !== undefined) {
        const v = intIn(auto.windowStartHour, 0, 23);
        if (v === null) throw new HttpError(400, "Window start hour must be 0-23.");
        set["autoMode.windowStartHour"] = v;
    }
    if (auto.windowEndHour !== undefined) {
        const v = intIn(auto.windowEndHour, 1, 24);
        if (v === null) throw new HttpError(400, "Window end hour must be 1-24.");
        set["autoMode.windowEndHour"] = v;
    }
    if (auto.modules && typeof auto.modules === "object") {
        ["bookings", "orphans", "lisData", "activityLogs", "compact"].forEach((key) => {
            if (auto.modules[key] !== undefined) set[`autoMode.modules.${key}`] = auto.modules[key] === true || auto.modules[key] === "true";
        });
    }
    if (auto.maxBookingsPerRun !== undefined) {
        const v = intIn(auto.maxBookingsPerRun, 100, 200000);
        if (v === null) throw new HttpError(400, "Bookings per run must be between 100 and 200000.");
        set["autoMode.maxBookingsPerRun"] = v;
    }
    if (auto.maxMinutesPerRun !== undefined) {
        const v = intIn(auto.maxMinutesPerRun, 10, 360);
        if (v === null) throw new HttpError(400, "Minutes per run must be between 10 and 360.");
        set["autoMode.maxMinutesPerRun"] = v;
    }
    const logs = body.activityLogs || {};
    if (logs.keepMonths !== undefined) {
        const v = intIn(logs.keepMonths, ACTIVITY_LIMITS.keepMonths.min, ACTIVITY_LIMITS.keepMonths.max);
        if (v === null) throw new HttpError(400, `Activity months must be ${ACTIVITY_LIMITS.keepMonths.min}-${ACTIVITY_LIMITS.keepMonths.max}.`);
        set["activityLogs.keepMonths"] = v;
    }
    if (logs.maxEntriesPerUser !== undefined) {
        const v = intIn(logs.maxEntriesPerUser, ACTIVITY_LIMITS.maxEntriesPerUser.min, ACTIVITY_LIMITS.maxEntriesPerUser.max);
        if (v === null) throw new HttpError(400, `Max entries must be ${ACTIVITY_LIMITS.maxEntriesPerUser.min}-${ACTIVITY_LIMITS.maxEntriesPerUser.max}.`);
        set["activityLogs.maxEntriesPerUser"] = v;
    }
    if (!Object.keys(set).length) throw new HttpError(400, "Nothing to change.");
    const actor = actorOf(req);
    set["autoMode.changedBy"] = { id: actor.id, name: actor.name, role: actor.role };
    set["autoMode.changedAt"] = new Date();
    await ensureSettings();
    await DataRetentionSettings.updateOne({ _id: "global" }, { $set: set }, { runValidators: true });
    const settings = await ensureSettings();
    send(res, 200, { success: true, message: "Settings saved", data: { autoMode: settings.autoMode, activityLogs: settings.activityLogs, nextAutoRun: nextAutoRun(settings.autoMode) } });
});

export const startRun = handle(async (req, res) => {
    const body = req.body || {};
    const kind = String(body.kind || "");
    const mode = body.mode === "execute" ? "execute" : "preview";
    if (!JOBS[kind]) throw new HttpError(400, "Unknown cleanup type.");
    // storage analysis is read-only and auto mode has no preview step
    const effectiveMode = kind === "analyze" || kind === "auto" ? "execute" : mode;
    const scope = parseScope(kind, body);

    if (DESTRUCTIVE.has(kind) && effectiveMode === "execute") {
        assertConfirmText(req, kind === "compact" ? "COMPACT" : "DELETE");
        await assertPassword(req);
    }
    let budget = null;
    let previewRunId = null;
    if (NEEDS_PREVIEW.has(kind) && effectiveMode === "execute") {
        const approved = await approvedPreview(kind, scope, body.previewRunId);
        budget = approved.budget;
        previewRunId = approved.preview._id;
    }
    const run = await startJob({ kind, mode: effectiveMode, trigger: "manual", scope, previewRunId, budget, actor: actorOf(req) });
    send(res, 202, { success: true, message: "Started", data: run });
});

export const listRuns = handle(async (req, res) => {
    await markStaleRuns();
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
    const page = Math.max(1, Number(req.query.page) || 1);
    const filter = { parentRunId: null };
    if (req.query.kind && JOBS[req.query.kind]) filter.kind = req.query.kind;
    if (req.query.mode === "preview" || req.query.mode === "execute") filter.mode = req.query.mode;
    const [items, total] = await Promise.all([
        DataRetentionRun.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit).select(runListProjection).lean(),
        DataRetentionRun.countDocuments(filter),
    ]);
    send(res, 200, { success: true, data: { items, total, page, limit } });
});

export const getRun = handle(async (req, res) => {
    if (!HEX.test(String(req.params.id))) throw new HttpError(400, "Invalid run id");
    const run = await DataRetentionRun.findById(req.params.id).lean();
    if (!run) throw new HttpError(404, "Run not found");
    const children = await DataRetentionRun.find({ parentRunId: run._id }).sort({ createdAt: 1 }).lean();
    const logDocs = await DataRetentionLog.countDocuments({ runId: run._id });
    send(res, 200, { success: true, data: { run, children, hasLog: logDocs > 0 } });
});

export const cancelRun = handle(async (req, res) => {
    if (!HEX.test(String(req.params.id))) throw new HttpError(400, "Invalid run id");
    const ok = await requestCancel(new mongoose.Types.ObjectId(req.params.id));
    if (!ok) throw new HttpError(409, "This job is not running any more.");
    send(res, 200, { success: true, message: "Stop requested - the job stops safely after the current batch." });
});

const csvCell = (value) => {
    const text = value === null || value === undefined ? "" : value instanceof Date ? value.toISOString() : String(value);
    // neutralise spreadsheet formulas
    const safe = /^[=+\-@]/.test(text) ? `'${text}` : text;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, "\"\"")}"` : safe;
};

export const downloadRunLog = handle(async (req, res) => {
    if (!HEX.test(String(req.params.id))) throw new HttpError(400, "Invalid run id");
    const run = await DataRetentionRun.findById(req.params.id).select("kind mode createdAt").lean();
    if (!run) throw new HttpError(404, "Run not found");
    const stamp = new Date(run.createdAt).toISOString().slice(0, 10);
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="cleanup-${run.kind}-${run.mode}-${stamp}-${run._id}.csv"`);
    res.write("﻿tenant / collection,booking / record id,created at,status,category,deletable,reason\n");
    const cursor = DataRetentionLog.find({ runId: run._id }).sort({ _id: 1 }).lean().cursor();
    for await (const log of cursor) {
        let chunk = "";
        (log.items || []).forEach((item) => {
            chunk += [
                log.tenantName || "",
                item.bookingId,
                item.createdAt ? new Date(item.createdAt) : "",
                item.status,
                item.category,
                item.eligible ? "yes" : "no",
                item.reason,
            ].map(csvCell).join(",") + "\n";
        });
        if (!(log.items || []).length && log.counts) {
            chunk += [log.tenantName || "", "", "", "", Object.entries(log.counts).map(([k, v]) => `${k}: ${v}`).join("; "), "", ""].map(csvCell).join(",") + "\n";
        }
        if (chunk && !res.write(chunk)) await new Promise((resolve) => res.once("drain", resolve));
    }
    res.end();
});

export const getIndexReport = handle(async (req, res) => {
    const report = await indexReport(getDb());
    send(res, 200, { success: true, data: report });
});

export const dropIndex = handle(async (req, res) => {
    assertConfirmText(req, "DROP");
    await assertPassword(req);
    const collection = String(req.body?.collection || "");
    const name = String(req.body?.name || "");
    if (!/^[A-Za-z0-9_.-]{1,120}$/.test(collection) || !name || name === "_id_") throw new HttpError(400, "Invalid index");
    const lock = await currentLock();
    if (lock) throw new HttpError(409, "A cleanup job is running - try again when it has finished.");
    const result = await dropRedundantIndex(getDb(), collection, name);
    console.log(`[Data retention] index ${collection}.${name} dropped by ${actorOf(req).name}`);
    send(res, 200, { success: true, message: `Index ${name} dropped`, data: result });
});

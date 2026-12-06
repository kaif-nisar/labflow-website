/* ==========================================================================
   Run manager
   --------------------------------------------------------------------------
   - Only ONE cleanup / maintenance job runs at a time, across every server
     process that shares the database (lease stored in the settings doc,
     renewed every 30 s, expires 3 min after a crash).
   - Every job is a DataRetentionRun document: progress, results, history.
   - Jobs run in the background; the HTTP request only starts them.
   - Stop requests are honoured between batches.
   ========================================================================== */
import os from "os";
import { DataRetentionRun, DataRetentionSettings } from "../../models/dataRetention.model.js";

const LOCK_TTL_MS = 3 * 60 * 1000;
const HEARTBEAT_MS = 30 * 1000;
const STALE_RUN_MS = 5 * 60 * 1000;
const PROGRESS_WRITE_MS = 1500;
const CANCEL_CHECK_MS = 2000;
const MAX_ISSUES = 200;
export const LOCK_OWNER = `${os.hostname()}:${process.pid}`;

export class RunCancelledError extends Error {
    constructor(reason = "Stopped by user") {
        super(reason);
        this.name = "RunCancelledError";
    }
}

export class RunBusyError extends Error {
    constructor(lock) {
        super("Another cleanup / maintenance job is running right now. Wait for it to finish or stop it first.");
        this.name = "RunBusyError";
        this.statusCode = 409;
        this.lock = lock || null;
    }
}

const EMPTY_LOCK = { runId: null, kind: "", owner: "", acquiredAt: null, expiresAt: null };

export async function ensureSettings() {
    try {
        await DataRetentionSettings.updateOne(
            { _id: "global" },
            { $setOnInsert: { "autoMode.enabled": false } },
            { upsert: true }
        );
    } catch (error) {
        if (error?.code !== 11000) throw error; // created by a parallel request
    }
    return DataRetentionSettings.findById("global").lean();
}

async function acquireLock(runId, kind) {
    await ensureSettings();
    const now = new Date();
    const updated = await DataRetentionSettings.findOneAndUpdate(
        {
            _id: "global",
            $or: [{ "lock.runId": null }, { "lock.expiresAt": null }, { "lock.expiresAt": { $lt: now } }],
        },
        {
            $set: {
                lock: { runId, kind, owner: LOCK_OWNER, acquiredAt: now, expiresAt: new Date(now.getTime() + LOCK_TTL_MS) },
            },
        },
        { new: true }
    ).lean();
    return Boolean(updated && String(updated.lock?.runId) === String(runId));
}

async function renewLock(runId) {
    const now = new Date();
    const result = await DataRetentionSettings.updateOne(
        { _id: "global", "lock.runId": runId },
        { $set: { "lock.expiresAt": new Date(now.getTime() + LOCK_TTL_MS) } }
    );
    await DataRetentionRun.updateOne({ _id: runId }, { $set: { heartbeatAt: now } });
    // steps of an auto run live under the parent's lock
    await DataRetentionRun.updateMany({ parentRunId: runId, status: "running" }, { $set: { heartbeatAt: now } });
    return result.matchedCount === 1;
}

async function releaseLock(runId) {
    await DataRetentionSettings.updateOne({ _id: "global", "lock.runId": runId }, { $set: { lock: EMPTY_LOCK } });
}

export async function currentLock() {
    const settings = await ensureSettings();
    const lock = settings?.lock;
    if (!lock?.runId || !lock.expiresAt || new Date(lock.expiresAt) < new Date()) return null;
    return lock;
}

/** Runs left "running" by a crashed / restarted server become "interrupted". */
export async function markStaleRuns() {
    const staleBefore = new Date(Date.now() - STALE_RUN_MS);
    await DataRetentionRun.updateMany(
        { status: "running", heartbeatAt: { $lt: staleBefore } },
        {
            $set: { status: "interrupted", finishedAt: new Date(), "progress.message": "Server restarted or lost connection while this job was running" },
        }
    );
}

/** Context handed to every job. */
export class RunContext {
    constructor(run, { parent = null, deadline = null } = {}) {
        this.run = run;
        this.id = run._id;
        this.kind = run.kind;
        this.mode = run.mode;
        this.trigger = run.trigger;
        this.scope = run.scope || {};
        this.options = run.scope?.options || {};
        this.budget = run.budget || null;
        this.parent = parent;
        this.deadline = deadline;
        this.lockLost = false;
        this.progressState = { ...(run.progress || {}) };
        this.lastProgressWrite = 0;
        this.lastCancelCheck = 0;
        this.cancelled = false;
        this.issueCount = 0;
    }

    get isExecute() {
        return this.mode === "execute";
    }

    timeUp() {
        return Boolean(this.deadline && Date.now() > this.deadline.getTime());
    }

    async isCancelRequested(force = false) {
        if (this.cancelled) return true;
        if (this.parent && (await this.parent.isCancelRequested(force))) {
            this.cancelled = true;
            return true;
        }
        const now = Date.now();
        if (!force && now - this.lastCancelCheck < CANCEL_CHECK_MS) return false;
        this.lastCancelCheck = now;
        const doc = await DataRetentionRun.findById(this.id).select("cancelRequested").lean();
        if (doc?.cancelRequested) this.cancelled = true;
        return this.cancelled;
    }

    /** Throws RunCancelledError when the user pressed Stop or the lock was lost. */
    async checkpoint() {
        if (this.lockLost || this.parent?.lockLost) throw new RunCancelledError("Lost the job lock (another server took over) - stopped safely");
        if (await this.isCancelRequested()) throw new RunCancelledError();
    }

    async progress(patch = {}, { force = false } = {}) {
        Object.assign(this.progressState, patch);
        const total = Number(this.progressState.total) || 0;
        const processed = Number(this.progressState.processed) || 0;
        this.progressState.percent = total > 0 ? Math.min(100, Math.round((processed / total) * 1000) / 10) : this.progressState.percent || 0;
        const now = Date.now();
        if (!force && now - this.lastProgressWrite < PROGRESS_WRITE_MS) return;
        this.lastProgressWrite = now;
        await DataRetentionRun.updateOne({ _id: this.id }, { $set: { progress: this.progressState, heartbeatAt: new Date() } });
    }

    async save(patch) {
        await DataRetentionRun.updateOne({ _id: this.id }, { $set: patch });
    }

    async issue(message, tenantId = "") {
        this.issueCount += 1;
        console.error(`[Data retention] ${this.kind}/${this.mode} ${this.id}: ${message}`);
        if (this.issueCount > MAX_ISSUES) return;
        await DataRetentionRun.updateOne(
            { _id: this.id },
            { $push: { issues: { at: new Date(), message: String(message).slice(0, 500), tenantId: String(tenantId || "") } } }
        );
    }

    async warn(message) {
        await DataRetentionRun.updateOne({ _id: this.id }, { $addToSet: { warnings: String(message).slice(0, 500) } });
    }
}

async function finishRun(ctx, status, extra = {}) {
    await ctx.progress({}, { force: true }).catch(() => {});
    await DataRetentionRun.updateOne(
        { _id: ctx.id },
        { $set: { status, finishedAt: new Date(), heartbeatAt: new Date(), ...extra } }
    );
}

/** Executes a job body inside a context, translating outcomes into run status. */
export async function executeWithContext(ctx, body) {
    try {
        await body(ctx);
        const final = await DataRetentionRun.findById(ctx.id).select("summary").lean();
        const stoppedReason = final?.summary?.stoppedReason || "";
        await finishRun(ctx, "completed", stoppedReason ? { "progress.message": stoppedReason } : {});
        return "completed";
    } catch (error) {
        if (error instanceof RunCancelledError) {
            await finishRun(ctx, "cancelled", { "progress.message": error.message });
            return "cancelled";
        }
        console.error(`[Data retention] ${ctx.kind} run ${ctx.id} failed:`, error);
        await ctx.issue(error?.message || String(error)).catch(() => {});
        await finishRun(ctx, "failed", { "progress.message": error?.message || "Failed" });
        return "failed";
    }
}

/**
 * Creates a run document, takes the global lock and starts `body` in the
 * background. Resolves with the run document as soon as the job started.
 */
export async function launchRun({ kind, mode, trigger = "manual", scope = {}, previewRunId = null, budget = null, actor = {}, deadline = null }, body) {
    await markStaleRuns();
    const run = await DataRetentionRun.create({
        kind,
        mode,
        trigger,
        status: "running",
        scope: {
            allTenants: scope.allTenants !== false,
            tenantIds: scope.tenantIds || [],
            collections: scope.collections || [],
            options: scope.options || {},
        },
        previewRunId,
        budget,
        startedBy: { id: actor.id || null, name: actor.name || "", role: actor.role || "" },
        progress: { phase: "starting", message: "Starting…", percent: 0 },
    });

    const locked = await acquireLock(run._id, kind);
    if (!locked) {
        const lock = await currentLock();
        await DataRetentionRun.deleteOne({ _id: run._id });
        throw new RunBusyError(lock);
    }

    const ctx = new RunContext(run.toObject(), { deadline });
    const heartbeat = setInterval(async () => {
        try {
            const ok = await renewLock(run._id);
            if (!ok) ctx.lockLost = true;
        } catch (error) {
            console.error("[Data retention] heartbeat failed:", error?.message || error);
        }
    }, HEARTBEAT_MS);
    heartbeat.unref?.();

    // background - never awaited by the caller
    (async () => {
        try {
            await executeWithContext(ctx, body);
        } finally {
            clearInterval(heartbeat);
            await releaseLock(run._id).catch((error) => console.error("[Data retention] lock release failed:", error?.message || error));
        }
    })();

    return run.toObject();
}

/**
 * Child run (used by auto mode): shares the parent's lock, has its own
 * history entry. Runs synchronously inside the parent job.
 */
export async function runChild(parentCtx, { kind, mode, scope = {}, budget = null }, body) {
    const run = await DataRetentionRun.create({
        kind,
        mode,
        trigger: parentCtx.trigger,
        status: "running",
        parentRunId: parentCtx.id,
        scope: {
            allTenants: scope.allTenants !== false,
            tenantIds: scope.tenantIds || [],
            collections: scope.collections || [],
            options: scope.options || {},
        },
        budget,
        startedBy: parentCtx.run.startedBy,
        progress: { phase: "starting", message: "Starting…", percent: 0 },
    });
    const ctx = new RunContext(run.toObject(), { parent: parentCtx, deadline: parentCtx.deadline });
    const status = await executeWithContext(ctx, body);
    return { runId: run._id, kind, status };
}

export async function requestCancel(runId) {
    const result = await DataRetentionRun.updateOne({ _id: runId, status: "running" }, { $set: { cancelRequested: true } });
    // children of an auto run stop with their parent
    await DataRetentionRun.updateMany({ parentRunId: runId, status: "running" }, { $set: { cancelRequested: true } });
    return result.matchedCount === 1;
}

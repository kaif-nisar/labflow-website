/* ==========================================================================
   Job registry + auto mode
   ========================================================================== */
import { DataRetentionRun } from "../../models/dataRetention.model.js";
import { runActivityTrim } from "./activityLogs.js";
import { runBookingRetention } from "./bookingRetention.js";
import { runCompact, runEnsureIndexes } from "./indexes.js";
import { runLisCleanup } from "./lisData.js";
import { runOrphanCleanup } from "./orphans.js";
import { RunCancelledError, ensureSettings, launchRun, runChild } from "./runner.js";
import { runStorageAnalysis } from "./storage.js";

/** Auto mode: the enabled modules one after another under one lock. */
export async function runAuto(ctx) {
    const settings = await ensureSettings();
    const auto = settings?.autoMode || {};
    const modules = auto.modules || {};
    const plan = [
        modules.bookings !== false && {
            kind: "bookings",
            label: "Booking retention",
            scope: { allTenants: true, collections: ["bookings"], options: { maxBookings: auto.maxBookingsPerRun || 25000 } },
            body: runBookingRetention,
        },
        modules.orphans !== false && { kind: "orphans", label: "Orphan data", scope: { allTenants: true }, body: runOrphanCleanup },
        modules.lisData !== false && { kind: "lisData", label: "LIS raw data", scope: { allTenants: true }, body: runLisCleanup },
        // opt-in (not part of the booking rules)
        modules.activityLogs === true && { kind: "activityLogs", label: "Activity logs", scope: { allTenants: true }, body: runActivityTrim },
        modules.compact === true && { kind: "compact", label: "Compact (return free space to disk)", scope: { allTenants: true, collections: [] }, body: runCompact },
    ].filter(Boolean);

    const steps = [];
    for (let i = 0; i < plan.length; i += 1) {
        const step = plan[i];
        await ctx.checkpoint();
        if (ctx.timeUp()) {
            steps.push({ kind: step.kind, label: step.label, status: "skipped", reason: "Time limit reached" });
            continue;
        }
        await ctx.progress({ phase: step.kind, message: `Step ${i + 1}/${plan.length}: ${step.label}`, processed: i, total: plan.length }, { force: true });
        const result = await runChild(ctx, { kind: step.kind, mode: "execute", scope: step.scope }, step.body);
        steps.push({ ...result, label: step.label });
        await ctx.save({ steps });
        if (result.status === "cancelled") throw new RunCancelledError();
    }

    const children = await DataRetentionRun.find({ parentRunId: ctx.id }).select("kind status summary").lean();
    const bytes = children.reduce((a, c) => a + (Number(c.summary?.bytes) || Number(c.summary?.reclaimedBytes) || 0), 0);
    await ctx.save({
        steps,
        summary: {
            steps: children.map((c) => ({
                kind: c.kind,
                status: c.status,
                bytes: Number(c.summary?.bytes) || Number(c.summary?.reclaimedBytes) || 0,
                processed: Number(c.summary?.processed ?? c.summary?.deleted ?? c.summary?.entriesRemoved) || 0,
            })),
            bytes,
        },
    });
    await ctx.progress({ phase: "done", message: `Auto cleanup finished (${steps.length} step(s))`, processed: plan.length, total: plan.length }, { force: true });
}

export const JOBS = Object.freeze({
    bookings: runBookingRetention,
    orphans: runOrphanCleanup,
    lisData: runLisCleanup,
    activityLogs: runActivityTrim,
    compact: runCompact,
    indexes: runEnsureIndexes,
    analyze: runStorageAnalysis,
    auto: runAuto,
});

export async function startJob({ kind, mode, trigger = "manual", scope = {}, previewRunId = null, budget = null, actor = {} }) {
    const body = JOBS[kind];
    if (!body) throw Object.assign(new Error(`Unknown job: ${kind}`), { statusCode: 400 });
    let deadline = null;
    if (kind === "auto") {
        const settings = await ensureSettings();
        deadline = new Date(Date.now() + (settings?.autoMode?.maxMinutesPerRun || 150) * 60 * 1000);
    }
    return launchRun({ kind, mode, trigger, scope, previewRunId, budget, actor, deadline }, body);
}

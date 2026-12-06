/* ==========================================================================
   Auto mode scheduler
   --------------------------------------------------------------------------
   Every 10 minutes: if auto mode is ON and the India time is inside the
   configured window and today's run has not happened yet, one process
   claims today's slot atomically and starts the auto cleanup in the
   background. Set DATA_RETENTION_AUTO=off on a machine (for example a local
   development PC that points at the production database) to never start
   auto runs from it.
   ========================================================================== */
import cron from "node-cron";
import mongoose from "mongoose";
import { DataRetentionSettings } from "../../models/dataRetention.model.js";
import { startJob } from "./jobs.js";
import { RunBusyError, ensureSettings, markStaleRuns } from "./runner.js";

const TIME_ZONE = "Asia/Kolkata";
let initialized = false;

export function indiaClock(date = new Date()) {
    const parts = Object.fromEntries(
        new Intl.DateTimeFormat("en-CA", {
            timeZone: TIME_ZONE,
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            hourCycle: "h23",
        }).formatToParts(date).map((p) => [p.type, p.value])
    );
    return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) % 24 };
}

export function insideWindow(hour, start, end) {
    const s = Number(start);
    const e = Number(end);
    if (!Number.isFinite(s) || !Number.isFinite(e) || s === e) return false;
    return s < e ? hour >= s && hour < e : hour >= s || hour < e;
}

export function autoModeDisabledHere() {
    return /^(off|false|0|no)$/i.test(String(process.env.DATA_RETENTION_AUTO || "").trim());
}

/** One scheduler tick (exported for tests). */
export async function schedulerTick(now = new Date()) {
    if (mongoose.connection.readyState !== 1) return { started: false, reason: "db" };
    await markStaleRuns();
    if (autoModeDisabledHere()) return { started: false, reason: "disabled-here" };
    const settings = await ensureSettings();
    const auto = settings?.autoMode;
    if (!auto?.enabled) return { started: false, reason: "off" };
    const { day, hour } = indiaClock(now);
    if (auto.lastRunDay === day) return { started: false, reason: "done-today" };
    if (!insideWindow(hour, auto.windowStartHour, auto.windowEndHour)) return { started: false, reason: "outside-window" };

    const previousDay = auto.lastRunDay || "";
    const claimed = await DataRetentionSettings.findOneAndUpdate(
        { _id: "global", "autoMode.enabled": true, "autoMode.lastRunDay": previousDay || { $in: ["", null] } },
        { $set: { "autoMode.lastRunDay": day, "autoMode.lastRunAt": now } },
        { new: true }
    ).lean();
    if (!claimed) return { started: false, reason: "claimed-elsewhere" };

    try {
        const run = await startJob({
            kind: "auto",
            mode: "execute",
            trigger: "auto",
            scope: { allTenants: true },
            actor: { name: "Auto mode", role: "system" },
        });
        await DataRetentionSettings.updateOne({ _id: "global" }, { $set: { "autoMode.lastRunId": run._id } });
        console.log(`[Data retention] auto cleanup started (run ${run._id})`);
        return { started: true, runId: run._id };
    } catch (error) {
        // a manual job is running: give the slot back so a later tick retries
        await DataRetentionSettings.updateOne(
            { _id: "global", "autoMode.lastRunDay": day },
            { $set: { "autoMode.lastRunDay": previousDay } }
        );
        if (!(error instanceof RunBusyError)) console.error("[Data retention] auto cleanup could not start:", error?.message || error);
        return { started: false, reason: error instanceof RunBusyError ? "busy" : "error" };
    }
}

export function initDataRetentionScheduler() {
    if (initialized) return;
    initialized = true;
    cron.schedule("*/10 * * * *", () => {
        schedulerTick().catch((error) => console.error("[Data retention] scheduler tick failed:", error?.message || error));
    });
    const startup = setTimeout(() => {
        markStaleRuns().catch(() => {});
    }, 20 * 1000);
    startup.unref?.();
    console.log(`[Data retention] scheduler ready${autoModeDisabledHere() ? " (auto runs disabled on this machine by DATA_RETENTION_AUTO)" : ""}`);
}

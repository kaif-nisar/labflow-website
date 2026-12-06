import mongoose, { Schema } from "mongoose";

/* --------------------------------------------------------------------------
   Settings (one document, _id "global")
   -------------------------------------------------------------------------- */
const actorSchema = new Schema(
    {
        id: { type: Schema.Types.ObjectId, default: null },
        name: { type: String, default: "" },
        role: { type: String, default: "" },
    },
    { _id: false }
);

const autoModeSchema = new Schema(
    {
        enabled: { type: Boolean, default: false },
        // India time window in which the nightly run may start
        windowStartHour: { type: Number, default: 2, min: 0, max: 23 },
        windowEndHour: { type: Number, default: 6, min: 1, max: 24 },
        modules: {
            bookings: { type: Boolean, default: true },
            orphans: { type: Boolean, default: true },
            lisData: { type: Boolean, default: true },
            // not part of the booking rules: trims login / action history, so opt-in
            activityLogs: { type: Boolean, default: false },
            compact: { type: Boolean, default: false },
        },
        maxBookingsPerRun: { type: Number, default: 25000, min: 100, max: 200000 },
        maxMinutesPerRun: { type: Number, default: 150, min: 10, max: 360 },
        lastRunDay: { type: String, default: "" }, // YYYY-MM-DD (India) of the last auto run
        lastRunAt: { type: Date, default: null },
        lastRunId: { type: Schema.Types.ObjectId, default: null },
        changedBy: { type: actorSchema, default: () => ({}) },
        changedAt: { type: Date, default: null },
    },
    { _id: false }
);

const settingsSchema = new Schema(
    {
        _id: { type: String, default: "global" },
        autoMode: { type: autoModeSchema, default: () => ({}) },
        activityLogs: {
            keepMonths: { type: Number, default: 2, min: 1, max: 24 },
            maxEntriesPerUser: { type: Number, default: 25000, min: 5000, max: 40000 },
        },
        // lease so only one cleanup runs at a time across every server / process
        lock: {
            runId: { type: Schema.Types.ObjectId, default: null },
            kind: { type: String, default: "" },
            owner: { type: String, default: "" },
            acquiredAt: { type: Date, default: null },
            expiresAt: { type: Date, default: null },
        },
    },
    { timestamps: true, collection: "dataretentionsettings", minimize: false }
);

/* --------------------------------------------------------------------------
   Runs (preview / execute history, progress, results)
   -------------------------------------------------------------------------- */
export const RUN_KINDS = Object.freeze(["bookings", "orphans", "lisData", "activityLogs", "compact", "indexes", "analyze", "auto"]);
export const RUN_STATUSES = Object.freeze(["running", "completed", "failed", "cancelled", "interrupted"]);

const runSchema = new Schema(
    {
        kind: { type: String, enum: RUN_KINDS, required: true },
        mode: { type: String, enum: ["preview", "execute"], required: true },
        trigger: { type: String, enum: ["manual", "auto"], default: "manual" },
        status: { type: String, enum: RUN_STATUSES, default: "running" },
        scope: {
            allTenants: { type: Boolean, default: true },
            tenantIds: { type: [Schema.Types.ObjectId], default: [] },
            collections: { type: [String], default: [] },
            options: { type: Schema.Types.Mixed, default: {} },
        },
        previewRunId: { type: Schema.Types.ObjectId, default: null },
        parentRunId: { type: Schema.Types.ObjectId, default: null },
        budget: { type: Schema.Types.Mixed, default: null },
        startedBy: { type: actorSchema, default: () => ({}) },
        startedAt: { type: Date, default: Date.now },
        finishedAt: { type: Date, default: null },
        heartbeatAt: { type: Date, default: Date.now },
        cancelRequested: { type: Boolean, default: false },
        progress: { type: Schema.Types.Mixed, default: {} },
        summary: { type: Schema.Types.Mixed, default: {} },
        perTenant: { type: [Schema.Types.Mixed], default: [] },
        samples: { type: Schema.Types.Mixed, default: {} },
        warnings: { type: [String], default: [] },
        issues: { type: [{ at: Date, message: String, tenantId: String, _id: false }], default: [] },
        steps: { type: [Schema.Types.Mixed], default: [] },
    },
    { timestamps: true, collection: "dataretentionruns", minimize: false }
);
runSchema.index({ createdAt: -1 });
runSchema.index({ kind: 1, mode: 1, status: 1, createdAt: -1 });
runSchema.index({ status: 1, heartbeatAt: 1 });

/* --------------------------------------------------------------------------
   Audit log: which bookings a preview classified / an execute run deleted.
   Execute logs are kept ~13 months, preview logs 7 days (expireAt TTL).
   -------------------------------------------------------------------------- */
const logSchema = new Schema(
    {
        runId: { type: Schema.Types.ObjectId, required: true },
        kind: { type: String, default: "bookings" },
        mode: { type: String, default: "execute" },
        tenantId: { type: Schema.Types.ObjectId, default: null },
        tenantName: { type: String, default: "" },
        items: {
            type: [
                {
                    bookingId: String,
                    createdAt: Date,
                    status: String,
                    category: String,
                    eligible: Boolean,
                    reason: String,
                    _id: false,
                },
            ],
            default: [],
        },
        counts: { type: Schema.Types.Mixed, default: {} },
        bytes: { type: Number, default: 0 },
        expireAt: { type: Date, required: true },
    },
    { timestamps: true, collection: "dataretentionlogs", minimize: false }
);
logSchema.index({ runId: 1, _id: 1 });
logSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export const DataRetentionSettings = mongoose.model("DataRetentionSettings", settingsSchema);
export const DataRetentionRun = mongoose.model("DataRetentionRun", runSchema);
export const DataRetentionLog = mongoose.model("DataRetentionLog", logSchema);

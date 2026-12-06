/* ==========================================================================
   Activity log trimming (users / staff / super admin "activities" arrays)
   --------------------------------------------------------------------------
   Every login and action is pushed into an array inside the user document.
   Some documents are already >12 MB: they are read on every authenticated
   request and MongoDB refuses to grow a document past 16 MB (after which
   every update of that user - including wallet / booking updates that also
   log an activity - would fail).

   Entries older than `keepMonths` (default 2, same as bookings) are removed
   and each document keeps at most `maxEntriesPerUser` newest entries.
   Both updates are single-document atomic operations, so activity logged
   at the same moment is never lost.
   ========================================================================== */
import { User } from "../../models/user.model.js";
import { Staff } from "../../models/staff.model.js";
import { SuperAdmin } from "../../models/superAdmin.model.js";
import { DataRetentionLog } from "../../models/dataRetention.model.js";
import { ensureSettings } from "./runner.js";
import { getDb, sleep } from "./db.js";
import { DAY_MS, shiftMonthsUTC } from "./policy.js";
import { tenantNameMap } from "./tenants.js";

export const MAX_DOCUMENT_BYTES = 16 * 1024 * 1024;

export const ACTIVITY_LIMITS = Object.freeze({
    keepMonths: { min: 1, max: 24, default: 2 },
    maxEntriesPerUser: { min: 5000, max: 40000, default: 25000 },
});

export function activityCollections() {
    return [
        { label: "Users / staff", collection: User.collection.collectionName },
        { label: "Super admin staff (legacy)", collection: Staff.collection.collectionName },
        { label: "Super admins", collection: SuperAdmin.collection.collectionName },
    ];
}

const clamp = (value, { min, max, default: fallback }) => {
    const n = Math.round(Number(value));
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
};

export async function activitySettings(overrides = {}) {
    const settings = await ensureSettings();
    return {
        keepMonths: clamp(overrides.keepMonths ?? settings?.activityLogs?.keepMonths, ACTIVITY_LIMITS.keepMonths),
        maxEntriesPerUser: clamp(overrides.maxEntriesPerUser ?? settings?.activityLogs?.maxEntriesPerUser, ACTIVITY_LIMITS.maxEntriesPerUser),
    };
}

const NUMERIC_TYPES = ["double", "long", "int", "decimal"];

/** Aggregation condition: activity entry older than the cutoff (date or ms number). */
function isOldExpr(cutoff) {
    return {
        $or: [
            { $and: [{ $eq: [{ $type: "$$a.timestamp" }, "date"] }, { $lt: ["$$a.timestamp", cutoff] }] },
            { $and: [{ $in: [{ $type: "$$a.timestamp" }, NUMERIC_TYPES] }, { $lt: ["$$a.timestamp", cutoff.getTime()] }] },
        ],
    };
}

async function scanCollection(db, collection, cutoff) {
    const activities = { $cond: [{ $isArray: "$activities" }, "$activities", []] };
    return db.collection(collection).aggregate([
        { $match: { "activities.0": { $exists: true } } },
        {
            $project: {
                tenantId: 1,
                role: 1,
                fullName: 1,
                username: 1,
                total: { $size: activities },
                old: { $size: { $filter: { input: activities, as: "a", cond: isOldExpr(cutoff) } } },
                docBytes: { $bsonSize: "$$ROOT" },
            },
        },
        { $sort: { docBytes: -1 } },
    ], { allowDiskUse: true }).toArray();
}

async function docSize(db, collection, _id) {
    const [row] = await db.collection(collection).aggregate([
        { $match: { _id } },
        { $project: { size: { $bsonSize: "$$ROOT" }, total: { $size: { $cond: [{ $isArray: "$activities" }, "$activities", []] } } } },
    ]).toArray();
    return { size: row?.size || 0, total: row?.total || 0 };
}

export async function runActivityTrim(ctx) {
    const db = getDb();
    const execute = ctx.isExecute;
    const now = new Date(ctx.run.startedAt || Date.now());
    const { keepMonths, maxEntriesPerUser } = await activitySettings(ctx.options || {});
    const cutoff = new Date(shiftMonthsUTC(now, -keepMonths).getTime() - DAY_MS);
    const summary = {
        mode: ctx.mode,
        keepMonths,
        maxEntriesPerUser,
        cutoff,
        documents: 0,
        documentsTrimmed: 0,
        entriesRemoved: 0,
        bytes: 0,
        largestBefore: 0,
        largestAfter: 0,
        collections: [],
        stoppedReason: "",
    };
    const perUser = [];
    const tenantTotals = new Map();
    const targets = activityCollections();
    let processed = 0;

    for (const target of targets) {
        await ctx.checkpoint();
        let rows = [];
        try {
            rows = await scanCollection(db, target.collection, cutoff);
        } catch (error) {
            await ctx.issue(`${target.collection}: ${error?.message || error}`);
            continue;
        }
        const colSummary = { collection: target.collection, label: target.label, documents: rows.length, trimmed: 0, entriesRemoved: 0, bytes: 0 };
        summary.collections.push(colSummary);
        summary.documents += rows.length;
        for (const row of rows) {
            await ctx.checkpoint();
            summary.largestBefore = Math.max(summary.largestBefore, row.docBytes);
            const remainingAfterAge = row.total - row.old;
            const overCap = Math.max(0, remainingAfterAge - maxEntriesPerUser);
            const removeCount = row.old + overCap;
            if (!removeCount) {
                summary.largestAfter = Math.max(summary.largestAfter, row.docBytes);
                continue;
            }
            let freed;
            let removed;
            let after = row.docBytes;
            if (execute) {
                if (row.old) {
                    await db.collection(target.collection).updateOne(
                        { _id: row._id },
                        { $pull: { activities: { $or: [{ timestamp: { $lt: cutoff } }, { timestamp: { $lt: cutoff.getTime() } }] } } }
                    );
                }
                const mid = await docSize(db, target.collection, row._id);
                if (mid.total > maxEntriesPerUser) {
                    await db.collection(target.collection).updateOne(
                        { _id: row._id },
                        { $push: { activities: { $each: [], $slice: -maxEntriesPerUser } } }
                    );
                }
                const end = await docSize(db, target.collection, row._id);
                after = end.size;
                freed = Math.max(0, row.docBytes - end.size);
                removed = Math.max(0, row.total - end.total);
            } else {
                removed = removeCount;
                freed = row.total ? Math.round(row.docBytes * 0.97 * (removeCount / row.total)) : 0;
                after = Math.max(0, row.docBytes - freed);
            }
            summary.largestAfter = Math.max(summary.largestAfter, after);
            summary.documentsTrimmed += 1;
            summary.entriesRemoved += removed;
            summary.bytes += freed;
            colSummary.trimmed += 1;
            colSummary.entriesRemoved += removed;
            colSummary.bytes += freed;
            if (perUser.length < 100) {
                perUser.push({
                    collection: target.collection,
                    userId: String(row._id),
                    name: String(row.fullName || row.username || "").slice(0, 80),
                    role: row.role || "",
                    tenantId: row.tenantId ? String(row.tenantId) : "",
                    entriesBefore: row.total,
                    entriesRemoved: removed,
                    bytesBefore: row.docBytes,
                    bytesAfter: after,
                    percentOfLimitBefore: Math.round((row.docBytes / MAX_DOCUMENT_BYTES) * 1000) / 10,
                });
            }
            const key = row.tenantId ? String(row.tenantId) : "";
            if (!tenantTotals.has(key)) tenantTotals.set(key, { docs: 0, bytes: 0, entries: 0 });
            const t = tenantTotals.get(key);
            t.docs += 1;
            t.bytes += freed;
            t.entries += removed;
            processed += 1;
            await ctx.progress({ phase: execute ? "trimming" : "analysing", message: `${target.label}: ${colSummary.trimmed} document(s) trimmed`, processed, total: processed });
            if (execute) await sleep(40);
        }
    }

    const names = await tenantNameMap(db, [...tenantTotals.keys()].filter(Boolean));
    const perTenant = [...tenantTotals.entries()].map(([key, v]) => ({
        tenantId: key,
        tenantName: key ? names.get(key)?.name || key : "No tenant (super admin side)",
        ...v,
    })).sort((a, b) => b.bytes - a.bytes);
    await ctx.save({ summary, perTenant, samples: { users: perUser } });
    if (execute && summary.entriesRemoved) {
        await DataRetentionLog.create({
            runId: ctx.id,
            kind: "activityLogs",
            mode: "execute",
            tenantName: "activities",
            items: [],
            counts: { activities: summary.entriesRemoved, documents: summary.documentsTrimmed },
            bytes: summary.bytes,
            expireAt: new Date(Date.now() + 400 * DAY_MS),
        }).catch(() => {});
    }
    await ctx.progress({
        phase: "done",
        message: execute
            ? `Done: ${summary.entriesRemoved} old activity entries removed from ${summary.documentsTrimmed} document(s)`
            : `Preview ready: ${summary.entriesRemoved} activity entries can be removed from ${summary.documentsTrimmed} document(s)`,
        processed,
        total: processed,
    }, { force: true });
}

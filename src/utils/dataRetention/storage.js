/* ==========================================================================
   Storage analytics
   --------------------------------------------------------------------------
   overview()           fast numbers for the dashboard (db / disk / per
                        collection / booking ages / largest user documents)
   runStorageAnalysis   background job: logical size per tenant and
                        collection (reads every document once - use it at
                        quiet times; the result is cached in the run history)
   ========================================================================== */
import { getDb, getMaintenanceDb, sleep } from "./db.js";
import { BOOKINGS_COLLECTION } from "./collections.js";
import { CANCELLED_STATUSES, CANCELLED_STATUS_VARIANTS, CATEGORY, candidateCutoff } from "./policy.js";
import { MAX_DOCUMENT_BYTES, activityCollections } from "./activityLogs.js";
import { tenantNameMap } from "./tenants.js";

async function safeCommand(db, command) {
    try {
        return await db.command(command);
    } catch {
        return null;
    }
}

async function safeAdmin(db, command) {
    try {
        return await db.admin().command(command);
    } catch {
        return null;
    }
}

export async function collectionStats(db = getDb()) {
    const list = (await db.listCollections({}, { nameOnly: false }).toArray())
        .filter((c) => c.type !== "view" && !c.name.startsWith("system."));
    const rows = [];
    for (const c of list) {
        try {
            const [row] = await db.collection(c.name).aggregate([{ $collStats: { storageStats: {} } }]).toArray();
            const s = row?.storageStats || {};
            rows.push({
                name: c.name,
                count: Number(s.count) || 0,
                size: Number(s.size) || 0,
                storageSize: Number(s.storageSize) || 0,
                indexSize: Number(s.totalIndexSize) || 0,
                freeStorageSize: Number(s.freeStorageSize) || 0,
                avgObjSize: Number(s.avgObjSize) || 0,
                indexes: Number(s.nindexes) || 0,
            });
        } catch (error) {
            rows.push({ name: c.name, error: error?.message || String(error) });
        }
    }
    return rows.sort((a, b) => (b.storageSize + b.indexSize || 0) - (a.storageSize + a.indexSize || 0));
}

export async function bookingAges(db = getDb(), now = new Date()) {
    const col = db.collection(BOOKINGS_COLLECTION);
    const twoMonths = candidateCutoff(CATEGORY.NORMAL, now);
    const twelveMonths = candidateCutoff(CATEGORY.DOCUMENTED, now);
    const [total, recent, middle, old, missingDate, cancelled] = await Promise.all([
        col.estimatedDocumentCount(),
        col.countDocuments({ createdAt: { $gte: twoMonths } }),
        col.countDocuments({ createdAt: { $lt: twoMonths, $gte: twelveMonths } }),
        col.countDocuments({ createdAt: { $lt: twelveMonths } }),
        col.countDocuments({ createdAt: null }),
        col.countDocuments({ status: { $in: CANCELLED_STATUS_VARIANTS } }),
    ]);
    const oldest = await col.find({ createdAt: { $ne: null } }, { projection: { createdAt: 1 }, sort: { createdAt: 1 }, limit: 1 }).toArray();
    return { total, recent, twoToTwelveMonths: middle, olderThanTwelveMonths: old, missingDate, cancelled, oldest: oldest[0]?.createdAt || null };
}

/** Bookings per tenant split by age (one pass over the bookings collection). */
export async function tenantBookingTable(db = getDb(), now = new Date()) {
    const twoMonths = candidateCutoff(CATEGORY.NORMAL, now);
    const twelveMonths = candidateCutoff(CATEGORY.DOCUMENTED, now);
    const rows = await db.collection(BOOKINGS_COLLECTION).aggregate([
        {
            $group: {
                _id: "$tenantId",
                total: { $sum: 1 },
                recent: { $sum: { $cond: [{ $gte: ["$createdAt", twoMonths] }, 1, 0] } },
                middle: { $sum: { $cond: [{ $and: [{ $lt: ["$createdAt", twoMonths] }, { $gte: ["$createdAt", twelveMonths] }] }, 1, 0] } },
                old: { $sum: { $cond: [{ $and: [{ $lt: ["$createdAt", twelveMonths] }, { $ne: [{ $type: "$createdAt" }, "missing"] }, { $ne: ["$createdAt", null] }] }, 1, 0] } },
                cancelled: { $sum: { $cond: [{ $in: [{ $toLower: { $ifNull: ["$status", ""] } }, CANCELLED_STATUSES] }, 1, 0] } },
                oldest: { $min: "$createdAt" },
            },
        },
        { $sort: { total: -1 } },
    ], { allowDiskUse: true }).toArray();
    const names = await tenantNameMap(db, rows.map((r) => r._id).filter(Boolean));
    return rows.map((r) => ({
        tenantId: r._id ? String(r._id) : "",
        tenantName: r._id ? names.get(String(r._id))?.name || String(r._id) : "No tenant",
        tenantExists: r._id ? Boolean(names.get(String(r._id))?.exists) : false,
        total: r.total,
        recent: r.recent,
        twoToTwelveMonths: r.middle,
        olderThanTwelveMonths: r.old,
        cancelled: r.cancelled,
        oldest: r.oldest || null,
    }));
}

/** The largest documents of the user collections vs the 16 MB document limit. */
export async function largestUserDocuments(db = getDb(), limit = 8) {
    const out = [];
    for (const target of activityCollections()) {
        try {
            const rows = await db.collection(target.collection).aggregate([
                {
                    $project: {
                        role: 1,
                        fullName: 1,
                        username: 1,
                        tenantId: 1,
                        size: { $bsonSize: "$$ROOT" },
                        activities: { $size: { $cond: [{ $isArray: "$activities" }, "$activities", []] } },
                        oldestActivity: { $min: "$activities.timestamp" },
                    },
                },
                { $sort: { size: -1 } },
                { $limit: limit },
            ]).toArray();
            rows.forEach((r) => out.push({
                collection: target.collection,
                userId: String(r._id),
                name: String(r.fullName || r.username || "").slice(0, 80),
                role: r.role || "",
                tenantId: r.tenantId ? String(r.tenantId) : "",
                size: r.size,
                activities: r.activities,
                oldestActivity: r.oldestActivity || null,
                percentOfLimit: Math.round((r.size / MAX_DOCUMENT_BYTES) * 1000) / 10,
            }));
        } catch {
            // collection may not exist
        }
    }
    return out.sort((a, b) => b.size - a.size).slice(0, limit);
}

export async function serverInfo(db = getDb()) {
    const [build, hello, status, host] = await Promise.all([
        safeAdmin(db, { buildInfo: 1 }),
        safeAdmin(db, { hello: 1 }),
        safeAdmin(db, { serverStatus: 1, repl: 0, metrics: 0, locks: 0 }),
        safeAdmin(db, { hostInfo: 1 }),
    ]);
    const cache = status?.wiredTiger?.cache || {};
    return {
        version: build?.version || "",
        replicaSet: hello?.setName || "",
        transactions: Boolean(hello?.setName || hello?.msg === "isdbgrid"),
        uptimeSeconds: Number(status?.uptime) || 0,
        connections: status?.connections ? { current: status.connections.current, available: status.connections.available } : null,
        ramBytes: host?.system?.memSizeMB ? host.system.memSizeMB * 1048576 : 0,
        cpuCores: host?.system?.numCores || 0,
        cacheMaxBytes: Number(cache["maximum bytes configured"]) || 0,
        cacheUsedBytes: Number(cache["bytes currently in the cache"]) || 0,
    };
}

export async function overview(db = getDb()) {
    const now = new Date();
    const [stats, server, collections, ages, tenants, largest] = await Promise.all([
        safeCommand(db, { dbStats: 1, scale: 1 }),
        serverInfo(db),
        collectionStats(db),
        bookingAges(db, now),
        tenantBookingTable(db, now),
        largestUserDocuments(db),
    ]);
    const reusable = collections.reduce((a, c) => a + (c.freeStorageSize || 0), 0);
    return {
        generatedAt: now,
        database: stats
            ? {
                name: db.databaseName,
                dataSize: Number(stats.dataSize) || 0,
                storageSize: Number(stats.storageSize) || 0,
                indexSize: Number(stats.indexSize) || 0,
                totalSize: Number(stats.totalSize) || (Number(stats.storageSize) || 0) + (Number(stats.indexSize) || 0),
                objects: Number(stats.objects) || 0,
                collections: Number(stats.collections) || collections.length,
                reusableBytes: reusable,
                fsUsedSize: Number(stats.fsUsedSize) || 0,
                fsTotalSize: Number(stats.fsTotalSize) || 0,
            }
            : null,
        server,
        collections,
        bookings: ages,
        tenants,
        largestUserDocuments: largest,
    };
}

/* --------------------------------------------------- per tenant analysis */

const NO_TENANT = "";

/** kind "analyze": logical bytes per tenant and collection. */
export async function runStorageAnalysis(ctx) {
    const db = getDb();
    const maintenance = await getMaintenanceDb();
    const collections = await collectionStats(db);
    const names = collections.filter((c) => !c.error && c.count > 0).map((c) => c.name)
        .filter((n) => !n.startsWith("dataretention"));
    const ratio = new Map(collections.map((c) => [c.name, c.size ? c.storageSize / c.size : 1]));
    const tenantMap = new Map(); // tenantId -> { bytes, docs, diskBytes, collections: { name: { docs, bytes } } }
    const add = (tenantKey, collection, docs, bytes) => {
        const key = tenantKey || NO_TENANT;
        if (!tenantMap.has(key)) tenantMap.set(key, { docs: 0, bytes: 0, diskBytes: 0, collections: {} });
        const t = tenantMap.get(key);
        t.docs += docs;
        t.bytes += bytes;
        t.diskBytes += Math.round(bytes * (ratio.get(collection) || 1));
        if (!t.collections[collection]) t.collections[collection] = { docs: 0, bytes: 0 };
        t.collections[collection].docs += docs;
        t.collections[collection].bytes += bytes;
    };

    for (let i = 0; i < names.length; i += 1) {
        await ctx.checkpoint();
        const name = names[i];
        await ctx.progress({ phase: "analysing", message: `Measuring ${name} (${i + 1}/${names.length})…`, processed: i, total: names.length }, { force: true });
        const col = maintenance.collection(name);
        let pipeline;
        if (name === "bookedtestsvalues") {
            pipeline = [
                { $project: { BookingId: 1, size: { $bsonSize: "$$ROOT" } } },
                { $lookup: { from: BOOKINGS_COLLECTION, localField: "BookingId", foreignField: "_id", as: "b", pipeline: [{ $project: { tenantId: 1 } }] } },
                { $group: { _id: { $first: "$b.tenantId" }, docs: { $sum: 1 }, bytes: { $sum: "$size" } } },
            ];
        } else if (name === "customizations" || name === "offline_reports") {
            pipeline = [
                { $project: { tenantId: 1, reportId: 1, size: { $bsonSize: "$$ROOT" } } },
                { $lookup: { from: "reports", localField: "reportId", foreignField: "_id", as: "r", pipeline: [{ $project: { tenantId: 1 } }] } },
                { $group: { _id: { $ifNull: ["$tenantId", { $first: "$r.tenantId" }] }, docs: { $sum: 1 }, bytes: { $sum: "$size" } } },
            ];
        } else {
            const hasTenant = await col.findOne({ tenantId: { $exists: true } }, { projection: { _id: 1 } }).catch(() => null);
            pipeline = hasTenant
                ? [{ $group: { _id: "$tenantId", docs: { $sum: 1 }, bytes: { $sum: { $bsonSize: "$$ROOT" } } } }]
                : [{ $group: { _id: null, docs: { $sum: 1 }, bytes: { $sum: { $bsonSize: "$$ROOT" } } } }];
        }
        try {
            const rows = await col.aggregate(pipeline, { allowDiskUse: true }).toArray();
            rows.forEach((row) => {
                const key = row._id && /^[0-9a-f]{24}$/i.test(String(row._id)) ? String(row._id) : NO_TENANT;
                add(key, name, row.docs || 0, row.bytes || 0);
            });
        } catch (error) {
            await ctx.issue(`${name}: ${error?.message || error}`);
        }
        await sleep(100);
    }

    const tenantNames = await tenantNameMap(db, [...tenantMap.keys()].filter(Boolean));
    const perTenant = [...tenantMap.entries()].map(([key, v]) => {
        const top = Object.entries(v.collections).sort((a, b) => b[1].bytes - a[1].bytes);
        return {
            tenantId: key,
            tenantName: key ? tenantNames.get(key)?.name || key : "Shared / no tenant",
            tenantExists: key ? Boolean(tenantNames.get(key)?.exists) : false,
            docs: v.docs,
            bytes: v.bytes,
            diskBytes: v.diskBytes,
            collections: Object.fromEntries(top),
            topCollection: top[0]?.[0] || "",
        };
    }).sort((a, b) => b.bytes - a.bytes);
    const totalBytes = perTenant.reduce((a, t) => a + t.bytes, 0);
    await ctx.save({
        perTenant,
        summary: {
            analysedAt: new Date(),
            collections: names.length,
            tenants: perTenant.filter((t) => t.tenantId).length,
            totalBytes,
            totalDiskBytes: perTenant.reduce((a, t) => a + t.diskBytes, 0),
        },
    });
    await ctx.progress({ phase: "done", message: `Measured ${names.length} collections`, processed: names.length, total: names.length }, { force: true });
}

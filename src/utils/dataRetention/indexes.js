/* ==========================================================================
   Index health + compaction
   --------------------------------------------------------------------------
   - ensureRequiredIndexes: creates the indexes the cleanup lookups need
     (never drops anything).
   - indexReport: every collection's indexes with size, usage since the last
     server restart, and "redundant" flags (an index whose keys are the exact
     beginning of another index adds write cost and memory but no new query
     support). Only redundant indexes that are NOT defined in the code can be
     dropped - schema indexes would be re-created by Mongoose on restart.
     Unique, TTL, partial, sparse, text / geo / hashed and _id indexes are
     never dropped.
   - compactCollection: returns free space inside a collection file to the
     disk (MongoDB has no reIndex on replica sets; compact rebuilds the
     collection and its indexes in place without blocking reads/writes).
   ========================================================================== */
import mongoose from "mongoose";
import { REQUIRED_INDEXES } from "./collections.js";
import { collectionExists, getDb, getMaintenanceDb } from "./db.js";

const keyEntries = (key) => Object.entries(key || {}).map(([field, dir]) => [field, typeof dir === "number" ? dir : String(dir)]);
export const keyId = (key) => JSON.stringify(keyEntries(key));

function isPrefix(shorter, longer) {
    const a = keyEntries(shorter);
    const b = keyEntries(longer);
    if (a.length > b.length) return false;
    return a.every(([field, dir], i) => b[i][0] === field && b[i][1] === dir);
}

const isSpecialIndex = (ix) => keyEntries(ix.key).some(([, dir]) => typeof dir !== "number");

function isProtectedIndex(ix) {
    return (
        ix.name === "_id_" ||
        ix.unique === true ||
        ix.expireAfterSeconds !== undefined ||
        Boolean(ix.partialFilterExpression) ||
        ix.sparse === true ||
        Boolean(ix.collation) ||
        Boolean(ix.wildcardProjection) ||
        isSpecialIndex(ix)
    );
}

/** Full-coverage index (usable as the "longer" side of a redundancy). */
const coversAllDocs = (ix) => !ix.partialFilterExpression && ix.sparse !== true && !ix.collation && !isSpecialIndex(ix);

/** collection name -> Set(keyId) of indexes declared in Mongoose schemas. */
export function schemaIndexMap() {
    const map = new Map();
    mongoose.modelNames().forEach((modelName) => {
        try {
            const model = mongoose.model(modelName);
            const collection = model.collection?.collectionName;
            if (!collection) return;
            if (!map.has(collection)) map.set(collection, new Set());
            model.schema.indexes().forEach(([fields]) => map.get(collection).add(keyId(fields)));
        } catch {
            // ignore models that cannot be inspected
        }
    });
    return map;
}

/** Creates the lookup indexes the cleanup relies on when missing. */
export async function ensureRequiredIndexes(db = getDb()) {
    const created = [];
    for (const { collection, key } of REQUIRED_INDEXES) {
        if (!(await collectionExists(db, collection))) continue;
        const existing = await db.collection(collection).indexes();
        if (existing.some((ix) => coversAllDocs(ix) && isPrefix(key, ix.key))) continue;
        await db.collection(collection).createIndex(key);
        created.push(`${collection} ${JSON.stringify(key)}`);
    }
    return { created };
}

async function storageStats(collection) {
    try {
        const [row] = await collection.aggregate([{ $collStats: { storageStats: {} } }]).toArray();
        return row?.storageStats || {};
    } catch {
        return {};
    }
}

async function usageStats(collection) {
    const map = new Map();
    try {
        const rows = await collection.aggregate([{ $indexStats: {} }]).toArray();
        rows.forEach((row) => map.set(row.name, { ops: Number(row.accesses?.ops) || 0, since: row.accesses?.since || null }));
    } catch {
        // $indexStats needs extra privileges on some servers
    }
    return map;
}

/** Index report for every collection (or the given names). */
export async function indexReport(db = getDb(), { names = null } = {}) {
    const schemaMap = schemaIndexMap();
    let collections = (await db.listCollections({}, { nameOnly: false }).toArray())
        .filter((c) => c.type !== "view" && !c.name.startsWith("system."))
        .map((c) => c.name);
    if (Array.isArray(names) && names.length) collections = collections.filter((n) => names.includes(n));

    const report = [];
    for (const name of collections.sort()) {
        const collection = db.collection(name);
        const [indexes, stats, usage] = await Promise.all([collection.indexes(), storageStats(collection), usageStats(collection)]);
        const declared = schemaMap.get(name) || new Set();
        const rows = indexes.map((ix) => ({
            name: ix.name,
            key: ix.key,
            unique: ix.unique === true,
            sparse: ix.sparse === true,
            partial: Boolean(ix.partialFilterExpression),
            ttl: ix.expireAfterSeconds !== undefined ? ix.expireAfterSeconds : null,
            special: isSpecialIndex(ix),
            size: Number(stats.indexSizes?.[ix.name]) || 0,
            ops: usage.get(ix.name)?.ops ?? null,
            since: usage.get(ix.name)?.since ?? null,
            inSchema: declared.has(keyId(ix.key)),
            protected: isProtectedIndex(ix),
            redundantOf: null,
            droppable: false,
        }));
        rows.forEach((row, i) => {
            if (row.protected) return;
            const original = indexes[i];
            const cover = indexes.find((other, j) => {
                if (j === i || !coversAllDocs(other)) return false;
                if (!isPrefix(original.key, other.key)) return false;
                const otherLonger = keyEntries(other.key).length > keyEntries(original.key).length;
                // exact duplicate: keep the unique one / the first one
                return otherLonger || other.unique === true || j < i;
            });
            if (cover) {
                row.redundantOf = cover.name;
                row.droppable = !row.inSchema;
            }
        });
        const redundantBytes = rows.filter((r) => r.redundantOf).reduce((a, r) => a + r.size, 0);
        report.push({
            collection: name,
            count: Number(stats.count) || 0,
            totalIndexSize: Number(stats.totalIndexSize) || 0,
            storageSize: Number(stats.storageSize) || 0,
            freeStorageSize: Number(stats.freeStorageSize) || 0,
            indexes: rows,
            redundantCount: rows.filter((r) => r.redundantOf).length,
            redundantBytes,
        });
    }

    const missing = [];
    for (const { collection, key } of REQUIRED_INDEXES) {
        const entry = report.find((r) => r.collection === collection);
        if (!entry) continue;
        const ok = entry.indexes.some((ix) => !ix.partial && !ix.sparse && !ix.special && isPrefix(key, ix.key));
        if (!ok) missing.push({ collection, key });
    }
    return { collections: report, missing };
}

/** Drops one redundant, non-schema index after re-validating it. */
export async function dropRedundantIndex(db, collectionName, indexName) {
    const { collections } = await indexReport(db, { names: [collectionName] });
    const row = collections[0]?.indexes.find((ix) => ix.name === indexName);
    if (!row) throw Object.assign(new Error("Index not found"), { statusCode: 404 });
    if (!row.redundantOf) throw Object.assign(new Error("This index is not redundant - it was not dropped"), { statusCode: 400 });
    if (row.inSchema) throw Object.assign(new Error("This index is defined in the application code and would be re-created on restart - it was not dropped"), { statusCode: 400 });
    if (row.protected) throw Object.assign(new Error("Protected index (unique / TTL / partial / special) - it was not dropped"), { statusCode: 400 });
    // the covering index must still exist right now
    const current = await db.collection(collectionName).indexes();
    if (!current.some((ix) => ix.name === row.redundantOf)) {
        throw Object.assign(new Error("The covering index no longer exists - nothing was dropped"), { statusCode: 409 });
    }
    await db.collection(collectionName).dropIndex(indexName);
    return { dropped: indexName, coveredBy: row.redundantOf, freedBytes: row.size };
}

/** compact one collection; returns before/after storage numbers. */
export async function compactCollection(collectionName) {
    const db = getDb();
    const maintenance = await getMaintenanceDb();
    const before = await storageStats(db.collection(collectionName));
    let usedForce = false;
    try {
        await maintenance.command({ compact: collectionName });
    } catch (error) {
        // older servers refuse compact on a replica set primary without force
        if (/force/i.test(String(error?.message || ""))) {
            usedForce = true;
            await maintenance.command({ compact: collectionName, force: true });
        } else {
            throw error;
        }
    }
    const after = await storageStats(db.collection(collectionName));
    const totalBefore = (Number(before.storageSize) || 0) + (Number(before.totalIndexSize) || 0);
    const totalAfter = (Number(after.storageSize) || 0) + (Number(after.totalIndexSize) || 0);
    return {
        collection: collectionName,
        before: { storageSize: Number(before.storageSize) || 0, indexSize: Number(before.totalIndexSize) || 0, free: Number(before.freeStorageSize) || 0 },
        after: { storageSize: Number(after.storageSize) || 0, indexSize: Number(after.totalIndexSize) || 0, free: Number(after.freeStorageSize) || 0 },
        reclaimedBytes: Math.max(0, totalBefore - totalAfter),
        usedForce,
    };
}

/** Collections worth compacting: reusable space above the thresholds. */
export async function compactCandidates(db = getDb(), { minFreeBytes = 64 * 1048576, minFreeRatio = 0.2 } = {}) {
    const names = (await db.listCollections({}, { nameOnly: false }).toArray())
        .filter((c) => c.type !== "view" && !c.name.startsWith("system."))
        .map((c) => c.name);
    const out = [];
    for (const name of names) {
        const stats = await storageStats(db.collection(name));
        const free = Number(stats.freeStorageSize) || 0;
        const storage = Number(stats.storageSize) || 0;
        if (free >= minFreeBytes && storage > 0 && free / storage >= minFreeRatio) {
            out.push({ collection: name, freeStorageSize: free, storageSize: storage });
        }
    }
    return out.sort((a, b) => b.freeStorageSize - a.freeStorageSize);
}

/* -------------------------------------------------------------- run bodies */

/** kind "indexes": create missing lookup indexes. */
export async function runEnsureIndexes(ctx) {
    const db = getDb();
    await ctx.progress({ phase: "indexes", message: "Creating missing indexes…", processed: 0, total: 1 }, { force: true });
    const result = ctx.isExecute ? await ensureRequiredIndexes(db) : { created: [] };
    const report = await indexReport(db);
    await ctx.save({
        summary: {
            created: result.created,
            missing: report.missing,
            redundant: report.collections.flatMap((c) => c.indexes.filter((ix) => ix.redundantOf).map((ix) => ({ collection: c.collection, name: ix.name, size: ix.size, droppable: ix.droppable }))),
        },
    });
    await ctx.progress({ phase: "done", message: result.created.length ? `Created ${result.created.length} index(es)` : "All required indexes already exist", processed: 1, total: 1 }, { force: true });
}

/** kind "compact": compact the chosen (or all worthwhile) collections, one at a time. */
export async function runCompact(ctx) {
    const db = getDb();
    let names = Array.isArray(ctx.scope.collections) ? ctx.scope.collections.filter(Boolean) : [];
    if (!names.length) names = (await compactCandidates(db)).map((c) => c.collection);
    const results = [];
    let reclaimed = 0;
    let stoppedReason = "";
    await ctx.progress({ phase: "compact", message: names.length ? `Compacting ${names.length} collection(s)…` : "Nothing worth compacting", processed: 0, total: names.length }, { force: true });
    for (let i = 0; i < names.length; i += 1) {
        await ctx.checkpoint();
        if (ctx.timeUp()) {
            stoppedReason = "Time limit reached - the remaining collections are compacted in the next run";
            break;
        }
        const name = names[i];
        await ctx.progress({ message: `Compacting ${name} (${i + 1}/${names.length}) - this can take a few minutes…`, processed: i, total: names.length }, { force: true });
        if (!ctx.isExecute) {
            const stats = await storageStats(db.collection(name));
            results.push({ collection: name, reusableBytes: Number(stats.freeStorageSize) || 0 });
            continue;
        }
        try {
            const result = await compactCollection(name);
            results.push(result);
            reclaimed += result.reclaimedBytes;
        } catch (error) {
            results.push({ collection: name, error: error?.message || String(error) });
            await ctx.issue(`compact ${name} failed: ${error?.message || error}`);
        }
        await ctx.save({ summary: { collections: results, reclaimedBytes: reclaimed, mode: ctx.mode } });
    }
    await ctx.save({ summary: { collections: results, reclaimedBytes: reclaimed, mode: ctx.mode, stoppedReason } });
    await ctx.progress({ phase: "done", message: ctx.isExecute ? `Compaction finished` : "Preview ready", processed: names.length, total: names.length }, { force: true });
}

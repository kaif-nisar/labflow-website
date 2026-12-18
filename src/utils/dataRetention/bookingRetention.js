/* ==========================================================================
   Booking retention - the main cleanup
   --------------------------------------------------------------------------
   Per tenant (tenantId), oldest first:
     1. candidates = bookings created more than ~2 months ago
     2. for every candidate the documented-test evidence is loaded and
        policy.classifyBooking decides delete / keep
     3. preview  -> nothing is changed; counts + estimates + a full list of
                    decisions (downloadable) are stored
        execute  -> every batch is re-read, re-classified and deleted inside
                    ONE snapshot transaction. If any of those documents is
                    changed by a user meanwhile, MongoDB aborts the
                    transaction and the batch is re-checked from scratch.
                    A delete count that does not match what was decided
                    rolls the whole batch back.
   Cancelled bookings (full scope) go through the existing cancellation purge
   so barcodes / franchisee targets are handled exactly like the hourly purge.
   Execute runs are limited by the approved preview (per tenant) and, for
   auto mode, by a per-run maximum and a time window.
   ========================================================================== */
import { DataRetentionLog } from "../../models/dataRetention.model.js";
import { purgeCancelledBooking } from "../bookingCancellation.js";
import { CatalogResolver } from "./catalog.js";
import { BOOKINGS_COLLECTION, SCOPES, isFullScope, normalizeScope, relatedTargets } from "./collections.js";
import { averageSizes, getDb, measure, runInTransaction, sleep, supportsTransactions } from "./db.js";
import { buildEvidence, loadRawEvidence, prepareCatalog } from "./evidence.js";
import { ensureRequiredIndexes } from "./indexes.js";
import { CANCELLED_STATUSES, CATEGORY, DAY_MS, candidateCutoff, classifyBooking, isCancelledStatus } from "./policy.js";
import { RunCancelledError } from "./runner.js";
import { resolveScopeTenants } from "./tenants.js";
import { purgeExternalAttachmentsForBookings } from "../externalReports/retention.js";

const PREVIEW_BATCH = 200;
const EXECUTE_BATCH = 30;
const SAMPLE_LIMIT = 20;
const MAX_FAILED_BATCHES = 25;
const PREVIEW_LOG_DAYS = 7;
const EXECUTE_LOG_DAYS = 400;

export const CLASSIFY_PROJECTION = Object.freeze({
    _id: 1,
    bookingId: 1,
    tenantId: 1,
    status: 1,
    createdAt: 1,
    updatedAt: 1,
    "cancellation.purgeAt": 1,
    "cancellation.lockedAt": 1,
    "tableData.ids": 1,
    "tableData.testName": 1,
    "selectedItems.itemId": 1,
    "selectedItems.itemType": 1,
    "selectedItems.itemName": 1,
    "selectedItems.shortName": 1,
});

// keys of purgeCancelledBooking().deleted -> collection names
const PURGE_KEY_COLLECTION = Object.freeze({
    acceptedBarcodes: "acceptedbarcodes",
    resultValues: "bookedtestsvalues",
    reports: "reports",
    invoices: "invoices",
    conversations: "conversations",
    offlineReports: "offline_reports",
    qrLinks: "qrreportlinks",
    reportSettings: "customizations",
    notifications: "notifications",
    booking: BOOKINGS_COLLECTION,
});

class SafetyAbortError extends Error {
    constructor(message) {
        super(message);
        this.name = "SafetyAbortError";
    }
}

const CATEGORIES = Object.values(CATEGORY);

/** $in does not keep the order of `ids` (oldest first) - restore it. */
function inIdOrder(docs, ids) {
    const order = new Map(ids.map((id, i) => [String(id), i]));
    return docs.sort((a, b) => (order.get(String(a._id)) ?? 0) - (order.get(String(b._id)) ?? 0));
}
const zeroCategories = () => Object.fromEntries(CATEGORIES.map((c) => [c, 0]));
const HOLD_KEYS = ["age", "restoreWindow", "locked", "noDate", "evidenceError"];

function newTenantStats(tenant) {
    return {
        tenantId: tenant.key,
        tenantName: tenant.name,
        tenantExists: tenant.exists,
        recent: 0,
        scanned: 0,
        eligible: zeroCategories(),
        protected: zeroCategories(),
        deleted: zeroCategories(),
        holds: Object.fromEntries(HOLD_KEYS.map((k) => [k, 0])),
        processed: 0,
        overBudget: 0,
        changedSinceCheck: 0,
        failedBatches: 0,
        collections: {},
        bytes: 0,
        budgetReached: false,
        skipped: "",
        durationMs: 0,
    };
}

function addCollection(target, name, docs, bytes) {
    if (!docs && !bytes) return;
    if (!target[name]) target[name] = { docs: 0, bytes: 0 };
    target[name].docs += Number(docs) || 0;
    target[name].bytes += Number(bytes) || 0;
}

function summarize(perTenant, meta) {
    const sum = {
        tenants: perTenant.length,
        recent: 0,
        scanned: 0,
        eligible: zeroCategories(),
        protected: zeroCategories(),
        deleted: zeroCategories(),
        holds: Object.fromEntries(HOLD_KEYS.map((k) => [k, 0])),
        processed: 0,
        overBudget: 0,
        changedSinceCheck: 0,
        failedBatches: 0,
        collections: {},
        bytes: 0,
    };
    perTenant.forEach((t) => {
        ["recent", "scanned", "processed", "overBudget", "changedSinceCheck", "failedBatches", "bytes"].forEach((k) => {
            sum[k] += Number(t[k]) || 0;
        });
        CATEGORIES.forEach((c) => {
            sum.eligible[c] += t.eligible[c] || 0;
            sum.protected[c] += t.protected[c] || 0;
            sum.deleted[c] += t.deleted?.[c] || 0;
        });
        HOLD_KEYS.forEach((k) => {
            sum.holds[k] += t.holds[k] || 0;
        });
        Object.entries(t.collections).forEach(([name, v]) => addCollection(sum.collections, name, v.docs, v.bytes));
    });
    sum.eligibleTotal = Object.values(sum.eligible).reduce((a, b) => a + b, 0);
    sum.protectedTotal = Object.values(sum.protected).reduce((a, b) => a + b, 0);
    return { ...sum, ...meta };
}

function makeBudget(ctx) {
    const caps = [ctx.budget?.total, ctx.options?.maxBookings]
        .filter((n) => n !== null && n !== undefined && Number.isFinite(Number(n)))
        .map(Number);
    const total = caps.length ? Math.max(0, Math.min(...caps)) : Infinity;
    const perTenant = ctx.budget?.perTenant || null;
    const used = new Map();
    let usedTotal = 0;
    return {
        left(key) {
            const totalLeft = total - usedTotal;
            const tenantLeft = perTenant ? Number(perTenant[key] || 0) - (used.get(key) || 0) : Infinity;
            return Math.max(0, Math.min(totalLeft, tenantLeft));
        },
        consume(key, n) {
            used.set(key, (used.get(key) || 0) + n);
            usedTotal += n;
        },
        exhausted() {
            return usedTotal >= total;
        },
        get limited() {
            return Number.isFinite(total) || Boolean(perTenant);
        },
    };
}

function decide(booking, raw, catalog, now) {
    if (isCancelledStatus(booking.status)) return classifyBooking(booking, {}, now);
    try {
        const evidence = buildEvidence(booking, catalog, raw.get(String(booking._id)));
        return classifyBooking(booking, evidence, now);
    } catch (error) {
        return classifyBooking(booking, { error: error?.message || "evidence error" }, now);
    }
}

function record(env, tenant, booking, decision) {
    const { stats, samples } = env;
    stats.scanned += 1;
    const bucket = decision.eligible ? "eligible" : "protected";
    stats[bucket][decision.category] = (stats[bucket][decision.category] || 0) + 1;
    if (!decision.eligible && decision.hold && stats.holds[decision.hold] !== undefined) stats.holds[decision.hold] += 1;
    if (!samples[bucket][decision.category]) samples[bucket][decision.category] = [];
    const list = samples[bucket][decision.category];
    if (list.length < SAMPLE_LIMIT) {
        list.push({
            bookingId: booking.bookingId,
            tenantName: tenant.name,
            createdAt: booking.createdAt || null,
            status: booking.status || "",
            reason: decision.reason,
        });
    }
}

const logItem = (booking, decision) => ({
    bookingId: String(booking.bookingId || booking._id),
    createdAt: booking.createdAt || null,
    status: String(booking.status || ""),
    category: decision.category,
    eligible: Boolean(decision.eligible),
    reason: String(decision.reason || "").slice(0, 300),
});

async function writeLog(ctx, tenant, items, { mode, counts = {}, bytes = 0 }) {
    if (!items.length) return;
    const days = mode === "execute" ? EXECUTE_LOG_DAYS : PREVIEW_LOG_DAYS;
    try {
        await DataRetentionLog.create({
            runId: ctx.id,
            kind: "bookings",
            mode,
            tenantId: tenant.id,
            tenantName: tenant.name,
            items,
            counts,
            bytes,
            expireAt: new Date(Date.now() + days * DAY_MS),
        });
    } catch (error) {
        await ctx.issue(`Audit log for ${tenant.name} not written: ${error?.message || error}`, tenant.key);
    }
}

/** Delete targets of a batch, with extra guards on the booking documents. */
function guardedTargets(batch, env) {
    return relatedTargets(batch, env.scope).map((target) => (
        target.collection === BOOKINGS_COLLECTION
            ? { ...target, filter: { ...target.filter, createdAt: { $lt: env.cutoff } } }
            : target
    ));
}

/* ------------------------------------------------------------------ preview */

async function previewChunk(db, catalog, tenant, ids, env) {
    const bookings = inIdOrder(await db.collection(BOOKINGS_COLLECTION)
        .find({ _id: { $in: ids }, tenantId: tenant.id }, { projection: CLASSIFY_PROJECTION })
        .toArray(), ids);
    const raw = await loadRawEvidence(db, bookings);
    await prepareCatalog(catalog, tenant.id, bookings, raw);
    const decided = bookings.map((booking) => ({ booking, decision: decide(booking, raw, catalog, env.now) }));
    decided.forEach((x) => record(env, tenant, x.booking, x.decision));

    const eligible = decided.filter((x) => x.decision.eligible);
    env.stats.processed += eligible.length;
    if (eligible.length) {
        const batch = {
            tenantId: tenant.id,
            bookings: eligible.map((x) => x.booking),
            reportIds: eligible.flatMap((x) => raw.get(String(x.booking._id))?.reportIds || []),
        };
        for (const target of guardedTargets(batch, env)) {
            const docs = target.collection === BOOKINGS_COLLECTION
                ? eligible.length
                : await db.collection(target.collection).countDocuments(target.filter);
            const bytes = Math.round(docs * (env.avg[target.collection] || 0));
            addCollection(env.stats.collections, target.collection, docs, bytes);
            env.stats.bytes += bytes;
        }
    }
    return decided;
}

/* ------------------------------------------------------------------ execute */

/**
 * Read + classify + delete one chunk. Runs inside a snapshot transaction
 * (session) - it must not have side effects outside the database because
 * the driver re-runs it after a write conflict.
 */
async function deleteChunk(db, catalog, tenant, ids, env, budgetLeft, session) {
    const options = session ? { session } : {};
    const fresh = inIdOrder(await db.collection(BOOKINGS_COLLECTION)
        .find({ _id: { $in: ids }, tenantId: tenant.id }, { projection: CLASSIFY_PROJECTION, ...options })
        .toArray(), ids);
    const raw = await loadRawEvidence(db, fresh, { session });
    await prepareCatalog(catalog, tenant.id, fresh, raw);
    const decided = fresh.map((booking) => ({ booking, decision: decide(booking, raw, catalog, env.now) }));
    // onlyCancelled: fallback for one cancelled booking - if it was restored
    // meanwhile it is left alone in this run
    const eligible = decided.filter((x) => x.decision.eligible && (!env.onlyCancelled || isCancelledStatus(x.booking.status)));

    const viaCancelPurge = env.full && !env.directCancelled
        ? eligible.filter((x) => isCancelledStatus(x.booking.status))
        : [];
    let direct = env.full && !env.directCancelled
        ? eligible.filter((x) => !isCancelledStatus(x.booking.status))
        : eligible;
    const overBudget = Math.max(0, direct.length - budgetLeft);
    direct = direct.slice(0, Math.max(0, budgetLeft));

    const out = {
        decided,
        deleted: direct,
        cancelledFull: viaCancelPurge.map((x) => ({ ...x, reportIds: raw.get(String(x.booking._id))?.reportIds || [] })),
        overBudget,
        counts: {},
        bytes: {},
    };
    if (!direct.length) return out;

    const batch = {
        tenantId: tenant.id,
        bookings: direct.map((x) => x.booking),
        reportIds: direct.flatMap((x) => raw.get(String(x.booking._id))?.reportIds || []),
    };
    for (const target of guardedTargets(batch, env)) {
        const size = await measure(db, target.collection, target.filter, { session });
        if (!size.docs) continue;
        const result = await db.collection(target.collection).deleteMany(target.filter, options);
        out.counts[target.collection] = result.deletedCount;
        out.bytes[target.collection] = Math.round(size.bytes * Math.min(1, result.deletedCount / size.docs));
    }
    if (env.full && (out.counts[BOOKINGS_COLLECTION] || 0) !== direct.length) {
        throw new SafetyAbortError(
            `Expected to delete ${direct.length} booking(s), the guarded delete matched ${out.counts[BOOKINGS_COLLECTION] || 0} - batch rolled back, nothing deleted`
        );
    }
    return out;
}

/**
 * Same as deleteChunk for servers without transactions (standalone mongod):
 * each booking is deleted first with a guard on updatedAt (skipped when a
 * user changed it after the check), its data only afterwards.
 */
async function deleteChunkWithoutTransaction(db, catalog, tenant, ids, env, budgetLeft) {
    const fresh = inIdOrder(await db.collection(BOOKINGS_COLLECTION)
        .find({ _id: { $in: ids }, tenantId: tenant.id }, { projection: CLASSIFY_PROJECTION })
        .toArray(), ids);
    const raw = await loadRawEvidence(db, fresh);
    await prepareCatalog(catalog, tenant.id, fresh, raw);
    const decided = fresh.map((booking) => ({ booking, decision: decide(booking, raw, catalog, env.now) }));
    const eligible = decided.filter((x) => x.decision.eligible && (!env.onlyCancelled || isCancelledStatus(x.booking.status)));
    const viaCancelPurge = env.full && !env.directCancelled ? eligible.filter((x) => isCancelledStatus(x.booking.status)) : [];
    let direct = env.full && !env.directCancelled ? eligible.filter((x) => !isCancelledStatus(x.booking.status)) : eligible;
    const overBudget = Math.max(0, direct.length - budgetLeft);
    direct = direct.slice(0, Math.max(0, budgetLeft));
    const out = {
        decided,
        deleted: [],
        cancelledFull: viaCancelPurge.map((x) => ({ ...x, reportIds: raw.get(String(x.booking._id))?.reportIds || [] })),
        overBudget,
        changed: 0,
        counts: {},
        bytes: {},
    };
    if (!direct.length) return out;

    let confirmed = direct;
    if (env.full) {
        confirmed = [];
        for (const x of direct) {
            const b = x.booking;
            const filter = { _id: b._id, tenantId: tenant.id, createdAt: { $lt: env.cutoff }, updatedAt: b.updatedAt ?? null };
            const size = await measure(db, BOOKINGS_COLLECTION, filter);
            const result = await db.collection(BOOKINGS_COLLECTION).deleteOne(filter);
            if (result.deletedCount === 1) {
                confirmed.push(x);
                out.counts[BOOKINGS_COLLECTION] = (out.counts[BOOKINGS_COLLECTION] || 0) + 1;
                out.bytes[BOOKINGS_COLLECTION] = (out.bytes[BOOKINGS_COLLECTION] || 0) + size.bytes;
            } else {
                out.changed += 1;
            }
        }
    }
    out.deleted = confirmed;
    if (!confirmed.length) return out;
    const batch = {
        tenantId: tenant.id,
        bookings: confirmed.map((x) => x.booking),
        reportIds: confirmed.flatMap((x) => raw.get(String(x.booking._id))?.reportIds || []),
    };
    for (const target of guardedTargets(batch, env)) {
        if (target.collection === BOOKINGS_COLLECTION) continue;
        const size = await measure(db, target.collection, target.filter);
        if (!size.docs) continue;
        const result = await db.collection(target.collection).deleteMany(target.filter);
        out.counts[target.collection] = (out.counts[target.collection] || 0) + result.deletedCount;
        out.bytes[target.collection] = (out.bytes[target.collection] || 0) + Math.round(size.bytes * Math.min(1, result.deletedCount / size.docs));
    }
    return out;
}

/** Full purge of one eligible cancelled booking via the cancellation module. */
async function purgeCancelled(db, catalog, tenant, item, env) {
    const batch = { tenantId: tenant.id, bookings: [item.booking], reportIds: item.reportIds || [] };
    const measured = [];
    for (const target of guardedTargets(batch, env)) {
        const size = await measure(db, target.collection, target.filter);
        if (size.docs) measured.push({ target, size });
    }
    const result = await purgeCancelledBooking({ booking: item.booking, expectExpired: true });
    if (!result) {
        // Two kinds of cancelled bookings the purge module can never claim:
        //  - purgeAt explicitly null (its expiry filter needs a date or no field)
        //  - an old capitalised status ("Cancelled"; it matches lower case only)
        // They are deleted through the generic path instead: re-read and
        // re-classified inside a transaction, and only while still cancelled.
        const purgeAtNull = Boolean(item.booking?.cancellation) && item.booking.cancellation.purgeAt === null;
        const legacyStatus = !CANCELLED_STATUSES.includes(String(item.booking?.status ?? ""));
        if (purgeAtNull || legacyStatus) {
            const fallbackEnv = { ...env, directCancelled: true, onlyCancelled: true };
            const fallback = env.useTxn
                ? await runInTransaction((session) => deleteChunk(db, catalog, tenant, [item.booking._id], fallbackEnv, 1, session))
                : await deleteChunkWithoutTransaction(db, catalog, tenant, [item.booking._id], fallbackEnv, 1);
            if (fallback.deleted.length) return { counts: fallback.counts, bytes: fallback.bytes };
        }
        return null; // restored / handled by someone else meanwhile
    }
    // What actually disappeared (before minus after): the purge's own tally
    // misses records removed by its helpers (e.g. accepted barcodes).
    const counts = {};
    const bytes = {};
    for (const { target, size } of measured) {
        const remaining = await db.collection(target.collection).countDocuments(target.filter);
        const gone = Math.max(0, size.docs - remaining);
        if (!gone) continue;
        counts[target.collection] = (counts[target.collection] || 0) + gone;
        bytes[target.collection] = (bytes[target.collection] || 0) + Math.round(size.bytes * Math.min(1, gone / size.docs));
    }
    // anything the purge removed outside those filters is still counted
    Object.entries(result.deleted || {}).forEach(([key, n]) => {
        const collection = PURGE_KEY_COLLECTION[key] || key;
        if (counts[collection] === undefined && Number(n) > 0) counts[collection] = Number(n);
    });
    return { counts, bytes };
}

async function executeChunk(ctx, db, catalog, tenant, ids, env) {
    const budgetLeft = env.budget.left(tenant.key);
    const result = env.useTxn
        ? await runInTransaction((session) => deleteChunk(db, catalog, tenant, ids, env, budgetLeft, session))
        : await deleteChunkWithoutTransaction(db, catalog, tenant, ids, env, budgetLeft);

    // stats only from the committed attempt
    result.decided.forEach((x) => record(env, tenant, x.booking, x.decision));
    env.stats.overBudget += result.overBudget || 0;
    env.stats.changedSinceCheck += result.changed || 0;
    const deletedItems = result.deleted.map((x) => logItem(x.booking, x.decision));
    const logCounts = {};
    let logBytes = 0;
    const apply = (counts, bytes) => {
        Object.entries(counts).forEach(([name, docs]) => {
            addCollection(env.stats.collections, name, docs, bytes[name] || 0);
            logCounts[name] = (logCounts[name] || 0) + docs;
        });
        Object.values(bytes).forEach((b) => {
            env.stats.bytes += b;
            logBytes += b;
        });
    };
    apply(result.counts, result.bytes);
    if (result.deleted.length > 0 && isFullScope(env.scope)) {
        await purgeExternalAttachmentsForBookings({
            tenantId: tenant.id,
            bookingIds: result.deleted.map((x) => x.booking.bookingId).filter(Boolean),
            bookingObjectIds: result.deleted.map((x) => x.booking._id),
            reason: "booking_retention_purged",
        }).catch((err) =>
            ctx.issue(`${tenant.name}: external report storage purge warning - ${err?.message || err}`, tenant.key)
        );
    }
    env.stats.processed += result.deleted.length;
    result.deleted.forEach((x) => {
        env.stats.deleted[x.decision.category] = (env.stats.deleted[x.decision.category] || 0) + 1;
    });
    env.budget.consume(tenant.key, result.deleted.length);

    for (const item of result.cancelledFull) {
        if (env.budget.left(tenant.key) <= 0) {
            env.stats.overBudget += 1;
            continue;
        }
        try {
            const purged = await purgeCancelled(db, catalog, tenant, item, env);
            if (!purged) {
                env.stats.changedSinceCheck += 1;
                continue;
            }
            apply(purged.counts, purged.bytes);
            env.stats.processed += 1;
            env.stats.deleted[item.decision.category] = (env.stats.deleted[item.decision.category] || 0) + 1;
            env.budget.consume(tenant.key, 1);
            deletedItems.push(logItem(item.booking, item.decision));
        } catch (error) {
            await ctx.issue(`${tenant.name}: cancelled booking ${item.booking.bookingId} not purged - ${error?.message || error}`, tenant.key);
        }
    }
    await writeLog(ctx, tenant, deletedItems, { mode: "execute", counts: logCounts, bytes: logBytes });
}

/* --------------------------------------------------------------------- main */

export async function runBookingRetention(ctx) {
    const db = getDb();
    const execute = ctx.isExecute;
    const scope = normalizeScope(ctx.scope.collections);
    const full = isFullScope(scope);
    const now = new Date(ctx.run.startedAt || Date.now());
    const cutoff = candidateCutoff(CATEGORY.NORMAL, now);
    const useTxn = await supportsTransactions(db);
    const bookingsCol = db.collection(BOOKINGS_COLLECTION);

    if (execute) {
        await ctx.progress({ phase: "indexes", message: "Checking required indexes…" }, { force: true });
        const ensured = await ensureRequiredIndexes(db);
        if (ensured.created.length) await ctx.warn(`Created missing indexes: ${ensured.created.join(", ")}`);
        if (!useTxn) {
            await ctx.warn("This database server has no transaction support (standalone). Each booking is re-checked and deleted one by one instead.");
        }
    }

    const tenants = await resolveScopeTenants(db, ctx.scope);
    await ctx.progress({ phase: "counting", message: "Counting old bookings per tenant…", tenantsTotal: tenants.length }, { force: true });
    const candidateCounts = [];
    for (const tenant of tenants) {
        candidateCounts.push(await bookingsCol.countDocuments({ tenantId: tenant.id, createdAt: { $lt: cutoff } }));
    }
    const total = candidateCounts.reduce((a, b) => a + b, 0);
    const avg = execute ? {} : await averageSizes(db, [...new Set(SCOPES.flatMap((s) => s.collections))]);

    const catalog = new CatalogResolver(db);
    const samples = { eligible: {}, protected: {} };
    const perTenant = [];
    const budget = makeBudget(ctx);
    const meta = {
        mode: ctx.mode,
        scope,
        fullScope: full,
        cutoff,
        evaluatedAt: now,
        estimated: !execute,
        transactions: useTxn,
        budgetLimited: budget.limited,
        stoppedReason: "",
    };
    let processedCandidates = 0;
    let failedTotal = 0;
    let stoppedReason = "";

    const saveState = async (current = null) => {
        const list = current ? [...perTenant, current] : perTenant;
        await ctx.save({ perTenant: list, summary: summarize(list, { ...meta, stoppedReason }), samples });
    };

    for (let ti = 0; ti < tenants.length; ti += 1) {
        const tenant = tenants[ti];
        await ctx.checkpoint();
        if (ctx.timeUp()) {
            stoppedReason = "Time limit reached - the remaining bookings are handled in the next run";
            break;
        }
        if (execute && budget.exhausted()) {
            stoppedReason = "Approved / per-run limit reached - the remaining bookings are handled in the next run";
            break;
        }
        const stats = newTenantStats(tenant);
        const env = { now, cutoff, scope, full, useTxn, avg, stats, samples, budget, directCancelled: false };
        const started = Date.now();
        try {
            stats.recent = await bookingsCol.countDocuments({ tenantId: tenant.id, createdAt: { $gte: cutoff } });
            if (execute && budget.left(tenant.key) <= 0) {
                stats.skipped = candidateCounts[ti] ? "Nothing approved for this tenant in the preview" : "";
                processedCandidates += candidateCounts[ti];
            } else if (candidateCounts[ti] > 0) {
                const ids = (await bookingsCol
                    .find({ tenantId: tenant.id, createdAt: { $lt: cutoff } }, { projection: { _id: 1 } })
                    .sort({ createdAt: 1 })
                    .toArray()).map((d) => d._id);
                const batchSize = execute ? EXECUTE_BATCH : PREVIEW_BATCH;
                let batchNo = 0;
                for (let i = 0; i < ids.length; i += batchSize) {
                    await ctx.checkpoint();
                    if (ctx.timeUp()) {
                        stoppedReason = "Time limit reached - the remaining bookings are handled in the next run";
                        break;
                    }
                    if (execute && budget.left(tenant.key) <= 0) {
                        stats.budgetReached = true;
                        break;
                    }
                    const chunk = ids.slice(i, i + batchSize);
                    try {
                        if (execute) {
                            await executeChunk(ctx, db, catalog, tenant, chunk, env);
                        } else {
                            const decided = await previewChunk(db, catalog, tenant, chunk, env);
                            await writeLog(ctx, tenant, decided.map((x) => logItem(x.booking, x.decision)), { mode: "preview" });
                        }
                    } catch (error) {
                        if (error instanceof RunCancelledError) throw error;
                        stats.failedBatches += 1;
                        failedTotal += 1;
                        await ctx.issue(`${tenant.name}: a batch of ${chunk.length} booking(s) was skipped - ${error?.message || error}`, tenant.key);
                        if (failedTotal >= MAX_FAILED_BATCHES) {
                            throw new Error(`Stopped for safety after ${failedTotal} failed batches - see the issues list`);
                        }
                    }
                    processedCandidates += chunk.length;
                    batchNo += 1;
                    await ctx.progress({
                        phase: execute ? "deleting" : "analysing",
                        message: `${tenant.name}: ${Math.min(i + batchSize, ids.length)} / ${ids.length} old bookings checked`,
                        processed: processedCandidates,
                        total,
                        currentTenant: tenant.name,
                        tenantsDone: ti,
                        tenantsTotal: tenants.length,
                    });
                    if (batchNo % 10 === 0) await saveState(stats);
                    await sleep(execute ? (ctx.trigger === "auto" ? 200 : 120) : 15);
                }
            }
        } finally {
            stats.durationMs = Date.now() - started;
            perTenant.push(stats);
            await saveState();
        }
        if (stoppedReason) break;
    }

    await saveState();
    const summary = summarize(perTenant, { ...meta, stoppedReason });
    await ctx.progress({
        phase: "done",
        message: execute
            ? `Done: ${summary.processed} booking(s) cleaned, ${summary.protectedTotal} protected`
            : `Preview ready: ${summary.eligibleTotal} deletable, ${summary.protectedTotal} protected`,
        processed: Math.max(processedCandidates, total),
        total,
        tenantsDone: perTenant.length,
    }, { force: true });
}

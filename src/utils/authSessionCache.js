/**
 * Short-lived, in-process cache of the documents the auth middleware loads on
 * every request (user + creator + tenant + tenant admin, or the super admin).
 *
 * Before: 4 queries (and a write) for every API call AND every portal JS/CSS/HTML
 * file. A page load fires dozens of requests, so the same four documents were
 * read dozens of times per second.
 *
 * Correctness rules:
 *  - Entries hold plain snapshots; every request gets its own fresh Mongoose
 *    document built from the snapshot, so a request can never change another
 *    request's req.user.
 *  - ANY write to users, tenants or super admins made through Mongoose empties the
 *    whole cache (hooks registered with registerAuthCacheInvalidation in the
 *    model files). Writes made with the raw driver must call
 *    invalidateAuthSessionCache() themselves (see app.js for the user-admin API).
 *  - Writes inside a transaction empty it again when the session ends, so data
 *    read between the write and the commit is not kept.
 *  - A load that started before an invalidation is never stored (generation check).
 *  - Entries expire after AUTH_SESSION_CACHE_TTL_MS (default 30 s) as a safety net
 *    for writes made by other processes. Set it to 0 to switch the cache off.
 *
 * The app runs as ONE process (PM2 fork mode). If it is ever run as several
 * processes, a sign-out in one process reaches the others only after the TTL.
 */
const parsedTtl = Number.parseInt(process.env.AUTH_SESSION_CACHE_TTL_MS ?? "30000", 10);
const TTL_MS = Number.isFinite(parsedTtl) && parsedTtl >= 0 ? parsedTtl : 30000;
const MAX_ENTRIES = 5000;

let generation = 0;
const entries = new Map();
const inflight = new Map();
const stats = { hits: 0, misses: 0, invalidations: 0 };

export const isAuthSessionCacheEnabled = () => TTL_MS > 0;

export function invalidateAuthSessionCache() {
    generation += 1;
    stats.invalidations += 1;
    entries.clear();
    inflight.clear();
}

export function getAuthSessionCacheStats() {
    return { ...stats, size: entries.size, ttlMs: TTL_MS };
}

/**
 * Returns the cached snapshot for `key`, or runs `loader` (which must resolve to
 * a plain snapshot or null). Concurrent misses for the same key share one load.
 */
export async function readThroughAuthSessionCache(key, loader) {
    if (!isAuthSessionCacheEnabled()) {
        return loader();
    }

    const now = Date.now();
    const hit = entries.get(key);
    if (hit && hit.expiresAt > now && hit.generation === generation) {
        stats.hits += 1;
        return hit.value;
    }

    const pending = inflight.get(key);
    if (pending && pending.generation === generation) {
        stats.hits += 1;
        return pending.promise;
    }

    stats.misses += 1;
    const startedGeneration = generation;
    const promise = (async () => {
        const value = await loader();
        if (value && startedGeneration === generation) {
            if (entries.size >= MAX_ENTRIES) entries.clear();
            entries.set(key, { value, expiresAt: Date.now() + TTL_MS, generation: startedGeneration });
        }
        return value;
    })();

    inflight.set(key, { promise, generation: startedGeneration });
    try {
        return await promise;
    } finally {
        if (inflight.get(key)?.promise === promise) inflight.delete(key);
    }
}

/**
 * Deep copy of a snapshot that keeps BSON values intact: ObjectId, Decimal128,
 * Binary and Buffer are immutable in practice and are shared; Dates are copied.
 */
export function cloneSnapshot(value) {
    if (value === null || typeof value !== "object") return value;
    if (value instanceof Date) return new Date(value.getTime());
    if (Array.isArray(value)) return value.map(cloneSnapshot);
    if (value._bsontype || Buffer.isBuffer(value)) return value;
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const copy = {};
    for (const key of Object.keys(value)) copy[key] = cloneSnapshot(value[key]);
    return copy;
}

// --------------------------------------------------------------------------
// Model hooks
// --------------------------------------------------------------------------

const QUERY_WRITES = [
    "updateOne",
    "updateMany",
    "findOneAndUpdate",
    "findOneAndReplace",
    "findOneAndDelete",
    "deleteOne",
    "deleteMany",
    "replaceOne",
];

// Fields that are never part of a cached session (or whose freshness no session
// check depends on): writes touching only these do not need to empty the cache.
// The activity log grows on almost every action, and Mongoose adds `updatedAt`
// to those updates by itself.
const SESSION_IRRELEVANT_PATHS = [/^activities(\.|$)/, /^updatedAt$/, /^createdAt$/];

const touchesOnlyIrrelevantPaths = (update) => {
    if (!update || typeof update !== "object" || Array.isArray(update)) return false;
    const paths = [];
    for (const [key, value] of Object.entries(update)) {
        if (key.startsWith("$")) {
            if (!value || typeof value !== "object") return false;
            paths.push(...Object.keys(value));
        } else {
            paths.push(key);
        }
    }
    return paths.length > 0 && paths.every((path) => SESSION_IRRELEVANT_PATHS.some((re) => re.test(path)));
};

const invalidateForSession = (session) => {
    invalidateAuthSessionCache();
    if (session && typeof session.inTransaction === "function" && session.inTransaction()) {
        // Committed data becomes visible after this hook: empty again once the
        // session ends, and once more shortly after in case it is never ended.
        if (typeof session.once === "function") session.once("ended", invalidateAuthSessionCache);
        setTimeout(invalidateAuthSessionCache, 2000).unref?.();
    }
};

/** Adds the invalidation hooks to a schema. Call before mongoose.model(). */
export function registerAuthCacheInvalidation(schema) {
    schema.post(QUERY_WRITES, { document: false, query: true }, function () {
        if (touchesOnlyIrrelevantPaths(this.getUpdate?.())) return;
        invalidateForSession(this.getOptions?.().session);
    });
    schema.post(["save", "deleteOne", "updateOne"], { document: true, query: false }, function () {
        invalidateForSession(typeof this.$session === "function" ? this.$session() : null);
    });
    schema.post("insertMany", function () {
        invalidateAuthSessionCache();
    });
    schema.post("bulkWrite", function () {
        invalidateAuthSessionCache();
    });
}

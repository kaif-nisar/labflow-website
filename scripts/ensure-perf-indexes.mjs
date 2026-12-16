#!/usr/bin/env node
/**
 * Creates the indexes added for the performance work (see PERF_REPORT.md).
 *
 * Mongoose also builds them automatically when the app starts (autoIndex is on),
 * so this script is for controlled roll-outs: run it before deploying the code,
 * watch it finish, and nothing has to be built during app start-up.
 *
 *   node scripts/ensure-perf-indexes.mjs            # dry run: shows what would be built
 *   node scripts/ensure-perf-indexes.mjs --apply    # builds the missing indexes
 *   MONGODB_URI=... node scripts/ensure-perf-indexes.mjs --apply
 *
 * Index builds on MongoDB 4.2+ only take an exclusive lock briefly at the start
 * and end, but they read the whole collection. The script prints each
 * collection's size first; build large ones outside working hours.
 */
import "dotenv/config";
import { MongoClient } from "mongodb";

const PERF_INDEXES = [
    {
        collection: "acceptedbarcodes",
        key: { bookingId: 1 },
        name: "bookingId_1",
        why: "All Cases $lookup on bookingId (was 50 collection scans per page)",
    },
];

const apply = process.argv.includes("--apply");
const uri = String(process.env.MONGODB_URI || "").trim();
if (!uri) {
    console.error("MONGODB_URI is not set.");
    process.exit(1);
}

const client = new MongoClient(uri);
try {
    await client.connect();
    const db = client.db();
    console.log(`Database: ${db.databaseName} (${apply ? "APPLY" : "dry run - pass --apply to build"})`);

    for (const spec of PERF_INDEXES) {
        const coll = db.collection(spec.collection);
        const [stats] = await coll
            .aggregate([{ $collStats: { storageStats: { scale: 1024 * 1024 } } }])
            .toArray()
            .catch(() => [null]);
        const count = stats?.storageStats?.count ?? (await coll.estimatedDocumentCount());
        const sizeMb = stats?.storageStats?.size ?? "?";
        const existing = await coll.indexes().catch(() => []);
        const same = existing.find((ix) => JSON.stringify(ix.key) === JSON.stringify(spec.key));

        const label = `${spec.collection} ${JSON.stringify(spec.key)}`;
        if (same) {
            console.log(`  ok       ${label} already exists as "${same.name}"`);
            continue;
        }
        console.log(`  missing  ${label} - ${count} docs, ${sizeMb} MB - ${spec.why}`);
        if (!apply) continue;

        const startedAt = Date.now();
        await coll.createIndex(spec.key, { name: spec.name });
        console.log(`  built    ${label} in ${Date.now() - startedAt} ms`);
    }
} finally {
    await client.close();
}

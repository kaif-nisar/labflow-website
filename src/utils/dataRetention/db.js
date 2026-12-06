/* ==========================================================================
   Database helpers for the retention engine
   ========================================================================== */
import mongoose from "mongoose";
import { MongoClient } from "mongodb";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function getDb() {
    const connection = mongoose.connection;
    if (!connection || connection.readyState !== 1 || !connection.db) {
        throw new Error("Database is not connected");
    }
    return connection.db;
}

let transactionSupport = null;

/** Replica set / sharded cluster => multi-document transactions are available. */
export async function supportsTransactions(db = getDb()) {
    if (transactionSupport !== null) return transactionSupport;
    try {
        const hello = await db.admin().command({ hello: 1 });
        transactionSupport = Boolean(hello?.setName || hello?.msg === "isdbgrid");
    } catch {
        transactionSupport = false;
    }
    return transactionSupport;
}

/** For tests: forget the cached answer. */
export function resetTransactionSupportCache() {
    transactionSupport = null;
}

/**
 * Runs work(session) inside a snapshot transaction (retried by the driver on
 * write conflicts - work must therefore be free of side effects outside the
 * database and must return its result). Without transaction support
 * work(null) runs once.
 */
export async function runInTransaction(work) {
    const db = getDb();
    if (!(await supportsTransactions(db))) return work(null);
    const session = mongoose.connection.getClient().startSession();
    try {
        let result;
        await session.withTransaction(
            async (activeSession) => {
                result = await work(activeSession);
            },
            {
                readConcern: { level: "snapshot" },
                writeConcern: { w: "majority" },
                readPreference: "primary",
            }
        );
        return result;
    } finally {
        await session.endSession().catch(() => {});
    }
}

let maintenanceClient = null;
let maintenanceClientPromise = null;

/**
 * A separate small connection without the app's 30 s socket timeout, for
 * long server-side commands (compact, full-collection size analysis).
 */
export async function getMaintenanceDb() {
    const db = getDb();
    if (!maintenanceClientPromise) {
        const uri = mongoose.connection._connectionString || process.env.MONGODB_URI;
        maintenanceClient = new MongoClient(uri, {
            maxPoolSize: 2,
            minPoolSize: 0,
            socketTimeoutMS: 0,
            serverSelectionTimeoutMS: 10000,
        });
        maintenanceClientPromise = maintenanceClient.connect().catch((error) => {
            maintenanceClientPromise = null;
            maintenanceClient = null;
            throw error;
        });
    }
    await maintenanceClientPromise;
    return maintenanceClient.db(db.databaseName);
}

export async function closeMaintenanceDb() {
    const client = maintenanceClient;
    maintenanceClient = null;
    maintenanceClientPromise = null;
    if (client) await client.close().catch(() => {});
}

/** Exact count + BSON bytes of the documents matching a filter. */
export async function measure(db, collectionName, filter, { session = null } = {}) {
    const rows = await db.collection(collectionName).aggregate(
        [
            { $match: filter },
            { $group: { _id: null, docs: { $sum: 1 }, bytes: { $sum: { $bsonSize: "$$ROOT" } } } },
        ],
        session ? { session } : {}
    ).toArray();
    return { docs: rows[0]?.docs || 0, bytes: rows[0]?.bytes || 0 };
}

export async function collectionExists(db, name) {
    const found = await db.listCollections({ name }, { nameOnly: true }).toArray();
    return found.length > 0;
}

/** Average document size per collection (for estimates in previews). */
export async function averageSizes(db, names) {
    const out = {};
    for (const name of names) {
        try {
            const [stats] = await db.collection(name).aggregate([{ $collStats: { storageStats: {} } }]).toArray();
            out[name] = Number(stats?.storageStats?.avgObjSize) || 0;
        } catch {
            out[name] = 0;
        }
    }
    return out;
}

export const formatBytes = (bytes) => {
    const value = Number(bytes) || 0;
    if (value >= 1073741824) return `${(value / 1073741824).toFixed(2)} GB`;
    if (value >= 1048576) return `${(value / 1048576).toFixed(1)} MB`;
    if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`;
    return `${value} B`;
};

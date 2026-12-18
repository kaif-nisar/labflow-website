/* ==========================================================================
   Orphan cleanup - records whose booking / report no longer exists
   --------------------------------------------------------------------------
   Older cleanups deleted bookings without their data, and PDF settings were
   saved by report id only, so a lot of unreachable data is left behind
   (results, reports, very large PDF/customization documents, ...).

   Same rules as bookings, applied to the record itself:
   - nothing younger than 2 months is touched (measured from the newest of
     createdAt / updatedAt / _id time);
   - documented content (report rows, documented result entries, documented
     PDFs) is kept 12 months unless every documented test is WIDAL;
   - the "missing parent" check is repeated right before deleting.
   ========================================================================== */
import mongoose from "mongoose";
import { DataRetentionLog } from "../../models/dataRetention.model.js";
import { CatalogResolver, idString } from "./catalog.js";
import { averageSizes, getDb, measure, sleep } from "./db.js";
import { DOCUMENTED_RESULT_IDS, REPORT_DOCUMENTED_ROWS } from "./evidence.js";
import { CATEGORY, DAY_MS, classifyBooking, toValidDate } from "./policy.js";
import { tenantNameMap } from "./tenants.js";
import { runExternalReportOrphanSweep } from "../externalReports/retention.js";

const PAGE = 500;
const SAMPLE_LIMIT = 20;
const HEX = /[0-9a-f]{24}/i;

const newest = (...values) => {
    const times = values.map((v) => toValidDate(v)).filter(Boolean).map((d) => d.getTime());
    return times.length ? new Date(Math.max(...times)) : null;
};

const nonEmpty = (value) => value !== null && value !== undefined && String(value).trim() !== "";

/* ------------------------------------------------------- parent existence */

async function existingBookingIds(db, values) {
    const list = [...new Set(values.filter(nonEmpty).map(String))];
    if (!list.length) return new Set();
    const rows = await db.collection("testbookings").find({ bookingId: { $in: list } }, { projection: { bookingId: 1 } }).toArray();
    const found = new Set(rows.map((r) => String(r.bookingId)));
    // a record that carries the booking's _id instead of its code still has a parent
    const hexes = list.filter((v) => !found.has(v) && /^[0-9a-f]{24}$/i.test(v));
    if (hexes.length) {
        const byId = await db.collection("testbookings")
            .find({ _id: { $in: hexes.map((h) => new mongoose.Types.ObjectId(h)) } }, { projection: { _id: 1 } })
            .toArray();
        byId.forEach((r) => found.add(String(r._id)));
    }
    return found;
}

async function existingBookingOids(db, values) {
    const list = values.filter(Boolean);
    if (!list.length) return new Set();
    const rows = await db.collection("testbookings").find({ _id: { $in: list } }, { projection: { _id: 1 } }).toArray();
    return new Set(rows.map((r) => String(r._id)));
}

async function existingReportIds(db, values) {
    const list = values.filter(Boolean);
    if (!list.length) return new Set();
    const rows = await db.collection("reports").find({ _id: { $in: list } }, { projection: { _id: 1 } }).toArray();
    return new Set(rows.map((r) => String(r._id)));
}

/* -------------------------------------------------------------- targets */

const byBookingId = (field, emptyIsOrphan) => async (db, docs) => {
    const read = (doc) => field.split(".").reduce((v, k) => (v ? v[k] : undefined), doc);
    const existing = await existingBookingIds(db, docs.map(read));
    return docs.filter((doc) => {
        const value = read(doc);
        if (!nonEmpty(value)) return emptyIsOrphan;
        return !existing.has(String(value));
    });
};

/**
 * Each target: how to page through it, which docs are orphans, and how a
 * single orphan is classified (pseudo booking + evidence -> policy).
 */
const TARGETS = [
    {
        key: "results",
        collection: "bookedtestsvalues",
        label: "Result values whose booking is gone",
        project: { BookingId: 1, createdAt: 1, updatedAt: 1, ids: DOCUMENTED_RESULT_IDS },
        link: (doc) => idString(doc.BookingId),
        tenantOf: () => "",
        async orphans(db, docs) {
            const existing = await existingBookingOids(db, docs.map((d) => d.BookingId));
            return docs.filter((doc) => !doc.BookingId || !existing.has(String(doc.BookingId)));
        },
        prefetch: (docs) => docs.flatMap((d) => (d.ids || []).map((x) => String(x ?? "").match(HEX)?.[0]).filter(Boolean)),
        evidence(doc, catalog) {
            const documentedTests = [];
            const unknownDocumented = [];
            (doc.ids || []).forEach((raw) => {
                const id = String(raw ?? "").match(HEX)?.[0];
                const test = id ? catalog.testById(id) : null;
                if (test) documentedTests.push(test);
                else unknownDocumented.push({ source: "result", detail: id || "documented entry without test id" });
            });
            return { documentedTests, unknownDocumented, unresolvedItems: [] };
        },
    },
    {
        key: "reports",
        collection: "reports",
        label: "Reports whose booking is gone",
        project: {
            bookingId: 1,
            tenantId: 1,
            createdAt: 1,
            updatedAt: 1,
            isdocumented: 1,
            names: { $cond: [{ $isArray: "$uniquetestArray" }, "$uniquetestArray", []] },
            docRows: REPORT_DOCUMENTED_ROWS,
        },
        link: (doc) => String(doc.bookingId || ""),
        tenantOf: (doc) => idString(doc.tenantId),
        orphans: byBookingId("bookingId", true),
        tenantsToLoad: (docs) => docs.map((d) => d.tenantId).filter(Boolean),
        evidence(doc, catalog) {
            const documented = new Map();
            catalog.testsByNames(doc.tenantId, doc.names || []).forEach((t) => {
                if (t.documented) documented.set(t.id, t);
            });
            const rows = Math.max(Number(doc.docRows) || 0, doc.isdocumented === true || doc.isdocumented === "true" ? 1 : 0);
            const unknownDocumented = rows > documented.size
                ? [{ source: "report", detail: `${rows - documented.size} documented row(s) not tied to a known test` }]
                : [];
            return { documentedTests: [...documented.values()], unknownDocumented, unresolvedItems: [] };
        },
    },
    {
        key: "pdf",
        collection: "customizations",
        label: "PDF / customization documents whose report is gone",
        project: { reportId: 1, bookingId: 1, tenantId: 1, createdAt: 1, updatedAt: 1, isdocumented: 1 },
        link: (doc) => idString(doc.reportId) || String(doc.bookingId || ""),
        tenantOf: (doc) => idString(doc.tenantId),
        async orphans(db, docs) {
            // A document linked to nothing at all (no report id, no booking id)
            // cannot be identified - it is kept, never treated as an orphan.
            const linked = docs.filter((d) => d.reportId || nonEmpty(d.bookingId));
            const reports = await existingReportIds(db, linked.map((d) => d.reportId));
            const candidates = linked.filter((d) => !d.reportId || !reports.has(String(d.reportId)));
            const bookings = await existingBookingIds(db, candidates.map((d) => d.bookingId));
            return candidates.filter((d) => !nonEmpty(d.bookingId) || !bookings.has(String(d.bookingId)));
        },
        evidence(doc) {
            const documented = doc.isdocumented === true || doc.isdocumented === "true";
            return {
                documentedTests: [],
                unknownDocumented: documented ? [{ source: "pdf", detail: "documented PDF (test not identifiable)" }] : [],
                unresolvedItems: [],
            };
        },
    },
    {
        key: "barcodes",
        collection: "acceptedbarcodes",
        label: "Sample barcode records whose booking is gone",
        project: { bookingId: 1, tenantId: 1, createdAt: 1, updatedAt: 1 },
        link: (doc) => String(doc.bookingId || ""),
        tenantOf: (doc) => idString(doc.tenantId),
        orphans: byBookingId("bookingId", true),
    },
    {
        key: "invoices",
        collection: "invoices",
        label: "Invoices whose booking is gone",
        project: { bookingId: 1, tenantId: 1, createdAt: 1, updatedAt: 1 },
        link: (doc) => String(doc.bookingId || ""),
        tenantOf: (doc) => idString(doc.tenantId),
        orphans: byBookingId("bookingId", false),
    },
    {
        key: "messages",
        collection: "conversations",
        label: "Booking messages whose booking is gone",
        project: { bookingId: 1, tenantId: 1, createdAt: 1, updatedAt: 1 },
        link: (doc) => String(doc.bookingId || ""),
        tenantOf: (doc) => idString(doc.tenantId),
        orphans: byBookingId("bookingId", false),
    },
    {
        key: "notifications",
        collection: "notifications",
        label: "Booking notifications whose booking is gone",
        project: { "relatedData.bookingId": 1, tenantId: 1, createdAt: 1, updatedAt: 1 },
        link: (doc) => String(doc.relatedData?.bookingId || ""),
        tenantOf: (doc) => idString(doc.tenantId),
        orphans: byBookingId("relatedData.bookingId", false),
    },
];

export const ORPHAN_TARGETS = Object.freeze(TARGETS.map(({ key, collection, label }) => ({ key, collection, label })));

function classifyOrphan(target, doc, catalog, now) {
    // pseudo booking: age from the newest timestamp of the record itself
    const pseudo = { _id: doc._id, createdAt: newest(doc.createdAt, doc.updatedAt) || undefined, status: "" };
    const evidence = target.evidence ? target.evidence(doc, catalog) : { documentedTests: [], unknownDocumented: [], unresolvedItems: [] };
    return classifyBooking(pseudo, evidence, now);
}

const zero = () => ({ [CATEGORY.NORMAL]: 0, [CATEGORY.WIDAL]: 0, [CATEGORY.DOCUMENTED]: 0, [CATEGORY.UNCERTAIN]: 0 });

export async function runOrphanCleanup(ctx) {
    const db = getDb();
    const execute = ctx.isExecute;
    const now = new Date(ctx.run.startedAt || Date.now());
    const wanted = Array.isArray(ctx.scope.collections) && ctx.scope.collections.length
        ? TARGETS.filter((t) => ctx.scope.collections.includes(t.key) || ctx.scope.collections.includes(t.collection))
        : TARGETS;
    const catalog = new CatalogResolver(db);
    const avg = execute ? {} : await averageSizes(db, wanted.map((t) => t.collection));
    const totals = await Promise.all(wanted.map((t) => db.collection(t.collection).estimatedDocumentCount().catch(() => 0)));
    const total = totals.reduce((a, b) => a + b, 0);
    const results = [];
    const tenantTotals = new Map();
    const samples = {};
    let processed = 0;
    // execute runs never delete more than the approved preview found
    const cap = Number.isFinite(Number(ctx.budget?.total)) ? Number(ctx.budget.total) : Infinity;
    let approvedUsed = 0;

    const save = async (stoppedReason = "") => {
        const names = await tenantNameMap(db, [...tenantTotals.keys()].filter((k) => /^[0-9a-f]{24}$/i.test(k)));
        const perTenant = [...tenantTotals.entries()].map(([key, v]) => ({
            tenantId: key,
            tenantName: key ? names.get(key)?.name || key : "No tenant on record",
            ...v,
        })).sort((a, b) => b.bytes - a.bytes);
        const summary = {
            mode: ctx.mode,
            estimated: !execute,
            evaluatedAt: now,
            targets: results,
            orphans: results.reduce((a, r) => a + r.orphans, 0),
            eligible: results.reduce((a, r) => a + r.eligible, 0),
            protected: results.reduce((a, r) => a + r.protectedTotal, 0),
            deleted: results.reduce((a, r) => a + r.deleted, 0),
            bytes: results.reduce((a, r) => a + r.bytes, 0),
            stoppedReason,
        };
        await ctx.save({ summary, perTenant, samples });
    };

    let stoppedReason = "";
    try {
        for (const target of wanted) {
            const row = {
                key: target.key,
                collection: target.collection,
                label: target.label,
                scanned: 0,
                orphans: 0,
                eligible: 0,
                protected: zero(),
                protectedTotal: 0,
                deleted: 0,
                bytes: 0,
            };
            results.push(row);
            samples[target.key] = { eligible: [], protected: [] };
            let lastId = null;
            for (;;) {
                await ctx.checkpoint();
                if (ctx.timeUp()) {
                    stoppedReason = "Time limit reached - the rest is handled in the next run";
                    break;
                }
                const match = lastId ? { _id: { $gt: lastId } } : {};
                const docs = await db.collection(target.collection).aggregate([
                    { $match: match },
                    { $sort: { _id: 1 } },
                    { $limit: PAGE },
                    { $project: target.project },
                ]).toArray();
                if (!docs.length) break;
                lastId = docs[docs.length - 1]._id;
                row.scanned += docs.length;
                processed += docs.length;

                const orphanDocs = await target.orphans(db, docs);
                if (orphanDocs.length) {
                    if (target.prefetch) await catalog.prefetchIds(target.prefetch(orphanDocs));
                    if (target.tenantsToLoad) {
                        for (const tid of new Set(target.tenantsToLoad(orphanDocs).map(String))) await catalog.loadTenantNames(tid);
                    }
                    const decided = orphanDocs.map((doc) => ({ doc, decision: classifyOrphan(target, doc, catalog, now) }));
                    row.orphans += decided.length;
                    let eligible = decided.filter((x) => x.decision.eligible);
                    decided.filter((x) => !x.decision.eligible).forEach((x) => {
                        row.protected[x.decision.category] = (row.protected[x.decision.category] || 0) + 1;
                        row.protectedTotal += 1;
                        if (samples[target.key].protected.length < SAMPLE_LIMIT) {
                            samples[target.key].protected.push({ link: target.link(x.doc), reason: x.decision.reason, createdAt: x.doc.createdAt || null });
                        }
                    });

                    if (eligible.length && execute) {
                        // repeat the parent check right before deleting
                        const stillOrphan = new Set((await target.orphans(db, eligible.map((x) => x.doc))).map((d) => String(d._id)));
                        eligible = eligible.filter((x) => stillOrphan.has(String(x.doc._id)));
                    }
                    const targetCap = ctx.budget?.perTarget ? Number(ctx.budget.perTarget[target.key] || 0) : Infinity;
                    const room = Math.max(0, Math.min(cap - approvedUsed, targetCap - row.eligible));
                    if (eligible.length > room) {
                        eligible = eligible.slice(0, room);
                        row.capped = true;
                    }
                    approvedUsed += eligible.length;
                    if (approvedUsed >= cap) stoppedReason = "Approved number of records reached - the rest is handled in the next run";
                    if (eligible.length) {
                        const ids = eligible.map((x) => x.doc._id);
                        let bytes;
                        let deleted = 0;
                        if (execute) {
                            const size = await measure(db, target.collection, { _id: { $in: ids } });
                            const result = await db.collection(target.collection).deleteMany({ _id: { $in: ids } });
                            deleted = result.deletedCount;
                            bytes = size.docs ? Math.round(size.bytes * Math.min(1, deleted / size.docs)) : 0;
                        } else {
                            bytes = Math.round(ids.length * (avg[target.collection] || 0));
                        }
                        row.eligible += eligible.length;
                        row.deleted += deleted;
                        row.bytes += bytes;
                        const perDoc = eligible.length ? bytes / eligible.length : 0;
                        eligible.forEach((x) => {
                            const key = target.tenantOf(x.doc) || "";
                            if (!tenantTotals.has(key)) tenantTotals.set(key, { docs: 0, bytes: 0, collections: {} });
                            const t = tenantTotals.get(key);
                            t.docs += 1;
                            t.bytes += perDoc;
                            if (!t.collections[target.collection]) t.collections[target.collection] = { docs: 0, bytes: 0 };
                            t.collections[target.collection].docs += 1;
                            t.collections[target.collection].bytes += perDoc;
                            if (samples[target.key].eligible.length < SAMPLE_LIMIT) {
                                samples[target.key].eligible.push({ link: target.link(x.doc), reason: x.decision.reason, createdAt: x.doc.createdAt || null });
                            }
                        });
                        await DataRetentionLog.create({
                            runId: ctx.id,
                            kind: "orphans",
                            mode: ctx.mode,
                            tenantId: null,
                            tenantName: target.collection,
                            items: eligible.map((x) => ({
                                bookingId: target.link(x.doc) || String(x.doc._id),
                                createdAt: x.doc.createdAt || null,
                                status: target.collection,
                                category: x.decision.category,
                                eligible: true,
                                reason: String(x.decision.reason || "").slice(0, 300),
                            })),
                            counts: { [target.collection]: execute ? deleted : eligible.length },
                            bytes,
                            expireAt: new Date(Date.now() + (execute ? 400 : 7) * DAY_MS),
                        }).catch((error) => ctx.issue(`orphan audit log not written: ${error?.message || error}`));
                    }
                }
                await ctx.progress({
                    phase: execute ? "deleting" : "analysing",
                    message: `${target.label}: ${row.scanned} checked, ${row.orphans} orphan(s)`,
                    processed,
                    total,
                });
                if (stoppedReason) break;
                if (row.capped && ctx.budget?.perTarget && row.eligible >= Number(ctx.budget.perTarget[target.key] || 0)) break;
                await sleep(execute ? 60 : 10);
            }
            await save(stoppedReason);
            if (stoppedReason) break;
        }
    } finally {
        await save(stoppedReason);
    }
    const done = results.reduce((a, r) => a + (execute ? r.deleted : r.eligible), 0);
    if (execute) {
        await runExternalReportOrphanSweep().catch((err) =>
            ctx.issue(`external report orphan storage sweep: ${err?.message || err}`)
        );
    }
    await ctx.progress({
        phase: "done",
        message: execute ? `Done: ${done} orphan record(s) deleted` : `Preview ready: ${done} orphan record(s) can be deleted`,
        processed: total,
        total,
    }, { force: true });
}

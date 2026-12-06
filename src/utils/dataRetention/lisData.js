/* ==========================================================================
   LIS raw data cleanup (lisdatas - analyzer messages)
   --------------------------------------------------------------------------
   Analyzer results are copied into the booking's result values when the lab
   saves the report, so the raw machine messages are only needed while a
   booking is being worked on. A message is deleted when
     - it is older than 2 months (+1 safety day; newest of createdAt /
       updatedAt / _id time), AND
     - its sample id is not the barcode of any booking that still exists and
       is older than 2 months (documented / protected bookings keep their
       analyzer data for as long as they are kept).
   ========================================================================== */
import mongoose from "mongoose";
import { DataRetentionLog } from "../../models/dataRetention.model.js";
import { averageSizes, getDb, measure, sleep } from "./db.js";
import { DAY_MS, objectIdTime, shiftMonthsUTC, toValidDate } from "./policy.js";

const PAGE = 1000;
export const LIS_COLLECTION = "lisdatas";

const barcodeForms = (value) => {
    const text = String(value ?? "").trim();
    if (!text) return [];
    const forms = new Set([text, text.toUpperCase()]);
    const noZeros = text.replace(/^0+(?=.)/, "");
    forms.add(noZeros);
    forms.add(noZeros.toUpperCase());
    return [...forms];
};

/** Barcodes of every existing booking created before `before`. */
async function protectedBarcodes(db, before) {
    const keep = new Set();
    const cursor = db.collection("testbookings").find(
        { createdAt: { $lt: before } },
        { projection: { "tableData.barcodeId": 1, "tableData.confirmBarcodeId": 1 } }
    );
    for await (const booking of cursor) {
        (booking.tableData || []).forEach((row) => {
            barcodeForms(row?.barcodeId).forEach((f) => keep.add(f));
            barcodeForms(row?.confirmBarcodeId).forEach((f) => keep.add(f));
        });
    }
    return keep;
}

export async function runLisCleanup(ctx) {
    const db = getDb();
    const execute = ctx.isExecute;
    const now = new Date(ctx.run.startedAt || Date.now());
    const cutoff = new Date(shiftMonthsUTC(now, -2).getTime() - DAY_MS);
    const cutoffOid = mongoose.Types.ObjectId.createFromTime(Math.floor(cutoff.getTime() / 1000));
    const cap = Number.isFinite(Number(ctx.budget?.total)) ? Number(ctx.budget.total) : Infinity;

    await ctx.progress({ phase: "preparing", message: "Collecting barcodes of bookings that are still kept…" }, { force: true });
    const keep = await protectedBarcodes(db, new Date(cutoff.getTime() + 7 * DAY_MS));
    const total = await db.collection(LIS_COLLECTION).countDocuments({ _id: { $lt: cutoffOid } });
    const avg = execute ? {} : await averageSizes(db, [LIS_COLLECTION]);

    const summary = {
        mode: ctx.mode,
        estimated: !execute,
        cutoff,
        protectedBarcodes: keep.size,
        scanned: 0,
        eligible: 0,
        keptLinked: 0,
        keptRecent: 0,
        deleted: 0,
        bytes: 0,
        stoppedReason: "",
    };
    let lastId = null;
    try {
        for (;;) {
            await ctx.checkpoint();
            if (ctx.timeUp()) {
                summary.stoppedReason = "Time limit reached - the rest is handled in the next run";
                break;
            }
            if (summary.eligible >= cap) {
                summary.stoppedReason = "Approved number of records reached";
                break;
            }
            const filter = lastId ? { _id: { $gt: lastId, $lt: cutoffOid } } : { _id: { $lt: cutoffOid } };
            const docs = await db.collection(LIS_COLLECTION)
                .find(filter, { projection: { createdAt: 1, updatedAt: 1, "lisData.sample_id": 1 }, sort: { _id: 1 }, limit: PAGE })
                .toArray();
            if (!docs.length) break;
            lastId = docs[docs.length - 1]._id;
            summary.scanned += docs.length;

            const eligible = [];
            docs.forEach((doc) => {
                const times = [toValidDate(doc.createdAt), toValidDate(doc.updatedAt)].filter(Boolean).map((d) => d.getTime());
                const fromId = objectIdTime(doc._id);
                if (fromId) times.push(fromId);
                const newestTime = times.length ? Math.max(...times) : Infinity;
                if (!(newestTime < cutoff.getTime())) {
                    summary.keptRecent += 1;
                    return;
                }
                if (barcodeForms(doc.lisData?.sample_id).some((f) => keep.has(f))) {
                    summary.keptLinked += 1;
                    return;
                }
                eligible.push(doc);
            });
            const room = Math.max(0, cap - summary.eligible);
            const chosen = eligible.slice(0, room);
            if (chosen.length) {
                const ids = chosen.map((d) => d._id);
                summary.eligible += chosen.length;
                if (execute) {
                    const size = await measure(db, LIS_COLLECTION, { _id: { $in: ids } });
                    // guard repeated in the delete itself (messages written without timestamps
                    // were already checked by their _id time above)
                    const result = await db.collection(LIS_COLLECTION).deleteMany({
                        _id: { $in: ids, $lt: cutoffOid },
                        $or: [{ createdAt: { $lt: cutoff } }, { createdAt: { $exists: false } }],
                    });
                    summary.deleted += result.deletedCount;
                    summary.bytes += size.docs ? Math.round(size.bytes * Math.min(1, result.deletedCount / size.docs)) : 0;
                } else {
                    summary.bytes += Math.round(chosen.length * (avg[LIS_COLLECTION] || 0));
                }
            }
            await ctx.progress({
                phase: execute ? "deleting" : "analysing",
                message: `${summary.scanned} old analyzer message(s) checked`,
                processed: summary.scanned,
                total,
            });
            await sleep(execute ? 50 : 5);
        }
    } finally {
        await ctx.save({ summary });
    }
    if (execute && summary.deleted) {
        await DataRetentionLog.create({
            runId: ctx.id,
            kind: "lisData",
            mode: "execute",
            tenantName: LIS_COLLECTION,
            items: [],
            counts: { [LIS_COLLECTION]: summary.deleted },
            bytes: summary.bytes,
            expireAt: new Date(Date.now() + 400 * DAY_MS),
        }).catch(() => {});
    }
    await ctx.progress({
        phase: "done",
        message: execute ? `Done: ${summary.deleted} analyzer message(s) deleted` : `Preview ready: ${summary.eligible} analyzer message(s) can be deleted`,
        processed: total,
        total,
    }, { force: true });
}

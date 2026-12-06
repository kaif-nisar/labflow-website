// Integration test: the data retention engine against a THROWAWAY local MongoDB.
//
// The test DROPS its database. It refuses to run unless DATA_RETENTION_TEST_URI
// points at localhost / 127.0.0.1 and the database name contains
// "retention_test". Use a single-node replica set so the transactional delete
// path (the one production uses) is exercised:
//
//   mongod --replSet rs0 --port 27991 --dbpath <empty dir>   (+ rs.initiate())
//   DATA_RETENTION_TEST_URI="mongodb://127.0.0.1:27991/labflow_retention_test?replicaSet=rs0" \
//     node tests/data-retention-integration.test.mjs
import assert from "node:assert/strict";

const URI = process.env.DATA_RETENTION_TEST_URI || "";
let parsedUri = null;
try {
  parsedUri = new URL(URI);
} catch {
  parsedUri = null;
}
const testDbName = parsedUri ? decodeURIComponent(parsedUri.pathname.replace(/^\//, "")) : "";
if (
  !parsedUri ||
  parsedUri.protocol !== "mongodb:" ||
  !["127.0.0.1", "localhost"].includes(parsedUri.hostname) ||
  !/retention_test/i.test(testDbName)
) {
  console.log("SKIP  data retention integration test - set DATA_RETENTION_TEST_URI to a LOCAL throwaway database whose name contains 'retention_test'");
  process.exit(0);
}

const { default: mongoose } = await import("mongoose");
const { DAY_MS, shiftMonthsUTC } = await import("../src/utils/dataRetention/policy.js");
const { startJob } = await import("../src/utils/dataRetention/jobs.js");
const { currentLock, requestCancel, RunBusyError } = await import("../src/utils/dataRetention/runner.js");
const { overview } = await import("../src/utils/dataRetention/storage.js");
const { indexReport } = await import("../src/utils/dataRetention/indexes.js");
const { closeMaintenanceDb } = await import("../src/utils/dataRetention/db.js");
const { DataRetentionLog, DataRetentionRun, DataRetentionSettings } = await import("../src/models/dataRetention.model.js");
const { SuperAdmin } = await import("../src/models/superAdmin.model.js");
const { Ledger } = await import("../src/models/ledger.model.js");
const { User } = await import("../src/models/user.model.js");
const controller = await import("../src/controllers/dataRetention.controller.js");

const results = [];
const check = async (name, fn) => {
  try {
    await fn();
    results.push(`PASS  ${name}`);
  } catch (error) {
    results.push(`FAIL  ${name} -> ${error.stack || error.message}`);
    process.exitCode = 1;
  }
};

const { ObjectId } = mongoose.Types;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const NOW = new Date();
const daysAgo = (n) => new Date(NOW.getTime() - n * DAY_MS);
const monthsAgo = (m, extraDays = 0) => new Date(shiftMonthsUTC(NOW, -m).getTime() - extraDays * DAY_MS);
// unique ObjectId whose embedded time is `date` (real documents look like this)
const idAt = (date) => new ObjectId(Math.floor(date.getTime() / 1000).toString(16).padStart(8, "0") + new ObjectId().toHexString().slice(8));

await mongoose.connect(URI, { serverSelectionTimeoutMS: 8000 });
const db = mongoose.connection.db;
assert.equal(db.databaseName, testDbName);
await db.dropDatabase();
await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).init().catch(() => {})));

const C = (name) => db.collection(name);
const RELATED = ["bookedtestsvalues", "reports", "customizations", "offline_reports", "invoices", "acceptedbarcodes", "conversations", "notifications", "qrreportlinks"];

/* ------------------------------------------------------------------ seed */

const T1 = new ObjectId();
const T2 = new ObjectId();
await C("tenants").insertMany([{ _id: T1, name: "Alpha Diagnostics", code: "ALPHA-T" }, { _id: T2, name: "Beta Labs", code: "BETA-T" }]);

const tests = {
  cbc: { _id: new ObjectId(), tenantId: T1, Name: "COMPLETE BLOOD COUNT", Short_name: "CBC", isDocumentedTest: false },
  hpe: { _id: new ObjectId(), tenantId: T1, Name: "HISTOPATHOLOGY", Short_name: "HPE", isDocumentedTest: true },
  widal: { _id: new ObjectId(), tenantId: T1, Name: "WIDAL TEST", Short_name: "WIDAL", isDocumentedTest: true },
  cbc2: { _id: new ObjectId(), tenantId: T2, Name: "COMPLETE BLOOD COUNT", Short_name: "CBC", isDocumentedTest: false },
};
await C("testschemas").insertMany(Object.values(tests));

const sel = (test) => ({ itemId: test._id, itemType: "test", itemName: test.Name, shortName: test.Short_name });
let seq = 0;
const bookings = {};

/**
 * Inserts a booking + one document in every related collection (+ a ledger
 * entry that must survive everything).
 */
async function seedBooking(key, { tenantId = T1, createdAt, idTime = createdAt, status = "pending", items = [tests.cbc], extra = {}, values = [], report = {}, pdfDocumented = false, barcode = "" } = {}) {
  seq += 1;
  const doc = {
    _id: idAt(idTime),
    bookingId: `BK-${String(seq).padStart(4, "0")}-${key}`,
    tenantId,
    status,
    createdAt,
    updatedAt: createdAt,
    selectedItems: items.map(sel),
    tableData: [{ testName: items.map((t) => t.Name).join(", "), ids: items.map((t) => ({ id: t._id, collectionName: "testSchema" })), barcodeId: barcode }],
    ...extra,
  };
  await C("testbookings").insertOne(doc);
  const reportId = idAt(createdAt);
  await C("bookedtestsvalues").insertOne({ _id: idAt(createdAt), BookingId: doc._id, EnteredValues: values, createdAt });
  await C("reports").insertOne({
    _id: reportId,
    tenantId,
    bookingId: doc.bookingId,
    isdocumented: report.flagged || false,
    uniquetestArray: items.map((t) => t.Name),
    CategoryAndTest: [{ category: "GENERAL", tests: Array.from({ length: report.docRows || 0 }, () => ({ isDocumented: true })).concat([{ isDocumented: false }]) }],
    createdAt,
  });
  await C("customizations").insertOne({ _id: idAt(createdAt), reportId, isdocumented: pdfDocumented, htmlContent: "<p>pdf</p>".repeat(20), createdAt, updatedAt: createdAt });
  await C("offline_reports").insertOne({ _id: idAt(createdAt), tenantId, bookingId: doc.bookingId, reportId, offlineReportId: `OR-${doc.bookingId}`, downloadToken: `DT-${doc.bookingId}`, createdAt });
  await C("invoices").insertOne({ _id: idAt(createdAt), tenantId, bookingId: doc.bookingId, createdAt });
  await C("acceptedbarcodes").insertOne({ _id: idAt(createdAt), tenantId, bookingId: doc.bookingId, barcodes: [], createdAt });
  await C("conversations").insertOne({ _id: idAt(createdAt), tenantId, bookingId: doc.bookingId, messages: [], createdAt });
  await C("notifications").insertOne({ _id: idAt(createdAt), tenantId, relatedData: { bookingId: doc.bookingId }, createdAt });
  await C("qrreportlinks").insertOne({ _id: idAt(createdAt), tenantId, bookingId: doc.bookingId, token: `QR-${doc.bookingId}`, createdAt });
  await C(Ledger.collection.collectionName).insertOne({ _id: idAt(createdAt), tenantId, bookingId: doc.bookingId, amount: 100, createdAt });
  bookings[key] = { ...doc, reportId };
  return bookings[key];
}

const docEntry = (test) => ({ TestinputId: `editorContent-${test._id}`, isDocumented: "true", currentvalue: "<p>report</p>" });

await seedBooking("normalOld", { createdAt: monthsAgo(3) });
await seedBooking("recent", { createdAt: daysAgo(30) });
await seedBooking("doc3m", { createdAt: monthsAgo(3), items: [tests.hpe, tests.cbc], barcode: "123" });
await seedBooking("doc13m", { createdAt: monthsAgo(12, 20), items: [tests.hpe] });
await seedBooking("widal3m", { createdAt: monthsAgo(3), items: [tests.widal, tests.cbc], values: [docEntry(tests.widal)], report: { docRows: 1, flagged: true }, pdfDocumented: true });
await seedBooking("resultDoc", { createdAt: monthsAgo(3), values: [docEntry(tests.hpe)] });
await seedBooking("objectValues", { createdAt: monthsAgo(3), values: { a: docEntry(tests.hpe), b: { TestinputId: "x", currentvalue: "1" } } });
await seedBooking("unknownRow", { createdAt: monthsAgo(3), report: { docRows: 1 } });
await seedBooking("missingTest", { createdAt: monthsAgo(3), items: [{ _id: new ObjectId(), Name: "TEST DELETED FROM CATALOG", Short_name: "" }] });
await seedBooking("forgedDate", { createdAt: monthsAgo(3), idTime: daysAgo(10) });
await seedBooking("cancelDoc", { createdAt: monthsAgo(3), status: "cancelled", items: [tests.hpe], extra: { cancellation: { purgeAt: daysAgo(20), lockedAt: null } } });
await seedBooking("cancelWindow", { createdAt: monthsAgo(3), status: "cancelled", extra: { cancellation: { purgeAt: new Date(NOW.getTime() + 5 * DAY_MS), lockedAt: null } } });
await seedBooking("cancelLegacy", { createdAt: monthsAgo(3), status: "Cancelled" });
await seedBooking("cancelNullPurge", { createdAt: monthsAgo(3), status: "cancelled", extra: { cancellation: { purgeAt: null } } });
await seedBooking("t2Old", { tenantId: T2, createdAt: monthsAgo(3), items: [tests.cbc2] });

const owner = await SuperAdmin.create({
  username: "retention-owner",
  email: "owner@example.test",
  fullName: "Retention Owner",
  password: "S3cret<&>pw",
  phoneNo: "0000000000",
  role: "superAdmin",
});

/* --------------------------------------------------------------- helpers */

function call(handler, { body = {}, query = {}, params = {}, role = "superAdmin" } = {}) {
  return new Promise((resolve, reject) => {
    let text = "";
    const res = {
      statusCode: 200,
      headers: {},
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        resolve({ status: this.statusCode, body: payload });
        return this;
      },
      setHeader(name, value) {
        this.headers[name] = value;
      },
      write(chunk) {
        text += chunk;
        return true;
      },
      once() {},
      end() {
        resolve({ status: this.statusCode, text, headers: this.headers });
      },
    };
    const req = { user: { _id: owner._id, role, fullName: owner.fullName }, body, query, params };
    handler(req, res, (error) => (error ? reject(error) : resolve({ status: res.statusCode, next: true })));
  });
}

async function waitForRun(runId, timeoutMs = 90000) {
  const started = Date.now();
  for (;;) {
    const run = await DataRetentionRun.findById(runId).lean();
    if (run && run.status !== "running") {
      for (let i = 0; i < 100 && (await currentLock()); i += 1) await sleep(50);
      return run;
    }
    if (Date.now() - started > timeoutMs) throw new Error(`run ${runId} did not finish in time`);
    await sleep(100);
  }
}

async function startAndWait(body) {
  const response = await call(controller.startRun, { body });
  assert.equal(response.status, 202, `start ${body.kind}/${body.mode}: ${JSON.stringify(response.body)}`);
  const run = await waitForRun(response.body.data._id);
  assert.equal(run.status, "completed", `${body.kind}/${body.mode} finished as ${run.status}: ${JSON.stringify(run.issues || [])} ${run.progress?.message || ""}`);
  return run;
}

const exists = async (key) => Boolean(await C("testbookings").findOne({ _id: bookings[key]._id }));

async function relatedCounts(key) {
  const b = bookings[key];
  const out = {};
  for (const name of RELATED) {
    let filter;
    if (name === "bookedtestsvalues") filter = { BookingId: b._id };
    else if (name === "customizations") filter = { reportId: b.reportId };
    else if (name === "notifications") filter = { "relatedData.bookingId": b.bookingId };
    else filter = { bookingId: b.bookingId };
    out[name] = await C(name).countDocuments(filter);
  }
  return out;
}

async function assertGone(key) {
  assert.equal(await exists(key), false, `${key} booking should be deleted`);
  const counts = await relatedCounts(key);
  Object.entries(counts).forEach(([name, n]) => assert.equal(n, 0, `${key}: ${name} should be deleted`));
}

async function assertKept(key) {
  assert.equal(await exists(key), true, `${key} booking must still exist`);
  const counts = await relatedCounts(key);
  Object.entries(counts).forEach(([name, n]) => assert.equal(n, 1, `${key}: ${name} must still exist`));
}

const preview = (extra) => startAndWait({ kind: "bookings", mode: "preview", tenantIds: [String(T1)], collections: ["bookings"], ...extra });
const PASSWORD_AS_XSS_CLEAN_SENDS_IT = "S3cret&lt;&amp;&gt;pw";

/* ----------------------------------------------------------------- tests */

let firstPreview;
const snapshotCounts = async () => {
  const names = ["testbookings", ...RELATED, Ledger.collection.collectionName];
  const out = {};
  for (const name of names) out[name] = await C(name).countDocuments();
  return out;
};

await check("preview classifies every booking by the rules and deletes nothing", async () => {
  const before = await snapshotCounts();
  firstPreview = await preview();
  const s = firstPreview.summary;
  assert.deepEqual(s.eligible, { normal: 1, widal: 1, documented: 1, uncertain: 0, cancelled: 3 });
  assert.deepEqual(s.protected, { normal: 1, widal: 0, documented: 3, uncertain: 2, cancelled: 1 });
  assert.equal(s.eligibleTotal, 6);
  assert.equal(s.recent, 1);
  assert.equal(s.holds.restoreWindow, 1);
  assert.equal(firstPreview.perTenant.length, 1, "only the selected tenant was checked");
  assert.equal(String(firstPreview.perTenant[0].tenantId), String(T1));
  assert.ok(s.bytes > 0, "size estimate present");
  assert.deepEqual(await snapshotCounts(), before, "a preview must not change any data");
  const logs = await DataRetentionLog.countDocuments({ runId: firstPreview._id });
  assert.ok(logs > 0, "preview decisions are logged");
});

await check("delete is refused without password / confirmation / matching preview", async () => {
  const base = { kind: "bookings", mode: "execute", tenantIds: [String(T1)], collections: ["bookings"], previewRunId: String(firstPreview._id) };
  let r = await call(controller.startRun, { body: { ...base, confirmText: "DELETE" } });
  assert.equal(r.status, 400, "no password");
  r = await call(controller.startRun, { body: { ...base, password: PASSWORD_AS_XSS_CLEAN_SENDS_IT } });
  assert.equal(r.status, 400, "no DELETE confirmation");
  r = await call(controller.startRun, { body: { ...base, password: "wrong", confirmText: "DELETE" } });
  assert.equal(r.status, 401, "wrong password");
  r = await call(controller.startRun, { body: { ...base, password: PASSWORD_AS_XSS_CLEAN_SENDS_IT, confirmText: "DELETE", previewRunId: undefined } });
  assert.equal(r.status, 400, "no preview");
  r = await call(controller.startRun, { body: { ...base, password: PASSWORD_AS_XSS_CLEAN_SENDS_IT, confirmText: "DELETE", tenantIds: [] } });
  assert.equal(r.status, 400, "preview was for one tenant, delete asks for all");
  r = await call(controller.startRun, { body: { ...base, password: PASSWORD_AS_XSS_CLEAN_SENDS_IT, confirmText: "DELETE", collections: ["pdf"] } });
  assert.equal(r.status, 400, "different collections than the preview");
  const staff = await call(controller.requireSuperAdminOwner, { role: "staff" });
  assert.equal(staff.status, 403, "super admin staff cannot use data cleanup");
  assert.equal(await C("testbookings").countDocuments(), 15, "nothing deleted by refused requests");
});

let firstDelete;
await check("approved delete removes exactly the eligible bookings with all their data", async () => {
  firstDelete = await startAndWait({
    kind: "bookings",
    mode: "execute",
    tenantIds: [String(T1)],
    collections: ["bookings"],
    previewRunId: String(firstPreview._id),
    password: PASSWORD_AS_XSS_CLEAN_SENDS_IT,
    confirmText: "DELETE",
  });
  const s = firstDelete.summary;
  assert.equal(s.processed, 6);
  assert.deepEqual(s.deleted, { normal: 1, widal: 1, documented: 1, uncertain: 0, cancelled: 3 });
  assert.equal(s.transactions, true, "transactional path used");
  for (const key of ["normalOld", "doc13m", "widal3m", "cancelDoc", "cancelLegacy", "cancelNullPurge"]) await assertGone(key);
  for (const key of ["recent", "doc3m", "resultDoc", "objectValues", "unknownRow", "missingTest", "forgedDate", "cancelWindow", "t2Old"]) await assertKept(key);
  assert.equal(await C(Ledger.collection.collectionName).countDocuments(), 15, "ledger entries are never deleted");
  assert.ok(s.bytes > 0 && s.collections.customizations?.docs >= 1, "freed bytes and per-collection counts recorded");
});

await check("deletion log / CSV lists every deleted booking", async () => {
  const csv = await call(controller.downloadRunLog, { params: { id: String(firstDelete._id) } });
  for (const key of ["normalOld", "doc13m", "widal3m", "cancelDoc", "cancelLegacy", "cancelNullPurge"]) {
    assert.ok(csv.text.includes(bookings[key].bookingId), `${key} in CSV`);
  }
  assert.ok(!csv.text.includes(bookings.doc3m.bookingId), "kept booking not in the deletion CSV");
});

await check("a booking documented after its preview is re-checked and NOT deleted", async () => {
  await seedBooking("lateDoc", { createdAt: monthsAgo(4) });
  const p = await preview();
  assert.equal(p.summary.eligibleTotal, 1, "preview sees it as deletable");
  await C("bookedtestsvalues").updateOne({ BookingId: bookings.lateDoc._id }, { $set: { EnteredValues: [docEntry(tests.hpe)] } });
  const run = await startAndWait({
    kind: "bookings",
    mode: "execute",
    tenantIds: [String(T1)],
    collections: ["bookings"],
    previewRunId: String(p._id),
    password: PASSWORD_AS_XSS_CLEAN_SENDS_IT,
    confirmText: "DELETE",
  });
  assert.equal(run.summary.processed, 0);
  await assertKept("lateDoc");
});

await check("delete never exceeds what the preview approved (per tenant)", async () => {
  const p = await startAndWait({ kind: "bookings", mode: "preview", tenantIds: [String(T2)], collections: ["bookings"] });
  assert.equal(p.summary.eligibleTotal, 1);
  await seedBooking("t2Older", { tenantId: T2, createdAt: monthsAgo(3, 9), items: [tests.cbc2] });
  const run = await startAndWait({
    kind: "bookings",
    mode: "execute",
    tenantIds: [String(T2)],
    collections: ["bookings"],
    previewRunId: String(p._id),
    password: PASSWORD_AS_XSS_CLEAN_SENDS_IT,
    confirmText: "DELETE",
  });
  assert.equal(run.summary.processed, 1);
  assert.ok(run.summary.overBudget >= 1);
  const left = await C("testbookings").countDocuments({ tenantId: T2 });
  assert.equal(left, 1, "one eligible T2 booking waits for the next approved run");
});

await check("partial cleanup (PDF only) keeps the booking and its other data", async () => {
  await seedBooking("partial", { createdAt: monthsAgo(5) });
  const p = await preview({ collections: ["pdf"] });
  assert.equal(p.summary.fullScope, false);
  assert.equal(p.summary.eligibleTotal, 1);
  await startAndWait({
    kind: "bookings",
    mode: "execute",
    tenantIds: [String(T1)],
    collections: ["pdf"],
    previewRunId: String(p._id),
    password: PASSWORD_AS_XSS_CLEAN_SENDS_IT,
    confirmText: "DELETE",
  });
  const counts = await relatedCounts("partial");
  assert.equal(await exists("partial"), true);
  assert.equal(counts.customizations, 0);
  assert.equal(counts.offline_reports, 0);
  assert.equal(counts.bookedtestsvalues, 1);
  assert.equal(counts.reports, 1);
  await assertKept("doc3m");
  await assertKept("lateDoc");
});

await check("orphans: only old, undocumented records without a parent are deleted", async () => {
  const old = monthsAgo(3);
  const ins = async (name, doc, at = old) => {
    const full = { _id: idAt(at), createdAt: at, updatedAt: at, ...doc };
    await C(name).insertOne(full);
    return full._id;
  };
  const ids = {
    valuesOld: await ins("bookedtestsvalues", { BookingId: new ObjectId(), EnteredValues: [] }),
    valuesDoc: await ins("bookedtestsvalues", { BookingId: new ObjectId(), EnteredValues: [docEntry(tests.hpe)] }),
    reportOld: await ins("reports", { tenantId: T1, bookingId: "GONE-1", CategoryAndTest: [], uniquetestArray: [] }),
    reportDocRow: await ins("reports", { tenantId: T1, bookingId: "GONE-2", CategoryAndTest: [{ tests: [{ isDocumented: "true" }] }], uniquetestArray: [] }),
    customOld: await ins("customizations", { reportId: new ObjectId() }),
    customUnlinked: await ins("customizations", { tenantId: T1 }),
    customRecent: await ins("customizations", { reportId: new ObjectId() }, daysAgo(10)),
    barcodeOld: await ins("acceptedbarcodes", { tenantId: T1, bookingId: "GONE-3", barcodes: [] }),
    invoiceByObjectId: await ins("invoices", { tenantId: T1, bookingId: String(bookings.doc3m._id) }),
    notificationOld: await ins("notifications", { tenantId: T1, relatedData: { bookingId: "GONE-4" } }),
  };
  const p = await startAndWait({ kind: "orphans", mode: "preview" });
  assert.equal(p.summary.eligible, 5, JSON.stringify(p.summary.targets.map((t) => [t.key, t.orphans, t.eligible])));
  const run = await startAndWait({ kind: "orphans", mode: "execute", previewRunId: String(p._id), password: PASSWORD_AS_XSS_CLEAN_SENDS_IT, confirmText: "DELETE" });
  assert.equal(run.summary.deleted, 5);
  const present = async (name, id) => Boolean(await C(name).findOne({ _id: id }));
  assert.equal(await present("bookedtestsvalues", ids.valuesOld), false);
  assert.equal(await present("bookedtestsvalues", ids.valuesDoc), true, "documented result kept 1 year");
  assert.equal(await present("reports", ids.reportOld), false);
  assert.equal(await present("reports", ids.reportDocRow), true, "documented report kept");
  assert.equal(await present("customizations", ids.customOld), false);
  assert.equal(await present("customizations", ids.customUnlinked), true, "unlinked document is not an orphan");
  assert.equal(await present("customizations", ids.customRecent), true, "recent record kept");
  assert.equal(await present("acceptedbarcodes", ids.barcodeOld), false);
  assert.equal(await present("invoices", ids.invoiceByObjectId), true, "parent found by its _id");
  assert.equal(await present("notifications", ids.notificationOld), false);
  await assertKept("doc3m");
});

await check("LIS raw data: old messages deleted unless their sample belongs to a kept booking", async () => {
  const lis = async (sampleId, at) => {
    const doc = { _id: idAt(at), lisData: { sample_id: sampleId }, createdAt: at, updatedAt: at };
    await C("lisdatas").insertOne(doc);
    return doc._id;
  };
  const oldId = await lis("S-OLD-1", monthsAgo(3));
  const linked = await lis("000123", monthsAgo(3));
  const recent = await lis("S-NEW-1", daysAgo(5));
  const p = await startAndWait({ kind: "lisData", mode: "preview" });
  assert.equal(p.summary.eligible, 1);
  await startAndWait({ kind: "lisData", mode: "execute", previewRunId: String(p._id), password: PASSWORD_AS_XSS_CLEAN_SENDS_IT, confirmText: "DELETE" });
  assert.equal(await C("lisdatas").countDocuments({ _id: oldId }), 0);
  assert.equal(await C("lisdatas").countDocuments({ _id: linked }), 1, "barcode 000123 = kept booking barcode 123");
  assert.equal(await C("lisdatas").countDocuments({ _id: recent }), 1);
});

await check("activity logs: old entries (date or number timestamps) trimmed, recent kept", async () => {
  const oldDate = monthsAgo(4);
  const activities = [
    ...Array.from({ length: 20 }, (_, i) => ({ action: "login", timestamp: new Date(oldDate.getTime() + i * 1000) })),
    ...Array.from({ length: 10 }, (_, i) => ({ action: "view", timestamp: oldDate.getTime() + i * 1000 })),
    ...Array.from({ length: 5 }, (_, i) => ({ action: "recent", timestamp: daysAgo(i + 1) })),
  ];
  const userId = new ObjectId();
  await C(User.collection.collectionName).insertOne({ _id: userId, username: "busy-user", email: "busy@example.test", fullName: "Busy User", role: "admin", tenantId: T1, activities });
  const p = await startAndWait({ kind: "activityLogs", mode: "preview", options: { keepMonths: 2, maxEntriesPerUser: 5000 } });
  assert.equal(p.summary.entriesRemoved, 30);
  assert.equal((await C(User.collection.collectionName).findOne({ _id: userId })).activities.length, 35, "preview changes nothing");
  await startAndWait({ kind: "activityLogs", mode: "execute", options: { keepMonths: 2, maxEntriesPerUser: 5000 }, password: PASSWORD_AS_XSS_CLEAN_SENDS_IT, confirmText: "DELETE" });
  const after = await C(User.collection.collectionName).findOne({ _id: userId });
  assert.equal(after.activities.length, 5);
  assert.ok(after.activities.every((a) => a.action === "recent"));
});

await check("only one job at a time (lease lock), and a stop on a finished job is refused", async () => {
  await DataRetentionSettings.updateOne(
    { _id: "global" },
    { $set: { lock: { runId: new ObjectId(), kind: "bookings", owner: "another-server", acquiredAt: new Date(), expiresAt: new Date(Date.now() + 60000) } } }
  );
  const runsBefore = await DataRetentionRun.countDocuments();
  await assert.rejects(() => startJob({ kind: "analyze", mode: "execute", scope: {} }), RunBusyError);
  assert.equal(await DataRetentionRun.countDocuments(), runsBefore, "refused job leaves no run behind");
  const busy = await call(controller.startRun, { body: { kind: "analyze", mode: "execute" } });
  assert.equal(busy.status, 409);
  await DataRetentionSettings.updateOne({ _id: "global" }, { $set: { lock: { runId: null, kind: "", owner: "", acquiredAt: null, expiresAt: null } } });
  assert.equal(await requestCancel(firstDelete._id), false);
});

await check("auto mode runs every module with the same rules (no preview needed)", async () => {
  const defaults = await DataRetentionSettings.findById("global").lean();
  assert.equal(defaults?.autoMode?.enabled, false, "auto mode starts OFF");
  assert.notEqual(defaults?.autoMode?.modules?.activityLogs, true, "activity log trimming is opt-in in auto mode");
  await DataRetentionSettings.updateOne({ _id: "global" }, { $set: { "autoMode.modules": { bookings: true, orphans: true, lisData: true, activityLogs: true, compact: false } } });
  const run = await startAndWait({ kind: "auto", password: PASSWORD_AS_XSS_CLEAN_SENDS_IT, confirmText: "DELETE" });
  const children = await DataRetentionRun.find({ parentRunId: run._id }).lean();
  assert.deepEqual(children.map((c) => c.kind).sort(), ["activityLogs", "bookings", "lisData", "orphans"]);
  children.forEach((c) => assert.equal(c.status, "completed", `${c.kind}: ${c.progress?.message}`));
  // eligible leftovers are gone
  assert.equal(await exists("partial"), false);
  assert.equal(await C("testbookings").countDocuments({ tenantId: T2 }), 0);
  // protected ones are untouched
  for (const key of ["recent", "doc3m", "resultDoc", "objectValues", "unknownRow", "missingTest", "forgedDate", "cancelWindow", "lateDoc"]) await assertKept(key);
});

await check("overview, index report, storage analysis, index creation and compact all work", async () => {
  const o = await overview(db);
  assert.ok(o.database.dataSize > 0);
  assert.ok(o.tenants.some((t) => String(t.tenantId) === String(T1)));
  assert.ok(o.collections.some((c) => c.name === "testbookings"));
  const report = await indexReport(db);
  assert.ok(Array.isArray(report.collections) && Array.isArray(report.missing));
  const analysis = await startAndWait({ kind: "analyze", mode: "execute" });
  assert.ok(analysis.perTenant.some((t) => String(t.tenantId) === String(T1) && t.bytes > 0));
  const indexes = await startAndWait({ kind: "indexes", mode: "execute" });
  assert.ok(Array.isArray(indexes.summary.created));
  assert.equal((await indexReport(db)).missing.length, 0, "no required index missing after creation");
  const compact = await startAndWait({ kind: "compact", mode: "execute", collections: ["customizations"], password: PASSWORD_AS_XSS_CLEAN_SENDS_IT, confirmText: "COMPACT" });
  const row = compact.summary.collections.find((c) => c.collection === "customizations");
  assert.ok(row && !row.error, JSON.stringify(compact.summary));
  await assertKept("doc3m");
});

await closeMaintenanceDb().catch(() => {});
await mongoose.disconnect();
console.log(results.join("\n"));
if (process.exitCode) {
  process.exit(process.exitCode);
}
process.exit(0);

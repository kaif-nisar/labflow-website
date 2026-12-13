// Integration test: patient report payment gate (QR code / WhatsApp link /
// public download page) against a THROWAWAY local MongoDB.
//
// The test DROPS its database. It refuses to run unless REPORT_GATE_TEST_URI
// points at localhost / 127.0.0.1 and the database name contains "report_gate_test":
//
//   mongod --port 27994 --dbpath <empty dir>
//   REPORT_GATE_TEST_URI="mongodb://127.0.0.1:27994/labflow_report_gate_test" \
//     node tests/report-payment-gate-integration.test.mjs
import assert from "node:assert/strict";

const URI = process.env.REPORT_GATE_TEST_URI || "";
let parsed = null;
try {
  parsed = new URL(URI);
} catch {
  parsed = null;
}
const dbName = parsed ? decodeURIComponent(parsed.pathname.replace(/^\//, "")) : "";
if (!parsed || parsed.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) || !/report_gate_test/i.test(dbName)) {
  console.log("SKIP  report payment gate integration test - set REPORT_GATE_TEST_URI to a LOCAL throwaway database whose name contains 'report_gate_test'");
  process.exit(0);
}

const { default: mongoose } = await import("mongoose");
const reportApi = await import("../src/controllers/reportData.controller.js");
const pdfApi = await import("../src/controllers/pdfgenerator.controller.js");
const bookingApi = await import("../src/controllers/NewBooking.controller.js");

await mongoose.connect(URI);
await mongoose.connection.db.dropDatabase();
const db = mongoose.connection.db;
const { ObjectId } = mongoose.Types;

/* ------------------------------------------------------------------ seed */
const T = new ObjectId();
const T2 = new ObjectId();
const A = new ObjectId();   // lab owner (admin), has a phone
const F = new ObjectId();   // collection centre with a phone
const F2 = new ObjectId();  // collection centre without a phone

await db.collection("tenants").insertMany([
  { _id: T, name: "Sunrise Pathology", modelType: "3layer", adminDetails: { userId: A } },
  { _id: T2, name: "Other Lab", modelType: "1layer" },
]);
await db.collection("users").insertMany([
  { _id: A, username: "sunrise", email: "a@example.test", fullName: "sunrise pathology lab", role: "admin", tenantId: T, phoneNo: 9811111111 },
  { _id: F, username: "centre-one", email: "f@example.test", fullName: "franchise one", role: "franchisee", tenantId: T, createdBy: A, phoneNo: 919822222222 },
  { _id: F2, username: "centre-two", email: "f2@example.test", fullName: "centre two", role: "franchisee", tenantId: T, createdBy: A },
]);

const booking = (doc) => ({
  tenantId: T, gender: "Female", patientPhone: "9000000000", tableData: [], selectedItems: [],
  payments: [], discountamount: 0, discountunit: 0, status: "completed", createdAt: new Date(), ...doc,
});
await db.collection("testbookings").insertMany([
  booking({ bookingId: "BD", patientName: "asha rani", createdBy: F, total: 1000, discountamount: 100, paymentTracked: true, payments: [{ amount: 500, mode: "Cash", receivedAt: new Date() }] }),
  booking({ bookingId: "BP", patientName: "paid patient", createdBy: F, total: 900, paymentTracked: true, payments: [{ amount: 900, mode: "UPI", receivedAt: new Date() }] }),
  booking({ bookingId: "BL", patientName: "legacy patient", createdBy: F, total: 500, paymentTracked: false }),
  booking({ bookingId: "BR", patientName: "released patient", createdBy: F, total: 300, paymentTracked: true, reportRelease: { released: true, at: new Date(), byName: "Lab" } }),
  booking({ bookingId: "BC", patientName: "cancelled patient", createdBy: F, total: 700, paymentTracked: true, status: "cancelled" }),
  booking({ bookingId: "BN", patientName: "no phone centre", createdBy: F2, total: 600, paymentTracked: true }),
  booking({ bookingId: "BX", patientName: "rounding patient", createdBy: F, total: 99.995, paymentTracked: true, payments: [{ amount: 99.99, mode: "Cash" }] }),
]);

const reportIds = {};
for (const id of ["BD", "BP", "BL", "BR", "BC", "BN", "BX"]) {
  const _id = new ObjectId();
  reportIds[id] = _id;
  await db.collection("reports").insertOne({
    _id, tenantId: T, createdBy: A, bookingId: id, patientName: `patient ${id}`, gender: "Female",
    patientPhone: "9000000000", total: 100, status: "completed",
    CategoryAndTest: [{ category: "HAEMATOLOGY", tests: [{ testName: "Haemoglobin", value: "12.4" }] }],
  });
}
await db.collection("customizations").insertOne({ tenantId: T, bookingId: "BD", reportId: String(reportIds.BD), htmlContent: "<p>secret result</p>" });

/* -------------------------------------------------------------- helpers */
function call(handler, req) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      headers: {},
      set(name, value) { this.headers[name] = value; return this; },
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, body: payload, headers: this.headers }); return this; },
      send(payload) { resolve({ status: this.statusCode, body: payload, headers: this.headers, sent: true }); return this; },
    };
    const next = (error) => resolve({ status: error?.statusCode || 500, error });
    handler({ body: {}, params: {}, query: {}, ...req }, res, next);
  });
}
const reportData = (value1, tenantId = String(T)) => call(reportApi.getReportControlleruser, { body: { value1, tenantId } });
const publicPdf = (body) => call(pdfApi.getpdfcontrolleruser, { body });
const adminUser = { _id: A, role: "admin", fullName: "sunrise pathology lab", tenantId: { _id: T, modelType: "3layer" } };

let failures = 0;
async function check(name, fn) {
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL  ${name}\n${error.stack}`);
  }
}

/* ---------------------------------------------------------------- tests */
await check("due booking: report data is refused with 402 and no results", async () => {
  const r = await reportData("BD");
  assert.equal(r.status, 402, JSON.stringify(r.body));
  assert.equal(r.body.code, "PAYMENT_DUE");
  assert.deepEqual(r.body.payment, { currency: "INR", net: 900, paid: 500, due: 400, status: "partial" });
  assert.equal(r.body.booking.bookingId, "BD");
  assert.equal(r.body.booking.patientName, "Asha Rani");
  assert.equal(r.headers["Cache-Control"], "private, no-store");
  const raw = JSON.stringify(r.body);
  assert.ok(!raw.includes("Haemoglobin") && !raw.includes("CategoryAndTest"), "results leaked");
});

await check("due booking: contact is the centre that registered the patient", async () => {
  const r = await reportData("BD");
  assert.deepEqual(r.body.contact, { name: "Franchise One", role: "Collection centre", phone: "9822222222", labName: "Sunrise Pathology" });
  assert.match(r.body.message, /₹400\.00/);
  assert.match(r.body.message, /9822222222/);
  assert.match(r.body.message, /once the full amount is paid/);
});

await check("due booking looked up by report _id is locked too", async () => {
  const r = await reportData(String(reportIds.BD));
  assert.equal(r.status, 402);
});

await check("paid / legacy / released / cancelled reports open normally", async () => {
  for (const id of ["BP", "BL", "BR", "BC"]) {
    const r = await reportData(id);
    assert.equal(r.status, 200, `${id}: ${JSON.stringify(r.body || r.error?.message)}`);
    assert.equal(String(r.body._id), String(reportIds[id]));
    assert.equal(r.body.labContact.labName, "Sunrise Pathology");
  }
});

await check("paise left over from rounding does not lock the report", async () => {
  const r = await reportData("BX");
  assert.equal(r.status, 200, JSON.stringify(r.body));
});

await check("centre without a phone falls back to the lab owner's phone", async () => {
  const r = await reportData("BN");
  assert.equal(r.status, 402);
  assert.equal(r.body.contact.phone, "9811111111");
  assert.equal(r.body.contact.name, "Sunrise Pathology Lab");
  assert.equal(r.body.contact.role, "Laboratory");
});

await check("wrong tenant in the link finds nothing", async () => {
  const r = await reportData("BD", String(T2));
  assert.equal(r.status, 400);
});

await check("public PDF is refused with 402 before any rendering", async () => {
  // A spoofed tenantId in the body must not matter: the gate reads the stored report.
  const r = await publicPdf({ value1: String(reportIds.BD), tenantId: String(T2), pdfFormat: "reportFormat1" });
  assert.equal(r.status, 402, JSON.stringify(r.body));
  assert.equal(r.body.code, "PAYMENT_DUE");
  assert.equal(r.body.payment.due, 400);
  assert.ok(!r.sent, "a PDF was sent");
  assert.ok(!JSON.stringify(r.body).includes("secret result"), "report HTML leaked");

  // A booking ID instead of the report _id never produced a PDF (pre-existing cast error).
  const byBookingId = await publicPdf({ value1: "BD", pdfFormat: "reportFormat1" });
  assert.notEqual(byBookingId.status, 200);
  assert.ok(!byBookingId.sent, "a PDF was sent");
});

await check("lab sees the lock state in the payment dialog data", async () => {
  const r = await call(bookingApi.getBookingPaymentsController, { params: { bookingId: "BD" }, user: adminUser });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.reportAccess.locked, true);
  assert.equal(r.body.data.reportAccess.released, false);
});

await check("collecting the full due unlocks the report immediately", async () => {
  const pay = await call(bookingApi.addBookingPaymentController, {
    params: { bookingId: "BD" }, body: { amount: 400, mode: "UPI" }, user: adminUser,
  });
  assert.equal(pay.status, 200, JSON.stringify(pay.body || pay.error?.message));
  assert.equal(pay.body.data.reportAccess.locked, false);
  const r = await reportData("BD");
  assert.equal(r.status, 200);
});

await check("lab can release and re-lock a report with a due", async () => {
  const release = await call(bookingApi.setReportReleaseController, {
    params: { bookingId: "BN" }, body: { release: true, note: "Credit patient" }, user: adminUser,
  });
  assert.equal(release.status, 200, JSON.stringify(release.body || release.error?.message));
  assert.equal(release.body.data.reportAccess.released, true);
  assert.equal(release.body.data.reportAccess.locked, false);
  assert.equal(release.body.data.reportAccess.releaseNote, "Credit patient");
  assert.equal((await reportData("BN")).status, 200);

  const relock = await call(bookingApi.setReportReleaseController, {
    params: { bookingId: "BN" }, body: { release: false }, user: adminUser,
  });
  assert.equal(relock.status, 200);
  assert.equal(relock.body.data.reportAccess.locked, true);
  assert.equal((await reportData("BN")).status, 402);
});

await check("a centre cannot release another centre's booking", async () => {
  const r = await call(bookingApi.setReportReleaseController, {
    params: { bookingId: "BD" }, body: { release: true },
    user: { _id: F2, role: "franchisee", fullName: "centre two", tenantId: { _id: T, modelType: "3layer" } },
  });
  assert.equal(r.status, 404);
});

await check("cancelled bookings cannot be released", async () => {
  const r = await call(bookingApi.setReportReleaseController, { params: { bookingId: "BC" }, body: { release: true }, user: adminUser });
  assert.equal(r.status, 400);
});

await mongoose.connection.db.dropDatabase();
await mongoose.disconnect();
if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll report payment gate checks passed");

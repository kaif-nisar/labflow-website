// Integration test: report hold while the booking wallet of the account that
// booked the case is negative. Runs against a THROWAWAY local MongoDB.
//
// The test DROPS its database. It refuses to run unless REPORT_HOLD_TEST_URI
// points at localhost / 127.0.0.1 and the database name contains "report_hold_test":
//
//   mongod --port 27994 --dbpath <empty dir>
//   REPORT_HOLD_TEST_URI="mongodb://127.0.0.1:27994/labflow_report_hold_test" \
//     node tests/report-wallet-hold-integration.test.mjs
//
// Only decisions are checked (402 / 403 / 500 before any rendering); a report
// that may go out is checked through /report-download-check, so no browser is
// started.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const URI = process.env.REPORT_HOLD_TEST_URI || "";
let parsed = null;
try {
  parsed = new URL(URI);
} catch {
  parsed = null;
}
const dbName = parsed ? decodeURIComponent(parsed.pathname.replace(/^\//, "")) : "";
if (!parsed || parsed.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) || !/report_hold_test/i.test(dbName)) {
  console.log("SKIP  report wallet hold integration test - set REPORT_HOLD_TEST_URI to a LOCAL throwaway database whose name contains 'report_hold_test'");
  process.exit(0);
}
const { default: mongoose } = await import("mongoose");
const reportApi = await import("../src/controllers/reportData.controller.js");
const pdfApi = await import("../src/controllers/pdfgenerator.controller.js");
const mailApi = await import("../src/controllers/sendingReport.controller.js");
const holdApi = await import("../src/utils/reportWalletHold.js");
const { User } = await import("../src/models/user.model.js");

// Some imports load .env (dotenv/config). No mail may ever leave this test:
// with every mail setting cleared, sendEmail has no transport to send with.
for (const key of ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "SMTP_SECURE", "EMAIL_USER", "EMAIL_PASS", "EMAIL_SERVICE"]) {
  delete process.env[key];
}

await mongoose.connect(URI);
await mongoose.connection.db.dropDatabase();
const db = mongoose.connection.db;
const { ObjectId } = mongoose.Types;

/* ------------------------------------------------------------------ seed */
const T = new ObjectId();
const A = new ObjectId();   // lab owner (admin) - its own wallet is irrelevant
const LS = new ObjectId();  // lab staff ("sales staff" in the admin portal)
const F = new ObjectId();   // super franchisee, wallet below zero (with overdraft)
const FS = new ObjectId();  // staff of F
const K = new ObjectId();   // franchisee under F, wallet below zero
const G = new ObjectId();   // super franchisee, wallet positive
const Z = new ObjectId();   // super franchisee, wallet -0.004 (paise noise)
const tenant = { _id: T, name: "Sunrise Pathology", modelType: "3layer", adminDetails: { userId: A } };

await db.collection("tenants").insertOne(tenant);
await db.collection("users").insertMany([
  { _id: A, username: "sunrise", email: "a@example.test", fullName: "sunrise pathology lab", role: "admin", tenantId: T, bookingWallet: -999, phoneNo: 9811111111 },
  { _id: LS, username: "sales1", email: "ls@example.test", fullName: "sales staff", role: "staff", parentUser: A, parentRole: "admin", createdBy: A, tenantId: T },
  { _id: F, username: "centre-one", email: "f@example.test", fullName: "franchise one", role: "superFranchisee", tenantId: T, createdBy: A, parentUser: A, bookingWallet: -250.5, overdraftAllowed: true, overdraftLimit: 1000, phoneNo: 919822222222 },
  { _id: FS, username: "centre-one-desk", email: "fs@example.test", fullName: "desk staff", role: "staff", parentUser: F, parentRole: "superFranchisee", createdBy: F, tenantId: T },
  { _id: K, username: "sub-centre", email: "k@example.test", fullName: "sub centre", role: "franchisee", tenantId: T, createdBy: F, parentUser: F, bookingWallet: -10 },
  { _id: G, username: "centre-two", email: "g@example.test", fullName: "centre two", role: "superFranchisee", tenantId: T, createdBy: A, parentUser: A, bookingWallet: 500 },
  { _id: Z, username: "centre-three", email: "z@example.test", fullName: "centre three", role: "superFranchisee", tenantId: T, createdBy: A, parentUser: A, bookingWallet: -0.004 },
]);

const booking = (doc) => ({
  tenantId: T, gender: "Female", patientPhone: "9000000000", tableData: [], selectedItems: [],
  payments: [], discountamount: 0, discountunit: 0, status: "completed", total: 100, createdAt: new Date(), ...doc,
});
const BOOKINGS = {
  BF: F,   // booked by the negative-wallet franchise
  BS: FS,  // legacy row: booked with the staff id -> F's wallet
  BK: K,   // downline franchise with a negative wallet
  BG: G,   // positive wallet
  BZ: Z,   // -0.004 rounds to zero
  BA: A,   // lab booking (never wallet-funded)
  BL: LS,  // lab staff booking (legacy staff id) -> lab
};
await db.collection("testbookings").insertMany(
  Object.entries(BOOKINGS).map(([bookingId, createdBy]) => booking({ bookingId, createdBy, patientName: `patient ${bookingId.toLowerCase()}` }))
);
const reportIds = {};
for (const bookingId of Object.keys(BOOKINGS)) {
  const _id = new ObjectId();
  reportIds[bookingId] = _id;
  await db.collection("reports").insertOne({
    _id, tenantId: T, createdBy: A, bookingId, patientName: `patient ${bookingId.toLowerCase()}`, gender: "Female",
    signOff: true, status: "completed",
    CategoryAndTest: [{ category: "HAEMATOLOGY", tests: [{ testName: "Haemoglobin", value: "12.4" }] }],
  });
}
await db.collection("customizations").insertOne({ tenantId: T, bookingId: "BF", reportId: String(reportIds.BF), htmlContent: "<p>secret result</p>" });

/* -------------------------------------------------------------- helpers */
function call(handler, req) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      headers: {},
      set(name, value) { this.headers[name] = value; return this; },
      setHeader(name, value) { this.headers[name] = value; return this; },
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, body: payload, headers: this.headers }); return this; },
      send(payload) { resolve({ status: this.statusCode, body: payload, headers: this.headers, sent: true }); return this; },
      end(payload) { resolve({ status: this.statusCode, body: payload, headers: this.headers, sent: true }); return this; },
    };
    const next = (error) => resolve({ status: error?.statusCode || 500, error });
    Promise.resolve(handler({ body: {}, params: {}, query: {}, headers: {}, get: () => "", protocol: "http", ...req }, res, next))
      .catch((error) => resolve({ status: 500, error }));
  });
}

const tenantRef = { _id: T, modelType: "3layer", name: tenant.name };
const users = {
  admin: { _id: A, role: "admin", fullName: "sunrise pathology lab", pdfFormat: "reportFormat1", tenantId: tenantRef },
  salesStaff: { _id: LS, role: "staff", parentUser: A, parentRole: "admin", createdBy: { _id: A, role: "admin" }, tenantId: tenantRef },
  F: { _id: F, role: "superFranchisee", fullName: "franchise one", createdBy: { _id: A, role: "admin" }, tenantId: tenantRef },
  FS: { _id: FS, role: "staff", parentUser: F, parentRole: "superFranchisee", createdBy: { _id: F, role: "superFranchisee" }, tenantId: tenantRef },
  G: { _id: G, role: "superFranchisee", fullName: "centre two", createdBy: { _id: A, role: "admin" }, tenantId: tenantRef },
};

const getPdf = (user, body) => call(pdfApi.getpdfcontroller, { user, body });
const mergePdfs = (user, reportIdsList) => call(pdfApi.mergePdfsController, { user, body: { reportIds: reportIdsList } });
const portalData = (user, value1) => call(reportApi.getReportController, { user, body: { value1 } });
const downloadCheck = (user, body) => call(reportApi.reportDownloadCheckController, { user, body });
const publicData = (value1) => call(reportApi.getReportControlleruser, { body: { value1, tenantId: String(T) } });
const publicPdf = (value1) => call(pdfApi.getpdfcontrolleruser, { body: { value1, pdfFormat: "reportFormat1" } });
const setWallet = (id, bookingWallet) => db.collection("users").updateOne({ _id: id }, { $set: { bookingWallet } });

async function sendMail(body) {
  const filePath = path.join(os.tmpdir(), `hold-test-${Date.now()}-${Math.random().toString(16).slice(2)}.pdf`);
  await fs.writeFile(filePath, "%PDF-1.4 test");
  const result = await call(mailApi.sendEmail, {
    body: { email: "patient@example.test", ...body },
    files: { pdf: [{ path: filePath, originalname: "report.pdf" }] },
  });
  const fileLeft = await fs.access(filePath).then(() => true, () => false);
  return { ...result, fileLeft };
}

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
const assertHeld = (r, label = "") => {
  assert.equal(r.status, 402, `${label} ${JSON.stringify(r.body || r.error?.message)}`);
  assert.equal(r.body.code, "WALLET_NEGATIVE", label);
  assert.ok(!r.sent, `${label}: a PDF was sent`);
  const raw = JSON.stringify(r.body);
  assert.ok(!raw.includes("Haemoglobin") && !raw.includes("secret result"), `${label}: report content leaked`);
};

/* ---------------------------------------------------------------- tests */
await check("pure rule: below Rs 0 holds, paise noise and zero do not", async () => {
  assert.equal(holdApi.evaluateWalletHold({ bookingWallet: -0.01 }).held, true);
  assert.equal(holdApi.evaluateWalletHold({ bookingWallet: -0.004 }).held, false);
  assert.equal(holdApi.evaluateWalletHold({ bookingWallet: 0 }).held, false);
  assert.equal(holdApi.evaluateWalletHold({ bookingWallet: "abc" }).held, false);
  assert.equal(holdApi.evaluateWalletHold(null).held, false);
});

await check("lab admin: /get-pdf refuses a report whose booker's wallet is negative", async () => {
  for (const value1 of [String(reportIds.BF), "BF"]) {
    const r = await getPdf(users.admin, { value1, pdfformat: "reportFormat1" });
    assertHeld(r, value1);
    assert.equal(r.headers["Cache-Control"], "private, no-store");
    assert.equal(r.body.account.name, "Franchise One");
    assert.equal(r.body.account.roleLabel, "Super Franchisee");
    assert.equal(r.body.balance, -250.5);
    assert.match(r.body.message, /Franchise One \(Super Franchisee, centre-one\)/);
    assert.match(r.body.message, /-₹250\.50/);
    assert.match(r.body.message, /recharged to ₹0\.00 or more/);
    assert.deepEqual(r.body.holds.map((h) => h.bookingId), ["BF"]);
  }
});

await check("overdraft permission does not lift the hold", async () => {
  const r = await getPdf(users.admin, { value1: String(reportIds.BF) });
  assertHeld(r);
});

await check("lab staff (sales staff portal) is refused too", async () => {
  const r = await getPdf(users.salesStaff, { value1: String(reportIds.BF) });
  assertHeld(r);
  assert.equal(r.body.account.name, "Franchise One");
});

await check("a mismatched bookingId in the body cannot sneak a held report out", async () => {
  // value1 names a free report, bookingId the held one (and the other way round).
  assertHeld(await getPdf(users.admin, { value1: String(reportIds.BG), bookingId: "BF" }), "bookingId held");
  assertHeld(await getPdf(users.admin, { value1: String(reportIds.BF), bookingId: "BG" }), "value1 held");
});

await check("franchise and its staff are refused their own held report", async () => {
  assertHeld(await getPdf(users.F, { value1: String(reportIds.BF), bookingId: "BF" }), "F");
  assertHeld(await getPdf(users.FS, { value1: String(reportIds.BF), bookingId: "BF" }), "FS");
});

await check("a booking saved with a staff id is charged to (and held by) the parent's wallet", async () => {
  const r = await getPdf(users.admin, { value1: String(reportIds.BS) });
  assertHeld(r);
  assert.equal(r.body.account.name, "Franchise One");
});

await check("upline downloading a downline report sees the downline's wallet", async () => {
  const r = await getPdf(users.F, { value1: String(reportIds.BK), bookingId: "BK" });
  assertHeld(r);
  assert.equal(r.body.account.name, "Sub Centre");
  assert.equal(r.body.balance, -10);
});

await check("another franchise gets 403 (no wallet details of someone else)", async () => {
  const r = await getPdf(users.G, { value1: String(reportIds.BF), bookingId: "BF" });
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.ok(!JSON.stringify(r.body).includes("250"), "balance leaked");
  const data = await portalData(users.G, "BF");
  assert.equal(data.status, 403);
  const chk = await downloadCheck(users.G, { value1: "BF" });
  assert.equal(chk.status, 403);
  const sneaky = await downloadCheck(users.G, { value1: "BG", reportId: String(reportIds.BF) });
  assert.equal(sneaky.status, 403, "every key must be access-checked");
});

await check("free reports pass: positive wallet, paise noise, lab and lab-staff bookings", async () => {
  for (const id of ["BG", "BZ", "BA", "BL"]) {
    const r = await downloadCheck(users.admin, { value1: String(reportIds[id]), bookingId: id });
    assert.equal(r.status, 200, `${id}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.downloadable, true);
  }
  const g = await downloadCheck(users.G, { value1: "BG" });
  assert.equal(g.status, 200);
});

await check("browser-print check refuses the held report", async () => {
  const r = await downloadCheck(users.salesStaff, { value1: String(reportIds.BF), bookingId: "BF" });
  assertHeld(r);
});

await check("merge: one held report stops the whole merge and every held booking is listed", async () => {
  const ok = await mergePdfs(users.admin, [String(reportIds.BG), String(reportIds.BF), String(reportIds.BS), String(reportIds.BK)]);
  assertHeld(ok);
  assert.deepEqual(ok.body.holds.map((h) => h.bookingId).sort(), ["BF", "BK", "BS"]);
  assert.match(ok.body.message, /^3 of the selected reports cannot be downloaded/);
  assert.match(ok.body.message, /Franchise One \(Super Franchisee, centre-one\): balance -₹250\.50 \(booking BF, BS\)/);
  assert.match(ok.body.message, /Sub Centre \(Franchisee, sub-centre\): balance -₹10\.00 \(booking BK\)/);
  assert.match(ok.body.message, /Nothing was downloaded/);
  // Booking IDs instead of report ids are caught as well.
  assertHeld(await mergePdfs(users.admin, ["BG", "BF"]), "booking ids");
  assertHeld(await mergePdfs(users.F, [String(reportIds.BF), String(reportIds.BK)]), "franchise");
});

await check("portal report data: franchise gets nothing, the lab gets the report marked as held", async () => {
  const f = await portalData(users.F, "BF");
  assertHeld(f, "F");
  const fs2 = await portalData(users.FS, String(reportIds.BF));
  assertHeld(fs2, "FS");
  const lab = await portalData(users.admin, "BF");
  assert.equal(lab.status, 200, JSON.stringify(lab.body || lab.error?.message));
  assert.equal(String(lab.body._id), String(reportIds.BF));
  assert.equal(lab.body.walletHold.code, "WALLET_NEGATIVE");
  assert.equal(lab.body.walletHold.account.name, "Franchise One");
  const free = await portalData(users.admin, "BG");
  assert.equal(free.status, 200);
  assert.equal(free.body.walletHold, undefined);
  const gOwn = await portalData(users.G, "BG");
  assert.equal(gOwn.status, 200);
});

await check("public QR / WhatsApp page: data and PDF refused, no wallet or balance disclosed", async () => {
  for (const r of [await publicData("BF"), await publicData(String(reportIds.BF)), await publicPdf(String(reportIds.BF))]) {
    assertHeld(r);
    assert.equal(r.body.title, "Report on hold");
    const { code: _code, ...shown } = r.body;
    const raw = JSON.stringify(shown);
    assert.ok(!/250|wallet|balance|super franchisee/i.test(raw), `wallet details leaked: ${raw}`);
    assert.equal(r.body.holds, undefined);
    assert.equal(r.body.account, undefined);
    assert.equal(r.body.contact.phone, "9822222222");
    assert.match(r.body.message, /Please contact Franchise One on 9822222222/);
  }
  const free = await publicData("BG");
  assert.equal(free.status, 200, JSON.stringify(free.body));
});

await check("email: a held report is not mailed and the upload is removed", async () => {
  const byReport = await sendMail({ reportId: String(reportIds.BF) });
  assert.equal(byReport.status, 402, JSON.stringify(byReport.body));
  assert.equal(byReport.body.code, "WALLET_NEGATIVE");
  assert.ok(!/250|Franchise One/.test(JSON.stringify(byReport.body)), "unauthenticated route disclosed account details");
  assert.equal(byReport.fileLeft, false, "uploaded PDF left on disk");
  const byBooking = await sendMail({ bookingId: "BF" });
  assert.equal(byBooking.status, 402);
  // A free report gets past the hold (and then stops at the missing mail transport).
  const free = await sendMail({ reportId: String(reportIds.BG) });
  assert.equal(free.status, 503, JSON.stringify(free.body));
});

await check("Print Settings Save on a held sample report still saves the lab's settings", async () => {
  const r = await getPdf(users.admin, {
    value1: String(reportIds.BF), persistCustomization: true, explicitPrintSettingsSave: true,
    headermargin: "3.1", footermargin: "1.9", selectedFontSize: "13", showInvest: false,
  });
  assertHeld(r);
  assert.equal(r.body.settingsSaved, true);
  const saved = await db.collection("defaultsettings").findOne({ tenantId: T });
  assert.ok(saved, "settings not saved");
  assert.equal(String(saved.headermargin), "3.1");
  assert.equal(saved.hasUserSavedPrintSettings, true);
  // A plain print of a held report writes nothing.
  const before = JSON.stringify(await db.collection("defaultsettings").findOne({ tenantId: T }));
  assertHeld(await getPdf(users.admin, { value1: String(reportIds.BF), investigationmargin: 999 }));
  const after = JSON.stringify(await db.collection("defaultsettings").findOne({ tenantId: T }));
  assert.equal(after, before, "a held plain print changed the lab settings");
});

await check("recharge releases the report immediately; going negative again holds it again", async () => {
  await setWallet(F, 0);
  assert.equal((await downloadCheck(users.admin, { value1: "BF" })).status, 200);
  assert.equal((await publicData("BF")).status, 200);
  await setWallet(F, -0.01);
  assertHeld(await downloadCheck(users.admin, { value1: "BF" }));
  await setWallet(F, -250.5);
});

await check("a failed wallet check refuses the download (fails closed)", async () => {
  const original = User.findOne;
  User.findOne = () => { throw new Error("db down"); };
  try {
    const r = await getPdf(users.admin, { value1: String(reportIds.BG) });
    assert.equal(r.status, 500, JSON.stringify(r.body));
    assert.match(r.body.message, /Could not check the wallet balance/);
    assert.ok(!r.sent);
    const m = await mergePdfs(users.admin, [String(reportIds.BG), String(reportIds.BA)]);
    assert.equal(m.status, 500);
    assert.ok(!m.sent);
    const p = await publicPdf(String(reportIds.BG));
    assert.equal(p.status, 500);
    assert.ok(!p.sent);
  } finally {
    User.findOne = original;
  }
});

await mongoose.connection.db.dropDatabase();
await mongoose.disconnect();
if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll report wallet hold checks passed");

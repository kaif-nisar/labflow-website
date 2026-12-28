// Integration test: Smart Report (patient-friendly PDF). Runs against a THROWAWAY
// local MongoDB and renders real PDFs with the local Chrome.
//
// The test DROPS its database. It refuses to run unless SMART_REPORT_TEST_URI
// points at localhost / 127.0.0.1 and the database name contains "smart_report_test":
//
//   mongod --port 27994 --dbpath <empty dir>
//   SMART_REPORT_TEST_URI="mongodb://127.0.0.1:27994/labflow_smart_report_test" \
//     node tests/smart-report-integration.test.mjs [folder for the sample PDFs]
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const URI = process.env.SMART_REPORT_TEST_URI || "";
let parsed = null;
try { parsed = new URL(URI); } catch { parsed = null; }
const dbName = parsed ? decodeURIComponent(parsed.pathname.replace(/^\//, "")) : "";
if (!parsed || parsed.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) || !/smart_report_test/i.test(dbName)) {
  console.log("SKIP  smart report integration test - set SMART_REPORT_TEST_URI to a LOCAL throwaway database whose name contains 'smart_report_test'");
  process.exit(0);
}

const { default: mongoose } = await import("mongoose");
const { PDFDocument } = await import("pdf-lib");
const api = await import("../src/controllers/smartReport.controller.js");
const { buildSmartReportData, gradeResult, parseReference, renderSmartReportBody } = await import("../src/utils/smartReport/report.js");

const results = [];
const check = async (name, fn) => {
  try {
    await fn();
    results.push(`PASS  ${name}`);
  } catch (error) {
    results.push(`FAIL  ${name} -> ${error.message}`);
    process.exitCode = 1;
  }
};

/* --------------------------------------------------------------- grading */
const grade = (value, reference) => gradeResult(value, parseReference(reference));
for (const [value, reference, expected] of [
  ["30", "27.0 - 32.0", "normal"], ["27", "27.0 - 32.0", "normal"], ["26.9", "27.0 - 32.0", "low"], ["33", "27.0 - 32.0", "high"],
  ["2.1", "Normal : <2.0", "high"], ["1", "Normal : &lt;2.0", "normal"], ["12", "&lt;10", "high"], ["1,60,000", "150000 - 450000", "normal"],
  ["7", "0 - 5 WBC / hpf", "high"], ["Negative", "NEGATIVE", "normal"], ["Positive", "NEGATIVE", "abnormal"], ["Nil", "Absent", "normal"],
  ["Present (+)", "Absent", "abnormal"], ["Reactive", "NON-REACTIVE", "abnormal"],
  ["Present", "Absent - Present", "ungraded"], ["80", "Desirable: <100\nNear Optimal: 100 - 129\nBorderline: 130 - 159", "ungraded"],
  ["3", "< 2 : Non pregnant 5.4 - 393.4 : Pregnant", "ungraded"], ["1:160", "< 1:80 Negative", "ungraded"], ["5", ".", "ungraded"],
  ["5", null, "ungraded"], ["<0.5", "0 - 1", "ungraded"], ["Yellow", "Pale Yellow", "ungraded"],
]) {
  await check(`grade ${value} against ${JSON.stringify(reference)}`, () => assert.equal(grade(value, reference), expected));
}
const flagged = (value, reference, highLow, isAbnormal = true) =>
  buildSmartReportData({ report: { CategoryAndTest: [{ tests: [{ testName: "X", value, reference, highLow, isAbnormal }] }] } }).results[0].status;
await check("the lab's own H/L mark is used when the value is not a plain number", () => {
  assert.equal(flagged("8-10", "0 - 5 WBC / hpf", "H"), "high");
  assert.equal(flagged("10.8.", "12.0 - 15.0", ""), "abnormal");
  assert.equal(flagged("47", "Desirable : 0 - 40 Optimal : 40 - 59 Undesirable : < 40", "H"), "ungraded");
});

/* ------------------------------------------------------------------ seed */
await mongoose.connect(URI);
await mongoose.connection.db.dropDatabase();
const db = mongoose.connection.db;
const id = () => new mongoose.Types.ObjectId();
const T = id(), T2 = id(), A = id(), F = id(), K = id(), G = id();
await db.collection("tenants").insertOne({ _id: T, name: "Test Lab", modelType: "3layer", adminDetails: { userId: A } });
const account = (_id, role, createdBy, bookingWallet) => ({ _id, username: String(_id), email: `${_id}@example.test`, fullName: `${role} test`, role, tenantId: T, createdBy, parentUser: createdBy, bookingWallet });
await db.collection("users").insertMany([account(A, "admin", null, 0), account(F, "superFranchisee", A, 100), account(K, "franchisee", F, 100), account(G, "superFranchisee", A, 100)]);

const cell = (name) => `&lt;td class="test-name">&lt;div class="test-name-cell">${name}&lt;/div>&lt;/td>`;
const row = (name, value, reference, unit = "", extra = {}) => ({ testName: cell(name), value, reference, unit, ...extra });
const report = (bookingId, reportedOn, hemoglobin, extra = {}) => ({
  tenantId: T, bookingId, patientName: "test & patient", year: "45 Years", gender: "Male", patientPhone: "-", total: 100,
  doctorName: "Dr. Sample", reportedOn, signOff: true, status: "completed",
  CategoryAndTest: [
    { category: "HAEMATOLOGY", title: "COMPLETE BLOOD COUNT", tests: [
      row("Hemoglobin", hemoglobin, "13.0 - 17.0", "g/dl"), row("Total Leucocytes Count", "12400", "4000 - 11000", "cumm"),
      row("Platelet Count", "250", "150 - 410", "10^3/uL"), row("Differential Count", "", "", ""), row("MCV", ".", "83 - 101", "fL")] },
    { category: "BIOCHEMISTRY", title: "LIPID PROFILE", tests: [
      row("Total Cholesterol", "182", "Normal : &lt;200", "mg/dl"), row("LDL Cholesterol", "118", "Desirable: &lt;100\nNear Optimal: 100 - 129\nBorderline: 130 - 159", "mg/dl")] },
    { category: "CLINICAL PATHOLOGY", title: "URINE", tests: [row("Pus Cells", "8-10", "0 - 5 WBC / hpf", "", { highLow: "H", isAbnormal: true })] },
    { category: "DOCUMENT", title: "WIDAL", tests: [{ testName: "<p>Widal</p><table><tr><td>x</td></tr></table>", isDocumented: true }] },
  ],
  ...extra,
});
const booking = (bookingId, date, extra = {}) => ({ tenantId: T, bookingId, patientName: "test & patient", gender: "Male", year: "45 Years", patientPhone: "", status: "completed", createdBy: F, date: new Date(date), createdAt: new Date(date), ...extra });
await db.collection("testbookings").insertMany([
  booking("S1", "2026-12-20", { patientPhone: "9812345670" }), booking("S2", "2026-11-20", { patientPhone: "+91 98123 45670" }), booking("S3", "2026-11-02", { patientName: "Test  & Patient" }),
  booking("S4", "2026-10-20", { createdBy: G }), booking("S5", "2026-10-10", { gender: "Female" }), booking("S6", "2026-12-25"), booking("S7", "2026-12-21", { status: "pending" }),
  booking("S8", "2026-12-22", { patientName: "x-ray only" }), booking("S9", "2026-12-23", { patientName: "unsigned" }),
]);
await db.collection("reports").insertMany([
  report("S1", "2026-12-20T18:30", "11.8"), report("S2", "2026-11-20T10:00", "10.4"), report("S3", "2026-11-02T10:00", "9.6", { signOff: false }),
  report("S4", "2026-10-20T10:00", "8"), report("S7", "2026-12-21T10:00", "8"), report("S9", "2026-12-23T10:00", "8", { signOff: false }),
]);

/* --------------------------------------------------------------- helpers */
const call = (handler, req) => new Promise((resolve) => {
  const res = { statusCode: 200, headers: {}, set(k, v) { this.headers[k] = v; return this; }, setHeader(k, v) { this.headers[k] = v; }, status(c) { this.statusCode = c; return this; },
    json(body) { resolve({ status: this.statusCode, body }); return this; }, send(body) { resolve({ status: this.statusCode, body, headers: this.headers }); return this; } };
  handler({ body: {}, query: {}, method: "TEST", path: "", ...req }, res);
});
const tenantId = { _id: T, modelType: "3layer" };
const lab = { _id: A, role: "admin", tenantId, pdfFormat: "reportFormat1" };
const franchise = (_id, role, createdBy) => ({ _id, role, tenantId, createdBy: { _id: createdBy } });
const f = franchise(F, "superFranchisee", A), k = franchise(K, "franchisee", F), g = franchise(G, "superFranchisee", A);
const options = (user, bookingId) => call(api.getSmartReportOptions, { user, query: { bookingId } });
const pdf = (user, body) => call(api.downloadSmartReport, { user, body });
const save = (body, user = lab) => call(api.saveSmartReportNote, { user, body });
// Reading the text back needs pdfjs-dist, which the app itself does not use. Point PDFJS_PATH
// at any copy of pdfjs-dist/legacy/build/pdf.mjs; without it these checks are reported as SKIP.
const PDFJS = process.env.PDFJS_PATH ? pathToFileURL(path.resolve(process.env.PDFJS_PATH)).href : "";
const checkText = (name, fn) => (PDFJS ? check(name, fn) : results.push(`SKIP  ${name} (PDFJS_PATH is not set)`));
const pageText = async (buffer) => {
  const { getDocument } = await import(PDFJS);
  const doc = await getDocument({ data: new Uint8Array(buffer), verbosity: 0 }).promise;
  const pages = [];
  for (let i = 1; i <= doc.numPages; i += 1) {
    const { items } = await (await doc.getPage(i)).getTextContent();
    pages.push(items.filter((item) => item.str.trim()).sort((a, b) => b.transform[5] - a.transform[5]).map((item) => item.str));
  }
  return pages;
};
const setWallet = (bookingWallet) => db.collection("users").updateOne({ _id: F }, { $set: { bookingWallet } });

/* ---------------------------------------------------------------- access */
await check("earlier bookings: same account, name and gender only, phone match marked", async () => {
  const { body } = await options(lab, "S1");
  assert.deepEqual(body.data.history.map((h) => [h.bookingId, h.phoneMatch]), [["S2", true], ["S3", false]]);
});
await check("the booking franchise may open it, another franchise and a downline may not", async () => {
  assert.equal((await options(f, "S1")).status, 200);
  assert.equal((await options(g, "S1")).status, 403);
  assert.equal((await options(k, "S1")).status, 403);
});
await check("another lab does not see the booking", async () => assert.equal((await options({ ...lab, tenantId: { _id: T2 } }, "S1")).status, 404));
await check("pending and radiology-only bookings are refused", async () => {
  assert.equal((await pdf(lab, { bookingId: "S7" })).status, 409);
  assert.equal((await pdf(lab, { bookingId: "S8" })).status, 404);
});
await check("a franchise gets an unsigned report only after sign off", async () => {
  assert.equal((await pdf(f, { bookingId: "S9" })).body.code, "REPORT_NOT_SIGNED_OFF");
  assert.equal((await options(lab, "S9")).status, 200);
});
await check("a booking of someone else cannot be added as history", async () => assert.equal((await pdf(lab, { bookingId: "S1", historyBookingIds: ["S4"] })).status, 400));
await check("negative booking wallet holds the report for the lab and the franchise", async () => {
  await setWallet(-1);
  for (const user of [lab, f]) for (const run of [options(user, "S1"), pdf(user, { bookingId: "S1" })]) {
    const { status, body } = await run;
    assert.deepEqual([status, body.code], [402, "WALLET_NEGATIVE"]);
  }
  await setWallet(100);
});

/* ----------------------------------------------------------------- notes */
const drafts = (await call(api.listSmartReportNotes, { user: lab })).body.data;
const draft = (slug) => drafts.find((note) => note.slug === slug);
await check("only the lab manages notes and every built-in text starts as a draft", async () => {
  assert.equal((await call(api.listSmartReportNotes, { user: f })).status, 403);
  assert.equal((await save(draft("esr"), f)).status, 403);
  assert.ok(drafts.length > 10 && drafts.every((note) => !note.isApproved));
});
await check("approval needs a doctor name, a test name belongs to one note", async () => {
  assert.equal((await save({ ...draft("hemoglobin"), approve: true })).status, 400);
  assert.equal((await save({ ...draft("hemoglobin"), about: "Carries oxygen, &lt; test", approve: true, doctorName: "Dr. Approver" })).body.data.about, "Carries oxygen, < test");
  assert.equal((await save(draft("platelets"))).body.data.isApproved, false);
  assert.equal((await save({ title: "Haemoglobin", about: "x" })).status, 409);
});

/* ------------------------------------------------------------------- PDF */
const outDir = process.argv[2] || "";
await checkText("PDF: patient on every page, approved note only, trend, saved flags", async () => {
  const { status, body, headers } = await pdf(lab, { bookingId: "S1", historyBookingIds: ["S2", "S3"] });
  assert.equal(status, 200, JSON.stringify(body?.message));
  assert.equal(headers["Content-Type"], "application/pdf");
  if (outDir) fs.writeFileSync(path.join(outDir, "smart-report.pdf"), body);
  const pages = await pageText(body);
  pages.forEach((items) => assert.match(items[0], /Patient/));
  const text = pages.flat().join(" ").replace(/\s+/g, " ");
  for (const part of ["test & patient", "20 Dec 2026, 06:30 PM", "Carries oxygen, < test", "Dr. Approver", "9.6", "10.4", "COMPLETE BLOOD COUNT", "1 test(s) are still pending"]) assert.ok(text.includes(part), `missing: ${part}`);
  assert.ok(!text.includes("tiny blood cells"), "an unapproved draft was printed");
  assert.ok(!/test-name|&lt;/.test(text), "saved markup was printed");
});
await checkText("a franchise never gets results of an unsigned earlier report", async () => {
  const { body } = await pdf(f, { bookingId: "S1", historyBookingIds: ["S2", "S3"] });
  const text = (await pageText(body)).flat().join(" ");
  assert.ok(text.includes("10.4") && !text.includes("9.6"));
});
await check("letterhead: refused when none is saved, drawn under the page when there is one", async () => {
  assert.equal((await pdf(lab, { bookingId: "S1", withLetterhead: true })).status, 422);
  const image = fs.readdirSync("public", { recursive: true }).find((file) => /\.png$/i.test(file));
  await db.collection("templates").insertOne({ tenantId: T, template: `data:image/png;base64,${fs.readFileSync(path.join("public", image)).toString("base64")}` });
  const { status, body } = await pdf(lab, { bookingId: "S1", withLetterhead: true });
  if (status === 200) {
    if (outDir) fs.writeFileSync(path.join(outDir, "smart-report-letterhead.pdf"), body);
    assert.ok((await PDFDocument.load(body)).getPageCount() >= 1);
  }
  assert.equal(status, 200, body?.message);
});
await check("report text cannot inject markup", () => {
  const html = renderSmartReportBody(buildSmartReportData({ report: { CategoryAndTest: [{ title: "<script>x</script>A", tests: [{ testName: "A & B", value: '"><img src=x onerror=1>5', reference: "1 - 2" }] }] } }));
  assert.ok(!/<script|<img/.test(html));
});

await mongoose.connection.db.dropDatabase();
await mongoose.disconnect();
console.log(results.join("\n"));
console.log(`\n${results.filter((line) => line.startsWith("PASS")).length} passed, ${results.filter((line) => line.startsWith("FAIL")).length} failed`);
process.exit(process.exitCode || 0);

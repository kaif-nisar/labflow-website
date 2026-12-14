// Integration test: report sign-off gate + QR code, against a THROWAWAY local MongoDB.
//
// - A franchise downloads a report (single or merged) only after the lab signs it off.
// - A franchise download never rewrites the lab's print settings.
// - Only the lab signs off, and only its own reports.
// - The PDF shows the QR of a signed-off report even when the saved header
//   was captured while the QR block was still hidden (the old bug); a lab
//   print stores the corrected header.
//
// The test DROPS its database. It refuses to run unless SIGNOFF_GATE_TEST_URI
// points at localhost / 127.0.0.1 and the database name contains "signoff_gate_test":
//
//   mongod --port 27993 --dbpath <empty dir>
//   SIGNOFF_GATE_TEST_URI="mongodb://127.0.0.1:27993/labflow_signoff_gate_test" \
//     node tests/report-signoff-gate-integration.test.mjs
import assert from "node:assert/strict";

const URI = process.env.SIGNOFF_GATE_TEST_URI || "";
let parsed = null;
try {
    parsed = new URL(URI);
} catch {
    parsed = null;
}
const dbName = parsed ? decodeURIComponent(parsed.pathname.replace(/^\//, "")) : "";
if (!parsed || parsed.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) || !/signoff_gate_test/i.test(dbName)) {
    console.log("SKIP  report sign-off gate integration test - set SIGNOFF_GATE_TEST_URI to a LOCAL throwaway database whose name contains 'signoff_gate_test'");
    process.exit(0);
}

const { default: mongoose } = await import("mongoose");
const cheerio = await import("cheerio");
const pdfApi = await import("../src/controllers/pdfgenerator.controller.js");
const reportApi = await import("../src/controllers/reportData.controller.js");

await mongoose.connect(URI);
await mongoose.connection.db.dropDatabase();
const db = mongoose.connection.db;
const { ObjectId } = mongoose.Types;

/* ------------------------------------------------------------------ seed */
const T = new ObjectId();
const T2 = new ObjectId();
const A = new ObjectId();   // lab owner
const S = new ObjectId();   // lab staff
const F = new ObjectId();   // collection centre (franchisee)
const A2 = new ObjectId();  // owner of another lab

await db.collection("tenants").insertMany([
    { _id: T, name: "Sunrise Pathology", code: "SUN", modelType: "3layer", adminDetails: { userId: A } },
    { _id: T2, name: "Other Lab", code: "OTH", modelType: "2layer", adminDetails: { userId: A2 } },
]);
await db.collection("users").insertMany([
    { _id: A, username: "sunrise", email: "a@example.test", fullName: "sunrise lab", role: "admin", tenantId: T, pdfFormat: "reportFormat1" },
    { _id: S, username: "sunrise-staff", email: "s@example.test", fullName: "lab staff", role: "staff", parentRole: "admin", parentUser: A, createdBy: A, tenantId: T },
    { _id: F, username: "centre-one", email: "f@example.test", fullName: "centre one", role: "franchisee", tenantId: T, createdBy: A },
    { _id: A2, username: "other", email: "o@example.test", fullName: "other lab", role: "admin", tenantId: T2, pdfFormat: "reportFormat1" },
]);

const booking = (bookingId) => ({
    tenantId: T, bookingId, patientName: `patient ${bookingId}`, gender: "Female", patientPhone: "9000000000",
    tableData: [], selectedItems: [], payments: [], total: 100, status: "completed", createdBy: F, createdAt: new Date(),
});
await db.collection("testbookings").insertMany([booking("BS"), booking("BU")]);

const R_SIGNED = new ObjectId();
const R_UNSIGNED = new ObjectId();
for (const [_id, bookingId, signOff] of [[R_SIGNED, "BS", true], [R_UNSIGNED, "BU", false]]) {
    await db.collection("reports").insertOne({
        _id, tenantId: T, createdBy: A, bookingId, patientName: `patient ${bookingId}`, gender: "Female",
        status: "completed", signOff,
        CategoryAndTest: [{ category: "HAEMATOLOGY", tests: [{ testName: "Haemoglobin", value: "12.4" }] }],
    });
}

// Header saved by the old report page: QR block still has the hidden "sign" class.
const QR = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const buggyHeader = `<div class="report-details"><div class="report-details-innerDiv2"><div class="format1left2"><span>Patient</span></div><div class="sign click qr-div"><img id="qrimg" src="${QR}" style="display: block;"><div class="branding"><strong class="poweredby">Powered By</strong></div></div></div></div>`;
for (const [reportId, bookingId] of [[R_SIGNED, "BS"], [R_UNSIGNED, "BU"]]) {
    await db.collection("customizations").insertOne({
        tenantId: T, createdBy: A, reportId, bookingId,
        header: buggyHeader,
        htmlContent: '<div class="container2"><div class="section"><table class="test-table"><tbody><tr><td>Haemoglobin</td><td>12.4</td></tr></tbody></table></div></div>',
        cssContent: ".sign { display: none !important; }",
        footer: '<div class="signed-off-div"><div class="signed-off-div2"></div></div>',
    });
}
await db.collection("defaultpdfsettings").insertOne({ tenantId: T, createdBy: A, headermargin: "3.1", footermargin: "1.2", selectedFontSize: 13 });

/* -------------------------------------------------------------- helpers */
function call(handler, req) {
    return new Promise((resolve) => {
        const res = {
            statusCode: 200,
            headers: {},
            set(name, value) { this.headers[name] = value; return this; },
            setHeader(name, value) { this.headers[name] = value; return this; },
            status(code) { this.statusCode = code; return this; },
            json(payload) { resolve({ status: this.statusCode, body: payload }); return this; },
            send(payload) { resolve({ status: this.statusCode, body: payload, sent: true }); return this; },
            end(payload) { resolve({ status: this.statusCode, body: payload, sent: true }); return this; },
        };
        const next = (error) => resolve({ status: error?.statusCode || 500, error });
        handler({
            body: {}, params: {}, query: {}, protocol: "https",
            get: (name) => (String(name).toLowerCase() === "host" ? "lab.example.test" : undefined),
            ...req,
        }, res, next);
    });
}

const tenant = { _id: T, modelType: "3layer", adminDetails: { userId: { _id: A, pdfFormat: "reportFormat1" } } };
const adminUser = { _id: A, role: "admin", pdfFormat: "reportFormat1", tenantId: tenant };
const staffUser = { _id: S, role: "staff", parentRole: "admin", parentUser: A, createdBy: { _id: A, role: "admin" }, tenantId: tenant };
const franchiseUser = { _id: F, role: "franchisee", createdBy: { _id: A, role: "admin", pdfFormat: "reportFormat1" }, tenantId: tenant };
const otherAdmin = { _id: A2, role: "admin", pdfFormat: "reportFormat1", tenantId: { _id: T2, modelType: "2layer" } };

const getPdf = (user, body) => call(pdfApi.getpdfcontroller, { user, body });
const mergePdfs = (user, reportIds) => call(pdfApi.mergePdfsController, { user, body: { reportIds, checkBox: true } });
const signOff = (user, value1, signoff) => call(reportApi.editReportsignofffieldController, { user, body: { value1, signoff } });
const isPdf = (r) => r.sent && r.body instanceof Uint8Array && Buffer.from(r.body).subarray(0, 5).toString() === "%PDF-";
const savedHeader = async (reportId) => (await db.collection("customizations").findOne({ reportId }))?.header || "";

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
await check("franchise: unsigned report is refused before any rendering", async () => {
    const r = await getPdf(franchiseUser, { value1: String(R_UNSIGNED), checkBox: true, headermargin: null, selectedFontSize: null });
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal(r.body.code, "REPORT_NOT_SIGNED_OFF");
    assert.match(r.body.message, /BU is not signed off/);
    assert.ok(!r.sent, "a PDF was sent");
});

await check("franchise: merge with one unsigned report is refused and names it", async () => {
    const r = await mergePdfs(franchiseUser, [String(R_SIGNED), String(R_UNSIGNED)]);
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.deepEqual(r.body.bookingIds, ["BU"]);
});

await check("franchise cannot sign off a report", async () => {
    const r = await signOff(franchiseUser, String(R_UNSIGNED), true);
    assert.equal(r.status, 403);
    const doc = await db.collection("reports").findOne({ _id: R_UNSIGNED });
    assert.equal(doc.signOff, false);
});

await check("another lab cannot sign off this lab's report", async () => {
    const r = await signOff(otherAdmin, String(R_UNSIGNED), true);
    assert.equal(r.status, 400);
    assert.equal((await db.collection("reports").findOne({ _id: R_UNSIGNED })).signOff, false);
});

await check("lab staff can sign off, and a string flag is stored as a boolean", async () => {
    const on = await signOff(staffUser, "BU", "true");
    assert.equal(on.status, 200, JSON.stringify(on.body || on.error?.message));
    assert.equal((await db.collection("reports").findOne({ _id: R_UNSIGNED })).signOff, true);
    const off = await signOff(adminUser, String(R_UNSIGNED), false);
    assert.equal(off.status, 200);
    assert.equal((await db.collection("reports").findOne({ _id: R_UNSIGNED })).signOff, false);
});

await check("franchise: signed-off report downloads as a PDF and changes no lab settings", async () => {
    const before = await db.collection("defaultpdfsettings").findOne({ tenantId: T });
    const r = await getPdf(franchiseUser, {
        value1: String(R_SIGNED), checkBox: true, headermargin: null, footermargin: null,
        selectedFontSize: null, RowSpacing: null, HighLow: null, BoldRow: null, showInvest: null,
    });
    assert.ok(isPdf(r), `expected a PDF, got ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    const after = await db.collection("defaultpdfsettings").findOne({ tenantId: T });
    assert.equal(after.headermargin, before.headermargin);
    assert.equal(after.footermargin, before.footermargin);
    assert.equal(after.selectedFontSize, before.selectedFontSize);
    assert.equal(await savedHeader(R_SIGNED), buggyHeader, "a franchise download must not rewrite the saved report");
});

await check("lab print of a signed-off report stores the header with the QR shown", async () => {
    const r = await getPdf(adminUser, { value1: String(R_SIGNED), checkBox: true });
    assert.ok(isPdf(r), `expected a PDF, got ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
    const $ = cheerio.load(await savedHeader(R_SIGNED), null, false);
    assert.equal($(".qr-div").length, 1);
    assert.equal($(".qr-div").hasClass("sign"), false, "QR block must be visible");
    assert.equal($("#qrimg").attr("src"), QR);
});

await check("lab print of an unsigned report keeps the QR hidden", async () => {
    const shown = buggyHeader.replace("sign click qr-div", "click qr-div");
    await db.collection("customizations").updateOne({ reportId: R_UNSIGNED }, { $set: { header: shown } });
    const r = await getPdf(adminUser, { value1: String(R_UNSIGNED), checkBox: true });
    assert.ok(isPdf(r), `expected a PDF, got ${r.status}`);
    const $ = cheerio.load(await savedHeader(R_UNSIGNED), null, false);
    assert.equal($(".qr-div").hasClass("sign"), true);
});

await check("franchise: merge of signed-off reports works after the lab signs off", async () => {
    assert.equal((await signOff(adminUser, String(R_UNSIGNED), true)).status, 200);
    const r = await mergePdfs(franchiseUser, [String(R_SIGNED), String(R_UNSIGNED)]);
    assert.ok(isPdf(r), `expected a PDF, got ${r.status} ${JSON.stringify(r.body).slice(0, 300)}`);
});

await mongoose.connection.db.dropDatabase();
await mongoose.disconnect();
if (failures) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
}
console.log("\nAll report sign-off gate checks passed");

// Integration test: radiology (X-Ray / USG) set-up, booking, draft -> sign ->
// amend, versions, permissions, PC&PNDT guards, Form F, public link gates,
// against a THROWAWAY local MongoDB.
//
// The test DROPS its database. It refuses to run unless RADIOLOGY_TEST_URI
// points at localhost / 127.0.0.1 and the database name contains "radiology_test":
//
//   mongod --port 27996 --dbpath <empty dir>
//   RADIOLOGY_TEST_URI="mongodb://127.0.0.1:27996/labflow_radiology_test" \
//     node tests/radiology-integration.test.mjs
//
// PDFs are not rendered here (Chrome): the UI run covers them.
import assert from "node:assert/strict";

const URI = process.env.RADIOLOGY_TEST_URI || "";
let parsed = null;
try {
  parsed = new URL(URI);
} catch {
  parsed = null;
}
const dbName = parsed ? decodeURIComponent(parsed.pathname.replace(/^\//, "")) : "";
if (!parsed || parsed.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) || !/radiology_test/i.test(dbName)) {
  console.log("SKIP  radiology integration test - set RADIOLOGY_TEST_URI to a LOCAL throwaway database whose name contains 'radiology_test'");
  process.exit(0);
}

process.env.ACCESS_TOKEN_SECRET ||= "test-access-secret";
process.env.REFRESH_TOKEN_SECRET ||= "test-refresh-secret";

const { default: mongoose } = await import("mongoose");
const { newBooking } = await import("../src/models/NewBooking.model.js");
const { testSchema } = await import("../src/models/newTest.model.js");
const { RadiologyReport, RadiologyReportVersion, RadiologyTemplate } = await import("../src/models/radiology.model.js");
const bookingApi = await import("../src/controllers/NewBooking.controller.js");
const setup = await import("../src/controllers/radiologySetup.controller.js");
const rad = await import("../src/controllers/radiologyReport.controller.js");
const access = await import("../src/utils/radiology/access.js");
const { buildReportBodyHtml } = await import("../src/utils/radiology/pdf.js");
const { fetchCatalogDocuments, buildBaseBookingCatalog } = await import("../src/utils/doctorPricing.js").catch(() => ({}));
const { STARTER_STUDIES } = await import("../src/utils/radiology/catalog.js");
const calc = await import("../public/js/radiologyCalc.mjs");

await mongoose.connect(URI);
await mongoose.connection.db.dropDatabase();
const db = mongoose.connection.db;
const { ObjectId } = mongoose.Types;

/* ------------------------------------------------------------------ seed */
const T = new ObjectId();
const A = new ObjectId();   // admin
const SV = new ObjectId();  // lab staff: view reports only
const SM = new ObjectId();  // lab staff: view + manage tests
const SF = new ObjectId();  // super franchisee (books its own patients)
const SF2 = new ObjectId(); // another super franchisee
const CBC = new ObjectId();
const future = new Date(Date.now() + 365 * 86400000);
const lab = { _id: T, name: "City Imaging", modelType: "2layer" };
await db.collection("tenants").insertOne({ ...lab, code: "RADCITY", subscriptionPlan: { isActive: true, endDate: future } });

const base = (id, username, role, createdBy, extra = {}) => ({
  _id: id,
  username,
  email: `${username.replace(/\//g, ".")}@example.test`,
  fullName: username,
  role,
  tenantId: T,
  createdBy,
  parentUser: createdBy,
  isActive: true,
  bookingWallet: 0,
  password: "$2a$10$abcdefghijklmnopqrstuv",
  ...extra,
});
await db.collection("users").insertMany([
  base(A, "cityimg", "admin", null, { bookingWallet: 100000 }),
  base(SV, "desk-view", "staff", A, { parentRole: "admin", permissions: { canViewReports: true } }),
  base(SM, "desk-manage", "staff", A, { parentRole: "admin", permissions: { canViewReports: true, canManageTest: true } }),
  base(SF, "cityimg/sf1", "superFranchisee", A, { parentRole: "admin", bookingWallet: 5000 }),
  base(SF2, "cityimg/sf2", "superFranchisee", A, { parentRole: "admin", bookingWallet: 5000 }),
]);
const testCollection = testSchema.collection.name;
await db.collection(testCollection).insertOne({ _id: CBC, Name: "CBC", Short_name: "CBC", Price: 80, final_price: 300, sampleType: "EDTA", tenantId: T, bookingCode: 1 });

const userOf = (id, extra = {}) => ({ ...extra, _id: id, tenantId: lab });
const actors = {
  admin: () => userOf(A, { role: "admin", username: "cityimg", fullName: "city admin" }),
  staffView: () => userOf(SV, { role: "staff", parentRole: "admin", parentUser: A, createdBy: { _id: A, role: "admin", username: "cityimg" }, fullName: "desk view", permissions: { canViewReports: true } }),
  staffManage: () => userOf(SM, { role: "staff", parentRole: "admin", parentUser: A, createdBy: { _id: A, role: "admin", username: "cityimg" }, fullName: "desk manage", permissions: { canViewReports: true, canManageTest: true } }),
  sf: () => userOf(SF, { role: "superFranchisee", username: "cityimg/sf1", fullName: "sf one" }),
  sf2: () => userOf(SF2, { role: "superFranchisee", username: "cityimg/sf2", fullName: "sf two" }),
};

function call(handler, { user, body = {}, query = {}, params = {}, files } = {}) {
  return new Promise((resolve) => {
    const headers = {};
    const res = {
      statusCode: 200,
      headersSent: false,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.headersSent = true; resolve({ status: this.statusCode, body: payload, headers }); return this; },
      send(payload) { this.headersSent = true; resolve({ status: this.statusCode, body: payload, headers }); return this; },
      set() { return this; },
      setHeader(k, v) { headers[k.toLowerCase()] = v; return this; },
    };
    const next = (error) => resolve({ status: error?.statusCode || (error ? 500 : 200), body: { message: error?.message }, next: !error });
    Promise.resolve(handler({ user, body, query, params, headers: {}, cookies: {}, files, method: "TEST", path: "/test" }, res, next)).catch(next);
  });
}
const middleware = (mw, user) => new Promise((resolve) => {
  const res = { status(code) { this.code = code; return this; }, json(body) { resolve({ status: this.code, body }); return this; } };
  mw({ user }, res, () => resolve({ status: 0, next: true }));
});
const dataOf = (r) => r.body?.data ?? r.body;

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

let seq = 0;
const nextCode = (prefix = "RB") => { seq += 1; return `${prefix}${7000 + seq}`; };
function rowsFor(items) {
  const bySample = new Map();
  for (const item of items) {
    if (!bySample.has(item.sample)) bySample.set(item.sample, []);
    bySample.get(item.sample).push(item);
  }
  return [...bySample.entries()].map(([sample, list]) => {
    const code = nextCode();
    return { typeOfSample: sample, barcodeId: code, confirmBarcodeId: code, testName: list.map((i) => i.name).join(", "), ids: list.map((i) => ({ id: String(i.id), collectionName: "test" })) };
  });
}
function bookingBody(items, extra = {}) {
  return {
    barcodeId: nextCode("RAD"),
    patientName: "sita devi",
    year: "28 Years",
    gender: "Female",
    patientPhone: "+91 98765 43210",
    doctorName: "Dr. Mehta",
    tableData: JSON.stringify(rowsFor(items)),
    testIds: JSON.stringify(items.map((i) => String(i.id))),
    selectedItems: JSON.stringify(items.map((i) => ({ itemId: String(i.id), itemType: "test" }))),
    ...extra,
  };
}
const enc = (html) => encodeURIComponent(html || "");
/** The editor's save payload for a report object. */
function payloadOf(report, patch = {}) {
  return {
    templateId: report.templateId || "",
    templateName: report.templateName,
    views: report.views || [],
    laterality: report.laterality || "",
    referringDoctor: report.referringDoctor || "",
    radiologistId: report.radiologistId || "",
    imageLayout: report.imageLayout,
    sections: report.sections.map((s) => ({ ...s, html: enc(s.html), normalText: enc(s.normalText) })),
    images: [],
    pregnant: Boolean(report.pcpndt?.formFRequired),
    ...(report.obstetric ? { obstetric: (({ computed, ...ob }) => ob)(report.obstetric) } : {}),
    ...(report.pcpndt?.formF ? { formF: report.pcpndt.formF } : {}),
    ...patch,
  };
}
const setHtml = (report, role, html) => { report.sections.find((s) => s.role === role).html = html; };

/* ================================================================ set-up */
const study = {};
await check("permissions: only the admin / staff with Manage tests change set-up; franchises are not lab side", async () => {
  assert.equal((await middleware(access.requireSetupRights, actors.admin())).next, true);
  assert.equal((await middleware(access.requireSetupRights, actors.staffManage())).next, true);
  assert.equal((await middleware(access.requireSetupRights, actors.staffView())).status, 403);
  assert.equal((await middleware(access.requireSetupRights, actors.sf())).status, 403);
  assert.equal((await middleware(access.requireLabSide, actors.staffView())).next, true);
  assert.equal((await middleware(access.requireLabSide, actors.sf())).status, 403);
});

await check("starter catalogue: install chosen studies with the admin's prices, templates and phrases", async () => {
  const cat = await call(setup.getCatalog, { user: actors.admin() });
  assert.equal(cat.status, 200, JSON.stringify(cat.body));
  assert.ok(dataOf(cat).studies.length >= 50);
  const r = await call(setup.installCatalog, {
    user: actors.admin(),
    body: { studies: [{ key: "xr-chest-pa", price: 350 }, { key: "usg-ob-growth", price: 1100 }, { key: "usg-abdomen", price: 1000 }, { key: "usg-thyroid" }], phrases: true },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(dataOf(r).studies, 4);
  assert.ok(dataOf(r).templates >= 4);
  assert.ok(dataOf(r).phrases > 40);
  const tests = await testSchema.find({ tenantId: T, "radiology.modality": { $exists: true } }).lean();
  for (const t of tests) study[t.radiology.catalogKey] = { id: t._id, name: t.Name, sample: t.sampleType, price: t.Price, templateId: t.radiology.templateId };
  assert.equal(study["xr-chest-pa"].price, 350);
  assert.equal(study["usg-thyroid"].price, 1000, "no price typed: the suggested price");
  assert.equal(study["xr-chest-pa"].sample, "X-Ray");
  assert.ok(study["xr-chest-pa"].templateId);
  const xr = tests.find((t) => t.radiology.catalogKey === "xr-chest-pa");
  assert.equal(xr.isActive, true);
  assert.equal(xr.isDocumentedTest, true);
  assert.ok(xr.bookingCode);
});

await check("starter catalogue install is idempotent (nothing duplicated or overwritten)", async () => {
  const before = await testSchema.countDocuments({ tenantId: T });
  const tpl = await RadiologyTemplate.countDocuments({ tenantId: T });
  const r = await call(setup.installCatalog, { user: actors.admin(), body: { studies: [{ key: "xr-chest-pa", price: 1 }], phrases: true } });
  assert.equal(r.status, 200);
  assert.equal(dataOf(r).studies, 0);
  assert.equal(dataOf(r).phrases, 0);
  assert.equal(await testSchema.countDocuments({ tenantId: T }), before);
  assert.equal(await RadiologyTemplate.countDocuments({ tenantId: T }), tpl);
  assert.equal((await testSchema.findById(study["xr-chest-pa"].id).lean()).Price, 350, "price not overwritten");
});

let radiologist = null;
await check("radiologist: name, qualification, registration number; login link must be a lab account", async () => {
  const bad = await call(setup.createRadiologist, { user: actors.admin(), body: { name: "Dr. X", userId: String(SF) } });
  assert.equal(bad.status, 400);
  const r = await call(setup.createRadiologist, { user: actors.admin(), body: { name: "Dr. Anil Rao", qualification: "MBBS, MD (Radiodiagnosis)", regNo: "KMC 12345", isDefault: true } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  radiologist = dataOf(r);
  assert.equal(radiologist.isDefault, true);
});

/* ============================================================== booking */
let mixed = null;
await check("booking: X-Ray + obstetric USG + CBC are booked and billed like any test (Price)", async () => {
  const items = [study["xr-chest-pa"], study["usg-ob-growth"], { id: CBC, name: "CBC", sample: "EDTA" }];
  const body = bookingBody(items);
  const r = await call(bookingApi.NewBookingcontroller, { user: actors.admin(), body });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  mixed = await newBooking.findOne({ bookingId: body.barcodeId }).lean();
  assert.ok(mixed);
  assert.equal(mixed.total, 350 + 1100 + 80);
});

await check("Enter Result (labreport) gets only pathology tests; radiology studies are listed for its banner", async () => {
  const r = await call(bookingApi.getTestNameController, { user: actors.admin(), body: { bookingId: mixed.bookingId } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const out = Array.isArray(r.body) ? r.body[0] : r.body;
  const names = (out.singleTests || []).map((t) => t.Name);
  assert.deepEqual(names, ["CBC"]);
  assert.deepEqual(out.radiologyStudies.map((s) => s.name).sort(), [study["usg-ob-growth"].name, study["xr-chest-pa"].name].sort());
});

await check("worklist: both studies pending today; status per booking for All Cases", async () => {
  const r = await call(rad.getWorklist, { user: actors.admin(), query: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rows = dataOf(r).rows.filter((x) => x.bookingId === mixed.bookingId);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((x) => x.status === "pending"));
  const s = await call(rad.getBookingsRadiologyStatus, { user: actors.admin(), body: { bookingIds: [mixed.bookingId] } });
  assert.equal(dataOf(s)[mixed.bookingId].total, 2);
  assert.equal(dataOf(s)[mixed.bookingId].radiologyOnly, false);
});

/* ============================================================ X-Ray flow */
let xr = null;
await check("X-Ray: opens an unsaved draft from the template with patient, referring doctor and radiologist", async () => {
  const r = await call(rad.openStudyReport, { user: actors.admin(), query: { bookingId: mixed.bookingId, testId: String(study["xr-chest-pa"].id) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  xr = dataOf(r).report;
  const ctx = dataOf(r).context;
  assert.equal(xr._id, null);
  assert.equal(xr.status, "pending");
  assert.equal(xr.referringDoctor, "Dr. Mehta");
  assert.equal(String(xr.radiologistId), String(radiologist._id), "default radiologist");
  assert.ok(xr.sections.some((s) => s.role === "impression"));
  assert.ok(xr.sections.some((s) => s.normalText), "template has normal text");
  assert.equal(ctx.canSign, true);
  assert.equal(ctx.booking.whatsappNumber, "919876543210");
  assert.equal(ctx.studies.length, 2);
});

await check("X-Ray: Normal fill + edit, first save creates the draft (revision 1); a stale save is refused", async () => {
  for (const s of xr.sections) if (s.normalText && s.role !== "history") s.html = s.normalText;
  setHtml(xr, "impression", "<p>No active lung parenchymal lesion. <b>Normal study.</b></p>");
  const r = await call(rad.saveReport, { user: actors.staffView(), body: { bookingId: mixed.bookingId, testId: String(study["xr-chest-pa"].id), data: payloadOf(xr) } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  xr = dataOf(r).report;
  assert.equal(xr.status, "draft");
  assert.equal(xr.revision, 1);
  assert.match(xr.sections.find((s) => s.role === "impression").html, /<b>Normal study\.<\/b>/);
  const stale = await call(rad.saveReport, { user: actors.admin(), body: { reportId: String(xr._id), revision: 0, data: payloadOf(xr) } });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.code, "REVISION_CONFLICT");
});

await check("X-Ray: script / event-handler HTML is stripped on save", async () => {
  setHtml(xr, "findings", '<p onclick="alert(1)">Heart size normal.<script>alert(2)</script><img src=x onerror=alert(3)></p>');
  const r = await call(rad.saveReport, { user: actors.admin(), body: { reportId: String(xr._id), revision: xr.revision, data: payloadOf(xr) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  xr = dataOf(r).report;
  const html = xr.sections.find((s) => s.role === "findings").html;
  assert.match(html, /Heart size normal/);
  assert.doesNotMatch(html, /script|onclick|onerror|<img/i);
});

await check("edited template: new reports and a reload get it, an open draft is told, another lab is untouched", async () => {
  const user = actors.admin();
  const id = String(study["usg-abdomen"].templateId);
  const body = bookingBody([study["usg-abdomen"]]);
  assert.equal((await call(bookingApi.NewBookingcontroller, { user, body })).status, 201);
  const where = { bookingId: body.barcodeId, testId: String(study["usg-abdomen"].id) };
  const open = async () => dataOf(await call(rad.openStudyReport, { user, query: where }));
  const save = await call(rad.saveReport, { user, body: { ...where, data: payloadOf((await open()).report) } });
  assert.equal(save.status, 201, JSON.stringify(save.body));
  assert.equal((await open()).context.templateChanged, false, "same template: no notice");

  const tpl = dataOf(await call(setup.getTemplate, { user, params: { id } }));
  const other = await RadiologyTemplate.create({ ...tpl, _id: new ObjectId(), tenantId: new ObjectId() });
  const target = tpl.sections.find((x) => x.role === "findings" && x.normalText);
  const put = await call(setup.updateTemplate, {
    user,
    params: { id },
    body: { ...tpl, sections: tpl.sections.map((x) => ({ ...x, normalText: enc(x === target ? "<p>EDITED BY LAB</p>" : x.normalText), defaultText: enc(x.defaultText) })) },
  });
  assert.equal(put.status, 200, JSON.stringify(put.body));

  const after = await open();
  assert.equal(after.context.templateChanged, true);
  assert.doesNotMatch(after.report.sections.find((x) => x.key === target.key).html, /EDITED BY LAB/, "the draft is not rewritten by itself");
  const fresh = dataOf(await call(rad.previewTemplateSwitch, { user, params: { templateId: id }, query: {} }));
  assert.match(fresh.sections.find((x) => x.key === target.key).html, /EDITED BY LAB/);
  await RadiologyReport.deleteOne({ _id: after.report._id });
  assert.match((await open()).report.sections.find((x) => x.key === target.key).html, /EDITED BY LAB/, "a new report has the edit");
  assert.doesNotMatch(JSON.stringify((await RadiologyTemplate.findById(other._id).lean()).sections), /EDITED BY LAB/);
  await RadiologyTemplate.deleteOne({ _id: other._id });
});

await check("X-Ray: staff without Manage tests (and no radiologist link) cannot sign", async () => {
  const r = await call(rad.finalizeReport, { user: actors.staffView(), params: { id: String(xr._id) }, body: { revision: xr.revision, confirm: true } });
  assert.equal(r.status, 403);
});

await check("X-Ray: signing needs the explicit review confirmation", async () => {
  const r = await call(rad.finalizeReport, { user: actors.admin(), params: { id: String(xr._id) }, body: { revision: xr.revision } });
  assert.equal(r.status, 400);
  assert.equal((await RadiologyReport.findById(xr._id).lean()).status, "draft");
});

await check("X-Ray: sign -> final v1, version snapshot, share token; booking keeps its pathology status", async () => {
  const r = await call(rad.finalizeReport, { user: actors.admin(), params: { id: String(xr._id) }, body: { revision: xr.revision, confirm: true } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  xr = dataOf(r).report;
  assert.equal(xr.status, "final");
  assert.equal(xr.version, 1);
  assert.equal(xr.radiologist.regNo, "KMC 12345");
  assert.equal(xr.shareToken, undefined, "token never sent to the editor");
  const saved = await RadiologyReport.findById(xr._id).select("+shareToken").lean();
  assert.ok(saved.shareToken.length >= 20);
  assert.equal(await RadiologyReportVersion.countDocuments({ reportId: xr._id }), 1);
  const b = await newBooking.findById(mixed._id).lean();
  assert.equal(b.status, mixed.status, "mixed booking: pathology drives the status");
});

await check("X-Ray: a signed report is locked (save and image upload refused)", async () => {
  const r = await call(rad.saveReport, { user: actors.admin(), body: { reportId: String(xr._id), revision: xr.revision, data: payloadOf(xr) } });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "REPORT_LOCKED");
  const img = await call(rad.uploadImages, { user: actors.admin(), params: { id: String(xr._id) }, files: [] });
  assert.equal(img.status, 409);
});

await check("Amend: reason required; old version kept; patients get v1 until the amendment is signed", async () => {
  const noReason = await call(rad.startAmendment, { user: actors.admin(), params: { id: String(xr._id) }, body: { reason: "x" } });
  assert.equal(noReason.status, 400);
  const r = await call(rad.startAmendment, { user: actors.admin(), params: { id: String(xr._id) }, body: { reason: "Typing error in impression" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  xr = dataOf(r).report;
  assert.equal(xr.status, "draft");
  assert.equal(xr.version, 1);
  setHtml(xr, "impression", "<p>Mild cardiomegaly. Lungs clear.</p>");
  const s = await call(rad.saveReport, { user: actors.admin(), body: { reportId: String(xr._id), revision: xr.revision, data: payloadOf(xr) } });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  xr = dataOf(s).report;
  const saved = await RadiologyReport.findById(xr._id).select("+shareToken").lean();
  const pub = await call(rad.getPublicReportMeta, { params: { id: String(xr._id) }, query: { id: String(T), k: saved.shareToken } });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  assert.equal(dataOf(pub).version, 1);
  assert.equal(dataOf(pub).amended, false);
  assert.equal(dataOf(pub).labName, "City Imaging");
});

await check("Amend: sign again -> amended v2; v1 snapshot unchanged; history lists both", async () => {
  const r = await call(rad.finalizeReport, { user: actors.admin(), params: { id: String(xr._id) }, body: { revision: xr.revision, confirm: true } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  xr = dataOf(r).report;
  assert.equal(xr.status, "amended");
  assert.equal(xr.version, 2);
  const v1 = await RadiologyReportVersion.findOne({ reportId: xr._id, version: 1 }).lean();
  const v2 = await RadiologyReportVersion.findOne({ reportId: xr._id, version: 2 }).lean();
  assert.match(v1.snapshot.sections.find((s) => s.role === "impression").html, /Normal study/);
  assert.match(v2.snapshot.sections.find((s) => s.role === "impression").html, /Mild cardiomegaly/);
  assert.equal(v2.reason, "Typing error in impression");
  const list = await call(rad.listVersions, { user: actors.admin(), params: { id: String(xr._id) } });
  assert.deepEqual(dataOf(list).versions.map((v) => v.version), [2, 1]);
  assert.ok(dataOf(list).audit.some((a) => a.action === "amend-started"));
});

await check("Amended line: shown by default, hidden by the lab setting, history kept", async () => {
  const line = /AMENDED REPORT \(version 2\)/;
  const html = async () => buildReportBodyHtml(await RadiologyReport.findById(xr._id).lean(), { settings: await access.loadRadiologySettings(T), fontStack: "Arial" });
  const saved = await RadiologyReport.findById(xr._id).select("+shareToken").lean();
  const meta = async () => dataOf(await call(rad.getPublicReportMeta, { params: { id: String(xr._id) }, query: { id: String(T), k: saved.shareToken } }));
  assert.match(await html(), line);
  assert.equal((await meta()).amended, true);

  let r = await call(setup.updateSettings, { user: actors.admin(), body: { showAmendedNote: false } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(dataOf(r).showAmendedNote, false);
  assert.doesNotMatch(await html(), /AMENDED REPORT/);
  assert.equal((await meta()).amended, false);
  assert.equal((await RadiologyReport.findById(xr._id).lean()).status, "amended");
  const list = await call(rad.listVersions, { user: actors.admin(), params: { id: String(xr._id) } });
  assert.deepEqual(dataOf(list).versions.map((v) => v.version), [2, 1]);

  // saving other settings leaves the choice alone
  await call(setup.updateSettings, { user: actors.admin(), body: { fontSize: 12 } });
  assert.doesNotMatch(await html(), /AMENDED REPORT/);
  r = await call(setup.updateSettings, { user: actors.admin(), body: { showAmendedNote: true } });
  assert.match(await html(), line);
});

await check("Amend can be discarded: back to the signed version", async () => {
  let r = await call(rad.startAmendment, { user: actors.admin(), params: { id: String(xr._id) }, body: { reason: "Second look" } });
  xr = dataOf(r).report;
  setHtml(xr, "impression", "<p>Something else</p>");
  r = await call(rad.saveReport, { user: actors.admin(), body: { reportId: String(xr._id), revision: xr.revision, data: payloadOf(xr) } });
  assert.equal(r.status, 200);
  r = await call(rad.cancelAmendment, { user: actors.admin(), params: { id: String(xr._id) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  xr = dataOf(r).report;
  assert.equal(xr.status, "amended");
  assert.match(xr.sections.find((s) => s.role === "impression").html, /Mild cardiomegaly/);
});

/* ======================================================= obstetric USG */
let ob = null;
await check("Obstetric USG: PC&PNDT applies, Form F required, obstetric block, no fetal-sex field anywhere", async () => {
  const r = await call(rad.openStudyReport, { user: actors.admin(), query: { bookingId: mixed.bookingId, testId: String(study["usg-ob-growth"].id) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  ob = dataOf(r).report;
  assert.equal(ob.pcpndt.applicable, true);
  assert.equal(ob.pcpndt.formFRequired, true);
  assert.ok(ob.obstetric);
  const text = JSON.stringify(ob).toLowerCase();
  assert.doesNotMatch(text, /fetal ?sex|foetal ?sex|gender of (the )?fetus/);
  const fetusKeys = Object.keys(ob.obstetric.fetuses[0]);
  assert.ok(!fetusKeys.some((k) => /sex|gender/i.test(k)));
});

await check("Obstetric USG: any wording revealing fetal sex is refused on save (422)", async () => {
  setHtml(ob, "findings", "<p>Single live intrauterine fetus. Male fetus noted.</p>");
  const r = await call(rad.saveReport, { user: actors.admin(), body: { bookingId: mixed.bookingId, testId: String(study["usg-ob-growth"].id), data: payloadOf(ob) } });
  assert.equal(r.status, 422);
  assert.equal(r.body.code, "PCPNDT_SEX_TERM");
  assert.equal(await RadiologyReport.countDocuments({ bookingId: mixed.bookingId, testId: study["usg-ob-growth"].id }), 0, "nothing saved");
});

const LMP = new Date(Date.now() - 34 * 7 * 86400000).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
await check("Obstetric USG: GA, Hadlock EFW and EDD are computed on save and match the formulas", async () => {
  setHtml(ob, "findings", "<p>Single live intrauterine fetus.</p>");
  ob.obstetric.lmp = LMP;
  ob.obstetric.fetuses = [{ label: "", cardiacActivity: "present", fhr: 142, bpd: 85, hc: 310, ac: 300, fl: 65, presentation: "Cephalic" }];
  ob.obstetric.afiQ1 = 4; ob.obstetric.afiQ2 = 3.5; ob.obstetric.afiQ3 = 3; ob.obstetric.afiQ4 = 3.5;
  const r = await call(rad.saveReport, { user: actors.admin(), body: { bookingId: mixed.bookingId, testId: String(study["usg-ob-growth"].id), data: payloadOf(ob) } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  ob = dataOf(r).report;
  const c = ob.obstetric.computed;
  const f = c.fetuses[0];
  // Hadlock 1985 (BPD, HC, AC, FL in cm): log10 EFW = 1.3596 - 0.00386 AC*FL + 0.0064 HC + 0.00061 BPD*AC + 0.0424 AC + 0.174 FL
  const expected = 10 ** (1.3596 - 0.00386 * 30 * 6.5 + 0.0064 * 31 + 0.00061 * 8.5 * 30 + 0.0424 * 30 + 0.174 * 6.5);
  assert.ok(Math.abs(f.efw - expected) <= 1, `EFW ${f.efw} vs ${expected.toFixed(0)}`);
  assert.equal(f.efw, Math.round(calc.efwHadlock({ bpd: 85, hc: 310, ac: 300, fl: 65 }).grams));
  assert.equal(c.gaByLmp.weeks, 34);
  const edd = new Date(`${LMP}T00:00:00Z`);
  edd.setUTCDate(edd.getUTCDate() + 280);
  assert.equal(c.eddByLmp, edd.toISOString().slice(0, 10), "Naegele: LMP + 280 days");
  assert.ok(f.ga.weeks >= 32 && f.ga.weeks <= 36, `composite GA ${f.ga.label}`);
  assert.equal(c.afi, 14);
  assert.ok(f.efwCentile !== null && f.efwCentile >= 0 && f.efwCentile <= 100);
});

await check("Obstetric USG: cannot be signed while Form F is incomplete", async () => {
  setHtml(ob, "impression", "<p>Single live intrauterine pregnancy of about 34 weeks.</p>");
  let r = await call(rad.saveReport, { user: actors.admin(), body: { reportId: String(ob._id), revision: ob.revision, data: payloadOf(ob) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  ob = dataOf(r).report;
  r = await call(rad.finalizeReport, { user: actors.admin(), params: { id: String(ob._id) }, body: { revision: ob.revision, confirm: true } });
  assert.equal(r.status, 422);
  assert.equal(r.body.code, "FINALIZE_BLOCKED");
  assert.ok(r.body.details.problems.some((p) => /Form F/.test(p)));
});

await check("Obstetric USG: complete Form F -> signed; serial number; register lists it; declaration printed", async () => {
  ob.pcpndt.formF = {
    ...ob.pcpndt.formF,
    livingChildren: 1, livingSons: 0, livingDaughters: 1, daughtersAges: "3",
    relativeRelation: "Husband", relativeName: "Ram Kumar",
    address: "12 MG Road, Bengaluru", lmpOrWeeks: LMP,
    indications: ["i", "ix"], procedures: ["ultrasound"],
    resultSummary: "Single live fetus, growth appropriate.",
  };
  let r = await call(rad.saveReport, { user: actors.admin(), body: { reportId: String(ob._id), revision: ob.revision, data: payloadOf(ob) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  ob = dataOf(r).report;
  r = await call(rad.finalizeReport, { user: actors.staffManage(), params: { id: String(ob._id) }, body: { revision: ob.revision, confirm: true } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  ob = dataOf(r).report;
  assert.equal(ob.status, "final");
  assert.match(ob.pcpndt.formF.serialNo, /^\d{6}-001$/);
  const month = ob.pcpndt.formF.procedureDate.slice(0, 7);
  const reg = await call(rad.getFormFRegister, { user: actors.admin(), query: { month } });
  assert.equal(reg.status, 200, JSON.stringify(reg.body));
  assert.equal(dataOf(reg).rows.length, 1);
  assert.equal(dataOf(reg).rows[0].formFComplete, true);
  const settings = await access.loadRadiologySettings(T);
  const html = buildReportBodyHtml(ob, { settings, fontStack: "Arial" });
  assert.match(html, /I have neither detected nor disclosed the sex of the fetus to anybody in any manner/);
  assert.match(html, /Hadlock/);
});

/* =========================================================== templates */
let customTpl = null;
await check("Templates: admin creates a custom template (computed volume across sections), clones, reorders", async () => {
  const body = {
    name: "USG Neck - custom", modality: "USG", viewOptions: ["Transverse", "Longitudinal"],
    sections: [
      { title: "Right lobe", role: "findings", kind: "measurements", normalText: enc("<p>Right lobe normal.</p>"), measurements: [{ label: "Length", key: "rtL", unit: "cm" }, { label: "Width", key: "rtW", unit: "cm" }, { label: "Depth", key: "rtD", unit: "cm" }, { label: "Volume", key: "rtVol", unit: "ml", calc: { type: "ellipsoid", inputs: ["rtL", "rtW", "rtD"], coef: 0.52 } }] },
      { title: "Totals", role: "findings", kind: "measurements", measurements: [{ label: "Total", key: "totVol", unit: "ml", calc: { type: "sum", inputs: ["rtVol"] } }] },
      { title: "Impression", role: "impression", kind: "text", required: true },
    ],
  };
  const r = await call(setup.createTemplate, { user: actors.staffManage(), body });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  customTpl = dataOf(r);
  assert.equal(customTpl.sections[0].normalText, "<p>Right lobe normal.</p>");
  assert.equal(customTpl.sections[1].measurements[0].calc.type, "sum", "a sum may use another section's field");
  const noImpression = await call(setup.createTemplate, { user: actors.admin(), body: { name: "Bad", modality: "USG", sections: [{ title: "Findings" }] } });
  assert.equal(noImpression.status, 400);
  const clone = await call(setup.cloneTemplate, { user: actors.admin(), params: { id: String(customTpl._id) } });
  assert.equal(clone.status, 201);
  assert.equal(dataOf(clone).name, "USG Neck - custom (copy)");
  const ids = [dataOf(clone)._id, customTpl._id];
  const ro = await call(setup.reorderTemplates, { user: actors.admin(), body: { ids } });
  assert.equal(ro.status, 200);
  const first = await RadiologyTemplate.findById(dataOf(clone)._id).lean();
  assert.equal(first.order, 1);
  const del = await call(setup.deleteTemplate, { user: actors.admin(), params: { id: String(dataOf(clone)._id) } });
  assert.equal(del.status, 200);
});

let neckStudy = null;
await check("Templates: a new study uses the custom template; its report computes the volume", async () => {
  const r = await call(setup.createStudy, { user: actors.admin(), body: { name: "USG Neck (custom)", modality: "USG", templateId: String(customTpl._id), price: 700 } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  neckStudy = dataOf(r);
  const inUse = await call(setup.deleteTemplate, { user: actors.admin(), params: { id: String(customTpl._id) } });
  assert.equal(inUse.status, 409, "a template used by a study is not deleted");
  const body = bookingBody([{ id: neckStudy._id, name: neckStudy.name, sample: "Ultrasound" }], { gender: "Male", patientName: "arun" });
  const b = await call(bookingApi.NewBookingcontroller, { user: actors.admin(), body });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  const open = await call(rad.openStudyReport, { user: actors.admin(), query: { bookingId: body.barcodeId, testId: String(neckStudy._id) } });
  const rep = dataOf(open).report;
  assert.equal(rep.templateName, "USG Neck - custom");
  rep.sections[0].values = { rtL: 4.5, rtW: 1.5, rtD: 1.4 };
  setHtml(rep, "impression", "<p>Normal.</p>");
  const s = await call(rad.saveReport, { user: actors.admin(), body: { bookingId: body.barcodeId, testId: String(neckStudy._id), data: payloadOf(rep) } });
  assert.equal(s.status, 201, JSON.stringify(s.body));
  const saved = dataOf(s).report;
  assert.equal(saved.sections[0].values.rtVol, Math.round(4.5 * 1.5 * 1.4 * 0.52 * 10) / 10);
  assert.equal(saved.sections[1].values.totVol, saved.sections[0].values.rtVol);
});

await check("Phrases: a shortcut is unique per lab", async () => {
  const r = await call(setup.createPhrase, { user: actors.admin(), body: { title: "My normal liver", shortcut: "myliv", html: enc("<p>Liver normal.</p>") } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const dup = await call(setup.createPhrase, { user: actors.admin(), body: { title: "Other", shortcut: "myliv", html: enc("<p>x</p>") } });
  assert.equal(dup.status, 409);
});

/* ====================================================== franchise access */
let fBooking = null;
let fReport = null;
await check("Franchise booking (radiology only): lab signs -> booking completed; franchise sees only its own", async () => {
  await testSchema.updateOne({ _id: study["xr-chest-pa"].id }, { $set: { assignedPrices: [{ userId: SF, assignedBy: A, price: 400, commission: 0 }, { userId: SF2, assignedBy: A, price: 400, commission: 0 }] } });
  const body = bookingBody([study["xr-chest-pa"]], { patientName: "gopal" });
  const b = await call(bookingApi.NewBookingcontroller, { user: actors.sf(), body });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  fBooking = await newBooking.findOne({ bookingId: body.barcodeId }).lean();
  const denied = await call(rad.openStudyReport, { user: actors.sf(), query: { bookingId: fBooking.bookingId, testId: String(study["xr-chest-pa"].id) } });
  assert.equal(denied.status, 404, "not reported yet: nothing to show the franchise");
  const open = await call(rad.openStudyReport, { user: actors.admin(), query: { bookingId: fBooking.bookingId, testId: String(study["xr-chest-pa"].id) } });
  const rep = dataOf(open).report;
  setHtml(rep, "impression", "<p>Normal chest radiograph.</p>");
  const s = await call(rad.saveReport, { user: actors.admin(), body: { bookingId: fBooking.bookingId, testId: String(study["xr-chest-pa"].id), data: payloadOf(rep) } });
  fReport = dataOf(s).report;
  const f = await call(rad.finalizeReport, { user: actors.admin(), params: { id: String(fReport._id) }, body: { revision: fReport.revision, confirm: true } });
  assert.equal(f.status, 200, JSON.stringify(f.body));
  const after = await newBooking.findById(fBooking._id).lean();
  assert.equal(after.status, "completed");
  assert.ok(after.reportedOn);
  const mine = await call(rad.getReport, { user: actors.sf(), params: { id: String(fReport._id) } });
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.equal(dataOf(mine).context.canEdit, false);
  assert.equal(dataOf(mine).context.canSign, false);
  const other = await call(rad.getReport, { user: actors.sf2(), params: { id: String(fReport._id) } });
  assert.equal(other.status, 403);
  const st = await call(rad.getBookingsRadiologyStatus, { user: actors.sf2(), body: { bookingIds: [fBooking.bookingId] } });
  assert.deepEqual(dataOf(st), {}, "another franchise's booking is not listed");
  const stMine = await call(rad.getBookingsRadiologyStatus, { user: actors.sf(), body: { bookingIds: [fBooking.bookingId] } });
  assert.equal(dataOf(stMine)[fBooking.bookingId].radiologyOnly, true);
});

await check("Wallet hold: booker's wallet below zero -> PDF, email and public link answer 402 WALLET_NEGATIVE", async () => {
  await db.collection("users").updateOne({ _id: SF }, { $set: { bookingWallet: -50 } });
  const pdf = await call(rad.getReportPdf, { user: actors.sf(), params: { id: String(fReport._id) }, query: {} });
  assert.equal(pdf.status, 402, JSON.stringify(pdf.body));
  assert.equal(pdf.body.code, "WALLET_NEGATIVE");
  const mail = await call(rad.emailReport, { user: actors.sf(), params: { id: String(fReport._id) }, body: { email: "a@example.test" } });
  assert.equal(mail.status, 402);
  const saved = await RadiologyReport.findById(fReport._id).select("+shareToken").lean();
  const pub = await call(rad.getPublicReportMeta, { params: { id: String(fReport._id) }, query: { id: String(T), k: saved.shareToken } });
  assert.equal(pub.status, 402);
  assert.equal(pub.body.code, "WALLET_NEGATIVE");
  await db.collection("users").updateOne({ _id: SF }, { $set: { bookingWallet: 5000 } });
});

await check("Public link: a wrong or missing key is a plain 404", async () => {
  const wrong = await call(rad.getPublicReportMeta, { params: { id: String(fReport._id) }, query: { id: String(T), k: "x".repeat(24) } });
  assert.equal(wrong.status, 404);
  const none = await call(rad.getPublicReportMeta, { params: { id: String(fReport._id) }, query: { id: String(T) } });
  assert.equal(none.status, 404);
});

/* ====================================================== disable a study */
await check("Disable a study: hidden from the booking catalogue; old bookings and reports still open", async () => {
  const r = await call(setup.updateStudy, { user: actors.admin(), params: { testId: String(study["usg-thyroid"].id) }, body: { isActive: false } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(dataOf(r).isActive, false);
  if (typeof fetchCatalogDocuments === "function") {
    const { tests } = await fetchCatalogDocuments({ req: { user: actors.admin(), query: {}, body: {} } });
    const names = (tests || []).map((d) => d.Name);
    assert.ok(!names.includes(study["usg-thyroid"].name), "disabled study not offered");
    assert.ok(names.includes(study["xr-chest-pa"].name));
  }
  const reopen = await call(rad.getReport, { user: actors.admin(), params: { id: String(xr._id) } });
  assert.equal(reopen.status, 200);
});

/* ============================================ the full starter catalogue */
await check("full catalogue: every modality installs, other names are saved and sent to the booking search", async () => {
  const cat = dataOf(await call(setup.getCatalog, { user: actors.admin() }));
  const modalities = new Set(cat.studies.map((s) => s.modality));
  for (const m of ["XRAY", "USG", "CT", "MRI", "MAMMO", "DEXA", "OTHER"]) assert.ok(modalities.has(m), `catalogue has ${m}`);
  assert.ok(cat.studies.length >= 200, `catalogue size ${cat.studies.length}`);
  assert.ok(cat.studies.find((s) => s.key === "xr-chest-pa").aliases.length > 0, "aliases listed");

  const before = await testSchema.countDocuments({ tenantId: T });
  const overview = dataOf(await call(setup.getOverview, { user: actors.admin() }));
  assert.equal(overview.catalogUpdate, null, "installed the current catalogue: no update banner");

  const keys = cat.studies.filter((s) => !s.installed && !s.nameTaken).map((s) => ({ key: s.key }));
  const r = await call(setup.installCatalog, { user: actors.admin(), body: { studies: keys, phrases: false } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(dataOf(r).studies, keys.length, JSON.stringify(dataOf(r).skipped));
  assert.equal(await testSchema.countDocuments({ tenantId: T }), before + keys.length);

  const ct = await testSchema.findOne({ tenantId: T, "radiology.catalogKey": "ct-brain-plain" }).lean();
  assert.ok(ct, "CT Brain installed");
  assert.equal(ct.sampleType, "CT Scan");
  assert.ok(ct.radiology.templateId, "CT template linked");
  assert.ok(Array.isArray(ct.aliases) && ct.aliases.some((a) => /ncct/i.test(a)), `CT aliases ${JSON.stringify(ct.aliases)}`);
  const mri = await testSchema.findOne({ tenantId: T, "radiology.modality": "MRI" }).lean();
  assert.equal(mri.sampleType, "MRI");
  for (const s of STARTER_STUDIES) {
    const tpl = await testSchema.findOne({ tenantId: T, "radiology.catalogKey": s.key }).select("radiology.templateId").lean();
    if (tpl) assert.ok(tpl.radiology.templateId, `${s.key} has a template`);
  }

  if (typeof buildBaseBookingCatalog === "function") {
    const catalog = await buildBaseBookingCatalog({ req: { user: actors.admin(), query: {}, body: {} } });
    const chest = catalog.tests.find((t) => t.itemName === study["xr-chest-pa"].name);
    assert.ok(chest, "chest X-Ray offered for booking");
    assert.ok((chest.aliases || []).length > 0, "installed before aliases existed: still gets the starter aliases");
    assert.ok((chest.searchTags || []).includes("X-Ray"), `tags ${JSON.stringify(chest.searchTags)}`);
    const ctItem = catalog.tests.find((t) => t.itemName === ct.Name);
    assert.ok((ctItem.searchTags || []).some((t) => /CT/.test(t)), `CT tags ${JSON.stringify(ctItem.searchTags)}`);
    const cbc = catalog.tests.find((t) => t.itemName === "CBC");
    if (cbc) assert.equal(cbc.aliases, undefined, "pathology test without other names sends none");
  }
});

await check("study other names: create / edit / clear through the Radiology page", async () => {
  const created = await call(setup.createStudy, {
    user: actors.admin(),
    body: { name: "CT Scan Wrist Custom", modality: "CT", price: 2500, aliases: "Wrist CT, CT Hand; Wrist CT, <b>bad</b>" },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = dataOf(created)._id;
  const saved = dataOf(created).aliases;
  assert.deepEqual(saved.slice(0, 2), ["Wrist CT", "CT Hand"], "split on , and ; with duplicates dropped");
  assert.equal(saved.length, 3);
  assert.ok(!saved.some((a) => /[<>]/.test(a)), "no markup kept");
  const edited = await call(setup.updateStudy, { user: actors.admin(), params: { testId: String(id) }, body: { aliases: ["Hand CT", "ct scan wrist custom"] } });
  assert.deepEqual(dataOf(edited).aliases, ["Hand CT"], "own name is dropped");
  const untouched = await call(setup.updateStudy, { user: actors.admin(), params: { testId: String(id) }, body: { price: 2600 } });
  assert.deepEqual(dataOf(untouched).aliases, ["Hand CT"], "not sent: kept");
  const cleared = await call(setup.updateStudy, { user: actors.admin(), params: { testId: String(id) }, body: { aliases: "" } });
  assert.deepEqual(dataOf(cleared).aliases, []);
  const tpl = await RadiologyTemplate.findOne({ tenantId: T, catalogKey: "ct-generic" }).lean();
  assert.ok(tpl, "generic CT template installed");
});

await mongoose.connection.db.dropDatabase();
await mongoose.disconnect();
if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll radiology checks passed");

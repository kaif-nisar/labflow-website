// Report templates: every study opens its own template, also in a lab whose
// studies were copied from another lab; normal text prefill; blanks; upgrade.
//
//   RADIOLOGY_TEST_URI="mongodb://127.0.0.1:27996/labflow_radiology_test_tpl" \
//     node tests/radiology-templates.test.mjs
//
// DROPS its database: runs only on localhost with "radiology_test" in the name.
import assert from "node:assert/strict";

const { STARTER_PHRASES, STARTER_STUDIES, STARTER_TEMPLATES, getStarterTemplate } = await import("../src/utils/radiology/catalog.js");
const { normalizeTemplatePayload } = await import("../src/utils/radiology/normalize.js");
const { sanitizeRichHtml } = await import("../src/utils/radiology/sanitize.js");
const { findFetalSexTerms } = await import("../public/js/radiologyCalc.mjs");
const { buildReportBodyHtml } = await import("../src/utils/radiology/pdf.js");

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
const done = () => {
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll template checks passed");
  process.exit(failures ? 1 : 0);
};

await check("catalogue: keys and names are unique; every study has a template of its modality", () => {
  assert.equal(new Set(STARTER_TEMPLATES.map((t) => t.key)).size, STARTER_TEMPLATES.length);
  assert.equal(new Set(STARTER_TEMPLATES.map((t) => t.name.toLowerCase())).size, STARTER_TEMPLATES.length);
  for (const s of STARTER_STUDIES) {
    const t = getStarterTemplate(s.template);
    assert.ok(t, `${s.key}: no template ${s.template}`);
    assert.equal(t.modality, s.modality, s.key);
  }
});

await check("catalogue: only 'other part' studies use a general template", () => {
  const general = STARTER_STUDIES.filter((s) => /generic$/.test(s.template)).map((s) => s.name);
  for (const name of general) assert.match(name, /other|doppler|any|region|part/i, name);
});

await check("catalogue: templates survive validation (no lost section, text or measurement key)", () => {
  for (const t of STARTER_TEMPLATES) {
    const out = normalizeTemplatePayload(JSON.parse(JSON.stringify(t)));
    assert.deepEqual(out.sections.map((s) => s.key), t.sections.map((s) => s.key), t.key);
    out.sections.forEach((s, i) => {
      const src = t.sections[i];
      assert.equal(Boolean(s.normalText), Boolean(src.normalText), `${t.key}/${s.key}`);
      assert.deepEqual(s.measurements.map((d) => [d.key, d.calc?.type]), (src.measurements || []).map((d) => [d.key, d.calc?.type]), `${t.key}/${s.key}`);
    });
    if (t.pcpndt) assert.deepEqual(findFetalSexTerms(t.sections.map((s) => `${s.title} ${s.normalText || ""}`).join("\n")), [], t.key);
  }
});

await check("catalogue: plain studies never claim contrast enhancement", () => {
  for (const key of ["ct-abdomen-plain", "ct-cspine", "ct-dspine", "ct-lspine", "ct-pelvis", "ct-ldct", "ct-calcium"]) {
    const text = getStarterTemplate(key).sections.filter((s) => s.key !== "limitation").map((s) => s.normalText || "").join(" ");
    assert.doesNotMatch(text, /enhanc/i, key);
  }
});

await check("styled print: out-of-range values say so in words, marked text and blanks stand out, only fixed colours are kept", () => {
  const clean = sanitizeRichHtml('<p>Liver <span style="color: rgb(185, 28, 28); background-color:#FEE2E2">enlarged</span> <span style="color:#00ff00">pasted</span></p>');
  assert.match(clean, /color: #b91c1c; background-color: #fee2e2/);
  assert.doesNotMatch(clean, /00ff00/);
  const s = (extra) => ({ role: "findings", kind: "text", html: "", values: {}, ...extra });
  const report = { layout: 2, studyName: "X", sections: [
    s({ key: "liver", title: "Liver", html: clean, measurements: [{ key: "a", label: "Liver span", unit: "cm", max: 15.5, decimals: 1 }], values: { a: 17 } }),
    s({ key: "gb", title: "Gall bladder", html: "<p>Calculus ___ mm.</p>" }),
  ] };
  const html = buildReportBodyHtml(report, { settings: {}, fontStack: "Arial" });
  assert.match(html, /<tr class="is-abn"><th>Liver<\/th>/);
  assert.match(html, /Span: <b>17 cm<\/b> <b>\u2191 above range<\/b>/);
  assert.match(html, /<tr class=""><th>Gall bladder<\/th>.*<span class="rr-blank">___<\/span> mm/);
  assert.equal(html.match(/<table class="rr-organs">/g).length, 1);
  assert.doesNotMatch(buildReportBodyHtml({ ...report, layout: 1 }, { settings: {}, fontStack: "Arial" }), /rr-v2|rr-chip|rr-blank/);
});

const URI = process.env.RADIOLOGY_TEST_URI || "";
let parsed = null;
try { parsed = new URL(URI); } catch { /* not set */ }
if (!parsed || parsed.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) || !/radiology_test/i.test(parsed.pathname)) {
  console.log("SKIP  database checks - set RADIOLOGY_TEST_URI to a LOCAL throwaway database");
  done();
}

const { default: mongoose } = await import("mongoose");
const { testSchema } = await import("../src/models/newTest.model.js");
const { RadiologyPhrase, RadiologyReport, RadiologySettings, RadiologyTemplate, Radiologist } = await import("../src/models/radiology.model.js");
const setup = await import("../src/controllers/radiologySetup.controller.js");
const rad = await import("../src/controllers/radiologyReport.controller.js");
const { ensureRadiologyTemplates } = await import("../src/utils/radiology/provision.js");
await mongoose.connect(URI);
await mongoose.connection.db.dropDatabase();
await Promise.all([RadiologyTemplate, RadiologyPhrase, RadiologySettings, RadiologyReport].map((m) => m.init()));
const { ObjectId } = mongoose.Types;

const lab = () => ({ T: new ObjectId(), A: new ObjectId() });
const call = (handler, L, { body = {}, query = {}, params = {} } = {}) => new Promise((resolve) => {
  const res = {
    statusCode: 200, headersSent: false,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.headersSent = true; resolve({ status: this.statusCode, body: b, data: b?.data }); return this; },
    setHeader() { return this; },
  };
  handler({ user: { _id: L.A, role: "admin", username: "lab", tenantId: { _id: L.T } }, body, query, params, headers: {}, method: "TEST", path: "/t" }, res);
});
let n = 0;
async function book(L, testId, gender) {
  n += 1;
  const bookingId = `TPL${1000 + n}`;
  await mongoose.connection.db.collection((await import("../src/models/NewBooking.model.js")).newBooking.collection.name).insertOne({
    bookingId, tenantId: L.T, createdBy: L.A, patientName: "test patient", year: "40 Years", gender, status: "pending", createdAt: new Date(),
    tableData: [{ ids: [{ id: String(testId), collectionName: "test" }] }], selectedItems: [{ itemId: String(testId), itemType: "test" }],
  });
  return bookingId;
}
const open = async (L, testId, gender = "Male") => {
  const r = await call(rad.openStudyReport, L, { query: { bookingId: await book(L, testId, gender), testId: String(testId) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.data.report;
};
const text = (r, key) => r.sections.find((s) => s.key === key)?.html || "";

/* source lab: whole catalogue; copied lab: only the tests, as assignment does */
const S = lab();
const C = lab();
await check("source lab installs the whole catalogue", async () => {
  const r = await call(setup.installCatalog, S, { body: { studies: STARTER_STUDIES.map((s) => ({ key: s.key })), phrases: true } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.data.studies, STARTER_STUDIES.length);
});
const custom = await RadiologyTemplate.create({ tenantId: S.T, name: "House template", modality: "USG", sections: [{ key: "findings", title: "Findings", normalText: "<p>House normal.</p>" }] });
await testSchema.collection.insertOne({ Name: "House scan", tenantId: S.T, Price: 1, bookingCode: 9001, isActive: true, radiology: { modality: "USG", templateId: custom._id, views: [], catalogKey: "" } });
const copyTests = async (L) => {
  const rows = await testSchema.find({ tenantId: S.T }).lean();
  await testSchema.collection.insertMany(rows.map((t) => ({ ...t, _id: new ObjectId(), tenantId: L.T, createdBy: L.A, originalTestId: t._id })));
};
const idBy = async (L, key) => (await testSchema.findOne({ tenantId: L.T, "radiology.catalogKey": key }).select("_id").lean())._id;

await check("copied lab: 0 templates; simultaneous opens repair every study once, nothing duplicated", async () => {
  await copyTests(C);
  assert.equal(await RadiologyTemplate.countDocuments({ tenantId: C.T }), 0);
  const usg = await idBy(C, "usg-abdomen");
  const [r] = await Promise.all([open(C, usg), call(setup.getOverview, C), call(setup.listStudies, C), ensureRadiologyTemplates(C.T)]);
  assert.equal(r.templateName, getStarterTemplate("usg-abdomen").name);
  const own = new Map((await RadiologyTemplate.find({ tenantId: C.T }).lean()).map((t) => [String(t._id), t]));
  const tests = await testSchema.find({ tenantId: C.T, radiology: { $ne: null } }).lean();
  assert.equal(tests.length, STARTER_STUDIES.length + 1);
  for (const t of tests) {
    const tpl = own.get(String(t.radiology.templateId));
    assert.ok(tpl, `${t.Name}: template missing`);
    assert.equal(tpl.catalogKey, t.radiology.catalogKey ? STARTER_STUDIES.find((s) => s.key === t.radiology.catalogKey).template : "", t.Name);
  }
  assert.equal([...own.values()].find((t) => t.name === "House template").sections[0].normalText, "<p>House normal.</p>");
  assert.equal(await RadiologyPhrase.countDocuments({ tenantId: C.T }), STARTER_PHRASES.length);
  assert.equal((await call(setup.getOverview, C)).data.catalogUpdate, null);
  assert.deepEqual(await ensureRadiologyTemplates(C.T), { relinked: 0, templates: 0 }, "second run changes nothing");
});

await check("every study opens a filled report: findings yes, impression and history never", async () => {
  const tests = await testSchema.find({ tenantId: C.T, "radiology.catalogKey": { $ne: "" } }).select("Name radiology").lean();
  for (const gender of ["Male", "Female"]) {
    await Promise.all(tests.map(async (t) => {
      const r = await open(C, t._id, gender);
      assert.notEqual(r.templateName, "Basic report", t.Name);
      assert.equal(r.sections.find((s) => s.role === "impression").html, "", t.Name);
      const pregnancy = r.sections.some((s) => s.kind === "obstetric");
      const filled = r.sections.filter((s) => s.role === "findings" && s.html);
      if (pregnancy || r.pcpndt.formFRequired) assert.equal(filled.length, 0, `${t.Name}: pregnancy findings are never filled in`);
      // e.g. HSG booked for a male patient: all its organ sections are female
      else if (r.sections.some((s) => s.role === "findings")) assert.ok(filled.length, `${t.Name}: nothing filled in (${gender})`);
      for (const s of r.sections) assert.deepEqual(s.values, {}, "no measurement is filled in");
    }));
  }
});

await check("prostate / uterus only for the right patient; unknown sex: shown but empty", async () => {
  const id = await idBy(C, "usg-abdomen");
  const [m, f, u] = [await open(C, id, "Male"), await open(C, id, "Female"), await open(C, id, "")];
  assert.ok(text(m, "prostate") && !m.sections.some((s) => s.gender === "F"));
  assert.ok(text(f, "uterus") && !f.sections.some((s) => s.gender === "M"));
  assert.ok(u.sections.filter((s) => s.gender).length >= 2);
  assert.ok(u.sections.filter((s) => s.gender).every((s) => !s.html));
  for (const k of ["liver", "gb", "cbd", "pv", "pancreas", "spleen", "rkidney", "lkidney", "bladder"]) assert.ok(text(m, k), k);
});

await check("lab setting off: findings open empty", async () => {
  await call(setup.updateSettings, C, { body: { prefillNormal: false } });
  const r = await open(C, await idBy(C, "usg-abdomen"));
  assert.equal(text(r, "liver"), "");
  assert.equal(r.prefilled, false);
  await call(setup.updateSettings, C, { body: { prefillNormal: true } });
});

await check("a study without template: matched by exact name, else the general one, never another body part", async () => {
  const L = lab();
  const add = async (Name, modality) => {
    const _id = new ObjectId();
    await testSchema.collection.insertOne({ _id, Name, tenantId: L.T, Price: 1, bookingCode: 9100 + (n += 1), isActive: true, radiology: { modality, templateId: null, views: [] } });
    return _id;
  };
  const known = STARTER_STUDIES.find((s) => s.key === "xr-knee");
  await RadiologyTemplate.create({ tenantId: L.T, name: "Chest", modality: "XRAY", order: 0, sections: [{ key: "lungs", title: "Lungs", normalText: "<p>Lungs clear.</p>" }] });
  assert.equal((await open(L, await add(known.name.toUpperCase(), "XRAY"))).templateName, getStarterTemplate("xr-knee").name);
  assert.equal((await open(L, await add("Something rare", "XRAY"))).templateName, getStarterTemplate("xr-generic").name);
});

await check("signing is refused while a ___ blank is left; layout 2 prints an organ table under FINDINGS", async () => {
  const doc = await Radiologist.create({ tenantId: C.T, name: "Dr Test", isDefault: true });
  const id = await idBy(C, "xr-fingers");
  const bookingId = await book(C, id, "Male");
  const enc = (r) => r.sections.map((s) => ({ ...s, html: encodeURIComponent(s.html), normalText: encodeURIComponent(s.normalText) }));
  let r = (await call(rad.openStudyReport, C, { query: { bookingId, testId: String(id) } })).data.report;
  r.sections.find((s) => s.role === "impression").html = "<p>Normal.</p>";
  let out = await call(rad.saveReport, C, { body: { bookingId, testId: String(id), data: { sections: enc(r), radiologistId: String(doc._id) } } });
  assert.equal(out.status, 201, JSON.stringify(out.body));
  r = out.data.report;
  assert.equal(r.layout, 2);
  out = await call(rad.finalizeReport, C, { params: { id: String(r._id) }, body: { revision: r.revision, confirm: true } });
  assert.equal(out.status, 422);
  assert.match(out.body.message, /___/);
  r.sections.find((s) => s.key === "digit").html = "<p>Digit: right index finger.</p>";
  r = (await call(rad.saveReport, C, { body: { reportId: String(r._id), revision: r.revision, data: { sections: enc(r) } } })).data.report;
  out = await call(rad.finalizeReport, C, { params: { id: String(r._id) }, body: { revision: r.revision, confirm: true } });
  assert.equal(out.status, 200, JSON.stringify(out.body));
  const html = buildReportBodyHtml(out.data.report, { settings: {}, fontStack: "Arial" });
  assert.equal(html.match(/>Findings<\/h2>/g).length, 1);
  assert.match(html, /<th>Phalanges<\/th><td><div class="rr-html"><p>Phalanges are normal/);
  const old = buildReportBodyHtml({ ...out.data.report, layout: undefined }, { settings: {}, fontStack: "Arial" });
  assert.match(old, /<h2 class="rr-h">Phalanges<\/h2>/, "reports without the field print as before");
});

await check("older lab: update adds templates and relinks; edited templates and own choices stay", async () => {
  const L = lab();
  const mk = (key, name, extra = {}) => RadiologyTemplate.create({ tenantId: L.T, name, modality: "XRAY", catalogKey: key, sections: [{ key: "bones", title: "Bones", normalText: "<p>Old text.</p>" }], ...extra });
  const joint = await mk("xr-joint", getStarterTemplate("xr-joint").name);
  const face = await mk("xr-face", getStarterTemplate("xr-face").name);
  const chest = await mk("xr-chest", getStarterTemplate("xr-chest").name);
  await RadiologyTemplate.collection.updateOne({ _id: face._id }, { $set: { updatedAt: new Date(Date.now() + 60000) } }); // edited by the lab
  const ids = {};
  for (const [key, tpl] of [["xr-elbow", joint], ["xr-nasal", face], ["xr-wrist", chest], ["xr-chest-pa", chest]]) {
    ids[key] = new ObjectId();
    await testSchema.collection.insertOne({ _id: ids[key], Name: key, tenantId: L.T, Price: 1, bookingCode: 9500 + (n += 1), isActive: true, radiology: { modality: "XRAY", templateId: tpl._id, views: [], catalogKey: key } });
  }
  await RadiologySettings.create({ tenantId: L.T, catalogVersion: 2 });
  const legacy = await open(L, ids["xr-elbow"]);
  assert.equal(legacy.templateName, joint.name, "nothing moves before the admin's click");
  assert.equal(text(legacy, "bones"), "", "an old shared template is not filled in by itself");
  const o = (await call(setup.getOverview, L)).data;
  assert.ok(o.catalogUpdate.newTemplates > 90);
  await call(setup.installCatalog, L, { body: { studies: [{ key: "xr-skull" }], phrases: false } });
  assert.ok((await call(setup.getOverview, L)).data.catalogUpdate, "adding one study does not hide the update");
  const r = await call(setup.installCatalog, L, { body: { studies: [], allTemplates: true } });
  assert.equal(r.data.relinked, 1);
  assert.equal((await call(setup.getOverview, L)).data.catalogUpdate, null);
  assert.equal((await open(L, ids["xr-elbow"])).templateName, getStarterTemplate("xr-elbow").name);
  assert.equal((await open(L, ids["xr-nasal"])).templateName, face.name, "edited template keeps its studies");
  assert.equal((await open(L, ids["xr-wrist"])).templateName, chest.name, "own choice kept");
  assert.equal((await RadiologyTemplate.findById(face._id).lean()).sections[0].normalText, "<p>Old text.</p>");
  assert.ok((await RadiologyTemplate.findById(chest._id).lean()).sections.length > 3, "unedited template gets the current text");
});

await mongoose.connection.db.dropDatabase();
await mongoose.disconnect();
done();

// Unit test: the booking page's test search (public/js/lfTestSearch.js).
//   node tests/test-search.test.mjs
// The script is loaded the way the browser loads it (a classic script that
// sets window.LFTestSearch), inside a vm context.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const source = fs.readFileSync(`${here}../public/js/lfTestSearch.js`, "utf8");
const sandbox = { window: {} };
vm.createContext(sandbox);
vm.runInContext(source, sandbox);
const S = sandbox.window.LFTestSearch;
assert.ok(S, "LFTestSearch loaded");

const { STARTER_STUDIES } = await import("../src/utils/radiology/catalog.js");

let failures = 0;
const check = (name, fn) => {
  try {
    fn();
    console.log(`ok    ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`FAIL  ${name}\n      ${error.message}`);
  }
};

// a lab catalogue: pathology as labs name it + every starter radiology study
const SAMPLE_BY_MODALITY = { XRAY: "X-Ray", USG: "Ultrasound", CT: "CT Scan", MRI: "MRI", MAMMO: "Mammography", DEXA: "DEXA", OTHER: "Radiology" };
const pathology = [
  ["Complete Blood Count", "CBC", "EDTA Blood", 101],
  ["Haemoglobin (Hb)", "HB", "EDTA Blood", 102],
  ["Liver Function Test", "LFT", "Serum", 103],
  ["Renal Function Test", "", "Serum", 104],
  ["Glucose Fasting", "FBS", "Fluoride Plasma", 105],
  ["Glucose Post Prandial", "", "Fluoride Plasma", 106],
  ["HbA1c (Glycated Haemoglobin)", "", "EDTA Blood", 107],
  ["Thyroid Profile (T3, T4, TSH)", "TFT", "Serum", 108],
  ["TSH", "", "Serum", 109],
  ["Vitamin D (25-OH)", "VIT D", "Serum", 110],
  ["Vitamin B12", "", "Serum", 111],
  ["Urine Routine & Microscopy", "URINE R/M", "Urine", 112],
  ["Widal Test (Slide)", "", "Serum", 113],
  ["Bleeding Time & Clotting Time", "BT CT", "Whole Blood", 114],
  ["Serum Creatinine", "", "Serum", 115],
  ["Urine Pregnancy Test", "UPT", "Urine", 116],
  ["Lipid Profile", "", "Serum", 117],
  ["Kidney Stone Analysis", "", "Calculus", 118],
].map(([name, short, sample, code], i) => ({ id: `p${i}`, name, short, sample, code, aliases: [] }));
const radiology = STARTER_STUDIES.map((s, i) => ({
  id: `r${i}`,
  key: s.key,
  name: s.name,
  short: s.short,
  sample: SAMPLE_BY_MODALITY[s.modality],
  code: 500 + i,
  aliases: s.aliases || [],
  tags: [s.bodyPart],
}));
const items = [...pathology, ...radiology];
const index = S.createIndex(items, (it) => ({
  name: it.name,
  shortName: it.short,
  code: it.code,
  aliases: it.aliases,
  tags: [it.sample, ...(it.tags || [])],
}));

const names = (query, n = 8) => Array.from(index.search(query, { limit: n }), (r) => r.item.name);
const top = (query) => names(query, 1)[0];
const has = (query, name, n = 25) => names(query, n).includes(name);

check("normalising: spellings and separators meet", () => {
  assert.deepEqual(Array.from(S.tokenize("Haemoglobin X-Ray")), ["hemoglobin", "x", "ray"]);
  assert.equal(S.compact("Hb A1c"), "hba1c");
  assert.equal(S.fold("Oestradiol"), "estradiol");
});

check("'xray', 'x ray', 'x-ray' and 'X RAY' all find X-Ray studies", () => {
  for (const q of ["xray", "x ray", "x-ray", "X RAY", "Xray"]) {
    const list = names(q, 40);
    assert.ok(list.length >= 20, `${q}: only ${list.length}`);
    assert.ok(list.every((n) => /x-ray|radiograph|opg|cephalo|iopa|mammo/i.test(n)), `${q}: ${list.join(" | ")}`);
  }
});

check("any word order: 'chest xray' and 'xray chest'", () => {
  assert.match(top("chest xray"), /^X-Ray Chest/);
  assert.match(top("xray chest"), /^X-Ray Chest/);
  assert.match(top("chest x ray pa"), /^X-Ray Chest PA/);
});

check("'ultrasound', 'sonography', 'sono', 'usg' find ultrasound studies", () => {
  for (const q of ["ultrasound", "sonography", "sono", "usg"]) {
    const list = names(q, 30);
    assert.ok(list.length >= 20, `${q}: ${list.length}`);
    assert.ok(list.every((n) => /usg|doppler|ultrasound|echo|sono/i.test(n)), `${q}: ${list.join(" | ")}`);
  }
  assert.match(top("ultrasound whole abdomen"), /USG Whole Abdomen/);
  assert.match(top("sonography kub"), /USG KUB/);
  assert.ok(has("ultrasound abdomen", "USG Whole Abdomen"));
});

check("short names / abbreviations", () => {
  assert.equal(top("cbc"), "Complete Blood Count");
  assert.equal(top("hemogram"), "Complete Blood Count");
  assert.equal(top("lft"), "Liver Function Test");
  assert.equal(top("kft"), "Renal Function Test");
  assert.equal(top("rft"), "Renal Function Test");
  assert.equal(top("fbs"), "Glucose Fasting");
  assert.equal(top("ppbs"), "Glucose Post Prandial");
  assert.equal(top("hba1c"), "HbA1c (Glycated Haemoglobin)");
  assert.equal(top("hb a1c"), "HbA1c (Glycated Haemoglobin)");
  assert.equal(top("tft"), "Thyroid Profile (T3, T4, TSH)");
  assert.equal(top("tsh"), "TSH");
  assert.ok(has("tsh", "Thyroid Profile (T3, T4, TSH)"));
  assert.equal(top("urine rm"), "Urine Routine & Microscopy");
  assert.equal(top("vit d"), "Vitamin D (25-OH)");
  assert.equal(top("b12"), "Vitamin B12");
  assert.equal(top("bt ct"), "Bleeding Time & Clotting Time");
});

check("radiology abbreviations and other names", () => {
  assert.match(top("opg"), /OPG|Orthopantomogram/);
  assert.match(top("orthopantomogram"), /OPG|Orthopantomogram/);
  assert.match(top("hsg"), /Hysterosalpingo/);
  assert.match(top("ivp"), /IVP|Intravenous/);
  assert.match(top("ivu"), /IVP|Intravenous/);
  assert.match(top("mcu"), /Cystourethro/);
  assert.match(top("mrcp"), /MRCP/);
  assert.match(top("hrct chest"), /HRCT/);
  assert.match(top("ncct head"), /CT Brain.*Plain|CT Head.*Plain/i);
  assert.match(top("cect abdomen"), /CT .*Abdomen.*Contrast|CECT/i);
  assert.match(top("dexa"), /DEXA|Bone Densitometry/);
  assert.match(top("bmd"), /DEXA|Bone/);
  assert.match(top("mammogram"), /Mammography/);
  assert.match(top("nt scan"), /NT Scan/);
  assert.match(top("level 2"), /Anomaly/);
  assert.match(top("tiffa"), /Anomaly/);
  assert.match(top("tvs"), /Transvaginal/);
  assert.match(top("follicle monitoring"), /Follicular/);
  assert.match(top("2d echo"), /Echo/);
  assert.match(top("dvt"), /Venous Doppler/);
  assert.match(top("carotid"), /Carotid/);
  assert.match(top("ct kub"), /CT KUB/);
  assert.match(top("mri ls spine"), /MRI Lumbosacral Spine/);
  assert.match(top("mri lumbar"), /MRI Lumbosacral Spine/);
  assert.match(top("c spine xray"), /X-Ray Cervical Spine/);
});

check("CT words never pull in 'BT CT'", () => {
  assert.ok(!has("computed tomography", "Bleeding Time & Clotting Time", 200));
  assert.ok(!has("ct brain", "Bleeding Time & Clotting Time", 200));
});

check("near-equal matches follow the lab's own order (rank), not A-Z", () => {
  // the booking catalogue arrives sorted A-Z; rank is the Test Database order
  const list = [
    { name: "X-Ray (Other Part)", rank: 90 },
    { name: "X-Ray Abdomen Erect", rank: 40 },
    { name: "X-Ray Chest PA & Lateral", rank: 2 },
    { name: "X-Ray Chest PA View", rank: 1 },
    { name: "X-Ray KUB", rank: 30 },
    { name: "Haemogram", rank: 7 },
  ];
  const idx = S.createIndex(list, (it) => ({ name: it.name, rank: it.rank, tags: ["X-Ray"] }));
  const order = (q) => Array.from(idx.search(q), (r) => r.item.name);
  assert.equal(order("xray")[0], "X-Ray Chest PA View");
  assert.equal(order("x ray chest pa")[0], "X-Ray Chest PA View");
  assert.equal(order("xray kub")[0], "X-Ray KUB", "a better match still wins over rank");
  const noRank = S.createIndex(list, (it) => ({ name: it.name }));
  assert.equal(noRank.search("x ray chest pa")[0].item.name, "X-Ray Chest PA View", "without rank: shorter name first");
});

check("a word hidden inside another word is not a match ('echo' vs 'cholangiogram')", () => {
  const list = names("echo", 200);
  assert.ok(list.length > 0, "echo finds the echo studies");
  assert.ok(list.every((n) => !/T-Tube Cholangiogram/i.test(n)), list.join(" | "));
  assert.match(list[0], /Echo/);
});

check("Hindi words", () => {
  assert.match(top("ghutna xray"), /X-Ray .*Knee/);
  assert.match(top("kamar xray"), /X-Ray Lumbosacral/);
  assert.ok(names("pathri", 20).some((n) => /KUB/.test(n)), names("pathri", 20).join(" | "));
  assert.ok(names("sugar", 10).includes("Glucose Fasting"));
});

check("booking code finds the item first", () => {
  assert.equal(top("105"), "Glucose Fasting");
});

check("typos are forgiven when nothing matches exactly", () => {
  assert.match(top("ultrasund abdomen") || "", /USG .*Abdomen/);
  assert.equal(top("hemoglbin"), "Haemoglobin (Hb)");
  assert.equal(top("creatinin"), "Serum Creatinine");
  const r = index.search("ultrasund");
  assert.ok(r.length && r[0].fuzzy, "marked as fuzzy");
});

check("filler words are optional: 'ct scan brain', 'usg ka test'", () => {
  assert.match(top("ct scan brain"), /^CT Brain/);
  assert.ok(names("usg ka test", 5).length > 0);
});

check("a query that matches nothing returns nothing", () => {
  assert.deepEqual(names("qqqzz"), []);
  assert.deepEqual(names("   "), []);
});

check("lab's own other names (aliases) are searchable and reported as 'via'", () => {
  const idx = S.createIndex([
    { name: "Serum Glutamic Pyruvic Transaminase", aliases: ["Tez Test", "Liver enzyme ALT"] },
    { name: "Something else" },
  ], (x) => x);
  const r = idx.search("tez");
  assert.equal(r.length, 1);
  assert.equal(r[0].via, "Tez Test");
  assert.equal(idx.search("serum glut")[0].via, null);
});

check("filter option skips items (e.g. already selected)", () => {
  const r = index.search("cbc", { filter: (it) => it.name !== "Complete Blood Count" });
  assert.ok(!r.some((x) => x.item.name === "Complete Blood Count"));
});

check("highlight escapes HTML and marks matched words, also across X-Ray", () => {
  assert.equal(S.highlight("X-Ray Chest <PA>", "xray pa", { open: "[", close: "]" }), "[X]-[Ray] Chest &lt;[PA]&gt;");
  assert.equal(S.highlight("Haemoglobin", "hemo", { open: "[", close: "]" }), "[Haemoglobin]");
  assert.equal(S.highlight("A & B", "zz"), "A &amp; B");
});

check("search over the whole catalogue is fast", () => {
  const t0 = performance.now();
  for (const q of ["x", "xr", "xray kn", "usg abd", "ultrasund", "cbc", "zzzzzz", "mri brain contrast"]) index.search(q);
  const ms = performance.now() - t0;
  assert.ok(ms < 400, `${ms.toFixed(0)} ms for 8 queries`);
});

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log(`\nAll search checks passed (${items.length} items indexed)`);

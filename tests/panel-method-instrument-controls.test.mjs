import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

import {
  parseMethodInstrumentFlag,
  resolvePanelMethodInstrumentFlags,
  normalizePanelMethodInstrumentInput,
  resolveEffectiveMethodInstrumentFlags,
  computeMethodInstrumentFontSizePx,
  filterMethodInstrumentDetailsHtml,
} from "../public/js/panelMethodInstrument.mjs";
import { addPannel } from "../src/models/AddPannel.model.js";
import { testSchema } from "../src/models/newTest.model.js";
import { Package } from "../src/models/addPackage.model.js";
import { SuperAdmin } from "../src/models/superAdmin.model.js";
import { User } from "../src/models/user.model.js";
import { categorydb } from "../src/models/category.model.js";
import {
  addpannelcontroller,
  addpannelcontrollerforadmin,
  editPannelController,
  adminEditPannelController,
} from "../src/controllers/addpannel.controller.js";
import {
  addingTest,
  addingTesttenant,
  editTest,
  editTesttenant,
} from "../src/controllers/addtest.controller.js";
import { buildFormat1PdfBodyDocument, generateFormat1PagePdf } from "../src/utils/pdfFormat1Helpers.js";
import { buildFormat5BodyCss } from "../src/controllers/reportFormat5Pdf.controller.js";
import { getPuppeteerLaunchOptions } from "../src/utils/puppeteerRuntime.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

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

const makeResMock = () => {
  let resolveDone;
  let rejectDone;
  const done = new Promise((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  const res = {
    statusCode: 200,
    body: null,
    done,
    next: (err) => {
      if (err) rejectDone(err);
      else resolveDone(res);
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      resolveDone(res);
      return this;
    },
  };
  return res;
};

await check("resolvePanelMethodInstrumentFlags & normalizePanelMethodInstrumentInput support all 4 show/hide states + legacy fallback", () => {
  assert.deepEqual(resolvePanelMethodInstrumentFlags({ hideMethod: true, hideInstrument: false }), {
    hideMethod: true,
    hideInstrument: false,
    hideMethodInstrument: false,
  });
  assert.deepEqual(resolvePanelMethodInstrumentFlags({ hideMethod: false, hideInstrument: true }), {
    hideMethod: false,
    hideInstrument: true,
    hideMethodInstrument: false,
  });
  assert.deepEqual(resolvePanelMethodInstrumentFlags({ hideMethod: true, hideInstrument: true }), {
    hideMethod: true,
    hideInstrument: true,
    hideMethodInstrument: true,
  });
  assert.deepEqual(resolvePanelMethodInstrumentFlags({ hideMethod: false, hideInstrument: false }), {
    hideMethod: false,
    hideInstrument: false,
    hideMethodInstrument: false,
  });

  // Legacy panel doc with only combined flag set
  assert.deepEqual(resolvePanelMethodInstrumentFlags({ hideMethodInstrument: true }), {
    hideMethod: true,
    hideInstrument: true,
    hideMethodInstrument: true,
  });

  // Partial update preserves untouched flag
  assert.deepEqual(
    normalizePanelMethodInstrumentInput(
      { hideInstrument: true },
      { hideMethod: false, hideInstrument: false, hideMethodInstrument: false }
    ),
    { hideMethod: false, hideInstrument: true, hideMethodInstrument: false }
  );
  assert.equal(parseMethodInstrumentFlag("true"), true);
  assert.equal(parseMethodInstrumentFlag("false"), false);
});

await check("resolveEffectiveMethodInstrumentFlags combines panel and child test visibility accurately", () => {
  const res1 = resolveEffectiveMethodInstrumentFlags({
    panel: { hideMethod: false, hideInstrument: true },
    test: { hideMethod: false, hideInstrument: false },
  });
  assert.equal(res1.hideMethod, false);
  assert.equal(res1.hideInstrument, true);

  const res2 = resolveEffectiveMethodInstrumentFlags({
    panel: { hideMethod: true, hideInstrument: false },
    test: { hideMethod: false, hideInstrument: false },
  });
  assert.equal(res2.hideMethod, true);
  assert.equal(res2.hideInstrument, false);

  const res3 = resolveEffectiveMethodInstrumentFlags({
    panel: { hideMethod: false, hideInstrument: false },
    test: { hideMethodInstrument: true },
  });
  assert.equal(res3.hideMethod, true);
  assert.equal(res3.hideInstrument, true);
});

await check("filterMethodInstrumentDetailsHtml selectively removes Method or Instrument while keeping interpretations", () => {
  const html =
    '<p class="methods">Method: Enzymatic Colorimetric</p><p class="methods">Instrument: Mindray BS-240</p><p>Clinical note stays</p>';

  const onlyMethod = filterMethodInstrumentDetailsHtml(html, { hideMethod: false, hideInstrument: true });
  assert.match(onlyMethod, /Method:\s*Enzymatic Colorimetric/);
  assert.doesNotMatch(onlyMethod, /Instrument:/);
  assert.match(onlyMethod, /Clinical note stays/);

  const onlyInst = filterMethodInstrumentDetailsHtml(html, { hideMethod: true, hideInstrument: false });
  assert.doesNotMatch(onlyInst, /Method:/);
  assert.match(onlyInst, /Instrument:\s*Mindray BS-240/);
  assert.match(onlyInst, /Clinical note stays/);

  const neither = filterMethodInstrumentDetailsHtml(html, { hideMethod: true, hideInstrument: true });
  assert.doesNotMatch(neither, /Method:|Instrument:/);
  assert.match(neither, /Clinical note stays/);
});

await check("computeMethodInstrumentFontSizePx enforces parameterFontSize - 4px floor 6px", () => {
  assert.equal(computeMethodInstrumentFontSizePx(12), 8);
  assert.equal(computeMethodInstrumentFontSizePx(11), 7);
  assert.equal(computeMethodInstrumentFontSizePx(14), 10);
  assert.equal(computeMethodInstrumentFontSizePx(16), 12);
  assert.equal(computeMethodInstrumentFontSizePx(8), 6);
});

await check("addpannel.controller stores separate hideMethod and hideInstrument on create & edit for both admin and superAdmin", async () => {
  const origFindOne = addPannel.findOne;
  const origTestFindOne = testSchema.findOne;
  const origPkgFindOne = Package.findOne;
  const origCreate = addPannel.create;
  const origFindOneAndUpdate = addPannel.findOneAndUpdate;
  const origCatFind = categorydb.find;
  const origCatFindById = categorydb.findById;
  const origCatFindOne = categorydb.findOne;
  const origSuperFind = SuperAdmin.findByIdAndUpdate;
  const origUserFind = User.findByIdAndUpdate;

  const createdPayloads = [];
  const updatedPayloads = [];

  const makeChain = (val) => ({
    sort: () => makeChain(val),
    select: () => makeChain(val),
    lean: () => Promise.resolve(val),
    then: (resolve, reject) => Promise.resolve(val).then(resolve, reject),
  });
  const throwNext = (err) => {
    if (err) throw err;
  };

  try {
    addPannel.findOne = (filter) => {
      if (filter && "_id" in filter) {
        return makeChain({ _id: filter._id, hideMethod: true, hideInstrument: false, hideMethodInstrument: false });
      }
      if (filter && "name" in filter) return makeChain(null);
      return makeChain({ order: 5, bookingCode: 100 });
    };
    testSchema.findOne = () => makeChain({ bookingCode: 100 });
    Package.findOne = () => makeChain({ bookingCode: 100 });
    addPannel.create = async (doc) => {
      createdPayloads.push(doc);
      return { _id: "65f000000000000000000001", ...doc };
    };
    addPannel.findOneAndUpdate = async (_filter, update) => {
      updatedPayloads.push(update);
      return { _id: "65f000000000000000000001", ...update };
    };
    categorydb.find = () =>
      makeChain([{ _id: "65f000000000000000000099", category: "Biochemistry", orderId: 1 }]);
    categorydb.findById = () =>
      makeChain({ _id: "65f000000000000000000099", category: "Biochemistry", orderId: 1 });
    categorydb.findOne = () =>
      makeChain({ _id: "65f000000000000000000099", category: "Biochemistry", orderId: 1 });
    SuperAdmin.findByIdAndUpdate = async () => ({});
    User.findByIdAndUpdate = async () => ({});

    // Admin create: hideMethod=false, hideInstrument=true
    const res1 = makeResMock();
    addpannelcontrollerforadmin(
      {
        user: { _id: "65f000000000000000000010", tenantId: "65f000000000000000000020", role: "admin" },
        body: {
          pannelname: "LFT Profile",
          category: "Biochemistry",
          price: 800,
          final_price: 600,
          inputarray: ["SGOT"],
          testsId: ["65f000000000000000000030"],
          sample_types: ["Serum"],
          hideMethod: false,
          hideInstrument: true,
        },
      },
      res1,
      res1.next
    );
    await res1.done;
    assert.equal(res1.statusCode, 200);
    assert.equal(createdPayloads[0].hideMethod, false);
    assert.equal(createdPayloads[0].hideInstrument, true);
    assert.equal(createdPayloads[0].hideMethodInstrument, false);

    // SuperAdmin create: legacy hideMethodInstrument=true falls back to both true
    const res2 = makeResMock();
    addpannelcontroller(
      {
        user: { _id: "65f000000000000000000011", role: "superAdmin" },
        body: {
          pannelname: "KFT Profile",
          category: "Biochemistry",
          price: 700,
          final_price: 500,
          inputarray: ["Urea"],
          testsId: ["65f000000000000000000031"],
          sample_types: ["Serum"],
          hideMethodInstrument: true,
        },
      },
      res2,
      res2.next
    );
    await res2.done;
    assert.equal(res2.statusCode, 200);
    assert.equal(createdPayloads[1].hideMethod, true);
    assert.equal(createdPayloads[1].hideInstrument, true);
    assert.equal(createdPayloads[1].hideMethodInstrument, true);

    // Admin edit: hideMethod=true, hideInstrument=false
    const res3 = makeResMock();
    adminEditPannelController(
      {
        params: { value1: "65f000000000000000000001" },
        user: { _id: "65f000000000000000000010", tenantId: "65f000000000000000000020", role: "admin" },
        body: {
          pannelname: "LFT Profile",
          category: "Biochemistry",
          price: 800,
          final_price: 600,
          inputarray: ["SGOT"],
          testsId: ["65f000000000000000000030"],
          sample_types: ["Serum"],
          hideMethod: true,
          hideInstrument: false,
        },
      },
      res3,
      res3.next
    );
    await res3.done;
    assert.equal(res3.statusCode, 200);
    assert.equal(updatedPayloads[0].hideMethod, true);
    assert.equal(updatedPayloads[0].hideInstrument, false);
    assert.equal(updatedPayloads[0].hideMethodInstrument, false);

    // SuperAdmin edit: both hidden
    const res4 = makeResMock();
    editPannelController(
      {
        params: { value1: "65f000000000000000000001" },
        user: { _id: "65f000000000000000000011", role: "superAdmin" },
        body: {
          pannelname: "KFT Profile",
          category: "Biochemistry",
          price: 700,
          final_price: 500,
          inputarray: ["Urea"],
          testsId: ["65f000000000000000000031"],
          sample_types: ["Serum"],
          hideMethod: true,
          hideInstrument: true,
        },
      },
      res4,
      res4.next
    );
    await res4.done;
    assert.equal(res4.statusCode, 200);
    assert.equal(updatedPayloads[1].hideMethod, true);
    assert.equal(updatedPayloads[1].hideInstrument, true);
    assert.equal(updatedPayloads[1].hideMethodInstrument, true);

    // Partial update: only hideInstrument passed on edit -> preserves existing hideMethod=true
    const res5 = makeResMock();
    adminEditPannelController(
      {
        params: { value1: "65f000000000000000000001" },
        user: { _id: "65f000000000000000000010", tenantId: "65f000000000000000000020", role: "admin" },
        body: {
          pannelname: "LFT Profile",
          category: "Biochemistry",
          price: 800,
          final_price: 600,
          inputarray: ["SGOT"],
          testsId: ["65f000000000000000000030"],
          sample_types: ["Serum"],
          hideInstrument: true,
        },
      },
      res5,
      res5.next
    );
    await res5.done;
    assert.equal(res5.statusCode, 200);
    assert.equal(updatedPayloads[2].hideMethod, true);
    assert.equal(updatedPayloads[2].hideInstrument, true);
    assert.equal(updatedPayloads[2].hideMethodInstrument, true);
  } finally {
    addPannel.findOne = origFindOne;
    testSchema.findOne = origTestFindOne;
    Package.findOne = origPkgFindOne;
    addPannel.create = origCreate;
    addPannel.findOneAndUpdate = origFindOneAndUpdate;
    categorydb.find = origCatFind;
    categorydb.findById = origCatFindById;
    categorydb.findOne = origCatFindOne;
    SuperAdmin.findByIdAndUpdate = origSuperFind;
    User.findByIdAndUpdate = origUserFind;
  }
});

await check("Add/Edit Panel UI HTML & JS for Admin and SuperAdmin contain separate Hide Method and Hide Instrument controls", () => {
  const htmlFiles = [
    "private/pages/pages/addPanels.html",
    "private/pages/pages/editPanels.html",
    "private/pages/addPanels.html",
    "private/pages/editPanels.html",
  ];
  for (const rel of htmlFiles) {
    const content = fs.readFileSync(path.join(repoRoot, rel), "utf8");
    assert.match(content, /id="cs-panel-hide-method"/, `${rel} missing #cs-panel-hide-method`);
    assert.match(content, /id="cs-panel-hide-instrument"/, `${rel} missing #cs-panel-hide-instrument`);
    assert.match(content, /Hide Method/, `${rel} missing Hide Method title`);
    assert.match(content, /Hide Instrument/, `${rel} missing Hide Instrument title`);
    assert.doesNotMatch(content, /Hide Method &amp; Instrument/, `${rel} still has combined toggle`);
  }

  const testHtmlFiles = [
    "private/pages/pages/addTest.html",
    "private/pages/pages/editTest.html",
    "private/pages/addTest.html",
    "private/pages/editTest.html",
  ];
  for (const rel of testHtmlFiles) {
    const content = fs.readFileSync(path.join(repoRoot, rel), "utf8");
    assert.match(content, /id="cs-hide-method"/, `${rel} missing #cs-hide-method`);
    assert.match(content, /id="cs-hide-instrument"/, `${rel} missing #cs-hide-instrument`);
    assert.doesNotMatch(content, /Hide Method &amp; Instrument/, `${rel} still has combined toggle`);
  }

  const csPages = fs.readFileSync(path.join(repoRoot, "public/js/catalogStudioPages.js"), "utf8");
  assert.match(csPages, /#cs-panel-hide-instrument/);
  assert.match(csPages, /#cs-hide-instrument/);
  assert.match(csPages, /hideMethod,/);
  assert.match(csPages, /hideInstrument,/);

  const rf5Css12 = buildFormat5BodyCss({
    horizontalLeftPx: 28,
    horizontalRightPx: 28,
    baseFontSizePx: 12,
    rowSpacingPx: 2,
    fontStack: '"Arial", sans-serif',
    HLinred: true,
    BoldRow: true,
    showCategoryResolved: true,
    showTestHeadingResolved: true,
    HighLowResolved: true,
  });
  assert.match(rf5Css12, /font-size:\s*8\.0px\s*!important;/);

  const rf5Css14 = buildFormat5BodyCss({
    horizontalLeftPx: 28,
    horizontalRightPx: 28,
    baseFontSizePx: 14,
    rowSpacingPx: 2,
    fontStack: '"Arial", sans-serif',
    HLinred: true,
    BoldRow: true,
    showCategoryResolved: true,
    showTestHeadingResolved: true,
    HighLowResolved: true,
  });
  assert.match(rf5Css14, /font-size:\s*10\.0px\s*!important;/);
});

await check("Headless Chromium verifies Format 1 PDF renders Method & Instrument exactly 4px smaller than test/parameter font size across sizes", async () => {
  const bodyHtml = `
    <div class="container2" id="containerpdf">
      <div class="table-div" id="tables-container">
        <div class="section">
          <div class="headings">
            <h3 class="category-heading">BIOCHEMISTRY</h3>
            <h4 class="table-heading">LIVER FUNCTION TEST (LFT)</h4>
          </div>
          <table class="test-table">
            <thead>
              <tr>
                <th class="deletion"></th>
                <th width="300px">Test Description</th>
                <th width="175px" class="valuecell">Result</th>
                <th>Unit</th>
                <th>Biological Ref. Interval</th>
              </tr>
            </thead>
            <tbody>
              <tr class="is-normal-row">
                <td class="wrong"></td>
                <td class="test-name"><div class="test-name-cell">SGOT (AST)</div></td>
                <td class="high-low"><div class="rf1-result-wrap"><span class="result-value">28</span><div class="HL"><span class="high-low-marker"></span></div></div></td>
                <td class="unit-cell">U/L</td>
                <td class="reference-cell">5 - 40</td>
              </tr>
              <tr>
                <td class="wrong"></td>
                <td colspan="4" class="details-row"><div class="documented-content"><p class="methods">Method: IFCC without Pyridoxal Phosphate</p><p class="methods">Instrument: Mindray BS-240</p></div></td>
              </tr>
              <tr class="is-normal-row">
                <td class="wrong"></td>
                <td class="test-name parameter-name-cell" style="padding-left:20px" id="parameters"><div class="test-name-cell">Direct Bilirubin</div></td>
                <td class="high-low"><div class="rf1-result-wrap"><span class="result-value">0.2</span><div class="HL"><span class="high-low-marker"></span></div></div></td>
                <td class="unit-cell">mg/dL</td>
                <td class="reference-cell">0.0 - 0.3</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  const browser = await puppeteer.launch(getPuppeteerLaunchOptions());
  try {
    const page = await browser.newPage();
    for (const targetFontPx of [11, 12, 14, 16]) {
      const doc = buildFormat1PdfBodyDocument({
        htmlContent: bodyHtml,
        selectedFontSize: targetFontPx,
        selectedFontFamily: "Arial",
        RowSpacing: 6,
      });
      await page.setContent(doc, { waitUntil: "domcontentloaded" });
      const metrics = await page.evaluate(() => {
        const testTd = document.querySelector("td.test-name:not(.parameter-name-cell)");
        const paramTd = document.querySelector("td.parameter-name-cell");
        const methods = Array.from(document.querySelectorAll(".details-row .methods"));
        return {
          testFont: Number.parseFloat(getComputedStyle(testTd).fontSize),
          paramFont: Number.parseFloat(getComputedStyle(paramTd).fontSize),
          methodFonts: methods.map((el) => Number.parseFloat(getComputedStyle(el).fontSize)),
        };
      });

      assert.equal(metrics.testFont, targetFontPx);
      assert.equal(metrics.paramFont, targetFontPx);
      assert.equal(metrics.methodFonts.length, 2);
      for (const mFont of metrics.methodFonts) {
        assert.equal(mFont, targetFontPx - 4, `Expected ${targetFontPx - 4}px, got ${mFont}px`);
      }
    }

    // Generate actual Format 1 PDF to ensure end-to-end PDF compilation succeeds
    const pdfBuf = await generateFormat1PagePdf({
      page,
      header: `<div class="report-details-innerDiv2 rf1-header-card"><div class="format1left2"><div class="format1-infor-div"><div class="format1-tags">Patient Name:</div><div class="value">Demo</div></div></div><div class="format1-right2"><div class="rf1-barcode-band"><span class="rf1-accession-id">BK-1</span></div></div><div class="click qr-div"><div class="branding"><strong>Powered By</strong><span>LabFlow</span></div></div></div>`,
      htmlContent: bodyHtml,
      footer: "",
      selectedFontSize: 12,
      headermargin: "1.5",
      footermarginPx: 36,
    });
    assert.equal(Buffer.from(pdfBuf).subarray(0, 5).toString("utf8"), "%PDF-");
    assert.ok(pdfBuf.length > 1000);
  } finally {
    await browser.close();
  }
});

await check("addtest.controller stores separate hideMethod and hideInstrument on create & edit", async () => {
  const origTestFindOne = testSchema.findOne;
  const origTestCreate = testSchema.create;
  const origTestFindOneAndUpdate = testSchema.findOneAndUpdate;
  const origPanelFindOne = addPannel.findOne;
  const origPkgFindOne = Package.findOne;
  const origCatFind = categorydb.find;
  const origCatFindById = categorydb.findById;

  const createdTests = [];
  const updatedTests = [];
  const makeChain = (val) => ({
    sort: () => makeChain(val),
    select: () => makeChain(val),
    lean: () => Promise.resolve(val),
    then: (resolve, reject) => Promise.resolve(val).then(resolve, reject),
  });

  try {
    testSchema.findOne = (filter) => {
      if (filter && "Name" in filter && !filter._id) return makeChain(null);
      if (filter && "_id" in filter && typeof filter._id === "string") {
        return makeChain({
          _id: filter._id,
          Name: "SGOT",
          hideMethod: false,
          hideInstrument: true,
          hideMethodInstrument: false,
          parameters: [],
        });
      }
      return makeChain({ order: 2, bookingCode: 50 });
    };
    addPannel.findOne = () => makeChain({ bookingCode: 50 });
    Package.findOne = () => makeChain({ bookingCode: 50 });
    testSchema.create = async (doc) => {
      createdTests.push(doc);
      return { _id: "65f000000000000000000051", ...doc };
    };
    testSchema.findOneAndUpdate = async (_filter, update) => {
      updatedTests.push(update);
      return { _id: "65f000000000000000000051", ...update };
    };
    categorydb.find = () =>
      makeChain([{ _id: "65f000000000000000000099", category: "Biochemistry", orderId: 1 }]);
    categorydb.findById = () =>
      makeChain({ _id: "65f000000000000000000099", category: "Biochemistry", orderId: 1 });

    const r1 = makeResMock();
    addingTesttenant(
      {
        user: { _id: "65f000000000000000000010", tenantId: { _id: "65f000000000000000000020" }, role: "admin" },
        body: {
          Name: "SGOT",
          category: "Biochemistry",
          Price: 200,
          final_price: 200,
          sampleType: "Serum",
          hideMethod: false,
          hideInstrument: true,
        },
      },
      r1,
      r1.next
    );
    await r1.done;
    assert.equal(r1.statusCode, 200);
    assert.equal(createdTests[0].hideMethod, false);
    assert.equal(createdTests[0].hideInstrument, true);
    assert.equal(createdTests[0].hideMethodInstrument, false);

    const r2 = makeResMock();
    editTesttenant(
      {
        user: { _id: "65f000000000000000000010", tenantId: { _id: "65f000000000000000000020" }, role: "admin" },
        body: {
          _id: "65f000000000000000000051",
          Name: "SGOT",
          category: "Biochemistry",
          Price: 200,
          final_price: 200,
          sampleType: "Serum",
          hideMethod: true,
        },
      },
      r2,
      r2.next
    );
    await r2.done;
    assert.equal(r2.statusCode, 200);
    assert.equal(updatedTests[0].hideMethod, true);
    assert.equal(updatedTests[0].hideInstrument, true);
    assert.equal(updatedTests[0].hideMethodInstrument, true);
  } finally {
    testSchema.findOne = origTestFindOne;
    testSchema.create = origTestCreate;
    testSchema.findOneAndUpdate = origTestFindOneAndUpdate;
    addPannel.findOne = origPanelFindOne;
    Package.findOne = origPkgFindOne;
    categorydb.find = origCatFind;
    categorydb.findById = origCatFindById;
  }
});

await check("Headless Chromium bootstraps live reportFormat1.html + reportFormat1.js without TDZ errors and renders separate Method/Instrument flags at fontSize - 4px", async () => {
  const reportPayload = {
    _id: "rep-1",
    bookingId: "BK-101",
    reg_id: "REG-101",
    patientName: "Aarav Sharma",
    patientGender: "Male",
    patientAge: "32 Years",
    Doctor: "Dr. Mehta",
    CategoryAndTest: [
      {
        category: "BIOCHEMISTRY",
        title: "LFT Profile",
        tests: [
          { testName: "SGOT (AST)", value: "30", unit: "U/L", reference: "5 - 40", details: "" },
          { testName: "SGPT (ALT)", value: "28", unit: "U/L", reference: "7 - 56", details: "" },
        ],
      },
    ],
  };

  const barcodePayload = [
    {
      singleTests: [],
      panels: [
        {
          name: "LFT Profile",
          category: { category: "BIOCHEMISTRY" },
          hideMethod: false,
          hideInstrument: true,
          testsId: [
            {
              Name: "SGOT (AST)",
              method: "IFCC",
              instrument: "Mindray BS-240",
              hideMethod: false,
              hideInstrument: false,
            },
            {
              Name: "SGPT (ALT)",
              method: "UV Kinetic",
              instrument: "Mindray BS-240",
              hideMethod: true,
              hideInstrument: false,
            },
          ],
        },
      ],
    },
  ];

  const server = http.createServer((req, res) => {
    const reqUrl = (req.url || "/").split("?")[0];
    if (reqUrl === "/pages/pages/reportFormat1.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(fs.readFileSync(path.join(repoRoot, "private/pages/pages/reportFormat1.html")));
      return;
    }
    if (reqUrl === "/pages/pages/reportFormat1.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(fs.readFileSync(path.join(repoRoot, "private/pages/pages/reportFormat1.js")));
      return;
    }
    if (reqUrl === "/pages/pages/reportAction.shared.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(fs.readFileSync(path.join(repoRoot, "private/pages/pages/reportAction.shared.js")));
      return;
    }
    if (reqUrl === "/js/panelMethodInstrument.mjs" || reqUrl === "/js/clinicalRangeEvaluator.mjs" || reqUrl === "/js/selectiveReportEngine.mjs" || reqUrl === "/js/signatureLayoutEngine.mjs") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(fs.readFileSync(path.join(repoRoot, "public", reqUrl)));
      return;
    }
    if (reqUrl.startsWith("/vendor/")) {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end("");
      return;
    }
    if (reqUrl.startsWith("/api/v1/")) {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      if (reqUrl.endsWith("/ReportData")) {
        res.end(JSON.stringify(reportPayload));
        return;
      }
      if (reqUrl.endsWith("/getbarcodeTests")) {
        res.end(JSON.stringify(barcodePayload));
        return;
      }
      if (reqUrl.endsWith("/getbooking")) {
        res.end(JSON.stringify({ data: { bookingId: "BK-101", patientName: "Aarav Sharma", age: "32 Years", gender: "Male" } }));
        return;
      }
      if (reqUrl.endsWith("/getDoctorsSign")) {
        res.end(JSON.stringify({ showlab: true, showdoctorfirst: false, showdoctorsecond: false }));
        return;
      }
      if (reqUrl.endsWith("/templates")) {
        res.end(JSON.stringify({ data: { selectedFontSize: 13, selectedFontFamily: "Arial" } }));
        return;
      }
      res.end(JSON.stringify({}));
      return;
    }
    res.writeHead(404);
    res.end("");
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const browser = await puppeteer.launch(getPuppeteerLaunchOptions());
  const pageErrors = [];

  try {
    const page = await browser.newPage();
    page.on("pageerror", (err) => pageErrors.push(err?.message || String(err)));
    page.on("console", (msg) => {
      if (msg.type() === "error" && /ReferenceError|Cannot access|bootstrap failed/i.test(msg.text())) {
        pageErrors.push(msg.text());
      }
    });

    await page.evaluateOnNewDocument(() => {
      window.BASE_URL = window.location.origin;
      window.user = {
        _id: "user-1",
        pdfFormat: "reportFormat1",
        showprintsetting: false,
        tenantId: { _id: "tenant-1", modelType: "2layer" },
      };
    });

    await page.goto(`http://127.0.0.1:${port}/pages/pages/reportFormat1.html?value1=rep-1`, {
      waitUntil: "networkidle0",
    });
    try {
      await page.waitForSelector(".details-row .methods", { timeout: 5000 });
    } catch (waitErr) {
      assert.equal(pageErrors.length, 0, `Page errors during bootstrap: ${pageErrors.join("; ")}`);
      throw waitErr;
    }

    const domState = await page.evaluate(() => {
      const methods = Array.from(document.querySelectorAll(".details-row .methods")).map((el) => ({
        text: el.textContent.trim(),
        fontPx: Number.parseFloat(getComputedStyle(el).fontSize),
      }));
      const testTd = document.querySelector("table.test-table td.test-name");
      return {
        methods,
        bodyFontPx: testTd ? Number.parseFloat(getComputedStyle(testTd).fontSize) : 0,
      };
    });

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join("; ")}`);
    assert.deepEqual(
      domState.methods.map((m) => m.text),
      ["Method: IFCC"],
      "Panel hideInstrument=true hides Instrument on both child tests while SGPT's hideMethod=true hides Method only on SGPT"
    );
    assert.equal(
      domState.methods[0].fontPx,
      domState.bodyFontPx - 4,
      `Expected Method font ${domState.bodyFontPx - 4}px, got ${domState.methods[0].fontPx}px`
    );
  } finally {
    await browser.close();
    server.close();
  }
});

for (const line of results) console.log(line);
if (process.exitCode && process.exitCode !== 0) {
  process.exit(process.exitCode);
}
console.log(`\nSummary: ${results.length}/${results.length} passed`);

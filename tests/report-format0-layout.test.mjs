import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PDFDocument } from "pdf-lib";
import puppeteer from "puppeteer";
import QRCode from "qrcode";

import {
  REPORT_FORMAT0_ID,
  isReportFormat0,
  extractFormat0HeaderData,
  normalizeFormat0BodyMarkup,
  splitBodyBySpecimenGroups,
  buildFormat0PdfBodyDocument,
  getEmbeddedRobotoFontCss,
  generateFormat0PdfBuffer,
} from "../src/utils/pdfReportFormatHelpers.js";
import { addBackgroundToPdf } from "../src/utils/pdfBackground.js";
import { isReportFormat1 } from "../src/utils/pdfFormat1Helpers.js";
import { getPuppeteerLaunchOptions } from "../src/utils/puppeteerRuntime.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

const results = [];
const check = async (name, fn) => {
  try {
    await fn();
    results.push(`PASS  ${name}`);
  } catch (err) {
    results.push(`FAIL  ${name} -> ${err.stack || err.message}`);
    process.exitCode = 1;
  }
};

await check("Format routing distinguishes Format Default (reportFormat) cleanly from Format 1/3/4/5", () => {
  assert.equal(isReportFormat0({ pdfformat: REPORT_FORMAT0_ID }), true);
  assert.equal(isReportFormat1({ pdfformat: REPORT_FORMAT0_ID }), false);

  assert.equal(isReportFormat0({ pdfformat: "reportFormat1" }), false);
  assert.equal(isReportFormat0({ pdfformat: "reportFormat5" }), false);
  assert.equal(isReportFormat0({ pdfformat: "reportFormat3", format3: true }), false);

  const f0Markup = `<div class="rf0-header-card"><span data-rf0-field="patientName">Mr. DINESH PAL</span></div>`;
  assert.equal(isReportFormat0({ header: f0Markup }), true);
  assert.equal(isReportFormat1({ header: f0Markup }), false);
});

await check("normalizeFormat0BodyMarkup promotes multi-parameter headings with underline & splits H/L flags", () => {
  const rawHtml = `
    <section class="rf0-section category-div" data-specimen-barcode="OH181750">
      <div class="rf0-panel-heading">COMPLETE BLOOD COUNT (CBC)</div>
      <table class="rf0-table">
        <thead><tr><th>Test Name</th><th>Value</th><th>Unit</th><th>Reference</th><th>Action</th></tr></thead>
        <tbody>
          <tr>
            <td>GLYCATED HAEMOGLOBIN</td>
            <td></td><td></td><td></td>
            <td><button class="delete-btn">Delete</button></td>
          </tr>
          <tr>
            <td><div id="parameters">HbA1c</div></td>
            <td>H 7.4</td>
            <td>%</td>
            <td>4.0 - 5.6</td>
            <td><button class="delete-btn">Delete</button></td>
          </tr>
          <tr>
            <td>Platelet Count</td>
            <td>L 124</td>
            <td>10^3/uL</td>
            <td>150 - 450</td>
            <td><button class="delete-btn">Delete</button></td>
          </tr>
        </tbody>
      </table>
      <div class="notes"><span style="margin-left:55%;">Clinical Note</span></div>
    </section>
  `;

  const normalized = normalizeFormat0BodyMarkup(rawHtml, {
    HighLow: true,
    HLinred: false,
    BoldRow: true,
  });

  assert.ok(!normalized.includes("delete-btn"), "UI delete buttons must be stripped");
  assert.ok(!normalized.includes("Action"), "Action header column must be stripped");
  assert.ok(normalized.includes("rf0-multiparam-heading-text"), "Multi-parameter heading must carry underlined class");
  assert.ok(normalized.includes("rf0-subparam-row"), "Sub-parameter must carry indent class");
  assert.ok(normalized.includes(`<span class="rf0-flag">L</span>`), "L flag must be aligned in flag rail");
  assert.ok(!/margin-left\s*:\s*55%/i.test(normalized), "Legacy 55% margin-left note hack must be stripped");
});

await check("normalizeFormat0BodyMarkup strips CKEditor method spacers/margins & embeds Roboto clinical font CSS", async () => {
  const dirtyHtml = `
    <section class="rf0-section category-div" data-specimen-barcode="OH181750">
      <table class="rf0-table">
        <tbody>
          <tr>
            <td>
              <span class="rf0-test-title">Hemoglobin</span>
              <div class="rf0-method-lines" style="margin-top:12px;">
                <p><br></p>
                <p style="margin-top:8px;margin-bottom:10px;line-height:2;">Method: SLS-Hb</p>
                <p>&nbsp;</p>
              </div>
            </td>
            <td>13.4</td><td>g/dL</td><td>13.0 - 17.0</td>
          </tr>
          <tr class="method-row"><td colspan="4"><p><br></p><p style="margin:10px;">Instrument: Sysmex</p></td></tr>
          <tr class="method-row"><td colspan="4"><p>&nbsp;</p></td></tr>
        </tbody>
      </table>
      <div class="rf0-end-of-report">End of Report</div>
      <div class="rf0-section-divider"></div>
    </section>
  `;
  const normalized = normalizeFormat0BodyMarkup(dirtyHtml);
  assert.ok(!normalized.includes("&nbsp;"), "Blank &nbsp; method paragraphs must be removed");
  assert.ok(!normalized.includes("margin-top:8px"), "Inline method margins must be stripped");
  assert.ok(!normalized.includes("rf0-end-of-report"), "Stale mid-body End of Report must be stripped before final assembly");
  assert.ok(normalized.includes("Method: SLS-Hb"), "Valid Method text must be preserved");
  assert.ok(normalized.includes("Instrument: Sysmex"), "Valid Instrument text must be preserved");
  // Empty method row should be dropped leaving only 2 rows (main row + 1 non-empty method row)
  const trMatches = normalized.match(/<tr\b/g) || [];
  assert.equal(trMatches.length, 2, `Expected 2 rows after dropping empty method-row, got ${trMatches.length}`);

  const fontCss = await getEmbeddedRobotoFontCss();
  assert.ok(fontCss.includes("LabFlowRoboto") && fontCss.includes("data:font/woff2;base64,"), "Roboto WOFF2 fonts must embed inline cleanly");
  const finalDoc = buildFormat0PdfBodyDocument({
    htmlContent: normalized,
    selectedFontFamily: "Arial",
    RowSpacing: 6,
    embeddedFontCss: fontCss,
    appendEndOfReport: true,
  });
  assert.ok(finalDoc.includes("End of Report"), "Final group PDF body must append End of Report divider");
  assert.ok(finalDoc.includes("padding: 1.3px 6px"), "Compact row padding (6 * 0.22 = 1.3px) must be applied");
});

await check("splitBodyBySpecimenGroups separates contiguous specimen barcode groups accurately", () => {
  const multiBody = `
    <section class="rf0-section" data-specimen-barcode="OH181750">CBC Section</section>
    <section class="rf0-section" data-specimen-barcode="OH181750">Lipid Section</section>
    <section class="rf0-section" data-specimen-barcode="OH181751">Urine Routine</section>
  `;
  const groups = splitBodyBySpecimenGroups(multiBody, "OH181750");
  assert.equal(groups.length, 2);
  assert.equal(groups[0].barcode, "OH181750");
  assert.ok(groups[0].bodyHtml.includes("CBC Section") && groups[0].bodyHtml.includes("Lipid Section"));
  assert.equal(groups[1].barcode, "OH181751");
  assert.ok(groups[1].bodyHtml.includes("Urine Routine"));
});

// Sample realistic clinical payload modeled on multi-specimen / multi-parameter report
const SAMPLE_QR_DATA_URL = await QRCode.toDataURL(
  "https://labflowlis.com/pages/download_reports.html?report=rep-f0-100",
  { margin: 1, width: 140 }
);

const mockReportDoc = {
  _id: "rep-f0-100",
  bookingId: "OH181750",
  patientName: "Mr. DINESH PAL",
  year: "51",
  gender: "Male",
  referredBy: "Dr. SELF",
  labName: "Metro Diagnostics Pvt. Ltd.",
  registeredOn: "13-09-2025 10:36 AM",
  collectedOn: "13-09-2025 10:36 AM",
  receivedOn: "13-09-2025 10:37 AM",
  reportedOn: "13-09-2025 06:02 PM",
  signOff: true,
  CategoryAndTest: [
    {
      category: "HAEMATOLOGY",
      title: "COMPLETE BLOOD COUNT (CBC)",
      tests: [
        { testName: "Haemoglobin", value: "13.4", unit: "g/dL", reference: "13.0 - 17.0", details: "<p><br></p><p class='methods' style='margin-top:8px;margin-bottom:8px;'>Method: SLS-Hb</p><p>&nbsp;</p><p class='methods'>Instrument: Sysmex XN-1000</p>" },
        { testName: "Total Leucocyte Count", value: "7.8", unit: "10^3/uL", reference: "4.0 - 10.0" },
        { testName: "DIFFERENTIAL LEUCOCYTE COUNT", value: "", unit: "", reference: "", isMultiParameterHeading: true },
        { testName: '<div id="parameters">Neutrophils</div>', value: "62", unit: "%", reference: "40 - 80" },
        { testName: '<div id="parameters">Lymphocytes</div>', value: "28", unit: "%", reference: "20 - 40" },
        { testName: '<div id="parameters">Monocytes</div>', value: "6", unit: "%", reference: "2 - 10" },
        { testName: '<div id="parameters">Eosinophils</div>', value: "3", unit: "%", reference: "1 - 6" },
        { testName: '<div id="parameters">Basophils</div>', value: "1", unit: "%", reference: "0 - 2" },
        { testName: "Platelet Count", value: "124", unit: "10^3/uL", reference: "150 - 450", highLow: "L", isAbnormal: true, details: "<p class='methods'>Method: Impedance</p><p class='methods'>Instrument: Sysmex XN-1000</p>" },
      ],
      notes: "Correlate with clinical findings and peripheral smear.",
    },
    {
      category: "CLINICAL PATHOLOGY",
      title: "URINE ROUTINE EXAMINATION",
      tests: [
        { testName: "PHYSICAL EXAMINATION", value: "", unit: "", reference: "", isMultiParameterHeading: true },
        { testName: '<div id="parameters">Colour</div>', value: "Pale Yellow", unit: "", reference: "Pale Yellow" },
        { testName: '<div id="parameters">Appearance</div>', value: "Clear", unit: "", reference: "Clear" },
        { testName: '<div id="parameters">Specific Gravity</div>', value: "1.015", unit: "", reference: "1.005 - 1.030" },
        { testName: "CHEMICAL EXAMINATION", value: "", unit: "", reference: "", isMultiParameterHeading: true },
        { testName: '<div id="parameters">Urine Sugar</div>', value: "Nil", unit: "", reference: "Nil" },
        { testName: '<div id="parameters">Urine Protein</div>', value: "Trace", unit: "", reference: "Nil", isAbnormal: true },
        { testName: '<div id="parameters">Ketone Bodies</div>', value: "Negative", unit: "", reference: "Negative" },
      ],
      documented: `
        <h4>Clinical Significance</h4>
        <ul>
          <li>Trace proteinuria should be correlated with repeat early-morning spot urine microalbumin.</li>
        </ul>
      `,
    },
  ],
};

const mockBarcodePayload = [
  {
    barcodes: {
      barcodes: [
        { barcode: "OH181750", sampleType: "EDTA Whole Blood", testandpannelArray: ["COMPLETE BLOOD COUNT (CBC)"], testIds: [] },
        { barcode: "OH181751", sampleType: "Urine", testandpannelArray: ["URINE ROUTINE EXAMINATION"], testIds: [] },
      ],
    },
    panels: [
      { name: "COMPLETE BLOOD COUNT (CBC)", hideMethod: false, hideInstrument: true },
      { name: "URINE ROUTINE EXAMINATION", hideMethod: true, hideInstrument: true },
    ],
    singleTests: [],
    packages: [],
  },
];

await check("Headless Chromium renders reportFormat preview with A4 sheets, per-page barcode, underlined multi-param headings, & generates valid multi-page PDF", async () => {
  const receivedGetPdfPayloads = [];
  const server = http.createServer((req, res) => {
    const reqPath = (req.url || "/").split("?")[0];
    if (reqPath === "/pages/pages/reportFormat.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(fs.readFileSync(path.join(repoRoot, "private/pages/pages/reportFormat.html")));
      return;
    }
    if (reqPath === "/pages/pages/reportFormat.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(fs.readFileSync(path.join(repoRoot, "private/pages/pages/reportFormat.js")));
      return;
    }
    if (reqPath === "/pages/pages/reportAction.shared.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(fs.readFileSync(path.join(repoRoot, "private/pages/pages/reportAction.shared.js")));
      return;
    }
    if (reqPath.startsWith("/js/") && fs.existsSync(path.join(repoRoot, "public", reqPath))) {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(fs.readFileSync(path.join(repoRoot, "public", reqPath)));
      return;
    }
    if (reqPath === "/vendor/jsbarcode/JsBarcode.all.min.js") {
      const p = path.join(repoRoot, "public/vendor/jsbarcode/JsBarcode.all.min.js");
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(fs.existsSync(p) ? fs.readFileSync(p) : "");
      return;
    }
    if (reqPath === "/admin/pages/pages/printsetting.html" || reqPath === "/pages/pages/printsetting.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<html><body><h1>Print Settings Mock</h1></body></html>");
      return;
    }
    if (reqPath.startsWith("/fonts/")) {
      const fontPath = path.join(repoRoot, "public", reqPath);
      if (fs.existsSync(fontPath) && fs.statSync(fontPath).isFile()) {
        res.writeHead(200, {
          "Content-Type": reqPath.endsWith(".woff2")
            ? "font/woff2"
            : reqPath.endsWith(".css")
            ? "text/css; charset=utf-8"
            : "application/octet-stream",
        });
        res.end(fs.readFileSync(fontPath));
        return;
      }
      res.writeHead(404);
      res.end("");
      return;
    }
    if (reqPath.startsWith("/vendor/")) {
      const vendorPath = path.join(repoRoot, "public", reqPath);
      if (fs.existsSync(vendorPath) && fs.statSync(vendorPath).isFile()) {
        res.writeHead(200, {
          "Content-Type": reqPath.endsWith(".css") ? "text/css" : "application/javascript; charset=utf-8",
        });
        res.end(fs.readFileSync(vendorPath));
        return;
      }
      res.writeHead(200, { "Content-Type": reqPath.endsWith(".css") ? "text/css" : "application/javascript" });
      res.end("");
      return;
    }
    if (reqPath.startsWith("/api/v1/")) {
      if (reqPath.endsWith("/get-pdf")) {
        const chunks = [];
        req.on("data", (c) => chunks.push(c));
        req.on("end", async () => {
          try {
            const body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
            receivedGetPdfPayloads.push(body);
            const buf = await generateFormat0PdfBuffer(
              {
                ...body,
                footermarginPx: Number.parseFloat(body.footermargin || 1) * 37.795,
              },
              {
                launchPdfBrowser: () => puppeteer.launch(getPuppeteerLaunchOptions()),
              }
            );
            res.writeHead(200, {
              "Content-Type": "application/pdf",
              "Content-Length": buf.length,
            });
            res.end(buf);
          } catch (err) {
            res.writeHead(500, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ message: err?.message || "PDF failed" }));
          }
        });
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      if (reqPath.endsWith("/ReportData")) {
        res.end(JSON.stringify({ report: mockReportDoc, modelType: "2layer" }));
        return;
      }
      if (reqPath.endsWith("/getbooking")) {
        res.end(JSON.stringify({ data: { bookingId: "OH181750", patientName: "Mr. DINESH PAL", mobile: "9876543210" } }));
        return;
      }
      if (reqPath.endsWith("/getbarcodeTests")) {
        res.end(JSON.stringify(mockBarcodePayload));
        return;
      }
      if (reqPath.endsWith("/getDoctorsSign")) {
        res.end(JSON.stringify({
          showlab: false,
          showdoctorfirst: true,
          showdoctorsecond: true,
          firstdoctorsigninfo: "Dr. A. Verma\nMD Pathology",
          seconddoctorsigninfo: "Dr. R. Singh\nConsultant Biochemist",
        }));
        return;
      }
      if (reqPath.endsWith("/getting-pdf-data")) {
        res.end(JSON.stringify({
          selectedFontFamily: "Arial",
          selectedFontSize: 11.5,
          RowSpacing: 6,
          HLinred: false,
          BoldRow: true,
          HighLow: true,
          showInvest: false,
        }));
        return;
      }
      if (reqPath.endsWith("/generate-qr")) {
        res.end(JSON.stringify({ qrCode: SAMPLE_QR_DATA_URL }));
        return;
      }
      if (reqPath.endsWith("/generate-barcode")) {
        res.end(JSON.stringify({ barcode: SAMPLE_QR_DATA_URL }));
        return;
      }
      res.end(JSON.stringify({}));
      return;
    }
    res.writeHead(404);
    res.end("");
  });

  // Helper to create a valid A4 sample PDF letterhead data URL for margin parity verification
  const createSampleLetterheadDataUrl = async () => {
    const doc = await PDFDocument.create();
    const pg = doc.addPage([595.28, 841.89]);
    pg.drawText("CLINIC HEADER BAND", { x: 40, y: 805, size: 12 });
    const bytes = await doc.save();
    return `data:application/pdf;base64,${Buffer.from(bytes).toString("base64")}`;
  };
  const sampleLetterheadUrl = await createSampleLetterheadDataUrl();

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const browser = await puppeteer.launch(getPuppeteerLaunchOptions());
  const pageErrors = [];

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 1400 });
    page.on("pageerror", (err) => pageErrors.push(err?.message || String(err)));
    page.on("console", (msg) => {
      if (msg.type() === "error" && /ReferenceError|TypeError|SyntaxError/i.test(msg.text())) {
        pageErrors.push(msg.text());
      }
    });

    await page.evaluateOnNewDocument(() => {
      window.BASE_URL = window.location.origin;
      window.user = { _id: "u1", pdfFormat: "reportFormat", tenantId: { _id: "t1", modelType: "2layer" } };
    });

    await page.goto(`http://127.0.0.1:${port}/pages/pages/reportFormat.html?value1=rep-f0-100`, {
      waitUntil: "networkidle0",
    });

    await page.waitForSelector(".rf0-sheet", { timeout: 6000 });
    await page.waitForFunction(() => {
      const loader = document.getElementById("pageBootLoader");
      return !loader || loader.classList.contains("is-hidden");
    }, { timeout: 6000 });

    const domSummary = await page.evaluate(() => {
      const sheets = Array.from(document.querySelectorAll(".rf0-sheet"));
      const sheetBarcodes = sheets.map((s) => ({
        attr: s.dataset.specimenBarcode || "",
        headerText: (s.querySelector(".rf0-barcode-text")?.textContent || "").trim(),
        pageNum: (s.querySelector(".rf0-page-number")?.textContent || "").trim(),
        hasBarcodeImg: Boolean(s.querySelector(".rf0-barcode-img")?.getAttribute("src")),
        qrVisible: Boolean(s.querySelector("#qrimg") && getComputedStyle(s.querySelector(".rf0-qr-block")).display !== "none"),
      }));

      const multiHeadings = Array.from(document.querySelectorAll(".rf0-multiparam-heading-text")).map((el) => ({
        text: el.textContent.trim(),
        decoration: getComputedStyle(el).textDecorationLine,
      }));

      const subParams = Array.from(document.querySelectorAll("tr.rf0-subparam-row td.rf0-col-test")).map((td) =>
        Number.parseFloat(getComputedStyle(td).paddingLeft)
      );

      const methodLines = Array.from(document.querySelectorAll(".rf0-method-lines")).map((el) => ({
        text: el.textContent.trim(),
        height: Math.round(el.getBoundingClientRect().height * 10) / 10,
      }));
      const endMarkersBySheet = sheets.map((s) => ({
        hasEndOfReport: Boolean(s.querySelector(".rf0-end-of-report")),
        endText: (s.querySelector(".rf0-end-of-report")?.textContent || "").trim(),
        lastDividerDisplay: s.querySelector(".rf0-sheet-body > .rf0-section:last-of-type > .rf0-section-divider")
          ? getComputedStyle(s.querySelector(".rf0-sheet-body > .rf0-section:last-of-type > .rf0-section-divider")).display
          : "none",
      }));
      const previewFontFamily = sheets[0] ? getComputedStyle(sheets[0]).fontFamily : "";
      const abnormalRows = Array.from(document.querySelectorAll("tr.rf0-row-abnormal")).map((tr) => ({
        flag: tr.querySelector(".rf0-flag")?.textContent?.trim() || "",
        val: tr.querySelector(".rf0-val-text")?.textContent?.trim() || "",
        fontWeight: getComputedStyle(tr.querySelector("td")).fontWeight,
      }));

      return { sheetBarcodes, multiHeadings, subParams, methodLines, endMarkersBySheet, previewFontFamily, abnormalRows };
    });

    assert.equal(pageErrors.length, 0, `Unexpected page errors: ${pageErrors.join("; ")}`);
    assert.ok(domSummary.sheetBarcodes.length >= 2, `Expected >= 2 A4 sheets across specimen transition, got ${domSummary.sheetBarcodes.length}`);
    assert.equal(domSummary.sheetBarcodes[0].headerText, "OH181750");
    assert.equal(domSummary.sheetBarcodes[1].headerText, "OH181751");
    assert.equal(domSummary.sheetBarcodes[0].pageNum, `Page 1 of ${domSummary.sheetBarcodes.length}`);
    assert.equal(domSummary.sheetBarcodes[1].pageNum, `Page 2 of ${domSummary.sheetBarcodes.length}`);
    assert.equal(domSummary.sheetBarcodes[0].qrVisible, true);
    assert.ok(domSummary.previewFontFamily.includes("LabFlowRoboto"), `Expected LabFlowRoboto preview font, got ${domSummary.previewFontFamily}`);
    assert.equal(domSummary.endMarkersBySheet[0].hasEndOfReport, false, "First page must NOT show End of Report");
    assert.equal(domSummary.endMarkersBySheet[domSummary.endMarkersBySheet.length - 1].hasEndOfReport, true, "Final page MUST show End of Report");
    assert.equal(domSummary.endMarkersBySheet[domSummary.endMarkersBySheet.length - 1].endText, "End of Report");
    assert.equal(domSummary.endMarkersBySheet[domSummary.endMarkersBySheet.length - 1].lastDividerDisplay, "none", "Final section plain divider must hide so End of Report line replaces it cleanly");

    assert.ok(domSummary.multiHeadings.length >= 3, "Expected multi-parameter headings for CBC DLC and Urine panels");
    for (const mh of domSummary.multiHeadings) {
      assert.ok(
        mh.decoration.includes("underline"),
        `Expected underline on multi-parameter heading "${mh.text}", got "${mh.decoration}"`
      );
    }
    assert.ok(domSummary.subParams.every((px) => px >= 14), "Sub-parameters must be indented >= 14px");
    assert.ok(
      domSummary.methodLines.some((m) => m.text.includes("SLS-Hb") && !m.text.includes("Sysmex") && m.height <= 16),
      `panelMethodInstrument filter & whitespace cleanup must keep compact Method line (<=16px), got ${JSON.stringify(domSummary.methodLines)}`
    );
    assert.ok(
      domSummary.abnormalRows.some((r) => r.flag === "L" && r.val === "124"),
      "Expected Platelet Count abnormal row with L flag"
    );

    // Verify top command box buttons exist inside topbar (no bottom fixed dock) and never overflow across viewports
    const checkViewportTopbar = async (width, height, screenshotName = "") => {
      await page.setViewport({ width, height });
      await new Promise((r) => setTimeout(r, 120));
      const metrics = await page.evaluate(() => {
        const bottomDock = document.getElementById("lfReportActionDock");
        const topbar = document.getElementById("rf0Topbar");
        const btns = Array.from(topbar?.querySelectorAll("button") || []);
        const overflowing = btns
          .filter((b) => {
            const r = b.getBoundingClientRect();
            return r.width > 0 && (r.left < -0.5 || r.right > window.innerWidth + 0.5);
          })
          .map((b) => b.id || b.textContent.trim());
        return {
          hasBottomDock: Boolean(bottomDock),
          hasCheckbox: Boolean(document.getElementById("checkbox")),
          hasPatientSummary: Boolean(document.getElementById("rf0TopPatientSummary")),
          hasSpecimenPills: Boolean(document.getElementById("rf0SpecimenPills")),
          docOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          scrollW: document.documentElement.scrollWidth,
          winW: window.innerWidth,
          btnIds: btns.map((b) => b.id).filter(Boolean),
          overflowing,
          topbarH: topbar ? Math.round(topbar.getBoundingClientRect().height) : 0,
        };
      });
      assert.equal(metrics.hasBottomDock, false, "Bottom fixed dock must be removed");
      assert.equal(metrics.hasCheckbox, false, "Without Letterhead toggle checkbox must be removed");
      assert.equal(metrics.hasPatientSummary, false, "Patient name & booking ID must be removed from topbar");
      assert.equal(metrics.hasSpecimenPills, false, "Barcode chips must be removed from topbar");
      assert.equal(metrics.overflowing.length, 0, `Overflowing buttons at ${width}px: ${metrics.overflowing.join(", ")}`);
      assert.equal(metrics.docOverflow, false, `Horizontal scroll overflow at ${width}px (${metrics.scrollW} > ${metrics.winW})`);
      assert.ok(metrics.btnIds.includes("viewWithoutLhBtn"), "Must have Without Letterhead PDF button");
      assert.ok(metrics.btnIds.includes("viewWithLhBtn"), "Must have With Letterhead PDF button");
      assert.ok(
        metrics.btnIds.indexOf("viewWithoutLhBtn") < metrics.btnIds.indexOf("viewWithLhBtn"),
        "Without Letterhead PDF button must be placed FIRST before With Letterhead PDF"
      );
      assert.ok(!metrics.btnIds.includes("download"), "Download button must be removed");
      assert.ok(!metrics.btnIds.includes("viewPdf"), "Old single View PDF button must be replaced");
      if (screenshotName) {
        await page.screenshot({ path: path.join(scratchDir, screenshotName), fullPage: false });
      }
      return metrics;
    };

    const scratchDir = path.join(
      "C:/Users/kaifx/.gemini/antigravity/brain/3c9ecdb6-7b90-46dd-832b-8c6aabe0c779/scratch"
    );
    fs.mkdirSync(scratchDir, { recursive: true });

    // Verify ultra-compact clinical row spacing (paddingTop <= 2.2px on normal cells)
    const rowSpacingCheck = await page.evaluate(() => {
      const td = document.querySelector("tr.rf0-result-row td.rf0-col-test");
      return td ? Number.parseFloat(getComputedStyle(td).paddingTop) : 99;
    });
    assert.ok(rowSpacingCheck <= 2.2, `Row top padding must stay compact (<= 2.2px), got ${rowSpacingCheck}px`);

    await checkViewportTopbar(1280, 900, "rf0-topbar-desktop.png");
    await checkViewportTopbar(820, 900);
    await checkViewportTopbar(390, 844, "rf0-topbar-mobile.png");
    await page.setViewport({ width: 1280, height: 1400 });

    // Click "Without Letterhead PDF" first (primary) and "With Letterhead PDF" second
    const withoutTabPromise = browser.waitForTarget((t) => t.opener() === page.target(), { timeout: 20000 });
    await page.click("#viewWithoutLhBtn");
    const withoutTab = await withoutTabPromise;
    await page.bringToFront();
    await page.waitForFunction(
      () => document.getElementById("viewWithoutLhBtn")?.disabled === false,
      { timeout: 60000 }
    );
    const toastErrWithout = await page.evaluate(() => document.getElementById("rf0StatusToast")?.dataset?.tone || "");
    assert.notEqual(toastErrWithout, "error", "Without Letterhead PDF must succeed cleanly");
    await withoutTab.page().then((p) => p?.close()).catch(() => {});

    const withTabPromise = browser.waitForTarget((t) => t.opener() === page.target(), { timeout: 20000 });
    await page.click("#viewWithLhBtn");
    const withTab = await withTabPromise;
    await page.bringToFront();
    await page.waitForFunction(() => document.getElementById("viewWithLhBtn")?.disabled === false, {
      timeout: 60000,
    });
    const toastErrWith = await page.evaluate(() => document.getElementById("rf0StatusToast")?.dataset?.tone || "");
    assert.notEqual(toastErrWith, "error", "With Letterhead PDF must succeed cleanly");
    await withTab.page().then((p) => p?.close()).catch(() => {});

    assert.equal(receivedGetPdfPayloads.length, 2, "Expected 2 live /get-pdf calls");
    assert.equal(receivedGetPdfPayloads[0].withLetterhead, false);
    assert.equal(receivedGetPdfPayloads[0].checkBox, true);
    assert.equal(receivedGetPdfPayloads[1].withLetterhead, true);
    assert.equal(receivedGetPdfPayloads[1].checkBox, false);
    assert.equal(receivedGetPdfPayloads[1].pdfformat, "reportFormat");

    // Verify Print button generates isolated print PDF cleanly
    await page.click("#printbtn");
    await page.waitForFunction(() => document.getElementById("printbtn")?.disabled === false && Boolean(document.getElementById("rf0PrintPdfFrame")), {
      timeout: 60000,
    });
    assert.equal(receivedGetPdfPayloads.length, 3, "Print button must request clean A4 PDF payload");

    // Verify Print Settings opens in a brand new standalone tab (never SPA window.loadPage)
    await page.evaluate(() => {
      window.__loadedSpaPages = [];
      window.loadPage = async (pg) => {
        window.__loadedSpaPages.push(pg);
      };
    });
    const settingsTabPromise = browser.waitForTarget((t) => t.opener() === page.target(), { timeout: 15000 });
    await page.click("#PDFsettinganchr");
    const settingsTarget = await settingsTabPromise;
    const settingsPage = await settingsTarget.page();
    await page.bringToFront();
    await page.waitForFunction(() => document.getElementById("PDFsetting")?.disabled === false, { timeout: 15000 });
    await settingsPage?.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 8000 }).catch(() => {});
    const settingsNav = await page.evaluate(() => ({
      spaCalls: window.__loadedSpaPages,
      pdfformat: localStorage.getItem("pdfformat"),
      myKey: localStorage.getItem("myKey"),
      value1: localStorage.getItem("value1"),
      href: document.getElementById("PDFsettinganchr")?.getAttribute("href") || "",
      target: document.getElementById("PDFsettinganchr")?.getAttribute("target") || "",
    }));
    const settingsTabUrl = settingsPage ? settingsPage.url() : "";
    await settingsPage?.close().catch(() => {});

    assert.deepEqual(settingsNav.spaCalls, [], "Print Settings MUST open in a new tab, NOT via SPA loadPage");
    assert.equal(settingsNav.target, "_blank");
    assert.ok(settingsTabUrl.endsWith("/admin/pages/pages/printsetting.html"), `Expected new tab URL ending /admin/pages/pages/printsetting.html, got "${settingsTabUrl}"`);
    assert.equal(settingsNav.pdfformat, "reportFormat");
    assert.equal(settingsNav.myKey, "rep-f0-100");
    assert.equal(settingsNav.value1, "rep-f0-100");

    const sheets = await page.$$(".rf0-sheet");
    if (sheets[0]) await sheets[0].screenshot({ path: path.join(scratchDir, "rf0-preview-page1.png") });
    if (sheets[1]) await sheets[1].screenshot({ path: path.join(scratchDir, "rf0-preview-page2.png") });

    // Generate server PDF via generateFormat0PdfBuffer using captured client payload logic
    const extracted = await page.evaluate(() => {
      // Trigger clicking nothing destructive; reconstruct payload directly from DOM sections
      const headerCard = document.querySelector(".rf0-sheet-header .rf0-header-card")?.outerHTML || "";
      const footerCard = document.querySelector(".rf0-sheet-footer .rf0-footer-flex")?.outerHTML || "";
      const bodySections = Array.from(document.querySelectorAll(".rf0-sheet"))
        .map((sheet) => {
          const code = sheet.dataset.specimenBarcode || "";
          const img = sheet.querySelector(".rf0-barcode-img")?.getAttribute("src") || "";
          return Array.from(sheet.querySelectorAll(".rf0-section"))
            .map((sec) => {
              const clone = sec.cloneNode(true);
              clone.setAttribute("data-specimen-barcode", code);
              if (img) clone.setAttribute("data-specimen-barcode-img", img);
              return clone.outerHTML;
            })
            .join("\n");
        })
        .join("\n");
      return { headerCard, footerCard, bodySections };
    });

    const headerParsed = extractFormat0HeaderData(extracted.headerCard);
    assert.equal(headerParsed.patientName, "Mr. DINESH PAL");
    assert.equal(headerParsed.regNo, "OH181750");

    const pdfBuffer = await generateFormat0PdfBuffer(
      {
        header: extracted.headerCard,
        htmlContent: extracted.bodySections,
        footer: extracted.footerCard,
        selectedFontFamily: "Arial",
        selectedFontSize: 11.5,
        RowSpacing: 6,
        HighLow: true,
        HLinred: false,
        BoldRow: true,
        showInvest: false,
        showlab: false,
        showdoctorfirst: true,
        showdoctorsecond: true,
        signatureLayout: {
          isCustom: true,
          footer: { isCustom: true, bottomPx: 14 },
          slots: {
            doc1: { xPct: 40, yPx: 6, widthPct: 24, heightPx: 54 },
            doc2: { xPct: 70, yPx: 6, widthPct: 24, heightPx: 54 },
          },
        },
      },
      {
        launchPdfBrowser: () => puppeteer.launch(getPuppeteerLaunchOptions()),
      }
    );

    assert.ok(Buffer.isBuffer(pdfBuffer) && pdfBuffer.subarray(0, 5).toString("utf8") === "%PDF-", "Must emit valid PDF bytes");
    const parsedPdf = await PDFDocument.load(pdfBuffer);
    assert.ok(parsedPdf.getPageCount() >= 2, `Generated PDF should have >= 2 pages across specimen groups, got ${parsedPdf.getPageCount()}`);

    fs.writeFileSync(path.join(scratchDir, "rf0-sample-output.pdf"), pdfBuffer);

    // Rasterize generated PDF pages via bundled pdf.js & verify text + visual layout
    const pdfBase64 = pdfBuffer.toString("base64");
    const pdfInspection = await page.evaluate(async (b64) => {
      const loadScript = (src) =>
        new Promise((resolve, reject) => {
          const s = document.createElement("script");
          s.src = src;
          s.onload = resolve;
          s.onerror = reject;
          document.head.appendChild(s);
        });
      if (!window.pdfjsLib) {
        await loadScript("/vendor/pdfjs/pdf.min.js");
      }
      const lib = window.pdfjsLib;
      lib.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.min.js";
      const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const pdfDoc = await lib.getDocument({ data: raw }).promise;
      const pageSummaries = [];
      for (let pNum = 1; pNum <= pdfDoc.numPages; pNum++) {
        const pdfPage = await pdfDoc.getPage(pNum);
        const textContent = await pdfPage.getTextContent();
        const text = textContent.items.map((it) => it.str).join(" ");
        const vp = pdfPage.getViewport({ scale: 1.8 });
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await pdfPage.render({ canvasContext: ctx, viewport: vp }).promise;
        pageSummaries.push({
          pageNumber: pNum,
          text,
          pngDataUrl: canvas.toDataURL("image/png"),
        });
      }
      return pageSummaries;
    }, pdfBase64);

    assert.equal(pdfInspection.length, parsedPdf.getPageCount());
    assert.ok(pdfInspection[0].text.includes("OH181750"), "PDF Page 1 header must contain specimen barcode OH181750");
    assert.ok(pdfInspection[0].text.includes("10:36 AM"), "PDF Page 1 header must preserve registration timestamp");
    assert.ok(pdfInspection[0].text.includes("06:02 PM"), "PDF Page 1 header must preserve reported timestamp");
    assert.ok(pdfInspection[0].text.includes("Page 1 of 2"), "PDF Page 1 footer must stamp Page 1 of 2");
    assert.ok(!pdfInspection[0].text.includes("End of Report"), "PDF Page 1 must NOT show End of Report");
    assert.ok(pdfInspection[1].text.includes("OH181751"), "PDF Page 2 header must contain specimen barcode OH181751");
    assert.ok(pdfInspection[1].text.includes("Page 2 of 2"), "PDF Page 2 footer must stamp Page 2 of 2");
    assert.ok(pdfInspection[1].text.includes("End of Report"), "PDF Final Page MUST show centered End of Report");

    pdfInspection.forEach((p, i) => {
      const base64Body = p.pngDataUrl.replace(/^data:image\/png;base64,/, "");
      fs.writeFileSync(path.join(scratchDir, `rf0-pdf-page${i + 1}.png`), Buffer.from(base64Body, "base64"));
    });

    // Verify Without Letterhead vs With Letterhead PDF produce IDENTICAL dynamic header top Y margin (3.0 cm)
    const plainPdf = await generateFormat0PdfBuffer(
      {
        header: receivedGetPdfPayloads[0].header,
        htmlContent: receivedGetPdfPayloads[0].htmlContent,
        footer: receivedGetPdfPayloads[0].footer,
        headermargin: "3.0",
        selectedFontFamily: "Arial",
        selectedFontSize: 11.5,
      },
      { launchPdfBrowser: () => puppeteer.launch(getPuppeteerLaunchOptions()) }
    );
    const lhPdf = await generateFormat0PdfBuffer(
      {
        header: receivedGetPdfPayloads[1].header,
        htmlContent: receivedGetPdfPayloads[1].htmlContent,
        footer: receivedGetPdfPayloads[1].footer,
        headermargin: "3.0",
        selectedFontFamily: "Arial",
        selectedFontSize: 11.5,
      },
      {
        launchPdfBrowser: () => puppeteer.launch(getPuppeteerLaunchOptions()),
        addBackgroundToPdf,
        backgroundImageUrl: sampleLetterheadUrl,
      }
    );

    const headerYDiff = await page.evaluate(
      async ([b1, b2]) => {
        const lib = window.pdfjsLib;
        const getPatientNameY = async (b64) => {
          const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
          const pdfDoc = await lib.getDocument({ data: raw }).promise;
          const pg = await pdfDoc.getPage(1);
          const tc = await pg.getTextContent();
          const item = tc.items.find((it) => it.str.includes("Patient Name"));
          return item ? item.transform[5] : -1;
        };
        const yPlain = await getPatientNameY(b1);
        const yLh = await getPatientNameY(b2);
        return { yPlain, yLh, diff: Math.abs(yPlain - yLh) };
      },
      [plainPdf.toString("base64"), lhPdf.toString("base64")]
    );
    assert.ok(headerYDiff.yPlain > 0 && headerYDiff.yLh > 0, "Patient Name must render in both PDFs");
    assert.ok(
      headerYDiff.diff < 1.5,
      `Header Y position must match between Without & With Letterhead PDFs (yPlain=${headerYDiff.yPlain}, yLh=${headerYDiff.yLh})`
    );
    assert.ok(
      headerYDiff.yLh < 765,
      `Header top margin 3.0cm must push header below 3cm from top edge (<=765pt, got y=${headerYDiff.yLh})`
    );
  } finally {
    await browser.close().catch(() => {});
    server.closeAllConnections?.();
    server.close();
  }
});

results.forEach((line) => console.log(line));
if (process.exitCode && process.exitCode !== 0) {
  process.exit(process.exitCode);
}

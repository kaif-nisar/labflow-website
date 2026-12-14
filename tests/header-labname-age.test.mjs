import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer";

import {
  cleanHeaderText,
  formatDisplayLabName,
  normalizeAgeText,
  resolveBookingLabName,
  enrichBookingsWithHeaderMeta,
} from "../src/utils/bookingHeaderMetadata.js";
import {
  normalizeFormat1HeaderMarkup,
  generateFormat1PagePdf,
} from "../src/utils/pdfFormat1Helpers.js";
import {
  generateFormat0PdfBuffer,
  extractFormat0HeaderData,
} from "../src/utils/pdfReportFormatHelpers.js";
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

await check("bookingHeaderMetadata resolves originating lab name & age across franchisee, sub-franchisee, admin, and legacy rows", async () => {
  assert.equal(normalizeAgeText(34), "34");
  assert.equal(normalizeAgeText(" 42 years "), "42 years");
  assert.equal(normalizeAgeText("undefined"), "");
  assert.equal(cleanHeaderText("-- No Lab Selected --"), "");
  assert.equal(formatDisplayLabName("shree sai pathology centre"), "Shree Sai Pathology Centre");
  assert.equal(formatDisplayLabName("OK Diagnostics Pvt Ltd"), "OK Diagnostics Pvt Ltd");

  // 1. Franchisee logged in and booked directly with empty manual labName
  const franResolved = resolveBookingLabName(
    { labName: "", savedLab: "", subFranchisee: "", franchisee: "" },
    {
      ownerUser: {
        _id: "u1",
        role: "franchisee",
        fullName: "apex clinical diagnostics & pathology lab",
        username: "apexlab",
      },
      tenant: { name: "Main Hub Lab" },
    }
  );
  assert.equal(franResolved, "Apex Clinical Diagnostics & Pathology Lab");

  // 2. Admin booked on behalf of subFranchisee
  const sfResolved = resolveBookingLabName(
    { labName: "", subFranchisee: "Metro Care Centre", createdbyuser: "admin" },
    { ownerUser: { role: "admin", fullName: "root admin" }, tenant: { name: "Main Hub Lab" } }
  );
  assert.equal(sfResolved, "Metro Care Centre");

  // 3. Direct Admin walk-in booking without manual labName falls back to tenant lab name
  const directResolved = resolveBookingLabName(
    { labName: "", createdbyuser: "admin" },
    { ownerUser: { role: "admin", fullName: "root admin" }, tenant: { name: "National Reference Labs" } }
  );
  assert.equal(directResolved, "National Reference Labs");

  // 4. Batch list enrichment hydrates missing labName + year without N+1 queries
  const enriched = await enrichBookingsWithHeaderMeta(
    [
      {
        _id: "b1",
        bookingId: "BK101",
        year: 29,
        labName: "",
        createdBy: "507f1f77bcf86cd799439011",
        tenantId: "507f1f77bcf86cd799439099",
      },
    ],
    {
      UserModel: {
        find: () => ({
          select: () => ({
            lean: async () => [
              {
                _id: "507f1f77bcf86cd799439011",
                role: "franchisee",
                fullName: "sunrise clinical lab & diagnostic centre",
                username: "sunrisefran",
              },
            ],
          }),
        }),
      },
      TenantModel: {
        findById: () => ({
          select: () => ({
            lean: async () => ({ _id: "507f1f77bcf86cd799439099", name: "Main Tenant" }),
          }),
        }),
      },
    }
  );
  assert.equal(enriched[0].year, "29");
  assert.equal(enriched[0].labName, "Sunrise Clinical Lab & Diagnostic Centre");
  assert.equal(enriched[0].resolvedLabName, "Sunrise Clinical Lab & Diagnostic Centre");
});

await check("normalizeFormat1HeaderMarkup removes forhide from Lab Name row even on legacy saved HTML", () => {
  const legacyHtml = `
    <div class="report-details-innerDiv2 rf1-header-card">
      <div class="format1left2">
        <div class="format1-infor-div fixedheightdiv"><div class="format1-tags">Patient Name:</div><div class="value">Rohan Kumar</div></div>
        <div class="format1-infor-div forhide fixedheightdiv"><div class="format1-tags">Lab Name:</div><div class="value">Long Booking Lab Name</div></div>
      </div>
    </div>`;
  const cleaned = normalizeFormat1HeaderMarkup(legacyHtml);
  assert.match(cleaned, /class="format1-infor-div fixedheightdiv rf1-lab-row"/);
  assert.doesNotMatch(cleaned, /forhide[^>]*>\s*<div class="format1-tags">Lab Name:/i);
});

await check("Headless Chromium verifies reportFormat1, labreport, & PDF generation preserve Age, Booking Lab Name (including 1layer & extra-long names)", async () => {
  const LONG_LAB_NAME =
    "Shree Balaji Super Specialty Diagnostics & Molecular Pathology Reference Centre Pvt. Ltd.";

  const mockReport = {
    _id: "rep-hdr-1",
    bookingId: "BK_HDR_01",
    reg_id: "BK_HDR_01",
    patientName: "Smt. Kavita Sharma",
    year: "", // Intentionally blank on report to verify booking fallback hydration!
    gender: "Female",
    doctorName: "Dr. A. K. Verma",
    labName: "", // Intentionally blank on report to verify creator fallback!
    registeredOn: "2026-12-10T09:15:00.000Z",
    reportedOn: "2026-12-10T13:30:00.000Z",
    uniquetestArray: ["CBC", "TSH"],
    CategoryAndTest: [
      {
        category: "HAEMATOLOGY",
        title: "COMPLETE BLOOD COUNT (CBC)",
        tests: [
          { testName: "Haemoglobin", value: "12.8", unit: "g/dL", reference: "12.0 - 15.5" },
        ],
      },
    ],
  };

  const mockBooking = {
    _id: "bk-hdr-1",
    bookingId: "BK_HDR_01",
    patientName: "Smt. Kavita Sharma",
    year: "34 years",
    gender: "Female",
    doctorName: "Dr. A. K. Verma",
    labName: "",
    createdBy: {
      _id: "u-fran-1",
      role: "franchisee",
      fullName: LONG_LAB_NAME,
      username: "balajiref",
    },
    resolvedLabName: LONG_LAB_NAME,
    tableData: [
      { typeOfSample: "EDTA", barcodeId: "BK_HDR_01", testName: "COMPLETE BLOOD COUNT (CBC)", ids: [] },
    ],
    acceptedbarcode: ["BK_HDR_01"],
  };

  let bookingFetchCount = 0;

  const server = http.createServer((req, res) => {
    const reqPath = (req.url || "/").split("?")[0];
    if (reqPath === "/pages/pages/reportFormat1.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(fs.readFileSync(path.join(repoRoot, "private/pages/pages/reportFormat1.html")));
      return;
    }
    if (reqPath === "/pages/pages/reportFormat1.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(fs.readFileSync(path.join(repoRoot, "private/pages/pages/reportFormat1.js")));
      return;
    }
    if (reqPath === "/pages/pages/labreport.html") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(fs.readFileSync(path.join(repoRoot, "private/pages/pages/labreport.html")));
      return;
    }
    if (reqPath === "/pages/pages/labreport.js" || reqPath === "/labreport.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end(fs.readFileSync(path.join(repoRoot, "private/pages/pages/labreport.js")));
      return;
    }
    if (reqPath === "/editor.js") {
      res.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8" });
      res.end("window.CKEDITOR = window.CKEDITOR || {};");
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
    if (reqPath.startsWith("/vendor/")) {
      const vp = path.join(repoRoot, "public", reqPath);
      if (fs.existsSync(vp) && fs.statSync(vp).isFile()) {
        res.writeHead(200, { "Content-Type": reqPath.endsWith(".css") ? "text/css" : "application/javascript; charset=utf-8" });
        res.end(fs.readFileSync(vp));
        return;
      }
      res.writeHead(200, { "Content-Type": reqPath.endsWith(".css") ? "text/css" : "application/javascript" });
      res.end("");
      return;
    }
    if (reqPath.startsWith("/api/v1/")) {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      if (reqPath.endsWith("/ReportData")) {
        res.end(JSON.stringify(mockReport));
        return;
      }
      if (reqPath.endsWith("/getbooking")) {
        bookingFetchCount += 1;
        res.end(JSON.stringify(mockBooking));
        return;
      }
      if (reqPath.endsWith("/getbarcodeTests")) {
        res.end(JSON.stringify([
          {
            barcodes: {
              createdAt: "2026-12-10T10:00:00.000Z",
              barcodes: [{ barcode: "BK_HDR_01", testandpannelArray: ["Haemoglobin"], testIds: [] }],
            },
            singleTests: [{ _id: "t1", Name: "Haemoglobin", Short_name: "Hb", normalRanges: [] }],
            panels: [],
            packages: [],
          },
        ]));
        return;
      }
      if (reqPath.endsWith("/getDoctorsSign")) {
        res.end(JSON.stringify({ showlab: false, showdoctorfirst: false, showdoctorsecond: false }));
        return;
      }
      if (reqPath.endsWith("/getting-pdf-data")) {
        res.end(JSON.stringify({ selectedFontSize: 12, RowSpacing: 6 }));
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

  try {
    const scratchDir = path.join("C:/Users/kaifx/.gemini/antigravity/brain/3c9ecdb6-7b90-46dd-832b-8c6aabe0c779/scratch");
    fs.mkdirSync(scratchDir, { recursive: true });

    // 1. Check reportFormat1.html + reportFormat1.js under 1layer tenant + long Lab Name + empty report.year
    const f1Page = await browser.newPage();
    await f1Page.setViewport({ width: 1280, height: 900 });
    await f1Page.evaluateOnNewDocument(() => {
      window.BASE_URL = window.location.origin;
      window.user = {
        _id: "admin1",
        role: "admin",
        pdfFormat: "reportFormat1",
        tenantId: { _id: "t1", name: "Tenant Lab", modelType: "1layer" },
      };
    });

    await f1Page.goto(`http://127.0.0.1:${port}/pages/pages/reportFormat1.html?value1=rep-hdr-1`, {
      waitUntil: "networkidle0",
    });
    await f1Page.waitForSelector(".report-details-innerDiv2", { timeout: 6000 });
    await f1Page.waitForFunction(() => {
      const loader = document.getElementById("pageBootLoader");
      return document.getElementById("container")?.style?.visibility === "visible" && (!loader || getComputedStyle(loader).display === "none");
    }, { timeout: 6000 }).catch(() => {});

    const f1HeaderCheck = await f1Page.evaluate(() => {
      const rows = Array.from(document.querySelectorAll(".format1left2 .format1-infor-div")).map((div) => {
        const tag = (div.querySelector(".format1-tags")?.textContent || "").trim();
        const valEl = div.querySelector(".value");
        const val = (valEl?.textContent || "").trim();
        const display = valEl ? getComputedStyle(valEl).display : "none";
        const overflow = valEl ? valEl.scrollWidth > valEl.clientWidth + 2 : false;
        return { tag, val, display, overflow };
      });
      const headerHtml = document.querySelector(".report-details")?.outerHTML || "";
      return { rows, headerHtml };
    });

    const ageRow = f1HeaderCheck.rows.find((r) => r.tag.startsWith("Age"));
    const labRow = f1HeaderCheck.rows.find((r) => r.tag.startsWith("Lab Name"));
    assert.ok(ageRow && ageRow.val.includes("34 years / Female"), `Expected Age / Sex "34 years / Female" in Format 1, got ${JSON.stringify(ageRow)}`);
    assert.ok(labRow && labRow.display !== "none", `Lab Name row must remain visible even in 1layer Format 1, got ${JSON.stringify(labRow)}`);
    assert.equal(labRow.val, LONG_LAB_NAME);
    assert.equal(labRow.overflow, false, "Long Lab Name in Format 1 must wrap without horizontal overflow");

    await f1Page.screenshot({ path: path.join(scratchDir, "rf1-long-labname-header.png"), fullPage: false });

    // Generate Format 1 PDF with layerone=true & long Lab Name and verify header renders Lab Name & doesn't overlap body
    const pdfPage = await browser.newPage();
    const rf1PdfBuf = await generateFormat1PagePdf({
      page: pdfPage,
      htmlContent: `<div class="container2"><div class="section"><div class="headings"><h3 class="category-heading">HAEMATOLOGY</h3></div><table class="test-table"><tbody><tr class="is-normal-row"><td class="wrong"></td><td class="test-name">Haemoglobin</td><td class="high-low"><span class="result-value">12.8</span></td><td>g/dL</td><td class="reference-cell">12.0 - 15.5</td></tr></tbody></table></div></div>`,
      header: f1HeaderCheck.headerHtml,
      footer: '<div class="signed-off-div"><div class="signed-off-div2"></div></div>',
      layerone: true,
      headermargin: "2.0",
      footermarginPx: 30,
      showInvest: true,
    });
    assert.equal(Buffer.from(rf1PdfBuf).subarray(0, 5).toString("utf8"), "%PDF-");

    await pdfPage.close().catch(() => {});

    // 2. Check labreport.html + labreport.js when localStorage.booking is stale/partial (no year, no labName, no url ?value1)
    const lrPage = await browser.newPage();
    await lrPage.setViewport({ width: 1280, height: 900 });
    await lrPage.evaluateOnNewDocument(() => {
      window.BASE_URL = window.location.origin;
      window.user = {
        _id: "admin1",
        role: "admin",
        pdfFormat: "reportFormat1",
        tenantId: { _id: "t1", name: "Tenant Lab", modelType: "1layer" },
      };
      // Stale partial booking missing `year` and `labName` (e.g. from legacy list cache)
      localStorage.setItem("booking", JSON.stringify({ bookingId: "BK_HDR_01", patientName: "Smt. Kavita Sharma", acceptedbarcode: ["BK_HDR_01"] }));
    });
    await lrPage.goto(`http://127.0.0.1:${port}/pages/pages/labreport.html`, { waitUntil: "networkidle0" });
    await lrPage.evaluate(() => {
      if (typeof window.loadfunction === "function") {
        window.loadfunction();
      }
    });
    await lrPage.waitForSelector(".lr-pt", { timeout: 8000 });

    const lrCheck = await lrPage.evaluate(() => {
      const ageVal = (document.querySelector(".lr-pt__agesex")?.textContent || "").trim();
      const labEl = document.querySelector(".lr-pt__lab");
      const labVal = (labEl?.textContent || "").trim();
      const labStyle = labEl ? getComputedStyle(labEl) : null;
      return {
        ageVal,
        labVal,
        whiteSpace: labStyle?.whiteSpace || "",
        textOverflow: labStyle?.textOverflow || "",
      };
    });
    assert.ok(bookingFetchCount >= 1, "labreport.js must fetch /getbooking when cached booking lacks year/labName");
    assert.ok(lrCheck.ageVal.includes("34 years"), `labreport header must display fetched age, got "${lrCheck.ageVal}"`);
    assert.equal(lrCheck.labVal, LONG_LAB_NAME);
    assert.equal(lrCheck.whiteSpace, "normal", "Long Lab Name in labreport header must wrap cleanly");
    await lrPage.close().catch(() => {});

    // 3. Check Format 0 PDF with layerone=true & long Lab Name
    const f0HeaderHtml = `
      <div class="rf0-header-card">
        <table>
          <tr><td>Patient Name:</td><td data-rf0-field="patientName">Smt. Kavita Sharma</td></tr>
          <tr><td>Age / Sex:</td><td data-rf0-field="ageSex">34 years / Female</td></tr>
          <tr><td>Referred By:</td><td data-rf0-field="referredBy">Dr. A. K. Verma</td></tr>
          <tr><td>Reg. no:</td><td data-rf0-field="regNo">BK_HDR_01</td></tr>
          <tr><td>Lab Name:</td><td data-rf0-field="labName">${LONG_LAB_NAME}</td></tr>
        </table>
        <div class="rf0-barcode-text" data-rf0-field="barcodeCode">BK_HDR_01</div>
      </div>`;
    const parsedHdr = extractFormat0HeaderData(f0HeaderHtml);
    assert.equal(parsedHdr.labName, LONG_LAB_NAME);
    assert.equal(parsedHdr.ageSex, "34 years / Female");

    const f0PdfBuf = await generateFormat0PdfBuffer(
      {
        header: f0HeaderHtml,
        htmlContent: `<section class="rf0-section" data-specimen-barcode="BK_HDR_01"><div class="rf0-panel-heading">CBC</div><table class="rf0-table"><thead><tr><th>Test Name</th><th>Value</th><th>Unit</th><th>Reference</th></tr></thead><tbody><tr><td>Haemoglobin</td><td>12.8</td><td>g/dL</td><td>12.0 - 15.5</td></tr></tbody></table><div class="rf0-section-divider"></div></section>`,
        layerone: true,
        headermargin: "2.0",
      },
      { launchPdfBrowser: () => puppeteer.launch(getPuppeteerLaunchOptions()) }
    );
    assert.equal(Buffer.from(f0PdfBuf).subarray(0, 5).toString("utf8"), "%PDF-");

    // Verify rendered PDF text in Format 1 and Format 0 includes LONG_LAB_NAME and Age / Sex
    await f1Page.addScriptTag({ path: path.join(repoRoot, "public/vendor/pdfjs/pdf.min.js") });
    const pdfTexts = await f1Page.evaluate(async ([b1, b0]) => {
      const lib = window.pdfjsLib;
      lib.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.min.js";
      const readAllText = async (b64) => {
        const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        const doc = await lib.getDocument({ data: raw }).promise;
        const pg = await doc.getPage(1);
        const tc = await pg.getTextContent();
        return tc.items.map((it) => it.str).join(" ").replace(/\s+/g, " ");
      };
      return {
        f1Text: await readAllText(b1),
        f0Text: await readAllText(b0),
      };
    }, [Buffer.from(rf1PdfBuf).toString("base64"), Buffer.from(f0PdfBuf).toString("base64")]);

    assert.ok(pdfTexts.f1Text.includes("34 years / Female"), `Format 1 PDF must include Age / Sex: ${pdfTexts.f1Text}`);
    assert.ok(pdfTexts.f1Text.includes("Molecular Pathology Reference Centre"), `Format 1 1layer PDF must include long Lab Name: ${pdfTexts.f1Text}`);
    assert.ok(pdfTexts.f0Text.includes("34 years / Female"), `Format Default PDF must include Age / Sex: ${pdfTexts.f0Text}`);
    assert.ok(pdfTexts.f0Text.includes("Molecular Pathology Reference Centre"), `Format Default 1layer PDF must include long Lab Name: ${pdfTexts.f0Text}`);

    fs.writeFileSync(path.join(scratchDir, "rf1-long-labname.pdf"), rf1PdfBuf);
    fs.writeFileSync(path.join(scratchDir, "rf0-long-labname.pdf"), f0PdfBuf);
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

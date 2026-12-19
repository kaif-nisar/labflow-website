/**
 * Drives the shared report PDF generator (pdfgeneratorcontroller2, behind
 * /get-pdf and /get-pdf-user) end to end with headless Chromium. No database:
 * every call passes skipCustomizationSave.
 *
 * Guards the 2026-12 outage where the generator read an out-of-scope
 * `mergedValues` after rendering, so every report answered 500.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PDFDocument, rgb } from "pdf-lib";

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "labflow-pdfgen-"));
process.env.LABFLOW_RUNTIME = "desktop";
process.env.LABFLOW_RUNTIME_ROOT = TEST_ROOT;
process.env.OFFLINE_MODE = "true";
process.env.DISABLE_CLOUDINARY = "true";

const { pdfgeneratorcontroller2 } = await import("../src/controllers/pdfgenerator.controller.js");

function makeRes() {
    const res = {
        statusCode: 200,
        headers: {},
        body: null,
        done: false,
        status(code) { this.statusCode = code; return this; },
        setHeader(name, value) { this.headers[String(name).toLowerCase()] = value; },
        set(name, value) { this.headers[String(name).toLowerCase()] = value; return this; },
        send(payload) { this.body = payload; this.done = true; return this; },
        json(payload) { this.body = payload; this.done = true; return this; },
        end(payload) { this.body = payload; this.done = true; return this; },
    };
    return res;
}

async function makeExtraPdf(pageCount) {
    const doc = await PDFDocument.create();
    for (let i = 0; i < pageCount; i++) {
        doc.addPage([595.28, 841.89]).drawText(`Extra ${i + 1}`, { x: 40, y: 780, size: 14, color: rgb(0, 0, 0) });
    }
    return Buffer.from(await doc.save());
}

const BODY_HTML = `
<table class="report-table"><tbody>
  <tr><td>Haemoglobin</td><td>13.4</td><td>g/dL</td><td>13 - 17</td></tr>
  <tr><td>Total WBC</td><td>7200</td><td>/cumm</td><td>4000 - 11000</td></tr>
</tbody></table>`;

const baseValues = (overrides = {}) => ({
    pdfformat: "reportFormat4",
    reportId: "test-report-1",
    htmlContent: BODY_HTML,
    cssContent: "",
    header: "<div>Patient: Test Patient</div>",
    footer: "<div>End of report</div>",
    backgroundImageUrl: "",
    headermargin: "2.8",
    footermargin: "1",
    marginRight: "0",
    marginLeft: "0",
    investigationmargin: 40,
    selectedFontSize: 12,
    selectedFontFamily: "Arial",
    RowSpacing: 7,
    showInvest: false,
    showlab: false,
    showdoctorfirst: false,
    showdoctorsecond: false,
    skipCustomizationSave: true,
    ...overrides,
});

async function generate(overrides) {
    const res = makeRes();
    await pdfgeneratorcontroller2({ ...baseValues(overrides), res });
    return res;
}

async function assertPdfResponse(res, label) {
    assert.equal(res.statusCode, 200, `${label}: expected 200, got ${res.statusCode} (${res.body})`);
    assert.equal(res.headers["content-type"], "application/pdf", `${label}: wrong content type`);
    assert.ok(res.body && res.body.length > 0, `${label}: empty body`);
    assert.equal(Number(res.headers["content-length"]), res.body.length, `${label}: Content-Length mismatch`);
    const doc = await PDFDocument.load(res.body);
    assert.ok(doc.getPageCount() >= 1, `${label}: PDF has no pages`);
    return doc.getPageCount();
}

let failures = 0;
let passed = 0;
async function test(name, fn) {
    try {
        await fn();
        passed += 1;
        console.log(`PASS  ${name}`);
    } catch (err) {
        failures += 1;
        console.log(`FAIL  ${name} -> ${err?.stack || err}`);
    }
}

let basePages = 0;

await test("report PDF renders and is sent (no post-process hook)", async () => {
    basePages = await assertPdfResponse(await generate(), "plain");
});

await test("post-process hook appends extra pages after the report", async () => {
    let hookInputPages = 0;
    const res = await generate({
        postProcessPdfBuffer: async (reportBuf) => {
            hookInputPages = (await PDFDocument.load(reportBuf)).getPageCount();
            const merged = await PDFDocument.create();
            for (const buf of [reportBuf, await makeExtraPdf(2)]) {
                const src = await PDFDocument.load(buf);
                (await merged.copyPages(src, src.getPageIndices())).forEach((p) => merged.addPage(p));
            }
            return Buffer.from(await merged.save());
        },
    });
    const pages = await assertPdfResponse(res, "hook");
    assert.equal(hookInputPages, basePages, "hook must receive the finished report");
    assert.equal(pages, basePages + 2);
});

await test("a failing post-process hook still sends the report on its own", async () => {
    const res = await generate({
        postProcessPdfBuffer: async () => {
            throw new Error("external attachment storage unreachable");
        },
    });
    assert.equal(await assertPdfResponse(res, "failing hook"), basePages);
});

await test("a post-process hook returning nothing keeps the report", async () => {
    const res = await generate({ postProcessPdfBuffer: async () => null });
    assert.equal(await assertPdfResponse(res, "empty hook"), basePages);
});

await test("an unreadable letterhead never blocks the report", async () => {
    const res = await generate({ backgroundImageUrl: "/uploads/does-not-exist/letterhead.png" });
    await assertPdfResponse(res, "missing letterhead");
});

await test("Format 1 (default lab format) report renders and is sent", async () => {
    const res = await generate({
        pdfformat: "reportFormat1",
        header: '<div class="rf1-header-card"><div class="format1left2">Patient: Test Patient</div><div class="format1-right2">Ref: Self</div></div>',
    });
    await assertPdfResponse(res, "format1");
});

fs.rmSync(TEST_ROOT, { recursive: true, force: true });

if (failures) {
    console.log(`\n${failures} PDF generator check(s) failed, ${passed} passed.`);
    process.exit(1);
}
console.log(`\nAll ${passed} PDF generator checks passed.`);
process.exit(0);

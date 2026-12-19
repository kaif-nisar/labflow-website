import assert from "node:assert/strict";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PDFDocument, PDFDict, PDFName, rgb } from "pdf-lib";
import { createCanvas } from "canvas";

// Use an isolated local runtime root so local storage tests never touch repo uploads/
const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "labflow-ext-pdf-"));
process.env.LABFLOW_RUNTIME = "desktop";
process.env.LABFLOW_RUNTIME_ROOT = TEST_ROOT;
process.env.OFFLINE_MODE = "true";
process.env.DISABLE_CLOUDINARY = "true";

const {
    HARD_LIMITS,
    SIXTY_DAYS_MS,
    computeExpiresAt,
    clampExpiresAt,
    computeDaysLeft,
    getExternalReportLimits,
} = await import("../src/config/externalReports.config.js");

const {
    detectAllowedMagicMimeType,
    validateAndNormalizeExternalUpload,
    parseValidatedLetterheadSettings,
    sanitizeDisplayText,
    sanitizeFilenameSegment,
    ExternalReportValidationError,
} = await import("../src/utils/externalReports/validation.js");

const {
    deriveSafeAreaFromSettings,
} = await import("../src/utils/externalReports/safeArea.js");

const {
    transformExternalPdfBuffer,
    mergePdfBuffers,
    buildCombinedReportFilename,
} = await import("../src/utils/externalReports/pdfComposer.js");

const { ExternalReportAttachment } = await import("../src/models/externalReportAttachment.model.js");
const { createZip } = await import("../src/utils/zipStore.js");
const localStorage = await import("../src/utils/localStorage.js");

async function makePdf(pageCount = 1, labelPrefix = "Page") {
    const doc = await PDFDocument.create();
    for (let i = 0; i < pageCount; i++) {
        const p = doc.addPage([595.28, 841.89]);
        p.drawText(`${labelPrefix} ${i + 1}`, { x: 40, y: 780, size: 14, color: rgb(0, 0, 0) });
    }
    return Buffer.from(await doc.save());
}

function makePngBuffer() {
    const canvas = createCanvas(120, 60);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#1d4ed8";
    ctx.fillRect(0, 0, 120, 60);
    return canvas.toBuffer("image/png");
}

function makeJpgBuffer() {
    const canvas = createCanvas(80, 100);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#047857";
    ctx.fillRect(0, 0, 80, 100);
    return canvas.toBuffer("image/jpeg");
}

let passed = 0;
async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
}

try {
    await test("magic-byte detection rejects fake extensions and accepts PDF/PNG/JPG", async () => {
        const pdfBuf = await makePdf(1);
        const pngBuf = makePngBuffer();
        const jpgBuf = makeJpgBuffer();

        assert.equal(detectAllowedMagicMimeType(pdfBuf), "application/pdf");
        assert.equal(detectAllowedMagicMimeType(pngBuf), "image/png");
        assert.equal(detectAllowedMagicMimeType(jpgBuf), "image/jpeg");

        // Reject spoofed payloads even if caller pretends extension is .pdf
        assert.equal(detectAllowedMagicMimeType(Buffer.from("<svg><script>alert(1)</script></svg>")), null);
        assert.equal(detectAllowedMagicMimeType(Buffer.from("MZ\x90\x00PE executable")), null);
        assert.equal(detectAllowedMagicMimeType(Buffer.from("GIF89a...")), null);
        assert.equal(detectAllowedMagicMimeType(Buffer.from("PK\x03\x04zip archive")), null);

        await assert.rejects(
            () => validateAndNormalizeExternalUpload(Buffer.from("<html>not a pdf</html>")),
            (err) => err instanceof ExternalReportValidationError && err.code === "UNSUPPORTED_FILE_TYPE"
        );
    });

    await test("JPG and PNG convert into single portrait A4 PDFs keeping aspect ratio", async () => {
        for (const [mime, buf] of [
            ["image/png", makePngBuffer()],
            ["image/jpeg", makeJpgBuffer()],
        ]) {
            const res = await validateAndNormalizeExternalUpload(buf);
            assert.equal(res.mimeTypeOriginal, mime);
            assert.equal(res.pageCount, 1);
            assert.match(res.sha256, /^[0-9a-f]{64}$/);
            const parsed = await PDFDocument.load(res.pdfBuffer);
            assert.equal(parsed.getPageCount(), 1);
            const size = parsed.getPage(0).getSize();
            assert.ok(Math.abs(size.width - 595.28) < 0.5);
            assert.ok(Math.abs(size.height - 841.89) < 0.5);
        }
    });

    await test("rejects corrupt PDF, password/encrypted PDF marker, and oversized/over-page files", async () => {
        // Corrupt PDF
        await assert.rejects(
            () => validateAndNormalizeExternalUpload(Buffer.from("%PDF-1.7\n%broken xref garbage")),
            (err) => err instanceof ExternalReportValidationError && err.code === "CORRUPT_PDF"
        );

        // Encrypted PDF marker
        const rawPdf = (await makePdf(1)).toString("latin1");
        const encryptedFake = Buffer.from(
            rawPdf.replace("/Root ", "/Encrypt << /Filter /Standard >> /Root "),
            "latin1"
        );
        await assert.rejects(
            () => validateAndNormalizeExternalUpload(encryptedFake),
            (err) =>
                err instanceof ExternalReportValidationError &&
                (err.code === "ENCRYPTED_PDF" || err.code === "CORRUPT_PDF")
        );

        // Max file size downward-only check
        const smallPdf = await makePdf(1);
        await assert.rejects(
            () => validateAndNormalizeExternalUpload(smallPdf, { maxFileBytes: 200 }),
            (err) => err instanceof ExternalReportValidationError && err.statusCode === 413 && err.code === "FILE_TOO_LARGE"
        );

        // Max pages limit check
        const multiPdf = await makePdf(5);
        await assert.rejects(
            () => validateAndNormalizeExternalUpload(multiPdf, { maxPagesPerFile: 3 }),
            (err) => err instanceof ExternalReportValidationError && err.code === "TOO_MANY_PAGES"
        );
    });

    await test("env limits override DOWNWARD only and never extend beyond ceilings", async () => {
        const origBytes = process.env.EXTERNAL_REPORT_MAX_FILE_BYTES;
        const origPages = process.env.EXTERNAL_REPORT_MAX_PAGES;
        const origRetMs = process.env.EXTERNAL_REPORT_RETENTION_MS;
        try {
            process.env.EXTERNAL_REPORT_MAX_FILE_BYTES = String(HARD_LIMITS.MAX_FILE_BYTES * 5);
            process.env.EXTERNAL_REPORT_MAX_PAGES = "999";
            process.env.EXTERNAL_REPORT_RETENTION_MS = String(SIXTY_DAYS_MS * 10);
            let lim = getExternalReportLimits();
            assert.equal(lim.maxFileBytes, HARD_LIMITS.MAX_FILE_BYTES);
            assert.equal(lim.maxPagesPerFile, HARD_LIMITS.MAX_PAGES_PER_FILE);
            assert.equal(lim.retentionMs, SIXTY_DAYS_MS);

            // Downward overrides ARE respected
            process.env.EXTERNAL_REPORT_MAX_FILE_BYTES = String(2 * 1024 * 1024);
            process.env.EXTERNAL_REPORT_MAX_PAGES = "12";
            process.env.EXTERNAL_REPORT_RETENTION_MS = String(5 * 24 * 60 * 60 * 1000);
            lim = getExternalReportLimits();
            assert.equal(lim.maxFileBytes, 2 * 1024 * 1024);
            assert.equal(lim.maxPagesPerFile, 12);
            assert.equal(lim.retentionMs, 5 * 24 * 60 * 60 * 1000);
        } finally {
            if (origBytes === undefined) delete process.env.EXTERNAL_REPORT_MAX_FILE_BYTES;
            else process.env.EXTERNAL_REPORT_MAX_FILE_BYTES = origBytes;
            if (origPages === undefined) delete process.env.EXTERNAL_REPORT_MAX_PAGES;
            else process.env.EXTERNAL_REPORT_MAX_PAGES = origPages;
            if (origRetMs === undefined) delete process.env.EXTERNAL_REPORT_RETENTION_MS;
            else process.env.EXTERNAL_REPORT_RETENTION_MS = origRetMs;
        }
    });

    await test("expiresAt schema enforces 60-day cap & immutability", async () => {
        const uploadedAt = new Date("2026-01-01T00:00:00.000Z");
        const autoExp = computeExpiresAt(uploadedAt);
        assert.equal(autoExp.getTime(), uploadedAt.getTime() + SIXTY_DAYS_MS);
        assert.equal(computeDaysLeft(autoExp, uploadedAt), 60);

        const clamped = clampExpiresAt(uploadedAt, new Date("2030-01-01T00:00:00.000Z"));
        assert.equal(clamped.getTime(), uploadedAt.getTime() + SIXTY_DAYS_MS);

        const doc = new ExternalReportAttachment({
            tenantId: "507f1f77bcf86cd799439011",
            bookingObjectId: "507f1f77bcf86cd799439012",
            bookingId: "BK100",
            originalFileName: "ext.pdf",
            displayLabel: "CBC",
            storage: { provider: "local", publicId: "external-reports/t/b/f.pdf", bytes: 100 },
            mimeTypeOriginal: "application/pdf",
            pageCount: 1,
            sha256: "a".repeat(64),
            uploadedAt,
            expiresAt: new Date("2035-01-01T00:00:00.000Z"),
        });
        await doc.validate();
        assert.equal(doc.expiresAt.getTime(), uploadedAt.getTime() + SIXTY_DAYS_MS);
    });

    await test("safe-area derivation + crop + fitMode + letterhead callback composition", async () => {
        const safeDefault = deriveSafeAreaFromSettings(null, null);
        assert.deepEqual(safeDefault, { topMm: 34, bottomMm: 28, leftMm: 8, rightMm: 8 });

        const safeCustom = deriveSafeAreaFromSettings({
            headermargin: "4.0",
            footermargin: "2.5",
            marginLeft: "1.2",
            marginRight: "1.5",
        });
        assert.equal(safeCustom.topMm, 46);
        assert.equal(safeCustom.bottomMm, 41);
        assert.equal(safeCustom.leftMm, 12);
        assert.equal(safeCustom.rightMm, 15);

        const twoPageExt = await makePdf(2, "Ext");
        let bgCalls = 0;
        let sawMultiplyFlag = false;
        const mockApplyBg = async (buf, url, opts) => {
            bgCalls += 1;
            assert.equal(url, "/uploads/logos/lh.png");
            sawMultiplyFlag = Boolean(opts?.multiplyForeground);
            return buf;
        };

        // Preview page 1 only with crop + safe area + letterhead ON
        const previewBuf = await transformExternalPdfBuffer(twoPageExt, {
            cropTopMm: 25,
            cropBottomMm: 20,
            fitMode: "fit-inside-safe-area",
            safeAreaMm: safeCustom,
            firstPageOnly: true,
            applyLetterhead: true,
            backgroundTemplateUrl: "/uploads/logos/lh.png",
            applyBackgroundFn: mockApplyBg,
        });
        assert.equal(bgCalls, 1);
        assert.equal(sawMultiplyFlag, true);
        const previewDoc = await PDFDocument.load(previewBuf);
        assert.equal(previewDoc.getPageCount(), 1);

        // Full document with letterhead OFF does NOT call letterhead engine
        const noLhBuf = await transformExternalPdfBuffer(twoPageExt, {
            cropTopMm: 10,
            cropBottomMm: 10,
            fitMode: "overlay",
            firstPageOnly: false,
            applyLetterhead: false,
            backgroundTemplateUrl: "/uploads/logos/lh.png",
            applyBackgroundFn: mockApplyBg,
        });
        assert.equal(bgCalls, 1);
        const noLhDoc = await PDFDocument.load(noLhBuf);
        assert.equal(noLhDoc.getPageCount(), 2);

        // Real addBackgroundToPdf compositing on JPG and white-bg PDF using PNG & PDF letterheads
        const assertHasMultiplyExtGState = (loadedDoc) => {
            const page = loadedDoc.getPage(0);
            const resources = page.node.Resources();
            const extGs = resources?.lookup(PDFName.of("ExtGState"), PDFDict);
            assert.ok(extGs, "Expected ExtGState resource on composited page");
            const mulState = extGs.lookup(PDFName.of("LF_MUL"), PDFDict);
            assert.ok(mulState, "Expected LF_MUL graphics state on composited page");
            assert.equal(mulState.get(PDFName.of("BM")), PDFName.of("Multiply"));
        };

        const lhPng = makePngBuffer();
        const lhDataUrl = `data:image/png;base64,${lhPng.toString("base64")}`;
        const extJpgNormalized = await validateAndNormalizeExternalUpload(makeJpgBuffer());
        const jpgWithLh = await transformExternalPdfBuffer(extJpgNormalized.pdfBuffer, {
            fitMode: "fit-inside-safe-area",
            applyLetterhead: true,
            backgroundTemplateUrl: lhDataUrl,
        });
        const jpgWithLhDoc = await PDFDocument.load(jpgWithLh);
        assert.equal(jpgWithLhDoc.getPageCount(), 1);
        assertHasMultiplyExtGState(jpgWithLhDoc);

        const lhPdf = await makePdf(1, "Letterhead");
        const lhPdfDataUrl = `data:application/pdf;base64,${lhPdf.toString("base64")}`;
        const pdfWithPdfLh = await transformExternalPdfBuffer(twoPageExt, {
            fitMode: "overlay",
            applyLetterhead: true,
            backgroundTemplateUrl: lhPdfDataUrl,
        });
        const pdfWithPdfLhDoc = await PDFDocument.load(pdfWithPdfLh);
        assert.equal(pdfWithPdfLhDoc.getPageCount(), 2);
        assertHasMultiplyExtGState(pdfWithPdfLhDoc);
    });

    await test("crop/fitMode validation bounds & display text XSS stripping", () => {
        const valid = parseValidatedLetterheadSettings({
            applyLetterhead: "true",
            cropTopMm: 22.5,
            cropBottomMm: 0,
            fitMode: "fit-inside-safe-area",
        });
        assert.deepEqual(valid, {
            applyLetterhead: true,
            cropTopMm: 22.5,
            cropBottomMm: 0,
            fitMode: "fit-inside-safe-area",
        });

        assert.throws(() => parseValidatedLetterheadSettings({ cropTopMm: 75 }), /between 0 and 60/);
        assert.throws(() => parseValidatedLetterheadSettings({ cropBottomMm: -5 }), /between 0 and 60/);
        assert.throws(() => parseValidatedLetterheadSettings({ fitMode: "stretch" }), /fitMode/);

        const cleaned = sanitizeDisplayText("Apollo &amp; Care &lt;script&gt;alert(1)&lt;/script&gt; Lab");
        assert.equal(cleaned, "Apollo & Care alert(1) Lab");
    });

    await test("mergePdfBuffers page counts, zip creation, and sanitized filenames", async () => {
        const p2 = await makePdf(2, "Ours");
        const p3 = await makePdf(3, "Ext");
        const merged = await mergePdfBuffers([p2, p3]);
        const mergedDoc = await PDFDocument.load(merged);
        assert.equal(mergedDoc.getPageCount(), 5);

        const zip = createZip([
            { name: "01_Ours.pdf", data: p2 },
            { name: "02_Ext.pdf", data: p3 },
        ]);
        assert.equal(zip.subarray(0, 2).toString("latin1"), "PK");

        const fn = buildCombinedReportFilename({
            patientName: "Riya / Sharma",
            bookingId: "BK/../99",
            content: "combined",
            letterheadMode: "with",
            ext: "pdf",
        });
        assert.ok(!fn.includes("/") && !fn.includes(".."));
        assert.equal(fn, "Riya_Sharma_BK_99_Combined_WithLH.pdf");
        assert.equal(sanitizeFilenameSegment("../../etc/passwd", "Safe"), "etc_passwd");
    });

    await test("localStorage external report store/read/list/delete round-trip on disk", async () => {
        const pdfBuf = await makePdf(1, "LocalDisk");
        const tmpFile = path.join(TEST_ROOT, "upload.tmp");
        await fsPromises.writeFile(tmpFile, pdfBuf);

        const stored = await localStorage.storeExternalReportFile(tmpFile, {
            tenantId: "tenantA",
            bookingId: "BK_LOCAL_1",
            fileName: "report.pdf",
            expiresAt: new Date(Date.now() + SIXTY_DAYS_MS),
            bytes: pdfBuf.length,
        });
        assert.equal(stored.provider, "local");
        assert.match(stored.publicId, /^external-reports\/tenantA\/BK_LOCAL_1\/.+\.pdf$/);
        assert.equal(fs.existsSync(tmpFile), false);

        const readBack = await localStorage.readExternalReportBuffer(stored);
        assert.equal(Buffer.compare(readBack, pdfBuf), 0);

        const listed = await localStorage.listExternalReportStorageEntries({ includeLocal: true });
        assert.ok(listed.some((e) => e.publicId === stored.publicId));

        const delRes = await localStorage.deleteLocalFile(stored.publicId, {
            resourceType: "raw",
            deliveryType: "local",
        });
        assert.equal(delRes.result, "ok");

        await assert.rejects(
            () => localStorage.readExternalReportBuffer(stored),
            (err) => err.code === "ENOENT"
        );
    });

    await test("blank (content-less) pages survive crop, fit-inside-safe-area and overlay+letterhead", async () => {
        const doc = await PDFDocument.create();
        doc.addPage([595.28, 841.89]).drawText("Result page", { x: 40, y: 780, size: 14 });
        doc.addPage([595.28, 841.89]); // blank separator page with no content stream
        doc.addPage([595.28, 841.89]).drawText("Notes page", { x: 40, y: 780, size: 14 });
        const withBlank = Buffer.from(await doc.save());

        for (const opts of [
            { fitMode: "fit-inside-safe-area" },
            { fitMode: "overlay", cropTopMm: 12, cropBottomMm: 8 },
            { fitMode: "overlay", applyLetterhead: true, backgroundTemplateUrl: `data:image/png;base64,${makePngBuffer().toString("base64")}` },
        ]) {
            const out = await transformExternalPdfBuffer(withBlank, opts);
            const outDoc = await PDFDocument.load(out);
            assert.equal(outDoc.getPageCount(), 3, `blank page lost or crashed for ${JSON.stringify(opts).slice(0, 60)}`);
        }
    });

    await test("addBackgroundToPdf hands back the original PDF (never null) on an unexpected failure", async () => {
        const { addBackgroundToPdf } = await import("../src/utils/pdfBackground.js");
        const input = await makePdf(2, "Report");
        const lhDataUrl = `data:image/png;base64,${makePngBuffer().toString("base64")}`;
        const explodingOptions = {
            get multiplyForeground() {
                throw new Error("simulated compositing failure");
            },
        };
        const out = await addBackgroundToPdf(input, lhDataUrl, explodingOptions);
        assert.ok(out, "must not return null");
        assert.equal((await PDFDocument.load(out)).getPageCount(), 2);
        assert.equal(await addBackgroundToPdf(null, lhDataUrl), null, "no input is still null");
    });

    await test("external attachments render in isolation: missing/corrupt files are skipped, letterhead lookup failure is not fatal", async () => {
        const { renderExternalAttachmentsSafely, appendExternalAttachmentsToPdf } = await import(
            "../src/utils/externalReports/service.js"
        );
        const goodPdf = await makePdf(2, "Good");
        const files = { good: goodPdf, corrupt: Buffer.from("%PDF-1.7 definitely not a real pdf body") };
        const readBufferFn = async (storage) => {
            if (files[storage.publicId]) return files[storage.publicId];
            const err = new Error("gone from disk");
            err.code = "ENOENT";
            throw err;
        };
        const att = (id, publicId, letterhead = {}) => ({
            _id: id,
            bookingId: "BK-T1",
            storage: { provider: "local", publicId },
            letterhead: { applyLetterhead: true, fitMode: "overlay", cropTopMm: 0, cropBottomMm: 0, ...letterhead },
        });
        const attachments = [
            att("a-good", "good"),
            att("a-missing", "missing"),
            att("a-corrupt", "corrupt", { cropTopMm: 10 }),
        ];

        let lookups = 0;
        const { rendered, skipped } = await renderExternalAttachmentsSafely({
            attachments,
            tenantId: null,
            overrideApplyLetterhead: true,
            resolveLetterheadUrlFn: async () => {
                lookups += 1;
                throw new Error("template collection unreachable");
            },
            readBufferFn,
        });
        assert.equal(lookups, 1, "letterhead resolved once per bundle");
        assert.deepEqual(rendered.map((r) => r.attachment._id), ["a-good"]);
        assert.equal((await PDFDocument.load(rendered[0].buffer)).getPageCount(), 2);
        assert.deepEqual(skipped.map((s) => s.attachment._id), ["a-missing", "a-corrupt"]);
        assert.equal(skipped[0].code, "ENOENT");

        const report = await makePdf(1, "Our report");
        const appended = await appendExternalAttachmentsToPdf({
            basePdfBuffer: report,
            attachments,
            tenantId: null,
            overrideApplyLetterhead: false,
            readBufferFn,
        });
        assert.equal((await PDFDocument.load(appended)).getPageCount(), 3, "report + the one readable attachment");

        const onlyBroken = await appendExternalAttachmentsToPdf({
            basePdfBuffer: report,
            attachments: [att("a-missing", "missing")],
            tenantId: null,
            readBufferFn,
        });
        assert.equal(onlyBroken, report, "report alone when nothing renders");
    });

    console.log(`\nAll ${passed} unit/PDF external report tests passed.`);
} finally {
    fs.rmSync(TEST_ROOT, { recursive: true, force: true });
}

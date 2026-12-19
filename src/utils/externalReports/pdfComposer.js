import { PDFDocument } from "pdf-lib";
import { DEFAULT_SAFE_AREA_MM, HARD_LIMITS } from "../../config/externalReports.config.js";
import { addBackgroundToPdf } from "../pdfBackground.js";
import { sanitizeFilenameSegment } from "./validation.js";

export const PT_PER_MM = 72 / 25.4;
export const A4_WIDTH_PT = 595.28;
export const A4_HEIGHT_PT = 841.89;

export const mmToPt = (mm) => {
    const n = Number(mm);
    return Number.isFinite(n) ? n * PT_PER_MM : 0;
};

function clampCropMm(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(HARD_LIMITS.CROP_MM_MAX, n);
}

// pdf-lib refuses to embed a page that has no content stream (a truly blank
// page, common as a separator in lab PDFs).
function pageHasContents(page) {
    try {
        return Boolean(page?.node?.Contents?.());
    } catch {
        return false;
    }
}

/**
 * Transform an external PDF buffer by cropping top/bottom headers & footers,
 * fitting either as a full overlay or fitted safely inside our letterhead margins,
 * optionally applying our letterhead template via addBackgroundToPdf().
 */
export async function transformExternalPdfBuffer(inputPdfBuffer, options = {}) {
    if (!inputPdfBuffer) {
        throw new Error("Input PDF buffer is required");
    }

    const cropTopMm = clampCropMm(options.cropTopMm);
    const cropBottomMm = clampCropMm(options.cropBottomMm);
    const fitMode = options.fitMode === "fit-inside-safe-area" ? "fit-inside-safe-area" : "overlay";
    const safeAreaMm = options.safeAreaMm || DEFAULT_SAFE_AREA_MM;
    const firstPageOnly = Boolean(options.firstPageOnly);
    const applyLetterhead = Boolean(options.applyLetterhead);
    const backgroundTemplateUrl = options.backgroundTemplateUrl || "";
    const applyBackgroundFn = typeof options.applyBackgroundFn === "function"
        ? options.applyBackgroundFn
        : addBackgroundToPdf;

    // Fast path: full PDF, no crops, overlay mode, no letterhead -> pass original through untouched
    const hasCrops = cropTopMm > 0 || cropBottomMm > 0;
    if (!hasCrops && fitMode === "overlay" && !applyLetterhead && !firstPageOnly) {
        return Buffer.isBuffer(inputPdfBuffer) ? inputPdfBuffer : Buffer.from(inputPdfBuffer);
    }

    const srcDoc = await PDFDocument.load(inputPdfBuffer, { ignoreEncryption: true });
    const totalPages = srcDoc.getPageCount();
    if (totalPages === 0) {
        throw new Error("Source PDF has 0 pages");
    }

    const pageIndices = firstPageOnly ? [0] : Array.from({ length: totalPages }, (_, i) => i);
    const targetDoc = await PDFDocument.create();

    const safeLeftPt = mmToPt(safeAreaMm.leftMm ?? DEFAULT_SAFE_AREA_MM.leftMm);
    const safeRightPt = mmToPt(safeAreaMm.rightMm ?? DEFAULT_SAFE_AREA_MM.rightMm);
    const safeTopPt = mmToPt(safeAreaMm.topMm ?? DEFAULT_SAFE_AREA_MM.topMm);
    const safeBottomPt = mmToPt(safeAreaMm.bottomMm ?? DEFAULT_SAFE_AREA_MM.bottomMm);

    for (const pageIndex of pageIndices) {
        const srcPage = srcDoc.getPage(pageIndex);
        const box = srcPage.getCropBox() || srcPage.getMediaBox();
        const bx = box.x || 0;
        const by = box.y || 0;
        const bw = Math.max(10, box.width || A4_WIDTH_PT);
        const bh = Math.max(10, box.height || A4_HEIGHT_PT);

        let cropTopPt = mmToPt(cropTopMm);
        let cropBottomPt = mmToPt(cropBottomMm);

        // Guard short pages so remaining height never goes below 24pt
        const minRemainPt = Math.min(24, bh * 0.25);
        if (cropTopPt + cropBottomPt > bh - minRemainPt) {
            const availForCrop = Math.max(0, bh - minRemainPt);
            const ratio = availForCrop / (cropTopPt + cropBottomPt);
            cropTopPt *= ratio;
            cropBottomPt *= ratio;
        }

        const visLeft = bx;
        const visBottom = by + cropBottomPt;
        const visRight = bx + bw;
        const visTop = by + bh - cropTopPt;
        const visW = Math.max(10, visRight - visLeft);
        const visH = Math.max(10, visTop - visBottom);

        if (!pageHasContents(srcPage)) {
            // Nothing to draw: keep the blank page at the size it would get.
            const usesA4Canvas = fitMode === "fit-inside-safe-area" || applyLetterhead;
            targetDoc.addPage(
                usesA4Canvas ? [A4_WIDTH_PT, A4_HEIGHT_PT] : hasCrops ? [visW, visH] : [bw, bh]
            );
            continue;
        }

        const embeddedPage = await targetDoc.embedPage(srcPage, {
            left: visLeft,
            bottom: visBottom,
            right: visRight,
            top: visTop,
        });

        if (fitMode === "fit-inside-safe-area") {
            const targetW = A4_WIDTH_PT;
            const targetH = A4_HEIGHT_PT;
            const newPage = targetDoc.addPage([targetW, targetH]);
            const availW = Math.max(40, targetW - safeLeftPt - safeRightPt);
            const availH = Math.max(40, targetH - safeTopPt - safeBottomPt);
            const scale = Math.min(availW / visW, availH / visH);
            const drawW = visW * scale;
            const drawH = visH * scale;
            const drawX = safeLeftPt + (availW - drawW) / 2;
            // Align near top of safe area so header sits cleanly above content
            const drawY = targetH - safeTopPt - drawH;
            newPage.drawPage(embeddedPage, {
                x: drawX,
                y: drawY,
                width: drawW,
                height: drawH,
            });
        } else if (applyLetterhead) {
            // Overlay on standard A4 canvas so letterhead artwork keeps proper aspect ratio
            const targetW = A4_WIDTH_PT;
            const targetH = A4_HEIGHT_PT;
            const newPage = targetDoc.addPage([targetW, targetH]);
            const scale = Math.min(targetW / visW, targetH / visH, 1);
            const drawW = visW * scale;
            const drawH = visH * scale;
            const drawX = (targetW - drawW) / 2;
            // Preserve vertical offset where bottom crop sat if original roughly matched A4 height
            const naturalBottomY = cropBottomPt;
            const maxY = targetH - drawH;
            const drawY = naturalBottomY <= maxY ? naturalBottomY : maxY / 2;
            newPage.drawPage(embeddedPage, {
                x: drawX,
                y: drawY,
                width: drawW,
                height: drawH,
            });
        } else if (hasCrops) {
            const newPage = targetDoc.addPage([visW, visH]);
            newPage.drawPage(embeddedPage, {
                x: 0,
                y: 0,
                width: visW,
                height: visH,
            });
        } else {
            const newPage = targetDoc.addPage([bw, bh]);
            newPage.drawPage(embeddedPage, {
                x: 0,
                y: 0,
                width: bw,
                height: bh,
            });
        }
    }

    const preparedBytes = Buffer.from(await targetDoc.save());

    if (applyLetterhead && backgroundTemplateUrl) {
        const stamped = await applyBackgroundFn(preparedBytes, backgroundTemplateUrl, {
            multiplyForeground: true,
        });
        if (stamped) {
            return Buffer.isBuffer(stamped) ? stamped : Buffer.from(stamped);
        }
    }

    return preparedBytes;
}

/**
 * Merge multiple valid PDF buffers in order without re-encoding page content.
 */
export async function mergePdfBuffers(pdfBuffers = []) {
    const valid = pdfBuffers.filter((buf) => buf && buf.length > 0);
    if (valid.length === 0) {
        throw new Error("No PDF buffers supplied to merge");
    }
    if (valid.length === 1) {
        return Buffer.isBuffer(valid[0]) ? valid[0] : Buffer.from(valid[0]);
    }

    const mergedDoc = await PDFDocument.create();
    for (const buf of valid) {
        const doc = await PDFDocument.load(buf, { ignoreEncryption: true });
        const copied = await mergedDoc.copyPages(doc, doc.getPageIndices());
        for (const page of copied) {
            mergedDoc.addPage(page);
        }
    }
    return Buffer.from(await mergedDoc.save());
}

export function buildCombinedReportFilename({
    patientName = "Patient",
    bookingId = "Booking",
    content = "combined",
    letterheadMode = "with",
    ext = "pdf",
}) {
    const safePatient = sanitizeFilenameSegment(patientName, "Patient", 40);
    const safeBooking = sanitizeFilenameSegment(bookingId, "Booking", 32);

    const contentTag =
        content === "ours"
            ? "LabReport"
            : content === "external"
            ? "ExternalReports"
            : "Combined";

    const lhTag =
        letterheadMode === "with"
            ? "WithLH"
            : letterheadMode === "without"
            ? "NoLH"
            : "CustomLH";

    const cleanExt = ext === "zip" ? "zip" : "pdf";
    return `${safePatient}_${safeBooking}_${contentTag}_${lhTag}.${cleanExt}`;
}

import crypto from "crypto";
import { PDFDocument } from "pdf-lib";
import { HARD_LIMITS, getExternalReportLimits } from "../../config/externalReports.config.js";

const A4_WIDTH_PT = 595.28;
const A4_HEIGHT_PT = 841.89;
const IMAGE_PADDING_PT = 18;

export class ExternalReportValidationError extends Error {
    constructor(message, { statusCode = 400, code = "EXTERNAL_REPORT_INVALID" } = {}) {
        super(message);
        this.name = "ExternalReportValidationError";
        this.statusCode = statusCode;
        this.code = code;
    }
}

/**
 * Detect supported file type strictly by magic bytes (never extension or client MIME).
 * Returns "application/pdf", "image/jpeg", "image/png", or null.
 */
export function detectAllowedMagicMimeType(buffer) {
    if (!Buffer.isBuffer(buffer) && !(buffer instanceof Uint8Array)) {
        return null;
    }
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
    if (buf.length < 4) return null;

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
        buf.length >= 8 &&
        buf[0] === 0x89 &&
        buf[1] === 0x50 &&
        buf[2] === 0x4e &&
        buf[3] === 0x47 &&
        buf[4] === 0x0d &&
        buf[5] === 0x0a &&
        buf[6] === 0x1a &&
        buf[7] === 0x0a
    ) {
        return "image/png";
    }

    // JPEG: FF D8 FF
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
        return "image/jpeg";
    }

    // PDF: %PDF- (within first 32 bytes allowing UTF-8 BOM / whitespace / NUL padding)
    const headText = buf
        .subarray(0, Math.min(buf.length, 32))
        .toString("latin1")
        .replace(/^[\s\0\xef\xbb\xbf]+/, "");
    if (headText.startsWith("%PDF-")) {
        return "application/pdf";
    }

    return null;
}

export function computeBufferSha256(buffer) {
    return crypto.createHash("sha256").update(buffer).digest("hex");
}

/**
 * Convert an image (JPG/PNG) into a single portrait A4 page PDF preserving aspect ratio.
 */
async function convertImageBufferToA4Pdf(imageBuffer, mimeType) {
    const pdfDoc = await PDFDocument.create();
    let embeddedImage;
    try {
        embeddedImage =
            mimeType === "image/png"
                ? await pdfDoc.embedPng(imageBuffer)
                : await pdfDoc.embedJpg(imageBuffer);
    } catch {
        throw new ExternalReportValidationError(
            "The uploaded image appears corrupt or unreadable. Please re-export as PNG, JPG, or PDF.",
            { statusCode: 400, code: "CORRUPT_IMAGE" }
        );
    }

    const { width: imgW, height: imgH } = embeddedImage.size();
    if (!imgW || !imgH) {
        throw new ExternalReportValidationError("Uploaded image has invalid dimensions.", {
            statusCode: 400,
            code: "INVALID_IMAGE_DIMENSIONS",
        });
    }

    const page = pdfDoc.addPage([A4_WIDTH_PT, A4_HEIGHT_PT]);
    const availW = A4_WIDTH_PT - IMAGE_PADDING_PT * 2;
    const availH = A4_HEIGHT_PT - IMAGE_PADDING_PT * 2;
    const scale = Math.min(availW / imgW, availH / imgH);
    const drawW = imgW * scale;
    const drawH = imgH * scale;
    const x = (A4_WIDTH_PT - drawW) / 2;
    const y = A4_HEIGHT_PT - IMAGE_PADDING_PT - drawH;

    page.drawImage(embeddedImage, { x, y, width: drawW, height: drawH });
    const bytes = await pdfDoc.save();
    return Buffer.from(bytes);
}

/**
 * Validate uploaded bytes by magic signature and normalize PDF or JPG/PNG to a valid PDF buffer.
 */
export async function validateAndNormalizeExternalUpload(rawBuffer, options = {}) {
    const limits = getExternalReportLimits();
    const maxFileBytes = options.maxFileBytes || limits.maxFileBytes;
    const maxPages = options.maxPagesPerFile || limits.maxPagesPerFile;

    if (!rawBuffer || rawBuffer.length === 0) {
        throw new ExternalReportValidationError("Uploaded file is empty.", {
            statusCode: 400,
            code: "EMPTY_FILE",
        });
    }

    if (rawBuffer.length > maxFileBytes) {
        const maxMb = (maxFileBytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "");
        throw new ExternalReportValidationError(
            `File exceeds the ${maxMb} MB maximum allowed size per attachment.`,
            { statusCode: 413, code: "FILE_TOO_LARGE" }
        );
    }

    const detectedMime = detectAllowedMagicMimeType(rawBuffer);
    if (!detectedMime) {
        throw new ExternalReportValidationError(
            "Unsupported file format. Only valid PDF, JPG, and PNG files are allowed.",
            { statusCode: 400, code: "UNSUPPORTED_FILE_TYPE" }
        );
    }

    const sha256 = computeBufferSha256(rawBuffer);

    if (detectedMime === "image/jpeg" || detectedMime === "image/png") {
        const pdfBuffer = await convertImageBufferToA4Pdf(rawBuffer, detectedMime);
        return {
            mimeTypeOriginal: detectedMime,
            pdfBuffer,
            pageCount: 1,
            sha256,
            storedBytes: pdfBuffer.length,
        };
    }

    // PDF validation via pdf-lib (including catalog/page-tree integrity)
    let pageCount = 0;
    try {
        const loadedDoc = await PDFDocument.load(rawBuffer, { ignoreEncryption: false });
        if (loadedDoc.isEncrypted) {
            throw new ExternalReportValidationError(
                "Password-protected or encrypted PDFs are not supported. Please remove the password and upload again.",
                { statusCode: 400, code: "ENCRYPTED_PDF" }
            );
        }
        pageCount = loadedDoc.getPageCount();
        if (pageCount > 0) {
            loadedDoc.getPage(0).getSize();
        }
    } catch (err) {
        if (err instanceof ExternalReportValidationError) {
            throw err;
        }
        const msg = String(err?.message || "");
        if (/encrypt|password/i.test(msg)) {
            throw new ExternalReportValidationError(
                "Password-protected or encrypted PDFs are not supported. Please remove the password and upload again.",
                { statusCode: 400, code: "ENCRYPTED_PDF" }
            );
        }
        throw new ExternalReportValidationError(
            "The PDF file is corrupt or cannot be parsed.",
            { statusCode: 400, code: "CORRUPT_PDF" }
        );
    }

    if (pageCount < 1) {
        throw new ExternalReportValidationError("The uploaded PDF contains no pages.", {
            statusCode: 400,
            code: "EMPTY_PDF",
        });
    }

    if (pageCount > maxPages) {
        throw new ExternalReportValidationError(
            `PDF has ${pageCount} pages, which exceeds the maximum of ${maxPages} pages per file.`,
            { statusCode: 400, code: "TOO_MANY_PAGES" }
        );
    }

    return {
        mimeTypeOriginal: "application/pdf",
        pdfBuffer: Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer),
        pageCount,
        sha256,
        storedBytes: rawBuffer.length,
    };
}

export function sanitizeFilenameSegment(value, fallback = "Report", maxLen = 64) {
    const cleaned = String(value || "")
        .normalize("NFKD")
        .replace(/[^\w-]+/g, "_")
        .replace(/_+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, maxLen);
    return cleaned || fallback;
}

function decodeXssCleanEntities(str) {
    return String(str ?? "")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&#x27;/g, "'")
        .replace(/&#x2F;/g, "/")
        .replace(/&amp;/g, "&");
}

export function sanitizeDisplayText(value, maxLen = 200) {
    const decoded = decodeXssCleanEntities(value);
    return decoded
        .replace(/<[^>]*>/g, " ")
        .replace(/[\u0000-\u001F\u007F]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, maxLen);
}

export function parseValidatedLetterheadSettings(input = {}) {
    const errors = [];
    const output = {};

    if (input.applyLetterhead !== undefined) {
        if (typeof input.applyLetterhead === "boolean") {
            output.applyLetterhead = input.applyLetterhead;
        } else if (input.applyLetterhead === "true" || input.applyLetterhead === "1" || input.applyLetterhead === 1) {
            output.applyLetterhead = true;
        } else if (input.applyLetterhead === "false" || input.applyLetterhead === "0" || input.applyLetterhead === 0) {
            output.applyLetterhead = false;
        } else {
            errors.push("applyLetterhead must be a boolean");
        }
    }

    for (const field of ["cropTopMm", "cropBottomMm"]) {
        if (input[field] !== undefined) {
            const num = Number(input[field]);
            if (!Number.isFinite(num) || num < HARD_LIMITS.CROP_MM_MIN || num > HARD_LIMITS.CROP_MM_MAX) {
                errors.push(`${field} must be between ${HARD_LIMITS.CROP_MM_MIN} and ${HARD_LIMITS.CROP_MM_MAX} mm`);
            } else {
                output[field] = Math.round(num * 10) / 10;
            }
        }
    }

    if (input.fitMode !== undefined) {
        if (input.fitMode === "overlay" || input.fitMode === "fit-inside-safe-area") {
            output.fitMode = input.fitMode;
        } else {
            errors.push("fitMode must be 'overlay' or 'fit-inside-safe-area'");
        }
    }

    if (errors.length > 0) {
        throw new ExternalReportValidationError(errors.join("; "), {
            statusCode: 400,
            code: "INVALID_LETTERHEAD_SETTINGS",
        });
    }

    return output;
}

/* ==========================================================================
   Report sign-off rules for PDFs
   --------------------------------------------------------------------------
   1. The QR code on a report ("scan to download") appears only on a report
      the lab has signed off. The report page saves a copy of its header /
      footer HTML, and that copy can carry an older sign-off state (it used to
      be captured a moment before the page switched state). So every PDF route
      re-applies the QR from reports.signOff, the one source of truth, instead
      of trusting the saved markup. Reports saved with the wrong state are
      corrected on their next download without being signed off again.

   2. A franchise (collection centre) may download a report only after the
      lab has signed it off. The lab itself is not gated.

   A 1-layer lab has no sign-off step (its report page signs every report
   automatically), so its reports always count as signed off.
   ========================================================================== */
import mongoose from "mongoose";
import * as cheerio from "cheerio";
import qr from "qrcode";
import { reports } from "../models/reportData.model.js";
import { Tenant } from "../models/tenant.model.js";

export const REPORT_NOT_SIGNED_OFF = "REPORT_NOT_SIGNED_OFF";

const REPORT_FIELDS = "_id bookingId tenantId signOff patientName";

const idString = (value) => (value && value._id ? String(value._id) : value ? String(value) : "");

/** The report a PDF request names: by report _id first, then by booking ID. */
export async function loadReportForSignOff(reportKey, tenantId = null) {
    const key = String(reportKey || "").trim();
    if (!key) return null;
    const scope = tenantId ? { tenantId: idString(tenantId) } : {};
    let doc = null;
    if (mongoose.isValidObjectId(key)) {
        doc = await reports.findOne({ _id: key, ...scope }).select(REPORT_FIELDS).lean();
    }
    if (!doc) {
        doc = await reports.findOne({ bookingId: key, ...scope }).select(REPORT_FIELDS).lean();
    }
    return doc;
}

/** True when the report counts as signed off for its lab. */
export function isEffectivelySignedOff(reportDoc, modelType = "") {
    if (String(modelType || "") === "1layer") return true;
    return reportDoc?.signOff === true;
}

/** The lab's layer model, from the user's populated tenant or the database. */
export async function resolveTenantModelType({ user = null, tenantId = null } = {}) {
    const fromUser = user?.tenantId?.modelType;
    if (fromUser) return String(fromUser);
    const id = idString(tenantId || user?.tenantId);
    if (!mongoose.isValidObjectId(id)) return "";
    const tenant = await Tenant.findById(id).select("modelType").lean();
    return String(tenant?.modelType || "");
}

/** Same link the report page encodes: the public patient download page. */
export function buildReportQrLink({ origin, reportId, tenantId }) {
    const base = String(origin || "").replace(/\/+$/, "");
    return `${base}/pages/pages/download_reports.html?value=${encodeURIComponent(idString(reportId))}&id=${encodeURIComponent(idString(tenantId))}`;
}

/** Origin of the request, as the browser saw it (trust proxy is set in app.js). */
export function requestOrigin(req) {
    const host = typeof req?.get === "function" ? req.get("host") : "";
    if (!host) return "";
    return `${req.protocol || "https"}://${host}`;
}

const hasImageData = (src) => /^data:image\//i.test(String(src || "").trim());

/** Removes every `display:` declaration from an inline style, optionally adding one. */
function setInlineDisplay($el, display = null) {
    const kept = String($el.attr("style") || "")
        .split(";")
        .map((part) => part.trim())
        .filter((part) => part && !/^display\s*:/i.test(part));
    if (display) kept.push(`display: ${display}`);
    if (kept.length) $el.attr("style", `${kept.join("; ")};`);
    else $el.removeAttr("style");
}

/**
 * Shows or hides the QR block of a saved report header / footer / body.
 *
 * Signed off  -> the `.qr-div` block is visible; its `#qrimg` gets a real QR
 *                image (made on the server when the saved one is missing).
 * Not signed  -> the `.qr-div` block is hidden.
 *
 * Markup without a `.qr-div` (formats 4 and 5 keep their own QR) is returned
 * unchanged, byte for byte.
 */
export async function applySignOffToReportMarkup(markup, { signedOff, getQrDataUrl } = {}) {
    const raw = typeof markup === "string" ? markup : "";
    if (!raw || !/qr-div/i.test(raw)) return raw;

    const $ = cheerio.load(raw, { decodeEntities: false }, false);
    const blocks = $(".qr-div");
    if (!blocks.length) return raw;

    for (const element of blocks.toArray()) {
        const $block = $(element);
        if (!signedOff) {
            $block.addClass("sign");
            setInlineDisplay($block, "none !important");
            continue;
        }

        $block.removeClass("sign");
        setInlineDisplay($block);
        for (const img of $block.find("#qrimg, img.qrimg").toArray()) {
            const $img = $(img);
            if (!hasImageData($img.attr("src")) && typeof getQrDataUrl === "function") {
                const dataUrl = await getQrDataUrl();
                if (dataUrl) $img.attr("src", dataUrl);
            }
            if (hasImageData($img.attr("src"))) setInlineDisplay($img, "block");
        }
    }

    return $.html();
}

/**
 * Applies the report's sign-off state to every saved part of a PDF request.
 * `values` must carry header / footer / htmlContent; it is updated in place.
 */
export async function applySignOffToPdfValues(values, { reportDoc, modelType = "", origin = "" } = {}) {
    if (!values || !reportDoc) return values;
    const signedOff = isEffectivelySignedOff(reportDoc, modelType);

    let qrPromise = null;
    const getQrDataUrl = () => {
        if (!origin || !reportDoc?._id || !reportDoc?.tenantId) return Promise.resolve("");
        if (!qrPromise) {
            const link = buildReportQrLink({ origin, reportId: reportDoc._id, tenantId: reportDoc.tenantId });
            qrPromise = qr.toDataURL(link, { margin: 2 }).catch((error) => {
                console.warn("Report QR could not be generated:", error?.message || error);
                return "";
            });
        }
        return qrPromise;
    };

    for (const part of ["header", "footer", "htmlContent"]) {
        if (typeof values[part] === "string" && values[part]) {
            values[part] = await applySignOffToReportMarkup(values[part], { signedOff, getQrDataUrl });
        }
    }
    return values;
}

/** JSON body for a franchise asking for a report the lab has not signed off. */
export function buildNotSignedOffPayload(reportDocs = []) {
    const bookingIds = reportDocs.map((doc) => String(doc?.bookingId || "").trim()).filter(Boolean);
    const many = bookingIds.length > 1;
    const list = bookingIds.join(", ");
    return {
        success: false,
        code: REPORT_NOT_SIGNED_OFF,
        bookingIds,
        message: many
            ? `These reports are not signed off by the lab yet: ${list}. They can be downloaded after sign off.`
            : `Report${list ? ` ${list}` : ""} is not signed off by the lab yet. It can be downloaded after sign off.`,
    };
}

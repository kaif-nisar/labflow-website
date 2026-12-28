/* ==========================================================================
   Smart Report: patient-friendly PDF made from a saved pathology report.
   The same gates as /user/get-pdf apply, on the server: franchise network,
   sign-off (franchise side) and the negative booking wallet hold.
   ========================================================================== */
import { newBooking } from "../models/NewBooking.model.js";
import { reports } from "../models/reportData.model.js";
import { customization } from "../models/printsetting.model.js";
import { defaultpdfsetting } from "../models/defaultpdfsettings.model.js";
import { SmartReportNote } from "../models/smartReportNote.model.js";
import { idOf, resolvePrincipal } from "../utils/franchiseHierarchy.js";
import { addBackgroundToPdf } from "../utils/pdfBackground.js";
import { getReportAccessDenial } from "../utils/reportAccess.js";
import { buildNotSignedOffPayload, isEffectivelySignedOff, resolveTenantModelType } from "../utils/reportSignOff.js";
import { buildWalletHoldPayload, findReportWalletHolds } from "../utils/reportWalletHold.js";
import { SMART_REPORT_DRAFTS } from "../utils/smartReport/drafts.js";
import {
    MAX_HISTORY_REPORTS,
    SMART_REPORT_CSS,
    buildSmartReportData,
    normalizeTestKey,
    renderSmartReportBody,
    renderSmartReportFooter,
    renderSmartReportHeader,
} from "../utils/smartReport/report.js";
import { launchPdfBrowser, resolveFormatAwarePreferences, resolveUsableBackgroundImageUrl } from "./pdfgenerator.controller.js";

const ELIGIBLE_STATUSES = new Set(["completed", "partially completed", "partial completed", "partial", "partially ready"]);
const BOOKING_FIELDS = "_id bookingId patientName patientPhone gender year date createdAt status createdBy tenantId";
const CM_TO_PX = 37.7952755906;
const MAX_CANDIDATES = 30;

const isEligible = (booking) => ELIGIBLE_STATUSES.has(String(booking?.status || "").trim().toLowerCase());
const fail = (res, status, message) => res.status(status).json({ success: false, message });
// xss-clean stores "<" as "&lt;" in every request body: keep the text as it was typed.
const textField = (value, max) =>
    String(value ?? "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim().slice(0, max);

const handler = (fn) => async (req, res) => {
    try {
        await fn(req, res);
    } catch (error) {
        console.error("[smart-report]", req.method, req.path, error?.message || error);
        if (!res.headersSent) fail(res, 500, "Something went wrong. Please try again.");
    }
};

/* --------------------------------------------------------- patient matching */

const normalizeName = (name) => String(name || "").replace(/\s+/g, " ").trim().toLowerCase();

// Last 10 digits, or "" when the number is missing or a filler such as 0000000000.
const normalizePhone = (phone) => {
    const digits = String(phone || "").replace(/\D/g, "").slice(-10);
    return digits.length === 10 && !/^(\d)\1+$/.test(digits) ? digits : "";
};

const bookingTime = (booking) => new Date(booking?.date || booking?.createdAt || 0).getTime();
/** The booking and its report when this user may have the PDF now; else answers and returns null. */
const loadReport = async (req, res, bookingId) => {
    const principal = resolvePrincipal(req.user);
    const tenantId = idOf(principal.tenantId);
    const key = String(bookingId || "").trim();
    if (!tenantId || !key) return fail(res, 400, "Booking ID is required.") && null;

    const denial = await getReportAccessDenial(req.user, key);
    if (denial) return fail(res, 403, denial) && null;

    const booking = await newBooking.findOne({ bookingId: key, tenantId }).select(BOOKING_FIELDS).lean();
    if (!booking) return fail(res, 404, "Booking not found.") && null;
    if (!isEligible(booking)) {
        return fail(res, 409, "Smart Report is available only for Completed and Partially Completed bookings.") && null;
    }
    const report = await reports.findOne({ bookingId: key, tenantId }).lean();
    if (!report) {
        return fail(res, 404, "This booking has no pathology report. X-Ray / USG reports are not part of the Smart Report.") && null;
    }

    // The lab prints any report; a franchise gets it only after sign off.
    const modelType = principal.isLabSide ? "" : await resolveTenantModelType({ user: req.user, tenantId });
    const mayUse = (doc) => principal.isLabSide || isEffectivelySignedOff(doc, modelType);
    if (!mayUse(report)) return res.status(403).json(buildNotSignedOffPayload([report])) && null;

    // Fails closed: when the check itself fails, the handler answers 500 and nothing is sent.
    const holds = await findReportWalletHolds([key], { tenantId });
    if (holds.length) {
        res.set("Cache-Control", "private, no-store");
        return res.status(402).json(buildWalletHoldPayload(holds)) && null;
    }
    return { booking, report, tenantId, mayUse };
};

// Earlier bookings that MAY be the same patient: same lab, same booking account, same name and
// gender. Most bookings carry no phone number, so a name match alone proves nothing; the
// operator confirms each one, and only a matching phone is pre-selected in the dialog.
const findHistoryCandidates = async (booking, tenantId) => {
    const name = normalizeName(booking.patientName);
    if (!name) return [];
    const pattern = name.split(" ").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
    const found = await newBooking
        .find({ tenantId, _id: { $ne: booking._id }, patientName: { $regex: `^\\s*${pattern}\\s*$`, $options: "i" } })
        .select(BOOKING_FIELDS).sort({ createdAt: -1 }).limit(200).maxTimeMS(15000).lean();

    const phone = normalizePhone(booking.patientPhone);
    return found
        .filter((item) => isEligible(item)
            && idOf(item.createdBy) === idOf(booking.createdBy)
            && normalizeName(item.gender) === normalizeName(booking.gender)
            && bookingTime(item) < bookingTime(booking))
        .sort((a, b) => bookingTime(b) - bookingTime(a))
        .slice(0, MAX_CANDIDATES)
        .map((item) => ({
            bookingId: item.bookingId,
            date: item.date || item.createdAt,
            age: item.year || "",
            gender: item.gender || "",
            phoneMatch: Boolean(phone) && normalizePhone(item.patientPhone) === phone,
        }));
};

export const getSmartReportOptions = handler(async (req, res) => {
    const loaded = await loadReport(req, res, req.query.bookingId);
    if (!loaded) return;
    const { booking, tenantId } = loaded;
    res.status(200).json({
        success: true,
        data: {
            bookingId: booking.bookingId,
            patientName: booking.patientName || "",
            age: booking.year || "",
            gender: booking.gender || "",
            maxHistory: MAX_HISTORY_REPORTS,
            history: await findHistoryCandidates(booking, tenantId),
        },
    });
});

export const downloadSmartReport = handler(async (req, res) => {
    const loaded = await loadReport(req, res, req.body?.bookingId);
    if (!loaded) return undefined;
    const { booking, report, tenantId, mayUse } = loaded;

    const requested = [...new Set((Array.isArray(req.body?.historyBookingIds) ? req.body.historyBookingIds : []).map(String))];
    if (requested.length > MAX_HISTORY_REPORTS) return fail(res, 400, `Select up to ${MAX_HISTORY_REPORTS} earlier reports.`);
    if (requested.length) {
        const allowed = new Set((await findHistoryCandidates(booking, tenantId)).map((item) => item.bookingId));
        if (!requested.every((id) => allowed.has(id))) return fail(res, 400, "A selected earlier report does not match this patient.");
    }

    const [history, notes, defaultSettings, customizationDoc] = await Promise.all([
        requested.length ? reports.find({ bookingId: { $in: requested }, tenantId }).lean() : [],
        SmartReportNote.find({ tenantId, isApproved: true }).lean(),
        defaultpdfsetting.findOne({ tenantId }).lean(),
        customization.findOne({ reportId: String(report._id) }).lean(),
    ]);
    const data = buildSmartReportData({ report, history: history.filter(mayUse), notes });
    if (!data.results.length) return fail(res, 422, "This report has no test results that a Smart Report can show.");

    const withLetterhead = req.body?.withLetterhead === true;
    const letterheadUrl = withLetterhead ? await resolveUsableBackgroundImageUrl(tenantId, customizationDoc?.backgroundImageUrl) : "";
    if (withLetterhead && !letterheadUrl) {
        return fail(res, 422, "No letterhead is saved for this lab. Choose the option without letterhead.");
    }

    // Same margins as the lab report, so the letterhead (printed or pre-printed) stays clear.
    const layout = resolveFormatAwarePreferences({
        pdfformat: req.user.role === "admin"
            ? req.user.pdfFormat
            : (req.user.createdBy?.pdfFormat || req.user.tenantId?.adminDetails?.userId?.pdfFormat || req.user.pdfFormat),
        gettingcustomization: customizationDoc,
        defaultpdfsetting: defaultSettings,
    });
    const px = (cm) => Math.round((Number(cm) || 0) * CM_TO_PX);
    const topPx = px(layout.headermargin);
    const bottomPx = px(layout.footermargin);
    const leftPx = 28 + px(layout.marginLeft);
    const rightPx = 28 + px(layout.marginRight);

    const browser = await launchPdfBrowser();
    let rendered;
    try {
        const page = await browser.newPage();
        const header = renderSmartReportHeader(data, { topPx, leftPx, rightPx });
        await page.setContent(`<body style="margin:0;width:794px"><div id="h">${header}</div></body>`, { waitUntil: "domcontentloaded" });
        const headerHeight = await page.evaluate(() => Math.ceil(document.getElementById("h").getBoundingClientRect().height));

        await page.setContent(
            `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${SMART_REPORT_CSS}</style></head><body>${renderSmartReportBody(data)}</body></html>`,
            { waitUntil: "domcontentloaded" }
        );
        rendered = await page.pdf({
            format: "A4",
            printBackground: true,
            // The letterhead is drawn under the page, so the page itself must stay transparent.
            omitBackground: true,
            displayHeaderFooter: true,
            headerTemplate: header,
            footerTemplate: renderSmartReportFooter({ bottomPx, leftPx, rightPx }),
            // 20px: padding Chromium adds around header and footer templates.
            margin: { top: `${headerHeight + 32}px`, bottom: `${bottomPx + 44}px`, left: `${leftPx}px`, right: `${rightPx}px` },
        });
    } finally {
        await browser.close().catch(() => {});
    }

    const pdf = withLetterhead ? await addBackgroundToPdf(rendered, letterheadUrl) : rendered;
    // addBackgroundToPdf hands the plain PDF back when the letterhead cannot be used.
    if (withLetterhead && pdf === rendered) {
        return fail(res, 422, "The saved letterhead could not be used. Choose the option without letterhead.");
    }
    const fileName = `Smart_Report_${booking.bookingId.replace(/[^\w-]+/g, "_")}.pdf`;
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(200).send(Buffer.from(pdf));
});

/* ------------------------------------------------------------------- notes */

const toClientNote = (note, saved) => ({
    slug: note.slug,
    title: note.title,
    testNames: note.testNames || [],
    about: note.about || "",
    low: note.low || "",
    high: note.high || "",
    isApproved: Boolean(note.isApproved),
    approvedByName: note.approvedByName || "",
    approvedAt: note.approvedAt || null,
    isSaved: saved,
});

/** Tenant id when the lab itself is asking; else answers 403 and returns "". */
const labTenant = (req, res) => {
    const principal = resolvePrincipal(req.user);
    if (principal.isLabSide && principal.tenantId) return idOf(principal.tenantId);
    fail(res, 403, "Only the lab can manage Smart Report notes.");
    return "";
};

export const listSmartReportNotes = handler(async (req, res) => {
    const tenantId = labTenant(req, res);
    if (!tenantId) return undefined;
    const saved = await SmartReportNote.find({ tenantId }).sort({ title: 1 }).lean();
    const slugs = new Set(saved.map((note) => note.slug));
    const drafts = SMART_REPORT_DRAFTS.filter((note) => !slugs.has(note.slug));
    return res.status(200).json({
        success: true,
        data: [...saved.map((note) => toClientNote(note, true)), ...drafts.map((note) => toClientNote(note, false))],
    });
});

export const saveSmartReportNote = handler(async (req, res) => {
    const tenantId = labTenant(req, res);
    if (!tenantId) return undefined;
    const body = req.body || {};
    const title = textField(body.title, 120);
    const about = textField(body.about, 400);
    const low = textField(body.low, 400);
    const high = textField(body.high, 400);
    const doctorName = textField(body.doctorName, 100);
    const approve = body.approve === true;

    const testNames = [...new Map(
        [title, ...(Array.isArray(body.testNames) ? body.testNames : [])]
            .map((name) => textField(name, 150)).filter((name) => normalizeTestKey(name))
            .map((name) => [normalizeTestKey(name), name])
    ).values()].slice(0, 30);
    const testKeys = testNames.map(normalizeTestKey);

    if (!title || !testKeys.length) return fail(res, 400, "Test name is required.");
    if (!about && !low && !high) return fail(res, 400, "Write at least one explanation.");
    if (approve && !doctorName) return fail(res, 400, "Enter the name of the doctor who approved this text.");

    const slug = textField(body.slug, 150) || `custom-${normalizeTestKey(title).replace(/ /g, "-")}`;
    const clash = await SmartReportNote.findOne({ tenantId, slug: { $ne: slug }, testKeys: { $in: testKeys } }).select("title").lean();
    if (clash) return fail(res, 409, `One of these test names is already used in "${clash.title}".`);

    // Any change without approval goes back to draft: approved wording is never altered silently.
    const note = await SmartReportNote.findOneAndUpdate(
        { tenantId, slug },
        {
            $set: {
                title, testNames, testKeys, about, low, high,
                isApproved: approve,
                approvedByName: approve ? doctorName : "",
                approvedBy: approve ? req.user._id : null,
                approvedAt: approve ? new Date() : null,
                updatedBy: req.user._id,
            },
        },
        { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    return res.status(200).json({ success: true, data: toClientNote(note, true) });
});

export const deleteSmartReportNote = handler(async (req, res) => {
    const tenantId = labTenant(req, res);
    if (!tenantId) return undefined;
    const slug = textField(req.body?.slug, 150);
    const { deletedCount } = await SmartReportNote.deleteOne({ tenantId, slug });
    return deletedCount ? res.status(200).json({ success: true }) : fail(res, 404, "Note not found.");
});

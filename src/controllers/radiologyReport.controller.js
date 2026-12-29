/* ==========================================================================
   Radiology reports: worklist, draft -> final -> amended, images, PDF,
   e-mail, PC&PNDT Form F and register, and the patient's public link.

   Workflow
     Pending   a booked study without a report row
     Draft     saved, not signed (version 0), or an amendment in progress
               (version >= 1; patients keep getting the last signed version)
     Final     signed (version 1)
     Amended   signed again after an amendment (version >= 2)
   Every signing stores a frozen copy in radiologyreportversions, so an
   amendment never overwrites what was signed before. Saves carry the
   revision they edited (optimistic lock): a stale save is refused, never
   merged silently.

   A new report opens with the normal findings of its study filled in (lab
   setting "prefillNormal"); the doctor changes what is abnormal. The
   impression is never filled in by itself, a ___ blank blocks signing, and
   signing needs an authorised user, a chosen radiologist and an explicit
   confirmation.
   ========================================================================== */
import crypto from "crypto";
import fs from "fs/promises";
import { newBooking } from "../models/NewBooking.model.js";
import {
    Radiologist,
    RadiologyPhrase,
    RadiologyReport,
    RadiologyReportVersion,
    RadiologyTemplate,
    RADIOLOGY_MODALITIES,
} from "../models/radiology.model.js";
import { computeMeasurements, computeObstetric, findFetalSexTerms, scoreTirads } from "../../public/js/radiologyCalc.mjs";
import { PHONE_FIELD_CANDIDATES, resolvePatientPhone } from "../../public/js/patientPhone.mjs";
import { getReportAccessDenial } from "../utils/reportAccess.js";
import { buildWalletHoldPayload, findReportWalletHolds, getPublicWalletHoldPayload } from "../utils/reportWalletHold.js";
import { buildPaymentDuePayload, checkReportAccess, resolveDueContact } from "../utils/reportPaymentGate.js";
import { deleteLocalFile, storeLocalFile } from "../utils/localStorage.js";
import { sendReportPdfEmail } from "./sendingReport.controller.js";
import { cleanText, escapeHtml, htmlToText, withoutSalutation } from "../utils/radiology/sanitize.js";
import { bool, formFMissing, normalizeFormF, normalizeObstetric, normalizeSections, numOrNull } from "../utils/radiology/normalize.js";
import { FORM_F_INDICATIONS, FORM_F_PROCEDURES, renderFormFPdf, renderRegisterPdf, renderReportPdf, registerRowsToCsv } from "../utils/radiology/pdf.js";
import { bookingsWithRadiologyFilter, isRadiologyOnlyBooking, loadRadiologyIndex, studiesForBooking } from "../utils/radiology/studies.js";
import { GENERIC_TEMPLATE_BY_MODALITY, ensureStarterTemplates, healRadiologyTemplates, isLegacyLink, matchStarterStudy } from "../utils/radiology/provision.js";
import { getStarterStudy } from "../utils/radiology/catalog.js";
import { actorName, canSignReports, fail, handler, isLabSide, loadRadiologySettings, tenantOf, toObjectId } from "../utils/radiology/access.js";

const CANCELLED = ["cancelled", "canceled", "Cancelled", "Canceled"];
const TZ = "Asia/Kolkata";
const MAX_IMAGES = 24;
const IMAGE_TYPES = new Map([["image/jpeg", ".jpg"], ["image/png", ".png"], ["image/webp", ".webp"]]);
// every phone field name old bookings used (patientPhone, mobile, contactNo ...)
const BOOKING_FIELDS = ["bookingId patientName year gender doctorName clinicalHistory createdAt date status tenantId createdBy tableData selectedItems reportedOn", ...PHONE_FIELD_CANDIDATES].join(" ");

/** Fields of a report that make up its content (what a version snapshot freezes). */
const CONTENT_FIELDS = [
    "bookingId", "testId", "studyName", "modality", "views", "laterality", "templateId", "templateName",
    "patient", "referringDoctor", "sections", "obstetric", "images", "imageLayout", "layout", "imagesOnNewPage",
    "showImagesInPrint", "radiologistId", "radiologist", "pcpndt", "status", "version", "finalizedAt",
    "finalizedBy", "finalizedByName", "amendReason", "createdAt",
];

const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: TZ });
const nowLocalInput = () => {
    const d = new Date(new Date().toLocaleString("en-US", { timeZone: TZ }));
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const patientSex = (gender) => {
    const g = String(gender || "").trim().toLowerCase();
    if (["m", "male", "boy", "man"].includes(g)) return "M";
    if (["f", "female", "girl", "woman"].includes(g)) return "F";
    return "";
};
const isPregnancyReport = (r) => Boolean(r?.pcpndt?.formFRequired || (r?.sections || []).some((s) => s.kind === "obstetric"));
const isSigned = (r) => r && (r.status === "final" || r.status === "amended");
const displayStatus = (r) => {
    if (!r) return "pending";
    if (r.status === "draft" && r.version > 0) return "amending";
    return r.status;
};
const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj[k] !== undefined).map((k) => [k, obj[k]]));

/* ------------------------------------------------------------- loaders */

async function loadBooking(tenantId, bookingId, { required = true } = {}) {
    const code = cleanText(bookingId, 60);
    const booking = code ? await newBooking.findOne({ tenantId, bookingId: code }).select(BOOKING_FIELDS).lean() : null;
    if (!booking && required) throw fail(404, "Booking not found.");
    return booking;
}

async function loadReport(tenantId, id, { withToken = false } = {}) {
    const _id = toObjectId(id);
    if (!_id) throw fail(404, "Report not found.");
    const q = RadiologyReport.findOne({ _id, tenantId });
    if (withToken) q.select("+shareToken");
    const report = await q.lean();
    if (!report) throw fail(404, "Report not found.");
    return report;
}

async function assertCanRead(req, bookingId) {
    const denial = await getReportAccessDenial(req.user, bookingId);
    if (denial) throw fail(403, denial);
}

async function assertNoWalletHold(tenantId, bookingId) {
    const holds = await findReportWalletHolds([bookingId], { tenantId });
    if (holds.length) {
        throw Object.assign(new Error(holds[0]?.message || "Report on hold"), { statusCode: 402, payload: buildWalletHoldPayload(holds) });
    }
}

const sendHold = (res, error) => {
    if (error?.statusCode === 402 && error.payload) {
        res.status(402).json(error.payload);
        return true;
    }
    return false;
};

/** The study (booked test) inside a booking, or 404. */
async function resolveStudy(tenantId, booking, testId, index = null) {
    const idx = index || (await loadRadiologyIndex(tenantId));
    const studies = studiesForBooking(booking, idx);
    const study = studies.find((s) => s.testId === String(testId || ""));
    if (!study) throw fail(404, "This study is not part of the booking.");
    return { study, studies, index: idx };
}

/* ------------------------------------------------------ building a report */

/**
 * Template of a study: its own, else the starter template of the same
 * examination, else the general one of the modality. Never another body
 * part's template: its normal text would be wrong for this study.
 */
async function templateForStudy(tenantId, study, templateId = null) {
    const wanted = toObjectId(templateId || study.templateId);
    let tpl = wanted ? await RadiologyTemplate.findOne({ _id: wanted, tenantId }).lean() : null;
    if (!tpl) {
        const starter = getStarterStudy(study.catalogKey) || matchStarterStudy(study);
        for (const key of [starter?.template, GENERIC_TEMPLATE_BY_MODALITY[study.modality]]) {
            if (!key || tpl) continue;
            const { ids } = await ensureStarterTemplates(tenantId, [key]);
            tpl = ids.has(key) ? await RadiologyTemplate.findOne({ _id: ids.get(key), tenantId }).lean() : null;
        }
    }
    if (!tpl) {
        // no template at all: a minimal one so reporting never blocks
        tpl = {
            _id: null,
            name: "Basic report",
            modality: study.modality,
            pcpndt: false,
            formFRequired: false,
            sections: [
                { key: "history", title: "Clinical history / Indication", role: "history", kind: "text", hideIfEmpty: true, printTitle: true },
                { key: "findings", title: "Findings", role: "findings", kind: "text", hideIfEmpty: true, printTitle: true },
                { key: "impression", title: "Impression", role: "impression", kind: "text", required: true, hideIfEmpty: false, printTitle: true },
            ],
        };
    }
    return tpl;
}

/**
 * Normal text a new report starts with. Not filled in:
 *  - history, comparison and the impression (the doctor's own conclusion)
 *  - pregnancy scans: "cardiac activity seen" or "four chambers seen" must be
 *    a deliberate click on Normal / All normal
 *  - "no complication" of a procedure
 *  - prostate / uterus sections while the patient's sex is not recorded
 */
function startingNormal(tpl, s, sex) {
    if (!["findings", "custom", "advice"].includes(s.role) || !["text", "measurements"].includes(s.kind || "text")) return "";
    if (tpl.formFRequired || (tpl.sections || []).some((x) => x.kind === "obstetric")) return "";
    if (s.key === "complications" || (s.gender && !sex)) return "";
    return s.normalText || "";
}

function sectionsFromTemplate(tpl, { sex, clinicalHistory = "", prefill = false }) {
    return (tpl.sections || [])
        .filter((s) => !s.gender || !sex || s.gender === sex)
        .map((s) => ({
            key: s.key,
            title: s.title,
            role: s.role || "findings",
            kind: s.kind || "text",
            html: s.role === "history" && clinicalHistory ? `<p>${escapeHtml(clinicalHistory)}</p>` : s.defaultText || (prefill ? startingNormal(tpl, s, sex) : ""),
            printTitle: s.printTitle !== false,
            hideIfEmpty: s.hideIfEmpty !== false,
            required: Boolean(s.required),
            normalText: s.normalText || "",
            defaultText: s.defaultText || "",
            measurements: s.measurements || [],
            values: {},
            scoring: s.scoring || "",
            scoringState: s.scoring === "tirads" ? { nodules: [] } : {},
            gender: s.gender || "",
            obGroups: s.obGroups || [],
        }));
}

/**
 * True when the template was edited after this draft took its copy: the draft
 * keeps its own text, the editor offers to load the new one.
 */
function templateChanged(report, tpl) {
    if (!report._id || !tpl || report.status !== "draft" || report.version > 0) return false;
    const stored = new Map((report.sections || []).map((s) => [s.key, s]));
    // both sides through the same clean-up, so only a real edit counts
    const shape = (sections) =>
        JSON.stringify(normalizeSections(sections, { mode: "report" }).map((s) => [
            s.key, s.title, s.role, s.kind, s.normalText,
            stored.get(s.key)?.defaultText === undefined ? "" : s.defaultText || "",
            s.printTitle, s.hideIfEmpty, s.required, s.scoring, s.obGroups, s.measurements,
        ]));
    try {
        return shape(sectionsFromTemplate(tpl, { sex: patientSex(report.patient?.gender) })) !== shape(report.sections || []);
    } catch {
        return false;
    }
}

async function defaultRadiologist(tenantId, settings) {
    const id = toObjectId(settings.defaultRadiologistId);
    return (id && (await Radiologist.findOne({ _id: id, tenantId, isActive: { $ne: false } }).lean()))
        || (await Radiologist.findOne({ tenantId, isActive: { $ne: false }, isDefault: true }).lean())
        || null;
}

const radiologistSnapshot = (r) =>
    r ? { name: r.name || "", qualification: r.qualification || "", designation: r.designation || "", regNo: r.regNo || "", signatureUrl: r.signatureUrl || "" }
        : { name: "", qualification: "", designation: "", regNo: "", signatureUrl: "" };

/** A new, unsaved report for a booked study (status "pending" until the first save). */
async function buildNewReport({ tenantId, booking, study, settings, templateId = null }) {
    const tpl = await templateForStudy(tenantId, study, templateId);
    const sex = patientSex(booking.gender);
    // an old shared template also describes parts this study does not show
    const legacy = !templateId && isLegacyLink(study.catalogKey, tpl.catalogKey);
    const prefill = settings.prefillNormal !== false && !legacy;
    const sections = sectionsFromTemplate(tpl, { sex, clinicalHistory: cleanText(booking.clinicalHistory, 1000), prefill });
    const radiologist = await defaultRadiologist(tenantId, settings);
    const phone = resolvePatientPhone(booking);
    const formFRequired = Boolean(tpl.formFRequired);
    const applicable = Boolean(tpl.pcpndt || study.pcpndt || formFRequired || (settings.pcpndtScope === "all-usg" && study.modality === "USG"));
    const report = {
        _id: null,
        tenantId,
        bookingId: booking.bookingId,
        testId: study.testId,
        studyName: study.name,
        modality: study.modality,
        views: study.views || [],
        laterality: "",
        templateId: tpl._id || null,
        templateName: tpl.name,
        patient: { name: booking.patientName || "", age: booking.year || "", gender: booking.gender || "", phone: phone.raw || "" },
        referringDoctor: cleanText(booking.doctorName, 120),
        sections,
        images: [],
        imageLayout: settings.imagesPerPage || 4,
        layout: 2,
        // for the editor's reminder only (not stored)
        prefilled: sections.some((s) => s.role === "findings" && s.normalText && s.html === s.normalText),
        imagesOnNewPage: Boolean(settings.imagesOnNewPage),
        showImagesInPrint: settings.showImagesInPrint !== false,
        radiologistId: radiologist?._id || null,
        radiologist: radiologistSnapshot(radiologist),
        pcpndt: { applicable, formFRequired },
        status: "pending",
        version: 0,
        revision: 0,
        audit: [],
    };
    if (sections.some((s) => s.kind === "obstetric")) {
        report.obstetric = { lmp: "", scanDate: todayIso(), lmpUnknown: false, datingEdd: "", fetusCount: 1, fetuses: [{ label: "" }], computed: {} };
    }
    if (formFRequired) report.pcpndt.formF = defaultFormF(report, booking);
    return report;
}

function defaultFormF(report, booking) {
    const today = todayIso();
    return normalizeFormF({
        patientName: withoutSalutation(report.patient?.name),
        patientAge: report.patient?.age,
        contactNumber: report.patient?.phone,
        referredBy: report.referringDoctor || booking?.doctorName || "",
        doctorName: report.radiologist?.name || "",
        procedures: ["ultrasound"],
        declarationDate: today,
        procedureDate: today,
    });
}

/** Applies computed values (volumes, ratios, sums) across all sections. */
function applyComputedMeasurements(sections) {
    const defs = sections.flatMap((s) => s.measurements || []);
    if (!defs.some((d) => d.calc)) return;
    const values = Object.assign({}, ...sections.map((s) => s.values || {}));
    const computed = computeMeasurements(defs, values);
    const owner = new Map(sections.flatMap((s) => (s.measurements || []).map((d) => [d.key, s])));
    for (const def of defs) {
        if (!def.calc) continue;
        const section = owner.get(def.key);
        if (!section) continue;
        section.values = { ...(section.values || {}) };
        if (computed[def.key] !== undefined) section.values[def.key] = computed[def.key];
        else delete section.values[def.key];
    }
}

function computeScoring(sections) {
    for (const s of sections) {
        if (s.scoring === "tirads") {
            s.scoringState = {
                nodules: (s.scoringState?.nodules || []).map((n) => ({ ...n, result: scoreTirads(n) })),
            };
        }
    }
}

function computeObstetricBlock(ob) {
    const input = { ...ob };
    if (ob.datingEdd && ob.scanDate) {
        // true gestation from an earlier dating scan: 280 days at the EDD
        const days = Math.round((Date.parse(`${ob.scanDate}T00:00:00Z`) - Date.parse(`${ob.datingEdd}T00:00:00Z`)) / 86400000);
        input.referenceGaDays = 280 + days;
    }
    if (ob.lmpUnknown) input.lmp = "";
    return computeObstetric(input);
}

/** Text the PC&PNDT check reads: every section, scoring note and obstetric free text. */
function reportText(r) {
    const parts = (r.sections || []).map((s) => `${s.title}\n${htmlToText(s.html)}`);
    const ob = r.obstetric || {};
    parts.push(...Object.values(ob).filter((v) => typeof v === "string"));
    for (const f of ob.fetuses || []) parts.push(f.label, f.presentation, f.movements);
    for (const img of r.images || []) parts.push(img.caption);
    const ff = r.pcpndt?.formF || {};
    parts.push(ff.resultSummary, ff.mtpIndication, ff.indicationOther);
    return parts.filter(Boolean).join("\n");
}

function assertNoFetalSex(r) {
    if (!isPregnancyReport(r) && !r?.pcpndt?.applicable) return;
    const hits = findFetalSexTerms(reportText(r));
    if (hits.length) {
        throw fail(422, `PC&PNDT: the report must not mention the sex of the fetus. Remove: ${hits.map((h) => `"${h}"`).join(", ")}.`, { code: "PCPNDT_SEX_TERM", details: { terms: hits } });
    }
}

/* ---------------------------------------------------------- context */

async function editorContext(req, { tenantId, booking, report, studies, settings }) {
    const modality = report.modality;
    const [templates, phrases, radiologists, canSign] = await Promise.all([
        RadiologyTemplate.find({ tenantId, modality, isActive: { $ne: false } }).select("_id name pcpndt formFRequired laterality viewOptions").sort({ order: 1, name: 1 }).lean(),
        RadiologyPhrase.find({ tenantId, isActive: { $ne: false }, modality: { $in: [modality, "ANY"] } }).select("_id title shortcut tag html modality").sort({ tag: 1, order: 1, title: 1 }).lean(),
        Radiologist.find({ tenantId, isActive: { $ne: false } }).select("_id name qualification designation regNo signatureUrl isDefault userId").sort({ order: 1, name: 1 }).lean(),
        canSignReports(req.user, tenantId),
    ]);
    const reports = booking
        ? await RadiologyReport.find({ tenantId, bookingId: booking.bookingId }).select("_id testId status version").lean()
        : [];
    const byTest = new Map(reports.map((r) => [String(r.testId), r]));
    const phone = resolvePatientPhone(booking || {}, { patientPhone: report.patient?.phone });
    const currentTemplate = report.templateId ? await RadiologyTemplate.findOne({ _id: report.templateId, tenantId }).lean() : null;
    return {
        booking: booking
            ? {
                bookingId: booking.bookingId,
                patientName: booking.patientName,
                age: booking.year || "",
                gender: booking.gender || "",
                doctorName: booking.doctorName || "",
                phone: phone.raw || "",
                whatsappNumber: phone.valid ? phone.digits : "",
                date: booking.date || booking.createdAt,
                status: booking.status,
                cancelled: CANCELLED.includes(booking.status),
            }
            : null,
        studies: (studies || []).map((s) => {
            const r = byTest.get(s.testId);
            return { testId: s.testId, name: s.name, modality: s.modality, reportId: r?._id || null, status: displayStatus(r) };
        }),
        templates,
        templateChanged: templateChanged(report, currentTemplate),
        viewOptions: currentTemplate?.viewOptions || [],
        laterality: Boolean(currentTemplate?.laterality),
        phrases,
        radiologists,
        settings: pick(settings, ["impressionLabel", "pcpndtDeclaration", "pcpndtNotice", "imagesPerPage", "showMeasurementReference", "fontSize", "pcpndtRegNo", "centreName", "centreAddress"]),
        canEdit: isLabSide(req.user),
        canSign,
        isLabSide: isLabSide(req.user),
        formF: { indications: FORM_F_INDICATIONS, procedures: FORM_F_PROCEDURES },
    };
}

function clientReport(report) {
    const { shareToken, tenantId, __v, ...rest } = report;
    return { ...rest, displayStatus: report._id ? displayStatus(report) : "pending" };
}

/* ============================================================ worklist */

export const getWorklist = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query?.from || "") ? req.query.from : todayIso();
    const to = /^\d{4}-\d{2}-\d{2}$/.test(req.query?.to || "") ? req.query.to : from;
    const start = new Date(`${from}T00:00:00+05:30`);
    const end = new Date(new Date(`${to}T00:00:00+05:30`).getTime() + 86400000);
    if (!(end > start)) throw fail(400, "The 'to' date must be on or after the 'from' date.");
    if (end - start > 93 * 86400000) throw fail(400, "Choose a range of up to 3 months.");

    const index = await loadRadiologyIndex(tenantId);
    const radFilter = bookingsWithRadiologyFilter(index);
    if (!radFilter) return res.json({ success: true, data: { rows: [], counts: {}, setupNeeded: true } });

    const filter = { tenantId, createdAt: { $gte: start, $lt: end }, status: { $nin: CANCELLED }, ...radFilter };
    const q = cleanText(req.query?.q, 60);
    if (q) {
        const digits = q.replace(/\D/g, "");
        const rx = { $regex: q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), $options: "i" };
        filter.$and = [{ $or: [{ patientName: rx }, { bookingId: rx }, ...(digits.length >= 5 ? [{ patientPhone: { $regex: digits } }] : [])] }];
    }
    const bookings = await newBooking.find(filter).select(BOOKING_FIELDS).sort({ createdAt: -1 }).limit(1500).lean();
    const reports = bookings.length
        ? await RadiologyReport.find({ tenantId, bookingId: { $in: bookings.map((b) => b.bookingId) } })
            .select("_id bookingId testId status version finalizedAt updatedAt radiologist.name templateName pcpndt.formFRequired pcpndt.formF.completedAt")
            .lean()
        : [];
    const byKey = new Map(reports.map((r) => [`${r.bookingId}|${r.testId}`, r]));
    const wantStatus = String(req.query?.status || "all");
    const wantModality = RADIOLOGY_MODALITIES.includes(req.query?.modality) ? req.query.modality : "";
    const rows = [];
    const counts = { pending: 0, draft: 0, amending: 0, final: 0, amended: 0 };
    for (const b of bookings) {
        for (const s of studiesForBooking(b, index)) {
            if (wantModality && s.modality !== wantModality) continue;
            const r = byKey.get(`${b.bookingId}|${s.testId}`);
            const status = displayStatus(r);
            counts[status] = (counts[status] || 0) + 1;
            const bucket = status === "amending" ? "draft" : status === "amended" ? "final" : status;
            if (wantStatus !== "all" && wantStatus !== bucket && wantStatus !== status) continue;
            rows.push({
                bookingId: b.bookingId,
                createdAt: b.createdAt,
                patientName: b.patientName,
                age: b.year || "",
                gender: b.gender || "",
                doctorName: b.doctorName || "",
                testId: s.testId,
                studyName: s.name,
                modality: s.modality,
                via: s.viaName || "",
                pcpndt: s.pcpndt,
                status,
                reportId: r?._id || null,
                version: r?.version || 0,
                radiologist: r?.radiologist?.name || "",
                updatedAt: r?.updatedAt || null,
                finalizedAt: r?.finalizedAt || null,
                formFPending: Boolean(r?.pcpndt?.formFRequired && !r?.pcpndt?.formF?.completedAt),
            });
        }
    }
    res.json({ success: true, data: { rows, counts, from, to, truncated: bookings.length >= 1500 } });
});

/** Studies of one booking with their report status (All Cases, Enter Result banner, editor). */
export const getBookingStudies = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    await assertCanRead(req, req.params.bookingId);
    const booking = await loadBooking(tenantId, req.params.bookingId);
    const index = await loadRadiologyIndex(tenantId);
    const studies = studiesForBooking(booking, index);
    const reports = studies.length
        ? await RadiologyReport.find({ tenantId, bookingId: booking.bookingId }).select("_id testId status version finalizedAt").lean()
        : [];
    const byTest = new Map(reports.map((r) => [String(r.testId), r]));
    res.json({
        success: true,
        data: {
            bookingId: booking.bookingId,
            radiologyOnly: isRadiologyOnlyBooking(booking, index),
            studies: studies.map((s) => {
                const r = byTest.get(s.testId);
                return { ...s, reportId: r?._id || null, status: displayStatus(r), version: r?.version || 0, finalizedAt: r?.finalizedAt || null };
            }),
        },
    });
});

/** { bookingId: { total, signed, draft, pending } } for the rows of a list page. */
export const getBookingsRadiologyStatus = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const ids = [...new Set((Array.isArray(req.body?.bookingIds) ? req.body.bookingIds : []).map((v) => cleanText(v, 60)).filter(Boolean))].slice(0, 200);
    if (!ids.length) return res.json({ success: true, data: {} });
    const index = await loadRadiologyIndex(tenantId);
    if (!index.refIds.length) return res.json({ success: true, data: {} });
    const bookings = await newBooking.find({ tenantId, bookingId: { $in: ids }, ...bookingsWithRadiologyFilter(index) }).select("bookingId createdBy tableData.ids selectedItems").lean();
    const lab = isLabSide(req.user);
    const reports = bookings.length
        ? await RadiologyReport.find({ tenantId, bookingId: { $in: bookings.map((b) => b.bookingId) } }).select("bookingId testId status version").lean()
        : [];
    const byKey = new Map(reports.map((r) => [`${r.bookingId}|${r.testId}`, r]));
    const out = {};
    for (const b of bookings) {
        if (!lab && (await getReportAccessDenial(req.user, b.bookingId))) continue;
        const studies = studiesForBooking(b, index);
        if (!studies.length) continue;
        const summary = { total: studies.length, signed: 0, draft: 0, pending: 0, radiologyOnly: isRadiologyOnlyBooking(b, index), studies: [] };
        for (const s of studies) {
            const r = byKey.get(`${b.bookingId}|${s.testId}`);
            const st = displayStatus(r);
            if (st === "final" || st === "amended") summary.signed += 1;
            else if (st === "draft" || st === "amending") summary.draft += 1;
            else summary.pending += 1;
            // version: the last signed version (what an "amending" report prints as)
            summary.studies.push({ testId: s.testId, name: s.name, modality: s.modality, status: st, reportId: r?._id || null, version: r?.version || 0 });
        }
        out[b.bookingId] = summary;
    }
    res.json({ success: true, data: out });
});

/* ============================================================ open */

/** Report of a booked study: the saved one, or a fresh unsaved draft from its template. */
export const openStudyReport = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const bookingId = cleanText(req.query?.bookingId, 60);
    await assertCanRead(req, bookingId);
    const booking = await loadBooking(tenantId, bookingId);
    if (isLabSide(req.user)) await healRadiologyTemplates(tenantId);
    const { study, studies } = await resolveStudy(tenantId, booking, req.query?.testId);
    const settings = await loadRadiologySettings(tenantId);
    let report = await RadiologyReport.findOne({ tenantId, bookingId: booking.bookingId, testId: study.testId }).lean();
    if (!report) {
        if (!isLabSide(req.user)) throw fail(404, "This study has not been reported yet.");
        report = await buildNewReport({ tenantId, booking, study, settings, templateId: req.query?.templateId });
    } else if (!isLabSide(req.user) && !isSigned(report) && !(report.version > 0)) {
        throw fail(404, "This study has not been reported yet.");
    }
    res.json({ success: true, data: { report: clientReport(report), context: await editorContext(req, { tenantId, booking, report, studies, settings }) } });
});

export const getReport = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const report = await loadReport(tenantId, req.params.id);
    await assertCanRead(req, report.bookingId);
    if (!isLabSide(req.user) && !isSigned(report) && !(report.version > 0)) throw fail(404, "This study has not been reported yet.");
    const booking = await loadBooking(tenantId, report.bookingId, { required: false });
    const index = booking ? await loadRadiologyIndex(tenantId) : null;
    const studies = booking ? studiesForBooking(booking, index) : [];
    const settings = await loadRadiologySettings(tenantId);
    res.json({ success: true, data: { report: clientReport(report), context: await editorContext(req, { tenantId, booking, report, studies, settings }) } });
});

/** Sections of another template, ready to replace the report's (nothing is saved). */
export const previewTemplateSwitch = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const tpl = await RadiologyTemplate.findOne({ _id: toObjectId(req.params.templateId), tenantId }).lean();
    if (!tpl) throw fail(404, "Template not found.");
    const settings = await loadRadiologySettings(tenantId);
    const sections = sectionsFromTemplate(tpl, { sex: patientSex(req.query?.gender), prefill: settings.prefillNormal !== false });
    res.json({
        success: true,
        data: {
            templateId: tpl._id,
            templateName: tpl.name,
            sections,
            pcpndt: Boolean(tpl.pcpndt),
            formFRequired: Boolean(tpl.formFRequired),
            viewOptions: tpl.viewOptions || [],
            laterality: Boolean(tpl.laterality),
            hasObstetric: sections.some((s) => s.kind === "obstetric"),
        },
    });
});

/* ============================================================ save */

function applyPayload(target, data, settings, { radiologist }) {
    if (Array.isArray(data.sections)) {
        target.sections = normalizeSections(data.sections, { mode: "report" });
        applyComputedMeasurements(target.sections);
        computeScoring(target.sections);
    }
    if (data.templateId !== undefined) {
        target.templateId = toObjectId(data.templateId);
        target.templateName = cleanText(data.templateName, 120) || target.templateName;
    }
    if (data.views !== undefined) target.views = (Array.isArray(data.views) ? data.views : []).map((v) => cleanText(v, 40)).filter(Boolean).slice(0, 10);
    if (data.laterality !== undefined) target.laterality = ["", "Right", "Left", "Bilateral"].includes(data.laterality) ? data.laterality : "";
    if (data.referringDoctor !== undefined) target.referringDoctor = cleanText(data.referringDoctor, 120);
    if (data.imageLayout !== undefined && [1, 2, 4, 6].includes(Number(data.imageLayout))) target.imageLayout = Number(data.imageLayout);
    if (data.imagesOnNewPage !== undefined) target.imagesOnNewPage = bool(data.imagesOnNewPage);
    if (data.showImagesInPrint !== undefined) target.showImagesInPrint = bool(data.showImagesInPrint, true);
    if (radiologist !== undefined) {
        target.radiologistId = radiologist?._id || null;
        target.radiologist = radiologistSnapshot(radiologist);
    }
    const hasObstetric = (target.sections || []).some((s) => s.kind === "obstetric");
    if (hasObstetric) {
        const ob = normalizeObstetric(data.obstetric !== undefined ? data.obstetric : target.obstetric);
        ob.computed = computeObstetricBlock(ob);
        target.obstetric = ob;
    } else {
        target.obstetric = undefined;
    }
    target.pcpndt = target.pcpndt || { applicable: false, formFRequired: false };
    if (data.pregnant !== undefined && target.modality === "USG") {
        // the user marks a non-obstetric scan of a pregnant woman: Form F applies
        target.pcpndt.formFRequired = bool(data.pregnant) || hasObstetric;
    }
    if (hasObstetric) target.pcpndt.formFRequired = true;
    if (target.pcpndt.formFRequired) target.pcpndt.applicable = true;
    if (settings.pcpndtScope === "all-usg" && target.modality === "USG") target.pcpndt.applicable = true;
    if (data.pcpndtApplicable !== undefined && !target.pcpndt.formFRequired) target.pcpndt.applicable = bool(data.pcpndtApplicable) || (settings.pcpndtScope === "all-usg" && target.modality === "USG");
    if (data.formF !== undefined && target.pcpndt.formFRequired) {
        const completedAt = target.pcpndt.formF?.completedAt || null;
        target.pcpndt.formF = { ...normalizeFormF(data.formF), completedAt };
    }
    if (Array.isArray(data.images) && Array.isArray(target.images)) {
        const meta = new Map(data.images.map((m) => [String(m?._id || ""), m]));
        target.images = target.images.map((img) => {
            const m = meta.get(String(img._id));
            if (!m) return img;
            return { ...img, caption: cleanText(m.caption, 160), include: bool(m.include, true), order: Math.round(numOrNull(m.order, { min: 0, max: 1000 }) ?? img.order ?? 0) };
        });
    }
}

function pushAudit(report, entry) {
    const audit = Array.isArray(report.audit) ? [...report.audit] : [];
    const last = audit[audit.length - 1];
    // consecutive saves by the same person within 10 minutes are one entry
    if (entry.action === "saved" && last?.action === "saved" && String(last.by) === String(entry.by) && Date.now() - new Date(last.at).getTime() < 10 * 60000) {
        audit[audit.length - 1] = { ...last, at: new Date() };
    } else {
        audit.push({ at: new Date(), ...entry });
    }
    return audit.slice(-300);
}

export const saveReport = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const data = req.body?.data && typeof req.body.data === "object" ? req.body.data : {};
    const reportId = toObjectId(req.body?.reportId);
    const settings = await loadRadiologySettings(tenantId);

    let radiologist;
    if (data.radiologistId !== undefined) {
        const rid = toObjectId(data.radiologistId);
        radiologist = rid ? await Radiologist.findOne({ _id: rid, tenantId }).lean() : null;
        if (data.radiologistId && !radiologist) throw fail(400, "Unknown radiologist.");
    }

    if (!reportId) {
        // first save of a pending study
        const booking = await loadBooking(tenantId, req.body?.bookingId);
        if (CANCELLED.includes(booking.status)) throw fail(409, "This booking is cancelled.");
        const { study } = await resolveStudy(tenantId, booking, req.body?.testId);
        const base = await buildNewReport({ tenantId, booking, study, settings, templateId: data.templateId });
        applyPayload(base, data, settings, { radiologist });
        assertNoFetalSex(base);
        const { _id, status, revision, audit, ...fields } = base;
        try {
            const doc = await RadiologyReport.create({
                ...fields,
                tenantId,
                bookingRef: booking._id,
                status: "draft",
                revision: 1,
                createdBy: req.user._id,
                updatedBy: req.user._id,
                audit: [{ at: new Date(), by: req.user._id, byName: actorName(req.user), action: "created", version: 0 }],
            });
            const saved = doc.toObject();
            return res.status(201).json({ success: true, data: { report: clientReport(saved) } });
        } catch (error) {
            if (error?.code === 11000) throw fail(409, "Someone else has just started this report. Reload to continue from their draft.", { code: "REPORT_EXISTS" });
            throw error;
        }
    }

    const current = await loadReport(tenantId, reportId);
    if (isSigned(current)) throw fail(409, "This report is signed and locked. Use Amend to change it.", { code: "REPORT_LOCKED" });
    const revision = Number(req.body?.revision);
    if (revision !== current.revision) {
        throw fail(409, "This report was changed elsewhere after you opened it. Reload to see the latest version (your unsaved text is kept on screen).", { code: "REVISION_CONFLICT", details: { revision: current.revision } });
    }
    const next = JSON.parse(JSON.stringify(current));
    applyPayload(next, data, settings, { radiologist });
    assertNoFetalSex(next);
    const update = {
        ...pick(next, ["sections", "templateId", "templateName", "views", "laterality", "referringDoctor", "imageLayout", "imagesOnNewPage", "showImagesInPrint", "radiologistId", "radiologist", "pcpndt", "images"]),
        audit: pushAudit(current, { by: req.user._id, byName: actorName(req.user), action: "saved", version: current.version }),
        updatedBy: req.user._id,
        revision: current.revision + 1,
    };
    const unset = {};
    if (next.obstetric) update.obstetric = next.obstetric;
    else unset.obstetric = 1;
    const saved = await RadiologyReport.findOneAndUpdate(
        { _id: current._id, tenantId, revision: current.revision, status: "draft" },
        { $set: update, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
        { new: true, runValidators: true }
    ).lean();
    if (!saved) throw fail(409, "This report was changed elsewhere after you opened it. Reload to see the latest version.", { code: "REVISION_CONFLICT" });
    res.json({ success: true, data: { report: clientReport(saved) } });
});

/* ============================================================ sign */

function snapshotOf(report) {
    return JSON.parse(JSON.stringify(pick(report, CONTENT_FIELDS)));
}

async function nextFormFSerial(tenantId, procedureDate) {
    const month = String(procedureDate || todayIso()).slice(0, 7);
    const count = await RadiologyReport.countDocuments({
        tenantId,
        "pcpndt.formFRequired": true,
        "pcpndt.formF.procedureDate": { $gte: `${month}-01`, $lte: `${month}-31` },
        "pcpndt.formF.completedAt": { $ne: null },
    });
    return `${month.replace("-", "")}-${String(count + 1).padStart(3, "0")}`;
}

async function syncBookingStatusForRadiology(tenantId, bookingId) {
    const booking = await newBooking.findOne({ tenantId, bookingId }).select("bookingId status tableData selectedItems reportedOn").lean();
    if (!booking || CANCELLED.includes(booking.status)) return;
    const index = await loadRadiologyIndex(tenantId);
    if (!isRadiologyOnlyBooking(booking, index)) return; // pathology work keeps its own status flow
    const studies = studiesForBooking(booking, index);
    const reports = await RadiologyReport.find({ tenantId, bookingId, testId: { $in: studies.map((s) => s.testId) } }).select("testId status version").lean();
    const signed = reports.filter((r) => isSigned(r) || r.version > 0).length;
    const status = signed >= studies.length ? "completed" : signed > 0 ? "Partially Completed" : null;
    if (!status) return;
    const set = { status, isreportready: true };
    if (!booking.reportedOn) set.reportedOn = nowLocalInput();
    await newBooking.updateOne({ tenantId, bookingId, status: { $nin: CANCELLED } }, { $set: set });
}

export const finalizeReport = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    if (!(await canSignReports(req.user, tenantId))) throw fail(403, "You are not allowed to sign radiology reports. Ask the admin to give you the \"Manage tests\" permission or link your login to a radiologist.");
    if (!bool(req.body?.confirm)) throw fail(400, "Please confirm that you have reviewed the report before signing.");
    const report = await loadReport(tenantId, req.params.id);
    if (report.status !== "draft") throw fail(409, "This report is already signed.");
    if (Number(req.body?.revision) !== report.revision) throw fail(409, "This report was changed after you opened it. Reload, review and sign again.", { code: "REVISION_CONFLICT" });
    const booking = await loadBooking(tenantId, report.bookingId, { required: false });
    if (booking && CANCELLED.includes(booking.status)) throw fail(409, "This booking is cancelled.");

    const problems = [];
    const radiologist = report.radiologistId ? await Radiologist.findOne({ _id: report.radiologistId, tenantId, isActive: { $ne: false } }).lean() : null;
    if (!radiologist) problems.push("Choose the reporting radiologist.");
    const impression = (report.sections || []).find((s) => s.role === "impression");
    if (!impression || !htmlToText(impression.html)) problems.push("Write the impression.");
    for (const s of report.sections || []) {
        if (s.required && s.role !== "impression" && !htmlToText(s.html) && !Object.keys(s.values || {}).length) problems.push(`Fill "${s.title}".`);
    }
    const blanks = (report.sections || []).filter((s) => /_{3,}/.test(htmlToText(s.html))).map((s) => `"${s.title}"`);
    if (blanks.length) problems.push(`Fill or remove the ___ blanks in ${blanks.join(", ")}.`);
    if (report.pcpndt?.formFRequired) {
        const missing = formFMissing(report.pcpndt.formF || {});
        if (missing.length) problems.push(`Complete Form F: ${missing.join(", ")}.`);
    }
    if (problems.length) throw fail(422, problems.join(" "), { code: "FINALIZE_BLOCKED", details: { problems } });
    assertNoFetalSex(report);

    const version = (report.version || 0) + 1;
    const now = new Date();
    const status = version > 1 ? "amended" : "final";
    const set = {
        status,
        version,
        finalizedAt: now,
        finalizedBy: req.user._id,
        finalizedByName: actorName(req.user),
        radiologist: radiologistSnapshot(radiologist),
        revision: report.revision + 1,
        updatedBy: req.user._id,
    };
    if (report.pcpndt?.formFRequired) {
        set.pcpndt = {
            ...report.pcpndt,
            formF: {
                ...report.pcpndt.formF,
                completedAt: report.pcpndt.formF?.completedAt || now,
                serialNo: report.pcpndt.formF?.serialNo || (await nextFormFSerial(tenantId, report.pcpndt.formF?.procedureDate)),
            },
        };
    }
    const withToken = await RadiologyReport.findById(report._id).select("+shareToken").lean();
    if (!withToken?.shareToken) set.shareToken = crypto.randomBytes(18).toString("base64url");

    const { shareToken: _token, ...signedFields } = set;
    const signedView = { ...report, ...signedFields };
    const versionDoc = await RadiologyReportVersion.create({
        tenantId,
        reportId: report._id,
        bookingId: report.bookingId,
        version,
        status,
        reason: version > 1 ? report.amendReason || "" : "",
        snapshot: snapshotOf(signedView),
        signedAt: now,
        signedBy: req.user._id,
        signedByName: actorName(req.user),
    });
    const audit = pushAudit(report, { by: req.user._id, byName: actorName(req.user), action: status === "amended" ? "amended" : "finalized", detail: `Signed by ${radiologist.name}${version > 1 && report.amendReason ? `; reason: ${report.amendReason}` : ""}`, version });
    const saved = await RadiologyReport.findOneAndUpdate(
        { _id: report._id, tenantId, revision: report.revision, status: "draft" },
        { $set: { ...set, audit } },
        { new: true }
    ).lean();
    if (!saved) {
        await RadiologyReportVersion.deleteOne({ _id: versionDoc._id });
        throw fail(409, "This report was changed while signing. Reload, review and sign again.", { code: "REVISION_CONFLICT" });
    }
    await syncBookingStatusForRadiology(tenantId, report.bookingId).catch((e) => console.warn("[radiology] booking status sync failed:", e?.message));
    res.json({ success: true, data: { report: clientReport(saved) } });
});

export const startAmendment = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    if (!(await canSignReports(req.user, tenantId))) throw fail(403, "You are not allowed to amend signed reports.");
    const reason = cleanText(req.body?.reason, 300);
    if (reason.length < 5) throw fail(400, "Write the reason for the amendment (at least 5 characters).");
    const report = await loadReport(tenantId, req.params.id);
    if (!isSigned(report)) throw fail(409, "Only a signed report can be amended.");
    const saved = await RadiologyReport.findOneAndUpdate(
        { _id: report._id, tenantId, revision: report.revision, status: report.status },
        {
            $set: {
                status: "draft",
                amendReason: reason,
                revision: report.revision + 1,
                updatedBy: req.user._id,
                audit: pushAudit(report, { by: req.user._id, byName: actorName(req.user), action: "amend-started", detail: reason, version: report.version }),
            },
        },
        { new: true }
    ).lean();
    if (!saved) throw fail(409, "This report was changed elsewhere. Reload and try again.", { code: "REVISION_CONFLICT" });
    res.json({ success: true, data: { report: clientReport(saved) } });
});

/** Drops an amendment in progress: the report goes back to its last signed version. */
export const cancelAmendment = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    if (!(await canSignReports(req.user, tenantId))) throw fail(403, "You are not allowed to amend signed reports.");
    const report = await loadReport(tenantId, req.params.id);
    if (report.status !== "draft" || !(report.version > 0)) throw fail(409, "There is no amendment in progress.");
    const last = await RadiologyReportVersion.findOne({ reportId: report._id, version: report.version }).lean();
    if (!last) throw fail(500, "The signed version could not be found.");
    const snap = last.snapshot || {};
    const restore = pick(snap, ["studyName", "views", "laterality", "templateId", "templateName", "referringDoctor", "sections", "images", "imageLayout", "imagesOnNewPage", "showImagesInPrint", "radiologistId", "radiologist", "pcpndt", "status", "amendReason"]);
    const update = {
        $set: {
            ...restore,
            revision: report.revision + 1,
            updatedBy: req.user._id,
            audit: pushAudit(report, { by: req.user._id, byName: actorName(req.user), action: "amend-cancelled", version: report.version }),
        },
    };
    if (snap.obstetric) update.$set.obstetric = snap.obstetric;
    else update.$unset = { obstetric: 1 };
    const saved = await RadiologyReport.findOneAndUpdate({ _id: report._id, tenantId, revision: report.revision }, update, { new: true }).lean();
    if (!saved) throw fail(409, "This report was changed elsewhere. Reload and try again.", { code: "REVISION_CONFLICT" });
    res.json({ success: true, data: { report: clientReport(saved) } });
});

export const listVersions = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const report = await loadReport(tenantId, req.params.id);
    await assertCanRead(req, report.bookingId);
    const versions = await RadiologyReportVersion.find({ tenantId, reportId: report._id }).select("version status reason signedAt signedByName snapshot.radiologist.name").sort({ version: -1 }).lean();
    res.json({
        success: true,
        data: {
            versions: versions.map((v) => ({ version: v.version, status: v.status, reason: v.reason, signedAt: v.signedAt, signedByName: v.signedByName, radiologist: v.snapshot?.radiologist?.name || "" })),
            audit: isLabSide(req.user) ? (report.audit || []).slice().reverse() : [],
        },
    });
});

/* ============================================================ images */

export const uploadImages = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const files = Array.isArray(req.files) ? req.files : req.files?.images || [];
    try {
        const report = await loadReport(tenantId, req.params.id);
        if (report.status !== "draft") throw fail(409, "This report is signed and locked. Use Amend to change it.", { code: "REPORT_LOCKED" });
        if (!files.length) throw fail(400, "Choose one or more images.");
        if ((report.images || []).length + files.length > MAX_IMAGES) throw fail(400, `A report can hold up to ${MAX_IMAGES} images.`);
        for (const f of files) {
            if (!IMAGE_TYPES.has(f.mimetype)) {
                throw fail(400, /dicom|dcm/i.test(`${f.mimetype} ${f.originalname}`)
                    ? "DICOM files are not read directly. Export the images as JPG or PNG from the X-ray / ultrasound console and upload those."
                    : "Only JPG, PNG or WEBP images can be added.");
            }
            if (f.size > 4 * 1024 * 1024) throw fail(400, "Each image must be under 4 MB.");
        }
        const dims = (() => {
            try {
                return JSON.parse(req.body?.dims || "[]");
            } catch {
                return [];
            }
        })();
        const added = [];
        let order = Math.max(0, ...(report.images || []).map((i) => Number(i.order) || 0));
        for (const [i, f] of files.entries()) {
            const stored = await storeLocalFile(f.path, { category: "reports", fileName: `rad-${crypto.randomUUID()}${IMAGE_TYPES.get(f.mimetype)}` });
            order += 1;
            added.push({
                url: stored.secure_url || stored.url,
                publicId: stored.public_id || "",
                caption: cleanText(Array.isArray(req.body?.captions) ? req.body.captions[i] : "", 160),
                include: true,
                order,
                width: Math.round(numOrNull(dims[i]?.w, { min: 0, max: 20000 }) ?? 0),
                height: Math.round(numOrNull(dims[i]?.h, { min: 0, max: 20000 }) ?? 0),
                bytes: f.size,
                uploadedAt: new Date(),
            });
        }
        const saved = await RadiologyReport.findOneAndUpdate(
            { _id: report._id, tenantId, status: "draft" },
            {
                $push: { images: { $each: added } },
                $inc: { revision: 1 },
                $set: { updatedBy: req.user._id, audit: pushAudit(report, { by: req.user._id, byName: actorName(req.user), action: "images-added", detail: `${added.length} image(s)`, version: report.version }) },
            },
            { new: true }
        ).lean();
        if (!saved) throw fail(409, "This report was signed meanwhile.");
        res.json({ success: true, data: { images: saved.images, revision: saved.revision } });
    } finally {
        await Promise.all(files.map((f) => (f?.path ? fs.unlink(f.path).catch(() => {}) : null)));
    }
});

export const deleteImage = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const report = await loadReport(tenantId, req.params.id);
    if (report.status !== "draft") throw fail(409, "This report is signed and locked. Use Amend to change it.", { code: "REPORT_LOCKED" });
    const img = (report.images || []).find((i) => String(i._id) === String(req.params.imageId));
    if (!img) throw fail(404, "Image not found.");
    const saved = await RadiologyReport.findOneAndUpdate(
        { _id: report._id, tenantId, status: "draft" },
        {
            $pull: { images: { _id: img._id } },
            $inc: { revision: 1 },
            $set: { updatedBy: req.user._id, audit: pushAudit(report, { by: req.user._id, byName: actorName(req.user), action: "image-removed", version: report.version }) },
        },
        { new: true }
    ).lean();
    // a signed version may still show the image: files are only deleted for never-signed reports
    if (saved && !(report.version > 0)) await deleteLocalFile(img.publicId || img.url).catch(() => {});
    res.json({ success: true, data: { images: saved?.images || [], revision: saved?.revision } });
});

/* ============================================================ output */

/** Content to print: a chosen version, the live report, or (for patients) the last signed version. */
async function printableReport(report, { version = null, lab = false } = {}) {
    const v = Number(version);
    if (Number.isInteger(v) && v > 0) {
        const doc = await RadiologyReportVersion.findOne({ reportId: report._id, version: v }).lean();
        if (!doc) throw fail(404, "Version not found.");
        return { content: { ...doc.snapshot, _id: report._id }, draft: false };
    }
    if (isSigned(report)) return { content: report, draft: false };
    if (report.version > 0 && !lab) {
        const doc = await RadiologyReportVersion.findOne({ reportId: report._id, version: report.version }).lean();
        if (doc) return { content: { ...doc.snapshot, _id: report._id }, draft: false };
    }
    if (!lab) throw fail(409, "This report is not signed yet.");
    return { content: report, draft: true };
}

const pdfFileName = (r) => `${String(r.patient?.name || "Patient").replace(/[^\wऀ-ॿ -]/g, "").trim().replace(/\s+/g, "_") || "Patient"}-${r.bookingId}-${String(r.studyName || "report").replace(/[^\w -]/g, "").trim().replace(/\s+/g, "_")}.pdf`;

export const getReportPdf = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const report = await loadReport(tenantId, req.params.id);
    await assertCanRead(req, report.bookingId);
    try {
        await assertNoWalletHold(tenantId, report.bookingId);
    } catch (error) {
        if (sendHold(res, error)) return;
        throw error;
    }
    const lab = isLabSide(req.user);
    const { content, draft } = await printableReport(report, { version: req.query?.version, lab });
    const settings = await loadRadiologySettings(tenantId);
    const pdf = await renderReportPdf(content, settings, { tenantId, letterhead: bool(req.query?.letterhead, true), draft });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Disposition", `${bool(req.query?.download) ? "attachment" : "inline"}; filename="${pdfFileName(content)}"`);
    res.send(pdf);
});

const TRACKED = new Set(["viewPdf", "downloadPdf", "whatsappOpen", "printDialog"]);

export const trackAction = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const action = String(req.body?.action || "");
    if (!TRACKED.has(action)) throw fail(400, "Unknown action.");
    const report = await loadReport(tenantId, req.params.id);
    await assertCanRead(req, report.bookingId);
    const saved = await RadiologyReport.findOneAndUpdate({ _id: report._id, tenantId }, { $inc: { [`actionCounters.${action}`]: 1 } }, { new: true }).select("actionCounters").lean();
    res.json({ success: true, data: { actionCounters: saved?.actionCounters || {} } });
});

export const emailReport = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const report = await loadReport(tenantId, req.params.id);
    await assertCanRead(req, report.bookingId);
    try {
        await assertNoWalletHold(tenantId, report.bookingId);
    } catch (error) {
        if (sendHold(res, error)) return;
        throw error;
    }
    const { content } = await printableReport(report, { lab: false });
    const settings = await loadRadiologySettings(tenantId);
    const pdf = await renderReportPdf(content, settings, { tenantId, letterhead: true });
    await sendReportPdfEmail({
        to: req.body?.email || req.body?.to,
        subject: cleanText(req.body?.subject, 200),
        body: cleanText(req.body?.body, 3000),
        bookingId: content.bookingId,
        patientName: content.patient?.name,
        pdfBuffer: pdf,
        fileName: pdfFileName(content),
    });
    const saved = await RadiologyReport.findOneAndUpdate({ _id: report._id, tenantId }, { $inc: { "actionCounters.email": 1 } }, { new: true }).select("actionCounters").lean();
    res.json({ success: true, message: "Email sent successfully.", data: { actionCounters: saved?.actionCounters || {} } });
});

/** Patient link (WhatsApp / QR) for a signed report; null until the first signing. */
export const getShareLink = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const report = await loadReport(tenantId, req.params.id, { withToken: true });
    await assertCanRead(req, report.bookingId);
    if (!report.shareToken || !(report.version > 0)) return res.json({ success: true, data: { url: "" } });
    const params = new URLSearchParams({ kind: "rad", value: String(report._id), id: String(tenantId), k: report.shareToken });
    res.json({ success: true, data: { url: `/pages/pages/download_reports.html?${params.toString()}` } });
});

/* ============================================================ Form F */

export const getFormFPdf = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const report = await loadReport(tenantId, req.params.id);
    if (!report.pcpndt?.formFRequired) throw fail(404, "Form F does not apply to this study.");
    const settings = await loadRadiologySettings(tenantId);
    const pdf = await renderFormFPdf(report, settings, { tenantId });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Disposition", `inline; filename="FormF-${report.bookingId}.pdf"`);
    res.send(pdf);
});

/** Form F corrections after signing (the signed report text stays locked). */
export const updateFormF = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const report = await loadReport(tenantId, req.params.id);
    if (!report.pcpndt?.formFRequired) throw fail(404, "Form F does not apply to this study.");
    if (Number(req.body?.revision) !== report.revision) throw fail(409, "This report was changed elsewhere. Reload and try again.", { code: "REVISION_CONFLICT" });
    const formF = { ...normalizeFormF(req.body?.formF), completedAt: report.pcpndt.formF?.completedAt || null };
    if (!formF.serialNo) formF.serialNo = report.pcpndt.formF?.serialNo || "";
    assertNoFetalSex({ ...report, pcpndt: { ...report.pcpndt, formF } });
    if (isSigned(report)) {
        const missing = formFMissing(formF);
        if (missing.length) throw fail(422, `Form F of a signed report must stay complete: ${missing.join(", ")}.`);
    }
    const saved = await RadiologyReport.findOneAndUpdate(
        { _id: report._id, tenantId, revision: report.revision },
        {
            $set: {
                "pcpndt.formF": formF,
                revision: report.revision + 1,
                updatedBy: req.user._id,
                audit: pushAudit(report, { by: req.user._id, byName: actorName(req.user), action: "form-f-updated", version: report.version }),
            },
        },
        { new: true }
    ).lean();
    if (!saved) throw fail(409, "This report was changed elsewhere. Reload and try again.", { code: "REVISION_CONFLICT" });
    res.json({ success: true, data: { report: clientReport(saved) } });
});

export const getFormFRegister = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const month = /^\d{4}-\d{2}$/.test(req.query?.month || "") ? req.query.month : todayIso().slice(0, 7);
    const [y, mo] = month.split("-").map(Number);
    const nextMonth = mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
    const monthStart = new Date(`${month}-01T00:00:00+05:30`);
    const monthEnd = new Date(`${nextMonth}-01T00:00:00+05:30`);
    const docs = await RadiologyReport.find({
        tenantId,
        "pcpndt.formFRequired": true,
        $or: [
            { "pcpndt.formF.procedureDate": { $gte: `${month}-01`, $lt: `${nextMonth}-01` } },
            { "pcpndt.formF.procedureDate": { $in: ["", null] }, createdAt: { $gte: monthStart, $lt: monthEnd } },
        ],
    }).select("bookingId studyName status version pcpndt radiologist patient referringDoctor obstetric.lmp createdAt").lean();
    const rows = docs
        .map((r) => {
            const f = r.pcpndt?.formF || {};
            return {
                reportId: r._id,
                serialNo: f.serialNo || "",
                procedureDate: f.procedureDate || "",
                bookingId: r.bookingId,
                studyName: r.studyName,
                patientName: f.patientName || r.patient?.name || "",
                patientAge: f.patientAge || r.patient?.age || "",
                relative: [f.relativeRelation, f.relativeName].filter(Boolean).join(": "),
                address: [f.address, f.contactNumber].filter(Boolean).join(", "),
                livingSons: f.livingSons ?? "",
                livingDaughters: f.livingDaughters ?? "",
                referredBy: f.selfReferred ? `Self-referral: ${f.selfReferralBy || ""}` : f.referredBy || r.referringDoctor || "",
                lmpOrWeeks: f.lmpOrWeeks || r.obstetric?.lmp || "",
                indications: (f.indications || []).join(", ") + (f.indicationOther ? `; ${f.indicationOther}` : ""),
                procedures: (f.procedures || []).join(", "),
                doctorName: f.doctorName || r.radiologist?.name || "",
                resultSummary: f.resultSummary || "",
                status: displayStatus(r),
                formFComplete: Boolean(f.completedAt) && !formFMissing(f).length,
            };
        })
        .sort((a, b) => String(a.procedureDate || "9999").localeCompare(String(b.procedureDate || "9999")) || String(a.serialNo).localeCompare(String(b.serialNo)));

    const format = String(req.query?.format || "json");
    if (format === "csv") {
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Cache-Control", "private, no-store");
        res.setHeader("Content-Disposition", `attachment; filename="FormF-register-${month}.csv"`);
        return res.send(registerRowsToCsv(rows));
    }
    if (format === "pdf") {
        const settings = await loadRadiologySettings(tenantId);
        const pdf = await renderRegisterPdf(rows, { month, settings, tenantId });
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Cache-Control", "private, no-store");
        res.setHeader("Content-Disposition", `inline; filename="FormF-register-${month}.pdf"`);
        return res.send(pdf);
    }
    res.json({ success: true, data: { month, rows, dueBy: `${nextMonth}-05` } });
});

/* ============================================================ public link */

async function loadPublicReport(req) {
    const tenantId = toObjectId(req.query?.t || req.query?.id);
    const token = String(req.query?.k || "");
    const _id = toObjectId(req.params.id);
    if (!tenantId || !_id || token.length < 16) throw fail(404, "Report not found.");
    const report = await RadiologyReport.findOne({ _id, tenantId }).select("+shareToken").lean();
    const a = Buffer.from(String(report?.shareToken || ""));
    const b = Buffer.from(token);
    if (!report || !report.shareToken || a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw fail(404, "Report not found.");
    if (!(report.version > 0)) throw fail(404, "This report is not ready yet.");
    return { report, tenantId };
}

/** Gates of the patient link: payment due (lab rule) and a negative booking wallet. */
async function publicGate(res, report, tenantId) {
    const access = await checkReportAccess({ tenantId, bookingId: report.bookingId });
    if (access.locked) {
        res.status(402).json(buildPaymentDuePayload(access));
        return false;
    }
    const hold = await getPublicWalletHoldPayload({ reportKey: report.bookingId, tenantId, booking: access.booking || null });
    if (hold) {
        res.status(402).json(hold);
        return false;
    }
    return access;
}

export const getPublicReportMeta = handler(async (req, res) => {
    const { report, tenantId } = await loadPublicReport(req);
    const access = await publicGate(res, report, tenantId);
    if (!access) return;
    const { content } = await printableReport(report, { lab: false });
    const labContact = await resolveDueContact({ tenantId, booking: access.booking || null, report }).catch(() => null);
    const settings = await loadRadiologySettings(tenantId);
    res.setHeader("Cache-Control", "private, no-store");
    res.json({
        success: true,
        data: {
            bookingId: content.bookingId,
            patientName: content.patient?.name || "",
            age: content.patient?.age || "",
            gender: content.patient?.gender || "",
            labName: labContact?.labName || "",
            studyName: content.studyName,
            modality: content.modality,
            signedAt: content.finalizedAt,
            version: content.version,
            // the page adds "(amended)" to the name: follows the same lab setting as the PDF
            amended: content.status === "amended" && settings.showAmendedNote !== false,
        },
    });
});

export const getPublicReportPdf = handler(async (req, res) => {
    const { report, tenantId } = await loadPublicReport(req);
    if (!(await publicGate(res, report, tenantId))) return;
    const { content } = await printableReport(report, { lab: false });
    const settings = await loadRadiologySettings(tenantId);
    const pdf = await renderReportPdf(content, settings, { tenantId, letterhead: true });
    await RadiologyReport.updateOne({ _id: report._id, tenantId }, { $inc: { [`actionCounters.${bool(req.query?.download) ? "downloadPdf" : "viewPdf"}`]: 1 } }).catch(() => {});
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Disposition", `${bool(req.query?.download) ? "attachment" : "inline"}; filename="${pdfFileName(content)}"`);
    res.send(pdf);
});

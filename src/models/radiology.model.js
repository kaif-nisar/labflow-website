/* ==========================================================================
   Radiology (X-Ray / Ultrasound) reporting — data model
   --------------------------------------------------------------------------
   All collections are new and tenant-scoped; nothing existing changes shape.

   radiologytemplates       report templates (sections, normal text,
                            measurement definitions), fully editable per lab
   radiologyphrases         phrase / macro library (one-click or ;shortcut)
   radiologists             reporting doctors (name, qualification, reg. no,
                            signature image)
   radiologysettings        one row per lab: disclaimer, PC&PNDT text, print
   radiologyreports         one report per booked study (booking + test)
   radiologyreportversions  frozen copy of every finalized version (an
                            amendment never overwrites the signed text)

   A study is "Pending" while it has no report row, then Draft -> Final, and
   Amended after a signed report is changed (the old version stays in
   radiologyreportversions). These collections are not part of the data
   retention cleanup: PC&PNDT requires 2 years of records.
   ========================================================================== */
import mongoose, { Schema } from "mongoose";

export const RADIOLOGY_MODALITIES = Object.freeze(["XRAY", "USG", "CT", "MRI", "MAMMO", "DEXA", "OTHER"]);
export const MODALITY_LABELS = Object.freeze({
    XRAY: "X-Ray",
    USG: "Ultrasound",
    CT: "CT",
    MRI: "MRI",
    MAMMO: "Mammography",
    DEXA: "DEXA",
    OTHER: "Other",
});
export const SECTION_KINDS = Object.freeze(["text", "measurements", "obstetric", "scoring"]);
export const SECTION_ROLES = Object.freeze(["history", "technique", "comparison", "findings", "impression", "advice", "custom"]);
export const SCORING_SYSTEMS = Object.freeze(["birads", "tirads", "orads"]);
export const REPORT_STATUSES = Object.freeze(["draft", "final", "amended"]);

/* ---------------------------------------------------------------- template */

const measurementDefSchema = new Schema(
    {
        key: { type: String, required: true, trim: true },
        label: { type: String, required: true, trim: true },
        group: { type: String, default: "", trim: true },
        unit: { type: String, default: "", trim: true },
        min: { type: Number, default: null },
        max: { type: Number, default: null },
        normalText: { type: String, default: "", trim: true }, // shown as the reference column
        decimals: { type: Number, default: 1 },
        // computed field: { type: "ellipsoid"|"sum"|"ratio", inputs: [keys], coef }
        calc: {
            type: new Schema(
                {
                    type: { type: String, enum: ["ellipsoid", "sum", "ratio"] },
                    inputs: { type: [String], default: [] },
                    coef: { type: Number, default: 0.52 },
                },
                { _id: false }
            ),
            default: undefined,
        },
    },
    { _id: false }
);

const templateSectionSchema = new Schema(
    {
        key: { type: String, required: true, trim: true },
        title: { type: String, required: true, trim: true },
        role: { type: String, enum: SECTION_ROLES, default: "findings" },
        kind: { type: String, enum: SECTION_KINDS, default: "text" },
        // HTML (sanitised) filled by the "Normal" button
        normalText: { type: String, default: "" },
        // HTML put in the section when a new report starts (e.g. technique)
        defaultText: { type: String, default: "" },
        printTitle: { type: Boolean, default: true },
        hideIfEmpty: { type: Boolean, default: true },
        required: { type: Boolean, default: false },
        measurements: { type: [measurementDefSchema], default: [] },
        scoring: { type: String, enum: [...SCORING_SYSTEMS, ""], default: "" },
        // "M" / "F": the section is only added for patients of that sex (prostate, uterus ...)
        gender: { type: String, enum: ["", "M", "F"], default: "" },
        // obstetric sections: which blocks of the biometry form to show
        obGroups: { type: [String], default: [] },
    },
    { _id: false }
);

const radiologyTemplateSchema = new Schema(
    {
        tenantId: { type: Schema.Types.ObjectId, ref: "Tenant", required: true, index: true },
        name: { type: String, required: true, trim: true },
        code: { type: String, default: "", trim: true },
        modality: { type: String, enum: RADIOLOGY_MODALITIES, required: true },
        description: { type: String, default: "", trim: true },
        viewOptions: { type: [String], default: [] },
        // limbs / joints / paired organs: the report records Right / Left / Bilateral
        laterality: { type: Boolean, default: false },
        // PC&PNDT declaration + notice print on the report (obstetric, female pelvis, TVS)
        pcpndt: { type: Boolean, default: false },
        // pregnancy scan: Form F must be completed before the report can be signed
        formFRequired: { type: Boolean, default: false },
        sections: { type: [templateSectionSchema], default: [] },
        isActive: { type: Boolean, default: true },
        order: { type: Number, default: 0 },
        // starter-catalogue lineage (null for templates made from scratch)
        catalogKey: { type: String, default: "" },
        createdBy: { type: Schema.Types.ObjectId, ref: "User" },
        updatedBy: { type: Schema.Types.ObjectId, ref: "User" },
    },
    { timestamps: true }
);
radiologyTemplateSchema.index({ tenantId: 1, modality: 1, order: 1 });
radiologyTemplateSchema.index({ tenantId: 1, name: 1 }, { unique: true });

/* ----------------------------------------------------------------- phrases */

const radiologyPhraseSchema = new Schema(
    {
        tenantId: { type: Schema.Types.ObjectId, ref: "Tenant", required: true, index: true },
        modality: { type: String, enum: [...RADIOLOGY_MODALITIES, "ANY"], default: "ANY" },
        // organ / section tag used to suggest the phrase (e.g. "liver", "impression")
        tag: { type: String, default: "", trim: true, lowercase: true },
        title: { type: String, required: true, trim: true },
        // typed as ;shortcut in a section to expand
        shortcut: { type: String, default: "", trim: true, lowercase: true },
        html: { type: String, required: true },
        order: { type: Number, default: 0 },
        isActive: { type: Boolean, default: true },
        catalogKey: { type: String, default: "" },
        createdBy: { type: Schema.Types.ObjectId, ref: "User" },
    },
    { timestamps: true }
);
radiologyPhraseSchema.index({ tenantId: 1, modality: 1, tag: 1, order: 1 });
radiologyPhraseSchema.index(
    { tenantId: 1, shortcut: 1 },
    { unique: true, partialFilterExpression: { shortcut: { $type: "string", $gt: "" } } }
);

/* ------------------------------------------------------------- radiologist */

const radiologistSchema = new Schema(
    {
        tenantId: { type: Schema.Types.ObjectId, ref: "Tenant", required: true, index: true },
        name: { type: String, required: true, trim: true },
        qualification: { type: String, default: "", trim: true },
        designation: { type: String, default: "Consultant Radiologist", trim: true },
        regNo: { type: String, default: "", trim: true },
        signatureUrl: { type: String, default: "" },
        // optional: the portal account this doctor signs in with
        userId: { type: Schema.Types.ObjectId, ref: "User", default: null },
        isDefault: { type: Boolean, default: false },
        isActive: { type: Boolean, default: true },
        order: { type: Number, default: 0 },
    },
    { timestamps: true }
);

/* ---------------------------------------------------------------- settings */

export const DEFAULT_RADIOLOGY_SETTINGS = Object.freeze({
    disclaimer:
        "This report is based on imaging findings and should be correlated clinically and with other investigations. " +
        "Imaging has limitations; findings not visualised do not rule out disease. Not valid for medico-legal purposes.",
    pcpndtDeclaration:
        "I have neither detected nor disclosed the sex of the fetus to anybody in any manner.",
    pcpndtNotice:
        "Sex determination of the fetus is not done at this centre. It is prohibited and punishable under the PC&PNDT Act, 1994.",
    pcpndtRegNo: "",
    // "flagged": only templates marked PC&PNDT (obstetric, female pelvis, TVS);
    // "all-usg": every ultrasound report carries the notice and declaration
    pcpndtScope: "flagged",
    centreName: "",
    centreAddress: "",
    impressionLabel: "IMPRESSION",
    fontSize: 12,
    showImagesInPrint: true,
    imagesPerPage: 4,
    imagesOnNewPage: false,
    showMeasurementReference: true,
    // the "AMENDED REPORT" line; hiding it never touches versions or history
    showAmendedNote: true,
    // a new report opens with the normal findings filled in (never the impression)
    prefillNormal: true,
    reportTheme: "blue",
});

const radiologySettingsSchema = new Schema(
    {
        tenantId: { type: Schema.Types.ObjectId, ref: "Tenant", required: true, unique: true },
        disclaimer: { type: String, default: DEFAULT_RADIOLOGY_SETTINGS.disclaimer },
        pcpndtDeclaration: { type: String, default: DEFAULT_RADIOLOGY_SETTINGS.pcpndtDeclaration },
        pcpndtNotice: { type: String, default: DEFAULT_RADIOLOGY_SETTINGS.pcpndtNotice },
        pcpndtRegNo: { type: String, default: "" },
        pcpndtScope: { type: String, enum: ["flagged", "all-usg"], default: "flagged" },
        centreName: { type: String, default: "" },
        centreAddress: { type: String, default: "" },
        impressionLabel: { type: String, default: DEFAULT_RADIOLOGY_SETTINGS.impressionLabel },
        fontSize: { type: Number, default: DEFAULT_RADIOLOGY_SETTINGS.fontSize, min: 9, max: 16 },
        showImagesInPrint: { type: Boolean, default: true },
        imagesPerPage: { type: Number, enum: [1, 2, 4, 6], default: 4 },
        imagesOnNewPage: { type: Boolean, default: false },
        showMeasurementReference: { type: Boolean, default: true },
        showAmendedNote: { type: Boolean, default: true },
        prefillNormal: { type: Boolean, default: true },
        // colours of the printed report; "gray" for black-and-white printers
        reportTheme: { type: String, enum: ["blue", "teal", "green", "maroon", "gray"], default: "blue" },
        defaultRadiologistId: { type: Schema.Types.ObjectId, ref: "radiologist", default: null },
        catalogInstalledAt: { type: Date, default: null },
        catalogVersion: { type: Number, default: 0 },
        updatedBy: { type: Schema.Types.ObjectId, ref: "User" },
    },
    { timestamps: true }
);

/* ------------------------------------------------------------------ report */

const reportSectionSchema = new Schema(
    {
        key: { type: String, required: true },
        title: { type: String, default: "" },
        role: { type: String, enum: SECTION_ROLES, default: "findings" },
        kind: { type: String, enum: SECTION_KINDS, default: "text" },
        html: { type: String, default: "" },
        printTitle: { type: Boolean, default: true },
        hideIfEmpty: { type: Boolean, default: true },
        required: { type: Boolean, default: false },
        normalText: { type: String, default: "" },
        // template text the section started with; missing on reports made before it was stored
        defaultText: { type: String, default: undefined },
        // measurement definitions are snapshotted so old reports print as signed
        measurements: { type: [measurementDefSchema], default: [] },
        values: { type: Schema.Types.Mixed, default: () => ({}) },
        scoring: { type: String, enum: [...SCORING_SYSTEMS, ""], default: "" },
        scoringState: { type: Schema.Types.Mixed, default: () => ({}) },
        gender: { type: String, enum: ["", "M", "F"], default: "" },
        obGroups: { type: [String], default: [] },
    },
    { _id: false }
);

// One fetus. There is deliberately NO field for fetal sex anywhere (PC&PNDT).
const fetusSchema = new Schema(
    {
        label: { type: String, default: "" },
        cardiacActivity: { type: String, enum: ["", "present", "absent"], default: "" },
        fhr: { type: Number, default: null },
        crl: { type: Number, default: null },
        msd: { type: Number, default: null },
        bpd: { type: Number, default: null },
        hc: { type: Number, default: null },
        ac: { type: Number, default: null },
        fl: { type: Number, default: null },
        presentation: { type: String, default: "" },
        movements: { type: String, default: "" },
    },
    { _id: false, strict: true }
);

const obstetricSchema = new Schema(
    {
        lmp: { type: String, default: "" },        // yyyy-mm-dd
        scanDate: { type: String, default: "" },   // yyyy-mm-dd
        lmpUnknown: { type: Boolean, default: false },
        // true age from an earlier dating scan (overrides LMP for centiles)
        datingEdd: { type: String, default: "" },
        fetusCount: { type: Number, default: 1, min: 1, max: 4 },
        chorionicity: { type: String, default: "" },
        fetuses: { type: [fetusSchema], default: () => [{ label: "" }] },
        gestationalSac: { type: String, default: "" },
        yolkSac: { type: String, default: "" },
        afiQ1: { type: Number, default: null },
        afiQ2: { type: Number, default: null },
        afiQ3: { type: Number, default: null },
        afiQ4: { type: Number, default: null },
        sdp: { type: Number, default: null },
        liquor: { type: String, default: "" },
        placentaLocation: { type: String, default: "" },
        placentaGrade: { type: String, default: "" },
        placentaPrevia: { type: String, default: "" },
        cordVessels: { type: String, default: "" },
        cervixLength: { type: Number, default: null },
        internalOs: { type: String, default: "" },
        nt: { type: Number, default: null },
        nasalBone: { type: String, default: "" },
        uaPi: { type: Number, default: null },
        uaRi: { type: Number, default: null },
        uaSd: { type: Number, default: null },
        uaEdf: { type: String, default: "" },
        mcaPi: { type: Number, default: null },
        mcaPsv: { type: Number, default: null },
        utaPiRight: { type: Number, default: null },
        utaPiLeft: { type: Number, default: null },
        dvWave: { type: String, default: "" },
        // computed on save from the published formulas (public/js/radiologyCalc.mjs)
        computed: { type: Schema.Types.Mixed, default: () => ({}) },
    },
    { _id: false, strict: true }
);

/*
 * PC&PNDT Form F (Rule 9(4), as amended 2014): sections A, B and D for
 * non-invasive (ultrasound) procedures. Section C (invasive) does not apply
 * to an imaging centre. The living-children fields are part of the legal
 * form (the patient's existing children) - they are NOT about the foetus.
 */
const formFSchema = new Schema(
    {
        serialNo: { type: String, default: "" },
        // Section A
        patientName: { type: String, default: "" },
        patientAge: { type: String, default: "" },
        livingChildren: { type: Number, default: null },
        livingSons: { type: Number, default: null },
        sonsAges: { type: String, default: "" },
        livingDaughters: { type: Number, default: null },
        daughtersAges: { type: String, default: "" },
        relativeRelation: { type: String, default: "" }, // Husband / Wife / Father / Mother
        relativeName: { type: String, default: "" },
        address: { type: String, default: "" },
        contactNumber: { type: String, default: "" },
        referredBy: { type: String, default: "" },        // name + address of referring doctor
        selfReferred: { type: Boolean, default: false },
        selfReferralBy: { type: String, default: "" },
        lmpOrWeeks: { type: String, default: "" },
        // Section B
        doctorName: { type: String, default: "" },
        indications: { type: [String], default: [] },     // codes "i" .. "xxiii"
        indicationOther: { type: String, default: "" },
        procedures: { type: [String], default: ["ultrasound"] },
        procedureOther: { type: String, default: "" },
        declarationDate: { type: String, default: "" },   // yyyy-mm-dd
        procedureDate: { type: String, default: "" },     // yyyy-mm-dd
        resultSummary: { type: String, default: "" },
        conveyedTo: { type: String, default: "" },
        conveyedOn: { type: String, default: "" },
        mtpIndication: { type: String, default: "" },
        // Section D (thumb-impression identification, when used)
        thumbImpression: { type: Boolean, default: false },
        identifiedByName: { type: String, default: "" },
        identifiedByDetails: { type: String, default: "" }, // age, relation, address, contact
        idProof: { type: String, default: "" },
        completedAt: { type: Date, default: null },
    },
    { _id: false, strict: true }
);

const imageSchema = new Schema(
    {
        url: { type: String, required: true },
        publicId: { type: String, default: "" },
        caption: { type: String, default: "" },
        include: { type: Boolean, default: true },
        order: { type: Number, default: 0 },
        width: { type: Number, default: 0 },
        height: { type: Number, default: 0 },
        bytes: { type: Number, default: 0 },
        uploadedAt: { type: Date, default: Date.now },
    },
    { _id: true }
);

const auditEntrySchema = new Schema(
    {
        at: { type: Date, default: Date.now },
        by: { type: Schema.Types.ObjectId, ref: "User", default: null },
        byName: { type: String, default: "" },
        action: { type: String, required: true },   // created / saved / finalized / amend-started / amended / image-added ...
        detail: { type: String, default: "" },
        version: { type: Number, default: 0 },
    },
    { _id: false }
);

const radiologyReportSchema = new Schema(
    {
        tenantId: { type: Schema.Types.ObjectId, ref: "Tenant", required: true },
        bookingId: { type: String, required: true, trim: true },          // booking code
        bookingRef: { type: Schema.Types.ObjectId, ref: "testBooking", default: null },
        testId: { type: Schema.Types.ObjectId, ref: "testSchema", required: true },
        studyName: { type: String, default: "" },
        modality: { type: String, enum: RADIOLOGY_MODALITIES, required: true },
        views: { type: [String], default: [] },
        laterality: { type: String, enum: ["", "Right", "Left", "Bilateral"], default: "" },
        templateId: { type: Schema.Types.ObjectId, ref: "radiologyTemplate", default: null },
        templateName: { type: String, default: "" },
        patient: {
            name: { type: String, default: "" },
            age: { type: String, default: "" },
            gender: { type: String, default: "" },
            phone: { type: String, default: "" },
        },
        referringDoctor: { type: String, default: "" },
        sections: { type: [reportSectionSchema], default: [] },
        obstetric: { type: obstetricSchema, default: undefined },
        images: { type: [imageSchema], default: [] },
        imageLayout: { type: Number, enum: [1, 2, 4, 6], default: 4 },
        // print layout: 1 = a heading per section, 2 = styled, organs in a table under FINDINGS.
        // Stored per report, so reports signed earlier keep printing as they were.
        layout: { type: Number, default: 1 },
        imagesOnNewPage: { type: Boolean, default: false },
        showImagesInPrint: { type: Boolean, default: true },
        radiologistId: { type: Schema.Types.ObjectId, ref: "radiologist", default: null },
        radiologist: {
            name: { type: String, default: "" },
            qualification: { type: String, default: "" },
            designation: { type: String, default: "" },
            regNo: { type: String, default: "" },
            signatureUrl: { type: String, default: "" },
        },
        pcpndt: {
            // declaration + notice printed, fetal-sex wording blocked
            applicable: { type: Boolean, default: false },
            // the patient is pregnant: Form F must be complete before signing
            formFRequired: { type: Boolean, default: false },
            formF: { type: formFSchema, default: undefined },
        },
        status: { type: String, enum: REPORT_STATUSES, default: "draft" },
        version: { type: Number, default: 0 },          // signed versions so far
        // random secret in the patient's WhatsApp / QR link (set at first signing)
        shareToken: { type: String, default: "", select: false },
        finalizedAt: { type: Date, default: null },
        finalizedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
        finalizedByName: { type: String, default: "" },
        amendReason: { type: String, default: "" },
        // optimistic lock: every save must name the revision it edited
        revision: { type: Number, default: 0 },
        audit: { type: [auditEntrySchema], default: [] },
        actionCounters: {
            viewPdf: { type: Number, default: 0 },
            downloadPdf: { type: Number, default: 0 },
            email: { type: Number, default: 0 },
            whatsappOpen: { type: Number, default: 0 },
            printDialog: { type: Number, default: 0 },
        },
        createdBy: { type: Schema.Types.ObjectId, ref: "User" },
        updatedBy: { type: Schema.Types.ObjectId, ref: "User" },
    },
    { timestamps: true }
);
radiologyReportSchema.index({ tenantId: 1, bookingId: 1, testId: 1 }, { unique: true });
radiologyReportSchema.index({ tenantId: 1, status: 1, updatedAt: -1 });
radiologyReportSchema.index({ tenantId: 1, createdAt: -1 });
// Form F register (monthly report to the Appropriate Authority)
radiologyReportSchema.index({ tenantId: 1, "pcpndt.formFRequired": 1, "pcpndt.formF.procedureDate": 1 });

const radiologyReportVersionSchema = new Schema(
    {
        tenantId: { type: Schema.Types.ObjectId, ref: "Tenant", required: true },
        reportId: { type: Schema.Types.ObjectId, ref: "radiologyReport", required: true },
        bookingId: { type: String, default: "" },
        version: { type: Number, required: true },
        status: { type: String, default: "final" },
        reason: { type: String, default: "" },        // amendment reason that replaced it ("" for the first)
        snapshot: { type: Schema.Types.Mixed, required: true },
        signedAt: { type: Date, default: null },
        signedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
        signedByName: { type: String, default: "" },
    },
    { timestamps: true }
);
radiologyReportVersionSchema.index({ reportId: 1, version: 1 }, { unique: true });
radiologyReportVersionSchema.index({ tenantId: 1, createdAt: -1 });

export const RadiologyTemplate = mongoose.models.radiologyTemplate
    || mongoose.model("radiologyTemplate", radiologyTemplateSchema);
export const RadiologyPhrase = mongoose.models.radiologyPhrase
    || mongoose.model("radiologyPhrase", radiologyPhraseSchema);
export const Radiologist = mongoose.models.radiologist
    || mongoose.model("radiologist", radiologistSchema);
export const RadiologySettings = mongoose.models.radiologySettings
    || mongoose.model("radiologySettings", radiologySettingsSchema);
export const RadiologyReport = mongoose.models.radiologyReport
    || mongoose.model("radiologyReport", radiologyReportSchema);
export const RadiologyReportVersion = mongoose.models.radiologyReportVersion
    || mongoose.model("radiologyReportVersion", radiologyReportVersionSchema);

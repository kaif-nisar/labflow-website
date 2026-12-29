/* ==========================================================================
   Radiology: request payload validation
   --------------------------------------------------------------------------
   Every value that reaches the radiology collections passes through here:
   strings are trimmed and length-capped, numbers range-checked, HTML is
   decoded (it arrives encodeURIComponent'd) and whitelist-sanitised, and
   objects are rebuilt field by field so unknown keys never get stored.
   ========================================================================== */
import {
    RADIOLOGY_MODALITIES,
    SECTION_KINDS,
    SECTION_ROLES,
    SCORING_SYSTEMS,
} from "../../models/radiology.model.js";
import { cleanClientHtml, cleanText } from "./sanitize.js";
import { fail } from "./access.js";

export const OB_GROUPS = Object.freeze(["dating", "early", "nt", "biometry", "fetal", "liquor", "placenta", "cervix", "doppler"]);
const CALC_TYPES = ["ellipsoid", "sum", "ratio"];

export const bool = (value, fallback = false) => {
    if (value === undefined || value === null || value === "") return fallback;
    if (typeof value === "boolean") return value;
    return ["true", "1", "yes", "on"].includes(String(value).trim().toLowerCase());
};

export const numOrNull = (value, { min = -Infinity, max = Infinity } = {}) => {
    if (value === undefined || value === null || value === "") return null;
    const n = Number(String(value).replace(",", "."));
    if (!Number.isFinite(n)) return null;
    if (n < min || n > max) return null;
    return n;
};

export const slug = (value, fallback = "item") => {
    const s = String(value || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40);
    return s || fallback;
};

const isoDay = (value) => {
    const s = cleanText(value, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) ? s : "";
};

const strList = (value, { max = 20, len = 60 } = {}) =>
    (Array.isArray(value) ? value : String(value || "").split(","))
        .map((v) => cleanText(v, len))
        .filter(Boolean)
        .slice(0, max);

/* ----------------------------------------------------------- measurements */

export function normalizeMeasurementDefs(list, usedKeys = new Set()) {
    const defs = [];
    for (const raw of (Array.isArray(list) ? list : []).slice(0, 40)) {
        const label = cleanText(raw?.label, 80);
        if (!label) continue;
        let key = measureKey(raw?.key) || measureKey(label) || "m";
        while (usedKeys.has(key)) key = `${key}_2`;
        usedKeys.add(key);
        const def = {
            key,
            label,
            group: cleanText(raw?.group, 60),
            unit: cleanText(raw?.unit, 16),
            min: numOrNull(raw?.min),
            max: numOrNull(raw?.max),
            normalText: cleanText(raw?.normalText, 80),
            decimals: Math.round(numOrNull(raw?.decimals, { min: 0, max: 3 }) ?? 1),
        };
        if (raw?.calc && CALC_TYPES.includes(raw.calc.type)) {
            def.calc = {
                type: raw.calc.type,
                inputs: strList(raw.calc.inputs, { max: 6, len: 40 }).map(measureKey).filter(Boolean),
                coef: numOrNull(raw.calc.coef, { min: 0.1, max: 2 }) ?? 0.52,
            };
        }
        defs.push(def);
    }
    return defs;
}

/** Measurement keys keep their case (values are stored under them). */
export const measureKey = (value) =>
    String(value || "")
        .replace(/[^A-Za-z0-9_]+/g, "_")
        .replace(/^_+|_+$/g, "")
        .slice(0, 40);

/* --------------------------------------------------------------- sections */

/**
 * mode "template": section definitions (normal / default text).
 * mode "report":   sections of a report (html, values, scoring state too).
 */
export function normalizeSections(list, { mode = "template" } = {}) {
    if (!Array.isArray(list)) throw fail(400, "Sections are missing.");
    if (list.length > 40) throw fail(400, "A template can have at most 40 sections.");
    const keys = new Set();
    const measurementKeys = new Set();
    const sections = [];
    for (const raw of list) {
        const title = cleanText(raw?.title, 120);
        if (!title) throw fail(400, "Every section needs a title.");
        let key = slug(raw?.key || title, "section");
        while (keys.has(key)) key = `${key}-2`;
        keys.add(key);
        const kind = SECTION_KINDS.includes(raw?.kind) ? raw.kind : "text";
        const section = {
            key,
            title,
            role: SECTION_ROLES.includes(raw?.role) ? raw.role : "findings",
            kind,
            normalText: cleanClientHtml(raw?.normalText),
            printTitle: bool(raw?.printTitle, true),
            hideIfEmpty: bool(raw?.hideIfEmpty, true),
            required: bool(raw?.required, false),
            measurements: normalizeMeasurementDefs(raw?.measurements, measurementKeys),
            scoring: kind === "scoring" && SCORING_SYSTEMS.includes(raw?.scoring) ? raw.scoring : "",
            gender: ["M", "F"].includes(raw?.gender) ? raw.gender : "",
            obGroups: kind === "obstetric" ? strList(raw?.obGroups, { max: 12, len: 20 }).filter((g) => OB_GROUPS.includes(g)) : [],
        };
        if (kind === "scoring" && !section.scoring) throw fail(400, `Choose a scoring system for "${title}".`);
        if (mode === "template") {
            section.defaultText = cleanClientHtml(raw?.defaultText);
        } else {
            section.html = cleanClientHtml(raw?.html);
            if (typeof raw?.defaultText === "string") section.defaultText = cleanClientHtml(raw.defaultText);
            section.values = normalizeValues(raw?.values, section.measurements);
            section.scoringState = section.scoring ? normalizeScoringState(section.scoring, raw?.scoringState) : {};
        }
        sections.push(section);
    }
    // a computed field may use any measurement of the template (e.g. total
    // thyroid volume = right + left lobe); unknown inputs drop the formula
    for (const section of sections) {
        for (const def of section.measurements) {
            if (def.calc && (!def.calc.inputs.length || def.calc.inputs.some((k) => !measurementKeys.has(k) || k === def.key))) delete def.calc;
        }
    }
    if (sections.filter((s) => s.kind === "obstetric").length > 1) throw fail(400, "Only one obstetric section is allowed.");
    if (!sections.some((s) => s.role === "impression")) throw fail(400, "Add an Impression section (role: Impression).");
    return sections;
}

function normalizeValues(values, defs) {
    const out = {};
    const src = values && typeof values === "object" ? values : {};
    for (const def of defs) {
        const n = numOrNull(src[def.key], { min: -100000, max: 100000 });
        if (n !== null) out[def.key] = n;
    }
    return out;
}

const TIRADS_GROUPS = {
    composition: ["cystic", "spongiform", "mixed", "solid"],
    echogenicity: ["anechoic", "hyperiso", "hypo", "veryhypo"],
    shape: ["wider", "taller"],
    margin: ["smooth", "illdefined", "lobulated", "ete"],
};
const TIRADS_FOCI = ["none", "macro", "rim", "punctate"];
const BIRADS = ["0", "1", "2", "3", "4A", "4B", "4C", "5", "6"];
const ORADS = ["0", "1", "2", "3", "4", "5"];

function normalizeScoringState(system, raw) {
    const st = raw && typeof raw === "object" ? raw : {};
    if (system === "tirads") {
        const nodules = (Array.isArray(st.nodules) ? st.nodules : []).slice(0, 10).map((n) => {
            const out = { location: cleanText(n?.location, 60), sizeMm: numOrNull(n?.sizeMm, { min: 0, max: 200 }) };
            for (const [group, allowed] of Object.entries(TIRADS_GROUPS)) out[group] = allowed.includes(n?.[group]) ? n[group] : "";
            out.foci = strList(n?.foci, { max: 4, len: 12 }).filter((f) => TIRADS_FOCI.includes(f));
            return out;
        });
        return { nodules };
    }
    if (system === "birads") {
        return { category: BIRADS.includes(String(st.category)) ? String(st.category) : "", side: ["", "Right", "Left", "Bilateral"].includes(st.side) ? st.side : "" };
    }
    if (system === "orads") {
        return { category: ORADS.includes(String(st.category)) ? String(st.category) : "", side: ["", "Right", "Left", "Bilateral"].includes(st.side) ? st.side : "" };
    }
    return {};
}

/* -------------------------------------------------------------- template */

export function normalizeTemplatePayload(body) {
    const name = cleanText(body?.name, 120);
    if (!name) throw fail(400, "Template name is required.");
    const modality = RADIOLOGY_MODALITIES.includes(body?.modality) ? body.modality : null;
    if (!modality) throw fail(400, "Choose the modality (X-Ray, Ultrasound ...).");
    return {
        name,
        code: cleanText(body?.code, 30),
        modality,
        description: cleanText(body?.description, 300),
        viewOptions: strList(body?.viewOptions, { max: 20, len: 40 }),
        laterality: bool(body?.laterality),
        pcpndt: bool(body?.pcpndt),
        formFRequired: bool(body?.formFRequired),
        isActive: bool(body?.isActive, true),
        sections: normalizeSections(body?.sections, { mode: "template" }),
    };
}

/* ------------------------------------------------------------- obstetric */

const OB_NUMBER_FIELDS = {
    afiQ1: [0, 30], afiQ2: [0, 30], afiQ3: [0, 30], afiQ4: [0, 30], sdp: [0, 30],
    cervixLength: [0, 80], nt: [0, 15],
    uaPi: [0, 5], uaRi: [0, 1.5], uaSd: [0, 20], mcaPi: [0, 5], mcaPsv: [0, 150],
    utaPiRight: [0, 5], utaPiLeft: [0, 5],
};
const OB_TEXT_FIELDS = ["chorionicity", "gestationalSac", "yolkSac", "liquor", "placentaLocation", "placentaGrade", "placentaPrevia", "cordVessels", "internalOs", "nasalBone", "uaEdf", "dvWave"];
const FETUS_NUMBERS = { fhr: [0, 250], crl: [0, 120], msd: [0, 100], bpd: [0, 120], hc: [0, 400], ac: [0, 450], fl: [0, 90] };

export function normalizeObstetric(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const out = {
        lmp: isoDay(src.lmp),
        scanDate: isoDay(src.scanDate),
        lmpUnknown: bool(src.lmpUnknown),
        datingEdd: isoDay(src.datingEdd),
    };
    for (const [k, [min, max]] of Object.entries(OB_NUMBER_FIELDS)) out[k] = numOrNull(src[k], { min, max });
    for (const k of OB_TEXT_FIELDS) out[k] = cleanText(src[k], 120);
    const fetuses = (Array.isArray(src.fetuses) ? src.fetuses : [{}]).slice(0, 4).map((f) => {
        const fetus = {
            label: cleanText(f?.label, 30),
            cardiacActivity: ["present", "absent"].includes(f?.cardiacActivity) ? f.cardiacActivity : "",
            presentation: cleanText(f?.presentation, 60),
            movements: cleanText(f?.movements, 60),
        };
        for (const [k, [min, max]] of Object.entries(FETUS_NUMBERS)) fetus[k] = numOrNull(f?.[k], { min, max });
        return fetus;
    });
    out.fetuses = fetuses.length ? fetuses : [{ label: "" }];
    out.fetusCount = out.fetuses.length;
    if (out.lmp && out.scanDate && out.lmp > out.scanDate) throw fail(400, "LMP cannot be after the scan date.");
    return out;
}

/* ---------------------------------------------------------------- Form F */

const FORM_F_INDICATION_CODES = new Set(["i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii", "xiii", "xiv", "xv", "xvi", "xvii", "xviii", "xix", "xx", "xxi", "xxii", "xxiii"]);
const FORM_F_PROCEDURES = new Set(["ultrasound", "doppler", "other"]);

export function normalizeFormF(raw) {
    const src = raw && typeof raw === "object" ? raw : {};
    const count = (v) => {
        const n = numOrNull(v, { min: 0, max: 20 });
        return n === null ? null : Math.round(n);
    };
    return {
        serialNo: cleanText(src.serialNo, 30),
        patientName: cleanText(src.patientName, 120),
        patientAge: cleanText(src.patientAge, 30),
        livingChildren: count(src.livingChildren),
        livingSons: count(src.livingSons),
        sonsAges: cleanText(src.sonsAges, 80),
        livingDaughters: count(src.livingDaughters),
        daughtersAges: cleanText(src.daughtersAges, 80),
        relativeRelation: cleanText(src.relativeRelation, 30),
        relativeName: cleanText(src.relativeName, 120),
        address: cleanText(src.address, 300),
        contactNumber: cleanText(src.contactNumber, 30),
        referredBy: cleanText(src.referredBy, 200),
        selfReferred: bool(src.selfReferred),
        selfReferralBy: cleanText(src.selfReferralBy, 120),
        lmpOrWeeks: cleanText(src.lmpOrWeeks, 40),
        doctorName: cleanText(src.doctorName, 120),
        indications: strList(src.indications, { max: 23, len: 6 }).filter((c) => FORM_F_INDICATION_CODES.has(c)),
        indicationOther: cleanText(src.indicationOther, 200),
        procedures: strList(src.procedures, { max: 3, len: 12 }).filter((c) => FORM_F_PROCEDURES.has(c)),
        procedureOther: cleanText(src.procedureOther, 120),
        declarationDate: isoDay(src.declarationDate),
        procedureDate: isoDay(src.procedureDate),
        resultSummary: cleanText(src.resultSummary, 300),
        conveyedTo: cleanText(src.conveyedTo, 120),
        conveyedOn: isoDay(src.conveyedOn),
        mtpIndication: cleanText(src.mtpIndication, 200),
        thumbImpression: bool(src.thumbImpression),
        identifiedByName: cleanText(src.identifiedByName, 120),
        identifiedByDetails: cleanText(src.identifiedByDetails, 200),
        idProof: cleanText(src.idProof, 80),
    };
}

/** Missing Form F items (empty array = complete enough to sign). */
export function formFMissing(f = {}) {
    const missing = [];
    if (!f.patientName) missing.push("patient's name");
    if (!f.patientAge) missing.push("patient's age");
    if (f.livingChildren === null || f.livingChildren === undefined) missing.push("number of living children");
    if (!f.relativeName) missing.push("husband's / relative's name");
    if (!f.address) missing.push("address");
    if (!f.selfReferred && !f.referredBy) missing.push("referred by (or mark self-referral)");
    if (!f.lmpOrWeeks) missing.push("LMP / weeks of pregnancy");
    if (!f.doctorName) missing.push("doctor performing the procedure");
    if (!f.indications || !f.indications.length) missing.push("indication(s)");
    if (!f.procedures || !f.procedures.length) missing.push("procedure(s) carried out");
    if (!f.declarationDate) missing.push("date of the woman's declaration");
    if (!f.procedureDate) missing.push("date of the procedure");
    if (!f.resultSummary) missing.push("result (brief)");
    if (f.thumbImpression && !f.identifiedByName) missing.push("person identifying the thumb impression");
    return missing;
}

/* ---------------------------------------------------------------- phrase */

export function normalizePhrase(body) {
    const title = cleanText(body?.title, 80);
    if (!title) throw fail(400, "Phrase title is required.");
    const html = cleanClientHtml(body?.html);
    if (!html) throw fail(400, "Phrase text is required.");
    const shortcut = cleanText(body?.shortcut, 15).toLowerCase().replace(/^;+/, "");
    if (shortcut && !/^[a-z0-9-]{1,15}$/.test(shortcut)) throw fail(400, "Shortcut: letters, digits or '-' only (max 15).");
    const modality = [...RADIOLOGY_MODALITIES, "ANY"].includes(body?.modality) ? body.modality : "ANY";
    return {
        title,
        html,
        shortcut,
        modality,
        tag: cleanText(body?.tag, 40).toLowerCase(),
        order: Math.round(numOrNull(body?.order, { min: 0, max: 100000 }) ?? 0),
        isActive: bool(body?.isActive, true),
    };
}

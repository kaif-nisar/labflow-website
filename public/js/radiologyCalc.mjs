/* ==========================================================================
   Radiology calculations — one pure module for the server (PDF / validation),
   the report editor (live values) and the unit tests.

   Every formula below is a published, widely used standard. The software only
   CALCULATES; it never decides what a value means for the patient. Reference
   ranges are shown beside a value so the radiologist can judge it, and nothing
   here writes a diagnosis.

   Units: biometry is entered in millimetres (as ultrasound machines display
   it) and converted to centimetres where a formula was published in cm.
   ========================================================================== */

export const DAY_MS = 24 * 60 * 60 * 1000;

const num = (value) => {
    if (value === null || value === undefined || value === "") return null;
    const n = typeof value === "number" ? value : Number(String(value).replace(",", ".").trim());
    return Number.isFinite(n) ? n : null;
};
const positive = (value) => {
    const n = num(value);
    return n !== null && n > 0 ? n : null;
};
export const round = (value, decimals = 1) => {
    const n = num(value);
    if (n === null) return null;
    const f = 10 ** decimals;
    return Math.round(n * f) / f;
};

/* ------------------------------------------------------------------ volumes */

/**
 * Ellipsoid volume: L x W x H x coefficient (cm -> mL).
 * 0.52 (pi/6) is the standard prolate-ellipsoid coefficient used for the
 * prostate, bladder (PVR), ovary, uterus, testis and thyroid lobes
 * (e.g. Terris & Stamey, J Urol 1991 for prostate; Brunn et al. 1981 for
 * thyroid, which some centres replace with 0.479).
 * `unit` is the unit the three dimensions were entered in ("mm" or "cm").
 */
export function ellipsoidVolume(l, w, h, { coef = 0.52, unit = "cm" } = {}) {
    const a = positive(l);
    const b = positive(w);
    const c = positive(h);
    const k = positive(coef);
    if (a === null || b === null || c === null || k === null) return null;
    const toCm = unit === "mm" ? 0.1 : 1;
    return a * toCm * b * toCm * c * toCm * k;
}

/** Sum of the values that are present (AFI = four quadrant pockets). */
export function sumOf(values) {
    const list = (Array.isArray(values) ? values : []).map(num).filter((n) => n !== null);
    return list.length ? list.reduce((s, n) => s + n, 0) : null;
}

/** a / b (e.g. cerebro-placental ratio = MCA PI / UA PI). */
export function ratio(a, b) {
    const x = positive(a);
    const y = positive(b);
    return x !== null && y !== null ? x / y : null;
}

/* -------------------------------------------------------- gestational age */

/** Days -> { weeks, days, totalDays, label "12w 3d" }. */
export function splitGestation(totalDays) {
    const d = num(totalDays);
    if (d === null || d < 0) return null;
    const whole = Math.round(d);
    const weeks = Math.floor(whole / 7);
    const days = whole % 7;
    return { weeks, days, totalDays: whole, label: `${weeks}w ${days}d` };
}

/**
 * CRL -> gestational age.
 * Robinson HP, Fleming JE. A critical evaluation of sonar "crown-rump length"
 * measurements. Br J Obstet Gynaecol 1975;82:702-710.
 *   GA (days) = 8.052 * sqrt(CRL mm) + 23.73
 * Recommended for dating (BMUS / ISUOG); valid for CRL ~ 3 - 84 mm.
 */
export function gaFromCrl(crlMm) {
    const crl = positive(crlMm);
    if (crl === null) return null;
    return 8.052 * Math.sqrt(crl) + 23.73;
}
export const CRL_DATING_RANGE_MM = Object.freeze({ min: 3, max: 84 });

/**
 * Mean sac diameter -> gestational age (early pregnancy, before an embryo
 * is seen). Widely used approximation: GA (days) = MSD (mm) + 30.
 */
export function gaFromMsd(msdMm) {
    const msd = positive(msdMm);
    return msd === null ? null : msd + 30;
}

/*
 * Hadlock FP, Deter RL, Harrist RB, Park SK. Estimating fetal age:
 * computer-assisted analysis of multiple fetal growth parameters.
 * Radiology 1984;152:497-501. Inputs in cm, result in weeks.
 */
export const HADLOCK_GA = Object.freeze({
    bpd: (cm) => 9.54 + 1.482 * cm + 0.1676 * cm * cm,
    hc: (cm) => 8.96 + 0.54 * cm + 0.0003 * cm * cm * cm,
    ac: (cm) => 8.14 + 0.753 * cm + 0.0036 * cm * cm,
    fl: (cm) => 10.35 + 2.46 * cm + 0.17 * cm * cm,
});

/** GA (days) from one Hadlock parameter entered in mm. */
export function gaFromParameter(parameter, valueMm) {
    const fn = HADLOCK_GA[parameter];
    const mm = positive(valueMm);
    if (!fn || mm === null) return null;
    return fn(mm / 10) * 7;
}

/**
 * Composite GA (days). With all four parameters the published 4-parameter
 * regression is used:
 *   GA (wk) = 10.85 + 0.060 * HC * FL + 0.6700 * BPD + 0.1680 * AC
 * Otherwise the mean of the single-parameter ages that are available.
 */
export function compositeGa({ bpd, hc, ac, fl } = {}) {
    const B = positive(bpd);
    const H = positive(hc);
    const A = positive(ac);
    const F = positive(fl);
    if (B !== null && H !== null && A !== null && F !== null) {
        const b = B / 10;
        const h = H / 10;
        const a = A / 10;
        const f = F / 10;
        return { days: (10.85 + 0.06 * h * f + 0.67 * b + 0.168 * a) * 7, method: "Hadlock (BPD, HC, AC, FL)" };
    }
    const parts = [
        ["bpd", B], ["hc", H], ["ac", A], ["fl", F],
    ].filter(([, v]) => v !== null).map(([k, v]) => gaFromParameter(k, v));
    if (!parts.length) return null;
    return { days: parts.reduce((s, d) => s + d, 0) / parts.length, method: `Hadlock (mean of ${parts.length} parameter${parts.length > 1 ? "s" : ""})` };
}

/* ------------------------------------------------- estimated fetal weight */

/*
 * Hadlock FP, Harrist RB, Sharman RS, Deter RL, Park SK. Estimation of fetal
 * weight with the use of head, body, and femur measurements - a prospective
 * study. Am J Obstet Gynecol 1985;151:333-337. Inputs in cm, weight in grams.
 * The most complete formula the available parameters allow is used.
 */
export function efwHadlock({ bpd, hc, ac, fl } = {}) {
    const B = positive(bpd);
    const H = positive(hc);
    const A = positive(ac);
    const F = positive(fl);
    if (A === null || F === null) return null;
    const b = B === null ? null : B / 10;
    const h = H === null ? null : H / 10;
    const a = A / 10;
    const f = F / 10;
    let log10;
    let formula;
    if (b !== null && h !== null) {
        log10 = 1.3596 - 0.00386 * a * f + 0.0064 * h + 0.00061 * b * a + 0.0424 * a + 0.174 * f;
        formula = "Hadlock 4 (BPD, HC, AC, FL)";
    } else if (h !== null) {
        log10 = 1.326 - 0.00326 * a * f + 0.0107 * h + 0.0438 * a + 0.158 * f;
        formula = "Hadlock 3 (HC, AC, FL)";
    } else if (b !== null) {
        log10 = 1.335 - 0.0034 * a * f + 0.0316 * b + 0.0457 * a + 0.1623 * f;
        formula = "Hadlock 2 (BPD, AC, FL)";
    } else {
        log10 = 1.304 + 0.05281 * a + 0.1938 * f - 0.004 * a * f;
        formula = "Hadlock 1 (AC, FL)";
    }
    return { grams: 10 ** log10, formula };
}

/**
 * EFW centile against Hadlock's in-utero weight standard:
 * Hadlock FP, Harrist RB, Martinez-Poyer J. In utero analysis of fetal
 * growth: a sonographic weight standard. Radiology 1991;181:129-133.
 *   ln(mean weight g) = 0.578 + 0.332 * GA - 0.00354 * GA^2  (GA in weeks)
 *   SD = 12.7 % of the mean.
 * Needs the TRUE gestational age (LMP or an earlier dating scan): a centile
 * computed against the same biometry's own age would be meaningless.
 */
export function efwCentile(grams, gaDays) {
    const w = positive(grams);
    const ga = positive(gaDays);
    if (w === null || ga === null) return null;
    const weeks = ga / 7;
    if (weeks < 10 || weeks > 42) return null;
    const mean = Math.exp(0.578 + 0.332 * weeks - 0.00354 * weeks * weeks);
    const z = (w - mean) / (0.127 * mean);
    return { centile: normalCdf(z) * 100, z, expectedGrams: mean };
}

/** Standard normal CDF (Abramowitz & Stegun 26.2.17, |error| < 7.5e-8). */
export function normalCdf(z) {
    const t = 1 / (1 + 0.2316419 * Math.abs(z));
    const d = 0.3989422804014327 * Math.exp((-z * z) / 2);
    const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return z >= 0 ? 1 - p : p;
}

/* ------------------------------------------------------------- dates / EDD */

const toDate = (value) => {
    if (!value) return null;
    if (value instanceof Date) return Number.isFinite(value.getTime()) ? new Date(value.getTime()) : null;
    const s = String(value).trim();
    // yyyy-mm-dd is read as a calendar date (no timezone shift)
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
    if (iso) return new Date(Date.UTC(+iso[1], +iso[2] - 1, +iso[3]));
    const d = new Date(s);
    return Number.isFinite(d.getTime()) ? new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())) : null;
};
export const toIsoDate = (date) => (date ? new Date(date).toISOString().slice(0, 10) : "");
const addDays = (date, days) => new Date(date.getTime() + Math.round(days) * DAY_MS);

/** Naegele's rule: EDD = LMP + 280 days. GA by LMP on the scan date. */
export function datesFromLmp(lmp, scanDate) {
    const l = toDate(lmp);
    const s = toDate(scanDate);
    if (!l) return null;
    const edd = addDays(l, 280);
    const gaDays = s ? Math.round((s - l) / DAY_MS) : null;
    return { edd: toIsoDate(edd), gaDays: gaDays !== null && gaDays >= 0 && gaDays <= 315 ? gaDays : null };
}

/** EDD by scan: scan date + (280 - GA in days). */
export function eddFromScan(scanDate, gaDays) {
    const s = toDate(scanDate);
    const ga = num(gaDays);
    if (!s || ga === null) return "";
    return toIsoDate(addDays(s, 280 - ga));
}

/* ------------------------------------------------------- fetal Doppler etc */

/**
 * MCA peak systolic velocity, multiples of the median.
 * Mari G et al. Noninvasive diagnosis by Doppler ultrasonography of fetal
 * anemia due to maternal red-cell alloimmunization. NEJM 2000;342:9-14.
 *   median PSV (cm/s) = e^(2.31 + 0.046 * GA weeks); >= 1.5 MoM is the
 *   published threshold for suspected moderate/severe anaemia.
 */
export function mcaPsvMom(psv, gaDays) {
    const v = positive(psv);
    const ga = positive(gaDays);
    if (v === null || ga === null) return null;
    const weeks = ga / 7;
    if (weeks < 18 || weeks > 40) return null;
    return v / Math.exp(2.31 + 0.046 * weeks);
}

/* -------------------------------------------------- reference annotations */

/**
 * Neutral reference notes for obstetric values (shown next to the value,
 * never written into the impression automatically).
 */
export const OB_REFERENCES = Object.freeze({
    afi: { low: 5, high: 24, unit: "cm", note: "AFI 5 - 24 cm (ACOG); <= 5 oligohydramnios range, >= 24 polyhydramnios range" },
    sdp: { low: 2, high: 8, unit: "cm", note: "Single deepest pocket 2 - 8 cm" },
    fhr: { low: 110, high: 160, unit: "bpm", fromDays: 14 * 7, note: "FHR 110 - 160 bpm (from 14 weeks)" },
    cpr: { low: 1.08, unit: "", note: "CPR < 1.08 is commonly taken as abnormal (Baschat & Gembruch 2003); prefer gestation-specific centiles" },
    nt: { high: 3.5, unit: "mm", note: "NT valid at CRL 45 - 84 mm; >= 3.5 mm is above the 99th centile (FMF)" },
    cervix: { low: 25, unit: "mm", note: "Cervical length < 25 mm before 24 weeks is short" },
    mcaPsvMom: { high: 1.5, unit: "MoM", note: ">= 1.5 MoM suggests fetal anaemia (Mari 2000)" },
});

/**
 * Flags a value against { low, high } -> "low" | "high" | "" (never a
 * diagnosis, just which side of a published limit the number is on).
 */
export function flagAgainst(value, ref = {}) {
    const n = num(value);
    if (n === null || !ref) return "";
    if (ref.low !== undefined && ref.low !== null && n < ref.low) return "low";
    if (ref.high !== undefined && ref.high !== null && n >= ref.high) return "high";
    return "";
}

/** Flags a measurement against its template range { min, max } (inclusive). */
export function flagRange(value, min, max) {
    const n = num(value);
    if (n === null) return "";
    const lo = num(min);
    const hi = num(max);
    if (lo !== null && n < lo) return "low";
    if (hi !== null && n > hi) return "high";
    return "";
}

/* ------------------------------------------------- one fetus, all at once */

/**
 * Everything the obstetric block shows for one fetus.
 * fetus: { crl, msd, bpd, hc, ac, fl, fhr } (mm / bpm)
 * ctx:   { lmp, scanDate, referenceGaDays } — referenceGaDays is the true
 *        age (from LMP or an earlier dating scan), used only for centiles.
 */
export function computeFetus(fetus = {}, ctx = {}) {
    const out = { parameters: {}, ga: null, gaMethod: "", efw: null, efwFormula: "", efwCentile: null, eddByScan: "" };

    for (const key of ["bpd", "hc", "ac", "fl"]) {
        const days = gaFromParameter(key, fetus[key]);
        out.parameters[key] = days === null ? null : splitGestation(days);
    }

    const crlDays = gaFromCrl(fetus.crl);
    const msdDays = gaFromMsd(fetus.msd);
    if (crlDays !== null) {
        out.parameters.crl = splitGestation(crlDays);
        out.ga = splitGestation(crlDays);
        out.gaMethod = "CRL (Robinson 1975)";
        const crl = positive(fetus.crl);
        out.crlOutOfRange = crl < CRL_DATING_RANGE_MM.min || crl > CRL_DATING_RANGE_MM.max;
    } else {
        const composite = compositeGa(fetus);
        if (composite) {
            out.ga = splitGestation(composite.days);
            out.gaMethod = composite.method;
        } else if (msdDays !== null) {
            out.parameters.msd = splitGestation(msdDays);
            out.ga = splitGestation(msdDays);
            out.gaMethod = "Mean sac diameter (MSD + 30 days)";
        }
    }
    if (msdDays !== null && !out.parameters.msd) out.parameters.msd = splitGestation(msdDays);

    const efw = efwHadlock(fetus);
    if (efw) {
        out.efw = Math.round(efw.grams);
        out.efwFormula = efw.formula;
        const refDays = num(ctx.referenceGaDays);
        const centile = refDays !== null ? efwCentile(efw.grams, refDays) : null;
        out.efwCentile = centile ? Math.round(centile.centile) : null;
    }
    if (out.ga && ctx.scanDate) {
        out.eddByScan = eddFromScan(ctx.scanDate, out.ga.totalDays);
    }
    out.fhrFlag = (() => {
        const ref = OB_REFERENCES.fhr;
        if (!out.ga || out.ga.totalDays < ref.fromDays) return "";
        return flagAgainst(fetus.fhr, ref);
    })();
    return out;
}

/**
 * Whole obstetric block: dates, every fetus, liquor and Doppler.
 * ob: { lmp, scanDate, fetuses: [...], afiQ1..afiQ4, sdp, uaPi, mcaPi, mcaPsv, nt, cervixLength }
 */
export function computeObstetric(ob = {}) {
    const lmpDates = datesFromLmp(ob.lmp, ob.scanDate);
    const referenceGaDays = num(ob.referenceGaDays) ?? lmpDates?.gaDays ?? null;
    const fetuses = (Array.isArray(ob.fetuses) ? ob.fetuses : []).map((f) =>
        computeFetus(f, { scanDate: ob.scanDate, referenceGaDays })
    );
    const afi = sumOf([ob.afiQ1, ob.afiQ2, ob.afiQ3, ob.afiQ4]);
    const cpr = ratio(ob.mcaPi, ob.uaPi);
    const firstGa = fetuses.find((f) => f.ga)?.ga || null;
    const momGaDays = referenceGaDays ?? firstGa?.totalDays ?? null;
    const mom = mcaPsvMom(ob.mcaPsv, momGaDays);
    return {
        gaByLmp: lmpDates?.gaDays !== null && lmpDates?.gaDays !== undefined ? splitGestation(lmpDates.gaDays) : null,
        eddByLmp: lmpDates?.edd || "",
        fetuses,
        afi: afi === null ? null : round(afi, 1),
        afiFlag: flagAgainst(afi, OB_REFERENCES.afi),
        sdpFlag: flagAgainst(ob.sdp, OB_REFERENCES.sdp),
        cpr: cpr === null ? null : round(cpr, 2),
        cprFlag: cpr === null ? "" : (cpr < OB_REFERENCES.cpr.low ? "low" : ""),
        mcaPsvMom: mom === null ? null : round(mom, 2),
        mcaPsvMomFlag: flagAgainst(mom, OB_REFERENCES.mcaPsvMom),
        ntFlag: flagAgainst(ob.nt, OB_REFERENCES.nt),
        cervixFlag: flagAgainst(ob.cervixLength, OB_REFERENCES.cervix),
    };
}

/* ------------------------------------------------ template measurement calc */

/**
 * Computed measurement fields of a template section.
 * defs:   [{ key, unit, calc: { type: "ellipsoid"|"sum"|"ratio", inputs: [keys], coef } }]
 * values: { key: value }
 * Returns { key: number } for every computed field that could be evaluated.
 */
export function computeMeasurements(defs = [], values = {}) {
    const byKey = new Map((Array.isArray(defs) ? defs : []).map((d) => [d.key, d]));
    const out = {};
    for (const def of byKey.values()) {
        const calc = def?.calc;
        if (!calc || !calc.type) continue;
        const inputs = Array.isArray(calc.inputs) ? calc.inputs : [];
        const read = (k) => (Object.prototype.hasOwnProperty.call(out, k) ? out[k] : values?.[k]);
        let result = null;
        if (calc.type === "ellipsoid" && inputs.length === 3) {
            const unit = byKey.get(inputs[0])?.unit === "mm" ? "mm" : "cm";
            result = ellipsoidVolume(read(inputs[0]), read(inputs[1]), read(inputs[2]), { coef: num(calc.coef) ?? 0.52, unit });
        } else if (calc.type === "sum") {
            result = sumOf(inputs.map(read));
        } else if (calc.type === "ratio" && inputs.length === 2) {
            result = ratio(read(inputs[0]), read(inputs[1]));
        }
        if (result !== null) out[def.key] = round(result, def.decimals ?? (calc.type === "ratio" ? 2 : 1));
    }
    return out;
}

/* ------------------------------------------------------- scoring systems */

/*
 * ACR TI-RADS: Tessler FN et al. ACR Thyroid Imaging, Reporting and Data
 * System (TI-RADS): White Paper of the ACR TI-RADS Committee.
 * J Am Coll Radiol 2017;14:587-595.
 */
export const TIRADS_FEATURES = Object.freeze({
    composition: [
        { value: "cystic", label: "Cystic or almost completely cystic", points: 0 },
        { value: "spongiform", label: "Spongiform", points: 0 },
        { value: "mixed", label: "Mixed cystic and solid", points: 1 },
        { value: "solid", label: "Solid or almost completely solid", points: 2 },
    ],
    echogenicity: [
        { value: "anechoic", label: "Anechoic", points: 0 },
        { value: "hyperiso", label: "Hyperechoic or isoechoic", points: 1 },
        { value: "hypo", label: "Hypoechoic", points: 2 },
        { value: "veryhypo", label: "Very hypoechoic", points: 3 },
    ],
    shape: [
        { value: "wider", label: "Wider-than-tall", points: 0 },
        { value: "taller", label: "Taller-than-wide", points: 3 },
    ],
    margin: [
        { value: "smooth", label: "Smooth", points: 0 },
        { value: "illdefined", label: "Ill-defined", points: 0 },
        { value: "lobulated", label: "Lobulated or irregular", points: 2 },
        { value: "ete", label: "Extra-thyroidal extension", points: 3 },
    ],
    foci: [
        { value: "none", label: "None or large comet-tail artifacts", points: 0 },
        { value: "macro", label: "Macrocalcifications", points: 1 },
        { value: "rim", label: "Peripheral (rim) calcifications", points: 2 },
        { value: "punctate", label: "Punctate echogenic foci", points: 3 },
    ],
});

const TIRADS_LEVELS = [
    { level: 1, label: "TR1 - Benign", fna: null, follow: null },
    { level: 2, label: "TR2 - Not suspicious", fna: null, follow: null },
    { level: 3, label: "TR3 - Mildly suspicious", fna: 25, follow: 15 },
    { level: 4, label: "TR4 - Moderately suspicious", fna: 15, follow: 10 },
    { level: 5, label: "TR5 - Highly suspicious", fna: 10, follow: 5 },
];

/**
 * selection: { composition, echogenicity, shape, margin, foci: [values], sizeMm }
 * Echogenic foci are additive (several may apply). A total of 1 point cannot
 * occur in practice (any nodule that is not 0 scores >= 2) and is grouped with TR1.
 */
export function scoreTirads(selection = {}) {
    const pick = (group, value) => TIRADS_FEATURES[group].find((o) => o.value === value) || null;
    const missing = ["composition", "echogenicity", "shape", "margin"].filter((g) => !pick(g, selection[g]));
    let points = 0;
    for (const g of ["composition", "echogenicity", "shape", "margin"]) points += pick(g, selection[g])?.points || 0;
    const foci = (Array.isArray(selection.foci) ? selection.foci : [selection.foci]).filter(Boolean);
    for (const f of new Set(foci)) points += pick("foci", f)?.points || 0;

    const level = points >= 7 ? 5 : points >= 4 ? 4 : points === 3 ? 3 : points === 2 ? 2 : 1;
    const info = TIRADS_LEVELS[level - 1];
    const size = positive(selection.sizeMm);
    let recommendation = "No FNA.";
    if (info.fna !== null) {
        if (size !== null && size >= info.fna) recommendation = `FNA recommended (size >= ${info.fna / 10} cm).`;
        else if (size !== null && size >= info.follow) recommendation = `Follow-up ultrasound recommended (size >= ${info.follow / 10} cm); FNA if >= ${info.fna / 10} cm.`;
        else if (size !== null) recommendation = `Below follow-up size threshold (${info.follow / 10} cm).`;
        else recommendation = `FNA if >= ${info.fna / 10} cm; follow-up if >= ${info.follow / 10} cm.`;
    }
    return { points, level, label: info.label, recommendation, complete: missing.length === 0, missing };
}

/** ACR BI-RADS (Atlas 5th ed., 2013) assessment categories for ultrasound. */
export const BIRADS_CATEGORIES = Object.freeze([
    { value: "0", label: "BI-RADS 0 - Incomplete", text: "BI-RADS 0: Incomplete - additional imaging evaluation and/or comparison with prior examinations is needed." },
    { value: "1", label: "BI-RADS 1 - Negative", text: "BI-RADS 1: Negative. Routine screening as per age." },
    { value: "2", label: "BI-RADS 2 - Benign", text: "BI-RADS 2: Benign finding(s). Routine screening as per age." },
    { value: "3", label: "BI-RADS 3 - Probably benign", text: "BI-RADS 3: Probably benign (<= 2% likelihood of malignancy). Short-interval (6-month) follow-up is suggested." },
    { value: "4A", label: "BI-RADS 4A - Low suspicion", text: "BI-RADS 4A: Low suspicion for malignancy (> 2% to <= 10%). Tissue diagnosis is suggested." },
    { value: "4B", label: "BI-RADS 4B - Moderate suspicion", text: "BI-RADS 4B: Moderate suspicion for malignancy (> 10% to <= 50%). Tissue diagnosis is suggested." },
    { value: "4C", label: "BI-RADS 4C - High suspicion", text: "BI-RADS 4C: High suspicion for malignancy (> 50% to < 95%). Tissue diagnosis is suggested." },
    { value: "5", label: "BI-RADS 5 - Highly suggestive of malignancy", text: "BI-RADS 5: Highly suggestive of malignancy (>= 95%). Tissue diagnosis is suggested." },
    { value: "6", label: "BI-RADS 6 - Known biopsy-proven malignancy", text: "BI-RADS 6: Known biopsy-proven malignancy. Surgical excision when clinically appropriate." },
]);

/**
 * ACR O-RADS US risk stratification (v2019, Andreotti RF et al., Radiology
 * 2020;294:168-185; v2022 governance update keeps the categories).
 */
export const ORADS_CATEGORIES = Object.freeze([
    { value: "0", label: "O-RADS 0 - Incomplete evaluation", text: "O-RADS US 0: Incomplete evaluation. Repeat ultrasound or alternative imaging is suggested." },
    { value: "1", label: "O-RADS 1 - Normal ovary", text: "O-RADS US 1: Normal premenopausal ovary (physiological category). No further management required." },
    { value: "2", label: "O-RADS 2 - Almost certainly benign (< 1%)", text: "O-RADS US 2: Almost certainly benign (< 1% risk of malignancy)." },
    { value: "3", label: "O-RADS 3 - Low risk (1 to < 10%)", text: "O-RADS US 3: Low risk of malignancy (1% to < 10%). Management by a gynaecologist; MRI may be considered." },
    { value: "4", label: "O-RADS 4 - Intermediate risk (10 to < 50%)", text: "O-RADS US 4: Intermediate risk of malignancy (10% to < 50%). Gynaecologist with gyn-oncologist consultation, or MRI, is suggested." },
    { value: "5", label: "O-RADS 5 - High risk (>= 50%)", text: "O-RADS US 5: High risk of malignancy (>= 50%). Referral to a gynaecologic oncologist is suggested." },
]);

/** Suggested impression sentence for a scoring widget (inserted only on click). */
export function scoringImpression(system, state = {}) {
    if (system === "birads") return BIRADS_CATEGORIES.find((c) => c.value === String(state.category))?.text || "";
    if (system === "orads") return ORADS_CATEGORIES.find((c) => c.value === String(state.category))?.text || "";
    if (system === "tirads") {
        const r = scoreTirads(state);
        if (!r.complete) return "";
        const where = String(state.location || "").trim();
        const size = positive(state.sizeMm);
        const nodule = [where ? `${where} thyroid nodule` : "Thyroid nodule", size !== null ? `measuring ${round(size / 10, 1)} cm` : ""].filter(Boolean).join(" ");
        return `${nodule}: ACR TI-RADS ${r.label} (${r.points} point${r.points === 1 ? "" : "s"}). ${r.recommendation}`;
    }
    return "";
}

/* ------------------------------------------------------------ PCPNDT guard */

/**
 * Words that would reveal the sex of a fetus. Obstetric / pregnancy reports
 * are refused (draft save warns, finalize blocks) while any of them appears
 * in the report text - the PC&PNDT Act forbids communicating fetal sex in
 * any manner. The fixed declaration line is printed from settings and is
 * not part of the scanned text.
 */
const FETAL_SEX_PATTERNS = [
    /\b(?:male|female)\s+(?:fetus|foetus|fetuses|foetuses|baby|babies|child|infant|gender|sex)\b/i,
    /\b(?:fetus|foetus|baby)\s+(?:is|appears|looks)\s+(?:a\s+)?(?:male|female|boy|girl)\b/i,
    /\bbaby\s+(?:boy|girl)\b/i,
    /\b(?:its|it's|it\s+is)\s+a\s+(?:boy|girl)\b/i,
    /\b(?:fetal|foetal)\s+(?:sex|gender|genitalia|genitals)\b/i,
    /\b(?:sex|gender)\s+of\s+(?:the\s+)?(?:fetus|foetus|baby|child)\b/i,
    /\b(?:penis|scrotum|scrotal\s+sac|labia|phallus|testes\s+descended)\b/i,
    // "beta" / "beti" are left out on purpose: "beta hCG" is routine in early-pregnancy reports.
    /\b(?:ladka|ladki)\b/i,
    /\b(?:लड़का|लड़की|बेटा|बेटी)/,
];

export function findFetalSexTerms(text = "") {
    const plain = String(text || "").replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ");
    const hits = [];
    for (const re of FETAL_SEX_PATTERNS) {
        const m = re.exec(plain);
        if (m) hits.push(m[0]);
    }
    return [...new Set(hits)];
}

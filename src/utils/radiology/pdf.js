/* ==========================================================================
   Radiology report / Form F / register -> PDF
   --------------------------------------------------------------------------
   Same engine as the pathology reports: Puppeteer renders the HTML offline
   (local /uploads assets become file:// URLs), the lab's letterhead is laid
   under every page with addBackgroundToPdf, and the lab-wide header / footer
   space (defaultpdfsetting.headermargin / footermargin, in cm) is kept free
   for the pre-printed letterhead.

   Patient details repeat in the page header, page numbers and the
   disclaimer sit in the page footer, and blocks that must not be split
   (measurement rows, images, the signature) avoid page breaks.

   The PDF is rendered from the saved report only: what was signed is what
   prints. Obstetric values come from obstetric.computed, stored at save.
   ========================================================================== */
import { defaultpdfsetting } from "../../models/defaultpdfsettings.model.js";
import { launchPdfBrowser, resolveUsableBackgroundImageUrl } from "../../controllers/pdfgenerator.controller.js";
import { addBackgroundToPdf } from "../pdfBackground.js";
import { loadOfflineHtmlIntoPage } from "../pdfOfflineAssets.js";
import { ABNORMAL_COLOR, escapeHtml, htmlToText, withoutSalutation } from "./sanitize.js";
import { MODALITY_LABELS } from "../../models/radiology.model.js";

const esc = escapeHtml;
const CM_TO_PX = 37.795;
const TZ = "Asia/Kolkata";

const FONT_STACKS = {
    Arial: '"Arial", "Helvetica", sans-serif',
    "Segoe UI": '"Segoe UI", Tahoma, Geneva, Verdana, sans-serif',
    Calibri: 'Calibri, "Segoe UI", sans-serif',
    Verdana: "Verdana, Geneva, sans-serif",
    Tahoma: "Tahoma, Geneva, sans-serif",
    Georgia: 'Georgia, "Times New Roman", serif',
    "Times New Roman": '"Times New Roman", Times, serif',
};

const num = (v) => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
};

export const formatDate = (value, withTime = false) => {
    if (!value) return "";
    const d = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(d.getTime())) return String(value);
    const opts = { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" };
    if (withTime) Object.assign(opts, { hour: "2-digit", minute: "2-digit", hour12: true });
    return d.toLocaleString("en-IN", opts).replace(/\//g, "-").replace(",", "");
};

/** "yyyy-mm-dd" (stored obstetric / Form F dates) -> "dd-mm-yyyy". */
export const formatIsoDay = (iso) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
    return m ? `${m[3]}-${m[2]}-${m[1]}` : String(iso || "");
};

const titleCase = (value) =>
    String(value || "")
        .toLowerCase()
        .replace(/\b([a-z])/g, (c) => c.toUpperCase());

const fmtNum = (value, decimals = 1) => {
    const n = num(value);
    if (n === null) return "";
    const d = Math.max(0, Math.min(3, Number(decimals) || 0));
    return Number(n.toFixed(d)).toString();
};

const gaText = (ga) => (ga && ga.weeks !== undefined ? `${ga.weeks} wk ${ga.days} d` : "");

/* ----------------------------------------------------------- lab settings */

export async function loadPrintSetup(tenantId) {
    const pdfPrefs = tenantId
        ? await defaultpdfsetting.findOne({ tenantId }).select("headermargin footermargin selectedFontFamily").lean().catch(() => null)
        : null;
    const headerCm = Math.max(0, Math.min(12, num(pdfPrefs?.headermargin) ?? 2.8));
    const footerCm = Math.max(0, Math.min(8, num(pdfPrefs?.footermargin) ?? 1));
    const fontStack = FONT_STACKS[pdfPrefs?.selectedFontFamily] || FONT_STACKS.Arial;
    return { headerCm, footerCm, fontStack };
}

/* --------------------------------------------------------------- pieces */

function measurementRows(section, { showReference }) {
    const values = section.values || {};
    const rows = [];
    for (const def of section.measurements || []) {
        const v = num(values[def.key]);
        if (v === null) continue;
        const lo = num(def.min);
        const hi = num(def.max);
        const out = lo !== null && v < lo ? "low" : hi !== null && v > hi ? "high" : "";
        // no reference text: print the range the value was checked against,
        // so a value in bold (out of range) is explained on paper
        const range = lo !== null && hi !== null ? `${lo} - ${hi}` : hi !== null ? `up to ${hi}` : lo !== null ? `${lo} or more` : "";
        rows.push({
            key: def.key,
            calc: def.calc || null,
            group: def.group || "",
            label: def.label,
            value: fmtNum(v, def.decimals ?? 1),
            unit: def.unit || "",
            ref: showReference ? def.normalText || range : "",
            out,
        });
    }
    return rows;
}

function renderMeasurementTable(rows, { showReference, compact }) {
    if (!rows.length) return "";
    if (compact) {
        // a short inline list under an organ's text
        return `<p class="rr-meas-inline">${rows
            .map((r) => `${esc(r.label)}: <span class="${r.out ? "rr-out" : ""}">${esc(r.value)}${r.unit ? ` ${esc(r.unit)}` : ""}</span>${r.ref ? ` <span class="rr-ref">(ref ${esc(r.ref)})</span>` : ""}`)
            .join("; ")}</p>`;
    }
    const head = `<tr><th>Parameter</th><th>Value</th><th>Unit</th>${showReference ? "<th>Reference</th>" : ""}</tr>`;
    const body = rows
        .map((r) => `<tr><td>${esc(r.label)}</td><td class="${r.out ? "rr-out" : ""}">${esc(r.value)}</td><td>${esc(r.unit)}</td>${showReference ? `<td class="rr-ref">${esc(r.ref)}</td>` : ""}</tr>`)
        .join("");
    return `<table class="rr-table rr-meas"><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

/* ---------------------------------------------------- styled layout (2) */

// main: headings and labels, soft: backgrounds, line: borders. Every signal
// also works without colour (bold, border, "above range"), for B/W printers.
const REPORT_THEMES = Object.freeze({
    blue: { main: "#1e4e8c", soft: "#eaf1fa", line: "#b9cde8" },
    teal: { main: "#0f5e63", soft: "#e6f4f4", line: "#aed6d7" },
    green: { main: "#21603a", soft: "#eaf5ee", line: "#b5d8c2" },
    maroon: { main: "#7a1f3d", soft: "#faedf1", line: "#e3bccb" },
    gray: { main: "#222222", soft: "#f2f2f2", line: "#bdbdbd", abn: "#000000", abnSoft: "#dedede" },
});
export const themeOf = (settings) => REPORT_THEMES[settings?.reportTheme] || REPORT_THEMES.blue;

const CHIP_MAX = 6; // more values than this print as a table
const outWord = (r) => (r.out === "high" ? "\u2191 above range" : "\u2193 below range");

/** Measurements of an organ as small labelled boxes; three dimensions + volume become one "Size". */
function measurementChips(rows, title = "") {
    const byKey = new Map(rows.map((r) => [r.key, r]));
    const used = new Set();
    const unit = (r) => (r.unit ? ` ${esc(r.unit)}` : "");
    // under "Right kidney" the label "Right kidney length" is just "Length"
    const short = (label) => {
        const side = /^(right|left) /i.exec(title)?.[0].toLowerCase();
        const has = (prefix) => prefix && label.toLowerCase().startsWith(prefix);
        const rest = has(`${title.toLowerCase()} `) ? label.slice(title.length + 1).trim() : has(side) ? label.slice(side.length).trim() : label;
        return rest ? rest[0].toUpperCase() + rest.slice(1) : label;
    };
    const chip = (label, value, r) => `<span class="rr-chip${r.out ? " is-out" : ""}">${label ? `${esc(label)}: ` : ""}<b>${value}</b>${r.out ? ` <b>${outWord(r)}</b>` : ""}${r.ref ? ` <span class="rr-ref">(ref ${esc(r.ref).replace(/&lt;=/g, "\u2264").replace(/&gt;=/g, "\u2265")})</span>` : ""}</span>`;
    const items = [];
    for (const r of rows) {
        const dims = r.calc?.type === "ellipsoid" ? (r.calc.inputs || []).map((k) => byKey.get(k)).filter(Boolean) : [];
        if (dims.length !== 3 || dims.some((d) => d.unit !== dims[0].unit || d.out || used.has(d.key))) continue;
        for (const d of dims) used.add(d.key);
        used.add(r.key);
        const name = r.label.replace(/\s*volume$/i, "").trim();
        const label = !name || name.toLowerCase() === title.toLowerCase() ? "Size" : `${name} size`;
        items.push({ at: rows.indexOf(dims[0]), html: chip(label, `${dims.map((d) => esc(d.value)).join(" x ")}${unit(dims[0])}, volume ${esc(r.value)}${unit(r)}`, r) });
    }
    rows.forEach((r, at) => {
        if (!used.has(r.key)) items.push({ at, html: chip(r.label === title ? "" : short(r.label), `${esc(r.value)}${unit(r)}`, r) });
    });
    return `<div class="rr-chips">${items.sort((x, y) => x.at - y.at).map((i) => i.html).join("")}</div>`;
}

/** ___ blanks stand out on a draft (a report with blanks cannot be signed). */
const markBlanks = (html) => String(html || "").replace(/_{3,}/g, (x) => `<span class="rr-blank">${x}</span>`);

/** One organ: name on the left, text and measurements on the right. */
function organRow(section, { showReference }) {
    const rows = measurementRows(section, { showReference });
    const abnormal = rows.some((r) => r.out) || section.html?.includes(ABNORMAL_COLOR);
    const values = rows.length > CHIP_MAX ? renderMeasurementTable(rows, { showReference, compact: false }) : rows.length ? measurementChips(rows, section.title) : "";
    return `<tr class="${abnormal ? "is-abn" : ""}"><th>${esc(section.title)}</th><td><div class="rr-html">${markBlanks(section.html)}</div>${values}</td></tr>`;
}

function styledCss(theme, fontSize) {
    const { main, soft, line, abn = ABNORMAL_COLOR, abnSoft = "#fdecec" } = theme;
    return `
        .rr-v2 { line-height: 1.42; }
        .rr-v2 .rr-title { background: ${main}; color: #fff; text-decoration: none; padding: 6px 10px; border-radius: 4px; font-size: ${fontSize + 3}px; letter-spacing: .06em; margin: 0 0 6px; }
        .rr-v2 .rr-h { color: ${main}; background: ${soft}; border-left: 4px solid ${main}; padding: 3px 8px; letter-spacing: .05em; margin: 8px 0 4px; }
        .rr-v2 .rr-sec > .rr-html, .rr-v2 .rr-sec > .rr-facts { padding: 0 2px 0 12px; }
        .rr-v2 .rr-organs { width: 100%; border-collapse: collapse; margin: 0 0 6px; border: 1px solid ${line}; }
        .rr-v2 .rr-organs > tbody > tr { break-inside: avoid; page-break-inside: avoid; }
        .rr-v2 .rr-organs > tbody > tr > th { width: 21%; text-align: left; vertical-align: top; color: ${main}; background: ${soft}; font-weight: 700; padding: 4px 8px; border: 1px solid ${line}; }
        .rr-v2 .rr-organs > tbody > tr > td { vertical-align: top; padding: 4px 8px; border: 1px solid ${line}; }
        .rr-v2 .rr-organs > tbody > tr.is-abn > th { border-left: 5px solid ${abn}; color: ${abn}; }
        .rr-v2 .rr-html p { margin: 0 0 2px; }
        .rr-v2 .rr-chips { margin: 3px 0 1px; }
        .rr-v2 .rr-chip { display: inline-block; border: 1px solid ${line}; border-radius: 4px; background: #fff; padding: 1px 7px; margin: 1px 5px 2px 0; font-size: ${fontSize - 1}px; }
        .rr-v2 .rr-chip.is-out, .rr-v2 .rr-table td.rr-out { border: 1.5px solid ${abn}; background: ${abnSoft}; color: ${abn}; }
        .rr-v2 .rr-blank { background: #fde047; color: #7c2d12; font-weight: 700; padding: 0 3px; border: 1px dashed #92400e; }
        .rr-v2 .rr-table thead th, .rr-v2 .rr-html thead th { background: ${soft}; color: ${main}; }
        .rr-v2 .rr-table th, .rr-v2 .rr-table td, .rr-v2 .rr-html th, .rr-v2 .rr-html td { border-color: ${line}; }
        .rr-v2 .rr-kv th { background: ${soft}; }
        .rr-v2 .rr-html [style*="${ABNORMAL_COLOR}"] { font-weight: 700; border-bottom: 1.5px solid ${abn};${theme.abn ? ` color: ${abn} !important; background-color: ${abnSoft} !important;` : ""} }
        .rr-v2 .rr-impression { border: 1.5px solid ${main}; border-radius: 4px; background: ${soft}; padding: 0 0 5px; margin: 10px 0 8px; break-inside: avoid; page-break-inside: avoid; }
        .rr-v2 .rr-impression .rr-h { background: ${main}; color: #fff; border-left: 0; margin: 0 0 5px; }
        .rr-v2 .rr-role-advice .rr-html { font-style: italic; }
        .rr-v2 .rr-signature { border-top: 1px solid ${line}; padding-top: 6px; }
    `;
}

const flagMark = (flag) => (flag === "high" ? " (above range)" : flag === "low" ? " (below range)" : "");

function renderObstetric(report, section) {
    const ob = report.obstetric || {};
    const c = ob.computed || {};
    const groups = new Set(section.obGroups && section.obGroups.length ? section.obGroups : ["dating", "biometry", "fetal", "liquor", "placenta"]);
    const parts = [];

    if (groups.has("dating")) {
        const rows = [];
        if (ob.lmp) rows.push(["LMP", formatIsoDay(ob.lmp)]);
        if (c.gaByLmp) rows.push(["Gestational age by LMP", gaText(c.gaByLmp)]);
        if (c.eddByLmp) rows.push(["EDD by LMP (Naegele)", formatIsoDay(c.eddByLmp)]);
        if (ob.lmpUnknown) rows.push(["LMP", "Not known"]);
        const f0 = (c.fetuses || [])[0];
        if (f0?.ga) rows.push([`Gestational age by scan (${esc(f0.gaMethod || "")})`, gaText(f0.ga)]);
        if (f0?.eddByScan) rows.push(["EDD by scan", formatIsoDay(f0.eddByScan)]);
        if (ob.datingEdd) rows.push(["EDD by earlier dating scan", formatIsoDay(ob.datingEdd)]);
        if (rows.length) {
            parts.push(`<table class="rr-table rr-kv"><tbody>${rows.map(([k, v]) => `<tr><th>${k}</th><td>${esc(v)}</td></tr>`).join("")}</tbody></table>`);
        }
    }

    const fetuses = Array.isArray(ob.fetuses) ? ob.fetuses : [];
    const many = fetuses.length > 1;
    if (many || ob.chorionicity) {
        parts.push(`<p><strong>${fetuses.length > 1 ? `Multiple pregnancy: ${fetuses.length} fetuses` : "Singleton pregnancy"}</strong>${ob.chorionicity ? ` - ${esc(ob.chorionicity)}` : ""}</p>`);
    }

    fetuses.forEach((fetus, i) => {
        const fc = (c.fetuses || [])[i] || {};
        const label = many ? `<h4 class="rr-sub">${esc(fetus.label || `Fetus ${String.fromCharCode(65 + i)}`)}</h4>` : "";
        const rows = [];
        const add = (name, mm, gaKey) => {
            if (num(mm) === null) return;
            rows.push(`<tr><td>${name}</td><td>${fmtNum(mm, 1)} mm</td><td>${gaText(fc.parameters?.[gaKey])}</td></tr>`);
        };
        if (groups.has("early") || groups.has("nt")) {
            add("Mean sac diameter (MSD)", fetus.msd, "msd");
            add("Crown-rump length (CRL)", fetus.crl, "crl");
        }
        if (groups.has("biometry")) {
            add("Biparietal diameter (BPD)", fetus.bpd, "bpd");
            add("Head circumference (HC)", fetus.hc, "hc");
            add("Abdominal circumference (AC)", fetus.ac, "ac");
            add("Femur length (FL)", fetus.fl, "fl");
        }
        let table = "";
        if (rows.length) {
            table = `<table class="rr-table rr-meas"><thead><tr><th>Parameter</th><th>Measurement</th><th>Gestational age</th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
        }
        const facts = [];
        if (fetus.cardiacActivity) facts.push(`Cardiac activity: <strong>${fetus.cardiacActivity === "present" ? "Present" : "Absent"}</strong>`);
        if (num(fetus.fhr) !== null) facts.push(`FHR: ${fmtNum(fetus.fhr, 0)} bpm${flagMark(fc.fhrFlag)}`);
        if (fetus.presentation) facts.push(`Presentation: ${esc(fetus.presentation)}`);
        if (fetus.movements) facts.push(`Fetal movements: ${esc(fetus.movements)}`);
        if (fc.ga && groups.has("biometry")) facts.push(`Average gestational age: <strong>${gaText(fc.ga)}</strong> (${esc(fc.gaMethod || "")})`);
        if (fc.efw) {
            facts.push(`Estimated fetal weight: <strong>${fc.efw} g</strong> &plusmn; 15% (${esc(fc.efwFormula || "Hadlock")})${fc.efwCentile !== null && fc.efwCentile !== undefined ? `, ~${fc.efwCentile}th centile for dates (Hadlock 1991)` : ""}`);
        }
        if (fc.eddByScan && !groups.has("dating")) facts.push(`EDD by scan: ${formatIsoDay(fc.eddByScan)}`);
        if (fc.crlOutOfRange) facts.push(`<span class="rr-ref">CRL outside the 3 - 84 mm dating range.</span>`);
        parts.push(`${label}${table}${facts.length ? `<p class="rr-facts">${facts.join("<br>")}</p>` : ""}`);
    });

    if (groups.has("early")) {
        const e = [];
        if (ob.gestationalSac) e.push(`Gestational sac: ${esc(ob.gestationalSac)}`);
        if (ob.yolkSac) e.push(`Yolk sac: ${esc(ob.yolkSac)}`);
        if (e.length) parts.push(`<p class="rr-facts">${e.join("<br>")}</p>`);
    }
    if (groups.has("nt")) {
        const e = [];
        if (num(ob.nt) !== null) e.push(`Nuchal translucency: <strong>${fmtNum(ob.nt, 1)} mm</strong>${flagMark(c.ntFlag)}`);
        if (ob.nasalBone) e.push(`Nasal bone: ${esc(ob.nasalBone)}`);
        if (ob.dvWave) e.push(`Ductus venosus: ${esc(ob.dvWave)}`);
        if (e.length) parts.push(`<p class="rr-facts">${e.join("<br>")}</p>`);
    }
    if (groups.has("liquor")) {
        const e = [];
        if (c.afi !== null && c.afi !== undefined) e.push(`Amniotic fluid index (AFI): <strong>${fmtNum(c.afi, 1)} cm</strong>${flagMark(c.afiFlag)} [${["afiQ1", "afiQ2", "afiQ3", "afiQ4"].map((k) => fmtNum(ob[k], 1) || "-").join(" + ")}]`);
        if (num(ob.sdp) !== null) e.push(`Single deepest pocket: ${fmtNum(ob.sdp, 1)} cm${flagMark(c.sdpFlag)}`);
        if (ob.liquor) e.push(`Liquor: ${esc(ob.liquor)}`);
        if (e.length) parts.push(`<p class="rr-facts">${e.join("<br>")}</p>`);
    }
    if (groups.has("placenta")) {
        const e = [];
        if (ob.placentaLocation) e.push(`Placenta: ${esc(ob.placentaLocation)}${ob.placentaGrade ? `, grade ${esc(ob.placentaGrade)}` : ""}`);
        if (ob.placentaPrevia) e.push(`Relation to internal os: ${esc(ob.placentaPrevia)}`);
        if (ob.cordVessels) e.push(`Umbilical cord: ${esc(ob.cordVessels)}`);
        if (e.length) parts.push(`<p class="rr-facts">${e.join("<br>")}</p>`);
    }
    if (groups.has("cervix")) {
        const e = [];
        if (num(ob.cervixLength) !== null) e.push(`Cervical length: ${fmtNum(ob.cervixLength, 1)} mm${flagMark(c.cervixFlag)}`);
        if (ob.internalOs) e.push(`Internal os: ${esc(ob.internalOs)}`);
        if (e.length) parts.push(`<p class="rr-facts">${e.join("<br>")}</p>`);
    }
    if (groups.has("doppler")) {
        const rows = [];
        const add = (name, value, decimals = 2, extra = "") => {
            if (num(value) === null) return;
            rows.push(`<tr><td>${name}</td><td>${fmtNum(value, decimals)}${extra}</td></tr>`);
        };
        add("Umbilical artery PI", ob.uaPi);
        add("Umbilical artery RI", ob.uaRi);
        add("Umbilical artery S/D", ob.uaSd);
        if (ob.uaEdf) rows.push(`<tr><td>Umbilical artery end-diastolic flow</td><td>${esc(ob.uaEdf)}</td></tr>`);
        add("Middle cerebral artery PI", ob.mcaPi);
        add("MCA peak systolic velocity (cm/s)", ob.mcaPsv, 1, c.mcaPsvMom !== null && c.mcaPsvMom !== undefined ? ` (${fmtNum(c.mcaPsvMom, 2)} MoM${flagMark(c.mcaPsvMomFlag)})` : "");
        if (c.cpr !== null && c.cpr !== undefined) rows.push(`<tr><td>Cerebro-placental ratio (MCA PI / UA PI)</td><td>${fmtNum(c.cpr, 2)}${c.cprFlag === "low" ? " (below 1.08)" : ""}</td></tr>`);
        add("Uterine artery PI - right", ob.utaPiRight);
        add("Uterine artery PI - left", ob.utaPiLeft);
        const r = num(ob.utaPiRight);
        const l = num(ob.utaPiLeft);
        if (r !== null && l !== null) rows.push(`<tr><td>Uterine artery PI - mean</td><td>${fmtNum((r + l) / 2, 2)}</td></tr>`);
        if (ob.dvWave && !groups.has("nt")) rows.push(`<tr><td>Ductus venosus</td><td>${esc(ob.dvWave)}</td></tr>`);
        if (rows.length) parts.push(`<table class="rr-table rr-kv"><thead><tr><th>Doppler index</th><th>Value</th></tr></thead><tbody>${rows.join("")}</tbody></table>`);
    }

    return parts.join("");
}

function renderScoringSummary(section) {
    const st = section.scoringState || {};
    if (section.scoring === "tirads") {
        const nodules = Array.isArray(st.nodules) ? st.nodules : [];
        const rows = nodules
            .filter((n) => n && n.result && n.result.complete)
            .map((n, i) => `<tr><td>${i + 1}</td><td>${esc(n.location || "")}</td><td>${n.sizeMm ? `${fmtNum(n.sizeMm / 10, 1)} cm` : ""}</td><td>${n.result.points}</td><td>${esc(n.result.label)}</td><td>${esc(n.result.recommendation)}</td></tr>`);
        if (!rows.length) return "";
        return `<table class="rr-table rr-meas"><thead><tr><th>#</th><th>Location</th><th>Size</th><th>Points</th><th>ACR TI-RADS</th><th>Recommendation</th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
    }
    if ((section.scoring === "birads" || section.scoring === "orads") && st.category) {
        const name = section.scoring === "birads" ? "BI-RADS" : "O-RADS US";
        const side = st.side ? ` (${esc(st.side)})` : "";
        return `<p class="rr-facts"><strong>${name} category: ${esc(st.category)}</strong>${side}</p>`;
    }
    return "";
}

function sectionHasContent(section, report) {
    if (htmlToText(section.html) || /<table\b/i.test(section.html || "")) return true;
    if (section.kind === "obstetric") return Boolean(report.obstetric);
    if (section.kind === "scoring") return Boolean(renderScoringSummary(section));
    return Object.values(section.values || {}).some((v) => num(v) !== null);
}

function renderImages(report) {
    const images = (report.images || [])
        .filter((img) => img && img.include !== false && img.url)
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    if (!images.length || report.showImagesInPrint === false) return "";
    const perPage = [1, 2, 4, 6].includes(Number(report.imageLayout)) ? Number(report.imageLayout) : 4;
    const chunks = [];
    for (let i = 0; i < images.length; i += perPage) chunks.push(images.slice(i, i + perPage));
    return chunks
        .map((chunk, idx) => {
            const breakBefore = idx > 0 || report.imagesOnNewPage;
            const cells = chunk
                .map((img) => `<figure class="rr-fig"><img src="${esc(img.url)}" alt=""><figcaption>${esc(img.caption || "")}</figcaption></figure>`)
                .join("");
            return `<div class="rr-images rr-images-${perPage}${breakBefore ? " rr-page-break" : ""}">${idx === 0 ? '<h2 class="rr-h">Images</h2>' : ""}<div class="rr-grid">${cells}</div></div>`;
        })
        .join("");
}

function renderSignature(report, { draft }) {
    const r = report.radiologist || {};
    if (!r.name && !draft) return "";
    const sig = r.signatureUrl && !draft ? `<img class="rr-sig-img" src="${esc(r.signatureUrl)}" alt="">` : '<div class="rr-sig-space"></div>';
    const lines = [
        r.name ? `<strong>${esc(r.name)}</strong>` : "",
        r.qualification ? esc(r.qualification) : "",
        r.designation ? esc(r.designation) : "",
        r.regNo ? `Reg. No. ${esc(r.regNo)}` : "",
    ].filter(Boolean);
    const signedLine = !draft && report.finalizedAt
        ? `<div class="rr-signed-on">Electronically signed on ${esc(formatDate(report.finalizedAt, true))}</div>`
        : "";
    return `<div class="rr-signature">${sig}<div class="rr-sig-lines">${lines.join("<br>")}</div>${signedLine}</div>`;
}

function renderPcpndt(report, settings) {
    if (!report.pcpndt?.applicable) return "";
    const doctor = report.radiologist?.name ? ` - ${esc(report.radiologist.name)}` : "";
    const regNo = settings.pcpndtRegNo ? `<div>PC&amp;PNDT Registration No.: ${esc(settings.pcpndtRegNo)}</div>` : "";
    return `<div class="rr-pcpndt"><div><strong>Declaration:</strong> ${esc(settings.pcpndtDeclaration || "")}${doctor}</div>${settings.pcpndtNotice ? `<div class="rr-pcpndt-notice">${esc(settings.pcpndtNotice)}</div>` : ""}${regNo}</div>`;
}

/* ------------------------------------------------------------ body html */

export function buildReportBodyHtml(report, { settings, fontStack, draft = false, amendedFrom = null }) {
    const fontSize = Math.max(9, Math.min(16, num(settings.fontSize) ?? 12));
    const showReference = settings.showMeasurementReference !== false;
    const modality = MODALITY_LABELS[report.modality] || "";
    const titleBits = [report.studyName || modality];
    const sub = [
        report.views?.length ? `View(s): ${report.views.map(esc).join(", ")}` : "",
        report.laterality ? `Side: ${esc(report.laterality)}` : "",
    ].filter(Boolean).join(" &nbsp;|&nbsp; ");

    const visible = (report.sections || []).filter((s) => !(s.hideIfEmpty !== false && s.role !== "impression" && !sectionHasContent(s, report)));
    // layout 2: organ sections are rows of one table under a FINDINGS heading
    const organ = (s) => report.layout === 2 && s?.role === "findings" && s.printTitle !== false && ["text", "measurements"].includes(s.kind || "text") && !/^findings$/i.test(s.title.trim());
    const styled = report.layout === 2;
    const theme = themeOf(settings);
    const sections = visible
        .map((s, i) => {
            if (organ(s)) {
                const first = i === 0 || visible[i - 1].role !== "findings";
                return [
                    first ? '<h2 class="rr-h">Findings</h2>' : "",
                    organ(visible[i - 1]) ? "" : '<table class="rr-organs"><tbody>',
                    organRow(s, { showReference }),
                    organ(visible[i + 1]) ? "" : "</tbody></table>",
                ].join("");
            }
            const isImpression = s.role === "impression";
            const title = isImpression ? settings.impressionLabel || "IMPRESSION" : s.title;
            const heading = s.printTitle === false ? "" : `<h2 class="rr-h">${esc(title)}</h2>`;
            let inner = styled ? markBlanks(s.html) : s.html || "";
            if (s.kind === "obstetric") inner = renderObstetric(report, s) + inner;
            if (s.kind === "scoring") inner = renderScoringSummary(s) + inner;
            const rows = measurementRows(s, { showReference });
            const table = renderMeasurementTable(rows, { showReference, compact: s.kind !== "measurements" && rows.length <= 2 });
            return `<section class="rr-sec rr-role-${esc(s.role)}${isImpression ? " rr-impression" : ""}">${heading}<div class="rr-html">${inner}</div>${table}</section>`;
        })
        .join("");

    const amendedNote = settings.showAmendedNote !== false && (report.status === "amended" || amendedFrom)
        ? `<div class="rr-amended">AMENDED REPORT (version ${esc(report.version)})${report.amendReason ? ` - ${esc(report.amendReason)}` : ""}. This report supersedes the earlier version.</div>`
        : "";

    const css = `
        @page { size: A4; }
        * { box-sizing: border-box; }
        html, body { margin: 0; padding: 0; }
        body { font-family: ${fontStack}; font-size: ${fontSize}px; color: #111; line-height: 1.45; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        .rr { padding: 0 12mm; }
        .rr-title { text-align: center; font-size: ${fontSize + 3}px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; margin: 2px 0 2px; text-decoration: underline; }
        .rr-subtitle { text-align: center; font-size: ${fontSize - 1}px; color: #333; margin-bottom: 8px; }
        .rr-amended { border: 1px solid #b45309; color: #7c2d12; padding: 4px 8px; margin: 4px 0 8px; font-weight: 600; font-size: ${fontSize - 1}px; }
        .rr-sec { margin: 0 0 8px; }
        .rr-h { font-size: ${fontSize}px; font-weight: 700; text-transform: uppercase; margin: 8px 0 2px; break-after: avoid; page-break-after: avoid; }
        .rr-sub { font-size: ${fontSize}px; margin: 6px 0 2px; }
        .rr-html p { margin: 0 0 4px; }
        .rr-html ul, .rr-html ol { margin: 0 0 4px 18px; padding: 0; }
        .rr-html table { border-collapse: collapse; width: 100%; margin: 4px 0; }
        .rr-html th, .rr-html td { border: 1px solid #666; padding: 3px 5px; text-align: left; vertical-align: top; }
        .rr-html h3, .rr-html h4 { margin: 6px 0 2px; font-size: ${fontSize}px; }
        .rr-impression .rr-html { font-weight: 700; }
        .rr-impression .rr-h { font-size: ${fontSize + 1}px; }
        .rr-table { border-collapse: collapse; width: 100%; margin: 4px 0 6px; font-size: ${fontSize - 1}px; }
        .rr-table th, .rr-table td { border: 1px solid #888; padding: 3px 6px; text-align: left; vertical-align: top; }
        .rr-table thead th { background: #f1f1f1; }
        .rr-table tr { break-inside: avoid; page-break-inside: avoid; }
        .rr-kv th { width: 45%; font-weight: 600; background: #fafafa; }
        .rr-meas-inline { margin: 0 0 4px; font-size: ${fontSize - 1}px; }
        .rr-out { font-weight: 700; }
        .rr-ref { color: #555; font-size: ${fontSize - 2}px; }
        .rr-facts { margin: 2px 0 6px; }
        .rr-pcpndt { border: 1px solid #333; padding: 6px 8px; margin: 10px 0 6px; font-size: ${fontSize - 1}px; break-inside: avoid; page-break-inside: avoid; }
        .rr-pcpndt-notice { margin-top: 3px; font-weight: 600; }
        .rr-signature { margin: 14px 0 0 auto; width: 46%; text-align: center; break-inside: avoid; page-break-inside: avoid; }
        .rr-sig-img { max-height: 55px; max-width: 180px; display: block; margin: 0 auto 2px; }
        .rr-sig-space { height: 40px; }
        .rr-sig-lines { font-size: ${fontSize - 1}px; }
        .rr-signed-on { font-size: ${fontSize - 3}px; color: #444; margin-top: 2px; }
        .rr-end { text-align: center; font-size: ${fontSize - 2}px; color: #444; margin-top: 10px; }
        .rr-page-break { break-before: page; page-break-before: always; }
        .rr-images { break-inside: avoid; page-break-inside: avoid; margin-top: 8px; }
        .rr-grid { display: grid; gap: 8px; }
        .rr-images-1 .rr-grid, .rr-images-2 .rr-grid { grid-template-columns: 1fr; }
        .rr-images-4 .rr-grid, .rr-images-6 .rr-grid { grid-template-columns: 1fr 1fr; }
        .rr-fig { margin: 0; text-align: center; break-inside: avoid; page-break-inside: avoid; }
        .rr-fig img { max-width: 100%; object-fit: contain; border: 1px solid #ccc; }
        .rr-images-1 .rr-fig img { max-height: 16cm; }
        .rr-images-2 .rr-fig img { max-height: 8.6cm; }
        .rr-images-4 .rr-fig img { max-height: 8.2cm; }
        .rr-images-6 .rr-fig img { max-height: 5.3cm; }
        .rr-fig figcaption { font-size: ${fontSize - 2}px; color: #333; margin-top: 2px; }
        .rr-watermark { position: fixed; top: 42%; left: 0; right: 0; text-align: center; font-size: 72px; font-weight: 700; color: rgba(200, 0, 0, .12); transform: rotate(-30deg); z-index: 0; pointer-events: none; }
        ${styled ? styledCss(theme, fontSize) : ""}
    `;

    return [
        "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>Report</title>",
        `<style>${css}</style></head><body>`,
        draft ? '<div class="rr-watermark">DRAFT - NOT SIGNED</div>' : "",
        `<div class="rr${styled ? " rr-v2" : ""}">`,
        `<div class="rr-title">${esc(titleBits.join(" "))}</div>`,
        sub ? `<div class="rr-subtitle">${sub}</div>` : "",
        amendedNote,
        sections,
        renderPcpndt(report, settings),
        renderSignature(report, { draft }),
        renderImages(report),
        '<div class="rr-end">--- End of report ---</div>',
        "</div></body></html>",
    ].join("");
}

/* -------------------------------------------------- header / footer */

function buildHeaderTemplate(report, { headerCm, fontStack, theme = null }) {
    const p = report.patient || {};
    const ageSex = [p.age, p.gender].filter(Boolean).map(esc).join(" / ");
    const date = report.finalizedAt || report.createdAt || new Date();
    const cell = (k, v) => `<td class="k">${k}</td><td class="v">: ${v || "-"}</td>`;
    return `<style>
        .rh { width: 100%; padding: 0 12mm; margin-top: ${headerCm}cm; font-family: ${fontStack}; font-size: 10.5px; color: #111; -webkit-print-color-adjust: exact; }
        .rh table { width: 100%; border-collapse: collapse; border: 1px solid #333; }
        .rh td { padding: 2px 6px; vertical-align: top; }
        .rh .k { width: 14%; font-weight: 700; white-space: nowrap; }
        .rh .v { width: 36%; }
        ${theme ? `.rh table { border: 1.5px solid ${theme.main}; background: ${theme.soft}; } .rh td { padding: 3px 7px; } .rh .k { color: ${theme.main}; }` : ""}
    </style>
    <div class="rh"><table>
        <tr>${cell("Patient", `<b>${esc(titleCase(p.name))}</b>`)}${cell("Booking ID", esc(report.bookingId))}</tr>
        <tr>${cell("Age / Sex", ageSex)}${cell("Date", esc(formatDate(date)))}</tr>
        <tr>${cell("Ref. by", esc(report.referringDoctor || "Self"))}${cell("Study", esc(report.studyName || ""))}</tr>
    </table></div>`;
}

function buildFooterTemplate({ footerCm, fontStack, disclaimer }) {
    return `<style>
        .rf { width: 100%; padding: 0 12mm; margin-bottom: ${footerCm}cm; font-family: ${fontStack}; font-size: 7.5px; color: #444; display: flex; gap: 12px; align-items: flex-end; }
        .rf .d { flex: 1; line-height: 1.25; }
        .rf .n { white-space: nowrap; font-size: 8.5px; }
    </style>
    <div class="rf"><div class="d">${esc(disclaimer || "")}</div><div class="n">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div></div>`;
}

/* ------------------------------------------------------------- render */

async function renderHtml(html, pdfOptions) {
    const browser = await launchPdfBrowser();
    let cleanup = async () => {};
    try {
        const page = await browser.newPage();
        cleanup = await loadOfflineHtmlIntoPage(page, html, { waitUntil: "networkidle0", logContext: "radiology-pdf" });
        return Buffer.from(await page.pdf({ format: "A4", printBackground: true, ...pdfOptions }));
    } finally {
        await cleanup().catch(() => {});
        await browser.close().catch(() => {});
    }
}

/**
 * report:   plain report object (lean / snapshot)
 * settings: radiology settings (with defaults applied)
 * options:  { letterhead: true -> lab letterhead behind every page, draft }
 */
export async function renderReportPdf(report, settings, { tenantId, letterhead = true, draft = false } = {}) {
    const setup = await loadPrintSetup(tenantId);
    const html = buildReportBodyHtml(report, { settings, fontStack: setup.fontStack, draft });
    const headerBlockCm = 2.15; // three header rows + border
    const footerBlockCm = 1.1;
    let background = "";
    if (letterhead) background = await resolveUsableBackgroundImageUrl(tenantId, "").catch(() => "");
    const pdf = await renderHtml(html, {
        displayHeaderFooter: true,
        headerTemplate: buildHeaderTemplate(report, { ...setup, theme: report.layout === 2 ? themeOf(settings) : null }),
        footerTemplate: buildFooterTemplate({ ...setup, disclaimer: settings.disclaimer }),
        omitBackground: Boolean(background),
        margin: {
            top: `${Math.round((setup.headerCm + headerBlockCm + 0.35) * CM_TO_PX)}px`,
            bottom: `${Math.round((setup.footerCm + footerBlockCm) * CM_TO_PX)}px`,
            left: "0px",
            right: "0px",
        },
    });
    if (!background) return pdf;
    const withBg = await addBackgroundToPdf(pdf, background).catch((error) => {
        console.warn("[radiology-pdf] letterhead could not be applied:", error?.message || error);
        return null;
    });
    return withBg ? Buffer.from(withBg) : pdf;
}

/* ---------------------------------------------------------------- Form F */

export const FORM_F_INDICATIONS = Object.freeze([
    ["i", "To diagnose intra-uterine and/or ectopic pregnancy and confirm viability"],
    ["ii", "Estimation of gestational age (dating)"],
    ["iii", "Detection of number of fetuses and their chorionicity"],
    ["iv", "Suspected pregnancy with IUCD in-situ or suspected pregnancy following contraceptive failure / MTP failure"],
    ["v", "Vaginal bleeding / leaking"],
    ["vi", "Follow-up of cases of abortion"],
    ["vii", "Assess cervical canal and diameter of internal os"],
    ["viii", "Discrepancy between uterine size and period of amenorrhoea"],
    ["ix", "Any suspected adnexal or uterine pathology / abnormality"],
    ["x", "Detection of chromosomal abnormalities, fetal structural defects and other abnormalities and their follow-up"],
    ["xi", "To evaluate fetal presentation and position"],
    ["xii", "Assessment of liquor amnii"],
    ["xiii", "Preterm labour / preterm premature rupture of membranes"],
    ["xiv", "Evaluation of placental position, thickness, grading and abnormalities (placenta praevia, retro-placental haemorrhage, abnormal adherence etc.)"],
    ["xv", "Evaluation of umbilical cord - presentation, insertion, nuchal encirclement, number of vessels and presence of true knot"],
    ["xvi", "Evaluation of previous Caesarean section scars"],
    ["xvii", "Evaluation of fetal growth parameters, fetal weight and fetal well-being"],
    ["xviii", "Colour flow mapping and duplex Doppler studies"],
    ["xix", "Ultrasound-guided procedures such as medical termination of pregnancy, external cephalic version etc. and their follow-up"],
    ["xx", "Adjunct to diagnostic and therapeutic invasive interventions such as chorionic villus sampling, amniocentesis, fetal blood sampling, fetal skin biopsy, amnio-infusion, intrauterine infusion, placement of shunts etc."],
    ["xxi", "Observation of intra-partum events"],
    ["xxii", "Medical / surgical conditions complicating pregnancy"],
    ["xxiii", "Research / scientific studies in recognised institutions"],
]);

export const FORM_F_PROCEDURES = Object.freeze([
    ["ultrasound", "Ultrasound"],
    ["doppler", "Colour Doppler / duplex Doppler"],
    ["other", "Any other (specify)"],
]);

function formFHtml(report, settings, { fontStack }) {
    const f = report.pcpndt?.formF || {};
    const r = report.radiologist || {};
    const row = (k, v) => `<tr><th>${k}</th><td>${v || "&nbsp;"}</td></tr>`;
    const yesNo = (b) => (b ? "Yes" : "No");
    const indications = FORM_F_INDICATIONS.filter(([code]) => (f.indications || []).includes(code))
        .map(([code, text]) => `<li>(${code}) ${esc(text)}</li>`)
        .join("");
    const procedures = FORM_F_PROCEDURES.filter(([code]) => (f.procedures || []).includes(code))
        .map(([code, text]) => esc(code === "other" && f.procedureOther ? `${text}: ${f.procedureOther}` : text))
        .join(", ");
    const womanName = titleCase(withoutSalutation(f.patientName || report.patient?.name));
    const declarationName = esc(f.doctorName || r.name || "");
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Form F</title><style>
        * { box-sizing: border-box; }
        body { font-family: ${fontStack}; font-size: 11px; color: #111; margin: 0; }
        .ff { padding: 10mm 12mm; }
        h1 { text-align: center; font-size: 15px; margin: 0; }
        .ff-sub { text-align: center; font-size: 10px; margin: 2px 0 8px; }
        h2 { font-size: 12px; margin: 10px 0 4px; background: #eee; padding: 3px 6px; }
        table { width: 100%; border-collapse: collapse; }
        th, td { border: 1px solid #777; padding: 3px 6px; text-align: left; vertical-align: top; }
        th { width: 42%; font-weight: 600; }
        tr { break-inside: avoid; page-break-inside: avoid; }
        ul { margin: 2px 0 2px 16px; padding: 0; }
        .ff-decl { border: 1px solid #333; padding: 6px 8px; margin-top: 8px; break-inside: avoid; }
        .ff-sign { display: flex; justify-content: space-between; margin-top: 26px; break-inside: avoid; }
        .ff-sign div { width: 45%; border-top: 1px solid #333; padding-top: 3px; text-align: center; }
        .ff-note { font-size: 9px; color: #444; margin-top: 8px; }
    </style></head><body><div class="ff">
        <h1>FORM F</h1>
        <div class="ff-sub">[See proviso to section 4(3), rule 9(4) and rule 10(1A)] - Form for maintenance of record in respect of a pregnant woman by Genetic Clinic / Ultrasound Clinic / Imaging Centre</div>
        <h2>Section A: To be filled in for all diagnostic procedures / tests</h2>
        <table><tbody>
            ${row("1. Name and complete address of Genetic Clinic / Ultrasound Clinic / Imaging Centre", esc([settings.centreName, settings.centreAddress].filter(Boolean).join(", ")))}
            ${row("2. Registration No. (under PC&amp;PNDT Act, 1994)", esc(settings.pcpndtRegNo))}
            ${row("3. Patient's name", esc(womanName))}
            ${row("Age", esc(f.patientAge || report.patient?.age))}
            ${row("4. Total number of living children", esc(f.livingChildren ?? ""))}
            ${row("(a) Number of living sons with age of each living son (in years or months)", esc([f.livingSons ?? "", f.sonsAges].filter((x) => x !== "").join(" - ")))}
            ${row("(b) Number of living daughters with age of each living daughter (in years or months)", esc([f.livingDaughters ?? "", f.daughtersAges].filter((x) => x !== "").join(" - ")))}
            ${row(`5. ${esc(f.relativeRelation || "Husband's / Wife's / Father's / Mother's")} name`, esc(f.relativeName))}
            ${row("6. Full postal address of the patient with contact number, if any", esc([f.address, f.contactNumber].filter(Boolean).join(", ")))}
            ${row("7. (a) Referred by (full name and address of doctor(s) / Genetic Counselling Centre)", esc(f.selfReferred ? "" : f.referredBy || report.referringDoctor))}
            ${row("(b) Self-referral by gynaecologist / radiologist / registered medical practitioner conducting the procedure", esc(f.selfReferred ? f.selfReferralBy || r.name : ""))}
            ${row("8. Last menstrual period / weeks of pregnancy", esc(f.lmpOrWeeks || (report.obstetric?.lmp ? formatIsoDay(report.obstetric.lmp) : "")))}
        </tbody></table>
        <h2>Section B: To be filled in for performing non-invasive diagnostic procedures / tests only</h2>
        <table><tbody>
            ${row("9. Name of the doctor performing the procedure / s", esc(f.doctorName || r.name))}
            ${row("10. Indication / s for diagnosis procedure (specify with reference to the request made in the referral slip or in a self-referral note)", indications ? `<ul>${indications}</ul>` : "")}
            ${row("Other indication", esc(f.indicationOther))}
            ${row("11. Procedures carried out (non-invasive)", procedures)}
            ${row("12. Date on which declaration of pregnant woman / person was obtained", esc(formatIsoDay(f.declarationDate)))}
            ${row("13. Date on which procedures carried out", esc(formatIsoDay(f.procedureDate)))}
            ${row("14. Result of the non-invasive procedure carried out (brief, without any indication of sex of the foetus)", esc(f.resultSummary))}
            ${row("15. The result of pre-natal diagnostic procedures was conveyed to", esc([f.conveyedTo, f.conveyedOn ? `on ${formatIsoDay(f.conveyedOn)}` : ""].filter(Boolean).join(" ")))}
            ${row("16. Any indication for MTP as per the abnormality detected in the diagnostic procedures / tests", esc(f.mtpIndication || "No"))}
        </tbody></table>
        <div class="ff-decl"><strong>Declaration of the person undergoing pre-natal diagnostic test / procedure</strong><br>
            I, Mrs. / Ms. ${esc(womanName)}, declare that by undergoing ultrasonography / image scanning etc. I do not want to know the sex of my foetus.
            <div class="ff-sign"><div>Signature / Thumb impression of the person undergoing the procedure</div><div>Date: ${esc(formatIsoDay(f.declarationDate))}</div></div>
            ${f.thumbImpression ? `<div style="margin-top:6px">In case of thumb impression: identified by ${esc(f.identifiedByName)} ${esc(f.identifiedByDetails)}${f.idProof ? `, ID: ${esc(f.idProof)}` : ""}</div>` : ""}
        </div>
        <div class="ff-decl"><strong>Declaration of doctor / person conducting pre-natal diagnostic procedure / test</strong><br>
            I, ${declarationName}, declare that while conducting ultrasonography / image scanning on Mrs. / Ms. ${esc(womanName)}, I have neither detected nor disclosed the sex of her foetus to anybody in any manner.
            <div class="ff-sign"><div>Name, signature and registration number with seal of the doctor${r.regNo ? `<br>Reg. No. ${esc(r.regNo)}` : ""}</div><div>Date: ${esc(formatIsoDay(f.procedureDate))}</div></div>
        </div>
        <div class="ff-note">Serial no. ${esc(f.serialNo || "-")} &nbsp;|&nbsp; Booking ${esc(report.bookingId)} &nbsp;|&nbsp; Section C (invasive procedures) is not applicable to this centre. Please verify this layout against the Form F currently notified for your State.</div>
    </div></body></html>`;
}

export async function renderFormFPdf(report, settings, { tenantId } = {}) {
    const setup = await loadPrintSetup(tenantId);
    return renderHtml(formFHtml(report, settings, setup), {
        displayHeaderFooter: true,
        headerTemplate: "<span></span>",
        footerTemplate: `<div style="width:100%;text-align:center;font-size:8px;color:#555">Form F - page <span class="pageNumber"></span> of <span class="totalPages"></span></div>`,
        margin: { top: "8mm", bottom: "12mm", left: "0", right: "0" },
    });
}

/* --------------------------------------------------- monthly register */

export function registerRowsToCsv(rows) {
    const header = ["S.No", "Form F serial", "Procedure date", "Booking ID", "Patient", "Age", "Relative", "Address / contact", "Living sons", "Living daughters", "Referred by", "LMP / weeks", "Indications", "Procedure", "Doctor", "Result (brief)", "Report status"];
    const q = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const lines = [header.map(q).join(",")];
    rows.forEach((r, i) => {
        lines.push([
            i + 1, r.serialNo, formatIsoDay(r.procedureDate), r.bookingId, r.patientName, r.patientAge, r.relative,
            r.address, r.livingSons, r.livingDaughters, r.referredBy, r.lmpOrWeeks, r.indications, r.procedures,
            r.doctorName, r.resultSummary, r.status,
        ].map(q).join(","));
    });
    return "﻿" + lines.join("\r\n");
}

export async function renderRegisterPdf(rows, { month, settings, tenantId }) {
    const setup = await loadPrintSetup(tenantId);
    const body = rows
        .map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.serialNo)}</td><td>${esc(formatIsoDay(r.procedureDate))}</td><td>${esc(r.bookingId)}</td><td>${esc(r.patientName)}<br><span class="m">${esc(r.patientAge)}</span></td><td>${esc(r.relative)}</td><td>${esc(r.address)}</td><td>${esc(r.livingSons)} / ${esc(r.livingDaughters)}</td><td>${esc(r.referredBy)}</td><td>${esc(r.lmpOrWeeks)}</td><td>${esc(r.indications)}</td><td>${esc(r.doctorName)}</td><td>${esc(r.resultSummary)}</td><td>${esc(r.formFComplete ? "Complete" : "INCOMPLETE")}</td></tr>`)
        .join("");
    const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
        @page { size: A4 landscape; }
        body { font-family: ${setup.fontStack}; font-size: 9px; margin: 0; }
        .w { padding: 8mm 8mm; }
        h1 { font-size: 13px; margin: 0 0 2px; }
        .s { font-size: 9.5px; margin-bottom: 6px; }
        table { width: 100%; border-collapse: collapse; }
        th, td { border: 1px solid #777; padding: 2px 4px; text-align: left; vertical-align: top; }
        th { background: #eee; }
        tr { break-inside: avoid; page-break-inside: avoid; }
        thead { display: table-header-group; }
        .m { color: #555; }
    </style></head><body><div class="w">
        <h1>PC&amp;PNDT register of pregnant women (Form F records) - ${esc(month)}</h1>
        <div class="s">${esc([settings.centreName, settings.centreAddress].filter(Boolean).join(", "))}${settings.pcpndtRegNo ? ` &nbsp;|&nbsp; Reg. No. ${esc(settings.pcpndtRegNo)}` : ""} &nbsp;|&nbsp; Total: ${rows.length}</div>
        <table><thead><tr><th>#</th><th>Form F no.</th><th>Date</th><th>Booking</th><th>Patient / age</th><th>Relative</th><th>Address / contact</th><th>Sons / daughters</th><th>Referred by</th><th>LMP / weeks</th><th>Indications</th><th>Doctor</th><th>Result (brief)</th><th>Form F</th></tr></thead>
        <tbody>${body || '<tr><td colspan="14">No records for this month.</td></tr>'}</tbody></table>
    </div></body></html>`;
    return renderHtml(html, {
        landscape: true,
        displayHeaderFooter: true,
        headerTemplate: "<span></span>",
        footerTemplate: `<div style="width:100%;text-align:center;font-size:8px;color:#555">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>`,
        margin: { top: "6mm", bottom: "10mm", left: "0", right: "0" },
    });
}

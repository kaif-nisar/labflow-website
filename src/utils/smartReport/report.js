import * as cheerio from "cheerio";

// Report times are saved as the lab's wall clock ("2026-12-22T10:30", no zone). Everything is
// read and printed in Indian time, whatever the zone of the server.
const IST_DATE = { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" };
const formatDate = (time) => new Date(time).toLocaleDateString("en-GB", IST_DATE);
const formatDateTime = (time) =>
    `${formatDate(time)}, ${new Date(time).toLocaleTimeString("en-US", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" })}`;
const parseTime = (value) => {
    if (value instanceof Date) return value.getTime();
    const text = String(value).trim();
    return Date.parse(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(text) ? `${text}+05:30` : text);
};

// Smart Report: a patient-friendly companion to the lab report. Pure functions only (no
// database access): report data in, HTML out.
//
// Grading is deliberately strict. A result is called normal / low / high only when its
// reference is one unambiguous range, limit or qualitative word. Multi-line references
// ("Desirable <100, Borderline 130-159"), pregnancy tables, titres and free text are shown
// as "not graded" with the printed reference, never guessed.

export const MAX_HISTORY_REPORTS = 5;

const escapeHtml = (value) =>
    String(value ?? "")
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const plainText = (value) => {
    // Saved rows went through xss-clean, which stores every "<" as "&lt;".
    const raw = String(value ?? "").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
    // Only real tags are removed: references such as "<2.0" must survive.
    if (!/<\/?[a-z][^>]*>|&[a-z#0-9]+;/i.test(raw)) return raw.trim();
    return cheerio.load(`<div>${raw}</div>`, null, false).root().text().trim();
};

export const normalizeTestKey = (name) =>
    plainText(name).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const normalizeUnit = (unit) => plainText(unit).toLowerCase().replace(/[μµ]/g, "u").replace(/[\s.]+/g, "");

const NUM = "(\\d+(?:\\.\\d+)?)";
const RANGE_RE = new RegExp(`^${NUM}\\s*(?:-|–|—|to)\\s*${NUM}(.*)$`, "i");
const UPPER_RE = new RegExp(`^(?:<\\s*=?|≤|up\\s*to)\\s*${NUM}(.*)$`, "i");
const LOWER_RE = new RegExp(`^(?:>\\s*=?|≥)\\s*${NUM}(.*)$`, "i");
const QUALIFIER_RE = /risk|pregnan|male|week|year|month|day|child|adult|normal|negative|positive|reactive/i;

// What follows the numbers may only be a unit, otherwise the reference has conditions.
const isUnitTail = (tail) => {
    const text = String(tail || "").replace(/10\s*\^\s*\d+/g, "").trim();
    return text.length <= 24 && /^[a-z%µμ/.^*()\s]*$/i.test(text) && !QUALIFIER_RE.test(text);
};

const NEGATIVE_WORDS = new Set([
    "negative", "negetive", "nil", "nill", "absent", "non reactive", "nonreactive", "not detected", "not seen",
]);
const POSITIVE_RE = /^(?:(?:weakly?|strongly?)\s+)?(?:positive|reactive|present|detected)\b/;
const normalizeWord = (value) => String(value).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export const parseReference = (rawReference) => {
    const text = plainText(rawReference).replace(/^normal\s*:?\s*(?=[\d<>≤≥])/i, "");
    if (!text || /^\.+$/.test(text)) return null;

    let match = text.match(RANGE_RE);
    if (match) {
        const low = Number(match[1]);
        const high = Number(match[2]);
        return high > low && isUnitTail(match[3]) ? { kind: "range", low, high } : null;
    }
    match = text.match(UPPER_RE);
    if (match) return isUnitTail(match[2]) ? { kind: "upper", high: Number(match[1]) } : null;
    match = text.match(LOWER_RE);
    if (match) return isUnitTail(match[2]) ? { kind: "lower", low: Number(match[1]) } : null;

    if (/\d/.test(text) || text.includes("\n") || text.length > 40) return null;
    return { kind: "text", word: normalizeWord(text) };
};

const parseNumber = (value) => {
    const text = plainText(value).replace(/,/g, "");
    return /^-?\d+(?:\.\d+)?$/.test(text) ? Number(text) : null;
};

/** @returns {"normal"|"low"|"high"|"abnormal"|"ungraded"} */
export const gradeResult = (rawValue, reference) => {
    if (!reference) return "ungraded";

    if (reference.kind === "text") {
        const word = normalizeWord(plainText(rawValue));
        if (!word) return "ungraded";
        const negativeReference = NEGATIVE_WORDS.has(reference.word);
        if (word === reference.word || (negativeReference && NEGATIVE_WORDS.has(word))) return "normal";
        return negativeReference && POSITIVE_RE.test(word) ? "abnormal" : "ungraded";
    }

    const value = parseNumber(rawValue);
    if (value === null) return "ungraded";
    // Same boundaries as the lab report: a value equal to a limit is within range.
    if (reference.low !== undefined && value < reference.low) return "low";
    if (reference.high !== undefined && value > reference.high) return "high";
    return "normal";
};

// The lab report's own H / L / abnormal mark, for results this module cannot grade itself
// ("8-10" pus cells, a typing slip in the value). Not used with multi-range references.
const savedStatus = (row) => {
    if ((row.referenceText.match(/\d+(?:\.\d+)?/g) || []).length > 2) return "ungraded";
    if (row.flag === "H") return "high";
    if (row.flag === "L") return "low";
    return row.isAbnormal ? "abnormal" : "ungraded";
};

const isBlankValue = (value) => /^[.\s]*$/.test(plainText(value));

const reportInstant = (report) => {
    for (const candidate of [report?.reportedOn, report?.date, report?.createdAt]) {
        if (!candidate) continue;
        const time = parseTime(candidate);
        if (!Number.isNaN(time)) return time;
    }
    return null;
};

const collectRows = (report) => {
    const rows = [];
    let pending = 0;
    let documents = 0;
    (report?.CategoryAndTest || []).forEach((section) => {
        const heading = [section?.title, section?.category]
            .map(plainText).find((text) => text && !/unknown title/i.test(text)) || "Other tests";
        (section?.tests || []).forEach((test) => {
            const name = plainText(test?.testName).replace(/\s+/g, " ");
            const isDocument = Boolean(test?.isDocumented) || /<(?:table|figure|p)\b/i.test(String(test?.testName || ""));
            if (isDocument || (!name && plainText(test?.details))) { documents += 1; return; }
            if (!name) return;
            // Section headings inside a panel are saved as rows without value, unit and reference.
            if (isBlankValue(test?.value)) {
                if (!isBlankValue(test?.unit) || !isBlankValue(test?.reference)) pending += 1;
                return;
            }
            rows.push({
                heading,
                name,
                key: normalizeTestKey(name),
                value: plainText(test.value),
                unit: isBlankValue(test?.unit) ? "" : plainText(test.unit),
                referenceText: isBlankValue(test?.reference) ? "" : plainText(test.reference),
                flag: String(test?.highLow || "").trim().toUpperCase(),
                isAbnormal: test?.isAbnormal === true,
            });
        });
    });
    return { rows, pending, documents };
};

// Rows that can be compared between reports. A name that occurs twice in one report
// ("Result", "Colour") cannot be told apart, so it is left out.
const comparableRows = (rows) => {
    const seen = new Map();
    rows.forEach((row) => seen.set(row.key, seen.has(row.key) ? null : row));
    return seen;
};

/**
 * @param report   report document (lean)
 * @param history  earlier reports of the same patient, already confirmed by the operator
 * @param notes    approved notes: [{ testKeys, about, low, high, approvedByName }]
 */
export const buildSmartReportData = ({ report, history = [], notes = [] }) => {
    const { rows, pending, documents } = collectRows(report);
    const currentTime = reportInstant(report);
    const current = comparableRows(rows);

    const earlier = history
        .map((doc) => ({ time: reportInstant(doc), rows: comparableRows(collectRows(doc).rows) }))
        .filter((item) => item.time !== null && currentTime !== null && item.time < currentTime)
        .sort((a, b) => a.time - b.time)
        .slice(-MAX_HISTORY_REPORTS);

    const noteByKey = new Map();
    notes.forEach((note) => (note.testKeys || []).forEach((key) => noteByKey.set(key, note)));

    const results = rows.map((row) => {
        const reference = parseReference(row.referenceText);
        const graded = gradeResult(row.value, reference);
        const status = graded === "ungraded" ? savedStatus(row) : graded;
        const number = parseNumber(row.value);

        const trend = [];
        if (number !== null && current.get(row.key)) {
            earlier.forEach((item) => {
                const old = item.rows.get(row.key);
                const oldNumber = old ? parseNumber(old.value) : null;
                if (oldNumber === null || normalizeUnit(old.unit) !== normalizeUnit(row.unit)) return;
                trend.push({ time: item.time, value: oldNumber });
            });
            if (trend.length) trend.push({ time: currentTime, value: number });
        }

        const note = noteByKey.get(row.key);
        const explanation = note
            ? { about: note.about || "", meaning: status === "low" ? note.low || "" : status === "high" ? note.high || "" : "" }
            : null;

        return { ...row, reference, status, number, trend, explanation, noteDoctor: note?.approvedByName || "" };
    });

    const count = (...statuses) => results.filter((r) => statuses.includes(r.status)).length;
    return {
        patient: {
            name: plainText(report?.patientName),
            age: plainText(report?.year),
            gender: plainText(report?.gender),
            bookingId: plainText(report?.bookingId),
            doctor: plainText(report?.doctorName),
            reportedOn: currentTime === null ? "" : formatDateTime(currentTime),
        },
        results,
        pending,
        documents,
        totals: { all: results.length, normal: count("normal"), outside: count("low", "high", "abnormal"), ungraded: count("ungraded") },
        noteDoctors: [...new Set(results.filter((r) => r.explanation).map((r) => r.noteDoctor).filter(Boolean))],
    };
};

/* ------------------------------------------------------------------ HTML */

const STATUS = {
    normal: { label: "Normal", cls: "ok" },
    low: { label: "Low", cls: "low" },
    high: { label: "High", cls: "high" },
    abnormal: { label: "Abnormal", cls: "high" },
    ungraded: { label: "See reference", cls: "none" },
};

const percent = (value) => `${Math.max(0, Math.min(100, value)).toFixed(2)}%`;

// Scale of the coloured bar: the normal zone plus room on each side that can be out of range.
export const gaugeScale = (reference) => {
    if (!reference || reference.kind === "text") return null;
    if (reference.kind === "range") {
        const pad = (reference.high - reference.low) * 0.6;
        return { min: Math.max(0, reference.low - pad), max: reference.high + pad };
    }
    const limit = reference.kind === "upper" ? reference.high : reference.low;
    return limit > 0 ? { min: 0, max: limit * (reference.kind === "upper" ? 1.6 : 2) } : null;
};

const gaugeHtml = ({ reference, number, status }) => {
    const scale = number === null ? null : gaugeScale(reference);
    if (!scale) return "";
    const at = (value) => ((value - scale.min) / (scale.max - scale.min)) * 100;
    const lowAt = reference.low === undefined ? 0 : at(reference.low);
    const highAt = reference.high === undefined ? 100 : at(reference.high);
    const tick = (value, position) => `<span class="tick" style="left:${percent(position)}">${escapeHtml(value)}</span>`;
    return `<div class="gauge">
        <div class="bar">
            <i class="z-low" style="width:${percent(lowAt)}"></i>
            <i class="z-ok" style="width:${percent(highAt - lowAt)}"></i>
            <i class="z-high" style="width:${percent(100 - highAt)}"></i>
            <b class="pin ${STATUS[status].cls}" style="left:${percent(at(number))}"></b>
        </div>
        <div class="ticks">${reference.low > 0 ? tick(reference.low, lowAt) : ""}${reference.high === undefined ? "" : tick(reference.high, highAt)}</div>
    </div>`;
};

const trendHtml = ({ trend, reference, status }) => {
    if (trend.length < 2) return "";
    const width = 300, height = 74, left = 32, right = 32, top = 16, bottom = 18;
    const limits = reference && reference.kind !== "text" ? [reference.low, reference.high].filter((v) => v !== undefined) : [];
    const values = [...trend.map((p) => p.value), ...limits];
    let min = Math.min(...values);
    let max = Math.max(...values);
    if (min === max) { min -= 1; max += 1; }
    const x = (i) => left + (i * (width - left - right)) / (trend.length - 1);
    const y = (v) => top + ((max - v) / (max - min)) * (height - top - bottom);
    const bandTop = reference?.high === undefined ? top : y(reference.high);
    const bandBottom = reference?.low === undefined ? height - bottom : y(reference.low);
    const band = limits.length
        ? `<rect x="0" y="${bandTop.toFixed(1)}" width="${width}" height="${Math.max(1, bandBottom - bandTop).toFixed(1)}" fill="#dcfce7"/>`
        : "";
    const points = trend.map((p, i) => `${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
    const color = { ok: "#15803d", low: "#b45309", high: "#b91c1c", none: "#475569" }[STATUS[status].cls];
    const dots = trend.map((p, i) => {
        const last = i === trend.length - 1;
        const date = formatDate(p.time);
        return `<circle cx="${x(i).toFixed(1)}" cy="${y(p.value).toFixed(1)}" r="${last ? 3.6 : 2.6}" fill="${last ? color : "#64748b"}"/>
            <text x="${x(i).toFixed(1)}" y="${(y(p.value) - 6).toFixed(1)}" class="v${last ? " now" : ""}">${escapeHtml(p.value)}</text>
            <text x="${x(i).toFixed(1)}" y="${height - 4}" class="d">${escapeHtml(date)}</text>`;
    }).join("");
    return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">${band}<polyline points="${points}" fill="none" stroke="#94a3b8" stroke-width="1.4"/>${dots}</svg>`;
};

const resultHtml = (result) => {
    const status = STATUS[result.status];
    const { about = "", meaning = "" } = result.explanation || {};
    const graph = trendHtml(result);
    const text = about || meaning ? `<p>${escapeHtml(about)}${meaning ? ` <strong>${escapeHtml(meaning)}</strong>` : ""}</p>` : "";
    return `<div class="result ${status.cls}">
        <div class="row">
            <div class="name">${escapeHtml(result.name)}</div>
            <div class="value">${escapeHtml(result.value)} <small>${escapeHtml(result.unit)}</small></div>
            <div class="mid">${gaugeHtml(result) || (result.referenceText ? `<span class="ref">Reference: ${escapeHtml(result.referenceText).replace(/\r?\n/g, "<br>")}</span>` : "")}</div>
            <div class="pill ${status.cls}">${result.status === "ungraded" && !result.referenceText ? "No range" : status.label}</div>
        </div>
        ${text || graph ? `<div class="more"><div>${text}${graph ? "<small>Compared with earlier results</small>" : ""}</div>${graph}</div>` : ""}
    </div>`;
};

export const SMART_REPORT_CSS = `
*{box-sizing:border-box} body{margin:0;font-family:Arial,Helvetica,sans-serif;color:#0f172a;font-size:11.5px;line-height:1.4}
h1{font-size:19px;margin:0 0 2px;color:#0f3d5e} h2{font-size:13px;margin:16px 0 6px;color:#0f3d5e;border-bottom:1px solid #cbd5e1;padding-bottom:4px;break-after:avoid}
.sub{color:#475569;margin:0 0 12px}
.totals{display:flex;gap:10px;margin-bottom:10px} .totals div{flex:1;border:1px solid #e2e8f0;border-radius:8px;padding:9px 12px;background:#fff}
.totals b{display:block;font-size:22px;line-height:1.1} .totals .ok b{color:#15803d} .totals .high b{color:#b91c1c} .totals .none b{color:#475569}
.attention{border:1px solid #fecaca;background:#fff7f7;border-radius:8px;padding:9px 12px} .attention.clear{border-color:#bbf7d0;background:#f6fef9}
.attention ul{margin:5px 0 0;padding:0;list-style:none;columns:2;column-gap:24px} .attention li{break-inside:avoid;padding:1.5px 0}
.attention em{font-style:normal;font-weight:700} em.low{color:#b45309} em.high{color:#b91c1c}
.result{border:1px solid #e2e8f0;border-left:4px solid #cbd5e1;border-radius:6px;padding:7px 10px;margin-bottom:6px;break-inside:avoid;background:#fff}
.result.ok{border-left-color:#22c55e} .result.low{border-left-color:#f59e0b} .result.high{border-left-color:#ef4444}
.row{display:flex;align-items:center;gap:10px} .name{flex:1.25;font-weight:700;overflow-wrap:anywhere;min-width:0} .value{flex:.85;font-size:13.5px;font-weight:700;overflow-wrap:anywhere;min-width:0}
.value small{font-size:10px;font-weight:400;color:#475569} .mid{flex:1.7;min-width:0} .ref{font-size:10px;color:#475569;overflow-wrap:anywhere}
.pill{width:84px;text-align:center;border-radius:99px;padding:2.5px 0;font-size:10px;font-weight:700} .pill.ok{background:#dcfce7;color:#166534} .pill.low{background:#fef3c7;color:#92400e} .pill.high{background:#fee2e2;color:#991b1b} .pill.none{background:#f1f5f9;color:#475569}
.bar{position:relative;height:8px;display:flex} .bar i{display:block;height:100%} .z-low{background:#fbbf24} .z-ok{background:#4ade80} .z-high{background:#f87171}
.pin{position:absolute;top:-3px;width:14px;height:14px;margin-left:-7px;border-radius:50%;background:#fff;border:4px solid #475569} .pin.ok{border-color:#15803d} .pin.low{border-color:#b45309} .pin.high{border-color:#b91c1c}
.ticks{position:relative;height:13px;margin-top:3px} .tick{position:absolute;transform:translateX(-50%);font-size:9px;color:#475569}
.more{display:flex;gap:14px;align-items:center;margin-top:5px;color:#334155} .more>div{flex:1;min-width:0} .more p{margin:0 0 3px} .more small{color:#475569;font-size:9.5px} .more svg{flex:none} svg text{font-family:Arial,Helvetica,sans-serif;text-anchor:middle} .v{font-size:9px;fill:#475569} .v.now{font-weight:700;fill:#0f172a} .d{font-size:8px;fill:#64748b}
.foot{margin-top:14px;border-top:1px solid #cbd5e1;padding-top:8px;color:#475569;font-size:10px;break-inside:avoid}`;

export const renderSmartReportBody = (data) => {
    const { totals, results } = data;
    const outside = results.filter((r) => ["low", "high", "abnormal"].includes(r.status));
    const groups = new Map();
    results.forEach((r) => groups.set(r.heading, [...(groups.get(r.heading) || []), r]));

    const attention = outside.length
        ? `<div class="attention"><strong>Results outside the reference range</strong><ul>${outside.map((r) =>
            `<li>${escapeHtml(r.name)}: ${escapeHtml(r.value)} ${escapeHtml(r.unit)} <em class="${STATUS[r.status].cls}">${STATUS[r.status].label}</em></li>`).join("")}</ul></div>`
        : totals.normal
            ? `<div class="attention clear"><strong>${totals.ungraded ? "None of the results that could be graded are outside the reference range." : "All results are within the reference range."}</strong></div>`
            : "";

    const remarks = [
        totals.ungraded ? `${totals.ungraded} result(s) are not graded here because they have no single reference range. Please read them on the lab report.` : "",
        data.pending ? `${data.pending} test(s) are still pending.` : "",
        data.documents ? "Some descriptive results are given only on the lab report." : "",
        data.noteDoctors.length ? `Explanations approved by ${data.noteDoctors.map(escapeHtml).join(", ")}.` : "",
    ].filter(Boolean);

    return `<h1>Smart Report</h1><p class="sub">An easy-to-read view of your lab results</p>
        <div class="totals">
            <div class="ok"><b>${totals.normal}</b>Within range</div>
            <div class="high"><b>${totals.outside}</b>Outside range</div>
            <div class="none"><b>${totals.ungraded}</b>Not graded</div>
        </div>
        ${attention}
        ${[...groups].map(([heading, items]) => `<h2>${escapeHtml(heading)}</h2>${items.map(resultHtml).join("")}`).join("")}
        <div class="foot">${remarks.map((text) => `<div>${text}</div>`).join("")}
            <div><strong>This page supports the signed lab report and does not replace it. It is not a diagnosis. Please discuss your results with your doctor.</strong></div>
        </div>`;
};

export const renderSmartReportHeader = ({ patient }, { topPx, leftPx, rightPx }) => {
    const item = (label, value) => (value ? `<span style="margin-right:14px;"><b>${label}:</b> ${escapeHtml(value)}</span>` : "");
    // Padding, not margin: a collapsing margin would be missing from the measured height.
    return `<div style="width:100%;font-family:Arial,Helvetica,sans-serif;font-size:9px;box-sizing:border-box;padding:${topPx}px ${rightPx}px 0 ${leftPx}px;color:#0f172a;-webkit-print-color-adjust:exact;">
        <div style="border:1px solid #cbd5e1;border-radius:6px;padding:6px 9px;line-height:1.5;">
            ${item("Patient", patient.name)}${item("Age / Sex", [patient.age, patient.gender].filter(Boolean).join(" / "))}${item("Booking ID", patient.bookingId)}${item("Reported", patient.reportedOn)}${item("Ref. by", patient.doctor)}
        </div></div>`;
};

export const renderSmartReportFooter = ({ bottomPx, leftPx, rightPx }) =>
    `<div style="width:100%;font-family:Arial,Helvetica,sans-serif;font-size:8px;color:#475569;">
        <div style="margin:0 ${rightPx}px ${bottomPx}px ${leftPx}px;display:flex;justify-content:space-between;">
            <span>Smart Report. Read with the signed lab report.</span><span>Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
        </div></div>`;

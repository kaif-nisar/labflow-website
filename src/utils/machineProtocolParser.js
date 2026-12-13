/**
 * Machine Protocol Parser for laboratory analyzers.
 *
 * Turns whatever an analyzer sends into a list of samples:
 *   { protocol, samples: [{ sample_id, results, units, flags, ranges, patientId }], warnings }
 *
 * Understands:
 *   - ASTM E1381 / E1394 (framed with STX/ETX/ETB + checksums, or plain records),
 *     custom delimiters from the H record, several orders (samples) per transmission
 *   - HL7 v2.x (with or without MLLP framing), several messages / OBR groups,
 *     LOINC coded OBX identifiers, encapsulated images skipped
 *   - CSV / TSV / semicolon files with a header row (one sample per row)
 *   - Plain "NAME  value  unit" / "NAME: value" print-outs (simple RS-232 analyzers)
 *   - JSON objects / arrays (the /get-result format: { sample_id, KEY: value })
 */

const MAX_VALUE_LENGTH = 500;
const MAX_KEYS_PER_SAMPLE = 400;

const SAMPLE_ID_ALIASES = ["sample_id", "sampleId", "SampleID", "Sample_ID", "sampleid", "barcode", "Barcode", "sid", "SID", "specimen_id", "specimenId"];
const SAMPLE_ID_HEADER_RX = /^(sample[ _.\-]*(id|no\.?|number|code)?|s\.?\s*id|id|id[ _.\-]?no\.?|barcode|bar[ _-]?code|specimen([ _-]?id)?|lab[ _-]?(no|id)\.?|patient[ _-]?id|accession([ _-]?no)?)$/i;
const META_KEY_RX = /^(date|time|date[ _/-]?time|name|patient[ _-]?name|age|sex|gender|operator|user|doctor|dr\.?|ref(\.|erred)?[ _-]?by|page|printed|mode|test[ _-]?mode|serial[ _-]?no\.?|instrument|analyzer|software|version|hospital|lab|department)$/i;

/* ------------------------------------------------------------------ helpers */

function decodeEntities(text) {
    // xss filters may have turned "<5" into "&lt;5" before the value reached us
    return String(text).replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, "\"").replace(/&#39;/g, "'").replace(/&amp;/gi, "&");
}

function cleanValue(value) {
    if (value === undefined || value === null) return "";
    if (typeof value === "number" || typeof value === "boolean") return String(value);
    if (typeof value !== "string") return "";
    return decodeEntities(value).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "").trim();
}

function newSample(sampleId = "", patientId = "") {
    return { sample_id: sampleId, patientId, results: {}, units: {}, flags: {}, ranges: {}, order: [] };
}

function addResult(sample, key, value, extra = {}, warnings = null) {
    const k = String(key || "").trim();
    const v = cleanValue(value);
    if (!k || v === "") return false;
    if (v.length > MAX_VALUE_LENGTH) {
        if (warnings) warnings.push(`"${k}" was skipped (value too long - graph or image data)`);
        return false;
    }
    if (!(k in sample.results) && sample.order.length >= MAX_KEYS_PER_SAMPLE) return false;
    if (!(k in sample.results)) sample.order.push(k);
    sample.results[k] = v;
    if (extra.unit) sample.units[k] = cleanValue(extra.unit);
    if (extra.flag) sample.flags[k] = cleanValue(extra.flag);
    if (extra.range) sample.ranges[k] = cleanValue(extra.range);
    return true;
}

const isNumericCode = (s) => /^[\d.\-\s]+$/.test(String(s || ""));

/** Pick the sample number out of a multi-component ID such as "^^  1234^B" or "1234^1^3". */
function pickAstmId(raw, comp, rep) {
    const first = String(raw || "").split(rep)[0];
    const parts = first.split(comp).map((p) => p.trim());
    if (parts.length === 1) return parts[0];
    // Sysmex style: rack ^ tube position ^ sample number ^ attribute letter (A/B/M)
    if (parts.length >= 4 && /^[A-Za-z]$/.test(parts[3]) && parts[2]) return parts[2];
    let best = "";
    for (const p of parts) if (p.length > best.length) best = p;
    return best;
}

function splitLines(text) {
    return String(text).replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
}

/* --------------------------------------------------------------------- ASTM */

/** Remove E1381 framing: <STX>FN text <ETB|ETX> C1 C2 <CR><LF>. ETB frames continue the record. */
function deframeAstm(text) {
    if (!text.includes("\x02")) return text;
    const frameRx = /\x02([0-7]?)([\s\S]*?)(\x03|\x17)(?:[0-9A-Fa-f]{2})?/g;
    let out = "";
    let match;
    let found = false;
    while ((match = frameRx.exec(text))) {
        found = true;
        let body = match[2];
        if (match[3] === "\x03" && !/[\r\n]$/.test(body)) body += "\r";
        out += body;
    }
    return found ? out : text.replace(/[\x02\x03\x17]/g, "");
}

function parseAstmInternal(rawText, options = {}) {
    const warnings = [];
    const text = deframeAstm(String(rawText || "")).replace(/[\x00-\x09\x0B\x0C\x0E-\x1F\x7F]/g, "");
    const lines = splitLines(text).map((l) => l.trim()).filter(Boolean);

    let field = "|";
    let rep = "\\";
    let comp = "^";
    let esc = "&";
    const headerLine = lines.find((l) => /^[0-7]?H/.test(l));
    if (headerLine) {
        const h = headerLine.replace(/^[0-7]/, "");
        if (h.length >= 5 && !/[A-Za-z0-9\s]/.test(h[1])) {
            field = h[1];
            rep = h[2] || rep;
            comp = h[3] || comp;
            esc = h[4] || esc;
        }
    }
    const unescape = (s) => String(s || "")
        .split(`${esc}F${esc}`).join(field)
        .split(`${esc}S${esc}`).join(comp)
        .split(`${esc}R${esc}`).join(rep)
        .split(`${esc}E${esc}`).join(esc);

    const samples = [];
    let patientId = "";
    let current = null;
    const source = String(options.sampleIdSource || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

    for (const rawLine of lines) {
        const line = rawLine.replace(/^[0-7](?=[A-Za-z][^A-Za-z0-9\s])/, "");
        const type = line[0] ? line[0].toUpperCase() : "";
        if (!/[HPORCLQMS]/.test(type) || line[1] !== field) continue;
        const f = line.split(field); // f[n-1] is ASTM field n

        if (type === "H") {
            continue;
        }
        if (type === "P") {
            const p3 = pickAstmId(f[2], comp, rep);
            const p4 = pickAstmId(f[3], comp, rep);
            const p5 = pickAstmId(f[4], comp, rep);
            patientId = (source === "P4" ? p4 : source === "P5" ? p5 : p3 || p4 || p5) || "";
            current = null;
            continue;
        }
        if (type === "O") {
            const o3 = pickAstmId(f[2], comp, rep);
            const o4 = pickAstmId(f[3], comp, rep);
            let id = o3 || o4;
            if (source === "O3") id = o3;
            else if (source === "O4") id = o4;
            else if (/^P[345]$/.test(source)) id = patientId;
            current = newSample(unescape(id || patientId), patientId);
            samples.push(current);
            continue;
        }
        if (type === "R") {
            if (!current) {
                current = newSample(patientId, patientId);
                samples.push(current);
            }
            const testParts = String(f[2] || "").split(rep)[0].split(comp).map((p) => unescape(p).trim());
            const ordered = [testParts[3], testParts[4], ...testParts].filter((p) => p);
            const key = ordered.find((p) => !isNumericCode(p)) || ordered[0] || "";
            const valueParts = String(f[3] || "").split(rep)[0].split(comp).map((p) => p.trim());
            const value = unescape(valueParts.find((p) => p !== "") || "");
            const status = String(f[8] || "").trim().toUpperCase();
            if (status === "X" || status === "D") continue; // test could not be done / deleted
            addResult(current, key, value, {
                unit: unescape(String(f[4] || "").split(comp)[0]),
                range: unescape(f[5] || ""),
                flag: unescape(String(f[6] || "").split(rep)[0]),
            }, warnings);
            continue;
        }
        if (type === "L") {
            current = null;
        }
    }

    return { protocol: "ASTM", samples, warnings };
}

/* ---------------------------------------------------------------------- HL7 */

function parseHl7Internal(rawText, options = {}) {
    const warnings = [];
    const text = String(rawText || "").replace(/[\x0B\x1C]/g, "\r").replace(/[\x00-\x09\x0C\x0E-\x1F\x7F]/g, "");
    const segments = splitLines(text).map((s) => s.trim()).filter(Boolean);

    let field = "|";
    let comp = "^";
    let rep = "~";
    let esc = "\\";
    let sub = "&";
    const unescape = (s) => String(s || "")
        .split(`${esc}F${esc}`).join(field)
        .split(`${esc}S${esc}`).join(comp)
        .split(`${esc}T${esc}`).join(sub)
        .split(`${esc}R${esc}`).join(rep)
        .split(`${esc}E${esc}`).join(esc);
    const firstComp = (v) => unescape(String(v || "").split(rep)[0].split(comp)[0]).trim();
    const source = String(options.sampleIdSource || "").toUpperCase().replace(/[^A-Z0-9]/g, "");

    const samples = [];
    let patientId = "";
    let current = null;

    for (const seg of segments) {
        const name = seg.slice(0, 3).toUpperCase();
        if (name === "MSH") {
            field = seg[3] || "|";
            const enc = seg.slice(4).split(field)[0];
            comp = enc[0] || "^";
            rep = enc[1] || "~";
            esc = enc[2] || "\\";
            sub = enc[3] || "&";
            patientId = "";
            current = null;
            continue;
        }
        if (seg[3] !== field) continue;
        const f = seg.split(field); // f[n] is field n

        if (name === "PID") {
            const pid3 = firstComp(f[3]);
            const pid2 = firstComp(f[2]);
            const pid4 = firstComp(f[4]);
            patientId = (source === "PID2" ? pid2 : source === "PID3" ? pid3 : pid3 || pid2 || pid4) || "";
            continue;
        }
        if (name === "OBR" || name === "SPM") {
            let id = "";
            if (name === "OBR") {
                const obr3 = firstComp(f[3]);
                const obr2 = firstComp(f[2]);
                id = source === "OBR2" ? obr2 : source === "OBR3" ? obr3 : /^PID[234]$/.test(source) ? patientId : obr3 || obr2;
            } else {
                id = firstComp(f[2]);
                if (current && !current.order.length) {
                    if (!current.sample_id) current.sample_id = id;
                    continue;
                }
            }
            current = newSample(id || patientId, patientId);
            samples.push(current);
            continue;
        }
        if (name === "OBX") {
            if (!current) {
                current = newSample(patientId, patientId);
                samples.push(current);
            }
            const valueType = String(f[2] || "").trim().toUpperCase();
            if (["ED", "RP", "NA", "MA"].includes(valueType)) continue; // images / pointers
            const idParts = String(f[3] || "").split(rep)[0].split(comp).map((p) => unescape(p).trim());
            const [code = "", label = "", system = ""] = idParts;
            let key = code;
            if (!code || isNumericCode(code) || /^\d{1,7}-\d$/.test(code) || /^(LN|LOINC)$/i.test(system)) key = label || code;
            if (!key) key = idParts.find(Boolean) || "";
            const status = String(f[11] || "").trim().toUpperCase();
            if (status === "X" || status === "D") continue;
            const value = String(f[5] || "").split(rep)[0];
            const valueText = valueType === "CE" || valueType === "CWE" ? (value.split(comp)[1] || value.split(comp)[0]) : value;
            addResult(current, key, unescape(valueText), {
                unit: firstComp(f[6]),
                range: unescape(String(f[7] || "")),
                flag: firstComp(f[8]),
            }, warnings);
        }
    }

    return { protocol: "HL7", samples, warnings };
}

/* ---------------------------------------------------------------- CSV / text */

function splitCsvLine(line, delimiter) {
    const cells = [];
    let cur = "";
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
        const ch = line[i];
        if (quoted) {
            if (ch === "\"" && line[i + 1] === "\"") {
                cur += "\"";
                i += 1;
            } else if (ch === "\"") {
                quoted = false;
            } else {
                cur += ch;
            }
        } else if (ch === "\"" && cur.trim() === "") {
            quoted = true;
            cur = "";
        } else if (ch === delimiter) {
            cells.push(cur.trim());
            cur = "";
        } else {
            cur += ch;
        }
    }
    cells.push(cur.trim());
    return cells;
}

function detectDelimiter(lines) {
    const candidates = [",", ";", "\t"];
    let best = null;
    let bestScore = 0;
    for (const d of candidates) {
        const counts = lines.slice(0, 6).map((l) => splitCsvLine(l, d).length);
        const min = Math.min(...counts);
        if (min < 2) continue;
        const consistent = counts.filter((c) => c === counts[0]).length;
        const score = min * 10 + consistent;
        if (score > bestScore) {
            best = d;
            bestScore = score;
        }
    }
    return best;
}

const looksLikeValue = (s) => /^[<>+\-]?\s*\d/.test(String(s).trim()) || /^(neg(ative)?|pos(itive)?|nil|trace|normal|abnormal|absent|present|reactive|non[ -]?reactive|clear|turbid|pale|yellow|straw)$/i.test(String(s).trim());

function parseDelimited(text, options = {}) {
    const lines = splitLines(text).map((l) => l.replace(/^﻿/, "")).filter((l) => l.trim());
    if (lines.length < 2) return null;
    const delimiter = detectDelimiter(lines);
    if (!delimiter) return null;
    const rows = lines.map((l) => splitCsvLine(l, delimiter));
    const warnings = [];

    // Vertical layout: one "Name,Value[,Unit]" per line (2-column files are always read this way)
    const width = Math.max(...rows.map((r) => r.length));
    const kvShape = rows.every((r) => r.length >= 2 && r.length <= 3 && r[0] && !looksLikeValue(r[0]));
    if (kvShape && (width === 2 || looksLikeValue(rows[0][1]) || rows[0].length < width || rows[0][2] === "")) {
        return parseKeyValueRows(rows.map((r) => ({ key: r[0], value: r[1], unit: r[2] || "" })), options, "CSV");
    }
    // Horizontal layout: header row of names, then one sample per row
    const headerIsNames = rows[0].filter((c) => c && !looksLikeValue(c)).length >= Math.ceil(rows[0].length * 0.6);
    if (!headerIsNames) return null;

    const header = rows[0];
    const wanted = String(options.sampleIdField || "").trim().toLowerCase();
    let idCol = header.findIndex((h) => wanted && h.trim().toLowerCase() === wanted);
    if (idCol < 0) idCol = header.findIndex((h) => SAMPLE_ID_HEADER_RX.test(h.trim()));
    if (idCol < 0 && /(^|[\s_])(id|no\.?|#)$/i.test(header[0])) idCol = 0;
    if (idCol < 0) warnings.push("No sample ID column found - name a column \"Sample ID\" or set the Sample ID field");

    const samples = [];
    for (const row of rows.slice(1)) {
        const sample = newSample(idCol >= 0 ? cleanValue(row[idCol] || "") : "");
        header.forEach((h, i) => {
            if (i === idCol || !h) return;
            if (META_KEY_RX.test(h.trim())) return;
            addResult(sample, h, row[i], {}, warnings);
        });
        if (sample.order.length) samples.push(sample);
    }
    return { protocol: "CSV", samples, warnings };
}

function parseKeyValueRows(entries, options = {}, protocol = "TEXT") {
    const warnings = [];
    const samples = [];
    let current = null;
    const wanted = String(options.sampleIdField || "").trim().toLowerCase();
    for (const { key, value, unit } of entries) {
        const k = String(key || "").trim().replace(/[:=]+$/, "").trim();
        const v = cleanValue(value);
        if (!k || v === "") continue;
        const isId = (wanted && k.toLowerCase() === wanted) || SAMPLE_ID_HEADER_RX.test(k) || SAMPLE_ID_ALIASES.includes(k);
        if (isId) {
            if (!current || current.order.length) {
                current = newSample(v);
                samples.push(current);
            } else {
                current.sample_id = v;
            }
            continue;
        }
        if (META_KEY_RX.test(k)) continue;
        if (!current) {
            current = newSample("");
            samples.push(current);
        }
        addResult(current, k, v, { unit }, warnings);
    }
    return { protocol, samples: samples.filter((s) => s.order.length), warnings };
}

function parsePlainText(text, options = {}) {
    const entries = [];
    for (const raw of splitLines(text)) {
        const line = raw.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "").trim();
        if (!line || line.length > 160) continue;
        let m = line.match(/^([A-Za-z][\w%#+\-./() ]{0,40}?)\s*[:=]\s*(\S.*?)\s*$/);
        if (m) {
            const rest = m[2].match(/^([<>+\-]?\s*\d[\d.,]*)\s+(\S{1,16})$/);
            entries.push(rest ? { key: m[1], value: rest[1].replace(/\s+/g, ""), unit: rest[2] } : { key: m[1], value: m[2], unit: "" });
            continue;
        }
        m = line.match(/^([A-Za-z][\w%#+\-./()]{0,24}(?: [A-Za-z%#()][\w%#+\-./()]{0,15}){0,2})\s+([<>+\-]?\d[\d.,]*|neg(?:ative)?|pos(?:itive)?|nil|trace|normal)(?:\s+(\S{1,16}))?(?:\s+[HLN*!])?$/i);
        if (m) entries.push({ key: m[1], value: m[2], unit: m[3] || "" });
    }
    const parsed = parseKeyValueRows(entries, options, "TEXT");
    return parsed.samples.length ? parsed : null;
}

/* --------------------------------------------------------------------- JSON */

const META_JSON_KEYS = new Set(["rawData", "raw", "protocol", "messageId", "source", "bridgeVersion", "connectorId", "deviceFingerprint"]);

function parseJsonValue(input, options = {}) {
    const warnings = [];
    const samples = [];
    const wanted = String(options.sampleIdField || "").trim();

    const takeObject = (obj) => {
        if (!obj || typeof obj !== "object" || Array.isArray(obj)) return;
        let id = "";
        if (wanted && obj[wanted] !== undefined && typeof obj[wanted] !== "object") id = cleanValue(obj[wanted]);
        if (!id) {
            for (const alias of SAMPLE_ID_ALIASES) {
                if (obj[alias] !== undefined && obj[alias] !== null && typeof obj[alias] !== "object" && cleanValue(obj[alias])) {
                    id = cleanValue(obj[alias]);
                    break;
                }
            }
        }
        const sample = newSample(id);
        const addFrom = (source) => {
            for (const [key, raw] of Object.entries(source)) {
                if (key === wanted || SAMPLE_ID_ALIASES.includes(key) || META_JSON_KEYS.has(key) || key.startsWith("_")) continue;
                if (raw && typeof raw === "object" && !Array.isArray(raw)) {
                    if ("value" in raw || "result" in raw) addResult(sample, key, raw.value ?? raw.result, { unit: raw.unit || raw.units, flag: raw.flag, range: raw.range || raw.referenceRange }, warnings);
                    continue;
                }
                if (Array.isArray(raw)) continue;
                addResult(sample, key, raw, {}, warnings);
            }
        };
        if (obj.results && typeof obj.results === "object") {
            if (Array.isArray(obj.results)) {
                for (const item of obj.results) {
                    if (!item || typeof item !== "object") continue;
                    const key = item.code || item.test || item.name || item.parameter || item.key || item.id;
                    addResult(sample, key, item.value ?? item.result, { unit: item.unit || item.units, flag: item.flag, range: item.range || item.referenceRange }, warnings);
                }
            } else {
                addFrom(obj.results);
            }
            for (const [key, raw] of Object.entries(obj)) {
                if (key === "results") continue;
                if (raw !== null && typeof raw !== "object" && !SAMPLE_ID_ALIASES.includes(key) && key !== wanted && !META_JSON_KEYS.has(key) && !key.startsWith("_") && !(key in sample.results)) addResult(sample, key, raw, {}, warnings);
            }
        } else {
            addFrom(obj);
        }
        if (sample.order.length) samples.push(sample);
    };

    if (Array.isArray(input)) {
        for (const item of input) {
            if (typeof item === "string") {
                const nested = parseMachineMessage(item, options);
                samples.push(...nested.samples);
                warnings.push(...nested.warnings);
            } else {
                takeObject(item);
            }
        }
    } else {
        takeObject(input);
    }
    return { protocol: "JSON", samples, warnings };
}

/* ---------------------------------------------------------------- detection */

export function detectProtocol(text) {
    const t = String(text || "");
    const stripped = t.replace(/[\x0B\x1C]/g, "").trim();
    if (/^[\[{]/.test(stripped)) return "JSON";
    if (/(^|[\r\n\x02\x0B])[0-7]?MSH[^A-Za-z0-9\s]/.test(t)) return "HL7";
    if (/(^|[\r\n\x02\x17])[0-7]?H[^A-Za-z0-9\s][^A-Za-z0-9\s]{2}/.test(t) || /(^|[\r\n\x02])[0-7]?[PO]\|[^\r\n]*[\r\n]+[0-7]?R\|/.test(t)) return "ASTM";
    return "TEXT";
}

const HINTS = { astm_e1394: "ASTM", hl7_v2: "HL7", json_rest: "JSON", csv_flat: "CSV" };

/**
 * Parse anything an analyzer / bridge / API client sends.
 * @param {string|object|Array|Buffer} input
 * @param {{ protocolHint?: string, sampleIdField?: string, sampleIdSource?: string }} options
 */
export function parseMachineMessage(input, options = {}) {
    const empty = (protocol, warning) => ({ protocol, samples: [], warnings: warning ? [warning] : [] });
    if (input === undefined || input === null) return empty("UNKNOWN", "Nothing was received");

    if (Buffer.isBuffer(input)) input = input.toString("utf8");

    if (typeof input === "object") {
        if (!Array.isArray(input) && typeof input.rawData === "string") {
            return parseMachineMessage(input.rawData, { ...options, protocolHint: options.protocolHint || input.protocol });
        }
        return parseJsonValue(input, options);
    }

    const text = String(input);
    if (!text.trim()) return empty("UNKNOWN", "Nothing was received");

    const hint = HINTS[options.protocolHint] || String(options.protocolHint || "").toUpperCase();
    const detected = detectProtocol(text);

    if (detected === "JSON" || hint === "JSON") {
        try {
            return parseJsonValue(JSON.parse(text.replace(/[\x0B\x1C]/g, "").trim()), options);
        } catch (_) {
            if (detected === "JSON") return empty("JSON", "The data looked like JSON but could not be read");
        }
    }
    if (detected === "HL7") return parseHl7Internal(text, options);
    if (detected === "ASTM") return parseAstmInternal(text, options);

    const delimited = parseDelimited(text, options);
    if (delimited && delimited.samples.length) return delimited;
    const plain = parsePlainText(text, options);
    if (plain) return plain;
    return empty(hint || "TEXT", "No test results could be read from this data");
}

/* ------------------------------------------------- legacy exports (old API) */

function legacyShape(parsed) {
    const first = parsed.samples[0];
    if (!first) return { protocol: parsed.protocol, sample_id: "", results: {}, units: {}, flags: {}, patient: {} };
    return { protocol: parsed.protocol, sample_id: first.sample_id, results: first.results, units: first.units, flags: first.flags, patient: { id: first.patientId } };
}

export function parseASTM(rawMessage) {
    if (!rawMessage) return null;
    return legacyShape(parseAstmInternal(rawMessage));
}

export function parseHL7(rawMessage) {
    if (!rawMessage) return null;
    return legacyShape(parseHl7Internal(rawMessage));
}

export function autoParseMachineData(rawInput) {
    if (!rawInput) return null;
    const parsed = parseMachineMessage(rawInput);
    if (!parsed.samples.length) return null;
    return legacyShape(parsed);
}

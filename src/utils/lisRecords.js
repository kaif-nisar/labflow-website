/**
 * One place that turns analyzer data into the documents saved in the
 * `lisdatas` collection. Lab Report -> "Get LIS" reads exactly this shape:
 *
 *   lisData: {
 *     sample_id: "12345",          // the barcode printed on the sample
 *     WBC: "7.4", TLC: "7.4", ...  // machine key + mapped test short name
 *     _protocol, _units, _flags, _ranges, _tenantId, _connectorId, ...   (meta, "_" prefix)
 *   }
 */
import { parseMachineMessage } from "./machineProtocolParser.js";

export const MAX_SAMPLES_PER_MESSAGE = 500;

/** Mongo-safe field name: no leading "$", no ".", never "_..." (meta) or "sample_id". */
export function safeKey(key) {
    let k = String(key ?? "").replace(/[\x00-\x1F\x7F]/g, "").trim();
    k = k.replace(/\./g, "_").replace(/^\$+/, "");
    if (!k) return "";
    if (k.startsWith("_") || k === "sample_id") k = `x${k}`;
    return k.slice(0, 80);
}

function safeMap(map) {
    const out = {};
    for (const [k, v] of Object.entries(map || {})) {
        const key = safeKey(k);
        if (key && v !== undefined && v !== null && String(v) !== "") out[key] = String(v).slice(0, 200);
    }
    return out;
}

/** Copy every mapped machine key to its LabFlow test short name (case-insensitive). */
export function applyParamMapping(results, units, paramMappings = []) {
    const mapped = { ...results };
    const mappedUnits = { ...units };
    const hits = [];
    if (!Array.isArray(paramMappings) || !paramMappings.length) return { results: mapped, units: mappedUnits, hits };
    const lowerIndex = new Map(Object.keys(results).map((k) => [k.toLowerCase(), k]));
    for (const m of paramMappings) {
        const machineKey = String(m?.machineKey || "").trim();
        const testShortName = String(m?.testShortName || "").trim();
        if (!machineKey || !testShortName) continue;
        const found = Object.prototype.hasOwnProperty.call(results, machineKey) ? machineKey : lowerIndex.get(machineKey.toLowerCase());
        if (found === undefined) continue;
        mapped[testShortName] = results[found];
        if (m.unit) mappedUnits[testShortName] = String(m.unit);
        else if (units[found]) mappedUnits[testShortName] = units[found];
        hits.push({ machineKey: found, testShortName });
    }
    return { results: mapped, units: mappedUnits, hits };
}

/**
 * Parse + map + stamp. Returns { protocol, records, samples, warnings }.
 * `records` are ready for lisdata.insertMany(records.map(r => ({ lisData: r })))
 */
export function buildLisRecords(input, { connector = null, tenantId = null, source = "api", messageId = "", protocolHint = "" } = {}) {
    const parsed = parseMachineMessage(input, {
        protocolHint: protocolHint || (connector?.protocol && connector.protocol !== "auto" ? connector.protocol : ""),
        sampleIdField: connector?.sampleIdField && connector.sampleIdField !== "sample_id" ? connector.sampleIdField : "",
        sampleIdSource: connector?.sampleIdSource || "",
    });
    const warnings = [...parsed.warnings];
    const receivedAt = new Date().toISOString();
    const samples = parsed.samples.slice(0, MAX_SAMPLES_PER_MESSAGE);
    if (parsed.samples.length > MAX_SAMPLES_PER_MESSAGE) warnings.push(`Only the first ${MAX_SAMPLES_PER_MESSAGE} samples of this message were saved`);

    const records = [];
    const summary = [];
    samples.forEach((sample, index) => {
        const { results, units, hits } = applyParamMapping(sample.results, sample.units, connector?.paramMappings);
        const sampleId = String(sample.sample_id || "").trim().slice(0, 120);
        if (!sampleId) warnings.push("A result set arrived without a sample ID / barcode - it was saved but Lab Report cannot find it. Check the barcode setting on the analyzer.");
        const record = { sample_id: sampleId };
        for (const [k, v] of Object.entries(results)) {
            const key = safeKey(k);
            if (key) record[key] = v;
        }
        record._protocol = parsed.protocol;
        const u = safeMap(units);
        const f = safeMap(sample.flags);
        const r = safeMap(sample.ranges);
        if (Object.keys(u).length) record._units = u;
        if (Object.keys(f).length) record._flags = f;
        if (Object.keys(r).length) record._ranges = r;
        if (sample.patientId && sample.patientId !== sampleId) record._patientId = String(sample.patientId).slice(0, 120);
        record._parameters = Object.keys(sample.results).length;
        if (hits.length) record._mapped = hits.length;
        record._source = source;
        record._receivedAt = receivedAt;
        if (tenantId) record._tenantId = String(tenantId);
        if (connector) {
            record._connectorId = String(connector._id);
            record._connectorName = connector.machineName;
        }
        if (messageId) {
            record._messageId = String(messageId).slice(0, 120);
            if (samples.length > 1) record._messagePart = index;
        }
        records.push(record);
        summary.push({
            sample_id: sampleId,
            parameters: Object.keys(sample.results).length,
            mapped: hits,
            keys: Object.keys(sample.results),
            values: sample.results,
            units: sample.units,
            flags: sample.flags,
        });
    });

    return { protocol: parsed.protocol, records, samples: summary, warnings: [...new Set(warnings)] };
}

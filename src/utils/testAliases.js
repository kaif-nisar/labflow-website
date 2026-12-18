/* ==========================================================================
   Other names of a test ("aliases"): what the counter types to find it
   ("Hemogram" for CBC, "Sonography KUB" for USG KUB). Search-only data: they
   never print on a report or a bill.
   ========================================================================== */
import { getStarterStudy } from "./radiology/catalog.js";

export const MAX_ALIASES = 20;
export const MAX_ALIAS_LENGTH = 80;

const squash = (value) => String(value ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim();

/**
 * Accepts an array or a string separated by commas / new lines / semicolons.
 * Returns undefined when the field was not sent (so an edit leaves it alone),
 * otherwise a clean, de-duplicated list without the test's own name.
 */
export function cleanAliases(raw, { name = "", shortName = "" } = {}) {
    if (raw === undefined || raw === null) return undefined;
    const parts = Array.isArray(raw) ? raw : String(raw).split(/[,;\n\r]+/);
    const own = new Set([squash(name).toLowerCase(), squash(shortName).toLowerCase()].filter(Boolean));
    const seen = new Set();
    const out = [];
    for (const part of parts) {
        const text = squash(part).slice(0, MAX_ALIAS_LENGTH);
        const key = text.toLowerCase();
        if (!text || own.has(key) || seen.has(key)) continue;
        seen.add(key);
        out.push(text);
        if (out.length >= MAX_ALIASES) break;
    }
    return out;
}

/**
 * Names the booking search knows a test by: its own aliases, plus those of
 * the starter radiology study it was installed from (tests installed before
 * aliases existed get them too).
 */
export function searchAliasesForTest(doc) {
    const own = Array.isArray(doc?.aliases) ? doc.aliases : [];
    const key = doc?.radiology?.catalogKey;
    const starter = key ? getStarterStudy(key)?.aliases || [] : [];
    if (!starter.length) return own;
    return cleanAliases([...own, ...starter], { name: doc?.Name, shortName: doc?.Short_name }) || own;
}

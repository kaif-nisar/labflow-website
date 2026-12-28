/* ==========================================================================
   Radiology rich text: decoding + whitelist sanitising
   --------------------------------------------------------------------------
   The editor sends section HTML as encodeURIComponent(html) because the
   global xss-clean middleware rewrites "<" to "&lt;" in every request body
   string. Here the text is decoded and then reduced to a small whitelist of
   formatting tags (bold, italic, underline, lists, tables, headings) and four
   fixed text colours, so what
   is stored is exactly what prints - and nothing executable.
   ========================================================================== */
import * as cheerio from "cheerio";

const ALLOWED_TAGS = new Set([
    "p", "br", "div", "span",
    "b", "strong", "i", "em", "u", "s", "sub", "sup",
    "ul", "ol", "li",
    "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "colgroup", "col",
    "h3", "h4", "blockquote", "hr",
]);

// removed together with everything inside them
const DROP_WITH_CONTENT = new Set([
    "script", "style", "iframe", "frame", "frameset", "object", "embed", "applet",
    "noscript", "template", "svg", "math", "form", "input", "button", "select",
    "textarea", "option", "link", "meta", "title", "head", "base", "audio", "video",
    "source", "track", "canvas", "img", "picture", "map", "area", "portal",
]);

const ALLOWED_ATTRS = {
    td: new Set(["colspan", "rowspan", "style"]),
    th: new Set(["colspan", "rowspan", "style"]),
    col: new Set(["span", "style"]),
    "*": new Set(["style"]),
};

const ALLOWED_STYLE_PROPS = new Set(["text-align", "font-weight", "font-style", "text-decoration", "text-decoration-line", "vertical-align", "width"]);
// Text colours are a fixed set (the editor's Abnormal / Highlight / Blue
// buttons), so pasted Word colours never reach a report.
export const ABNORMAL_COLOR = "#b91c1c";
const ALLOWED_COLORS = { color: new Set([ABNORMAL_COLOR, "#1d4ed8"]), "background-color": new Set(["#fee2e2", "#fef08a"]) };
const toHex = (value) => {
    const m = /^rgb\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*\)$/i.exec(value);
    return m ? `#${m.slice(1).map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("")}` : value.toLowerCase();
};
const SAFE_STYLE_VALUE = /^[#%.,\-\w\s()]*$/;

export const MAX_SECTION_HTML = 100 * 1024;

const sanitizeStyle = (styleValue = "") => {
    const kept = [];
    for (const decl of String(styleValue).split(";")) {
        const idx = decl.indexOf(":");
        if (idx <= 0) continue;
        const prop = decl.slice(0, idx).trim().toLowerCase();
        const value = decl.slice(idx + 1).trim();
        if (ALLOWED_COLORS[prop]) {
            const color = toHex(value);
            if (ALLOWED_COLORS[prop].has(color)) kept.push(`${prop}: ${color}`);
            continue;
        }
        if (!ALLOWED_STYLE_PROPS.has(prop)) continue;
        if (!value || value.length > 40 || !SAFE_STYLE_VALUE.test(value)) continue;
        if (/url|expression|javascript/i.test(value)) continue;
        kept.push(`${prop}: ${value}`);
    }
    return kept.join("; ");
};

/**
 * encodeURIComponent'd (or plain) HTML from the client -> plain HTML.
 * Falls back to undoing xss-clean's "&lt;" escaping for unencoded input.
 */
export function decodeClientHtml(value) {
    if (value === undefined || value === null) return "";
    const raw = String(value);
    if (/%[0-9a-f]{2}/i.test(raw) && !/[<>]/.test(raw)) {
        try {
            return decodeURIComponent(raw);
        } catch {
            /* not URI-encoded after all */
        }
    }
    return raw.replace(/&lt;/g, "<").replace(/&gt;/g, ">");
}

/** Whitelist-sanitises section HTML. Returns "" for empty / whitespace-only content. */
export function sanitizeRichHtml(input) {
    let html = String(input || "");
    if (!html.trim()) return "";
    if (html.length > MAX_SECTION_HTML * 2) html = html.slice(0, MAX_SECTION_HTML * 2);

    const $ = cheerio.load(html, null, false);

    $("*").contents().filter((_, node) => node.type === "comment").remove();
    $.root().contents().filter((_, node) => node.type === "comment").remove();

    // deepest elements first, so unwrapping never skips a child
    const elements = $.root().find("*").toArray().reverse();
    for (const el of elements) {
        const tag = String(el.tagName || el.name || "").toLowerCase();
        const node = $(el);
        if (DROP_WITH_CONTENT.has(tag)) {
            node.remove();
            continue;
        }
        if (!ALLOWED_TAGS.has(tag)) {
            node.replaceWith(node.contents());
            continue;
        }
        const allowed = ALLOWED_ATTRS[tag] || ALLOWED_ATTRS["*"];
        for (const name of Object.keys(el.attribs || {})) {
            const lower = name.toLowerCase();
            if (!allowed.has(lower) && !ALLOWED_ATTRS["*"].has(lower)) {
                node.removeAttr(name);
                continue;
            }
            if (lower === "style") {
                const cleaned = sanitizeStyle(el.attribs[name]);
                if (cleaned) node.attr("style", cleaned);
                else node.removeAttr(name);
            } else if (lower === "colspan" || lower === "rowspan" || lower === "span") {
                const n = Number.parseInt(el.attribs[name], 10);
                if (Number.isFinite(n) && n > 0 && n <= 20) node.attr(lower, String(n));
                else node.removeAttr(name);
            }
        }
    }

    let out = $.html() || "";
    if (out.length > MAX_SECTION_HTML) {
        throw Object.assign(new Error("A report section is too long (limit 100 KB)."), { statusCode: 413 });
    }
    if (!htmlToText(out)) {
        // keep tables / rules that carry structure even without text (follicular chart)
        if (!/<(table|hr)\b/i.test(out)) return "";
    }
    return out;
}

/** Decode + sanitise in one step (request bodies). */
export const cleanClientHtml = (value) => sanitizeRichHtml(decodeClientHtml(value));

/** Plain text of report HTML (search, validation, the PC&PNDT word check). */
export function htmlToText(html) {
    return String(html || "")
        .replace(/<\s*br\s*\/?>/gi, "\n")
        .replace(/<\/(p|div|li|tr|h3|h4)>/gi, "\n")
        .replace(/<[^>]*>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/&quot;/gi, '"')
        .replace(/&#39;/gi, "'")
        .replace(/[ \t]+/g, " ")
        .replace(/\n\s*\n+/g, "\n")
        .trim();
}

/** Plain string from a request (xss-clean escapes "<" in every string). */
/**
 * A woman's name for Form F without the salutation the booking stored with it
 * ("Mrs. Sunita Devi" -> "Sunita Devi"): the form prints its own "Mrs. / Ms.".
 */
export function withoutSalutation(name) {
    let out = String(name ?? "").trim();
    for (let i = 0; i < 2; i += 1) out = out.replace(/^(mrs|mr|ms|miss|smt|shrimati|kumari|km|mst|mx)\.?\s+/i, "");
    return out;
}

export function cleanText(value, max = 500) {
    if (value === undefined || value === null) return "";
    return String(value)
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "")
        .trim()
        .slice(0, max);
}

export const escapeHtml = (value) =>
    String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");

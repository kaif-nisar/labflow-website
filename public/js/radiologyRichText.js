/* ==========================================================================
   LabFlow radiology rich text (no library)
   --------------------------------------------------------------------------
   A small contenteditable editor for report sections and template texts:
   bold / italic / underline, bullet and numbered lists, simple tables,
   remove formatting. Pasted content is reduced to the same whitelist the
   server keeps (src/utils/radiology/sanitize.js), so the screen shows what
   will print. Typing ;shortcut followed by Space / Enter / Tab expands a
   phrase from the library.

   window.LabFlowRichText.create(host, {
       html, placeholder, ariaLabel, onChange(html), onFocus(),
       findPhrase(shortcut) -> { html } | null,
       onShortcutMissing(shortcut)
   }) -> { el, getHtml(), setHtml(html), insertHtml(html), focus(), isEmpty(), destroy() }
   ========================================================================== */
(function (global) {
    "use strict";
    if (global.LabFlowRichText) return;

    const ALLOWED = new Set(["P", "BR", "DIV", "SPAN", "B", "STRONG", "I", "EM", "U", "S", "SUB", "SUP", "UL", "OL", "LI", "TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TH", "TD", "CAPTION", "COLGROUP", "COL", "H3", "H4", "BLOCKQUOTE", "HR"]);
    const DROP = new Set(["SCRIPT", "STYLE", "IFRAME", "OBJECT", "EMBED", "NOSCRIPT", "TEMPLATE", "SVG", "MATH", "FORM", "INPUT", "BUTTON", "SELECT", "TEXTAREA", "LINK", "META", "TITLE", "HEAD", "IMG", "PICTURE", "VIDEO", "AUDIO", "CANVAS"]);
    const STYLE_PROPS = ["text-align", "font-weight", "font-style", "text-decoration", "vertical-align"];

    // same fixed colours as the server (sanitize.js); anything else is dropped
    const ABNORMAL = "#b91c1c";
    const COLORS = { color: new Set([ABNORMAL, "#1d4ed8"]), "background-color": new Set(["#fee2e2", "#fef08a"]) };
    const toHex = (value) => {
        const m = /^rgb\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)\s*\)$/i.exec(value || "");
        return m ? `#${m.slice(1).map((n) => Number(n).toString(16).padStart(2, "0")).join("")}` : String(value || "").toLowerCase();
    };

    function sanitize(html) {
        const doc = new DOMParser().parseFromString(`<body>${String(html || "")}</body>`, "text/html");
        const walk = (node) => {
            for (const child of Array.from(node.childNodes)) {
                if (child.nodeType === 8) { child.remove(); continue; }
                if (child.nodeType !== 1) continue;
                const tag = child.tagName;
                if (DROP.has(tag)) { child.remove(); continue; }
                walk(child);
                if (!ALLOWED.has(tag)) {
                    // Word / Docs wrappers: keep the text, drop the tag
                    const frag = doc.createDocumentFragment();
                    while (child.firstChild) frag.appendChild(child.firstChild);
                    child.replaceWith(frag);
                    continue;
                }
                const keepStyle = [];
                for (const prop of STYLE_PROPS) {
                    const v = child.style?.getPropertyValue(prop);
                    if (v && /^[#%.,\-\w\s()]{1,40}$/.test(v) && !/url|expression/i.test(v)) keepStyle.push(`${prop}: ${v}`);
                }
                for (const prop of Object.keys(COLORS)) {
                    const v = toHex(child.style?.getPropertyValue(prop));
                    if (COLORS[prop].has(v)) keepStyle.push(`${prop}: ${v}`);
                }
                const span = (tag === "TD" || tag === "TH") ? [child.getAttribute("colspan"), child.getAttribute("rowspan")] : [];
                for (const attr of Array.from(child.attributes)) child.removeAttribute(attr.name);
                if (keepStyle.length) child.setAttribute("style", keepStyle.join("; "));
                if (span[0] && /^\d{1,2}$/.test(span[0])) child.setAttribute("colspan", span[0]);
                if (span[1] && /^\d{1,2}$/.test(span[1])) child.setAttribute("rowspan", span[1]);
            }
        };
        walk(doc.body);
        return doc.body.innerHTML;
    }

    const textOf = (html) => {
        const d = document.createElement("div");
        d.innerHTML = html || "";
        return (d.textContent || "").replace(/ /g, " ").trim();
    };

    const isEmptyHtml = (html) => !textOf(html) && !/<table\b/i.test(html || "");

    function injectStyles() {
        if (document.getElementById("lfrt-styles")) return;
        const style = document.createElement("style");
        style.id = "lfrt-styles";
        style.textContent = `
.lfrt { border: 1px solid var(--lf-border, #d6dde8); border-radius: 10px; background: var(--lf-surface, #fff); }
.lfrt:focus-within { border-color: var(--lf-primary, #2563eb); box-shadow: 0 0 0 3px rgba(37,99,235,.14); }
.lfrt-bar { display: flex; flex-wrap: wrap; gap: 2px; padding: 4px 6px; border-bottom: 1px solid var(--lf-border, #e2e8f0); }
.lfrt-bar button { border: 0; background: transparent; color: var(--lf-text-secondary, #475569); width: 30px; height: 28px; border-radius: 6px; cursor: pointer; font-size: 13px; }
.lfrt-bar button:hover, .lfrt-bar button:focus-visible { background: var(--lf-surface-subtle, #f1f5f9); color: var(--lf-text-main, #0f172a); outline: none; }
.lfrt-bar .lfrt-sep { width: 1px; margin: 4px 3px; background: var(--lf-border, #e2e8f0); }
.lfrt-area { min-height: 64px; max-height: 420px; overflow: auto; padding: 8px 12px; outline: none; font-size: 13.5px; line-height: 1.5; color: var(--lf-text-main, #0f172a); }
.lfrt-area:empty::before { content: attr(data-placeholder); color: var(--lf-text-muted, #94a3b8); pointer-events: none; }
.lfrt-area p { margin: 0 0 4px; }
.lfrt-area ul, .lfrt-area ol { margin: 0 0 4px 20px; padding: 0; }
.lfrt-area table { border-collapse: collapse; width: 100%; margin: 4px 0; }
.lfrt-area th, .lfrt-area td { border: 1px solid #94a3b8; padding: 3px 6px; min-width: 40px; vertical-align: top; }
.lfrt-area h3, .lfrt-area h4 { margin: 6px 0 2px; font-size: 14px; }
.lfrt-area thead th { background: #eaf1fa; color: #1e4e8c; }
.lfrt-area [style*="background-color"] { border-radius: 3px; padding: 0 2px; }
.lfrt-bar button[data-cmd="abnormal"] { width: auto; padding: 0 8px; color: #b91c1c; font-weight: 700; font-size: 12px; }
.lfrt-bar button[data-cmd="highlight"] i { background: #fef08a; color: #713f12; padding: 3px; border-radius: 3px; }
.lfrt-bar button[data-cmd="blue"] i { color: #1d4ed8; }
::highlight(lfrt-blank) { background-color: #fde047; color: #7c2d12; }
.lfrt.is-readonly .lfrt-bar { display: none; }
.lfrt.is-readonly .lfrt-area { background: var(--lf-surface-subtle, #f8fafc); }
`;
        document.head.appendChild(style);
    }

    const BUTTONS = [
        ["bold", "fa-bold", "Bold (Ctrl+B)"],
        ["italic", "fa-italic", "Italic (Ctrl+I)"],
        ["underline", "fa-underline", "Underline (Ctrl+U)"],
        ["sep"],
        ["abnormal", "fa-triangle-exclamation", "Mark as abnormal: bold red (selected text, or the whole line)", "Abnormal"],
        ["highlight", "fa-highlighter", "Yellow highlight"],
        ["blue", "fa-font", "Blue text"],
        ["sep"],
        ["insertUnorderedList", "fa-list-ul", "Bullet list"],
        ["insertOrderedList", "fa-list-ol", "Numbered list"],
        ["sep"],
        ["table", "fa-table", "Insert table"],
        ["removeFormat", "fa-eraser", "Remove formatting"],
    ];

    /** ___ blanks are shown in yellow without changing the text (CSS highlights). */
    const blankAreas = new Set();
    let blankMarks = null;
    function paintBlanks() {
        if (!global.CSS?.highlights || typeof global.Highlight !== "function") return;
        const ranges = [];
        for (const area of blankAreas) {
            if (!area.isConnected) continue;
            const walker = document.createTreeWalker(area, NodeFilter.SHOW_TEXT);
            for (let n = walker.nextNode(); n; n = walker.nextNode()) {
                for (const m of n.data.matchAll(/_{3,}/g)) {
                    const r = document.createRange();
                    r.setStart(n, m.index);
                    r.setEnd(n, m.index + m[0].length);
                    ranges.push(r);
                }
            }
        }
        // one object, updated in place: replacing it leaves stale paint in Chrome
        if (!blankMarks) blankMarks = new global.Highlight();
        blankMarks.clear();
        for (const r of ranges) blankMarks.add(r);
        global.CSS.highlights.set("lfrt-blank", blankMarks);
    }

    /** Colour buttons: on the selection, or the whole line when nothing is selected. Pressed again: removed. */
    function applyColor(area, cmd) {
        const sel = global.getSelection();
        if (!sel?.rangeCount || !area.contains(sel.anchorNode)) return;
        if (sel.isCollapsed) {
            const at = sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement;
            const line = at.closest("p, li, td, th, div");
            const r = document.createRange();
            r.selectNodeContents(line && area.contains(line) ? line : area);
            sel.removeAllRanges();
            sel.addRange(r);
        }
        const now = (name) => toHex(document.queryCommandValue(name));
        document.execCommand("styleWithCSS", false, true);
        const isOn = cmd === "abnormal" ? now("foreColor") === ABNORMAL : cmd === "blue" ? now("foreColor") === "#1d4ed8" : now("hiliteColor") === "#fef08a" || now("backColor") === "#fef08a";
        if (isOn) {
            document.execCommand("removeFormat", false, null);
        } else if (cmd === "highlight") {
            document.execCommand("hiliteColor", false, "#fef08a");
        } else if (cmd === "blue") {
            document.execCommand("foreColor", false, "#1d4ed8");
        } else {
            document.execCommand("foreColor", false, ABNORMAL);
            document.execCommand("hiliteColor", false, "#fee2e2");
            if (!document.queryCommandState("bold")) document.execCommand("bold", false, null);
        }
        document.execCommand("styleWithCSS", false, false);
        sel.collapseToEnd();
    }

    function create(host, opts = {}) {
        injectStyles();
        const wrap = document.createElement("div");
        wrap.className = "lfrt";
        const bar = document.createElement("div");
        bar.className = "lfrt-bar";
        bar.setAttribute("role", "toolbar");
        bar.setAttribute("aria-label", "Formatting");
        for (const [cmd, icon, label, text] of BUTTONS) {
            if (cmd === "sep") {
                const s = document.createElement("span");
                s.className = "lfrt-sep";
                bar.appendChild(s);
                continue;
            }
            const b = document.createElement("button");
            b.type = "button";
            b.tabIndex = -1; // Tab moves between sections, not through the toolbar
            b.title = label;
            b.setAttribute("aria-label", label);
            b.dataset.cmd = cmd;
            b.innerHTML = `<i class="fa-solid ${icon}"></i>${text ? ` ${text}` : ""}`;
            bar.appendChild(b);
        }
        const area = document.createElement("div");
        area.className = "lfrt-area";
        area.contentEditable = "true";
        area.setAttribute("role", "textbox");
        area.setAttribute("aria-multiline", "true");
        if (opts.ariaLabel) area.setAttribute("aria-label", opts.ariaLabel);
        area.dataset.placeholder = opts.placeholder || "Type here…";
        area.innerHTML = sanitize(opts.html || "");
        wrap.append(bar, area);
        host.appendChild(wrap);

        let readOnly = false;
        blankAreas.add(area);
        // the admin shell moves the page after building it, which drops the marks:
        // mark again whenever the editor comes on screen
        const seen = typeof global.IntersectionObserver === "function" ? new global.IntersectionObserver((list) => list.some((e) => e.isIntersecting) && paintBlanks()) : null;
        seen?.observe(area);
        const changed = () => {
            paintBlanks();
            opts.onChange?.(api.getHtml());
        };

        bar.addEventListener("mousedown", (e) => e.preventDefault()); // keep the caret in the text
        bar.addEventListener("click", (e) => {
            const btn = e.target.closest("button[data-cmd]");
            if (!btn || readOnly) return;
            area.focus();
            if (btn.dataset.cmd === "table") {
                const answer = global.prompt("Table size (rows x columns)", "3 x 3");
                if (!answer) return;
                const m = /(\d+)\s*[x×*,]\s*(\d+)/i.exec(answer);
                const rows = Math.min(30, Math.max(1, Number(m?.[1] || 3)));
                const cols = Math.min(10, Math.max(1, Number(m?.[2] || 3)));
                const row = `<tr>${"<td><br></td>".repeat(cols)}</tr>`;
                document.execCommand("insertHTML", false, `<table><tbody>${row.repeat(rows)}</tbody></table><p><br></p>`);
            } else if (["abnormal", "highlight", "blue"].includes(btn.dataset.cmd)) {
                applyColor(area, btn.dataset.cmd);
            } else {
                document.execCommand(btn.dataset.cmd, false, null);
            }
            changed();
        });

        area.addEventListener("input", changed);
        area.addEventListener("focus", () => opts.onFocus?.());
        area.addEventListener("paste", (e) => {
            if (readOnly) return;
            const data = e.clipboardData;
            if (!data) return;
            e.preventDefault();
            const html = data.getData("text/html");
            if (html) {
                document.execCommand("insertHTML", false, sanitize(html.replace(/<!--StartFragment-->|<!--EndFragment-->/g, "")));
            } else {
                const text = data.getData("text/plain") || "";
                const escaped = text.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
                document.execCommand("insertHTML", false, escaped.split(/\r?\n/).map((l) => l || "<br>").join("<br>"));
            }
            changed();
        });
        area.addEventListener("drop", (e) => {
            // files (images) belong in the images panel, not inside the text
            if (e.dataTransfer?.files?.length) e.preventDefault();
        });
        area.addEventListener("keydown", (e) => {
            if (readOnly) return;
            if ((e.key === " " || e.key === "Enter" || e.key === "Tab") && typeof opts.findPhrase === "function") {
                if (expandShortcut()) {
                    e.preventDefault();
                    changed();
                }
            }
        });

        /** ;shortcut just before the caret -> phrase. Returns true when expanded. */
        function expandShortcut() {
            const sel = global.getSelection();
            if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
            const range = sel.getRangeAt(0);
            const node = range.startContainer;
            if (node.nodeType !== 3 || !area.contains(node)) return false;
            const before = node.textContent.slice(0, range.startOffset);
            const m = /(?:^|[\s (])(;([a-z0-9-]{1,15}))$/i.exec(before);
            if (!m) return false;
            const phrase = opts.findPhrase(m[2].toLowerCase());
            if (!phrase) {
                opts.onShortcutMissing?.(m[2]);
                return false;
            }
            const start = range.startOffset - m[1].length;
            const r = document.createRange();
            r.setStart(node, start);
            r.setEnd(node, range.startOffset);
            sel.removeAllRanges();
            sel.addRange(r);
            const html = sanitize(phrase.html || "");
            // a one-paragraph phrase goes in as inline text
            const single = /^<p>([\s\S]*)<\/p>$/i.exec(html.trim());
            document.execCommand("insertHTML", false, single && !/<p\b/i.test(single[1]) ? `${single[1]}&nbsp;` : html);
            return true;
        }

        const api = {
            el: area,
            wrap,
            getHtml() {
                const html = sanitize(area.innerHTML);
                return isEmptyHtml(html) ? "" : html;
            },
            setHtml(html) {
                area.innerHTML = sanitize(html || "");
                paintBlanks();
            },
            insertHtml(html) {
                if (readOnly) return;
                area.focus();
                const sel = global.getSelection();
                if (!sel || !sel.rangeCount || !area.contains(sel.anchorNode)) {
                    const r = document.createRange();
                    r.selectNodeContents(area);
                    r.collapse(false);
                    sel.removeAllRanges();
                    sel.addRange(r);
                }
                document.execCommand("insertHTML", false, sanitize(html));
                changed();
            },
            focus() {
                area.focus();
            },
            isEmpty() {
                return isEmptyHtml(area.innerHTML);
            },
            setReadOnly(flag) {
                readOnly = Boolean(flag);
                area.contentEditable = readOnly ? "false" : "true";
                wrap.classList.toggle("is-readonly", readOnly);
            },
            destroy() {
                blankAreas.delete(area);
                seen?.disconnect();
                paintBlanks();
                wrap.remove();
            },
        };
        return api;
    }

    global.LabFlowRichText = { create, sanitize, textOf, isEmptyHtml, __version: 2 };
})(window);

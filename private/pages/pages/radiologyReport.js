/* ==========================================================================
   Radiology report editor (X-Ray / Ultrasound)
   --------------------------------------------------------------------------
   Opened with ?reportId=<id>  or  ?bookingId=<booking code>&testId=<test id>.
   API: /api/v1/radiology/... (src/routes/radiology.routes.js)

   The radiologist writes the report: "Normal" text, phrases and scoring
   sentences go in only on a click, and signing needs a chosen radiologist,
   a written impression and an explicit review confirmation. Measurements and
   obstetric values are calculated live with public/js/radiologyCalc.mjs (the
   server repeats the same calculation when it saves).

   The shells run this file again on every visit, so everything lives inside
   this function.
   ========================================================================== */
(function radiologyReportPage() {
    "use strict";

    const root = (() => {
        const pages = Array.from(document.querySelectorAll("#rrApp"))
            .filter((p) => p.dataset.rreReady !== "1" && !p.closest('[data-lf-snapshot="true"]'));
        return pages.find((p) => p.closest('[data-staging-content-box="true"]')) || pages[0] || null;
    })();
    if (!root) return;
    root.dataset.rreReady = "1";

    /* eslint-disable no-undef */
    const BASE = (typeof window.BASE_URL === "string" && window.BASE_URL)
        || (typeof BASE_URL !== "undefined" && BASE_URL)
        || window.location.origin;
    /* eslint-enable no-undef */
    const API = `${BASE}/api/v1/radiology`;
    const ORIGIN = window.location.origin;
    const AUTOSAVE_MS = 30000;
    const LETTERHEAD_KEY = "rre:letterhead";

    const $ = (name) => root.querySelector(`[data-rre="${name}"]`);
    const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const enc = (html) => encodeURIComponent(html || "");
    const num = (v) => {
        if (v === null || v === undefined || v === "") return null;
        const n = Number(String(v).replace(",", "."));
        return Number.isFinite(n) ? n : null;
    };
    const titleCase = (s) => String(s || "").toLowerCase().replace(/(^|[\s.'-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
    const fmtDateTime = (d) => (d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" }) : "");
    const todayIso = () => new Date().toLocaleDateString("en-CA");

    // dialog + toast live under <body> while the page is open (see radiologyReport.html)
    const modalEl = $("modal");
    const toastEl = $("toast");
    document.body.appendChild(modalEl);
    document.body.appendChild(toastEl);
    modalEl.addEventListener("click", (e) => {
        if (e.target === modalEl || e.target.closest('[data-modal="close"]')) closeModal();
    });

    const params = new URLSearchParams(window.location.search);
    const state = {
        destroyed: false,
        reportId: params.get("reportId") || "",
        bookingId: params.get("bookingId") || "",
        testId: params.get("testId") || "",
        report: null,
        context: null,
        calc: null,
        editors: new Map(),
        focusKey: "",
        dirty: false,
        changeSeq: 0,
        saving: null,
        autosaveTimer: null,
        toastTimer: null,
        conflict: false,
        versions: null,
        popover: null,
    };

    /* ------------------------------------------------------------ helpers */

    async function api(path, { method = "GET", body, raw = false, form = null, keepalive = false } = {}) {
        const init = { method, credentials: "include", cache: "no-store", keepalive, headers: {} };
        if (form) init.body = form;
        else if (body !== undefined) {
            init.headers["Content-Type"] = "application/json";
            init.body = JSON.stringify(body);
        }
        const res = await fetch(`${API}${path}`, init);
        if (raw && res.ok) return res;
        let data = null;
        try {
            data = await res.json();
        } catch {
            data = null;
        }
        if (!res.ok) {
            const error = new Error(data?.message || data?.error || `Request failed (${res.status}).`);
            error.status = res.status;
            error.code = data?.code || "";
            error.details = data?.details || null;
            throw error;
        }
        return data;
    }

    function toast(message, bad = false) {
        const el = toastEl;
        el.textContent = message;
        el.classList.toggle("is-bad", bad);
        el.hidden = false;
        clearTimeout(state.toastTimer);
        state.toastTimer = setTimeout(() => { el.hidden = true; }, bad ? 7000 : 3500);
    }

    function go(page, query) {
        if (typeof window.loadPage === "function") {
            window.loadPage(page, null, null, null, null, { queryParams: query || {} });
        } else {
            const qs = new URLSearchParams({ page, ...(query || {}) });
            window.location.search = qs.toString();
        }
    }

    const r = () => state.report;
    const ctx = () => state.context || {};
    const isSigned = () => ["final", "amended"].includes(r()?.status);
    const isAmending = () => r()?.status === "draft" && r()?.version > 0;
    const canEdit = () => Boolean(ctx().canEdit) && !isSigned() && !ctx().booking?.cancelled;
    const statusLabel = () => {
        const rep = r();
        if (!rep?._id) return ["pending", "Pending"];
        if (rep.status === "draft") return rep.version > 0 ? ["amending", `Amending v${rep.version}`] : ["draft", "Draft"];
        if (rep.status === "final") return ["final", "Final · signed"];
        return ["amended", `Amended · v${rep.version}`];
    };

    function markDirty() {
        if (!canEdit()) return;
        state.dirty = true;
        state.changeSeq += 1;
        renderSaved();
        clearTimeout(state.autosaveTimer);
        state.autosaveTimer = setTimeout(() => {
            if (state.dirty && !state.conflict && canEdit()) save({ silent: true }).catch(() => {});
        }, AUTOSAVE_MS);
    }

    /* ------------------------------------------------------------ loading */

    async function load() {
        const path = state.reportId
            ? `/reports/${encodeURIComponent(state.reportId)}`
            : `/reports/study?${new URLSearchParams({ bookingId: state.bookingId, testId: state.testId }).toString()}`;
        const out = await api(path);
        state.report = out.data.report;
        state.context = out.data.context;
        state.prefilled = Boolean(state.report.prefilled);
        state.reportId = state.report._id || "";
        state.bookingId = state.report.bookingId;
        state.testId = String(state.report.testId || "");
        state.dirty = false;
        state.conflict = false;
        state.versions = null;
        renderAll();
        if (state.reportId) loadHistory();
    }

    async function loadCalc() {
        try {
            state.calc = await import(`${ORIGIN}/js/radiologyCalc.mjs`);
        } catch (error) {
            console.warn("radiologyCalc failed to load", error);
            state.calc = null;
        }
    }

    async function loadRichText() {
        if (window.LabFlowRichText) return;
        await new Promise((resolve, reject) => {
            const s = document.createElement("script");
            s.src = `${ORIGIN}/js/radiologyRichText.js?v=2`;
            s.onload = resolve;
            s.onerror = () => reject(new Error("Editor could not be loaded."));
            document.head.appendChild(s);
        });
    }

    /* ------------------------------------------------------------ render */

    function renderAll() {
        renderHead();
        renderStudies();
        renderBanners();
        renderMeta();
        renderSections();
        renderImages();
        renderFormF();
        renderHistory();
        root.setAttribute("aria-busy", "false");
    }

    function renderHead() {
        const rep = r();
        const b = ctx().booking || {};
        $("study").textContent = rep.studyName || "Radiology report";
        const p = rep.patient || {};
        $("patient").textContent = [titleCase(p.name || b.patientName), [p.age || b.age, p.gender || b.gender].filter(Boolean).join(" / "), `Booking ${rep.bookingId}`, rep.referringDoctor ? `Ref: ${rep.referringDoctor}` : ""].filter(Boolean).join(" · ");
        const [cls, label] = statusLabel();
        const st = $("status");
        st.className = `rre-status is-${cls}`;
        st.textContent = label;
        renderSaved();
        renderActions();
    }

    function renderSaved() {
        const el = $("saved");
        if (!el) return;
        if (state.saving) { el.textContent = "Saving…"; el.className = "rre-saved"; return; }
        if (state.dirty) { el.textContent = "Unsaved changes"; el.className = "rre-saved is-dirty"; return; }
        el.className = "rre-saved";
        el.textContent = r()?.updatedAt ? `Saved ${fmtDateTime(r().updatedAt)}` : "";
    }

    function renderActions() {
        const c = ctx();
        const buttons = [];
        const letterhead = localStorage.getItem(LETTERHEAD_KEY) !== "0";
        if (canEdit()) {
            if ((r().sections || []).some((s) => s.normalText)) buttons.push(`<button type="button" class="rre-btn" data-act="normal-all" title="Fill the normal text into every empty section (Ctrl+Shift+N). Review before signing."><i class="fa-solid fa-check-double"></i> All normal</button>`);
            buttons.push(`<button type="button" class="rre-btn" data-act="save" title="Save draft (Ctrl+S)"><i class="fa-solid fa-floppy-disk"></i> Save</button>`);
            buttons.push(`<button type="button" class="rre-btn" data-act="preview" title="Preview the printed report"><i class="fa-regular fa-eye"></i> Preview</button>`);
            if (c.canSign) buttons.push(`<button type="button" class="rre-btn is-ok" data-act="finalize" title="Review and sign (Ctrl+Enter)"><i class="fa-solid fa-signature"></i> ${isAmending() ? "Sign amendment" : "Sign report"}</button>`);
            if (c.canSign && isAmending()) buttons.push(`<button type="button" class="rre-btn is-ghost" data-act="cancel-amend">Discard amendment</button>`);
        }
        if (isSigned()) {
            buttons.push(`<label class="rre-check" title="Off for pre-printed letterhead paper"><input type="checkbox" data-act="letterhead" ${letterhead ? "checked" : ""}> Letterhead</label>`);
            buttons.push(`<button type="button" class="rre-btn" data-act="print"><i class="fa-solid fa-print"></i> Print</button>`);
            buttons.push(`<button type="button" class="rre-btn" data-act="pdf"><i class="fa-solid fa-file-pdf"></i> PDF</button>`);
            buttons.push(`<button type="button" class="rre-btn is-primary" data-act="send"><i class="fa-brands fa-whatsapp"></i> Send Report</button>`);
            if (c.canSign && c.canEdit && !c.booking?.cancelled) buttons.push(`<button type="button" class="rre-btn is-warn" data-act="amend"><i class="fa-solid fa-pen-to-square"></i> Amend</button>`);
        }
        $("actions").innerHTML = buttons.join("");
    }

    function renderStudies() {
        const studies = ctx().studies || [];
        const nav = $("studies");
        if (studies.length < 2) { nav.innerHTML = ""; return; }
        const labels = { pending: "Pending", draft: "Draft", amending: "Amending", final: "Signed", amended: "Amended" };
        nav.innerHTML = studies.map((s) => `<button type="button" class="rre-chip ${s.testId === state.testId ? "is-active" : ""}" data-study="${esc(s.testId)}">${esc(s.name)}<small>${esc(labels[s.status] || s.status)}</small></button>`).join("");
    }

    function renderBanners(extra = "") {
        const rep = r();
        const c = ctx();
        const out = [];
        if (c.booking?.cancelled) out.push(`<div class="rre-banner is-bad"><i class="fa-solid fa-ban"></i><div>This booking is cancelled. The report cannot be changed.</div></div>`);
        if (state.conflict) out.push(`<div class="rre-banner is-bad"><i class="fa-solid fa-triangle-exclamation"></i><div>This report was changed elsewhere after you opened it. Your text is still on screen; copy anything you need, then reload.</div><button type="button" class="rre-btn" data-act="reload">Reload</button></div>`);
        if (isSigned()) out.push(`<div class="rre-banner is-info"><i class="fa-solid fa-lock"></i><div>Signed ${esc(fmtDateTime(rep.finalizedAt))}${rep.radiologist?.name ? ` by ${esc(rep.radiologist.name)}` : ""}. The report is locked${c.canSign ? "; use <b>Amend</b> to correct it (the signed version is kept)" : ""}.</div></div>`);
        if (isAmending()) out.push(`<div class="rre-banner is-warn"><i class="fa-solid fa-code-branch"></i><div><b>Amendment in progress</b> (${esc(rep.amendReason || "")}). The patient's link and PDFs keep showing signed version ${esc(rep.version)} until you sign this amendment.</div></div>`);
        if (!c.canEdit) out.push(`<div class="rre-banner is-info"><i class="fa-solid fa-circle-info"></i><div>View only. The lab writes and signs radiology reports.</div></div>`);
        if (canEdit() && !(c.radiologists || []).length) out.push(`<div class="rre-banner is-warn"><i class="fa-solid fa-user-doctor"></i><div>No radiologist is set up yet, so the report cannot be signed. Add one in Radiology &rarr; Radiologists.</div></div>`);
        if (canEdit() && state.prefilled) out.push(`<div class="rre-banner is-warn"><i class="fa-solid fa-pen"></i><div><b>Normal findings are already filled in.</b> Change whatever is abnormal, enter the measurements, then write the impression. Read every line before signing.</div></div>`);
        if (canEdit() && c.templateChanged) out.push(`<div class="rre-banner is-info"><i class="fa-solid fa-file-medical"></i><div><b>The template was changed after this draft was started.</b> The draft still has the old text.</div><button type="button" class="rre-btn is-sm" data-act="template-reload">Load new template</button></div>`);
        if (extra) out.push(extra);
        $("banners").innerHTML = out.join("");
    }

    /* ---- report details (template, views, radiologist ...) ---- */

    function renderMeta() {
        const rep = r();
        const c = ctx();
        const ro = !canEdit();
        const tplOptions = (c.templates || []).map((t) => `<option value="${esc(t._id)}" ${String(t._id) === String(rep.templateId || "") ? "selected" : ""}>${esc(t.name)}</option>`).join("");
        // switched off or moved to another modality: still the one this report uses
        const listed = (c.templates || []).some((t) => String(t._id) === String(rep.templateId || ""));
        const currentOption = tplOptions && !listed ? `<option value="" selected>${esc(rep.templateName || "Basic report")}</option>` : "";
        const viewOptions = [...new Set([...(c.viewOptions || []), ...(rep.views || [])])];
        const views = viewOptions.map((v) => `<button type="button" class="rre-tag ${rep.views?.includes(v) ? "is-on" : ""}" data-view="${esc(v)}" ${ro ? "disabled" : ""} aria-pressed="${rep.views?.includes(v) ? "true" : "false"}">${esc(v)}</button>`).join("");
        const rads = (c.radiologists || []).map((d) => `<option value="${esc(d._id)}" ${String(d._id) === String(rep.radiologistId || "") ? "selected" : ""}>${esc(d.name)}${d.qualification ? ` (${esc(d.qualification)})` : ""}</option>`).join("");
        const sex = String(rep.patient?.gender || "").toLowerCase();
        const female = sex.startsWith("f");
        const hasOb = (rep.sections || []).some((s) => s.kind === "obstetric");
        const showPregnant = rep.modality === "USG" && (female || !sex) && !hasOb;
        const showLaterality = c.laterality || rep.laterality;
        $("meta").innerHTML = `
            <h2><i class="fa-solid fa-sliders"></i> Report details</h2>
            <div class="rre-grid">
                <div class="rre-field"><span id="rre-tpl-label">Template</span>
                    <div style="display:flex;gap:6px"><select data-meta="template" aria-labelledby="rre-tpl-label" style="flex:1;min-width:0" ${ro ? "disabled" : ""}>${currentOption}${tplOptions || `<option value="">${esc(rep.templateName || "Basic report")}</option>`}</select>
                    ${ro || !rep.templateId ? "" : `<button type="button" class="rre-btn is-sm" data-act="template-reload" title="Load the saved template again" aria-label="Load the saved template again"><i class="fa-solid fa-rotate"></i></button>`}</div></div>
                <label class="rre-field"><span>Reporting radiologist</span>
                    <select data-meta="radiologist" ${ro ? "disabled" : ""}><option value="">- choose -</option>${rads}</select></label>
                <label class="rre-field"><span>Referred by</span>
                    <input type="text" data-meta="referringDoctor" value="${esc(rep.referringDoctor || "")}" maxlength="120" ${ro ? "disabled" : ""}></label>
                ${showLaterality ? `<label class="rre-field"><span>Side</span><select data-meta="laterality" ${ro ? "disabled" : ""}>
                    ${["", "Right", "Left", "Bilateral"].map((v) => `<option value="${v}" ${rep.laterality === v ? "selected" : ""}>${v || "-"}</option>`).join("")}</select></label>` : ""}
            </div>
            ${rep.modality === "XRAY" || viewOptions.length ? `<div class="rre-field" style="margin-top:10px"><span>View(s)</span>
                <div class="rre-tags">${views}${ro ? "" : `<input type="text" data-meta="addView" placeholder="+ other view, Enter" style="width:170px;min-height:26px;padding:2px 8px">`}</div></div>` : ""}
            ${showPregnant ? `<label class="rre-check" style="margin-top:10px"><input type="checkbox" data-meta="pregnant" ${rep.pcpndt?.formFRequired ? "checked" : ""} ${ro ? "disabled" : ""}> Patient is pregnant (PC&amp;PNDT Form F required)</label>` : ""}
            ${rep.pcpndt?.applicable ? `<div class="rre-pcpndt" style="margin-top:10px"><b>PC&amp;PNDT:</b> the declaration "${esc(c.settings?.pcpndtDeclaration || "")}" prints above the signature. The report must not mention the sex of the fetus; there is no field for it.</div>` : ""}`;
    }

    /* ---- sections ---- */

    function phraseByShortcut(code) {
        return (ctx().phrases || []).find((p) => p.shortcut === code) || null;
    }

    function renderSections() {
        for (const ed of state.editors.values()) {
            try { ed.destroy(); } catch { /* already gone */ }
        }
        state.editors.clear();
        const host = $("sections");
        host.innerHTML = "";
        const rep = r();
        const ro = !canEdit();
        for (const section of rep.sections || []) {
            const card = document.createElement("section");
            card.className = `rre-sec${section.role === "impression" ? " is-impression" : ""}`;
            card.dataset.section = section.key;
            card.dataset.role = section.role;
            const title = section.role === "impression" ? (ctx().settings?.impressionLabel || section.title) : section.title;
            card.innerHTML = `
                <div class="rre-sec-head">
                    <h3 id="rre-h-${esc(section.key)}">${esc(title)}${section.required || section.role === "impression" ? ' <span title="Required" style="color:var(--rre-bad)">*</span>' : ""}</h3>
                    <span class="rre-role">${esc(section.role)}</span>
                    ${ro ? "" : `
                    ${section.normalText ? `<button type="button" class="rre-btn is-sm" data-sec-act="normal" title="Fill the normal text (Alt+N)"><i class="fa-solid fa-check-double"></i> Normal</button>` : ""}
                    <button type="button" class="rre-btn is-sm" data-sec-act="phrases" title="Phrase list (Alt+P)"><i class="fa-solid fa-quote-left"></i> Phrases</button>
                    <button type="button" class="rre-btn is-sm is-ghost" data-sec-act="clear" title="Clear this section"><i class="fa-solid fa-eraser"></i></button>`}
                </div>
                <div data-slot="special"></div>
                <div data-slot="editor"></div>
                <div data-slot="meas"></div>`;
            host.appendChild(card);
            if (section.kind === "obstetric") renderObstetric(card.querySelector('[data-slot="special"]'), section);
            if (section.kind === "scoring") renderScoring(card.querySelector('[data-slot="special"]'), section);
            const editor = window.LabFlowRichText.create(card.querySelector('[data-slot="editor"]'), {
                html: section.html || "",
                ariaLabel: title,
                placeholder: section.kind === "obstetric" || section.kind === "scoring" ? "Additional notes (optional)…" : section.normalText ? "Type, use ;shortcut, or press Normal…" : "Type here…",
                onChange: () => markDirty(),
                onFocus: () => setFocus(section.key),
                findPhrase: phraseByShortcut,
                onShortcutMissing: (code) => toast(`No phrase with the shortcut ;${code}.`),
            });
            editor.setReadOnly(ro);
            editor.el.setAttribute("aria-labelledby", `rre-h-${section.key}`);
            state.editors.set(section.key, editor);
            if ((section.measurements || []).length) renderMeasurements(card.querySelector('[data-slot="meas"]'), section);
        }
        if (!(rep.sections || []).length) host.innerHTML = `<div class="rre-card rre-empty">This template has no sections.</div>`;
    }

    function setFocus(key) {
        state.focusKey = key;
        root.querySelectorAll(".rre-sec").forEach((el) => el.classList.toggle("is-focus", el.dataset.section === key));
    }

    function readEditors() {
        for (const section of r().sections || []) {
            const ed = state.editors.get(section.key);
            if (ed) section.html = ed.getHtml();
        }
    }

    function fillNormal(key, { onlyEmpty = false } = {}) {
        const section = (r().sections || []).find((s) => s.key === key);
        const ed = state.editors.get(key);
        if (!section || !ed || !section.normalText || !canEdit()) return false;
        if (!ed.isEmpty()) {
            if (onlyEmpty) return false;
            if (!window.confirm(`Replace the text of "${section.title}" with its normal text?`)) return false;
        }
        ed.setHtml(section.normalText);
        markDirty();
        return true;
    }

    function fillAllNormal() {
        if (!canEdit()) return;
        let n = 0;
        for (const s of r().sections || []) if (fillNormal(s.key, { onlyEmpty: true })) n += 1;
        toast(n ? `Normal text added to ${n} empty section${n === 1 ? "" : "s"}. Review before signing.` : "Every section with normal text already has text.");
    }

    /* ---- measurements ---- */

    function allMeasurementValues() {
        return Object.assign({}, ...(r().sections || []).map((s) => s.values || {}));
    }

    function recomputeMeasurements() {
        const sections = r().sections || [];
        const defs = sections.flatMap((s) => s.measurements || []);
        if (!state.calc || !defs.some((d) => d.calc)) return;
        const computed = state.calc.computeMeasurements(defs, allMeasurementValues());
        for (const s of sections) {
            for (const d of s.measurements || []) {
                if (!d.calc) continue;
                s.values = { ...(s.values || {}) };
                if (computed[d.key] !== undefined) s.values[d.key] = computed[d.key];
                else delete s.values[d.key];
                const input = root.querySelector(`input[data-meas="${CSS.escape(d.key)}"]`);
                if (input) {
                    input.value = s.values[d.key] ?? "";
                    flagRow(input.closest(".rre-meas-row"), d, s.values[d.key]);
                }
            }
        }
    }

    function flagRow(row, def, value) {
        if (!row) return;
        const v = num(value);
        const out = v !== null && ((num(def.min) !== null && v < num(def.min)) || (num(def.max) !== null && v > num(def.max)));
        row.classList.toggle("is-out", Boolean(out));
        row.title = out ? "Outside the reference range" : "";
    }

    function renderMeasurements(host, section) {
        const ro = !canEdit();
        let group = null;
        const rows = [];
        for (const d of section.measurements) {
            if (d.group && d.group !== group) {
                group = d.group;
                rows.push(`<div class="rre-meas-group">${esc(group)}</div>`);
            }
            const v = section.values?.[d.key];
            rows.push(`<div class="rre-meas-row ${d.calc ? "is-calc" : ""}">
                <label for="rre-m-${esc(d.key)}">${esc(d.label)}${d.calc ? ' <small style="color:var(--rre-muted)">(auto)</small>' : ""}</label>
                <span class="rre-in"><input id="rre-m-${esc(d.key)}" type="number" step="any" inputmode="decimal" data-meas="${esc(d.key)}" data-sec="${esc(section.key)}" value="${v ?? ""}" ${d.calc || ro ? "readonly tabindex=\"-1\"" : ""}><small>${esc(d.unit || "")}</small></span>
                <span class="rre-ref">${esc(d.normalText || "")}</span>
            </div>`);
        }
        host.innerHTML = `<div class="rre-meas">${rows.join("")}</div>`;
        host.querySelectorAll("input[data-meas]").forEach((input) => {
            const def = section.measurements.find((d) => d.key === input.dataset.meas);
            flagRow(input.closest(".rre-meas-row"), def, input.value);
            if (def.calc || ro) return;
            input.addEventListener("input", () => {
                section.values = { ...(section.values || {}) };
                const n = num(input.value);
                if (n === null) delete section.values[def.key];
                else section.values[def.key] = n;
                flagRow(input.closest(".rre-meas-row"), def, n);
                recomputeMeasurements();
                markDirty();
            });
            input.addEventListener("focus", () => setFocus(section.key));
        });
    }

    /* ---- obstetric ---- */

    const OB_LABELS = {
        dating: "Dates",
        early: "Early pregnancy",
        nt: "NT scan (11 - 13+6 weeks)",
        biometry: "Biometry",
        fetal: "Fetal well-being",
        liquor: "Liquor",
        placenta: "Placenta & cord",
        cervix: "Cervix",
        doppler: "Doppler",
    };

    function obState() {
        const rep = r();
        if (!rep.obstetric) rep.obstetric = { lmp: "", scanDate: todayIso(), lmpUnknown: false, datingEdd: "", fetuses: [{ label: "" }] };
        if (!Array.isArray(rep.obstetric.fetuses) || !rep.obstetric.fetuses.length) rep.obstetric.fetuses = [{ label: "" }];
        return rep.obstetric;
    }

    function obInput(path, label, { type = "number", unit = "", step = "any", options = null, value } = {}) {
        const ro = !canEdit() ? "disabled" : "";
        if (options) {
            return `<label class="rre-field"><span>${esc(label)}</span><select data-ob="${path}" ${ro}>${options.map((o) => `<option value="${esc(o)}" ${String(value ?? "") === o ? "selected" : ""}>${esc(o || "-")}</option>`).join("")}</select></label>`;
        }
        return `<label class="rre-field"><span>${esc(label)}${unit ? ` (${esc(unit)})` : ""}</span><input type="${type}" ${type === "number" ? `step="${step}" inputmode="decimal"` : ""} data-ob="${path}" value="${esc(value ?? "")}" ${ro}></label>`;
    }

    function renderObstetric(host, section) {
        const ob = obState();
        const groups = new Set(section.obGroups?.length ? section.obGroups : ["dating", "biometry", "fetal", "liquor", "placenta"]);
        const parts = [];
        if (groups.has("dating")) {
            parts.push(`<fieldset><legend>${OB_LABELS.dating}</legend><div class="rre-grid">
                ${obInput("lmp", "LMP", { type: "date", value: ob.lmp })}
                ${obInput("scanDate", "Scan date", { type: "date", value: ob.scanDate })}
                ${obInput("datingEdd", "EDD from an earlier dating scan", { type: "date", value: ob.datingEdd })}
                <label class="rre-check" style="align-self:end"><input type="checkbox" data-ob="lmpUnknown" ${ob.lmpUnknown ? "checked" : ""} ${canEdit() ? "" : "disabled"}> LMP not known</label>
            </div></fieldset>`);
        }
        const fetusFields = [];
        if (groups.has("early") || groups.has("nt")) fetusFields.push(["msd", "MSD", "mm"], ["crl", "CRL", "mm"]);
        if (groups.has("biometry")) fetusFields.push(["bpd", "BPD", "mm"], ["hc", "HC", "mm"], ["ac", "AC", "mm"], ["fl", "FL", "mm"]);
        ob.fetuses.forEach((f, i) => {
            const many = ob.fetuses.length > 1;
            parts.push(`<fieldset><legend>${many ? `Fetus ${String.fromCharCode(65 + i)}` : "Fetus"}</legend><div class="rre-grid">
                ${many ? obInput(`fetuses.${i}.label`, "Label", { type: "text", value: f.label }) : ""}
                ${obInput(`fetuses.${i}.cardiacActivity`, "Cardiac activity", { options: ["", "present", "absent"], value: f.cardiacActivity })}
                ${obInput(`fetuses.${i}.fhr`, "FHR", { unit: "bpm", value: f.fhr })}
                ${fetusFields.map(([k, l, u]) => obInput(`fetuses.${i}.${k}`, l, { unit: u, value: f[k] })).join("")}
                ${groups.has("fetal") || groups.has("biometry") ? obInput(`fetuses.${i}.presentation`, "Presentation", { options: ["", "Cephalic", "Breech", "Transverse", "Oblique", "Variable"], value: f.presentation }) : ""}
                ${groups.has("fetal") ? obInput(`fetuses.${i}.movements`, "Fetal movements", { options: ["", "Present", "Reduced", "Not seen"], value: f.movements }) : ""}
            </div><div class="rre-ob-calc" data-ob-calc="${i}" style="margin-top:8px"></div></fieldset>`);
        });
        if (canEdit()) {
            parts.push(`<div style="display:flex;gap:6px;flex-wrap:wrap">
                <button type="button" class="rre-btn is-sm" data-ob-act="add-fetus" ${ob.fetuses.length >= 4 ? "disabled" : ""}><i class="fa-solid fa-plus"></i> Add fetus (multiple pregnancy)</button>
                ${ob.fetuses.length > 1 ? `<button type="button" class="rre-btn is-sm is-ghost" data-ob-act="remove-fetus">Remove last fetus</button>` : ""}
            </div>`);
        }
        if (ob.fetuses.length > 1) parts.push(`<div class="rre-grid">${obInput("chorionicity", "Chorionicity / amnionicity", { options: ["", "Dichorionic diamniotic", "Monochorionic diamniotic", "Monochorionic monoamniotic", "Trichorionic triamniotic"], value: ob.chorionicity })}</div>`);
        if (groups.has("early")) {
            parts.push(`<fieldset><legend>${OB_LABELS.early}</legend><div class="rre-grid">
                ${obInput("gestationalSac", "Gestational sac", { type: "text", value: ob.gestationalSac })}
                ${obInput("yolkSac", "Yolk sac", { type: "text", value: ob.yolkSac })}
            </div></fieldset>`);
        }
        if (groups.has("nt")) {
            parts.push(`<fieldset><legend>${OB_LABELS.nt}</legend><div class="rre-grid">
                ${obInput("nt", "Nuchal translucency", { unit: "mm", value: ob.nt })}
                ${obInput("nasalBone", "Nasal bone", { options: ["", "Present", "Absent", "Not assessed"], value: ob.nasalBone })}
                ${obInput("dvWave", "Ductus venosus a-wave", { options: ["", "Positive (normal)", "Absent", "Reversed"], value: ob.dvWave })}
            </div></fieldset>`);
        }
        if (groups.has("liquor")) {
            parts.push(`<fieldset><legend>${OB_LABELS.liquor}</legend><div class="rre-grid">
                ${obInput("afiQ1", "AFI Q1", { unit: "cm", value: ob.afiQ1 })}
                ${obInput("afiQ2", "AFI Q2", { unit: "cm", value: ob.afiQ2 })}
                ${obInput("afiQ3", "AFI Q3", { unit: "cm", value: ob.afiQ3 })}
                ${obInput("afiQ4", "AFI Q4", { unit: "cm", value: ob.afiQ4 })}
                ${obInput("sdp", "Single deepest pocket", { unit: "cm", value: ob.sdp })}
                ${obInput("liquor", "Liquor", { options: ["", "Adequate", "Reduced", "Increased"], value: ob.liquor })}
            </div></fieldset>`);
        }
        if (groups.has("placenta")) {
            parts.push(`<fieldset><legend>${OB_LABELS.placenta}</legend><div class="rre-grid">
                ${obInput("placentaLocation", "Placenta location", { options: ["", "Anterior", "Posterior", "Fundal", "Fundo-anterior", "Fundo-posterior", "Lateral (right)", "Lateral (left)", "Low-lying"], value: ob.placentaLocation })}
                ${obInput("placentaGrade", "Grade", { options: ["", "0", "I", "II", "III"], value: ob.placentaGrade })}
                ${obInput("placentaPrevia", "Relation to internal os", { options: ["", "Clear of internal os", "Low-lying (< 2 cm from os)", "Covering internal os"], value: ob.placentaPrevia })}
                ${obInput("cordVessels", "Umbilical cord", { options: ["", "Three-vessel cord", "Two-vessel cord"], value: ob.cordVessels })}
            </div></fieldset>`);
        }
        if (groups.has("cervix")) {
            parts.push(`<fieldset><legend>${OB_LABELS.cervix}</legend><div class="rre-grid">
                ${obInput("cervixLength", "Cervical length", { unit: "mm", value: ob.cervixLength })}
                ${obInput("internalOs", "Internal os", { options: ["", "Closed", "Open", "Funnelling"], value: ob.internalOs })}
            </div></fieldset>`);
        }
        if (groups.has("doppler")) {
            parts.push(`<fieldset><legend>${OB_LABELS.doppler}</legend><div class="rre-grid">
                ${obInput("uaPi", "UA PI", { value: ob.uaPi })}
                ${obInput("uaRi", "UA RI", { value: ob.uaRi })}
                ${obInput("uaSd", "UA S/D", { value: ob.uaSd })}
                ${obInput("uaEdf", "UA end-diastolic flow", { options: ["", "Present", "Absent (AEDF)", "Reversed (REDF)"], value: ob.uaEdf })}
                ${obInput("mcaPi", "MCA PI", { value: ob.mcaPi })}
                ${obInput("mcaPsv", "MCA PSV", { unit: "cm/s", value: ob.mcaPsv })}
                ${obInput("utaPiRight", "Uterine artery PI (R)", { value: ob.utaPiRight })}
                ${obInput("utaPiLeft", "Uterine artery PI (L)", { value: ob.utaPiLeft })}
                ${groups.has("nt") ? "" : obInput("dvWave", "Ductus venosus", { options: ["", "Positive (normal)", "Absent", "Reversed"], value: ob.dvWave })}
            </div></fieldset>`);
        }
        parts.push(`<div class="rre-ob-calc" data-ob-calc="summary"></div>`);
        parts.push(`<div class="rre-ob-ref">Formulas: CRL - Robinson &amp; Fleming 1975; BPD/HC/AC/FL ages - Hadlock 1984; EFW - Hadlock 1985; EFW centile - Hadlock 1991 (needs a true gestational age from LMP or a dating scan); EDD - Naegele (LMP + 280 days); MCA PSV MoM - Mari 2000. Values outside published limits are marked, never interpreted.</div>`);
        host.innerHTML = `<div class="rre-ob">${parts.join("")}</div>`;

        host.querySelectorAll("[data-ob]").forEach((el) => {
            const handler = () => {
                const path = el.dataset.ob;
                const value = el.type === "checkbox" ? el.checked : el.type === "number" ? num(el.value) : el.value;
                setPath(obState(), path, value);
                updateObstetricCalc(host, section);
                markDirty();
            };
            el.addEventListener(el.tagName === "SELECT" || el.type === "checkbox" || el.type === "date" ? "change" : "input", handler);
            el.addEventListener("focus", () => setFocus(section.key));
        });
        host.querySelector('[data-ob-act="add-fetus"]')?.addEventListener("click", () => {
            obState().fetuses.push({ label: "" });
            renderObstetric(host, section);
            markDirty();
        });
        host.querySelector('[data-ob-act="remove-fetus"]')?.addEventListener("click", () => {
            if (!window.confirm("Remove the last fetus and its measurements?")) return;
            obState().fetuses.pop();
            renderObstetric(host, section);
            markDirty();
        });
        updateObstetricCalc(host, section);
    }

    function setPath(obj, path, value) {
        const parts = path.split(".");
        let cur = obj;
        for (let i = 0; i < parts.length - 1; i += 1) {
            const k = /^\d+$/.test(parts[i]) ? Number(parts[i]) : parts[i];
            if (cur[k] === undefined || cur[k] === null) cur[k] = {};
            cur = cur[k];
        }
        cur[parts[parts.length - 1]] = value;
    }

    function computeOb() {
        const ob = obState();
        if (!state.calc) return null;
        const input = { ...ob };
        if (ob.datingEdd && ob.scanDate) {
            const days = Math.round((Date.parse(`${ob.scanDate}T00:00:00Z`) - Date.parse(`${ob.datingEdd}T00:00:00Z`)) / 86400000);
            input.referenceGaDays = 280 + days;
        }
        if (ob.lmpUnknown) input.lmp = "";
        return state.calc.computeObstetric(input);
    }

    const gaTxt = (ga) => (ga ? `${ga.weeks} wk ${ga.days} d` : "-");
    const fmtIso = (iso) => (/^\d{4}-\d{2}-\d{2}$/.test(iso || "") ? iso.split("-").reverse().join("-") : "-");
    const flagCls = (f) => (f ? "is-flag" : "");
    const flagTxt = (f) => (f === "high" ? " (above range)" : f === "low" ? " (below range)" : "");

    function updateObstetricCalc(host, section) {
        const c = computeOb();
        if (!c) {
            host.querySelectorAll("[data-ob-calc]").forEach((el) => { el.textContent = "Calculator unavailable."; });
            return;
        }
        const groups = new Set(section.obGroups?.length ? section.obGroups : ["dating", "biometry", "fetal", "liquor", "placenta"]);
        c.fetuses.forEach((f, i) => {
            const el = host.querySelector(`[data-ob-calc="${i}"]`);
            if (!el) return;
            const cells = [];
            for (const [k, label] of [["crl", "GA by CRL"], ["msd", "GA by MSD"], ["bpd", "GA by BPD"], ["hc", "GA by HC"], ["ac", "GA by AC"], ["fl", "GA by FL"]]) {
                if (f.parameters?.[k]) cells.push(`<div>${label}<b>${gaTxt(f.parameters[k])}</b></div>`);
            }
            if (f.ga) cells.push(`<div>Gestational age (${esc(f.gaMethod)})<b>${gaTxt(f.ga)}</b></div>`);
            if (f.efw) cells.push(`<div>EFW (${esc(f.efwFormula)})<b>${f.efw} g${f.efwCentile !== null ? ` · ~${f.efwCentile}th centile` : ""}</b></div>`);
            if (f.eddByScan) cells.push(`<div>EDD by scan<b>${fmtIso(f.eddByScan)}</b></div>`);
            if (f.fhrFlag) cells.push(`<div class="is-flag">FHR<b>outside 110 - 160 bpm</b></div>`);
            if (f.crlOutOfRange) cells.push(`<div class="is-flag">CRL<b>outside the 3 - 84 mm dating range</b></div>`);
            el.innerHTML = cells.join("") || `<div style="color:var(--rre-muted)">Enter measurements to see gestational age and fetal weight.</div>`;
        });
        const sum = host.querySelector('[data-ob-calc="summary"]');
        if (sum) {
            const cells = [];
            if (groups.has("dating")) {
                cells.push(`<div>GA by LMP<b>${gaTxt(c.gaByLmp)}</b></div>`);
                cells.push(`<div>EDD by LMP<b>${fmtIso(c.eddByLmp)}</b></div>`);
            }
            if (c.afi !== null) cells.push(`<div class="${flagCls(c.afiFlag)}">AFI<b>${c.afi} cm${flagTxt(c.afiFlag)}</b></div>`);
            if (c.sdpFlag) cells.push(`<div class="is-flag">Deepest pocket<b>${flagTxt(c.sdpFlag)}</b></div>`);
            if (c.cpr !== null) cells.push(`<div class="${c.cprFlag ? "is-flag" : ""}">CPR (MCA PI / UA PI)<b>${c.cpr}${c.cprFlag ? " (below 1.08)" : ""}</b></div>`);
            if (c.mcaPsvMom !== null) cells.push(`<div class="${flagCls(c.mcaPsvMomFlag)}">MCA PSV<b>${c.mcaPsvMom} MoM${flagTxt(c.mcaPsvMomFlag)}</b></div>`);
            if (c.ntFlag) cells.push(`<div class="is-flag">NT<b>${flagTxt(c.ntFlag)} - 99th centile 3.5 mm</b></div>`);
            if (c.cervixFlag) cells.push(`<div class="is-flag">Cervix<b>${flagTxt(c.cervixFlag)}</b></div>`);
            sum.innerHTML = cells.join("");
            sum.hidden = !cells.length;
        }
    }

    /* ---- scoring (TI-RADS / BI-RADS / O-RADS) ---- */

    function renderScoring(host, section) {
        const calc = state.calc;
        const ro = !canEdit();
        if (!calc) { host.innerHTML = "<p>Scoring calculator unavailable.</p>"; return; }
        section.scoringState = section.scoringState || {};
        if (section.scoring === "tirads") {
            const nodules = section.scoringState.nodules = section.scoringState.nodules || [];
            const groupSelect = (n, i, group) => `<label class="rre-field"><span>${esc(group)}</span><select data-tr="${i}:${group}" ${ro ? "disabled" : ""}><option value="">-</option>${calc.TIRADS_FEATURES[group].map((o) => `<option value="${o.value}" ${n[group] === o.value ? "selected" : ""}>${esc(o.label)} (${o.points})</option>`).join("")}</select></label>`;
            host.innerHTML = `<div class="rre-score">${nodules.map((n, i) => {
                const res = calc.scoreTirads(n);
                return `<div class="rre-nodule"><div class="rre-grid">
                    <label class="rre-field"><span>Location</span><input type="text" data-tr="${i}:location" value="${esc(n.location || "")}" placeholder="e.g. Right lobe, mid" ${ro ? "disabled" : ""}></label>
                    <label class="rre-field"><span>Max. size (mm)</span><input type="number" step="any" data-tr="${i}:sizeMm" value="${esc(n.sizeMm ?? "")}" ${ro ? "disabled" : ""}></label>
                    ${["composition", "echogenicity", "shape", "margin"].map((g) => groupSelect(n, i, g)).join("")}
                </div>
                <div class="rre-field" style="margin-top:8px"><span>Echogenic foci (all that apply)</span><div class="rre-tags">${calc.TIRADS_FEATURES.foci.map((o) => `<label class="rre-check"><input type="checkbox" data-tr-foci="${i}" value="${o.value}" ${(n.foci || []).includes(o.value) ? "checked" : ""} ${ro ? "disabled" : ""}> ${esc(o.label)} (${o.points})</label>`).join("")}</div></div>
                <div class="rre-nodule-result">${res.complete ? `${res.points} points · ${esc(res.label)} · ${esc(res.recommendation)}` : `<span style="color:var(--rre-muted)">Choose ${esc(res.missing.join(", "))}.</span>`}</div>
                ${ro ? "" : `<button type="button" class="rre-btn is-sm is-ghost" data-tr-remove="${i}">Remove nodule</button>`}
                </div>`;
            }).join("")}
            ${ro ? "" : `<div style="display:flex;gap:6px;flex-wrap:wrap"><button type="button" class="rre-btn is-sm" data-score-act="add"><i class="fa-solid fa-plus"></i> Add nodule</button>
            <button type="button" class="rre-btn is-sm" data-score-act="insert" ${nodules.length ? "" : "disabled"}><i class="fa-solid fa-arrow-down"></i> Insert result into impression</button></div>`}
            <div class="rre-ob-ref">ACR TI-RADS (Tessler et al., JACR 2017). The result is inserted into the impression only when you click.</div></div>`;
            host.querySelectorAll("[data-tr]").forEach((el) => {
                el.addEventListener(el.tagName === "SELECT" ? "change" : "input", () => {
                    const [i, key] = el.dataset.tr.split(":");
                    nodules[Number(i)][key] = key === "sizeMm" ? num(el.value) : el.value;
                    markDirty();
                    if (el.tagName === "SELECT") renderScoring(host, section);
                });
            });
            host.querySelectorAll("[data-tr-foci]").forEach((el) => {
                el.addEventListener("change", () => {
                    const n = nodules[Number(el.dataset.trFoci)];
                    const set = new Set(n.foci || []);
                    if (el.checked) set.add(el.value); else set.delete(el.value);
                    n.foci = [...set];
                    markDirty();
                    renderScoring(host, section);
                });
            });
            host.querySelectorAll("[data-tr-remove]").forEach((el) => el.addEventListener("click", () => {
                nodules.splice(Number(el.dataset.trRemove), 1);
                markDirty();
                renderScoring(host, section);
            }));
            host.querySelector('[data-score-act="add"]')?.addEventListener("click", () => {
                nodules.push({ location: "", sizeMm: null, composition: "", echogenicity: "", shape: "", margin: "", foci: [] });
                markDirty();
                renderScoring(host, section);
            });
            host.querySelector('[data-score-act="insert"]')?.addEventListener("click", () => {
                const lines = nodules.map((n) => calc.scoringImpression("tirads", n)).filter(Boolean);
                if (!lines.length) { toast("Complete at least one nodule first."); return; }
                insertIntoImpression(lines.map((l) => `<p>${esc(l)}</p>`).join(""));
            });
            return;
        }
        const list = section.scoring === "birads" ? calc.BIRADS_CATEGORIES : calc.ORADS_CATEGORIES;
        const st = section.scoringState;
        host.innerHTML = `<div class="rre-score"><div class="rre-grid">
            <label class="rre-field"><span>${section.scoring === "birads" ? "BI-RADS category" : "O-RADS US category"}</span><select data-sc="category" ${ro ? "disabled" : ""}><option value="">-</option>${list.map((c) => `<option value="${c.value}" ${String(st.category) === c.value ? "selected" : ""}>${esc(c.label)}</option>`).join("")}</select></label>
            <label class="rre-field"><span>Side</span><select data-sc="side" ${ro ? "disabled" : ""}>${["", "Right", "Left", "Bilateral"].map((v) => `<option value="${v}" ${st.side === v ? "selected" : ""}>${v || "-"}</option>`).join("")}</select></label>
        </div>
        ${ro ? "" : `<div><button type="button" class="rre-btn is-sm" data-score-act="insert"><i class="fa-solid fa-arrow-down"></i> Insert into impression</button></div>`}
        <div class="rre-ob-ref">${section.scoring === "birads" ? "ACR BI-RADS Atlas, 5th edition (2013)." : "ACR O-RADS US risk stratification (Andreotti et al., Radiology 2020)."} Inserted only when you click.</div></div>`;
        host.querySelectorAll("[data-sc]").forEach((el) => el.addEventListener("change", () => {
            st[el.dataset.sc] = el.value;
            markDirty();
        }));
        host.querySelector('[data-score-act="insert"]')?.addEventListener("click", () => {
            const text = calc.scoringImpression(section.scoring, st);
            if (!text) { toast("Choose a category first."); return; }
            insertIntoImpression(`<p>${esc(st.side ? `${st.side}: ${text}` : text)}</p>`);
        });
    }

    function insertIntoImpression(html) {
        const imp = (r().sections || []).find((s) => s.role === "impression");
        const ed = imp && state.editors.get(imp.key);
        if (!ed) { toast("This template has no impression section.", true); return; }
        ed.setHtml((ed.getHtml() || "") + html);
        markDirty();
        ed.focus();
        toast("Added to the impression. Review it before signing.");
    }

    /* ---- phrase popover ---- */

    function closePopover() {
        state.popover?.remove();
        state.popover = null;
    }

    function openPhrases(sectionKey, anchor) {
        closePopover();
        const section = (r().sections || []).find((s) => s.key === sectionKey);
        if (!section || !canEdit()) return;
        const phrases = ctx().phrases || [];
        // sections split from a former combined one still get its phrases
        const oldKey = { rkidney: "kidneys", lkidney: "kidneys", cbd: "biliary", pv: "biliary" }[section.key];
        const rank = (p) => (p.tag && (p.tag === section.key || p.tag === oldKey) ? 0 : p.tag === section.role ? 1 : p.tag ? 3 : 2);
        const sorted = phrases.slice().sort((a, b) => rank(a) - rank(b) || a.title.localeCompare(b.title));
        const pop = document.createElement("div");
        pop.className = "rre-pop";
        pop.setAttribute("role", "dialog");
        pop.setAttribute("aria-label", `Phrases for ${section.title}`);
        pop.innerHTML = `<input type="search" placeholder="Search phrases…" aria-label="Search phrases"><div data-list></div>`;
        const listEl = pop.querySelector("[data-list]");
        const draw = (q = "") => {
            const needle = q.trim().toLowerCase();
            const items = sorted.filter((p) => !needle || `${p.title} ${p.shortcut} ${p.tag}`.toLowerCase().includes(needle)).slice(0, 60);
            listEl.innerHTML = items.length
                ? items.map((p) => `<button type="button" class="rre-pop-item" data-phrase="${esc(p._id)}">${p.shortcut ? `<kbd>;${esc(p.shortcut)}</kbd>` : ""}${esc(p.title)}<small>${esc(window.LabFlowRichText.textOf(p.html))}</small></button>`).join("")
                : `<div class="rre-empty">No phrases. Add them in Radiology &rarr; Phrases.</div>`;
        };
        draw();
        // fixed to the viewport (the shell scrolls an inner box); any outside scroll closes it
        const rect = anchor.getBoundingClientRect();
        const below = window.innerHeight - rect.bottom > 380 || rect.top < 380;
        pop.style.top = below ? `${rect.bottom + 4}px` : "";
        pop.style.bottom = below ? "" : `${window.innerHeight - rect.top + 4}px`;
        pop.style.left = `${Math.max(8, Math.min(window.innerWidth - 428, rect.right - 420))}px`;
        root.appendChild(pop);
        state.popover = pop;
        const search = pop.querySelector("input");
        search.focus();
        search.addEventListener("input", () => draw(search.value));
        search.addEventListener("keydown", (e) => {
            if (e.key === "ArrowDown") { e.preventDefault(); listEl.querySelector("button")?.focus(); }
            if (e.key === "Enter") { e.preventDefault(); listEl.querySelector("button")?.click(); }
        });
        listEl.addEventListener("keydown", (e) => {
            const items = [...listEl.querySelectorAll("button")];
            const i = items.indexOf(document.activeElement);
            if (e.key === "ArrowDown") { e.preventDefault(); items[Math.min(items.length - 1, i + 1)]?.focus(); }
            if (e.key === "ArrowUp") { e.preventDefault(); (i <= 0 ? search : items[i - 1]).focus(); }
        });
        listEl.addEventListener("click", (e) => {
            const btn = e.target.closest("[data-phrase]");
            if (!btn) return;
            const p = phrases.find((x) => String(x._id) === btn.dataset.phrase);
            closePopover();
            const ed = state.editors.get(sectionKey);
            if (p && ed) ed.insertHtml(p.html);
        });
    }

    /* ---- images ---- */

    let imageToolsPromise = null;
    function loadImageTools() {
        if (window.LabFlowImageTools) return Promise.resolve(window.LabFlowImageTools);
        if (!imageToolsPromise) {
            imageToolsPromise = new Promise((resolve, reject) => {
                const s = document.createElement("script");
                s.src = `${ORIGIN}/js/radiologyImageTools.js?v=1`;
                s.onload = () => resolve(window.LabFlowImageTools);
                s.onerror = () => { imageToolsPromise = null; reject(new Error("Image tools could not be loaded.")); };
                document.head.appendChild(s);
            });
        }
        return imageToolsPromise;
    }

    function renderImages() {
        const rep = r();
        const ro = !canEdit();
        const images = (rep.images || []).slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
        $("images").innerHTML = `
            <h2><i class="fa-regular fa-images"></i> Images <small style="font-weight:500;color:var(--rre-muted)">${images.length ? `${images.filter((i) => i.include !== false).length} of ${images.length} in print` : ""}</small></h2>
            ${ro ? "" : `<div class="rre-drop" data-drop tabindex="0" role="button" aria-label="Add images">
                <i class="fa-solid fa-cloud-arrow-up"></i> Drop JPG / PNG here or <u>choose files</u><br><small>Exported from the console (DICOM files: export as JPG first). Large images are reduced before upload.</small>
                <input type="file" accept="image/jpeg,image/png,image/webp" multiple hidden data-file></div>`}
            <div class="rre-thumbs">${images.map((img, i) => `
                <figure class="rre-thumb ${img.include === false ? "is-off" : ""}" data-img="${esc(img._id)}" style="margin:0">
                    <img src="${esc(img.url)}" alt="${esc(img.caption || `Image ${i + 1}`)}" loading="lazy">
                    <input type="text" data-img-caption value="${esc(img.caption || "")}" placeholder="Caption" maxlength="160" ${ro ? "disabled" : ""}>
                    <div class="rre-thumb-bar">
                        <label class="rre-check" title="Print this image"><input type="checkbox" data-img-include ${img.include !== false ? "checked" : ""} ${ro ? "disabled" : ""}> Print</label>
                        ${ro ? "" : `<span><button type="button" class="rre-btn is-sm is-ghost" data-img-move="-1" title="Move earlier" ${i === 0 ? "disabled" : ""}>&larr;</button><button type="button" class="rre-btn is-sm is-ghost" data-img-move="1" title="Move later" ${i === images.length - 1 ? "disabled" : ""}>&rarr;</button><button type="button" class="rre-btn is-sm is-ghost" data-img-del title="Remove"><i class="fa-regular fa-trash-can"></i></button></span>`}
                    </div>
                </figure>`).join("")}</div>
            ${images.length ? `<div class="rre-grid" style="margin-top:10px">
                <label class="rre-field"><span>Images per page</span><select data-img-layout ${ro ? "disabled" : ""}>${[1, 2, 4, 6].map((n) => `<option value="${n}" ${Number(rep.imageLayout) === n ? "selected" : ""}>${n}</option>`).join("")}</select></label>
            </div>
            <label class="rre-check" style="margin-top:8px"><input type="checkbox" data-img-newpage ${rep.imagesOnNewPage ? "checked" : ""} ${ro ? "disabled" : ""}> Start images on a new page</label><br>
            <label class="rre-check" style="margin-top:4px"><input type="checkbox" data-img-print ${rep.showImagesInPrint !== false ? "checked" : ""} ${ro ? "disabled" : ""}> Show images in the printed report</label>` : ""}`;
        if (ro) return;
        const drop = $("images").querySelector("[data-drop]");
        const file = $("images").querySelector("[data-file]");
        drop.addEventListener("click", () => file.click());
        drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); file.click(); } });
        drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("is-over"); });
        drop.addEventListener("dragleave", () => drop.classList.remove("is-over"));
        drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("is-over"); addImages([...e.dataTransfer.files]); });
        file.addEventListener("change", () => { addImages([...file.files]); file.value = ""; });
        loadImageTools().catch(() => {});
    }

    async function addImages(files) {
        const list = files.filter((f) => f && f.type);
        if (!list.length) return;
        const bad = list.find((f) => !/^image\/(jpeg|png|webp)$/.test(f.type));
        if (bad) { toast(/dcm|dicom/i.test(bad.name + bad.type) ? "DICOM files are not read directly. Export the images as JPG or PNG from the console." : "Only JPG, PNG or WEBP images can be added.", true); return; }
        try {
            if (!state.reportId || state.dirty) await save({ silent: true });
            const tools = await loadImageTools();
            toast(`Preparing ${list.length} image${list.length === 1 ? "" : "s"}…`);
            const form = new FormData();
            const dims = [];
            for (const f of list.slice(0, 12)) {
                const out = await tools.compress(f, { maxSide: 1600, quality: 0.82 });
                form.append("images", out.blob, out.name);
                dims.push({ w: out.width, h: out.height });
            }
            form.append("dims", JSON.stringify(dims));
            const res = await api(`/reports/${state.reportId}/images`, { method: "POST", form });
            r().images = res.data.images;
            r().revision = res.data.revision;
            renderImages();
            toast("Images added.");
        } catch (error) {
            handleError(error, "Images could not be added.");
        }
    }

    /* ---- Form F ---- */

    function defaultFormF() {
        const rep = r();
        const b = ctx().booking || {};
        return {
            // Form F prints its own "Mrs. / Ms.": drop the booking's salutation
            patientName: String(rep.patient?.name || b.patientName || "").replace(/^((mrs|mr|ms|miss|smt|shrimati|kumari|km|mst|mx)\.?\s+){1,2}/i, ""),
            patientAge: rep.patient?.age || b.age || "",
            contactNumber: rep.patient?.phone || b.phone || "",
            referredBy: rep.referringDoctor || "",
            doctorName: rep.radiologist?.name || "",
            procedures: ["ultrasound"],
            indications: [],
            declarationDate: todayIso(),
            procedureDate: todayIso(),
            livingChildren: null,
        };
    }

    function formFMissing(f = {}) {
        const m = [];
        if (!f.patientName) m.push("patient's name");
        if (!f.patientAge) m.push("age");
        if (f.livingChildren === null || f.livingChildren === undefined || f.livingChildren === "") m.push("living children");
        if (!f.relativeName) m.push("husband's / relative's name");
        if (!f.address) m.push("address");
        if (!f.selfReferred && !f.referredBy) m.push("referred by");
        if (!f.lmpOrWeeks) m.push("LMP / weeks");
        if (!f.doctorName) m.push("doctor");
        if (!(f.indications || []).length) m.push("indication(s)");
        if (!(f.procedures || []).length) m.push("procedure(s)");
        if (!f.declarationDate) m.push("declaration date");
        if (!f.procedureDate) m.push("procedure date");
        if (!f.resultSummary) m.push("result (brief)");
        if (f.thumbImpression && !f.identifiedByName) m.push("identifier of thumb impression");
        return m;
    }

    function renderFormF() {
        const rep = r();
        const host = $("formf");
        if (!rep.pcpndt?.formFRequired) { host.hidden = true; host.innerHTML = ""; return; }
        host.hidden = false;
        if (!rep.pcpndt.formF) rep.pcpndt.formF = defaultFormF();
        const f = rep.pcpndt.formF;
        const lab = ctx().canEdit;
        const ro = !lab || Boolean(ctx().booking?.cancelled);
        const lists = ctx().formF || { indications: [], procedures: [] };
        const input = (key, label, type = "text", extra = "") => `<label class="rre-field"><span>${esc(label)}</span><input type="${type}" data-ff="${key}" value="${esc(f[key] ?? "")}" ${ro ? "disabled" : ""} ${extra}></label>`;
        const missing = formFMissing(f);
        const cs = ctx().settings || {};
        const centreMissing = [!cs.centreName && "name", !cs.centreAddress && "address", !cs.pcpndtRegNo && "PC&PNDT registration No."].filter(Boolean);
        host.innerHTML = `
            <h2><i class="fa-solid fa-file-signature"></i> PC&amp;PNDT Form F ${missing.length ? `<span class="rre-status is-draft">${missing.length} missing</span>` : `<span class="rre-status is-final">Complete</span>`}</h2>
            <p style="margin:0 0 8px;color:var(--rre-text-2);font-size:12px">Required for every pregnant woman before signing. The Act requires keeping it for 2 years: radiology reports and Form F are never removed by the automatic data clean-up. It is listed in the monthly Form F register. ${f.serialNo ? `Serial no. <b>${esc(f.serialNo)}</b>.` : ""}</p>
            ${centreMissing.length ? `<div class="rre-banner is-warn" style="margin:0 0 8px"><i class="fa-solid fa-triangle-exclamation"></i><div>The centre's ${esc(centreMissing.join(" and "))} ${centreMissing.length > 1 ? "are" : "is"} not set, so Form F prints ${centreMissing.length > 1 ? "them" : "it"} blank. Set ${centreMissing.length > 1 ? "them" : "it"} in Radiology &rarr; Settings (admin).</div></div>` : ""}
            <details ${missing.length ? "open" : ""}><summary style="cursor:pointer;font-weight:700;margin-bottom:8px">Section A - patient</summary>
            <div class="rre-grid">
                ${input("patientName", "Patient's name")}
                ${input("patientAge", "Age")}
                ${input("livingChildren", "Living children", "number", 'min="0" max="20"')}
                ${input("livingSons", "Living sons", "number", 'min="0" max="20"')}
                ${input("sonsAges", "Ages of sons")}
                ${input("livingDaughters", "Living daughters", "number", 'min="0" max="20"')}
                ${input("daughtersAges", "Ages of daughters")}
                <label class="rre-field"><span>Relation</span><select data-ff="relativeRelation" ${ro ? "disabled" : ""}>${["Husband", "Father", "Mother", "Wife", "Other"].map((v) => `<option ${f.relativeRelation === v ? "selected" : ""}>${v}</option>`).join("")}</select></label>
                ${input("relativeName", "Relative's name")}
                ${input("contactNumber", "Contact number")}
                <label class="rre-field" style="grid-column:1/-1"><span>Full postal address</span><textarea data-ff="address" rows="2" ${ro ? "disabled" : ""}>${esc(f.address || "")}</textarea></label>
                ${input("referredBy", "Referred by (doctor, address)")}
                <label class="rre-check"><input type="checkbox" data-ff="selfReferred" ${f.selfReferred ? "checked" : ""} ${ro ? "disabled" : ""}> Self-referral</label>
                ${f.selfReferred ? input("selfReferralBy", "Self-referral by") : ""}
                ${input("lmpOrWeeks", "LMP / weeks of pregnancy")}
            </div></details>
            <details ${missing.length ? "open" : ""}><summary style="cursor:pointer;font-weight:700;margin:8px 0">Section B - procedure</summary>
            <div class="rre-grid">
                ${input("doctorName", "Doctor performing the procedure")}
                ${input("declarationDate", "Woman's declaration date", "date")}
                ${input("procedureDate", "Procedure date", "date")}
            </div>
            <div class="rre-field" style="margin-top:8px"><span>Indication(s)</span>
                <div style="max-height:180px;overflow:auto;border:1px solid var(--rre-border);border-radius:8px;padding:6px 8px">${lists.indications.map(([code, text]) => `<label class="rre-check" style="font-weight:500;display:flex;margin:2px 0"><input type="checkbox" data-ff-ind value="${esc(code)}" ${(f.indications || []).includes(code) ? "checked" : ""} ${ro ? "disabled" : ""}> (${esc(code)}) ${esc(text)}</label>`).join("")}</div></div>
            ${input("indicationOther", "Other indication")}
            <div class="rre-field" style="margin-top:8px"><span>Procedure(s)</span><div class="rre-tags">${lists.procedures.map(([code, text]) => `<label class="rre-check" style="font-weight:500"><input type="checkbox" data-ff-proc value="${esc(code)}" ${(f.procedures || []).includes(code) ? "checked" : ""} ${ro ? "disabled" : ""}> ${esc(text)}</label>`).join("")}</div></div>
            ${(f.procedures || []).includes("other") ? input("procedureOther", "Other procedure") : ""}
            <label class="rre-field" style="margin-top:8px"><span>Result (brief, never the sex of the fetus)</span><textarea data-ff="resultSummary" rows="2" maxlength="300" ${ro ? "disabled" : ""}>${esc(f.resultSummary || "")}</textarea></label>
            <div class="rre-grid">
                ${input("conveyedTo", "Result conveyed to")}
                ${input("conveyedOn", "Conveyed on", "date")}
                ${input("mtpIndication", "Indication for MTP (if any)")}
            </div>
            <label class="rre-check" style="margin-top:8px"><input type="checkbox" data-ff="thumbImpression" ${f.thumbImpression ? "checked" : ""} ${ro ? "disabled" : ""}> Thumb impression (identified by another person)</label>
            ${f.thumbImpression ? `<div class="rre-grid">${input("identifiedByName", "Identified by (name)")}${input("identifiedByDetails", "Age, relation, address, contact")}${input("idProof", "ID proof")}</div>` : ""}
            </details>
            ${missing.length ? `<p style="color:var(--rre-warn);font-size:12px;margin:8px 0 0">Missing: ${esc(missing.join(", "))}.</p>` : ""}
            <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">
                ${state.reportId ? `<button type="button" class="rre-btn is-sm" data-act="formf-print"><i class="fa-solid fa-print"></i> Print Form F</button>` : ""}
                ${isSigned() && lab ? `<button type="button" class="rre-btn is-sm is-primary" data-act="formf-save">Save Form F</button>` : ""}
            </div>`;
        const onChange = (rerender) => {
            if (isSigned()) { state.formFDirty = true; } else markDirty();
            if (rerender) renderFormF();
        };
        host.querySelectorAll("[data-ff]").forEach((el) => {
            el.addEventListener(el.type === "checkbox" || el.tagName === "SELECT" || el.type === "date" ? "change" : "input", () => {
                const key = el.dataset.ff;
                f[key] = el.type === "checkbox" ? el.checked : el.type === "number" ? num(el.value) : el.value;
                onChange(el.type === "checkbox");
            });
        });
        host.querySelectorAll("[data-ff-ind]").forEach((el) => el.addEventListener("change", () => {
            const set = new Set(f.indications || []);
            if (el.checked) set.add(el.value); else set.delete(el.value);
            f.indications = lists.indications.map(([c]) => c).filter((c) => set.has(c));
            onChange(false);
        }));
        host.querySelectorAll("[data-ff-proc]").forEach((el) => el.addEventListener("change", () => {
            const set = new Set(f.procedures || []);
            if (el.checked) set.add(el.value); else set.delete(el.value);
            f.procedures = [...set];
            onChange(true);
        }));
    }

    /* ---- history ---- */

    async function loadHistory() {
        if (!state.reportId) return;
        try {
            const out = await api(`/reports/${state.reportId}/versions`);
            state.versions = out.data;
        } catch {
            state.versions = { versions: [], audit: [] };
        }
        renderHistory();
    }

    function renderHistory() {
        const host = $("history");
        const v = state.versions;
        if (!state.reportId) { host.innerHTML = `<h2><i class="fa-solid fa-clock-rotate-left"></i> History</h2><p style="color:var(--rre-muted);margin:0">Not saved yet. The report is created when you save.</p>`; return; }
        if (!v) { host.innerHTML = `<h2><i class="fa-solid fa-clock-rotate-left"></i> History</h2><p style="color:var(--rre-muted);margin:0">Loading…</p>`; return; }
        const labels = { created: "Started", saved: "Draft saved", finalized: "Signed", amended: "Amendment signed", "amend-started": "Amendment started", "amend-cancelled": "Amendment discarded", "images-added": "Images added", "image-removed": "Image removed", "form-f-updated": "Form F updated" };
        host.innerHTML = `<h2><i class="fa-solid fa-clock-rotate-left"></i> Versions &amp; history</h2>
            ${v.versions.length ? `<ul class="rre-list" style="margin-bottom:10px">${v.versions.map((x) => `<li><span><b>v${x.version}</b> ${x.status === "amended" ? "amended" : "signed"} <small>${esc(fmtDateTime(x.signedAt))}${x.radiologist ? ` · ${esc(x.radiologist)}` : ""}${x.reason ? ` · ${esc(x.reason)}` : ""}</small></span><button type="button" class="rre-btn is-sm" data-version="${x.version}" title="Open this signed version">PDF</button></li>`).join("")}</ul>` : `<p style="color:var(--rre-muted);margin:0 0 8px">No signed version yet.</p>`}
            ${v.audit?.length ? `<details><summary style="cursor:pointer;font-weight:600">Audit trail (${v.audit.length})</summary><ul class="rre-list" style="margin-top:8px">${v.audit.slice(0, 60).map((a) => `<li><span>${esc(labels[a.action] || a.action)}${a.detail ? ` <small>${esc(a.detail)}</small>` : ""}</span><small>${esc(a.byName || "")} · ${esc(fmtDateTime(a.at))}</small></li>`).join("")}</ul></details>` : ""}`;
    }

    /* ------------------------------------------------------------ actions */

    function buildPayload() {
        readEditors();
        const rep = r();
        const data = {
            templateId: rep.templateId || "",
            templateName: rep.templateName || "",
            views: rep.views || [],
            laterality: rep.laterality || "",
            referringDoctor: rep.referringDoctor || "",
            radiologistId: rep.radiologistId || "",
            imageLayout: rep.imageLayout,
            imagesOnNewPage: Boolean(rep.imagesOnNewPage),
            showImagesInPrint: rep.showImagesInPrint !== false,
            sections: (rep.sections || []).map((s) => ({
                key: s.key,
                title: s.title,
                role: s.role,
                kind: s.kind,
                html: enc(s.html),
                normalText: enc(s.normalText),
                defaultText: s.defaultText === undefined ? undefined : enc(s.defaultText),
                printTitle: s.printTitle !== false,
                hideIfEmpty: s.hideIfEmpty !== false,
                required: Boolean(s.required),
                measurements: s.measurements || [],
                values: s.values || {},
                scoring: s.scoring || "",
                scoringState: s.scoringState || {},
                gender: s.gender || "",
                obGroups: s.obGroups || [],
            })),
            images: (rep.images || []).map((i) => ({ _id: i._id, caption: i.caption || "", include: i.include !== false, order: i.order || 0 })),
            pregnant: Boolean(rep.pcpndt?.formFRequired),
            pcpndtApplicable: Boolean(rep.pcpndt?.applicable),
        };
        if (rep.obstetric) {
            const { computed, ...ob } = rep.obstetric;
            data.obstetric = ob;
        }
        if (rep.pcpndt?.formFRequired && rep.pcpndt.formF) {
            const { completedAt, ...formF } = rep.pcpndt.formF;
            data.formF = formF;
        }
        return data;
    }

    async function save({ silent = false } = {}) {
        if (!canEdit()) return null;
        if (state.saving) return state.saving;
        clearTimeout(state.autosaveTimer);
        const seq = state.changeSeq;
        const body = {
            reportId: state.reportId || undefined,
            bookingId: state.bookingId,
            testId: state.testId,
            revision: r().revision,
            data: buildPayload(),
        };
        state.saving = (async () => {
            renderSaved();
            try {
                const out = await api("/reports/save", { method: "POST", body });
                const saved = out.data.report;
                // Keep the on-screen objects (inputs are bound to them, and the user may
                // have typed while the request ran); take only what the server owns.
                const rep = r();
                for (const k of ["_id", "revision", "status", "version", "updatedAt", "createdAt", "displayStatus", "finalizedAt", "amendReason", "radiologist", "radiologistId"]) {
                    if (saved[k] !== undefined) rep[k] = saved[k];
                }
                if (saved.pcpndt) {
                    rep.pcpndt = rep.pcpndt || {};
                    rep.pcpndt.applicable = saved.pcpndt.applicable;
                    rep.pcpndt.formFRequired = saved.pcpndt.formFRequired;
                    if (rep.pcpndt.formF && saved.pcpndt.formF?.serialNo) rep.pcpndt.formF.serialNo = saved.pcpndt.formF.serialNo;
                }
                if (saved.obstetric && rep.obstetric) rep.obstetric.computed = saved.obstetric.computed;
                const known = new Set((rep.images || []).map((i) => String(i._id)));
                if ((saved.images || []).some((i) => !known.has(String(i._id)))) rep.images = saved.images;
                const firstSave = !state.reportId;
                state.reportId = saved._id;
                if (state.changeSeq === seq) state.dirty = false;
                renderHead();
                if (firstSave) {
                    const studies = ctx().studies || [];
                    const s = studies.find((x) => x.testId === state.testId);
                    if (s) { s.reportId = saved._id; s.status = "draft"; }
                    renderStudies();
                    renderFormF();
                }
                loadHistory();
                if (!silent) toast("Draft saved.");
                return saved;
            } catch (error) {
                handleError(error, "The report could not be saved.");
                throw error;
            } finally {
                state.saving = null;
                renderSaved();
            }
        })();
        return state.saving;
    }

    function handleError(error, fallback) {
        if (error?.code === "REVISION_CONFLICT" || error?.code === "REPORT_EXISTS") {
            state.conflict = true;
            renderBanners();
        }
        if (error?.status === 402) {
            toast(error.message || "This report is on hold.", true);
            return;
        }
        toast(error?.message || fallback, true);
    }

    async function reportPdfBlob({ letterhead = true, version = null } = {}) {
        const qs = new URLSearchParams({ letterhead: letterhead ? "1" : "0" });
        if (version) qs.set("version", String(version));
        const res = await api(`/reports/${state.reportId}/pdf?${qs.toString()}`, { raw: true });
        return res.blob();
    }

    function openModal(html, { wide = false } = {}) {
        const modal = modalEl;
        modal.innerHTML = `<div class="rre-dialog ${wide ? "is-wide" : ""}" role="dialog" aria-modal="true">${html}</div>`;
        modal.hidden = false;
        const first = modal.querySelector("[autofocus], textarea, input, button");
        first?.focus();
        return modal.firstElementChild;
    }

    function closeModal() {
        const modal = modalEl;
        const frame = modal.querySelector("iframe");
        if (frame?.dataset.blob) URL.revokeObjectURL(frame.dataset.blob);
        modal.hidden = true;
        modal.innerHTML = "";
    }

    async function preview() {
        try {
            if (!state.reportId || state.dirty) await save({ silent: true });
            const dlg = openModal(`<h2>Preview ${isSigned() ? "" : "<small style='color:var(--rre-warn)'>(draft - not signed)</small>"}</h2><iframe title="Report preview"></iframe><div class="rre-dialog-foot"><button type="button" class="rre-btn" data-modal="close">Close</button></div>`, { wide: true });
            const blob = await reportPdfBlob({ letterhead: true });
            const url = URL.createObjectURL(blob);
            const frame = dlg.querySelector("iframe");
            frame.dataset.blob = url;
            frame.src = url;
            api(`/reports/${state.reportId}/track`, { method: "POST", body: { action: "viewPdf" } }).catch(() => {});
        } catch (error) {
            closeModal();
            handleError(error, "Preview could not be prepared.");
        }
    }

    function finalizeChecklist() {
        readEditors();
        const rep = r();
        const items = [];
        items.push([Boolean(rep.radiologistId), "Reporting radiologist chosen"]);
        const imp = (rep.sections || []).find((s) => s.role === "impression");
        items.push([Boolean(imp && window.LabFlowRichText.textOf(imp.html)), "Impression written"]);
        const blanks = (rep.sections || []).filter((s) => /_{3,}/.test(window.LabFlowRichText.textOf(s.html)));
        if (blanks.length) items.push([false, `Fill or remove the ___ blanks in: ${blanks.map((s) => s.title).join(", ")}`]);
        const emptyRequired = (rep.sections || []).filter((s) => s.required && s.role !== "impression" && !window.LabFlowRichText.textOf(s.html) && !Object.keys(s.values || {}).length);
        if (emptyRequired.length) items.push([false, `Required: ${emptyRequired.map((s) => s.title).join(", ")}`]);
        if (rep.pcpndt?.formFRequired) {
            const m = formFMissing(rep.pcpndt.formF || {});
            items.push([!m.length, m.length ? `Form F incomplete: ${m.join(", ")}` : "Form F complete"]);
        }
        if (state.calc && (rep.pcpndt?.applicable || rep.pcpndt?.formFRequired)) {
            const text = (rep.sections || []).map((s) => `${s.title} ${window.LabFlowRichText.textOf(s.html)}`).join("\n");
            const hits = state.calc.findFetalSexTerms(text);
            items.push([!hits.length, hits.length ? `Remove wording about the sex of the fetus: ${hits.join(", ")}` : "No mention of fetal sex (PC&PNDT)"]);
        }
        return items;
    }

    function openFinalize() {
        if (!canEdit() || !ctx().canSign) return;
        const items = finalizeChecklist();
        const ok = items.every(([pass]) => pass);
        const rad = (ctx().radiologists || []).find((d) => String(d._id) === String(r().radiologistId || ""));
        const dlg = openModal(`<h2>${isAmending() ? "Sign the amendment" : "Sign the report"}</h2>
            <ul class="rre-checklist">${items.map(([pass, text]) => `<li><i class="fa-solid ${pass ? "fa-circle-check ok" : "fa-circle-xmark bad"}"></i><span>${esc(text)}</span></li>`).join("")}</ul>
            ${ok ? `<label class="rre-check" style="align-items:flex-start;font-weight:500"><input type="checkbox" data-confirm autofocus> <span>I have reviewed the complete report${(r().images || []).length ? ", its measurements and images" : " and its measurements"}, and I sign it${rad ? ` as <b>${esc(rad.name)}</b>` : ""}. After signing the report is locked; changes need an amendment.</span></label>` : `<p style="color:var(--rre-bad);margin:0">Fix the items above, then sign.</p>`}
            <div class="rre-dialog-foot"><button type="button" class="rre-btn" data-modal="close">Cancel</button>${ok ? `<button type="button" class="rre-btn is-ok" data-modal="sign" disabled><i class="fa-solid fa-signature"></i> Sign</button>` : ""}</div>`);
        const cb = dlg.querySelector("[data-confirm]");
        const btn = dlg.querySelector('[data-modal="sign"]');
        cb?.addEventListener("change", () => { btn.disabled = !cb.checked; });
        btn?.addEventListener("click", async () => {
            btn.disabled = true;
            try {
                if (!state.reportId || state.dirty) await save({ silent: true });
                const out = await api(`/reports/${state.reportId}/finalize`, { method: "POST", body: { revision: r().revision, confirm: true } });
                closeModal();
                state.report = out.data.report;
                state.dirty = false;
                const s = (ctx().studies || []).find((x) => x.testId === state.testId);
                if (s) s.status = state.report.status;
                renderAll();
                loadHistory();
                toast(`Signed (version ${state.report.version}).`);
            } catch (error) {
                btn.disabled = false;
                if (error?.details?.problems) {
                    dlg.querySelector(".rre-checklist").insertAdjacentHTML("beforeend", error.details.problems.map((p) => `<li><i class="fa-solid fa-circle-xmark bad"></i><span>${esc(p)}</span></li>`).join(""));
                }
                handleError(error, "The report could not be signed.");
            }
        });
    }

    function openAmend() {
        const dlg = openModal(`<h2>Amend signed report</h2>
            <p style="margin:0 0 8px">The signed version ${esc(r().version)} is kept unchanged and stays available. Patients keep getting it until you sign the amendment.</p>
            <label class="rre-field"><span>Reason for the amendment</span><textarea data-reason rows="3" maxlength="300" autofocus placeholder="e.g. Corrected laterality of the renal cyst"></textarea></label>
            <div class="rre-dialog-foot"><button type="button" class="rre-btn" data-modal="close">Cancel</button><button type="button" class="rre-btn is-warn" data-modal="amend">Start amendment</button></div>`);
        dlg.querySelector('[data-modal="amend"]').addEventListener("click", async () => {
            const reason = dlg.querySelector("[data-reason]").value.trim();
            if (reason.length < 5) { toast("Write the reason (at least 5 characters).", true); return; }
            try {
                const out = await api(`/reports/${state.reportId}/amend`, { method: "POST", body: { reason, revision: r().revision } });
                closeModal();
                state.report = out.data.report;
                renderAll();
                loadHistory();
                toast("Amendment started. Edit and sign again.");
            } catch (error) {
                handleError(error, "The amendment could not be started.");
            }
        });
    }

    async function cancelAmendment() {
        if (!window.confirm("Discard the amendment and go back to the signed version? Changes made since will be lost.")) return;
        try {
            const out = await api(`/reports/${state.reportId}/cancel-amendment`, { method: "POST", body: {} });
            state.report = out.data.report;
            state.dirty = false;
            renderAll();
            loadHistory();
            toast("Amendment discarded.");
        } catch (error) {
            handleError(error, "Could not discard the amendment.");
        }
    }

    async function printReport() {
        try {
            const letterhead = localStorage.getItem(LETTERHEAD_KEY) !== "0";
            const blob = await reportPdfBlob({ letterhead });
            const url = URL.createObjectURL(blob);
            const frame = document.createElement("iframe");
            frame.style.cssText = "position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0";
            frame.src = url;
            frame.onload = () => {
                try {
                    frame.contentWindow.focus();
                    frame.contentWindow.print();
                } catch {
                    window.open(url, "_blank");
                }
                setTimeout(() => { frame.remove(); URL.revokeObjectURL(url); }, 60000);
            };
            document.body.appendChild(frame);
            api(`/reports/${state.reportId}/track`, { method: "POST", body: { action: "printDialog" } }).catch(() => {});
        } catch (error) {
            handleError(error, "The report could not be printed.");
        }
    }

    async function downloadPdf() {
        try {
            const blob = await reportPdfBlob({ letterhead: localStorage.getItem(LETTERHEAD_KEY) !== "0" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `${titleCase(r().patient?.name || "Patient").replace(/\s+/g, "_")}-${r().bookingId}-${(r().studyName || "report").replace(/[^\w]+/g, "_")}.pdf`;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 30000);
            api(`/reports/${state.reportId}/track`, { method: "POST", body: { action: "downloadPdf" } }).catch(() => {});
        } catch (error) {
            handleError(error, "The PDF could not be downloaded.");
        }
    }

    let shareDialogPromise = null;
    function loadShareDialog() {
        if (window.LabFlowReportShare?.open) return Promise.resolve(window.LabFlowReportShare);
        if (!shareDialogPromise) {
            shareDialogPromise = new Promise((resolve, reject) => {
                const s = document.createElement("script");
                s.src = `${ORIGIN}/js/reportShareDialog.js?v=1`;
                s.onload = () => (window.LabFlowReportShare?.open ? resolve(window.LabFlowReportShare) : reject(new Error("Send dialog failed to start.")));
                s.onerror = () => { shareDialogPromise = null; reject(new Error("Send dialog could not be loaded.")); };
                document.head.appendChild(s);
            });
        }
        return shareDialogPromise;
    }

    async function sendReport() {
        try {
            const share = await loadShareDialog();
            const rep = r();
            const b = ctx().booking || {};
            share.open({
                kind: "radiology",
                title: "Send Report",
                bookingId: rep.bookingId,
                report: { patientName: titleCase(rep.patient?.name || b.patientName), bookingId: rep.bookingId, studyName: rep.studyName, reportedOn: rep.finalizedAt },
                phoneSources: [b, { patientPhone: rep.patient?.phone }],
                publicUrl: async () => {
                    const out = await api(`/reports/${state.reportId}/share-link`);
                    return out.data.url ? `${ORIGIN}${out.data.url}` : "";
                },
                getPdfBlob: () => reportPdfBlob({ letterhead: true }),
                sendEmail: async ({ email }) => {
                    const out = await api(`/reports/${state.reportId}/email`, { method: "POST", body: { email } });
                    return { message: out.message || `Report emailed to ${email}.` };
                },
                onWhatsappOpened: () => api(`/reports/${state.reportId}/track`, { method: "POST", body: { action: "whatsappOpen" } }).catch(() => {}),
            }).catch((error) => toast(error?.message || "Send dialog failed.", true));
        } catch (error) {
            toast(error?.message || "Send dialog could not be opened.", true);
        }
    }

    async function saveFormFSigned() {
        try {
            const { completedAt, ...formF } = r().pcpndt.formF || {};
            const out = await api(`/reports/${state.reportId}/form-f`, { method: "PUT", body: { formF, revision: r().revision } });
            state.report = out.data.report;
            state.formFDirty = false;
            renderFormF();
            loadHistory();
            toast("Form F saved.");
        } catch (error) {
            handleError(error, "Form F could not be saved.");
        }
    }

    /** Section text exactly as the template put it there: nobody has typed in it. */
    function isTemplateText(section) {
        const RT = window.LabFlowRichText;
        const same = (html) => {
            const box = document.createElement("div");
            box.innerHTML = RT.sanitize(html || "");
            return RT.sanitize(box.innerHTML).trim();
        };
        const now = same(section.html);
        return [section.normalText, section.defaultText].some((t) => t && same(t) === now);
    }

    const hasValues = (section) => Object.keys(section.values || {}).length > 0;

    /**
     * Loads the saved template into the report: another template, or the current
     * one again after it was edited. Text that came from the old template is
     * replaced; text the user typed is only replaced when they say so.
     */
    async function applyTemplate(templateId) {
        const rep = r();
        if (!templateId || !canEdit()) return;
        const reload = String(templateId) === String(rep.templateId || "");
        renderMeta(); // the list shows the current template until the new one is in
        try {
            const d = (await api(`/templates/${encodeURIComponent(templateId)}/sections?gender=${encodeURIComponent(rep.patient?.gender || "")}`)).data;
            readEditors();
            const next = new Map(d.sections.map((s) => [s.key, s]));
            const typed = [];
            const dropped = [];
            for (const s of rep.sections || []) {
                const own = Boolean(s.html) && !isTemplateText(s);
                if (!next.has(s.key)) {
                    if (own || hasValues(s)) dropped.push(s);
                } else if (own && s.role !== "history") typed.push(s); // the history is the patient's, always kept
            }
            if (!typed.length && !dropped.length) return finishTemplate(d, reload, false);

            const names = (list) => list.map((s) => `<b>${esc(s.title)}</b>`).join(", ");
            const dlg = openModal(`<h2>Load "${esc(d.templateName)}"</h2>
                ${typed.length ? `<p>These sections have text that differs from the old template: ${names(typed)}.</p><p>Keep that text, or replace it with the text of the template?</p>` : ""}
                ${dropped.length ? `<p>Not in this template, will be removed from the report: ${names(dropped)}.</p>` : ""}
                <div class="rre-dialog-foot">
                    <button type="button" class="rre-btn" data-modal="close">Cancel</button>
                    ${typed.length ? `<button type="button" class="rre-btn" data-tpl-load="replace">Replace with template text</button>` : ""}
                    <button type="button" class="rre-btn is-primary" data-tpl-load="keep" autofocus>${typed.length ? "Keep my text" : "Load template"}</button>
                </div>`);
            dlg.addEventListener("click", (e) => {
                const how = e.target.closest("[data-tpl-load]")?.dataset.tplLoad;
                if (!how) return;
                closeModal();
                readEditors();
                finishTemplate(d, reload, how === "replace");
            });
        } catch (error) {
            handleError(error, "The template could not be loaded.");
        }
    }

    function finishTemplate(d, reload, replaceTyped) {
        const rep = r();
        const old = new Map((rep.sections || []).map((s) => [s.key, s]));
        rep.sections = d.sections.map((s) => {
            const prev = old.get(s.key);
            if (!prev) return s;
            const values = {};
            for (const m of s.measurements || []) if (prev.values?.[m.key] !== undefined) values[m.key] = prev.values[m.key];
            let html = s.html;
            if (prev.html) {
                if (!isTemplateText(prev)) html = s.role !== "history" && replaceTyped ? s.html : prev.html;
                // Normal was pressed in a section that starts empty: the edited normal text
                else if (reload && !s.html) html = s.normalText;
            }
            return { ...s, html, values, scoringState: prev.scoring === s.scoring ? prev.scoringState : s.scoringState };
        });
        rep.templateId = d.templateId;
        rep.templateName = d.templateName;
        rep.pcpndt = rep.pcpndt || {};
        if (d.pcpndt || d.formFRequired) rep.pcpndt.applicable = true;
        if (d.formFRequired || d.hasObstetric) {
            rep.pcpndt.formFRequired = true;
            if (!rep.pcpndt.formF) rep.pcpndt.formF = defaultFormF();
        }
        if (d.hasObstetric) obState();
        state.context.viewOptions = d.viewOptions || [];
        state.context.laterality = d.laterality;
        state.context.templateChanged = false;
        renderBanners();
        renderMeta();
        renderSections();
        recomputeMeasurements();
        renderFormF();
        markDirty();
        toast(`"${d.templateName}" loaded. Read the report before signing.`);
    }

    /* ------------------------------------------------------------ events */

    root.addEventListener("click", (e) => {
        const act = e.target.closest("[data-act]")?.dataset.act;
        if (act === "back") return go("radiology");
        if (act === "save") return void save().catch(() => {});
        if (act === "template-reload") return void applyTemplate(r()?.templateId);
        if (act === "normal-all") return void fillAllNormal();
        if (act === "preview") return void preview();
        if (act === "finalize") return openFinalize();
        if (act === "amend") return openAmend();
        if (act === "cancel-amend") return void cancelAmendment();
        if (act === "print") return void printReport();
        if (act === "pdf") return void downloadPdf();
        if (act === "send") return void sendReport();
        if (act === "reload") return void load().catch((err) => handleError(err, "Reload failed."));
        if (act === "formf-print") return void window.open(`${API}/reports/${state.reportId}/form-f.pdf`, "_blank");
        if (act === "formf-save") return void saveFormFSigned();

        const study = e.target.closest("[data-study]")?.dataset.study;
        if (study && study !== state.testId) {
            (async () => {
                if (state.dirty) await save({ silent: true }).catch(() => {});
                go("radiologyReport", { bookingId: state.bookingId, testId: study });
            })();
            return;
        }

        const secAct = e.target.closest("[data-sec-act]");
        if (secAct) {
            const key = secAct.closest("[data-section]")?.dataset.section;
            setFocus(key);
            if (secAct.dataset.secAct === "normal") fillNormal(key);
            if (secAct.dataset.secAct === "phrases") openPhrases(key, secAct);
            if (secAct.dataset.secAct === "clear") {
                const ed = state.editors.get(key);
                if (ed && !ed.isEmpty() && window.confirm("Clear the text of this section?")) { ed.setHtml(""); markDirty(); }
            }
            return;
        }

        const view = e.target.closest("[data-view]");
        if (view && canEdit()) {
            const v = view.dataset.view;
            const set = new Set(r().views || []);
            if (set.has(v)) set.delete(v); else set.add(v);
            r().views = [...set];
            view.classList.toggle("is-on", set.has(v));
            view.setAttribute("aria-pressed", set.has(v) ? "true" : "false");
            markDirty();
            return;
        }

        const version = e.target.closest("[data-version]")?.dataset.version;
        if (version) {
            // open the tab inside the click (pop-up blockers), fill it when the PDF is ready
            const win = window.open("", "_blank");
            try { if (win) win.document.body.textContent = "Preparing the PDF…"; } catch { /* not ours */ }
            reportPdfBlob({ letterhead: true, version }).then((blob) => {
                const url = URL.createObjectURL(blob);
                if (win && !win.closed) { win.location.href = url; return; }
                const a = document.createElement("a");
                a.href = url;
                a.download = `${r().bookingId}-v${version}.pdf`;
                document.body.appendChild(a);
                a.click();
                a.remove();
                setTimeout(() => URL.revokeObjectURL(url), 30000);
            }).catch((err) => {
                try { win?.close(); } catch { /* gone */ }
                handleError(err, "That version could not be opened.");
            });
            return;
        }

        const img = e.target.closest("[data-img]");
        if (img && canEdit()) {
            const id = img.dataset.img;
            const images = (r().images || []).slice().sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
            const i = images.findIndex((x) => String(x._id) === id);
            if (e.target.closest("[data-img-del]")) {
                if (!window.confirm("Remove this image from the report?")) return;
                api(`/reports/${state.reportId}/images/${id}`, { method: "DELETE" })
                    .then((out) => { r().images = out.data.images; r().revision = out.data.revision; renderImages(); })
                    .catch((err) => handleError(err, "The image could not be removed."));
                return;
            }
            const move = e.target.closest("[data-img-move]");
            if (move) {
                const j = i + Number(move.dataset.imgMove);
                if (j < 0 || j >= images.length) return;
                [images[i], images[j]] = [images[j], images[i]];
                images.forEach((x, k) => { x.order = k + 1; });
                r().images = images;
                renderImages();
                markDirty();
            }
        }
    });

    root.addEventListener("change", (e) => {
        const t = e.target;
        if (t.matches('[data-act="letterhead"]')) {
            localStorage.setItem(LETTERHEAD_KEY, t.checked ? "1" : "0");
            return;
        }
        const meta = t.dataset.meta;
        if (meta && canEdit()) {
            const rep = r();
            if (meta === "template") return void applyTemplate(t.value);
            if (meta === "radiologist") {
                rep.radiologistId = t.value || null;
                const d = (ctx().radiologists || []).find((x) => String(x._id) === t.value);
                rep.radiologist = d ? { name: d.name, qualification: d.qualification, designation: d.designation, regNo: d.regNo, signatureUrl: d.signatureUrl } : {};
                if (rep.pcpndt?.formF && !rep.pcpndt.formF.doctorName && d) { rep.pcpndt.formF.doctorName = d.name; renderFormF(); }
            }
            if (meta === "laterality") rep.laterality = t.value;
            if (meta === "pregnant") {
                rep.pcpndt = rep.pcpndt || {};
                rep.pcpndt.formFRequired = t.checked;
                if (t.checked) {
                    rep.pcpndt.applicable = true;
                    if (!rep.pcpndt.formF) rep.pcpndt.formF = defaultFormF();
                }
                renderMeta();
                renderFormF();
            }
            markDirty();
            return;
        }
        const thumb = t.closest("[data-img]");
        if (thumb && canEdit()) {
            const img = (r().images || []).find((x) => String(x._id) === thumb.dataset.img);
            if (img && t.matches("[data-img-include]")) { img.include = t.checked; thumb.classList.toggle("is-off", !t.checked); markDirty(); }
            return;
        }
        if (t.matches("[data-img-layout]")) { r().imageLayout = Number(t.value); markDirty(); }
        if (t.matches("[data-img-newpage]")) { r().imagesOnNewPage = t.checked; markDirty(); }
        if (t.matches("[data-img-print]")) { r().showImagesInPrint = t.checked; markDirty(); }
    });

    root.addEventListener("input", (e) => {
        const t = e.target;
        if (t.dataset.meta === "referringDoctor" && canEdit()) { r().referringDoctor = t.value; markDirty(); }
        if (t.matches("[data-img-caption]") && canEdit()) {
            const img = (r().images || []).find((x) => String(x._id) === t.closest("[data-img]")?.dataset.img);
            if (img) { img.caption = t.value; markDirty(); }
        }
    });

    root.addEventListener("keydown", (e) => {
        if (e.target.dataset?.meta === "addView" && e.key === "Enter") {
            e.preventDefault();
            const v = e.target.value.trim();
            if (v && canEdit()) {
                r().views = [...new Set([...(r().views || []), v])];
                renderMeta();
                markDirty();
            }
        }
    });

    function onDocKey(e) {
        if (!root.isConnected) { teardown(); return; }
        if (e.key === "Escape") {
            if (state.popover) { closePopover(); return; }
            if (!modalEl.hidden) { closeModal(); return; }
        }
        const mod = e.ctrlKey || e.metaKey;
        if (mod && !e.shiftKey && e.key.toLowerCase() === "s") {
            e.preventDefault();
            if (canEdit()) save().catch(() => {});
            return;
        }
        if (mod && e.key === "Enter") {
            e.preventDefault();
            openFinalize();
            return;
        }
        if (mod && e.shiftKey && e.key.toLowerCase() === "n") {
            e.preventDefault();
            fillAllNormal();
            return;
        }
        if (e.altKey && !mod && e.code === "KeyN") {
            e.preventDefault();
            if (state.focusKey) fillNormal(state.focusKey);
            return;
        }
        if (e.altKey && !mod && e.code === "KeyP") {
            e.preventDefault();
            const btn = root.querySelector(`[data-section="${CSS.escape(state.focusKey)}"] [data-sec-act="phrases"]`);
            if (btn) openPhrases(state.focusKey, btn);
        }
    }
    function onDocClick(e) {
        if (!root.isConnected) { teardown(); return; }
        if (state.popover && !state.popover.contains(e.target) && !e.target.closest('[data-sec-act="phrases"]')) closePopover();
    }
    function onDocScroll(e) {
        if (state.popover && !state.popover.contains(e.target)) closePopover();
    }
    function onBeforeUnload(e) {
        if (state.dirty) { e.preventDefault(); e.returnValue = ""; }
    }
    document.addEventListener("keydown", onDocKey);
    document.addEventListener("click", onDocClick);
    document.addEventListener("scroll", onDocScroll, true);
    window.addEventListener("beforeunload", onBeforeUnload);

    function teardown() {
        if (state.destroyed) return;
        state.destroyed = true;
        // leaving with unsaved text: one last save in the background
        if (state.dirty && canEdit() && state.reportId && !state.conflict) {
            try {
                const body = JSON.stringify({ reportId: state.reportId, bookingId: state.bookingId, testId: state.testId, revision: r().revision, data: buildPayload() });
                if (body.length < 60000) {
                    fetch(`${API}/reports/save`, { method: "POST", credentials: "include", keepalive: true, headers: { "Content-Type": "application/json" }, body }).catch(() => {});
                }
            } catch { /* page is going away */ }
        }
        clearTimeout(state.autosaveTimer);
        clearTimeout(state.toastTimer);
        closePopover();
        document.removeEventListener("keydown", onDocKey);
        document.removeEventListener("click", onDocClick);
        document.removeEventListener("scroll", onDocScroll, true);
        window.removeEventListener("beforeunload", onBeforeUnload);
        closeModal();
        modalEl.remove();
        toastEl.remove();
    }
    window.cleanupCurrentPage = teardown;

    /* ------------------------------------------------------------ boot */
    const ready = (async () => {
        if (!state.reportId && !(state.bookingId && state.testId)) {
            $("study").textContent = "No study selected";
            $("sections").innerHTML = `<div class="rre-card rre-empty">Open a study from the Radiology worklist.</div>`;
            root.setAttribute("aria-busy", "false");
            return;
        }
        try {
            await Promise.all([loadCalc(), loadRichText()]);
            await load();
        } catch (error) {
            $("study").textContent = "Report could not be opened";
            $("sections").innerHTML = `<div class="rre-card rre-empty">${esc(error?.message || "Please try again.")}</div>`;
            root.setAttribute("aria-busy", "false");
        }
    })();
    window.subpageReady = Promise.race([ready, new Promise((resolve) => setTimeout(resolve, 6000))]);
})();

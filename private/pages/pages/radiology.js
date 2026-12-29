/* ==========================================================================
   Radiology hub: worklist + set-up
   --------------------------------------------------------------------------
   Tabs: Worklist, Studies & prices, Templates, Phrases, Radiologists,
   Form F register, Settings. Set-up tabs show only for the admin and staff
   with "Manage tests" (the server checks again on every call).
   API: /api/v1/radiology/... (src/routes/radiology.routes.js)
   ========================================================================== */
(function radiologyHubPage() {
    "use strict";

    const root = (() => {
        const pages = Array.from(document.querySelectorAll("#rlhApp"))
            .filter((p) => p.dataset.rlhReady !== "1" && !p.closest('[data-lf-snapshot="true"]'));
        return pages.find((p) => p.closest('[data-staging-content-box="true"]')) || pages[0] || null;
    })();
    if (!root) return;
    root.dataset.rlhReady = "1";

    /* eslint-disable no-undef */
    const BASE = (typeof window.BASE_URL === "string" && window.BASE_URL)
        || (typeof BASE_URL !== "undefined" && BASE_URL)
        || window.location.origin;
    /* eslint-enable no-undef */
    const API = `${BASE}/api/v1/radiology`;
    const ORIGIN = window.location.origin;
    const TAB_KEY = "rlh:tab";
    const MODALITIES = { XRAY: "X-Ray", USG: "Ultrasound", CT: "CT", MRI: "MRI", MAMMO: "Mammography", DEXA: "DEXA", OTHER: "Other" };
    const STATUS_LABEL = { pending: "Pending", draft: "Draft", amending: "Amending", final: "Signed", amended: "Amended" };

    const $ = (name) => root.querySelector(`[data-rlh="${name}"]`);
    const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const titleCase = (s) => String(s || "").toLowerCase().replace(/(^|[\s.'-])(\p{L})/gu, (_, a, b) => a + b.toUpperCase());
    const money = (n) => (n === null || n === undefined || n === "" ? "-" : `₹${Number(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`);
    const todayIso = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    const shiftDays = (iso, days) => {
        const d = new Date(`${iso}T00:00:00Z`);
        d.setUTCDate(d.getUTCDate() + days);
        return d.toISOString().slice(0, 10);
    };
    const fmtDate = (d) => (d ? new Date(d).toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" }) : "");

    // dialog + toast live under <body> while the page is open (see radiology.html)
    const modalEl = $("modal");
    const toastEl = $("toast");
    document.body.appendChild(modalEl);
    document.body.appendChild(toastEl);
    modalEl.addEventListener("click", (e) => {
        if (e.target.closest('[data-modal="close"]')) closeModal();
    });

    const params = new URLSearchParams(window.location.search);
    const state = {
        destroyed: false,
        overview: null,
        canManage: false,
        tab: params.get("tab") || sessionStorage.getItem(TAB_KEY) || "worklist",
        wl: { from: todayIso(), to: todayIso(), status: "all", modality: "", q: "" },
        wlSeq: 0,
        searchTimer: null,
        toastTimer: null,
        studies: null,
        templates: null,
        phrases: null,
        radiologists: null,
        settings: null,
        formfMonth: todayIso().slice(0, 7),
        studyFilter: { modality: "", q: "" },
        templateFilter: { modality: "", q: "" },
        phraseFilter: "",
    };

    async function api(path, { method = "GET", body, form = null } = {}) {
        const init = { method, credentials: "include", cache: "no-store", headers: {} };
        if (form) init.body = form;
        else if (body !== undefined) {
            init.headers["Content-Type"] = "application/json";
            init.body = JSON.stringify(body);
        }
        const res = await fetch(`${API}${path}`, init);
        let data = null;
        try {
            data = await res.json();
        } catch {
            data = null;
        }
        if (!res.ok || data?.success === false) {
            const error = new Error(data?.message || `Request failed (${res.status}).`);
            error.status = res.status;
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

    function openEditor(row) {
        const query = row.reportId ? { reportId: row.reportId } : { bookingId: row.bookingId, testId: row.testId };
        if (typeof window.loadPage === "function") window.loadPage("radiologyReport", null, null, null, null, { queryParams: query });
    }

    /* ------------------------------------------------------------ modal */

    function openModal(html, { wide = false } = {}) {
        const modal = modalEl;
        modal.innerHTML = `<div class="rlh-dialog ${wide ? "is-wide" : ""}" role="dialog" aria-modal="true">${html}</div>`;
        modal.hidden = false;
        (modal.querySelector("[autofocus]") || modal.querySelector("input, select, textarea, button"))?.focus();
        return modal.firstElementChild;
    }

    function closeModal() {
        const modal = modalEl;
        if (typeof modal._onClose === "function") {
            const fn = modal._onClose;
            modal._onClose = null;
            fn();
        }
        modal.hidden = true;
        modal.innerHTML = "";
    }

    let richTextPromise = null;
    function loadScript(src, globalName) {
        if (window[globalName]) return Promise.resolve(window[globalName]);
        return new Promise((resolve, reject) => {
            const s = document.createElement("script");
            s.src = `${ORIGIN}${src}`;
            s.onload = () => (window[globalName] ? resolve(window[globalName]) : reject(new Error(`${globalName} failed to start.`)));
            s.onerror = () => reject(new Error("A page component could not be loaded. Check the connection and try again."));
            document.head.appendChild(s);
        });
    }
    const loadRichText = () => {
        richTextPromise = richTextPromise || loadScript("/js/radiologyRichText.js?v=2", "LabFlowRichText").catch((e) => { richTextPromise = null; throw e; });
        return richTextPromise;
    };

    /* ------------------------------------------------------------ head */

    function renderHead() {
        const o = state.overview || {};
        $("kpis").innerHTML = [
            ["studies", "Studies"],
            ["templates", "Templates"],
            ["radiologists", "Radiologists"],
            ["drafts", "Drafts open"],
        ].map(([k, label]) => `<div class="rlh-kpi"><b>${esc(o[k] ?? "-")}</b><span>${label}</span></div>`).join("");
        const banner = [];
        if (state.canManage && o.studies === 0) {
            banner.push(`<div class="rlh-banner"><i class="fa-solid fa-wand-magic-sparkles fa-lg"></i><div><b>Set up radiology in one step.</b><br>Add ready-made X-Ray, ultrasound, CT, MRI, mammography and DEXA studies with report templates and a phrase library. You choose the studies and prices; they become normal bookable tests.</div><button type="button" class="rlh-btn is-primary" data-act="catalog">Choose starter studies</button></div>`);
        } else if (state.canManage && o.studies > 0 && o.radiologists === 0) {
            banner.push(`<div class="rlh-banner is-warn"><i class="fa-solid fa-user-doctor fa-lg"></i><div><b>Add a radiologist</b> (name, qualification, registration number, signature). Reports cannot be signed without one.</div><button type="button" class="rlh-btn" data-act="add-radiologist">Add radiologist</button></div>`);
        }
        if (state.canManage && o.catalogUpdate && o.catalogUpdate.newTemplates > 0) {
            banner.push(`<div class="rlh-banner"><i class="fa-solid fa-file-medical fa-lg"></i><div><b>${esc(o.catalogUpdate.newTemplates)} new report templates are ready</b><br>Each examination now has its own organ-wise template. Templates you have edited and reports already made are not changed.</div><button type="button" class="rlh-btn is-primary" data-act="update-templates">Add new templates</button></div>`);
        }
        if (state.canManage && o.catalogUpdate && o.catalogUpdate.newStudies > 0) {
            banner.push(`<div class="rlh-banner"><i class="fa-solid fa-gift fa-lg"></i><div><b>${esc(o.catalogUpdate.newStudies)} more ready-made studies are available</b><br>CT, MRI, mammography, DEXA and many more X-Ray and ultrasound studies, each with its report template. Tick the ones your centre does and set your prices.</div><button type="button" class="rlh-btn is-primary" data-act="catalog">See starter studies</button></div>`);
        }
        $("banner").innerHTML = banner.join("");
        root.querySelectorAll("[data-manage]").forEach((el) => { el.hidden = !state.canManage; });
        root.querySelectorAll("[data-tab]").forEach((el) => el.setAttribute("aria-selected", String(el.dataset.tab === state.tab)));
    }

    function setTab(tab) {
        const allowed = state.canManage ? ["worklist", "studies", "templates", "phrases", "radiologists", "formf", "settings"] : ["worklist", "formf"];
        state.tab = allowed.includes(tab) ? tab : "worklist";
        sessionStorage.setItem(TAB_KEY, state.tab);
        renderHead();
        renderPanel();
    }

    function renderPanel() {
        const panel = $("panel");
        panel.innerHTML = `<div class="rlh-empty">Loading…</div>`;
        const run = {
            worklist: renderWorklist,
            studies: renderStudies,
            templates: renderTemplates,
            phrases: renderPhrases,
            radiologists: renderRadiologists,
            formf: renderFormF,
            settings: renderSettings,
        }[state.tab];
        Promise.resolve(run()).catch((error) => {
            if (state.destroyed) return;
            panel.innerHTML = `<div class="rlh-empty">${esc(error?.message || "Could not load.")}</div>`;
        });
    }

    /* ============================================================ worklist */

    function renderWorklist() {
        const w = state.wl;
        $("panel").innerHTML = `
            <div class="rlh-bar">
                <label class="rlh-field"><span>From</span><input type="date" data-wl="from" value="${esc(w.from)}"></label>
                <label class="rlh-field"><span>To</span><input type="date" data-wl="to" value="${esc(w.to)}"></label>
                <div style="display:flex;gap:4px">
                    <button type="button" class="rlh-btn is-sm" data-range="0">Today</button>
                    <button type="button" class="rlh-btn is-sm" data-range="6">7 days</button>
                    <button type="button" class="rlh-btn is-sm" data-range="29">30 days</button>
                </div>
                <label class="rlh-field"><span>Modality</span><select data-wl="modality">
                    <option value="">All</option>${Object.entries(MODALITIES).map(([k, v]) => `<option value="${k}" ${w.modality === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>
                <label class="rlh-field rlh-grow"><span>Search</span><input type="search" data-wl="q" value="${esc(w.q)}" placeholder="Patient, booking ID or mobile"></label>
                <button type="button" class="rlh-btn" data-act="wl-refresh" title="Refresh"><i class="fa-solid fa-rotate"></i></button>
            </div>
            <div class="rlh-counts" data-wl-counts></div>
            <div data-wl-body><div class="rlh-empty">Loading…</div></div>`;
        return loadWorklist();
    }

    async function loadWorklist() {
        const seq = ++state.wlSeq;
        const w = state.wl;
        const qs = new URLSearchParams({ from: w.from, to: w.to, status: w.status });
        if (w.modality) qs.set("modality", w.modality);
        if (w.q) qs.set("q", w.q);
        const body = root.querySelector("[data-wl-body]");
        try {
            const out = await api(`/worklist?${qs.toString()}`);
            if (seq !== state.wlSeq || state.destroyed || state.tab !== "worklist") return;
            const d = out.data;
            const counts = d.counts || {};
            const total = Object.values(counts).reduce((a, b) => a + b, 0);
            root.querySelector("[data-wl-counts]").innerHTML = [
                ["all", `All ${total}`],
                ["pending", `Pending ${counts.pending || 0}`],
                ["draft", `Draft ${(counts.draft || 0) + (counts.amending || 0)}`],
                ["final", `Signed ${(counts.final || 0) + (counts.amended || 0)}`],
            ].map(([k, label]) => `<button type="button" class="rlh-count ${w.status === k ? "is-on" : ""}" data-status="${k}" aria-pressed="${w.status === k}">${label}</button>`).join("");
            if (d.setupNeeded) {
                body.innerHTML = `<div class="rlh-empty">No radiology studies are set up yet.${state.canManage ? ` <button type="button" class="rlh-btn is-primary" data-act="catalog">Set up studies</button>` : " Ask the admin to set them up."}</div>`;
                return;
            }
            if (!d.rows.length) {
                body.innerHTML = `<div class="rlh-empty">No radiology studies booked in this period${w.status !== "all" ? " with this status" : ""}.</div>`;
                return;
            }
            body.innerHTML = `<div class="rlh-table-wrap"><table class="rlh-table">
                <thead><tr><th>Booked</th><th>Patient</th><th>Study</th><th>Referred by</th><th>Status</th><th>Radiologist</th><th></th></tr></thead>
                <tbody>${d.rows.map((r, i) => `<tr class="is-click" data-row="${i}" tabindex="0">
                    <td>${esc(fmtDate(r.createdAt))}<small>${esc(r.bookingId)}</small></td>
                    <td><b>${esc(titleCase(r.patientName))}</b><small>${esc([r.age, r.gender].filter(Boolean).join(" / "))}</small></td>
                    <td>${esc(r.studyName)} <span class="rlh-pill is-mod">${esc(MODALITIES[r.modality] || r.modality)}</span>${r.via ? `<small>in ${esc(r.via)}</small>` : ""}</td>
                    <td>${esc(r.doctorName || "-")}</td>
                    <td><span class="rlh-pill is-${esc(r.status)}">${esc(STATUS_LABEL[r.status] || r.status)}${r.version > 1 ? ` v${r.version}` : ""}</span>${r.formFPending ? ` <span class="rlh-pill is-bad" title="PC&amp;PNDT Form F not complete">Form F</span>` : ""}</td>
                    <td>${esc(r.radiologist || "")}${r.finalizedAt ? `<small>${esc(fmtDate(r.finalizedAt))}</small>` : ""}</td>
                    <td class="num"><button type="button" class="rlh-btn is-sm ${r.status === "pending" ? "is-primary" : ""}" data-open="${i}">${r.status === "pending" ? "Report" : r.status === "final" || r.status === "amended" ? "View" : "Continue"}</button></td>
                </tr>`).join("")}</tbody></table></div>
                ${d.truncated ? `<p class="rlh-note">Only the latest 1,500 bookings of this period are listed. Narrow the dates or search.</p>` : ""}`;
            body._rows = d.rows;
        } catch (error) {
            if (seq !== state.wlSeq || state.destroyed) return;
            body.innerHTML = `<div class="rlh-empty">${esc(error.message)}</div>`;
        }
    }

    /* ============================================================ studies */

    async function ensureTemplates(force = false) {
        if (!state.templates || force) state.templates = (await api("/templates?all=1")).data;
        return state.templates;
    }

    async function renderStudies() {
        const [studies] = await Promise.all([api("/studies").then((o) => o.data), ensureTemplates()]);
        state.studies = studies;
        drawStudies();
    }

    function drawStudies() {
        const f = state.studyFilter;
        const needle = f.q.trim().toLowerCase();
        const rows = (state.studies || []).filter((s) => (!f.modality || s.modality === f.modality) && matchesWords(`${s.name} ${s.shortName} ${s.bodyPart} ${(s.aliases || []).join(" ")}`, needle));
        $("panel").innerHTML = `
            <div class="rlh-bar">
                <label class="rlh-field"><span>Modality</span><select data-sf="modality"><option value="">All</option>${Object.entries(MODALITIES).map(([k, v]) => `<option value="${k}" ${f.modality === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>
                <label class="rlh-field rlh-grow"><span>Search</span><input type="search" data-sf="q" value="${esc(f.q)}" placeholder="Study name or other name"></label>
                <button type="button" class="rlh-btn" data-act="catalog"><i class="fa-solid fa-wand-magic-sparkles"></i> Starter studies</button>
                <button type="button" class="rlh-btn" data-act="link-study"><i class="fa-solid fa-link"></i> Link existing test</button>
                <button type="button" class="rlh-btn is-primary" data-act="add-study"><i class="fa-solid fa-plus"></i> New study</button>
            </div>
            ${rows.length ? `<div class="rlh-table-wrap"><table class="rlh-table">
                <thead><tr><th>Study</th><th>Modality</th><th>Template</th><th>Views</th><th class="num">Price</th><th class="num">MRP</th><th>Bookable</th><th></th></tr></thead>
                <tbody>${rows.map((s) => `<tr class="${s.isActive ? "" : "is-off"}">
                    <td><b>${esc(s.name)}</b>${s.shortName ? `<small>${esc(s.shortName)}</small>` : ""}${s.pcpndt ? ` <span class="rlh-pill is-bad" title="PC&amp;PNDT applies">PC&amp;PNDT</span>` : ""}</td>
                    <td>${esc(MODALITIES[s.modality] || s.modality)}</td>
                    <td>${esc(s.templateName || "(default)")}</td>
                    <td>${esc((s.views || []).join(", "))}</td>
                    <td class="num">${money(s.price)}</td>
                    <td class="num">${money(s.mrp)}</td>
                    <td><label class="rlh-check"><input type="checkbox" data-study-active="${esc(s._id)}" ${s.isActive ? "checked" : ""}> ${s.isActive ? "Yes" : "Off"}</label></td>
                    <td class="num"><button type="button" class="rlh-btn is-sm" data-study-edit="${esc(s._id)}">Edit</button></td>
                </tr>`).join("")}</tbody></table></div>
                <p class="rlh-note">Studies are normal tests: they are booked, billed, edited and priced for franchises like any other test. "Off" hides a study from new bookings; existing bookings keep it.</p>`
            : `<div class="rlh-empty">${state.studies?.length ? "No study matches." : "No radiology studies yet. Add the starter studies or create your own."}</div>`}`;
    }

    // "xray" matches "X-Ray", "usg kub" matches "USG KUB (Kidney...)": every
    // typed word must appear, spaces and dashes ignored.
    function squash(text) {
        return String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    }

    function matchesWords(haystack, query) {
        const words = String(query || "").toLowerCase().split(/\s+/).map(squash).filter(Boolean);
        if (!words.length) return true;
        const hay = squash(haystack);
        return words.every((w) => hay.includes(w));
    }

    function templateOptions(modality, selected) {
        const list = (state.templates || []).filter((t) => t.modality === modality);
        return `<option value="">Default for ${esc(MODALITIES[modality] || modality)}</option>${list.map((t) => `<option value="${esc(t._id)}" ${String(selected || "") === String(t._id) ? "selected" : ""}>${esc(t.name)}${t.isActive ? "" : " (off)"}</option>`).join("")}`;
    }

    function studyDialog(study = null) {
        const s = study || { name: "", shortName: "", aliases: [], modality: "XRAY", templateId: "", views: [], bodyPart: "", pcpndt: false, price: "", mrp: "", isActive: true };
        const dlg = openModal(`<h2>${study ? "Edit study" : "New study"}</h2>
            <form data-form="study" class="rlh-grid" novalidate>
                <label class="rlh-field" style="grid-column:1/-1"><span>Name</span><input type="text" name="name" value="${esc(s.name)}" maxlength="120" required autofocus></label>
                <label class="rlh-field"><span>Short name</span><input type="text" name="shortName" value="${esc(s.shortName)}" maxlength="40"></label>
                <label class="rlh-field"><span>Modality</span><select name="modality">${Object.entries(MODALITIES).map(([k, v]) => `<option value="${k}" ${s.modality === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>
                <label class="rlh-field"><span>Report template</span><select name="templateId">${templateOptions(s.modality, s.templateId)}</select></label>
                <label class="rlh-field"><span>Body part</span><input type="text" name="bodyPart" value="${esc(s.bodyPart)}" maxlength="60"></label>
                <label class="rlh-field" style="grid-column:1/-1"><span>Views (comma separated)</span><input type="text" name="views" value="${esc((s.views || []).join(", "))}" placeholder="e.g. AP, Lateral"></label>
                <label class="rlh-field" style="grid-column:1/-1"><span>Other names (comma separated)</span><input type="text" name="aliases" value="${esc((s.aliases || []).join(", "))}" maxlength="1200" placeholder="e.g. Chest X-Ray, CXR, Chest PA"><small>Booking search finds the study by any of these names.</small></label>
                <label class="rlh-field"><span>Price (₹)</span><input type="number" name="price" min="0" step="0.01" value="${esc(s.price)}" required></label>
                <label class="rlh-field"><span>MRP (₹)</span><input type="number" name="mrp" min="0" step="0.01" value="${esc(s.mrp)}"><small>Leave empty to use the price.</small></label>
                <label class="rlh-check"><input type="checkbox" name="pcpndt" ${s.pcpndt ? "checked" : ""}> PC&amp;PNDT applies (pregnancy / pelvic USG)</label>
                ${study ? `<label class="rlh-check"><input type="checkbox" name="isActive" ${s.isActive ? "checked" : ""}> Bookable</label>` : ""}
            </form>
            <div class="rlh-dialog-foot"><button type="button" class="rlh-btn" data-modal="close">Cancel</button><button type="button" class="rlh-btn is-primary" data-modal="save">Save</button></div>`);
        const form = dlg.querySelector("form");
        form.modality.addEventListener("change", () => { form.templateId.innerHTML = templateOptions(form.modality.value, ""); });
        dlg.querySelector('[data-modal="save"]').addEventListener("click", async (e) => {
            const name = form.name.value.trim();
            const price = form.price.value.trim();
            if (!name) return toast("Enter the study name.", true);
            if (price === "" || Number(price) < 0) return toast("Enter a valid price.", true);
            const body = {
                name,
                shortName: form.shortName.value.trim(),
                modality: form.modality.value,
                templateId: form.templateId.value || "",
                bodyPart: form.bodyPart.value.trim(),
                views: form.views.value.split(",").map((v) => v.trim()).filter(Boolean),
                aliases: form.aliases.value.split(",").map((v) => v.trim()).filter(Boolean),
                price: Number(price),
                pcpndt: form.pcpndt.checked,
            };
            if (form.mrp.value.trim() !== "") body.mrp = Number(form.mrp.value);
            if (study) body.isActive = form.isActive.checked;
            e.target.disabled = true;
            try {
                if (study) await api(`/studies/${study._id}`, { method: "PATCH", body });
                else await api("/studies", { method: "POST", body });
                closeModal();
                toast("Study saved.");
                refreshOverview();
                renderStudies();
            } catch (error) {
                e.target.disabled = false;
                toast(error.message, true);
            }
        });
    }

    async function linkDialog() {
        await ensureTemplates();
        const dlg = openModal(`<h2>Link an existing test</h2>
            <p class="rlh-note" style="margin:0 0 10px">Use this for an X-Ray, ultrasound, CT, MRI or other imaging test already in your Test Database: it keeps its name, price and bookings and gets a report template.</p>
            <div class="rlh-grid">
                <label class="rlh-field" style="grid-column:1/-1"><span>Find test</span><input type="search" data-link-q placeholder="Type at least 2 letters" autofocus></label>
                <label class="rlh-field" style="grid-column:1/-1"><span>Test</span><select data-link-test size="6"></select></label>
                <label class="rlh-field"><span>Modality</span><select data-link-mod>${Object.entries(MODALITIES).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></label>
                <label class="rlh-field"><span>Template</span><select data-link-tpl>${templateOptions("XRAY", "")}</select></label>
                <label class="rlh-field" style="grid-column:1/-1"><span>Views (comma separated)</span><input type="text" data-link-views></label>
                <label class="rlh-check"><input type="checkbox" data-link-pcpndt> PC&amp;PNDT applies</label>
            </div>
            <div class="rlh-dialog-foot"><button type="button" class="rlh-btn" data-modal="close">Cancel</button><button type="button" class="rlh-btn is-primary" data-modal="save">Link</button></div>`);
        const q = dlg.querySelector("[data-link-q]");
        const sel = dlg.querySelector("[data-link-test]");
        const mod = dlg.querySelector("[data-link-mod]");
        const tpl = dlg.querySelector("[data-link-tpl]");
        let timer = null;
        const search = async () => {
            const out = await api(`/studies/linkable?q=${encodeURIComponent(q.value.trim())}`).catch((err) => { toast(err.message, true); return { data: [] }; });
            sel.innerHTML = out.data.map((t) => `<option value="${esc(t._id)}">${esc(t.name)} · ${money(t.price)}${t.sampleType ? ` · ${esc(t.sampleType)}` : ""}</option>`).join("") || `<option disabled>No matching test</option>`;
        };
        q.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(search, 300); });
        mod.addEventListener("change", () => { tpl.innerHTML = templateOptions(mod.value, ""); });
        search();
        dlg.querySelector('[data-modal="save"]').addEventListener("click", async () => {
            if (!sel.value) return toast("Choose a test.", true);
            try {
                await api("/studies/link", { method: "POST", body: { testId: sel.value, modality: mod.value, templateId: tpl.value || "", views: dlg.querySelector("[data-link-views]").value.split(",").map((v) => v.trim()).filter(Boolean), pcpndt: dlg.querySelector("[data-link-pcpndt]").checked } });
                closeModal();
                toast("Test linked as a radiology study.");
                refreshOverview();
                if (state.tab === "studies") renderStudies();
            } catch (error) {
                toast(error.message, true);
            }
        });
    }

    async function catalogDialog() {
        const dlg = openModal(`<h2>Starter studies</h2><div class="rlh-empty">Loading…</div>`, { wide: true });
        let cat;
        try {
            cat = (await api("/catalog")).data;
        } catch (error) {
            dlg.innerHTML = `<h2>Starter studies</h2><div class="rlh-empty">${esc(error.message)}</div><div class="rlh-dialog-foot"><button type="button" class="rlh-btn" data-modal="close">Close</button></div>`;
            return;
        }
        const groups = {};
        for (const s of cat.studies) (groups[s.modality] = groups[s.modality] || []).push(s);
        dlg.innerHTML = `<h2>Starter studies <small style="font-weight:500;color:var(--rlh-muted)">${cat.studies.length} studies, ${cat.templates.length} templates, ${cat.phrases.total} phrases</small></h2>
            <p class="rlh-note" style="margin:0 0 10px">Tick the studies your centre does and set your prices. Each becomes a bookable test in its own category (${esc(Object.keys(groups).map((m) => MODALITIES[m] || m).join(", "))}) with its report template, and booking search finds it by its name or any other name shown in grey. Nothing that already exists is changed. Prices shown are only suggestions.</p>
            <div class="rlh-bar" style="margin:0 0 8px">
                <label class="rlh-field rlh-grow"><span>Find a study</span><input type="search" data-cat-q placeholder="e.g. xray knee, usg, ct brain, mri spine, mammo" autocomplete="off"></label>
                <label class="rlh-check" style="align-self:end"><input type="checkbox" data-cat-new> Only not added</label>
            </div>
            <div class="rlh-cat"><table class="rlh-table">
                <thead><tr><th style="width:34px"></th><th>Study</th><th>Template</th><th>Views</th><th class="num">Price (₹)</th></tr></thead>
                ${Object.entries(groups).map(([m, list]) => `<tbody data-cat-group="${m}">
                    <tr><td colspan="5" style="background:var(--rlh-subtle)"><label class="rlh-check"><input type="checkbox" data-cat-all="${m}"> <b>${esc(MODALITIES[m] || m)}</b> (${list.length}${list.some((s) => s.installed) ? `, ${list.filter((s) => s.installed).length} added` : ""})</label></td></tr>
                    ${list.map((s) => `<tr class="${s.installed || s.nameTaken ? "is-off" : ""}" data-cat-row="${esc(s.key)}" data-cat-text="${esc([s.name, s.shortName, s.bodyPart, MODALITIES[m] || m, ...(s.aliases || [])].join(" "))}" data-cat-done="${s.installed || s.nameTaken ? "1" : ""}">
                        <td><input type="checkbox" data-cat="${esc(s.key)}" data-mod="${m}" ${s.installed || s.nameTaken ? "disabled" : ""} aria-label="${esc(s.name)}"></td>
                        <td><b>${esc(s.name)}</b>${s.installed ? "<small>Already added</small>" : s.nameTaken ? "<small>A test with this name exists: use Link existing test</small>" : ""}${s.pcpndt ? ` <span class="rlh-pill is-bad">PC&amp;PNDT</span>` : ""}${(s.aliases || []).length ? `<small style="color:var(--rlh-muted)">Also: ${esc(s.aliases.join(", "))}</small>` : ""}</td>
                        <td>${esc(s.template)}</td>
                        <td>${esc((s.views || []).join(", "))}</td>
                        <td class="num"><input type="number" min="0" step="1" data-cat-price="${esc(s.key)}" value="${esc(s.price)}" ${s.installed || s.nameTaken ? "disabled" : ""}></td>
                    </tr>`).join("")}
                </tbody>`).join("")}
            </table></div>
            <div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:10px">
                <label class="rlh-check"><input type="checkbox" data-cat-phrases checked> Add the phrase library (${cat.phrases.total - cat.phrases.installed} new)</label>
                <label class="rlh-check"><input type="checkbox" data-cat-alltpl> Also add every template (even for studies not ticked)</label>
            </div>
            <div class="rlh-dialog-foot"><span data-cat-count style="margin-right:auto;align-self:center;color:var(--rlh-muted)"></span><button type="button" class="rlh-btn" data-modal="close">Cancel</button><button type="button" class="rlh-btn is-primary" data-modal="save">Add selected</button></div>`;
        const count = () => {
            const n = dlg.querySelectorAll("[data-cat]:checked").length;
            dlg.querySelector("[data-cat-count]").textContent = `${n} selected`;
        };
        const catQuery = dlg.querySelector("[data-cat-q]");
        const onlyNew = dlg.querySelector("[data-cat-new]");
        const applyCatFilter = () => {
            const q = catQuery.value.trim();
            const newOnly = onlyNew.checked;
            dlg.querySelectorAll("[data-cat-group]").forEach((group) => {
                let shown = 0;
                group.querySelectorAll("[data-cat-row]").forEach((row) => {
                    const visible = matchesWords(row.dataset.catText, q) && !(newOnly && row.dataset.catDone);
                    row.hidden = !visible;
                    if (visible) shown += 1;
                });
                group.hidden = shown === 0;
            });
        };
        catQuery.addEventListener("input", applyCatFilter);
        dlg.addEventListener("change", (e) => {
            if (e.target === onlyNew) {
                applyCatFilter();
                return;
            }
            const all = e.target.dataset.catAll;
            // ticks only the studies the search shows
            if (all) dlg.querySelectorAll(`[data-cat][data-mod="${all}"]:not(:disabled)`).forEach((cb) => { if (!cb.closest("tr").hidden) cb.checked = e.target.checked; });
            count();
        });
        count();
        catQuery.focus();
        dlg.querySelector('[data-modal="save"]').addEventListener("click", async (e) => {
            const studies = [...dlg.querySelectorAll("[data-cat]:checked")].map((cb) => ({ key: cb.dataset.cat, price: Number(dlg.querySelector(`[data-cat-price="${CSS.escape(cb.dataset.cat)}"]`).value) }));
            const phrases = dlg.querySelector("[data-cat-phrases]").checked;
            const allTemplates = dlg.querySelector("[data-cat-alltpl]").checked;
            if (!studies.length && !phrases && !allTemplates) return toast("Tick at least one study.", true);
            if (studies.some((s) => !Number.isFinite(s.price) || s.price < 0)) return toast("Check the prices.", true);
            e.target.disabled = true;
            e.target.textContent = "Adding…";
            try {
                const out = await api("/catalog/install", { method: "POST", body: { studies, phrases, allTemplates } });
                const s = out.data;
                closeModal();
                toast(`Added ${s.studies} studies, ${s.templates} templates, ${s.phrases} phrases.${s.skipped.length ? ` ${s.skipped.length} skipped.` : ""}`);
                if (s.skipped.length) console.info("[radiology] skipped:", s.skipped.map((x) => x.reason));
                state.templates = null;
                await refreshOverview();
                if (state.tab === "studies" || state.tab === "worklist") renderPanel();
            } catch (error) {
                e.target.disabled = false;
                e.target.textContent = "Add selected";
                toast(error.message, true);
            }
        });
    }

    /* ============================================================ templates */

    async function renderTemplates() {
        const [, studies] = await Promise.all([ensureTemplates(true), api("/studies").then((o) => o.data).catch(() => state.studies || [])]);
        state.studies = studies;
        const f = state.templateFilter;
        $("panel").innerHTML = `
            <div class="rlh-bar">
                <label class="rlh-field"><span>Modality</span><select data-tf="modality"><option value="">All</option>${Object.entries(MODALITIES).map(([k, v]) => `<option value="${k}" ${f.modality === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>
                <label class="rlh-field rlh-grow"><span>Search</span><input type="search" data-tf="q" value="${esc(f.q)}" placeholder="Template or study name, e.g. usg abdomen" autocomplete="off"></label>
                <button type="button" class="rlh-btn is-primary" data-act="new-template"><i class="fa-solid fa-plus"></i> New template</button>
            </div>
            <p class="rlh-note" style="margin:0 0 10px">A template gives a study its sections, normal text and measurements. New reports use the edited template. A draft already started keeps its text until "Load new template" is pressed in it; signed reports never change.</p>
            <div data-tpl-list></div>`;
        drawTemplateList();
    }

    /** Only the list, so the search box keeps its focus while typing. */
    function drawTemplateList() {
        const host = $("panel").querySelector("[data-tpl-list]");
        if (!host) return;
        const f = state.templateFilter;
        const filtered = Boolean(f.q.trim());
        const studiesOf = new Map();
        for (const s of state.studies || []) {
            const id = String(s.templateId || "");
            if (id) studiesOf.set(id, [...(studiesOf.get(id) || []), s]);
        }
        const groups = {};
        for (const t of state.templates || []) {
            if (f.modality && t.modality !== f.modality) continue;
            const used = studiesOf.get(String(t._id)) || [];
            const hay = [t.name, t.code, t.description, MODALITIES[t.modality], ...used.flatMap((s) => [s.name, s.shortName, ...(s.aliases || [])])].join(" ");
            if (matchesWords(hay, f.q)) (groups[t.modality] = groups[t.modality] || []).push({ t, used: used.map((s) => s.name).filter((n) => n !== t.name) });
        }
        host.innerHTML = Object.keys(groups).length ? Object.entries(groups).map(([m, list]) => `
                <div class="rlh-group-title">${esc(MODALITIES[m] || m)} (${list.length})</div>
                <div class="rlh-list">${list.map(({ t, used }, i) => `<div class="rlh-item ${t.isActive ? "" : "is-off"}">
                    <div class="rlh-item-main"><b>${esc(t.name)}</b><small>${t.sectionCount} sections${t.pcpndt ? " · PC&amp;PNDT" : ""}${t.formFRequired ? " · Form F" : ""}${t.laterality ? " · side" : ""}${t.catalogKey ? " · starter" : ""}${t.isActive ? "" : " · switched off"}${used.length ? ` · used for ${esc(used.slice(0, 3).join(", "))}${used.length > 3 ? ` +${used.length - 3}` : ""}` : ""}</small></div>
                    <div class="rlh-item-acts">
                        ${filtered ? "" : `<button type="button" class="rlh-btn is-sm is-ghost" data-tpl-move="-1" data-tpl="${esc(t._id)}" data-mod="${m}" ${i === 0 ? "disabled" : ""} title="Move up" aria-label="Move up">&uarr;</button>
                        <button type="button" class="rlh-btn is-sm is-ghost" data-tpl-move="1" data-tpl="${esc(t._id)}" data-mod="${m}" ${i === list.length - 1 ? "disabled" : ""} title="Move down" aria-label="Move down">&darr;</button>`}
                        <button type="button" class="rlh-btn is-sm" data-tpl-edit="${esc(t._id)}">Edit</button>
                        <button type="button" class="rlh-btn is-sm" data-tpl-clone="${esc(t._id)}">Clone</button>
                        <button type="button" class="rlh-btn is-sm is-danger" data-tpl-delete="${esc(t._id)}" title="Delete"><i class="fa-regular fa-trash-can"></i></button>
                    </div></div>`).join("")}</div>`).join("")
            : `<div class="rlh-empty">${state.templates?.length ? "No template matches." : "No templates yet. Add the starter studies (they bring templates) or create one."}</div>`;
    }

    async function openTemplateEditor(templateId = null, { modality = "XRAY" } = {}) {
        try {
            const [Editor] = await Promise.all([loadScript("/js/radiologyTemplateEditor.js?v=1", "LabFlowRadiologyTemplateEditor"), loadRichText()]);
            const template = templateId ? (await api(`/templates/${templateId}`)).data : null;
            const dlg = openModal(`<div data-te-host></div>`, { wide: true });
            const editor = Editor.open(dlg.querySelector("[data-te-host]"), {
                template,
                modality,
                modalities: MODALITIES,
                richText: window.LabFlowRichText,
                save: async (payload) => {
                    const out = templateId
                        ? await api(`/templates/${templateId}`, { method: "PUT", body: payload })
                        : await api("/templates", { method: "POST", body: payload });
                    return out.data;
                },
                onDone: (saved) => {
                    closeModal();
                    if (saved) {
                        toast("Template saved.");
                        refreshOverview();
                        if (state.tab === "templates") renderTemplates();
                    }
                },
                toast,
            });
            modalEl._onClose = () => editor?.destroy?.();
        } catch (error) {
            closeModal();
            toast(error.message, true);
        }
    }

    async function moveTemplate(id, modality, dir) {
        const list = (state.templates || []).filter((t) => t.modality === modality);
        const i = list.findIndex((t) => String(t._id) === id);
        const j = i + dir;
        if (i < 0 || j < 0 || j >= list.length) return;
        [list[i], list[j]] = [list[j], list[i]];
        try {
            await api("/templates/reorder", { method: "POST", body: { ids: list.map((t) => t._id) } });
            renderTemplates();
        } catch (error) {
            toast(error.message, true);
        }
    }

    /* ============================================================ phrases */

    async function renderPhrases() {
        state.phrases = (await api("/phrases?all=1")).data;
        drawPhrases();
    }

    function drawPhrases() {
        const needle = state.phraseFilter.trim().toLowerCase();
        const RT = window.LabFlowRichText;
        const plain = (html) => (RT ? RT.textOf(html) : String(html || "").replace(/<[^>]*>/g, " "));
        const rows = (state.phrases || []).filter((p) => !needle || `${p.title} ${p.shortcut} ${p.tag} ${plain(p.html)}`.toLowerCase().includes(needle));
        $("panel").innerHTML = `
            <div class="rlh-bar">
                <label class="rlh-field rlh-grow"><span>Search</span><input type="search" data-pf value="${esc(state.phraseFilter)}" placeholder="Title, shortcut, tag or text"></label>
                <button type="button" class="rlh-btn is-primary" data-act="new-phrase"><i class="fa-solid fa-plus"></i> New phrase</button>
            </div>
            <p class="rlh-note" style="margin:0 0 10px">In a report, type <b>;shortcut</b> then Space to insert a phrase, or use the Phrases button of a section (Alt+P). The tag puts a phrase first in matching sections (e.g. "impression", "liver").</p>
            ${rows.length ? `<div class="rlh-table-wrap"><table class="rlh-table">
                <thead><tr><th>Shortcut</th><th>Title</th><th>For</th><th>Tag</th><th>Text</th><th></th></tr></thead>
                <tbody>${rows.map((p) => `<tr class="${p.isActive === false ? "is-off" : ""}">
                    <td>${p.shortcut ? `<code>;${esc(p.shortcut)}</code>` : "-"}</td>
                    <td><b>${esc(p.title)}</b></td>
                    <td>${esc(p.modality === "ANY" ? "All" : MODALITIES[p.modality] || p.modality)}</td>
                    <td>${esc(p.tag || "")}</td>
                    <td style="max-width:420px"><span style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${esc(plain(p.html))}</span></td>
                    <td class="num" style="white-space:nowrap"><button type="button" class="rlh-btn is-sm" data-phrase-edit="${esc(p._id)}">Edit</button> <button type="button" class="rlh-btn is-sm is-danger" data-phrase-delete="${esc(p._id)}" aria-label="Delete"><i class="fa-regular fa-trash-can"></i></button></td>
                </tr>`).join("")}</tbody></table></div>` : `<div class="rlh-empty">${state.phrases.length ? "No phrase matches." : "No phrases yet."}</div>`}`;
        if (!RT) loadRichText().then(() => { if (state.tab === "phrases" && !state.destroyed) drawPhrases(); }).catch(() => {});
    }

    async function phraseDialog(phrase = null) {
        const RT = await loadRichText().catch((e) => { toast(e.message, true); return null; });
        if (!RT) return;
        const p = phrase || { title: "", shortcut: "", modality: "ANY", tag: "", html: "", isActive: true };
        const dlg = openModal(`<h2>${phrase ? "Edit phrase" : "New phrase"}</h2>
            <div class="rlh-grid">
                <label class="rlh-field"><span>Title</span><input type="text" data-p="title" value="${esc(p.title)}" maxlength="80" autofocus></label>
                <label class="rlh-field"><span>Shortcut (without ;)</span><input type="text" data-p="shortcut" value="${esc(p.shortcut)}" maxlength="15" placeholder="e.g. fl1"></label>
                <label class="rlh-field"><span>Used for</span><select data-p="modality"><option value="ANY">All</option>${Object.entries(MODALITIES).map(([k, v]) => `<option value="${k}" ${p.modality === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>
                <label class="rlh-field"><span>Tag (section)</span><input type="text" data-p="tag" value="${esc(p.tag)}" maxlength="40" placeholder="e.g. liver, impression"></label>
            </div>
            <div class="rlh-field" style="margin-top:10px"><span>Text</span><div data-p-editor></div></div>
            <label class="rlh-check" style="margin-top:8px"><input type="checkbox" data-p="isActive" ${p.isActive !== false ? "checked" : ""}> Active</label>
            <div class="rlh-dialog-foot"><button type="button" class="rlh-btn" data-modal="close">Cancel</button><button type="button" class="rlh-btn is-primary" data-modal="save">Save</button></div>`);
        const editor = RT.create(dlg.querySelector("[data-p-editor]"), { html: p.html, ariaLabel: "Phrase text", placeholder: "Text to insert…" });
        modalEl._onClose = () => editor.destroy();
        dlg.querySelector('[data-modal="save"]').addEventListener("click", async () => {
            const val = (k) => dlg.querySelector(`[data-p="${k}"]`);
            const body = {
                title: val("title").value.trim(),
                shortcut: val("shortcut").value.trim().replace(/^;+/, "").toLowerCase(),
                modality: val("modality").value,
                tag: val("tag").value.trim(),
                html: encodeURIComponent(editor.getHtml()),
                isActive: val("isActive").checked,
            };
            if (!body.title) return toast("Enter a title.", true);
            if (editor.isEmpty()) return toast("Enter the phrase text.", true);
            if (body.shortcut && !/^[a-z0-9-]{1,15}$/.test(body.shortcut)) return toast("Shortcut: letters, digits or '-' only.", true);
            try {
                if (phrase) await api(`/phrases/${phrase._id}`, { method: "PUT", body });
                else await api("/phrases", { method: "POST", body });
                closeModal();
                toast("Phrase saved.");
                renderPhrases();
            } catch (error) {
                toast(error.message, true);
            }
        });
    }

    /* ============================================================ radiologists */

    async function renderRadiologists() {
        state.radiologists = (await api("/radiologists?all=1")).data;
        const list = state.radiologists;
        $("panel").innerHTML = `
            <div class="rlh-bar"><div class="rlh-grow"><p class="rlh-note" style="margin:0">The radiologist chosen in a report prints in its signature block. Link a radiologist to their login so they can sign their own reports (without the "Manage tests" permission).</p></div>
                <button type="button" class="rlh-btn is-primary" data-act="add-radiologist"><i class="fa-solid fa-plus"></i> Add radiologist</button></div>
            ${list.length ? `<div class="rlh-list">${list.map((d) => `<div class="rlh-item ${d.isActive === false ? "is-off" : ""}">
                ${d.signatureUrl ? `<img class="rlh-sig" src="${esc(d.signatureUrl)}" alt="Signature of ${esc(d.name)}">` : `<div class="rlh-sig" style="display:flex;align-items:center;justify-content:center;width:110px;color:var(--rlh-muted);font-size:11px">No signature</div>`}
                <div class="rlh-item-main"><b>${esc(d.name)}${d.isDefault ? ` <span class="rlh-pill is-mod">Default</span>` : ""}${d.isActive === false ? ` <span class="rlh-pill">Inactive</span>` : ""}</b>
                    <small>${esc([d.qualification, d.designation, d.regNo ? `Reg. No. ${d.regNo}` : ""].filter(Boolean).join(" · "))}${d.userId ? " · login linked" : ""}</small></div>
                <div class="rlh-item-acts">
                    <label class="rlh-btn is-sm" style="cursor:pointer"><i class="fa-solid fa-upload"></i> Signature<input type="file" accept="image/png,image/jpeg,image/webp" hidden data-sig="${esc(d._id)}"></label>
                    <button type="button" class="rlh-btn is-sm" data-rad-edit="${esc(d._id)}">Edit</button>
                </div></div>`).join("")}</div>` : `<div class="rlh-empty">No radiologist yet.</div>`}`;
    }

    async function radiologistDialog(doc = null) {
        const d = doc || { name: "", qualification: "", designation: "Consultant Radiologist", regNo: "", userId: "", isDefault: !(state.radiologists || []).length, isActive: true };
        const logins = await api("/radiologists/logins").then((o) => o.data).catch(() => []);
        const dlg = openModal(`<h2>${doc ? "Edit radiologist" : "Add radiologist"}</h2>
            <div class="rlh-grid">
                <label class="rlh-field" style="grid-column:1/-1"><span>Name (as printed)</span><input type="text" data-r="name" value="${esc(d.name)}" maxlength="120" placeholder="Dr. …" autofocus></label>
                <label class="rlh-field"><span>Qualification</span><input type="text" data-r="qualification" value="${esc(d.qualification)}" maxlength="160" placeholder="MBBS, MD (Radiodiagnosis)"></label>
                <label class="rlh-field"><span>Designation</span><input type="text" data-r="designation" value="${esc(d.designation)}" maxlength="80"></label>
                <label class="rlh-field"><span>Registration No.</span><input type="text" data-r="regNo" value="${esc(d.regNo)}" maxlength="60" placeholder="State Medical Council reg. no."></label>
                <label class="rlh-field"><span>Login (may sign)</span><select data-r="userId"><option value="">- none -</option>${logins.map((u) => `<option value="${esc(u._id)}" ${String(d.userId || "") === String(u._id) ? "selected" : ""}>${esc(titleCase(u.name) || u.username)}${u.role === "admin" ? " (admin)" : ""}</option>`).join("")}</select></label>
                <label class="rlh-check"><input type="checkbox" data-r="isDefault" ${d.isDefault ? "checked" : ""}> Default for new reports</label>
                <label class="rlh-check"><input type="checkbox" data-r="isActive" ${d.isActive !== false ? "checked" : ""}> Active</label>
            </div>
            <p class="rlh-note">Upload the signature image (PNG with a white or clear background works best) from the list after saving.</p>
            <div class="rlh-dialog-foot"><button type="button" class="rlh-btn" data-modal="close">Cancel</button><button type="button" class="rlh-btn is-primary" data-modal="save">Save</button></div>`);
        dlg.querySelector('[data-modal="save"]').addEventListener("click", async () => {
            const v = (k) => dlg.querySelector(`[data-r="${k}"]`);
            const body = { name: v("name").value.trim(), qualification: v("qualification").value.trim(), designation: v("designation").value.trim(), regNo: v("regNo").value.trim(), userId: v("userId").value, isDefault: v("isDefault").checked, isActive: v("isActive").checked };
            if (!body.name) return toast("Enter the doctor's name.", true);
            try {
                if (doc) await api(`/radiologists/${doc._id}`, { method: "PUT", body });
                else await api("/radiologists", { method: "POST", body });
                closeModal();
                toast("Radiologist saved.");
                await refreshOverview();
                if (state.tab === "radiologists") renderRadiologists();
            } catch (error) {
                toast(error.message, true);
            }
        });
    }

    async function uploadSignature(id, file) {
        if (!file) return;
        if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return toast("Signature must be a PNG, JPG or WEBP image.", true);
        if (file.size > 1024 * 1024) return toast("Signature image must be under 1 MB.", true);
        const form = new FormData();
        form.append("signature", file);
        try {
            await api(`/radiologists/${id}/signature`, { method: "POST", form });
            toast("Signature saved.");
            renderRadiologists();
        } catch (error) {
            toast(error.message, true);
        }
    }

    /* ============================================================ Form F */

    async function renderFormF() {
        const month = state.formfMonth;
        $("panel").innerHTML = `
            <div class="rlh-bar">
                <label class="rlh-field"><span>Month</span><input type="month" data-ff-month value="${esc(month)}" max="${esc(todayIso().slice(0, 7))}"></label>
                <div class="rlh-grow"></div>
                <button type="button" class="rlh-btn" data-act="ff-csv"><i class="fa-solid fa-file-csv"></i> CSV</button>
                <button type="button" class="rlh-btn is-primary" data-act="ff-pdf"><i class="fa-solid fa-print"></i> Register PDF</button>
            </div>
            <div data-ff-body><div class="rlh-empty">Loading…</div></div>`;
        const out = await api(`/form-f/register?month=${encodeURIComponent(month)}`);
        if (state.tab !== "formf" || state.destroyed) return;
        const { rows, dueBy } = out.data;
        const incomplete = rows.filter((r) => !r.formFComplete).length;
        root.querySelector("[data-ff-body]").innerHTML = `
            <div class="rlh-banner ${incomplete ? "is-warn" : ""}" style="margin-bottom:10px"><i class="fa-solid fa-scale-balanced"></i><div>PC&amp;PNDT Act: send the Form F copies of this month to the Appropriate Authority by <b>${esc(dueBy.split("-").reverse().join("-"))}</b> and keep them for 2 years.${incomplete ? ` <b>${incomplete} form(s) are incomplete.</b>` : ""} Check that the format matches your state's current Form F.</div></div>
            ${rows.length ? `<div class="rlh-table-wrap"><table class="rlh-table">
                <thead><tr><th>Serial</th><th>Date</th><th>Patient</th><th>Relative</th><th>Referred by</th><th>LMP / weeks</th><th>Indications</th><th>Doctor</th><th>Form</th></tr></thead>
                <tbody>${rows.map((r) => `<tr class="is-click" data-ff-open="${esc(r.reportId)}" tabindex="0">
                    <td>${esc(r.serialNo || "-")}</td>
                    <td>${esc((r.procedureDate || "").split("-").reverse().join("-"))}</td>
                    <td><b>${esc(titleCase(r.patientName))}</b><small>${esc(r.patientAge)} · ${esc(r.bookingId)}</small></td>
                    <td>${esc(r.relative)}</td>
                    <td>${esc(r.referredBy)}</td>
                    <td>${esc(r.lmpOrWeeks)}</td>
                    <td>${esc(r.indications)}</td>
                    <td>${esc(r.doctorName)}</td>
                    <td>${r.formFComplete ? `<span class="rlh-pill is-final">Complete</span>` : `<span class="rlh-pill is-bad">Incomplete</span>`}</td>
                </tr>`).join("")}</tbody></table></div>` : `<div class="rlh-empty">No pregnancy scans recorded for this month.</div>`}`;
    }

    /** Adds the new starter templates; edited templates and existing reports stay as they are. */
    async function updateTemplates(button) {
        button.disabled = true;
        try {
            const s = (await api("/catalog/install", { method: "POST", body: { studies: [], phrases: true, allTemplates: true } })).data;
            toast(`Added ${s.templates} templates. ${s.relinked || 0} studies now open their own template.`);
            state.templates = null;
            await refreshOverview();
            if (state.tab === "studies" || state.tab === "templates") renderPanel();
        } catch (error) {
            toast(error.message, true);
        } finally {
            button.disabled = false;
        }
    }

    /* ============================================================ settings */

    async function renderSettings() {
        const [settings, radiologists] = await Promise.all([api("/settings").then((o) => o.data), api("/radiologists").then((o) => o.data)]);
        state.settings = settings;
        const s = settings;
        const check = (k, label) => `<label class="rlh-check"><input type="checkbox" data-set="${k}" ${s[k] ? "checked" : ""}> ${label}</label>`;
        $("panel").innerHTML = `
            <form data-form="settings" novalidate>
            <div class="rlh-grid">
                <label class="rlh-field"><span>Impression heading</span><input type="text" data-set="impressionLabel" value="${esc(s.impressionLabel)}" maxlength="40"></label>
                <label class="rlh-field"><span>Report font size (pt)</span><input type="number" data-set="fontSize" min="9" max="16" value="${esc(s.fontSize)}"></label>
                <label class="rlh-field"><span>Report colour</span><select data-set="reportTheme">${[["blue", "Blue"], ["teal", "Teal"], ["green", "Green"], ["maroon", "Maroon"], ["gray", "Black & white"]].map(([v, l]) => `<option value="${v}" ${(s.reportTheme || "blue") === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
                <label class="rlh-field"><span>Images per page</span><select data-set="imagesPerPage">${[1, 2, 4, 6].map((n) => `<option ${Number(s.imagesPerPage) === n ? "selected" : ""}>${n}</option>`).join("")}</select></label>
                <label class="rlh-field"><span>Default radiologist</span><select data-set="defaultRadiologistId"><option value="">- first marked default -</option>${radiologists.map((d) => `<option value="${esc(d._id)}" ${String(s.defaultRadiologistId || "") === String(d._id) ? "selected" : ""}>${esc(d.name)}</option>`).join("")}</select></label>
            </div>
            <div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:10px">
                ${check("showImagesInPrint", "Print images")}
                ${check("imagesOnNewPage", "Images on a new page")}
                ${check("showMeasurementReference", "Print reference ranges of measurements")}
                ${check("showAmendedNote", "Print the &quot;Amended report&quot; line on reports changed after signing")}
                ${check("prefillNormal", "Open new reports with the normal findings filled in")}
            </div>
            <label class="rlh-field" style="margin-top:12px"><span>Disclaimer (printed at the foot of every report)</span><textarea data-set="disclaimer" maxlength="600" rows="3">${esc(s.disclaimer)}</textarea></label>
            <h3 style="font-size:13px;margin:18px 0 8px">PC&amp;PNDT</h3>
            <div class="rlh-grid">
                <label class="rlh-field"><span>Applies to</span><select data-set="pcpndtScope">
                    <option value="flagged" ${s.pcpndtScope !== "all-usg" ? "selected" : ""}>Studies / templates marked PC&amp;PNDT</option>
                    <option value="all-usg" ${s.pcpndtScope === "all-usg" ? "selected" : ""}>Every ultrasound</option></select></label>
                <label class="rlh-field"><span>Centre registration No.</span><input type="text" data-set="pcpndtRegNo" value="${esc(s.pcpndtRegNo)}" maxlength="60"></label>
                <label class="rlh-field"><span>Centre name (Form F)</span><input type="text" data-set="centreName" value="${esc(s.centreName)}" maxlength="120"></label>
            </div>
            <label class="rlh-field" style="margin-top:10px"><span>Centre address (Form F)</span><textarea data-set="centreAddress" maxlength="300" rows="2">${esc(s.centreAddress)}</textarea></label>
            <label class="rlh-field" style="margin-top:10px"><span>Declaration printed above the signature</span><textarea data-set="pcpndtDeclaration" maxlength="300" rows="2">${esc(s.pcpndtDeclaration)}</textarea><small>Required by the PC&amp;PNDT Act on every pregnancy / PC&amp;PNDT report.</small></label>
            <label class="rlh-field" style="margin-top:10px"><span>Notice printed on the report</span><textarea data-set="pcpndtNotice" maxlength="300" rows="2">${esc(s.pcpndtNotice)}</textarea></label>
            <div class="rlh-dialog-foot" style="position:static"><button type="button" class="rlh-btn is-primary" data-act="save-settings">Save settings</button></div>
            </form>`;
    }

    async function saveSettings(btn) {
        const body = {};
        root.querySelectorAll("[data-set]").forEach((el) => {
            const k = el.dataset.set;
            body[k] = el.type === "checkbox" ? el.checked : el.type === "number" || k === "imagesPerPage" ? Number(el.value) : el.value;
        });
        if (!String(body.pcpndtDeclaration || "").trim()) return toast("The PC&PNDT declaration cannot be empty.", true);
        btn.disabled = true;
        try {
            await api("/settings", { method: "PUT", body });
            toast("Settings saved.");
        } catch (error) {
            toast(error.message, true);
        } finally {
            btn.disabled = false;
        }
    }

    /* ============================================================ events */

    async function refreshOverview() {
        try {
            const out = await api("/overview");
            state.overview = out.data;
            state.canManage = Boolean(out.data.canManage);
        } catch {
            /* keep the old numbers */
        }
        if (!state.destroyed) renderHead();
    }

    root.addEventListener("click", (e) => {
        const t = e.target;
        const tab = t.closest("[data-tab]")?.dataset.tab;
        if (tab) return setTab(tab);
        const act = t.closest("[data-act]")?.dataset.act;
        if (act === "catalog") return void catalogDialog();
        if (act === "update-templates") return void updateTemplates(t.closest("button"));
        if (act === "add-study") return void ensureTemplates().then(() => studyDialog()).catch((err) => toast(err.message, true));
        if (act === "link-study") return void linkDialog().catch((err) => toast(err.message, true));
        if (act === "new-template") return void openTemplateEditor(null);
        if (act === "new-phrase") return void phraseDialog();
        if (act === "add-radiologist") {
            if (state.tab !== "radiologists") setTab("radiologists");
            return void radiologistDialog();
        }
        if (act === "wl-refresh") return void loadWorklist();
        if (act === "save-settings") return void saveSettings(t.closest("button"));
        if (act === "ff-csv" || act === "ff-pdf") {
            window.open(`${API}/form-f/register?month=${encodeURIComponent(state.formfMonth)}&format=${act === "ff-csv" ? "csv" : "pdf"}`, "_blank");
            return;
        }

        const range = t.closest("[data-range]")?.dataset.range;
        if (range !== undefined) {
            state.wl.to = todayIso();
            state.wl.from = shiftDays(state.wl.to, -Number(range));
            renderWorklist();
            return;
        }
        const status = t.closest("[data-status]")?.dataset.status;
        if (status) {
            state.wl.status = status;
            loadWorklist();
            return;
        }
        const row = t.closest("[data-row]");
        if (row) {
            const rows = root.querySelector("[data-wl-body]")?._rows || [];
            const r = rows[Number(row.dataset.row)];
            if (r) openEditor(r);
            return;
        }

        const studyEdit = t.closest("[data-study-edit]")?.dataset.studyEdit;
        if (studyEdit) return studyDialog((state.studies || []).find((s) => String(s._id) === studyEdit));

        const tplEdit = t.closest("[data-tpl-edit]")?.dataset.tplEdit;
        if (tplEdit) return void openTemplateEditor(tplEdit);
        const tplClone = t.closest("[data-tpl-clone]")?.dataset.tplClone;
        if (tplClone) {
            api(`/templates/${tplClone}/clone`, { method: "POST", body: {} })
                .then((out) => { toast(`Copied as "${out.data.name}".`); renderTemplates(); })
                .catch((err) => toast(err.message, true));
            return;
        }
        const tplDelete = t.closest("[data-tpl-delete]")?.dataset.tplDelete;
        if (tplDelete) {
            const tpl = (state.templates || []).find((x) => String(x._id) === tplDelete);
            if (!window.confirm(`Delete the template "${tpl?.name || ""}"? Reports already written with it are not affected.`)) return;
            api(`/templates/${tplDelete}`, { method: "DELETE" })
                .then(() => { toast("Template deleted."); refreshOverview(); renderTemplates(); })
                .catch((err) => toast(err.message, true));
            return;
        }
        const move = t.closest("[data-tpl-move]");
        if (move) return void moveTemplate(move.dataset.tpl, move.dataset.mod, Number(move.dataset.tplMove));

        const phraseEdit = t.closest("[data-phrase-edit]")?.dataset.phraseEdit;
        if (phraseEdit) return void phraseDialog((state.phrases || []).find((p) => String(p._id) === phraseEdit));
        const phraseDelete = t.closest("[data-phrase-delete]")?.dataset.phraseDelete;
        if (phraseDelete) {
            if (!window.confirm("Delete this phrase?")) return;
            api(`/phrases/${phraseDelete}`, { method: "DELETE" }).then(() => { toast("Phrase deleted."); renderPhrases(); }).catch((err) => toast(err.message, true));
            return;
        }

        const radEdit = t.closest("[data-rad-edit]")?.dataset.radEdit;
        if (radEdit) return void radiologistDialog((state.radiologists || []).find((d) => String(d._id) === radEdit));

        const ffOpen = t.closest("[data-ff-open]")?.dataset.ffOpen;
        if (ffOpen) return openEditor({ reportId: ffOpen });

        if (t.closest('[data-modal="close"]')) closeModal();
    });

    root.addEventListener("keydown", (e) => {
        if ((e.key === "Enter" || e.key === " ") && e.target.matches("tr[data-row], tr[data-ff-open]")) {
            e.preventDefault();
            e.target.click();
        }
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
            const tab = e.target.closest?.("[data-tab]");
            if (!tab) return;
            const tabs = [...root.querySelectorAll("[data-tab]")].filter((x) => !x.hidden);
            const next = tabs[(tabs.indexOf(tab) + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
            next.focus();
            setTab(next.dataset.tab);
        }
    });

    root.addEventListener("change", (e) => {
        const t = e.target;
        const wl = t.dataset.wl;
        if (wl === "from" || wl === "to" || wl === "modality") {
            state.wl[wl] = t.value;
            if (wl === "from" && state.wl.to < state.wl.from) state.wl.to = state.wl.from;
            if (wl === "to" && state.wl.from > state.wl.to) state.wl.from = state.wl.to;
            renderWorklist();
            return;
        }
        if (t.dataset.tf === "modality") {
            state.templateFilter.modality = t.value;
            drawTemplateList();
            return;
        }
        if (t.dataset.sf === "modality") {
            state.studyFilter.modality = t.value;
            drawStudies();
            return;
        }
        const active = t.dataset.studyActive;
        if (active) {
            t.disabled = true;
            api(`/studies/${active}`, { method: "PATCH", body: { isActive: t.checked } })
                .then((out) => {
                    const i = state.studies.findIndex((s) => String(s._id) === active);
                    if (i >= 0) state.studies[i] = { ...state.studies[i], ...out.data, templateName: state.studies[i].templateName };
                    drawStudies();
                    toast(t.checked ? "Study can be booked." : "Study hidden from new bookings.");
                })
                .catch((err) => { t.checked = !t.checked; t.disabled = false; toast(err.message, true); });
            return;
        }
        if (t.dataset.sig) {
            uploadSignature(t.dataset.sig, t.files?.[0]);
            t.value = "";
            return;
        }
        if (t.matches("[data-ff-month]") && t.value) {
            state.formfMonth = t.value;
            renderFormF().catch((err) => toast(err.message, true));
        }
    });

    root.addEventListener("input", (e) => {
        const t = e.target;
        if (t.dataset.wl === "q") {
            clearTimeout(state.searchTimer);
            state.searchTimer = setTimeout(() => { state.wl.q = t.value.trim(); loadWorklist(); }, 350);
        }
        if (t.dataset.sf === "q") {
            state.studyFilter.q = t.value;
            clearTimeout(state.searchTimer);
            state.searchTimer = setTimeout(() => {
                drawStudies();
                const input = root.querySelector('[data-sf="q"]');
                input?.focus();
                input?.setSelectionRange(input.value.length, input.value.length);
            }, 250);
        }
        if (t.dataset.tf === "q") {
            state.templateFilter.q = t.value;
            drawTemplateList();
        }
        if (t.matches("[data-pf]")) {
            state.phraseFilter = t.value;
            clearTimeout(state.searchTimer);
            state.searchTimer = setTimeout(() => {
                drawPhrases();
                const input = root.querySelector("[data-pf]");
                input?.focus();
                input?.setSelectionRange(input.value.length, input.value.length);
            }, 250);
        }
    });

    function onDocKey(e) {
        if (!root.isConnected) { teardown(); return; }
        if (e.key !== "Escape" || modalEl.hidden) return;
        // the template editor holds unsaved work: ask first
        if (modalEl.querySelector("[data-te-host]") && !window.confirm("Close the template without saving?")) return;
        closeModal();
    }
    document.addEventListener("keydown", onDocKey);

    function teardown() {
        if (state.destroyed) return;
        state.destroyed = true;
        clearTimeout(state.searchTimer);
        clearTimeout(state.toastTimer);
        document.removeEventListener("keydown", onDocKey);
        const modal = modalEl;
        if (modal && typeof modal._onClose === "function") modal._onClose();
        modalEl.remove();
        toastEl.remove();
    }
    window.cleanupCurrentPage = teardown;

    const ready = (async () => {
        await refreshOverview();
        if (!state.overview) {
            $("panel").innerHTML = `<div class="rlh-empty">Radiology could not be opened. You may not have access to it.</div>`;
            root.setAttribute("aria-busy", "false");
            return;
        }
        setTab(state.tab);
        root.setAttribute("aria-busy", "false");
    })();
    window.subpageReady = Promise.race([ready, new Promise((resolve) => setTimeout(resolve, 6000))]);
})();

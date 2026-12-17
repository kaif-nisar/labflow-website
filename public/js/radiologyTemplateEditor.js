/* ==========================================================================
   LabFlow radiology template editor (loaded only when a template is edited)

     LabFlowRadiologyTemplateEditor.open(host, {
         template,        // existing template (GET /templates/:id) or null for a new one
         modality,        // default modality of a new template
         modalities,      // { XRAY: "X-Ray", ... }
         richText,        // window.LabFlowRichText
         save(payload),   // async, POST/PUT; returns the saved template
         onDone(saved),   // closes the dialog (saved = null when cancelled)
         toast(msg, bad),
     }) -> { destroy }

   Renders inside the hub's .rlh dialog and uses its .rlh-* styles.
   ========================================================================== */
(function (global) {
    "use strict";
    if (global.LabFlowRadiologyTemplateEditor) return;

    const ROLES = [
        ["history", "Clinical history / indication"],
        ["technique", "Technique"],
        ["comparison", "Comparison"],
        ["findings", "Findings"],
        ["impression", "Impression"],
        ["advice", "Advice / recommendation"],
        ["custom", "Other"],
    ];
    const KINDS = [
        ["text", "Text"],
        ["measurements", "Text + measurements"],
        ["obstetric", "Obstetric (dates, biometry, liquor ...)"],
        ["scoring", "Scoring (TI-RADS / BI-RADS / O-RADS)"],
    ];
    const SCORING = [["tirads", "ACR TI-RADS (thyroid nodules)"], ["birads", "BI-RADS (breast)"], ["orads", "O-RADS US (adnexa)"]];
    const OB_GROUPS = [
        ["dating", "Dates (LMP, EDD)"],
        ["early", "Early pregnancy (sac, yolk sac, CRL)"],
        ["nt", "NT scan"],
        ["biometry", "Biometry (BPD, HC, AC, FL, EFW)"],
        ["fetal", "Presentation, movements"],
        ["liquor", "Liquor (AFI)"],
        ["placenta", "Placenta & cord"],
        ["cervix", "Cervix"],
        ["doppler", "Doppler (UA, MCA, uterine)"],
    ];
    const CALC = [["", "-"], ["ellipsoid", "Volume L×W×H×coef"], ["sum", "Sum"], ["ratio", "Ratio A / B"]];

    const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const keyOf = (label) => String(label || "").trim().replace(/[^A-Za-z0-9]+(.)?/g, (_, ch) => (ch ? ch.toUpperCase() : "")).replace(/^[A-Z]/, (c) => c.toLowerCase()).slice(0, 40);
    let uidSeq = 0;
    const uid = () => `s${Date.now().toString(36)}${(uidSeq += 1)}`;

    function open(host, opts) {
        const { template, modalities, richText: RT, save, onDone, toast } = opts;
        const model = template
            ? JSON.parse(JSON.stringify(template))
            : {
                name: "",
                code: "",
                modality: opts.modality || "XRAY",
                description: "",
                viewOptions: [],
                laterality: false,
                pcpndt: false,
                formFRequired: false,
                isActive: true,
                sections: [
                    { key: "history", title: "Clinical history", role: "history", kind: "text", hideIfEmpty: true },
                    { key: "findings", title: "Findings", role: "findings", kind: "text" },
                    { key: "impression", title: "Impression", role: "impression", kind: "text", required: true, hideIfEmpty: false },
                ],
            };
        model.sections = (model.sections || []).map((s) => ({ printTitle: true, hideIfEmpty: true, required: false, normalText: "", defaultText: "", measurements: [], scoring: "", gender: "", obGroups: [], ...s, _uid: uid() }));
        const open = new Set(model.sections.length <= 3 ? model.sections.map((s) => s._uid) : []);
        const editors = new Map(); // `${uid}:normal|default` -> editor
        let destroyed = false;
        let saving = false;

        function readEditors() {
            for (const [k, ed] of editors) {
                const [u, which] = k.split(":");
                const s = model.sections.find((x) => x._uid === u);
                if (s) s[which === "normal" ? "normalText" : "defaultText"] = ed.getHtml();
            }
        }
        function dropEditors() {
            readEditors();
            for (const ed of editors.values()) {
                try { ed.destroy(); } catch { /* gone */ }
            }
            editors.clear();
        }

        function render() {
            dropEditors();
            const m = model;
            host.innerHTML = `<div class="rlh-te">
                <h2 style="margin:0">${template ? `Edit template: ${esc(template.name)}` : "New template"}</h2>
                <div class="rlh-grid">
                    <label class="rlh-field" style="grid-column:span 2"><span>Name</span><input type="text" data-t="name" value="${esc(m.name)}" maxlength="120" autofocus></label>
                    <label class="rlh-field"><span>Modality</span><select data-t="modality">${Object.entries(modalities).map(([k, v]) => `<option value="${k}" ${m.modality === k ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></label>
                    <label class="rlh-field"><span>Code (optional)</span><input type="text" data-t="code" value="${esc(m.code)}" maxlength="30"></label>
                    <label class="rlh-field" style="grid-column:1/-1"><span>Views offered (comma separated)</span><input type="text" data-t="viewOptions" value="${esc((m.viewOptions || []).join(", "))}" placeholder="e.g. PA, AP, Lateral"></label>
                    <label class="rlh-field" style="grid-column:1/-1"><span>Description</span><input type="text" data-t="description" value="${esc(m.description)}" maxlength="300"></label>
                </div>
                <div style="display:flex;gap:16px;flex-wrap:wrap">
                    <label class="rlh-check"><input type="checkbox" data-t="laterality" ${m.laterality ? "checked" : ""}> Ask for side (right / left / bilateral)</label>
                    <label class="rlh-check"><input type="checkbox" data-t="pcpndt" ${m.pcpndt ? "checked" : ""}> PC&amp;PNDT applies</label>
                    <label class="rlh-check"><input type="checkbox" data-t="formFRequired" ${m.formFRequired ? "checked" : ""}> Pregnancy scan: Form F required</label>
                    <label class="rlh-check"><input type="checkbox" data-t="isActive" ${m.isActive !== false ? "checked" : ""}> Active</label>
                </div>
                <div class="rlh-group-title" style="margin-bottom:0">Sections (printed in this order)</div>
                <div class="rlh-list" data-te-sections>${m.sections.map((s, i) => sectionHtml(s, i)).join("")}</div>
                <div style="display:flex;gap:6px;flex-wrap:wrap">
                    <button type="button" class="rlh-btn is-sm" data-add="text"><i class="fa-solid fa-plus"></i> Text section</button>
                    <button type="button" class="rlh-btn is-sm" data-add="measurements"><i class="fa-solid fa-ruler"></i> Measurements</button>
                    <button type="button" class="rlh-btn is-sm" data-add="obstetric" ${m.sections.some((s) => s.kind === "obstetric") ? "disabled" : ""}><i class="fa-solid fa-person-pregnant"></i> Obstetric</button>
                    <button type="button" class="rlh-btn is-sm" data-add="scoring"><i class="fa-solid fa-list-ol"></i> Scoring</button>
                </div>
                <p class="rlh-note" style="margin:0">"Normal text" goes in only when the radiologist presses Normal (Alt+N). "Pre-filled text" is already there when a report opens. One section must have the role Impression. Never add a field or phrase about the sex of the fetus.</p>
                <div class="rlh-dialog-foot"><button type="button" class="rlh-btn" data-te="cancel">Cancel</button><button type="button" class="rlh-btn is-primary" data-te="save">${template ? "Save template" : "Create template"}</button></div>
            </div>`;
            for (const s of m.sections) if (open.has(s._uid)) mountEditors(s);
        }

        function sectionHtml(s, i) {
            const isOpen = open.has(s._uid);
            const n = model.sections.length;
            const roleLabel = (ROLES.find(([v]) => v === s.role) || [])[1] || s.role;
            return `<div class="rlh-te-sec" data-sec="${s._uid}">
                <header data-toggle tabindex="0" role="button" aria-expanded="${isOpen}">
                    <i class="fa-solid fa-chevron-${isOpen ? "down" : "right"}" style="width:12px"></i>
                    <b>${esc(s.title || "(untitled)")}</b>
                    <small>${esc(roleLabel)} · ${esc((KINDS.find(([v]) => v === s.kind) || [])[1] || s.kind)}${(s.measurements || []).length ? ` · ${s.measurements.length} measurements` : ""}${s.gender ? ` · ${s.gender === "F" ? "female only" : "male only"}` : ""}</small>
                    <button type="button" class="rlh-btn is-sm is-ghost" data-move="-1" ${i === 0 ? "disabled" : ""} aria-label="Move up">&uarr;</button>
                    <button type="button" class="rlh-btn is-sm is-ghost" data-move="1" ${i === n - 1 ? "disabled" : ""} aria-label="Move down">&darr;</button>
                    <button type="button" class="rlh-btn is-sm is-ghost is-danger" data-remove aria-label="Remove section"><i class="fa-regular fa-trash-can"></i></button>
                </header>
                ${isOpen ? `<div class="rlh-te-body">
                    <div class="rlh-grid">
                        <label class="rlh-field" style="grid-column:span 2"><span>Title</span><input type="text" data-s="title" value="${esc(s.title)}" maxlength="120"></label>
                        <label class="rlh-field"><span>Role</span><select data-s="role">${ROLES.map(([v, l]) => `<option value="${v}" ${s.role === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>
                        <label class="rlh-field"><span>Type</span><select data-s="kind">${KINDS.map(([v, l]) => `<option value="${v}" ${s.kind === v ? "selected" : ""} ${v === "obstetric" && s.kind !== "obstetric" && model.sections.some((x) => x.kind === "obstetric") ? "disabled" : ""}>${esc(l)}</option>`).join("")}</select></label>
                        <label class="rlh-field"><span>Show for</span><select data-s="gender"><option value="">Every patient</option><option value="F" ${s.gender === "F" ? "selected" : ""}>Female patients</option><option value="M" ${s.gender === "M" ? "selected" : ""}>Male patients</option></select></label>
                        ${s.kind === "scoring" ? `<label class="rlh-field"><span>Scoring system</span><select data-s="scoring"><option value="">- choose -</option>${SCORING.map(([v, l]) => `<option value="${v}" ${s.scoring === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></label>` : ""}
                    </div>
                    <div style="display:flex;gap:16px;flex-wrap:wrap">
                        <label class="rlh-check"><input type="checkbox" data-s="printTitle" ${s.printTitle !== false ? "checked" : ""}> Print the title</label>
                        <label class="rlh-check"><input type="checkbox" data-s="hideIfEmpty" ${s.hideIfEmpty !== false ? "checked" : ""}> Leave out of print when empty</label>
                        <label class="rlh-check"><input type="checkbox" data-s="required" ${s.required ? "checked" : ""}> Required before signing</label>
                    </div>
                    ${s.kind === "obstetric" ? `<div class="rlh-field"><span>Obstetric blocks</span><div style="display:flex;gap:6px 16px;flex-wrap:wrap">${OB_GROUPS.map(([v, l]) => `<label class="rlh-check" style="font-weight:500"><input type="checkbox" data-ob="${v}" ${(s.obGroups || []).includes(v) ? "checked" : ""}> ${esc(l)}</label>`).join("")}</div><small>None ticked = dates, biometry, fetal, liquor and placenta.</small></div>` : ""}
                    <div class="rlh-field"><span>Normal text (Normal button / Alt+N)</span><div data-ed="normal"></div></div>
                    <details ${s.defaultText ? "open" : ""}><summary style="cursor:pointer;font-weight:700;font-size:12px">Pre-filled text (optional)</summary><div data-ed="default" style="margin-top:6px"></div></details>
                    ${s.kind === "measurements" || (s.measurements || []).length ? measurementsHtml(s) : ""}
                </div>` : ""}
            </div>`;
        }

        function measurementsHtml(s) {
            const rows = s.measurements || [];
            return `<div class="rlh-field"><span>Measurements</span>
                <div style="overflow-x:auto"><table class="rlh-te-meas"><thead><tr>
                    <th>Label</th><th>Key</th><th>Group</th><th>Unit</th><th>Min</th><th>Max</th><th>Reference text</th><th>Dec.</th><th>Calculated</th><th>Inputs (keys)</th><th>Coef</th><th></th>
                </tr></thead><tbody>${rows.map((d, i) => `<tr data-m="${i}">
                    <td><input type="text" data-mf="label" value="${esc(d.label)}" maxlength="80" style="min-width:140px"></td>
                    <td><input type="text" data-mf="key" value="${esc(d.key)}" maxlength="40" style="width:110px" title="Used by calculated fields"></td>
                    <td><input type="text" data-mf="group" value="${esc(d.group)}" maxlength="60" style="width:100px"></td>
                    <td><input type="text" data-mf="unit" value="${esc(d.unit)}" maxlength="16" style="width:56px"></td>
                    <td><input type="number" step="any" data-mf="min" value="${esc(d.min ?? "")}" style="width:70px"></td>
                    <td><input type="number" step="any" data-mf="max" value="${esc(d.max ?? "")}" style="width:70px"></td>
                    <td><input type="text" data-mf="normalText" value="${esc(d.normalText)}" maxlength="80" style="width:130px"></td>
                    <td><input type="number" min="0" max="3" data-mf="decimals" value="${esc(d.decimals ?? 1)}" style="width:48px"></td>
                    <td><select data-mf="calcType">${CALC.map(([v, l]) => `<option value="${v}" ${(d.calc?.type || "") === v ? "selected" : ""}>${esc(l)}</option>`).join("")}</select></td>
                    <td><input type="text" data-mf="calcInputs" value="${esc((d.calc?.inputs || []).join(", "))}" style="width:150px" ${d.calc?.type ? "" : "disabled"}></td>
                    <td><input type="number" step="0.01" data-mf="calcCoef" value="${esc(d.calc?.coef ?? (d.calc?.type === "ellipsoid" ? 0.52 : ""))}" style="width:60px" ${d.calc?.type === "ellipsoid" ? "" : "disabled"}></td>
                    <td><button type="button" class="rlh-btn is-sm is-ghost is-danger" data-m-remove="${i}" aria-label="Remove measurement"><i class="fa-solid fa-xmark"></i></button></td>
                </tr>`).join("")}</tbody></table></div>
                <div><button type="button" class="rlh-btn is-sm" data-m-add><i class="fa-solid fa-plus"></i> Add measurement</button></div>
                <small>Calculated fields use the keys of other measurements of this template, e.g. volume of the right lobe: inputs <code>rtLength, rtWidth, rtDepth</code>, coef 0.52 (ellipsoid). A calculated field can add up fields of other sections (e.g. total thyroid volume).</small></div>`;
        }

        function mountEditors(s) {
            const card = host.querySelector(`[data-sec="${s._uid}"]`);
            if (!card) return;
            for (const which of ["normal", "default"]) {
                const slot = card.querySelector(`[data-ed="${which}"]`);
                if (!slot) continue;
                editors.set(`${s._uid}:${which}`, RT.create(slot, {
                    html: which === "normal" ? s.normalText : s.defaultText,
                    ariaLabel: `${which === "normal" ? "Normal" : "Pre-filled"} text of ${s.title}`,
                    placeholder: which === "normal" ? "e.g. The liver is normal in size and echotexture…" : "Text present when the report opens",
                }));
            }
        }

        const sectionOf = (el) => model.sections.find((s) => s._uid === el.closest("[data-sec]")?.dataset.sec);

        function onClick(e) {
            const t = e.target;
            if (t.closest('[data-te="cancel"]')) {
                if (window.confirm("Close without saving?")) onDone(null);
                return;
            }
            if (t.closest('[data-te="save"]')) return void doSave(t.closest("button"));
            const add = t.closest("[data-add]")?.dataset.add;
            if (add) {
                readEditors();
                const s = {
                    _uid: uid(),
                    key: "",
                    title: { text: "New section", measurements: "Measurements", obstetric: "Obstetric findings", scoring: "Scoring" }[add],
                    role: "findings",
                    kind: add,
                    printTitle: true,
                    hideIfEmpty: true,
                    required: false,
                    normalText: "",
                    defaultText: "",
                    measurements: add === "measurements" ? [{ label: "", key: "", unit: "cm", decimals: 1 }] : [],
                    scoring: add === "scoring" ? "tirads" : "",
                    gender: "",
                    obGroups: add === "obstetric" ? ["dating", "biometry", "fetal", "liquor", "placenta"] : [],
                };
                const imp = model.sections.findIndex((x) => x.role === "impression");
                model.sections.splice(imp >= 0 ? imp : model.sections.length, 0, s);
                open.add(s._uid);
                render();
                host.querySelector(`[data-sec="${s._uid}"] [data-s="title"]`)?.select();
                return;
            }
            const sec = t.closest("[data-sec]");
            if (!sec) return;
            const s = sectionOf(sec);
            if (t.closest("[data-move]")) {
                e.stopPropagation();
                const i = model.sections.indexOf(s);
                const j = i + Number(t.closest("[data-move]").dataset.move);
                if (j < 0 || j >= model.sections.length) return;
                readEditors();
                [model.sections[i], model.sections[j]] = [model.sections[j], model.sections[i]];
                render();
                host.querySelector(`[data-sec="${s._uid}"] [data-move="${j < i ? -1 : 1}"]`)?.focus();
                return;
            }
            if (t.closest("[data-remove]")) {
                e.stopPropagation();
                if (!window.confirm(`Remove the section "${s.title}"?`)) return;
                readEditors();
                model.sections.splice(model.sections.indexOf(s), 1);
                open.delete(s._uid);
                render();
                return;
            }
            if (t.closest("[data-m-add]")) {
                readEditors();
                s.measurements = [...(s.measurements || []), { label: "", key: "", unit: (s.measurements || []).slice(-1)[0]?.unit || "cm", decimals: 1, group: (s.measurements || []).slice(-1)[0]?.group || "" }];
                render();
                const rows = host.querySelectorAll(`[data-sec="${s._uid}"] tr[data-m]`);
                rows[rows.length - 1]?.querySelector('[data-mf="label"]')?.focus();
                return;
            }
            const mr = t.closest("[data-m-remove]");
            if (mr) {
                readEditors();
                s.measurements.splice(Number(mr.dataset.mRemove), 1);
                render();
                return;
            }
            if (t.closest("[data-toggle]") && !t.closest("button")) {
                readEditors();
                if (open.has(s._uid)) open.delete(s._uid); else open.add(s._uid);
                render();
            }
        }

        function onKey(e) {
            if ((e.key === "Enter" || e.key === " ") && e.target.matches("[data-toggle]")) {
                e.preventDefault();
                e.target.click();
            }
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
                e.preventDefault();
                doSave(host.querySelector('[data-te="save"]'));
            }
        }

        function onInput(e) {
            const t = e.target;
            const top = t.dataset.t;
            if (top) {
                if (t.type === "checkbox") model[top] = t.checked;
                else if (top === "viewOptions") model.viewOptions = t.value.split(",").map((v) => v.trim()).filter(Boolean);
                else model[top] = t.value;
                if (top === "formFRequired" && t.checked && !model.pcpndt) {
                    model.pcpndt = true;
                    const pc = host.querySelector('[data-t="pcpndt"]');
                    if (pc) pc.checked = true;
                }
                return;
            }
            const sec = t.closest("[data-sec]");
            if (!sec) return;
            const s = sectionOf(sec);
            const f = t.dataset.s;
            if (f) {
                s[f] = t.type === "checkbox" ? t.checked : t.value;
                if (f === "title") {
                    const b = sec.querySelector("header b");
                    if (b) b.textContent = t.value || "(untitled)";
                }
                if (e.type === "change" && (f === "kind" || f === "role" || f === "gender")) {
                    if (f === "kind" && t.value === "scoring" && !s.scoring) s.scoring = "tirads";
                    if (f === "kind" && t.value === "obstetric" && !(s.obGroups || []).length) s.obGroups = ["dating", "biometry", "fetal", "liquor", "placenta"];
                    if (f === "role" && t.value === "impression") s.required = true;
                    readEditors();
                    render();
                }
                return;
            }
            if (t.dataset.ob) {
                const set = new Set(s.obGroups || []);
                if (t.checked) set.add(t.dataset.ob); else set.delete(t.dataset.ob);
                s.obGroups = OB_GROUPS.map(([v]) => v).filter((v) => set.has(v));
                return;
            }
            const mf = t.dataset.mf;
            if (mf) {
                const d = s.measurements[Number(t.closest("tr[data-m]").dataset.m)];
                if (mf === "label") {
                    const autoKey = !d.key || d.key === keyOf(d.label);
                    d.label = t.value;
                    if (autoKey) {
                        d.key = keyOf(t.value);
                        const k = t.closest("tr").querySelector('[data-mf="key"]');
                        if (k) k.value = d.key;
                    }
                } else if (mf === "calcType") {
                    d.calc = t.value ? { type: t.value, inputs: d.calc?.inputs || [], coef: t.value === "ellipsoid" ? d.calc?.coef ?? 0.52 : undefined } : undefined;
                    if (e.type === "change") { readEditors(); render(); }
                } else if (mf === "calcInputs") {
                    d.calc = { ...(d.calc || {}), inputs: t.value.split(",").map((v) => v.trim()).filter(Boolean) };
                } else if (mf === "calcCoef") {
                    d.calc = { ...(d.calc || {}), coef: t.value === "" ? undefined : Number(t.value) };
                } else if (mf === "min" || mf === "max" || mf === "decimals") {
                    d[mf] = t.value === "" ? null : Number(t.value);
                } else {
                    d[mf] = t.value;
                }
            }
        }

        function validate() {
            const problems = [];
            if (!model.name.trim()) problems.push("Enter the template name.");
            if (!model.sections.length) problems.push("Add at least one section.");
            if (!model.sections.some((s) => s.role === "impression")) problems.push("One section needs the role Impression.");
            if (model.sections.filter((s) => s.kind === "obstetric").length > 1) problems.push("Only one obstetric section is allowed.");
            for (const s of model.sections) {
                if (!String(s.title || "").trim()) problems.push("Every section needs a title.");
                if (s.kind === "scoring" && !s.scoring) problems.push(`Choose the scoring system of "${s.title}".`);
            }
            const keys = new Set(model.sections.flatMap((s) => (s.measurements || []).filter((d) => d.label).map((d) => d.key || keyOf(d.label))));
            for (const s of model.sections) {
                for (const d of s.measurements || []) {
                    if (!d.calc?.type) continue;
                    const missing = (d.calc.inputs || []).filter((k) => !keys.has(k));
                    if (!(d.calc.inputs || []).length) problems.push(`"${d.label}": list the keys it is calculated from.`);
                    else if (missing.length) problems.push(`"${d.label}": unknown key(s) ${missing.join(", ")}.`);
                    if (d.calc.type === "ellipsoid" && d.calc.inputs.length !== 3) problems.push(`"${d.label}": a volume needs 3 inputs (length, width, height).`);
                    if (d.calc.type === "ratio" && d.calc.inputs.length !== 2) problems.push(`"${d.label}": a ratio needs 2 inputs.`);
                }
            }
            return [...new Set(problems)];
        }

        async function doSave(btn) {
            if (saving) return;
            readEditors();
            const problems = validate();
            if (problems.length) {
                toast(problems.join(" "), true);
                return;
            }
            const payload = {
                name: model.name.trim(),
                code: model.code || "",
                modality: model.modality,
                description: model.description || "",
                viewOptions: model.viewOptions || [],
                laterality: Boolean(model.laterality),
                pcpndt: Boolean(model.pcpndt),
                formFRequired: Boolean(model.formFRequired),
                isActive: model.isActive !== false,
                sections: model.sections.map((s) => ({
                    key: s.key || "",
                    title: s.title.trim(),
                    role: s.role,
                    kind: s.kind,
                    normalText: encodeURIComponent(RT.isEmptyHtml(s.normalText) ? "" : s.normalText || ""),
                    defaultText: encodeURIComponent(RT.isEmptyHtml(s.defaultText) ? "" : s.defaultText || ""),
                    printTitle: s.printTitle !== false,
                    hideIfEmpty: s.hideIfEmpty !== false,
                    required: Boolean(s.required),
                    scoring: s.kind === "scoring" ? s.scoring : "",
                    gender: s.gender || "",
                    obGroups: s.kind === "obstetric" ? s.obGroups || [] : [],
                    measurements: (s.measurements || []).filter((d) => String(d.label || "").trim()).map((d) => ({
                        key: d.key || keyOf(d.label),
                        label: d.label.trim(),
                        group: d.group || "",
                        unit: d.unit || "",
                        min: d.min ?? null,
                        max: d.max ?? null,
                        normalText: d.normalText || "",
                        decimals: d.decimals ?? 1,
                        ...(d.calc?.type ? { calc: { type: d.calc.type, inputs: d.calc.inputs || [], coef: d.calc.coef } } : {}),
                    })),
                })),
            };
            saving = true;
            if (btn) btn.disabled = true;
            try {
                const saved = await save(payload);
                onDone(saved);
            } catch (error) {
                toast(error?.message || "The template could not be saved.", true);
            } finally {
                saving = false;
                if (btn && btn.isConnected) btn.disabled = false;
            }
        }

        host.addEventListener("click", onClick);
        host.addEventListener("keydown", onKey);
        host.addEventListener("input", onInput);
        host.addEventListener("change", onInput);
        render();

        return {
            destroy() {
                if (destroyed) return;
                destroyed = true;
                for (const ed of editors.values()) {
                    try { ed.destroy(); } catch { /* gone */ }
                }
                editors.clear();
                host.removeEventListener("click", onClick);
                host.removeEventListener("keydown", onKey);
                host.removeEventListener("input", onInput);
                host.removeEventListener("change", onInput);
            },
        };
    }

    global.LabFlowRadiologyTemplateEditor = { open, __version: 1 };
})(window);

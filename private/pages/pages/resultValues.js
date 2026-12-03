/* ==========================================================================
   Result Values — manage the library of text-type results (Negative,
   Present, Pale Yellow, …) offered in the Enter Result value picker.
   API: /api/v1/user/test-reference-values/*
   ========================================================================== */
(function initializeResultValuesPage() {
    const page = document.getElementById("rvPage");
    if (!page) return;

    const API = `${window.BASE_URL || window.location.origin}/api/v1/user/test-reference-values`;
    const CUSTOM_GROUP_KEY = "";
    const CUSTOM_GROUP_LABEL = "Your values (no group)";
    // Fallback order if the groups endpoint is unavailable.
    const FALLBACK_GROUP_ORDER = [
        "Result", "Grade", "Colour", "Appearance", "Odour", "Reaction", "Microscopy count",
        "Crystals & casts", "Parasites", "Stool", "Culture", "Sensitivity",
        "Blood group", "Blood bank", "Widal titre", "Smear", "Semen", "Body fluid",
    ];
    const GROUP_LABELS = {
        "Crystals & casts": "Crystals, casts & other elements",
        "Smear": "Smear / morphology",
        "Body fluid": "CSF, body fluid & sputum",
        "Microscopy count": "Microscopy count (per HPF / LPF)",
        "Sensitivity": "Antibiotic sensitivity",
    };

    const state = {
        values: [],
        libraryGroups: FALLBACK_GROUP_ORDER.slice(),
        search: "",
        group: null,      // null = all groups, "" = no group
        status: "",       // "", "normal", "abnormal"
        source: "",       // "", "custom"
        selected: new Set(),
        editing: null,    // value being edited, or null when adding
        busy: false,
    };

    const el = {
        search: document.getElementById("rvSearch"),
        groupFilter: document.getElementById("rvGroupFilter"),
        statusFilter: document.getElementById("rvStatusFilter"),
        count: document.getElementById("rvCount"),
        body: document.getElementById("rvTableBody"),
        selectAll: document.getElementById("rvSelectAll"),
        bulkBar: document.getElementById("rvBulkBar"),
        bulkCount: document.getElementById("rvBulkCount"),
        bulkGroup: document.getElementById("rvBulkGroup"),
        addBtn: document.getElementById("rvAddBtn"),
        restoreBtn: document.getElementById("rvRestoreBtn"),
        stats: Array.from(page.querySelectorAll(".rv-stat")),
        statAll: document.getElementById("rvStatAll"),
        statNormal: document.getElementById("rvStatNormal"),
        statAbnormal: document.getElementById("rvStatAbnormal"),
        statCustom: document.getElementById("rvStatCustom"),
        modal: document.getElementById("rvModal"),
        modalTitle: document.getElementById("rvModalTitle"),
        form: document.getElementById("rvForm"),
        formName: document.getElementById("rvFormName"),
        formError: document.getElementById("rvFormError"),
        formGroup: document.getElementById("rvFormGroup"),
        formGroupNew: document.getElementById("rvFormGroupNew"),
        formStatus: document.getElementById("rvFormStatus"),
        saveBtn: document.getElementById("rvSaveBtn"),
        saveAnother: document.getElementById("rvSaveAnother"),
        toasts: document.getElementById("rvToasts"),
    };

    /* ---------------- helpers ---------------- */
    const norm = (value) => String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
    const groupLabel = (group) => (group ? GROUP_LABELS[group] || group : CUSTOM_GROUP_LABEL);
    const isLibraryGroup = (group) => state.libraryGroups.includes(group);

    function toast(message, type = "info", ms = 3000) {
        if (!message || !el.toasts) return;
        const node = document.createElement("div");
        node.className = `rv-toast is-${type}`;
        node.textContent = message;
        el.toasts.appendChild(node);
        window.setTimeout(() => node.remove(), ms);
    }

    async function api(path, { method = "GET", body } = {}) {
        const response = await fetch(`${API}${path}`, {
            method,
            credentials: "include",
            headers: body ? { "Content-Type": "application/json" } : undefined,
            body: body ? JSON.stringify(body) : undefined,
        });
        let payload = {};
        try {
            payload = await response.json();
        } catch {
            payload = {};
        }
        if (!response.ok) {
            throw new Error(payload?.message || payload?.error || `Request failed (${response.status})`);
        }
        return payload?.data ?? payload;
    }

    function orderedGroups() {
        const present = new Set(state.values.map((v) => v.group || CUSTOM_GROUP_KEY));
        const custom = [...present]
            .filter((g) => g !== CUSTOM_GROUP_KEY && !isLibraryGroup(g))
            .sort((a, b) => a.localeCompare(b));
        const ordered = [...state.libraryGroups.filter((g) => present.has(g)), ...custom];
        if (present.has(CUSTOM_GROUP_KEY)) ordered.push(CUSTOM_GROUP_KEY);
        return ordered;
    }

    function groupRank(group) {
        if (!group) return 100000;
        const index = state.libraryGroups.indexOf(group);
        return index >= 0 ? index : 50000;
    }

    function sortValues(values) {
        return [...values].sort((a, b) => (
            groupRank(a.group) - groupRank(b.group) ||
            String(a.group || "").localeCompare(String(b.group || "")) ||
            (Number(a.sortOrder) || 1e9) - (Number(b.sortOrder) || 1e9) ||
            String(a.valueName || "").localeCompare(String(b.valueName || ""))
        ));
    }

    function filteredValues() {
        const q = norm(state.search);
        return state.values.filter((v) => {
            if (state.group !== null && (v.group || "") !== state.group) return false;
            if (state.status === "normal" && v.isAbnormal) return false;
            if (state.status === "abnormal" && !v.isAbnormal) return false;
            if (state.source === "custom" && v.isSystem) return false;
            if (q && !norm(v.valueName).includes(q) && !norm(v.group).includes(q)) return false;
            return true;
        });
    }

    /* ---------------- rendering ---------------- */
    function renderStats() {
        const total = state.values.length;
        const abnormal = state.values.filter((v) => v.isAbnormal).length;
        el.statAll.textContent = total;
        el.statNormal.textContent = total - abnormal;
        el.statAbnormal.textContent = abnormal;
        el.statCustom.textContent = state.values.filter((v) => !v.isSystem).length;

        const activeKey = state.source === "custom" ? "custom" : state.status || "all";
        el.stats.forEach((btn) => btn.classList.toggle("is-active", btn.dataset.stat === activeKey));
    }

    function fillGroupSelect(select, { includeAll = false, includeNew = false, placeholder = "" } = {}) {
        const current = select.value;
        const groups = [...new Set([...state.libraryGroups, ...orderedGroups().filter(Boolean)])];
        const options = [];
        if (placeholder) options.push(`<option value="__placeholder" disabled>${placeholder}</option>`);
        if (includeAll) options.push('<option value="__all">All groups</option>');
        groups.forEach((g) => {
            const count = state.values.filter((v) => (v.group || "") === g).length;
            const suffix = includeAll ? ` (${count})` : "";
            options.push(`<option value="${escapeAttr(g)}">${escapeHtml(groupLabel(g))}${suffix}</option>`);
        });
        const noGroupCount = state.values.filter((v) => !v.group).length;
        options.push(`<option value="__none">${escapeHtml(CUSTOM_GROUP_LABEL)}${includeAll ? ` (${noGroupCount})` : ""}</option>`);
        if (includeNew) options.push('<option value="__new">+ New group…</option>');
        select.innerHTML = options.join("");
        if ([...select.options].some((o) => o.value === current)) select.value = current;
    }

    function escapeHtml(value) {
        return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
            "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;",
        }[ch]));
    }
    const escapeAttr = escapeHtml;

    function renderFilters() {
        fillGroupSelect(el.groupFilter, { includeAll: true });
        el.groupFilter.value = state.group === null ? "__all" : state.group === "" ? "__none" : state.group;
        fillGroupSelect(el.bulkGroup, { placeholder: "Move to group…" });
        el.bulkGroup.value = "__placeholder";
        el.statusFilter.querySelectorAll("button").forEach((btn) => {
            btn.classList.toggle("is-active", btn.dataset.value === state.status);
        });
    }

    function renderTable() {
        const rows = sortValues(filteredValues());
        el.count.textContent = rows.length === state.values.length
            ? `${rows.length} values`
            : `Showing ${rows.length} of ${state.values.length}`;

        if (!rows.length) {
            const filtered = state.values.length > 0;
            el.body.innerHTML = `<tr><td colspan="6" class="rv-empty"><i class="fa-solid ${filtered ? "fa-filter-circle-xmark" : "fa-list"}"></i>${filtered ? "No values match these filters." : "No values yet. Use “Add value” or “Restore built-in values”."}</td></tr>`;
            syncSelectionUi([]);
            return;
        }

        const fragment = document.createDocumentFragment();
        let lastGroup = Symbol("none");
        const groupCounts = rows.reduce((acc, v) => {
            const key = v.group || "";
            acc[key] = (acc[key] || 0) + 1;
            return acc;
        }, {});

        rows.forEach((v) => {
            const group = v.group || "";
            if (group !== lastGroup) {
                lastGroup = group;
                const head = document.createElement("tr");
                head.className = "rv-group-row";
                head.innerHTML = `<td colspan="6">${escapeHtml(groupLabel(group))}<span class="rv-group-count">${groupCounts[group]}</span></td>`;
                fragment.appendChild(head);
            }

            const tr = document.createElement("tr");
            tr.className = `rv-row${v.isAbnormal ? " is-abnormal" : ""}${state.selected.has(v._id) ? " is-selected" : ""}`;
            tr.dataset.id = v._id;
            tr.innerHTML = `
                <td><input type="checkbox" class="rv-row-check" ${state.selected.has(v._id) ? "checked" : ""} aria-label="Select value" /></td>
                <td><span class="rv-value"></span></td>
                <td><span class="rv-chip${isLibraryGroup(group) ? "" : " rv-chip--custom"}"></span></td>
                <td>
                    <button type="button" class="rv-status ${v.isAbnormal ? "is-abnormal" : "is-normal"}" data-action="toggle" title="Click to mark as ${v.isAbnormal ? "Normal" : "Abnormal"}">
                        <i class="fa-solid ${v.isAbnormal ? "fa-triangle-exclamation" : "fa-circle-check"}"></i>${v.isAbnormal ? "Abnormal" : "Normal"}
                    </button>
                </td>
                <td class="rv-cell-source"><span class="rv-source">${v.isSystem ? '<i class="fa-solid fa-book-medical"></i>Built-in' : '<i class="fa-solid fa-user-pen"></i>Your lab'}</span></td>
                <td>
                    <div class="rv-actions">
                        <button type="button" class="rv-icon-btn" data-action="edit" title="Edit"><i class="fa-solid fa-pen"></i></button>
                        <button type="button" class="rv-icon-btn is-danger" data-action="delete" title="Delete"><i class="fa-solid fa-trash"></i></button>
                    </div>
                </td>
            `;
            tr.querySelector(".rv-value").textContent = v.valueName;
            tr.querySelector(".rv-chip").textContent = groupLabel(group);
            fragment.appendChild(tr);
        });

        el.body.replaceChildren(fragment);
        syncSelectionUi(rows);
    }

    function syncSelectionUi(visibleRows = sortValues(filteredValues())) {
        // Forget selections that are no longer in the list.
        const ids = new Set(state.values.map((v) => v._id));
        [...state.selected].forEach((id) => { if (!ids.has(id)) state.selected.delete(id); });

        const visibleIds = visibleRows.map((v) => v._id);
        const selectedVisible = visibleIds.filter((id) => state.selected.has(id)).length;
        el.selectAll.checked = visibleIds.length > 0 && selectedVisible === visibleIds.length;
        el.selectAll.indeterminate = selectedVisible > 0 && selectedVisible < visibleIds.length;

        el.bulkBar.hidden = state.selected.size === 0;
        el.bulkCount.textContent = `${state.selected.size} selected`;
    }

    function renderAll() {
        renderStats();
        renderFilters();
        renderTable();
    }

    /* ---------------- data ---------------- */
    async function loadData() {
        el.body.innerHTML = '<tr><td colspan="6" class="rv-loading"><i class="fa-solid fa-spinner fa-spin"></i> Loading values…</td></tr>';
        try {
            const [groups, values] = await Promise.all([
                api("/groups").catch(() => null),
                api("/list", { method: "POST", body: {} }),
            ]);
            if (Array.isArray(groups) && groups.length) state.libraryGroups = groups;
            state.values = Array.isArray(values) ? values : [];
            renderAll();
        } catch (error) {
            el.body.innerHTML = `<tr><td colspan="6" class="rv-empty"><i class="fa-solid fa-circle-exclamation"></i>${escapeHtml(error.message || "Could not load values.")}</td></tr>`;
        }
    }

    function replaceValue(saved) {
        const index = state.values.findIndex((v) => v._id === saved._id);
        if (index >= 0) state.values[index] = { ...state.values[index], ...saved };
        else state.values.push(saved);
    }

    /* ---------------- add / edit dialog ---------------- */
    function setFormStatus(abnormal) {
        el.formStatus.querySelectorAll("button").forEach((btn) => {
            const active = (btn.dataset.value === "abnormal") === abnormal;
            btn.classList.toggle("is-active", active);
            btn.setAttribute("aria-checked", active ? "true" : "false");
        });
    }

    function getFormStatus() {
        return el.formStatus.querySelector("button.is-active")?.dataset.value === "abnormal";
    }

    function showFormError(message) {
        el.formError.textContent = message || "";
        el.formError.hidden = !message;
    }

    function openModal(value = null) {
        state.editing = value;
        el.modalTitle.textContent = value ? "Edit value" : "Add value";
        el.saveAnother.hidden = Boolean(value);
        fillGroupSelect(el.formGroup, { includeNew: true });
        const group = value ? value.group || "" : (state.group || "");
        el.formGroup.value = group ? group : "__none";
        if (el.formGroup.value !== (group || "__none")) el.formGroup.value = "__none";
        el.formGroupNew.hidden = true;
        el.formGroupNew.value = "";
        el.formName.value = value ? value.valueName : "";
        setFormStatus(value ? Boolean(value.isAbnormal) : state.status === "abnormal");
        showFormError("");
        el.modal.hidden = false;
        window.setTimeout(() => el.formName.focus(), 20);
    }

    function closeModal() {
        el.modal.hidden = true;
        state.editing = null;
    }

    function readFormGroup() {
        if (el.formGroup.value === "__new") return el.formGroupNew.value.replace(/\s+/g, " ").trim();
        if (el.formGroup.value === "__none" || el.formGroup.value === "__placeholder") return "";
        return el.formGroup.value;
    }

    async function submitForm({ addAnother = false } = {}) {
        if (state.busy) return;
        const valueName = el.formName.value.replace(/\s+/g, " ").trim();
        const group = readFormGroup();
        const isAbnormal = getFormStatus();

        if (!valueName) {
            showFormError("Enter a value.");
            el.formName.focus();
            return;
        }
        if (el.formGroup.value === "__new" && !group) {
            showFormError("Enter a name for the new group.");
            el.formGroupNew.focus();
            return;
        }
        const clash = state.values.find((v) => norm(v.valueName) === norm(valueName) && v._id !== state.editing?._id);
        if (clash) {
            showFormError(`"${clash.valueName}" is already in the list (${groupLabel(clash.group)}).`);
            el.formName.focus();
            return;
        }

        state.busy = true;
        el.saveBtn.disabled = true;
        el.saveAnother.disabled = true;
        try {
            const saved = state.editing
                ? await api(`/${state.editing._id}`, { method: "PUT", body: { valueName, isAbnormal, group } })
                : await api("", { method: "POST", body: { valueName, isAbnormal, group } });
            replaceValue(saved);
            toast(state.editing ? "Value updated." : `"${saved.valueName}" added.`, "success");
            renderAll();
            if (addAnother) {
                el.formName.value = "";
                showFormError("");
                el.formName.focus();
            } else {
                closeModal();
            }
        } catch (error) {
            showFormError(error.message || "Could not save the value.");
        } finally {
            state.busy = false;
            el.saveBtn.disabled = false;
            el.saveAnother.disabled = false;
        }
    }

    /* ---------------- row actions ---------------- */
    async function toggleStatus(value, button) {
        const next = !value.isAbnormal;
        button.disabled = true;
        try {
            const saved = await api(`/${value._id}`, { method: "PUT", body: { isAbnormal: next } });
            replaceValue(saved);
            renderStats();
            renderTable();
            toast(`"${value.valueName}" is now ${next ? "Abnormal" : "Normal"}.`, "success", 2200);
        } catch (error) {
            button.disabled = false;
            toast(error.message || "Could not update.", "error", 4000);
        }
    }

    async function deleteValue(value) {
        if (!confirm(`Delete "${value.valueName}"?\nIt will no longer appear in the Enter Result picker.`)) return;
        try {
            await api(`/${value._id}`, { method: "DELETE" });
            state.values = state.values.filter((v) => v._id !== value._id);
            state.selected.delete(value._id);
            renderAll();
            toast(`"${value.valueName}" deleted.`, "success");
        } catch (error) {
            toast(error.message || "Could not delete.", "error", 4000);
        }
    }

    async function runBulk(action, group = "") {
        const ids = [...state.selected];
        if (!ids.length) return;
        if (action === "delete" && !confirm(`Delete ${ids.length} selected value(s)?`)) return;
        try {
            await api("/bulk", { method: "POST", body: { ids, action, group } });
            const idSet = new Set(ids);
            if (action === "delete") {
                state.values = state.values.filter((v) => !idSet.has(v._id));
                state.selected.clear();
            } else {
                state.values = state.values.map((v) => {
                    if (!idSet.has(v._id)) return v;
                    if (action === "group") return { ...v, group };
                    return { ...v, isAbnormal: action === "abnormal" };
                });
            }
            renderAll();
            const verb = { delete: "deleted", normal: "marked Normal", abnormal: "marked Abnormal", group: `moved to ${groupLabel(group)}` }[action];
            toast(`${ids.length} value(s) ${verb}.`, "success");
        } catch (error) {
            toast(error.message || "Bulk update failed.", "error", 4000);
        }
    }

    async function restoreDefaults() {
        if (!confirm("Add back every built-in value that is missing from your list?\nYour own values and your Normal/Abnormal choices are not changed.")) return;
        el.restoreBtn.disabled = true;
        try {
            const result = await api("/restore-defaults", { method: "POST", body: {} });
            const restored = Number(result?.restored) || 0;
            toast(restored ? `${restored} built-in value(s) restored.` : "All built-in values are already in your list.", "success");
            await loadData();
        } catch (error) {
            toast(error.message || "Could not restore values.", "error", 4000);
        } finally {
            el.restoreBtn.disabled = false;
        }
    }

    /* ---------------- events ---------------- */
    let searchTimer = 0;
    el.search.addEventListener("input", () => {
        window.clearTimeout(searchTimer);
        searchTimer = window.setTimeout(() => {
            state.search = el.search.value;
            renderTable();
        }, 120);
    });

    el.groupFilter.addEventListener("change", () => {
        const v = el.groupFilter.value;
        state.group = v === "__all" ? null : v === "__none" ? "" : v;
        renderTable();
    });

    el.statusFilter.addEventListener("click", (event) => {
        const btn = event.target.closest("button[data-value]");
        if (!btn) return;
        state.status = btn.dataset.value;
        renderStats();
        renderFilters();
        renderTable();
    });

    el.stats.forEach((btn) => {
        btn.addEventListener("click", () => {
            const key = btn.dataset.stat;
            state.source = key === "custom" ? "custom" : "";
            state.status = key === "normal" || key === "abnormal" ? key : "";
            renderStats();
            renderFilters();
            renderTable();
        });
    });

    el.selectAll.addEventListener("change", () => {
        const visible = filteredValues().map((v) => v._id);
        visible.forEach((id) => (el.selectAll.checked ? state.selected.add(id) : state.selected.delete(id)));
        renderTable();
    });

    el.body.addEventListener("change", (event) => {
        const check = event.target.closest(".rv-row-check");
        if (!check) return;
        const row = check.closest("tr");
        const id = row?.dataset.id;
        if (!id) return;
        if (check.checked) state.selected.add(id);
        else state.selected.delete(id);
        row.classList.toggle("is-selected", check.checked);
        syncSelectionUi();
    });

    el.body.addEventListener("click", (event) => {
        const btn = event.target.closest("[data-action]");
        if (!btn) return;
        const id = btn.closest("tr")?.dataset.id;
        const value = state.values.find((v) => v._id === id);
        if (!value) return;
        if (btn.dataset.action === "toggle") toggleStatus(value, btn);
        else if (btn.dataset.action === "edit") openModal(value);
        else if (btn.dataset.action === "delete") deleteValue(value);
    });

    el.body.addEventListener("dblclick", (event) => {
        if (event.target.closest("button, input")) return;
        const id = event.target.closest("tr.rv-row")?.dataset.id;
        const value = state.values.find((v) => v._id === id);
        if (value) openModal(value);
    });

    el.bulkBar.addEventListener("click", (event) => {
        const btn = event.target.closest("[data-bulk]");
        if (!btn) return;
        if (btn.dataset.bulk === "clear") {
            state.selected.clear();
            renderTable();
            return;
        }
        runBulk(btn.dataset.bulk);
    });

    el.bulkGroup.addEventListener("change", () => {
        const v = el.bulkGroup.value;
        if (v === "__placeholder") return;
        runBulk("group", v === "__none" ? "" : v);
    });

    el.addBtn.addEventListener("click", () => openModal(null));
    el.restoreBtn.addEventListener("click", restoreDefaults);

    el.formGroup.addEventListener("change", () => {
        const isNew = el.formGroup.value === "__new";
        el.formGroupNew.hidden = !isNew;
        if (isNew) el.formGroupNew.focus();
    });

    el.formStatus.addEventListener("click", (event) => {
        const btn = event.target.closest("button[data-value]");
        if (btn) setFormStatus(btn.dataset.value === "abnormal");
    });

    el.form.addEventListener("submit", (event) => {
        event.preventDefault();
        submitForm();
    });
    el.form.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && event.target.tagName === "INPUT") {
            event.preventDefault();
            submitForm();
        }
    });
    el.saveBtn.addEventListener("click", () => submitForm());
    el.saveAnother.addEventListener("click", () => submitForm({ addAnother: true }));
    el.modal.addEventListener("click", (event) => {
        if (event.target === el.modal || event.target.closest("[data-modal-close]")) closeModal();
    });

    document.addEventListener("keydown", (event) => {
        if (!document.getElementById("rvPage")) return;
        if (event.key === "Escape" && !el.modal.hidden) {
            event.preventDefault();
            closeModal();
        } else if (event.key === "/" && el.modal.hidden && !event.target.closest("input, textarea, select, [contenteditable]")) {
            event.preventDefault();
            el.search.focus();
        }
    });

    window.subpageReady = loadData();
})();

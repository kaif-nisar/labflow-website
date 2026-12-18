/**
 * Super Admin -> Data Cleanup & Storage
 * Talks to /api/v1/data-retention. Every value from the server is escaped
 * before it is put into the page.
 */
(function () {
    "use strict";

    const API = "/api/v1/data-retention";
    // The shell builds the next page in a hidden staging box (inserted before
    // the live content) and may show an inert snapshot copy meanwhile: bind to
    // the staged copy, never to the snapshot.
    const root = document.querySelector("#lf-sa-staging-content .drx-app")
        || Array.from(document.querySelectorAll(".drx-app")).find((el) => !el.closest("[data-lf-snapshot]"));
    if (!root) return;

    const $ = (sel) => root.querySelector(sel);
    const $$ = (sel) => Array.from(root.querySelectorAll(sel));

    const KIND_LABEL = {
        bookings: "Bookings (retention rules)",
        orphans: "Orphan data",
        lisData: "LIS raw data",
        activityLogs: "Activity logs",
        compact: "Compact",
        indexes: "Indexes",
        analyze: "Storage analysis",
        auto: "Auto cleanup",
    };
    const STATUS_PILL = {
        running: ["is-info", "Running"],
        completed: ["is-good", "Completed"],
        failed: ["is-critical", "Failed"],
        cancelled: ["is-warning", "Stopped"],
        interrupted: ["is-warning", "Interrupted"],
    };
    const HOLD_LABEL = {
        age: "Retention period not over yet",
        restoreWindow: "Cancelled - restore window still open",
        locked: "Being restored / deleted by a user right now",
        noDate: "No valid creation date (never deleted automatically)",
        evidenceError: "Documented check failed (kept for safety)",
    };

    const state = {
        overview: null,
        kind: "bookings",
        tenantMode: "all",
        selectedTenants: new Set(),
        scope: new Set(["bookings"]),
        orphanKeys: new Set(),
        previews: {}, // kind -> { runId, signature, run }
        activeRunId: null,
        pollTimer: null,
        indexReport: null,
        compactPick: new Set(),
        histPage: 1,
        histTotal: 0,
        destroyed: false,
        autoDirty: false,
    };

    /* ------------------------------------------------------------ helpers */

    const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
    const num = (value) => (Number(value) || 0).toLocaleString("en-IN");
    function bytes(value) {
        const v = Number(value) || 0;
        if (v >= 1073741824) return `${(v / 1073741824).toFixed(2)} GB`;
        if (v >= 1048576) return `${(v / 1048576).toFixed(1)} MB`;
        if (v >= 1024) return `${(v / 1024).toFixed(1)} KB`;
        return `${v} B`;
    }
    function dateOnly(value) {
        if (!value) return "-";
        const d = new Date(value);
        return Number.isFinite(d.getTime()) ? d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "-";
    }
    function dateTime(value) {
        if (!value) return "-";
        const d = new Date(value);
        return Number.isFinite(d.getTime())
            ? d.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
            : "-";
    }
    function duration(start, end) {
        const s = new Date(start).getTime();
        const e = end ? new Date(end).getTime() : Date.now();
        if (!Number.isFinite(s) || !Number.isFinite(e)) return "-";
        const sec = Math.max(0, Math.round((e - s) / 1000));
        if (sec < 60) return `${sec}s`;
        if (sec < 3600) return `${Math.floor(sec / 60)}m ${sec % 60}s`;
        return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`;
    }
    const sum = (obj) => Object.values(obj || {}).reduce((a, b) => a + (Number(b) || 0), 0);
    const pill = (cls, text) => `<span class="drx-pill ${cls}">${esc(text)}</span>`;
    const statusPill = (status) => {
        const [cls, text] = STATUS_PILL[status] || ["", status || "-"];
        return pill(cls, text);
    };

    async function api(path, { method = "GET", body, silent = false } = {}) {
        const response = await fetch(API + path, {
            method,
            credentials: "same-origin",
            headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
            body: body ? JSON.stringify(body) : undefined,
            __topLoaderSilent: silent,
        });
        let data = null;
        try {
            data = await response.json();
        } catch {
            data = null;
        }
        if (!response.ok || !data || data.success === false) {
            const error = new Error((data && data.message) || `Request failed (${response.status})`);
            error.status = response.status;
            throw error;
        }
        return data.data;
    }

    let toastTimer = null;
    function toast(message, isError = false) {
        const el = $("#drxToast");
        if (!el) return;
        el.textContent = message;
        el.classList.toggle("is-error", Boolean(isError));
        el.classList.add("is-visible");
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.remove("is-visible"), isError ? 7000 : 4500);
    }

    /* --------------------------------------------------------------- modal */

    function openModal({ title, body, buttons = [] }) {
        $("#drxModalTitle").textContent = title;
        $("#drxModalBody").innerHTML = body;
        const foot = $("#drxModalFoot");
        foot.innerHTML = "";
        const close = document.createElement("button");
        close.type = "button";
        close.className = "drx-btn drx-btn-outline";
        close.textContent = buttons.length ? "Cancel" : "Close";
        close.addEventListener("click", closeModal);
        foot.appendChild(close);
        buttons.forEach((b) => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = `drx-btn ${b.className || ""}`;
            btn.innerHTML = b.html || esc(b.label);
            btn.addEventListener("click", async () => {
                btn.disabled = true;
                try {
                    await b.onClick(btn);
                } finally {
                    btn.disabled = false;
                }
            });
            foot.appendChild(btn);
        });
        $("#drxModal").classList.add("is-open");
        $("#drxModal").setAttribute("aria-hidden", "false");
        const firstInput = $("#drxModalBody input");
        if (firstInput) setTimeout(() => firstInput.focus(), 30);
    }

    function closeModal() {
        $("#drxModal").classList.remove("is-open");
        $("#drxModal").setAttribute("aria-hidden", "true");
        $("#drxModalBody").innerHTML = "";
    }

    /** Password (+ typed word) confirmation; resolves with { password, confirmText } or null. */
    function confirmDanger({ title, intro, word, buttonLabel, danger = true }) {
        return new Promise((resolve) => {
            let settled = false;
            const finish = (value) => {
                if (settled) return;
                settled = true;
                resolve(value);
            };
            openModal({
                title,
                body: `${intro}
                    <div class="drx-form-grid" style="margin-top:14px">
                        <label><span>Your Super Admin password</span><input class="drx-input" type="password" id="drxConfirmPassword" autocomplete="current-password"></label>
                        ${word ? `<label><span>Type <code>${esc(word)}</code> to confirm</span><input class="drx-input" type="text" id="drxConfirmWord" autocomplete="off" spellcheck="false"></label>` : ""}
                    </div>`,
                buttons: [{
                    className: danger ? "drx-btn-danger" : "",
                    label: buttonLabel,
                    onClick: async () => {
                        const password = $("#drxConfirmPassword")?.value || "";
                        const confirmText = word ? ($("#drxConfirmWord")?.value || "").trim() : "";
                        if (!password) return toast("Enter your password.", true);
                        if (word && confirmText !== word) return toast(`Type ${word} exactly.`, true);
                        closeModal();
                        finish({ password, confirmText });
                    },
                }],
            });
            const observer = new MutationObserver(() => {
                if (!$("#drxModal").classList.contains("is-open")) {
                    observer.disconnect();
                    finish(null);
                }
            });
            observer.observe($("#drxModal"), { attributes: true, attributeFilter: ["class"] });
        });
    }

    /* ------------------------------------------------------------- tooltip */

    function showTip(html, x, y) {
        const tip = $("#drxTooltip");
        tip.innerHTML = html;
        tip.style.display = "block";
        const rect = tip.getBoundingClientRect();
        const left = Math.min(window.innerWidth - rect.width - 12, x + 14);
        const top = Math.min(window.innerHeight - rect.height - 12, y + 14);
        tip.style.left = `${Math.max(8, left)}px`;
        tip.style.top = `${Math.max(8, top)}px`;
    }
    const hideTip = () => {
        const tip = $("#drxTooltip");
        if (tip) tip.style.display = "none";
    };

    function bindTips(container) {
        container.querySelectorAll("[data-tip]").forEach((el) => {
            const html = el.getAttribute("data-tip");
            el.addEventListener("pointermove", (e) => showTip(html, e.clientX, e.clientY));
            el.addEventListener("pointerleave", hideTip);
            el.addEventListener("focus", () => {
                const r = el.getBoundingClientRect();
                showTip(html, r.left + r.width / 2, r.bottom);
            });
            el.addEventListener("blur", hideTip);
        });
    }

    const tipRows = (title, rows) => `<strong>${esc(title)}</strong>${rows.map(([k, v]) => `<div class="drx-tip-row"><span>${esc(k)}</span><b>${esc(v)}</b></div>`).join("")}`;

    function severity(ratio) {
        if (ratio >= 0.85) return { cls: "is-critical", label: "Critical", icon: "fa-circle-exclamation" };
        if (ratio >= 0.6) return { cls: "is-warning", label: "Watch", icon: "fa-triangle-exclamation" };
        return { cls: "", label: "OK", icon: "fa-circle-check" };
    }

    /* ------------------------------------------------------------ overview */

    function renderKpis(o) {
        const db = o.database || {};
        const disk = db.fsTotalSize ? db.fsUsedSize / db.fsTotalSize : 0;
        const sev = severity(disk);
        const statusCls = sev.cls ? sev.cls : "is-good";
        const b = o.bookings || {};
        const server = o.server || {};
        $("#drxKpis").innerHTML = `
            <div class="drx-kpi">
                <div class="drx-kpi-label">Data in the database</div>
                <div class="drx-kpi-value">${esc(bytes(db.dataSize))}</div>
                <div class="drx-kpi-note">${esc(num(db.objects))} documents in ${esc(num(db.collections))} collections (uncompressed)</div>
            </div>
            <div class="drx-kpi">
                <div class="drx-kpi-label">Used on disk</div>
                <div class="drx-kpi-value">${esc(bytes((db.storageSize || 0) + (db.indexSize || 0)))}</div>
                <div class="drx-kpi-note">data ${esc(bytes(db.storageSize))} + indexes ${esc(bytes(db.indexSize))}</div>
            </div>
            <div class="drx-kpi">
                <div class="drx-kpi-label">Free space inside files</div>
                <div class="drx-kpi-value">${esc(bytes(db.reusableBytes))}</div>
                <div class="drx-kpi-note">left by deleted data - Compact gives it back to the disk</div>
            </div>
            <div class="drx-kpi">
                <div class="drx-kpi-label">Server disk</div>
                <div class="drx-kpi-value">${db.fsTotalSize ? esc(bytes(db.fsUsedSize)) : "-"}</div>
                ${db.fsTotalSize ? `<div class="drx-meter" style="margin-top:8px" aria-label="Disk used ${Math.round(disk * 100)}%"><div class="drx-meter-fill ${sev.cls}" style="width:${Math.min(100, disk * 100).toFixed(1)}%"></div></div>
                <div class="drx-kpi-note"><span class="drx-status ${statusCls}"><i class="fas ${sev.icon}"></i> ${esc(sev.label)}</span> · ${Math.round(disk * 100)}% of ${esc(bytes(db.fsTotalSize))} used · ${esc(bytes(db.fsTotalSize - db.fsUsedSize))} free</div>` : `<div class="drx-kpi-note">disk size not reported by the server</div>`}
            </div>
            <div class="drx-kpi">
                <div class="drx-kpi-label">Bookings</div>
                <div class="drx-kpi-value">${esc(num(b.total))}</div>
                <div class="drx-kpi-note">${esc(num(b.twoToTwelveMonths + b.olderThanTwelveMonths))} older than 2 months · ${esc(num(b.cancelled))} cancelled · oldest ${esc(dateOnly(b.oldest))}</div>
            </div>
            ${(() => {
                const ext = o.externalReports?.summary;
                if (!ext) return "";
                const failBadge = ext.failedDeleteCount > 0
                    ? ` · <span class="drx-status is-critical">${esc(num(ext.failedDeleteCount))} delete retries pending</span>`
                    : "";
                return `<div class="drx-kpi">
                    <div class="drx-kpi-label">External Reports (60d TTL)</div>
                    <div class="drx-kpi-value">${esc(bytes(ext.activeBytes))}</div>
                    <div class="drx-kpi-note">${esc(num(ext.activeCount))} active · ${esc(num(ext.expiringSoonCount))} expiring ≤7d · ${esc(num(ext.deletedAuditCount))} auto-deleted${failBadge}</div>
                </div>`;
            })()}
            <div class="drx-kpi">
                <div class="drx-kpi-label">Database server</div>
                <div class="drx-kpi-value" style="font-size:18px">MongoDB ${esc(server.version || "?")}</div>
                <div class="drx-kpi-note">${server.replicaSet ? `replica set ${esc(server.replicaSet)} (transactions on)` : "standalone (no transactions)"}${server.ramBytes ? ` · RAM ${esc(bytes(server.ramBytes))}` : ""}${server.cacheMaxBytes ? ` · cache ${esc(bytes(server.cacheUsedBytes))} / ${esc(bytes(server.cacheMaxBytes))}` : ""}</div>
            </div>`;
    }

    function renderCollectionBars(o) {
        const rows = (o.collections || []).filter((c) => !c.error).slice(0, 12);
        if (!rows.length) {
            $("#drxCollectionBars").innerHTML = `<div class="drx-empty">No collections</div>`;
            return;
        }
        const max = Math.max(...rows.map((c) => c.storageSize + c.indexSize), 1);
        $("#drxCollectionBars").innerHTML = `<div class="drx-bars">${rows.map((c) => {
            const total = c.storageSize + c.indexSize;
            const tip = tipRows(c.name, [
                ["On disk (total)", bytes(total)],
                ["Data (uncompressed)", bytes(c.size)],
                ["Data on disk", bytes(c.storageSize)],
                ["Indexes", `${bytes(c.indexSize)} (${c.indexes})`],
                ["Free inside file", bytes(c.freeStorageSize)],
                ["Documents", num(c.count)],
                ["Average document", bytes(c.avgObjSize)],
            ]);
            return `<div class="drx-bar-row" tabindex="0" data-tip="${esc(tip)}" aria-label="${esc(`${c.name}: ${bytes(total)}`)}">
                <span class="drx-bar-name">${esc(c.name)}</span>
                <span class="drx-bar-track"><span class="drx-bar-fill" style="width:${((total / max) * 100).toFixed(2)}%"></span></span>
                <span class="drx-bar-value">${esc(bytes(total))}</span>
            </div>`;
        }).join("")}<div class="drx-bar-axis"><span style="border:none"></span><span></span><span style="border:none"></span></div></div>`;
        bindTips($("#drxCollectionBars"));
    }

    function renderCollectionTable(o) {
        const rows = o.collections || [];
        $("#drxCollectionTable").innerHTML = `<table class="drx-table"><thead><tr>
            <th>Collection</th><th class="num">Documents</th><th class="num">Data</th><th class="num">On disk</th><th class="num">Indexes</th><th class="num">Free inside file</th><th class="num">Avg document</th><th class="num">#Indexes</th>
        </tr></thead><tbody>${rows.map((c) => c.error
        ? `<tr><td>${esc(c.name)}</td><td colspan="7" class="drx-muted">${esc(c.error)}</td></tr>`
        : `<tr><td>${esc(c.name)}</td><td class="num">${esc(num(c.count))}</td><td class="num">${esc(bytes(c.size))}</td><td class="num">${esc(bytes(c.storageSize))}</td><td class="num">${esc(bytes(c.indexSize))}</td><td class="num">${esc(bytes(c.freeStorageSize))}</td><td class="num">${esc(bytes(c.avgObjSize))}</td><td class="num">${esc(c.indexes)}</td></tr>`).join("")}</tbody></table>`;
    }

    function renderPolicy(o) {
        const desc = {
            normal: "No documented test in the booking",
            widal: "Documented, but every documented test is WIDAL",
            cancelled: "Cancelled bookings (documented or not); never while the restore window is open",
            documented: "Contains a documented test other than WIDAL - booking and all its data untouched for 1 year",
            uncertain: "Test or documented result that cannot be identified - treated as documented",
        };
        $("#drxPolicy").innerHTML = `<div class="drx-table-wrap"><table class="drx-table"><thead><tr><th>Booking</th><th class="num">Kept for</th><th>Meaning</th></tr></thead><tbody>${(o.policy || []).map((p) => `
            <tr><td><b>${esc(p.label)}</b></td><td class="num">${esc(p.months)} months</td><td class="drx-muted">${esc(desc[p.category] || "")}</td></tr>`).join("")}</tbody></table></div>`;
    }

    function renderUserDocs(o) {
        const rows = o.largestUserDocuments || [];
        if (!rows.length) {
            $("#drxUserDocs").innerHTML = `<div class="drx-empty">No user documents</div>`;
            return;
        }
        const limit = 16 * 1024 * 1024;
        $("#drxUserDocs").innerHTML = `<div class="drx-bars">${rows.map((u) => {
            const ratio = u.size / limit;
            const sev = severity(ratio >= 0.75 ? 0.9 : ratio >= 0.45 ? 0.7 : 0.1);
            const tip = tipRows(u.name || u.userId, [
                ["Document size", bytes(u.size)],
                ["Of the 16 MB limit", `${u.percentOfLimit}%`],
                ["Activity entries", num(u.activities)],
                ["Oldest activity", dateOnly(u.oldestActivity)],
                ["Role", u.role || "-"],
                ["Collection", u.collection],
            ]);
            return `<div class="drx-bar-row" tabindex="0" data-tip="${esc(tip)}">
                <span class="drx-bar-name">${esc(u.name || u.userId)} <span class="drx-muted">· ${esc(u.role || u.collection)}</span></span>
                <span class="drx-bar-track drx-meter" style="height:10px"><span class="drx-meter-fill ${sev.cls}" style="display:block;width:${Math.min(100, ratio * 100).toFixed(1)}%"></span></span>
                <span class="drx-bar-value">${esc(bytes(u.size))} ${sev.cls ? `<span class="drx-status ${sev.cls}"><i class="fas ${sev.icon}"></i> ${esc(u.percentOfLimit)}%</span>` : `<span class="drx-muted">${esc(u.percentOfLimit)}%</span>`}</span>
            </div>`;
        }).join("")}</div>`;
        bindTips($("#drxUserDocs"));
    }

    function renderTenantBookings(o) {
        const rows = o.tenants || [];
        if (!rows.length) {
            $("#drxTenantBookings").innerHTML = `<div class="drx-empty">No bookings yet</div>`;
            return;
        }
        $("#drxTenantBookings").innerHTML = `<table class="drx-table"><thead><tr>
            <th>Tenant</th><th class="num">Total</th><th class="num">&lt; 2 months</th><th class="num">2-12 months</th><th class="num">&gt; 12 months</th><th class="num">Cancelled</th><th>Oldest</th>
        </tr></thead><tbody>${rows.map((t) => `<tr>
            <td>${esc(t.tenantName)} ${t.tenantExists ? "" : pill("is-warning", "account deleted")}</td>
            <td class="num">${esc(num(t.total))}</td><td class="num">${esc(num(t.recent))}</td><td class="num">${esc(num(t.twoToTwelveMonths))}</td>
            <td class="num">${esc(num(t.olderThanTwelveMonths))}</td><td class="num">${esc(num(t.cancelled))}</td><td>${esc(dateOnly(t.oldest))}</td>
        </tr>`).join("")}</tbody></table>`;
    }

    function renderTenantStorage(o) {
        const a = o.latestAnalysis;
        if (!a || !(a.perTenant || []).length) {
            $("#drxTenantStorage").innerHTML = `<div class="drx-empty">Not analysed yet - press "Analyze storage per tenant".</div>`;
            return;
        }
        $("#drxAnalysisSub").textContent = `Last analysed ${dateTime(a.summary?.analysedAt || a.finishedAt)} - ${bytes(a.summary?.totalBytes)} of data across ${num(a.summary?.tenants)} tenants. Sizes are uncompressed; "on disk" is the compressed estimate.`;
        const rows = a.perTenant;
        const max = Math.max(...rows.map((t) => t.bytes), 1);
        $("#drxTenantStorage").innerHTML = `<div class="drx-table-wrap drx-scroll"><table class="drx-table"><thead><tr>
            <th>Tenant</th><th style="min-width:160px">Share</th><th class="num">Data</th><th class="num">On disk (est.)</th><th class="num">Documents</th><th>Largest collections</th>
        </tr></thead><tbody>${rows.map((t) => {
            const top = Object.entries(t.collections || {}).slice(0, 3).map(([name, v]) => `${name} ${bytes(v.bytes)}`).join(", ");
            return `<tr>
                <td>${esc(t.tenantName)} ${t.tenantId && !t.tenantExists ? pill("is-warning", "account deleted") : ""}</td>
                <td><div class="drx-bar-track" style="height:8px"><span class="drx-bar-fill" style="width:${((t.bytes / max) * 100).toFixed(2)}%"></span></div></td>
                <td class="num">${esc(bytes(t.bytes))}</td><td class="num">${esc(bytes(t.diskBytes))}</td><td class="num">${esc(num(t.docs))}</td>
                <td class="drx-muted">${esc(top)}</td>
            </tr>`;
        }).join("")}</tbody></table></div>`;
    }

    function renderOverview() {
        const o = state.overview;
        if (!o) return;
        renderKpis(o);
        renderCollectionBars(o);
        renderCollectionTable(o);
        renderPolicy(o);
        renderUserDocs(o);
        renderTenantBookings(o);
        renderTenantStorage(o);
        renderTenantPicker();
        renderScopeLists();
        renderAutoSettings();
        renderCompactList();
    }

    async function loadOverview({ silent = false, fresh = false } = {}) {
        try {
            state.overview = await api(`/overview${fresh ? "?fresh=1" : ""}`, { silent: true });
            renderOverview();
            if (state.overview.activeRun && !state.activeRunId) watchRun(state.overview.activeRun._id);
        } catch (error) {
            if (!silent) {
                $("#drxKpis").innerHTML = `<div class="drx-empty">${esc(error.message)}</div>`;
                toast(error.message, true);
            }
        }
    }

    /* ------------------------------------------------------------- cleanup */

    function renderTenantPicker() {
        const list = $("#drxTenantList");
        if (!list || !state.overview) return;
        const term = ($("#drxTenantSearch")?.value || "").trim().toLowerCase();
        const tenants = (state.overview.tenants || []).filter((t) => t.tenantId && (!term || t.tenantName.toLowerCase().includes(term)));
        list.innerHTML = tenants.map((t) => `<label class="drx-check"><input type="checkbox" value="${esc(t.tenantId)}" ${state.selectedTenants.has(t.tenantId) ? "checked" : ""}> <span>${esc(t.tenantName)}<small>${esc(num(t.total))} bookings · ${esc(num(t.twoToTwelveMonths + t.olderThanTwelveMonths))} older than 2 months${t.tenantExists ? "" : " · account deleted"}</small></span></label>`).join("") || `<div class="drx-muted">No tenant matches.</div>`;
        list.querySelectorAll("input[type=checkbox]").forEach((input) => {
            input.addEventListener("change", () => {
                if (input.checked) state.selectedTenants.add(input.value);
                else state.selectedTenants.delete(input.value);
                updateTenantCount();
                updateExecuteState();
            });
        });
        updateTenantCount();
    }

    function updateTenantCount() {
        const el = $("#drxTenantCount");
        if (el) el.textContent = `${state.selectedTenants.size} tenant(s) selected`;
    }

    function renderScopeLists() {
        const o = state.overview;
        if (!o) return;
        $("#drxScopeList").innerHTML = (o.scopes || []).map((s) => `<label class="drx-check"><input type="checkbox" value="${esc(s.key)}" ${state.scope.has(s.key) || state.scope.has("bookings") ? "checked" : ""} ${s.key !== "bookings" && state.scope.has("bookings") ? "disabled" : ""}> <span>${esc(s.label)}<small>${esc(s.collections.join(", "))}</small></span></label>`).join("");
        $("#drxScopeList").querySelectorAll("input").forEach((input) => {
            input.addEventListener("change", () => {
                if (input.value === "bookings") {
                    state.scope = input.checked ? new Set(["bookings"]) : new Set();
                } else if (input.checked) state.scope.add(input.value);
                else state.scope.delete(input.value);
                renderScopeLists();
                updateExecuteState();
            });
        });
        $("#drxScopeNote").style.display = state.scope.has("bookings") || !state.scope.size ? "none" : "block";

        $("#drxOrphanList").innerHTML = (o.orphanTargets || []).map((t) => `<label class="drx-check"><input type="checkbox" value="${esc(t.key)}" ${!state.orphanKeys.size || state.orphanKeys.has(t.key) ? "checked" : ""}> <span>${esc(t.label)}<small>${esc(t.collection)}</small></span></label>`).join("");
        $("#drxOrphanList").querySelectorAll("input").forEach((input) => {
            input.addEventListener("change", () => {
                const all = (o.orphanTargets || []).map((t) => t.key);
                const current = state.orphanKeys.size ? new Set(state.orphanKeys) : new Set(all);
                if (input.checked) current.add(input.value);
                else current.delete(input.value);
                state.orphanKeys = current.size === all.length ? new Set() : current;
                updateExecuteState();
            });
        });

        const logs = o.settings?.activityLogs || {};
        if (!$("#drxActMonths").value) $("#drxActMonths").value = logs.keepMonths || 2;
        if (!$("#drxActMax").value) $("#drxActMax").value = logs.maxEntriesPerUser || 25000;
    }

    /** What the current selection would send (also its signature). */
    function selection() {
        const kind = state.kind;
        const tenantIds = kind === "bookings" && state.tenantMode === "some" ? [...state.selectedTenants].sort() : [];
        let collections = [];
        if (kind === "bookings") {
            const order = (state.overview?.scopes || []).map((s) => s.key);
            collections = state.scope.has("bookings") ? order.slice() : order.filter((k) => state.scope.has(k));
        }
        if (kind === "orphans") collections = state.orphanKeys.size ? (state.overview?.orphanTargets || []).map((t) => t.key).filter((k) => state.orphanKeys.has(k)) : [];
        const options = kind === "activityLogs"
            ? { keepMonths: Number($("#drxActMonths").value) || undefined, maxEntriesPerUser: Number($("#drxActMax").value) || undefined }
            : {};
        return { kind, tenantIds, collections, options, signature: JSON.stringify({ kind, tenantIds, collections: [...collections].sort(), options }) };
    }

    function updateExecuteState() {
        const sel = selection();
        const btn = $("#drxExecuteBtn");
        const hint = $("#drxExecuteHint");
        const preview = state.previews[sel.kind];
        const busy = Boolean(state.activeRunId);
        let reason = "";
        if (sel.kind === "bookings" && state.tenantMode === "some" && !sel.tenantIds.length) reason = "Select at least one tenant.";
        else if (sel.kind === "bookings" && !sel.collections.length) reason = "Select at least one kind of data.";
        else if (busy) reason = "A job is running - wait for it to finish.";
        else if (!preview || preview.run?.status !== "completed") reason = "Run a preview for this selection first.";
        else if (preview.signature !== sel.signature) reason = "The selection changed - run a new preview.";
        else if (Date.now() - new Date(preview.run.finishedAt || preview.run.createdAt).getTime() > 24 * 3600 * 1000) reason = "The preview is older than 24 hours - run it again.";
        else if (preview.run.summary?.stoppedReason) reason = "The preview stopped early - run it again.";
        else if (!deletableCount(preview.run)) reason = "The preview found nothing to delete.";
        btn.disabled = Boolean(reason);
        hint.textContent = reason || `Approved by the preview from ${dateTime(preview.run.finishedAt)}: up to ${num(deletableCount(preview.run))} ${sel.kind === "bookings" ? "booking(s)" : "item(s)"}.`;
        $("#drxPreviewBtn").disabled = busy || (sel.kind === "bookings" && ((state.tenantMode === "some" && !sel.tenantIds.length) || !sel.collections.length));
    }

    function deletableCount(run) {
        const s = run?.summary || {};
        if (run?.kind === "bookings") return Number(s.eligibleTotal) || 0;
        if (run?.kind === "activityLogs") return Number(s.entriesRemoved) || 0;
        return Number(s.eligible) || 0;
    }

    function setKind(kind) {
        state.kind = kind;
        $$("#drxKindChoices .drx-choice").forEach((el) => el.classList.toggle("is-selected", el.querySelector("input").value === kind));
        $("#drxOptBookings").style.display = kind === "bookings" ? "" : "none";
        $("#drxOptOrphans").style.display = kind === "orphans" ? "" : "none";
        $("#drxOptActivity").style.display = kind === "activityLogs" ? "" : "none";
        $("#drxOptLis").style.display = kind === "lisData" ? "" : "none";
        renderPreviewPanel();
        updateExecuteState();
        if (!state.previews[kind]) loadLatestPreview(kind);
    }

    async function loadLatestPreview(kind) {
        try {
            const list = await api(`/runs?kind=${encodeURIComponent(kind)}&mode=preview&limit=1`, { silent: true });
            const latest = list.items?.[0];
            if (!latest || latest.status !== "completed") return;
            const detail = await api(`/runs/${latest._id}`, { silent: true });
            const run = detail.run;
            const scope = run.scope || {};
            const signature = JSON.stringify({
                kind,
                tenantIds: scope.allTenants ? [] : (scope.tenantIds || []).map(String).sort(),
                collections: [...(scope.collections || [])].sort(),
                options: kind === "activityLogs" ? { keepMonths: scope.options?.keepMonths, maxEntriesPerUser: scope.options?.maxEntriesPerUser } : {},
            });
            if (state.previews[kind]) return; // a newer one arrived meanwhile
            state.previews[kind] = { runId: run._id, signature, run };
            if (state.kind === kind) {
                renderPreviewPanel();
                updateExecuteState();
            }
        } catch {
            // no previous preview - fine
        }
    }

    async function startPreview() {
        const sel = selection();
        try {
            const run = await api("/runs", {
                method: "POST",
                body: { kind: sel.kind, mode: "preview", tenantIds: sel.tenantIds, collections: sel.collections, options: sel.options },
            });
            if (state.lastExecute?.kind === sel.kind) state.lastExecute = null;
            state.previews[sel.kind] = { runId: run._id, signature: sel.signature, run };
            renderPreviewPanel();
            watchRun(run._id);
            toast("Preview started - nothing is deleted.");
        } catch (error) {
            toast(error.message, true);
        }
    }

    async function startExecute() {
        const sel = selection();
        const preview = state.previews[sel.kind];
        if (!preview) return;
        const s = preview.run.summary || {};
        let what = "";
        if (sel.kind === "bookings") {
            const scopeLabels = (state.overview?.scopes || []).filter((x) => sel.collections.includes(x.key)).map((x) => x.label);
            what = `<p>Up to <b>${esc(num(s.eligibleTotal))}</b> booking(s) past their retention period (${esc(num(s.eligible?.normal))} normal, ${esc(num(s.eligible?.widal))} WIDAL-only, ${esc(num(s.eligible?.cancelled))} cancelled) - estimated <b>${esc(bytes(s.bytes))}</b>.</p>
                <p><b>Data:</b> ${esc(scopeLabels.join(", "))}<br><b>Tenants:</b> ${sel.tenantIds.length ? esc(`${sel.tenantIds.length} selected`) : "all"}</p>
                <div class="drx-note">Each batch is re-checked inside a database transaction just before it is deleted. ${esc(num(s.protectedTotal))} protected booking(s) (documented, not identifiable, restore window open) are never touched.</div>`;
        } else if (sel.kind === "orphans") {
            what = `<p>Up to <b>${esc(num(s.eligible))}</b> orphan record(s) - estimated <b>${esc(bytes(s.bytes))}</b>.</p>`;
        } else if (sel.kind === "lisData") {
            what = `<p>Up to <b>${esc(num(s.eligible))}</b> analyzer message(s) older than 2 months - estimated <b>${esc(bytes(s.bytes))}</b>.</p>`;
        } else if (sel.kind === "activityLogs") {
            what = `<p>About <b>${esc(num(s.entriesRemoved))}</b> old activity entries in <b>${esc(num(s.documentsTrimmed))}</b> user document(s) - estimated <b>${esc(bytes(s.bytes))}</b>.</p>`;
        }
        const confirmed = await confirmDanger({
            title: `Delete permanently - ${KIND_LABEL[sel.kind]}`,
            intro: `<div class="drx-note is-danger"><b>This cannot be undone.</b> Deleted data is gone for good (take a database backup first if you are unsure).</div>${what}`,
            word: "DELETE",
            buttonLabel: "Delete permanently",
        });
        if (!confirmed) return;
        try {
            const run = await api("/runs", {
                method: "POST",
                body: {
                    kind: sel.kind,
                    mode: "execute",
                    tenantIds: sel.tenantIds,
                    collections: sel.collections,
                    options: sel.options,
                    previewRunId: preview.runId,
                    password: confirmed.password,
                    confirmText: confirmed.confirmText,
                },
            });
            delete state.previews[sel.kind];
            state.lastExecute = { kind: sel.kind, runId: run._id };
            renderPreviewPanel(run);
            watchRun(run._id);
            toast("Cleanup started.");
        } catch (error) {
            toast(error.message, true);
        }
        updateExecuteState();
    }

    function renderPreviewPanel(forceRun = null) {
        const el = $("#drxPreviewResult");
        const preview = state.previews[state.kind];
        const run = forceRun || (state.lastExecute?.kind === state.kind && state.lastExecute.run) || preview?.run;
        if (!run) {
            el.innerHTML = "";
            return;
        }
        if (run.status === "running") {
            el.innerHTML = `<div class="drx-card"><div class="drx-empty"><i class="fas fa-circle-notch fa-spin"></i> ${run.mode === "preview" ? "Preview running - see progress above." : "Deleting - see progress above."}</div></div>`;
            return;
        }
        el.innerHTML = `<div class="drx-card">${renderRunResult(run, [])}</div>`;
        bindTips(el);
    }

    /* ---------------------------------------------------- result renderers */

    function tiles(items) {
        return `<div class="drx-kpis">${items.map(([label, value, note]) => `<div class="drx-kpi"><div class="drx-kpi-label">${esc(label)}</div><div class="drx-kpi-value">${esc(value)}</div>${note ? `<div class="drx-kpi-note">${esc(note)}</div>` : ""}</div>`).join("")}</div>`;
    }

    function collectionTable(collections, estimated) {
        const rows = Object.entries(collections || {}).sort((a, b) => b[1].bytes - a[1].bytes);
        if (!rows.length) return `<div class="drx-muted">Nothing.</div>`;
        return `<div class="drx-table-wrap"><table class="drx-table"><thead><tr><th>Collection</th><th class="num">Documents</th><th class="num">${estimated ? "Size (estimate)" : "Size"}</th></tr></thead><tbody>${rows.map(([name, v]) => `<tr><td>${esc(name)}</td><td class="num">${esc(num(v.docs))}</td><td class="num">${esc(bytes(v.bytes))}</td></tr>`).join("")}</tbody></table></div>`;
    }

    function issuesBlock(run) {
        const parts = [];
        if ((run.warnings || []).length) parts.push(`<div class="drx-note is-warning">${run.warnings.map((w) => esc(w)).join("<br>")}</div>`);
        if ((run.issues || []).length) {
            parts.push(`<details class="drx-details"><summary>${esc(run.issues.length)} issue(s)</summary><div><ul class="drx-sample-list">${run.issues.map((i) => `<li>${esc(dateTime(i.at))} - ${esc(i.message)}</li>`).join("")}</ul></div></details>`);
        }
        return parts.join("");
    }

    function headerBlock(run) {
        const s = run.summary || {};
        const csv = `${API}/runs/${encodeURIComponent(run._id)}/log.csv`;
        const scope = run.scope || {};
        const tenantsText = scope.allTenants === false ? `${(scope.tenantIds || []).length} tenant(s)` : "all tenants";
        return `<div class="drx-card-head">
            <div>
                <h3 class="drx-card-title">${esc(KIND_LABEL[run.kind] || run.kind)} - ${run.mode === "preview" ? "preview (nothing deleted)" : "deletion"} ${statusPill(run.status)}</h3>
                <p class="drx-card-sub">${esc(dateTime(run.startedAt))} · ${esc(duration(run.startedAt, run.finishedAt))} · ${esc(tenantsText)} · by ${esc(run.startedBy?.name || "-")}${run.trigger === "auto" ? " (auto mode)" : ""}${s.stoppedReason ? ` · <b>${esc(s.stoppedReason)}</b>` : ""}${run.progress?.message && run.status !== "completed" ? ` · ${esc(run.progress.message)}` : ""}</p>
            </div>
            ${["bookings", "orphans"].includes(run.kind) ? `<a class="drx-btn drx-btn-outline drx-btn-sm" href="${esc(csv)}" download><i class="fas fa-file-csv"></i> Download full list (CSV)</a>` : ""}
        </div>`;
    }

    function renderBookingsResult(run) {
        const s = run.summary || {};
        const labels = state.overview?.categoryLabels || {};
        const exec = run.mode === "execute";
        const cats = ["normal", "widal", "cancelled", "documented", "uncertain"];
        let html = tiles(exec
            ? [
                ["Bookings cleaned", num(s.processed), s.fullScope === false ? "selected data removed, bookings kept" : "booking + all its data deleted"],
                ["Space freed", bytes(s.bytes), "exact size of the deleted documents"],
                ["Protected (kept)", num(s.protectedTotal), "documented / not identifiable / restore window"],
                ["Old bookings checked", num(s.scanned), `${num(s.recent)} newer bookings not touched`],
            ]
            : [
                ["Can be deleted", num(s.eligibleTotal), "past their retention period"],
                ["Protected (kept)", num(s.protectedTotal), "documented / not identifiable / restore window"],
                ["Space freed (estimate)", bytes(s.bytes), "average document sizes"],
                ["Old bookings checked", num(s.scanned), `${num(s.recent)} bookings younger than 2 months not touched`],
            ]);
        const done = (x) => (exec ? x?.deleted || {} : x?.eligible || {});
        html += `<div class="drx-section-title">By booking type</div><div class="drx-table-wrap"><table class="drx-table"><thead><tr><th>Type</th><th class="num">${exec ? "Deleted / cleaned" : "Can be deleted"}</th>${exec ? `<th class="num">Past retention, not deleted this run</th>` : ""}<th class="num">Kept (protected)</th></tr></thead><tbody>${cats.map((c) => `<tr><td>${esc(labels[c] || c)}</td><td class="num">${esc(num(done(s)[c]))}</td>${exec ? `<td class="num">${esc(num(Math.max(0, (Number(s.eligible?.[c]) || 0) - (Number(s.deleted?.[c]) || 0))))}</td>` : ""}<td class="num">${esc(num(s.protected?.[c]))}</td></tr>`).join("")}</tbody></table></div>`;
        const holds = Object.entries(s.holds || {}).filter(([, n]) => n > 0);
        if (holds.length) html += `<div class="drx-note">Why bookings were kept: ${holds.map(([k, n]) => `${esc(HOLD_LABEL[k] || k)}: <b>${esc(num(n))}</b>`).join(" · ")}</div>`;
        if (exec && (s.overBudget || s.changedSinceCheck || s.failedBatches)) {
            html += `<div class="drx-note is-warning">${s.overBudget ? `${esc(num(s.overBudget))} eligible booking(s) were above the approved / per-run limit and wait for the next run. ` : ""}${s.changedSinceCheck ? `${esc(num(s.changedSinceCheck))} booking(s) changed or were restored during the run and were not deleted. ` : ""}${s.failedBatches ? `${esc(num(s.failedBatches))} batch(es) failed and were rolled back (nothing deleted) - see issues.` : ""}</div>`;
        }
        const perTenant = (run.perTenant || []).filter((t) => t.scanned || t.recent || t.skipped);
        html += `<div class="drx-section-title">Per tenant</div>`;
        html += perTenant.length ? `<div class="drx-table-wrap drx-scroll"><table class="drx-table"><thead><tr>
            <th>Tenant</th><th class="num">Old checked</th><th class="num">${exec ? "Cleaned" : "Deletable"}</th><th class="num">Normal</th><th class="num">WIDAL</th><th class="num">Cancelled</th><th class="num">Documented kept</th><th class="num">Uncertain kept</th><th class="num">${exec ? "Freed" : "Est. size"}</th><th>Note</th>
        </tr></thead><tbody>${perTenant.map((t) => `<tr>
            <td>${esc(t.tenantName)}${t.tenantExists === false ? ` ${pill("is-warning", "account deleted")}` : ""}</td>
            <td class="num">${esc(num(t.scanned))}</td>
            <td class="num"><b>${esc(num(exec ? t.processed : sum(t.eligible)))}</b></td>
            <td class="num">${esc(num(done(t).normal))}</td><td class="num">${esc(num(done(t).widal))}</td><td class="num">${esc(num(done(t).cancelled))}</td>
            <td class="num">${esc(num(t.protected?.documented))}</td><td class="num">${esc(num(t.protected?.uncertain))}</td>
            <td class="num">${esc(bytes(t.bytes))}</td>
            <td class="drx-muted">${esc([t.skipped, t.budgetReached ? "limit reached" : "", t.failedBatches ? `${t.failedBatches} failed batch(es)` : ""].filter(Boolean).join(" · "))}</td>
        </tr>`).join("")}</tbody></table></div>` : `<div class="drx-muted">No old bookings in this selection.</div>`;
        html += `<div class="drx-section-title">Per collection ${exec ? "" : "(estimate)"}</div>${collectionTable(s.collections, !exec)}`;
        html += samplesBlock(run, labels);
        return html;
    }

    function samplesBlock(run, labels) {
        const samples = run.samples || {};
        const lists = [];
        ["eligible", "protected"].forEach((bucket) => {
            Object.entries(samples[bucket] || {}).forEach(([cat, items]) => {
                if (!items || !items.length) return;
                lists.push(`<div><div class="drx-muted" style="margin-bottom:5px"><b>${bucket === "eligible" ? (run.mode === "execute" ? "Deleted" : "Deletable") : "Kept"} - ${esc(labels[cat] || cat)}</b> (first ${items.length})</div><ul class="drx-sample-list">${items.map((i) => `<li><code>${esc(i.bookingId)}</code> · ${esc(dateOnly(i.createdAt))} · ${esc(i.tenantName || "")}<br><span class="drx-muted">${esc(i.reason)}</span></li>`).join("")}</ul></div>`);
            });
        });
        if (!lists.length) return "";
        return `<details class="drx-details"><summary>Examples with the reason for every decision (the CSV has the complete list)</summary><div><div class="drx-samples">${lists.join("")}</div></div></details>`;
    }

    function renderOrphansResult(run) {
        const s = run.summary || {};
        const exec = run.mode === "execute";
        let html = tiles([
            [exec ? "Deleted" : "Can be deleted", num(exec ? s.deleted : s.eligible), "orphan records past 2 months"],
            ["Kept", num(s.protected), "younger than 2 months or documented < 1 year"],
            [exec ? "Space freed" : "Space freed (estimate)", bytes(s.bytes), ""],
            ["Orphans found", num(s.orphans), "records whose booking / report is gone"],
        ]);
        html += `<div class="drx-section-title">Per collection</div><div class="drx-table-wrap"><table class="drx-table"><thead><tr><th>What</th><th class="num">Checked</th><th class="num">Orphans</th><th class="num">${exec ? "Deleted" : "Deletable"}</th><th class="num">Kept (documented)</th><th class="num">Kept (other)</th><th class="num">${exec ? "Freed" : "Est. size"}</th></tr></thead><tbody>${(s.targets || []).map((t) => `<tr>
            <td>${esc(t.label)}<br><span class="drx-muted">${esc(t.collection)}</span></td>
            <td class="num">${esc(num(t.scanned))}</td><td class="num">${esc(num(t.orphans))}</td>
            <td class="num"><b>${esc(num(exec ? t.deleted : t.eligible))}</b>${t.capped ? ` ${pill("is-warning", "limit")}` : ""}</td>
            <td class="num">${esc(num((t.protected?.documented || 0) + (t.protected?.uncertain || 0)))}</td>
            <td class="num">${esc(num((t.protected?.normal || 0) + (t.protected?.widal || 0)))}</td>
            <td class="num">${esc(bytes(t.bytes))}</td></tr>`).join("")}</tbody></table></div>`;
        const perTenant = run.perTenant || [];
        if (perTenant.length) {
            html += `<div class="drx-section-title">Per tenant</div><div class="drx-table-wrap drx-scroll"><table class="drx-table"><thead><tr><th>Tenant</th><th class="num">Records</th><th class="num">Size</th><th>Collections</th></tr></thead><tbody>${perTenant.map((t) => `<tr><td>${esc(t.tenantName)}</td><td class="num">${esc(num(t.docs))}</td><td class="num">${esc(bytes(t.bytes))}</td><td class="drx-muted">${esc(Object.entries(t.collections || {}).map(([k, v]) => `${k}: ${num(v.docs)}`).join(", "))}</td></tr>`).join("")}</tbody></table></div>`;
        }
        return html;
    }

    function renderLisResult(run) {
        const s = run.summary || {};
        const exec = run.mode === "execute";
        return tiles([
            [exec ? "Deleted" : "Can be deleted", num(exec ? s.deleted : s.eligible), `analyzer messages before ${dateOnly(s.cutoff)}`],
            ["Kept - booking still kept", num(s.keptLinked), `${num(s.protectedBarcodes)} barcodes of kept bookings`],
            ["Kept - too recent", num(s.keptRecent), ""],
            [exec ? "Space freed" : "Space freed (estimate)", bytes(s.bytes), ""],
        ]);
    }

    function renderActivityResult(run) {
        const s = run.summary || {};
        const exec = run.mode === "execute";
        let html = tiles([
            [exec ? "Entries removed" : "Entries to remove", num(s.entriesRemoved), `older than ${s.keepMonths} month(s) or above ${num(s.maxEntriesPerUser)} per user`],
            ["Documents trimmed", num(s.documentsTrimmed), `${num(s.documents)} documents have activity logs`],
            [exec ? "Space freed" : "Space freed (estimate)", bytes(s.bytes), ""],
            ["Largest document", `${bytes(s.largestBefore)} → ${bytes(s.largestAfter)}`, "limit 16 MB"],
        ]);
        const users = run.samples?.users || [];
        if (users.length) {
            html += `<div class="drx-section-title">Per user</div><div class="drx-table-wrap drx-scroll"><table class="drx-table"><thead><tr><th>User</th><th>Role</th><th class="num">Entries</th><th class="num">${exec ? "Removed" : "To remove"}</th><th class="num">Size before</th><th class="num">After</th></tr></thead><tbody>${users.map((u) => `<tr><td>${esc(u.name || u.userId)}</td><td>${esc(u.role)}</td><td class="num">${esc(num(u.entriesBefore))}</td><td class="num">${esc(num(u.entriesRemoved))}</td><td class="num">${esc(bytes(u.bytesBefore))} (${esc(u.percentOfLimitBefore)}%)</td><td class="num">${esc(bytes(u.bytesAfter))}</td></tr>`).join("")}</tbody></table></div>`;
        }
        return html;
    }

    function renderCompactResult(run) {
        const s = run.summary || {};
        const rows = s.collections || [];
        return tiles([["Space returned to disk", bytes(s.reclaimedBytes), `${rows.length} collection(s)`]])
            + (rows.length ? `<div class="drx-table-wrap"><table class="drx-table"><thead><tr><th>Collection</th><th class="num">Before</th><th class="num">After</th><th class="num">Returned</th><th>Note</th></tr></thead><tbody>${rows.map((r) => r.error
                ? `<tr><td>${esc(r.collection)}</td><td colspan="3"></td><td class="drx-muted">${esc(r.error)}</td></tr>`
                : r.before
                    ? `<tr><td>${esc(r.collection)}</td><td class="num">${esc(bytes(r.before.storageSize + r.before.indexSize))}</td><td class="num">${esc(bytes(r.after.storageSize + r.after.indexSize))}</td><td class="num"><b>${esc(bytes(r.reclaimedBytes))}</b></td><td class="drx-muted">${r.usedForce ? "ran with force (replica set primary)" : ""}</td></tr>`
                    : `<tr><td>${esc(r.collection)}</td><td colspan="3" class="num">${esc(bytes(r.reusableBytes))} reusable</td><td></td></tr>`).join("")}</tbody></table></div>` : "");
    }

    function renderAutoResult(run, children) {
        const steps = children.length ? children : (run.steps || []);
        let html = tiles([["Space freed", bytes(run.summary?.bytes), `${steps.length} step(s)`]]);
        html += `<div class="drx-table-wrap"><table class="drx-table"><thead><tr><th>Step</th><th>Status</th><th>Result</th></tr></thead><tbody>${steps.map((c) => `<tr class="${c._id ? "is-clickable" : ""}" data-run="${esc(c._id || "")}"><td>${esc(KIND_LABEL[c.kind] || c.kind)}</td><td>${statusPill(c.status)}</td><td>${esc(runResultText(c))}</td></tr>`).join("")}</tbody></table></div>`;
        return html;
    }

    function renderRunResult(run, children) {
        let body = "";
        if (run.kind === "bookings") body = renderBookingsResult(run);
        else if (run.kind === "orphans") body = renderOrphansResult(run);
        else if (run.kind === "lisData") body = renderLisResult(run);
        else if (run.kind === "activityLogs") body = renderActivityResult(run);
        else if (run.kind === "compact") body = renderCompactResult(run);
        else if (run.kind === "auto") body = renderAutoResult(run, children);
        else if (run.kind === "indexes") {
            const s = run.summary || {};
            body = `<p>${(s.created || []).length ? `Created: ${esc(s.created.join(", "))}` : "All required indexes already existed."}</p>`;
        } else if (run.kind === "analyze") body = `<p>Per-tenant storage measured - see Overview → Storage per tenant.</p>`;
        return headerBlock(run) + body + issuesBlock(run);
    }

    function runResultText(run) {
        const s = run.summary || {};
        if (run.status === "running") return run.progress?.message || "Running…";
        switch (run.kind) {
            case "bookings": return run.mode === "preview" ? `${num(s.eligibleTotal)} deletable · ${num(s.protectedTotal)} kept · ≈${bytes(s.bytes)}` : `${num(s.processed)} cleaned · ${bytes(s.bytes)} freed`;
            case "orphans": return run.mode === "preview" ? `${num(s.eligible)} deletable · ≈${bytes(s.bytes)}` : `${num(s.deleted)} deleted · ${bytes(s.bytes)} freed`;
            case "lisData": return run.mode === "preview" ? `${num(s.eligible)} deletable · ≈${bytes(s.bytes)}` : `${num(s.deleted)} deleted · ${bytes(s.bytes)} freed`;
            case "activityLogs": return `${num(s.entriesRemoved)} entries · ${run.mode === "preview" ? "≈" : ""}${bytes(s.bytes)}`;
            case "compact": return `${bytes(s.reclaimedBytes)} returned to disk`;
            case "analyze": return `${bytes(s.totalBytes)} measured`;
            case "auto": return `${bytes(s.bytes)} freed`;
            case "indexes": return run.status === "completed" ? "done" : "-";
            default: return "-";
        }
    }

    /* ------------------------------------------------------- run watching */

    function watchRun(runId) {
        state.activeRunId = String(runId);
        $("#drxBanner").classList.add("is-visible");
        updateExecuteState();
        pollRun();
    }

    async function pollRun() {
        clearTimeout(state.pollTimer);
        if (state.destroyed || !state.activeRunId) return;
        let detail;
        try {
            detail = await api(`/runs/${state.activeRunId}`, { silent: true });
        } catch (error) {
            state.pollTimer = setTimeout(pollRun, 4000);
            return;
        }
        if (state.destroyed) return;
        const run = detail.run;
        const p = run.progress || {};
        $("#drxBannerTitle").textContent = `${KIND_LABEL[run.kind] || run.kind} - ${run.mode === "preview" ? "preview" : run.kind === "analyze" ? "analysing" : "running"}${run.trigger === "auto" ? " (auto mode)" : ""}`;
        $("#drxBannerFill").style.width = `${Math.min(100, Number(p.percent) || 0)}%`;
        $("#drxBannerMsg").textContent = `${p.message || ""}${p.total ? ` · ${num(p.processed)} / ${num(p.total)}` : ""} · ${duration(run.startedAt)}`;
        $("#drxBannerStop").disabled = Boolean(run.cancelRequested);
        if (run.status === "running") {
            state.pollTimer = setTimeout(pollRun, 2000);
            return;
        }
        // finished
        state.activeRunId = null;
        $("#drxBanner").classList.remove("is-visible");
        const label = KIND_LABEL[run.kind] || run.kind;
        if (run.status === "completed") toast(`${label}: ${runResultText(run)}`);
        else toast(`${label}: ${STATUS_PILL[run.status]?.[1] || run.status} - ${p.message || ""}`, run.status === "failed");
        if (run.mode === "preview" && state.previews[run.kind] && String(state.previews[run.kind].runId) === String(run._id)) {
            state.previews[run.kind].run = run;
        }
        if (run.mode === "execute" && state.lastExecute && String(state.lastExecute.runId) === String(run._id)) {
            state.lastExecute.run = run;
        }
        if (state.kind === run.kind) renderPreviewPanel(run.mode === "execute" ? run : null);
        updateExecuteState();
        if (run.kind === "indexes" || run.kind === "compact") loadIndexReport();
        loadOverview({ silent: true, fresh: true });
        if (activeTab() === "history") loadHistory();
    }

    async function stopActiveRun() {
        if (!state.activeRunId) return;
        try {
            await api(`/runs/${state.activeRunId}/cancel`, { method: "POST" });
            $("#drxBannerStop").disabled = true;
            toast("Stopping after the current batch…");
        } catch (error) {
            toast(error.message, true);
        }
    }

    /* ---------------------------------------------------------- auto mode */

    function renderAutoSettings() {
        const o = state.overview;
        if (!o || state.autoDirty) return;
        const a = o.settings?.autoMode || {};
        const logs = o.settings?.activityLogs || {};
        const m = a.modules || {};
        $("#drxAutoEnabled").checked = Boolean(a.enabled);
        $("#drxAutoState").textContent = a.enabled ? "On" : "Off";
        $("#drxModBookings").checked = m.bookings !== false;
        $("#drxModOrphans").checked = m.orphans !== false;
        $("#drxModLis").checked = m.lisData !== false;
        $("#drxModActivity").checked = m.activityLogs === true;
        $("#drxModCompact").checked = m.compact === true;
        $("#drxWinStart").value = a.windowStartHour ?? 2;
        $("#drxWinEnd").value = a.windowEndHour ?? 6;
        $("#drxMaxBookings").value = a.maxBookingsPerRun ?? 25000;
        $("#drxMaxMinutes").value = a.maxMinutesPerRun ?? 150;
        $("#drxAutoActMonths").value = logs.keepMonths ?? 2;
        $("#drxAutoActMax").value = logs.maxEntriesPerUser ?? 25000;
        const next = o.nextAutoRun;
        const parts = [];
        parts.push(a.enabled
            ? `<span class="drx-status is-good"><i class="fas fa-circle-check"></i> Auto mode is ON</span> - runs once a night between ${esc(a.windowStartHour)}:00 and ${esc(a.windowEndHour)}:00 India time.`
            : `<span class="drx-status"><i class="fas fa-circle-pause"></i> Auto mode is OFF</span> - nothing is deleted automatically.`);
        if (a.lastRunAt) parts.push(`Last auto run: ${esc(dateTime(a.lastRunAt))}.`);
        if (a.enabled && next) parts.push(`Next: ${esc(next.day)} around ${esc(next.hour)}:00.`);
        if (a.changedAt) parts.push(`Settings changed ${esc(dateTime(a.changedAt))} by ${esc(a.changedBy?.name || "-")}.`);
        let html = `<div class="drx-note">${parts.join(" ")}</div>`;
        if (o.autoModeDisabledHere) html += `<div class="drx-note is-warning">This server process has DATA_RETENTION_AUTO=off - it will not start auto runs (another server sharing the database still can).</div>`;
        $("#drxAutoStatus").innerHTML = html;
    }

    function autoPayload() {
        return {
            autoMode: {
                enabled: $("#drxAutoEnabled").checked,
                windowStartHour: Number($("#drxWinStart").value),
                windowEndHour: Number($("#drxWinEnd").value),
                maxBookingsPerRun: Number($("#drxMaxBookings").value),
                maxMinutesPerRun: Number($("#drxMaxMinutes").value),
                modules: {
                    bookings: $("#drxModBookings").checked,
                    orphans: $("#drxModOrphans").checked,
                    lisData: $("#drxModLis").checked,
                    activityLogs: $("#drxModActivity").checked,
                    compact: $("#drxModCompact").checked,
                },
            },
            activityLogs: {
                keepMonths: Number($("#drxAutoActMonths").value),
                maxEntriesPerUser: Number($("#drxAutoActMax").value),
            },
        };
    }

    async function saveAuto() {
        const payload = autoPayload();
        const turningOn = payload.autoMode.enabled && !state.overview?.settings?.autoMode?.enabled;
        const confirmed = await confirmDanger({
            title: "Save auto mode settings",
            intro: turningOn
                ? `<div class="drx-note is-warning">Auto mode will delete data every night by the fixed retention rules, without a preview. You can follow every run in History and switch it off at any time.</div>`
                : `<p>Confirm the new settings with your password.</p>`,
            word: turningOn ? "DELETE" : "",
            buttonLabel: "Save",
            danger: turningOn,
        });
        if (!confirmed) return;
        try {
            const data = await api("/settings", { method: "PUT", body: { ...payload, password: confirmed.password } });
            state.autoDirty = false;
            if (state.overview) {
                state.overview.settings = { autoMode: data.autoMode, activityLogs: data.activityLogs };
                state.overview.nextAutoRun = data.nextAutoRun;
            }
            renderAutoSettings();
            toast("Settings saved.");
        } catch (error) {
            toast(error.message, true);
        }
    }

    /** The modules a run uses: the SAVED settings, not unsaved ticks on screen. */
    function savedAutoModules() {
        const m = state.overview?.settings?.autoMode?.modules || {};
        return [
            m.bookings !== false && "bookings",
            m.orphans !== false && "orphan data",
            m.lisData !== false && "LIS raw data",
            m.activityLogs === true && "activity logs",
            m.compact === true && "compact",
        ].filter(Boolean);
    }

    async function runAutoNow() {
        const modules = savedAutoModules();
        if (!modules.length) {
            toast("No auto module is switched on - tick at least one and save the settings first.", true);
            return;
        }
        const unsaved = state.autoDirty
            ? `<div class="drx-note is-warning">You have unsaved changes above. This run uses the saved settings.</div>`
            : "";
        const confirmed = await confirmDanger({
            title: "Run the auto cleanup now",
            intro: `<div class="drx-note is-danger">Runs the saved auto modules right now (${esc(modules.join(", "))}) and deletes data permanently by the fixed rules - without a separate preview.</div>${unsaved}`,
            word: "DELETE",
            buttonLabel: "Run now",
        });
        if (!confirmed) return;
        try {
            const run = await api("/runs", { method: "POST", body: { kind: "auto", mode: "execute", password: confirmed.password, confirmText: confirmed.confirmText } });
            watchRun(run._id);
            toast("Auto cleanup started.");
        } catch (error) {
            toast(error.message, true);
        }
    }

    /* ------------------------------------------------------ speed / index */

    function renderCompactList() {
        const o = state.overview;
        if (!o) return;
        const rows = (o.collections || []).filter((c) => !c.error && c.freeStorageSize >= 64 * 1048576 && c.storageSize > 0 && c.freeStorageSize / c.storageSize >= 0.2);
        if (!rows.length) {
            $("#drxCompactList").innerHTML = `<div class="drx-muted">No collection has enough free space to be worth compacting right now.</div>`;
            $("#drxCompactBtn").disabled = true;
            return;
        }
        $("#drxCompactList").innerHTML = `<div class="drx-table-wrap"><table class="drx-table"><thead><tr><th></th><th>Collection</th><th class="num">On disk</th><th class="num">Free inside file</th><th class="num">Share</th></tr></thead><tbody>${rows.map((c) => `<tr>
            <td><input type="checkbox" value="${esc(c.name)}" ${state.compactPick.has(c.name) ? "checked" : ""} aria-label="${esc(c.name)}"></td>
            <td>${esc(c.name)}</td><td class="num">${esc(bytes(c.storageSize))}</td><td class="num"><b>${esc(bytes(c.freeStorageSize))}</b></td><td class="num">${Math.round((c.freeStorageSize / c.storageSize) * 100)}%</td>
        </tr>`).join("")}</tbody></table></div>`;
        $("#drxCompactList").querySelectorAll("input").forEach((input) => input.addEventListener("change", () => {
            if (input.checked) state.compactPick.add(input.value);
            else state.compactPick.delete(input.value);
            $("#drxCompactBtn").disabled = !state.compactPick.size || Boolean(state.activeRunId);
        }));
        $("#drxCompactBtn").disabled = !state.compactPick.size || Boolean(state.activeRunId);
    }

    async function compactSelected() {
        const names = [...state.compactPick];
        if (!names.length) return;
        const confirmed = await confirmDanger({
            title: "Compact collections",
            intro: `<p>Compacting <b>${esc(names.join(", "))}</b>. No data is deleted; the collection files and their indexes are rebuilt and free space goes back to the disk. The database stays usable but will be slower while it runs (minutes per GB).</p>`,
            word: "COMPACT",
            buttonLabel: "Compact",
        });
        if (!confirmed) return;
        try {
            const run = await api("/runs", { method: "POST", body: { kind: "compact", mode: "execute", collections: names, password: confirmed.password, confirmText: confirmed.confirmText } });
            state.compactPick.clear();
            watchRun(run._id);
            toast("Compaction started.");
        } catch (error) {
            toast(error.message, true);
        }
    }

    async function ensureIndexes() {
        try {
            const run = await api("/runs", { method: "POST", body: { kind: "indexes", mode: "execute" } });
            watchRun(run._id);
        } catch (error) {
            toast(error.message, true);
        }
    }

    async function loadIndexReport() {
        $("#drxMissingIdx").innerHTML = `<div class="drx-muted"><i class="fas fa-circle-notch fa-spin"></i> Loading index report…</div>`;
        try {
            state.indexReport = await api("/indexes", { silent: true });
            renderIndexReport();
        } catch (error) {
            $("#drxMissingIdx").innerHTML = `<div class="drx-note is-danger">${esc(error.message)}</div>`;
        }
    }

    function renderIndexReport() {
        const r = state.indexReport;
        if (!r) return;
        $("#drxMissingIdx").innerHTML = r.missing.length
            ? `<div class="drx-note is-warning">Missing: ${r.missing.map((m) => `<code>${esc(m.collection)} ${esc(JSON.stringify(m.key))}</code>`).join(", ")}</div>`
            : `<div class="drx-note"><span class="drx-status is-good"><i class="fas fa-circle-check"></i> All required indexes exist.</span></div>`;
        const redundant = [];
        r.collections.forEach((c) => c.indexes.forEach((ix) => {
            if (ix.redundantOf) redundant.push({ collection: c.collection, ...ix });
        }));
        $("#drxRedundantIdx").innerHTML = redundant.length ? `<div class="drx-table-wrap"><table class="drx-table"><thead><tr><th>Collection</th><th>Index</th><th>Covered by</th><th class="num">Size</th><th class="num">Uses*</th><th></th></tr></thead><tbody>${redundant.map((ix) => `<tr>
            <td>${esc(ix.collection)}</td><td><code>${esc(JSON.stringify(ix.key))}</code></td><td>${esc(ix.redundantOf)}</td>
            <td class="num">${esc(bytes(ix.size))}</td><td class="num">${ix.ops === null ? "-" : esc(num(ix.ops))}</td>
            <td>${ix.droppable ? `<button class="drx-btn drx-btn-outline drx-btn-sm" data-drop="${esc(ix.name)}" data-col="${esc(ix.collection)}" type="button">Drop…</button>` : `<span class="drx-muted">${ix.inSchema ? "defined in code" : "protected"}</span>`}</td>
        </tr>`).join("")}</tbody></table></div><div class="drx-muted" style="margin-top:6px">* uses since the database server last restarted.</div>` : `<div class="drx-muted">No redundant indexes.</div>`;
        $("#drxRedundantIdx").querySelectorAll("[data-drop]").forEach((btn) => btn.addEventListener("click", () => dropIndex(btn.getAttribute("data-col"), btn.getAttribute("data-drop"))));
        $("#drxAllIdx").innerHTML = r.collections.filter((c) => c.indexes.length > 1).map((c) => `<div class="drx-section-title">${esc(c.collection)} <span class="drx-muted">· ${esc(num(c.count))} docs · indexes ${esc(bytes(c.totalIndexSize))}</span></div>
            <div class="drx-table-wrap"><table class="drx-table"><thead><tr><th>Name</th><th>Keys</th><th class="num">Size</th><th class="num">Uses*</th><th>Flags</th></tr></thead><tbody>${c.indexes.map((ix) => `<tr><td>${esc(ix.name)}</td><td><code>${esc(JSON.stringify(ix.key))}</code></td><td class="num">${esc(bytes(ix.size))}</td><td class="num">${ix.ops === null ? "-" : esc(num(ix.ops))}</td><td>${[ix.unique ? "unique" : "", ix.ttl !== null ? "TTL" : "", ix.partial ? "partial" : "", ix.sparse ? "sparse" : "", ix.inSchema ? "in code" : "", ix.redundantOf ? "redundant" : ""].filter(Boolean).map((f) => pill(f === "redundant" ? "is-warning" : "", f)).join(" ")}</td></tr>`).join("")}</tbody></table></div>`).join("");
    }

    async function dropIndex(collection, name) {
        const confirmed = await confirmDanger({
            title: "Drop redundant index",
            intro: `<p>Drop <code>${esc(name)}</code> on <b>${esc(collection)}</b>? Queries keep using the longer index that starts with the same keys. No data is deleted.</p>`,
            word: "DROP",
            buttonLabel: "Drop index",
        });
        if (!confirmed) return;
        try {
            await api("/indexes/drop", { method: "POST", body: { collection, name, password: confirmed.password, confirmText: confirmed.confirmText } });
            toast(`Index ${name} dropped.`);
            loadIndexReport();
        } catch (error) {
            toast(error.message, true);
        }
    }

    /* ------------------------------------------------------------ history */

    async function loadHistory() {
        const kind = $("#drxHistKind").value;
        const mode = $("#drxHistMode").value;
        const params = new URLSearchParams({ page: String(state.histPage), limit: "20" });
        if (kind) params.set("kind", kind);
        if (mode) params.set("mode", mode);
        try {
            const data = await api(`/runs?${params.toString()}`, { silent: true });
            state.histTotal = data.total;
            const items = data.items || [];
            $("#drxHistory").innerHTML = items.length ? `<table class="drx-table"><thead><tr><th>Started</th><th>Type</th><th>Mode</th><th>Status</th><th>By</th><th>Result</th><th class="num">Duration</th></tr></thead><tbody>${items.map((r) => `<tr class="is-clickable" data-run="${esc(r._id)}">
                <td>${esc(dateTime(r.startedAt))}</td><td>${esc(KIND_LABEL[r.kind] || r.kind)}</td>
                <td>${r.mode === "preview" ? pill("is-info", "preview") : pill("", r.kind === "analyze" || r.kind === "indexes" ? "run" : "delete")}${r.trigger === "auto" ? ` ${pill("", "auto")}` : ""}</td>
                <td>${statusPill(r.status)}</td><td>${esc(r.startedBy?.name || "-")}</td><td>${esc(runResultText(r))}</td><td class="num">${esc(duration(r.startedAt, r.finishedAt))}</td>
            </tr>`).join("")}</tbody></table>` : `<div class="drx-empty">No cleanup has run yet.</div>`;
            $("#drxHistory").querySelectorAll("[data-run]").forEach((row) => row.addEventListener("click", () => openRun(row.getAttribute("data-run"))));
            const pages = Math.max(1, Math.ceil(state.histTotal / 20));
            $("#drxHistInfo").textContent = `Page ${state.histPage} of ${pages} · ${num(state.histTotal)} run(s)`;
            $("#drxHistPrev").disabled = state.histPage <= 1;
            $("#drxHistNext").disabled = state.histPage >= pages;
        } catch (error) {
            $("#drxHistory").innerHTML = `<div class="drx-empty">${esc(error.message)}</div>`;
        }
    }

    async function openRun(runId) {
        if (!runId) return;
        try {
            const detail = await api(`/runs/${encodeURIComponent(runId)}`);
            openModal({ title: `${KIND_LABEL[detail.run.kind] || detail.run.kind} - details`, body: renderRunResult(detail.run, detail.children || []), buttons: [] });
            $("#drxModalBody").querySelectorAll("tr[data-run]").forEach((row) => {
                const id = row.getAttribute("data-run");
                if (id) row.addEventListener("click", () => openRun(id));
            });
        } catch (error) {
            toast(error.message, true);
        }
    }

    /* --------------------------------------------------------------- tabs */

    const activeTab = () => $(".drx-tab.is-active")?.getAttribute("data-tab") || "overview";

    function switchTab(tab) {
        $$(".drx-tab").forEach((b) => b.classList.toggle("is-active", b.getAttribute("data-tab") === tab));
        $$(".drx-panel").forEach((p) => p.classList.toggle("is-active", p.getAttribute("data-panel") === tab));
        hideTip();
        if (tab === "history") loadHistory();
        if (tab === "speed" && !state.indexReport) loadIndexReport();
        if (tab === "cleanup") updateExecuteState();
    }

    /* ------------------------------------------------------------- wiring */

    $$(".drx-tab").forEach((b) => b.addEventListener("click", () => switchTab(b.getAttribute("data-tab"))));
    $("#drxRefresh").addEventListener("click", () => {
        loadOverview({ fresh: true });
        if (activeTab() === "history") loadHistory();
        if (activeTab() === "speed") loadIndexReport();
    });
    $("#drxBannerStop").addEventListener("click", stopActiveRun);
    $$("#drxKindChoices input[name=drxKind]").forEach((input) => input.addEventListener("change", () => setKind(input.value)));
    $$("input[name=drxTenantMode]").forEach((input) => input.addEventListener("change", () => {
        state.tenantMode = input.value;
        $("#drxTenantBox").classList.toggle("is-open", input.value === "some");
        updateExecuteState();
    }));
    $("#drxTenantSearch").addEventListener("input", renderTenantPicker);
    $("#drxTenantNone").addEventListener("click", () => {
        state.selectedTenants.clear();
        renderTenantPicker();
        updateExecuteState();
    });
    ["#drxActMonths", "#drxActMax"].forEach((id) => $(id).addEventListener("input", updateExecuteState));
    $("#drxPreviewBtn").addEventListener("click", startPreview);
    $("#drxExecuteBtn").addEventListener("click", startExecute);
    $("#drxAnalyze").addEventListener("click", async () => {
        try {
            const run = await api("/runs", { method: "POST", body: { kind: "analyze", mode: "execute" } });
            watchRun(run._id);
            toast("Storage analysis started.");
        } catch (error) {
            toast(error.message, true);
        }
    });
    $("#drxAutoEnabled").addEventListener("change", () => {
        state.autoDirty = true;
        $("#drxAutoState").textContent = $("#drxAutoEnabled").checked ? "On (not saved)" : "Off (not saved)";
    });
    $$("[data-panel=auto] input").forEach((input) => input.addEventListener("change", () => {
        state.autoDirty = true;
    }));
    $("#drxSaveAuto").addEventListener("click", saveAuto);
    $("#drxRunAutoNow").addEventListener("click", runAutoNow);
    $("#drxEnsureIdx").addEventListener("click", ensureIndexes);
    $("#drxCompactBtn").addEventListener("click", compactSelected);
    $("#drxHistKind").addEventListener("change", () => {
        state.histPage = 1;
        loadHistory();
    });
    $("#drxHistMode").addEventListener("change", () => {
        state.histPage = 1;
        loadHistory();
    });
    $("#drxHistPrev").addEventListener("click", () => {
        state.histPage = Math.max(1, state.histPage - 1);
        loadHistory();
    });
    $("#drxHistNext").addEventListener("click", () => {
        state.histPage += 1;
        loadHistory();
    });
    $("#drxModal").addEventListener("click", (e) => {
        if (e.target === $("#drxModal") || e.target.closest("[data-drx-close]")) closeModal();
    });
    const onKey = (e) => {
        if (e.key === "Escape" && $("#drxModal")?.classList.contains("is-open")) closeModal();
    };
    document.addEventListener("keydown", onKey);
    const onScroll = () => hideTip();
    window.addEventListener("scroll", onScroll, true);

    window.cleanupCurrentPage = function cleanupDataRetentionPage() {
        state.destroyed = true;
        clearTimeout(state.pollTimer);
        clearTimeout(toastTimer);
        document.removeEventListener("keydown", onKey);
        window.removeEventListener("scroll", onScroll, true);
        hideTip();
    };

    // The overview runs a few aggregations; show the page after at most 1.5 s
    // and let the numbers fill in when they arrive.
    const loaded = loadOverview().then(() => {
        if (!state.destroyed) setKind("bookings");
    }).catch(() => {});
    window.subpageReady = Promise.race([loaded, new Promise((resolve) => setTimeout(resolve, 1500))]);
})();

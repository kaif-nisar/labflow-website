/**
 * Super Admin -> User management
 * Talks to /api/v1/super-users. Every value from the server is escaped before
 * it is put into the page.
 */
(function () {
    "use strict";

    const API = "/api/v1/super-users";
    // The shell stages the next page in a hidden box (and may show an inert
    // snapshot copy meanwhile): bind to the staged copy, never the snapshot.
    const root = document.querySelector("#lf-sa-staging-content .umx-app")
        || Array.from(document.querySelectorAll(".umx-app")).find((el) => !el.closest("[data-lf-snapshot]"));
    if (!root) return;

    const $ = (sel) => root.querySelector(sel);
    const $$ = (sel) => Array.from(root.querySelectorAll(sel));

    const ROLE_LABEL = { admin: "Admin", superFranchisee: "Super franchisee", franchisee: "Franchisee", subFranchisee: "Sub franchisee", staff: "Staff", superAdmin: "Super Admin" };
    const ACTION = {
        update: ["Edited", "fa-pen", "is-info"],
        password: ["Password changed", "fa-key", "is-warn"],
        signOut: ["Signed out", "fa-right-from-bracket", ""],
        wallet: ["Wallet", "fa-wallet", "is-info"],
        activate: ["Activated", "fa-circle-check", "is-good"],
        deactivate: ["Deactivated", "fa-circle-pause", "is-bad"],
        delete: ["Deleted", "fa-trash-can", "is-bad"],
        restore: ["Restored", "fa-arrow-rotate-left", "is-good"],
    };
    const HIDDEN_KEYS = ["_id", "__v", "createdAt", "updatedAt", "password", "refreshToken", "refreshTokenHashes", "active_sessions", "activities", "bookingLedger", "commissionLedger", "withdrawalRequests", "upiScreenshots", "resetPasswordToken", "resetPasswordExpires"];
    const TENANT_KEYS = ["name", "code", "modelType", "status", "subscriptionPlan", "planCatalog", "deviceRestriction", "branding"];

    const state = {
        meta: null,
        rows: [],
        total: 0,
        stats: null,
        page: 1,
        limit: 25,
        f: { search: "", role: "", status: "", tenantId: "", model: "", plan: "", layer: "", from: "", to: "", parentId: "", parentLabel: "", sort: "newest" },
        selected: new Map(),
        listSeq: 0,
        listAbort: null,
        listError: "",
        d: null,
        menuUserId: null,
        lastFocus: null,
        destroyed: false,
        searchTimer: null,
        pickerTimer: null,
    };

    /* ------------------------------------------------------------ helpers */

    const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
    const num = (value) => (Number(value) || 0).toLocaleString("en-IN");
    const money = (value) => `₹${(Number(value) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
    const validDate = (value) => {
        if (value === null || value === undefined || value === "") return null;
        const d = new Date(value);
        return Number.isFinite(d.getTime()) ? d : null;
    };
    const dateOnly = (value) => validDate(value)?.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) || "—";
    const dateTime = (value) => validDate(value)?.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) || "—";
    const daysLeft = (value) => {
        const d = validDate(value);
        return d ? Math.ceil((d.getTime() - Date.now()) / 86400000) : null;
    };
    function ago(value) {
        const d = validDate(value);
        if (!d) return "Never";
        const s = (Date.now() - d.getTime()) / 1000;
        if (s < 60) return "Just now";
        if (s < 3600) return `${Math.floor(s / 60)} min ago`;
        if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
        if (s < 86400 * 30) return `${Math.floor(s / 86400)} d ago`;
        return dateOnly(d);
    }
    const roleLabel = (role) => ROLE_LABEL[role] || role || "No role";
    const modelLabel = (m) => (m ? String(m).replace(/^(\d)layer$/, "$1 layer") : "—");
    // "quaterly" is the stored value (kept as is); only the label is spelled right
    const PLAN_LABEL = { monthly: "Monthly", quaterly: "Quarterly", quarterly: "Quarterly", halfyearly: "Half-yearly", yearly: "Yearly" };
    const planLabel = (p) => (p ? PLAN_LABEL[p] || String(p).charAt(0).toUpperCase() + String(p).slice(1) : "");
    // Replace markup only when it really changed. Re-rendering a button between
    // mousedown and mouseup (e.g. on the blur that the click itself causes)
    // swallows the click, so identical re-renders must leave the DOM alone.
    function setHtml(el, html) {
        if (!el || el.__umxHtml === html) return;
        el.__umxHtml = html;
        el.innerHTML = html;
    }
    const nameOf = (u) => u?.fullName || u?.username || u?.email || "Unnamed user";
    function initials(u) {
        const parts = String(nameOf(u)).trim().split(/\s+/);
        return ((parts[0]?.[0] || "") + (parts[1]?.[0] || "")).toUpperCase() || "?";
    }
    function hue(id) {
        // FNV-1a: ids created together differ only in their last characters,
        // so a plain rolling sum would give them all the same colour
        let h = 2166136261;
        for (const c of String(id || "")) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
        return (h >>> 0) % 360;
    }
    const isOnline = (u) => {
        const d = validDate(u?.lastSeen);
        return Boolean(d && Date.now() - d.getTime() < 15 * 60 * 1000);
    };
    function phone(value) {
        const text = String(value ?? "").trim();
        return /^\d{10}$/.test(text) ? `${text.slice(0, 5)} ${text.slice(5)}` : text;
    }
    const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
    const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
    const getPath = (obj, path) => String(path).split(".").reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
    function setPath(obj, path, value) {
        const keys = String(path).split(".");
        let cur = obj;
        keys.slice(0, -1).forEach((key) => {
            if (!isPlainObject(cur[key])) cur[key] = {};
            cur = cur[key];
        });
        cur[keys[keys.length - 1]] = value;
    }
    const norm = (v) => (v === undefined || v === null ? null : v);
    const same = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));
    const pill = (cls, text, icon = "") => `<span class="umx-pill ${cls}">${icon ? `<i class="fa-solid ${icon}"></i>` : ""}${esc(text)}</span>`;
    const avatar = (u, lg = false) => `<span class="umx-avatar ${lg ? "is-lg" : ""}" style="--h:${hue(u?._id)}" aria-hidden="true">${esc(initials(u))}${isOnline(u) ? '<i class="umx-online" title="Online now"></i>' : ""}</span>`;

    /** Field-level changes between two objects (arrays and scalars are leaves). */
    function diffChanges(before, after, prefix = "", out = []) {
        const keys = new Set([...Object.keys(before || {}), ...Object.keys(after || {})]);
        keys.forEach((key) => {
            const path = prefix ? `${prefix}.${key}` : key;
            const a = before ? before[key] : undefined;
            const b = after ? after[key] : undefined;
            if (isPlainObject(b) && (a == null || isPlainObject(a))) {
                diffChanges(a || {}, b, path, out);
            } else if (isPlainObject(a) && b == null) {
                out.push({ path, unset: true });
            } else if (!same(a, b)) {
                out.push(b === null || b === undefined ? { path, unset: true } : { path, value: b });
            }
        });
        return out;
    }

    async function api(path, { method = "GET", body, signal } = {}) {
        const response = await fetch(API + path, {
            method,
            credentials: "same-origin",
            headers: { Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
            body: body ? JSON.stringify(body) : undefined,
            signal,
            __topLoaderSilent: true,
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
            error.data = data;
            throw error;
        }
        return data.data;
    }

    let toastTimer = null;
    function toast(message, isError = false) {
        const el = $("#umxToast");
        el.textContent = message;
        el.classList.toggle("is-error", Boolean(isError));
        el.classList.add("is-on");
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => el.classList.remove("is-on"), isError ? 6500 : 3500);
    }

    async function copyText(text) {
        try {
            await navigator.clipboard.writeText(text);
        } catch {
            const area = document.createElement("textarea");
            area.value = text;
            area.style.position = "fixed";
            area.style.opacity = "0";
            document.body.appendChild(area);
            area.select();
            try { document.execCommand("copy"); } catch { /* ignore */ }
            area.remove();
        }
    }

    function generatePassword() {
        const letters = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ";
        const digits = "23456789";
        const symbols = "@#$%";
        const pick = (set) => set[crypto.getRandomValues(new Uint32Array(1))[0] % set.length];
        const chars = [pick(digits), pick(digits), pick(symbols)];
        while (chars.length < 10) chars.push(pick(letters));
        for (let i = chars.length - 1; i > 0; i -= 1) {
            const j = crypto.getRandomValues(new Uint32Array(1))[0] % (i + 1);
            [chars[i], chars[j]] = [chars[j], chars[i]];
        }
        return chars.join("");
    }

    /* -------------------------------------------------------------- dialog */

    let dialogState = null;
    function dialog({ title, body, actions = [], wide = false, init = null }) {
        if (dialogState) closeDialog(null);
        // fresh body/footer nodes: listeners that an earlier dialog's init()
        // attached must not fire inside this one
        ["#umxDialogBody", "#umxDialogFoot"].forEach((sel) => {
            const old = $(sel);
            old.replaceWith(old.cloneNode(false));
        });
        return new Promise((resolve) => {
            $("#umxDialogTitle").textContent = title;
            $("#umxDialog").classList.toggle("is-wide", Boolean(wide));
            $("#umxDialogBody").innerHTML = `${body}<div class="umx-note is-bad" data-dialog-error hidden></div>`;
            $("#umxDialogFoot").innerHTML = actions.map((a, i) => `<button type="button" class="umx-btn ${a.kind ? `umx-btn-${a.kind}` : ""}" data-dialog-action="${i}" ${a.disabled ? "disabled" : ""}>${a.icon ? `<i class="fa-solid ${a.icon}"></i>` : ""}<span>${esc(a.label)}</span></button>`).join("");
            $("#umxDialogFoot").hidden = !actions.length;
            dialogState = { actions, resolve, busy: false, prevFocus: document.activeElement };
            $("#umxDialogWrap").classList.add("is-open");
            if (init) init($("#umxDialogBody"), $("#umxDialogFoot"));
            const focusEl = $("#umxDialogBody input:not([type=checkbox]), #umxDialogBody select, #umxDialogBody textarea") || $("#umxDialogFoot .umx-btn-primary, #umxDialogFoot .umx-btn-danger") || $("#umxDialogFoot button");
            setTimeout(() => focusEl?.focus(), 30);
        });
    }
    function dialogError(message) {
        const el = $("#umxDialogBody [data-dialog-error]");
        if (!el) return;
        el.textContent = message || "";
        el.hidden = !message;
    }
    function closeDialog(result = null) {
        if (!dialogState) return;
        const { resolve, prevFocus } = dialogState;
        dialogState = null;
        $("#umxDialogWrap").classList.remove("is-open");
        $("#umxDialogBody").innerHTML = "";
        resolve(result);
        if (prevFocus && typeof prevFocus.focus === "function" && document.contains(prevFocus)) prevFocus.focus();
    }
    async function runDialogAction(index) {
        if (!dialogState || dialogState.busy) return;
        const action = dialogState.actions[index];
        if (!action) return;
        if (!action.run) {
            closeDialog(action.value === undefined ? null : action.value);
            return;
        }
        const buttons = $$("#umxDialogFoot button");
        dialogState.busy = true;
        buttons.forEach((b) => { b.disabled = true; });
        const btn = buttons[index];
        const label = btn?.innerHTML;
        if (btn) btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i><span>${esc(action.busyLabel || "Working…")}</span>`;
        dialogError("");
        try {
            const result = await action.run($("#umxDialogBody"));
            if (result === false) throw Object.assign(new Error(""), { silent: true });
            closeDialog(result === undefined ? true : result);
        } catch (error) {
            if (!dialogState) return;
            dialogState.busy = false;
            buttons.forEach((b, i) => { b.disabled = Boolean(dialogState.actions[i]?.disabled); });
            if (btn) btn.innerHTML = label;
            if (!error.silent) dialogError(error.message);
        }
    }

    /* ---------------------------------------------------------------- menu */

    function closeMenu() {
        $("#umxMenu").classList.remove("is-open");
        state.menuUserId = null;
    }
    function openMenu(user, anchor) {
        if (state.menuUserId === String(user._id)) {
            closeMenu();
            return;
        }
        const active = user.isActive !== false;
        const me = state.meta?.me || {};
        const menu = $("#umxMenu");
        menu.innerHTML = [
            modelIdOf(user) ? `<button type="button" data-act="model"><i class="fa-solid fa-cube"></i>Edit model &amp; subscription</button>` : "",
            `<button type="button" data-act="edit"><i class="fa-solid fa-pen"></i>Edit all details</button>`,
            `<button type="button" data-act="password"><i class="fa-solid fa-key"></i>Set new password</button>`,
            `<button type="button" data-act="signOut"><i class="fa-solid fa-right-from-bracket"></i>Sign out of all devices${user.sessions ? ` (${num(user.sessions)})` : ""}</button>`,
            `<button type="button" data-act="${active ? "deactivate" : "activate"}"><i class="fa-solid ${active ? "fa-circle-pause" : "fa-circle-check"}"></i>${active ? "Deactivate account" : "Activate account"}</button>`,
            `<button type="button" data-act="wallet"><i class="fa-solid fa-wallet"></i>Add / deduct wallet</button>`,
            `<button type="button" data-act="children"><i class="fa-solid fa-sitemap"></i>Show users under this user</button>`,
            `<button type="button" data-act="copy"><i class="fa-regular fa-copy"></i>Copy user ID</button>`,
            `<hr>`,
            `<button type="button" data-act="delete" class="is-danger" ${me.isOwner ? "" : "title=\"Only the Super Admin account can delete\""}><i class="fa-solid fa-trash-can"></i>Delete user…</button>`,
        ].join("");
        state.menuUserId = String(user._id);
        state.menuOpenedAt = Date.now();
        menu.classList.add("is-open");
        const rect = anchor.getBoundingClientRect();
        const mw = menu.offsetWidth;
        const mh = menu.offsetHeight;
        let left = Math.min(window.innerWidth - mw - 8, Math.max(8, rect.right - mw));
        let top = rect.bottom + 4;
        if (top + mh > window.innerHeight - 8) top = Math.max(8, rect.top - mh - 4);
        menu.style.left = `${left}px`;
        menu.style.top = `${top}px`;
        menu.querySelector("button")?.focus();
    }
    /* ------------------------------------------------- edit model page link */

    // A user's "model" is their lab (tenant). The separate Edit model page
    // (pages/editModel) edits the lab, its owner and the subscription and finds
    // the lab from ?modelId=<tenant id>.
    const modelIdOf = (u) => (u && !u.tenantMissing && u.tenant?._id ? String(u.tenant._id) : "");
    const modelBtn = (u, cls = "umx-btn-sm") => {
        const tenantId = modelIdOf(u);
        if (!tenantId) return "";
        const lab = u.tenant?.name || "this lab";
        return `<button type="button" class="umx-btn ${cls} umx-model-btn" data-edit-model="${esc(tenantId)}" title="Edit the model &amp; subscription of ${esc(lab)}" aria-label="Edit model of ${esc(lab)}"><i class="fa-solid fa-cube"></i> Edit model</button>`;
    };
    async function openModelEditor(tenantId, trigger = null) {
        closeMenu();
        if (!tenantId) {
            toast("This user has no lab, so there is no model to edit.", true);
            return;
        }
        if (state.d && pendingCount() > 0) {
            const ok = await dialog({
                title: "Discard unsaved changes?",
                body: `<p>You have ${num(pendingCount())} unsaved change${pendingCount() === 1 ? "" : "s"} for this user. Opening the Edit model page will discard them.</p>`,
                actions: [{ label: "Keep editing" }, { label: "Discard and open", kind: "danger", value: true }],
            });
            if (!ok) return;
        }
        if (state.d) await closeDrawer(true);
        if (state.destroyed) return;
        if (typeof window.loadPage === "function") {
            window.loadPage("editModel", null, null, null, null, true, { queryParams: { modelId: tenantId }, triggerEl: trigger });
            return;
        }
        window.location.href = `superAdmin.html?page=editModel&modelId=${encodeURIComponent(tenantId)}`;
    }

    function runUserAction(act, user) {
        closeMenu();
        if (act === "model") return openModelEditor(modelIdOf(user));
        if (act === "edit") return openDrawer(String(user._id));
        if (act === "password") return passwordDialog(user);
        if (act === "signOut") return signOutDialog(user);
        if (act === "activate") return setActive(user, true);
        if (act === "deactivate") return setActive(user, false);
        if (act === "wallet") return walletDialog(user);
        if (act === "children") return showChildren(user);
        if (act === "copy") return copyText(String(user._id)).then(() => toast("User ID copied"));
        if (act === "delete") return deleteDialog(user);
        return null;
    }

    /* ---------------------------------------------------------------- list */

    function queryString(extra = {}, { paging = true } = {}) {
        const params = new URLSearchParams();
        Object.entries(state.f).forEach(([key, value]) => {
            if (value && key !== "parentLabel") params.set(key, value);
        });
        if (paging) {
            params.set("page", String(state.page));
            params.set("limit", String(state.limit));
        }
        Object.entries(extra).forEach(([key, value]) => params.set(key, value));
        return params.toString();
    }

    async function loadList({ stats = false } = {}) {
        const seq = ++state.listSeq;
        if (state.listAbort) state.listAbort.abort();
        const controller = typeof AbortController === "function" ? new AbortController() : null;
        state.listAbort = controller;
        if (!state.rows.length) renderSkeleton();
        else $(".umx-table-wrap").style.opacity = ".55";
        try {
            const data = await api(`/?${queryString(stats ? { stats: "1" } : {})}`, { signal: controller?.signal });
            if (seq !== state.listSeq || state.destroyed) return;
            if (!data.rows.length && data.total && state.page > 1) {
                state.page = Math.max(1, Math.ceil(data.total / state.limit));
                loadList({ stats });
                return;
            }
            state.rows = data.rows;
            state.total = data.total;
            state.listError = "";
            if (data.stats) state.stats = data.stats;
            renderList();
        } catch (error) {
            if (error?.name === "AbortError" || seq !== state.listSeq || state.destroyed) return;
            state.listError = error.message;
            state.rows = [];
            renderList();
        } finally {
            if (seq === state.listSeq) $(".umx-table-wrap").style.opacity = "";
        }
    }

    function reload({ stats = true, resetPage = false } = {}) {
        if (resetPage) state.page = 1;
        return loadList({ stats });
    }

    function renderSkeleton() {
        const cell = (w) => `<div class="umx-skel" style="width:${w}"></div>`;
        $("#umxRows").innerHTML = Array.from({ length: 8 }, () => `<tr><td class="c-check"></td><td><div class="umx-user"><span class="umx-avatar" style="background:#eef2f7"></span><div style="flex:1;display:grid;gap:6px">${cell("60%")}${cell("80%")}</div></div></td><td class="c-role">${cell("70%")}</td><td>${cell("80%")}</td><td class="c-phone">${cell("70%")}</td><td>${cell("60%")}</td><td class="c-wallet">${cell("50%")}</td><td class="c-seen">${cell("60%")}</td><td>${cell("34px")}</td><td></td></tr>`).join("");
        $("#umxCards").innerHTML = Array.from({ length: 4 }, () => `<div class="umx-card">${cell("50%")}${cell("90%")}${cell("70%")}</div>`).join("");
        $("#umxCount").textContent = "Loading users…";
    }

    function renderStats() {
        const s = state.stats;
        if (!s) {
            $("#umxStats").innerHTML = Array.from({ length: 6 }, () => `<span class="umx-chip is-static"><span class="umx-skel" style="width:70px"></span></span>`).join("");
            return;
        }
        const chip = (status, dot, value, label, title) => `<button type="button" class="umx-chip ${state.f.status === status ? "is-on" : ""}" data-status-chip="${status}" title="${esc(title)}"><span class="umx-dot ${dot}"></span><b>${num(value)}</b>${esc(label)}</button>`;
        $("#umxStats").innerHTML = [
            chip("", "is-info", s.total, "users", "Show every user"),
            chip("active", "is-good", s.active, "active", "Accounts that can sign in"),
            chip("inactive", "", s.inactive, "inactive", "Deactivated accounts"),
            chip("online", "is-good", s.online, "online now", "Active in the last 15 minutes"),
            chip("expiring", "is-warn", s.expiring, "expiring in 7 days", "Own subscription ends within 7 days (staff excluded)"),
            chip("expired", "is-bad", s.expired, "expired", "Own subscription has ended (staff excluded)"),
            chip("never", "", s.never, "never signed in", "No sign-in recorded"),
            `<span class="umx-chip is-static" title="Labs (tenants)"><i class="fa-solid fa-building umx-faint"></i><b>${num(s.tenants)}</b>labs</span>`,
        ].join("");
    }

    function userCell(u) {
        return `<div class="umx-user">${avatar(u)}<div style="min-width:0"><b>${esc(nameOf(u))}</b><small>@${esc(u.username || "—")} · ${esc(u.email || "no email")}</small></div></div>`;
    }
    function roleCell(u) {
        const subs = [];
        if (u.isTenantAdmin) subs.push("Lab owner");
        if (u.parent) subs.push(`under ${esc(nameOf(u.parent))}`);
        return `<span class="umx-role">${esc(roleLabel(u.role))}</span>${subs.length ? `<span class="umx-cell-sub umx-cap">${subs.join(" · ")}</span>` : ""}`;
    }
    function labCell(u) {
        if (u.tenantMissing) return pill("is-bad", "Lab missing", "fa-triangle-exclamation");
        if (!u.tenant) return '<span class="umx-faint">No lab</span>';
        return `<button type="button" class="umx-lab-link" data-lab="${esc(u.tenant._id)}" title="Show only this lab">${esc(u.tenant.name || "Unnamed lab")}</button><span class="umx-cell-sub">${esc(u.tenant.code || "")} · ${esc(modelLabel(u.tenant.modelType))}${u.tenant.status && u.tenant.status !== "active" ? ` · ${esc(u.tenant.status)}` : ""}</span>`;
    }
    function subCell(u) {
        if (u.role === "staff") {
            const t = u.tenant;
            if (!t) return '<span class="umx-faint">—</span>';
            const n = daysLeft(t.end);
            const state2 = t.active === false ? pill("is-bad", "Lab plan off") : n === null ? pill("", "Lab plan") : n < 0 ? pill("is-bad", "Lab expired") : n <= 7 ? pill("is-warn", `Lab: ${n} d left`) : pill("is-good", "Lab active");
            return `${state2}<span class="umx-cell-sub">Follows the lab${t.end ? ` · ${esc(dateOnly(t.end))}` : ""}</span>`;
        }
        const n = daysLeft(u.end);
        // the layer is only worth repeating when it differs from the lab's model
        const layer = u.subscription?.planLayer && u.subscription.planLayer !== u.tenant?.modelType ? modelLabel(u.subscription.planLayer) : "";
        const planLine = [planLabel(u.subscription?.plan), layer].filter(Boolean).join(" · ");
        let status;
        if (n === null) status = pill("", "No plan");
        else if (n < 0) status = pill("is-bad", "Expired");
        else if (u.subscription?.isActive === false) status = pill("is-bad", "Plan off");
        else if (n <= 7) status = pill("is-warn", `${n} day${n === 1 ? "" : "s"} left`);
        else status = pill("is-good", "Active");
        const when = n === null ? "" : n < 0 ? `ended ${dateOnly(u.end)}` : `till ${dateOnly(u.end)}`;
        return `${status}<span class="umx-cell-sub">${esc([when, planLine].filter(Boolean).join(" · "))}</span>`;
    }
    function seenCell(u) {
        if (isOnline(u)) return `${pill("is-good", "Online")}<span class="umx-cell-sub">${num(u.sessions)} device${u.sessions === 1 ? "" : "s"}</span>`;
        const seen = u.lastSeen || u.lastLogin;
        return `${esc(ago(seen))}${u.sessions ? `<span class="umx-cell-sub">${num(u.sessions)} device${u.sessions === 1 ? "" : "s"} signed in</span>` : ""}`;
    }
    const activeSwitch = (u) => `<label class="umx-switch" title="${u.isActive === false ? "Inactive - click to activate" : "Active - click to deactivate"}" data-stop><input type="checkbox" data-active="${esc(u._id)}" ${u.isActive === false ? "" : "checked"} aria-label="Account active"><span class="umx-track"></span></label>`;

    function rowHtml(u) {
        const id = String(u._id);
        const selected = state.selected.has(id);
        return `<tr data-id="${esc(id)}" class="${selected ? "is-selected" : ""} ${u.isActive === false ? "is-inactive" : ""}">
            <td class="c-check" data-stop><input type="checkbox" class="umx-check" data-check="${esc(id)}" ${selected ? "checked" : ""} aria-label="Select ${esc(nameOf(u))}"></td>
            <td>${userCell(u)}</td>
            <td class="c-role">${roleCell(u)}</td>
            <td>${labCell(u)}</td>
            <td class="c-phone umx-nowrap">${u.phoneNo ? esc(phone(u.phoneNo)) : '<span class="umx-faint">—</span>'}</td>
            <td>${subCell(u)}</td>
            <td class="c-wallet c-num">${money(u.bookingWallet)}${Number(u.commissionWallet) ? `<span class="umx-cell-sub">+${money(u.commissionWallet)} comm.</span>` : ""}</td>
            <td class="c-seen umx-nowrap">${seenCell(u)}</td>
            <td data-stop>${activeSwitch(u)}</td>
            <td class="c-actions" data-stop>${modelBtn(u)}<button type="button" class="umx-icon-btn" data-edit="${esc(id)}" title="Edit" aria-label="Edit ${esc(nameOf(u))}"><i class="fa-solid fa-pen"></i></button><button type="button" class="umx-icon-btn" data-menu="${esc(id)}" title="More actions" aria-haspopup="menu" aria-label="More actions for ${esc(nameOf(u))}"><i class="fa-solid fa-ellipsis-vertical"></i></button></td>
        </tr>`;
    }

    function cardHtml(u) {
        const id = String(u._id);
        const selected = state.selected.has(id);
        return `<article class="umx-card ${selected ? "is-selected" : ""}" data-id="${esc(id)}">
            <div class="umx-card-top">
                <input type="checkbox" class="umx-check" data-check="${esc(id)}" ${selected ? "checked" : ""} aria-label="Select ${esc(nameOf(u))}" data-stop>
                ${userCell(u)}
                <span data-stop>${activeSwitch(u)}</span>
            </div>
            <div class="umx-card-grid">
                <div><span class="umx-k">Role</span>${roleCell(u)}</div>
                <div><span class="umx-k">Lab</span>${labCell(u)}</div>
                <div><span class="umx-k">Subscription</span>${subCell(u)}</div>
                <div><span class="umx-k">Last active</span>${seenCell(u)}</div>
                <div><span class="umx-k">Phone</span>${u.phoneNo ? esc(phone(u.phoneNo)) : "—"}</div>
                <div><span class="umx-k">Wallet</span>${money(u.bookingWallet)}</div>
            </div>
            <div class="umx-card-actions" data-stop>
                <button type="button" class="umx-btn umx-btn-sm umx-btn-primary" data-edit="${esc(id)}"><i class="fa-solid fa-pen"></i> Edit</button>
                ${modelBtn(u)}
                <button type="button" class="umx-btn umx-btn-sm" data-quick="password" data-user="${esc(id)}"><i class="fa-solid fa-key"></i> Password</button>
                <button type="button" class="umx-btn umx-btn-sm" data-menu="${esc(id)}" aria-haspopup="menu"><i class="fa-solid fa-ellipsis"></i> More</button>
            </div>
        </article>`;
    }

    function renderPager() {
        const pages = Math.max(1, Math.ceil(state.total / state.limit));
        const from = state.total ? (state.page - 1) * state.limit + 1 : 0;
        const to = Math.min(state.total, state.page * state.limit);
        $("#umxPageInfo").textContent = state.total ? `Showing ${num(from)}-${num(to)} of ${num(state.total)}` : "";
        if (pages <= 1) {
            $("#umxPages").innerHTML = "";
            return;
        }
        const list = new Set([1, pages, state.page, state.page - 1, state.page + 1, state.page - 2, state.page + 2]);
        const nums = [...list].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);
        let html = `<button type="button" data-page="${state.page - 1}" ${state.page <= 1 ? "disabled" : ""} aria-label="Previous page"><i class="fa-solid fa-chevron-left"></i></button>`;
        let prev = 0;
        nums.forEach((n) => {
            if (n - prev > 1) html += '<span class="umx-faint">…</span>';
            html += `<button type="button" data-page="${n}" class="${n === state.page ? "is-on" : ""}" ${n === state.page ? 'aria-current="page"' : ""}>${num(n)}</button>`;
            prev = n;
        });
        html += `<button type="button" data-page="${state.page + 1}" ${state.page >= pages ? "disabled" : ""} aria-label="Next page"><i class="fa-solid fa-chevron-right"></i></button>`;
        $("#umxPages").innerHTML = html;
    }

    function renderTags() {
        const f = state.f;
        const tags = [];
        const tenantName = (id) => {
            const t = (state.meta?.tenants || []).find((x) => String(x._id) === String(id));
            return t ? t.name : "Selected lab";
        };
        if (f.search) tags.push(["search", `Search: ${f.search}`]);
        if (f.role) tags.push(["role", `Role: ${roleLabel(f.role)}`]);
        if (f.status) tags.push(["status", `Status: ${$("#umxStatus").selectedOptions[0]?.textContent || f.status}`]);
        if (f.tenantId) tags.push(["tenantId", `Lab: ${tenantName(f.tenantId)}`]);
        if (f.model) tags.push(["model", `Model: ${modelLabel(f.model)}`]);
        if (f.plan) tags.push(["plan", `Plan: ${planLabel(f.plan)}`]);
        if (f.layer) tags.push(["layer", `Layer: ${modelLabel(f.layer)}`]);
        if (f.from) tags.push(["from", `From ${dateOnly(f.from)}`]);
        if (f.to) tags.push(["to", `To ${dateOnly(f.to)}`]);
        if (f.parentId) tags.push(["parentId", `Under: ${f.parentLabel || "selected user"}`]);
        $("#umxTags").hidden = !tags.length;
        $("#umxTags").innerHTML = tags.map(([key, label]) => `<span class="umx-tag">${esc(label)}<button type="button" data-tag-remove="${key}" aria-label="Remove filter ${esc(label)}"><i class="fa-solid fa-xmark"></i></button></span>`).join("")
            + (tags.length > 1 ? `<button type="button" class="umx-link" data-tag-remove="*" style="font-size:12px">Clear all</button>` : "");
    }

    function renderSelection() {
        const n = state.selected.size;
        $("#umxBulk").hidden = !n;
        $("#umxBulkCount").textContent = `${num(n)} selected`;
        const ids = state.rows.map((r) => String(r._id));
        const all = ids.length > 0 && ids.every((id) => state.selected.has(id));
        const some = ids.some((id) => state.selected.has(id));
        [$("#umxSelectAll"), $("#umxSelectAllMobile")].forEach((box) => {
            box.checked = all;
            box.indeterminate = !all && some;
        });
    }

    function renderList() {
        renderStats();
        renderTags();
        if (state.listError) {
            const html = `<div class="umx-state"><i class="fa-solid fa-triangle-exclamation"></i><div>${esc(state.listError)}</div><button type="button" class="umx-btn" data-retry style="margin-top:10px"><i class="fa-solid fa-rotate-right"></i> Try again</button></div>`;
            $("#umxRows").innerHTML = `<tr><td colspan="10">${html}</td></tr>`;
            $("#umxCards").innerHTML = html;
            $("#umxCount").textContent = "Could not load users";
            $("#umxPageInfo").textContent = "";
            $("#umxPages").innerHTML = "";
            renderSelection();
            return;
        }
        if (!state.rows.length) {
            const filtered = Object.entries(state.f).some(([k, v]) => v && k !== "sort" && k !== "parentLabel");
            const html = `<div class="umx-state"><i class="fa-solid fa-users-slash"></i><div>${filtered ? "No user matches these filters." : "No users yet."}</div>${filtered ? '<button type="button" class="umx-btn" data-tag-remove="*" style="margin-top:10px">Clear filters</button>' : ""}</div>`;
            $("#umxRows").innerHTML = `<tr><td colspan="10">${html}</td></tr>`;
            $("#umxCards").innerHTML = html;
        } else {
            $("#umxRows").innerHTML = state.rows.map(rowHtml).join("");
            $("#umxCards").innerHTML = state.rows.map(cardHtml).join("");
        }
        $("#umxCount").innerHTML = `<b>${num(state.total)}</b> user${state.total === 1 ? "" : "s"}${Object.entries(state.f).some(([k, v]) => v && k !== "sort" && k !== "parentLabel") ? " match" : ""}`;
        renderPager();
        renderSelection();
    }

    const rowById = (id) => state.rows.find((r) => String(r._id) === String(id)) || null;

    /* -------------------------------------------------------------- filters */

    function fillSelect(sel, items, firstLabel, value) {
        sel.innerHTML = `<option value="">${esc(firstLabel)}</option>${items.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("")}`;
        sel.value = value || "";
    }
    function renderFilterOptions() {
        const m = state.meta;
        if (!m) return;
        fillSelect($("#umxRole"), m.roles.map((r) => [r, roleLabel(r)]), "All roles", state.f.role);
        fillSelect($("#umxLab"), m.tenants.map((t) => [t._id, `${t.name || "Unnamed"}${t.code ? ` (${t.code})` : ""}`]), "All labs", state.f.tenantId);
        fillSelect($("#umxModel"), [...m.modelTypes].sort().map((x) => [x, modelLabel(x)]), "All models", state.f.model);
        fillSelect($("#umxPlan"), m.plans.map((x) => [x, planLabel(x)]), "All plans", state.f.plan);
        fillSelect($("#umxLayer"), [...m.layers].sort().map((x) => [x, modelLabel(x)]), "All layers", state.f.layer);
    }
    function syncFilterInputs() {
        $("#umxSearch").value = state.f.search;
        $("#umxRole").value = state.f.role;
        $("#umxStatus").value = state.f.status;
        $("#umxLab").value = state.f.tenantId;
        $("#umxModel").value = state.f.model;
        $("#umxPlan").value = state.f.plan;
        $("#umxLayer").value = state.f.layer;
        $("#umxFrom").value = state.f.from;
        $("#umxTo").value = state.f.to;
        $("#umxSort").value = state.f.sort;
    }
    function setFilter(key, value) {
        state.f[key] = value || "";
        if (key === "parentId" && !value) state.f.parentLabel = "";
        syncFilterInputs();
        reload({ stats: false, resetPage: true });
    }
    function clearFilters() {
        Object.keys(state.f).forEach((k) => { if (k !== "sort") state.f[k] = ""; });
        syncFilterInputs();
        reload({ stats: false, resetPage: true });
    }

    async function loadMeta() {
        try {
            state.meta = await api("/meta");
            renderFilterOptions();
        } catch (error) {
            toast(`Could not load filters: ${error.message}`, true);
        }
    }

    /* ------------------------------------------------------- quick actions */

    async function refreshAfterChange(userId) {
        await loadList({ stats: true });
        if (state.d && String(state.d.id) === String(userId) && state.d.data) await loadDetail({ keepDraft: true });
    }

    async function setActive(user, active) {
        const name = nameOf(user);
        if (!active) {
            const ok = await dialog({
                title: "Deactivate account",
                body: `<p>Deactivate <b class="umx-cap">${esc(name)}</b> (@${esc(user.username)})? They will not be able to sign in until the account is activated again. Nothing is deleted.</p>`,
                actions: [{ label: "Cancel" }, { label: "Deactivate", kind: "danger", icon: "fa-circle-pause", busyLabel: "Deactivating…", run: () => api("/bulk", { method: "POST", body: { action: "deactivate", ids: [user._id] } }) }],
            });
            if (!ok) {
                renderList();
                return;
            }
        } else {
            try {
                await api("/bulk", { method: "POST", body: { action: "activate", ids: [user._id] } });
            } catch (error) {
                toast(error.message, true);
                renderList();
                return;
            }
        }
        toast(active ? `${name} activated` : `${name} deactivated`);
        await refreshAfterChange(user._id);
    }

    async function signOutDialog(user) {
        const devices = Number(user.sessions ?? state.d?.data?.extras?.sessions?.length ?? 0);
        const ok = await dialog({
            title: "Sign out of every device",
            body: `<p><b class="umx-cap">${esc(nameOf(user))}</b> is signed in on <b>${num(devices)}</b> device${devices === 1 ? "" : "s"}. They will have to sign in again everywhere.</p><div class="umx-help umx-muted">With the device limit switched off, a browser that is already open can keep working until its current login token expires.</div>`,
            actions: [{ label: "Cancel" }, { label: "Sign out everywhere", kind: "primary", icon: "fa-right-from-bracket", busyLabel: "Signing out…", run: () => api(`/${user._id}/sign-out`, { method: "POST", body: {} }) }],
        });
        if (ok) {
            toast("Signed out of every device");
            await refreshAfterChange(user._id);
        }
    }

    async function passwordDialog(user) {
        const ok = await dialog({
            title: "Set a new password",
            body: `<p>New password for <b class="umx-cap">${esc(nameOf(user))}</b> (@${esc(user.username)}). Share it with the user privately.</p>
                <div class="umx-field">
                    <label for="umxPw">New password</label>
                    <div class="umx-pw">
                        <input class="umx-input" id="umxPw" type="text" autocomplete="new-password" spellcheck="false" autocapitalize="off" maxlength="128">
                        <button type="button" class="umx-btn" data-pw-gen title="Generate a strong password"><i class="fa-solid fa-wand-magic-sparkles"></i></button>
                        <button type="button" class="umx-btn" data-pw-copy title="Copy"><i class="fa-regular fa-copy"></i></button>
                    </div>
                    <div class="umx-help">At least 6 characters, no space at the start or end. The old password stops working immediately.</div>
                </div>
                <label class="umx-check-row"><input type="checkbox" class="umx-check" id="umxPwSignOut" checked> <span>Sign the user out of every device now</span></label>`,
            init(body) {
                body.addEventListener("click", (e) => {
                    if (e.target.closest("[data-pw-gen]")) {
                        body.querySelector("#umxPw").value = generatePassword();
                        dialogError("");
                    }
                    if (e.target.closest("[data-pw-copy]")) {
                        const value = body.querySelector("#umxPw").value;
                        if (value) copyText(value).then(() => toast("Password copied"));
                    }
                });
                body.querySelector("#umxPw").addEventListener("keydown", (e) => {
                    if (e.key === "Enter") runDialogAction(1);
                });
            },
            actions: [
                { label: "Cancel" },
                {
                    label: "Save password",
                    kind: "primary",
                    icon: "fa-key",
                    busyLabel: "Saving…",
                    run: async (body) => {
                        const password = body.querySelector("#umxPw").value;
                        if (password.length < 6) throw new Error("The password must have at least 6 characters.");
                        if (password !== password.trim()) throw new Error("Remove the space at the start or end.");
                        await api(`/${user._id}/password`, { method: "POST", body: { password, signOut: body.querySelector("#umxPwSignOut").checked } });
                        return password;
                    },
                },
            ],
        });
        if (ok) {
            toast("Password changed");
            await refreshAfterChange(user._id);
        }
    }

    async function walletDialog(user, wallet = "bookingWallet") {
        const balances = { bookingWallet: user.bookingWallet, commissionWallet: user.commissionWallet };
        const ok = await dialog({
            title: "Add or deduct wallet money",
            body: `<p>For <b class="umx-cap">${esc(nameOf(user))}</b>. The entry is added to the user's wallet history with your reason.</p>
                <div class="umx-form">
                    <div class="umx-field"><label for="umxWWallet">Wallet</label><select class="umx-select" id="umxWWallet"><option value="bookingWallet">Booking wallet (${esc(money(balances.bookingWallet))})</option><option value="commissionWallet">Commission wallet (${esc(money(balances.commissionWallet))})</option></select></div>
                    <div class="umx-field"><label for="umxWType">Action</label><select class="umx-select" id="umxWType"><option value="credit">Add money (credit)</option><option value="debit">Deduct money (debit)</option></select></div>
                    <div class="umx-field"><label for="umxWAmount">Amount (₹)</label><input class="umx-input" id="umxWAmount" type="number" min="0.01" step="0.01" inputmode="decimal"></div>
                    <div class="umx-field"><label for="umxWNote">Reason</label><input class="umx-input" id="umxWNote" type="text" maxlength="300" placeholder="e.g. Cash received at office"></div>
                </div>`,
            init(body) {
                body.querySelector("#umxWWallet").value = wallet;
            },
            actions: [
                { label: "Cancel" },
                {
                    label: "Apply",
                    kind: "primary",
                    icon: "fa-wallet",
                    busyLabel: "Saving…",
                    run: (body) => api(`/${user._id}/wallet`, {
                        method: "POST",
                        body: {
                            wallet: body.querySelector("#umxWWallet").value,
                            type: body.querySelector("#umxWType").value,
                            amount: Number(body.querySelector("#umxWAmount").value),
                            note: body.querySelector("#umxWNote").value,
                        },
                    }),
                },
            ],
        });
        if (ok) {
            toast(`Wallet updated - new balance ${money(ok.balance)}`);
            await refreshAfterChange(user._id);
        }
    }

    function showChildren(user) {
        state.f = { ...state.f, search: "", role: "", status: "", tenantId: "", model: "", plan: "", layer: "", from: "", to: "", parentId: String(user._id), parentLabel: nameOf(user) };
        syncFilterInputs();
        closeDrawer(true);
        reload({ stats: false, resetPage: true });
    }

    async function deleteDialog(user) {
        const me = state.meta?.me || {};
        const pending = dialog({
            title: "Delete user",
            body: '<div class="umx-state" style="padding:20px"><i class="fa-solid fa-spinner fa-spin"></i>Checking what is linked to this user…</div>',
            actions: [{ label: "Close" }],
        });
        let check;
        try {
            check = await api(`/${user._id}/delete-check`);
        } catch (error) {
            closeDialog(null);
            toast(error.message, true);
            return;
        }
        await Promise.resolve();
        if (!dialogState) return;
        closeDialog(null);
        await pending;
        const name = nameOf(check.user);
        if (!me.isOwner) {
            await dialog({ title: "Delete user", body: `<div class="umx-note is-warn">Only the Super Admin account can delete users. You can deactivate <b class="umx-cap">${esc(name)}</b> instead.</div>`, actions: [{ label: "Close" }] });
            return;
        }
        if (check.blockers.length) {
            const result = await dialog({
                title: "This user cannot be deleted yet",
                body: `${check.blockers.map((b) => `<div class="umx-note is-bad"><i class="fa-solid fa-circle-xmark"></i> ${esc(b)}</div>`).join("")}<p class="umx-muted">Deactivating keeps everything and stops the user from signing in.</p>`,
                actions: [{ label: "Close" }, { label: "Show users under this user", icon: "fa-sitemap", value: "children" }, { label: "Deactivate instead", kind: "primary", icon: "fa-circle-pause", value: "deactivate" }],
            });
            if (result === "deactivate") await setActive({ ...user, ...check.user }, false);
            if (result === "children") showChildren({ ...user, ...check.user });
            return;
        }
        const ok = await dialog({
            title: "Delete user",
            body: `<p>Permanently delete <b class="umx-cap">${esc(name)}</b> (@${esc(check.user.username)}, ${esc(roleLabel(check.user.role))}${check.tenant ? `, ${esc(check.tenant.name)}` : ""})?</p>
                ${check.warnings.map((w) => `<div class="umx-note is-warn"><i class="fa-solid fa-triangle-exclamation"></i> ${esc(w)}</div>`).join("")}
                ${check.canDeleteLab ? `<label class="umx-check-row"><input type="checkbox" class="umx-check" id="umxDelLab"> <span>Also delete the lab record <b>${esc(check.tenant.name)}</b> (${esc(check.tenant.code)}). It has no other users. Its bookings, reports and tests are not deleted here.</span></label>` : ""}
                <div class="umx-note"><i class="fa-solid fa-circle-info"></i> A full copy is kept for 180 days - you can restore it from <b>Recently deleted</b>.</div>
                <div class="umx-form">
                    <div class="umx-field"><label for="umxDelPw">Your Super Admin password</label><input class="umx-input" id="umxDelPw" type="password" autocomplete="current-password"></div>
                    <div class="umx-field"><label for="umxDelConfirm">Type <code>${esc(check.user.username)}</code> to confirm</label><input class="umx-input" id="umxDelConfirm" type="text" autocomplete="off" spellcheck="false" autocapitalize="off"></div>
                </div>`,
            init(body, foot) {
                const btn = foot.querySelector('[data-dialog-action="1"]');
                const sync = () => {
                    btn.disabled = body.querySelector("#umxDelConfirm").value.trim().toLowerCase() !== String(check.user.username).toLowerCase() || !body.querySelector("#umxDelPw").value;
                };
                body.addEventListener("input", sync);
                sync();
            },
            actions: [
                { label: "Cancel" },
                {
                    label: "Delete permanently",
                    kind: "danger",
                    icon: "fa-trash-can",
                    busyLabel: "Deleting…",
                    run: (body) => api(`/${user._id}/delete`, {
                        method: "POST",
                        body: {
                            confirmPassword: body.querySelector("#umxDelPw").value,
                            confirmText: body.querySelector("#umxDelConfirm").value.trim(),
                            deleteLab: Boolean(body.querySelector("#umxDelLab")?.checked),
                        },
                    }),
                },
            ],
        });
        if (ok) {
            toast(`${name} deleted - restore it from Recently deleted if needed`);
            state.selected.delete(String(user._id));
            if (state.d && String(state.d.id) === String(user._id)) closeDrawer(true);
            await loadList({ stats: true });
            if (ok.labDeleted) loadMeta();
        }
    }

    async function deletedDialog() {
        let rows;
        try {
            rows = await api("/deleted");
        } catch (error) {
            toast(error.message, true);
            return;
        }
        const me = state.meta?.me || {};
        const body = rows.length
            ? `<div class="umx-scroll-x"><table class="umx-mini"><thead><tr><th>User</th><th>Lab</th><th>Deleted</th><th>By</th><th></th></tr></thead><tbody>${rows.map((r) => `<tr>
                <td><b class="umx-cap">${esc(r.fullName || r.username)}</b><div class="umx-faint">@${esc(r.username)} · ${esc(roleLabel(r.role))}</div></td>
                <td>${esc(r.tenantName || "—")}${r.labDeleted ? `<div>${pill("is-warn", "lab deleted too")}</div>` : ""}</td>
                <td class="umx-nowrap">${esc(dateTime(r.createdAt))}<div class="umx-faint">restorable till ${esc(dateOnly(r.expireAt))}</div></td>
                <td>${esc(r.actor?.name || "—")}</td>
                <td class="c-num">${r.restoredAt ? pill("is-good", `Restored ${dateOnly(r.restoredAt)}`) : me.isOwner ? `<button type="button" class="umx-btn umx-btn-sm" data-restore="${esc(r._id)}"><i class="fa-solid fa-arrow-rotate-left"></i> Restore</button>` : ""}</td>
            </tr>`).join("")}</tbody></table></div>`
            : '<div class="umx-state"><i class="fa-solid fa-trash-arrow-up"></i>No deleted users in the last 180 days.</div>';
        const picked = await dialog({
            title: "Recently deleted users",
            wide: true,
            body,
            init(bodyEl) {
                bodyEl.addEventListener("click", (e) => {
                    const btn = e.target.closest("[data-restore]");
                    if (btn) closeDialog(btn.dataset.restore);
                });
            },
            actions: [{ label: "Close" }],
        });
        if (!picked || picked === true) return;
        const entry = rows.find((r) => String(r._id) === String(picked));
        const ok = await dialog({
            title: "Restore user",
            body: `<p>Restore <b class="umx-cap">${esc(entry?.fullName || entry?.username || "")}</b> exactly as it was when deleted (same ID, password and settings)${entry?.labDeleted ? ", together with its lab" : ""}?</p>
                <div class="umx-field"><label for="umxResPw">Your Super Admin password</label><input class="umx-input" id="umxResPw" type="password" autocomplete="current-password"></div>`,
            actions: [{ label: "Cancel" }, { label: "Restore", kind: "primary", icon: "fa-arrow-rotate-left", busyLabel: "Restoring…", run: (b) => api(`/deleted/${picked}/restore`, { method: "POST", body: { confirmPassword: b.querySelector("#umxResPw").value } }) }],
        });
        if (ok) {
            toast("User restored");
            await loadMeta();
            await loadList({ stats: true });
        }
    }

    async function bulk(action) {
        const ids = [...state.selected.keys()];
        if (!ids.length) return;
        const labels = { activate: "Activate", deactivate: "Deactivate", signOut: "Sign out" };
        const text = {
            activate: "They will be able to sign in again.",
            deactivate: "They will not be able to sign in until activated again. Nothing is deleted.",
            signOut: "They will have to sign in again on every device.",
        };
        const ok = await dialog({
            title: `${labels[action]} ${num(ids.length)} user${ids.length === 1 ? "" : "s"}`,
            body: `<p>${esc(text[action])}</p>`,
            actions: [{ label: "Cancel" }, { label: labels[action], kind: action === "deactivate" ? "danger" : "primary", busyLabel: "Working…", run: () => api("/bulk", { method: "POST", body: { action, ids } }) }],
        });
        if (ok) {
            toast(`${num(ok.changed)} user${ok.changed === 1 ? "" : "s"} updated`);
            state.selected.clear();
            await loadList({ stats: true });
        }
    }

    function exportCsv() {
        const a = document.createElement("a");
        a.href = `${API}/export.csv?${queryString({}, { paging: false })}`;
        a.download = "";
        document.body.appendChild(a);
        a.click();
        a.remove();
        toast("Preparing CSV of the filtered users…");
    }

    /* ------------------------------------------------------------- drawer */

    const TABS = [
        { key: "profile", label: "Profile", icon: "fa-id-card" },
        { key: "access", label: "Login & access", icon: "fa-shield-halved" },
        { key: "lab", label: "Lab & role", icon: "fa-building" },
        { key: "subscription", label: "Subscription", icon: "fa-calendar-days" },
        { key: "wallet", label: "Wallet", icon: "fa-wallet" },
        { key: "json", label: "All fields", icon: "fa-code" },
        { key: "history", label: "History", icon: "fa-clock-rotate-left" },
    ];
    const sw = (path, label, help = "", extra = {}) => ({ path, label, type: "switch", help, ...extra });
    const opts = (key) => () => (state.meta?.[key] || []);
    const DEVICES = [[1, "1 device"], [2, "2 devices"], [3, "3 devices"], [4, "4 devices"]];

    function sections(tab) {
        const d = state.d;
        const tenantChanged = d && !same(getPath(d.orig, "tenantId"), getPath(d.draft, "tenantId"));
        switch (tab) {
            case "profile":
                return [{
                    title: "Profile",
                    icon: "fa-id-card",
                    fields: [
                        { path: "fullName", label: "Full name", type: "text", help: "Saved in lowercase, shown capitalised." },
                        { path: "username", label: "Username (login ID)", type: "text", help: "Used to sign in - lowercase, no spaces, must be unique." },
                        { path: "email", label: "Email", type: "email", help: "Can also be used to sign in - must be unique." },
                        { path: "phoneNo", label: "Phone", type: "phone" },
                        { path: "address", label: "Address", type: "textarea", wide: true },
                        { path: "city", label: "City", type: "text" },
                        { path: "district", label: "District", type: "text" },
                        { path: "state", label: "State", type: "text" },
                        { path: "postOffice", label: "Post office", type: "text" },
                        { path: "pinCode", label: "PIN code", type: "text" },
                    ],
                }];
            case "access":
                return [
                    {
                        title: "Account",
                        icon: "fa-user-check",
                        fields: [
                            sw("isActive", "Account active", "Inactive accounts cannot sign in.", { on: "Active", off: "Inactive" }),
                            { path: "themePreference", label: "Theme", type: "select", options: opts("themes") },
                        ],
                    },
                    {
                        title: "Devices",
                        icon: "fa-laptop",
                        fields: [
                            sw("is_device_restriction_enabled", "Limit signed-in devices", "When on, extra devices are refused at sign-in.", { on: "Limited", off: "No limit" }),
                            { path: "max_allowed_devices", label: "Devices allowed", type: "select", options: () => DEVICES, numeric: true, help: "Lowering it signs out the oldest devices." },
                        ],
                    },
                    {
                        title: "Permissions",
                        icon: "fa-lock",
                        cols: 3,
                        fields: [
                            sw("permissions.canManageBookings", "Manage bookings"),
                            sw("permissions.canManageTest", "Manage tests"),
                            sw("permissions.canManagePayments", "Manage payments"),
                            sw("permissions.canViewReports", "View reports"),
                            sw("permissions.canManageUsers", "Manage users"),
                        ],
                    },
                    {
                        title: "Features",
                        icon: "fa-sliders",
                        cols: 3,
                        fields: [
                            sw("showtestdatabase", "Show test database"),
                            sw("showprintsetting", "Show print settings"),
                            sw("showRandomBtn", "Show random button"),
                            { path: "pdfFormat", label: "Report PDF format", type: "text" },
                        ],
                    },
                ];
            case "lab": {
                const list = [{
                    title: "Role & hierarchy",
                    icon: "fa-sitemap",
                    fields: [
                        { path: "role", label: "Role", type: "select", options: () => (state.meta?.roles || []).map((r) => [r, roleLabel(r)]) },
                        { path: "parentRole", label: "Parent's role", type: "select", allowEmpty: true, options: () => (state.meta?.parentRoles || []).map((r) => [r, roleLabel(r)]) },
                        { path: "parentUser", label: "Works under (parent)", type: "user", wide: true, help: "Every role except admin needs a parent." },
                        { path: "tenantId", label: "Lab (tenant)", type: "tenant", wide: true, help: "Moving a user to another lab changes which lab's data they see." },
                    ],
                }];
                if (d?.data?.tenant) {
                    const disabled = tenantChanged;
                    list.push({
                        title: `Lab: ${d.data.tenant.name || "Unnamed"}`,
                        icon: "fa-building",
                        target: "tenant",
                        disabled,
                        sub: disabled ? "Save the lab change first to edit the new lab." : `Applies to all ${num(d.data.tenantUsers)} user${d.data.tenantUsers === 1 ? "" : "s"} of this lab.`,
                        fields: [
                            { path: "name", label: "Lab name", type: "text" },
                            { path: "code", label: "Lab code", type: "text", help: "Must be unique." },
                            { path: "modelType", label: "Model", type: "select", options: () => (state.meta?.modelTypes || []).slice().sort().map((x) => [x, modelLabel(x)]) },
                            { path: "status", label: "Lab status", type: "select", options: opts("tenantStatuses") },
                            { path: "subscriptionPlan.planType", label: "Lab plan", type: "select", options: opts("tenantPlanTypes") },
                            { path: "subscriptionPlan.paymentStatus", label: "Payment status", type: "select", options: opts("paymentStatuses") },
                            { path: "subscriptionPlan.endDate", label: "Lab plan ends", type: "date", endOfDay: true, help: "Child portals are locked after this date." },
                            { path: "subscriptionPlan.gracePeriod.graceUntil", label: "Lab grace until", type: "date", endOfDay: true },
                            { path: "subscriptionPlan.price", label: "Lab plan price (₹)", type: "number", min: 0 },
                            sw("subscriptionPlan.isActive", "Lab plan active", "", { on: "Active", off: "Locked" }),
                            sw("deviceRestriction.isEnabled", "Lab device limit", "", { on: "On", off: "Off" }),
                            { path: "deviceRestriction.maxAllowedDevices", label: "Lab devices allowed", type: "select", options: () => DEVICES, numeric: true },
                        ],
                    });
                }
                return list;
            }
            case "subscription":
                return [
                    {
                        title: "Subscription",
                        icon: "fa-calendar-days",
                        extend: true,
                        fields: [
                            sw("subscription.isActive", "Subscription active", "", { on: "Active", off: "Off" }),
                            sw("subscription.autoRenew", "Auto renew", "", { on: "On", off: "Off" }),
                            { path: "subscription.plan", label: "Plan", type: "select", options: () => (state.meta?.plans || []).map((x) => [x, planLabel(x)]) },
                            { path: "subscription.planLayer", label: "Layer", type: "select", options: () => (state.meta?.layers || []).slice().sort().map((x) => [x, modelLabel(x)]) },
                            { path: "subscription.startDate", label: "Start date", type: "date" },
                            { path: "subscription.endDate", label: "End date", type: "date", endOfDay: true },
                            { path: "subscription.amount", label: "Amount (₹)", type: "number", min: 0 },
                            { path: "subscription.durationDays", label: "Duration (days)", type: "number", min: 0, step: 1 },
                        ],
                    },
                    {
                        title: "Grace period",
                        icon: "fa-hourglass-half",
                        fields: [
                            sw("subscription.gracePeriod.isEnabled", "Grace period", "", { on: "On", off: "Off" }),
                            { path: "subscription.gracePeriod.graceUntil", label: "Grace until", type: "date", endOfDay: true, help: "When set, used instead of the end date." },
                            { path: "subscription.gracePeriod.days", label: "Days", type: "number", min: 0, step: 1 },
                            { path: "subscription.gracePeriod.months", label: "Months", type: "number", min: 0, step: 1 },
                            { path: "subscription.gracePeriod.note", label: "Note", type: "text", wide: true },
                        ],
                    },
                ];
            case "wallet":
                return [{
                    title: "Overdraft",
                    icon: "fa-scale-balanced",
                    cols: 3,
                    fields: [
                        sw("overdraftAllowed", "Overdraft allowed", "Booking wallet may go below zero.", { on: "Allowed", off: "Not allowed" }),
                        { path: "overdraftLimit", label: "Overdraft limit (₹)", type: "number", min: 0 },
                        sw("canManageOverdraft", "Can manage overdraft of others"),
                        { path: "referral.referralCode", label: "Referral code", type: "text", help: "Must be unique." },
                    ],
                }];
            default:
                return [];
        }
    }

    function tabOfPath(path, target = "user") {
        if (target === "tenant") return "lab";
        for (const tab of ["profile", "access", "lab", "subscription", "wallet"]) {
            const hit = sections(tab).some((sec) => (sec.target || "user") === "user" && sec.fields.some((f) => path === f.path || path.startsWith(`${f.path}.`)));
            if (hit) return tab;
        }
        return "json";
    }

    function pendingChanges() {
        const d = state.d;
        if (!d?.data) return { user: [], tenant: [] };
        return {
            user: diffChanges(d.orig, d.draft),
            tenant: d.tOrig ? diffChanges(d.tOrig, d.tDraft) : [],
        };
    }
    const pendingCount = () => {
        const p = pendingChanges();
        return p.user.length + p.tenant.length;
    };

    function editableUser(user) {
        const copy = clone(user) || {};
        HIDDEN_KEYS.forEach((k) => delete copy[k]);
        return copy;
    }
    function editableTenant(tenant) {
        if (!tenant) return null;
        const out = {};
        TENANT_KEYS.forEach((k) => {
            if (tenant[k] !== undefined) out[k] = clone(tenant[k]);
        });
        return out;
    }

    function showDrawer() {
        if (!$("#umxDrawer").classList.contains("is-open")) state.lastFocus = document.activeElement;
        $("#umxBackdrop").classList.add("is-open");
        $("#umxDrawer").classList.add("is-open");
        $("#umxDrawer").setAttribute("aria-hidden", "false");
        document.documentElement.style.overflow = "hidden";
    }
    async function closeDrawer(force = false) {
        if (!state.d) return;
        if (!force && pendingCount() > 0) {
            const ok = await dialog({
                title: "Discard unsaved changes?",
                body: `<p>You have ${num(pendingCount())} unsaved change${pendingCount() === 1 ? "" : "s"} for this user.</p>`,
                actions: [{ label: "Keep editing" }, { label: "Discard", kind: "danger", value: true }],
            });
            if (!ok) return;
        }
        state.d = null;
        $("#umxBackdrop").classList.remove("is-open");
        $("#umxDrawer").classList.remove("is-open");
        $("#umxDrawer").setAttribute("aria-hidden", "true");
        document.documentElement.style.overflow = "";
        const prev = state.lastFocus;
        state.lastFocus = null;
        if (prev && document.contains(prev) && typeof prev.focus === "function") prev.focus();
    }

    async function openDrawer(id, tab = "profile") {
        if (state.d && String(state.d.id) === String(id)) {
            showDrawer();
            switchTab(tab);
            return;
        }
        if (state.d && pendingCount() > 0) {
            const ok = await dialog({
                title: "Discard unsaved changes?",
                body: "<p>The user you are editing has unsaved changes.</p>",
                actions: [{ label: "Keep editing" }, { label: "Discard", kind: "danger", value: true }],
            });
            if (!ok) return;
        }
        state.d = { id: String(id), tab, data: null, error: "" };
        showDrawer();
        renderDrawer();
        try {
            await loadDetail();
        } catch (error) {
            if (state.d && String(state.d.id) === String(id)) {
                state.d.error = error.message;
                renderDrawer();
            }
        }
        setTimeout(() => $("#umxDrawer [data-drawer-close]")?.focus(), 60);
    }

    async function loadDetail({ keepDraft = false } = {}) {
        const d = state.d;
        if (!d) return;
        const data = await api(`/${d.id}`);
        if (state.d !== d) return;
        const pending = keepDraft ? pendingChanges() : null;
        d.data = data;
        d.orig = editableUser(data.user);
        d.draft = clone(d.orig);
        d.tOrig = editableTenant(data.tenant);
        d.tDraft = clone(d.tOrig);
        d.syncLab = Boolean(data.isTenantAdmin);
        d.jsonTarget = d.jsonTarget || "user";
        d.jsonText = null;
        d.jsonError = "";
        d.saveError = "";
        d.picked = null;
        if (pending) {
            // re-apply edits that were not saved yet on top of the fresh copy
            pending.user.forEach((c) => setPath(d.draft, c.path, c.unset ? null : c.value));
            if (d.tDraft) pending.tenant.forEach((c) => setPath(d.tDraft, c.path, c.unset ? null : c.value));
        }
        renderDrawer();
    }

    function switchTab(tab) {
        const d = state.d;
        if (!d) return;
        if (d.tab === "json" && tab !== "json") {
            // the other tabs edit the same draft: rebuild the JSON text next time
            if (d.jsonError) toast("The invalid JSON edit was not applied", true);
            d.jsonText = null;
            d.jsonError = "";
        }
        d.tab = tab;
        renderTabs();
        renderBody();
        renderFoot();
        $("#umxDrawerBody").scrollTop = 0;
    }

    function renderDrawer() {
        renderHead();
        renderTabs();
        renderBody();
        renderFoot();
    }

    function renderHead() {
        const d = state.d;
        const head = $("#umxDrawerHead");
        if (!d?.data) {
            head.innerHTML = `<div class="umx-d-id"><span class="umx-avatar is-lg" style="background:#eef2f7"></span><div style="flex:1;display:grid;gap:8px"><div class="umx-skel" style="width:45%;height:16px"></div><div class="umx-skel" style="width:70%"></div></div><button type="button" class="umx-icon-btn umx-d-close" data-drawer-close aria-label="Close"><i class="fa-solid fa-xmark"></i></button></div>`;
            return;
        }
        const { user, tenant, isTenantAdmin, extras, childrenCount } = d.data;
        const active = user.isActive !== false;
        const sessions = extras?.sessions?.length || 0;
        const u = { ...user, lastSeen: (extras?.sessions || []).reduce((m, s) => (validDate(s.lastActivity) > validDate(m) ? s.lastActivity : m), null) };
        head.innerHTML = `
            <div class="umx-d-id">
                ${avatar(u, true)}
                <div style="min-width:0">
                    <div class="umx-d-name" id="umxDrawerName">${esc(nameOf(user))}</div>
                    <div class="umx-d-line">
                        <span>@${esc(user.username)}</span>
                        ${pill("is-info", roleLabel(user.role))}
                        ${isTenantAdmin ? pill("", "Lab owner", "fa-crown") : ""}
                        ${active ? pill("is-good", "Active") : pill("is-bad", "Inactive")}
                        ${tenant ? `<span>· ${esc(tenant.name)} (${esc(tenant.code || "")}) · ${esc(modelLabel(tenant.modelType))}</span>` : d.data.tenantMissing ? pill("is-bad", "Lab missing") : ""}
                    </div>
                </div>
                <button type="button" class="umx-icon-btn umx-d-close" data-drawer-close aria-label="Close"><i class="fa-solid fa-xmark"></i></button>
            </div>
            <div class="umx-d-actions">
                ${modelBtn({ tenant, tenantMissing: d.data.tenantMissing })}
                <button type="button" class="umx-btn umx-btn-sm" data-d-act="password"><i class="fa-solid fa-key"></i><span>Password</span></button>
                <button type="button" class="umx-btn umx-btn-sm" data-d-act="signOut"><i class="fa-solid fa-right-from-bracket"></i><span>Sign out (${num(sessions)})</span></button>
                <button type="button" class="umx-btn umx-btn-sm" data-d-act="${active ? "deactivate" : "activate"}"><i class="fa-solid ${active ? "fa-circle-pause" : "fa-circle-check"}"></i><span>${active ? "Deactivate" : "Activate"}</span></button>
                <button type="button" class="umx-btn umx-btn-sm" data-d-act="wallet"><i class="fa-solid fa-wallet"></i><span>Wallet</span></button>
                ${childrenCount ? `<button type="button" class="umx-btn umx-btn-sm" data-d-act="children"><i class="fa-solid fa-sitemap"></i><span>${num(childrenCount)} under</span></button>` : ""}
                <button type="button" class="umx-btn umx-btn-sm" data-d-act="copy" title="Copy user ID"><i class="fa-regular fa-copy"></i><span>ID</span></button>
                <button type="button" class="umx-btn umx-btn-sm umx-btn-ghost-danger" data-d-act="delete"><i class="fa-solid fa-trash-can"></i><span>Delete</span></button>
            </div>`;
    }

    function renderTabs() {
        const d = state.d;
        const counts = {};
        if (d?.data) {
            const p = pendingChanges();
            p.user.forEach((c) => { const t = tabOfPath(c.path); counts[t] = (counts[t] || 0) + 1; });
            p.tenant.forEach(() => { counts.lab = (counts.lab || 0) + 1; });
        }
        setHtml($("#umxTabs"), TABS.map((t) => `<button type="button" role="tab" class="umx-tab ${d?.tab === t.key ? "is-on" : ""}" data-tab="${t.key}" aria-selected="${d?.tab === t.key}"><i class="fa-solid ${t.icon}"></i>${esc(t.label)}${counts[t.key] ? `<span class="umx-badge">${counts[t.key]}</span>` : ""}</button>`).join(""));
    }

    function toDateInput(value) {
        const d = validDate(value);
        if (!d) return "";
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    }
    /** A picked calendar day, keeping the time of day of the saved value. */
    function mergeDate(previous, input, endOfDay) {
        const [y, m, dd] = input.split("-").map(Number);
        const base = validDate(previous);
        const out = base ? new Date(base.getTime()) : new Date(2000, 0, 1, endOfDay ? 23 : 0, endOfDay ? 59 : 0, endOfDay ? 59 : 0);
        out.setFullYear(y, m - 1, dd);
        return out.toISOString();
    }

    function fieldHtml(def, target, disabledAll) {
        const d = state.d;
        const draft = target === "tenant" ? d.tDraft : d.draft;
        const orig = target === "tenant" ? d.tOrig : d.orig;
        const value = getPath(draft, def.path);
        const changed = !same(getPath(orig, def.path), value);
        const id = `umxF-${target}-${def.path.replace(/\./g, "-")}`;
        const disabled = disabledAll || def.disabled;
        const attrs = `id="${id}" data-path="${esc(def.path)}" data-target="${target}" data-type="${def.type}" ${def.numeric ? "data-numeric=\"1\"" : ""} ${def.endOfDay ? "data-eod=\"1\"" : ""} ${disabled ? "disabled" : ""}`;
        let control = "";
        switch (def.type) {
            case "text":
            case "email":
                control = `<input class="umx-input" type="${def.type}" ${attrs} value="${esc(value ?? "")}" autocomplete="off" spellcheck="false">`;
                break;
            case "phone":
                control = `<input class="umx-input" type="tel" inputmode="numeric" ${attrs} value="${esc(value ?? "")}" autocomplete="off">`;
                break;
            case "number":
                control = `<input class="umx-input" type="number" ${def.min !== undefined ? `min="${def.min}"` : ""} step="${def.step || "any"}" ${attrs} value="${esc(value ?? "")}">`;
                break;
            case "date":
                control = `<input class="umx-input" type="date" ${attrs} value="${toDateInput(value)}">`;
                break;
            case "textarea":
                control = `<textarea class="umx-textarea" rows="2" ${attrs}>${esc(value ?? "")}</textarea>`;
                break;
            case "select": {
                const options = (typeof def.options === "function" ? def.options() : def.options || []).map((o) => (Array.isArray(o) ? o : [o, o]));
                const known = options.some(([v]) => String(v) === String(value ?? ""));
                control = `<select class="umx-select" ${attrs}>${def.allowEmpty || value === null || value === undefined ? '<option value="">—</option>' : ""}${options.map(([v, l]) => `<option value="${esc(v)}" ${String(v) === String(value ?? "") ? "selected" : ""}>${esc(l)}</option>`).join("")}${!known && value !== null && value !== undefined && value !== "" ? `<option value="${esc(value)}" selected>${esc(value)} (current)</option>` : ""}</select>`;
                break;
            }
            case "switch":
                control = `<label class="umx-switch"><input type="checkbox" ${attrs} ${value ? "checked" : ""}><span class="umx-track"></span><span>${esc(value ? def.on || "On" : def.off || "Off")}</span></label>`;
                break;
            case "tenant": {
                const tenants = state.meta?.tenants || [];
                const known = tenants.some((t) => String(t._id) === String(value));
                control = `<select class="umx-select" ${attrs}>${tenants.map((t) => `<option value="${esc(t._id)}" ${String(t._id) === String(value) ? "selected" : ""}>${esc(t.name || "Unnamed")} (${esc(t.code || "")}) · ${esc(modelLabel(t.modelType))}</option>`).join("")}${!known ? `<option value="${esc(value ?? "")}" selected>${value ? `Missing lab ${esc(value)}` : "No lab"}</option>` : ""}</select>`;
                break;
            }
            case "user": {
                const pickedSame = d.picked && String(d.picked._id) === String(value);
                const person = !value ? null : pickedSame ? d.picked : same(value, getPath(d.orig, "parentUser")) ? d.data.parent : null;
                const label = !value
                    ? '<span class="umx-faint">Nobody (top of the hierarchy)</span>'
                    : person
                        ? `<b class="umx-cap">${esc(nameOf(person))}</b><span class="umx-faint">@${esc(person.username || "")} · ${esc(roleLabel(person.role))}</span>`
                        : `<span class="umx-faint">User ${esc(value)}</span>`;
                control = `<div class="umx-picker" data-picker>
                    <div class="umx-picked">${label}<span class="umx-spacer"></span>${value && !disabled ? '<button type="button" class="umx-link" data-picker-clear>Remove</button>' : ""}</div>
                    ${disabled ? "" : `<input class="umx-input" data-picker-search placeholder="Search a user to change the parent…" style="margin-top:6px" autocomplete="off" aria-label="Search parent user">`}
                    <div class="umx-picker-list" hidden></div>
                </div>`;
                break;
            }
            default:
                control = "";
        }
        return `<div class="umx-field ${def.wide ? "is-wide" : ""} ${changed ? "is-changed" : ""}" data-field="${target}:${esc(def.path)}">
            ${def.type === "user" || def.type === "switch" ? `<span class="umx-label">${esc(def.label)}</span>` : `<label for="${id}">${esc(def.label)}</label>`}
            ${control}
            ${def.help ? `<div class="umx-help">${esc(def.help)}</div>` : ""}
        </div>`;
    }

    function sectionHtml(sec) {
        const target = sec.target || "user";
        return `<section class="umx-section">
            <div class="umx-section-head">
                <div><div class="umx-section-title"><i class="fa-solid ${sec.icon}"></i>${esc(sec.title)}</div>${sec.sub ? `<div class="umx-section-sub">${esc(sec.sub)}</div>` : ""}</div>
                ${sec.extend ? `<div class="umx-inline"><span class="umx-faint" style="font-size:12px">Extend:</span><button type="button" class="umx-btn umx-btn-sm" data-extend="1">+1 month</button><button type="button" class="umx-btn umx-btn-sm" data-extend="3">+3 months</button><button type="button" class="umx-btn umx-btn-sm" data-extend="12">+1 year</button></div>` : ""}
            </div>
            <div class="umx-form ${sec.cols === 3 ? "is-3" : ""}">${sec.fields.map((f) => fieldHtml(f, target, sec.disabled)).join("")}</div>
        </section>`;
    }

    function readOnlyBlocks(tab) {
        const d = state.d;
        const { data } = d;
        const ex = data.extras || {};
        if (tab === "access") {
            const sessions = ex.sessions || [];
            return `<section class="umx-section">
                <div class="umx-section-head">
                    <div><div class="umx-section-title"><i class="fa-solid fa-key"></i>Password &amp; sign-in</div><div class="umx-section-sub">Last sign-in: ${esc(dateTime(data.user.lastLogin))}</div></div>
                    <div class="umx-inline"><button type="button" class="umx-btn umx-btn-sm" data-d-act="password"><i class="fa-solid fa-key"></i> Set new password</button><button type="button" class="umx-btn umx-btn-sm" data-d-act="signOut" ${sessions.length ? "" : "disabled"}><i class="fa-solid fa-right-from-bracket"></i> Sign out all</button></div>
                </div>
                ${sessions.length ? `<div class="umx-scroll-x"><table class="umx-mini"><thead><tr><th>Device</th><th>Location / IP</th><th>Last active</th><th>Expires</th></tr></thead><tbody>${sessions.map((s) => `<tr><td>${esc(String(s.userAgent || "Unknown device").slice(0, 70))}</td><td>${esc(s.location || s.city || "—")}<div class="umx-faint">${esc(s.ip || "")}</div></td><td class="umx-nowrap">${esc(ago(s.lastActivity))}</td><td class="umx-nowrap">${esc(dateOnly(s.expiresAt))}</td></tr>`).join("")}</tbody></table></div>` : '<div class="umx-faint">Not signed in on any device.</div>'}
            </section>`;
        }
        if (tab === "lab") {
            const kids = data.children || [];
            return `<section class="umx-section">
                <div class="umx-section-head">
                    <div><div class="umx-section-title"><i class="fa-solid fa-users"></i>Users under this user</div><div class="umx-section-sub">${data.creator ? `Created by <span class="umx-cap">${esc(nameOf(data.creator))}</span> (@${esc(data.creator.username)}) · ` : ""}Bookings made by this user: <b>${num(data.bookings)}</b>${data.tenantBookings !== null && data.tenantBookings !== undefined ? ` · Bookings in the lab: <b>${num(data.tenantBookings)}</b>` : ""}</div></div>
                    ${data.childrenCount ? `<button type="button" class="umx-btn umx-btn-sm" data-d-act="children"><i class="fa-solid fa-list"></i> Show all ${num(data.childrenCount)} in the list</button>` : ""}
                </div>
                ${kids.length ? `<div class="umx-inline">${kids.map((k) => `<button type="button" class="umx-btn umx-btn-sm" data-open-user="${esc(k._id)}"><span class="umx-cap">${esc(nameOf(k))}</span><span class="umx-faint">${esc(roleLabel(k.role))}</span></button>`).join("")}</div>` : '<div class="umx-faint">Nobody works under this user.</div>'}
            </section>`;
        }
        if (tab === "subscription") {
            const history = (d.draft.subscription?.renewalHistory || []).slice().reverse().slice(0, 15);
            const sync = data.isTenantAdmin
                ? `<label class="umx-check-row umx-note" style="margin-bottom:12px"><input type="checkbox" class="umx-check" data-sync-lab ${d.syncLab ? "checked" : ""}> <span><b>Also apply to the lab's subscription.</b> This user owns <b>${esc(data.tenant?.name || "the lab")}</b>; the lab subscription decides whether its other users can sign in. Dates, active, amount and grace period are copied when you save.</span></label>`
                : data.user.role === "staff" ? '<div class="umx-note" style="margin-bottom:12px">Staff follow their lab\'s subscription. Edit it in <b>Lab &amp; role</b>.</div>' : "";
            return {
                before: sync,
                after: `<section class="umx-section"><div class="umx-section-head"><div class="umx-section-title"><i class="fa-solid fa-receipt"></i>Renewal history</div></div>${history.length ? `<div class="umx-scroll-x"><table class="umx-mini"><thead><tr><th>Date</th><th>Plan</th><th>Method</th><th class="c-num">Amount</th></tr></thead><tbody>${history.map((h) => `<tr><td class="umx-nowrap">${esc(dateOnly(h.renewedAt))}</td><td>${esc([h.planDuration, modelLabel(h.planLayer)].filter((x) => x && x !== "—").join(" · ") || "—")}</td><td>${esc(h.paymentMethod || "—")}<div class="umx-faint">${esc(h.transactionId || "")}</div></td><td class="c-num">${esc(money(h.amount))}</td></tr>`).join("")}</tbody></table></div>` : '<div class="umx-faint">No renewals recorded.</div>'}</section>`,
            };
        }
        if (tab === "wallet") {
            const ledger = (rows, count, title) => `<section class="umx-section"><div class="umx-section-head"><div class="umx-section-title"><i class="fa-solid fa-list"></i>${esc(title)}</div><span class="umx-faint" style="font-size:12px">${rows.length ? `latest ${num(rows.length)} of ${num(count)}` : ""}</span></div>${rows.length ? `<div class="umx-scroll-x"><table class="umx-mini"><thead><tr><th>Date</th><th>Description</th><th class="c-num">Amount</th><th class="c-num">Balance</th></tr></thead><tbody>${rows.map((r) => `<tr><td class="umx-nowrap">${esc(dateTime(r.createdAt || r.timestamp))}</td><td>${esc(r.description || r.type || "—")}</td><td class="c-num" style="color:${r.type === "credit" ? "var(--umx-good)" : "var(--umx-bad-ink)"}">${r.type === "credit" ? "+" : "−"}${esc(money(r.amount))}</td><td class="c-num">${r.balanceAfterTransaction !== undefined && r.balanceAfterTransaction !== null ? esc(money(r.balanceAfterTransaction)) : "—"}</td></tr>`).join("")}</tbody></table></div>` : '<div class="umx-faint">No entries.</div>'}</section>`;
            const withdrawals = ex.withdrawalRequests || [];
            return {
                before: `<section class="umx-section"><div class="umx-section-head"><div class="umx-section-title"><i class="fa-solid fa-wallet"></i>Balances</div><button type="button" class="umx-btn umx-btn-sm umx-btn-primary" data-d-act="wallet"><i class="fa-solid fa-plus"></i> Add / deduct</button></div>
                    <div class="umx-kv"><div><span>Booking wallet</span><b>${esc(money(data.user.bookingWallet))}</b></div><div><span>Commission wallet</span><b>${esc(money(data.user.commissionWallet))}</b></div><div><span>Referrals</span><b>${num(data.user.referral?.totalReferrals)}</b></div><div><span>Commission earned</span><b>${esc(money(data.user.referral?.totalCommissionEarned))}</b></div></div>
                    <div class="umx-help" style="margin-top:8px">Use "Add / deduct" so every change is written to the wallet history. (The raw balance can also be edited in All fields.)</div></section>`,
                after: ledger(ex.bookingLedger || [], ex.bookingLedgerCount || 0, "Booking wallet history")
                    + ledger(ex.commissionLedger || [], ex.commissionLedgerCount || 0, "Commission wallet history")
                    + (withdrawals.length ? `<section class="umx-section"><div class="umx-section-head"><div class="umx-section-title"><i class="fa-solid fa-building-columns"></i>Withdrawal requests</div></div><div class="umx-scroll-x"><table class="umx-mini"><thead><tr><th>Requested</th><th>Status</th><th class="c-num">Amount</th></tr></thead><tbody>${withdrawals.map((w) => `<tr><td>${esc(dateTime(w.requestedAt))}</td><td>${pill(w.status === "pending" ? "is-warn" : w.status === "rejected" ? "is-bad" : "is-good", w.status || "—")}</td><td class="c-num">${esc(money(w.amount))}</td></tr>`).join("")}</tbody></table></div></section>` : ""),
            };
        }
        return "";
    }

    function jsonHtml() {
        const d = state.d;
        const target = d.jsonTarget === "tenant" && d.tDraft ? "tenant" : "user";
        const text = d.jsonText !== null && d.jsonText !== undefined ? d.jsonText : JSON.stringify(target === "tenant" ? d.tDraft : d.draft, null, 2);
        return `<section class="umx-section">
            <div class="umx-section-head">
                <div><div class="umx-section-title"><i class="fa-solid fa-code"></i>All fields</div><div class="umx-section-sub">Edit any field directly. This is the same draft as the other tabs - nothing is saved until you press Save.</div></div>
                <div class="umx-inline">
                    <button type="button" class="umx-btn umx-btn-sm ${target === "user" ? "umx-btn-primary" : ""}" data-json-target="user">User</button>
                    ${d.tDraft ? `<button type="button" class="umx-btn umx-btn-sm ${target === "tenant" ? "umx-btn-primary" : ""}" data-json-target="tenant">Lab</button>` : ""}
                    <button type="button" class="umx-btn umx-btn-sm" data-json-format>Format</button>
                </div>
            </div>
            <textarea class="umx-textarea umx-json" id="umxJson" spellcheck="false" autocapitalize="off" aria-label="All fields as JSON">${esc(text)}</textarea>
            <div id="umxJsonStatus" style="margin-top:8px"></div>
            <div class="umx-help" style="margin-top:8px">Not listed here (use the buttons instead): password, signed-in devices, activity log, wallet histories, withdrawals, payment screenshots, ID and timestamps. ${target === "tenant" ? "Lab fields apply to every user of the lab." : ""}</div>
        </section>`;
    }
    function renderJsonStatus() {
        const d = state.d;
        const el = $("#umxJsonStatus");
        if (!el) return;
        if (d.jsonError) {
            el.className = "umx-note is-bad";
            el.textContent = `Invalid JSON - ${d.jsonError}`;
            return;
        }
        const n = pendingCount();
        el.className = n ? "umx-note" : "umx-note is-good";
        el.textContent = n ? `Valid - ${n} field${n === 1 ? "" : "s"} changed. Press Save to apply.` : "Valid - no changes.";
    }

    function historyHtml() {
        const { data } = state.d;
        const audit = data.audit || [];
        const fmt = (v) => {
            if (v === null || v === undefined || v === "") return "empty";
            const text = typeof v === "string" ? v : JSON.stringify(v);
            return text.length > 160 ? `${text.slice(0, 160)}…` : text;
        };
        const events = audit.map((a) => {
            const [label, icon, cls] = ACTION[a.action] || [a.action, "fa-circle", ""];
            const changes = [...(a.changes || []).map((c) => ["", c]), ...(a.tenantChanges || []).map((c) => ["Lab · ", c])];
            return `<div class="umx-event">
                <div class="umx-event-head">${pill(cls, label, icon)}<span>by <b>${esc(a.actor?.name || "—")}</b></span><span class="umx-spacer"></span><span class="umx-faint">${esc(dateTime(a.createdAt))}</span></div>
                ${changes.length ? `<div class="umx-change">${changes.map(([prefix, c]) => `<code>${esc(prefix + c.path)}</code><div><span class="umx-from">${esc(fmt(c.from))}</span> → <span class="umx-to">${esc(fmt(c.to))}</span></div>`).join("")}</div>` : ""}
                ${a.note ? `<div class="umx-faint" style="margin-top:5px">${esc(a.note)}</div>` : ""}
            </div>`;
        }).join("");
        const acts = (data.extras?.activities || []).map((a) => `<tr><td class="umx-nowrap">${esc(dateTime(a.timestamp))}</td><td>${esc(String(a.activityType || "other").replace(/_/g, " "))}</td><td>${esc(typeof a.details === "string" ? a.details : a.details ? JSON.stringify(a.details).slice(0, 140) : "")}</td></tr>`).join("");
        return `<section class="umx-section"><div class="umx-section-head"><div><div class="umx-section-title"><i class="fa-solid fa-clock-rotate-left"></i>Changes made by Super Admin</div><div class="umx-section-sub">Every edit from this page with the old and new value (passwords are never shown).</div></div></div>
                ${events ? `<div class="umx-timeline">${events}</div>` : '<div class="umx-faint">No changes recorded yet.</div>'}</section>
            <section class="umx-section"><div class="umx-section-head"><div><div class="umx-section-title"><i class="fa-solid fa-list"></i>Recent activity in the app</div><div class="umx-section-sub">Latest ${num((data.extras?.activities || []).length)} of ${num(data.extras?.activitiesCount)} entries.</div></div></div>
                ${acts ? `<div class="umx-scroll-x"><table class="umx-mini"><thead><tr><th>When</th><th>What</th><th>Details</th></tr></thead><tbody>${acts}</tbody></table></div>` : '<div class="umx-faint">No activity recorded.</div>'}</section>`;
    }

    function renderBody() {
        const d = state.d;
        const body = $("#umxDrawerBody");
        if (!d) {
            body.innerHTML = "";
            return;
        }
        if (d.error) {
            body.innerHTML = `<div class="umx-state"><i class="fa-solid fa-triangle-exclamation"></i><div>${esc(d.error)}</div><button type="button" class="umx-btn" data-d-retry style="margin-top:10px">Try again</button></div>`;
            return;
        }
        if (!d.data) {
            body.innerHTML = `<section class="umx-section"><div style="display:grid;gap:12px">${Array.from({ length: 6 }, (_, i) => `<div class="umx-skel" style="width:${[40, 90, 70, 85, 60, 75][i]}%"></div>`).join("")}</div></section>`;
            return;
        }
        if (d.tab === "json") {
            body.innerHTML = jsonHtml();
            renderJsonStatus();
            return;
        }
        if (d.tab === "history") {
            body.innerHTML = historyHtml();
            return;
        }
        const blocks = readOnlyBlocks(d.tab);
        const before = typeof blocks === "object" ? blocks.before || "" : "";
        const after = typeof blocks === "object" ? blocks.after || "" : blocks;
        body.innerHTML = before + sections(d.tab).map(sectionHtml).join("") + after;
    }

    function renderFoot() {
        const d = state.d;
        const foot = $("#umxDrawerFoot");
        if (!d?.data) {
            setHtml(foot, '<span class="umx-spacer"></span><button type="button" class="umx-btn" data-drawer-close>Close</button>');
            return;
        }
        const n = pendingCount();
        setHtml(foot, `
            ${n ? `<button type="button" class="umx-link" data-review>${num(n)} unsaved change${n === 1 ? "" : "s"} - review</button>` : '<span class="umx-faint"><i class="fa-solid fa-circle-check"></i> No unsaved changes</span>'}
            <span class="umx-spacer"></span>
            ${n ? '<button type="button" class="umx-btn" data-discard>Discard</button>' : ""}
            ${n ? `<button type="button" class="umx-btn umx-btn-primary" data-save ${d.saving || d.jsonError ? "disabled" : ""}>${d.saving ? '<i class="fa-solid fa-spinner fa-spin"></i> Saving…' : '<i class="fa-solid fa-floppy-disk"></i> Save changes'}</button>` : '<button type="button" class="umx-btn" data-drawer-close>Close</button>'}
            ${d.saveError ? `<div class="umx-d-error"><i class="fa-solid fa-circle-xmark"></i> ${esc(d.saveError)}</div>` : ""}`);
    }

    function refreshChangeMarks() {
        const d = state.d;
        if (!d?.data) return;
        $$("#umxDrawerBody [data-field]").forEach((el) => {
            const [target, path] = el.dataset.field.split(/:(.+)/);
            const orig = target === "tenant" ? d.tOrig : d.orig;
            const draft = target === "tenant" ? d.tDraft : d.draft;
            el.classList.toggle("is-changed", !same(getPath(orig, path), getPath(draft, path)));
        });
        renderTabs();
        renderFoot();
    }

    function readInput(el) {
        const d = state.d;
        const type = el.dataset.type;
        if (type === "switch") return el.checked;
        const value = el.value;
        if (type === "number") return value === "" ? null : Number(value);
        if (type === "phone") {
            const digits = value.replace(/\D/g, "");
            return digits ? Number(digits) : null;
        }
        if (type === "date") {
            if (!value) return null;
            const orig = el.dataset.target === "tenant" ? d.tOrig : d.orig;
            return mergeDate(getPath(orig, el.dataset.path), value, el.dataset.eod === "1");
        }
        if (type === "select" || type === "tenant") {
            if (value === "") return null;
            return el.dataset.numeric ? Number(value) : value;
        }
        return value;
    }

    function onFieldEdit(el, rerender) {
        const d = state.d;
        if (!d?.data || !el.dataset.path) return;
        const draft = el.dataset.target === "tenant" ? d.tDraft : d.draft;
        if (!draft) return;
        setPath(draft, el.dataset.path, readInput(el));
        d.saveError = "";
        if (rerender) {
            const scroll = $("#umxDrawerBody").scrollTop;
            renderBody();
            $("#umxDrawerBody").scrollTop = scroll;
            renderTabs();
            renderFoot();
            const again = $(`#${CSS.escape(el.id)}`);
            if (again && el.dataset.type !== "switch") again.focus();
        } else {
            refreshChangeMarks();
        }
    }

    function extendSubscription(months) {
        const d = state.d;
        const current = validDate(getPath(d.draft, "subscription.endDate"));
        const start = current && current.getTime() > Date.now() ? current : new Date();
        const next = new Date(start.getTime());
        next.setMonth(next.getMonth() + months);
        if (!current || current.getTime() <= Date.now()) next.setHours(23, 59, 59, 0);
        setPath(d.draft, "subscription.endDate", next.toISOString());
        setPath(d.draft, "subscription.isActive", true);
        renderBody();
        renderTabs();
        renderFoot();
        toast(`End date set to ${dateOnly(next)} - press Save to apply`);
    }

    async function reviewChanges() {
        const p = pendingChanges();
        const fmt = (c) => (c.unset ? "empty" : typeof c.value === "string" ? c.value : JSON.stringify(c.value));
        const d = state.d;
        const rows = [...p.user.map((c) => ["", c, getPath(d.orig, c.path)]), ...p.tenant.map((c) => ["Lab · ", c, getPath(d.tOrig, c.path)])];
        await dialog({
            title: "Unsaved changes",
            wide: true,
            body: `<div class="umx-change">${rows.map(([prefix, c, before]) => `<code>${esc(prefix + c.path)}</code><div><span class="umx-from">${esc(before === undefined || before === null || before === "" ? "empty" : typeof before === "string" ? before : JSON.stringify(before))}</span> → <span class="umx-to">${esc(fmt(c))}</span></div>`).join("")}</div>
                ${d.syncLab && d.data.isTenantAdmin && p.user.some((c) => c.path.startsWith("subscription.")) ? '<div class="umx-note">Subscription changes will also be copied to the lab.</div>' : ""}`,
            actions: [{ label: "Close" }, { label: "Save changes", kind: "primary", icon: "fa-floppy-disk", value: "save" }],
        }).then((r) => {
            if (r === "save") save();
        });
    }

    async function save() {
        const d = state.d;
        if (!d?.data || d.saving) return;
        if (d.jsonError) {
            toast("Fix the JSON first", true);
            return;
        }
        const p = pendingChanges();
        if (!p.user.length && !p.tenant.length) return;
        d.saving = true;
        d.saveError = "";
        renderFoot();
        try {
            const result = await api(`/${d.id}`, {
                method: "PATCH",
                body: { changes: p.user, tenantChanges: p.tenant, syncLab: Boolean(d.data.isTenantAdmin && d.syncLab) },
            });
            if (state.d !== d) return;
            toast(result.changed ? `Saved ${result.changed} change${result.changed === 1 ? "" : "s"}` : "Nothing changed - the values were the same");
            d.saving = false;
            await loadDetail();
            loadList({ stats: true });
            if (p.tenant.length) loadMeta();
        } catch (error) {
            if (state.d !== d) return;
            d.saving = false;
            d.saveError = error.message;
            renderFoot();
            toast(error.message, true);
        }
    }

    async function searchParent(input) {
        const picker = input.closest("[data-picker]");
        const list = picker.querySelector(".umx-picker-list");
        const q = input.value.trim();
        if (q.length < 2) {
            list.hidden = true;
            return;
        }
        try {
            const data = await api(`/?search=${encodeURIComponent(q)}&limit=8`);
            if (!state.d || !document.contains(input) || input.value.trim() !== q) return;
            const rows = data.rows.filter((u) => String(u._id) !== String(state.d.id));
            list.innerHTML = rows.length
                ? rows.map((u) => `<button type="button" data-pick="${esc(u._id)}">${avatar(u)}<span style="min-width:0"><b class="umx-cap">${esc(nameOf(u))}</b><span class="umx-faint" style="display:block">@${esc(u.username)} · ${esc(roleLabel(u.role))}${u.tenant ? ` · ${esc(u.tenant.name)}` : ""}</span></span></button>`).join("")
                : '<div class="umx-faint" style="padding:10px">No user found.</div>';
            list.hidden = false;
            state.d.pickerRows = rows;
        } catch (error) {
            list.innerHTML = `<div class="umx-faint" style="padding:10px">${esc(error.message)}</div>`;
            list.hidden = false;
        }
    }

    /* -------------------------------------------------------------- events */

    root.addEventListener("click", (e) => {
        const t = e.target;
        if (!(t instanceof Element)) return;

        // dialog
        if (t.closest("#umxDialogWrap")) {
            const action = t.closest("[data-dialog-action]");
            if (action) runDialogAction(Number(action.dataset.dialogAction));
            else if (t.closest("[data-umx-close]") || t === $("#umxDialogWrap")) {
                if (!dialogState?.busy) closeDialog(null);
            }
            return;
        }
        // row menu
        const menuBtn = t.closest("#umxMenu [data-act]");
        if (menuBtn) {
            const user = rowById(state.menuUserId) || (state.d?.data && String(state.d.id) === String(state.menuUserId) ? state.d.data.user : null);
            if (user) runUserAction(menuBtn.dataset.act, user);
            return;
        }
        // "Edit model" (table row, card or drawer): open the Edit model page
        const editModel = t.closest("[data-edit-model]");
        if (editModel) {
            openModelEditor(editModel.dataset.editModel, editModel);
            return;
        }

        // drawer
        if (t.closest("#umxDrawer")) {
            const d = state.d;
            if (t.closest("[data-drawer-close]")) return closeDrawer();
            if (t.closest("[data-d-retry]")) return openDrawer(d.id, d.tab);
            const tab = t.closest("[data-tab]");
            if (tab) return switchTab(tab.dataset.tab);
            const act = t.closest("[data-d-act]");
            if (act && d?.data) {
                const user = { ...d.data.user, sessions: d.data.extras?.sessions?.length || 0 };
                return runUserAction(act.dataset.dAct, user);
            }
            if (t.closest("[data-save]")) return save();
            if (t.closest("[data-review]")) return reviewChanges();
            if (t.closest("[data-discard]")) {
                d.draft = clone(d.orig);
                d.tDraft = clone(d.tOrig);
                d.jsonText = null;
                d.jsonError = "";
                d.saveError = "";
                d.picked = null;
                renderBody();
                renderTabs();
                renderFoot();
                return null;
            }
            const ext = t.closest("[data-extend]");
            if (ext) return extendSubscription(Number(ext.dataset.extend));
            const jt = t.closest("[data-json-target]");
            if (jt) {
                if (d.jsonError) {
                    toast("Fix or undo the invalid JSON first", true);
                    return null;
                }
                d.jsonTarget = jt.dataset.jsonTarget;
                d.jsonText = null;
                renderBody();
                return null;
            }
            if (t.closest("[data-json-format]")) {
                if (!d.jsonError) {
                    d.jsonText = null;
                    renderBody();
                }
                return null;
            }
            const openUser = t.closest("[data-open-user]");
            if (openUser) return openDrawer(openUser.dataset.openUser);
            if (t.closest("[data-picker-clear]")) {
                setPath(d.draft, "parentUser", null);
                d.picked = null;
                renderBody();
                renderTabs();
                renderFoot();
                return null;
            }
            const pick = t.closest("[data-pick]");
            if (pick) {
                const person = (d.pickerRows || []).find((u) => String(u._id) === pick.dataset.pick);
                if (person) {
                    d.picked = person;
                    setPath(d.draft, "parentUser", String(person._id));
                    if ((state.meta?.parentRoles || []).includes(person.role)) setPath(d.draft, "parentRole", person.role);
                    renderBody();
                    renderTabs();
                    renderFoot();
                }
                return null;
            }
            return null;
        }

        // list
        const chip = t.closest("[data-status-chip]");
        if (chip) {
            const value = chip.dataset.statusChip;
            return setFilter("status", state.f.status === value ? "" : value);
        }
        const tagRemove = t.closest("[data-tag-remove]");
        if (tagRemove) {
            const key = tagRemove.dataset.tagRemove;
            if (key === "*") return clearFilters();
            return setFilter(key, "");
        }
        if (t.closest("[data-retry]")) return reload({ stats: true });
        const page = t.closest("[data-page]");
        if (page && !page.disabled) {
            state.page = Number(page.dataset.page);
            loadList();
            root.scrollIntoView({ block: "start", behavior: "smooth" });
            return null;
        }
        const lab = t.closest("[data-lab]");
        if (lab) return setFilter("tenantId", lab.dataset.lab);
        const edit = t.closest("[data-edit]");
        if (edit) return openDrawer(edit.dataset.edit);
        const menu = t.closest("[data-menu]");
        if (menu) {
            const user = rowById(menu.dataset.menu);
            if (user) openMenu(user, menu);
            return null;
        }
        const quick = t.closest("[data-quick]");
        if (quick) {
            const user = rowById(quick.dataset.user);
            if (user) runUserAction(quick.dataset.quick, user);
            return null;
        }
        const bulkBtn = t.closest("[data-bulk]");
        if (bulkBtn) return bulk(bulkBtn.dataset.bulk);
        if (t.closest("[data-stop]")) return null;
        const row = t.closest("tr[data-id], .umx-card[data-id]");
        if (row) return openDrawer(row.dataset.id);
        return null;
    });

    root.addEventListener("change", (e) => {
        const t = e.target;
        if (!(t instanceof Element)) return;
        if (t.matches("[data-check]")) {
            const id = t.dataset.check;
            const user = rowById(id);
            if (t.checked && user) state.selected.set(id, user);
            else state.selected.delete(id);
            root.querySelectorAll(`[data-id="${CSS.escape(id)}"]`).forEach((el) => el.classList.toggle("is-selected", t.checked));
            root.querySelectorAll(`[data-check="${CSS.escape(id)}"]`).forEach((el) => { el.checked = t.checked; });
            renderSelection();
            return;
        }
        if (t.matches("#umxSelectAll, #umxSelectAllMobile")) {
            state.rows.forEach((u) => {
                if (t.checked) state.selected.set(String(u._id), u);
                else state.selected.delete(String(u._id));
            });
            renderList();
            return;
        }
        if (t.matches("[data-active]")) {
            const user = rowById(t.dataset.active);
            if (user) setActive(user, t.checked);
            return;
        }
        if (t.matches("[data-sync-lab]")) {
            if (state.d) state.d.syncLab = t.checked;
            return;
        }
        if (t.closest("#umxDrawerBody") && t.matches("[data-path]")) {
            const rerender = ["switch", "select", "tenant"].includes(t.dataset.type);
            onFieldEdit(t, rerender);
        }
    });

    root.addEventListener("input", (e) => {
        const t = e.target;
        if (!(t instanceof Element)) return;
        if (t.id === "umxJson") {
            const d = state.d;
            d.jsonText = t.value;
            try {
                const parsed = JSON.parse(t.value);
                if (!isPlainObject(parsed)) throw new Error("the top level must be an object { … }");
                if (d.jsonTarget === "tenant" && d.tDraft) d.tDraft = parsed;
                else d.draft = parsed;
                d.jsonError = "";
            } catch (error) {
                d.jsonError = error.message;
            }
            renderJsonStatus();
            renderTabs();
            renderFoot();
            return;
        }
        if (t.matches("[data-picker-search]")) {
            clearTimeout(state.pickerTimer);
            state.pickerTimer = setTimeout(() => searchParent(t), 250);
            return;
        }
        if (t.closest("#umxDrawerBody") && t.matches("[data-path]") && ["text", "email", "phone", "number", "textarea"].includes(t.dataset.type)) {
            onFieldEdit(t, false);
        }
    });

    $("#umxSearch").addEventListener("input", (e) => {
        clearTimeout(state.searchTimer);
        state.searchTimer = setTimeout(() => {
            const value = e.target.value.trim();
            if (value === state.f.search) return;
            state.f.search = value;
            reload({ stats: false, resetPage: true });
        }, 300);
    });
    const bindSelect = (sel, key) => $(sel).addEventListener("change", (e) => setFilter(key, e.target.value));
    bindSelect("#umxRole", "role");
    bindSelect("#umxStatus", "status");
    bindSelect("#umxLab", "tenantId");
    bindSelect("#umxModel", "model");
    bindSelect("#umxPlan", "plan");
    bindSelect("#umxLayer", "layer");
    bindSelect("#umxFrom", "from");
    bindSelect("#umxTo", "to");
    $("#umxSort").addEventListener("change", (e) => {
        state.f.sort = e.target.value;
        reload({ stats: false, resetPage: true });
    });
    $("#umxLimit").addEventListener("change", (e) => {
        state.limit = Number(e.target.value) || 25;
        reload({ stats: false, resetPage: true });
    });
    $("#umxMoreBtn").addEventListener("click", () => {
        const more = $("#umxMore");
        more.hidden = !more.hidden;
        $("#umxMoreBtn").setAttribute("aria-expanded", String(!more.hidden));
    });
    $("#umxRefresh").addEventListener("click", async () => {
        await loadMeta();
        await reload({ stats: true });
        toast("Refreshed");
    });
    $("#umxExport").addEventListener("click", exportCsv);
    $("#umxDeleted").addEventListener("click", deletedDialog);
    $("#umxCopyIds").addEventListener("click", () => {
        copyText([...state.selected.keys()].join("\n")).then(() => toast(`${num(state.selected.size)} ID${state.selected.size === 1 ? "" : "s"} copied`));
    });
    $("#umxClearSel").addEventListener("click", () => {
        state.selected.clear();
        renderList();
    });
    $("#umxBackdrop").addEventListener("click", () => closeDrawer());

    const onKey = (e) => {
        if (e.key === "Escape") {
            if ($("#umxMenu").classList.contains("is-open")) return closeMenu();
            if (dialogState) {
                if (!dialogState.busy) closeDialog(null);
                return null;
            }
            const list = $("#umxDrawerBody .umx-picker-list:not([hidden])");
            if (list) {
                list.hidden = true;
                return null;
            }
            if (state.d) return closeDrawer();
            return null;
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
            e.preventDefault();
            $("#umxSearch").focus();
            $("#umxSearch").select();
            return null;
        }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s" && state.d && pendingCount()) {
            e.preventDefault();
            save();
        }
        return null;
    };
    const onDocClick = (e) => {
        if (!$("#umxMenu").classList.contains("is-open")) return;
        if (e.target instanceof Element && (e.target.closest("#umxMenu") || e.target.closest("[data-menu]"))) return;
        closeMenu();
    };
    const onScroll = (e) => {
        if (e.target instanceof Element && e.target.closest("#umxMenu")) return;
        // scroll events arrive a frame late: ignore the one caused by bringing
        // the ⋮ button into view just before the menu opened
        if (Date.now() - (state.menuOpenedAt || 0) < 250) return;
        closeMenu();
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("click", onDocClick, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", closeMenu);

    window.cleanupCurrentPage = function cleanupUserManagementPage() {
        state.destroyed = true;
        clearTimeout(state.searchTimer);
        clearTimeout(state.pickerTimer);
        clearTimeout(toastTimer);
        if (state.listAbort) state.listAbort.abort();
        document.removeEventListener("keydown", onKey);
        document.removeEventListener("click", onDocClick, true);
        window.removeEventListener("scroll", onScroll, true);
        window.removeEventListener("resize", closeMenu);
        document.documentElement.style.overflow = "";
    };

    renderStats();
    renderSkeleton();
    const loaded = Promise.all([loadMeta(), loadList({ stats: true })]).catch(() => {});
    window.subpageReady = Promise.race([loaded, new Promise((resolve) => setTimeout(resolve, 1500))]);
})();

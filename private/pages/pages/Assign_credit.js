/* ==========================================================================
   Wallet transfer (admin "Assign Credit")
   --------------------------------------------------------------------------
   One form: choose Send money / Take back, pick any franchise account, enter
   the amount, review, confirm. The lab can also add money to its own wallet.

   API (src/controllers/walletTransfer.controller.js):
     GET  /api/v1/user/wallet-transfer/accounts
     POST /api/v1/user/wallet-transfer          { targetId, direction, amount, remarks, requestKey }
     POST /api/v1/user/wallet-transfer/top-up   { amount, remarks, requestKey }
     GET  /api/v1/user/wallet-transfer/recent?account=&limit=

   Safety:
   - every confirmed transfer carries a request key. When the answer is lost
     (network drop, timeout, 5xx) the page retries with the SAME key, and a
     later identical review reuses it too, so the server can never apply the
     transfer twice. The key is dropped once a definite answer arrives;
   - the review step shows both balances before / after and the amount in
     words; Enter alone can never confirm (the dialog opens without focus on
     the confirm button);
   - balances are refreshed after every attempt and when the tab comes back.
   ========================================================================== */
(function walletTransferPage() {
    "use strict";

    // The admin shell builds the page in a hidden staging box while the old page
    // (or a refresh snapshot) is still on screen: bind to the copy being built.
    const root = (() => {
        const pages = Array.from(document.querySelectorAll("#wtxApp"));
        return (
            pages.find((p) => p.closest('[data-staging-content-box="true"]')) ||
            pages.find((p) => !p.closest('[data-lf-snapshot="true"]')) ||
            pages[0] ||
            null
        );
    })();
    if (!root || root.dataset.wtxReady === "1") return;
    root.dataset.wtxReady = "1";

    /* eslint-disable no-undef */
    const BASE = (typeof window.BASE_URL === "string" && window.BASE_URL)
        || (typeof BASE_URL !== "undefined" && BASE_URL)
        || window.location.origin;
    /* eslint-enable no-undef */
    const API = `${BASE}/api/v1/user/wallet-transfer`;
    const PENDING_STORE = "wtx:pending:v1";
    const PENDING_TTL_MS = 24 * 60 * 60 * 1000;
    const POST_TIMEOUT_MS = 30000;
    const RETRY_DELAYS_MS = [1500, 4000];
    const LIST_LIMIT = 100;
    const STALE_MS = 30000;

    const q = (selector) => root.querySelector(selector);
    const part = (name) => root.querySelector(`[data-wtx="${name}"]`);
    const el = {
        selfBalance: part("selfBalance"),
        topupBtn: q('[data-act="topup"]'),
        notice: part("notice"),
        modeButtons: Array.from(root.querySelectorAll(".wtx-seg [data-mode]")),
        accountLabel: part("accountLabel"),
        account: q("#wtxAccount"),
        list: q("#wtxAccountList"),
        clearBtn: q('[data-act="clear-account"]'),
        picked: part("picked"),
        amount: q("#wtxAmount"),
        amountBox: part("amountBox"),
        amountHint: part("amountHint"),
        fullBtn: q('[data-act="full"]'),
        note: q("#wtxNote"),
        preview: part("preview"),
        reviewBtn: q('[data-act="review"]'),
        feed: part("feed"),
        feedScope: part("feedScope"),
        dialog: part("dialog"),
        dialogBody: part("dialogBody"),
        toast: part("toast"),
    };

    /* ------------------------------------------------------------ helpers */
    const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const round2 = (n) => {
        const value = Math.round((Number(n) || 0) * 100) / 100;
        return value === 0 ? 0 : value;
    };
    const nf2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const rupees = (n) => `${round2(n) < 0 ? "-" : ""}₹${nf2.format(Math.abs(round2(n)))}`;
    const ROLE_LABELS = { admin: "Lab", superFranchisee: "Super franchisee", franchisee: "Franchisee", subFranchisee: "Sub franchisee", staff: "Staff" };
    const roleLabel = (role) => ROLE_LABELS[role] || "";
    const cleanNote = (v) => String(v || "").replace(/\s+/g, " ").trim().slice(0, 300);
    const wait = (ms) => new Promise((resolve) => { const id = setTimeout(resolve, ms); state.timers.add(id); });

    /** "5,000.50" / "₹ 5000" -> 5000.5 ; anything else -> NaN ; "" -> null */
    function parseAmountText(text) {
        const raw = String(text || "").replace(/[₹,\s]/g, "");
        if (!raw) return null;
        if (!/^(\d{1,12}(\.\d{0,2})?|\.\d{1,2})$/.test(raw)) return NaN;
        return round2(Number(raw));
    }

    const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve",
        "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
    const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
    const words99 = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ""}`);
    const words999 = (n) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : "", n % 100 ? words99(n % 100) : ""].filter(Boolean).join(" ");
    function wordsInt(n) {
        if (!n) return "Zero";
        const crore = Math.floor(n / 1e7);
        const lakh = Math.floor((n % 1e7) / 1e5);
        const thousand = Math.floor((n % 1e5) / 1e3);
        const rest = n % 1e3;
        return [
            crore ? `${wordsInt(crore)} Crore` : "",
            lakh ? `${words99(lakh)} Lakh` : "",
            thousand ? `${words99(thousand)} Thousand` : "",
            rest ? words999(rest) : "",
        ].filter(Boolean).join(" ");
    }
    /** Indian cheque style: "Rupees Five Thousand and Fifty Paise Only". */
    function amountInWords(amount) {
        const paiseTotal = Math.round((Number(amount) || 0) * 100);
        const whole = Math.floor(paiseTotal / 100);
        const paise = paiseTotal % 100;
        const text = [whole ? `Rupees ${wordsInt(whole)}` : "", paise ? `${words99(paise)} Paise` : ""].filter(Boolean).join(" and ");
        return text ? `${text} Only` : "";
    }

    const timeFmt = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
    const dayFmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short" });
    const dayYearFmt = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric" });
    function fmtWhen(value) {
        const d = new Date(value);
        if (Number.isNaN(d.getTime())) return "";
        const now = new Date();
        const yesterday = new Date(now);
        yesterday.setDate(now.getDate() - 1);
        const time = timeFmt.format(d).toLowerCase();
        if (d.toDateString() === now.toDateString()) return `Today, ${time}`;
        if (d.toDateString() === yesterday.toDateString()) return `Yesterday, ${time}`;
        return `${(d.getFullYear() === now.getFullYear() ? dayFmt : dayYearFmt).format(d)}, ${time}`;
    }

    /** Request key: random, works on plain http too (randomUUID needs https). */
    function newRequestKey() {
        try {
            if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
        } catch { /* insecure context */ }
        const bytes = new Uint8Array(16);
        if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
        else for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
        return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    }

    /* ------------------------------------------------------------ state */
    const state = {
        mode: "send",
        self: null,
        accounts: [],
        byId: new Map(),
        maxAmount: 10000000,
        loaded: false,
        loadedAt: 0,
        accountId: "",
        listOpen: false,
        visible: [],
        activeIndex: -1,
        feedSeq: 0,
        busy: false,
        dialog: null,
        destroyed: false,
        controllers: new Set(),
        timers: new Set(),
    };
    const selfLabel = () => (state.self && state.self.role !== "admin" ? "Your wallet" : "Lab wallet");
    const pickedAccount = () => state.byId.get(state.accountId) || null;

    /* ------------------------------------------------------------ pending keys */
    // fingerprint -> { key, at }: a key whose result never arrived.
    function readPending() {
        try {
            const map = JSON.parse(window.sessionStorage.getItem(PENDING_STORE) || "{}") || {};
            const now = Date.now();
            Object.keys(map).forEach((fp) => { if (!map[fp] || now - map[fp].at > PENDING_TTL_MS) delete map[fp]; });
            return map;
        } catch {
            return {};
        }
    }
    function writePending(map) {
        try { window.sessionStorage.setItem(PENDING_STORE, JSON.stringify(map)); } catch { /* storage blocked */ }
    }
    const pendingKeyFor = (fp) => (readPending()[fp] || {}).key || "";
    function rememberPending(fp, key) {
        const map = readPending();
        map[fp] = { key, at: Date.now() };
        writePending(map);
    }
    function forgetPending(fp) {
        const map = readPending();
        if (map[fp]) {
            delete map[fp];
            writePending(map);
        }
    }
    const fingerprint = (type, mode, accountId, amount) =>
        [state.self ? state.self.id : "", type, mode, accountId || "", round2(amount).toFixed(2)].join("|");

    /* ------------------------------------------------------------ api */
    function messageFor(status, payload) {
        if (status === 401) return "Your session has expired. Please sign in again.";
        if (payload && payload.message && typeof payload.message === "string") return payload.message;
        if (status === 403) return "You do not have permission to do this.";
        if (status >= 500) return "The server had a problem. Please try again.";
        return `Request failed (HTTP ${status}).`;
    }

    async function api(path, { method = "GET", body = null, silent = false, timeout = 20000 } = {}) {
        const controller = new AbortController();
        state.controllers.add(controller);
        const timer = setTimeout(() => controller.abort(), timeout);
        let response;
        try {
            response = await fetch(`${API}${path}`, {
                method,
                cache: "no-store",
                headers: body ? { "Content-Type": "application/json" } : undefined,
                body: body ? JSON.stringify(body) : undefined,
                signal: controller.signal,
                ...(silent ? { __topLoaderSilent: true } : {}),
            });
        } catch (error) {
            const err = new Error(error && error.name === "AbortError"
                ? "The server took too long to answer."
                : "Could not reach the server. Check the internet connection.");
            err.unknown = true;
            throw err;
        } finally {
            clearTimeout(timer);
            state.controllers.delete(controller);
        }
        let payload = null;
        try { payload = await response.json(); } catch { payload = null; }
        if (response.ok && payload && payload.success !== false) return payload;
        const err = new Error(messageFor(response.status, payload));
        err.status = response.status;
        // 5xx may come from a proxy while the server is still working: outcome unknown.
        err.unknown = response.status >= 500 || response.ok;
        throw err;
    }

    /* ------------------------------------------------------------ loading */
    async function loadAccounts({ silent = false } = {}) {
        const payload = await api("/accounts", { silent });
        if (state.destroyed) return;
        const data = payload.data || {};
        state.self = data.self || null;
        state.maxAmount = Number(data.maxAmount) || state.maxAmount;
        state.accounts = (data.accounts || []).map((a) => ({
            ...a,
            balance: round2(a.balance),
            haystack: [a.name, a.username, roleLabel(a.role), a.parentName, a.isActive ? "" : "inactive"].join(" ").toLowerCase(),
        }));
        state.byId = new Map(state.accounts.map((a) => [a.id, a]));
        state.loaded = true;
        state.loadedAt = Date.now();
        if (state.accountId && !state.byId.has(state.accountId)) {
            state.accountId = "";
            el.account.value = "";
        }
        hideNotice();
        renderAccountInput();
        renderSelf();
        renderPicked();
        renderForm();
        if (state.listOpen) renderList();
    }

    async function loadFeed({ silent = true } = {}) {
        const forId = state.accountId;
        const seq = ++state.feedSeq;
        const account = pickedAccount();
        el.feedScope.textContent = account ? `With ${account.name}` : "All accounts";
        if (!silent) renderFeedSkeleton();
        try {
            const payload = await api(`/recent?limit=20${forId ? `&account=${encodeURIComponent(forId)}` : ""}`, { silent });
            if (state.destroyed || seq !== state.feedSeq) return;
            renderFeed(payload.data || []);
        } catch (error) {
            if (state.destroyed || seq !== state.feedSeq) return;
            el.feed.innerHTML = `<li class="wtx-empty"><i class="fa-solid fa-circle-exclamation"></i>${esc(error.message)}<br><button type="button" class="wtx-link" data-act="refresh">Try again</button></li>`;
        }
    }

    async function refreshAll({ silent = true } = {}) {
        const [accounts] = await Promise.allSettled([loadAccounts({ silent }), loadFeed({ silent })]);
        if (state.destroyed) return;
        if (accounts.status === "rejected") {
            showNotice(`Balances could not be loaded: ${accounts.reason && accounts.reason.message}`);
        }
    }

    function showNotice(text) {
        el.notice.innerHTML = `<i class="fa-solid fa-circle-exclamation"></i><span>${esc(text)}</span><button type="button" class="wtx-link" data-act="refresh">Retry</button>`;
        el.notice.hidden = false;
    }
    function hideNotice() {
        el.notice.hidden = true;
        el.notice.innerHTML = "";
    }

    let toastTimer = null;
    function toast(text) {
        el.toast.textContent = text;
        el.toast.hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { el.toast.hidden = true; }, 3500);
    }

    /* ------------------------------------------------------------ rendering */
    function renderSelf() {
        el.selfBalance.textContent = state.self ? rupees(state.self.balance) : "—";
        el.selfBalance.previousElementSibling.textContent = selfLabel();
        el.topupBtn.hidden = !(state.self && state.self.canTopUp);
    }

    function renderAccountInput() {
        const input = el.account;
        if (!state.loaded) {
            input.disabled = true;
            input.placeholder = "Loading accounts…";
            return;
        }
        input.disabled = !state.accounts.length;
        input.placeholder = state.accounts.length
            ? "Search by name, username or role"
            : "No franchise accounts yet";
        const account = pickedAccount();
        if (account && document.activeElement !== input) input.value = account.name;
        el.clearBtn.hidden = !account && !input.value;
    }

    function renderPicked() {
        const account = pickedAccount();
        if (!account) {
            if (state.loaded && !state.accounts.length) {
                el.picked.innerHTML = "<span>Create a franchise account first (Franchisee &rsaquo; Add Franchisee).</span>";
                el.picked.hidden = false;
            } else {
                el.picked.hidden = true;
                el.picked.innerHTML = "";
            }
            return;
        }
        const sub = [account.username, account.parentName ? `under ${account.parentName}` : "",
            account.overdraftAllowed ? `overdraft up to ${rupees(account.overdraftLimit)}` : ""].filter(Boolean).join(" · ");
        el.picked.innerHTML = `
            <div>
                <div><b>${esc(account.name)}</b><span class="wtx-tag">${esc(roleLabel(account.role))}</span>${account.isActive ? "" : '<span class="wtx-tag is-warn">Inactive</span>'}</div>
                <div>${esc(sub)}</div>
            </div>
            <div>Balance <b class="wtx-num">${esc(rupees(account.balance))}</b></div>`;
        el.picked.hidden = false;
    }

    function renderList() {
        const picked = pickedAccount();
        // Showing the chosen name is not a search: list everything until the user types.
        const query = picked && el.account.value === picked.name ? "" : el.account.value.trim().toLowerCase();
        const terms = query.split(/\s+/).filter(Boolean);
        const matches = state.accounts.filter((a) => terms.every((t) => a.haystack.includes(t)));
        state.visible = matches.slice(0, LIST_LIMIT);
        if (state.activeIndex >= state.visible.length) state.activeIndex = state.visible.length - 1;

        let html = state.visible.map((a, index) => {
            const sub = [a.username, a.parentName ? `under ${a.parentName}` : ""].filter(Boolean).join(" · ");
            return `<li class="wtx-opt${index === state.activeIndex ? " is-active" : ""}" role="option" id="wtxOpt-${esc(a.id)}" data-id="${esc(a.id)}" aria-selected="${a.id === state.accountId}">
                <span class="wtx-opt-name">${esc(a.name)}<span class="wtx-tag">${esc(roleLabel(a.role))}</span>${a.isActive ? "" : '<span class="wtx-tag is-warn">Inactive</span>'}</span>
                <span class="wtx-opt-sub">${esc(sub)}</span>
                <span class="wtx-opt-bal wtx-num${a.balance < 0 ? " is-neg" : ""}">${esc(rupees(a.balance))}</span>
            </li>`;
        }).join("");
        if (!matches.length) {
            html = `<li class="wtx-list-note">${state.accounts.length ? `No account matches “${esc(el.account.value.trim())}”.` : "No franchise accounts yet."}</li>`;
        } else if (matches.length > state.visible.length) {
            html += `<li class="wtx-list-note">Showing ${state.visible.length} of ${matches.length}. Type to narrow down.</li>`;
        }
        el.list.innerHTML = html;
        const active = state.visible[state.activeIndex];
        if (active) {
            el.account.setAttribute("aria-activedescendant", `wtxOpt-${active.id}`);
            const node = el.list.querySelector(`[data-id="${CSS.escape(active.id)}"]`);
            if (node) node.scrollIntoView({ block: "nearest" });
        } else {
            el.account.removeAttribute("aria-activedescendant");
        }
    }

    function openList() {
        if (!state.loaded || !state.accounts.length) return;
        if (!state.listOpen && state.accountId && state.activeIndex < 0) {
            state.activeIndex = Math.max(-1, state.accounts.findIndex((a) => a.id === state.accountId));
            if (state.activeIndex >= LIST_LIMIT) state.activeIndex = -1;
        }
        state.listOpen = true;
        el.list.hidden = false;
        el.account.setAttribute("aria-expanded", "true");
        renderList();
    }
    function closeList() {
        state.listOpen = false;
        state.activeIndex = -1;
        el.list.hidden = true;
        el.account.setAttribute("aria-expanded", "false");
        el.account.removeAttribute("aria-activedescendant");
    }

    function pickAccount(id, { focusAmount = true } = {}) {
        if (!state.byId.has(id)) return;
        const changed = id !== state.accountId;
        state.accountId = id;
        el.account.value = state.byId.get(id).name;
        closeList();
        renderAccountInput();
        renderPicked();
        renderForm();
        if (changed) loadFeed();
        if (focusAmount) el.amount.focus();
    }
    function clearAccount() {
        const had = Boolean(state.accountId);
        state.accountId = "";
        el.account.value = "";
        renderAccountInput();
        renderPicked();
        renderForm();
        if (had) loadFeed();
    }

    function setMode(mode) {
        if (mode !== "send" && mode !== "reclaim") return;
        state.mode = mode;
        el.modeButtons.forEach((b) => {
            const on = b.dataset.mode === mode;
            b.setAttribute("aria-checked", String(on));
            b.tabIndex = on ? 0 : -1;
        });
        el.accountLabel.textContent = mode === "send" ? "Send to" : "Take back from";
        renderForm();
    }

    /** The form as it stands: values and the first problem, if any. */
    function readForm() {
        const account = pickedAccount();
        const raw = el.amount.value.trim();
        const amount = parseAmountText(raw);
        const self = state.self;
        let error = "";
        let action = "";
        if (raw && !(amount > 0)) {
            error = "Enter an amount greater than ₹0, with at most 2 decimals.";
        } else if (amount > state.maxAmount) {
            error = `One transfer can be at most ${rupees(state.maxAmount)}.`;
        } else if (amount > 0 && state.mode === "send" && self && amount > self.balance) {
            error = `${selfLabel()} has only ${rupees(self.balance)}.`;
            action = self.canTopUp ? "topup" : "";
        } else if (amount > 0 && state.mode === "reclaim" && account && amount > Math.max(0, account.balance)) {
            error = account.balance > 0
                ? `${account.name} has only ${rupees(account.balance)}.`
                : `${account.name} has no balance to take back.`;
        }
        return {
            account,
            amount: amount > 0 ? amount : 0,
            error,
            action,
            note: cleanNote(el.note.value),
            ok: Boolean(self && account && amount > 0 && !error && !state.busy),
        };
    }

    /** Before / after rows for both wallets. */
    function flows(mode, account, amount) {
        const self = state.self;
        if (!self || !account) return [];
        const selfRow = { name: selfLabel(), from: self.balance, to: round2(self.balance + (mode === "send" ? -amount : amount)) };
        const accountRow = { name: account.name, from: account.balance, to: round2(account.balance + (mode === "send" ? amount : -amount)) };
        return mode === "send" ? [selfRow, accountRow] : [accountRow, selfRow];
    }
    const flowsHtml = (rows) => rows.map((r) => `
        <div class="wtx-flow">
            <span class="wtx-flow-name">${esc(r.name)}</span>
            <span class="wtx-flow-from wtx-num">${esc(rupees(r.from))}</span>
            <i class="fa-solid fa-arrow-right" aria-hidden="true"></i>
            <span class="wtx-flow-to wtx-num ${r.to > r.from ? "is-up" : "is-down"}">${esc(rupees(r.to))}</span>
        </div>`).join("");

    function renderForm() {
        const form = readForm();
        const account = form.account;

        // amount hint: problem > amount in words > what is available
        let hint = "";
        if (form.error) {
            hint = esc(form.error);
            // ("Full balance" for a take back is already inside the amount field)
            if (form.action === "topup") hint += ' <button type="button" class="wtx-link" data-act="topup">Add money</button>';
        } else if (form.amount > 0) {
            hint = esc(amountInWords(form.amount));
        } else if (state.mode === "send" && state.self) {
            hint = `Available in ${esc(selfLabel().toLowerCase())}: <b class="wtx-num">${esc(rupees(state.self.balance))}</b>`;
        } else if (state.mode === "reclaim" && account) {
            hint = account.balance > 0
                ? `Available to take back: <b class="wtx-num">${esc(rupees(account.balance))}</b>`
                : `${esc(account.name)} has no balance to take back.`;
        }
        el.amountHint.innerHTML = hint;
        el.amountHint.classList.toggle("is-error", Boolean(form.error));
        el.amountBox.classList.toggle("is-invalid", Boolean(form.error));
        el.amount.setAttribute("aria-invalid", String(Boolean(form.error)));
        el.fullBtn.hidden = !(state.mode === "reclaim" && account && account.balance > 0);

        if (account && form.amount > 0 && !form.error) {
            el.preview.innerHTML = flowsHtml(flows(state.mode, account, form.amount));
            el.preview.hidden = false;
        } else {
            el.preview.hidden = true;
            el.preview.innerHTML = "";
        }

        el.reviewBtn.disabled = !form.ok;
        el.reviewBtn.textContent = state.mode === "send" ? "Review & send" : "Review & take back";
    }

    const FEED_KINDS = {
        send: { icon: "fa-arrow-up", title: (n) => `Sent to <b>${n}</b>` },
        reclaim: { icon: "fa-arrow-down", title: (n) => `Taken back from <b>${n}</b>` },
        topup: { icon: "fa-plus", title: () => "Added to lab wallet" },
        received: { icon: "fa-arrow-down", title: (n) => `Received from <b>${n}</b>` },
        deducted: { icon: "fa-arrow-up", title: (n) => `Taken back by <b>${n}</b>` },
    };
    function renderFeed(rows) {
        if (!rows.length) {
            el.feed.innerHTML = `<li class="wtx-empty"><i class="fa-solid fa-clock-rotate-left"></i>${state.accountId ? "No transfers with this account yet." : "No transfers yet."}</li>`;
            return;
        }
        el.feed.innerHTML = rows.map((r) => {
            const kind = FEED_KINDS[r.kind] || FEED_KINDS[r.type === "debit" ? "send" : "reclaim"];
            const tone = r.type === "debit" ? "is-out" : "is-in";
            const name = esc(r.counterpart ? r.counterpart.name : "");
            const meta = [
                fmtWhen(r.createdAt),
                r.counterpart && r.counterpart.role ? roleLabel(r.counterpart.role) : "",
                r.performedBy ? `by ${r.performedBy}` : "",
                r.remarks ? `“${r.remarks}”` : "",
            ].filter(Boolean).join(" · ");
            return `<li class="wtx-feed-item" title="${esc(`Transaction ${r.transactionId}`)}">
                <span class="wtx-feed-icon ${tone}"><i class="fa-solid ${kind.icon}"></i></span>
                <div style="min-width:0">
                    <div class="wtx-feed-title">${kind.title(name)}</div>
                    <div class="wtx-feed-meta">${esc(meta)}</div>
                </div>
                <div class="wtx-feed-amt wtx-num ${tone}">${r.type === "debit" ? "−" : "+"}${esc(rupees(r.amount))}${r.balanceAfter === null || r.balanceAfter === undefined ? "" : `<small>Bal ${esc(rupees(r.balanceAfter))}</small>`}</div>
            </li>`;
        }).join("");
    }
    function renderFeedSkeleton() {
        el.feed.innerHTML = Array.from({ length: 4 }, () => `
            <li class="wtx-feed-item" aria-hidden="true">
                <span class="wtx-feed-icon"></span>
                <div><div class="wtx-skel" style="width:60%"></div><div class="wtx-skel" style="width:40%;margin-top:6px"></div></div>
                <div class="wtx-skel" style="width:70px"></div>
            </li>`).join("");
    }

    /* ------------------------------------------------------------ dialog */
    function openDialog() {
        if (el.dialog.open) return;
        if (typeof el.dialog.showModal === "function") el.dialog.showModal();
        else el.dialog.setAttribute("open", "");
    }
    function closeDialog() {
        if (state.busy) return;
        if (el.dialog.open) {
            if (typeof el.dialog.close === "function") el.dialog.close();
            else el.dialog.removeAttribute("open");
        }
        const wasDone = state.dialog && state.dialog.phase === "done";
        state.dialog = null;
        el.dialogBody.innerHTML = "";
        if (wasDone || el.amount === document.activeElement || !document.activeElement || document.activeElement === document.body) {
            if (!el.amount.disabled) el.amount.focus();
        }
    }

    function startReview() {
        const form = readForm();
        if (!form.ok || state.dialog) return;
        const account = { ...form.account };
        const fp = fingerprint("transfer", state.mode, account.id, form.amount);
        state.dialog = {
            type: "transfer",
            mode: state.mode,
            account,
            amount: form.amount,
            note: form.note,
            fp,
            key: pendingKeyFor(fp) || newRequestKey(),
            flows: flows(state.mode, account, form.amount),
            phase: "review",
        };
        renderDialog();
        openDialog();
        el.dialogBody.focus(); // Enter alone must not confirm a money transfer
    }

    function startTopUp() {
        if (state.dialog || !(state.self && state.self.canTopUp)) return;
        state.dialog = { type: "topup", phase: "edit", amount: 0, note: "", fp: "", key: "" };
        renderDialog();
        openDialog();
        const input = el.dialogBody.querySelector('[data-d="amount"]');
        if (input) input.focus();
    }

    const spinner = '<i class="fa-solid fa-spinner wtx-spin" aria-hidden="true"></i>';

    function renderDialog() {
        const d = state.dialog;
        if (!d) return;
        const isTopUp = d.type === "topup";
        const send = d.mode === "send";
        let html = "";

        if (d.phase === "edit") {
            html = `
                <div>
                    <h2 class="wtx-dialog-title" id="wtxDialogTitle">Add money to ${esc(selfLabel().toLowerCase())}</h2>
                    <p class="wtx-dialog-lead">Money received by the lab. It is added to the lab wallet and written to the ledger.</p>
                </div>
                <div class="wtx-field">
                    <label class="wtx-label" for="wtxTopupAmount">Amount</label>
                    <div class="wtx-control wtx-amount" data-d="amountBox">
                        <span class="wtx-rupee" aria-hidden="true">₹</span>
                        <input id="wtxTopupAmount" data-d="amount" type="text" inputmode="decimal" autocomplete="off" placeholder="0.00" maxlength="16" value="${d.amount ? esc(String(d.amount)) : ""}">
                    </div>
                    <div class="wtx-hint" data-d="hint" aria-live="polite"></div>
                </div>
                <div class="wtx-field">
                    <label class="wtx-label" for="wtxTopupNote">Note <span class="wtx-optional">(optional)</span></label>
                    <div class="wtx-control"><input id="wtxTopupNote" data-d="note" type="text" maxlength="300" autocomplete="off" placeholder="e.g. Bank deposit, cheque no. 1123" value="${esc(d.note)}"></div>
                </div>
                <div class="wtx-preview" data-d="preview" hidden></div>
                <div class="wtx-actions">
                    <button type="button" class="wtx-btn" data-dact="close">Cancel</button>
                    <button type="button" class="wtx-btn wtx-btn-primary" data-dact="confirm" disabled>Add money</button>
                </div>`;
        } else if (d.phase === "review") {
            const a = d.account;
            const accountSub = [roleLabel(a.role), a.username].filter(Boolean).join(" · ");
            const party = (name, sub) => `${esc(name)}${sub ? `<small>${esc(sub)}</small>` : ""}`;
            html = `
                <div>
                    <h2 class="wtx-dialog-title" id="wtxDialogTitle">${send ? "Send money" : "Take money back"}</h2>
                    <p class="wtx-dialog-lead">Check the details. This cannot be undone, only reversed by a new transfer.</p>
                </div>
                <div>
                    <div class="wtx-big wtx-num">${esc(rupees(d.amount))}</div>
                    <div class="wtx-words">${esc(amountInWords(d.amount))}</div>
                </div>
                <dl class="wtx-rows">
                    <div class="wtx-row"><dt>From</dt><dd>${send ? party(selfLabel(), "") : party(a.name, accountSub)}</dd></div>
                    <div class="wtx-row"><dt>To</dt><dd>${send ? party(a.name, accountSub) : party(selfLabel(), "")}</dd></div>
                    <div class="wtx-row"><dt>Note</dt><dd>${d.note ? esc(d.note) : "—"}</dd></div>
                </dl>
                <div><div class="wtx-label" style="margin-bottom:4px">Balances after</div><div class="wtx-preview">${flowsHtml(d.flows)}</div></div>
                ${a.isActive ? "" : '<div class="wtx-alert is-warn"><i class="fa-solid fa-triangle-exclamation"></i><span>This account is inactive.</span></div>'}
                <div class="wtx-actions">
                    <button type="button" class="wtx-btn" data-dact="close">Cancel</button>
                    <button type="button" class="wtx-btn wtx-btn-primary" data-dact="confirm">${send ? "Confirm & send" : "Confirm & take back"}</button>
                </div>`;
        } else if (d.phase === "working") {
            const what = isTopUp
                ? `Adding ${rupees(d.amount)} to the lab wallet…`
                : send ? `Sending ${rupees(d.amount)} to ${d.account.name}…` : `Taking back ${rupees(d.amount)} from ${d.account.name}…`;
            html = `
                <div class="wtx-done">
                    <span class="wtx-done-icon" style="background:var(--wtx-accent-soft);color:var(--wtx-accent)">${spinner}</span>
                    <h2 class="wtx-dialog-title" id="wtxDialogTitle">${esc(what)}</h2>
                    <p class="wtx-dialog-lead">${d.retrying ? "The connection is slow. Retrying safely, it will not be done twice." : "Please keep this page open."}</p>
                </div>`;
        } else if (d.phase === "done") {
            const r = d.result || {};
            const title = d.duplicate
                ? "Already done earlier"
                : isTopUp
                    ? `${rupees(r.amount)} added`
                    : send ? `${rupees(r.amount)} sent` : `${rupees(r.amount)} taken back`;
            const lead = d.duplicate
                ? "This transfer was saved before the connection dropped. It was not done twice."
                : isTopUp ? "The lab wallet and the ledger are updated." : `${send ? "To" : "From"} ${d.account.name}. Both wallets and both ledgers are updated.`;
            const rows = isTopUp
                ? `<div class="wtx-row"><dt>${esc(selfLabel())}</dt><dd class="wtx-num">${esc(rupees(r.balance))}</dd></div>`
                : `<div class="wtx-row"><dt>${esc(d.account.name)}</dt><dd class="wtx-num">${esc(rupees(r.targetWallet))}</dd></div>
                   <div class="wtx-row"><dt>${esc(selfLabel())}</dt><dd class="wtx-num">${esc(rupees(r.accountWallet))}</dd></div>`;
            html = `
                <div class="wtx-done">
                    <span class="wtx-done-icon"><i class="fa-solid fa-check"></i></span>
                    <h2 class="wtx-dialog-title wtx-num" id="wtxDialogTitle">${esc(title)}</h2>
                    <p class="wtx-dialog-lead">${esc(lead)}</p>
                    <span class="wtx-txn">${esc(r.transactionId || "")}<button type="button" class="wtx-clear" data-dact="copy" title="Copy transaction id" aria-label="Copy transaction id"><i class="fa-solid fa-copy"></i></button></span>
                </div>
                <div><div class="wtx-label" style="margin-bottom:4px">New balances</div><dl class="wtx-rows">${rows}</dl></div>
                <div class="wtx-actions"><button type="button" class="wtx-btn wtx-btn-primary" data-dact="close">Done</button></div>`;
        } else if (d.phase === "unknown") {
            html = `
                <div>
                    <h2 class="wtx-dialog-title" id="wtxDialogTitle">Could not confirm</h2>
                    <p class="wtx-dialog-lead">${esc(d.error || "The server did not answer.")}</p>
                </div>
                <div class="wtx-alert is-warn"><i class="fa-solid fa-triangle-exclamation"></i>
                    <span>The ${isTopUp ? "top-up" : "transfer"} may or may not have gone through. Trying again is safe: the server recognises this request and will never apply it twice.</span></div>
                <div class="wtx-actions">
                    <button type="button" class="wtx-btn" data-dact="close">Close</button>
                    <button type="button" class="wtx-btn wtx-btn-primary" data-dact="confirm">Try again</button>
                </div>`;
        } else if (d.phase === "failed") {
            html = `
                <div>
                    <h2 class="wtx-dialog-title" id="wtxDialogTitle">${isTopUp ? "Money not added" : "Transfer not done"}</h2>
                    <p class="wtx-dialog-lead">No money was moved.</p>
                </div>
                <div class="wtx-alert is-error"><i class="fa-solid fa-circle-exclamation"></i><span>${esc(d.error)}</span></div>
                <div class="wtx-actions"><button type="button" class="wtx-btn wtx-btn-primary" data-dact="close">Close</button></div>`;
        }
        el.dialogBody.innerHTML = html;
        el.dialogBody.tabIndex = -1;
        if (d.phase === "edit") updateTopUpEdit();
        if (d.phase === "done" || d.phase === "failed") {
            const done = el.dialogBody.querySelector('[data-dact="close"]');
            if (done) done.focus();
        }
    }

    /** Top-up dialog: validation, words and preview while typing. */
    function updateTopUpEdit() {
        const d = state.dialog;
        if (!d || d.phase !== "edit") return;
        const input = el.dialogBody.querySelector('[data-d="amount"]');
        const raw = input ? input.value.trim() : "";
        const amount = parseAmountText(raw);
        let error = "";
        if (raw && !(amount > 0)) error = "Enter an amount greater than ₹0, with at most 2 decimals.";
        else if (amount > state.maxAmount) error = `One top-up can be at most ${rupees(state.maxAmount)}.`;
        d.amount = amount > 0 && !error ? amount : 0;
        d.note = cleanNote((el.dialogBody.querySelector('[data-d="note"]') || {}).value);

        const hint = el.dialogBody.querySelector('[data-d="hint"]');
        hint.textContent = error || (d.amount ? amountInWords(d.amount) : `Now in ${selfLabel().toLowerCase()}: ${rupees(state.self ? state.self.balance : 0)}`);
        hint.classList.toggle("is-error", Boolean(error));
        el.dialogBody.querySelector('[data-d="amountBox"]').classList.toggle("is-invalid", Boolean(error));
        const preview = el.dialogBody.querySelector('[data-d="preview"]');
        if (d.amount && state.self) {
            preview.innerHTML = flowsHtml([{ name: selfLabel(), from: state.self.balance, to: round2(state.self.balance + d.amount) }]);
            preview.hidden = false;
        } else {
            preview.hidden = true;
        }
        const confirm = el.dialogBody.querySelector('[data-dact="confirm"]');
        confirm.disabled = !d.amount;
        confirm.textContent = d.amount ? `Add ${rupees(d.amount)}` : "Add money";
    }

    async function runDialog() {
        const d = state.dialog;
        if (!d || state.busy) return;
        if (d.phase === "edit") {
            if (!d.amount) return;
            d.fp = fingerprint("topup", "topup", "", d.amount);
            d.key = pendingKeyFor(d.fp) || newRequestKey();
        } else if (d.phase !== "review" && d.phase !== "unknown") {
            return;
        }

        state.busy = true;
        d.phase = "working";
        d.retrying = false;
        renderDialog();
        renderForm();
        rememberPending(d.fp, d.key);

        const isTopUp = d.type === "topup";
        const body = isTopUp
            ? { amount: d.amount, remarks: d.note, requestKey: d.key }
            : { targetId: d.account.id, direction: d.mode, amount: d.amount, remarks: d.note, requestKey: d.key };

        let outcome = null;
        for (let attempt = 0; ; attempt += 1) {
            try {
                const payload = await api(isTopUp ? "/top-up" : "", { method: "POST", body, timeout: POST_TIMEOUT_MS });
                outcome = { ok: true, payload };
                break;
            } catch (error) {
                if (state.destroyed) return;
                if (error.unknown && attempt < RETRY_DELAYS_MS.length) {
                    d.retrying = true;
                    renderDialog();
                    await wait(RETRY_DELAYS_MS[attempt]);
                    if (state.destroyed) return;
                    continue;
                }
                outcome = { ok: false, error };
                break;
            }
        }
        state.busy = false;
        if (state.destroyed || state.dialog !== d) return;

        if (outcome.ok) {
            forgetPending(d.fp);
            const data = outcome.payload.data || {};
            d.result = data;
            d.duplicate = Boolean(data.duplicate);
            d.phase = "done";
            if (state.self) state.self.balance = round2(isTopUp ? data.balance : data.accountWallet);
            if (!isTopUp) {
                const account = state.byId.get(d.account.id);
                if (account && data.targetWallet !== null && data.targetWallet !== undefined) account.balance = round2(data.targetWallet);
                el.amount.value = "";
                el.note.value = "";
            }
        } else if (outcome.error.unknown) {
            d.phase = "unknown";
            d.error = outcome.error.message;
        } else {
            // A definite "no" from the server: nothing moved, the key is spent.
            forgetPending(d.fp);
            d.phase = "failed";
            d.error = outcome.error.message;
        }
        renderSelf();
        renderPicked();
        renderForm();
        renderDialog();
        refreshAll({ silent: true });
    }

    async function copyTransactionId() {
        const id = state.dialog && state.dialog.result ? String(state.dialog.result.transactionId || "") : "";
        if (!id) return;
        try {
            await navigator.clipboard.writeText(id);
        } catch {
            const area = document.createElement("textarea");
            area.value = id;
            area.setAttribute("readonly", "");
            area.style.position = "fixed";
            area.style.opacity = "0";
            el.dialogBody.appendChild(area);
            area.select();
            try { document.execCommand("copy"); } catch { /* nothing else to try */ }
            area.remove();
        }
        toast("Transaction id copied");
    }

    function openHistory() {
        if (typeof window.loadPage === "function") window.loadPage("Credit_history");
        else window.location.search = "?page=Credit_history";
    }

    /* ------------------------------------------------------------ amount typing */
    /** Keeps only digits and one dot with at most 2 decimals ("5,000" pasted -> "5000"). */
    function sanitizeAmount(input) {
        const before = input.value;
        let v = before.replace(/[^\d.]/g, "");
        const dot = v.indexOf(".");
        if (dot >= 0) v = `${v.slice(0, dot + 1)}${v.slice(dot + 1).replace(/\./g, "").slice(0, 2)}`;
        v = v.replace(/^0+(?=\d)/, "");
        if (v !== before) input.value = v;
    }

    /* ------------------------------------------------------------ events */
    root.addEventListener("click", (event) => {
        if (state.destroyed) return;
        const actEl = event.target.closest("[data-act]");
        const modeEl = event.target.closest(".wtx-seg [data-mode]");
        if (modeEl) {
            setMode(modeEl.dataset.mode);
            return;
        }
        if (!actEl || !root.contains(actEl) || el.dialog.contains(actEl)) return;
        switch (actEl.dataset.act) {
            case "review": startReview(); break;
            case "topup": startTopUp(); break;
            case "clear-account": clearAccount(); el.account.focus(); break;
            case "full": {
                const account = pickedAccount();
                if (account && account.balance > 0) {
                    el.amount.value = round2(account.balance).toFixed(2);
                    renderForm();
                    el.amount.focus();
                }
                break;
            }
            case "refresh": refreshAll({ silent: false }); break;
            case "history": openHistory(); break;
            default: break;
        }
    });

    // radio group keyboard: arrows move between Send / Take back
    root.querySelector(".wtx-seg").addEventListener("keydown", (event) => {
        if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
        event.preventDefault();
        const next = state.mode === "send" ? "reclaim" : "send";
        setMode(next);
        const button = el.modeButtons.find((b) => b.dataset.mode === next);
        if (button) button.focus();
    });

    el.account.addEventListener("focus", () => {
        openList();
        el.account.select();
    });
    el.account.addEventListener("input", () => {
        const account = pickedAccount();
        if (account && el.account.value !== account.name) {
            state.accountId = "";
            renderPicked();
            renderForm();
            loadFeed();
        }
        state.activeIndex = el.account.value.trim() ? 0 : -1;
        el.clearBtn.hidden = !el.account.value;
        openList();
    });
    el.account.addEventListener("keydown", (event) => {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!state.listOpen) openList();
            const count = state.visible.length;
            if (!count) return;
            state.activeIndex = event.key === "ArrowDown"
                ? (state.activeIndex + 1) % count
                : (state.activeIndex - 1 + count) % count;
            renderList();
        } else if (event.key === "Enter") {
            if (state.listOpen && state.visible[state.activeIndex]) {
                event.preventDefault();
                pickAccount(state.visible[state.activeIndex].id);
            } else if (state.listOpen && state.visible.length === 1) {
                event.preventDefault();
                pickAccount(state.visible[0].id);
            }
        } else if (event.key === "Escape") {
            if (state.listOpen) {
                event.preventDefault();
                closeList();
            }
        }
    });
    el.account.addEventListener("blur", () => {
        closeList();
        const account = pickedAccount();
        // A half-typed search is never left looking like a chosen account.
        el.account.value = account ? account.name : "";
        el.clearBtn.hidden = !account;
    });
    // mousedown (not click) so the input keeps focus until the choice is made
    el.list.addEventListener("mousedown", (event) => {
        event.preventDefault();
        const option = event.target.closest("[data-id]");
        if (option) pickAccount(option.dataset.id);
    });

    el.amount.addEventListener("input", () => {
        sanitizeAmount(el.amount);
        renderForm();
    });
    el.note.addEventListener("input", () => renderForm());
    [el.amount, el.note].forEach((input) => input.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            startReview();
        }
    }));

    el.dialog.addEventListener("click", (event) => {
        if (state.destroyed) return;
        // a click on the backdrop lands on the dialog element itself
        if (event.target === el.dialog) {
            const phase = state.dialog && state.dialog.phase;
            if (phase === "review" || phase === "edit") closeDialog();
            return;
        }
        const action = event.target.closest("[data-dact]");
        if (!action) return;
        if (action.dataset.dact === "close") closeDialog();
        else if (action.dataset.dact === "confirm") runDialog();
        else if (action.dataset.dact === "copy") copyTransactionId();
    });
    el.dialog.addEventListener("input", (event) => {
        if (event.target.matches('[data-d="amount"]')) sanitizeAmount(event.target);
        updateTopUpEdit();
    });
    el.dialog.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && event.target.matches('[data-d="amount"], [data-d="note"]') && !event.isComposing) {
            event.preventDefault();
            runDialog();
        }
    });
    // Esc: never while money is moving
    el.dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        if (!state.busy) closeDialog();
    });
    // The browser may still force-close (e.g. a second Esc): keep the user informed.
    el.dialog.addEventListener("close", () => {
        if (state.destroyed) return;
        if (state.busy && state.dialog) {
            openDialog();
        } else if (state.dialog) {
            state.dialog = null;
            el.dialogBody.innerHTML = "";
        }
    });

    function onVisibility() {
        if (state.destroyed || document.visibilityState !== "visible" || state.busy) return;
        if (Date.now() - state.loadedAt > STALE_MS) refreshAll({ silent: true });
    }
    document.addEventListener("visibilitychange", onVisibility);

    function teardown() {
        state.destroyed = true;
        state.controllers.forEach((c) => { try { c.abort(); } catch { /* already done */ } });
        state.controllers.clear();
        state.timers.forEach((id) => clearTimeout(id));
        state.timers.clear();
        clearTimeout(toastTimer);
        document.removeEventListener("visibilitychange", onVisibility);
        try { if (el.dialog.open) el.dialog.close(); } catch { /* removed */ }
    }
    window.cleanupCurrentPage = teardown;

    /* ------------------------------------------------------------ boot */
    async function boot() {
        renderFeedSkeleton();
        setMode("send");
        renderForm();
        try {
            await loadAccounts();
        } catch (error) {
            if (state.destroyed) return;
            state.loaded = false;
            el.account.placeholder = "Accounts could not be loaded";
            showNotice(`Accounts could not be loaded: ${error.message}`);
        }
        // Deep link: ?page=Assign_credit&_id=<account>&mode=reclaim
        const params = new URLSearchParams(window.location.search);
        const preset = params.get("_id") || params.get("account");
        if (params.get("mode") === "reclaim") setMode("reclaim");
        if (preset && state.byId.has(preset)) pickAccount(preset, { focusAmount: false });
        else await loadFeed({ silent: false });
    }

    const ready = boot();
    // The admin shell waits for this before showing the page; never hold it long.
    window.subpageReady = Promise.race([ready, new Promise((resolve) => setTimeout(resolve, 6000))]);
})();

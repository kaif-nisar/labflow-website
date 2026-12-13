/* ==========================================================================
   Credit History — wallet transfers of the signed-in account (staff: of its
   parent account), or of one account in its network, with the accounts
   above and below it: credit given, taken back, received, deducted, and lab
   wallet top-ups. Booking debits and commissions are on Track Ledger.

   API: GET /api/v1/user/transaction-history?account=&from=&to=
        (src/controllers/creditHistory.controller.js)
        GET /api/v1/user/ledger-statement/accounts   (account picker)

   Opens on the last 1 month. The summary cards describe the whole period;
   search and filters narrow the table, its totals and the exports. Paging
   and sorting run in the browser over every row of the period.

   The shells run this file again on every visit, so everything lives inside
   this function.
   ========================================================================== */
(function creditHistoryPage() {
    "use strict";

    // The admin shell builds the page in a hidden staging box while the old page
    // (or a refresh snapshot) is still on screen: bind to the copy being built.
    const root = (() => {
        const pages = Array.from(document.querySelectorAll("#chxApp"))
            .filter((p) => p.dataset.chxReady !== "1" && !p.closest('[data-lf-snapshot="true"]'));
        return pages.find((p) => p.closest('[data-staging-content-box="true"]')) || pages[0] || null;
    })();
    if (!root) return;
    root.dataset.chxReady = "1";

    /* eslint-disable no-undef */
    const BASE = (typeof window.BASE_URL === "string" && window.BASE_URL)
        || (typeof BASE_URL !== "undefined" && BASE_URL)
        || window.location.origin;
    /* eslint-enable no-undef */
    const API = `${BASE}/api/v1/user/transaction-history`;
    const ACCOUNTS_API = `${BASE}/api/v1/user/ledger-statement/accounts`;
    const PREF_KEY = "chx:prefs:v1";
    const MAX_RANGE_DAYS = 732;
    const PAGE_SIZES = [25, 50, 100, 250];
    const DEFAULT_PRESET = "1m";

    const $ = (name) => root.querySelector(`[data-chx="${name}"]`);
    const filterEl = (name) => root.querySelector(`[data-filter="${name}"]`);

    /* ------------------------------------------------------------ helpers */
    const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    const sumBy = (list, fn) => round2(list.reduce((s, x) => s + (Number(fn(x)) || 0), 0));
    const nf2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const nfInt = new Intl.NumberFormat("en-IN");
    const money = (n) => `${round2(n) < 0 ? "-" : ""}₹${nf2.format(Math.abs(round2(n)))}`;
    const signedMoney = (n) => `${round2(n) > 0 ? "+" : round2(n) < 0 ? "-" : ""}₹${nf2.format(Math.abs(round2(n)))}`;
    const plain = (n) => nf2.format(round2(n));
    const count = (n) => nfInt.format(Number(n) || 0);
    const pad = (n) => String(n).padStart(2, "0");
    const dateFmt = new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric" });
    const timeFmt = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", hour12: true });
    const fmtDate = (d) => (d ? dateFmt.format(new Date(d)) : "");
    const fmtTime = (d) => (d ? timeFmt.format(new Date(d)).toLowerCase() : "");
    const fmtDateTime = (d) => (d ? `${fmtDate(d)}, ${fmtTime(d)}` : "");
    const isoDay = (d) => { const x = new Date(d); return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`; };
    const stamp = (d) => { const x = new Date(d); return `${isoDay(x)} ${pad(x.getHours())}:${pad(x.getMinutes())}`; };
    const parseDay = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "")); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
    const initials = (name) => String(name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
    const slug = (s) => String(s || "account").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "account";
    const dash = '<span class="chx-dash">&mdash;</span>';

    const ROLE_LABELS = { admin: "Lab admin", superFranchisee: "Super franchisee", franchisee: "Franchisee", subFranchisee: "Sub franchisee", staff: "Staff" };
    const roleLabel = (role) => ROLE_LABELS[role] || role || "";
    const RELATIONS = { child: { label: "Network", tone: "accent" }, parent: { label: "Above", tone: "violet" } };

    // From the viewed account's side. `dir` in = credit, out = debit.
    const KINDS = {
        given: { label: "Credit given", dir: "out", tone: "accent", hint: "Sent to an account below in the network" },
        takenBack: { label: "Taken back", dir: "in", tone: "warn", hint: "Taken back from an account below in the network" },
        received: { label: "Credit received", dir: "in", tone: "pos", hint: "Sent by an account above in the network" },
        deducted: { label: "Deducted", dir: "out", tone: "neg", hint: "Taken back by an account above in the network" },
        topup: { label: "Wallet top-up", dir: "in", tone: "violet", hint: "Money added to the lab wallet" },
        other: { label: "Other transfer", dir: "", tone: "", hint: "" },
    };
    const KIND_ORDER = ["given", "takenBack", "received", "deducted", "topup", "other"];
    const badge = (text, tone = "", title = "") =>
        `<span class="chx-badge"${tone ? ` data-tone="${tone}"` : ""}${title ? ` title="${esc(title)}"` : ""}>${esc(text)}</span>`;

    const PRESETS = {
        today: "Today", yesterday: "Yesterday", "7d": "Last 7 days", "1m": "Last 1 month", month: "This month",
        lastMonth: "Last month", "3m": "Last 3 months", fy: "This financial year",
    };

    /* ------------------------------------------------------------ prefs */
    function loadPrefs() {
        try { return JSON.parse(window.localStorage.getItem(PREF_KEY) || "{}") || {}; } catch { return {}; }
    }
    function savePrefs() {
        try { window.localStorage.setItem(PREF_KEY, JSON.stringify({ pageSize: state.pageSize })); } catch { /* storage blocked */ }
    }
    const prefs = loadPrefs();

    /* ------------------------------------------------------------ state */
    const emptyFilters = () => ({ q: "", dir: "", kind: "", party: "" });
    const state = {
        meta: null,
        data: null,
        loading: true,
        error: "",
        seq: 0,
        controller: null,
        preset: DEFAULT_PRESET,
        tab: "transfers",
        filters: emptyFilters(),
        sort: { transfers: { key: "at", dir: -1 }, accounts: { key: "volume", dir: -1 } },
        page: 1,
        pageSize: PAGE_SIZES.includes(prefs.pageSize) ? prefs.pageSize : 50,
        destroyed: false,
    };

    /* ------------------------------------------------------------ period */
    const daysInMonth = (y, m) => new Date(y, m + 1, 0).getDate();
    /** The same day `n` months earlier (the 31st becomes the month's last day). */
    function monthsBack(date, n) {
        const first = new Date(date.getFullYear(), date.getMonth() - n, 1);
        return new Date(first.getFullYear(), first.getMonth(), Math.min(date.getDate(), daysInMonth(first.getFullYear(), first.getMonth())));
    }

    function presetRange(key, now = new Date()) {
        const y = now.getFullYear();
        const m = now.getMonth();
        const day = now.getDate();
        const today = new Date(y, m, day);
        switch (key) {
            case "today": return [today, today];
            case "yesterday": return [new Date(y, m, day - 1), new Date(y, m, day - 1)];
            case "7d": return [new Date(y, m, day - 6), today];
            case "1m": return [monthsBack(today, 1), today];
            case "month": return [new Date(y, m, 1), today];
            case "lastMonth": return [new Date(y, m - 1, 1), new Date(y, m, 0)];
            case "3m": return [monthsBack(today, 3), today];
            case "fy": return [m >= 3 ? new Date(y, 3, 1) : new Date(y - 1, 3, 1), today];
            default: return null;
        }
    }

    function applyPreset(key) {
        const range = presetRange(key);
        if (!range) return false;
        state.preset = key;
        $("from").value = isoDay(range[0]);
        $("to").value = isoDay(range[1]);
        markPreset();
        return true;
    }

    function markPreset() {
        root.querySelectorAll("[data-preset]").forEach((chip) => {
            const active = chip.dataset.preset === state.preset;
            chip.classList.toggle("is-active", active);
            chip.setAttribute("aria-pressed", active ? "true" : "false");
        });
    }

    function readRange() {
        const from = parseDay($("from").value);
        const to = parseDay($("to").value);
        if (!from || !to) return { error: "Choose both a start and an end date." };
        if (from > to) return { error: "The start date must be on or before the end date." };
        const end = new Date(to.getFullYear(), to.getMonth(), to.getDate(), 23, 59, 59, 999);
        if ((end - from) / 86400000 > MAX_RANGE_DAYS) return { error: `Choose a period of at most ${MAX_RANGE_DAYS} days (two years).` };
        return { from, to: end };
    }

    /* ------------------------------------------------------------ api */
    async function api(url, signal) {
        const res = await fetch(url, { credentials: "same-origin", signal, headers: { Accept: "application/json" } });
        let body = null;
        try { body = await res.json(); } catch { body = null; }
        if (res.status === 401) throw new Error("Your session has expired. Sign in again to see the credit history.");
        if (!res.ok || !body || body.success === false) {
            throw new Error(body?.message || `The credit history could not be loaded (error ${res.status}).`);
        }
        return body;
    }

    async function loadAccounts() {
        try {
            state.meta = await api(ACCOUNTS_API);
        } catch (error) {
            // The picker is optional: the page still works for the own account.
            state.meta = null;
            console.warn("Credit history: account list unavailable.", error);
        }
        renderAccountPicker();
    }

    function selectedAccount() {
        const field = $("account-field");
        if (field.hidden) return "";
        const value = $("account").value;
        return value && value !== state.meta?.self ? value : "";
    }

    async function loadHistory() {
        const range = readRange();
        if (range.error) {
            toast(range.error, "warn");
            return;
        }
        if (state.controller) state.controller.abort();
        const controller = new AbortController();
        state.controller = controller;
        const seq = ++state.seq;
        state.loading = true;
        state.error = "";
        renderAll();

        try {
            const qs = new URLSearchParams({ from: range.from.toISOString(), to: range.to.toISOString() });
            const account = selectedAccount();
            if (account) qs.set("account", account);
            const body = await api(`${API}?${qs.toString()}`, controller.signal);
            if (seq !== state.seq || state.destroyed) return;
            state.data = prepare(body);
            state.loading = false;
            state.page = 1;
            state.filters = emptyFilters();
            filterEl("q").value = "";
            renderAll();
        } catch (error) {
            if (error?.name === "AbortError" || seq !== state.seq || state.destroyed) return;
            state.loading = false;
            state.data = null; // never leave another account's or period's numbers on screen
            state.error = error?.message || "The credit history could not be loaded.";
            renderAll();
        } finally {
            if (state.controller === controller) state.controller = null;
        }
    }

    /* ------------------------------------------------------------ data */
    function prepare(body) {
        const rows = (Array.isArray(body.transactions) ? body.transactions : []).map((t) => {
            const kind = KINDS[t.kind] ? t.kind : "other";
            const party = t.counterparty || null;
            const credit = t.type === "credit" ? round2(t.amount) : 0;
            const debit = t.type === "debit" ? round2(t.amount) : 0;
            const partyName = party ? party.name : kind === "topup" ? "Lab wallet top-up" : "Unknown account";
            const partyKey = party ? (party.id || `name:${party.name.toLowerCase()}`) : kind === "topup" ? "topup" : "unknown";
            return {
                id: t.id,
                at: new Date(t.at),
                txn: t.txn || "",
                type: t.type === "credit" ? "credit" : "debit",
                amount: round2(t.amount),
                credit,
                debit,
                balanceAfter: typeof t.balanceAfter === "number" ? t.balanceAfter : null,
                kind,
                party,
                partyKey,
                partyName,
                remarks: t.remarks || "",
                description: t.description || "",
                by: t.by || null,
                search: [
                    partyName, party?.username, roleLabel(party?.role), KINDS[kind].label, t.remarks, t.txn, t.description,
                    t.by?.name, plain(t.amount), String(round2(t.amount)), fmtDate(t.at),
                ].filter(Boolean).join(" ").toLowerCase(),
            };
        });

        const byKind = {};
        KIND_ORDER.forEach((k) => { byKind[k] = { amount: 0, count: 0, credit: 0, debit: 0 }; });
        rows.forEach((r) => {
            const k = byKind[r.kind];
            k.amount = round2(k.amount + r.amount);
            k.count += 1;
            k.credit = round2(k.credit + r.credit);
            k.debit = round2(k.debit + r.debit);
        });
        const creditIn = sumBy(rows, (r) => r.credit);
        const creditOut = sumBy(rows, (r) => r.debit);

        return {
            account: body.account,
            period: { from: new Date(body.period.from), to: new Date(body.period.to) },
            generatedAt: new Date(body.generatedAt || Date.now()),
            truncated: Boolean(body.truncated),
            limit: body.limit || 0,
            rows,
            kpi: {
                creditIn,
                creditOut,
                net: round2(creditIn - creditOut),
                inCount: rows.filter((r) => r.type === "credit").length,
                outCount: rows.filter((r) => r.type === "debit").length,
                count: rows.length,
                parties: new Set(rows.filter((r) => r.party).map((r) => r.partyKey)).size,
                largest: rows.reduce((max, r) => Math.max(max, r.amount), 0),
                byKind,
            },
        };
    }

    function matches(r) {
        const f = state.filters;
        if (f.dir && r.type !== (f.dir === "in" ? "credit" : "debit")) return false;
        if (f.kind && r.kind !== f.kind) return false;
        if (f.party && r.partyKey !== f.party) return false;
        if (f.q && !r.search.includes(f.q)) return false;
        return true;
    }

    const filteredRows = () => (state.data ? state.data.rows.filter(matches) : []);

    /** One row per other account (plus top-ups), from the filtered transfers. */
    function accountSummaries(rows) {
        const map = new Map();
        rows.forEach((r) => {
            let a = map.get(r.partyKey);
            if (!a) {
                a = {
                    key: r.partyKey, party: r.party, name: r.partyName, role: r.party?.role || "",
                    username: r.party?.username || "", relation: r.party?.relation || "", active: r.party ? r.party.active !== false : true,
                    known: Boolean(r.party?.known), topup: r.kind === "topup",
                    creditIn: 0, creditOut: 0, count: 0, last: null, first: null,
                    given: 0, takenBack: 0, received: 0, deducted: 0, topupAmount: 0, other: 0,
                };
                map.set(r.partyKey, a);
            }
            a.creditIn = round2(a.creditIn + r.credit);
            a.creditOut = round2(a.creditOut + r.debit);
            a.count += 1;
            if (r.kind === "topup") a.topupAmount = round2(a.topupAmount + r.amount);
            else a[r.kind] = round2((a[r.kind] || 0) + r.amount);
            if (!a.last || r.at > a.last) a.last = r.at;
            if (!a.first || r.at < a.first) a.first = r.at;
        });
        return [...map.values()].map((a) => ({ ...a, net: round2(a.creditIn - a.creditOut), volume: round2(a.creditIn + a.creditOut) }));
    }

    /* ------------------------------------------------------------ tables */
    function partyCell(name, party, { topup = false } = {}) {
        if (topup) return `<span class="chx-strong">${esc(name)}</span><span class="chx-sub-line">Own wallet</span>`;
        if (!party) return `<span class="chx-strong">${esc(name)}</span>`;
        const meta = [roleLabel(party.role), party.username].filter(Boolean).map(esc).join(" &middot; ");
        const tag = !party.known
            ? (party.id
                ? '<span class="chx-tag" title="This account has been deleted">Deleted</span>'
                : '<span class="chx-tag" title="An older entry names this account only in words, and no single account of the lab matches the name">Old entry</span>')
            : party.active === false ? '<span class="chx-tag">Inactive</span>' : "";
        return `<span class="chx-strong">${esc(name)}</span>${tag}${meta ? `<span class="chx-sub-line">${meta}</span>` : ""}`;
    }

    const relationBadge = (relation) => (RELATIONS[relation] ? badge(RELATIONS[relation].label, RELATIONS[relation].tone) : dash);
    const moneyCell = (n, cls = "") => (n ? `<span class="chx-amt${cls ? ` ${cls}` : ""}">${money(n)}</span>` : dash);

    function transferColumns(rows) {
        const anyBy = rows.some((r) => r.by);
        return [
            { key: "seq", label: "#", cls: "is-seq is-right", html: (r, i) => count(i + 1) },
            {
                key: "at", label: "Date & time", nowrap: true, sort: (r) => r.at.getTime(),
                html: (r) => `<span class="chx-strong">${esc(fmtDate(r.at))}</span><span class="chx-sub-line">${esc(fmtTime(r.at))}</span>`,
            },
            { key: "kind", label: "Type", sort: (r) => KINDS[r.kind].label, html: (r) => badge(KINDS[r.kind].label, KINDS[r.kind].tone, KINDS[r.kind].hint) },
            { key: "party", label: "Account", sort: (r) => r.partyName.toLowerCase(), html: (r) => partyCell(r.partyName, r.party, { topup: r.kind === "topup" }) },
            { key: "credit", label: "Credit (in)", align: "right", total: (list) => sumBy(list, (r) => r.credit), totalCls: "chx-pos", sort: (r) => r.credit, html: (r) => (r.credit ? `<span class="chx-amt chx-pos">+${money(r.credit)}</span>` : dash) },
            { key: "debit", label: "Debit (out)", align: "right", total: (list) => sumBy(list, (r) => r.debit), totalCls: "chx-neg", sort: (r) => r.debit, html: (r) => (r.debit ? `<span class="chx-amt chx-neg">-${money(r.debit)}</span>` : dash) },
            { key: "balance", label: "Balance after", align: "right", sort: (r) => (r.balanceAfter ?? -Infinity), html: (r) => (r.balanceAfter === null ? dash : `<span class="chx-amt">${money(r.balanceAfter)}</span>`) },
            { key: "remarks", label: "Remarks", sort: (r) => r.remarks.toLowerCase(), html: (r) => (r.remarks ? `<span class="chx-remarks">${esc(r.remarks)}</span>` : dash) },
            {
                key: "txn", label: "Reference", nowrap: true, sort: (r) => r.txn,
                html: (r) => (r.txn
                    ? `<span class="chx-ref"><span class="chx-mono">${esc(r.txn)}</span><button type="button" class="chx-copy" data-copy="${esc(r.txn)}" title="Copy reference" aria-label="Copy reference ${esc(r.txn)}"><i class="fa-regular fa-copy"></i></button></span>`
                    : dash),
            },
            ...(anyBy ? [{
                key: "by", label: "Done by", sort: (r) => (r.by?.name || "").toLowerCase(),
                html: (r) => (r.by ? `${esc(r.by.name)}${r.by.role ? `<span class="chx-sub-line">${esc(roleLabel(r.by.role))}</span>` : ""}` : dash),
            }] : []),
        ];
    }

    function accountColumns() {
        return [
            { key: "seq", label: "#", cls: "is-seq is-right", html: (r, i) => count(i + 1) },
            { key: "name", label: "Account", sort: (a) => a.name.toLowerCase(), html: (a) => partyCell(a.name, a.party, { topup: a.topup }) },
            { key: "relation", label: "Relation", sort: (a) => (RELATIONS[a.relation]?.label || "~"), html: (a) => relationBadge(a.relation) },
            { key: "in", label: "Credit in", align: "right", total: (list) => sumBy(list, (a) => a.creditIn), totalCls: "chx-pos", sort: (a) => a.creditIn, html: (a) => moneyCell(a.creditIn, "chx-pos") },
            { key: "out", label: "Credit out", align: "right", total: (list) => sumBy(list, (a) => a.creditOut), totalCls: "chx-neg", sort: (a) => a.creditOut, html: (a) => moneyCell(a.creditOut, "chx-neg") },
            {
                key: "net", label: "Net (in − out)", align: "right", total: (list) => sumBy(list, (a) => a.net), signed: true, sort: (a) => a.net,
                html: (a) => (a.net ? `<span class="chx-amt ${a.net > 0 ? "chx-pos" : "chx-neg"}">${signedMoney(a.net)}</span>` : `<span class="chx-amt">${money(0)}</span>`),
            },
            { key: "count", label: "Transfers", align: "right", total: (list) => list.reduce((s, a) => s + a.count, 0), int: true, sort: (a) => a.count, html: (a) => `<span class="chx-amt">${count(a.count)}</span>` },
            { key: "volume", label: "Total moved", align: "right", sort: (a) => a.volume, html: (a) => `<span class="chx-amt">${money(a.volume)}</span>` },
            {
                key: "last", label: "Last transfer", nowrap: true, sort: (a) => (a.last ? a.last.getTime() : 0),
                html: (a) => (a.last ? `<span class="chx-strong">${esc(fmtDate(a.last))}</span><span class="chx-sub-line">${esc(fmtTime(a.last))}</span>` : dash),
            },
        ];
    }

    /** The table on screen: columns and every row (all pages) in display order. */
    function currentTable() {
        const transfers = filteredRows();
        if (state.tab === "accounts") {
            const rows = accountSummaries(transfers);
            return { key: "accounts", columns: accountColumns(), rows: sortRows(rows, accountColumns(), state.sort.accounts), transfers };
        }
        const columns = transferColumns(transfers);
        return { key: "transfers", columns, rows: sortRows(transfers, columns, state.sort.transfers), transfers };
    }

    function sortRows(rows, columns, sort) {
        const col = columns.find((c) => c.key === sort.key && c.sort);
        if (!col) return rows.slice();
        const dir = sort.dir || 1;
        return rows.slice().sort((a, b) => {
            const x = col.sort(a);
            const y = col.sort(b);
            if (x < y) return -dir;
            if (x > y) return dir;
            // Ties: newest first, so equal amounts keep a stable, sensible order
            const ta = a.at ? a.at.getTime() : a.last ? a.last.getTime() : 0;
            const tb = b.at ? b.at.getTime() : b.last ? b.last.getTime() : 0;
            return tb - ta;
        });
    }

    /* ------------------------------------------------------------ render */
    function renderAll() {
        renderNotices();
        renderAccountStrip();
        renderKpis();
        renderWorkspace();
        root.classList.toggle("is-busy", state.loading && Boolean(state.data));
        root.setAttribute("aria-busy", state.loading ? "true" : "false");
        const refresh = $("refresh");
        refresh.disabled = state.loading;
        refresh.classList.toggle("is-loading", state.loading);
        $("export-btn").disabled = state.loading || !state.data;
    }

    function renderAccountPicker() {
        const field = $("account-field");
        const select = $("account");
        const accounts = state.meta?.accounts || [];
        const form = $("controls");
        if (accounts.length <= 1) {
            field.hidden = true;
            form.classList.add("is-single");
            return;
        }
        const current = select.value || state.meta.self;
        select.innerHTML = accounts.map((a) => {
            const isSelf = a.id === state.meta.self;
            const indent = "   ".repeat(Math.max(0, a.depth || 0));
            const label = isSelf
                ? `${a.name} (you) — ${roleLabel(a.role)}`
                : `${indent}${a.depth ? "↳ " : ""}${a.name} — ${roleLabel(a.role)}${a.isActive === false ? " (inactive)" : ""}`;
            return `<option value="${esc(a.id)}"${a.id === current ? " selected" : ""}>${esc(label)}</option>`;
        }).join("");
        field.hidden = false;
        form.classList.remove("is-single");
    }

    function renderNotices() {
        const host = $("notices");
        const notes = [];
        if (state.error) {
            notes.push(`<div class="chx-notice chx-notice--error" role="alert"><i class="fa-solid fa-circle-exclamation"></i><span>${esc(state.error)}</span><button type="button" class="chx-btn chx-btn--sm" data-act="refresh">Try again</button></div>`);
        }
        if (!state.loading && state.data?.truncated) {
            notes.push(`<div class="chx-notice chx-notice--warn"><i class="fa-solid fa-triangle-exclamation"></i><span>This period has more than ${count(state.data.limit)} transfers. The newest ${count(state.data.limit)} are shown and totalled; choose a shorter period to see the rest.</span></div>`);
        }
        host.innerHTML = notes.join("");
    }

    function renderAccountStrip() {
        const host = $("account-strip");
        const d = state.data;
        if (!d) {
            host.hidden = Boolean(state.error);
            host.innerHTML = `<div class="chx-avatar"><i class="fa-solid fa-wallet"></i></div><div class="chx-account-main"><span class="chx-skel" style="width:180px"></span><span class="chx-skel" style="width:260px;margin-top:8px"></span></div>`;
            return;
        }
        host.hidden = false;
        const a = d.account;
        const meta = [];
        if (a.username) meta.push(esc(a.username));
        if (a.parent) meta.push(`Parent: <b>${esc(a.parent.name)}</b> (${esc(roleLabel(a.parent.role))})`);
        meta.push(`Period: <b>${esc(fmtDate(d.period.from))}</b> to <b>${esc(fmtDate(d.period.to))}</b>`);
        const overdraft = a.overdraftAllowed && a.overdraftLimit > 0 ? `<small>Overdraft allowed up to ${esc(money(a.overdraftLimit))}</small>` : "";
        host.innerHTML = `
            <div class="chx-avatar" aria-hidden="true">${esc(initials(a.name))}</div>
            <div class="chx-account-main">
                <div class="chx-account-name">${esc(a.name)}<span class="chx-role">${esc(roleLabel(a.role))}</span>${a.self ? "" : badge("Network account", "accent")}${a.active ? "" : badge("Inactive", "neg")}</div>
                <div class="chx-account-meta">${meta.join(" &middot; ")}</div>
            </div>
            <div class="chx-account-side">
                <span>Wallet balance now</span>
                <b class="${a.wallet < 0 ? "chx-neg" : ""}">${esc(money(a.wallet))}</b>
                ${overdraft}
            </div>`;
    }

    function splitLine(parts) {
        const shown = parts.filter(([, v]) => v);
        if (!shown.length) return "";
        return `<div class="chx-kpi-split">${shown.map(([label, v]) => `<span>${esc(label)} <b>${esc(money(v))}</b></span>`).join("")}</div>`;
    }

    function renderKpis() {
        const host = $("kpis");
        const d = state.data;
        if (!d) {
            host.hidden = Boolean(state.error);
            host.innerHTML = Array.from({ length: 4 }, () => `<div class="chx-card chx-kpi"><span class="chx-skel" style="width:40%"></span><span class="chx-skel chx-skel--lg"></span><span class="chx-skel" style="width:70%;margin-top:6px"></span></div>`).join("");
            return;
        }
        host.hidden = false;
        const k = d.kpi;
        const bk = k.byKind;
        const card = (tone, icon, label, value, foot, extra = "", valueCls = "") => `
            <div class="chx-card chx-kpi" data-tone="${tone}">
                <div class="chx-kpi-head"><span class="chx-kpi-label">${esc(label)}</span><span class="chx-kpi-icon"><i class="fa-solid ${icon}"></i></span></div>
                <span class="chx-kpi-value${valueCls ? ` ${valueCls}` : ""}">${esc(value)}</span>
                <span class="chx-kpi-foot">${foot}</span>
                ${extra}
            </div>`;
        host.innerHTML = [
            card("pos", "fa-arrow-down-long", "Credit in", money(k.creditIn), `<b>${count(k.inCount)}</b> ${k.inCount === 1 ? "transfer" : "transfers"}`,
                splitLine([["Received", bk.received.amount], ["Taken back", bk.takenBack.amount], ["Top-up", bk.topup.amount], ["Other", bk.other.credit]]), "chx-pos"),
            card("neg", "fa-arrow-up-long", "Credit out", money(k.creditOut), `<b>${count(k.outCount)}</b> ${k.outCount === 1 ? "transfer" : "transfers"}`,
                splitLine([["Given", bk.given.amount], ["Deducted", bk.deducted.amount], ["Other", bk.other.debit]]), "chx-neg"),
            card("accent", "fa-scale-balanced", "Net change", signedMoney(k.net), "Credit in minus credit out", "", k.net > 0 ? "chx-pos" : k.net < 0 ? "chx-neg" : ""),
            card("violet", "fa-right-left", "Transfers", count(k.count),
                k.count ? `With <b>${count(k.parties)}</b> ${k.parties === 1 ? "account" : "accounts"} &middot; largest <b>${esc(money(k.largest))}</b>` : "None in this period"),
        ].join("");
    }

    function renderTabs(transfers) {
        const tabs = [
            { key: "transfers", label: "Transfers", count: transfers.length },
            { key: "accounts", label: "By account", count: accountSummaries(transfers).length },
        ];
        $("tabs").innerHTML = tabs.map((t) => {
            const active = t.key === state.tab;
            return `<button type="button" class="chx-tab${active ? " is-active" : ""}" role="tab" aria-selected="${active}" data-tab="${t.key}">${esc(t.label)}${state.data ? `<span class="chx-count">${count(t.count)}</span>` : ""}</button>`;
        }).join("");
    }

    function renderFilters() {
        const d = state.data;
        const f = state.filters;
        root.querySelectorAll("[data-dir]").forEach((btn) => {
            const active = btn.dataset.dir === f.dir;
            btn.classList.toggle("is-active", active);
            btn.setAttribute("aria-pressed", active ? "true" : "false");
        });

        const kindSel = filterEl("kind");
        const kinds = d ? KIND_ORDER.filter((k) => d.kpi.byKind[k].count) : [];
        kindSel.innerHTML = `<option value="">All types</option>${kinds.map((k) => `<option value="${k}"${f.kind === k ? " selected" : ""}>${esc(KINDS[k].label)} (${count(d.kpi.byKind[k].count)})</option>`).join("")}`;

        const partySel = filterEl("party");
        const parties = d ? accountSummaries(d.rows).sort((a, b) => a.name.localeCompare(b.name)) : [];
        partySel.innerHTML = `<option value="">All accounts</option>${parties.map((a) => `<option value="${esc(a.key)}"${f.party === a.key ? " selected" : ""}>${esc(a.name)}${a.role ? ` (${esc(roleLabel(a.role))})` : ""}</option>`).join("")}`;

        const disabled = !d || !d.rows.length;
        [kindSel, partySel, filterEl("q")].forEach((el) => { el.disabled = disabled; });
        root.querySelectorAll("[data-dir]").forEach((btn) => { btn.disabled = disabled; });
    }

    const activeFilterCount = () => Object.values(state.filters).filter(Boolean).length;

    function filtersText() {
        const f = state.filters;
        const parts = [];
        if (f.q) parts.push(`Search "${f.q}"`);
        if (f.dir) parts.push(f.dir === "in" ? "Credit in" : "Credit out");
        if (f.kind) parts.push(KINDS[f.kind].label);
        if (f.party) {
            const row = state.data?.rows.find((r) => r.partyKey === f.party);
            parts.push(`Account: ${row ? row.partyName : f.party}`);
        }
        return parts.join(", ");
    }

    function renderSummaryBar(table) {
        const host = $("summary-bar");
        const d = state.data;
        if (!d || !d.rows.length) { host.innerHTML = ""; return; }
        const t = table.transfers;
        const creditIn = sumBy(t, (r) => r.credit);
        const creditOut = sumBy(t, (r) => r.debit);
        const net = round2(creditIn - creditOut);
        const filtered = activeFilterCount() > 0;
        host.innerHTML = [
            `<span><b>${count(t.length)}</b> ${t.length === 1 ? "transfer" : "transfers"}${filtered ? ` of ${count(d.rows.length)}` : ""}</span>`,
            `<span class="chx-pill">In <span class="chx-pos">${esc(money(creditIn))}</span></span>`,
            `<span class="chx-pill">Out <span class="chx-neg">${esc(money(creditOut))}</span></span>`,
            `<span class="chx-pill">Net <span class="${net > 0 ? "chx-pos" : net < 0 ? "chx-neg" : ""}">${esc(signedMoney(net))}</span></span>`,
            filtered ? '<button type="button" class="chx-link" data-act="clear-filters"><i class="fa-solid fa-filter-circle-xmark"></i> Clear filters</button>' : "",
        ].join("");
    }

    function emptyState(table) {
        const d = state.data;
        if (state.error) {
            return `<i class="fa-solid fa-plug-circle-exclamation"></i><b>The credit history could not be loaded</b><span>${esc(state.error)}</span>`;
        }
        if (!d.rows.length) {
            return `<i class="fa-solid fa-inbox"></i><b>No credit transfers between ${esc(fmtDate(d.period.from))} and ${esc(fmtDate(d.period.to))}</b>
                <span>Credit given, taken back or received in this period would appear here.</span>
                <div class="chx-state-actions">
                    ${state.preset !== "3m" ? '<button type="button" class="chx-btn chx-btn--sm" data-preset="3m">Last 3 months</button>' : ""}
                    ${state.preset !== "fy" ? '<button type="button" class="chx-btn chx-btn--sm" data-preset="fy">This financial year</button>' : ""}
                </div>`;
        }
        if (!table.rows.length) {
            return `<i class="fa-solid fa-filter-circle-xmark"></i><b>No transfers match your filters</b><span>${esc(filtersText())}</span>
                <div class="chx-state-actions"><button type="button" class="chx-btn chx-btn--sm" data-act="clear-filters">Clear filters</button></div>`;
        }
        return "";
    }

    function renderWorkspace() {
        const table = state.data ? currentTable() : null;
        renderTabs(table ? table.transfers : []);
        renderFilters();
        const tableEl = $("table");
        const pager = $("pager");

        if (!state.data) {
            $("summary-bar").innerHTML = "";
            pager.innerHTML = "";
            const cols = 8;
            tableEl.innerHTML = state.error
                ? `<tbody><tr><td class="chx-state" colspan="${cols}"><i class="fa-solid fa-plug-circle-exclamation"></i><b>The credit history could not be loaded</b><span>${esc(state.error)}</span></td></tr></tbody>`
                : `<tbody>${Array.from({ length: 6 }, () => `<tr>${Array.from({ length: cols }, () => '<td><span class="chx-skel"></span></td>').join("")}</tr>`).join("")}</tbody>`;
            return;
        }

        renderSummaryBar(table);
        const { columns, rows } = table;
        const sort = state.sort[table.key];
        const pages = Math.max(1, Math.ceil(rows.length / state.pageSize));
        state.page = Math.min(Math.max(1, state.page), pages);
        const offset = (state.page - 1) * state.pageSize;
        const pageRows = rows.slice(offset, offset + state.pageSize);

        const head = `<thead><tr>${columns.map((c) => {
            const sorted = sort.key === c.key;
            const cls = [c.align === "right" ? "is-right" : "", c.sort ? "is-sortable" : "", sorted ? "is-sorted" : "", c.cls || ""].filter(Boolean).join(" ");
            const icon = c.sort ? `<i class="fa-solid ${sorted ? (sort.dir > 0 ? "fa-sort-up" : "fa-sort-down") : "fa-sort"} chx-sort"></i>` : "";
            const aria = c.sort ? ` aria-sort="${sorted ? (sort.dir > 0 ? "ascending" : "descending") : "none"}"` : "";
            return `<th scope="col" class="${cls}"${c.sort ? ` data-sort="${c.key}" tabindex="0"` : ""}${aria}>${esc(c.label)}${icon}</th>`;
        }).join("")}</tr></thead>`;

        const empty = emptyState(table);
        let body;
        if (empty) {
            body = `<tbody><tr><td class="chx-state" colspan="${columns.length}">${empty}</td></tr></tbody>`;
        } else {
            const clickable = table.key === "accounts";
            body = `<tbody>${pageRows.map((r, i) => {
                const attrs = clickable ? ` class="is-clickable" tabindex="0" data-party="${esc(r.key)}" title="Show the transfers with ${esc(r.name)}"` : "";
                return `<tr${attrs}>${columns.map((c) => {
                    const cls = [c.align === "right" ? "is-right" : "", c.nowrap ? "is-nowrap" : "", c.cls || ""].filter(Boolean).join(" ");
                    return `<td${cls ? ` class="${cls}"` : ""}>${c.html(r, offset + i)}</td>`;
                }).join("")}</tr>`;
            }).join("")}</tbody>`;
        }

        let foot = "";
        if (!empty && columns.some((c) => c.total)) {
            const label = table.key === "accounts"
                ? `Total &middot; ${count(rows.length)} ${rows.length === 1 ? "account" : "accounts"}`
                : `Total &middot; ${count(rows.length)} ${rows.length === 1 ? "transfer" : "transfers"}`;
            const firstTotal = columns.findIndex((c) => c.total);
            foot = `<tfoot><tr><td colspan="${firstTotal}">${label}</td>${columns.slice(firstTotal).map((c) => {
                if (!c.total) return "<td></td>";
                const v = c.total(rows);
                const text = c.int ? count(v) : c.signed ? signedMoney(v) : money(v);
                const tone = c.signed ? (v > 0 ? "chx-pos" : v < 0 ? "chx-neg" : "") : (v ? c.totalCls || "" : "");
                return `<td class="is-right"><span class="chx-amt ${tone}">${esc(text)}</span></td>`;
            }).join("")}</tr></tfoot>`;
        }
        tableEl.innerHTML = head + body + foot;
        renderPager(rows.length, pages, offset, pageRows.length);
    }

    function pageWindow(page, pages) {
        const set = new Set([1, pages, page - 1, page, page + 1]);
        if (page <= 3) [2, 3, 4].forEach((p) => set.add(p));
        if (page >= pages - 2) [pages - 1, pages - 2, pages - 3].forEach((p) => set.add(p));
        const list = [...set].filter((p) => p >= 1 && p <= pages).sort((a, b) => a - b);
        const out = [];
        list.forEach((p, i) => {
            if (i && p - list[i - 1] > 1) out.push(null);
            out.push(p);
        });
        return out;
    }

    function renderPager(total, pages, offset, shown) {
        const host = $("pager");
        if (!total) { host.innerHTML = ""; return; }
        const page = state.page;
        const sizes = PAGE_SIZES.map((n) => `<option value="${n}"${n === state.pageSize ? " selected" : ""}>${n}</option>`).join("");
        const btn = (target, label, icon, disabled) =>
            `<button type="button" class="chx-page" data-goto="${target}" aria-label="${label}" title="${label}"${disabled ? " disabled" : ""}><i class="fa-solid ${icon}"></i></button>`;
        const numbers = pageWindow(page, pages).map((p) => (p === null
            ? '<span class="chx-gap">&hellip;</span>'
            : `<button type="button" class="chx-page${p === page ? " is-active" : ""}" data-goto="${p}"${p === page ? ' aria-current="page"' : ""}>${count(p)}</button>`)).join("");
        host.innerHTML = `
            <div class="chx-pager-side">
                <label for="chxPageSize">Rows per page</label>
                <select class="chx-select" id="chxPageSize" data-act="page-size">${sizes}</select>
                <span>Showing <b>${count(offset + 1)}&ndash;${count(offset + shown)}</b> of <b>${count(total)}</b></span>
            </div>
            <nav class="chx-pages" aria-label="Pages">
                ${btn(1, "First page", "fa-angles-left", page <= 1)}
                ${btn(page - 1, "Previous page", "fa-angle-left", page <= 1)}
                ${numbers}
                ${btn(page + 1, "Next page", "fa-angle-right", page >= pages)}
                ${btn(pages, "Last page", "fa-angles-right", page >= pages)}
            </nav>`;
    }

    /* ------------------------------------------------------------ menu / toast */
    function openExport(open) {
        const pop = $("export-pop");
        pop.hidden = !open;
        $("export-btn").setAttribute("aria-expanded", open ? "true" : "false");
        if (open) pop.querySelector(".chx-pop-item")?.focus();
    }

    let toastEl = null;
    let toastTimer = null;
    function toast(message, tone = "") {
        toastEl?.remove();
        const icon = tone === "warn" ? "fa-triangle-exclamation" : tone === "ok" ? "fa-check" : "fa-circle-info";
        toastEl = document.createElement("div");
        toastEl.className = "chx-toast";
        toastEl.setAttribute("role", "status");
        if (tone) toastEl.dataset.tone = tone;
        toastEl.innerHTML = `<i class="fa-solid ${icon}"></i><span>${esc(message)}</span>`;
        document.body.appendChild(toastEl);
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { toastEl?.remove(); toastEl = null; }, 3600);
    }

    async function copyText(text) {
        try {
            await navigator.clipboard.writeText(text);
        } catch {
            const area = document.createElement("textarea");
            area.value = text;
            area.setAttribute("readonly", "");
            area.style.position = "fixed";
            area.style.opacity = "0";
            document.body.appendChild(area);
            area.select();
            try { document.execCommand("copy"); } catch { /* nothing else to try */ }
            area.remove();
        }
        toast(`Reference ${text} copied`, "ok");
    }

    /* ------------------------------------------------------------ export */
    const accountTitle = () => {
        const a = state.data.account;
        return `${a.name} (${roleLabel(a.role)})`;
    };
    const fileName = (ext, withTab = false) => {
        const d = state.data;
        const who = slug(d.account.username || d.account.name);
        return `credit-history_${who}${withTab && state.tab === "accounts" ? "_by-account" : ""}_${isoDay(d.period.from)}_to_${isoDay(d.period.to)}.${ext}`;
    };

    const relationText = (relation) => RELATIONS[relation]?.label || "";

    /** Export columns: richer than the screen, plain values. */
    function exportColumns(key, rows) {
        if (key === "accounts") {
            return [
                { label: "#", width: 6, get: (a, i) => i + 1 },
                { label: "Account", width: 26, get: (a) => a.name },
                { label: "Role", width: 16, get: (a) => (a.topup ? "Own wallet" : roleLabel(a.role)) },
                { label: "Username", width: 22, get: (a) => a.username },
                { label: "Relation", width: 10, get: (a) => relationText(a.relation) },
                { label: "Credit given", width: 14, type: "money", total: true, get: (a) => a.given || null },
                { label: "Taken back", width: 14, type: "money", total: true, get: (a) => a.takenBack || null },
                { label: "Credit received", width: 14, type: "money", total: true, get: (a) => a.received || null },
                { label: "Deducted", width: 14, type: "money", total: true, get: (a) => a.deducted || null },
                { label: "Top-up", width: 12, type: "money", total: true, get: (a) => a.topupAmount || null },
                { label: "Credit in", width: 14, type: "money", total: true, get: (a) => a.creditIn },
                { label: "Credit out", width: 14, type: "money", total: true, get: (a) => a.creditOut },
                { label: "Net (in - out)", width: 14, type: "money", total: true, get: (a) => a.net },
                { label: "Transfers", width: 10, type: "int", total: true, get: (a) => a.count },
                { label: "First transfer", width: 18, type: "datetime", get: (a) => a.first },
                { label: "Last transfer", width: 18, type: "datetime", get: (a) => a.last },
            ];
        }
        const anyBy = rows.some((r) => r.by);
        return [
            { label: "#", width: 6, get: (r, i) => i + 1 },
            { label: "Date & time", width: 18, type: "datetime", get: (r) => r.at },
            { label: "Type", width: 16, get: (r) => KINDS[r.kind].label },
            { label: "Account", width: 26, get: (r) => r.partyName },
            { label: "Role", width: 16, get: (r) => (r.kind === "topup" ? "Own wallet" : roleLabel(r.party?.role)) },
            { label: "Username", width: 22, get: (r) => r.party?.username || "" },
            { label: "Relation", width: 10, get: (r) => relationText(r.party?.relation) },
            { label: "Credit (in)", width: 14, type: "money", total: true, get: (r) => r.credit || null },
            { label: "Debit (out)", width: 14, type: "money", total: true, get: (r) => r.debit || null },
            { label: "Balance after", width: 14, type: "money", get: (r) => r.balanceAfter },
            { label: "Remarks", width: 30, get: (r) => r.remarks },
            { label: "Reference", width: 24, get: (r) => r.txn },
            ...(anyBy ? [{ label: "Done by", width: 22, get: (r) => (r.by ? `${r.by.name}${r.by.role ? ` (${roleLabel(r.by.role)})` : ""}` : "") }] : []),
            { label: "Ledger description", width: 40, get: (r) => r.description },
        ];
    }

    function download(blob, name) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        a.style.display = "none";
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
    }

    function exportCsv() {
        const table = currentTable();
        const cols = exportColumns(table.key, table.rows);
        const cell = (v, type) => {
            let s = v instanceof Date ? stamp(v) : typeof v === "number" ? String(type === "money" ? round2(v) : v) : String(v ?? "");
            if (typeof v !== "number" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`; // keep spreadsheet formulas out
            return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };
        const lines = [cols.map((c) => cell(c.label)).join(",")];
        table.rows.forEach((r, i) => lines.push(cols.map((c) => cell(c.get(r, i), c.type)).join(",")));
        lines.push(cols.map((c, i) => (c.total
            ? cell(round2(table.rows.reduce((s, r, ri) => s + (Number(c.get(r, ri)) || 0), 0)), c.type)
            : i === 0 ? "Total" : "")).join(","));
        download(new Blob([`﻿${lines.join("\r\n")}`], { type: "text/csv;charset=utf-8" }), fileName("csv", true));
        toast(`CSV downloaded · ${count(table.rows.length)} rows`, "ok");
    }

    function exportXlsx() {
        const XLSX = window.XLSX;
        if (!XLSX?.utils) { toast("Excel export is not available. Reload the page and try again.", "warn"); return; }
        const d = state.data;
        const k = d.kpi;
        const a = d.account;
        const transfers = sortRows(filteredRows(), transferColumns(filteredRows()), state.sort.transfers);
        const accounts = sortRows(accountSummaries(transfers), accountColumns(), state.sort.accounts);
        const wb = XLSX.utils.book_new();

        const filters = filtersText();
        const summary = [
            ["Credit History"],
            [],
            ["Account", a.name],
            ["Role", roleLabel(a.role)],
            ["Username", a.username],
            ...(a.parent ? [["Parent account", `${a.parent.name} (${roleLabel(a.parent.role)})`]] : []),
            ["Period", `${fmtDate(d.period.from)} to ${fmtDate(d.period.to)}`],
            ["Generated", new Date()],
            ["Filters", filters ? `${filters} (the Transfers and By account sheets are filtered; the totals below cover the whole period)` : "None (whole period)"],
            [],
            ["WALLET"],
            ["Wallet balance now", a.wallet],
            ...(a.overdraftAllowed ? [["Overdraft limit", a.overdraftLimit]] : []),
            [],
            ["CREDIT IN", k.creditIn],
            ["  Credit received", k.byKind.received.amount],
            ["  Taken back from network", k.byKind.takenBack.amount],
            ["  Wallet top-up", k.byKind.topup.amount],
            ...(k.byKind.other.credit ? [["  Other", k.byKind.other.credit]] : []),
            ["CREDIT OUT", k.creditOut],
            ["  Credit given to network", k.byKind.given.amount],
            ["  Deducted by parent", k.byKind.deducted.amount],
            ...(k.byKind.other.debit ? [["  Other", k.byKind.other.debit]] : []),
            ["NET CHANGE (in - out)", k.net],
            [],
            ["Transfers", k.count],
            ["  Credit in", k.inCount],
            ["  Credit out", k.outCount],
            ["Accounts involved", k.parties],
            ["Largest transfer", k.largest],
        ];
        const moneyLabels = new Set(["Wallet balance now", "Overdraft limit", "CREDIT IN", "CREDIT OUT", "NET CHANGE (in - out)", "Largest transfer",
            "  Credit received", "  Taken back from network", "  Wallet top-up", "  Other", "  Credit given to network", "  Deducted by parent"]);
        const wsSummary = XLSX.utils.aoa_to_sheet(summary, { dateNF: "dd-mmm-yyyy hh:mm" });
        summary.forEach((row, r) => {
            const c = wsSummary[XLSX.utils.encode_cell({ r, c: 1 })];
            if (c && c.t === "n" && moneyLabels.has(row[0])) c.z = "#,##0.00";
        });
        wsSummary["!cols"] = [{ wch: 30 }, { wch: 60 }];
        XLSX.utils.book_append_sheet(wb, wsSummary, "Summary");

        const sheet = (name, cols, rows) => {
            const aoa = [cols.map((c) => c.label)];
            rows.forEach((r, i) => aoa.push(cols.map((c) => {
                const v = c.get(r, i);
                return v === "" || v === undefined ? null : v;
            })));
            if (rows.length && cols.some((c) => c.total)) {
                aoa.push(cols.map((c, i) => (c.total ? round2(rows.reduce((s, r, ri) => s + (Number(c.get(r, ri)) || 0), 0)) : i === 0 ? "Total" : null)));
            }
            const ws = XLSX.utils.aoa_to_sheet(aoa, { dateNF: "dd-mmm-yyyy hh:mm" });
            cols.forEach((c, ci) => {
                for (let r = 1; r < aoa.length; r += 1) {
                    const cellRef = ws[XLSX.utils.encode_cell({ r, c: ci })];
                    if (cellRef && cellRef.t === "n" && c.type === "money") cellRef.z = "#,##0.00";
                }
            });
            ws["!cols"] = cols.map((c) => ({ wch: c.width || 14 }));
            ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(aoa.length - 1, 1), c: cols.length - 1 } }) };
            XLSX.utils.book_append_sheet(wb, ws, name);
        };
        sheet("Transfers", exportColumns("transfers", transfers), transfers);
        sheet("By account", exportColumns("accounts", accounts), accounts);

        XLSX.writeFile(wb, fileName("xlsx"), { compression: true });
        toast("Excel workbook downloaded", "ok");
    }

    // jsPDF's built-in fonts cover Latin-1 only
    const pdfText = (v) => String(v ?? "").replace(/₹/g, "Rs. ").replace(/[–—−]/g, "-").replace(/[·]/g, "-").replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, "");

    function buildPdf() {
        const JsPDF = window.jspdf?.jsPDF;
        if (!JsPDF) throw new Error("PDF export is not available. Reload the page and try again.");
        const d = state.data;
        const k = d.kpi;
        const table = currentTable();
        const doc = new JsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
        if (typeof doc.autoTable !== "function") throw new Error("PDF table support is missing. Reload the page and try again.");
        const W = doc.internal.pageSize.getWidth();
        const M = 12;
        const r = (n) => `Rs. ${plain(n)}`;

        doc.setFont("helvetica", "bold");
        doc.setFontSize(15);
        doc.setTextColor(15, 23, 42);
        doc.text(pdfText(state.tab === "accounts" ? "Credit History - by account" : "Credit History"), M, 15);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(10);
        doc.setTextColor(71, 85, 105);
        doc.text(pdfText(`${accountTitle()}${d.account.username ? ` - ${d.account.username}` : ""}`), M, 21);
        doc.setFontSize(9);
        doc.text(pdfText(`Period: ${fmtDate(d.period.from)} to ${fmtDate(d.period.to)}`), W - M, 15, { align: "right" });
        doc.text(pdfText(`Generated: ${fmtDateTime(new Date())}`), W - M, 20, { align: "right" });
        const filters = filtersText();
        if (filters) doc.text(pdfText(`Filters: ${filters}`), W - M, 25, { align: "right", maxWidth: 150 });

        const boxes = [
            ["Credit in", r(k.creditIn)], ["Credit out", r(k.creditOut)], ["Net change", `${k.net > 0 ? "+" : k.net < 0 ? "-" : ""}Rs. ${plain(Math.abs(k.net))}`],
            ["Transfers", count(k.count)], ["Wallet balance now", r(d.account.wallet)],
        ];
        const gap = 3;
        const bw = (W - M * 2 - gap * (boxes.length - 1)) / boxes.length;
        const by = 29;
        boxes.forEach(([label, value], i) => {
            const x = M + i * (bw + gap);
            doc.setDrawColor(226, 232, 240);
            doc.setFillColor(248, 250, 252);
            doc.roundedRect(x, by, bw, 14, 1.5, 1.5, "FD");
            doc.setFontSize(7);
            doc.setTextColor(100, 116, 139);
            doc.text(pdfText(label.toUpperCase()), x + 3, by + 5);
            doc.setFont("helvetica", "bold");
            doc.setFontSize(10.5);
            doc.setTextColor(15, 23, 42);
            doc.text(pdfText(value), x + 3, by + 11);
            doc.setFont("helvetica", "normal");
        });

        // A compact column set that fits A4 landscape
        const all = exportColumns(table.key, table.rows);
        const keep = table.key === "accounts"
            ? ["#", "Account", "Role", "Relation", "Credit in", "Credit out", "Net (in - out)", "Transfers", "Last transfer"]
            : ["#", "Date & time", "Type", "Account", "Role", "Credit (in)", "Debit (out)", "Balance after", "Remarks", "Reference", "Done by"];
        const cols = keep.map((label) => all.find((c) => c.label === label)).filter(Boolean);
        const cellText = (c, row, i) => {
            const v = c.get(row, i);
            if (v === null || v === undefined || v === "") return "";
            if (v instanceof Date) return `${fmtDate(v)}\n${fmtTime(v)}`;
            if (c.type === "money") return plain(v);
            if (c.type === "int") return count(v);
            return pdfText(v);
        };
        const body = table.rows.map((row, i) => cols.map((c) => cellText(c, row, i)));
        const foot = table.rows.length
            ? [cols.map((c, i) => (c.total
                ? (c.type === "money" ? plain(table.rows.reduce((s, row, ri) => s + (Number(c.get(row, ri)) || 0), 0)) : count(table.rows.reduce((s, row, ri) => s + (Number(c.get(row, ri)) || 0), 0)))
                : i === 0 ? "" : i === 1 ? `Total (${count(table.rows.length)})` : ""))]
            : undefined;
        const columnStyles = {};
        cols.forEach((c, i) => {
            if (c.type === "money" || c.type === "int" || c.label === "#") columnStyles[i] = { halign: "right", cellWidth: "wrap" };
            else if (c.type === "datetime" || c.label === "Reference") columnStyles[i] = { cellWidth: "wrap" };
        });

        doc.autoTable({
            startY: by + 19,
            head: [cols.map((c) => pdfText(c.label))],
            body: body.length ? body : [[{ content: "No transfers match this view.", colSpan: cols.length, styles: { halign: "center", textColor: [100, 116, 139] } }]],
            foot,
            showFoot: "lastPage",
            theme: "grid",
            margin: { left: M, right: M, bottom: 14 },
            styles: { font: "helvetica", fontSize: 7.5, cellPadding: 1.8, textColor: [15, 23, 42], lineColor: [226, 232, 240], lineWidth: 0.1, overflow: "linebreak", valign: "top" },
            headStyles: { fillColor: [241, 245, 249], textColor: [71, 85, 105], fontStyle: "bold", fontSize: 7 },
            footStyles: { fillColor: [241, 245, 249], textColor: [15, 23, 42], fontStyle: "bold" },
            alternateRowStyles: { fillColor: [252, 253, 254] },
            columnStyles,
            didParseCell: (data) => {
                const c = cols[data.column.index];
                if (!c) return;
                if ((data.section === "head" || data.section === "foot") && (c.type === "money" || c.type === "int")) data.cell.styles.halign = "right";
                if (data.section === "body" && c.type === "money" && data.cell.raw) {
                    if (/Credit \(in\)|Credit in/.test(c.label)) data.cell.styles.textColor = [4, 120, 87];
                    if (/Debit \(out\)|Credit out/.test(c.label)) data.cell.styles.textColor = [185, 28, 28];
                }
            },
            didDrawPage: () => {
                const H = doc.internal.pageSize.getHeight();
                doc.setFontSize(7.5);
                doc.setTextColor(148, 163, 184);
                doc.text(pdfText(`Credit History - ${accountTitle()} - ${fmtDate(d.period.from)} to ${fmtDate(d.period.to)}`), M, H - 7);
                doc.text(`Page ${doc.internal.getNumberOfPages()} of {total_pages}`, W - M, H - 7, { align: "right" });
            },
        });
        if (typeof doc.putTotalPages === "function") doc.putTotalPages("{total_pages}");
        return doc;
    }

    function exportPdf(print = false) {
        let doc;
        try {
            doc = buildPdf();
        } catch (error) {
            toast(error.message || "The PDF could not be created.", "warn");
            return;
        }
        if (print) {
            doc.autoPrint();
            const win = window.open(doc.output("bloburl"), "_blank");
            if (!win) {
                doc.save(fileName("pdf", true));
                toast("Pop-ups are blocked, so the PDF was downloaded instead. Open it to print.", "warn");
            }
            return;
        }
        doc.save(fileName("pdf", true));
        toast("PDF downloaded", "ok");
    }

    function runExport(kind) {
        openExport(false);
        if (!state.data) return;
        if (kind !== "xlsx" && !currentTable().rows.length) {
            toast("There are no rows to export in this view.", "warn");
            return;
        }
        // Let the menu close before the heavy work
        setTimeout(() => {
            try {
                if (kind === "xlsx") exportXlsx();
                else if (kind === "csv") exportCsv();
                else if (kind === "pdf") exportPdf(false);
                else if (kind === "print") exportPdf(true);
            } catch (error) {
                console.error("Credit history export failed:", error);
                toast("The export failed. Try again, or choose a shorter period.", "warn");
            }
        }, 30);
    }

    /* ------------------------------------------------------------ events */
    let searchTimer = null;

    function setSort(key) {
        const table = state.tab;
        const current = state.sort[table];
        const textKeys = ["kind", "party", "name", "relation", "remarks", "txn", "by"];
        state.sort[table] = { key, dir: current.key === key ? -current.dir : textKeys.includes(key) ? 1 : -1 };
        state.page = 1;
        renderWorkspace();
    }

    function showParty(key) {
        state.filters = { ...emptyFilters(), party: key };
        filterEl("q").value = "";
        state.tab = "transfers";
        state.page = 1;
        renderWorkspace();
        $("table-wrap").scrollTop = 0;
    }

    root.addEventListener("click", (event) => {
        const target = event.target;
        const act = target.closest("[data-act]")?.dataset.act;
        if (act === "refresh") { loadHistory(); return; }
        if (act === "export-toggle") { openExport($("export-pop").hidden); return; }
        if (act === "clear-filters") {
            state.filters = emptyFilters();
            filterEl("q").value = "";
            state.page = 1;
            renderWorkspace();
            return;
        }
        const exportKind = target.closest("[data-export]")?.dataset.export;
        if (exportKind) { runExport(exportKind); return; }

        const copy = target.closest("[data-copy]")?.dataset.copy;
        if (copy) { copyText(copy); return; }

        const preset = target.closest("[data-preset]")?.dataset.preset;
        if (preset) {
            if (applyPreset(preset)) loadHistory();
            return;
        }
        const dirBtn = target.closest("[data-dir]");
        if (dirBtn && !dirBtn.disabled) {
            state.filters.dir = dirBtn.dataset.dir;
            state.page = 1;
            renderWorkspace();
            return;
        }
        const tab = target.closest("[data-tab]")?.dataset.tab;
        if (tab) {
            if (tab !== state.tab) {
                state.tab = tab;
                state.page = 1;
                renderWorkspace();
            }
            return;
        }
        const sortKey = target.closest("th[data-sort]")?.dataset.sort;
        if (sortKey) { setSort(sortKey); return; }

        const pageBtn = target.closest("[data-goto]");
        if (pageBtn && !pageBtn.disabled) {
            state.page = Number(pageBtn.dataset.goto) || 1;
            renderWorkspace();
            $("table-wrap").scrollTop = 0;
            return;
        }
        const partyRow = target.closest("tr[data-party]");
        if (partyRow) showParty(partyRow.dataset.party);
    });

    root.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        const t = event.target;
        if (t.matches("th[data-sort]")) { event.preventDefault(); setSort(t.dataset.sort); return; }
        if (t.matches("tr[data-party]")) { event.preventDefault(); showParty(t.dataset.party); }
    });

    root.addEventListener("change", (event) => {
        const target = event.target;
        if (target === $("account")) { loadHistory(); return; }
        if (target === $("from") || target === $("to")) {
            state.preset = "custom";
            markPreset();
            return;
        }
        if (target.matches('[data-act="page-size"]')) {
            state.pageSize = Number(target.value) || 50;
            state.page = 1;
            savePrefs();
            renderWorkspace();
            return;
        }
        const filter = target.dataset.filter;
        if (filter === "kind" || filter === "party") {
            state.filters[filter] = target.value;
            state.page = 1;
            renderWorkspace();
        }
    });

    filterEl("q").addEventListener("input", (event) => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            state.filters.q = event.target.value.trim().toLowerCase();
            state.page = 1;
            renderWorkspace();
        }, 180);
    });

    $("controls").addEventListener("submit", (event) => {
        event.preventDefault();
        loadHistory();
    });

    // Document-level: close the export menu on an outside click or Escape.
    // The franchise portals never call cleanupCurrentPage, so these listeners
    // also remove themselves once the page has left the document.
    function onDocClick(event) {
        if (!root.isConnected) { teardown(); return; }
        if (!event.target.closest?.(".chx-menu")) openExport(false);
    }
    function onDocKey(event) {
        if (!root.isConnected) { teardown(); return; }
        if (event.key === "Escape" && !$("export-pop").hidden) {
            openExport(false);
            $("export-btn").focus();
        }
    }
    document.addEventListener("click", onDocClick);
    document.addEventListener("keydown", onDocKey);

    function teardown() {
        state.destroyed = true;
        if (state.controller) state.controller.abort();
        clearTimeout(searchTimer);
        clearTimeout(toastTimer);
        toastEl?.remove();
        toastEl = null;
        document.removeEventListener("click", onDocClick);
        document.removeEventListener("keydown", onDocKey);
    }
    window.cleanupCurrentPage = teardown;

    /* ------------------------------------------------------------ boot */
    applyPreset(DEFAULT_PRESET);
    renderAll();
    const ready = (async () => {
        await loadAccounts();
        await loadHistory();
    })();
    // The admin shell waits for this before showing the page; never hold it long.
    window.subpageReady = Promise.race([ready, new Promise((resolve) => setTimeout(resolve, 6000))]);
})();

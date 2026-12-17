/* ==========================================================================
   Track Ledger — account statement for the signed-in account or any account
   in its network (or all of them together).

   API: GET /api/v1/user/ledger-statement/accounts
        GET /api/v1/user/ledger-statement?account=&from=&to=
        (src/controllers/ledgerStatement.controller.js)

   Tabs: Statement (wallet ledger with running balance) · Bookings (patient
   payments, dues) · Collections (receipts / day-wise by payment mode) ·
   Commission (entries / by source) · Test-wise · Accounts (combined view).
   Export: Excel workbook (all sheets), PDF report, CSV, Print.

   The summary cards always describe the whole period of the chosen account;
   filters narrow the table, its footer totals and the exports.
   ========================================================================== */
(function trackLedgerPage() {
    "use strict";

    // The admin shell builds the page in a hidden staging box while the old page
    // (or a refresh snapshot) is still on screen: bind to the copy being built.
    const root = (() => {
        const pages = Array.from(document.querySelectorAll("#tlxApp"));
        return (
            pages.find((p) => p.closest('[data-staging-content-box="true"]')) ||
            pages.find((p) => !p.closest('[data-lf-snapshot="true"]')) ||
            pages[0] ||
            null
        );
    })();
    if (!root || root.dataset.tlxReady === "1") return;
    root.dataset.tlxReady = "1";

    /* eslint-disable no-undef */
    const BASE = (typeof window.BASE_URL === "string" && window.BASE_URL)
        || (typeof BASE_URL !== "undefined" && BASE_URL)
        || window.location.origin;
    /* eslint-enable no-undef */
    const API = `${BASE}/api/v1/user/ledger-statement`;
    const PREF_KEY = "tlx:prefs:v1";
    const MAX_RANGE_DAYS = 372;
    const PAGE_SIZES = [25, 50, 100, 250, 500];

    const tlx = (name) => root.querySelector(`[data-tlx="${name}"]`);
    const filterEl = (name) => root.querySelector(`[data-filter="${name}"]`);

    /* ------------------------------------------------------------ helpers */
    const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
    const sumBy = (list, fn) => round2(list.reduce((s, x) => s + (Number(fn(x)) || 0), 0));
    const nf2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const nf0 = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
    const nfInt = new Intl.NumberFormat("en-IN");
    const money = (n) => `${round2(n) < 0 ? "-" : ""}₹${nf2.format(Math.abs(round2(n)))}`;
    const moneyShort = (n) => `${round2(n) < 0 ? "-" : ""}₹${nf0.format(Math.abs(round2(n)))}`;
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
    const ROLE_LABELS = { admin: "Lab admin", superFranchisee: "Super franchisee", franchisee: "Franchisee", subFranchisee: "Sub franchisee", staff: "Staff" };
    const roleLabel = (role) => ROLE_LABELS[role] || role || "";
    const badge = (text, tone = "") => `<span class="tlx-badge"${tone ? ` data-tone="${tone}"` : ""}>${esc(text)}</span>`;
    const dash = '<span class="tlx-dash">&mdash;</span>';

    const CAT_TONE = {
        booking: "accent", booking_restored: "accent", refund: "pos", edit_refund: "pos", commission: "violet",
        commission_reversal: "neg", wallet_in: "pos", wallet_out: "warn", inventory: "warn", adjustment: "",
    };
    const PAY_STATUS = {
        paid: { label: "Paid", tone: "pos" },
        partial: { label: "Partly paid", tone: "warn" },
        unpaid: { label: "Unpaid", tone: "neg" },
        untracked: { label: "Not recorded", tone: "" },
        cancelled: { label: "Cancelled", tone: "" },
    };
    const payKey = (b) => (b.cancelled ? "cancelled" : b.paymentStatus || "untracked");

    function reportStatus(b) {
        if (b.cancelled) return { label: "Cancelled", tone: "neg" };
        const s = String(b.status || "").toLowerCase();
        if (s === "completed" || (b.reportReady && !s.includes("partial"))) return { label: "Report ready", tone: "pos" };
        if (s.includes("partial")) return { label: "Partial result", tone: "warn" };
        if (s === "on hold") return { label: "Awaiting sample", tone: "" };
        if (s === "hold") return { label: "On hold", tone: "warn" };
        if (s === "clinical") return { label: "Clinical", tone: "violet" };
        if (s === "pending") return { label: "In process", tone: "accent" };
        return { label: b.status || "—", tone: "" };
    }

    /* ------------------------------------------------------------ prefs */
    function loadPrefs() {
        try { return JSON.parse(window.localStorage.getItem(PREF_KEY) || "{}") || {}; } catch { return {}; }
    }
    function savePrefs() {
        try {
            window.localStorage.setItem(PREF_KEY, JSON.stringify({
                account: tlx("account")?.value || "",
                preset: state.preset,
                from: state.preset === "custom" ? tlx("from").value : "",
                to: state.preset === "custom" ? tlx("to").value : "",
                tab: state.tab,
                pageSize: state.pageSize,
                hidden: state.hidden,
                views: state.views,
            }));
        } catch { /* storage full or blocked */ }
    }
    const prefs = loadPrefs();

    /* ------------------------------------------------------------ state */
    const state = {
        meta: null,
        data: null,
        loading: true,
        error: "",
        seq: 0,
        controller: null,
        tab: prefs.tab || "",
        filters: { q: "", account: "", type: "", doctor: "", lab: "", status: "", mode: "" },
        sort: {},
        page: {},
        pageSize: PAGE_SIZES.includes(prefs.pageSize) ? prefs.pageSize : 50,
        views: { collections: "receipts", commission: "entries", ...(prefs.views || {}) },
        hidden: prefs.hidden && typeof prefs.hidden === "object" ? prefs.hidden : {},
        preset: prefs.preset || "month",
        drawer: null,
        destroyed: false,
    };

    /* ------------------------------------------------------------ period */
    function presetRange(key, now = new Date()) {
        const y = now.getFullYear();
        const m = now.getMonth();
        const day = now.getDate();
        const at = (yy, mm, dd) => new Date(yy, mm, dd);
        const today = at(y, m, day);
        switch (key) {
            case "today": return [today, today];
            case "yesterday": return [at(y, m, day - 1), at(y, m, day - 1)];
            case "7d": return [at(y, m, day - 6), today];
            case "30d": return [at(y, m, day - 29), today];
            case "month": return [at(y, m, 1), today];
            case "lastMonth": return [at(y, m - 1, 1), at(y, m, 0)];
            case "quarter": return [at(y, Math.floor(m / 3) * 3, 1), today];
            case "fy": return [m >= 3 ? at(y, 3, 1) : at(y - 1, 3, 1), today];
            default: return null;
        }
    }

    function applyPreset(key) {
        const range = presetRange(key);
        if (!range) return false;
        state.preset = key;
        tlx("from").value = isoDay(range[0]);
        tlx("to").value = isoDay(range[1]);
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
        const from = parseDay(tlx("from").value);
        const to = parseDay(tlx("to").value);
        if (!from || !to) return { error: "Choose both a start and an end date." };
        if (from > to) return { error: "The start date must be on or before the end date." };
        const end = new Date(to.getFullYear(), to.getMonth(), to.getDate(), 23, 59, 59, 999);
        if ((end - from) / 86400000 > MAX_RANGE_DAYS) return { error: `Choose a period of at most ${MAX_RANGE_DAYS} days (one financial year).` };
        return { from, to: end };
    }

    /* ------------------------------------------------------------ api */
    async function api(url, signal) {
        const res = await fetch(url, { credentials: "same-origin", signal, headers: { Accept: "application/json" } });
        let body = null;
        try { body = await res.json(); } catch { body = null; }
        if (res.status === 401) throw new Error("Your session has expired. Sign in again to see the statement.");
        if (!res.ok || !body || body.success === false) {
            throw new Error(body?.message || `The statement could not be loaded (error ${res.status}).`);
        }
        return body;
    }

    async function loadAccounts() {
        state.meta = await api(`${API}/accounts`);
        renderAccountPicker();
    }

    async function loadStatement() {
        const range = readRange();
        if (range.error) {
            toast(range.error, "warn");
            return;
        }
        const select = tlx("account");
        const account = select.value || state.meta?.self || "";
        if (state.controller) state.controller.abort();
        const controller = new AbortController();
        state.controller = controller;
        const seq = ++state.seq;
        state.loading = true;
        state.error = "";
        closeDrawer();
        renderAll();

        try {
            const qs = new URLSearchParams({ account, from: range.from.toISOString(), to: range.to.toISOString() });
            const body = await api(`${API}?${qs.toString()}`, controller.signal);
            if (seq !== state.seq || state.destroyed) return;
            state.data = prepare(body);
            state.loading = false;
            state.page = {};
            state.filters = { q: "", account: "", type: "", doctor: "", lab: "", status: "", mode: "" };
            filterEl("q").value = "";
            const tabs = tabsFor(state.data).map((t) => t.key);
            if (!tabs.includes(state.tab)) state.tab = state.data.one ? "bookings" : "statement";
            savePrefs();
            renderAll();
        } catch (error) {
            if (error?.name === "AbortError" || seq !== state.seq || state.destroyed) return;
            state.loading = false;
            state.error = error?.message || "The statement could not be loaded.";
            renderAll();
        }
    }

    /* ------------------------------------------------------------ data */
    function prepare(body) {
        const one = body.modelType === "1layer";
        const accounts = new Map(body.accounts.map((a) => [a.id, a]));
        const accountName = (id) => accounts.get(id)?.name || "";
        const bookings = new Map();
        body.bookings.forEach((b) => {
            const row = { ...b, at: b.at ? new Date(b.at) : null };
            row.testNames = (row.items || []).map((i) => i.name).filter(Boolean);
            row.accountName = accountName(row.account);
            row.search = [
                row.bookingId, row.patient?.name, row.patient?.phone, row.doctor, row.lab, row.subFranchisee,
                row.barcodes.join(" "), row.testNames.join(" "), row.accountName, row.status, row.paymentMode,
            ].join(" ").toLowerCase();
            bookings.set(row.ref, row);
        });

        const entries = body.entries.map((e, i) => {
            const booking = e.caseId ? bookings.get(e.caseId) || null : null;
            const testNames = e.tests.length ? e.tests.map((t) => t.name).filter(Boolean) : (booking?.testNames || []);
            const row = {
                ...e,
                seq: i + 1,
                at: new Date(e.at),
                booking,
                bookingNo: booking?.bookingId || "",
                patient: e.patient || booking?.patient?.name || "",
                doctor: booking?.doctor || "",
                lab: booking?.lab || "",
                testNames,
                accountName: accountName(e.account),
                debit: e.type === "debit" ? e.amount : 0,
                credit: e.type === "credit" ? e.amount : 0,
                categoryLabel: body.categories?.[e.category] || e.category,
            };
            row.search = [
                row.narration, row.patient, row.bookingNo, row.barcodes.join(" "), testNames.join(" "), row.txn,
                row.remarks, row.counterparty?.name, row.doctor, row.lab, row.accountName, row.categoryLabel,
                String(row.amount), row.order ? row.order.items.map((x) => x.title).join(" ") : "",
            ].join(" ").toLowerCase();
            return row;
        });

        const own = [...bookings.values()].filter((b) => b.own).sort((a, b) => a.at - b.at);

        const collections = body.collections.map((c, i) => {
            const booking = bookings.get(c.bookingRef) || null;
            const row = {
                ...c,
                id: `c${i}`,
                at: new Date(c.at),
                booking,
                bookingNo: booking?.bookingId || "",
                patient: booking?.patient?.name || "",
                doctor: booking?.doctor || "",
                lab: booking?.lab || "",
                accountName: accountName(c.account),
            };
            row.search = [row.bookingNo, row.patient, row.mode, row.by, row.note, row.doctor, row.lab, row.accountName, String(row.amount)].join(" ").toLowerCase();
            return row;
        });

        const commission = entries
            .filter((e) => e.category === "commission" || e.category === "commission_reversal")
            .map((e) => ({
                id: e.id,
                at: e.at,
                entry: e,
                account: e.account,
                accountName: e.accountName,
                from: e.counterparty?.name || (e.booking ? accountName(e.booking.account) : "") || "Unknown",
                bookingNo: e.bookingNo || (e.narration.match(/booking\s+(\S+)/i) || [])[1] || "",
                patient: e.patient,
                doctor: e.doctor,
                lab: e.lab,
                testNames: e.testNames,
                rate: e.tests.some((t) => t.price !== null) ? sumBy(e.tests, (t) => t.price) : null,
                amount: e.category === "commission_reversal" ? -e.amount : e.amount,
                reversed: e.category === "commission_reversal",
                search: e.search,
            }));

        const doctors = [...new Set([...bookings.values()].map((b) => b.doctor).filter(Boolean))].sort((a, b) => a.localeCompare(b));
        const labs = [...new Set([...bookings.values()].map((b) => b.lab).filter(Boolean))].sort((a, b) => a.localeCompare(b));
        const modes = [...new Set(collections.map((c) => c.mode))].sort(modeOrder);

        const data = {
            raw: body,
            one,
            scope: body.scope,
            period: { from: new Date(body.period.from), to: new Date(body.period.to) },
            generatedAt: new Date(body.generatedAt),
            accounts,
            bookings,
            entries,
            own,
            collections,
            commission,
            doctors,
            labs,
            modes,
        };
        data.kpi = computeKpis(data);
        data.testCount = testSummary(own).length;
        return data;
    }

    const MODE_ORDER = ["Cash", "UPI", "Card", "Online", "Cheque", "Other"];
    function modeOrder(a, b) {
        const ia = MODE_ORDER.indexOf(a);
        const ib = MODE_ORDER.indexOf(b);
        return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    }

    function computeKpis(d) {
        const active = d.own.filter((b) => !b.cancelled);
        const cancelled = d.own.filter((b) => b.cancelled);
        const tracked = active.filter((b) => b.paymentTracked);
        const byCat = (cat) => d.entries.filter((e) => e.category === cat);
        const modes = {};
        d.collections.forEach((c) => { modes[c.mode] = round2((modes[c.mode] || 0) + c.amount); });
        const walletRows = d.entries.filter((e) => e.wallet || e.category === "inventory");
        const net = sumBy(active, (b) => b.net);
        const trackedNet = sumBy(tracked, (b) => b.net);
        const trackedPaid = sumBy(tracked, (b) => b.paid);
        return {
            bookings: d.own.length,
            cancelled: cancelled.length,
            cancelledValue: sumBy(cancelled, (b) => b.net),
            gross: sumBy(active, (b) => b.gross),
            discount: sumBy(active, (b) => b.discount),
            net,
            avg: active.length ? round2(net / active.length) : 0,
            collected: sumBy(d.collections, (c) => c.amount),
            receipts: d.collections.length,
            modes,
            due: sumBy(tracked, (b) => b.due),
            dueCount: tracked.filter((b) => b.due > 0).length,
            untracked: active.length - tracked.length,
            collectionRate: trackedNet > 0 ? Math.round((trackedPaid / trackedNet) * 1000) / 10 : null,
            trackedNet,
            trackedPaid,
            commission: sumBy(byCat("commission"), (e) => e.amount),
            commissionReversed: sumBy(byCat("commission_reversal"), (e) => e.amount),
            commissionBookings: new Set(byCat("commission").map((e) => e.caseId || e.id)).size,
            refunds: sumBy(byCat("refund"), (e) => e.amount),
            refundCount: byCat("refund").length,
            walletIn: sumBy(byCat("wallet_in"), (e) => e.amount),
            walletInCount: byCat("wallet_in").length,
            walletOut: sumBy(byCat("wallet_out"), (e) => e.amount),
            inventory: sumBy(byCat("inventory"), (e) => e.amount),
            inventoryCount: byCat("inventory").length,
            creditCount: walletRows.filter((e) => e.type === "credit").length,
            debitCount: walletRows.filter((e) => e.type === "debit").length,
            nonWallet: d.entries.filter((e) => !e.wallet && e.category !== "inventory").length,
        };
    }

    function testSummary(bookings) {
        const map = new Map();
        bookings.filter((b) => !b.cancelled).forEach((b) => {
            (b.items || []).forEach((item) => {
                if (!item.name) return;
                const key = `${item.type}|${item.name.toLowerCase()}`;
                const row = map.get(key) || { id: key, name: item.name, type: item.type, count: 0, amount: 0, priced: 0 };
                row.count += 1;
                if (item.price !== null && item.price !== undefined) {
                    row.amount = round2(row.amount + item.price);
                    row.priced += 1;
                }
                map.set(key, row);
            });
        });
        const rows = [...map.values()];
        const total = sumBy(rows, (r) => r.amount);
        rows.forEach((r) => {
            r.avg = r.priced ? round2(r.amount / r.priced) : null;
            r.share = total > 0 ? r.amount / total : 0;
            r.search = `${r.name} ${r.type}`.toLowerCase();
        });
        return rows.sort((a, b) => b.amount - a.amount || b.count - a.count);
    }

    /* ------------------------------------------------------------ filters */
    const FILTER_TABS = {
        q: ["statement", "bookings", "collections", "commission", "tests", "accounts"],
        account: ["statement", "bookings", "collections", "commission", "tests"],
        type: ["statement"],
        doctor: ["statement", "bookings", "collections", "commission", "tests"],
        lab: ["statement", "bookings", "collections", "commission", "tests"],
        status: ["bookings"],
        mode: ["collections"],
    };

    const filterApplies = (name, tab) => FILTER_TABS[name].includes(tab)
        && (name !== "mode" || state.views.collections === "receipts")
        && (name !== "account" || state.data?.scope === "all");

    function matches(row, tab, skipQuery = false) {
        const f = state.filters;
        if (!skipQuery && f.q && !String(row.search || "").includes(f.q)) return false;
        if (f.account && filterApplies("account", tab) && row.account !== f.account) return false;
        if (f.doctor && filterApplies("doctor", tab) && row.doctor !== f.doctor) return false;
        if (f.lab && filterApplies("lab", tab) && row.lab !== f.lab) return false;
        if (f.type && tab === "statement" && row.category !== f.type) return false;
        if (f.status && tab === "bookings" && payKey(row) !== f.status) return false;
        if (f.mode && tab === "collections" && row.mode !== f.mode) return false;
        return true;
    }

    const activeFilters = (tab) => Object.keys(state.filters).filter((k) => state.filters[k] && filterApplies(k, tab));

    const FILTER_LABELS = { q: "Search", account: "Account", type: "Type", doctor: "Doctor", lab: "Lab", status: "Payment", mode: "Mode" };
    function filterValueText(k) {
        const v = state.filters[k];
        if (k === "account") return state.data.accounts.get(v)?.name || v;
        if (k === "type") return state.data.raw.categories?.[v] || v;
        if (k === "status") return PAY_STATUS[v]?.label || v;
        return v;
    }
    /** Filters that narrow the given tab, as text (for PDF / CSV headers). */
    function filtersText(tab) {
        return activeFilters(tab).map((k) => `${FILTER_LABELS[k]}: ${filterValueText(k)}`).join("; ");
    }
    /** Every filter that is set, whichever tab it narrows (for the workbook summary). */
    function allFiltersText() {
        return Object.keys(state.filters)
            .filter((k) => state.filters[k] && (k !== "account" || state.data?.scope === "all"))
            .map((k) => `${FILTER_LABELS[k]}: ${filterValueText(k)}`)
            .join("; ");
    }

    /* ------------------------------------------------------------ tables */
    function tabsFor(d) {
        const tabs = [
            { key: "statement", label: "Statement", icon: "fa-book-open", count: d.entries.length, pdfTitle: "Account statement" },
            { key: "bookings", label: "Bookings & payments", icon: "fa-flask-vial", count: d.own.length, pdfTitle: "Bookings and patient payments" },
            { key: "collections", label: "Collections", icon: "fa-money-bill-wave", count: d.collections.length, pdfTitle: "Patient collections" },
        ];
        if (!d.one) tabs.push({ key: "commission", label: "Commission", icon: "fa-hand-holding-dollar", count: d.commission.length, pdfTitle: "Commission" });
        tabs.push({ key: "tests", label: "Test-wise", icon: "fa-layer-group", count: d.testCount, pdfTitle: "Test-wise business" });
        if (d.scope === "all") tabs.push({ key: "accounts", label: "Accounts", icon: "fa-users", count: d.raw.accounts.length, pdfTitle: "Account-wise summary" });
        return tabs;
    }

    const VIEWS = {
        collections: [{ key: "receipts", label: "Receipts" }, { key: "daily", label: "Day-wise" }],
        commission: [{ key: "entries", label: "Entries" }, { key: "sources", label: "By source" }],
    };

    function paymentCell(b) {
        if (!b) return dash;
        if (b.cancelled) return badge("Cancelled");
        if (!b.paymentTracked) return `<span class="tlx-note" title="Payment was not recorded for this booking">Not recorded</span>`;
        if (b.due > 0) return badge(`Due ${moneyShort(b.due)}`, b.paid > 0 ? "warn" : "neg");
        return badge("Paid", "pos");
    }

    function testsCell(names) {
        if (!names.length) return dash;
        const shown = names.slice(0, 3).map((n) => `<span class="tlx-tag" title="${esc(n)}">${esc(n)}</span>`).join("");
        const more = names.length > 3 ? `<span class="tlx-tag" title="${esc(names.slice(3).join(", "))}">+${names.length - 3}</span>` : "";
        return `<div class="tlx-tests">${shown}${more}</div>`;
    }

    const dateCol = (label = "Date") => ({
        key: "at", label, fixed: true, nowrap: true, type: "datetime",
        sort: (r) => r.at,
        value: (r) => r.at,
        html: (r) => `<span class="tlx-strong">${esc(fmtDate(r.at))}</span><span class="tlx-sub-line">${esc(fmtTime(r.at))}</span>`,
    });
    const accountCol = () => ({
        key: "account", label: "Account", when: (d) => d.scope === "all",
        value: (r) => r.accountName,
        html: (r) => `<span class="tlx-strong">${esc(r.accountName)}</span><span class="tlx-sub-line">${esc(roleLabel(state.data.accounts.get(r.account)?.role))}</span>`,
    });
    const moneyCol = (key, label, value, extra = {}) => ({
        key, label, type: "money", align: "right", total: true, value,
        html: (r) => { const v = value(r); return v === null || v === undefined || v === "" ? dash : `<span class="tlx-amt">${esc(money(v))}</span>`; },
        ...extra,
    });

    function statementColumns(d) {
        return [
            { key: "seq", label: "#", fixed: true, align: "right", type: "int", sort: (r) => r.seq, value: (r) => r.seq, html: (r) => `<span class="tlx-dash">${r.seq}</span>` },
            dateCol(),
            accountCol(),
            {
                key: "category", label: "Type", nowrap: true, value: (r) => r.categoryLabel,
                html: (r) => badge(r.categoryLabel, CAT_TONE[r.category]),
            },
            {
                key: "narration", label: "Particulars", fixed: true, minWidth: 240, value: (r) => r.narration,
                pdf: (r) => [r.narration, particularsLine(r)].filter(Boolean).join("\n"),
                html: (r) => {
                    const line = particularsLine(r);
                    return `<span class="tlx-strong">${esc(r.narration)}</span>${line ? `<span class="tlx-sub-line">${esc(line)}</span>` : ""}`;
                },
            },
            { key: "patient", label: "Patient", hidden: true, value: (r) => r.patient },
            { key: "bookingNo", label: "Booking ID", hidden: true, nowrap: true, value: (r) => r.bookingNo },
            { key: "barcodes", label: "Barcode", hidden: true, value: (r) => r.barcodes.join(", ") },
            { key: "tests", label: "Tests", minWidth: 150, value: (r) => r.testNames.join(", "), html: (r) => testsCell(r.testNames) },
            { key: "doctor", label: "Doctor", hidden: !d.one, value: (r) => r.doctor },
            { key: "lab", label: "Lab", hidden: true, when: () => !d.one, value: (r) => r.lab },
            {
                key: "payment", label: "Patient payment", nowrap: true,
                value: (r) => (r.booking && /^booking/.test(r.category) ? paymentText(r.booking) : ""),
                html: (r) => (r.booking && /^booking/.test(r.category) ? paymentCell(r.booking) : dash),
            },
            moneyCol("discount", "Discount", (r) => (r.discount.amount ? r.discount.amount : null), { hidden: !d.one, total: true }),
            { key: "counterparty", label: "From / To", hidden: true, value: (r) => r.counterparty?.name || "" },
            { key: "remarks", label: "Remarks", hidden: true, value: (r) => r.remarks },
            { key: "txn", label: "Reference", hidden: true, nowrap: true, value: (r) => r.txn },
            moneyCol("debit", "Debit", (r) => (r.debit ? r.debit : null), { fixed: true, tone: "neg" }),
            moneyCol("credit", "Credit", (r) => (r.credit ? r.credit : null), { fixed: true, tone: "pos" }),
            {
                key: "balance", label: "Balance", type: "money", align: "right", when: () => !d.one,
                sort: (r) => r.balance, value: (r) => r.balance,
                html: (r) => (r.balance === null
                    ? `<span class="tlx-dash" title="Lab-side entry: it did not change any wallet">&mdash;</span>`
                    : `<span class="tlx-amt">${esc(money(r.balance))}</span>`),
            },
        ];
    }

    function particularsLine(r) {
        const parts = [];
        if (r.patient && !r.narration.toLowerCase().includes(r.patient.toLowerCase())) parts.push(r.patient);
        if (r.barcodes.length) parts.push(r.barcodes.join(", "));
        if (r.counterparty?.name) parts.push(`${r.type === "credit" ? "from" : "to"} ${r.counterparty.name}`);
        if (r.remarks) parts.push(r.remarks);
        if (r.order) parts.push(`${r.order.items.length} item${r.order.items.length === 1 ? "" : "s"} · ${r.order.status || "pending"}`);
        if (!r.wallet && r.category !== "inventory" && !state.data?.one) parts.push("not via wallet");
        return parts.join(" · ");
    }

    function paymentText(b) {
        if (b.cancelled) return "Cancelled";
        if (!b.paymentTracked) return "Not recorded";
        return b.due > 0 ? `Due ${plain(b.due)}` : "Paid";
    }

    function bookingColumns(d) {
        return [
            dateCol(),
            {
                key: "bookingId", label: "Booking", fixed: true, nowrap: true, value: (r) => r.bookingId,
                html: (r) => `<span class="tlx-strong">${esc(r.bookingId)}</span>${r.barcodes.length ? `<span class="tlx-sub-line">${esc(r.barcodes.join(", "))}</span>` : ""}`,
            },
            accountCol(),
            {
                key: "patient", label: "Patient", fixed: true, minWidth: 150, value: (r) => r.patient.name,
                pdf: (r) => [r.patient.name, patientMeta(r)].filter(Boolean).join("\n"),
                html: (r) => `<span class="tlx-strong">${esc(r.patient.name || "—")}</span>${patientMeta(r) ? `<span class="tlx-sub-line">${esc(patientMeta(r))}</span>` : ""}`,
            },
            { key: "phone", label: "Phone", hidden: true, nowrap: true, value: (r) => r.patient.phone },
            { key: "doctor", label: "Doctor", nowrap: true, value: (r) => r.doctor },
            { key: "lab", label: "Lab", nowrap: true, when: () => !d.one, hidden: !d.labs.length, value: (r) => r.lab },
            { key: "tests", label: "Tests", minWidth: 150, value: (r) => r.testNames.join(", "), html: (r) => testsCell(r.testNames) },
            moneyCol("gross", "Amount", (r) => r.gross),
            moneyCol("discount", "Discount", (r) => r.discount),
            moneyCol("net", "Net", (r) => r.net, { fixed: true }),
            moneyCol("paid", "Paid", (r) => r.paid, { tone: "pos" }),
            moneyCol("due", "Due", (r) => (r.cancelled ? null : r.due), { tone: "neg" }),
            {
                key: "payStatus", label: "Payment", nowrap: true, value: (r) => PAY_STATUS[payKey(r)].label,
                html: (r) => badge(PAY_STATUS[payKey(r)].label, PAY_STATUS[payKey(r)].tone),
            },
            { key: "mode", label: "Mode", hidden: true, value: (r) => [...new Set(r.payments.map((p) => p.mode))].join(", ") || r.paymentMode },
            {
                key: "report", label: "Report", nowrap: true, value: (r) => reportStatus(r).label,
                html: (r) => badge(reportStatus(r).label, reportStatus(r).tone),
            },
        ];
    }

    const patientMeta = (b) => [b.patient.age ? `${b.patient.age} Y` : "", b.patient.gender].filter(Boolean).join(" · ");

    function collectionColumns() {
        return [
            dateCol("Received"),
            { key: "bookingNo", label: "Booking", nowrap: true, value: (r) => r.bookingNo, html: (r) => `<span class="tlx-strong">${esc(r.bookingNo || "—")}</span>` },
            accountCol(),
            { key: "patient", label: "Patient", value: (r) => r.patient },
            { key: "doctor", label: "Doctor", hidden: true, value: (r) => r.doctor },
            { key: "mode", label: "Mode", nowrap: true, value: (r) => r.mode, html: (r) => `<span class="tlx-tag">${esc(r.mode)}</span>` },
            { key: "by", label: "Received by", value: (r) => r.by },
            { key: "note", label: "Note", value: (r) => r.note },
            moneyCol("amount", "Amount", (r) => r.amount, { fixed: true, tone: "pos" }),
        ];
    }

    function dailyColumns(d) {
        return [
            {
                key: "day", label: "Date", fixed: true, type: "date", nowrap: true, sort: (r) => r.day, value: (r) => r.day,
                html: (r) => `<span class="tlx-strong">${esc(fmtDate(r.day))}</span>`,
            },
            { key: "receipts", label: "Receipts", align: "right", type: "int", total: true, value: (r) => r.receipts },
            ...d.modes.map((mode) => moneyCol(`m:${mode}`, mode, (r) => r.modes[mode] || null)),
            moneyCol("total", "Total", (r) => r.total, { fixed: true }),
        ];
    }

    function commissionColumns() {
        return [
            dateCol(),
            accountCol(),
            { key: "from", label: "From", value: (r) => r.from, html: (r) => `<span class="tlx-strong">${esc(r.from)}</span>` },
            { key: "bookingNo", label: "Booking", nowrap: true, value: (r) => r.bookingNo },
            { key: "patient", label: "Patient", value: (r) => r.patient },
            { key: "tests", label: "Tests", value: (r) => r.testNames.join(", "), html: (r) => testsCell(r.testNames) },
            moneyCol("rate", "Booking rate", (r) => r.rate, { total: false }),
            {
                key: "kind", label: "Type", nowrap: true, value: (r) => (r.reversed ? "Reversed" : "Earned"),
                html: (r) => (r.reversed ? badge("Reversed", "neg") : badge("Earned", "violet")),
            },
            moneyCol("amount", "Commission", (r) => r.amount, { fixed: true }),
        ];
    }

    function sourceColumns() {
        return [
            { key: "from", label: "Source", fixed: true, value: (r) => r.from, html: (r) => `<span class="tlx-strong">${esc(r.from)}</span>` },
            { key: "bookings", label: "Bookings", align: "right", type: "int", total: true, value: (r) => r.bookings },
            moneyCol("earned", "Earned", (r) => r.earned, { tone: "pos" }),
            moneyCol("reversed", "Reversed", (r) => r.reversed, { tone: "neg" }),
            moneyCol("net", "Net commission", (r) => r.net, { fixed: true }),
        ];
    }

    function testColumns() {
        return [
            { key: "rank", label: "#", align: "right", fixed: true, type: "int", sort: (r) => r.rank, value: (r) => r.rank, html: (r) => `<span class="tlx-dash">${r.rank}</span>` },
            { key: "name", label: "Test / panel / package", fixed: true, value: (r) => r.name, html: (r) => `<span class="tlx-strong">${esc(r.name)}</span>` },
            { key: "type", label: "Type", nowrap: true, value: (r) => r.type.charAt(0).toUpperCase() + r.type.slice(1), html: (r) => `<span class="tlx-tag">${esc(r.type.charAt(0).toUpperCase() + r.type.slice(1))}</span>` },
            { key: "count", label: "Count", align: "right", type: "int", total: true, value: (r) => r.count },
            moneyCol("avg", "Avg. rate", (r) => r.avg, { total: false }),
            moneyCol("amount", "Amount", (r) => r.amount, { fixed: true }),
            {
                key: "share", label: "Share", type: "pct", align: "right", value: (r) => Math.round(r.share * 1000) / 10,
                html: (r) => `<div style="display:flex;align-items:center;gap:8px;justify-content:flex-end"><div class="tlx-bar" style="width:90px"><i style="width:${Math.max(2, Math.round(r.share * 100))}%"></i></div><span class="tlx-amt">${(r.share * 100).toFixed(1)}%</span></div>`,
            },
        ];
    }

    function accountColumns() {
        return [
            {
                key: "name", label: "Account", fixed: true, value: (r) => r.name,
                html: (r) => `<span class="tlx-strong">${esc(r.name)}</span><span class="tlx-sub-line">${esc(roleLabel(r.role))}${r.username ? ` · @${esc(r.username)}` : ""}</span>`,
            },
            moneyCol("opening", "Opening", (r) => r.opening),
            moneyCol("credits", "Credits", (r) => r.credits, { tone: "pos" }),
            moneyCol("debits", "Debits", (r) => r.debits, { tone: "neg" }),
            moneyCol("closing", "Closing", (r) => r.closing, { fixed: true }),
            { key: "bookings", label: "Bookings", align: "right", type: "int", total: true, value: (r) => r.bookings },
            moneyCol("net", "Net billed", (r) => r.net),
            moneyCol("collected", "Collected", (r) => r.collected),
            moneyCol("due", "Due", (r) => r.due, { tone: "neg" }),
            moneyCol("commission", "Commission", (r) => r.commission),
        ];
    }

    /** Rows + columns of a tab (or of a tab's sub view) after filters. */
    function tableFor(tab) {
        const d = state.data;
        switch (tab) {
            case "statement":
                return { key: "statement", columns: statementColumns(d), rows: d.entries.filter((r) => matches(r, tab)), defaultSort: { key: "seq", dir: 1 }, open: "entry" };
            case "bookings":
                return { key: "bookings", columns: bookingColumns(d), rows: d.own.filter((r) => matches(r, tab)), defaultSort: { key: "at", dir: -1 }, open: "booking", rowId: (r) => r.ref, totalFilter: (r) => !r.cancelled, totalNoun: "active bookings" };
            case "collections": {
                const rows = d.collections.filter((r) => matches(r, tab));
                if (state.views.collections === "daily") {
                    const map = new Map();
                    rows.forEach((c) => {
                        const key = isoDay(c.at);
                        const row = map.get(key) || { id: key, day: parseDay(key), receipts: 0, modes: {}, total: 0 };
                        row.receipts += 1;
                        row.modes[c.mode] = round2((row.modes[c.mode] || 0) + c.amount);
                        row.total = round2(row.total + c.amount);
                        map.set(key, row);
                    });
                    return { key: "collections:daily", columns: dailyColumns(d), rows: [...map.values()], defaultSort: { key: "day", dir: -1 } };
                }
                return { key: "collections", columns: collectionColumns(), rows, defaultSort: { key: "at", dir: -1 }, open: "booking", rowId: (r) => r.id };
            }
            case "commission": {
                const rows = d.commission.filter((r) => matches(r, tab));
                if (state.views.commission === "sources") {
                    const map = new Map();
                    rows.forEach((c) => {
                        const row = map.get(c.from) || { id: c.from, from: c.from, cases: new Set(), earned: 0, reversed: 0, net: 0 };
                        row.cases.add(c.entry.caseId || c.id);
                        if (c.reversed) row.reversed = round2(row.reversed - c.amount);
                        else row.earned = round2(row.earned + c.amount);
                        row.net = round2(row.earned - row.reversed);
                        map.set(c.from, row);
                    });
                    const list = [...map.values()].map((r) => ({ ...r, bookings: r.cases.size, search: r.from.toLowerCase() }));
                    return { key: "commission:sources", columns: sourceColumns(), rows: list, defaultSort: { key: "net", dir: -1 } };
                }
                return { key: "commission", columns: commissionColumns(), rows, defaultSort: { key: "at", dir: -1 }, open: "entry" };
            }
            case "tests": {
                const rows = testSummary(d.own.filter((b) => matches(b, tab, true)))
                    .map((r, i) => ({ ...r, rank: i + 1 }))
                    .filter((r) => !state.filters.q || r.search.includes(state.filters.q));
                return { key: "tests", columns: testColumns(), rows, defaultSort: { key: "rank", dir: 1 } };
            }
            case "accounts": {
                const rows = accountSummaries(d).filter((r) => !state.filters.q || r.search.includes(state.filters.q));
                return { key: "accounts", columns: accountColumns(), rows, defaultSort: null, open: "account" };
            }
            default:
                return { key: tab, columns: [], rows: [] };
        }
    }

    function accountSummaries(d) {
        return d.raw.accounts.map((a) => {
            const own = d.own.filter((b) => b.account === a.id && !b.cancelled);
            const tracked = own.filter((b) => b.paymentTracked);
            return {
                ...a,
                bookings: own.length,
                net: sumBy(own, (b) => b.net),
                collected: sumBy(d.collections.filter((c) => c.account === a.id), (c) => c.amount),
                due: sumBy(tracked, (b) => b.due),
                commission: sumBy(d.commission.filter((c) => c.account === a.id), (c) => c.amount),
                search: `${a.name} ${a.username} ${roleLabel(a.role)}`.toLowerCase(),
            };
        });
    }

    const visibleColumns = (table) => {
        const hidden = new Set(state.hidden[table.key] || []);
        const forced = new Set(state.hidden[`${table.key}:shown`] || []);
        return table.columns.filter((c) => (!c.when || c.when(state.data)) && (c.fixed || forced.has(c.key) || (!c.hidden && !hidden.has(c.key))));
    };

    function compare(a, b) {
        const empty = (v) => v === null || v === undefined || v === "";
        if (empty(a) && empty(b)) return 0;
        if (empty(a)) return 1;
        if (empty(b)) return -1;
        if (a instanceof Date || b instanceof Date) return new Date(a) - new Date(b);
        if (typeof a === "number" && typeof b === "number") return a - b;
        return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
    }

    function sortedRows(table) {
        const sort = state.sort[table.key] || table.defaultSort;
        if (!sort) return table.rows;
        const col = table.columns.find((c) => c.key === sort.key);
        if (!col) return table.rows;
        const get = col.sort || col.value;
        return table.rows.slice().sort((x, y) => {
            const a = get(x);
            const b = get(y);
            const empty = (v) => v === null || v === undefined || v === "";
            if (empty(a) || empty(b)) return compare(a, b); // blanks last either way
            return compare(a, b) * sort.dir;
        });
    }

    /* ------------------------------------------------------------ render */
    function renderAll() {
        renderNotices();
        renderAccountStrip();
        renderWallet();
        renderKpis();
        renderWorkspace();
        const exportBtn = root.querySelector('[data-act="export-toggle"]');
        exportBtn.disabled = !state.data || state.loading;
        const refresh = root.querySelector('[data-act="refresh"]');
        refresh.classList.toggle("is-loading", state.loading);
        refresh.disabled = state.loading;
        tlx("view").disabled = state.loading || !state.meta;
        const sub = tlx("subtitle");
        if (state.meta?.modelType === "1layer") sub.textContent = "Bookings, patient payments, dues and collections of your lab, with exports.";
    }

    function renderAccountPicker() {
        const select = tlx("account");
        const { accounts, self } = state.meta;
        const parts = [];
        accounts.forEach((a, i) => {
            if (i === 0) {
                parts.push(`<option value="${esc(a.id)}">My account — ${esc(a.name)}</option>`);
                if (accounts.length > 1) {
                    parts.push(`<option value="all">All accounts combined (${accounts.length})</option>`);
                    parts.push('<optgroup label="Network accounts">');
                }
                return;
            }
            const indent = a.depth > 1 ? `${"   ".repeat(a.depth - 1)}└ ` : "";
            parts.push(`<option value="${esc(a.id)}">${esc(`${indent}${a.name} · ${roleLabel(a.role)}${a.isActive ? "" : " (inactive)"}`)}</option>`);
        });
        if (accounts.length > 1) parts.push("</optgroup>");
        select.innerHTML = parts.join("");
        const wanted = prefs.account;
        select.value = wanted && (wanted === "all" ? accounts.length > 1 : accounts.some((a) => a.id === wanted)) ? wanted : self;
        const single = accounts.length <= 1;
        tlx("account-field").hidden = single;
        tlx("controls").classList.toggle("is-single", single);
    }

    function renderNotices() {
        const box = tlx("notices");
        const parts = [];
        if (state.error) {
            parts.push(`<div class="tlx-notice tlx-notice--error" role="alert"><i class="fa-solid fa-triangle-exclamation"></i><span>${esc(state.error)}</span><button type="button" class="tlx-btn tlx-btn--sm" data-act="retry">Try again</button></div>`);
        }
        const d = state.data;
        if (d && !state.loading && d.raw.truncated?.entries) {
            parts.push(`<div class="tlx-notice tlx-notice--warn"><i class="fa-solid fa-circle-info"></i><span>This period has more than ${count(d.raw.truncated.limit)} transactions. Only the first ${count(d.raw.truncated.limit)} are shown. Choose a shorter period to see everything.</span></div>`);
        }
        box.innerHTML = parts.join("");
        box.hidden = !parts.length;
    }

    function renderAccountStrip() {
        const box = tlx("account-strip");
        const d = state.loading ? null : state.data;
        if (!d) {
            box.innerHTML = `<div class="tlx-avatar"><i class="fa-solid fa-user"></i></div><div class="tlx-account-main"><span class="tlx-skel" style="width:220px"></span><span class="tlx-skel" style="width:320px;margin-top:8px"></span></div>`;
            box.hidden = Boolean(state.error && !state.meta);
            return;
        }
        box.hidden = false;
        const period = `${fmtDate(d.period.from)} – ${fmtDate(d.period.to)}`;
        if (d.scope === "all") {
            const wallet = sumBy(d.raw.accounts, (a) => a.wallet);
            box.innerHTML = `
                <div class="tlx-avatar"><i class="fa-solid fa-sitemap"></i></div>
                <div class="tlx-account-main">
                    <div class="tlx-account-name">All accounts combined <span class="tlx-role">${count(d.raw.accounts.length)} accounts</span></div>
                    <div class="tlx-account-meta">${esc(period)} · Generated ${esc(fmtDateTime(d.generatedAt))}</div>
                </div>
                ${d.one ? "" : `<div class="tlx-account-side"><span>Wallets now</span><b class="num">${esc(money(wallet))}</b><small>Total of all accounts</small></div>`}`;
            return;
        }
        const a = d.raw.accounts[0];
        const overdraft = a.overdraftAllowed && a.overdraftLimit > 0 ? `Overdraft up to ${moneyShort(a.overdraftLimit)}` : "Current booking wallet";
        box.innerHTML = `
            <div class="tlx-avatar">${esc(initials(a.name))}</div>
            <div class="tlx-account-main">
                <div class="tlx-account-name">${esc(a.name)} <span class="tlx-role">${esc(roleLabel(a.role))}</span>${a.isActive ? "" : ' <span class="tlx-role">Inactive</span>'}</div>
                <div class="tlx-account-meta">${a.username ? `@${esc(a.username)} · ` : ""}${esc(period)} · Generated ${esc(fmtDateTime(d.generatedAt))}</div>
            </div>
            ${d.one ? "" : `<div class="tlx-account-side"><span>Wallet now</span><b class="num ${a.wallet < 0 ? "tlx-neg" : ""}">${esc(money(a.wallet))}</b><small>${esc(overdraft)}</small></div>`}`;
    }

    function renderWallet() {
        const box = tlx("wallet");
        const d = state.data;
        const oneLayer = d ? d.one : state.meta?.modelType === "1layer";
        if (oneLayer || (state.error && !d)) {
            box.hidden = true;
            return;
        }
        box.hidden = false;
        if (!d || state.loading) {
            const cell = '<div class="tlx-wallet-cell"><span class="tlx-skel" style="width:60%"></span><span class="tlx-skel tlx-skel--lg"></span></div>';
            box.innerHTML = [cell, '<span class="tlx-wallet-op">+</span>', cell, '<span class="tlx-wallet-op">&minus;</span>', cell, '<span class="tlx-wallet-op">=</span>', cell].join("");
            return;
        }
        const t = d.raw.totals;
        const k = d.kpi;
        const label = d.scope === "all" ? "Combined " : "";
        const cell = (name, value, foot, cls = "") => `
            <div class="tlx-wallet-cell ${cls}">
                <span class="tlx-wallet-label">${esc(name)}</span>
                <span class="tlx-wallet-value num">${esc(value)}</span>
                <span class="tlx-kpi-foot">${foot}</span>
            </div>`;
        const diff = Math.abs(t.difference) >= 0.01
            ? `<div class="tlx-wallet-note"><i class="fa-solid fa-circle-info"></i><span>${esc(money(t.difference))} of wallet change is not explained by ledger entries (for example a balance edited directly). The closing balance shows the real wallet.</span></div>`
            : "";
        box.innerHTML = [
            cell(`${label}Opening balance`, money(t.opening), `On ${esc(fmtDate(d.period.from))}`),
            '<span class="tlx-wallet-op" aria-hidden="true">+</span>',
            cell("Credits", money(t.credits), `${count(k.creditCount)} entr${k.creditCount === 1 ? "y" : "ies"}`),
            '<span class="tlx-wallet-op" aria-hidden="true">&minus;</span>',
            cell("Debits", money(t.debits), `${count(k.debitCount)} entr${k.debitCount === 1 ? "y" : "ies"}`),
            '<span class="tlx-wallet-op" aria-hidden="true">=</span>',
            cell(`${label}Closing balance`, money(t.closing), `On ${esc(fmtDate(d.period.to))}`, "tlx-wallet-cell--closing"),
            diff,
        ].join("");
    }

    function kpiCards(d) {
        const k = d.kpi;
        const modeFoot = Object.keys(k.modes).sort(modeOrder).slice(0, 3).map((m) => `${esc(m)} <b>${esc(moneyShort(k.modes[m]))}</b>`).join(" · ") || "No receipts";
        const common = {
            bookings: { label: "Bookings", icon: "fa-flask-vial", tone: "accent", value: count(k.bookings), foot: k.cancelled ? `<b>${count(k.cancelled)}</b> cancelled` : "No cancellations" },
            collected: { label: "Collected from patients", icon: "fa-money-bill-wave", tone: "pos", value: moneyShort(k.collected), foot: modeFoot },
            due: {
                label: "Outstanding due", icon: "fa-clock-rotate-left", tone: k.due > 0 ? "neg" : "pos", value: moneyShort(k.due),
                foot: k.dueCount ? `<b>${count(k.dueCount)}</b> booking${k.dueCount === 1 ? "" : "s"} unpaid` : "Nothing pending",
            },
        };
        if (d.one) {
            return [
                common.bookings,
                { label: "Gross amount", icon: "fa-arrow-trend-up", tone: "accent", value: moneyShort(k.gross), foot: `Avg <b>${esc(moneyShort(k.avg))}</b> per booking` },
                { label: "Discount given", icon: "fa-percent", tone: "warn", value: moneyShort(k.discount), foot: k.gross ? `<b>${((k.discount / k.gross) * 100).toFixed(1)}%</b> of gross` : "No discount" },
                { label: "Net billed", icon: "fa-scale-balanced", tone: "accent", value: moneyShort(k.net), foot: "After discount" },
                common.collected,
                common.due,
                { label: "Cancelled", icon: "fa-ban", tone: k.cancelled ? "warn" : "", value: moneyShort(k.cancelledValue), foot: `<b>${count(k.cancelled)}</b> booking${k.cancelled === 1 ? "" : "s"}` },
                {
                    label: "Collection rate", icon: "fa-coins", tone: "pos", value: k.collectionRate === null ? "—" : `${k.collectionRate}%`,
                    foot: k.trackedNet ? `<b>${esc(moneyShort(k.trackedPaid))}</b> of ${esc(moneyShort(k.trackedNet))} billed` : "No payments recorded",
                },
            ];
        }
        return [
            common.bookings,
            { label: "Business value", icon: "fa-arrow-trend-up", tone: "accent", value: moneyShort(k.net), foot: `Gross <b>${esc(moneyShort(k.gross))}</b> · Discount <b>${esc(moneyShort(k.discount))}</b>` },
            common.collected,
            common.due,
            {
                label: "Commission earned", icon: "fa-hand-holding-dollar", tone: "violet", value: moneyShort(k.commission - k.commissionReversed),
                foot: k.commissionReversed ? `<b>${esc(moneyShort(k.commissionReversed))}</b> reversed` : `From <b>${count(k.commissionBookings)}</b> booking${k.commissionBookings === 1 ? "" : "s"}`,
            },
            { label: "Cancellation refunds", icon: "fa-ban", tone: "warn", value: moneyShort(k.refunds), foot: `<b>${count(k.refundCount)}</b> refund${k.refundCount === 1 ? "" : "s"} to wallet` },
            { label: "Wallet top-ups", icon: "fa-wallet", tone: "pos", value: moneyShort(k.walletIn), foot: k.walletOut ? `<b>${esc(moneyShort(k.walletOut))}</b> transferred out` : `<b>${count(k.walletInCount)}</b> credit${k.walletInCount === 1 ? "" : "s"}` },
            { label: "Inventory orders", icon: "fa-boxes-stacked", tone: "", value: moneyShort(k.inventory), foot: `<b>${count(k.inventoryCount)}</b> order${k.inventoryCount === 1 ? "" : "s"}` },
        ];
    }

    function renderKpis() {
        const box = tlx("kpis");
        const d = state.data;
        if (!d || state.loading) {
            box.hidden = Boolean(state.error && !d);
            box.innerHTML = Array.from({ length: 8 }, () => `<div class="tlx-card tlx-kpi"><span class="tlx-skel" style="width:55%"></span><span class="tlx-skel tlx-skel--lg"></span><span class="tlx-skel" style="width:70%;margin-top:6px"></span></div>`).join("");
            return;
        }
        box.hidden = false;
        box.innerHTML = kpiCards(d).map((c) => `
            <div class="tlx-card tlx-kpi" data-tone="${c.tone}">
                <div class="tlx-kpi-head"><span class="tlx-kpi-label">${esc(c.label)}</span><span class="tlx-kpi-icon"><i class="fa-solid ${c.icon}"></i></span></div>
                <span class="tlx-kpi-value" title="${esc(c.value)}">${esc(c.value)}</span>
                <span class="tlx-kpi-foot">${c.foot}</span>
            </div>`).join("");
    }

    function renderWorkspace() {
        const d = state.data;
        const tabsBox = tlx("tabs");
        const wrap = tlx("table-wrap");
        const table = tlx("table");
        if (!d || state.loading) {
            tabsBox.innerHTML = '<span class="tlx-tab"><span class="tlx-skel" style="width:90px"></span></span><span class="tlx-tab"><span class="tlx-skel" style="width:120px"></span></span>';
            tlx("filters").hidden = true;
            tlx("summary-bar").hidden = true;
            tlx("pager").hidden = true;
            const msg = state.error && !d
                ? `<i class="fa-solid fa-triangle-exclamation"></i><b>Nothing to show</b>Fix the problem above and try again.`
                : `<i class="fa-solid fa-book-open"></i><b>Loading statement…</b>Fetching transactions, bookings and payments.`;
            table.innerHTML = `<tbody><tr><td class="tlx-state">${msg}</td></tr></tbody>`;
            return;
        }

        const tabs = tabsFor(d);
        tabsBox.innerHTML = tabs.map((t) => `
            <button type="button" class="tlx-tab ${t.key === state.tab ? "is-active" : ""}" role="tab" aria-selected="${t.key === state.tab}" data-tab="${t.key}">
                <i class="fa-solid ${t.icon}"></i><span>${esc(t.label)}</span><span class="tlx-count">${count(t.count)}</span>
            </button>`).join("");

        renderFilters();
        const spec = tableFor(state.tab);
        const rows = sortedRows(spec);
        const cols = visibleColumns(spec);
        renderSummaryBar(spec, rows);

        const size = state.pageSize;
        const pages = Math.max(1, Math.ceil(rows.length / size));
        const page = Math.min(Math.max(state.page[spec.key] || 1, 1), pages);
        state.page[spec.key] = page;
        const slice = rows.slice((page - 1) * size, page * size);
        const sort = state.sort[spec.key] || spec.defaultSort;

        const head = `<thead><tr>${cols.map((c) => {
            const sorted = sort && sort.key === c.key;
            const icon = sorted ? (sort.dir > 0 ? "fa-arrow-up" : "fa-arrow-down") : "fa-arrow-down";
            return `<th class="is-sortable ${c.align === "right" ? "is-right" : ""} ${sorted ? "is-sorted" : ""}"${c.minWidth ? ` style="min-width:${c.minWidth}px"` : ""} data-sort="${esc(c.key)}" aria-sort="${sorted ? (sort.dir > 0 ? "ascending" : "descending") : "none"}" scope="col">${esc(c.label)}<i class="fa-solid ${icon} tlx-sort"></i></th>`;
        }).join("")}</tr></thead>`;

        let body;
        if (!rows.length) {
            const filtered = activeFilters(state.tab).length > 0;
            body = `<tbody><tr><td class="tlx-state" colspan="${cols.length}"><i class="fa-solid ${filtered ? "fa-magnifying-glass" : "fa-inbox"}"></i><b>${filtered ? "No rows match your filters" : emptyText(state.tab)}</b>${filtered ? '<button type="button" class="tlx-link" data-act="clear-filters">Clear filters</button>' : "Try another period or account."}</td></tr></tbody>`;
        } else {
            const statementEdges = spec.key === "statement" && d.scope === "account" && !d.one
                && !activeFilters("statement").length && (!state.sort.statement || state.sort.statement.key === "seq");
            const asc = !state.sort.statement || state.sort.statement.dir > 0;
            const t = d.raw.totals;
            const edge = (kind) => {
                const isOpen = kind === "opening";
                const amount = isOpen ? t.opening : t.closing;
                return `<tr class="${isOpen ? "is-opening" : "is-closing"}">${cols.map((c) => {
                    if (c.key === "narration") return `<td>${isOpen ? "Opening balance" : "Closing balance"}</td>`;
                    if (c.key === "at") return `<td class="is-nowrap">${esc(fmtDate(isOpen ? d.period.from : d.period.to))}</td>`;
                    if (c.key === "balance") return `<td class="is-right"><span class="tlx-amt">${esc(money(amount))}</span></td>`;
                    return "<td></td>";
                }).join("")}</tr>`;
            };
            const first = statementEdges && page === 1 ? edge(asc ? "opening" : "closing") : "";
            const last = statementEdges && page === pages ? edge(asc ? "closing" : "opening") : "";
            const clickable = Boolean(spec.open);
            body = `<tbody>${first}${slice.map((r) => {
                const id = spec.rowId ? spec.rowId(r) : r.id;
                const muted = (r.cancelled || r.booking?.cancelled) && spec.key !== "statement" ? " is-muted" : "";
                return `<tr class="${clickable ? "is-clickable" : ""}${muted}" ${clickable ? `data-open="${spec.open}" data-id="${esc(id)}" tabindex="0"` : ""}>${cols.map((c) => {
                    const cls = [c.align === "right" ? "is-right" : "", c.nowrap ? "is-nowrap" : "", c.tone === "pos" && c.value(r) ? "tlx-pos" : "", c.tone === "neg" && c.value(r) ? "tlx-neg" : ""].filter(Boolean).join(" ");
                    const html = c.html ? c.html(r) : (c.value(r) === "" || c.value(r) === null || c.value(r) === undefined ? dash : esc(c.value(r)));
                    return `<td${cls ? ` class="${cls}"` : ""}>${html}</td>`;
                }).join("")}</tr>`;
            }).join("")}${last}</tbody>`;
        }

        const totals = rows.length && cols.some((c) => c.total);
        const foot = totals ? `<tfoot><tr>${footerCells(cols, rows, spec).join("")}</tr></tfoot>` : "";
        table.innerHTML = head + body + foot;
        wrap.scrollTop = 0;
        renderPager(rows.length, page, pages);
        renderColumnsPop(spec);
    }

    const totalRowsOf = (spec, rows) => (spec.totalFilter ? rows.filter(spec.totalFilter) : rows);
    const columnTotal = (c, rows) => round2(rows.reduce((s, r) => s + (Number(c.value(r)) || 0), 0));

    function footerCells(cols, allRows, spec) {
        const rows = totalRowsOf(spec, allRows);
        const noun = spec.totalNoun || (rows.length === 1 ? "row" : "rows");
        let labelled = false;
        return cols.map((c) => {
            if (c.total) {
                const total = columnTotal(c, rows);
                return `<td class="is-right"><span class="tlx-amt">${c.type === "money" ? esc(money(total)) : count(total)}</span></td>`;
            }
            if (!labelled && c.align !== "right") {
                labelled = true;
                return `<td class="is-nowrap">Total · ${count(rows.length)} ${noun}</td>`;
            }
            return "<td></td>";
        });
    }

    function emptyText(tab) {
        return {
            statement: "No transactions in this period",
            bookings: "No bookings in this period",
            collections: "No patient payments received in this period",
            commission: "No commission in this period",
            tests: "No tests booked in this period",
            accounts: "No accounts",
        }[tab] || "Nothing to show";
    }

    function renderFilters() {
        const d = state.data;
        const tab = state.tab;
        tlx("filters").hidden = false;
        const setOptions = (name, show, options, allLabel) => {
            const el = filterEl(name);
            el.hidden = !show;
            if (!show) return;
            el.innerHTML = `<option value="">${esc(allLabel)}</option>${options.map((o) => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join("")}`;
            el.value = options.some((o) => o.value === state.filters[name]) ? state.filters[name] : "";
            state.filters[name] = el.value;
        };
        setOptions("account", filterApplies("account", tab), d.raw.accounts.map((a) => ({ value: a.id, label: a.name })), "All accounts");
        const cats = {};
        d.entries.forEach((e) => { cats[e.category] = (cats[e.category] || 0) + 1; });
        setOptions("type", tab === "statement", Object.keys(cats).map((c) => ({ value: c, label: `${d.raw.categories?.[c] || c} (${cats[c]})` })), "All types");
        setOptions("doctor", filterApplies("doctor", tab) && d.doctors.length > 0, d.doctors.map((x) => ({ value: x, label: x })), "All doctors");
        setOptions("lab", filterApplies("lab", tab) && !d.one && d.labs.length > 0, d.labs.map((x) => ({ value: x, label: x })), "All labs");
        setOptions("status", tab === "bookings", ["paid", "partial", "unpaid", "untracked", "cancelled"].map((s) => ({ value: s, label: PAY_STATUS[s].label })), "All payment states");
        setOptions("mode", filterApplies("mode", tab) && d.modes.length > 0, d.modes.map((m) => ({ value: m, label: m })), "All modes");

        const views = VIEWS[tab];
        const seg = tlx("view-switch");
        seg.hidden = !views;
        seg.innerHTML = views ? views.map((v) => `<button type="button" class="${state.views[tab] === v.key ? "is-active" : ""}" data-view="${v.key}" aria-pressed="${state.views[tab] === v.key}">${esc(v.label)}</button>`).join("") : "";
    }

    function renderSummaryBar(spec, rows) {
        const bar = tlx("summary-bar");
        const d = state.data;
        const tab = state.tab;
        const parts = [];
        const of = (n, all, noun) => (activeFilters(tab).length ? `Showing <b>${count(n)}</b> of ${count(all)} ${noun}` : `<b>${count(n)}</b> ${noun}`);
        if (spec.key === "statement") {
            parts.push(of(rows.length, d.entries.length, "transactions"));
            parts.push(`<span class="tlx-pill">Debit <b class="tlx-neg">${esc(money(sumBy(rows, (r) => r.debit)))}</b></span>`);
            parts.push(`<span class="tlx-pill">Credit <b class="tlx-pos">${esc(money(sumBy(rows, (r) => r.credit)))}</b></span>`);
            if (d.kpi.nonWallet && !d.one) parts.push(`<span class="tlx-pill" title="Lab-side entries never change a wallet, so they have no balance">${count(d.kpi.nonWallet)} not via wallet</span>`);
        } else if (spec.key === "bookings") {
            parts.push(of(rows.length, d.own.length, "bookings"));
            const live = rows.filter((b) => !b.cancelled);
            parts.push(`<span class="tlx-pill">Net <b>${esc(money(sumBy(live, (b) => b.net)))}</b></span>`);
            parts.push(`<span class="tlx-pill">Paid <b class="tlx-pos">${esc(money(sumBy(live, (b) => b.paid)))}</b></span>`);
            parts.push(`<span class="tlx-pill">Due <b class="tlx-neg">${esc(money(sumBy(live, (b) => b.due)))}</b></span>`);
            if (rows.length !== live.length) parts.push(`<span class="tlx-pill">Cancelled bookings are not counted</span>`);
        } else if (spec.key.startsWith("collections")) {
            const list = d.collections.filter((r) => matches(r, "collections"));
            parts.push(of(list.length, d.collections.length, "receipts"));
            const modes = {};
            list.forEach((c) => { modes[c.mode] = round2((modes[c.mode] || 0) + c.amount); });
            Object.keys(modes).sort(modeOrder).forEach((m) => parts.push(`<span class="tlx-pill">${esc(m)} <b>${esc(money(modes[m]))}</b></span>`));
            parts.push(`<span class="tlx-pill">Total <b class="tlx-pos">${esc(money(sumBy(list, (c) => c.amount)))}</b></span>`);
        } else if (spec.key.startsWith("commission")) {
            const list = d.commission.filter((r) => matches(r, "commission"));
            const earned = sumBy(list.filter((c) => !c.reversed), (c) => c.amount);
            const reversed = -sumBy(list.filter((c) => c.reversed), (c) => c.amount);
            parts.push(of(list.length, d.commission.length, "entries"));
            parts.push(`<span class="tlx-pill">Earned <b class="tlx-pos">${esc(money(earned))}</b></span>`);
            parts.push(`<span class="tlx-pill">Reversed <b class="tlx-neg">${esc(money(reversed))}</b></span>`);
            parts.push(`<span class="tlx-pill">Net <b>${esc(money(earned - reversed))}</b></span>`);
        } else if (spec.key === "tests") {
            parts.push(`<b>${count(rows.length)}</b> tests, panels and packages`);
            parts.push(`<span class="tlx-pill">Booked <b>${count(sumBy(rows, (r) => r.count))}</b> times</span>`);
            parts.push(`<span class="tlx-pill">Amount <b>${esc(money(sumBy(rows, (r) => r.amount)))}</b></span>`);
            parts.push('<span class="tlx-pill">Cancelled bookings are not counted</span>');
        } else if (spec.key === "accounts") {
            parts.push(`<b>${count(rows.length)}</b> accounts · click one to open its statement`);
        }
        if (activeFilters(tab).length) parts.push('<button type="button" class="tlx-link" data-act="clear-filters">Clear filters</button>');
        bar.hidden = !parts.length;
        bar.innerHTML = parts.join("");
    }

    function renderPager(total, page, pages) {
        const box = tlx("pager");
        box.hidden = total === 0;
        if (!total) return;
        const size = state.pageSize;
        const from = (page - 1) * size + 1;
        const to = Math.min(page * size, total);
        box.innerHTML = `
            <div class="tlx-pager-side">
                <span>Rows per page</span>
                <select class="tlx-select" data-act="page-size" aria-label="Rows per page">${PAGE_SIZES.map((n) => `<option value="${n}" ${n === size ? "selected" : ""}>${n}</option>`).join("")}</select>
            </div>
            <div class="tlx-pager-side">
                <span class="num">${count(from)}–${count(to)} of ${count(total)}</span>
                <button type="button" class="tlx-btn tlx-btn--sm tlx-btn--icon" data-page="prev" ${page <= 1 ? "disabled" : ""} aria-label="Previous page"><i class="fa-solid fa-chevron-left"></i></button>
                <button type="button" class="tlx-btn tlx-btn--sm tlx-btn--icon" data-page="next" ${page >= pages ? "disabled" : ""} aria-label="Next page"><i class="fa-solid fa-chevron-right"></i></button>
            </div>`;
    }

    function renderColumnsPop(spec) {
        const optional = spec.columns.filter((c) => !c.fixed && (!c.when || c.when(state.data)));
        const btn = root.querySelector('[data-act="cols-toggle"]');
        btn.hidden = !optional.length;
        const pop = tlx("cols-pop");
        if (!optional.length) { pop.hidden = true; return; }
        const shown = new Set(visibleColumns(spec).map((c) => c.key));
        pop.innerHTML = `<div class="tlx-pop-head">Show columns</div>${optional.map((c) => `
            <label class="tlx-check"><input type="checkbox" data-col="${esc(c.key)}" ${shown.has(c.key) ? "checked" : ""}><span>${esc(c.label)}</span></label>`).join("")}
            <div class="tlx-pop-sep"></div>
            <button type="button" class="tlx-link" style="padding:4px 10px" data-act="cols-reset">Reset to default</button>`;
        pop.dataset.table = spec.key;
    }

    function toggleColumn(tableKey, key, show) {
        const spec = tableFor(state.tab);
        const col = spec.columns.find((c) => c.key === key);
        if (!col) return;
        const hidden = new Set(state.hidden[tableKey] || []);
        const shownSet = new Set(state.hidden[`${tableKey}:shown`] || []);
        if (show) {
            hidden.delete(key);
            if (col.hidden) shownSet.add(key);
        } else {
            shownSet.delete(key);
            if (!col.hidden) hidden.add(key);
        }
        state.hidden[tableKey] = [...hidden];
        state.hidden[`${tableKey}:shown`] = [...shownSet];
        savePrefs();
        renderWorkspace();
        openPop("cols");
    }

    /* ------------------------------------------------------------ drawer */
    let layer = null;
    function ensureLayer() {
        if (layer && layer.isConnected) return layer;
        layer = document.createElement("div");
        layer.className = "tlx tlx-layer";
        layer.style.cssText = "display:block;padding:0;gap:0";
        document.body.appendChild(layer);
        return layer;
    }

    function closeDrawer() {
        if (!state.drawer) return;
        state.drawer = null;
        layer?.querySelector(".tlx-backdrop")?.remove();
        layer?.querySelector(".tlx-drawer")?.remove();
    }

    function openDrawer(kind, id) {
        const d = state.data;
        if (!d) return;
        let html = "";
        if (kind === "entry") {
            const e = d.entries.find((x) => String(x.id) === String(id));
            if (!e) return;
            html = entryDrawer(e);
        } else if (kind === "booking") {
            const fromCollection = d.collections.find((c) => c.id === id);
            const b = fromCollection ? fromCollection.booking : d.bookings.get(id);
            if (!b) return toast("This booking is no longer stored. Its payment is still counted.", "warn");
            html = bookingDrawer(b);
        } else if (kind === "account") {
            const select = tlx("account");
            if ([...select.options].some((o) => o.value === id)) {
                select.value = id;
                loadStatement();
            }
            return;
        }
        closeDrawer();
        const host = ensureLayer();
        state.drawer = { kind, id };
        host.insertAdjacentHTML("beforeend", `<div class="tlx-backdrop" data-act="close-drawer"></div><aside class="tlx-drawer" role="dialog" aria-modal="true" aria-label="Details">${html}</aside>`);
        host.querySelector(".tlx-drawer [data-act='close-drawer']")?.focus();
    }

    const dl = (pairs) => `<dl class="tlx-dl">${pairs.filter(([, v]) => v !== "" && v !== null && v !== undefined).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join("")}</dl>`;
    const section = (title, body) => (body ? `<section><h3 class="tlx-sec-title">${esc(title)}</h3>${body}</section>` : "");
    const drawerHead = (badgeHtml, amountHtml, sub) => `
        <header class="tlx-drawer-head">
            <div>${badgeHtml}<h2>${amountHtml}</h2><p>${sub}</p></div>
            <button type="button" class="tlx-btn tlx-btn--icon tlx-btn--ghost" data-act="close-drawer" aria-label="Close"><i class="fa-solid fa-xmark"></i></button>
        </header>`;

    function entryDrawer(e) {
        const d = state.data;
        const sign = e.type === "credit" ? "+" : "−";
        const head = drawerHead(
            badge(e.categoryLabel, CAT_TONE[e.category]),
            `<span class="${e.type === "credit" ? "tlx-pos" : "tlx-neg"}">${sign} ${esc(money(e.amount))}</span>`,
            `${esc(fmtDateTime(e.at))}${e.txn ? ` · Ref ${esc(e.txn)}` : ""}`
        );
        const walletText = e.balance !== null
            ? `${esc(money(e.balance))} <span class="tlx-note">balance after this entry</span>`
            : e.category === "inventory" ? "" : '<span class="tlx-note">Lab-side entry, no wallet was charged</span>';
        const info = dl([
            ["Account", d.scope === "all" ? esc(e.accountName) : ""],
            ["Entry", e.type === "credit" ? "Credit (money in)" : "Debit (money out)"],
            ["Particulars", esc(e.narration)],
            [e.type === "credit" ? "From" : "To", e.counterparty?.name ? esc(e.counterparty.name) + (e.counterparty.role ? ` <span class="tlx-note">${esc(roleLabel(e.counterparty.role))}</span>` : "") : ""],
            ["Wallet", walletText],
            ["Remarks", esc(e.remarks)],
            ["Patient", e.booking ? "" : esc(e.patient)],
            ["Barcode", e.booking ? "" : esc(e.barcodes.join(", "))],
            ["Discount", e.discount.amount ? `${esc(money(e.discount.amount))}${e.discount.pct ? ` (${e.discount.pct}%)` : ""}` : ""],
        ]);
        const hasCommission = e.tests.some((t) => t.commission !== null);
        const tests = e.tests.length ? `
            <table class="tlx-mini"><thead><tr><th>Test</th><th class="is-right">Rate</th>${hasCommission ? '<th class="is-right">Commission</th>' : ""}</tr></thead>
            <tbody>${e.tests.map((t) => `<tr><td>${esc(t.name)}</td><td class="is-right num">${t.price === null ? "—" : esc(money(t.price))}</td>${hasCommission ? `<td class="is-right num">${t.commission === null ? "—" : esc(money(t.commission))}</td>` : ""}</tr>`).join("")}</tbody></table>` : "";
        const order = e.order ? `
            <table class="tlx-mini"><thead><tr><th>Item</th><th class="is-right">Qty</th><th class="is-right">Price</th><th class="is-right">Amount</th></tr></thead>
            <tbody>${e.order.items.map((i) => `<tr><td>${esc(i.title)}</td><td class="is-right num">${count(i.qty)}</td><td class="is-right num">${esc(money(i.price))}</td><td class="is-right num">${esc(money(i.qty * i.price))}</td></tr>`).join("")}</tbody>
            <tfoot><tr><td colspan="3">Order total · ${esc(e.order.status || "pending")}</td><td class="is-right num">${esc(money(e.amount))}</td></tr></tfoot></table>` : "";
        const missing = e.caseId && !e.booking
            ? '<div class="tlx-notice tlx-notice--info"><i class="fa-solid fa-circle-info"></i><span>The booking record is no longer stored (removed by data retention). The ledger keeps the patient and test names shown here.</span></div>'
            : "";
        return `${head}<div class="tlx-drawer-body">
            ${section("Transaction", info)}
            ${section(hasCommission ? "Commission split" : "Tests in this entry", tests)}
            ${section("Order items", order)}
            ${missing}
            ${e.booking ? bookingSections(e.booking) : ""}
            ${e.booking ? relatedEntries(e.booking.ref, e.id) : ""}
        </div>`;
    }

    function bookingDrawer(b) {
        const st = PAY_STATUS[payKey(b)];
        const head = drawerHead(badge(st.label, st.tone), esc(money(b.net)), `Booking ${esc(b.bookingId)} · ${esc(fmtDateTime(b.at))}`);
        return `${head}<div class="tlx-drawer-body">${bookingSections(b)}${relatedEntries(b.ref, null)}</div>`;
    }

    function bookingSections(b) {
        const report = reportStatus(b);
        const info = dl([
            ["Booking ID", `<b>${esc(b.bookingId)}</b>`],
            ["Patient", esc(b.patient.name)],
            ["Age / gender", esc([b.patient.age ? `${b.patient.age} Y` : "", b.patient.gender].filter(Boolean).join(" · "))],
            ["Phone", esc(b.patient.phone)],
            ["Doctor", esc(b.doctor)],
            ["Lab", esc(b.lab)],
            ["Sub franchisee", esc(b.subFranchisee)],
            ["Booked by", state.data.scope === "all" || !b.own ? esc(b.accountName || state.data.accounts.get(b.account)?.name || "") : ""],
            ["Barcodes", esc(b.barcodes.join(", "))],
            ["Status", badge(report.label, report.tone)],
            ["Cancelled", b.cancelled ? esc([fmtDateTime(b.cancelledAt), b.cancelReason].filter(Boolean).join(" · ")) : ""],
        ]);
        const items = b.items.length ? `
            <table class="tlx-mini"><thead><tr><th>Item</th><th>Type</th><th class="is-right">Price</th></tr></thead>
            <tbody>${b.items.map((i) => `<tr><td>${esc(i.name)}</td><td>${esc(i.type.charAt(0).toUpperCase() + i.type.slice(1))}</td><td class="is-right num">${i.price === null ? "—" : esc(money(i.price))}</td></tr>`).join("")}</tbody>
            <tfoot>
                <tr><td colspan="2">Amount</td><td class="is-right num">${esc(money(b.gross))}</td></tr>
                ${b.discount ? `<tr><td colspan="2">Discount${b.discountPct ? ` (${b.discountPct}%)` : ""}</td><td class="is-right num tlx-neg">− ${esc(money(b.discount))}</td></tr>` : ""}
                <tr><td colspan="2">Net payable</td><td class="is-right num">${esc(money(b.net))}</td></tr>
            </tfoot></table>` : "";
        let payments;
        if (!b.paymentTracked) {
            payments = '<div class="tlx-notice tlx-notice--info"><i class="fa-solid fa-circle-info"></i><span>No patient payment was recorded for this booking (it was made before payment tracking, or from a page that does not record it).</span></div>';
        } else {
            payments = `
                <div class="tlx-totals">
                    <div><span>Net</span><b>${esc(money(b.net))}</b></div>
                    <div><span>Paid</span><b class="tlx-pos">${esc(money(b.paid))}</b></div>
                    <div><span>Due</span><b class="${b.due > 0 ? "tlx-neg" : ""}">${esc(money(b.due))}</b></div>
                </div>
                ${b.payments.length ? `<table class="tlx-mini" style="margin-top:12px"><thead><tr><th>Received</th><th>Mode</th><th>By</th><th class="is-right">Amount</th></tr></thead>
                <tbody>${b.payments.map((p) => `<tr><td>${esc(fmtDateTime(p.at))}${p.note ? `<span class="tlx-sub-line">${esc(p.note)}</span>` : ""}</td><td>${esc(p.mode)}</td><td>${esc(p.by || "—")}</td><td class="is-right num">${esc(money(p.amount))}</td></tr>`).join("")}</tbody></table>`
                    : '<p class="tlx-sub" style="margin-top:12px">No payment received yet.</p>'}`;
        }
        return `${section("Patient & booking", info)}${section("Tests & pricing", items)}${section("Patient payments", payments)}`;
    }

    function relatedEntries(ref, exceptId) {
        const rows = state.data.entries.filter((e) => e.caseId === ref && String(e.id) !== String(exceptId));
        if (!rows.length) return "";
        return section("Ledger entries for this booking", `
            <table class="tlx-mini"><tbody>${rows.map((e) => `
                <tr class="is-clickable" data-open="entry" data-id="${esc(e.id)}" style="cursor:pointer">
                    <td>${esc(fmtDateTime(e.at))}${state.data.scope === "all" ? `<span class="tlx-sub-line">${esc(e.accountName)}</span>` : ""}</td>
                    <td>${badge(e.categoryLabel, CAT_TONE[e.category])}</td>
                    <td class="is-right num ${e.type === "credit" ? "tlx-pos" : "tlx-neg"}">${e.type === "credit" ? "+" : "−"} ${esc(money(e.amount))}</td>
                </tr>`).join("")}</tbody></table>`);
    }

    /* ------------------------------------------------------------ popovers & toast */
    function openPop(which) {
        const pop = tlx(which === "export" ? "export-pop" : "cols-pop");
        const btn = root.querySelector(which === "export" ? '[data-act="export-toggle"]' : '[data-act="cols-toggle"]');
        closePops(pop);
        pop.hidden = false;
        btn?.setAttribute("aria-expanded", "true");
    }
    function closePops(except = null) {
        root.querySelectorAll(".tlx-pop").forEach((p) => {
            if (p === except) return;
            p.hidden = true;
        });
        root.querySelectorAll('[aria-expanded="true"]').forEach((b) => {
            if (except && b.parentElement.contains(except)) return;
            b.setAttribute("aria-expanded", "false");
        });
    }

    let toastTimer = null;
    function toast(message, tone = "") {
        const host = ensureLayer();
        host.querySelector(".tlx-toast")?.remove();
        const icon = tone === "warn" ? "fa-triangle-exclamation" : tone === "ok" ? "fa-check" : "fa-circle-info";
        host.insertAdjacentHTML("beforeend", `<div class="tlx-toast" role="status"><i class="fa-solid ${icon}"></i><span>${esc(message)}</span></div>`);
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => host.querySelector(".tlx-toast")?.remove(), 3600);
    }

    /* ------------------------------------------------------------ export */
    function accountTitle() {
        const d = state.data;
        if (d.scope === "all") return `All accounts (${d.raw.accounts.length})`;
        const a = d.raw.accounts[0];
        return `${a.name} (${roleLabel(a.role)})`;
    }

    function fileName(ext, withTab = false) {
        const d = state.data;
        const who = d.scope === "all" ? "all-accounts" : slug(d.raw.accounts[0].username || d.raw.accounts[0].name);
        return `ledger_${who}${withTab ? `_${state.tab}` : ""}_${isoDay(d.period.from)}_to_${isoDay(d.period.to)}.${ext}`;
    }

    /** Columns + rows of the table on screen (all pages, current filters and sort). */
    function exportTable() {
        const spec = tableFor(state.tab);
        return { spec, columns: visibleColumns(spec), rows: sortedRows(spec) };
    }

    function exportValue(col, row) {
        const v = col.value(row);
        return v === undefined ? "" : v;
    }

    function download(blob, name) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
    }

    function exportCsv() {
        const { spec, columns, rows } = exportTable();
        const cell = (v) => {
            let s = v instanceof Date ? stamp(v) : typeof v === "number" ? String(round2(v)) : String(v ?? "");
            if (/^[=+\-@]/.test(s) && typeof v !== "number") s = `'${s}`; // keep spreadsheet formulas out
            return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };
        const lines = [columns.map((c) => cell(c.label)).join(",")];
        rows.forEach((r) => lines.push(columns.map((c) => cell(exportValue(c, r))).join(",")));
        if (columns.some((c) => c.total)) {
            const totalRows = totalRowsOf(spec, rows);
            lines.push(columns.map((c, i) => (c.total ? cell(columnTotal(c, totalRows)) : i === 0 ? `Total (${totalRows.length} ${spec.totalNoun || "rows"})` : "")).join(","));
        }
        download(new Blob([`﻿${lines.join("\r\n")}`], { type: "text/csv;charset=utf-8" }), fileName("csv", true));
        toast(`CSV downloaded · ${count(rows.length)} rows`, "ok");
    }

    function exportXlsx() {
        const XLSX = window.XLSX;
        if (!XLSX?.utils) return toast("Excel export is not available. Reload the page and try again.", "warn");
        const d = state.data;
        const k = d.kpi;
        const wb = XLSX.utils.book_new();
        const filterNote = allFiltersText();

        // Summary
        const a = d.raw.accounts[0];
        const t = d.raw.totals;
        const summary = [
            [d.raw.tenantName || "Track Ledger"],
            [d.one ? "Bookings & collections report" : "Account statement"],
            [],
            ["Account", d.scope === "all" ? `All accounts (${d.raw.accounts.length})` : a.name],
            ["Role", d.scope === "all" ? "Combined" : roleLabel(a.role)],
            ["Username", d.scope === "all" ? "" : a.username],
            ["Period", `${fmtDate(d.period.from)} to ${fmtDate(d.period.to)}`],
            ["Generated", d.generatedAt],
            ["Filters", filterNote ? `${filterNote} (sheets with these fields are filtered; the totals below cover the full period)` : "None (full period)"],
            [],
        ];
        if (!d.one) {
            summary.push(["WALLET"], ["Opening balance", t.opening], ["Credits", t.credits], ["Debits", t.debits], ["Closing balance", t.closing]);
            if (Math.abs(t.difference) >= 0.01) summary.push(["Not explained by ledger entries", t.difference]);
            summary.push([]);
        }
        summary.push(
            ["BUSINESS"], ["Bookings", k.bookings], ["Cancelled bookings", k.cancelled], ["Gross amount", k.gross], ["Discount", k.discount],
            ["Net billed", k.net], ["Average per booking", k.avg], [],
            ["PATIENT PAYMENTS"], ["Collected in period", k.collected], ["Receipts", k.receipts],
            ...Object.keys(k.modes).sort(modeOrder).map((m) => [`  ${m}`, k.modes[m]]),
            ["Outstanding due (bookings of the period)", k.due], ["Bookings with due", k.dueCount], ["Bookings without payment record", k.untracked],
            ["Collection rate (%)", k.collectionRate ?? ""],
        );
        if (!d.one) {
            summary.push([], ["COMMISSION & WALLET"], ["Commission earned", k.commission], ["Commission reversed", k.commissionReversed],
                ["Cancellation refunds", k.refunds], ["Wallet top-ups", k.walletIn], ["Wallet transfers out", k.walletOut], ["Inventory orders", k.inventory]);
        }
        const moneyRows = new Set(["Opening balance", "Credits", "Debits", "Closing balance", "Not explained by ledger entries", "Gross amount", "Discount", "Net billed",
            "Average per booking", "Collected in period", "Outstanding due (bookings of the period)", "Commission earned", "Commission reversed", "Cancellation refunds",
            "Wallet top-ups", "Wallet transfers out", "Inventory orders", ...Object.keys(k.modes).map((m) => `  ${m}`)]);
        const wsSummary = XLSX.utils.aoa_to_sheet(summary, { dateNF: "dd-mmm-yyyy hh:mm" });
        summary.forEach((row, r) => {
            const cell = wsSummary[XLSX.utils.encode_cell({ r, c: 1 })];
            if (cell && cell.t === "n" && moneyRows.has(row[0])) cell.z = "#,##0.00";
        });
        wsSummary["!cols"] = [{ wch: 42 }, { wch: 28 }];
        XLSX.utils.book_append_sheet(wb, wsSummary, "Summary");

        const sheet = (name, columns, rows, { totals = true, before = [], after = [], totalFilter = null } = {}) => {
            const head = columns.map((c) => c.label);
            const body = rows.map((r) => columns.map((c) => {
                const v = c.get(r);
                return v === "" || v === undefined ? null : v;
            }));
            const aoa = [head, ...before, ...body, ...after];
            if (totals && columns.some((c) => c.total) && rows.length) {
                const counted = totalFilter ? rows.filter(totalFilter) : rows;
                aoa.push(columns.map((c, i) => (c.total ? round2(counted.reduce((s, r) => s + (Number(c.get(r)) || 0), 0)) : i === 0 ? (totalFilter ? "Total (not cancelled)" : "Total") : null)));
            }
            const ws = XLSX.utils.aoa_to_sheet(aoa, { dateNF: "dd-mmm-yyyy hh:mm" });
            columns.forEach((c, ci) => {
                for (let r = 1; r < aoa.length; r += 1) {
                    const cell = ws[XLSX.utils.encode_cell({ r, c: ci })];
                    if (!cell || cell.t !== "n") continue;
                    if (c.type === "money") cell.z = "#,##0.00";
                    else if (c.type === "date") cell.z = "dd-mmm-yyyy";
                }
            });
            ws["!cols"] = columns.map((c) => ({ wch: c.width || 14 }));
            ws["!autofilter"] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: Math.max(aoa.length - 1, 1), c: columns.length - 1 } }) };
            XLSX.utils.book_append_sheet(wb, ws, name);
        };
        const all = d.scope === "all";
        const acc = all ? [{ label: "Account", width: 22, get: (r) => r.accountName }] : [];

        // Statement
        const entries = d.entries.filter((r) => matches(r, "statement"));
        const edges = !all && !d.one && !activeFilters("statement").length;
        const statementCols = [
            { label: "Date & time", width: 18, get: (r) => r.at },
            ...acc,
            { label: "Type", width: 20, get: (r) => r.categoryLabel },
            { label: "Particulars", width: 40, get: (r) => r.narration },
            { label: "Patient", width: 20, get: (r) => r.patient },
            { label: "Booking ID", width: 14, get: (r) => r.bookingNo },
            { label: "Barcodes", width: 16, get: (r) => r.barcodes.join(", ") },
            { label: "Tests", width: 36, get: (r) => r.testNames.join(", ") },
            { label: "Doctor", width: 20, get: (r) => r.doctor },
            ...(d.one ? [] : [{ label: "Lab", width: 18, get: (r) => r.lab }]),
            { label: "From / To", width: 22, get: (r) => r.counterparty?.name || "" },
            { label: "Remarks", width: 22, get: (r) => r.remarks },
            { label: "Reference", width: 20, get: (r) => r.txn },
            { label: "Patient payment", width: 16, get: (r) => (r.booking && /^booking/.test(r.category) ? paymentText(r.booking) : "") },
            { label: "Discount", width: 12, type: "money", total: true, get: (r) => r.discount.amount || null },
            { label: "Debit", width: 14, type: "money", total: true, get: (r) => r.debit || null },
            { label: "Credit", width: 14, type: "money", total: true, get: (r) => r.credit || null },
            ...(d.one ? [] : [
                { label: "Balance", width: 14, type: "money", get: (r) => r.balance },
                { label: "Wallet entry", width: 12, get: (r) => (r.wallet || r.category === "inventory" ? "Yes" : "No") },
            ]),
        ];
        const edgeRow = (date, label, amount) => statementCols.map((c) => (
            c.label === "Date & time" ? date : c.label === "Particulars" ? label : c.label === "Balance" ? amount : null
        ));
        sheet("Statement", statementCols, entries, edges ? {
            before: [edgeRow(d.period.from, "Opening balance", t.opening)],
            after: [edgeRow(d.period.to, "Closing balance", t.closing)],
        } : {});

        // Bookings
        const bookings = d.own.filter((r) => matches(r, "bookings"));
        sheet("Bookings", [
            { label: "Date & time", width: 18, get: (r) => r.at },
            { label: "Booking ID", width: 14, get: (r) => r.bookingId },
            ...acc,
            { label: "Patient", width: 22, get: (r) => r.patient.name },
            { label: "Age", width: 6, get: (r) => r.patient.age },
            { label: "Gender", width: 8, get: (r) => r.patient.gender },
            { label: "Phone", width: 14, get: (r) => r.patient.phone },
            { label: "Doctor", width: 20, get: (r) => r.doctor },
            ...(d.one ? [] : [{ label: "Lab", width: 18, get: (r) => r.lab }]),
            { label: "Tests", width: 40, get: (r) => r.testNames.join(", ") },
            { label: "Barcodes", width: 16, get: (r) => r.barcodes.join(", ") },
            { label: "Amount", width: 12, type: "money", total: true, get: (r) => r.gross },
            { label: "Discount", width: 12, type: "money", total: true, get: (r) => r.discount },
            { label: "Discount %", width: 10, get: (r) => r.discountPct || null },
            { label: "Net payable", width: 12, type: "money", total: true, get: (r) => r.net },
            { label: "Paid", width: 12, type: "money", total: true, get: (r) => r.paid },
            { label: "Due", width: 12, type: "money", total: true, get: (r) => (r.cancelled ? null : r.due) },
            { label: "Payment status", width: 14, get: (r) => PAY_STATUS[payKey(r)].label },
            { label: "Payment modes", width: 14, get: (r) => [...new Set(r.payments.map((p) => p.mode))].join(", ") || r.paymentMode },
            { label: "Booking status", width: 16, get: (r) => reportStatus(r).label },
            { label: "Cancel reason", width: 22, get: (r) => r.cancelReason },
        ], bookings, { totalFilter: (r) => !r.cancelled });

        // Test lines
        const lines = [];
        bookings.forEach((b) => b.items.forEach((item) => lines.push({ b, item })));
        sheet("Test lines", [
            { label: "Date & time", width: 18, get: (r) => r.b.at },
            { label: "Booking ID", width: 14, get: (r) => r.b.bookingId },
            ...(all ? [{ label: "Account", width: 22, get: (r) => r.b.accountName }] : []),
            { label: "Patient", width: 22, get: (r) => r.b.patient.name },
            { label: "Doctor", width: 20, get: (r) => r.b.doctor },
            { label: "Item", width: 32, get: (r) => r.item.name },
            { label: "Type", width: 10, get: (r) => r.item.type },
            { label: "Price", width: 12, type: "money", total: true, get: (r) => r.item.price },
            { label: "Booking cancelled", width: 10, get: (r) => (r.b.cancelled ? "Yes" : "No") },
        ], lines, { totalFilter: (r) => !r.b.cancelled });

        // Test summary
        const tests = testSummary(d.own.filter((b) => matches(b, "tests", true)));
        sheet("Test summary", [
            { label: "Test / panel / package", width: 34, get: (r) => r.name },
            { label: "Type", width: 10, get: (r) => r.type },
            { label: "Count", width: 10, total: true, get: (r) => r.count },
            { label: "Avg. rate", width: 12, type: "money", get: (r) => r.avg },
            { label: "Amount", width: 14, type: "money", total: true, get: (r) => r.amount },
            { label: "Share %", width: 10, get: (r) => Math.round(r.share * 1000) / 10 },
        ], tests);

        // Collections
        const receipts = d.collections.filter((r) => matches(r, "collections"));
        sheet("Collections", [
            { label: "Received at", width: 18, get: (r) => r.at },
            { label: "Booking ID", width: 14, get: (r) => r.bookingNo },
            ...acc,
            { label: "Patient", width: 22, get: (r) => r.patient },
            { label: "Mode", width: 10, get: (r) => r.mode },
            { label: "Amount", width: 12, type: "money", total: true, get: (r) => r.amount },
            { label: "Received by", width: 18, get: (r) => r.by },
            { label: "Note", width: 26, get: (r) => r.note },
        ], receipts);

        const days = new Map();
        receipts.forEach((c) => {
            const key = isoDay(c.at);
            const row = days.get(key) || { day: parseDay(key), receipts: 0, modes: {}, total: 0 };
            row.receipts += 1;
            row.modes[c.mode] = round2((row.modes[c.mode] || 0) + c.amount);
            row.total = round2(row.total + c.amount);
            days.set(key, row);
        });
        sheet("Day-wise collection", [
            { label: "Date", width: 14, type: "date", get: (r) => r.day },
            { label: "Receipts", width: 10, total: true, get: (r) => r.receipts },
            ...d.modes.map((m) => ({ label: m, width: 12, type: "money", total: true, get: (r) => r.modes[m] || null })),
            { label: "Total", width: 14, type: "money", total: true, get: (r) => r.total },
        ], [...days.values()].sort((x, y) => x.day - y.day));

        if (!d.one) {
            sheet("Commission", [
                { label: "Date & time", width: 18, get: (r) => r.at },
                ...acc,
                { label: "From", width: 22, get: (r) => r.from },
                { label: "Booking ID", width: 14, get: (r) => r.bookingNo },
                { label: "Patient", width: 22, get: (r) => r.patient },
                { label: "Tests", width: 32, get: (r) => r.testNames.join(", ") },
                { label: "Booking rate", width: 12, type: "money", get: (r) => r.rate },
                { label: "Type", width: 10, get: (r) => (r.reversed ? "Reversed" : "Earned") },
                { label: "Commission", width: 12, type: "money", total: true, get: (r) => r.amount },
            ], d.commission.filter((r) => matches(r, "commission")));
        }

        if (all) {
            sheet("Accounts", [
                { label: "Account", width: 24, get: (r) => r.name },
                { label: "Role", width: 16, get: (r) => roleLabel(r.role) },
                { label: "Username", width: 16, get: (r) => r.username },
                { label: "Opening", width: 14, type: "money", total: true, get: (r) => r.opening },
                { label: "Credits", width: 14, type: "money", total: true, get: (r) => r.credits },
                { label: "Debits", width: 14, type: "money", total: true, get: (r) => r.debits },
                { label: "Closing", width: 14, type: "money", total: true, get: (r) => r.closing },
                { label: "Bookings", width: 10, total: true, get: (r) => r.bookings },
                { label: "Net billed", width: 14, type: "money", total: true, get: (r) => r.net },
                { label: "Collected", width: 14, type: "money", total: true, get: (r) => r.collected },
                { label: "Due", width: 14, type: "money", total: true, get: (r) => r.due },
                { label: "Commission", width: 14, type: "money", total: true, get: (r) => r.commission },
                { label: "Wallet now", width: 14, type: "money", total: true, get: (r) => r.wallet },
            ], accountSummaries(d));
        }

        XLSX.writeFile(wb, fileName("xlsx"), { compression: true });
        toast("Excel workbook downloaded", "ok");
    }

    // jsPDF's built-in fonts cover Latin-1 only
    const pdfText = (v) => String(v ?? "").replace(/₹/g, "Rs. ").replace(/[–—]/g, "-").replace(/[−]/g, "-").replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, "");

    function pdfSummary(tab) {
        const d = state.data;
        const k = d.kpi;
        const t = d.raw.totals;
        const r = (n) => `Rs. ${plain(n)}`;
        if (tab === "statement" && !d.one) {
            return [["Opening balance", r(t.opening)], ["Credits", r(t.credits)], ["Debits", r(t.debits)], ["Closing balance", r(t.closing)], ["Bookings", count(k.bookings)], ["Commission", r(k.commission - k.commissionReversed)]];
        }
        if (tab === "collections") {
            return [["Collected", r(k.collected)], ["Receipts", count(k.receipts)], ...Object.keys(k.modes).sort(modeOrder).slice(0, 4).map((m) => [m, r(k.modes[m])])];
        }
        if (tab === "commission") {
            return [["Earned", r(k.commission)], ["Reversed", r(k.commissionReversed)], ["Net commission", r(k.commission - k.commissionReversed)], ["Bookings", count(k.commissionBookings)]];
        }
        return [["Bookings", count(k.bookings)], ["Gross", r(k.gross)], ["Discount", r(k.discount)], ["Net billed", r(k.net)], ["Collected", r(k.collected)], ["Outstanding due", r(k.due)]];
    }

    function buildPdf() {
        const JsPDF = window.jspdf?.jsPDF;
        if (!JsPDF) throw new Error("PDF export is not available. Reload the page and try again.");
        const d = state.data;
        const tabDef = tabsFor(d).find((t) => t.key === state.tab);
        const { spec, columns, rows } = exportTable();
        const doc = new JsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
        if (typeof doc.autoTable !== "function") throw new Error("PDF table support is missing. Reload the page and try again.");
        const W = doc.internal.pageSize.getWidth();
        const M = 12;

        doc.setFont("helvetica", "bold");
        doc.setFontSize(15);
        doc.setTextColor(15, 23, 42);
        doc.text(pdfText(d.raw.tenantName || "Track Ledger"), M, 15);
        doc.setFont("helvetica", "normal");
        doc.setFontSize(10);
        doc.setTextColor(71, 85, 105);
        const sub = spec.key.includes(":") ? `${tabDef.pdfTitle} (${VIEWS[state.tab].find((v) => v.key === state.views[state.tab]).label})` : tabDef.pdfTitle;
        doc.text(pdfText(`${sub} - ${accountTitle()}`), M, 21);
        doc.setFontSize(9);
        doc.text(pdfText(`Period: ${fmtDate(d.period.from)} to ${fmtDate(d.period.to)}`), W - M, 15, { align: "right" });
        doc.text(pdfText(`Generated: ${fmtDateTime(new Date())}`), W - M, 20, { align: "right" });
        const filters = filtersText(state.tab);
        if (filters) doc.text(pdfText(`Filters: ${filters}`), W - M, 25, { align: "right", maxWidth: 140 });

        const boxes = pdfSummary(state.tab);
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

        const cellText = (c, r) => {
            const v = c.pdf ? c.pdf(r) : c.value(r);
            if (v === null || v === undefined || v === "") return "";
            if (v instanceof Date) return c.type === "date" ? fmtDate(v) : `${fmtDate(v)}\n${fmtTime(v)}`;
            if (c.type === "money") return plain(v);
            if (c.type === "pct") return `${v}%`;
            return pdfText(v);
        };
        const body = rows.map((r) => columns.map((c) => cellText(c, r)));
        const edges = spec.key === "statement" && d.scope === "account" && !d.one && !activeFilters("statement").length && (!state.sort.statement || state.sort.statement.key === "seq");
        if (edges) {
            const asc = !state.sort.statement || state.sort.statement.dir > 0;
            const edgeRow = (label, date, amount) => columns.map((c) => (c.key === "narration" ? label : c.key === "at" ? fmtDate(date) : c.key === "balance" ? plain(amount) : ""));
            const open = edgeRow("Opening balance", d.period.from, d.raw.totals.opening);
            const close = edgeRow("Closing balance", d.period.to, d.raw.totals.closing);
            body.unshift(asc ? open : close);
            body.push(asc ? close : open);
        }
        const totalRows = totalRowsOf(spec, rows);
        const foot = columns.some((c) => c.total) && rows.length
            ? [columns.map((c, i) => (c.total ? (c.type === "money" ? plain(columnTotal(c, totalRows)) : count(columnTotal(c, totalRows))) : i === 0 ? `Total (${count(totalRows.length)}${spec.totalNoun ? ` ${spec.totalNoun}` : ""})` : ""))]
            : undefined;
        const columnStyles = {};
        columns.forEach((c, i) => {
            if (c.align === "right") columnStyles[i] = { halign: "right", cellWidth: "wrap" };
            else if (c.nowrap || c.type === "datetime") columnStyles[i] = { cellWidth: "wrap" };
        });
        const edgeIndexes = edges ? new Set([0, body.length - 1]) : new Set();

        doc.autoTable({
            startY: by + 19,
            head: [columns.map((c) => pdfText(c.label))],
            body,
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
                if (data.section === "head" && columns[data.column.index]?.align === "right") data.cell.styles.halign = "right";
                if (data.section === "foot" && columns[data.column.index]?.align === "right") data.cell.styles.halign = "right";
                if (data.section === "body" && edgeIndexes.has(data.row.index)) {
                    data.cell.styles.fillColor = [239, 246, 255];
                    data.cell.styles.fontStyle = "bold";
                }
            },
            didDrawPage: () => {
                const H = doc.internal.pageSize.getHeight();
                doc.setFontSize(7.5);
                doc.setTextColor(148, 163, 184);
                doc.text(pdfText(`${d.raw.tenantName || ""} - ${accountTitle()}`), M, H - 7);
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
            const url = doc.output("bloburl");
            const win = window.open(url, "_blank");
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
        closePops();
        if (!state.data) return;
        const { rows } = exportTable();
        if (kind !== "xlsx" && !rows.length) {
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
                console.error("Track Ledger export failed:", error);
                toast("The export failed. Try again, or choose a shorter period.", "warn");
            }
        }, 30);
    }

    /* ------------------------------------------------------------ events */
    let searchTimer = null;

    root.addEventListener("click", (event) => {
        const target = event.target;
        const act = target.closest("[data-act]")?.dataset.act;
        if (act === "refresh" || act === "retry") {
            if (!state.meta) { boot(); return; }
            loadStatement();
            return;
        }
        if (act === "export-toggle") {
            const pop = tlx("export-pop");
            if (pop.hidden) openPop("export"); else closePops();
            return;
        }
        if (act === "cols-toggle") {
            const pop = tlx("cols-pop");
            if (pop.hidden) openPop("cols"); else closePops();
            return;
        }
        if (act === "cols-reset") {
            const key = tlx("cols-pop").dataset.table;
            delete state.hidden[key];
            delete state.hidden[`${key}:shown`];
            savePrefs();
            renderWorkspace();
            return;
        }
        if (act === "clear-filters") {
            state.filters = { q: "", account: "", type: "", doctor: "", lab: "", status: "", mode: "" };
            filterEl("q").value = "";
            state.page = {};
            renderWorkspace();
            return;
        }
        const exportKind = target.closest("[data-export]")?.dataset.export;
        if (exportKind) { runExport(exportKind); return; }

        const preset = target.closest("[data-preset]")?.dataset.preset;
        if (preset) {
            if (applyPreset(preset)) loadStatement();
            return;
        }
        const tab = target.closest("[data-tab]")?.dataset.tab;
        if (tab) {
            state.tab = tab;
            savePrefs();
            renderWorkspace();
            return;
        }
        const view = target.closest("[data-view]")?.dataset.view;
        if (view) {
            state.views[state.tab] = view;
            savePrefs();
            renderWorkspace();
            return;
        }
        const sortKey = target.closest("th[data-sort]")?.dataset.sort;
        if (sortKey) {
            const spec = tableFor(state.tab);
            const current = state.sort[spec.key] || spec.defaultSort || {};
            const col = spec.columns.find((c) => c.key === sortKey);
            const firstDir = col && (col.type === "money" || col.type === "int" || col.type === "datetime" || col.type === "date") ? -1 : 1;
            state.sort[spec.key] = { key: sortKey, dir: current.key === sortKey ? -current.dir : firstDir };
            state.page[spec.key] = 1;
            renderWorkspace();
            return;
        }
        const pageBtn = target.closest("[data-page]")?.dataset.page;
        if (pageBtn) {
            const key = tableFor(state.tab).key;
            state.page[key] = (state.page[key] || 1) + (pageBtn === "next" ? 1 : -1);
            renderWorkspace();
            return;
        }
        const row = target.closest("tr[data-open]");
        if (row && !target.closest("a, button, input, select")) openDrawer(row.dataset.open, row.dataset.id);
    });

    root.addEventListener("keydown", (event) => {
        if ((event.key === "Enter" || event.key === " ") && event.target.matches("tr[data-open]")) {
            event.preventDefault();
            openDrawer(event.target.dataset.open, event.target.dataset.id);
        }
    });

    root.addEventListener("change", (event) => {
        const target = event.target;
        if (target === tlx("account")) { loadStatement(); return; }
        if (target === tlx("from") || target === tlx("to")) {
            state.preset = "custom";
            markPreset();
            return;
        }
        if (target.matches('[data-act="page-size"]')) {
            state.pageSize = Number(target.value) || 50;
            state.page = {};
            savePrefs();
            renderWorkspace();
            return;
        }
        if (target.matches("[data-col]")) {
            toggleColumn(tlx("cols-pop").dataset.table, target.dataset.col, target.checked);
            return;
        }
        const filter = target.dataset.filter;
        if (filter && filter !== "q") {
            state.filters[filter] = target.value;
            state.page = {};
            renderWorkspace();
        }
    });

    filterEl("q").addEventListener("input", (event) => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            state.filters.q = event.target.value.trim().toLowerCase();
            state.page = {};
            renderWorkspace();
        }, 180);
    });

    tlx("controls").addEventListener("submit", (event) => {
        event.preventDefault();
        loadStatement();
    });

    // Document-level listeners: drawer (lives on <body>), outside clicks, Escape
    function onDocClick(event) {
        if (!root.isConnected) { teardown(); return; }
        const t = event.target;
        if (layer && layer.contains(t)) {
            if (t.closest("[data-act='close-drawer']")) { closeDrawer(); return; }
            const related = t.closest("tr[data-open]");
            if (related) openDrawer(related.dataset.open, related.dataset.id);
            return;
        }
        if (!t.closest(".tlx-menu")) closePops();
    }
    function onDocKey(event) {
        if (!root.isConnected) { teardown(); return; }
        if (event.key !== "Escape") return;
        if (state.drawer) closeDrawer();
        else closePops();
    }
    document.addEventListener("click", onDocClick);
    document.addEventListener("keydown", onDocKey);

    function teardown() {
        state.destroyed = true;
        if (state.controller) state.controller.abort();
        clearTimeout(searchTimer);
        clearTimeout(toastTimer);
        document.removeEventListener("click", onDocClick);
        document.removeEventListener("keydown", onDocKey);
        layer?.remove();
        layer = null;
    }
    window.cleanupCurrentPage = teardown;

    /* ------------------------------------------------------------ boot */
    async function boot() {
        state.error = "";
        state.loading = true;
        renderAll();
        try {
            await loadAccounts();
        } catch (error) {
            state.loading = false;
            state.error = error?.message || "Your accounts could not be loaded.";
            renderAll();
            return;
        }
        await loadStatement();
    }

    if (state.preset === "custom" && parseDay(prefs.from) && parseDay(prefs.to)) {
        tlx("from").value = prefs.from;
        tlx("to").value = prefs.to;
        markPreset();
    } else if (!applyPreset(state.preset)) {
        applyPreset("month");
    }

    const ready = boot();
    // The admin shell waits for this before showing the page; never hold it long.
    window.subpageReady = Promise.race([ready, new Promise((resolve) => setTimeout(resolve, 6000))]);
})();

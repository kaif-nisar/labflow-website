/* ==========================================================================
   Assign Pricing: price the tests, panels and packages of one franchise
   account on one page (admin and franchise portals share this file).

   API  GET /api/v1/user/franchise-pricing-accounts        accounts this login may price
        GET /api/v1/user/franchise-pricing?franchiseeId=  the price sheet of one account
        PUT /api/v1/user/assign-prices                    writes only the items it is sent

   Who prices whom: the lab (admin) prices every franchise account of its lab,
   at any level, from its own Test Database; a franchise prices only the
   accounts it created, and only the items the lab assigned to it.

   Money: the franchise rate (₹) is what is stored and what a booking charges
   the franchise. Commission is the viewer's margin ON TOP of its base price:
     lab        base = the item's own price (Test Database price, final_price)
     franchise  base = its own rate for the item ("your cost")
     rate = base × (1 + % / 100)      e.g. ₹1300 + 2% = ₹1326, you earn ₹26
   A franchise viewer can never go below its own rate.
   Bookings pay each account above the booker (rate below − its own rate); the
   lab keeps the rest (NewBooking.controller.js). When the lab prices a
   franchisee or sub franchisee, the page previews that chain per item:
   "You earn" is what the lab keeps over its own price, "<parent> earns" the
   parent's cut. The lab's commission per booking shows on its dashboard.
   ========================================================================== */
(function initAssignPricingPage() {
    "use strict";

    // The admin shell builds the page in a hidden staging box while the old
    // page (or a refresh snapshot) is still on screen: bind to the new copy.
    const root = (() => {
        const pages = Array.from(document.querySelectorAll("#apApp"));
        return (
            pages.find((p) => p.closest('[data-staging-content-box="true"]')) ||
            pages.find((p) => !p.closest('[data-lf-snapshot="true"]')) ||
            pages[0] ||
            null
        );
    })();
    if (!root || root.dataset.apBound === "1") return;
    root.dataset.apBound = "1";

    const API = `${window.BASE_URL || window.location.origin}/api/v1/user`;
    const MAX_PRICE = 10000000;
    const SAVE_CHUNK = 2000;
    const RENDER_BATCH = 150;
    const TYPE_ORDER = { test: 0, panel: 1, package: 2 };
    const TYPE_LABEL = { test: "Test", panel: "Panel", package: "Pkg" };
    const ROLE_LABEL = { superFranchisee: "Super Franchisee", franchisee: "Franchisee", subFranchisee: "Sub Franchisee" };
    const ROLE_GROUP = { superFranchisee: "Super franchisees", franchisee: "Franchisees", subFranchisee: "Sub franchisees" };
    const ROLE_ORDER = { superFranchisee: 0, franchisee: 1, subFranchisee: 2 };
    const PCT_RE = /^\d{0,3}(\.\d{0,2})?$/;
    const MAX_PCT = 500;
    const RATE_RE = /^\d{0,8}(\.\d{0,2})?$/;
    const LAST_ACCOUNT_KEY = "lf:assign-pricing:account";

    const el = (name) => root.querySelector(`[data-ap="${name}"]`);
    const dom = {
        pickerInput: el("picker-input"),
        pickerToggle: el("picker-toggle"),
        pickerList: el("picker-list"),
        stats: el("stats"),
        reload: el("reload"),
        tools: el("tools"),
        search: el("search"),
        types: el("types"),
        status: el("status"),
        bulkPct: el("bulk-pct"),
        bulkApply: el("bulk-apply"),
        grid: el("grid"),
        table: el("table"),
        checkAll: el("check-all"),
        keepHead: el("keep-head"),
        baseHead: el("base-head"),
        pctHead: el("pct-head"),
        earnHead: el("earn-head"),
        rows: el("rows"),
        state: el("state"),
        more: el("more"),
        moreBtn: el("more-btn"),
        foot: el("foot"),
        shown: el("shown"),
        selection: el("selection"),
        selectedCount: el("selected-count"),
        clearSelection: el("clear-selection"),
        bad: el("bad"),
        dirty: el("dirty"),
        discard: el("discard"),
        save: el("save"),
        tip: el("tip"),
        toast: el("toast"),
        toastText: el("toast-text"),
        toastAction: el("toast-action"),
    };

    const state = {
        accounts: [],
        account: null,
        viewer: { isLabSide: true, role: "" },
        parent: null, // the account above the selected one (lab side, lower levels)
        upline: [], // parent, grandparent, … up to the lab (lab side)
        rows: [],
        rowByKey: new Map(),
        view: [],
        rendered: 0,
        filter: { terms: [], type: "", status: "" },
        sort: { key: "", dir: 1 },
        selected: new Set(),
        loadToken: 0,
        saving: false,
        destroyed: false,
        picker: { open: false, query: "", active: 0, matches: [] },
        focusSnapshot: null,
    };

    /* ---------------- helpers ---------------- */
    const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
    const isNum = (n) => typeof n === "number" && Number.isFinite(n);
    const same = (a, b) => (isNum(a) && isNum(b) ? Math.abs(a - b) < 0.005 : a === b);
    const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const money = (n) => (isNum(n)
        ? `${n < 0 ? "−" : ""}₹${Math.abs(n).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
        : "—");
    const plain = (n) => (isNum(n) ? String(round2(n)) : "");
    const count = (n, one, many = `${one}s`) => `${Number(n).toLocaleString("en-IN")} ${n === 1 ? one : many}`;
    const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

    // Saved text is HTML-escaped by the server's xss filter: show it as typed.
    const decoder = document.createElement("textarea");
    const decode = (value) => {
        const text = String(value ?? "");
        if (!text.includes("&")) return text.trim();
        decoder.innerHTML = text;
        return decoder.value.trim();
    };

    function requestHeaders(json) {
        const headers = { Accept: "application/json" };
        if (json) headers["Content-Type"] = "application/json";
        const token = (() => {
            try { return localStorage.getItem("token"); } catch (_) { return null; }
        })();
        if (token) headers.Authorization = `Bearer ${token}`;
        return headers;
    }

    /** A failed API answer in words the person can act on. */
    function failureOf(response, body, what) {
        const status = response?.status || 0;
        const error = new Error();
        if (status === 404 && !(typeof body?.message === "string" && body.message)) {
            // the route itself is missing: the running server predates this page
            error.title = "Server needs a restart";
            error.message = "The running server does not have the new pricing API yet. Restart the server (or deploy the latest code), then press Try again.";
        } else if (status === 401) {
            error.title = "Session ended";
            error.message = "Please log in again.";
        } else {
            error.title = `Could not load ${what}`;
            error.message = (typeof body?.message === "string" && body.message) || `The server answered ${status || "nothing"}.`;
        }
        return error;
    }

    async function requestJson(url, options = {}) {
        const response = await fetch(url, { credentials: "include", ...options, headers: requestHeaders(Boolean(options.body)) });
        const body = await response.json().catch(() => ({}));
        return { response, body };
    }

    /* ---------------- price math ---------------- */
    const hasBilling = (row) => isNum(row.billing) && row.billing > 0;
    // the price the commission is added on top of
    const baseOf = (row) => (state.viewer.isLabSide ? row.billing : row.own);
    const hasBase = (row) => isNum(baseOf(row)) && baseOf(row) > 0;
    const pctEnabled = hasBase;
    const pctFor = (row, rate) => (hasBase(row) && isNum(rate) ? round2(((rate - baseOf(row)) / baseOf(row)) * 100) : null);
    const pctTextFor = (row, rate) => {
        const pct = pctFor(row, rate);
        return pct === null ? "" : String(pct);
    };
    const rateFor = (row, pct) => Math.min(round2(baseOf(row) * (1 + pct / 100)), MAX_PRICE);
    const isDirty = (row) => isNum(row.rate) && !same(row.rate, row.orig);

    /**
     * One booking of this item by the selected account, the way bookings pay
     * out (NewBooking.controller.js): each account above earns (rate below −
     * its rate) when positive; the lab keeps the rest.
     */
    function payoutOf(row) {
        if (!isNum(row.rate)) return null;
        let current = row.rate;
        let paid = 0;
        const earns = state.upline.map((account, index) => {
            const price = row.uplinePrices[index];
            if (!isNum(price)) return null; // no rate: earns nothing, skipped
            const cut = round2(current - price);
            current = price;
            if (cut <= 0) return 0;
            paid = round2(paid + cut);
            return cut;
        });
        const labGets = round2(row.rate - paid);
        return { earns, labGets };
    }

    /** What the signed-in account earns per booking of this item at the typed rate. */
    function youEarnOf(row) {
        if (!isNum(row.rate)) return null;
        if (!state.viewer.isLabSide) return round2(row.rate - row.own);
        if (!hasBilling(row)) return null;
        return round2(payoutOf(row).labGets - row.billing);
    }

    function issueOf(row) {
        const rate = row.rate;
        if (!isNum(rate)) return "";
        if (rate < 0 || rate > MAX_PRICE) return "Enter a valid rate";
        if (!state.viewer.isLabSide && rate < row.own - 0.004) return `Below your cost ${money(row.own)}`;
        return "";
    }

    /** Advice that never blocks saving: the lab decides. */
    function warnOf(row) {
        if (!isNum(row.rate) || !state.viewer.isLabSide) return "";
        const parent = state.parent;
        const parentPrice = row.uplinePrices[0];
        if (parent && isNum(parentPrice) && row.rate < parentPrice - 0.004) {
            return `Below the rate of ${parent.name} (${money(parentPrice)}): ${parent.name} earns nothing on this`;
        }
        const earn = youEarnOf(row);
        if (isNum(earn) && earn < -0.004) {
            const keeps = payoutOf(row).labGets;
            return same(keeps, row.rate)
                ? `Below your own price ${money(row.billing)}: you earn no commission on this`
                : `You keep ${money(keeps)} per booking, below your own price ${money(row.billing)}`;
        }
        return "";
    }

    const pctLimitHint = () => `Commission can be 0 to ${MAX_PCT}%`;

    /* ---------------- rows ---------------- */
    function makeRow(item) {
        const billing = item.billing === null || item.billing === undefined ? null : Number(item.billing);
        const own = Number(item.own) || 0;
        const orig = item.price === null || item.price === undefined ? null : Number(item.price);
        const name = decode(item.name) || "Unnamed item";
        const short = decode(item.short);
        const code = item.code === null || item.code === undefined ? "" : String(item.code);
        const row = {
            key: `${item.type}:${item.id}`,
            type: item.type,
            id: String(item.id),
            name,
            meta: [short && short.toLowerCase() !== name.toLowerCase() ? short : "", code ? `#${code}` : ""].filter(Boolean).join(" · "),
            billing: isNum(billing) ? billing : null,
            own,
            uplinePrices: (Array.isArray(item.uplinePrices) ? item.uplinePrices : [item.parentPrice])
                .map((value) => (value === null || value === undefined || !isNum(Number(value)) ? null : Number(value))),
            orig: isNum(orig) ? orig : null,
            rate: null,
            rateText: "",
            pctText: "",
            saveError: "",
            search: [name, short, code].join(" ").toLowerCase(),
        };
        setRate(row, row.orig);
        return row;
    }

    function setRate(row, rate, pctText) {
        row.rate = isNum(rate) ? round2(rate) : null;
        row.rateText = plain(row.rate);
        row.pctText = pctText !== undefined ? pctText : pctTextFor(row, row.rate);
    }

    function snapshotRows(rows) {
        return rows.map((row) => [row, row.rate, row.rateText, row.pctText, row.saveError]);
    }

    function restoreRows(snapshot) {
        snapshot.forEach(([row, rate, rateText, pctText, saveError]) => Object.assign(row, { rate, rateText, pctText, saveError }));
        repaintRendered();
        updateChrome();
    }

    /* ---------------- view: filter, sort, render ---------------- */
    function matches(row) {
        const { type, status, terms } = state.filter;
        if (type && row.type !== type) return false;
        if (status === "priced" && row.orig === null) return false;
        if (status === "unpriced" && row.orig !== null) return false;
        if (status === "edited" && !isDirty(row)) return false;
        if (status === "issues" && !issueOf(row) && !row.saveError && !warnOf(row)) return false;
        return terms.every((term) => row.search.includes(term));
    }

    function sortValue(row, key) {
        if (key === "billing") return row.billing;
        if (key === "rate") return row.rate;
        if (key === "pct") return pctFor(row, row.rate);
        return null;
    }

    function compareRows(a, b) {
        const { key, dir } = state.sort;
        if (key === "name") {
            const byName = collator.compare(a.name, b.name);
            if (byName) return byName * dir;
        } else if (key) {
            const va = sortValue(a, key);
            const vb = sortValue(b, key);
            if (va !== vb) {
                if (va === null) return 1; // empty values stay last
                if (vb === null) return -1;
                return (va - vb) * dir;
            }
        }
        return (TYPE_ORDER[a.type] - TYPE_ORDER[b.type]) || collator.compare(a.name, b.name);
    }

    function applyView() {
        state.view = state.rows.filter(matches).sort(compareRows);
        dom.grid.scrollTop = 0;
        renderRows();
    }

    function rowParts(row) {
        const dirty = isDirty(row);
        const issue = issueOf(row);
        const bad = Boolean(row.saveError) || (dirty && Boolean(issue));
        const legacy = !dirty && Boolean(issue); // saved earlier, outside today's rules
        const classes = ["ap-row"];
        if (dirty) classes.push("is-dirty");
        if (bad) classes.push("is-bad");
        if (state.selected.has(row.key)) classes.push("is-selected");

        let earn = '<span class="ap-dim">—</span>';
        const youEarn = youEarnOf(row);
        if (isNum(youEarn)) {
            let title = "";
            if (state.viewer.isLabSide && state.upline.length) {
                const payout = payoutOf(row);
                const cuts = state.upline.map((account, index) => (isNum(payout.earns[index]) ? `${account.name} ${money(payout.earns[index])}` : "")).filter(Boolean);
                title = `Per booking: ${money(row.rate)} paid${cuts.length ? `, ${cuts.join(", ")}` : ""}, you keep ${money(payout.labGets)} (your price ${money(row.billing)})`;
            }
            earn = `<span class="ap-earn${youEarn < 0 ? " is-neg" : ""}"${title ? ` title="${esc(title)}"` : ""}>${money(youEarn)}</span>`;
        }
        let keep = '<span class="ap-dim">—</span>';
        const parent = state.parent;
        if (parent) {
            // lab pricing a lower level: what the account above it earns per booking
            const parentPrice = row.uplinePrices[0];
            if (!isNum(parentPrice)) {
                keep = `<span class="ap-dim" title="${esc(`${parent.name} has no rate for this item, so it earns nothing on it`)}">—</span>`;
            } else if (isNum(row.rate)) {
                keep = `<span class="ap-keep" title="${esc(`Rate of ${parent.name}: ${money(parentPrice)}`)}">${money(payoutOf(row).earns[0] || 0)}</span>`;
            } else {
                keep = `<span class="ap-dim" title="${esc(`Rate of ${parent.name}: ${money(parentPrice)}`)}">—</span>`;
            }
        }
        const warn = warnOf(row);

        let act = "";
        const message = row.saveError || issue;
        if (bad || legacy) {
            const text = legacy ? `${issue} (saved earlier)` : message;
            act += `<span class="ap-flag${legacy ? " ap-flag--warn" : ""}" title="${esc(text)}"><i class="fa-solid fa-${legacy ? "triangle-exclamation" : "circle-exclamation"}"></i></span>`;
        } else if (warn) {
            act += `<span class="ap-flag ap-flag--warn" title="${esc(warn)}"><i class="fa-solid fa-triangle-exclamation"></i></span>`;
        }
        if (dirty || row.saveError) {
            const was = row.orig === null ? "not priced" : `${money(row.orig)} saved`;
            act += `<button type="button" class="ap-icon-btn" data-role="revert" title="Undo change (${esc(was)})" aria-label="Undo change"><i class="fa-solid fa-rotate-left"></i></button>`;
        }
        return { className: classes.join(" "), earn, keep, act, rateBad: bad && Boolean(issue) };
    }

    function rowHtml(row) {
        const parts = rowParts(row);
        const pctOn = pctEnabled(row);
        const offTitle = state.viewer.isLabSide
            ? "This item has no price in Test Database: set the rate directly"
            : "You have no rate for this item: set the rate directly";
        return `<tr class="${parts.className}" data-key="${esc(row.key)}">`
            + `<td class="ap-c-check"><input type="checkbox" data-role="check"${state.selected.has(row.key) ? " checked" : ""} aria-label="Select ${esc(row.name)}"></td>`
            + `<td><div class="ap-item"><span class="ap-type ap-type--${esc(row.type)}">${TYPE_LABEL[row.type] || ""}</span>`
            + `<span class="ap-item-name" title="${esc(row.name)}">${esc(row.name)}</span>`
            + (row.meta ? `<span class="ap-item-meta">${esc(row.meta)}</span>` : "")
            + "</div></td>"
            + `<td class="ap-num">${hasBilling(row) ? money(row.billing) : '<span class="ap-dim" title="This item has no billing price">—</span>'}</td>`
            + `<td class="ap-num ap-own">${money(row.own)}</td>`
            + `<td class="ap-num"><span class="ap-pct${pctOn ? "" : " is-off"}"${pctOn ? "" : ` title="${esc(offTitle)}"`}>`
            + `<input data-role="pct" inputmode="decimal" autocomplete="off" value="${esc(row.pctText)}" placeholder="—"${pctOn ? "" : " disabled"} aria-label="Commission % for ${esc(row.name)}"><span>%</span></span></td>`
            + `<td class="ap-num"><span class="ap-rate${parts.rateBad ? " is-bad" : ""}"><span>₹</span>`
            + `<input data-role="rate" inputmode="decimal" autocomplete="off" value="${esc(row.rateText)}" placeholder="Not set" aria-label="Franchise rate for ${esc(row.name)}"></span></td>`
            + `<td class="ap-num" data-cell="earn">${parts.earn}</td>`
            + `<td class="ap-num ap-keep-cell ap-par" data-cell="keep">${parts.keep}</td>`
            + `<td class="ap-c-act"><span class="ap-act" data-cell="act">${parts.act}</span></td>`
            + "</tr>";
    }

    function rowElement(row) {
        return dom.rows.querySelector(`tr[data-key="${row.key}"]`);
    }

    /** Refreshes one rendered row in place; `keep` is the box being typed in. */
    // Rewrites a cell only when its markup changed: a click that blurs a box
    // repaints the row, and must still land on the same undo button.
    function setCell(cell, html) {
        if (cell.dataset.html === html) return;
        cell.dataset.html = html;
        cell.innerHTML = html;
    }

    function paintRow(row, keep) {
        const tr = rowElement(row);
        if (!tr) return;
        const parts = rowParts(row);
        tr.className = parts.className;
        setCell(tr.querySelector('[data-cell="earn"]'), parts.earn);
        setCell(tr.querySelector('[data-cell="keep"]'), parts.keep);
        setCell(tr.querySelector('[data-cell="act"]'), parts.act);
        const pct = tr.querySelector('input[data-role="pct"]');
        const rate = tr.querySelector('input[data-role="rate"]');
        if (pct !== keep && pct.value !== row.pctText) pct.value = row.pctText;
        if (rate !== keep && rate.value !== row.rateText) rate.value = row.rateText;
        rate.parentElement.classList.toggle("is-bad", parts.rateBad);
        tr.querySelector('input[data-role="check"]').checked = state.selected.has(row.key);
    }

    function repaintRendered() {
        dom.rows.querySelectorAll("tr[data-key]").forEach((tr) => {
            const row = state.rowByKey.get(tr.dataset.key);
            if (row) paintRow(row);
        });
    }

    function renderRows() {
        state.rendered = 0;
        dom.rows.innerHTML = "";
        appendBatch();
        updateChrome();
    }

    function appendBatch() {
        const next = state.view.slice(state.rendered, state.rendered + RENDER_BATCH);
        if (next.length) dom.rows.insertAdjacentHTML("beforeend", next.map(rowHtml).join(""));
        state.rendered += next.length;
        const left = state.view.length - state.rendered;
        dom.more.hidden = left <= 0;
        if (left > 0) {
            dom.moreBtn.textContent = `Show ${Math.min(left, RENDER_BATCH)} more (${left.toLocaleString("en-IN")} left)`;
            // re-observe so a sentinel that is still on screen loads the next batch
            if (moreObserver) {
                moreObserver.unobserve(dom.more);
                moreObserver.observe(dom.more);
            }
        }
    }

    const moreObserver = "IntersectionObserver" in window
        ? new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting) && state.rendered < state.view.length) appendBatch();
        }, { root: null, rootMargin: "320px 0px" })
        : null;
    if (moreObserver) moreObserver.observe(dom.more);

    function setMessage(kind, text, customTitle) {
        const franchiseName = state.account ? state.account.name : "your franchise accounts";
        const views = {
            "loading-accounts": ["fa-spinner fa-spin", "Loading franchise accounts…", ""],
            pick: ["fa-store", "Select a franchise account", "Its tests, panels and packages open here with their current rates."],
            "no-accounts": ["fa-user-plus", "No franchise accounts yet", "Accounts you create appear here for pricing."],
            loading: ["fa-spinner fa-spin", "Loading prices…", ""],
            "no-items": state.viewer.isLabSide
                ? ["fa-flask", "No tests, panels or packages in your Test Database", "Add them under Test Database (Test Directory, Test Panels, Test Packages). They show here automatically, ready to price."]
                : ["fa-lock", "Nothing is assigned to you yet", `Your lab has not set your price for any test, panel or package. Once it does (from its Assign Pricing page), those items appear here and you can price them for ${franchiseName}.`],
            "no-match": ["fa-filter-circle-xmark", "No item matches these filters", ""],
            error: ["fa-triangle-exclamation", "Something went wrong", ""],
        };
        if (!kind) {
            dom.state.hidden = true;
            return;
        }
        const [icon, defaultTitle, sub] = views[kind] || views.error;
        const title = customTitle || defaultTitle;
        const detail = text || sub;
        dom.state.innerHTML = `<i class="fa-solid ${icon}"></i><b>${esc(title)}</b>${detail ? `<span>${esc(detail)}</span>` : ""}`
            + (kind === "error" ? '<div style="margin-top:10px"><button type="button" class="ap-btn" data-role="retry"><i class="fa-solid fa-rotate"></i> Try again</button></div>' : "")
            + (kind === "no-match" ? '<div style="margin-top:10px"><button type="button" class="ap-btn" data-role="clear-filters">Clear filters</button></div>' : "");
        dom.state.dataset.kind = kind;
        dom.state.hidden = false;
    }

    /* ---------------- chrome: counts, footer, bulk label ---------------- */
    function updateChrome() {
        const hasRows = state.rows.length > 0;
        dom.table.hidden = !state.view.length;
        if (hasRows) setMessage(state.view.length ? null : "no-match");

        const dirtyRows = state.rows.filter(isDirty);
        const badRows = state.rows.filter((row) => row.saveError || (isDirty(row) && issueOf(row)));
        const total = state.rows.length;
        dom.shown.textContent = state.view.length === total
            ? count(total, "item")
            : `${state.view.length.toLocaleString("en-IN")} of ${count(total, "item")}`;

        dom.selection.hidden = !state.selected.size;
        dom.selectedCount.textContent = state.selected.size.toLocaleString("en-IN");

        dom.bad.hidden = !badRows.length;
        if (badRows.length) {
            dom.bad.innerHTML = `${count(badRows.length, "price")} to fix · <button type="button" class="ap-link" data-role="show-issues">Show</button>`;
        }

        dom.dirty.textContent = dirtyRows.length ? `${count(dirtyRows.length, "unsaved change")}` : "No unsaved changes";
        dom.dirty.classList.toggle("ap-foot-dirty", dirtyRows.length > 0);
        dom.discard.disabled = state.saving || !dirtyRows.length;
        dom.save.disabled = state.saving || !dirtyRows.length;
        dom.save.innerHTML = state.saving
            ? '<i class="fa-solid fa-spinner fa-spin"></i> Saving…'
            : `<i class="fa-solid fa-floppy-disk"></i> Save${dirtyRows.length ? ` ${dirtyRows.length.toLocaleString("en-IN")}` : ""} change${dirtyRows.length === 1 ? "" : "s"}`;

        const targets = state.selected.size || state.view.length;
        dom.bulkApply.textContent = state.selected.size
            ? `Apply to ${targets.toLocaleString("en-IN")} selected`
            : `Apply to all ${targets.toLocaleString("en-IN")}`;
        dom.bulkApply.disabled = state.saving || !targets;

        const selectedInView = state.view.reduce((n, row) => n + (state.selected.has(row.key) ? 1 : 0), 0);
        dom.checkAll.checked = state.view.length > 0 && selectedInView === state.view.length;
        dom.checkAll.indeterminate = selectedInView > 0 && selectedInView < state.view.length;

        dom.pickerInput.disabled = state.saving || !state.accounts.length;
        dom.reload.disabled = state.saving;
        root.classList.toggle("is-saving", state.saving);
    }

    function renderStats() {
        const rows = state.rows;
        const priced = rows.filter((row) => row.orig !== null);
        const pcts = priced.map((row) => pctFor(row, row.orig)).filter(isNum);
        const avg = pcts.length ? Math.round((pcts.reduce((a, b) => a + b, 0) / pcts.length) * 10) / 10 : null;
        const role = state.account ? ROLE_LABEL[state.account.roleKey] : "";
        dom.stats.innerHTML = [
            role ? `<span class="ap-chip ap-chip--role">${esc(role)}</span>` : "",
            state.parent ? `<span class="ap-chip" title="${esc(`${state.parent.name} earns this account's rate minus its own rate on each booking`)}">under <b>${esc(state.parent.name)}</b></span>` : "",
            `<span class="ap-chip"><b>${rows.length.toLocaleString("en-IN")}</b> items</span>`,
            `<span class="ap-chip ap-chip--ok"><b>${priced.length.toLocaleString("en-IN")}</b> priced</span>`,
            rows.length - priced.length ? `<span class="ap-chip ap-chip--warn"><b>${(rows.length - priced.length).toLocaleString("en-IN")}</b> not priced</span>` : "",
            avg !== null ? `<span class="ap-chip" title="Average commission of the priced items">avg <b>${avg}%</b></span>` : "",
        ].join("");
        dom.stats.hidden = false;

        const counts = { all: rows.length, test: 0, panel: 0, package: 0 };
        rows.forEach((row) => { counts[row.type] = (counts[row.type] || 0) + 1; });
        dom.types.querySelectorAll("[data-count]").forEach((node) => {
            node.textContent = (counts[node.dataset.count] || 0).toLocaleString("en-IN");
        });
    }

    /* ---------------- floating hint + toast ---------------- */
    let tipTimer = 0;
    function showTip(target, text) {
        const rect = target.getBoundingClientRect();
        dom.tip.textContent = text;
        dom.tip.hidden = false;
        const width = dom.tip.offsetWidth;
        const left = Math.min(Math.max(8, rect.left + rect.width / 2 - width / 2), window.innerWidth - width - 8);
        let top = rect.bottom + 6;
        if (top + 30 > window.innerHeight) top = rect.top - 30;
        dom.tip.style.left = `${Math.round(left)}px`;
        dom.tip.style.top = `${Math.round(top)}px`;
        clearTimeout(tipTimer);
        tipTimer = setTimeout(() => { dom.tip.hidden = true; }, 1800);
    }

    function hideTip() {
        clearTimeout(tipTimer);
        dom.tip.hidden = true;
    }

    let toastTimer = 0;
    let toastHandler = null;
    function toast(text, { error = false, action = "", onAction = null, ms = 5000 } = {}) {
        dom.toastText.textContent = text;
        dom.toast.classList.toggle("is-error", error);
        dom.toastAction.hidden = !action;
        dom.toastAction.textContent = action;
        toastHandler = onAction;
        dom.toast.hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { dom.toast.hidden = true; toastHandler = null; }, ms);
    }

    dom.toastAction.addEventListener("click", () => {
        const handler = toastHandler;
        dom.toast.hidden = true;
        toastHandler = null;
        if (handler) handler();
    });

    function rejectInput(input, previous, message) {
        const caret = Math.max(0, (input.selectionStart ?? previous.length) - (input.value.length - previous.length));
        input.value = previous;
        try { input.setSelectionRange(caret, caret); } catch (_) { /* number-like inputs */ }
        const box = input.parentElement;
        box.classList.remove("is-reject");
        void box.offsetWidth;
        box.classList.add("is-reject");
        showTip(input, message);
    }

    /* ---------------- account picker ---------------- */
    const personName = (user) => decode(user?.fullName) || decode(user?.username) || "Unnamed account";

    function toAccount(user) {
        const id = String(user?._id || user?.id || "");
        const username = decode(user?.username);
        const name = personName(user);
        const role = ROLE_LABEL[user?.role] || "";
        const parentName = user?.parent ? personName(user.parent) : "";
        // only the parts that exist: no "(, )" for accounts without an address
        const place = [user?.city ?? user?.address?.city, user?.state ?? user?.address?.state].map(decode).filter(Boolean).join(", ");
        return {
            id,
            name,
            username,
            roleKey: user?.role || "",
            inactive: user?.isActive === false,
            label: username && username !== name ? `${name} (@${username})` : name,
            meta: [username ? `@${username}` : "", parentName ? `under ${parentName}` : "", place].filter(Boolean).join(" · "),
            search: [name, username, role, parentName, place, user?.email, user?.mobile, user?.phone].map(decode).join(" ").toLowerCase(),
        };
    }

    const compareAccounts = (a, b) => ((ROLE_ORDER[a.roleKey] ?? 9) - (ROLE_ORDER[b.roleKey] ?? 9)) || collator.compare(a.name, b.name);

    function renderPicker() {
        const { query } = state.picker;
        const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
        const found = state.accounts.filter((account) => terms.every((term) => account.search.includes(term)));
        state.picker.matches = found;
        state.picker.active = Math.min(state.picker.active, Math.max(0, found.length - 1));
        const current = state.account?.id;
        // one heading per level when the list mixes levels (the lab's view)
        const grouped = new Set(state.accounts.map((account) => account.roleKey)).size > 1;
        let lastGroup = null;
        dom.pickerList.innerHTML = found.length
            ? found.map((account, index) => {
                let head = "";
                if (grouped && account.roleKey !== lastGroup) {
                    lastGroup = account.roleKey;
                    head = `<li class="ap-opt-group" role="presentation">${esc(ROLE_GROUP[account.roleKey] || "Other accounts")}</li>`;
                }
                return head + `<li class="ap-opt${index === state.picker.active ? " is-active" : ""}" role="option" id="apOpt${index}" data-index="${index}" aria-selected="${account.id === current}">`
                    + `<span class="ap-opt-main"><span class="ap-opt-name">${esc(account.name)}${account.inactive ? ' <span class="ap-opt-off">inactive</span>' : ""}</span>${account.meta ? `<span class="ap-opt-meta">${esc(account.meta)}</span>` : ""}</span>`
                    + (account.id === current ? '<i class="fa-solid fa-check ap-opt-check"></i>' : "")
                    + "</li>";
            }).join("")
            : `<li class="ap-opt-empty">No account matches “${esc(query)}”</li>`;
        dom.pickerInput.setAttribute("aria-activedescendant", found.length ? `apOpt${state.picker.active}` : "");
        dom.pickerList.querySelector(".ap-opt.is-active")?.scrollIntoView({ block: "nearest" });
    }

    function openPicker() {
        if (dom.pickerInput.disabled) return;
        state.picker.open = true;
        dom.pickerList.hidden = false;
        dom.pickerInput.setAttribute("aria-expanded", "true");
        renderPicker();
    }

    function closePicker() {
        state.picker.open = false;
        state.picker.query = "";
        dom.pickerList.hidden = true;
        dom.pickerInput.setAttribute("aria-expanded", "false");
        dom.pickerInput.value = state.account ? state.account.label : "";
    }

    function chooseAccount(account) {
        closePicker();
        if (!account) return;
        if (state.account && state.account.id === account.id) return;
        const pending = state.rows.filter(isDirty).length;
        if (pending && !window.confirm(`${count(pending, "price change")} for ${state.account.name} ${pending === 1 ? "is" : "are"} not saved. Discard ${pending === 1 ? "it" : "them"} and open ${account.name}?`)) {
            return;
        }
        state.account = account;
        dom.pickerInput.value = account.label;
        try { sessionStorage.setItem(LAST_ACCOUNT_KEY, account.id); } catch (_) { /* private mode */ }
        loadSheet();
    }

    dom.pickerInput.addEventListener("focus", () => {
        dom.pickerInput.select();
        openPicker();
    });
    dom.pickerInput.addEventListener("input", () => {
        state.picker.query = dom.pickerInput.value;
        state.picker.active = 0;
        if (state.picker.open) renderPicker();
        else openPicker();
    });
    dom.pickerInput.addEventListener("keydown", (event) => {
        const { matches: found } = state.picker;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!state.picker.open) { openPicker(); return; }
            const step = event.key === "ArrowDown" ? 1 : -1;
            state.picker.active = (state.picker.active + step + found.length) % Math.max(found.length, 1);
            renderPicker();
        } else if (event.key === "Enter") {
            event.preventDefault();
            if (state.picker.open && found[state.picker.active]) {
                chooseAccount(found[state.picker.active]);
                dom.pickerInput.blur();
            }
        } else if (event.key === "Escape") {
            closePicker();
            dom.pickerInput.blur();
        }
    });
    dom.pickerInput.addEventListener("blur", () => {
        if (state.picker.open) closePicker();
    });
    // keep focus in the input while choosing with the mouse
    dom.pickerList.addEventListener("mousedown", (event) => event.preventDefault());
    dom.pickerList.addEventListener("click", (event) => {
        const option = event.target.closest(".ap-opt");
        if (!option) return;
        chooseAccount(state.picker.matches[Number(option.dataset.index)]);
        dom.pickerInput.blur();
    });
    dom.pickerToggle.addEventListener("mousedown", (event) => event.preventDefault());
    dom.pickerToggle.addEventListener("click", () => {
        if (state.picker.open) {
            closePicker();
            dom.pickerInput.blur();
        } else {
            dom.pickerInput.focus();
        }
    });

    /* ---------------- loading ---------------- */
    async function loadAccounts() {
        setMessage("loading-accounts");
        dom.pickerInput.disabled = true;
        try {
            const { response, body } = await requestJson(`${API}/franchise-pricing-accounts`);
            if (!response.ok || body.success === false) throw failureOf(response, body, "franchise accounts");
            const data = body.data || {};
            if (data.viewer) state.viewer = { isLabSide: Boolean(data.viewer.isLabSide), role: data.viewer.role || "" };
            const list = Array.isArray(data.accounts) ? data.accounts : [];
            state.accounts = list.map(toAccount).filter((account) => account.id).sort(compareAccounts);
        } catch (error) {
            if (state.destroyed) return;
            dom.pickerInput.placeholder = "Could not load accounts";
            setMessage("error", error.message || "Could not load franchise accounts.", error.title || (navigator.onLine === false ? "You are offline" : "Could not load franchise accounts"));
            dom.state.dataset.retry = "accounts";
            return;
        }
        if (state.destroyed) return;

        if (!state.accounts.length) {
            dom.pickerInput.placeholder = "No franchise accounts yet";
            setMessage("no-accounts");
            return;
        }
        dom.pickerInput.disabled = false;
        dom.pickerInput.placeholder = `Select a franchise account (${state.accounts.length})`;

        const params = new URLSearchParams(window.location.search);
        let remembered = "";
        try { remembered = sessionStorage.getItem(LAST_ACCOUNT_KEY) || ""; } catch (_) { /* private mode */ }
        const wanted = params.get("franchiseeId") || params.get("value1") || remembered;
        const preset = state.accounts.find((account) => account.id === wanted)
            || (state.accounts.length === 1 ? state.accounts[0] : null);
        if (preset) {
            state.account = preset;
            dom.pickerInput.value = preset.label;
            await loadSheet();
        } else {
            setMessage("pick");
        }
    }

    /**
     * Loads the price sheet of the selected account. With `reconcile` (after a
     * save) the rows are replaced quietly and every row that was sent but is
     * not stored keeps the typed rate with the reason it failed.
     */
    async function loadSheet({ reconcile = null } = {}) {
        const account = state.account;
        if (!account) return false;
        const token = ++state.loadToken;
        if (!reconcile) {
            state.rows = [];
            state.rowByKey = new Map();
            state.view = [];
            state.selected.clear();
            dom.rows.innerHTML = "";
            dom.table.hidden = true;
            dom.more.hidden = true;
            dom.tools.hidden = true;
            dom.foot.hidden = true;
            dom.stats.hidden = true;
            dom.reload.hidden = true;
            setMessage("loading");
        }
        try {
            const { response, body } = await requestJson(`${API}/franchise-pricing?franchiseeId=${encodeURIComponent(account.id)}`);
            if (!response.ok || !body.success) throw failureOf(response, body, "prices");
            if (token !== state.loadToken || state.destroyed) return false;
            applySheet(body.data || {}, reconcile);
            return true;
        } catch (error) {
            if (token !== state.loadToken || state.destroyed) return false;
            if (reconcile) throw error;
            setMessage("error", error.message || "Could not load prices.", error.title || (navigator.onLine === false ? "You are offline" : "Could not load prices"));
            dom.state.dataset.retry = "sheet";
            return false;
        }
    }

    /** Why a lab sheet is empty, from the server's catalog counts. */
    function explainEmptyLab(counts) {
        if (!counts || typeof counts !== "object") return null;
        const n = (type, key) => Number(counts[type]?.[key]) || 0;
        const sum = (key) => n("test", key) + n("panel", key) + n("package", key);
        const list = (key) => `${n("test", key)} tests, ${n("panel", key)} panels, ${n("package", key)} packages`;
        const misplaced = sum("labIdAsText") + sum("adminIdAsLab");
        if (misplaced) {
            return {
                title: "This lab's items are saved under an old lab id",
                text: `${misplaced.toLocaleString("en-IN")} items of this lab are stored with an old lab id, so pricing and bookings cannot see them. They need a one-time data fix that links them to this lab.`,
            };
        }
        if (sum("createdByAdmin")) {
            return {
                title: "Your items are saved under another lab id",
                text: `Your account created ${list("createdByAdmin")} that are stored under another lab id, so this lab cannot use them. They need a one-time data fix that links them to this lab.`,
            };
        }
        return null;
    }

    function applySheet(data, reconcile) {
        state.viewer = { isLabSide: Boolean(data.viewer?.isLabSide), role: data.viewer?.role || "" };
        const upline = state.viewer.isLabSide
            ? (Array.isArray(data.franchisee?.upline) ? data.franchisee.upline : [data.franchisee?.parent].filter(Boolean))
            : [];
        state.upline = upline.filter((account) => account && account.id)
            .map((account) => ({ id: String(account.id), name: personName(account), role: account.role || "" }));
        state.parent = state.upline[0] || null;
        const rows = (Array.isArray(data.items) ? data.items : []).map(makeRow);
        if (reconcile) {
            rows.forEach((row) => {
                if (!reconcile.sent.has(row.key)) return;
                const sentRate = reconcile.sent.get(row.key);
                if (same(row.orig, sentRate)) return;
                setRate(row, sentRate);
                row.saveError = reconcile.reasons.get(row.id) || reconcile.fatal || "Not saved. Try again.";
            });
        }
        state.rows = rows;
        state.rowByKey = new Map(rows.map((row) => [row.key, row]));
        if (reconcile) {
            state.selected = new Set([...state.selected].filter((key) => state.rowByKey.has(key)));
        } else {
            state.selected.clear();
        }

        dom.table.classList.toggle("is-franchise", !state.viewer.isLabSide);
        dom.table.classList.toggle("has-parent", Boolean(state.parent));
        if (state.parent) {
            dom.keepHead.textContent = state.parent.name.length <= 16 ? `${state.parent.name} earns` : "Parent earns";
            dom.keepHead.title = `What ${state.parent.name} earns per booking of this account: this rate minus the rate of ${state.parent.name}`;
        }
        dom.baseHead.textContent = state.viewer.isLabSide ? "Your price" : "Lab price";
        dom.baseHead.title = state.viewer.isLabSide
            ? "The item's own price in your Test Database: commission is added on top of it"
            : "The lab's price for patients (Test Database price)";
        dom.pctHead.title = state.viewer.isLabSide
            ? "Your commission: % added on top of your price. ₹1300 + 2% = ₹1326"
            : "Your commission: % added on top of your cost";
        dom.earnHead.title = state.viewer.isLabSide
            ? "What you earn per booking: what the lab keeps minus your price"
            : "What you earn per booking: their rate minus your cost";

        // nothing to price: no empty toolbar and footer around the message
        dom.tools.hidden = !rows.length;
        dom.foot.hidden = !rows.length;
        dom.reload.hidden = false;
        renderStats();
        if (!rows.length) {
            state.view = [];
            dom.rows.innerHTML = "";
            dom.table.hidden = true;
            dom.more.hidden = true;
            const why = state.viewer.isLabSide ? explainEmptyLab(data.diagnostics) : null;
            setMessage("no-items", why?.text, why?.title);
            updateChrome();
            return;
        }
        setMessage(null);
        if (reconcile) {
            const top = dom.grid.scrollTop;
            state.view = state.rows.filter(matches).sort(compareRows);
            renderRows();
            dom.grid.scrollTop = top;
        } else {
            applyView();
        }
    }

    /* ---------------- editing ---------------- */
    function onPctInput(input, row) {
        const raw = input.value.replace(",", ".").trim();
        const patternOk = PCT_RE.test(raw);
        if (!patternOk || (raw !== "" && raw !== "." && Number(raw) > MAX_PCT + 1e-9)) {
            rejectInput(input, row.pctText, patternOk ? pctLimitHint() : "Numbers only, up to 2 decimals");
            return;
        }
        row.saveError = "";
        if (raw === "" || raw === ".") {
            setRate(row, row.orig, raw); // an empty box changes nothing
        } else {
            setRate(row, rateFor(row, Number(raw)), raw);
        }
        paintRow(row, input);
        updateChrome();
    }

    function onRateInput(input, row) {
        const raw = input.value.replace(",", ".").trim();
        if (!RATE_RE.test(raw) || (raw !== "" && raw !== "." && Number(raw) > MAX_PRICE)) {
            rejectInput(input, row.rateText, `Numbers only, up to 2 decimals and ${money(MAX_PRICE)}`);
            return;
        }
        row.saveError = "";
        if (raw === "" || raw === ".") {
            row.rate = row.orig; // an empty box changes nothing
            row.pctText = pctTextFor(row, row.orig);
        } else {
            row.rate = round2(Number(raw));
            row.pctText = pctTextFor(row, row.rate);
        }
        row.rateText = raw;
        paintRow(row, input);
        updateChrome();
    }

    function revertRow(row) {
        setRate(row, row.orig);
        row.saveError = "";
        paintRow(row);
        updateChrome();
    }

    function focusSibling(input, direction) {
        const role = input.dataset.role;
        let tr = input.closest("tr");
        while (tr) {
            let nextTr = direction > 0 ? tr.nextElementSibling : tr.previousElementSibling;
            if (!nextTr && direction > 0 && state.rendered < state.view.length) {
                appendBatch();
                nextTr = tr.nextElementSibling;
            }
            tr = nextTr;
            const next = tr?.querySelector(`input[data-role="${role}"]:not(:disabled)`);
            if (next) {
                next.focus();
                next.select();
                return;
            }
        }
    }

    dom.rows.addEventListener("input", (event) => {
        const input = event.target;
        const row = state.rowByKey.get(input.closest("tr")?.dataset.key);
        if (!row) return;
        if (input.dataset.role === "pct") onPctInput(input, row);
        else if (input.dataset.role === "rate") onRateInput(input, row);
    });

    dom.rows.addEventListener("change", (event) => {
        const input = event.target;
        if (input.dataset.role !== "check") return;
        const row = state.rowByKey.get(input.closest("tr")?.dataset.key);
        if (!row) return;
        if (input.checked) state.selected.add(row.key);
        else state.selected.delete(row.key);
        input.closest("tr").classList.toggle("is-selected", input.checked);
        updateChrome();
    });

    dom.rows.addEventListener("click", (event) => {
        const button = event.target.closest('[data-role="revert"]');
        if (!button) return;
        const row = state.rowByKey.get(button.closest("tr")?.dataset.key);
        if (row) revertRow(row);
    });

    dom.rows.addEventListener("focusin", (event) => {
        const input = event.target;
        if (input.dataset.role !== "pct" && input.dataset.role !== "rate") return;
        const row = state.rowByKey.get(input.closest("tr")?.dataset.key);
        if (!row) return;
        state.focusSnapshot = { row, saved: snapshotRows([row]) };
        // a value saved outside today's limits is replaced, not appended to
        if (input.value.startsWith("-")) input.select();
    });

    dom.rows.addEventListener("focusout", (event) => {
        const input = event.target;
        if (input.dataset.role !== "pct" && input.dataset.role !== "rate") return;
        const row = state.rowByKey.get(input.closest("tr")?.dataset.key);
        if (!row) return;
        // show both boxes the way they are stored
        row.rateText = plain(row.rate);
        row.pctText = pctTextFor(row, row.rate);
        paintRow(row);
        hideTip();
    });

    dom.rows.addEventListener("keydown", (event) => {
        const input = event.target;
        if (input.dataset.role !== "pct" && input.dataset.role !== "rate") return;
        if (event.key === "Enter" || event.key === "ArrowDown") {
            event.preventDefault();
            focusSibling(input, 1);
        } else if (event.key === "ArrowUp") {
            event.preventDefault();
            focusSibling(input, -1);
        } else if (event.key === "Escape" && state.focusSnapshot) {
            const { row, saved } = state.focusSnapshot;
            if (input.closest("tr")?.dataset.key !== row.key) return;
            event.preventDefault();
            restoreRows(saved);
            input.select();
        }
    });

    /* ---------------- toolbar ---------------- */
    let searchTimer = 0;
    dom.search.addEventListener("input", () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            state.filter.terms = dom.search.value.toLowerCase().split(/\s+/).filter(Boolean);
            applyView();
        }, 120);
    });

    dom.types.addEventListener("click", (event) => {
        const button = event.target.closest("button[data-type]");
        if (!button) return;
        state.filter.type = button.dataset.type;
        dom.types.querySelectorAll("button[data-type]").forEach((node) => node.classList.toggle("is-active", node === button));
        applyView();
    });

    function setStatusFilter(value) {
        state.filter.status = value;
        dom.status.value = value;
        applyView();
    }
    dom.status.addEventListener("change", () => setStatusFilter(dom.status.value));

    function clearFilters() {
        state.filter = { terms: [], type: "", status: "" };
        dom.search.value = "";
        dom.status.value = "";
        dom.types.querySelectorAll("button[data-type]").forEach((node) => node.classList.toggle("is-active", node.dataset.type === ""));
        applyView();
    }

    dom.table.querySelector("thead").addEventListener("click", (event) => {
        const th = event.target.closest("th[data-sort]");
        if (!th) return;
        const key = th.dataset.sort;
        // asc → desc → original order
        if (state.sort.key !== key) state.sort = { key, dir: 1 };
        else if (state.sort.dir === 1) state.sort = { key, dir: -1 };
        else state.sort = { key: "", dir: 1 };
        dom.table.querySelectorAll("th[data-sort]").forEach((node) => {
            const active = node.dataset.sort === state.sort.key;
            node.classList.toggle("is-sorted", active);
            const icon = node.querySelector(".ap-sort");
            if (icon) icon.className = `fa-solid ${active ? (state.sort.dir === 1 ? "fa-sort-up" : "fa-sort-down") : "fa-sort"} ap-sort`;
        });
        applyView();
    });

    dom.checkAll.addEventListener("change", () => {
        if (dom.checkAll.checked) state.view.forEach((row) => state.selected.add(row.key));
        else state.view.forEach((row) => state.selected.delete(row.key));
        repaintRendered();
        updateChrome();
    });

    dom.clearSelection.addEventListener("click", () => {
        state.selected.clear();
        repaintRendered();
        updateChrome();
    });

    let bulkText = "";
    dom.bulkPct.addEventListener("input", () => {
        const raw = dom.bulkPct.value.replace(",", ".").trim();
        const patternOk = PCT_RE.test(raw);
        if (!patternOk || (raw !== "" && raw !== "." && Number(raw) > MAX_PCT)) {
            rejectInput(dom.bulkPct, bulkText, patternOk ? pctLimitHint() : "Numbers only, up to 2 decimals");
            return;
        }
        bulkText = raw;
    });
    dom.bulkPct.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
            event.preventDefault();
            applyBulk();
        }
    });
    dom.bulkApply.addEventListener("click", applyBulk);

    function applyBulk() {
        const raw = dom.bulkPct.value.trim();
        if (raw === "" || raw === ".") {
            showTip(dom.bulkPct, "Enter a commission %");
            dom.bulkPct.focus();
            return;
        }
        const pct = Number(raw);
        const targets = state.selected.size ? state.rows.filter((row) => state.selected.has(row.key)) : state.view.slice();
        if (!targets.length) return;
        const before = snapshotRows(targets);
        let applied = 0;
        let skipped = 0;
        targets.forEach((row) => {
            if (!pctEnabled(row)) {
                skipped += 1;
                return;
            }
            setRate(row, rateFor(row, pct), String(pct));
            row.saveError = "";
            applied += 1;
        });
        repaintRendered();
        updateChrome();
        const parts = [`${pct}% added on ${count(applied, "item")}`];
        if (skipped) parts.push(`${skipped} skipped: ${state.viewer.isLabSide ? "no price in Test Database" : "no cost"}`);
        parts.push("not saved yet");
        toast(parts.join(" · "), { action: "Undo", onAction: () => restoreRows(before), ms: 8000 });
    }

    /* ---------------- save / discard ---------------- */
    dom.discard.addEventListener("click", () => {
        const dirty = state.rows.filter((row) => isDirty(row) || row.saveError);
        if (!dirty.length) return;
        const before = snapshotRows(dirty);
        dirty.forEach((row) => {
            setRate(row, row.orig);
            row.saveError = "";
        });
        repaintRendered();
        updateChrome();
        toast(`Discarded ${count(dirty.length, "change")}.`, { action: "Undo", onAction: () => restoreRows(before), ms: 8000 });
    });

    dom.save.addEventListener("click", save);

    async function save() {
        if (state.saving || !state.account) return;
        const dirty = state.rows.filter(isDirty);
        if (!dirty.length) return;
        const invalid = dirty.filter(issueOf);
        if (invalid.length) {
            toast(`Fix ${count(invalid.length, "highlighted price")} before saving.`, { error: true, action: "Show", onAction: () => setStatusFilter("issues") });
            return;
        }
        if (document.activeElement && root.contains(document.activeElement)) document.activeElement.blur();

        const account = state.account;
        state.saving = true;
        updateChrome();

        const items = dirty.map((row) => ({
            type: row.type,
            testId: row.id,
            price: row.rate,
            commissionRate: Math.min(100, Math.max(0, pctFor(row, row.rate) ?? 0)),
            franchiseeId: account.id,
        }));
        const sent = new Map(dirty.map((row) => [row.key, row.rate]));
        const reasons = new Map();
        let fatal = "";
        try {
            for (let start = 0; start < items.length; start += SAVE_CHUNK) {
                const { response, body } = await requestJson(`${API}/assign-prices`, {
                    method: "PUT",
                    body: JSON.stringify({ items: items.slice(start, start + SAVE_CHUNK) }),
                });
                if (!response.ok) {
                    fatal = body.message || `Save failed (${response.status}).`;
                    break;
                }
                (body.failedItems || []).forEach((failure) => reasons.set(String(failure.testId), String(failure.reason || "Not saved")));
            }
        } catch (_) {
            fatal = "Network error: the save was not confirmed.";
        }
        if (state.destroyed) return;

        // read back what is stored, so the page shows the truth
        let reloaded = false;
        try {
            reloaded = await loadSheet({ reconcile: { sent, reasons, fatal } });
        } catch (_) {
            reloaded = false;
        }
        if (!reloaded && state.account === account) {
            dirty.forEach((row) => {
                const reason = reasons.get(row.id) || fatal;
                if (reason) row.saveError = reason;
                else row.orig = row.rate;
            });
            renderStats();
            repaintRendered();
        }
        state.saving = false;
        updateChrome();

        const notSaved = state.rows.filter((row) => row.saveError).length;
        if (notSaved) {
            const savedCount = Math.max(0, dirty.length - notSaved);
            toast(`${savedCount ? `${count(savedCount, "price")} saved · ` : ""}${count(notSaved, "price")} not saved${fatal ? `: ${fatal}` : ""}`, {
                error: true,
                action: "Show",
                onAction: () => setStatusFilter("issues"),
                ms: 9000,
            });
        } else {
            toast(`Saved ${count(dirty.length, "price")} for ${account.name}.`);
        }
    }

    /* ---------------- misc ---------------- */
    dom.reload.addEventListener("click", () => {
        const pending = state.rows.filter(isDirty).length;
        if (pending && !window.confirm(`Reload and discard ${count(pending, "unsaved change")}?`)) return;
        loadSheet();
    });

    dom.moreBtn.addEventListener("click", appendBatch);

    root.addEventListener("click", (event) => {
        if (event.target.closest('[data-role="show-issues"]')) setStatusFilter("issues");
        else if (event.target.closest('[data-role="clear-filters"]')) clearFilters();
        else if (event.target.closest('[data-role="retry"]')) {
            if (dom.state.dataset.retry === "sheet") loadSheet();
            else loadAccounts();
        }
    });

    // Ctrl+S saves; leaving the browser tab with unsaved prices asks first.
    // Both remove themselves once this page is gone (the franchise portals
    // have no page teardown hook).
    function onKeyDown(event) {
        if (!root.isConnected) {
            detachGlobal();
            return;
        }
        if ((event.ctrlKey || event.metaKey) && !event.altKey && String(event.key).toLowerCase() === "s" && state.rows.length) {
            event.preventDefault();
            save();
        }
    }
    function onBeforeUnload(event) {
        if (!root.isConnected) {
            detachGlobal();
            return;
        }
        if (state.rows.some(isDirty)) {
            event.preventDefault();
            event.returnValue = "";
        }
    }
    function detachGlobal() {
        document.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("beforeunload", onBeforeUnload);
    }
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("beforeunload", onBeforeUnload);

    window.cleanupCurrentPage = () => {
        state.destroyed = true;
        state.loadToken += 1;
        clearTimeout(tipTimer);
        clearTimeout(toastTimer);
        clearTimeout(searchTimer);
        if (moreObserver) moreObserver.disconnect();
        detachGlobal();
    };

    // The shell waits for the first data; never hold page switching for long.
    window.subpageReady = Promise.race([
        loadAccounts().catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 2500)),
    ]);
})();

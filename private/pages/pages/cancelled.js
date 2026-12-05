/* ==========================================================================
   Cancelled Bookings — restore or delete cancelled bookings before their
   auto-delete timer ends. API: /api/v1/user/bookings/{cancelled,restore,
   delete-permanently}; dialogs: /js/bookingCancellation.js (shared with All Cases).
   ========================================================================== */
(function initializeCancelledBookingsPage() {
    // The shell builds the page in a hidden staging box while the old copy (or a
    // refresh snapshot) is still on screen: bind to the copy being built.
    const root = (() => {
        const pages = Array.from(document.querySelectorAll("#cxPage"));
        return (
            pages.find((p) => p.closest('[data-staging-content-box="true"]')) ||
            pages.find((p) => !p.closest('[data-lf-snapshot="true"]')) ||
            pages[0] ||
            null
        );
    })();
    if (!root) return;

    const API = `${window.BASE_URL || window.location.origin}/api/v1/user`;
    const MODULE_URL = "/js/bookingCancellation.js?v=20261205";
    const LIMIT = 50;
    const $ = (sel) => root.querySelector(sel);
    const cx = (name) => root.querySelector(`[data-cx="${name}"]`);
    const currentUser = typeof user !== "undefined" ? user : window.user;
    const isOneLayer = currentUser?.tenantId?.modelType === "1layer";

    const state = {
        page: 1,
        total: 0,
        expiring: "",
        bookings: [],
        selected: new Map(), // bookingId -> booking
        clockOffset: 0,      // server time - client time
        destroyed: false,
    };

    /* ---------------- helpers ---------------- */
    const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const inr = (n) => `₹${(Number(n) || 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
    const fmt = (d) => new Date(d).toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
    const now = () => Date.now() + state.clockOffset;

    function remaining(purgeAt) {
        const ms = new Date(purgeAt).getTime() - now();
        if (ms <= 0) return { text: "Deleting now", ms: 0 };
        const minutes = Math.floor(ms / 60000);
        const days = Math.floor(minutes / 1440);
        const hours = Math.floor((minutes % 1440) / 60);
        const mins = minutes % 60;
        const text = days > 0 ? `${days}d ${hours}h left` : hours > 0 ? `${hours}h ${mins}m left` : `${Math.max(1, mins)}m left`;
        return { text, ms };
    }

    function loadDialogs() {
        if (window.LabflowBookingCancel) return Promise.resolve(window.LabflowBookingCancel);
        if (!window.__lbcModulePromise) {
            window.__lbcModulePromise = new Promise((resolve, reject) => {
                const script = document.createElement("script");
                script.src = MODULE_URL;
                script.async = true;
                script.onload = () => (window.LabflowBookingCancel ? resolve(window.LabflowBookingCancel) : reject(new Error("Dialog failed to start.")));
                script.onerror = () => {
                    window.__lbcModulePromise = null;
                    reject(new Error("Could not load the dialog. Check your connection and try again."));
                };
                document.head.appendChild(script);
            });
        }
        return window.__lbcModulePromise;
    }

    /* ---------------- data ---------------- */
    function readFilters() {
        const form = cx("filters");
        const value = (name) => (form.elements[name]?.value || "").trim();
        const filters = {
            regNo: value("regNo"),
            patientName: value("patientName"),
            patientPhone: value("patientPhone"),
            barcode: value("barcode"),
            reason: value("reason"),
            expiring: state.expiring,
        };
        if (isOneLayer) filters.doctorName = value("party");
        else filters.franchisee = value("party");
        return filters;
    }

    async function load(page = state.page) {
        state.page = page;
        const tbody = cx("tbody");
        tbody.innerHTML = `<tr class="cx-state"><td colspan="8"><i class="fa-solid fa-spinner fa-spin"></i>Loading cancelled bookings…</td></tr>`;
        try {
            const response = await fetch(`${API}/bookings/cancelled?page=${page}&limit=${LIMIT}`, {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(readFilters()),
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok || data.success === false) {
                throw new Error(data.message || (response.status === 403 ? "You don't have permission to manage bookings." : `Could not load (${response.status}).`));
            }
            if (state.destroyed) return;
            state.clockOffset = data.serverNow ? new Date(data.serverNow).getTime() - Date.now() : 0;
            state.total = data.total || 0;
            state.bookings = data.bookings || [];
            Object.entries(data.stats || {}).forEach(([key, val]) => {
                const el = root.querySelector(`[data-stat="${key}"]`);
                if (el) el.textContent = Number(val || 0).toLocaleString("en-IN");
            });
            render();
        } catch (error) {
            if (state.destroyed) return;
            tbody.innerHTML = `<tr class="cx-state"><td colspan="8"><i class="fa-solid fa-circle-exclamation" style="color:#dc2626"></i>${esc(error.message)}</td></tr>`;
        }
    }

    /* ---------------- rendering ---------------- */
    function countdownCell(b) {
        const left = remaining(b.purgeAt);
        const soon = left.ms < 24 * 3600 * 1000;
        const week = !soon && left.ms < 7 * 24 * 3600 * 1000;
        const span = Math.max(1, new Date(b.purgeAt).getTime() - new Date(b.cancelledAt).getTime());
        const pct = Math.max(0, Math.min(100, (left.ms / span) * 100));
        const tone = soon ? "is-soon" : week ? "is-week" : "";
        return `
            <div class="cx-left ${tone}" data-left="${esc(b.bookingId)}"><i class="fa-regular fa-clock"></i> ${esc(left.text)}</div>
            ${b.legacy ? "" : `<div class="cx-bar"><i class="${tone}" style="width:${pct.toFixed(1)}%"></i></div>`}
            <div class="cx-muted" title="Deleted automatically with all its data">on ${esc(fmt(b.purgeAt))}</div>
            ${b.legacy ? '<span class="cx-legacy" title="Cancelled before the restore timer existed: deleted one month after booking, cannot be restored">Old cancellation</span>' : ""}`;
    }

    function render() {
        const tbody = cx("tbody");
        const pages = Math.max(1, Math.ceil(state.total / LIMIT));
        const from = state.total ? (state.page - 1) * LIMIT + 1 : 0;
        const to = Math.min(state.total, state.page * LIMIT);
        cx("pager-text").textContent = state.total ? `Showing ${from}–${to} of ${state.total.toLocaleString("en-IN")} · Page ${state.page} of ${pages}` : "";
        cx("prev").disabled = state.page <= 1;
        cx("next").disabled = state.page >= pages;
        root.querySelectorAll(".cx-stat[data-expiring]").forEach((btn) => btn.classList.toggle("is-active", btn.dataset.expiring === state.expiring));

        if (!state.bookings.length) {
            const filtered = Object.values(readFilters()).some(Boolean);
            tbody.innerHTML = `<tr class="cx-state"><td colspan="8"><i class="fa-solid ${filtered ? "fa-filter-circle-xmark" : "fa-box-open"}"></i>${filtered ? "No cancelled bookings match these filters." : "No cancelled bookings. Cancel a booking from All Cases (⋮ menu) and it appears here."}</td></tr>`;
            syncSelection();
            return;
        }

        tbody.innerHTML = state.bookings.map((b) => {
            const selected = state.selected.has(b.bookingId);
            const tests = b.tests || [];
            const party = isOneLayer ? b.doctorName : b.franchisee;
            return `
                <tr data-id="${esc(b.bookingId)}" class="${selected ? "is-selected" : ""}">
                    <td><input type="checkbox" data-cx-check ${selected ? "checked" : ""} aria-label="Select booking ${esc(b.bookingId)}"></td>
                    <td>
                        <div class="cx-reg">#${esc(b.bookingId)}</div>
                        <div class="cx-muted">Booked ${esc(fmt(b.bookedAt))}</div>
                        ${b.previousStatus ? `<div class="cx-muted">Was: ${esc(b.previousStatus)}${b.reportReady ? " · report ready" : ""}</div>` : ""}
                    </td>
                    <td>
                        <div style="font-weight:700">${esc(b.patientName || "")}</div>
                        <div class="cx-muted">${esc([b.age && `${b.age} yrs`, b.gender, b.patientPhone].filter(Boolean).join(" · "))}</div>
                        ${party ? `<div class="cx-muted">${isOneLayer ? "Dr." : "By"} ${esc(party)}</div>` : ""}
                    </td>
                    <td class="cx-tests">${tests.slice(0, 4).map((t) => `<span>${esc(t)}</span>`).join("")}${tests.length > 4 ? `<span>+${tests.length - 4}</span>` : ""}</td>
                    <td>
                        <div class="cx-amount">${inr(b.total)}</div>
                        ${b.refundAmount > 0 ? `<div class="cx-muted" style="color:#047857">${inr(b.refundAmount)} refunded</div>` : ""}
                    </td>
                    <td>
                        <div>${esc(fmt(b.cancelledAt))}</div>
                        ${b.cancelledBy ? `<div class="cx-muted">by ${esc(b.cancelledBy)}</div>` : ""}
                        ${b.reason ? `<span class="cx-reason" title="${esc(b.reason)}">${esc(b.reason.length > 60 ? `${b.reason.slice(0, 60)}…` : b.reason)}</span>` : ""}
                    </td>
                    <td class="cx-countdown">${countdownCell(b)}</td>
                    <td>
                        <div class="cx-actions">
                            <button type="button" class="cx-btn cx-btn--sm cx-btn--restore" data-cx-act="restore" ${b.canRestore ? "" : "disabled"} title="${b.canRestore ? "Restore to All Cases" : b.legacy ? "Cancelled before restore was supported" : "Restore window has ended"}"><i class="fa-solid fa-rotate-left"></i> Restore</button>
                            <button type="button" class="cx-btn cx-btn--sm cx-btn--delete" data-cx-act="delete" title="Delete now with all its data"><i class="fa-solid fa-trash-can"></i></button>
                        </div>
                    </td>
                </tr>`;
        }).join("");
        syncSelection();
    }

    function syncSelection() {
        const count = state.selected.size;
        cx("bulk").hidden = count === 0;
        cx("bulk-count").textContent = `${count} selected`;
        const restorable = [...state.selected.values()].filter((b) => b.canRestore).length;
        cx("bulk-restore").disabled = restorable === 0;
        cx("bulk-restore").innerHTML = `<i class="fa-solid fa-rotate-left"></i> Restore ${restorable && restorable !== count ? `${restorable} restorable` : "selected"}`;
        const ids = state.bookings.map((b) => b.bookingId);
        const onPage = ids.filter((id) => state.selected.has(id)).length;
        const all = cx("select-all");
        all.checked = ids.length > 0 && onPage === ids.length;
        all.indeterminate = onPage > 0 && onPage < ids.length;
    }

    // Live countdown without re-rendering the table.
    const ticker = setInterval(() => {
        if (state.destroyed || !document.body.contains(root)) {
            clearInterval(ticker);
            return;
        }
        state.bookings.forEach((b) => {
            const el = root.querySelector(`[data-left="${CSS.escape(b.bookingId)}"]`);
            if (el) el.lastChild.textContent = ` ${remaining(b.purgeAt).text}`;
        });
    }, 30000);

    /* ---------------- actions ---------------- */
    const afterChange = ({ results = [] } = {}) => {
        results.filter((r) => r.ok).forEach((r) => state.selected.delete(r.bookingId));
        load(state.page);
    };

    async function restore(bookings) {
        try {
            (await loadDialogs()).restore({ bookings, onDone: afterChange });
        } catch (error) {
            window.alert(error.message);
        }
    }

    async function remove(bookings) {
        try {
            (await loadDialogs()).deleteCancelled({ bookings, onDone: afterChange });
        } catch (error) {
            window.alert(error.message);
        }
    }

    root.addEventListener("click", (event) => {
        const act = event.target.closest("[data-cx-act]");
        if (act) {
            const id = act.closest("tr")?.dataset.id;
            const booking = state.bookings.find((b) => b.bookingId === id);
            if (!booking) return;
            if (act.dataset.cxAct === "restore") restore([booking]);
            else if (act.dataset.cxAct === "delete") remove([booking]);
            return;
        }
        const named = event.target.closest("[data-cx]");
        const stat = event.target.closest(".cx-stat[data-expiring]");
        if (stat) {
            state.expiring = stat.dataset.expiring;
            load(1);
            return;
        }
        if (!named) return;
        switch (named.dataset.cx) {
            case "refresh": load(state.page); break;
            case "clear":
                cx("filters").reset();
                state.expiring = "";
                load(1);
                break;
            case "prev": load(Math.max(1, state.page - 1)); break;
            case "next": load(state.page + 1); break;
            case "bulk-clear": state.selected.clear(); render(); break;
            case "bulk-restore": restore([...state.selected.values()].filter((b) => b.canRestore)); break;
            case "bulk-delete": remove([...state.selected.values()]); break;
            default: break;
        }
    });

    root.addEventListener("change", (event) => {
        if (event.target.matches("[data-cx-check]")) {
            const id = event.target.closest("tr")?.dataset.id;
            const booking = state.bookings.find((b) => b.bookingId === id);
            if (!booking) return;
            if (event.target.checked) state.selected.set(id, booking);
            else state.selected.delete(id);
            event.target.closest("tr").classList.toggle("is-selected", event.target.checked);
            syncSelection();
        } else if (event.target.matches('[data-cx="select-all"]')) {
            state.bookings.forEach((b) => {
                if (event.target.checked) state.selected.set(b.bookingId, b);
                else state.selected.delete(b.bookingId);
            });
            render();
        }
    });

    cx("filters").addEventListener("submit", (event) => {
        event.preventDefault();
        load(1);
    });

    const partyLabel = cx("party-label");
    if (partyLabel) partyLabel.textContent = isOneLayer ? "Doctor" : "Franchisee";

    window.cleanupCurrentPage = () => {
        state.destroyed = true;
        clearInterval(ticker);
    };

    loadDialogs().catch(() => {}); // warm up so the first click opens instantly
    window.subpageReady = load(1);
})();

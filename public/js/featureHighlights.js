/**
 * "New" highlights for features in the admin sidebar.
 *
 * What a user sees while a feature is new:
 * - a green "New" pill next to its menu item (the whole period);
 * - a soft pulse on the menu icon until the user opens the feature once;
 * - a dot on the sidebar button while the sidebar is closed and the
 *   feature has not been opened yet;
 * - once, a small tip next to the menu item (desktop only).
 *
 * Each entry shows for `days` days from the first time that user sees it on
 * that device, and never after `lastDay`. After that nothing is added to the
 * page and the saved state is removed: the sidebar is exactly as before.
 * Users who cannot open the menu item (permissions) never see anything.
 * `premium: true` uses the gold premium look and adds no "New" pill.
 * `permission` names the staff permission the feature needs.
 *
 * To announce another feature, add an entry to FEATURES.
 */
(function () {
    "use strict";

    const FEATURES = [
        {
            id: "radiology-2026-12",
            page: "radiology",
            openedOn: ["radiology", "radiologyReport"],
            days: 14,
            lastDay: "2027-02-15",
            tip: {
                title: "X-Ray & USG reporting is here",
                text: "Ready templates with one-click normal text, automatic pregnancy calculations, PCPNDT Form F and WhatsApp sending, all in one place.",
                action: "Open Radiology",
            },
        },
        {
            // Not a new feature but an overlooked one: its menu item carries a
            // permanent PRO badge, so no "New" pill is added next to it.
            id: "machine-connector-2026-12",
            page: "machineConnector",
            premium: true,
            permission: "canManageTest", // the page's API needs it for staff
            days: 14,
            lastDay: "2027-02-15",
            tip: {
                badge: "PRO",
                eyebrow: "LabFlow Premium",
                title: "Connect your lab machines",
                text: "Analyzer results come straight into LabFlow by barcode and fill the report in one click. No typing, no copying mistakes.",
                action: "Open Machine Connector",
            },
        },
    ];

    // admin.js keeps this key when it clears localStorage at logout.
    const STORE_KEY = "lf.newFeatures";
    const DAY_MS = 24 * 60 * 60 * 1000;
    const DESKTOP_MIN_WIDTH = 1025; // the sidebar is a drawer at 1024px and below
    const TIP_DELAY_MS = 1400;

    let started = false;
    let store = null;
    let mine = null;
    const pendingOpened = [];
    const active = []; // { feature, link, rec }
    let tip = null; // { el, entry, cleanup }

    const lastMoment = (feature) => {
        const end = new Date(`${feature.lastDay}T23:59:59`);
        return Number.isNaN(end.getTime()) ? 0 : end.getTime();
    };

    function readStore() {
        try {
            const raw = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
            if (raw && typeof raw === "object" && raw.users && typeof raw.users === "object") return raw;
        } catch { /* unreadable: start over */ }
        return { v: 1, users: {} };
    }

    function saveStore() {
        try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch { /* storage full or blocked */ }
    }

    const isPermitted = (link) =>
        link.closest("li")?.dataset.permissionHidden !== "true"
        && link.closest(".subItem")?.dataset.permissionHidden !== "true";

    const opensFeature = (feature, page) => page === feature.page || (feature.openedOn || []).includes(page);

    function init({ userKey, can = () => true } = {}) {
        if (started) return;
        started = true;

        const now = Date.now();
        const live = FEATURES.filter((feature) => now <= lastMoment(feature));
        if (!live.length) {
            try { localStorage.removeItem(STORE_KEY); } catch { /* blocked */ }
            return;
        }

        store = readStore();
        const liveIds = new Set(live.map((feature) => feature.id));
        for (const [uid, records] of Object.entries(store.users)) {
            for (const id of Object.keys(records || {})) if (!liveIds.has(id)) delete records[id];
            if (!records || !Object.keys(records).length) delete store.users[uid];
        }
        const uid = String(userKey || "anon");
        mine = store.users[uid] || (store.users[uid] = {});

        for (const feature of live) {
            const link = document.querySelector(`#left-navbar .nav-item[data-page="${feature.page}"]`);
            if (!link || !isPermitted(link)) continue;
            if (feature.permission && !can(feature.permission)) continue;
            const rec = mine[feature.id] || (mine[feature.id] = { first: now });
            if (now > rec.first + feature.days * DAY_MS) continue;
            active.push({ feature, link, rec });
        }
        if (!Object.keys(mine).length) delete store.users[uid];

        pendingOpened.splice(0).forEach((page) => markOpened(page, now));
        saveStore();
        if (!active.length) return;

        active.forEach(decorate);
        syncUnopened();

        const next = active.find((entry) => !entry.rec.opened && !entry.rec.tip && entry.feature.tip);
        if (next) setTimeout(() => showTip(next), TIP_DELAY_MS);
    }

    function decorate(entry) {
        const { feature, link, rec } = entry;
        if (!feature.premium && !link.querySelector(".lf-nf-pill")) {
            const pill = document.createElement("span");
            pill.className = "lf-nf-pill";
            pill.textContent = "New";
            (link.querySelector(".contar") || link).appendChild(pill);
        }
        link.classList.toggle("lf-nf-fresh", !rec.opened);
        parentToggleOf(link)?.classList.toggle("lf-nf-parent", !rec.opened);
    }

    /** The menu row that opens the collapsed group holding `link`, if any. */
    function parentToggleOf(link) {
        const sub = link.closest(".subItem");
        const toggleLi = sub?.previousElementSibling;
        return toggleLi?.tagName === "LI" ? toggleLi.querySelector(".m_dash") : null;
    }

    function syncUnopened() {
        document.body.classList.toggle("lf-nf-unopened", active.some((entry) => !entry.rec.opened));
    }

    function markOpened(page, now = Date.now()) {
        let changed = false;
        for (const entry of active) {
            if (entry.rec.opened || !opensFeature(entry.feature, page)) continue;
            entry.rec.opened = now;
            entry.rec.tip = entry.rec.tip || now;
            changed = true;
            decorate(entry);
        }
        if (changed) {
            saveStore();
            syncUnopened();
        }
    }

    /** Called by the shell for every page it opens. */
    function noteOpened(page) {
        if (!page) return;
        if (!started) {
            pendingOpened.push(page);
            return;
        }
        closeTip();
        markOpened(page);
    }

    // ---------------------------------------------------------------- tip

    const sidebarEl = () => document.getElementById("left-navbar");

    function canShowTip(entry) {
        const sidebar = sidebarEl();
        return window.innerWidth >= DESKTOP_MIN_WIDTH
            && sidebar && !sidebar.classList.contains("hidden")
            && !document.body.classList.contains("lf-sidebar-collapsed")
            && entry.link.getClientRects().length > 0
            && !document.querySelector(".modal.show, .lf-nf-tip");
    }

    function showTip(entry) {
        if (tip || entry.rec.opened || entry.rec.tip || !canShowTip(entry)) return;
        const { feature, link } = entry;

        link.scrollIntoView({ block: "nearest" });

        const el = document.createElement("div");
        el.className = feature.premium ? "lf-nf-tip lf-nf-tip--premium" : "lf-nf-tip";
        el.setAttribute("role", "dialog");
        el.setAttribute("aria-labelledby", "lfNfTipTitle");
        el.setAttribute("aria-describedby", "lfNfTipText");
        el.innerHTML = `
            <span class="lf-nf-tip__arrow" aria-hidden="true"></span>
            <button type="button" class="lf-nf-tip__close" data-nf="close" aria-label="Close"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
            <div class="lf-nf-tip__eyebrow"><span class="lf-nf-pill"></span><span class="lf-nf-tip__kicker"></span></div>
            <h3 class="lf-nf-tip__title" id="lfNfTipTitle"></h3>
            <p class="lf-nf-tip__text" id="lfNfTipText"></p>
            <div class="lf-nf-tip__actions">
                <button type="button" class="lf-nf-tip__primary" data-nf="open"></button>
                <button type="button" class="lf-nf-tip__later" data-nf="close">Later</button>
            </div>`;
        el.querySelector(".lf-nf-pill").textContent = feature.tip.badge || "New";
        el.querySelector(".lf-nf-tip__kicker").textContent = feature.tip.eyebrow || "Just added to LabFlow";
        el.querySelector(".lf-nf-tip__title").textContent = feature.tip.title;
        el.querySelector(".lf-nf-tip__text").textContent = feature.tip.text;
        el.querySelector('[data-nf="open"]').textContent = feature.tip.action || "Take a look";
        document.body.appendChild(el);

        const place = () => {
            if (!canShowTipWhileOpen(entry)) return closeTip();
            const row = link.getBoundingClientRect();
            const side = sidebarEl().getBoundingClientRect();
            const box = el.getBoundingClientRect();
            const rowMiddle = row.top + row.height / 2;
            const minTop = 12;
            const maxTop = Math.max(minTop, window.innerHeight - box.height - 12);
            const top = Math.min(maxTop, Math.max(minTop, rowMiddle - 30));
            el.style.left = `${Math.round(side.right + 14)}px`;
            el.style.top = `${Math.round(top)}px`;
            el.style.setProperty("--lf-nf-arrow-top", `${Math.round(Math.min(box.height - 22, Math.max(14, rowMiddle - top)))}px`);
        };

        const onClick = (event) => {
            const action = event.target.closest("[data-nf]")?.dataset.nf;
            if (!action) return;
            closeTip();
            if (action === "open") link.click();
        };
        const onOutside = (event) => {
            if (!el.contains(event.target)) closeTip();
        };
        const onKey = (event) => {
            if (event.key === "Escape") closeTip();
        };
        const onLayout = () => window.requestAnimationFrame(() => tip && place());
        const bodyWatch = new MutationObserver(onLayout);

        el.addEventListener("click", onClick);
        document.addEventListener("pointerdown", onOutside, true);
        document.addEventListener("keydown", onKey);
        window.addEventListener("resize", onLayout);
        document.addEventListener("scroll", onLayout, true);
        bodyWatch.observe(document.body, { attributes: true, attributeFilter: ["class"] });
        bodyWatch.observe(sidebarEl(), { attributes: true, attributeFilter: ["class"] });

        tip = {
            el,
            entry,
            cleanup() {
                el.removeEventListener("click", onClick);
                document.removeEventListener("pointerdown", onOutside, true);
                document.removeEventListener("keydown", onKey);
                window.removeEventListener("resize", onLayout);
                document.removeEventListener("scroll", onLayout, true);
                bodyWatch.disconnect();
                el.remove();
            },
        };

        place();
        el.classList.add("is-in");
        entry.rec.tip = Date.now();
        saveStore();
    }

    function canShowTipWhileOpen(entry) {
        const sidebar = sidebarEl();
        return window.innerWidth >= DESKTOP_MIN_WIDTH
            && sidebar && !sidebar.classList.contains("hidden")
            && !document.body.classList.contains("lf-sidebar-collapsed")
            && entry.link.getClientRects().length > 0;
    }

    function closeTip() {
        if (!tip) return;
        const current = tip;
        tip = null;
        current.cleanup();
    }

    window.LFFeatureHighlights = { init, noteOpened, STORE_KEY };
})();

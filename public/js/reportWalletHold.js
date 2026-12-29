/* ==========================================================================
   Report hold notice (negative booking wallet)
   --------------------------------------------------------------------------
   The server refuses every report of a booking whose booking wallet is below
   Rs 0: /get-pdf, /merge-pdfs, /ReportData (franchise), browser print and
   email answer HTTP 402 with code WALLET_NEGATIVE. The decision is made on
   the server; this script only explains it on screen, wherever the request
   came from, and gives the report pages a print guard and an in-page notice.
   ========================================================================== */
(function () {
  if (window.LabFlowReportHold) return;

  var CODE = "WALLET_NEGATIVE";
  var WATCHED = /\/api\/v1\/user\/(get-pdf|merge-pdfs|ReportData|report-download-check|send-email)(?:[?#]|$)/;
  var HINDI_NOTE =
    "इस बुकिंग को लगाने वाले अकाउंट का वॉलेट बैलेंस माइनस में है, इसलिए यह रिपोर्ट डाउनलोड, प्रिंट या शेयर नहीं होगी। " +
    "वॉलेट रिचार्ज करके बैलेंस ₹0 या उससे ज़्यादा करें, उसके बाद रिपोर्ट डाउनलोड हो जाएगी।";

  // Download / print / share controls of the report pages (reportFormat*).
  // "Save" (edited values) and "Sign off" stay usable: they keep nothing out.
  var REPORT_ACTIONS = [
    "#viewWithoutLhBtn", "#viewWithLhBtn", "#sendreport", "#printbtn", "#rf0SendWhatsappBtn", "#rf0SendEmailBtn",
    "#viewPDF", "#viewPDFLetterhead", "#downloadPDF", "#smartReport", "#sendReport", "#BrowserPrint",
    "#whatsappButton", "#emailButton", "#smsButton", "#openPdfButton", "#sendButton",
  ].join(",");

  var state = { overlay: null, lastKey: "" };
  // Notices placed by applyToPage (by identity: the shell may keep snapshot
  // copies of a page, and a copy must never keep a page held).
  var activeBanners = [];

  function esc(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function isHoldPayload(data) {
    return Boolean(data && typeof data === "object" && data.code === CODE);
  }

  function urlOf(input) {
    try {
      if (typeof input === "string") return input;
      if (input && typeof input.url === "string") return input.url;
      if (input && typeof input.href === "string") return input.href;
    } catch (_) {}
    return "";
  }

  function ensureStyles() {
    if (document.getElementById("lfReportHoldStyles")) return;
    var style = document.createElement("style");
    style.id = "lfReportHoldStyles";
    style.textContent = [
      ".lf-hold-overlay{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(15,23,42,.55);font-family:Inter,'Segoe UI',Arial,sans-serif;}",
      ".lf-hold-card{width:min(560px,100%);max-height:calc(100vh - 32px);overflow:auto;background:#fff;color:#0f172a;border-radius:14px;box-shadow:0 24px 60px rgba(15,23,42,.35);border-top:5px solid #dc2626;}",
      ".lf-hold-head{display:flex;gap:12px;align-items:flex-start;padding:20px 22px 8px;}",
      ".lf-hold-icon{flex:0 0 40px;height:40px;border-radius:50%;background:#fee2e2;color:#dc2626;display:flex;align-items:center;justify-content:center;font-size:20px;font-weight:700;}",
      ".lf-hold-title{margin:0;font-size:18px;line-height:1.3;font-weight:700;color:#991b1b;}",
      ".lf-hold-body{padding:4px 22px 6px;font-size:14px;line-height:1.55;}",
      ".lf-hold-body p{margin:0 0 10px;}",
      ".lf-hold-hi{color:#334155;background:#f8fafc;border-left:3px solid #f59e0b;padding:8px 10px;border-radius:6px;}",
      ".lf-hold-table{width:100%;border-collapse:collapse;margin:4px 0 12px;font-size:13px;}",
      ".lf-hold-table th,.lf-hold-table td{border:1px solid #e2e8f0;padding:6px 8px;text-align:left;vertical-align:top;}",
      ".lf-hold-table th{background:#f1f5f9;font-weight:600;}",
      ".lf-hold-neg{color:#dc2626;font-weight:700;white-space:nowrap;}",
      ".lf-hold-foot{display:flex;justify-content:flex-end;padding:10px 22px 20px;}",
      ".lf-hold-btn{border:0;border-radius:8px;background:#dc2626;color:#fff;font-weight:600;font-size:14px;padding:9px 18px;cursor:pointer;}",
      ".lf-hold-btn:focus{outline:3px solid rgba(220,38,38,.35);outline-offset:2px;}",
      ".lf-hold-banner{display:flex;gap:10px;align-items:flex-start;margin:0 0 12px;padding:12px 14px;border:1px solid #fecaca;border-left:5px solid #dc2626;border-radius:10px;background:#fef2f2;color:#7f1d1d;font-size:14px;line-height:1.5;font-family:Inter,'Segoe UI',Arial,sans-serif;}",
      ".lf-hold-banner strong{display:block;color:#991b1b;margin-bottom:2px;}",
      ".lf-hold-banner small{display:block;margin-top:4px;color:#475569;}",
      ".lf-hold-blocked{opacity:.45!important;cursor:not-allowed!important;}",
      "@media print{html.lf-report-held body *{visibility:hidden!important;}html.lf-report-held body::before{visibility:visible;display:block;padding:40px;font:600 18px/1.5 Arial,sans-serif;color:#991b1b;content:'This report is on hold: the wallet balance of the account that booked it is negative. It cannot be printed until the wallet is recharged.';}}",
    ].join("\n");
    (document.head || document.documentElement).appendChild(style);
  }

  function holdRows(payload) {
    var holds = Array.isArray(payload && payload.holds) ? payload.holds : [];
    if (!holds.length) return "";
    var rows = holds.map(function (hold) {
      var account = hold.account || {};
      var who = esc(account.name || account.username || "-");
      var meta = [account.roleLabel, account.username && account.username !== account.name ? account.username : ""]
        .filter(Boolean)
        .map(esc)
        .join(", ");
      return "<tr><td>" + esc(hold.bookingId || "-") + "</td><td>" + esc(hold.patientName || "-") + "</td><td>" + who +
        (meta ? "<br><small>" + meta + "</small>" : "") + "</td><td class=\"lf-hold-neg\">" + esc(hold.balanceText || hold.balance) + "</td></tr>";
    });
    return "<table class=\"lf-hold-table\"><thead><tr><th>Booking</th><th>Patient</th><th>Booked by (wallet)</th><th>Wallet balance</th></tr></thead><tbody>" +
      rows.join("") + "</tbody></table>";
  }

  function close() {
    if (state.overlay && state.overlay.parentNode) state.overlay.parentNode.removeChild(state.overlay);
    state.overlay = null;
    document.removeEventListener("keydown", onKey, true);
  }

  function onKey(event) {
    if (event.key === "Escape") close();
  }

  /**
   * Shows the server's explanation. While the same notice is already open it
   * is not opened twice (the shell and the page may both report one refusal);
   * once closed, the next refused click shows it again.
   */
  function show(payload) {
    if (!isHoldPayload(payload) || !document.body) return;
    var key = String(payload.message || "") + "|" + String(payload.settingsSaved || "");
    if (state.overlay && state.overlay.isConnected && key === state.lastKey) return;
    state.lastKey = key;

    ensureStyles();
    close();

    var saved = payload.settingsSaved
      ? "<p><strong>Your print settings were saved.</strong> Only the preview PDF of this report was withheld.</p>"
      : "";
    var overlay = document.createElement("div");
    overlay.className = "lf-hold-overlay";
    overlay.setAttribute("role", "alertdialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "lfHoldTitle");
    // Self-styled: the franchise portals' generic facelift (portal-ui.js
    // wraps tables in a 720px scroller) must leave the notice alone.
    overlay.setAttribute("data-portal-ui", "native");
    overlay.innerHTML =
      "<div class=\"lf-hold-card\">" +
      "<div class=\"lf-hold-head\"><div class=\"lf-hold-icon\" aria-hidden=\"true\">!</div>" +
      "<h2 class=\"lf-hold-title\" id=\"lfHoldTitle\">" + esc(payload.title || "Report download blocked") + "</h2></div>" +
      "<div class=\"lf-hold-body\">" + saved +
      "<p>" + esc(payload.message || "This report cannot be downloaded right now.") + "</p>" +
      holdRows(payload) +
      "<p class=\"lf-hold-hi\" lang=\"hi\">" + esc(HINDI_NOTE) + "</p>" +
      "</div>" +
      "<div class=\"lf-hold-foot\"><button type=\"button\" class=\"lf-hold-btn\">OK, understood</button></div>" +
      "</div>";
    overlay.addEventListener("click", function (event) {
      if (event.target === overlay) close();
    });
    overlay.querySelector(".lf-hold-btn").addEventListener("click", close);
    document.body.appendChild(overlay);
    state.overlay = overlay;
    document.addEventListener("keydown", onKey, true);
    try { overlay.querySelector(".lf-hold-btn").focus(); } catch (_) {}
  }

  /**
   * Asks the server whether the report may be printed now. Resolves true when
   * it may; false when it is held (the notice is shown) or the check failed.
   */
  function guardPrint(reportKey, bookingId) {
    var body = { value1: String(reportKey || "").trim() };
    if (bookingId) body.bookingId = String(bookingId).trim();
    if (!body.value1 && !body.bookingId) return Promise.resolve(true);
    return window.fetch("/api/v1/user/report-download-check", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(body),
    }).then(function (response) {
      if (response.ok) return true;
      return response.json().catch(function () { return null; }).then(function (data) {
        if (isHoldPayload(data)) {
          show(data);
        } else if (typeof window.alert === "function") {
          window.alert((data && data.message) || "This report could not be checked right now. Please try again.");
        }
        return false;
      });
    }, function () {
      if (typeof window.alert === "function") window.alert("This report could not be checked right now. Please try again.");
      return false;
    });
  }

  /**
   * Marks a report page as held: notice above `anchor`, the controls matching
   * `selector` disabled and their clicks stopped (they show the notice
   * instead), and a print stylesheet that prints only the notice (covers
   * Ctrl+P). Everything is undone once the notice leaves the page.
   */
  function applyToPage(payload, anchor, selector) {
    if (!isHoldPayload(payload)) return null;
    ensureStyles();
    activeBanners.forEach(function (old) {
      if (old.parentNode) old.parentNode.removeChild(old);
    });
    var host = anchor && anchor.parentNode ? anchor : document.body;
    var banner = document.createElement("div");
    banner.className = "lf-hold-banner";
    banner.setAttribute("role", "alert");
    banner.setAttribute("data-report-hold", "1");
    banner.setAttribute("data-portal-ui", "native");
    banner.innerHTML =
      "<div><strong>" + esc(payload.title || "Report download blocked") + "</strong>" +
      esc(payload.message || "") +
      "<small lang=\"hi\">" + esc(HINDI_NOTE) + "</small></div>";
    if (host === document.body) {
      document.body.insertBefore(banner, document.body.firstChild);
    } else {
      host.parentNode.insertBefore(banner, host);
    }

    var sel = String(selector == null ? REPORT_ACTIONS : selector).trim();
    var blockTitle = "Blocked: the wallet balance of the account that booked this report is negative.";
    var markControls = function () {
      if (!sel) return;
      Array.prototype.forEach.call(document.querySelectorAll(sel), function (el) {
        // Only touch what changed: the observer below watches `disabled`.
        if ("disabled" in el && !el.disabled) el.disabled = true;
        if (el.getAttribute("aria-disabled") !== "true") el.setAttribute("aria-disabled", "true");
        if (!el.classList.contains("lf-hold-blocked")) el.classList.add("lf-hold-blocked");
        if (el.title !== blockTitle) el.title = blockTitle;
      });
    };
    markControls();

    // Pages re-enable their buttons (sign-off, loading states): the click is
    // stopped here whatever their state, before the page's own handler runs.
    var onClick = function (event) {
      if (!sel || !event.target || typeof event.target.closest !== "function") return;
      if (!event.target.closest(sel)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      show(payload);
    };
    document.addEventListener("click", onClick, true);

    var root = document.documentElement;
    root.classList.add("lf-report-held");
    activeBanners.push(banner);
    var cleanup = function () {
      document.removeEventListener("click", onClick, true);
      activeBanners = activeBanners.filter(function (b) { return b !== banner && document.contains(b); });
      if (!activeBanners.length) root.classList.remove("lf-report-held");
    };
    if (typeof MutationObserver === "function") {
      var observer = new MutationObserver(function () {
        if (!document.contains(banner)) {
          observer.disconnect();
          cleanup();
        } else {
          markControls();
        }
      });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
    }
    return banner;
  }

  // Explain every held answer from the watched report routes, whichever page sent it.
  if (typeof window.fetch === "function") {
    var previousFetch = window.fetch;
    window.fetch = function (input) {
      var args = arguments;
      return previousFetch.apply(window, args).then(function (response) {
        try {
          if (response && response.status === 402 && WATCHED.test(urlOf(input))) {
            response.clone().json().then(function (data) {
              if (isHoldPayload(data)) show(data);
            }).catch(function () {});
          }
        } catch (_) {}
        return response;
      });
    };
  }

  window.LabFlowReportHold = {
    CODE: CODE,
    REPORT_ACTIONS: REPORT_ACTIONS,
    isHoldPayload: isHoldPayload,
    show: show,
    close: close,
    guardPrint: guardPrint,
    applyToPage: applyToPage,
  };
})();

/*
 * LFRegion: one data region of a page loads on its own.
 *
 * A page shows its layout at once; every block that needs an API answer
 * (a list, a select, a card) loads through LFRegion and shows a skeleton of
 * its own size meanwhile, so nothing else on the page waits for it.
 *
 *   const scope = LFRegion.scope();          // one per page; dispose on teardown
 *   const result = await scope.load(listEl, async (ctx) => {
 *       const res = await fetch(url, { signal: ctx.signal });
 *       const data = await res.json();
 *       if (!ctx.isCurrent()) return;        // page left / request superseded
 *       render(data);
 *       return data;
 *   }, { skeleton: "list", label: "Loading tests…" });
 *   // result = { ok: true, value } | { ok: false, error } | { ok: false, stale: true }
 *
 * - The promise never rejects. A failure shows an inline error with a Retry
 *   button in the region (never alert()); opts.onError(error) runs first so
 *   the page can apply its empty state.
 * - A newer load on the same element aborts the older one, and
 *   scope.dispose() aborts every load of the page. A result that arrives for
 *   an element that left the document is ignored.
 * - aria-busy is set while loading, failures are announced in a polite live
 *   region, and the skeleton keeps the region's height (no layout shift).
 * - Styles are namespaced (.lf-region-*), follow html[data-theme="dark"] and
 *   respect prefers-reduced-motion.
 */
(function () {
  "use strict";

  if (window.LFRegion) {
    return;
  }

  var STYLE_ID = "lf-region-styles";
  var LIVE_ID = "lf-region-live";
  var STYLES = [
    ".lf-region-loading{position:relative}",
    ".lf-region-skel{display:grid;gap:10px;padding:12px 4px;box-sizing:border-box}",
    ".lf-region-skel__label{display:flex;align-items:center;gap:8px;font-size:12.5px;font-weight:500;color:#64748b}",
    ".lf-region-skel__dot{width:12px;height:12px;flex:0 0 12px;border-radius:50%;border:2px solid rgba(148,163,184,.35);border-top-color:#3b82f6;animation:lfRegionSpin .7s linear infinite}",
    ".lf-region-skel__row{display:flex;align-items:center;justify-content:space-between;gap:14px;min-height:34px}",
    ".lf-region-skel__stack{display:grid;gap:6px;flex:1 1 auto}",
    ".lf-region-skel__line{display:block;height:11px;border-radius:999px;background:linear-gradient(90deg,#e2e8f0 0%,#f1f5f9 50%,#e2e8f0 100%);background-size:200% 100%;animation:lfRegionWave 1.4s ease-in-out infinite}",
    ".lf-region-skel__line--sm{height:9px;opacity:.75}",
    ".lf-region-skel__line--price{width:56px;flex:0 0 56px}",
    "html[data-theme=\"dark\"] .lf-region-skel__line{background:linear-gradient(90deg,#1f2d47 0%,#2a3c5c 50%,#1f2d47 100%);background-size:200% 100%}",
    "html[data-theme=\"dark\"] .lf-region-skel__label{color:#94a3b8}",
    ".lf-region-error{display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;margin:6px 0;padding:9px 12px;border-radius:10px;border:1px solid #fecaca;background:#fef2f2;color:#991b1b;font-size:12.5px;line-height:1.4}",
    "html[data-theme=\"dark\"] .lf-region-error{background:rgba(127,29,29,.28);border-color:rgba(248,113,113,.35);color:#fecaca}",
    ".lf-region-error__msg{flex:1 1 160px}",
    ".lf-region-error__retry{border:1px solid currentColor;background:transparent;color:inherit;border-radius:8px;padding:4px 12px;font:inherit;font-weight:600;cursor:pointer}",
    ".lf-region-error__retry:focus-visible{outline:2px solid #3b82f6;outline-offset:2px}",
    "select.lf-region-select-loading{color:#94a3b8!important;cursor:progress}",
    "input.lf-region-input-pending::placeholder{color:#94a3b8}",
    /* why an action waits (e.g. above a Save button) */
    ".lf-region-hint{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;margin:10px 0 0;font-size:12.5px;line-height:1.4;color:#64748b}",
    ".lf-region-hint--error{color:#b91c1c}",
    ".lf-region-hint .lf-region-error__retry{padding:2px 10px;font-size:12px}",
    "html[data-theme=\"dark\"] .lf-region-hint{color:#94a3b8}",
    "html[data-theme=\"dark\"] .lf-region-hint--error{color:#fca5a5}",
    /* a form whose values are still loading: fields show as skeleton bars */
    ".lf-region-hydrating :is(input:not([type=checkbox]):not([type=radio]):not([type=file]),select,textarea){color:transparent!important;-webkit-text-fill-color:transparent;caret-color:transparent;background-image:linear-gradient(90deg,#e2e8f0 0%,#f1f5f9 50%,#e2e8f0 100%)!important;background-size:200% 100%!important;animation:lfRegionWave 1.4s ease-in-out infinite;border-radius:6px}",
    ".lf-region-hydrating :is(input,textarea)::placeholder{color:transparent!important}",
    "html[data-theme=\"dark\"] .lf-region-hydrating :is(input:not([type=checkbox]):not([type=radio]):not([type=file]),select,textarea){background-image:linear-gradient(90deg,#1f2d47 0%,#2a3c5c 50%,#1f2d47 100%)!important}",
    "@media (prefers-reduced-motion: reduce){.lf-region-hydrating :is(input,select,textarea){animation:none}}",
    ".lf-region-sr{position:absolute!important;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}",
    "@keyframes lfRegionWave{0%{background-position:100% 50%}100%{background-position:-100% 50%}}",
    "@keyframes lfRegionSpin{to{transform:rotate(360deg)}}",
    "@media (prefers-reduced-motion: reduce){.lf-region-skel__line,.lf-region-skel__dot{animation:none}}"
  ].join("\n");

  var LINE_WIDTHS = ["72%", "54%", "64%", "48%", "68%", "58%", "44%", "62%"];

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = STYLES;
    (document.head || document.documentElement).appendChild(style);
  }

  function liveRegion() {
    var node = document.getElementById(LIVE_ID);
    if (node) return node;
    if (!document.body) return null;
    node = document.createElement("div");
    node.id = LIVE_ID;
    node.className = "lf-region-sr";
    node.setAttribute("aria-live", "polite");
    node.setAttribute("role", "status");
    node.setAttribute("data-preserve", "true");
    document.body.appendChild(node);
    return node;
  }

  function announce(text) {
    var node = liveRegion();
    if (!node) return;
    node.textContent = "";
    // a fresh text node after a frame, so the same message is read again
    window.requestAnimationFrame(function () {
      node.textContent = String(text || "");
    });
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function skeletonHtml(kind, rows, label) {
    var count = Math.max(1, Math.min(12, Number(rows) || (kind === "card" ? 3 : 6)));
    var head = label
      ? '<div class="lf-region-skel__label"><span class="lf-region-skel__dot" aria-hidden="true"></span><span>' + escapeHtml(label) + "</span></div>"
      : "";
    var body = "";
    for (var i = 0; i < count; i += 1) {
      var width = LINE_WIDTHS[i % LINE_WIDTHS.length];
      if (kind === "card") {
        body += '<span class="lf-region-skel__line" style="width:' + width + '"></span>';
      } else if (kind === "table") {
        body += '<div class="lf-region-skel__row">' +
          '<span class="lf-region-skel__line" style="width:18%"></span>' +
          '<span class="lf-region-skel__line" style="width:' + width + '"></span>' +
          '<span class="lf-region-skel__line" style="width:14%"></span></div>';
      } else {
        body += '<div class="lf-region-skel__row"><span class="lf-region-skel__stack">' +
          '<span class="lf-region-skel__line" style="width:' + width + '"></span>' +
          '<span class="lf-region-skel__line lf-region-skel__line--sm" style="width:38%"></span></span>' +
          '<span class="lf-region-skel__line lf-region-skel__line--price"></span></div>';
      }
    }
    return '<div class="lf-region-skel" data-lf-region-skel="true" aria-hidden="true">' + head + body + "</div>";
  }

  function isAbortError(error) {
    return Boolean(error) && (error.name === "AbortError" || error.code === 20);
  }

  // Per element: the load that currently owns it.
  var owners = typeof WeakMap === "function" ? new WeakMap() : null;
  var sequence = 0;

  function clearRegionError(el) {
    var record = owners && owners.get(el);
    if (record && record.errorNode && record.errorNode.parentNode) {
      record.errorNode.parentNode.removeChild(record.errorNode);
    }
    if (record) record.errorNode = null;
  }

  function showSkeleton(el, opts) {
    var kind = opts.skeleton || "list";
    if (kind === "none") return null;

    if (el.tagName === "SELECT") {
      el.disabled = true;
      el.innerHTML = '<option value="">' + escapeHtml(opts.label || "Loading…") + "</option>";
      el.classList.add("lf-region-select-loading");
      return null;
    }

    var previousMinHeight = el.style.minHeight;
    var height = 0;
    try {
      height = el.getBoundingClientRect().height;
    } catch (error) {
      height = 0;
    }
    var minHeight = Math.max(Math.round(height), Number(opts.minHeight) || 0);
    if (minHeight > 0) {
      el.style.minHeight = minHeight + "px";
    }
    if (!opts.keepContent) {
      el.innerHTML = skeletonHtml(kind, opts.rows, opts.label);
    }
    return { previousMinHeight: previousMinHeight };
  }

  function removeSkeleton(el, skeletonState) {
    if (el.tagName === "SELECT") {
      el.classList.remove("lf-region-select-loading");
      return;
    }
    if (skeletonState) {
      el.style.minHeight = skeletonState.previousMinHeight || "";
    }
    var leftover = el.querySelectorAll('[data-lf-region-skel="true"]');
    for (var i = 0; i < leftover.length; i += 1) {
      if (leftover[i].parentNode === el) el.removeChild(leftover[i]);
    }
  }

  function renderError(el, opts, error, retry) {
    var message = opts.errorText || (error && error.message) || "Could not load this section.";
    var node = document.createElement("div");
    node.className = "lf-region-error";
    node.setAttribute("role", "alert");
    node.setAttribute("data-lf-region-error", "true");
    node.innerHTML =
      '<span class="lf-region-error__msg">' + escapeHtml(message) + "</span>" +
      (opts.retry === false ? "" : '<button type="button" class="lf-region-error__retry">Retry</button>');
    var button = node.querySelector(".lf-region-error__retry");
    if (button) {
      button.addEventListener("click", function () {
        retry();
      });
    }

    var host = opts.errorHost || null;
    if (el.tagName === "SELECT" || host) {
      // a select cannot hold the message: it goes after the select's wrapper
      var anchor = host || (el.closest && el.closest(".input-group, .nb-inline, .nb-field")) || el;
      if (anchor.parentNode) anchor.parentNode.insertBefore(node, anchor.nextSibling);
    } else {
      el.innerHTML = "";
      el.appendChild(node);
    }
    return node;
  }

  function createScope() {
    var controllers = new Set();
    var disposed = false;

    function load(el, fn, options) {
      var opts = options || {};
      ensureStyles();
      if (!(el instanceof HTMLElement) || typeof fn !== "function") {
        return Promise.resolve({ ok: false, error: new Error("LFRegion.load needs an element and a function") });
      }
      if (disposed) {
        return Promise.resolve({ ok: false, stale: true });
      }

      var previous = owners && owners.get(el);
      if (previous && previous.controller) {
        previous.controller.abort();
      }
      clearRegionError(el);

      var controller = typeof AbortController === "function" ? new AbortController() : null;
      var token = ++sequence;
      var wasConnected = el.isConnected;
      var record = { controller: controller, token: token, errorNode: null };
      if (owners) owners.set(el, record);
      if (controller) controllers.add(controller);

      function isCurrent() {
        if (disposed) return false;
        if (controller && controller.signal.aborted) return false;
        if (owners && owners.get(el) !== record) return false;
        if (wasConnected && !el.isConnected) return false;
        return true;
      }

      el.setAttribute("aria-busy", "true");
      el.classList.add("lf-region-loading");
      var skeletonState = showSkeleton(el, opts);

      var ctx = {
        el: el,
        signal: controller ? controller.signal : undefined,
        isCurrent: isCurrent
      };

      function settle() {
        if (controller) controllers.delete(controller);
        if (owners && owners.get(el) === record) {
          el.removeAttribute("aria-busy");
          el.classList.remove("lf-region-loading");
        }
      }

      return Promise.resolve()
        .then(function () {
          return fn(ctx);
        })
        .then(function (value) {
          if (!isCurrent()) {
            settle();
            return { ok: false, stale: true };
          }
          removeSkeleton(el, skeletonState);
          settle();
          if (opts.announce && opts.doneText) announce(opts.doneText);
          return { ok: true, value: value };
        }, function (error) {
          if (!isCurrent() || isAbortError(error)) {
            settle();
            return { ok: false, stale: true };
          }
          removeSkeleton(el, skeletonState);
          settle();
          if (typeof opts.onError === "function") {
            try {
              opts.onError(error);
            } catch (callbackError) {
              console.warn("[LFRegion] onError failed:", callbackError);
            }
          }
          record.errorNode = renderError(el, opts, error, function () {
            load(el, fn, opts);
          });
          announce(opts.errorText || ((opts.label || "Section") + " could not load. Retry is available."));
          return { ok: false, error: error };
        });
    }

    return {
      load: load,
      dispose: function () {
        disposed = true;
        controllers.forEach(function (controller) {
          try { controller.abort(); } catch (error) {}
        });
        controllers.clear();
      },
      get disposed() {
        return disposed;
      }
    };
  }

  // An input whose suggestions need data that is still loading: it stays
  // usable, says so in its placeholder, and keeps whatever the user typed.
  function markInputPending(input, placeholder) {
    if (!(input instanceof HTMLElement)) {
      return function () {};
    }
    var original = input.getAttribute("placeholder");
    if (placeholder) input.setAttribute("placeholder", placeholder);
    input.classList.add("lf-region-input-pending");
    input.setAttribute("aria-busy", "true");
    return function restore() {
      if (original === null) input.removeAttribute("placeholder");
      else input.setAttribute("placeholder", original);
      input.classList.remove("lf-region-input-pending");
      input.removeAttribute("aria-busy");
    };
  }

  var globalScope = createScope();

  window.LFRegion = {
    scope: createScope,
    load: globalScope.load,
    ensureStyles: ensureStyles,
    announce: announce,
    isAbortError: isAbortError,
    markInputPending: markInputPending,
    skeletonHtml: skeletonHtml
  };
})();

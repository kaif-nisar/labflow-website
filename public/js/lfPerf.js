/*
 * LFPerf: dev-only page-load timings for the portal shells.
 *
 * Silent unless turned on in the browser console:
 *     localStorage.setItem("lf_perf_debug", "1"); location.reload();
 * (the admin logout clears localStorage, so turn it on again after a logout).
 *
 * Each route gets performance marks "lf:<page>:<stage>" and, when it settles,
 * one console.table with the time of every stage since the route started:
 *     start -> template -> shell -> first-region -> catalog -> settled
 * Marks also show in the DevTools Performance panel (User Timing).
 */
(function () {
  "use strict";

  if (window.LFPerf) {
    return;
  }

  var enabled = false;
  try {
    enabled = window.localStorage.getItem("lf_perf_debug") === "1";
  } catch (error) {
    enabled = false;
  }

  var routes = {};
  var hasPerformance = typeof window.performance !== "undefined" && typeof window.performance.mark === "function";

  function now() {
    return hasPerformance ? window.performance.now() : Date.now();
  }

  function markName(page, stage) {
    return "lf:" + page + ":" + stage;
  }

  // Starts (or restarts) the timeline of one route.
  function routeStart(page) {
    if (!enabled || !page) return;
    routes[page] = { startedAt: now(), stages: {} };
    if (hasPerformance) {
      try { window.performance.mark(markName(page, "start")); } catch (error) {}
    }
  }

  // Records the first time a stage is reached for the current route.
  function mark(page, stage) {
    if (!enabled || !page || !stage) return;
    var route = routes[page];
    if (!route) {
      routeStart(page);
      route = routes[page];
    }
    if (route.stages[stage] !== undefined) return;
    route.stages[stage] = Math.round(now() - route.startedAt);
    if (hasPerformance) {
      try {
        window.performance.mark(markName(page, stage));
        window.performance.measure(markName(page, "start->" + stage), markName(page, "start"), markName(page, stage));
      } catch (error) {}
    }
    if (stage === "settled") {
      report(page);
    }
  }

  function report(page) {
    var route = routes[page];
    if (!enabled || !route) return;
    var rows = {};
    Object.keys(route.stages).forEach(function (stage) {
      rows[stage] = { ms: route.stages[stage] };
    });
    try {
      console.groupCollapsed("[LFPerf] " + page);
      console.table(rows);
      console.groupEnd();
    } catch (error) {}
  }

  window.LFPerf = {
    get enabled() {
      return enabled;
    },
    routeStart: routeStart,
    mark: mark,
    report: report,
    snapshot: function (page) {
      return routes[page] ? JSON.parse(JSON.stringify(routes[page].stages)) : null;
    }
  };
})();

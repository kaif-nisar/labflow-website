/*
 * On-demand loader for the large vendor libraries.
 *
 * The portal shells used to load XLSX (0.9 MB), jsPDF + AutoTable (0.45 MB),
 * Chart.js (0.2 MB) and CKEditor (1.9 MB JS + 0.44 MB CSS) on every start,
 * before the shell could run. Only a few pages use them, so they are now
 * loaded when a page that needs them opens:
 *
 *   await LFVendors.ensureForPage("allcases");   // before the page script runs
 *   await LFVendors.ensure(["pdf"]);             // before a direct use
 *
 * Vendor CSS is inserted before <meta name="lf-vendor-css-slot"> when the
 * shell has one, i.e. where the <link> used to be, so the shell's own
 * stylesheets keep overriding it exactly as before.
 *
 * PAGE_LIBS lists, per page in private/pages/pages, the libraries its script
 * uses. A page that starts using one of these globals must be added here. As
 * a safety net, warmUp() loads XLSX, jsPDF and Chart.js in the background once
 * the first page is on screen, so a missed entry still finds its library.
 */
(function () {
  "use strict";

  if (window.LFVendors) {
    return;
  }

  var LOAD_TIMEOUT_MS = 45000;

  var LIBS = {
    chart: {
      src: "/vendor/chart.js/chart.umd.min.js",
      ready: function () {
        return typeof window.Chart === "function";
      }
    },
    xlsx: {
      src: "/vendor/xlsx/xlsx.full.min.js",
      ready: function () {
        return Boolean(window.XLSX && window.XLSX.utils);
      }
    },
    jspdf: {
      src: "/vendor/jspdf/jspdf.umd.min.js",
      ready: function () {
        return Boolean(window.jspdf && typeof window.jspdf.jsPDF === "function");
      }
    },
    // Attaches itself to window.jspdf.jsPDF when it runs, so jsPDF goes first.
    autotable: {
      src: "/vendor/jspdf-autotable/jspdf.plugin.autotable.min.js",
      after: ["jspdf"],
      ready: function () {
        var jsPDF = window.jspdf && window.jspdf.jsPDF;
        return Boolean(jsPDF && jsPDF.API && typeof jsPDF.API.autoTable === "function");
      }
    },
    // Same URLs as editor.js, which reuses an already loaded bundle.
    ckeditor: {
      src: "/vendor/ckeditor5/browser/ckeditor5.umd.js",
      css: "/vendor/ckeditor5/ckeditor5.css",
      ready: function () {
        return Boolean(window.CKEDITOR && window.CKEDITOR.DecoupledEditor);
      }
    }
  };

  var GROUPS = {
    pdf: ["jspdf", "autotable"]
  };

  var PAGE_LIBS = {
    Accounts: ["xlsx", "pdf"],
    Credit_history: ["xlsx", "pdf"],
    Test_profile: ["xlsx", "pdf"],
    fullLedger: ["xlsx", "pdf"],
    allcases: ["xlsx"],
    doctorPricing: ["xlsx"],
    Test_list: ["pdf"],
    invoice: ["pdf"],
    dashboard: ["chart"],
    expense: ["chart"],
    "expense copy": ["chart"],
    labreport: ["ckeditor"],
    // Pages with a #editor element: editor.js reuses the bundle loaded here.
    addPanels: ["ckeditor"],
    addTest: ["ckeditor"],
    addTestDocument: ["ckeditor"],
    editPanels: ["ckeditor"],
    editTest: ["ckeditor"],
    reportedit: ["ckeditor"]
  };

  /*
   * Shared code a page script pulls in with a <script> tag once it runs.
   * ensureForPage() starts that download with <link rel="preload">, next to
   * the template and the session check, so the page does not wait for it after
   * its own script has loaded. It is only fetched here; the page still runs it
   * itself. Relative URLs resolve against the shell page, like the page's
   * <script> tags. An entry whose ready() is true is already loaded and is not
   * fetched again.
   * Never list a page's own script: the sub franchisee shell fetches that as
   * text, which a preload does not serve, so it would be downloaded twice.
   * (bookingPatientHelpers.js needs no entry: every shell loads it up front.)
   */
  var BOOKING_SHARED_SCRIPT = {
    src: "pages/pages/bookingPage.shared.js",
    ready: function () {
      return typeof window.initLabflowBookingPage === "function";
    }
  };

  var TEST_SEARCH_SCRIPT = {
    src: "/js/lfTestSearch.js",
    ready: function () {
      return Boolean(window.LFTestSearch);
    }
  };

  var PAGE_SCRIPTS = {
    new_booking: [BOOKING_SHARED_SCRIPT, TEST_SEARCH_SCRIPT],
    editbooking: [BOOKING_SHARED_SCRIPT, TEST_SEARCH_SCRIPT]
  };

  var WARM_UP_LIBS = ["xlsx", "pdf", "chart"];

  var scriptPromises = {};
  var stylePromises = {};

  function withTimeout(promise, label) {
    return new Promise(function (resolve, reject) {
      var timer = window.setTimeout(function () {
        reject(new Error("Timed out loading " + label));
      }, LOAD_TIMEOUT_MS);
      promise.then(
        function (value) {
          window.clearTimeout(timer);
          resolve(value);
        },
        function (error) {
          window.clearTimeout(timer);
          reject(error);
        }
      );
    });
  }

  function findBySrc(selector, attribute, url) {
    var nodes = document.querySelectorAll(selector);
    for (var i = 0; i < nodes.length; i += 1) {
      var value = nodes[i].getAttribute(attribute) || "";
      if (value === url || value.split("?")[0] === url) {
        return nodes[i];
      }
    }
    return null;
  }

  function loadStyle(href) {
    if (stylePromises[href]) {
      return stylePromises[href];
    }
    var existing = findBySrc('link[rel="stylesheet"]', "href", href);
    if (existing) {
      stylePromises[href] = Promise.resolve(existing);
      return stylePromises[href];
    }
    stylePromises[href] = withTimeout(
      new Promise(function (resolve, reject) {
        var link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = href;
        link.setAttribute("data-lf-vendor", "true");
        link.onload = function () {
          resolve(link);
        };
        link.onerror = function () {
          link.remove();
          reject(new Error("Failed to load " + href));
        };
        var slot = document.querySelector('meta[name="lf-vendor-css-slot"]');
        if (slot && slot.parentNode) {
          slot.parentNode.insertBefore(link, slot);
        } else {
          (document.head || document.documentElement).appendChild(link);
        }
      }),
      href
    ).catch(function (error) {
      delete stylePromises[href];
      throw error;
    });
    return stylePromises[href];
  }

  function injectScript(name, lib) {
    return new Promise(function (resolve, reject) {
      var existing = findBySrc("script[src]", "src", lib.src);
      var script = existing || document.createElement("script");

      var done = function () {
        if (lib.ready()) {
          resolve();
        } else {
          reject(new Error(name + " loaded but did not register its global"));
        }
      };

      if (existing) {
        // Added by someone else (editor.js, a page) and maybe still loading.
        if (lib.ready()) {
          resolve();
          return;
        }
        existing.addEventListener("load", done);
        existing.addEventListener("error", function () {
          reject(new Error("Failed to load " + lib.src));
        });
        return;
      }

      script.src = lib.src;
      script.async = true;
      script.setAttribute("data-lf-vendor", name);
      // Kept across page switches: the shells remove page scripts, not these.
      script.setAttribute("data-preserve", "true");
      script.onload = done;
      script.onerror = function () {
        script.remove();
        reject(new Error("Failed to load " + lib.src));
      };
      document.head.appendChild(script);
    });
  }

  function loadLib(name) {
    var lib = LIBS[name];
    if (!lib) {
      return Promise.reject(new Error("Unknown vendor library: " + name));
    }
    if (lib.ready() && !lib.css) {
      return Promise.resolve();
    }
    if (scriptPromises[name]) {
      return scriptPromises[name];
    }

    var before = (lib.after || []).map(loadLib);
    // Fetch in parallel with the libraries it depends on; it runs after them.
    if (before.length && !lib.ready()) {
      var hint = document.createElement("link");
      hint.rel = "preload";
      hint.as = "script";
      hint.href = lib.src;
      document.head.appendChild(hint);
    }
    var steps = before.slice();
    if (lib.css) {
      steps.push(loadStyle(lib.css));
    }

    scriptPromises[name] = withTimeout(
      Promise.all(steps).then(function () {
        return lib.ready() ? undefined : injectScript(name, lib);
      }),
      lib.src
    ).catch(function (error) {
      delete scriptPromises[name];
      throw error;
    });
    return scriptPromises[name];
  }

  function expand(names) {
    var out = [];
    (names || []).forEach(function (name) {
      (GROUPS[name] || [name]).forEach(function (item) {
        if (out.indexOf(item) === -1) {
          out.push(item);
        }
      });
    });
    return out;
  }

  function ensure(names) {
    return Promise.all(expand(names).map(loadLib)).then(function () {
      return undefined;
    });
  }

  // allowed: optional list of the libraries this shell provides (a shell that
  // never offered CKEditor does not start offering it).
  function libsForPage(page, allowed) {
    var key = String(page || "").split("?")[0];
    var libs = (PAGE_LIBS[key] || []).slice();
    if (Array.isArray(allowed)) {
      libs = libs.filter(function (name) {
        return allowed.indexOf(name) !== -1;
      });
    }
    return libs;
  }

  // Once per script and document: a preload nobody uses only earns a console
  // warning, and the browser cache serves later visits anyway.
  var hintedScripts = {};

  function preloadPageScripts(page) {
    var key = String(page || "").split("?")[0];
    var entries = Object.prototype.hasOwnProperty.call(PAGE_SCRIPTS, key) ? PAGE_SCRIPTS[key] : [];
    entries.forEach(function (entry) {
      try {
        if (entry.ready && entry.ready()) {
          return;
        }
        var link = document.createElement("link");
        link.href = entry.src;
        var url = link.href; // absolute, resolved against the shell page
        if (hintedScripts[url] || findBySrc("script[src]", "src", entry.src)) {
          return;
        }
        hintedScripts[url] = true;
        link.rel = "preload";
        link.as = "script";
        link.setAttribute("data-lf-page-preload", key);
        (document.head || document.documentElement).appendChild(link);
      } catch (error) {
        // Only a speed-up: the page loads the script itself either way.
      }
    });
  }

  function ensureForPage(page, allowed) {
    preloadPageScripts(page);
    return ensure(libsForPage(page, allowed));
  }

  var warmUpStarted = false;
  function warmUp(libs) {
    if (warmUpStarted) {
      return;
    }
    warmUpStarted = true;
    var list = Array.isArray(libs) ? libs : WARM_UP_LIBS;
    var start = function () {
      // One at a time, so they never compete with the page's own requests.
      expand(list).reduce(function (chain, name) {
        return chain.then(function () {
          return loadLib(name).catch(function (error) {
            console.warn("[LFVendors] background load failed:", error && error.message);
          });
        });
      }, Promise.resolve());
    };
    var idle = window.requestIdleCallback || function (fn) {
      return window.setTimeout(fn, 1);
    };
    window.setTimeout(function () {
      idle(start, { timeout: 5000 });
    }, 2500);
  }

  window.LFVendors = {
    ensure: ensure,
    ensureForPage: ensureForPage,
    libsForPage: libsForPage,
    warmUp: warmUp
  };
})();

/**
 * ============================================================================
 * LabFlow LIS — Default Report Format Preview & PDF Payload Controller
 * ============================================================================
 * Matches clinical A4 report architecture:
 *   - True A4 Sheet Pagination (794 x 1123 px) with responsive viewport fit
 *   - Crisp boxed 3-column header repeated on every page with the specimen
 *     barcode belonging to the tests/panels rendered on THAT page
 *   - Clean 4-column tables with aligned H/L flag rail, underlined
 *     multi-parameter test headings + indented child parameters
 *   - Method/Instrument filtering via panelMethodInstrument.mjs
 *   - Repeating footer with gated verification QR, signatures, & Page X of Y
 * ============================================================================
 */
(function () {
  "use strict";

  if (typeof window !== "undefined" && typeof window.__rf0Cleanup === "function") {
    try {
      window.__rf0Cleanup();
    } catch (_) {
      // ignore previous cleanup failures
    }
  }

  const PAGE_W_PX = 794;
  const PAGE_H_PX = 1123;
  const BASE_SIDE_MARGIN_PX = 28;
  const DEFAULT_FONT_FAMILY = "Roboto";
  const ROBOTO_FONT_STACK = "'LabFlowRoboto', \"Roboto\", \"Helvetica Neue\", Arial, sans-serif";

  const FONT_STACKS = {
    "Roboto": ROBOTO_FONT_STACK,
    // Legacy default stored in existing PrintSetting rows upgrades cleanly to clinical Roboto
    "Arial": ROBOTO_FONT_STACK,
    "Segoe UI": ROBOTO_FONT_STACK,
    "Calibri": `Calibri, ${ROBOTO_FONT_STACK}`,
    "Verdana": `Verdana, Geneva, ${ROBOTO_FONT_STACK}`,
    "Tahoma": `Tahoma, Geneva, ${ROBOTO_FONT_STACK}`,
    "Trebuchet MS": `"Trebuchet MS", ${ROBOTO_FONT_STACK}`,
    "Georgia": 'Georgia, "Times New Roman", serif',
    "Times New Roman": '"Times New Roman", Times, serif',
    "Garamond": 'Garamond, Georgia, serif',
    "Courier New": '"Courier New", Courier, monospace',
  };

  const END_OF_REPORT_HTML = `
    <div class="rf0-end-of-report" role="note" aria-label="End of Report">
      <span class="rf0-end-line"></span>
      <span class="rf0-end-label">End of Report</span>
      <span class="rf0-end-line"></span>
    </div>
  `;

  const cleanupCallbacks = [];
  const registerCleanup = (fn) => {
    if (typeof fn === "function") cleanupCallbacks.push(fn);
  };

  window.__rf0Cleanup = () => {
    while (cleanupCallbacks.length) {
      const fn = cleanupCallbacks.pop();
      try {
        fn();
      } catch (_) {
        // ignore
      }
    }
  };

  const resolveBaseUrl = () => {
    if (typeof window.BASE_URL === "string" && window.BASE_URL.trim()) {
      return window.BASE_URL.trim().replace(/\/+$/, "");
    }
    return window.location.origin;
  };

  const state = {
    reportId: "",
    bookingId: "",
    origin: resolveBaseUrl(),
    user: null,
    layerOneTenant: false,
    fullReport: null,
    displayReport: null,
    booking: null,
    barcodeResult: null,
    doctors: null,
    templates: [],
    customization: null,
    defaultSettings: null,
    qrCodeDataUrl: "",
    signedOffEffective: false,
    isSelectivePrint: false,
    selectiveManifest: null,
    deletedSections: new Set(),
    deletedRows: new Set(),
    barcodePngCache: new Map(),
    specimenLookup: null,
    catalogMetaLookup: null,
    clinicalEvaluator: null,
    panelMethodHelpers: null,
    sigLayoutHelpers: null,
    letterheadPreviewUrl: "",
    prefs: {
      selectedFontFamily: DEFAULT_FONT_FAMILY,
      selectedFontSize: 11.5,
      RowSpacing: 6,
      HighLow: true,
      HLinred: true,
      BoldRow: true,
      hideCategories: false,
      hideTableHeadings: false,
      showInvest: true,
      showInvestExplicit: false,
      headermargin: "2.8",
      footermargin: "1",
      marginLeft: "0",
      marginRight: "0",
      LeftsignPd: "0",
      Rightsignpd: "0",
      investigationmargin: 40,
      backgroundImageUrl: "",
      checkBox: false,
      showlab: false,
      showdoctorfirst: true,
      showdoctorsecond: true,
      fileInputLab: "",
      fileInputDoctorleft: "",
      fileInputDoctorright: "",
      fileInputLabtext: "",
      fileInputDoctorlefttext: "",
      fileInputDoctorrighttext: "",
      signatureLayout: null,
    },
    canonicalSectionsHtml: "",
    canonicalHeaderHtml: "",
    canonicalFooterHtml: "",
    currentTotalPages: 1,
    renderedPages: [],
  };

  /* ── Tiny Safe Utilities ────────────────────────────────────────────── */
  const helpers = () => window.ReportActionHelpers || {};

  /** Loads /pages/pages/reportAction.shared.js once if no page has loaded it yet. */
  let reportHelpersPromise = null;
  function loadReportActionHelpers() {
    if (typeof window.ReportActionHelpers?.openSendReportDialog === "function") {
      return Promise.resolve(window.ReportActionHelpers);
    }
    if (!reportHelpersPromise) {
      reportHelpersPromise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = `pages/pages/reportAction.shared.js?t=${Date.now()}`;
        script.async = false;
        script.dataset.reportActionHelper = "true";
        script.onload = () => resolve(helpers());
        script.onerror = () => {
          reportHelpersPromise = null;
          script.remove();
          reject(new Error("reportAction.shared.js could not be loaded"));
        };
        document.body.appendChild(script);
      });
    }
    return reportHelpersPromise;
  }

  const parseNum = (val, fallback = 0) => {
    const n = Number.parseFloat(val);
    return Number.isFinite(n) ? n : fallback;
  };

  const cmToPx = (cm) => parseNum(cm, 0) * 37.795;

  const esc = (v) =>
    String(v ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");

  const stripHtmlToText = (html = "") => {
    const raw = String(html ?? "");
    if (!raw) return "";
    const el = document.createElement("div");
    el.innerHTML = raw;
    return (el.textContent || el.innerText || "").replace(/\s+/g, " ").trim();
  };

  const normKey = (s = "") =>
    String(s ?? "")
      .toLowerCase()
      .replace(/\s+/g, " ")
      .trim();

  const normLooseKey = (s = "") =>
    normKey(s)
      .replace(/\([^)]*\)/g, "")
      .replace(/[^a-z0-9]+/g, " ")
      .trim();

  const resolveFontStack = (family) =>
    FONT_STACKS[String(family || "").trim()] || FONT_STACKS[DEFAULT_FONT_FAMILY];

  const getReportIdFromContext = () => {
    const qs = new URLSearchParams(window.location.search);
    const fromQuery =
      qs.get("value1") ||
      qs.get("reportId") ||
      qs.get("id") ||
      qs.get("myKey") ||
      "";
    const fromStorage = localStorage.getItem("myKey") || localStorage.getItem("reportId") || "";
    return (window.__REPORT_ID__ || fromQuery || fromStorage || "").trim();
  };

  const resolveAuthToken = () =>
    localStorage.getItem("token") ||
    localStorage.getItem("accessToken") ||
    "";

  async function apiPost(path, payload = {}) {
    const token = resolveAuthToken();
    const headers = { "Content-Type": "application/json" };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${state.origin}${path}`, {
      method: "POST",
      credentials: "include",
      headers,
      body: JSON.stringify(payload || {}),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      let failure = null;
      try { failure = JSON.parse(errText); } catch (_) {}
      // Negative booking wallet: the server holds the report (notice shown by the shell).
      if (failure?.code === "WALLET_NEGATIVE") {
        throw Object.assign(new Error(failure.message || "This report is on hold."), {
          status: res.status,
          walletHold: failure,
        });
      }
      throw new Error(`${path} failed (${res.status}): ${errText.slice(0, 180)}`);
    }
    return res;
  }

  async function apiJson(path, payload = {}) {
    const res = await apiPost(path, payload);
    return res.json();
  }

  /* ── Date / Demographic Formatters ──────────────────────────────────── */
  const formatDateTimeParts = (raw) => {
    const empty = { date: "", time: "", combined: "" };
    if (!raw) return empty;
    const str = String(raw).trim();
    if (!str) return empty;

    // Preserve already formatted clinical timestamps (`13-09-2025 10:36 AM`)
    const preMatch = str.match(/^(\d{2}[-/]\d{2}[-/]\d{2,4})(?:[\s,]+(.+))?$/);
    if (preMatch) {
      return {
        date: preMatch[1],
        time: (preMatch[2] || "").trim(),
        combined: str,
      };
    }

    const d = new Date(str);
    if (Number.isNaN(d.getTime())) {
      return { date: str, time: "", combined: str };
    }

    const dd = String(d.getDate()).padStart(2, "0");
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const yyyy = d.getFullYear();
    let hours = d.getHours();
    const mins = String(d.getMinutes()).padStart(2, "0");
    const ampm = hours >= 12 ? "PM" : "AM";
    hours = hours % 12 || 12;
    const hh = String(hours).padStart(2, "0");
    const date = `${dd}-${mm}-${yyyy}`;
    const time = `${hh}:${mins} ${ampm}`;
    return { date, time, combined: `${date} ${time}` };
  };

  const formatAgeGender = (report = {}, booking = {}) => {
    const rawAge = report.year || report.age || booking?.age || booking?.year || "";
    const rawGender = report.gender || booking?.gender || "";
    const ageStr = String(rawAge).trim();
    const ageLabel = ageStr && !/[a-zA-Z]/.test(ageStr) ? `${ageStr} Years` : ageStr;
    if (ageLabel && rawGender) return `${ageLabel} / ${rawGender}`;
    return ageLabel || rawGender || "—";
  };

  /* ── Barcode PNG Renderer (Code-128 without raster text) ───────────── */
  async function ensureBarcodePng(code) {
    const key = String(code || "").trim();
    if (!key) return "";
    if (state.barcodePngCache.has(key)) {
      return state.barcodePngCache.get(key);
    }

    // Fast client-side vector-crisp canvas barcode using bundled JsBarcode
    if (typeof window.JsBarcode === "function") {
      try {
        const canvas = document.createElement("canvas");
        window.JsBarcode(canvas, key, {
          format: "CODE128",
          width: 2,
          height: 44,
          displayValue: false,
          margin: 2,
          background: "#ffffff",
          lineColor: "#000000",
        });
        const dataUrl = canvas.toDataURL("image/png");
        if (dataUrl && dataUrl.startsWith("data:image/")) {
          state.barcodePngCache.set(key, dataUrl);
          return dataUrl;
        }
      } catch (err) {
        console.warn("[reportFormat] JsBarcode failed, falling back to API:", key, err?.message);
      }
    }

    try {
      const json = await apiJson("/api/v1/user/generate-barcode?nonumber=true", { number: key });
      const dataUrl = json?.barcode || json?.data?.barcode || "";
      if (dataUrl) {
        state.barcodePngCache.set(key, dataUrl);
        return dataUrl;
      }
    } catch (err) {
      console.warn("[reportFormat] Barcode API fallback failed:", key, err?.message);
    }
    return "";
  }

  /* ── Specimen Barcode + Catalog Method/Instrument Resolvers ─────────── */
  function buildCatalogAndSpecimenLookups() {
    const metaResult = Array.isArray(state.barcodeResult)
      ? state.barcodeResult[0]
      : state.barcodeResult;

    const panelByName = new Map();
    const panelById = new Map();
    const testByName = new Map();
    const testById = new Map();
    const pkgById = new Map();
    const pkgByName = new Map();

    const registerName = (map, rawName, obj) => {
      const exact = normKey(rawName);
      const loose = normLooseKey(rawName);
      if (exact && !map.has(exact)) map.set(exact, obj);
      if (loose && !map.has(loose)) map.set(loose, obj);
    };

    const singleTests = Array.isArray(metaResult?.singleTests) ? metaResult.singleTests : [];
    const panels = Array.isArray(metaResult?.panels) ? metaResult.panels : [];
    const packages = Array.isArray(metaResult?.packages) ? metaResult.packages : [];

    for (const t of singleTests) {
      if (!t) continue;
      if (t._id) testById.set(String(t._id), t);
      if (t.originalTestId) testById.set(String(t.originalTestId), t);
      registerName(testByName, t.Name, t);
      registerName(testByName, t.Short_name, t);
    }

    for (const p of panels) {
      if (!p) continue;
      if (p._id) panelById.set(String(p._id), p);
      if (p.originalPanelId) panelById.set(String(p.originalPanelId), p);
      registerName(panelByName, p.name, p);
      // Map child test names inside panel so test-level checks resolve panel flags too
      for (const child of p.tests || []) {
        if (child && typeof child === "object") {
          registerName(testByName, child.Name || child.Short_name, child);
        }
      }
    }

    for (const pkg of packages) {
      if (!pkg) continue;
      if (pkg._id) pkgById.set(String(pkg._id), pkg);
      if (pkg.originalPackageId) pkgById.set(String(pkg.originalPackageId), pkg);
      registerName(pkgByName, pkg.packageName, pkg);
    }

    // Build specimen barcode mapping entries: exact name/id -> { barcode, sampleType }
    const specimenByExactName = new Map();
    const specimenByLooseName = new Map();
    const specimenEntries = [];

    const addSpecimenMapping = (candidateName, entryInfo) => {
      if (!entryInfo?.barcode) return;
      const exact = normKey(candidateName);
      const loose = normLooseKey(candidateName);
      if (exact && !specimenByExactName.has(exact)) specimenByExactName.set(exact, entryInfo);
      if (loose && !specimenByLooseName.has(loose)) specimenByLooseName.set(loose, entryInfo);
    };

    const rawBarcodes = Array.isArray(metaResult?.barcodes?.barcodes)
      ? metaResult.barcodes.barcodes
      : [];

    for (const bEntry of rawBarcodes) {
      const code = String(bEntry?.barcode || "").trim();
      if (!code) continue;
      const info = { barcode: code, sampleType: String(bEntry?.sampleType || "").trim() };
      specimenEntries.push(info);

      for (const itemName of bEntry.testandpannelArray || []) {
        addSpecimenMapping(itemName, info);
        // If itemName corresponds to a package, also map all its panels & tests
        const pkg = pkgByName.get(normKey(itemName)) || pkgByName.get(normLooseKey(itemName));
        if (pkg) {
          for (const pt of pkg.testIds || []) {
            addSpecimenMapping(pt?.Name || pt?.Short_name, info);
          }
          for (const pp of pkg.pannelIds || []) {
            addSpecimenMapping(pp?.name, info);
          }
        }
      }

      for (const refObj of bEntry.testIds || []) {
        const refId = String(refObj?.id || refObj?._id || "").trim();
        if (!refId) continue;
        const pDoc = panelById.get(refId);
        if (pDoc) {
          addSpecimenMapping(pDoc.name, info);
          for (const ct of pDoc.tests || []) {
            addSpecimenMapping(ct?.Name || ct?.Short_name, info);
          }
        }
        const tDoc = testById.get(refId);
        if (tDoc) {
          addSpecimenMapping(tDoc.Name, info);
          addSpecimenMapping(tDoc.Short_name, info);
        }
        const pkgDoc = pkgById.get(refId);
        if (pkgDoc) {
          addSpecimenMapping(pkgDoc.packageName, info);
          for (const pt of pkgDoc.testIds || []) {
            addSpecimenMapping(pt?.Name || pt?.Short_name, info);
          }
          for (const pp of pkgDoc.pannelIds || []) {
            addSpecimenMapping(pp?.name, info);
          }
        }
      }
    }

    // Supplement from booking.tableData rows in case acceptedBarcode omitted anything
    const tableData = Array.isArray(state.booking?.tableData) ? state.booking.tableData : [];
    for (const row of tableData) {
      const code = String(row?.confirmBarcodeId || row?.barcodeId || "").trim();
      if (!code) continue;
      const info = { barcode: code, sampleType: String(row?.typeOfSample || row?.sampleType || "").trim() };
      if (!specimenEntries.some((s) => s.barcode === code)) {
        specimenEntries.push(info);
      }
      if (row.testName) {
        String(row.testName)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .forEach((name) => addSpecimenMapping(name, info));
      }
    }

    const fallbackPrimaryBarcode =
      specimenEntries[0]?.barcode ||
      (Array.isArray(state.booking?.acceptedbarcode) ? state.booking.acceptedbarcode[0] : "") ||
      state.booking?.bookingId ||
      state.displayReport?.bookingId ||
      "";

    state.catalogMetaLookup = { panelByName, testByName };
    state.specimenLookup = {
      entries: specimenEntries,
      byExact: specimenByExactName,
      byLoose: specimenByLooseName,
      defaultBarcode: String(fallbackPrimaryBarcode || "").trim(),
      defaultSampleType: specimenEntries[0]?.sampleType || "",
    };
  }

  function resolveSpecimenInfoForNames(candidateNames = [], explicitSampleBarcode = "") {
    if (explicitSampleBarcode && String(explicitSampleBarcode).trim()) {
      return { barcode: String(explicitSampleBarcode).trim(), sampleType: "" };
    }
    const lu = state.specimenLookup;
    if (!lu) return { barcode: "", sampleType: "" };

    for (const rawName of candidateNames) {
      const k1 = normKey(rawName);
      if (k1 && lu.byExact.has(k1)) return lu.byExact.get(k1);
      const k2 = normLooseKey(rawName);
      if (k2 && lu.byLoose.has(k2)) return lu.byLoose.get(k2);
    }

    // Token / partial containment match
    for (const rawName of candidateNames) {
      const k2 = normLooseKey(rawName);
      if (!k2 || k2.length < 3) continue;
      for (const [mapKey, entry] of lu.byLoose.entries()) {
        if (mapKey && (mapKey.includes(k2) || k2.includes(mapKey))) {
          return entry;
        }
      }
    }

    return { barcode: lu.defaultBarcode || "", sampleType: lu.defaultSampleType || "" };
  }

  /* ── Test Row Parsing (Multi-Parameter Underline & Method Filter) ────── */
  function parseTestNameInfo(rawTestHtml = "") {
    const raw = String(rawTestHtml ?? "");
    const el = document.createElement("div");
    el.innerHTML = raw;

    const multiHeadingEl = el.querySelector(
      ".multi-parameter-heading-text, .rf0-multiparam-heading-text, u"
    );
    const hasMultiClass = Boolean(
      el.querySelector(".multi-parameter-heading-text, .rf0-multiparam-heading-text") ||
        /multi-parameter-heading/i.test(raw)
    );
    const hasSubParamAttr = Boolean(
      el.querySelector("#parameters, .sub-parameter, .rf0-subparam-name") ||
        /id=["']parameters["']|margin-left\s*:\s*[1-9]|padding-left\s*:\s*[1-9]/i.test(raw)
    );

    const cloned = el.cloneNode(true);
    cloned.querySelectorAll(".methods, .rf0-method-lines, small").forEach((n) => n.remove());
    const labelText = (
      multiHeadingEl?.textContent ||
      cloned.textContent ||
      stripHtmlToText(raw)
    )
      .replace(/\s+/g, " ")
      .trim();

    return {
      label: labelText,
      isExplicitMultiHeading: hasMultiClass,
      hasSubParamIndicator: hasSubParamAttr,
    };
  }

  const isEmptyResultCell = (val) => {
    const txt = stripHtmlToText(val);
    return !txt || txt === "-" || txt === "—";
  };

  function cleanMethodDetailsMarkup(rawHtml = "") {
    const str = String(rawHtml || "").trim();
    if (!str) return "";
    const host = document.createElement("div");
    host.innerHTML = str;
    host.querySelectorAll("script, iframe, object, embed").forEach((n) => n.remove());
    host.querySelectorAll("[style]").forEach((el) => el.removeAttribute("style"));
    host.querySelectorAll("p, div, span, small, strong, em").forEach((el) => {
      if (el.querySelector("img, svg")) return;
      const t = (el.textContent || "").replace(/\u00a0/g, " ").trim();
      if (!t) el.remove();
    });
    const isIgnorableNode = (node) =>
      !node ||
      (node.nodeType === 3 && !(node.textContent || "").replace(/\u00a0/g, " ").trim()) ||
      (node.nodeType === 1 && node.tagName === "BR");
    while (host.firstChild && isIgnorableNode(host.firstChild)) {
      host.removeChild(host.firstChild);
    }
    while (host.lastChild && isIgnorableNode(host.lastChild)) {
      host.removeChild(host.lastChild);
    }
    const cleanText = (host.textContent || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
    return cleanText ? host.innerHTML.trim() : "";
  }

  function resolveFilteredDetailsHtml(cat = {}, testObj = {}) {
    const rawDetails = String(testObj?.details || testObj?.methodDetails || "").trim();
    if (!rawDetails) return "";

    const pmi = state.panelMethodHelpers;
    const catLu = state.catalogMetaLookup;
    const catPanel =
      catLu?.panelByName?.get(normKey(cat.title || cat.panelName || cat.category)) ||
      catLu?.panelByName?.get(normLooseKey(cat.title || cat.panelName || cat.category));
    const parsedName = parseTestNameInfo(testObj.testName || testObj.Name || "").label;
    const singleTestDoc =
      catLu?.testByName?.get(normKey(parsedName)) ||
      catLu?.testByName?.get(normLooseKey(parsedName));

    let flags = { hideMethod: false, hideInstrument: false };
    if (pmi && typeof pmi.resolveEffectiveMethodInstrumentFlags === "function") {
      flags = pmi.resolveEffectiveMethodInstrumentFlags({
        panel: catPanel,
        test: singleTestDoc,
        reportItem: testObj,
      });
    } else {
      flags = {
        hideMethod: Boolean(testObj.hideMethod ?? catPanel?.hideMethod ?? singleTestDoc?.hideMethod),
        hideInstrument: Boolean(
          testObj.hideInstrument ?? catPanel?.hideInstrument ?? singleTestDoc?.hideInstrument
        ),
      };
    }

    if (flags.hideMethod && flags.hideInstrument) return "";
    if (pmi && typeof pmi.filterMethodInstrumentDetailsHtml === "function") {
      return cleanMethodDetailsMarkup(pmi.filterMethodInstrumentDetailsHtml(rawDetails, flags));
    }

    // Minimal inline fallback if module failed to load
    const wrap = document.createElement("div");
    wrap.innerHTML = rawDetails;
    wrap.querySelectorAll("p, div, span").forEach((node) => {
      const txt = (node.textContent || "").trim();
      if (flags.hideMethod && /^method\s*:/i.test(txt)) node.remove();
      if (flags.hideInstrument && /^instrument\s*:/i.test(txt)) node.remove();
    });
    return cleanMethodDetailsMarkup(wrap.innerHTML.trim());
  }

  /* ── Build Logical Sections (Preserving Sub-Parameters & Mixed Barcodes) ─ */
  function buildLogicalReportSections(reportDoc) {
    const categories = Array.isArray(reportDoc?.CategoryAndTest)
      ? reportDoc.CategoryAndTest
      : [];
    const sections = [];

    categories.forEach((cat, catIdx) => {
      if (!cat) return;
      const sectionKey = `sec-${catIdx}`;
      if (state.deletedSections.has(sectionKey)) return;

      const catTitle = cleanString(cat.category);
      const panelTitle = cleanString(cat.title || cat.panelName || cat.category);
      const explicitCatBarcode =
        cleanString(cat.specimenBarcode || cat.barcode || cat.sampleDetails?.barcode || "");
      const sectionDefaultSpecimen = resolveSpecimenInfoForNames(
        [panelTitle, catTitle],
        explicitCatBarcode
      );

      // Documented / Narrative category section
      if (cat.documented && (!Array.isArray(cat.tests) || cat.tests.length === 0)) {
        const docHtml = cleanDocHtml(
          typeof cat.documented === "string"
            ? cat.documented
            : cat.documentedContent || cat.notes || cat.remark || ""
        );
        if (docHtml) {
          sections.push({
            sectionKey,
            catIndex: catIdx,
            category: catTitle,
            title: panelTitle,
            specimenBarcode: sectionDefaultSpecimen.barcode,
            specimenSampleType: sectionDefaultSpecimen.sampleType,
            isDocumentedOnly: true,
            documentedHtml: docHtml,
            tests: [],
            notes: collectCategoryNotes(cat),
          });
        }
        return;
      }

      const rawTests = Array.isArray(cat.tests) ? cat.tests : [];
      if (rawTests.length === 0 && !cat.remark && !cat.notes && !cat.advice && !cat.remarks && !cat.documented) {
        return;
      }

      // First determine per-row multi-parameter role & barcode grouping
      const preparedRows = rawTests.map((t, rowIdx) => {
        const parsed = parseTestNameInfo(t.testName || t.Name || "");
        const valText = stripHtmlToText(t.value ?? "");
        const unitText = stripHtmlToText(t.unit ?? "");
        const refText = stripHtmlToText(t.reference ?? "");
        const isDocRow = Boolean(t.isDocumented || t.documentedContent);
        return {
          raw: t,
          rowIdx,
          rowKey: `${sectionKey}-row-${rowIdx}`,
          label: parsed.label,
          isExplicitMultiHeading: Boolean(t.isMultiParameterHeading || parsed.isExplicitMultiHeading),
          hasSubParamIndicator: parsed.hasSubParamIndicator,
          isDocRow,
          valEmpty: isEmptyResultCell(valText),
          unitEmpty: isEmptyResultCell(unitText),
          refEmpty: isEmptyResultCell(refText),
        };
      });

      // Structural detection: promote heading above sub-parameters even if legacy DB lacks flag
      for (let i = 0; i < preparedRows.length; i++) {
        const row = preparedRows[i];
        if (row.isDocRow) continue;
        if (row.isExplicitMultiHeading) {
          row.isMultiHeading = true;
        } else if (
          row.label &&
          row.valEmpty &&
          row.unitEmpty &&
          row.refEmpty &&
          i + 1 < preparedRows.length &&
          preparedRows[i + 1].hasSubParamIndicator
        ) {
          row.isMultiHeading = true;
        } else {
          row.isMultiHeading = false;
        }
        row.isSubParam = !row.isMultiHeading && row.hasSubParamIndicator;
      }

      // Filter deleted rows and group into atomic test units (keeping multi-param children attached to heading)
      const atomicClusters = [];
      let currentCluster = null;

      for (const row of preparedRows) {
        if (state.deletedRows.has(row.rowKey)) continue;
        const rowBarcodeInfo = row.isSubParam && currentCluster
          ? currentCluster.specimen
          : resolveSpecimenInfoForNames(
              [row.label, panelTitle, catTitle],
              explicitCatBarcode || row.raw?.barcode
            );

        if (row.isMultiHeading) {
          currentCluster = {
            specimen: rowBarcodeInfo.barcode ? rowBarcodeInfo : sectionDefaultSpecimen,
            rows: [row],
          };
          atomicClusters.push(currentCluster);
        } else if (row.isSubParam && currentCluster) {
          currentCluster.rows.push(row);
        } else {
          currentCluster = {
            specimen: rowBarcodeInfo.barcode ? rowBarcodeInfo : sectionDefaultSpecimen,
            rows: [row],
          };
          atomicClusters.push(currentCluster);
        }
      }

      // Split into contiguous barcode segments ONLY when distinct top-level tests differ in barcode
      const contiguousRuns = [];
      for (const cluster of atomicClusters) {
        const code = cluster.specimen.barcode || sectionDefaultSpecimen.barcode;
        const prevRun = contiguousRuns[contiguousRuns.length - 1];
        if (prevRun && prevRun.barcode.toUpperCase() === code.toUpperCase()) {
          prevRun.rows.push(...cluster.rows);
        } else {
          contiguousRuns.push({
            barcode: code,
            sampleType: cluster.specimen.sampleType || sectionDefaultSpecimen.sampleType,
            rows: [...cluster.rows],
          });
        }
      }

      if (contiguousRuns.length === 0) {
        // Still keep section if it carries notes or documented content
        const notes = collectCategoryNotes(cat);
        const docHtml = cleanDocHtml(
          typeof cat.documented === "string" ? cat.documented : cat.documentedContent || ""
        );
        if (notes.length > 0 || docHtml) {
          sections.push({
            sectionKey,
            catIndex: catIdx,
            category: catTitle,
            title: panelTitle,
            specimenBarcode: sectionDefaultSpecimen.barcode,
            specimenSampleType: sectionDefaultSpecimen.sampleType,
            tests: [],
            documentedHtml: docHtml,
            notes,
          });
        }
        return;
      }

      contiguousRuns.forEach((run, runIdx) => {
        const isLastRun = runIdx === contiguousRuns.length - 1;
        sections.push({
          sectionKey: runIdx === 0 ? sectionKey : `${sectionKey}-split-${runIdx}`,
          catIndex: catIdx,
          category: runIdx === 0 ? catTitle : "",
          title: panelTitle,
          isSplitContinuation: runIdx > 0,
          specimenBarcode: run.barcode,
          specimenSampleType: run.sampleType,
          tests: run.rows,
          documentedHtml: isLastRun
            ? cleanDocHtml(
                typeof cat.documented === "string"
                  ? cat.documented
                  : cat.documentedContent || ""
              )
            : "",
          notes: isLastRun ? collectCategoryNotes(cat) : [],
        });
      });
    });

    // Include `MoreDetails` as clean narrative section at the end if populated
    const moreHtml = cleanDocHtml(reportDoc?.MoreDetails || "");
    if (moreHtml && !state.deletedSections.has("sec-more-details")) {
      sections.push({
        sectionKey: "sec-more-details",
        catIndex: categories.length,
        category: "",
        title: "ADDITIONAL FINDINGS / NOTES",
        specimenBarcode: state.specimenLookup?.defaultBarcode || "",
        specimenSampleType: state.specimenLookup?.defaultSampleType || "",
        isDocumentedOnly: true,
        documentedHtml: moreHtml,
        tests: [],
        notes: [],
      });
    }

    return sections;
  }

  function cleanString(v) {
    return String(v ?? "").replace(/\s+/g, " ").trim();
  }

  function collectCategoryNotes(cat = {}) {
    const items = [];
    const pushNote = (label, rawVal) => {
      const txt = stripHtmlToText(rawVal);
      if (txt) items.push({ label, html: esc(txt) });
    };
    pushNote("Remark:", cat.remark);
    pushNote("Notes:", cat.notes);
    pushNote("Advice:", cat.advice);
    pushNote("Remarks:", cat.remarks);
    return items;
  }

  function cleanDocHtml(raw = "") {
    const str = String(raw || "").trim();
    if (!str) return "";
    const host = document.createElement("div");
    host.innerHTML = str;
    host.querySelectorAll("script, iframe, object, embed").forEach((n) => n.remove());
    host.querySelectorAll("[style]").forEach((el) => {
      el.style.marginLeft = "";
      el.style.width = "";
      if (el.tagName === "TABLE") {
        el.style.width = "100%";
      }
    });
    return host.innerHTML.trim();
  }

  /* ── Evaluate Row & Render Table Row HTML ───────────────────────────── */
  function buildResultRowHtml(rowEntry, catMeta, { includeDelete = true } = {}) {
    const { raw, rowKey, label, isMultiHeading, isSubParam } = rowEntry;
    const methodHtml = resolveFilteredDetailsHtml(catMeta, raw);

    if (rowEntry.isDocRow) {
      const content = cleanDocHtml(raw.documentedContent || raw.value || "");
      return `
        <tr class="rf0-doc-row" data-row-key="${esc(rowKey)}">
          <td colspan="4" class="rf0-doc-cell">
            <div class="rf0-doc-content documented-content">${content}</div>
          </td>
        </tr>
      `;
    }

    if (isMultiHeading) {
      const delBtn = includeDelete
        ? `<button type="button" class="rf0-row-del-btn noprint" data-del-row="${esc(rowKey)}" title="Hide row">&times;</button>`
        : "";
      return `
        <tr class="rf0-multiparam-heading-row multi-parameter-heading-row" data-multiparam-heading="true" data-row-key="${esc(rowKey)}">
          <td class="rf0-col-test">
            <span class="rf0-multiparam-heading-text multi-parameter-heading-text">${esc(label)}</span>
            ${methodHtml ? `<div class="rf0-method-lines">${methodHtml}</div>` : ""}
          </td>
          <td class="rf0-col-val"></td>
          <td class="rf0-col-unit"></td>
          <td class="rf0-col-ref">${delBtn}</td>
        </tr>
      `;
    }

    const valStr = String(raw.value ?? "").replace(/\s+$/g, "").trim();
    const unitStr = stripHtmlToText(raw.unit ?? "");
    const refText = formatReferenceCellText(raw.reference ?? "");

    const evalRes = evaluateTestAbnormality(raw, label, valStr, raw.reference ?? "");
    const isAbnormal = Boolean(evalRes.isAbnormal);
    const flag = state.prefs.HighLow ? evalRes.flag : "";

    const rowClasses = [
      isSubParam ? "rf0-subparam-row" : "rf0-result-row",
      isAbnormal ? "rf0-row-abnormal" : "",
      isAbnormal && state.prefs.BoldRow ? "rf0-row-bold" : "",
      isAbnormal && state.prefs.HLinred ? "rf0-row-red" : "",
    ]
      .filter(Boolean)
      .join(" ");

    const delBtn = includeDelete
      ? `<button type="button" class="rf0-row-del-btn noprint" data-del-row="${esc(rowKey)}" title="Hide row">&times;</button>`
      : "";

    return `
      <tr class="${rowClasses}" data-abnormal="${isAbnormal ? "true" : "false"}" data-row-key="${esc(rowKey)}">
        <td class="rf0-col-test">
          <span class="${isSubParam ? "rf0-subparam-name" : "rf0-test-title"}">${esc(label)}</span>
          ${methodHtml ? `<div class="rf0-method-lines">${methodHtml}</div>` : ""}
        </td>
        <td class="rf0-col-val">
          <span class="rf0-val-wrap">
            <span class="rf0-flag ${flag ? "" : "rf0-flag-empty"}">${esc(flag)}</span>
            <span class="rf0-val-text">${esc(valStr)}</span>
          </span>
        </td>
        <td class="rf0-col-unit">${esc(unitStr)}</td>
        <td class="rf0-col-ref">${esc(refText)}${delBtn}</td>
      </tr>
    `;
  }

  function formatReferenceCellText(rawRef = "") {
    const raw = String(rawRef ?? "").trim();
    if (!raw) return "";
    // Convert HTML line breaks / paragraphs cleanly into multi-line intervals
    const withNewlines = raw
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(?:p|div|li)>/gi, "\n")
      .replace(/<[^>]+>/g, " ");
    const decoded = new DOMParser().parseFromString(withNewlines, "text/html").documentElement.textContent || withNewlines;
    return decoded
      .split(/\r?\n/)
      .map((l) => l.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join("\n");
  }

  function evaluateTestAbnormality(rawTest, label, valStr, refRaw) {
    const h = helpers();
    if (typeof h.evaluateLegacyTestAbnormal === "function") {
      try {
        const res = h.evaluateLegacyTestAbnormal(
          { ...rawTest, testName: label, value: valStr, reference: refRaw },
          state.displayReport || {}
        );
        if (res && typeof res.isAbnormal === "boolean") {
          return {
            isAbnormal: res.isAbnormal,
            flag: res.flag === "H" || res.flag === "L" ? res.flag : "",
          };
        }
      } catch (_) {
        // fallback below
      }
    }

    if (typeof state.clinicalEvaluator === "function") {
      try {
        const dbFlag = /^(H|L)$/i.test(String(rawTest?.highLow || "").trim())
          ? String(rawTest.highLow).trim().toUpperCase()
          : "";
        return state.clinicalEvaluator({
          value: valStr,
          reference: refRaw,
          testName: label,
          gender: state.displayReport?.gender || "",
          age: state.displayReport?.year || "",
          referenceType: rawTest?.referenceType || "",
          dbIsAbnormal: Boolean(rawTest?.isBold || rawTest?.isAbnormal || dbFlag),
          dbFlag,
        });
      } catch (_) {
        // fallback below
      }
    }

    const dbFlag = /^(H|L)$/i.test(String(rawTest?.highLow || "").trim())
      ? String(rawTest.highLow).trim().toUpperCase()
      : "";
    return {
      isAbnormal: Boolean(rawTest?.isBold || rawTest?.isAbnormal || dbFlag),
      flag: dbFlag,
    };
  }

  /* ── Build Header, Section, & Footer Markups ────────────────────────── */
  function extractPatientMetadata() {
    const r = state.displayReport || state.fullReport || {};
    const b = state.booking || {};
    const h = helpers();

    const patientName = cleanString(r.patientName || b.patientName || "");
    const ageSex =
      typeof h.resolveHeaderAgeSex === "function"
        ? h.resolveHeaderAgeSex(r, b) || formatAgeGender(r, b)
        : formatAgeGender(r, b);
    const referredBy =
      typeof h.resolveHeaderDoctorName === "function"
        ? h.resolveHeaderDoctorName(r, b)
        : cleanString(r.referredBy || b.referredBy || "Dr. SELF");
    const regNo = cleanString(r.regNo || r.bookingId || b.bookingId || "");
    const labName =
      typeof h.resolveHeaderLabName === "function"
        ? h.resolveHeaderLabName(r, b, state.user)
        : cleanString(
            r.labName || r.resolvedLabName || r.savedLab || b.labName || b.resolvedLabName || b.savedLab || r.subFranchisee || r.franchisee || b.subFranchisee || b.franchisee || r.createdbyuser || b.createdbyuser || state.user?.tenantId?.name || state.user?.labName || state.user?.fullName || ""
          );

    const investigations =
      typeof h.resolveHeaderInvestigationsText === "function"
        ? h.resolveHeaderInvestigationsText(r, b)
        : (r.CategoryAndTest || [])
            .map((c) => cleanString(c.title || c.panelName || c.category))
            .filter(Boolean)
            .join(", ");

    const regDT = formatDateTimeParts(r.registeredOn || b.createdAt || r.createdAt);
    const colDT = formatDateTimeParts(r.collectedOn || b.collectedAt || r.registeredOn);
    const recDT = formatDateTimeParts(r.receivedOn || b.receivedAt || r.registeredOn);
    const repDT = formatDateTimeParts(r.reportedOn || r.updatedAt || new Date().toISOString());

    return {
      patientName,
      ageSex,
      referredBy,
      regNo,
      labName,
      investigations,
      regDT,
      colDT,
      recDT,
      repDT,
    };
  }

  function buildHeaderCardHtml({
    barcodeCode = "",
    barcodeImgSrc = "",
    forServer = false,
  } = {}) {
    const meta = extractPatientMetadata();
    const bodyPx = Math.max(9.5, Math.min(13, parseNum(state.prefs.selectedFontSize, 11.5)));
    const headerFontPx = Math.max(9.5, Math.min(11.5, Number((bodyPx * 0.92).toFixed(1))));
    const showInvest = Boolean(state.prefs.showInvest && meta.investigations);
    const hideLayer = state.layerOneTenant;

    const code = barcodeCode || state.specimenLookup?.defaultBarcode || meta.regNo;
    const imgSrc = barcodeImgSrc || state.barcodePngCache.get(code) || "";

    const row = (label, field, value, { bold = false, layerHide = false } = {}) => {
      if (forServer && layerHide) return "";
      const cls = layerHide && hideLayer ? "forhide" : "";
      return `
        <tr class="${cls}">
          <td class="rf0-meta-label">${esc(label)}</td>
          <td class="rf0-meta-val ${bold ? "is-bold" : ""}" data-rf0-field="${esc(field)}">${esc(
        value || "—"
      )}</td>
        </tr>
      `;
    };

    const dtRow = (label, field, dt, { layerHide = false } = {}) => {
      if (forServer && layerHide) return "";
      const cls = layerHide && hideLayer ? "forhide" : "";
      return `
        <tr class="${cls}">
          <td class="rf0-meta-label">${esc(label)}</td>
          <td class="rf0-dt-date" data-rf0-field="${esc(field)}">${esc(
        dt.combined || dt.date || "—"
      )}</td>
          <td class="rf0-dt-time"></td>
        </tr>
      `;
    };

    // Note: Keep date and time neatly side-by-side visually in two cells while preserving full datetime attribute
    const screenDtRow = (label, field, dt, { layerHide = false } = {}) => {
      if (forServer && layerHide) return "";
      const cls = layerHide && hideLayer ? "forhide" : "";
      return `
        <tr class="${cls}">
          <td class="rf0-meta-label">${esc(label)}</td>
          <td class="rf0-dt-date" data-rf0-field="${esc(field)}">${esc(dt.date || "—")}</td>
          <td class="rf0-dt-time">${esc(dt.time || "")}</td>
        </tr>
      `;
    };

    return `
      <div class="rf0-header-card" style="font-size:${headerFontPx}px;">
        <table class="rf0-header-grid">
          <tr>
            <td class="rf0-header-col-left">
              <table class="rf0-meta-table" style="font-size:${headerFontPx}px;">
                ${row("Patient Name:", "patientName", meta.patientName, { bold: true })}
                ${row("Age / Sex:", "ageSex", meta.ageSex)}
                ${row("Referred By:", "referredBy", meta.referredBy)}
                ${row("Reg. no:", "regNo", meta.regNo, { bold: true })}
                ${row("Lab Name:", "labName", meta.labName)}
              </table>
            </td>
            <td class="rf0-header-col-mid">
              <table class="rf0-meta-table" style="font-size:${headerFontPx}px;">
                ${
                  forServer
                    ? dtRow("Registered on:", "registeredOn", meta.regDT)
                    : screenDtRow("Registered on:", "registeredOn", meta.regDT)
                }
                ${
                  forServer
                    ? dtRow("Collected on:", "collectedOn", meta.colDT, { layerHide: true })
                    : screenDtRow("Collected on:", "collectedOn", meta.colDT, { layerHide: true })
                }
                ${
                  forServer
                    ? dtRow("Received on:", "receivedOn", meta.recDT, { layerHide: true })
                    : screenDtRow("Received on:", "receivedOn", meta.recDT, { layerHide: true })
                }
                ${
                  forServer
                    ? dtRow("Reported on:", "reportedOn", meta.repDT)
                    : screenDtRow("Reported on:", "reportedOn", meta.repDT)
                }
              </table>
            </td>
            <td class="rf0-header-col-right">
              <div class="rf0-barcode-box">
                ${
                  imgSrc
                    ? `<img class="rf0-barcode-img" id="barcode" src="${imgSrc}" data-barcode-code="${esc(
                        code
                      )}" data-barcode-has-text="false" alt="Barcode ${esc(code)}" />`
                    : ""
                }
                ${
                  code
                    ? `<div class="rf0-barcode-text" data-rf0-field="barcodeCode">${esc(
                        code
                      )}</div>`
                    : ""
                }
              </div>
            </td>
          </tr>
        </table>
        ${
          showInvest
            ? `<div class="rf0-invest-row" style="font-size:${headerFontPx}px;">
                 <strong>Investigations:</strong>
                 <span data-rf0-field="investigations">${esc(meta.investigations)}</span>
               </div>`
            : ""
        }
      </div>
    `;
  }

  function buildFooterHtml({ pageNumber = 1, totalPages = 1, forServer = false } = {}) {
    const p = state.prefs;
    const docs = state.doctors || {};
    const sigHiddenClass = state.signedOffEffective && state.qrCodeDataUrl ? "click qr-div rf0-qr-block" : "sign click qr-div rf0-qr-block";

    const qrImgHtml = state.qrCodeDataUrl
      ? `<img id="qrimg" src="${state.qrCodeDataUrl}" style="display:${
          state.signedOffEffective ? "block" : "none"
        };" alt="Verification QR" />`
      : `<img id="qrimg" src="" style="display:none;" alt="Verification QR" />`;

    const buildSigBlock = (cls, id, enabled, imgSrc, textHtml, defaultTitle) => {
      if (!enabled) return "";
      const cleanImg = cleanString(imgSrc);
      const lines = stripHtmlToText(textHtml || "")
        .split(/\s*\|\s*|\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const safeTextLines = textHtml
        ? String(textHtml)
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<\/(?:p|div)>/gi, "\n")
            .replace(/<[^>]+>/g, " ")
            .split(/\r?\n/)
            .map((l) => l.replace(/\s+/g, " ").trim())
            .filter(Boolean)
        : [];
      const finalLines = safeTextLines.length ? safeTextLines : lines.length ? lines : [defaultTitle];
      if (!cleanImg && !textHtml) return "";
      return `
        <div class="left-sign ${cls} rf0-sig-card" data-sig-slot="${esc(
          id === "labincharge" ? "lab" : id === "firstdoctor" ? "doc1" : "doc2"
        )}">
          ${cleanImg ? `<img src="${esc(cleanImg)}" alt="${esc(finalLines[0] || defaultTitle)}" />` : ""}
          ${finalLines
            .map((line, i) =>
              i === 0
                ? `<div class="rf0-sig-name" id="${esc(id)}">${esc(line)}</div>`
                : `<div class="rf0-sig-line">${esc(line)}</div>`
            )
            .join("")}
        </div>
      `;
    };

    const sigLab = buildSigBlock(
      "labincharge rf0-sig-lab",
      "labincharge",
      Boolean(p.showlab),
      p.fileInputLab || docs.labinchargesign,
      p.fileInputLabtext || docs.labinchargeinfo,
      "Lab Incharge"
    );
    const sigDoc1 = buildSigBlock(
      "firstdoctor rf0-sig-doc1",
      "firstdoctor",
      p.showdoctorfirst !== false,
      p.fileInputDoctorleft || docs.firstdoctorsign,
      p.fileInputDoctorlefttext || docs.firstdoctorsigninfo,
      "Pathologist"
    );
    const sigDoc2 = buildSigBlock(
      "seconddoctor rf0-sig-doc2",
      "seconddoctor",
      p.showdoctorsecond !== false,
      p.fileInputDoctorright || docs.seconddoctorsign,
      p.fileInputDoctorrighttext || docs.seconddoctorsigninfo,
      "Consultant"
    );

    const hasSignatures = Boolean(sigLab || sigDoc1 || sigDoc2);

    return `
      <div class="rf0-footer-flex signed-off-div">
        <div class="${sigHiddenClass}">${qrImgHtml}</div>
        <div class="rf0-signatures-row signed-off-div2" data-rf0-sig-stage="true">
          ${hasSignatures ? `${sigLab}${sigDoc1}${sigDoc2}` : ""}
        </div>
        ${
          forServer
            ? ""
            : `<div class="rf0-page-number">Page ${pageNumber} of ${totalPages}</div>`
        }
      </div>
    `;
  }

  function applyCustomSignatureLayoutToSheetFooter(footerEl) {
    const h = helpers();
    const sl = state.prefs.signatureLayout;
    if (!sl || !(sl.isCustom || sl.footer?.isCustom)) return;
    if (typeof h.applySignatureLayoutToFooterContainer === "function") {
      try {
        h.applySignatureLayoutToFooterContainer(footerEl, sl, {
          showlab: state.prefs.showlab,
          showdoctorfirst: state.prefs.showdoctorfirst,
          showdoctorsecond: state.prefs.showdoctorsecond,
        });
      } catch (_) {
        // non-fatal
      }
    }
  }

  /* ── Compute Exact Heights & Margins Matching PDF Engine ────────────── */
  function computeSheetLayoutMetrics() {
    const p = state.prefs;
    const headerMarginPx = Math.max(0, cmToPx(parseNum(p.headermargin, 2.8)));
    const footerMarginPx = Math.max(0, cmToPx(parseNum(p.footermargin, 1)));
    const leftMarginPx = BASE_SIDE_MARGIN_PX + Math.max(0, cmToPx(parseNum(p.marginLeft, 0)));
    const rightMarginPx = BASE_SIDE_MARGIN_PX + Math.max(0, cmToPx(parseNum(p.marginRight, 0)));

    const meta = extractPatientMetadata();
    const hasInvestRow = Boolean(p.showInvest && meta.investigations);
    const investExtra = hasInvestRow
      ? Math.min(48, Math.max(22, Math.ceil(meta.investigations.length / 68) * 14 + 10))
      : 0;
    const headerCardH = state.layerOneTenant ? 98 : 112;
    const totalHeaderReserve = Math.round(headerMarginPx + headerCardH + investExtra + 8);

    const hasSigs = Boolean(
      (p.showlab && (p.fileInputLab || p.fileInputLabtext)) ||
        (p.showdoctorfirst !== false && (p.fileInputDoctorleft || p.fileInputDoctorlefttext)) ||
        (p.showdoctorsecond !== false && (p.fileInputDoctorright || p.fileInputDoctorrighttext))
    );
    const hasQr = Boolean(state.signedOffEffective && state.qrCodeDataUrl);
    const footerCardH = hasSigs ? 88 : hasQr ? 74 : 38;
    const totalFooterReserve = Math.round(footerMarginPx + footerCardH + 14);

    const contentWidthPx = Math.max(380, PAGE_W_PX - leftMarginPx - rightMarginPx);
    const maxBodyHeightPx = Math.max(320, PAGE_H_PX - totalHeaderReserve - totalFooterReserve);

    return {
      headerMarginPx,
      footerMarginPx,
      leftMarginPx,
      rightMarginPx,
      contentWidthPx,
      maxBodyHeightPx,
    };
  }

  /* ── Section DOM Builder for Canonical & Paginated Rendering ─────────── */
  function renderSectionHeadingsHtml(sec, { isContinued = false } = {}) {
    const fontSize = parseNum(state.prefs.selectedFontSize, 11.5);
    const catSameAsTitle =
      normKey(sec.category) && normKey(sec.category) === normKey(sec.title);
    const showCategory =
      !isContinued &&
      !state.prefs.hideCategories &&
      sec.category &&
      !catSameAsTitle;

    const catHtml = showCategory
      ? `<div class="rf0-category-heading" style="font-size:${(fontSize * 1.12).toFixed(
          1
        )}px;">${esc(sec.category)}</div>`
      : "";

    const panelTitleText = sec.title
      ? isContinued
        ? `${sec.title} (Contd.)`
        : sec.title
      : "";
    const panelHtml = panelTitleText
      ? `<div class="rf0-panel-heading" style="font-size:${(fontSize * 1.14).toFixed(
          1
        )}px;">${esc(panelTitleText)}</div>`
      : "";

    return `${catHtml}${panelHtml}`;
  }

  function renderTableTheadHtml() {
    if (state.prefs.hideTableHeadings) return "";
    const fontSize = parseNum(state.prefs.selectedFontSize, 11.5);
    const thSize = Math.max(9.5, fontSize * 0.96).toFixed(1);
    return `
      <thead>
        <tr>
          <th class="rf0-col-test" style="font-size:${thSize}px;">Test Name</th>
          <th class="rf0-col-val" style="font-size:${thSize}px;">Value</th>
          <th class="rf0-col-unit" style="font-size:${thSize}px;">Unit</th>
          <th class="rf0-col-ref" style="font-size:${thSize}px;">Reference</th>
        </tr>
      </thead>
    `;
  }

  function renderNotesAndDividerHtml(sec) {
    const fontSize = parseNum(state.prefs.selectedFontSize, 11.5);
    const noteSize = Math.max(9.5, fontSize * 0.92).toFixed(1);
    const docSize = Math.max(9.5, fontSize * 0.95).toFixed(1);

    const docHtml = sec.documentedHtml
      ? `<div class="rf0-doc-content documented-content" style="font-size:${docSize}px;">${sec.documentedHtml}</div>`
      : "";

    const notesHtml =
      sec.notes && sec.notes.length
        ? `<div class="rf0-notes-block" style="font-size:${noteSize}px;">
             ${sec.notes
               .map(
                 (n) =>
                   `<div class="rf0-note-row"><span class="rf0-note-label">${esc(
                     n.label
                   )}</span><span>${n.html}</span></div>`
               )
               .join("")}
           </div>`
        : "";

    return `${docHtml}${notesHtml}<div class="rf0-section-divider"></div>`;
  }

  function renderCanonicalSectionHtml(sec) {
    const barcodeAttr = esc(sec.specimenBarcode || "");
    const barcodeImgAttr = esc(state.barcodePngCache.get(sec.specimenBarcode) || "");
    const sampleAttr = esc(sec.specimenSampleType || "");
    const headingHtml = renderSectionHeadingsHtml(sec);

    let tableHtml = "";
    if (sec.tests && sec.tests.length > 0) {
      const rowsHtml = sec.tests
        .map((r) => buildResultRowHtml(r, sec, { includeDelete: false }))
        .join("");
      tableHtml = `
        <table class="rf0-table">
          ${renderTableTheadHtml()}
          <tbody>${rowsHtml}</tbody>
        </table>
      `;
    }

    return `
      <section class="rf0-section category-div"
               data-specimen-barcode="${barcodeAttr}"
               data-specimen-barcode-img="${barcodeImgAttr}"
               data-specimen-sample="${sampleAttr}">
        ${headingHtml}
        ${tableHtml}
        ${renderNotesAndDividerHtml(sec)}
      </section>
    `;
  }

  /* ── Apply Live Screen Typography / Row Spacing CSS ──────────────────── */
  function syncDynamicPreviewStyleTag() {
    let styleEl = document.getElementById("rf0DynamicPreviewStyles");
    if (!styleEl) {
      styleEl = document.createElement("style");
      styleEl.id = "rf0DynamicPreviewStyles";
      document.head.appendChild(styleEl);
    }

    const fontStack = resolveFontStack(state.prefs.selectedFontFamily);
    const fontSize = Math.max(8.5, Math.min(16, parseNum(state.prefs.selectedFontSize, 11.5)));
    const pmi = state.panelMethodHelpers;
    const methodPx =
      pmi && typeof pmi.computeMethodInstrumentFontSizePx === "function"
        ? pmi.computeMethodInstrumentFontSizePx(fontSize, 6)
        : Math.max(6, fontSize - 3);
    const rowPadY = Math.max(1.0, Math.min(4.5, parseNum(state.prefs.RowSpacing, 6) * 0.22)).toFixed(1);

    styleEl.textContent = `
      .rf0-sheet, .rf0-measure-host {
        font-family: ${fontStack};
        font-size: ${fontSize}px;
        font-variant-numeric: tabular-nums;
      }
      .rf0-table td {
        font-size: ${fontSize}px;
        line-height: 1.18;
        padding-top: ${rowPadY}px;
        padding-bottom: ${rowPadY}px;
      }
      .rf0-table thead th {
        padding-top: ${Math.max(2.5, Number(rowPadY) + 1.2).toFixed(1)}px;
        padding-bottom: ${Math.max(2.5, Number(rowPadY) + 1.2).toFixed(1)}px;
      }
      tr.rf0-multiparam-heading-row td.rf0-col-test {
        padding-top: ${(Number(rowPadY) + 1.8).toFixed(1)}px;
        padding-bottom: 1px;
      }
      .rf0-method-lines,
      .rf0-method-lines p,
      .rf0-method-lines div,
      .rf0-method-lines span,
      .rf0-method-lines .methods,
      tr.rf0-method-row td,
      tr.method-row td,
      tr.instrument-row td {
        font-size: ${methodPx}px !important;
        line-height: 1.12 !important;
      }
      .rf0-sheet-bg {
        display: ${state.prefs.backgroundImageUrl ? "block" : "none"};
      }
    `;
  }

  /* ── True Height-Aware A4 Screen Pagination Engine ──────────────────── */
  function paginateAndRenderSheets() {
    syncDynamicPreviewStyleTag();
    const sections = buildLogicalReportSections(state.displayReport);

    // Precompute canonical server HTML blocks right away
    state.canonicalSectionsHtml = sections.map(renderCanonicalSectionHtml).join("\n");
    state.canonicalHeaderHtml = buildHeaderCardHtml({
      barcodeCode: state.specimenLookup?.defaultBarcode || "",
      barcodeImgSrc: state.barcodePngCache.get(state.specimenLookup?.defaultBarcode || "") || "",
      forServer: true,
    });
    state.canonicalFooterHtml = buildFooterHtml({ forServer: true });

    const container = document.getElementById("rf0PagesContainer");
    const measureHost = document.getElementById("rf0MeasureHost");
    if (!container || !measureHost) return;

    container.innerHTML = "";
    if (sections.length === 0) {
      container.innerHTML = `
        <div class="rf0-empty-state">
          <h3 style="margin:0 0 8px;">No tests selected or available to display</h3>
          <p style="margin:0;font-size:13px;">Use <strong>Select Tests</strong> to include parameters or reload the report.</p>
        </div>
      `;
      updateTopStatusUi(0, sections);
      return;
    }

    const metrics = computeSheetLayoutMetrics();
    measureHost.style.width = `${metrics.contentWidthPx}px`;

    const measureHtmlHeight = (html) => {
      measureHost.innerHTML = `<div class="rf0-sheet-body" style="padding-top:0;">${html}</div>`;
      return Math.ceil(measureHost.getBoundingClientRect().height);
    };

    const theadHtml = renderTableTheadHtml();
    const theadHeight = theadHtml
      ? measureHtmlHeight(`<table class="rf0-table">${theadHtml}</table>`)
      : 0;

    const pages = [];
    const startPage = (barcode, sampleType) => {
      const p = {
        barcode: barcode || state.specimenLookup?.defaultBarcode || "",
        sampleType: sampleType || "",
        fragments: [],
        usedHeight: 0,
      };
      pages.push(p);
      return p;
    };

    let curPage = startPage(sections[0].specimenBarcode, sections[0].specimenSampleType);

    for (const sec of sections) {
      const secBarcode = sec.specimenBarcode || curPage.barcode;
      // Change header barcode cleanly on specimen transition
      if (
        curPage.usedHeight > 0 &&
        secBarcode &&
        curPage.barcode &&
        secBarcode.toUpperCase() !== curPage.barcode.toUpperCase()
      ) {
        curPage = startPage(secBarcode, sec.specimenSampleType);
      } else if (!curPage.barcode && secBarcode) {
        curPage.barcode = secBarcode;
      }

      const controlsHtml = `
        <div class="rf0-section-controls noprint">
          ${
            sec.specimenBarcode
              ? `<span class="rf0-sec-specimen-tag" title="Specimen barcode for this section"><i class="fa-solid fa-barcode"></i> ${esc(
                  sec.specimenBarcode
                )}</span>`
              : ""
          }
          <button type="button" class="rf0-mini-del-btn" data-del-section="${esc(
            sec.sectionKey
          )}" title="Hide this section">&times; Hide</button>
        </div>
      `;

      const headingHtml = renderSectionHeadingsHtml(sec, { isContinued: false });
      const contHeadingHtml = renderSectionHeadingsHtml(sec, { isContinued: true });
      const headingH = headingHtml ? measureHtmlHeight(headingHtml) : 0;

      // Case A: Documented / Narrative standalone section
      if (sec.isDocumentedOnly || !sec.tests || sec.tests.length === 0) {
        const tailHtml = renderNotesAndDividerHtml(sec);
        const fullHtml = `<section class="rf0-section category-div">${controlsHtml}${headingHtml}${tailHtml}</section>`;
        const fullH = measureHtmlHeight(fullHtml);
        if (curPage.usedHeight > 0 && curPage.usedHeight + fullH > metrics.maxBodyHeightPx) {
          curPage = startPage(secBarcode, sec.specimenSampleType);
        }
        curPage.fragments.push(fullHtml);
        curPage.usedHeight += fullH + 10;
        continue;
      }

      // Build atomic row clusters (keeping multi-param heading glued to its first sub-parameter)
      const rowClusters = [];
      let i = 0;
      while (i < sec.tests.length) {
        const row = sec.tests[i];
        if (row.isMultiHeading && i + 1 < sec.tests.length && sec.tests[i + 1].isSubParam) {
          const gluedRowsHtml =
            buildResultRowHtml(row, sec) + buildResultRowHtml(sec.tests[i + 1], sec);
          rowClusters.push({ rowsHtml: gluedRowsHtml });
          i += 2;
        } else {
          rowClusters.push({ rowsHtml: buildResultRowHtml(row, sec) });
          i += 1;
        }
      }

      // Measure each row cluster inside matching table width
      for (const cl of rowClusters) {
        cl.height = measureHtmlHeight(`<table class="rf0-table"><tbody>${cl.rowsHtml}</tbody></table>`);
      }

      const tailHtml = renderNotesAndDividerHtml(sec);
      const tailH = measureHtmlHeight(tailHtml);

      let clusterCursor = 0;
      let chunkIdx = 0;

      while (clusterCursor < rowClusters.length) {
        const isFirstChunk = chunkIdx === 0;
        const activeHead = isFirstChunk ? headingHtml : contHeadingHtml;
        const activeHeadH = isFirstChunk ? headingH : measureHtmlHeight(contHeadingHtml);
        const minFirstPieceH =
          activeHeadH + theadHeight + rowClusters[clusterCursor].height + 8;

        if (curPage.usedHeight > 0 && curPage.usedHeight + minFirstPieceH > metrics.maxBodyHeightPx) {
          curPage = startPage(secBarcode, sec.specimenSampleType);
        }

        let chunkRowsHtml = "";
        let chunkHeight = activeHeadH + theadHeight;
        let placedAny = false;

        while (clusterCursor < rowClusters.length) {
          const nextCl = rowClusters[clusterCursor];
          const isLastCluster = clusterCursor === rowClusters.length - 1;
          const reserveTail = isLastCluster ? tailH : 0;

          if (
            placedAny &&
            curPage.usedHeight + chunkHeight + nextCl.height + reserveTail > metrics.maxBodyHeightPx
          ) {
            break;
          }
          chunkRowsHtml += nextCl.rowsHtml;
          chunkHeight += nextCl.height;
          clusterCursor += 1;
          placedAny = true;
        }

        const includesTail = clusterCursor >= rowClusters.length;
        const chunkHtml = `
          <section class="rf0-section category-div">
            ${isFirstChunk ? controlsHtml : ""}
            ${activeHead}
            <table class="rf0-table">
              ${theadHtml}
              <tbody>${chunkRowsHtml}</tbody>
            </table>
            ${includesTail ? tailHtml : ""}
          </section>
        `;
        curPage.fragments.push(chunkHtml);
        curPage.usedHeight += chunkHeight + (includesTail ? tailH + 10 : 8);
        chunkIdx += 1;
      }
    }

    measureHost.innerHTML = "";
    state.renderedPages = pages;
    state.currentTotalPages = pages.length;

    const total = pages.length;
    pages.forEach((p, idx) => {
      const isLastSheet = idx === total - 1;
      const sheet = document.createElement("article");
      sheet.className = isLastSheet ? "rf0-sheet is-last-sheet" : "rf0-sheet";
      sheet.dataset.pageIndex = String(idx + 1);
      sheet.dataset.specimenBarcode = p.barcode;

      const bgHtml = state.letterheadPreviewUrl
        ? `<img class="rf0-sheet-bg" src="${esc(state.letterheadPreviewUrl)}" alt="Letterhead Background" />`
        : "";

      const headerCard = buildHeaderCardHtml({
        barcodeCode: p.barcode,
        barcodeImgSrc: state.barcodePngCache.get(p.barcode) || "",
        forServer: false,
      });

      const footerHtml = buildFooterHtml({
        pageNumber: idx + 1,
        totalPages: total,
        forServer: false,
      });

      const bodyFragmentsHtml = `${p.fragments.join("\n")}${isLastSheet ? END_OF_REPORT_HTML : ""}`;

      sheet.innerHTML = `
        ${bgHtml}
        <div class="rf0-sheet-layer" style="padding:${Math.round(
          metrics.headerMarginPx
        )}px ${Math.round(metrics.rightMarginPx)}px ${Math.round(
        metrics.footerMarginPx + 10
      )}px ${Math.round(metrics.leftMarginPx)}px;">
          <div class="rf0-sheet-header">${headerCard}</div>
          <div class="rf0-sheet-body">${bodyFragmentsHtml}</div>
          <div class="rf0-sheet-footer">${footerHtml}</div>
        </div>
      `;

      container.appendChild(sheet);
      const footerSlot = sheet.querySelector(".rf0-sheet-footer");
      if (footerSlot) applyCustomSignatureLayoutToSheetFooter(footerSlot);
    });

    bindSectionAndRowDeleteHandlers();
    updateTopStatusUi(total, sections);
    fitPreviewScale();
  }

  function updateTopStatusUi(totalPages) {
    const pageBadge = document.getElementById("rf0PageCountBadge");
    if (pageBadge) {
      const count = Math.max(1, totalPages || 1);
      pageBadge.textContent = `${count} Page${count > 1 ? "s" : ""} • A4`;
    }

    const signPill = document.getElementById("rf0SignOffPill");
    if (signPill) {
      if (state.signedOffEffective) {
        signPill.className = "rf0-signoff-pill is-signed";
        signPill.innerHTML = `<i class="fa-solid fa-circle-check"></i><span>Signed Off &amp; QR Active</span>`;
      } else {
        signPill.className = "rf0-signoff-pill is-pending";
        signPill.innerHTML = `<i class="fa-solid fa-clock"></i><span>Pending Sign-Off</span>`;
      }
    }
  }

  function bindSectionAndRowDeleteHandlers() {
    const container = document.getElementById("rf0PagesContainer");
    if (!container || container.dataset.delBound === "1") return;
    container.dataset.delBound = "1";
    container.addEventListener("click", (e) => {
      const secBtn = e.target.closest("[data-del-section]");
      if (secBtn) {
        state.deletedSections.add(secBtn.getAttribute("data-del-section"));
        paginateAndRenderSheets();
        return;
      }
      const rowBtn = e.target.closest("[data-del-row]");
      if (rowBtn) {
        state.deletedRows.add(rowBtn.getAttribute("data-del-row"));
        paginateAndRenderSheets();
      }
    });
  }

  function fitPreviewScale() {
    const viewport = document.getElementById("rf0Viewport");
    const stack = document.getElementById("rf0PagesContainer");
    if (!viewport || !stack) return;
    const availW = viewport.clientWidth - 20;
    if (availW > 0 && availW < PAGE_W_PX) {
      const scale = Math.max(0.42, Math.min(1, availW / PAGE_W_PX));
      stack.style.zoom = String(scale.toFixed(3));
    } else {
      stack.style.zoom = "1";
    }
  }

  /* ── Letterhead Preview Hydration (Image + PDF via TemplatePreviewHelper) ─ */
  async function refreshLetterheadPreviewUrl() {
    const bgUrl = String(state.prefs.backgroundImageUrl || "").trim();
    if (!bgUrl || state.prefs.checkBox) {
      state.letterheadPreviewUrl = "";
      return;
    }
    if (window.TemplatePreviewHelper?.isPdfUrl?.(bgUrl)) {
      try {
        state.letterheadPreviewUrl = await window.TemplatePreviewHelper.getPdfPreviewUrl(bgUrl, {
          targetWidth: 1588,
        });
        return;
      } catch (err) {
        console.warn("[reportFormat] Could not rasterize PDF letterhead preview:", err?.message);
      }
    }
    state.letterheadPreviewUrl = bgUrl;
  }

  let toastTimer = null;
  function showStatusToast(message = "", tone = "info", autoHideMs = 4500) {
    const el = document.getElementById("rf0StatusToast");
    if (!el) return;
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    if (!message) {
      el.className = "rf0-status-toast";
      el.textContent = "";
      return;
    }
    el.className = `rf0-status-toast is-visible is-${tone}`;
    el.textContent = message;
    if (autoHideMs > 0) {
      toastTimer = setTimeout(() => {
        el.className = "rf0-status-toast";
      }, autoHideMs);
    }
  }

  /* ── PDF Payload Construction & Server PDF Calls ────────────────────── */
  function buildServerPdfRequestPayload({ withLetterhead = false, download = false } = {}) {
    const p = state.prefs;
    const useLetterhead = Boolean(withLetterhead);
    return {
      value1: state.reportId,
      reportId: state.reportId,
      bookingId: state.bookingId,
      pdfformat: "reportFormat",
      pdfFormat: "reportFormat",
      header: state.canonicalHeaderHtml,
      htmlContent: state.canonicalSectionsHtml,
      footer: state.canonicalFooterHtml,
      cssContent: "",
      backgroundImageUrl: useLetterhead ? (p.backgroundImageUrl || "") : "",
      checkBox: !useLetterhead,
      withLetterhead: useLetterhead,
      disableBackgroundImage: !useLetterhead,
      DownloadPdf: Boolean(download),
      headermargin: p.headermargin,
      footermargin: p.footermargin,
      marginLeft: p.marginLeft,
      marginRight: p.marginRight,
      LeftsignPd: p.LeftsignPd,
      Rightsignpd: p.Rightsignpd,
      investigationmargin: p.investigationmargin,
      selectedFontSize: p.selectedFontSize,
      selectedFontFamily: p.selectedFontFamily,
      RowSpacing: p.RowSpacing,
      HighLow: p.HighLow,
      HLinred: p.HLinred,
      BoldRow: p.BoldRow,
      hideCategories: p.hideCategories,
      hideTableHeadings: p.hideTableHeadings,
      showInvest: p.showInvest,
      showInvestExplicit: p.showInvestExplicit,
      showlab: p.showlab,
      showdoctorfirst: p.showdoctorfirst,
      showdoctorsecond: p.showdoctorsecond,
      fileInputLab: p.fileInputLab,
      fileInputDoctorleft: p.fileInputDoctorleft,
      fileInputDoctorright: p.fileInputDoctorright,
      fileInputLabtext: p.fileInputLabtext,
      fileInputDoctorlefttext: p.fileInputDoctorlefttext,
      fileInputDoctorrighttext: p.fileInputDoctorrighttext,
      signatureLayout: p.signatureLayout,
      skipCustomizationSave: Boolean(state.isSelectivePrint),
      isSelectivePrint: Boolean(state.isSelectivePrint),
    };
  }

  async function requestRenderedPdfBlob({ withLetterhead = false, download = false } = {}) {
    const payload = buildServerPdfRequestPayload({ withLetterhead, download });
    const res = await apiPost("/api/v1/user/get-pdf", payload);
    const contentType = String(res.headers.get("content-type") || "").toLowerCase();
    if (!contentType.includes("pdf")) {
      const text = await res.text().catch(() => "");
      throw new Error(text || "Server did not return a valid PDF.");
    }
    const rawBlob = await res.blob();
    return rawBlob.type === "application/pdf"
      ? rawBlob
      : new Blob([await rawBlob.arrayBuffer()], { type: "application/pdf" });
  }

  async function persistCustomizationSnapshotIfAllowed() {
    if (state.isSelectivePrint) return;
    try {
      await apiJson("/api/v1/user/adding-pdf-data", buildServerPdfRequestPayload({ withLetterhead: !state.prefs.checkBox }));
    } catch (err) {
      console.warn("[reportFormat] Optional customization snapshot failed:", err?.message);
    }
  }

  /* ── Letterhead Template Modal ─────────────────────────────────────── */
  async function openTemplatePickerModal() {
    const modal = document.getElementById("modal");
    const grid = document.getElementById("imagesdiv");
    if (!modal || !grid) return;

    modal.style.display = "flex";
    grid.innerHTML = `<div style="grid-column:1/-1;color:#64748b;font-size:13px;">Loading templates...</div>`;

    try {
      const data = await apiJson("/api/v1/user/templates", {});
      const list = Array.isArray(data?.urls) ? data.urls : Array.isArray(data) ? data : [];
      state.templates = list;
      grid.innerHTML = "";

      const noneCard = document.createElement("button");
      noneCard.type = "button";
      noneCard.className = `rf0-template-card ${!state.prefs.backgroundImageUrl ? "is-selected" : ""}`;
      noneCard.innerHTML = `
        <div style="height:170px;display:flex;align-items:center;justify-content:center;background:#f8fafc;border-radius:6px;color:#475569;font-size:13px;font-weight:600;">
          No Letterhead (Plain A4)
        </div>
        <div style="margin-top:6px;font-size:12px;font-weight:700;color:#0f172a;">Plain White Sheet</div>
      `;
      noneCard.addEventListener("click", async () => {
        state.prefs.backgroundImageUrl = "";
        await refreshLetterheadPreviewUrl();
        paginateAndRenderSheets();
        await persistCustomizationSnapshotIfAllowed();
        modal.style.display = "none";
      });
      grid.appendChild(noneCard);

      for (const item of list) {
        const url = String(item?.template || item?.url || "").trim();
        if (!url) continue;
        const card = document.createElement("button");
        card.type = "button";
        card.className = `rf0-template-card ${
          state.prefs.backgroundImageUrl === url ? "is-selected" : ""
        }`;
        let thumbSrc = url;
        if (window.TemplatePreviewHelper?.isPdfUrl?.(url)) {
          thumbSrc = window.TemplatePreviewHelper.PDF_PLACEHOLDER_SVG;
        }
        card.innerHTML = `
          <img src="${esc(thumbSrc)}" alt="Letterhead Template" />
          <div style="margin-top:6px;font-size:12px;font-weight:600;color:#1e293b;">Apply Template</div>
        `;
        if (window.TemplatePreviewHelper?.isPdfUrl?.(url)) {
          window.TemplatePreviewHelper
            .getPdfPreviewUrl(url, { targetWidth: 420 })
            .then((png) => {
              const img = card.querySelector("img");
              if (img && png) img.src = png;
            })
            .catch(() => {});
        }
        card.addEventListener("click", async () => {
          state.prefs.backgroundImageUrl = url;
          state.prefs.checkBox = false;
          const cb = document.getElementById("checkbox");
          if (cb) cb.checked = false;
          await refreshLetterheadPreviewUrl();
          paginateAndRenderSheets();
          await persistCustomizationSnapshotIfAllowed();
          modal.style.display = "none";
        });
        grid.appendChild(card);
      }
    } catch (err) {
      grid.innerHTML = `<div style="grid-column:1/-1;color:#dc2626;font-size:13px;">Could not load templates: ${esc(
        err?.message || "Unknown error"
      )}</div>`;
    }
  }

  /* ── Topbar Actions (Priority Plain PDF, Letterhead PDF, Print, Settings) ─ */
  function bindUiActions() {
    const h = helpers();
    const viewWithLhBtn = document.getElementById("viewWithLhBtn");
    const viewWithoutLhBtn = document.getElementById("viewWithoutLhBtn");
    const sendBtn = document.getElementById("sendreport");
    const printBtn = document.getElementById("printbtn");
    const settingsAnchor = document.getElementById("PDFsettinganchr");
    const settingsBtn = document.getElementById("PDFsetting");
    const templateBtn = document.getElementById("chooseTemplateBtn");
    const signOffBtn = document.getElementById("signOff");
    const enterBtn = document.getElementById("enterbtn");

    const fileBaseName = () => {
      if (typeof h.buildAttachmentFileName === "function") {
        return h.buildAttachmentFileName(state.displayReport || state.fullReport || {});
      }
      const pName = cleanString(state.displayReport?.patientName || "Report").replace(/\s+/g, "_");
      return `${pName}_${state.bookingId || "LabReport"}.pdf`;
    };

    const runWithButtonLoading = async (btn, label, task) => {
      if (!btn) return task();
      const origHtml = btn.innerHTML;
      btn.disabled = true;
      btn.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> <span>${label}</span>`;
      try {
        return await task();
      } finally {
        btn.disabled = false;
        btn.innerHTML = origHtml;
      }
    };

    const openPdfInNewTabInstant = async (withLetterhead, triggerBtn) => {
      // Open tab synchronously within user click gesture so browser never blocks popup
      let previewWin = null;
      try {
        previewWin = window.open("", "_blank");
        if (previewWin && !previewWin.closed) {
          previewWin.document.open();
          previewWin.document.write(
            `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Generating Report PDF...</title></head>` +
              `<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font-family:Arial,sans-serif;background:#f8fafc;color:#0f172a;">` +
              `<div style="text-align:center;padding:24px;background:#fff;border:1px solid #cbd5e1;border-radius:12px;box-shadow:0 10px 25px rgba(15,23,42,0.08);">` +
              `<div style="font-size:15px;font-weight:700;margin-bottom:6px;">Generating ${withLetterhead ? "With Letterhead" : "Plain"} PDF...</div>` +
              `<div style="font-size:12.5px;color:#475569;">Please wait a moment while pages are rendered.</div>` +
              `</div></body></html>`
          );
          previewWin.document.close();
        }
      } catch (_) {
        previewWin = null;
      }

      showStatusToast(
        withLetterhead ? "Generating With Letterhead PDF..." : "Generating Without Letterhead PDF...",
        "info",
        0
      );

      try {
        await runWithButtonLoading(triggerBtn, "Generating...", async () => {
          const pdfBlob = await requestRenderedPdfBlob({ withLetterhead, download: false });
          const blobUrl = URL.createObjectURL(pdfBlob);
          if (previewWin && !previewWin.closed) {
            previewWin.location.replace(blobUrl);
          } else {
            const fallbackWin = window.open(blobUrl, "_blank");
            if (!fallbackWin) {
              const a = document.createElement("a");
              a.href = blobUrl;
              a.target = "_blank";
              a.click();
            }
          }
          showStatusToast("PDF opened in new tab.", "success", 3200);
          if (typeof h.trackAction === "function") {
            h.trackAction({
              reportId: state.reportId,
              actionType: "view",
              channel: withLetterhead ? "pdf_letterhead" : "pdf_plain",
            }).catch(() => {});
          }
        });
      } catch (err) {
        if (previewWin && !previewWin.closed) {
          try {
            previewWin.close();
          } catch (_) {
            // ignore
          }
        }
        const msg = err?.message || "Failed to generate PDF";
        showStatusToast(msg, "error", 7000);
        console.error("[reportFormat] Instant PDF generation error:", err);
      }
    };

    const hasLetterheadAvailable = () => Boolean(state.prefs.backgroundImageUrl);

    viewWithoutLhBtn?.addEventListener("click", () => {
      openPdfInNewTabInstant(false, viewWithoutLhBtn);
    });

    viewWithLhBtn?.addEventListener("click", () => {
      openPdfInNewTabInstant(true, viewWithLhBtn);
    });

    const printExactPdfReport = async () => {
      const usesDesktopShell = Boolean(window.LabFlowDesktopShell?.saveAndOpenPdf);
      showStatusToast("Preparing print-ready PDF...", "info", 0);
      try {
        await runWithButtonLoading(printBtn, "Preparing Print...", async () => {
          const pdfBlob = await requestRenderedPdfBlob({ withLetterhead: false, download: false });
          if (usesDesktopShell) {
            await window.LabFlowDesktopShell.saveAndOpenPdf({
              fileName: fileBaseName(),
              buffer: await pdfBlob.arrayBuffer(),
            });
            showStatusToast("Print-ready PDF opened.", "success", 3200);
          } else {
            const blobUrl = URL.createObjectURL(pdfBlob);
            const oldFrame = document.getElementById("rf0PrintPdfFrame");
            if (oldFrame) oldFrame.remove();

            const iframe = document.createElement("iframe");
            iframe.id = "rf0PrintPdfFrame";
            iframe.style.position = "fixed";
            iframe.style.right = "0";
            iframe.style.bottom = "0";
            iframe.style.width = "0";
            iframe.style.height = "0";
            iframe.style.border = "0";
            iframe.setAttribute("aria-hidden", "true");
            iframe.src = blobUrl;

            iframe.onload = () => {
              setTimeout(() => {
                try {
                  iframe.contentWindow?.focus();
                  iframe.contentWindow?.print();
                  showStatusToast("Print dialog opened for A4 PDF.", "success", 3200);
                } catch (_) {
                  window.open(blobUrl, "_blank");
                  showStatusToast("Opened PDF for printing.", "success", 3200);
                }
              }, 220);
            };
            document.body.appendChild(iframe);
            setTimeout(() => URL.revokeObjectURL(blobUrl), 5 * 60 * 1000);
          }
          if (typeof h.trackAction === "function") {
            h.trackAction({ reportId: state.reportId, actionType: "print", channel: "pdf_print" }).catch(() => {});
          }
        });
      } catch (err) {
        // A held report (negative booking wallet) is never printed another way.
        if (err?.walletHold) {
          showStatusToast(err.message || "This report is on hold.", "error", 6000);
          return;
        }
        // Fallback: open isolated clean print window with ONLY A4 sheets (never Admin sidebar)
        const sheetsHtml = document.getElementById("rf0PagesContainer")?.innerHTML || "";
        const styleTags = Array.from(document.querySelectorAll("style"))
          .map((s) => `<style>${s.textContent}</style>`)
          .join("");
        const printWin = window.open("", "_blank");
        if (printWin && !printWin.closed) {
          printWin.document.open();
          printWin.document.write(
            `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Print Report</title>${styleTags}` +
              `<style>@page{size:A4 portrait;margin:0;}html,body{margin:0!important;padding:0!important;background:#fff!important;}.rf0-section-controls,.rf0-row-del-btn{display:none!important;}.rf0-sheet{margin:0 auto!important;box-shadow:none!important;border:none!important;page-break-after:always;break-after:page;}.rf0-sheet:last-child{page-break-after:auto;break-after:auto;}</style>` +
              `</head><body><div class="rf0-pages-stack">${sheetsHtml}</div></body></html>`
          );
          printWin.document.close();
          setTimeout(() => {
            try {
              printWin.focus();
              printWin.print();
            } catch (_) {}
          }, 250);
        }
        showStatusToast(err?.message || "Opened clean A4 print window.", "info", 4000);
      }
    };

    printBtn?.addEventListener("click", printExactPdfReport);

    templateBtn?.addEventListener("click", openTemplatePickerModal);

    document.getElementById("closeModal")?.addEventListener("click", () => {
      const m = document.getElementById("modal");
      if (m) m.style.display = "none";
    });

    signOffBtn?.addEventListener("click", async () => {
      await runWithButtonLoading(signOffBtn, "Signing Off...", async () => {
        await apiJson("/api/v1/user/editReportsignofffield", {
          value1: state.reportId,
          signoff: true,
        });
        state.signedOffEffective = true;
        if (state.fullReport) state.fullReport.signOff = true;
        if (state.displayReport) state.displayReport.signOff = true;
        await ensureQrCodeLoaded();
        paginateAndRenderSheets();
        await persistCustomizationSnapshotIfAllowed();
        signOffBtn.disabled = true;
        signOffBtn.classList.add("is-signed");
        signOffBtn.innerHTML = `<i class="fa-solid fa-check"></i> <span>Signed Off</span>`;
        showStatusToast("Report signed off and QR activated.", "success", 3200);
      }).catch((e) => {
        showStatusToast(e?.message || "Failed to sign off report", "error", 6000);
        alert(e?.message || "Failed to sign off report");
      });
    });

    if (state.signedOffEffective && signOffBtn) {
      signOffBtn.classList.add("is-signed");
      signOffBtn.innerHTML = `<i class="fa-solid fa-check"></i> <span>Signed Off</span>`;
    }

    const resolveProtectedPageUrl = (subPath) => {
      const cleanSub = String(subPath || "").replace(/^\/+/, "");
      const m = window.location.pathname.match(
        /^\/(admin|superFranchisee|franchisee|subFranchisee|superAdmin)(?=\/|$)/
      );
      const prefix = m ? `/${m[1]}` : "/admin";
      return `${state.origin}${prefix}/${cleanSub}`;
    };

    const settingsTargetUrl = resolveProtectedPageUrl("pages/pages/printsetting.html");
    if (settingsAnchor) {
      settingsAnchor.setAttribute("href", settingsTargetUrl);
      settingsAnchor.setAttribute("target", "_blank");
    }

    const handleOpenPrintSettings = async (event) => {
      if (event) event.preventDefault();
      // Open new tab synchronously inside user click gesture so browser never blocks popup
      let settingsWin = null;
      try {
        settingsWin = window.open("", "_blank");
        if (settingsWin && !settingsWin.closed) {
          settingsWin.document.open();
          settingsWin.document.write(
            `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Opening Print Settings...</title></head>` +
              `<body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font-family:Arial,sans-serif;background:#f8fafc;color:#0f172a;">` +
              `<div style="text-align:center;padding:22px;background:#fff;border:1px solid #cbd5e1;border-radius:10px;">` +
              `<div style="font-size:15px;font-weight:700;margin-bottom:4px;">Opening Print Settings...</div>` +
              `<div style="font-size:12.5px;color:#475569;">Saving report snapshot and loading customizer.</div>` +
              `</div></body></html>`
          );
          settingsWin.document.close();
        }
      } catch (_) {
        settingsWin = null;
      }

      await runWithButtonLoading(settingsBtn, "Opening...", async () => {
        localStorage.setItem("pdfformat", "reportFormat");
        localStorage.setItem("reportId", state.reportId);
        localStorage.setItem("value1", state.reportId);
        localStorage.setItem("myKey", state.reportId);
        if (state.bookingId) localStorage.setItem("bookingId", state.bookingId);
        await persistCustomizationSnapshotIfAllowed();
        if (settingsWin && !settingsWin.closed) {
          settingsWin.location.replace(settingsTargetUrl);
        } else {
          window.open(settingsTargetUrl, "_blank", "noopener,noreferrer");
        }
      }).catch((err) => {
        if (settingsWin && !settingsWin.closed) {
          try {
            settingsWin.close();
          } catch (_) {}
        }
        showStatusToast(err?.message || "Could not open Print Settings.", "error", 5000);
        console.error("[reportFormat] Print Settings navigation error:", err);
      });
    };

    if (settingsAnchor) {
      settingsAnchor.addEventListener("click", handleOpenPrintSettings);
    } else if (settingsBtn) {
      settingsBtn.addEventListener("click", handleOpenPrintSettings);
    }

    const navigateToEnterResult = () => {
      const targetId = state.bookingId || state.reportId;
      localStorage.setItem("myKey", targetId);
      localStorage.setItem("value1", targetId);
      if (typeof window.loadPage === "function") {
        window.loadPage("labreport", undefined, targetId);
      } else {
        window.location.href = `${state.origin}/admin/admin.html?page=labreport&value1=${encodeURIComponent(
          targetId
        )}`;
      }
    };

    enterBtn?.addEventListener("click", navigateToEnterResult);
    if (typeof h.bindPageLevelEnterShortcut === "function") {
      h.bindPageLevelEnterShortcut({ onEnter: navigateToEnterResult });
    }

    // Send Report: the shared dialog (/js/reportShareDialog.js) used by every
    // report page. It prefills the patient's LIVE mobile number (this page
    // used to read booking.mobile, a field that does not exist, and sent a
    // dead link: /pages/download_reports.html?report=...).
    sendBtn?.addEventListener("click", async () => {
      const report = state.displayReport || state.fullReport || {};
      // The admin shell runs only this page's own script, so the shared helpers
      // may not be loaded yet when this format is the first report page opened.
      const h = await loadReportActionHelpers().catch(() => helpers());
      if (typeof h.openSendReportDialog !== "function") {
        alert("Send Report is not available. Please reload the page.");
        return;
      }
      try {
        await h.openSendReportDialog({
          report: { ...report, bookingId: report.bookingId || state.bookingId },
          bookingId: report.bookingId || state.bookingId || state.reportId,
          phoneSources: [report, state.booking],
          email: cleanString(
            (typeof h.resolveDoctorEmail === "function" ? h.resolveDoctorEmail(report) : "")
            || report?.contactDefaults?.email || state.booking?.email || ""
          ),
          publicUrl: buildPatientReportLink(),
          getPdfBlob: () => requestRenderedPdfBlob({ withLetterhead: hasLetterheadAvailable() }),
          sendEmail: async ({ email, pdfBlob }) => {
            if (typeof h.sendPdfByEmail !== "function") throw new Error("Email is not available.");
            return h.sendPdfByEmail({
              email,
              pdfBlob,
              report,
              clientActionId: h.createActionRequestId?.("email"),
            });
          },
          onWhatsappOpened: () => h.trackAction?.({
            reportId: state.reportId,
            bookingId: report.bookingId || state.bookingId,
            action: "whatsappOpen",
          }),
        });
      } catch (e) {
        alert(e?.message || "Send Report could not be opened.");
      }
    });

    // Mount responsive action dock + counters
    const restoreButtonLabel = (btn, desiredText) => {
      if (!btn) return;
      const textSpan = btn.querySelector("span:not(.button-count-badge)");
      if (textSpan) textSpan.textContent = desiredText;
      btn.dataset.baseLabel = desiredText;
      btn.dataset.syncedLabel = desiredText;
    };

    if (typeof h.applyActionCounts === "function" && typeof h.fetchActionStats === "function") {
      // fetchActionStats takes { reportId, bookingId } (a bare id sent neither: 500)
      h.fetchActionStats({
        reportId: state.fullReport?._id || state.reportId,
        bookingId: state.fullReport?.bookingId || state.bookingId || "",
      })
        .then((stats) => {
          if (!stats) return;
          h.applyActionCounts({
            viewButton: viewWithoutLhBtn,
            downloadButton: null,
            emailButton: sendBtn,
            printButton: printBtn,
            counters: stats.counters,
            actionHistory: stats.history,
          });
          restoreButtonLabel(viewWithoutLhBtn, "Without Letterhead PDF");
          restoreButtonLabel(sendBtn, "Send Report");
          restoreButtonLabel(printBtn, "Print");
        })
        .catch(() => {});
    }

    const onResize = () => fitPreviewScale();
    window.addEventListener("resize", onResize);
    registerCleanup(() => window.removeEventListener("resize", onResize));
  }

  /* ── Data Hydration Helpers ────────────────────────────────────────── */
  /** Public report page (QR code + WhatsApp link): ?value=<report id>&id=<tenant id>. */
  function buildPatientReportLink() {
    const tenantId = cleanString(
      state.fullReport?.tenantId?._id || state.fullReport?.tenantId
      || state.user?.tenantId?._id || window.user?.tenantId?._id || ""
    );
    const params = new URLSearchParams({ value: state.reportId || state.bookingId || "", id: tenantId });
    return `${state.origin}/pages/pages/download_reports.html?${params.toString()}`;
  }

  async function ensureQrCodeLoaded() {
    if (state.qrCodeDataUrl) return;
    if (!state.signedOffEffective) return;
    try {
      const qrLink = buildPatientReportLink();
      const qrRes = await apiJson("/api/v1/user/generate-qr", { link: qrLink });
      state.qrCodeDataUrl = qrRes?.qrCode || qrRes?.data?.qrCode || "";
    } catch (err) {
      console.warn("[reportFormat] Could not generate QR code:", err?.message);
    }
  }

  function hydratePreferencesFromSavedData(custRes, defaultRes, doctorsRes) {
    const c = custRes?.data || custRes || {};
    const d = defaultRes || c?.defaultSettings || {};
    const docData = doctorsRes?.data || doctorsRes || {};
    state.customization = c;
    state.defaultSettings = d;
    state.doctors = docData;

    const pick = (...vals) => {
      for (const v of vals) {
        if (v !== undefined && v !== null && v !== "") return v;
      }
      return undefined;
    };

    const p = state.prefs;
    p.selectedFontFamily = pick(c.selectedFontFamily, d.selectedFontFamily, DEFAULT_FONT_FAMILY);
    p.selectedFontSize = parseNum(pick(c.selectedFontSize, d.selectedFontSize, 11.5), 11.5);
    p.RowSpacing = parseNum(pick(c.RowSpacing, d.RowSpacing, 6), 6);
    p.BoldRow = Boolean(pick(c.BoldRow, d.BoldRow, true));
    p.HLinred = Boolean(pick(c.HLinred, d.HLinred, true));
    p.HighLow = Boolean(pick(c.HighLow, d.HighLow, true));
    p.hideCategories = Boolean(pick(c.hideCategories, d.hideCategories, false));
    p.hideTableHeadings = Boolean(pick(c.hideTableHeadings, d.hideTableHeadings, false));
    p.showInvestExplicit = Boolean(c.showInvestExplicit || d.showInvestExplicit);
    p.showInvest = Boolean(pick(c.showInvest, d.showInvest, true));
    p.headermargin = String(pick(c.headermargin, d.headermargin, "2.8"));
    p.footermargin = String(pick(c.footermargin, d.footermargin, "1"));
    p.marginLeft = String(pick(c.marginLeft, d.marginLeft, "0"));
    p.marginRight = String(pick(c.marginRight, d.marginRight, "0"));
    p.LeftsignPd = String(pick(c.LeftsignPd, d.LeftsignPd, "0"));
    p.Rightsignpd = String(pick(c.Rightsignpd, d.Rightsignpd, "0"));
    p.investigationmargin = parseNum(pick(c.investigationmargin, d.investigationmargin, 40), 40);
    p.backgroundImageUrl = String(pick(c.backgroundImageUrl, "") || "");
    p.showlab = Boolean(pick(c.showlab, docData.showlab, docData.showlabinchargesign, false));
    p.showdoctorfirst = Boolean(
      pick(c.showdoctorfirst, docData.showdoctorfirst, docData.showfirstdoctorsign, true)
    );
    p.showdoctorsecond = Boolean(
      pick(c.showdoctorsecond, docData.showdoctorsecond, docData.showseconddoctorsign, true)
    );
    p.fileInputLab = String(
      pick(c.fileInputLab, docData.labinchargesign, docData.fileInputLab, "") || ""
    );
    p.fileInputDoctorleft = String(
      pick(c.fileInputDoctorleft, docData.firstdoctorsign, docData.fileInputDoctorleft, "") || ""
    );
    p.fileInputDoctorright = String(
      pick(c.fileInputDoctorright, docData.seconddoctorsign, docData.fileInputDoctorright, "") || ""
    );
    p.fileInputLabtext = String(
      pick(c.fileInputLabtext, docData.labinchargeinfo, docData.fileInputLabtext, "") || ""
    );
    p.fileInputDoctorlefttext = String(
      pick(
        c.fileInputDoctorlefttext,
        docData.firstdoctorsigninfo,
        docData.fileInputDoctorlefttext,
        ""
      ) || ""
    );
    p.fileInputDoctorrighttext = String(
      pick(
        c.fileInputDoctorrighttext,
        docData.seconddoctorsigninfo,
        docData.fileInputDoctorrighttext,
        ""
      ) || ""
    );
    p.signatureLayout = pick(c.signatureLayout, d.signatureLayout, docData.signatureLayout, null);
  }

  /* ── Main Initialization Sequence ──────────────────────────────────── */
  async function init() {
    state.reportId = getReportIdFromContext();
    if (!state.reportId) {
      document.getElementById("pageBootLoader")?.classList.add("is-hidden");
      const container = document.getElementById("rf0PagesContainer");
      if (container) {
        container.innerHTML = `<div class="rf0-empty-state">No Report ID specified. Please open this page from All Cases or Lab Report.</div>`;
      }
      return;
    }

    const h = helpers();

    // Load modular shared evaluators in parallel
    const [clinicalMod, panelMod, sigMod] = await Promise.all([
      typeof h.loadClinicalRangeEvaluator === "function"
        ? h.loadClinicalRangeEvaluator().catch(() => null)
        : Promise.resolve(null),
      typeof h.loadPanelMethodInstrumentHelpers === "function"
        ? h.loadPanelMethodInstrumentHelpers().catch(() => null)
        : Promise.resolve(null),
      typeof h.loadSignatureLayoutEngine === "function"
        ? h.loadSignatureLayoutEngine().catch(() => null)
        : Promise.resolve(null),
    ]);

    state.clinicalEvaluator = clinicalMod;
    state.panelMethodHelpers = panelMod;
    state.sigLayoutHelpers = sigMod;

    // Fetch report payload, doctors signs, print customization
    let reportRes;
    try {
      reportRes = await apiJson("/api/v1/user/ReportData", { value1: state.reportId });
    } catch (err) {
      document.getElementById("pageBootLoader")?.classList.add("is-hidden");
      const container = document.getElementById("rf0PagesContainer");
      if (container && err?.walletHold) {
        // Held for this account: no report at all, only the reason.
        container.innerHTML = `<div class="rf0-empty-state">This report is on hold and is not shown here: the wallet balance of the account that booked it is negative. Details are in the notice above.</div>`;
        window.LabFlowReportHold?.applyToPage(err.walletHold, container);
      } else if (container) {
        container.innerHTML = `<div class="rf0-empty-state">Unable to load report data: ${esc(
          err?.message || "Unknown error"
        )}</div>`;
      }
      return;
    }

    // The lab still sees a held report (results, sign-off), but every
    // download / print / share control is blocked and the reason is shown.
    if (reportRes?.walletHold) {
      window.LabFlowReportHold?.applyToPage(reportRes.walletHold, document.getElementById("rf0PagesContainer"));
    }

    const reportDoc = reportRes?.report || reportRes?.data?.report || reportRes?.data || reportRes;
    state.fullReport = reportDoc;
    state.displayReport = reportDoc;
    state.bookingId = cleanString(reportDoc?.bookingId || "");
    state.user = reportRes?.user || window.user || null;
    const modelType = cleanString(
      window.user?.tenantId?.modelType ||
        reportRes?.modelType ||
        reportRes?.tenant?.modelType ||
        reportDoc?.tenantId?.modelType ||
        localStorage.getItem("modelType") ||
        ""
    );
    state.layerOneTenant = modelType === "1layer";
    state.signedOffEffective = state.layerOneTenant || Boolean(reportDoc?.signOff);

    const [bookingRes, barcodeRes, doctorsRes, custRes] = await Promise.all([
      state.bookingId
        ? apiJson("/api/v1/user/getbooking", { value1: state.bookingId }).catch(() => null)
        : Promise.resolve(null),
      state.bookingId
        ? apiJson("/api/v1/user/getbarcodeTests", { bookingId: state.bookingId }).catch(() => null)
        : Promise.resolve(null),
      apiJson("/api/v1/user/getDoctorsSign", {}).catch(() => null),
      apiJson("/api/v1/user/getting-pdf-data", { reportId: state.reportId }).catch(() => null),
    ]);

    state.booking = bookingRes?.booking || bookingRes?.data || bookingRes || null;
    state.barcodeResult = barcodeRes || null;

    hydratePreferencesFromSavedData(custRes, custRes?.defaultSettings, doctorsRes);

    // Resolve selective test filtering if opened from selective print drawer
    if (typeof h.resolveInitialSelectiveReport === "function") {
      try {
        const selRes = await h.resolveInitialSelectiveReport(state.fullReport, state.bookingId);
        if (selRes?.report) {
          state.displayReport = selRes.report;
          state.selectiveManifest = selRes.manifest || null;
          state.isSelectivePrint = Boolean(selRes.isFiltered);
          if (typeof h.setActiveSelectiveState === "function") {
            h.setActiveSelectiveState(state.isSelectivePrint, state.selectiveManifest);
          }
        }
      } catch (err) {
        console.warn("[reportFormat] Selective report init warning:", err?.message);
      }
    }

    buildCatalogAndSpecimenLookups();

    // Generate crisp barcode PNGs upfront for every unique specimen in this report
    const allCodes = new Set();
    if (state.specimenLookup?.defaultBarcode) allCodes.add(state.specimenLookup.defaultBarcode);
    (state.specimenLookup?.entries || []).forEach((e) => {
      if (e?.barcode) allCodes.add(e.barcode);
    });
    const logicalSections = buildLogicalReportSections(state.displayReport);
    logicalSections.forEach((s) => {
      if (s.specimenBarcode) allCodes.add(s.specimenBarcode);
    });

    await Promise.all([
      ...Array.from(allCodes).map((code) => ensureBarcodePng(code)),
      ensureQrCodeLoaded(),
      refreshLetterheadPreviewUrl(),
    ]);

    paginateAndRenderSheets();
    bindUiActions();
    loadReportActionHelpers()
      .then((api) => api.addSmartReportButton?.({
        beforeId: "sendreport", bookingId: state.bookingId, className: "rf0-action-btn rf0-btn-smart",
      }))
      .catch((err) => console.warn("[reportFormat] Smart Report button:", err?.message));

    // Mount Select Tests Filter Drawer in top action strip
    if (typeof h.mountReportFilterDrawer === "function") {
      try {
        await h.mountReportFilterDrawer({
          fullReport: state.fullReport,
          initialManifest: state.selectiveManifest,
          barcodeMeta: state.barcodeResult,
          dockEl: document.getElementById("rf0TopActions"),
          onSelectionApplied: ({ report, manifest, isFiltered }) => {
            state.displayReport = report || state.fullReport;
            state.selectiveManifest = manifest || null;
            state.isSelectivePrint = Boolean(isFiltered);
            if (typeof h.setActiveSelectiveState === "function") {
              h.setActiveSelectiveState(state.isSelectivePrint, state.selectiveManifest);
            }
            paginateAndRenderSheets();
          },
        });
      } catch (err) {
        console.warn("[reportFormat] Filter drawer mount warning:", err?.message);
      }
    }

    document.getElementById("pageBootLoader")?.classList.add("is-hidden");
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();

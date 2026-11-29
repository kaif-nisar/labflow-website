/**
 * Shared Panel/Test Method & Instrument visibility and PDF typography helpers.
 *
 * Used by:
 * - Backend controllers (`addpannel.controller.js`, `copilot.tools.js`)
 * - PDF generators (`pdfFormat1Helpers.js`, `reportFormat5Pdf.controller.js`,
 *   `offlinePdfGenerator.controller.js`, `pdfgenerator.controller.js`)
 * - Browser pages (`catalogStudioPages.js`, `labreport.js`, `reportFormat1.js`, `reportFormat5.js`)
 */

/**
 * Normalize loose boolean / checkbox / string flag representations.
 * @param {*} value
 * @returns {boolean}
 */
export function parseMethodInstrumentFlag(value) {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value === 1;
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    return normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on";
  }
  return false;
}

/**
 * Resolve separate `hideMethod` and `hideInstrument` booleans from a panel or test document,
 * preserving full backward compatibility with legacy documents that only store `hideMethodInstrument`.
 *
 * @param {Object|null|undefined} doc
 * @returns {{ hideMethod: boolean, hideInstrument: boolean, hideMethodInstrument: boolean }}
 */
export function resolvePanelMethodInstrumentFlags(doc = null) {
  if (!doc || typeof doc !== "object") {
    return { hideMethod: false, hideInstrument: false, hideMethodInstrument: false };
  }
  const legacyCombined = parseMethodInstrumentFlag(
    doc.hideMethodInstrument ?? doc.hidemethodinstrument
  );
  const rawMethod = doc.hideMethod ?? doc.hidemethod;
  const rawInstrument = doc.hideInstrument ?? doc.hideinstrument;
  const hideMethod =
    rawMethod !== undefined && rawMethod !== null
      ? parseMethodInstrumentFlag(rawMethod)
      : legacyCombined;
  const hideInstrument =
    rawInstrument !== undefined && rawInstrument !== null
      ? parseMethodInstrumentFlag(rawInstrument)
      : legacyCombined;

  return {
    hideMethod,
    hideInstrument,
    hideMethodInstrument: hideMethod && hideInstrument,
  };
}

/**
 * Normalize incoming create/update payload flags so both separate fields
 * (`hideMethod`, `hideInstrument`) and legacy `hideMethodInstrument` stay consistent.
 *
 * @param {Object} input
 * @param {Object|null} existingDoc Optional existing doc for partial updates
 * @returns {{ hideMethod: boolean, hideInstrument: boolean, hideMethodInstrument: boolean }}
 */
export function normalizePanelMethodInstrumentInput(input = {}, existingDoc = null) {
  const src = input && typeof input === "object" ? input : {};
  const existingFlags = existingDoc
    ? resolvePanelMethodInstrumentFlags(existingDoc)
    : { hideMethod: false, hideInstrument: false, hideMethodInstrument: false };

  const hasHideMethod = src.hideMethod !== undefined || src.hidemethod !== undefined;
  const hasHideInstrument = src.hideInstrument !== undefined || src.hideinstrument !== undefined;
  const hasLegacy = src.hideMethodInstrument !== undefined || src.hidemethodinstrument !== undefined;

  let hideMethod = existingFlags.hideMethod;
  let hideInstrument = existingFlags.hideInstrument;

  if (hasHideMethod) {
    hideMethod = parseMethodInstrumentFlag(src.hideMethod ?? src.hidemethod);
  } else if (hasLegacy) {
    hideMethod = parseMethodInstrumentFlag(src.hideMethodInstrument ?? src.hidemethodinstrument);
  }

  if (hasHideInstrument) {
    hideInstrument = parseMethodInstrumentFlag(src.hideInstrument ?? src.hideinstrument);
  } else if (hasLegacy) {
    hideInstrument = parseMethodInstrumentFlag(src.hideMethodInstrument ?? src.hidemethodinstrument);
  }

  return {
    hideMethod,
    hideInstrument,
    hideMethodInstrument: hideMethod && hideInstrument,
  };
}

/**
 * Resolve effective visibility for a test row, optionally nested inside a panel.
 * Panel-level hide flags suppress method/instrument independently for child tests,
 * while individual test hide flags remain respected when panel flags are off.
 *
 * @param {Object} params
 * @param {Object|null} [params.panel]
 * @param {Object|null} [params.test]
 * @param {Object|null} [params.meta]
 * @returns {{ hideMethod: boolean, hideInstrument: boolean, hideMethodInstrument: boolean }}
 */
export function resolveEffectiveMethodInstrumentFlags({ panel = null, test = null, meta = null } = {}) {
  const panelFlags = resolvePanelMethodInstrumentFlags(panel);
  const metaFlags = resolvePanelMethodInstrumentFlags(meta);
  const testFlags = resolvePanelMethodInstrumentFlags({
    hideMethod: test?.hideMethod ?? test?.panelVariables?.hideMethod,
    hideInstrument: test?.hideInstrument ?? test?.panelVariables?.hideInstrument,
    hideMethodInstrument:
      test?.hideMethodInstrument ??
      test?.hidemethodinstrument ??
      test?.panelVariables?.hideMethodInstrument ??
      test?.panelVariables?.hidemethodinstrument,
  });

  const hideMethod = Boolean(panelFlags.hideMethod || metaFlags.hideMethod || testFlags.hideMethod);
  const hideInstrument = Boolean(
    panelFlags.hideInstrument || metaFlags.hideInstrument || testFlags.hideInstrument
  );

  return {
    hideMethod,
    hideInstrument,
    hideMethodInstrument: hideMethod && hideInstrument,
  };
}

/**
 * Compute Method & Instrument font size in pixels: strictly 4px smaller than the
 * parameter / test name font size in the PDF (floored at `minPx` to stay legible).
 *
 * @param {number|string} parameterFontSizePx
 * @param {number} [minPx=6]
 * @returns {number}
 */
export function computeMethodInstrumentFontSizePx(parameterFontSizePx, minPx = 6) {
  const parsed = Number.parseFloat(parameterFontSizePx);
  const basePx = Number.isFinite(parsed) && parsed > 0 ? parsed : 12;
  return Math.max(minPx, Number((basePx - 4).toFixed(2)));
}

/**
 * Filter saved HTML `test.details` blocks so `<p class="methods">Method: ...</p>` or
 * `<p class="methods">Instrument: ...</p>` respect updated `hideMethod` / `hideInstrument` flags
 * while preserving interpretations, notes, and custom content untouched.
 *
 * @param {string} detailsHtml
 * @param {{ hideMethod?: boolean, hideInstrument?: boolean, hideMethodInstrument?: boolean }|null} flags
 * @returns {string}
 */
export function filterMethodInstrumentDetailsHtml(detailsHtml, flags = null) {
  const raw = String(detailsHtml || "");
  if (!raw.trim() || !flags) return raw;

  const { hideMethod, hideInstrument } = resolvePanelMethodInstrumentFlags(flags);
  if (!hideMethod && !hideInstrument) return raw;

  let filtered = raw;
  if (hideMethod) {
    filtered = filtered.replace(/<p\b[^>]*class=["'][^"']*\bmethods\b[^"']*["'][^>]*>\s*Method\s*:[\s\S]*?<\/p>/gi, "");
  }
  if (hideInstrument) {
    filtered = filtered.replace(/<p\b[^>]*class=["'][^"']*\bmethods\b[^"']*["'][^>]*>\s*Instrument\s*:[\s\S]*?<\/p>/gi, "");
  }
  return filtered.trim();
}

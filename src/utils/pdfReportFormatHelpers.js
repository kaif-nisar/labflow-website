import bwipjs from "bwip-js";
import * as cheerio from "cheerio";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import {
  loadOfflineHtmlIntoPage,
  readAssetAsBuffer,
  sanitizePdfCss,
  sanitizePdfMarkup,
} from "./pdfOfflineAssets.js";
import { applySignatureLayoutToFooterHtml } from "./pdfSignatureLayout.js";
import {
  computeSignatureStageHeightPx,
  normalizeSignatureLayout,
} from "../../public/js/signatureLayoutEngine.mjs";
import { computeMethodInstrumentFontSizePx } from "../../public/js/panelMethodInstrument.mjs";
import { applySignOffToReportMarkup } from "./reportSignOff.js";

export const REPORT_FORMAT0_ID = "reportFormat";

const BASE_SIDE_MARGIN_PX = 28; // ~7.4mm crisp clinical A4 side padding
const DEFAULT_PDF_FONT_FAMILY = "Roboto";
const ROBOTO_FONT_STACK = "'LabFlowRoboto', \"Roboto\", \"Helvetica Neue\", Arial, sans-serif";

const ROBOTO_FONT_FACES = [
  { weight: 400, relUrl: "/fonts/roboto/files/roboto-latin-400-normal.woff2" },
  { weight: 500, relUrl: "/fonts/roboto/files/roboto-latin-500-normal.woff2" },
  { weight: 600, relUrl: "/fonts/roboto/files/roboto-latin-600-normal.woff2" },
  { weight: 700, relUrl: "/fonts/roboto/files/roboto-latin-700-normal.woff2" },
];

const PDF_FONT_STACKS = Object.freeze({
  "Roboto": ROBOTO_FONT_STACK,
  // Legacy default stored in existing tenant PrintSetting rows upgrades cleanly to clinical Roboto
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
});

let cachedRobotoFontCssPromise = null;

/**
 * Loads locally bundled Roboto WOFF2 font weights as inline base64 @font-face
 * rules so Puppeteer body, isolated headerTemplate, and footerTemplate render
 * identical crisp clinical typography cleanly across offline Linux/Windows hosts.
 */
export const getEmbeddedRobotoFontCss = async () => {
  if (!cachedRobotoFontCssPromise) {
    cachedRobotoFontCssPromise = (async () => {
      const rules = [];
      for (const face of ROBOTO_FONT_FACES) {
        try {
          const asset = await readAssetAsBuffer(face.relUrl);
          const buf = Buffer.isBuffer(asset) ? asset : asset?.buffer;
          if (!buf || !buf.length) continue;
          const b64 = buf.toString("base64");
          rules.push(
            `@font-face { font-family: "LabFlowRoboto"; font-style: normal; font-weight: ${face.weight}; font-display: swap; src: url("data:font/woff2;base64,${b64}") format("woff2"); }`
          );
        } catch {
          // ignore optional weight read error
        }
      }
      return rules.join("\n");
    })();
  }
  return cachedRobotoFontCssPromise;
};

const FORMAT0_END_OF_REPORT_HTML = `
  <div class="rf0-end-of-report" role="note" aria-label="End of Report">
    <span class="rf0-end-line"></span>
    <span class="rf0-end-label">End of Report</span>
    <span class="rf0-end-line"></span>
  </div>
`;

const parseNumericValue = (value, fallback = 0) => {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};

export const resolveFormat0FontStack = (selectedFontFamily) => {
  const normalized = String(selectedFontFamily || "").trim();
  return PDF_FONT_STACKS[normalized] || PDF_FONT_STACKS[DEFAULT_PDF_FONT_FAMILY];
};

// Chromium isolated headerTemplate/footerTemplate frames do not reliably await
// base64 @font-face decoding; use immediate clean clinical sans/serif stacks there.
const resolveFormat0ChromeFontStack = (selectedFontFamily) => {
  const normalized = String(selectedFontFamily || "").trim();
  if (!normalized || normalized === "Arial" || normalized === "Segoe UI" || normalized === "Roboto") {
    return '"Roboto", "Segoe UI", "Helvetica Neue", Arial, sans-serif';
  }
  return resolveFormat0FontStack(normalized).replace(/'LabFlowRoboto',\s*/g, "");
};

const escapeHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

const cleanText = (value) => String(value ?? "").replace(/\s+/g, " ").trim();

const inlineSingleImgDataUri = async (rawSrc, cacheMap = null) => {
  const src = String(rawSrc || "").trim();
  if (!src) return "";
  if (src.startsWith("data:")) return src;
  if (cacheMap?.has(src)) return cacheMap.get(src);
  try {
    const asset = await readAssetAsBuffer(src);
    if (asset?.buffer?.length) {
      const mime = asset.mimeType || "image/png";
      const dataUrl = `data:${mime};base64,${asset.buffer.toString("base64")}`;
      if (cacheMap) cacheMap.set(src, dataUrl);
      return dataUrl;
    }
  } catch (err) {
    console.warn("[reportFormat] Could not inline image asset:", src.slice(0, 80), err?.message || err);
  }
  return src;
};

const inlineAllImgsAsDataUris = async (html, cacheMap = null) => {
  const raw = String(html || "");
  if (!raw.trim()) return raw;
  const $ = cheerio.load(raw, { decodeEntities: false });
  const imgs = $("img[src]").toArray();
  for (const el of imgs) {
    const $img = $(el);
    const orig = $img.attr("src");
    if (!orig || String(orig).startsWith("data:")) continue;
    const inlined = await inlineSingleImgDataUri(orig, cacheMap);
    if (inlined && inlined !== orig) {
      $img.attr("src", inlined);
    }
  }
  return $.html() || "";
};

const normalizeBarcodeKey = (value) => String(value ?? "").trim();

const normalizeFlagToken = (value) => {
  const t = cleanText(value).toUpperCase();
  if (t === "H" || t === "HIGH") return "H";
  if (t === "L" || t === "LOW") return "L";
  return "";
};

const isMeaningfullyEmptyCell = (text) => {
  const cleaned = cleanText(text);
  return !cleaned || cleaned === "-" || cleaned === "—";
};

/**
 * Determines whether a request / saved document should route through the
 * rebuilt default Format (`reportFormat`) PDF engine.
 */
export const isReportFormat0 = ({
  pdfformat = "",
  format3 = false,
  header = "",
  htmlContent = "",
  cssContent = "",
} = {}) => {
  const normalized = String(pdfformat || "").trim();
  if (normalized === REPORT_FORMAT0_ID) return true;
  if (
    format3 ||
    ["reportFormat1", "reportFormat3", "reportFormat4", "reportFormat5"].includes(normalized)
  ) {
    return false;
  }
  const combined = `${header || ""}\n${htmlContent || ""}\n${cssContent || ""}`;
  if (/rf0-header-card|rf0-doc|rf0-sheet|rf0-section/i.test(combined)) {
    return true;
  }
  return false;
};

/**
 * Generates an offline-safe Code-128 PNG data URI via `bwip-js` without
 * embedded raster caption so the caption renders razor-sharp in the page font.
 */
export const generateBarcodeDataUri = async (barcodeValue, { includeText = false } = {}) => {
  const code = normalizeBarcodeKey(barcodeValue);
  if (!code) return "";
  try {
    const buffer = await bwipjs.toBuffer({
      bcid: "code128",
      text: code,
      scale: 3,
      height: 15,
      includetext: Boolean(includeText),
      textxalign: "center",
      paddingwidth: 2,
      paddingheight: 1,
      backgroundcolor: "FFFFFF",
    });
    return `data:image/png;base64,${buffer.toString("base64")}`;
  } catch (err) {
    console.warn("[reportFormat] bwip-js barcode generation failed:", code, err?.message || err);
    return "";
  }
};

/**
 * Splits multi-line date/time text (`13-09-2025 10:36 AM` or `13-09-2025\n10:36 AM`)
 * into tidy date & time columns mirroring clinical lab headers.
 */
const splitDateTimePair = (rawValue) => {
  const cleaned = cleanText(rawValue);
  if (!cleaned) return { date: "", time: "" };
  const match = cleaned.match(
    /^(\d{1,4}[-/]\d{1,2}[-/]\d{1,4}|\d{1,2}\s+[A-Za-z]{3,9}\s+\d{2,4})[\s,T]+(.+)$/
  );
  if (match) {
    return { date: cleanText(match[1]), time: cleanText(match[2]) };
  }
  return { date: cleaned, time: "" };
};

/**
 * Extracts structured patient, timestamp, and barcode metadata from either the
 * modern `.rf0-header-card` markup or legacy `.report-details` header HTML.
 */
export const extractFormat0HeaderData = (headerHtml = "") => {
  const data = {
    patientName: "",
    ageSex: "",
    referredBy: "",
    regNo: "",
    labName: "",
    investigations: "",
    registeredOn: "",
    collectedOn: "",
    receivedOn: "",
    reportedOn: "",
    barcodeText: "",
    barcodeSrc: "",
    barcodeHasEmbeddedText: false,
  };

  if (!headerHtml || typeof headerHtml !== "string") {
    return data;
  }

  const $ = cheerio.load(headerHtml, null, false);

  const pickByAttrOrSelector = (field, selectors = []) => {
    const byAttr = cleanText($(`[data-rf0-field="${field}"]`).first().text());
    if (byAttr) return byAttr;
    for (const sel of selectors) {
      const text = cleanText($(sel).first().text());
      if (text) return text;
    }
    return "";
  };

  const pickDateWithSiblingTime = (field, selectors = []) => {
    const attrEl = $(`[data-rf0-field="${field}"]`).first();
    if (attrEl.length) {
      const mainTxt = cleanText(attrEl.text());
      const siblingTime = cleanText(attrEl.closest("tr").find(".rf0-dt-time").first().text());
      if (mainTxt && siblingTime && !mainTxt.includes(siblingTime)) {
        return `${mainTxt} ${siblingTime}`;
      }
      if (mainTxt) return mainTxt;
    }
    return pickByAttrOrSelector(field, selectors);
  };

  data.patientName = pickByAttrOrSelector("patientName", ["#patientName", ".patientName"]);
  data.ageSex = pickByAttrOrSelector("ageSex", ["#agesex", ".agesex"]);
  data.referredBy = pickByAttrOrSelector("referredBy", ["#referredBy", ".referredBy"]);
  data.regNo = pickByAttrOrSelector("regNo", ["#regno", ".regno"]);
  data.labName = pickByAttrOrSelector("labName", ["#labName", ".labName"]);
  data.investigations = pickByAttrOrSelector("investigations", [
    "#investigations",
    ".investigations",
  ]);
  data.registeredOn = pickDateWithSiblingTime("registeredOn", ["#registeredOn", ".registeredOn"]);
  data.collectedOn = pickDateWithSiblingTime("collectedOn", ["#collectedOn", ".collectedOn"]);
  data.receivedOn = pickDateWithSiblingTime("receivedOn", ["#receivedOn", ".receivedOn"]);
  data.reportedOn = pickDateWithSiblingTime("reportedOn", ["#reportedOn", ".reportedOn"]);

  const barcodeImg = $(
    ".rf0-barcode-img, #barcode, .barcode-img, img[alt*='barcode' i]"
  ).first();
  if (barcodeImg.length) {
    const src = String(barcodeImg.attr("src") || "").trim();
    if (src) {
      data.barcodeSrc = src;
    }
    const embeddedAttr = String(barcodeImg.attr("data-barcode-has-text") || "").trim();
    if (embeddedAttr === "true") {
      data.barcodeHasEmbeddedText = true;
    }
    const dataCode = cleanText(barcodeImg.attr("data-barcode-code"));
    if (dataCode) {
      data.barcodeText = dataCode;
    }
  }

  if (!data.barcodeText) {
    data.barcodeText = pickByAttrOrSelector("barcodeCode", [
      ".rf0-barcode-text",
      "#rf0BarcodeText",
      "#barcodeLabel",
    ]);
  }
  if (!data.barcodeText && data.regNo) {
    data.barcodeText = data.regNo;
  }

  return data;
};

/**
 * Inspects table rows inside a `.rf0-table` / `.results-table` block to:
 * - strip UI-only columns/buttons
 * - ensure multi-parameter headings carry `.rf0-multiparam-heading-row` +
 *   underlined `.rf0-multiparam-heading-text`
 * - normalize `H`/`L` flag gutters and abnormal row styling (`HighLow`,
 *   `BoldRow`, `HLinred`).
 */
const cleanMethodContainer = ($, $container) => {
  if (!$container || !$container.length) return false;
  // Strip inline spacing / font overrides injected by rich-text editors
  $container.removeAttr("style");
  $container.find("[style]").each((_, el) => {
    $(el).removeAttr("style");
  });
  // Remove leading/trailing <br> and empty spacer elements (<p><br></p>, <p>&nbsp;</p>, etc.)
  $container.find("p, div, span, strong, em, small").each((_, el) => {
    const $el = $(el);
    if ($el.find("img, svg").length > 0) return;
    const cleaned = String($el.text() || "").replace(/\u00a0/g, " ").trim();
    if (!cleaned) $el.remove();
  });
  $container.find("br").each((_, br) => {
    const $br = $(br);
    const prev = br.previousSibling;
    const next = br.nextSibling;
    const prevEmpty =
      !prev ||
      (prev.type === "text" && !String(prev.data || "").replace(/\u00a0/g, " ").trim()) ||
      (prev.type === "tag" && prev.name === "br");
    const nextEmpty =
      !next ||
      (next.type === "text" && !String(next.data || "").replace(/\u00a0/g, " ").trim()) ||
      (next.type === "tag" && next.name === "br");
    if (prevEmpty || nextEmpty) {
      $br.remove();
    }
  });
  const textRemaining = String($container.text() || "").replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
  if (!textRemaining) {
    $container.remove();
    return false;
  }
  return true;
};

const normalizeTableBlock = ($, table, { HighLow = true, HLinred = true, BoldRow = true } = {}) => {
  table.addClass("rf0-table");

  // Strip UI action header/cells first if present
  table.find("th.rf0-ui-col, td.rf0-ui-col, .rf0-row-actions, .rf0-section-controls").remove();

  // Remove trailing "Action" column from legacy tables
  const headerThs = table.find("thead tr").first().find("th");
  const actionColIdx = [];
  headerThs.each((idx, th) => {
    const label = cleanText($(th).text()).toLowerCase();
    if (label === "action" || label === "actions" || label === "delete") {
      actionColIdx.push(idx);
    }
  });
  if (actionColIdx.length > 0) {
    table.find("tr").each((_, tr) => {
      const cells = $(tr).children("th, td");
      actionColIdx.forEach((idx) => {
        cells.eq(idx).remove();
      });
    });
  }

  const rows = table.find("tbody tr").toArray();
  const rowMeta = rows.map((tr) => {
    const $tr = $(tr);
    const cells = $tr.children("td");
    const isMethodRow =
      $tr.hasClass("method-row") ||
      $tr.hasClass("instrument-row") ||
      $tr.hasClass("rf0-method-row");
    const isDocRow =
      $tr.hasClass("rf0-doc-row") ||
      $tr.hasClass("documented-row") ||
      $tr.find(".documented-content, .rf0-doc-content").length > 0;
    const isSubParam =
      $tr.hasClass("rf0-subparam-row") ||
      $tr.hasClass("sub-parameter") ||
      $tr.find('#parameters, .rf0-subparam-name, [data-subparam="true"]').length > 0 ||
      /margin-left\s*:\s*[1-9]|padding-left\s*:\s*[1-9]/i.test(
        String(cells.first().attr("style") || "") +
          String(cells.first().find("div, span").first().attr("style") || "")
      );

    const testCell = cells.eq(0);
    const valCell = cells.eq(1);
    const unitCell = cells.eq(2);
    const refCell = cells.eq(3);

    const isExplicitMultiHeading =
      $tr.hasClass("rf0-multiparam-heading-row") ||
      $tr.hasClass("multi-parameter-heading-row") ||
      $tr.attr("data-multiparam-heading") === "true" ||
      $tr.find(".rf0-multiparam-heading-text, .multi-parameter-heading-text").length > 0;

    return {
      $tr,
      cells,
      isMethodRow,
      isDocRow,
      isSubParam,
      isExplicitMultiHeading,
      testText: cleanText(testCell.text()),
      valText: cleanText(valCell.text()),
      unitText: cleanText(unitCell.text()),
      refText: cleanText(refCell.text()),
    };
  });

  // Structural fallback: promote any empty-result heading immediately followed by sub-parameters
  for (let i = 0; i < rowMeta.length; i++) {
    const cur = rowMeta[i];
    if (cur.isMethodRow || cur.isDocRow) continue;
    if (cur.isExplicitMultiHeading) {
      cur.isHeading = true;
      continue;
    }
    if (
      cur.testText &&
      cur.cells.length >= 2 &&
      isMeaningfullyEmptyCell(cur.valText) &&
      isMeaningfullyEmptyCell(cur.unitText) &&
      isMeaningfullyEmptyCell(cur.refText)
    ) {
      // Look ahead past optional method rows for a child sub-parameter row
      let nextIdx = i + 1;
      while (nextIdx < rowMeta.length && rowMeta[nextIdx].isMethodRow) {
        nextIdx += 1;
      }
      if (nextIdx < rowMeta.length && rowMeta[nextIdx].isSubParam) {
        cur.isHeading = true;
      }
    }
  }

  for (const meta of rowMeta) {
    const { $tr, cells, isMethodRow, isDocRow, isSubParam, isHeading } = meta;
    if (isDocRow) {
      $tr.addClass("rf0-doc-row");
      continue;
    }
    if (isMethodRow) {
      $tr.addClass("rf0-method-row");
      const hasContent = cleanMethodContainer($, $tr.children("td").first());
      if (!hasContent) $tr.remove();
      continue;
    }

    // Sanitize inline CKEditor/Quill whitespace & margins inside embedded method/instrument lines
    cells.find(".rf0-method-lines, .methods").each((_, mNode) => {
      cleanMethodContainer($, $(mNode));
    });

    if (cells.length >= 1) cells.eq(0).addClass("rf0-col-test");
    if (cells.length >= 2) cells.eq(1).addClass("rf0-col-val");
    if (cells.length >= 3) cells.eq(2).addClass("rf0-col-unit");
    if (cells.length >= 4) cells.eq(3).addClass("rf0-col-ref");

    if (isHeading) {
      $tr.addClass("rf0-multiparam-heading-row");
      const firstCell = cells.eq(0);
      if (firstCell.find(".rf0-multiparam-heading-text").length === 0) {
        const headingLabel =
          cleanText(
            firstCell.find(".rf0-test-title, .test-name-cell, .multi-parameter-heading-text").first().text()
          ) || cleanText(firstCell.clone().find(".rf0-method-lines, .methods, small").remove().end().text());
        const methodBlock = firstCell.find(".rf0-method-lines").first().clone();
        if (headingLabel) {
          firstCell.empty();
          firstCell.append(`<span class="rf0-multiparam-heading-text">${escapeHtml(headingLabel)}</span>`);
          if (methodBlock.length) firstCell.append(methodBlock);
        }
      }
      // Blank out accidental "-" placeholders in heading value/unit/ref cells
      cells.slice(1).each((_, td) => {
        if (isMeaningfullyEmptyCell($(td).text())) $(td).empty();
      });
      continue;
    }

    if (isSubParam) {
      $tr.addClass("rf0-subparam-row");
    }

    // Normalize value + abnormal H/L flag alignment
    if (cells.length >= 2) {
      const valCell = cells.eq(1);
      const rawFlagEl = valCell.find(".rf0-flag").first();
      const rawValEl = valCell.find(".rf0-val-text").first();
      let flagCode = normalizeFlagToken(rawFlagEl.text());
      let valString = cleanText(rawValEl.text());

      if (!rawValEl.length) {
        const fullText = cleanText(valCell.text());
        const m = fullText.match(/^([HL])\s+(.+)$/i);
        if (m) {
          flagCode = normalizeFlagToken(m[1]);
          valString = cleanText(m[2]);
        } else {
          valString = fullText;
        }
      }

      const rowAttrAbnormal =
        $tr.hasClass("rf0-row-abnormal") ||
        $tr.attr("data-abnormal") === "true" ||
        $tr.hasClass("high-value") ||
        $tr.hasClass("low-value") ||
        $tr.find(".high-value, .low-value, .rf0-val-abnormal").length > 0 ||
        Boolean(flagCode);

      if (rowAttrAbnormal) {
        $tr.addClass("rf0-row-abnormal");
        if (BoldRow) $tr.addClass("rf0-row-bold");
        else $tr.removeClass("rf0-row-bold");
        if (HLinred) $tr.addClass("rf0-row-red");
        else $tr.removeClass("rf0-row-red");
      } else {
        $tr.removeClass("rf0-row-abnormal rf0-row-bold rf0-row-red");
      }

      if (!rawValEl.length) {
        valCell.empty();
        if (flagCode && HighLow) {
          valCell.append(
            `<span class="rf0-val-wrap"><span class="rf0-flag">${escapeHtml(
              flagCode
            )}</span><span class="rf0-val-text">${escapeHtml(valString)}</span></span>`
          );
        } else if (flagCode && !HighLow) {
          valCell.append(
            `<span class="rf0-val-wrap"><span class="rf0-flag rf0-flag-empty"></span><span class="rf0-val-text">${escapeHtml(
              valString
            )}</span></span>`
          );
        } else {
          valCell.append(
            `<span class="rf0-val-wrap"><span class="rf0-flag rf0-flag-empty"></span><span class="rf0-val-text">${escapeHtml(
              valString
            )}</span></span>`
          );
        }
      } else if (!HighLow) {
        rawFlagEl.addClass("rf0-flag-hidden").empty();
      } else if (flagCode) {
        rawFlagEl.removeClass("rf0-flag-empty rf0-flag-hidden").text(flagCode);
      }
    }
  }
};

/**
 * Cleans up and normalizes report body markup for Format Default PDF output.
 */
export const normalizeFormat0BodyMarkup = (
  htmlContent = "",
  { HighLow = true, HLinred = true, BoldRow = true } = {}
) => {
  const safeMarkup = sanitizePdfMarkup(htmlContent || "");
  if (!safeMarkup.trim()) return "";

  const $ = cheerio.load(safeMarkup, null, false);

  // Strip UI controls, action buttons, interactive hints, editable markers, and stale end-of-report markers
  $(
    "button, .delete-btn, .btn-danger, .delete, .rf0-ui-only, .rf0-section-controls, .rf0-row-actions, .rf0-page-chrome, .rf0-end-of-report, .noprint, .no-print"
  ).remove();
  $("[contenteditable]").removeAttr("contenteditable");

  // Unwrap screen-only A4 page wrappers if caller passed paginated HTML
  if ($(".rf0-sheet-body").length > 0 && $(".category-div, .rf0-section").length > 0) {
    const sectionsHtml = $(".rf0-section, .category-div")
      .toArray()
      .map((el) => $.html(el))
      .join("\n");
    const $$ = cheerio.load(sectionsHtml, null, false);
    $$(".rf0-end-of-report").remove();
    $$("table").each((_, tbl) => {
      normalizeTableBlock($$, $$(tbl), { HighLow, HLinred, BoldRow });
    });
    return $$.html() || "";
  }

  $("table").each((_, tbl) => {
    const $tbl = $(tbl);
    // Avoid overwriting small rich tables embedded inside CKEditor documented narratives
    if ($tbl.closest(".documented-content, .rf0-doc-content").length > 0) {
      $tbl.addClass("rf0-doc-inner-table");
      return;
    }
    normalizeTableBlock($, $tbl, { HighLow, HLinred, BoldRow });
  });

  // Remove empty spacer nodes and stale legacy margin hacks on notes/remarks
  $(".notes, .remark-row, .advice, .remarks, .rf0-note-row").each((_, el) => {
    const $el = $(el);
    $el.find("span").each((__, sp) => {
      const st = String($(sp).attr("style") || "");
      if (/margin-left\s*:\s*5\d%/i.test(st)) {
        $(sp).removeAttr("style");
      }
    });
  });

  return $.html() || "";
};

/**
 * Splits normalized body sections by contiguous `data-specimen-barcode` so
 * each group renders with the exact header barcode belonging to its tests.
 */
export const splitBodyBySpecimenGroups = (normalizedHtml = "", defaultBarcode = "") => {
  const fallbackCode = normalizeBarcodeKey(defaultBarcode);
  const $ = cheerio.load(normalizedHtml || "", null, false);
  const sectionNodes = $(".rf0-section, .category-div").toArray();

  if (sectionNodes.length === 0) {
    return [
      {
        barcode: fallbackCode,
        barcodeSrc: "",
        sampleType: "",
        bodyHtml: normalizedHtml || "",
      },
    ];
  }

  const groups = [];
  for (const node of sectionNodes) {
    const $node = $(node);
    const rawCode = normalizeBarcodeKey($node.attr("data-specimen-barcode")) || fallbackCode;
    const rawImg = String($node.attr("data-specimen-barcode-img") || "").trim();
    const rawSample = cleanText($node.attr("data-specimen-sample"));
    // Remove transient huge base64 data attr from rendered body HTML to keep PDF DOM light
    $node.removeAttr("data-specimen-barcode-img");

    const sectionHtml = $.html(node);
    const prev = groups[groups.length - 1];
    if (prev && prev.barcode.toUpperCase() === rawCode.toUpperCase()) {
      prev.sections.push(sectionHtml);
      if (!prev.barcodeSrc && rawImg) prev.barcodeSrc = rawImg;
      if (!prev.sampleType && rawSample) prev.sampleType = rawSample;
    } else {
      groups.push({
        barcode: rawCode,
        barcodeSrc: rawImg,
        sampleType: rawSample,
        sections: [sectionHtml],
      });
    }
  }

  return groups.map((g) => ({
    barcode: g.barcode,
    barcodeSrc: g.barcodeSrc,
    sampleType: g.sampleType,
    bodyHtml: g.sections.join("\n"),
  }));
};

/**
 * Computes safe header top margin in CSS pixels so fixed Puppeteer running
 * header never touches or clips body content.
 */
export const computeFormat0HeaderHeightPx = ({
  headermargin = 2.8,
  showInvest = false,
  investigationsText = "",
  layerone = false,
  headerData = null,
} = {}) => {
  const userMarginPx = Math.max(0, parseNumericValue(headermargin, 2.8)) * 37.7952755906;
  const info = headerData || {};
  const hasInvestRow = Boolean(showInvest && cleanText(investigationsText || info.investigations));
  const investExtra = hasInvestRow
    ? Math.min(48, Math.max(22, Math.ceil(cleanText(investigationsText || info.investigations).length / 68) * 14 + 10))
    : 0;
  const extraWrapLines =
    Math.max(0, Math.ceil(cleanText(info.labName).length / 28) - 1) +
    Math.max(0, Math.ceil(cleanText(info.patientName).length / 26) - 1) +
    Math.max(0, Math.ceil(cleanText(info.referredBy).length / 28) - 1);
  const wrapExtraPx = Math.min(48, extraWrapLines * 14);
  const baseCardHeightPx = layerone ? 108 : 114;
  const topGapPx = 12;
  return Math.round(userMarginPx + baseCardHeightPx + investExtra + wrapExtraPx + topGapPx);
};

/**
 * Builds Puppeteer isolated `headerTemplate` HTML matching the boxed 3-column
 * clinical design from the reference sample PDF, parameterized per active barcode.
 */
export const buildFormat0HeaderTemplate = async ({
  headerData,
  headermargin = 2.8,
  leftMarginPx = BASE_SIDE_MARGIN_PX,
  rightMarginPx = BASE_SIDE_MARGIN_PX,
  selectedFontSize = 11,
  selectedFontFamily = DEFAULT_PDF_FONT_FAMILY,
  showInvest = false,
  layerone = false,
  barcodeText = "",
  barcodeSrc = "",
  barcodeHasEmbeddedText = false,
} = {}) => {
  const info = headerData || {};
  const topPadPx = Math.max(0, parseNumericValue(headermargin, 2.8)) * 37.7952755906;
  const fontStack = resolveFormat0ChromeFontStack(selectedFontFamily);
  const bodySize = Math.max(9.5, Math.min(13, parseNumericValue(selectedFontSize, 11)));
  const headerFontSizePx = Math.max(9.5, Math.min(11.5, Number((bodySize * 0.92).toFixed(1))));

  const regDT = splitDateTimePair(info.registeredOn);
  const colDT = splitDateTimePair(info.collectedOn);
  const recDT = splitDateTimePair(info.receivedOn);
  const repDT = splitDateTimePair(info.reportedOn);

  const effectiveBarcode = cleanText(barcodeText || info.barcodeText || info.regNo);
  const effectiveBarcodeImg = String(barcodeSrc || info.barcodeSrc || "").trim();
  const showTextBelowBarcode =
    Boolean(effectiveBarcode) && (!effectiveBarcodeImg || !barcodeHasEmbeddedText);

  const row = (label, value, { bold = false, hidden = false } = {}) => {
    if (hidden) return "";
    return `
      <tr>
        <td style="padding:1.5px 6px 1.5px 0;font-weight:700;color:#111827;white-space:nowrap;vertical-align:top;width:82px;">${escapeHtml(
          label
        )}</td>
        <td style="padding:1.5px 6px 1.5px 0;font-weight:${
          bold ? "700" : "400"
        };color:#0f172a;vertical-align:top;word-break:normal;overflow-wrap:break-word;">${escapeHtml(value || "—")}</td>
      </tr>
    `;
  };

  const dtRow = (label, dt, { hidden = false } = {}) => {
    if (hidden) return "";
    return `
      <tr>
        <td style="padding:1.5px 5px 1.5px 0;font-weight:700;color:#111827;white-space:nowrap;vertical-align:top;width:84px;">${escapeHtml(
          label
        )}</td>
        <td style="padding:1.5px 6px 1.5px 0;font-weight:400;color:#0f172a;white-space:nowrap;vertical-align:top;">${escapeHtml(
          dt.date || "—"
        )}</td>
        <td style="padding:1.5px 0;font-weight:400;color:#0f172a;white-space:nowrap;vertical-align:top;">${escapeHtml(
          dt.time || ""
        )}</td>
      </tr>
    `;
  };

  const investHtml =
    showInvest && cleanText(info.investigations)
      ? `<div style="margin-top:4px;padding-top:3px;border-top:1px solid #e2e8f0;font-size:${headerFontSizePx}px;line-height:1.25;color:#0f172a;">
           <strong style="font-weight:700;">Investigations:</strong>
           <span>${escapeHtml(info.investigations)}</span>
         </div>`
      : "";

  return `
    <style>html, body { margin: 0 !important; padding: 0 !important; width: 100%; font-family: ${fontStack}; font-variant-numeric: tabular-nums; }</style>
    <div style="width:100%;margin:0;box-sizing:border-box;padding:${Math.round(topPadPx)}px ${Math.round(
    rightMarginPx
  )}px 0 ${Math.round(
    leftMarginPx
  )}px;font-family:${fontStack};font-size:${headerFontSizePx}px;font-variant-numeric:tabular-nums;color:#0f172a;-webkit-print-color-adjust:exact;print-color-adjust:exact;">
      <div style="border:1px solid #1e293b;background:#ffffff;padding:6px 10px;box-sizing:border-box;">
        <table style="width:100%;border-collapse:collapse;table-layout:fixed;">
          <tr>
            <td style="width:45%;vertical-align:top;padding:0 6px 0 0;">
              <table style="width:100%;border-collapse:collapse;font-size:${headerFontSizePx}px;line-height:1.28;">
                ${row("Patient Name:", info.patientName, { bold: true })}
                ${row("Age / Sex:", info.ageSex)}
                ${row("Referred By:", info.referredBy)}
                ${row("Reg. no:", info.regNo, { bold: true })}
                ${row("Lab Name:", info.labName)}
              </table>
            </td>
            <td style="width:33%;vertical-align:top;padding:0 6px 0 4px;">
              <table style="width:100%;border-collapse:collapse;font-size:${headerFontSizePx}px;line-height:1.28;">
                ${dtRow("Registered on:", regDT)}
                ${dtRow("Collected on:", colDT, { hidden: Boolean(layerone) })}
                ${dtRow("Received on:", recDT, { hidden: Boolean(layerone) })}
                ${dtRow("Reported on:", repDT)}
              </table>
            </td>
            <td style="width:22%;vertical-align:middle;text-align:right;padding:0;">
              ${
                effectiveBarcodeImg
                  ? `<div style="display:inline-flex;flex-direction:column;align-items:center;justify-content:center;max-width:100%;">
                       <img src="${effectiveBarcodeImg}" alt="Barcode" style="display:block;max-width:148px;width:auto;height:36px;object-fit:contain;" />
                       ${
                         showTextBelowBarcode
                           ? `<div style="margin-top:2px;font-size:9.5px;font-weight:700;letter-spacing:0.6px;color:#0f172a;text-align:center;">${escapeHtml(
                               effectiveBarcode
                             )}</div>`
                           : ""
                       }
                     </div>`
                  : effectiveBarcode
                  ? `<div style="font-size:10px;font-weight:700;color:#0f172a;text-align:center;">${escapeHtml(
                      effectiveBarcode
                    )}</div>`
                  : ""
              }
            </td>
          </tr>
        </table>
        ${investHtml}
      </div>
    </div>
  `;
};

const extractFooterQrSrc = (footerHtml = "", headerHtml = "") => {
  for (const markup of [footerHtml, headerHtml]) {
    if (!markup) continue;
    const $ = cheerio.load(markup, null, false);
    const qrBlock = $(".qr-div, .rf0-qr-block").first();
    if (!qrBlock.length) continue;
    const isHidden =
      qrBlock.hasClass("sign") ||
      /display\s*:\s*none/i.test(String(qrBlock.attr("style") || ""));
    if (isHidden) continue;
    const src = String(qrBlock.find("#qrimg, img").first().attr("src") || "").trim();
    if (src && !/\/scaner\.png$/i.test(src)) {
      return src;
    }
  }
  return "";
};

const buildDefaultSignaturesRowHtml = ({
  footerHtml = "",
  showlab = false,
  showdoctorfirst = true,
  showdoctorsecond = true,
  fontSizePx = 10,
} = {}) => {
  const blocks = [];
  const $ = cheerio.load(footerHtml || "", null, false);

  const pickSig = (cls, nameSel, defaultRole) => {
    const box = $(cls).first();
    if (!box.length) return null;
    const imgSrc = String(box.find("img").first().attr("src") || "").trim();
    const lines = box
      .find("p, .rf0-sig-line, .sig-text-line")
      .toArray()
      .map((el) => cleanText($(el).text()))
      .filter(Boolean);
    const rawName = cleanText(box.find(nameSel).first().text()) || lines[0] || "";
    const extraLines = lines.filter((l) => l !== rawName);
    if (!imgSrc && !rawName && extraLines.length === 0) return null;
    return {
      imgSrc,
      name: rawName || defaultRole,
      extraLines,
    };
  };

  if (showlab) {
    const s = pickSig(".labincharge, .rf0-sig-lab", "#labincharge, .rf0-sig-name", "Lab Incharge");
    if (s) blocks.push(s);
  }
  if (showdoctorfirst !== false) {
    const s = pickSig(".firstdoctor, .rf0-sig-doc1", "#firstdoctor, .rf0-sig-name", "");
    if (s) blocks.push(s);
  }
  if (showdoctorsecond !== false) {
    const s = pickSig(".seconddoctor, .rf0-sig-doc2", "#seconddoctor, .rf0-sig-name", "");
    if (s) blocks.push(s);
  }

  if (blocks.length === 0) return "";

  return `
    <div style="display:flex;align-items:flex-end;justify-content:flex-end;gap:22px;flex:1;padding-right:10px;">
      ${blocks
        .map(
          (b) => `
          <div style="text-align:center;min-width:110px;max-width:170px;line-height:1.25;">
            ${
              b.imgSrc
                ? `<img src="${b.imgSrc}" alt="Signature" style="display:block;margin:0 auto 3px auto;max-height:40px;max-width:120px;object-fit:contain;" />`
                : ""
            }
            <div style="font-size:${fontSizePx}px;font-weight:700;color:#0f172a;">${escapeHtml(
              b.name
            )}</div>
            ${b.extraLines
              .map(
                (line) =>
                  `<div style="font-size:${Math.max(
                    8.5,
                    fontSizePx - 1
                  )}px;color:#334155;">${escapeHtml(line)}</div>`
              )
              .join("")}
          </div>
        `
        )
        .join("")}
    </div>
  `;
};

/**
 * Computes exact footer reserve height in px so Chromium never clips signatures or QR.
 */
export const computeFormat0FooterHeightPx = ({
  footermarginPx = 0,
  signatureLayout = null,
  showlab = false,
  showdoctorfirst = true,
  showdoctorsecond = true,
  hasQr = false,
  hasSignatures = false,
} = {}) => {
  const userFooterPx = Math.max(0, parseNumericValue(footermarginPx, 0));
  const normalizedSig = normalizeSignatureLayout(signatureLayout);
  const isCustomSig = Boolean(normalizedSig.isCustom || normalizedSig.footer?.isCustom);

  if (isCustomSig) {
    const stageH = computeSignatureStageHeightPx(normalizedSig, {
      lab: Boolean(showlab),
      doc1: showdoctorfirst !== false,
      doc2: showdoctorsecond !== false,
    });
    return Math.round(Math.max(92, stageH + userFooterPx + 24));
  }

  const baseFooterPx = hasSignatures ? 92 : hasQr ? 80 : 42;
  return Math.round(baseFooterPx + userFooterPx);
};

/**
 * Builds Puppeteer `footerTemplate` HTML containing verification QR (when signed
 * off / allowed), optional signatures, and an aligned right slot reserved for
 * continuous `Page X of Y` stamping across merged specimen groups.
 */
export const buildFormat0FooterTemplate = async ({
  footer = "",
  header = "",
  footermarginPx = 0,
  leftMarginPx = BASE_SIDE_MARGIN_PX,
  rightMarginPx = BASE_SIDE_MARGIN_PX,
  selectedFontSize = 11,
  selectedFontFamily = DEFAULT_PDF_FONT_FAMILY,
  signatureLayout = null,
  showlab = false,
  showdoctorfirst = true,
  showdoctorsecond = true,
  renderNativePageNumber = false,
} = {}) => {
  const fontStack = resolveFormat0ChromeFontStack(selectedFontFamily);
  const fontSize = Math.max(9, Math.min(12, parseNumericValue(selectedFontSize, 10)));
  const rawQrSrc = extractFooterQrSrc(footer, header);
  const qrSrc = rawQrSrc ? await inlineSingleImgDataUri(rawQrSrc) : "";
  const normalizedSig = normalizeSignatureLayout(signatureLayout);
  const hasCustomLayout = Boolean(normalizedSig.isCustom || normalizedSig.footer?.isCustom);

  if (hasCustomLayout && footer) {
    // Delegate custom absolute-positioned signature stages while ensuring QR gate & inline images
    try {
      const sigResult = applySignatureLayoutToFooterHtml({
        rawFooterHtml: sanitizePdfMarkup(footer),
        signatureLayout,
        baseFontSizePx: fontSize,
        isFormat5: false,
        showLab: showlab,
        showDoc1: showdoctorfirst,
        showDoc2: showdoctorsecond,
      });
      const $f = cheerio.load(sigResult.footerHtml || footer, { decodeEntities: false });
      $f(".rf0-page-number").remove();
      if (!qrSrc) {
        $f(".qr-div, .rf0-qr-block").remove();
      } else {
        $f(".qr-div, .rf0-qr-block").removeClass("sign").attr("style", "display:flex;align-items:flex-end;flex-shrink:0;width:56px;");
        $f("#qrimg").attr("src", qrSrc).attr("style", "display:block;width:54px;height:54px;object-fit:contain;");
      }
      const inlinedFooterHtml = await inlineAllImgsAsDataUris($f.html() || "");
      const pageTag = renderNativePageNumber
        ? `<div style="position:absolute;right:${Math.round(rightMarginPx)}px;bottom:${Math.round(
            Math.max(8, footermarginPx + 8)
          )}px;font-size:9px;color:#334155;font-family:${fontStack};">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>`
        : "";
      const stageMinH = Math.max(58, sigResult.stageHeightPx || 64);
      return `
        <div style="width:100%;position:relative;box-sizing:border-box;padding:0 ${Math.round(
          rightMarginPx + 72
        )}px ${Math.round(footermarginPx)}px ${Math.round(
        leftMarginPx
      )}px;font-family:${fontStack};font-size:${fontSize}px;color:#0f172a;-webkit-print-color-adjust:exact;print-color-adjust:exact;">
          <style>
            .pdf-footer-div { width: 100%; font-family: ${fontStack}; font-size: ${fontSize}px; font-variant-numeric: tabular-nums; }
            .pdf-footer-div .rf0-footer-flex { display: flex; align-items: flex-end; gap: 10px; width: 100%; }
            .pdf-footer-div .signed-off-div2 { flex: 1; position: relative; min-height: ${stageMinH}px; }
            .pdf-footer-div .rf0-sig-name { font-weight: 700; color: #0f172a; font-size: ${Math.max(9, fontSize - 0.5)}px; }
            .pdf-footer-div .rf0-sig-line { color: #334155; font-size: ${Math.max(8, fontSize - 1.5)}px; }
            ${sigResult.layoutCss || ""}
          </style>
          <div class="pdf-footer-div">${inlinedFooterHtml}</div>
          ${pageTag}
        </div>
      `;
    } catch (sigErr) {
      console.warn("[reportFormat] Custom signature layout fallback triggered:", sigErr?.message || sigErr);
    }
  }

  const rawSigRowHtml = buildDefaultSignaturesRowHtml({
    footerHtml: footer,
    showlab,
    showdoctorfirst,
    showdoctorsecond,
    fontSizePx: Math.max(9, fontSize - 1),
  });
  const sigRowHtml = rawSigRowHtml ? await inlineAllImgsAsDataUris(rawSigRowHtml) : "";

  const qrBlockHtml = qrSrc
    ? `<div style="display:flex;align-items:flex-end;flex-shrink:0;">
         <img src="${qrSrc}" alt="QR Code" style="display:block;width:54px;height:54px;object-fit:contain;" />
       </div>`
    : `<div style="width:54px;height:1px;flex-shrink:0;"></div>`;

  const pageNumberHtml = renderNativePageNumber
    ? `<div style="font-size:9.5px;color:#1e293b;white-space:nowrap;font-weight:400;">Page <span class="pageNumber"></span> of <span class="totalPages"></span></div>`
    : `<div style="min-width:74px;height:14px;"></div>`;

  return `
    <div style="width:100%;box-sizing:border-box;padding:4px ${Math.round(
      rightMarginPx
    )}px ${Math.round(Math.max(10, footermarginPx + 10))}px ${Math.round(
    leftMarginPx
  )}px;font-family:${fontStack};font-size:${fontSize}px;font-variant-numeric:tabular-nums;color:#0f172a;-webkit-print-color-adjust:exact;print-color-adjust:exact;">
      <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:12px;width:100%;">
        ${qrBlockHtml}
        ${sigRowHtml || '<div style="flex:1;"></div>'}
        <div style="display:flex;align-items:flex-end;justify-content:flex-end;flex-shrink:0;padding-bottom:2px;">
          ${pageNumberHtml}
        </div>
      </div>
    </div>
  `;
};

/**
 * Generates Format Default print CSS matching the clean clinical reference PDF.
 */
export const buildFormat0BodyCss = ({
  selectedFontSize = 11.5,
  selectedFontFamily = DEFAULT_PDF_FONT_FAMILY,
  RowSpacing = 6,
  hideCategories = false,
  hideTableHeadings = false,
  HLinred = true,
  BoldRow = true,
} = {}) => {
  const fontSize = Math.max(8.5, Math.min(16, parseNumericValue(selectedFontSize, 11.5)));
  const methodFontPx = computeMethodInstrumentFontSizePx(fontSize, 6);
  const rowPadY = Math.max(1.0, Math.min(4.5, parseNumericValue(RowSpacing, 6) * 0.22));
  const fontStack = resolveFormat0FontStack(selectedFontFamily);
  const abnormalColor = HLinred ? "#dc2626" : "#0f172a";
  const abnormalWeight = BoldRow ? "700" : "500";

  return `
    @page {
      size: A4 portrait;
    }
    *, *::before, *::after {
      box-sizing: border-box;
    }
    html, body {
      margin: 0;
      padding: 0;
      width: 100%;
      background: transparent !important;
      color: #0f172a;
      font-family: ${fontStack};
      font-size: ${fontSize}px;
      line-height: 1.2;
      font-variant-numeric: tabular-nums;
      -webkit-font-smoothing: antialiased;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    .rf0-print-root {
      width: 100%;
      font-family: ${fontStack};
    }
    .rf0-section, .category-div {
      width: 100%;
      margin: 0 0 6px 0;
      padding: 0;
      break-inside: auto;
    }
    .rf0-category-heading {
      display: ${hideCategories ? "none" : "block"};
      text-align: center;
      font-size: ${(fontSize * 1.1).toFixed(1)}px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.45px;
      color: #0f172a;
      margin: 0 0 1px 0;
      break-after: avoid;
      page-break-after: avoid;
    }
    .rf0-panel-heading {
      text-align: center;
      font-size: ${(fontSize * 1.12).toFixed(1)}px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.4px;
      color: #0f172a;
      margin: 0 0 3px 0;
      break-after: avoid;
      page-break-after: avoid;
    }
    .rf0-table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
      margin: 0;
    }
    .rf0-table thead {
      display: ${hideTableHeadings ? "none" : "table-header-group"};
    }
    .rf0-table thead th {
      background: #f1f5f9 !important;
      color: #0f172a;
      font-weight: 700;
      font-size: ${Math.max(9.5, fontSize * 0.94).toFixed(1)}px;
      letter-spacing: 0.15px;
      text-align: left;
      padding: ${Math.max(2.5, rowPadY + 1.2).toFixed(1)}px 6px;
      border-top: 1px solid #cbd5e1;
      border-bottom: 1px solid #cbd5e1;
      vertical-align: middle;
    }
    .rf0-table tbody tr {
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .rf0-table td {
      padding: ${rowPadY.toFixed(1)}px 6px;
      vertical-align: top;
      font-size: ${fontSize}px;
      line-height: 1.18;
      color: #0f172a;
      border: none;
    }
    .rf0-table td p {
      margin: 0;
      padding: 0;
    }
    .rf0-col-test {
      width: 42%;
      word-break: break-word;
    }
    .rf0-col-val {
      width: 20%;
      word-break: break-word;
    }
    .rf0-col-unit {
      width: 14%;
      color: #1e293b;
      word-break: break-word;
    }
    .rf0-col-ref {
      width: 24%;
      color: #1e293b;
      white-space: pre-line;
      word-break: break-word;
    }
    .rf0-val-wrap {
      display: inline-flex;
      align-items: baseline;
      gap: 4px;
      max-width: 100%;
    }
    .rf0-flag {
      display: inline-block;
      width: 13px;
      flex-shrink: 0;
      font-weight: 700;
      text-align: left;
    }
    .rf0-flag-empty, .rf0-flag-hidden {
      visibility: hidden;
    }
    .rf0-val-text {
      display: inline-block;
      white-space: pre-wrap;
    }
    tr.rf0-multiparam-heading-row {
      break-after: avoid;
      page-break-after: avoid;
    }
    tr.rf0-multiparam-heading-row td.rf0-col-test {
      padding-top: ${(rowPadY + 2.0).toFixed(1)}px;
      padding-bottom: 1.0px;
    }
    .rf0-multiparam-heading-text,
    .multi-parameter-heading-text {
      display: inline-block;
      font-weight: 700;
      color: #0f172a;
      text-decoration: underline !important;
      text-underline-offset: 2.5px;
      text-decoration-thickness: 1.25px;
    }
    tr.rf0-subparam-row td.rf0-col-test {
      padding-left: 16px !important;
    }
    tr.rf0-row-abnormal.rf0-row-bold td {
      font-weight: ${abnormalWeight} !important;
    }
    tr.rf0-row-abnormal.rf0-row-red td,
    tr.rf0-row-abnormal.rf0-row-red .rf0-flag,
    tr.rf0-row-abnormal.rf0-row-red .rf0-val-text {
      color: ${abnormalColor} !important;
    }
    .rf0-method-lines {
      margin: 0.5px 0 0 0 !important;
      padding: 0 !important;
      font-size: ${methodFontPx}px !important;
      line-height: 1.12 !important;
      color: #64748b !important;
      font-weight: 400 !important;
    }
    .rf0-method-lines p,
    .rf0-method-lines div,
    .rf0-method-lines span,
    .rf0-method-lines .methods {
      margin: 0 !important;
      padding: 0 !important;
      font-size: ${methodFontPx}px !important;
      line-height: 1.12 !important;
      color: #64748b !important;
      font-weight: 400 !important;
    }
    tr.rf0-method-row td,
    tr.method-row td,
    tr.instrument-row td {
      padding: 0 6px 1.2px 6px !important;
      margin: 0 !important;
      font-size: ${methodFontPx}px !important;
      line-height: 1.12 !important;
      color: #64748b !important;
      font-weight: 400 !important;
      border: none !important;
      vertical-align: top !important;
    }
    tr.rf0-method-row p,
    tr.rf0-method-row div,
    tr.rf0-method-row span {
      margin: 0 !important;
      padding: 0 !important;
      font-size: ${methodFontPx}px !important;
      line-height: 1.12 !important;
      color: #64748b !important;
    }
    .rf0-notes-block {
      margin-top: 4px;
      padding: 2px 2px 1px 2px;
      font-size: ${Math.max(9.2, fontSize * 0.9).toFixed(1)}px;
      line-height: 1.3;
      color: #334155;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .rf0-note-row {
      margin: 0 0 2px 0;
      word-break: break-word;
    }
    .rf0-note-label {
      font-weight: 700;
      color: #0f172a;
      margin-right: 4px;
    }
    .rf0-doc-content,
    .documented-content {
      margin-top: 6px;
      font-size: ${Math.max(9.5, fontSize * 0.95).toFixed(1)}px;
      line-height: 1.48;
      color: #0f172a;
    }
    .rf0-doc-content p,
    .documented-content p {
      margin: 0 0 6px 0;
    }
    .rf0-doc-content h1, .rf0-doc-content h2, .rf0-doc-content h3, .rf0-doc-content h4,
    .documented-content h1, .documented-content h2, .documented-content h3, .documented-content h4 {
      margin: 10px 0 4px 0;
      font-weight: 700;
      color: #0f172a;
      break-after: avoid;
      page-break-after: avoid;
    }
    .rf0-doc-content ul, .rf0-doc-content ol,
    .documented-content ul, .documented-content ol {
      margin: 4px 0 8px 0;
      padding-left: 20px;
    }
    .rf0-doc-content li, .documented-content li {
      margin: 2px 0;
    }
    .rf0-doc-inner-table,
    .documented-content table {
      width: 100%;
      border-collapse: collapse;
      margin: 6px 0 10px 0;
      font-size: ${Math.max(9, fontSize * 0.9).toFixed(1)}px;
    }
    .rf0-doc-inner-table th,
    .rf0-doc-inner-table td,
    .documented-content table th,
    .documented-content table td {
      border: 1px solid #cbd5e1;
      padding: 4px 7px;
      text-align: left;
      vertical-align: top;
    }
    .rf0-doc-inner-table th,
    .documented-content table th {
      background: #f1f5f9 !important;
      font-weight: 700;
    }
    .rf0-section-divider {
      margin: 3px 0 2px 0;
      border-top: 1px solid #1e293b;
      height: 1px;
      width: 100%;
    }
    .rf0-print-root-final .rf0-last-section > .rf0-section-divider {
      display: none !important;
    }
    .rf0-end-of-report {
      display: flex;
      align-items: center;
      justify-content: center;
      gap: 10px;
      width: 100%;
      margin: 8px 0 2px 0;
      padding: 0;
      break-inside: avoid;
      page-break-inside: avoid;
      break-before: avoid;
      page-break-before: avoid;
    }
    .rf0-end-of-report .rf0-end-line {
      flex: 1 1 auto;
      height: 0;
      border-top: 1px solid #475569;
    }
    .rf0-end-of-report .rf0-end-label {
      flex: 0 0 auto;
      font-size: 9.5px;
      font-weight: 600;
      letter-spacing: 0.45px;
      color: #334155;
      white-space: nowrap;
    }
    .forhide {
      display: none !important;
    }
  `;
};

export const buildFormat0PdfBodyDocument = ({
  htmlContent = "",
  cssContent = "",
  selectedFontSize = 11.5,
  selectedFontFamily = DEFAULT_PDF_FONT_FAMILY,
  RowSpacing = 6,
  HighLow = true,
  HLinred = true,
  BoldRow = true,
  hideCategories = false,
  hideTableHeadings = false,
  layerone = false,
  embeddedFontCss = "",
  appendEndOfReport = false,
} = {}) => {
  const safeCustomCss = sanitizePdfCss(cssContent || "");
  let normalizedBody = normalizeFormat0BodyMarkup(htmlContent, {
    HighLow,
    HLinred,
    BoldRow,
  });
  const baseCss = buildFormat0BodyCss({
    selectedFontSize,
    selectedFontFamily,
    RowSpacing,
    hideCategories,
    hideTableHeadings,
    HLinred,
    BoldRow,
  });

  if (appendEndOfReport && normalizedBody.trim()) {
    const $final = cheerio.load(normalizedBody, null, false);
    const lastSec = $final(".rf0-section, .category-div").last();
    if (lastSec.length) {
      lastSec.addClass("rf0-last-section");
    }
    normalizedBody = $final.html() || normalizedBody;
  }

  // Hide Lab Name / Collected / Received in body too if present (1-layer)
  const layerCss = layerone ? `.forhide { display: none !important; }` : "";
  const rootClass = appendEndOfReport ? "rf0-print-root rf0-print-root-final" : "rf0-print-root";
  const endMarkerHtml = appendEndOfReport && normalizedBody.trim() ? FORMAT0_END_OF_REPORT_HTML : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <style>
    ${embeddedFontCss || ""}
    ${baseCss}
    ${layerCss}
    ${safeCustomCss ? `/* custom */\n${safeCustomCss}` : ""}
  </style>
</head>
<body>
  <div class="${rootClass}">
    ${normalizedBody}
    ${endMarkerHtml}
  </div>
</body>
</html>`;
};

/**
 * Stamps crisp right-aligned `Page X of Y` across all A4 pages using `pdf-lib`
 * so multi-specimen merged PDFs have uninterrupted page numbering matching the
 * single-specimen layout pixel-for-pixel.
 */
export const stampFormat0PageNumbers = async (
  pdfBuffer,
  {
    rightMarginPx = BASE_SIDE_MARGIN_PX,
    footermarginPx = 0,
    fontSizePt = 8.5,
  } = {}
) => {
  if (!pdfBuffer || pdfBuffer.length === 0) return pdfBuffer;
  const pdfDoc = await PDFDocument.load(pdfBuffer);
  const pages = pdfDoc.getPages();
  const totalPages = pages.length;
  if (totalPages === 0) return pdfBuffer;

  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const rightMarginPt = Math.max(16, rightMarginPx * 0.75);
  const bottomBaselinePt = Math.max(20, Math.round(footermarginPx * 0.75) + 21);

  for (let i = 0; i < totalPages; i++) {
    const page = pages[i];
    const { width } = page.getSize();
    const label = `Page ${i + 1} of ${totalPages}`;
    const textWidth = font.widthOfTextAtSize(label, fontSizePt);
    const x = Math.max(20, width - rightMarginPt - textWidth);
    page.drawText(label, {
      x,
      y: bottomBaselinePt,
      size: fontSizePt,
      font,
      color: rgb(0.12, 0.16, 0.23),
    });
  }

  return Buffer.from(await pdfDoc.save());
};

/**
 * End-to-end PDF generator for Format Default (`reportFormat`):
 *  1. Splits body sections by contiguous specimen barcode (`[data-specimen-barcode]`).
 *  2. Generates offline-safe Code-128 barcodes per group (preserving any pre-rendered PNG).
 *  3. Renders each specimen group with Puppeteer showing that group's test barcode in headerTemplate.
 *  4. Merges group PDFs via `pdf-lib`.
 *  5. Overlays optional PDF/image letterhead background beneath transparent pages.
 *  6. Stamps continuous `Page X of Y` cleanly on every page.
 */
export const generateFormat0PdfBuffer = async (
  params,
  {
    launchPdfBrowser,
    addBackgroundToPdf = null,
    backgroundImageUrl = "",
  } = {}
) => {
  const {
    htmlContent = "",
    cssContent = "",
    header = "",
    footer = "",
    selectedFontSize = 11.5,
    selectedFontFamily = DEFAULT_PDF_FONT_FAMILY,
    RowSpacing = 6,
    HighLow = true,
    HLinred = true,
    BoldRow = true,
    hideCategories = false,
    hideTableHeadings = false,
    headermargin = 2.8,
    footermarginPx = 0,
    marginLeftPx = 0,
    marginRightPx = 0,
    showInvest = true,
    layerone = false,
    signatureLayout = null,
    showlab = false,
    showdoctorfirst = true,
    showdoctorsecond = true,
  } = params || {};

  const leftPx = BASE_SIDE_MARGIN_PX + Math.max(0, parseNumericValue(marginLeftPx, 0));
  const rightPx = BASE_SIDE_MARGIN_PX + Math.max(0, parseNumericValue(marginRightPx, 0));
  const hasBg = Boolean(String(backgroundImageUrl || "").trim() && typeof addBackgroundToPdf === "function");

  const headerData = extractFormat0HeaderData(header);
  const normalizedBody = normalizeFormat0BodyMarkup(htmlContent, {
    HighLow: HighLow ?? true,
    HLinred: HLinred ?? true,
    BoldRow: BoldRow ?? true,
  });

  const specimenGroups = splitBodyBySpecimenGroups(normalizedBody, headerData.barcodeText || headerData.regNo);

  // Pre-generate/inline barcode PNGs once per unique specimen barcode
  const imgInlineCache = new Map();
  const barcodeCache = new Map();
  if (headerData.barcodeText && headerData.barcodeSrc) {
    barcodeCache.set(headerData.barcodeText.toUpperCase(), {
      src: await inlineSingleImgDataUri(headerData.barcodeSrc, imgInlineCache),
      hasEmbeddedText: headerData.barcodeHasEmbeddedText,
    });
  }
  for (const grp of specimenGroups) {
    const key = normalizeBarcodeKey(grp.barcode).toUpperCase();
    if (!key) continue;
    if (grp.barcodeSrc) {
      barcodeCache.set(key, {
        src: await inlineSingleImgDataUri(grp.barcodeSrc, imgInlineCache),
        hasEmbeddedText: false,
      });
    } else if (!barcodeCache.has(key)) {
      const generated = await generateBarcodeDataUri(grp.barcode, { includeText: false });
      if (generated) {
        barcodeCache.set(key, {
          src: generated,
          hasEmbeddedText: false,
        });
      }
    }
  }

  const qrSrc = extractFooterQrSrc(footer, header);
  const hasAnySig = Boolean(showlab || showdoctorfirst !== false || showdoctorsecond !== false);
  const embeddedFontCss = await getEmbeddedRobotoFontCss();

  const topMarginPx = computeFormat0HeaderHeightPx({
    headermargin,
    showInvest,
    investigationsText: headerData.investigations,
    layerone,
    headerData,
  });

  const bottomMarginPx = computeFormat0FooterHeightPx({
    footermarginPx,
    signatureLayout,
    showlab,
    showdoctorfirst,
    showdoctorsecond,
    hasQr: Boolean(qrSrc),
    hasSignatures: hasAnySig,
  });

  const footerTemplate = await buildFormat0FooterTemplate({
    footer,
    header,
    footermarginPx,
    leftMarginPx: leftPx,
    rightMarginPx: rightPx,
    selectedFontSize,
    selectedFontFamily,
    signatureLayout,
    showlab,
    showdoctorfirst,
    showdoctorsecond,
    renderNativePageNumber: false,
  });

  const browser = await launchPdfBrowser();
  const groupBuffers = [];

  try {
    const page = await browser.newPage();

    for (let grpIdx = 0; grpIdx < specimenGroups.length; grpIdx += 1) {
      const grp = specimenGroups[grpIdx];
      const isFinalGroup = grpIdx === specimenGroups.length - 1;
      const bodyDoc = buildFormat0PdfBodyDocument({
        htmlContent: grp.bodyHtml,
        cssContent,
        selectedFontSize,
        selectedFontFamily,
        RowSpacing,
        HighLow: HighLow ?? true,
        HLinred: HLinred ?? true,
        BoldRow: BoldRow ?? true,
        hideCategories,
        hideTableHeadings,
        layerone,
        embeddedFontCss,
        appendEndOfReport: isFinalGroup,
      });

      const key = normalizeBarcodeKey(grp.barcode).toUpperCase();
      const barcodeEntry = key ? barcodeCache.get(key) : null;
      const headerTemplate = await buildFormat0HeaderTemplate({
        headerData,
        headermargin,
        leftMarginPx: leftPx,
        rightMarginPx: rightPx,
        selectedFontSize,
        selectedFontFamily,
        showInvest,
        layerone,
        barcodeText: grp.barcode || headerData.barcodeText,
        barcodeSrc: barcodeEntry?.src || headerData.barcodeSrc,
        barcodeHasEmbeddedText: Boolean(barcodeEntry?.hasEmbeddedText),
      });

      const cleanupPage = await loadOfflineHtmlIntoPage(page, bodyDoc, {
        waitUntil: "networkidle0",
        logContext: "report-format0-pdf-render",
      });

      try {
        await page.evaluate(() => (document.fonts ? document.fonts.ready : Promise.resolve())).catch(() => {});
        const pdfBuf = await page.pdf({
          format: "A4",
          printBackground: true,
          omitBackground: hasBg,
          displayHeaderFooter: true,
          headerTemplate,
          footerTemplate,
          margin: {
            top: `${topMarginPx}px`,
            bottom: `${bottomMarginPx}px`,
            left: `${leftPx}px`,
            right: `${rightPx}px`,
          },
        });
        groupBuffers.push(Buffer.from(pdfBuf));
      } finally {
        await cleanupPage().catch(() => {});
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }

  let mergedBuffer;
  if (groupBuffers.length === 1) {
    mergedBuffer = groupBuffers[0];
  } else {
    const mergedDoc = await PDFDocument.create();
    for (const buf of groupBuffers) {
      const subDoc = await PDFDocument.load(buf);
      const copied = await mergedDoc.copyPages(subDoc, subDoc.getPageIndices());
      copied.forEach((p) => mergedDoc.addPage(p));
    }
    mergedBuffer = Buffer.from(await mergedDoc.save());
  }

  let finalBuffer = mergedBuffer;
  if (hasBg) {
    try {
      const withBg = await addBackgroundToPdf(mergedBuffer, backgroundImageUrl);
      if (withBg) {
        finalBuffer = Buffer.from(withBg);
      }
    } catch (bgErr) {
      console.warn("[reportFormat] Letterhead background application skipped:", bgErr?.message || bgErr);
    }
  }

  return stampFormat0PageNumbers(finalBuffer, {
    rightMarginPx: rightPx,
    footermarginPx,
    fontSizePt: 8.5,
  });
};

export { applySignOffToReportMarkup };

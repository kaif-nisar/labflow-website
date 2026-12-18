import puppeteer from 'puppeteer';
import { PDFDocument } from 'pdf-lib';
import { customization } from '../models/printsetting.model.js';
import { invoices } from '../models/invoicepdf.model.js';
import { certificates } from '../models/certificate.model.js';
import { defaultpdfsetting } from '../models/defaultpdfsettings.model.js';
import { doctorsign } from '../models/labinchargesign.model.js';
import { Template } from '../models/template.model.js';
import {
    loadOfflineHtmlIntoPage,
    readAssetAsBuffer,
    rewriteHtmlForOfflinePdf,
    sanitizePdfCss,
    sanitizePdfMarkup,
} from '../utils/pdfOfflineAssets.js';
import { addBackgroundToPdf } from '../utils/pdfBackground.js';
import { doesLocalFileExist, normalizeStoredUploadUrl } from '../utils/localStorage.js';
import { getPuppeteerLaunchOptions } from '../utils/puppeteerRuntime.js';
import { generateFormat5PdfBuffer } from './reportFormat5Pdf.controller.js';
import {
    buildLegacyAbnormalHighlightCss,
    normalizeLegacyPdfBodyHtml,
} from '../utils/pdfAbnormalHighlight.js';
import {
    generateFormat1PagePdf,
    isReportFormat1,
} from '../utils/pdfFormat1Helpers.js';
import {
    generateFormat0PdfBuffer,
    isReportFormat0,
} from '../utils/pdfReportFormatHelpers.js';
import {
    applySignatureLayoutToFooterHtml,
    resolveEffectiveSignatureLayout,
} from '../utils/pdfSignatureLayout.js';
import {
    computeSignatureStageHeightPx,
    normalizeSignatureLayout,
} from '../../public/js/signatureLayoutEngine.mjs';
import { computeMethodInstrumentFontSizePx } from '../../public/js/panelMethodInstrument.mjs';
import mongoose from 'mongoose';
import { reports } from '../models/reportData.model.js';
import { buildPaymentDuePayload, checkReportAccess } from '../utils/reportPaymentGate.js';
import { getReportAccessDenial } from '../utils/reportAccess.js';
import { resolvePrincipal } from '../utils/franchiseHierarchy.js';
import {
    buildWalletHoldPayload,
    findReportWalletHolds,
    getPublicWalletHoldPayload,
} from '../utils/reportWalletHold.js';
import {
    applySignOffToPdfValues,
    buildNotSignedOffPayload,
    isEffectivelySignedOff,
    loadReportForSignOff,
    requestOrigin,
    resolveTenantModelType,
} from '../utils/reportSignOff.js';
import {
    listActiveAttachmentsForBooking,
    renderExternalAttachmentPdf,
} from '../utils/externalReports/service.js';
import { mergePdfBuffers } from '../utils/externalReports/pdfComposer.js';
import { loadTenantSafeAreaMm } from '../utils/externalReports/safeArea.js';

/**
 * Payment gate for the public PDF route. The tenant and booking always come
 * from the stored report (or its saved print customization), never from the
 * request body, so a caller cannot point the check at another booking.
 */
const checkPublicReportAccess = async (reportKey, customizationDoc) => {
    const key = String(reportKey || '').trim();
    let reportDoc = null;
    if (mongoose.Types.ObjectId.isValid(key)) {
        reportDoc = await reports.findById(key).select('bookingId tenantId createdBy').lean();
    }
    if (!reportDoc && key) {
        reportDoc = await reports.findOne({ bookingId: key }).select('bookingId tenantId createdBy').lean();
    }

    const tenantId = reportDoc?.tenantId || customizationDoc?.tenantId;
    const bookingId = reportDoc?.bookingId || customizationDoc?.bookingId;
    if (!tenantId || !bookingId) return { locked: false, reason: 'no-booking' };
    return checkReportAccess({ tenantId, bookingId, report: reportDoc });
};

// second try=====================================================================

const launchPdfBrowser = async () => {
    const launchOptions = getPuppeteerLaunchOptions();

    if (!launchOptions.executablePath) {
        console.warn('Bundled Chromium executable was not found. Falling back to Puppeteer managed browser resolution.');
    }

    return puppeteer.launch(launchOptions);
};

const renderOfflineHtmlOnPage = async (page, htmlContent, waitUntil = 'networkidle0') => {
    return loadOfflineHtmlIntoPage(page, htmlContent, {
        waitUntil,
        logContext: 'final-pdf-render',
    });
};

const parseNumericValue = (value, fallback = 0) => {
    const parsedValue = Number.parseFloat(value);
    return Number.isFinite(parsedValue) ? parsedValue : fallback;
};

const DEFAULT_PDF_FONT_FAMILY = "Arial";
const PDF_FONT_STACKS = Object.freeze({
    "Arial": '"Arial", sans-serif',
    "Segoe UI": '"Segoe UI", Tahoma, Geneva, Verdana, sans-serif',
    "Calibri": 'Calibri, "Segoe UI", sans-serif',
    "Verdana": 'Verdana, Geneva, sans-serif',
    "Tahoma": 'Tahoma, Geneva, sans-serif',
    "Trebuchet MS": '"Trebuchet MS", Helvetica, sans-serif',
    "Georgia": 'Georgia, "Times New Roman", serif',
    "Times New Roman": '"Times New Roman", Times, serif',
    "Garamond": 'Garamond, Georgia, serif',
    "Courier New": '"Courier New", Courier, monospace',
});

const DEFAULT_PDF_PREFERENCES = Object.freeze({
    headermargin: "2.8",
    footermargin: "1",
    marginRight: "0",
    marginLeft: "0",
    LeftsignPd: "0",
    Rightsignpd: "0",
    investigationmargin: 40,
    showInvest: true,
    BoldRow: true,
    HLinred: true,
    HighLow: true,
    RowSpacing: 7,
    selectedFontSize: 12,
    selectedFontFamily: DEFAULT_PDF_FONT_FAMILY,
    hideCategories: false,
    hideTableHeadings: false,
});

const DEFAULT_FORMAT5_PREFERENCES = Object.freeze({
    BoldRow: true,
    HLinred: true,
    HighLow: true,
    RowSpacing: 1,
    selectedFontSize: 10.5,
    showInvest: true,
});

const resolveNumericPref = (...vals) => {
    for (const v of vals) {
        if (v !== undefined && v !== null && v !== "") {
            const parsed = Number(v);
            if (Number.isFinite(parsed)) return parsed;
        }
    }
    return undefined;
};

const isPresentPref = (v) => v !== undefined && v !== null && v !== "";
const firstPresentPref = (...vals) => vals.find(isPresentPref);

/**
 * Print preferences the lab sets once in Print Settings and that apply to every
 * report: investigations row, abnormal flags, fonts, spacing, margins, hidden
 * headings. Order: request → lab's saved settings (defaultpdfsetting) → the
 * report's own customization row → built-in default.
 *
 * The lab's saved settings must win over the report's own row. That row is
 * created by /adding-pdf-data with schema defaults (showInvest: true, font 12,
 * spacing 7...) and goes stale when the lab changes a setting, so letting it
 * win made Print Settings "reset" by itself.
 */
const resolveLabWidePrintPreferences = ({
    reqBody = {},
    tenantDefaults = null,
    reportCustomization = null,
} = {}) => {
    const body = reqBody || {};
    const savingNow = Boolean(body.explicitPrintSettingsSave || body.persistCustomization);
    const hasUserSavedPrintSettings = Boolean(
        savingNow || tenantDefaults?.hasUserSavedPrintSettings || reportCustomization?.hasUserSavedPrintSettings
    );
    const showInvestExplicit = Boolean(
        body.showInvestExplicit
        || savingNow
        || tenantDefaults?.showInvestExplicit
        || reportCustomization?.showInvestExplicit
    );
    // A stored investigations choice counts only once someone made it on purpose.
    const storedShowInvest = tenantDefaults?.showInvestExplicit
        ? tenantDefaults.showInvest
        : (reportCustomization?.showInvestExplicit ? reportCustomization.showInvest : undefined);
    const savedFlag = (key) => (hasUserSavedPrintSettings
        ? firstPresentPref(body[key], tenantDefaults?.[key], reportCustomization?.[key], DEFAULT_PDF_PREFERENCES[key])
        : firstPresentPref(body[key], DEFAULT_PDF_PREFERENCES[key]));
    const stored = (key) => firstPresentPref(body[key], tenantDefaults?.[key], reportCustomization?.[key], DEFAULT_PDF_PREFERENCES[key]);

    return {
        showInvest: isPresentPref(body.showInvest)
            ? body.showInvest
            : (showInvestExplicit
                ? firstPresentPref(storedShowInvest, DEFAULT_PDF_PREFERENCES.showInvest)
                : DEFAULT_PDF_PREFERENCES.showInvest),
        showInvestExplicit,
        hasUserSavedPrintSettings,
        BoldRow: savedFlag("BoldRow"),
        HLinred: savedFlag("HLinred"),
        HighLow: savedFlag("HighLow"),
        RowSpacing: resolveNumericPref(body.RowSpacing, tenantDefaults?.RowSpacing, reportCustomization?.RowSpacing, DEFAULT_PDF_PREFERENCES.RowSpacing),
        selectedFontSize: resolveNumericPref(body.selectedFontSize, tenantDefaults?.selectedFontSize, reportCustomization?.selectedFontSize, DEFAULT_PDF_PREFERENCES.selectedFontSize),
        selectedFontFamily: stored("selectedFontFamily"),
        hideCategories: stored("hideCategories"),
        hideTableHeadings: stored("hideTableHeadings"),
        headermargin: stored("headermargin"),
        footermargin: stored("footermargin"),
        marginRight: stored("marginRight"),
        marginLeft: stored("marginLeft"),
        LeftsignPd: stored("LeftsignPd"),
        Rightsignpd: stored("Rightsignpd"),
    };
};

const resolveFormatAwarePreferences = ({
    pdfformat,
    reqBody = {},
    gettingcustomization = null,
    defaultpdfsetting = null,
    doctorsignDoc = null,
}) => {
    const resolvedSignatureLayout = resolveEffectiveSignatureLayout({
        reqBody,
        doctorsignDoc,
        defaultpdfsetting,
        customizationDoc: gettingcustomization,
    });
    const isFormat5 = pdfformat === "reportFormat5";
    const explicitUserSaved = Boolean(
        reqBody.explicitPrintSettingsSave ||
        reqBody.persistCustomization ||
        gettingcustomization?.hasUserSavedPrintSettings ||
        defaultpdfsetting?.hasUserSavedPrintSettings
    );

    if (isFormat5) {
        return {
            showInvest: true,
            BoldRow: explicitUserSaved
                ? (reqBody.BoldRow ?? gettingcustomization?.BoldRow ?? defaultpdfsetting?.BoldRow ?? DEFAULT_FORMAT5_PREFERENCES.BoldRow)
                : (reqBody.BoldRow ?? DEFAULT_FORMAT5_PREFERENCES.BoldRow),
            HLinred: explicitUserSaved
                ? (reqBody.HLinred ?? gettingcustomization?.HLinred ?? defaultpdfsetting?.HLinred ?? DEFAULT_FORMAT5_PREFERENCES.HLinred)
                : (reqBody.HLinred ?? DEFAULT_FORMAT5_PREFERENCES.HLinred),
            HighLow: explicitUserSaved
                ? (reqBody.HighLow ?? gettingcustomization?.HighLow ?? defaultpdfsetting?.HighLow ?? DEFAULT_FORMAT5_PREFERENCES.HighLow)
                : (reqBody.HighLow ?? DEFAULT_FORMAT5_PREFERENCES.HighLow),
            RowSpacing: resolveNumericPref(
                reqBody.RowSpacing,
                explicitUserSaved ? gettingcustomization?.RowSpacing : undefined,
                explicitUserSaved ? defaultpdfsetting?.RowSpacing : undefined,
                DEFAULT_FORMAT5_PREFERENCES.RowSpacing
            ),
            selectedFontSize: resolveNumericPref(
                reqBody.selectedFontSize,
                explicitUserSaved ? gettingcustomization?.selectedFontSize : undefined,
                explicitUserSaved ? defaultpdfsetting?.selectedFontSize : undefined,
                DEFAULT_FORMAT5_PREFERENCES.selectedFontSize
            ),
            selectedFontFamily:
                reqBody.selectedFontFamily ||
                gettingcustomization?.selectedFontFamily ||
                defaultpdfsetting?.selectedFontFamily ||
                DEFAULT_PDF_FONT_FAMILY,
            hideCategories:
                reqBody.hideCategories ??
                gettingcustomization?.hideCategories ??
                defaultpdfsetting?.hideCategories ??
                DEFAULT_PDF_PREFERENCES.hideCategories,
            hideTableHeadings:
                reqBody.hideTableHeadings ??
                gettingcustomization?.hideTableHeadings ??
                defaultpdfsetting?.hideTableHeadings ??
                DEFAULT_PDF_PREFERENCES.hideTableHeadings,
            headermargin:
                reqBody.headermargin ??
                gettingcustomization?.headermargin ??
                defaultpdfsetting?.headermargin ??
                DEFAULT_PDF_PREFERENCES.headermargin,
            footermargin:
                reqBody.footermargin ??
                gettingcustomization?.footermargin ??
                defaultpdfsetting?.footermargin ??
                DEFAULT_PDF_PREFERENCES.footermargin,
            marginRight:
                reqBody.marginRight ??
                gettingcustomization?.marginRight ??
                defaultpdfsetting?.marginRight ??
                DEFAULT_PDF_PREFERENCES.marginRight,
            marginLeft:
                reqBody.marginLeft ??
                gettingcustomization?.marginLeft ??
                defaultpdfsetting?.marginLeft ??
                DEFAULT_PDF_PREFERENCES.marginLeft,
            LeftsignPd:
                reqBody.LeftsignPd ??
                gettingcustomization?.LeftsignPd ??
                defaultpdfsetting?.LeftsignPd ??
                DEFAULT_PDF_PREFERENCES.LeftsignPd,
            Rightsignpd:
                reqBody.Rightsignpd ??
                gettingcustomization?.Rightsignpd ??
                defaultpdfsetting?.Rightsignpd ??
                DEFAULT_PDF_PREFERENCES.Rightsignpd,
            investigationmargin: resolveNumericPref(
                reqBody.investigationmargin,
                gettingcustomization?.investigationmargin,
                defaultpdfsetting?.investigationmargin,
                DEFAULT_PDF_PREFERENCES.investigationmargin
            ),
            signatureLayout: resolvedSignatureLayout,
        };
    }

    const { hasUserSavedPrintSettings: _savedFlag, ...labWide } = resolveLabWidePrintPreferences({
        reqBody,
        tenantDefaults: defaultpdfsetting,
        reportCustomization: gettingcustomization,
    });

    return {
        ...labWide,
        // The header height hint is worked out per report from its line count.
        investigationmargin: resolveNumericPref(reqBody.investigationmargin, defaultpdfsetting?.investigationmargin, gettingcustomization?.investigationmargin, DEFAULT_PDF_PREFERENCES.investigationmargin),
        signatureLayout: resolvedSignatureLayout,
    };
};

const resolvePdfFontStack = (selectedFontFamily) => {
    const normalizedFontFamily = String(selectedFontFamily || "").trim();
    return PDF_FONT_STACKS[normalizedFontFamily] || PDF_FONT_STACKS[DEFAULT_PDF_FONT_FAMILY];
};

const buildPdfBodyDocument = ({
    cssContent,
    htmlContent,
    header = "",
    selectedFontSize,
    selectedFontFamily,
    RowSpacing,
    HighLow = true,
    HLinred = true,
    BoldRow = true,
    hideCategories,
    hideTableHeadings,
    hasBackground = false,
}) => {
    const safeCss = sanitizePdfCss(cssContent);
    const highLowResolved = HighLow !== undefined ? Boolean(HighLow) : true;
    const hlInRedResolved = HLinred !== undefined ? Boolean(HLinred) : true;
    const boldRowResolved = BoldRow !== undefined ? Boolean(BoldRow) : true;
    const safeMarkup = normalizeLegacyPdfBodyHtml({
        htmlContent: sanitizePdfMarkup(htmlContent),
        header,
        HighLow: highLowResolved,
        HLinred: hlInRedResolved,
        BoldRow: boldRowResolved,
    });
    const fontSize = parseNumericValue(selectedFontSize, 12);
    const methodFontPx = computeMethodInstrumentFontSizePx(fontSize, 6);
    const rowSpacing = parseNumericValue(RowSpacing, 7) / 2;
    const fontStack = resolvePdfFontStack(selectedFontFamily);
    const categoryDisplay = hideCategories ? 'none' : 'block';
    const abnormalHighlightCss = buildLegacyAbnormalHighlightCss({
        HighLow: highLowResolved,
        HLinred: hlInRedResolved,
        BoldRow: boldRowResolved,
    });
    const transparentOuterCss = hasBackground
        ? `html, body, .middle, .container, .container2, .container-format1, .container22, .report-page, .report-container { background-color: transparent !important; background-image: none !important; }`
        : '';

    return [
        '<!DOCTYPE html>',
        '<html>',
        '<head>',
        '<meta charset="utf-8" />',
        '<style>',
        '*{margin:0;padding:0;box-sizing:border-box;}',
        safeCss,
        '.page-break { break-before: page !important; page-break-before: always !important; }',
        transparentOuterCss,
        '.wrong i, .delete-btn i { display: none; }',
        'h2 { margin: 0 !important; padding: 0 !important; }',
        '.headings { margin-top: 0 !important; margin-bottom: 0 !important; text-align: center !important; width: 100% !important; }',
        `html, body, body * { font-family: ${fontStack} !important; }`,
        `.middle { font-size: ${fontSize}px !important; }`,
        `.middle td, .middle th, .middle p, .middle span, .middle div, .middle li, .middle label, .middle small, .middle strong, .middle b, .middle em, .middle a { font-size: ${fontSize}px !important; }`,
        `td { padding-top: ${rowSpacing}px !important; padding-bottom: ${rowSpacing}px !important; }`,
        `.headings > h3, .headings > .category-heading, .headings h3, .category-heading { display: ${categoryDisplay} !important; text-align: center !important; width: 100% !important; margin: 0 auto !important; }`,
        `.headings > h4, .headings > .table-heading, .headings h4, .table-heading { display: ${hideTableHeadings ? 'none' : 'block'} !important; text-align: center !important; width: 100% !important; margin: 0 auto !important; }`,
        abnormalHighlightCss,
        '.deletion { display: none !important; }',
        'td.wrong { display: none !important; }',
        '.details-row, .details-row * { font-size: 10px !important; }',
        `.middle .methods, .middle .methods *, .middle .details-row .methods, .middle .details-row .methods *, .methods, .methods * { font-size: ${methodFontPx}px !important; color: #565656 !important; margin-top: 2px !important; line-height: 1.2 !important; }`,
        '</style>',
        '</head>',
        '<body>',
        '<div class="middle">',
        safeMarkup,
        '</div>',
        '</body>',
        '</html>',
    ].join('\n');
};

const buildPdfHeaderTemplate = async ({
    format3,
    headermargin,
    showInvest,
    header,
    selectedFontSize,
    selectedFontFamily,
}) => {
    const safeHeader = sanitizePdfMarkup(header);
    const headerMarginValue = parseNumericValue(headermargin, 2.8);
    const fontSize = parseNumericValue(selectedFontSize, 12);
    const fontStack = resolvePdfFontStack(selectedFontFamily);

    return rewriteHtmlForOfflinePdf([
        '<!DOCTYPE html>',
        '<html>',
        '<head>',
        '<meta charset="utf-8" />',
        '<style>',
        '*{margin:0;padding:0;box-sizing:border-box;}',
        `.pdf-header-div { width: ${format3 ? '100%' : '95%'}; margin: 0 auto; border: ${format3 ? 'none' : '1px solid black'}; margin-top: ${format3 ? '0' : headerMarginValue}cm !important; }`,
        `.report-details-innerDiv2 { width: ${format3 ? '95%' : '100%'} !important; font-size: ${fontSize}px !important; margin-top: ${format3 ? headerMarginValue : '0'}cm !important; border: none !important; }`,
        `.pdf-header-div, .pdf-header-div td, .pdf-header-div th, .pdf-header-div p, .pdf-header-div span, .pdf-header-div div, .pdf-header-div label, .pdf-header-div small, .pdf-header-div strong { font-family: ${fontStack} !important; font-size: ${fontSize}px !important; }`,
        '.pdf-header-div .branding strong, .pdf-header-div .branding span, .pdf-header-div .branding .poweredby, .pdf-header-div .branding .occusoft { font-size: 6px !important; line-height: 1.1 !important; }',
        '.pdf-header-div .hdr-powered { font-size: 10px !important; line-height: 1.1 !important; }',
        `#investDiv { display: ${showInvest ? 'flex' : 'none'} !important; }`,
        '.time-div { width: 40% !important; }',
        '</style>',
        '</head>',
        '<body>',
        '<div class="pdf-header-div">',
        safeHeader,
        '</div>',
        '</body>',
        '</html>',
    ].join('\n'));
};

const buildPdfFooterTemplate = async ({
    cssContent,
    footer,
    footermarginPx,
    LeftsignPd = 0,
    Rightsignpd = 0,
    selectedFontSize,
    selectedFontFamily,
    signatureLayout = null,
    showlab,
    showdoctorfirst,
    showdoctorsecond,
}) => {
    const safeCss = sanitizePdfCss(cssContent);
    const safeFooter = sanitizePdfMarkup(footer);
    const leftPadding = parseNumericValue(LeftsignPd, 0);
    const rightPadding = parseNumericValue(Rightsignpd, 0);
    const fontSize = parseNumericValue(selectedFontSize, 12);
    const fontStack = resolvePdfFontStack(selectedFontFamily);
    const sigResult = applySignatureLayoutToFooterHtml({
        rawFooterHtml: safeFooter,
        signatureLayout,
        baseFontSizePx: fontSize,
        isFormat5: false,
        showLab: showlab,
        showDoc1: showdoctorfirst,
        showDoc2: showdoctorsecond,
    });
    const resolvedFooter = sigResult.footerHtml || safeFooter;

    return rewriteHtmlForOfflinePdf([
        '<!DOCTYPE html>',
        '<html>',
        '<head>',
        '<meta charset="utf-8" />',
        '<style>',
        '*{margin:0;padding:0;box-sizing:border-box;}',
        safeCss,
        `.pdf-footer-div { width: 92%; display: ${sigResult.isCustom ? 'block' : 'flex'}; justify-content: center; font-size: ${fontSize}px !important; font-weight: 450; text-align: center; margin: 0 auto; padding-left: ${leftPadding}cm; padding-right: ${rightPadding}cm; margin-bottom: ${footermarginPx}px; }`,
        `.pdf-footer-div .signed-off-div { width: 100% !important; max-width: 100% !important; margin: 0 !important; padding: 0 !important; border: none !important; box-shadow: none !important; overflow: visible !important; }`,
        `.pdf-footer-div .signed-off-div2 { width: 100%; }`,
        `.pdf-footer-div, .pdf-footer-div td, .pdf-footer-div th, .pdf-footer-div p, .pdf-footer-div span, .pdf-footer-div div, .pdf-footer-div label, .pdf-footer-div small, .pdf-footer-div strong { font-family: ${fontStack} !important; font-size: ${fontSize}px !important; }`,
        sigResult.layoutCss || '',
        '</style>',
        '</head>',
        '<body>',
        '<div class="pdf-footer-div">',
        resolvedFooter,
        '</div>',
        '</body>',
        '</html>',
    ].join('\n'));
};

const hasReadableBackgroundAsset = async (assetReference) => {
    const normalizedAssetReference = normalizeStoredUploadUrl(assetReference) || assetReference;
    if (!normalizedAssetReference) {
        return false;
    }

    if (!/^https?:\/\//i.test(String(normalizedAssetReference).trim())) {
        return doesLocalFileExist(normalizedAssetReference);
    }

    try {
        const backgroundAsset = await readAssetAsBuffer(normalizedAssetReference);
        return Boolean(backgroundAsset?.buffer);
    } catch {
        return false;
    }
};

const resolveUsableBackgroundImageUrl = async (tenantId, preferredUrl) => {
    const normalizedPreferredUrl = normalizeStoredUploadUrl(preferredUrl);
    if (normalizedPreferredUrl && await hasReadableBackgroundAsset(normalizedPreferredUrl)) {
        return normalizedPreferredUrl;
    }

    if (!tenantId) {
        return "";
    }

    const templateDocs = await Template.find({ tenantId }).sort({ _id: -1 }).lean();
    for (const templateDoc of templateDocs) {
        const normalizedTemplateUrl = normalizeStoredUploadUrl(templateDoc.template);
        const normalizedPublicId = normalizedTemplateUrl
            ? normalizedTemplateUrl.replace(/^\/uploads\//, "")
            : String(templateDoc.public_id || "").trim().replace(/^\/?uploads\//, "");

        if (normalizedTemplateUrl && await hasReadableBackgroundAsset(normalizedPublicId || normalizedTemplateUrl)) {
            return normalizedTemplateUrl;
        }
    }

    return "";
};

const adjustPdfMargins = async (pdfBuffer, marginRight, marginLeft) => {
    // Parse margins with default value
    marginRight = marginRight || 0;
    marginLeft = marginLeft || 0;


    const pdfDoc = await PDFDocument.load(pdfBuffer);
    const pages = pdfDoc.getPages();

    for (const page of pages) {
        const { width, height } = page.getSize();

        // Calculate the new dimensions
        const newWidth = width - marginLeft - marginRight;
        const scaleFactor = newWidth / width;

        if (newWidth <= 0) {
            throw new Error("Margins are too large for the page width!");
        }

        // Scale content proportionally
        page.scaleContent(scaleFactor, scaleFactor);

        // Translate content to respect margins
        const translateX = marginLeft;
        const translateY = (height - height * scaleFactor) / 2; // Center vertically
        page.translateContent(translateX, translateY);

    }

    // Save the adjusted PDF
    const modifiedPdfBuffer = await pdfDoc.save();
    return modifiedPdfBuffer;
};


const pdfgeneratorcontroller2 = async ({ pdfformat, layerone, showInvest, showInvestExplicit = false, BoldRow, HLinred, HighLow, RowSpacing,
    selectedFontSize, selectedFontFamily, hideCategories, hideTableHeadings, reportId, htmlContent,
    cssContent, header, footer, backgroundImageUrl, headermargin, footermargin, marginRight,
    marginLeft, investigationmargin, showlab, showdoctorfirst,
    showdoctorsecond, fileInputLab, fileInputDoctorleft, fileInputDoctorright, fileInputLabtext,
    fileInputDoctorlefttext, fileInputDoctorrighttext, LeftsignPd, Rightsignpd, signatureLayout = null, explicitPrintSettingsSave = false, skipCustomizationSave = false, isSelectivePrint = false, tenantId = null, createdBy = null, res }) => {

    const rawInvestigationMargin = investigationmargin;
    investigationmargin = parseNumericValue(investigationmargin, 40) + 20;

    const format3 = pdfformat === "reportFormat3" ? true : false;

    const cmToPx = (cm) => cm * 37.795;

    let headermarginPx = 0;
    let footermarginPx = 0;
    let marginRightPx = 0;
    let marginLeftPx = 0;

    // Conversion from cm to px
    if (marginRight || marginLeft) {
        marginRightPx = cmToPx(parseNumericValue(marginRight, 0));
        marginLeftPx = cmToPx(parseNumericValue(marginLeft, 0));
    }

    headermarginPx = cmToPx(parseNumericValue(headermargin, 2.8));
    footermarginPx = cmToPx(parseNumericValue(footermargin, 1));

    try {
        let browser = null;
        let cleanupPageContent = async () => { };

        try {
            let finalpdfbufferwithmargin;

            if (pdfformat === "reportFormat5") {
                finalpdfbufferwithmargin = await generateFormat5PdfBuffer({
                    htmlContent,
                    cssContent,
                    header,
                    footer,
                    backgroundImageUrl,
                    headermargin,
                    footermargin,
                    marginRight,
                    marginLeft,
                    investigationmargin: rawInvestigationMargin,
                    LeftsignPd,
                    Rightsignpd,
                    selectedFontSize,
                    selectedFontFamily,
                    RowSpacing,
                    HighLow,
                    HLinred,
                    BoldRow,
                    showInvest,
                    hideCategories,
                    hideTableHeadings,
                    showlab,
                    showdoctorfirst,
                    showdoctorsecond,
                    fileInputLab,
                    fileInputDoctorleft,
                    fileInputDoctorright,
                    fileInputLabtext,
                    fileInputDoctorlefttext,
                    fileInputDoctorrighttext,
                    layerone,
                    signatureLayout,
                }, {
                    launchPdfBrowser,
                    addBackgroundToPdf,
                });
            } else if (isReportFormat0({
                pdfformat,
                format3,
                header,
                htmlContent,
                cssContent,
            })) {
                finalpdfbufferwithmargin = await generateFormat0PdfBuffer({
                    htmlContent,
                    cssContent,
                    header,
                    footer,
                    selectedFontSize,
                    selectedFontFamily,
                    RowSpacing,
                    HighLow,
                    HLinred,
                    BoldRow,
                    hideCategories,
                    hideTableHeadings,
                    headermargin,
                    footermarginPx,
                    marginLeftPx,
                    marginRightPx,
                    showInvest,
                    layerone,
                    signatureLayout,
                    showlab,
                    showdoctorfirst,
                    showdoctorsecond,
                }, {
                    launchPdfBrowser,
                    addBackgroundToPdf,
                    backgroundImageUrl,
                });
            } else {
                browser = await launchPdfBrowser();
                const page = await browser.newPage();

                const useFormat1Engine = isReportFormat1({
                    pdfformat,
                    format3,
                    header,
                    htmlContent,
                    cssContent,
                });

                let pdfBuffer;
                const hasBgTemplate = Boolean(String(backgroundImageUrl || "").trim());
                if (useFormat1Engine) {
                    pdfBuffer = await generateFormat1PagePdf({
                        page,
                        htmlContent,
                        cssContent,
                        header,
                        footer,
                        selectedFontSize,
                        selectedFontFamily,
                        RowSpacing,
                        HighLow,
                        HLinred,
                        BoldRow,
                        hideCategories,
                        hideTableHeadings,
                        headermargin,
                        footermarginPx,
                        LeftsignPd,
                        Rightsignpd,
                        showInvest,
                        layerone,
                        omitBackground: hasBgTemplate,
                        signatureLayout,
                        showlab,
                        showdoctorfirst,
                        showdoctorsecond,
                    });
                } else {
                    const contentWithCssAndImage = buildPdfBodyDocument({
                        cssContent,
                        htmlContent,
                        header,
                        selectedFontSize,
                        selectedFontFamily,
                        RowSpacing,
                        HighLow,
                        HLinred,
                        BoldRow,
                        hideCategories,
                        hideTableHeadings,
                        hasBackground: hasBgTemplate,
                    });

                    cleanupPageContent = await renderOfflineHtmlOnPage(page, contentWithCssAndImage);

                    const offlineHeaderTemplate = await buildPdfHeaderTemplate({
                        format3,
                        headermargin,
                        showInvest,
                        header,
                        selectedFontSize,
                        selectedFontFamily,
                    });

                    const offlineFooterTemplate = await buildPdfFooterTemplate({
                        cssContent,
                        footer,
                        footermarginPx,
                        LeftsignPd,
                        Rightsignpd,
                        selectedFontSize,
                        selectedFontFamily,
                        signatureLayout,
                        showlab,
                        showdoctorfirst,
                        showdoctorsecond,
                    });

                    const normalizedSig = normalizeSignatureLayout(signatureLayout);
                    const hasCustomSigOrFooter = Boolean(normalizedSig.isCustom || normalizedSig.footer?.isCustom);
                    const dynamicBottomPx = hasCustomSigOrFooter
                        ? Math.max(80, computeSignatureStageHeightPx(normalizedSig, {
                            lab: showlab !== false,
                            doc1: showdoctorfirst !== false,
                            doc2: showdoctorsecond !== false,
                        }) + footermarginPx + 24)
                        : Math.max(130, 88 + footermarginPx);

                    pdfBuffer = await page.pdf({
                        format: 'A4',
                        printBackground: true,
                        omitBackground: hasBgTemplate,
                        displayHeaderFooter: true,
                        headerTemplate: offlineHeaderTemplate,
                        footerTemplate: offlineFooterTemplate,
                        margin: {
                            top: `${headermarginPx + (format3 ? ((investigationmargin * 1.10) + (layerone ? (investigationmargin < 110 ? 75 : 15) : (investigationmargin < 160 ? 55 : 0))) : ((investigationmargin * 0.90) + (layerone ? 10 : 0)))}px`,
                            bottom: `${dynamicBottomPx}px`,
                            left: '10px',
                            right: '10px',
                        },
                    });
                }

                const finalPdfBuffer = await addBackgroundToPdf(pdfBuffer, backgroundImageUrl);

                if (!finalPdfBuffer) {
                    console.error('Final PDF buffer is null');
                    res.status(500).send('Failed to generate final PDF');
                    return;
                }

                finalpdfbufferwithmargin = await adjustPdfMargins(finalPdfBuffer, marginRightPx, marginLeftPx);
            }

            const shouldSkipCustomizationSave = Boolean(skipCustomizationSave || isSelectivePrint);

            if (!shouldSkipCustomizationSave) {
                // Dynamically build the update object
                const updateData = {
                    pdfformat: pdfformat || "",
                    showInvest: showInvest,
                    showInvestExplicit: Boolean(explicitPrintSettingsSave || showInvestExplicit),
                    BoldRow: BoldRow,
                    HLinred: HLinred,
                    HighLow: HighLow,
                    RowSpacing: parseNumericValue(RowSpacing, pdfformat === "reportFormat5" ? 1 : 7),
                    selectedFontSize: parseNumericValue(selectedFontSize, pdfformat === "reportFormat5" ? 10.5 : 12),
                    selectedFontFamily: selectedFontFamily || DEFAULT_PDF_FONT_FAMILY,
                    hideCategories: Boolean(hideCategories),
                    hideTableHeadings: Boolean(hideTableHeadings),
                    reportId: reportId,
                    htmlContent: htmlContent,
                    cssContent: cssContent,
                    header: header,
                    footer: footer,
                    headermargin: headermargin,
                    footermargin: footermargin,
                    marginRight: marginRight,
                    marginLeft: marginLeft,
                    LeftsignPd: LeftsignPd,
                    Rightsignpd: Rightsignpd,
                    investigationmargin: investigationmargin,
                    showlab: showlab,
                    showdoctorfirst: showdoctorfirst,
                    showdoctorsecond: showdoctorsecond,
                    fileInputLab: fileInputLab,
                    fileInputDoctorleft: fileInputDoctorleft,
                    fileInputDoctorright: fileInputDoctorright,
                    fileInputLabtext: fileInputLabtext,
                    fileInputDoctorlefttext: fileInputDoctorlefttext,
                    fileInputDoctorrighttext: fileInputDoctorrighttext,
                    ...(signatureLayout !== undefined && signatureLayout !== null
                        ? { signatureLayout: normalizeSignatureLayout(signatureLayout) }
                        : {}),
                    updatedAt: new Date()
                };

                if (explicitPrintSettingsSave) {
                    updateData.hasUserSavedPrintSettings = true;
                    updateData.showInvestExplicit = true;
                }

                // A new row gets its lab, so /adding-pdf-data later updates this
                // row instead of creating a second, default-filled one.
                if (tenantId && createdBy) {
                    updateData.$setOnInsert = { tenantId, createdBy };
                }

                // Add backgroundImageUrl to the update object only if it is not empty
                if (backgroundImageUrl) {
                    updateData.backgroundImageUrl = normalizeStoredUploadUrl(backgroundImageUrl) || backgroundImageUrl;
                }

                // Save the path to the database
                await customization.findOneAndUpdate(
                    { reportId: reportId },
                    updateData,
                    {
                        new: true,
                        upsert: true,
                    }
                );
            }

            if (typeof mergedValues.postProcessPdfBuffer === "function") {
                finalpdfbufferwithmargin = await mergedValues.postProcessPdfBuffer(finalpdfbufferwithmargin);
            }

            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', 'attachment; filename="final_report.pdf"');
            res.setHeader('Content-Length', finalpdfbufferwithmargin.length);
            res.end(finalpdfbufferwithmargin);
        } finally {
            await cleanupPageContent().catch(() => { });
            if (browser) {
                await browser.close().catch(() => { });
            }
        }

    } catch (error) {
        console.error('Error generating final PDF:', {
            message: error?.message || String(error),
            stack: error?.stack || '',
            reportId,
        });
        res.status(500).send('Error generating final PDF');
    }
}

const getpdfcontroller = async (req, res) => {

    const { value1, reportId, checkBox, disableBackgroundImage, htmlContent, cssContent, header, footer, backgroundImageUrl,
        headermargin, footermargin, marginRight, marginLeft, selectedFontSize, RowSpacing, HighLow,
        selectedFontFamily, hideCategories, hideTableHeadings, HLinred, BoldRow, showInvest, DownloadPdf, investigationmargin, showlab, showdoctorfirst,
        showdoctorsecond, fileInputLab, fileInputDoctorleft, fileInputDoctorright, fileInputLabtext,
        fileInputDoctorlefttext, fileInputDoctorrighttext, bookingId, LeftsignPd, Rightsignpd } = req.body;

    const effectiveReportId = String(value1 || reportId || "").trim();
    if (!effectiveReportId) {
        return res.status(400).json({ message: 'Report ID (value1/reportId) is required to generate PDF' });
    }

    // A franchise prints only its own and its network's reports.
    const reportDenial = await getReportAccessDenial(req.user, bookingId || effectiveReportId);
    if (reportDenial) {
        return res.status(403).json({ message: reportDenial });
    }

    const requestedFormat = String(req.body.pdfformat || req.body.pdfFormat || "").trim();
    const tid = req.user.tenantId._id;
    const tenantModelType = String(req.user.tenantId?.modelType || "");
    // The lab prints any report. A franchise only downloads: it never changes
    // the lab's print settings, and it gets a report only once it is signed off.
    const isLabSide = resolvePrincipal(req.user).isLabSide;
    let signOffReport = null;
    try {
        signOffReport = await loadReportForSignOff(effectiveReportId, tid)
            || (bookingId ? await loadReportForSignOff(bookingId, tid) : null);
    } catch (error) {
        console.error('Report sign-off lookup failed:', error?.message || error);
        return res.status(500).json({ message: 'Could not check the report. Please try again.' });
    }
    // Report pages opened from All Cases pass the booking ID as value1: print
    // settings are stored per report _id, so use the report it resolves to
    // (a booking ID used to fail the ObjectId cast with a 500).
    const customizationKey = mongoose.Types.ObjectId.isValid(effectiveReportId)
        ? effectiveReportId
        : (signOffReport?._id ? String(signOffReport._id) : effectiveReportId);
    if (!isLabSide) {
        if (!signOffReport) {
            return res.status(404).json({ message: 'Report not found.' });
        }
        if (!isEffectivelySignedOff(signOffReport, tenantModelType)) {
            return res.status(403).json(buildNotSignedOffPayload([signOffReport]));
        }
    }
    // No PDF of a booking whose booking wallet is below zero, for anyone (lab,
    // lab staff, franchise). Fails closed: no check, no PDF.
    let walletHolds;
    try {
        walletHolds = await findReportWalletHolds(
            [effectiveReportId, bookingId, signOffReport?._id, signOffReport?.bookingId],
            { tenantId: tid }
        );
    } catch (error) {
        console.error('Report wallet check failed:', error?.message || error);
        return res.status(500).json({ message: 'Could not check the wallet balance for this report. Please try again.' });
    }
    // A held report is never rendered. Only an explicit Save in Print Settings
    // goes on (below) to store the lab's settings - they are lab-wide, not this
    // report's - and is then refused the preview PDF the same way.
    const explicitSaveRequested = isLabSide
        && !(req.body.skipCustomizationSave || req.body.isSelectivePrint)
        && Boolean(req.body.persistCustomization || req.body.explicitPrintSettingsSave);
    if (walletHolds.length && !explicitSaveRequested) {
        res.set('Cache-Control', 'private, no-store');
        return res.status(402).json(buildWalletHoldPayload(walletHolds));
    }
    let userId;
    if (req.user.role === 'staff') {
        userId = req.user.parentUser
    } else {
        userId = req.user._id
    }

    const assignedFormat = req.user.role === "admin"
        ? req.user.pdfFormat
        : (req.user.createdBy?.pdfFormat || req.user.tenantId?.adminDetails?.userId?.pdfFormat || req.user.pdfFormat);
    const pdfformat = (requestedFormat === "reportFormat5" || requestedFormat === "reportFormat")
        ? requestedFormat
        : (assignedFormat || requestedFormat || "reportFormat1");

    try {
        // Attempt to fetch data from the database
        const [gettingcustomization, doctorsignDoc] = await Promise.all([
            customization.findOne({ reportId: customizationKey }),
            doctorsign.findOne({ tenantId: tid }).select('signatureLayout').lean(),
        ]);
        const explicitPrintSettingsSave = Boolean(
            req.body.persistCustomization || req.body.explicitPrintSettingsSave
        );
        const isSelectivePrintRequest = Boolean(
            req.body.skipCustomizationSave || req.body.isSelectivePrint
        );
        // Only Save in Print Settings may change the lab's print settings. Plain
        // prints, background pre-renders and unsaved previews used to write
        // whatever the page sent into them (e.g. showInvest: true before the
        // saved settings had loaded), so the settings "reset" for every report.
        const shouldSaveLabSettings = isLabSide && !isSelectivePrintRequest && explicitPrintSettingsSave;
        // A plain print still records its header height hint, as it always has.
        const shouldRecordHeaderHint =
            isLabSide && !isSelectivePrintRequest && !explicitPrintSettingsSave && pdfformat !== "reportFormat5"
            && !walletHolds.length;

        const defaultSettingDoc = shouldSaveLabSettings
            ? await saveOrUpdatePdfSetting({
                tenantId: tid,
                createdBy: userId,
                headermargin,
                footermargin,
                marginRight,
                marginLeft,
                investigationmargin,
                showInvest,
                BoldRow,
                HLinred,
                HighLow,
                RowSpacing,
                selectedFontSize,
                selectedFontFamily,
                hideCategories,
                hideTableHeadings,
                LeftsignPd,
                Rightsignpd,
                ...(req.body.signatureLayout !== undefined
                    ? { signatureLayout: req.body.signatureLayout ? normalizeSignatureLayout(req.body.signatureLayout) : null }
                    : {}),
                hasUserSavedPrintSettings: true,
                showInvestExplicit: true,
            })
            : await saveOrUpdatePdfSetting({
                tenantId: tid,
                createdBy: userId,
                ...(shouldRecordHeaderHint ? { investigationmargin } : {}),
            });

        if (walletHolds.length) {
            res.set('Cache-Control', 'private, no-store');
            return res.status(402).json(buildWalletHoldPayload(walletHolds, { settingsSaved: true }));
        }

        const resolvedPrefs = resolveFormatAwarePreferences({
            pdfformat,
            reqBody: req.body,
            gettingcustomization,
            defaultpdfsetting: defaultSettingDoc,
            doctorsignDoc,
        });

        const explicitWithLetterhead =
            req.body?.withLetterhead === true || req.body?.withLetterhead === "true";
        const suppressBgForDownload = Boolean(DownloadPdf) && !explicitWithLetterhead;

        const mergedValues = {
            pdfformat,
            ...resolvedPrefs,
            reportId: customizationKey,
            bookingId: bookingId || gettingcustomization?.bookingId || "",
            htmlContent: htmlContent || gettingcustomization?.htmlContent || "",
            cssContent: cssContent || gettingcustomization?.cssContent || "",
            header: header || gettingcustomization?.header || "",
            footer: footer || gettingcustomization?.footer || "",
            backgroundImageUrl: (checkBox || suppressBgForDownload) ? "" : (backgroundImageUrl || gettingcustomization?.backgroundImageUrl || ""),
            showlab: showlab ?? gettingcustomization?.showlab ?? false,
            showdoctorfirst: showdoctorfirst ?? gettingcustomization?.showdoctorfirst ?? true,
            showdoctorsecond: showdoctorsecond ?? gettingcustomization?.showdoctorsecond ?? true,
            fileInputLab: fileInputLab || gettingcustomization?.fileInputLab || "",
            fileInputDoctorleft: fileInputDoctorleft || gettingcustomization?.fileInputDoctorleft || "",
            fileInputDoctorright: fileInputDoctorright || gettingcustomization?.fileInputDoctorright || "",
            fileInputLabtext: fileInputLabtext || gettingcustomization?.fileInputLabtext || "",
            fileInputDoctorlefttext: fileInputDoctorlefttext || gettingcustomization?.fileInputDoctorlefttext || "",
            fileInputDoctorrighttext: fileInputDoctorrighttext || gettingcustomization?.fileInputDoctorrighttext || "",
            explicitPrintSettingsSave,
            skipCustomizationSave: isSelectivePrintRequest || !isLabSide,
            isSelectivePrint: isSelectivePrintRequest,
            tenantId: tid,
            createdBy: userId,
            res
        };

        if (req.user.tenantId.modelType === "1layer") {
            mergedValues.layerone = true;
            if (!["reportFormat", "reportFormat1", "reportFormat5"].includes(pdfformat)) {
                mergedValues.showInvest = false;
            } else if (!mergedValues.showInvestExplicit && req.body.showInvest === undefined) {
                mergedValues.showInvest = true;
            }
        }

        const shouldDisableResolvedBackground = Boolean(disableBackgroundImage || checkBox);
        mergedValues.backgroundImageUrl = shouldDisableResolvedBackground
            ? ""
            : await resolveUsableBackgroundImageUrl(
                tid,
                mergedValues.backgroundImageUrl
            );

        // QR code follows the report's real sign-off state, not the saved HTML.
        await applySignOffToPdfValues(mergedValues, {
            reportDoc: signOffReport,
            modelType: tenantModelType,
            origin: requestOrigin(req),
        });

        // Generate the PDF with merged values
        await pdfgeneratorcontroller2(mergedValues);

    } catch (error) {
        console.error('Error fetching PDF:', error.message);
        res.status(500).json({ message: 'Error fetching PDF', error: error.message });
    }
};

const saveOrUpdatePdfSetting = async ({
    tenantId,
    createdBy,
    headermargin,
    footermargin,
    marginRight,
    marginLeft,
    investigationmargin,
    showInvest,
    showInvestExplicit,
    BoldRow,
    HLinred,
    HighLow,
    RowSpacing,
    selectedFontSize,
    selectedFontFamily,
    hideCategories,
    hideTableHeadings,
    LeftsignPd,
    Rightsignpd,
    signatureLayout,
    hasUserSavedPrintSettings
}) => {
    try {


        // tenantId के आधार पर रिकॉर्ड खोजें
        let existingSetting = await defaultpdfsetting.findOne({ tenantId });

        if (!existingSetting) {
            // अगर नहीं मिला तो नया डॉक्यूमेंट बनाएँ
            const newSetting = await defaultpdfsetting.create({
                tenantId,
                createdBy,
                headermargin,
                footermargin,
                marginRight,
                marginLeft,
                investigationmargin,
                showInvest,
                ...(showInvestExplicit !== undefined ? { showInvestExplicit } : {}),
                BoldRow,
                HLinred,
                HighLow,
                RowSpacing,
                selectedFontSize,
                selectedFontFamily,
                hideCategories,
                hideTableHeadings,
                LeftsignPd,
                Rightsignpd,
                ...(signatureLayout !== undefined ? { signatureLayout } : {}),
                ...(hasUserSavedPrintSettings !== undefined ? { hasUserSavedPrintSettings } : {}),
            });

            return newSetting;
        } else {
            // अगर मिला तो सिर्फ बदले हुए फ़ील्ड्स अपडेट करें
            let isChanged = false;

            const fields = {
                headermargin,
                footermargin,
                marginRight,
                marginLeft,
                investigationmargin,
                showInvest,
                showInvestExplicit,
                BoldRow,
                HLinred,
                HighLow,
                RowSpacing,
                selectedFontSize,
                selectedFontFamily,
                hideCategories,
                hideTableHeadings,
                LeftsignPd,
                Rightsignpd,
                signatureLayout,
                hasUserSavedPrintSettings
            };

            for (let key in fields) {
                if (fields[key] !== undefined) {
                    const prevVal = existingSetting[key];
                    const nextVal = fields[key];
                    const isDiff = (nextVal && typeof nextVal === 'object') || (prevVal && typeof prevVal === 'object')
                        ? JSON.stringify(prevVal ?? null) !== JSON.stringify(nextVal ?? null)
                        : nextVal !== prevVal;
                    if (!(key in existingSetting.toObject()) || isDiff) {
                        existingSetting[key] = nextVal;
                        isChanged = true;
                    }
                }
            }

            if (isChanged) {
                await existingSetting.save();
                return existingSetting;
            } else {
                return existingSetting;
            }
        }
    } catch (error) {
        console.error(error.message);
        throw new Error("Server Error");

    }
};

// Backend API endpoint for merging PDFs
const mergePdfsController = async (req, res) => {
    const { reportIds, checkBox, includeExternal } = req.body;

    if (!reportIds || !Array.isArray(reportIds) || reportIds.length < 2) {
        return res.status(400).json({
            message: 'Please provide at least 2 report IDs to merge'
        });
    }

    const wantExternal = includeExternal === true || includeExternal === "true" || includeExternal === "1";
    if (reportIds.length > 200) {
        return res.status(400).json({ message: 'At most 200 reports can be merged at once' });
    }
    // A franchise merges only its own and its network's reports.
    for (const reportKey of reportIds) {
        const reportDenial = await getReportAccessDenial(req.user, reportKey);
        if (reportDenial) {
            return res.status(403).json({ message: reportDenial });
        }
    }

    const tenantModelType = String(req.user.tenantId?.modelType || "");
    const origin = requestOrigin(req);
    const signOffReports = new Map();
    try {
        for (const reportKey of reportIds) {
            signOffReports.set(String(reportKey), await loadReportForSignOff(reportKey, req.user.tenantId._id));
        }
    } catch (error) {
        console.error('Report sign-off lookup failed:', error?.message || error);
        return res.status(500).json({ message: 'Could not check the reports. Please try again.' });
    }
    // A franchise gets only reports the lab has signed off; the whole merge is
    // refused so a missing report is never silently left out of the PDF.
    if (!resolvePrincipal(req.user).isLabSide) {
        const pending = [...signOffReports.entries()]
            .filter(([, doc]) => !isEffectivelySignedOff(doc, tenantModelType))
            .map(([key, doc]) => doc || { bookingId: key });
        if (pending.length) {
            return res.status(403).json(buildNotSignedOffPayload(pending));
        }
    }

    // One held report stops the whole merge (for everyone), so a held report
    // can never slip out inside a combined PDF. Fails closed.
    let walletHolds;
    try {
        walletHolds = await findReportWalletHolds(
            [...reportIds, ...[...signOffReports.values()].flatMap((doc) => (doc ? [doc._id, doc.bookingId] : []))],
            { tenantId: req.user.tenantId._id }
        );
    } catch (error) {
        console.error('Report wallet check failed:', error?.message || error);
        return res.status(500).json({ message: 'Could not check the wallet balance for these reports. Please try again.' });
    }
    if (walletHolds.length) {
        res.set('Cache-Control', 'private, no-store');
        return res.status(402).json(buildWalletHoldPayload(walletHolds));
    }

    try {
        // Create a new PDF document
        const mergedPdf = await PDFDocument.create();

        const doctorsignDoc = await doctorsign.findOne({ tenantId: req.user.tenantId._id }).select('signatureLayout').lean();

        // Loop through each reportId and generate PDF
        for (let reportId of reportIds) {
            try {
                // Resolve customization safely whether caller passed Report _id or bookingId string
                const signOffDoc = signOffReports.get(String(reportId));
                const custCandidates = [reportId, signOffDoc?._id]
                    .map((v) => String(v || "").trim())
                    .filter((v) => mongoose.Types.ObjectId.isValid(v));
                const bookingKey = String(signOffDoc?.bookingId || reportId || "").trim();
                const custOr = [];
                if (custCandidates.length > 0) {
                    custOr.push({ reportId: { $in: custCandidates } });
                }
                if (bookingKey) {
                    custOr.push({ bookingId: bookingKey });
                }
                const gettingcustomization = custOr.length > 0
                    ? await customization.findOne({ $or: custOr })
                    : null;

                const tid = req.user.tenantId._id;
                let userId;
                if (req.user.role === 'staff') {
                    userId = req.user.parentUser;
                } else {
                    userId = req.user._id;
                }

                const defaultpdfsetting = await saveOrUpdatePdfSetting({
                    tenantId: tid,
                    createdBy: userId,
                });

                const mergedSignatureLayout = resolveEffectiveSignatureLayout({
                    doctorsignDoc,
                    defaultpdfsetting,
                    customizationDoc: gettingcustomization,
                });

                // Same lab-wide settings a single print uses.
                const { hasUserSavedPrintSettings: _mergeSavedFlag, showInvestExplicit: _mergeInvestFlag, ...mergeLabWide } =
                    resolveLabWidePrintPreferences({
                        tenantDefaults: defaultpdfsetting,
                        reportCustomization: gettingcustomization,
                    });

                // Prepare merged values
                const mergedValues = {
                    pdfformat: gettingcustomization?.pdfformat || gettingcustomization?.pdfFormat || "",
                    ...mergeLabWide,
                    reportId: reportId,
                    htmlContent: gettingcustomization?.htmlContent || "",
                    cssContent: gettingcustomization?.cssContent || "",
                    header: gettingcustomization?.header || "",
                    footer: gettingcustomization?.footer || "",
                    backgroundImageUrl: checkBox ? "" : (gettingcustomization?.backgroundImageUrl || ""),
                    investigationmargin: defaultpdfsetting?.investigationmargin || gettingcustomization?.investigationmargin || DEFAULT_PDF_PREFERENCES.investigationmargin,
                    signatureLayout: mergedSignatureLayout,
                    showlab: gettingcustomization?.showlab ?? false,
                    showdoctorfirst: gettingcustomization?.showdoctorfirst ?? true,
                    showdoctorsecond: gettingcustomization?.showdoctorsecond ?? true,
                    fileInputLab: gettingcustomization?.fileInputLab || "",
                    fileInputDoctorleft: gettingcustomization?.fileInputDoctorleft || "",
                    fileInputDoctorright: gettingcustomization?.fileInputDoctorright || "",
                    fileInputLabtext: gettingcustomization?.fileInputLabtext || "",
                    fileInputDoctorlefttext: gettingcustomization?.fileInputDoctorlefttext || "",
                    fileInputDoctorrighttext: gettingcustomization?.fileInputDoctorrighttext || "",
                };

                await applySignOffToPdfValues(mergedValues, {
                    reportDoc: signOffReports.get(String(reportId)),
                    modelType: tenantModelType,
                    origin,
                });

                // Generate individual PDF buffer
                const pdfBuffer = await generateSinglePdfBuffer(mergedValues, req.user);

                // Load the PDF
                const pdf = await PDFDocument.load(pdfBuffer);

                // Copy all pages from this PDF to the merged PDF
                const copiedPages = await mergedPdf.copyPages(pdf, pdf.getPageIndices());
                copiedPages.forEach((page) => {
                    mergedPdf.addPage(page);
                });

                // Optionally append this booking's default external attachments in booking order
                if (wantExternal) {
                    const resolvedBookingId = signOffReports.get(String(reportId))?.bookingId || String(reportId);
                    const extDenial = await getReportAccessDenial(req.user, resolvedBookingId);
                    if (!extDenial) {
                        const activeExts = await listActiveAttachmentsForBooking(tid, resolvedBookingId);
                        const defaultExts = activeExts.filter((att) => att.includeByDefault !== false);
                        if (defaultExts.length > 0) {
                            const [cachedLhUrl, cachedSafe] = await Promise.all([
                                !checkBox ? resolveUsableBackgroundImageUrl(tid, "") : Promise.resolve(""),
                                defaultExts.some((a) => a.letterhead?.fitMode === "fit-inside-safe-area")
                                    ? loadTenantSafeAreaMm(tid)
                                    : Promise.resolve(undefined),
                            ]);
                            for (const extDoc of defaultExts) {
                                try {
                                    const extPdfBuf = await renderExternalAttachmentPdf({
                                        attachmentDoc: extDoc,
                                        overrideSettings: checkBox ? { applyLetterhead: false } : {},
                                        firstPageOnly: false,
                                        resolveLetterheadUrlFn: resolveUsableBackgroundImageUrl,
                                        cachedLetterheadUrl: checkBox ? "" : cachedLhUrl,
                                        cachedSafeArea: cachedSafe,
                                    });
                                    const extPdf = await PDFDocument.load(extPdfBuf);
                                    const extPages = await mergedPdf.copyPages(extPdf, extPdf.getPageIndices());
                                    extPages.forEach((p) => mergedPdf.addPage(p));
                                } catch (extErr) {
                                    console.error(`Error rendering external attachment ${extDoc._id} for ${resolvedBookingId}:`, extErr?.message || extErr);
                                }
                            }
                        }
                    }
                }

            } catch (error) {
                console.error(`Error processing report ${reportId}:`, error);
                // Continue with other reports even if one fails
            }
        }

        // Save the merged PDF
        const mergedPdfBytes = await mergedPdf.save();

        // Send the merged PDF as response
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'attachment; filename="merged_reports.pdf"');
        res.setHeader('Content-Length', mergedPdfBytes.length);
        res.end(Buffer.from(mergedPdfBytes));

    } catch (error) {
        console.error('Error merging PDFs:', error);
        res.status(500).json({
            message: 'Error merging PDFs',
            error: error.message
        });
    }
};

/**
 * Generate a single internal LabFlow report PDF buffer for a booking/report key
 * without writing directly to an Express HTTP response. Returns null when no
 * saved PrintSetting HTML exists for that report yet.
 */
async function generateInternalReportPdfBuffer({
    reportKey,
    tenantId,
    user,
    tenantModelType = "",
    origin = "",
    withoutLetterhead = false,
    signOffReport = null,
}) {
    const resolvedReport =
        signOffReport || (reportKey ? await loadReportForSignOff(reportKey, tenantId) : null);

    const effectiveModelType =
        tenantModelType || (await resolveTenantModelType({ user, tenantId: tenantId || resolvedReport?.tenantId }));

    const rawKeys = [
        reportKey ? String(reportKey).trim() : "",
        resolvedReport?._id ? String(resolvedReport._id).trim() : "",
        resolvedReport?.bookingId ? String(resolvedReport.bookingId).trim() : "",
    ].filter(Boolean);

    const objectIdKeys = [...new Set(rawKeys.filter((k) => mongoose.Types.ObjectId.isValid(k)))];
    const bookingIdKeys = [...new Set([
        reportKey ? String(reportKey).trim() : "",
        resolvedReport?.bookingId ? String(resolvedReport.bookingId).trim() : "",
    ].filter(Boolean))];

    const custOrClauses = [];
    if (objectIdKeys.length > 0) {
        custOrClauses.push({ reportId: { $in: objectIdKeys } });
    }
    if (bookingIdKeys.length > 0) {
        custOrClauses.push({ bookingId: { $in: bookingIdKeys } });
    }

    let gettingcustomization = null;
    if (custOrClauses.length > 0) {
        gettingcustomization = await customization.findOne({
            $or: custOrClauses,
            ...(tenantId ? { tenantId } : {}),
        });
        if (!gettingcustomization) {
            gettingcustomization = await customization.findOne({
                $or: custOrClauses,
            });
        }
    }

    if (!gettingcustomization?.htmlContent) {
        return null;
    }

    const ownerUserId =
        user?.role === "staff"
            ? user.parentUser || user._id
            : user?._id || resolvedReport?.createdBy || null;

    const [tenantDefaultSetting, doctorsignDoc] = await Promise.all([
        tenantId
            ? defaultpdfsetting.findOne({ tenantId }).lean()
            : Promise.resolve(null),
        tenantId
            ? doctorsign.findOne({ tenantId }).select("signatureLayout").lean()
            : Promise.resolve(null),
    ]);

    const mergedSignatureLayout = resolveEffectiveSignatureLayout({
        doctorsignDoc,
        defaultpdfsetting: tenantDefaultSetting,
        customizationDoc: gettingcustomization,
    });

    const {
        hasUserSavedPrintSettings: _savedFlag,
        showInvestExplicit: _investFlag,
        ...labWide
    } = resolveLabWidePrintPreferences({
        tenantDefaults: tenantDefaultSetting,
        reportCustomization: gettingcustomization,
    });

    let resolvedBg = "";
    if (!withoutLetterhead) {
        resolvedBg = await resolveUsableBackgroundImageUrl(
            tenantId,
            gettingcustomization?.backgroundImageUrl || ""
        );
    }

    const effectiveUser = user || {
        role: "admin",
        pdfFormat: gettingcustomization?.pdfformat || gettingcustomization?.pdfFormat || "reportFormat1",
        tenantId: { _id: tenantId, modelType: tenantModelType },
    };
    const effectiveUserWithTenant = effectiveUser?.tenantId && typeof effectiveUser.tenantId === "object" && effectiveUser.tenantId.modelType
        ? effectiveUser
        : {
            ...effectiveUser,
            tenantId: {
                _id: effectiveUser?.tenantId?._id || effectiveUser?.tenantId || tenantId,
                modelType: effectiveUser?.tenantId?.modelType || effectiveModelType || "",
            },
        };

    const resolvedRawInvestMargin =
        tenantDefaultSetting?.investigationmargin ??
        gettingcustomization?.investigationmargin ??
        DEFAULT_PDF_PREFERENCES.investigationmargin;
    const mergedInvestMargin = parseNumericValue(resolvedRawInvestMargin, 40) + 20;

    const mergedValues = {
        pdfformat: gettingcustomization?.pdfformat || gettingcustomization?.pdfFormat || "",
        ...labWide,
        reportId: String(gettingcustomization.reportId || objectIdKeys[0] || resolvedReport?._id || ""),
        bookingId: resolvedReport?.bookingId || gettingcustomization?.bookingId || "",
        htmlContent: gettingcustomization?.htmlContent || "",
        cssContent: gettingcustomization?.cssContent || "",
        header: gettingcustomization?.header || "",
        footer: gettingcustomization?.footer || "",
        backgroundImageUrl: resolvedBg,
        investigationmargin: mergedInvestMargin,
        signatureLayout: mergedSignatureLayout,
        showlab: gettingcustomization?.showlab ?? false,
        showdoctorfirst: gettingcustomization?.showdoctorfirst ?? true,
        showdoctorsecond: gettingcustomization?.showdoctorsecond ?? true,
        fileInputLab: gettingcustomization?.fileInputLab || "",
        fileInputDoctorleft: gettingcustomization?.fileInputDoctorleft || "",
        fileInputDoctorright: gettingcustomization?.fileInputDoctorright || "",
        fileInputLabtext: gettingcustomization?.fileInputLabtext || "",
        fileInputDoctorlefttext: gettingcustomization?.fileInputDoctorlefttext || "",
        fileInputDoctorrighttext: gettingcustomization?.fileInputDoctorrighttext || "",
        tenantId,
    };

    if (effectiveModelType === "1layer") {
        mergedValues.layerone = true;
    }

    await applySignOffToPdfValues(mergedValues, {
        reportDoc: resolvedReport,
        modelType: effectiveModelType,
        origin,
    });

    const buffer = await generateSinglePdfBuffer(mergedValues, effectiveUserWithTenant);
    return Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
}

// Helper function to generate single PDF buffer
async function generateSinglePdfBuffer(mergedValues, user) {

    let pdfformat;
    if (user.role === "admin") {
        pdfformat = user.pdfFormat;
    } else {
        pdfformat = user.createdBy?.pdfFormat || user.tenantId?.adminDetails?.userId?.pdfFormat || user.pdfFormat;
    }

    const resolvedSingleFormat = mergedValues.pdfformat || pdfformat;
    const format3 = resolvedSingleFormat === "reportFormat3" ? true : false;
    const layerone = Boolean(mergedValues.layerone) || user?.tenantId?.modelType === "1layer";

    if (layerone && !["reportFormat", "reportFormat1", "reportFormat5"].includes(resolvedSingleFormat)) {
        mergedValues.showInvest = false;
    }

    if (resolvedSingleFormat === "reportFormat5") {
        return generateFormat5PdfBuffer({
            ...mergedValues,
            layerone,
        }, {
            launchPdfBrowser,
            addBackgroundToPdf,
        });
    }

    const cmToPx = (cm) => cm * 37.795;

    const headermarginPx = cmToPx(parseNumericValue(mergedValues.headermargin, 2.8));
    const footermarginPx = cmToPx(parseNumericValue(mergedValues.footermargin, 1));
    const marginRightPx = mergedValues.marginRight ? cmToPx(parseNumericValue(mergedValues.marginRight, 0)) : 0;
    const marginLeftPx = mergedValues.marginLeft ? cmToPx(parseNumericValue(mergedValues.marginLeft, 0)) : 0;

    if (isReportFormat0({
        pdfformat: resolvedSingleFormat,
        format3,
        header: mergedValues.header,
        htmlContent: mergedValues.htmlContent,
        cssContent: mergedValues.cssContent,
    })) {
        return generateFormat0PdfBuffer({
            ...mergedValues,
            footermarginPx,
            marginLeftPx,
            marginRightPx,
            layerone,
        }, {
            launchPdfBrowser,
            addBackgroundToPdf,
            backgroundImageUrl: mergedValues.backgroundImageUrl,
        });
    }

    const browser = await launchPdfBrowser();
    const page = await browser.newPage();
    let cleanupPageContent = async () => { };

    try {
        const useFormat1Engine = isReportFormat1({
            pdfformat: pdfformat || mergedValues.pdfformat,
            format3,
            header: mergedValues.header,
            htmlContent: mergedValues.htmlContent,
            cssContent: mergedValues.cssContent,
        });

        let pdfBuffer;
        const hasBgTemplate = Boolean(String(mergedValues.backgroundImageUrl || "").trim());
        if (useFormat1Engine) {
            pdfBuffer = await generateFormat1PagePdf({
                page,
                htmlContent: mergedValues.htmlContent,
                cssContent: mergedValues.cssContent,
                header: mergedValues.header,
                footer: mergedValues.footer,
                selectedFontSize: mergedValues.selectedFontSize,
                selectedFontFamily: mergedValues.selectedFontFamily,
                RowSpacing: mergedValues.RowSpacing,
                HighLow: mergedValues.HighLow,
                HLinred: mergedValues.HLinred,
                BoldRow: mergedValues.BoldRow,
                hideCategories: mergedValues.hideCategories,
                hideTableHeadings: mergedValues.hideTableHeadings,
                headermargin: mergedValues.headermargin,
                footermarginPx,
                LeftsignPd: mergedValues.LeftsignPd,
                Rightsignpd: mergedValues.Rightsignpd,
                showInvest: mergedValues.showInvest,
                layerone,
                omitBackground: hasBgTemplate,
                signatureLayout: mergedValues.signatureLayout || null,
                showlab: mergedValues.showlab,
                showdoctorfirst: mergedValues.showdoctorfirst,
                showdoctorsecond: mergedValues.showdoctorsecond,
            });
        } else {
            const contentWithCssAndImage = buildPdfBodyDocument({
                cssContent: mergedValues.cssContent,
                htmlContent: mergedValues.htmlContent,
                header: mergedValues.header,
                selectedFontSize: mergedValues.selectedFontSize,
                selectedFontFamily: mergedValues.selectedFontFamily,
                hideCategories: mergedValues.hideCategories,
                hideTableHeadings: mergedValues.hideTableHeadings,
                RowSpacing: mergedValues.RowSpacing,
                HighLow: mergedValues.HighLow,
                HLinred: mergedValues.HLinred,
                BoldRow: mergedValues.BoldRow,
                hasBackground: hasBgTemplate,
            });

            cleanupPageContent = await renderOfflineHtmlOnPage(page, contentWithCssAndImage);

            const offlineHeaderTemplate = await buildPdfHeaderTemplate({
                format3,
                headermargin: mergedValues.headermargin,
                showInvest: mergedValues.showInvest,
                header: mergedValues.header,
                selectedFontSize: mergedValues.selectedFontSize,
                selectedFontFamily: mergedValues.selectedFontFamily,
            });

            const offlineFooterTemplate = await buildPdfFooterTemplate({
                cssContent: mergedValues.cssContent,
                footer: mergedValues.footer,
                footermarginPx,
                LeftsignPd: mergedValues.LeftsignPd,
                Rightsignpd: mergedValues.Rightsignpd,
                selectedFontSize: mergedValues.selectedFontSize,
                selectedFontFamily: mergedValues.selectedFontFamily,
                signatureLayout: mergedValues.signatureLayout || null,
                showlab: mergedValues.showlab,
                showdoctorfirst: mergedValues.showdoctorfirst,
                showdoctorsecond: mergedValues.showdoctorsecond,
            });

            const normalizedMergedSig = normalizeSignatureLayout(mergedValues.signatureLayout);
            const hasCustomMergedSigOrFooter = Boolean(normalizedMergedSig.isCustom || normalizedMergedSig.footer?.isCustom);
            const mergedBottomPx = hasCustomMergedSigOrFooter
                ? Math.max(80, computeSignatureStageHeightPx(normalizedMergedSig, {
                    lab: mergedValues.showlab !== false,
                    doc1: mergedValues.showdoctorfirst !== false,
                    doc2: mergedValues.showdoctorsecond !== false,
                }) + footermarginPx + 24)
                : Math.max(130, 88 + footermarginPx);

            const safeInvestMargin = parseNumericValue(mergedValues.investigationmargin, 60);
            pdfBuffer = await page.pdf({
                format: 'A4',
                printBackground: true,
                omitBackground: hasBgTemplate,
                displayHeaderFooter: true,
                headerTemplate: offlineHeaderTemplate,
                footerTemplate: offlineFooterTemplate,
                margin: {
                    top: `${headermarginPx + (format3 ? ((safeInvestMargin * 1.10) + (layerone ? (safeInvestMargin < 110 ? 75 : 15) : (safeInvestMargin < 160 ? 55 : 0))) : ((safeInvestMargin * 0.90) + (layerone ? 10 : 0)))}px`,
                    bottom: `${mergedBottomPx}px`,
                    left: '10px',
                    right: '10px'
                },
            });
        }

        const finalPdfBuffer = await addBackgroundToPdf(pdfBuffer, mergedValues.backgroundImageUrl);
        if (!finalPdfBuffer) {
            throw new Error('Failed to generate the final PDF buffer.');
        }

        return adjustPdfMargins(finalPdfBuffer, marginRightPx, marginLeftPx);
    } finally {
        await cleanupPageContent().catch(() => { });
        await browser.close().catch(() => { });
    }
}


const getpdfcontrolleruser = async (req, res) => {

    const { value1, reportId, checkBox, disableBackgroundImage, htmlContent, cssContent, header, footer, backgroundImageUrl,
        headermargin, footermargin, marginRight, marginLeft, selectedFontSize, RowSpacing, HighLow,
        selectedFontFamily, hideCategories, hideTableHeadings, HLinred, BoldRow, showInvest, DownloadPdf, investigationmargin, showlab, showdoctorfirst,
        showdoctorsecond, fileInputLab, fileInputDoctorleft, fileInputDoctorright, fileInputLabtext,
        fileInputDoctorlefttext, fileInputDoctorrighttext, pdfFormat, pdfformat, layerOne } = req.body;

    const effectiveReportId = String(value1 || reportId || "").trim();
    if (!effectiveReportId) {
        return res.status(400).json({ message: 'Report ID (value1/reportId) is required to generate PDF' });
    }

    try {
        // Attempt to fetch data from the database
        const gettingcustomization = await customization.findOne({ reportId: effectiveReportId });

        // Public route (QR code / WhatsApp link): no PDF while a due is pending.
        const access = await checkPublicReportAccess(effectiveReportId, gettingcustomization);
        res.set('Cache-Control', 'private, no-store');
        if (access.locked) {
            return res.status(402).json(buildPaymentDuePayload(access));
        }

        // Nor while the wallet of the account that booked it is below zero.
        let walletHold;
        try {
            walletHold = await getPublicWalletHoldPayload({
                reportKey: effectiveReportId,
                booking: access.booking,
                tenantId: gettingcustomization?.tenantId || null,
            });
        } catch (error) {
            console.error('Report wallet check failed:', error?.message || error);
            return res.status(500).json({ message: 'The report could not be checked right now. Please try again in a moment.' });
        }
        if (walletHold) {
            return res.status(402).json(walletHold);
        }

        // Rows written by /get-pdf before it recorded the lab have no tenantId:
        // find the lab from the report itself so its saved settings still apply.
        let printTenantId = gettingcustomization?.tenantId || null;
        if (!printTenantId) {
            const reportRow = await loadReportForSignOff(effectiveReportId, null).catch(() => null);
            printTenantId = reportRow?.tenantId || null;
        }
        const [tenantDefaultSettings, doctorsignDoc] = printTenantId
            ? await Promise.all([
                defaultpdfsetting.findOne({ tenantId: printTenantId }).lean(),
                doctorsign.findOne({ tenantId: printTenantId }).select('signatureLayout').lean(),
            ])
            : [null, null];
        const resolvedPdfFormat = pdfformat || pdfFormat || gettingcustomization?.pdfformat || gettingcustomization?.pdfFormat || "reportFormat1";
        const isFormat5User = resolvedPdfFormat === "reportFormat5";
        const explicitUserSaved = Boolean(
            gettingcustomization?.hasUserSavedPrintSettings || tenantDefaultSettings?.hasUserSavedPrintSettings
        );
        // Same lab-wide settings a lab print uses (null in the request = lab's saved setting).
        const { hasUserSavedPrintSettings: _publicSavedFlag, ...publicLabWide } = resolveLabWidePrintPreferences({
            reqBody: req.body,
            tenantDefaults: tenantDefaultSettings,
            reportCustomization: gettingcustomization,
        });
        const explicitInvestChoice = publicLabWide.showInvestExplicit;
        const resolvedFormat5Prefs = isFormat5User
            ? resolveFormatAwarePreferences({
                pdfformat: resolvedPdfFormat,
                reqBody: req.body,
                gettingcustomization,
                defaultpdfsetting: tenantDefaultSettings,
                doctorsignDoc,
            })
            : null;
        const userEffectiveSigLayout = resolveEffectiveSignatureLayout({
            reqBody: req.body,
            doctorsignDoc,
            defaultpdfsetting: tenantDefaultSettings,
            customizationDoc: gettingcustomization,
        });

        const explicitWithLetterhead =
            req.body?.withLetterhead === true || req.body?.withLetterhead === "true";
        const suppressBgForDownload = Boolean(DownloadPdf) && !explicitWithLetterhead;

        let mergedValues;

        if (isFormat5User && resolvedFormat5Prefs) {
            mergedValues = {
                pdfformat: resolvedPdfFormat,
                pdfFormat: resolvedPdfFormat,
                ...resolvedFormat5Prefs,
                reportId: effectiveReportId,
                htmlContent: htmlContent || gettingcustomization?.htmlContent || "",
                cssContent: cssContent || gettingcustomization?.cssContent || "",
                header: header || gettingcustomization?.header || "",
                footer: footer || gettingcustomization?.footer || "",
                backgroundImageUrl: (checkBox || suppressBgForDownload) ? "" : (backgroundImageUrl || gettingcustomization?.backgroundImageUrl || ""),
                showlab: showlab ?? gettingcustomization?.showlab ?? false,
                showdoctorfirst: showdoctorfirst ?? gettingcustomization?.showdoctorfirst ?? true,
                showdoctorsecond: showdoctorsecond ?? gettingcustomization?.showdoctorsecond ?? true,
                fileInputLab: fileInputLab || gettingcustomization?.fileInputLab || "",
                fileInputDoctorleft: fileInputDoctorleft || gettingcustomization?.fileInputDoctorleft || "",
                fileInputDoctorright: fileInputDoctorright || gettingcustomization?.fileInputDoctorright || "",
                fileInputLabtext: fileInputLabtext || gettingcustomization?.fileInputLabtext || "",
                fileInputDoctorlefttext: fileInputDoctorlefttext || gettingcustomization?.fileInputDoctorlefttext || "",
                fileInputDoctorrighttext: fileInputDoctorrighttext || gettingcustomization?.fileInputDoctorrighttext || "",
                explicitPrintSettingsSave: explicitUserSaved,
                res,
            };
        } else if (checkBox || suppressBgForDownload) {
            // Lab-wide print settings first, then this report's own content.
            mergedValues = {
                pdfformat: resolvedPdfFormat,
                pdfFormat: resolvedPdfFormat,
                ...publicLabWide,
                reportId: effectiveReportId,
                htmlContent: htmlContent || gettingcustomization?.htmlContent || "", // Priority: Database > Request > Default
                cssContent: cssContent || gettingcustomization?.cssContent || "",
                header: header || gettingcustomization?.header || "",
                footer: footer || gettingcustomization?.footer || "",
                backgroundImageUrl: "",
                investigationmargin: investigationmargin || gettingcustomization?.investigationmargin || tenantDefaultSettings?.investigationmargin || DEFAULT_PDF_PREFERENCES.investigationmargin,
                showlab: showlab ?? gettingcustomization?.showlab ?? false,
                showdoctorfirst: showdoctorfirst ?? gettingcustomization?.showdoctorfirst ?? true,
                showdoctorsecond: showdoctorsecond ?? gettingcustomization?.showdoctorsecond ?? true,
                fileInputLab: fileInputLab || gettingcustomization?.fileInputLab || "",
                fileInputDoctorleft: fileInputDoctorleft || gettingcustomization?.fileInputDoctorleft || "",
                fileInputDoctorright: fileInputDoctorright || gettingcustomization?.fileInputDoctorright || "",
                fileInputLabtext: fileInputLabtext || gettingcustomization?.fileInputLabtext || "",
                fileInputDoctorlefttext: fileInputDoctorlefttext || gettingcustomization?.fileInputDoctorlefttext || "",
                fileInputDoctorrighttext: fileInputDoctorrighttext || gettingcustomization?.fileInputDoctorrighttext || "",
                signatureLayout: userEffectiveSigLayout,
                res
            };
        } else {
            // Lab-wide print settings first, then this report's own content.
            mergedValues = {
                pdfformat: resolvedPdfFormat,
                pdfFormat: resolvedPdfFormat,
                ...publicLabWide,
                reportId: effectiveReportId,
                htmlContent: htmlContent || gettingcustomization?.htmlContent || "", // Priority: Database > Request > Default
                cssContent: cssContent || gettingcustomization?.cssContent || "",
                header: header || gettingcustomization?.header || "",
                footer: footer || gettingcustomization?.footer || "",
                backgroundImageUrl: backgroundImageUrl || gettingcustomization?.backgroundImageUrl || "",
                investigationmargin: investigationmargin || gettingcustomization?.investigationmargin || tenantDefaultSettings?.investigationmargin || DEFAULT_PDF_PREFERENCES.investigationmargin,
                showlab: showlab ?? gettingcustomization?.showlab ?? false,
                showdoctorfirst: showdoctorfirst ?? gettingcustomization?.showdoctorfirst ?? true,
                showdoctorsecond: showdoctorsecond ?? gettingcustomization?.showdoctorsecond ?? true,
                fileInputLab: fileInputLab || gettingcustomization?.fileInputLab || "",
                fileInputDoctorleft: fileInputDoctorleft || gettingcustomization?.fileInputDoctorleft || "",
                fileInputDoctorright: fileInputDoctorright || gettingcustomization?.fileInputDoctorright || "",
                fileInputLabtext: fileInputLabtext || gettingcustomization?.fileInputLabtext || "",
                fileInputDoctorlefttext: fileInputDoctorlefttext || gettingcustomization?.fileInputDoctorlefttext || "",
                fileInputDoctorrighttext: fileInputDoctorrighttext || gettingcustomization?.fileInputDoctorrighttext || "",
                signatureLayout: userEffectiveSigLayout,
                res
            };
        }

        if (layerOne === "1layer") {
            mergedValues.layerone = true;
            if (!["reportFormat", "reportFormat1", "reportFormat5"].includes(resolvedPdfFormat)) {
                mergedValues.showInvest = false;
            } else if (!explicitInvestChoice && showInvest === undefined) {
                mergedValues.showInvest = true;
            }
        }

        // A patient's download only reads the report: it never rewrites the
        // report's saved print row (this route needs no login).
        mergedValues.skipCustomizationSave = true;

        const shouldDisableResolvedBackground = Boolean(disableBackgroundImage || checkBox);
        mergedValues.backgroundImageUrl = shouldDisableResolvedBackground
            ? ""
            : await resolveUsableBackgroundImageUrl(
                printTenantId,
                mergedValues.backgroundImageUrl
            );

        // QR code follows the report's real sign-off state, not the saved HTML.
        const signOffReport = await loadReportForSignOff(effectiveReportId, printTenantId || null);
        if (signOffReport) {
            await applySignOffToPdfValues(mergedValues, {
                reportDoc: signOffReport,
                modelType: await resolveTenantModelType({ tenantId: signOffReport.tenantId }),
                origin: requestOrigin(req),
            });
        }

        const wantExternalPublic =
            req.body?.includeExternal === true ||
            req.body?.includeExternal === "true" ||
            req.body?.includeExternal === "1" ||
            req.query?.includeExternal === "1";

        if (wantExternalPublic) {
            const targetBookingId = access?.booking?.bookingId || signOffReport?.bookingId || "";
            const targetTenantId = access?.booking?.tenantId || signOffReport?.tenantId || printTenantId || null;
            if (targetBookingId && targetTenantId) {
                mergedValues.postProcessPdfBuffer = async (oursPdfBuf) => {
                    const activeExts = await listActiveAttachmentsForBooking(targetTenantId, targetBookingId);
                    const selectedExts = activeExts.filter((att) => att.includeByDefault !== false);
                    if (selectedExts.length === 0) {
                        return oursPdfBuf;
                    }
                    const [cachedLhUrl, cachedSafe] = await Promise.all([
                        !shouldDisableResolvedBackground
                            ? resolveUsableBackgroundImageUrl(targetTenantId, "")
                            : Promise.resolve(""),
                        selectedExts.some((a) => a.letterhead?.fitMode === "fit-inside-safe-area")
                            ? loadTenantSafeAreaMm(targetTenantId)
                            : Promise.resolve(undefined),
                    ]);
                    const renderedBuffers = [oursPdfBuf];
                    for (const extDoc of selectedExts) {
                        const extBuf = await renderExternalAttachmentPdf({
                            attachmentDoc: extDoc,
                            overrideSettings: shouldDisableResolvedBackground ? { applyLetterhead: false } : {},
                            firstPageOnly: false,
                            resolveLetterheadUrlFn: resolveUsableBackgroundImageUrl,
                            cachedLetterheadUrl: shouldDisableResolvedBackground ? "" : cachedLhUrl,
                            cachedSafeArea: cachedSafe,
                        });
                        renderedBuffers.push(extBuf);
                    }
                    return mergePdfBuffers(renderedBuffers);
                };
            }
        }

        // Generate the PDF with merged values
        await pdfgeneratorcontroller2(mergedValues);

    } catch (error) {
        console.error('Error fetching PDF:', error.message);
        res.status(500).json({ message: 'Error fetching PDF', error: error.message });
    }
};

const savingPdfDatacontroller = async (req, res) => {

    if (req.body?.skipCustomizationSave || req.body?.isSelectivePrint) {
        return res.status(200).json({ skipped: true, reason: "selective_print_non_destructive" });
    }

    const tenantId = req.user.tenantId._id;
    let userId;
    if (req.user.role === 'staff') {
        userId = req.user.parentUser
    } else {
        userId = req.user._id
    }
    const { reportId, htmlContent, cssContent, header, footer, backgroundImageUrl,
        headermargin, footermargin, investigationmargin, showlab, showdoctorfirst,
        showdoctorsecond, fileInputLab, fileInputDoctorleft, fileInputDoctorright, fileInputLabtext,
        fileInputDoctorlefttext, fileInputDoctorrighttext, bookingId, pdfformat, pdfFormat } = req.body;

    // Best balance of safety + simplicity
    const vars = {
        reportId, htmlContent, cssContent, header, footer,
        backgroundImageUrl: normalizeStoredUploadUrl(backgroundImageUrl) || backgroundImageUrl,
        headermargin, footermargin, investigationmargin, showlab, showdoctorfirst,
        showdoctorsecond, fileInputLab, fileInputDoctorleft, fileInputDoctorright, fileInputLabtext,
        fileInputDoctorlefttext, fileInputDoctorrighttext, bookingId,
        pdfformat: pdfformat || pdfFormat || undefined
    };

    const updateFields = {};
    for (const key in vars) {
        if (vars[key] != null) updateFields[key] = vars[key];
    }
    updateFields.updatedAt = new Date();

    const getcustomization = await customization.findOneAndUpdate(
        {
            reportId: reportId,
            tenantId: tenantId,
            createdBy: userId
        }, // Or use some identifier
        updateFields,
        {
            new: true,  // Return updated document
            upsert: true, // Create new record if it doesn't exist
        }
    );

    await saveOrUpdatePdfSetting({
        tenantId,
        createdBy: userId,
        headermargin,
        footermargin,
        investigationmargin,
    })

    return res.status(200).json(getcustomization)
}

const getCustomizationByReportId = async (req, res) => {
    try {
        // Extract reportId from the request
        const { reportId } = req.body;

        if (!reportId) {
            return res.status(400).json({ message: "Report ID is required" });
        }

        const tenantId = req.user?.tenantId?._id;
        // a booking ID (report pages opened from All Cases) -> that booking's report
        let customizationKey = reportId;
        if (!mongoose.Types.ObjectId.isValid(String(reportId))) {
            const byBooking = tenantId ? await loadReportForSignOff(String(reportId), tenantId).catch(() => null) : null;
            customizationKey = byBooking?._id || null;
        }
        const [customizationData, defaultSettings, doctorsignDoc] = await Promise.all([
            customizationKey ? customization.findOne({ reportId: customizationKey }).lean() : Promise.resolve(null),
            tenantId ? defaultpdfsetting.findOne({ tenantId }).lean() : Promise.resolve(null),
            tenantId ? doctorsign.findOne({ tenantId }).select('signatureLayout').lean() : Promise.resolve(null),
        ]);

        // The lab's saved settings, not this report's own row, decide what Print
        // Settings and the report pages show: the same values a print uses.
        const labWide = resolveLabWidePrintPreferences({
            tenantDefaults: defaultSettings,
            reportCustomization: customizationData,
        });
        const mergedCustomization = {
            ...(customizationData || {}),
            ...labWide,
            investigationmargin: customizationData?.investigationmargin ?? defaultSettings?.investigationmargin ?? DEFAULT_PDF_PREFERENCES.investigationmargin,
            signatureLayout: resolveEffectiveSignatureLayout({
                doctorsignDoc,
                defaultpdfsetting: defaultSettings,
                customizationDoc: customizationData,
            }),
        };

        return res.status(200).json(mergedCustomization);
    } catch (error) {
        console.error("Error fetching customization data:", error);
        return res.status(500).json({ message: "Internal server error" });
    }
};

const invoicepdfgenerator = async (req, res) => {
    let { invoiceHtml, invoicecss, billnumber, bookingId, generatedBy, billingPrice } = req.body;

    try {
        const browser = await launchPdfBrowser();
        const page = await browser.newPage();

        // Viewport set karein
        await page.setViewport({ width: 1200, height: 1600, deviceScaleFactor: 1 });

        const contentwithhtmlcss = `
        <html>
        <head>
        <meta charset="utf-8" />
        <style>
        ${invoicecss}
        </style>
        </head>
        <body>
        ${invoiceHtml}
        </body>
        </html>`;

        const cleanupPageContent = await renderOfflineHtmlOnPage(page, contentwithhtmlcss, 'load');

        const pdfBuffer = await page.pdf({
            format: 'A4',
            printBackground: true,
            margin: { top: '10mm', bottom: '10mm', left: '10mm', right: '10mm' }
        });

        await cleanupPageContent();
        await browser.close();

        const document = await invoices.findOneAndUpdate(
            {
                tenantId: req.user.tenantId._id,
                createdBy: req.user._id,
                bookingId: bookingId
            },
            {
                tenantId: req.user.tenantId._id,
                createdBy: req.user._id,
                invoiceCss: invoicecss,
                invoiceHtml: invoiceHtml,
                billNumber: billnumber,
                generatedBy,
                billingPrice,
                bookingId
            },
            {
                new: true,
                upsert: true
            }
        );

        if (!document) {
            return res.status(500).json({ message: "Internal server error" });
        }

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'attachment; filename="final_report.pdf"');
        res.setHeader('Content-Length', pdfBuffer.length);
        res.end(pdfBuffer);

    } catch (error) {
        console.log(error)
    }

}

const getAllInvoices = async (req, res) => {
    try {
        let userId;
        if (req.user.role === 'staff') {
            userId = req.user.parentUser
        } else {
            userId = req.user._id
        }

        let query = {
            tenantId: req.user.tenantId._id,
            createdBy: userId
        };

        // Optional start and end date filtering
        const { start, end } = req.query;

        if (start || end) {
            query.createdAt = {};
            if (start) {
                query.createdAt.$gte = new Date(start);
            }
            if (end) {
                // To include the entire end day, set time to end of the day
                const endDate = new Date(end);
                endDate.setHours(23, 59, 59, 999);
                query.createdAt.$lte = endDate;
            }
        }

        const invoicesList = await invoices.find(query).sort({ createdAt: -1 });

        if (invoicesList) {
            for (const invoice of invoicesList) {
                const finalinvoicelist = await invoices.findOne({
                    bookingId: invoice.bookingId
                }).sort({ createdAt: -1 });
            }
        }
        res.status(200).json({
            success: true,
            total: invoicesList.length,
            data: invoicesList
        });

    } catch (error) {
        console.error(error);
        res.status(500).json({
            success: false,
            message: "Internal server error"
        });
    }
};

const certificatepdfgenerator = async (req, res) => {
    let { pdfHtml, pdfcss, userId } = req.body;

    // const getdoc = await certificates.findOne({ userId })

    // if (getdoc) {
    //     pdfHtml = getdoc.pdfHtml;
    //     pdfcss = getdoc.pdfcss;
    // }

    try {
        const browser = await launchPdfBrowser();
        const page = await browser.newPage();

        const contentwithhtmlcss = `
        <html>
        <head>
        <meta charset="utf-8" />
        <style>
        ${pdfcss}
        .certificatedImgdiv {
        display: flex;
        }
        </style>
        </head>
        <body>
        ${pdfHtml}
        </body>
        </html>`;

        const cleanupPageContent = await renderOfflineHtmlOnPage(page, contentwithhtmlcss);

        const pdfBuffer = await page.pdf({
            format: 'A4',
            printBackground: true,
            landscape: true,
            margin: { top: '0mm', bottom: '0mm', left: '0mm', right: '0mm' }
        });

        await cleanupPageContent();
        await browser.close();

        // if (!getdoc) {
        //     const document = await certificates.create({
        //         pdfcss: pdfcss,
        //         pdfHtml: pdfHtml,
        //         userId: userId
        //     })
        // }

        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', 'attachment; filename="final_report.pdf"');
        res.setHeader('Content-Length', pdfBuffer.length);
        res.end(pdfBuffer);

    } catch (error) {
        console.log(error)
    }

}

export {
    pdfgeneratorcontroller2,
    getpdfcontroller,
    savingPdfDatacontroller,
    getCustomizationByReportId,
    invoicepdfgenerator,
    certificatepdfgenerator,
    getAllInvoices,
    getpdfcontrolleruser,
    mergePdfsController,
    // shared with the radiology PDF renderer (src/utils/radiology/pdf.js)
    launchPdfBrowser,
    resolveUsableBackgroundImageUrl,
    generateInternalReportPdfBuffer,

};

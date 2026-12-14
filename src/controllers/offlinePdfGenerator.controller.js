import puppeteer from 'puppeteer';
import { PDFDocument } from 'pdf-lib';
import {
    loadOfflineHtmlIntoPage,
    rewriteHtmlForOfflinePdf,
    sanitizePdfCss,
    sanitizePdfMarkup,
} from '../utils/pdfOfflineAssets.js';
import { addBackgroundToPdf } from '../utils/pdfBackground.js';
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
import { applySignatureLayoutToFooterHtml } from '../utils/pdfSignatureLayout.js';
import {
    computeSignatureStageHeightPx,
    normalizeSignatureLayout,
} from '../../public/js/signatureLayoutEngine.mjs';
import { computeMethodInstrumentFontSizePx } from '../../public/js/panelMethodInstrument.mjs';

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
        logContext: 'final-offline-pdf-render',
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
    backgroundImageUrl,
    disableBackgroundImage,
    checkBox,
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

    // When a background image is present, we intentionally do NOT set it via CSS.
    // Instead we tell Puppeteer to produce a transparent PDF (omitBackground:true)
    // so that pdf-lib can draw the image behind the PDF content layer without the
    // content's opaque white background covering it.
    // If there is NO background image we still need the page to be transparent
    // so that any consumer of the buffer can control the appearance.
    const shouldApplyBackground = Boolean(backgroundImageUrl && !disableBackgroundImage && !checkBox);
    const backgroundStyle = `
        html, body, .middle, .container, .container2, .container-format1, .container22, .report-page, .report-container {
            background-color: transparent !important;
            background-image: none !important;
        }
    `;

    return [
        '<!DOCTYPE html>',
        '<html>',
        '<head>',
        '<meta charset="utf-8" />',
        '<style>',
        '*{margin:0;padding:0;box-sizing:border-box;}',
        backgroundStyle,
        safeCss,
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

const adjustPdfMargins = async (pdfBuffer, marginRight, marginLeft) => {
    marginRight = marginRight || 0;
    marginLeft = marginLeft || 0;

    const pdfDoc = await PDFDocument.load(pdfBuffer);
    const pages = pdfDoc.getPages();

    for (const page of pages) {
        const { width, height } = page.getSize();
        const newWidth = width - marginLeft - marginRight;
        const scaleFactor = newWidth / width;

        if (newWidth <= 0) {
            throw new Error("Margins are too large for the page width!");
        }

        page.scaleContent(scaleFactor, scaleFactor);
        const translateX = marginLeft;
        const translateY = (height - height * scaleFactor) / 2;
        page.translateContent(translateX, translateY);
    }

    return pdfDoc.save();
};

const offlinePdfGeneratorController = async (params) => {
    let {
        pdfformat, layerone, showInvest, BoldRow, HLinred, HighLow, RowSpacing,
        selectedFontSize, selectedFontFamily, hideCategories, hideTableHeadings, reportId, htmlContent,
        cssContent, header, footer, backgroundImageUrl, disableBackgroundImage, checkBox, headermargin, footermargin, marginRight,
        marginLeft, investigationmargin, LeftsignPd, Rightsignpd, res
    } = params || {};

    const rawInvestigationMargin = investigationmargin;
    investigationmargin = parseNumericValue(investigationmargin, 40) + 20;
    const format3 = pdfformat === "reportFormat3";
    const cmToPx = (cm) => cm * 37.795;

    let headermarginPx = 0;
    let footermarginPx = 0;
    let marginRightPx = 0;
    let marginLeftPx = 0;

    if (marginRight || marginLeft) {
        marginRightPx = cmToPx(parseNumericValue(marginRight, 0));
        marginLeftPx = cmToPx(parseNumericValue(marginLeft, 0));
    }

    headermarginPx = cmToPx(parseNumericValue(headermargin, 2.8));
    footermarginPx = cmToPx(parseNumericValue(footermargin, 1));

    const rawBg = backgroundImageUrl ||
        params?.backgroundImage ||
        params?.bgImage ||
        params?.backgroundImg ||
        params?.imageUrl ||
        params?.templateImage ||
        params?.template ||
        params?.fileInputLab ||
        params?.background ||
        "";
    const cleanBgUrl = String(rawBg || "").trim().replace(/[\r\n\s]+/g, "");

    const explicitWithLetterhead = Boolean(params?.withLetterhead);
    const shouldDisableBackground = !explicitWithLetterhead && Boolean(disableBackgroundImage || checkBox);
    const effectiveBgUrl = shouldDisableBackground ? "" : cleanBgUrl;

    // Log the effective background URL details so failures are easy to diagnose.
    console.log('[offline-pdf] Starting PDF generation', {
        reportId,
        pdfformat,
        shouldDisableBackground,
        effectiveBgUrlType: !effectiveBgUrl ? 'none'
            : effectiveBgUrl.startsWith('data:') ? `data-url(len=${effectiveBgUrl.length})`
            : effectiveBgUrl.startsWith('http') ? `remote-url(${effectiveBgUrl.slice(0, 80)})`
            : `local-path(${effectiveBgUrl.slice(0, 80)})`,
        effectiveBgUrlLength: effectiveBgUrl?.length ?? 0,
    });

    try {
        const hasExplicitPrefs = Boolean(params?.hasUserSavedPrintSettings);
        if (pdfformat === "reportFormat5") {
            const format5Buffer = await generateFormat5PdfBuffer({
                htmlContent,
                cssContent,
                header,
                footer,
                backgroundImageUrl: effectiveBgUrl,
                disableBackgroundImage,
                checkBox,
                headermargin,
                footermargin,
                marginRight,
                marginLeft,
                investigationmargin: rawInvestigationMargin,
                LeftsignPd,
                Rightsignpd,
                selectedFontSize: selectedFontSize ?? 10.5,
                selectedFontFamily,
                RowSpacing: RowSpacing ?? 1,
                HighLow: hasExplicitPrefs && HighLow !== undefined ? HighLow : (HighLow ?? true),
                HLinred: hasExplicitPrefs && HLinred !== undefined ? HLinred : true,
                BoldRow: hasExplicitPrefs && BoldRow !== undefined ? BoldRow : true,
                showInvest,
                hideCategories,
                hideTableHeadings,
                layerone,
                showlab: params?.showlab,
                showdoctorfirst: params?.showdoctorfirst,
                showdoctorsecond: params?.showdoctorsecond,
                fileInputLab: params?.fileInputLab,
                fileInputDoctorleft: params?.fileInputDoctorleft,
                fileInputDoctorright: params?.fileInputDoctorright,
                fileInputLabtext: params?.fileInputLabtext,
                fileInputDoctorlefttext: params?.fileInputDoctorlefttext,
                fileInputDoctorrighttext: params?.fileInputDoctorrighttext,
                signatureLayout: params?.signatureLayout || null,
            }, {
                launchPdfBrowser,
                addBackgroundToPdf: effectiveBgUrl ? addBackgroundToPdf : null,
            });

            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', 'attachment; filename="offline_report.pdf"');
            res.setHeader('Content-Length', format5Buffer.length);
            res.end(format5Buffer);
            return;
        }

        if (isReportFormat0({ pdfformat, format3, header, htmlContent, cssContent })) {
            const format0Buffer = await generateFormat0PdfBuffer({
                htmlContent,
                cssContent,
                header,
                footer,
                selectedFontSize: selectedFontSize ?? 11.5,
                selectedFontFamily,
                RowSpacing: RowSpacing ?? 6,
                HighLow: HighLow ?? true,
                HLinred: HLinred ?? true,
                BoldRow: BoldRow ?? true,
                showInvest,
                hideCategories,
                hideTableHeadings,
                headermargin,
                footermarginPx,
                marginLeftPx,
                marginRightPx,
                layerone,
                signatureLayout: params?.signatureLayout || null,
                showlab: params?.showlab,
                showdoctorfirst: params?.showdoctorfirst,
                showdoctorsecond: params?.showdoctorsecond,
            }, {
                launchPdfBrowser,
                addBackgroundToPdf: effectiveBgUrl ? addBackgroundToPdf : null,
                backgroundImageUrl: effectiveBgUrl,
            });

            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', 'attachment; filename="offline_report.pdf"');
            res.setHeader('Content-Length', format0Buffer.length);
            res.end(format0Buffer);
            return;
        }

        const browser = await launchPdfBrowser();
        const page = await browser.newPage();
        let cleanupPageContent = async () => { };

        try {
            const useFormat1Engine = isReportFormat1({
                pdfformat,
                format3,
                header,
                htmlContent,
                cssContent,
            });

            let pdfBuffer;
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
                    HighLow: HighLow ?? true,
                    HLinred: HLinred ?? true,
                    BoldRow: BoldRow ?? true,
                    hideCategories,
                    hideTableHeadings,
                    headermargin,
                    footermarginPx,
                    LeftsignPd,
                    Rightsignpd,
                    showInvest: (!params?.showInvestExplicit && params?.offlineReportId) ? true : (showInvest ?? true),
                    layerone,
                    omitBackground: Boolean(effectiveBgUrl),
                    signatureLayout: params?.signatureLayout || null,
                    showlab: params?.showlab,
                    showdoctorfirst: params?.showdoctorfirst,
                    showdoctorsecond: params?.showdoctorsecond,
                });
            } else {
                // When a background image will be applied by pdf-lib, we render the
                // Puppeteer page with a fully transparent background so that the
                // pdf-lib background layer can show through underneath the content.
                // We always pass an empty backgroundImageUrl to buildPdfBodyDocument
                // so CSS never sets a background-image (which would conflict).
                const contentWithCssAndImage = buildPdfBodyDocument({
                    cssContent,
                    htmlContent,
                    header,
                    selectedFontSize,
                    selectedFontFamily,
                    RowSpacing,
                    HighLow: HighLow ?? true,
                    HLinred: HLinred ?? true,
                    BoldRow: BoldRow ?? true,
                    hideCategories,
                    hideTableHeadings,
                    backgroundImageUrl: '', // always empty — pdf-lib handles the bg
                    disableBackgroundImage: true, // prevent CSS bg
                    checkBox,
                });

                cleanupPageContent = await renderOfflineHtmlOnPage(page, contentWithCssAndImage);
                console.log('[offline-pdf] HTML rendered into Puppeteer page.');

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
                    signatureLayout: params?.signatureLayout || null,
                    showlab: params?.showlab,
                    showdoctorfirst: params?.showdoctorfirst,
                    showdoctorsecond: params?.showdoctorsecond,
                });
                const normalizedOfflineSig = normalizeSignatureLayout(params?.signatureLayout);
                const hasCustomOfflineSigOrFooter = Boolean(normalizedOfflineSig.isCustom || normalizedOfflineSig.footer?.isCustom);
                const offlineFooterBottomPx = hasCustomOfflineSigOrFooter
                    ? Math.max(80, computeSignatureStageHeightPx(normalizedOfflineSig, {
                        lab: params?.showlab !== false,
                        doc1: params?.showdoctorfirst !== false,
                        doc2: params?.showdoctorsecond !== false,
                    }) + footermarginPx + 24)
                    : Math.max(130, 88 + footermarginPx);

                // omitBackground: true makes Puppeteer produce a PDF with a
                // transparent page background instead of the default white fill.
                // This is the key fix — without it, the white background painted by
                // Chromium covers the image drawn by pdf-lib below the content layer.
                const pdfOptions = {
                    format: 'A4',
                    printBackground: true,
                    omitBackground: Boolean(effectiveBgUrl), // transparent when bg image present
                    displayHeaderFooter: true,
                    headerTemplate: offlineHeaderTemplate,
                    footerTemplate: offlineFooterTemplate,
                    margin: {
                        top: `${headermarginPx + (format3 ? ((investigationmargin * 1.10) + (layerone ? (investigationmargin < 110 ? 75 : 15) : (investigationmargin < 160 ? 55 : 0))) : ((investigationmargin * 0.90) + (layerone ? 10 : 0)))}px`,
                        bottom: `${offlineFooterBottomPx}px`,
                        left: '10px',
                        right: '10px',
                    },
                };

                console.log('[offline-pdf] Calling page.pdf() with omitBackground =', pdfOptions.omitBackground);
                pdfBuffer = await page.pdf(pdfOptions);
            }
            console.log('[offline-pdf] page.pdf() complete. Buffer size:', pdfBuffer?.length ?? 0);

            let finalPdfBuffer;
            if (effectiveBgUrl) {
                console.log('[offline-pdf] Applying background image via pdf-lib...');
                finalPdfBuffer = await addBackgroundToPdf(pdfBuffer, effectiveBgUrl);
                if (!finalPdfBuffer) {
                    console.error('[offline-pdf] addBackgroundToPdf returned null — falling back to original PDF without background.');
                    finalPdfBuffer = pdfBuffer;
                } else {
                    console.log('[offline-pdf] Background applied successfully. Final buffer size:', finalPdfBuffer.length);
                }
            } else {
                console.log('[offline-pdf] No background image — using raw Puppeteer PDF.');
                finalPdfBuffer = pdfBuffer;
            }

            const finalpdfbufferwithmargin = await adjustPdfMargins(finalPdfBuffer, marginRightPx, marginLeftPx);
            console.log('[offline-pdf] Margin adjustment complete. Sending response.');

            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', 'attachment; filename="offline_report.pdf"');
            res.setHeader('Content-Length', finalpdfbufferwithmargin.length);
            res.end(finalpdfbufferwithmargin);
        } finally {
            await cleanupPageContent().catch(() => { });
            await browser.close().catch(() => { });
        }
    } catch (error) {
        console.error('[offline-pdf] Error generating offline PDF:', {
            message: error?.message || String(error),
            stack: error?.stack || '',
            reportId,
        });
        res.status(500).send('Error generating offline PDF');
    }
};

export { offlinePdfGeneratorController };

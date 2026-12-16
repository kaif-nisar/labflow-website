(async function () {
    const bootStartedAt = Date.now();
    const MIN_SKELETON_VISIBLE_MS = 150;
    const bootLoaderEl = document.getElementById('pageBootLoader');
    const bootShellEl = bootLoaderEl?.querySelector('.page-boot-shell');
    const pageRootEl = document.getElementById('reportFormat1Root') || document.body;
    const reportContainerEl = document.getElementById('container');
    const signOffEl = document.querySelector('.signed-off-div');
    const actionBarEl = document.querySelector('.download-pdf-div');
    let isBootPhase = true;
    let cachedPanelMethodHelpers = null;

    // Declared up front on purpose: the boot sequence awaits signoffdivfunction(), which for
    // 1-layer labs immediately runs persistSignoff → collectPdfPayload → countLines. Anything
    // those read must already be initialised (a later `const` would throw a TDZ ReferenceError).
    const compactPdfSpacingCss = `
        .report-details { margin-bottom: 8px !important; }
        .section { margin-bottom: 10px !important; }
        .headings { gap: 0 !important; margin-bottom: 0 !important; }
    `;
    const RF1_DESKTOP_HEADER_WIDTH_PX = 892; // .container-format1 max-width 960 - 2 × 34px padding

    function fetchWithTopLoaderControl(input, init = {}, { silent = false } = {}) {
        return fetch(input, silent ? { ...init, __topLoaderSilent: true } : init);
    }

    function parseStoredCheckboxFlag(value) {
        if (typeof value === "boolean") return value;
        if (typeof value === "number") return value === 1;
        if (typeof value === "string") {
            const normalizedValue = value.trim().toLowerCase();
            if (["true", "1", "yes", "on"].includes(normalizedValue)) return true;
            if (["false", "0", "no", "off", ""].includes(normalizedValue)) return false;
        }
        return Boolean(value);
    }

    function normalizeLookupPart(value) {
        return String(value || "")
            .replace(/\s+/g, " ")
            .trim()
            .toLowerCase();
    }

    function buildMethodInstrumentLookupKey(categoryName, titleName, testName) {
        return [
            normalizeLookupPart(categoryName),
            normalizeLookupPart(titleName),
            normalizeLookupPart(testName),
        ].join("::");
    }

    // Row padding scale — keep in sync with computeFormat1RowPadY() in src/utils/pdfFormat1Helpers.js
    function computeRf1RowPadY(rowSpacingValue) {
        const parsed = Number.parseFloat(rowSpacingValue);
        const units = Number.isFinite(parsed) ? parsed : 7;
        if (units <= 0) return 1.5;
        if (units <= 5) return Number((2 + (units - 1) * 0.85).toFixed(2));
        return Number(Math.max(2.4, Math.min(7, units / 2.4)).toFixed(2));
    }

    // Centres each table's "Biological Ref. Interval" content as one block while every
    // line keeps a common left edge (same as alignFormat1ReferenceColumns on the server).
    // Self-contained on purpose: it is also injected into the browser-print window.
    function rf1AlignReferenceColumnsIn(root) {
        const doc = root.ownerDocument || root;
        const view = doc.defaultView || window;
        const tables = Array.from(root.querySelectorAll('table.test-table'));
        tables.forEach((table) => {
            table.style.removeProperty('--rf1-ref-pad');
            table.style.removeProperty('--rf1-val-w');
        });

        // H/L chips on one vertical line across the report: each result slot takes the
        // width of the widest *flagged* value (capped so the chip always fits the column).
        const flagged = Array.from(root.querySelectorAll('table.test-table tbody td.high-low'))
            .map((cell) => {
                const marker = cell.querySelector('.HL .high-low-marker');
                const value = cell.querySelector('.rf1-result-wrap .result-value');
                if (!marker || !value || !marker.textContent.trim()) return null;
                if (view.getComputedStyle(cell).display !== 'table-cell') return null; // phone card layout
                if (view.getComputedStyle(marker).display === 'none') return null;
                return { cell, value, marker };
            })
            .filter(Boolean);
        if (flagged.length) {
            const widestValue = Math.ceil(Math.max(...flagged.map((item) => item.value.getBoundingClientRect().width)));
            const sampleStyle = view.getComputedStyle(flagged[0].cell);
            const cellInner = flagged[0].cell.getBoundingClientRect().width
                - (Number.parseFloat(sampleStyle.paddingLeft) || 0)
                - (Number.parseFloat(sampleStyle.paddingRight) || 0);
            const chipRoom = Math.ceil(Math.max(...flagged.map((item) => item.marker.getBoundingClientRect().width))) + 6;
            const slot = Math.min(widestValue, Math.floor(cellInner - chipRoom));
            if (slot > 0) tables.forEach((table) => table.style.setProperty('--rf1-val-w', `${slot}px`));
        }

        tables.forEach((table) => {
            const cell = table.querySelector('tbody td.reference-cell');
            const spans = Array.from(table.querySelectorAll('tbody td.reference-cell > .rf1-ref-text'));
            if (!cell || !spans.length) return;
            const cellStyle = view.getComputedStyle(cell);
            if (cellStyle.display !== 'table-cell') return; // phone card layout
            const gutter = Number.parseFloat(cellStyle.paddingRight) || 8;
            const colWidth = cell.getBoundingClientRect().width;
            const widest = Math.ceil(Math.max(...spans.map((span) => span.getBoundingClientRect().width))) + 1;
            const pad = Math.floor((colWidth - widest) / 2);
            if (colWidth > 0 && pad > gutter && pad + widest + gutter <= colWidth) {
                table.style.setProperty('--rf1-ref-pad', `${pad}px`);
            }
        });
    }

    function alignRf1ReferenceColumns() {
        const tablesRoot = document.getElementById('tables-container');
        if (tablesRoot) rf1AlignReferenceColumnsIn(tablesRoot);
    }

    // Format 1 result-row look (mirrors the server PDF engine): no row fill or side stripe
    // on abnormal results — bold value in the clinical colour plus a compact H/L chip.
    // Layered over the shared legacy styles from reportAction.shared.js (other formats keep theirs).
    function buildRf1ResultRowCss({ HLinred = true, BoldRow = true, HighLow = true } = {}, scope = '.container2', chipFont = 'max(7.5px, calc(var(--rf1-body-font-size, 13px) - 3.5px))') {
        const T = `${scope} table.test-table tbody`;
        const rows = (suffix) => `${T} tr.abnormal-result-row${suffix}, ${T} tr.BoldRow${suffix}`;
        const abnWeight = BoldRow ? 700 : 400;
        return `
            ${T} tr > td:nth-child(2), ${T} td.is-first-visible-col { border-left: 0 !important; padding-left: 10px !important; }
            ${T} tr > td.parameter-name-cell { padding-left: 22px !important; }
            ${rows(' td:not(.wrong)')}, ${rows(' td:not(.wrong) *')} { background-color: transparent !important; color: #0f172a !important; font-weight: ${BoldRow ? 500 : 400} !important; }
            ${rows(' td.wrong')} { background-color: transparent !important; }
            ${T} tr td.wrong i { font-weight: 900 !important; color: #94a3b8 !important; }
            ${rows(' > td:nth-child(2)')}, ${rows(' > td:nth-child(2) *')} { font-weight: ${abnWeight} !important; }
            ${rows(' td.high-low .result-value')} { color: ${HLinred ? '#c0262d' : '#0f172a'} !important; font-weight: ${abnWeight} !important; }
            ${T} tr td.high-low .HL .high-low-marker {
                display: ${HighLow ? 'inline-block' : 'none'} !important;
                height: auto !important;
                min-width: 0 !important;
                margin: 0 !important;
                padding: 2px 3.5px 1.5px !important;
                border: 0 !important;
                border-radius: 2.5px !important;
                background-color: ${HLinred ? '#fde8e8' : '#e8edf4'} !important;
                color: ${HLinred ? '#b42318' : '#1e293b'} !important;
                font-size: ${chipFont} !important;
                font-weight: 800 !important;
                line-height: 1 !important;
                letter-spacing: 0.03em !important;
                vertical-align: middle !important;
            }
            ${T} tr td.high-low .HL .high-low-marker:empty { display: none !important; }
        `;
    }

    function applyRf1ResultRowStyles(prefs = {}) {
        let styleEl = document.getElementById('rf1ResultRowStyles');
        if (!styleEl) {
            styleEl = document.createElement('style');
            styleEl.id = 'rf1ResultRowStyles';
            (pageRootEl || document.body).appendChild(styleEl);
        }
        styleEl.textContent = buildRf1ResultRowCss({
            HLinred: prefs.HLinred !== false,
            BoldRow: prefs.BoldRow !== false,
            HighLow: prefs.HighLow !== false,
        }, '#reportFormat1Root .container2');
    }

    applyRf1ResultRowStyles();
    let rf1RefAlignTimer = null;
    window.addEventListener('resize', () => {
        clearTimeout(rf1RefAlignTimer);
        rf1RefAlignTimer = setTimeout(alignRf1ReferenceColumns, 150);
    });
    document.fonts?.ready?.then(() => alignRf1ReferenceColumns()).catch(() => {});

    async function ensureReportActionHelpersLoaded() {
        if (window.ReportActionHelpers) {
            return window.ReportActionHelpers;
        }

        if (typeof window.loadScript === 'function') {
            await window.loadScript(`pages/pages/reportAction.shared.js?t=${Date.now()}`);
            return window.ReportActionHelpers || {};
        }

        const existingScript = document.querySelector('script[data-report-action-helper="true"]');
        if (existingScript) {
            await new Promise((resolve, reject) => {
                existingScript.addEventListener('load', resolve, { once: true });
                existingScript.addEventListener('error', reject, { once: true });
                setTimeout(resolve, 1500);
            });
            return window.ReportActionHelpers || {};
        }

        await new Promise((resolve, reject) => {
            const script = document.createElement('script');
            script.src = `pages/pages/reportAction.shared.js?t=${Date.now()}`;
            script.async = false;
            script.dataset.reportActionHelper = 'true';
            script.onload = resolve;
            script.onerror = () => reject(new Error('reportAction.shared.js could not be loaded'));
            document.body.appendChild(script);
        });

        return window.ReportActionHelpers || {};
    }

    function syncBootLoaderLayout() {
        const container = document.getElementById('container');
        if (!bootLoaderEl || !bootShellEl || !container || !pageRootEl) return;
        const rootRect = pageRootEl.getBoundingClientRect();
        const rect = container.getBoundingClientRect();
        const topOffset = Math.max(0, Math.round(rect.top - rootRect.top));
        bootLoaderEl.style.paddingTop = `${topOffset}px`;
        bootLoaderEl.style.height = `${Math.max(pageRootEl.clientHeight, window.innerHeight)}px`;
        bootShellEl.style.width = `${Math.round(rect.width)}px`;
    }

    function setPageVisible(isVisible) {
        const visibility = isVisible ? 'visible' : 'hidden';
        if (reportContainerEl) reportContainerEl.style.visibility = visibility;
        if (signOffEl) signOffEl.style.visibility = visibility;
        if (actionBarEl) actionBarEl.style.visibility = visibility;
        if (pageRootEl) pageRootEl.style.overflow = isVisible ? '' : 'hidden';
    }

    setPageVisible(false);
    if (bootLoaderEl) {
        bootLoaderEl.style.display = 'flex';
        bootLoaderEl.classList.remove('is-hiding');
    }
    syncBootLoaderLayout();
    window.addEventListener('resize', syncBootLoaderLayout);

    async function waitForVisualReady() {
        const waitForCriticalImagesBootstrap = async () => {
            const imgs = document.querySelectorAll('#qrimg, #barcodeImage');
            await Promise.all(Array.from(imgs).map((img) => new Promise((resolve) => {
                if (!img || !img.src || (img.complete && img.naturalWidth > 0)) return resolve();
                const done = () => resolve();
                const timer = setTimeout(done, 1200);
                img.addEventListener('load', () => { clearTimeout(timer); done(); }, { once: true });
                img.addEventListener('error', () => { clearTimeout(timer); done(); }, { once: true });
            })));
        };

        if (document.fonts?.ready) {
            try {
                await Promise.race([
                    document.fonts.ready,
                    new Promise((resolve) => setTimeout(resolve, 350))
                ]);
            } catch (e) { /* ignore */ }
        }
        await waitForCriticalImagesBootstrap();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }

    function markPageReady() {
        const elapsed = Date.now() - bootStartedAt;
        const waitMs = Math.max(0, MIN_SKELETON_VISIBLE_MS - elapsed);
        setTimeout(() => {
            setPageVisible(true);
            isBootPhase = false;
            const bootLoader = document.getElementById('pageBootLoader');
            if (bootLoader) {
                bootLoader.classList.add('is-hiding');
                setTimeout(() => { bootLoader.style.display = 'none'; }, 240);
            }
            window.removeEventListener('resize', syncBootLoaderLayout);
        }, waitMs);
    }

    function markPageFailed(error) {
        console.error('Report bootstrap failed:', error);
        const bootLoader = document.getElementById('pageBootLoader');
        if (bootLoader) {
            const label = bootLoader.querySelector('.page-boot-text');
            if (label) label.textContent = 'Failed to load report';
        }
        setTimeout(() => markPageReady(), 1200);
    }

    try {
        await ensureReportActionHelpersLoaded();
        // Bottom action dock: on screen at every width, over the report column.
        window.ReportActionHelpers?.mountReportActionDock?.({
            dock: actionBarEl,
            column: pageRootEl,
            reserveOn: pageRootEl,
        });
    // ─── 1. URL PARAMS ───────────────────────────────────────────────────────
    const urlParams = new URLSearchParams(window.location.search);
    let value1 = urlParams.get('value1');

    // ─── 2. PARALLEL INITIAL FETCHES ─────────────────────────────────────────
    const [rawReport] = await Promise.all([
        fetchreport(),
        window.ReportActionHelpers?.loadClinicalRangeEvaluator?.(),
    ]);
    if (rawReport?.walletHold && !rawReport?._id) {
        // Held for this account (negative booking wallet): no report, only the reason.
        if (reportContainerEl) {
            const holdBox = document.createElement('div');
            holdBox.style.cssText = 'padding:32px 24px;text-align:center;color:#7f1d1d;font-size:15px;line-height:1.6;';
            holdBox.textContent = 'This report is on hold and is not shown here: the wallet balance of the account that booked it is negative. Details are in the notice above.';
            reportContainerEl.replaceChildren(holdBox);
        }
        window.LabFlowReportHold?.applyToPage(rawReport.walletHold, reportContainerEl);
        markPageReady();
        return;
    }
    if (rawReport?.walletHold) {
        // The lab still sees a held report (results, sign-off), but every
        // download / print / share control is blocked and the reason is shown.
        window.LabFlowReportHold?.applyToPage(rawReport.walletHold, reportContainerEl);
    }
    let rawBarcodeTestsPayload = null;
    const [bookingTestMetaPromise, bookingData, selectiveCtx] = await Promise.all([
        fetchBookingTestMeta(rawReport?.bookingId),
        fetchBookingDetailsSafe(rawReport?.bookingId),
        window.ReportActionHelpers?.resolveInitialSelectiveReport
            ? window.ReportActionHelpers.resolveInitialSelectiveReport(rawReport, rawReport?.bookingId)
            : Promise.resolve({ fullReport: rawReport, activeReport: rawReport, initialManifest: null, barcodeMeta: null, isSelective: false }),
    ]);
    const fullReport = selectiveCtx?.fullReport || rawReport;
    let report = selectiveCtx?.activeReport || rawReport;

    value1 = report._id;
    let activePrintPrefs = null;
    function applyFormat1PrintPreferences(prefs) {
        if (!prefs || !pageRootEl) return;
        activePrintPrefs = prefs;
        if (prefs.selectedFontFamily) {
            pageRootEl.style.setProperty('--rf1-font-family', `"${prefs.selectedFontFamily}", "Segoe UI", Arial, sans-serif`);
        }
        if (prefs.hasUserSavedPrintSettings && Number.isFinite(Number(prefs.selectedFontSize))) {
            const safeBodyFont = Math.max(8, Math.min(20, Number(prefs.selectedFontSize)));
            pageRootEl.style.setProperty('--rf1-body-font-size', `${safeBodyFont}px`);
        }
        if (prefs.hasUserSavedPrintSettings && Number.isFinite(Number(prefs.RowSpacing))) {
            pageRootEl.style.setProperty('--rf1-row-pad-y', `${computeRf1RowPadY(prefs.RowSpacing)}px`);
        }
        applyRf1ResultRowStyles(prefs);
        const investRow = document.getElementById('investDiv');
        if (investRow) {
            const shouldShowInvest = prefs.showInvestExplicit
                ? (prefs.showInvest !== false)
                : true;
            // Shown → let the stylesheet decide (it is a row of the patient-details grid)
            investRow.style.display = shouldShowInvest ? '' : 'none';
        }
        document.querySelectorAll('.headings .category-heading').forEach((el) => {
            el.style.display = prefs.hideCategories ? 'none' : '';
        });
        document.querySelectorAll('table.test-table thead, .headings .table-heading').forEach((el) => {
            el.style.display = prefs.hideTableHeadings ? 'none' : '';
        });
        const effSigLayout = activeSignatureLayout || prefs?.signatureLayout || null;
        const footerStageEl = document.querySelector('.signed-off-div2');
        const footerOuterEl = document.querySelector('.signed-off-div');
        if (footerOuterEl && effSigLayout?.footer?.isCustom && effSigLayout.footer.heightPx < 82) {
            footerOuterEl.style.paddingTop = '6px';
            footerOuterEl.style.paddingBottom = '6px';
        }
        if (footerStageEl && effSigLayout && window.ReportActionHelpers?.applySignatureLayoutToFooterContainer) {
            const safeBodyPx = Number(prefs?.selectedFontSize) || 12;
            window.ReportActionHelpers.applySignatureLayoutToFooterContainer(footerStageEl, effSigLayout, {
                baseFontSizePx: Math.max(8.5, safeBodyPx - 1),
                visibility: {
                    lab: Boolean(reportformatlabsign),
                    doc1: Boolean(reportformatfirstdoctorsign),
                    doc2: Boolean(reportformatseconddoctorsign),
                },
            });
        }
        alignRf1ReferenceColumns();
    }
    const legacyPrefsPromise = window.ReportActionHelpers?.fetchAndApplyLegacyPrintSettings?.(value1)
        ?.then((prefs) => {
            applyFormat1PrintPreferences(prefs);
            return prefs;
        })
        ?.catch(() => null);
    const baseUrl = `${BASE_URL}/pages/pages/download_reports.html`;
    let backgroundImageUrl = null;
    const templateImagePromise = fetchTemplateImages()
        .then((url) => {
            backgroundImageUrl = url || null;
            return backgroundImageUrl;
        })
        .catch(() => null);

    localStorage.setItem('myKey', value1);
    localStorage.setItem('bookingId', report.bookingId);
    localStorage.setItem('pdfformat', user.pdfFormat);

    const urlWithParam = `${baseUrl}?value=${encodeURIComponent(value1)}&id=${encodeURIComponent(user.tenantId._id)}`;

    let reportformatlabsign = false;
    let activeSignatureLayout = null;
    let cachedSigLayoutEngine = null;
    let reportformatfirstdoctorsign = false;
    let reportformatseconddoctorsign = false;
    let prewarmInFlight = false;
    let prefetchedViewBlob = null;
    let prefetchedViewBlobUrl = null;
    let prefetchedPayloadKey = "";
    let prewarmWithLetterheadInFlight = false;
    let prefetchedWithLetterheadBlob = null;
    let prefetchedWithLetterheadBlobUrl = null;
    let prefetchedWithLetterheadKey = "";
    let activeSendPdfBlobUrl = null;
    let activeSendPdfBlob = null;
    let doctorsSignCache = null;
    let renderTask = Promise.resolve();
    let qrTask = Promise.resolve();
    let barcodeTask = Promise.resolve();
    const reportActionHelpers = window.ReportActionHelpers || {};
    const viewPdfButton = document.getElementById('viewPDF');
    const downloadPdfButton = document.getElementById('downloadPDF');
    const emailReportButton = document.getElementById('sendReport');
    const printReportButton = document.getElementById('BrowserPrint');
    const emailStatusMessage = document.getElementById('emailStatusMessage');
    const actionFeedbackMessage = document.getElementById('actionFeedbackMessage');

    const normalizeActionCounters = (counters) =>
        reportActionHelpers.normalizeCounters ? reportActionHelpers.normalizeCounters(counters) : (counters || {});

    const normalizeActionHistory = (history) =>
        reportActionHelpers.normalizeActionHistory ? reportActionHelpers.normalizeActionHistory(history) : (history || {});

    const ACTION_STATS_REFRESH_MS = 20000;
    let actionStatsIntervalId = null;
    let actionStatsSyncInFlight = false;
    let unsubscribeActionUpdates = null;

    function syncActionButtons(actionState = {}) {
        const mergedActionState = reportActionHelpers.mergeQueuedActionStats
            ? reportActionHelpers.mergeQueuedActionStats({
                reportId: value1,
                bookingId: report.bookingId,
                actionCounters: actionState?.actionCounters ?? actionState ?? report.actionCounters,
                actionHistory: actionState?.actionHistory ?? report.actionHistory,
            })
            : {
                actionCounters: actionState?.actionCounters ?? actionState ?? report.actionCounters,
                actionHistory: actionState?.actionHistory ?? report.actionHistory,
            };

        report.actionCounters = normalizeActionCounters(mergedActionState.actionCounters);
        report.actionHistory = normalizeActionHistory(mergedActionState.actionHistory);
        if (reportActionHelpers.applyActionCounts) {
            reportActionHelpers.applyActionCounts({
                viewButton: viewPdfButton,
                downloadButton: downloadPdfButton,
                emailButton: emailReportButton,
                printButton: printReportButton,
                counters: report.actionCounters,
                actionHistory: report.actionHistory
            });
        }
        [viewPdfButton, downloadPdfButton, emailReportButton, printReportButton].forEach((button) => {
            const labelNode = button?.querySelector('span');
            if (button && labelNode) {
                button.dataset.syncedLabel = labelNode.textContent;
            }
        });
    }

    function setEmailStatus(message = "", type = "info") {
        if (reportActionHelpers.setStatus) {
            reportActionHelpers.setStatus(emailStatusMessage, message, type);
        }
    }

    async function refreshActionStats({ silent = true } = {}) {
        if (!reportActionHelpers.fetchActionStats || actionStatsSyncInFlight) return null;

        actionStatsSyncInFlight = true;
        try {
            const latestStats = await reportActionHelpers.fetchActionStats({
                reportId: value1,
                bookingId: report.bookingId,
            });
            syncActionButtons(latestStats);
            return latestStats;
        } catch (error) {
            if (!silent) {
                console.warn('Unable to refresh action stats:', error);
            }
            return null;
        } finally {
            actionStatsSyncInFlight = false;
        }
    }

    async function flushPendingActionStats() {
        if (!reportActionHelpers.flushPendingActions) return [];

        return reportActionHelpers.flushPendingActions({
            reportId: value1,
            bookingId: report.bookingId,
            onSynced: syncActionButtons,
        });
    }

    function bootstrapActionSync() {
        if (reportActionHelpers.subscribeToActionUpdates) {
            unsubscribeActionUpdates = reportActionHelpers.subscribeToActionUpdates((payload) => {
                const sameReport = payload?.reportId && String(payload.reportId) === String(value1);
                const sameBooking = payload?.bookingId && String(payload.bookingId) === String(report.bookingId);
                if (!sameReport && !sameBooking) return;
                syncActionButtons(payload);
            });
        }

        const syncNow = async () => {
            await flushPendingActionStats();
            await refreshActionStats();
        };

        syncNow();

        if (!actionStatsIntervalId) {
            actionStatsIntervalId = window.setInterval(() => {
                if (document.hidden) return;
                syncNow();
            }, ACTION_STATS_REFRESH_MS);
        }

        window.addEventListener('focus', syncNow);
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden) {
                syncNow();
            }
        });
    }

    let actionFeedbackTimer = null;

    function setActionFeedback(message = "", type = "info", options = {}) {
        if (!actionFeedbackMessage) return;

        const { autoHideMs = type === 'error' ? 4200 : 2600 } = options;
        if (actionFeedbackTimer) {
            clearTimeout(actionFeedbackTimer);
            actionFeedbackTimer = null;
        }

        if (!message) {
            actionFeedbackMessage.textContent = "";
            actionFeedbackMessage.style.display = "none";
            delete actionFeedbackMessage.dataset.state;
            return;
        }

        actionFeedbackMessage.textContent = message;
        actionFeedbackMessage.dataset.state = type;
        actionFeedbackMessage.style.display = "block";

        if (autoHideMs > 0) {
            actionFeedbackTimer = setTimeout(() => {
                actionFeedbackMessage.textContent = "";
                actionFeedbackMessage.style.display = "none";
                delete actionFeedbackMessage.dataset.state;
                actionFeedbackTimer = null;
            }, autoHideMs);
        }
    }

    function setButtonBusy(button, isBusy, busyLabel = "") {
        if (!button) return;

        const labelNode = button.querySelector('span');
        if (!button.dataset.baseLabel) {
            button.dataset.baseLabel = labelNode ? labelNode.textContent : button.textContent;
        }

        button.disabled = Boolean(isBusy);
        button.classList.toggle('is-busy', Boolean(isBusy));
        button.setAttribute('aria-busy', isBusy ? 'true' : 'false');

        if (isBusy && busyLabel) {
            if (labelNode) labelNode.textContent = busyLabel;
            else button.textContent = busyLabel;
            return;
        }

        if (!isBusy) {
            const refreshedLabel = button.dataset.syncedLabel || button.dataset.baseLabel;
            if (refreshedLabel) {
                if (labelNode) labelNode.textContent = refreshedLabel;
                else button.textContent = refreshedLabel;
            }
        }
    }

    async function trackSuccessfulAction(action) {
        if (!reportActionHelpers.trackAction) return null;
        try {
            const clientActionId = reportActionHelpers.createActionRequestId
                ? reportActionHelpers.createActionRequestId(action)
                : `${action}-${Date.now()}`;
            const tracked = await reportActionHelpers.trackAction({
                reportId: value1,
                bookingId: report.bookingId,
                action,
                clientActionId,
                currentCounters: report.actionCounters,
                currentHistory: report.actionHistory,
            });

            if (tracked?.actionCounters || tracked?.actionHistory) {
                syncActionButtons(tracked);
            }

            if (tracked?.queued) {
                setActionFeedback(
                    tracked?.message || 'Action saved locally. Count will sync automatically.',
                    'info',
                    { autoHideMs: 3600 }
                );
            }
            return tracked;
        } catch (error) {
            console.warn(`Unable to track ${action}:`, error);
            return null;
        }
    }

    function resolveDefaultEmail() {
        if (reportActionHelpers.resolveDoctorEmail) {
            return reportActionHelpers.resolveDoctorEmail(report);
        }
        return report?.contactDefaults?.email || report?.savedDoctorEmail || "";
    }

    function resolveDefaultWhatsappNumber() {
        const storedBooking = (() => {
            try {
                return JSON.parse(localStorage.getItem('booking')) || {};
            } catch {
                return {};
            }
        })();

        const candidates = [
            report?.patientPhone,
            report?.contactDefaults?.phone,
            report?.contactDefaults?.whatsapp,
            report?.savedDoctorMeta?.phone,
            storedBooking?.patientPhone,
        ];

        return candidates.find((entry) => String(entry || "").trim()) || "";
    }

    function normalizeWhatsappNumber(value) {
        let digits = String(value || "").replace(/\D/g, "");
        if (!digits) return "";
        if (digits.length === 10) {
            digits = `91${digits}`;
        }
        return digits;
    }

    function isValidWhatsappNumber(value) {
        const digits = normalizeWhatsappNumber(value);
        return digits.length >= 11 && digits.length <= 15;
    }

    function formatShareDate(value) {
        if (!value) return "";
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return "";
        return new Intl.DateTimeFormat("en-IN", {
            day: "2-digit",
            month: "short",
            year: "numeric",
        }).format(date);
    }

    function buildWhatsappShareMessage() {
        const lines = [
            `Hello${report?.patientName ? ` ${report.patientName}` : ""},`,
            "",
            "Your lab report is ready.",
            report?.patientName ? `Patient Name: ${report.patientName}` : "",
            report?.bookingId ? `Booking ID: ${report.bookingId}` : "",
            report?.reportedOn ? `Reported On: ${formatShareDate(report.reportedOn)}` : "",
            report?.labName ? `Lab: ${report.labName}` : "",
            "",
            "Download your report securely using the link below:",
            urlWithParam,
            "",
            "Please keep this message for future reference.",
            "",
            "Regards,",
            report?.labName || "LabFlow",
        ];

        return lines.filter(Boolean).join("\n");
    }

    syncActionButtons(report);
    bootstrapActionSync();

    // ─── 3. Header + Doctor Signs parallel ───────────────────────────────────
    const doctorsSignTask = fetchdoctorsandlabsign();
    await populateHeader();

    barcodeTask = barcodegenerator();
    renderTask = renderData(report);
    syncBootLoaderLayout();
    await signoffdivfunction();
    downloadpdffunction();
    sendReport();
    hidecontent();
    markPageReady();

    reportActionHelpers.mountReportFilterDrawer?.({
        fullReport,
        initialManifest: selectiveCtx?.initialManifest || null,
        barcodeMeta: selectiveCtx?.barcodeMeta || null,
        dockEl: document.querySelector('.download-pdf-div .lf-dock-inner') || document.querySelector('.download-pdf-div'),
        onSelectionApplied: async ({ filteredReport, isSelective }) => {
            report = filteredReport;
            const investEl = document.getElementById('investigationarray') || document.querySelector('#investDiv .rf1-invest-value');
            if (investEl) {
                const resolvedInv = reportActionHelpers.resolveHeaderInvestigationsText
                    ? reportActionHelpers.resolveHeaderInvestigationsText({
                        report: filteredReport,
                        bookingData,
                        barcodeMeta: selectiveCtx?.barcodeMeta || rawBarcodeTestsPayload || null,
                    })
                    : (Array.isArray(filteredReport?.uniquetestArray)
                        ? filteredReport.uniquetestArray.join(', ')
                        : String(filteredReport?.uniquetestArray || ''));
                investEl.textContent = resolvedInv || 'Standard Evaluation';
            }
            if (prefetchedViewBlobUrl) {
                URL.revokeObjectURL(prefetchedViewBlobUrl);
                prefetchedViewBlobUrl = null;
            }
            prefetchedViewBlob = null;
            prefetchedPayloadKey = '';
            renderTask = renderData(filteredReport);
            await renderTask;
            const refreshedPrefs = await reportActionHelpers.fetchAndApplyLegacyPrintSettings?.(value1);
            applyFormat1PrintPreferences(refreshedPrefs);
            setActionFeedback(
                isSelective
                    ? 'Selected tests/panels report par apply ho gaye. Print ya Download karein.'
                    : 'Complete Full Report restore ho gayi.',
                'success'
            );
            setTimeout(() => { prewarmPdfInBackground(); }, 0);
        },
    });

    const defer = (cb) => {
        if (typeof window.requestIdleCallback === 'function') {
            window.requestIdleCallback(() => cb(), { timeout: 1200 });
        } else {
            setTimeout(cb, 0);
        }
    };

    defer(() => {
        Promise.allSettled([
            doctorsSignTask,
            qrTask,
            barcodeTask,
            waitForVisualReady(),
            convertImagesToBase64('.signed-off-div2 img')
        ]).then(() => {
            prewarmPdfInBackground();
        }).catch(() => {
            prewarmPdfInBackground();
        });
    });

    // ════════════════════════════════════════════════════════════════════════
    //  FUNCTION DEFINITIONS
    // ════════════════════════════════════════════════════════════════════════

    async function fetchdoctorsandlabsign() {
        try {
            const response = await fetchWithTopLoaderControl(`${BASE_URL}/api/v1/user/getDoctorsSign`, {}, { silent: isBootPhase });
            if (!response.ok) { console.log("doctor sign is not available"); return null; }

        const doctorsdata = await response.json();
        doctorsSignCache = doctorsdata;
        const docSigL = doctorsdata?.signatureLayout;
        const prefSigL = activePrintPrefs?.signatureLayout;
        activeSignatureLayout = (docSigL?.isCustom || docSigL?.footer?.isCustom)
            ? docSigL
            : (prefSigL || docSigL || null);
        reportformatlabsign          = doctorsdata.showlabinchargesign;
        reportformatfirstdoctorsign  = doctorsdata.showfirstdoctorsign;
        reportformatseconddoctorsign = doctorsdata.showseconddoctorsign;

        const slot = (slotKey, flag, src, text) => `
            <div class="left-sign" data-sig-slot="${slotKey}" style="display:${flag ? 'block' : 'none'}; text-align:center;">
                <div class="rf-sig-img-wrap">
                    ${src ? `<img src="${src}" width="95" height="35" loading="eager" decoding="sync"/>` : `<div class="rf-sig-spacer" style="height:35px;width:95px;"></div>`}
                </div>
                <div class="textspan">${text || ''}</div>
            </div>`;

        const signoffdiv = document.querySelector('.signed-off-div');
        if (signoffdiv && activeSignatureLayout?.footer?.isCustom && activeSignatureLayout.footer.heightPx < 82) {
            signoffdiv.style.paddingTop = '6px';
            signoffdiv.style.paddingBottom = '6px';
        }
        signoffdiv.innerHTML = '';
        const div = document.createElement('div');
        div.className = 'signed-off-div2';
        div.innerHTML = `
        ${slot('doc1', reportformatfirstdoctorsign, doctorsdata.firstdoctorsign, doctorsdata.firstdoctorsigninfo)}
        ${slot('lab', reportformatlabsign, doctorsdata.labinchargesign, doctorsdata.labinchargeinfo)}
        ${slot('doc2', reportformatseconddoctorsign, doctorsdata.seconddoctorsign, doctorsdata.seconddoctorsigninfo)}
        `;
        signoffdiv.appendChild(div);
        if (window.ReportActionHelpers?.loadSignatureLayoutEngine) {
            cachedSigLayoutEngine = await window.ReportActionHelpers.loadSignatureLayoutEngine();
        }
        const safeBodyPx = Number(activePrintPrefs?.selectedFontSize) || 12;
        await window.ReportActionHelpers?.applySignatureLayoutToFooterContainer?.(div, activeSignatureLayout, {
            baseFontSizePx: Math.max(8.5, safeBodyPx - 1),
            visibility: {
                lab: Boolean(reportformatlabsign),
                doc1: Boolean(reportformatfirstdoctorsign),
                doc2: Boolean(reportformatseconddoctorsign),
            },
        });
        return doctorsdata;
    } catch (error) {
        console.log(error.message);
        return null;
    }
}

    async function qrcodegenerator() {
        try {
            const response = await fetchWithTopLoaderControl(`/api/v1/user/generate-qr`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ link: urlWithParam }),
            }, { silent: isBootPhase });
            if (!response.ok) throw new Error('Failed to generate QR code.');
            const data = await response.json();
            const qrCodeImage = document.getElementById('qrimg');
            if (!qrCodeImage) { console.error('qrimg element not found'); return; }
            const qrSource = data?.qrCode || data?.qrcode || data?.qr || data?.image || data?.url;
            if (!qrSource) throw new Error('QR source missing in API response');

            if (qrSource.startsWith('data:')) {
                qrCodeImage.src = qrSource;
            } else if (qrSource) {
                try {
                    qrCodeImage.src = await urlToBase64(qrSource);
                } catch {
                    qrCodeImage.src = qrSource;
                }
            }
            qrCodeImage.style.display = 'block';
            qrCodeImage.loading = 'eager';
            console.log('QR set, src prefix:', qrCodeImage.src.substring(0, 30));
        } catch (error) {
            console.error('QR Error:', error);
        }
    }

    async function urlToBase64(url) {
        const absoluteUrl = new URL(url, window.location.origin).href;
        const target = new URL(absoluteUrl);
        const isSameOrigin = target.origin === window.location.origin;

        const res  = await fetchWithTopLoaderControl(absoluteUrl, {
            credentials: isSameOrigin ? 'include' : 'omit',
            mode: 'cors',
            cache: 'no-store'
        }, { silent: true });
        if (!res.ok) throw new Error('Network response was not ok');
        const blob = await res.blob();
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.readAsDataURL(blob);
            reader.onload  = () => resolve(reader.result);
            reader.onerror = reject;
        });
    }

    async function convertImagesToBase64(selector) {
        const images = document.querySelectorAll(selector);
        if (!images.length) return;
        await Promise.all(Array.from(images).map(async img => {
            if (!img.src || img.src.startsWith('data:') || img.src === '') return;
            try { img.src = await urlToBase64(img.src); } catch (e) { console.warn('img convert failed:', e); }
        }));
    }

    async function ensureImagesBase64(selectors = ['#qrimg', '#barcodeImage', '.signed-off-div2 img']) {
        if (!Array.isArray(selectors) || !selectors.length) return;
        await Promise.all(selectors.map(async (sel) => {
            const imgs = document.querySelectorAll(sel);
            await Promise.all(Array.from(imgs).map(async img => {
                if (!img.src || img.src.startsWith('data:') || img.src === '') return;
                try {
                    img.src = await urlToBase64(img.src);
                } catch (e) {
                    console.warn(`base64 convert failed for ${sel}:`, e);
                    img.src = new URL(img.src, window.location.origin).href;
                }
            }));
        }));
    }

    async function ensureCriticalCodeAssetsReady() {
        const qrCodeImage = document.getElementById('qrimg');
        const barcodeImage = document.getElementById('barcodeImage');

        const hasQrData = !!(qrCodeImage?.src && qrCodeImage.src.startsWith('data:image'));
        const hasBarcodeData = !!(barcodeImage?.src && barcodeImage.src.startsWith('data:image'));
        if (hasQrData && hasBarcodeData) return;

        await Promise.allSettled([qrTask, barcodeTask]);
        const retryTasks = [];

        if (qrCodeImage && !qrCodeImage.src) {
            qrTask = qrcodegenerator();
            retryTasks.push(qrTask);
        }
        if (barcodeImage && !barcodeImage.src) {
            barcodeTask = barcodegenerator();
            retryTasks.push(barcodeTask);
        }

        if (retryTasks.length) {
            await Promise.allSettled(retryTasks);
        }

        const codeImgs = Array.from(document.querySelectorAll('#qrimg, #barcodeImage'));
        await Promise.all(codeImgs.map((img) => waitForImageReady(img, 850)));
    }

    function waitForImageReady(img, timeoutMs = 6000) {
        if (!img || !img.src) return Promise.resolve();
        if (img.complete && img.naturalWidth > 0) return Promise.resolve();
        return new Promise((resolve) => {
            const done = () => resolve();
            const timer = setTimeout(done, timeoutMs);
            img.addEventListener('load', () => { clearTimeout(timer); done(); }, { once: true });
            img.addEventListener('error', () => { clearTimeout(timer); done(); }, { once: true });
        });
    }

    async function waitForCriticalImages() {
        const imgs = document.querySelectorAll('#qrimg, #barcodeImage, .signed-off-div2 img');
        await Promise.all(Array.from(imgs).map((img) => waitForImageReady(img)));
    }

    // ─── PDF data helper ─────────────────────────────────────────────────────
    // withBackground: true  → download PDF (background image include hogi)
    // withBackground: false → view/prewarm PDF (background hamesha null rahegi)
    // PDF + Download + prewarm flows blank background use karte hain.
    // Send/share flow background image ke saath hi rahega.
    async function collectPdfPayload(extras = {}, options = {}) {
        const { skipImagePrep = false, withBackground = true } = options;
        await renderTask;
        // The lab's saved print settings must be known before the payload is built
        // (the background pre-render used to run first and send the defaults).
        await Promise.race([
            Promise.resolve(legacyPrefsPromise),
            new Promise((resolve) => setTimeout(resolve, 8000)),
        ]);
        await ensureCriticalCodeAssetsReady();
        if (!skipImagePrep) {
            await ensureImagesBase64();
            await waitForCriticalImages();
        } else {
            await ensureImagesBase64(['.signed-off-div2 img']);
        }

        // ✅ KEY FIX: withBackground=false hone par background resolve hi mat karo
        let resolvedBackgroundImageUrl = null;
        if (withBackground) {
            resolvedBackgroundImageUrl =
                backgroundImageUrl ?? await templateImagePromise.catch(() => null);
        }

        // Settings not loaded (request failed) → send nothing: the server uses the lab's saved choice.
        const investPrefKnown = typeof activePrintPrefs?.showInvestExplicit === 'boolean';
        return {
            pdfformat:           user?.pdfFormat || 'reportFormat1',
            showlab:             reportformatlabsign,
            showdoctorfirst:     reportformatfirstdoctorsign,
            showdoctorsecond:    reportformatseconddoctorsign,
            showInvest:          investPrefKnown
                ? (activePrintPrefs.showInvestExplicit ? activePrintPrefs.showInvest !== false : true)
                : undefined,
            showInvestExplicit:  investPrefKnown ? activePrintPrefs.showInvestExplicit : undefined,
            htmlContent:         document.querySelector('.container2').outerHTML,
            cssContent:          `${document.getElementById('stying').innerHTML}\n${compactPdfSpacingCss}`,
            header:              document.querySelector('.report-details').outerHTML,
            footer:              document.querySelector('.signed-off-div').outerHTML,
            reportId:            value1,
            backgroundImageUrl:  resolvedBackgroundImageUrl,
            checkBox:            !withBackground,       // true = no background (server side flag)
            disableBackgroundImage: !withBackground,    // extra safety flag for server
            investigationmargin: countLines(),
            signatureLayout:     activeSignatureLayout || activePrintPrefs?.signatureLayout || null,
            skipCustomizationSave: Boolean(reportActionHelpers.isSelectivePrintActive?.()),
            isSelectivePrint: Boolean(reportActionHelpers.isSelectivePrintActive?.()),
            ...extras
        };
    }

    async function savePdfData(extras = {}) {
        if (reportActionHelpers.isSelectivePrintActive?.()) return;
        const response = await fetch(`/api/v1/user/adding-pdf-data`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(await collectPdfPayload(extras)),
        });
        if (!response.ok) throw new Error('data not saved');
    }

    function buildViewPayloadKey(payload) {
        return JSON.stringify({ ...payload, value1, DownloadPdf: false });
    }

    function buildReportPdfFileName() {
        const safeName = (report?.patientName || 'Patient')
            .replace(/[^a-zA-Z0-9\u0900-\u097F\s]/g, '')
            .trim()
            .replace(/\s+/g, '_');
        const safeId = (report?.bookingId || 'Report').replace(/[^a-zA-Z0-9-_]/g, '');
        return `${safeName || 'Patient'}-${safeId || 'Report'}.pdf`;
    }

    async function openPdfInDesktopShell(pdfBlob, fileName = buildReportPdfFileName()) {
        if (!window.LabFlowDesktopShell?.saveAndOpenPdf || !(pdfBlob instanceof Blob)) {
            return false;
        }

        const result = await window.LabFlowDesktopShell.saveAndOpenPdf({
            fileName,
            buffer: await pdfBlob.arrayBuffer(),
        });

        if (!result?.success) {
            throw new Error(result?.message || 'PDF open failed');
        }

        return true;
    }

    // ─── FIX: View/prewarm ke liye hamesha withBackground:false use karo ────────
    async function prewarmPdfInBackground() {
        if (prewarmInFlight) return;
        prewarmInFlight = true;
        try {
            // withBackground:false → backgroundImageUrl=null, checkBox=true server ko jayega
            const viewPayload = await collectPdfPayload({}, { skipImagePrep: true, withBackground: false });
            const payloadKey = buildViewPayloadKey(viewPayload);
            if (prefetchedViewBlobUrl && payloadKey === prefetchedPayloadKey) return;
            const blob = await fetchServerPdfBlob(viewPayload, { silent: true });
            setPrefetchedViewBlob(blob, payloadKey);
        } catch (error) {
            console.warn('PDF prewarm failed:', error);
        } finally {
            prewarmInFlight = false;
        }
    }

    function setPrefetchedViewBlob(blob, payloadKey) {
        if (prefetchedViewBlobUrl) URL.revokeObjectURL(prefetchedViewBlobUrl);
        prefetchedViewBlob = blob;
        prefetchedViewBlobUrl = URL.createObjectURL(blob);
        prefetchedPayloadKey = payloadKey;
    }

    async function fetchServerPdfBlob(payload, { silent = false } = {}) {
        const response = await fetchWithTopLoaderControl(`/api/v1/user/get-pdf`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...payload, value1, DownloadPdf: false, isReportFormat: true }),
        }, { silent });
        if (!response.ok) throw new Error('PDF generation failed');
        return response.blob();
    }

    // ─── PDF setting button ──────────────────────────────────────────────────
    document.getElementById('PDFsettinganchr').addEventListener('click', async (event) => {
        event.preventDefault();
        const settingsButton = document.getElementById('PDFsetting');
        setButtonBusy(settingsButton, true, 'Saving...');
        setActionFeedback('Print settings save ho rahi hain...', 'info', { autoHideMs: 0 });
        try {
            await savePdfData();
            window.location.href = document.getElementById('PDFsettinganchr').href;
        } catch (error) {
            console.error('Error generating PDF:', error);
            setActionFeedback('Print settings save nahi ho paayi. Please try again.', 'error');
        } finally {
            setButtonBusy(settingsButton, false);
        }
    });

    // ─── VIEW PDF ────────────────────────────────────────────────────────────
    function createViewPdfRoot() {
        const cssContent = document.getElementById('stying')?.innerHTML || '';
        const headerNode = document.querySelector('.report-details');
        const bodyNode = document.querySelector('.container2');
        const footerNode = document.querySelector('.signed-off-div');
        if (!headerNode || !bodyNode) throw new Error('PDF source nodes missing');

        const root = document.createElement('div');
        root.id = 'viewPdfRoot';
        root.style.width = '794px';
        root.style.margin = '0 auto';
        root.style.background = '#fff';
        root.style.color = '#000';

        const scopedStyle = document.createElement('style');
        scopedStyle.textContent = `
            ${cssContent}
            ${compactPdfSpacingCss}
            @page { size: A4 portrait; margin: 0; }
            #viewPdfRoot * { -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
            #viewPdfRoot .download-pdf-div,
            #viewPdfRoot .wrong,
            #viewPdfRoot .delete-btn,
            #viewPdfRoot #modal,
            #viewPdfRoot .popup-modal { display: none !important; }
            #viewPdfRoot .container-format1 {
                box-shadow: none !important;
                border-radius: 0 !important;
                margin: 0 !important;
                width: 100% !important;
                padding: 0 !important;
            }
            #viewPdfRoot .report-details,
            #viewPdfRoot .container2 {
                width: 95% !important;
                margin-left: auto !important;
                margin-right: auto !important;
            }
            #viewPdfRoot .report-details { margin-bottom: 8px !important; }
            #viewPdfRoot .section { margin-bottom: 10px !important; }
            #viewPdfRoot .headings { gap: 0 !important; margin-bottom: 0 !important; }
            #viewPdfRoot .container22 { min-width: 0 !important; }
            #viewPdfRoot .signed-off-div {
                margin: 20px 0 0 0 !important;
                width: 92% !important;
                margin-left: auto !important;
                margin-right: auto !important;
            }
            #viewPdfRoot .signed-off-div2 {
                justify-content: space-between !important;
            }
            #viewPdfRoot .click.qr-div { display: flex !important; }
            #viewPdfRoot .page-break {
                break-before: page !important;
                page-break-before: always !important;
            }
            #viewPdfRoot table {
                page-break-inside: auto !important;
            }
            #viewPdfRoot tr {
                page-break-inside: avoid !important;
                page-break-after: auto !important;
            }
        `;

        const wrapper = document.createElement('div');
        wrapper.className = 'container-format1';
        const inner = document.createElement('div');
        inner.className = 'container22';
        inner.appendChild(headerNode.cloneNode(true));
        inner.appendChild(bodyNode.cloneNode(true));
        wrapper.appendChild(inner);

        root.appendChild(scopedStyle);
        root.appendChild(wrapper);
        if (footerNode) root.appendChild(footerNode.cloneNode(true));
        return root;
    }

    document.getElementById('viewPDF').addEventListener('click', async (e) => {
        const button = e.currentTarget;
        setButtonBusy(button, true, 'Opening...');
        setActionFeedback('PDF prepare ho rahi hai...', 'info', { autoHideMs: 0 });

        const shouldUseBrowserPopup = !window.LabFlowDesktopShell?.saveAndOpenPdf;
        const newTab = shouldUseBrowserPopup ? window.open('', '_blank') : null;
        if (shouldUseBrowserPopup && !newTab) {
            alert('Popup blocked! Please allow popups for this site and try again.');
            setActionFeedback('Popup blocked hai. Please allow popups and try again.', 'error');
            setButtonBusy(button, false);
            return;
        }

        if (newTab) {
            newTab.document.write(`<!DOCTYPE html><html><head><title>Opening PDF...</title>
            <style>
                *{margin:0;padding:0;box-sizing:border-box;}
                body{display:flex;flex-direction:column;align-items:center;justify-content:center;
                     height:100vh;background:#f0f4ff;font-family:Arial,sans-serif;}
                .spinner{width:56px;height:56px;border:6px solid #c7d9ff;
                         border-top:6px solid #1a73e8;border-radius:50%;
                         animation:spin 0.85s linear infinite;margin-bottom:22px;}
                @keyframes spin{to{transform:rotate(360deg);}}
                p{font-size:16px;color:#555;}
            </style></head><body>
                <div class="spinner"></div>
                <p>Opening PDF, please wait...</p>
            </body></html>`);
            newTab.document.close();
        }

        try {
            let pdfBlob = prefetchedViewBlob;

            if (!pdfBlob) {
                const viewPayload = await collectPdfPayload({}, { skipImagePrep: true, withBackground: false });
                const payloadKey = buildViewPayloadKey(viewPayload);
                pdfBlob = await fetchServerPdfBlob(viewPayload);
                setPrefetchedViewBlob(pdfBlob, payloadKey);
            }

            const openedInDesktop = await openPdfInDesktopShell(pdfBlob);
            if (!openedInDesktop && newTab) {
                newTab.location.href = prefetchedViewBlobUrl;
            }
            const trackedViewAction = await trackSuccessfulAction('viewPdf');
            setActionFeedback(
                trackedViewAction?.queued
                    ? 'PDF open ho gayi. Count locally save ho gaya, backend sync automatic hoga.'
                    : 'PDF open ho gayi aur count update ho gaya.',
                trackedViewAction?.queued ? 'info' : 'success'
            );
        } catch (error) {
            console.error('Error viewing PDF:', error);
            if (newTab) {
                newTab.document.open();
                newTab.document.write(`<html><body style="display:flex;align-items:center;justify-content:center;height:100vh;font-family:Arial;font-size:17px;color:red;">
                ❌ PDF generation failed. Please close this tab and try again.</body></html>`);
                newTab.document.close();
            }
            setActionFeedback('PDF open nahi ho paayi. Please try again.', 'error');
        } finally {
            setButtonBusy(button, false);
        }
    });

    // ─── VIEW PDF WITH LETTERHEAD ────────────────────────────────────────────
    // Same as View PDF, lekin withBackground:true → letterhead/background image include hogi
    document.getElementById('viewPDFLetterhead')?.addEventListener('click', async (e) => {
        const button = e.currentTarget;
        setButtonBusy(button, true, 'Opening...');
        setActionFeedback('Letterhead PDF prepare ho rahi hai...', 'info', { autoHideMs: 0 });

        const shouldUseBrowserPopup = !window.LabFlowDesktopShell?.saveAndOpenPdf;
        const newTab = shouldUseBrowserPopup ? window.open('', '_blank') : null;
        if (shouldUseBrowserPopup && !newTab) {
            alert('Popup blocked! Please allow popups for this site and try again.');
            setActionFeedback('Popup blocked hai. Please allow popups and try again.', 'error');
            setButtonBusy(button, false);
            return;
        }

        if (newTab) {
            newTab.document.write(`<!DOCTYPE html><html><head><title>Opening PDF...</title>
            <style>
                *{margin:0;padding:0;box-sizing:border-box;}
                body{display:flex;flex-direction:column;align-items:center;justify-content:center;
                     height:100vh;background:#f0f4ff;font-family:Arial,sans-serif;}
                .spinner{width:56px;height:56px;border:6px solid #c7d9ff;
                         border-top:6px solid #1a73e8;border-radius:50%;
                         animation:spin 0.85s linear infinite;margin-bottom:22px;}
                @keyframes spin{to{transform:rotate(360deg);}}
                p{font-size:16px;color:#555;}
            </style></head><body>
                <div class="spinner"></div>
                <p>Opening PDF with letterhead, please wait...</p>
            </body></html>`);
            newTab.document.close();
        }

        try {
            const payload = await collectPdfPayload({}, { skipImagePrep: true, withBackground: true });
            const payloadKey = buildViewPayloadKey(payload);
            if (!prefetchedWithLetterheadBlob || payloadKey !== prefetchedWithLetterheadKey) {
                const blob = await fetchServerPdfBlob(payload);
                if (prefetchedWithLetterheadBlobUrl) URL.revokeObjectURL(prefetchedWithLetterheadBlobUrl);
                prefetchedWithLetterheadBlob = blob.type === 'application/pdf'
                    ? blob
                    : new Blob([await blob.arrayBuffer()], { type: 'application/pdf' });
                prefetchedWithLetterheadBlobUrl = URL.createObjectURL(prefetchedWithLetterheadBlob);
                prefetchedWithLetterheadKey = payloadKey;
            }

            const openedInDesktop = await openPdfInDesktopShell(prefetchedWithLetterheadBlob);
            if (!openedInDesktop && newTab) {
                newTab.location.href = prefetchedWithLetterheadBlobUrl;
            }
            const trackedViewAction = await trackSuccessfulAction('viewPdf');
            setActionFeedback(
                trackedViewAction?.queued
                    ? 'Letterhead PDF open ho gayi. Count locally save ho gaya, backend sync automatic hoga.'
                    : 'Letterhead PDF open ho gayi aur count update ho gaya.',
                trackedViewAction?.queued ? 'info' : 'success'
            );
        } catch (error) {
            console.error('Error viewing letterhead PDF:', error);
            if (newTab) {
                newTab.document.open();
                newTab.document.write(`<html><body style="display:flex;align-items:center;justify-content:center;height:100vh;font-family:Arial;font-size:17px;color:red;">
                ❌ PDF generation failed. Please close this tab and try again.</body></html>`);
                newTab.document.close();
            }
            setActionFeedback('Letterhead PDF open nahi ho paayi. Please try again.', 'error');
        } finally {
            setButtonBusy(button, false);
        }
    });

    // ─── Send Report ─────────────────────────────────────────────────────────
    window.addEventListener('beforeunload', () => {
        if (actionStatsIntervalId) {
            clearInterval(actionStatsIntervalId);
            actionStatsIntervalId = null;
        }
        if (typeof unsubscribeActionUpdates === 'function') {
            unsubscribeActionUpdates();
            unsubscribeActionUpdates = null;
        }
        if (prefetchedViewBlobUrl) URL.revokeObjectURL(prefetchedViewBlobUrl);
        if (activeSendPdfBlobUrl) URL.revokeObjectURL(activeSendPdfBlobUrl);
        if (prefetchedWithLetterheadBlobUrl) URL.revokeObjectURL(prefetchedWithLetterheadBlobUrl);
        prefetchedWithLetterheadBlob = null;
        prefetchedWithLetterheadBlobUrl = null;
        prefetchedViewBlob = null;
        prefetchedViewBlobUrl = null;
        activeSendPdfBlobUrl = null;
        activeSendPdfBlob = null;
        prefetchedPayloadKey = "";
    });

    async function sendReport() {
        const sendReportButton = document.getElementById('sendReport');
        const popupModal       = document.getElementById('popupModal');
        const closeButton      = document.querySelector('.close-button');
        const inputField       = document.getElementById('inputField');
        const contactInput     = document.getElementById('contactInput');
        const sendButton       = document.getElementById('sendButton');
        const iframe           = document.getElementById('pdfFrame');
        const openPdfButton    = document.getElementById('openPdfButton');
        const whatsappButton   = document.getElementById('whatsappButton');
        const emailButton      = document.getElementById('emailButton');
        const shareTitle       = document.getElementById('shareTitle');
        const shareModeHint    = document.getElementById('shareModeHint');
        const shareDrafts      = {
            whatsapp: resolveDefaultWhatsappNumber(),
            email: resolveDefaultEmail(),
        };
        let activeShareMode = shareDrafts.whatsapp ? 'whatsapp' : 'email';

        const shareModeMeta = {
            whatsapp: {
                title: 'WhatsApp Report',
                placeholder: 'Enter WhatsApp Number',
                buttonLabel: 'Open WhatsApp',
                buttonIcon: 'fa-brands fa-whatsapp',
                inputType: 'tel',
                inputMode: 'numeric',
                autocomplete: 'tel',
                hint: 'A polished WhatsApp message with the secure report download link will open in a new chat. Indian 10-digit numbers are auto-formatted with +91.',
            },
            email: {
                title: 'Email Report',
                placeholder: 'Enter Email Address',
                buttonLabel: 'Send Email',
                buttonIcon: 'fa-solid fa-envelope',
                inputType: 'email',
                inputMode: 'email',
                autocomplete: 'email',
                hint: 'The PDF preview below will be sent as an email attachment using the existing email workflow.',
            },
        };

        // The WhatsApp link opens the public download page, which the server keeps
        // locked while money is due. Tell the sender before the patient finds out.
        let shareDueNotice = '';
        const refreshShareDueNotice = async () => {
            shareDueNotice = '';
            const bookingId = String(report?.bookingId || '').trim();
            if (!bookingId) return;
            try {
                const response = await fetch(`/api/v1/user/bookings/${encodeURIComponent(bookingId)}/payments`, { cache: 'no-store' });
                if (!response.ok) return;
                const data = (await response.json())?.data || {};
                if (!data.reportAccess?.locked) return;
                const due = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(Number(data.dueAmount) || 0);
                shareDueNotice = `Payment of ${due} is due on this booking. Until it is paid, the patient will see a payment-due notice with your phone number instead of the report. To share it anyway, release the report from All Cases > Payment.`;
            } catch {
                shareDueNotice = '';
            }
        };

        const applyShareMode = (mode, { focusInput = false } = {}) => {
            if (!shareModeMeta[mode]) {
                mode = 'email';
            }

            shareDrafts[activeShareMode] = contactInput.value.trim();
            activeShareMode = mode;
            const meta = shareModeMeta[mode];

            whatsappButton.classList.toggle('is-active', mode === 'whatsapp');
            emailButton.classList.toggle('is-active', mode === 'email');

            shareTitle.textContent = meta.title;
            const showDueNotice = mode === 'whatsapp' && Boolean(shareDueNotice);
            shareModeHint.textContent = showDueNotice ? shareDueNotice : meta.hint;
            shareModeHint.classList.toggle('is-payment-due', showDueNotice);

            contactInput.type = meta.inputType;
            contactInput.inputMode = meta.inputMode;
            contactInput.autocomplete = meta.autocomplete;
            contactInput.placeholder = meta.placeholder;
            contactInput.value = shareDrafts[mode] || "";

            sendButton.dataset.mode = mode;
            sendButton.innerHTML = `<i class="${meta.buttonIcon}"></i><span>${meta.buttonLabel}</span>`;
            sendButton.dataset.baseLabel = meta.buttonLabel;
            sendButton.dataset.syncedLabel = meta.buttonLabel;

            setEmailStatus();

            if (focusInput) {
                contactInput.focus();
                if (typeof contactInput.select === 'function') {
                    contactInput.select();
                }
            }
        };

        sendReportButton.addEventListener('click', async (e) => {
            const button = e.currentTarget;
            setButtonBusy(button, true, 'Preparing...');
            setEmailStatus();
            setActionFeedback('Report preview prepare ho rahi hai...', 'info', { autoHideMs: 0 });
            try {
                const dueNoticeTask = refreshShareDueNotice();
                const latestPayload = await collectPdfPayload();
                const pdfResponse = await fetchWithTopLoaderControl(`/api/v1/user/get-pdf`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ...latestPayload, value1, isReportFormat: true }),
                }, { silent: true });
                if (!pdfResponse.ok) throw new Error('PDF generation failed');
                popupModal.style.display = 'block';
                const rawBlob = await pdfResponse.blob();
                const pdfBlob = rawBlob.type === 'application/pdf'
                    ? rawBlob
                    : new Blob([await rawBlob.arrayBuffer()], { type: 'application/pdf' });
                activeSendPdfBlob = pdfBlob;
                if (activeSendPdfBlobUrl) URL.revokeObjectURL(activeSendPdfBlobUrl);
                activeSendPdfBlobUrl = URL.createObjectURL(activeSendPdfBlob);
                iframe.style.display = 'block';
                iframe.src = activeSendPdfBlobUrl;
                inputField.style.display = 'flex';
                shareDrafts.email = resolveDefaultEmail();
                shareDrafts.whatsapp = resolveDefaultWhatsappNumber();
                await dueNoticeTask;
                applyShareMode(shareDrafts.whatsapp ? 'whatsapp' : 'email', { focusInput: true });
                setActionFeedback('Report preview ready hai. WhatsApp ya email choose karke send karein.', 'success');
            } catch (error) {
                console.error('Error generating email preview:', error);
                setActionFeedback('Report preview generate nahi ho paayi. Please try again.', 'error');
                popupModal.style.display = 'none';
            } finally {
                setButtonBusy(button, false);
            }
        });

        closeButton.addEventListener('click', () => {
            popupModal.style.display = 'none';
            setEmailStatus();
        });
        window.addEventListener('click', (event) => {
            if (event.target === popupModal) {
                popupModal.style.display = 'none';
                setEmailStatus();
            }
        });

        contactInput.addEventListener('input', () => {
            shareDrafts[activeShareMode] = contactInput.value;
            setEmailStatus();
        });

        whatsappButton.addEventListener('click', () => applyShareMode('whatsapp', { focusInput: true }));
        emailButton.addEventListener('click', () => applyShareMode('email', { focusInput: true }));

        sendButton.onclick = async () => {
            if (activeShareMode === 'whatsapp') {
                const normalizedWhatsapp = normalizeWhatsappNumber(contactInput.value);
                if (!isValidWhatsappNumber(normalizedWhatsapp)) {
                    setEmailStatus('Please enter a valid WhatsApp number. 10-digit Indian numbers are supported automatically.', 'error');
                    return;
                }

                setButtonBusy(sendButton, true, 'Opening...');
                setEmailStatus('WhatsApp chat prepare ho rahi hai...', 'info');
                setActionFeedback('WhatsApp chat open ki ja rahi hai...', 'info', { autoHideMs: 0 });
                try {
                    shareDrafts.whatsapp = normalizedWhatsapp;
                    const whatsappUrl = `https://wa.me/${normalizedWhatsapp}?text=${encodeURIComponent(buildWhatsappShareMessage())}`;
                    const openedWindow = window.open(whatsappUrl, '_blank', 'noopener');
                    if (!openedWindow) {
                        throw new Error('WhatsApp window open nahi ho paayi. Please allow popups and try again.');
                    }

                    const trackedWhatsappAction = await trackSuccessfulAction('whatsappOpen');
                    setEmailStatus('WhatsApp chat ready hai. Message review karke send kar dein.', 'success');
                    setActionFeedback(
                        trackedWhatsappAction?.queued
                            ? 'WhatsApp open locally record ho gaya. Backend sync automatic hoga.'
                            : 'WhatsApp chat report link ke saath open ho gayi.',
                        trackedWhatsappAction?.queued ? 'info' : 'success'
                    );
                } catch (error) {
                    setEmailStatus(error?.message || 'WhatsApp open nahi ho paayi. Please try again.', 'error');
                    setActionFeedback(error?.message || 'WhatsApp open nahi ho paayi. Please try again.', 'error');
                } finally {
                    setButtonBusy(sendButton, false);
                }
                return;
            }

            const email = contactInput.value.trim().toLowerCase();
            if (!email || (typeof contactInput.checkValidity === 'function' && !contactInput.checkValidity())) {
                setEmailStatus('Please enter a valid email address.', 'error');
                if (typeof contactInput.reportValidity === 'function') {
                    contactInput.reportValidity();
                }
                return;
            }
            if (!activeSendPdfBlob && !iframe.src) {
                setEmailStatus('PDF preview ready nahi hai. Please try again.', 'error');
                return;
            }

            setButtonBusy(sendButton, true, 'Sending...');
            setEmailStatus('Email bheja ja raha hai...', 'info');
            setActionFeedback('Email send ho rahi hai...', 'info', { autoHideMs: 0 });
            try {
                shareDrafts.email = email;
                const clientActionId = reportActionHelpers.createActionRequestId
                    ? reportActionHelpers.createActionRequestId('email')
                    : `email-${Date.now()}`;
                const payload = await reportActionHelpers.sendPdfByEmail({
                    email,
                    pdfBlob: activeSendPdfBlob,
                    pdfUrl: iframe.src,
                    report,
                    clientActionId,
                });
                if (payload?.actionCounters || payload?.actionHistory) {
                    syncActionButtons(payload);
                }
                await refreshActionStats();
                setEmailStatus(payload?.message || 'Email sent successfully.', 'success');
                setActionFeedback(payload?.message || 'Email sent successfully.', 'success');
            } catch (error) {
                setEmailStatus(error?.message || 'Internet weak hai, email send nahi hua. Please try again.', 'error');
                setActionFeedback(error?.message || 'Internet weak hai, email send nahi hua. Please try again.', 'error');
            } finally {
                setButtonBusy(sendButton, false);
            }
        };

        openPdfButton.addEventListener('click', () => {
            if (!iframe.src && !activeSendPdfBlob) {
                setEmailStatus('Preview PDF abhi ready nahi hai.', 'error');
                return;
            }
            void (async () => {
                try {
                    if (activeSendPdfBlob && await openPdfInDesktopShell(activeSendPdfBlob)) {
                        return;
                    }
                    window.open(iframe.src, '_blank');
                } catch (error) {
                    console.error('Error opening preview PDF:', error);
                    setEmailStatus('Preview PDF open nahi ho paayi. Please try again.', 'error');
                }
            })();
        });

        applyShareMode(activeShareMode);
    }

    async function fetchreport() {
        try {
            const response = await fetchWithTopLoaderControl(`/api/v1/user/ReportData`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ value1 })
            }, { silent: isBootPhase });
            if (!response.ok) {
                const failure = await response.json().catch(() => null);
                // Negative booking wallet: the server holds the report.
                if (failure?.code === 'WALLET_NEGATIVE') return { walletHold: failure };
                throw new Error("something went wrong");
            }
            return await response.json();
        } catch (error) { console.log(error); }
    }

    // Server check before an on-screen print (fails closed).
    async function rf1ReportMayLeave() {
        if (window.LabFlowReportHold?.guardPrint) {
            return window.LabFlowReportHold.guardPrint(value1, report?.bookingId);
        }
        try {
            const response = await fetch('/api/v1/user/report-download-check', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ value1, bookingId: report?.bookingId }),
            });
            if (response.ok) return true;
            const failure = await response.json().catch(() => null);
            alert(failure?.message || 'This report cannot be printed right now.');
        } catch (_) {
            alert('This report could not be checked right now. Please try again.');
        }
        return false;
    }

    async function fetchBookingDetailsSafe(bookingId) {
        if (bookingId) {
            try {
                const response = await fetchWithTopLoaderControl(`/api/v1/user/getbooking`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({ bookingId }),
                }, { silent: isBootPhase });
                if (response.ok) {
                    const payload = await response.json();
                    const unwrapped = (payload?.data && typeof payload.data === 'object') ? payload.data : payload;
                    if (unwrapped && (unwrapped.bookingId || unwrapped._id || unwrapped.patientName)) {
                        return unwrapped;
                    }
                }
            } catch { /* fall back to localStorage cache when offline */ }
        }

        try {
            const cachedRaw = localStorage.getItem('booking');
            if (cachedRaw) {
                const cached = JSON.parse(cachedRaw);
                const unwrappedCached = (cached?.data && typeof cached.data === 'object') ? cached.data : cached;
                if (unwrappedCached && (!bookingId || String(unwrappedCached.bookingId || '') === String(bookingId || ''))) {
                    return unwrappedCached;
                }
            }
        } catch { /* ignore */ }

        return null;
    }

    async function ensurePanelMethodHelpersLoaded() {
        if (cachedPanelMethodHelpers) return cachedPanelMethodHelpers;
        const helpers = window.ReportActionHelpers;
        if (typeof helpers?.loadPanelMethodInstrumentHelpers === "function") {
            cachedPanelMethodHelpers = await helpers.loadPanelMethodInstrumentHelpers();
        }
        return cachedPanelMethodHelpers;
    }

    function resolveVisibilityFlagsLocal(source = {}) {
        if (cachedPanelMethodHelpers?.resolvePanelMethodInstrumentFlags) {
            return cachedPanelMethodHelpers.resolvePanelMethodInstrumentFlags(source);
        }
        const legacyCombined = parseStoredCheckboxFlag(source?.hideMethodInstrument);
        const hideMethod = source?.hideMethod !== undefined && source?.hideMethod !== null
            ? parseStoredCheckboxFlag(source.hideMethod)
            : legacyCombined;
        const hideInstrument = source?.hideInstrument !== undefined && source?.hideInstrument !== null
            ? parseStoredCheckboxFlag(source.hideInstrument)
            : legacyCombined;
        return {
            hideMethod,
            hideInstrument,
            hideMethodInstrument: hideMethod && hideInstrument,
        };
    }

    async function fetchBookingTestMeta(bookingId) {
        await ensurePanelMethodHelpersLoaded();
        if (!bookingId) {
            return new Map();
        }

        try {
            const response = await fetchWithTopLoaderControl(`/api/v1/user/getbarcodeTests`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ bookingId })
            }, { silent: isBootPhase });

            if (!response.ok) {
                return new Map();
            }

            const payload = await response.json();
            rawBarcodeTestsPayload = payload;
            return buildBookingTestMetaMap(payload?.[0]);
        } catch (error) {
            console.warn("Unable to load booking test metadata:", error);
            return new Map();
        }
    }

    function buildBookingTestMetaMap(testPayload = {}) {
        const lookup = new Map();

        const addMeta = (categoryName, titleName, testName, meta) => {
            if (!testName) {
                return;
            }

            const key = buildMethodInstrumentLookupKey(categoryName, titleName, testName);
            const flags = resolveVisibilityFlagsLocal(meta);
            lookup.set(key, {
                hideMethod: flags.hideMethod,
                hideInstrument: flags.hideInstrument,
                hideMethodInstrument: flags.hideMethodInstrument,
                method: meta?.method || "",
                instrument: meta?.instrument || "",
            });
        };

        const singleTests = Array.isArray(testPayload?.singleTests) ? testPayload.singleTests : [];
        singleTests.forEach((test) => {
            const categoryName = test?.category?.category || test?.category || "";
            const testFlags = resolveVisibilityFlagsLocal(test);
            addMeta(categoryName, categoryName, test?.Name, {
                ...testFlags,
                method: test?.method,
                instrument: test?.instrument,
            });
        });

        const panels = Array.isArray(testPayload?.panels) ? testPayload.panels : [];
        panels.forEach((panel) => {
            const categoryName = panel?.category?.category || panel?.category || "";
            const titleName = panel?.name || categoryName;
            const panelFlags = resolveVisibilityFlagsLocal(panel);
            const tests = Array.isArray(panel?.testsId) ? panel.testsId : [];

            tests.forEach((test) => {
                const testFlags = resolveVisibilityFlagsLocal(test);
                const hideMethod = panelFlags.hideMethod || testFlags.hideMethod;
                const hideInstrument = panelFlags.hideInstrument || testFlags.hideInstrument;
                addMeta(categoryName, titleName, test?.Name, {
                    hideMethod,
                    hideInstrument,
                    hideMethodInstrument: hideMethod && hideInstrument,
                    method: test?.method,
                    instrument: test?.instrument,
                });
            });
        });

        return lookup;
    }

    function formatDateTime(timestamp) {
        if (!timestamp) return '';
        const date    = new Date(timestamp);
        if (Number.isNaN(date.getTime())) return '';
        const month   = (date.getMonth() + 1).toString().padStart(2, '0');
        const day     = date.getDate().toString().padStart(2, '0');
        const year    = date.getFullYear();
        let hours     = date.getHours();
        const minutes = date.getMinutes().toString().padStart(2, '0');
        const amPm    = hours >= 12 ? 'PM' : 'AM';
        hours = (hours % 12 || 12).toString().padStart(2, '0');
        return `${day}-${month}-${year} <span>${hours}:${minutes} ${amPm}</span>`;
    }

    async function populateHeader() {
        const bookingRegElem = document.getElementById("booking-registeration-number");
        if (bookingRegElem) {
            bookingRegElem.innerText = report.reg_id || '';
        }

        const resolvedDoctorName = reportActionHelpers.resolveHeaderDoctorName
            ? (reportActionHelpers.resolveHeaderDoctorName(report, bookingData) || 'Self')
            : (report.doctorName || report.savedDoctor || bookingData?.doctorName || bookingData?.savedDoctor || 'Self');

        const resolvedAgeSex = reportActionHelpers.resolveHeaderAgeSex
            ? reportActionHelpers.resolveHeaderAgeSex(report, bookingData)
            : ([report.year || report.age || bookingData?.year || bookingData?.age || '', report.gender || bookingData?.gender || ''].filter(Boolean).join(' / '));

        const resolvedLabName = reportActionHelpers.resolveHeaderLabName
            ? reportActionHelpers.resolveHeaderLabName(report, bookingData, user)
            : (report.labName || report.resolvedLabName || bookingData?.labName || bookingData?.resolvedLabName || bookingData?.savedLab || bookingData?.subFranchisee || bookingData?.franchisee || bookingData?.createdbyuser || user?.tenantId?.name || '');

        const escHeader = (v) => String(v ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');

        const investigationsText = reportActionHelpers.resolveHeaderInvestigationsText
            ? (reportActionHelpers.resolveHeaderInvestigationsText({
                report,
                bookingData,
                barcodeMeta: selectiveCtx?.barcodeMeta || rawBarcodeTestsPayload || null,
            }) || 'Standard Evaluation')
            : (Array.isArray(report?.uniquetestArray)
                ? report.uniquetestArray.filter(Boolean).join(', ')
                : String(report?.uniquetestArray || ''));

        const registeredIso = report?.date
            ? `${new Date(report.date).toISOString().split('T')[0]}T${report.time || '00:00'}`
            : (report?.registeredOn || bookingData?.registeredOn || '');

        const regDisplayValue = report.reg_id || report.bookingId || bookingData?.bookingId || '';
        const accessionDisplayValue = report.bookingId || bookingData?.bookingId || report.reg_id || '';

        const patientdetails = document.createElement("div");
        patientdetails.classList.add("report-details-innerDiv2", "rf1-header-card");
        patientdetails.innerHTML = `
        <div class="format1left2">
            <div class="format1-infor-div fixedheightdiv">
                <div class="format1-tags">Patient Name:</div>
                <div class="value rf1-patient-name">${escHeader(report.patientName || bookingData?.patientName || '')}</div>
            </div>
            <div class="format1-infor-div fixedheightdiv"><div class="format1-tags">Age / Sex:</div><div class="value">${escHeader(resolvedAgeSex)}</div></div>
            <div class="format1-infor-div fixedheightdiv"><div class="format1-tags">Referred By:</div><div class="value">${escHeader(resolvedDoctorName)}</div></div>
            <div class="format1-infor-div fixedheightdiv"><div class="format1-tags">Reg. no:</div><div class="value">${escHeader(regDisplayValue)}</div></div>
            <div class="format1-infor-div fixedheightdiv rf1-lab-row"><div class="format1-tags">Lab Name:</div><div class="value rf1-lab-value">${escHeader(resolvedLabName)}</div></div>
            <div class="rf1-header-invest" id="investDiv">
                <span class="rf1-invest-label">Investigations:</span>
                <span class="rf1-invest-value" id="investigationarray">${investigationsText}</span>
            </div>
        </div>
        <div class="format1-right2">
            <div class="rf1-barcode-band">
                <div class="barcode-div2"><div class="barcode2"><div id="barcodeContainer2">
                    <img id="barcodeImage" alt="Generated Barcode" style="background:transparent;" />
                </div></div></div>
                <span class="rf1-accession-id">${accessionDisplayValue}</span>
            </div>
            <div class="format1-registered-div2">
                <div class="format1-registeration-tag2">Registered on:</div>
                <div class="format1-time-div">${formatDateTime(registeredIso)}</div>
            </div>
            <div class="format1-registered-div2 forhide">
                <div class="format1-registeration-tag2">Collected on:</div>
                <div class="format1-time-div">${formatDateTime(report.collectedOn)}</div>
            </div>
            <div class="format1-registered-div2 forhide">
                <div class="format1-registeration-tag2">Received on:</div>
                <div class="format1-time-div">${formatDateTime(report.receivedOn)}</div>
            </div>
            <div class="format1-registered-div2">
                <div class="format1-registeration-tag2">Reported on:</div>
                <div class="format1-time-div">${formatDateTime(report.reportedOn)}</div>
            </div>
        </div>
        <div class="sign click qr-div">
            <img id="qrimg" src="" style="display:none;" loading="eager" decoding="sync">
            <div class="branding">
                <strong class="poweredby">Powered By</strong>
                <span class="occusoft">www.labflowlis.com</span>
            </div>
        </div>`;

        document.querySelector(".report-details").appendChild(patientdetails);

        qrTask = qrcodegenerator();
        qrTask.catch((error) => console.warn('QR generation deferred failed:', error));
    }

    async function barcodegenerator() {
        let booking = null;
        try {
            booking = JSON.parse(localStorage.getItem('booking') || 'null');
        } catch {
            booking = null;
        }
        const barcodeNum = booking?.acceptedbarcode?.[0] || bookingData?.acceptedbarcode?.[0] || report?.bookingId || '';
        if (!barcodeNum) return;
        try {
            const response = await fetchWithTopLoaderControl(`/api/v1/user/generate-barcode?nonumber=${true}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    number: barcodeNum,
                    displayValue: false,
                    background: 'transparent'
                }),
            }, { silent: isBootPhase });
            if (response.ok) {
                const data = await response.json();
                const barcodeImg = document.getElementById("barcodeImage");
                if (barcodeImg && data?.barcode) {
                    barcodeImg.src = data.barcode;
                    barcodeImg.style.background = 'transparent';
                }
            } else {
                console.warn("Failed to generate barcode!");
            }
        } catch (error) {
            console.error("Error generating barcode:", error);
        }
    }

    function hasRenderableText(value) {
        return value !== null && value !== undefined && String(value).trim() !== "";
    }

    function createDeleteCell() {
        const deleteCell = document.createElement("td");
        deleteCell.className = "wrong";
        deleteCell.innerHTML = `<span class="delete-row-icon" title="Delete Row"><i class="fa-sharp fa-solid fa-xmark"></i></span>`;
        return deleteCell;
    }

    function createTestNameCell(testNameMarkup) {
        const fallbackCell = document.createElement("td");
        fallbackCell.className = "test-name";

        if (!hasRenderableText(testNameMarkup)) {
            return fallbackCell;
        }

        const template = document.createElement("template");
        template.innerHTML = String(testNameMarkup).trim();
        const parsedCell = template.content.querySelector("td");

        if (parsedCell) {
            return parsedCell.cloneNode(true);
        }

        const wrapper = document.createElement("div");
        wrapper.className = "test-name-cell";
        wrapper.textContent = template.content.textContent?.trim() || String(testNameMarkup).trim();
        fallbackCell.appendChild(wrapper);
        return fallbackCell;
    }

    function getTestNameCellMeta(testNameMarkup) {
        const cell = createTestNameCell(testNameMarkup);
        const text = cell.textContent?.replace(/\s+/g, " ").trim() || "";
        const isParameterRow = cell.id === "parameters"
            || Number.parseFloat(cell.style.paddingLeft || "0") > 0;

        return { cell, text, isParameterRow };
    }

    function createMethodInstrumentDetailsRow(methodInstrumentMeta) {
        if (!methodInstrumentMeta) {
            return null;
        }

        const { hideMethod, hideInstrument } = resolveVisibilityFlagsLocal(methodInstrumentMeta);
        if (hideMethod && hideInstrument) {
            return null;
        }

        const detailBlocks = [];
        if (!hideMethod && methodInstrumentMeta.method) {
            detailBlocks.push(`<p class="methods">Method: ${methodInstrumentMeta.method}</p>`);
        }
        if (!hideInstrument && methodInstrumentMeta.instrument) {
            detailBlocks.push(`<p class="methods">Instrument: ${methodInstrumentMeta.instrument}</p>`);
        }

        if (!detailBlocks.length) {
            return null;
        }

        const detailsRow = document.createElement("tr");
        detailsRow.innerHTML = `
            <td class="wrong"></td>
            <td colspan="4" class="details-row"><div class="documented-content">${detailBlocks.join("")}</div></td>`;
        return detailsRow;
    }

    function filterSavedDetailsWithMeta(detailsHtml, methodInstrumentMeta) {
        const raw = String(detailsHtml || "");
        if (!raw.trim() || !methodInstrumentMeta) return raw;
        if (cachedPanelMethodHelpers?.filterMethodInstrumentDetailsHtml) {
            return cachedPanelMethodHelpers.filterMethodInstrumentDetailsHtml(raw, methodInstrumentMeta);
        }
        const { hideMethod, hideInstrument } = resolveVisibilityFlagsLocal(methodInstrumentMeta);
        let filtered = raw;
        if (hideMethod) {
            filtered = filtered.replace(/<p\b[^>]*class=["'][^"']*\bmethods\b[^"']*["'][^>]*>\s*Method\s*:[\s\S]*?<\/p>/gi, "");
        }
        if (hideInstrument) {
            filtered = filtered.replace(/<p\b[^>]*class=["'][^"']*\bmethods\b[^"']*["'][^>]*>\s*Instrument\s*:[\s\S]*?<\/p>/gi, "");
        }
        return filtered.trim();
    }

    function hasLegacyMethodInstrumentDetails(tests, startIndex) {
        for (let index = startIndex + 1; index < tests.length; index++) {
            const nextTest = tests[index];

            if (nextTest?.details && /(Method:|Instrument:)/i.test(nextTest.details)) {
                return true;
            }

            if (!nextTest?.testName) {
                continue;
            }

            const nextMeta = getTestNameCellMeta(nextTest.testName);
            if (!nextMeta.isParameterRow) {
                return false;
            }
        }

        return false;
    }

    async function renderData(data) {
        const container = document.getElementById("tables-container");
        const fragment  = document.createDocumentFragment();
        container.innerHTML = "";
        const categories = Array.isArray(data?.CategoryAndTest) ? data.CategoryAndTest : [];
        const bookingTestMeta = await bookingTestMetaPromise;

        for (let index = 0; index < categories.length; index++) {
            const categoryData = categories[index];
            const section = document.createElement("div");
            section.className = "section";
            if (parseStoredCheckboxFlag(data.categorizedPDF) && index > 0) section.classList.add("page-break");

            const headings = document.createElement("div");
            headings.classList.add("headings");
            headings.style.textAlign = "center";
            headings.style.width = "100%";

            const deleteH2Button = document.createElement("span");
            deleteH2Button.innerHTML = `<i class="fa-sharp fa-solid fa-xmark" title="Delete Entire category section"></i>`;
            deleteH2Button.className = "delete-btn wrong";

            const categoryHeading = document.createElement("h3");
            categoryHeading.classList.add("category-heading");
            categoryHeading.style.textAlign = "center";
            categoryHeading.style.width = "100%";
            categoryHeading.textContent = categoryData.category;
            categoryHeading.appendChild(deleteH2Button);
            headings.appendChild(categoryHeading);

            let titleHeading = null;
            if (categoryData.category !== categoryData.title) {
                const deleteH3Button = document.createElement("span");
                deleteH3Button.innerHTML = `<i class="fa-sharp fa-solid fa-xmark" title="Delete Panel"></i>`;
                deleteH3Button.className = "delete-btn";

                if (!categoryData.title.includes('Unknown Title')) {
                    titleHeading = document.createElement("h4");
                    titleHeading.classList.add("table-heading");
                    titleHeading.style.textAlign = "center";
                    titleHeading.style.width = "100%";
                    titleHeading.textContent = categoryData.title;
                    titleHeading.appendChild(deleteH3Button);
                    headings.appendChild(titleHeading);
                }

                deleteH3Button.addEventListener("click", () => {
                    titleHeading?.remove();
                    section.querySelector("table")?.remove();
                });
            }

            section.appendChild(headings);

            const table = document.createElement("table");
            table.className = "test-table";
            table.innerHTML = `
                <thead>
                    <tr>
                        <th class="deletion"></th>
                        <th class="col-test">Test Description</th>
                        <th class="valuecell col-val">Result</th>
                        <th class="col-unit">Unit</th>
                        <th class="col-ref">Biological Ref. Interval</th>
                    </tr>
                </thead>`;

            const tbody   = document.createElement("tbody");
            const tbodyFrag = document.createDocumentFragment();

            const tests = Array.isArray(categoryData.tests) ? categoryData.tests : [];
            let activeMethodInstrumentMeta = null;

            for (let testIndex = 0; testIndex < tests.length; testIndex++) {
                const test = tests[testIndex];
                let testRow;

                if (test.testName) {
                    testRow = document.createElement("tr");
                    if (parseStoredCheckboxFlag(data.categorizedPDF) && test.pagebreak) testRow.classList.add('page-break');
                    let appendedTestRow = false;

                    const evalRes = reportActionHelpers.evaluateLegacyTestAbnormal
                        ? reportActionHelpers.evaluateLegacyTestAbnormal(test, report)
                        : { isAbnormal: Boolean(test.isBold || test.isAbnormal), flag: test.highLow || "" };
                    const isBold = Boolean(evalRes.isAbnormal);
                    const testNameSuffix = evalRes.flag || "";
                    if (test.referenceType) testRow.setAttribute("data-ref-type", test.referenceType);
                    if (isBold) {
                        testRow.classList.add('BoldRow', 'abnormal-result-row');
                        testRow.setAttribute("data-abnormal", "1");
                        if (testNameSuffix) testRow.setAttribute("data-flag", testNameSuffix);
                    } else {
                        testRow.classList.add('is-normal-row');
                        testRow.setAttribute("data-abnormal", "0");
                    }

                    if (test.isDocumented) {
                        testRow.innerHTML = `
                        <td class="wrong"><span class="delete-row-icon" title="Delete Row"><i class="fa-sharp fa-solid fa-xmark"></i></span></td>
                        <td colspan="4" style="padding:0;border:none;"><div class="documented-content">${test.testName || ''}</div></td>`;
                    } else {
                        const testNameMeta = getTestNameCellMeta(test.testName);
                        const testNameCell = testNameMeta.cell;
                        const isMultiParameterHeading = hasRenderableText(test.testName)
                            && !hasRenderableText(test.value)
                            && !hasRenderableText(test.unit)
                            && !hasRenderableText(test.reference);
                        const isParameterRow = testNameMeta.isParameterRow;

                        if (isMultiParameterHeading) {
                            testRow.classList.add("multi-parameter-heading-row");
                            testNameCell.classList.add("multi-parameter-heading-cell");
                            (testNameCell.querySelector(".test-name-cell") || testNameCell)
                                .classList.add("multi-parameter-heading-text");
                        }

                        if (isParameterRow) {
                            testNameCell.classList.add("parameter-name-cell");
                        }

                        const valueCell = document.createElement("td");
                        valueCell.className = "high-low";
                        valueCell.innerHTML = `<div class="rf1-result-wrap"><span class="result-value">${test.value || ''}</span><div class="HL"><span class="high-low-marker">${testNameSuffix}</span></div></div>`;

                        const unitCell = document.createElement("td");
                        unitCell.className = "unit-cell";
                        unitCell.textContent = test.unit || '';

                        const referenceCell = document.createElement("td");
                        referenceCell.className = "reference-cell";
                        const referenceText = String(test.reference ?? '').replace(/^\s+|\s+$/g, '');
                        if (referenceText) {
                            // Shrink-to-fit wrapper: lets the column centre as one left-aligned block
                            const referenceSpan = document.createElement("span");
                            referenceSpan.className = "rf1-ref-text";
                            referenceSpan.textContent = referenceText;
                            referenceCell.appendChild(referenceSpan);
                        }

                        testRow.appendChild(createDeleteCell());
                        testRow.appendChild(testNameCell);
                        testRow.appendChild(valueCell);
                        testRow.appendChild(unitCell);
                        testRow.appendChild(referenceCell);

                        const methodInstrumentMeta = bookingTestMeta.get(
                            buildMethodInstrumentLookupKey(
                                categoryData.category,
                                categoryData.title,
                                testNameMeta.text
                            )
                        );
                        if (!isParameterRow) {
                            activeMethodInstrumentMeta = methodInstrumentMeta || null;
                        }
                        const shouldRenderMethodInstrumentFallback = !isParameterRow
                            && !hasLegacyMethodInstrumentDetails(tests, testIndex);
                        const methodInstrumentRow = shouldRenderMethodInstrumentFallback
                            ? createMethodInstrumentDetailsRow(methodInstrumentMeta)
                            : null;

                        if (methodInstrumentRow) {
                            tbodyFrag.appendChild(testRow);
                            tbodyFrag.appendChild(methodInstrumentRow);
                            appendedTestRow = true;
                        } else {
                            tbodyFrag.appendChild(testRow);
                            appendedTestRow = true;
                        }
                    }
                    if (testRow && !appendedTestRow) {
                        tbodyFrag.appendChild(testRow);
                    }
                }

                if (test.remark) {
                    const remarkRow = document.createElement("tr");
                    remarkRow.innerHTML = `
                    <td class="wrong"></td>
                    <td colspan="4" class="remark-row"><div class="rf1-callout"><span class="rf1-callout-label">Remark:</span><span>${test.remark}</span></div></td>`;
                    tbodyFrag.appendChild(remarkRow);
                }

                if (test.details) {
                    const effectiveDetails = filterSavedDetailsWithMeta(test.details, activeMethodInstrumentMeta);
                    if (effectiveDetails) {
                        const detailsRow = document.createElement("tr");
                        detailsRow.innerHTML = `
                        <td class="wrong"></td>
                        <td colspan="4" class="details-row"><div class="documented-content">${effectiveDetails}</div></td>`;
                        tbodyFrag.appendChild(detailsRow);
                    }
                }

                const deleteIcon = testRow?.querySelector(".delete-row-icon");
                if (deleteIcon) {
                    deleteIcon.addEventListener("click", () => {
                        const currentRow = deleteIcon.closest("tr");
                        while (currentRow.nextElementSibling?.querySelector(".remark-row, .details-row")) {
                            currentRow.nextElementSibling.remove();
                        }
                        currentRow.remove();
                    });
                }
            }

            tbody.appendChild(tbodyFrag);

            ['advice', 'notes', 'remarks'].forEach(key => {
                if (categoryData[key]) {
                    const row  = document.createElement("tr");
                    const delSpacer = document.createElement("td");
                    delSpacer.className = "wrong";
                    const cell = document.createElement("td");
                    cell.colSpan = 4;
                    cell.className = key;
                    cell.innerHTML = `<div class="rf1-callout"><span class="rf1-callout-label">${key.charAt(0).toUpperCase() + key.slice(1)}:</span><span>${categoryData[key]}</span></div>`;
                    row.appendChild(delSpacer);
                    row.appendChild(cell);
                    tbody.appendChild(row);
                }
            });

            if (categoryData.interpretation) {
                const row  = document.createElement("tr");
                const delSpacer = document.createElement("td");
                delSpacer.className = "wrong";
                const cell = document.createElement("td");
                cell.colSpan = 4;
                cell.className = "interpretation-cell";
                cell.innerHTML = `<div class="interpretation"><p style="font-weight:bold;">Interpretation</p>${categoryData.interpretation}</div>`;
                row.appendChild(delSpacer);
                row.appendChild(cell);
                tbody.appendChild(row);
            }

            table.appendChild(tbody);

            section.appendChild(table);
            deleteH2Button.addEventListener("click", () => section.remove());
            fragment.appendChild(section);

            if ((index + 1) % 2 === 0) {
                container.appendChild(fragment);
                await new Promise((resolve) => requestAnimationFrame(resolve));
            }
        }

        if (fragment.childNodes.length > 0) {
            container.appendChild(fragment);
        }

        if (data.MoreDetails) {
            const more = document.createElement("div");
            more.className = "moreDetails";
            more.innerHTML = `<span>Additional Findings :-</span><br><div>${data.MoreDetails}</div>`;
            container.appendChild(more);
        }

        if (activePrintPrefs) {
            applyFormat1PrintPreferences(activePrintPrefs);
        } else {
            alignRf1ReferenceColumns();
        }
    }

    async function fetchTemplateImages() {
        try {
            const response = await fetchWithTopLoaderControl(`/api/v1/user/templates`, { method: "POST" }, { silent: isBootPhase });
            const data = await response.json();
            if (data.urls && Array.isArray(data.urls)) return data.urls[0].template;
        } catch (error) { console.error('Error fetching template images:', error); }
    }

    // Header height is sent to the PDF engine as `investigationmargin` (PDF top margin).
    // On laptops (> 956px) it is measured live, exactly as before. On phones/tablets the
    // on-screen header is restyled, so it is measured from an off-screen clone laid out
    // at the desktop width instead — keeping the PDF identical whichever device makes it.
    // (RF1_DESKTOP_HEADER_WIDTH_PX is declared with the boot-time state above.)

    function countLines() {
        const headerEl = document.querySelector(".report-details");
        if (!headerEl) return 0;
        const isDesktopLayout = window.matchMedia
            ? window.matchMedia("(min-width: 957px)").matches
            : true;
        if (isDesktopLayout) return headerEl.offsetHeight;
        return measureDesktopHeaderHeight(headerEl) || headerEl.offsetHeight;
    }

    function measureDesktopHeaderHeight(headerEl) {
        const host = document.createElement("div");
        host.className = "rf1-measure-host";
        host.setAttribute("aria-hidden", "true");
        host.style.cssText = [
            "position:absolute",
            "left:-10000px",
            "top:0",
            `width:${RF1_DESKTOP_HEADER_WIDTH_PX}px`,
            "visibility:hidden",
            "pointer-events:none",
            "font-family:var(--rf1-font-family, 'Segoe UI', Arial, Helvetica, sans-serif)",
        ].join(";");
        // Clone carries the same ids (#qrimg, #barcodeImage) so their sizing rules apply;
        // it lives only for this synchronous measurement and is removed right away.
        host.appendChild(headerEl.cloneNode(true));
        (pageRootEl || document.body).appendChild(host);
        try {
            return host.firstElementChild?.offsetHeight || 0;
        } finally {
            host.remove();
        }
    }

    async function signoffdivfunction() {
        const signButton = document.getElementById("signOff");
        if (!signButton) return;

        const isLayerOne = user?.tenantId?.modelType === "1layer";
        let isSignedOff = Boolean(report.signOff);

        const syncSignoffUi = (signed) => {
            document.querySelectorAll(".click").forEach((btn) => {
                btn.classList.toggle("sign", !signed);
            });
        };

        const persistSignoff = async (signoff) => {
            // The saved header/footer must show the NEW state: the QR block
            // (.qr-div) is visible only on a signed-off report. Capturing before
            // this switch saved a QR-less header that franchise downloads reused.
            syncSignoffUi(signoff);
            const updateData = await collectPdfPayload({ bookingId: report.bookingId, isdocumented: report.isdocumented });

            try {
                const data =
                    doctorsSignCache ||
                    await doctorsSignTask ||
                    await fetchWithTopLoaderControl(`${BASE_URL}/api/v1/user/getDoctorsSign`, {}, { silent: isBootPhase }).then(r => r.json());
                doctorsSignCache = data;
                if (signoff) {
                    Object.assign(updateData, {
                        showlab:                  data.showlabinchargesign,
                        showdoctorfirst:          data.showfirstdoctorsign,
                        showdoctorsecond:         data.showseconddoctorsign,
                        fileInputLab:             data.labinchargesign,
                        fileInputDoctorleft:      data.firstdoctorsign,
                        fileInputDoctorright:     data.seconddoctorsign,
                        fileInputLabtext:         data.labinchargeinfo,
                        fileInputDoctorlefttext:  data.firstdoctorsigninfo,
                        fileInputDoctorrighttext: data.seconddoctorsigninfo,
                    });
                }
            } catch (error) {
                console.log(error.message);
            }

            // Saved PDF copy first, then the sign-off flag: the flag is what
            // releases the report, so it changes only after its copy is stored.
            const pdfDataResponse = await fetchWithTopLoaderControl(`/api/v1/user/adding-pdf-data`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(updateData),
            }, { silent: isBootPhase });
            if (!pdfDataResponse.ok) throw new Error('Report copy could not be saved');

            const signResponse = await fetchWithTopLoaderControl(`/api/v1/user/editReportsignofffield`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ value1, signoff }),
            }, { silent: isBootPhase });
            if (!signResponse.ok) {
                const failure = await signResponse.json().catch(() => null);
                throw new Error(failure?.message || 'Sign off could not be saved');
            }

            isSignedOff = signoff;
            report.signOff = signoff;
            await updatebookingisreportreadyfield(report.bookingId);
            if (!isBootPhase) {
                setTimeout(() => { prewarmPdfInBackground(); }, 0);
            }
        };

        if (isLayerOne) {
            const signWrap = signButton.closest(".downloadDiv");
            if (signWrap) signWrap.style.display = "none";

            syncSignoffUi(true);

            if (!isSignedOff) {
                return persistSignoff(true).catch((error) => {
                    console.error("Error applying default signoff for layer-1:", error);
                });
            }
            return;
        }

        syncSignoffUi(isSignedOff);

        signButton.addEventListener("click", async function (e) {
            const button = e.currentTarget;
            setButtonBusy(button, true, 'Saving...');
            setActionFeedback('Sign status update ho raha hai...', 'info', { autoHideMs: 0 });

            const prevSignedOff = isSignedOff;
            const nextSignoff = !prevSignedOff;

            try {
                await persistSignoff(nextSignoff);
                syncSignoffUi(nextSignoff);
                setActionFeedback(nextSignoff ? 'Report sign off ho gayi.' : 'Report sign off hata di gayi.', 'success');
            } catch (error) {
                syncSignoffUi(prevSignedOff);
                console.error('Error:', error);
                setActionFeedback('Sign off update nahi ho paaya. Please try again.', 'error');
            } finally {
                setButtonBusy(button, false);
            }
        });
    }

    async function updatebookingisreportreadyfield(bookingid) {
        try {
            const response = await fetchWithTopLoaderControl(`/api/v1/user/CompleteBookingcontroller`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ bookingid }),
            }, { silent: isBootPhase });
            if (!response.ok) console.log("status not updated");
        } catch (error) { console.log(error); }
    }

    // ─── DOWNLOAD PDF ─────────────────────────────────────────────────────────
    // ✅ FIX 2: collectPdfPayload() se resolvedBackgroundImageUrl aata hai
    // Pehle: closure ka backgroundImageUrl alag se pass ho raha tha — conflict tha
    // Ab: collectPdfPayload() ka payload directly use karo, koi extra override mat karo
    // Isse download mein background sahi se include hogi (jab available ho)
    async function downloadpdffunction({
        labinchargesign = null, labinchargeinfo = "",
        headermargin, footermargin, marginRight, marginLeft,
        labinchargesignurl = null, selectedFontSize, RowSpacing,
        HighLow, HLinred, BoldRow, showInvest, DownloadPdf = true
    } = {}) {
        document.getElementById('downloadPDF').addEventListener('click', async (e) => {
            const button = e.currentTarget;
            setButtonBusy(button, true, 'Downloading...');
            setActionFeedback('PDF download prepare ho rahi hai...', 'info', { autoHideMs: 0 });

            try {
                const latestPayload = await collectPdfPayload({}, { withBackground: false });

                const response = await fetch(`/api/v1/user/get-pdf`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        ...latestPayload,
                        value1,
                        labinchargesign,
                        // ✅ backgroundImageUrl yahan deliberately omit — latestPayload mein already hai
                        headermargin, footermargin, marginRight, marginLeft,
                        selectedFontSize, RowSpacing, HighLow, HLinred,
                        BoldRow, showInvest, DownloadPdf,
                        isReportFormat: true
                    }),
                });
                if (!response.ok) throw new Error('PDF generation failed');

                const pdfBlob = await response.blob();

                const safeName = (report.patientName || 'Patient')
                    .replace(/[^a-zA-Z0-9\u0900-\u097F\s]/g, '').trim().replace(/\s+/g, '_');
                const safeId = (report.bookingId || '').replace(/[^a-zA-Z0-9]/g, '');
                const link = document.createElement('a');
                link.href = window.URL.createObjectURL(pdfBlob);
                link.download = `${safeName}-${safeId}.pdf`;
                document.body.appendChild(link);
                link.click();
                document.body.removeChild(link);

                const trackedDownloadAction = await trackSuccessfulAction('downloadPdf');
                await updatebookingisreportreadyfield(report.bookingId);
                setActionFeedback(
                    trackedDownloadAction?.queued
                        ? 'PDF download ho gayi. Count locally save ho gaya, backend sync automatic hoga.'
                        : 'PDF download ho gayi aur count update ho gaya.',
                    trackedDownloadAction?.queued ? 'info' : 'success'
                );
            } catch (error) {
                console.error('Error generating PDF:', error);
                setActionFeedback('PDF download nahi ho paayi. Please try again.', 'error');
            } finally {
                setButtonBusy(button, false);
            }
        });
    }

    // ─── Browser Print ────────────────────────────────────────────────────────
    document.getElementById('BrowserPrint').addEventListener('click', async function (e) {
        const button = e.currentTarget;
        // Browser print never asks /get-pdf, so the server is asked first:
        // a held report (negative booking wallet) is not printed. The window
        // is opened inside the click (popup blockers) and filled only after.
        const reservedPrintWindow = window.open('', '_blank');
        if (!(await rf1ReportMayLeave())) {
            try { reservedPrintWindow?.close(); } catch (_) {}
            return;
        }
        setButtonBusy(button, true, 'Opening...');
        setActionFeedback('Print preview open ho raha hai...', 'info', { autoHideMs: 0 });
        try {
            const containerNode = document.getElementById('container');
            const signoffNode   = document.querySelector('.signed-off-div');
            const cssContent    = document.getElementById('stying')?.innerHTML || '';

            const printHtml = `
                <div class="print-wrapper">
                    ${containerNode ? containerNode.outerHTML : ''}
                    ${signoffNode ? signoffNode.outerHTML : ''}
                </div>
            `;

            const printFontFamily = activePrintPrefs?.selectedFontFamily
                ? `"${activePrintPrefs.selectedFontFamily}", "Segoe UI", Arial, sans-serif`
                : `'Segoe UI', Arial, Helvetica, sans-serif`;
            const printBodyFontSize = (activePrintPrefs?.hasUserSavedPrintSettings && Number.isFinite(Number(activePrintPrefs?.selectedFontSize)))
                ? Math.max(8, Math.min(20, Number(activePrintPrefs.selectedFontSize)))
                : 12;
            const printRowPadY = (activePrintPrefs?.hasUserSavedPrintSettings && Number.isFinite(Number(activePrintPrefs?.RowSpacing)))
                ? computeRf1RowPadY(activePrintPrefs.RowSpacing)
                : computeRf1RowPadY(7);
            const hidePrintCats = Boolean(activePrintPrefs?.hideCategories);
            const hidePrintThead = Boolean(activePrintPrefs?.hideTableHeadings);
            const showPrintInvest = activePrintPrefs?.showInvestExplicit
                ? (activePrintPrefs.showInvest !== false)
                : true;

            const printStyles = `
                ${cssContent}

                @page {
                    size: A4 portrait;
                    margin: 8mm 10mm 8mm 10mm;
                }

                * {
                    -webkit-print-color-adjust: exact !important;
                    print-color-adjust: exact !important;
                    box-sizing: border-box !important;
                }

                body {
                    font-family: ${printFontFamily} !important;
                    margin: 0 !important;
                    padding: 0 !important;
                    background: #ffffff !important;
                    color: #0f172a !important;
                    width: 100% !important;
                    font-variant-numeric: tabular-nums !important;
                }

                .print-wrapper,
                #reportFormat1Root {
                    width: 100% !important;
                    margin: 0 auto !important;
                    padding: 0 !important;
                    background: #ffffff !important;
                }

                .container-format1 {
                    width: 100% !important;
                    max-width: 100% !important;
                    margin: 0 !important;
                    padding: 0 !important;
                    border: none !important;
                    box-shadow: none !important;
                    border-radius: 0 !important;
                }

                .container22 {
                    width: 100% !important;
                    min-width: 0 !important;
                }

                .download-pdf-div,
                .downloadDiv,
                .wrong,
                .delete-btn,
                .deletion,
                .popup-modal,
                #modal,
                #loadingOverlay,
                .action-feedback-message,
                .page-boot-loader,
                .container22 > .header {
                    display: none !important;
                }

                /* Format 1 Header Card: strictly locked to 10px */
                .report-details {
                    width: 100% !important;
                    margin: 0 0 8px 0 !important;
                }

                .report-details-innerDiv2,
                .report-details-innerDiv2 * {
                    font-size: 10px !important;
                    line-height: 1.22 !important;
                    font-family: ${printFontFamily} !important;
                }

                .report-details-innerDiv2 {
                    width: 100% !important;
                    display: flex !important;
                    align-items: stretch !important;
                    justify-content: space-between !important;
                    border: 1px solid #cbd5e1 !important;
                    border-top: 2.5px solid #1e3a5f !important;
                    border-radius: 4px !important;
                    background: #f8fafc !important;
                    padding: 0 !important;
                    overflow: hidden !important;
                }

                /* Patient details: label/value grid (label column = longest label, fixed 10px gap) */
                .format1left2 {
                    flex: 1 1 0 !important;
                    min-width: 0 !important;
                    width: auto !important;
                    padding: 5px 12px !important;
                    display: grid !important;
                    grid-template-columns: max-content minmax(0, 1fr) !important;
                    column-gap: 10px !important;
                    row-gap: 1.5px !important;
                    align-items: baseline !important;
                    align-content: center !important;
                }

                .format1left2 > .format1-infor-div {
                    display: contents !important;
                }

                /* Rows hidden for 1-layer labs / by settings stay hidden inside the grid */
                .format1left2 > [style*="display: none"],
                .format1left2 > [style*="display:none"] {
                    display: none !important;
                }

                .format1left2 .format1-tags,
                .format1left2 .rf1-invest-label {
                    width: auto !important;
                    min-width: 0 !important;
                    white-space: nowrap !important;
                }

                .report-details-innerDiv2 .format1left2 .rf1-patient-name {
                    font-size: 11px !important;
                    font-weight: 800 !important;
                    color: #0b1f3a !important;
                    letter-spacing: 0.02em !important;
                }

                .format1-infor-div {
                    display: flex !important;
                    align-items: flex-start !important;
                    gap: 6px !important;
                    margin: 0 !important;
                    padding: 0 !important;
                    width: 100% !important;
                    max-width: 100% !important;
                }

                .format1-tags {
                    width: 80px !important;
                    min-width: 80px !important;
                    flex-shrink: 0 !important;
                    font-weight: 600 !important;
                    color: #475569 !important;
                }

                .format1-infor-div .value {
                    flex: 1 1 auto !important;
                    min-width: 0 !important;
                    color: #0f172a !important;
                    word-break: normal !important;
                    overflow-wrap: break-word !important;
                }

                .rf1-patient-name {
                    font-weight: 700 !important;
                    text-transform: uppercase;
                }

                .format1-right2 {
                    position: static !important;
                    transform: none !important;
                    flex: 0 0 242px !important;
                    width: 242px !important;
                    max-width: 44% !important;
                    border-left: 1px solid #cbd5e1 !important;
                    padding: 5px 12px !important;
                    display: grid !important;
                    grid-template-columns: max-content minmax(0, 1fr) !important;
                    column-gap: 10px !important;
                    row-gap: 1.5px !important;
                    align-items: baseline !important;
                    align-content: center !important;
                    background: #ffffff !important;
                }

                /* Timestamp rows share one label column (fixed 10px gap in any font) */
                .format1-right2 > .format1-registered-div2 {
                    display: contents !important;
                }

                .format1-right2 > :not(.format1-registered-div2) {
                    grid-column: 1 / -1 !important;
                }

                .format1-right2 > [style*="display: none"],
                .format1-right2 > [style*="display:none"] {
                    display: none !important;
                }

                .rf1-barcode-band {
                    display: flex !important;
                    align-items: center !important;
                    justify-content: space-between !important;
                    gap: 8px !important;
                    padding-bottom: 3px !important;
                    margin-bottom: 1px !important;
                    border-bottom: 1px dashed #cbd5e1 !important;
                }

                #barcodeImage {
                    width: 112px !important;
                    height: 20px !important;
                    object-fit: fill !important;
                    display: block !important;
                }

                .rf1-accession-id {
                    font-weight: 700 !important;
                    color: #1e3a5f !important;
                    white-space: nowrap !important;
                }

                .format1-registered-div2 {
                    display: flex !important;
                    align-items: baseline !important;
                    gap: 6px !important;
                    width: 100% !important;
                    margin: 0 !important;
                }

                .format1-registeration-tag2 {
                    width: auto !important;
                    min-width: 0 !important;
                    white-space: nowrap !important;
                    flex-shrink: 0 !important;
                    font-weight: 600 !important;
                    color: #475569 !important;
                }

                .format1-time-div {
                    flex: 1 1 auto !important;
                    display: flex !important;
                    justify-content: space-between !important;
                    white-space: nowrap !important;
                }

                .rf1-header-invest {
                    width: 100% !important;
                    display: ${showPrintInvest ? 'contents' : 'none'} !important;
                    align-items: flex-start !important;
                    gap: 6px !important;
                    padding-top: 3px !important;
                    margin-top: 1px !important;
                    border-top: 1px dashed #cbd5e1 !important;
                }

                .rf1-invest-label {
                    width: 76px !important;
                    min-width: 76px !important;
                    flex-shrink: 0 !important;
                    font-weight: 700 !important;
                    color: #0f766e !important;
                    white-space: nowrap !important;
                }

                .rf1-invest-value {
                    flex: 1 1 auto !important;
                    min-width: 0 !important;
                    color: #0f172a !important;
                    font-weight: 600 !important;
                    word-break: break-word !important;
                    overflow-wrap: anywhere !important;
                }

                .click.qr-div {
                    position: static !important;
                    flex: 0 0 88px !important;
                    border-left: 1px solid #cbd5e1 !important;
                    padding: 4px 6px !important;
                    display: flex !important;
                    flex-direction: column !important;
                    align-items: center !important;
                    justify-content: center !important;
                    background: #f8fafc !important;
                }

                .click.qr-div.sign,
                .sign {
                    display: none !important;
                }

                #qrimg {
                    width: 52px !important;
                    height: 52px !important;
                    object-fit: contain !important;
                }

                .report-details-innerDiv2 .qr-div .branding,
                .report-details-innerDiv2 .qr-div .branding * {
                    font-size: 7px !important;
                    line-height: 1.2 !important;
                    white-space: nowrap !important;
                }

                /* Headings */
                .section {
                    margin-bottom: 10px !important;
                }

                /* Compact title block — same design as the server PDF engine */
                .headings {
                    display: flex !important;
                    flex-direction: column !important;
                    gap: 0 !important;
                    margin: 0 !important;
                    text-align: center !important;
                    break-inside: avoid !important;
                    page-break-inside: avoid !important;
                    break-after: avoid !important;
                    page-break-after: avoid !important;
                }

                .category-heading {
                    display: ${hidePrintCats ? 'none' : 'block'} !important;
                    font-size: ${(printBodyFontSize + 1.5).toFixed(1)}px !important;
                    line-height: 1.25 !important;
                    font-weight: 700 !important;
                    color: #1e3a5f !important;
                    background: #eef3f9 !important;
                    border: 0 !important;
                    border-top: 2px solid #1e3a5f !important;
                    border-bottom: 1px solid #d5deea !important;
                    border-radius: 3px 3px 0 0 !important;
                    padding: 3px 12px !important;
                    text-align: center !important;
                    margin: 0 !important;
                    letter-spacing: 0.1em !important;
                    text-transform: uppercase !important;
                }

                .table-heading {
                    display: ${hidePrintThead ? 'none' : 'block'} !important;
                    font-size: ${(printBodyFontSize + 0.3).toFixed(1)}px !important;
                    line-height: 1.25 !important;
                    font-weight: 700 !important;
                    color: #0f766e !important;
                    background: #fafbfd !important;
                    border: 0 !important;
                    ${hidePrintCats ? 'border-top: 1px solid #e2e8f0 !important; border-radius: 3px 3px 0 0 !important;' : 'border-radius: 0 !important;'}
                    padding: 2px 12px 2.5px !important;
                    text-align: center !important;
                    margin: 0 !important;
                    letter-spacing: 0.06em !important;
                    text-transform: uppercase !important;
                }

                /* Tables */
                .container2 {
                    width: 100% !important;
                    margin: 0 !important;
                }

                table.test-table {
                    width: 100% !important;
                    table-layout: fixed !important;
                    border-collapse: collapse !important;
                    margin-bottom: 0 !important;
                }

                table.test-table thead {
                    display: ${hidePrintThead ? 'none' : 'table-header-group'} !important;
                    background-color: #eef2f7 !important;
                }

                table.test-table thead th {
                    background-color: #eef2f7 !important;
                    color: #1e3a5f !important;
                    font-size: ${Math.max(9.5, printBodyFontSize - 0.5).toFixed(1)}px !important;
                    font-weight: 700 !important;
                    padding: 6px 8px !important;
                    border-top: 1.5px solid #334155 !important;
                    border-bottom: 1.5px solid #334155 !important;
                    text-align: left !important;
                }

                table.test-table th.deletion,
                table.test-table td.wrong {
                    display: none !important;
                    width: 0 !important;
                }

                table.test-table th:nth-child(2),
                table.test-table td.test-name {
                    width: 36% !important;
                    text-align: left !important;
                    word-break: break-word !important;
                }

                table.test-table th:nth-child(3),
                table.test-table th.valuecell,
                table.test-table td.high-low {
                    width: 20% !important;
                    text-align: left !important;
                    padding-left: 8px !important;
                }

                /* Result value with its H/L chip directly beside it */
                .rf1-result-wrap {
                    display: inline-flex !important;
                    align-items: baseline !important;
                    gap: 5px !important;
                    width: auto !important;
                    max-width: 100% !important;
                    vertical-align: baseline !important;
                }

                .rf1-result-wrap .result-value {
                    display: inline-block !important;
                    min-width: var(--rf1-val-w, 0px) !important;
                    overflow-wrap: anywhere !important;
                }

                .rf1-result-wrap .HL {
                    width: auto !important;
                    min-width: 0 !important;
                    display: inline-flex !important;
                    align-self: center !important;
                }

                table.test-table th:nth-child(4),
                table.test-table td:nth-child(4),
                table.test-table td.unit-cell {
                    width: 14% !important;
                    text-align: left !important;
                    font-size: ${Math.max(9, printBodyFontSize - 0.4).toFixed(1)}px !important;
                }

                table.test-table th:nth-child(5),
                table.test-table td:nth-child(5),
                table.test-table td.reference-cell {
                    width: 30% !important;
                    text-align: left !important;
                    word-break: break-word !important;
                    font-size: ${Math.max(9, printBodyFontSize - 0.4).toFixed(1)}px !important;
                }

                table.test-table thead th:nth-child(5),
                table.test-table thead th.col-ref {
                    text-align: center !important;
                    font-size: ${Math.max(9.5, printBodyFontSize - 0.5).toFixed(1)}px !important;
                }

                table.test-table td.reference-cell {
                    white-space: pre-line !important;
                }

                .container2 table.test-table tbody td.reference-cell {
                    padding-left: var(--rf1-ref-pad, 8px) !important;
                }

                .rf1-ref-text {
                    display: inline-block !important;
                    vertical-align: top !important;
                    max-width: 100% !important;
                    text-align: left !important;
                    white-space: pre-line !important;
                }

                table.test-table tbody {
                    border-bottom: 1.5px solid #334155 !important;
                }

                table.test-table tbody tr {
                    page-break-inside: avoid !important;
                }

                table.test-table td {
                    font-size: ${printBodyFontSize}px !important;
                    padding: ${printRowPadY}px 8px !important;
                    line-height: 1.25 !important;
                    vertical-align: middle !important;
                    border-bottom: 1px solid #edf2f7 !important;
                    color: #1e293b !important;
                }

                table.test-table tbody td.parameter-name-cell {
                    padding-left: 20px !important;
                }

                .multi-parameter-heading-row td {
                    padding-top: ${(printRowPadY + 2).toFixed(2)}px !important;
                    padding-bottom: 1px !important;
                }

                table.test-table tbody tr.multi-parameter-heading-row > td {
                    border-bottom-color: transparent !important;
                }

                /* Method / Instrument line tucked directly under its test */
                .container2 table.test-table tbody tr:has(+ tr > td.details-row) > td {
                    border-bottom-color: transparent !important;
                    padding-bottom: 0.5px !important;
                }

                .container2 table.test-table tbody td.details-row:not(#rf1-x) {
                    padding: 0 8px ${Math.max(1.5, printRowPadY).toFixed(2)}px 8px !important;
                    vertical-align: top !important;
                    line-height: 1.2 !important;
                }

                .details-row .documented-content {
                    padding-left: 0 !important;
                }

                .details-row .documented-content p,
                .details-row .methods {
                    margin: 0 !important;
                }

                .details-row .documented-content > .methods {
                    display: block !important;
                }

                .details-row .methods,
                .details-row .methods * {
                    font-size: ${Math.max(6, printBodyFontSize - 4).toFixed(1)}px !important;
                    color: #64748b !important;
                    font-style: italic !important;
                    font-weight: 400 !important;
                    line-height: 1.2 !important;
                }

                .rf1-end-report {
                    margin: 14px 0 4px 0 !important;
                    text-align: center !important;
                    font-size: 9.5px !important;
                    color: #64748b !important;
                }

                /* Doctor Signatures */
                .signed-off-div {
                    width: 100% !important;
                    max-width: 100% !important;
                    margin: 18px 0 10px 0 !important;
                    padding: 10px 0 0 0 !important;
                    border: none !important;
                    border-top: 1px solid #cbd5e1 !important;
                    box-shadow: none !important;
                    display: block !important;
                }

                .signed-off-div2 {
                    display: flex !important;
                    justify-content: space-between !important;
                    align-items: flex-end !important;
                    gap: 18px !important;
                    width: 100% !important;
                }

                .textspan {
                    font-size: ${Math.max(8.5, printBodyFontSize - 1).toFixed(1)}px !important;
                    line-height: 1.28 !important;
                }
                ${(() => {
                    const effLayout = activeSignatureLayout || activePrintPrefs?.signatureLayout || null;
                    if ((!effLayout?.isCustom && !effLayout?.footer?.isCustom) || !cachedSigLayoutEngine?.buildCustomSignatureStageCss) return '';
                    return cachedSigLayoutEngine.buildCustomSignatureStageCss({
                        containerSelector: '.signed-off-div .signed-off-div2',
                        slotSelector: '.left-sign',
                        layout: effLayout,
                        baseFontSizePx: Math.max(8.5, printBodyFontSize - 1),
                        visibility: {
                            lab: Boolean(reportformatlabsign),
                            doc1: Boolean(reportformatfirstdoctorsign),
                            doc2: Boolean(reportformatseconddoctorsign),
                        },
                    });
                })()}
                ${document.getElementById('labflowLegacyAbnormalStyles')?.textContent || ''}
                ${buildRf1ResultRowCss({
                    HLinred: activePrintPrefs?.HLinred !== false,
                    BoldRow: activePrintPrefs?.BoldRow !== false,
                    HighLow: activePrintPrefs?.HighLow !== false,
                }, '.print-wrapper .container2', `${Math.max(7.5, printBodyFontSize - 3.5).toFixed(1)}px`)}
                .print-wrapper .container2 table.test-table tbody tr > td:nth-child(2),
                .print-wrapper .container2 table.test-table tbody td.is-first-visible-col {
                    padding-left: 8px !important;
                }
                .print-wrapper .container2 table.test-table tbody tr > td.parameter-name-cell {
                    padding-left: 20px !important;
                }

                /* Lay the preview out at the A4 printable width (210mm - 2 × 10mm) so the
                   reference-column measurement below matches the printed page. */
                @media screen {
                    .print-wrapper {
                        width: 190mm !important;
                        margin: 0 auto !important;
                    }
                }
            `;

            const printWindow = reservedPrintWindow && !reservedPrintWindow.closed ? reservedPrintWindow : window.open('', '_blank');
            if (!printWindow) throw new Error('Popup blocked');
            printWindow.document.open();
            printWindow.document.write(`<!DOCTYPE html><html><head><title>Print Report</title>
                <style>${printStyles}</style></head>
                <body>${printHtml}<script>
                    window.addEventListener('load', function () {
                        setTimeout(function () {
                            try { (${rf1AlignReferenceColumnsIn.toString()})(document); } catch (e) {}
                            window.print();
                            window.close();
                        }, 350);
                    });
                </script></body></html>`);
            printWindow.document.close();
            const trackedPrintAction = await trackSuccessfulAction('printDialog');
            setActionFeedback(
                trackedPrintAction?.queued
                    ? 'Print preview open ho gaya. Count locally save ho gaya, backend sync automatic hoga.'
                    : 'Print preview open ho gaya aur count update ho gaya.',
                trackedPrintAction?.queued ? 'info' : 'success'
            );
        } catch (error) {
            console.error('Error opening print preview:', error);
            setActionFeedback('Print preview open nahi ho paaya. Please try again.', 'error');
        } finally {
            setButtonBusy(button, false);
        }
    });

    function hidecontent() {
        if (user.showprintsetting === false) {
            document.getElementById('printsettingbutton').style.display = "none";
        }
        if (user.tenantId.modelType === "1layer") {
            const style = document.getElementById("stying");
            style.textContent += `
            .forhide { display: none !important; }
            `;
            document.querySelectorAll('.forhide').forEach(elem => { elem.style.display = "none"; });
        }
    }
    } catch (error) {
        markPageFailed(error);
    }
})();

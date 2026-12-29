(function () {
    const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i;
    const REPORT_ACTION_KEYS = Object.freeze([
        "viewPdf",
        "downloadPdf",
        "email",
        "sms",
        "whatsappOpen",
        "printDialog",
    ]);
    const DEFAULT_COUNTERS = Object.freeze({
        viewPdf: 0,
        downloadPdf: 0,
        email: 0,
        sms: 0,
        whatsappOpen: 0,
        printDialog: 0,
    });
    const DEFAULT_HISTORY = Object.freeze(
        Object.fromEntries(REPORT_ACTION_KEYS.map((key) => [key, []]))
    );
    const ACTION_BUTTON_CONFIG = Object.freeze({
        viewPdf: {
            buttonKey: "viewButton",
            label: "PDF",
            tooltipTitle: "PDF Opens",
        },
        downloadPdf: {
            buttonKey: "downloadButton",
            label: "Download",
            tooltipTitle: "Downloads",
        },
        email: {
            buttonKey: "emailButton",
            // the button opens the shared Send Report dialog (WhatsApp / Email)
            label: "Send Report",
            tooltipTitle: "Emails Sent",
        },
        printDialog: {
            buttonKey: "printButton",
            label: "Browser",
            tooltipTitle: "Print Previews",
        },
    });
    const ACTION_QUEUE_STORAGE_KEY = "labflow.reportActionQueue.v1";
    const ACTION_SYNC_CHANNEL_NAME = "labflow-report-action-sync";

    let tooltipLayer = null;
    let actionSyncChannel = null;

    function ensureHelperStyles() {
        if (typeof document === "undefined") return;
        if (document.getElementById("reportActionHelperStyles")) return;

        const style = document.createElement("style");
        style.id = "reportActionHelperStyles";
        style.textContent = `
            .button-count-badge {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                min-width: 22px;
                height: 22px;
                padding: 0 7px;
                margin-left: 4px;
                border-radius: 999px;
                font-size: 0.72rem;
                font-weight: 800;
                letter-spacing: 0.02em;
                line-height: 1;
                cursor: default;
                user-select: none;
            }
            .report-action-tooltip-layer {
                position: fixed;
                z-index: 10000;
                min-width: 220px;
                max-width: min(92vw, 320px);
                padding: 12px 14px;
                border-radius: 14px;
                background: rgba(15, 23, 42, 0.96);
                color: #f8fafc;
                box-shadow: 0 18px 40px rgba(15, 23, 42, 0.28);
                backdrop-filter: blur(10px);
                opacity: 0;
                pointer-events: none;
                transform: translateY(4px);
                transition: opacity 160ms ease, transform 160ms ease;
            }
            .report-action-tooltip-layer.is-visible {
                opacity: 1;
                transform: translateY(0);
            }
            .report-action-tooltip-title {
                margin: 0 0 8px;
                font-size: 12px;
                font-weight: 700;
                color: #bfdbfe;
                letter-spacing: 0.03em;
                text-transform: uppercase;
            }
            .report-action-tooltip-empty {
                margin: 0;
                font-size: 12px;
                color: #cbd5e1;
            }
            .report-action-tooltip-list {
                display: grid;
                gap: 6px;
                max-height: 240px;
                overflow-y: auto;
                padding-right: 2px;
            }
            .report-action-tooltip-item {
                display: grid;
                grid-template-columns: minmax(0, 1fr) auto;
                gap: 8px;
                align-items: center;
                padding: 7px 8px;
                border-radius: 10px;
                background: rgba(148, 163, 184, 0.12);
                font-size: 12px;
            }
            .report-action-tooltip-date {
                color: #e2e8f0;
                font-weight: 600;
            }
            .report-action-tooltip-time {
                color: #93c5fd;
                font-weight: 700;
                white-space: nowrap;
            }
            .report-action-tooltip-item[data-pending="true"] .report-action-tooltip-time::after {
                content: " Syncing";
                color: #fbbf24;
                font-weight: 700;
            }
            .lf-lh-trigger {
                display: inline-flex;
                align-items: center;
                gap: 6px;
            }
            .lf-lh-caret {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                opacity: 0.72;
                margin-left: 1px;
                transition: transform 110ms ease, opacity 110ms ease;
            }
            .lf-lh-trigger[aria-expanded="true"] .lf-lh-caret {
                transform: rotate(180deg);
                opacity: 1;
            }
            .lf-lh-popover {
                position: fixed;
                z-index: 10060;
                width: 248px;
                max-width: calc(100vw - 16px);
                padding: 6px;
                border-radius: 12px;
                background: rgba(255, 255, 255, 0.98);
                backdrop-filter: blur(12px);
                -webkit-backdrop-filter: blur(12px);
                border: 1px solid rgba(203, 213, 225, 0.95);
                box-shadow: 0 14px 36px -6px rgba(15, 23, 42, 0.2), 0 4px 10px -2px rgba(15, 23, 42, 0.06);
                font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Arial, sans-serif;
                opacity: 0;
                transform: translateY(4px) scale(0.985);
                transform-origin: bottom center;
                pointer-events: none;
                visibility: hidden;
                transition: opacity 70ms ease, transform 70ms cubic-bezier(0.16, 1, 0.3, 1), visibility 0s linear 70ms;
            }
            .lf-lh-popover.is-open {
                opacity: 1;
                transform: translateY(0) scale(1);
                pointer-events: auto;
                visibility: visible;
                transition: opacity 70ms ease, transform 70ms cubic-bezier(0.16, 1, 0.3, 1), visibility 0s linear 0s;
            }
            .lf-lh-pop-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 3px 8px 5px 8px;
                font-size: 9.5px;
                font-weight: 700;
                letter-spacing: 0.07em;
                text-transform: uppercase;
                color: #64748b;
                user-select: none;
            }
            .lf-lh-kbd-hint {
                font-weight: 600;
                letter-spacing: 0.02em;
                color: #94a3b8;
                text-transform: none;
                font-size: 10px;
            }
            .lf-lh-options {
                display: flex;
                flex-direction: column;
                gap: 4px;
            }
            .lf-lh-option {
                width: 100%;
                display: flex;
                align-items: center;
                gap: 9px;
                padding: 8px 9px;
                border-radius: 8px;
                border: 1px solid transparent;
                background: transparent;
                text-align: left;
                cursor: pointer;
                color: #0f172a;
                transition: background-color 60ms ease, border-color 60ms ease, box-shadow 60ms ease;
                outline: none;
            }
            .lf-lh-option:hover,
            .lf-lh-option.is-focused {
                background: #f1f5f9;
                border-color: #cbd5e1;
            }
            .lf-lh-option.is-default.is-focused,
            .lf-lh-option[data-lh-mode="without"].is-focused {
                background: #f0fdfa;
                border-color: #0f766e;
                box-shadow: 0 0 0 1px rgba(15, 118, 110, 0.14);
            }
            .lf-lh-option[data-lh-mode="with"]:hover,
            .lf-lh-option[data-lh-mode="with"].is-focused {
                background: #eff6ff;
                border-color: #2563eb;
                box-shadow: 0 0 0 1px rgba(37, 99, 235, 0.12);
            }
            .lf-lh-opt-icon {
                flex: 0 0 28px;
                width: 28px;
                height: 28px;
                border-radius: 7px;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                background: #f1f5f9;
                color: #334155;
            }
            .lf-lh-option[data-lh-mode="without"] .lf-lh-opt-icon {
                background: #ccfbf1;
                color: #0f766e;
            }
            .lf-lh-option[data-lh-mode="with"] .lf-lh-opt-icon {
                background: #dbeafe;
                color: #1d4ed8;
            }
            .lf-lh-opt-body {
                flex: 1 1 auto;
                min-width: 0;
            }
            .lf-lh-opt-title-row {
                display: flex;
                align-items: center;
                gap: 6px;
                font-size: 12.5px;
                font-weight: 700;
                line-height: 1.25;
                color: #0f172a;
            }
            .lf-lh-default-pill {
                display: inline-flex;
                align-items: center;
                padding: 1px 5px;
                border-radius: 999px;
                font-size: 9.5px;
                font-weight: 700;
                background: #0f766e;
                color: #ffffff;
                letter-spacing: 0.02em;
            }
            .lf-lh-ready-dot {
                display: none;
                width: 6px;
                height: 6px;
                border-radius: 999px;
                background: #10b981;
                box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.2);
                margin-left: auto;
                flex-shrink: 0;
            }
            .lf-lh-option[data-ready="true"] .lf-lh-ready-dot {
                display: inline-block;
            }
            .lf-lh-opt-sub {
                margin-top: 1px;
                font-size: 10.5px;
                font-weight: 500;
                color: #64748b;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            .lf-lh-opt-key {
                flex: 0 0 auto;
                min-width: 18px;
                height: 18px;
                padding: 0 4px;
                border-radius: 4px;
                border: 1px solid #cbd5e1;
                background: #ffffff;
                color: #475569;
                font-size: 10px;
                font-weight: 700;
                display: inline-flex;
                align-items: center;
                justify-content: center;
                line-height: 1;
            }
        `;

        document.head.appendChild(style);
    }

    function ensureTooltipLayer() {
        if (typeof document === "undefined") return null;
        ensureHelperStyles();
        if (tooltipLayer) return tooltipLayer;

        tooltipLayer = document.createElement("div");
        tooltipLayer.className = "report-action-tooltip-layer";
        tooltipLayer.setAttribute("aria-hidden", "true");
        document.body.appendChild(tooltipLayer);

        window.addEventListener("scroll", hideTooltip, true);
        window.addEventListener("resize", hideTooltip);
        return tooltipLayer;
    }

    function normalizeCount(value) {
        const parsed = Number(value);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    }

    function normalizeCounters(counters = {}) {
        return {
            ...DEFAULT_COUNTERS,
            viewPdf: normalizeCount(counters?.viewPdf),
            downloadPdf: normalizeCount(counters?.downloadPdf),
            email: normalizeCount(counters?.email),
            sms: normalizeCount(counters?.sms),
            whatsappOpen: normalizeCount(counters?.whatsappOpen),
            printDialog: normalizeCount(counters?.printDialog),
        };
    }

    function toIsoDateOrNull(value) {
        if (!value) {
            return null;
        }

        const parsed = value instanceof Date ? value : new Date(value);
        return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
    }

    function normalizeHistoryEntries(entries = []) {
        if (!Array.isArray(entries)) {
            return [];
        }

        return entries
            .map((entry) => {
                const clickedAt = toIsoDateOrNull(entry?.clickedAt || entry);
                if (!clickedAt) {
                    return null;
                }

                return {
                    actionId: String(entry?.actionId || "").trim(),
                    clickedAt,
                    pending: Boolean(entry?.pending),
                };
            })
            .filter(Boolean)
            .sort((left, right) => new Date(right.clickedAt) - new Date(left.clickedAt));
    }

    function normalizeActionHistory(history = {}) {
        return {
            ...DEFAULT_HISTORY,
            ...Object.fromEntries(
                REPORT_ACTION_KEYS.map((key) => [key, normalizeHistoryEntries(history?.[key])])
            ),
        };
    }

    function setStatus(statusElement, message = "", type = "info") {
        if (!statusElement) return;

        statusElement.textContent = message || "";
        statusElement.dataset.state = type;
        statusElement.style.display = message ? "block" : "none";
    }

    function isEditableKeyboardTarget(target) {
        if (!(target instanceof HTMLElement)) return false;
        if (target.matches("input, textarea, select, [contenteditable='true']")) return true;
        return Boolean(target.closest(".ck, .ck-editor, .text-dropdown"));
    }

    function bindPageLevelEnterShortcut({ buttonId = "signOff" } = {}) {
        if (typeof document === "undefined") {
            return () => {};
        }

        const handler = (event) => {
            if (event.key !== "Enter") return;
            if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;

            // Enter inside the open Smart Report dialog must not press a page button.
            if (document.querySelector(".sr-overlay")) return;

            const target = event.target instanceof HTMLElement ? event.target : null;
            if (!target || isEditableKeyboardTarget(target) || target.closest("button, a, [role='button']")) {
                return;
            }

            const button = document.getElementById(buttonId);
            if (!button || button.disabled || button.offsetParent === null) {
                return;
            }

            event.preventDefault();
            button.click();
        };

        document.addEventListener("keydown", handler, true);
        return () => document.removeEventListener("keydown", handler, true);
    }

    function sanitizeFileSegment(value, fallback) {
        const cleaned = String(value || "")
            .replace(/[^\w\u0900-\u097F -]/g, "")
            .trim()
            .replace(/\s+/g, "_");

        return cleaned || fallback;
    }

    function buildAttachmentFileName(patientName, bookingId) {
        const safePatientName = sanitizeFileSegment(patientName, "Patient");
        const safeBookingId = sanitizeFileSegment(bookingId, "Report");
        return `${safePatientName}-${safeBookingId}.pdf`;
    }

    function buildReportEmailSubject(report = {}) {
        const bookingId = String(report?.bookingId || "").trim();
        return bookingId
            ? `Report shared from LabFlow | Booking ID ${bookingId}`
            : "Report shared from LabFlow";
    }

    function buildReportEmailBody(report = {}) {
        const lines = [
            "Hello,",
            "",
            "Please find the attached report shared from LabFlow.",
        ];

        if (report?.bookingId) {
            lines.push(`Booking ID: ${String(report.bookingId).trim()}`);
        }

        lines.push(
            "",
            "If you were not expecting this email, you may ignore it.",
            "",
            "Regards,",
            "LabFlow Team"
        );

        return lines.join("\n");
    }

    function resolveDoctorEmail(report = {}) {
        const candidates = [
            report?.contactDefaults?.email,
            report?.savedDoctorEmail,
            report?.latestDoctorEmail,
            report?.savedDoctorMeta?.email,
        ];

        return candidates.find((entry) => SIMPLE_EMAIL_REGEX.test(String(entry || "").trim())) || "";
    }

    function buildShareSummary(counters = {}, options = {}) {
        const { includeZero = false } = options;
        const normalizedCounters = normalizeCounters(counters);
        const summaryParts = [
            { short: "W", count: normalizedCounters.whatsappOpen },
            { short: "E", count: normalizedCounters.email },
            { short: "S", count: normalizedCounters.sms },
        ].filter((entry) => includeZero || entry.count > 0);

        return summaryParts.map((entry) => `${entry.short}${entry.count}`).join(" ");
    }

    function updateButtonLabel(button, baseLabel) {
        if (!button) return;

        const labelNode = button.querySelector("span");
        if (labelNode) {
            labelNode.textContent = baseLabel;
            button.dataset.syncedLabel = baseLabel;
            return;
        }

        button.textContent = baseLabel;
        button.dataset.syncedLabel = baseLabel;
    }

    function formatTooltipParts(value) {
        const isoValue = toIsoDateOrNull(value);
        if (!isoValue) {
            return {
                dateText: "Unknown",
                timeText: "",
            };
        }

        const date = new Date(isoValue);
        return {
            dateText: new Intl.DateTimeFormat("en-IN", {
                day: "2-digit",
                month: "short",
                year: "numeric",
            }).format(date),
            timeText: new Intl.DateTimeFormat("en-IN", {
                hour: "2-digit",
                minute: "2-digit",
                second: "2-digit",
                hour12: true,
            }).format(date),
        };
    }

    function renderTooltipContent(entries = [], title = "Click History") {
        const normalizedEntries = normalizeHistoryEntries(entries);
        const entryMarkup = normalizedEntries.length
            ? `
                <div class="report-action-tooltip-list">
                    ${normalizedEntries.map((entry) => {
                        const { dateText, timeText } = formatTooltipParts(entry.clickedAt);
                        return `
                            <div class="report-action-tooltip-item" data-pending="${entry.pending ? "true" : "false"}">
                                <span class="report-action-tooltip-date">${dateText}</span>
                                <span class="report-action-tooltip-time">${timeText}</span>
                            </div>
                        `;
                    }).join("")}
                </div>
            `
            : `<p class="report-action-tooltip-empty">No clicks recorded yet.</p>`;

        return `
            <div class="report-action-tooltip-title">${title}</div>
            ${entryMarkup}
        `;
    }

    function positionTooltip(triggerElement) {
        const layer = ensureTooltipLayer();
        if (!layer || !triggerElement) return;

        const rect = triggerElement.getBoundingClientRect();
        const layerRect = layer.getBoundingClientRect();
        const top = Math.max(12, rect.top - layerRect.height - 12);
        const left = Math.min(
            window.innerWidth - layerRect.width - 12,
            Math.max(12, rect.left + (rect.width / 2) - (layerRect.width / 2))
        );

        layer.style.top = `${top}px`;
        layer.style.left = `${left}px`;
    }

    function hideTooltip() {
        if (!tooltipLayer) return;
        tooltipLayer.classList.remove("is-visible");
        tooltipLayer.setAttribute("aria-hidden", "true");
    }

    function showTooltip(triggerElement) {
        const layer = ensureTooltipLayer();
        if (!layer || !triggerElement) return;

        layer.innerHTML = renderTooltipContent(
            triggerElement._reportActionHistory || [],
            triggerElement._reportActionTitle || "Click History"
        );
        layer.classList.add("is-visible");
        layer.setAttribute("aria-hidden", "false");
        positionTooltip(triggerElement);
    }

    function attachTooltipHandlers(triggerElement) {
        if (!triggerElement || triggerElement.dataset.tooltipBound === "true") {
            return;
        }

        triggerElement.dataset.tooltipBound = "true";
        triggerElement.addEventListener("mouseenter", () => showTooltip(triggerElement));
        triggerElement.addEventListener("mouseleave", hideTooltip);
    }

    function ensureCountBadge(button) {
        if (!button) return null;

        let badge = button.querySelector(".button-count-badge");
        if (!badge) {
            badge = document.createElement("strong");
            badge.className = "button-count-badge";
            badge.setAttribute("aria-hidden", "true");
            button.appendChild(badge);
        }

        attachTooltipHandlers(badge);
        return badge;
    }

    function updateActionBadge(button, { label, count, historyEntries, tooltipTitle }) {
        if (!button) return;

        updateButtonLabel(button, label);

        const badge = ensureCountBadge(button);
        if (!badge) return;

        badge.textContent = String(normalizeCount(count));
        badge.title = "";
        badge._reportActionHistory = normalizeHistoryEntries(historyEntries);
        badge._reportActionTitle = tooltipTitle;
    }

    function applyActionCounts({ viewButton, downloadButton, emailButton, printButton, counters, actionHistory }) {
        ensureHelperStyles();

        const normalizedCounters = normalizeCounters(counters);
        const normalizedHistory = normalizeActionHistory(actionHistory);
        const buttonMap = {
            viewButton,
            downloadButton,
            emailButton,
            printButton,
        };

        Object.entries(ACTION_BUTTON_CONFIG).forEach(([actionKey, config]) => {
            updateActionBadge(buttonMap[config.buttonKey], {
                label: config.label,
                count: normalizedCounters[actionKey],
                historyEntries: normalizedHistory[actionKey],
                tooltipTitle: config.tooltipTitle,
            });
        });
    }

    function createActionRequestId(action) {
        if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
            return `${action || "action"}-${crypto.randomUUID()}`;
        }

        return `${action || "action"}-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
    }

    function safeJsonParse(value, fallback = {}) {
        try {
            return JSON.parse(value);
        } catch {
            return fallback;
        }
    }

    function getQueuedActions() {
        if (typeof localStorage === "undefined") {
            return [];
        }

        const queued = safeJsonParse(localStorage.getItem(ACTION_QUEUE_STORAGE_KEY), []);
        return Array.isArray(queued) ? queued : [];
    }

    function saveQueuedActions(queue) {
        if (typeof localStorage === "undefined") {
            return;
        }

        localStorage.setItem(ACTION_QUEUE_STORAGE_KEY, JSON.stringify(queue));
    }

    function enqueueAction(actionItem) {
        const queue = getQueuedActions();
        if (queue.some((entry) => entry?.clientActionId === actionItem?.clientActionId)) {
            return;
        }

        queue.push(actionItem);
        saveQueuedActions(queue);
    }

    function removeQueuedAction(clientActionId) {
        if (!clientActionId) return;

        const nextQueue = getQueuedActions().filter((entry) => entry?.clientActionId !== clientActionId);
        saveQueuedActions(nextQueue);
    }

    function matchesQueuedReport(entry, { reportId, bookingId } = {}) {
        if (!entry) return false;
        if (reportId && entry.reportId && String(entry.reportId) === String(reportId)) return true;
        if (bookingId && entry.bookingId && String(entry.bookingId) === String(bookingId)) return true;
        return false;
    }

    function mergeQueuedActionStats({ reportId, bookingId, actionCounters, actionHistory } = {}) {
        const mergedCounters = normalizeCounters(actionCounters);
        const mergedHistory = normalizeActionHistory(actionHistory);
        const queuedItems = getQueuedActions().filter((entry) => matchesQueuedReport(entry, { reportId, bookingId }));

        queuedItems.forEach((entry) => {
            const actionKey = entry?.action;
            if (!REPORT_ACTION_KEYS.includes(actionKey)) {
                return;
            }

            const alreadyIncluded = mergedHistory[actionKey].some(
                (historyEntry) => historyEntry.actionId && historyEntry.actionId === entry.clientActionId
            );

            if (!alreadyIncluded) {
                mergedHistory[actionKey] = normalizeHistoryEntries([
                    {
                        actionId: entry.clientActionId,
                        clickedAt: entry.createdAt,
                        pending: true,
                    },
                    ...mergedHistory[actionKey],
                ]);
            }

            mergedCounters[actionKey] = Math.max(
                mergedCounters[actionKey],
                mergedHistory[actionKey].length
            );
        });

        return {
            actionCounters: mergedCounters,
            actionHistory: mergedHistory,
        };
    }

    function getActionSyncChannel() {
        if (typeof BroadcastChannel === "undefined") {
            return null;
        }

        if (!actionSyncChannel) {
            actionSyncChannel = new BroadcastChannel(ACTION_SYNC_CHANNEL_NAME);
        }

        return actionSyncChannel;
    }

    function broadcastActionSync(payload) {
        const channel = getActionSyncChannel();
        if (!channel) return;

        channel.postMessage({
            type: "report-action-sync",
            ...payload,
        });
    }

    function subscribeToActionUpdates(callback) {
        const channel = getActionSyncChannel();
        if (!channel || typeof callback !== "function") {
            return () => {};
        }

        const handler = (event) => {
            if (event?.data?.type !== "report-action-sync") {
                return;
            }

            callback(event.data);
        };

        channel.addEventListener("message", handler);
        return () => channel.removeEventListener("message", handler);
    }

    function createHttpError(message, statusCode) {
        const error = new Error(message || "Request failed.");
        error.statusCode = Number(statusCode) || 0;
        error.retryable = !error.statusCode || error.statusCode >= 500;
        return error;
    }

    function wait(delayMs) {
        return new Promise((resolve) => setTimeout(resolve, delayMs));
    }

    async function postJsonWithRetry(url, body, options = {}) {
        const {
            retries = 0,
            retryDelayMs = 400,
            topLoaderSilent = false,
        } = options;

        let attempt = 0;
        while (attempt <= retries) {
            try {
                const response = await fetch(url, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(body),
                    ...(topLoaderSilent ? { __topLoaderSilent: true } : {}),
                });

                const rawText = await response.text().catch(() => "");
                const payload = rawText ? safeJsonParse(rawText, {}) : {};

                if (!response.ok) {
                    throw createHttpError(
                        payload?.message || payload?.error || rawText || "Request failed.",
                        response.status
                    );
                }

                return payload;
            } catch (error) {
                const normalizedError = error?.statusCode ? error : createHttpError(error?.message, 0);
                if (attempt >= retries || !normalizedError.retryable) {
                    throw normalizedError;
                }

                await wait(retryDelayMs * (attempt + 1));
                attempt += 1;
            }
        }

        throw createHttpError("Request failed.", 0);
    }

    function buildOptimisticActionState({
        reportId,
        bookingId,
        action,
        clientActionId,
        currentCounters,
        currentHistory,
        clickedAt,
    }) {
        const optimisticCounters = normalizeCounters(currentCounters);
        const optimisticHistory = normalizeActionHistory(currentHistory);

        optimisticCounters[action] = normalizeCount(optimisticCounters[action]) + 1;
        optimisticHistory[action] = normalizeHistoryEntries([
            {
                actionId: clientActionId,
                clickedAt,
                pending: true,
            },
            ...optimisticHistory[action],
        ]);

        return mergeQueuedActionStats({
            reportId,
            bookingId,
            actionCounters: optimisticCounters,
            actionHistory: optimisticHistory,
        });
    }

    async function trackAction({
        reportId,
        bookingId,
        action,
        clientActionId = createActionRequestId(action),
        currentCounters = {},
        currentHistory = {},
        queueOnFailure = true,
        retries = 2,
    }) {
        try {
            const payload = await postJsonWithRetry(
                "/api/v1/user/report-action",
                {
                    reportId,
                    bookingId,
                    action,
                    clientActionId,
                },
                { retries, topLoaderSilent: true }
            );

            removeQueuedAction(clientActionId);

            const mergedState = mergeQueuedActionStats({
                reportId,
                bookingId,
                actionCounters: payload?.data?.actionCounters || payload?.actionCounters,
                actionHistory: payload?.data?.actionHistory || payload?.actionHistory,
            });

            broadcastActionSync({
                reportId,
                bookingId,
                ...mergedState,
            });

            return {
                ...payload?.data,
                ...mergedState,
                clientActionId,
                queued: false,
                alreadyRecorded: Boolean(payload?.data?.alreadyRecorded || payload?.alreadyRecorded),
            };
        } catch (error) {
            if (!queueOnFailure || !error?.retryable) {
                throw error;
            }

            const createdAt = new Date().toISOString();
            enqueueAction({
                reportId,
                bookingId,
                action,
                clientActionId,
                createdAt,
            });

            const optimisticState = buildOptimisticActionState({
                reportId,
                bookingId,
                action,
                clientActionId,
                currentCounters,
                currentHistory,
                clickedAt: createdAt,
            });

            broadcastActionSync({
                reportId,
                bookingId,
                ...optimisticState,
            });

            return {
                ...optimisticState,
                clientActionId,
                queued: true,
                localEntry: {
                    actionId: clientActionId,
                    clickedAt: createdAt,
                    pending: true,
                },
                message: "Action saved locally and will sync automatically.",
            };
        }
    }

    async function fetchActionStats({ reportId, bookingId }) {
        const payload = await postJsonWithRetry(
            "/api/v1/user/report-action-stats",
            { reportId, bookingId },
            { retries: 1, topLoaderSilent: true }
        );

        return {
            ...(payload?.data || {}),
            ...mergeQueuedActionStats({
                reportId,
                bookingId,
                actionCounters: payload?.data?.actionCounters || payload?.actionCounters,
                actionHistory: payload?.data?.actionHistory || payload?.actionHistory,
            }),
        };
    }

    async function flushPendingActions({ reportId, bookingId, onSynced } = {}) {
        const queuedActions = getQueuedActions().filter((entry) => matchesQueuedReport(entry, { reportId, bookingId }));
        const syncResults = [];

        for (const queuedAction of queuedActions) {
            try {
                const syncedState = await trackAction({
                    reportId: queuedAction.reportId,
                    bookingId: queuedAction.bookingId,
                    action: queuedAction.action,
                    clientActionId: queuedAction.clientActionId,
                    queueOnFailure: false,
                    retries: 1,
                });

                removeQueuedAction(queuedAction.clientActionId);
                if (typeof onSynced === "function") {
                    onSynced(syncedState);
                }

                syncResults.push(syncedState);
            } catch (error) {
                syncResults.push({
                    clientActionId: queuedAction.clientActionId,
                    error,
                });
            }
        }

        return syncResults;
    }

    async function sendPdfByEmail({ email, pdfUrl, pdfBlob, report, clientActionId, includeExternal }) {
        const normalizedEmail = String(email || "").trim().toLowerCase();
        if (!SIMPLE_EMAIL_REGEX.test(normalizedEmail)) {
            throw new Error("Please enter a valid email address.");
        }

        let resolvedPdfBlob = pdfBlob || null;
        if (!resolvedPdfBlob) {
            const pdfResponse = await fetch(pdfUrl, { __topLoaderSilent: true });
            if (!pdfResponse.ok) {
                throw new Error("PDF file prepare nahi ho paayi. Please try again.");
            }
            resolvedPdfBlob = await pdfResponse.blob();
        }

        const resolvedClientActionId = String(clientActionId || createActionRequestId("email")).trim();
        const fileName = buildAttachmentFileName(report?.patientName, report?.bookingId);
        const formData = new FormData();
        formData.append("pdf", resolvedPdfBlob, fileName);
        formData.append("email", normalizedEmail);
        formData.append(
            "subject",
            buildReportEmailSubject(report)
        );
        formData.append(
            "body",
            buildReportEmailBody(report)
        );
        formData.append("reportId", report?._id || report?.reportId || "");
        formData.append("bookingId", report?.bookingId || "");
        formData.append("patientName", report?.patientName || "");
        formData.append("clientActionId", resolvedClientActionId);
        const resolvedIncludeExternal =
            includeExternal !== undefined
                ? Boolean(includeExternal)
                : window.__labflowShareIncludeExternal !== undefined
                ? Boolean(window.__labflowShareIncludeExternal)
                : true;
        formData.append("includeExternal", resolvedIncludeExternal ? "true" : "false");

        const response = await fetch("/api/v1/user/send-email", {
            method: "POST",
            body: formData,
            __topLoaderSilent: true,
        });

        const rawText = await response.text().catch(() => "");
        const payload = rawText ? safeJsonParse(rawText, {}) : {};
        if (!response.ok) {
            throw createHttpError(
                payload?.error
                || payload?.message
                || rawText
                || "Internet weak hai, email send nahi hua. Please try again.",
                response.status
            );
        }

        const mergedState = mergeQueuedActionStats({
            reportId: report?._id || report?.reportId || "",
            bookingId: report?.bookingId || "",
            actionCounters: payload?.actionCounters,
            actionHistory: payload?.actionHistory,
        });

        broadcastActionSync({
            reportId: report?._id || report?.reportId || "",
            bookingId: report?.bookingId || "",
            ...mergedState,
        });

        return {
            ...payload,
            ...mergedState,
            clientActionId: resolvedClientActionId,
            emailSentCount: normalizeCount(payload?.emailSentCount ?? payload?.actionCounters?.email),
        };
    }

    let cachedClinicalEvalFn = null;
    let clinicalEvalPromise = null;

    async function loadClinicalRangeEvaluator() {
        if (typeof cachedClinicalEvalFn === "function") return cachedClinicalEvalFn;
        if (!clinicalEvalPromise) {
            clinicalEvalPromise = (async () => {
                const candidateOrigins = [];
                if (typeof BASE_URL === "string" && BASE_URL) candidateOrigins.push(BASE_URL);
                if (typeof window !== "undefined" && window.location?.origin && !candidateOrigins.includes(window.location.origin)) {
                    candidateOrigins.push(window.location.origin);
                }
                for (const origin of candidateOrigins) {
                    try {
                        const mod = await import(`${origin}/js/clinicalRangeEvaluator.mjs?v=3`);
                        if (typeof mod?.evaluateClinicalReferenceFlag === "function") {
                            cachedClinicalEvalFn = mod.evaluateClinicalReferenceFlag;
                            return cachedClinicalEvalFn;
                        }
                    } catch (err) {
                        console.warn("[ReportActionHelpers] Could not load clinicalRangeEvaluator.mjs:", err?.message || err);
                    }
                }
                return null;
            })();
        }
        return clinicalEvalPromise;
    }

    function stripPlainHtmlText(raw) {
        return String(raw ?? "")
            .replace(/<br\s*\/?>/gi, "\n")
            .replace(/<!--[\s\S]*?-->|<\/?[a-zA-Z][^<>]*>/g, " ")
            .replace(/\s+/g, " ")
            .trim();
    }

    function evaluateLegacyTestAbnormal(test = {}, report = {}) {
        const value = test?.value ?? test?.result ?? test?.currentvalue ?? "";
        const reference = test?.reference ?? test?.normalRange ?? test?.text ?? "";
        const testName = stripPlainHtmlText(test?.testName || test?.Name || "");
        const dbFlag = /^(?:H|L)$/i.test(String(test?.highLow || "").trim())
            ? String(test.highLow).trim().toUpperCase()
            : "";
        const dbIsAbnormal = Boolean(test?.isBold || test?.isAbnormal || dbFlag);

        if (typeof cachedClinicalEvalFn === "function") {
            return cachedClinicalEvalFn({
                value,
                reference,
                testName,
                gender: report?.gender || "",
                age: report?.year || "",
                referenceType: test?.referenceType || "",
                dbIsAbnormal,
                dbFlag,
            });
        }

        // Fallback if .mjs failed to load over network
        const valStr = String(value ?? "").trim();
        const refStr = stripPlainHtmlText(reference);
        if (!valStr) return { isAbnormal: false, flag: "", isNumeric: false };
        const cleanVal = valStr.replace(/,/g, "").trim();
        const numVal = /^-?\d+(?:\.\d+)?$/.test(cleanVal) ? Number(cleanVal) : NaN;
        if (Number.isFinite(numVal) && refStr) {
            const cleanRef = refStr.replace(/,/g, "");
            const rangeMatch = cleanRef.match(/([+-]?\d+(?:\.\d+)?)\s*(?:-|–|—|\bto\b)\s*([+-]?\d+(?:\.\d+)?)/i);
            if (rangeMatch) {
                const lo = parseFloat(rangeMatch[1]);
                const hi = parseFloat(rangeMatch[2]);
                if (Number.isFinite(lo) && Number.isFinite(hi) && lo <= hi) {
                    if (numVal < lo) return { isAbnormal: true, flag: "L", isNumeric: true };
                    if (numVal > hi) return { isAbnormal: true, flag: "H", isNumeric: true };
                    return { isAbnormal: false, flag: "", isNumeric: true };
                }
            }
            const upperMatch = cleanRef.match(/^(?:<=|<|up\s*to)\s*([+-]?\d+(?:\.\d+)?)/i);
            if (upperMatch && numVal > parseFloat(upperMatch[1])) {
                return { isAbnormal: true, flag: "H", isNumeric: true };
            }
            const lowerMatch = cleanRef.match(/^(?:>=|>)\s*([+-]?\d+(?:\.\d+)?)/i);
            if (lowerMatch && numVal < parseFloat(lowerMatch[1])) {
                return { isAbnormal: true, flag: "L", isNumeric: true };
            }
        }
        return { isAbnormal: dbIsAbnormal, flag: dbIsAbnormal ? dbFlag : "", isNumeric: Number.isFinite(numVal) };
    }

    function applyLegacyAbnormalHighlightStyles({
        HighLow = true,
        HLinred = true,
        BoldRow = true,
    } = {}) {
        if (typeof document === "undefined") return;
        let styleEl = document.getElementById("labflowLegacyAbnormalStyles");
        if (!styleEl) {
            styleEl = document.createElement("style");
            styleEl.id = "labflowLegacyAbnormalStyles";
            (document.head || document.body).appendChild(styleEl);
        }

        const boldWeight = BoldRow ? "700" : "400";
        const rowBg = HLinred ? "rgba(254, 226, 226, 0.72)" : "rgba(241, 245, 249, 0.90)";
        const rowTextColor = HLinred ? "#7f1d1d" : "#0f172a";
        const valueTextColor = HLinred ? "#b91c1c" : "#0f172a";
        const stripeColor = HLinred ? "#dc2626" : "#1e3a5f";
        const badgeBg = HLinred ? "#fee2e2" : "#e2e8f0";
        const badgeColor = HLinred ? "#991b1b" : "#0f172a";
        const badgeBorder = HLinred ? "#ef4444" : "#94a3b8";

        styleEl.textContent = `
            table.test-table tbody tr.is-normal-row td,
            table.test-table tbody tr.is-normal-row td.high-low,
            table.test-table tbody tr.is-normal-row .test-name-cell,
            table.test-table tbody tr.is-normal-row .result-value,
            table.sec-tbl tbody tr.is-normal-row td {
                font-weight: 400 !important;
                color: #1e293b !important;
                background-color: transparent !important;
            }
            table.test-table tbody tr td:nth-child(2) {
                border-left: 3px solid transparent;
                padding-left: 6px;
            }
            table.test-table tbody tr.abnormal-result-row td,
            table.test-table tbody tr.BoldRow td,
            table.sec-tbl tbody tr.row-abn td,
            table.sec-tbl tbody tr.BoldRow td {
                background-color: ${rowBg} !important;
                color: ${rowTextColor} !important;
                font-weight: ${boldWeight} !important;
            }
            table.test-table tbody tr.abnormal-result-row td *,
            table.test-table tbody tr.BoldRow td *,
            table.sec-tbl tbody tr.row-abn td *,
            table.sec-tbl tbody tr.BoldRow td * {
                font-weight: ${boldWeight} !important;
                color: ${rowTextColor} !important;
            }
            table.test-table tbody tr.abnormal-result-row td.high-low .result-value,
            table.test-table tbody tr.BoldRow td.high-low .result-value,
            table.test-table tbody tr.abnormal-result-row td.high-low > span:last-child,
            table.test-table tbody tr.BoldRow td.high-low > span:last-child {
                color: ${valueTextColor} !important;
                font-weight: ${boldWeight} !important;
            }
            table.test-table tbody tr.abnormal-result-row td:nth-child(2),
            table.test-table tbody tr.BoldRow td:nth-child(2),
            table.sec-tbl tbody tr.row-abn td:first-child,
            table.sec-tbl tbody tr.BoldRow td:first-child {
                border-left: 3px solid ${stripeColor} !important;
                padding-left: 6px !important;
            }
            table.test-table tbody tr.abnormal-result-row .methods,
            table.test-table tbody tr.abnormal-result-row .methods *,
            table.test-table tbody tr.BoldRow .methods,
            table.test-table tbody tr.BoldRow .methods * {
                font-weight: 400 !important;
                color: #565656 !important;
            }
            td .HL span.high-low-marker,
            td .hl-tag {
                display: ${HighLow ? "inline-flex" : "none"} !important;
                align-items: center !important;
                justify-content: center !important;
                min-width: 18px;
                height: 15px;
                padding: 0 4px !important;
                margin-right: 4px !important;
                border-radius: 3px !important;
                font-size: 9px !important;
                font-weight: 800 !important;
                line-height: 1 !important;
                background-color: ${badgeBg} !important;
                color: ${badgeColor} !important;
                border: 1px solid ${badgeBorder} !important;
                vertical-align: middle !important;
            }
            td .HL span.high-low-marker:empty,
            td .hl-tag:empty {
                display: none !important;
            }
        `;
    }

    async function fetchAndApplyLegacyPrintSettings(reportId) {
        const defaults = { HighLow: true, HLinred: true, BoldRow: true };
        try {
            if (!reportId) {
                applyLegacyAbnormalHighlightStyles(defaults);
                return defaults;
            }
            const res = await fetch("/api/v1/user/getting-pdf-data", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ reportId }),
                __topLoaderSilent: true,
            });
            if (!res.ok) {
                applyLegacyAbnormalHighlightStyles(defaults);
                return defaults;
            }
            const data = await res.json();
            const hasSaved = Boolean(data?.hasUserSavedPrintSettings);
            const hasExplicitInvest = Boolean(data?.showInvestExplicit);
            const prefs = {
                HighLow: hasSaved && data?.HighLow !== undefined ? Boolean(data.HighLow) : true,
                HLinred: hasSaved && data?.HLinred !== undefined ? Boolean(data.HLinred) : true,
                BoldRow: hasSaved && data?.BoldRow !== undefined ? Boolean(data.BoldRow) : true,
                selectedFontSize: data?.selectedFontSize,
                selectedFontFamily: data?.selectedFontFamily,
                RowSpacing: data?.RowSpacing,
                LeftsignPd: data?.LeftsignPd,
                Rightsignpd: data?.Rightsignpd,
                signatureLayout: data?.signatureLayout || null,
                showInvest: hasExplicitInvest ? Boolean(data?.showInvest ?? true) : true,
                showInvestExplicit: hasExplicitInvest,
                hideCategories: Boolean(data?.hideCategories),
                hideTableHeadings: Boolean(data?.hideTableHeadings),
                hasUserSavedPrintSettings: hasSaved,
            };
            applyLegacyAbnormalHighlightStyles(prefs);
            const sigLayout = data?.signatureLayout;
            if (sigLayout && (sigLayout.isCustom || sigLayout.footer?.isCustom)) {
                const footerStageEl = document.querySelector(".signed-off-div2");
                if (footerStageEl && !footerStageEl.closest("#oh5PageRoot")) {
                    const safeBodyPx = Number(data?.selectedFontSize) || 12;
                    applySignatureLayoutToFooterContainer(footerStageEl, sigLayout, {
                        baseFontSizePx: Math.max(8.5, safeBodyPx - 1),
                    }).catch(() => {});
                }
            }
            return prefs;
        } catch {
            applyLegacyAbnormalHighlightStyles(defaults);
            return defaults;
        }
    }

    let cachedSelectiveMod = null;
    let selectiveModPromise = null;
    let activeSelectiveState = { active: false, manifest: null };

    async function loadSelectiveReportEngine() {
        if (cachedSelectiveMod) return cachedSelectiveMod;
        if (!selectiveModPromise) {
            selectiveModPromise = (async () => {
                const candidateOrigins = [];
                if (typeof BASE_URL === "string" && BASE_URL) candidateOrigins.push(BASE_URL);
                if (typeof window !== "undefined" && window.location?.origin && !candidateOrigins.includes(window.location.origin)) {
                    candidateOrigins.push(window.location.origin);
                }
                for (const origin of candidateOrigins) {
                    try {
                        const mod = await import(`${origin}/js/selectiveReportEngine.mjs?v=2`);
                        if (typeof mod?.filterReportBySelection === "function") {
                            cachedSelectiveMod = mod;
                            return mod;
                        }
                    } catch (err) {
                        console.warn("[ReportActionHelpers] Could not load selectiveReportEngine.mjs:", err?.message || err);
                    }
                }
                return null;
            })();
        }
        return selectiveModPromise;
    }

    function setActiveSelectiveState(active, manifest = null) {
        activeSelectiveState = { active: Boolean(active), manifest: active ? manifest : null };
        if (typeof window !== "undefined") {
            window.__labflowSelectiveMode = Boolean(active);
        }
    }

    function isSelectivePrintActive() {
        return Boolean(activeSelectiveState.active);
    }

    async function resolveInitialSelectiveReport(fullReport, bookingId = "") {
        const mod = await loadSelectiveReportEngine();
        let initialManifest = null;
        let barcodeMeta = null;

        try {
            const urlParams = new URLSearchParams(window.location.search);
            const selKey = urlParams.get("selKey") || "";
            if (selKey && mod?.loadSelectionManifest) {
                initialManifest = mod.loadSelectionManifest(selKey);
            }
        } catch { /* ignore */ }

        const bId = bookingId || fullReport?.bookingId || "";
        if (bId) {
            try {
                const res = await fetch("/api/v1/user/getbarcodeTests", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    credentials: "include",
                    body: JSON.stringify({ bookingId: bId }),
                    __topLoaderSilent: true,
                });
                if (res.ok) barcodeMeta = await res.json();
            } catch { /* optional enrichment */ }
        }

        const isSelective = Boolean(initialManifest && initialManifest.mode === "selected" && !initialManifest.allSelected);
        setActiveSelectiveState(isSelective, initialManifest);

        const activeReport = isSelective && mod?.filterReportBySelection
            ? mod.filterReportBySelection(fullReport, initialManifest, barcodeMeta)
            : fullReport;

        return {
            mod,
            fullReport,
            activeReport,
            initialManifest,
            barcodeMeta,
            isSelective,
        };
    }

    function ensureSelectiveFilterStyles() {
        if (typeof document === "undefined" || document.getElementById("lfSelectiveFilterStyles")) return;
        const style = document.createElement("style");
        style.id = "lfSelectiveFilterStyles";
        style.textContent = `
            .lf-filter-trigger-btn {
                display: inline-flex !important;
                align-items: center;
                gap: 6px;
                background: linear-gradient(135deg, #0f172a 0%, #1e3a5f 100%) !important;
                color: #ffffff !important;
                border: 1px solid rgba(148, 163, 184, 0.35) !important;
                border-radius: 999px !important;
                padding: 0 12px !important;
                height: 32px !important;
                font: 600 12px/1 'Segoe UI', Arial, sans-serif !important;
                cursor: pointer;
                white-space: nowrap;
                box-shadow: 0 2px 8px rgba(15, 23, 42, 0.16);
                transition: transform 0.14s ease, filter 0.14s ease;
            }
            .lf-filter-trigger-btn:hover { transform: translateY(-1px); filter: brightness(1.08); }
            .lf-filter-trigger-btn.is-selective {
                background: linear-gradient(135deg, #0f766e 0%, #047857 100%) !important;
                border-color: #34d399 !important;
            }
            .lf-filter-badge {
                background: rgba(255, 255, 255, 0.22);
                color: #ffffff;
                border-radius: 999px;
                padding: 2px 7px;
                font-size: 10.5px;
                font-weight: 700;
            }
            .lf-filter-backdrop {
                position: fixed;
                inset: 0;
                z-index: 2147483640;
                background: rgba(15, 23, 42, 0.45);
                backdrop-filter: blur(3px);
                display: none;
                align-items: center;
                justify-content: center;
                padding: 16px;
            }
            .lf-filter-backdrop.is-open { display: flex; }
            .lf-filter-modal {
                width: min(680px, 100%);
                height: min(86vh, 720px);
                max-height: 90dvh;
                background: #ffffff;
                color: #0f172a;
                border-radius: 14px;
                box-shadow: 0 24px 64px rgba(15, 23, 42, 0.35);
                border: 1px solid #cbd5e1;
                display: flex;
                flex-direction: column;
                overflow: hidden;
                font-family: 'Segoe UI', Arial, sans-serif;
            }
            .lf-filter-head {
                flex: 0 0 auto;
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 12px;
                padding: 14px 18px;
                background: #0f172a;
                color: #ffffff;
            }
            .lf-filter-head h3 {
                margin: 0;
                font-size: 15px;
                font-weight: 700;
                display: flex;
                align-items: center;
                gap: 8px;
            }
            .lf-filter-head small {
                display: block;
                font-size: 11.5px;
                color: #94a3b8;
                font-weight: 400;
                margin-top: 2px;
            }
            .lf-filter-close {
                background: rgba(255, 255, 255, 0.14);
                border: none;
                color: #ffffff;
                width: 30px;
                height: 30px;
                border-radius: 8px;
                font-size: 18px;
                cursor: pointer;
                line-height: 1;
            }
            .lf-filter-controls {
                flex: 0 0 auto;
                padding: 10px 18px;
                background: #f8fafc;
                border-bottom: 1px solid #e2e8f0;
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 8px;
            }
            .lf-filter-search {
                flex: 1 1 200px;
                min-width: 160px;
                height: 32px;
                padding: 0 10px;
                border: 1px solid #cbd5e1;
                border-radius: 8px;
                font-size: 12.5px;
                outline: none;
            }
            .lf-filter-search:focus { border-color: #1e3a5f; box-shadow: 0 0 0 2px rgba(30,58,95,.15); }
            .lf-filter-pill-btn {
                height: 30px;
                padding: 0 11px;
                border-radius: 8px;
                border: 1px solid #cbd5e1;
                background: #ffffff;
                color: #1e293b;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
            }
            .lf-filter-pill-btn:hover { background: #eef2ff; border-color: #93c5fd; }
            .lf-filter-pill-btn.is-primary { background: #1e3a5f; color: #ffffff; border-color: #1e3a5f; }
            .lf-filter-pkgs {
                flex: 0 0 auto;
                max-height: 104px;
                overflow-y: auto;
                padding: 8px 18px 8px;
                background: #f1f5f9;
                border-bottom: 1px solid #e2e8f0;
                display: flex;
                flex-wrap: wrap;
                gap: 6px;
                align-items: center;
            }
            .lf-filter-pkg-chip {
                display: inline-flex;
                align-items: center;
                gap: 6px;
                background: #ffffff;
                border: 1px solid #94a3b8;
                border-radius: 999px;
                padding: 3px 10px;
                font-size: 11.5px;
                font-weight: 600;
                color: #0f172a;
            }
            .lf-filter-body {
                flex: 1 1 0%;
                min-height: 120px;
                overflow-y: auto !important;
                overflow-x: hidden;
                overscroll-behavior: contain;
                padding: 12px 18px;
                display: block;
                scrollbar-width: thin;
                scrollbar-color: #94a3b8 #f1f5f9;
            }
            .lf-filter-body::-webkit-scrollbar { width: 8px; }
            .lf-filter-body::-webkit-scrollbar-track { background: #f1f5f9; border-radius: 8px; }
            .lf-filter-body::-webkit-scrollbar-thumb { background: #94a3b8; border-radius: 8px; }
            .lf-filter-body::-webkit-scrollbar-thumb:hover { background: #64748b; }
            .lf-filter-sec {
                flex: 0 0 auto;
                margin-bottom: 10px;
                border: 1px solid #cbd5e1;
                border-radius: 10px;
                overflow: visible;
                background: #ffffff;
            }
            .lf-filter-sec:last-child { margin-bottom: 0; }
            .lf-filter-sec-head {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                padding: 8px 12px;
                background: #f1f5f9;
                border-bottom: 1px solid #e2e8f0;
                border-radius: 9px 9px 0 0;
                font-weight: 700;
                font-size: 12.5px;
                color: #1e3a5f;
            }
            .lf-filter-check-lbl {
                display: inline-flex;
                align-items: center;
                gap: 8px;
                cursor: pointer;
                flex: 1 1 auto;
                min-width: 0;
                margin: 0;
            }
            .lf-filter-check-lbl input[type="checkbox"] {
                width: 15px;
                height: 15px;
                accent-color: #0f766e;
                cursor: pointer;
                flex-shrink: 0;
            }
            .lf-filter-only-btn {
                border: 1px solid #cbd5e1;
                background: #ffffff;
                color: #0f766e;
                border-radius: 6px;
                padding: 2px 8px;
                font-size: 11px;
                font-weight: 700;
                cursor: pointer;
                flex-shrink: 0;
            }
            .lf-filter-only-btn:hover { background: #ecfdf5; border-color: #10b981; }
            .lf-filter-items {
                display: flex;
                flex-direction: column;
            }
            .lf-filter-row {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                padding: 6px 12px;
                border-bottom: 1px solid #f1f5f9;
                font-size: 12.5px;
                color: #1e293b;
            }
            .lf-filter-row:last-child { border-bottom: none; border-radius: 0 0 9px 9px; }
            .lf-filter-row.is-group { background: #fafcfe; font-weight: 600; color: #0f172a; }
            .lf-filter-row.is-param { padding-left: 30px; color: #334155; font-size: 12px; }
            .lf-filter-foot {
                flex: 0 0 auto;
                padding: 12px 18px;
                background: #f8fafc;
                border-top: 1px solid #e2e8f0;
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 10px;
                flex-wrap: wrap;
            }
            .lf-filter-foot-summary { font-size: 12px; color: #475569; font-weight: 600; }
            .lf-filter-foot-actions { display: flex; align-items: center; gap: 8px; }
            .lf-filter-apply-btn {
                height: 34px;
                padding: 0 16px;
                border-radius: 8px;
                border: none;
                background: #0f766e;
                color: #ffffff;
                font-size: 12.5px;
                font-weight: 700;
                cursor: pointer;
            }
            .lf-filter-apply-btn:hover { background: #0d9488; }
            @media print {
                .lf-filter-trigger-btn, .lf-filter-backdrop { display: none !important; }
            }
        `;
        document.head.appendChild(style);
    }

    function escapeFilterHtml(str) {
        return String(str ?? "")
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    /**
     * Mounts a unified non-destructive "Filter Tests / Print Scope" button & modal
     * onto ANY LabFlow Report Format page (Formats 1, 2/Standard, 3, 4, 5).
     */
    async function mountReportFilterDrawer({
        fullReport,
        initialManifest = null,
        barcodeMeta = null,
        dockEl = null,
        onSelectionApplied,
    }) {
        const mod = await loadSelectiveReportEngine();
        if (!mod || !fullReport) return null;

        ensureSelectiveFilterStyles();
        const tree = mod.buildReportSelectionTree(fullReport, barcodeMeta);
        const leafItems = [];
        tree.sections.forEach((sec) => {
            const hasChildren = new Set(sec.items.filter((i) => i.parentKey).map((i) => i.parentKey));
            sec.items.forEach((it) => {
                if (it.kind === "group" && hasChildren.has(it.key)) return;
                leafItems.push({ sec, it });
            });
        });

        const selectedSet = new Set();
        const initAll = () => {
            selectedSet.clear();
            leafItems.forEach(({ it }) => selectedSet.add(it.key));
        };

        if (initialManifest && initialManifest.mode === "selected" && !initialManifest.allSelected) {
            const mKeys = new Set(initialManifest.selectedItemKeys || []);
            const mSec = new Set(initialManifest.selectedSectionKeys || []);
            const mPanels = new Set((initialManifest.selectedPanelNames || []).map(mod.normalizeSelText));
            const mLabels = new Set((initialManifest.selectedLabels || []).map(mod.normalizeSelText));
            const keysOnly = initialManifest.matchBy === "keys";
            leafItems.forEach(({ sec, it }) => {
                if (keysOnly) {
                    if (mKeys.has(it.key)) selectedSet.add(it.key);
                    return;
                }
                if (
                    mKeys.has(it.key) ||
                    mSec.has(sec.sectionKey) ||
                    (sec.panelTitle && mPanels.has(mod.normalizeSelText(sec.panelTitle))) ||
                    mLabels.has(mod.normalizeSelText(it.label))
                ) {
                    selectedSet.add(it.key);
                }
            });
            if (selectedSet.size === 0) initAll();
        } else {
            initAll();
        }

        let includeMoreDetails = initialManifest?.includeMoreDetails !== false;

        // Build trigger button
        const targetDock = dockEl || document.querySelector(".oh5-dock, .download-pdf-div");
        const existingBtn = document.getElementById("lfSelectiveFilterBtn");
        if (existingBtn) existingBtn.remove();
        const existingWrap = document.getElementById("lfSelectiveFilterWrap");
        if (existingWrap) existingWrap.remove();

        const triggerWrap = document.createElement("div");
        triggerWrap.id = "lfSelectiveFilterWrap";
        triggerWrap.className = targetDock?.classList.contains("oh5-dock") ? "downloadDiv no-print" : "downloadDiv no-print";
        triggerWrap.style.display = "inline-flex";
        triggerWrap.style.alignItems = "center";

        const triggerBtn = document.createElement("button");
        triggerBtn.id = "lfSelectiveFilterBtn";
        triggerBtn.type = "button";
        triggerBtn.className = "lf-filter-trigger-btn no-print";
        triggerBtn.title = "Select specific Tests / Panels / Packages to print separately";
        triggerWrap.appendChild(triggerBtn);

        if (targetDock) {
            // Buttons may sit in an inner row of the dock (.lf-dock-inner): join
            // them there, just before Settings when the page has one.
            const anchorSetting = targetDock.querySelector("#printsettingbutton");
            const buttonRow = targetDock.querySelector(".lf-dock-inner") || targetDock;
            if (anchorSetting?.parentNode) anchorSetting.parentNode.insertBefore(triggerWrap, anchorSetting);
            else buttonRow.appendChild(triggerWrap);
        }

        // Build portal modal
        document.getElementById("lfSelectiveBackdrop")?.remove();
        const backdrop = document.createElement("div");
        backdrop.id = "lfSelectiveBackdrop";
        backdrop.className = "lf-filter-backdrop no-print";
        backdrop.innerHTML = `
            <div class="lf-filter-modal" role="dialog" aria-modal="true" aria-label="Select Tests for Report PDF">
                <div class="lf-filter-head">
                    <div>
                        <h3><i class="fas fa-filter"></i> Select Tests / Panels / Packages for Report</h3>
                        <small>Full data stays safe in database. Pick individual tests, panels, packages, or parameters to print separately.</small>
                    </div>
                    <button type="button" class="lf-filter-close" aria-label="Close">&times;</button>
                </div>
                <div class="lf-filter-controls">
                    <input type="search" class="lf-filter-search" placeholder="Search test, panel, category..." />
                    <button type="button" class="lf-filter-pill-btn is-primary" data-action="full">Full Report (All)</button>
                    <button type="button" class="lf-filter-pill-btn" data-action="none">Clear All</button>
                </div>
                <div class="lf-filter-pkgs" style="${tree.packages.length ? "" : "display:none;"}"></div>
                <div class="lf-filter-body"></div>
                <div class="lf-filter-foot">
                    <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
                        <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;margin:0;">
                            <input type="checkbox" id="lfFilterMoreDetailsChk" ${includeMoreDetails ? "checked" : ""} />
                            <span>Include Additional Findings</span>
                        </label>
                        <span class="lf-filter-foot-summary"></span>
                    </div>
                    <div class="lf-filter-foot-actions">
                        <button type="button" class="lf-filter-pill-btn" data-action="reset-full">Reset Full Report</button>
                        <button type="button" class="lf-filter-apply-btn" data-action="apply">Apply &amp; Update Report</button>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(backdrop);

        const bodyEl = backdrop.querySelector(".lf-filter-body");
        const pkgsEl = backdrop.querySelector(".lf-filter-pkgs");
        const searchInput = backdrop.querySelector(".lf-filter-search");
        const summaryEl = backdrop.querySelector(".lf-filter-foot-summary");
        const moreDetailsChk = backdrop.querySelector("#lfFilterMoreDetailsChk");

        const updateTriggerText = () => {
            const total = leafItems.length;
            const selectedCount = selectedSet.size;
            const isFull = selectedCount === total;
            triggerBtn.classList.toggle("is-selective", !isFull);
            triggerBtn.innerHTML = `<i class="fas fa-tasks"></i><span>${isFull ? "All Tests" : "Selected Tests"}</span><span class="lf-filter-badge">${selectedCount}/${total}</span>`;
            if (summaryEl) {
                summaryEl.textContent = isFull
                    ? `Full Report (${total} / ${total} items selected)`
                    : `Selective Subset (${selectedCount} / ${total} items selected — DB full data preserved)`;
            }
        };

        const buildCurrentManifest = () => {
            const isFull = selectedSet.size === leafItems.length && includeMoreDetails;
            const selectedLabels = [];
            leafItems.forEach(({ sec, it }) => {
                if (selectedSet.has(it.key)) {
                    selectedLabels.push(it.shortLabel || it.label);
                }
            });
            return {
                version: 1,
                mode: isFull ? "full" : "selected",
                allSelected: isFull,
                selectedItemKeys: Array.from(selectedSet),
                selectedLabels,
                includeMoreDetails,
            };
        };

        const renderChecklist = (query = "") => {
            const q = mod.normalizeSelText(query);

            if (tree.packages.length && pkgsEl) {
                pkgsEl.innerHTML = `<span style="font-size:11px;font-weight:700;color:#475569;">Packages:</span>` + tree.packages.map((pkg) => {
                    const pkgLeafs = leafItems.filter(({ it }) => Array.isArray(it.packageIds) && it.packageIds.includes(pkg.id));
                    const checkedCount = pkgLeafs.filter(({ it }) => selectedSet.has(it.key)).length;
                    const allChecked = pkgLeafs.length > 0 && checkedCount === pkgLeafs.length;
                    return `
                        <div class="lf-filter-pkg-chip">
                            <label class="lf-filter-check-lbl">
                                <input type="checkbox" data-pkg-id="${escapeFilterHtml(pkg.id)}" ${allChecked ? "checked" : ""} />
                                <span>${escapeFilterHtml(pkg.name)} (${checkedCount}/${pkgLeafs.length})</span>
                            </label>
                            <button type="button" class="lf-filter-only-btn" data-only-pkg="${escapeFilterHtml(pkg.id)}">Only</button>
                        </div>
                    `;
                }).join("");

                pkgsEl.querySelectorAll("input[data-pkg-id]").forEach((cb) => {
                    const pkgId = cb.getAttribute("data-pkg-id");
                    const pkgLeafs = leafItems.filter(({ it }) => Array.isArray(it.packageIds) && it.packageIds.includes(pkgId));
                    const checkedCount = pkgLeafs.filter(({ it }) => selectedSet.has(it.key)).length;
                    cb.indeterminate = checkedCount > 0 && checkedCount < pkgLeafs.length;
                    cb.addEventListener("change", () => {
                        pkgLeafs.forEach(({ it }) => {
                            if (cb.checked) selectedSet.add(it.key);
                            else selectedSet.delete(it.key);
                        });
                        renderChecklist(searchInput?.value || "");
                        updateTriggerText();
                    });
                });

                pkgsEl.querySelectorAll("button[data-only-pkg]").forEach((btn) => {
                    btn.addEventListener("click", () => {
                        const pkgId = btn.getAttribute("data-only-pkg");
                        selectedSet.clear();
                        leafItems.forEach(({ it }) => {
                            if (Array.isArray(it.packageIds) && it.packageIds.includes(pkgId)) selectedSet.add(it.key);
                        });
                        renderChecklist(searchInput?.value || "");
                        updateTriggerText();
                    });
                });
            }

            bodyEl.innerHTML = "";
            tree.sections.forEach((sec) => {
                const secLeafs = leafItems.filter((x) => x.sec.sectionKey === sec.sectionKey).map((x) => x.it);
                if (!secLeafs.length) return;
                const matchingItems = sec.items.filter((it) => {
                    if (!q) return true;
                    return mod.normalizeSelText(sec.displayTitle).includes(q) || mod.normalizeSelText(it.label).includes(q);
                });
                if (!matchingItems.length) return;

                const secDiv = document.createElement("div");
                secDiv.className = "lf-filter-sec";
                const secCheckedCount = secLeafs.filter((it) => selectedSet.has(it.key)).length;
                const secAllChecked = secCheckedCount === secLeafs.length;

                secDiv.innerHTML = `
                    <div class="lf-filter-sec-head">
                        <label class="lf-filter-check-lbl">
                            <input type="checkbox" class="lf-sec-cb" ${secAllChecked ? "checked" : ""} />
                            <span>${escapeFilterHtml(sec.isPanel ? `${sec.displayTitle} (${sec.categoryName})` : sec.displayTitle)}</span>
                        </label>
                        <button type="button" class="lf-filter-only-btn" title="Print ONLY this section">Only This</button>
                    </div>
                    <div class="lf-filter-items"></div>
                `;

                const secCb = secDiv.querySelector(".lf-sec-cb");
                secCb.indeterminate = secCheckedCount > 0 && secCheckedCount < secLeafs.length;
                secCb.addEventListener("change", () => {
                    secLeafs.forEach((it) => {
                        if (secCb.checked) selectedSet.add(it.key);
                        else selectedSet.delete(it.key);
                    });
                    renderChecklist(searchInput?.value || "");
                    updateTriggerText();
                });

                secDiv.querySelector(".lf-filter-only-btn").addEventListener("click", () => {
                    selectedSet.clear();
                    secLeafs.forEach((it) => selectedSet.add(it.key));
                    renderChecklist(searchInput?.value || "");
                    updateTriggerText();
                });

                const itemsWrap = secDiv.querySelector(".lf-filter-items");
                const childrenByGroup = new Map();
                sec.items.forEach((it) => {
                    if (it.kind === "param" && it.parentKey) {
                        if (!childrenByGroup.has(it.parentKey)) childrenByGroup.set(it.parentKey, []);
                        childrenByGroup.get(it.parentKey).push(it);
                    }
                });

                matchingItems.forEach((it) => {
                    const rowDiv = document.createElement("div");
                    rowDiv.className = `lf-filter-row${it.kind === "group" ? " is-group" : it.kind === "param" ? " is-param" : ""}`;

                    const isGroupWithKids = it.kind === "group" && childrenByGroup.has(it.key);
                    const kids = isGroupWithKids ? childrenByGroup.get(it.key) : [];
                    const checked = isGroupWithKids
                        ? kids.length > 0 && kids.every((k) => selectedSet.has(k.key))
                        : selectedSet.has(it.key);

                    rowDiv.innerHTML = `
                        <label class="lf-filter-check-lbl">
                            <input type="checkbox" ${checked ? "checked" : ""} />
                            <span>${escapeFilterHtml(it.label)}</span>
                        </label>
                        <button type="button" class="lf-filter-only-btn">Only</button>
                    `;

                    const rowCb = rowDiv.querySelector('input[type="checkbox"]');
                    if (isGroupWithKids) {
                        const kCount = kids.filter((k) => selectedSet.has(k.key)).length;
                        rowCb.indeterminate = kCount > 0 && kCount < kids.length;
                    }

                    rowCb.addEventListener("change", () => {
                        if (isGroupWithKids) {
                            kids.forEach((k) => {
                                if (rowCb.checked) selectedSet.add(k.key);
                                else selectedSet.delete(k.key);
                            });
                        } else {
                            if (rowCb.checked) selectedSet.add(it.key);
                            else selectedSet.delete(it.key);
                        }
                        renderChecklist(searchInput?.value || "");
                        updateTriggerText();
                    });

                    rowDiv.querySelector(".lf-filter-only-btn").addEventListener("click", () => {
                        selectedSet.clear();
                        if (isGroupWithKids) kids.forEach((k) => selectedSet.add(k.key));
                        else selectedSet.add(it.key);
                        renderChecklist(searchInput?.value || "");
                        updateTriggerText();
                    });

                    itemsWrap.appendChild(rowDiv);
                });

                bodyEl.appendChild(secDiv);
            });
            updateTriggerText();
        };

        const applySelectionNow = async () => {
            if (selectedSet.size === 0) {
                alert("Please select at least 1 test, panel, or parameter before applying.");
                return;
            }
            includeMoreDetails = Boolean(moreDetailsChk?.checked);
            const manifest = buildCurrentManifest();
            const isSelective = manifest.mode === "selected" && !manifest.allSelected;
            setActiveSelectiveState(isSelective, manifest);
            const filteredReport = isSelective
                ? mod.filterReportBySelection(fullReport, manifest, barcodeMeta)
                : fullReport;
            backdrop.classList.remove("is-open");
            updateTriggerText();
            if (typeof onSelectionApplied === "function") {
                await onSelectionApplied({
                    fullReport,
                    filteredReport,
                    manifest,
                    isSelective,
                });
            }
        };

        triggerBtn.addEventListener("click", () => {
            renderChecklist(searchInput?.value || "");
            backdrop.classList.add("is-open");
        });
        backdrop.querySelector(".lf-filter-close").addEventListener("click", () => backdrop.classList.remove("is-open"));
        backdrop.addEventListener("click", (e) => {
            if (e.target === backdrop) backdrop.classList.remove("is-open");
        });
        searchInput?.addEventListener("input", () => renderChecklist(searchInput.value));
        backdrop.querySelector('[data-action="full"]')?.addEventListener("click", () => {
            initAll();
            if (moreDetailsChk) moreDetailsChk.checked = true;
            renderChecklist(searchInput?.value || "");
        });
        backdrop.querySelector('[data-action="none"]')?.addEventListener("click", () => {
            selectedSet.clear();
            renderChecklist(searchInput?.value || "");
        });
        backdrop.querySelector('[data-action="apply"]')?.addEventListener("click", applySelectionNow);
        backdrop.querySelector('[data-action="reset-full"]')?.addEventListener("click", async () => {
            initAll();
            if (moreDetailsChk) moreDetailsChk.checked = true;
            renderChecklist(searchInput?.value || "");
            await applySelectionNow();
        });

        updateTriggerText();
        return {
            getManifest: buildCurrentManifest,
            cleanup() {
                triggerWrap.remove();
                backdrop.remove();
            },
        };
    }

    function normalizeInvestLookupText(value) {
        return stripPlainHtmlText(value)
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, " ")
            .trim();
    }

    function resolveHeaderDoctorName(reportData = {}, bookingData = null) {
        const unwrappedBooking = bookingData?.data && typeof bookingData.data === "object"
            ? bookingData.data
            : bookingData;
        const isUsable = (val) => {
            const s = String(val ?? "").replace(/\s+/g, " ").trim();
            if (!s) return false;
            return !["null", "undefined", "none", "select doctor", "-- select doctor --", "-", "--", "n/a"].includes(s.toLowerCase());
        };
        const isNonSelfDoctor = (val) => isUsable(val) && String(val).replace(/\s+/g, " ").trim().toLowerCase() !== "self";
        const joinMetaName = (meta) => {
            if (!meta || typeof meta !== "object") return "";
            if (meta.displayName) return String(meta.displayName).trim();
            return [meta.firstName, meta.lastName].filter(Boolean).join(" ").trim();
        };

        const candidates = [
            reportData?.doctorName,
            reportData?.savedDoctor,
            joinMetaName(reportData?.savedDoctorMeta),
            joinMetaName(reportData?.savedDoctorId),
            reportData?.latestDoctorName,
            reportData?.referredBy,
            unwrappedBooking?.doctorName,
            unwrappedBooking?.savedDoctor,
            joinMetaName(unwrappedBooking?.savedDoctorMeta),
            joinMetaName(unwrappedBooking?.savedDoctorId),
            unwrappedBooking?.referredBy,
        ];

        // Prefer any named doctor over "Self" so a stale "Self" on one record never masks a real doctor
        for (const candidate of candidates) {
            if (isNonSelfDoctor(candidate)) {
                return String(candidate).replace(/\s+/g, " ").trim();
            }
        }
        for (const candidate of candidates) {
            if (isUsable(candidate)) {
                return String(candidate).replace(/\s+/g, " ").trim();
            }
        }
        return "";
    }

    function cleanHeaderMetaValue(value) {
        if (value === null || value === undefined || typeof value === "object") return "";
        const text = String(value).replace(/\s+/g, " ").trim();
        if (!text) return "";
        if (/^(?:undefined|null|none|n\/a|na|-+|--\s*(?:no\s+lab\s+selected|select\s+lab|select\s+franchisee|no\s+franchisee\s+available|no\s+franchisee\s+selected|select\s+doctor)\s*--|select\s+lab|select\s+franchisee)$/i.test(text)) {
            return "";
        }
        return text;
    }

    function formatDisplayMetaName(value) {
        const cleaned = cleanHeaderMetaValue(value);
        if (!cleaned) return "";
        if (/[A-Z]/.test(cleaned)) return cleaned;
        return cleaned
            .split(" ")
            .map((w) => (w ? w.charAt(0).toUpperCase() + w.slice(1) : ""))
            .join(" ");
    }

    function resolveHeaderAgeSex(reportData = {}, bookingData = null, { appendUnit = true } = {}) {
        const unwrappedBooking = bookingData?.data && typeof bookingData.data === "object"
            ? bookingData.data
            : (bookingData || {});
        const r = reportData && typeof reportData === "object" ? reportData : {};

        const rawAge =
            cleanHeaderMetaValue(r.year) ||
            cleanHeaderMetaValue(r.age) ||
            cleanHeaderMetaValue(unwrappedBooking?.year) ||
            cleanHeaderMetaValue(unwrappedBooking?.age) ||
            "";
        const rawGender =
            cleanHeaderMetaValue(r.gender) ||
            cleanHeaderMetaValue(unwrappedBooking?.gender) ||
            "";
        const ageLabel = rawAge && appendUnit && !/[a-zA-Z]/.test(rawAge)
            ? `${rawAge} Years`
            : rawAge;

        if (ageLabel && rawGender) return `${ageLabel} / ${rawGender}`;
        return ageLabel || rawGender || "";
    }

    function extractHeaderOwnerLabName(userObj, tenantObj = null) {
        if (!userObj || typeof userObj !== "object") return "";
        const role = cleanHeaderMetaValue(userObj.role).toLowerCase();
        const heading = cleanHeaderMetaValue(userObj.branding?.labHeading);
        const full = formatDisplayMetaName(userObj.fullName || userObj.name);
        const handle = formatDisplayMetaName(userObj.username);
        if (role && role !== "admin" && role !== "staff") {
            return heading || full || handle;
        }
        const tenantHeading = cleanHeaderMetaValue(tenantObj?.branding?.labHeading || tenantObj?.name);
        return tenantHeading || heading || full || handle;
    }

    function resolveHeaderLabName(reportData = {}, bookingData = null, user = null) {
        const unwrappedBooking = bookingData?.data && typeof bookingData.data === "object"
            ? bookingData.data
            : (bookingData || {});
        const r = reportData && typeof reportData === "object" ? reportData : {};
        const u = user || (typeof window !== "undefined" ? window.user : null) || null;
        const tenantObj = (u && typeof u.tenantId === "object" ? u.tenantId : null) ||
            (r && typeof r.tenantId === "object" ? r.tenantId : null);

        const candidates = [
            cleanHeaderMetaValue(r.labName),
            cleanHeaderMetaValue(r.resolvedLabName),
            cleanHeaderMetaValue(r.savedLab),
            cleanHeaderMetaValue(unwrappedBooking?.labName),
            cleanHeaderMetaValue(unwrappedBooking?.resolvedLabName),
            cleanHeaderMetaValue(unwrappedBooking?.savedLab),
            cleanHeaderMetaValue(r.subFranchisee),
            cleanHeaderMetaValue(r.franchisee),
            cleanHeaderMetaValue(unwrappedBooking?.subFranchisee),
            cleanHeaderMetaValue(unwrappedBooking?.franchisee),
            extractHeaderOwnerLabName(unwrappedBooking?.createdBy, tenantObj),
            extractHeaderOwnerLabName(r.createdBy, tenantObj),
            formatDisplayMetaName(r.createdbyuser),
            formatDisplayMetaName(unwrappedBooking?.createdbyuser),
            cleanHeaderMetaValue(tenantObj?.branding?.labHeading || tenantObj?.name),
            cleanHeaderMetaValue(u?.labName),
            formatDisplayMetaName(u?.fullName),
        ];

        return candidates.find(Boolean) || "";
    }

    function resolveHeaderInvestigationsText({ report = {}, bookingData = null, barcodeMeta = null } = {}) {
        const unwrappedBooking = bookingData?.data && typeof bookingData.data === "object"
            ? bookingData.data
            : bookingData;

        const shortLookup = new Map();
        const addAlias = (fullName, displayShort) => {
            const key = normalizeInvestLookupText(fullName);
            const shortVal = String(displayShort ?? "").replace(/\s+/g, " ").trim();
            if (key && shortVal && !shortLookup.has(key)) {
                shortLookup.set(key, shortVal);
            }
        };

        const selectedItems = Array.isArray(unwrappedBooking?.selectedItems) && unwrappedBooking.selectedItems.length > 0
            ? unwrappedBooking.selectedItems
            : (Array.isArray(report?.selectedItems) ? report.selectedItems : []);

        selectedItems.forEach((item) => {
            if (!item) return;
            const itemType = String(item.itemType || "").toLowerCase();
            if (itemType === "package") {
                const pkgDisplay = item.itemName || item.packageName || item.shortName || "";
                addAlias(item.itemName || item.packageName, pkgDisplay);
                addAlias(item.shortName, pkgDisplay);
            } else {
                const display = item.shortName || item.Short_name || item.itemName || "";
                addAlias(item.itemName || item.testName || item.panelName, display);
            }
        });

        const metaEntries = Array.isArray(barcodeMeta) ? barcodeMeta : (barcodeMeta ? [barcodeMeta] : []);
        metaEntries.forEach((entry) => {
            (entry?.singleTests || []).forEach((t) => {
                addAlias(t?.Name || t?.testName || t?.name, t?.Short_name || t?.shortName || t?.Name || t?.testName);
            });
            (entry?.panels || []).forEach((p) => {
                addAlias(p?.name || p?.panelName || p?.title || p?.testName, p?.Short_name || p?.shortName || p?.name || p?.panelName);
            });
            (entry?.packages || []).forEach((pk) => {
                const pkgLabel = pk?.packageName || pk?.name || pk?.Short_name || pk?.shortName || "";
                addAlias(pk?.packageName || pk?.name, pkgLabel);
                addAlias(pk?.Short_name || pk?.shortName, pkgLabel);
            });
        });

        (Array.isArray(report?.CategoryAndTest) ? report.CategoryAndTest : []).forEach((cat) => {
            if (!cat) return;
            if (cat.packageName) addAlias(cat.packageName, cat.packageName || cat.Short_name);
            if (cat.panelName && (cat.Short_name || cat.shortName)) addAlias(cat.panelName, cat.Short_name || cat.shortName);
            if (cat.title && (cat.Short_name || cat.shortName)) addAlias(cat.title, cat.Short_name || cat.shortName);
            (Array.isArray(cat.tests) ? cat.tests : []).forEach((t) => {
                const full = stripPlainHtmlText(t?.Name || t?.testName || "");
                const sh = t?.Short_name || t?.shortName || t?.defaultShortName || "";
                if (full && sh) addAlias(full, sh);
            });
        });

        const tokens = [];
        const seen = new Set();
        const pushToken = (rawName, explicitDisplay = "") => {
            const clean = String(rawName ?? "").replace(/\s+/g, " ").trim();
            if (!clean) return;
            const mapped = shortLookup.get(normalizeInvestLookupText(clean)) || "";
            const resolved = String(explicitDisplay || mapped || clean).trim();
            const key = normalizeInvestLookupText(resolved);
            if (key && !seen.has(key)) {
                seen.add(key);
                tokens.push(resolved);
            }
        };

        // 1. Full Report + booking selectedItems preserves booked order with Test/Panel short names & Package names
        if (!report?.isSelectiveReport && selectedItems.length > 0) {
            selectedItems.forEach((item) => {
                const itemType = String(item?.itemType || "").toLowerCase();
                if (itemType === "package") {
                    pushToken(item?.itemName || item?.packageName || item?.shortName, item?.itemName || item?.packageName || item?.shortName);
                } else {
                    pushToken(item?.itemName || item?.shortName, item?.shortName || item?.Short_name || "");
                }
            });
            if (tokens.length > 0) return tokens.join(", ");
        }

        // 2. Selective subset or report.uniquetestArray mapped cleanly via shortLookup
        const sourceList = report?.isSelectiveReport && Array.isArray(report?.investigationShortNames)
            ? report.investigationShortNames
            : report?.uniquetestArray;

        if (Array.isArray(sourceList) && sourceList.length > 0) {
            sourceList.forEach((item) => {
                const whole = String(item ?? "").trim();
                if (!whole) return;
                if (shortLookup.has(normalizeInvestLookupText(whole))) {
                    pushToken(whole);
                } else {
                    whole.split(",").map((s) => s.trim()).filter(Boolean).forEach((part) => pushToken(part));
                }
            });
        } else if (typeof sourceList === "string" && sourceList.trim()) {
            sourceList.split(",").map((s) => s.trim()).filter(Boolean).forEach((part) => pushToken(part));
        }

        // Include any booked packages from barcodeMeta on Full Report if not already represented
        if (!report?.isSelectiveReport) {
            metaEntries.forEach((entry) => {
                (entry?.packages || []).forEach((pk) => {
                    const pkgLabel = String(pk?.packageName || pk?.name || "").trim();
                    if (pkgLabel) pushToken(pkgLabel, pkgLabel);
                });
            });
        }

        // 2b. Fallback to barcodeMeta.investigations or booking.tableData test names mapped via shortLookup
        if (!tokens.length && !report?.isSelectiveReport) {
            metaEntries.forEach((entry) => {
                (entry?.investigations || []).forEach((inv) => pushToken(inv));
            });
        }
        if (!tokens.length && !report?.isSelectiveReport && Array.isArray(unwrappedBooking?.tableData)) {
            unwrappedBooking.tableData.forEach((row) => {
                String(row?.testName || "")
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean)
                    .forEach((part) => pushToken(part));
            });
        }

        // 3. Fallback to CategoryAndTest
        if (!tokens.length && Array.isArray(report?.CategoryAndTest)) {
            report.CategoryAndTest.forEach((cat) => {
                if (cat?.packageName) {
                    pushToken(cat.packageName, cat.packageName);
                } else if (cat?.panelName || (cat?.title && !String(cat.title).includes("Unknown Title"))) {
                    pushToken(cat.panelName || cat.title, cat.Short_name || cat.shortName || "");
                } else if (cat?.category) {
                    pushToken(cat.category);
                }
            });
        }

        return tokens.join(", ");
    }

    let cachedSigLayoutMod = null;
    let sigLayoutPromise = null;

    async function loadSignatureLayoutEngine() {
        if (cachedSigLayoutMod) return cachedSigLayoutMod;
        if (!sigLayoutPromise) {
            sigLayoutPromise = (async () => {
                const candidateOrigins = [];
                if (typeof BASE_URL === "string" && BASE_URL) candidateOrigins.push(BASE_URL);
                if (typeof window !== "undefined" && window.location?.origin && !candidateOrigins.includes(window.location.origin)) {
                    candidateOrigins.push(window.location.origin);
                }
                for (const origin of candidateOrigins) {
                    try {
                        const mod = await import(`${origin}/js/signatureLayoutEngine.mjs?v=2`);
                        if (typeof mod?.normalizeSignatureLayout === "function") {
                            cachedSigLayoutMod = mod;
                            return mod;
                        }
                    } catch (err) {
                        console.warn("[ReportActionHelpers] Could not load signatureLayoutEngine.mjs:", err?.message || err);
                    }
                }
                return null;
            })();
        }
        return sigLayoutPromise;
    }

    let cachedPanelMethodMod = null;
    let panelMethodPromise = null;

    async function loadPanelMethodInstrumentHelpers() {
        if (cachedPanelMethodMod) return cachedPanelMethodMod;
        if (!panelMethodPromise) {
            panelMethodPromise = (async () => {
                const candidateOrigins = [];
                if (typeof BASE_URL === "string" && BASE_URL) candidateOrigins.push(BASE_URL);
                if (typeof window !== "undefined" && window.location?.origin && !candidateOrigins.includes(window.location.origin)) {
                    candidateOrigins.push(window.location.origin);
                }
                for (const origin of candidateOrigins) {
                    try {
                        const mod = await import(`${origin}/js/panelMethodInstrument.mjs?v=1`);
                        if (typeof mod?.resolvePanelMethodInstrumentFlags === "function") {
                            cachedPanelMethodMod = mod;
                            return mod;
                        }
                    } catch (err) {
                        console.warn("[ReportActionHelpers] Could not load panelMethodInstrument.mjs:", err?.message || err);
                    }
                }
                return null;
            })();
        }
        return panelMethodPromise;
    }

    async function applySignatureLayoutToFooterContainer(containerEl, rawLayout, opts = {}) {
        if (!containerEl) return false;
        const mod = await loadSignatureLayoutEngine();
        if (!mod?.applySignatureLayoutToContainer) return false;
        return mod.applySignatureLayoutToContainer(containerEl, rawLayout, opts);
    }

    /**
     * Minimalist, zero-delay floating letterhead selector for PDF Open / Download triggers.
     * Defaults to Without Letterhead; supports hover-reveal + 1-click choice, double-click fast-run,
     * and keyboard shortcuts (Enter = default, 1 = Without, 2 = With, Esc = close).
     */
    function mountPdfLetterheadPicker({
        triggerEl,
        title = "PDF Mode",
        onSelect,
        hasLetterheadAvailable = null,
        getReadyState = null,
    } = {}) {
        if (typeof document === "undefined" || !triggerEl || typeof onSelect !== "function") {
            return null;
        }
        if (triggerEl.dataset.lhPickerBound === "true") {
            return null;
        }
        triggerEl.dataset.lhPickerBound = "true";
        ensureHelperStyles();

        triggerEl.classList.add("lf-lh-trigger");
        triggerEl.setAttribute("aria-haspopup", "menu");
        triggerEl.setAttribute("aria-expanded", "false");
        if (!triggerEl.querySelector(".lf-lh-caret")) {
            const caret = document.createElement("span");
            caret.className = "lf-lh-caret";
            caret.setAttribute("aria-hidden", "true");
            caret.innerHTML = `<svg width="10" height="10" viewBox="0 0 12 12" fill="none"><path d="M2.5 7.5L6 4L9.5 7.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
            triggerEl.appendChild(caret);
        }

        const popover = document.createElement("div");
        popover.className = "lf-lh-popover";
        popover.setAttribute("role", "menu");
        popover.setAttribute("aria-label", title);
        popover.innerHTML = `
            <div class="lf-lh-pop-head">
                <span>${String(title)}</span>
                <span class="lf-lh-kbd-hint">1 / 2 · Enter</span>
            </div>
            <div class="lf-lh-options">
                <button type="button" class="lf-lh-option is-default is-focused" role="menuitemradio" aria-checked="true" data-lh-mode="without">
                    <span class="lf-lh-opt-icon" aria-hidden="true">
                        <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M4 1.5h5.5L13 5v9.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-12a1 1 0 0 1 1-1Z" stroke="currentColor" stroke-width="1.4"/><path d="M9.5 1.5V5H13" stroke="currentColor" stroke-width="1.4"/></svg>
                    </span>
                    <span class="lf-lh-opt-body">
                        <span class="lf-lh-opt-title-row">
                            <span>Without Letterhead</span>
                            <span class="lf-lh-default-pill">Default</span>
                            <span class="lf-lh-ready-dot" title="Pre-rendered & instant"></span>
                        </span>
                        <span class="lf-lh-opt-sub" data-lh-sub="without">Plain sheet · Instant open</span>
                    </span>
                    <span class="lf-lh-opt-key" aria-hidden="true">↵</span>
                </button>
                <button type="button" class="lf-lh-option" role="menuitemradio" aria-checked="false" data-lh-mode="with">
                    <span class="lf-lh-opt-icon" aria-hidden="true">
                        <svg width="14" height="14" viewBox="0 0 16 16" fill="none"><path d="M3.5 1.5h9a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1Z" stroke="currentColor" stroke-width="1.4"/><path d="M5 4.5h6M5 7.5h6M5 10.5h3.5" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
                    </span>
                    <span class="lf-lh-opt-body">
                        <span class="lf-lh-opt-title-row">
                            <span>With Letterhead</span>
                            <span class="lf-lh-ready-dot" title="Pre-rendered & instant"></span>
                        </span>
                        <span class="lf-lh-opt-sub" data-lh-sub="with">Includes clinic template</span>
                    </span>
                    <span class="lf-lh-opt-key" aria-hidden="true">2</span>
                </button>
            </div>
        `;
        document.body.appendChild(popover);

        const optWithout = popover.querySelector('[data-lh-mode="without"]');
        const optWith = popover.querySelector('[data-lh-mode="with"]');
        const subWithout = popover.querySelector('[data-lh-sub="without"]');
        const subWith = popover.querySelector('[data-lh-sub="with"]');
        const hoverHost = triggerEl.closest(".downloadDiv") || triggerEl;

        let isOpen = false;
        let activeMode = "without";
        let openTimestamp = 0;
        let openReason = "";
        let hoverOpenTimer = null;
        let hoverCloseTimer = null;

        const syncMetadata = () => {
            const ready = typeof getReadyState === "function" ? (getReadyState() || {}) : {};
            const hasTemplate = typeof hasLetterheadAvailable === "function" ? hasLetterheadAvailable() : true;
            if (optWithout) optWithout.dataset.ready = ready.without ? "true" : "false";
            if (optWith) optWith.dataset.ready = ready.with ? "true" : "false";
            if (subWithout) {
                subWithout.textContent = ready.without ? "Instant · Ready now" : "Plain sheet · Default";
            }
            if (subWith) {
                if (ready.with) {
                    subWith.textContent = "Instant · Clinic letterhead ready";
                } else if (hasTemplate === false) {
                    subWith.textContent = "No template uploaded (server fallback)";
                } else {
                    subWith.textContent = "Includes clinic letterhead template";
                }
            }
        };

        const setFocusedMode = (mode) => {
            activeMode = mode === "with" ? "with" : "without";
            if (optWithout) {
                optWithout.classList.toggle("is-focused", activeMode === "without");
                optWithout.setAttribute("aria-checked", activeMode === "without" ? "true" : "false");
            }
            if (optWith) {
                optWith.classList.toggle("is-focused", activeMode === "with");
                optWith.setAttribute("aria-checked", activeMode === "with" ? "true" : "false");
            }
        };

        const positionPopover = () => {
            const rect = triggerEl.getBoundingClientRect();
            const popRect = popover.getBoundingClientRect();
            const width = popRect.width || 248;
            const height = popRect.height || 138;
            const margin = 8;

            let left = rect.left + (rect.width - width) / 2;
            left = Math.max(margin, Math.min(window.innerWidth - width - margin, left));

            let top = rect.top - height - 8;
            if (top < margin) {
                top = Math.min(window.innerHeight - height - margin, rect.bottom + 8);
            }
            popover.style.left = `${Math.round(left)}px`;
            popover.style.top = `${Math.round(top)}px`;
        };

        const open = (reason = "click") => {
            if (triggerEl.disabled) return;
            clearTimeout(hoverCloseTimer);
            syncMetadata();
            setFocusedMode("without");
            if (!isOpen) {
                isOpen = true;
                openTimestamp = Date.now();
                openReason = reason;
                popover.classList.add("is-open");
                triggerEl.setAttribute("aria-expanded", "true");
            }
            positionPopover();
        };

        const close = () => {
            clearTimeout(hoverOpenTimer);
            clearTimeout(hoverCloseTimer);
            if (!isOpen) return;
            isOpen = false;
            openReason = "";
            popover.classList.remove("is-open");
            triggerEl.setAttribute("aria-expanded", "false");
        };

        const executeChoice = (mode, sourceEvent = null) => {
            const withLetterhead = mode === "with";
            close();
            if (triggerEl.disabled) return;
            onSelect({ withLetterhead, mode: withLetterhead ? "with" : "without", event: sourceEvent });
        };

        triggerEl.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            if (triggerEl.disabled) return;

            if (!isOpen) {
                open("click");
                return;
            }

            const elapsed = Date.now() - openTimestamp;
            if (openReason === "click" || elapsed >= 260) {
                executeChoice(activeMode, event);
            } else {
                openReason = "click";
            }
        });

        optWithout?.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            executeChoice("without", event);
        });

        optWith?.addEventListener("click", (event) => {
            event.preventDefault();
            event.stopPropagation();
            executeChoice("with", event);
        });

        optWithout?.addEventListener("mouseenter", () => setFocusedMode("without"));
        optWith?.addEventListener("mouseenter", () => setFocusedMode("with"));

        const scheduleHoverOpen = (event) => {
            if (event?.pointerType && event.pointerType !== "mouse") return;
            if (triggerEl.disabled) return;
            clearTimeout(hoverCloseTimer);
            if (isOpen) {
                syncMetadata();
                return;
            }
            clearTimeout(hoverOpenTimer);
            hoverOpenTimer = setTimeout(() => {
                open("hover");
            }, 130);
        };

        const scheduleHoverClose = (event) => {
            if (event?.pointerType && event.pointerType !== "mouse") return;
            clearTimeout(hoverOpenTimer);
            if (!isOpen) return;
            hoverCloseTimer = setTimeout(() => {
                close();
            }, 160);
        };

        hoverHost.addEventListener("pointerenter", scheduleHoverOpen);
        hoverHost.addEventListener("pointerleave", scheduleHoverClose);
        popover.addEventListener("pointerenter", () => clearTimeout(hoverCloseTimer));
        popover.addEventListener("pointerleave", scheduleHoverClose);

        const handleDocClick = (event) => {
            if (!isOpen) return;
            const target = event.target;
            if (target instanceof Node && (popover.contains(target) || hoverHost.contains(target))) {
                return;
            }
            close();
        };

        const handleKeyDown = (event) => {
            if (!isOpen) return;
            if (event.key === "Escape") {
                event.preventDefault();
                close();
                triggerEl.focus();
            } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                setFocusedMode(activeMode === "without" ? "with" : "without");
            } else if (event.key === "1") {
                event.preventDefault();
                executeChoice("without", event);
            } else if (event.key === "2") {
                event.preventDefault();
                executeChoice("with", event);
            } else if (event.key === "Enter" && !isEditableKeyboardTarget(event.target)) {
                event.preventDefault();
                event.stopPropagation();
                executeChoice(activeMode, event);
            }
        };

        const handleViewportChange = () => {
            if (isOpen) positionPopover();
        };

        document.addEventListener("click", handleDocClick);
        document.addEventListener("keydown", handleKeyDown, true);
        window.addEventListener("resize", handleViewportChange);
        window.addEventListener("scroll", handleViewportChange, true);

        return {
            open,
            close,
            refresh: syncMetadata,
            destroy: () => {
                close();
                document.removeEventListener("click", handleDocClick);
                document.removeEventListener("keydown", handleKeyDown, true);
                window.removeEventListener("resize", handleViewportChange);
                window.removeEventListener("scroll", handleViewportChange, true);
                popover.remove();
            },
        };
    }

    // ─── Bottom action dock ──────────────────────────────────────────────────
    // Every report format docks its action buttons at the bottom of the
    // screen. A plain `position: fixed; width: 100%` bar ignores the portal
    // sidebar: its right end ran off screen, or its left end hid under the
    // sidebar. mountReportActionDock keeps every button on screen:
    //   • the dock's box follows the content column (--lf-dock-left/-width),
    //     frame by frame while the sidebar opens or closes;
    //   • data-mode="pill" when every visible button fits in one row, else
    //     data-mode="tile": equal columns in balanced rows (--lf-dock-cols),
    //     so 8 buttons become 4 + 4, never 7 + 1;
    //   • --lf-dock-h on the host lets the page pad past the dock.
    // Formats 1–4 draw it with the styles below (#lfReportActionDock with a
    // .lf-dock-inner row); Format 5 draws its own dock from the same data.
    const REPORT_DOCK_STYLE_ID = "lfReportActionDockStyles";

    function ensureReportDockStyles() {
        if (typeof document === "undefined") return;
        if (document.getElementById(REPORT_DOCK_STYLE_ID)) return;
        const style = document.createElement("style");
        style.id = REPORT_DOCK_STYLE_ID;
        style.textContent = `
            /* .spa-page-canvas zeroes its padding with !important: outrank it. */
            .lf-dock-host.lf-dock-host {
                padding-bottom: calc(var(--lf-dock-h, 72px) + 8px) !important;
            }
            #lfReportActionDock {
                position: fixed;
                left: var(--lf-dock-left, 0px);
                right: auto;
                top: auto;
                bottom: 0;
                z-index: 100;
                display: block;
                width: var(--lf-dock-width, 100%);
                max-width: 100vw;
                margin: 0;
                padding: 8px 8px max(10px, env(safe-area-inset-bottom, 0px));
                box-sizing: border-box;
                background: transparent;
                box-shadow: none;
                border: 0;
                pointer-events: none;
            }
            #lfReportActionDock .lf-dock-inner {
                pointer-events: auto;
                display: flex;
                flex-wrap: wrap;
                align-items: stretch;
                justify-content: center;
                gap: 6px;
                width: fit-content;
                max-width: 100%;
                margin: 0 auto;
                padding: 6px;
                border: 1px solid #e2e8f0;
                border-radius: 14px;
                background: rgba(255, 255, 255, 0.97);
                -webkit-backdrop-filter: saturate(180%) blur(14px);
                backdrop-filter: saturate(180%) blur(14px);
                box-shadow: 0 10px 30px rgba(15, 23, 42, 0.12), 0 1px 3px rgba(15, 23, 42, 0.06);
                box-sizing: border-box;
            }
            #lfReportActionDock[data-mode="pill"] .lf-dock-inner {
                flex-wrap: nowrap;
            }
            #lfReportActionDock .lf-dock-inner > .downloadDiv {
                position: relative;
                display: flex;
                margin: 0;
                width: auto;
                border-radius: 10px;
                overflow: visible;
            }
            /* A wrapper whose button waits for sign-off (or is switched off) takes no space. */
            #lfReportActionDock .lf-dock-inner > .downloadDiv:has(> button.sign),
            #lfReportActionDock .lf-dock-inner > .downloadDiv:has(> a > button.sign),
            #lfReportActionDock .lf-dock-inner > .downloadDiv[style*="display: none"],
            #lfReportActionDock .lf-dock-inner > .downloadDiv[style*="display:none"] {
                display: none !important;
            }
            #lfReportActionDock .lf-dock-inner > .downloadDiv > a {
                display: flex;
                width: 100%;
                text-decoration: none;
            }
            #lfReportActionDock .lf-dock-inner .downloadDiv button,
            #lfReportActionDock .lf-dock-inner .lf-filter-trigger-btn {
                display: flex;
                align-items: center;
                justify-content: center;
                gap: 6px;
                min-height: 38px;
                height: auto !important;
                margin: 0 !important;
                border-radius: 10px !important;
                white-space: nowrap;
                box-sizing: border-box;
            }
            /* Labels stay readable: the dock picks tiles before it would crop them. */
            #lfReportActionDock .lf-dock-inner .downloadDiv button > span {
                display: inline !important;
            }
            #lfReportActionDock .lf-dock-inner .downloadDiv button i {
                margin: 0 !important;
            }
            #lfReportActionDock .lf-dock-inner .lf-filter-trigger-btn {
                padding: 6px 12px !important;
            }
            /* Neutral count chip; a format's own badge colours still win. */
            :where(#lfReportActionDock) .button-count-badge {
                background: #e2e8f0;
                color: #0f172a;
            }
            /* Tiles sit on the dark card; pill buttons keep their own light chip. */
            html[data-theme="dark"] :where(#lfReportActionDock[data-mode="tile"]) .button-count-badge {
                background: rgba(148, 163, 184, 0.25);
                color: #e2e8f0;
            }
            /* Feedback toast floats just above the dock, centred on the column. */
            #lfReportActionDock > .action-feedback-message {
                position: absolute;
                left: 50%;
                bottom: calc(100% - 2px);
                transform: translateX(-50%);
                width: max-content;
                min-width: 0;
                max-width: calc(100% - 16px);
                text-align: center;
                pointer-events: auto;
            }

            /* ── Tile mode: icon over label, equal columns, balanced rows ── */
            #lfReportActionDock[data-mode="tile"] .lf-dock-inner {
                display: grid;
                grid-template-columns: repeat(var(--lf-dock-cols, 4), minmax(0, 1fr));
                width: 100%;
                padding: 5px;
                gap: 4px;
            }
            #lfReportActionDock[data-mode="tile"] .lf-dock-inner > .downloadDiv {
                min-width: 0;
            }
            #lfReportActionDock[data-mode="tile"] .downloadDiv button,
            #lfReportActionDock[data-mode="tile"] .lf-filter-trigger-btn {
                width: 100%;
                min-width: 0;
                min-height: 54px;
                flex-direction: column !important;
                justify-content: center;
                align-items: center;
                gap: 4px !important;
                padding: 7px 4px 6px !important;
                border: 0 !important;
                background-color: transparent;
                box-shadow: none !important;
                color: #334155;
                font-size: 10.5px !important;
                font-weight: 600;
                line-height: 1.15 !important;
                letter-spacing: 0.01em;
                -webkit-tap-highlight-color: transparent;
                touch-action: manipulation;
            }
            #lfReportActionDock[data-mode="tile"] .downloadDiv button i,
            #lfReportActionDock[data-mode="tile"] .lf-filter-trigger-btn i {
                font-size: 18px !important;
                line-height: 1;
                margin: 0 !important;
            }
            #lfReportActionDock[data-mode="tile"] .downloadDiv button > i + span {
                display: block !important;
                max-width: 100%;
                white-space: normal;
                text-align: center;
                overflow-wrap: anywhere;
            }
            #lfReportActionDock[data-mode="tile"] .downloadDiv button .lf-lh-caret {
                display: none !important;
            }
            #lfReportActionDock[data-mode="tile"] .downloadDiv button .button-count-badge,
            #lfReportActionDock[data-mode="tile"] .lf-filter-trigger-btn .lf-filter-badge {
                position: absolute;
                top: 3px;
                right: 3px;
                min-width: 17px;
                height: 17px;
                margin: 0;
                padding: 0 5px;
                border-radius: 999px;
                font-size: 9.5px;
                line-height: 17px;
                box-shadow: 0 0 0 2px #ffffff;
            }
            #lfReportActionDock #smartReport {
                background-color: #d1fae5;
                color: #065f46;
            }
            #lfReportActionDock #smartReport i {
                color: #059669;
            }
            #lfReportActionDock[data-mode="tile"] #signOff {
                background-color: #e0f2fe;
                color: #075985;
            }
            #lfReportActionDock[data-mode="tile"] .lf-filter-trigger-btn {
                background: #eef2ff !important;
                color: #3730a3 !important;
            }
            #lfReportActionDock[data-mode="tile"] .lf-filter-trigger-btn.is-selective {
                background: #ecfdf5 !important;
                color: #047857 !important;
            }
            #lfReportActionDock[data-mode="tile"] .lf-filter-trigger-btn .lf-filter-badge {
                background: #4f46e5;
                color: #ffffff;
            }
            #lfReportActionDock[data-mode="tile"] .downloadDiv button:active:not(:disabled) {
                transform: scale(0.96);
                background-color: #f1f5f9;
            }
            html[data-theme="dark"] #lfReportActionDock .lf-dock-inner {
                background: rgba(15, 23, 42, 0.94);
                border-color: rgba(148, 163, 184, 0.28);
                box-shadow: 0 10px 30px rgba(0, 0, 0, 0.4);
            }
            html[data-theme="dark"] #lfReportActionDock[data-mode="tile"] .downloadDiv button {
                color: #e2e8f0;
            }
            html[data-theme="dark"] #lfReportActionDock[data-mode="tile"] .downloadDiv button .button-count-badge,
            html[data-theme="dark"] #lfReportActionDock[data-mode="tile"] .lf-filter-trigger-btn .lf-filter-badge {
                box-shadow: 0 0 0 2px #0f172a;
            }
            html[data-theme="dark"] #lfReportActionDock[data-mode="tile"] #smartReport,
            html[data-theme="dark"] #lfReportActionDock[data-mode="tile"] #smartReport i {
                background-color: transparent;
                color: #6ee7b7;
            }
            html[data-theme="dark"] #lfReportActionDock[data-mode="tile"] #signOff {
                background-color: rgba(14, 165, 233, 0.18);
                color: #7dd3fc;
            }
            html[data-theme="dark"] #lfReportActionDock[data-mode="tile"] .lf-filter-trigger-btn {
                background: rgba(99, 102, 241, 0.22) !important;
                color: #c7d2fe !important;
            }
            html[data-theme="dark"] #lfReportActionDock[data-mode="tile"] .lf-filter-trigger-btn.is-selective {
                background: rgba(16, 185, 129, 0.2) !important;
                color: #6ee7b7 !important;
            }
            @media (hover: none) {
                #lfReportActionDock .lf-dock-inner .downloadDiv button:hover,
                #lfReportActionDock .lf-dock-inner .lf-filter-trigger-btn:hover {
                    transform: none;
                }
            }
            @media print {
                #lfReportActionDock {
                    display: none !important;
                }
                .lf-dock-host.lf-dock-host {
                    padding-bottom: 0 !important;
                }
            }
        `;
        document.head.appendChild(style);
    }

    // padHost: false → only publish --lf-dock-h on the host; the page pads itself.
    function mountReportActionDock({ dock, inner, column, reserveOn, padHost = true, minTilePx = 70 } = {}) {
        if (typeof window === "undefined" || !(dock instanceof Element)) return null;
        if (dock._lfReportDock) {
            dock._lfReportDock.update();
            return dock._lfReportDock;
        }
        ensureReportDockStyles();

        const row = inner || dock.querySelector(".lf-dock-inner") || dock;
        const col = column || dock.closest(".spa-page-canvas") || dock.parentElement || document.body;
        const host = reserveOn === false ? null : (reserveOn || col);
        let frame = 0;
        let burstUntil = 0;
        let bursting = false;
        let resizeObserver = null;
        let mutationObserver = null;
        let intersectionObserver = null;

        const visibleItems = () => Array.from(row.children)
            .filter((el) => !el.classList.contains("action-feedback-message") && el.getClientRects().length > 0);
        const px = (value) => parseFloat(value || "0") || 0;

        // Over the content column, whatever the sidebar does.
        const place = () => {
            const rect = col.getBoundingClientRect();
            if (rect.width <= 0) return;
            dock.style.setProperty("--lf-dock-left", `${Math.round(rect.left)}px`);
            dock.style.setProperty("--lf-dock-width", `${Math.round(rect.width)}px`);
            dock.dataset.lfPlaced = "1";
        };

        // Space below the content so the dock never covers its last lines.
        const reserve = () => {
            if (!host) return;
            if (padHost) host.classList.add("lf-dock-host");
            host.style.setProperty("--lf-dock-h", `${Math.ceil(dock.getBoundingClientRect().height)}px`);
        };

        const layout = () => {
            dock.dataset.mode = "pill";
            const count = visibleItems().length;
            // The row is shrink-wrapped and capped at the dock: it overflows
            // exactly when one line of buttons no longer fits.
            if (count <= 1 || row.scrollWidth <= row.clientWidth + 0.5) return;

            const dockStyle = getComputedStyle(dock);
            let usable = dock.clientWidth - px(dockStyle.paddingLeft) - px(dockStyle.paddingRight);
            if (row !== dock) {
                const rowStyle = getComputedStyle(row);
                usable -= px(rowStyle.paddingLeft) + px(rowStyle.paddingRight)
                    + px(rowStyle.borderLeftWidth) + px(rowStyle.borderRightWidth);
            }
            if (usable <= 0) return;
            let rows = 1;
            while (rows < count && usable / Math.ceil(count / rows) < minTilePx) rows += 1;
            dock.style.setProperty("--lf-dock-cols", String(Math.ceil(count / rows)));
            dock.dataset.mode = "tile";
        };

        const cleanup = () => {
            resizeObserver?.disconnect();
            mutationObserver?.disconnect();
            intersectionObserver?.disconnect();
            window.removeEventListener("resize", schedule);
            document.removeEventListener("transitionrun", onTransition, true);
            document.removeEventListener("transitionend", onTransition, true);
            host?.classList.remove("lf-dock-host");
            host?.style.removeProperty("--lf-dock-h");
            delete dock._lfReportDock;
        };

        const update = () => {
            frame = 0;
            // The portal shell swaps pages without reloading: stop once gone.
            if (!dock.isConnected) { cleanup(); return; }
            place();
            layout();
            reserve();
        };

        function schedule() {
            if (!frame) frame = requestAnimationFrame(update);
        }

        // Sidebar open/close animates the column's box: follow it frame by frame.
        const tick = () => {
            update();
            if (performance.now() < burstUntil && dock.isConnected) requestAnimationFrame(tick);
            else bursting = false;
        };
        function onTransition(event) {
            if (!(event.target instanceof Element) || !event.target.contains(col)) return;
            burstUntil = performance.now() + 700;
            if (!bursting) { bursting = true; requestAnimationFrame(tick); }
        }

        update();
        window.addEventListener("resize", schedule);
        document.addEventListener("transitionrun", onTransition, true);
        document.addEventListener("transitionend", onTransition, true);
        if (typeof ResizeObserver === "function") {
            resizeObserver = new ResizeObserver(schedule);
            resizeObserver.observe(col);
            resizeObserver.observe(dock);
            if (row !== dock) resizeObserver.observe(row);
        }
        // The portal shell builds a page off screen (left: -200vw) and then
        // moves it into view without any resize: catch the column arriving.
        if (typeof IntersectionObserver === "function") {
            intersectionObserver = new IntersectionObserver(schedule);
            intersectionObserver.observe(col);
        }
        // Buttons appear after sign-off, the tests filter is added later,
        // count badges change: re-measure on any of these. The dock's own
        // attributes are written here (variables, mode), so they don't count.
        mutationObserver = new MutationObserver((records) => {
            if (records.some((record) => !(record.type === "attributes" && record.target === dock))) schedule();
        });
        mutationObserver.observe(row, {
            subtree: true,
            childList: true,
            characterData: true,
            attributes: true,
            attributeFilter: ["class", "style", "hidden"],
        });
        document.fonts?.ready?.then(schedule).catch(() => {});

        const api = { update: schedule, destroy: cleanup };
        dock._lfReportDock = api;
        return api;
    }

    /* ── Shared Send Report dialog (WhatsApp / Email / SMS) ─────────────
       One component for every report page: /js/reportShareDialog.js. It
       prefills the patient's live mobile number, normalises and validates
       it (see /js/patientPhone.mjs). Loaded on first use. */
    let shareDialogPromise = null;
    function loadShareDialog() {
        if (window.LabFlowReportShare?.open) return Promise.resolve(window.LabFlowReportShare);
        if (!shareDialogPromise) {
            shareDialogPromise = new Promise((resolve, reject) => {
                const script = document.createElement("script");
                script.src = `${window.location.origin}/js/reportShareDialog.js?v=1`;
                script.async = true;
                script.onload = () => (window.LabFlowReportShare?.open
                    ? resolve(window.LabFlowReportShare)
                    : reject(new Error("Send dialog failed to start.")));
                script.onerror = () => {
                    shareDialogPromise = null;
                    script.remove();
                    reject(new Error("Send dialog could not be loaded. Check the connection and try again."));
                };
                document.head.appendChild(script);
            });
        }
        return shareDialogPromise;
    }

    /** Opens the shared dialog. Resolves once it is on screen (not when it closes). */
    async function openSendReportDialog(options = {}) {
        const api = await loadShareDialog();
        api.open(options).catch((error) => console.error("Send Report dialog:", error));
    }

    /* ── Smart Report (patient-friendly PDF) ────────────────────────────
       The dialog of All Cases (/js/smartReport.js), opened from the report
       pages. The server makes the PDF from the saved report and checks
       sign-off (franchise) and wallet hold itself. */
    let smartReportPromise = null;
    function loadSmartReport() {
        if (window.LabFlowSmartReport?.open) return Promise.resolve(window.LabFlowSmartReport);
        if (!smartReportPromise) {
            smartReportPromise = new Promise((resolve, reject) => {
                const script = document.createElement("script");
                script.src = `${window.location.origin}/js/smartReport.js?v=2`;
                script.async = true;
                script.onload = () => resolve(window.LabFlowSmartReport);
                script.onerror = () => {
                    smartReportPromise = null;
                    script.remove();
                    reject(new Error("Could not open the Smart Report. Please try again."));
                };
                document.head.appendChild(script);
            });
        }
        return smartReportPromise;
    }

    /**
     * Adds the "Smart Report" button to a report page, before the button
     * `beforeId`. className / labelClass: the page's own button classes, so
     * that it looks and is gated (sign-off) like the buttons next to it.
     */
    function addSmartReportButton({ beforeId, bookingId, className = "", labelClass = "" } = {}) {
        const neighbour = document.getElementById(beforeId)?.closest(".downloadDiv");
        if (!neighbour || !bookingId) return null;
        neighbour.parentElement.querySelector("#smartReport")?.closest(".downloadDiv")?.remove();

        const wrap = document.createElement("div");
        wrap.className = "downloadDiv";
        wrap.innerHTML = `<button type="button" id="smartReport" title="Easy-to-read report for the patient">` +
            `<i class="fa-solid fa-chart-column" aria-hidden="true"></i><span>Smart Report</span></button>`;
        const button = wrap.firstElementChild;
        button.className = className;
        if (labelClass) button.querySelector("span").className = labelClass;
        button.addEventListener("click", async () => {
            try {
                const api = await loadSmartReport();
                api.open(bookingId, button, { note: "Made from the saved results, with all tests of this booking." });
            } catch (error) {
                alert(error.message);
            }
        });
        neighbour.before(wrap);
        return button;
    }

    /**
     * Public report page link (QR code / WhatsApp message). The page reads
     * ?value=<report id or booking id>&id=<tenant id>.
     */
    function buildPublicReportUrl({ reportId, tenantId, kind = "" } = {}) {
        const params = new URLSearchParams();
        params.set("value", String(reportId || "").trim());
        params.set("id", String(tenantId || "").trim());
        if (kind) params.set("kind", kind);
        return `${window.location.origin}/pages/pages/download_reports.html?${params.toString()}`;
    }

    ensureReportDockStyles();

    window.ReportActionHelpers = {
        openSendReportDialog,
        loadShareDialog,
        addSmartReportButton,
        buildPublicReportUrl,
        mountReportActionDock,
        normalizeCounters,
        normalizeActionHistory,
        setStatus,
        isEditableKeyboardTarget,
        bindPageLevelEnterShortcut,
        buildAttachmentFileName,
        resolveDoctorEmail,
        buildShareSummary,
        updateButtonLabel,
        applyActionCounts,
        createActionRequestId,
        mergeQueuedActionStats,
        subscribeToActionUpdates,
        trackAction,
        fetchActionStats,
        flushPendingActions,
        sendPdfByEmail,
        loadClinicalRangeEvaluator,
        evaluateLegacyTestAbnormal,
        applyLegacyAbnormalHighlightStyles,
        fetchAndApplyLegacyPrintSettings,
        loadSelectiveReportEngine,
        resolveInitialSelectiveReport,
        mountReportFilterDrawer,
        isSelectivePrintActive,
        setActiveSelectiveState,
        resolveHeaderDoctorName,
        resolveHeaderAgeSex,
        resolveHeaderLabName,
        resolveHeaderInvestigationsText,
        loadSignatureLayoutEngine,
        applySignatureLayoutToFooterContainer,
        loadPanelMethodInstrumentHelpers,
        mountPdfLetterheadPicker,
    };
})();

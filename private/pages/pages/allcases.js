async function allcases() {

    let BASE_URL = window.location.origin;
    const islayerone = user?.tenantId?.modelType === "1layer" || user?.role === "LAYER_1_ADMIN" || window.role === "admin1layer";
    const limit = 100;
    const filterIds = [
        "reg-no",
        "patient-name",
        "franchisee",
        "gender",
        "patient-phone",
        "barcode",
        "lab-name",
        "status",
        "payment-filter",
        "external-reports-filter",
        "start-date",
        "end-date"
    ];
    const canModifyExternalReports =
        user?.role !== "staff" ||
        (Boolean(user?.permissions?.canViewReports) &&
            Boolean(user?.permissions?.canManageBookings || user?.permissions?.canManageTest));

    function updateRowExternalBadge(bookingId, counts) {
        if (!bookingId || !counts) return;
        if (Array.isArray(currentLoadedBookings)) {
            const match = currentLoadedBookings.find((b) => String(b.bookingId) === String(bookingId));
            if (match) {
                match.externalReportCount = Number(counts.count || 0);
                match.externalReportsExpiringSoonCount = Number(counts.expiringSoonCount || 0);
                match.externalReportsCriticalCount = Number(counts.criticalExpiringCount || 0);
                match.externalDefaultCount = Number(counts.defaultCount || 0);
            }
        }
        const row = document.querySelector(`#tbody tr[data-booking-id="${CSS.escape(String(bookingId))}"]`);
        if (!row) return;
        try {
            const bData = JSON.parse(row.getAttribute("data-booking") || "{}");
            bData.externalReportCount = Number(counts.count || 0);
            bData.externalReportsExpiringSoonCount = Number(counts.expiringSoonCount || 0);
            bData.externalReportsCriticalCount = Number(counts.criticalExpiringCount || 0);
            bData.externalDefaultCount = Number(counts.defaultCount || 0);
            row.setAttribute("data-booking", JSON.stringify(bData));
        } catch (e) { /* ignore */ }
        const btn = row.querySelector(".ext-attach-pill");
        if (!btn) return;
        const cnt = Number(counts.count || 0);
        const soon = Number(counts.expiringSoonCount || 0) > 0;
        const crit = Number(counts.criticalExpiringCount || 0) > 0;
        btn.classList.toggle("has-files", cnt > 0);
        btn.classList.toggle("has-warning", soon && !crit);
        btn.classList.toggle("has-critical", crit);
        btn.setAttribute("aria-label", `External reports (${cnt})`);
        btn.title = cnt > 0
            ? `External Reports (${cnt})${crit ? " — Expiring within 2 days" : soon ? " — Expiring within 7 days" : ""} — Click to view or drop files on row`
            : "Click to attach External Reports or drag & drop PDF/JPG/PNG onto this row";
        btn.innerHTML = `<i class="fa-solid fa-paperclip" style="pointer-events:none;"></i>${cnt > 0 ? `<span class="ext-pill-count" style="pointer-events:none;">${cnt}</span>` : ""}${crit || soon ? '<span class="ext-pill-dot" aria-hidden="true" style="pointer-events:none;"></span>' : ""}`;
    }
    const currencyFormatter = new Intl.NumberFormat("en-IN", {
        style: "currency",
        currency: "INR",
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });
    const countFormatter = new Intl.NumberFormat("en-IN");

    // "Showing 1–100 of 1,234 · Page 1 of 13" + disabled state on Prev/Next
    function updatePagination(total, shownCount) {
        const pageCounterEl = document.getElementById("pagecounter");
        const prevBtn = document.getElementById("previous");
        const nextBtn = document.getElementById("next");
        const safeTotal = Number(total) || 0;
        if (pageCounterEl) {
            if (!safeTotal) {
                pageCounterEl.textContent = "No results";
            } else {
                const from = (currentPage - 1) * limit + 1;
                const to = Math.min(safeTotal, from + Math.max(0, (Number(shownCount) || 0) - 1));
                pageCounterEl.textContent = `Showing ${countFormatter.format(from)}–${countFormatter.format(to)} of ${countFormatter.format(safeTotal)} · Page ${currentPage} of ${totalPages}`;
            }
        }
        if (prevBtn) prevBtn.disabled = currentPage <= 1;
        if (nextBtn) nextBtn.disabled = currentPage >= totalPages;
    }

    // ---------- Horizontal scroll assist ----------
    // The table's own scrollbar sits after the last row, so mouse users never find it.
    // A sticky handle (track + ‹ › buttons) mirrors the table's horizontal scroll at the
    // bottom of the screen, and edge fades show that more columns are off-screen.
    let refreshCasesHorizontalScroll = () => {};

    function setupCasesHorizontalScroll() {
        const scroller = document.querySelector(".cases-table-scroll");
        const frame = document.getElementById("casesTableFrame");
        const bar = document.getElementById("casesHScroll");
        const track = document.getElementById("casesHScrollTrack");
        const thumb = document.getElementById("casesHScrollThumb");
        if (!scroller || !bar || !track || !thumb) return;
        if (scroller.dataset.hscrollBound === "true") {
            refreshCasesHorizontalScroll();
            return;
        }
        scroller.dataset.hscrollBound = "true";
        const [prevBtn, nextBtn] = bar.querySelectorAll(".hscroll-btn");
        const MIN_THUMB_PX = 40;

        const maxScroll = () => Math.max(0, scroller.scrollWidth - scroller.clientWidth);
        const thumbWidth = () => Math.max(
            MIN_THUMB_PX,
            Math.round(track.clientWidth * (scroller.clientWidth / Math.max(1, scroller.scrollWidth)))
        );
        const thumbTravel = () => Math.max(1, track.clientWidth - thumbWidth());

        // Thumb, edge fades and ‹ › state always follow the table's real scroll position
        const paint = () => {
            const max = maxScroll();
            const left = scroller.scrollLeft;
            const hasOverflow = max > 2;
            const progress = max ? left / max : 0;
            thumb.style.width = `${thumbWidth()}px`;
            thumb.style.transform = `translateX(${Math.round(progress * thumbTravel())}px)`;
            track.setAttribute("aria-valuenow", String(Math.round(progress * 100)));
            frame?.classList.toggle("can-scroll-left", hasOverflow && left > 2);
            frame?.classList.toggle("can-scroll-right", hasOverflow && left < max - 2);
            if (prevBtn) prevBtn.disabled = left <= 2;
            if (nextBtn) nextBtn.disabled = left >= max - 2;
        };

        refreshCasesHorizontalScroll = () => {
            const hasOverflow = maxScroll() > 2;
            bar.hidden = !hasOverflow;
            scroller.classList.toggle("has-hscroll-assist", hasOverflow);
            paint();
        };

        scroller.addEventListener("scroll", paint, { passive: true });

        // Drag the thumb
        let drag = null;
        thumb.addEventListener("pointerdown", (event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.stopPropagation();
            drag = { startX: event.clientX, startLeft: scroller.scrollLeft, pointerId: event.pointerId };
            thumb.setPointerCapture(event.pointerId);
            bar.classList.add("is-dragging");
        });
        thumb.addEventListener("pointermove", (event) => {
            if (!drag || event.pointerId !== drag.pointerId) return;
            const pxPerThumbPx = maxScroll() / thumbTravel();
            scroller.scrollLeft = drag.startLeft + (event.clientX - drag.startX) * pxPerThumbPx;
        });
        const endDrag = (event) => {
            if (!drag || event.pointerId !== drag.pointerId) return;
            drag = null;
            bar.classList.remove("is-dragging");
        };
        thumb.addEventListener("pointerup", endDrag);
        thumb.addEventListener("pointercancel", endDrag);

        // Click on the track: bring that part of the table into view
        track.addEventListener("pointerdown", (event) => {
            if (event.target === thumb || event.button !== 0) return;
            const rect = track.getBoundingClientRect();
            const ratio = (event.clientX - rect.left - thumbWidth() / 2) / thumbTravel();
            scroller.scrollTo({ left: Math.min(1, Math.max(0, ratio)) * maxScroll(), behavior: "smooth" });
        });

        // Mouse wheel over the handle scrolls the table sideways
        bar.addEventListener("wheel", (event) => {
            const delta = Math.abs(event.deltaY) > Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
            if (!delta) return;
            event.preventDefault();
            scroller.scrollLeft += delta;
        }, { passive: false });

        bar.querySelectorAll(".hscroll-btn").forEach((btn) => {
            btn.addEventListener("click", () => {
                const dir = Number(btn.dataset.dir) || 1;
                scroller.scrollBy({ left: dir * Math.max(160, scroller.clientWidth * 0.6), behavior: "smooth" });
            });
        });

        if (typeof ResizeObserver === "function") {
            const observer = new ResizeObserver(() => refreshCasesHorizontalScroll());
            observer.observe(scroller);
            observer.observe(track);
            const table = scroller.querySelector("table");
            if (table) observer.observe(table);
        } else {
            window.addEventListener("resize", () => refreshCasesHorizontalScroll());
        }
        refreshCasesHorizontalScroll();
    }

    function toValidDate(value) {
        if (!value) return null;
        const date = new Date(value);
        return Number.isNaN(date.getTime()) ? null : date;
    }

    // Compact "2h 14m" / "3d 4h" / "12m" duration
    function formatDuration(ms) {
        const minutes = Math.max(0, Math.round(ms / 60000));
        if (minutes < 60) return `${minutes}m`;
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return `${hours}h ${minutes % 60}m`;
        const days = Math.floor(hours / 24);
        return `${days}d ${hours % 24}h`;
    }

    function formatShortDateTime(date) {
        return `${date.toLocaleDateString("en-GB", { day: "2-digit", month: "short" })}, ${date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true })}`;
    }

    // Safe DOM updates with null checks
    const labelForChange = document.getElementById('labelforchange');
    const tableColFour = document.getElementById('tablecolfour');
    const tableColFive = document.getElementById('tablecolfive');
    const layeredInput = document.getElementById('layeredinput');

    if (labelForChange) labelForChange.textContent = islayerone ? "Doctor" : "Franchisee";
    if (tableColFour) tableColFour.textContent = islayerone ? "Doctor" : "Franchisee";
    // Single-layer labs don't use received barcodes; amount now lives in the Payment column.
    if (tableColFive) tableColFive.style.display = islayerone ? "none" : "";
    if (layeredInput) layeredInput.style.display = islayerone ? "none" : "";
    // Single-layer labs search this box by referring doctor, not franchisee.
    const franchiseeInput = document.getElementById("franchisee");
    if (franchiseeInput) franchiseeInput.placeholder = islayerone ? "Search by doctor" : "Search by franchisee";
    const kpiBarcodes = document.getElementById("kpiBarcodes");
    if (kpiBarcodes) kpiBarcodes.hidden = islayerone;

    let currentPage = 1;
    let totalPages = 1;
    let intervalId;
    let filterDebounceTimer;
    let currentLoadedBookings = [];

    // Clean up any stale invoice modal on body from prior page view
    const staleModal = document.querySelector("body > #invoiceCustomizerModal");
    const containerModal = document.querySelector(".container-allcases #invoiceCustomizerModal");
    if (staleModal && containerModal && staleModal !== containerModal) {
        staleModal.remove();
    }
    const staleExcelModal = document.querySelector("body > #excelExportModal");
    const containerExcelModal = document.querySelector(".container-allcases #excelExportModal");
    if (staleExcelModal && containerExcelModal && staleExcelModal !== containerExcelModal) {
        staleExcelModal.remove();
    }

    // Global variables for popup with null checks
    const popup = document.getElementById("messagePopup");
    const overlay = document.getElementById("popupOverlay");
    const sendMessageBtn = document.getElementById("sendMessage");
    const closePopupBtn = document.getElementById("closePopup");
    const messagesDiv = document.getElementById("messages");

    function showLoader() {
        const loader = document.querySelector(".loader");
        if (loader) {
            loader.style.display = "flex";
        }
    }

    function hideLoader() {
        const loader = document.querySelector(".loader");
        if (loader) {
            loader.style.display = "none";
        }
    }

    // ============================================================
    // REPORT DOWNLOAD & MERGE FUNCTIONALITY
    // ============================================================
    const DOWNLOAD_ELIGIBLE_STATUSES = ['completed', 'partially completed', 'partial completed', 'partial', 'partially ready'];
    const LETTERHEAD_STORAGE_KEY = 'allReportsLetterheadPreference';
    let isBulkDownloading = false;
    let cancelBulkDownload = false;

    function showAppToast(message, type = "success") {
        const existing = document.querySelectorAll(".app-toast");
        existing.forEach(t => t.remove());
        const toast = document.createElement("div");
        toast.className = `app-toast ${type}`;
        const icon = type === "error" ? "fa-circle-exclamation" : (type === "info" ? "fa-circle-info" : "fa-circle-check");
        toast.innerHTML = `<i class="fas ${icon}" style="margin-right: 8px;"></i><span>${escapeHtml(message)}</span>`;
        document.body.appendChild(toast);
        setTimeout(() => {
            toast.style.transition = "opacity 0.3s ease, transform 0.3s ease";
            toast.style.opacity = "0";
            toast.style.transform = "translateY(-10px)";
            setTimeout(() => toast.remove(), 350);
        }, 3600);
    }

    // Premium Industry-Level Report Download Buffer
    const ReportDownloadBuffer = {
        overlay: null,
        titleEl: null,
        metaEl: null,
        bookingTag: null,
        bookingIdEl: null,
        patientTag: null,
        patientNameEl: null,
        statusTextEl: null,
        barEl: null,
        countTextEl: null,
        percentTextEl: null,
        cancelBtn: null,
        cancelHandler: null,
        autoHideTimeout: null,

        init() {
            this.overlay = document.getElementById("reportDownloadOverlay");
            if (!this.overlay) return;
            this.titleEl = document.getElementById("reportBufferTitle");
            this.metaEl = document.getElementById("reportBufferMeta");
            this.bookingTag = document.getElementById("reportBufferBookingTag");
            this.bookingIdEl = document.getElementById("reportBufferBookingId");
            this.patientTag = document.getElementById("reportBufferPatientTag");
            this.patientNameEl = document.getElementById("reportBufferPatientName");
            this.statusTextEl = document.getElementById("reportBufferStatusText");
            this.barEl = document.getElementById("reportBufferBar");
            this.countTextEl = document.getElementById("reportBufferCountText");
            this.percentTextEl = document.getElementById("reportBufferPercentText");
            this.cancelBtn = document.getElementById("reportBufferCancelBtn");

            if (this.cancelBtn) {
                this.cancelBtn.onclick = (e) => {
                    e.preventDefault();
                    if (typeof this.cancelHandler === 'function') {
                        this.cancelHandler();
                    }
                };
            }
        },

        show({ title = 'Generating Clinical Report', bookingId = '', patientName = '', status = 'Fetching patient diagnostics...', percent = null, total = null, current = null, canCancel = false, onCancel = null } = {}) {
            if (this.autoHideTimeout) {
                clearTimeout(this.autoHideTimeout);
                this.autoHideTimeout = null;
            }
            if (!this.overlay) this.init();
            if (!this.overlay) return;

            this.cancelHandler = onCancel;
            if (this.titleEl) this.titleEl.textContent = title;

            let hasMeta = false;
            if (this.bookingTag && this.bookingIdEl) {
                if (bookingId) {
                    this.bookingIdEl.textContent = bookingId;
                    this.bookingTag.style.display = "inline-flex";
                    hasMeta = true;
                } else {
                    this.bookingTag.style.display = "none";
                }
            }
            if (this.patientTag && this.patientNameEl) {
                if (patientName) {
                    this.patientNameEl.textContent = patientName;
                    this.patientTag.style.display = "inline-flex";
                    hasMeta = true;
                } else {
                    this.patientTag.style.display = "none";
                }
            }
            if (this.metaEl) this.metaEl.style.display = hasMeta ? "inline-flex" : "none";

            this.update({ status, percent, total, current });

            if (this.cancelBtn) {
                this.cancelBtn.style.display = canCancel ? "inline-flex" : "none";
                this.cancelBtn.innerHTML = '<i class="fas fa-circle-stop"></i> Cancel Download';
                this.cancelBtn.disabled = false;
            }

            this.overlay.style.display = "flex";
            void this.overlay.offsetWidth;
            this.overlay.classList.add("is-visible");
        },

        update({ title, bookingId, patientName, status, percent = null, total = null, current = null } = {}) {
            if (!this.overlay) return;
            if (title && this.titleEl) this.titleEl.textContent = title;
            if (bookingId && this.bookingIdEl) this.bookingIdEl.textContent = bookingId;
            if (patientName && this.patientNameEl) this.patientNameEl.textContent = patientName;
            if (status && this.statusTextEl) this.statusTextEl.textContent = status;

            if (this.barEl) {
                if (typeof percent === 'number' && !isNaN(percent)) {
                    this.barEl.classList.remove('indeterminate');
                    this.barEl.style.width = `${Math.min(100, Math.max(0, percent))}%`;
                    if (this.percentTextEl) this.percentTextEl.textContent = `${Math.round(percent)}%`;
                } else {
                    this.barEl.classList.add('indeterminate');
                    this.barEl.style.width = '45%';
                    if (this.percentTextEl) this.percentTextEl.textContent = '';
                }
            }

            if (this.countTextEl) {
                if (typeof current === 'number' && typeof total === 'number' && total > 0) {
                    this.countTextEl.textContent = `Processing ${current} of ${total}...`;
                } else {
                    this.countTextEl.textContent = 'Please wait...';
                }
            }
        },

        hide(delay = 300) {
            if (!this.overlay) return;
            if (this.autoHideTimeout) clearTimeout(this.autoHideTimeout);
            this.autoHideTimeout = setTimeout(() => {
                if (this.overlay) {
                    this.overlay.classList.remove("is-visible");
                    setTimeout(() => {
                        if (this.overlay && !this.overlay.classList.contains("is-visible")) {
                            this.overlay.style.display = "none";
                        }
                    }, 260);
                }
            }, delay);
        }
    };

    // Booking lifecycle: On Hold -> pending -> Partially Completed -> completed
    // (Hold / clinical are manual flags, cancelled is terminal).
    const BOOKING_STATUS_META = {
        'on hold': { label: 'On Hold', color: 'rgba(148, 163, 184, 0.16)', badge: '#64748b' },
        'pending': { label: 'Pending', color: 'rgba(245, 158, 11, 0.12)', badge: '#d97706' },
        'partially completed': { label: 'Partially Completed', color: 'rgba(59, 130, 246, 0.11)', badge: '#2563eb' },
        'completed': { label: 'Completed', color: 'rgba(34, 197, 94, 0.11)', badge: '#16a34a' },
        'hold': { label: 'Hold', color: 'rgba(249, 115, 22, 0.13)', badge: '#ea580c' },
        'clinical': { label: 'Clinical', color: 'rgba(168, 85, 247, 0.11)', badge: '#9333ea' },
        'cancelled': { label: 'Cancelled', color: 'rgba(239, 68, 68, 0.11)', badge: '#dc2626' },
    };

    function normalizeBookingStatus(status) {
        const s = String(status || '').trim().toLowerCase();
        if (!s) return 'pending';
        if (s === 'canceled') return 'cancelled';
        if (s.includes('partial')) return 'partially completed';
        if (s === 'complete' || s === 'completed') return 'completed';
        return s;
    }

    function getBookingStatusMeta(status) {
        const key = normalizeBookingStatus(status);
        return BOOKING_STATUS_META[key] || { label: String(status || 'Pending'), color: 'rgba(59, 130, 246, 0.08)', badge: '#475569' };
    }

    function isDownloadEligible(status) {
        const s = String(status || '').trim().toLowerCase();
        return DOWNLOAD_ELIGIBLE_STATUSES.includes(s);
    }

    function getLetterheadPreference() {
        try {
            const saved = localStorage.getItem(LETTERHEAD_STORAGE_KEY);
            if (saved === 'with' || saved === 'without') return saved;
        } catch (e) { }
        return 'without';
    }

    function setLetterheadPreference(value) {
        const safeValue = value === 'with' ? 'with' : 'without';
        try {
            localStorage.setItem(LETTERHEAD_STORAGE_KEY, safeValue);
        } catch (e) { }
        syncLetterheadUI(safeValue);
    }

    function syncLetterheadUI(value) {
        const seg = document.getElementById('allcases-letterhead-seg');
        if (!seg) return;
        seg.querySelectorAll('.seg-option').forEach(btn => {
            const active = btn.getAttribute('data-value') === value;
            btn.classList.toggle('active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
    }

    let extReportsCtrlInstance = null;
    let extReportsLoadPromise = null;
    const EXTERNAL_REPORTS_SCRIPT_URL = "/js/externalReportsModal.js?v=6";

    function loadExternalReportsScriptOnce(src) {
        return new Promise((resolve, reject) => {
            if (window.LabFlowExternalReports && typeof window.LabFlowExternalReports.createController === "function") {
                resolve(true);
                return;
            }
            const script = document.createElement("script");
            script.src = src;
            script.async = true;
            script.dataset.extReportsScript = "true";
            script.onload = () => {
                if (window.LabFlowExternalReports && typeof window.LabFlowExternalReports.createController === "function") {
                    resolve(true);
                } else {
                    script.remove();
                    reject(new Error("External Reports module failed to initialize."));
                }
            };
            script.onerror = () => {
                script.remove();
                reject(new Error(`Could not load External Reports script (${src}).`));
            };
            document.head.appendChild(script);
        });
    }

    async function ensureExternalReportsController() {
        if (extReportsCtrlInstance) return extReportsCtrlInstance;
        if (!window.LabFlowExternalReports?.createController) {
            if (!extReportsLoadPromise) {
                extReportsLoadPromise = loadExternalReportsScriptOnce(EXTERNAL_REPORTS_SCRIPT_URL).catch((err) => {
                    extReportsLoadPromise = null;
                    throw err;
                });
            }
            await extReportsLoadPromise;
        }
        extReportsCtrlInstance = window.LabFlowExternalReports.createController({
            baseUrl: BASE_URL,
            showToast: (msg, type) => showAppToast(msg, type),
            getLetterheadPreference: () => getLetterheadPreference(),
            ReportDownloadBuffer,
            canWrite: canModifyExternalReports,
            onCountsChanged: updateRowExternalBadge,
        });
        return extReportsCtrlInstance;
    }

    // Pre-warm module asynchronously so clicks & row drag-drops react instantaneously
    ensureExternalReportsController().catch(() => {});

    // Smart Report dialog (public/js/smartReport.js), loaded on first use.
    async function openSmartReport(bookingId, trigger) {
        if (!window.LabFlowSmartReport) {
            await new Promise((resolve, reject) => {
                const script = document.createElement("script");
                script.src = "/js/smartReport.js?v=1";
                script.onload = resolve;
                script.onerror = () => { script.remove(); reject(new Error("Could not open the Smart Report. Please try again.")); };
                document.head.appendChild(script);
            });
        }
        window.LabFlowSmartReport.open(bookingId, trigger);
    }

    function getReportFilename(patientName, bookingId) {
        let cleanName = String(patientName || '')
            .normalize('NFKC')
            .replace(/[<>:"/\\|?*\u0000-\u001F]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .replace(/[. ]+$/g, '');

        if (!cleanName || cleanName === '-' || cleanName.toUpperCase() === 'N/A' || cleanName.toUpperCase() === 'UNDEFINED') {
            cleanName = bookingId ? `Report_${bookingId}` : 'Report';
        }
        return `${cleanName}.pdf`;
    }

    async function fetchReportData(value1) {
        try {
            const response = await fetch(`${BASE_URL}/api/v1/user/ReportData`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ value1 })
            });
            if (!response.ok) {
                const failure = await response.json().catch(() => null);
                // Negative booking wallet: the server holds the report.
                if (failure?.code === 'WALLET_NEGATIVE') return { walletHold: failure };
                throw new Error('Failed to fetch report data');
            }
            return await response.json();
        } catch (error) {
            console.error('Error fetching report:', error);
            return null;
        }
    }

    async function autogeneratingpdf({ value1 = '', startDate = '', patientname, bookingId = '', skipLoader = true } = {}) {
        try {
            if (!skipLoader) showLoader();

            const response = await fetch(`${BASE_URL}/api/v1/user/get-pdf`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({
                    value1,
                    checkBox: startDate === 'with' ? false : true,
                    bookingId,
                    auditAction: 'DOWNLOAD'
                })
            });

            if (!response.ok) {
                const failure = await response.json().catch(() => null);
                return {
                    ok: false,
                    walletHold: failure?.code === 'WALLET_NEGATIVE' ? failure : null,
                    message: failure?.message || '',
                };
            }

            const pdfBlob = await response.blob();
            const pdfUrl = URL.createObjectURL(pdfBlob);

            const link = document.createElement('a');
            link.href = pdfUrl;
            link.download = getReportFilename(patientname, bookingId);
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            setTimeout(() => URL.revokeObjectURL(pdfUrl), 500);

            try {
                if (bookingId && window.ReportPrintAudit && typeof window.ReportPrintAudit.updateBadges === 'function') {
                    window.ReportPrintAudit.updateBadges(bookingId, { isPrinted: true });
                }
            } catch (e) { /* ignore */ }

            return { ok: true };
        } catch (error) {
            console.error('Error generating PDF:', error);
            return { ok: false, message: '' };
        } finally {
            if (!skipLoader) hideLoader();
        }
    }

    function findBookingRow(bookingId) {
        const tbody = document.getElementById('tbody');
        if (!tbody || !bookingId) return null;
        return tbody.querySelector(`tr[data-booking-id="${CSS.escape(String(bookingId))}"]`);
    }

    function getDefaultExternalCount(bookingId, row) {
        const cachedBooking = Array.isArray(currentLoadedBookings)
            ? currentLoadedBookings.find((b) => String(b.bookingId) === String(bookingId))
            : null;
        if (cachedBooking) return Number(cachedBooking.externalDefaultCount || 0);
        if (row) {
            try {
                return Number(JSON.parse(row.getAttribute('data-booking') || '{}')?.externalDefaultCount || 0);
            } catch (_) { /* ignore */ }
        }
        return 0;
    }

    /* ---- X-Ray / USG report PDFs ----
       Radiology studies are reported in the Radiology module (radiologyreports),
       not in the pathology report (/user/ReportData + /user/get-pdf). A
       radiology-only booking has no pathology report at all, so its download
       is the signed radiology report; a mixed booking gets both. */
    const RADIOLOGY_DOWNLOADABLE = new Set(['final', 'amended', 'amending']);

    // Signed studies only. One being amended serves its last signed version
    // (?version=N), never the unsigned draft.
    function signedRadiologyStudies(studies) {
        return (Array.isArray(studies) ? studies : []).filter((s) => s && s.reportId
            && RADIOLOGY_DOWNLOADABLE.has(s.status)
            && (s.status !== 'amending' || Number(s.version) > 0));
    }

    // { studies, radiologyOnly } from the row's status chip data, or from the
    // server when the row was not decorated yet. null = unknown (call failed).
    async function getRadiologyStudies(bookingId, row = null) {
        const tr = row || findBookingRow(bookingId);
        if (tr && tr.getAttribute('data-radiology-checked') === '1') {
            let studies = [];
            try { studies = JSON.parse(tr.getAttribute('data-radiology') || '[]'); } catch (_) { studies = []; }
            return { studies: Array.isArray(studies) ? studies : [], radiologyOnly: tr.getAttribute('data-radiology-only') === '1' };
        }
        try {
            const res = await fetch(`${BASE_URL}/api/v1/radiology/bookings/status`, {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ bookingIds: [String(bookingId)] }),
            });
            if (!res.ok) return null;
            const summary = ((await res.json())?.data || {})[String(bookingId)];
            return {
                studies: Array.isArray(summary?.studies) ? summary.studies : [],
                radiologyOnly: Boolean(summary?.radiologyOnly),
            };
        } catch (_) {
            return null;
        }
    }

    function getRadiologyFilename(patientName, bookingId, studyName) {
        const base = getReportFilename(patientName, bookingId).replace(/\.pdf$/i, '');
        const study = String(studyName || '')
            .normalize('NFKC')
            .replace(/[<>:"/\\|?*\u0000-\u001F]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim()
            .replace(/[. ]+$/g, '');
        return `${base} - ${study || 'Radiology'}.pdf`;
    }

    async function downloadRadiologyStudyPdf(study, { bookingId, patientName, letterhead }) {
        try {
            const params = new URLSearchParams({ letterhead: letterhead === 'with' ? '1' : '0', download: '1' });
            if (study.status === 'amending') params.set('version', String(study.version));
            const reportUrl = `${BASE_URL}/api/v1/radiology/reports/${encodeURIComponent(study.reportId)}`;
            const res = await fetch(`${reportUrl}/pdf?${params.toString()}`, { credentials: 'include', cache: 'no-store' });
            const type = res.headers.get('content-type') || '';
            if (!res.ok || !type.includes('application/pdf')) {
                const failure = await res.json().catch(() => null);
                return {
                    ok: false,
                    walletHold: failure?.code === 'WALLET_NEGATIVE' ? failure : null,
                    message: failure?.message || '',
                };
            }
            const pdfUrl = URL.createObjectURL(await res.blob());
            const link = document.createElement('a');
            link.href = pdfUrl;
            link.download = getRadiologyFilename(patientName, bookingId, study.name);
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            setTimeout(() => URL.revokeObjectURL(pdfUrl), 500);
            fetch(`${reportUrl}/track`, {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'downloadPdf' }),
            }).catch(() => {});
            return { ok: true };
        } catch (error) {
            console.error(`Error downloading radiology report ${study?.reportId}:`, error);
            return { ok: false, message: '' };
        }
    }

    // Each signed study as its own PDF, with the page's letterhead choice.
    async function downloadRadiologyReports(bookingId, patientName, studies, onStatus = null) {
        const list = signedRadiologyStudies(studies);
        if (!list.length) {
            return { ok: false, count: 0, failed: 0, message: `No signed X-Ray / USG report yet for booking ${bookingId}.` };
        }
        const letterhead = getLetterheadPreference();
        let count = 0;
        let message = '';
        for (let i = 0; i < list.length; i++) {
            onStatus?.({
                status: `Generating ${list[i].name || 'X-Ray / USG report'}${list.length > 1 ? ` (${i + 1}/${list.length})` : ''}...`,
                percent: Math.round(40 + (i / list.length) * 55),
            });
            const result = await downloadRadiologyStudyPdf(list[i], { bookingId, patientName, letterhead });
            if (result.walletHold) {
                return { ok: false, count, failed: list.length - count, walletHold: result.walletHold };
            }
            if (result.ok) count += 1;
            else message = result.message || message;
        }
        return {
            ok: count > 0,
            count,
            failed: list.length - count,
            message: count ? '' : (message || `X-Ray / USG report download failed for booking ${bookingId}.`),
        };
    }

    // The pathology report PDF alone (no external attachments).
    async function downloadPathologyReport(bookingId, patientName, onStatus = null) {
        try {
            const patientDetails = await fetchReportData(bookingId);
            if (patientDetails?.walletHold) {
                return { ok: false, walletHold: patientDetails.walletHold };
            }
            if (!patientDetails || !patientDetails._id) {
                return { ok: false, message: `Report data not found for booking ${bookingId}.` };
            }

            const resolvedPatientName = patientDetails.patientName || patientDetails.PatientName || patientName || ('Report_' + bookingId);
            onStatus?.({
                patientName: resolvedPatientName,
                status: 'Applying letterhead, digital signatures & generating PDF...',
                percent: 70,
            });

            const result = await autogeneratingpdf({
                value1: patientDetails._id,
                bookingId: bookingId,
                startDate: getLetterheadPreference(),
                patientname: resolvedPatientName,
                skipLoader: true
            });
            return { ...result, patientName: resolvedPatientName };
        } catch (error) {
            console.error(`Error downloading report for booking ${bookingId}:`, error);
            return { ok: false, message: '' };
        }
    }

    /**
     * Everything "Download" gives for one booking: the pathology report (merged
     * with its default external attachments when it has any) and every signed
     * X-Ray / USG report as its own PDF.
     * -> { ok, walletHold, message, radiologyOnly, pathologyOk, radiologyCount, radiologyFailed, patientName }
     */
    async function downloadBookingReports(bookingId, patientName, { row = null, includeExternal = true, onStatus = null } = {}) {
        const radiology = await getRadiologyStudies(bookingId, row);
        const studies = signedRadiologyStudies(radiology?.studies);
        const radiologyOnly = Boolean(radiology?.radiologyOnly);
        const extCtrl = includeExternal && getDefaultExternalCount(bookingId, row) > 0
            ? await ensureExternalReportsController().catch(() => null)
            : null;
        const quietExt = { skipOverlay: true, quietToast: true, skipWalletModal: true };

        if (radiologyOnly && !studies.length) {
            return {
                ok: false,
                radiologyOnly,
                message: `No signed X-Ray / USG report yet for booking ${bookingId}. Sign it in the radiology report editor first.`,
            };
        }

        let pathology = null;
        if (!radiologyOnly) {
            if (extCtrl) {
                onStatus?.({ status: 'Merging report with external attachments...', percent: 55 });
                pathology = await extCtrl.quickDownloadCombined(bookingId, patientName, quietExt);
            } else {
                pathology = await downloadPathologyReport(bookingId, patientName, onStatus);
            }
            if (pathology?.walletHold) return { ok: false, walletHold: pathology.walletHold };
        }

        let radiologyResult = { count: 0, failed: 0, message: '' };
        if (studies.length) {
            radiologyResult = await downloadRadiologyReports(bookingId, patientName, studies, onStatus);
            if (radiologyResult.walletHold) return { ok: false, walletHold: radiologyResult.walletHold };
        }

        // Radiology-only booking with default attachments: the combined report
        // falls back to the attachments alone when there is no pathology report.
        if (radiologyOnly && extCtrl && radiologyResult.count) {
            await extCtrl.quickDownloadCombined(bookingId, patientName, quietExt);
        }

        const pathologyOk = Boolean(pathology?.ok);
        return {
            ok: radiologyOnly ? radiologyResult.count > 0 : pathologyOk,
            radiologyOnly,
            pathologyOk,
            radiologyCount: radiologyResult.count,
            radiologyFailed: radiologyResult.failed,
            externalSkipped: Number(pathology?.skippedCount || 0),
            patientName: pathology?.patientName || patientName,
            message: (!radiologyOnly && !pathologyOk) ? (pathology?.message || '') : (radiologyResult.message || ''),
        };
    }

    // One booking's download with the progress overlay and a result toast.
    async function runBookingDownload(bookingId, patientName, { row = null, includeExternal = true } = {}) {
        ReportDownloadBuffer.show({
            title: 'Generating Clinical Report',
            bookingId: bookingId,
            patientName: patientName,
            status: 'Fetching patient diagnostics & test data...',
            percent: 25
        });

        const result = await downloadBookingReports(bookingId, patientName, {
            row,
            includeExternal,
            onStatus: (update) => ReportDownloadBuffer.update(update),
        });
        const name = result.patientName || patientName || bookingId;
        const radCount = Number(result.radiologyCount || 0);
        const radFailed = Number(result.radiologyFailed || 0);
        const radLabel = (n) => `${n} X-Ray / USG report${n === 1 ? '' : 's'}`;
        const extSkipped = Number(result.externalSkipped || 0);
        const radFailNote = (radFailed ? ` ${radLabel(radFailed)} could not be downloaded.` : '')
            + (extSkipped ? ` ${extSkipped} external report${extSkipped === 1 ? '' : 's'} could not be read and ${extSkipped === 1 ? 'was' : 'were'} left out. Please re-upload ${extSkipped === 1 ? 'it' : 'them'}.` : '');
        const okTone = radFailed ? 'error' : (extSkipped ? 'info' : 'success');

        if (result.ok) {
            ReportDownloadBuffer.update({ status: 'Report ready! Saving to your downloads...', percent: 100 });
            ReportDownloadBuffer.hide(500);
        } else {
            ReportDownloadBuffer.hide(100);
        }

        if (result.walletHold) {
            // The notice explains who booked it and the negative balance.
            window.LabFlowReportHold?.show(result.walletHold);
            showAppToast(`Report not downloaded: booking ${bookingId} is on hold because the booking wallet balance is negative.`, 'error');
        } else if (result.ok && result.radiologyOnly) {
            showAppToast(`${radCount === 1 ? 'X-Ray / USG report' : radLabel(radCount)} downloaded for ${name}!${radFailNote}`, okTone);
        } else if (result.ok) {
            showAppToast(radCount
                ? `Report and ${radLabel(radCount)} downloaded for ${name}!${radFailNote}`
                : `Report downloaded successfully for ${name}!${radFailNote}`, okTone);
        } else if (radCount) {
            // Mixed booking: the radiology part came, the pathology part did not.
            showAppToast(`${radLabel(radCount)} downloaded, but the pathology report could not be generated for booking ${bookingId}.${result.message ? ` ${result.message}` : ''}`, 'error');
        } else {
            showAppToast(result.message || `Download failed for booking ${bookingId}. Please try again.`, 'error');
        }
        return result;
    }

    // Single report download triggered by clicking Booking ID badge
    async function downloadSingleReport(badgeElement) {
        if (!badgeElement || badgeElement.classList.contains('is-loading')) return;

        const row = badgeElement.closest('tr');
        const bookingId = badgeElement.getAttribute('data-booking-id') || (row ? row.getAttribute('data-booking-id') : '') || badgeElement.textContent.trim();
        const rowStatus = badgeElement.getAttribute('data-status') || (row ? row.getAttribute('data-status') : '');

        // Check eligibility
        if (!isDownloadEligible(rowStatus)) {
            showAppToast('Download not available: Only Completed and Partially Completed reports can be downloaded.', 'error');
            return;
        }

        const patientName = badgeElement.getAttribute('data-patient-name') || (row ? row.getAttribute('data-patient-name') : '');
        const originalHTML = badgeElement.innerHTML;
        badgeElement.classList.add('is-loading');
        badgeElement.innerHTML = `<i class="fas fa-spinner fa-spin"></i> <span>Generating...</span>`;

        try {
            await runBookingDownload(bookingId, patientName, { row });
        } catch (error) {
            console.error(`Error downloading report for booking ${bookingId}:`, error);
            ReportDownloadBuffer.hide(100);
            showAppToast(`Download failed for booking ${bookingId}. Please try again.`, 'error');
        } finally {
            badgeElement.classList.remove('is-loading');
            badgeElement.innerHTML = originalHTML;
        }
    }

    function setBulkDownloadBtnState(iconClass, labelText) {
        const downloadBtn = document.getElementById('downloadSelectedCases');
        if (!downloadBtn) return;
        const icon = downloadBtn.querySelector('i');
        const label = document.getElementById('downloadSelectedCasesLabel');
        if (icon) icon.className = iconClass;
        if (label) label.textContent = labelText;
    }

    async function downloadSelectedReports() {
        const downloadBtn = document.getElementById('downloadSelectedCases');
        if (!downloadBtn) return;

        // If currently downloading, toggle cancel
        if (isBulkDownloading) {
            cancelBulkDownload = true;
            setBulkDownloadBtnState('fas fa-spinner fa-spin', 'Stopping...');
            ReportDownloadBuffer.update({ status: 'Stopping download after current report...' });
            return;
        }

        const checkedBoxes = document.querySelectorAll('#tbody .case-checkbox:checked');
        if (!checkedBoxes.length) {
            showAppToast('Please select at least one booking to download.', 'error');
            return;
        }

        const itemsToDownload = Array.from(checkedBoxes).map(cb => {
            const row = cb.closest('tr');
            const badge = row ? row.querySelector('.booking-id-badge') : null;
            return {
                bookingId: cb.getAttribute('data-booking-id') || (badge ? badge.getAttribute('data-booking-id') : ''),
                patientName: badge ? badge.getAttribute('data-patient-name') : '',
                status: row ? row.getAttribute('data-status') : '',
                row
            };
        }).filter(item => item.bookingId && isDownloadEligible(item.status));

        if (!itemsToDownload.length) {
            showAppToast('None of the selected bookings are eligible for download. Only Completed and Partially Completed reports can be downloaded.', 'error');
            return;
        }

        isBulkDownloading = true;
        cancelBulkDownload = false;
        downloadBtn.classList.add('is-downloading');
        setBulkDownloadBtnState('fas fa-stop', `Stop Download (0/${itemsToDownload.length})`);

        ReportDownloadBuffer.show({
            title: 'Downloading Selected Reports',
            total: itemsToDownload.length,
            current: 1,
            percent: 5,
            status: `Starting download of ${itemsToDownload.length} report(s)...`,
            canCancel: true,
            onCancel: () => {
                cancelBulkDownload = true;
                ReportDownloadBuffer.update({ status: 'Stopping download...' });
            }
        });

        const downloaded = [];
        const heldReports = [];
        const failedReports = [];
        try {
            for (let i = 0; i < itemsToDownload.length; i++) {
                if (cancelBulkDownload) {
                    showAppToast('Download stopped by user.', 'info');
                    break;
                }

                const item = itemsToDownload[i];
                const pct = Math.round(((i) / itemsToDownload.length) * 100);

                setBulkDownloadBtnState('fas fa-spinner fa-spin', `Downloading (${i + 1}/${itemsToDownload.length})… Click to Stop`);
                ReportDownloadBuffer.update({
                    bookingId: item.bookingId,
                    patientName: item.patientName,
                    current: i + 1,
                    total: itemsToDownload.length,
                    percent: Math.max(10, pct),
                    status: `Downloading (${i + 1}/${itemsToDownload.length}): ${item.patientName || item.bookingId}...`
                });

                // pathology report (+ default attachments) and signed X-Ray / USG reports
                const result = await downloadBookingReports(item.bookingId, item.patientName, { row: item.row })
                    .catch(() => ({ ok: false }));
                if (result?.ok) downloaded.push(item.bookingId);
                else if (result?.walletHold) heldReports.push(result.walletHold);
                else failedReports.push(item.bookingId);
            }

            if (heldReports.length) {
                // One notice listing every held booking and the wallet behind it.
                const holds = heldReports.flatMap((payload) => Array.isArray(payload.holds) ? payload.holds : []);
                window.LabFlowReportHold?.show({
                    ...heldReports[0],
                    holds,
                    message: heldReports.length === 1
                        ? heldReports[0].message
                        : `${heldReports.length} of the selected reports were not downloaded because the wallet balance of the account that booked them is negative. `
                          + 'They stay blocked until that wallet is recharged to ₹0.00 or more.',
                });
            }

            if (!cancelBulkDownload) {
                const total = itemsToDownload.length;
                const summary = downloaded.length === total
                    ? `All ${total} report(s) downloaded successfully!`
                    : `Downloaded ${downloaded.length} of ${total} report(s).`
                      + (heldReports.length ? ` ${heldReports.length} on hold (negative wallet balance).` : '')
                      + (failedReports.length ? ` ${failedReports.length} failed: ${failedReports.join(', ')}.` : '');
                ReportDownloadBuffer.update({ percent: 100, status: summary });
                ReportDownloadBuffer.hide(600);
                showAppToast(summary, downloaded.length === total ? 'success' : 'error');
            } else {
                ReportDownloadBuffer.hide(300);
            }
        } finally {
            ReportDownloadBuffer.hide(300);
            isBulkDownloading = false;
            cancelBulkDownload = false;
            downloadBtn.classList.remove('is-downloading');
            setBulkDownloadBtnState('fas fa-download', 'Download Selected');
            updateCasesSelectionState();
        }
    }

    async function mergeSelectedReports() {
        const checkedBoxes = document.querySelectorAll('#tbody .case-checkbox:checked');
        const selectedItems = Array.from(checkedBoxes).map(cb => {
            const row = cb.closest('tr');
            const badge = row ? row.querySelector('.booking-id-badge') : null;
            return {
                bookingId: cb.getAttribute('data-booking-id') || (badge ? badge.getAttribute('data-booking-id') : ''),
                status: row ? row.getAttribute('data-status') : '',
                row
            };
        }).filter(item => item.bookingId && isDownloadEligible(item.status));

        if (selectedItems.length < 2) {
            showAppToast('Please select at least two eligible bookings to merge.', 'error');
            return;
        }
        // The merged PDF holds pathology reports only: an X-Ray / USG-only
        // booking has none, so it is left out (and named) instead of failing.
        const radiologyOnlySkipped = [];

        ReportDownloadBuffer.show({
            title: 'Merging Clinical Reports',
            total: selectedItems.length,
            current: 1,
            percent: 15,
            status: `Preparing to merge ${selectedItems.length} reports into unified PDF...`
        });

        try {
            const reportIds = [];
            for (let i = 0; i < selectedItems.length; i++) {
                const item = selectedItems[i];
                ReportDownloadBuffer.update({
                    current: i + 1,
                    total: selectedItems.length,
                    percent: Math.round(15 + (i / selectedItems.length) * 45),
                    status: `Fetching report ${i + 1} of ${selectedItems.length} (${item.bookingId})...`
                });
                const radiology = await getRadiologyStudies(item.bookingId, item.row);
                if (radiology?.radiologyOnly) {
                    radiologyOnlySkipped.push(item.bookingId);
                    continue;
                }
                const patientDetails = await fetchReportData(item.bookingId);
                if (patientDetails?.walletHold) {
                    // Keep held reports in the request: the server refuses the
                    // whole merge and names every held booking.
                    reportIds.push(patientDetails._id || item.bookingId);
                } else if (patientDetails && patientDetails._id) {
                    reportIds.push(patientDetails._id);
                }
            }

            const skippedNote = radiologyOnlySkipped.length
                ? ` X-Ray / USG-only booking${radiologyOnlySkipped.length === 1 ? '' : 's'} ${radiologyOnlySkipped.join(', ')} ${radiologyOnlySkipped.length === 1 ? 'is' : 'are'} not part of a merge: download ${radiologyOnlySkipped.length === 1 ? 'it' : 'them'} separately.`
                : '';
            if (reportIds.length < 2) {
                throw Object.assign(new Error('Not enough valid reports available to merge.'), {
                    serverMessage: `Not enough pathology reports to merge.${skippedNote}`,
                });
            }

            ReportDownloadBuffer.update({
                percent: 75,
                status: `Merging ${reportIds.length} reports into unified PDF...`
            });

            const letterPadOption = getLetterheadPreference();
            const includeExternalToggle = document.getElementById('mergeIncludeExternalToggle');
            const includeExternal = includeExternalToggle ? Boolean(includeExternalToggle.checked) : false;
            const response = await fetch(`${BASE_URL}/api/v1/user/merge-pdfs`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({
                    reportIds: reportIds,
                    checkBox: letterPadOption === 'with' ? false : true,
                    includeExternal
                })
            });

            if (!response.ok) {
                const failure = await response.json().catch(() => null);
                throw Object.assign(new Error('PDF merge failed on server'), {
                    walletHold: failure?.code === 'WALLET_NEGATIVE' ? failure : null,
                    serverMessage: failure?.message || '',
                });
            }

            ReportDownloadBuffer.update({
                percent: 95,
                status: 'Assembling merged PDF file...'
            });

            const pdfBlob = await response.blob();
            const pdfUrl = URL.createObjectURL(pdfBlob);

            const link = document.createElement('a');
            link.href = pdfUrl;
            link.download = `Merged_Reports_${Date.now()}.pdf`;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            setTimeout(() => URL.revokeObjectURL(pdfUrl), 500);

            ReportDownloadBuffer.update({
                percent: 100,
                status: `Successfully merged ${reportIds.length} reports!`
            });
            ReportDownloadBuffer.hide(600);

            showAppToast(`Successfully merged ${reportIds.length} reports!${skippedNote}`, skippedNote ? 'info' : 'success');
        } catch (error) {
            console.error('Error merging reports:', error);
            ReportDownloadBuffer.hide(200);
            if (error?.walletHold) {
                window.LabFlowReportHold?.show(error.walletHold);
                showAppToast('Merge blocked: one or more selected reports are on hold because the booking wallet balance is negative.', 'error');
            } else {
                showAppToast(error?.serverMessage || 'Merge failed. Please try again.', 'error');
            }
        }
    }

    function updateCasesSelectionState() {
        const checkedBoxes = document.querySelectorAll('#tbody .case-checkbox:checked');
        const allEnabledBoxes = document.querySelectorAll('#tbody .case-checkbox:not(:disabled)');
        const selectAllCheckbox = document.getElementById('selectAllCases');
        const selectedCount = checkedBoxes.length;

        // Update select all checkbox
        if (selectAllCheckbox) {
            if (allEnabledBoxes.length === 0) {
                selectAllCheckbox.checked = false;
                selectAllCheckbox.indeterminate = false;
                selectAllCheckbox.disabled = true;
            } else {
                selectAllCheckbox.disabled = false;
                if (selectedCount === 0) {
                    selectAllCheckbox.checked = false;
                    selectAllCheckbox.indeterminate = false;
                } else if (selectedCount === allEnabledBoxes.length) {
                    selectAllCheckbox.checked = true;
                    selectAllCheckbox.indeterminate = false;
                } else {
                    selectAllCheckbox.checked = false;
                    selectAllCheckbox.indeterminate = true;
                }
            }
        }

        // Update selection count badge
        const countBadge = document.getElementById('casesSelectedCount');
        const countNum = document.getElementById('casesSelectedNum');
        if (countBadge && countNum) {
            if (selectedCount > 0) {
                countBadge.style.display = 'inline-flex';
                countNum.textContent = selectedCount;
            } else {
                countBadge.style.display = 'none';
            }
        }
        const toolbarHint = document.getElementById('casesToolbarHint');
        if (toolbarHint) toolbarHint.style.display = selectedCount > 0 ? 'none' : '';

        // Update Download button label
        const downloadLabel = document.getElementById('downloadSelectedCasesLabel');
        if (downloadLabel && !isBulkDownloading) {
            downloadLabel.textContent = selectedCount > 0 ? `Download Selected (${selectedCount})` : 'Download Selected';
        }

        // Update Merge button visibility (visible when 2 or more selected)
        const mergeBtn = document.getElementById('mergeSelectedCases');
        const mergeLabel = document.getElementById('mergeSelectedCasesLabel');
        const mergeExtWrap = document.getElementById('mergeIncludeExternalWrap');
        if (mergeBtn) {
            if (selectedCount >= 2) {
                mergeBtn.style.display = 'inline-flex';
                if (mergeExtWrap) mergeExtWrap.style.display = 'inline-flex';
                if (mergeLabel) mergeLabel.textContent = `Merge Reports (${selectedCount})`;
            } else {
                mergeBtn.style.display = 'none';
                if (mergeExtWrap) mergeExtWrap.style.display = 'none';
            }
        }

        // Update Print Barcodes button label
        const printBarcodesLabel = document.getElementById('printCasesBarcodesLabel');
        if (printBarcodesLabel) {
            printBarcodesLabel.textContent = selectedCount > 0 ? `Print Barcodes (${selectedCount})` : 'Print Barcodes';
        }

        // Update Excel Export button label & modal badge
        const exportLabel = document.getElementById('exportCasesExcelLabel');
        if (exportLabel && !isExportingExcel) {
            exportLabel.textContent = selectedCount > 0 ? `Export Excel (${selectedCount})` : 'Export to Excel';
        }
        const excelSelectedBadge = document.getElementById('excelSelectedBadge');
        if (excelSelectedBadge) {
            excelSelectedBadge.textContent = `${selectedCount} selected`;
            excelSelectedBadge.style.display = selectedCount > 0 ? 'inline-flex' : 'none';
        }
    }

    async function ensureBarcodeEngineReady() {
        if (window.LabFlowBarcode && typeof window.LabFlowBarcode.openBookingPrintModal === "function") {
            return true;
        }
        const loadScript = (src) => new Promise((resolve) => {
            if (document.querySelector(`script[src="${src}"]`)) {
                resolve(true);
                return;
            }
            const s = document.createElement("script");
            s.src = src;
            s.onload = () => resolve(true);
            s.onerror = () => resolve(false);
            document.head.appendChild(s);
        });
        if (typeof window.JsBarcode !== "function") {
            await loadScript("/vendor/jsbarcode/JsBarcode.all.min.js");
        }
        await loadScript("/js/barcodePrintEngine.js?v=2");
        return Boolean(window.LabFlowBarcode && typeof window.LabFlowBarcode.openBookingPrintModal === "function");
    }

    async function openBarcodeModalForBookings(bookingIds, title) {
        const cleanIds = Array.from(new Set((bookingIds || []).map(id => String(id || "").trim()).filter(Boolean)));
        if (!cleanIds.length) {
            showAppToast("No bookings available to print tube barcodes.", "error");
            return;
        }
        const ready = await ensureBarcodeEngineReady();
        if (!ready) {
            showAppToast("Barcode Print Engine could not be loaded.", "error");
            return;
        }
        window.LabFlowBarcode.openBookingPrintModal({
            title: title || (cleanIds.length === 1 ? `Print Sample Tube Labels — #${cleanIds[0]}` : `Bulk Print Tube Labels (${cleanIds.length} Cases)`),
            bookingIds: cleanIds
        });
    }

    async function openBulkPrintBarcodesFromToolbar() {
        const checkedBoxes = document.querySelectorAll("#tbody .case-checkbox:checked");
        if (checkedBoxes.length > 0) {
            const selectedIds = Array.from(checkedBoxes)
                .map(cb => cb.getAttribute("data-booking-id") || cb.closest("tr")?.getAttribute("data-booking-id") || "")
                .filter(Boolean);
            await openBarcodeModalForBookings(selectedIds, `Print Tube Barcodes (${selectedIds.length} Selected Cases)`);
            return;
        }

        // If no report checkboxes are checked (e.g. pending cases), load all active cases on the current page
        const visibleRows = Array.from(document.querySelectorAll("#tbody tr[data-booking-id]"))
            .filter(r => r.style.display !== "none");
        const pageIds = visibleRows
            .filter(r => {
                const status = String(r.getAttribute("data-status") || "").toLowerCase();
                return status !== "cancelled" && status !== "canceled";
            })
            .map(r => r.getAttribute("data-booking-id"))
            .filter(Boolean);

        if (!pageIds.length) {
            showAppToast("No active cases found in current view to print barcodes.", "error");
            return;
        }

        await openBarcodeModalForBookings(pageIds, `Print Sample Tube Barcodes (${pageIds.length} Cases in Current View)`);
    }

    function openEditBookingPage(booking, row) {
        saveBookingToLocalStorage(booking, row);
        loadPage('editbooking', booking.bookingId, booking._id);
    }

    function getFilterElements() {
        return {
            regNo: document.getElementById("reg-no"),
            patientName: document.getElementById("patient-name"),
            gender: document.getElementById("gender"),
            patientPhone: document.getElementById("patient-phone"),
            labName: document.getElementById("lab-name"),
            status: document.getElementById("status"),
            paymentStatus: document.getElementById("payment-filter"),
            externalReports: document.getElementById("external-reports-filter"),
            franchisee: document.getElementById("franchisee"),
            barcode: document.getElementById("barcode"),
            startDate: document.getElementById("start-date"),
            endDate: document.getElementById("end-date")
        };
    }

    function setTableState(message, className = "table-state-row") {
        const tableBody = document.getElementById("tbody");
        if (!tableBody) return;

        const columnCount = document.querySelectorAll("#bookings-table thead th").length || 7;
        tableBody.innerHTML = `<tr class="${className}"><td colspan="${columnCount}">${message}</td></tr>`;
    }

    function setSearchLoadingState(isLoading) {
        const searchBtn = document.getElementById("search-btn");
        const table = document.getElementById("bookings-table");
        if (searchBtn) {
            searchBtn.disabled = isLoading;
            searchBtn.textContent = isLoading ? "Searching..." : "Search";
        }
        if (table) {
            table.setAttribute("aria-busy", String(isLoading));
        }
    }

    function resetFilters() {
        const elements = getFilterElements();
        Object.values(elements).forEach((element) => {
            if (element) {
                element.value = "";
            }
        });
    }

    function validateDateRange(showAlert = true) {
        const { startDate, endDate } = getFilterElements();

        if (!startDate || !endDate) return true;

        if (startDate.value && endDate.value && new Date(startDate.value) > new Date(endDate.value)) {
            if (showAlert) {
                alert("Start date cannot be greater than End date");
            }
            return false;
        }

        return true;
    }

    function buildFilters() {
        const elements = getFilterElements();
        const doctorOrFranchiseeValue = elements.franchisee?.value.trim() || "";

        return {
            regNo: elements.regNo?.value.trim() || "",
            patientName: elements.patientName?.value.trim() || "",
            gender: elements.gender?.value.trim() || "",
            patientPhone: elements.patientPhone?.value.trim() || "",
            labName: elements.labName?.value.trim() || "",
            status: elements.status?.value.trim() || "",
            paymentStatus: elements.paymentStatus?.value || "",
            hasExternalReports: elements.externalReports?.value === "with" ? "1" : "",
            franchisee: islayerone ? "" : doctorOrFranchiseeValue,
            doctorName: islayerone ? doctorOrFranchiseeValue : "",
            barcode: elements.barcode?.value.trim() || "",
            startDate: elements.startDate?.value || "",
            endDate: elements.endDate?.value || ""
        };
    }

    function triggerSearch(page = 1, debounceMs = 0) {
        if (filterDebounceTimer) {
            clearTimeout(filterDebounceTimer);
        }

        if (debounceMs > 0) {
            filterDebounceTimer = setTimeout(() => {
                fetchBookings(page);
            }, debounceMs);
            return;
        }

        fetchBookings(page);
    }

    async function fetchBookings(page = 1) {
        currentPage = page;

        if (!validateDateRange()) {
            return;
        }

        const filters = buildFilters();

        try {
            setSearchLoadingState(true);
            setTableState("Loading bookings...", "table-state-row loading-state");
            showLoader();

            const response = await fetch(`${BASE_URL}/api/v1/user/get-bookings?page=${page}&limit=${limit}`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(filters)
            });

            const result = await response.json().catch(() => ({}));

            if (!response.ok) {
                throw new Error(result.message || "Failed to fetch bookings");
            }

            const bookings = Array.isArray(result.bookings) ? result.bookings : [];
            currentLoadedBookings = bookings;
            const total = Number(result.total) || 0;
            totalPages = Math.max(1, Math.ceil(total / limit));

            const totalBookingsEl = document.getElementById("totalbookings");
            const totalBarcodesEl = document.getElementById("totalbarcodes");

            if (totalBookingsEl) totalBookingsEl.innerText = countFormatter.format(total);
            updatePagination(total, bookings.length);
            if (totalBarcodesEl) {
                const barcodeCount = bookings.reduce((count, booking) => {
                    if (Array.isArray(booking.barcodeDetails) && booking.barcodeDetails.length > 0) {
                        return count + booking.barcodeDetails.length;
                    }
                    if (Array.isArray(booking.acceptedbarcode)) {
                        return count + booking.acceptedbarcode.length;
                    }
                    return count;
                }, 0);
                totalBarcodesEl.innerText = islayerone ? "" : countFormatter.format(barcodeCount);
            }

            renderPaymentSummary(result.paymentSummary);
            displayBookings(bookings);
            decorateRadiologyRows(bookings);
            updateCasesSelectionState();
        } catch (error) {
            console.error("Error fetching bookings:", error);
            totalPages = 1;

            const totalBookingsEl = document.getElementById("totalbookings");
            const totalBarcodesEl = document.getElementById("totalbarcodes");

            if (totalBookingsEl) totalBookingsEl.innerText = "0";
            if (totalBarcodesEl) totalBarcodesEl.innerText = islayerone ? "" : "0";
            updatePagination(0, 0); // "No results" + resets Prev/Next
            renderPaymentSummary(null);

            setTableState(error.message || "Unable to load bookings right now.", "table-state-row error-state");
            updateCasesSelectionState();
        } finally {
            hideLoader();
            setSearchLoadingState(false);
        }
    }

    function formatBookingDateTime(dateStr, timeStr) {
        const date = new Date(dateStr);

        if (Number.isNaN(date.getTime())) {
            return timeStr ? `${dateStr}, ${timeStr}` : (dateStr || "--");
        }

        const formattedDate = date.toLocaleDateString("en-GB", {
            day: "2-digit",
            month: "short",
            year: "numeric"
        });

        const hasEmbeddedTime = typeof dateStr === "string" && /T\d{2}:\d{2}/.test(dateStr);

        if (!timeStr && !hasEmbeddedTime) {
            return formattedDate;
        }

        const formattedTime = timeStr
            ? (() => {
                const time = new Date(`1970-01-01T${timeStr}`);
                return Number.isNaN(time.getTime())
                    ? timeStr
                    : time.toLocaleTimeString("en-US", {
                        hour: "numeric",
                        minute: "2-digit",
                        hour12: true
                    });
            })()
            : date.toLocaleTimeString("en-US", {
                hour: "numeric",
                minute: "2-digit",
                hour12: true
            });

        return `${formattedDate}, ${formattedTime}`;
    }

    function formatAmount(amount) {
        return currencyFormatter.format(Number(amount) || 0);
    }

    // ============================================================
    // PATIENT PAYMENTS / DUES
    // ============================================================
    const rupeeCompact = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

    function formatRupee(amount) {
        const value = Number(amount) || 0;
        return Number.isInteger(value) ? rupeeCompact.format(value) : formatAmount(value);
    }

    function hasDue(booking) {
        return Boolean(booking?.paymentTracked) && Number(booking?.dueAmount) > 0;
    }

    const PAYMENT_MODE_ICONS = {
        cash: "fa-money-bill-wave",
        upi: "fa-qrcode",
        card: "fa-credit-card",
        online: "fa-globe",
        cheque: "fa-money-check",
    };

    function getPaymentModesLabel(booking) {
        const modes = [...new Set((Array.isArray(booking?.payments) ? booking.payments : [])
            .map((p) => String(p?.mode || "").trim())
            .filter(Boolean))];
        if (!modes.length && booking?.paymentMode && Number(booking?.amountPaid) > 0) modes.push(booking.paymentMode);
        return modes;
    }

    // Payment column: received / due / mode at a glance, click to collect.
    function buildPaymentCell(booking) {
        if (!booking?.paymentTracked) {
            return `
                <button type="button" class="pay-cell is-untracked" title="Is booking ka payment record nahi hai — click karke record karein">
                    <span class="pay-cell-amount">${escapeHtml(formatRupee(booking?.total))}</span>
                    <span class="pay-cell-meta">Not recorded · <u>Record</u></span>
                </button>`;
        }

        const net = Number(booking.netAmount) || 0;
        const paid = Number(booking.amountPaid) || 0;
        const due = Number(booking.dueAmount) || 0;
        const pct = net > 0 ? Math.min(100, Math.round((paid / net) * 100)) : 100;
        const state = due <= 0 ? "is-paid" : (paid > 0 ? "is-partial" : "is-unpaid");
        const modes = getPaymentModesLabel(booking);
        const modeHtml = modes.length
            ? `<span class="pay-cell-mode" title="Payment mode">${modes.map((m) => `<i class="fa-solid ${PAYMENT_MODE_ICONS[m.toLowerCase()] || "fa-wallet"}"></i>`).join("")} ${escapeHtml(modes.join(" + "))}</span>`
            : "";

        const headline = due > 0
            ? `<span class="pay-cell-due">${escapeHtml(formatRupee(due))} <small>due</small></span>`
            : `<span class="pay-cell-ok"><i class="fa-solid fa-circle-check"></i> Paid</span>`;

        return `
            <button type="button" class="pay-cell ${state}" title="${due > 0 ? "Click to collect due" : "Click for payment history"}">
                <span class="pay-cell-top">${headline}${modeHtml}</span>
                <span class="pay-cell-bar" aria-hidden="true"><i style="width:${pct}%"></i></span>
                <span class="pay-cell-meta">${escapeHtml(formatRupee(paid))} of ${escapeHtml(formatRupee(net))} received</span>
            </button>`;
    }

    function renderPaymentSummary(summary) {
        const wrap = document.getElementById("paySummary");
        if (!wrap) return;

        const paymentFilter = document.getElementById("payment-filter")?.value || "";
        if (!summary || (!Number(summary.trackedCount) && !paymentFilter)) {
            wrap.hidden = true;
            return;
        }

        const billed = Number(summary.billed) || 0;
        const collected = Number(summary.collected) || 0;
        const due = Number(summary.due) || 0;
        const dueCount = Number(summary.dueCount) || 0;
        const pct = billed > 0 ? Math.min(100, Math.round((collected / billed) * 100)) : 0;

        const setText = (id, text) => {
            const el = document.getElementById(id);
            if (el) el.textContent = text;
        };
        setText("paySumBilled", formatRupee(billed));
        setText("paySumCollected", formatRupee(collected));
        setText("paySumPct", billed > 0 ? `· ${pct}%` : "");
        setText("paySumDue", formatRupee(due));
        setText("paySumDueCount", dueCount > 0 ? `· ${dueCount} case${dueCount > 1 ? "s" : ""}` : "");

        const bar = document.getElementById("paySumBar");
        if (bar) bar.style.width = `${pct}%`;

        const dueBtn = document.getElementById("paySumDueBtn");
        if (dueBtn) {
            const isDueView = paymentFilter === "due";
            dueBtn.classList.toggle("is-clear", due <= 0 && !isDueView);
            dueBtn.classList.toggle("is-active", isDueView);
            dueBtn.title = isDueView ? "Saare cases dikhayein" : "Sirf due wale cases dikhayein";
            const cta = document.getElementById("paySumDueCta");
            if (cta) cta.innerHTML = isDueView ? 'All <i class="fas fa-xmark"></i>' : 'View <i class="fas fa-arrow-right"></i>';
        }
        wrap.hidden = false;
    }

    function bindPaymentSummaryEvents() {
        const dueBtn = document.getElementById("paySumDueBtn");
        if (dueBtn && !dueBtn.dataset.listenerBound) {
            dueBtn.dataset.listenerBound = "true";
            dueBtn.addEventListener("click", () => {
                const select = document.getElementById("payment-filter");
                if (!select) return;
                select.value = select.value === "due" ? "" : "due";
                triggerSearch(1);
            });
        }

        const paymentSelect = document.getElementById("payment-filter");
        if (paymentSelect && !paymentSelect.dataset.changeBound) {
            paymentSelect.dataset.changeBound = "true";
            paymentSelect.addEventListener("change", () => triggerSearch(1));
        }
    }

    // ---- Payment modal (mounted on <body> so it sits above the app navbar) ----
    const PAYMENT_MODAL_ID = "lfPaymentModal";
    const PAYMENT_MODES = [
        { value: "Cash", icon: "fa-money-bill-wave" },
        { value: "UPI", icon: "fa-qrcode" },
        { value: "Card", icon: "fa-credit-card" },
        { value: "Online", icon: "fa-globe" },
    ];

    function ensurePaymentModalStyles() {
        if (document.getElementById("lfPaymentModalStyles")) return;
        const style = document.createElement("style");
        style.id = "lfPaymentModalStyles";
        style.textContent = `
            .lfpay-overlay { position: fixed; inset: 0; z-index: 2147483000; display: flex; align-items: center; justify-content: center; padding: 16px; background: rgba(15, 23, 42, 0.45); backdrop-filter: blur(3px); animation: lfpayFade .15s ease; font-family: inherit; }
            .lfpay-dialog { width: 100%; max-width: 420px; max-height: calc(100dvh - 32px); overflow: auto; background: #fff; color: #0f172a; border-radius: 16px; box-shadow: 0 24px 60px rgba(15, 23, 42, 0.25); animation: lfpayUp .18s ease; }
            .lfpay-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 18px 20px 6px; }
            .lfpay-head h3 { margin: 0; font-size: 16px; font-weight: 700; }
            .lfpay-head p { margin: 3px 0 0; font-size: 12.5px; color: #64748b; }
            .lfpay-x { width: 32px; height: 32px; border: 0; border-radius: 8px; background: #f1f5f9; color: #475569; cursor: pointer; flex-shrink: 0; }
            .lfpay-body { padding: 12px 20px 20px; }
            .lfpay-figs { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 14px; }
            .lfpay-fig { padding: 10px; border-radius: 10px; background: #f8fafc; border: 1px solid #eef2f6; }
            .lfpay-fig span { display: block; font-size: 10.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; color: #64748b; }
            .lfpay-fig strong { display: block; margin-top: 3px; font-size: 15px; }
            .lfpay-fig.is-due strong { color: #dc2626; }
            .lfpay-fig.is-paid strong { color: #15803d; }
            .lfpay-label { display: block; margin: 0 0 6px; font-size: 12px; font-weight: 600; color: #64748b; }
            .lfpay-amount { display: flex; align-items: center; gap: 8px; height: 48px; padding: 0 14px; border: 1.5px solid #d4d8de; border-radius: 10px; }
            .lfpay-amount:focus-within { border-color: #2563eb; box-shadow: 0 0 0 3px rgba(37, 99, 235, .12); }
            .lfpay-amount span { color: #94a3b8; font-weight: 700; }
            .lfpay-amount input { flex: 1; min-width: 0; border: 0; outline: none; font: inherit; font-size: 20px; font-weight: 700; color: #0f172a; background: transparent; }
            .lfpay-quick { display: flex; gap: 6px; margin-top: 8px; flex-wrap: wrap; }
            .lfpay-quick button { height: 26px; padding: 0 10px; border: 1px solid #e2e8f0; border-radius: 99px; background: #fff; font: inherit; font-size: 12px; font-weight: 600; color: #475569; cursor: pointer; }
            .lfpay-quick button:hover { border-color: #2563eb; color: #2563eb; background: #eff6ff; }
            .lfpay-modes { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; margin: 14px 0 10px; padding: 3px; border-radius: 10px; background: #eef1f5; }
            .lfpay-modes label { position: relative; cursor: pointer; }
            .lfpay-modes input { position: absolute; opacity: 0; pointer-events: none; }
            .lfpay-modes span { display: flex; flex-direction: column; align-items: center; gap: 3px; padding: 7px 2px; border-radius: 8px; font-size: 11.5px; font-weight: 600; color: #64748b; }
            .lfpay-modes input:checked + span { background: #fff; color: #0f172a; box-shadow: 0 1px 3px rgba(15, 23, 42, .12); }
            .lfpay-note { width: 100%; height: 38px; padding: 0 12px; border: 1px solid #e2e8f0; border-radius: 8px; font: inherit; font-size: 13px; outline: none; box-sizing: border-box; }
            .lfpay-note:focus { border-color: #2563eb; }
            .lfpay-err { display: none; margin-top: 10px; padding: 8px 10px; border-radius: 8px; background: #fef2f2; color: #b91c1c; font-size: 12.5px; }
            .lfpay-save { width: 100%; height: 46px; margin-top: 14px; border: 0; border-radius: 10px; background: #16a34a; color: #fff; font: inherit; font-size: 15px; font-weight: 700; cursor: pointer; }
            .lfpay-save:disabled { opacity: .6; cursor: progress; }
            .lfpay-clear { display: flex; align-items: center; gap: 8px; padding: 12px; border-radius: 10px; background: #f0fdf4; color: #15803d; font-size: 13px; font-weight: 600; }
            .lfpay-hist { margin-top: 18px; }
            .lfpay-hist h4 { margin: 0 0 8px; font-size: 11.5px; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; color: #64748b; }
            .lfpay-hist ul { list-style: none; margin: 0; padding: 0; }
            .lfpay-hist li { display: flex; align-items: center; gap: 10px; padding: 8px 0; border-bottom: 1px solid #f1f5f9; font-size: 13px; }
            .lfpay-hist li:last-child { border-bottom: 0; }
            .lfpay-hist .lfpay-mode { padding: 2px 8px; border-radius: 99px; background: #f1f5f9; font-size: 11px; font-weight: 600; color: #475569; }
            .lfpay-hist .lfpay-meta { flex: 1; min-width: 0; color: #64748b; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
            .lfpay-hist strong { white-space: nowrap; }
            .lfpay-empty { color: #94a3b8; font-size: 12.5px; }
            .lfpay-loading { padding: 34px 0; text-align: center; color: #64748b; font-size: 13px; }
            .lfpay-access { display: flex; align-items: flex-start; gap: 10px; margin: 0 0 14px; padding: 10px 12px; border: 1px solid #fde68a; border-radius: 10px; background: #fffbeb; color: #92400e; }
            .lfpay-access > i { margin-top: 2px; }
            .lfpay-access > div { flex: 1; min-width: 0; }
            .lfpay-access strong { display: block; font-size: 13px; }
            .lfpay-access p { margin: 2px 0 0; font-size: 12px; line-height: 1.4; color: #a16207; }
            .lfpay-access button { flex-shrink: 0; height: 30px; padding: 0 12px; border: 1px solid currentColor; border-radius: 8px; background: #fff; color: inherit; font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }
            .lfpay-access button:disabled { opacity: .6; cursor: progress; }
            .lfpay-access.is-open { border-color: #bfdbfe; background: #eff6ff; color: #1e40af; }
            .lfpay-access.is-open p { color: #1d4ed8; }
            #lfpayAccessErr { margin: -6px 0 12px; }
            @keyframes lfpayFade { from { opacity: 0; } to { opacity: 1; } }
            @keyframes lfpayUp { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
            @media (max-width: 520px) {
                .lfpay-overlay { align-items: flex-end; padding: 0; }
                .lfpay-dialog { max-width: 100%; border-radius: 18px 18px 0 0; max-height: 92dvh; }
                .lfpay-amount input, .lfpay-note { font-size: 16px; }
            }
            html[data-theme="dark"] .lfpay-dialog { background: #0f172a; color: #e2e8f0; }
            html[data-theme="dark"] .lfpay-fig { background: #111c31; border-color: #1e293b; }
            html[data-theme="dark"] .lfpay-amount, html[data-theme="dark"] .lfpay-note { border-color: #334155; background: #0b1324; color: #e2e8f0; }
            html[data-theme="dark"] .lfpay-amount input { color: #e2e8f0; }
            html[data-theme="dark"] .lfpay-modes { background: #1e293b; }
            html[data-theme="dark"] .lfpay-modes input:checked + span { background: #0f172a; color: #e2e8f0; }
            html[data-theme="dark"] .lfpay-x { background: #1e293b; color: #cbd5e1; }
            html[data-theme="dark"] .lfpay-hist li { border-color: #1e293b; }
            html[data-theme="dark"] .lfpay-access { background: #2a1f08; border-color: #713f12; color: #fcd34d; }
            html[data-theme="dark"] .lfpay-access p { color: #fde68a; }
            html[data-theme="dark"] .lfpay-access.is-open { background: #0b1d3a; border-color: #1e3a8a; color: #93c5fd; }
            html[data-theme="dark"] .lfpay-access.is-open p { color: #bfdbfe; }
            html[data-theme="dark"] .lfpay-access button { background: transparent; }
        `;
        document.head.appendChild(style);
    }

    function closePaymentModal() {
        document.getElementById(PAYMENT_MODAL_ID)?.remove();
        document.removeEventListener("keydown", onPaymentModalKeydown);
    }

    function onPaymentModalKeydown(event) {
        if (event.key === "Escape") closePaymentModal();
    }

    function formatPaymentDate(value) {
        if (!value) return "";
        const d = new Date(value);
        if (Number.isNaN(d.getTime())) return "";
        return d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
    }

    function renderPaymentModalBody(modal, data) {
        const body = modal.querySelector(".lfpay-body");
        const subtitle = modal.querySelector(".lfpay-head p");
        if (subtitle) subtitle.textContent = `#${data.bookingId} · ${data.patientName || ""}`;

        const due = Number(data.dueAmount) || 0;
        const history = Array.isArray(data.payments) ? data.payments.slice().reverse() : [];

        const formHtml = due > 0 ? `
            <label class="lfpay-label" for="lfpayAmount">Amount received</label>
            <div class="lfpay-amount"><span>₹</span><input type="number" id="lfpayAmount" min="1" max="${due}" step="any" inputmode="decimal" value="${due}"></div>
            <div class="lfpay-quick">
                <button type="button" data-fill="${due}">Full due ${escapeHtml(formatRupee(due))}</button>
                ${due >= 2 ? `<button type="button" data-fill="${Math.round(due / 2)}">Half</button>` : ""}
            </div>
            <div class="lfpay-modes" role="radiogroup" aria-label="Payment mode">
                ${PAYMENT_MODES.map((m, i) => `<label><input type="radio" name="lfpayMode" value="${m.value}" ${i === 0 ? "checked" : ""}><span><i class="fas ${m.icon}"></i>${m.value}</span></label>`).join("")}
            </div>
            <input type="text" class="lfpay-note" id="lfpayNote" maxlength="200" placeholder="Note (optional) — UPI ref, cheque no.">
            <div class="lfpay-err" id="lfpayErr"></div>
            <button type="button" class="lfpay-save" id="lfpaySave"><i class="fas fa-check"></i> Record payment</button>
        ` : `<div class="lfpay-clear"><i class="fas fa-circle-check"></i> Is booking ka poora payment ho chuka hai.</div>`;

        const historyHtml = history.length
            ? `<ul>${history.map((p) => `
                <li>
                    <span class="lfpay-mode">${escapeHtml(p.mode || "Cash")}</span>
                    <span class="lfpay-meta" title="${escapeHtml(p.note || "")}">${escapeHtml(formatPaymentDate(p.receivedAt))}${p.receivedByName ? ` · ${escapeHtml(p.receivedByName)}` : ""}${p.note ? ` · ${escapeHtml(p.note)}` : ""}</span>
                    <strong>${escapeHtml(formatRupee(p.amount))}</strong>
                </li>`).join("")}</ul>`
            : `<div class="lfpay-empty">Abhi tak koi payment record nahi hua.</div>`;

        // Patient report lock (QR code / WhatsApp link) while a due is pending.
        const access = data.reportAccess || null;
        const showAccess = Boolean(access) && data.paymentTracked && due > 0;
        const accessHtml = !showAccess ? "" : (access.released ? `
            <div class="lfpay-access is-open">
                <i class="fas fa-lock-open"></i>
                <div>
                    <strong>Report released to the patient</strong>
                    <p>The patient can download the report before paying.${access.releasedByName ? ` Released by ${escapeHtml(access.releasedByName)}` : ""}${access.releasedAt ? ` on ${escapeHtml(formatPaymentDate(access.releasedAt))}` : ""}.</p>
                </div>
                <button type="button" data-release="false">Lock again</button>
            </div>` : `
            <div class="lfpay-access">
                <i class="fas fa-lock"></i>
                <div>
                    <strong>Report locked for the patient</strong>
                    <p>The QR code and WhatsApp link show a payment-due notice with your phone number until the full amount is paid.</p>
                </div>
                <button type="button" data-release="true">Release</button>
            </div>`);

        body.innerHTML = `
            <div class="lfpay-figs">
                <div class="lfpay-fig"><span>Bill</span><strong>${escapeHtml(formatRupee(data.netAmount))}</strong></div>
                <div class="lfpay-fig is-paid"><span>Paid</span><strong>${escapeHtml(formatRupee(data.amountPaid))}</strong></div>
                <div class="lfpay-fig ${due > 0 ? "is-due" : "is-paid"}"><span>Due</span><strong>${escapeHtml(formatRupee(due))}</strong></div>
            </div>
            ${accessHtml}
            <div class="lfpay-err" id="lfpayAccessErr"></div>
            ${formHtml}
            <div class="lfpay-hist"><h4>Payment history</h4>${historyHtml}</div>
        `;

        body.querySelectorAll("[data-fill]").forEach((btn) => {
            btn.addEventListener("click", () => {
                const input = body.querySelector("#lfpayAmount");
                if (input) { input.value = btn.dataset.fill; input.focus(); }
            });
        });

        body.querySelector("[data-release]")?.addEventListener("click", async (event) => {
            const button = event.currentTarget;
            const release = button.dataset.release === "true";
            const errEl = body.querySelector("#lfpayAccessErr");
            if (errEl) errEl.style.display = "none";
            button.disabled = true;
            button.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
            try {
                const response = await fetch(`${BASE_URL}/api/v1/user/bookings/${encodeURIComponent(data.bookingId)}/report-release`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ release }),
                });
                const result = await response.json().catch(() => ({}));
                if (!response.ok) throw new Error(result.message || "Could not update report access.");
                showAppToast(release ? `Report released · #${data.bookingId}` : `Report locked until paid · #${data.bookingId}`, "success");
                renderPaymentModalBody(modal, result.data || data);
            } catch (error) {
                if (errEl) { errEl.textContent = error.message || "Could not update report access."; errEl.style.display = "block"; }
                button.disabled = false;
                button.textContent = release ? "Release" : "Lock again";
            }
        });

        const saveBtn = body.querySelector("#lfpaySave");
        const amountInput = body.querySelector("#lfpayAmount");
        amountInput?.addEventListener("keydown", (event) => {
            if (event.key === "Enter") { event.preventDefault(); saveBtn?.click(); }
        });
        setTimeout(() => { amountInput?.focus(); amountInput?.select(); }, 50);

        saveBtn?.addEventListener("click", async () => {
            const errEl = body.querySelector("#lfpayErr");
            const showErr = (msg) => { if (errEl) { errEl.textContent = msg; errEl.style.display = "block"; } };
            const amount = Math.round((Number(amountInput?.value) || 0) * 100) / 100;
            if (!(amount > 0)) return showErr("Sahi amount daaliye.");
            if (amount > due) return showErr(`Amount due (${formatRupee(due)}) se zyada nahi ho sakta.`);

            saveBtn.disabled = true;
            saveBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Saving...';
            try {
                const response = await fetch(`${BASE_URL}/api/v1/user/bookings/${encodeURIComponent(data.bookingId)}/payments`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        amount,
                        mode: body.querySelector('input[name="lfpayMode"]:checked')?.value || "Cash",
                        note: body.querySelector("#lfpayNote")?.value || "",
                    }),
                });
                const result = await response.json().catch(() => ({}));
                if (!response.ok) throw new Error(result.message || "Payment record nahi ho paaya.");

                showAppToast(`${formatRupee(amount)} received · #${data.bookingId}`, "success");
                renderPaymentModalBody(modal, result.data || data);
                fetchBookings(currentPage);
            } catch (error) {
                showErr(error.message || "Payment record nahi ho paaya.");
                saveBtn.disabled = false;
                saveBtn.innerHTML = '<i class="fas fa-check"></i> Record payment';
            }
        });
    }

    async function openPaymentModal(bookingId) {
        if (!bookingId) return;
        ensurePaymentModalStyles();
        closePaymentModal();

        const modal = document.createElement("div");
        modal.id = PAYMENT_MODAL_ID;
        modal.className = "lfpay-overlay";
        modal.setAttribute("role", "dialog");
        modal.setAttribute("aria-modal", "true");
        modal.innerHTML = `
            <div class="lfpay-dialog">
                <div class="lfpay-head">
                    <div><h3>Payment</h3><p>#${escapeHtml(bookingId)}</p></div>
                    <button type="button" class="lfpay-x" aria-label="Close"><i class="fas fa-times"></i></button>
                </div>
                <div class="lfpay-body"><div class="lfpay-loading"><i class="fas fa-spinner fa-spin"></i> Loading...</div></div>
            </div>`;
        modal.addEventListener("click", (event) => {
            if (event.target === modal || event.target.closest(".lfpay-x")) closePaymentModal();
        });
        document.body.appendChild(modal);
        document.addEventListener("keydown", onPaymentModalKeydown);

        try {
            const response = await fetch(`${BASE_URL}/api/v1/user/bookings/${encodeURIComponent(bookingId)}/payments`);
            const result = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(result.message || "Payment details load nahi hue.");
            if (!modal.isConnected) return;
            renderPaymentModalBody(modal, result.data || {});
        } catch (error) {
            const body = modal.querySelector(".lfpay-body");
            if (body) body.innerHTML = `<div class="lfpay-err" style="display:block;">${escapeHtml(error.message)}</div>`;
        }
    }

    
    // Floating Portal Popover Management (outside table container so it never clips)
    function closeDropdown() {
        const existing = document.getElementById("allcases-dropdown-popover");
        if (existing) {
            if (existing._trigger) {
                existing._trigger.classList.remove("is-active");
                existing._trigger.setAttribute("aria-expanded", "false");
            }
            existing.remove();
        }
    }

    function positionPopover(popover, triggerBtn, row) {
        if (!popover || !triggerBtn) return;

        const triggerRect = triggerBtn.getBoundingClientRect();
        const menuWidth = popover.offsetWidth;
        const menuHeight = popover.offsetHeight;
        const viewportWidth = window.innerWidth || document.documentElement.clientWidth;
        const viewportHeight = window.innerHeight || document.documentElement.clientHeight;

        const spaceBelow = viewportHeight - triggerRect.bottom;
        const spaceAbove = triggerRect.top;

        // Is this one of the bottom rows of the table?
        const isLastRow = row ? !row.nextElementSibling : false;
        const isSecondLastRow = row && row.nextElementSibling ? !row.nextElementSibling.nextElementSibling : false;

        // Intelligent placement: flip upwards (dropup) for last rows or if space below is limited
        let openUpwards = false;
        if (spaceBelow < menuHeight + 10) {
            openUpwards = spaceAbove >= menuHeight || spaceAbove > spaceBelow;
        } else if ((isLastRow || isSecondLastRow) && spaceAbove >= menuHeight + 10) {
            openUpwards = true;
        }

        let top;
        let maxHeight = Math.min(380, viewportHeight - 20);

        if (openUpwards) {
            top = triggerRect.top - menuHeight - 4;
            if (top < 10) {
                top = 10;
                maxHeight = Math.max(120, triggerRect.top - 16);
            }
            popover.classList.add("dropup");
            popover.classList.remove("dropdown");
        } else {
            top = triggerRect.bottom + 4;
            if (top + menuHeight > viewportHeight - 10) {
                maxHeight = Math.max(120, viewportHeight - top - 10);
            }
            popover.classList.add("dropdown");
            popover.classList.remove("dropup");
        }

        // Align the popup right next to the three-dots button (right-aligned to trigger button)
        let left = triggerRect.right - menuWidth;

        // If aligning right overflows left viewport, align to trigger's left edge
        if (left < 10) {
            left = triggerRect.left;
        }

        // Ensure popover always stays fully visible inside viewport
        if (left + menuWidth > viewportWidth - 10) {
            left = Math.max(10, viewportWidth - menuWidth - 10);
        }
        if (left < 10) {
            left = 10;
        }

        popover.style.maxHeight = `${Math.round(maxHeight)}px`;
        popover.style.top = `${Math.round(top)}px`;
        popover.style.left = `${Math.round(left)}px`;
    }

    function openDropdownMenu(triggerBtn, row, booking) {
        if (!triggerBtn || !row) return;

        const currentPopover = document.getElementById("allcases-dropdown-popover");
        if (currentPopover && currentPopover._trigger === triggerBtn) {
            closeDropdown();
            return;
        }

        closeDropdown();

        triggerBtn.classList.add("is-active");
        triggerBtn.setAttribute("aria-expanded", "true");

        const bookingId = row.getAttribute("data-booking-id");
        const isReportReady = booking ? booking.isreportready : false;
        const isEligibleForDownload = isDownloadEligible(booking?.status);

        // Cancel opens a 2-step dialog (recoverable cancel with auto-delete timer,
        // or instant permanent delete); see /js/bookingCancellation.js.
        const cancelAction = `
            <div class="dropdown-divider"></div>
            <button type="button" class="action-btn cancel-btn" data-action="cancel" title="${isReportReady ? "Report is ready — you can still cancel; it stays restorable until auto-delete" : "Cancel this booking (restorable)"}"><i class="fa-solid fa-ban"></i><span>Cancel Booking</span></button>
            <button type="button" class="action-btn cancel-btn delete-booking-btn" data-action="delete-permanently" title="Delete this booking and all its data now"><i class="fa-solid fa-trash-can"></i><span>Delete Permanently</span></button>`;

        const extCount = Number(booking?.externalReportCount || 0);
        const downloadWithoutExtAction = (isEligibleForDownload && extCount > 0)
            ? `<button type="button" class="action-btn is-pdf-action" data-action="download-without-external">
                <i class="fa-solid fa-file-pdf"></i>
                <span>Download Without Attachments</span>
            </button>`
            : "";
        const downloadExtOnlyAction = extCount > 0
            ? `<button type="button" class="action-btn is-pdf-action" data-action="download-external-only">
                <i class="fa-solid fa-paperclip" style="color:#2563eb;"></i>
                <span>Download Attachments Only (${extCount})</span>
            </button>`
            : "";

        const downloadAction = isEligibleForDownload
            ? `<button type="button" class="action-btn download-report-btn is-pdf-action" data-action="download-report">
                <i class="fa-solid fa-file-arrow-down"></i>
                <span>${extCount > 0 ? "Download (Default Combination)" : "Download Report"}</span>
                <span class="pdf-badge">PDF</span>
            </button>${downloadWithoutExtAction}
            <button type="button" class="action-btn is-pdf-action" data-action="smart-report" title="Easy-to-read report for the patient">
                <i class="fa-solid fa-chart-column" style="color:#059669;"></i>
                <span>Smart Report</span>
                <span class="pdf-badge">PDF</span>
            </button>`
            : "";

        const externalReportsAction = `
            <button type="button" class="action-btn" data-action="external-reports">
                <i class="fa-solid fa-paperclip" style="color:#2563eb;"></i>
                <span>External Reports (${extCount})</span>
            </button>${downloadExtOnlyAction}`;

        const popover = document.createElement("div");
        popover.id = "allcases-dropdown-popover";
        popover.className = "allcases-dropdown-menu allcases-floating-popover";
        popover._trigger = triggerBtn;
        popover._row = row;
        popover.dataset.bookingId = bookingId;

        popover.innerHTML = `
            <button type="button" class="action-btn generate-bill-btn is-pdf-action" data-action="generate-bill">
                <i class="fa-solid fa-file-invoice"></i>
                <span>Generate Bill</span>
                <span class="pdf-badge">PDF</span>
            </button>
            <button type="button" class="action-btn generate-trf-btn is-pdf-action" data-action="generate-trf">
                <i class="fa-solid fa-receipt"></i>
                <span>Generate TRF</span>
                <span class="pdf-badge">PDF</span>
            </button>
            <button type="button" class="action-btn print-barcodes-btn" data-action="print-barcodes">
                <i class="fa-solid fa-barcode" style="color:#4f46e5;"></i>
                <span>Print Barcodes</span>
            </button>
            ${externalReportsAction}
            ${downloadAction}
            <button type="button" class="action-btn payment-btn" data-action="payment">
                <i class="fa-solid fa-indian-rupee-sign" style="color:#16a34a;"></i>
                <span>${!booking?.paymentTracked ? "Record Payment" : (hasDue(booking) ? "Collect Payment" : "Payment History")}</span>
            </button>
            <div class="dropdown-divider"></div>
            <button type="button" class="action-btn edit-booking" data-action="edit-booking">
                <i class="fa-solid fa-file-pen"></i>
                <span>Edit Booking</span>
            </button>
            <button type="button" class="action-btn hold-btn" data-action="hold">
                <i class="fa-solid fa-hands-holding"></i>
                <span>Hold</span>
            </button>
            <button type="button" class="action-btn clinical-btn" data-action="clinical">
                <i class="fa-solid fa-house-chimney-medical"></i>
                <span>Clinical</span>
            </button>
            ${cancelAction}
        `;

        document.body.appendChild(popover);
        positionPopover(popover, triggerBtn, row);

        popover.addEventListener("click", async (ev) => {
            const item = ev.target.closest("[data-action]");
            if (!item) return;
            ev.preventDefault();
            ev.stopPropagation();

            const action = item.getAttribute("data-action");
            closeDropdown();
            const createdBy = row.getAttribute("data-created-by") || booking?.createdBy;

            if (action === "download-report") {
                const badge = row.querySelector(".booking-id-badge");
                if (badge) {
                    await downloadSingleReport(badge);
                }
            } else if (action === "smart-report") {
                await openSmartReport(bookingId, triggerBtn)
                    .catch((err) => showAppToast(err?.message || "Could not open the Smart Report.", "error"));
            } else if (action === "external-reports") {
                try {
                    const extCtrl = await ensureExternalReportsController();
                    extCtrl.open({
                        bookingId,
                        patientName: booking?.patientName || "",
                        status: booking?.status || "",
                    });
                } catch (err) {
                    showAppToast(err?.message || "Could not open External Reports.", "error");
                }
            } else if (action === "download-without-external") {
                await runBookingDownload(bookingId, booking?.patientName || "", { row, includeExternal: false })
                    .catch((err) => {
                        console.error(`Error downloading report for booking ${bookingId}:`, err);
                        ReportDownloadBuffer.hide(100);
                        showAppToast(`Download failed for booking ${bookingId}. Please try again.`, "error");
                    });
            } else if (action === "download-external-only") {
                try {
                    const extCtrl = await ensureExternalReportsController();
                    await extCtrl.quickDownloadAttachmentsOnly(bookingId, booking?.patientName || "");
                } catch (err) {
                    showAppToast(err?.message || "Could not download external attachments.", "error");
                }
            } else if (action === "payment") {
                openPaymentModal(bookingId);
            } else if (action === "generate-bill") {
                openInvoiceCustomizerModal(booking);
            } else if (action === "generate-trf") {
                handleGenerateTRF(bookingId);
            } else if (action === "print-barcodes") {
                await openBarcodeModalForBookings([bookingId], `Print Sample Tube Labels — #${bookingId}`);
            } else if (action === "edit-booking") {
                openEditBookingPage(booking, row);
            } else if (action === "hold") {
                await handleHoldBooking(bookingId, createdBy);
            } else if (action === "clinical") {
                await handleClinicalBooking(bookingId, createdBy);
            } else if (action === "cancel") {
                await handleCancelBooking(bookingId, createdBy, "cancel");
            } else if (action === "delete-permanently") {
                await handleCancelBooking(bookingId, createdBy, "delete");
            }
        });
    }

    function buildBarcodeHtml(booking) {
        if (Array.isArray(booking.barcodeDetails) && booking.barcodeDetails.length > 0) {
            return booking.barcodeDetails.map((detail) => {
                const icon = detail.isLisPresent
                    ? '<i class="fa-solid fa-circle-check barcode-icon barcode-icon-success"></i>'
                    : '<i class="fa-solid fa-circle-xmark barcode-icon barcode-icon-failed"></i>';

                return `<span class="barcode-pill barcode-pill-printable" data-print-barcode="${escapeHtml(detail.barcode)}" title="${detail.isLisPresent ? "LIS data available — Click to print tube barcode" : "Click to print sample tube barcode"}">${icon}${escapeHtml(detail.barcode)}<i class="fa-solid fa-print barcode-print-mini"></i></span>`;
            }).join("");
        }

        if (Array.isArray(booking.acceptedbarcode) && booking.acceptedbarcode.length > 0) {
            return booking.acceptedbarcode
                .map((barcode) => `<span class="barcode-pill barcode-pill-printable" data-print-barcode="${escapeHtml(barcode)}" title="Click to print sample tube barcode (${escapeHtml(barcode)})">${escapeHtml(barcode)}<i class="fa-solid fa-print barcode-print-mini"></i></span>`)
                .join("");
        }

        return '<span class="barcode-empty">No barcode</span>';
    }

    // Compact icon actions (labels live in tooltips / aria-labels) — keeps the column narrow.
    function buildActionCell(booking) {
        const primaryAction = `<a data-page="labreport" class="case-icon-btn is-primary view-bill" role="button" tabindex="0" title="Enter Result" aria-label="Enter result"><i class="fa-solid fa-flask-vial"></i></a>`;
        const secondaryAction = booking.isreportready
            ? `<a data-page="reportFormat" class="case-icon-btn is-report edit-report" role="button" tabindex="0" title="View Report" aria-label="View report"><i class="fa-solid fa-file-lines"></i></a>`
            : `<span class="case-icon-btn is-placeholder" title="Report not generated yet" aria-hidden="true"><i class="fa-solid fa-file-lines"></i></span>`;
        const extCount = Number(booking.externalReportCount || 0);
        const extSoon = Number(booking.externalReportsExpiringSoonCount || 0) > 0;
        const extCrit = Number(booking.externalReportsCriticalCount || 0) > 0;
        const extButton = `<button type="button" class="case-icon-btn ext-attach-pill${extCount > 0 ? " has-files" : ""}${extCrit ? " has-critical" : extSoon ? " has-warning" : ""}" data-action="open-external-reports" title="${extCount > 0 ? `External Reports (${extCount})${extCrit ? " — Expiring within 2 days" : extSoon ? " — Expiring within 7 days" : ""} — Click to view or drop files on row` : "Click to attach External Reports or drag & drop PDF/JPG/PNG onto this row"}" aria-label="External reports (${extCount})"><i class="fa-solid fa-paperclip" style="pointer-events:none;"></i>${extCount > 0 ? `<span class="ext-pill-count" style="pointer-events:none;">${extCount}</span>` : ""}${extCrit || extSoon ? '<span class="ext-pill-dot" aria-hidden="true" style="pointer-events:none;"></span>' : ""}</button>`;

        return `
            <div class="case-action-group">
                ${primaryAction}
                ${secondaryAction}
                ${extButton}
                <button type="button" class="more-options case-icon-btn" title="More Actions" aria-label="More actions" aria-haspopup="true" aria-expanded="false">
                    <i class="fas fa-ellipsis-v"></i>
                </button>
            </div>
        `;
    }

    // Tests ordered in the booking + sample types (from the booking's tube rows)
    function buildTestsCell(testNames, tableData) {
        if (!testNames.length) return '<span class="cell-muted">—</span>';
        const sampleTypes = [...new Set(tableData
            .map((row) => String(row?.typeOfSample || "").trim())
            .filter(Boolean))];
        const shown = testNames.slice(0, 2).join(", ");
        const more = testNames.length - 2;
        return `
            <div class="tests-cell" title="${escapeHtml(testNames.join("\n"))}">
                <div class="tests-line">
                    <span class="tests-count" aria-label="${testNames.length} tests">${testNames.length}</span>
                    <span class="tests-names">${escapeHtml(shown)}</span>
                    ${more > 0 ? `<span class="tests-more">+${more}</span>` : ""}
                </div>
                ${sampleTypes.length ? `<div class="cell-sub"><i class="fa-solid fa-vial"></i> ${escapeHtml(sampleTypes.join(" · "))}</div>` : ""}
            </div>`;
    }

    // Status badge + turnaround: TAT once reported, otherwise how long the case has been open
    function buildStatusCell(booking, statusMeta) {
        const statusKey = normalizeBookingStatus(booking.status);
        const startedAt = toValidDate(booking.registeredOn) || toValidDate(booking.createdAt) || toValidDate(booking.date);
        const reportedAt = toValidDate(booking.reportedOn);
        let timing = "";
        if (reportedAt && (statusKey === "completed" || statusKey === "partially completed")) {
            const reportedLabel = formatShortDateTime(reportedAt);
            timing = startedAt && reportedAt >= startedAt
                ? `<div class="cell-sub" title="Reported on ${escapeHtml(reportedLabel)} — turnaround from registration"><i class="fa-solid fa-circle-check"></i> TAT ${formatDuration(reportedAt - startedAt)}</div>`
                : `<div class="cell-sub" title="Reported on ${escapeHtml(reportedLabel)}"><i class="fa-solid fa-circle-check"></i> ${escapeHtml(reportedLabel)}</div>`;
        } else if (startedAt && statusKey !== "completed") {
            timing = `<div class="cell-sub" title="Time since registration"><i class="fa-regular fa-hourglass-half"></i> Open ${formatDuration(Date.now() - startedAt)}</div>`;
        }
        const lisChip = booking.isLisPresent
            ? '<span class="lis-chip" title="Machine (LIS) results received for this booking">LIS</span>'
            : "";
        return `
            <div class="status-cell">
                <div class="status-line">
                    <span class="status-btn" style="background:${statusMeta.badge}14;color:${statusMeta.badge};box-shadow:inset 0 0 0 1px ${statusMeta.badge}38;" title="Report status: ${escapeHtml(statusMeta.label)}">${escapeHtml(statusMeta.label)}</span>
                    ${lisChip}
                </div>
                ${timing}
            </div>`;
    }

    /* ---- Radiology (X-Ray / USG): report status chip per booking ----
       Added after the rows render; a failed call leaves the table as it was. */
    let radiologyStatusSeq = 0;
    async function decorateRadiologyRows(bookings) {
        const ids = (Array.isArray(bookings) ? bookings : []).map((b) => b?.bookingId).filter(Boolean).slice(0, 200);
        if (!ids.length) return;
        const seq = ++radiologyStatusSeq;
        let data = {};
        try {
            const res = await fetch(`${BASE_URL}/api/v1/radiology/bookings/status`, {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ bookingIds: ids }),
            });
            if (!res.ok) return;
            data = (await res.json())?.data || {};
        } catch {
            return;
        }
        if (seq !== radiologyStatusSeq) return;
        const tbody = document.getElementById("tbody");
        if (!tbody) return;
        // Every asked row is now known: no studies = no radiology (downloads skip the extra call).
        ids.forEach((bookingId) => {
            const row = tbody.querySelector(`tr[data-booking-id="${CSS.escape(String(bookingId))}"]`);
            if (row) row.setAttribute("data-radiology-checked", "1");
        });
        Object.entries(data).forEach(([bookingId, summary]) => {
            const row = tbody.querySelector(`tr[data-booking-id="${CSS.escape(bookingId)}"]`);
            if (!row) return;
            row.setAttribute("data-radiology", JSON.stringify(summary.studies || []));
            if (summary.radiologyOnly) row.setAttribute("data-radiology-only", "1");
            const cell = row.querySelector(".tests-td");
            if (!cell || cell.querySelector(".lf-rad-chip")) return;
            const done = summary.signed === summary.total;
            const tone = done ? "is-done" : summary.draft ? "is-draft" : "is-pending";
            const text = done ? `${summary.total > 1 ? `${summary.total} ` : ""}signed` : summary.draft ? `${summary.signed}/${summary.total} signed · draft` : `${summary.signed}/${summary.total} to report`;
            const names = (summary.studies || []).map((s) => `${s.name}: ${s.status}`).join("\n");
            cell.insertAdjacentHTML("beforeend", `<button type="button" class="lf-rad-chip ${tone}" title="${escapeHtml(names)}" aria-label="Radiology report: ${escapeHtml(text)}"><i class="fa-solid fa-x-ray"></i> ${escapeHtml(text)}</button>`);
        });
    }

    function openRadiologyForRow(row) {
        let studies = [];
        try {
            studies = JSON.parse(row.getAttribute("data-radiology") || "[]");
        } catch {
            studies = [];
        }
        if (!studies.length) return false;
        const next = studies.find((s) => s.status !== "final" && s.status !== "amended") || studies[0];
        const bookingId = row.getAttribute("data-booking-id");
        const query = next.reportId ? { reportId: next.reportId } : { bookingId, testId: next.testId };
        if (typeof window.loadPage === "function") {
            window.loadPage("radiologyReport", null, null, null, null, { queryParams: query });
        } else {
            window.location.href = `${BASE_URL}/admin/admin.html?${new URLSearchParams({ page: "radiologyReport", ...query }).toString()}`;
        }
        return true;
    }

    function displayBookings(bookings) {
        const tableBody = document.getElementById("tbody");
        if (!tableBody) return;

        tableBody.innerHTML = "";

        if (!Array.isArray(bookings) || bookings.length === 0) {
            setTableState("No bookings found for selected filters.");
            updateCasesSelectionState();
            return;
        }

        let renderedRows = 0;

        bookings.forEach((booking) => {
            const bookingStatusKey = normalizeBookingStatus(booking?.status);
            if (!booking || bookingStatusKey === "cancelled" || bookingStatusKey === "on hold") {
                return;
            }

            const row = document.createElement("tr");
            const eligible = isDownloadEligible(booking.status);
            const patientNameStr = String(booking.patientName || "").trim();

            const tableData = Array.isArray(booking.tableData) ? booking.tableData : [];
            const testNamesArray = [...new Set(
                tableData.flatMap((obj) => String(obj.testName || "")
                    .split(",")
                    .map((name) => name.trim())
                    .filter(Boolean))
            )];
            const uniqueTestNames = testNamesArray.join(", ");

            row.setAttribute("data-test-names", uniqueTestNames);
            row.setAttribute("age", booking.year || "");
            row.setAttribute("gender", booking.gender || "");
            row.setAttribute("data-booking-id", booking.bookingId || "");
            row.setAttribute("data-patient-phone", booking.patientPhone || "");
            row.setAttribute("data-lab-name", booking.labName || "");
            row.setAttribute("data-updated-at", booking.updatedAt || "");
            row.setAttribute("data-created-by", booking.createdBy || "");
            row.setAttribute("data-status", String(booking.status || "").toLowerCase());
            row.setAttribute("data-patient-name", patientNameStr);
            row.setAttribute("data-booking", JSON.stringify(booking));

            const statusMeta = getBookingStatusMeta(booking.status);
            // Calm white rows; status shows as a slim left accent + badge (no full-row tint).
            row.style.setProperty("--row-accent", statusMeta.badge);

            const bookingDateTime = formatBookingDateTime(
                booking.createdAt || booking.date,
                booking.createdAt ? "" : booking.time
            );

            // Sample barcodes sit under the booking number (they belong to it) — saves a whole column.
            const barcodeBlock = islayerone
                ? ""
                : `<div class="booking-barcodes">${buildBarcodeHtml(booking)}</div>`;
            const bookedAt = toValidDate(booking.createdAt || booking.date);
            const bookingWhen = bookedAt && bookedAt.getFullYear() === new Date().getFullYear() && (booking.createdAt || /T\d{2}:\d{2}/.test(String(booking.date || "")))
                ? formatShortDateTime(bookedAt)
                : bookingDateTime;
            const doctorLabel = String(booking.doctorName || booking.savedDoctor || "").trim();
            const franchiseeLabel = islayerone ? "" : String(booking.createdbyuser || "").trim();
            const patientMeta = [booking.year, booking.gender].filter(Boolean).join(" · ");
            const referralBits = [
                franchiseeLabel ? `<span title="Franchisee"><i class="fa-solid fa-store"></i> ${escapeHtml(franchiseeLabel)}</span>` : "",
                doctorLabel && !/^self$/i.test(doctorLabel) ? `<span title="Referring doctor"><i class="fa-solid fa-user-doctor"></i> ${escapeHtml(doctorLabel)}</span>` : "",
            ].filter(Boolean).join("");
            const clinicalNote = String(booking.clinicalHistory || "").trim();

            row.innerHTML = `
                <td style="text-align: center;">
                    <input type="checkbox" class="case-checkbox" data-booking-id="${escapeHtml(booking.bookingId || '')}" aria-label="Select booking ${escapeHtml(booking.bookingId || '')}" ${eligible ? '' : 'disabled'} title="${eligible ? 'Select booking' : 'Report not ready for download (Only Completed and Partially Completed)'}">
                </td>
                <td class="actions">${buildActionCell(booking)}</td>
                <td class="reg-no">
                    <span class="booking-id-badge${eligible ? '' : ' is-not-ready'}" role="button" tabindex="${eligible ? '0' : '-1'}"
                          title="${eligible ? 'Click to Download Report' : 'Report not ready for download (Only Completed and Partially Completed)'}"
                          aria-label="${eligible ? 'Download report for booking ' + escapeHtml(booking.bookingId || '') : 'Report not ready for booking ' + escapeHtml(booking.bookingId || '')}"
                          data-booking-id="${escapeHtml(booking.bookingId || '')}"
                          data-patient-name="${escapeHtml(patientNameStr)}"
                          data-status="${escapeHtml(booking.status || '')}">
                        <i class="fas ${eligible ? 'fa-download' : 'fa-lock'} booking-id-icon" aria-hidden="true"></i>
                        ${escapeHtml(booking.bookingId || '--')}
                        ${eligible ? '' : '<span class="not-ready-tooltip" title="Only Completed and Partially Completed reports can be downloaded"><i class="fas fa-circle-info"></i></span>'}
                    </span>
                    <div class="cell-sub" title="Booked on ${escapeHtml(bookingDateTime)}"><i class="fa-regular fa-clock"></i> ${escapeHtml(bookingWhen)}</div>
                    ${barcodeBlock}
                </td>
                <td class="patient-cell">
                    <div class="patient-cell-name">${escapeHtml(booking.patientName || '--')}${clinicalNote ? `<i class="fa-solid fa-notes-medical clinical-flag" title="Clinical history: ${escapeHtml(clinicalNote)}" aria-label="Has clinical history"></i>` : ''}</div>
                    ${patientMeta || booking.patientPhone ? `<div class="cell-sub">${escapeHtml(patientMeta)}${patientMeta && booking.patientPhone ? '<span class="cell-dot">·</span>' : ''}${booking.patientPhone ? `<i class="fa-solid fa-phone"></i> ${escapeHtml(booking.patientPhone)}` : ''}</div>` : ''}
                    ${referralBits ? `<div class="cell-sub cell-ref">${referralBits}</div>` : ''}
                </td>
                <td class="tests-td">${buildTestsCell(testNamesArray, tableData)}</td>
                <td class="status-td">${buildStatusCell(booking, statusMeta)}</td>
                <td class="payment-cell">${buildPaymentCell(booking)}</td>`;

            tableBody.appendChild(row);
            renderedRows += 1;
        });

        if (renderedRows === 0) {
            setTableState("No bookings found for selected filters.");
        }
        updateCasesSelectionState();
        refreshCasesHorizontalScroll();
    }

    // Event delegation for table actions
    const tableBody = document.getElementById("tbody");
    if (tableBody && !tableBody.dataset.actionsBound) {
        tableBody.dataset.actionsBound = "true";
        tableBody.addEventListener("click", async function (e) {
            // Direct paperclip pill click: open External Reports modal (preview + upload + delete)
            const extPill = e.target.closest(".ext-attach-pill");
            if (extPill) {
                e.preventDefault();
                e.stopImmediatePropagation();
                const extRow = extPill.closest("tr");
                if (!extRow) return;
                let bObj = {};
                try { bObj = JSON.parse(extRow.getAttribute("data-booking") || "{}"); } catch (_) {}
                try {
                    const extCtrl = await ensureExternalReportsController();
                    extCtrl.open({
                        bookingId: extRow.getAttribute("data-booking-id") || bObj.bookingId || "",
                        patientName: bObj.patientName || extRow.getAttribute("data-patient-name") || "",
                        status: bObj.status || extRow.getAttribute("data-status") || "",
                    });
                } catch (err) {
                    showAppToast(err?.message || "Could not open External Reports.", "error");
                }
                return;
            }

            // Radiology chip: open the X-Ray / USG report editor
            const radChip = e.target.closest(".lf-rad-chip");
            if (radChip) {
                e.preventDefault();
                e.stopPropagation();
                const radRow = radChip.closest("tr");
                if (radRow) openRadiologyForRow(radRow);
                return;
            }

            // Handle clicking on Booking ID badge for report download
            const badge = e.target.closest(".booking-id-badge");
            if (badge) {
                e.preventDefault();
                e.stopPropagation();
                // radiology-only bookings download their signed X-Ray / USG report here too
                await downloadSingleReport(badge);
                return;
            }

            // Handle checkbox click
            if (e.target.classList.contains("case-checkbox")) {
                updateCasesSelectionState();
                return;
            }

            // Payment pill -> collect payment / history
            const payPill = e.target.closest(".pay-cell, .pay-pill");
            if (payPill) {
                e.preventDefault();
                e.stopPropagation();
                const payRow = payPill.closest("tr");
                const payBookingId = payRow ? payRow.getAttribute("data-booking-id") : "";
                if (payBookingId) openPaymentModal(payBookingId);
                return;
            }

            // Handle clicking on Barcode pill to print sample tube stickers
            const barcodePill = e.target.closest(".barcode-pill-printable");
            if (barcodePill) {
                e.preventDefault();
                e.stopPropagation();
                const rowForBarcode = barcodePill.closest("tr");
                const bId = rowForBarcode ? rowForBarcode.getAttribute("data-booking-id") : "";
                if (bId) {
                    await openBarcodeModalForBookings([bId], `Print Sample Tube Labels — #${bId}`);
                }
                return;
            }

            const target = e.target.closest("a, button, .more-options");
            if (!target) return;
            e.stopImmediatePropagation();
            e.preventDefault();

            const row = target.closest("tr");
            if (!row) return;

            // Handle three dots dropdown toggle
            if (target.closest(".more-options")) {
                const triggerBtn = target.closest(".more-options");
                const bookingData = row.getAttribute("data-booking");
                const bookingObj = bookingData ? JSON.parse(bookingData) : null;
                openDropdownMenu(triggerBtn, row, bookingObj);
                return;
            }
            if (!row) return;

            const bookingData = row.getAttribute("data-booking");
            if (!bookingData) return;

            const booking = JSON.parse(bookingData);
            const bookingId = row.getAttribute("data-booking-id");
            const createdBy = row.getAttribute("data-created-by");

            // radiology-only booking: results and report live in the radiology editor
            if ((target.classList.contains("view-bill") || target.classList.contains("edit-report"))
                && row.getAttribute("data-radiology-only") === "1"
                && openRadiologyForRow(row)) {
                return;
            }

            if (target.classList.contains("view-bill")) {
                saveBookingToLocalStorage(booking, row);
                if (typeof window.loadPage === "function") {
                    window.loadPage("labreport");
                } else {
                    window.location.href = `${BASE_URL}/admin/admin.html?page=labreport`;
                }
            }
            else if (target.classList.contains("edit-report")) {
                saveBookingToLocalStorage(booking, row);
                const formatPage = user.role === "staff" ? user.tenantId.adminDetails.userId.pdfFormat : user.pdfFormat;
                if (typeof window.loadPage === "function") {
                    window.loadPage(formatPage, null, null, null, null, { queryParams: { value1: booking.bookingId } });
                } else {
                    const url = `${BASE_URL}/admin/admin.html?page=${formatPage}&value1=${booking.bookingId}`;
                    window.location.href = url;
                }
            }
            else if (target.classList.contains("download-report")) {
                const badge = row.querySelector(".booking-id-badge");
                if (badge && !badge.classList.contains("is-not-ready")) {
                    await downloadSingleReport(badge);
                } else {
                    saveBookingToLocalStorage(booking, row);
                    if (typeof window.loadPage === "function") {
                        window.loadPage("labreport");
                    } else {
                        window.location.href = `${BASE_URL}/admin/admin.html?page=labreport`;
                    }
                }
            }
            else if (target.classList.contains("edit-booking")) {
                openEditBookingPage(booking, row);
            }
            else if (target.classList.contains("hold-btn")) {
                await handleHoldBooking(bookingId, createdBy);
            }
            else if (target.classList.contains("clinical-btn")) {
                await handleClinicalBooking(bookingId, createdBy);
            }
            else if (target.classList.contains("delete-booking-btn")) {
                await handleCancelBooking(bookingId, createdBy, "delete");
            }
            else if (target.classList.contains("cancel-btn")) {
                await handleCancelBooking(bookingId, createdBy, "cancel");
            }
            else if (target.classList.contains("generate-bill-btn")) {
                const bookingToBill = booking || (row.getAttribute("data-booking") ? JSON.parse(row.getAttribute("data-booking")) : null);
                openInvoiceCustomizerModal(bookingToBill);
            }
            else if (target.classList.contains("generate-trf-btn")) {
                handleGenerateTRF(bookingId);
            }
        });

        tableBody.addEventListener("keydown", async function (e) {
            if (e.key === "Enter" || e.key === " ") {
                const badge = e.target.closest(".booking-id-badge");
                if (badge) {
                    e.preventDefault();
                    await downloadSingleReport(badge);
                    return;
                }
                // Icon actions are anchors without href — make them keyboard-operable
                const iconAction = e.target.closest("a.case-icon-btn");
                if (iconAction) {
                    e.preventDefault();
                    iconAction.click();
                }
            }
        });

        // Global dropdown click outside and scroll management
        if (window._labflowCleanupDropdown) {
            window._labflowCleanupDropdown();
        }

        const handleDocClick = (event) => {
            const popover = document.getElementById("allcases-dropdown-popover");
            if (!popover) return;
            if (popover.contains(event.target) || (popover._trigger && popover._trigger.contains(event.target))) {
                return;
            }
            closeDropdown();
        };

        const handleKeyDown = (event) => {
            if (event.key === "Escape") {
                closeDropdown();
            }
        };

        let scrollRafId = null;
        const handleScrollOrResize = (event) => {
            const popover = document.getElementById("allcases-dropdown-popover");
            if (!popover) return;

            if (event && event.target && (event.target === popover || popover.contains(event.target))) {
                return;
            }

            if (scrollRafId) cancelAnimationFrame(scrollRafId);
            scrollRafId = requestAnimationFrame(() => {
                const current = document.getElementById("allcases-dropdown-popover");
                if (!current || !current._trigger) return;

                const triggerRect = current._trigger.getBoundingClientRect();
                if (
                    triggerRect.bottom < 0 ||
                    triggerRect.top > window.innerHeight ||
                    triggerRect.right < 0 ||
                    triggerRect.left > window.innerWidth
                ) {
                    closeDropdown();
                    return;
                }

                positionPopover(current, current._trigger, current._row);
            });
        };

        document.addEventListener("click", handleDocClick, true);
        document.addEventListener("pointerdown", handleDocClick, true);
        document.addEventListener("keydown", handleKeyDown);
        window.addEventListener("scroll", handleScrollOrResize, { capture: true, passive: true });
        window.addEventListener("resize", handleScrollOrResize, { passive: true });

        window._labflowCleanupDropdown = () => {
            document.removeEventListener("click", handleDocClick, true);
            document.removeEventListener("pointerdown", handleDocClick, true);
            document.removeEventListener("keydown", handleKeyDown);
            window.removeEventListener("scroll", handleScrollOrResize, { capture: true });
            window.removeEventListener("resize", handleScrollOrResize);
            if (scrollRafId) cancelAnimationFrame(scrollRafId);
            closeDropdown();
            const modalOnBody = document.querySelector("body > #invoiceCustomizerModal");
            if (modalOnBody) modalOnBody.remove();
            extReportsCtrlInstance?.destroy();
        };
    }

    // Direct drag-and-drop file attachment onto any booking row in All Cases
    if (tableBody && !tableBody.dataset.extDropBound) {
        tableBody.dataset.extDropBound = "true";
        let activeDropRow = null;
        let dropHintEl = null;

        const isFileDrag = (ev) => {
            const types = ev?.dataTransfer?.types;
            if (!types) return false;
            return Array.from(types).includes("Files");
        };

        const ensureDropHint = () => {
            if (dropHintEl && dropHintEl.isConnected) return dropHintEl;
            dropHintEl = document.createElement("div");
            dropHintEl.id = "extRowDropHint";
            dropHintEl.className = "ext-row-drop-hint";
            dropHintEl.hidden = true;
            document.body.appendChild(dropHintEl);
            return dropHintEl;
        };

        const clearRowDropHighlight = () => {
            if (activeDropRow) {
                activeDropRow.classList.remove("ext-row-drop-active");
                activeDropRow = null;
            }
            if (dropHintEl) {
                dropHintEl.hidden = true;
            }
        };

        tableBody.addEventListener("dragover", (e) => {
            if (!isFileDrag(e)) return;
            ensureExternalReportsController().catch(() => {});
            const row = e.target.closest("tr[data-booking-id]");
            if (!row) {
                clearRowDropHighlight();
                return;
            }
            e.preventDefault();
            e.stopPropagation();
            if (e.dataTransfer) {
                e.dataTransfer.dropEffect = canModifyExternalReports ? "copy" : "none";
            }
            if (activeDropRow !== row) {
                if (activeDropRow) activeDropRow.classList.remove("ext-row-drop-active");
                activeDropRow = row;
                activeDropRow.classList.add("ext-row-drop-active");
            }
            const hint = ensureDropHint();
            const bId = row.getAttribute("data-booking-id") || "";
            const pName = row.getAttribute("data-patient-name") || "";
            hint.innerHTML = canModifyExternalReports
                ? `<i class="fa-solid fa-cloud-arrow-up"></i><span>Drop file(s) to attach to #${escapeHtml(bId)}${pName ? ` — ${escapeHtml(pName)}` : ""}</span>`
                : `<i class="fa-solid fa-lock"></i><span>View-only permission: cannot attach files</span>`;
            hint.hidden = false;
            hint.style.left = `${Math.min(window.innerWidth - 320, Math.max(12, e.clientX + 14))}px`;
            hint.style.top = `${Math.min(window.innerHeight - 48, Math.max(12, e.clientY + 14))}px`;
        });

        tableBody.addEventListener("dragleave", (e) => {
            if (!activeDropRow) return;
            const related = e.relatedTarget;
            if (!related || !tableBody.contains(related)) {
                clearRowDropHighlight();
            }
        });

        tableBody.addEventListener("drop", async (e) => {
            if (!isFileDrag(e)) return;
            const row = e.target.closest("tr[data-booking-id]") || activeDropRow;
            e.preventDefault();
            e.stopPropagation();
            clearRowDropHighlight();
            if (!row) return;

            const files = Array.from(e.dataTransfer?.files || []);
            if (files.length === 0) return;

            if (!canModifyExternalReports) {
                showAppToast("Permission denied: booking or test permission required to upload files.", "error");
                return;
            }

            let bObj = {};
            try { bObj = JSON.parse(row.getAttribute("data-booking") || "{}"); } catch (_) {}
            const bookingId = row.getAttribute("data-booking-id") || bObj.bookingId || "";
            const patientName = bObj.patientName || row.getAttribute("data-patient-name") || "";
            const status = bObj.status || row.getAttribute("data-status") || "";

            try {
                const extCtrl = await ensureExternalReportsController();
                extCtrl.uploadFilesDirectly({ bookingId, patientName, status, files });
            } catch (err) {
                showAppToast(err?.message || "Failed to upload dropped file(s).", "error");
            }
        });

        document.addEventListener("dragend", clearRowDropHighlight);
        const origCleanup = window._labflowCleanupDropdown;
        window._labflowCleanupDropdown = () => {
            if (typeof origCleanup === "function") origCleanup();
            document.removeEventListener("dragend", clearRowDropHighlight);
            clearRowDropHighlight();
            document.querySelector("body > #extRowDropHint")?.remove();
            if (extReportsCtrlInstance && typeof extReportsCtrlInstance.destroy === "function") {
                try { extReportsCtrlInstance.destroy(); } catch (_) {}
            }
            extReportsCtrlInstance = null;
        };
        window.cleanupCurrentPage = () => {
            if (typeof window._labflowCleanupDropdown === "function") {
                window._labflowCleanupDropdown();
            }
        };
    }

    function handleGenerateTRF(bookingId) {
        if (!bookingId) {
            alert("Booking ID not found for this case.");
            return;
        }
        const trfUrl = `${BASE_URL}/api/v1/user/bookings/${encodeURIComponent(bookingId)}/trf-slip`;
        window.open(trfUrl, "_blank", "noopener,noreferrer");
    }

    async function handleHoldBooking(bookingId, createdBy) {
        const confirmation = window.confirm("Are you want to update the status as 'Hold'");
        if (!confirmation) return;

        const holdUpdated = await updatebookingStatus(bookingId, "Hold");
        if (!holdUpdated) return;

        if (user && user.tenantId && user.tenantId.modelType !== "1layer") {
            showPopup(bookingId, createdBy);
            await fetchMessages(bookingId);
        }

        await fetchBookings(currentPage);
    }

    async function handleClinicalBooking(bookingId, createdBy) {
        const confirmation = window.confirm("Are you want to update the status as 'clinical'");
        if (!confirmation) return;

        const clinicalUpdated = await updatebookingStatus(bookingId, "clinical");
        if (!clinicalUpdated) return;

        if (user && user.tenantId && user.tenantId.modelType !== "1layer") {
            showPopup(bookingId, createdBy);
            await fetchMessages(bookingId);
        }

        await fetchBookings(currentPage);
    }

    // Shared cancel / delete / restore dialogs (also used by Cancelled Bookings).
    const BOOKING_CANCEL_MODULE_URL = "/js/bookingCancellation.js?v=20261205";
    function loadBookingCancelModule() {
        if (window.LabflowBookingCancel) return Promise.resolve(window.LabflowBookingCancel);
        if (!window.__lbcModulePromise) {
            window.__lbcModulePromise = new Promise((resolve, reject) => {
                const script = document.createElement("script");
                script.src = BOOKING_CANCEL_MODULE_URL;
                script.async = true;
                script.onload = () => (window.LabflowBookingCancel ? resolve(window.LabflowBookingCancel) : reject(new Error("Cancel dialog failed to start.")));
                script.onerror = () => {
                    window.__lbcModulePromise = null;
                    reject(new Error("Could not load the cancel dialog. Check your connection and try again."));
                };
                document.head.appendChild(script);
            });
        }
        return window.__lbcModulePromise;
    }

    // mode: "cancel" (restorable, auto-delete timer) | "delete" (permanent, right now)
    async function handleCancelBooking(bookingId, createdBy, mode = "cancel") {
        try {
            const dialogs = await loadBookingCancelModule();
            dialogs.open({
                bookingId,
                mode,
                onDone: async ({ action }) => {
                    await fetchBookings(currentPage);
                    // multi-layer labs: let the lab tell the franchisee why it was cancelled
                    if (action === "cancelled" && user && user.tenantId && user.tenantId.modelType !== "1layer" && createdBy) {
                        showPopup(bookingId, createdBy);
                        await fetchMessages(bookingId);
                    }
                },
            });
        } catch (error) {
            showAppToast(error.message || "Could not open the cancel dialog.", "error");
        }
    }

    function showPopup(bookingId, createdBy) {
        if (messagesDiv) messagesDiv.innerHTML = '';

        const messageInput = document.getElementById("messageInput");
        if (messageInput) {
            messageInput.setAttribute("data-created-by", createdBy);
            messageInput.setAttribute("data-booking-id", bookingId);
        }

        if (popup) popup.style.display = "block";
        if (overlay) overlay.style.display = "block";
    }

    async function updatebookingStatus(bookingid, status) {
        try {
            const response = await fetch(`${BASE_URL}/api/v1/user/statusBookingcontroller`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ bookingid, status }),
            });
            if (!response.ok) {
                const errorData = await response.json().catch(() => ({}));
                showAppToast(errorData.message || "Status update nahi ho paaya. Please try again.", "error");
                return false;
            }
            return true;
        } catch (error) {
            console.log(error);
            showAppToast("Status update nahi ho paaya. Please check your connection.", "error");
            return false;
        }
    }

    async function rejectBooking(bookingId) {
        try {
            const response = await fetch(`${BASE_URL}/api/v1/user/reject-booking`, {
                method: "PUT",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({ bookingId })
            });

            const data = await response.json();
            if (response.ok) {
                alert(data.message);
                closePopup();
            } else {
                alert(data.message);
            }
        } catch (error) {
            console.error("Error updating booking status:", error);
            alert("An error occurred. Please try again.");
        }
    }

    async function fetchMessages(bookingId) {
        if (messagesDiv) messagesDiv.innerHTML = '';
        let lastMessageId = null;
        let isFetching = false;

        if (intervalId) {
            clearInterval(intervalId);
        }

        try {
            const response = await fetch(`${BASE_URL}/api/v1/user/getConversationByBookingId`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                },
                body: JSON.stringify({ bookingId }),
            });

            if (response.ok) {
                const responseData = await response.json();
                console.log("response data:", responseData);
                displayMessages(responseData.conversation.messages);
                if (responseData.conversation.messages.length > 0) {
                    lastMessageId = responseData.conversation.messages[responseData.conversation.messages.length - 1]._id;
                }
            } else {
                console.log("Failed to fetch conversation");
                return;
            }

            intervalId = setInterval(async function () {
                if (isFetching) return;

                isFetching = true;
                try {
                    const response = await fetch(`${BASE_URL}/api/v1/user/getConversationByBookingId`, {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                        },
                        body: JSON.stringify({ bookingId }),
                    });

                    if (!response.ok) {
                        console.log("Failed to fetch conversation");
                        return;
                    }

                    const responseData = await response.json();
                    const newMessages = responseData.conversation.messages.filter(message =>
                        !lastMessageId || message._id > lastMessageId
                    );

                    if (newMessages.length > 0) {
                        displayMessages(newMessages);
                        lastMessageId = newMessages[newMessages.length - 1]._id;
                    }
                } catch (error) {
                    console.error("Error fetching conversation:", error);
                } finally {
                    isFetching = false;
                }
            }, 2000);

        } catch (error) {
            console.error("Error sending message:", error);
        }
    }

    function displayMessages(messages) {
        if (!messagesDiv || !Array.isArray(messages)) return;

        messages.forEach(message => {
            const div = document.createElement('div');
            const textTag = document.createElement('p');

            if (message.senderId === userId) {
                div.className = 'receiverdivs';
                textTag.className = 'receivertext';
            } else {
                div.className = 'senderdivs';
                textTag.className = 'sendertext';
            }

            textTag.textContent = message.message;
            div.appendChild(textTag);
            messagesDiv.appendChild(div);
        });

        messagesDiv.scrollTop = messagesDiv.scrollHeight;
    }

    function closePopup() {
        if (intervalId) {
            clearInterval(intervalId);
        }
        if (popup) popup.style.display = "none";
        if (overlay) overlay.style.display = "none";
    }

    function saveBookingToLocalStorage(booking, row) {
        const regId = (booking && booking.bookingId) || (row ? row.getAttribute("data-booking-id") : "") || "";
        localStorage.setItem("booking", JSON.stringify(booking));
        localStorage.setItem("regId", JSON.stringify(regId));
        sessionStorage.setItem("booking", JSON.stringify(booking));
        sessionStorage.setItem("regId", JSON.stringify(regId));
    }

    function escapeHtml(str) {
        if (str == null) return "";
        return String(str)
            .replace(/&/g, "&amp;")
            .replace(/</g, "&lt;")
            .replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;")
            .replace(/'/g, "&#039;");
    }

    function getInvoiceCSS() {
        return `
        * {
            font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
            box-sizing: border-box;
        }
        .container-pdf {
            max-width: 800px;
            margin: 0 auto;
            border: 1px solid #ccc;
            padding: 20px;
            background: #ffffff;
        }
        .header {
            position: relative;
            display: flex;
            justify-content: space-between;
            align-items: center;
            border: 1px solid #e5e7eb;
            padding: 16px;
            margin-bottom: 16px;
            border-radius: 8px;
        }
        .header h1 {
            font-size: 1.25rem;
            font-weight: bold;
            margin: 0;
        }
        .header span {
            font-size: 1.25rem;
            font-weight: bold;
        }
        .upper-header {
            background-color: #3f4d67;
            color: whitesmoke;
        }
        .upper-header h1,
        .upper-header p {
            color: whitesmoke;
            margin: 5px 0;
        }
        .upper-header img {
            width: 250px;
            height: 125px;
            object-fit: contain;
        }
        .patient-details {
            border-top: 1px solid #ccc;
            padding-top: 20px;
            margin-bottom: 20px;
        }
        .patient-details p {
            margin: 5px 0;
        }
        .patient-details .blue {
            color: #1a73e8;
        }
        .table-container {
            width: 100%;
            margin-bottom: 20px;
            overflow: auto;
        }
        .table-container table {
            width: 100%;
            border-collapse: collapse;
        }
        .table-container th,
        .table-container td {
            border: 1px solid #ccc;
            padding: 10px;
            text-align: center;
        }
        .table-container th {
            background-color: #f9f9f9;
        }
        .note {
            width: 100%;
            text-align: center;
            font-size: 0.875rem;
            margin-bottom: 16px;
        }
        .stamp {
            display: flex;
            justify-content: flex-start;
        }
        .stamp span {
            color: black;
            opacity: 0.7;
            font-size: 0.75rem;
        }
        `;
    }

    function generateInvoiceHTML(data) {
        const showAmounts = Boolean(data.showAmountCol);
        const hasQty = (data.items || []).some(item => Number(item.qty || 1) > 1);

        // Create test/item table rows
        let testTableRows = '';
        (data.items || []).forEach((item, index) => {
            const itemNum = index + 1;
            const itemName = escapeHtml(item.name || `Item ${itemNum}`);
            const itemQty = item.qty || 1;
            const itemAmount = Number(item.amount || item.rate || 0).toFixed(2);

            if (showAmounts) {
                testTableRows += `
                    <tr>
                        <td style="width: 45px; text-align: center;">${itemNum}</td>
                        <td style="text-align: left; padding-left: 14px;">${itemName}</td>
                        ${hasQty ? `<td style="width: 60px; text-align: center;">${itemQty}</td>` : ''}
                        <td style="width: 130px; text-align: right; padding-right: 14px; font-weight: 600;">₹ ${itemAmount}</td>
                    </tr>
                `;
            } else {
                testTableRows += `
                    <tr>
                        <td style="width: 50px; text-align: center;">${itemNum}</td>
                        <td style="text-align: left; padding-left: 14px;">${itemName}</td>
                    </tr>
                `;
            }
        });

        // Table headers matching the chosen format
        const tableHeaderHtml = showAmounts
            ? `<tr>
                <th style="width: 45px; text-align: center;">#</th>
                <th style="text-align: left; padding-left: 14px;">Item / Test Description</th>
                ${hasQty ? `<th style="width: 60px; text-align: center;">Qty</th>` : ''}
                <th style="width: 130px; text-align: right; padding-right: 14px;">Amount</th>
              </tr>`
            : `<tr>
                <th style="width: 50px; text-align: center;">#</th>
                <th style="text-align: left; padding-left: 14px;">Test Name</th>
              </tr>`;

        // Logo / Brand Header
        const branding = data.branding || {};
        const brandType = data.brandType || branding.brandType || (data.logoUrl ? "image" : (branding.labHeading ? "text" : "none"));
        let logoHtml = '';

        if (brandType === "image" && data.logoUrl) {
            logoHtml = `<img id="bill-logo" src="${data.logoUrl}" style="max-width: 250px; max-height: 120px; object-fit: contain; display: block;">`;
        } else if (brandType === "text" || (branding.labHeading && brandType !== "none")) {
            const bg = branding.bgColor || "#ffffff";
            const textColor = branding.textColor || "#0f172a";
            const sloganColor = branding.sloganColor || "#64748b";
            const fontSize = branding.fontSize || 20;
            const sloganSize = branding.sloganSize || 12;
            const heading = branding.labHeading || data.labName || "LabFlow";
            const slogan = branding.labSlogan || "";
            const borderWidth = branding.borderWidth !== undefined ? branding.borderWidth : 1;
            const borderColor = branding.borderColor || "#e2e8f0";

            logoHtml = `
            <div id="bill-brand-box" style="
                width: 250px;
                min-height: 90px;
                padding: 10px 14px;
                box-sizing: border-box;
                background-color: ${bg};
                border: ${borderWidth > 0 ? `${borderWidth}px solid ${borderColor}` : 'none'};
                border-radius: 8px;
                display: flex;
                flex-direction: column;
                justify-content: center;
                align-items: center;
                text-align: center;
                font-family: Arial, sans-serif;
                word-break: break-word;
                line-height: 1.25;
            ">
                <div style="font-size: ${fontSize}px; font-weight: 800; color: ${textColor}; letter-spacing: -0.3px;">
                    ${escapeHtml(heading)}
                </div>
                ${slogan ? `
                <div style="font-size: ${sloganSize}px; font-weight: 500; color: ${sloganColor}; margin-top: 4px;">
                    ${escapeHtml(slogan)}
                </div>` : ''}
            </div>`;
        } else if (data.logoUrl && brandType !== "none") {
            logoHtml = `<img id="bill-logo" src="${data.logoUrl}" style="max-width: 250px; max-height: 120px; object-fit: contain; display: block;">`;
        } else if (data.labName && brandType !== "none") {
            logoHtml = `<div style="font-size: 20px; font-weight: 800; color: whitesmoke;">${escapeHtml(data.labName)}</div>`;
        }

        // Doctor / Phone rows
        const doctorHtml = data.doctorName ? `<p style="color: #64748b; font-size: 0.875rem; margin: 4px 0 0;">Ref By: ${escapeHtml(data.doctorName)}</p>` : '';
        const phoneHtml = data.patientPhone ? `<p style="color: #64748b; font-size: 0.875rem; margin: 4px 0 0;">Contact: ${escapeHtml(data.patientPhone)}</p>` : '';

        // Optional breakdown row if discount or tax was entered
        const subtotal = Number(data.subtotal || data.grandTotal || 0);
        const discount = Number(data.discount || 0);
        const tax = Number(data.tax || 0);
        const grandTotal = Number(data.grandTotal || 0);

        let breakdownHtml = '';
        if (discount > 0 || tax > 0) {
            breakdownHtml = `
                <div style="display: flex; justify-content: flex-end; padding: 12px 16px; font-size: 0.9rem; color: #475467; border: 1px solid #e5e7eb; border-bottom: none; border-radius: 8px 8px 0 0; background: #fafafa;">
                    <div style="min-width: 220px; display: flex; flex-direction: column; gap: 6px;">
                        <div style="display: flex; justify-content: space-between;"><span>Subtotal:</span><span style="font-weight: 600;">₹ ${subtotal.toFixed(2)}</span></div>
                        ${discount > 0 ? `<div style="display: flex; justify-content: space-between; color: #16a34a;"><span>Discount:</span><span>- ₹ ${discount.toFixed(2)}</span></div>` : ''}
                        ${tax > 0 ? `<div style="display: flex; justify-content: space-between; color: #2563eb;"><span>Tax / GST:</span><span>+ ₹ ${tax.toFixed(2)}</span></div>` : ''}
                    </div>
                </div>
            `;
        }

        const html = `
        <div class="container-pdf">
            <div class="header upper-header">
                <div>
                    <h1>INVOICE</h1>
                    <p>${escapeHtml(data.billNumber || '')}</p>
                    <p>Invoice Date: ${escapeHtml(data.invoiceDate || '')}</p>
                </div>
                <div class="image-div">
                    ${logoHtml}
                </div>
            </div>
            <div class="patient-details">
                <div style="display: flex; justify-content: space-between;">
                    <div>
                        <p><strong>Patient Details :</strong></p>
                        <p class="blue">${escapeHtml(data.patientName || '')}</p>
                        <p>${escapeHtml(data.year || '')} | ${escapeHtml(data.gender || '')}</p>
                        ${doctorHtml}
                    </div>
                    <div style="text-align: right;">
                        <p><strong>Booking Id : ${escapeHtml(data.bookingId || '')}</strong></p>
                        <p>Booking Time : ${escapeHtml(data.bookingDateTime || '')}</p>
                        ${phoneHtml}
                    </div>
                </div>
            </div>
            <div class="table-container">
                <table>
                    <thead>
                        ${tableHeaderHtml}
                    </thead>
                    <tbody>
                        ${testTableRows}
                    </tbody>
                </table>
            </div>
            <div style="background-color: white; border-radius: 8px;">
                ${breakdownHtml}
                <div class="header" style="${breakdownHtml ? 'border-top-left-radius: 0; border-top-right-radius: 0; margin-top: 0;' : ''}">
                    <h1>Grand Total</h1>
                    <span>₹ ${grandTotal.toFixed(2)}</span>
                </div>
                <p class="note">${escapeHtml(data.note || '** No refund is available after booking.')}</p>
                <div class="stamp">
                    <span>${escapeHtml(data.stamp || 'This Bill is Generated by www.LabFlow')}</span>
                </div>
            </div>
        </div>
        `;

        return html;
    }

    // ================= INVOICE CUSTOMIZER MODAL CONTROLLER =================
    let currentCustomizerBooking = null;
    let initialCustomizerState = null;
    let customizerListenersBound = false;

    function openInvoiceCustomizerModal(booking) {
        if (!booking) {
            alert("No booking details found to customize invoice.");
            return;
        }

        currentCustomizerBooking = booking;

        // Format dates and times
        const bookingDate = new Date(booking.date);
        const formattedBookingDate = !Number.isNaN(bookingDate.getTime())
            ? bookingDate.toLocaleDateString("en-GB")
            : (booking.date ? String(booking.date).split("T")[0] : "");

        const formattedBookingTime = booking.time
            ? new Date("1970-01-01T" + booking.time).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: true })
            : "";

        const bookingDateTimeStr = `${formattedBookingDate} ${formattedBookingTime}`.trim() || "--";

        const todayFormatted = new Date().toLocaleDateString("en-GB");

        // Parse items from selectedItems or tableData
        let items = [];
        if (Array.isArray(booking.selectedItems) && booking.selectedItems.length > 0) {
            items = booking.selectedItems.map((si) => ({
                name: si.itemName || "",
                rate: Number(si.price || 0),
                qty: 1
            }));
        } else if (Array.isArray(booking.tableData) && booking.tableData.length > 0) {
            const rawNames = [...new Set(
                booking.tableData.flatMap((obj) => String(obj.testName || "").split(",").map((n) => n.trim())).filter(Boolean)
            )];

            const totalAmount = Number(booking.total || 0);

            if (rawNames.length === 1) {
                items = [{ name: rawNames[0], rate: totalAmount, qty: 1 }];
            } else if (rawNames.length > 1) {
                items = rawNames.map((n, i) => ({
                    name: n,
                    rate: i === 0 ? totalAmount : 0,
                    qty: 1
                }));
            }
        }

        if (items.length === 0) {
            items = [{ name: "Medical Test / Service", rate: Number(booking.total || 0), qty: 1 }];
        }

        const state = {
            billNumber: `#Bill${booking._id || booking.bookingId || ""}`,
            invoiceDate: todayFormatted,
            patientName: booking.patientName || "",
            year: booking.year || "",
            gender: booking.gender || "Male",
            doctorName: booking.doctorName || booking.franchisee || "",
            bookingId: booking.bookingId || "",
            bookingDateTime: bookingDateTimeStr,
            patientPhone: booking.patientPhone || "",
            logoUrl: user?.tenantId?.logo || "",
            labName: booking.labName || user?.tenantId?.name || "LabFlow",
            branding: JSON.parse(JSON.stringify(user?.tenantId?.branding || user?.branding || {})),
            brandType: user?.tenantId?.branding?.brandType || (user?.tenantId?.logo ? "image" : (user?.tenantId?.branding?.labHeading ? "text" : "none")),
            items: items,
            discount: 0,
            taxPercent: 0,
            grandTotal: Number(booking.total || 0),
            note: "** No refund is available after booking.",
            stamp: "This Bill is Generated by www.LabFlow",
            showAmounts: true
        };

        initialCustomizerState = JSON.parse(JSON.stringify(state));
        renderCustomizerModal(state);
    }

    function renderCustomizerModal(state) {
        const modal = document.getElementById("invoiceCustomizerModal");
        if (!modal) return;

        // Move modal directly to document.body to break free from .content-box and #main-content stacking contexts
        if (modal.parentElement !== document.body) {
            document.body.appendChild(modal);
        }

        // Set Header fields
        const caseBadge = document.getElementById("inv-case-badge");
        if (caseBadge) caseBadge.textContent = `#${state.bookingId || "Case"}`;

        const billInput = document.getElementById("inv-bill-number");
        if (billInput) billInput.value = state.billNumber || "";

        const dateInput = document.getElementById("inv-invoice-date");
        if (dateInput) dateInput.value = state.invoiceDate || "";

        // Brand & Logo Header Customizer Controls
        const modeSelect = document.getElementById("inv-brand-mode-select");
        const toggleEditorBtn = document.getElementById("inv-btn-toggle-brand-editor");
        const editorPanel = document.getElementById("inv-brand-editor-panel");
        const editHeading = document.getElementById("inv-edit-lab-heading");
        const editSlogan = document.getElementById("inv-edit-lab-slogan");
        const headingBadge = document.getElementById("inv-heading-char-badge");
        const sloganBadge = document.getElementById("inv-slogan-char-badge");
        const editBg = document.getElementById("inv-edit-bg-color");
        const editText = document.getElementById("inv-edit-text-color");
        const editSloganCol = document.getElementById("inv-edit-slogan-color");
        const editSize = document.getElementById("inv-edit-font-size");

        const logoImg = document.getElementById("inv-lab-logo");
        const fallbackLab = document.getElementById("inv-lab-fallback-name");
        const textBrandBox = document.getElementById("inv-lab-text-brand-box");

        // Init branding state
        state.branding = state.branding || {};
        if (!state.brandType) {
            state.brandType = state.branding.brandType || (state.logoUrl ? "image" : (state.branding.labHeading ? "text" : "none"));
        }

        if (modeSelect) modeSelect.value = state.brandType || "auto";
        if (editHeading) editHeading.value = state.branding.labHeading || state.labName || "LabFlow";
        if (editSlogan) editSlogan.value = state.branding.labSlogan || "";
        if (editBg) editBg.value = state.branding.bgColor || "#ffffff";
        if (editText) editText.value = state.branding.textColor || "#0f172a";
        if (editSloganCol) editSloganCol.value = state.branding.sloganColor || "#64748b";
        if (editSize) editSize.value = state.branding.fontSize || 20;

        function updateBrandHeaderDisplay() {
            const currentMode = modeSelect ? modeSelect.value : (state.brandType || "auto");
            const headingVal = editHeading ? editHeading.value.trim() : (state.branding.labHeading || state.labName || "LabFlow");
            const sloganVal = editSlogan ? editSlogan.value.trim() : (state.branding.labSlogan || "");
            const bgVal = editBg ? editBg.value : (state.branding.bgColor || "#ffffff");
            const textVal = editText ? editText.value : (state.branding.textColor || "#0f172a");
            const sloganColVal = editSloganCol ? editSloganCol.value : (state.branding.sloganColor || "#64748b");
            const sizeVal = editSize ? parseInt(editSize.value) : (state.branding.fontSize || 20);

            if (headingBadge) headingBadge.textContent = `${headingVal.length}/30`;
            if (sloganBadge) sloganBadge.textContent = `${sloganVal.length}/50`;

            // Sync with state
            state.brandType = currentMode;
            state.branding = {
                ...state.branding,
                brandType: currentMode,
                labHeading: headingVal,
                labSlogan: sloganVal,
                bgColor: bgVal,
                textColor: textVal,
                sloganColor: sloganColVal,
                fontSize: sizeVal
            };

            const effectiveType = currentMode === "auto"
                ? (state.logoUrl ? "image" : (headingVal ? "text" : "none"))
                : currentMode;

            if (effectiveType === "image" && state.logoUrl) {
                if (logoImg) {
                    logoImg.src = state.logoUrl;
                    logoImg.style.display = "block";
                }
                if (fallbackLab) fallbackLab.style.display = "none";
                if (textBrandBox) textBrandBox.style.display = "none";
            } else if (effectiveType === "text" || (headingVal && effectiveType !== "none")) {
                if (logoImg) logoImg.style.display = "none";
                if (fallbackLab) fallbackLab.style.display = "none";
                if (textBrandBox) {
                    textBrandBox.style.display = "flex";
                    textBrandBox.style.flexDirection = "column";
                    textBrandBox.style.justifyContent = "center";
                    textBrandBox.style.alignItems = "center";
                    textBrandBox.style.textAlign = "center";
                    textBrandBox.style.backgroundColor = bgVal;
                    textBrandBox.style.border = "1px solid #cbd5e1";
                    textBrandBox.style.borderRadius = "6px";
                    textBrandBox.style.padding = "8px 12px";
                    textBrandBox.style.minWidth = "220px";
                    textBrandBox.style.maxWidth = "250px";
                    textBrandBox.style.minHeight = "70px";
                    textBrandBox.style.boxSizing = "border-box";
                    textBrandBox.style.wordBreak = "break-word";
                    textBrandBox.innerHTML = `
                        <div style="font-size: ${sizeVal}px; font-weight: 800; color: ${textVal}; line-height: 1.2;">
                            ${escapeHtml(headingVal || state.labName || "LabFlow")}
                        </div>
                        ${sloganVal ? `<div style="font-size: 11px; font-weight: 500; color: ${sloganColVal}; margin-top: 3px;">${escapeHtml(sloganVal)}</div>` : ''}
                    `;
                }
            } else if (effectiveType === "none") {
                if (logoImg) logoImg.style.display = "none";
                if (fallbackLab) fallbackLab.style.display = "none";
                if (textBrandBox) textBrandBox.style.display = "none";
            } else {
                if (logoImg) logoImg.style.display = "none";
                if (textBrandBox) textBrandBox.style.display = "none";
                if (fallbackLab) {
                    fallbackLab.textContent = state.labName || "LabFlow";
                    fallbackLab.style.display = "block";
                }
            }
        }

        if (toggleEditorBtn && editorPanel) {
            toggleEditorBtn.onclick = () => {
                editorPanel.style.display = editorPanel.style.display === "none" ? "block" : "none";
            };
        }

        if (modeSelect) modeSelect.onchange = updateBrandHeaderDisplay;
        if (editHeading) editHeading.oninput = updateBrandHeaderDisplay;
        if (editSlogan) editSlogan.oninput = updateBrandHeaderDisplay;
        if (editBg) editBg.oninput = updateBrandHeaderDisplay;
        if (editText) editText.oninput = updateBrandHeaderDisplay;
        if (editSloganCol) editSloganCol.oninput = updateBrandHeaderDisplay;
        if (editSize) editSize.oninput = updateBrandHeaderDisplay;

        updateBrandHeaderDisplay();

        // Patient Details
        const patientNameInput = document.getElementById("inv-patient-name");
        if (patientNameInput) patientNameInput.value = state.patientName || "";

        const patientYearInput = document.getElementById("inv-patient-year");
        if (patientYearInput) patientYearInput.value = state.year || "";

        const patientGenderSelect = document.getElementById("inv-patient-gender");
        if (patientGenderSelect) patientGenderSelect.value = state.gender || "Male";

        const doctorNameInput = document.getElementById("inv-doctor-name");
        if (doctorNameInput) doctorNameInput.value = state.doctorName || "";

        // Booking Details
        const bookingIdInput = document.getElementById("inv-booking-id");
        if (bookingIdInput) bookingIdInput.value = state.bookingId || "";

        const bookingDateTimeInput = document.getElementById("inv-booking-datetime");
        if (bookingDateTimeInput) bookingDateTimeInput.value = state.bookingDateTime || "";

        const patientPhoneInput = document.getElementById("inv-patient-phone");
        if (patientPhoneInput) patientPhoneInput.value = state.patientPhone || "";

        // Options & Summary
        const showAmountsToggle = document.getElementById("inv-show-amounts-toggle");
        if (showAmountsToggle) showAmountsToggle.checked = Boolean(state.showAmounts);

        const discountInput = document.getElementById("inv-discount-amount");
        if (discountInput) discountInput.value = Number(state.discount || 0).toFixed(2);

        const taxInput = document.getElementById("inv-tax-percent");
        if (taxInput) taxInput.value = Number(state.taxPercent || 0).toFixed(2);

        const grandTotalInput = document.getElementById("inv-grand-total");
        if (grandTotalInput) grandTotalInput.value = Number(state.grandTotal || 0).toFixed(2);

        const noteInput = document.getElementById("inv-note-text");
        if (noteInput) noteInput.value = state.note || "** No refund is available after booking.";

        const stampInput = document.getElementById("inv-stamp-text");
        if (stampInput) stampInput.value = state.stamp || "This Bill is Generated by www.LabFlow";

        // Render Item rows
        const tbody = document.getElementById("inv-items-tbody");
        if (tbody) {
            tbody.innerHTML = "";
            (state.items || []).forEach((item) => {
                addCustomizerItemRow(item.name, item.rate, item.qty);
            });
        }

        // Recalculate totals
        recalculateInvoiceTotals(true);

        // Open modal
        modal.classList.add("is-open");
        document.body.style.overflow = "hidden";

        // Bind customizer global listeners if not yet bound
        if (!customizerListenersBound) {
            bindCustomizerEvents();
            customizerListenersBound = true;
        }
    }

    function addCustomizerItemRow(name = "", rate = 0, qty = 1) {
        const tbody = document.getElementById("inv-items-tbody");
        if (!tbody) return;

        const row = document.createElement("tr");
        const safeRate = Math.max(0, Number(rate) || 0);
        const safeQty = Math.max(1, Number(qty) || 1);
        const rowAmount = safeRate * safeQty;

        row.innerHTML = `
            <td class="inv-item-row-num"></td>
            <td style="text-align: left;">
                <input type="text" class="inv-table-input item-name" placeholder="Enter test, package, or product name..." value="${escapeHtml(name)}">
            </td>
            <td>
                <input type="number" class="inv-table-input num-input item-rate" min="0" step="any" placeholder="0.00" value="${safeRate}">
            </td>
            <td>
                <input type="number" class="inv-table-input num-input item-qty" min="1" step="1" value="${safeQty}">
            </td>
            <td style="text-align: right; padding-right: 14px;">
                <span class="item-amount" style="font-weight: 700; color: #15803d;">₹ ${rowAmount.toFixed(2)}</span>
            </td>
            <td>
                <button type="button" class="inv-row-del-btn" title="Remove this item" aria-label="Remove item">
                    <i class="fa-solid fa-trash-can"></i>
                </button>
            </td>
        `;

        // Row event listeners for auto-calculation
        const rateInput = row.querySelector(".item-rate");
        const qtyInput = row.querySelector(".item-qty");
        const delBtn = row.querySelector(".inv-row-del-btn");

        const handleRowChange = () => {
            const currentRate = Math.max(0, parseFloat(rateInput.value) || 0);
            const currentQty = Math.max(1, parseFloat(qtyInput.value) || 1);
            const currentTotal = currentRate * currentQty;
            const amountSpan = row.querySelector(".item-amount");
            if (amountSpan) {
                amountSpan.textContent = `₹ ${currentTotal.toFixed(2)}`;
            }
            recalculateInvoiceTotals(false);
        };

        if (rateInput) rateInput.addEventListener("input", handleRowChange);
        if (qtyInput) qtyInput.addEventListener("input", handleRowChange);

        if (delBtn) {
            delBtn.addEventListener("click", () => {
                row.remove();
                renumberCustomizerRows();
                recalculateInvoiceTotals(false);
            });
        }

        tbody.appendChild(row);
        renumberCustomizerRows();
    }

    function renumberCustomizerRows() {
        const rows = document.querySelectorAll("#inv-items-tbody tr");
        rows.forEach((row, index) => {
            const numCell = row.querySelector(".inv-item-row-num");
            if (numCell) {
                numCell.textContent = String(index + 1);
            }
        });

        const countEl = document.getElementById("inv-item-count");
        if (countEl) {
            countEl.textContent = `${rows.length} ${rows.length === 1 ? "item" : "items"}`;
        }
    }

    function recalculateInvoiceTotals(preserveGrandTotal = false) {
        const rows = document.querySelectorAll("#inv-items-tbody tr");
        let subtotal = 0;

        rows.forEach((row) => {
            const rate = Math.max(0, parseFloat(row.querySelector(".item-rate")?.value) || 0);
            const qty = Math.max(1, parseFloat(row.querySelector(".item-qty")?.value) || 1);
            const rowTotal = rate * qty;
            const amountSpan = row.querySelector(".item-amount");
            if (amountSpan) {
                amountSpan.textContent = `₹ ${rowTotal.toFixed(2)}`;
            }
            subtotal += rowTotal;
        });

        const subtotalEl = document.getElementById("inv-calc-subtotal");
        if (subtotalEl) {
            subtotalEl.textContent = subtotal.toFixed(2);
        }

        const discountInput = document.getElementById("inv-discount-amount");
        const taxInput = document.getElementById("inv-tax-percent");
        const grandTotalInput = document.getElementById("inv-grand-total");

        const discount = Math.max(0, parseFloat(discountInput?.value) || 0);
        const taxPercent = Math.max(0, parseFloat(taxInput?.value) || 0);

        const taxable = Math.max(0, subtotal - discount);
        const taxAmount = (taxable * taxPercent) / 100;
        const computedGrandTotal = Math.max(0, taxable + taxAmount);

        if (grandTotalInput && !preserveGrandTotal) {
            grandTotalInput.value = computedGrandTotal.toFixed(2);
        }
    }

    function closeInvoiceCustomizerModal() {
        const modal = document.getElementById("invoiceCustomizerModal");
        if (modal) {
            modal.classList.remove("is-open");
        }
        document.body.style.overflow = "";
    }

    function resetCustomizerToDefault() {
        if (!initialCustomizerState) return;
        renderCustomizerModal(JSON.parse(JSON.stringify(initialCustomizerState)));
    }

    async function handleGenerateCustomizedInvoice() {
        const generateBtn = document.getElementById("inv-btn-generate");
        if (!generateBtn) return;

        // Validation
        const patientName = document.getElementById("inv-patient-name")?.value.trim();
        const bookingId = document.getElementById("inv-booking-id")?.value.trim();

        if (!patientName) {
            alert("Patient Name is required to generate the invoice.");
            document.getElementById("inv-patient-name")?.focus();
            return;
        }

        if (!bookingId) {
            alert("Booking ID is required.");
            document.getElementById("inv-booking-id")?.focus();
            return;
        }

        // Collect items
        const itemRows = document.querySelectorAll("#inv-items-tbody tr");
        const items = [];
        itemRows.forEach((row) => {
            const name = row.querySelector(".item-name")?.value.trim();
            const rate = Math.max(0, parseFloat(row.querySelector(".item-rate")?.value) || 0);
            const qty = Math.max(1, parseFloat(row.querySelector(".item-qty")?.value) || 1);
            if (name) {
                items.push({
                    name,
                    rate,
                    qty,
                    amount: rate * qty
                });
            }
        });

        if (items.length === 0) {
            alert("Please add at least one item or test to generate the invoice.");
            return;
        }

        const billNumber = document.getElementById("inv-bill-number")?.value.trim() || `#Bill${currentCustomizerBooking?._id || bookingId}`;
        const invoiceDate = document.getElementById("inv-invoice-date")?.value.trim() || new Date().toLocaleDateString("en-GB");
        const year = document.getElementById("inv-patient-year")?.value.trim() || "";
        const gender = document.getElementById("inv-patient-gender")?.value || "Male";
        const doctorName = document.getElementById("inv-doctor-name")?.value.trim() || "";
        const bookingDateTime = document.getElementById("inv-booking-datetime")?.value.trim() || "";
        const patientPhone = document.getElementById("inv-patient-phone")?.value.trim() || "";
        const showAmountCol = document.getElementById("inv-show-amounts-toggle")?.checked ?? true;

        const subtotal = Math.max(0, parseFloat(document.getElementById("inv-calc-subtotal")?.textContent) || 0);
        const discount = Math.max(0, parseFloat(document.getElementById("inv-discount-amount")?.value) || 0);
        const taxPercent = Math.max(0, parseFloat(document.getElementById("inv-tax-percent")?.value) || 0);
        const tax = (Math.max(0, subtotal - discount) * taxPercent) / 100;
        const grandTotal = Math.max(0, parseFloat(document.getElementById("inv-grand-total")?.value) || 0);

        const note = document.getElementById("inv-note-text")?.value.trim() || "** No refund is available after booking.";
        const stamp = document.getElementById("inv-stamp-text")?.value.trim() || "This Bill is Generated by www.LabFlow";
        const logoUrl = user?.tenantId?.logo || "";

        // Brand settings from modal state or inputs
        const currentBrandMode = document.getElementById("inv-brand-mode-select")?.value || "auto";
        const currentLabHeading = document.getElementById("inv-edit-lab-heading")?.value.trim() || "";
        const currentLabSlogan = document.getElementById("inv-edit-lab-slogan")?.value.trim() || "";
        const currentBgColor = document.getElementById("inv-edit-bg-color")?.value || "#ffffff";
        const currentTextColor = document.getElementById("inv-edit-text-color")?.value || "#0f172a";
        const currentSloganColor = document.getElementById("inv-edit-slogan-color")?.value || "#64748b";
        const currentFontSize = parseInt(document.getElementById("inv-edit-font-size")?.value) || 20;

        const branding = {
            brandType: currentBrandMode,
            labHeading: currentLabHeading,
            labSlogan: currentLabSlogan,
            bgColor: currentBgColor,
            textColor: currentTextColor,
            sloganColor: currentSloganColor,
            fontSize: currentFontSize
        };

        const originalBtnHtml = generateBtn.innerHTML;
        generateBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Generating PDF...';
        generateBtn.disabled = true;

        try {
            // Generate customized invoice HTML & CSS
            const invoiceHtml = generateInvoiceHTML({
                billNumber,
                invoiceDate,
                patientName,
                year,
                gender,
                doctorName,
                bookingId,
                bookingDateTime,
                patientPhone,
                items,
                showAmountCol,
                subtotal,
                discount,
                tax,
                grandTotal,
                note,
                stamp,
                logoUrl,
                branding,
                brandType: currentBrandMode
            });

            const invoicecss = getInvoiceCSS();

            // Send to server
            const response = await fetch(`${BASE_URL}/api/v1/user/invoicepdfgenerator`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    invoiceHtml,
                    billnumber: billNumber,
                    bookingId: bookingId,
                    invoicecss,
                    billingPrice: Number(grandTotal),
                    generatedBy: userId
                })
            });

            if (!response.ok) {
                const errData = await response.json().catch(() => ({}));
                throw new Error(errData.message || `HTTP error! status: ${response.status}`);
            }

            const pdfblob = await response.blob();
            if (pdfblob.size === 0) {
                throw new Error("Received empty PDF file from server.");
            }

            // Download PDF
            const pdfUrl = URL.createObjectURL(pdfblob);
            const anchor = document.createElement("a");
            anchor.href = pdfUrl;
            anchor.download = `${patientName.replace(/[^a-zA-Z0-9_-]/g, "_")}-invoice.pdf`;
            document.body.appendChild(anchor);
            anchor.click();
            document.body.removeChild(anchor);
            URL.revokeObjectURL(pdfUrl);

            // Optional: update bill generated flag
            try {
                await fetch(`${BASE_URL}/api/v1/user/updategeneratedbillvariable/${bookingId}`);
            } catch (flagErr) {
                console.log("Could not update bill generated variable:", flagErr);
            }

            closeInvoiceCustomizerModal();
            closeDropdown();
            showSuccessNotification("Invoice PDF generated and downloaded successfully!");
        } catch (error) {
            console.error("Error generating customized invoice:", error);
            alert(`Failed to generate invoice: ${error.message}`);
        } finally {
            generateBtn.innerHTML = originalBtnHtml;
            generateBtn.disabled = false;
        }
    }

    function bindCustomizerEvents() {
        const modal = document.getElementById("invoiceCustomizerModal");
        if (!modal) return;

        // Close buttons
        const closeTopBtn = document.getElementById("inv-btn-close-modal");
        const cancelBtn = document.getElementById("inv-btn-cancel");
        if (closeTopBtn) closeTopBtn.addEventListener("click", closeInvoiceCustomizerModal);
        if (cancelBtn) cancelBtn.addEventListener("click", closeInvoiceCustomizerModal);

        // Reset buttons
        const resetTopBtn = document.getElementById("inv-btn-reset-top");
        const resetBottomBtn = document.getElementById("inv-btn-reset-bottom");
        if (resetTopBtn) resetTopBtn.addEventListener("click", resetCustomizerToDefault);
        if (resetBottomBtn) resetBottomBtn.addEventListener("click", resetCustomizerToDefault);

        // Add item buttons
        const addTestBtn = document.getElementById("inv-add-test-btn");
        if (addTestBtn) {
            addTestBtn.addEventListener("click", () => {
                addCustomizerItemRow("", 0, 1);
                const lastRow = document.querySelector("#inv-items-tbody tr:last-child .item-name");
                if (lastRow) lastRow.focus();
            });
        }

        const addProductBtn = document.getElementById("inv-add-product-btn");
        if (addProductBtn) {
            addProductBtn.addEventListener("click", () => {
                addCustomizerItemRow("Physical Product", 0, 1);
                const lastRow = document.querySelector("#inv-items-tbody tr:last-child .item-name");
                if (lastRow) {
                    lastRow.focus();
                    lastRow.select();
                }
            });
        }

        // Auto calc button
        const autoCalcBtn = document.getElementById("inv-auto-calc-btn");
        if (autoCalcBtn) {
            autoCalcBtn.addEventListener("click", () => {
                recalculateInvoiceTotals(false);
            });
        }

        // Discount & Tax inputs
        const discountInput = document.getElementById("inv-discount-amount");
        const taxInput = document.getElementById("inv-tax-percent");
        if (discountInput) discountInput.addEventListener("input", () => recalculateInvoiceTotals(false));
        if (taxInput) taxInput.addEventListener("input", () => recalculateInvoiceTotals(false));

        // Generate button
        const generateBtn = document.getElementById("inv-btn-generate");
        if (generateBtn) {
            generateBtn.addEventListener("click", handleGenerateCustomizedInvoice);
        }

        // Close on clicking overlay outside card
        modal.addEventListener("click", (e) => {
            if (e.target === modal) {
                closeInvoiceCustomizerModal();
            }
        });

        // Close on Escape key
        document.addEventListener("keydown", (e) => {
            if (e.key === "Escape" && modal.classList.contains("is-open")) {
                closeInvoiceCustomizerModal();
            }
        });
    }

    function showSuccessNotification(message) {
        const notification = document.createElement('div');
        notification.textContent = message;
        notification.style.cssText = `
            position: fixed;
            top: 20px;
            right: 20px;
            background: #15803d;
            color: white;
            padding: 12px 20px;
            border-radius: 8px;
            font-weight: 600;
            box-shadow: 0 10px 25px rgba(0,0,0,0.2);
            z-index: 1000000;
            animation: slideIn 0.3s ease-in-out;
        `;
        document.body.appendChild(notification);
        setTimeout(() => {
            notification.remove();
        }, 3200);
    }

    // ============================================================
    // COMPREHENSIVE EXCEL EXPORT (PATHOLOGY MIS & CLINICAL DATA)
    // ============================================================
    let isExportingExcel = false;

    async function ensureXLSXLoaded() {
        if (window.XLSX && window.XLSX.utils) {
            return true;
        }
        return new Promise((resolve) => {
            const script = document.createElement('script');
            script.src = '/vendor/xlsx/xlsx.full.min.js';
            script.onload = () => resolve(true);
            script.onerror = () => {
                console.error('Failed to load local SheetJS script');
                resolve(false);
            };
            document.head.appendChild(script);
        });
    }

    function getPresetDateRange(preset) {
        const now = new Date();
        const formatYMD = (d) => {
            const y = d.getFullYear();
            const m = String(d.getMonth() + 1).padStart(2, '0');
            const day = String(d.getDate()).padStart(2, '0');
            return `${y}-${m}-${day}`;
        };

        if (preset === 'today') {
            const todayStr = formatYMD(now);
            return { start: todayStr, end: todayStr };
        }
        if (preset === 'yesterday') {
            const y = new Date(now);
            y.setDate(y.getDate() - 1);
            const yStr = formatYMD(y);
            return { start: yStr, end: yStr };
        }
        if (preset === 'last7') {
            const past = new Date(now);
            past.setDate(past.getDate() - 6);
            return { start: formatYMD(past), end: formatYMD(now) };
        }
        if (preset === 'thismonth') {
            const firstDay = new Date(now.getFullYear(), now.getMonth(), 1);
            return { start: formatYMD(firstDay), end: formatYMD(now) };
        }
        if (preset === 'lastmonth') {
            const firstDay = new Date(now.getFullYear(), now.getMonth() - 1, 1);
            const lastDay = new Date(now.getFullYear(), now.getMonth(), 0);
            return { start: formatYMD(firstDay), end: formatYMD(lastDay) };
        }
        return { start: '', end: '' };
    }

    function autoFitColumns(aoa) {
        if (!aoa || !aoa.length) return [];
        return aoa[0].map((_, colIdx) => {
            let maxLen = 10;
            aoa.forEach(row => {
                const cell = row[colIdx];
                if (cell !== null && cell !== undefined) {
                    const str = String(cell);
                    const lines = str.split(/\r\n|\r|\n/);
                    lines.forEach(l => {
                        if (l.length > maxLen) maxLen = Math.min(l.length, 55);
                    });
                }
            });
            return { wch: maxLen + 3 };
        });
    }

    function formatExcelDate(dateStr, timeStr) {
        if (!dateStr) return "--";
        const date = new Date(dateStr);
        if (Number.isNaN(date.getTime())) {
            return timeStr ? `${dateStr} ${timeStr}` : String(dateStr);
        }
        const y = date.getFullYear();
        const m = date.toLocaleString('en-US', { month: 'short' });
        const d = String(date.getDate()).padStart(2, '0');
        const formattedDate = `${d}-${m}-${y}`;
        if (timeStr) {
            return `${formattedDate} ${timeStr}`;
        }
        return formattedDate;
    }

    function openExcelExportModal() {
        const modal = document.getElementById('excelExportModal');
        if (!modal) return;

        const checkedBoxes = document.querySelectorAll('#tbody .case-checkbox:checked');
        const selectedCount = checkedBoxes.length;

        const selectedRadio = document.getElementById('excelScopeSelectedRadio');
        const selectedCard = document.getElementById('excelScopeCardSelected');
        const filteredRadio = document.querySelector('input[name="excelExportScope"][value="filtered"]');
        const filteredCard = document.getElementById('excelScopeCardFiltered');
        const pageCard = document.getElementById('excelScopeCardCurrentPage');
        const selectedBadge = document.getElementById('excelSelectedBadge');
        const selectedDesc = document.getElementById('excelSelectedDesc');

        if (selectedBadge) {
            selectedBadge.textContent = `${selectedCount} selected`;
            selectedBadge.style.display = selectedCount > 0 ? 'inline-flex' : 'none';
        }
        if (selectedDesc) {
            selectedDesc.textContent = selectedCount > 0 
                ? `Export ${selectedCount} case(s) currently checked in table`
                : 'No cases checked in table (check boxes to select)';
        }

        if (selectedCount > 0) {
            if (selectedRadio) selectedRadio.checked = true;
            if (selectedCard) selectedCard.classList.add('active');
            if (filteredCard) filteredCard.classList.remove('active');
            if (pageCard) pageCard.classList.remove('active');
        } else {
            if (filteredRadio) filteredRadio.checked = true;
            if (filteredCard) filteredCard.classList.add('active');
            if (selectedCard) selectedCard.classList.remove('active');
            if (pageCard) pageCard.classList.remove('active');
        }

        // Sync date range inputs with main filter section if available
        const mainStartDate = document.getElementById('start-date')?.value || '';
        const mainEndDate = document.getElementById('end-date')?.value || '';
        const modalStartInput = document.getElementById('excelStartDate');
        const modalEndInput = document.getElementById('excelEndDate');

        if (mainStartDate || mainEndDate) {
            if (modalStartInput) modalStartInput.value = mainStartDate;
            if (modalEndInput) modalEndInput.value = mainEndDate;
            document.querySelectorAll('#excelDatePresets .excel-preset-chip').forEach(chip => {
                chip.classList.toggle('active', chip.getAttribute('data-preset') === 'custom');
            });
        } else {
            const range = getPresetDateRange('thismonth');
            if (modalStartInput) modalStartInput.value = range.start;
            if (modalEndInput) modalEndInput.value = range.end;
            document.querySelectorAll('#excelDatePresets .excel-preset-chip').forEach(chip => {
                chip.classList.toggle('active', chip.getAttribute('data-preset') === 'thismonth');
            });
        }

        modal.classList.add('is-open');
    }

    function closeExcelExportModal() {
        const modal = document.getElementById('excelExportModal');
        if (modal) {
            modal.classList.remove('is-open');
        }
    }

    function buildSummaryRow(b, idx) {
        const bDate = formatExcelDate(b.date || b.createdAt);
        const bTime = b.time || (b.createdAt ? new Date(b.createdAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' }) : '');
        const pName = String(b.patientName || '--').trim();
        const age = String(b.year || '--').trim();
        const gender = String(b.gender || '--').trim();
        const phone = String(b.patientPhone || '--').trim();
        const doctor = String(b.doctorName || b.savedDoctor || '--').trim();
        const franchisee = String(b.franchisee || b.subFranchisee || b.createdbyuser || b.labName || '--').trim();

        const tests = [];
        if (Array.isArray(b.tableData) && b.tableData.length > 0) {
            b.tableData.forEach(t => { if (t.testName) tests.push(t.testName); });
        } else if (Array.isArray(b.selectedItems) && b.selectedItems.length > 0) {
            b.selectedItems.forEach(i => { if (i.itemName) tests.push(i.itemName); });
        } else if (b.reportData && Array.isArray(b.reportData.CategoryAndTest)) {
            b.reportData.CategoryAndTest.forEach(c => {
                if (c.title || c.category) tests.push(c.title || c.category);
            });
        }
        const testsBooked = tests.length > 0 ? [...new Set(tests)].join(', ') : '--';

        const barcodes = Array.isArray(b.acceptedbarcode) && b.acceptedbarcode.length > 0
            ? b.acceptedbarcode.join(', ')
            : (Array.isArray(b.barcodeDetails) ? b.barcodeDetails.map(d => d.barcode).join(', ') : '--');

        const totalAmt = Number(b.total) || 0;
        const discountAmt = Number(b.discountamount) || 0;
        const netAmt = Math.max(0, totalAmt - discountAmt);

        const rep = b.reportData || {};
        const collectedOn = rep.collectedOn || '--';
        const receivedOn = rep.receivedOn || '--';
        const reportedOn = rep.reportedOn || (b.updatedAt ? formatExcelDate(b.updatedAt) : '--');
        const verifiedBy = rep.signedBy || '--';

        return [
            idx + 1,
            b.bookingId || '--',
            bDate,
            bTime,
            pName,
            age,
            gender,
            phone,
            doctor,
            franchisee,
            testsBooked,
            barcodes,
            b.status || '--',
            totalAmt,
            discountAmt,
            netAmt,
            collectedOn,
            receivedOn,
            reportedOn,
            verifiedBy
        ];
    }

    function buildParameterRows(b, startIdx = 1) {
        const rows = [];
        let currentRowIdx = startIdx;

        const bDate = formatExcelDate(b.date || b.createdAt);
        const pName = String(b.patientName || '--').trim();
        const age = String(b.year || '--').trim();
        const gender = String(b.gender || '--').trim();
        const phone = String(b.patientPhone || '--').trim();
        const doctor = String(b.doctorName || b.savedDoctor || '--').trim();
        const franchisee = String(b.franchisee || b.subFranchisee || b.createdbyuser || b.labName || '--').trim();
        const barcodeStr = Array.isArray(b.acceptedbarcode) && b.acceptedbarcode.length > 0
            ? b.acceptedbarcode.join(', ')
            : (Array.isArray(b.barcodeDetails) ? b.barcodeDetails.map(d => d.barcode).join(', ') : '--');

        const rep = b.reportData || {};
        const collectedOn = rep.collectedOn || '--';
        const receivedOn = rep.receivedOn || '--';
        const reportedOn = rep.reportedOn || (b.updatedAt ? formatExcelDate(b.updatedAt) : '--');
        const verifiedBy = rep.signedBy || '--';

        const categoryAndTest = Array.isArray(rep.CategoryAndTest) ? rep.CategoryAndTest : [];

        if (categoryAndTest.length > 0) {
            categoryAndTest.forEach(cat => {
                const department = String(cat.category || cat.title || 'Pathology').trim();
                const testTitle = String(cat.title || cat.category || 'Investigation').trim();
                const generalRemarks = String(cat.remarks || cat.notes || cat.interpretation || cat.advice || '').trim();

                const testsList = Array.isArray(cat.tests) ? cat.tests : [];
                if (testsList.length > 0) {
                    testsList.forEach(param => {
                        const isHeading = Boolean(param.isMultiParameterHeading);
                        const paramName = String(param.testName || '--').trim();
                        const resultVal = isHeading ? '(Section Header)' : String(param.value || 'Pending').trim();
                        const unit = String(param.unit || '').trim();
                        const refRange = String(param.reference || '').trim();
                        
                        let flag = '--';
                        if (!isHeading) {
                            if (param.isAbnormal) {
                                flag = 'ABNORMAL / HIGH-LOW';
                            } else if (param.value && param.value !== 'Pending') {
                                flag = 'NORMAL';
                            } else {
                                flag = 'PENDING';
                            }
                        }

                        const remarks = String(param.remark || param.details || generalRemarks || '').trim();

                        rows.push([
                            currentRowIdx++,
                            b.bookingId || '--',
                            bDate,
                            pName,
                            age,
                            gender,
                            phone,
                            doctor,
                            franchisee,
                            department,
                            testTitle,
                            paramName,
                            resultVal,
                            unit,
                            refRange,
                            flag,
                            remarks,
                            barcodeStr,
                            collectedOn,
                            receivedOn,
                            reportedOn,
                            verifiedBy
                        ]);
                    });
                } else {
                    rows.push([
                        currentRowIdx++,
                        b.bookingId || '--',
                        bDate,
                        pName,
                        age,
                        gender,
                        phone,
                        doctor,
                        franchisee,
                        department,
                        testTitle,
                        '(All Parameters)',
                        'Result Saved',
                        '--',
                        '--',
                        'COMPLETED',
                        generalRemarks,
                        barcodeStr,
                        collectedOn,
                        receivedOn,
                        reportedOn,
                        verifiedBy
                    ]);
                }
            });
        } else {
            const bookedItems = [];
            if (Array.isArray(b.tableData) && b.tableData.length > 0) {
                b.tableData.forEach(t => { if (t.testName) bookedItems.push(t.testName); });
            } else if (Array.isArray(b.selectedItems) && b.selectedItems.length > 0) {
                b.selectedItems.forEach(i => { if (i.itemName) bookedItems.push(i.itemName); });
            }

            if (bookedItems.length > 0) {
                bookedItems.forEach(testName => {
                    rows.push([
                        currentRowIdx++,
                        b.bookingId || '--',
                        bDate,
                        pName,
                        age,
                        gender,
                        phone,
                        doctor,
                        franchisee,
                        'Clinical Laboratory',
                        testName,
                        '(All Parameters)',
                        'Pending / Not Entered',
                        '--',
                        '--',
                        'PENDING',
                        'Results pending from laboratory',
                        barcodeStr,
                        collectedOn,
                        receivedOn,
                        reportedOn,
                        verifiedBy
                    ]);
                });
            } else {
                rows.push([
                    currentRowIdx++,
                    b.bookingId || '--',
                    bDate,
                    pName,
                    age,
                    gender,
                    phone,
                    doctor,
                    franchisee,
                    'Clinical Laboratory',
                    'General Test',
                    '(All Parameters)',
                    'Pending / Not Entered',
                    '--',
                    '--',
                    'PENDING',
                    '--',
                    barcodeStr,
                    collectedOn,
                    receivedOn,
                    reportedOn,
                    verifiedBy
                ]);
            }
        }

        return rows;
    }

    async function executeExcelExport() {
        if (isExportingExcel) return;

        const scopeRadio = document.querySelector('input[name="excelExportScope"]:checked');
        const scope = scopeRadio ? scopeRadio.value : 'filtered';

        const formatRadio = document.querySelector('input[name="excelExportFormat"]:checked');
        const formatOption = formatRadio ? formatRadio.value : 'full';

        const includeResults = Boolean(document.getElementById('excelOptIncludeResults')?.checked);
        const autoFit = Boolean(document.getElementById('excelOptAutoFitCols')?.checked);

        const startDateInput = document.getElementById('excelStartDate');
        const endDateInput = document.getElementById('excelEndDate');
        const startDate = startDateInput ? startDateInput.value : '';
        const endDate = endDateInput ? endDateInput.value : '';

        if (scope === 'filtered' && startDate && endDate && new Date(startDate) > new Date(endDate)) {
            alert('Start Date cannot be greater than End Date');
            return;
        }

        const submitBtn = document.getElementById('excelModalSubmitBtn');
        const originalBtnHTML = submitBtn ? submitBtn.innerHTML : '';

        try {
            isExportingExcel = true;
            if (submitBtn) {
                submitBtn.disabled = true;
                submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Exporting...';
            }

            ReportDownloadBuffer.show({
                title: 'Exporting Data to Excel',
                status: 'Fetching cases & clinical test findings from server...',
                percent: 25
            });

            const xlsxReady = await ensureXLSXLoaded();
            if (!xlsxReady || !window.XLSX) {
                throw new Error('SheetJS (XLSX) library could not be loaded.');
            }

            let exportCases = [];

            if (scope === 'selected') {
                const checkedBoxes = document.querySelectorAll('#tbody .case-checkbox:checked');
                const selectedBookingIds = Array.from(checkedBoxes).map(cb => {
                    const row = cb.closest('tr');
                    return cb.getAttribute('data-booking-id') || (row ? row.getAttribute('data-booking-id') : '');
                }).filter(Boolean);

                if (!selectedBookingIds.length) {
                    throw new Error('No cases are selected in the table. Please tick checkboxes or select "Date Range / Filtered Cases".');
                }

                ReportDownloadBuffer.update({
                    status: `Fetching details for ${selectedBookingIds.length} selected cases...`,
                    percent: 45
                });

                const resp = await fetch(`${BASE_URL}/api/v1/user/export-cases`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({
                        bookingIds: selectedBookingIds,
                        includeResults: includeResults
                    })
                });

                if (!resp.ok) throw new Error('Failed to retrieve selected cases data');
                const data = await resp.json();
                exportCases = Array.isArray(data.cases) ? data.cases : [];
            } else if (scope === 'page') {
                if (currentLoadedBookings && currentLoadedBookings.length > 0) {
                    const pageBookingIds = currentLoadedBookings.map(b => b.bookingId).filter(Boolean);
                    ReportDownloadBuffer.update({
                        status: `Fetching full clinical details for current page (${pageBookingIds.length} cases)...`,
                        percent: 45
                    });

                    const resp = await fetch(`${BASE_URL}/api/v1/user/export-cases`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        credentials: 'include',
                        body: JSON.stringify({
                            bookingIds: pageBookingIds,
                            includeResults: includeResults
                        })
                    });

                    if (resp.ok) {
                        const data = await resp.json();
                        exportCases = Array.isArray(data.cases) ? data.cases : [];
                    } else {
                        exportCases = currentLoadedBookings;
                    }
                } else {
                    throw new Error('No cases loaded on current page to export.');
                }
            } else {
                const filters = buildFilters();
                const reqBody = {
                    ...filters,
                    startDate: startDate || filters.startDate,
                    endDate: endDate || filters.endDate,
                    includeResults: includeResults
                };

                ReportDownloadBuffer.update({
                    status: 'Retrieving all cases matching date range and filters from database...',
                    percent: 50
                });

                const resp = await fetch(`${BASE_URL}/api/v1/user/export-cases`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify(reqBody)
                });

                if (!resp.ok) {
                    const errResult = await resp.json().catch(() => ({}));
                    throw new Error(errResult.message || 'Server error fetching export records');
                }

                const data = await resp.json();
                exportCases = Array.isArray(data.cases) ? data.cases : [];
            }

            if (!exportCases.length) {
                throw new Error('No cases found matching the export criteria.');
            }

            ReportDownloadBuffer.update({
                status: `Building Excel worksheets for ${exportCases.length} case(s)...`,
                percent: 80
            });

            const wb = XLSX.utils.book_new();

            // 1. Build Cases Summary Sheet
            if (formatOption === 'full' || formatOption === 'summary') {
                const summaryHeaders = [
                    "S.No.",
                    "Booking ID",
                    "Booking Date",
                    "Booking Time",
                    "Patient Name",
                    "Age",
                    "Gender",
                    "Mobile Number",
                    "Referring Doctor",
                    "Franchisee / Company",
                    "Tests Booked",
                    "Barcodes",
                    "Status",
                    "Total Amount (INR)",
                    "Discount (INR)",
                    "Net Amount (INR)",
                    "Sample Collected On",
                    "Sample Received On",
                    "Report Approved On",
                    "Approved By"
                ];

                const summaryAOA = [summaryHeaders];
                exportCases.forEach((b, idx) => {
                    summaryAOA.push(buildSummaryRow(b, idx));
                });

                const wsSummary = XLSX.utils.aoa_to_sheet(summaryAOA);
                if (autoFit) {
                    wsSummary['!cols'] = autoFitColumns(summaryAOA);
                }
                XLSX.utils.book_append_sheet(wb, wsSummary, 'Cases Summary');
            }

            // 2. Build Test Results & Parameters Sheet
            if (formatOption === 'full' || formatOption === 'parameters') {
                const parameterHeaders = [
                    "S.No.",
                    "Booking ID",
                    "Booking Date",
                    "Patient Name",
                    "Age",
                    "Gender",
                    "Mobile Number",
                    "Referring Doctor",
                    "Franchisee / Company",
                    "Department / Category",
                    "Test / Panel Name",
                    "Parameter Name",
                    "Result Value",
                    "Unit",
                    "Reference / Normal Range",
                    "Result Status / Flag",
                    "Remarks / Clinical Notes",
                    "Barcode",
                    "Sample Collected On",
                    "Sample Received On",
                    "Report Approved On",
                    "Approved By"
                ];

                const paramAOA = [parameterHeaders];
                let currentParamIdx = 1;
                exportCases.forEach((b) => {
                    const rows = buildParameterRows(b, currentParamIdx);
                    currentParamIdx += rows.length;
                    rows.forEach(r => paramAOA.push(r));
                });

                const wsParams = XLSX.utils.aoa_to_sheet(paramAOA);
                if (autoFit) {
                    wsParams['!cols'] = autoFitColumns(paramAOA);
                }
                XLSX.utils.book_append_sheet(wb, wsParams, 'Test Results & Parameters');
            }

            ReportDownloadBuffer.update({
                status: 'Writing Excel file and initiating download...',
                percent: 95
            });

            const dateTag = (startDate && endDate)
                ? `${startDate}_to_${endDate}`
                : (scope === 'selected' ? `Selected_${exportCases.length}_Cases` : new Date().toISOString().split('T')[0]);
            const filename = `LabFlow_Cases_Export_${dateTag}.xlsx`;

            XLSX.writeFile(wb, filename);

            ReportDownloadBuffer.update({
                status: `Excel download complete! (${exportCases.length} cases)`,
                percent: 100
            });
            ReportDownloadBuffer.hide(500);

            closeExcelExportModal();
            showAppToast(`Excel exported successfully! (${exportCases.length} cases saved)`, 'success');
        } catch (error) {
            console.error('Error exporting cases to Excel:', error);
            ReportDownloadBuffer.hide(200);
            showAppToast(error.message || 'Export failed. Please check filters and try again.', 'error');
        } finally {
            isExportingExcel = false;
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerHTML = originalBtnHTML;
            }
        }
    }

    function setupEventListeners() {
        bindPaymentSummaryEvents();
        setupCasesHorizontalScroll();
        const nextBtn = document.getElementById("next");
        const prevBtn = document.getElementById("previous");
        const searchBtn = document.getElementById("search-btn");
        const clearBtn = document.getElementById("clearfield");
        const rejectBtn = document.getElementById("rejectBtn");

        if (nextBtn && !nextBtn.dataset.listenerBound) {
            nextBtn.dataset.listenerBound = "true";
            nextBtn.addEventListener("click", () => {
                if (currentPage < totalPages) {
                    fetchBookings(currentPage + 1);
                }
            });
        }

        if (prevBtn && !prevBtn.dataset.listenerBound) {
            prevBtn.dataset.listenerBound = "true";
            prevBtn.addEventListener("click", () => {
                if (currentPage > 1) {
                    fetchBookings(currentPage - 1);
                }
            });
        }

        if (searchBtn && !searchBtn.dataset.listenerBound) {
            searchBtn.dataset.listenerBound = "true";
            searchBtn.addEventListener("click", () => {
                triggerSearch(1);
            });
        }

        if (clearBtn && !clearBtn.dataset.listenerBound) {
            clearBtn.dataset.listenerBound = "true";
            clearBtn.addEventListener("click", () => {
                resetFilters();
                fetchBookings(1);
            });
        }

        const extFilterSelect = document.getElementById("external-reports-filter");
        if (extFilterSelect && !extFilterSelect.dataset.changeBound) {
            extFilterSelect.dataset.changeBound = "true";
            extFilterSelect.addEventListener("change", () => triggerSearch(1));
        }

        filterIds.forEach((id) => {
            const element = document.getElementById(id);
            if (!element || element.dataset.enterBound) return;

            element.dataset.enterBound = "true";
            element.addEventListener("keydown", (event) => {
                if (event.key !== "Enter") return;

                event.preventDefault();
                if (validateDateRange()) {
                    triggerSearch(1, 250);
                }
            });
        });

        if (sendMessageBtn && !sendMessageBtn.dataset.listenerBound) {
            sendMessageBtn.dataset.listenerBound = "true";
            sendMessageBtn.addEventListener("click", async function () {
                const Input = document.getElementById("messageInput");
                if (!Input) return;

                const messageInput = Input.value.trim();
                const receiver = Input.getAttribute("data-created-by");
                const bookingId = Input.getAttribute("data-booking-id");

                if (!messageInput) {
                    return alert("message field is empty");
                }

                try {
                    const response = await fetch(`${BASE_URL}/api/v1/user/saveConversation`, {
                        method: "POST",
                        headers: {
                            "Content-Type": "application/json",
                        },
                        body: JSON.stringify({
                            senderId: userId,
                            receiverId: receiver,
                            bookingId,
                            message: messageInput
                        }),
                    });

                    if (!response.ok) {
                        throw new Error("Failed to send data to API");
                    }

                    await response.json();
                    alert("message sent successfully");
                    displayMessages([{
                        senderId: userId,
                        message: messageInput
                    }]);
                    Input.value = "";
                } catch (error) {
                    console.error("Error sending message:", error);
                }
            });
        }

        if (closePopupBtn && !closePopupBtn.dataset.listenerBound) {
            closePopupBtn.dataset.listenerBound = "true";
            closePopupBtn.addEventListener("click", closePopup);
        }

        if (rejectBtn && !rejectBtn.dataset.listenerBound) {
            rejectBtn.dataset.listenerBound = "true";
            rejectBtn.addEventListener("click", async function () {
                const messageInput = document.getElementById("messageInput");
                if (!messageInput) return;

                const bookingId = messageInput.getAttribute("data-booking-id");
                if (bookingId) {
                    await rejectBooking(bookingId);
                }
            });
        }

        // Select All Checkbox
        const selectAllCheckbox = document.getElementById("selectAllCases");
        if (selectAllCheckbox && !selectAllCheckbox.dataset.listenerBound) {
            selectAllCheckbox.dataset.listenerBound = "true";
            selectAllCheckbox.addEventListener("change", function () {
                const checkboxes = document.querySelectorAll("#tbody .case-checkbox:not(:disabled)");
                checkboxes.forEach(cb => {
                    cb.checked = selectAllCheckbox.checked;
                });
                updateCasesSelectionState();
            });
        }

        // Download Selected Cases Button
        const downloadSelectedBtn = document.getElementById("downloadSelectedCases");
        if (downloadSelectedBtn && !downloadSelectedBtn.dataset.listenerBound) {
            downloadSelectedBtn.dataset.listenerBound = "true";
            downloadSelectedBtn.addEventListener("click", downloadSelectedReports);
        }

        // Merge Selected Cases Button
        const mergeSelectedBtn = document.getElementById("mergeSelectedCases");
        if (mergeSelectedBtn && !mergeSelectedBtn.dataset.listenerBound) {
            mergeSelectedBtn.dataset.listenerBound = "true";
            mergeSelectedBtn.addEventListener("click", mergeSelectedReports);
        }

        // Letterhead Format Toggle
        const letterheadSeg = document.getElementById("allcases-letterhead-seg");
        if (letterheadSeg && !letterheadSeg.dataset.listenerBound) {
            letterheadSeg.dataset.listenerBound = "true";
            syncLetterheadUI(getLetterheadPreference());
            letterheadSeg.addEventListener("click", function (e) {
                const btn = e.target.closest(".seg-option");
                if (!btn) return;
                const value = btn.getAttribute("data-value");
                setLetterheadPreference(value);
            });
        }

        // Print Barcodes Trigger
        const printBarcodesBtn = document.getElementById("printCasesBarcodesBtn");
        if (printBarcodesBtn && !printBarcodesBtn.dataset.listenerBound) {
            printBarcodesBtn.dataset.listenerBound = "true";
            printBarcodesBtn.addEventListener("click", openBulkPrintBarcodesFromToolbar);
        }

        // Excel Export Trigger & Modal Event Listeners
        const exportExcelBtn = document.getElementById("exportCasesExcelBtn");
        if (exportExcelBtn && !exportExcelBtn.dataset.listenerBound) {
            exportExcelBtn.dataset.listenerBound = "true";
            exportExcelBtn.addEventListener("click", openExcelExportModal);
        }

        const excelCloseBtn = document.getElementById("excelModalCloseBtn");
        if (excelCloseBtn && !excelCloseBtn.dataset.listenerBound) {
            excelCloseBtn.dataset.listenerBound = "true";
            excelCloseBtn.addEventListener("click", closeExcelExportModal);
        }

        const excelCancelBtn = document.getElementById("excelModalCancelBtn");
        if (excelCancelBtn && !excelCancelBtn.dataset.listenerBound) {
            excelCancelBtn.dataset.listenerBound = "true";
            excelCancelBtn.addEventListener("click", closeExcelExportModal);
        }

        const excelModal = document.getElementById("excelExportModal");
        if (excelModal && !excelModal.dataset.listenerBound) {
            excelModal.dataset.listenerBound = "true";
            excelModal.addEventListener("click", (e) => {
                if (e.target === excelModal) {
                    closeExcelExportModal();
                }
            });
        }

        // Preset Chips in Excel Modal
        const presetChips = document.querySelectorAll("#excelDatePresets .excel-preset-chip");
        presetChips.forEach(chip => {
            if (chip.dataset.listenerBound) return;
            chip.dataset.listenerBound = "true";
            chip.addEventListener("click", () => {
                presetChips.forEach(c => c.classList.remove("active"));
                chip.classList.add("active");
                const preset = chip.getAttribute("data-preset");
                if (preset !== "custom") {
                    const range = getPresetDateRange(preset);
                    const sInput = document.getElementById("excelStartDate");
                    const eInput = document.getElementById("excelEndDate");
                    if (sInput) sInput.value = range.start;
                    if (eInput) eInput.value = range.end;
                }
            });
        });

        // Scope & Format option cards
        const scopeCards = document.querySelectorAll(".excel-options-grid .excel-option-card");
        scopeCards.forEach(card => {
            if (card.dataset.listenerBound) return;
            card.dataset.listenerBound = "true";
            card.addEventListener("click", () => {
                const radio = card.querySelector('input[type="radio"]');
                if (radio) {
                    radio.checked = true;
                    const group = document.querySelectorAll(`input[name="${radio.name}"]`);
                    group.forEach(r => {
                        const parent = r.closest(".excel-option-card");
                        if (parent) parent.classList.toggle("active", r === radio);
                    });
                }
            });
        });

        // Submit Button in Excel Modal
        const excelSubmitBtn = document.getElementById("excelModalSubmitBtn");
        if (excelSubmitBtn && !excelSubmitBtn.dataset.listenerBound) {
            excelSubmitBtn.dataset.listenerBound = "true";
            excelSubmitBtn.addEventListener("click", executeExcelExport);
        }
    }

    setupEventListeners();
    await fetchBookings(1);
}

async function initialization() {
    const loader = document.querySelector(".loader");
    if (loader) {
        loader.style.display = "flex";
    }
    try {
        await allcases();
    } catch (error) {
        console.log(error);
    } finally {
        if (loader) {
            loader.style.display = "none";
        }
    }
}

initialization();

// ✅ REMOVED: toggleDropdown function - no longer needed
// Dropdown functionality now handled via event delegation

function clearFields() {
    const regNoEl = document.getElementById("reg-no");
    const patientNameEl = document.getElementById("patient-name");
    const genderEl = document.getElementById("gender");
    const patientPhoneEl = document.getElementById("patient-phone");
    const doctorNameEl = document.getElementById("franchisee");
    const barcodeEl = document.getElementById("barcode");
    const labNameEl = document.getElementById("lab-name");
    const statusEl = document.getElementById("status");
    const paymentFilterEl = document.getElementById("payment-filter");
    const extFilterEl = document.getElementById("external-reports-filter");
    const startDateEl = document.getElementById("start-date");
    const endDateEl = document.getElementById("end-date");

    if (regNoEl) regNoEl.value = "";
    if (patientNameEl) patientNameEl.value = "";
    if (genderEl) genderEl.value = "";
    if (patientPhoneEl) patientPhoneEl.value = "";
    if (doctorNameEl) doctorNameEl.value = "";
    if (barcodeEl) barcodeEl.value = "";
    if (labNameEl) labNameEl.value = "";
    if (statusEl) statusEl.value = "";
    if (paymentFilterEl) paymentFilterEl.value = "";
    if (extFilterEl) extFilterEl.value = "";
    if (startDateEl) startDateEl.value = "";
    if (endDateEl) endDateEl.value = "";

    const tbody = document.getElementById("tbody");
    if (tbody) {
        const rows = tbody.querySelectorAll("tr");
        rows.forEach((row) => (row.style.display = ""));
    }
}

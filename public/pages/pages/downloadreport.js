/*
 * Public report download page (opened from the report QR code and the
 * WhatsApp report link).
 *
 * The server decides whether the patient may have the report: while money is
 * due on the booking, both /ReportData-user and /get-pdf-user answer
 * HTTP 402 with { code: "PAYMENT_DUE", payment, contact } and no report data.
 * While the report is on hold for the collection centre's account (negative
 * booking wallet) they answer 402 with { code: "WALLET_NEGATIVE", contact }.
 * This page only renders those decisions.
 */
(function () {
    'use strict';

    const root = document.getElementById('dlrApp');
    if (!root || root.dataset.dlrReady) return;
    root.dataset.dlrReady = '1';

    const params = new URLSearchParams(window.location.search);
    const reportKey = (params.get('value') || '').trim();
    const tenantId = (params.get('id') || '').trim();
    // kind=rad: an X-Ray / ultrasound report (radiology module), opened with its secret key k
    const isRadiology = params.get('kind') === 'rad';
    const shareKey = (params.get('k') || '').trim();
    const radiologyUrl = (suffix = '') => `/api/v1/radiology/public/reports/${encodeURIComponent(reportKey)}${suffix}?${new URLSearchParams({ id: tenantId, k: shareKey }).toString()}`;

    const PAYMENT_DUE = 'PAYMENT_DUE';
    const WALLET_HOLD = 'WALLET_NEGATIVE';
    const $ = (name) => root.querySelector(`[data-dlr="${name}"]`);
    const downloadBtn = root.querySelector('#download-btn');

    let report = null;
    let busy = false;

    const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 2 });
    const money = (value) => inr.format(Number(value) || 0);

    const formatDate = (value) => {
        if (!value) return '';
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return '';
        return new Intl.DateTimeFormat('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }).format(date);
    };

    const titleCase = (value) => String(value || '')
        .trim()
        .replace(/\s+/g, ' ')
        .toLowerCase()
        .replace(/(^|[\s.'-])(\S)/g, (_, sep, ch) => sep + ch.toUpperCase());

    const setText = (name, value) => {
        const el = $(name);
        if (el) el.textContent = value || '';
    };

    const showState = (state) => {
        root.querySelectorAll('[data-state]').forEach((el) => {
            el.hidden = el.dataset.state !== state;
        });
    };

    const setLabName = (name) => {
        const clean = String(name || '').trim();
        setText('lab-name', clean || 'Lab report');
        if (clean) document.title = `Lab report | ${clean}`;
    };

    const setReference = (bookingId) => {
        const ref = $('ref');
        if (!ref) return;
        ref.hidden = !bookingId;
        ref.textContent = bookingId ? `Booking ID: ${bookingId}` : '';
    };

    const setStatus = (name, message, tone) => {
        const el = $(name);
        if (!el) return;
        el.textContent = message || '';
        el.classList.toggle('is-error', tone === 'error');
        el.classList.toggle('is-ok', tone === 'ok');
    };

    /* ---------- phone helpers (Indian 10-digit numbers get +91) ---------- */

    const phoneDigits = (value) => {
        let digits = String(value || '').replace(/\D/g, '');
        if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
        if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
        return digits;
    };
    const internationalPhone = (digits) => (digits.length === 10 ? `91${digits}` : digits);
    const displayPhone = (digits) => (digits.length === 10 ? `+91 ${digits.slice(0, 5)} ${digits.slice(5)}` : `+${digits}`);

    /* ---------- states ---------- */

    function showError(title, text) {
        setText('error-title', title || 'Report unavailable');
        setText('error-text', text || 'Something went wrong. Please try again in a moment.');
        showState('error');
    }

    function showReady(data) {
        report = data;
        setLabName(data?.labContact?.labName);
        setText('patient-name', titleCase(data.patientName) || 'Patient');
        const meta = [data.studyName, data.year, titleCase(data.gender), formatDate(data.date || data.createdAt)].filter(Boolean);
        setText('patient-meta', meta.join(' · '));
        setReference(data.bookingId);
        const extSummary = data?.externalAttachmentSummary;
        const extWrap = document.getElementById('dlrExtAttachWrap');
        const extChk = document.getElementById('dlrIncludeExternal');
        const extLbl = $('ext-label');
        if (!isRadiology && extWrap && extChk && Number(extSummary?.count || 0) > 0) {
            const urlPref = params.get('includeExternal');
            const defCount = Number(extSummary?.defaultCount || 0);
            const totalCount = Number(extSummary?.count || 0);
            extWrap.hidden = false;
            extWrap.style.display = 'flex';
            extChk.checked = urlPref !== null ? urlPref !== '0' : defCount > 0;
            if (extLbl) {
                extLbl.textContent = `Include attached external reports (${defCount || totalCount})`;
            }
        } else if (extWrap) {
            extWrap.hidden = true;
            extWrap.style.display = 'none';
        }
        setStatus('download-status', '');
        showState('ready');
    }

    function showHeld(payload) {
        report = null;
        setLabName(payload?.contact?.labName);
        setReference(payload?.booking?.bookingId);
        showError(payload?.title || 'Report on hold', payload?.message || 'Your report cannot be downloaded right now. Please contact your lab.');
    }

    function showLocked(payload) {
        report = null;
        const booking = payload?.booking || {};
        const payment = payload?.payment || {};
        const contact = payload?.contact || {};

        setLabName(contact.labName);
        setText('locked-patient', booking.patientName || 'Patient');
        setText('locked-meta', formatDate(booking.date));
        setText('amount-net', money(payment.net));
        setText('amount-paid', money(payment.paid));
        setText('amount-due', money(payment.due));

        const digits = phoneDigits(contact.phone);
        const hasPhone = digits.length >= 7;
        const contactBox = $('contact');
        contactBox.hidden = !hasPhone;
        $('no-phone-note').hidden = hasPhone;

        if (hasPhone) {
            const who = contact.name || contact.labName || 'Lab';
            setText('contact-name', who);
            const metaParts = [contact.role, contact.labName && contact.labName !== who ? contact.labName : ''];
            setText('contact-meta', metaParts.filter(Boolean).join(' · '));
            setText('contact-phone', displayPhone(digits));

            const callLink = $('call-link');
            callLink.href = `tel:+${internationalPhone(digits)}`;
            callLink.setAttribute('aria-label', `Call ${who} on ${displayPhone(digits)}`);

            const waText = [
                'Hello,',
                `I would like to pay the pending amount of ${money(payment.due)}`
                + `${booking.bookingId ? ` for booking ${booking.bookingId}` : ''}`
                + `${booking.patientName ? ` (${booking.patientName})` : ''}`
                + ' so that I can download my lab report.',
            ].join('\n');
            $('wa-link').href = `https://wa.me/${internationalPhone(digits)}?text=${encodeURIComponent(waText)}`;
        }

        setReference(booking.bookingId);
        showState('locked');
    }

    /* ---------- API ---------- */

    async function readJson(response) {
        try {
            return await response.json();
        } catch {
            return null;
        }
    }

    async function loadReport() {
        if (!reportKey || !tenantId) {
            showError('Invalid report link', 'This link is incomplete. Please scan the QR code on your report again or open the link from your message.');
            return;
        }

        showState('loading');
        if (isRadiology) {
            await loadRadiologyReport();
            return;
        }
        let response;
        try {
            response = await fetch('/api/v1/user/ReportData-user', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
                cache: 'no-store',
                body: JSON.stringify({ value1: reportKey, tenantId }),
            });
        } catch {
            showError('No connection', 'We could not reach the server. Please check your internet connection and try again.');
            return;
        }

        const data = await readJson(response);
        if (response.status === 402 && data?.code === PAYMENT_DUE) {
            showLocked(data);
            return;
        }
        if (response.status === 402 && data?.code === WALLET_HOLD) {
            showHeld(data);
            return;
        }
        if (!response.ok || !data || !data._id) {
            showError(
                'Report not found',
                'We could not find this report. It may not be ready yet, or the link may have expired. Please contact your lab.'
            );
            return;
        }
        showReady(data);
    }

    async function loadRadiologyReport() {
        let response;
        try {
            response = await fetch(radiologyUrl(), { headers: { Accept: 'application/json' }, cache: 'no-store' });
        } catch {
            showError('No connection', 'We could not reach the server. Please check your internet connection and try again.');
            return;
        }
        const data = await readJson(response);
        if (response.status === 402 && data?.code === PAYMENT_DUE) {
            showLocked(data);
            return;
        }
        if (response.status === 402 && data?.code === WALLET_HOLD) {
            showHeld(data);
            return;
        }
        if (!response.ok || !data?.data) {
            showError('Report not found', 'We could not find this report. It may not be ready yet, or the link may have expired. Please contact your lab.');
            return;
        }
        const d = data.data;
        showReady({
            _id: reportKey,
            bookingId: d.bookingId,
            patientName: d.patientName,
            studyName: d.amended ? `${d.studyName} (amended)` : d.studyName,
            year: d.age,
            gender: d.gender,
            date: d.signedAt,
            labContact: { labName: d.labName },
        });
    }

    async function downloadRadiologyReport() {
        const response = await fetch(radiologyUrl('/pdf') + '&download=1', { headers: { Accept: 'application/pdf' }, cache: 'no-store' });
        const type = response.headers.get('content-type') || '';
        if (response.status === 402 || type.includes('application/json')) {
            const data = await readJson(response);
            if (data?.code === PAYMENT_DUE) return showLocked(data) || 'stop';
            if (data?.code === WALLET_HOLD) return showHeld(data) || 'stop';
            throw new Error(data?.message || 'PDF generation failed');
        }
        if (!response.ok) throw new Error('PDF generation failed');
        return response.blob();
    }

    async function downloadReport() {
        if (busy || !report?._id) return;
        busy = true;
        downloadBtn.disabled = true;
        setText('download-label', 'Preparing PDF…');
        setStatus('download-status', 'This can take a few seconds.');

        try {
            if (isRadiology) {
                const blob = await downloadRadiologyReport();
                if (blob === 'stop') return;
                saveBlob(blob, `${String(report.patientName || 'Report').replace(/[^\w .()-]+/g, '_').trim() || 'Report'} - ${String(report.studyName || 'Radiology').replace(/[^\w .()-]+/g, '_').trim()}.pdf`);
                setStatus('download-status', 'Your report has been downloaded.', 'ok');
                return;
            }
            const response = await fetch('/api/v1/user/get-pdf-user', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Accept: 'application/pdf' },
                cache: 'no-store',
                // Same print options the page has always sent (null = lab's saved setting).
                body: JSON.stringify({
                    value1: report._id,
                    labinchargesign: null,
                    checkBox: false,
                    labinchargeinfo: '',
                    backgroundImageUrl: null,
                    headermargin: null,
                    footermargin: null,
                    marginRight: null,
                    marginLeft: null,
                    labinchargesignurl: null,
                    selectedFontSize: null,
                    RowSpacing: null,
                    HighLow: null,
                    HLinred: null,
                    BoldRow: null,
                    showInvest: null,
                    DownloadPdf: false,
                    pdfFormat: report.pdfFormat,
                    layerOne: report.layerOne,
                    includeExternal: (() => {
                        const wrap = document.getElementById('dlrExtAttachWrap');
                        const chk = document.getElementById('dlrIncludeExternal');
                        if (wrap && !wrap.hidden && chk) return Boolean(chk.checked);
                        const urlPref = params.get('includeExternal');
                        return urlPref !== null ? urlPref !== '0' : true;
                    })(),
                }),
            });

            const type = response.headers.get('content-type') || '';
            if (response.status === 402 || type.includes('application/json')) {
                const data = await readJson(response);
                if (data?.code === PAYMENT_DUE) {
                    showLocked(data);
                    return;
                }
                if (data?.code === WALLET_HOLD) {
                    showHeld(data);
                    return;
                }
                throw new Error(data?.message || 'PDF generation failed');
            }
            if (!response.ok) throw new Error('PDF generation failed');

            const blob = await response.blob();
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            const safeName = String(report.patientName || 'Lab report').replace(/[^\w .()-]+/g, '_').trim() || 'Lab report';
            link.href = url;
            link.download = `${safeName}.pdf`;
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(url), 30000);
            setStatus('download-status', 'Your report has been downloaded.', 'ok');
        } catch (error) {
            console.error('Report download failed:', error);
            setStatus('download-status', 'The report could not be downloaded. Please try again.', 'error');
        } finally {
            busy = false;
            downloadBtn.disabled = false;
            setText('download-label', 'Download report');
        }
    }

    function saveBlob(blob, fileName) {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = fileName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
    }

    async function recheckPayment() {
        const button = $('recheck');
        button.disabled = true;
        setStatus('recheck-status', 'Checking payment status…');
        try {
            await loadReport();
            if (!root.querySelector('[data-state="locked"]').hidden) {
                setStatus('recheck-status', 'The payment has not been updated yet. Please try again after the lab records it.', 'error');
            }
        } finally {
            button.disabled = false;
        }
    }

    downloadBtn.addEventListener('click', downloadReport);
    $('recheck').addEventListener('click', recheckPayment);
    $('retry').addEventListener('click', loadReport);

    loadReport();
})();

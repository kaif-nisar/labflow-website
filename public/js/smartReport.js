/**
 * Smart Report: the dialog that downloads the patient-friendly PDF, shared by all portals.
 *   LabFlowSmartReport.open(bookingId, trigger, { note }) -> All Cases and the report format pages (admin portal)
 *   LabFlowSmartReport.button(bookingId) -> button HTML for a franchise report list row
 * Loaded by the pages that use it, on first use.
 */
(function (global) {
    'use strict';
    if (global.LabFlowSmartReport) return;

    var LETTERHEAD_KEY = 'allReportsLetterheadPreference';
    var root = null;
    var opener = null;
    var openToken = 0;

    function baseUrl() {
        try { if (typeof BASE_URL === 'string' && BASE_URL) return BASE_URL; } catch (e) { /* not declared */ }
        return global.BASE_URL || global.location.origin;
    }

    function esc(value) {
        return String(value === null || value === undefined ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function fmtDate(value) {
        var date = new Date(value);
        return isNaN(date.getTime()) ? '' : date.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
    }

    function preferredLetterhead() {
        try { return localStorage.getItem(LETTERHEAD_KEY) === 'with' ? 'with' : 'without'; } catch (e) { return 'without'; }
    }

    function addStyles() {
        if (document.getElementById('sr-style')) return;
        var style = document.createElement('style');
        style.id = 'sr-style';
        style.textContent =
            '.sr-btn{display:inline-flex;align-items:center;gap:4px;margin-top:4px;padding:3px 8px;border-radius:6px;background:#ecfdf5;color:#065f46;border:1px solid #a7f3d0;font-size:11px;font-weight:600;line-height:1.2;cursor:pointer;white-space:nowrap}' +
            '.sr-btn:hover,.sr-btn:focus-visible{background:#065f46;color:#fff}' +
            'tr[data-radiology-only="1"] .sr-btn{display:none}' +
            '.sr-overlay{position:fixed;inset:0;z-index:99995;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:16px}' +
            '.sr-box{background:#fff;color:#0f172a;border-radius:10px;width:100%;max-width:520px;max-height:90vh;overflow:auto;padding:20px;font-size:14px;text-align:left}' +
            '.sr-box h3{margin:0 0 2px;font-size:18px;font-weight:700}.sr-box p{margin:0 0 12px;color:#475569;font-size:13px}' +
            '.sr-box fieldset{border:1px solid #e2e8f0;border-radius:8px;padding:10px 12px;margin:0 0 14px}.sr-box legend{font-weight:600;font-size:13px;padding:0 4px}' +
            '.sr-list{max-height:210px;overflow:auto}.sr-list label{display:flex;gap:8px;align-items:center;padding:6px 0;font-size:13px;cursor:pointer}' +
            '.sr-tag{background:#dcfce7;color:#166534;border-radius:99px;padding:1px 7px;font-size:11px}' +
            '.sr-box select{width:100%;padding:8px;border:1px solid #cbd5e1;border-radius:6px;margin:4px 0 14px;background:#fff}' +
            '.sr-error{color:#b91c1c;font-size:13px;margin-bottom:12px}.sr-actions{display:flex;justify-content:flex-end;gap:8px}' +
            '.sr-actions button{padding:9px 14px;border-radius:6px;border:1px solid #cbd5e1;background:#fff;font-weight:600;cursor:pointer}' +
            '.sr-actions .sr-go{background:#065f46;border-color:#065f46;color:#fff}.sr-actions button:disabled{opacity:.6;cursor:default}';
        document.head.appendChild(style);
    }

    function close() {
        openToken += 1;
        if (root) root.remove();
        root = null;
        if (opener && document.contains(opener)) opener.focus();
        opener = null;
    }

    function showError(message) {
        var node = root && root.querySelector('.sr-error');
        if (node) node.textContent = message || '';
    }

    async function readError(response) {
        var body = await response.json().catch(function () { return null; });
        // Negative booking wallet: the portals explain it with their own notice.
        if (body && body.code === 'WALLET_NEGATIVE' && global.LabFlowReportHold) {
            close();
            global.LabFlowReportHold.show(body);
        }
        return (body && body.message) || 'Something went wrong. Please try again.';
    }

    function renderForm(data, note) {
        var history = data.history || [];
        var preselected = 0;
        var rows = history.map(function (item) {
            var checked = item.phoneMatch && preselected < data.maxHistory;
            if (checked) preselected += 1;
            return '<label><input type="checkbox" name="sr-history" value="' + esc(item.bookingId) + '"' + (checked ? ' checked' : '') + '>' +
                '<span>' + esc(fmtDate(item.date)) + ' &middot; ' + esc(item.bookingId) + ' &middot; ' + esc(item.age || 'Age not saved') + '</span>' +
                (item.phoneMatch ? '<span class="sr-tag">Phone matches</span>' : '') + '</label>';
        }).join('');

        root.querySelector('.sr-content').innerHTML =
            '<p>' + esc(data.patientName) + ' &middot; ' + esc([data.age, data.gender].filter(Boolean).join(', ')) + ' &middot; ' + esc(data.bookingId) + '</p>' +
            (note ? '<p>' + esc(note) + '</p>' : '') +
            '<fieldset><legend>Compare with earlier reports</legend>' +
            (history.length
                ? '<p>These bookings have the same name and gender. Tick only those you are sure belong to this patient (up to ' + data.maxHistory + ').</p><div class="sr-list">' + rows + '</div>'
                : '<p style="margin:0">No earlier report was found under this name.</p>') +
            '</fieldset>' +
            '<label for="sr-letterhead" style="font-weight:600;font-size:13px">Letterhead</label>' +
            '<select id="sr-letterhead"><option value="without">Without letterhead</option><option value="with">With letterhead</option></select>';
        root.querySelector('#sr-letterhead').value = preferredLetterhead();
        root.querySelector('.sr-go').disabled = false;
    }

    async function open(bookingId, trigger, options) {
        close();
        addStyles();
        opener = trigger || null;
        var token = ++openToken;
        root = document.createElement('div');
        root.className = 'sr-overlay';
        root.setAttribute('data-portal-ui', 'native');
        root.innerHTML = '<div class="sr-box" role="dialog" aria-modal="true" aria-labelledby="sr-title">' +
            '<h3 id="sr-title">Smart Report</h3><div class="sr-content"><p>Loading&hellip;</p></div>' +
            '<div class="sr-error" role="alert"></div><div class="sr-actions">' +
            '<button type="button" class="sr-cancel">Cancel</button><button type="button" class="sr-go" disabled>Download PDF</button></div></div>';
        document.body.appendChild(root);
        root.querySelector('.sr-cancel').focus();
        root.querySelector('.sr-cancel').addEventListener('click', close);
        root.addEventListener('mousedown', function (event) { if (event.target === root) close(); });
        root.querySelector('.sr-go').addEventListener('click', function () { download(bookingId, token); });

        try {
            var response = await fetch(baseUrl() + '/api/v1/smart-report/options?bookingId=' + encodeURIComponent(bookingId), { credentials: 'include' });
            var message = response.ok ? '' : await readError(response);
            var body = response.ok ? await response.json() : null;
            if (token !== openToken) return;
            if (!body) {
                root.querySelector('.sr-content').innerHTML = '';
                showError(message);
                return;
            }
            renderForm(body.data, options && options.note);
        } catch (error) {
            if (token === openToken) showError('Could not reach the server. Please try again.');
        }
    }

    async function download(bookingId, token) {
        var chosen = Array.from(root.querySelectorAll('input[name="sr-history"]:checked')).map(function (input) { return input.value; });
        var button = root.querySelector('.sr-go');
        showError('');
        button.disabled = true;
        button.textContent = 'Preparing…';
        try {
            var response = await fetch(baseUrl() + '/api/v1/smart-report/pdf', {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    bookingId: bookingId,
                    withLetterhead: root.querySelector('#sr-letterhead').value === 'with',
                    historyBookingIds: chosen
                })
            });
            if (!response.ok) throw new Error(await readError(response));
            var url = URL.createObjectURL(await response.blob());
            if (token !== openToken) { URL.revokeObjectURL(url); return; }
            var link = document.createElement('a');
            link.href = url;
            link.download = 'Smart_Report_' + String(bookingId).replace(/[^\w-]+/g, '_') + '.pdf';
            document.body.appendChild(link);
            link.click();
            link.remove();
            setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
            close();
        } catch (error) {
            if (token !== openToken) return;
            showError(error.message || 'Could not create the Smart Report.');
            button.disabled = false;
            button.textContent = 'Download PDF';
        }
    }

    // Capture phase: list rows have their own click handlers.
    document.addEventListener('click', function (event) {
        var trigger = event.target.closest && event.target.closest('[data-smart-report]');
        if (!trigger) return;
        event.preventDefault();
        event.stopPropagation();
        open(trigger.getAttribute('data-smart-report'), trigger);
    }, true);
    document.addEventListener('keydown', function (event) {
        if (root && event.key === 'Escape') close();
    });

    addStyles();
    global.LabFlowSmartReport = {
        open: open,
        close: close,
        button: function (bookingId) {
            if (!bookingId) return '';
            return '<button type="button" class="sr-btn" data-smart-report="' + esc(bookingId) + '" title="Download the easy-to-read report for the patient">' +
                '<i class="fa-solid fa-chart-column" aria-hidden="true"></i> Smart Report</button>';
        }
    };
})(window);

/*
 * Monthly targets (Assign Target page) — admin, super franchisee and franchisee portals.
 *
 * One month at a time. The list shows the accounts directly below the level
 * you are looking at; a row's "achieved" is the business of that account and
 * of every account under it, so a super franchisee is measured on its whole
 * network. You set targets only for the accounts directly below you, for this
 * month or a later one; other levels and past months are read-only. The server
 * decides all of this (POST /api/v1/target/overview) — this file only draws it.
 *
 * The portals run this file again on every visit, so it keeps everything
 * inside one function and looks up elements inside its own page root.
 */
(function () {
    'use strict';

    var pageRoots = document.querySelectorAll('.tg-app:not([data-tg-ready])');
    var root = pageRoots[pageRoots.length - 1];
    if (!root) return;
    root.setAttribute('data-tg-ready', '1');

    var API = (typeof BASE_URL !== 'undefined' && BASE_URL ? BASE_URL : window.location.origin) + '/api/v1/target';
    var MONTHS_BACK = 24;

    var el = {};
    root.querySelectorAll('[data-tg]').forEach(function (node) { el[node.getAttribute('data-tg')] = node; });

    var state = {
        month: '',            // YYYY-MM shown
        currentMonth: istMonth(),
        maxMonth: shiftMonth(istMonth(), 12),
        parentId: '',         // network level being viewed ('' = yours)
        data: null,
        query: '',
        editing: null,        // row open in the dialog
        busy: false,
        requestId: 0
    };

    /* ---------------- helpers ---------------- */

    function istMonth() {
        return new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 7);
    }

    function shiftMonth(month, delta) {
        var parts = month.split('-').map(Number);
        return new Date(Date.UTC(parts[0], parts[1] - 1 + delta, 1)).toISOString().slice(0, 7);
    }

    function monthName(month) {
        var parts = month.split('-').map(Number);
        return new Date(Date.UTC(parts[0], parts[1] - 1, 1))
            .toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    }

    var rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 });
    function money(value) { return rupees.format(Math.round(Number(value) || 0)); }

    function pct(value) {
        if (value === null || value === undefined) return '—';
        var n = Number(value) || 0;
        return (n >= 100 || n === 0 ? Math.floor(n) : n.toFixed(1).replace(/\.0$/, '')) + '%';
    }

    function esc(value) {
        return String(value == null ? '' : value)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    // The API escapes "<" in saved text (xss-clean); show what was typed.
    function plainText(value) {
        return String(value == null ? '' : value).replace(/&lt;/g, '<').replace(/&gt;/g, '>');
    }

    function shortDate(value) {
        if (!value) return '';
        var d = new Date(value);
        return isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
    }

    var STATUS = {
        met: 'Target met',
        onTrack: 'On track',
        behind: 'Behind',
        missed: 'Missed',
        upcoming: 'Upcoming',
        none: 'No target'
    };

    function statusChip(row) {
        var title = '';
        if (row.status === 'onTrack' || row.status === 'behind') {
            title = 'Expected by today: ' + money(row.expectedByNow) + ' · ' + money(row.remaining) + ' to go';
        } else if (row.status === 'missed') {
            title = 'Short by ' + money(row.remaining);
        }
        return '<span class="tg-status is-' + esc(row.status) + '"' + (title ? ' title="' + esc(title) + '"' : '') + '>' +
            esc(STATUS[row.status] || row.status) + '</span>';
    }

    function progressBar(row) {
        if (!(row.target > 0)) return '<span class="tg-dash">—</span>';
        var width = Math.max(0, Math.min(100, Number(row.percent) || 0));
        return '<div class="tg-progress">' +
            '<div class="tg-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + Math.round(width) + '">' +
            '<div class="tg-bar-fill is-' + esc(row.status) + '" style="width:' + width + '%"></div></div>' +
            '<span class="tg-pct">' + pct(row.percent) + '</span></div>';
    }

    async function api(path, body) {
        var response = await fetch(API + path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body || {})
        });
        var data = null;
        try { data = await response.json(); } catch (e) { data = null; }
        if (!response.ok || !data || data.success === false) {
            var error = new Error((data && data.message) || 'Something went wrong. Please try again.');
            error.status = response.status;
            throw error;
        }
        return data.data;
    }

    var toastTimer = null;
    function toast(message) {
        el.toast.textContent = message;
        el.toast.classList.add('is-visible');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(function () { el.toast.classList.remove('is-visible'); }, 2600);
    }

    /* ---------------- loading ---------------- */

    async function load() {
        var requestId = ++state.requestId;
        el.rows.classList.add('is-loading');
        try {
            var data = await api('/overview', { month: state.month || undefined, parentId: state.parentId || undefined });
            if (requestId !== state.requestId) return;
            state.data = data;
            state.month = data.month;
            state.currentMonth = data.currentMonth;
            state.maxMonth = data.maxMonth;
            el.alert.hidden = true;
            render();
        } catch (error) {
            if (requestId !== state.requestId) return;
            el.alertText.textContent = error.message;
            el.alert.hidden = false;
            if (!state.data) renderMonth();
        } finally {
            if (requestId === state.requestId) el.rows.classList.remove('is-loading');
        }
    }

    function goToMonth(month) {
        if (!month || month === state.month) return;
        state.month = month;
        renderMonth();
        load();
    }

    function goToLevel(parentId) {
        state.parentId = parentId || '';
        state.query = '';
        el.search.value = '';
        load();
    }

    /* ---------------- rendering ---------------- */

    function render() {
        renderMonth();
        renderCrumbs();
        renderFocus();
        renderStats();
        renderList();
    }

    function renderMonth() {
        var month = state.month || state.currentMonth;
        el.monthLabel.textContent = monthName(month);
        el.prev.disabled = month <= shiftMonth(state.currentMonth, -MONTHS_BACK);
        el.next.disabled = month >= state.maxMonth;
        el.today.hidden = month === state.currentMonth;
    }

    function renderCrumbs() {
        var trail = state.data.trail || [];
        if (!trail.length) {
            el.crumbs.hidden = true;
            el.crumbs.innerHTML = '';
            return;
        }
        var parts = ['<button type="button" class="tg-crumb" data-level="">' + (state.data.isLab ? 'All accounts' : 'Your accounts') + '</button>'];
        trail.forEach(function (step, index) {
            parts.push('<span aria-hidden="true">›</span>');
            parts.push(index === trail.length - 1
                ? '<span class="tg-crumb-current">' + esc(step.name) + '</span>'
                : '<button type="button" class="tg-crumb" data-level="' + esc(step._id) + '">' + esc(step.name) + '</button>');
        });
        el.crumbs.innerHTML = parts.join(' ');
        el.crumbs.hidden = false;
    }

    function renderFocus() {
        var data = state.data;
        var focus = data.focus;
        if (!focus) {
            el.focus.hidden = true;
            return;
        }
        var mine = data.ownLevel;
        var label = (mine ? 'Your target' : esc(focus.name) + '’s target') + ' · ' + esc(monthName(data.month));
        var html = '<div class="tg-focus-top"><div><div class="tg-focus-label">' + label + '</div>';

        if (focus.target > 0) {
            html += '<div class="tg-focus-value">' + money(focus.achieved) + ' <span>of ' + money(focus.target) + '</span></div></div>' +
                statusChip(focus) + '</div>' + progressBar(focus);
            var foot = [];
            if (focus.status === 'onTrack' || focus.status === 'behind') foot.push(money(focus.remaining) + ' to go');
            if (focus.status === 'missed') foot.push('Short by ' + money(focus.remaining));
            if (focus.setBy) foot.push('Set by ' + esc(focus.setBy));
            if (focus.remarks) foot.push('“' + esc(plainText(focus.remarks)) + '”');
            if (foot.length) html += '<div class="tg-focus-foot">' + foot.join(' · ') + '</div>';
        } else {
            html += '<div class="tg-focus-value">No target <span>' +
                (mine ? 'has been set for you this month' : 'set for this month') + '</span></div></div></div>' +
                '<div class="tg-focus-foot">Business this month: ' + money(focus.achieved) + '</div>';
        }
        el.focus.innerHTML = html;
        el.focus.hidden = false;
    }

    function renderStats() {
        var s = state.data.summary;
        var hasTargets = s.withTarget > 0;
        var stats = [
            {
                label: 'Total target',
                value: hasTargets ? money(s.totalTarget) : '—',
                note: s.withTarget + ' of ' + s.accounts + ' account' + (s.accounts === 1 ? '' : 's') + ' have a target'
            },
            {
                label: 'Achieved',
                value: hasTargets ? money(s.achievedOnTarget) : '—',
                note: s.totalBusiness > s.achievedOnTarget
                    ? money(s.totalBusiness - s.achievedOnTarget) + ' more from accounts without a target'
                    : 'By accounts with a target'
            },
            {
                label: 'Progress',
                value: hasTargets ? pct(s.percent) : '—',
                note: 'Of the total target'
            },
            {
                label: 'Targets met',
                value: hasTargets ? s.met + ' / ' + s.withTarget : '—',
                note: 'Accounts that reached their target'
            }
        ];
        el.stats.innerHTML = stats.map(function (stat) {
            return '<div class="tg-stat"><div class="tg-stat-label">' + stat.label + '</div>' +
                '<div class="tg-stat-value">' + stat.value + '</div>' +
                '<div class="tg-stat-note">' + esc(stat.note) + '</div></div>';
        }).join('');
    }

    function listNote(data) {
        if (!data.ownLevel) {
            return 'You are viewing ' + (data.view ? data.view.name + '’s' : 'another') +
                ' network. Targets here are set by ' + (data.view ? data.view.name : 'that account') + '.';
        }
        if (data.month < data.currentMonth) return monthName(data.month) + ' is over. Its targets are kept as a record and can’t be changed.';
        if (!data.canChangeTargets) return 'You can view targets. Changing them needs the payments permission on your staff account.';
        if (data.month > data.currentMonth) return 'Planning ahead: targets set now apply from ' + monthName(data.month) + '.';
        return '';
    }

    function renderList() {
        var data = state.data;
        var title = data.ownLevel
            ? (data.isLab ? 'Franchise accounts' : 'Accounts below you')
            : 'Accounts under ' + (data.view ? data.view.name : '');
        el.listTitle.innerHTML = esc(title) + '<span>' + data.rows.length + '</span>';

        var note = listNote(data);
        el.note.textContent = note;
        el.note.hidden = !note;

        el.list.classList.toggle('is-readonly', !data.canEdit);
        el.search.hidden = data.rows.length <= 6;

        var query = state.query.trim().toLowerCase();
        var rows = query
            ? data.rows.filter(function (row) {
                return (row.name + ' ' + row.username).toLowerCase().indexOf(query) !== -1;
            })
            : data.rows;

        el.rowHead.hidden = !rows.length;
        el.rows.innerHTML = rows.map(function (row) { return rowHtml(row, data); }).join('');

        if (!data.rows.length) {
            el.empty.innerHTML = data.ownLevel
                ? '<strong>No accounts below you yet</strong>' +
                  (data.isLab ? 'Add a franchise from Franchisee → Add Franchisee, then set its target here.' : 'When accounts are added under you, you can set their targets here.')
                : '<strong>No accounts under ' + esc(data.view ? data.view.name : 'this account') + '</strong>';
            el.empty.hidden = false;
        } else if (!rows.length) {
            el.empty.innerHTML = '<strong>No match</strong>No account matches “' + esc(state.query.trim()) + '”.';
            el.empty.hidden = false;
        } else {
            el.empty.hidden = true;
        }
    }

    function rowHtml(row, data) {
        var meta = ['<span>' + esc(row.roleLabel) + '</span>'];
        if (row.username && row.username !== row.name) meta.push('<span>@' + esc(row.username) + '</span>');
        if (!row.isActive) meta.push('<span class="tg-tag">Inactive</span>');
        if (row.accountsBelow > 0) {
            meta.push('<button type="button" class="tg-drill" data-level="' + esc(row._id) + '">' +
                row.accountsBelow + ' account' + (row.accountsBelow === 1 ? '' : 's') + ' under it ›</button>');
        }

        var achievedNote = row.accountsBelow > 0 && row.achieved > row.ownAchieved
            ? '<span class="tg-sub-num" title="Bookings made by this account itself">own ' + money(row.ownAchieved) + '</span>'
            : '';
        var noteTitle = row.target > 0 && row.remarks ? ' title="Note: ' + esc(plainText(row.remarks)) + '"' : '';

        var action = '';
        if (data.canEdit) {
            action = row.target > 0
                ? '<button type="button" class="tg-btn tg-btn-quiet" data-edit="' + esc(row._id) + '">Edit</button>'
                : '<button type="button" class="tg-btn" data-edit="' + esc(row._id) + '">Set target</button>';
        }

        return '<div class="tg-row" role="row">' +
            '<div class="tg-c-name" role="cell"><div class="tg-name">' + esc(row.name) + '</div>' +
            '<div class="tg-meta">' + meta.join('') + '</div></div>' +
            '<div class="tg-c-target tg-num" role="cell" data-label="Target"' + noteTitle + '>' +
            (row.target > 0 ? money(row.target) : '<span class="tg-dash">—</span>') + '</div>' +
            '<div class="tg-c-achieved tg-num" role="cell" data-label="Achieved">' + money(row.achieved) + achievedNote + '</div>' +
            '<div class="tg-c-progress' + (row.target > 0 ? '' : ' is-empty') + '" role="cell">' + progressBar(row) + '</div>' +
            '<div class="tg-c-status" role="cell">' + statusChip(row) + '</div>' +
            '<div class="tg-c-action" role="cell">' + action + '</div>' +
            '</div>';
    }

    /* ---------------- set / edit / remove ---------------- */

    function findRow(id) {
        var rows = (state.data && state.data.rows) || [];
        for (var i = 0; i < rows.length; i += 1) if (rows[i]._id === id) return rows[i];
        return null;
    }

    function openDialog(row) {
        state.editing = row;
        var hasTarget = row.target > 0;
        el.dialogTitle.textContent = hasTarget ? 'Edit target' : 'Set target';
        el.dialogSub.textContent = row.name + ' · ' + monthName(state.data.month);
        el.amount.value = hasTarget ? String(row.target) : '';
        el.remarks.value = hasTarget ? plainText(row.remarks) : '';
        el.remove.hidden = !hasTarget;
        el.formError.hidden = true;

        var hints = [];
        var last = row.lastMonth || {};
        if (last.target > 0 || last.achieved > 0) {
            hints.push('Last month: ' + (last.target > 0 ? money(last.target) + ' target, ' : 'no target, ') + money(last.achieved) + ' achieved.');
        }
        if (row.achieved > 0 && state.data.month === state.data.currentMonth) {
            hints.push('So far this month: ' + money(row.achieved) + '.');
        }
        var hint = hints.map(esc).join(' ');
        if (!hasTarget && last.target > 0) {
            hint += ' <button type="button" class="tg-drill" data-use-amount="' + esc(last.target) + '">Use ' + esc(money(last.target)) + '</button>';
        }
        el.hint.innerHTML = hint;
        el.hint.hidden = !hint;

        setBusy(false);
        if (typeof el.dialog.showModal === 'function') el.dialog.showModal();
        else el.dialog.setAttribute('open', '');
        el.amount.focus();
        el.amount.select();
    }

    function closeDialog() {
        state.editing = null;
        if (el.dialog.open) {
            if (typeof el.dialog.close === 'function') el.dialog.close();
            else el.dialog.removeAttribute('open');
        }
    }

    function setBusy(busy) {
        state.busy = busy;
        el.save.disabled = busy;
        el.remove.disabled = busy;
        el.cancel.disabled = busy;
        el.save.textContent = busy ? 'Saving…' : 'Save target';
    }

    function showFormError(message) {
        el.formError.textContent = message;
        el.formError.hidden = false;
    }

    async function saveTarget(event) {
        event.preventDefault();
        var row = state.editing;
        if (!row || state.busy) return;

        var amount = Number(el.amount.value);
        if (!el.amount.value.trim() || !isFinite(amount) || amount <= 0) {
            showFormError('Enter a target amount greater than 0.');
            el.amount.focus();
            return;
        }
        if (amount > 1000000000) {
            showFormError('That amount is too large.');
            el.amount.focus();
            return;
        }

        setBusy(true);
        el.formError.hidden = true;
        try {
            await api('/assign-target', {
                franchiseeId: row._id,
                month: state.data.month,
                amount: Math.round(amount * 100) / 100,
                remarks: el.remarks.value.trim()
            });
            closeDialog();
            toast('Target saved for ' + row.name);
            await load();
        } catch (error) {
            showFormError(error.message);
        } finally {
            setBusy(false);
        }
    }

    async function removeTarget() {
        var row = state.editing;
        if (!row || state.busy) return;
        if (!window.confirm('Remove the ' + monthName(state.data.month) + ' target of ' + row.name + '? Its bookings stay counted.')) return;

        setBusy(true);
        el.formError.hidden = true;
        try {
            await api('/remove-target', { franchiseeId: row._id, month: state.data.month });
            closeDialog();
            toast('Target removed for ' + row.name);
            await load();
        } catch (error) {
            showFormError(error.message);
        } finally {
            setBusy(false);
        }
    }

    /* ---------------- events ---------------- */

    el.prev.addEventListener('click', function () { goToMonth(shiftMonth(state.month || state.currentMonth, -1)); });
    el.next.addEventListener('click', function () { goToMonth(shiftMonth(state.month || state.currentMonth, 1)); });
    el.today.addEventListener('click', function () { goToMonth(state.currentMonth); });
    el.retry.addEventListener('click', load);

    el.search.addEventListener('input', function () {
        state.query = el.search.value;
        if (state.data) renderList();
    });

    root.addEventListener('click', function (event) {
        var target = event.target;
        if (!(target instanceof Element)) return;

        var level = target.closest('[data-level]');
        if (level && root.contains(level)) {
            goToLevel(level.getAttribute('data-level'));
            return;
        }
        var edit = target.closest('[data-edit]');
        if (edit) {
            var row = findRow(edit.getAttribute('data-edit'));
            if (row) openDialog(row);
            return;
        }
        var use = target.closest('[data-use-amount]');
        if (use) {
            el.amount.value = use.getAttribute('data-use-amount');
            el.amount.focus();
        }
    });

    el.form.addEventListener('submit', saveTarget);
    el.cancel.addEventListener('click', closeDialog);
    el.remove.addEventListener('click', removeTarget);
    el.dialog.addEventListener('cancel', function (event) {
        if (state.busy) event.preventDefault();
        else state.editing = null;
    });
    // A click on the dimmed backdrop (outside the form) closes the dialog.
    el.dialog.addEventListener('click', function (event) {
        if (event.target === el.dialog && !state.busy) closeDialog();
    });

    /* ---------------- start ---------------- */

    renderMonth();
    // The admin portal waits for this before showing the page (it must always settle).
    window.subpageReady = load().catch(function () {});
})();

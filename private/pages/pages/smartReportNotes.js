(function () {
    'use strict';
    const list = document.getElementById('srnList');
    const status = document.getElementById('srnStatus');
    const search = document.getElementById('srnSearch');
    const addButton = document.getElementById('srnAdd');
    if (!list) return;

    const api = `${(typeof BASE_URL === 'string' && BASE_URL) || window.location.origin}/api/v1/smart-report/notes`;
    const esc = (value) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    let notes = [];

    const request = async (method, body) => {
        const response = await fetch(api, {
            method,
            credentials: 'include',
            headers: { 'Content-Type': 'application/json' },
            body: body ? JSON.stringify(body) : undefined
        });
        const data = await response.json().catch(() => null);
        if (!response.ok) throw new Error(data?.message || 'Something went wrong. Please try again.');
        return data?.data;
    };

    const noteHtml = (note, isOpen) => `
        <details data-slug="${esc(note.slug)}" ${isOpen ? 'open' : ''}>
            <summary>${esc(note.title || 'New note')}<span class="srn-tag ${note.isApproved ? 'ok' : ''}">${note.isApproved ? `Approved by ${esc(note.approvedByName)}` : 'Draft, not printed'}</span></summary>
            <form>
                <label>Test name<input name="title" maxlength="120" required value="${esc(note.title)}"></label>
                <label>Other names of this test on your reports (one per line)<textarea name="testNames" rows="2">${esc(note.testNames.filter((n) => n !== note.title).join('\n'))}</textarea></label>
                <label>What this test shows<textarea name="about" rows="2" maxlength="400">${esc(note.about)}</textarea></label>
                <label>Text when the result is low<textarea name="low" rows="2" maxlength="400">${esc(note.low)}</textarea></label>
                <label>Text when the result is high<textarea name="high" rows="2" maxlength="400">${esc(note.high)}</textarea></label>
                <div class="srn-actions">
                    <label>Approving doctor<input name="doctorName" maxlength="100" value="${esc(note.approvedByName)}"></label>
                    <button type="submit" value="draft">Save as draft</button>
                    <button type="submit" value="approve" class="primary">Approve and use</button>
                    ${note.isSaved ? '<button type="button" data-remove>Remove</button>' : ''}
                </div>
                <div class="srn-msg" role="alert"></div>
            </form>
        </details>`;

    const render = (openSlug) => {
        const term = search.value.trim().toLowerCase();
        const shown = notes.filter((n) => n.slug === openSlug || !term || [n.title, ...n.testNames].some((name) => name.toLowerCase().includes(term)));
        list.innerHTML = shown.map((n) => noteHtml(n, n.slug === openSlug)).join('') || '<p class="srn-intro">No note matches this search.</p>';
    };

    const load = async (openSlug) => {
        try {
            notes = await request('GET');
            status.textContent = '';
            render(openSlug);
        } catch (error) {
            status.className = 'srn-msg';
            status.textContent = error.message;
        }
    };

    list.addEventListener('submit', async (event) => {
        event.preventDefault();
        const form = event.target;
        const slug = form.closest('details').dataset.slug;
        const message = form.querySelector('.srn-msg');
        const buttons = form.querySelectorAll('button');
        const field = (name) => form.elements[name].value;
        buttons.forEach((button) => { button.disabled = true; });
        message.textContent = '';
        try {
            const approve = event.submitter?.value === 'approve';
            const saved = await request('POST', {
                slug: slug === 'new' ? '' : slug,
                title: field('title'),
                testNames: field('testNames').split('\n'),
                about: field('about'),
                low: field('low'),
                high: field('high'),
                doctorName: field('doctorName'),
                approve
            });
            await load();
            status.className = 'srn-msg ok';
            status.textContent = approve ? `${saved.title} is approved and will be printed.` : `${saved.title} is saved as a draft.`;
        } catch (error) {
            message.textContent = error.message;
            buttons.forEach((button) => { button.disabled = false; });
        }
    });

    list.addEventListener('click', async (event) => {
        if (!event.target.matches('[data-remove]')) return;
        const details = event.target.closest('details');
        const note = notes.find((n) => n.slug === details.dataset.slug);
        if (!note || !window.confirm(`Remove the saved note for ${note.title}?`)) return;
        try {
            await request('DELETE', { slug: note.slug });
            await load();
        } catch (error) {
            details.querySelector('.srn-msg').textContent = error.message;
        }
    });

    search.addEventListener('input', () => render());
    addButton.addEventListener('click', () => {
        notes = notes.filter((n) => n.slug !== 'new');
        notes.unshift({ slug: 'new', title: '', testNames: [], about: '', low: '', high: '', isApproved: false, approvedByName: '', isSaved: false });
        search.value = '';
        render('new');
        list.querySelector('input[name="title"]').focus();
    });

    load();
})();

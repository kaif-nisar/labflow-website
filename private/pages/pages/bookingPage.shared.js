(function () {
    const COLLECTION_BY_TYPE = {
        test: 'testSchema',
        panel: 'addPannel',
        package: 'Package',
    };

    const TYPE_BY_COLLECTION = {
        testSchema: 'test',
        addPannel: 'panel',
        Package: 'package',
    };

    const GROUP_SCOPE_LABEL = {
        common: 'Common',
        doctor: 'Doctor',
    };

    const BOOKING_CATALOG_API_MODE_KEY = '__labflowBookingCatalogApiMode';

    function getElementByIds(ids) {
        for (const id of ids) {
            const element = document.getElementById(id);
            if (element) {
                return element;
            }
        }

        return null;
    }

    function toId(value) {
        if (!value) return '';
        if (typeof value === 'string') return value;
        if (typeof value === 'object' && value._id) return toId(value._id);
        if (typeof value === 'object' && value.id) return toId(value.id);
        return String(value);
    }

    function toNumber(value) {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : 0;
    }

    function normalizeItemType(value) {
        if (!value) return null;

        const normalized = String(value).trim().toLowerCase();
        if (normalized === 'test' || normalized === 'testschema') return 'test';
        if (normalized === 'panel' || normalized === 'panels' || normalized === 'pannel' || normalized === 'addpannel') return 'panel';
        if (normalized === 'package' || normalized === 'packages') return 'package';
        return TYPE_BY_COLLECTION[value] || null;
    }

    function buildItemKey(itemType, itemId) {
        return `${normalizeItemType(itemType)}:${toId(itemId)}`;
    }

    function ensureArray(value) {
        return Array.isArray(value) ? value : [];
    }

    function getUniqueStrings(values = []) {
        return [...new Set(
            ensureArray(values)
                .map((value) => String(value || '').trim())
                .filter(Boolean)
        )];
    }

    function normalizeSampleTypeList(value) {
        if (Array.isArray(value)) {
            return getUniqueStrings(value);
        }

        const text = String(value || '').trim();
        if (!text) {
            return [];
        }

        return getUniqueStrings(text.split(','));
    }

    function dedupeRowIds(ids = []) {
        const seen = new Set();

        return ensureArray(ids).reduce((accumulator, entry) => {
            const entryId = toId(entry?.id);
            const collectionName = String(entry?.collectionName || '').trim();
            if (!entryId || !collectionName) {
                return accumulator;
            }

            const key = `${collectionName}:${entryId}`;
            if (seen.has(key)) {
                return accumulator;
            }

            seen.add(key);
            accumulator.push({
                id: entryId,
                collectionName,
            });
            return accumulator;
        }, []);
    }

    function getArrayResponse(payload) {
        if (Array.isArray(payload)) return payload;
        if (Array.isArray(payload?.message)) return payload.message;
        if (Array.isArray(payload?.data)) return payload.data;
        if (Array.isArray(payload?.items)) return payload.items;
        return [];
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function formatCurrency(value) {
        return toNumber(value).toFixed(2);
    }

    function formatDateForInput(value) {
        if (!value) return '';

        const date = new Date(value);
        if (Number.isNaN(date.getTime())) {
            return '';
        }

        return date.toISOString().split('T')[0];
    }

    function parseAgeParts(value) {
        const text = String(value || '').trim();
        if (!text) {
            return { ageValue: '', ageUnit: 'years' };
        }

        const [ageValue = '', ageUnit = 'years'] = text.split(/\s+/);
        const normalizedUnit = ageUnit.toLowerCase();

        return {
            ageValue,
            ageUnit: ['years', 'months', 'days'].includes(normalizedUnit) ? normalizedUnit : 'years',
        };
    }

    async function getResponseJson(response) {
        return response.json().catch(() => ({}));
    }

    function setReadonlyInput(input, readonly) {
        if (!input) return;

        if (readonly) {
            input.setAttribute('readonly', true);
            input.style.backgroundColor = '#3333331c';
            input.style.cursor = 'not-allowed';
        } else {
            input.removeAttribute('readonly');
            input.style.backgroundColor = 'white';
            input.style.cursor = 'text';
        }
    }

    function clearNode(node) {
        if (node) {
            node.innerHTML = '';
        }
    }

    function cloneItemsMap(map) {
        return new Map(Array.from(map.entries()).map(([key, value]) => [key, { ...value }]));
    }

    function safeJsonParse(value, fallback = null) {
        try {
            return JSON.parse(value);
        } catch (error) {
            return fallback;
        }
    }

    function getResponseMessage(payload, fallback = '') {
        if (typeof payload === 'string' && payload.trim()) {
            return payload.trim();
        }

        if (Array.isArray(payload)) {
            const listMessage = payload
                .map((entry) => (typeof entry === 'string' ? entry : entry?.message || entry?.msg || ''))
                .filter(Boolean)
                .join(', ');

            if (listMessage) {
                return listMessage;
            }
        }

        const directMessage = payload?.message;
        if (typeof directMessage === 'string' && directMessage.trim()) {
            return directMessage.trim();
        }

        if (Array.isArray(directMessage)) {
            const listMessage = directMessage
                .map((entry) => (typeof entry === 'string' ? entry : entry?.message || entry?.msg || ''))
                .filter(Boolean)
                .join(', ');

            if (listMessage) {
                return listMessage;
            }
        }

        const errorListMessage = ensureArray(payload?.errors)
            .map((entry) => (typeof entry === 'string' ? entry : entry?.message || entry?.msg || ''))
            .filter(Boolean)
            .join(', ');
        if (errorListMessage) {
            return errorListMessage;
        }

        const directError = payload?.error;
        if (typeof directError === 'string' && directError.trim()) {
            return directError.trim();
        }

        const directDetails = payload?.details;
        if (typeof directDetails === 'string' && directDetails.trim()) {
            return directDetails.trim();
        }

        return String(fallback || '').trim();
    }

    const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

    function focusField(field) {
        if (field && typeof field.focus === 'function') {
            field.focus();
        }
    }

    function getBookingHelpers() {
        if (typeof window !== 'undefined' && window.LabflowBookingHelpers) {
            return window.LabflowBookingHelpers;
        }

        return {
            getGenderForPatientTitle: () => '',
            normalizePatientGenderValue: (val, fallback = 'Male') => val || fallback,
            combinePatientTitleAndName: (title, name) => [String(title || '').trim(), String(name || '').trim()].filter(Boolean).join(' '),
            splitPatientTitleAndName: (fullName) => ({ title: '', name: String(fullName || '').trim() }),
            validateDoctorFormPayload: (payload, refs) => {
                if (!String(payload.firstname || '').trim()) {
                    return { message: 'Doctor first name is required.', field: refs.doctorFirstname };
                }
                if (!String(payload.lastname || '').trim()) {
                    return { message: 'Doctor last name is required.', field: refs.doctorLastname };
                }
                if (payload.email && !SIMPLE_EMAIL_REGEX.test(payload.email)) {
                    return { message: 'Please enter a valid doctor email address.', field: refs.doctorEmail };
                }
                return null;
            },
            bindPatientTitleGenderSync: () => ({
                syncFromTitle: () => false,
                refreshPriorityOptions: () => {},
                recordTitleUsage: () => {},
                hydratePatientFields: () => {},
            }),
        };
    }

    function validateDoctorPayload(payload, refs) {
        return getBookingHelpers().validateDoctorFormPayload(payload, refs);
    }

    function validateLabPayload(payload, refs) {
        if (!payload.LabName) {
            return { message: 'Lab name required hai.', field: refs.labModalName };
        }

        return null;
    }

    function isExpectedEmptyStateResponse(response, payload, patterns = []) {
        if (!response || ![400, 404].includes(Number(response.status))) {
            return false;
        }

        const message = getResponseMessage(payload).toLowerCase();
        return patterns.some((pattern) => message.includes(String(pattern || '').toLowerCase()));
    }

    function logNonBlockingApiWarning(context, error, extra = null) {
        if (extra !== null && typeof extra !== 'undefined') {
            console.warn(`[Booking Page] ${context}:`, error, extra);
            return;
        }

        console.warn(`[Booking Page] ${context}:`, error);
    }

    function resolveGlobalUser() {
        if (typeof window !== 'undefined' && window.user) {
            return window.user;
        }

        if (typeof user !== 'undefined') {
            return user;
        }

        return null;
    }

    function resolveGlobalUserId() {
        const globalUser = resolveGlobalUser();

        return toId(
            (typeof window !== 'undefined' && typeof window.userId !== 'undefined' && window.userId)
            || (typeof userId !== 'undefined' ? userId : '')
            || globalUser?.parentUser
            || globalUser?._id
        );
    }

    function resolveGlobalUsername() {
        return String(
            (typeof window !== 'undefined' && typeof window.username !== 'undefined' && window.username)
            || (typeof username !== 'undefined' ? username : '')
            || resolveGlobalUser()?.username
            || ''
        );
    }

    function resolveTenantModelType() {
        return String(resolveGlobalUser()?.tenantId?.modelType || '');
    }

    function getBookingCatalogApiMode() {
        return typeof window !== 'undefined' ? String(window[BOOKING_CATALOG_API_MODE_KEY] || '') : '';
    }

    function setBookingCatalogApiMode(mode) {
        if (typeof window === 'undefined') return;

        if (!mode) {
            delete window[BOOKING_CATALOG_API_MODE_KEY];
            return;
        }

        window[BOOKING_CATALOG_API_MODE_KEY] = mode;
    }

    window.initLabflowBookingPage = async function initLabflowBookingPage(options = {}) {
        const mode = options.mode === 'edit' ? 'edit' : 'new';
        const isEditMode = mode === 'edit';
        const BASE = window.BASE_URL || window.location.origin;

        const refs = {
            loader: (isEditMode && document.getElementById('eb-loader')) || document.querySelector('.loader'),
            feedback: document.getElementById('successMessage'),
            bookingId: document.getElementById('random-id'),
            bookingDate: getElementByIds(['booking-date', 'dob']),
            bookingTime: getElementByIds(['booking-time', 'time']),
            courierName: document.getElementById('courier-name'),
            courierId: document.getElementById('courier-id'),
            patientTitle: document.getElementById('patient-title'),
            patientName: document.getElementById('patient-name'),
            ageValue: document.getElementById('ageValue'),
            ageUnit: document.getElementById('ageUnit'),
            patientGender: document.getElementById('patient-gender'),
            patientGenderIcon: document.getElementById('patient-gender-icon'),
            patientGenderGroup: document.getElementById('patient-gender')?.closest('.patient-gender-group') || null,
            patientPhone: document.getElementById('patient-phone'),
            doctorSelect: document.getElementById('doctor-selection'),
            doctorName: document.getElementById('doctor-name'),
            labSelect: document.getElementById('lab-selection'),
            labName: document.getElementById('lab-name'),
            franchiseeSelect: document.getElementById('franchisee-select'),
            clinicalHistory: document.getElementById('clinical-history'),
            fileInput: document.querySelector('.file-input input[type="file"]'),
            total: document.getElementById('total'),
            total2: document.getElementById('total2'),
            discountAmount: document.getElementById('discount-amount'),
            discountPercentage: document.getElementById('discount-percentage'),
            availableSearch: document.getElementById('selectTestDivforSearch'),
            selectedSearch: document.getElementById('selectedTestDivforSearch'),
            groupSearch: document.getElementById('groupSearchInput'),
            availableList: document.getElementById('test-selection'),
            selectedList: document.getElementById('test-selected'),
            groupList: document.getElementById('group-selection'),
            tableBody: document.getElementById('tableBody'),
            duplicateBarcodeHint: document.getElementById('duplicate-barcode-hint') || document.querySelector('.details-section > span'),
            // Bill & payment (new booking page)
            amountPaid: document.getElementById('amount-paid'),
            paymentNote: document.getElementById('payment-note'),
            payFullBtn: document.getElementById('pay-full-btn'),
            payNoneBtn: document.getElementById('pay-none-btn'),
            dueAmount: document.getElementById('due-amount'),
            dueBox: document.getElementById('due-box'),
            paymentStatusPill: document.getElementById('payment-status-pill'),
            discountChips: document.getElementById('discount-chips'),
            billItemCount: document.getElementById('bill-item-count'),
            selectedCount: document.getElementById('selected-count'),
            mobileNet: document.getElementById('mb-net'),
            mobileDue: document.getElementById('mb-due'),
            mobileDueWrap: document.getElementById('mb-due-wrap'),
            mobileSubmit: document.getElementById('mb-submit'),
            submitAmount: document.getElementById('submit-amount'),
            patientLookup: document.getElementById('patient-lookup'),
            bookingMetaPeek: document.getElementById('booking-meta-peek'),
            submitBtn: document.getElementById('submit-btn'),
            lastBookingId: document.getElementById('last-booking-id'),
            lastBookingDate: document.getElementById('last-booking-date'),
            lastBookingTime: document.getElementById('last-booking-time'),
            lastBookingTotal: document.getElementById('last-booking-total'),
            lastBookingPatient: document.getElementById('last-booking-patient'),
            doctorModal: document.getElementById('modal'),
            doctorModalFeedback: document.getElementById('doctorModalFeedback'),
            openDoctorBtn: document.getElementById('openModalBtn'),
            doctorCloseBtn: document.querySelector('#modal .close'),
            doctorFooterCloseBtn: document.querySelector('#modal .btn-close'),
            addDoctorBtn: document.querySelector('#modal .btn-add'),
            doctorFirstname: document.getElementById('firstname'),
            doctorLastname: document.getElementById('lastname'),
            doctorEmail: document.getElementById('doctor-email'),
            doctorSpecialization: document.getElementById('specialization'),
            doctorDob: document.getElementById('doctor-dob'),
            doctorGender: document.getElementById('doctor-gender'),
            doctorAddress: document.getElementById('doctor-address'),
            doctorPricingMode: document.getElementById('doctor-initial-pricing-mode'),
            doctorPricingSourceWrap: document.getElementById('doctor-pricing-source-wrap'),
            doctorPricingSource: document.getElementById('doctor-pricing-source'),
            doctorOpenPricingManager: document.getElementById('doctor-open-pricing-manager'),
            labModal: document.getElementById('modal-overlay'),
            openLabBtn: document.getElementById('show-modal-btn'),
            closeLabBtn: document.getElementById('close-modal-btn'),
            addLabBtn: document.getElementById('add-lab'),
            labModalName: document.getElementById('lab-name2'),
            labModalAddress: document.getElementById('lab-address'),
            saveGroupFromBookingBtn: document.getElementById('saveGroupFromBookingBtn'),
            updateGroupFromBookingBtn: document.getElementById('updateGroupFromBookingBtn'),
            bookingGroupModal: document.getElementById('bookingGroupModal'),
            bookingGroupModalTitle: document.getElementById('bookingGroupModalTitle'),
            closeBookingGroupModal: document.getElementById('closeBookingGroupModal'),
            cancelBookingGroupModal: document.getElementById('cancelBookingGroupModal'),
            confirmBookingGroupSave: document.getElementById('confirmBookingGroupSave'),
            bookingGroupExistingSelect: document.getElementById('bookingGroupExistingSelect'),
            bookingGroupName: document.getElementById('bookingGroupName'),
            bookingGroupDescription: document.getElementById('bookingGroupDescription'),
            editPopup: document.getElementById('editPopup'),
            editForm: document.getElementById('editForm'),
            openEditPopup: document.getElementById('openEditPopup'),
            closeEditPopup: document.getElementById('closeEditPopup'),
            saveEditForm: document.getElementById('saveEditForm'),
            cancelBookingBtn: document.getElementById('cancelbooking'),
            // Edit Booking page only (editbooking.html)
            editPage: document.getElementById('eb-page'),
            editLayout: document.getElementById('eb-layout'),
            editBlocked: document.getElementById('eb-blocked'),
            editBlockedTitle: document.getElementById('eb-blocked-title'),
            editBlockedText: document.getElementById('eb-blocked-text'),
            editBlockedBack: document.getElementById('eb-blocked-back'),
            editBackBtn: document.getElementById('eb-back-btn'),
            editCode: document.getElementById('eb-booking-code'),
            editHeadSub: document.getElementById('eb-head-sub'),
            editStatusPill: document.getElementById('eb-status-pill'),
            editPayPill: document.getElementById('eb-pay-pill'),
            editNotes: document.getElementById('eb-notes'),
            editBookingIdHint: document.getElementById('eb-booking-id-hint'),
            editDoctorHint: document.getElementById('eb-doctor-hint'),
            editTestsSummary: document.getElementById('eb-tests-summary'),
            editTestsLock: document.getElementById('eb-tests-lock'),
            editHistory: document.getElementById('eb-history'),
            editHistoryList: document.getElementById('eb-history-list'),
            editHistoryPeek: document.getElementById('eb-history-peek'),
            editBookedTotal: document.getElementById('eb-booked-total'),
            editAddedRow: document.getElementById('eb-added-row'),
            editAddedCount: document.getElementById('eb-added-count'),
            editAddedTotal: document.getElementById('eb-added-total'),
            editRemovedRow: document.getElementById('eb-removed-row'),
            editRemovedCount: document.getElementById('eb-removed-count'),
            editRemovedTotal: document.getElementById('eb-removed-total'),
            editRepriceWrap: document.getElementById('eb-reprice-wrap'),
            editRepriceToggle: document.getElementById('eb-reprice-toggle'),
            editWallet: document.getElementById('eb-wallet'),
            editWalletTitle: document.getElementById('eb-wallet-title'),
            editWalletDebitRow: document.getElementById('eb-wallet-debit-row'),
            editWalletDebit: document.getElementById('eb-wallet-debit'),
            editWalletRefundRow: document.getElementById('eb-wallet-refund-row'),
            editWalletRefund: document.getElementById('eb-wallet-refund'),
            editWalletBalanceRow: document.getElementById('eb-wallet-balance-row'),
            editWalletBalance: document.getElementById('eb-wallet-balance'),
            editPaidSoFar: document.getElementById('eb-paid-so-far'),
            editCollectWrap: document.getElementById('eb-collect-wrap'),
            editCollectAmount: document.getElementById('eb-collect-amount'),
            editCollectFull: document.getElementById('eb-collect-full'),
            editCollectNone: document.getElementById('eb-collect-none'),
            editRefundWrap: document.getElementById('eb-refund-wrap'),
            editRefundAmount: document.getElementById('eb-refund-amount'),
            editRefundFull: document.getElementById('eb-refund-full'),
            editModeWrap: document.getElementById('eb-mode-wrap'),
            editDueLabel: document.getElementById('eb-due-label'),
            editSubmitLabel: document.getElementById('eb-submit-label'),
            editChangeCount: document.getElementById('eb-change-count'),
            editResetBtn: document.getElementById('eb-reset-btn'),
            editLoaderText: document.getElementById('eb-loader-text'),
            editReview: document.getElementById('eb-review'),
            editReviewTitle: document.getElementById('eb-review-title'),
            editReviewSub: document.getElementById('eb-review-sub'),
            editReviewBody: document.getElementById('eb-review-body'),
            editReviewClose: document.getElementById('eb-review-x'),
            editReviewBack: document.getElementById('eb-review-back'),
            editReviewReload: document.getElementById('eb-review-reload'),
            editReviewPrint: document.getElementById('eb-review-print'),
            editReviewConfirm: document.getElementById('eb-review-confirm'),
        };

        const state = {
            rootUserId: resolveGlobalUserId(),
            bookingUserId: resolveGlobalUserId(),
            supportsAdvancedBookingApi: getBookingCatalogApiMode() !== 'legacy',
            legacyCatalogWarningShown: false,
            doctors: [],
            labs: [],
            subFranchisees: [],
            selfDoctorId: '',
            selectedDoctorId: '',
            catalogItems: [],
            catalogMap: new Map(),
            groups: [],
            newSelectedItems: new Map(),
            lockedItems: new Map(),
            rowState: new Map(),
            booking: null,
            existingSampleBarcodes: new Map(),
            currentGroupMode: 'create',
            groupSelectionId: '',
            fastScanMode: localStorage.getItem('lf_fast_scan_mode') !== 'false',
            liveBarcodeValidation: new Map(),
            imagingAutoTried: new Set(),
            autoPromptAfterBooking: false,
            // "Full" payment follows the net amount until the user types a custom amount
            paymentFollowsNet: true,
            patientLookupTimer: null,
            patientLookupPhone: '',
            patientLookupData: null,
            // ---- Edit Booking ----
            // What the server allows this user on this booking (GET /bookings/edit-context)
            editContext: null,
            // updatedAt of the version on screen; the save is refused if it moved
            editVersion: '',
            // booked items taken out in this session (key -> booked item), undoable
            removedItems: new Map(),
            // sample types whose collected barcode the user chose to change
            unlockedSamples: new Set(),
            repriceExisting: false,
            collectFollowsDue: false,
            // field values as loaded, to tell what the user changed
            editInitial: null,
            editReviewPending: null,
            // ---- Progressive loading ----
            // a catalog request is in flight
            catalogLoading: false,
            // a catalog (cached or fresh) is on screen
            catalogLoaded: false,
            // ...and the server sent it for the current doctor / franchisee
            catalogFresh: false,
            catalogFailed: false,
            // the doctor the server priced the catalog on screen for
            catalogPricedDoctorId: '',
            reconciledDoctorId: '',
            // New Booking: the doctors list has answered (loaded or failed)
            doctorsSettled: true,
        };

        function syncIdentityState() {
            const resolvedRootUserId = resolveGlobalUserId();
            if (resolvedRootUserId) {
                state.rootUserId = resolvedRootUserId;
            }

            if (!state.bookingUserId) {
                state.bookingUserId = state.rootUserId || resolvedRootUserId || '';
            }

            if (getBookingCatalogApiMode() === 'legacy') {
                state.supportsAdvancedBookingApi = false;
            }
        }

        syncIdentityState();

        // ---- Progressive loading ------------------------------------------
        // The layout is usable at once. Each data block (catalog, doctors,
        // labs, franchisees, last booking) loads on its own with a local
        // loader. Save stays disabled only while data the booking itself
        // depends on is missing; the reason is shown above the button.
        const perfPage = options.perfPage || (isEditMode ? 'editbooking' : 'new_booking');
        const regions = options.regionScope || (window.LFRegion ? window.LFRegion.scope() : null);
        const pageAnchor = refs.submitBtn || refs.availableList || null;
        let firstRegionMarked = false;
        const submitBlocks = new Map();
        let submitBusy = false;
        let submitHintEl = null;

        try {
            window.LFRegion?.ensureStyles?.();
        } catch (error) {
            // styles are cosmetic
        }

        function perfMark(stage) {
            try {
                window.LFPerf?.mark(perfPage, stage);
            } catch (error) {
                // debug timings only
            }
        }

        function markRegionFilled() {
            if (firstRegionMarked) return;
            firstRegionMarked = true;
            perfMark('first');
        }

        // The shell tore the page down (or the user moved on): late answers
        // must not touch it any more.
        function pageIsGone() {
            if (regions && regions.disposed) return true;
            return Boolean(pageAnchor && !pageAnchor.isConnected);
        }

        function isAbortError(error) {
            return Boolean(error) && (error.name === 'AbortError' || error.code === 20);
        }

        // Worth a Retry button: the network or the server failed. A refusal
        // (401/403/404 ...) is a lasting answer: the block keeps its quiet empty
        // state, as it always did.
        function isRetryableFailure(error) {
            const status = Number(error?.status) || 0;
            if (!status) return true;
            return status >= 500 || status === 408 || status === 429;
        }

        function responseError(response, data, fallback) {
            const error = new Error(getResponseMessage(data, fallback));
            error.status = response.status;
            return error;
        }

        function requestJson(url, ctx = null) {
            return fetch(url, ctx?.signal ? { signal: ctx.signal } : undefined)
                .then(async (response) => ({ response, data: await getResponseJson(response) }));
        }

        function renderSubmitHint(block) {
            if (!refs.submitBtn) return;
            if (!block) {
                if (submitHintEl) submitHintEl.remove();
                submitHintEl = null;
                return;
            }
            if (!submitHintEl || !submitHintEl.isConnected) {
                submitHintEl = document.createElement('p');
                submitHintEl.className = 'lf-region-hint';
                submitHintEl.setAttribute('role', 'status');
                submitHintEl.setAttribute('aria-live', 'polite');
                refs.submitBtn.insertAdjacentElement('beforebegin', submitHintEl);
            }
            const isError = block.tone === 'error';
            submitHintEl.classList.toggle('lf-region-hint--error', isError);
            submitHintEl.innerHTML = `${isError ? '' : '<span class="lf-region-skel__dot" aria-hidden="true"></span>'}<span>${escapeHtml(block.text)}</span>`
                + (typeof block.retry === 'function' ? '<button type="button" class="lf-region-error__retry">Retry</button>' : '');
            const retryButton = submitHintEl.querySelector('.lf-region-error__retry');
            if (retryButton) {
                retryButton.addEventListener('click', () => block.retry());
            }
        }

        function getSubmitPrintButton() {
            return refs.submitBtn?.parentElement?.querySelector('#submit-and-print-btn') || null;
        }

        function applySubmitState() {
            const blocked = submitBlocks.size > 0;
            if (refs.submitBtn) refs.submitBtn.disabled = submitBusy || blocked;
            if (refs.mobileSubmit) refs.mobileSubmit.disabled = submitBusy || blocked;
            // "Submit & Print" is not touched by the busy state (as before),
            // only by missing data.
            const printButton = getSubmitPrintButton();
            if (printButton) printButton.disabled = blocked;
            renderSubmitHint(submitBusy ? null : (submitBlocks.values().next().value || null));
        }

        function setSubmitBlock(key, block) {
            if (block) {
                submitBlocks.set(key, typeof block === 'string' ? { text: block } : block);
            } else {
                submitBlocks.delete(key);
            }
            applySubmitState();
        }

        // Save clicked while required data is still missing (keyboard
        // shortcut, print button): say why instead of saving.
        function reportSubmitBlocked() {
            const block = submitBlocks.values().next().value;
            if (!block) return false;
            showMessage(block.text, 'error');
            return true;
        }

        const queuedSearch = { value: null };

        function refreshSubmitGate() {
            let block = null;
            if (state.catalogLoading) {
                block = { text: state.catalogLoaded ? 'Checking latest prices…' : 'Loading tests & prices…' };
            } else if (state.catalogFailed) {
                block = {
                    text: state.catalogItems.length ? 'Latest prices could not load.' : 'Tests list could not load.',
                    tone: 'error',
                    retry: retryCatalog,
                };
            } else if (!state.doctorsSettled) {
                block = { text: 'Loading doctors…' };
            } else if (state.catalogLoaded && !state.catalogFresh) {
                block = { text: 'Checking latest prices…' };
            }
            setSubmitBlock('data', block);
        }

        // Runs a data block through LFRegion: local skeleton, inline error
        // with Retry, late or superseded answers ignored.
        function loadRegion(el, fn, opts = {}) {
            if (!regions || !el) {
                return Promise.resolve()
                    .then(() => fn(null))
                    .catch((error) => logNonBlockingApiWarning(`${opts.label || 'Section'} failed, page will continue`, error));
            }
            const wasDisabled = el.tagName === 'SELECT' ? el.disabled : null;
            return regions.load(el, async (ctx) => {
                try {
                    const value = await fn({ signal: ctx.signal, isCurrent: ctx.isCurrent, throwOnError: true });
                    if (ctx.isCurrent()) markRegionFilled();
                    return value;
                } finally {
                    if (opts.restoreDisabled && wasDisabled !== null && ctx.isCurrent()) {
                        el.disabled = wasDisabled;
                    }
                }
            }, {
                skeleton: el.tagName === 'SELECT' ? 'select' : (opts.skeleton || 'list'),
                label: opts.label,
                errorText: opts.errorText,
                errorHost: opts.errorHost,
            });
        }

        // An input whose value a loading block will set (doctor / lab name on
        // report): read-only with a "Loading…" placeholder until then, so
        // nothing the user types gets overwritten. The block's own render
        // (updateDoctorField / updateLabField) decides read-only afterwards.
        function holdInputForData(input, placeholder) {
            if (!input || input.readOnly) return () => {};
            const restorePlaceholder = window.LFRegion?.markInputPending
                ? window.LFRegion.markInputPending(input, placeholder)
                : () => {};
            input.readOnly = true;
            let released = false;
            return (afterRender) => {
                if (released) return;
                released = true;
                restorePlaceholder();
                if (typeof afterRender === 'function') afterRender();
            };
        }

        const bookingHelpers = getBookingHelpers();
        const patientTitleController = bookingHelpers.bindPatientTitleGenderSync({
            titleSelect: refs.patientTitle,
            genderSelect: refs.patientGender,
            nameInput: refs.patientName,
            genderIcon: refs.patientGenderIcon,
            genderGroup: refs.patientGenderGroup,
            mode,
        });

        function showMessage(message, type = 'error') {
            if (!refs.feedback) return;

            refs.feedback.textContent = message || '';
            refs.feedback.classList.remove('booking-message--success', 'booking-message--error', 'notification', 'success', 'error', 'active');
            refs.feedback.classList.add(type === 'success' ? 'booking-message--success' : 'booking-message--error');
            refs.feedback.style.display = message ? 'block' : 'none';
        }

        function hideMessage() {
            if (!refs.feedback) return;

            refs.feedback.textContent = '';
            refs.feedback.innerHTML = '';
            refs.feedback.className = '';
            refs.feedback.style.display = 'none';
        }

        function setLoading(isLoading, text = '') {
            if (refs.loader) {
                refs.loader.style.display = isLoading ? 'flex' : 'none';
            }
            if (refs.editLoaderText) {
                refs.editLoaderText.textContent = text || 'Please wait…';
            }

            // Save stays disabled while busy and while required data is missing.
            submitBusy = Boolean(isLoading);
            applySubmitState();
        }

        function getDoctorOptionLabel(doctor) {
            if (!doctor) return '';

            if (doctor.isSystemDefault) {
                return doctor.displayName || 'Self';
            }

            const specialization = doctor.specialization ? ` (${doctor.specialization})` : '';
            return `${doctor.displayName || `${doctor.firstName || ''} ${doctor.lastName || ''}`.trim()}${specialization}`;
        }

        function setCurrentDateTime() {
            const now = new Date();

            if (refs.bookingDate && !isEditMode) {
                refs.bookingDate.value = formatDateForInput(now);
            }

            if (refs.bookingTime && !isEditMode) {
                refs.bookingTime.value = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
            }
        }

        function generateBookingId() {
            return `OH${Math.floor(Math.random() * 10000000000)}`;
        }

        function hideSingleLayerFields() {
            if (resolveTenantModelType() === '1layer') {
                document.querySelectorAll('.forhide').forEach((element) => {
                    element.style.display = 'none';
                });
            }
        }

        function normalizeCatalogItem(item, fallbackType) {
            const itemType = normalizeItemType(item?.itemType || fallbackType);
            const itemId = toId(item?.itemId || item?.id || item?._id);
            if (!itemType || !itemId) {
                return null;
            }

            return {
                itemType,
                itemId,
                collectionName: item.collectionName || COLLECTION_BY_TYPE[itemType],
                itemName: item.itemName || item.testName || item.panelName || item.packageName || '',
                shortName: item.shortName || item.Short_name || '',
                bookingCode: Number.isFinite(Number(item.bookingCode)) ? Number(item.bookingCode) : null,
                sampleTypes: normalizeSampleTypeList(
                    Array.isArray(item.sampleTypes) && item.sampleTypes.length > 0
                        ? item.sampleTypes
                        : item.sampleType
                ),
                price: toNumber(item.price ?? item.basePrice ?? item.finalPrice ?? item.myPrice),
                basePrice: toNumber(item.basePrice ?? item.catalogPrice ?? item.Price),
                mrpPrice: toNumber(item.mrpPrice ?? item.finalPrice),
                rateSource: item.rateSource || '',
                selectedViaGroupId: toId(item.selectedViaGroupId),
                selectedViaGroupName: item.selectedViaGroupName || '',
                // only for the search box: other names, category, modality...
                aliases: normalizeSearchWords(item.aliases),
                searchTags: normalizeSearchWords(item.searchTags),
                searchRank: item.searchRank != null && Number.isFinite(Number(item.searchRank)) ? Number(item.searchRank) : null,
            };
        }

        function normalizeSearchWords(value) {
            const list = Array.isArray(value) ? value : String(value || '').split(/[,;\n]+/);
            return list.map((word) => String(word ?? '').trim()).filter(Boolean);
        }

        function flattenCatalog(catalog) {
            return [
                ...ensureArray(catalog?.tests).map((item) => normalizeCatalogItem(item, 'test')),
                ...ensureArray(catalog?.panels).map((item) => normalizeCatalogItem(item, 'panel')),
                ...ensureArray(catalog?.packages).map((item) => normalizeCatalogItem(item, 'package')),
            ].filter(Boolean);
        }

        function getEditableGroups() {
            return ensureArray(state.groups);
        }

        function resetSearchInput(input) {
            if (!input) return;

            input.value = '';
            window.requestAnimationFrame(() => input.focus());
        }

        function getDoctorById(doctorId) {
            return state.doctors.find((doctor) => toId(doctor._id) === toId(doctorId)) || null;
        }

        function renderDoctorPricingSources(selectedSourceId = '') {
            if (!refs.doctorPricingSource) return;

            const options = state.doctors.map((doctor) => {
                const doctorId = toId(doctor._id);
                const selected = doctorId === toId(selectedSourceId || state.selfDoctorId) ? 'selected' : '';
                return `<option value="${escapeHtml(doctorId)}" ${selected}>${escapeHtml(getDoctorOptionLabel(doctor))}</option>`;
            });

            refs.doctorPricingSource.innerHTML = options.join('');
        }

        function syncDoctorPricingMode() {
            if (!refs.doctorPricingMode || !refs.doctorPricingSourceWrap) return;

            const shouldShowSource = refs.doctorPricingMode.value === 'copy';
            refs.doctorPricingSourceWrap.style.display = shouldShowSource ? 'block' : 'none';
        }

        function syncAdvancedBookingUi() {
            const advancedAvailable = state.supportsAdvancedBookingApi !== false;
            const quickGroupHint = advancedAvailable
                ? ''
                : 'Current installed app build me quick groups aur doctor pricing overrides available nahi hain. Updated build run karein.';

            [refs.saveGroupFromBookingBtn, refs.updateGroupFromBookingBtn].forEach((button) => {
                if (!button) return;
                button.disabled = !advancedAvailable;
                button.title = quickGroupHint;
            });

            if (refs.doctorOpenPricingManager) {
                refs.doctorOpenPricingManager.disabled = !advancedAvailable;
                refs.doctorOpenPricingManager.title = advancedAvailable
                    ? ''
                    : 'Updated build ke bina pricing manager open nahi hoga.';
            }
        }

        function normalizeLegacySampleTypes(value) {
            if (Array.isArray(value)) {
                return value.map((item) => String(item || '').trim()).filter(Boolean);
            }

            const text = String(value || '').trim();
            if (!text) {
                return [];
            }

            return text.split(',').map((item) => item.trim()).filter(Boolean);
        }

        function normalizeLegacyCatalogItem(item, itemType) {
            if (!item) return null;

            if (itemType === 'test') {
                return normalizeCatalogItem({
                    itemType,
                    itemId: item.testId || item._id,
                    collectionName: 'testSchema',
                    itemName: item.testName || item.Name || '',
                    shortName: item.Short_name || '',
                    sampleTypes: normalizeLegacySampleTypes(item.sampleType),
                    basePrice: item.myPrice ?? item.franchiseePrice ?? item.basePrice ?? item.Price ?? 0,
                    mrpPrice: item.mrpPrice ?? item.final_price ?? 0,
                    price: item.myPrice ?? item.franchiseePrice ?? item.basePrice ?? item.Price ?? 0,
                    rateSource: 'legacy-default',
                }, itemType);
            }

            if (itemType === 'panel') {
                return normalizeCatalogItem({
                    itemType,
                    itemId: item.panelId || item._id,
                    collectionName: 'addPannel',
                    itemName: item.panelName || item.name || '',
                    shortName: item.shortName || item.Short_name || item.short_name || '',
                    sampleTypes: normalizeLegacySampleTypes(item.sampleType || item.sample_types),
                    basePrice: item.myPrice ?? item.franchiseePrice ?? item.basePrice ?? item.price ?? 0,
                    mrpPrice: item.mrpPrice ?? item.final_price ?? 0,
                    price: item.myPrice ?? item.franchiseePrice ?? item.basePrice ?? item.price ?? 0,
                    rateSource: 'legacy-default',
                }, itemType);
            }

            const packageSamples = [
                ...normalizeLegacySampleTypes(item.sampleType),
                ...normalizeLegacySampleTypes(item.sample_types),
            ];

            return normalizeCatalogItem({
                itemType: 'package',
                itemId: item.packageId || item._id,
                collectionName: 'Package',
                itemName: item.packageName || '',
                sampleTypes: [...new Set(packageSamples)],
                basePrice: item.myPrice ?? item.franchiseePrice ?? item.basePrice ?? item.packageFee ?? 0,
                mrpPrice: item.mrpPrice ?? item.final_price ?? 0,
                price: item.myPrice ?? item.franchiseePrice ?? item.basePrice ?? item.packageFee ?? 0,
                rateSource: 'legacy-default',
            }, 'package');
        }

        function applyCatalogState({ catalog, groups = [], selfDoctorId = state.selfDoctorId }, preserveSelection) {
            state.selfDoctorId = toId(selfDoctorId) || state.selfDoctorId;
            state.catalogItems = flattenCatalog(catalog);
            state.catalogMap = new Map(state.catalogItems.map((item) => [buildItemKey(item.itemType, item.itemId), item]));
            state.groups = ensureArray(groups);

            syncAdvancedBookingUi();
            enrichLockedItemsFromCatalog();

            if (preserveSelection) {
                reconcileNewSelectionWithCatalog();
            } else {
                state.newSelectedItems = new Map();
                state.rowState = new Map();
            }

            renderEverything();
        }

        function applyEmptyCatalogState(preserveSelection = false) {
            applyCatalogState({
                selfDoctorId: state.selfDoctorId,
                groups: [],
                catalog: {
                    tests: [],
                    panels: [],
                    packages: [],
                },
            }, preserveSelection);
        }

        async function loadLegacyBookingCatalog() {
            const rootUserId = state.rootUserId || state.bookingUserId || '';
            const selectedFranchiseeId = getSelectedFranchiseeId();
            const query = new URLSearchParams();

            if (rootUserId) {
                query.set('userId', rootUserId);
            }
            if (selectedFranchiseeId) {
                query.set('oldId', selectedFranchiseeId);
            }

            const queryText = query.toString() ? `?${query.toString()}` : '';
            const [testsResponse, panelsResponse, packagesResponse] = await Promise.all([
                fetch(`${BASE}/api/v1/user/get-test${queryText}`, { method: 'POST' }),
                fetch(`${BASE}/api/v1/user/get-all-pannels${queryText}`, { method: 'POST' }),
                fetch(`${BASE}/api/v1/user/get-all-packages${queryText}`, { method: 'POST' }),
            ]);

            const [testsData, panelsData, packagesData] = await Promise.all([
                getResponseJson(testsResponse),
                getResponseJson(panelsResponse),
                getResponseJson(packagesResponse),
            ]);

            const catalog = {
                tests: testsResponse.ok
                    ? getArrayResponse(testsData).map((item) => normalizeLegacyCatalogItem(item, 'test')).filter(Boolean)
                    : [],
                panels: panelsResponse.ok
                    ? getArrayResponse(panelsData).map((item) => normalizeLegacyCatalogItem(item, 'panel')).filter(Boolean)
                    : [],
                packages: packagesResponse.ok
                    ? getArrayResponse(packagesData).map((item) => normalizeLegacyCatalogItem(item, 'package')).filter(Boolean)
                    : [],
            };

            const failures = [
                !testsResponse.ok ? getResponseMessage(testsData, 'Tests load nahi ho paye') : '',
                !panelsResponse.ok ? getResponseMessage(panelsData, 'Panels load nahi ho paye') : '',
                !packagesResponse.ok ? getResponseMessage(packagesData, 'Packages load nahi ho paye') : '',
            ].filter(Boolean);

            if (failures.length === 3) {
                throw new Error(failures[0] || 'Legacy booking catalog bhi load nahi ho paya');
            }

            if (failures.length > 0) {
                logNonBlockingApiWarning('Legacy catalog partially loaded', failures.join(' | '));
            }

            return {
                selfDoctorId: state.selfDoctorId,
                groups: [],
                catalog,
            };
        }

        function updateDoctorField() {
            const selectedOption = refs.doctorSelect?.selectedOptions?.[0];
            if (!refs.doctorName) return;

            if (!selectedOption || !selectedOption.value) {
                refs.doctorName.value = '';
                setReadonlyInput(refs.doctorName, false);
                return;
            }

            refs.doctorName.value = selectedOption.textContent || '';
            setReadonlyInput(refs.doctorName, true);
        }

        function updateLabField() {
            const selectedOption = refs.labSelect?.selectedOptions?.[0];
            if (!refs.labName) return;

            if (!selectedOption || !selectedOption.value) {
                refs.labName.value = '';
                setReadonlyInput(refs.labName, false);
                return;
            }

            refs.labName.value = selectedOption.textContent || '';
            setReadonlyInput(refs.labName, true);
        }

        function renderDoctors(preferredDoctorId = '') {
            if (!refs.doctorSelect) return;

            if (state.doctors.length === 0) {
                refs.doctorSelect.innerHTML = '<option value="">-- Add or select doctor --</option>';
                refs.doctorSelect.disabled = true;
                state.selectedDoctorId = '';
                updateDoctorField();
                renderDoctorPricingSources();
                return;
            }

            refs.doctorSelect.disabled = false;

            refs.doctorSelect.innerHTML = state.doctors.map((doctor) => {
                const selected = toId(doctor._id) === toId(preferredDoctorId || state.selectedDoctorId) ? 'selected' : '';
                return `<option value="${escapeHtml(toId(doctor._id))}" doctor-id="${escapeHtml(toId(doctor._id))}" data-email="${escapeHtml(doctor.email || '')}" ${selected}>${escapeHtml(getDoctorOptionLabel(doctor))}</option>`;
            }).join('');

            if (!refs.doctorSelect.value && state.doctors[0]) {
                refs.doctorSelect.value = toId(state.doctors[0]._id);
            }

            state.selectedDoctorId = refs.doctorSelect.value || state.selfDoctorId || '';
            updateDoctorField();
            renderDoctorPricingSources();
        }

        function renderLabs(preferredLabId = '') {
            if (!refs.labSelect) return;

            const options = [
                '<option value="">-- No Lab Selected --</option>',
                ...state.labs.map((lab) => {
                    const labId = toId(lab._id);
                    const selected = labId === toId(preferredLabId) ? 'selected' : '';
                    return `<option value="${escapeHtml(lab.LabName || '')}" Lab-id="${escapeHtml(labId)}" ${selected}>${escapeHtml(lab.LabName || '')}</option>`;
                }),
            ];

            refs.labSelect.innerHTML = options.join('');
            updateLabField();
        }

        function renderSubFranchisees(preferredId = '', preferredName = '') {
            if (!refs.franchiseeSelect) return;

            const normalizedPreferredId = toId(preferredId);
            const normalizedPreferredName = String(preferredName || '').trim();
            const options = ['<option value="">-- Select franchisee --</option>'];

            state.subFranchisees.forEach((franchisee) => {
                const franchiseeId = toId(franchisee._id);
                const label = franchisee.fullName || franchisee.name || '';
                const selected = franchiseeId === normalizedPreferredId
                    || (normalizedPreferredName && label === normalizedPreferredName)
                    ? 'selected'
                    : '';

                options.push(
                    `<option value="${escapeHtml(label)}" data-id="${escapeHtml(franchiseeId)}" ${selected}>${escapeHtml(label)}</option>`
                );
            });

            const hasPreferredSelection = Boolean(normalizedPreferredId || normalizedPreferredName);
            const preferredExists = state.subFranchisees.some((franchisee) => {
                const franchiseeId = toId(franchisee._id);
                const label = franchisee.fullName || franchisee.name || '';
                return franchiseeId === normalizedPreferredId || (normalizedPreferredName && label === normalizedPreferredName);
            });

            if (hasPreferredSelection && !preferredExists) {
                options.push(
                    `<option value="${escapeHtml(normalizedPreferredName)}" data-id="${escapeHtml(normalizedPreferredId)}" selected>${escapeHtml(normalizedPreferredName || 'Selected franchisee')}</option>`
                );
            }

            if (state.subFranchisees.length === 0 && !hasPreferredSelection) {
                options[0] = '<option value="">-- No franchisee available --</option>';
                refs.franchiseeSelect.disabled = true;
            } else {
                refs.franchiseeSelect.disabled = false;
            }

            refs.franchiseeSelect.innerHTML = options.join('');
        }

        // ctx (optional, from loadRegion): { signal, isCurrent, throwOnError }.
        // A stale answer changes nothing; with throwOnError a failure still
        // applies the empty state and then throws, so the region offers Retry.
        async function fetchDoctors(preferredDoctorId = '', ctx = null) {
            try {
                const { response, data } = await requestJson(`${BASE}/api/v1/user/all-doctor`, ctx);
                if (ctx && !ctx.isCurrent()) return [];

                if (!response.ok) {
                    if (isExpectedEmptyStateResponse(response, data, ['no doctor found', 'no doctors found'])) {
                        state.doctors = [];
                        state.selfDoctorId = '';
                        renderDoctors(preferredDoctorId || state.selectedDoctorId || state.selfDoctorId);
                        return [];
                    }

                    throw responseError(response, data, 'Doctors load nahi ho paye');
                }

                state.doctors = getArrayResponse(data);
                const selfDoctor = state.doctors.find((doctor) => doctor.isSystemDefault);
                state.selfDoctorId = toId(selfDoctor?._id);
                renderDoctors(preferredDoctorId || state.selectedDoctorId || state.selfDoctorId);
                return state.doctors;
            } catch (error) {
                if (ctx && (!ctx.isCurrent() || isAbortError(error))) return [];
                state.doctors = [];
                state.selfDoctorId = '';
                renderDoctors(preferredDoctorId || state.selectedDoctorId || state.selfDoctorId);
                logNonBlockingApiWarning('Doctors list load failed, page will continue', error);
                if (ctx?.throwOnError && isRetryableFailure(error)) throw error;
                return [];
            }
        }

        // ctx as for fetchDoctors; ctx.prefetched: a requestJson() already in flight.
        async function fetchLabs(preferredLabId = '', ctx = null) {
            try {
                const { response, data } = await (ctx?.prefetched || requestJson(`${BASE}/api/v1/user/all-Lab`, ctx));
                if (ctx?.isCurrent && !ctx.isCurrent()) return [];

                if (!response.ok) {
                    if (isExpectedEmptyStateResponse(response, data, ['no lab found', 'no labs found'])) {
                        state.labs = [];
                        renderLabs(preferredLabId || getSelectedLabId());
                        return [];
                    }

                    throw responseError(response, data, 'Labs load nahi ho paye');
                }

                state.labs = getArrayResponse(data);
                renderLabs(preferredLabId || getSelectedLabId());
                return state.labs;
            } catch (error) {
                if (ctx?.isCurrent && (!ctx.isCurrent() || isAbortError(error))) return [];
                state.labs = [];
                renderLabs(preferredLabId || getSelectedLabId());
                logNonBlockingApiWarning('Labs list load failed, page will continue', error);
                if (ctx?.throwOnError && isRetryableFailure(error)) throw error;
                return [];
            }
        }

        async function fetchSubFranchisees(preferredId = '', preferredName = '', ctx = null) {
            syncIdentityState();
            if (!refs.franchiseeSelect) return [];

            if (!state.rootUserId) {
                state.subFranchisees = [];
                renderSubFranchisees(preferredId, preferredName);
                return [];
            }

            try {
                const { response, data } = await requestJson(`${BASE}/api/v1/user/get-super-franchisee?userId=${state.rootUserId}`, ctx);
                if (ctx && !ctx.isCurrent()) return [];

                if (!response.ok) {
                    if (isExpectedEmptyStateResponse(response, data, ['no franchisee found', 'no franchisees found'])) {
                        state.subFranchisees = [];
                        renderSubFranchisees(preferredId, preferredName);
                        return [];
                    }

                    throw responseError(response, data, 'Franchisee list load nahi ho paayi');
                }

                state.subFranchisees = getArrayResponse(data);
                renderSubFranchisees(preferredId, preferredName);
                return state.subFranchisees;
            } catch (error) {
                if (ctx && (!ctx.isCurrent() || isAbortError(error))) return [];
                state.subFranchisees = [];
                renderSubFranchisees(preferredId, preferredName);
                logNonBlockingApiWarning('Franchisee list load failed, page will continue', error);
                if (ctx?.throwOnError && isRetryableFailure(error)) throw error;
                return [];
            }
        }

        function getSelectedDoctorId() {
            return toId(refs.doctorSelect?.selectedOptions?.[0]?.getAttribute('doctor-id') || refs.doctorSelect?.value);
        }

        function getSelectedLabId() {
            return toId(refs.labSelect?.selectedOptions?.[0]?.getAttribute('Lab-id'));
        }

        function getSelectedFranchiseeId() {
            return toId(refs.franchiseeSelect?.selectedOptions?.[0]?.getAttribute('data-id'));
        }

        function getSelectedGroupItemCollection(itemType) {
            return COLLECTION_BY_TYPE[normalizeItemType(itemType)] || '';
        }

        function getCurrentSelectedItemsMap() {
            return new Map([
                ...Array.from(state.lockedItems.entries()),
                ...Array.from(state.newSelectedItems.entries()),
            ]);
        }

        function getCurrentSelectedItems() {
            return Array.from(getCurrentSelectedItemsMap().values());
        }

        function getCurrentSelectionSize() {
            return state.lockedItems.size + state.newSelectedItems.size;
        }

        function getSelectedItemsForSave(items = getCurrentSelectedItems()) {
            return items.map((item) => ({
                itemType: item.itemType,
                itemId: item.itemId,
                selectedViaGroupId: item.selectedViaGroupId || null,
                selectedViaGroupName: item.selectedViaGroupName || '',
            }));
        }

        // Edit Booking: a booked item keeps the price it was booked at, unless the
        // lab chose to re-rate (or the booking is so old it never stored a price).
        function isRepricedBookedItem(key, item) {
            if (!isEditMode || !state.lockedItems.has(key) || !state.catalogMap.has(key)) return false;
            return Boolean(state.repriceExisting && editPerm('canReprice')) || item?.priceLocked === false;
        }

        function getItemEffectivePrice(item) {
            const key = buildItemKey(item.itemType, item.itemId);
            if (isRepricedBookedItem(key, item)) {
                return toNumber(state.catalogMap.get(key)?.price);
            }
            return toNumber(item.price);
        }

        function getSelectionTotal(items = getCurrentSelectedItems()) {
            return roundMoney(items.reduce((sum, item) => sum + getItemEffectivePrice(item), 0));
        }

        function editPerm(name) {
            return Boolean(state.editContext?.permissions?.[name]);
        }

        function syncDiscountDisplay() {
            const currentTotal = getSelectionTotal();
            const discountValue = toNumber(refs.discountAmount?.value);
            const payableAmount = Math.max(currentTotal - discountValue, 0);
            const discountPercentage = currentTotal > 0 ? ((Math.min(discountValue, currentTotal) / currentTotal) * 100).toFixed(2) : '0.00';

            if (refs.total) {
                refs.total.textContent = formatCurrency(currentTotal);
            }

            if (refs.total2) {
                refs.total2.textContent = formatCurrency(payableAmount);
            }

            if (refs.discountPercentage) {
                refs.discountPercentage.value = `${discountPercentage}%`;
            }

            const selectionCount = getCurrentSelectionSize();
            if (refs.billItemCount) refs.billItemCount.textContent = String(selectionCount);
            if (refs.selectedCount) {
                refs.selectedCount.textContent = `${selectionCount} selected`;
                refs.selectedCount.classList.toggle('has-items', selectionCount > 0);
            }

            if (isEditMode) {
                syncEditBillDisplay(currentTotal);
            }
            syncPaymentDisplay(payableAmount);
        }

        function roundMoney(value) {
            return Math.round(toNumber(value) * 100) / 100;
        }

        function getNetPayable() {
            const currentTotal = getSelectionTotal();
            return Math.max(roundMoney(currentTotal - toNumber(refs.discountAmount?.value)), 0);
        }

        function getSelectedPaymentMode() {
            return document.querySelector('input[name="payment-mode"]:checked')?.value || 'Cash';
        }

        // Received / due / status for the bill panel and the mobile action bar.
        function syncPaymentDisplay(netPayable = getNetPayable()) {
            const net = roundMoney(netPayable);

            if (refs.mobileNet) refs.mobileNet.textContent = formatCurrency(net);
            if (refs.submitAmount) refs.submitAmount.textContent = formatCurrency(net);
            syncSubmitReadyState();
            if (isEditMode) {
                syncEditPaymentDisplay(net);
                return;
            }
            if (!refs.amountPaid) return;

            if (state.paymentFollowsNet) {
                refs.amountPaid.value = net > 0 ? String(net) : '';
            }

            const paid = Math.min(Math.max(roundMoney(refs.amountPaid.value), 0), net);
            const due = roundMoney(Math.max(net - paid, 0));
            const status = net <= 0 || due <= 0 ? 'paid' : (paid > 0 ? 'partial' : 'unpaid');

            if (refs.dueAmount) refs.dueAmount.textContent = formatCurrency(due);
            if (refs.mobileDue) refs.mobileDue.textContent = formatCurrency(due);
            refs.mobileDueWrap?.classList.toggle('is-due', due > 0);
            if (refs.dueBox) {
                refs.dueBox.classList.toggle('is-due', due > 0);
                refs.dueBox.classList.toggle('is-paid', due <= 0);
            }
            if (refs.paymentStatusPill) {
                refs.paymentStatusPill.textContent = status === 'paid' ? 'Paid' : (status === 'partial' ? 'Partial' : 'Unpaid');
                refs.paymentStatusPill.classList.toggle('is-partial', status === 'partial');
                refs.paymentStatusPill.classList.toggle('is-unpaid', status === 'unpaid');
            }
            refs.payFullBtn?.classList.toggle('is-active', net > 0 && due <= 0);
            refs.payNoneBtn?.classList.toggle('is-active', net > 0 && paid <= 0);
        }

        // Save button glows once the minimum (patient name + one test) is filled.
        function syncSubmitReadyState() {
            if (!refs.submitBtn) return;
            if (isEditMode) {
                syncEditDirtyState();
                return;
            }
            const ready = Boolean(String(refs.patientName?.value || '').trim()) && getCurrentSelectionSize() > 0;
            refs.submitBtn.classList.toggle('is-ready', ready);
        }

        function applyDiscountPercent(pct) {
            if (!refs.discountAmount) return;
            const currentTotal = getSelectionTotal();
            const amount = roundMoney((currentTotal * toNumber(pct)) / 100);
            refs.discountAmount.value = amount > 0 ? String(amount) : '';
            refs.discountChips?.querySelectorAll('button[data-pct]').forEach((btn) => {
                btn.classList.toggle('is-active', toNumber(btn.dataset.pct) === toNumber(pct) && toNumber(pct) > 0);
            });
            syncDiscountDisplay();
        }

        function updateBookingMetaPeek() {
            if (!refs.bookingMetaPeek) return;
            const parts = [refs.bookingId?.value, refs.bookingDate?.value, refs.bookingTime?.value].filter(Boolean);
            refs.bookingMetaPeek.textContent = parts.length ? `· ${parts.join(' · ')}` : '';
        }

        // ---------- Returning patient lookup (by mobile number) ----------
        function renderPatientLookup(data) {
            const box = refs.patientLookup;
            if (!box) return;

            if (!data || !data.found) {
                box.hidden = true;
                box.innerHTML = '';
                return;
            }

            const lastVisit = data.lastVisitAt
                ? new Date(data.lastVisitAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
                : '';
            const dueHtml = toNumber(data.outstandingDue) > 0
                ? `<span class="nb-lookup-due" title="${escapeHtml((data.dueBookings || []).map((b) => `#${b.bookingId}: ₹${formatCurrency(b.dueAmount)}`).join('\n'))}">Pichla due ₹${formatCurrency(data.outstandingDue)}</span>`
                : '';

            box.innerHTML = `
                <i class="fas fa-user-check"></i>
                <span><strong>${escapeHtml(data.patient?.patientName || 'Patient')}</strong> · ${data.visits} visit${data.visits > 1 ? 's' : ''}${lastVisit ? ` · last ${escapeHtml(lastVisit)}` : ''}</span>
                ${dueHtml}
                <button type="button" data-action="fill-patient">Details bharein</button>
            `;
            box.hidden = false;
        }

        function fillPatientFromLookup() {
            const patient = state.patientLookupData?.patient;
            if (!patient) return;

            patientTitleController.hydratePatientFields({
                patientName: patient.patientName || '',
                gender: patient.gender || refs.patientGender?.value || 'Male',
            });
            const ageParts = parseAgeParts(patient.year);
            if (refs.ageValue && ageParts.ageValue) refs.ageValue.value = ageParts.ageValue;
            if (refs.ageUnit && ageParts.ageUnit) refs.ageUnit.value = ageParts.ageUnit;

            const doctorId = toId(patient.savedDoctorId);
            const hasDoctorOption = doctorId && refs.doctorSelect
                && Array.from(refs.doctorSelect.options).some((opt) => opt.value === doctorId);
            if (hasDoctorOption && refs.doctorSelect.value !== doctorId) {
                refs.doctorSelect.value = doctorId;
                refs.doctorSelect.dispatchEvent(new Event('change'));
            } else if (refs.doctorName && !refs.doctorName.value && patient.doctorName) {
                refs.doctorName.value = patient.doctorName;
            }

            if (refs.patientLookup) refs.patientLookup.hidden = true;
            refs.availableSearch?.focus();
        }

        async function runPatientLookup() {
            if (isEditMode || !refs.patientLookup) return;
            const digits = String(refs.patientPhone?.value || '').replace(/\D/g, '');
            if (digits.length < 10) {
                state.patientLookupPhone = '';
                state.patientLookupData = null;
                renderPatientLookup(null);
                return;
            }

            const phoneKey = digits.slice(-10);
            if (phoneKey === state.patientLookupPhone) return;
            state.patientLookupPhone = phoneKey;

            try {
                const response = await fetch(`${BASE}/api/v1/user/bookings/patient-lookup?phone=${encodeURIComponent(phoneKey)}`, {
                    credentials: 'include',
                    __topLoaderSilent: true,
                });
                const payload = await getResponseJson(response);
                if (!response.ok || state.patientLookupPhone !== phoneKey) return;
                state.patientLookupData = payload?.data || null;
                renderPatientLookup(state.patientLookupData);
            } catch (error) {
                logNonBlockingApiWarning('Patient lookup', error);
            }
        }

        // Page modals live inside the SPA content box, whose stacking context sits
        // below the app navbar/sidebar. Lift the content box while a modal is open.
        function bindModalElevation(modalEl, isOpen) {
            if (!modalEl || modalEl.dataset.lfElevationBound) return;
            modalEl.dataset.lfElevationBound = 'true';

            // The page is built in a staging container and moved later, so the host is
            // resolved at open time, not at bind time.
            let elevatedHost = null;
            let hostObserver = null;

            const release = () => {
                if (elevatedHost && !elevatedHost.querySelector('[data-lf-elevated="true"]')) {
                    elevatedHost.style.zIndex = '';
                }
                hostObserver?.disconnect();
                hostObserver = null;
                elevatedHost = null;
            };

            const sync = () => {
                const nowOpen = Boolean(isOpen(modalEl)) && modalEl.isConnected;
                modalEl.dataset.lfElevated = String(nowOpen);

                if (!nowOpen) {
                    release();
                    return;
                }

                const host = modalEl.closest('.content-box, #content-box');
                if (!host || host === elevatedHost) return;
                release();
                elevatedHost = host;
                host.style.zIndex = '200000';

                // Navigating away while the modal is open: drop the elevation.
                hostObserver = new MutationObserver(() => {
                    if (!modalEl.isConnected) {
                        modalEl.dataset.lfElevated = 'false';
                        release();
                    }
                });
                hostObserver.observe(host, { childList: true });
            };

            new MutationObserver(sync).observe(modalEl, { attributes: true, attributeFilter: ['class', 'style'] });
        }

        function fillBarcodePair(barcodeInput, confirmInput, generatedValue = '') {
            if (!barcodeInput || !confirmInput) return;

            const barcodeValue = barcodeInput.value.trim();
            const confirmValue = confirmInput.value.trim();

            if (!barcodeValue && !confirmValue && generatedValue) {
                barcodeInput.value = generatedValue;
                confirmInput.value = generatedValue;
                return;
            }

            if (!barcodeValue && confirmValue) {
                barcodeInput.value = confirmValue;
            } else if (barcodeValue && !confirmValue) {
                confirmInput.value = barcodeValue;
            }
        }

        function generateSampleBarcode() {
            return String(Math.floor(100000 + (Math.random() * 900000)));
        }

        function ensureBarcodeEngine() {
            if (window.LabFlowBarcode && window.LabFlowBarcode.__version === 2) {
                return Promise.resolve(window.LabFlowBarcode);
            }
            return new Promise((resolve, reject) => {
                const script = document.createElement('script');
                script.src = '/js/barcodePrintEngine.js?v=2';
                script.onload = () => resolve(window.LabFlowBarcode);
                script.onerror = () => reject(new Error('Barcode print engine could not be loaded.'));
                document.head.appendChild(script);
            });
        }

        let liveValidateTimer = null;
        function scheduleLiveBarcodeValidation() {
            if (liveValidateTimer) clearTimeout(liveValidateTimer);
            liveValidateTimer = setTimeout(() => {
                runLiveBarcodeValidation();
            }, 260);
        }

        async function runLiveBarcodeValidation() {
            if (!refs.tableBody) return;
            syncRowsFromDom();
            const codes = [];
            state.rowState.forEach((row) => {
                const c = String(row.barcodeId || row.confirmBarcodeId || '').trim();
                if (c) codes.push(c);
            });
            if (codes.length === 0) return;

            try {
                const excludeIds = [];
                if (isEditMode && state.booking?.bookingId) excludeIds.push(state.booking.bookingId);
                if (refs.bookingId?.value) excludeIds.push(refs.bookingId.value.trim());

                const res = await fetch(`${BASE}/api/v1/user/barcodes/validate`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({
                        barcodes: codes,
                        excludeBookingDocId: isEditMode ? toId(state.booking?._id) : null,
                        excludeBookingIds: excludeIds,
                    }),
                });
                const data = await res.json();
                if (!res.ok || !data?.results) return;

                Object.entries(data.results).forEach(([code, info]) => {
                    state.liveBarcodeValidation.set(code, info);
                });

                Array.from(refs.tableBody.querySelectorAll('tr[data-sample-type]')).forEach((tr) => {
                    const bInput = tr.querySelector('input[name="barcodeId"]');
                    const cInput = tr.querySelector('input[name="confirmBarcodeId"]');
                    const badgeEl = tr.querySelector('.lf-row-bc-status');
                    if (!bInput || !badgeEl) return;
                    const val = bInput.value.trim();
                    if (!val) {
                        badgeEl.innerHTML = '';
                        bInput.style.borderColor = '';
                        if (cInput) cInput.style.borderColor = '';
                        return;
                    }
                    const info = state.liveBarcodeValidation.get(val);
                    if (!info) return;
                    if (!info.valid) {
                        badgeEl.innerHTML = `<span style="display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:700;color:#dc2626;margin-top:2px;"><i class="fas fa-times-circle"></i> ${escapeHtml(info.message || info.label)}</span>`;
                        bInput.style.borderColor = '#dc2626';
                        if (cInput) cInput.style.borderColor = '#dc2626';
                    } else if (info.state === 'unused_pool') {
                        badgeEl.innerHTML = `<span style="display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:700;color:#059669;margin-top:2px;"><i class="fas fa-check-circle"></i> ${escapeHtml(info.label)}</span>`;
                        bInput.style.borderColor = '#10b981';
                        if (cInput) cInput.style.borderColor = '#10b981';
                    } else {
                        badgeEl.innerHTML = `<span style="display:inline-flex;align-items:center;gap:4px;font-size:11px;font-weight:600;color:#0284c7;margin-top:2px;"><i class="fas fa-check"></i> Available</span>`;
                        bInput.style.borderColor = '';
                        if (cInput) cInput.style.borderColor = '';
                    }
                });
            } catch (_err) {
                // Non-blocking live check
            }
        }

        async function allocateServerAutoBarcodesForRows(targetSampleType = null, { rows = null } = {}) {
            const targetRows = (rows || Array.from(state.rowState.values())).filter((r) => {
                if (r.readOnly) return false;
                if (targetSampleType) return r.sampleType === targetSampleType;
                return true;
            });
            if (targetRows.length === 0) {
                showMessage('Sabhi sample rows locked hain ya koi test select nahi hua hai.', 'error');
                return;
            }
            try {
                const res = await fetch(`${BASE}/api/v1/user/barcodes/next-auto`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({ count: targetRows.length }),
                });
                const data = await res.json();
                if (!res.ok || !Array.isArray(data?.barcodes) || data.barcodes.length === 0) {
                    throw new Error(data?.message || 'Auto barcode generate nahi ho saka.');
                }
                targetRows.forEach((row, idx) => {
                    const code = data.barcodes[idx] || generateSampleBarcode();
                    row.barcodeId = code;
                    row.confirmBarcodeId = code;
                });
                renderRows();
                scheduleLiveBarcodeValidation();
            } catch (err) {
                showMessage(err.message || 'Auto barcode generate nahi ho saka.', 'error');
            }
        }

        async function pickPrePrintedBarcodesForRows() {
            syncRowsFromDom();
            const targetRows = Array.from(state.rowState.values()).filter((r) => !r.readOnly);
            if (targetRows.length === 0) {
                showMessage('Pehle kam se kam ek test select kariye.', 'error');
                return;
            }
            const alreadyInDom = Array.from(state.rowState.values())
                .filter((r) => r.readOnly && r.barcodeId)
                .map((r) => r.barcodeId);

            try {
                const res = await fetch(`${BASE}/api/v1/user/barcodes/pick-unused`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    credentials: 'include',
                    body: JSON.stringify({
                        count: targetRows.length,
                        excludeBarcodes: alreadyInDom,
                    }),
                });
                const data = await res.json();
                if (!res.ok || !data?.success) {
                    throw new Error(data?.message || 'Unused pre-barcode fetch nahi ho saka.');
                }
                if (!Array.isArray(data.barcodes) || data.barcodes.length === 0) {
                    showMessage(data.message || 'Pool me unused pre-printed barcode nahi hai. Print Barcodes Studio se batch generate karein.', 'error');
                    return;
                }
                targetRows.forEach((row, idx) => {
                    if (data.barcodes[idx]) {
                        row.barcodeId = data.barcodes[idx];
                        row.confirmBarcodeId = data.barcodes[idx];
                    }
                });
                renderRows();
                scheduleLiveBarcodeValidation();
                if (data.barcodes.length < targetRows.length) {
                    showMessage(`Sirf ${data.barcodes.length} unused pre-barcode pool me mile. Baki rows ke liye Auto-Generate ya naya batch print karein.`, 'error');
                }
            } catch (err) {
                showMessage(err.message || 'Pre-printed barcode pick nahi ho saka.', 'error');
            }
        }

        async function openDraftOrSavedBookingBarcodeModal() {
            syncRowsFromDom();
            if (state.rowState.size === 0) {
                showMessage('Print karne ke liye pehle test aur barcode select karein.', 'error');
                return;
            }
            try {
                const engine = await ensureBarcodeEngine();
                const fields = getFormCommonFields();
                const genderShort = fields.gender ? String(fields.gender).trim().charAt(0).toUpperCase() : '';
                const ageGender = [fields.year, genderShort].filter(Boolean).join('/');
                const rawLabels = [];

                Array.from(state.rowState.values()).forEach((row, idx) => {
                    const code = String(row.barcodeId || row.confirmBarcodeId || '').trim();
                    if (!code) return;
                    rawLabels.push({
                        id: `draft_${idx}_${code}`,
                        labelType: 'patient_tube',
                        bookingId: fields.bookingId || '',
                        barcode: code,
                        patientName: fields.patientName || 'Walk-in Patient',
                        ageGender,
                        sampleType: row.sampleType,
                        vacutainer: engine.resolveVacutainerMeta(row.sampleType),
                        testsText: getUniqueStrings(row.testNames).join(', '),
                        dateTimeText: [fields.date, fields.time].filter(Boolean).join(' '),
                    });
                });

                if (rawLabels.length === 0) {
                    showMessage('Pehle sample rows me Barcode ID enter ya Auto-Generate karein.', 'error');
                    return;
                }

                await engine.openBookingPrintModal({
                    title: isEditMode ? `Print Tube Barcodes — #${fields.bookingId}` : 'Preview & Print Tube Barcodes',
                    rawLabels,
                });
            } catch (err) {
                showMessage(err.message || 'Barcode print dialog open nahi ho saka.', 'error');
            }
        }

        function injectSmartBarcodeToolbar() {
            const detailsSection = refs.tableBody?.closest('.details-section');
            if (!detailsSection || detailsSection.querySelector('#lf-booking-barcode-bar')) return;

            if (!document.getElementById('lf-booking-barcode-styles')) {
                const st = document.createElement('style');
                st.id = 'lf-booking-barcode-styles';
                st.textContent = `
                    .lf-bk-bc-bar {
                        display: flex;
                        align-items: center;
                        justify-content: space-between;
                        gap: 6px;
                        flex-wrap: wrap;
                        padding: 8px 10px;
                        margin-bottom: 10px;
                        border-radius: 8px;
                        background: #eff6ff;
                        border: 1px solid #bfdbfe;
                    }
                    .lf-bk-bc-btn {
                        display: inline-flex;
                        align-items: center;
                        gap: 5px;
                        padding: 5px 9px;
                        border-radius: 6px;
                        font-size: 11.5px;
                        font-weight: 700;
                        border: 1px solid #cbd5e1;
                        background: #ffffff;
                        color: #1e293b;
                        cursor: pointer;
                        transition: all 0.14s ease;
                    }
                    .lf-bk-bc-btn:hover {
                        border-color: #2563eb;
                        color: #2563eb;
                    }
                    .lf-bk-bc-btn.primary {
                        background: #2563eb;
                        border-color: #2563eb;
                        color: #ffffff;
                    }
                    .lf-bk-bc-btn.emerald {
                        background: #059669;
                        border-color: #059669;
                        color: #ffffff;
                    }
                    .lf-submit-row-wrap {
                        display: flex;
                        align-items: center;
                        gap: 10px;
                        flex-wrap: wrap;
                        margin-top: 8px;
                    }
                    .lf-submit-print-btn {
                        padding: 11px 20px;
                        border-radius: 8px;
                        border: 1px solid #059669;
                        background: linear-gradient(135deg, #059669 0%, #047857 100%);
                        color: #ffffff;
                        font-weight: 700;
                        font-size: 0.95rem;
                        cursor: pointer;
                        display: inline-flex;
                        align-items: center;
                        gap: 8px;
                        box-shadow: 0 4px 12px rgba(5, 150, 105, 0.22);
                    }
                    .lf-submit-print-btn:hover {
                        filter: brightness(1.05);
                    }
                `;
                document.head.appendChild(st);
            }

            const bar = document.createElement('div');
            bar.id = 'lf-booking-barcode-bar';
            bar.className = 'lf-bk-bc-bar';
            bar.innerHTML = `
                <label style="display:inline-flex;align-items:center;gap:6px;font-size:11.5px;font-weight:700;color:#1e40af;cursor:pointer;margin:0;" title="USB Barcode Gun: Scan once into Barcode ID to auto-confirm & jump straight to next sample tube">
                    <input type="checkbox" id="lf-fast-scan-chk" ${state.fastScanMode ? 'checked' : ''} style="width:14px;height:14px;margin:0;">
                    <span><i class="fas fa-bolt"></i> 1-Scan Fast Gun</span>
                </label>
                <div style="display:flex;gap:5px;flex-wrap:wrap;">
                    <button type="button" class="lf-bk-bc-btn emerald" id="lf-pick-prebarcode-btn" title="Fill with next unused barcode from your Pre-Printed Pool">
                        <i class="fas fa-tag"></i> Pick Pre-Barcode
                    </button>
                    <button type="button" class="lf-bk-bc-btn primary" id="lf-auto-seq-btn" title="Auto-generate unique sequential barcodes">
                        <i class="fas fa-magic"></i> Auto-Generate
                    </button>
                    <button type="button" class="lf-bk-bc-btn" id="lf-print-draft-btn" title="Print sample tube stickers for this patient">
                        <i class="fas fa-print"></i> Print Labels
                    </button>
                    <button type="button" class="lf-bk-bc-btn" id="lf-open-studio-btn" title="Open Bulk Pre-Printed Barcode Studio">
                        <i class="fas fa-barcode"></i> Studio
                    </button>
                </div>
            `;

            const tableEl = detailsSection.querySelector('table');
            const tableAnchor = tableEl?.closest('.nb-table-wrap') || tableEl;
            if (tableAnchor && tableAnchor.parentNode) {
                tableAnchor.parentNode.insertBefore(bar, tableAnchor);
            } else {
                detailsSection.prepend(bar);
            }

            bar.querySelector('#lf-fast-scan-chk')?.addEventListener('change', (e) => {
                state.fastScanMode = e.target.checked;
                try {
                    localStorage.setItem('lf_fast_scan_mode', String(state.fastScanMode));
                } catch (_e) {}
            });
            bar.querySelector('#lf-pick-prebarcode-btn')?.addEventListener('click', pickPrePrintedBarcodesForRows);
            bar.querySelector('#lf-auto-seq-btn')?.addEventListener('click', () => allocateServerAutoBarcodesForRows(null));
            bar.querySelector('#lf-print-draft-btn')?.addEventListener('click', openDraftOrSavedBookingBarcodeModal);
            bar.querySelector('#lf-open-studio-btn')?.addEventListener('click', () => {
                if (typeof window.loadPage === 'function') {
                    window.loadPage('barcodeManager');
                }
            });

            // Add "Submit & Print Barcodes" button beside #submit-btn
            if (refs.submitBtn && !document.getElementById('submit-and-print-btn')) {
                const submitPrintBtn = document.createElement('button');
                submitPrintBtn.type = 'button';
                submitPrintBtn.id = 'submit-and-print-btn';
                submitPrintBtn.className = 'lf-submit-print-btn';
                submitPrintBtn.innerHTML = `<i class="fas fa-print"></i> ${isEditMode ? 'Update & Print Barcodes' : 'Submit & Print Barcodes'}`;
                refs.submitBtn.insertAdjacentElement('afterend', submitPrintBtn);
                // New Booking stacks both buttons full-width in the bill card; the
                // side margin there pushed Save past the card edge.
                if (!refs.submitBtn.closest('.nb-bill')) {
                    refs.submitBtn.style.marginRight = '10px';
                }

                submitPrintBtn.addEventListener('click', () => {
                    if (isEditMode) {
                        submitEditedBooking({ printAfterSave: true });
                    } else {
                        submitNewBooking({ printAfterSave: true });
                    }
                });
            }

            // Load tenant autoPromptAfterBooking preference non-blockingly
            ensureBarcodeEngine()
                .then((eng) => eng.fetchSettings(false))
                .then((res) => {
                    state.autoPromptAfterBooking = Boolean(res?.settings?.autoPromptAfterBooking);
                })
                .catch(() => {});
        }

        function rebuildRowsFromSelection() {
            const previousRows = cloneItemsMap(state.rowState);
            const nextRows = new Map();

            getCurrentSelectedItems().forEach((item) => {
                const sampleTypes = normalizeSampleTypeList(
                    item.sampleTypes.length > 0 ? item.sampleTypes : ['Unknown']
                );

                sampleTypes.forEach((sampleType) => {
                    const normalizedSample = String(sampleType || 'Unknown').trim() || 'Unknown';
                    let existingRow = nextRows.get(normalizedSample);

                    if (!existingRow) {
                        const previousRow = previousRows.get(normalizedSample);
                        existingRow = previousRow
                            ? {
                                ...previousRow,
                                sampleType: normalizedSample,
                                ids: [],
                                testNames: [],
                            }
                            : {
                                sampleType: normalizedSample,
                                barcodeId: '',
                                confirmBarcodeId: '',
                                ids: [],
                                testNames: [],
                                readOnly: false,
                            };
                    }

                    // A collected tube keeps its barcode. Only the same sample type
                    // matches: a new sample type always gets its own tube (it used
                    // to borrow the only existing barcode and the save then failed
                    // with "same barcode, different sample").
                    const lockedBarcode = state.existingSampleBarcodes.get(normalizedSample)
                        || state.existingSampleBarcodes.get(normalizedSample.toLowerCase())
                        || '';
                    if (lockedBarcode) {
                        existingRow.originalBarcode = lockedBarcode;
                        const unlocked = isEditMode && state.unlockedSamples.has(normalizedSample.toLowerCase());
                        if (!unlocked) {
                            existingRow.barcodeId = lockedBarcode;
                            existingRow.confirmBarcodeId = lockedBarcode;
                            existingRow.readOnly = true;
                        } else {
                            existingRow.readOnly = false;
                            if (!previousRows.has(normalizedSample)) {
                                existingRow.barcodeId = lockedBarcode;
                                existingRow.confirmBarcodeId = lockedBarcode;
                            }
                        }
                    }

                    const collectionName = item.collectionName || getSelectedGroupItemCollection(item.itemType);
                    const rowItemKey = `${collectionName}:${toId(item.itemId)}`;
                    const existingRowItemKeys = new Set(
                        ensureArray(existingRow.ids).map((entry) => `${entry?.collectionName}:${toId(entry?.id)}`)
                    );

                    if (!existingRowItemKeys.has(rowItemKey)) {
                        existingRow.ids.push({
                            id: item.itemId,
                            collectionName,
                        });
                    }

                    if (item.itemName && !existingRow.testNames.includes(item.itemName)) {
                        existingRow.testNames.push(item.itemName);
                    }

                    nextRows.set(normalizedSample, existingRow);
                });
            });

            if (resolveTenantModelType() === '1layer') {
                nextRows.forEach((row) => {
                    if (!row.readOnly && !row.barcodeId && !row.confirmBarcodeId) {
                        const autoValue = generateSampleBarcode();
                        row.barcodeId = autoValue;
                        row.confirmBarcodeId = autoValue;
                    }
                });
            }

            state.rowState = nextRows;
        }

        // Imaging studies (X-Ray, ultrasound, CT ...) have no specimen tube. Their
        // row still carries the tests, so it gets a unique auto ID once, instead
        // of asking staff to scan a barcode that does not exist.
        const IMAGING_SAMPLE_KEYS = new Set(['x-ray', 'xray', 'ultrasound', 'usg', 'ct scan', 'ct', 'mri', 'mammography', 'dexa', 'radiology']);
        function autoFillImagingRows() {
            const present = new Set(Array.from(state.rowState.values()).map((r) => String(r.sampleType || '').trim().toLowerCase()));
            state.imagingAutoTried.forEach((key) => { if (!present.has(key)) state.imagingAutoTried.delete(key); });
            const pending = Array.from(state.rowState.values()).filter((r) => {
                const key = String(r.sampleType || '').trim().toLowerCase();
                return !r.readOnly && !r.barcodeId && !r.confirmBarcodeId
                    && IMAGING_SAMPLE_KEYS.has(key) && !state.imagingAutoTried.has(key);
            });
            if (pending.length === 0) return;
            pending.forEach((r) => state.imagingAutoTried.add(String(r.sampleType).trim().toLowerCase()));
            allocateServerAutoBarcodesForRows(null, { rows: pending });
        }

        function renderRows() {
            if (!refs.tableBody) return;

            clearNode(refs.tableBody);
            rebuildRowsFromSelection();

            if (state.rowState.size === 0) {
                refs.tableBody.innerHTML = '<tr><td colspan="4" class="no-sample">No Sample Selected</td></tr>';
                return;
            }

            let index = 1;
            Array.from(state.rowState.values()).forEach((row) => {
                const tr = document.createElement('tr');
                tr.setAttribute('data-sample-type', row.sampleType);
                tr.setAttribute('data-test-data', JSON.stringify(row.ids || []));

                const barcodeValue = row.barcodeId || '';
                const confirmValue = row.confirmBarcodeId || '';
                const inputStyle = row.readOnly
                    ? 'background-color:#3333331c;cursor:not-allowed;'
                    : '';

                const vacMeta = window.LabFlowBarcode?.resolveVacutainerMeta
                    ? window.LabFlowBarcode.resolveVacutainerMeta(row.sampleType)
                    : null;
                const capBadgeHtml = vacMeta
                    ? `<div style="margin-top:3px;"><span style="display:inline-block;font-size:10px;font-weight:800;padding:1px 6px;border-radius:99px;background:${vacMeta.hex}18;color:${vacMeta.hex};border:1px solid ${vacMeta.hex}44;">${escapeHtml(vacMeta.code)} • ${escapeHtml(vacMeta.cap)}</span></div>`
                    : '';

                let editRowTag = '';
                let editRowToggle = '';
                if (isEditMode) {
                    const sampleKey = String(row.sampleType || '').toLowerCase();
                    if (row.originalBarcode) {
                        const changed = !row.readOnly && row.barcodeId && row.barcodeId !== row.originalBarcode;
                        editRowTag = changed
                            ? `<div><span class="eb-row-tag is-changed"><i class="fas fa-pen"></i> Was ${escapeHtml(row.originalBarcode)}</span></div>`
                            : '<div><span class="eb-row-tag is-collected"><i class="fas fa-vial"></i> Collected</span></div>';
                        if (editPerm('canEditBarcodes')) {
                            editRowToggle = row.readOnly
                                ? `<button type="button" class="eb-bc-toggle" data-action="unlock-barcode" data-sample="${escapeHtml(sampleKey)}" title="Is tube ka barcode badlein"><i class="fas fa-pen"></i> Change</button>`
                                : `<button type="button" class="eb-bc-toggle" data-action="relock-barcode" data-sample="${escapeHtml(sampleKey)}" title="Purana barcode wapas lagayein"><i class="fas fa-undo"></i> Undo</button>`;
                        }
                    } else {
                        editRowTag = '<div><span class="eb-row-tag is-new"><i class="fas fa-plus"></i> New tube</span></div>';
                    }
                }

                tr.innerHTML = `
                    <td>${index}</td>
                    <td>
                        <div style="font-weight:700;">${escapeHtml(row.sampleType)}</div>
                        ${capBadgeHtml}
                        ${editRowTag}
                    </td>
                    <td>
                        <div style="display:flex;align-items:center;gap:4px;">
                            <input type="text" name="barcodeId" placeholder="Scan or Enter Barcode" value="${escapeHtml(barcodeValue)}" ${row.readOnly ? 'readonly' : ''} style="margin-bottom:4px;${inputStyle}">
                            ${!row.readOnly ? `<button type="button" class="lf-row-auto-btn" title="Auto-generate unique barcode for this tube" style="height:34px;padding:0 8px;margin-bottom:4px;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;color:#2563eb;cursor:pointer;flex-shrink:0;"><i class="fas fa-magic"></i></button>` : ''}
                            ${editRowToggle}
                        </div>
                        <input type="text" name="confirmBarcodeId" placeholder="Confirm Barcode" value="${escapeHtml(confirmValue)}" ${row.readOnly ? 'readonly' : ''} style="margin-bottom:2px;${inputStyle}">
                        <div class="lf-row-bc-status"></div>
                    </td>
                    <td>${escapeHtml(Array.from(new Set(row.testNames || [])).join(', '))}</td>
                `;

                const barcodeInput = tr.querySelector('input[name="barcodeId"]');
                const confirmInput = tr.querySelector('input[name="confirmBarcodeId"]');
                const autoRowBtn = tr.querySelector('.lf-row-auto-btn');

                const syncRow = () => {
                    fillBarcodePair(barcodeInput, confirmInput);
                    row.barcodeId = barcodeInput.value.trim();
                    row.confirmBarcodeId = confirmInput.value.trim();
                    scheduleLiveBarcodeValidation();
                };

                if (!row.readOnly) {
                    barcodeInput.addEventListener('blur', syncRow);
                    confirmInput.addEventListener('blur', syncRow);
                    barcodeInput.addEventListener('input', () => {
                        if (state.fastScanMode) {
                            confirmInput.value = barcodeInput.value.trim();
                            row.confirmBarcodeId = confirmInput.value;
                        }
                        row.barcodeId = barcodeInput.value.trim();
                        scheduleLiveBarcodeValidation();
                    });
                    autoRowBtn?.addEventListener('click', () => {
                        allocateServerAutoBarcodesForRows(row.sampleType);
                    });
                    if (isEditMode) {
                        barcodeInput.addEventListener('input', () => syncEditDirtyState());
                        confirmInput.addEventListener('input', () => syncEditDirtyState());
                    }
                }

                refs.tableBody.appendChild(tr);
                index += 1;
            });

            scheduleLiveBarcodeValidation();
            if (isEditMode) syncEditDirtyState();
            autoFillImagingRows();
        }

        // ---- Test search ---------------------------------------------------
        // One box finds an item by its name, short name, booking code, other
        // names (aliases), sample type or category. It understands
        // "xray" / "x ray" / "x-ray", "usg" = ultrasound, "cbc", "lft", words
        // in any order, Hindi words and small typos
        // (public/js/lfTestSearch.js). If that script did not load, the old
        // substring search below is used.
        const SEARCH_RESULT_LIMIT = 300;
        const searchIndexCache = { items: null, index: null };

        function getTestSearch() {
            const engine = window.LFTestSearch;
            return engine && typeof engine.createIndex === 'function' ? engine : null;
        }

        function getSearchFields(item) {
            return {
                name: item.itemName,
                shortName: item.shortName,
                code: item.bookingCode,
                aliases: item.aliases,
                tags: [
                    ...ensureArray(item.sampleTypes),
                    ...ensureArray(item.searchTags),
                    item.selectedViaGroupName,
                    item.itemType,
                ].filter(Boolean),
                rank: item.searchRank,
            };
        }

        // Built once per catalog (the catalog array is replaced on refresh).
        function getCatalogSearchIndex() {
            const engine = getTestSearch();
            if (!engine) return null;
            if (searchIndexCache.items !== state.catalogItems) {
                searchIndexCache.items = state.catalogItems;
                searchIndexCache.index = engine.createIndex(state.catalogItems, getSearchFields);
            }
            return searchIndexCache.index;
        }

        // Keeps the list's own order; only drops what does not match.
        function filterBySearch(list, query, getFields) {
            const engine = getTestSearch();
            if (!query || !engine) return null;
            const hits = new Set(engine.filterList(list, query, getFields));
            return list.filter((entry) => hits.has(entry));
        }

        function highlightSearchText(text, query) {
            const engine = getTestSearch();
            if (!query || !engine || typeof engine.highlight !== 'function') return escapeHtml(text);
            return engine.highlight(text, query, { open: '<mark class="lf-ts-mark">', close: '</mark>' });
        }

        function ensureSearchStyles() {
            if (document.getElementById('lf-test-search-style')) return;
            const style = document.createElement('style');
            style.id = 'lf-test-search-style';
            style.textContent = [
                'mark.lf-ts-mark{background:rgba(250,204,21,.38);color:inherit;padding:0 1px;border-radius:3px;}',
                '.lf-ts-via{font-style:italic;opacity:.85;}',
                '.lf-ts-hint{cursor:default!important;font-size:12px;opacity:.8;font-style:italic;}',
            ].join('');
            document.head.appendChild(style);
        }

        function scoreSearchMatch(item, query) {
            if (!query) return 0;
            const q = query.trim().toLowerCase();
            const sName = String(item.shortName || '').trim().toLowerCase();
            const iName = String(item.itemName || '').trim().toLowerCase();
            const bCode = String(item.bookingCode || '').trim().toLowerCase();

            // 1. Exact match on Short Name (Highest priority - e.g. "LIPID" matches "LIPID PROFILE (LIPID)")
            if (sName && sName === q) return 10000;
            // 2. Short Name starts with query (e.g. "LIP" matches "LIPID")
            if (sName && sName.startsWith(q)) return 8000;
            // 3. Exact booking code match
            if (bCode && bCode === q) return 7000;
            // 4. Short Name contains query
            if (sName && sName.includes(q)) return 6000;
            // 5. Exact match on full Item Name
            if (iName === q) return 5000;
            // 6. Item Name starts with query (e.g. "Lipid Profile" when searching "lipid")
            if (iName.startsWith(q)) return 4000;
            // 7. Individual word in Item Name equals query or starts with query
            const words = iName.split(/[^a-z0-9]+/);
            if (words.some(w => w === q)) return 3000;
            if (words.some(w => w.startsWith(q))) return 2000;
            // 8. Panels / Packages slight boost over individual minor parameters if matched
            let boost = 0;
            if (item.itemType === 'panel') boost = 150;
            if (item.itemType === 'package') boost = 100;
            // 9. Item Name substring match
            if (iName.includes(q)) return 1000 + boost;
            // 10. Default substring search match
            return 100 + boost;
        }

        // [{ item, via, fuzzy }] best first. via: the other name that matched
        // when the item's own name did not; fuzzy: matched only with a typo.
        function searchAvailableItems(query = String(refs.availableSearch?.value || '').trim().toLowerCase()) {
            const blockedKeys = new Set([
                ...Array.from(state.lockedItems.keys()),
                ...Array.from(state.newSelectedItems.keys()),
            ]);
            const isOpen = (item) => !blockedKeys.has(buildItemKey(item.itemType, item.itemId));

            if (!query) {
                return state.catalogItems.filter(isOpen).map((item) => ({ item, via: null, fuzzy: false }));
            }

            const index = getCatalogSearchIndex();
            if (index) {
                try {
                    return index.search(query, { filter: isOpen, limit: SEARCH_RESULT_LIMIT });
                } catch (error) {
                    console.error('Test search failed, using the simple search:', error);
                }
            }

            const matched = state.catalogItems.filter((item) => {
                if (!isOpen(item)) {
                    return false;
                }

                const searchPool = [
                    item.itemName,
                    item.shortName,
                    item.itemType,
                    item.bookingCode,
                    ensureArray(item.sampleTypes).join(', '),
                    ensureArray(item.aliases).join(', '),
                    ensureArray(item.searchTags).join(', '),
                ].join(' ').toLowerCase();

                return searchPool.includes(query);
            });

            // Sort matched items by Short Name & relevance priority
            return matched.sort((a, b) => {
                const scoreA = scoreSearchMatch(a, query);
                const scoreB = scoreSearchMatch(b, query);
                if (scoreB !== scoreA) {
                    return scoreB - scoreA;
                }
                return String(a.itemName || '').localeCompare(String(b.itemName || ''));
            }).map((item) => ({ item, via: null, fuzzy: false }));
        }

        function getFilteredAvailableItems(query = String(refs.availableSearch?.value || '').trim().toLowerCase()) {
            return searchAvailableItems(query).map((result) => result.item);
        }

        function getFilteredSelectedItems(query = String(refs.selectedSearch?.value || '').trim().toLowerCase()) {
            const canRemoveBooked = isEditMode && editPerm('canRemoveBookedTests');
            const lockedItems = Array.from(state.lockedItems.values()).map((item) => ({
                ...item,
                isLocked: true,
                isExisting: true,
                isRemovable: canRemoveBooked,
            }));
            const newItems = Array.from(state.newSelectedItems.values()).map((item) => ({
                ...item,
                isLocked: false,
                isExisting: false,
                isRemovable: true,
            }));
            // removed booked items stay listed (struck through) so they can be undone
            const removedItems = isEditMode
                ? Array.from(state.removedItems.values()).map((item) => ({
                    ...item,
                    isLocked: false,
                    isExisting: true,
                    isRemoved: true,
                    isRemovable: false,
                }))
                : [];

            const allItems = [...lockedItems, ...newItems, ...removedItems];
            const found = filterBySearch(allItems, query, getSearchFields);
            if (found) return found;

            return allItems.filter((item) => {
                if (!query) return true;

                const searchPool = [
                    item.itemName,
                    item.shortName,
                    item.itemType,
                    item.bookingCode,
                    item.selectedViaGroupName,
                    ensureArray(item.sampleTypes).join(', '),
                ].join(' ').toLowerCase();

                return searchPool.includes(query);
            });
        }

        function getFilteredGroups(query = String(refs.groupSearch?.value || '').trim().toLowerCase()) {
            const found = filterBySearch(getEditableGroups(), query, (group) => ({
                name: group.name,
                tags: [
                    group.description,
                    ...ensureArray(group.items).map((item) => item.itemName),
                    ...ensureArray(group.items).map((item) => item.shortName),
                    ...ensureArray(group.items).map((item) => (item.bookingCode ? String(item.bookingCode) : '')),
                ].filter(Boolean),
            }));
            if (found) return found;

            return getEditableGroups().filter((group) => {
                if (!query) return true;

                const searchPool = [
                    group.name,
                    group.description,
                    ensureArray(group.items).map((item) => `${item.itemName} ${item.bookingCode || ''}`).join(' '),
                ].join(' ').toLowerCase();

                return searchPool.includes(query);
            });
        }

        function parseQuickCodeInput(query) {
            const text = String(query || '').trim();
            if (!text || !text.includes('/')) {
                return [];
            }

            const parts = text
                .split('/')
                .map((part) => part.trim())
                .filter(Boolean);

            if (parts.length === 0 || parts.some((part) => !/^\d+$/.test(part))) {
                return [];
            }

            return [...new Set(parts.map((part) => Number(part)).filter((part) => Number.isFinite(part)))];
        }

        function selectItemsByQuickCodes(rawQuery) {
            const quickCodes = parseQuickCodeInput(rawQuery);
            if (quickCodes.length === 0) {
                return 0;
            }

            let addedCount = 0;
            state.catalogItems.forEach((item) => {
                if (!quickCodes.includes(Number(item.bookingCode))) {
                    return;
                }

                if (addItemToSelection(item, { skipRender: true })) {
                    addedCount += 1;
                }
            });

            if (addedCount > 0) {
                renderEverything();
                resetSearchInput(refs.availableSearch);
            }

            return addedCount;
        }

        function renderAvailableItems() {
            if (!refs.availableList) return;

            // Typing before the catalog has arrived: keep the loader, not
            // "No matching items" (the search runs once the list is here).
            if (state.catalogLoading && state.catalogItems.length === 0) {
                return;
            }

            const query = String(refs.availableSearch?.value || '').trim().toLowerCase();
            const results = searchAvailableItems(query);

            if (results.length === 0) {
                refs.availableList.innerHTML = '<span class="tests-name-option" style="cursor:default;">No matching items found</span>';
                return;
            }

            ensureSearchStyles();
            const onlyTypos = Boolean(query) && results.every((result) => result.fuzzy);
            const hint = onlyTypos
                ? '<span class="tests-name-option lf-ts-hint">Exact naam nahi mila — milte-julte items:</span>'
                : '';

            refs.availableList.innerHTML = hint + results.map(({ item, via }) => {
                const key = buildItemKey(item.itemType, item.itemId);
                const nameHtml = `${highlightSearchText(item.itemName, query)}${item.shortName ? ` (${highlightSearchText(item.shortName, query)})` : ''}`;
                const viaHtml = via ? `<small class="lf-ts-via">Also: ${highlightSearchText(via, query)}</small>` : '';
                const sampleText = ensureArray(item.sampleTypes).join(', ') || '-';
                const sourceLabel = item.rateSource === 'doctor-rate-card' ? 'Doctor Price' : 'Default Price';
                const codeLabel = item.bookingCode ? ` | Code ${item.bookingCode}` : '';
                const removedBooked = isEditMode ? state.removedItems.get(key) : null;
                if (removedBooked) {
                    // taking it back restores the booked line at its booked price
                    return `
                    <span class="tests-name-option" data-action="select-item" data-item-key="${escapeHtml(key)}" style="justify-content:space-between;gap:10px;">
                        <span style="display:flex;flex-direction:column;">
                            <strong>${nameHtml}</strong>
                            ${viaHtml}
                            <small><span class="eb-tag is-restore">Was booked</span>Click to restore at booked price</small>
                        </span>
                        <span>Rs. ${formatCurrency(getItemEffectivePrice(removedBooked))}</span>
                    </span>
                `;
                }
                return `
                    <span class="tests-name-option" data-action="select-item" data-item-key="${escapeHtml(key)}" style="justify-content:space-between;gap:10px;">
                        <span style="display:flex;flex-direction:column;">
                            <strong>${nameHtml}</strong>
                            ${viaHtml}
                            <small>${escapeHtml(item.itemType)} | ${escapeHtml(sampleText)} | ${escapeHtml(sourceLabel)}${escapeHtml(codeLabel)}</small>
                        </span>
                        <span>Rs. ${formatCurrency(item.price)}</span>
                    </span>
                `;
            }).join('');
        }

        function renderSelectedItems() {
            if (!refs.selectedList) return;

            const query = String(refs.selectedSearch?.value || '').trim().toLowerCase();
            const selectedItems = getFilteredSelectedItems(query);

            if (selectedItems.length === 0) {
                refs.selectedList.innerHTML = '<span class="realSelectedTests" style="cursor:default;">No items selected</span>';
                return;
            }

            if (isEditMode) {
                refs.selectedList.innerHTML = selectedItems.map(renderEditSelectedItem).join('');
                return;
            }

            refs.selectedList.innerHTML = selectedItems.map((item) => {
                const key = buildItemKey(item.itemType, item.itemId);
                const badgeParts = [];
                if (item.isExisting) {
                    badgeParts.push('Already booked');
                }
                if (item.selectedViaGroupName) {
                    badgeParts.push(item.selectedViaGroupName);
                } else if (item.isRemovable) {
                    badgeParts.push('Click to remove');
                }
                const badgeText = badgeParts.join(' | ') || 'Selected';
                const sourceLabel = item.rateSource === 'doctor-rate-card' ? 'Doctor Price' : 'Default Price';

                return `
                    <span
                        class="realSelectedTests"
                        data-action="${item.isRemovable ? 'remove-item' : 'locked-item'}"
                        data-item-key="${escapeHtml(key)}"
                        style="justify-content:space-between;gap:10px;${item.isRemovable ? '' : 'opacity:0.7;cursor:default;'}"
                    >
                        <span style="display:flex;flex-direction:column;">
                            <strong>${escapeHtml(item.itemName || key)}${item.shortName ? ` (${escapeHtml(item.shortName)})` : ''}</strong>
                            <small>${escapeHtml(item.itemType)} | ${escapeHtml(sourceLabel)} | ${escapeHtml(badgeText)}</small>
                        </span>
                        <span>Rs. ${formatCurrency(item.price)}</span>
                    </span>
                `;
            }).join('');
        }

        function renderGroups() {
            if (!refs.groupList) return;

            const query = String(refs.groupSearch?.value || '').trim().toLowerCase();
            const groups = getFilteredGroups(query);

            if (state.supportsAdvancedBookingApi === false) {
                refs.groupList.innerHTML = '<span style="cursor:default;">Quick groups updated app build ke baad available honge.</span>';
                return;
            }

            if (groups.length === 0) {
                refs.groupList.innerHTML = '<span style="cursor:default;">No matching groups found</span>';
                return;
            }

            refs.groupList.innerHTML = groups.map((group) => `
                <span data-action="apply-group" data-group-id="${escapeHtml(toId(group._id))}" style="justify-content:space-between;gap:10px;">
                    <span style="display:flex;flex-direction:column;">
                        <strong>${escapeHtml(group.name || '')}</strong>
                        <small>Global Group | ${ensureArray(group.items).length} items</small>
                    </span>
                    <span>Add</span>
                </span>
            `).join('');
        }

        function renderEverything() {
            renderAvailableItems();
            renderSelectedItems();
            renderGroups();
            renderRows();
            syncDiscountDisplay();
        }
        function enrichLockedItemsFromCatalog() {
            state.lockedItems.forEach((item, key) => {
                const catalogItem = state.catalogMap.get(key);
                if (!catalogItem) return;

                const catalogSampleTypes = ensureArray(catalogItem.sampleTypes).filter(Boolean);
                const mergedSampleTypes = (item.sampleTypes && item.sampleTypes.length > 0)
                    ? item.sampleTypes
                    : catalogSampleTypes;

                if (isEditMode) {
                    // The catalog only fills gaps: a booked line keeps its booked
                    // price and rate source (it used to show today's price).
                    state.lockedItems.set(key, {
                        ...item,
                        itemName: item.itemName || catalogItem.itemName,
                        shortName: item.shortName || catalogItem.shortName,
                        bookingCode: catalogItem.bookingCode ?? item.bookingCode ?? null,
                        collectionName: item.collectionName || catalogItem.collectionName,
                        sampleTypes: mergedSampleTypes,
                    });
                    return;
                }

                state.lockedItems.set(key, {
                    ...item,
                    ...catalogItem,
                    sampleTypes: mergedSampleTypes,
                    selectedViaGroupId: item.selectedViaGroupId || catalogItem.selectedViaGroupId || '',
                    selectedViaGroupName: item.selectedViaGroupName || catalogItem.selectedViaGroupName || '',
                });
            });
        }

        function reconcileNewSelectionWithCatalog() {
            const removedNames = [];
            const nextSelectedItems = new Map();

            state.newSelectedItems.forEach((item) => {
                const key = buildItemKey(item.itemType, item.itemId);
                const catalogItem = state.catalogMap.get(key);

                if (!catalogItem) {
                    removedNames.push(item.itemName || key);
                    return;
                }

                nextSelectedItems.set(key, {
                    ...catalogItem,
                    selectedViaGroupId: item.selectedViaGroupId || '',
                    selectedViaGroupName: item.selectedViaGroupName || '',
                });
            });

            state.newSelectedItems = nextSelectedItems;

            if (removedNames.length > 0) {
                showMessage(`${removedNames.join(', ')} selected doctor ki price list me available nahi tha, isliye remove kar diya gaya.`, 'error');
            }
        }

        function setCatalogLoadingState(isLoading) {
            if (!refs.availableList) return;
            if (isLoading) {
                refs.availableList.innerHTML = `
                    <div class="catalog-loading-buffer">
                        <div class="catalog-buffer-spinner"></div>
                        <span>Loading tests, panels &amp; packages...</span>
                    </div>
                `;
                if (refs.groupList && state.supportsAdvancedBookingApi !== false) {
                    refs.groupList.innerHTML = `
                        <div class="catalog-loading-buffer">
                            <div class="catalog-buffer-spinner"></div>
                            <span>Loading quick groups...</span>
                        </div>
                    `;
                }
            }
        }

        // ---- Catalog loading ----------------------------------------------
        // Every load gets a sequence number and an AbortController: a newer
        // load (doctor or franchisee changed) aborts the older one, and an
        // answer that is no longer the latest is dropped, so an old doctor's
        // prices can never land after the new doctor's.
        let catalogSeq = 0;
        let catalogController = null;
        let restoreSearchPlaceholder = null;

        function beginCatalogLoad({ keepContent = false } = {}) {
            state.catalogLoading = true;
            state.catalogFresh = false;
            state.catalogFailed = false;
            refs.availableList?.setAttribute('aria-busy', 'true');
            if (!keepContent) {
                setCatalogLoadingState(true);
            }
            if (!state.catalogItems.length && refs.availableSearch && !restoreSearchPlaceholder && window.LFRegion?.markInputPending) {
                // the search box stays usable: typed text and Enter wait for the list
                restoreSearchPlaceholder = window.LFRegion.markInputPending(refs.availableSearch, 'Loading tests… you can start typing');
            }
            refreshSubmitGate();
        }

        function endCatalogLoad() {
            state.catalogLoading = false;
            refs.availableList?.removeAttribute('aria-busy');
            if (restoreSearchPlaceholder) {
                restoreSearchPlaceholder();
                restoreSearchPlaceholder = null;
            }
            refreshSubmitGate();
        }

        // The catalog on screen is the server's answer for the current doctor
        // and franchisee from here on.
        function finishCatalogLoad(apply, pricedDoctorId) {
            state.catalogLoading = false;
            apply();
            state.catalogPricedDoctorId = toId(pricedDoctorId);
            state.catalogLoaded = true;
            state.catalogFresh = true;
            state.catalogFailed = false;
            perfMark('catalog');
            perfMark('catalogFresh');
            markRegionFilled();
            flushQueuedSearch();
            reconcileCatalogDoctor();
        }

        function applyCatalogPayload(data, preserveSelection) {
            setBookingCatalogApiMode('advanced');
            state.supportsAdvancedBookingApi = true;
            applyCatalogState({
                selfDoctorId: data.selfDoctorId,
                catalog: data.catalog,
                groups: data.groups,
            }, preserveSelection);
            state.catalogPricedDoctorId = toId(data.selectedDoctor?._id);
        }

        function buildCatalogSearchParams() {
            const searchParams = new URLSearchParams();
            if (isEditMode && state.booking?._id) {
                // Priced in the booking's own context (a franchise wallet booking
                // stays on its owner's rates); the server picks the account.
                searchParams.set('editBookingId', toId(state.booking._id));
                if (editPerm('canChangeDoctor') && state.selectedDoctorId) {
                    searchParams.set('doctorId', state.selectedDoctorId);
                }
            } else {
                if (state.selectedDoctorId) {
                    searchParams.set('doctorId', state.selectedDoctorId);
                }
                if (state.bookingUserId) {
                    searchParams.set('bookingUserId', state.bookingUserId);
                }
            }
            return searchParams;
        }

        // The answer is read as text: the cache stores it as is and compares
        // a fingerprint of it.
        async function requestCatalog(searchParams, signal) {
            const response = await fetch(
                `${BASE}/api/v1/user/booking-doctor-catalog?${searchParams.toString()}`,
                signal ? { signal } : undefined
            );
            const text = await response.text().catch(() => '');
            let data = {};
            try {
                data = text ? JSON.parse(text) : {};
            } catch (error) {
                data = {};
            }
            return { ok: response.ok, status: response.status, data: data || {}, text };
        }

        // ---- Catalog cache (New Booking, default doctor only) ---------------
        // Shown at once on the next visit in this tab, then replaced by the
        // server's answer, which always loads too. Save stays disabled until
        // that answer is here, so a cached price is never what gets saved
        // (and the server prices every booking from the database anyway).
        function catalogCacheOwner(bookingUserId = state.bookingUserId) {
            const store = window.LFBookingCatalogCache;
            const actor = resolveGlobalUser();
            if (!store || !actor || isEditMode) return '';
            const tenantId = toId(actor.tenantId);
            const actorId = toId(actor._id);
            if (!tenantId || !actorId || !bookingUserId) return '';
            return ['booking-catalog', tenantId, actorId, String(actor.role || ''), bookingUserId].join('|');
        }

        // Only what the next first load would ask for is kept: the default
        // (self doctor) catalog of the account itself, never a franchisee's or
        // another doctor's.
        function writeCatalogCache(searchParams, payload) {
            const store = window.LFBookingCatalogCache;
            if (!store || isEditMode || !payload?.text) return;
            if (!state.rootUserId || searchParams.get('bookingUserId') !== state.rootUserId) return;
            if (!payload.data?.selectedDoctor?.isSystemDefault) return;
            const owner = catalogCacheOwner(state.rootUserId);
            if (owner) store.write(owner, payload.text);
        }

        function showCachedCatalog() {
            const store = window.LFBookingCatalogCache;
            if (!store || getBookingCatalogApiMode() === 'legacy') return null;
            const owner = catalogCacheOwner();
            if (!owner) return null;
            const cache = { owner, applied: false, hash: '' };
            const cached = store.read(owner);
            if (!cached) return cache;
            let data = null;
            try {
                data = JSON.parse(cached.text);
            } catch (error) {
                data = null;
            }
            if (!data || !data.catalog) return cache;
            try {
                applyCatalogPayload(data, false);
            } catch (error) {
                logNonBlockingApiWarning('Cached catalog could not be shown', error);
                return cache;
            }
            state.catalogLoaded = true;
            state.catalogFresh = false;
            cache.applied = true;
            cache.hash = cached.hash;
            perfMark('catalog');
            markRegionFilled();
            flushQueuedSearch();
            return cache;
        }

        // New Booking: the catalog was requested before the doctors list was
        // in (priced for the default doctor). If the list then selects another
        // doctor, load that doctor's prices once.
        function reconcileCatalogDoctor() {
            if (isEditMode || !state.doctorsSettled || state.catalogLoading || !state.catalogFresh) return;
            const priced = state.catalogPricedDoctorId;
            const selected = getSelectedDoctorId();
            if (!priced || !selected || priced === selected) return;
            if (state.reconciledDoctorId === selected) return;
            state.reconciledDoctorId = selected;
            loadCatalogSafely({ preserveSelection: true });
        }

        // options.cache: from showCachedCatalog() (New Booking first load).
        // options.prefetched: { promise, isUsable(data, searchParams) }, a
        //   request started before this call (New Booking: before the cached
        //   copy is drawn; Edit Booking: together with the edit context).
        async function loadCatalog({ preserveSelection = true, cache = null, prefetched = null } = {}) {
            syncIdentityState();
            state.selectedDoctorId = getSelectedDoctorId() || state.selfDoctorId;
            // Edit: the "doctor on report" text is the booking's own until the
            // user picks another doctor.
            if (isEditMode) {
                syncEditDoctorText();
            } else {
                updateDoctorField();
            }

            const seq = ++catalogSeq;
            if (catalogController) {
                try {
                    catalogController.abort();
                } catch (error) {
                    // already settled
                }
            }
            const controller = typeof AbortController === 'function' ? new AbortController() : null;
            catalogController = controller;
            const isLatest = () => seq === catalogSeq && !pageIsGone();
            beginCatalogLoad({ keepContent: Boolean(cache?.applied) });

            try {
                if (getBookingCatalogApiMode() === 'legacy') {
                    const legacyData = await loadLegacyBookingCatalog();
                    if (!isLatest()) return;
                    state.supportsAdvancedBookingApi = false;
                    finishCatalogLoad(() => applyCatalogState(legacyData, preserveSelection), '');
                    return;
                }

                const searchParams = buildCatalogSearchParams();
                let payload = null;
                if (prefetched?.promise) {
                    const early = await prefetched.promise.catch(() => null);
                    if (!isLatest()) return;
                    if (early && early.ok && typeof prefetched.isUsable === 'function' && prefetched.isUsable(early.data, searchParams)) {
                        payload = early;
                    }
                }
                if (!payload) {
                    payload = await requestCatalog(searchParams, controller?.signal);
                }
                if (!isLatest()) return;
                const { data } = payload;

                if (!payload.ok) {
                    const isMissingAdvancedRoute = payload.status === 404
                        && (data.code === 'ROUTE_NOT_FOUND' || String(data.message || '').toLowerCase().includes('could not be found'));

                    if (!isMissingAdvancedRoute) {
                        throw new Error(data.message || 'Doctor pricing catalog load nahi ho paya');
                    }

                    setBookingCatalogApiMode('legacy');
                    const legacyData = await loadLegacyBookingCatalog();
                    if (!isLatest()) return;
                    state.supportsAdvancedBookingApi = false;
                    finishCatalogLoad(() => applyCatalogState(legacyData, preserveSelection), '');

                    if (!state.legacyCatalogWarningShown) {
                        state.legacyCatalogWarningShown = true;
                        showMessage(
                            'Current running app build me new doctor pricing API available nahi hai. Booking page default catalog par fallback hua hai. Full doctor-wise pricing aur quick groups ke liye app ko restart ya rebuild karein.',
                            'error'
                        );
                    }
                    return;
                }

                writeCatalogCache(searchParams, payload);
                const store = window.LFBookingCatalogCache;
                // the fresh copy equals the cached one on screen: nothing to redraw
                const unchanged = Boolean(cache?.applied && cache.hash && store && store.hash(payload.text) === cache.hash);
                finishCatalogLoad(() => {
                    if (!unchanged) {
                        applyCatalogPayload(data, preserveSelection);
                    }
                }, data.selectedDoctor?._id);
            } catch (error) {
                // superseded by a newer load or the page is gone: not an error
                if (!isLatest() || isAbortError(error)) return;
                throw error;
            } finally {
                if (seq === catalogSeq) {
                    catalogController = null;
                    endCatalogLoad();
                }
            }
        }

        // Reload prices for the current doctor / franchisee and keep what the
        // user selected. On failure the list on screen stays, Save waits, and
        // the reason above Save offers Retry (as before, the banner too).
        async function refreshCatalogForSelection({ failureMessage = '', cache = null, prefetched = null } = {}) {
            try {
                await loadCatalog({ preserveSelection: true, cache, prefetched });
                return true;
            } catch (error) {
                if (pageIsGone()) return false;
                state.catalogFailed = true;
                state.catalogFresh = false;
                refreshSubmitGate();
                logNonBlockingApiWarning('Catalog refresh failed, previous list kept', error);
                if (failureMessage) {
                    showMessage(error.message || failureMessage, 'error');
                }
                return false;
            }
        }

        function retryCatalog() {
            hideMessage();
            if (state.catalogItems.length > 0) {
                return refreshCatalogForSelection();
            }
            return loadCatalogSafely({ preserveSelection: true });
        }

        function renderCatalogError(error) {
            if (!refs.availableList) return false;
            const message = error?.message || 'Tests list could not load.';
            refs.availableList.innerHTML = `
                <div class="lf-region-error" role="alert">
                    <span class="lf-region-error__msg">${escapeHtml(message)}</span>
                    <button type="button" class="lf-region-error__retry" data-action="retry-catalog">Retry</button>
                </div>
            `;
            refs.availableList.querySelector('[data-action="retry-catalog"]')?.addEventListener('click', () => {
                loadCatalogSafely({ preserveSelection: true });
            });
            return true;
        }

        async function loadCatalogSafely(options = {}) {
            try {
                await loadCatalog(options);
                return true;
            } catch (error) {
                if (pageIsGone()) return false;
                applyEmptyCatalogState(Boolean(options.preserveSelection));
                state.catalogLoaded = false;
                state.catalogFresh = false;
                state.catalogFailed = true;
                refreshSubmitGate();
                logNonBlockingApiWarning('Catalog load failed, empty state applied', error);
                // inline in the tests list with Retry; the banner only if there is no list
                if (!renderCatalogError(error)) {
                    showMessage(
                        error.message || 'Catalog abhi load nahi ho paya. Page open rahega, lekin items API response aane ke baad hi dikhenge.',
                        'error'
                    );
                }
                return false;
            }
        }

        // ---- Search typed before the catalog arrived ------------------------
        // Enter is remembered and run once the list is here, if the text is
        // still the same; the typed text itself is never cleared.
        function runAvailableSearchEnter() {
            const rawQuery = refs.availableSearch?.value || '';
            const hasQuickCodePattern = parseQuickCodeInput(rawQuery).length > 0;
            const quickCodeMatches = selectItemsByQuickCodes(rawQuery);
            if (quickCodeMatches > 0) {
                return;
            }
            if (hasQuickCodePattern) {
                showMessage('Entered quick codes se koi available item match nahi hua.', 'error');
                resetSearchInput(refs.availableSearch);
                return;
            }

            const firstItem = getFilteredAvailableItems(String(rawQuery).trim().toLowerCase())[0];
            if (!firstItem) return;

            addItemToSelection(firstItem, { searchInput: refs.availableSearch });
        }

        function flushQueuedSearch() {
            if (queuedSearch.value === null) return;
            const queued = queuedSearch.value;
            queuedSearch.value = null;
            if (!state.catalogItems.length || !refs.availableSearch) return;
            if (refs.availableSearch.value === queued && String(queued).trim()) {
                runAvailableSearchEnter();
            }
        }

        async function settleInitializationTasks(tasks = []) {
            const results = await Promise.allSettled(tasks.map((task) => task.run()));

            results.forEach((result, index) => {
                if (result.status !== 'rejected') {
                    return;
                }

                const task = tasks[index];
                logNonBlockingApiWarning(
                    `${task?.label || 'Initialization task'} failed during page setup, continuing`,
                    result.reason
                );
            });

            return results;
        }

        function addItemToSelection(item, options = {}) {
            const key = buildItemKey(item.itemType, item.itemId);
            if (state.lockedItems.has(key) || state.newSelectedItems.has(key)) {
                return false;
            }

            if (isEditMode) {
                // Re-adding a booked item that was removed here undoes the removal
                // (booked price, no new wallet charge).
                if (state.removedItems.has(key)) {
                    state.lockedItems.set(key, state.removedItems.get(key));
                    state.removedItems.delete(key);
                    if (!options.skipRender) renderEverything();
                    if (options.searchInput) resetSearchInput(options.searchInput);
                    return true;
                }
                if (!editPerm('canAddTests')) {
                    showMessage(editLockText('tests-locked', 'Is booking me tests sirf lab badal sakti hai.'), 'error');
                    return false;
                }
            }

            state.newSelectedItems.set(key, {
                ...item,
                selectedViaGroupId: options.groupId || item.selectedViaGroupId || '',
                selectedViaGroupName: options.groupName || item.selectedViaGroupName || '',
            });

            if (!options.skipRender) {
                renderEverything();
            }
            if (options.searchInput) {
                resetSearchInput(options.searchInput);
            }
            return true;
        }

        function removeItemFromSelection(itemKey, options = {}) {
            if (!itemKey) {
                return;
            }

            if (isEditMode && getCurrentSelectionSize() <= 1
                && (state.newSelectedItems.has(itemKey) || state.lockedItems.has(itemKey))) {
                showMessage('Booking me kam se kam ek test rehna zaroori hai. Pehle naya test add karein, phir yeh hatayein — ya poori booking cancel karein.', 'error');
                return;
            }

            if (state.newSelectedItems.has(itemKey)) {
                state.newSelectedItems.delete(itemKey);
            } else if (isEditMode && state.lockedItems.has(itemKey)) {
                if (!editPerm('canRemoveBookedTests')) {
                    showMessage(editLockText('remove-locked', 'Booked tests ab hataye nahi ja sakte.'), 'error');
                    return;
                }
                state.removedItems.set(itemKey, state.lockedItems.get(itemKey));
                state.lockedItems.delete(itemKey);
            } else {
                return;
            }

            renderEverything();
            if (options.searchInput) {
                resetSearchInput(options.searchInput);
            }
        }

        function applyGroup(groupId) {
            const group = state.groups.find((entry) => toId(entry._id) === toId(groupId));
            if (!group) {
                return;
            }

            let addedCount = 0;
            ensureArray(group.items).forEach((groupItem) => {
                const normalizedItem = normalizeCatalogItem(groupItem, groupItem.itemType);
                if (!normalizedItem) return;

                if (addItemToSelection(normalizedItem, {
                    groupId: toId(group._id),
                    groupName: group.name || '',
                    skipRender: true,
                })) {
                    addedCount += 1;
                }
            });

            renderEverything();
            resetSearchInput(refs.groupSearch);

            if (addedCount === 0) {
                showMessage('Is group ke sab items already selected hain ya current doctor ke liye available nahi hain.', 'error');
            }
        }

        function syncRowsFromDom() {
            if (!refs.tableBody) return;

            refs.tableBody.querySelectorAll('tr[data-sample-type]').forEach((rowElement) => {
                const sampleType = rowElement.getAttribute('data-sample-type');
                const row = state.rowState.get(sampleType);
                if (!row) return;

                const barcodeInput = rowElement.querySelector('input[name="barcodeId"]');
                const confirmInput = rowElement.querySelector('input[name="confirmBarcodeId"]');

                if (barcodeInput && confirmInput) {
                    fillBarcodePair(barcodeInput, confirmInput);
                    row.barcodeId = barcodeInput.value.trim();
                    row.confirmBarcodeId = confirmInput.value.trim();
                }
            });
        }

        function validateBarcodes() {
            syncRowsFromDom();

            if (refs.duplicateBarcodeHint) {
                refs.duplicateBarcodeHint.style.display = 'none';
            }

            const barcodeMap = new Map();

            for (const row of state.rowState.values()) {
                const barcode = String(row.barcodeId || '').trim();
                const confirmBarcode = String(row.confirmBarcodeId || '').trim();

                if (!barcode || !confirmBarcode) {
                    throw new Error(`Barcode ${row.sampleType} sample ke liye required hai.`);
                }

                if (barcode !== confirmBarcode) {
                    throw new Error(`${barcode} aur ${confirmBarcode} match nahi kar rahe.`);
                }

                if (barcodeMap.has(barcode) && barcodeMap.get(barcode) !== row.sampleType) {
                    if (refs.duplicateBarcodeHint) {
                        refs.duplicateBarcodeHint.style.display = 'block';
                    }
                    throw new Error('Same barcode different sample type ke saath allowed nahi hai.');
                }

                barcodeMap.set(barcode, row.sampleType);
            }
        }

        function buildTablePayload() {
            syncRowsFromDom();

            return Array.from(state.rowState.values()).map((row) => ({
                typeOfSample: row.sampleType,
                barcodeId: row.barcodeId || row.confirmBarcodeId || '',
                confirmBarcodeId: row.confirmBarcodeId || row.barcodeId,
                testName: getUniqueStrings(row.testNames).join(', '),
                ids: dedupeRowIds(row.ids),
            }));
        }

        function buildPatientAgeText() {
            const ageInput = document.getElementById('ageValue') || refs.ageValue;
            const unitInput = document.getElementById('ageUnit') || refs.ageUnit;
            const ageValue = String(ageInput?.value ?? '').trim();
            if (!ageValue) {
                return '';
            }

            return `${ageValue} ${unitInput?.value || 'years'}`.trim();
        }

        function getFormCommonFields() {
            const rawBookingId = (document.getElementById('random-id') || refs.bookingId)?.value?.trim() || '';
            const resolvedBookingId = isEditMode
                ? (state.booking?.bookingId || (new URLSearchParams(window.location.search).get('Name')) || (new URLSearchParams(window.location.search).get('id')) || rawBookingId)
                : rawBookingId;
            const rawBookingDate = (document.getElementById('booking-date') || refs.bookingDate)?.value || '';
            const rawBookingTime = (document.getElementById('booking-time') || refs.bookingTime)?.value || '';

            return {
                barcodeId: resolvedBookingId,
                originalBookingId: state.booking?.bookingId || resolvedBookingId,
                newBookingId: rawBookingId || resolvedBookingId,
                bookingId: rawBookingId || resolvedBookingId,
                date: rawBookingDate,
                time: rawBookingTime,
                createdbyuser: resolveGlobalUsername(),
                courierName: (document.getElementById('courier-name') || refs.courierName)?.value || '',
                courierId: (document.getElementById('courier-id') || refs.courierId)?.value || '',
                patientName: bookingHelpers.combinePatientTitleAndName(
                    (document.getElementById('patient-title') || refs.patientTitle)?.value || '',
                    (document.getElementById('patient-name') || refs.patientName)?.value?.trim() || ''
                ),
                year: buildPatientAgeText(),
                gender: (document.getElementById('patient-gender') || refs.patientGender)?.value || '',
                patientPhone: (document.getElementById('patient-phone') || refs.patientPhone)?.value || '',
                doctorName: (document.getElementById('doctor-name') || refs.doctorName)?.value || '',
                labName: (document.getElementById('lab-name') || refs.labName)?.value || '',
                franchisee: (document.getElementById('franchisee-select') || refs.franchiseeSelect)?.value || '',
                clinicalHistory: (document.getElementById('clinical-history') || refs.clinicalHistory)?.value || '',
                total: (document.getElementById('total') || refs.total)?.textContent || '0',
                userId: state.bookingUserId || state.rootUserId || '',
                discountamount: (document.getElementById('discount-amount') || refs.discountAmount)?.value || '',
                discountunit: String((document.getElementById('discount-percentage') || refs.discountPercentage)?.value || '').replace('%', ''),
            };
        }

        function appendCommonFormData(formData, editOptions = {}) {
            if (isEditMode) {
                appendEditFormData(formData, editOptions);
                return;
            }

            const fields = getFormCommonFields();
            const currentSelectedItems = getCurrentSelectedItems();
            Object.entries(fields).forEach(([key, value]) => formData.append(key, value));

            formData.append('subFranchisee', refs.franchiseeSelect?.value || '');
            formData.append('subFranchiseeId', getSelectedFranchiseeId() || '');

            const selectedDoctorOption = refs.doctorSelect?.selectedOptions?.[0];
            formData.append('savedDoctor', selectedDoctorOption?.textContent || '');
            formData.append('savedDoctorId', getSelectedDoctorId() || '');
            formData.append('savedDoctorEmail', selectedDoctorOption?.getAttribute('data-email') || '');

            const selectedLabOption = refs.labSelect?.selectedOptions?.[0];
            formData.append('savedLab', selectedLabOption?.textContent || '');
            formData.append('savedLabId', getSelectedLabId() || '');

            formData.append('testIds', JSON.stringify(currentSelectedItems.map((item) => item.itemId)));
            formData.append('selectedItems', JSON.stringify(getSelectedItemsForSave(currentSelectedItems)));
            formData.append('tableData', JSON.stringify(buildTablePayload()));

            // Payment received at the counter (only on the new booking page).
            if (refs.amountPaid) {
                const net = getNetPayable();
                const paid = Math.min(Math.max(roundMoney(refs.amountPaid.value), 0), net);
                formData.append('amountPaid', String(paid));
                formData.append('paymentMode', getSelectedPaymentMode());
                formData.append('paymentNote', String(refs.paymentNote?.value || '').trim());
            }

            if (refs.fileInput?.files?.[0]) {
                formData.append('file', refs.fileInput.files[0]);
            }
        }
        // Patient name, age and at least one test, panel or package are required.
        // The server enforces the same rule, so it still holds if an open tab
        // has an older copy of the helpers without this check.
        function getRequiredFieldsError(selectedCount) {
            const ageInput = document.getElementById('ageValue') || refs.ageValue;
            return bookingHelpers.validateBookingRequiredFields?.(
                { patientName: refs.patientName?.value, ageValue: ageInput?.value, selectedCount },
                { patientName: refs.patientName, ageValue: ageInput, testSearch: refs.availableSearch }
            ) || null;
        }

        function reportRequiredFieldsError(selectedCount) {
            const requiredError = getRequiredFieldsError(selectedCount);
            if (!requiredError) return false;
            showMessage(requiredError.message, 'error');
            requiredError.field?.focus?.();
            return true;
        }

        async function submitNewBooking(submitOpts = {}) {
            const shouldPrint = Boolean(submitOpts?.printAfterSave || state.autoPromptAfterBooking);
            hideMessage();

            // Prices on screen must be the server's current ones before saving
            // (see refreshSubmitGate); a save already running is not repeated.
            if (submitBusy || reportSubmitBlocked()) {
                return;
            }

            if (reportRequiredFieldsError(state.newSelectedItems.size)) {
                return;
            }

            try {
                validateBarcodes();
            } catch (error) {
                showMessage(error.message || 'Barcode validation failed.', 'error');
                return;
            }

            const formData = new FormData();
            appendCommonFormData(formData);

            setLoading(true);
            try {
                const response = await fetch(`${BASE}/api/v1/user/new-booking`, {
                    method: 'POST',
                    body: formData,
                });
                const data = await getResponseJson(response);

                if (!response.ok) {
                    throw new Error(getResponseMessage(data, 'Booking save nahi ho saki'));
                }

                const submittedTitle = (document.getElementById('patient-title') || refs.patientTitle)?.value || '';
                patientTitleController.recordTitleUsage(submittedTitle);
                showMessage(data.message || 'Booking successfully create ho gayi.', 'success');
                const savedBookingId = data?.data?.bookingId || data?.bookingId || getFormCommonFields().bookingId;

                const goNext = () => {
                    if (typeof window.loadPage === 'function') {
                        const pathLower = String(window.location.pathname || '').toLowerCase();
                        if (pathLower.includes('franchisee')) {
                            window.loadPage('test_booking');
                        } else {
                            window.loadPage('allcases');
                        }
                    }
                };

                if (shouldPrint && savedBookingId) {
                    const engine = await ensureBarcodeEngine();
                    await engine.openBookingPrintModal({
                        title: `Print Tube Barcodes — #${savedBookingId}`,
                        bookingIds: [savedBookingId],
                        onClose: goNext,
                    });
                } else {
                    setTimeout(goNext, 500);
                }
            } catch (error) {
                showMessage(error.message || 'Booking create karte waqt error aaya.', 'error');
            } finally {
                setLoading(false);
            }
        }

        // =====================================================================
        // Edit Booking
        // ---------------------------------------------------------------------
        // The server decides what this user may change on this booking
        // (GET /bookings/edit-context) and enforces it again on save. The page
        // only mirrors those rules: booked lines keep their booked price, removed
        // lines can be undone, and nothing is written until the user has seen
        // the server's own preview of the change (dry run) and confirmed it.
        // =====================================================================
        const EDIT_TEXT_FIELDS = ['bookingId', 'date', 'time', 'courierName', 'courierId', 'patientName', 'year', 'gender', 'patientPhone', 'doctorName', 'labName', 'clinicalHistory'];

        const EDIT_FIELD_LABELS = {
            bookingId: 'Booking ID',
            patientName: 'Patient name',
            year: 'Age',
            gender: 'Gender',
            patientPhone: 'Mobile',
            date: 'Booking date',
            time: 'Booking time',
            doctorName: 'Doctor on report',
            savedDoctor: 'Referring doctor',
            labName: 'Lab on report',
            clinicalHistory: 'Clinical history',
            courierName: 'Aadhar name',
            courierId: 'Aadhar ID',
            barcodes: 'Sample barcodes',
            tests: 'Tests',
            total: 'Bill total',
            discountamount: 'Discount',
            paymentReceived: 'Payment received',
            paymentRefunded: 'Refund to patient',
            status: 'Status',
        };

        const EDIT_STATUS_VIEW = {
            'on hold': ['On Hold', 'is-amber'],
            pending: ['Pending', 'is-blue'],
            'partially completed': ['Partially Completed', 'is-amber'],
            completed: ['Completed', 'is-green'],
            hold: ['Hold', 'is-red'],
            clinical: ['Clinical', 'is-red'],
        };

        function money(value) {
            return `₹${formatCurrency(value)}`;
        }

        function safeDecode(value) {
            const text = String(value || '').trim();
            if (!text) return '';
            try {
                return decodeURIComponent(text);
            } catch (_error) {
                return text;
            }
        }

        function isDocumentIdText(value) {
            return /^[a-f0-9]{24}$/i.test(String(value || ''));
        }

        function formatDisplayDate(value, withTime = false) {
            if (!value) return '';
            const date = new Date(value);
            if (Number.isNaN(date.getTime())) return String(value);
            return withTime
                ? date.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
                : date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
        }

        function editLockText(code, fallback) {
            const note = ensureArray(state.editContext?.notes).find((entry) => entry?.code === code);
            return note?.text || fallback;
        }

        // Which booking to open: ?Name=<booking ID>&_id=<document id>. The shells
        // keep query parameters between pages, so the booking ID decides when
        // both are present (the server applies the same rule).
        function readEditTarget() {
            const params = new URLSearchParams(window.location.search);
            const rawId = safeDecode(params.get('id'));
            let bookingId = safeDecode(params.get('Name'))
                || safeDecode(params.get('value1'))
                || (rawId && !isDocumentIdText(rawId) ? rawId : '');
            const docIdText = safeDecode(params.get('_id')) || (isDocumentIdText(rawId) ? rawId : '');
            const docId = isDocumentIdText(docIdText) ? docIdText : '';

            if (!bookingId && !docId) {
                const stored = safeJsonParse(sessionStorage.getItem('regId') || 'null', null)
                    || safeJsonParse(localStorage.getItem('regId') || 'null', null);
                bookingId = String(stored || '').trim();
            }
            return { bookingId, docId };
        }

        async function fetchEditContext({ bookingId = '', docId = '' } = {}) {
            if (!bookingId && !docId) {
                const error = new Error('Kaunsi booking edit karni hai, yeh pata nahi chala. Booking list se dobara "Edit" dabayein.');
                error.status = 400;
                throw error;
            }
            const query = new URLSearchParams();
            if (docId) query.set('id', docId);
            if (bookingId) query.set('bookingId', bookingId);

            const response = await fetch(`${BASE}/api/v1/user/bookings/edit-context?${query.toString()}`, {
                credentials: 'include',
            });
            const payload = await getResponseJson(response);
            if (!response.ok) {
                const error = new Error(getResponseMessage(payload, 'Booking load nahi ho saki.'));
                error.status = response.status;
                error.code = payload?.code || '';
                throw error;
            }
            return payload?.data || payload;
        }

        function showEditBlocked(error, target = {}) {
            if (refs.editLayout) refs.editLayout.hidden = true;
            if (refs.cancelBookingBtn) refs.cancelBookingBtn.hidden = true;
            if (refs.editCode) refs.editCode.textContent = target.bookingId || '—';
            if (refs.editHeadSub) refs.editHeadSub.textContent = '';
            if (refs.mobileSubmit) refs.mobileSubmit.closest('.nb-mobile-bar')?.setAttribute('hidden', '');

            const status = Number(error?.status) || 0;
            let title = 'Booking open nahi ho saki';
            if (error?.code === 'BOOKING_CANCELLED') title = 'Yeh booking cancel ho chuki hai';
            else if (status === 404) title = 'Booking nahi mili';
            else if (status === 403) title = 'Is booking ko edit karne ki permission nahi hai';

            if (refs.editBlockedTitle) refs.editBlockedTitle.textContent = title;
            if (refs.editBlockedText) refs.editBlockedText.textContent = error?.message || '';
            if (refs.editBlocked) refs.editBlocked.hidden = false;
        }

        function goBackToBookingList() {
            if (typeof window.loadPage !== 'function') {
                window.history.back();
                return;
            }
            const path = String(window.location.pathname || '').toLowerCase();
            if (path.includes('subfranchisee')) {
                window.loadPage('test_booking_copy');
            } else if (path.includes('franchisee')) {
                window.loadPage('test_booking');
            } else {
                window.loadPage('allcases');
            }
        }

        function hydrateLockedItemsFromBooking(booking) {
            state.lockedItems = new Map();
            state.existingSampleBarcodes = new Map();

            ensureArray(booking?.tableData).forEach((row) => {
                const sampleType = String(row.typeOfSample || '').trim();
                const barcode = row.barcodeId || row.confirmBarcodeId || '';
                if (sampleType && barcode) {
                    state.existingSampleBarcodes.set(sampleType, barcode);
                    state.existingSampleBarcodes.set(sampleType.toLowerCase(), barcode);
                }
            });

            // sample types per item, for items saved without them
            const itemSampleFromTable = new Map();
            ensureArray(booking?.tableData).forEach((row) => {
                const sampleType = String(row.typeOfSample || '').trim();
                if (!sampleType) return;
                ensureArray(row.ids).forEach((entry) => {
                    const entryId = toId(entry?.id);
                    if (!entryId) return;
                    if (!itemSampleFromTable.has(entryId)) itemSampleFromTable.set(entryId, new Set());
                    itemSampleFromTable.get(entryId).add(sampleType);
                });
            });

            ensureArray(booking?.selectedItems).forEach((item) => {
                const itemType = normalizeItemType(item.itemType || item.collectionName);
                const itemId = toId(item.itemId || item.id);
                if (!itemType || !itemId) return;

                let sampleTypes = ensureArray(item.sampleTypes).map((sample) => String(sample).trim()).filter(Boolean);
                if (sampleTypes.length === 0 && itemSampleFromTable.has(itemId)) {
                    sampleTypes = Array.from(itemSampleFromTable.get(itemId));
                }

                state.lockedItems.set(buildItemKey(itemType, itemId), {
                    itemType,
                    itemId,
                    collectionName: item.collectionName || COLLECTION_BY_TYPE[itemType],
                    itemName: item.itemName || '',
                    shortName: item.shortName || '',
                    sampleTypes,
                    price: toNumber(item.price),
                    rateSource: item.rateSource || '',
                    // false only for very old bookings that never stored a price
                    priceLocked: item.priceLocked !== false,
                    selectedViaGroupId: toId(item.selectedViaGroupId),
                    selectedViaGroupName: item.selectedViaGroupName || '',
                });
            });
        }

        function applyEditContext(context) {
            const booking = context?.booking || {};
            state.editContext = context;
            state.booking = booking;
            state.editVersion = context?.version ? String(context.version) : '';
            state.removedItems = new Map();
            state.unlockedSamples = new Set();
            state.repriceExisting = false;
            state.collectFollowsDue = false;
            state.editInitial = null;
            state.bookingUserId = toId(booking.createdBy) || state.bookingUserId;

            try {
                sessionStorage.setItem('regId', JSON.stringify(booking.bookingId));
                localStorage.setItem('regId', JSON.stringify(booking.bookingId));
                const params = new URLSearchParams(window.location.search);
                let changed = false;
                if (safeDecode(params.get('Name')) !== booking.bookingId) {
                    params.set('Name', booking.bookingId);
                    changed = true;
                }
                if (params.has('_id') && safeDecode(params.get('_id')) !== toId(booking._id)) {
                    params.set('_id', toId(booking._id));
                    changed = true;
                }
                if (changed) {
                    window.history.replaceState({ page: 'editbooking' }, '', `?${params.toString()}`);
                }
            } catch (_error) {
                // storage / history can be blocked; the page works without them
            }

            if (refs.bookingId) refs.bookingId.value = booking.bookingId || '';
            if (refs.bookingDate) refs.bookingDate.value = formatDateForInput(booking.date);
            if (refs.bookingTime) refs.bookingTime.value = booking.time || '';
            if (refs.courierName) refs.courierName.value = booking.courierName || '';
            if (refs.courierId) refs.courierId.value = booking.courierId || '';
            patientTitleController.hydratePatientFields({
                patientName: booking.patientName || '',
                gender: booking.gender || 'Male',
            });
            if (refs.patientPhone) refs.patientPhone.value = booking.patientPhone || '';
            if (refs.clinicalHistory) refs.clinicalHistory.value = booking.clinicalHistory || '';
            if (refs.fileInput) refs.fileInput.value = '';
            restoreEditReportTexts();
            if (refs.discountAmount) {
                refs.discountAmount.value = toNumber(booking.discountamount) > 0 ? String(roundMoney(booking.discountamount)) : '';
            }
            refs.discountChips?.querySelectorAll('button[data-pct]').forEach((btn) => btn.classList.remove('is-active'));
            if (refs.editRepriceToggle) refs.editRepriceToggle.checked = false;
            if (refs.editCollectAmount) refs.editCollectAmount.value = '';
            if (refs.editRefundAmount) refs.editRefundAmount.value = '';
            if (refs.paymentNote) refs.paymentNote.value = '';

            const ageParts = parseAgeParts(booking.year);
            if (refs.ageValue) refs.ageValue.value = ageParts.ageValue;
            if (refs.ageUnit) refs.ageUnit.value = ageParts.ageUnit;

            hydrateLockedItemsFromBooking(booking);
            renderEditHeader();
            renderEditNotes();
            applyEditPermissionsUi();
            renderEditHistory();
            updateBookingMetaPeek();
        }

        // "Doctor / lab name on report" keep the booking's own text until the
        // user picks another doctor or lab.
        function restoreEditReportTexts() {
            const booking = state.booking || {};
            if (refs.doctorName) refs.doctorName.value = booking.doctorName || booking.savedDoctor || '';
            if (refs.labName) refs.labName.value = booking.labName || booking.savedLab || '';
        }

        function syncEditDoctorText() {
            if (state.editInitial && getSelectedDoctorId() !== state.editInitial.doctorId) {
                updateDoctorField();
                return;
            }
            const booking = state.booking || {};
            if (refs.doctorName) refs.doctorName.value = booking.doctorName || booking.savedDoctor || '';
        }

        function renderEditHeader() {
            const context = state.editContext || {};
            const booking = state.booking || {};
            if (refs.editCode) refs.editCode.textContent = booking.bookingId || '—';

            const parts = [];
            if (context.owner && !context.owner.isSelf) {
                parts.push(`Booked by ${context.owner.name}`);
            }
            const when = [formatDisplayDate(booking.date), booking.time].filter(Boolean).join(', ');
            if (when) parts.push(when);
            if (context.report?.exists) parts.push('Report saved');
            else if (context.samplesAccepted) parts.push('Samples accepted');
            if (refs.editHeadSub) refs.editHeadSub.textContent = parts.join(' · ') || 'Patient, tests aur payment theek karein';

            if (refs.editStatusPill) {
                const view = EDIT_STATUS_VIEW[String(booking.status || '').trim().toLowerCase()] || [booking.status || 'Pending', 'is-blue'];
                refs.editStatusPill.textContent = view[0];
                refs.editStatusPill.className = `eb-badge ${view[1]}`;
                refs.editStatusPill.hidden = false;
            }

            if (refs.editPayPill) {
                const payment = context.payment || {};
                if (payment.paymentTracked) {
                    const status = String(payment.paymentStatus || '');
                    const label = status === 'paid'
                        ? 'Paid'
                        : `${status === 'partial' ? 'Part paid' : 'Unpaid'} · due ${money(payment.dueAmount)}`;
                    refs.editPayPill.textContent = label;
                    refs.editPayPill.className = `eb-badge ${status === 'paid' ? 'is-green' : (status === 'partial' ? 'is-amber' : 'is-red')}`;
                    refs.editPayPill.hidden = false;
                } else {
                    refs.editPayPill.hidden = true;
                }
            }

            if (refs.cancelBookingBtn) refs.cancelBookingBtn.hidden = false;
        }

        function renderEditNotes() {
            if (!refs.editNotes) return;
            const notes = ensureArray(state.editContext?.notes).filter((note) => note?.text);
            refs.editNotes.innerHTML = notes.map((note) => {
                const warn = note.tone === 'warn';
                return `<div class="eb-note${warn ? ' is-warn' : ''}"><i class="fas fa-${warn ? 'exclamation-triangle' : 'info-circle'}"></i><span>${escapeHtml(note.text)}</span></div>`;
            }).join('');
            refs.editNotes.hidden = notes.length === 0;
        }

        function applyEditPermissionsUi() {
            const perms = state.editContext?.permissions || {};
            const booking = state.booking || {};

            if (refs.bookingId) refs.bookingId.readOnly = !perms.canChangeBookingId;
            if (refs.editBookingIdHint) refs.editBookingIdHint.hidden = Boolean(perms.canChangeBookingId);

            if (refs.openDoctorBtn) refs.openDoctorBtn.hidden = !perms.canChangeDoctor;
            if (refs.editDoctorHint) {
                refs.editDoctorHint.hidden = Boolean(perms.canChangeDoctor);
                const textNode = refs.editDoctorHint.querySelector('span');
                if (textNode) textNode.textContent = editLockText('doctor-locked', 'Referring doctor is booking ke liye fixed hai.');
            }

            refs.editPage?.classList.toggle('eb-no-add', !perms.canAddTests);
            if (refs.editTestsLock) {
                const lockText = !perms.canEditTests
                    ? editLockText('tests-locked', 'Is booking ke tests sirf lab badal sakti hai.')
                    : (!perms.canRemoveBookedTests ? editLockText('remove-locked', 'Booked tests ab hataye nahi ja sakte; naye tests add ho sakte hain.') : '');
                refs.editTestsLock.hidden = !lockText;
                const textNode = refs.editTestsLock.querySelector('span');
                if (textNode) textNode.textContent = lockText;
            }

            // Discount: editable only where the booking page stores one.
            const discountBox = refs.discountAmount?.closest('.nb-discount');
            if (discountBox) {
                const hasDiscount = toNumber(booking.discountamount) > 0;
                discountBox.hidden = !perms.canEditDiscount && !hasDiscount;
                if (refs.discountAmount) refs.discountAmount.readOnly = !perms.canEditDiscount;
                if (refs.discountChips) refs.discountChips.hidden = !perms.canEditDiscount;
            }

            if (refs.editRepriceWrap) refs.editRepriceWrap.hidden = !perms.canReprice;
        }

        function editHistoryValue(field, value) {
            if (Array.isArray(value)) return value.join(', ');
            if (value === null || value === undefined || value === '') return '—';
            if (field === 'date') return formatDisplayDate(value);
            if (typeof value === 'object') return JSON.stringify(value);
            return String(value);
        }

        function renderEditHistory() {
            if (!refs.editHistoryList) return;
            const edits = ensureArray(state.editContext?.lastEdits);
            if (refs.editHistoryPeek) refs.editHistoryPeek.textContent = edits.length ? `· last ${edits.length} change${edits.length > 1 ? 's' : ''}` : '· no edits yet';
            if (!edits.length) {
                refs.editHistoryList.innerHTML = '<p class="eb-empty">Is booking me abhi tak koi edit nahi hua.</p>';
                return;
            }
            refs.editHistoryList.innerHTML = edits.map((entry) => `
                <li>
                    <span class="eb-h-meta">${escapeHtml(formatDisplayDate(entry.at, true))}<br>${escapeHtml(entry.by || '')}</span>
                    <span class="eb-h-change"><strong>${escapeHtml(EDIT_FIELD_LABELS[entry.field] || entry.field)}</strong>:
                        <span class="eb-h-from">${escapeHtml(editHistoryValue(entry.field, entry.from))}</span>
                        → ${escapeHtml(editHistoryValue(entry.field, entry.to))}</span>
                </li>
            `).join('');
        }

        function renderEditSelectedItem(item) {
            const key = buildItemKey(item.itemType, item.itemId);
            const safeKey = escapeHtml(key);
            const name = `${escapeHtml(item.itemName || key)}${item.shortName ? ` (${escapeHtml(item.shortName)})` : ''}`;
            const type = escapeHtml(item.itemType || '');
            const rowStyle = 'justify-content:space-between;gap:10px;';

            if (item.isRemoved) {
                const isWallet = Boolean(state.editContext?.wallet?.isWalletBooking);
                const refund = toNumber(state.editContext?.itemCharges?.[key]);
                const refundText = isWallet ? (refund > 0 ? ` · wallet refund ${money(refund)}` : ' · no wallet refund') : '';
                return `
                    <span class="realSelectedTests eb-item is-removed" data-action="restore-item" data-item-key="${safeKey}" title="Undo: wapas booking me daalein" style="${rowStyle}">
                        <span style="display:flex;flex-direction:column;">
                            <strong>${name}</strong>
                            <small><span class="eb-tag is-removed">Removed</span>Click to undo${escapeHtml(refundText)}</small>
                        </span>
                        <span>Rs. ${formatCurrency(item.price)}</span>
                    </span>
                `;
            }

            if (item.isExisting) {
                const price = getItemEffectivePrice(item);
                const repriced = isRepricedBookedItem(key, item) && roundMoney(price) !== roundMoney(item.price);
                const priceNote = isRepricedBookedItem(key, item) ? 'current rate' : 'booked price';
                const action = item.isRemovable ? 'remove-item' : 'locked-item';
                const hint = item.isRemovable ? 'click to remove' : 'locked';
                const title = item.isRemovable
                    ? 'Click karke booking se hatayein (undo ho sakta hai)'
                    : (editPerm('canEditTests')
                        ? editLockText('remove-locked', 'Booked tests ab hataye nahi ja sakte.')
                        : editLockText('tests-locked', 'Is booking ke tests sirf lab badal sakti hai.'));
                return `
                    <span class="realSelectedTests eb-item is-booked" data-action="${action}" data-item-key="${safeKey}" title="${escapeHtml(title)}" style="${rowStyle}">
                        <span style="display:flex;flex-direction:column;">
                            <strong>${name}</strong>
                            <small><span class="eb-tag is-booked">Booked</span>${type} · ${priceNote} · ${hint}</small>
                        </span>
                        <span>${repriced ? `<span class="eb-old-price">${formatCurrency(item.price)}</span>` : ''}Rs. ${formatCurrency(price)}</span>
                    </span>
                `;
            }

            const sourceLabel = item.rateSource === 'doctor-rate-card' ? 'doctor price' : 'default price';
            const groupLabel = item.selectedViaGroupName ? ` · ${escapeHtml(item.selectedViaGroupName)}` : '';
            return `
                <span class="realSelectedTests eb-item is-new" data-action="remove-item" data-item-key="${safeKey}" title="Click karke hatayein" style="${rowStyle}">
                    <span style="display:flex;flex-direction:column;">
                        <strong>${name}</strong>
                        <small><span class="eb-tag is-new">New</span>${type} · ${sourceLabel}${groupLabel} · click to remove</small>
                    </span>
                    <span>Rs. ${formatCurrency(item.price)}</span>
                </span>
            `;
        }

        function getEditWalletEstimate() {
            const wallet = state.editContext?.wallet;
            if (!wallet?.isWalletBooking) return null;
            const debit = roundMoney(Array.from(state.newSelectedItems.values()).reduce((sum, item) => sum + toNumber(item.price), 0));
            const refund = roundMoney(Array.from(state.removedItems.keys()).reduce((sum, key) => sum + toNumber(state.editContext?.itemCharges?.[key]), 0));
            const hasBalance = wallet.balance !== null && wallet.balance !== undefined;
            const balanceAfter = hasBalance ? roundMoney(toNumber(wallet.balance) - debit + refund) : null;
            const short = hasBalance && debit > refund && balanceAfter < -toNumber(wallet.overdraftLimit);
            return { wallet, debit, refund, balanceAfter, short };
        }

        function syncEditBillDisplay() {
            if (!state.editContext) return;
            const booking = state.booking || {};
            const added = Array.from(state.newSelectedItems.values());
            const removed = Array.from(state.removedItems.values());
            const addedTotal = roundMoney(added.reduce((sum, item) => sum + toNumber(item.price), 0));
            const removedTotal = roundMoney(removed.reduce((sum, item) => sum + toNumber(item.price), 0));

            if (refs.editBookedTotal) refs.editBookedTotal.textContent = formatCurrency(booking.total);
            if (refs.editAddedRow) refs.editAddedRow.hidden = added.length === 0;
            if (refs.editAddedCount) refs.editAddedCount.textContent = String(added.length);
            if (refs.editAddedTotal) refs.editAddedTotal.textContent = formatCurrency(addedTotal);
            if (refs.editRemovedRow) refs.editRemovedRow.hidden = removed.length === 0;
            if (refs.editRemovedCount) refs.editRemovedCount.textContent = String(removed.length);
            if (refs.editRemovedTotal) refs.editRemovedTotal.textContent = formatCurrency(removedTotal);

            if (refs.editTestsSummary) {
                const chips = [`<span class="eb-badge">${state.lockedItems.size} booked</span>`];
                if (added.length) chips.push(`<span class="eb-badge is-green">+${added.length} new</span>`);
                if (removed.length) chips.push(`<span class="eb-badge is-red">−${removed.length} removed</span>`);
                refs.editTestsSummary.innerHTML = chips.join('');
            }

            const estimate = getEditWalletEstimate();
            if (refs.editWallet) {
                const show = Boolean(estimate && (estimate.debit > 0 || estimate.refund > 0));
                refs.editWallet.hidden = !show;
                if (show) {
                    refs.editWallet.classList.toggle('is-short', estimate.short);
                    if (refs.editWalletTitle) {
                        refs.editWalletTitle.textContent = estimate.wallet.isSelf
                            ? 'Your booking wallet'
                            : `${estimate.wallet.ownerName || 'Booking account'} — booking wallet`;
                    }
                    if (refs.editWalletDebitRow) refs.editWalletDebitRow.hidden = estimate.debit <= 0;
                    if (refs.editWalletDebit) refs.editWalletDebit.textContent = formatCurrency(estimate.debit);
                    if (refs.editWalletRefundRow) refs.editWalletRefundRow.hidden = estimate.refund <= 0 && removed.length === 0;
                    if (refs.editWalletRefund) refs.editWalletRefund.textContent = formatCurrency(estimate.refund);
                    if (refs.editWalletBalanceRow) refs.editWalletBalanceRow.hidden = estimate.balanceAfter === null;
                    if (refs.editWalletBalance && estimate.balanceAfter !== null) {
                        refs.editWalletBalance.textContent = `${formatCurrency(estimate.balanceAfter)}${estimate.short ? ' (not enough)' : ''}`;
                    }
                }
            }
        }

        function getEditPaymentState(net = getNetPayable()) {
            const payment = state.editContext?.payment || {};
            const paidSoFar = roundMoney(payment.amountPaid);
            const due = roundMoney(Math.max(net - paidSoFar, 0));
            const excess = roundMoney(Math.max(paidSoFar - net, 0));
            const collect = Math.min(Math.max(roundMoney(refs.editCollectAmount?.value), 0), due);
            const refund = Math.min(Math.max(roundMoney(refs.editRefundAmount?.value), 0), excess);
            return {
                tracked: Boolean(payment.paymentTracked),
                net,
                paidSoFar,
                due,
                excess,
                collect,
                refund,
                dueAfter: roundMoney(Math.max(due - collect, 0)),
                excessAfter: roundMoney(Math.max(excess - refund, 0)),
                rawCollect: roundMoney(refs.editCollectAmount?.value),
                rawRefund: roundMoney(refs.editRefundAmount?.value),
            };
        }

        function syncEditPaymentDisplay(net) {
            if (!state.editContext) return;
            let pay = getEditPaymentState(net);
            if (state.collectFollowsDue && refs.editCollectAmount) {
                refs.editCollectAmount.value = pay.due > 0 ? String(pay.due) : '';
                pay = getEditPaymentState(net);
            }

            if (refs.editPaidSoFar) {
                refs.editPaidSoFar.textContent = pay.tracked || pay.paidSoFar > 0
                    ? formatCurrency(pay.paidSoFar)
                    : '0.00 (not recorded)';
            }
            if (refs.editCollectWrap) {
                refs.editCollectWrap.hidden = pay.due <= 0;
                if (pay.due <= 0 && refs.editCollectAmount) refs.editCollectAmount.value = '';
            }
            if (refs.editRefundWrap) {
                refs.editRefundWrap.hidden = pay.excess <= 0;
                if (pay.excess <= 0 && refs.editRefundAmount) refs.editRefundAmount.value = '';
            }
            pay = getEditPaymentState(net);
            if (refs.editModeWrap) refs.editModeWrap.hidden = !(pay.rawCollect > 0 || pay.rawRefund > 0);

            refs.editCollectFull?.classList.toggle('is-active', pay.due > 0 && pay.collect >= pay.due);
            refs.editCollectNone?.classList.toggle('is-active', pay.collect <= 0);
            refs.editRefundFull?.classList.toggle('is-active', pay.excess > 0 && pay.refund >= pay.excess);

            const showExcess = pay.excessAfter > 0;
            const amount = showExcess ? pay.excessAfter : pay.dueAfter;
            if (refs.editDueLabel) refs.editDueLabel.textContent = showExcess ? 'Extra paid (refund due)' : 'Balance due after save';
            if (refs.dueAmount) refs.dueAmount.textContent = formatCurrency(amount);
            if (refs.dueBox) {
                refs.dueBox.classList.toggle('is-due', !showExcess && pay.dueAfter > 0);
                refs.dueBox.classList.toggle('is-paid', !showExcess && pay.dueAfter <= 0);
                refs.dueBox.classList.toggle('is-excess', showExcess);
            }
            if (refs.paymentStatusPill) {
                const paidAfter = pay.paidSoFar + pay.collect - pay.refund;
                const status = showExcess ? 'excess' : (pay.dueAfter <= 0 ? 'paid' : (paidAfter > 0 ? 'partial' : 'unpaid'));
                refs.paymentStatusPill.textContent = { excess: 'Overpaid', paid: 'Paid', partial: 'Partial', unpaid: 'Unpaid' }[status];
                refs.paymentStatusPill.classList.toggle('is-partial', status === 'partial' || status === 'excess');
                refs.paymentStatusPill.classList.toggle('is-unpaid', status === 'unpaid');
            }
            if (refs.mobileDue) refs.mobileDue.textContent = formatCurrency(pay.dueAfter);
            refs.mobileDueWrap?.classList.toggle('is-due', pay.dueAfter > 0);
        }

        // ---------- change tracking ----------
        function readEditFieldValues() {
            const fields = getFormCommonFields();
            return EDIT_TEXT_FIELDS.reduce((accumulator, key) => {
                accumulator[key] = String(fields[key] ?? '').trim();
                return accumulator;
            }, {});
        }

        function readEditRowBarcodes() {
            const values = new Map();
            refs.tableBody?.querySelectorAll('tr[data-sample-type]').forEach((rowElement) => {
                values.set(
                    String(rowElement.getAttribute('data-sample-type') || '').toLowerCase(),
                    String(rowElement.querySelector('input[name="barcodeId"]')?.value || '').trim()
                );
            });
            return values;
        }

        function captureEditSnapshot() {
            state.editInitial = {
                fields: readEditFieldValues(),
                doctorId: getSelectedDoctorId(),
                labValue: refs.labSelect?.value || '',
                discount: roundMoney(refs.discountAmount?.value),
            };
            syncEditDirtyState();
        }

        function isEditDoctorChanged() {
            return Boolean(state.editInitial) && editPerm('canChangeDoctor') && getSelectedDoctorId() !== state.editInitial.doctorId;
        }

        function isEditLabChanged() {
            return Boolean(state.editInitial) && Boolean(refs.labSelect) && refs.labSelect.value !== state.editInitial.labValue;
        }

        function getEditChangedFields() {
            if (!state.editInitial) return [];
            const now = readEditFieldValues();
            return EDIT_TEXT_FIELDS.filter((key) => now[key] !== state.editInitial.fields[key]);
        }

        function getEditChangedBarcodeCount() {
            let count = 0;
            readEditRowBarcodes().forEach((barcode, sampleKey) => {
                const original = state.existingSampleBarcodes.get(sampleKey);
                if (original && barcode && barcode !== original) count += 1;
            });
            return count;
        }

        function computeEditChangeCount() {
            if (!state.editInitial) return 0;
            const pay = getEditPaymentState();
            let count = getEditChangedFields().length;
            if (isEditDoctorChanged()) count += 1;
            if (isEditLabChanged()) count += 1;
            count += state.newSelectedItems.size + state.removedItems.size;
            count += getEditChangedBarcodeCount();
            if (editPerm('canEditDiscount') && roundMoney(refs.discountAmount?.value) !== state.editInitial.discount) count += 1;
            if (state.repriceExisting && editPerm('canReprice')) count += 1;
            if (pay.collect > 0) count += 1;
            if (pay.refund > 0) count += 1;
            if (refs.fileInput?.files?.length) count += 1;
            return count;
        }

        function syncEditDirtyState() {
            if (!isEditMode || !refs.submitBtn) return;
            const count = computeEditChangeCount();
            refs.submitBtn.classList.toggle('is-ready', count > 0);
            if (refs.editChangeCount) {
                refs.editChangeCount.hidden = count === 0;
                refs.editChangeCount.textContent = `${count} change${count === 1 ? '' : 's'}`;
            }
            if (refs.editSubmitLabel) refs.editSubmitLabel.textContent = count > 0 ? 'Review & save' : 'No changes yet';
            if (refs.editResetBtn) refs.editResetBtn.disabled = count === 0;
        }

        // ---------- save ----------
        function appendEditFormData(formData, { dryRun = false } = {}) {
            const booking = state.booking || {};
            const fields = readEditFieldValues();
            const changedFields = new Set(getEditChangedFields());
            const items = getCurrentSelectedItems();

            formData.append('id', toId(booking._id));
            formData.append('originalBookingId', booking.bookingId || '');
            formData.append('expectedVersion', state.editVersion || '');
            formData.append('dryRun', dryRun ? 'true' : 'false');

            // Only what the user changed is sent: everything else keeps its saved
            // value exactly (no silent re-formatting of untouched fields).
            formData.append('patientName', fields.patientName);
            EDIT_TEXT_FIELDS.forEach((key) => {
                if (key === 'patientName' || !changedFields.has(key)) return;
                if (key === 'bookingId') {
                    if (editPerm('canChangeBookingId')) formData.append('newBookingId', fields.bookingId);
                    return;
                }
                formData.append(key, fields[key]);
            });

            if (isEditDoctorChanged()) {
                const option = refs.doctorSelect?.selectedOptions?.[0];
                formData.append('savedDoctor', option?.textContent || '');
                formData.append('savedDoctorId', getSelectedDoctorId() || '');
                formData.append('savedDoctorEmail', option?.getAttribute('data-email') || '');
                if (!changedFields.has('doctorName')) formData.append('doctorName', fields.doctorName);
            }
            if (isEditLabChanged()) {
                const option = refs.labSelect?.selectedOptions?.[0];
                formData.append('savedLab', refs.labSelect.value ? (option?.textContent || '') : '');
                formData.append('savedLabId', getSelectedLabId() || '');
                if (!changedFields.has('labName')) formData.append('labName', fields.labName);
            }

            if (editPerm('canEditDiscount')) {
                formData.append('discountamount', String(Math.max(roundMoney(refs.discountAmount?.value), 0)));
            }
            if (state.repriceExisting && editPerm('canReprice')) {
                formData.append('repriceExisting', 'true');
            }

            formData.append('selectedItems', JSON.stringify(getSelectedItemsForSave(items)));
            formData.append('tableData', JSON.stringify(buildTablePayload()));

            const pay = getEditPaymentState();
            const mode = getSelectedPaymentMode();
            const note = String(refs.paymentNote?.value || '').trim();
            if (pay.collect > 0) {
                formData.append('collectAmount', String(pay.collect));
                formData.append('collectMode', mode);
                formData.append('collectNote', note);
            }
            if (pay.refund > 0) {
                formData.append('refundAmount', String(pay.refund));
                formData.append('refundMode', mode);
                formData.append('refundNote', note);
            }

            if (!dryRun && refs.fileInput?.files?.[0]) {
                formData.append('file', refs.fileInput.files[0]);
            }
        }

        // Checks the server would refuse anyway, answered before any request.
        function getEditLocalError() {
            const total = getSelectionTotal();
            if (editPerm('canEditDiscount')) {
                const discount = roundMoney(refs.discountAmount?.value);
                if (discount < 0) return { message: 'Discount negative nahi ho sakta.', field: refs.discountAmount };
                if (discount > total) {
                    return { message: `Discount (${money(discount)}) bill total (${money(total)}) se zyada nahi ho sakta.`, field: refs.discountAmount };
                }
            }
            const pay = getEditPaymentState();
            if (pay.rawCollect > pay.due) {
                return { message: `Receive amount (${money(pay.rawCollect)}) balance due (${money(pay.due)}) se zyada hai.`, field: refs.editCollectAmount };
            }
            if (pay.rawRefund > pay.excess) {
                return { message: `Refund (${money(pay.rawRefund)}) extra paid amount (${money(pay.excess)}) se zyada hai.`, field: refs.editRefundAmount };
            }
            if (editPerm('canChangeBookingId')) {
                const bookingId = String(refs.bookingId?.value || '').trim();
                if (!bookingId) return { message: 'Booking ID khaali nahi ho sakti.', field: refs.bookingId };
                if (!/^[A-Za-z0-9][A-Za-z0-9._\-/]{0,49}$/.test(bookingId)) {
                    return { message: 'Booking ID me sirf letters, numbers aur - _ . / allowed hain (max 50).', field: refs.bookingId };
                }
            }
            return null;
        }

        async function sendEditRequest({ dryRun }) {
            const formData = new FormData();
            appendEditFormData(formData, { dryRun });
            const response = await fetch(`${BASE}/api/v1/user/editbookingbookedtests`, {
                method: 'POST',
                body: formData,
                credentials: 'include',
            });
            const payload = await getResponseJson(response);
            return { ok: response.ok, status: response.status, payload };
        }

        async function openBookingLabelPrint(bookingId) {
            if (!bookingId) return;
            try {
                const engine = await ensureBarcodeEngine();
                await engine.openBookingPrintModal({
                    title: `Print Tube Barcodes — #${bookingId}`,
                    bookingIds: [bookingId],
                });
            } catch (error) {
                showMessage(error.message || 'Barcode print dialog open nahi ho saka.', 'error');
            }
        }

        async function submitEditedBooking(submitOpts = {}) {
            hideMessage();
            if (!state.editContext) return;
            if (submitBusy || reportSubmitBlocked()) return;
            const printAfterSave = Boolean(submitOpts?.printAfterSave);

            if (computeEditChangeCount() === 0) {
                if (printAfterSave) {
                    await openBookingLabelPrint(state.booking?.bookingId);
                    return;
                }
                showMessage('Abhi koi badlav nahi hua — save karne ko kuch nahi hai.', 'success');
                return;
            }

            if (reportRequiredFieldsError(getCurrentSelectionSize())) {
                return;
            }
            try {
                validateBarcodes();
            } catch (error) {
                showMessage(error.message || 'Barcode validation failed.', 'error');
                return;
            }
            const localError = getEditLocalError();
            if (localError) {
                showMessage(localError.message, 'error');
                localError.field?.focus?.();
                return;
            }

            setLoading(true, 'Changes check ho rahe hain…');
            try {
                const result = await sendEditRequest({ dryRun: true });
                const message = getResponseMessage(result.payload, 'Changes check nahi ho paye.');
                if (result.ok) {
                    openEditReview({ preview: result.payload?.data?.preview, printAfterSave });
                } else if (result.status === 402 && result.payload?.preview) {
                    openEditReview({ preview: result.payload.preview, printAfterSave, blockingError: message });
                } else if (result.status === 409) {
                    openEditConflict(message);
                } else {
                    showMessage(message, 'error');
                }
            } catch (error) {
                showMessage('Server tak pahunch nahi paaye. Internet check karke dobara try karein.', 'error');
            } finally {
                setLoading(false);
                syncEditDirtyState();
            }
        }

        function reviewRow(label, value, sub = '', extraClass = '') {
            return `<li class="${extraClass}"><span>${escapeHtml(label)}${sub ? `<small>${escapeHtml(sub)}</small>` : ''}</span><span class="eb-rv-amt">${escapeHtml(value)}</span></li>`;
        }

        function reviewSection(title, rowsHtml) {
            return rowsHtml ? `<div class="eb-rv-section"><h4>${escapeHtml(title)}</h4><ul class="eb-rv-list">${rowsHtml}</ul></div>` : '';
        }

        function reviewChangeText(from, to) {
            return `${from || '—'} → ${to || '—'}`;
        }

        function renderEditReview(preview, { blockingError = '' } = {}) {
            const parts = [];
            const items = preview?.items || {};
            const added = ensureArray(items.added);
            const removed = ensureArray(items.removed);
            const repriced = ensureArray(items.kept).filter((item) => roundMoney(item.price) !== roundMoney(item.previousPrice));

            if (blockingError) {
                parts.push(`<div class="eb-rv-alert is-error"><i class="fas fa-exclamation-circle"></i><span>${escapeHtml(blockingError)}</span></div>`);
            }

            const testRows = [
                ...added.map((item) => reviewRow(item.name, `+${money(item.price)}`, `Added · ${item.type}`)),
                ...removed.map((item) => reviewRow(
                    item.name,
                    `−${money(item.price)}`,
                    item.refund === null || item.refund === undefined
                        ? `Removed · ${item.type}`
                        : `Removed · wallet refund ${money(item.refund)}`
                )),
                ...repriced.map((item) => reviewRow(item.name, `${money(item.previousPrice)} → ${money(item.price)}`, 'Re-rated to current price')),
            ].join('');
            parts.push(reviewSection('Tests', testRows));

            const totals = preview?.totals || {};
            const billChanged = roundMoney(totals.previousTotal) !== roundMoney(totals.newTotal)
                || roundMoney(totals.previousDiscount) !== roundMoney(totals.discount)
                || roundMoney(totals.previousNet) !== roundMoney(totals.newNet);
            const billRows = !billChanged ? '' : [
                reviewRow('Bill total', reviewChangeText(money(totals.previousTotal), money(totals.newTotal))),
                roundMoney(totals.previousDiscount) !== roundMoney(totals.discount) || roundMoney(totals.discount) > 0
                    ? reviewRow('Discount', reviewChangeText(money(totals.previousDiscount), money(totals.discount)))
                    : '',
                reviewRow('Net payable', reviewChangeText(money(totals.previousNet), money(totals.newNet)), '', 'is-total'),
            ].join('');
            parts.push(reviewSection('Bill', billRows));

            const wallet = preview?.wallet;
            if (wallet) {
                const walletRows = [
                    wallet.debit > 0 ? reviewRow('Charge for added tests', `−${money(wallet.debit)}`) : '',
                    wallet.refund > 0 ? reviewRow('Refund for removed tests', `+${money(wallet.refund)}`) : '',
                    wallet.commissionReversed > 0 ? reviewRow('Commission taken back from upline', money(wallet.commissionReversed)) : '',
                    wallet.commissionPaid > 0 ? reviewRow('Commission paid to upline', money(wallet.commissionPaid)) : '',
                    wallet.balanceAfter !== null && wallet.balanceAfter !== undefined
                        ? reviewRow('Wallet balance', reviewChangeText(money(wallet.balance), money(wallet.balanceAfter)), '', 'is-total')
                        : '',
                ].join('');
                parts.push(reviewSection(wallet.isSelf ? 'Your booking wallet' : `${wallet.ownerName || 'Booking account'} — wallet`, walletRows));
            }

            const ledger = preview?.ledger;
            if (ledger && roundMoney(ledger.adjustment)) {
                const adjustment = roundMoney(ledger.adjustment);
                parts.push(reviewSection('Lab ledger record', reviewRow(
                    'Booking amount in ledger',
                    reviewChangeText(money(ledger.from), money(ledger.to)),
                    adjustment > 0
                        ? `Adjustment entry +${money(adjustment)}`
                        : `Adjustment entry −${money(Math.abs(adjustment))}`,
                    'is-total'
                )));
            }

            const payment = preview?.payment || {};
            if (payment.collect > 0 || payment.refund > 0 || payment.tracked) {
                const paymentRows = [
                    reviewRow('Paid so far', money(payment.paidSoFar)),
                    payment.collect > 0 ? reviewRow('Receive now', `+${money(payment.collect)}`) : '',
                    payment.refund > 0 ? reviewRow('Refund to patient', `−${money(payment.refund)}`) : '',
                    payment.excessAfterPayment > 0
                        ? reviewRow('Extra paid (refund due)', money(payment.excessAfterPayment), '', 'is-total')
                        : reviewRow('Balance due after save', money(payment.dueAfterPayment), '', 'is-total'),
                ].join('');
                parts.push(reviewSection('Patient payment', paymentRows));
            }

            const status = preview?.status || {};
            const hidden = new Set(['tests', 'total', 'discountamount', 'paymentReceived', 'paymentRefunded']);
            const otherRows = ensureArray(preview?.changes)
                .filter((change) => !hidden.has(change.field))
                .map((change) => reviewRow(
                    EDIT_FIELD_LABELS[change.field] || change.field,
                    reviewChangeText(editHistoryValue(change.field, change.from), editHistoryValue(change.field, change.to))
                ));
            if (status.from !== status.to) {
                otherRows.push(reviewRow('Status', reviewChangeText(status.from, status.to)));
            }
            parts.push(reviewSection('Other changes', otherRows.join('')));

            ensureArray(preview?.warnings).forEach((warning) => {
                parts.push(`<div class="eb-rv-alert"><i class="fas fa-info-circle"></i><span>${escapeHtml(warning)}</span></div>`);
            });

            if (!blockingError && !testRows && !otherRows.length && !(payment.collect > 0 || payment.refund > 0)
                && !(ledger && roundMoney(ledger.adjustment))
                && roundMoney(totals.previousNet) === roundMoney(totals.newNet)) {
                parts.push('<div class="eb-rv-alert is-ok"><i class="fas fa-check-circle"></i><span>Server ke hisaab se koi asli badlav nahi hai. Save karne par sirf attachment / formatting update hogi.</span></div>');
            }

            return parts.filter(Boolean).join('');
        }

        function setReviewOpen(open) {
            if (!refs.editReview) return;
            refs.editReview.classList.toggle('is-open', open);
            if (!open) state.editReviewPending = null;
        }

        function openEditReview({ preview, printAfterSave = false, blockingError = '' }) {
            if (!refs.editReview || !refs.editReviewBody) return;
            state.editReviewPending = { printAfterSave, blocked: Boolean(blockingError) };
            if (refs.editReviewTitle) refs.editReviewTitle.textContent = 'Review changes';
            if (refs.editReviewSub) refs.editReviewSub.textContent = `Booking #${state.booking?.bookingId || ''} — save karne se pehle ek baar check kar lijiye`;
            refs.editReviewBody.innerHTML = renderEditReview(preview, { blockingError });
            if (refs.editReviewConfirm) {
                refs.editReviewConfirm.hidden = false;
                refs.editReviewConfirm.disabled = Boolean(blockingError);
            }
            if (refs.editReviewPrint) {
                refs.editReviewPrint.hidden = false;
                refs.editReviewPrint.disabled = Boolean(blockingError);
            }
            if (refs.editReviewReload) refs.editReviewReload.hidden = true;
            setReviewOpen(true);
            window.requestAnimationFrame(() => {
                (printAfterSave ? refs.editReviewPrint : refs.editReviewConfirm)?.focus?.();
            });
        }

        function openEditConflict(message) {
            if (!refs.editReview || !refs.editReviewBody) {
                showMessage(message, 'error');
                return;
            }
            state.editReviewPending = { conflict: true };
            if (refs.editReviewTitle) refs.editReviewTitle.textContent = 'Booking badal chuki hai';
            if (refs.editReviewSub) refs.editReviewSub.textContent = 'Aapke screen kholne ke baad kisi aur ne yeh booking update ki';
            refs.editReviewBody.innerHTML = `
                <div class="eb-rv-alert is-error"><i class="fas fa-users"></i><span>${escapeHtml(message || 'Booking kisi aur ne update kar di hai.')}</span></div>
                <div class="eb-rv-alert"><i class="fas fa-info-circle"></i><span>Latest booking load karein, phir apne changes dobara karein. Purane version par save karne se dusre ka kaam mit jaata, isliye save roka gaya.</span></div>
            `;
            if (refs.editReviewConfirm) refs.editReviewConfirm.hidden = true;
            if (refs.editReviewPrint) refs.editReviewPrint.hidden = true;
            if (refs.editReviewReload) refs.editReviewReload.hidden = false;
            refs.editReview.classList.add('is-open');
        }

        async function confirmEditSave({ print = false } = {}) {
            const pending = state.editReviewPending;
            if (!pending || pending.blocked || pending.conflict) return;
            const printAfterSave = Boolean(print || pending.printAfterSave);

            if (refs.editReviewConfirm) refs.editReviewConfirm.disabled = true;
            if (refs.editReviewPrint) refs.editReviewPrint.disabled = true;
            setLoading(true, 'Booking save ho rahi hai…');
            try {
                const result = await sendEditRequest({ dryRun: false });
                const message = getResponseMessage(result.payload, 'Booking update nahi ho saki.');
                if (!result.ok) {
                    if (result.status === 409) {
                        openEditConflict(message);
                    } else {
                        refs.editReviewBody?.insertAdjacentHTML(
                            'afterbegin',
                            `<div class="eb-rv-alert is-error"><i class="fas fa-exclamation-circle"></i><span>${escapeHtml(message)}</span></div>`
                        );
                        refs.editReviewBody?.scrollTo?.({ top: 0, behavior: 'smooth' });
                    }
                    return;
                }

                setReviewOpen(false);
                const savedBookingId = result.payload?.data?.bookingId || state.booking?.bookingId;
                patientTitleController.recordTitleUsage(refs.patientTitle?.value || '');

                try {
                    await reloadEditBooking({ bookingId: savedBookingId, docId: toId(state.booking?._id) });
                    showMessage(`${result.payload?.message || 'Booking update ho gayi.'} ✓`, 'success');
                } catch (reloadError) {
                    showMessage('Booking save ho gayi, lekin naya data load nahi hua. Page refresh karke dekhein.', 'success');
                }

                if (printAfterSave) {
                    await openBookingLabelPrint(savedBookingId);
                }
            } catch (error) {
                refs.editReviewBody?.insertAdjacentHTML(
                    'afterbegin',
                    '<div class="eb-rv-alert is-error"><i class="fas fa-wifi"></i><span>Server tak pahunch nahi paaye. Booking save hui ya nahi, yeh "Load latest" se check karein.</span></div>'
                );
                if (refs.editReviewReload) refs.editReviewReload.hidden = false;
            } finally {
                setLoading(false);
                if (state.editReviewPending && !state.editReviewPending.conflict) {
                    if (refs.editReviewConfirm) refs.editReviewConfirm.disabled = false;
                    if (refs.editReviewPrint) refs.editReviewPrint.disabled = false;
                }
                syncEditDirtyState();
            }
        }

        async function reloadEditBooking(target = null) {
            const context = await fetchEditContext(target || {
                bookingId: state.booking?.bookingId || '',
                docId: toId(state.booking?._id),
            });
            applyEditContext(context);
            if (editPerm('canChangeDoctor') && state.doctors.length === 0) {
                await fetchDoctors(toId(state.booking?.savedDoctorId));
            }
            setDoctorFromBooking();
            setLabFromBooking();
            restoreEditReportTexts();
            await loadCatalogSafely({ preserveSelection: false });
            restoreEditReportTexts();
            renderEverything();
            captureEditSnapshot();
        }

        async function discardEditChanges() {
            if (computeEditChangeCount() > 0 && !window.confirm('Aapke saare unsaved changes hata diye jayenge. Continue?')) {
                return;
            }
            hideMessage();
            setLoading(true, 'Booking dobara load ho rahi hai…');
            try {
                await reloadEditBooking();
            } catch (error) {
                showMessage(error.message || 'Booking reload nahi ho saki.', 'error');
            } finally {
                setLoading(false);
                syncEditDirtyState();
            }
        }

        async function loadLastBooking(ctx = null) {
            const response = await fetch(`${BASE}/api/v1/user/last-booking`, {
                method: 'POST',
                credentials: 'include',
                ...(ctx?.signal ? { signal: ctx.signal } : {}),
            });
            const data = await getResponseJson(response);

            if (ctx && !ctx.isCurrent()) return;
            if (!response.ok || data?.status === 'empty') {
                return;
            }

            if (refs.lastBookingId) refs.lastBookingId.textContent = data.bookingId || '_______';
            if (refs.lastBookingTime) refs.lastBookingTime.textContent = data.time || '______';
            if (refs.lastBookingTotal) refs.lastBookingTotal.textContent = data.total || '______';
            if (refs.lastBookingPatient) refs.lastBookingPatient.textContent = data.patientName || '______';

            if (refs.lastBookingDate && data.date) {
                refs.lastBookingDate.textContent = new Date(data.date).toLocaleDateString('en-US', {
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric',
                });
            }
        }

        function setDoctorFromBooking() {
            if (!refs.doctorSelect) return;

            const bookingDoctorId = toId(state.booking?.savedDoctorId);
            const bookingDoctorLabel = String(state.booking?.savedDoctor || state.booking?.doctorName || '').trim();

            if (isEditMode) {
                const bookedOptionHtml = `<option value="${escapeHtml(bookingDoctorId)}" doctor-id="${escapeHtml(bookingDoctorId)}" data-email="${escapeHtml(state.booking?.savedDoctorEmail || '')}" data-booked="true">${escapeHtml(bookingDoctorLabel || 'Self')}</option>`;
                if (!editPerm('canChangeDoctor')) {
                    // fixed: the booking's doctor (the owner's rate card) only
                    refs.doctorSelect.innerHTML = bookedOptionHtml;
                    refs.doctorSelect.disabled = true;
                    refs.doctorSelect.value = bookingDoctorId;
                    state.selectedDoctorId = bookingDoctorId;
                    return;
                }
                // a doctor deleted since the booking stays selectable as it was
                if (bookingDoctorId && !Array.from(refs.doctorSelect.options).some((option) => option.value === bookingDoctorId)) {
                    refs.doctorSelect.insertAdjacentHTML('afterbegin', bookedOptionHtml);
                    refs.doctorSelect.disabled = false;
                }
                refs.doctorSelect.value = bookingDoctorId && Array.from(refs.doctorSelect.options).some((option) => option.value === bookingDoctorId)
                    ? bookingDoctorId
                    : (state.selfDoctorId || refs.doctorSelect.value);
                state.selectedDoctorId = refs.doctorSelect.value;
                updateDoctorField();
                return;
            }

            const doctorIdToSelect = bookingDoctorId && state.doctors.some((doctor) => toId(doctor._id) === bookingDoctorId)
                ? bookingDoctorId
                : (state.selfDoctorId || refs.doctorSelect.value);

            refs.doctorSelect.value = doctorIdToSelect;
            state.selectedDoctorId = doctorIdToSelect;
            updateDoctorField();
        }

        function setLabFromBooking() {
            if (!refs.labSelect) return;

            const bookingLabId = toId(state.booking?.savedLabId);
            if (bookingLabId && state.labs.some((lab) => toId(lab._id) === bookingLabId)) {
                const matchingOption = Array.from(refs.labSelect.options).find((option) => toId(option.getAttribute('Lab-id')) === bookingLabId);
                if (matchingOption) {
                    refs.labSelect.value = matchingOption.value;
                }
            }

            updateLabField();
        }

        function setFranchiseeFromBooking() {
            if (!refs.franchiseeSelect) return;

            const bookingSubFranchiseeId = toId(state.booking?.subFranchiseeId);
            const bookingSubFranchiseeName = state.booking?.subFranchisee || state.booking?.franchisee || '';

            if (bookingSubFranchiseeId || bookingSubFranchiseeName) {
                const matchingOption = Array.from(refs.franchiseeSelect.options).find((option) =>
                    toId(option.getAttribute('data-id')) === bookingSubFranchiseeId
                    || option.value === bookingSubFranchiseeName
                );

                if (matchingOption) {
                    refs.franchiseeSelect.value = matchingOption.value;
                }
            }

            state.bookingUserId = getSelectedFranchiseeId() || toId(state.booking?.createdBy) || state.rootUserId || state.bookingUserId;
        }

        function clearDoctorModalError() {
            if (refs.doctorModalFeedback) {
                refs.doctorModalFeedback.innerHTML = '';
                refs.doctorModalFeedback.classList.remove('is-visible');
            }
            refs.doctorModal?.querySelectorAll('.lf-doc-control.is-invalid').forEach((node) => {
                node.classList.remove('is-invalid');
            });
        }

        function showDoctorModalError(message, field = null) {
            clearDoctorModalError();
            if (refs.doctorModalFeedback) {
                refs.doctorModalFeedback.innerHTML = `<i class="fas fa-exclamation-circle" aria-hidden="true"></i><span>${escapeHtml(message)}</span>`;
                refs.doctorModalFeedback.classList.add('is-visible');
            } else {
                showMessage(message, 'error');
            }
            const control = field?.closest?.('.lf-doc-control');
            if (control) {
                control.classList.add('is-invalid');
            }
        }

        function resetDoctorForm() {
            clearDoctorModalError();
            if (refs.doctorFirstname) refs.doctorFirstname.value = '';
            if (refs.doctorLastname) refs.doctorLastname.value = '';
            if (refs.doctorEmail) refs.doctorEmail.value = '';
            if (refs.doctorSpecialization) refs.doctorSpecialization.value = '';
            if (refs.doctorDob) refs.doctorDob.value = '';
            if (refs.doctorGender) refs.doctorGender.value = '';
            if (refs.doctorAddress) refs.doctorAddress.value = '';
            if (refs.doctorPricingMode) refs.doctorPricingMode.value = 'default';
            if (refs.doctorPricingSource) refs.doctorPricingSource.value = state.selfDoctorId || '';
            if (refs.doctorOpenPricingManager) refs.doctorOpenPricingManager.checked = false;
            syncDoctorPricingMode();
        }

        function resetLabForm() {
            if (refs.labModalName) refs.labModalName.value = '';
            if (refs.labModalAddress) refs.labModalAddress.value = '';
        }

        async function createDoctor() {
            clearDoctorModalError();

            const payload = {
                firstname: refs.doctorFirstname?.value.trim() || '',
                lastname: refs.doctorLastname?.value.trim() || '',
                email: refs.doctorEmail?.value.trim() || '',
                specialization: refs.doctorSpecialization?.value.trim() || '',
                dob: refs.doctorDob?.value || '',
                gender: refs.doctorGender?.value || '',
                address: refs.doctorAddress?.value.trim() || '',
                userId: state.bookingUserId || state.rootUserId || '',
            };

            const validationError = validateDoctorPayload(payload, refs);
            if (validationError) {
                showDoctorModalError(validationError.message, validationError.field);
                focusField(validationError.field);
                return;
            }

            const submitButton = refs.addDoctorBtn;
            const originalButtonHtml = submitButton ? submitButton.innerHTML : '';
            if (submitButton) {
                submitButton.disabled = true;
                submitButton.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Saving...';
            }

            try {
                const response = await fetch(`${BASE}/api/v1/user/add-doctor`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload),
                });
                const data = await getResponseJson(response);

                if (!response.ok) {
                    throw new Error(getResponseMessage(data, 'Doctor could not be created.'));
                }

                const createdDoctor = data.data || data.doctor || data;
                const createdDoctorId = toId(createdDoctor?._id);
                const pricingMode = refs.doctorPricingMode?.value || 'default';
                const copySourceDoctorId = refs.doctorPricingSource?.value || state.selfDoctorId || '';
                const shouldOpenPricingManager = Boolean(refs.doctorOpenPricingManager?.checked);
                let postCreateMessage = data.message || 'Doctor successfully add ho gaya.';

                if (pricingMode === 'copy' && createdDoctorId && copySourceDoctorId) {
                    if (state.supportsAdvancedBookingApi === false) {
                        postCreateMessage = 'Doctor add ho gaya. Is running app build me doctor pricing copy API available nahi hai. Updated build run karke pricing set karein.';
                    } else {
                        try {
                            const copyResponse = await fetch(`${BASE}/api/v1/user/doctor-rate-card/${createdDoctorId}/copy`, {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ sourceDoctorId: copySourceDoctorId }),
                            });
                            const copyData = await getResponseJson(copyResponse);

                            if (!copyResponse.ok) {
                                throw new Error(getResponseMessage(copyData, 'Doctor create ho gaya, lekin pricing copy nahi ho payi'));
                            }
                        } catch (error) {
                            logNonBlockingApiWarning('Doctor pricing copy failed after doctor creation', error);
                            postCreateMessage = `${postCreateMessage} Pricing copy nahi ho payi. ${error.message || 'Manual pricing later set karein.'}`;
                        }
                    }
                }

                resetDoctorForm();
                if (refs.doctorModal) refs.doctorModal.classList.remove('active');
                await fetchDoctors(createdDoctorId);
                if (createdDoctorId && refs.doctorSelect) {
                    refs.doctorSelect.value = createdDoctorId;
                    state.selectedDoctorId = createdDoctorId;
                    updateDoctorField();
                }
                const catalogLoaded = await loadCatalogSafely({ preserveSelection: true });

                if (shouldOpenPricingManager && createdDoctorId && typeof window.loadPage === 'function') {
                    if (state.supportsAdvancedBookingApi === false) {
                        showMessage('Doctor add ho gaya. Pricing manager current running build me available nahi hai. Updated build run karein.', 'success');
                        return;
                    }
                    window.loadPage('doctorPricing', createdDoctorId);
                    return;
                }

                if (!catalogLoaded) {
                    postCreateMessage = `${postCreateMessage} Catalog refresh turant complete nahi hua, ek baar page reload karke verify kar lijiye.`;
                }

                showMessage(postCreateMessage, 'success');
            } catch (error) {
                showDoctorModalError(error.message || 'Doctor could not be added.');
            } finally {
                if (submitButton) {
                    submitButton.disabled = false;
                    submitButton.innerHTML = originalButtonHtml;
                }
            }
        }

        async function createLab() {
            const payload = {
                LabName: refs.labModalName?.value.trim() || '',
                LabAddress: refs.labModalAddress?.value || '',
                userId: state.bookingUserId || state.rootUserId || '',
            };

            const validationError = validateLabPayload(payload, refs);
            if (validationError) {
                showMessage(validationError.message, 'error');
                focusField(validationError.field);
                return;
            }

            const response = await fetch(`${BASE}/api/v1/user/add-Lab`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            const data = await getResponseJson(response);

            if (!response.ok) {
                throw new Error(getResponseMessage(data, 'Lab create nahi ho payi'));
            }

            const createdLab = data.data || data.lab || data;
            const createdLabId = toId(createdLab?._id);

            resetLabForm();
            if (refs.labModal) refs.labModal.style.display = 'none';
            await fetchLabs(createdLabId);
            if (createdLabId && refs.labSelect) {
                const matchingOption = Array.from(refs.labSelect.options || []).find(
                    (option) => toId(option.getAttribute('Lab-id')) === createdLabId
                );
                if (matchingOption) {
                    refs.labSelect.value = matchingOption.value;
                    updateLabField();
                }
            }
            showMessage(data.message || 'Lab successfully add ho gayi.', 'success');
        }

        function openGroupModal(modeName) {
            if (!refs.bookingGroupModal) return;
            if (state.supportsAdvancedBookingApi === false) {
                showMessage('Quick groups current running build me available nahi hain. Updated app rebuild ya restart karein.', 'error');
                return;
            }

            const availableGroups = getEditableGroups();
            state.currentGroupMode = modeName === 'update' ? 'update' : 'create';
            state.groupSelectionId = '';

            refs.bookingGroupModalTitle.textContent = state.currentGroupMode === 'update' ? 'Update Quick Group' : 'Save Quick Group';
            refs.confirmBookingGroupSave.textContent = state.currentGroupMode === 'update' ? 'Update Group' : 'Save Group';

            refs.bookingGroupExistingSelect.innerHTML = [
                '<option value="">Select group</option>',
                ...availableGroups.map((group) => `<option value="${escapeHtml(toId(group._id))}">${escapeHtml(group.name || '')} (${escapeHtml(GROUP_SCOPE_LABEL[group.scope] || 'Group')})</option>`),
            ].join('');

            refs.bookingGroupExistingSelect.disabled = state.currentGroupMode !== 'update';
            refs.bookingGroupName.value = '';
            refs.bookingGroupDescription.value = '';

            if (state.currentGroupMode === 'update' && availableGroups.length > 0) {
                refs.bookingGroupExistingSelect.value = toId(availableGroups[0]._id);
                populateGroupModalFromSelection(toId(availableGroups[0]._id));
            }

            refs.bookingGroupModal.classList.add('active');
        }

        function closeGroupModal() {
            if (refs.bookingGroupModal) {
                refs.bookingGroupModal.classList.remove('active');
            }
        }

        function populateGroupModalFromSelection(groupId) {
            const group = getEditableGroups().find((entry) => toId(entry._id) === toId(groupId));
            if (!group) return;

            state.groupSelectionId = toId(group._id);
            refs.bookingGroupName.value = group.name || '';
            refs.bookingGroupDescription.value = group.description || '';
        }

        async function saveCurrentSelectionAsGroup() {
            if (state.supportsAdvancedBookingApi === false) {
                throw new Error('Quick groups current running build me available nahi hain. Updated app rebuild ya restart karein.');
            }

            if (state.newSelectedItems.size === 0) {
                throw new Error('Group save karne ke liye pehle items select kariye.');
            }

            const payload = {
                name: refs.bookingGroupName?.value.trim() || '',
                description: refs.bookingGroupDescription?.value.trim() || '',
                scope: 'common',
                doctorId: null,
                items: Array.from(state.newSelectedItems.values()).map((item) => ({
                    itemType: item.itemType,
                    itemId: item.itemId,
                })),
            };

            if (!payload.name) {
                throw new Error('Quick group name required hai.');
            }

            const method = state.currentGroupMode === 'update' ? 'PUT' : 'POST';
            const targetGroupId = state.groupSelectionId || refs.bookingGroupExistingSelect?.value || '';
            const url = state.currentGroupMode === 'update'
                ? `${BASE}/api/v1/user/booking-quick-groups/${targetGroupId}`
                : `${BASE}/api/v1/user/booking-quick-groups`;

            if (state.currentGroupMode === 'update' && !toId(targetGroupId)) {
                throw new Error('Update ke liye existing group select kariye.');
            }

            const response = await fetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            const data = await getResponseJson(response);

            if (!response.ok) {
                throw new Error(data.message || 'Quick group save nahi ho paya');
            }

            await loadCatalog({ preserveSelection: true });
            closeGroupModal();
            showMessage(data.message || 'Quick group successfully save ho gaya.', 'success');
        }

        // Same 2-step cancel / delete dialog as All Cases (/js/bookingCancellation.js):
        // restorable cancel with auto-delete timer, or instant permanent delete.
        function loadBookingCancelDialogs() {
            if (window.LabflowBookingCancel) return Promise.resolve(window.LabflowBookingCancel);
            if (!window.__lbcModulePromise) {
                window.__lbcModulePromise = new Promise((resolve, reject) => {
                    const script = document.createElement('script');
                    script.src = '/js/bookingCancellation.js?v=20261205';
                    script.async = true;
                    script.onload = () => (window.LabflowBookingCancel ? resolve(window.LabflowBookingCancel) : reject(new Error('Cancel dialog failed to start.')));
                    script.onerror = () => {
                        window.__lbcModulePromise = null;
                        reject(new Error('Cancel dialog load nahi ho paya. Connection check karke dobara try karein.'));
                    };
                    document.head.appendChild(script);
                });
            }
            return window.__lbcModulePromise;
        }

        async function cancelCurrentBooking() {
            if (!state.booking?.bookingId) return;
            const dialogs = await loadBookingCancelDialogs();
            dialogs.open({
                bookingId: state.booking.bookingId,
                onDone: () => {
                    setTimeout(goBackToBookingList, 700);
                },
            });
        }

        async function saveEditedBarcodes() {
            if (!state.booking?._id) {
                return;
            }

            const tableData = ensureArray(state.booking.tableData).map((row) => ({ ...row }));
            const inputs = refs.editForm?.querySelectorAll('input') || [];

            inputs.forEach((input) => {
                const rowId = toId(input.id);
                tableData.forEach((row) => {
                    if (toId(row._id) === rowId) {
                        row.barcodeId = input.value.trim();
                    }
                });
            });

            const response = await fetch(`${BASE}/api/v1/user/editBookingBarcodes`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    id: state.booking._id,
                    tableData,
                }),
            });
            const data = await getResponseJson(response);

            if (!response.ok) {
                throw new Error(getResponseMessage(data, 'Barcode update nahi ho saki'));
            }

            state.booking.tableData = tableData;
            hydrateLockedItemsFromBooking(state.booking);
            if (refs.editPopup) refs.editPopup.classList.add('hidden');
            showMessage(data.message || 'Barcode successfully update ho gaye.', 'success');
        }
        function bindCoreEvents() {
            refs.availableList?.addEventListener('click', (event) => {
                const target = event.target.closest('[data-action="select-item"]');
                if (!target) return;

                const item = state.catalogMap.get(target.getAttribute('data-item-key'));
                if (!item) return;

                addItemToSelection(item, { searchInput: refs.availableSearch });
            });

            refs.selectedList?.addEventListener('click', (event) => {
                const target = event.target.closest('[data-action="remove-item"]');
                if (!target) return;

                removeItemFromSelection(target.getAttribute('data-item-key'), { searchInput: refs.selectedSearch });
            });

            refs.groupList?.addEventListener('click', (event) => {
                const target = event.target.closest('[data-action="apply-group"]');
                if (!target) return;

                applyGroup(target.getAttribute('data-group-id'));
            });

            refs.availableSearch?.addEventListener('input', renderAvailableItems);
            refs.selectedSearch?.addEventListener('input', renderSelectedItems);
            refs.groupSearch?.addEventListener('input', renderGroups);
            refs.discountAmount?.addEventListener('input', syncDiscountDisplay);
            refs.availableSearch?.addEventListener('keydown', (event) => {
                if (event.key !== 'Enter') return;

                event.preventDefault();
                if (state.catalogLoading && state.catalogItems.length === 0) {
                    // list not here yet: run this Enter when it arrives
                    queuedSearch.value = refs.availableSearch?.value || '';
                    return;
                }
                runAvailableSearchEnter();
            });
            refs.selectedSearch?.addEventListener('keydown', (event) => {
                if (event.key !== 'Enter') return;

                event.preventDefault();
                const firstItem = getFilteredSelectedItems(String(refs.selectedSearch?.value || '').trim().toLowerCase())
                    .find((item) => item.isRemovable);
                if (!firstItem) return;

                removeItemFromSelection(buildItemKey(firstItem.itemType, firstItem.itemId), { searchInput: refs.selectedSearch });
            });
            refs.groupSearch?.addEventListener('keydown', (event) => {
                if (event.key !== 'Enter') return;

                event.preventDefault();
                const firstGroup = getFilteredGroups(String(refs.groupSearch?.value || '').trim().toLowerCase())[0];
                if (!firstGroup) return;

                applyGroup(firstGroup._id);
            });

            refs.doctorSelect?.addEventListener('change', () => {
                refreshCatalogForSelection({ failureMessage: 'Doctor pricing refresh nahi ho paya.' });
            });

            refs.labSelect?.addEventListener('change', updateLabField);

            refs.franchiseeSelect?.addEventListener('change', () => {
                state.bookingUserId = getSelectedFranchiseeId() || state.rootUserId || state.bookingUserId;
                refreshCatalogForSelection({ failureMessage: 'Franchisee change ke baad pricing refresh nahi hua.' });
            });

            refs.openDoctorBtn?.addEventListener('click', () => {
                resetDoctorForm();
                renderDoctorPricingSources();
                syncDoctorPricingMode();
                refs.doctorModal?.classList.add('active');
                window.requestAnimationFrame(() => focusField(refs.doctorFirstname));
            });
            refs.doctorCloseBtn?.addEventListener('click', () => {
                clearDoctorModalError();
                refs.doctorModal?.classList.remove('active');
            });
            refs.doctorFooterCloseBtn?.addEventListener('click', () => {
                clearDoctorModalError();
                refs.doctorModal?.classList.remove('active');
            });
            refs.doctorModal?.addEventListener('click', (event) => {
                if (event.target === refs.doctorModal) {
                    clearDoctorModalError();
                    refs.doctorModal.classList.remove('active');
                }
            });
            [refs.doctorFirstname, refs.doctorLastname, refs.doctorEmail].forEach((inputEl) => {
                inputEl?.addEventListener('input', () => {
                    inputEl.closest('.lf-doc-control')?.classList.remove('is-invalid');
                    if (refs.doctorModalFeedback?.classList.contains('is-visible')) {
                        clearDoctorModalError();
                    }
                });
            });
            document.addEventListener('keydown', (event) => {
                if (event.key === 'Escape' && refs.doctorModal?.classList.contains('active')) {
                    clearDoctorModalError();
                    refs.doctorModal.classList.remove('active');
                }
            });
            refs.doctorPricingMode?.addEventListener('change', syncDoctorPricingMode);

            refs.openLabBtn?.addEventListener('click', () => {
                if (refs.labModal) refs.labModal.style.display = 'flex';
            });
            refs.closeLabBtn?.addEventListener('click', () => {
                if (refs.labModal) refs.labModal.style.display = 'none';
            });
            refs.labModal?.addEventListener('click', (event) => {
                if (event.target === refs.labModal) {
                    refs.labModal.style.display = 'none';
                }
            });

            refs.addDoctorBtn?.addEventListener('click', async () => {
                try {
                    await createDoctor();
                } catch (error) {
                    showMessage(error.message || 'Doctor add nahi ho paya.', 'error');
                }
            });

            refs.addLabBtn?.addEventListener('click', async () => {
                try {
                    await createLab();
                } catch (error) {
                    showMessage(error.message || 'Lab add nahi ho payi.', 'error');
                }
            });

            refs.saveGroupFromBookingBtn?.addEventListener('click', () => openGroupModal('create'));
            refs.updateGroupFromBookingBtn?.addEventListener('click', () => {
                if (getEditableGroups().length === 0) {
                    showMessage('Update karne ke liye koi quick group available nahi hai.', 'error');
                    return;
                }
                openGroupModal('update');
            });
            refs.closeBookingGroupModal?.addEventListener('click', closeGroupModal);
            refs.cancelBookingGroupModal?.addEventListener('click', closeGroupModal);
            refs.bookingGroupModal?.addEventListener('click', (event) => {
                if (event.target === refs.bookingGroupModal) {
                    closeGroupModal();
                }
            });
            refs.bookingGroupExistingSelect?.addEventListener('change', (event) => populateGroupModalFromSelection(event.target.value));
            refs.confirmBookingGroupSave?.addEventListener('click', async () => {
                try {
                    await saveCurrentSelectionAsGroup();
                } catch (error) {
                    showMessage(error.message || 'Quick group save nahi ho paya.', 'error');
                }
            });

            // ---- Bill & payment ----
            refs.discountChips?.addEventListener('click', (event) => {
                const chip = event.target.closest('button[data-pct]');
                if (chip) applyDiscountPercent(chip.dataset.pct);
            });
            refs.discountAmount?.addEventListener('input', () => {
                refs.discountChips?.querySelectorAll('button[data-pct]').forEach((btn) => btn.classList.remove('is-active'));
            });
            refs.amountPaid?.addEventListener('input', () => {
                state.paymentFollowsNet = false;
                syncPaymentDisplay();
            });
            refs.amountPaid?.addEventListener('blur', () => {
                const net = getNetPayable();
                const value = roundMoney(refs.amountPaid.value);
                if (value > net) refs.amountPaid.value = net > 0 ? String(net) : '';
                if (value < 0) refs.amountPaid.value = '';
                syncPaymentDisplay();
            });
            refs.payFullBtn?.addEventListener('click', () => {
                state.paymentFollowsNet = true;
                syncPaymentDisplay();
            });
            refs.payNoneBtn?.addEventListener('click', () => {
                state.paymentFollowsNet = false;
                if (refs.amountPaid) refs.amountPaid.value = '';
                syncPaymentDisplay();
                refs.amountPaid?.focus();
            });
            refs.mobileSubmit?.addEventListener('click', () => refs.submitBtn?.click());
            refs.patientName?.addEventListener('input', syncSubmitReadyState);

            // ---- Returning patient ----
            refs.patientPhone?.addEventListener('input', () => {
                clearTimeout(state.patientLookupTimer);
                state.patientLookupTimer = setTimeout(runPatientLookup, 350);
            });
            refs.patientLookup?.addEventListener('click', (event) => {
                if (event.target.closest('[data-action="fill-patient"]')) fillPatientFromLookup();
            });

            [refs.bookingId, refs.bookingDate, refs.bookingTime].forEach((el) => el?.addEventListener('change', updateBookingMetaPeek));

            // ---- Modals above the app navbar ----
            bindModalElevation(refs.doctorModal, (el) => el.classList.contains('active'));
            bindModalElevation(refs.bookingGroupModal, (el) => el.classList.contains('active'));
            bindModalElevation(refs.labModal, (el) => el.style.display === 'flex' || el.classList.contains('active'));

            setupBookingHotkeys();
            injectSmartBarcodeToolbar();
            setupEnterKeyNavigation();
        }

        // Ctrl/Cmd+Enter = save, Ctrl/Cmd+K = focus test search.
        // One handler per page load; the previous page's handler is removed.
        function setupBookingHotkeys() {
            if (window.__lfBookingHotkeys) {
                document.removeEventListener('keydown', window.__lfBookingHotkeys);
            }

            const handler = (event) => {
                if (!refs.submitBtn?.isConnected) {
                    document.removeEventListener('keydown', handler);
                    if (window.__lfBookingHotkeys === handler) window.__lfBookingHotkeys = null;
                    return;
                }
                if (document.querySelector('.modal.active, .eb-review.is-open')) return;

                const mod = event.ctrlKey || event.metaKey;
                if (mod && event.key === 'Enter') {
                    event.preventDefault();
                    if (!refs.submitBtn.disabled) refs.submitBtn.click();
                } else if (mod && String(event.key).toLowerCase() === 'k') {
                    event.preventDefault();
                    refs.availableSearch?.focus();
                    refs.availableSearch?.select?.();
                }
            };

            window.__lfBookingHotkeys = handler;
            document.addEventListener('keydown', handler);
        }

        function setupEnterKeyNavigation() {
            if (state.enterKeyNavBound) return;
            state.enterKeyNavBound = true;

            document.addEventListener('keydown', (event) => {
                if (event.key !== 'Enter') return;

                const target = event.target;
                if (!target) return;

                const tagName = target.tagName ? target.tagName.toUpperCase() : '';
                if (tagName !== 'INPUT' && tagName !== 'SELECT' && tagName !== 'TEXTAREA') {
                    return;
                }

                if (tagName === 'TEXTAREA' && event.shiftKey) {
                    return;
                }

                // 1-Scan Fast Gun Mode: scanning into Barcode ID auto-confirms & jumps directly to next tube's Barcode ID
                if (state.fastScanMode && target.name === 'barcodeId' && !event.shiftKey) {
                    event.preventDefault();
                    const rowEl = target.closest('tr');
                    const confirmEl = rowEl?.querySelector('input[name="confirmBarcodeId"]');
                    if (confirmEl && !confirmEl.readOnly) {
                        confirmEl.value = target.value.trim();
                    }
                    syncRowsFromDom();
                    scheduleLiveBarcodeValidation();

                    const allBarcodeInputs = Array.from(
                        (refs.tableBody || document).querySelectorAll('input[name="barcodeId"]:not([readonly]):not([disabled])')
                    );
                    const curIdx = allBarcodeInputs.indexOf(target);
                    const nextTubeInput = curIdx >= 0 ? allBarcodeInputs[curIdx + 1] : null;
                    if (nextTubeInput) {
                        nextTubeInput.focus();
                        nextTubeInput.select?.();
                    } else if (refs.submitBtn && !refs.submitBtn.disabled) {
                        refs.submitBtn.focus();
                    }
                    return;
                }

                if (target.id === 'selectTestDivforSearch') {
                    const rawQuery = String(target.value || '').trim();
                    if (rawQuery.length > 0 && parseQuickCodeInput(rawQuery).length > 0) {
                        return;
                    }
                }

                const activeModal = target.closest('.modal.active, .modal2-overlay[style*="flex"], .modal2-overlay.active');
                const root = activeModal || document.querySelector('.container') || document.body;

                const selector = [
                    'input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([disabled]):not([readonly])',
                    'select:not([disabled]):not([readonly])',
                    'textarea:not([disabled]):not([readonly])',
                    '#submit-btn:not([disabled])',
                ].join(', ');

                const focusable = Array.from(root.querySelectorAll(selector)).filter((el) => {
                    return el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0;
                });

                const index = focusable.indexOf(target);
                if (index === -1) return;

                event.preventDefault();

                if (event.shiftKey) {
                    const prev = focusable[index - 1];
                    if (prev) {
                        prev.focus();
                        if (typeof prev.select === 'function' && prev.type !== 'date' && prev.type !== 'time') {
                            prev.select();
                        }
                    }
                } else {
                    const next = focusable[index + 1];
                    if (next) {
                        next.focus();
                        if (typeof next.select === 'function' && next.type !== 'date' && next.type !== 'time') {
                            next.select();
                        }
                    } else if (refs.submitBtn && !refs.submitBtn.disabled) {
                        refs.submitBtn.focus();
                    }
                }
            });
        }

        function bindEditModeEvents() {
            if (!isEditMode) return;

            refs.submitBtn?.addEventListener('click', () => submitEditedBooking());
            refs.cancelBookingBtn?.addEventListener('click', async () => {
                if (computeEditChangeCount() > 0
                    && !window.confirm('Is booking me unsaved changes hain. Unhe chhodkar booking cancel karein?')) {
                    return;
                }
                try {
                    await cancelCurrentBooking();
                } catch (error) {
                    showMessage(error.message || 'Booking cancel nahi ho saki.', 'error');
                }
            });

            const leave = () => {
                if (computeEditChangeCount() > 0
                    && !window.confirm('Aapke unsaved changes save nahi hue hain. Bina save kiye wapas jaayein?')) {
                    return;
                }
                goBackToBookingList();
            };
            refs.editBackBtn?.addEventListener('click', leave);
            refs.editBlockedBack?.addEventListener('click', goBackToBookingList);
            refs.editResetBtn?.addEventListener('click', discardEditChanges);

            // Booked lines: remove is handled by the shared list; here undo and
            // the reason a line is locked.
            refs.selectedList?.addEventListener('click', (event) => {
                const restore = event.target.closest('[data-action="restore-item"]');
                if (restore) {
                    const key = restore.getAttribute('data-item-key');
                    const item = state.removedItems.get(key);
                    if (item) {
                        state.lockedItems.set(key, item);
                        state.removedItems.delete(key);
                        renderEverything();
                    }
                    return;
                }
                const locked = event.target.closest('[data-action="locked-item"]');
                if (locked) {
                    showMessage(locked.getAttribute('title') || 'Yeh test is booking se hataya nahi ja sakta.', 'error');
                }
            });

            refs.tableBody?.addEventListener('click', (event) => {
                const toggle = event.target.closest('[data-action="unlock-barcode"], [data-action="relock-barcode"]');
                if (!toggle) return;
                syncRowsFromDom();
                const sampleKey = String(toggle.getAttribute('data-sample') || '').toLowerCase();
                if (toggle.getAttribute('data-action') === 'unlock-barcode') {
                    state.unlockedSamples.add(sampleKey);
                } else {
                    state.unlockedSamples.delete(sampleKey);
                }
                renderRows();
                if (toggle.getAttribute('data-action') === 'unlock-barcode') {
                    const rowElement = Array.from(refs.tableBody.querySelectorAll('tr[data-sample-type]'))
                        .find((row) => String(row.getAttribute('data-sample-type') || '').toLowerCase() === sampleKey);
                    const input = rowElement?.querySelector('input[name="barcodeId"]');
                    input?.focus();
                    input?.select?.();
                }
            });

            refs.editRepriceToggle?.addEventListener('change', () => {
                state.repriceExisting = Boolean(refs.editRepriceToggle.checked);
                renderEverything();
            });

            refs.labSelect?.addEventListener('change', () => {
                // back on the booked lab: its own report text comes back too
                if (state.editInitial && refs.labSelect.value === state.editInitial.labValue && refs.labName) {
                    refs.labName.value = state.booking?.labName || state.booking?.savedLab || '';
                }
                syncEditDirtyState();
            });

            // ---- patient payment ----
            refs.editCollectAmount?.addEventListener('input', () => {
                state.collectFollowsDue = false;
                syncPaymentDisplay();
            });
            refs.editCollectAmount?.addEventListener('blur', () => {
                const pay = getEditPaymentState();
                if (pay.rawCollect > pay.due) refs.editCollectAmount.value = pay.due > 0 ? String(pay.due) : '';
                if (pay.rawCollect < 0) refs.editCollectAmount.value = '';
                syncPaymentDisplay();
            });
            refs.editCollectFull?.addEventListener('click', () => {
                state.collectFollowsDue = true;
                syncPaymentDisplay();
            });
            refs.editCollectNone?.addEventListener('click', () => {
                state.collectFollowsDue = false;
                if (refs.editCollectAmount) refs.editCollectAmount.value = '';
                syncPaymentDisplay();
            });
            refs.editRefundAmount?.addEventListener('input', () => syncPaymentDisplay());
            refs.editRefundAmount?.addEventListener('blur', () => {
                const pay = getEditPaymentState();
                if (pay.rawRefund > pay.excess) refs.editRefundAmount.value = pay.excess > 0 ? String(pay.excess) : '';
                if (pay.rawRefund < 0) refs.editRefundAmount.value = '';
                syncPaymentDisplay();
            });
            refs.editRefundFull?.addEventListener('click', () => {
                const pay = getEditPaymentState();
                if (refs.editRefundAmount) refs.editRefundAmount.value = pay.excess > 0 ? String(pay.excess) : '';
                syncPaymentDisplay();
            });

            // any other field: refresh the change counter
            let dirtyFrame = 0;
            const scheduleDirty = () => {
                if (dirtyFrame) return;
                dirtyFrame = window.requestAnimationFrame(() => {
                    dirtyFrame = 0;
                    syncEditDirtyState();
                });
            };
            refs.editLayout?.addEventListener('input', scheduleDirty);
            refs.editLayout?.addEventListener('change', scheduleDirty);

            // ---- review dialog ----
            const closeReview = () => setReviewOpen(false);
            refs.editReviewClose?.addEventListener('click', closeReview);
            refs.editReviewBack?.addEventListener('click', closeReview);
            refs.editReview?.addEventListener('click', (event) => {
                if (event.target === refs.editReview) closeReview();
            });
            refs.editReviewConfirm?.addEventListener('click', () => confirmEditSave({ print: false }));
            refs.editReviewPrint?.addEventListener('click', () => confirmEditSave({ print: true }));
            refs.editReviewReload?.addEventListener('click', async () => {
                setReviewOpen(false);
                hideMessage();
                setLoading(true, 'Latest booking load ho rahi hai…');
                try {
                    await reloadEditBooking();
                    showMessage('Latest booking load ho gayi. Ab apne changes dobara karein.', 'success');
                } catch (error) {
                    showMessage(error.message || 'Booking reload nahi ho saki.', 'error');
                } finally {
                    setLoading(false);
                    syncEditDirtyState();
                }
            });
            document.addEventListener('keydown', (event) => {
                if (event.key === 'Escape' && refs.editReview?.classList.contains('is-open') && refs.editReview.isConnected) {
                    closeReview();
                }
            });
            bindModalElevation(refs.editReview, (el) => el.classList.contains('is-open'));
        }

        function bindNewModeEvents() {
            if (isEditMode) return;

            refs.submitBtn?.addEventListener('click', submitNewBooking);
        }

        // New Booking: everything loads at once, each block in its own region.
        // Order of importance: the patient form is usable immediately, the
        // catalog request goes out first, the rest fills in as it arrives.
        async function initializeNewBookingPage() {
            if (refs.bookingId) {
                refs.bookingId.value = generateBookingId();
            }

            setCurrentDateTime();
            updateBookingMetaPeek();
            hideSingleLayerFields();

            // Server only stores a discount for single-layer lab admins; elsewhere
            // hide it so the bill and the recorded due always match.
            const tenantModelType = resolveTenantModelType();
            if (tenantModelType && tenantModelType !== '1layer') {
                document.querySelector('.nb-discount')?.setAttribute('hidden', '');
                if (refs.discountAmount) refs.discountAmount.value = '';
            }
            syncDiscountDisplay();

            state.doctorsSettled = false;
            const releaseDoctorName = holdInputForData(refs.doctorName, 'Loading doctors…');
            const releaseLabName = holdInputForData(refs.labName, 'Loading labs…');
            const onDoctorsSettled = () => {
                state.doctorsSettled = true;
                releaseDoctorName(updateDoctorField);
                refreshSubmitGate();
                reconcileCatalogDoctor();
            };

            // The doctor select shows "Loading…" (no value) before the catalog
            // request is built, so that request carries no doctor and the
            // server prices it for the default (self) doctor, which is the one
            // the list selects once it arrives (reconcileCatalogDoctor covers
            // the rest).
            if (refs.doctorSelect && !regions) {
                refs.doctorSelect.innerHTML = '<option value="">Loading doctors…</option>';
                refs.doctorSelect.disabled = true;
            }
            const doctorsTask = loadRegion(refs.doctorSelect, async (ctx) => {
                try {
                    return await fetchDoctors('', ctx);
                } finally {
                    if (!ctx || ctx.isCurrent()) onDoctorsSettled();
                }
            }, { label: 'Loading doctors…' });
            const franchiseesTask = loadRegion(refs.franchiseeSelect, (ctx) => fetchSubFranchisees('', '', ctx), {
                label: 'Loading franchisees…',
            });

            // No franchisee is selected yet: the booking is for the account itself.
            state.bookingUserId = getSelectedFranchiseeId() || state.rootUserId || state.bookingUserId;
            const catalogTask = loadInitialCatalog();
            refreshSubmitGate();

            const labsTask = loadRegion(refs.labSelect, async (ctx) => {
                try {
                    return await fetchLabs('', ctx);
                } finally {
                    if (!ctx || ctx.isCurrent()) releaseLabName(updateLabField);
                }
            }, { label: 'Loading labs…', restoreDisabled: true });
            const lastBookingHost = refs.lastBookingId?.closest('.nb-last') || null;
            const lastBookingTask = loadRegion(lastBookingHost, (ctx) => loadLastBooking(ctx).catch((error) => {
                if (!isAbortError(error)) {
                    logNonBlockingApiWarning('Last booking summary failed, page will continue', error);
                }
            }), { skeleton: 'none', label: 'Last booking' });

            await Promise.allSettled([catalogTask, doctorsTask, franchiseesTask, labsTask, lastBookingTask]);
        }

        // First catalog of New Booking: the cached copy at once (if this tab
        // has one for this account), then the server's copy.
        async function loadInitialCatalog() {
            // the request goes out before the cached copy is drawn
            const prefetched = startNewCatalogPrefetch();
            const cache = showCachedCatalog();
            if (cache?.applied) {
                // anything picked from the cached list is kept and repriced
                return refreshCatalogForSelection({ cache, prefetched });
            }
            return loadCatalogSafely({ preserveSelection: false, cache, prefetched });
        }

        // The first New Booking request: no doctor (the server prices it for
        // the default doctor) and the account's own booking user. Used by
        // loadCatalog only if it would ask for exactly that.
        function startNewCatalogPrefetch() {
            if (getBookingCatalogApiMode() === 'legacy') return null;
            syncIdentityState();
            const bookingUserId = state.bookingUserId || '';
            const params = new URLSearchParams();
            if (bookingUserId) params.set('bookingUserId', bookingUserId);
            const promise = requestCatalog(params);
            promise.catch(() => {});
            return {
                promise,
                isUsable(data, searchParams) {
                    if ((searchParams?.get('bookingUserId') || '') !== bookingUserId) return false;
                    const doctorId = searchParams?.get('doctorId') || '';
                    return !doctorId || doctorId === toId(data?.selectedDoctor?._id);
                },
            };
        }

        // Edit Booking: the catalog request goes out together with the edit
        // context, priced as loadCatalog would price it (the booking's doctor
        // and owner, chosen by the server). It is used only if the booking and
        // doctor turn out to be the ones loadCatalog would ask for.
        function startEditCatalogPrefetch(target) {
            if (getBookingCatalogApiMode() === 'legacy') return null;
            const key = target.bookingId || target.docId;
            if (!key) return null;
            const promise = requestCatalog(new URLSearchParams({ editBookingId: key }));
            promise.catch(() => {});
            return {
                promise,
                isUsable(data) {
                    const sameBooking = target.bookingId
                        ? String(state.booking?.bookingId || '') === target.bookingId
                        : toId(state.booking?._id) === target.docId;
                    if (!sameBooking) return false;
                    if (!editPerm('canChangeDoctor') || !state.selectedDoctorId) return true;
                    return toId(data?.selectedDoctor?._id) === state.selectedDoctorId;
                },
            };
        }

        // The edit layout shows at once: field skeletons until the booking is
        // applied, inert (nothing can be typed and then overwritten) until
        // the catalog is in and the starting snapshot is taken.
        function setEditHydrating(stage) {
            const layout = refs.editLayout;
            if (!layout) return;
            const busy = stage === 'fields' || stage === 'data';
            layout.classList.toggle('lf-region-hydrating', stage === 'fields');
            if (busy) {
                layout.setAttribute('aria-busy', 'true');
                layout.setAttribute('inert', '');
            } else {
                layout.removeAttribute('aria-busy');
                layout.removeAttribute('inert');
            }
        }

        async function initializeEditBookingPage() {
            hideSingleLayerFields();
            const target = readEditTarget();
            if (refs.editCode && target.bookingId) refs.editCode.textContent = target.bookingId;

            // Every read starts now; they are applied in the original order:
            // booking -> doctors/labs -> the booking's doctor and lab -> catalog.
            const contextTask = fetchEditContext(target).then(
                (value) => ({ ok: true, value }),
                (error) => ({ ok: false, error })
            );
            const labsRequest = requestJson(`${BASE}/api/v1/user/all-Lab`);
            labsRequest.catch(() => {});
            const catalogPrefetch = startEditCatalogPrefetch(target);

            if (refs.editLayout) refs.editLayout.hidden = false;
            setEditHydrating('fields');
            setSubmitBlock('edit-init', { text: 'Loading booking…' });
            try {
                const contextResult = await contextTask;
                if (pageIsGone()) return;
                if (!contextResult.ok) {
                    showEditBlocked(contextResult.error, target);
                    return;
                }

                if (refs.editBlocked) refs.editBlocked.hidden = true;
                if (refs.editLayout) refs.editLayout.hidden = false;
                applyEditContext(contextResult.value);
                setEditHydrating('data');
                markRegionFilled();

                await settleInitializationTasks([
                    {
                        label: 'Doctors list',
                        run: () => (editPerm('canChangeDoctor') ? fetchDoctors(toId(state.booking?.savedDoctorId)) : Promise.resolve([])),
                    },
                    { label: 'Labs list', run: () => fetchLabs(toId(state.booking?.savedLabId), { prefetched: labsRequest }) },
                ]);
                if (pageIsGone()) return;

                setDoctorFromBooking();
                setLabFromBooking();
                restoreEditReportTexts();
                await loadCatalogSafely({ preserveSelection: false, prefetched: catalogPrefetch });
                if (pageIsGone()) return;
                restoreEditReportTexts();
                renderEverything();
                captureEditSnapshot();
            } finally {
                setEditHydrating(false);
                setSubmitBlock('edit-init', null);
                setLoading(false);
                syncEditDirtyState();
            }
        }

        // The shell may show the page once every read has started (see the
        // page scripts: window.subpageReady); data fills in afterwards.
        let shellReadySent = false;
        function signalShellReady() {
            if (shellReadySent) return;
            shellReadySent = true;
            try {
                options.onShellReady?.();
            } catch (error) {
                // the shell's promise must never break the page
            }
        }

        try {
            hideMessage();
            setLoading(false);
            bindCoreEvents();
            bindNewModeEvents();
            bindEditModeEvents();

            const loading = isEditMode ? initializeEditBookingPage() : initializeNewBookingPage();
            signalShellReady();
            await loading;
        } catch (error) {
            console.error('Booking page initialization failed:', error);
            showMessage(error.message || 'Booking page initialize nahi ho paayi.', 'error');
        } finally {
            // a save started meanwhile keeps its own busy state
            if (!submitBusy) setLoading(false);
            signalShellReady();
            perfMark('settled');
        }
    };
})();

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
            loader: document.querySelector('.loader'),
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
            autoPromptAfterBooking: false,
            // "Full" payment follows the net amount until the user types a custom amount
            paymentFollowsNet: true,
            patientLookupTimer: null,
            patientLookupPhone: '',
            patientLookupData: null,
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

        function setLoading(isLoading) {
            if (refs.loader) {
                refs.loader.style.display = isLoading ? 'flex' : 'none';
            }

            if (refs.submitBtn) {
                refs.submitBtn.disabled = Boolean(isLoading);
            }
            if (refs.mobileSubmit) {
                refs.mobileSubmit.disabled = Boolean(isLoading);
            }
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
            };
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

        async function fetchDoctors(preferredDoctorId = '') {
            try {
                const response = await fetch(`${BASE}/api/v1/user/all-doctor`);
                const data = await getResponseJson(response);

                if (!response.ok) {
                    if (isExpectedEmptyStateResponse(response, data, ['no doctor found', 'no doctors found'])) {
                        state.doctors = [];
                        state.selfDoctorId = '';
                        renderDoctors(preferredDoctorId || state.selectedDoctorId || state.selfDoctorId);
                        return [];
                    }

                    throw new Error(getResponseMessage(data, 'Doctors load nahi ho paye'));
                }

                state.doctors = getArrayResponse(data);
                const selfDoctor = state.doctors.find((doctor) => doctor.isSystemDefault);
                state.selfDoctorId = toId(selfDoctor?._id);
                renderDoctors(preferredDoctorId || state.selectedDoctorId || state.selfDoctorId);
                return state.doctors;
            } catch (error) {
                state.doctors = [];
                state.selfDoctorId = '';
                renderDoctors(preferredDoctorId || state.selectedDoctorId || state.selfDoctorId);
                logNonBlockingApiWarning('Doctors list load failed, page will continue', error);
                return [];
            }
        }

        async function fetchLabs(preferredLabId = '') {
            try {
                const response = await fetch(`${BASE}/api/v1/user/all-Lab`);
                const data = await getResponseJson(response);

                if (!response.ok) {
                    if (isExpectedEmptyStateResponse(response, data, ['no lab found', 'no labs found'])) {
                        state.labs = [];
                        renderLabs(preferredLabId || getSelectedLabId());
                        return [];
                    }

                    throw new Error(getResponseMessage(data, 'Labs load nahi ho paye'));
                }

                state.labs = getArrayResponse(data);
                renderLabs(preferredLabId || getSelectedLabId());
                return state.labs;
            } catch (error) {
                state.labs = [];
                renderLabs(preferredLabId || getSelectedLabId());
                logNonBlockingApiWarning('Labs list load failed, page will continue', error);
                return [];
            }
        }

        async function fetchSubFranchisees(preferredId = '', preferredName = '') {
            syncIdentityState();
            if (!refs.franchiseeSelect) return [];

            if (!state.rootUserId) {
                state.subFranchisees = [];
                renderSubFranchisees(preferredId, preferredName);
                return [];
            }

            try {
                const response = await fetch(`${BASE}/api/v1/user/get-super-franchisee?userId=${state.rootUserId}`);
                const data = await getResponseJson(response);

                if (!response.ok) {
                    if (isExpectedEmptyStateResponse(response, data, ['no franchisee found', 'no franchisees found'])) {
                        state.subFranchisees = [];
                        renderSubFranchisees(preferredId, preferredName);
                        return [];
                    }

                    throw new Error(getResponseMessage(data, 'Franchisee list load nahi ho paayi'));
                }

                state.subFranchisees = getArrayResponse(data);
                renderSubFranchisees(preferredId, preferredName);
                return state.subFranchisees;
            } catch (error) {
                state.subFranchisees = [];
                renderSubFranchisees(preferredId, preferredName);
                logNonBlockingApiWarning('Franchisee list load failed, page will continue', error);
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

        function syncDiscountDisplay() {
            const currentTotal = getCurrentSelectedItems().reduce((sum, item) => sum + toNumber(item.price), 0);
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

            syncPaymentDisplay(payableAmount);
        }

        function roundMoney(value) {
            return Math.round(toNumber(value) * 100) / 100;
        }

        function getNetPayable() {
            const currentTotal = getCurrentSelectedItems().reduce((sum, item) => sum + toNumber(item.price), 0);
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
            const ready = Boolean(String(refs.patientName?.value || '').trim()) && getCurrentSelectionSize() > 0;
            refs.submitBtn.classList.toggle('is-ready', ready);
        }

        function applyDiscountPercent(pct) {
            if (!refs.discountAmount) return;
            const currentTotal = getCurrentSelectedItems().reduce((sum, item) => sum + toNumber(item.price), 0);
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

        async function allocateServerAutoBarcodesForRows(targetSampleType = null) {
            const targetRows = Array.from(state.rowState.values()).filter((r) => {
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

                    const lockedBarcode = state.existingSampleBarcodes.get(normalizedSample)
                        || state.existingSampleBarcodes.get(normalizedSample.toLowerCase())
                        || (state.existingSampleBarcodes.size === 1 ? Array.from(state.existingSampleBarcodes.values())[0] : '');
                    if (lockedBarcode) {
                        existingRow.barcodeId = lockedBarcode;
                        existingRow.confirmBarcodeId = lockedBarcode;
                        existingRow.readOnly = true;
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

                tr.innerHTML = `
                    <td>${index}</td>
                    <td>
                        <div style="font-weight:700;">${escapeHtml(row.sampleType)}</div>
                        ${capBadgeHtml}
                    </td>
                    <td>
                        <div style="display:flex;align-items:center;gap:4px;">
                            <input type="text" name="barcodeId" placeholder="Scan or Enter Barcode" value="${escapeHtml(barcodeValue)}" ${row.readOnly ? 'readonly' : ''} style="margin-bottom:4px;${inputStyle}">
                            ${!row.readOnly ? `<button type="button" class="lf-row-auto-btn" title="Auto-generate unique barcode for this tube" style="height:34px;padding:0 8px;margin-bottom:4px;border:1px solid #cbd5e1;border-radius:6px;background:#f8fafc;color:#2563eb;cursor:pointer;flex-shrink:0;"><i class="fas fa-magic"></i></button>` : ''}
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
                }

                refs.tableBody.appendChild(tr);
                index += 1;
            });

            scheduleLiveBarcodeValidation();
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

        function getFilteredAvailableItems(query = String(refs.availableSearch?.value || '').trim().toLowerCase()) {
            const blockedKeys = new Set([
                ...Array.from(state.lockedItems.keys()),
                ...Array.from(state.newSelectedItems.keys()),
            ]);

            const matched = state.catalogItems.filter((item) => {
                const key = buildItemKey(item.itemType, item.itemId);
                if (blockedKeys.has(key)) {
                    return false;
                }

                if (!query) {
                    return true;
                }

                const searchPool = [
                    item.itemName,
                    item.shortName,
                    item.itemType,
                    item.bookingCode,
                    ensureArray(item.sampleTypes).join(', '),
                ].join(' ').toLowerCase();

                return searchPool.includes(query);
            });

            if (!query) {
                return matched;
            }

            // Sort matched items by Short Name & relevance priority
            return matched.sort((a, b) => {
                const scoreA = scoreSearchMatch(a, query);
                const scoreB = scoreSearchMatch(b, query);
                if (scoreB !== scoreA) {
                    return scoreB - scoreA;
                }
                return String(a.itemName || '').localeCompare(String(b.itemName || ''));
            });
        }

        function getFilteredSelectedItems(query = String(refs.selectedSearch?.value || '').trim().toLowerCase()) {
            const lockedItems = Array.from(state.lockedItems.values()).map((item) => ({
                ...item,
                isLocked: true,
                isExisting: true,
                isRemovable: isEditMode,
            }));
            const newItems = Array.from(state.newSelectedItems.values()).map((item) => ({
                ...item,
                isLocked: false,
                isExisting: false,
                isRemovable: true,
            }));

            return [...lockedItems, ...newItems].filter((item) => {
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

            const query = String(refs.availableSearch?.value || '').trim().toLowerCase();
            const filteredItems = getFilteredAvailableItems(query);

            if (filteredItems.length === 0) {
                refs.availableList.innerHTML = '<span class="tests-name-option" style="cursor:default;">No matching items found</span>';
                return;
            }

            refs.availableList.innerHTML = filteredItems.map((item) => {
                const key = buildItemKey(item.itemType, item.itemId);
                const sampleText = ensureArray(item.sampleTypes).join(', ') || '-';
                const sourceLabel = item.rateSource === 'doctor-rate-card' ? 'Doctor Price' : 'Default Price';
                const codeLabel = item.bookingCode ? ` | Code ${item.bookingCode}` : '';
                return `
                    <span class="tests-name-option" data-action="select-item" data-item-key="${escapeHtml(key)}" style="justify-content:space-between;gap:10px;">
                        <span style="display:flex;flex-direction:column;">
                            <strong>${escapeHtml(item.itemName)}${item.shortName ? ` (${escapeHtml(item.shortName)})` : ''}</strong>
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

        async function loadCatalog({ preserveSelection = true } = {}) {
            syncIdentityState();
            state.selectedDoctorId = getSelectedDoctorId() || state.selfDoctorId;
            updateDoctorField();
            setCatalogLoadingState(true);

            if (getBookingCatalogApiMode() === 'legacy') {
                const legacyData = await loadLegacyBookingCatalog();
                state.supportsAdvancedBookingApi = false;
                applyCatalogState(legacyData, preserveSelection);
                return;
            }

            const searchParams = new URLSearchParams();
            if (state.selectedDoctorId) {
                searchParams.set('doctorId', state.selectedDoctorId);
            }
            if (state.bookingUserId) {
                searchParams.set('bookingUserId', state.bookingUserId);
            }

            const response = await fetch(`${BASE}/api/v1/user/booking-doctor-catalog?${searchParams.toString()}`);
            const data = await getResponseJson(response);

            if (!response.ok) {
                const isMissingAdvancedRoute = response.status === 404
                    && (data.code === 'ROUTE_NOT_FOUND' || String(data.message || '').toLowerCase().includes('could not be found'));

                if (!isMissingAdvancedRoute) {
                    throw new Error(data.message || 'Doctor pricing catalog load nahi ho paya');
                }

                setBookingCatalogApiMode('legacy');
                const legacyData = await loadLegacyBookingCatalog();
                state.supportsAdvancedBookingApi = false;
                applyCatalogState(legacyData, preserveSelection);

                if (!state.legacyCatalogWarningShown) {
                    state.legacyCatalogWarningShown = true;
                    showMessage(
                        'Current running app build me new doctor pricing API available nahi hai. Booking page default catalog par fallback hua hai. Full doctor-wise pricing aur quick groups ke liye app ko restart ya rebuild karein.',
                        'error'
                    );
                }
                return;
            }

            setBookingCatalogApiMode('advanced');
            state.supportsAdvancedBookingApi = true;
            applyCatalogState({
                selfDoctorId: data.selfDoctorId,
                catalog: data.catalog,
                groups: data.groups,
            }, preserveSelection);
        }

        async function loadCatalogSafely(options = {}) {
            try {
                await loadCatalog(options);
                return true;
            } catch (error) {
                applyEmptyCatalogState(Boolean(options.preserveSelection));
                logNonBlockingApiWarning('Catalog load failed, empty state applied', error);
                showMessage(
                    error.message || 'Catalog abhi load nahi ho paya. Page open rahega, lekin items API response aane ke baad hi dikhenge.',
                    'error'
                );
                return false;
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

            if (state.newSelectedItems.has(itemKey)) {
                state.newSelectedItems.delete(itemKey);
            } else if (isEditMode && state.lockedItems.has(itemKey)) {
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

        function appendCommonFormData(formData) {
            const fields = getFormCommonFields();
            const currentSelectedItems = getCurrentSelectedItems();
            Object.entries(fields).forEach(([key, value]) => formData.append(key, value));

            if (isEditMode && state.booking?._id) {
                formData.append('id', String(state.booking._id));
            }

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
            if (isEditMode) {
                formData.append('replaceExistingSelection', 'true');
            }

            // Payment received at the counter (only on the new booking page).
            if (!isEditMode && refs.amountPaid) {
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

        async function submitEditedBooking(submitOpts = {}) {
            const shouldPrint = Boolean(submitOpts?.printAfterSave);
            hideMessage();

            if (reportRequiredFieldsError(getCurrentSelectionSize())) {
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
                const response = await fetch(`${BASE}/api/v1/user/editbookingbookedtests`, {
                    method: 'POST',
                    body: formData,
                });
                const data = await getResponseJson(response);

                if (!response.ok) {
                    throw new Error(getResponseMessage(data, 'Booking update nahi ho saki'));
                }

                const finalBookingId = data?.data?.bookingId || data?.bookingId;
                if (finalBookingId) {
                    if (state.booking) state.booking.bookingId = finalBookingId;
                    try {
                        localStorage.setItem('regId', JSON.stringify(finalBookingId));
                        sessionStorage.setItem('regId', JSON.stringify(finalBookingId));
                        if (state.booking) {
                            localStorage.setItem('booking', JSON.stringify(state.booking));
                            sessionStorage.setItem('booking', JSON.stringify(state.booking));
                        }
                        const currentParams = new URLSearchParams(window.location.search);
                        if (currentParams.get('Name')) {
                            currentParams.set('Name', finalBookingId);
                            window.history.replaceState({ page: 'editbooking' }, '', `?${currentParams.toString()}`);
                        }
                    } catch (e) {}
                }

                showMessage(data.message || 'Booking successfully update ho gayi.', 'success');
                const goAfterEdit = () => {
                    if (typeof window.loadPage === 'function') {
                        const pathLower = String(window.location.pathname || '').toLowerCase();
                        if (pathLower.includes('franchisee')) {
                            window.loadPage('test_booking');
                        } else {
                            window.loadPage('allcases');
                        }
                    }
                };
                if (shouldPrint && (finalBookingId || state.booking?.bookingId)) {
                    const engine = await ensureBarcodeEngine();
                    await engine.openBookingPrintModal({
                        title: `Print Tube Barcodes — #${finalBookingId || state.booking.bookingId}`,
                        bookingIds: [finalBookingId || state.booking.bookingId],
                        onClose: goAfterEdit,
                    });
                } else {
                    setTimeout(goAfterEdit, 700);
                }
            } catch (error) {
                showMessage(error.message || 'Booking edit karte waqt error aaya.', 'error');
            } finally {
                setLoading(false);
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

            if (ensureArray(booking?.selectedItems).length > 0) {
                const itemSampleFromTable = new Map();
                ensureArray(booking?.tableData).forEach((row) => {
                    const st = String(row.typeOfSample || '').trim();
                    if (!st) return;
                    ensureArray(row.ids).forEach((entry) => {
                        const iId = toId(entry.id);
                        if (iId) {
                            if (!itemSampleFromTable.has(iId)) {
                                itemSampleFromTable.set(iId, new Set());
                            }
                            itemSampleFromTable.get(iId).add(st);
                        }
                    });
                });

                booking.selectedItems.forEach((item) => {
                    const itemType = normalizeItemType(item.itemType || item.collectionName);
                    const itemId = toId(item.itemId || item.id);
                    if (!itemType || !itemId) return;

                    let sampleTypes = ensureArray(item.sampleTypes).map(s => String(s).trim()).filter(Boolean);
                    if (sampleTypes.length === 0 && itemSampleFromTable.has(itemId)) {
                        sampleTypes = Array.from(itemSampleFromTable.get(itemId));
                    }

                    const key = buildItemKey(itemType, itemId);
                    state.lockedItems.set(key, {
                        itemType,
                        itemId,
                        collectionName: item.collectionName || COLLECTION_BY_TYPE[itemType],
                        itemName: item.itemName || '',
                        shortName: item.shortName || '',
                        sampleTypes: sampleTypes,
                        price: toNumber(item.price),
                        selectedViaGroupId: toId(item.selectedViaGroupId),
                        selectedViaGroupName: item.selectedViaGroupName || '',
                    });
                });
                return;
            }

            ensureArray(booking?.tableData).forEach((row) => {
                ensureArray(row.ids).forEach((entry) => {
                    const itemType = normalizeItemType(entry.collectionName);
                    const itemId = toId(entry.id);
                    if (!itemType || !itemId) return;

                    const key = buildItemKey(itemType, itemId);
                    if (state.lockedItems.has(key)) return;

                    state.lockedItems.set(key, {
                        itemType,
                        itemId,
                        collectionName: entry.collectionName || COLLECTION_BY_TYPE[itemType],
                        itemName: '',
                        shortName: '',
                        sampleTypes: row.typeOfSample ? [row.typeOfSample] : [],
                        price: 0,
                        selectedViaGroupId: '',
                        selectedViaGroupName: '',
                    });
                });
            });
        }

        function populateEditBarcodeForm() {
            if (!refs.editForm || !state.booking) return;

            refs.editForm.innerHTML = '';

            ensureArray(state.booking.tableData).forEach((row) => {
                const wrapper = document.createElement('div');
                wrapper.className = 'flex flex-col sm:flex-row sm:items-center gap-2 mb-3';
                wrapper.innerHTML = `
                    <span class="text-sm text-gray-600 w-32">${escapeHtml(row.typeOfSample || 'Sample Type')}</span>
                    <input
                        type="text"
                        id="${escapeHtml(toId(row._id))}"
                        value="${escapeHtml(row.barcodeId || row.confirmBarcodeId || '')}"
                        class="mt-1 block w-full border border-gray-300 rounded px-3 py-2 focus:outline-none focus:ring focus:ring-blue-200"
                    />
                `;
                refs.editForm.appendChild(wrapper);
            });
        }

        async function loadExistingBooking() {
            const urlParams = new URLSearchParams(window.location.search);
            const storedRegId = safeJsonParse(localStorage.getItem('regId') || 'null', null);
            const storedBooking = safeJsonParse(localStorage.getItem('booking') || 'null', null);
            const sessionRegId = safeJsonParse(sessionStorage.getItem('regId') || 'null', null);
            const sessionBooking = safeJsonParse(sessionStorage.getItem('booking') || 'null', null);
            const bookingId = urlParams.get('id')
                || urlParams.get('value1')
                || urlParams.get('Name')
                || sessionRegId
                || storedRegId
                || sessionBooking?.bookingId
                || storedBooking?.bookingId;

            const fallbackDocId = urlParams.get('_id')
                || (urlParams.get('id') && urlParams.get('id').length === 24 ? urlParams.get('id') : null)
                || storedBooking?._id
                || sessionBooking?._id;

            if (!bookingId && !fallbackDocId) {
                throw new Error('Booking ID nahi mila');
            }

            const response = await fetch(`${BASE}/api/v1/user/getbooking`, {
                method: 'POST',
                credentials: 'include',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    value1: bookingId || fallbackDocId,
                    id: fallbackDocId || ''
                }),
            });

            const payload = await getResponseJson(response);
            if (!response.ok) {
                throw new Error(getResponseMessage(payload, 'Booking load nahi ho saki'));
            }

            const booking = payload.data || payload;
            state.booking = booking;
            state.bookingUserId = toId(booking.createdBy) || state.bookingUserId;

            if (booking.bookingId) {
                try {
                    localStorage.setItem('regId', JSON.stringify(booking.bookingId));
                    sessionStorage.setItem('regId', JSON.stringify(booking.bookingId));
                    if (urlParams.get('Name') && urlParams.get('Name') !== booking.bookingId) {
                        urlParams.set('Name', booking.bookingId);
                        window.history.replaceState({ page: 'editbooking' }, '', `?${urlParams.toString()}`);
                    }
                } catch (e) {}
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
            if (refs.doctorName) refs.doctorName.value = booking.doctorName || booking.savedDoctor || '';
            if (refs.labName) refs.labName.value = booking.labName || booking.savedLab || '';
            if (refs.discountAmount) refs.discountAmount.value = toNumber(booking.discountamount) > 0 ? String(toNumber(booking.discountamount)) : '';

            const ageParts = parseAgeParts(booking.year);
            if (refs.ageValue) refs.ageValue.value = ageParts.ageValue;
            if (refs.ageUnit) refs.ageUnit.value = ageParts.ageUnit;

            hydrateLockedItemsFromBooking(booking);
            populateEditBarcodeForm();
        }

        async function loadLastBooking() {
            const response = await fetch(`${BASE}/api/v1/user/last-booking`, {
                method: 'POST',
                credentials: 'include',
            });
            const data = await getResponseJson(response);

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
                    setTimeout(() => {
                        if (typeof window.loadPage === 'function') {
                            window.loadPage('allcases');
                        }
                    }, 700);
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

            refs.doctorSelect?.addEventListener('change', async () => {
                try {
                    await loadCatalog({ preserveSelection: true });
                } catch (error) {
                    showMessage(error.message || 'Doctor pricing refresh nahi ho paya.', 'error');
                }
            });

            refs.labSelect?.addEventListener('change', updateLabField);

            refs.franchiseeSelect?.addEventListener('change', async () => {
                state.bookingUserId = getSelectedFranchiseeId() || state.rootUserId || state.bookingUserId;
                try {
                    await loadCatalog({ preserveSelection: true });
                } catch (error) {
                    showMessage(error.message || 'Franchisee change ke baad pricing refresh nahi hua.', 'error');
                }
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
                if (document.querySelector('.modal.active')) return;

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

            refs.submitBtn?.addEventListener('click', submitEditedBooking);
            refs.cancelBookingBtn?.addEventListener('click', async () => {
                try {
                    await cancelCurrentBooking();
                } catch (error) {
                    showMessage(error.message || 'Booking cancel nahi ho saki.', 'error');
                }
            });
            refs.openEditPopup?.addEventListener('click', () => refs.editPopup?.classList.remove('hidden'));
            refs.closeEditPopup?.addEventListener('click', () => refs.editPopup?.classList.add('hidden'));
            refs.saveEditForm?.addEventListener('click', async () => {
                try {
                    await saveEditedBarcodes();
                } catch (error) {
                    showMessage(error.message || 'Barcode update nahi ho paye.', 'error');
                }
            });
        }

        function bindNewModeEvents() {
            if (isEditMode) return;

            refs.submitBtn?.addEventListener('click', submitNewBooking);
        }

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

            await settleInitializationTasks([
                { label: 'Doctors list', run: () => fetchDoctors() },
                { label: 'Labs list', run: () => fetchLabs() },
                { label: 'Franchisee list', run: () => fetchSubFranchisees() },
                { label: 'Last booking summary', run: () => loadLastBooking() },
            ]);

            state.bookingUserId = getSelectedFranchiseeId() || state.rootUserId || state.bookingUserId;
            await loadCatalogSafely({ preserveSelection: false });
        }

        async function initializeEditBookingPage() {
            hideSingleLayerFields();

            await loadExistingBooking();
            await settleInitializationTasks([
                { label: 'Doctors list', run: () => fetchDoctors(toId(state.booking?.savedDoctorId)) },
                { label: 'Labs list', run: () => fetchLabs(toId(state.booking?.savedLabId)) },
                {
                    label: 'Franchisee list',
                    run: () => fetchSubFranchisees(
                        toId(state.booking?.subFranchiseeId),
                        state.booking?.subFranchisee || state.booking?.franchisee || ''
                    ),
                },
                { label: 'Last booking summary', run: () => loadLastBooking() },
            ]);

            setDoctorFromBooking();
            setLabFromBooking();
            setFranchiseeFromBooking();
            await loadCatalogSafely({ preserveSelection: false });
            renderEverything();
        }

        try {
            hideMessage();
            setLoading(false);
            bindCoreEvents();
            bindNewModeEvents();
            bindEditModeEvents();

            if (isEditMode) {
                await initializeEditBookingPage();
            } else {
                await initializeNewBookingPage();
            }
        } catch (error) {
            console.error('Booking page initialization failed:', error);
            showMessage(error.message || 'Booking page initialize nahi ho paayi.', 'error');
        } finally {
            setLoading(false);
        }
    };
})();

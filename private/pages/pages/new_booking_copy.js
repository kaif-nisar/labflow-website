async function bookingload() {
    if (!window.LabflowBookingHelpers) {
        await new Promise((resolve) => {
            const script = document.createElement('script');
            script.src = '/js/bookingPatientHelpers.js';
            script.async = false;
            script.onload = resolve;
            script.onerror = resolve;
            document.head.appendChild(script);
        });
    }

    const bookingHelpers = window.LabflowBookingHelpers || {
        combinePatientTitleAndName: (title, name) => [String(title || '').trim(), String(name || '').trim()].filter(Boolean).join(' '),
        validateDoctorFormPayload: (payload, refs) => {
            if (!String(payload.firstname || '').trim()) {
                return { message: 'Doctor first name is required.', field: refs?.doctorFirstname };
            }
            if (!String(payload.lastname || '').trim()) {
                return { message: 'Doctor last name is required.', field: refs?.doctorLastname };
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

    const patientTitleEl = document.getElementById('patient-title');
    const patientNameEl = document.getElementById('patient-name');
    const patientGenderEl = document.getElementById('patient-gender');
    const patientTitleController = bookingHelpers.bindPatientTitleGenderSync({
        titleSelect: patientTitleEl,
        genderSelect: patientGenderEl,
        nameInput: patientNameEl,
        genderIcon: document.getElementById('patient-gender-icon'),
        genderGroup: patientGenderEl?.closest('.patient-gender-group') || null,
        mode: 'new',
    });

    let totalprice = document.querySelector('#header span');
    const testSelection = document.getElementById('test-selection');
    testSelection.innerHTML = '';
    let total = 0;

    // for fetching tests 
    async function fetchAndPopulateOptions() {

        let randomId = "HL" + Math.floor(Math.random() * 10000000000);
        document.getElementById('random-id').value = randomId;
        try {
            // Fetch data from all three APIs concurrently
            const [testResponse, panelResponse, packageResponse] = await Promise.all([
                fetch(`${BASE_URL}/api/v1/user/get-test?userId=${userId}`, { method: "POST" }),
                fetch(`${BASE_URL}/api/v1/user/get-all-pannels?userId=${userId}`, { method: "POST" }),
                fetch(`${BASE_URL}/api/v1/user/get-all-packages?userId=${userId}`, { method: "POST" })
            ]);

            // Check if all responses are successful
            if (!testResponse.ok || !panelResponse.ok || !packageResponse.ok) {
                throw new Error("One or more API requests failed");
            }

            // Parse JSON responses
            const testData = await testResponse.json();
            const panelData = await panelResponse.json();
            const packageData = await packageResponse.json();
            testSelection.innerHTML = '';
            // Populate test options
            testData.forEach(test => {
                const testElement = document.createElement('span');
                testElement.id = test.testId; // Set the ID based on the test's unique identifier
                testElement.classList.add('tests-name-option');
                testElement.setAttribute('data-price', test.myPrice);
                testElement.setAttribute('sample-Type', test.sampleType);
                testElement.setAttribute('data-id', test.testId)
                testElement.setAttribute('data-collection', "testSchema")

                testElement.setAttribute('shortname', test.Short_name)
                testElement.innerText = `${test.testName}`;
                testSelection.appendChild(testElement);
            });
            // console.log(panelData)
            // Populate panel options
            panelData.forEach(panel => {
                const testElement = document.createElement('span');
                testElement.id = panel.panelId; // Set the ID based on the test's unique identifier
                testElement.classList.add('tests-name-option');
                testElement.setAttribute('data-price', panel.myPrice);
                testElement.setAttribute('sample-Type', panel.sampleType);
                testElement.setAttribute('data-id', panel.panelId)
                testElement.setAttribute('data-collection', "addPannel")

                testElement.innerText = `${panel.panelName}`;
                testSelection.appendChild(testElement);
            });
            // console.log(packageData)
            // Populate package options
            packageData.forEach(pkg => {
                const testElement = document.createElement('span');
                testElement.id = pkg.packageId; // Set the ID based on the test's unique identifier
                testElement.classList.add('tests-name-option');
                testElement.setAttribute('data-id', pkg.packageId)
                testElement.setAttribute('data-price', pkg.myPrice);
                testElement.setAttribute('data-collection', "Package")

                // Combine test samples and panel samples, remove duplicates and nulls
                const combinedSamples = [...(pkg.sampleType || []), ...(pkg.sample_types || [])];
                const uniqueCombinedSamples = [...new Set(combinedSamples)];
                const arrayWithoutNull = uniqueCombinedSamples.filter(item => item !== null);
                testElement.setAttribute('sample-Type', arrayWithoutNull);

                testElement.innerText = `${pkg.packageName}`;
                testSelection.appendChild(testElement);
            });
        } catch (error) {
            console.error("Error fetching and populating options:", error);
        }
    }

    // for fetching doctors
    async function databaseDoctors() {
        try {
            const response = await fetch(`${BASE_URL}/api/v1/user/all-doctor?userId=${userId}`, { method: "GET" })
            const tests = await response.json();
            const subFranchiseeSelect = document.getElementById('doctor-selection');

            tests.forEach(test => {
                const testElement = document.createElement('option');
                testElement.id = "doctor-option-selection";
                testElement.classList.add('doctor-option-selection');
                testElement.setAttribute('doctor-id', test._id);

                const specSuffix = test.specialization ? ` (${test.specialization})` : '';
                testElement.innerText = `${test.firstName} ${test.lastName}${specSuffix}`;
                subFranchiseeSelect.appendChild(testElement);
            });
        } catch (error) {
            console.error("Doctor not Found")

        }
    }

    // for Lab select
    async function databaseLab() {
        try {

            const response = await fetch(`${BASE_URL}/api/v1/user/all-Lab?userId=${userId}`, { method: "GET" })
            const tests = await response.json();
            const LabSelect = document.getElementById('lab-selection');

            tests.forEach(test => {
                const testElement = document.createElement('option');
                testElement.id = "Lab-option-selection";
                testElement.classList.add('Lab-option-selection');
                testElement.setAttribute('Lab-id', test._id);

                testElement.innerText = `${test.LabName}`;
                LabSelect.appendChild(testElement);
            });
        } catch (error) {
            console.error("Lab not found")
        }
    }

    function addlabfunction() {
        try {
            const showModalBtn = document.getElementById('show-modal-btn');
            const modalOverlay = document.getElementById('modal-overlay');
            const closeModalBtn = document.getElementById('close-modal-btn');


            showModalBtn.addEventListener('click', () => {
                modalOverlay.style.display = 'flex';
            });

            closeModalBtn.addEventListener('click', () => {
                modalOverlay.style.display = 'none';
            });

            window.addEventListener('click', (event) => {
                if (event.target === modalOverlay) {
                    modalOverlay.style.display = 'none';
                }
            });
        } catch (error) {
            console.error("Lab not found")
        }
    }

    async function testSelectionfunction() {
        let selectedtests = document.getElementById('test-selected');
        let allTests = document.querySelectorAll(".tests-name-option");
        let tableBody = document.getElementById("tableBody");
        tableBody.innerHTML = "";
        let order = 0;

        allTests.forEach(tests => {
            tests.addEventListener("click", function () {
                const sampletype = tests.getAttribute('sample-type');
                const shortName = tests.getAttribute('shortname');
                const testId = tests.getAttribute('data-id');
                const collectionName = tests.getAttribute('data-collection'); // ✅ Always take from attribute
                const trueOrfalse = sampletype.includes(',');
                const rows = tableBody.querySelectorAll('tr');
                let createRow;

                if (trueOrfalse) {
                    let samplearray = [...new Set(sampletype.split(','))];

                    samplearray.forEach(sample => {
                        let rowExists = false;

                        rows.forEach(row => {
                            const rowSampleType = row.cells[1].innerText;
                            if (rowSampleType === sample) {
                                // ✅ Add test name
                                row.cells[3].innerText += "," + tests.innerText;

                                // ✅ Add test object to row
                                let testData = JSON.parse(row.getAttribute("data-test-data") || "[]");
                                if (!testData.some(item => item.id === testId && item.collectionName === collectionName)) {
                                    testData.push({ id: testId, collectionName: collectionName });
                                }
                                row.setAttribute("data-test-data", JSON.stringify(testData));
                                rowExists = true;
                            }
                        });

                        if (!rowExists) {
                            let randomNumber = Math.floor(100000 + Math.random() * 900000);
                            if (user.tenantId.modelType !== "1layer") randomNumber = "";

                            createRow = document.createElement('tr');
                            createRow.setAttribute("data-test-data", JSON.stringify([{ id: testId, collectionName: collectionName }]));
                            createRow.innerHTML = `
                            <td>${++order}</td>
                            <td>${sample}</td>
                            <td>
                                <input type="text" placeholder="Enter barcodeId" name="barcodeId" value="${randomNumber}">
                                <br>
                                <input type="text" placeholder="Enter SampleId" name="confirmBarcodeId" value="${randomNumber}">
                            </td>
                            <td>${tests.innerText}</td>`;
                            tableBody.appendChild(createRow);
                        }
                    });
                } else {
                    let rowExists = false;

                    rows.forEach(row => {
                        const rowSampleType = row.cells[1].innerText;
                        if (rowSampleType === sampletype) {
                            row.cells[3].innerText += "," + tests.innerText;

                            let testData = JSON.parse(row.getAttribute("data-test-data") || "[]");
                            if (!testData.some(item => item.id === testId && item.collectionName === collectionName)) {
                                testData.push({ id: testId, collectionName: collectionName });
                            }
                            row.setAttribute("data-test-data", JSON.stringify(testData));
                            rowExists = true;
                        }
                    });

                    if (!rowExists) {
                        let randomNumber = Math.floor(100000 + Math.random() * 900000);
                        if (user.tenantId.modelType !== "1layer") randomNumber = "";

                        createRow = document.createElement('tr');
                        createRow.setAttribute("data-test-data", JSON.stringify([{ id: testId, collectionName: collectionName }]));
                        createRow.innerHTML = `
                        <td>${++order}</td>
                        <td>${sampletype}</td>
                        <td>
                            <input type="text" placeholder="Enter barcodeId" name="barcodeId" value="${randomNumber}">
                            <br>
                            <input type="text" placeholder="Enter SampleId" name="confirmBarcodeId" value="${randomNumber}">
                        </td>
                        <td>${tests.innerText}</td>`;
                        tableBody.appendChild(createRow);
                    }
                }

                reindexRows();

                // ✅ Add selected test tag
                const selectedOptions = document.createElement("span");
                selectedOptions.innerText = tests.innerText;
                selectedOptions.classList.add('realSelectedTests');
                tests.style.display = "none";
                let testPrice = tests.getAttribute('data-price');
                total += Math.floor(testPrice);
                totalprice.innerText = `${total}.00`;

                selectedOptions.setAttribute('data-price', testPrice);
                selectedOptions.setAttribute('data-id', testId);
                selectedOptions.setAttribute('shortname', shortName);
                selectedOptions.setAttribute('data-collection', collectionName);
                selectedtests.appendChild(selectedOptions);

                // ✅ Remove selected test
                selectedOptions.addEventListener('click', function () {
                    let removingTestPrice = selectedOptions.getAttribute('data-price');
                    let removingTestId = selectedOptions.getAttribute('data-id');
                    let removingCollection = selectedOptions.getAttribute('data-collection');

                    total -= Math.floor(removingTestPrice);
                    totalprice.innerText = `${total}.00`;

                    tests.style.display = "block";
                    selectedOptions.remove();

                    let rows = tableBody.querySelectorAll('tr');
                    rows.forEach(row => {
                        let testData = JSON.parse(row.getAttribute("data-test-data") || "[]");

                        // Remove test object using id and collection
                        testData = testData.filter(item => !(item.id === removingTestId && item.collectionName === removingCollection));
                        row.setAttribute("data-test-data", JSON.stringify(testData));

                        if (testData.length > 0) {
                            // Rebuild the test names from testData
                            const names = testData.map(item => {
                                const option = document.querySelector(`.tests-name-option[data-id="${item.id}"][data-collection="${item.collectionName}"]`);
                                return option ? option.innerText : "";
                            }).filter(Boolean);

                            row.cells[3].innerText = names.join(', ');
                        } else {
                            row.remove();
                            reindexRows();
                        }
                    });
                });


                function reindexRows() {
                    const rows = document.querySelectorAll('#tableBody tr');
                    rows.forEach((row, index) => {
                        row.querySelector('td').innerText = index + 1;
                    });
                }
            });
        });
    }

    function filterTests() {
        const searchQuery = document.getElementById('selectTestDivforSearch').value.toLowerCase();
        let allOptions = document.querySelectorAll(".tests-name-option");

        allOptions.forEach(option => {
            // Check if the option text includes the search query
            if (option.innerText.toLowerCase().includes(searchQuery) || option.getAttribute('shortname')?.toLowerCase()?.includes(searchQuery)) {
                option.style.display = "";  // Show the option
            } else {
                option.style.display = "none";  // Hide the option
            }
        });
    }

    // Attach search event listener
    document.getElementById('selectTestDivforSearch').addEventListener('input', filterTests);

    function filterselectedTests() {
        const searchQuery = document.getElementById('selectedTestDivforSearch').value.toLowerCase();
        let allOptions = document.querySelectorAll(".realSelectedTests");

        allOptions.forEach(option => {
            // Check if the option text includes the search query
            if (option.innerText.toLowerCase().includes(searchQuery) || option.getAttribute('shortname')?.toLowerCase()?.includes(searchQuery)) {
                option.style.display = "";  // Show the option
            } else {
                option.style.display = "none";  // Hide the option
            }
        });
    }

    // Attach search event listener
    document.getElementById('selectedTestDivforSearch').addEventListener('input', filterselectedTests);

    // adding doctor function
    function clearDoctorModalError() {
        const feedbackEl = document.getElementById('doctorModalFeedback');
        if (feedbackEl) {
            feedbackEl.innerHTML = '';
            feedbackEl.classList.remove('is-visible');
        }
        document.querySelectorAll('#modal .lf-doc-control.is-invalid').forEach((node) => {
            node.classList.remove('is-invalid');
        });
    }

    function showDoctorModalError(message, field = null) {
        clearDoctorModalError();
        const feedbackEl = document.getElementById('doctorModalFeedback');
        if (feedbackEl) {
            feedbackEl.innerHTML = `<i class="fas fa-exclamation-circle" aria-hidden="true"></i><span>${String(message || '').replace(/</g, '&lt;')}</span>`;
            feedbackEl.classList.add('is-visible');
        } else {
            alert(message);
        }
        field?.closest?.('.lf-doc-control')?.classList.add('is-invalid');
    }

    function resetDoctorModalForm() {
        clearDoctorModalError();
        ['firstname', 'lastname', 'specialization', 'doctor-email', 'doctor-dob', 'address'].forEach((id) => {
            const el = document.getElementById(id);
            if (el) el.value = '';
        });
        const genderEl = document.getElementById('doctor-gender') || document.getElementById('gender');
        if (genderEl) genderEl.value = '';
    }

    function addDoctorpage() {
        try {
            const modal = document.getElementById('modal');
            const openModalBtn = document.getElementById('openModalBtn');
            const closeModalBtn = modal?.querySelector('.close');
            const closeFooterBtn = modal?.querySelector('.btn-close');

            openModalBtn?.addEventListener('click', function () {
                resetDoctorModalForm();
                modal?.classList.add('active');
                window.requestAnimationFrame(() => document.getElementById('firstname')?.focus());
            });

            closeModalBtn?.addEventListener('click', function () {
                clearDoctorModalError();
                modal?.classList.remove('active');
            });

            closeFooterBtn?.addEventListener('click', function () {
                clearDoctorModalError();
                modal?.classList.remove('active');
            });

            window.addEventListener('click', function (event) {
                if (event.target === modal) {
                    clearDoctorModalError();
                    modal?.classList.remove('active');
                }
            });

            document.addEventListener('keydown', function (event) {
                if (event.key === 'Escape' && modal?.classList.contains('active')) {
                    clearDoctorModalError();
                    modal.classList.remove('active');
                }
            });

            ['firstname', 'lastname', 'doctor-email'].forEach((id) => {
                const inputEl = document.getElementById(id);
                inputEl?.addEventListener('input', () => {
                    inputEl.closest('.lf-doc-control')?.classList.remove('is-invalid');
                    clearDoctorModalError();
                });
            });
        } catch (error) {
            console.error(error);
        }
    }

    // adding doctor to database
    function addingdoctortodatabase() {
        try {
            const modal = document.getElementById('modal');
            const addDoctorBtn = modal?.querySelector('.btn-add') || document.querySelector('.btn-add');

            addDoctorBtn?.addEventListener('click', async function () {
                clearDoctorModalError();

                const doctorFirstname = document.getElementById('firstname');
                const doctorLastname = document.getElementById('lastname');
                const doctorEmail = document.getElementById('doctor-email');
                const doctorSpecialization = document.getElementById('specialization');
                const doctorDob = document.getElementById('doctor-dob') || document.getElementById('dob');
                const doctorGender = document.getElementById('doctor-gender') || document.getElementById('gender');
                const doctorAddress = document.getElementById('address') || document.getElementById('doctor-address');

                const doctorData = {
                    firstname: doctorFirstname?.value.trim() || '',
                    lastname: doctorLastname?.value.trim() || '',
                    email: doctorEmail?.value.trim() || '',
                    specialization: doctorSpecialization?.value.trim() || '',
                    dob: doctorDob?.value || '',
                    gender: doctorGender?.value || '',
                    address: doctorAddress?.value.trim() || '',
                    userId
                };

                const validationError = bookingHelpers.validateDoctorFormPayload(doctorData, {
                    doctorFirstname,
                    doctorLastname,
                    doctorEmail,
                });
                if (validationError) {
                    showDoctorModalError(validationError.message, validationError.field);
                    validationError.field?.focus?.();
                    return;
                }

                const originalHtml = addDoctorBtn.innerHTML;
                addDoctorBtn.disabled = true;
                addDoctorBtn.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Saving...';

                try {
                    const response = await fetch(`${BASE_URL}/api/v1/user/add-doctor`, {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify(doctorData)
                    });
                    const data = await response.json().catch(() => ({}));
                    if (!response.ok) {
                        throw new Error(data?.message || 'Failed to add doctor.');
                    }

                    const createdDoctor = data.data || data.doctor || data;
                    const doctorSelect = document.getElementById('doctor-selection');
                    if (doctorSelect && createdDoctor?._id) {
                        const opt = document.createElement('option');
                        opt.id = 'doctor-option-selection';
                        opt.classList.add('doctor-option-selection');
                        opt.setAttribute('doctor-id', createdDoctor._id);
                        opt.value = `${createdDoctor.firstName || doctorData.firstname} ${createdDoctor.lastName || doctorData.lastname}`.trim();
                        const specSuffix = createdDoctor.specialization ? ` (${createdDoctor.specialization})` : '';
                        opt.innerText = `${opt.value}${specSuffix}`;
                        doctorSelect.appendChild(opt);
                        doctorSelect.value = opt.value;
                        doctorSelect.dispatchEvent(new Event('change'));
                    }

                    resetDoctorModalForm();
                    modal?.classList.remove('active');
                } catch (error) {
                    console.error('Error:', error);
                    showDoctorModalError(error.message || 'An error occurred while adding the doctor.');
                } finally {
                    addDoctorBtn.disabled = false;
                    addDoctorBtn.innerHTML = originalHtml;
                }
            });
        } catch (error) {
            console.error(error);
        }
    }

    // adding Lab to database
    function addingLabtodatabase() {
        try {
            const addDoctorBtn = document.getElementById('add-lab');

            // Add event listener to the Add Doctor button
            addDoctorBtn.addEventListener('click', function () {
                // Gather form data
                const LabData = {
                    LabName: document.getElementById('lab-name2').value,
                    LabAddress: document.getElementById('lab-address').value,
                    userId
                };


                // Send the data to the backend using fetch
                fetch(`${BASE_URL}/api/v1/user/add-Lab`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify(LabData)
                })
                    .then(response => response.json())
                    .then(data => {
                        if (data.success) {
                            alert('Lab added successfully!');
                            modal.classList.remove('active'); // Close modal on success
                        } else {
                            alert('Failed to add doctor.');
                        }
                    })
                    .catch(error => {
                        console.error('Error:', error);
                        alert('An error occurred while adding the doctor.');
                    });
            });
        } catch (error) {
            console.error('Error:', error);

        }
    }

    let submitButton;

    function currentDateandTime() {
        // Get the input elements
        try {
            const dateInput = document.getElementById('dob');
            const timeInput = document.getElementById('time');

            if (dateInput && timeInput) {
                // Set current date in 'dob' input field
                const today = new Date().toISOString().split('T')[0]; // 'YYYY-MM-DD' format
                dateInput.value = today;

                // Set current time in 'time' input field
                const now = new Date();
                const hours = String(now.getHours()).padStart(2, '0');
                const minutes = String(now.getMinutes()).padStart(2, '0');
                timeInput.value = `${hours}:${minutes}`;

                // Make both inputs readonly
                dateInput.setAttribute('readonly', true);
                timeInput.setAttribute('readonly', true);
            } else {
                console.error('Input elements not found');
            }
        } catch (error) {
            console.error('Error:', error);
        }
    }


    async function doctorInput() {
        const doctorSelectTag = document.getElementById('doctor-selection');
        doctorSelectTag.addEventListener('change', function () {
            const doctorSelectTag = document.getElementById('doctor-selection');
            const selectedDoctor = doctorSelectTag.options[doctorSelectTag.selectedIndex];
            const doctorNameInputField = document.getElementById('doctor-name');

            // Check if the selected option is disabled or has no value
            if (selectedDoctor.value === "NoDoctor" || !selectedDoctor.value) {
                doctorNameInputField.value = ""; // Clear the input if the option is invalid
                doctorNameInputField.style.backgroundColor = "white";
                doctorNameInputField.style.cursor = "text";
                doctorNameInputField.removeAttribute("readonly"); // Allow editing
                return;
            }

            // Update the input field with the selected option's text
            doctorNameInputField.value = selectedDoctor.text;
            doctorNameInputField.style.backgroundColor = "#3333331c";
            doctorNameInputField.style.cursor = "not-allowed";
            doctorNameInputField.setAttribute("readonly", true); // Make it readonly
        });
    }

    async function submitNewBooking() {
        submitButton = document.getElementById('submit-btn');
        if (!submitButton) {
            console.error("Submit button not found");
            return;
        }

        submitButton.addEventListener('click', async function () {

            // Patient name, age and at least one test, panel or package are
            // required. The server enforces the same rule, so it still holds if
            // an open tab has an older copy of the helpers without this check.
            const patientNameInput = document.getElementById('patient-name');
            const ageInput = document.getElementById('ageValue');
            const requiredError = bookingHelpers.validateBookingRequiredFields?.(
                {
                    patientName: patientNameInput?.value,
                    ageValue: ageInput?.value,
                    selectedCount: document.querySelectorAll('#test-selected .realSelectedTests').length,
                },
                {
                    patientName: patientNameInput,
                    ageValue: ageInput,
                    testSearch: document.getElementById('selectTestDivforSearch'),
                }
            );
            if (requiredError) {
                alert(requiredError.message);
                requiredError.field?.focus?.();
                return;
            }

            const tablerows = document.querySelectorAll(".details-section table tbody tr")
            const array = [];

            for (const row of tablerows) {
                const inputvalue = row.querySelector("input[name='barcodeId']").value.trim();
                if (array.includes(inputvalue)) {
                    document.querySelector('.details-section span').style.display = "block";
                    return;
                } else {
                    array.push(inputvalue);
                }
            }

            const successMessage = document.getElementById('successMessage');
            const subfranchiseeSelect = document.getElementById('franchisee-select');
            const doctorSelecttag = document.getElementById('doctor-selection');
            const LabSelecttag = document.getElementById('lab-selection');
            const selectedTestsDropdown = document.getElementById('test-selected'); // Dropdown for selected test

            const ageValue = document.getElementById("ageValue").value;
            const ageUnit = document.getElementById("ageUnit").value;

            let patientAge = `${ageValue} ${ageUnit}`;


            try {

                // Create a FormData object
                const selectedOptions = subfranchiseeSelect?.options[subfranchiseeSelect.selectedIndex];
                const selectedOptionValue = selectedOptions?.value;
                const selectedOptionid = selectedOptions?.getAttribute('id');

                const selectedDoctor = doctorSelecttag?.options[doctorSelecttag.selectedIndex];
                const selectedDoctorValue = selectedDoctor?.value;
                const selectedDoctorid = selectedDoctor?.getAttribute('doctor-id');

                const selectedLab = LabSelecttag?.options[LabSelecttag.selectedIndex];
                const selectedLabValue = selectedLab?.value;
                const selectedLabid = selectedLab?.getAttribute('Lab-id');

                let formData = new FormData();

                const bookingid = document.getElementById('random-id').value;
                const current_date = document.querySelector('input[type="date"]').value;
                const current_time = document.querySelector('input[type="time"]').value;
                const rawPatientName = document.getElementById('patient-name')?.value?.trim() || '';
                if (!rawPatientName) {
                    alert('Patient name is required.');
                    document.getElementById('patient-name')?.focus();
                    return;
                }
                const patient_name = bookingHelpers.combinePatientTitleAndName(
                    document.getElementById('patient-title')?.value || '',
                    rawPatientName
                );
                const total = document.getElementById('total').innerText;
                // Get the selected test/package
                // let selectedTestId = [];
                //  const selectedTest = testSelection.options[testSelection.selectedIndex]; // Get selected test from the dropdown
                //  selectedTestId = selectedTest.id; // Get the test ID (which is stored in the option's id attribute)
                // formData.append('testId', selectedTestId);

                // Append all input values including the file
                formData.append('barcodeId', bookingid);
                formData.append('date', current_date);
                formData.append('time', current_time);
                formData.append('createdbyuser', username);
                formData.append('courierName', document.getElementById('courier-name')?.value || "");
                formData.append('courierId', document.getElementById('courier-id')?.value || "");
                formData.append('patientName', patient_name);
                formData.append('year', patientAge);
                formData.append('gender', document.getElementById('patient-gender').value);
                formData.append('patientPhone', document.getElementById('patient-phone').value);
                formData.append('doctorName', document.getElementById('doctor-name')?.value || "");
                formData.append('labName', document.getElementById('lab-name')?.value || "");
                formData.append('subFranchisee', selectedOptionValue || '');
                formData.append('subFranchiseeId', selectedOptionid || null);
                formData.append('savedDoctor', selectedDoctorValue || "");
                formData.append('savedDoctorId', selectedDoctorid || null);
                formData.append('savedLab', selectedLabValue || "");
                formData.append('savedLabId', selectedLabid || null);
                formData.append('franchisee', document.getElementById('franchisee-select')?.value || "");
                formData.append('clinicalHistory', document.getElementById('clinical-history').value);
                formData.append('total', total);
                formData.append('userId', userId);
                formData.append('discountamount', document.getElementById('discount-amount').value);
                formData.append('discountunit', document.getElementById('discount-percentage').value.replace('%', ''));
                // Get the selected test/package IDs
                const selectedTestIds = []; // Initialize an array to store selected test IDs
                if (selectedTestsDropdown) {
                    const allselectedoptions = selectedTestsDropdown.querySelectorAll('.realSelectedTests');
                    Array.from(allselectedoptions).forEach(option => {
                        const testId = option.getAttribute('data-id');
                        if (testId) {
                            selectedTestIds.push(testId);
                        }
                    });
                } else {
                    console.error("Error: Selected test dropdown not found or has no options.");
                }
                // Append selected test IDs as a JSON string
                formData.append('testIds', JSON.stringify(selectedTestIds));
                // Get the file input and append the file
                const file = document.querySelector('.file-input input[type="file"]').files[0];
                if (file) {
                    formData.append('file', file);  // Append the file to the FormData object
                }

                // Collect table data and append as a JSON string (or append each value individually)
                const tableData = [];
                const tableRows = document.querySelectorAll('#tableBody tr');
                tableRows.forEach((row, index) => {
                    if (index >= 0) {  // Ensure valid rows
                        const typeOfSample = row.cells[1].textContent.trim();
                        const ids = JSON.parse(row.getAttribute("data-test-data"));
                        const barcodeId = row.cells[2].querySelector('input[name="barcodeId"]').value.trim();
                        const confirmBarcodeId = row.cells[2].querySelector('input[name="confirmBarcodeId"]').value.trim();
                        const testName = row.cells[3].textContent.trim();


                        if (barcodeId !== confirmBarcodeId) {

                            alert(`${barcodeId} and ${confirmBarcodeId} not match`);
                            throw new Error(`Row ${index + 1}: Entered Barcode ID and Confirm Barcode ID do not match.`);
                        }
                        tableData.push({ typeOfSample, confirmBarcodeId, testName, ids });
                    }
                });

                //console.log("table ka data: ", tableData)
                // Append tableData as a JSON string
                formData.append('tableData', JSON.stringify(tableData));
                //console.log("that is the: ", formData);
                // Send the form data using fetch
                const response = await fetch(`${BASE_URL}/api/v1/user/new-booking`, {
                    method: 'POST',
                    body: formData // Pass FormData object directly
                });
                const data = await response.json();
                if (response.ok) {
                    patientTitleController.recordTitleUsage(document.getElementById('patient-title')?.value || '');
                    successMessage.style.height = '4rem';
                    setTimeout(() => {
                        successMessage.style.height = '0rem';
                        loadPage('allcases');
                    }, 500);
                    if (window.__lfSubFranPrintAfterSave && window.LabFlowBarcode?.openBookingPrintModal) {
                        window.__lfSubFranPrintAfterSave = false;
                        await window.LabFlowBarcode.openBookingPrintModal({
                            title: `Print Tube Barcodes — #${bookingid}`,
                            bookingIds: [bookingid],
                            onClose: () => loadPage('test_booking_copy'),
                        });
                        return;
                    }
                    console.log("Test booked successfully")
                } else {
                    alert(data?.message || (typeof data === 'string' ? data : 'Booking failed'))
                    console.error("Error:", data);
                }
            } catch (error) {
                console.error("Error during booking:", error);
            }
        });
    }

    async function lastBookingDatails() {
        try {
            const response = await fetch(`${BASE_URL}/api/v1/user/last-booking`, {
                method: "POST"
            })

            const data = await response.json();

            if (!response.ok || data?.status === "empty") {
                throw new Error("something went wrong")
            }

            document.getElementById('last-booking-id').innerText = data.bookingId || "_______";
            const dateFromDb = new Date(data?.date);
            const options = {
                day: 'numeric',
                month: 'long', // This will give you the full month name like "January"
                year: 'numeric'
            };
            const formattedDate = dateFromDb.toLocaleDateString('en-US', options);
            document.getElementById('last-booking-date').innerText = formattedDate || "______";
            document.getElementById('last-booking-time').innerText = data.time || "______";
            document.getElementById('last-booking-total').innerText = data.total || "______";
            document.getElementById('last-booking-patient').innerText = data.patientName || "______";

        } catch (error) {
            console.log(error.message);
        }
    }
    async function LabInput() {
        const LabSelectTag = document.getElementById('lab-selection');
        LabSelectTag.addEventListener('change', function () {
            const LabSelectTag = document.getElementById('lab-selection');
            const selectedLab = LabSelectTag.options[LabSelectTag.selectedIndex];
            const LabNameInputField = document.getElementById('lab-name');

            // Check if the selected option is disabled or has no value
            if (selectedLab.value === "NoLab" || !selectedLab.value) {
                LabNameInputField.value = ""; // Clear the input if the option is invalid
                LabNameInputField.style.backgroundColor = "white";
                LabNameInputField.style.cursor = "text";
                LabNameInputField.removeAttribute("readonly"); // Allow editing
                return;
            }

            // Update the input field with the selected option's text
            LabNameInputField.value = selectedLab.text;
            LabNameInputField.style.backgroundColor = "#3333331c";
            LabNameInputField.style.cursor = "not-allowed";
            LabNameInputField.setAttribute("readonly", true); // Make it readonly
        });
    }


    // (async function aut() {
    //     // Step 2: Event listener for franchisee selection
    //     const franchiseeSelect = document.getElementById('franchisee-select')
    //     franchiseeSelect.addEventListener("change", async function (e) {
    //         // Selected option
    //         const selectedOption = franchiseeSelect.selectedOptions[0];
    //         // Get the data-id from the selected option
    //         const selectedFranchiseeId = selectedOption.getAttribute("data-id");
    //         console.log(selectedFranchiseeId)
    //         if (selectedFranchiseeId !== "-- No Franchisee Selected --") {
    //             userId = selectedFranchiseeId
    //             try {
    //                 // Fetch data from all three APIs concurrently
    //                 const [testResponse, panelResponse, packageResponse] = await Promise.all([
    //                     fetch(`${BASE_URL}/api/v1/user/get-test?userId=${userId}`, { method: "POST" }),
    //                     fetch(`${BASE_URL}/api/v1/user/get-all-pannels?userId=${userId}`, { method: "POST" }),
    //                     fetch(`${BASE_URL}/api/v1/user/get-all-packages?userId=${userId}`, { method: "POST" })
    //                 ]);

    //                 // Check if all responses are successful
    //                 if (!testResponse.ok || !panelResponse.ok || !packageResponse.ok) {
    //                     throw new Error("One or more API requests failed");
    //                 }

    //                 // Parse JSON responses
    //                 const testData = await testResponse.json();
    //                 const panelData = await panelResponse.json();
    //                 const packageData = await packageResponse.json();
    //                 testSelection.innerHTML = '';
    //                 // Populate test options
    //                 testData.forEach(test => {
    //                     const testElement = document.createElement('option');
    //                     testElement.id = test.testId; // Set the ID based on the test's unique identifier
    //                     testElement.classList.add('tests-name-option');
    //                     testElement.setAttribute('data-price', test.finalPrice);
    //                     testElement.setAttribute('sample-Type', test.sampleType);
    //                     testElement.setAttribute('data-id', test.testId)
    //                     testElement.innerText = `${test.testName}`;
    //                     testSelection.appendChild(testElement);
    //                 });
    //                 console.log(panelData)
    //                 // Populate panel options
    //                 panelData.forEach(panel => {
    //                     const testElement = document.createElement('option');
    //                     testElement.id = panel.panelId; // Set the ID based on the test's unique identifier
    //                     testElement.classList.add('tests-name-option');
    //                     testElement.setAttribute('data-price', panel.finalPrice);
    //                     testElement.setAttribute('sample-Type', panel.sampleType);
    //                     testElement.setAttribute('data-value', panel.panelId)
    //                     testElement.innerText = `${panel.panelName}`;
    //                     testSelection.appendChild(testElement);
    //                 });
    //                 console.log(packageData)
    //                 // Populate package options
    //                 packageData.forEach(pkg => {
    //                     const testElement = document.createElement('option');
    //                     testElement.id = pkg.packageId; // Set the ID based on the test's unique identifier
    //                     testElement.classList.add('tests-name-option');
    //                     testElement.setAttribute('data-value', pkg.packageId)
    //                     testElement.setAttribute('data-price', pkg.finalPrice);

    //                     // Combine test samples and panel samples, remove duplicates and nulls
    //                     const combinedSamples = [...pkg.sampleType, ...pkg.sample_types];
    //                     const uniqueCombinedSamples = [...new Set(combinedSamples)];
    //                     const arrayWithoutNull = uniqueCombinedSamples.filter(item => item !== null);
    //                     testElement.setAttribute('sample-Type', arrayWithoutNull);

    //                     testElement.innerText = `${pkg.packageName}`;
    //                     testSelection.appendChild(testElement);
    //                 });

    //                 testSelectionfunction()
    //             } catch (error) {
    //                 console.error("Error fetching and populating options:", error);
    //             }
    //         }
    //     })
    // })();




    async function initialization() {
        const functions = [
            fetchAndPopulateOptions,
            lastBookingDatails,
            //  databasesubfranchisee,
            databaseDoctors,
            databaseLab,
            currentDateandTime,
            doctorInput,
            LabInput,
            addlabfunction,
            addingLabtodatabase,
            addingdoctortodatabase,
            addDoctorpage,
            testSelectionfunction,
            submitNewBooking,
        ];

        for (const func of functions) {
            try {
                await func(); // Execute each function
            } catch {
                // Ignore the error and continue with the next function
            }
        }
    }
    await initialization();

    (function setupSubFranchiseeBarcodeToolbar() {
        const tableBodyEl = document.getElementById('tableBody');
        const detailsSec = tableBodyEl?.closest('.details-section');
        if (!detailsSec || detailsSec.querySelector('#lf-subfran-bc-bar')) return;

        const bar = document.createElement('div');
        bar.id = 'lf-subfran-bc-bar';
        bar.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;flex-wrap:wrap;padding:8px 10px;margin-bottom:10px;border-radius:8px;background:#eff6ff;border:1px solid #bfdbfe;';
        bar.innerHTML = `
            <span style="font-size:11.5px;font-weight:700;color:#1e40af;"><i class="fas fa-bolt"></i> 1-Scan Gun Ready</span>
            <div style="display:flex;gap:5px;flex-wrap:wrap;">
                <button type="button" id="lf-sf-pick-btn" style="padding:5px 9px;border-radius:6px;font-size:11.5px;font-weight:700;border:1px solid #059669;background:#059669;color:#fff;cursor:pointer;">
                    <i class="fas fa-tag"></i> Pick Pre-Barcode
                </button>
                <button type="button" id="lf-sf-auto-btn" style="padding:5px 9px;border-radius:6px;font-size:11.5px;font-weight:700;border:1px solid #2563eb;background:#2563eb;color:#fff;cursor:pointer;">
                    <i class="fas fa-magic"></i> Auto-Generate
                </button>
                <button type="button" id="lf-sf-studio-btn" style="padding:5px 9px;border-radius:6px;font-size:11.5px;font-weight:700;border:1px solid #cbd5e1;background:#fff;color:#1e293b;cursor:pointer;">
                    <i class="fas fa-barcode"></i> Studio
                </button>
            </div>
        `;
        const tbl = detailsSec.querySelector('table');
        // The table may sit inside a wrapper: insert next to it, in its own parent.
        if (tbl && tbl.parentNode) tbl.parentNode.insertBefore(bar, tbl);
        else detailsSec.prepend(bar);

        tableBodyEl.addEventListener('input', (e) => {
            if (e.target?.name === 'barcodeId') {
                const c = e.target.closest('tr')?.querySelector('input[name="confirmBarcodeId"]');
                if (c) c.value = e.target.value.trim();
            }
        });
        tableBodyEl.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && e.target?.name === 'barcodeId') {
                e.preventDefault();
                const c = e.target.closest('tr')?.querySelector('input[name="confirmBarcodeId"]');
                if (c) c.value = e.target.value.trim();
                const all = Array.from(tableBodyEl.querySelectorAll('input[name="barcodeId"]'));
                const nxt = all[all.indexOf(e.target) + 1];
                if (nxt) nxt.focus();
                else document.getElementById('submit-btn')?.focus();
            }
        });

        bar.querySelector('#lf-sf-pick-btn')?.addEventListener('click', async () => {
            const rows = Array.from(tableBodyEl.querySelectorAll('tr')).filter((r) => r.querySelector('input[name="barcodeId"]'));
            if (!rows.length) {
                alert('Please select at least one test first.');
                return;
            }
            const res = await fetch(`${BASE_URL}/api/v1/user/barcodes/pick-unused`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ count: rows.length }),
            });
            const d = await res.json();
            if (!d?.barcodes?.length) {
                alert(d?.message || 'No unused pre-barcodes in pool. Generate a batch in Print Barcodes Studio.');
                return;
            }
            rows.forEach((r, idx) => {
                if (d.barcodes[idx]) {
                    r.querySelector('input[name="barcodeId"]').value = d.barcodes[idx];
                    r.querySelector('input[name="confirmBarcodeId"]').value = d.barcodes[idx];
                }
            });
        });

        bar.querySelector('#lf-sf-auto-btn')?.addEventListener('click', async () => {
            const rows = Array.from(tableBodyEl.querySelectorAll('tr')).filter((r) => r.querySelector('input[name="barcodeId"]'));
            if (!rows.length) {
                alert('Please select at least one test first.');
                return;
            }
            const res = await fetch(`${BASE_URL}/api/v1/user/barcodes/next-auto`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'include',
                body: JSON.stringify({ count: rows.length }),
            });
            const d = await res.json();
            if (Array.isArray(d?.barcodes)) {
                rows.forEach((r, idx) => {
                    if (d.barcodes[idx]) {
                        r.querySelector('input[name="barcodeId"]').value = d.barcodes[idx];
                        r.querySelector('input[name="confirmBarcodeId"]').value = d.barcodes[idx];
                    }
                });
            }
        });

        bar.querySelector('#lf-sf-studio-btn')?.addEventListener('click', () => {
            if (typeof loadPage === 'function') loadPage('barcodeManager');
        });

        const submitBtnEl = document.getElementById('submit-btn');
        if (submitBtnEl && !document.getElementById('sf-submit-print-btn')) {
            const spBtn = document.createElement('button');
            spBtn.type = 'button';
            spBtn.id = 'sf-submit-print-btn';
            spBtn.style.cssText = 'margin-left:10px;padding:10px 18px;border-radius:8px;border:1px solid #059669;background:#059669;color:#fff;font-weight:700;cursor:pointer;';
            spBtn.innerHTML = '<i class="fas fa-print"></i> Submit & Print Barcodes';
            submitBtnEl.insertAdjacentElement('afterend', spBtn);
            spBtn.addEventListener('click', () => {
                window.__lfSubFranPrintAfterSave = true;
                submitBtnEl.click();
            });
        }
    })();




}
bookingload();

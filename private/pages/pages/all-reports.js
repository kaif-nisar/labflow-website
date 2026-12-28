// Escape text for HTML and show who booked (network view). Declared with
// "function" so the shell can run this file again on every visit.
function lfListEscape(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function lfBookedBy(booking) {
  const owner = booking && booking.createdBy;
  if (!owner || typeof owner !== 'object') return '';
  const me = typeof userId !== 'undefined' ? String(userId) : '';
  if (String(owner._id || '') === me) return '';
  return '<div style="font-size:11px;color:#6b7280">by ' + lfListEscape(owner.fullName || owner.username || '') + '</div>';
}

// X-Ray / ultrasound reports of the listed bookings: chip + view / send popup
// (public/js/radiologyQuickActions.js, loaded on first use).
function lfRadiologyDecorate(items, cellIndex) {
  if (!items || !items.length) return;
  const run = function () { window.LabFlowRadiologyQuick.decorate(items, { cellIndex: cellIndex }); };
  if (window.LabFlowRadiologyQuick) return run();
  const script = document.createElement('script');
  script.src = '/js/radiologyQuickActions.js?v=1';
  script.async = true;
  script.onload = function () { if (window.LabFlowRadiologyQuick) run(); };
  document.head.appendChild(script);
}

// "Smart Report" button of each listed booking (public/js/smartReport.js, loaded on first use).
function lfSmartReportDecorate(rows) {
  const run = function () {
    rows.forEach(function (item) {
      item.row.lastElementChild.insertAdjacentHTML('beforeend', '<div>' + window.LabFlowSmartReport.button(item.bookingId) + '</div>');
    });
  };
  if (window.LabFlowSmartReport) return run();
  const script = document.createElement('script');
  script.src = '/js/smartReport.js?v=1';
  script.async = true;
  script.onload = run;
  document.head.appendChild(script);
}

(function hort() {
    let bookings = [];
    let allRows = [];

    // ============= FIXED: Fetch Bookings =============
    async function fetchBookings(startDate = '', endDate = '', franchiseeId = '') {
        if (!franchiseeId) {
            franchiseeId = userId;
        }
        const tableBody = document.querySelector('#tab');

        let query = `?status=completed&startDate=${startDate}&endDate=${endDate}`;
        if (franchiseeId) {
            query += `&franchiseeId=${franchiseeId}`;
        }

        try {
            const response = await fetch(`${BASE_URL}/api/v1/user/bookings${query}`);
            if (!response.ok) throw new Error('Failed to fetch bookings');

            const result = await response.json();
            
            // ✅ FIX: Handle different response structures
            if (Array.isArray(result)) {
                bookings = result;
            } else if (result.data && Array.isArray(result.data)) {
                bookings = result.data;
            } else if (result.bookings && Array.isArray(result.bookings)) {
                bookings = result.bookings;
            } else {
                console.log('No bookings data found');
                bookings = [];
            }

            // ✅ Clear table
            tableBody.innerHTML = '';

            // ✅ Show "No data" message if empty
            if (bookings.length === 0) {
                tableBody.innerHTML = `
                    <tr>
                        <td colspan="6" class="p-4 text-center text-gray-500">
                            <i class="fas fa-inbox text-4xl mb-2"></i><br>
                            No completed bookings found
                        </td>
                    </tr>
                `;
                allRows = [];
                return;
            }

            const fragment = document.createDocumentFragment();
            const radiologyItems = [];

            bookings.forEach((booking, index) => {
                const tests = Array.isArray(booking.tableData)
                    ? booking.tableData.map(test => `${test.testName} (${test.typeOfSample}) - ${test.barcodeId}`).join('<br>')
                    : 'No tests available';

                const sampleId = Array.isArray(booking.tableData) && booking.tableData[0]?.barcodeId
                    ? booking.tableData[0].barcodeId
                    : 'N/A';

                const row = document.createElement('tr');
                row.className = 'bg-green-50';
                row.innerHTML = `
                    <td class="p-2 border"><input type="checkbox" class="report-checkbox"></td>
                    <td class="p-2 border"><a href="#" class="text-blue-500 hover:underline" title="click to download report">${booking.bookingId}</a></td>
                    <td class="p-2 border">${lfListEscape(booking.patientName)}${lfBookedBy(booking)}</td>
                    <td class="p-2 border">${sampleId || 'N/A'}</td>
                    <td class="p-2 border">${booking.doctorName || 'N/A'}</td>
                    <td class="p-2 border">${tests}</td>   
                `;
                fragment.appendChild(row);
                radiologyItems.push({ row, bookingId: booking.bookingId, patientName: booking.patientName });
            });

            tableBody.appendChild(fragment);
            allRows = Array.from(tableBody.querySelectorAll('tr'));
            lfRadiologyDecorate(radiologyItems, 5);
            lfSmartReportDecorate(radiologyItems);
            document.getElementById('search-input').value = '';

        } catch (error) {
            console.error('Error fetching bookings:', error);
            tableBody.innerHTML = `
                <tr>
                    <td colspan="6" class="p-4 text-center text-red-500">
                        <i class="fas fa-exclamation-triangle text-4xl mb-2"></i><br>
                        Failed to load bookings. Please check your connection.
                    </td>
                </tr>
            `;
            allRows = [];
        }
    }

    // ============= FIXED: Sub-franchisee Function =============
    async function subfranchisee() {
        try {
            const response = await fetch(`${BASE_URL}/api/v1/user/get-super-franchisee?userId=${userId}`, { 
                method: "GET" 
            });
            
            // ✅ Quietly skip if not available
            if (!response.ok) {
                console.log('Sub-franchisees not available, skipping...');
                return;
            }
            
            const allsubfran = await response.json();
            const subFranchiseeSelect = document.getElementById('franchisee-select');
            
            // ✅ Handle different response structures
            let subFranchisees = [];
            
            if (Array.isArray(allsubfran)) {
                subFranchisees = allsubfran;
            } else if (allsubfran.message && Array.isArray(allsubfran.message)) {
                subFranchisees = allsubfran.message;
            } else if (allsubfran.data && Array.isArray(allsubfran.data)) {
                subFranchisees = allsubfran.data;
            }
            
            // ✅ Skip if no franchisees
            if (subFranchisees.length === 0) {
                console.log('No sub-franchisees found');
                return;
            }
            
            // ✅ Populate dropdown
            // "Whole network": every account below me (the server checks it).
            const networkOption = document.createElement('option');
            networkOption.setAttribute('data-id', 'network');
            networkOption.innerText = '-- My whole network --';
            subFranchiseeSelect.appendChild(networkOption);

            subFranchisees.forEach(subfran => {
                const testElement = document.createElement('option');
                testElement.classList.add('subFranchisee-option');
                testElement.setAttribute("data-id", subfran._id);
                testElement.innerText = subfran.fullName || subfran.name || 'Unknown';
                subFranchiseeSelect.appendChild(testElement);
            });
            
        } catch (error) {
            console.log('Sub-franchisees could not be loaded, continuing...');
        }
    }

    // ============= Utility Functions =============
    
    // Get date 24 hours ago
    function getLast24HoursDate() {
        const now = new Date();
        const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
        return new Date(yesterday.getTime() - yesterday.getTimezoneOffset() * 60000).toISOString().split('T')[0];
    }

    // Get today's date
    function getTodayDate() {
        const today = new Date();
        return new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().split('T')[0];
    }

    // Set default dates (last 24 hours)
    function setDefaultDates() {
        const startDateInput = document.getElementById('start-date');
        const endDateInput = document.getElementById('end-date');
        
        startDateInput.value = getLast24HoursDate();
        endDateInput.value = getTodayDate();
    }

    // ============= Initialize =============
    (async function loadBookings() {
        // Set default dates (last 24 hours)
        setDefaultDates();
        
        // Load sub-franchisees
        await subfranchisee();
        
        // Fetch bookings with default 24 hours range
        const startDate = getLast24HoursDate();
        const endDate = getTodayDate();
        await fetchBookings(startDate, endDate);
    })();

    // ============= Search Button =============
    document.querySelector('#search-button').addEventListener('click', function () {
        const startDate = document.getElementById('start-date').value;
        const endDate = document.getElementById('end-date').value;
        const franchiseeSelect = document.getElementById('franchisee-select');
        const selectedOption = franchiseeSelect.options[franchiseeSelect.selectedIndex];
        const franchiseeId = selectedOption ? selectedOption.getAttribute('data-id') : null;

        fetchBookings(startDate, endDate, franchiseeId);
    });

    // ============= Download PDF =============
    async function downloadPdf() {
        document.querySelector(".table-container").addEventListener("click", async function (event) {
            const letterPadOption = document.getElementById('myselect').value;
            const target = event.target;
            const anchor = target.closest("a");
            const row = target.closest('tr');

            if (anchor && row) {
                const patientname = row.cells[2].textContent;
                const bookingId = row.cells[1].textContent;

                // only X-Ray / ultrasound in this booking: its report is the radiology report
                if (row.getAttribute('data-radiology-only') === '1' && window.LabFlowRadiologyQuick) {
                    event.preventDefault();
                    window.LabFlowRadiologyQuick.open(bookingId.trim());
                    return;
                }

                patientDetails = await fetchreport(bookingId);
                if (patientDetails?.walletHold) {
                    // Held on the server (negative booking wallet): explain, never download.
                    window.LabFlowReportHold?.show(patientDetails.walletHold);
                    return;
                }
                if (patientDetails) {
                    autogeneratingpdf({
                        value1: patientDetails._id,
                        startDate: letterPadOption,
                        patientname
                    });
                }
            }
        });
    }

    async function autogeneratingpdf({ value1 = "", startDate = "", patientname, labinchargesign = null,
        checkBox = false, labinchargeinfo = "", backgroundImageUrl = null, headermargin, footermargin,
        marginRight, marginLeft, labinchargesignurl = null, selectedFontSize, RowSpacing, HighLow,
        HLinred, BoldRow, showInvest } = {}) {

        const loader = document.querySelector('#loader1');

        try {
            loader.style.display = 'flex';
            const response = await fetch(`${BASE_URL}/api/v1/user/get-pdf`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    value1, labinchargesign, checkBox: startDate === "with" ? false : true, labinchargeinfo,
                    backgroundImageUrl, headermargin, footermargin, marginRight, marginLeft,
                    labinchargesignurl, selectedFontSize, RowSpacing, HighLow, HLinred, BoldRow, showInvest
                })
            });

            if (!response.ok) { const failure = await response.json().catch(() => null); throw Object.assign(new Error('PDF generation failed'), { serverMessage: failure?.message, code: failure?.code }); }

            const pdfBlob = await response.blob();
            const pdfUrl = URL.createObjectURL(pdfBlob);

            const link = document.createElement('a');
            link.href = pdfUrl;
            link.download = `${patientname}.pdf`;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            URL.revokeObjectURL(pdfUrl);
        } catch (error) {
            console.error('Error generating PDF:', error);
            // A wallet hold is explained by the report-hold notice already on screen.
            if (error?.code !== 'WALLET_NEGATIVE') alert(error?.serverMessage || 'Failed to generate PDF. Please try again.');
        } finally {
            loader.style.display = 'none';
        }
    }

    async function fetchreport(value1) {
        try {
            const response = await fetch(`${BASE_URL}/api/v1/user/ReportData`, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({ value1 })
            });

            if (!response.ok) {
                const failure = await response.json().catch(() => null);
                // Negative booking wallet: the server holds the report.
                if (failure?.code === 'WALLET_NEGATIVE') return { walletHold: failure };
                throw new Error("Failed to fetch report data");
            }

            return await response.json();
        } catch (error) {
            console.error('Error fetching report:', error);
            return null;
        }
    }

    downloadPdf();

    // ============= Search Functionality =============
    const searchInput = document.getElementById('search-input');
    searchInput.addEventListener('input', function (e) {
        const searchTerm = e.target.value.toLowerCase().trim();

        if (!searchTerm) {
            allRows.forEach(row => {
                row.style.display = '';
            });
            updateMergeButtonVisibility();
            return;
        }

        allRows.forEach(row => {
            const cells = Array.from(row.cells).slice(1);
            const rowText = cells.map(cell => {
                return cell.textContent || cell.innerText;
            }).join(' ').toLowerCase();

            if (rowText.includes(searchTerm)) {
                row.style.display = '';
            } else {
                row.style.display = 'none';
            }
        });

        updateMergeButtonVisibility();
    });

    // ============= Merge Button Visibility =============
    function updateMergeButtonVisibility() {
        const visibleCheckboxes = Array.from(document.querySelectorAll('.report-checkbox:checked'))
            .filter(checkbox => {
                const row = checkbox.closest('tr');
                return row && row.style.display !== 'none';
            });
        const mergeButton = document.getElementById('merge-selected-reports');

        if (visibleCheckboxes.length > 1) {
            mergeButton.classList.remove('hidden');
        } else {
            mergeButton.classList.add('hidden');
        }
    }

    document.addEventListener('change', function (event) {
        if (event.target.classList.contains('report-checkbox')) {
            updateMergeButtonVisibility();
        }
    });

    // ============= Download Selected Reports =============
    document.getElementById('download-selected-reports').addEventListener('click', async function () {
        const checkboxes = document.querySelectorAll('#tab input[type="checkbox"]:checked');

        if (checkboxes.length === 0) {
            alert('Please select at least one booking.');
            return;
        }

        const bookingIds = Array.from(checkboxes).map(checkbox => {
            const row = checkbox.closest('tr');
            return row.querySelector('td:nth-child(2) a').textContent.trim();
        });

        for (let bookingId of bookingIds) {
            await downloadReportForBooking(bookingId);
        }
    });

    // ============= Merge Selected Reports =============
    document.getElementById('merge-selected-reports').addEventListener('click', async function () {
        const checkboxes = document.querySelectorAll('#tab input[type="checkbox"]:checked');

        if (checkboxes.length < 2) {
            alert('Please select at least two bookings to merge.');
            return;
        }

        const loader = document.querySelector('#loader1');
        loader.style.display = 'flex';

        try {
            const selectedReports = Array.from(checkboxes).map(checkbox => {
                const row = checkbox.closest('tr');
                const bookingId = row.querySelector('td:nth-child(2) a').textContent.trim();
                const booking = bookings.find(b => b.bookingId === bookingId);
                return {
                    bookingId: bookingId,
                    date: booking?.createdAt || new Date()
                };
            });

            selectedReports.sort((a, b) => new Date(b.date) - new Date(a.date));

            const reportIds = [];
            for (let report of selectedReports) {
                const patientDetails = await fetchreport(report.bookingId);
                if (patientDetails?.walletHold) {
                    // Keep held reports in the request: the server refuses the
                    // whole merge and names every held booking.
                    reportIds.push(patientDetails._id || report.bookingId);
                } else if (patientDetails && patientDetails._id) {
                    reportIds.push(patientDetails._id);
                }
            }

            const letterPadOption = document.getElementById('myselect').value;
            const response = await fetch(`${BASE_URL}/api/v1/user/merge-pdfs`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({
                    reportIds: reportIds,
                    checkBox: letterPadOption === "with" ? false : true
                })
            });

            if (!response.ok) { const failure = await response.json().catch(() => null); throw Object.assign(new Error('PDF merge failed'), { serverMessage: failure?.message, code: failure?.code }); }

            const pdfBlob = await response.blob();
            const pdfUrl = URL.createObjectURL(pdfBlob);

            const link = document.createElement('a');
            link.href = pdfUrl;
            link.download = `Merged_Reports_${new Date().getTime()}.pdf`;
            document.body.appendChild(link);
            link.click();
            document.body.removeChild(link);
            URL.revokeObjectURL(pdfUrl);

        } catch (error) {
            console.error('Error merging PDFs:', error);
            if (error?.code !== 'WALLET_NEGATIVE') alert(error?.serverMessage || 'Failed to merge PDFs. Please try again.');
        } finally {
            loader.style.display = 'none';
        }
    });

    async function downloadReportForBooking(bookingId) {
        try {
            const patientDetails = await fetchreport(bookingId);
            const patientbooking = bookings.find(booking => booking.bookingId === bookingId);
            const letterPadOption = document.getElementById('myselect').value;

            if (patientDetails?.walletHold) {
                window.LabFlowReportHold?.show(patientDetails.walletHold);
                return;
            }
            if (!patientDetails || !patientbooking) {
                console.error('Could not find booking details');
                return;
            }

            await autogeneratingpdf({
                value1: patientDetails._id,
                startDate: letterPadOption,
                patientname: patientbooking.patientName,
                labinchargesign: null,
                checkBox: false,
                labinchargeinfo: "",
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
                showInvest: null
            });

        } catch (error) {
            console.error(`Error downloading report for Booking ID ${bookingId}:`, error);
        }
    }
})()
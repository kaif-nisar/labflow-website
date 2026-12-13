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

    function formatGenderAge(booking) {
      const gender = booking?.gender || 'N/A';
      const age = String(booking?.year || '').trim();
      return age ? `${gender} (${age})` : gender;
    }

    // Set default dates (last 24 hours)
    function setDefaultDates() {
      const startDateInput = document.getElementById('start-date');
      const endDateInput = document.getElementById('end-date');
      
      startDateInput.value = getLast24HoursDate();
      endDateInput.value = getTodayDate();
    }

    // Show/Hide Loader
    function toggleLoader(show) {
      const tableBody = document.querySelector('.table-container tbody');
      if (show) {
        tableBody.innerHTML = `
          <tr>
            <td class="p-4 border text-center" colspan="7">
              <div class="flex items-center justify-center gap-3 py-6">
                <div class="w-8 h-8 border-4 border-pink-500 border-t-transparent rounded-full loader-spin"></div>
                <span class="text-gray-600 font-medium">Loading pending bookings...</span>
              </div>
            </td>
          </tr>
        `;
      }
    }

    // ============= API Functions =============

    // Fetch pending bookings from API
    async function fetchBookings(startDate = '', endDate = '', franchiseeId = '') {
      console.log('Fetching pending bookings with franchiseeId:', franchiseeId);
      
      if (!franchiseeId) {
        franchiseeId = userId;
      }
      
      const tableBody = document.querySelector('.table-container tbody');
      
      // Show loader
      toggleLoader(true);
      
      // Construct the query parameters for the API request
      let query = `?status=pending&startDate=${startDate}&endDate=${endDate}`;
      if (franchiseeId) {
        query += `&franchiseeId=${franchiseeId}`;
      }

      try {
        const response = await fetch(`${BASE_URL}/api/v1/user/bookings${query}`);
        
        if (!response.ok) {
          throw new Error('Failed to fetch bookings');
        }

        const response_data = await response.json();
        console.log('Bookings received:', response_data);

        // ✅ Handle both old and new response formats
        const bookings = response_data.data || response_data;

        // Check if no data
        if (!bookings || bookings.length === 0) {
          tableBody.innerHTML = `
            <tr>
              <td class="p-4 border text-center" colspan="7">
                <div class="flex flex-col items-center justify-center gap-2 py-6">
                  <i class="fas fa-inbox text-4xl text-gray-400"></i>
                  <span class="text-gray-600 font-medium">No pending bookings found</span>
                  <span class="text-gray-500 text-sm">Try adjusting your date filters</span>
                </div>
              </td>
            </tr>
          `;
          return;
        }

        // Clear the table
        tableBody.innerHTML = '';

        // Create a document fragment to minimize reflows
        const fragment = document.createDocumentFragment();

        // Populate the table
        bookings.forEach((booking, index) => {
          // Format tests from tableData
          const tests = Array.isArray(booking.tableData)
            ? booking.tableData.map(test => `${test.testName} (${test.typeOfSample}) - ${test.barcodeId}`).join('<br>')
            : 'No tests available';

          const sampleId = Array.isArray(booking.tableData) && booking.tableData[0]?.barcodeId
            ? booking.tableData[0].barcodeId
            : 'N/A';

          // Determine the status color
          let statusColor = '';
          let rowBgColor = 'transparent';
          
          switch (booking.status.toLowerCase()) {
            case 'on hold':
              statusColor = '#DC2626'; // red-600
              rowBgColor = 'rgba(220, 38, 38, 0.1)';
              break;
            case 'pending':
              statusColor = '#EA580C'; // orange-600
              rowBgColor = 'rgba(234, 88, 12, 0.1)';
              break;
            case 'completed':
              statusColor = '#16A34A'; // green-600
              rowBgColor = 'rgba(22, 163, 74, 0.1)';
              break;
            default:
              statusColor = '#000000';
              rowBgColor = 'transparent';
          }

          const row = document.createElement('tr');
          row.style.backgroundColor = rowBgColor;
          row.classList.add('hover:bg-opacity-80', 'transition-colors');
          
          row.innerHTML = `
            <td class="p-3 border">${index + 1}</td>
            <td class="p-3 border">
              <a href="#" class="text-blue-600 hover:underline font-medium">${booking.bookingId}</a>
            </td>
            <td class="p-3 border">${lfListEscape(booking.patientName)}${lfBookedBy(booking)}</td>
            <td class="p-3 border">${formatGenderAge(booking)}</td>
            <td class="p-3 border text-sm">${tests}</td>
            <td class="p-3 border font-mono text-sm">
              <div>${Array.isArray(booking.tableData) ? Array.from(new Set(booking.tableData.map(t => t.barcodeId).filter(Boolean))).join(', ') || 'N/A' : (sampleId || 'N/A')}</div>
              <button type="button" class="lf-row-print-barcodes" data-booking-id="${booking.bookingId}" style="margin-top:5px;display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:6px;background:#eef2ff;color:#4338ca;border:1px solid #c7d2fe;font-family:sans-serif;font-size:11.5px;font-weight:700;cursor:pointer;" title="Print Sample Tube Barcode Stickers">
                <i class="fas fa-barcode"></i> Print Labels
              </button>
            </td>
            <td class="p-3 border font-bold" style="color: ${statusColor};">${booking.status}</td>
          `;
          
          fragment.appendChild(row);
        });

        // Append the document fragment to the table body
        tableBody.appendChild(fragment);

      } catch (error) {
        console.error('Error fetching bookings:', error);
        tableBody.innerHTML = `
          <tr>
            <td class="p-4 border text-center" colspan="7">
              <div class="flex flex-col items-center justify-center gap-2 py-6">
                <i class="fas fa-exclamation-triangle text-4xl text-red-500"></i>
                <span class="text-red-600 font-medium">Failed to load pending bookings</span>
                <span class="text-gray-500 text-sm">Please try again later</span>
              </div>
            </td>
          </tr>
        `;
      }
    }

    // Fetch sub-franchisees
    async function subfranchisee() {
      try {
        const response = await fetch(`${BASE_URL}/api/v1/user/get-super-franchisee?userId=${userId}`, { 
          method: "GET" 
        });
        
        const allsubfran = await response.json();
        const subFranchiseeSelect = document.getElementById('franchisee-select');
        
        if (allsubfran.message && Array.isArray(allsubfran.message)) {
          if (allsubfran.message.length) {
            // "Whole network": every account below me (the server checks it).
            const networkOption = document.createElement('option');
            networkOption.setAttribute('data-id', 'network');
            networkOption.innerText = '-- My whole network --';
            subFranchiseeSelect.appendChild(networkOption);
          }
          allsubfran.message.forEach(subfran => {
            const option = document.createElement('option');
            option.id = "tests-name-option";
            option.classList.add('subFranchisee-option');
            option.setAttribute("data-id", subfran._id);
            option.innerText = subfran.fullName;
            subFranchiseeSelect.appendChild(option);
          });
        }
      } catch (error) {
        console.error("Error fetching sub-franchisees:", error);
      }
    }

    // ============= Event Listeners =============

    // Search button click handler
    async function openPendingBookingBarcodes(bookingIds) {
      const cleanIds = Array.from(new Set((bookingIds || []).map(id => String(id || '').trim()).filter(Boolean)));
      if (!cleanIds.length) return;
      const ensureScript = (src) => new Promise((resolve) => {
        if (document.querySelector(`script[src="${src}"]`)) return resolve(true);
        const s = document.createElement('script');
        s.src = src;
        s.onload = () => resolve(true);
        s.onerror = () => resolve(false);
        document.head.appendChild(s);
      });
      if (typeof window.JsBarcode !== 'function') await ensureScript('/vendor/jsbarcode/JsBarcode.all.min.js');
      if (!window.LabFlowBarcode || window.LabFlowBarcode.__version !== 2) await ensureScript('/js/barcodePrintEngine.js?v=2');
      if (window.LabFlowBarcode && typeof window.LabFlowBarcode.openBookingPrintModal === 'function') {
        window.LabFlowBarcode.openBookingPrintModal({
          title: cleanIds.length === 1 ? `Print Sample Tube Labels — #${cleanIds[0]}` : `Bulk Print Tube Labels (${cleanIds.length} Pending Bookings)`,
          bookingIds: cleanIds
        });
      }
    }

    (function bindPendingBarcodeActions() {
      const tableContainer = document.querySelector('.table-container');
      if (tableContainer && !tableContainer.dataset.lfBarcodeBound) {
        tableContainer.dataset.lfBarcodeBound = '1';
        tableContainer.addEventListener('click', function (e) {
          const btn = e.target.closest('.lf-row-print-barcodes');
          if (!btn) return;
          e.preventDefault();
          e.stopPropagation();
          const bId = btn.getAttribute('data-booking-id');
          if (bId) openPendingBookingBarcodes([bId]);
        });
      }
      const searchBtn = document.querySelector('#search-button');
      if (searchBtn && searchBtn.parentElement && !document.getElementById('lf-bulk-print-pending-btn')) {
        const bulkBtn = document.createElement('button');
        bulkBtn.type = 'button';
        bulkBtn.id = 'lf-bulk-print-pending-btn';
        bulkBtn.style.cssText = 'background:#4f46e5;color:#fff;padding:0 14px;height:40px;border-radius:6px;font-weight:600;display:inline-flex;align-items:center;gap:6px;border:none;cursor:pointer;white-space:nowrap;';
        bulkBtn.innerHTML = '<i class="fas fa-barcode"></i> Print All Barcodes';
        bulkBtn.addEventListener('click', function () {
          const ids = Array.from(document.querySelectorAll('.table-container tbody tr'))
            .filter(r => r.style.display !== 'none')
            .map(r => r.querySelector('.lf-row-print-barcodes')?.getAttribute('data-booking-id'))
            .filter(Boolean);
          if (!ids.length) {
            alert('No pending bookings visible to print barcodes.');
            return;
          }
          openPendingBookingBarcodes(ids);
        });
        searchBtn.insertAdjacentElement('afterend', bulkBtn);
      }
    })();

    document.querySelector('#search-button').addEventListener('click', function () {
      const startDate = document.getElementById('start-date').value;
      const endDate = document.getElementById('end-date').value;
      
      const franchiseeSelect = document.getElementById('franchisee-select');
      const selectedOption = franchiseeSelect.options[franchiseeSelect.selectedIndex];
      const franchiseeId = selectedOption ? selectedOption.getAttribute('data-id') : null;

      fetchBookings(startDate, endDate, franchiseeId);
    });

    // ============= Initialize on Page Load =============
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

let userId; // Set this to the current user's ID
let username;
let userRole
let Name;
let role;
let email;
let user;
const urlParams = new URLSearchParams(window.location.search);
const currentPage = urlParams.get('page') || 'dashboard_copy';
const BASE_URL = window.location.origin; // Automatically adapts to localhost or production domain
const portalGuard = window.AppPortalGuard.configure({
  loginPath: "/franchiseelogin.html",
  homePath: "/index.html",
  useFetchGuard: true,
  sessionType: "user",
});
let subscriptionServerOffsetMs = 0;
let subscriptionCountdownInterval = null;
let subscriptionStatusInterval = null;

function setPortalImage(target, source, type) {
  const element = typeof target === "string" ? document.getElementById(target) : target;
  if (!element) return;

  if (window.PortalUI && typeof window.PortalUI.setImageSource === "function") {
    window.PortalUI.setImageSource(element, source, { type });
    return;
  }

  if (source) {
    element.src = source;
  }
}

function syncSubscriptionServerClock(serverDateHeaderOrIso) {
  if (!serverDateHeaderOrIso) return;
  const serverTime = new Date(serverDateHeaderOrIso).getTime();
  if (Number.isFinite(serverTime)) {
    subscriptionServerOffsetMs = serverTime - Date.now();
  }
}

function subscriptionNow() {
  return Date.now() + subscriptionServerOffsetMs;
}

function getSubscriptionEffectiveEndDate(subscription) {
  return (
    subscription?.effectiveEndDate ||
    subscription?.gracePeriod?.graceUntil ||
    subscription?.endDate ||
    null
  );
}

function formatSubscriptionCountdown(endDate) {
  const diff = new Date(endDate).getTime() - subscriptionNow();
  if (diff <= 0) return "00d 00h 00m 00s";
  const days = Math.floor(diff / (1000 * 60 * 60 * 24));
  const hours = Math.floor((diff / (1000 * 60 * 60)) % 24);
  const minutes = Math.floor((diff / (1000 * 60)) % 60);
  const seconds = Math.floor((diff / 1000) % 60);
  return `${String(days).padStart(2, "0")}d ${String(hours).padStart(2, "0")}h ${String(minutes).padStart(2, "0")}m ${String(seconds).padStart(2, "0")}s`;
}

function getSubscriptionDaysLeft(endDate) {
  const diff = new Date(endDate).getTime() - subscriptionNow();
  return Math.max(0, Math.ceil(diff / (1000 * 60 * 60 * 24)));
}

function ensureSubscriptionBannerShell() {
  if (document.getElementById("subscription-alert-bar")) return;
  const style = document.createElement("style");
  style.textContent = `
    .subscription-alert-bar {
      position: fixed;
      top: 0;
      left: 0;
      right: 0;
      z-index: 2500;
      display: none;
      padding: 10px 14px;
      background: linear-gradient(90deg, #fff4cc 0%, #ffe8a3 100%);
      border-bottom: 1px solid #ffd666;
      color: #102a43;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      font-family: Arial, sans-serif;
    }
    .subscription-alert-content { font-size: 13px; font-weight: 600; }
    .subscription-alert-btn {
      border: 0;
      border-radius: 6px;
      background: #0052cc;
      color: #fff;
      padding: 8px 12px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
    }
    @media (max-width: 760px) {
      .subscription-alert-bar { flex-direction: column; align-items: flex-start; }
    }
  `;
  document.head.appendChild(style);

  const bar = document.createElement("div");
  bar.id = "subscription-alert-bar";
  bar.className = "subscription-alert-bar";
  bar.innerHTML = `
    <div class="subscription-alert-content" id="subscription-alert-content"></div>
    <button class="subscription-alert-btn" id="subscription-recharge-btn">Recharge Now</button>
  `;
  document.body.appendChild(bar);
  document.getElementById("subscription-recharge-btn").addEventListener("click", openSubscriptionRechargeModal);
}

function openSubscriptionRechargeModal() {
  const modal = document.getElementById('subscriptionModal');
  if (modal) {
    modal.style.display = 'block';
    document.body.style.overflow = 'hidden';
  }
}

function hideSubscriptionBanner() {
  const bar = document.getElementById("subscription-alert-bar");
  if (bar) bar.style.display = "none";
  if (subscriptionCountdownInterval) {
    clearInterval(subscriptionCountdownInterval);
    subscriptionCountdownInterval = null;
  }
}

function renderSubscriptionBanner(subscription) {
  ensureSubscriptionBannerShell();
  const bar = document.getElementById("subscription-alert-bar");
  const content = document.getElementById("subscription-alert-content");
  const endDate = getSubscriptionEffectiveEndDate(subscription);

  if (!bar || !content || !endDate) {
    hideSubscriptionBanner();
    return;
  }

  const daysLeft = getSubscriptionDaysLeft(endDate);
  if (daysLeft > 7) {
    hideSubscriptionBanner();
    return;
  }

  if (subscriptionCountdownInterval) {
    clearInterval(subscriptionCountdownInterval);
    subscriptionCountdownInterval = null;
  }

  if (daysLeft <= 1) {
    const paint = () => {
      content.textContent = `Subscription expires in: ${formatSubscriptionCountdown(endDate)}`;
    };
    paint();
    subscriptionCountdownInterval = setInterval(paint, 1000);
  } else {
    content.textContent = `Subscription expires in ${daysLeft} day(s). Recharge now to avoid interruption.`;
  }

  bar.style.display = "flex";
}

async function refreshSubscriptionBanner() {
  try {
    const response = await fetch(`${BASE_URL}/api/v1/user/check-subscription`, {
      method: "POST",
      credentials: "include",
      __topLoaderSilent: true
    });
    syncSubscriptionServerClock(response.headers.get("date"));
    if (!response.ok) return;
    const payload = await response.json();
    renderSubscriptionBanner(payload?.subscription);
  } catch (error) {
    console.error("Subscription banner refresh failed:", error);
  }
}

function notifications() {
  const toggleBtn = document.getElementById('toggleNotifications');
  const notificationContainer = document.getElementById('notificationContainer');

  toggleBtn.addEventListener('click', () => {

    const isShown = notificationContainer.classList.toggle('show');
    toggleBtn.setAttribute('aria-expanded', isShown);
    if (isShown) {
      // Move focus to the notification container for accessibility
      notificationContainer.focus();
    } else {
      // Return focus to the toggle button
      toggleBtn.focus();
    }
  });
}

notifications();
fetchNotifications();

async function fetchNotifications() {
  try {
    const response = await fetch(`${BASE_URL}/api/v1/user/getnewnotificationforfranshisee`, { __topLoaderSilent: true });
    const data = await response.json();

    console.log("notification data:", data);

    if (!response.ok || data.status === "empty") {
      console.log(data.message);
      return;
    }

    populatemessages(data);
  } catch (error) {
    console.error("Error fetching notifications:", error);
  }

  function populatemessages(data) {
    const alertdiv = document.querySelector('.alert-div');
    const messagescountspan = alertdiv.querySelector("#messageshint");
    const messagescontainer = alertdiv.querySelector("#notificationContainer");

    messagescountspan.textContent = data.length;
    messagescontainer.innerHTML = ""; // ✅ Clear old notifications before adding new ones

    data.forEach((elem) => {
      const div = document.createElement('div');
      div.className = 'notification'; // ✅ FIXED
      div.setAttribute("role", "alert");
      div.setAttribute("data-objId", elem._id);

      div.innerHTML = `
                <span class="deletemsg" style="cursor:pointer;">✖</span>
                <strong>Booking ID:</strong> <span>${elem.relatedbooking?.bookingId || "N/A"}</span><br>
                <strong>Last Message:</strong> <span>${elem.lastMessage?.message || "No message"}</span><br>
                <strong>Patient Name:</strong> <span>${elem.relatedbooking?.patientName || "N/A"}</span><br>
                <strong>Franchisee:</strong> <span>${elem.relatedbooking?.createdBy?.username || "N/A"}</span>
            `;

      const deletebtn = div.querySelector('.deletemsg');

      deletebtn.addEventListener('click', async function () {
        const objId = div.getAttribute("data-objId");
        try {
          const response = await fetch(`${BASE_URL}/api/v1/user/changewatchedstatus/${objId}`);
          if (response.ok) {
            console.log("Conversation updated successfully");
            div.remove();
            if (messagescontainer.children.length === 0) {
              messagescountspan.textContent = "";
              messagescontainer.classList.remove('show');
            } else {
              messagescountspan.textContent = messagescontainer.children.length;
            }
          }
        } catch (error) {
          console.error("Error updating conversation:", error.message);
        }
      });

      messagescontainer.appendChild(div);
    });
  }
}


// jsPDF + AutoTable load on demand (see /js/lf-vendor-loader.js). Runs the
// handler at once when they are loaded, otherwise right after they arrive.
const FRANCHISE_VENDOR_LIBS = ["xlsx", "pdf", "chart"];
function withPdfLibrary(handler) {
  return function (event) {
    const self = this;
    const run = () => handler.call(self, event);
    const jsPDF = window.jspdf && window.jspdf.jsPDF;
    if ((jsPDF && jsPDF.API && typeof jsPDF.API.autoTable === "function") || !window.LFVendors) {
      return run();
    }
    window.LFVendors.ensure(["pdf"]).then(run, (error) => {
      console.error("PDF library failed to load:", error);
    });
  };
}

document.getElementById('pdfBtn').addEventListener('click', withPdfLibrary(function () {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF();

  // Grab the HTML table content and prepare an array of rows
  const table = document.querySelector('table');

  // Check if the table has rows
  const tableRows = table.querySelectorAll('tbody tr');
  if (tableRows.length === 0) {
    alert('No data available for PDF generation');
    return;
  }

  // Prepare rows array for autoTable
  const rows = [];

  // Get the table headers
  const headers = Array.from(table.querySelectorAll('thead th')).map(header => header.innerText);
  rows.push(headers);  // Add the headers to the rows array

  // Get the table data (excluding headers)
  tableRows.forEach(row => {
    const rowData = Array.from(row.querySelectorAll('td')).map(cell => cell.innerText);
    rows.push(rowData);  // Add each row of data
  });

  // Log the extracted data (for debugging purposes)
  // console.log('Table headers:', headers);
  // console.log('Table rows:', rows);

  // Create the table in the PDF
  doc.autoTable({
    head: [headers],  // Table headers
    body: rows.slice(1),  // All rows excluding the header row
    startY: 20,  // Start the table below the title
    margin: { top: 10, left: 10, right: 10, bottom: 10 },
    theme: 'grid'  // Optional: Adds a grid style to the table
  });

  // Save the PDF
  doc.save('test_profiles.pdf');
}));



// fetch the assigned tests and populate the table
async function fetchAssignedTests() {
  try {
    // Make API calls for all three resources concurrently
    const [testResponse, panelResponse, packageResponse] = await Promise.all([
      fetch(`${BASE_URL}/api/v1/user/get-test?userId=${userId}`, { method: "POST" }),
      fetch(`${BASE_URL}/api/v1/user/get-all-pannels?userId=${userId}`, { method: "POST" }),
      fetch(`${BASE_URL}/api/v1/user/get-all-packages?userId=${userId}`, { method: "POST" })
    ]);

    // Check if all responses are successful
    if (!testResponse.ok || !panelResponse.ok || !packageResponse.ok) {
      throw new Error("One or more API requests failed");
    }

    // Parse the JSON data from each API response
    const testData = await testResponse.json();
    const panelData = await panelResponse.json();
    const packageData = await packageResponse.json();

    // Combine the data into a single array
    const combinedData = [
      ...testData,
      ...panelData,
      ...packageData
    ];

    // Clear the table body before adding new rows
    tableBody.innerHTML = "";

    // Populate the table with combined data
    combinedData.forEach((item, index) => {
      const row = document.createElement("tr");
      row.innerHTML = `
                <td>${index + 1}</td>
                <td>${item.testName || item.packageName || item.panelName}</td>
                <td>Rs. ${item.mrpPrice || "N/A"}</td>
                <td>Rs. ${item.myPrice || "N/A"}</td>
                <td>${item.tat || "N/A"}</td>
            `;
      tableBody.appendChild(row);
    });
  } catch (error) {
    console.error("Error fetching assigned tests:", error);
    alert("Unable to load data. Please try again later.");
  }
}

// Call the function to full screen app
document.getElementById('fullscreen-button').addEventListener('click', function () {
  let icon = document.getElementById('logo1')
  if (document.fullscreenElement) {
    // Exit fullscreen mode
    if (document.exitFullscreen) {
      document.exitFullscreen();
      // icon.classList.remove('fa-expand');
    } else if (document.mozCancelFullScreen) { // Firefox
      document.mozCancelFullScreen();
      // icon.classList.remove('fa-expand');
    } else if (document.webkitExitFullscreen) { // Chrome, Safari and Opera
      document.webkitExitFullscreen();
      // icon.classList.remove('fa-expand');
    } else if (document.msExitFullscreen) { // IE/Edge
      document.msExitFullscreen();
      // icon.classList.remove('fa-expand');
    }
    icon.classList.remove('fa-compress');
    icon.classList.add('fa-expand');
  } else {
    // Enter fullscreen mode
    if (document.documentElement.requestFullscreen) {
      document.documentElement.requestFullscreen();
      // icon.classList.add('fa-expand');
    } else if (document.documentElement.mozRequestFullScreen) { // Firefox
      document.documentElement.mozRequestFullScreen();
      // icon.classList.add('fa-expand');
    } else if (document.documentElement.webkitRequestFullscreen) { // Chrome, Safari and Opera
      document.documentElement.webkitRequestFullscreen();
      // icon.classList.add('fa-expand');
    } else if (document.documentElement.msRequestFullscreen) { // IE/Edge
      document.documentElement.msRequestFullscreen();
      // icon.classList.add('fa-expand');
    }
    icon.classList.add('fa-compress');
    icon.classList.remove('fa-expand');
  }
});

// Function to toggle the sidebar visibility
function tp() {
  var toggle = document.getElementById("toggle");
  let right_con = document.getElementById("right-container");

  // Toggle the 'hide' class
  let isset = toggle.classList.toggle('hidden');


  if (isset) {
    right_con.classList.add("full-width"); // Apply full width class
  } else {
    right_con.classList.remove("full-width"); // Remove full width class
  }
}

document.addEventListener('DOMContentLoaded', function () {
  // Verify token and initialize user data
  (async () => {
    const isAuthorized = await verifyAccessToken();
    if (!isAuthorized) {
      return;
    }

    refreshSubscriptionBanner();
    if (!subscriptionStatusInterval) {
      subscriptionStatusInterval = setInterval(refreshSubscriptionBanner, 60 * 1000);
    }
  })();

  const sidebar = document.getElementById('toggle');
  const mainContent = document.getElementById('right-container');
  const menuItems = document.querySelectorAll('#toggle a'); // Left navbar के सभी anchor टैग
  // Add event listener to the logout button
  const logoutButton = document.getElementById("logoutButton");
  if (logoutButton) {
    logoutButton.addEventListener("click", logout);
  }
  // Handle browser back/forward navigation
  window.addEventListener("popstate", (event) => {
    if (event.state) {
      loadPage(event.state.page);
    }
  });

  debugAdminLayer();

  // जब कोई menu item क्लिक हो, तो sidebar को hide कर दो
  menuItems.forEach(item => {
    item.addEventListener('click', function () {
      sidebar.classList.add('hidden'); // Sidebar को छुपाएं
      mainContent.classList.add('full-width'); // Main content को adjust करें
    });
  });
});

// Function to toggle sub-items in the sidebar
function toggleSubItems(id) {
  var subItems = document.getElementById(id);
  var toggleItem = subItems.previousElementSibling;

  // Toggle the visibility of the sub-items
  if (subItems.style.display === "block") {
    subItems.style.display = "none";
  } else {
    subItems.style.display = "block";
  }
  // Toggle the class for the rotation of the toggle symbol
  toggleItem.classList.toggle('expanded');
}

// Target the first <p> tag inside the .name div
const firstParagraph = document.querySelector('.name .name_text');
async function lik() {
  // Update its inner HTML
  if (firstParagraph) {
    firstParagraph.innerHTML = `<h4>${user?.fullName} (${username})</h4>`;
  }
}
// Delay the execution of the function by 1 second (1000 ms)
setTimeout(() => {
  lik();
}, 500);

// Menu configuration based on user roles and tenant layers
const menuConfig = {
  // First layer admin - hide franchisee sections
  superFranchisee1layer: {
    hidden: [],
  },
  // Second layer admin - show all franchisee sections
  superFranchisee2layer: {
    hidden: [
      "commission", "my_commission", "my_franchisee", "franchisee_price", "franchisee_credit"
    ],
  },
  // Third layer admin - show all franchisee sections
  superFranchisee3layer: {
    hidden: [],
  },
  // Fourth layer admin - show all franchisee sections
  superFranchisee4layer: {
    hidden: [],
  },
  franchisee: {
    // All sections visible for franchisee
    hidden: [],
  },
  staff: {
    // Hide management sections for staff
    hidden: [
      "Add_staff", "List_staff", "Add_lab",
      "List_lab", "Add_doctor", "List_doctor",
    ],
  },
};

async function verifyAccessToken() {
  try {
    const session = await portalGuard.ensureSession({
      type: "user",
      strict: true,
      expectedPortalRole: "superFranchisee",
      loginPath: "/franchiseelogin.html",
    });

    if (!session) {
      return false;
    }

    const data = {
      isAuthorized: true,
      user: session.user,
    };

    userId = data.user._id;
    username = data.user.username;
    role = data.user.role;
    userRole = data.user.role;
    user = data.user;
    setPortalImage("logo", data.user.tenantId?.logo, "logo");
    fetchWalletAmount(userId);
    if (role === "superFranchisee") {
      const superLayer = data.user.tenantId.modelType;
      console.log("Admin layer:", superLayer);
      role = `superFranchisee${superLayer}`;
    }
    console.log("User role with layer:", role);
    initializeMenu(role);


    // Subscription check logic
    console.log("Subscription active:", data.user.tenantId.subscriptionPlan.isActive);
    if (data.user && data.user.tenantId.subscriptionPlan.isActive === false) {
      showSubscriptionModal();
    }
    renderSubscriptionBanner(data?.user?.tenantId?.subscriptionPlan);

    return true;
    // Show subscription expired modal and allow dismissal / logout
    function showSubscriptionModal() {
      const modal = document.getElementById('subscriptionModal');
      if (modal) {
        modal.style.display = 'flex';
        document.body.style.overflow = 'hidden'; // Prevent scrolling
      }

      document.getElementById('closeSubscriptionModal')?.addEventListener('click', hideSubscriptionModal);
      document.getElementById('modalCloseBtn')?.addEventListener('click', hideSubscriptionModal);
      document.getElementById('modalLogoutBtn')?.addEventListener('click', logout);

      window.addEventListener('keydown', onModalKeyDown, true);
      modal?.addEventListener('click', onModalBackdropClick, true);
    }

    function onModalKeyDown(e) {
      if (e.key === 'Escape' || e.key === 'Esc') {
        e.preventDefault();
        hideSubscriptionModal();
      }
    }

    function onModalBackdropClick(e) {
      const modal = document.getElementById('subscriptionModal');
      if (e.target === modal) {
        e.stopPropagation();
        e.preventDefault();
        hideSubscriptionModal();
      }
    }

    function hideSubscriptionModal() {
      const modal = document.getElementById('subscriptionModal');
      if (modal) {
        modal.style.display = 'none';
        document.body.style.overflow = '';
      }
      window.removeEventListener('keydown', onModalKeyDown, true);
      modal?.removeEventListener('click', onModalBackdropClick, true);
    }

    // // UPI screenshot upload logic
    // document.addEventListener('DOMContentLoaded', function () {
    //   const upiForm = document.getElementById('upiForm');
    //   if (upiForm) {
    //     upiForm.addEventListener('submit', async function (e) {
    //       e.preventDefault();
    //       const fileInput = document.getElementById('upiScreenshot');
    //       const statusDiv = document.getElementById('upiStatus');
    //       if (!fileInput.files[0]) {
    //         statusDiv.textContent = 'Please select a screenshot to upload.';
    //         statusDiv.style.color = 'red';
    //         return;
    //       }
    //       const formData = new FormData();
    //       formData.append('screenshot', fileInput.files[0]);
    //       formData.append('userId', userId);
    //       try {
    //         statusDiv.textContent = 'Uploading...';
    //         statusDiv.style.color = 'blue';
    //         const res = await fetch(`${BASE_URL}/api/v1/user/upload-upi-screenshot`, {
    //           method: 'POST',
    //           body: formData
    //         });
    //         if (res.ok) {
    //           statusDiv.textContent = 'Screenshot uploaded! SuperAdmin will verify and activate your account.';
    //           statusDiv.style.color = 'green';
    //         } else {
    //           statusDiv.textContent = 'Upload failed. Try again.';
    //           statusDiv.style.color = 'red';
    //         }
    //       } catch (err) {
    //         statusDiv.textContent = 'Error uploading screenshot.';
    //         statusDiv.style.color = 'red';
    //       }
    //     });
    //   }
    // });
  } catch (error) {
    console.error("Error verifying token:", error);
    return false;
  }
}

// Function to initialize menu based on user role and tenant layer
function initializeMenu(userRole) {
  console.log("Initializing menu for role:", userRole);

  // Parse the role to determine if it's admin with layer
  let role = userRole; // Default to admin1 if undefined

  // Check if role is in the menuConfig, otherwise default to admin1
  if (!menuConfig[role]) {
    role = "superFranchisee2layer"; // Default to admin2 if role not found
  }

  // Extract the layer number from the role (if it's an admin role)
  let layerNumber = 2;
  if (role.startsWith("superFranchisee") && role.length > 15) {
    layerNumber = parseInt(role.substring(15)) || 2;
  }

  // Get the hidden items for this role
  const hiddenItems = menuConfig[role]?.hidden || [];
  console.log("Items to hide:", hiddenItems);

  // Hide menu items based on role
  hiddenItems.forEach((itemId) => {
    const menuItems = document.querySelectorAll(`[data-page="${itemId}"]`);
    console.log(`Looking for items with data-page="${itemId}"`, menuItems.length);

    menuItems.forEach((item) => {
      // Find the parent li element
      const parentLi = item.closest("li");
      if (parentLi) {
        parentLi.style.display = "none";
        console.log(`Hidden: ${itemId}`);
      }
    });
  });

  // Only hide franchisee sections for superFranchisee2layer
  if (role === "superFranchisee2layer") {
    // Franchisee sections to hide
    const franchiseeSections = [
      "subItems8", "subItems-c", "subItems-d", "subItems-b",
    ];

    // Hide the sections and their headers
    franchiseeSections.forEach(sectionId => {
      const section = document.getElementById(sectionId);
      if (section) {
        section.style.display = "none";
        // Also hide the parent menu item that toggles this section
        const parentItem = section.previousElementSibling;
        if (parentItem && parentItem.tagName === "LI") {
          parentItem.style.display = "none";
          parentItem.style.display = "flex";
        }
      }
    });

    // Also hide the FRANCHISEE heading
    const franchiseeHeadings = document.querySelectorAll('.head_franchisee span.book_po');
    franchiseeHeadings.forEach(heading => {
      if (heading.textContent.includes("MY FRANCHISEE")) {
        const bookingSection = heading.closest('.booking');
        if (bookingSection) {
          bookingSection.style.display = "none";
          bookingSection.style.display = "flex";
        }
      }
    });
  } else {
    // For admin2, admin3, admin4, ensure franchisee sections are visible
    const franchiseeSections = [
      "subItems-b", "subItems-c", "subItems-d", "subItems8",
    ];

    franchiseeSections.forEach(sectionId => {
      const section = document.getElementById(sectionId);
      if (section) {
        section.style.display = "none"; // Initially hide, will be toggled when needed
        // Make sure the parent menu item is visible
        const parentItem = section.previousElementSibling;
        if (parentItem && parentItem.tagName === "LI") {
          parentItem.style.display = "block";
        }
      }
    });

    // Make sure the FRANCHISEE heading is visible
    const franchiseeHeadings = document.querySelectorAll('.booking-inner span.book_po');
    franchiseeHeadings.forEach(heading => {
      if (heading.textContent.includes("MY FRANCHISEE")) {
        const bookingSection = heading.closest('.booking');
        if (bookingSection) {
          bookingSection.style.display = "block";
        }
      }
    });
  }

  // Display username and role with layer information
  const nameElement = document.querySelector(".name_text");
  const roleElement = document.querySelector(".nt1");

  if (nameElement) {
    nameElement.textContent = username || "User";
  }

  if (roleElement) {
    // For admin roles, include the layer number in the display
    if (role.startsWith("superFranchisee")) {
      roleElement.textContent = `(superFranchisee - LAYER ${layerNumber})`;
    } else {
      // For other roles, just display the role in uppercase
      roleElement.textContent = `(${role.toUpperCase()})`;
    }
  }
}
// dynamic page load without bug

const navItems = document.querySelectorAll('.nav-item');
const container = document.querySelector('.right-container');

navItems.forEach(item => {
  item.addEventListener('click', (e) => {
    e.preventDefault();
    const page = item.getAttribute('data-page');
    loadPage(page);
    window.history.pushState({ page }, '', `?page=${page}`);
  });
});

if (currentPage) {
  loadPage(currentPage);
}
else {
  loadPage('dashboard_copy');
}

async function loadPage(page, Name, _id, BASE_URL, name) {
  window.LFPerf?.routeStart(page); // dev-only timings (lf_perf_debug)
  const routeToken = window.AppTopLoader?.start(`route:${page}`);
  fetchNotifications();

  // The page template and the libraries it uses download while the session
  // is checked (they used to wait for it). Template URLs are stable: the
  // server answers 304 when the file has not changed.
  const htmlRequest = fetch(`pages/pages/${page}.html`, { __topLoaderSilent: true })
    .catch((fetchError) => ({ fetchError }));
  const vendorsReady = window.LFVendors
    ? window.LFVendors.ensureForPage(page, FRANCHISE_VENDOR_LIBS).catch((error) => {
      console.warn(`Vendor libraries for "${page}" failed to load:`, error?.message || error);
    })
    : Promise.resolve();

  const isAuthorized = await verifyAccessToken(); // Verify access token before loading the page

  if (!isAuthorized) {
    if (routeToken) {
      window.AppTopLoader.done(routeToken);
    }
    return;
  }


  // Step 1: Clear the old page content and scripts
  clearOldPage();

  return htmlRequest
    .then(response => {
      if (response.fetchError) {
        throw response.fetchError;
      }
      if (!response.ok) {
        throw new Error(`Failed to load page (${response.status})`);
      }

      return response.text();
    })
    .then(html => {
      window.LFPerf?.mark(page, "template");
      container.innerHTML = html;
      window.LFPerf?.mark(page, "shell");
      // Preserve existing query parameters
      const urlParams = new URLSearchParams(window.location.search);

      // Update or add new query parameters
      urlParams.set('page', page);
      if (Name) urlParams.set('Name', encodeURIComponent(Name));
      if (_id) urlParams.set('_id', encodeURIComponent(_id));
      if (name) urlParams.set('name', encodeURIComponent(name));

      // Push the updated URL with all parameters
      window.history.pushState({ page }, '', `?${urlParams.toString()}`);
      document.querySelectorAll('.container a').forEach(link => {
        link.addEventListener('click', (e) => {
          e.preventDefault();
          const nextPage = link.getAttribute('data-page');
          const nextname = link.getAttribute('data-pannel-name');
          const nextName = link.getAttribute('data-test-name'); // Assuming you have this attribute for short name
          const nextId = link.getAttribute('data-id'); // Assuming you have this attribute for id
          loadPage(nextPage, nextName, nextId, nextname);
        });
      });

      return vendorsReady.then(() => new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = `pages/pages/${page}.js`;

        script.onload = function () {
          BASE_URL;
          window.LFVendors?.warmUp(FRANCHISE_VENDOR_LIBS);
          resolve();
        };

        script.onerror = function () {
          console.error(`Failed to load script: ${script.src}`);
          window.AppPortalGuard.redirectToErrorPage({
            status: 404,
            title: "Module Load Failed",
            message: "The requested page script could not be loaded.",
            loginPath: "/franchiseelogin.html",
            homePath: "/superFranchisee/superFranchisee.html",
          });
          reject(new Error(`Failed to load script: ${script.src}`));
        };

        container.appendChild(script);
      }));
    })

    .catch(error => {
      console.error(error);
      if (String(error?.message || "").includes("401")) {
        portalGuard.handleSessionFailure({
          loginPath: "/franchiseelogin.html",
          message: "Your session expired while loading this page.",
        });
        return;
      }

      window.AppPortalGuard.redirectToErrorPage({
        status: 404,
        title: "Page Not Found",
        message: "The requested module could not be loaded.",
        loginPath: "/franchiseelogin.html",
        homePath: "/superFranchisee/superFranchisee.html",
      });
    })
    .finally(() => {
      if (routeToken) {
        window.AppTopLoader.done(routeToken);
      }
    });
}

// Clear old page content and script
function clearOldPage() {
  // Clear the HTML content of the container
  container.innerHTML = '';

  // Remove old scripts from the container
  const oldScripts = container.querySelectorAll('script');
  oldScripts.forEach(script => {
    script.remove();
  });
}

function debugAdminLayer() {
  // Only run in development or when specifically enabled
  const isDebugMode = localStorage.getItem("debugMode") === "true" ||
    window.location.search.includes("debug=true");

  if (!isDebugMode) return;

  console.log("🔍 DEBUG MODE ACTIVE");

  // Create a debug panel
  const debugPanel = document.createElement("div");
  debugPanel.style.position = "fixed";
  debugPanel.style.bottom = "10px";
  debugPanel.style.right = "10px";
  debugPanel.style.backgroundColor = "rgba(0,0,0,0.8)";
  debugPanel.style.color = "white";
  debugPanel.style.padding = "10px";
  debugPanel.style.borderRadius = "5px";
  debugPanel.style.zIndex = "9999";
  debugPanel.style.fontSize = "12px";
  debugPanel.style.maxWidth = "300px";

  // Add layer selector
  const layerSelector = document.createElement("select");
  layerSelector.innerHTML = `
      <option value="1">Layer 1</option>
      <option value="2">Layer 2</option>
      <option value="3">Layer 3</option>
      <option value="4">Layer 4</option>
    `;

  // Set the current layer
  const currentLayer = localStorage.getItem("superFranchisee") || "2layer";
  layerSelector.value = currentLayer;

  // Add event listener to change layer
  layerSelector.addEventListener("change", (e) => {
    const newLayer = e.target.value;
    localStorage.setItem("superFranchisee", newLayer);

    // Update the UI immediately
    const roleWithLayer = `superFranchisee${newLayer}`;
    initializeMenu(roleWithLayer);

    // Update the debug info
    document.getElementById("current-role").textContent = roleWithLayer;
  });

  // Add debug info and controls
  debugPanel.innerHTML = `
      <div style="margin-bottom:10px;"><strong>Admin Layer Debug</strong></div>
      <div style="margin-bottom:5px;">Current Role: <span id="current-role">${role || "unknown"}</span></div>
      <div style="margin-bottom:5px;">Override Layer: </div>
    `;

  // Append the layer selector
  debugPanel.appendChild(layerSelector);

  // Add a button to reload the page
  const reloadButton = document.createElement("button");
  reloadButton.textContent = "Apply & Reload";
  reloadButton.style.marginTop = "10px";
  reloadButton.style.padding = "5px";
  reloadButton.style.width = "100%";
  reloadButton.addEventListener("click", () => {
    window.location.reload();
  });

  debugPanel.appendChild(reloadButton);

  // Add to page
  document.body.appendChild(debugPanel);
}


async function logout() {
  const modalLogoutBtn = document.getElementById('modalLogoutBtn');
  if (modalLogoutBtn) {
    modalLogoutBtn.disabled = true;
    modalLogoutBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i> Logging out...';
  }
  try {
    await fetch(`${BASE_URL}/api/v1/user/logout`, {
      method: 'POST',
      credentials: 'include'
    });
    console.log('Logout successful');
  } catch (error) {
    console.error('Error:', error);
  } finally {
    try { portalGuard.clearStoredSession(); } catch(e) {}
    try { localStorage.clear(); } catch(e) {}
    try { sessionStorage.clear(); } catch(e) {}
    try {
      document.cookie.split(";").forEach((c) => {
        document.cookie = c.replace(/^ +/, "").replace(/=.*/, "=;expires=" + new Date().toUTCString() + ";path=/");
      });
    } catch(e) {}
    window.location.href = `${BASE_URL}/franchiseelogin.html`;
  }
}

// Add event listener to the logout button
document.getElementById('logoutButton').addEventListener('click', logout);
document.getElementById('poweroff-icon').addEventListener('click', logout);
// Get elements
const userIcon = document.getElementById('user');
const supportIcon = document.getElementById('headphone');
const userModal = document.getElementById('userModal');
const supportModal = document.getElementById('supportModal');

document.getElementById('user').addEventListener('click', function () {

  if (userModal.style.display === 'none') {
    const namePara = document.querySelector('.modal-content_one .Name');
    const emailPara = document.querySelector('.modal-content_one .email');
    const rolePara = document.querySelector('.modal-content_one .role');

    if (namePara) namePara.innerHTML = `<strong>Name:</strong> ${user.fullName}`;
    if (emailPara) emailPara.innerHTML = `<strong>Email:</strong> ${user.email}`;
    if (rolePara) rolePara.innerHTML = `<strong>Role:</strong> ${user.role}`;
    userModal.style.display = 'block';
  }
  else {
    userModal.style.display = 'none';
  }
});

async function fetchWalletAmount(userId) {
  try {

    const response = await fetch(`${BASE_URL}/api/v1/user/wallet-amount/${userId}`, { __topLoaderSilent: true });
    if (!response.ok) throw new Error('Failed to fetch wallet amount');
    const data = await response.json();
    document.getElementById('walletAmount').innerText = Math.round(data.wallet);
  } catch (error) {
    console.error(error);
  }
}

document.getElementById('headphone').addEventListener('click', function () {
  if (supportModal.style.display === 'none') {

    supportModal.style.display = 'block';
  }
  else {
    supportModal.style.display = 'none';
  }
});

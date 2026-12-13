/* Franchise network list: accounts created by me, or my whole network.
 * The server only returns accounts below the signed-in account.
 * The shell runs this file again on every visit: no top-level const/let.
 */
var LFR_LABELS = { admin: "Lab (Admin)", superFranchisee: "Super Franchisee", franchisee: "Franchisee", subFranchisee: "Sub Franchisee" };
var LFR_CHAIN = ["admin", "superFranchisee", "franchisee", "subFranchisee"];
var LFR_DEPTH = { "2layer": 2, "3layer": 3, "4layer": 4 };
var lfrState = { scope: "direct", rows: [], loading: false, busyIds: {} };

function lfrCurrentUser() {
    try {
        if (typeof user !== "undefined" && user) return user;
    } catch (e) { /* not declared in this shell */ }
    return window.user || null;
}

function lfrActingRole() {
    var current = lfrCurrentUser();
    if (!current) return typeof userRole !== "undefined" ? userRole : "";
    if (current.role === "staff") return current.parentRole || (current.createdBy && current.createdBy.role) || "";
    return current.role || "";
}

function lfrEscape(value) {
    return String(value == null ? "" : value)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function lfrMoney(value) {
    var number = Number(value || 0);
    return "Rs. " + number.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function lfrBanner(text) {
    var banner = document.getElementById("lfrBanner");
    if (!banner) return;
    banner.className = text ? "lfr-banner lfr-show" : "lfr-banner";
    banner.textContent = text || "";
}

function lfrChildRole() {
    var current = lfrCurrentUser();
    var modelType = current && current.tenantId && current.tenantId.modelType;
    var depth = LFR_DEPTH[String(modelType || "").toLowerCase()] || 4;
    var index = LFR_CHAIN.indexOf(lfrActingRole());
    if (index < 0 || index + 1 >= depth) return null;
    return LFR_CHAIN[index + 1];
}

function lfrAdd() {
    if (typeof loadPage === "function") loadPage("Add_franchisse");
}

function lfrEdit(id) {
    if (typeof loadPage === "function") loadPage("editFranchisee", id);
}

function lfrSetScope(scope) {
    if (lfrState.loading || lfrState.scope === scope) return;
    lfrState.scope = scope;
    document.getElementById("lfrTabDirect").classList.toggle("lfr-active", scope === "direct");
    document.getElementById("lfrTabNetwork").classList.toggle("lfr-active", scope === "network");
    lfrLoad();
}

function lfrMatches(row, query, status, role) {
    if (status === "active" && row.isActive === false) return false;
    if (status === "inactive" && row.isActive !== false) return false;
    if (role && row.role !== role) return false;
    if (!query) return true;
    var haystack = [row.fullName, row.username, row.email, row.phoneNo, row.city, row.state, row.district, row.address,
        row.createdBy && row.createdBy.fullName, row.createdBy && row.createdBy.username].join(" ").toLowerCase();
    return query.split(/\s+/).every(function (part) { return haystack.indexOf(part) >= 0; });
}

function lfrRenderStats() {
    var stats = document.getElementById("lfrStats");
    if (!stats) return;
    var rows = lfrState.rows;
    var active = rows.filter(function (row) { return row.isActive !== false; }).length;
    var wallet = rows.reduce(function (sum, row) { return sum + Number(row.bookingWallet || 0); }, 0);
    var negative = rows.filter(function (row) { return Number(row.bookingWallet || 0) < 0; }).length;
    stats.innerHTML =
        "<div><span>" + (lfrState.scope === "network" ? "Accounts in network" : "Created by me") + "</span><b>" + rows.length + "</b></div>" +
        "<div><span>Active</span><b>" + active + "</b></div>" +
        "<div><span>Inactive</span><b>" + (rows.length - active) + "</b></div>" +
        "<div><span>Total wallet balance</span><b>" + lfrEscape(lfrMoney(wallet)) + "</b></div>" +
        (negative ? "<div><span>Using overdraft</span><b class=\"lfr-neg\">" + negative + "</b></div>" : "");
}

function lfrRender() {
    var tbody = document.getElementById("tbody");
    if (!tbody) return;
    var query = String((document.getElementById("search") || {}).value || "").trim().toLowerCase();
    var status = (document.getElementById("lfrStatus") || {}).value || "";
    var role = (document.getElementById("lfrRole") || {}).value || "";
    var network = lfrState.scope === "network";
    var underHead = document.getElementById("lfrUnderHead");
    if (underHead) underHead.style.display = network ? "" : "none";

    var rows = lfrState.rows.filter(function (row) { return lfrMatches(row, query, status, role); });
    if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="11" class="lfr-empty">' +
            (lfrState.rows.length ? "No account matches the search." : "No accounts yet.") + "</td></tr>";
        return;
    }

    tbody.innerHTML = rows.map(function (row, index) {
        var id = lfrEscape(row._id);
        var inactive = row.isActive === false;
        var busy = Boolean(lfrState.busyIds[row._id]);
        var wallet = Number(row.bookingWallet || 0);
        var area = [row.city, row.district, row.state].filter(Boolean).join(", ");
        var under = row.createdBy ? (row.createdBy.fullName || row.createdBy.username || "") : "";
        return "<tr>" +
            "<td>" + (index + 1) + "</td>" +
            "<td><b>" + lfrEscape(row.fullName || "-") + "</b>" +
                (row.bookingLocked ? '<div class="lfr-muted" style="color:#b91c1c">Booking locked</div>' : "") + "</td>" +
            '<td><span class="lfr-pill lfr-role">' + lfrEscape(LFR_LABELS[row.role] || row.role || "-") + "</span></td>" +
            '<td class="lfr-muted">' + lfrEscape(row.username || "-") + "</td>" +
            "<td>" + lfrEscape(row.phoneNo || "-") + '<div class="lfr-muted">' + lfrEscape(row.email || "") + "</div></td>" +
            "<td>" + lfrEscape(area || "-") + (row.address ? '<div class="lfr-muted">' + lfrEscape(row.address) + "</div>" : "") + "</td>" +
            (network ? "<td>" + lfrEscape(under || "-") + (row.createdBy && row.createdBy.role ? '<div class="lfr-muted">' + lfrEscape(LFR_LABELS[row.createdBy.role] || row.createdBy.role) + "</div>" : "") + "</td>" : "") +
            '<td class="lfr-num' + (wallet < 0 ? " lfr-neg" : "") + '">' + lfrEscape(lfrMoney(wallet)) +
                (row.overdraftAllowed ? '<div class="lfr-muted">Overdraft ' + lfrEscape(lfrMoney(row.overdraftLimit)) + "</div>" : "") + "</td>" +
            '<td class="lfr-num">' + Number(row.childCount || 0) + "</td>" +
            '<td><span class="lfr-pill ' + (inactive ? "lfr-off" : "lfr-on") + '">' + (inactive ? "Inactive" : "Active") + "</span></td>" +
            '<td><div class="lfr-actions">' +
                '<button type="button" onclick="lfrEdit(\'' + id + '\')"><i class="fas fa-pen"></i> Edit</button>' +
                '<button type="button" class="' + (inactive ? "lfr-good" : "lfr-danger") + '" ' + (busy ? "disabled" : "") +
                    ' onclick="lfrToggleStatus(\'' + id + '\')">' + (inactive ? "Activate" : "Deactivate") + "</button>" +
            "</div></td>" +
        "</tr>";
    }).join("");
}

function lfrFillRoleFilter() {
    var select = document.getElementById("lfrRole");
    if (!select) return;
    var roles = [];
    lfrState.rows.forEach(function (row) { if (row.role && roles.indexOf(row.role) < 0) roles.push(row.role); });
    roles.sort(function (a, b) { return LFR_CHAIN.indexOf(a) - LFR_CHAIN.indexOf(b); });
    var current = select.value;
    select.innerHTML = '<option value="">All levels</option>' + roles.map(function (role) {
        return '<option value="' + lfrEscape(role) + '"' + (role === current ? " selected" : "") + ">" + lfrEscape(LFR_LABELS[role] || role) + "</option>";
    }).join("");
    select.style.display = roles.length > 1 ? "" : "none";
    if (roles.length <= 1) select.value = "";
}

async function lfrLoad() {
    lfrState.loading = true;
    lfrBanner("");
    var tbody = document.getElementById("tbody");
    if (tbody) tbody.innerHTML = '<tr><td colspan="11" class="lfr-empty">Loading...</td></tr>';
    try {
        var response = await fetch(BASE_URL + "/api/v1/user/get-super-franchisee" + (lfrState.scope === "network" ? "?scope=network" : ""), {
            method: "GET",
            headers: { "Content-Type": "application/json" },
        });
        var data = {};
        try { data = await response.json(); } catch (e) { data = {}; }
        if (!response.ok) {
            lfrState.rows = [];
            lfrBanner(data.message || "Could not load the franchise list.");
        } else {
            lfrState.rows = Array.isArray(data.data) ? data.data : (Array.isArray(data.message) ? data.message : []);
        }
    } catch (error) {
        console.error("Load franchise list failed:", error);
        lfrState.rows = [];
        lfrBanner("Could not reach the server. Check the connection and try again.");
    } finally {
        lfrState.loading = false;
    }
    lfrFillRoleFilter();
    lfrRenderStats();
    lfrRender();
}

async function lfrToggleStatus(id) {
    var row = lfrState.rows.find(function (item) { return String(item._id) === String(id); });
    if (!row || lfrState.busyIds[id]) return;
    var activate = row.isActive === false;
    var name = row.fullName || row.username;
    var question = activate
        ? "Activate " + name + "?\n\nThe account can log in again (unless an account above it is inactive)."
        : "Deactivate " + name + "?\n\nThis account and every account below it will be signed out and cannot log in until you activate it again.";
    if (!confirm(question)) return;

    lfrState.busyIds[id] = true;
    lfrRender();
    try {
        var response = await fetch(BASE_URL + "/api/v1/user/superFranchisee-update?_id=" + encodeURIComponent(id), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ isActive: activate }),
        });
        var data = {};
        try { data = await response.json(); } catch (e) { data = {}; }
        if (response.ok && data.data) {
            row.isActive = data.data.isActive;
            lfrBanner("");
        } else {
            alert(data.message || "Could not change the status.");
        }
    } catch (error) {
        console.error("Status change failed:", error);
        alert("Could not reach the server. Please try again.");
    } finally {
        delete lfrState.busyIds[id];
        lfrRenderStats();
        lfrRender();
    }
}

(function lfrInit() {
    lfrState.scope = "direct";
    lfrState.rows = [];
    lfrState.busyIds = {};
    var child = lfrChildRole();
    var addButton = document.getElementById("lfrAddBtn");
    if (addButton) {
        addButton.style.display = child ? "" : "none";
        var label = addButton.querySelector("span");
        if (label && child) label.textContent = "Add " + LFR_LABELS[child];
    }
    var networkTab = document.getElementById("lfrTabNetwork");
    var current = lfrCurrentUser();
    var modelType = current && current.tenantId && current.tenantId.modelType;
    var depth = LFR_DEPTH[String(modelType || "").toLowerCase()] || 4;
    var levelsBelow = depth - 1 - LFR_CHAIN.indexOf(lfrActingRole());
    if (networkTab && levelsBelow < 2) networkTab.style.display = "none";
    lfrLoad();
})();

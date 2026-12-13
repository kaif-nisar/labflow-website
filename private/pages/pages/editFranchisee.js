/* Edit Franchise: change an account of your own network.
 * The server checks that the account is below you; this page only shows
 * the options that apply (username and overdraft permission: lab only).
 * The shell runs this file again on every visit: no top-level const/let.
 */
var EF_LABELS = { admin: "Lab (Admin)", superFranchisee: "Super Franchisee", franchisee: "Franchisee", subFranchisee: "Sub Franchisee" };
var efState = { id: "", busy: false, original: null, isLab: false };

function efCurrentUser() {
    try {
        if (typeof user !== "undefined" && user) return user;
    } catch (e) { /* not declared in this shell */ }
    return window.user || null;
}

function efEscape(value) {
    return String(value == null ? "" : value)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function efBanner(kind, html) {
    var banner = document.getElementById("afrBanner");
    if (!banner) return;
    banner.className = html ? "afr-banner afr-show afr-" + kind : "afr-banner";
    banner.innerHTML = html || "";
}

function efValue(id) {
    var el = document.getElementById(id);
    return el ? String(el.value || "").trim() : "";
}

function efSet(id, value) {
    var el = document.getElementById(id);
    if (el) el.value = value == null ? "" : String(value);
}

function efMark(field, invalid) {
    var box = document.querySelector('#afrEditApp [data-field="' + field + '"]');
    if (box) box.classList.toggle("afr-invalid", Boolean(invalid));
    return !invalid;
}

function afrTogglePassword(button) {
    var input = button && button.parentElement ? button.parentElement.querySelector("input") : null;
    if (!input) return;
    var show = input.type === "password";
    input.type = show ? "text" : "password";
    button.innerHTML = show ? '<i class="fas fa-eye-slash"></i>' : '<i class="fas fa-eye"></i>';
    button.setAttribute("aria-label", show ? "Hide password" : "Show password");
}

function efBack() {
    if (typeof loadPage === "function") loadPage("List_franchisse");
}

function efTargetId() {
    var params = new URLSearchParams(window.location.search);
    var raw = params.get("_id") || params.get("Name") || "";
    try { raw = decodeURIComponent(raw); } catch (e) { /* keep raw */ }
    raw = String(raw).trim();
    return /^[a-f0-9]{24}$/i.test(raw) ? raw : "";
}

function efMoney(value) {
    var number = Number(value || 0);
    return "Rs. " + number.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function efFill(data) {
    efState.original = data;
    efSet("firstname", data.fullName);
    efSet("email", data.email);
    efSet("phone", data.phoneNo);
    efSet("username", data.username);
    efSet("password", "");
    efSet("state", data.state);
    efSet("city", data.city);
    efSet("district", data.district);
    efSet("postOffice", data.postOffice);
    efSet("pincode", data.pinCode);
    efSet("address", data.address);
    efSet("status", data.isActive === false ? "inactive" : "active");

    var overdraft = document.getElementById("canManageOverdraft");
    if (overdraft) overdraft.checked = Boolean(data.canManageOverdraft);
    var overdraftBox = document.getElementById("efOverdraftBox");
    if (overdraftBox) overdraftBox.style.display = efState.isLab && data.role !== "subFranchisee" ? "block" : "none";

    var username = document.getElementById("username");
    if (username) username.readOnly = !efState.isLab;
    var hint = document.getElementById("efUsernameHint");
    if (hint) hint.textContent = efState.isLab
        ? "Changing it changes how this account logs in. Accounts below it keep their usernames."
        : "Only the lab can change a login username.";

    var title = document.getElementById("efTitle");
    if (title) title.textContent = "Edit " + (EF_LABELS[data.role] || "account") + ": " + (data.fullName || data.username || "");

    var meta = document.getElementById("efMeta");
    if (meta) {
        var joined = data.createdAt ? new Date(data.createdAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" }) : "-";
        meta.innerHTML =
            "<div><span>Role</span><b>" + efEscape(EF_LABELS[data.role] || data.role || "-") + "</b></div>" +
            "<div><span>Wallet balance</span><b>" + efEscape(efMoney(data.bookingWallet)) + "</b></div>" +
            "<div><span>Overdraft</span><b>" + efEscape(data.overdraftAllowed ? "Up to " + efMoney(data.overdraftLimit) : "Not allowed") + "</b></div>" +
            "<div><span>Joined</span><b>" + efEscape(joined) + "</b></div>" +
            "<div><span>Status</span><b style=\"color:" + (data.isActive === false ? "#b91c1c" : "#15803d") + "\">" + (data.isActive === false ? "Inactive" : "Active") + "</b></div>";
    }
    var submit = document.getElementById("submitBtn");
    if (submit) submit.disabled = false;
}

async function efLoad() {
    efState.id = efTargetId();
    if (!efState.id) {
        efBanner("error", "No account selected. Open an account from the franchise list.");
        return;
    }
    try {
        var response = await fetch(BASE_URL + "/api/v1/user/superFranchisee-fetch?_id=" + encodeURIComponent(efState.id));
        var result = {};
        try { result = await response.json(); } catch (e) { result = {}; }
        if (!response.ok || !result.data) {
            efBanner("error", efEscape(result.message || "Could not load this account."));
            return;
        }
        efFill(result.data);
    } catch (error) {
        console.error("Load franchise failed:", error);
        efBanner("error", "Could not reach the server. Check the connection and try again.");
    }
}

function efValidate() {
    var ok = true;
    var phoneDigits = efValue("phone").replace(/\D/g, "");
    var pin = efValue("pincode");
    var password = (document.getElementById("password") || {}).value || "";
    ok = efMark("fullName", efValue("firstname").length < 2) && ok;
    ok = efMark("email", !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(efValue("email"))) && ok;
    ok = efMark("phoneNo", phoneDigits !== "" && (phoneDigits.length < 10 || phoneDigits.length > 13)) && ok;
    ok = efMark("username", !/^[a-z0-9._@/-]{3,80}$/.test(efValue("username").toLowerCase())) && ok;
    ok = efMark("password", password !== "" && password.trim().length < 6) && ok;
    ok = efMark("pinCode", pin !== "" && !/^\d{6}$/.test(pin)) && ok;
    return ok;
}

async function efSave() {
    if (efState.busy || !efState.id || !efState.original) return;
    efBanner("", "");
    if (!efValidate()) {
        efBanner("error", "Please correct the highlighted fields.");
        return;
    }

    var makeInactive = efValue("status") === "inactive";
    if (makeInactive && efState.original.isActive !== false &&
        !confirm("Deactivate " + (efState.original.fullName || efState.original.username) + "?\n\nThis account and every account below it will be signed out and cannot log in until you activate it again.")) {
        return;
    }

    var payload = {
        fullName: efValue("firstname"),
        email: efValue("email"),
        phoneNo: efValue("phone"),
        state: efValue("state"),
        city: efValue("city"),
        district: efValue("district"),
        postOffice: efValue("postOffice"),
        pinCode: efValue("pincode"),
        address: efValue("address"),
        isActive: !makeInactive,
    };
    if (efState.isLab) {
        payload.username = efValue("username").toLowerCase();
        var overdraftBox = document.getElementById("efOverdraftBox");
        if (overdraftBox && overdraftBox.style.display !== "none") {
            payload.canManageOverdraft = Boolean((document.getElementById("canManageOverdraft") || {}).checked);
        }
    }
    var password = ((document.getElementById("password") || {}).value || "").trim();
    if (password) payload.password = password;

    efState.busy = true;
    var submit = document.getElementById("submitBtn");
    if (submit) submit.disabled = true;
    try {
        var response = await fetch(BASE_URL + "/api/v1/user/superFranchisee-update?_id=" + encodeURIComponent(efState.id), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
        });
        var result = {};
        try { result = await response.json(); } catch (e) { result = {}; }
        if (response.ok && result.data) {
            efFill(result.data);
            efBanner("ok", "<b>Saved.</b>" + (password ? " The new password works from the next login." : ""));
        } else {
            efBanner("error", efEscape(result.message || "Could not save the changes."));
        }
    } catch (error) {
        console.error("Save franchise failed:", error);
        efBanner("error", "Could not reach the server. Check the connection and try again.");
    } finally {
        efState.busy = false;
        if (submit) submit.disabled = !efState.original;
    }
}

(function efInit() {
    var current = efCurrentUser();
    var role = current ? (current.role === "staff" ? (current.parentRole || (current.createdBy && current.createdBy.role)) : current.role) : "";
    efState.isLab = role === "admin";
    efState.original = null;
    efLoad();
})();

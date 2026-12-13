/* Add Franchise: every account creates exactly one level below itself.
 *   admin -> Super Franchisee -> Franchisee -> Sub Franchisee
 * The lab's layer model (2/3/4 layer) decides how deep the network goes.
 * The server derives the role itself; this page only explains it.
 * The shell runs this file again on every visit: no top-level const/let.
 */
var AFR_CHAIN = ["admin", "superFranchisee", "franchisee", "subFranchisee"];
var AFR_LABELS = { admin: "Lab (Admin)", superFranchisee: "Super Franchisee", franchisee: "Franchisee", subFranchisee: "Sub Franchisee" };
var AFR_DEPTH = { "2layer": 2, "3layer": 3, "4layer": 4 };
var afrState = { busy: false, parentUsername: "", childRole: null };

function afrCurrentUser() {
    try {
        if (typeof user !== "undefined" && user) return user;
    } catch (e) { /* not declared in this shell */ }
    return window.user || null;
}

function afrActingRole(current) {
    if (!current) return "";
    if (current.role === "staff") {
        return current.parentRole || (current.createdBy && current.createdBy.role) || "";
    }
    return current.role || "";
}

function afrParentUsername(current) {
    if (!current) return "";
    if (current.role === "staff") {
        return String((current.createdBy && current.createdBy.username) || "").toLowerCase();
    }
    return String(current.username || "").toLowerCase();
}

function afrChildRole(role, modelType) {
    var index = AFR_CHAIN.indexOf(role);
    var depth = AFR_DEPTH[String(modelType || "").toLowerCase()] || 4;
    if (index < 0 || index + 1 >= depth) return null;
    return AFR_CHAIN[index + 1];
}

function afrBanner(kind, html) {
    var banner = document.getElementById("afrBanner");
    if (!banner) return;
    if (!html) {
        banner.className = "afr-banner";
        banner.innerHTML = "";
        return;
    }
    banner.className = "afr-banner afr-show afr-" + kind;
    banner.innerHTML = html;
}

function afrEscape(value) {
    return String(value == null ? "" : value)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function afrValue(id) {
    var el = document.getElementById(id);
    return el ? String(el.value || "").trim() : "";
}

function afrSuffix() {
    var suffix = afrValue("username").toLowerCase();
    var parent = afrState.parentUsername;
    if (parent && suffix.indexOf(parent + "/") === 0) suffix = suffix.slice(parent.length);
    if (suffix && suffix.charAt(0) !== "/") suffix = "/" + suffix;
    return suffix;
}

function afrUpdatePreview() {
    var preview = document.getElementById("afrUsernamePreview");
    if (!preview) return;
    var suffix = afrSuffix();
    preview.innerHTML = suffix
        ? "Login username: <b>" + afrEscape(afrState.parentUsername + suffix) + "</b>"
        : "";
}

function afrMark(field, invalid) {
    var box = document.querySelector('.afr-app [data-field="' + field + '"]');
    if (box) box.classList.toggle("afr-invalid", Boolean(invalid));
    return !invalid;
}

function afrValidate() {
    var ok = true;
    var phoneDigits = afrValue("phone").replace(/\D/g, "");
    var pin = afrValue("pincode");
    ok = afrMark("fullName", afrValue("firstname").length < 2) && ok;
    ok = afrMark("email", !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(afrValue("email"))) && ok;
    ok = afrMark("phoneNo", phoneDigits.length < 10 || phoneDigits.length > 13) && ok;
    ok = afrMark("username", !/^[a-z0-9._@/-]{2,40}$/.test(afrSuffix())) && ok;
    ok = afrMark("password", String((document.getElementById("password") || {}).value || "").length < 6) && ok;
    ok = afrMark("pinCode", pin !== "" && !/^\d{6}$/.test(pin)) && ok;
    return ok;
}

function afrTogglePassword(button) {
    var input = document.getElementById("password");
    if (!input) return;
    var show = input.type === "password";
    input.type = show ? "text" : "password";
    button.innerHTML = show ? '<i class="fas fa-eye-slash"></i>' : '<i class="fas fa-eye"></i>';
    button.setAttribute("aria-label", show ? "Hide password" : "Show password");
}

function afrToday() {
    var now = new Date();
    var local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 10);
}

function afrResetForm() {
    ["firstname", "email", "phone", "password", "state", "city", "district", "postOffice", "pincode", "address"].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.value = "";
    });
    var username = document.getElementById("username");
    if (username) username.value = "/" + Math.random().toString(36).substring(2, 8);
    document.querySelectorAll(".afr-app .afr-invalid").forEach(function (el) { el.classList.remove("afr-invalid"); });
    afrUpdatePreview();
}

function afrSetBusy(busy) {
    afrState.busy = busy;
    var button = document.getElementById("submitBtn");
    if (!button) return;
    button.disabled = busy;
    button.querySelector("span").textContent = busy ? "Creating..." : "Create " + (AFR_LABELS[afrState.childRole] || "");
}

async function afrSubmit() {
    if (afrState.busy) return;
    if (!afrState.childRole) {
        afrBanner("error", "Your account cannot create franchise accounts in this lab's network.");
        return;
    }
    afrBanner("", "");
    if (!afrValidate()) {
        afrBanner("error", "Please correct the highlighted fields.");
        return;
    }

    afrSetBusy(true);
    try {
        var response = await fetch(BASE_URL + "/api/v1/user/franchisee-create", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                fullName: afrValue("firstname"),
                email: afrValue("email"),
                phoneNo: afrValue("phone"),
                username: afrSuffix(),
                password: (document.getElementById("password") || {}).value || "",
                state: afrValue("state"),
                city: afrValue("city"),
                district: afrValue("district"),
                postOffice: afrValue("postOffice"),
                pinCode: afrValue("pincode"),
                address: afrValue("address"),
                role: afrState.childRole,
            }),
        });
        var data = {};
        try { data = await response.json(); } catch (e) { data = {}; }

        if (response.ok && data.success) {
            var created = data.user || {};
            afrBanner("ok",
                "<b>" + afrEscape(AFR_LABELS[created.role] || "Account") + " created.</b> " +
                "Login username: <b>" + afrEscape(created.username || "") + "</b>. " +
                "Share the username and password with the owner, then set test prices for this account in Assign Price.");
            afrResetForm();
        } else {
            var problems = Array.isArray(data.errors) && data.errors.length ? data.errors : [data.message || "Could not create the account."];
            afrBanner("error", problems.map(afrEscape).join("<br>"));
        }
    } catch (error) {
        console.error("Create franchise failed:", error);
        afrBanner("error", "Could not reach the server. Check the connection and try again.");
    } finally {
        afrSetBusy(false);
    }
}

function afrInit() {
    var current = afrCurrentUser();
    var role = afrActingRole(current) || (typeof userRole !== "undefined" ? userRole : "");
    var modelType = current && current.tenantId && current.tenantId.modelType;
    afrState.parentUsername = afrParentUsername(current);
    afrState.childRole = afrChildRole(role, modelType);

    var prefix = document.getElementById("franchisee-username");
    if (prefix) {
        prefix.textContent = afrState.parentUsername || "";
        prefix.title = afrState.parentUsername || "";
    }
    var date = document.getElementById("submissionDate");
    if (date) date.value = afrToday();

    var chain = document.getElementById("afrChain");
    if (chain) {
        var depth = AFR_DEPTH[String(modelType || "").toLowerCase()] || 4;
        chain.innerHTML = AFR_CHAIN.slice(0, depth).map(function (step) {
            var cls = step === role ? "afr-me" : (step === afrState.childRole ? "afr-new" : "");
            return '<span class="' + cls + '">' + afrEscape(AFR_LABELS[step]) + "</span>";
        }).join('<i class="fas fa-chevron-right"></i>');
    }

    var title = document.getElementById("afrTitle");
    if (title) title.textContent = afrState.childRole ? "Add " + AFR_LABELS[afrState.childRole] : "Add Franchise";

    var username = document.getElementById("username");
    if (username && !username.dataset.afrBound) {
        username.dataset.afrBound = "true";
        username.addEventListener("input", afrUpdatePreview);
    }

    if (!afrState.childRole) {
        afrBanner("info", "In this lab's " + afrEscape(String(modelType || "").replace("layer", "-layer")) +
            " network your account is the last level, so it cannot create accounts below it.");
        var submit = document.getElementById("submitBtn");
        if (submit) submit.disabled = true;
        return;
    }
    afrResetForm();
    afrSetBusy(false);
}

afrInit();

/* Sample Reception (lab desk): search a tube barcode, then Accept / Lose / Reject.
 *
 * The shell runs this file again on every visit, so:
 * - no top-level const/let (a second run would fail to redeclare them);
 * - listeners go on elements of this page only (they leave with the page),
 *   never on document/window, so they cannot stack up between visits;
 * - the booking the buttons act on lives in one state object that every
 *   new search replaces: an action can never hit an earlier booking.
 */
var samplesState = { booking: null, barcode: null, sample: null, busy: false };

function samplesEscape(value) {
    return String(value == null ? "" : value)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
}

function samplesSetBusy(busy) {
    samplesState.busy = busy;
    ["acceptBtn", "rejectBtn", "rejectBtnbarcode", "smpSearchBtn"].forEach(function (id) {
        var button = document.getElementById(id);
        if (button) button.disabled = busy;
    });
}

async function samplesRequest(path, method, body) {
    var response = await fetch(BASE_URL + "/api/v1/user/" + path, {
        method: method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
    });
    var data = {};
    try {
        data = await response.json();
    } catch (e) {
        data = {};
    }
    return { ok: response.ok, status: response.status, data: data };
}

function showPopup(message, title, showButtons) {
    if (title === undefined) title = "Booking Information";
    if (showButtons === undefined) showButtons = true;
    document.getElementById("popupTitle").textContent = title;
    document.getElementById("popupMessage").innerHTML = message;
    document.getElementById("popupOverlay").classList.add("smp-open");

    var accepted = Boolean(samplesState.sample && samplesState.sample.accepted);
    document.getElementById("acceptBtn").style.display = showButtons && !accepted ? "inline-flex" : "none";
    document.getElementById("rejectBtnbarcode").style.display = showButtons && accepted ? "inline-flex" : "none";
    document.getElementById("rejectBtn").style.display = showButtons ? "inline-flex" : "none";

    var chip = document.getElementById("smpStatusChip");
    if (showButtons && samplesState.sample) {
        chip.style.display = "inline-block";
        chip.className = "smp-chip " + (accepted ? "smp-chip-ok" : "smp-chip-wait");
        chip.textContent = accepted ? "Tube accepted" : "Tube not received yet";
    } else {
        chip.style.display = "none";
    }
}

function showSamplesMessage(text, title) {
    samplesState.booking = null;
    samplesState.sample = null;
    showPopup('<div class="smp-message">' + samplesEscape(text) + "</div>", title || "No Booking Found", false);
}

function closePopup() {
    var overlay = document.getElementById("popupOverlay");
    if (overlay) overlay.classList.remove("smp-open");
    samplesState.booking = null;
    samplesState.sample = null;
    var input = document.getElementById("search");
    if (input) {
        input.focus();
        input.select();
    }
}

function samplesField(icon, label, value, wide) {
    if (value === undefined || value === null || value === "") return "";
    return '<div class="smp-field' + (wide ? " smp-wide" : "") + '"><span><i class="' + icon + '"></i> ' +
        samplesEscape(label) + "</span>" + samplesEscape(value) + "</div>";
}

function samplesDate(value) {
    if (!value) return "";
    var date = new Date(value);
    if (isNaN(date.getTime())) return "";
    return date.toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function samplesList(value) {
    if (Array.isArray(value)) return value.filter(Boolean).join(", ");
    return value || "";
}

async function searchBooking() {
    var input = document.getElementById("search");
    var barcodeId = String(input ? input.value : "").trim();
    if (!barcodeId) {
        alert("Please enter a Barcode ID.");
        return;
    }
    if (samplesState.busy) return;

    closePopup();
    samplesSetBusy(true);
    try {
        var result = await samplesRequest("get-barcode", "POST", { barcodeId: barcodeId });
        if (!result.ok || !result.data || !result.data.booking) {
            showSamplesMessage((result.data && result.data.message) || "No booking found with this Barcode ID.");
            return;
        }

        var data = result.data;
        var booking = data.booking;
        samplesState.booking = { bookingId: booking.bookingId, status: booking.status };
        samplesState.sample = {
            barcode: barcodeId,
            testandpannelArray: data.testandpannels,
            sampleType: data.sampletype,
            testIds: data.testIds,
            accepted: Boolean(data.sampleAccepted),
        };

        var bookedBy = data.bookedBy
            ? (data.bookedBy.fullName || data.bookedBy.username) + (data.bookedBy.username && data.bookedBy.fullName ? " (" + data.bookedBy.username + ")" : "")
            : booking.createdbyuser;
        var attachment = booking.file && /^(https?:\/\/|\/)/i.test(String(booking.file))
            ? '<div class="smp-field"><span><i class="fa-solid fa-paperclip"></i> Attachment</span><a href="' +
              samplesEscape(booking.file) + '" target="_blank" rel="noopener">Open</a></div>'
            : "";

        var html = '<div class="smp-grid">' +
            samplesField("fa-regular fa-user", "Patient", booking.patientName) +
            samplesField("fa-solid fa-barcode", "Barcode", barcodeId) +
            samplesField("fa-solid fa-hashtag", "Booking ID", booking.bookingId) +
            samplesField("fa-solid fa-flag", "Booking status", booking.status || "On Hold") +
            samplesField("fa-solid fa-calendar-days", "Booked on", samplesDate(booking.date || booking.createdAt)) +
            samplesField("fa-solid fa-address-book", "Booked by", bookedBy) +
            samplesField("fa-solid fa-timeline", "Age", booking.year) +
            samplesField("fa-solid fa-person-half-dress", "Gender", booking.gender) +
            samplesField("fa-solid fa-phone", "Phone", booking.patientPhone) +
            samplesField("fa-solid fa-user-doctor", "Doctor", booking.doctorName) +
            samplesField("fa-solid fa-money-bill", "Total", booking.total != null ? "Rs. " + booking.total : "") +
            samplesField("fa-solid fa-vial", "Sample type", data.sampletype) +
            samplesField("fa-solid fa-microscope", "Tests on this tube", samplesList(data.testandpannels), true) +
            samplesField("fa-solid fa-file", "Aadhar name", booking.courierName) +
            samplesField("fa-solid fa-file", "Aadhar ID", booking.courierId) +
            samplesField("fa-solid fa-house-chimney-medical", "Clinical history", booking.clinicalHistory, true) +
            attachment +
            "</div>" +
            '<p class="smp-note">' + (samplesState.sample.accepted
                ? "This tube is already accepted. Use Lose only if the tube is lost or was accepted by mistake."
                : "Accept this tube when it has physically reached the lab.") + "</p>";

        showPopup(html, "Booking Information", true);
    } catch (error) {
        console.error("Sample lookup failed:", error);
        showSamplesMessage("Could not reach the server. Check the connection and try again.", "Error");
    } finally {
        samplesSetBusy(false);
    }
}

async function acceptBooking() {
    var booking = samplesState.booking;
    var sample = samplesState.sample;
    if (!booking || !sample || samplesState.busy) return;

    samplesSetBusy(true);
    try {
        var result = await samplesRequest("update-booking-status", "POST", {
            barcode: {
                barcode: sample.barcode,
                testandpannelArray: sample.testandpannelArray,
                sampleType: sample.sampleType,
                testIds: sample.testIds,
            },
            status: "pending",
            bookingId: booking.bookingId,
        });
        alert((result.data && result.data.message) || (result.ok ? "Sample accepted." : "Could not accept the sample."));
        if (result.ok) closePopup();
    } catch (error) {
        console.error("Accept failed:", error);
        alert("Could not reach the server. Please try again.");
    } finally {
        samplesSetBusy(false);
    }
}

async function rejectBarcode() {
    var sample = samplesState.sample;
    if (!sample || samplesState.busy) return;
    if (!confirm("Mark tube " + sample.barcode + " as lost?\n\nIts acceptance is removed. If no other tube of this booking is accepted, the booking goes back to On Hold.")) {
        return;
    }

    samplesSetBusy(true);
    try {
        var result = await samplesRequest("reject-barcode", "POST", { barcodeId: sample.barcode });
        alert((result.data && result.data.message) || (result.ok ? "Tube marked as lost." : "Could not update the tube."));
        if (result.ok) closePopup();
    } catch (error) {
        console.error("Lose failed:", error);
        alert("Could not reach the server. Please try again.");
    } finally {
        samplesSetBusy(false);
    }
}

async function rejectBooking() {
    var booking = samplesState.booking;
    if (!booking || samplesState.busy) return;
    var reason = prompt(
        "Reject booking " + booking.bookingId + "?\n\nThe whole booking is cancelled, the wallet is refunded and commissions are reversed.\nReason (optional):",
        "Sample rejected"
    );
    if (reason === null) return;

    samplesSetBusy(true);
    try {
        var result = await samplesRequest("reject-booking", "PUT", {
            bookingId: booking.bookingId,
            reason: String(reason || "").trim() || "Sample rejected",
        });
        alert((result.data && result.data.message) || (result.ok ? "Booking rejected." : "Could not reject the booking."));
        if (result.ok) closePopup();
    } catch (error) {
        console.error("Reject failed:", error);
        alert("Could not reach the server. Please try again.");
    } finally {
        samplesSetBusy(false);
    }
}

function samplesSearchKey(event) {
    if (event && event.key === "Enter") {
        event.preventDefault();
        searchBooking();
    }
}

function samplesOverlayClick(event, overlay) {
    if (event && event.target === overlay && !samplesState.busy) closePopup();
}

/* Camera scan: fills the same input and runs the same search as typing + Enter.
   It only looks the tube up; Accept / Lose / Reject stay a person's click. */
function samplesLoadScanner() {
    if (window.LFBarcodeScanner) return Promise.resolve(window.LFBarcodeScanner);
    return new Promise(function (resolve, reject) {
        var script = document.createElement("script");
        script.src = "/js/barcodeCameraScanner.js";
        script.onload = function () { resolve(window.LFBarcodeScanner); };
        script.onerror = function () {
            script.remove();
            reject(new Error("barcodeCameraScanner.js did not load"));
        };
        document.head.appendChild(script);
    });
}

function samplesUseScannedCode(code) {
    var input = document.getElementById("search");
    if (!input) return;
    input.value = code;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    searchBooking();
    // searchBooking() focuses the input: keep the phone keyboard off the result.
    input.blur();
}

function samplesOpenCamera() {
    var options = { onResult: samplesUseScannedCode };
    // Already loaded in the normal case: the camera request stays inside the tap.
    if (window.LFBarcodeScanner) {
        window.LFBarcodeScanner.open(options);
        return;
    }
    samplesLoadScanner().then(function (scanner) {
        if (document.getElementById("smpScanBtn")) scanner.open(options);
    }).catch(function (error) {
        console.error("Camera scanner failed to load:", error);
        alert("स्कैनर लोड नहीं हुआ। इंटरनेट देखें और दोबारा कोशिश करें।");
    });
}

samplesLoadScanner().then(function (scanner) { scanner.preload(); }).catch(function () {
    /* tried again, with a message, when the camera button is tapped */
});

window.cleanupCurrentPage = function () {
    if (window.LFBarcodeScanner) window.LFBarcodeScanner.close();
};

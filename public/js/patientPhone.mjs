/* ==========================================================================
   Patient mobile number: find it on a booking / report (any field name an
   old record used) and normalise it for WhatsApp (wa.me wants country code +
   number, digits only). Pure module: the server, the shared Send Report
   dialog and the tests all use it.
   ========================================================================== */

/**
 * Field names a mobile number has been stored under. `patientPhone` is the
 * booking schema field; the rest cover older records, imports and the
 * report snapshot's `contactDefaults`.
 */
export const PHONE_FIELD_CANDIDATES = Object.freeze([
    "patientPhone",
    "whatsappNumber",
    "whatsapp",
    "patientMobile",
    "mobile",
    "mobileNo",
    "mobileNumber",
    "phone",
    "phoneNo",
    "phoneNumber",
    "patientContact",
    "contact",
    "contactNo",
    "contactNumber",
    "Phone",
    "Mobile",
]);

const JUNK = new Set(["", "undefined", "null", "na", "n/a", "nil", "none", "-", "--", "0", "nan"]);

/** First phone-looking piece of a raw value ("98765 43210 / 91234..." -> first). */
function firstCandidate(raw) {
    const text = String(raw ?? "").trim();
    if (JUNK.has(text.toLowerCase())) return "";
    const parts = text.split(/[,;/|\\]|\s{2,}|\bor\b/i).map((p) => p.trim()).filter(Boolean);
    return parts.find((p) => (p.match(/\d/g) || []).length >= 7) || parts[0] || "";
}

const INDIAN_MOBILE = /^[6-9]\d{9}$/;

/**
 * Normalises a phone number.
 * Returns {
 *   raw,              the trimmed input
 *   digits,           country code + number, digits only (wa.me form); "" if unusable
 *   display,          "+91 98765 43210" / "+44 7700900123"
 *   valid,            usable for WhatsApp
 *   type,             "IN" | "INTL" | ""
 *   message           why it is not valid ("" when valid / empty)
 * }
 */
export function normalizePhone(value) {
    const raw = firstCandidate(value);
    const empty = { raw, digits: "", display: "", valid: false, type: "", message: "" };
    if (!raw) return empty;

    const hasPlus = /^\s*\+/.test(raw);
    let digits = raw.replace(/\D/g, "");
    if (!digits) return { ...empty, message: "Enter a mobile number." };

    let international = hasPlus;
    if (!hasPlus && digits.startsWith("00")) {
        digits = digits.slice(2);
        international = true;
    }

    // India: 10-digit mobile, with or without 0 / 91 / +91 / 091 in front.
    let local = null;
    if (!international) {
        if (digits.length === 10) local = digits;
        else if (digits.length === 11 && digits.startsWith("0")) local = digits.slice(1);
        else if (digits.length === 12 && digits.startsWith("91")) local = digits.slice(2);
        else if (digits.length === 13 && digits.startsWith("091")) local = digits.slice(3);
    } else if (digits.length === 12 && digits.startsWith("91")) {
        local = digits.slice(2);
    }

    if (local !== null) {
        if (!INDIAN_MOBILE.test(local)) {
            return {
                ...empty,
                digits: "",
                message: local.length === 10
                    ? "Indian mobile numbers start with 6, 7, 8 or 9."
                    : "Enter a 10-digit mobile number.",
            };
        }
        return {
            raw,
            digits: `91${local}`,
            display: `+91 ${local.slice(0, 5)} ${local.slice(5)}`,
            valid: true,
            type: "IN",
            message: "",
        };
    }

    // Any other country: E.164 allows up to 15 digits; country codes never start with 0.
    if (international || digits.length > 10) {
        if (digits.length >= 8 && digits.length <= 15 && !digits.startsWith("0")) {
            return { raw, digits, display: `+${digits}`, valid: true, type: "INTL", message: "" };
        }
        return { ...empty, message: "Enter the full international number with its country code (8 to 15 digits)." };
    }

    return { ...empty, message: "Enter a 10-digit mobile number (or a full international number with +country code)." };
}

/** Reads `path` like "contactDefaults.phone" from an object. */
const readPath = (obj, path) => path.split(".").reduce((o, k) => (o && typeof o === "object" ? o[k] : undefined), obj);

/**
 * The patient's mobile number from the first source that has one.
 * Sources are checked in the order given (pass the LIVE booking first so an
 * edited number wins over an older report snapshot). Within a source the
 * PHONE_FIELD_CANDIDATES order applies. A valid number is preferred; if none
 * is valid the first non-empty value is returned so staff can correct it.
 * Returns the normalizePhone() result of that value (raw "" when nothing).
 */
export function resolvePatientPhone(...sources) {
    let firstInvalid = null;
    for (const source of sources.flat()) {
        if (!source || typeof source !== "object") continue;
        const fields = [...PHONE_FIELD_CANDIDATES, "contactDefaults.phone", "contactDefaults.whatsapp", "patient.phone"];
        for (const field of fields) {
            const value = field.includes(".") ? readPath(source, field) : source[field];
            if (value === undefined || value === null) continue;
            const result = normalizePhone(value);
            if (!result.raw) continue;
            if (result.valid) return result;
            if (!firstInvalid) firstInvalid = result;
        }
    }
    return firstInvalid || normalizePhone("");
}

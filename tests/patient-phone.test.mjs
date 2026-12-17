// Run: node tests/patient-phone.test.mjs
import assert from "node:assert/strict";
import { normalizePhone, resolvePatientPhone } from "../public/js/patientPhone.mjs";

let passed = 0;
const test = (name, fn) => {
    try { fn(); passed += 1; console.log(`  ok  ${name}`); }
    catch (e) { console.error(`  FAIL ${name}\n       ${e.message}`); process.exitCode = 1; }
};
console.log("patientPhone");

test("Indian formats all normalise to 91 + 10 digits", () => {
    for (const v of ["9876543210", "98765 43210", "98765-43210", "+91 98765 43210", "+919876543210",
        "919876543210", "09876543210", "0919876543210", " 98765.43210 ", "(+91) 98765-43210"]) {
        const r = normalizePhone(v);
        assert.equal(r.valid, true, v); assert.equal(r.digits, "919876543210", v); assert.equal(r.type, "IN", v);
        assert.equal(r.display, "+91 98765 43210", v);
    }
});
test("numbers stored as Number work", () => {
    assert.equal(normalizePhone(9876543210).digits, "919876543210");
});
test("junk and empty values never show undefined/null", () => {
    for (const v of [undefined, null, "", "undefined", "null", "NA", "-", "  "]) {
        const r = normalizePhone(v);
        assert.equal(r.valid, false); assert.equal(r.raw, ""); assert.equal(r.digits, ""); assert.equal(r.message, "");
    }
});
test("invalid Indian numbers explain why", () => {
    assert.match(normalizePhone("1234567890").message, /start with 6, 7, 8 or 9/);
    assert.equal(normalizePhone("98765").valid, false);
    assert.match(normalizePhone("98765").message, /10-digit/);
});
test("international numbers keep their country code", () => {
    const uk = normalizePhone("+44 7700 900123");
    assert.equal(uk.valid, true); assert.equal(uk.digits, "447700900123"); assert.equal(uk.type, "INTL");
    assert.equal(normalizePhone("0044 7700 900123").digits, "447700900123");
    assert.equal(normalizePhone("+1 (415) 555-2671").digits, "14155552671");
    assert.equal(normalizePhone("+12").valid, false);
});
test("two numbers in one field: the first is used", () => {
    assert.equal(normalizePhone("9876543210 / 9123456789").digits, "919876543210");
    assert.equal(normalizePhone("9876543210, 9123456789").digits, "919876543210");
});
test("resolver: live booking first, legacy field names, snapshot fallback", () => {
    const booking = { patientPhone: "9123456789" };
    const report = { patientPhone: "9876543210" };
    assert.equal(resolvePatientPhone(booking, report).digits, "919123456789", "edited booking number wins");
    assert.equal(resolvePatientPhone({ mobile: "98765 43210" }).digits, "919876543210");
    assert.equal(resolvePatientPhone({ phoneNo: "+91-98765-43210" }).digits, "919876543210");
    assert.equal(resolvePatientPhone({ contactNumber: "09876543210" }).digits, "919876543210");
    assert.equal(resolvePatientPhone({}, { contactDefaults: { phone: "9876543210" } }).digits, "919876543210");
    assert.equal(resolvePatientPhone({ patientPhone: "" }, report).digits, "919876543210", "empty booking falls back");
    assert.equal(resolvePatientPhone(null, undefined, {}).raw, "");
    const bad = resolvePatientPhone({ patientPhone: "12345" });
    assert.equal(bad.valid, false); assert.equal(bad.raw, "12345");
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);

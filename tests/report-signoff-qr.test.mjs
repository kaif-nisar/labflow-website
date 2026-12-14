// Unit test: the report QR code follows reports.signOff, not the saved HTML.
//
//   node tests/report-signoff-qr.test.mjs
import assert from "node:assert/strict";
import * as cheerio from "cheerio";
import {
    applySignOffToPdfValues,
    applySignOffToReportMarkup,
    buildNotSignedOffPayload,
    buildReportQrLink,
    isEffectivelySignedOff,
    REPORT_NOT_SIGNED_OFF,
} from "../src/utils/reportSignOff.js";

const QR = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==";

// Format 1 header exactly as the report page saved it before the fix:
// captured while the QR block still carried the hidden "sign" class.
const savedFormat1Header = `<div class="report-details"><div class="report-details-innerDiv2">
<div class="format1left2"><span>Asha Rani</span></div>
<div class="sign click qr-div">
    <img id="qrimg" src="${QR}" style="display: block;" loading="eager" decoding="sync">
    <div class="branding"><strong class="poweredby">Powered By</strong><span class="occusoft">www.labflowlis.com</span></div>
</div></div></div>`;

const qrBlock = (html) => cheerio.load(html, null, false)(".qr-div");

let failures = 0;
async function check(name, fn) {
    try {
        await fn();
        console.log(`PASS  ${name}`);
    } catch (error) {
        failures += 1;
        console.error(`FAIL  ${name}\n${error.stack}`);
    }
}

await check("signed-off report: hidden QR block in the saved header is shown", async () => {
    const out = await applySignOffToReportMarkup(savedFormat1Header, { signedOff: true });
    const block = qrBlock(out);
    assert.equal(block.length, 1);
    assert.equal(block.hasClass("sign"), false, "sign class must be removed");
    assert.equal(block.hasClass("qr-div") && block.hasClass("click"), true);
    assert.ok(!/display\s*:\s*none/i.test(block.attr("style") || ""));
    assert.equal(block.find("#qrimg").attr("src"), QR, "saved QR image is kept");
    assert.ok(out.includes("Asha Rani"), "rest of the header is untouched");
});

await check("not signed off: QR block is hidden even if the saved copy shows it", async () => {
    const shown = savedFormat1Header.replace("sign click qr-div", "click qr-div");
    const out = await applySignOffToReportMarkup(shown, { signedOff: false });
    const block = qrBlock(out);
    assert.equal(block.hasClass("sign"), true);
    assert.match(block.attr("style") || "", /display:\s*none !important/);
});

await check("signed off with no QR image saved: the server QR is filled in", async () => {
    const noQr = savedFormat1Header.replace(`src="${QR}" style="display: block;"`, `src="" style="display:none;"`);
    let calls = 0;
    const out = await applySignOffToReportMarkup(noQr, {
        signedOff: true,
        getQrDataUrl: async () => { calls += 1; return QR; },
    });
    const img = qrBlock(out).find("#qrimg");
    assert.equal(img.attr("src"), QR);
    assert.match(img.attr("style") || "", /display: block/);
    assert.equal(calls, 1);
});

await check("placeholder QR image (old formats) is replaced by a real QR", async () => {
    const footer = `<div class="signed-off-div"><div class="signed-off-div2"><div class="sign click qr-div format3qrdiv"><img id="qrimg" src="/images/scaner.png" width="100" height="100"></div></div></div>`;
    const out = await applySignOffToReportMarkup(footer, { signedOff: true, getQrDataUrl: async () => QR });
    assert.equal(qrBlock(out).find("#qrimg").attr("src"), QR);
    assert.equal(qrBlock(out).hasClass("sign"), false);
});

await check("markup without a .qr-div is returned byte for byte", async () => {
    const format5 = `<div class="oh5-qr-block" id="qrBlock"><img id="qrimg" class="oh5-qr-img" src="${QR}"></div>`;
    assert.equal(await applySignOffToReportMarkup(format5, { signedOff: false }), format5);
    assert.equal(await applySignOffToReportMarkup("", { signedOff: true }), "");
    assert.equal(await applySignOffToReportMarkup(undefined, { signedOff: true }), "");
});

await check("1-layer labs always count as signed off", async () => {
    assert.equal(isEffectivelySignedOff({ signOff: false }, "1layer"), true);
    assert.equal(isEffectivelySignedOff({ signOff: false }, "3layer"), false);
    assert.equal(isEffectivelySignedOff({ signOff: true }, "3layer"), true);
    assert.equal(isEffectivelySignedOff(null, "2layer"), false);
});

await check("all saved parts are corrected and the QR is generated only once", async () => {
    const values = {
        header: savedFormat1Header.replace(`src="${QR}"`, 'src=""'),
        footer: `<div class="signed-off-div"><div class="sign click qr-div"><img id="qrimg" src=""></div></div>`,
        htmlContent: "<div class=\"container2\"><table></table></div>",
    };
    const reportDoc = { _id: "665f00000000000000000001", tenantId: "665f00000000000000000002", signOff: true };
    await applySignOffToPdfValues(values, { reportDoc, modelType: "3layer", origin: "https://lab.example.test" });
    for (const part of ["header", "footer"]) {
        const src = qrBlock(values[part]).find("#qrimg").attr("src");
        assert.match(src, /^data:image\/png;base64,/, `${part} QR`);
    }
    assert.equal(values.htmlContent, "<div class=\"container2\"><table></table></div>");
});

await check("QR link is the public download page of this report", async () => {
    assert.equal(
        buildReportQrLink({ origin: "https://lab.example.test/", reportId: "R1", tenantId: { _id: "T1" } }),
        "https://lab.example.test/pages/pages/download_reports.html?value=R1&id=T1"
    );
});

await check("refusal names the reports that still need sign off", async () => {
    const one = buildNotSignedOffPayload([{ bookingId: "B-101" }]);
    assert.equal(one.code, REPORT_NOT_SIGNED_OFF);
    assert.match(one.message, /B-101 is not signed off/);
    const many = buildNotSignedOffPayload([{ bookingId: "B-1" }, { bookingId: "B-2" }]);
    assert.deepEqual(many.bookingIds, ["B-1", "B-2"]);
    assert.match(many.message, /B-1, B-2/);
});

if (failures) {
    console.error(`\n${failures} check(s) failed`);
    process.exit(1);
}
console.log("\nAll report sign-off QR checks passed");

// Unit tests for public/js/radiologyCalc.mjs against published reference values.
// Run: node tests/radiology-calc.test.mjs
import assert from "node:assert/strict";
import {
    gaFromCrl, gaFromParameter, compositeGa, efwHadlock, efwCentile, splitGestation,
    datesFromLmp, eddFromScan, ellipsoidVolume, computeMeasurements, computeObstetric,
    scoreTirads, scoringImpression, mcaPsvMom, normalCdf, findFetalSexTerms, flagRange,
} from "../public/js/radiologyCalc.mjs";

let passed = 0;
const test = (name, fn) => {
    try { fn(); passed += 1; console.log(`  ok  ${name}`); }
    catch (e) { console.error(`  FAIL ${name}\n       ${e.message}`); process.exitCode = 1; }
};
const near = (actual, expected, tol, msg) =>
    assert.ok(Math.abs(actual - expected) <= tol, `${msg || ""} expected ${expected} +/- ${tol}, got ${actual}`);

console.log("radiologyCalc");

test("CRL -> GA (Robinson 1975): exact formula", () => {
    near(gaFromCrl(45), 8.052 * Math.sqrt(45) + 23.73, 1e-9);
});
test("CRL 45 mm ~ 11+0..11+2 and 84 mm ~ 13+6..14+0 (FMF NT window)", () => {
    const a = splitGestation(gaFromCrl(45));
    assert.equal(a.weeks, 11); assert.ok(a.days <= 2, a.label);
    const b = splitGestation(gaFromCrl(84));
    assert.ok((b.weeks === 13 && b.days === 6) || (b.weeks === 14 && b.days === 0), b.label);
});
test("Hadlock 1984 single parameters (table values)", () => {
    near(gaFromParameter("bpd", 50) / 7, 21.14, 0.05, "BPD 5.0 cm");
    near(gaFromParameter("fl", 50) / 7, 26.90, 0.05, "FL 5.0 cm");
    near(gaFromParameter("ac", 300) / 7, 33.97, 0.05, "AC 30 cm");
});
test("Hadlock composite agrees with single parameters at ~20 w and term", () => {
    const mid = compositeGa({ bpd: 46, hc: 172, ac: 146, fl: 33 });
    near(mid.days / 7, 19.8, 0.2, "20 weeks");
    const term = compositeGa({ bpd: 93, hc: 335, ac: 340, fl: 73 });
    near(term.days / 7, 37.5, 0.2, "term");
    assert.match(term.method, /BPD, HC, AC, FL/);
});
test("EFW Hadlock 4 ~ 330 g at 20 w and ~3.3 kg near term", () => {
    near(efwHadlock({ bpd: 46, hc: 172, ac: 146, fl: 33 }).grams, 330, 15);
    const t = efwHadlock({ bpd: 93, hc: 335, ac: 340, fl: 73 });
    near(t.grams, 3316, 40); assert.match(t.formula, /Hadlock 4/);
    assert.match(efwHadlock({ ac: 340, fl: 73 }).formula, /Hadlock 1/);
    assert.equal(efwHadlock({ bpd: 93 }), null);
});
test("EFW centile vs Hadlock 1991 standard (50th: 1559 g at 30 w, 3619 g at 40 w)", () => {
    near(efwCentile(1559, 30 * 7).centile, 50, 1);
    near(efwCentile(3619, 40 * 7).centile, 50, 1);
    assert.ok(efwCentile(1200, 30 * 7).centile < 10);
    assert.equal(efwCentile(1500, 5 * 7), null, "outside 10-42 weeks");
});
test("normal CDF", () => {
    near(normalCdf(0), 0.5, 1e-7); near(normalCdf(1.959964), 0.975, 1e-6); near(normalCdf(-1.644854), 0.05, 1e-6);
});
test("Naegele EDD + GA by LMP, EDD by scan", () => {
    const d = datesFromLmp("2026-01-01", "2026-03-12");
    assert.equal(d.edd, "2026-10-08"); assert.equal(d.gaDays, 70);
    assert.equal(eddFromScan("2026-03-12", 70), "2026-10-08");
    assert.equal(datesFromLmp("", "2026-03-12"), null);
});
test("ellipsoid volume (cm and mm inputs)", () => {
    near(ellipsoidVolume(4, 3, 3.5), 21.84, 1e-9);
    near(ellipsoidVolume(40, 30, 35, { unit: "mm" }), 21.84, 1e-9);
    assert.equal(ellipsoidVolume(4, 0, 3), null);
});
test("template measurements: prostate volume, AFI sum, ratio", () => {
    const defs = [
        { key: "l", unit: "cm" }, { key: "w", unit: "cm" }, { key: "h", unit: "cm" },
        { key: "vol", unit: "mL", calc: { type: "ellipsoid", inputs: ["l", "w", "h"], coef: 0.52 } },
        { key: "s", unit: "cm", calc: { type: "sum", inputs: ["l", "w"] } },
        { key: "r", calc: { type: "ratio", inputs: ["l", "w"] } },
    ];
    assert.deepEqual(computeMeasurements(defs, { l: 4, w: 3, h: 3.5 }), { vol: 21.8, s: 7, r: 1.33 });
    assert.deepEqual(computeMeasurements(defs, { l: 4 }), { s: 4 });
});
test("range flag", () => {
    assert.equal(flagRange(16, null, 15), "high"); assert.equal(flagRange(15, null, 15), "");
    assert.equal(flagRange(8, 9, 12), "low"); assert.equal(flagRange("", 9, 12), "");
});
test("obstetric block: AFI, CPR, MCA PSV MoM, per-fetus GA/EFW/EDD", () => {
    const r = computeObstetric({
        lmp: "2026-01-01", scanDate: "2026-07-30",
        fetuses: [{ bpd: 80, hc: 290, ac: 270, fl: 60, fhr: 142 }],
        afiQ1: 3, afiQ2: 4, afiQ3: 2.5, afiQ4: 3.5, uaPi: 1.0, mcaPi: 1.9, mcaPsv: 60,
    });
    assert.equal(r.afi, 13); assert.equal(r.afiFlag, "");
    assert.equal(r.cpr, 1.9); assert.equal(r.cprFlag, "");
    assert.equal(r.gaByLmp.label, "30w 0d"); assert.equal(r.eddByLmp, "2026-10-08");
    near(r.mcaPsvMom, 60 / Math.exp(2.31 + 0.046 * 30), 0.01);
    const f = r.fetuses[0];
    assert.ok(f.ga && f.efw > 1000 && f.efwCentile !== null && f.eddByScan, JSON.stringify(f));
    assert.equal(f.fhrFlag, "");
});
test("MCA PSV MoM: 60 cm/s at 30 w ~ 1.5 MoM", () => {
    near(mcaPsvMom(60, 210), 1.5, 0.01);
});
test("ACR TI-RADS points and levels", () => {
    const r = scoreTirads({ composition: "solid", echogenicity: "hypo", shape: "wider", margin: "smooth", foci: ["none"], sizeMm: 16 });
    assert.equal(r.points, 4); assert.equal(r.level, 4); assert.match(r.recommendation, /FNA recommended/);
    const r5 = scoreTirads({ composition: "solid", echogenicity: "veryhypo", shape: "taller", margin: "lobulated", foci: ["punctate"] });
    assert.equal(r5.points, 13); assert.equal(r5.level, 5);
    const r1 = scoreTirads({ composition: "spongiform", echogenicity: "anechoic", shape: "wider", margin: "smooth" });
    assert.equal(r1.level, 1); assert.match(r1.recommendation, /No FNA/);
    assert.equal(scoreTirads({ composition: "solid" }).complete, false);
    assert.match(scoringImpression("tirads", { composition: "solid", echogenicity: "hypo", shape: "wider", margin: "smooth", sizeMm: 16, location: "Right lobe" }), /TR4/);
    assert.match(scoringImpression("birads", { category: "3" }), /Probably benign/);
});
test("PCPNDT guard finds fetal-sex wording, ignores routine text", () => {
    assert.ok(findFetalSexTerms("<p>Single live <b>female fetus</b> seen.</p>").length > 0);
    assert.ok(findFetalSexTerms("It is a boy").length > 0);
    assert.ok(findFetalSexTerms("Fetal genitalia not commented upon").length > 0);
    assert.deepEqual(findFetalSexTerms("Single live intrauterine fetus. Correlate with serum beta hCG."), []);
    assert.deepEqual(findFetalSexTerms("Placenta is posterior, grade II. Liquor adequate."), []);
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);

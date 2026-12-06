// Unit tests for the data retention rules (no database needed).
// Run: node tests/data-retention-policy.test.mjs
import assert from "node:assert/strict";
import mongoose from "mongoose";

import {
  CANCELLED_STATUSES,
  CANCELLED_STATUS_VARIANTS,
  CATEGORY,
  DAY_MS,
  RETENTION_POLICY,
  bookingReferenceDate,
  candidateCutoff,
  classifyBooking,
  isCancelledStatus,
  isWidalName,
  keepUntilFor,
  objectIdTime,
  shiftMonthsUTC,
} from "../src/utils/dataRetention/policy.js";
import { CatalogResolver } from "../src/utils/dataRetention/catalog.js";
import { buildEvidence } from "../src/utils/dataRetention/evidence.js";
import { SCOPE_KEYS, normalizeScope, relatedTargets } from "../src/utils/dataRetention/collections.js";
import { CANCELLED_STATUS_VALUES } from "../src/utils/bookingStatus.js";

const results = [];
const check = async (name, fn) => {
  try {
    await fn();
    results.push(`PASS  ${name}`);
  } catch (error) {
    results.push(`FAIL  ${name} -> ${error.stack || error.message}`);
    process.exitCode = 1;
  }
};

const { ObjectId } = mongoose.Types;
const NOW = new Date("2026-12-06T10:00:00.000Z");
const iso = (d) => d.toISOString();
const daysAgo = (n, from = NOW) => new Date(from.getTime() - n * DAY_MS);
const monthsAgo = (m, extraDays = 0) => new Date(shiftMonthsUTC(NOW, -m).getTime() - extraDays * DAY_MS);
// a booking whose _id time matches its createdAt (like real data)
const booking = (createdAt, extra = {}) => ({
  _id: ObjectId.createFromTime(Math.floor(createdAt.getTime() / 1000)),
  createdAt,
  status: "pending",
  ...extra,
});
const documented = (name, extra = {}) => ({ id: new ObjectId().toHexString(), name, isWidal: isWidalName(name), source: "catalog", ...extra });

/* ------------------------------------------------------------ calendar math */

await check("shiftMonthsUTC clamps to the last day of shorter months", () => {
  assert.equal(iso(shiftMonthsUTC(new Date("2026-03-31T08:30:00Z"), -1)), "2026-02-28T08:30:00.000Z");
  assert.equal(iso(shiftMonthsUTC(new Date("2024-03-31T00:00:00Z"), -1)), "2024-02-29T00:00:00.000Z");
  assert.equal(iso(shiftMonthsUTC(new Date("2025-12-31T23:59:59Z"), 2)), "2026-02-28T23:59:59.000Z");
  assert.equal(iso(shiftMonthsUTC(new Date("2026-01-15T12:00:00Z"), -2)), "2025-11-15T12:00:00.000Z");
  assert.equal(iso(shiftMonthsUTC(new Date("2026-05-31T00:00:00Z"), -12)), "2025-05-31T00:00:00.000Z");
  assert.equal(shiftMonthsUTC("not a date", 1), null);
});

await check("candidate cutoffs are 2 / 12 calendar months back plus one safety day", () => {
  assert.equal(iso(candidateCutoff(CATEGORY.NORMAL, NOW)), "2026-10-07T10:00:00.000Z");
  assert.equal(iso(candidateCutoff(CATEGORY.DOCUMENTED, NOW)), "2025-12-07T10:00:00.000Z");
  assert.equal(iso(candidateCutoff(CATEGORY.CANCELLED, NOW)), "2026-10-07T10:00:00.000Z");
});

await check("keepUntil = creation + retention months + 1 day", () => {
  const created = new Date("2026-01-31T05:00:00Z");
  assert.equal(iso(keepUntilFor(created, CATEGORY.NORMAL)), "2026-04-01T05:00:00.000Z");
  assert.equal(iso(keepUntilFor(created, CATEGORY.WIDAL)), "2026-04-01T05:00:00.000Z");
  assert.equal(iso(keepUntilFor(created, CATEGORY.DOCUMENTED)), "2027-02-01T05:00:00.000Z");
  assert.equal(iso(keepUntilFor(created, CATEGORY.UNCERTAIN)), "2027-02-01T05:00:00.000Z");
  assert.throws(() => keepUntilFor(created, "whatever"));
});

await check("retention periods are the agreed ones (2 / 2 / 2 / 12 / 12 months)", () => {
  assert.deepEqual({ ...RETENTION_POLICY.months }, { normal: 2, widal: 2, cancelled: 2, documented: 12, uncertain: 12 });
  assert.ok(Object.isFrozen(RETENTION_POLICY) && Object.isFrozen(RETENTION_POLICY.months));
});

await check("age is measured from the NEWER of createdAt and the ObjectId time", () => {
  const recentId = ObjectId.createFromTime(Math.floor(daysAgo(10).getTime() / 1000));
  const ref = bookingReferenceDate({ _id: recentId, createdAt: daysAgo(800) });
  assert.equal(Math.round((NOW - ref) / DAY_MS), 10);
  assert.equal(objectIdTime(recentId.toHexString()), recentId.getTimestamp().getTime());
  assert.equal(objectIdTime("bad"), null);
});

/* ------------------------------------------------------------------ normal */

await check("normal booking: kept up to 2 months + 1 day, deleted after", () => {
  const exactly2 = classifyBooking(booking(monthsAgo(2)), {}, NOW);
  assert.equal(exactly2.category, CATEGORY.NORMAL);
  assert.equal(exactly2.eligible, false);
  assert.equal(exactly2.hold, "age");
  const plusHalfDay = classifyBooking(booking(new Date(monthsAgo(2).getTime() - DAY_MS / 2)), {}, NOW);
  assert.equal(plusHalfDay.eligible, false, "inside the safety day");
  const old = classifyBooking(booking(monthsAgo(2, 2)), {}, NOW);
  assert.equal(old.category, CATEGORY.NORMAL);
  assert.equal(old.eligible, true);
  assert.equal(old.hold, null);
  assert.equal(classifyBooking(booking(daysAgo(30)), {}, NOW).eligible, false);
});

await check("a forged old createdAt does not make a young booking deletable", () => {
  const young = { _id: ObjectId.createFromTime(Math.floor(daysAgo(5).getTime() / 1000)), createdAt: daysAgo(900), status: "pending" };
  const decision = classifyBooking(young, {}, NOW);
  assert.equal(decision.eligible, false);
  assert.equal(decision.ageDays, 5);
});

await check("booking without any valid date is never deleted", () => {
  const decision = classifyBooking({ _id: "not-an-object-id", createdAt: "garbage", status: "pending" }, {}, NOW);
  assert.equal(decision.eligible, false);
  assert.equal(decision.hold, "noDate");
  assert.equal(decision.category, CATEGORY.UNCERTAIN);
});

/* ------------------------------------------------------------- documented */

await check("documented (non-WIDAL) booking is protected for 12 months", () => {
  const evidence = { documentedTests: [documented("HISTOPATHOLOGY")] };
  const at11 = classifyBooking(booking(monthsAgo(11, 20)), evidence, NOW);
  assert.equal(at11.category, CATEGORY.DOCUMENTED);
  assert.equal(at11.eligible, false);
  const at12 = classifyBooking(booking(monthsAgo(12)), evidence, NOW);
  assert.equal(at12.eligible, false, "exactly 12 months is still inside the safety day");
  const after = classifyBooking(booking(monthsAgo(12, 2)), evidence, NOW);
  assert.equal(after.category, CATEGORY.DOCUMENTED);
  assert.equal(after.eligible, true);
});

await check("WIDAL-only documented booking follows the 2 month rule", () => {
  const evidence = { documentedTests: [documented("WIDAL TEST"), documented("Widal (Slide method)")] };
  const decision = classifyBooking(booking(monthsAgo(2, 3)), evidence, NOW);
  assert.equal(decision.category, CATEGORY.WIDAL);
  assert.equal(decision.eligible, true);
});

await check("WIDAL plus any other documented test => protected 12 months", () => {
  const evidence = { documentedTests: [documented("WIDAL"), documented("CULTURE & SENSITIVITY")] };
  const decision = classifyBooking(booking(monthsAgo(6)), evidence, NOW);
  assert.equal(decision.category, CATEGORY.DOCUMENTED);
  assert.equal(decision.eligible, false);
  assert.match(decision.reason, /CULTURE/);
});

await check("unidentifiable documented results or missing catalog items => uncertain, 12 months", () => {
  const unknown = classifyBooking(booking(monthsAgo(5)), { unknownDocumented: [{ source: "report", detail: "1 row" }] }, NOW);
  assert.equal(unknown.category, CATEGORY.UNCERTAIN);
  assert.equal(unknown.eligible, false);
  const unresolved = classifyBooking(booking(monthsAgo(5)), { unresolvedItems: [{ type: "test", id: "x", name: "Deleted test" }] }, NOW);
  assert.equal(unresolved.category, CATEGORY.UNCERTAIN);
  assert.equal(unresolved.eligible, false);
  const widalPlusUnknown = classifyBooking(booking(monthsAgo(5)), { documentedTests: [documented("WIDAL")], unknownDocumented: [{ source: "result" }] }, NOW);
  assert.equal(widalPlusUnknown.category, CATEGORY.UNCERTAIN, "WIDAL does not lower protection of an unknown row");
  assert.equal(classifyBooking(booking(monthsAgo(12, 2)), { unresolvedItems: [{ name: "x" }] }, NOW).eligible, true);
});

await check("evidence that failed to load keeps the booking whatever its age", () => {
  const decision = classifyBooking(booking(monthsAgo(40)), { error: "timeout" }, NOW);
  assert.equal(decision.eligible, false);
  assert.equal(decision.hold, "evidenceError");
});

/* -------------------------------------------------------------- cancelled */

await check("cancelled: deleted after 2 months even when documented", () => {
  const evidence = { documentedTests: [documented("HISTOPATHOLOGY")] };
  const decision = classifyBooking(booking(monthsAgo(2, 2), { status: "cancelled", cancellation: { purgeAt: daysAgo(20) } }), evidence, NOW);
  assert.equal(decision.category, CATEGORY.CANCELLED);
  assert.equal(decision.eligible, true);
});

await check("cancelled: younger than 2 months, open restore window or active lock => kept", () => {
  const young = classifyBooking(booking(daysAgo(40), { status: "cancelled" }), {}, NOW);
  assert.equal(young.eligible, false);
  assert.equal(young.hold, "age");
  const window = classifyBooking(booking(monthsAgo(3), { status: "cancelled", cancellation: { purgeAt: new Date(NOW.getTime() + DAY_MS) } }), {}, NOW);
  assert.equal(window.eligible, false);
  assert.equal(window.hold, "restoreWindow");
  const locked = classifyBooking(booking(monthsAgo(3), { status: "cancelled", cancellation: { lockedAt: new Date(NOW.getTime() - 2 * 60 * 1000) } }), {}, NOW);
  assert.equal(locked.eligible, false);
  assert.equal(locked.hold, "locked");
  const staleLock = classifyBooking(booking(monthsAgo(3), { status: "cancelled", cancellation: { lockedAt: new Date(NOW.getTime() - 30 * 60 * 1000) } }), {}, NOW);
  assert.equal(staleLock.eligible, true);
});

await check("cancelled status spellings (old capitalised records too)", () => {
  CANCELLED_STATUS_VARIANTS.forEach((status) => assert.equal(isCancelledStatus(status), true, status));
  assert.equal(isCancelledStatus(" Cancelled "), true);
  ["pending", "completed", "On Hold", "", null, undefined, "cancel"].forEach((status) => assert.equal(isCancelledStatus(status), false, String(status)));
  const legacy = classifyBooking(booking(monthsAgo(3), { status: "Cancelled" }), { documentedTests: [documented("BIOPSY")] }, NOW);
  assert.equal(legacy.category, CATEGORY.CANCELLED);
  assert.equal(legacy.eligible, true);
});

await check("CANCELLED_STATUSES stays in sync with bookingStatus.js", () => {
  assert.deepEqual([...CANCELLED_STATUSES].sort(), [...CANCELLED_STATUS_VALUES].sort());
});

/* ------------------------------------------------------------------ WIDAL */

await check("WIDAL name matcher", () => {
  ["WIDAL", "widal test", "Widal (Slide)", "S.TYPHI - WIDAL", "WIDAL-TUBE"].forEach((n) => assert.equal(isWidalName(n), true, n));
  ["TYPHIDOT", "Antiwidal", "WIDALX", "", null].forEach((n) => assert.equal(isWidalName(n), false, String(n)));
  assert.equal(isWidalName("CBC", "WIDAL"), true, "short name counts too");
});

/* ---------------------------------------------------------------- catalog */

function fakeDb(collections) {
  const matches = (doc, filter) => Object.entries(filter).every(([key, cond]) => {
    const value = doc[key];
    if (cond && typeof cond === "object" && Array.isArray(cond.$in)) return cond.$in.some((c) => String(c) === String(value));
    return String(value) === String(cond);
  });
  return {
    queries: 0,
    collection(name) {
      const db = this;
      return {
        find(filter) {
          db.queries += 1;
          return { toArray: async () => (collections[name] || []).filter((doc) => matches(doc, filter)) };
        },
      };
    },
  };
}

const T1 = new ObjectId();
const oid = () => new ObjectId();
const tests = {
  cbc: { _id: oid(), tenantId: T1, Name: "CBC", Short_name: "CBC", isDocumentedTest: false },
  biopsy: { _id: oid(), tenantId: T1, Name: "HISTOPATHOLOGY", Short_name: "HPE", isDocumentedTest: true },
  widal: { _id: oid(), tenantId: T1, Name: "WIDAL TEST", Short_name: "WIDAL", isDocumentedTest: true },
  lft: { _id: oid(), tenantId: T1, Name: "LIVER FUNCTION TEST", Short_name: "LFT", isDocumentedTest: "false" },
  renamed: { _id: oid(), tenantId: T1, Name: "THYROID PROFILE (NEW NAME)", Short_name: "TFT", isDocumentedTest: false },
};
const panels = {
  fever: { _id: oid(), tenantId: T1, name: "FEVER PANEL", testsId: [tests.cbc._id, tests.widal._id], tests: ["CBC", "WIDAL TEST"] },
  surgical: { _id: oid(), tenantId: T1, name: "SURGICAL PANEL", testsId: [tests.cbc._id, tests.biopsy._id], tests: ["CBC", "HISTOPATHOLOGY"] },
  stale: { _id: oid(), tenantId: T1, name: "THYROID PANEL", testsId: [tests.renamed._id], tests: ["THYROID PROFILE"] },
  holey: { _id: oid(), tenantId: T1, name: "HOLEY PANEL", testsId: [tests.cbc._id, oid()], tests: ["CBC", "SOMETHING DELETED"] },
  widalHole: { _id: oid(), tenantId: T1, name: "TYPHOID PANEL", testsId: [tests.cbc._id, oid()], tests: ["CBC", "WIDAL SLIDE"] },
};
const packages = {
  health: { _id: oid(), tenantId: T1, packageName: "HEALTH PACKAGE", testIds: [tests.lft._id], pannelIds: [panels.fever._id], testname: ["LFT"], pannelname: ["FEVER PANEL"] },
};
const catalogDb = () => fakeDb({
  testschemas: Object.values(tests),
  pannels: Object.values(panels),
  packages: Object.values(packages),
});

async function resolve(bookingDoc, db = catalogDb()) {
  const catalog = new CatalogResolver(db);
  await catalog.loadTenantNames(bookingDoc.tenantId);
  await catalog.prefetchIds(CatalogResolver.idsForBookings([bookingDoc]));
  return { catalog, resolved: catalog.resolveBooking(bookingDoc) };
}
const item = (doc, itemType, itemName) => ({ itemId: doc ? doc._id : oid(), itemType, itemName });
const docTests = (resolved) => [...resolved.tests.values()].filter((t) => t.documented).map((t) => t.name).sort();

await check("catalog: documented test booked directly", async () => {
  const { resolved } = await resolve({ tenantId: T1, selectedItems: [item(tests.biopsy, "test", "HISTOPATHOLOGY"), item(tests.cbc, "test", "CBC")] });
  assert.deepEqual(docTests(resolved), ["HISTOPATHOLOGY"]);
  assert.equal(resolved.unresolved.length, 0);
});

await check("catalog: panel and package members are expanded down to tests", async () => {
  const { resolved: viaPanel } = await resolve({ tenantId: T1, selectedItems: [item(panels.surgical, "panel", "SURGICAL PANEL")] });
  assert.deepEqual(docTests(viaPanel), ["HISTOPATHOLOGY"]);
  const { resolved: viaPackage } = await resolve({ tenantId: T1, selectedItems: [item(packages.health, "package", "HEALTH PACKAGE")] });
  const widal = [...viaPackage.tests.values()].find((t) => t.name === "WIDAL TEST");
  assert.ok(widal && widal.documented && widal.isWidal, "WIDAL inside panel inside package found");
  assert.equal(viaPackage.unresolved.length, 0);
});

await check("catalog: renamed tests are still found by id (no false 'unresolved')", async () => {
  const { resolved } = await resolve({ tenantId: T1, selectedItems: [item(panels.stale, "panel", "THYROID PANEL")] });
  assert.equal(resolved.unresolved.length, 0);
  assert.ok(resolved.tests.has(String(tests.renamed._id)));
});

await check("catalog: a member deleted from the catalog makes the booking uncertain", async () => {
  const bookingDoc = { tenantId: T1, selectedItems: [item(panels.holey, "panel", "HOLEY PANEL")] };
  const { resolved } = await resolve(bookingDoc);
  assert.equal(resolved.unresolved.length, 1);
  assert.equal(resolved.unresolved[0].name, "SOMETHING DELETED");
  const decision = classifyBooking(booking(monthsAgo(3)), { documentedTests: [], unresolvedItems: resolved.unresolved }, NOW);
  assert.equal(decision.category, CATEGORY.UNCERTAIN);
  assert.equal(decision.eligible, false);
});

await check("catalog: a deleted member named WIDAL still counts as WIDAL (not unresolved)", async () => {
  const { resolved } = await resolve({ tenantId: T1, selectedItems: [item(panels.widalHole, "panel", "TYPHOID PANEL")] });
  assert.equal(resolved.unresolved.length, 0);
  assert.ok([...resolved.tests.values()].some((t) => t.isWidal && t.source === "name"));
});

await check("catalog: deleted id falls back to the booked name; unknown name => unresolved", async () => {
  const { resolved } = await resolve({ tenantId: T1, selectedItems: [{ itemId: oid(), itemType: "test", itemName: "HISTOPATHOLOGY" }] });
  assert.deepEqual(docTests(resolved), ["HISTOPATHOLOGY"]);
  const { resolved: lost } = await resolve({ tenantId: T1, selectedItems: [{ itemId: oid(), itemType: "test", itemName: "NO SUCH TEST" }] });
  assert.equal(lost.unresolved.length, 1);
});

await check("catalog: tableData rows (ids and comma separated names) are read too", async () => {
  const { resolved } = await resolve({
    tenantId: T1,
    tableData: [
      { testName: "CBC, HISTOPATHOLOGY", ids: [{ id: tests.cbc._id, collectionName: "testSchema" }, { id: tests.biopsy._id, collectionName: "testSchema" }] },
      { testName: "LFT, WIDAL", ids: [] },
    ],
  });
  assert.deepEqual(docTests(resolved), ["HISTOPATHOLOGY", "WIDAL TEST"]);
  assert.equal(resolved.unresolved.length, 0);
});

await check("catalog: isDocumentedTest stored as the string 'false' is not documented", async () => {
  const { resolved } = await resolve({ tenantId: T1, selectedItems: [item(tests.lft, "test", "LFT")] });
  assert.deepEqual(docTests(resolved), []);
});

/* --------------------------------------------------------------- evidence */

const raw = (over = {}) => ({ resultTestIds: new Set(), resultUnknown: 0, reports: [], reportIds: [], customizationFlag: false, ...over });

async function evidenceFor(bookingDoc, rawEntry) {
  const db = catalogDb();
  const catalog = new CatalogResolver(db);
  await catalog.loadTenantNames(bookingDoc.tenantId);
  await catalog.prefetchIds([...CatalogResolver.idsForBookings([bookingDoc]), ...rawEntry.resultTestIds]);
  return buildEvidence(bookingDoc, catalog, rawEntry);
}

await check("evidence: a documented result entry protects a booking whose catalog says otherwise", async () => {
  const bookingDoc = { tenantId: T1, selectedItems: [item(tests.cbc, "test", "CBC")] };
  const evidence = await evidenceFor(bookingDoc, raw({ resultTestIds: new Set([String(tests.biopsy._id)]) }));
  const decision = classifyBooking(booking(monthsAgo(4)), evidence, NOW);
  assert.equal(decision.category, CATEGORY.DOCUMENTED);
  assert.equal(decision.eligible, false);
});

await check("evidence: documented result of an unknown test => uncertain", async () => {
  const bookingDoc = { tenantId: T1, selectedItems: [item(tests.cbc, "test", "CBC")] };
  const evidence = await evidenceFor(bookingDoc, raw({ resultTestIds: new Set([new ObjectId().toHexString()]) }));
  assert.equal(classifyBooking(booking(monthsAgo(4)), evidence, NOW).category, CATEGORY.UNCERTAIN);
  const noId = await evidenceFor(bookingDoc, raw({ resultUnknown: 1 }));
  assert.equal(classifyBooking(booking(monthsAgo(4)), noId, NOW).category, CATEGORY.UNCERTAIN);
});

await check("evidence: documented report rows / PDF flag without a known test => uncertain", async () => {
  const bookingDoc = { tenantId: T1, selectedItems: [item(tests.cbc, "test", "CBC")] };
  const rows = await evidenceFor(bookingDoc, raw({ reports: [{ tenantId: T1, flagged: false, docRows: 1, names: ["CBC"] }] }));
  assert.equal(classifyBooking(booking(monthsAgo(4)), rows, NOW).category, CATEGORY.UNCERTAIN);
  const pdf = await evidenceFor(bookingDoc, raw({ customizationFlag: true }));
  assert.equal(classifyBooking(booking(monthsAgo(4)), pdf, NOW).category, CATEGORY.UNCERTAIN);
  const flagged = await evidenceFor(bookingDoc, raw({ reports: [{ tenantId: T1, flagged: true, docRows: 0, names: [] }] }));
  assert.equal(classifyBooking(booking(monthsAgo(4)), flagged, NOW).category, CATEGORY.UNCERTAIN);
});

await check("evidence: WIDAL-only booking with its documented report row stays WIDAL", async () => {
  const bookingDoc = { tenantId: T1, selectedItems: [item(tests.widal, "test", "WIDAL TEST"), item(tests.cbc, "test", "CBC")] };
  const evidence = await evidenceFor(bookingDoc, raw({
    resultTestIds: new Set([String(tests.widal._id)]),
    reports: [{ tenantId: T1, flagged: true, docRows: 1, names: ["CBC", "WIDAL TEST"] }],
    customizationFlag: true,
  }));
  const decision = classifyBooking(booking(monthsAgo(2, 3)), evidence, NOW);
  assert.equal(decision.category, CATEGORY.WIDAL);
  assert.equal(decision.eligible, true);
});

await check("evidence: report naming a documented test protects the booking", async () => {
  const bookingDoc = { tenantId: T1, selectedItems: [{ itemId: oid(), itemType: "test", itemName: "" }] };
  const evidence = await evidenceFor(bookingDoc, raw({ reports: [{ tenantId: T1, flagged: false, docRows: 0, names: ["HPE"] }] }));
  assert.ok(evidence.documentedTests.some((t) => t.name === "HISTOPATHOLOGY"));
  assert.equal(classifyBooking(booking(monthsAgo(4)), evidence, NOW).category, CATEGORY.DOCUMENTED);
});

/* ------------------------------------------------------------ collections */

await check("scope: 'bookings' means booking + every related collection", () => {
  assert.deepEqual(normalizeScope(["bookings"]), SCOPE_KEYS);
  assert.deepEqual(normalizeScope([]), SCOPE_KEYS, "empty selection defaults to the full cleanup");
  assert.deepEqual(normalizeScope(["pdf", "results", "nonsense"]), ["results", "pdf"]);
});

await check("delete targets are tenant-scoped and the booking document goes last", () => {
  const tenantId = new ObjectId();
  const bookings = [{ _id: new ObjectId(), bookingId: "B-1" }];
  const reportIds = [new ObjectId()];
  const targets = relatedTargets({ tenantId, bookings, reportIds }, normalizeScope(["bookings"]));
  assert.equal(targets[targets.length - 1].collection, "testbookings");
  const last = targets[targets.length - 1].filter;
  assert.equal(String(last.tenantId), String(tenantId));
  targets.filter((t) => !["bookedtestsvalues", "testbookings"].includes(t.collection)).forEach((t) => {
    const text = JSON.stringify(t.filter);
    assert.ok(text.includes(String(tenantId)) || text.includes("reportId"), `${t.collection} filter is tenant / report scoped`);
  });
  const partial = relatedTargets({ tenantId, bookings, reportIds }, normalizeScope(["pdf"]));
  assert.deepEqual(partial.map((t) => t.collection).sort(), ["customizations", "offline_reports"]);
});

console.log(results.join("\n"));
if (process.exitCode) {
  process.exit(process.exitCode);
}

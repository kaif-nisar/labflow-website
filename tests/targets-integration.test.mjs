// Integration test: monthly targets (Targets page API, booking roll-up,
// set / remove rules) against a THROWAWAY local MongoDB.
//
// The test DROPS its database. It refuses to run unless TARGETS_TEST_URI
// points at localhost / 127.0.0.1 and the database name contains "targets_test":
//
//   mongod --port 27995 --dbpath <empty dir>
//   TARGETS_TEST_URI="mongodb://127.0.0.1:27995/labflow_targets_test" \
//     node tests/targets-integration.test.mjs
import assert from "node:assert/strict";

const URI = process.env.TARGETS_TEST_URI || "";
let parsed = null;
try {
  parsed = new URL(URI);
} catch {
  parsed = null;
}
const dbName = parsed ? decodeURIComponent(parsed.pathname.replace(/^\//, "")) : "";
if (!parsed || parsed.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) || !/targets_test/i.test(dbName)) {
  console.log("SKIP  targets integration test - set TARGETS_TEST_URI to a LOCAL throwaway database whose name contains 'targets_test'");
  process.exit(0);
}

process.env.ACCESS_TOKEN_SECRET ||= "test-access-secret";
process.env.REFRESH_TOKEN_SECRET ||= "test-refresh-secret";

const { default: mongoose } = await import("mongoose");
const { Target } = await import("../src/models/target.model.js");
const targetApi = await import("../src/controllers/target.controller.js");

await mongoose.connect(URI);
await mongoose.connection.db.dropDatabase();
const db = mongoose.connection.db;
const { ObjectId } = mongoose.Types;
await Target.syncIndexes(); // the unique (account, month, lab) index the booking race relies on

/* ------------------------------------------------------------------ months */
const shift = (month, delta) => {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + delta, 1)).toISOString().slice(0, 7);
};
const NOW = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 7);
const PREV = shift(NOW, -1);
const NEXT = shift(NOW, 1);

/* -------------------------------------------------------------------- seed */
const T = new ObjectId();     // the lab (4-layer)
const TX = new ObjectId();    // another lab
const A = new ObjectId();     // admin
const AST = new ObjectId();   // admin's staff
const SF1 = new ObjectId();   // super franchisee (by admin)
const SF2 = new ObjectId();   // super franchisee (by admin)
const SF3 = new ObjectId();   // super franchisee created by the admin's staff (legacy row)
const FX = new ObjectId();    // franchisee whose creator was removed
const ST1 = new ObjectId();   // staff of SF1
const F1 = new ObjectId();    // franchisee (by SF1)
const F2 = new ObjectId();    // franchisee created by SF1's staff (legacy row)
const S1 = new ObjectId();    // sub franchisee (by F1)
const XF = new ObjectId();    // franchisee of the other lab

const lab = { _id: T, name: "City Lab", code: "TGT-CITY", modelType: "4layer" };
const otherLab = { _id: TX, name: "Other Lab", code: "TGT-OTHER", modelType: "4layer" };
await db.collection("tenants").insertMany([{ ...lab }, { ...otherLab }]);

const user = (id, name, role, tenantId, createdBy, extra = {}) => ({
  _id: id, username: name.toLowerCase().replace(/\s+/g, ""), email: `${String(id)}@example.test`, fullName: name, role, tenantId,
  createdBy, parentUser: createdBy, isActive: true, password: "$2a$10$abcdefghijklmnopqrstuv", ...extra,
});
await db.collection("users").insertMany([
  user(A, "City Admin", "admin", T, null),
  user(AST, "Desk", "staff", T, A, { parentRole: "admin" }),
  user(SF1, "Alpha Super", "superFranchisee", T, A),
  user(SF2, "Beta Super", "superFranchisee", T, A),
  user(SF3, "Gamma Super", "superFranchisee", T, AST),
  user(FX, "Orphan Centre", "franchisee", T, new ObjectId(), { isActive: false }),
  user(ST1, "Alpha Desk", "staff", T, SF1, { parentRole: "superFranchisee" }),
  user(F1, "Alpha One", "franchisee", T, SF1),
  user(F2, "Alpha Two", "franchisee", T, ST1),
  user(S1, "Alpha One Sub", "subFranchisee", T, F1),
  user(XF, "Other Centre", "franchisee", TX, new ObjectId()),
]);

/* ----------------------------------------------------------------- helpers */
const as = (id, role, extra = {}) => () => ({ _id: id, role, tenantId: id === XF ? otherLab : lab, ...extra });
const actors = {
  admin: as(A, "admin"),
  sf1: as(SF1, "superFranchisee"),
  sf2: as(SF2, "superFranchisee"),
  f1: as(F1, "franchisee"),
  sf1Staff: (canManagePayments) => as(ST1, "staff", {
    parentRole: "superFranchisee", parentUser: SF1,
    createdBy: { _id: SF1, role: "superFranchisee" }, permissions: { canManagePayments },
  })(),
  other: as(XF, "franchisee"),
};

function call(handler, { user, body = {}, query = {}, params = {} }) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, body: payload }); return this; },
    };
    const next = (error) => resolve({ status: error?.statusCode || 500, body: { message: error?.message } });
    Promise.resolve(handler({ user, body, query, params, headers: {}, cookies: {} }, res, next)).catch(next);
  });
}
const overview = (user, body) => call(targetApi.getTargetOverview, { user, body });
const assign = (user, body) => call(targetApi.assignTarget, { user, body });
const remove = (user, body) => call(targetApi.removeTarget, { user, body });
const sale = (franchiseeId, amount, month = NOW, tenantId = T) =>
  Target.recordSale({ tenantId, franchiseeId, month, amount, bookingId: new ObjectId(), fullName: "x", assignedBy: A });
const byName = (rows) => Object.fromEntries(rows.map((row) => [row.name, row]));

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

/* ------------------------------------------------------------- bookings */
await check("bookings: concurrent sales of one account are all counted", async () => {
  await Promise.all(Array.from({ length: 25 }, () => sale(S1, 40)));
  const rows = await Target.find({ franchiseeId: S1, month: NOW }).lean();
  assert.equal(rows.length, 1, "one row per account and month");
  assert.equal(rows[0].achieved, 1000);
  assert.equal(rows[0].history.length, 25);
  assert.equal(rows[0].amount, 0);
  assert.equal(rows[0].status, "pending", "sales without a target are not 'achieved'");
});

// The rest of this month's business: F1 500, SF1 200, F2 300, SF2 700; other lab 9999.
await sale(F1, 500);
await sale(SF1, 200);
await sale(F2, 300);
await sale(SF2, 700);
await sale(XF, 9999, NOW, TX);
// Last month (history): F1 had a 1,000 target and sold 400.
await db.collection("targets").insertOne({
  franchiseeId: F1, fullName: "Alpha One", assignedBy: SF1, month: PREV, amount: 1000, achieved: 400,
  tenantId: T, status: "pending", history: [], createdAt: new Date(), updatedAt: new Date(),
});

/* --------------------------------------------------------------- assign */
await check("assign: a month that already has sales gets the target, status and setter", async () => {
  const r = await assign(actors.admin(), { franchiseeId: String(SF1), month: NOW, amount: 2000, remarks: "Grow <network>" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const row = await Target.findOne({ franchiseeId: SF1, month: NOW }).lean();
  assert.equal(row.amount, 2000);
  assert.equal(row.achieved, 200, "own sales are kept");
  assert.equal(String(row.assignedBy), String(A), "the setter is the account that set the target");
});

await check("assign: past months are closed, up to 12 months ahead is open", async () => {
  const past = await assign(actors.sf1(), { franchiseeId: String(F1), month: PREV, amount: 5 });
  assert.equal(past.status, 400);
  const far = await assign(actors.sf1(), { franchiseeId: String(F1), month: shift(NOW, 13), amount: 5 });
  assert.equal(far.status, 400);
  const ahead = await assign(actors.sf1(), { franchiseeId: String(F1), month: shift(NOW, 12), amount: 5 });
  assert.equal(ahead.status, 201, JSON.stringify(ahead.body));
  const zero = await assign(actors.sf1(), { franchiseeId: String(F1), month: NOW, amount: 0 });
  assert.equal(zero.status, 400);
});

await check("assign: only inside your own network", async () => {
  const foreign = await assign(actors.sf2(), { franchiseeId: String(F1), month: NOW, amount: 10 });
  assert.equal(foreign.status, 403);
  const self = await assign(actors.sf1(), { franchiseeId: String(SF1), month: NOW, amount: 10 });
  assert.equal(self.status, 400);
});

/* ------------------------------------------------------------- overview */
await check("overview (lab): top level, network roll-up, legacy staff-created rows", async () => {
  const r = await overview(actors.admin(), {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const data = r.body.data;
  assert.equal(data.month, NOW);
  assert.equal(data.ownLevel, true);
  assert.equal(data.canEdit, true);
  assert.equal(data.focus, null);
  assert.deepEqual(data.rows.map((row) => row.name), ["Alpha Super", "Beta Super", "Gamma Super", "Orphan Centre"]);
  const rows = byName(data.rows);
  // SF1 = own 200 + F1 500 + F2 300 (created by SF1's staff) + S1 1000
  assert.equal(rows["Alpha Super"].achieved, 2000);
  assert.equal(rows["Alpha Super"].ownAchieved, 200);
  assert.equal(rows["Alpha Super"].accountsBelow, 2);
  assert.equal(rows["Alpha Super"].status, "met");
  assert.equal(rows["Alpha Super"].setBy, "City Admin");
  assert.equal(rows["Beta Super"].status, "none");
  assert.equal(rows["Orphan Centre"].isActive, false);
  assert.equal(data.summary.totalTarget, 2000);
  assert.equal(data.summary.achievedOnTarget, 2000);
  assert.equal(data.summary.totalBusiness, 2700, "other labs never count");
  assert.equal(data.summary.met, 1);
  assert.equal(data.summary.percent, 100);
});

await check("overview (lab): looking inside a super franchisee is read-only", async () => {
  const r = await overview(actors.admin(), { parentId: String(SF1) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const data = r.body.data;
  assert.deepEqual(data.rows.map((row) => row.name), ["Alpha One", "Alpha Two"]);
  assert.equal(data.ownLevel, false);
  assert.equal(data.canEdit, false);
  assert.deepEqual(data.trail.map((step) => step.name), ["Alpha Super"]);
  assert.equal(data.focus.name, "Alpha Super");
  assert.equal(byName(data.rows)["Alpha One"].achieved, 1500, "F1 500 + S1 1000");
});

await check("overview (super franchisee): own target on top, own accounts editable", async () => {
  const r = await overview(actors.sf1(), {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const data = r.body.data;
  assert.equal(data.focus.target, 2000);
  assert.equal(data.focus.achieved, 2000);
  // Called directly here; over HTTP xss-clean stores "<" as "&lt;" and the page decodes it.
  assert.equal(data.focus.remarks, "Grow <network>");
  assert.equal(data.canEdit, true);
  assert.deepEqual(data.rows.map((row) => row.name), ["Alpha One", "Alpha Two"]);
  assert.deepEqual(byName(data.rows)["Alpha One"].lastMonth, { month: PREV, target: 1000, achieved: 400 });

  const deeper = await overview(actors.sf1(), { parentId: String(F1) });
  assert.equal(deeper.status, 200);
  assert.equal(deeper.body.data.canEdit, false);
  assert.deepEqual(deeper.body.data.rows.map((row) => row.name), ["Alpha One Sub"]);
  assert.deepEqual(deeper.body.data.trail.map((step) => step.name), ["Alpha One"]);
});

await check("overview: nobody can look outside their own network", async () => {
  assert.equal((await overview(actors.sf2(), { parentId: String(F1) })).status, 403);
  assert.equal((await overview(actors.sf1(), { parentId: String(SF2) })).status, 403);
  assert.equal((await overview(actors.other(), { parentId: String(SF1) })).status, 403);
  assert.equal((await overview(actors.sf1(), { month: "13-2026" })).status, 400);
});

await check("overview: staff act for their account; editing needs the payments permission", async () => {
  const viewer = await overview(actors.sf1Staff(false), {});
  assert.equal(viewer.status, 200, JSON.stringify(viewer.body));
  assert.equal(viewer.body.data.canEdit, false);
  assert.equal(viewer.body.data.canChangeTargets, false);
  assert.equal(viewer.body.data.focus.name, "Alpha Super");
  const manager = await overview(actors.sf1Staff(true), {});
  assert.equal(manager.body.data.canEdit, true);
});

await check("overview: status follows the month and the pace", async () => {
  await assign(actors.sf1(), { franchiseeId: String(F1), month: NOW, amount: 1000000 });
  const now = byName((await overview(actors.sf1(), {})).body.data.rows)["Alpha One"];
  const istDay = new Date(Date.now() + 330 * 60 * 1000).getUTCDate();
  assert.equal(now.status, istDay === 1 ? "onTrack" : "behind");
  assert.equal(now.remaining, 1000000 - 1500);

  const last = (await overview(actors.sf1(), { month: PREV })).body.data;
  assert.equal(last.canEdit, false, "past months are read-only");
  assert.equal(byName(last.rows)["Alpha One"].status, "missed");
  assert.equal(byName(last.rows)["Alpha One"].percent, 40);

  await assign(actors.admin(), { franchiseeId: String(SF2), month: NEXT, amount: 5000 });
  const next = (await overview(actors.admin(), { month: NEXT })).body.data;
  assert.equal(next.canEdit, true);
  assert.equal(byName(next.rows)["Beta Super"].status, "upcoming");
});

/* --------------------------------------------------------------- remove */
await check("remove: target goes, bookings stay; an empty row is deleted", async () => {
  const kept = await remove(actors.sf1(), { franchiseeId: String(F1), month: NOW });
  assert.equal(kept.status, 200, JSON.stringify(kept.body));
  const row = await Target.findOne({ franchiseeId: F1, month: NOW }).lean();
  assert.equal(row.amount, 0);
  assert.equal(row.achieved, 500);

  const gone = await remove(actors.admin(), { franchiseeId: String(SF2), month: NEXT });
  assert.equal(gone.status, 200);
  assert.equal(await Target.countDocuments({ franchiseeId: SF2, month: NEXT }), 0);

  assert.equal((await remove(actors.sf1(), { franchiseeId: String(F1), month: NOW })).status, 404);
  assert.equal((await remove(actors.sf1(), { franchiseeId: String(F1), month: PREV })).status, 400);
  assert.equal((await remove(actors.sf2(), { franchiseeId: String(F1), month: shift(NOW, 12) })).status, 403);
});

/* ------------------------------------------------------------ dashboard */
await check("dashboard: this month's own target with the network's business", async () => {
  const r = await call(targetApi.getCurrentMonthTarget, { user: actors.sf1() });
  assert.equal(r.status, 200);
  assert.equal(r.body.data.amount, 2000);
  assert.equal(r.body.data.achieved, 2000);
  assert.equal(r.body.data.ownAchieved, 200);
  assert.equal(r.body.data.status, "achieved");
  const none = await call(targetApi.getCurrentMonthTarget, { user: actors.sf2() });
  assert.equal(none.body.data.amount, 0);
  assert.equal(none.body.data.achieved, 700);
  assert.equal(none.body.data.status, "pending");
});

await mongoose.connection.db.dropDatabase();
await mongoose.disconnect();
if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll target checks passed");

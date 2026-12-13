// Integration test: Super Admin "User management" API against a THROWAWAY local MongoDB.
//
// The test DROPS its database. It refuses to run unless USER_ADMIN_TEST_URI
// points at localhost / 127.0.0.1 and the database name contains "useradmin_test":
//
//   mongod --port 27993 --dbpath <empty dir>
//   USER_ADMIN_TEST_URI="mongodb://127.0.0.1:27993/labflow_useradmin_test" \
//     node tests/user-admin-integration.test.mjs
import assert from "node:assert/strict";

const URI = process.env.USER_ADMIN_TEST_URI || "";
let parsed = null;
try {
  parsed = new URL(URI);
} catch {
  parsed = null;
}
const dbName = parsed ? decodeURIComponent(parsed.pathname.replace(/^\//, "")) : "";
if (!parsed || parsed.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) || !/useradmin_test/i.test(dbName)) {
  console.log("SKIP  user management integration test - set USER_ADMIN_TEST_URI to a LOCAL throwaway database whose name contains 'useradmin_test'");
  process.exit(0);
}

const { default: mongoose } = await import("mongoose");
const { default: bcrypt } = await import("bcryptjs");
const { User } = await import("../src/models/user.model.js");
const { Tenant } = await import("../src/models/tenant.model.js");
const { SuperAdmin } = await import("../src/models/superAdmin.model.js");
const { UserAdminAudit } = await import("../src/models/userAdminAudit.model.js");
const api = await import("../src/controllers/userAdmin.controller.js");

await mongoose.connect(URI);
await mongoose.connection.db.dropDatabase();
await Promise.all([User.init(), Tenant.init(), UserAdminAudit.init()]);
const db = mongoose.connection.db;
const { ObjectId } = mongoose.Types;
const DAY = 86400000;
const now = Date.now();

/* ------------------------------------------------------------------ seed */
const owner = await SuperAdmin.create({ username: "owner", email: "owner@example.test", fullName: "Owner", password: "Owner#123", phoneNo: "0000000000", role: "superAdmin" });
const staffAdmin = { _id: new ObjectId(), role: "staff", fullName: "SA Staff", permissions: { canManageUsers: true, canManagePayments: false } };

const T1 = new ObjectId();
const T2 = new ObjectId();
const A1 = new ObjectId();
const A2 = new ObjectId();
const F1 = new ObjectId();
const S1 = new ObjectId();
const L1 = new ObjectId();
const sub = (days) => ({ plan: "monthly", planLayer: "2layer", amount: 700, durationDays: 30, startDate: new Date(now - 10 * DAY), endDate: new Date(now + days * DAY), isActive: true, gracePeriod: { isEnabled: false, graceUntil: null } });
await db.collection("tenants").insertMany([
  { _id: T1, name: "City Diagnostics", code: "CITY", modelType: "2layer", status: "active", adminDetails: { userId: A1, username: "city-admin", email: "city@example.test" }, subscriptionPlan: { planType: "monthly", endDate: new Date(now + 20 * DAY), price: 700, isActive: true } },
  { _id: T2, name: "Hill Pathology", code: "HILL", modelType: "1layer", status: "active", adminDetails: { userId: A2, username: "hill-admin", email: "hill@example.test" }, subscriptionPlan: { planType: "monthly", endDate: new Date(now - 2 * DAY), price: 500, isActive: true } },
]);
const hash = await bcrypt.hash("OldPass#1", 10);
const session = (mins) => ({ session_token: `tok${mins}`, device_fingerprint: "fp", ip_address: "10.0.0.1", user_agent: "Chrome", last_activity_at: new Date(now - mins * 60000), expires_at: new Date(now + DAY) });
await db.collection("users").insertMany([
  { _id: A1, username: "city-admin", email: "city@example.test", fullName: "rahul verma", role: "admin", tenantId: T1, password: hash, phoneNo: 9876543210, city: "Delhi", isActive: true, subscription: sub(20), bookingWallet: 100, commissionWallet: 0, active_sessions: [session(3), session(400)], refreshToken: "rt", refreshTokenHashes: ["h1"], createdUsers: [F1], lastLogin: new Date(now - 3600000), createdAt: new Date(now - 300 * DAY), activities: [{ activityType: "login", timestamp: new Date() }], referral: { referralCode: "CITYADMINX" } },
  { _id: F1, username: "fr-one", email: "fr1@example.test", fullName: "franchise one", role: "franchisee", parentRole: "admin", tenantId: T1, parentUser: A1, createdBy: A1, password: hash, phoneNo: 9123456789, city: "Noida", isActive: true, subscription: sub(5), createdUsers: [S1], createdAt: new Date(now - 100 * DAY) },
  { _id: S1, username: "front-desk", email: "fd@example.test", fullName: "front desk", role: "staff", parentRole: "franchisee", tenantId: T1, parentUser: F1, createdBy: F1, password: hash, isActive: true, subscription: sub(-40), createdAt: new Date(now - 50 * DAY), referral: { referralCode: "FRONTDESKX" } },
  { _id: L1, username: "legacy", email: "legacy@example.test", fullName: "old staff", role: "staff", tenantId: T1, password: hash, isActive: false, createdAt: new Date(now - 900 * DAY) },
  { _id: A2, username: "hill-admin", email: "hill@example.test", fullName: "hill owner", role: "admin", tenantId: T2, password: hash, isActive: true, subscription: sub(-2), bookingWallet: 0, createdAt: new Date(now - 30 * DAY) },
]);
await db.collection("testbookings").insertMany([
  { tenantId: T1, createdBy: S1, bookingId: "B1" },
  { tenantId: T1, createdBy: S1, bookingId: "B2" },
  { tenantId: T2, createdBy: A2, bookingId: "B3" },
]);

/* -------------------------------------------------------------- helpers */
function call(handler, { body = {}, query = {}, params = {}, as = "owner" } = {}) {
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      headers: {},
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, body: payload }); return this; },
      setHeader(name, value) { this.headers[name] = value; },
      send(text) { resolve({ status: this.statusCode, text, headers: this.headers }); return this; },
    };
    const user = as === "owner" ? { _id: owner._id, role: "superAdmin", fullName: "Owner" } : staffAdmin;
    handler({ user, body, query, params }, res, (error) => (error ? reject(error) : resolve({ status: res.statusCode, next: true })));
  });
}
const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push(`PASS  ${name}`);
  } catch (error) {
    results.push(`FAIL  ${name}\n      ${error?.stack || error}`);
    process.exitCode = 1;
  }
}
const raw = (id) => db.collection("users").findOne({ _id: id });
const change = (path, value) => ({ path, value });

/* ---------------------------------------------------------------- tests */
await check("list shows every user with lab, parent and stats", async () => {
  const r = await call(api.listUsers, { query: { stats: "1", limit: "50" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const { rows, total, stats } = r.body.data;
  assert.equal(total, 5);
  assert.equal(rows[0].username, "hill-admin", "newest first");
  const admin = rows.find((u) => u.username === "city-admin");
  assert.equal(admin.tenant.name, "City Diagnostics");
  assert.equal(admin.isTenantAdmin, true);
  assert.equal(admin.sessions, 2);
  assert.equal(admin.password, undefined);
  assert.equal(admin.activities, undefined);
  const staff = rows.find((u) => u.username === "front-desk");
  assert.equal(staff.parent.username, "fr-one");
  assert.deepEqual({ total: stats.total, inactive: stats.inactive, expired: stats.expired, expiring: stats.expiring, online: stats.online },
    { total: 5, inactive: 1, expired: 1, expiring: 1, online: 1 }, JSON.stringify(stats));
  assert.equal(stats.roles.staff, 2);
});

await check("search and filters (name, lab, phone, role, status, model, parent, page)", async () => {
  const ids = async (query) => (await call(api.listUsers, { query })).body.data.rows.map((u) => u.username).sort();
  assert.deepEqual(await ids({ search: "rahul" }), ["city-admin"]);
  assert.deepEqual(await ids({ search: "hill" }), ["hill-admin"]);
  assert.deepEqual(await ids({ search: "city" }), ["city-admin", "fr-one", "front-desk", "legacy"], "lab name matches its users");
  assert.deepEqual(await ids({ search: "91234" }), ["fr-one"], "phone digits");
  assert.deepEqual(await ids({ role: "staff" }), ["front-desk", "legacy"]);
  assert.deepEqual(await ids({ status: "inactive" }), ["legacy"]);
  assert.deepEqual(await ids({ status: "expired" }), ["hill-admin"], "staff never count as expired");
  assert.deepEqual(await ids({ status: "online" }), ["city-admin"]);
  assert.deepEqual(await ids({ model: "1layer" }), ["hill-admin"]);
  assert.deepEqual(await ids({ parentId: String(F1) }), ["front-desk"]);
  assert.deepEqual(await ids({ search: String(S1) }), ["front-desk"]);
  const page2 = (await call(api.listUsers, { query: { limit: "2", page: "2", sort: "oldest" } })).body.data;
  assert.deepEqual(page2.rows.map((u) => u.username), ["fr-one", "front-desk"]);
  assert.equal((await call(api.listUsers, { query: { status: "nope" } })).status, 400);
});

await check("detail hides secrets and shows sessions, children, lab and bookings", async () => {
  const r = await call(api.getUser, { params: { id: String(A1) } });
  assert.equal(r.status, 200);
  const d = r.body.data;
  assert.equal(d.user.password, undefined);
  assert.equal(d.user.refreshToken, undefined);
  assert.equal(d.extras.sessions.length, 2);
  assert.equal(d.extras.sessions[0].session_token, undefined);
  assert.equal(d.isTenantAdmin, true);
  assert.equal(d.childrenCount, 1);
  assert.equal(d.tenantBookings, 2);
  const s = (await call(api.getUser, { params: { id: String(S1) } })).body.data;
  assert.equal(s.bookings, 2);
  assert.equal(s.parent.username, "fr-one");
  assert.equal((await call(api.getUser, { params: { id: "123" } })).status, 400);
});

await check("edit: any field is validated, only real changes are written and audited", async () => {
  const r = await call(api.updateUser, {
    params: { id: String(F1) },
    body: { changes: [change("fullName", "Franchise One Plus"), change("phoneNo", "9000000001"), change("city", "Noida"), change("permissions.canManageUsers", true), change("subscription.endDate", "2030-01-31")] },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.changed, 4, "city did not change");
  const f = await raw(F1);
  assert.equal(f.fullName, "franchise one plus", "schema setters (lowercase) applied");
  assert.equal(f.phoneNo, 9000000001);
  assert.equal(f.permissions.canManageUsers, true);
  assert.equal(f.subscription.endDate.toISOString().slice(0, 10), "2030-01-31");
  assert.equal(f.password, hash, "password untouched");
  const audit = await UserAdminAudit.findOne({ userId: F1, action: "update" }).lean();
  assert.ok(audit.changes.find((c) => c.path === "fullName" && c.from === "franchise one"));
});

await check("edit refuses bad values, protected fields, duplicates and orphaning", async () => {
  const bad = async (changes, status, msg) => {
    const r = await call(api.updateUser, { params: { id: String(F1) }, body: { changes } });
    assert.equal(r.status, status, `${msg}: ${JSON.stringify(r.body)}`);
  };
  await bad([change("role", "king")], 400, "enum");
  await bad([change("password", "x")], 400, "password only via its own action");
  await bad([change("activities", [])], 400, "logs");
  await bad([change("bookingLedger", [])], 400, "ledger");
  await bad([change("notAField", 1)], 400, "unknown field");
  await bad([change("subscription.endDate", "not a date")], 400, "cast");
  await bad([change("max_allowed_devices", 9)], 400, "max 4");
  await bad([change("username", "city-admin")], 409, "username taken");
  await bad([change("email", "HILL@example.test")], 409, "email taken (case-insensitive)");
  await bad([change("referral.referralCode", "FRONTDESKX")], 409, "referral code taken");
  await bad([{ path: "parentUser", unset: true }], 400, "a franchisee needs a parent");
  await bad([change("parentUser", String(F1))], 400, "own parent");
  await bad([change("tenantId", String(new ObjectId()))], 400, "lab must exist");
  await bad([change("subscription.renewalHistory.0.amount", 1)], 400, "positional paths");
  const legacy = await call(api.updateUser, { params: { id: String(L1) }, body: { changes: [change("city", "Agra")] } });
  assert.equal(legacy.status, 200, `legacy user without a parent can still be edited: ${JSON.stringify(legacy.body)}`);
});

await check("admin edits follow to the lab (username, email, subscription) and lab fields can be edited", async () => {
  const r = await call(api.updateUser, {
    params: { id: String(A1) },
    body: {
      syncLab: true,
      changes: [change("username", "City-Owner"), change("subscription.endDate", "2031-05-01"), change("subscription.isActive", true)],
      tenantChanges: [change("name", "City Diagnostics Pvt Ltd"), change("modelType", "3layer")],
    },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const t = await db.collection("tenants").findOne({ _id: T1 });
  assert.equal(t.adminDetails.username, "city-owner");
  assert.equal(t.subscriptionPlan.endDate.toISOString().slice(0, 10), "2031-05-01");
  assert.equal(t.name, "City Diagnostics Pvt Ltd");
  assert.equal(t.modelType, "3layer");
  assert.equal((await raw(A1)).username, "city-owner");
  const dup = await call(api.updateUser, { params: { id: String(A1) }, body: { tenantChanges: [change("code", "HILL")] } });
  assert.equal(dup.status, 409);
  const admin = await call(api.updateUser, { params: { id: String(A1) }, body: { tenantChanges: [{ path: "adminDetails.userId", value: String(F1) }] } });
  assert.equal(admin.status, 400, "lab admin link cannot be edited by hand");
});

await check("new password works for login and signs out every device", async () => {
  assert.equal((await call(api.setPassword, { params: { id: String(A1) }, body: { password: "123" } })).status, 400);
  assert.equal((await call(api.setPassword, { params: { id: String(A1) }, body: { password: " spaced " } })).status, 400);
  const r = await call(api.setPassword, { params: { id: String(A1) }, body: { password: "N3w&Pass<word>" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const doc = await User.findById(A1);
  assert.equal(await doc.isPasswordCorrect("N3w&Pass<word>"), true);
  assert.equal(await doc.isPasswordCorrect("OldPass#1"), false);
  const a = await raw(A1);
  assert.deepEqual(a.active_sessions, []);
  assert.deepEqual(a.refreshTokenHashes, []);
  assert.equal(a.refreshToken, undefined);
  const audit = await UserAdminAudit.findOne({ userId: A1, action: "password" }).lean();
  assert.ok(audit && !JSON.stringify(audit).includes("N3w"), "the password is never written to the audit");
});

await check("bulk deactivate / activate / sign out", async () => {
  const r = await call(api.bulkAction, { body: { action: "deactivate", ids: [String(F1), String(L1)] } });
  assert.equal(r.body.data.changed, 1, "legacy was already inactive");
  assert.equal((await raw(F1)).isActive, false);
  await call(api.bulkAction, { body: { action: "activate", ids: [String(F1), String(L1)] } });
  assert.equal((await raw(L1)).isActive, true);
  assert.equal((await call(api.bulkAction, { body: { action: "delete", ids: [String(F1)] } })).status, 400, "no bulk delete");
});

await check("wallet adjustments are recorded and need the payments permission", async () => {
  assert.equal((await call(api.adjustWallet, { as: "staff", params: { id: String(A1) }, body: { wallet: "bookingWallet", type: "credit", amount: 5, note: "x" } })).status, 403);
  assert.equal((await call(api.adjustWallet, { params: { id: String(A1) }, body: { wallet: "bookingWallet", type: "credit", amount: 5 } })).status, 400, "reason required");
  const r = await call(api.adjustWallet, { params: { id: String(A1) }, body: { wallet: "bookingWallet", type: "credit", amount: 250.5, note: "Cash received" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.balance, 350.5);
  const d = await call(api.adjustWallet, { params: { id: String(A1) }, body: { wallet: "bookingWallet", type: "debit", amount: 50.5, note: "Correction" } });
  assert.equal(d.body.data.balance, 300);
  const a = await raw(A1);
  assert.equal(a.bookingLedger.length, 2);
  assert.equal(a.bookingLedger[1].balanceAfterTransaction, 300);
});

await check("delete: owner + password + username, never a user with users under it", async () => {
  const body = (extra = {}) => ({ confirmPassword: "Owner#123", confirmText: "front-desk", ...extra });
  assert.equal((await call(api.deleteUser, { as: "staff", params: { id: String(S1) }, body: body() })).status, 403);
  assert.equal((await call(api.deleteUser, { params: { id: String(S1) }, body: body({ confirmPassword: "wrong" }) })).status, 401);
  assert.equal((await call(api.deleteUser, { params: { id: String(S1) }, body: body({ confirmText: "nope" }) })).status, 400);
  const parent = await call(api.deleteUser, { params: { id: String(F1) }, body: body({ confirmText: "fr-one" }) });
  assert.equal(parent.status, 409, "has a user under it");
  const labAdmin = await call(api.getDeleteCheck, { params: { id: String(A1) } });
  assert.ok(labAdmin.body.data.blockers.length >= 1);
  assert.equal(labAdmin.body.data.canDeleteLab, false);
  assert.equal(await db.collection("users").countDocuments({ _id: { $in: [F1, A1] } }), 2, "nothing deleted");

  const ok = await call(api.deleteUser, { params: { id: String(S1) }, body: body() });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(await raw(S1), null);
  assert.equal((await raw(F1)).createdUsers.length, 0, "removed from the parent's list");
  assert.equal(await db.collection("testbookings").countDocuments({ createdBy: S1 }), 2, "bookings are never deleted here");
});

await check("restore brings the deleted user back exactly (same id, password, parent link)", async () => {
  const list = await call(api.listDeleted, {});
  const entry = list.body.data.find((e) => e.username === "front-desk");
  assert.ok(entry && !entry.snapshot, "list does not ship the snapshot");
  assert.equal((await call(api.restoreUser, { params: { auditId: String(entry._id) }, body: { confirmPassword: "wrong" } })).status, 401);
  const r = await call(api.restoreUser, { params: { auditId: String(entry._id) }, body: { confirmPassword: "Owner#123" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const s = await raw(S1);
  assert.equal(s.username, "front-desk");
  assert.equal(s.password, hash);
  assert.equal(String(s.parentUser), String(F1));
  assert.equal((await raw(F1)).createdUsers.map(String).includes(String(S1)), true);
  assert.equal((await call(api.restoreUser, { params: { auditId: String(entry._id) }, body: { confirmPassword: "Owner#123" } })).status, 409, "only once");
});

await check("a lab admin with no other users can be deleted together with the lab, and restored", async () => {
  const check1 = (await call(api.getDeleteCheck, { params: { id: String(A2) } })).body.data;
  assert.equal(check1.canDeleteLab, true);
  const r = await call(api.deleteUser, { params: { id: String(A2) }, body: { confirmPassword: "Owner#123", confirmText: "hill-admin", deleteLab: true } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await db.collection("tenants").countDocuments({ _id: T2 }), 0);
  assert.equal(await db.collection("testbookings").countDocuments({ tenantId: T2 }), 1, "lab bookings stay");
  const entry = (await call(api.listDeleted, {})).body.data.find((e) => e.username === "hill-admin");
  assert.equal(entry.labDeleted, true);
  const back = await call(api.restoreUser, { params: { auditId: String(entry._id) }, body: { confirmPassword: "Owner#123" } });
  assert.equal(back.status, 200, JSON.stringify(back.body));
  assert.equal(await db.collection("tenants").countDocuments({ _id: T2 }), 1);
  assert.ok(await raw(A2));
});

await check("CSV export lists the filtered users", async () => {
  const r = await call(api.exportUsersCsv, { query: { role: "admin" } });
  const lines = r.text.replace(/^﻿/, "").trim().split("\r\n");
  assert.equal(lines.length, 3);
  assert.ok(lines[0].startsWith("User ID,Name,Username"));
});

await mongoose.connection.db.dropDatabase();
await mongoose.disconnect();
console.log(results.join("\n"));
process.exit(process.exitCode || 0);

// Integration test: 4-layer franchise network (create, transfers, bookings,
// commissions, samples, pricing, deactivation, report access) against a
// THROWAWAY local MongoDB.
//
// The test DROPS its database. It refuses to run unless FRANCHISE_TEST_URI
// points at localhost / 127.0.0.1 and the database name contains "franchise_test":
//
//   mongod --port 27995 --dbpath <empty dir>
//   FRANCHISE_TEST_URI="mongodb://127.0.0.1:27995/labflow_franchise_test" \
//     node tests/franchise-network-integration.test.mjs
import assert from "node:assert/strict";

const URI = process.env.FRANCHISE_TEST_URI || "";
let parsed = null;
try {
  parsed = new URL(URI);
} catch {
  parsed = null;
}
const dbName = parsed ? decodeURIComponent(parsed.pathname.replace(/^\//, "")) : "";
if (!parsed || parsed.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) || !/franchise_test/i.test(dbName)) {
  console.log("SKIP  franchise network integration test - set FRANCHISE_TEST_URI to a LOCAL throwaway database whose name contains 'franchise_test'");
  process.exit(0);
}

process.env.ACCESS_TOKEN_SECRET ||= "test-access-secret";
process.env.REFRESH_TOKEN_SECRET ||= "test-refresh-secret";

const { default: mongoose } = await import("mongoose");
const { User } = await import("../src/models/user.model.js");
const { Ledger } = await import("../src/models/ledger.model.js");
const { newBooking } = await import("../src/models/NewBooking.model.js");
const { acceptedBarcode } = await import("../src/models/samples.model.js");
const hierarchy = await import("../src/utils/franchiseHierarchy.js");
const { toSafeSessionUser } = await import("../src/utils/sessionPayload.js");
const { getReportAccessDenial } = await import("../src/utils/reportAccess.js");
const userApi = await import("../src/controllers/user.controller.js");
const creditApi = await import("../src/controllers/creditHistory.controller.js");
const profileApi = await import("../src/controllers/superFranchise.cantroller.js");
const bookingApi = await import("../src/controllers/NewBooking.controller.js");
const pricingApi = await import("../src/controllers/commission.controller.js");
const targetApi = await import("../src/controllers/target.controller.js");

await mongoose.connect(URI);
await mongoose.connection.db.dropDatabase();
const db = mongoose.connection.db;
const { ObjectId } = mongoose.Types;

/* ------------------------------------------------------------------ seed */
const T = new ObjectId();   // 4-layer lab
const T3 = new ObjectId();  // 3-layer lab
const TX = new ObjectId();  // another lab
const A = new ObjectId();   // admin
const SF = new ObjectId();  // super franchisee (by admin)
const SF2 = new ObjectId(); // another super franchisee (by admin)
const F = new ObjectId();   // franchisee (by SF)
const F2 = new ObjectId();  // franchisee (by SF2)
const S = new ObjectId();   // sub franchisee (by F)
const ST = new ObjectId();  // staff of F
const A3 = new ObjectId();  // admin of the 3-layer lab
const F3 = new ObjectId();  // franchisee of the 3-layer lab
const X = new ObjectId();   // user of another lab
const CBC = new ObjectId(); // test

const future = new Date(Date.now() + 365 * 86400000);
const lab = { _id: T, name: "City Diagnostics", modelType: "4layer", logo: "/lab-logo.png", branding: { labHeading: "City Diagnostics" } };
const lab3 = { _id: T3, name: "Three Layer Lab", modelType: "3layer" };
// Tenant.code is unique and required: every seeded lab needs its own.
await db.collection("tenants").insertMany([
  { ...lab, code: "CITY", subscriptionPlan: { isActive: true, endDate: future } },
  { ...lab3, code: "THREE", subscriptionPlan: { isActive: true, endDate: future } },
  { _id: TX, code: "OTHER", name: "Other Lab", modelType: "4layer" },
]);

const base = (id, username, role, tenantId, createdBy, extra = {}) => ({
  _id: id,
  username,
  email: `${username.replace(/\//g, ".")}@example.test`,
  fullName: username,
  role,
  tenantId,
  createdBy,
  parentUser: createdBy,
  isActive: true,
  bookingWallet: 0,
  password: "$2a$10$abcdefghijklmnopqrstuv",
  refreshTokenHashes: ["secret-hash"],
  active_sessions: [{ session_token: "token-hash" }],
  withdrawalRequests: [{ accountNumber: "1234" }],
  ...extra,
});
await db.collection("users").insertMany([
  base(A, "citylab", "admin", T, null, { bookingWallet: 100000 }),
  base(SF, "citylab/sf1", "superFranchisee", T, A, { bookingWallet: 1000, parentRole: "admin" }),
  base(SF2, "citylab/sf2", "superFranchisee", T, A, { bookingWallet: 1000, parentRole: "admin" }),
  base(F, "citylab/sf1/f1", "franchisee", T, SF, { bookingWallet: 0, parentRole: "superFranchisee" }),
  base(F2, "citylab/sf2/f2", "franchisee", T, SF2, { bookingWallet: 500, parentRole: "superFranchisee" }),
  base(S, "citylab/sf1/f1/s1", "subFranchisee", T, F, { bookingWallet: 0, parentRole: "franchisee" }),
  base(ST, "f1-staff", "staff", T, F, { parentRole: "franchisee", permissions: { canManagePayments: true, canManageUsers: true } }),
  base(A3, "threelab", "admin", T3, null),
  base(F3, "threelab/sf/f", "franchisee", T3, A3, { parentRole: "superFranchisee" }),
  base(X, "otherlab", "admin", TX, null, { bookingWallet: 1 }),
]);

await db.collection("testschemas").insertOne({
  _id: CBC,
  Name: "CBC",
  Short_name: "CBC",
  Price: 80,
  final_price: 300,
  sampleType: "EDTA",
  tenantId: T,
  bookingCode: 1,
  assignedPrices: [
    { userId: SF, assignedBy: A, price: 100, commission: 0 },
    { userId: SF2, assignedBy: A, price: 100, commission: 0 },
    { userId: F, assignedBy: SF, price: 150, commission: 0 },
    { userId: F2, assignedBy: SF2, price: 150, commission: 0 },
    { userId: S, assignedBy: F, price: 200, commission: 0 },
  ],
});
const testCollection = (await import("../src/models/newTest.model.js")).testSchema.collection.name;
if (testCollection !== "testschemas") {
  const doc = await db.collection("testschemas").findOne({ _id: CBC });
  await db.collection(testCollection).insertOne(doc);
}

/* -------------------------------------------------------------- helpers */
const userOf = (id, tenant = lab, extra = {}) => ({ ...extra, _id: id, tenantId: tenant });
const actors = {
  admin: () => userOf(A, lab, { role: "admin", username: "citylab", fullName: "citylab" }),
  sf: () => userOf(SF, lab, { role: "superFranchisee", username: "citylab/sf1", fullName: "sf one" }),
  sf2: () => userOf(SF2, lab, { role: "superFranchisee", username: "citylab/sf2" }),
  f: () => userOf(F, lab, { role: "franchisee", username: "citylab/sf1/f1", fullName: "f one" }),
  f2: () => userOf(F2, lab, { role: "franchisee", username: "citylab/sf2/f2" }),
  s: () => userOf(S, lab, { role: "subFranchisee", username: "citylab/sf1/f1/s1", fullName: "s one" }),
  staff: () => userOf(ST, lab, { role: "staff", parentRole: "franchisee", parentUser: F, createdBy: { _id: F, role: "franchisee", username: "citylab/sf1/f1" }, fullName: "front desk", permissions: { canManagePayments: true, canManageUsers: true } }),
  admin3: () => userOf(A3, lab3, { role: "admin", username: "threelab" }),
  f3: () => userOf(F3, lab3, { role: "franchisee", username: "threelab/sf/f" }),
};

function call(handler, { user, body = {}, query = {}, params = {} }) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, body: payload }); return this; },
      send(payload) { resolve({ status: this.statusCode, body: payload }); return this; },
      set() { return this; },
      setHeader() { return this; },
    };
    const next = (error) => resolve({ status: error?.statusCode || 500, body: { message: error?.message } });
    Promise.resolve(handler({ user, body, query, params, headers: {}, cookies: {}, files: undefined }, res, next)).catch(next);
  });
}
const wallet = async (id) => (await User.findById(id).select("bookingWallet").lean()).bookingWallet;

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

/* ------------------------------------------------------ hierarchy rules */
await check("layer model decides which role each account creates", async () => {
  assert.equal(hierarchy.childRoleFor("admin", "2layer"), "superFranchisee");
  assert.equal(hierarchy.childRoleFor("superFranchisee", "2layer"), null);
  assert.equal(hierarchy.childRoleFor("admin", "3layer"), "superFranchisee");
  assert.equal(hierarchy.childRoleFor("superFranchisee", "3layer"), "franchisee");
  assert.equal(hierarchy.childRoleFor("franchisee", "3layer"), null);
  assert.equal(hierarchy.childRoleFor("franchisee", "4layer"), "subFranchisee");
  assert.equal(hierarchy.childRoleFor("subFranchisee", "4layer"), null);
  assert.equal(hierarchy.childRoleFor("admin", "1layer"), null);
});

await check("downline walks the whole network and nothing else", async () => {
  const ids = (await hierarchy.getDownlineIds(SF, T)).map(String).sort();
  assert.deepEqual(ids, [String(F), String(S)].sort());
  assert.equal(await hierarchy.isInDownline(SF, S, T), true);
  assert.equal(await hierarchy.isInDownline(SF2, S, T), false);
  assert.equal(await hierarchy.isInDownline(F, SF, T), false);
});

/* ------------------------------------------------------- create accounts */
await check("admin creates a super franchisee in a 3-layer lab (was blocked)", async () => {
  const r = await call(userApi.superFranchiseeCreate, {
    user: actors.admin3(),
    body: { fullName: "New Super", email: "NEW.SUPER@example.test", username: "/nsf", password: "secret1", phoneNo: "9876543210", role: "superFranchisee" },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.user.role, "superFranchisee");
  assert.equal(r.body.user.username, "threelab/nsf");
  const saved = await User.findOne({ username: "threelab/nsf" }).lean();
  assert.equal(String(saved.createdBy), String(A3));
  assert.equal(saved.parentRole, "admin");
  assert.equal(saved.email, "new.super@example.test");
});

await check("franchisee cannot create in a 3-layer lab, can in a 4-layer lab", async () => {
  const blocked = await call(userApi.superFranchiseeCreate, {
    user: actors.f3(),
    body: { fullName: "Sub", email: "sub3@example.test", username: "/s", password: "secret1" },
  });
  assert.equal(blocked.status, 403);
  const ok = await call(userApi.superFranchiseeCreate, {
    user: actors.f(),
    body: { fullName: "Sub Two", email: "sub2@example.test", username: "/s2", password: "secret1", role: "subFranchisee" },
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.user.username, "citylab/sf1/f1/s2");
});

await check("a wrong role from the page is refused, the server decides", async () => {
  const r = await call(userApi.superFranchiseeCreate, {
    user: actors.sf(),
    body: { fullName: "Sneaky", email: "sneaky@example.test", username: "/x", password: "secret1", role: "superFranchisee" },
  });
  assert.equal(r.status, 400);
  assert.equal(await User.countDocuments({ email: "sneaky@example.test" }), 0);
});

await check("duplicate username and email give clear 409 answers", async () => {
  const dupUser = await call(userApi.superFranchiseeCreate, {
    user: actors.f(),
    body: { fullName: "Again", email: "other-email@example.test", username: "/s2", password: "secret1" },
  });
  assert.equal(dupUser.status, 409);
  assert.match(dupUser.body.message, /already taken/);
  const dupEmail = await call(userApi.superFranchiseeCreate, {
    user: actors.f(),
    body: { fullName: "Again", email: "SUB2@example.test", username: "/s3", password: "secret1" },
  });
  assert.equal(dupEmail.status, 409);
  assert.match(dupEmail.body.message, /email/);
});

await check("staff create for their parent account (prefix, parent, role)", async () => {
  const r = await call(userApi.superFranchiseeCreate, {
    user: actors.staff(),
    body: { fullName: "Staff Made", email: "staffmade@example.test", username: "/sm", password: "secret1" },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const saved = await User.findOne({ email: "staffmade@example.test" }).lean();
  assert.equal(saved.username, "citylab/sf1/f1/sm");
  assert.equal(String(saved.createdBy), String(F));
  assert.equal(saved.parentRole, "franchisee");
  assert.equal(saved.role, "subFranchisee");
});

await check("validation stops bad input before anything is saved", async () => {
  const r = await call(userApi.superFranchiseeCreate, {
    user: actors.f(),
    body: { fullName: "", email: "not-an-email", username: "/a b", password: "123" },
  });
  assert.equal(r.status, 400);
  assert.ok(r.body.errors.length >= 3);
});

/* ------------------------------------------------------------ list pages */
await check("List Franchise gets the array in data AND message, no secrets", async () => {
  const r = await call(userApi.getMyFranchisees, { user: actors.sf(), query: {} });
  assert.equal(r.status, 200);
  assert.ok(Array.isArray(r.body.message) && Array.isArray(r.body.data));
  assert.deepEqual(r.body.data.map((u) => String(u._id)), [String(F)]);
  assert.equal(r.body.data[0].childCount >= 1, true);
  assert.equal(r.body.data[0].password, undefined);
  assert.equal(r.body.data[0].refreshTokenHashes, undefined);
  assert.equal(r.body.data[0].withdrawalRequests, undefined);
  const network = await call(userApi.getMyFranchisees, { user: actors.sf(), query: { scope: "network" } });
  assert.ok(network.body.data.some((u) => String(u._id) === String(S)));
});

/* -------------------------------------------------------------- wallets */
await check("super franchisee credits its franchisee; ledger rows match", async () => {
  const r = await call(userApi.moneyTransferToMyFranchisee, {
    user: actors.sf(),
    body: { franchiseeId: String(F), amount: 600, transactionType: "Credit", remarks: "advance" },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await wallet(SF), 400);
  assert.equal(await wallet(F), 600);
  const rows = await Ledger.find({ transactionId: r.body.data.transactionId }).lean();
  assert.equal(rows.length, 2);
  const debit = rows.find((row) => row.type === "debit");
  assert.equal(String(debit.userId), String(SF));
  assert.match(debit.description, new RegExp(`^Transferred to Franchisee ID: ${F}$`));
  assert.equal(debit.balanceAfterTransaction, 400);
  assert.equal(debit.remarks, "advance");
});

await check("Debit on Assign Credits takes money back from the child", async () => {
  const r = await call(userApi.moneyTransferToMyFranchisee, {
    user: actors.sf(),
    body: { franchiseeId: String(F), amount: 100, transactionType: "Debit" },
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await wallet(SF), 500);
  assert.equal(await wallet(F), 500);
  const debit = await Ledger.findOne({ transactionId: r.body.data.transactionId, type: "debit" }).lean();
  assert.equal(String(debit.userId), String(F));
  assert.match(debit.description, /^Deducted by Super Franchisee ID:/);
});

await check("transfers outside the network are refused, nothing moves", async () => {
  const before = [await wallet(SF2), await wallet(F)];
  const r = await call(userApi.moneySendToFranchisee, { user: actors.sf2(), body: { franchiseeId: String(F), amount: 10 } });
  assert.equal(r.status, 403);
  const other = await call(userApi.moneySendToFranchisee, { user: actors.sf(), body: { franchiseeId: String(X), amount: 10 } });
  assert.equal(other.status, 404);
  const self = await call(userApi.moneySendToFranchisee, { user: actors.sf(), body: { franchiseeId: String(SF), amount: 10 } });
  assert.equal(self.status, 400);
  assert.deepEqual([await wallet(SF2), await wallet(F)], before);
});

await check("bad amounts are refused", async () => {
  for (const amount of [0, -5, "abc", "", null, 1e12]) {
    const r = await call(userApi.moneySendToFranchisee, { user: actors.sf(), body: { franchiseeId: String(F), amount } });
    assert.equal(r.status, 400, `amount ${amount}`);
  }
});

await check("two parallel transfers can never spend the same balance", async () => {
  const start = await wallet(SF);
  const results = await Promise.all([
    call(userApi.moneySendToFranchisee, { user: actors.sf(), body: { franchiseeId: String(F), amount: 400 } }),
    call(userApi.moneySendToFranchisee, { user: actors.sf(), body: { franchiseeId: String(F), amount: 400 } }),
  ]);
  const ok = results.filter((r) => r.status === 200).length;
  assert.equal(ok, 1);
  assert.equal(await wallet(SF), start - 400);
  assert.ok(await wallet(SF) >= 0);
});

await check("staff transfer pays from the parent's wallet", async () => {
  const before = await wallet(F);
  const r = await call(userApi.moneySendToSubFranchisee, { user: actors.staff(), body: { subId: String(S), amount: 300, adminId: String(SF) } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await wallet(F), before - 300);
  assert.equal(await wallet(S), 300);
  assert.equal(await wallet(SF), 100, "adminId from the page is ignored");
});

await check("wallet balance and credit history: own and downline only", async () => {
  const own = await call(userApi.amountUpdate, { user: actors.staff(), params: { userId: String(ST) } });
  assert.equal(own.body.wallet, await wallet(F));
  const child = await call(userApi.amountUpdate, { user: actors.sf(), params: { userId: String(S) } });
  assert.equal(child.status, 200);
  const foreign = await call(userApi.amountUpdate, { user: actors.sf2(), params: { userId: String(S) } });
  assert.equal(foreign.status, 403);
  const history = await call(creditApi.getCreditHistory, { user: actors.f(), query: { userId: String(F) } });
  assert.equal(history.status, 200);
  assert.ok(history.body.transactions.length >= 3);
  assert.ok(history.body.transactions.some((t) => t.counterparty?.username === "citylab/sf1" && t.kind === "received"));
  const spy = await call(creditApi.getCreditHistory, { user: actors.f2(), query: { userId: String(F) } });
  assert.equal(spy.status, 403);
});

await check("a franchise cannot top up its own wallet from nothing", async () => {
  const r = await call(userApi.addBookingWalletAmount, { user: actors.f(), body: { amount: 5000 } });
  assert.equal(r.status, 403);
  const lab = await call(userApi.addBookingWalletAmount, { user: actors.admin(), body: { amount: 50 } });
  assert.equal(lab.status, 200);
});

await check("overdraft: lab or permitted parents, downline only", async () => {
  const denied = await call(userApi.setOverdraft, { user: actors.sf(), body: { userId: String(F), overdraftAllowed: true, overdraftLimit: 500 } });
  assert.equal(denied.status, 403);
  await User.updateOne({ _id: SF }, { $set: { canManageOverdraft: true } });
  const ok = await call(userApi.setOverdraft, { user: actors.sf(), body: { userId: String(F), overdraftAllowed: true, overdraftLimit: 500 } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const foreign = await call(userApi.setOverdraft, { user: actors.sf(), body: { userId: String(F2), overdraftAllowed: true, overdraftLimit: 500 } });
  assert.equal(foreign.status, 403);
  const negative = await call(userApi.setOverdraft, { user: actors.admin(), body: { userId: String(F), overdraftLimit: -1 } });
  assert.equal(negative.status, 400);
});

/* -------------------------------------------------------------- pricing */
await check("a franchise cannot price its child below its own price", async () => {
  const low = await call(pricingApi.assignSingleTestPrice, { user: actors.f(), body: { testId: String(CBC), franchiseeId: String(S), price: 120, finalPrice: 1 } });
  assert.equal(low.status, 400);
  const ok = await call(pricingApi.assignSingleTestPrice, { user: actors.f(), body: { testId: String(CBC), franchiseeId: String(S), price: 200, finalPrice: 1 } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const doc = await db.collection(testCollection).findOne({ _id: CBC });
  assert.equal(doc.final_price, 300, "a franchise cannot change the lab MRP");
  assert.equal(doc.assignedPrices.filter((p) => String(p.userId) === String(S)).length, 1);
  const foreign = await call(pricingApi.assignSingleTestPrice, { user: actors.f(), body: { testId: String(CBC), franchiseeId: String(F2), price: 500 } });
  assert.equal(foreign.status, 403);
});

/* ------------------------------------------------------------- bookings */
let bookingSeq = 0;
const bookingBody = (extra = {}) => {
  bookingSeq += 1;
  const code = `BC${1000 + bookingSeq}`;
  return {
    barcodeId: `LF${1000 + bookingSeq}`,
    patientName: `Patient ${bookingSeq}`,
    year: "30",
    gender: "male",
    tableData: JSON.stringify([{ typeOfSample: "EDTA", confirmBarcodeId: code, barcodeId: code, testName: "CBC", ids: [{ id: String(CBC), collectionName: "test" }] }]),
    testIds: JSON.stringify([String(CBC)]),
    selectedItems: JSON.stringify([{ itemId: String(CBC), itemType: "test" }]),
    ...extra,
  };
};

let subBooking = null;
await check("sub franchisee booking: wallet debit + commissions up the chain", async () => {
  const before = { s: await wallet(S), f: await wallet(F), sf: await wallet(SF) };
  const body = bookingBody();
  const r = await call(bookingApi.NewBookingcontroller, { user: actors.s(), body });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  subBooking = await newBooking.findOne({ bookingId: body.barcodeId }).lean();
  assert.equal(subBooking.status, "On Hold");
  assert.equal(String(subBooking.createdBy), String(S));
  assert.equal(await wallet(S), before.s - 200);
  assert.equal(await wallet(F), before.f + 50);
  assert.equal(await wallet(SF), before.sf + 50);
  const rows = await Ledger.find({ caseId: subBooking._id }).lean();
  assert.equal(rows.length, 3);
  assert.equal(rows.find((row) => row.type === "debit").balanceAfterTransaction, before.s - 200);
});

await check("the booking records the lab's commission over its own price", async () => {
  // S pays 200; F earns 50, SF earns 50; the lab keeps 100 of a 300 test: -200
  const line = subBooking.labCommission.items[0];
  assert.deepEqual(
    { rate: line.franchiseRate, keeps: line.labReceives, own: line.labPrice, commission: line.commission, type: line.itemType },
    { rate: 200, keeps: 100, own: 300, commission: -200, type: "test" },
  );
  assert.equal(subBooking.labCommission.total, -200);
});

await check("insufficient balance: 402 and nothing changes", async () => {
  await User.updateOne({ _id: S }, { $set: { bookingWallet: 10 } });
  const ledgerCount = await Ledger.countDocuments();
  const r = await call(bookingApi.NewBookingcontroller, { user: actors.s(), body: bookingBody() });
  assert.equal(r.status, 402);
  assert.equal(await wallet(S), 10);
  assert.equal(await Ledger.countDocuments(), ledgerCount);
});

await check("overdraft lets the wallet go negative only within the limit", async () => {
  await User.updateOne({ _id: S }, { $set: { bookingWallet: 10, overdraftAllowed: true, overdraftLimit: 200 } });
  const ok = await call(bookingApi.NewBookingcontroller, { user: actors.s(), body: bookingBody() });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(await wallet(S), -190);
  const over = await call(bookingApi.NewBookingcontroller, { user: actors.s(), body: bookingBody() });
  assert.equal(over.status, 402);
  await User.updateOne({ _id: S }, { $set: { bookingWallet: 1000, overdraftAllowed: false, overdraftLimit: 0 } });
});

await check("booking on behalf: own downline yes, someone else's wallet never", async () => {
  const ok = await call(bookingApi.NewBookingcontroller, { user: actors.f(), body: bookingBody({ userId: String(S) }) });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const foreign = await call(bookingApi.NewBookingcontroller, { user: actors.f2(), body: bookingBody({ userId: String(S) }) });
  assert.equal(foreign.status, 403);
  const otherLab = await call(bookingApi.NewBookingcontroller, { user: actors.f(), body: bookingBody({ userId: String(X) }) });
  assert.equal(otherLab.status, 404);
});

/* -------------------------------------------------------------- samples */
await check("accept: only a barcode of that booking, only the lab", async () => {
  const code = subBooking.tableData[0].barcodeId;
  const byFranchise = await call(bookingApi.updatebookingstatus, { user: actors.f(), body: { barcode: { barcode: code }, status: "pending", bookingId: subBooking.bookingId } });
  assert.equal(byFranchise.status, 403);
  const wrong = await call(bookingApi.updatebookingstatus, { user: actors.admin(), body: { barcode: { barcode: "NOT-MINE" }, status: "pending", bookingId: subBooking.bookingId } });
  assert.equal(wrong.status, 400);
  const ok = await call(bookingApi.updatebookingstatus, { user: actors.admin(), body: { barcode: { barcode: code, sampleType: "EDTA", testandpannelArray: ["CBC"], testIds: [] }, status: "pending", bookingId: subBooking.bookingId } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await newBooking.findById(subBooking._id).lean()).status, "pending");
  const again = await call(bookingApi.updatebookingstatus, { user: actors.admin(), body: { barcode: { barcode: code }, status: "pending", bookingId: subBooking.bookingId } });
  assert.equal(again.status, 400);
});

await check("lose: sample removed, booking back On Hold", async () => {
  const code = subBooking.tableData[0].barcodeId;
  const r = await call(bookingApi.deleteBarcode, { user: actors.admin(), body: { barcodeId: code } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await newBooking.findById(subBooking._id).lean()).status, "On Hold");
  assert.equal(await acceptedBarcode.countDocuments({ "barcodes.barcode": code }), 0);
  const otherLab = await call(bookingApi.deleteBarcode, { user: userOf(X, { _id: TX }, { role: "admin" }), body: { barcodeId: code } });
  assert.equal(otherLab.status, 404);
});

await check("reject: refund + commission reversal exactly once", async () => {
  const before = { s: await wallet(S), f: await wallet(F), sf: await wallet(SF) };
  const r = await call(bookingApi.rejectBookingcontroller, { user: actors.admin(), body: { bookingId: subBooking.bookingId } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.refundAmount, 200);
  assert.equal(await wallet(S), before.s + 200);
  assert.equal(await wallet(F), before.f - 50);
  assert.equal(await wallet(SF), before.sf - 50);
  const twice = await call(bookingApi.rejectBookingcontroller, { user: actors.admin(), body: { bookingId: subBooking.bookingId } });
  assert.equal(twice.status, 400);
  assert.equal(await wallet(S), before.s + 200);
});

await check("lab booking on behalf of a franchise never moves wallets on cancel", async () => {
  const adminWallet = await wallet(A);
  const fWallet = await wallet(F);
  const body = bookingBody({ userId: String(F) });
  const r = await call(bookingApi.NewBookingcontroller, { user: actors.admin(), body });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const booking = await newBooking.findOne({ bookingId: body.barcodeId }).lean();
  assert.equal(booking.status, "pending");
  const cancel = await call(bookingApi.rejectBookingcontroller, { user: actors.admin(), body: { bookingId: body.barcodeId } });
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(cancel.body.refundAmount, 0);
  assert.equal(await wallet(A), adminWallet);
  assert.equal(await wallet(F), fWallet);
});

/* ------------------------------------------------------------ list pages */
await check("booking lists: own, network, never another branch", async () => {
  const own = await call(bookingApi.loadAllBooking, { user: actors.s(), query: {} });
  assert.ok(own.body.data.length >= 1);
  assert.ok(own.body.data.every((b) => String(b.createdBy._id) === String(S)));
  const network = await call(bookingApi.loadAllBooking, { user: actors.sf(), query: { franchiseeId: "network" } });
  assert.ok(network.body.data.some((b) => String(b.createdBy._id) === String(S)));
  const spy = await call(bookingApi.loadAllBooking, { user: actors.f2(), query: { franchiseeId: String(S) } });
  assert.equal(spy.status, 403);
  const lab = await call(bookingApi.loadAllBooking, { user: actors.admin(), query: {} });
  assert.ok(lab.body.data.length >= own.body.data.length);
  const status = await call(bookingApi.loadBooking, { user: actors.s(), query: { status: "CANCELLED", startDate: "2000-01-01", endDate: "2100-01-01" } });
  assert.ok(status.body.data.length >= 1, "status filter is case-insensitive");
});

await check("report access: own and downline, not another branch", async () => {
  const sBooking = await newBooking.findOne({ createdBy: S }).lean();
  assert.equal(await getReportAccessDenial(actors.f(), sBooking.bookingId), null);
  assert.equal(await getReportAccessDenial(actors.s(), sBooking.bookingId), null);
  assert.equal(await getReportAccessDenial(actors.admin(), sBooking.bookingId), null);
  assert.match(await getReportAccessDenial(actors.f2(), sBooking.bookingId), /another franchise/);
});

/* ------------------------------------------------- profile + deactivation */
await check("profile: own or downline only; lab branding only by the lab", async () => {
  const spy = await call(profileApi.sfUpdate, { user: actors.f2(), query: { _id: String(S) }, body: { fullName: "hacked" } });
  assert.equal(spy.status, 403);
  const brand = await call(profileApi.sfUpdate, { user: actors.f(), query: {}, body: { labHeading: "Hijacked Lab", removeLogo: "false", address: "new address" } });
  assert.equal(brand.status, 200, JSON.stringify(brand.body));
  const tenant = await db.collection("tenants").findOne({ _id: T });
  assert.equal(tenant.branding.labHeading, "City Diagnostics");
  const selfStatus = await call(profileApi.sfUpdate, { user: actors.f(), query: {}, body: { isActive: false } });
  assert.equal(selfStatus.status, 403);
  const fetched = await call(userApi.superFranchiseeUpdate, { user: actors.sf(), query: { _id: String(S) } });
  assert.equal(fetched.status, 200);
  assert.equal(fetched.body.data.password, undefined);
  assert.equal(fetched.body.data.tenantId.name, "City Diagnostics");
  const foreignFetch = await call(userApi.superFranchiseeUpdate, { user: actors.sf2(), query: { _id: String(S) } });
  assert.equal(foreignFetch.status, 403);
});

await check("deactivating a franchisee blocks its whole network at once", async () => {
  const r = await call(profileApi.sfUpdate, { user: actors.sf(), query: { _id: String(F) }, body: { isActive: "false" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const sUser = await User.findById(S).lean();
  assert.match(await hierarchy.getNetworkAccessBlock(sUser), /deactivated/);
  const staffUser = await User.findById(ST).lean();
  assert.match(await hierarchy.getNetworkAccessBlock(staffUser), /deactivated/);
  const fUser = await User.findById(F).lean();
  assert.match(await hierarchy.getNetworkAccessBlock(fUser), /deactivated/);
  assert.equal(await hierarchy.getNetworkAccessBlock(await User.findById(SF).lean()), null);
  await call(profileApi.sfUpdate, { user: actors.sf(), query: { _id: String(F) }, body: { isActive: true } });
  assert.equal(await hierarchy.getNetworkAccessBlock(await User.findById(S).lean()), null);
});

await check("password: change needs the old one; parent can reset a child's", async () => {
  const short = await call(profileApi.sfUpdate, { user: actors.sf(), query: { _id: String(F) }, body: { password: "123" } });
  assert.equal(short.status, 400);
  const reset = await call(profileApi.sfUpdate, { user: actors.sf(), query: { _id: String(F) }, body: { password: "newpass1" } });
  assert.equal(reset.status, 200);
  const wrongOld = await call(profileApi.updatePassword, { user: actors.f(), body: { password: "nope", newPassword: "another1" } });
  assert.equal(wrongOld.status, 400);
  const changed = await call(profileApi.updatePassword, { user: actors.f(), body: { password: "newpass1", newPassword: "another1" } });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(JSON.stringify(changed.body).includes("$2"), false, "no password hash in the answer");
});

/* -------------------------------------------------------------- targets */
// Targets can be set only for this month or later: use the current month (India time).
const NOW_MONTH = new Date(Date.now() + 330 * 60 * 1000).toISOString().slice(0, 7);
await check("targets: assign only below you; the page cannot claim to be admin", async () => {
  const ok = await call(targetApi.assignTarget, { user: actors.sf(), body: { franchiseeId: String(F), month: NOW_MONTH, amount: 5000, fullName: "forged" } });
  // 201 = new target, 200 = the month already had a row (bookings create one)
  assert.ok([200, 201].includes(ok.status), JSON.stringify(ok.body));
  assert.equal(ok.body.data.fullName, "citylab/sf1/f1", "name comes from the account, not the page");
  const deep = await call(targetApi.assignTarget, { user: actors.f(), body: { franchiseeId: String(S), month: NOW_MONTH, amount: 900 } });
  assert.ok([200, 201].includes(deep.status), JSON.stringify(deep.body));
  assert.equal(deep.body.data.amount, 900);
  const foreign = await call(targetApi.assignTarget, { user: actors.sf2(), body: { franchiseeId: String(F), month: NOW_MONTH, amount: 1 } });
  assert.equal(foreign.status, 403);
  const badMonth = await call(targetApi.assignTarget, { user: actors.sf(), body: { franchiseeId: String(F), month: "Dec", amount: 1 } });
  assert.equal(badMonth.status, 400);
  const spy = await call(targetApi.getTargets, { user: actors.f2(), body: { month: NOW_MONTH, role: "admin", userId: String(A) } });
  assert.equal(spy.status, 200);
  assert.equal(spy.body.data.targets.length, 0, "role:'admin' from the page is ignored");
  const lab = await call(targetApi.getTargets, { user: actors.admin(), body: { month: NOW_MONTH } });
  assert.equal(lab.body.data.targets.length, 2);
  const perf = await call(targetApi.getFranchiseePerformance, { user: actors.sf2(), params: { franchiseeId: String(F) } });
  assert.equal(perf.status, 403);
  const manual = await call(targetApi.updateTargetAchievement, { user: actors.f(), body: { franchiseeId: String(F), amount: 99999 } });
  assert.equal(manual.status, 403);
  await db.collection("targets").insertOne({ franchiseeId: S, fullName: "s", assignedBy: A, month: "2026-11", amount: 0, achieved: 10, tenantId: T, createdAt: new Date() });
  const analytics = await call(targetApi.getTargetAnalytics, { user: actors.admin(), query: {} });
  assert.equal(analytics.status, 200, "a month without a target must not break analytics");
});

await check("sample lookup by barcode is for the lab only", async () => {
  const booking = await newBooking.findOne({ createdBy: S, status: { $ne: "cancelled" } }).lean();
  const code = booking.tableData[0].barcodeId;
  const franchise = await call(bookingApi.getbarcodebooking, { user: actors.f2(), body: { barcodeId: code } });
  assert.equal(franchise.status, 403);
  const lab = await call(bookingApi.getbarcodebooking, { user: actors.admin(), body: { barcodeId: code } });
  assert.equal(lab.status, 200, JSON.stringify(lab.body));
  assert.equal(lab.body.sampleAccepted, false);
  assert.equal(lab.body.bookedBy.username, "citylab/sf1/f1/s1");
});

await check("a stale role name in userId books for yourself, not an error", async () => {
  const r = await call(bookingApi.NewBookingcontroller, { user: actors.s(), body: bookingBody({ userId: "subFranchisee" }) });
  assert.equal(r.status, 201, JSON.stringify(r.body));
});

await check("only the lab renames a login username", async () => {
  const r = await call(profileApi.sfUpdate, { user: actors.sf(), query: { _id: String(F) }, body: { username: "renamed-by-sf" } });
  assert.equal(r.status, 403);
  const lab = await call(profileApi.sfUpdate, { user: actors.admin(), query: { _id: String(F) }, body: { username: "citylab/sf1/f1" } });
  assert.equal(lab.status, 200);
});

/* -------------------------------------------------------- session payload */
await check("session payload hides secrets and the parent's money", async () => {
  const safe = toSafeSessionUser({
    _id: F,
    role: "franchisee",
    bookingWallet: 5,
    password: "x",
    refreshTokenHashes: ["h"],
    active_sessions: [{ session_token: "t" }],
    createdBy: { _id: SF, role: "superFranchisee", bookingWallet: 999, refreshTokenHashes: ["h"], withdrawalRequests: [{}], username: "sf" },
    tenantId: { _id: T, modelType: "4layer", adminDetails: { userId: { _id: A, pdfFormat: "reportFormat1", bookingWallet: 7, active_sessions: [{}], refreshTokenHashes: ["h"] } } },
  });
  assert.equal(safe.bookingWallet, 5);
  assert.equal(safe.password, undefined);
  assert.equal(safe.refreshTokenHashes, undefined);
  assert.equal(safe.active_sessions, undefined);
  assert.equal(safe.activeSessionCount, 1);
  assert.equal(safe.createdBy.role, "superFranchisee");
  assert.equal(safe.createdBy.bookingWallet, undefined);
  assert.equal(safe.createdBy.withdrawalRequests, undefined);
  assert.equal(safe.tenantId.adminDetails.userId.pdfFormat, "reportFormat1");
  assert.equal(safe.tenantId.adminDetails.userId.bookingWallet, undefined);
  assert.equal(safe.tenantId.adminDetails.userId.active_sessions, undefined);
});

await check("+2% on a 1300 test: the franchise pays 1326, the admin dashboard shows the 26", async () => {
  // a 1300 test given to the super franchisee at +2% (1326)
  const T1300 = new ObjectId();
  await db.collection(testCollection).insertOne({
    _id: T1300, Name: "Test 1300", Short_name: "T13", Price: 1300, final_price: 1300, sampleType: "EDTA", tenantId: T, bookingCode: 13,
    assignedPrices: [{ userId: SF, assignedBy: A, price: 1326, commission: 2 }],
  });
  await User.updateOne({ _id: SF }, { $inc: { bookingWallet: 5000 } });
  const sfWallet = await wallet(SF);
  const body = bookingBody();
  body.tableData = JSON.stringify([{ typeOfSample: "EDTA", confirmBarcodeId: `X${body.barcodeId}`, barcodeId: `X${body.barcodeId}`, testName: "Test 1300", ids: [{ id: String(T1300), collectionName: "test" }] }]);
  body.testIds = JSON.stringify([String(T1300)]);
  body.selectedItems = JSON.stringify([{ itemId: String(T1300), itemType: "test" }]);
  const r = await call(bookingApi.NewBookingcontroller, { user: actors.sf(), body });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(await wallet(SF), sfWallet - 1326, "the super franchisee pays its rate");
  const booked = await newBooking.findOne({ bookingId: body.barcodeId }).lean();
  assert.equal(booked.labCommission.total, 26, "2% of 1300 is the lab's commission");

  // the admin dashboard adds up every franchise booking that was not cancelled or rejected
  const counted = await newBooking.find({ tenantId: T, labCommission: { $exists: true }, status: { $nin: ["cancelled", "Cancelled", "canceled", "Canceled", "rejected", "Rejected"] } }).select("labCommission").lean();
  const expected = Math.round(counted.reduce((sum, b) => sum + b.labCommission.total, 0) * 100) / 100;
  assert.ok(counted.some((b) => b._id.equals(booked._id)));
  assert.ok(!counted.some((b) => b._id.equals(subBooking._id)), "the rejected booking is not counted");
  const dash = await call(bookingApi.getDashboardDataController, { user: actors.admin(), query: { range: "all_time" } });
  assert.equal(dash.status, 200, JSON.stringify(dash.body));
  const stats = (dash.body.data || dash.body).stats;
  assert.equal(stats.franchiseCommission, expected);
  assert.equal(stats.commissionBookings, counted.length);
});

await mongoose.connection.db.dropDatabase();
await mongoose.disconnect();
if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll franchise network checks passed");

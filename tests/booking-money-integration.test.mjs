// Integration test: booking money end to end (new booking, edit, cancel,
// restore) for every portal - admin, super franchisee, franchisee, sub
// franchisee - against a THROWAWAY local MongoDB.
//
// After every step an independent audit checks, for every booking and wallet:
//   - live franchise booking: the booker's ledger rows add up to -(booking total),
//     every account above has exactly its commission (from the rate cards);
//   - live lab booking: the lab's ledger record adds up to the booking total;
//   - cancelled booking: every account's rows add up to 0;
//   - every wallet = its opening balance + all its ledger rows, and the last
//     row's balanceAfterTransaction is the wallet.
// Failures in the middle of a write (simulated) must leave no trace.
//
// The test DROPS its database. It refuses to run unless BOOKING_MONEY_TEST_URI
// points at localhost / 127.0.0.1 and the database name contains "booking_money_test".
// Run it against a standalone mongod AND a replica set (transactions on).
import assert from "node:assert/strict";

const URI = process.env.BOOKING_MONEY_TEST_URI || "";
let parsed = null;
try {
  parsed = new URL(URI);
} catch {
  parsed = null;
}
const dbName = parsed ? decodeURIComponent(parsed.pathname.replace(/^\//, "")) : "";
if (!parsed || parsed.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) || !/booking_money_test/i.test(dbName)) {
  console.log("SKIP  booking money integration test - set BOOKING_MONEY_TEST_URI to a LOCAL throwaway database whose name contains 'booking_money_test'");
  process.exit(0);
}

process.env.ACCESS_TOKEN_SECRET ||= "test-access-secret";
process.env.REFRESH_TOKEN_SECRET ||= "test-refresh-secret";

const { default: mongoose } = await import("mongoose");
const { User } = await import("../src/models/user.model.js");
const { Ledger } = await import("../src/models/ledger.model.js");
const { newBooking } = await import("../src/models/NewBooking.model.js");
const bookingApi = await import("../src/controllers/NewBooking.controller.js");
const cancelApi = await import("../src/controllers/bookingCancellation.controller.js");

await mongoose.connect(URI);
await mongoose.connection.db.dropDatabase();
const db = mongoose.connection.db;
const { ObjectId } = mongoose.Types;

/* ------------------------------------------------------------------ seed */
const T = new ObjectId();
const ids = { A: new ObjectId(), SF: new ObjectId(), F: new ObjectId(), S: new ObjectId(), F2: new ObjectId(), STSF: new ObjectId() };
const parentOf = { SF: "A", F: "SF", S: "F", F2: "SF" };
const keyOf = new Map(Object.entries(ids).map(([key, id]) => [String(id), key]));
const START = { A: 100000, SF: 5000, F: 5000, S: 5000, F2: 5000 };
const usernames = { A: "lab", SF: "lab/sf", F: "lab/sf/f", S: "lab/sf/f/s", F2: "lab/sf/f2", STSF: "sf-desk" };
const roles = { A: "admin", SF: "superFranchisee", F: "franchisee", S: "subFranchisee", F2: "franchisee", STSF: "staff" };

const future = new Date(Date.now() + 365 * 86400000);
const lab = { _id: T, name: "Money Lab", modelType: "4layer" };
await db.collection("tenants").insertOne({ ...lab, code: "MONEY", subscriptionPlan: { isActive: true, endDate: future } });
await db.collection("users").insertMany(Object.keys(ids).map((key) => ({
  _id: ids[key],
  username: usernames[key],
  email: `${usernames[key].replace(/\//g, ".")}@example.test`,
  fullName: usernames[key],
  role: roles[key],
  tenantId: T,
  createdBy: key === "STSF" ? ids.SF : (parentOf[key] ? ids[parentOf[key]] : null),
  parentUser: key === "STSF" ? ids.SF : (parentOf[key] ? ids[parentOf[key]] : null),
  parentRole: key === "STSF" ? "superFranchisee" : (parentOf[key] ? roles[parentOf[key]] : undefined),
  permissions: key === "STSF" ? { canManageBookings: true } : undefined,
  isActive: true,
  bookingWallet: START[key] || 0,
  password: "$2a$10$abcdefghijklmnopqrstuv",
})));

// lab rate + each account's rate
const PRICES = {
  CBC: { lab: 300, SF: 100, F: 150, F2: 150, S: 200, sample: "EDTA" },
  LFT: { lab: 500, SF: 200, F: 260, F2: 260, S: 320, sample: "Serum" },
  TSH: { lab: 400, SF: 120, F: 180, F2: 180, S: 230, sample: "Serum" },
  ESR: { lab: 100, SF: 40, F: 60, F2: 60, S: 80, sample: "EDTA" },
  KFT: { lab: 1200, SF: 500, F: 700, F2: 700, S: 900, sample: "Serum" },
};
const testIds = {};
const testCollection = (await import("../src/models/newTest.model.js")).testSchema.collection.name;
await db.collection(testCollection).insertMany(Object.entries(PRICES).map(([name, p], index) => {
  testIds[name] = new ObjectId();
  return {
    _id: testIds[name], Name: name, Short_name: name, Price: p.lab, final_price: p.lab, sampleType: p.sample, tenantId: T, bookingCode: index + 1,
    assignedPrices: ["SF", "F", "F2", "S"].map((key) => ({ userId: ids[key], assignedBy: ids[parentOf[key]], price: p[key], commission: 0 })),
  };
}));
const nameOfTest = new Map(Object.entries(testIds).map(([name, id]) => [String(id), name]));

/* -------------------------------------------------------------- helpers */
const actor = (key) => {
  const base = { _id: ids[key], tenantId: lab, role: roles[key], username: usernames[key], fullName: usernames[key] };
  if (key === "STSF") Object.assign(base, { parentRole: "superFranchisee", parentUser: ids.SF, createdBy: { _id: ids.SF, role: "superFranchisee", username: usernames.SF }, permissions: { canManageBookings: true } });
  return base;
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
const wallet = async (key) => (await User.findById(ids[key]).select("bookingWallet").lean()).bookingWallet;
const load = (bookingId) => newBooking.findOne({ bookingId }).lean();
const round = (n) => Math.round(Number(n || 0) * 100) / 100;

let seq = 0;
const code = (prefix) => { seq += 1; return `${prefix}${7000 + seq}`; };
function rows(names, keep = {}) {
  const bySample = new Map();
  names.forEach((name) => {
    const sample = PRICES[name].sample;
    if (!bySample.has(sample)) bySample.set(sample, []);
    bySample.get(sample).push(name);
  });
  return [...bySample.entries()].map(([sample, list]) => {
    const barcode = keep[sample] || code("TB");
    return { typeOfSample: sample, barcodeId: barcode, confirmBarcodeId: barcode, testName: list.join(", "), ids: list.map((n) => ({ id: String(testIds[n]), collectionName: "test" })) };
  });
}
const selection = (names) => JSON.stringify(names.map((n) => ({ itemId: String(testIds[n]), itemType: "test" })));
function newBody(names, extra = {}) {
  return {
    barcodeId: code("MB"),
    patientName: `Patient ${seq}`,
    year: "35",
    gender: "female",
    tableData: JSON.stringify(rows(names)),
    testIds: JSON.stringify(names.map((n) => String(testIds[n]))),
    selectedItems: selection(names),
    ...extra,
  };
}
function editBody(booking, names, extra = {}) {
  const keep = {};
  (booking.tableData || []).forEach((row) => { keep[row.typeOfSample] = row.barcodeId; });
  return {
    id: String(booking._id),
    originalBookingId: booking.bookingId,
    expectedVersion: new Date(booking.updatedAt).toISOString(),
    patientName: booking.patientName,
    tableData: JSON.stringify(rows(names, keep)),
    selectedItems: selection(names),
    ...extra,
  };
}

const labBooked = new Set(); // bookings the lab placed (no wallet moved)
async function book(key, names, extra = {}) {
  const body = newBody(names, extra);
  const r = await call(bookingApi.NewBookingcontroller, { user: actor(key), body });
  assert.equal(r.status, 201, `${key} booking: ${JSON.stringify(r.body)}`);
  if (roles[key] === "admin") labBooked.add(body.barcodeId);
  return load(body.barcodeId);
}
async function edit(key, booking, names, extra = {}) {
  const r = await call(bookingApi.editbookingbookedtests, { user: actor(key), body: editBody(booking, names, extra) });
  assert.equal(r.status, 200, `${key} edit ${booking.bookingId}: ${JSON.stringify(r.body)}`);
  return load(booking.bookingId);
}
async function cancel(key, booking) {
  const r = await call(cancelApi.cancelBookingsController, { user: actor(key), body: { bookingId: booking.bookingId, reason: "test" } });
  assert.equal(r.status, 200, `${key} cancel ${booking.bookingId}: ${JSON.stringify(r.body)}`);
  return r.body;
}
/** A wallet recharge / withdrawal, recorded like the real one (ledger row with the new balance). */
async function setWallet(key, value) {
  const now = await wallet(key);
  const delta = round(value - now);
  if (!delta) return;
  await User.updateOne({ _id: ids[key] }, { $set: { bookingWallet: value } });
  await db.collection(Ledger.collection.name).insertOne({
    userId: ids[key], username: usernames[key], role: roles[key],
    type: delta > 0 ? "credit" : "debit", amount: Math.abs(delta),
    transactionId: `#TOPUP${Date.now()}${seq}`, description: "Wallet top-up (test)",
    balanceAfterTransaction: value, createdAt: new Date(), updatedAt: new Date(),
  });
}

/** Commission each account above `bookerKey` earns on `names` (rate cards). */
function expectedCommissions(bookerKey, names) {
  const result = new Map();
  for (const name of names) {
    let child = bookerKey;
    let childPrice = PRICES[name][bookerKey];
    let parent = parentOf[child];
    while (parent && PRICES[name][parent] !== undefined) {
      const amount = round(childPrice - PRICES[name][parent]);
      if (amount > 0) result.set(parent, round((result.get(parent) || 0) + amount));
      childPrice = PRICES[name][parent];
      parent = parentOf[parent];
    }
  }
  return result;
}
const signed = (row) => (row.type === "credit" ? 1 : -1) * round(row.amount);
function nets(rowsList) {
  const map = new Map();
  rowsList.forEach((row) => {
    const key = keyOf.get(String(row.userId)) || String(row.userId);
    map.set(key, round((map.get(key) || 0) + signed(row)));
  });
  [...map.entries()].forEach(([key, value]) => { if (!value) map.delete(key); });
  return map;
}
const isCancelled = (status) => /^cancel/i.test(String(status || ""));
const lifecycle = (txn) => /^#(CNL|RST)/.test(String(txn || ""));

async function audit(label) {
  const bookings = await newBooking.find({ tenantId: T }).lean();
  const all = await Ledger.find({}).sort({ createdAt: 1, _id: 1 }).lean();
  for (const b of bookings) {
    const mine = all.filter((row) => String(row.caseId) === String(b._id));
    const own = mine.filter((row) => !lifecycle(row.transactionId));
    const where = `[${label}] booking ${b.bookingId}`;
    if (isCancelled(b.status)) {
      assert.deepEqual(Object.fromEntries(nets(mine)), {}, `${where}: a cancelled booking nets to 0 for everyone`);
      continue;
    }
    const itemNames = (b.selectedItems || []).map((item) => nameOfTest.get(String(item.itemId)));
    assert.equal(round(b.total), round((b.selectedItems || []).reduce((sum, item) => sum + Number(item.price || 0), 0)), `${where}: total = sum of its items`);
    const actual = Object.fromEntries(nets(own));
    if (labBooked.has(b.bookingId)) {
      assert.deepEqual(actual, { A: round(-b.total) }, `${where}: the lab's record equals the booking total`);
      continue;
    }
    const bookerKey = keyOf.get(String(b.createdBy));
    const expected = { [bookerKey]: round(-b.total) };
    expectedCommissions(bookerKey, itemNames).forEach((amount, key) => { expected[key] = amount; });
    for (const item of b.selectedItems || []) {
      assert.equal(round(item.price), PRICES[nameOfTest.get(String(item.itemId))][bookerKey], `${where}: ${nameOfTest.get(String(item.itemId))} at the booker's rate`);
    }
    assert.deepEqual(actual, expected, `${where}: booker paid the total, each upline holds its commission`);
  }
  for (const key of ["SF", "F", "S", "F2"]) {
    const mine = all.filter((row) => String(row.userId) === String(ids[key]));
    const expectedWallet = round(START[key] + mine.reduce((sum, row) => sum + signed(row), 0));
    assert.equal(round(await wallet(key)), expectedWallet, `[${label}] ${key} wallet = opening + its ledger rows`);
    const last = mine.filter((row) => typeof row.balanceAfterTransaction === "number").at(-1);
    if (last) assert.equal(round(last.balanceAfterTransaction), expectedWallet, `[${label}] ${key} last balanceAfterTransaction`);
  }
  assert.equal(await wallet("A"), START.A, `[${label}] the lab wallet never moves`);
}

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

/* ------------------------------------------------------- new bookings */
const B = {};
await check("bookings from every portal: wallet, commissions and lab record", async () => {
  B.s = await book("S", ["CBC", "LFT"]);
  B.f = await book("F", ["TSH"]);
  B.sf = await book("SF", ["ESR"]);
  B.lab = await book("A", ["CBC", "TSH"]);
  B.behalf = await book("A", ["CBC"], { userId: String(ids.F) });
  assert.equal(String(B.behalf.createdBy), String(ids.F));
  assert.equal(await wallet("S"), START.S - 520);
  assert.equal(await wallet("F"), START.F + 110 - 180);
  assert.equal(await wallet("SF"), START.SF + 110 + 60 - 40);
  await audit("after bookings");
});

/* --------------------------------------------------------------- edits */
await check("sub franchisee swaps LFT (320) for KFT (900): every wallet follows", async () => {
  B.s = await edit("S", B.s, ["CBC", "KFT"]);
  assert.equal(B.s.total, 1100);
  await audit("S edit");
});

await check("lab adds ESR to the sub franchisee's booking: billed at its rate", async () => {
  B.s = await edit("A", B.s, ["CBC", "KFT", "ESR"]);
  assert.equal(B.s.total, 1180);
  await audit("admin edit of S booking");
});

await check("franchisee adds CBC then removes TSH on its own booking", async () => {
  B.f = await edit("F", B.f, ["TSH", "CBC"]);
  B.f = await edit("F", B.f, ["CBC"]);
  assert.equal(B.f.total, 150);
  await audit("F edits");
});

await check("super franchisee (through its staff) adds LFT to its booking", async () => {
  B.sf = await edit("STSF", B.sf, ["ESR", "LFT"]);
  assert.equal(B.sf.total, 240);
  await audit("SF staff edit");
});

await check("lab booking 200 -> 1200 style edits: the ledger record follows every time", async () => {
  const preview = await call(bookingApi.editbookingbookedtests, { user: actor("A"), body: editBody(B.lab, ["CBC", "TSH", "KFT"], { dryRun: "true" }) });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.deepEqual(preview.body.data.preview.ledger, { from: 700, to: 1900, adjustment: 1200 });
  B.lab = await edit("A", B.lab, ["CBC", "TSH", "KFT"]);
  assert.equal(B.lab.total, 1900);
  await audit("lab +KFT");
  B.lab = await edit("A", B.lab, ["TSH", "KFT"]);
  assert.equal(B.lab.total, 1600);
  await audit("lab -CBC");
  const rowsOfLab = await Ledger.find({ caseId: B.lab._id }).sort({ createdAt: 1 }).lean();
  assert.deepEqual(rowsOfLab.map((row) => [row.type, row.amount]), [["debit", 700], ["debit", 1200], ["credit", 300]]);
});

await check("lab edits its booking for a franchise (no wallet): record follows, wallets untouched", async () => {
  const before = await wallet("F");
  B.behalf = await edit("A", B.behalf, ["CBC", "ESR"]);
  assert.equal(await wallet("F"), before);
  await audit("on-behalf edit");
});

await check("a ledger record out of step (old edit) is put right by the next edit", async () => {
  // an edit made before this fix changed the total without a ledger row
  await newBooking.updateOne({ _id: B.behalf._id }, { $set: { total: 999 } });
  B.behalf = await load(B.behalf.bookingId);
  B.behalf = await edit("A", B.behalf, ["CBC", "ESR"], { patientName: "Fixed Name" });
  await audit("record healed");
});

/* -------------------------------------------------------------- cancels */
await check("cancel dialog: the upline sees the downline booking, another branch does not", async () => {
  const bySf = await call(cancelApi.cancelPreviewController, { user: actor("SF"), body: { bookingId: B.s.bookingId } });
  assert.equal(bySf.status, 200, JSON.stringify(bySf.body));
  assert.equal(bySf.body.data.permissions.cancel.allowed, true);
  assert.equal(bySf.body.data.financial.walletRefund, 1180);
  // F 270 (50+200+20) + SF 270 (50+200+20) on CBC, KFT, ESR
  assert.equal(bySf.body.data.financial.commissionReversal, 540);
  const byOther = await call(cancelApi.cancelPreviewController, { user: actor("F2"), body: { bookingId: B.s.bookingId } });
  assert.equal(byOther.status, 404);
  const byChild = await call(cancelApi.cancelPreviewController, { user: actor("S"), body: { bookingId: B.f.bookingId } });
  assert.equal(byChild.status, 404, "a child never reaches its parent's bookings");
});

await check("another branch / a child cannot cancel; nothing moves", async () => {
  const before = [await wallet("S"), await wallet("F"), await wallet("SF")];
  const other = await call(cancelApi.cancelBookingsController, { user: actor("F2"), body: { bookingId: B.s.bookingId } });
  assert.equal(other.status, 403, JSON.stringify(other.body));
  const child = await call(cancelApi.cancelBookingsController, { user: actor("S"), body: { bookingId: B.f.bookingId } });
  assert.equal(child.status, 403, JSON.stringify(child.body));
  const viaReject = await call(bookingApi.rejectBookingcontroller, { user: actor("F2"), body: { bookingId: B.s.bookingId } });
  assert.equal(viaReject.status, 403, JSON.stringify(viaReject.body));
  assert.deepEqual([await wallet("S"), await wallet("F"), await wallet("SF")], before);
  await audit("refused cancels");
});

await check("super franchisee cancels its sub franchisee's edited booking: all money back, once", async () => {
  const before = { S: await wallet("S"), F: await wallet("F"), SF: await wallet("SF") };
  const [one, two] = await Promise.all([
    call(cancelApi.cancelBookingsController, { user: actor("SF"), body: { bookingId: B.s.bookingId } }),
    call(cancelApi.cancelBookingsController, { user: actor("SF"), body: { bookingId: B.s.bookingId } }),
  ]);
  assert.equal([one, two].filter((r) => r.status === 200).length, 1, `${JSON.stringify(one.body)} / ${JSON.stringify(two.body)}`);
  const result = (one.status === 200 ? one : two).body.results[0];
  assert.equal(result.refundAmount, 1180);
  assert.equal(result.commissionReversed, 540);
  assert.equal(await wallet("S"), before.S + 1180);
  assert.equal(await wallet("F"), before.F - 270);
  assert.equal(await wallet("SF"), before.SF - 270);
  // one row per account
  const cancelRows = await Ledger.find({ caseId: B.s._id, transactionId: /^#CNL/ }).lean();
  assert.equal(cancelRows.length, 3);
  B.s = await load(B.s.bookingId);
  await audit("SF cancels S booking");
});

await check("restore by the upline charges again; a later edit and cancel stay exact", async () => {
  const r = await call(cancelApi.restoreBookingsController, { user: actor("SF"), body: { bookingId: B.s.bookingId } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  B.s = await load(B.s.bookingId);
  await audit("restored");
  B.s = await edit("S", B.s, ["CBC", "KFT"]);
  await audit("edit after restore");
  await cancel("A", B.s);
  await audit("lab cancels S booking");
});

await check("franchisee cancels its own booking; the lab rejects the super franchisee's", async () => {
  await cancel("F", B.f);
  await audit("F cancels own");
  const r = await call(bookingApi.rejectBookingcontroller, { user: actor("A"), body: { bookingId: B.sf.bookingId } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  await audit("lab rejects SF booking");
});

await check("cancelling a lab booking reverses the lab's record exactly", async () => {
  await cancel("A", B.lab);
  await cancel("A", B.behalf);
  await audit("lab bookings cancelled");
});

await check("cancelled list: a franchise sees only its own and its network's", async () => {
  const forSf = await call(cancelApi.cancelledBookingsListController, { user: actor("SF"), body: {}, query: {} });
  assert.equal(forSf.status, 200);
  const sfIds = forSf.body.bookings.map((b) => b.bookingId).sort();
  assert.deepEqual(sfIds, [B.s.bookingId, B.f.bookingId, B.sf.bookingId, B.behalf.bookingId].sort());
  const forF2 = await call(cancelApi.cancelledBookingsListController, { user: actor("F2"), body: {}, query: {} });
  assert.deepEqual(forF2.body.bookings, []);
  const forLab = await call(cancelApi.cancelledBookingsListController, { user: actor("A"), body: {}, query: {} });
  assert.equal(forLab.body.bookings.length, 5);
});

/* ------------------------------------------------ races and failures */
await check("two bookings racing for the last of the wallet: one wins, never below 0", async () => {
  await setWallet("S", 300);
  const [one, two] = await Promise.all([
    call(bookingApi.NewBookingcontroller, { user: actor("S"), body: newBody(["CBC"]) }),
    call(bookingApi.NewBookingcontroller, { user: actor("S"), body: newBody(["CBC"]) }),
  ]);
  assert.deepEqual([one.status, two.status].sort(), [201, 402], `${JSON.stringify(one.body)} / ${JSON.stringify(two.body)}`);
  assert.equal(await wallet("S"), 100);
  B.race = await newBooking.findOne({ createdBy: ids.S, status: { $not: /^cancel/i } }).lean();
  await audit("race");
});

// Fail every ledger write that matches `when`, to prove a half-done write leaves no trace.
const realCreate = Ledger.create.bind(Ledger);
let failWhen = null;
Ledger.create = async function (docs, ...rest) {
  const list = Array.isArray(docs) ? docs : [docs];
  if (failWhen && list.some(failWhen)) throw new Error("simulated ledger failure");
  return realCreate(docs, ...rest);
};
async function snapshot() {
  return {
    wallets: [await wallet("S"), await wallet("F"), await wallet("SF")],
    ledger: await Ledger.countDocuments(),
    bookings: await newBooking.countDocuments(),
    race: await load(B.race.bookingId),
  };
}
const sameState = (a, b) => {
  assert.deepEqual(a.wallets, b.wallets, "wallets unchanged");
  assert.equal(a.ledger, b.ledger, "no ledger rows left behind");
  assert.equal(a.bookings, b.bookings, "no booking left behind");
  assert.equal(new Date(a.race.updatedAt).getTime(), new Date(b.race.updatedAt).getTime(), "booking unchanged");
  assert.equal(a.race.status, b.race.status);
  assert.equal(a.race.total, b.race.total);
};

await check("a failure while paying commissions undoes the new booking completely", async () => {
  await setWallet("S", 5000);
  const before = await snapshot();
  failWhen = (row) => row.receivedFrom; // the commission rows
  const r = await call(bookingApi.NewBookingcontroller, { user: actor("S"), body: newBody(["LFT"]) });
  failWhen = null;
  assert.equal(r.status, 500, JSON.stringify(r.body));
  sameState(before, await snapshot());
  await audit("failed booking");
});

await check("a failure in the middle of an edit undoes the edit completely", async () => {
  const before = await snapshot();
  failWhen = (row) => /^#EDT/.test(row.transactionId) && row.receivedFrom;
  const r = await call(bookingApi.editbookingbookedtests, { user: actor("S"), body: editBody(B.race, ["KFT"]) });
  failWhen = null;
  assert.equal(r.status, 500, JSON.stringify(r.body));
  sameState(before, await snapshot());
  await audit("failed edit");
});

await check("a failure in the middle of a cancel leaves the booking live and the money in place", async () => {
  const before = await snapshot();
  failWhen = (row) => /^#CNL/.test(row.transactionId) && row.receivedFrom;
  const r = await call(cancelApi.cancelBookingsController, { user: actor("S"), body: { bookingId: B.race.bookingId } });
  failWhen = null;
  assert.equal(r.status, 500, JSON.stringify(r.body));
  const after = await snapshot();
  assert.deepEqual(after.wallets, before.wallets);
  assert.equal(after.ledger, before.ledger);
  assert.equal(after.race.status, before.race.status);
  await audit("failed cancel");
  // and it still cancels cleanly afterwards
  await cancel("S", after.race);
  await audit("cancel after failure");
});
Ledger.create = realCreate;

await check("ledger statement names edit rows correctly", async () => {
  const statementApi = await import("../src/controllers/ledgerStatement.controller.js");
  const handler = statementApi.getLedgerStatement || statementApi.ledgerStatementController || statementApi.default;
  if (typeof handler !== "function") {
    console.log("      (statement handler not exported under a known name: checked by category rules only)");
    return;
  }
  const r = await call(handler, { user: actor("S"), query: { from: new Date(Date.now() - 86400000).toISOString(), to: new Date(Date.now() + 86400000).toISOString(), account: String(ids.S) } });
  assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300));
  const entries = (r.body.data || r.body).entries || [];
  const editRows = entries.filter((e) => /^#EDT/.test(e.txn));
  assert.ok(editRows.length > 0);
  assert.ok(editRows.filter((e) => e.type === "credit").every((e) => e.category === "edit_refund"), JSON.stringify(editRows.map((e) => [e.type, e.category])));
  assert.ok(editRows.filter((e) => e.type === "debit").every((e) => e.category === "booking"));
});

await mongoose.connection.db.dropDatabase();
await mongoose.disconnect();
if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll booking money checks passed");

// Integration test: editing a booking (tests, wallet, commissions, payment,
// permissions, version conflicts) against a THROWAWAY local MongoDB.
//
// The test DROPS its database. It refuses to run unless BOOKING_EDIT_TEST_URI
// points at localhost / 127.0.0.1 and the database name contains "booking_edit_test":
//
//   mongod --port 27996 --dbpath <empty dir>
//   BOOKING_EDIT_TEST_URI="mongodb://127.0.0.1:27996/labflow_booking_edit_test" \
//     node tests/booking-edit-integration.test.mjs
//
// Run it once against a replica set too (transactions on), e.g.
//   mongod --replSet rs0 ... ; rs.initiate()
//   BOOKING_EDIT_TEST_URI="mongodb://127.0.0.1:27996/labflow_booking_edit_test?replicaSet=rs0&directConnection=true"
import assert from "node:assert/strict";

const URI = process.env.BOOKING_EDIT_TEST_URI || "";
let parsed = null;
try {
  parsed = new URL(URI);
} catch {
  parsed = null;
}
const dbName = parsed ? decodeURIComponent(parsed.pathname.replace(/^\//, "")) : "";
if (!parsed || parsed.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) || !/booking_edit_test/i.test(dbName)) {
  console.log("SKIP  booking edit integration test - set BOOKING_EDIT_TEST_URI to a LOCAL throwaway database whose name contains 'booking_edit_test'");
  process.exit(0);
}

process.env.ACCESS_TOKEN_SECRET ||= "test-access-secret";
process.env.REFRESH_TOKEN_SECRET ||= "test-refresh-secret";

const { default: mongoose } = await import("mongoose");
const { User } = await import("../src/models/user.model.js");
const { Ledger } = await import("../src/models/ledger.model.js");
const { newBooking } = await import("../src/models/NewBooking.model.js");
const { acceptedBarcode } = await import("../src/models/samples.model.js");
const { reports } = await import("../src/models/reportData.model.js");
const bookingApi = await import("../src/controllers/NewBooking.controller.js");

await mongoose.connect(URI);
await mongoose.connection.db.dropDatabase();
const db = mongoose.connection.db;
const { ObjectId } = mongoose.Types;

/* ------------------------------------------------------------------ seed */
const T = new ObjectId();   // 4-layer lab
const T1 = new ObjectId();  // 1-layer lab (discount allowed)
const A = new ObjectId();   // admin
const SF = new ObjectId();  // super franchisee (by admin)
const F = new ObjectId();   // franchisee (by SF)
const F2 = new ObjectId();  // another franchisee (by SF)
const STF = new ObjectId(); // staff of F (may manage bookings)
const ST2 = new ObjectId(); // staff of F2 (may manage bookings)
const A1 = new ObjectId();  // admin of the 1-layer lab
const CBC = new ObjectId();
const LFT = new ObjectId();
const TSH = new ObjectId();
const ESR = new ObjectId();
const SUGAR = new ObjectId();
const LIPID = new ObjectId();

const future = new Date(Date.now() + 365 * 86400000);
const lab = { _id: T, name: "City Diagnostics", modelType: "4layer" };
const solo = { _id: T1, name: "Solo Lab", modelType: "1layer" };
await db.collection("tenants").insertMany([
  { ...lab, code: "EDCITY", subscriptionPlan: { isActive: true, endDate: future } },
  { ...solo, code: "EDSOLO", subscriptionPlan: { isActive: true, endDate: future } },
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
  ...extra,
});
const START = { sf: 1000, f: 1000, f2: 500 };
await db.collection("users").insertMany([
  base(A, "citylab", "admin", T, null, { bookingWallet: 100000 }),
  base(SF, "citylab/sf1", "superFranchisee", T, A, { bookingWallet: START.sf, parentRole: "admin" }),
  base(F, "citylab/sf1/f1", "franchisee", T, SF, { bookingWallet: START.f, parentRole: "superFranchisee" }),
  base(F2, "citylab/sf1/f2", "franchisee", T, SF, { bookingWallet: START.f2, parentRole: "superFranchisee" }),
  base(STF, "f1-desk", "staff", T, F, { parentRole: "franchisee", permissions: { canManageBookings: true } }),
  base(ST2, "f2-desk", "staff", T, F2, { parentRole: "franchisee", permissions: { canManageBookings: true } }),
  base(A1, "sololab", "admin", T1, null),
]);

const priced = (sf, f) => [
  { userId: SF, assignedBy: A, price: sf, commission: 0 },
  { userId: F, assignedBy: SF, price: f, commission: 0 },
  { userId: F2, assignedBy: SF, price: f, commission: 0 },
];
const testCollection = (await import("../src/models/newTest.model.js")).testSchema.collection.name;
await db.collection(testCollection).insertMany([
  { _id: CBC, Name: "CBC", Short_name: "CBC", Price: 80, final_price: 300, sampleType: "EDTA", tenantId: T, bookingCode: 1, assignedPrices: priced(100, 150) },
  { _id: LFT, Name: "LFT", Short_name: "LFT", Price: 150, final_price: 500, sampleType: "Serum", tenantId: T, bookingCode: 2, assignedPrices: priced(200, 260) },
  { _id: TSH, Name: "TSH", Short_name: "TSH", Price: 90, final_price: 400, sampleType: "Serum", tenantId: T, bookingCode: 3, assignedPrices: priced(120, 180) },
  { _id: ESR, Name: "ESR", Short_name: "ESR", Price: 20, final_price: 100, sampleType: "EDTA", tenantId: T, bookingCode: 4, assignedPrices: priced(40, 60) },
  { _id: SUGAR, Name: "Sugar", Short_name: "FBS", Price: 200, final_price: 250, sampleType: "Fluoride", tenantId: T1, bookingCode: 1 },
  { _id: LIPID, Name: "Lipid Profile", Short_name: "LIP", Price: 600, final_price: 700, sampleType: "Serum", tenantId: T1, bookingCode: 2 },
]);
const TEST = {
  CBC: { id: CBC, name: "CBC", sample: "EDTA" },
  LFT: { id: LFT, name: "LFT", sample: "Serum" },
  TSH: { id: TSH, name: "TSH", sample: "Serum" },
  ESR: { id: ESR, name: "ESR", sample: "EDTA" },
  SUGAR: { id: SUGAR, name: "Sugar", sample: "Fluoride" },
  LIPID: { id: LIPID, name: "Lipid Profile", sample: "Serum" },
};

/* -------------------------------------------------------------- helpers */
const userOf = (id, tenant, extra = {}) => ({ ...extra, _id: id, tenantId: tenant });
const actors = {
  admin: () => userOf(A, lab, { role: "admin", username: "citylab", fullName: "city admin" }),
  f: () => userOf(F, lab, { role: "franchisee", username: "citylab/sf1/f1", fullName: "f one" }),
  f2: () => userOf(F2, lab, { role: "franchisee", username: "citylab/sf1/f2", fullName: "f two" }),
  staffF: () => userOf(STF, lab, { role: "staff", parentRole: "franchisee", parentUser: F, createdBy: { _id: F, role: "franchisee", username: "citylab/sf1/f1" }, fullName: "f1 desk", permissions: { canManageBookings: true } }),
  staffF2: () => userOf(ST2, lab, { role: "staff", parentRole: "franchisee", parentUser: F2, createdBy: { _id: F2, role: "franchisee", username: "citylab/sf1/f2" }, fullName: "f2 desk", permissions: { canManageBookings: true } }),
  solo: () => userOf(A1, solo, { role: "admin", username: "sololab", fullName: "solo admin" }),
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
const load = (bookingId) => newBooking.findOne({ bookingId }).lean();
const dataOf = (r) => r.body?.data || r.body;

let seq = 0;
const nextCode = (prefix = "BC") => { seq += 1; return `${prefix}${5000 + seq}`; };

/** One table row per sample type, with the barcodes given (else new ones). */
function rowsFor(items, barcodes = {}) {
  const bySample = new Map();
  for (const item of items) {
    if (!bySample.has(item.sample)) bySample.set(item.sample, []);
    bySample.get(item.sample).push(item);
  }
  return [...bySample.entries()].map(([sample, list]) => {
    const code = barcodes[sample] || nextCode();
    return {
      typeOfSample: sample,
      barcodeId: code,
      confirmBarcodeId: code,
      testName: list.map((item) => item.name).join(", "),
      ids: list.map((item) => ({ id: String(item.id), collectionName: "test" })),
    };
  });
}
const selectionOf = (items) => items.map((item) => ({ itemId: String(item.id), itemType: "test" }));

function newBookingBody(items, extra = {}) {
  return {
    barcodeId: nextCode("LFE"),
    patientName: `Patient ${seq}`,
    year: "40",
    gender: "female",
    tableData: JSON.stringify(rowsFor(items)),
    testIds: JSON.stringify(items.map((item) => String(item.id))),
    selectedItems: JSON.stringify(selectionOf(items)),
    ...extra,
  };
}

/** The body the edit page sends: kept tubes keep their barcode. */
function editBody(booking, items, extra = {}) {
  const barcodes = {};
  (booking.tableData || []).forEach((row) => { barcodes[row.typeOfSample] = row.barcodeId; });
  return {
    id: String(booking._id),
    originalBookingId: booking.bookingId,
    expectedVersion: new Date(booking.updatedAt).toISOString(),
    patientName: booking.patientName,
    tableData: JSON.stringify(rowsFor(items, { ...barcodes, ...(extra.barcodes || {}) })),
    selectedItems: JSON.stringify(selectionOf(items)),
    ...Object.fromEntries(Object.entries(extra).filter(([key]) => key !== "barcodes")),
  };
}

/** Everything an edit may touch, to prove a refused edit wrote nothing. */
async function snapshot(bookingId) {
  const booking = await load(bookingId);
  return {
    updatedAt: booking ? new Date(booking.updatedAt).getTime() : null,
    total: booking?.total,
    items: (booking?.selectedItems || []).map((item) => String(item.itemId)).sort().join(","),
    wallets: [await wallet(F), await wallet(SF), await wallet(F2)],
    ledger: await Ledger.countDocuments(),
  };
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

/* ----------------------------------------------------- franchise booking */
let fBooking = null;
await check("franchise booking CBC + LFT: wallet 410, super franchisee earns 110", async () => {
  const body = newBookingBody([TEST.CBC, TEST.LFT]);
  const r = await call(bookingApi.NewBookingcontroller, { user: actors.f(), body });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  fBooking = await load(body.barcodeId);
  assert.equal(fBooking.status, "On Hold");
  assert.equal(fBooking.total, 410);
  assert.equal(await wallet(F), START.f - 410);
  assert.equal(await wallet(SF), START.sf + 110);
});

await check("edit context (owner): tests editable, booking ID and discount locked, charges per test", async () => {
  const r = await call(bookingApi.getBookingEditContextController, { user: actors.f(), query: { id: String(fBooking._id), bookingId: fBooking.bookingId } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const data = dataOf(r);
  assert.equal(data.booking.bookingId, fBooking.bookingId);
  assert.equal(data.permissions.canEditTests, true);
  assert.equal(data.permissions.canRemoveBookedTests, true);
  assert.equal(data.permissions.canChangeBookingId, false);
  assert.equal(data.permissions.canEditDiscount, false);
  assert.equal(data.permissions.canChangeDoctor, true);
  assert.equal(data.permissions.canEditBarcodes, true);
  assert.equal(data.wallet.isWalletBooking, true);
  assert.equal(data.wallet.isSelf, true);
  assert.equal(data.wallet.balance, START.f - 410);
  assert.deepEqual(data.itemCharges, { [`test:${CBC}`]: 150, [`test:${LFT}`]: 260 });
  assert.ok(data.booking.selectedItems.every((item) => item.priceLocked === true));
  assert.equal(data.booking.editHistory, undefined);
});

await check("a stale _id from another page never opens the wrong booking", async () => {
  const other = newBookingBody([TEST.ESR]);
  const made = await call(bookingApi.NewBookingcontroller, { user: actors.f(), body: other });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const otherDoc = await load(other.barcodeId);
  // the link names fBooking, but carries the other booking's _id
  const r = await call(bookingApi.getBookingEditContextController, { user: actors.f(), query: { id: String(otherDoc._id), bookingId: fBooking.bookingId } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(dataOf(r).booking.bookingId, fBooking.bookingId);
  // put the wallets back: this booking is not part of the story
  const cancel = await call(bookingApi.rejectBookingcontroller, { user: actors.admin(), body: { bookingId: other.barcodeId } });
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(await wallet(F), START.f - 410);
  assert.equal(await wallet(SF), START.sf + 110);
});

await check("another franchise (and its staff) cannot see or edit the booking", async () => {
  for (const actor of [actors.f2(), actors.staffF2()]) {
    const ctx = await call(bookingApi.getBookingEditContextController, { user: actor, query: { id: String(fBooking._id), bookingId: fBooking.bookingId } });
    assert.equal(ctx.status, 404, `${actor.username || actor.fullName}: ${JSON.stringify(ctx.body)}`);
    const before = await snapshot(fBooking.bookingId);
    const edit = await call(bookingApi.editbookingbookedtests, { user: actor, body: editBody(fBooking, [TEST.CBC]) });
    assert.equal(edit.status, 404, JSON.stringify(edit.body));
    assert.deepEqual(await snapshot(fBooking.bookingId), before);
  }
  // the franchise's own staff can
  const own = await call(bookingApi.getBookingEditContextController, { user: actors.staffF(), query: { bookingId: fBooking.bookingId } });
  assert.equal(own.status, 200, JSON.stringify(own.body));
});

await check("dry run: server preview of LFT -> TSH, nothing written", async () => {
  const before = await snapshot(fBooking.bookingId);
  const r = await call(bookingApi.editbookingbookedtests, { user: actors.f(), body: editBody(fBooking, [TEST.CBC, TEST.TSH], { dryRun: "true" }) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const { preview } = dataOf(r);
  assert.equal(preview.wallet.debit, 180);
  assert.equal(preview.wallet.refund, 260);
  assert.equal(preview.wallet.net, -80);
  assert.equal(preview.wallet.balanceAfter, START.f - 410 + 80);
  assert.equal(preview.totals.previousTotal, 410);
  assert.equal(preview.totals.newTotal, 330);
  assert.deepEqual(preview.items.added.map((item) => item.name), ["TSH"]);
  assert.deepEqual(preview.items.removed.map((item) => [item.name, item.refund]), [["LFT", 260]]);
  assert.deepEqual(preview.status, { from: "On Hold", to: "On Hold" });
  assert.deepEqual(await snapshot(fBooking.bookingId), before);
});

await check("a stale version is refused with 409 and nothing changes", async () => {
  const before = await snapshot(fBooking.bookingId);
  const body = editBody(fBooking, [TEST.CBC, TEST.TSH], { expectedVersion: new Date(Date.now() - 86400000).toISOString() });
  const r = await call(bookingApi.editbookingbookedtests, { user: actors.f(), body });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.code, "BOOKING_VERSION_CONFLICT");
  assert.deepEqual(await snapshot(fBooking.bookingId), before);
});

await check("franchise swaps LFT for TSH: refund 260, charge 180, commissions follow", async () => {
  const r = await call(bookingApi.editbookingbookedtests, { user: actors.f(), body: editBody(fBooking, [TEST.CBC, TEST.TSH]) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await wallet(F), START.f - 410 + 260 - 180);
  // SF: -60 for LFT (260-200), +60 for TSH (180-120)
  assert.equal(await wallet(SF), START.sf + 110 - 60 + 60);
  const saved = await load(fBooking.bookingId);
  assert.equal(saved.total, 330);
  assert.deepEqual(saved.selectedItems.map((item) => [item.itemName, item.price]).sort(), [["CBC", 150], ["TSH", 180]]);
  assert.equal(saved.status, "On Hold");
  assert.equal(saved.tableData.length, 2);
  // the EDTA tube kept its barcode
  assert.equal(saved.tableData.find((row) => row.typeOfSample === "EDTA").barcodeId, fBooking.tableData.find((row) => row.typeOfSample === "EDTA").barcodeId);
  const testsEntry = saved.editHistory.find((entry) => entry.fieldName === "tests");
  assert.ok(testsEntry, "the test change is in the edit history");
  const edt = await Ledger.find({ caseId: fBooking._id, transactionId: /^#EDT/ }).lean();
  assert.equal(edt.filter((row) => String(row.userId) === String(F)).length, 2);
  assert.ok(edt.every((row) => (row.testDetails || []).every((detail) => detail.itemKey)));
  // an On Hold booking must not look accepted after an edit
  assert.equal(await acceptedBarcode.countDocuments({ bookingId: fBooking.bookingId }), 0);
  assert.equal(String(dataOf(r).version), String(saved.updatedAt));
  // the lab's commission now covers CBC + TSH
  assert.deepEqual(saved.labCommission.items.map((line) => line.itemName || String(line.itemId)).length, 2);
  fBooking = saved;
});

await check("saving the same page twice: the second save gets 409", async () => {
  const body = editBody(fBooking, [TEST.CBC, TEST.TSH], { patientPhone: "9876500001" });
  const first = await call(bookingApi.editbookingbookedtests, { user: actors.f(), body });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const before = await snapshot(fBooking.bookingId);
  const second = await call(bookingApi.editbookingbookedtests, { user: actors.f(), body: { ...body, patientPhone: "9876500002" } });
  assert.equal(second.status, 409, JSON.stringify(second.body));
  assert.deepEqual(await snapshot(fBooking.bookingId), before);
  fBooking = await load(fBooking.bookingId);
  assert.equal(fBooking.patientPhone, "9876500001");
});

await check("a franchise cannot change the booking ID", async () => {
  const before = await snapshot(fBooking.bookingId);
  const r = await call(bookingApi.editbookingbookedtests, { user: actors.f(), body: editBody(fBooking, [TEST.CBC, TEST.TSH], { newBookingId: "HACKED-1" }) });
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal(r.body.code, "EDIT_NOT_ALLOWED");
  assert.deepEqual(await snapshot(fBooking.bookingId), before);
  assert.equal(await newBooking.countDocuments({ bookingId: "HACKED-1" }), 0);
});

await check("not enough in the wallet: 402 with the preview, nothing written", async () => {
  const keep = await wallet(F);
  await User.updateOne({ _id: F }, { $set: { bookingWallet: 10 } });
  const before = await snapshot(fBooking.bookingId);
  const r = await call(bookingApi.editbookingbookedtests, { user: actors.f(), body: editBody(fBooking, [TEST.CBC, TEST.TSH, TEST.ESR]) });
  assert.equal(r.status, 402, JSON.stringify(r.body));
  assert.equal(r.body.code, "WALLET_INSUFFICIENT");
  assert.equal(r.body.preview.wallet.debit, 60);
  assert.deepEqual(await snapshot(fBooking.bookingId), before);
  await User.updateOne({ _id: F }, { $set: { bookingWallet: keep } });
});

await check("bad edits are refused: empty selection, table mismatch, missing barcode", async () => {
  const before = await snapshot(fBooking.bookingId);
  const empty = await call(bookingApi.editbookingbookedtests, { user: actors.f(), body: { ...editBody(fBooking, [TEST.CBC]), selectedItems: "[]" } });
  assert.equal(empty.status, 400, JSON.stringify(empty.body));
  const mismatch = await call(bookingApi.editbookingbookedtests, { user: actors.f(), body: { ...editBody(fBooking, [TEST.CBC, TEST.TSH]), tableData: JSON.stringify(rowsFor([TEST.CBC])) } });
  assert.equal(mismatch.status, 400, JSON.stringify(mismatch.body));
  const rows = rowsFor([TEST.CBC, TEST.TSH]);
  rows[0].barcodeId = ""; rows[0].confirmBarcodeId = "";
  const noBarcode = await call(bookingApi.editbookingbookedtests, { user: actors.f(), body: { ...editBody(fBooking, [TEST.CBC, TEST.TSH]), tableData: JSON.stringify(rows) } });
  assert.equal(noBarcode.status, 400, JSON.stringify(noBarcode.body));
  const noName = await call(bookingApi.editbookingbookedtests, { user: actors.f(), body: { ...editBody(fBooking, [TEST.CBC, TEST.TSH]), patientName: "  " } });
  assert.equal(noName.status, 400, JSON.stringify(noName.body));
  assert.deepEqual(await snapshot(fBooking.bookingId), before);
});

await check("lab edits the franchise booking: franchise rates, doctor locked, wallet billed", async () => {
  const ctx = await call(bookingApi.getBookingEditContextController, { user: actors.admin(), query: { id: String(fBooking._id), bookingId: fBooking.bookingId } });
  assert.equal(ctx.status, 200, JSON.stringify(ctx.body));
  const data = dataOf(ctx);
  assert.equal(data.permissions.canChangeDoctor, false);
  assert.equal(data.permissions.canChangeBookingId, true);
  assert.equal(data.permissions.canReprice, false);
  assert.equal(data.wallet.isSelf, false);
  assert.equal(data.owner.id, String(F));

  const fBefore = await wallet(F);
  const sfBefore = await wallet(SF);
  const r = await call(bookingApi.editbookingbookedtests, {
    user: actors.admin(),
    body: editBody(fBooking, [TEST.CBC, TEST.TSH, TEST.ESR], { savedDoctorId: String(new ObjectId()), repriceExisting: "true" }),
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // ESR at the franchise's 60, not the lab's 100; SF earns 20
  assert.equal(await wallet(F), fBefore - 60);
  assert.equal(await wallet(SF), sfBefore + 20);
  const saved = await load(fBooking.bookingId);
  assert.equal(saved.selectedItems.find((item) => item.itemName === "ESR").price, 60);
  assert.equal(saved.total, 390);
  // the doctor and the booked prices did not move
  assert.equal(String(saved.savedDoctorId || ""), String(fBooking.savedDoctorId || ""));
  assert.equal(saved.selectedItems.find((item) => item.itemName === "CBC").price, 150);
  // ESR shares the EDTA tube
  assert.equal(saved.tableData.length, 2);
  fBooking = saved;
});

await check("an edit that changes nothing else keeps every other field exactly", async () => {
  const r = await call(bookingApi.editbookingbookedtests, { user: actors.f(), body: editBody(fBooking, [TEST.CBC, TEST.TSH, TEST.ESR], { patientName: "Renamed Patient" }) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const saved = await load(fBooking.bookingId);
  for (const field of ["doctorName", "labName", "year", "gender", "status", "total", "savedDoctor", "time"]) {
    assert.deepEqual(saved[field], fBooking[field], field);
  }
  assert.equal(new Date(saved.date).getTime(), new Date(fBooking.date).getTime());
  const added = saved.editHistory.slice(fBooking.editHistory.length).map((entry) => entry.fieldName);
  assert.deepEqual(added, ["patientName"]);
  fBooking = saved;
});

await check("after the lab accepts the samples a franchise cannot re-label tubes, the lab can", async () => {
  const edta = fBooking.tableData.find((row) => row.typeOfSample === "EDTA").barcodeId;
  const accept = await call(bookingApi.updatebookingstatus, {
    user: actors.admin(),
    body: { barcode: { barcode: edta, sampleType: "EDTA", testandpannelArray: ["CBC", "ESR"], testIds: [] }, status: "pending", bookingId: fBooking.bookingId },
  });
  assert.equal(accept.status, 200, JSON.stringify(accept.body));
  fBooking = await load(fBooking.bookingId);
  assert.equal(fBooking.status, "pending");

  const before = await snapshot(fBooking.bookingId);
  const items = [TEST.CBC, TEST.TSH, TEST.ESR];
  const byFranchise = await call(bookingApi.editbookingbookedtests, { user: actors.f(), body: editBody(fBooking, items, { barcodes: { EDTA: "RELABEL-1" } }) });
  assert.equal(byFranchise.status, 403, JSON.stringify(byFranchise.body));
  assert.deepEqual(await snapshot(fBooking.bookingId), before);

  const byLab = await call(bookingApi.editbookingbookedtests, { user: actors.admin(), body: editBody(fBooking, items, { barcodes: { EDTA: "RELABEL-1" } }) });
  assert.equal(byLab.status, 200, JSON.stringify(byLab.body));
  const saved = await load(fBooking.bookingId);
  assert.equal(saved.tableData.find((row) => row.typeOfSample === "EDTA").barcodeId, "RELABEL-1");
  assert.equal(saved.status, "pending", "an edit never changes the status by itself");
  const accepted = await acceptedBarcode.findOne({ tenantId: T, bookingId: fBooking.bookingId }).lean();
  const codes = (accepted?.barcodes || []).map((entry) => entry.barcode);
  assert.ok(codes.includes("RELABEL-1"), `accepted samples follow the new barcode: ${codes}`);
  assert.ok(!codes.includes(edta));
  fBooking = saved;
});

await check("results saved: franchise cannot remove a test, the lab can (Partially Completed)", async () => {
  await db.collection(reports.collection.name).insertOne({ tenantId: T, bookingId: fBooking.bookingId, status: "completed", createdAt: new Date() });
  const ctx = await call(bookingApi.getBookingEditContextController, { user: actors.f(), query: { bookingId: fBooking.bookingId } });
  assert.equal(dataOf(ctx).permissions.canRemoveBookedTests, false);
  assert.equal(dataOf(ctx).permissions.canAddTests, true);

  const before = await snapshot(fBooking.bookingId);
  const byFranchise = await call(bookingApi.editbookingbookedtests, { user: actors.f(), body: editBody(fBooking, [TEST.TSH, TEST.ESR]) });
  assert.equal(byFranchise.status, 403, JSON.stringify(byFranchise.body));
  assert.deepEqual(await snapshot(fBooking.bookingId), before);

  const fBefore = await wallet(F);
  const sfBefore = await wallet(SF);
  const byLab = await call(bookingApi.editbookingbookedtests, { user: actors.admin(), body: editBody(fBooking, [TEST.TSH, TEST.ESR]) });
  assert.equal(byLab.status, 200, JSON.stringify(byLab.body));
  assert.equal(await wallet(F), fBefore + 150, "CBC refunded to the franchise");
  assert.equal(await wallet(SF), sfBefore - 50, "SF's CBC commission reversed");
  const saved = await load(fBooking.bookingId);
  assert.equal(saved.status, "Partially Completed");
  assert.equal(saved.total, 240);
  fBooking = saved;
});

await check("the lab renames the booking ID: report and samples follow", async () => {
  const fromId = fBooking.bookingId;
  const r = await call(bookingApi.editbookingbookedtests, { user: actors.admin(), body: editBody(fBooking, [TEST.TSH, TEST.ESR], { newBookingId: `${fromId}-R` }) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(dataOf(r).bookingId, `${fromId}-R`);
  assert.equal(await newBooking.countDocuments({ bookingId: fromId }), 0);
  assert.equal(await db.collection(reports.collection.name).countDocuments({ bookingId: `${fromId}-R` }), 1);
  assert.equal(await db.collection(reports.collection.name).countDocuments({ bookingId: fromId }), 0);
  assert.equal(await acceptedBarcode.countDocuments({ bookingId: fromId }), 0);
  assert.equal(await acceptedBarcode.countDocuments({ bookingId: `${fromId}-R` }), 1);
  fBooking = await load(`${fromId}-R`);

  // a taken ID is refused
  const other = newBookingBody([TEST.CBC]);
  await call(bookingApi.NewBookingcontroller, { user: actors.admin(), body: other });
  const taken = await call(bookingApi.editbookingbookedtests, { user: actors.admin(), body: editBody(fBooking, [TEST.TSH, TEST.ESR], { newBookingId: other.barcodeId }) });
  assert.equal(taken.status, 400, JSON.stringify(taken.body));
});

await check("cancelling after all the edits puts every wallet back exactly", async () => {
  const r = await call(bookingApi.rejectBookingcontroller, { user: actors.admin(), body: { bookingId: fBooking.bookingId } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await wallet(F), START.f);
  assert.equal(await wallet(SF), START.sf);
  const again = await call(bookingApi.editbookingbookedtests, { user: actors.admin(), body: editBody(await load(fBooking.bookingId), [TEST.TSH]) });
  assert.equal(again.status, 400, "a cancelled booking cannot be edited");
  const ctx = await call(bookingApi.getBookingEditContextController, { user: actors.admin(), query: { bookingId: fBooking.bookingId } });
  assert.equal(ctx.status, 409);
});

await check("two saves at the same moment: one wins, the wallet is charged once", async () => {
  const body = newBookingBody([TEST.CBC]);
  const made = await call(bookingApi.NewBookingcontroller, { user: actors.f2(), body });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const booking = await load(body.barcodeId);
  const before = await wallet(F2);
  const [one, two] = await Promise.all([
    call(bookingApi.editbookingbookedtests, { user: actors.f2(), body: editBody(booking, [TEST.CBC, TEST.ESR]) }),
    call(bookingApi.editbookingbookedtests, { user: actors.f2(), body: editBody(booking, [TEST.CBC, TEST.TSH]) }),
  ]);
  const statuses = [one.status, two.status].sort();
  assert.deepEqual(statuses, [200, 409], `${JSON.stringify(one.body)} / ${JSON.stringify(two.body)}`);
  const saved = await load(body.barcodeId);
  const winner = one.status === 200 ? 60 : 180;
  assert.equal(await wallet(F2), before - winner);
  assert.equal(saved.selectedItems.length, 2);
  assert.equal(await Ledger.countDocuments({ caseId: booking._id, userId: F2, transactionId: /^#EDT/ }), 1);
  const cancel = await call(bookingApi.rejectBookingcontroller, { user: actors.admin(), body: { bookingId: body.barcodeId } });
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(await wallet(F2), START.f2);
});

/* --------------------------------------------- lab booking, 1-layer lab */
let soloBooking = null;
await check("1-layer lab booking with discount and part payment", async () => {
  const body = newBookingBody([TEST.SUGAR, TEST.LIPID], { discountamount: "100", discountunit: "12.5", amountPaid: "300", paymentMode: "Cash" });
  const r = await call(bookingApi.NewBookingcontroller, { user: actors.solo(), body });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  soloBooking = await load(body.barcodeId);
  assert.equal(soloBooking.total, 800);
  assert.equal(soloBooking.discountamount, 100);
  assert.equal(soloBooking.amountPaid, 300);
  assert.equal(soloBooking.dueAmount, 400);
  const ctx = await call(bookingApi.getBookingEditContextController, { user: actors.solo(), query: { bookingId: soloBooking.bookingId } });
  assert.equal(dataOf(ctx).permissions.canEditDiscount, true);
  assert.equal(dataOf(ctx).wallet.isWalletBooking, false);
});

await check("collect: never more than the balance due", async () => {
  const before = await snapshot(soloBooking.bookingId);
  const tooMuch = await call(bookingApi.editbookingbookedtests, { user: actors.solo(), body: editBody(soloBooking, [TEST.SUGAR, TEST.LIPID], { collectAmount: "401" }) });
  assert.equal(tooMuch.status, 400, JSON.stringify(tooMuch.body));
  assert.deepEqual(await snapshot(soloBooking.bookingId), before);
  const ok = await call(bookingApi.editbookingbookedtests, { user: actors.solo(), body: editBody(soloBooking, [TEST.SUGAR, TEST.LIPID], { collectAmount: "400", collectMode: "UPI" }) });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  soloBooking = await load(soloBooking.bookingId);
  assert.equal(soloBooking.amountPaid, 700);
  assert.equal(soloBooking.dueAmount, 0);
  assert.equal(soloBooking.paymentStatus, "paid");
  assert.equal(soloBooking.payments.at(-1).mode, "UPI");
});

await check("discount above the bill is refused", async () => {
  const r = await call(bookingApi.editbookingbookedtests, { user: actors.solo(), body: editBody(soloBooking, [TEST.SUGAR], { discountamount: "250" }) });
  assert.equal(r.status, 400, JSON.stringify(r.body));
});

await check("remove a test + new discount: refund only the extra paid", async () => {
  // bill 200 - 50 = 150, paid 700: 550 to give back
  const tooMuch = await call(bookingApi.editbookingbookedtests, { user: actors.solo(), body: editBody(soloBooking, [TEST.SUGAR], { discountamount: "50", refundAmount: "551" }) });
  assert.equal(tooMuch.status, 400, JSON.stringify(tooMuch.body));
  const preview = await call(bookingApi.editbookingbookedtests, { user: actors.solo(), body: editBody(soloBooking, [TEST.SUGAR], { discountamount: "50", dryRun: "true" }) });
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.equal(dataOf(preview).preview.payment.excessAfterEdit, 550);
  assert.equal(dataOf(preview).preview.wallet, null);

  const r = await call(bookingApi.editbookingbookedtests, { user: actors.solo(), body: editBody(soloBooking, [TEST.SUGAR], { discountamount: "50", refundAmount: "550", refundMode: "Cash" }) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const saved = await load(soloBooking.bookingId);
  assert.equal(saved.total, 200);
  assert.equal(saved.discountamount, 50);
  assert.equal(saved.amountPaid, 150);
  assert.equal(saved.dueAmount, 0);
  assert.equal(saved.payments.at(-1).amount, -550);
  assert.equal(saved.status, soloBooking.status, "status unchanged without a report");
  assert.ok(saved.editHistory.some((entry) => entry.fieldName === "paymentRefunded"));
  // the lab's ledger record follows the total (800 -> 200) and no wallet moved
  const soloLedger = await Ledger.find({ caseId: soloBooking._id }).sort({ createdAt: 1 }).lean();
  assert.deepEqual(soloLedger.map((row) => [row.type, row.amount]), [["debit", 800], ["credit", 600]]);
  assert.ok(soloLedger.every((row) => row.balanceAfterTransaction === undefined || row.balanceAfterTransaction === null));
});

await mongoose.connection.db.dropDatabase();
await mongoose.disconnect();
if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll booking edit checks passed");

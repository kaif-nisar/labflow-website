// Integration test: Assign Pricing page API (price sheet + saving only the
// items sent) against a THROWAWAY local MongoDB.
//
// The test DROPS its database. It refuses to run unless PRICING_TEST_URI
// points at localhost / 127.0.0.1 and the database name contains "pricing_test":
//
//   mongod --port 27996 --dbpath <empty dir>
//   PRICING_TEST_URI="mongodb://127.0.0.1:27996/labflow_pricing_test" \
//     node tests/franchise-pricing-sheet-integration.test.mjs
import assert from "node:assert/strict";

const URI = process.env.PRICING_TEST_URI || "";
let parsed = null;
try {
  parsed = new URL(URI);
} catch {
  parsed = null;
}
const dbName = parsed ? decodeURIComponent(parsed.pathname.replace(/^\//, "")) : "";
if (!parsed || parsed.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) || !/pricing_test/i.test(dbName)) {
  console.log("SKIP  pricing sheet integration test - set PRICING_TEST_URI to a LOCAL throwaway database whose name contains 'pricing_test'");
  process.exit(0);
}

process.env.ACCESS_TOKEN_SECRET ||= "test-access-secret";
process.env.REFRESH_TOKEN_SECRET ||= "test-refresh-secret";

const { default: mongoose } = await import("mongoose");
const { testSchema } = await import("../src/models/newTest.model.js");
const { addPannel } = await import("../src/models/AddPannel.model.js");
const { Package } = await import("../src/models/addPackage.model.js");
const pricingApi = await import("../src/controllers/commission.controller.js");

await mongoose.connect(URI);
await mongoose.connection.db.dropDatabase();
const db = mongoose.connection.db;
const { ObjectId } = mongoose.Types;

/* ------------------------------------------------------------------ seed */
const T = new ObjectId();   // lab
const TX = new ObjectId();  // another lab
const A = new ObjectId();   // admin
const SF = new ObjectId();  // super franchisee (by admin)
const SF2 = new ObjectId(); // another super franchisee (by admin)
const F = new ObjectId();   // franchisee (by SF)
const F2 = new ObjectId();  // franchisee (by SF2)
const X = new ObjectId();   // super franchisee of the other lab

const CBC = new ObjectId();
const LFT = new ObjectId();
const TSH = new ObjectId();
const XT = new ObjectId();  // test of the other lab
const P1 = new ObjectId();  // panel
const PK1 = new ObjectId(); // package

// unique fields filled in: the models build their unique indexes in the background
const lab = { _id: T, code: "CITYLAB", name: "City Diagnostics", modelType: "4layer" };
const otherLab = { _id: TX, code: "OTHERLAB", name: "Other Lab", modelType: "4layer" };
await db.collection("tenants").insertMany([lab, otherLab]);

const account = (id, username, role, tenantId, createdBy) => ({
  _id: id, username, email: `${username.replace(/\//g, ".")}@example.test`, fullName: username, role, tenantId, createdBy, parentUser: createdBy, isActive: true,
});
await db.collection("users").insertMany([
  account(A, "citylab", "admin", T, null),
  account(SF, "citylab/sf1", "superFranchisee", T, A),
  account(SF2, "citylab/sf2", "superFranchisee", T, A),
  account(F, "citylab/sf1/f1", "franchisee", T, SF),
  account(F2, "citylab/sf2/f2", "franchisee", T, SF2),
  account(X, "otherlab/sf", "superFranchisee", TX, null),
]);

const at = new Date("2026-01-01T00:00:00Z");
const entry = (userId, assignedBy, price) => ({ userId, assignedBy, price, commission: 0, assignedAt: at });
await db.collection(testSchema.collection.name).insertMany([
  { _id: CBC, Name: "CBC", Short_name: "CBC", Price: 80, final_price: 300, bookingCode: 11, tenantId: T, assignedPrices: [entry(SF, A, 100), entry(SF2, A, 110), entry(F, SF, 150)] },
  { _id: LFT, Name: "Liver Function Test", Short_name: "LFT", Price: 300, final_price: 500, bookingCode: 12, tenantId: T, assignedPrices: [entry(SF, A, 200)] },
  { _id: TSH, Name: "TSH", Short_name: "TSH", Price: 150, final_price: null, tenantId: T, assignedPrices: [] },
  { _id: XT, Name: "Other lab test", Price: 10, final_price: 20, tenantId: TX, assignedPrices: [entry(X, null, 15)] },
]);
await db.collection(addPannel.collection.name).insertOne(
  { _id: P1, name: "Thyroid Profile", Short_name: "TFT", price: 600, final_price: 1000, tenantId: T, assignedPrices: [entry(SF, A, 700)] },
);
await db.collection(Package.collection.name).insertOne(
  { _id: PK1, packageName: "Full Body Checkup", packageFee: 2000, final_price: 1500, tenantId: T, assignedPrices: [] },
);

/* -------------------------------------------------------------- helpers */
const actors = {
  admin: () => ({ _id: A, role: "admin", username: "citylab", tenantId: lab }),
  adminStaff: () => ({ _id: new ObjectId(), role: "staff", parentRole: "admin", parentUser: A, createdBy: { _id: A, role: "admin", username: "citylab" }, tenantId: lab, permissions: { canManageUsers: true } }),
  sf: () => ({ _id: SF, role: "superFranchisee", username: "citylab/sf1", tenantId: lab }),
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

const sheet = (user, franchiseeId) => call(pricingApi.getFranchisePricingSheet, { user, query: { franchiseeId: String(franchiseeId) } });
const save = (user, items) => call(pricingApi.assignTestPrice, { user, body: { items } });
const byId = (items) => new Map(items.map((item) => [item.id, item]));
const priceOf = async (model, itemId, userId) => {
  const doc = await model.findById(itemId).select("assignedPrices").lean();
  return (doc.assignedPrices || []).filter((e) => String(e.userId) === String(userId));
};
const snapshot = async (model, itemId) => JSON.stringify((await model.findById(itemId).lean()).assignedPrices);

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

/* --------------------------------------------------------------- sheet */
await check("lab sheet lists the whole catalog of this lab with the account's price", async () => {
  const { status, body } = await sheet(actors.admin(), SF);
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.data.viewer.isLabSide, true);
  assert.equal(body.data.franchisee.id, String(SF));
  const items = byId(body.data.items);
  assert.equal(items.size, 5);
  assert.equal(items.has(String(XT)), false, "another lab's test leaked");
  assert.deepEqual(
    { type: items.get(String(CBC)).type, billing: items.get(String(CBC)).billing, mrp: items.get(String(CBC)).mrp, own: items.get(String(CBC)).own, price: items.get(String(CBC)).price, code: items.get(String(CBC)).code },
    { type: "test", billing: 300, mrp: 80, own: 0, price: 100, code: 11 },
  );
  assert.equal(items.get(String(TSH)).price, null);
  assert.equal(items.get(String(TSH)).billing, null);
  assert.equal(items.get(String(P1)).type, "panel");
  assert.equal(items.get(String(P1)).price, 700);
  assert.equal(items.get(String(PK1)).type, "package");
  assert.equal(items.get(String(PK1)).billing, 1500);
  assert.equal(items.get(String(PK1)).mrp, 2000);
  assert.equal(items.get(String(PK1)).price, null);
});

await check("admin staff gets the lab sheet", async () => {
  const { status, body } = await sheet(actors.adminStaff(), SF2);
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.data.viewer.isLabSide, true);
  assert.equal(byId(body.data.items).get(String(CBC)).price, 110);
});

await check("franchise sheet lists only items assigned to the franchise, with its own price as floor", async () => {
  const { status, body } = await sheet(actors.sf(), F);
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.data.viewer.isLabSide, false);
  const items = byId(body.data.items);
  assert.deepEqual([...items.keys()].sort(), [String(CBC), String(LFT), String(P1)].sort());
  assert.equal(items.get(String(CBC)).own, 100);
  assert.equal(items.get(String(CBC)).price, 150);
  assert.equal(items.get(String(LFT)).own, 200);
  assert.equal(items.get(String(LFT)).price, null);
  assert.equal(items.get(String(P1)).own, 700);
});

await check("sheet refuses accounts the viewer may not price", async () => {
  assert.equal((await sheet(actors.sf(), F2)).status, 403, "franchise of another super franchisee");
  assert.equal((await sheet(actors.sf(), SF2)).status, 403, "sibling super franchisee");
  assert.notEqual((await sheet(actors.admin(), X)).status, 200, "account of another lab");
  assert.equal((await sheet(actors.admin(), "not-an-id")).status, 400);
});

/* ---------------------------------------------------------------- save */
await check("saving one item changes only that item's price of that account", async () => {
  const before = {
    lft: await snapshot(testSchema, LFT),
    tsh: await snapshot(testSchema, TSH),
    p1: await snapshot(addPannel, P1),
    pk1: await snapshot(Package, PK1),
  };
  const cbcBefore = (await testSchema.findById(CBC).lean()).assignedPrices;

  const { status, body } = await save(actors.admin(), [{ type: "test", testId: String(CBC), price: 120, commissionRate: 60, franchiseeId: String(SF) }]);
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.successCount, 1);
  assert.equal(body.failedCount, 0);

  const cbcAfter = (await testSchema.findById(CBC).lean()).assignedPrices;
  assert.equal(cbcAfter.length, cbcBefore.length, "no duplicate entry");
  const sfEntry = cbcAfter.find((e) => String(e.userId) === String(SF));
  assert.equal(sfEntry.price, 120);
  assert.equal(sfEntry.commission, 60);
  // the other accounts' entries of the same item are untouched
  for (const other of [SF2, F]) {
    const was = cbcBefore.find((e) => String(e.userId) === String(other));
    const now = cbcAfter.find((e) => String(e.userId) === String(other));
    assert.deepEqual(JSON.parse(JSON.stringify(now)), JSON.parse(JSON.stringify(was)));
  }
  assert.equal(await snapshot(testSchema, LFT), before.lft);
  assert.equal(await snapshot(testSchema, TSH), before.tsh);
  assert.equal(await snapshot(addPannel, P1), before.p1);
  assert.equal(await snapshot(Package, PK1), before.pk1);

  const { body: after } = await sheet(actors.admin(), SF);
  assert.equal(byId(after.data.items).get(String(CBC)).price, 120);
});

await check("saving an unpriced item adds one price entry (panel and package too)", async () => {
  const { status, body } = await save(actors.admin(), [
    { type: "package", testId: String(PK1), price: 1200, commissionRate: 20, franchiseeId: String(SF) },
    { type: "test", testId: String(TSH), price: 90, commissionRate: 0, franchiseeId: String(SF) },
    { type: "panel", testId: String(P1), price: 650, commissionRate: 35, franchiseeId: String(SF) },
  ]);
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.successCount, 3);
  assert.equal(body.packageSuccess, 1);
  assert.equal(body.panelSuccess, 1);
  const pk = await priceOf(Package, PK1, SF);
  assert.equal(pk.length, 1);
  assert.equal(pk[0].price, 1200);
  assert.equal(pk[0].commission, 20);
  assert.equal(String(pk[0].assignedBy), String(A));
  assert.equal((await priceOf(addPannel, P1, SF)).length, 1);
  assert.equal((await priceOf(addPannel, P1, SF))[0].price, 650);
});

await check("a franchise cannot price below its own price", async () => {
  // SF's own CBC price is 120 now; F has 150
  const { status, body } = await save(actors.sf(), [{ type: "test", testId: String(CBC), price: 110, commissionRate: 63.33, franchiseeId: String(F) }]);
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.successCount, 0);
  assert.equal(body.failedCount, 1);
  assert.match(body.failedItems[0].reason, /below your own price/);
  assert.equal((await priceOf(testSchema, CBC, F))[0].price, 150);

  const ok = await save(actors.sf(), [{ type: "test", testId: String(CBC), price: 120, commissionRate: 60, franchiseeId: String(F) }]);
  assert.equal(ok.body.successCount, 1);
  assert.equal((await priceOf(testSchema, CBC, F))[0].price, 120);
});

await check("a franchise cannot price items not assigned to it or accounts it did not create", async () => {
  const pkBefore = await snapshot(Package, PK1);
  // PK1 is assigned to SF now, but LFT stays the only test F2's parent may price
  const notMine = await save(actors.sf(), [{ type: "test", testId: String(XT), price: 50, franchiseeId: String(F) }]);
  assert.equal(notMine.body.failedCount, 1, "another lab's item");
  const foreign = await save(actors.sf(), [{ type: "package", testId: String(PK1), price: 1300, franchiseeId: String(F2) }]);
  assert.equal(foreign.status, 403);
  assert.equal(await snapshot(Package, PK1), pkBefore);
});

await check("the old Rate List payload without a type saves nothing (the bug the new page fixes)", async () => {
  const { body } = await save(actors.admin(), [{ testId: String(LFT), price: 1, franchiseeId: String(SF) }]);
  assert.equal(body.successCount, 0);
  assert.equal(body.failedItems[0].reason, "Unknown item type");
  assert.equal((await priceOf(testSchema, LFT, SF))[0].price, 200);
});

await check("the lab lists every franchise account of its lab, at every level, with its parent", async () => {
  const { status, body } = await call(pricingApi.getPricingAccounts, { user: actors.admin() });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.data.viewer.isLabSide, true);
  const ids = body.data.accounts.map((a) => a._id).sort();
  assert.deepEqual(ids, [SF, SF2, F, F2].map(String).sort(), "admin, the other lab or a missing level leaked");
  const f = body.data.accounts.find((a) => a._id === String(F));
  assert.equal(f.parent.id, String(SF));
  assert.equal(body.data.accounts.find((a) => a._id === String(SF)).parent, null);
  // admin staff sees the same list
  const staff = await call(pricingApi.getPricingAccounts, { user: actors.adminStaff() });
  assert.equal(staff.body.data.accounts.length, 4);
});

await check("a franchise lists only the accounts it created", async () => {
  const { status, body } = await call(pricingApi.getPricingAccounts, { user: actors.sf() });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.data.viewer.isLabSide, false);
  assert.deepEqual(body.data.accounts.map((a) => a._id), [String(F)]);
});

await check("the lab prices a franchisee directly and sees its parent's rate; below it still saves", async () => {
  const { status, body } = await sheet(actors.admin(), F);
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.data.franchisee.parent.id, String(SF));
  const items = byId(body.data.items);
  assert.equal(items.size, 5, "the lab sees its whole catalog for a franchisee too");
  const sfCbc = (await priceOf(testSchema, CBC, SF))[0].price;
  assert.equal(items.get(String(CBC)).parentPrice, sfCbc);
  assert.deepEqual(items.get(String(CBC)).uplinePrices, [sfCbc], "the whole chain above, parent first");
  assert.deepEqual(body.data.franchisee.upline.map((a) => a.id), [String(SF)]);
  assert.equal(items.get(String(TSH)).parentPrice, (await priceOf(testSchema, TSH, SF))[0].price);
  // the parent has no rate for an item: no parent price
  const f2 = await sheet(actors.admin(), F2);
  assert.equal(f2.body.data.franchisee.parent.id, String(SF2));
  assert.equal(byId(f2.body.data.items).get(String(LFT)).parentPrice, null);
  // a super franchisee's sheet has no parent
  const top = await sheet(actors.admin(), SF);
  assert.equal(top.body.data.franchisee.parent, null);
  assert.equal(byId(top.body.data.items).get(String(CBC)).parentPrice, null);
  // the lab decides: a rate below the parent's is advice, not refused
  const saved = await save(actors.admin(), [{ type: "test", testId: String(TSH), price: 5, commissionRate: 0, franchiseeId: String(F) }]);
  assert.equal(saved.body.successCount, 1, JSON.stringify(saved.body));
  assert.equal((await priceOf(testSchema, TSH, F))[0].price, 5);
});

await check("one item with damaged saved prices fails alone; the rest of the batch saves", async () => {
  const BROKEN = new ObjectId();
  await db.collection(testSchema.collection.name).insertOne({ _id: BROKEN, Name: "Broken shape", Price: 50, final_price: 120, tenantId: T, assignedPrices: { broken: true } });
  const { status, body } = await save(actors.admin(), [
    { type: "test", testId: String(BROKEN), price: 130, commissionRate: 8.33, franchiseeId: String(SF2) },
    { type: "test", testId: String(LFT), price: 520, commissionRate: 4, franchiseeId: String(SF2) },
  ]);
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.successCount, 1, JSON.stringify(body));
  assert.equal(body.failedItems.length, 1);
  assert.match(body.failedItems[0].reason, /damaged/);
  assert.equal((await priceOf(testSchema, LFT, SF2))[0].price, 520);
  assert.deepEqual((await testSchema.collection.findOne({ _id: BROKEN })).assignedPrices, { broken: true }, "damaged data is left as it was");
  await testSchema.collection.deleteOne({ _id: BROKEN });
});

await check("an old entry with the account id as text is updated in place, not duplicated", async () => {
  const OLD = new ObjectId();
  await db.collection(testSchema.collection.name).insertOne({
    _id: OLD, Name: "Old shape", Price: 50, final_price: 200, tenantId: T,
    assignedPrices: [null, { userId: { nested: 1 }, price: 5 }, { userId: String(SF2), price: 99, commission: 0 }],
  });
  const { body } = await save(actors.admin(), [{ type: "test", testId: String(OLD), price: 210, commissionRate: 5, franchiseeId: String(SF2) }]);
  assert.equal(body.successCount, 1, JSON.stringify(body));
  const doc = await testSchema.collection.findOne({ _id: OLD });
  const mine = doc.assignedPrices.filter((e) => e && String(e.userId) === String(SF2));
  assert.equal(mine.length, 1, "no second entry for the same account");
  assert.equal(mine[0].price, 210);
  assert.ok(mine[0].userId instanceof ObjectId, "the id is stored as an ObjectId now");
  const sheetRow = byId((await sheet(actors.admin(), SF2)).body.data.items).get(String(OLD));
  assert.equal(sheetRow.price, 210, "the sheet (and bookings) read the new rate");
  await testSchema.collection.deleteOne({ _id: OLD });
});

await check("an empty lab sheet says why: items under an old text lab id", async () => {
  const NL = new ObjectId(); // a new lab whose own catalog is empty
  const NA = new ObjectId();
  const NS = new ObjectId();
  await db.collection("tenants").insertOne({ _id: NL, code: "NEWLAB", name: "New Lab", modelType: "4layer" });
  await db.collection("users").insertMany([account(NA, "newlab", "admin", NL, null), account(NS, "newlab/sf", "superFranchisee", NL, NA)]);
  const newAdmin = { _id: NA, role: "admin", username: "newlab", tenantId: { _id: NL, code: "NEWLAB", modelType: "4layer" } };

  let { status, body } = await sheet(newAdmin, NS);
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.data.items.length, 0);
  assert.equal(body.data.diagnostics.test.thisLab, 0);

  await db.collection(testSchema.collection.name).insertMany([
    { Name: "Master CBC", Price: 50, final_price: 200, tenantId: null, assignedPrices: [] },
    { Name: "Text id test", Price: 50, final_price: 200, tenantId: String(NL), assignedPrices: [] },
  ]);
  ({ status, body } = await sheet(newAdmin, NS));
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.data.items.length, 0, "a master or text-id item leaked into the lab sheet");
  assert.equal(body.data.diagnostics.test.labIdAsText, 1);
  assert.equal("master" in body.data.diagnostics.test, false, "the shared master catalog plays no part here");
  assert.equal(body.data.diagnostics.panel.thisLab, 0);

  // a lab with items gets no diagnostics
  ({ body } = await sheet(actors.admin(), SF));
  assert.equal(body.data.diagnostics, null);
});

await mongoose.connection.db.dropDatabase();
await mongoose.disconnect();
if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll pricing sheet checks passed");

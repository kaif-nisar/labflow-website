// Integration test: Wallet Transfer page API (send / take back / lab top-up)
// against a THROWAWAY local MongoDB. Run it on a standalone mongod (no
// transactions: the undo path) and on a single-node replica set
// (transactions) - both must give the same results.
//
// The test DROPS its database. It refuses to run unless WALLET_TEST_URI
// points at localhost / 127.0.0.1 and the database name contains "wallet_test":
//
//   mongod --port 27995 --dbpath <empty dir>
//   WALLET_TEST_URI="mongodb://127.0.0.1:27995/labflow_wallet_test" \
//     node tests/wallet-transfer-integration.test.mjs
import assert from "node:assert/strict";

const URI = process.env.WALLET_TEST_URI || "";
let parsed = null;
try {
  parsed = new URL(URI);
} catch {
  parsed = null;
}
const dbName = parsed ? decodeURIComponent(parsed.pathname.replace(/^\//, "")) : "";
if (!parsed || parsed.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) || !/wallet_test/i.test(dbName)) {
  console.log("SKIP  wallet transfer integration test - set WALLET_TEST_URI to a LOCAL throwaway database whose name contains 'wallet_test'");
  process.exit(0);
}

process.env.ACCESS_TOKEN_SECRET ||= "test-access-secret";
process.env.REFRESH_TOKEN_SECRET ||= "test-refresh-secret";

const { default: mongoose } = await import("mongoose");
const { User } = await import("../src/models/user.model.js");
const { Ledger } = await import("../src/models/ledger.model.js");
const { WalletTransfer } = await import("../src/models/walletTransfer.model.js");
const api = await import("../src/controllers/walletTransfer.controller.js");
const userApi = await import("../src/controllers/user.controller.js");

await mongoose.connect(URI);
await mongoose.connection.db.dropDatabase();
const db = mongoose.connection.db;
const { ObjectId } = mongoose.Types;
const hello = await db.admin().command({ hello: 1 });
console.log(`mode: ${hello.setName ? `replica set "${hello.setName}" (transactions)` : "standalone (undo steps)"}`);

/* ------------------------------------------------------------------ seed */
const T = new ObjectId();
const TX = new ObjectId();
const A = new ObjectId();   // lab admin
const SF = new ObjectId();  // super franchisee (by A)
const F = new ObjectId();   // franchisee (by SF)
const S = new ObjectId();   // sub franchisee (by F)
const ST = new ObjectId();  // staff of the lab
const X = new ObjectId();   // franchisee of another lab

const lab = { _id: T, name: "City Lab", modelType: "4layer" };
const future = new Date(Date.now() + 365 * 86400000);
await db.collection("tenants").insertMany([
  { ...lab, code: "WT-CITY", subscriptionPlan: { isActive: true, endDate: future } },
  { _id: TX, name: "Other Lab", code: "WT-OTHER", modelType: "4layer" },
]);
const base = (id, username, role, tenantId, createdBy, extra = {}) => ({
  _id: id, username, email: `${username.replace(/\//g, ".")}@example.test`, fullName: username, role, tenantId,
  createdBy, parentUser: createdBy, isActive: true, bookingWallet: 0, password: "$2a$10$abcdefghijklmnopqrstuv", ...extra,
});
await db.collection("users").insertMany([
  base(A, "citylab", "admin", T, null, { bookingWallet: 10000, fullName: "City Lab" }),
  base(SF, "citylab/sf1", "superFranchisee", T, A, { bookingWallet: 1000, parentRole: "admin", fullName: "Super One" }),
  base(F, "citylab/sf1/f1", "franchisee", T, SF, { bookingWallet: 0, parentRole: "superFranchisee", fullName: "Franchise One" }),
  base(S, "citylab/sf1/f1/s1", "subFranchisee", T, F, { bookingWallet: 0, parentRole: "franchisee", fullName: "Sub One", isActive: false }),
  base(ST, "desk", "staff", T, A, { parentRole: "admin", fullName: "Front Desk", permissions: { canManagePayments: true } }),
  base(X, "otherlab/f", "franchisee", TX, null, { bookingWallet: 50 }),
]);
const START = { [A]: 10000, [SF]: 1000, [F]: 0, [S]: 0 };
// The drop above removed the journal's unique request-key index: rebuild it so
// the idempotency checks run against the real index, as in production.
await WalletTransfer.syncIndexes();
const journalIndexes = await WalletTransfer.collection.indexes();
assert.ok(journalIndexes.some((i) => i.unique && i.key.requestKey === 1), "unique request-key index exists");

const actors = {
  admin: () => ({ _id: A, tenantId: lab, role: "admin", username: "citylab", fullName: "City Lab" }),
  staff: () => ({ _id: ST, tenantId: lab, role: "staff", parentRole: "admin", parentUser: A, createdBy: { _id: A, role: "admin", username: "citylab" }, fullName: "Front Desk", permissions: { canManagePayments: true } }),
  sf: () => ({ _id: SF, tenantId: lab, role: "superFranchisee", username: "citylab/sf1", fullName: "Super One" }),
  f: () => ({ _id: F, tenantId: lab, role: "franchisee", username: "citylab/sf1/f1", fullName: "Franchise One" }),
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
    Promise.resolve(handler({ user, body, query, params, headers: {}, cookies: {} }, res, next)).catch(next);
  });
}
const wallet = async (id) => (await User.findById(id).select("bookingWallet").lean()).bookingWallet;
const transfer = (user, body) => call(api.postWalletTransfer, { user, body });
const key = () => crypto.randomUUID();

let failures = 0;
async function check(name, fn) {
  const started = Date.now();
  try {
    await fn();
    console.log(`PASS  ${name} (${Date.now() - started} ms)`);
  } catch (error) {
    failures += 1;
    console.log(`FAIL  ${name}\n      ${error?.stack || error}`);
  }
}

/* -------------------------------------------------------------- accounts */
await check("accounts: lab sees its whole network with balances; staff act for the lab", async () => {
  const r = await call(api.getTransferAccounts, { user: actors.admin() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.self.balance, 10000);
  assert.equal(r.body.data.self.canTopUp, true);
  const ids = r.body.data.accounts.map((a) => a.id).sort();
  assert.deepEqual(ids, [String(SF), String(F), String(S)].sort());
  const f = r.body.data.accounts.find((a) => a.id === String(F));
  assert.equal(f.parentName, "Super One");
  assert.equal(r.body.data.accounts.find((a) => a.id === String(S)).isActive, false);
  assert.equal(r.body.data.accounts.find((a) => a.id === String(SF)).parentName, "", "direct child of the lab");
  const keys = Object.keys(f).sort().join(",");
  assert.ok(!/password|refresh|session/i.test(keys), keys);

  const staff = await call(api.getTransferAccounts, { user: actors.staff() });
  assert.equal(staff.body.data.self.id, String(A));
  assert.equal(staff.body.data.accounts.length, 3);

  const sf = await call(api.getTransferAccounts, { user: actors.sf() });
  assert.deepEqual(sf.body.data.accounts.map((a) => a.id).sort(), [String(F), String(S)].sort());
  assert.equal(sf.body.data.self.canTopUp, false);
});

/* -------------------------------------------------------------- send / take back */
let firstTxn = "";
await check("send: lab pays a franchisee two levels down; both ledgers and the journal are written", async () => {
  const r = await transfer(actors.admin(), { targetId: String(F), direction: "send", amount: "2500.50", remarks: "UPI ref 4521", requestKey: key() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.duplicate, false);
  assert.equal(r.body.data.accountWallet, 7499.5);
  assert.equal(r.body.data.targetWallet, 2500.5);
  assert.equal(await wallet(A), 7499.5);
  assert.equal(await wallet(F), 2500.5);
  firstTxn = r.body.data.transactionId;
  const rows = await Ledger.find({ transactionId: firstTxn }).lean();
  assert.equal(rows.length, 2);
  const debit = rows.find((x) => x.type === "debit");
  const credit = rows.find((x) => x.type === "credit");
  assert.equal(String(debit.userId), String(A));
  assert.equal(debit.description, `Transferred to Franchisee ID: ${F}`);
  assert.equal(debit.balanceAfterTransaction, 7499.5);
  assert.equal(credit.description, `Received from Admin ID: ${A}`);
  assert.equal(credit.balanceAfterTransaction, 2500.5);
  assert.equal(credit.remarks, "UPI ref 4521");
  const journal = await WalletTransfer.findOne({ transactionId: firstTxn }).lean();
  assert.equal(journal.status, "completed");
  assert.equal(journal.kind, "send");
  assert.equal(String(journal.performedBy), String(A));
});

await check("take back: money returns to the lab; the franchisee row says who deducted it", async () => {
  const r = await transfer(actors.staff(), { targetId: String(F), direction: "reclaim", amount: 500, requestKey: key() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await wallet(A), 7999.5);
  assert.equal(await wallet(F), 2000.5);
  const debit = await Ledger.findOne({ transactionId: r.body.data.transactionId, type: "debit" }).lean();
  assert.equal(String(debit.userId), String(F));
  assert.equal(debit.description, `Deducted by Admin ID: ${A}`);
  const journal = await WalletTransfer.findOne({ transactionId: r.body.data.transactionId }).lean();
  assert.equal(journal.performedByName, "Front Desk");
  assert.equal(String(journal.accountId), String(A), "staff act for the lab account");
});

/* -------------------------------------------------------------- idempotency */
await check("a retried request (same key) is answered from the journal, money moves once", async () => {
  const k = key();
  const body = { targetId: String(SF), direction: "send", amount: 100, requestKey: k };
  const first = await transfer(actors.admin(), body);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const walletsAfterFirst = [await wallet(A), await wallet(SF)];
  const ledgerCount = await Ledger.countDocuments();
  const again = await transfer(actors.admin(), body);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.data.duplicate, true);
  assert.equal(again.body.data.transactionId, first.body.data.transactionId);
  assert.deepEqual([await wallet(A), await wallet(SF)], walletsAfterFirst);
  assert.equal(await Ledger.countDocuments(), ledgerCount);
  // the staff of the same lab replaying the lab's key gets the same answer
  const viaStaff = await transfer(actors.staff(), body);
  assert.equal(viaStaff.body.data.duplicate, true);
});

await check("parallel requests with one key move the money exactly once", async () => {
  const k = key();
  const before = [await wallet(A), await wallet(SF)];
  const results = await Promise.all(
    [1, 2, 3, 4].map(() => transfer(actors.admin(), { targetId: String(SF), direction: "send", amount: 10, requestKey: k }))
  );
  const fresh = results.filter((r) => r.status === 200 && r.body.data.duplicate === false);
  assert.equal(fresh.length, 1, JSON.stringify(results.map((r) => [r.status, r.body.message])));
  for (const r of results) assert.ok([200, 409].includes(r.status), `${r.status} ${r.body.message}`);
  assert.deepEqual([await wallet(A), await wallet(SF)], [before[0] - 10, before[1] + 10]);
  assert.equal(await WalletTransfer.countDocuments({ requestKey: k }), 1);
});

await check("a key used for one transfer cannot be used for a different one", async () => {
  const k = key();
  const ok = await transfer(actors.admin(), { targetId: String(SF), direction: "send", amount: 5, requestKey: k });
  assert.equal(ok.status, 200);
  const before = await wallet(A);
  const other = await transfer(actors.admin(), { targetId: String(SF), direction: "send", amount: 6, requestKey: k });
  assert.equal(other.status, 409);
  const otherTarget = await transfer(actors.admin(), { targetId: String(F), direction: "send", amount: 5, requestKey: k });
  assert.equal(otherTarget.status, 409);
  assert.equal(await wallet(A), before);
});

/* -------------------------------------------------------------- refusals */
await check("insufficient balance: nothing moves and the same key can be used after a top-up", async () => {
  const k = key();
  const labBefore = await wallet(A);
  const big = labBefore + 1000;
  const r = await transfer(actors.admin(), { targetId: String(SF), direction: "send", amount: big, requestKey: k });
  assert.equal(r.status, 400);
  assert.match(r.body.message, /Not enough balance/);
  assert.equal(await wallet(A), labBefore);
  assert.equal(await WalletTransfer.countDocuments({ requestKey: k }), 0, "a refused attempt leaves no journal row");
  const top = await call(api.postLabTopUp, { user: actors.admin(), body: { amount: 1000, requestKey: key() } });
  assert.equal(top.status, 200, JSON.stringify(top.body));
  const retry = await transfer(actors.admin(), { targetId: String(SF), direction: "send", amount: big, requestKey: k });
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  assert.equal(await wallet(A), 0);
  // give the lab money back for the rest of the test
  const back = await transfer(actors.admin(), { targetId: String(SF), direction: "reclaim", amount: big, requestKey: key() });
  assert.equal(back.status, 200, JSON.stringify(back.body));
});

await check("take back more than the account has is refused with its balance", async () => {
  const before = [await wallet(A), await wallet(F)];
  const r = await transfer(actors.admin(), { targetId: String(F), direction: "reclaim", amount: 999999, requestKey: key() });
  assert.equal(r.status, 400);
  assert.match(r.body.message, /Franchise One has only ₹2,000\.50/);
  const zero = await transfer(actors.admin(), { targetId: String(S), direction: "reclaim", amount: 1 });
  assert.equal(zero.status, 400);
  assert.match(zero.body.message, /no balance to take back/);
  assert.deepEqual([await wallet(A), await wallet(F)], before);
});

await check("bad input, foreign and own accounts are refused", async () => {
  for (const amount of [0, -5, "abc", "", null, 1e12]) {
    const r = await transfer(actors.admin(), { targetId: String(F), direction: "send", amount });
    assert.equal(r.status, 400, `amount ${amount}`);
  }
  assert.equal((await transfer(actors.admin(), { targetId: String(F), direction: "steal", amount: 1 })).status, 400);
  assert.equal((await transfer(actors.admin(), { targetId: String(F), direction: "send", amount: 1, requestKey: "x" })).status, 400);
  assert.equal((await transfer(actors.admin(), { targetId: String(X), direction: "send", amount: 1 })).status, 404);
  assert.equal((await transfer(actors.admin(), { targetId: String(A), direction: "send", amount: 1 })).status, 400);
  assert.equal((await transfer(actors.f(), { targetId: String(SF), direction: "reclaim", amount: 1 })).status, 403, "a child cannot take from its parent");
  assert.equal((await transfer(actors.admin(), { targetId: "not-an-id", direction: "send", amount: 1 })).status, 400);
});

/* -------------------------------------------------------------- rounding */
await check("float noise in old balances never blocks 'take full balance' or leaves -0.00", async () => {
  await User.updateOne({ _id: S }, { $set: { bookingWallet: 99.99999999 } });
  const r = await transfer(actors.admin(), { targetId: String(S), direction: "reclaim", amount: 100, requestKey: key() });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(await wallet(S), 0);
  assert.ok(!Object.is(r.body.data.targetWallet, -0));
  await User.updateOne({ _id: S }, { $set: { bookingWallet: 0.1 } });
  const a = await transfer(actors.admin(), { targetId: String(S), direction: "send", amount: 0.2, requestKey: key() });
  assert.equal(a.status, 200);
  assert.equal(await wallet(S), 0.3, "0.1 + 0.2 is stored as 0.3");
  await transfer(actors.admin(), { targetId: String(S), direction: "reclaim", amount: 0.3, requestKey: key() });
  assert.equal(await wallet(S), 0);
});

/* -------------------------------------------------------------- failure undo */
await check("a failure after the wallets moved undoes everything (journal, wallets, ledger)", async () => {
  const before = [await wallet(A), await wallet(F)];
  const ledgerCount = await Ledger.countDocuments();
  const journalCount = await WalletTransfer.countDocuments();
  const original = Ledger.insertMany;
  Ledger.insertMany = async () => { throw new Error("disk full (simulated)"); };
  let r;
  try {
    r = await transfer(actors.admin(), { targetId: String(F), direction: "send", amount: 50, requestKey: key() });
  } finally {
    Ledger.insertMany = original;
  }
  assert.equal(r.status, 500);
  assert.match(r.body.message, /No money was moved/);
  assert.deepEqual([await wallet(A), await wallet(F)], before);
  assert.equal(await Ledger.countDocuments(), ledgerCount);
  assert.equal(await WalletTransfer.countDocuments(), journalCount);
});

/* -------------------------------------------------------------- top-up */
await check("lab top-up: ledger row, legacy list, idempotent; franchises cannot top up", async () => {
  const before = await wallet(A);
  const k = key();
  const r = await call(api.postLabTopUp, { user: actors.staff(), body: { amount: "750", remarks: "Bank deposit", requestKey: k } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.data.balance, before + 750);
  assert.equal(r.body.data.previousBalance, before);
  const row = await Ledger.findOne({ transactionId: r.body.data.transactionId }).lean();
  assert.equal(row.type, "credit");
  assert.equal(row.description, "Amount added to lab wallet");
  assert.equal(row.remarks, "Bank deposit");
  const again = await call(api.postLabTopUp, { user: actors.admin(), body: { amount: "750", requestKey: k } });
  assert.equal(again.body.data.duplicate, true);
  assert.equal(await wallet(A), before + 750);
  await new Promise((resolve) => setTimeout(resolve, 100)); // legacy list is written after the answer
  const legacy = await User.findById(A).select("bookingLedger").lean();
  assert.ok(legacy.bookingLedger.some((e) => e.transactionId === r.body.data.transactionId));
  assert.equal((await call(api.postLabTopUp, { user: actors.sf(), body: { amount: 10 } })).status, 403);
  // older route keeps its answer shape
  const old = await call(userApi.addBookingWalletAmount, { user: actors.admin(), body: { amount: 25 } });
  assert.equal(old.status, 200, JSON.stringify(old.body));
  assert.equal(old.body.data.amountAdded, 25);
  assert.equal(old.body.data.currentBalance, before + 775);
});

/* -------------------------------------------------------------- recent */
await check("recent transfers: names, kinds, staff, notes; filter by account inside the network only", async () => {
  const r = await call(api.getRecentTransfers, { user: actors.admin(), query: { limit: 50 } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const kinds = new Set(r.body.data.map((x) => x.kind));
  for (const kind of ["send", "reclaim", "topup"]) assert.ok(kinds.has(kind), kind);
  const first = r.body.data.find((x) => x.transactionId === firstTxn);
  assert.equal(first.counterpart.name, "Franchise One");
  assert.equal(first.remarks, "UPI ref 4521");
  assert.ok(r.body.data.some((x) => x.performedBy === "Front Desk"));
  assert.ok(r.body.data.every((x) => x.remarks !== "Wallet Transfer"), "default remarks are hidden");
  const times = r.body.data.map((x) => new Date(x.createdAt).getTime());
  assert.deepEqual([...times].sort((a, b) => b - a), times, "newest first");

  const onlyF = await call(api.getRecentTransfers, { user: actors.admin(), query: { account: String(F) } });
  assert.ok(onlyF.body.data.length >= 2);
  assert.ok(onlyF.body.data.every((x) => x.counterpart && x.counterpart.id === String(F)));
  const foreign = await call(api.getRecentTransfers, { user: actors.f(), query: { account: String(SF) } });
  assert.equal(foreign.status, 403);
  const childView = await call(api.getRecentTransfers, { user: actors.f() });
  assert.ok(childView.body.data.some((x) => x.kind === "received"));
  assert.ok(childView.body.data.some((x) => x.kind === "deducted"));
});

/* -------------------------------------------------------------- reconciliation */
await check("every wallet equals its opening balance plus its ledger (no money created or lost)", async () => {
  for (const id of [A, SF, F]) {
    const rows = await Ledger.find({ userId: id }).lean();
    const net = rows.reduce((sum, row) => sum + (row.type === "credit" ? row.amount : -row.amount), 0);
    assert.equal(Math.round((START[id] + net) * 100) / 100, await wallet(id), `account ${id}`);
  }
  const journals = await WalletTransfer.find({ status: { $ne: "completed" } }).lean();
  assert.equal(journals.length, 0, "no unfinished journal rows");
  const legacy = await transfer(actors.sf(), { targetId: String(F), direction: "send", amount: 1 });
  assert.equal(legacy.status, 200, "requests without a key still work");
});

await mongoose.disconnect();
if (failures) {
  console.log(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall wallet transfer checks passed");

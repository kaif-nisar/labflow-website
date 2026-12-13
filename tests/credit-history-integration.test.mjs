// Integration test: Credit History API against a THROWAWAY local MongoDB.
//
// The test DROPS its database. It refuses to run unless CREDIT_TEST_URI points
// at localhost / 127.0.0.1 and the database name contains "credit_test":
//
//   mongod --port 27996 --dbpath <empty dir>
//   CREDIT_TEST_URI="mongodb://127.0.0.1:27996/labflow_credit_test" \
//     node tests/credit-history-integration.test.mjs
import assert from "node:assert/strict";

const URI = process.env.CREDIT_TEST_URI || "";
let parsed = null;
try {
  parsed = new URL(URI);
} catch {
  parsed = null;
}
const dbName = parsed ? decodeURIComponent(parsed.pathname.replace(/^\//, "")) : "";
if (!parsed || parsed.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) || !/credit_test/i.test(dbName)) {
  console.log("SKIP  credit history integration test - set CREDIT_TEST_URI to a LOCAL throwaway database whose name contains 'credit_test'");
  process.exit(0);
}

const { default: mongoose } = await import("mongoose");
const api = await import("../src/controllers/creditHistory.controller.js");

await mongoose.connect(URI);
await mongoose.connection.db.dropDatabase();
const db = mongoose.connection.db;
const { ObjectId } = mongoose.Types;
const DAY = 86400000;
const now = Date.now();
const at = (days, hours = 10) => new Date(now + days * DAY + hours * 3600000 - (now % DAY));

/* ------------------------------------------------------------------ seed */
const T1 = new ObjectId();
const T2 = new ObjectId();
const A = new ObjectId();   // admin
const SF = new ObjectId();  // super franchisee (by admin)
const SF2 = new ObjectId(); // another super franchisee (by admin)
const F = new ObjectId();   // franchisee (by SF)
const F2 = new ObjectId();  // franchisee (by SF2)
const S = new ObjectId();   // sub franchisee (by F)
const ST = new ObjectId();  // staff of SF
const X = new ObjectId();   // admin of another lab
const GONE = new ObjectId(); // a deleted sub franchisee
const TW1 = new ObjectId(); // two franchisees with the same name
const TW2 = new ObjectId();
const tenant1 = { _id: T1, name: "City Diagnostics", modelType: "4layer" };

await db.collection("users").insertMany([
  { _id: A, username: "city", email: "a@example.test", fullName: "rahul verma", role: "admin", tenantId: T1, bookingWallet: 90000 },
  { _id: SF, username: "city/sf1", email: "sf@example.test", fullName: "super one", role: "superFranchisee", tenantId: T1, createdBy: A, parentUser: A, bookingWallet: 4000 },
  { _id: SF2, username: "city/sf2", email: "sf2@example.test", fullName: "super two", role: "superFranchisee", tenantId: T1, createdBy: A, parentUser: A, bookingWallet: 0 },
  { _id: F, username: "city/sf1/f1", email: "f@example.test", fullName: "franchise one", role: "franchisee", tenantId: T1, createdBy: SF, parentUser: SF, bookingWallet: 2750, overdraftAllowed: true, overdraftLimit: 500 },
  { _id: F2, username: "city/sf2/f2", email: "f2@example.test", fullName: "franchise two", role: "franchisee", tenantId: T1, createdBy: SF2, parentUser: SF2, bookingWallet: 0 },
  { _id: S, username: "city/sf1/f1/s1", email: "s@example.test", fullName: "sub centre", role: "subFranchisee", tenantId: T1, createdBy: F, parentUser: F, bookingWallet: 300, isActive: false },
  { _id: ST, username: "sf-desk", email: "st@example.test", fullName: "front desk", role: "staff", tenantId: T1, createdBy: SF, parentUser: SF, parentRole: "superFranchisee", permissions: { canManagePayments: true } },
  { _id: X, username: "other", email: "x@example.test", fullName: "other lab", role: "admin", tenantId: T2, bookingWallet: 5 },
  { _id: TW1, username: "city/sf1/tw1", email: "tw1@example.test", fullName: "twin centre", role: "franchisee", tenantId: T1, createdBy: SF, parentUser: SF },
  { _id: TW2, username: "city/sf1/tw2", email: "tw2@example.test", fullName: "Twin Centre", role: "franchisee", tenantId: T1, createdBy: SF, parentUser: SF },
]);

const row = (doc) => ({ username: "", discountamount: 0, discountunit: 0, testDetails: [], sampleBarcodeId: [], ...doc });
await db.collection("ledgers").insertMany([
  // F: legacy wording, name only
  row({ userId: F, transactionId: "#CR100", amount: 5000, type: "credit", description: "Amount received from Admin: rahul", remarks: "Amount received from admin", balanceAfterTransaction: 5000, createdAt: at(-20) }),
  // F: legacy credit from SF (id in the text, no journal)
  row({ userId: F, transactionId: "#CR101", amount: 1000, type: "credit", description: `Received from Super Franchisee ID: ${SF}`, remarks: "Online Payment", balanceAfterTransaction: 6000, createdAt: at(-15) }),
  // F: legacy take-back by the lab, written as "Transferred to Admin"
  row({ userId: F, transactionId: "#CR102", amount: 1500, type: "debit", description: `Transferred to Admin ID: ${A}`, remarks: "Wallet Transfer", balanceAfterTransaction: 4500, createdAt: at(-12) }),
  // F: booking, commission, cancellation: never on Credit History
  row({ userId: F, transactionId: "#CR103", amount: 800, type: "debit", description: "Booking for BK1", balanceAfterTransaction: 3700, caseId: new ObjectId(), createdAt: at(-11) }),
  row({ userId: F, transactionId: "#CR104", amount: 40, type: "credit", description: "BK2", receivedFrom: "city/sf1/f1/s1", balanceAfterTransaction: 3740, caseId: new ObjectId(), createdAt: at(-10) }),
  row({ userId: F, transactionId: "#CNL105", amount: 800, type: "credit", description: "Booking cancellation refund for BK1", balanceAfterTransaction: 4540, createdAt: at(-9) }),
  // F: new journal-backed transfers
  row({ userId: F, transactionId: "#CR200AAA", amount: 1000, type: "debit", description: `Transferred to Sub Franchisee ID: ${S}`, remarks: "for kits", balanceAfterTransaction: 3540, createdAt: at(-8) }),
  row({ userId: F, transactionId: "#CR201BBB", amount: 200, type: "credit", description: `Received from Sub Franchisee ID: ${S}`, remarks: "Wallet Transfer", balanceAfterTransaction: 3740, createdAt: at(-6) }),
  row({ userId: F, transactionId: "#CR202CCC", amount: 990, type: "debit", description: `Deducted by Super Franchisee ID: ${SF}`, remarks: "excess credit", balanceAfterTransaction: 2750, createdAt: at(-4) }),
  // F: transfer to an account that was deleted later
  row({ userId: F, transactionId: "#CR203", amount: 25, type: "debit", description: `Transferred to Sub Franchisee ID: ${GONE}`, remarks: "Wallet Transfer", balanceAfterTransaction: 2725, createdAt: at(-3) }),
  // F: outside a 30-day window
  row({ userId: F, transactionId: "#CR099", amount: 70, type: "credit", description: `Received from Super Franchisee ID: ${SF}`, balanceAfterTransaction: 70, createdAt: at(-45) }),
  // A: lab top-ups (new, legacy, legacy) and its side of #CR102
  row({ userId: A, transactionId: "#CR300DDD", amount: 50000, type: "credit", description: "Amount added to lab wallet", remarks: "Wallet top-up", balanceAfterTransaction: 90000, createdAt: at(-2) }),
  row({ userId: A, transactionId: "#CR301", amount: 1000, type: "credit", description: "Amount added to booking wallet", balanceAfterTransaction: 40000, createdAt: at(-14) }),
  row({ userId: A, transactionId: "#CR302", amount: 500, type: "credit", description: "Self Amount increased by Admin", remarks: "Amount added to booking wallet", balanceAfterTransaction: 39000, createdAt: at(-13) }),
  row({ userId: A, transactionId: "#CR102", amount: 1500, type: "credit", description: `Received from Franchisee ID: ${F}`, remarks: "Wallet Transfer", balanceAfterTransaction: 38500, createdAt: at(-12) }),
  // SF: its side of #CR202CCC (made by its staff), and older name-only rows
  row({ userId: SF, transactionId: "#CR202CCC", amount: 990, type: "credit", description: `Received from Franchisee ID: ${F}`, remarks: "excess credit", balanceAfterTransaction: 4000, createdAt: at(-4) }),
  row({ userId: SF, transactionId: "#CR400", amount: 300, type: "debit", description: "Amount assigned to Franchisee: Franchise One", remarks: "Amount assignment to franchisee", balanceAfterTransaction: 3010, createdAt: at(-5) }),
  row({ userId: SF, transactionId: "#CR401", amount: 100, type: "debit", description: "Amount assigned to Franchisee: twin centre", balanceAfterTransaction: 3310, createdAt: at(-5, 9) }),
  row({ userId: SF, transactionId: "#CR402", amount: 50, type: "debit", description: "Amount assigned to Franchisee: city/sf1/f1", balanceAfterTransaction: 3410, createdAt: at(-5, 8) }),
  // other lab
  row({ userId: X, transactionId: "#CRX", amount: 9, type: "credit", description: "Amount received", balanceAfterTransaction: 9, createdAt: at(-5) }),
]);

await db.collection("wallettransfers").insertMany([
  { tenantId: T1, transactionId: "#CR200AAA", kind: "send", accountId: F, targetId: S, targetRole: "subFranchisee", targetName: "sub centre", amount: 1000, status: "completed", performedBy: F, performedByName: "franchise one", performedByRole: "franchisee", createdAt: at(-8) },
  { tenantId: T1, transactionId: "#CR201BBB", kind: "reclaim", accountId: F, targetId: S, targetRole: "subFranchisee", targetName: "sub centre", amount: 200, status: "completed", performedBy: F, performedByName: "franchise one", performedByRole: "franchisee", createdAt: at(-6) },
  { tenantId: T1, transactionId: "#CR202CCC", kind: "reclaim", accountId: SF, targetId: F, targetRole: "franchisee", targetName: "franchise one", amount: 990, status: "completed", performedBy: ST, performedByName: "front desk", performedByRole: "staff", createdAt: at(-4) },
  { tenantId: T1, transactionId: "#CR300DDD", kind: "topup", accountId: A, amount: 50000, status: "completed", performedBy: A, performedByName: "rahul verma", performedByRole: "admin", createdAt: at(-2) },
]);

/* -------------------------------------------------------------- helpers */
const actor = (id, role, extra = {}) => ({ _id: id, tenantId: tenant1, role, ...extra });
const actors = {
  admin: () => actor(A, "admin"),
  sf: () => actor(SF, "superFranchisee"),
  staff: () => actor(ST, "staff", { parentUser: SF, parentRole: "superFranchisee" }),
  f: () => actor(F, "franchisee"),
  sf2: () => actor(SF2, "superFranchisee"),
  s: () => actor(S, "subFranchisee"),
};
function call(user, query = {}) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, body: payload }); return this; },
    };
    api.getCreditHistory({ query, user }, res);
  });
}
const month = { from: at(-30, 0).toISOString(), to: new Date(now + DAY).toISOString() };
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
const byTxn = (body) => new Map(body.transactions.map((t) => [t.txn, t]));

/* ---------------------------------------------------------------- tests */
await check("own history: transfers only, newest first, inside the period", async () => {
  const r = await call(actors.f(), month);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.transactions.map((t) => t.txn), ["#CR203", "#CR202CCC", "#CR201BBB", "#CR200AAA", "#CR102", "#CR101", "#CR100"]);
  assert.equal(r.body.truncated, false);
});

await check("each row is classified from the account's side", async () => {
  const rows = byTxn((await call(actors.f(), month)).body);
  assert.equal(rows.get("#CR100").kind, "received");
  assert.equal(rows.get("#CR101").kind, "received");
  assert.equal(rows.get("#CR102").kind, "deducted", "legacy take-back by the lab");
  assert.equal(rows.get("#CR200AAA").kind, "given");
  assert.equal(rows.get("#CR201BBB").kind, "takenBack", "journal: reclaim made by this account");
  assert.equal(rows.get("#CR202CCC").kind, "deducted", "journal: reclaim made by the parent");
  assert.equal(rows.get("#CR203").kind, "given", "deleted account still classified by the role word");
});

await check("counterparty: names, roles, relation, deleted and name-only accounts", async () => {
  const rows = byTxn((await call(actors.f(), month)).body);
  const sf = rows.get("#CR101").counterparty;
  assert.deepEqual(
    { id: sf.id, name: sf.name, username: sf.username, role: sf.role, relation: sf.relation, known: sf.known },
    { id: String(SF), name: "Super One", username: "city/sf1", role: "superFranchisee", relation: "parent", known: true },
  );
  const sub = rows.get("#CR200AAA").counterparty;
  assert.equal(sub.name, "Sub Centre");
  assert.equal(sub.relation, "child");
  assert.equal(sub.active, false, "inactive account is flagged");
  assert.equal(rows.get("#CR102").counterparty.name, "Rahul Verma");
  const legacy = rows.get("#CR100").counterparty;
  assert.equal(legacy.name, "Rahul");
  assert.equal(legacy.role, "admin");
  assert.equal(legacy.known, false);
  const gone = rows.get("#CR203").counterparty;
  assert.equal(gone.name, "Deleted account");
  assert.equal(gone.id, String(GONE));
  assert.equal(gone.relation, "child");
});

await check("remarks: typed notes kept, server defaults dropped; balances and performer", async () => {
  const rows = byTxn((await call(actors.f(), month)).body);
  assert.equal(rows.get("#CR200AAA").remarks, "for kits");
  assert.equal(rows.get("#CR101").remarks, "");
  assert.equal(rows.get("#CR100").remarks, "");
  assert.equal(rows.get("#CR202CCC").balanceAfter, 2750);
  assert.equal(rows.get("#CR200AAA").by, null, "the owner's own transfer needs no name");
  assert.equal(rows.get("#CR202CCC").by, null, "the parent's staff name is not shown to the child");
});

await check("account block: wallet, overdraft, parent", async () => {
  const { body } = await call(actors.f(), month);
  assert.equal(body.account.id, String(F));
  assert.equal(body.account.name, "Franchise One");
  assert.equal(body.account.wallet, 2750);
  assert.equal(body.account.overdraftAllowed, true);
  assert.equal(body.account.overdraftLimit, 500);
  assert.equal(body.account.self, true);
  assert.deepEqual(body.account.parent, { id: String(SF), name: "Super One", role: "superFranchisee" });
});

await check("lab top-ups (new and older wording) have no counterparty", async () => {
  const r = await call(actors.admin(), month);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rows = byTxn(r.body);
  ["#CR300DDD", "#CR301", "#CR302"].forEach((txn) => {
    assert.equal(rows.get(txn).kind, "topup", txn);
    assert.equal(rows.get(txn).counterparty, null, txn);
  });
  assert.equal(rows.get("#CR300DDD").by, null, "made by the admin itself");
  assert.equal(rows.get("#CR102").kind, "takenBack", "lab side of the legacy take-back");
  assert.equal(rows.get("#CR102").counterparty.relation, "child");
  assert.equal(r.body.account.parent, null);
});

await check("staff who made a transfer are named on the account that made it", async () => {
  const rows = byTxn((await call(actors.sf(), month)).body);
  assert.equal(rows.get("#CR202CCC").kind, "takenBack");
  assert.deepEqual(rows.get("#CR202CCC").by, { name: "Front Desk", role: "staff" });
  assert.equal(rows.get("#CR202CCC").counterparty.id, String(F));
});

await check("older name-only rows: matched to the one account with that name or username, never guessed", async () => {
  const rows = byTxn((await call(actors.sf(), month)).body);
  const byFullName = rows.get("#CR400").counterparty;
  assert.equal(byFullName.id, String(F));
  assert.equal(byFullName.known, true);
  assert.equal(byFullName.relation, "child");
  assert.equal(rows.get("#CR400").kind, "given");
  assert.equal(rows.get("#CR402").counterparty.id, String(F), "username matches too");
  const twin = rows.get("#CR401").counterparty;
  assert.equal(twin.id, null, "two accounts share the name: not matched");
  assert.equal(twin.known, false);
  assert.equal(twin.name, "Twin Centre");
  assert.equal(rows.get("#CR401").kind, "given", "still classified from the role word");
});

await check("network: a parent, its staff and the lab may open a downline account", async () => {
  for (const [who, user] of [["sf", actors.sf()], ["staff", actors.staff()], ["admin", actors.admin()]]) {
    const r = await call(user, { ...month, account: String(F) });
    assert.equal(r.status, 200, `${who}: ${JSON.stringify(r.body)}`);
    assert.equal(r.body.account.id, String(F));
    assert.equal(r.body.account.self, false, who);
    assert.equal(r.body.transactions.length, 7, who);
  }
  const own = await call(actors.staff(), month);
  assert.equal(own.body.account.id, String(SF), "staff see their parent account");
  assert.equal(own.body.account.self, true);
});

await check("outside the network: refused", async () => {
  assert.equal((await call(actors.sf2(), { ...month, account: String(F) })).status, 403, "another branch");
  assert.equal((await call(actors.s(), { ...month, account: String(F) })).status, 403, "a child cannot open its parent");
  assert.equal((await call(actors.f(), { ...month, userId: String(F2) })).status, 403, "older parameter name, same rule");
  assert.equal((await call(actors.f(), { ...month, account: String(X) })).status, 404, "another lab");
  assert.equal((await call(actors.f(), { ...month, account: "not-an-id" })).status, 400);
});

await check("period: validated, default 30 days, older parameters still work", async () => {
  assert.equal((await call(actors.f(), { from: month.to, to: month.from })).status, 400, "start after end");
  assert.equal((await call(actors.f(), { from: "nope", to: month.to })).status, 400, "invalid date");
  assert.equal((await call(actors.f(), { from: at(-800).toISOString(), to: month.to })).status, 400, "more than two years");
  const fallback = await call(actors.f(), {});
  assert.equal(fallback.status, 200);
  assert.equal(fallback.body.transactions.length, 7, "no period = last 30 days");
  const wide = await call(actors.f(), { timeStamp: "60" });
  assert.equal(wide.body.transactions.length, 8, "timeStamp in days");
  const ist = (d) => new Date(d.getTime() + 5.5 * 3600000).toISOString().slice(0, 10);
  const days = await call(actors.f(), { startDate: ist(at(-13)), endDate: ist(at(-7)) });
  assert.equal(days.status, 200);
  assert.deepEqual(days.body.transactions.map((t) => t.txn), ["#CR200AAA", "#CR102"]);
});

await mongoose.disconnect();
if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll credit history checks passed");

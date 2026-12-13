// Integration test: Track Ledger statement API against a THROWAWAY local MongoDB.
//
// The test DROPS its database. It refuses to run unless LEDGER_TEST_URI points
// at localhost / 127.0.0.1 and the database name contains "ledger_test":
//
//   mongod --port 27994 --dbpath <empty dir>
//   LEDGER_TEST_URI="mongodb://127.0.0.1:27994/labflow_ledger_test" \
//     node tests/ledger-statement-integration.test.mjs
import assert from "node:assert/strict";

const URI = process.env.LEDGER_TEST_URI || "";
let parsed = null;
try {
  parsed = new URL(URI);
} catch {
  parsed = null;
}
const dbName = parsed ? decodeURIComponent(parsed.pathname.replace(/^\//, "")) : "";
if (!parsed || parsed.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) || !/ledger_test/i.test(dbName)) {
  console.log("SKIP  ledger statement integration test - set LEDGER_TEST_URI to a LOCAL throwaway database whose name contains 'ledger_test'");
  process.exit(0);
}

const { default: mongoose } = await import("mongoose");
const { Ledger } = await import("../src/models/ledger.model.js");
const api = await import("../src/controllers/ledgerStatement.controller.js");

await mongoose.connect(URI);
await mongoose.connection.db.dropDatabase();
await Ledger.init();
const db = mongoose.connection.db;
const { ObjectId } = mongoose.Types;
const DAY = 86400000;
const now = Date.now();
const at = (days, hours = 10) => new Date(now + days * DAY + hours * 3600000 - (now % DAY));

/* ------------------------------------------------------------------ seed */
const T1 = new ObjectId();
const T2 = new ObjectId();
const A = new ObjectId();   // admin
const SF = new ObjectId();  // super franchisee (created by admin)
const F = new ObjectId();   // franchisee (created by SF)
const S = new ObjectId();   // sub franchisee (created by F)
const ST = new ObjectId();  // staff of F
const X = new ObjectId();   // other tenant
const B0 = new ObjectId();
const B1 = new ObjectId();
const B2 = new ObjectId();
const B3 = new ObjectId();
const B9 = new ObjectId();

const tenant1 = { _id: T1, name: "City Diagnostics", modelType: "4layer" };
await db.collection("users").insertMany([
  { _id: A, username: "city-admin", email: "city-admin@example.test", fullName: "rahul verma", role: "admin", tenantId: T1, bookingWallet: 18000 },
  { _id: SF, username: "sf-one", email: "sf-one@example.test", fullName: "super one", role: "superFranchisee", tenantId: T1, createdBy: A, parentUser: A, bookingWallet: 0 },
  { _id: F, username: "fr-one", email: "fr-one@example.test", fullName: "franchise one", role: "franchisee", tenantId: T1, createdBy: SF, parentUser: SF, bookingWallet: 5300, overdraftAllowed: true, overdraftLimit: 1000 },
  { _id: S, username: "sub-one", email: "sub-one@example.test", fullName: "sub centre", role: "subFranchisee", tenantId: T1, createdBy: F, parentUser: F, bookingWallet: 650 },
  { _id: ST, username: "fr-staff", email: "fr-staff@example.test", fullName: "front desk", role: "staff", tenantId: T1, createdBy: F, parentUser: F, permissions: { canManagePayments: true } },
  { _id: X, username: "other", email: "other@example.test", fullName: "other lab", role: "admin", tenantId: T2, bookingWallet: 1 },
]);

const ledger = (doc) => ({ username: "", discountamount: 0, discountunit: 0, testDetails: [], sampleBarcodeId: [], ...doc });
await db.collection("ledgers").insertMany([
  // franchisee F
  ledger({ userId: F, transactionId: "#CR1", amount: 5000, type: "credit", description: "Amount received from Admin: rahul", balanceAfterTransaction: 5000, createdAt: at(-40) }),
  ledger({ userId: F, transactionId: "#CR2", amount: 2000, type: "credit", description: `Received from Admin ID: ${A}`, remarks: "Online Payment", balanceAfterTransaction: 7000, createdAt: at(-10) }),
  ledger({ userId: F, transactionId: "#CR3", amount: 800, type: "debit", description: "Booking for BK1", balanceAfterTransaction: 6200, caseId: B1, patientName: "amit kumar", sampleBarcodeId: ["BC1"], testDetails: [{ testName: "CBC", testPrice: 300 }, { testName: "LFT", testPrice: 500 }], createdAt: at(-9) }),
  ledger({ userId: F, transactionId: "#CR4", amount: 50, type: "credit", description: "BK2", balanceAfterTransaction: 6250, caseId: B2, receivedFrom: "sub-one", patientName: "neha", testDetails: [{ testName: "CBC", testPrice: 350, commissionAmount: 50 }], createdAt: at(-8, 11) }),
  ledger({ userId: F, transactionId: "#CNL5", amount: 800, type: "credit", description: "Booking cancellation refund for BK1", balanceAfterTransaction: 7050, caseId: B1, createdAt: at(-7) }),
  ledger({ userId: F, transactionId: "#CR6", amount: 1000, type: "debit", description: `Transferred to Admin ID: ${A}`, remarks: "Wallet Transfer", balanceAfterTransaction: 6050, createdAt: at(-6) }),
  ledger({ userId: F, transactionId: "#CR7", amount: 300, type: "debit", description: "Booking for BK3", balanceAfterTransaction: 5300, caseId: B3, patientName: "ravi", testDetails: [{ testName: "TSH", testPrice: 300 }], createdAt: at(-4) }),
  // sub franchisee S: first entry ever is inside the period
  ledger({ userId: S, transactionId: "#CR8", amount: 350, type: "debit", description: "Booking for BK2", balanceAfterTransaction: 650, caseId: B2, patientName: "neha", createdAt: at(-8) }),
  // admin A: lab-side booking (never touches a wallet) and a transfer
  ledger({ userId: A, transactionId: "#CR9", amount: 1200, type: "debit", description: "Booking for BK9", caseId: B9, patientName: "lab patient", createdAt: at(-5) }),
  ledger({ userId: A, transactionId: "#CR2", amount: 2000, type: "debit", description: `Transferred to Super Franchisee ID: ${F}`, balanceAfterTransaction: 18000, createdAt: at(-10) }),
  // other tenant
  ledger({ userId: X, transactionId: "#CRX", amount: 9, type: "credit", description: "Amount received", balanceAfterTransaction: 9, createdAt: at(-5) }),
]);

const booking = (doc) => ({ tenantId: T1, gender: "Male", tableData: [], selectedItems: [], payments: [], discountamount: 0, discountunit: 0, ...doc });
await db.collection("testbookings").insertMany([
  booking({ _id: B0, bookingId: "BK0", patientName: "old patient", createdBy: F, total: 400, paymentTracked: true, payments: [{ amount: 250, mode: "Card", receivedAt: at(-5), receivedByName: "desk" }], createdAt: at(-30), status: "completed" }),
  booking({ _id: B1, bookingId: "BK1", patientName: "amit kumar", year: "34", createdBy: F, total: 800, paymentTracked: true, payments: [{ amount: 500, mode: "Cash", receivedAt: at(-9) }], createdAt: at(-9), status: "cancelled", cancellation: { cancelledAt: at(-7), reason: "Duplicate" }, tableData: [{ barcodeId: "BC1", testName: "CBC" }], selectedItems: [{ itemId: new ObjectId(), itemType: "test", itemName: "CBC", price: 300 }, { itemId: new ObjectId(), itemType: "test", itemName: "LFT", price: 500 }] }),
  booking({ _id: B2, bookingId: "BK2", patientName: "neha", createdBy: S, total: 350, createdAt: at(-8), status: "pending", doctorName: "dr. mehta" }),
  booking({ _id: B3, bookingId: "BK3", patientName: "ravi", createdBy: F, total: 300, discountamount: 20, discountunit: 6.67, paymentTracked: true, paymentMode: "UPI", payments: [{ amount: 100, mode: "UPI", receivedAt: at(-4) }], createdAt: at(-4), status: "pending", doctorName: "dr. mehta", labName: "main lab" }),
  booking({ _id: B9, bookingId: "BK9", patientName: "lab patient", createdBy: A, total: 1200, createdAt: at(-5), status: "completed" }),
]);
await db.collection("orders").insertOne({ invoiceId: "INV-1", total: 450, products: [{ title: "Vacutainer", quantity: 3, price: 150 }], orderStatus: "pending", createdBy: F, createdAt: at(-5) });

/* -------------------------------------------------------------- helpers */
const actor = (id, extra = {}) => ({ _id: id, tenantId: tenant1, role: "franchisee", ...extra });
function call(handler, { query = {}, user }) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(payload) { resolve({ status: this.statusCode, body: payload }); return this; },
    };
    handler({ query, user }, res);
  });
}
const period = { from: at(-15, 0).toISOString(), to: at(-3, 0).toISOString() };
const statement = (user, account) => call(api.getLedgerStatement, { user, query: { ...period, account } });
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

/* ---------------------------------------------------------------- tests */
await check("account picker lists self + downline only", async () => {
  const r = await call(api.getStatementAccounts, { user: actor(F) });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.accounts.map((a) => a.id), [String(F), String(S)]);
  assert.equal(r.body.accounts[0].name, "Franchise One");
  assert.equal(r.body.accounts[1].depth, 1);
  assert.equal(r.body.modelType, "4layer");
});

await check("staff resolve to their parent account", async () => {
  const r = await call(api.getStatementAccounts, { user: actor(ST, { role: "staff", parentUser: F }) });
  assert.equal(r.body.self, String(F));
  assert.equal(r.body.accounts.length, 2);
});

await check("admin sees the whole tree in parent-first order", async () => {
  const r = await call(api.getStatementAccounts, { user: actor(A, { role: "admin" }) });
  assert.deepEqual(r.body.accounts.map((a) => a.id), [String(A), String(SF), String(F), String(S)]);
});

await check("statement balances reconcile (ledger rows + inventory order)", async () => {
  const r = await statement(actor(F), String(F));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const acc = r.body.accounts[0];
  assert.equal(acc.opening, 5000);
  assert.equal(acc.credits, 2850);
  assert.equal(acc.debits, 2550);
  assert.equal(acc.closing, 5300);
  assert.equal(acc.difference, 0);
  assert.deepEqual(r.body.entries.map((e) => e.category), ["wallet_in", "booking", "commission", "refund", "wallet_out", "inventory", "booking"]);
  const order = r.body.entries.find((e) => e.category === "inventory");
  assert.equal(order.balance, 5600);
  assert.equal(order.order.items[0].title, "Vacutainer");
});

await check("narration and counterparties use names, not ids", async () => {
  const r = await statement(actor(F), String(F));
  const [topUp, , commission, , transfer] = r.body.entries;
  assert.equal(topUp.narration, "Received from Admin Rahul Verma");
  assert.equal(topUp.counterparty.name, "Rahul Verma");
  assert.equal(topUp.remarks, "Online Payment");
  assert.equal(commission.counterparty.name, "Sub Centre");
  assert.equal(commission.narration, "Commission on booking BK2");
  assert.equal(commission.tests[0].commission, 50);
  assert.ok(!transfer.narration.includes(String(A)));
});

await check("bookings carry patient payments; own vs linked", async () => {
  const r = await statement(actor(F), String(F));
  const byNo = Object.fromEntries(r.body.bookings.map((b) => [b.bookingId, b]));
  assert.equal(byNo.BK1.own, true);
  assert.equal(byNo.BK1.cancelled, true);
  assert.equal(byNo.BK1.cancelReason, "Duplicate");
  assert.equal(byNo.BK3.net, 280);
  assert.equal(byNo.BK3.paid, 100);
  assert.equal(byNo.BK3.due, 180);
  assert.equal(byNo.BK3.paymentStatus, "partial");
  assert.equal(byNo.BK3.doctor, "Dr. Mehta");
  assert.equal(byNo.BK2.own, false); // linked through the commission row
  assert.equal(byNo.BK2.paymentStatus, "untracked");
  assert.equal(byNo.BK0.own, false); // only collected on in the period
});

await check("collections are payments received inside the period", async () => {
  const r = await statement(actor(F), String(F));
  assert.deepEqual(r.body.collections.map((c) => `${c.mode}:${c.amount}`), ["Cash:500", "Card:250", "UPI:100"]);
});

await check("opening balance when the first ever row is inside the period", async () => {
  const r = await statement(actor(F), String(S));
  assert.equal(r.body.accounts[0].opening, 1000);
  assert.equal(r.body.accounts[0].closing, 650);
});

await check("lab-side booking rows carry no wallet balance", async () => {
  const r = await statement(actor(A, { role: "admin" }), String(A));
  const lab = r.body.entries.find((e) => e.category === "booking");
  assert.equal(lab.wallet, false);
  assert.equal(lab.balance, null);
  const acc = r.body.accounts[0];
  assert.equal(acc.opening, 20000);
  assert.equal(acc.debits, 2000); // the lab booking is not a wallet debit
  assert.equal(acc.closing, 18000);
});

await check("consolidated statement covers the whole network", async () => {
  const r = await statement(actor(F), "all");
  assert.equal(r.body.scope, "all");
  assert.equal(r.body.accounts.length, 2);
  assert.equal(r.body.totals.closing, 5950);
  assert.equal(r.body.bookings.find((b) => b.bookingId === "BK2").own, true);
});

await check("accounts outside the network are refused", async () => {
  const up = await statement(actor(F), String(SF));
  assert.equal(up.status, 403);
  const foreign = await statement(actor(F), String(X));
  assert.equal(foreign.status, 403);
  const junk = await statement(actor(F), "not-an-id");
  assert.equal(junk.status, 403);
});

await check("bad periods are refused", async () => {
  const swapped = await call(api.getLedgerStatement, { user: actor(F), query: { from: period.to, to: period.from } });
  assert.equal(swapped.status, 400);
  const long = await call(api.getLedgerStatement, { user: actor(F), query: { from: at(-800).toISOString(), to: at(0).toISOString() } });
  assert.equal(long.status, 400);
  const missing = await call(api.getLedgerStatement, { user: actor(F), query: {} });
  assert.equal(missing.status, 400);
});

await check("empty period still returns balances", async () => {
  const r = await call(api.getLedgerStatement, { user: actor(F), query: { from: at(-60, 0).toISOString(), to: at(-50, 0).toISOString(), account: String(F) } });
  assert.equal(r.status, 200);
  assert.equal(r.body.entries.length, 0);
  assert.equal(r.body.accounts[0].opening, 0); // balance before the first row after the period (the 5000 top-up)
  assert.equal(r.body.accounts[0].closing, 0);
});

await mongoose.disconnect();
if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nAll ledger statement checks passed");

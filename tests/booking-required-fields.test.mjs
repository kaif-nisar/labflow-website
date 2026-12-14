// Every booking needs a patient name, an age and at least one test, panel or
// package: on the booking pages (client helper) and on the server (controllers
// and the copilot booking tool). No database is used: the controllers are
// stopped by validation before any query, or a query is stubbed.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as cheerio from "cheerio";

import "../public/js/bookingPatientHelpers.js";
import { getPatientAgeError } from "../src/utils/bookingHeaderMetadata.js";
import { newBooking } from "../src/models/NewBooking.model.js";
import {
  NewBookingcontroller,
  editbookingbookedtests,
  editBookingController,
} from "../src/controllers/NewBooking.controller.js";
import { executeCreateBooking } from "../src/copilot/copilot.tools.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const helpers = globalThis.LabflowBookingHelpers;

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

const fakeRes = () => {
  const res = { statusCode: 200, body: null };
  res.status = (code) => { res.statusCode = code; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
};

// asyncHandler does not return its promise: wait for res.json or next(err).
const runHandler = (handler, req) => new Promise((resolve, reject) => {
  const res = fakeRes();
  const originalJson = res.json;
  res.json = (body) => { originalJson(body); resolve(res); return res; };
  const timer = setTimeout(() => reject(new Error("handler did not answer")), 3000);
  Promise.resolve(handler(req, res, (err) => { clearTimeout(timer); reject(err); }))
    .then(() => { if (res.body) clearTimeout(timer); })
    .catch((err) => { clearTimeout(timer); reject(err); });
});

const TENANT_ID = "64b000000000000000000001";
const ADMIN_ID = "64b000000000000000000002";
const adminUser = {
  _id: ADMIN_ID,
  role: "admin",
  username: "admin",
  tenantId: { _id: TENANT_ID, modelType: "1layer" },
};

const oneRow = JSON.stringify([
  { typeOfSample: "Serum", barcodeId: "123456", confirmBarcodeId: "123456", testName: "CBC", ids: [] },
]);

const newBookingBody = (overrides = {}) => ({
  barcodeId: "HL123",
  patientName: "Mr. Rahul Sharma",
  year: "32 years",
  tableData: oneRow,
  testIds: JSON.stringify(["64b0000000000000000000aa"]),
  ...overrides,
});

// ---------------------------------------------------------------- client rule

await check("client: age must be a number greater than 0", () => {
  for (const missing of ["", "   ", undefined, null, "abc", "-5"]) {
    assert.equal(helpers.getPatientAgeError(missing), "Patient age is required.", `input ${JSON.stringify(missing)}`);
  }
  for (const zero of ["0", "0.0", 0]) {
    assert.match(helpers.getPatientAgeError(zero), /greater than 0/, `input ${JSON.stringify(zero)}`);
  }
  for (const ok of ["1", "32", "1.5", 45, " 7 "]) {
    assert.equal(helpers.getPatientAgeError(ok), "", `input ${JSON.stringify(ok)}`);
  }
});

await check("client: name, then age, then test selection are required, in that order", () => {
  const nameEl = { id: "name" };
  const ageEl = { id: "age" };
  const searchEl = { id: "search" };
  const refs = { patientName: nameEl, ageValue: ageEl, testSearch: searchEl };

  let error = helpers.validateBookingRequiredFields({ patientName: "  ", ageValue: "", selectedCount: 0 }, refs);
  assert.equal(error.message, "Patient name is required.");
  assert.equal(error.field, nameEl);

  error = helpers.validateBookingRequiredFields({ patientName: "Rahul", ageValue: "", selectedCount: 0 }, refs);
  assert.equal(error.message, "Patient age is required.");
  assert.equal(error.field, ageEl);

  error = helpers.validateBookingRequiredFields({ patientName: "Rahul", ageValue: "32", selectedCount: 0 }, refs);
  assert.equal(error.message, "Select at least one test, panel or package.");
  assert.equal(error.field, searchEl);

  assert.equal(helpers.validateBookingRequiredFields({ patientName: "Rahul", ageValue: "32", selectedCount: 2 }, refs), null);
});

await check("client: pages without test selection (Modify Case) skip the test check", () => {
  assert.equal(helpers.validateBookingRequiredFields({ patientName: "Rahul", ageValue: "32" }, {}), null);
  assert.equal(
    helpers.validateBookingRequiredFields({ patientName: "Rahul", ageValue: "" }, {}).message,
    "Patient age is required."
  );
});

// ---------------------------------------------------------------- server rule

await check("server: an empty age box (unit only) is refused, a real age passes", () => {
  for (const missing of ["", " years", "years", "Years", "undefined", "null", undefined, null, "abc years"]) {
    assert.equal(getPatientAgeError(missing), "Patient age is required", `input ${JSON.stringify(missing)}`);
  }
  for (const zero of ["0 years", "0 days", 0]) {
    assert.match(getPatientAgeError(zero), /greater than 0/, `input ${JSON.stringify(zero)}`);
  }
  for (const ok of ["32 years", "6 months", "1 days", "1.5 years", "32", 32]) {
    assert.equal(getPatientAgeError(ok), "", `input ${JSON.stringify(ok)}`);
  }
});

await check("client and server give the same verdict for the same age text", () => {
  const samples = ["", " ", "abc", "-5", "0", "0 years", "0.0", "1", "32", "32 years", "1.5 months", "7 days", 0, 12];
  for (const sample of samples) {
    assert.equal(
      Boolean(helpers.getPatientAgeError(sample)),
      Boolean(getPatientAgeError(sample)),
      `verdicts differ for ${JSON.stringify(sample)}`
    );
  }
});

// ------------------------------------------------------- new booking endpoint

await check("POST /new-booking refuses a booking without an age (empty age box)", async () => {
  const res = await runHandler(NewBookingcontroller, { user: adminUser, body: newBookingBody({ year: " years" }) });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, "Patient age is required");
});

await check("POST /new-booking refuses age 0", async () => {
  const res = await runHandler(NewBookingcontroller, { user: adminUser, body: newBookingBody({ year: "0 years" }) });
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /greater than 0/);
});

await check("POST /new-booking refuses a booking without a patient name", async () => {
  const res = await runHandler(NewBookingcontroller, { user: adminUser, body: newBookingBody({ patientName: "  " }) });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, "Patient Name is required");
});

await check("POST /new-booking with an age gets past the age check (then refuses no tests)", async () => {
  const res = await runHandler(NewBookingcontroller, {
    user: adminUser,
    body: newBookingBody({ year: "32 years", tableData: "[]" }),
  });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, "At least one test, panel or package is required");
});

// ------------------------------------------------------ edit booking endpoints

const withStubbedBooking = async (fakeBooking, fn) => {
  const originalFindOne = newBooking.findOne;
  const originalFindById = newBooking.findById;
  newBooking.findOne = async () => fakeBooking;
  newBooking.findById = async () => fakeBooking;
  try {
    return await fn();
  } finally {
    newBooking.findOne = originalFindOne;
    newBooking.findById = originalFindById;
  }
};

const savedBooking = (overrides = {}) => ({
  _id: "64b0000000000000000000bb",
  bookingId: "HL123",
  status: "pending",
  patientName: "Mr. Rahul Sharma",
  year: "32 years",
  tableData: [],
  ...overrides,
});

await check("POST /editbookingbookedtests refuses clearing the age", async () => {
  const res = await withStubbedBooking(savedBooking(), () => runHandler(editbookingbookedtests, {
    user: adminUser,
    body: newBookingBody({ year: " years" }),
  }));
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, "Patient age is required");
});

await check("POST /editbookingbookedtests refuses an old booking with no age when none is sent", async () => {
  const body = newBookingBody();
  delete body.year;
  const res = await withStubbedBooking(savedBooking({ year: "" }), () => runHandler(editbookingbookedtests, {
    user: adminUser,
    body,
  }));
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, "Patient age is required");
});

await check("POST /editbookingbookedtests refuses a blank patient name", async () => {
  const res = await runHandler(editbookingbookedtests, {
    user: adminUser,
    body: newBookingBody({ patientName: "   " }),
  });
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, "Patient Name is required");
});

await check("POST /editBooking (Modify Case) refuses clearing the age or the name", async () => {
  let res = await withStubbedBooking(savedBooking(), () => runHandler(editBookingController, {
    user: adminUser,
    body: { bookingId: "HL123", patientName: "Mr. Rahul Sharma", year: " years" },
  }));
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, "Patient age is required");

  res = await withStubbedBooking(savedBooking(), () => runHandler(editBookingController, {
    user: adminUser,
    body: { bookingId: "HL123", patientName: "  ", year: "32 years" },
  }));
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, "Patient Name is required");
});

// ------------------------------------------------------------ copilot booking

await check("copilot booking no longer invents age 30: missing age is refused", async () => {
  await assert.rejects(
    executeCreateBooking({
      bookingData: { patientName: "Rahul Sharma", items: [{ name: "CBC", type: "test" }] },
      tenantId: TENANT_ID,
      userId: ADMIN_ID,
      role: "admin",
      currentUser: adminUser,
    }),
    { message: "Patient age is required" }
  );
});

await check("copilot booking refuses a booking with no tests", async () => {
  await assert.rejects(
    executeCreateBooking({
      bookingData: { patientName: "Rahul Sharma", year: "32", items: [] },
      tenantId: TENANT_ID,
      userId: ADMIN_ID,
      role: "admin",
      currentUser: adminUser,
    }),
    { message: "At least one test, panel or package is required" }
  );
});

// ---------------------------------------------------------------- page markup

await check("every booking page marks the age field required", () => {
  for (const page of ["new_booking.html", "new_booking_copy.html", "editbooking.html", "ModifyCase.html"]) {
    const html = fs.readFileSync(path.join(repoRoot, "private/pages/pages", page), "utf8");
    const $ = cheerio.load(html);
    assert.equal($("#ageValue").length, 1, `${page}: #ageValue missing`);
    assert.ok($("#ageValue").is("[required]"), `${page}: #ageValue is not required`);
    assert.ok($("#patient-name").is("[required]"), `${page}: #patient-name is not required`);
  }
});

console.log(results.join("\n"));
process.exit(process.exitCode || 0);

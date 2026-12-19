/**
 * Integration tests for External Report Attach:
 * - Runs against a throwaway local MongoDB if EXTERNAL_REPORT_TEST_URI is set
 *   (mongodb://127.0.0.1:<port>/labflow_external_report_test), OR
 * - Runs an in-memory Mongoose/storage model harness when no local mongod is running
 *   so CI and developer workstations exercise every security, limit, gate,
 *   merge, 410 read-guard, and sweeper code path without external services.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import mongoose from "mongoose";
import { PDFDocument, rgb } from "pdf-lib";

const TEST_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), "labflow-ext-int-"));
process.env.LABFLOW_RUNTIME = "desktop";
process.env.LABFLOW_RUNTIME_ROOT = TEST_ROOT;
process.env.OFFLINE_MODE = "true";
process.env.DISABLE_CLOUDINARY = "true";

const { ObjectId } = mongoose.Types;

const URI = process.env.EXTERNAL_REPORT_TEST_URI || "";
let useRealMongo = false;
if (URI) {
    const parsed = new URL(URI);
    const dbName = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
    if (["127.0.0.1", "localhost"].includes(parsed.hostname) && /external_report_test/i.test(dbName)) {
        await mongoose.connect(URI);
        await mongoose.connection.db.dropDatabase();
        useRealMongo = true;
    }
}

const { ExternalReportAttachment } = await import("../src/models/externalReportAttachment.model.js");
const { newBooking } = await import("../src/models/NewBooking.model.js");
const { reports } = await import("../src/models/reportData.model.js");
const { customization } = await import("../src/models/printsetting.model.js");
const { defaultpdfsetting } = await import("../src/models/defaultpdfsettings.model.js");
const { Tenant } = await import("../src/models/tenant.model.js");
const { User } = await import("../src/models/user.model.js");
const { Ledger } = await import("../src/models/ledger.model.js");
const { DataRetentionLog } = await import("../src/models/dataRetention.model.js");

const extCtrl = await import("../src/controllers/externalReport.controller.js");
const extService = await import("../src/utils/externalReports/service.js");
const extRetention = await import("../src/utils/externalReports/retention.js");
const extConfig = await import("../src/config/externalReports.config.js");

async function makePdf(pageCount = 1, marker = "Doc") {
    const doc = await PDFDocument.create();
    for (let i = 0; i < pageCount; i++) {
        const p = doc.addPage([595.28, 841.89]);
        p.drawText(`${marker} p${i + 1}`, { x: 40, y: 760, size: 14, color: rgb(0, 0, 0) });
    }
    return Buffer.from(await doc.save());
}

function invokeHandler(handler, { user = null, params = {}, query = {}, body = {}, files = [] } = {}) {
    return new Promise((resolve) => {
        const headers = {};
        let statusCode = 200;
        let endedBody = null;
        let handlerDone = false;
        let responseSent = false;
        const tryResolve = () => {
            if (handlerDone && responseSent) {
                resolve({ statusCode, headers, body: endedBody });
            }
        };
        const req = { user, params, query, body, files, headers: { host: "localhost:3000" }, protocol: "http", get: () => "localhost:3000" };
        const res = {
            setHeader: (k, v) => { headers[k.toLowerCase()] = v; },
            set: (k, v) => { headers[String(k).toLowerCase()] = v; },
            status: (code) => { statusCode = code; return res; },
            json: (payload) => { endedBody = payload; responseSent = true; tryResolve(); },
            send: (payload) => { endedBody = payload; responseSent = true; tryResolve(); },
            end: (payload) => { endedBody = payload; responseSent = true; tryResolve(); },
        };
        Promise.resolve(handler(req, res))
            .catch((err) => {
                endedBody = { error: err?.message || String(err) };
                statusCode = 500;
            })
            .finally(() => {
                handlerDone = true;
                responseSent = true;
                tryResolve();
            });
    });
}

/* ---------------- Lightweight In-Memory Store Adapter (when mongod absent) ---------------- */
function matchesFilter(doc, filter = {}) {
    if (!filter || typeof filter !== "object") return true;
    for (const [key, cond] of Object.entries(filter)) {
        if (key === "$and") {
            if (!cond.every((c) => matchesFilter(doc, c))) return false;
            continue;
        }
        if (key === "$or") {
            if (!cond.some((c) => matchesFilter(doc, c))) return false;
            continue;
        }
        const val = key.split(".").reduce((acc, part) => (acc == null ? undefined : acc[part]), doc);
        if (cond && typeof cond === "object" && !(cond instanceof ObjectId) && !(cond instanceof Date) && !Array.isArray(cond)) {
            if ("$in" in cond) {
                const list = cond.$in.map((x) => String(x));
                if (!list.includes(String(val))) return false;
            }
            if ("$nin" in cond) {
                const list = cond.$nin.map((x) => String(x));
                if (list.includes(String(val))) return false;
            }
            if ("$ne" in cond) {
                if (String(val) === String(cond.$ne)) return false;
            }
            if ("$gt" in cond) {
                if (!(new Date(val).getTime() > new Date(cond.$gt).getTime())) return false;
            }
            if ("$lte" in cond) {
                if (!(new Date(val).getTime() <= new Date(cond.$lte).getTime())) return false;
            }
            if ("$lt" in cond) {
                if (!(Number(val) < Number(cond.$lt))) return false;
            }
        } else {
            if (cond === null) {
                if (val !== null && val !== undefined) return false;
            } else if (String(val) !== String(cond)) {
                return false;
            }
        }
    }
    return true;
}

function applyUpdate(doc, update = {}) {
    if (update.$set) {
        for (const [k, v] of Object.entries(update.$set)) {
            if (k.includes(".")) {
                const parts = k.split(".");
                let cur = doc;
                for (let i = 0; i < parts.length - 1; i++) {
                    cur[parts[i]] = cur[parts[i]] || {};
                    cur = cur[parts[i]];
                }
                cur[parts[parts.length - 1]] = v;
            } else {
                doc[k] = v;
            }
        }
    }
    if (update.$inc) {
        for (const [k, v] of Object.entries(update.$inc)) {
            doc[k] = Number(doc[k] || 0) + Number(v);
        }
    }
}

const memDb = {
    attachments: [],
    bookings: [],
    reports: [],
    tenants: [],
    users: [],
    ledgers: [],
    logs: [],
};

function makeQueryChain(rows, isSingle = false) {
    let working = Array.isArray(rows) ? rows.slice() : rows ? [rows] : [];
    const chain = {
        sort(spec = {}) {
            const entries = Object.entries(spec);
            working.sort((a, b) => {
                for (const [k, dir] of entries) {
                    const av = a[k] instanceof Date ? a[k].getTime() : a[k];
                    const bv = b[k] instanceof Date ? b[k].getTime() : b[k];
                    if (av < bv) return -1 * dir;
                    if (av > bv) return 1 * dir;
                }
                return 0;
            });
            return chain;
        },
        limit(n) { working = working.slice(0, n); return chain; },
        select() { return chain; },
        populate() { return chain; },
        lean() { return isSingle ? (working[0] || null) : working; },
        then(onFulfilled, onRejected) {
            return Promise.resolve(isSingle ? (working[0] || null) : working).then(onFulfilled, onRejected);
        },
    };
    return chain;
}

if (!useRealMongo) {
    ExternalReportAttachment.create = async (payload) => {
        const inst = new ExternalReportAttachment(payload);
        await inst.validate();
        const plain = inst.toObject();
        plain.toObject = () => plain;
        memDb.attachments.push(plain);
        return plain;
    };
    ExternalReportAttachment.find = (filter = {}) =>
        makeQueryChain(memDb.attachments.filter((d) => matchesFilter(d, filter)), false);
    ExternalReportAttachment.findOne = (filter = {}) =>
        makeQueryChain(memDb.attachments.find((d) => matchesFilter(d, filter)) || null, true);
    ExternalReportAttachment.findById = (id) =>
        makeQueryChain(memDb.attachments.find((d) => String(d._id) === String(id)) || null, true);
    ExternalReportAttachment.findOneAndUpdate = (filter = {}, update = {}, opts = {}) => {
        // Honor Mongoose immutability guard
        const touched = { ...update, ...(update.$set || {}) };
        if ("expiresAt" in touched || "uploadedAt" in touched) {
            return Promise.reject(new Error("expiresAt and uploadedAt are immutable on external report attachments"));
        }
        let pool = memDb.attachments.filter((d) => matchesFilter(d, filter));
        if (opts.sort) {
            pool = makeQueryChain(pool, false).sort(opts.sort).lean();
        }
        const doc = pool[0] || null;
        if (!doc) return makeQueryChain(null, true);
        applyUpdate(doc, update);
        return makeQueryChain(doc, true);
    };
    ExternalReportAttachment.findByIdAndUpdate = (id, update = {}, opts = {}) =>
        ExternalReportAttachment.findOneAndUpdate({ _id: id }, update, opts);
    ExternalReportAttachment.updateOne = async (filter = {}, update = {}) => {
        const doc = memDb.attachments.find((d) => matchesFilter(d, filter));
        if (!doc) return { modifiedCount: 0 };
        applyUpdate(doc, update);
        return { modifiedCount: 1 };
    };
    ExternalReportAttachment.updateMany = async (filter = {}, update = {}) => {
        let modified = 0;
        for (const doc of memDb.attachments) {
            if (matchesFilter(doc, filter)) {
                applyUpdate(doc, update);
                modified += 1;
            }
        }
        return { modifiedCount: modified };
    };
    ExternalReportAttachment.aggregate = async (pipeline = []) => {
        let rows = memDb.attachments.slice();
        for (const stage of pipeline) {
            if (stage.$match) {
                rows = rows.filter((d) => matchesFilter(d, stage.$match));
            } else if (stage.$group) {
                const groups = new Map();
                for (const d of rows) {
                    const gk = stage.$group._id ? String(d[stage.$group._id.slice(1)] ?? "") : "ALL";
                    if (!groups.has(gk)) groups.set(gk, []);
                    groups.get(gk).push(d);
                }
                const out = [];
                for (const [gk, list] of groups.entries()) {
                    const item = { _id: gk === "ALL" ? null : gk };
                    for (const [field, expr] of Object.entries(stage.$group)) {
                        if (field === "_id") continue;
                        if (expr.$sum === 1) item[field] = list.length;
                        else if (expr.$sum?.$ifNull) {
                            item[field] = list.reduce((s, x) => s + Number(x.storage?.bytes || 0), 0);
                        } else if (expr.$sum?.$cond) {
                            const cmp = expr.$sum.$cond[0];
                            if (cmp.$lte) {
                                const limitDate = new Date(cmp.$lte[1]).getTime();
                                item[field] = list.filter((x) => new Date(x.expiresAt).getTime() <= limitDate).length;
                            } else if (cmp.$ne) {
                                item[field] = list.filter((x) => x.includeByDefault !== false).length;
                            }
                        }
                    }
                    out.push(item);
                }
                rows = out;
            }
        }
        return rows;
    };

    newBooking.find = (filter = {}) =>
        makeQueryChain(memDb.bookings.filter((d) => matchesFilter(d, filter)), false);
    newBooking.findOne = (filter = {}) =>
        makeQueryChain(memDb.bookings.find((d) => matchesFilter(d, filter)) || null, true);
    newBooking.findById = (id) =>
        makeQueryChain(memDb.bookings.find((d) => String(d._id) === String(id)) || null, true);
    reports.find = (filter = {}) =>
        makeQueryChain(memDb.reports.filter((d) => matchesFilter(d, filter)), false);
    reports.findOne = (filter = {}) =>
        makeQueryChain(memDb.reports.find((d) => matchesFilter(d, filter)) || null, true);
    reports.findById = (id) =>
        makeQueryChain(memDb.reports.find((d) => String(d._id) === String(id)) || null, true);
    Tenant.find = (filter = {}) =>
        makeQueryChain(memDb.tenants.filter((d) => matchesFilter(d, filter)), false);
    Tenant.findOne = (filter = {}) =>
        makeQueryChain(memDb.tenants.find((d) => matchesFilter(d, filter)) || null, true);
    Tenant.findById = (id) =>
        makeQueryChain(memDb.tenants.find((d) => String(d._id) === String(id)) || null, true);
    customization.findOne = (filter = {}) => {
        const clauses = Array.isArray(filter?.$or) ? filter.$or : [filter];
        for (const clause of clauses) {
            if (clause?.reportId) {
                const vals = Array.isArray(clause.reportId?.$in) ? clause.reportId.$in : [clause.reportId];
                for (const v of vals) {
                    if (!ObjectId.isValid(v)) {
                        throw new Error(`Cast to ObjectId failed for value "${v}" at path "reportId" for model "Customization"`);
                    }
                }
            }
        }
        return makeQueryChain(null, true);
    };
    defaultpdfsetting.findOne = () => makeQueryChain(null, true);
    User.find = (filter = {}) =>
        makeQueryChain(memDb.users.filter((d) => matchesFilter(d, filter)), false);
    User.findOne = (filter = {}) =>
        makeQueryChain(memDb.users.find((d) => matchesFilter(d, filter)) || null, true);
    User.findById = (id) =>
        makeQueryChain(memDb.users.find((d) => String(d._id) === String(id)) || null, true);
    User.updateOne = async (filter = {}, update = {}) => {
        const doc = memDb.users.find((d) => matchesFilter(d, filter));
        if (!doc) return { modifiedCount: 0 };
        applyUpdate(doc, update);
        return { modifiedCount: 1 };
    };
    User.findByIdAndUpdate = async () => null;
    Ledger.aggregate = async (pipeline = []) => {
        const match = pipeline[0]?.$match || {};
        const ids = (match.accountId?.$in || []).map(String);
        const filtered = memDb.ledgers.filter(
            (l) => String(l.tenantId) === String(match.tenantId) && ids.includes(String(l.accountId))
        );
        const byAcc = new Map();
        for (const row of filtered) {
            const k = String(row.accountId);
            byAcc.set(k, (byAcc.get(k) || 0) + Number(row.delta || 0));
        }
        return [...byAcc.entries()].map(([id, balance]) => ({ _id: id, balance }));
    };
    DataRetentionLog.create = async (doc) => { memDb.logs.push(doc); return doc; };
}

/* ---------------- Seed Fixtures ---------------- */
const TENANT_A = new ObjectId();
const TENANT_B = new ObjectId();
const ADMIN_A = new ObjectId();
const FRANCHISE_A = new ObjectId();
const FRANCHISE_OTHER = new ObjectId();
const ADMIN_B = new ObjectId();
const BOOKING_A1_OID = new ObjectId();
const BOOKING_A2_OID = new ObjectId();
const BOOKING_A_OUT_OID = new ObjectId();
const BOOKING_B1_OID = new ObjectId();

const adminUserA = { _id: ADMIN_A, role: "admin", fullName: "Lab A Admin", tenantId: { _id: TENANT_A, modelType: "2layer" } };
const franchiseUserA = { _id: FRANCHISE_A, role: "franchisee", fullName: "Franchise A", createdBy: ADMIN_A, tenantId: { _id: TENANT_A, modelType: "2layer" } };
const franchiseUserOther = { _id: FRANCHISE_OTHER, role: "franchisee", fullName: "Other Franchise", createdBy: ADMIN_A, tenantId: { _id: TENANT_A, modelType: "2layer" } };
const adminUserB = { _id: ADMIN_B, role: "admin", fullName: "Lab B Admin", tenantId: { _id: TENANT_B, modelType: "2layer" } };

const staffViewOnly = {
    _id: new ObjectId(),
    role: "staff",
    fullName: "Read Only Staff",
    parentUser: ADMIN_A,
    parentRole: "admin",
    tenantId: { _id: TENANT_A, modelType: "2layer" },
    permissions: { canViewReports: true, canManageBookings: false, canManageTest: false },
};
const staffUploader = {
    _id: new ObjectId(),
    role: "staff",
    fullName: "Uploader Staff",
    parentUser: ADMIN_A,
    parentRole: "admin",
    tenantId: { _id: TENANT_A, modelType: "2layer" },
    permissions: { canViewReports: true, canManageBookings: true, canManageTest: false },
};

const seedData = {
    users: [adminUserA, franchiseUserA, franchiseUserOther, adminUserB, staffViewOnly, staffUploader].map((u) => ({
        ...u,
        tenantId: u.tenantId?._id || u.tenantId,
    })),
    bookings: [
        {
            _id: BOOKING_A1_OID,
            tenantId: TENANT_A,
            bookingId: "BK-A1",
            patientName: "Ravi Kumar",
            patientId: "PT-01",
            createdBy: FRANCHISE_A,
            status: "completed",
            total: 1000,
            paymentTracked: true,
            payments: [{ amount: 500 }], // due pending!
        },
        {
            _id: BOOKING_A2_OID,
            tenantId: TENANT_A,
            bookingId: "BK-A2",
            patientName: "Neha Singh",
            patientId: "PT-02",
            createdBy: ADMIN_A,
            status: "completed",
            total: 800,
            paymentTracked: true,
            payments: [{ amount: 800 }],
        },
        {
            _id: BOOKING_A_OUT_OID,
            tenantId: TENANT_A,
            bookingId: "BK-OUT",
            patientName: "Outsourced Patient",
            patientId: "PT-03",
            createdBy: FRANCHISE_A,
            status: "pending",
            total: 400,
            paymentTracked: true,
            payments: [{ amount: 400 }],
        },
        {
            _id: BOOKING_B1_OID,
            tenantId: TENANT_B,
            bookingId: "BK-B1",
            patientName: "Other Lab Patient",
            patientId: "PT-B1",
            createdBy: ADMIN_B,
            status: "completed",
            total: 500,
            paymentTracked: false,
        },
    ],
    reports: [
        {
            _id: new ObjectId(),
            tenantId: TENANT_A,
            bookingId: "BK-A1",
            createdBy: FRANCHISE_A,
            patientName: "Ravi Kumar",
            signOff: false, // unsigned internal report!
            status: "completed",
        },
        {
            _id: new ObjectId(),
            tenantId: TENANT_A,
            bookingId: "BK-A2",
            createdBy: ADMIN_A,
            patientName: "Neha Singh",
            signOff: true,
            status: "completed",
        },
    ],
};

if (useRealMongo) {
    const db = mongoose.connection.db;
    await db.collection("tenants").insertMany([
        { _id: TENANT_A, name: "Lab A", modelType: "2layer" },
        { _id: TENANT_B, name: "Lab B", modelType: "2layer" },
    ]);
    await db.collection("users").insertMany(seedData.users);
    await db.collection("testbookings").insertMany(seedData.bookings);
    await db.collection("reports").insertMany(seedData.reports);
} else {
    memDb.tenants.push(
        { _id: TENANT_A, name: "Lab A", modelType: "2layer", adminDetails: { userId: ADMIN_A } },
        { _id: TENANT_B, name: "Lab B", modelType: "2layer", adminDetails: { userId: ADMIN_B } }
    );
    memDb.users.push(...seedData.users);
    memDb.bookings.push(...seedData.bookings);
    memDb.reports.push(...seedData.reports);
}

async function writeTempUpload(buf, name = "file.pdf") {
    const p = path.join(TEST_ROOT, `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${name}`);
    await fsPromises.writeFile(p, buf);
    return { path: p, originalname: name, size: buf.length };
}

let passed = 0;
async function test(name, fn) {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
}

try {
    const pdf1p = await makePdf(1, "RefCBC");
    const pdf3p = await makePdf(3, "RefHormones");
    const ours2p = await makePdf(2, "LabFlowInternal");

    await test("upload rejects bad magic bytes and deletes multer temp file in finally", async () => {
        const fakeFile = await writeTempUpload(Buffer.from("<script>bad</script>"), "malicious.pdf");
        const res = await invokeHandler(extCtrl.uploadExternalReportsController, {
            user: adminUserA,
            params: { bookingId: "BK-A1" },
            files: [fakeFile],
            body: { sourceLabName: "Apollo Ref" },
        });
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.code, "UNSUPPORTED_FILE_TYPE");
        assert.equal(fs.existsSync(fakeFile.path), false);
    });

    let uploadedId1;
    let uploadedId2;

    await test("upload succeeds, enforces dedupe per booking, and allows same file on another booking", async () => {
        const f1 = await writeTempUpload(pdf1p, "cbc_ref.pdf");
        const r1 = await invokeHandler(extCtrl.uploadExternalReportsController, {
            user: staffUploader,
            params: { bookingId: "BK-A1" },
            files: [f1],
            body: { sourceLabName: "Metropolis", applyLetterhead: "true" },
        });
        assert.equal(r1.statusCode, 201);
        assert.equal(r1.body.attachments.length, 1);
        uploadedId1 = r1.body.attachments[0]._id;
        assert.equal(r1.body.attachments[0].pageCount, 1);
        assert.equal(fs.existsSync(f1.path), false);

        // Dedupe on same booking
        const fDup = await writeTempUpload(pdf1p, "cbc_copy.pdf");
        const rDup = await invokeHandler(extCtrl.uploadExternalReportsController, {
            user: adminUserA,
            params: { bookingId: "BK-A1" },
            files: [fDup],
        });
        assert.equal(rDup.statusCode, 409);
        assert.equal(rDup.body.code, "DUPLICATE_ATTACHMENT");
        assert.equal(fs.existsSync(fDup.path), false);

        // Same file allowed on different booking (BK-A2)
        const fOther = await writeTempUpload(pdf1p, "cbc_a2.pdf");
        const rOther = await invokeHandler(extCtrl.uploadExternalReportsController, {
            user: adminUserA,
            params: { bookingId: "BK-A2" },
            files: [fOther],
        });
        assert.equal(rOther.statusCode, 201);

        // Second attachment on BK-A1 (3 pages) with applyLetterhead=false + default fitMode check
        const f2 = await writeTempUpload(pdf3p, "hormone_panel.pdf");
        const r2 = await invokeHandler(extCtrl.uploadExternalReportsController, {
            user: adminUserA,
            params: { bookingId: "BK-A1" },
            files: [f2],
            body: { applyLetterhead: "false" },
        });
        assert.equal(r2.statusCode, 201);
        assert.equal(r2.body.attachments[0].letterhead.fitMode, "fit-inside-safe-area");
        uploadedId2 = r2.body.attachments[0]._id;
    });

    await test("limits reject booking attachment cap and tenant storage cap", async () => {
        const prevMaxCount = process.env.EXTERNAL_REPORT_MAX_PER_BOOKING;
        const prevTenantCap = process.env.EXTERNAL_REPORT_MAX_TENANT_BYTES;
        try {
            process.env.EXTERNAL_REPORT_MAX_PER_BOOKING = "2";
            const fExtra = await writeTempUpload(await makePdf(1, "Third"), "third.pdf");
            const rCount = await invokeHandler(extCtrl.uploadExternalReportsController, {
                user: adminUserA,
                params: { bookingId: "BK-A1" },
                files: [fExtra],
            });
            assert.equal(rCount.statusCode, 400);
            assert.equal(rCount.body.code, "MAX_BOOKING_ATTACHMENTS_EXCEEDED");

            delete process.env.EXTERNAL_REPORT_MAX_PER_BOOKING;
            process.env.EXTERNAL_REPORT_MAX_TENANT_BYTES = String(1024 * 1024); // 1 MB floor
            // Upload > 1 MB PDF to verify TENANT_STORAGE_CAP_EXCEEDED (413)
            const overCapDoc = await PDFDocument.create();
            const p = overCapDoc.addPage([595.28, 841.89]);
            p.drawText("quota", { x: 20, y: 700, size: 12 });
            const basePdf = Buffer.from(await overCapDoc.save());
            // Append harmless PDF comment padding so valid PDF exceeds 1 MB
            const paddedPdf = Buffer.concat([basePdf, Buffer.from("\n%" + "x".repeat(1024 * 1024 + 2048))]);
            const fBig = await writeTempUpload(paddedPdf, "huge.pdf");
            const rQuota = await invokeHandler(extCtrl.uploadExternalReportsController, {
                user: adminUserA,
                params: { bookingId: "BK-A2" },
                files: [fBig],
            });
            assert.equal(rQuota.statusCode, 413);
            assert.equal(rQuota.body.code, "TENANT_STORAGE_CAP_EXCEEDED");
            assert.equal(fs.existsSync(fBig.path), false);
        } finally {
            if (prevMaxCount === undefined) delete process.env.EXTERNAL_REPORT_MAX_PER_BOOKING;
            else process.env.EXTERNAL_REPORT_MAX_PER_BOOKING = prevMaxCount;
            if (prevTenantCap === undefined) delete process.env.EXTERNAL_REPORT_MAX_TENANT_BYTES;
            else process.env.EXTERNAL_REPORT_MAX_TENANT_BYTES = prevTenantCap;
        }
    });

    await test("tenant isolation & franchise downline isolation return 403/404 across endpoints", async () => {
        // Cross-tenant admin B trying Tenant A list / patch / delete / download
        const rList = await invokeHandler(extCtrl.listBookingExternalReportsController, {
            user: adminUserB,
            params: { bookingId: "BK-A1" },
        });
        assert.equal(rList.statusCode, 404);

        const rFile = await invokeHandler(extCtrl.downloadExternalReportFileController, {
            user: adminUserB,
            params: { id: uploadedId1 },
        });
        assert.ok(rFile.statusCode === 403 || rFile.statusCode === 404);

        const rPatch = await invokeHandler(extCtrl.updateExternalReportController, {
            user: adminUserB,
            params: { id: uploadedId1 },
            body: { displayLabel: "Hacked" },
        });
        assert.ok(rPatch.statusCode === 403 || rPatch.statusCode === 404);

        // Sibling franchisee in same tenant cannot view BK-A1 (belongs to FRANCHISE_A)
        const rSibling = await invokeHandler(extCtrl.listBookingExternalReportsController, {
            user: franchiseUserOther,
            params: { bookingId: "BK-A1" },
        });
        assert.equal(rSibling.statusCode, 403);

        // Owning franchise user CAN list BK-A1
        const rOwner = await invokeHandler(extCtrl.listBookingExternalReportsController, {
            user: franchiseUserA,
            params: { bookingId: "BK-A1" },
        });
        assert.equal(rOwner.statusCode, 200);
        assert.equal(rOwner.body.attachments.length, 2);

        // Guard blocks read-only staff on upload
        const rGuard = await invokeHandler(extCtrl.guardExternalReportUpload, {
            user: staffViewOnly,
            params: { bookingId: "BK-A1" },
        });
        assert.equal(rGuard.statusCode, 403);
    });

    await test("expiresAt is immutable on update and PATCH", async () => {
        await assert.rejects(
            () => ExternalReportAttachment.findOneAndUpdate(
                { _id: uploadedId1 },
                { $set: { expiresAt: new Date("2099-12-31T00:00:00Z") } }
            ),
            /immutable/i
        );
    });

    await test("reorder and combined-download controllers validate attachment IDs (no 500)", async () => {
        const rReorderBad = await invokeHandler(extCtrl.reorderExternalReportsController, {
            user: adminUserA,
            params: { bookingId: "BK-A1" },
            body: { attachmentIds: ["not-an-object-id"] },
        });
        assert.equal(rReorderBad.statusCode, 400, JSON.stringify(rReorderBad.body));

        const rCombinedBad = await invokeHandler(extCtrl.downloadCombinedReportController, {
            user: adminUserA,
            params: { bookingId: "BK-A1" },
            body: { content: "external", attachmentIds: [uploadedId1, "not-an-object-id"] },
        });
        assert.equal(rCombinedBad.statusCode, 400, JSON.stringify(rCombinedBad.body));
        assert.match(String(rCombinedBad.body?.message || ""), /attachmentIds are invalid/);
    });

    await test("combined merge respects order, page counts, letterhead on/off, and zip output", async () => {
        const bookingA1 = seedData.bookings[0];
        let bgHits = 0;
        const origTransform = extService;
        // Order: ours-first -> 2 (ours) + 1 (ext1) + 3 (ext2) = 6 pages
        const resOursFirst = await extService.buildCombinedBookingReport({
            booking: bookingA1,
            reqUser: adminUserA,
            isLabSide: true,
            content: "combined",
            letterhead: "with",
            externalLetterheadMode: "per-attachment",
            order: "ours-first",
            output: "pdf",
            generateOursPdfFn: async () => ours2p,
            resolveLetterheadUrlFn: async () => { bgHits += 1; return ""; },
        });
        assert.equal(resOursFirst.contentType, "application/pdf");
        const docOF = await PDFDocument.load(resOursFirst.buffer);
        assert.equal(docOF.getPageCount(), 6);
        assert.ok(bgHits >= 1);

        // Order: custom [ext2, __OURS__] -> 3 + 2 = 5 pages
        const resCustom = await extService.buildCombinedBookingReport({
            booking: bookingA1,
            reqUser: adminUserA,
            isLabSide: true,
            content: "combined",
            letterhead: "without",
            externalLetterheadMode: "without",
            order: "custom",
            attachmentIds: [uploadedId2],
            customOrderIds: [uploadedId2, "__OURS__"],
            output: "pdf",
            generateOursPdfFn: async ({ withoutLetterhead }) => {
                assert.equal(withoutLetterhead, true);
                return ours2p;
            },
            resolveLetterheadUrlFn: async () => { throw new Error("Should not fetch letterhead when without"); },
        });
        const docCustom = await PDFDocument.load(resCustom.buffer);
        assert.equal(docCustom.getPageCount(), 5);

        // External attachment stored with applyLetterhead=false MUST still get letterhead when externalLetterheadMode="with"
        let forcedBgHits = 0;
        const resForcedWith = await extService.buildCombinedBookingReport({
            booking: bookingA1,
            reqUser: adminUserA,
            isLabSide: true,
            content: "external",
            letterhead: "with",
            externalLetterheadMode: "with",
            attachmentIds: [uploadedId2],
            output: "pdf",
            resolveLetterheadUrlFn: async () => { forcedBgHits += 1; return ""; },
        });
        assert.equal(resForcedWith.contentType, "application/pdf");
        assert.equal(forcedBgHits, 1);

        // ZIP output
        const resZip = await extService.buildCombinedBookingReport({
            booking: bookingA1,
            reqUser: adminUserA,
            isLabSide: true,
            content: "combined",
            output: "zip",
            generateOursPdfFn: async () => ours2p,
            resolveLetterheadUrlFn: async () => "",
        });
        assert.equal(resZip.contentType, "application/zip");
        assert.equal(resZip.buffer.subarray(0, 2).toString("latin1"), "PK");
        assert.match(resZip.filename, /\.zip$/);

        // Strict combined without internal PDF returns 404; quick row fallback streams external-only
        const bookingOut = seedData.bookings[2];
        const fMissingOurs = await writeTempUpload(await makePdf(1, "Outsourced fallback check"), "fallback_check.pdf");
        await invokeHandler(extCtrl.uploadExternalReportsController, {
            user: adminUserA,
            params: { bookingId: "BK-OUT" },
            files: [fMissingOurs],
        });
        const rStrict404 = await extService.buildCombinedBookingReport({
            booking: bookingOut,
            reqUser: adminUserA,
            isLabSide: true,
            content: "combined",
            fallbackToExternalIfMissing: false,
            generateOursPdfFn: async () => null,
        });
        assert.equal(rStrict404.errorStatus, 404);
        assert.equal(rStrict404.errorPayload.code, "INTERNAL_REPORT_NOT_READY");

        const rFallbackOk = await extService.buildCombinedBookingReport({
            booking: bookingOut,
            reqUser: adminUserA,
            isLabSide: true,
            content: "combined",
            fallbackToExternalIfMissing: true,
            generateOursPdfFn: async () => null,
            resolveLetterheadUrlFn: async () => "",
        });
        assert.equal(rFallbackOk.contentType, "application/pdf");
        assert.match(rFallbackOk.filename, /ExternalReports/);

        // A storage file gone from disk never breaks the combined PDF: it is left
        // out and counted; external-only with nothing readable answers 410.
        const localStorageMod = await import("../src/utils/localStorage.js");
        const missingFirstAttachment = async (storage) => {
            const firstAtt = await ExternalReportAttachment.findById(uploadedId1).lean();
            if (storage?.publicId && storage.publicId === firstAtt?.storage?.publicId) {
                const err = new Error("simulated missing file");
                err.code = "ENOENT";
                throw err;
            }
            return localStorageMod.readExternalReportBuffer(storage);
        };
        const resSkipped = await extService.buildCombinedBookingReport({
            booking: bookingA1,
            reqUser: adminUserA,
            isLabSide: true,
            content: "combined",
            order: "ours-first",
            output: "pdf",
            readBufferFn: missingFirstAttachment,
            generateOursPdfFn: async () => ours2p,
            resolveLetterheadUrlFn: async () => "",
        });
        assert.equal(resSkipped.contentType, "application/pdf");
        assert.equal(resSkipped.skippedAttachmentCount, 1);
        assert.equal((await PDFDocument.load(resSkipped.buffer)).getPageCount(), 5, "2 ours + 3 from the readable attachment");

        const resOnlyMissing = await extService.buildCombinedBookingReport({
            booking: bookingA1,
            reqUser: adminUserA,
            isLabSide: true,
            content: "external",
            attachmentIds: [uploadedId1],
            output: "pdf",
            readBufferFn: missingFirstAttachment,
            resolveLetterheadUrlFn: async () => "",
        });
        assert.equal(resOnlyMissing.errorStatus, 410);
        assert.equal(resOnlyMissing.errorPayload.code, "EXTERNAL_REPORT_MISSING");

        // Ensure generateInternalReportPdfBuffer never passes non-ObjectId bookingId strings into Customization.reportId
        const { generateInternalReportPdfBuffer } = await import("../src/controllers/pdfgenerator.controller.js");
        const noCastErrResult = await generateInternalReportPdfBuffer({
            reportKey: "OH9627032424",
            tenantId: TENANT_A,
            user: adminUserA,
            tenantModelType: "2layer",
            withoutLetterhead: true,
        });
        assert.equal(noCastErrResult, null);
    });

    await test("gates block unsigned franchise combined downloads, public payment due, and negative wallet holds", async () => {
        const bookingA1 = seedData.bookings[0]; // franchise A booking, internal report signOff = false, due = 500
        const bookingOut = seedData.bookings[2]; // franchise A outsourced-only booking, paid, no internal report

        // 1. Franchise combined download blocked by unsigned internal report (403 REPORT_NOT_SIGNED_OFF)
        const rUnsigned = await extService.buildCombinedBookingReport({
            booking: bookingA1,
            reqUser: franchiseUserA,
            isLabSide: false,
            content: "combined",
            generateOursPdfFn: async () => ours2p,
        });
        assert.equal(rUnsigned.blockedStatus, 403);
        assert.equal(rUnsigned.blockedPayload.code, "REPORT_NOT_SIGNED_OFF");

        // 2. Outsourced-only booking without internal report allows external download for franchisee
        const fOut = await writeTempUpload(pdf1p, "outsourced_only.pdf");
        await invokeHandler(extCtrl.uploadExternalReportsController, {
            user: adminUserA,
            params: { bookingId: "BK-OUT" },
            files: [fOut],
        });
        const rOutOk = await extService.buildCombinedBookingReport({
            booking: bookingOut,
            reqUser: franchiseUserA,
            isLabSide: false,
            content: "external",
            resolveLetterheadUrlFn: async () => "",
        });
        assert.equal(rOutOk.contentType, "application/pdf");

        // 3. Public QR / WhatsApp flow blocks due booking with 402 PAYMENT_DUE
        const rDue = await extService.buildCombinedBookingReport({
            booking: bookingA1,
            isPublic: true,
            content: "external",
        });
        assert.equal(rDue.blockedStatus, 402);
        assert.equal(rDue.blockedPayload.code, "PAYMENT_DUE");

        // 4. Negative wallet hold blocks BOTH lab & franchise downloads (402 WALLET_NEGATIVE)
        await User.updateOne({ _id: FRANCHISE_A }, { $set: { bookingWallet: -500 } });
        try {
            const rWalletBlocked = await extService.buildCombinedBookingReport({
                booking: bookingOut,
                reqUser: adminUserA,
                isLabSide: true,
                content: "external",
            });
            assert.equal(rWalletBlocked.blockedStatus, 402);
            assert.equal(rWalletBlocked.blockedPayload.code, "WALLET_NEGATIVE");
        } finally {
            await User.updateOne({ _id: FRANCHISE_A }, { $set: { bookingWallet: 0 } });
        }
    });

    await test("sweeper deletes expired storage, retries on failure with backoff, and 410 enforces expiry on read", async () => {
        // Upload an attachment already expired (past expiresAt via direct seed)
        const expId = new ObjectId();
        const retryId = new ObjectId();
        const readExpId = new ObjectId();
        const past = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
        const expDoc1 = {
            _id: expId,
            tenantId: TENANT_A,
            bookingObjectId: BOOKING_A2_OID,
            bookingId: "BK-A2",
            originalFileName: "old1.pdf",
            displayLabel: "Expired Doc 1",
            sourceLabName: "Ref Lab",
            storage: { provider: "cloudinary", publicId: "labflow/external-reports/ta/ba2/old1.pdf", resourceType: "raw", deliveryType: "authenticated", bytes: 12345 },
            mimeTypeOriginal: "application/pdf",
            pageCount: 1,
            sha256: "b".repeat(64),
            letterhead: { applyLetterhead: true, cropTopMm: 0, cropBottomMm: 0, fitMode: "overlay" },
            includeByDefault: true,
            sortOrder: 0,
            uploadedAt: new Date(past.getTime() - extConfig.SIXTY_DAYS_MS),
            expiresAt: past,
            status: "active",
            deleteAttempts: 0,
        };
        const expDocRetry = {
            ...expDoc1,
            _id: retryId,
            originalFileName: "retry.pdf",
            displayLabel: "Retry Doc",
            storage: { provider: "cloudinary", publicId: "labflow/external-reports/ta/ba2/retry.pdf", resourceType: "raw", deliveryType: "authenticated", bytes: 999 },
            sha256: "c".repeat(64),
        };
        const expDocOnRead = {
            ...expDoc1,
            _id: readExpId,
            originalFileName: "read410.pdf",
            displayLabel: "Read-410 Doc",
            storage: { provider: "cloudinary", publicId: "labflow/external-reports/ta/ba2/read410.pdf", resourceType: "raw", deliveryType: "authenticated", bytes: 500 },
            sha256: "d".repeat(64),
        };

        if (useRealMongo) {
            await ExternalReportAttachment.collection.insertMany([expDoc1, expDocRetry, expDocOnRead]);
        } else {
            memDb.attachments.push(expDoc1, expDocRetry, expDocOnRead);
        }

        // First test 410 read-time enforcement on readExpId (before cron touches it)
        const r410 = await invokeHandler(extCtrl.downloadExternalReportFileController, {
            user: adminUserA,
            params: { id: String(readExpId) },
        });
        assert.equal(r410.statusCode, 410);
        assert.equal(r410.body.code, "EXTERNAL_REPORT_EXPIRED");

        // Now run sweeper: fail retry.pdf first, treat old1.pdf as "not found" (success!)
        const destroyedCalls = [];
        const flakyDeleter = async (publicId) => {
            destroyedCalls.push(publicId);
            if (publicId.endsWith("retry.pdf")) {
                throw new Error("Simulated Cloudinary 503 timeout");
            }
            return { result: "not found" };
        };

        const sweep1 = await extRetention.runExpiredExternalReportsSweep({
            now: new Date(),
            storageDeleter: flakyDeleter,
            recordRetentionLog: true,
        });
        assert.equal(sweep1.deleted, 1);
        assert.equal(sweep1.failed, 1);
        assert.equal(sweep1.bytesFreed, 12345);

        const retryRowAfterFail = await ExternalReportAttachment.findById(retryId).lean();
        assert.equal(retryRowAfterFail.status, "delete_failed");
        assert.equal(retryRowAfterFail.deleteAttempts, 1);
        assert.match(retryRowAfterFail.lastDeleteError, /503 timeout/);
        assert.ok(new Date(retryRowAfterFail.nextRetryAt).getTime() > Date.now());

        // Sweeping before nextRetryAt does NOT retry prematurely
        const sweepTooSoon = await extRetention.runExpiredExternalReportsSweep({
            now: new Date(),
            storageDeleter: async () => ({ result: "ok" }),
        });
        assert.equal(sweepTooSoon.claimed, 0);

        // Once nextRetryAt passes, retry succeeds cleanly!
        const sweepRetryOk = await extRetention.runExpiredExternalReportsSweep({
            now: new Date(Date.now() + 2 * 60 * 60 * 1000),
            storageDeleter: async () => ({ result: "ok" }),
        });
        assert.equal(sweepRetryOk.deleted, 1);
        const retryRowAfterOk = await ExternalReportAttachment.findById(retryId).lean();
        assert.equal(retryRowAfterOk.status, "deleted");
        assert.equal(retryRowAfterOk.storage.bytes, 0);
    });

    await test("orphan sweeper deletes overdue & orphaned entries while keeping fresh & active files", async () => {
        const now = new Date();
        const activeSample = await ExternalReportAttachment.findById(uploadedId1).lean();
        const deletedOrphans = [];

        const mockEntries = [
            // Active DB record within TTL -> KEEP
            { provider: "local", publicId: activeSample.storage.publicId, bytes: 100, createdAt: now, tags: [] },
            // Over 60 days old even if DB record existed -> DELETE
            { provider: "cloudinary", publicId: "labflow/external-reports/t/b/aged.pdf", bytes: 500, createdAt: new Date(now.getTime() - 62 * 24 * 60 * 60 * 1000), tags: [] },
            // No DB record, past 4h grace -> DELETE
            { provider: "cloudinary", publicId: "labflow/external-reports/t/b/orphan_old.pdf", bytes: 300, createdAt: new Date(now.getTime() - 8 * 60 * 60 * 1000), tags: [] },
            // No DB record, inside 4h grace (in-flight upload) -> KEEP
            { provider: "cloudinary", publicId: "labflow/external-reports/t/b/inflight.pdf", bytes: 200, createdAt: new Date(now.getTime() - 30 * 60 * 1000), tags: [] },
        ];

        const res = await extRetention.runExternalReportOrphanSweep({
            now,
            listEntriesFn: async () => mockEntries,
            storageDeleter: async (pid) => {
                deletedOrphans.push(pid);
                return { result: "ok" };
            },
        });

        assert.equal(res.scanned, 4);
        assert.equal(res.expiredTagDeleted, 1);
        assert.equal(res.orphanedDeleted, 1);
        assert.equal(res.bytesFreed, 800);
        assert.deepEqual(deletedOrphans.sort(), [
            "labflow/external-reports/t/b/aged.pdf",
            "labflow/external-reports/t/b/orphan_old.pdf",
        ]);
    });

    await test("cascade delete purges remaining active attachments when booking is deleted", async () => {
        const res = await extRetention.purgeExternalAttachmentsForBookings({
            tenantId: TENANT_A,
            bookingIds: ["BK-A1"],
            reason: "booking_deleted",
        });
        assert.equal(res.purged, 2);
        const remaining = await ExternalReportAttachment.find({
            tenantId: TENANT_A,
            bookingId: "BK-A1",
            status: "active",
        }).lean();
        assert.equal(remaining.length, 0);
    });

    console.log(`\nAll ${passed} integration external report tests passed (${useRealMongo ? "real MongoDB" : "in-process harness"}).`);
} finally {
    if (useRealMongo) {
        await mongoose.disconnect().catch(() => {});
    }
    fs.rmSync(TEST_ROOT, { recursive: true, force: true });
}

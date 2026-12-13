// Integration test: Machine Connector - parser, API and the REAL bridge program
// (downloaded as the zip a lab gets) talking to fake analyzers over TCP (ASTM with
// ENQ/ACK/checksums, HL7 MLLP), a result-file folder, a missing COM port and an
// internet outage. Runs against a THROWAWAY local MongoDB that it DROPS:
//
//   mongod --port 27994 --dbpath <empty dir>
//   MACHINE_TEST_URI="mongodb://127.0.0.1:27994/labflow_machine_test" \
//     node tests/machine-connector-integration.test.mjs
import assert from "node:assert/strict";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const URI = process.env.MACHINE_TEST_URI || "";
let parsed = null;
try {
    parsed = new URL(URI);
} catch {
    parsed = null;
}
const dbName = parsed ? decodeURIComponent(parsed.pathname.replace(/^\//, "")) : "";
if (!parsed || parsed.protocol !== "mongodb:" || !["127.0.0.1", "localhost"].includes(parsed.hostname) || !/machine_test/i.test(dbName)) {
    console.log("SKIP  machine connector integration test - set MACHINE_TEST_URI to a LOCAL throwaway database whose name contains 'machine_test'");
    process.exit(0);
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { default: mongoose } = await import("mongoose");
const { default: express } = await import("express");
const { MachineConnector } = await import("../src/models/machineConnector.model.js");
const { lisdata } = await import("../src/models/lismodel.js");
const { parseMachineMessage } = await import("../src/utils/machineProtocolParser.js");
const mc = await import("../src/controllers/machineConnector.controller.js");
const lr = await import("../src/controllers/lisresult.controller.js");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
async function step(name, fn) {
    const started = Date.now();
    try {
        await fn();
        results.push([true, name]);
        console.log(`PASS  ${name} (${Date.now() - started} ms)`);
    } catch (e) {
        results.push([false, name]);
        console.log(`FAIL  ${name}\n      ${e && e.stack ? e.stack.split("\n").slice(0, 4).join("\n      ") : e}`);
    }
}
async function waitFor(fn, { timeout = 20000, every = 250, what = "condition" } = {}) {
    const end = Date.now() + timeout;
    let last;
    while (Date.now() < end) {
        last = await fn();
        if (last) return last;
        await sleep(every);
    }
    throw new Error(`Timed out waiting for ${what}`);
}

/* ===================================================================== parser */

const STX = "\x02", ETX = "\x03", ETB = "\x17", CR = "\r", LF = "\n";
function astmFrame(fn, text, last = true) {
    const body = `${fn}${text}`;
    const term = last ? 0x03 : 0x17;
    let sum = 0;
    for (const b of Buffer.from(body, "latin1")) sum = (sum + b) & 0xff;
    sum = (sum + term) & 0xff;
    return Buffer.concat([Buffer.from([0x02]), Buffer.from(body, "latin1"), Buffer.from([term]), Buffer.from(`${sum.toString(16).toUpperCase().padStart(2, "0")}\r\n`, "latin1")]);
}

await step("parser: framed Sysmex ASTM split with ETB", () => {
    const records = ["H|\\^&|||XN-550^00-22^11001^^^^12345678||||||||E1394-97", "P|1|||||||U", "O|1||^^ABC123^B|^^^^WBC\\^^^^RBC|||||||N||||||||||||||F", "R|1|^^^^WBC^1|7.45|10*3/uL||N||||||20261207101500", "R|2|^^^^HGB^1|14.2|g/dL||N", "R|3|^^^^NEUT%^1|61.2|%||N", "L|1|N"];
    const msg = records.map((r, i) => astmFrame((i + 1) % 8, `${r}${CR}`).toString("latin1")).join("");
    const long = astmFrame(1, "R|4|^^^^PLT^1|2", false).toString("latin1") + astmFrame(2, `45|10*3/uL||N${CR}`).toString("latin1");
    const out = parseMachineMessage(`${msg}${long}`);
    assert.equal(String(out.protocol).toLowerCase(), "astm");
    const s = out.samples.find((x) => x.sample_id === "ABC123");
    assert.ok(s, "sample ABC123 found");
    assert.equal(s.results.WBC, "7.45");
    assert.equal(s.results.HGB, "14.2");
    assert.equal(s.results["NEUT%"], "61.2");
});

await step("parser: HL7 ORU with LOINC codes uses the test names", () => {
    const msg = ["MSH|^~\\&|BC-5150|Mindray|||20261207||ORU^R01|1|P|2.3.1", "PID|1||PAT9", "OBR|1|H777|H777", "OBX|1|NM|6690-2^WBC^LN||8.1|10*3/uL|4-10|N|||F", "OBX|2|ED|PNG^Histogram||^Image^PNG^Base64^AAAA||||||F", "OBX|3|NM|718-7^HGB^LN||13.5|g/dL||N|||F"].join(CR);
    const out = parseMachineMessage(msg);
    assert.equal(String(out.protocol).toLowerCase(), "hl7");
    assert.equal(out.samples[0].sample_id, "H777");
    assert.equal(out.samples[0].results.WBC, "8.1");
    assert.equal(out.samples[0].results.HGB, "13.5");
    assert.equal(Object.keys(out.samples[0].results).length, 2, "image segment skipped");
});

await step("parser: CSV rows, JSON and printer text", () => {
    const csv = parseMachineMessage("Sample ID,GLU,UREA\nC1,101,22\nC2,88,31\n");
    assert.deepEqual(csv.samples.map((s) => s.sample_id), ["C1", "C2"]);
    assert.equal(csv.samples[1].results.UREA, "31");
    const json = parseMachineMessage({ sample_id: "J1", results: [{ code: "TSH", value: "2.1", unit: "uIU/mL" }] });
    assert.equal(json.samples[0].results.TSH, "2.1");
    const text = parseMachineMessage("Sample ID: T55\nNA      : 139.2 mmol/L\nK       : 4.12 mmol/L\nCL      : 101.5 mmol/L\n");
    assert.equal(text.samples[0].sample_id, "T55");
    assert.equal(text.samples[0].results.K, "4.12");
});

/* ======================================================================= app */

await mongoose.connect(URI);
await mongoose.connection.db.dropDatabase();
await Promise.all([MachineConnector.init(), lisdata.init()]);
const { ObjectId } = mongoose.Types;
const TENANT_A = new ObjectId();
const TENANT_B = new ObjectId();

const app = express();
app.use(express.json({ limit: "100mb" }));
app.use(express.urlencoded({ extended: true, limit: "100mb" }));
// Same body handling as src/routes/user.routes.js; the login check is replaced by a test header.
const machineTextBody = express.text({
    type: (req) => !req.is("application/json") && !req.is("application/x-www-form-urlencoded") && !req.is("multipart/form-data"),
    limit: "10mb",
});
const asUser = (req, res, next) => {
    const t = req.get("x-test-tenant");
    if (!t) return res.status(401).json({ success: false, message: "not signed in" });
    req.user = { _id: new ObjectId(t), tenantId: { _id: new ObjectId(t) }, role: "admin", permissions: {} };
    return next();
};
app.post("/api/v1/user/get-result", machineTextBody, lr.getresult);
app.post("/api/v1/user/getbarcoderesult", asUser, lr.getbarcoderesult);
app.post("/api/v1/user/machine-connectors/ingest/:connectorId", machineTextBody, mc.ingestMachineData);
app.post("/api/v1/user/machine-connectors/ingest/:connectorId/ping", mc.bridgeHeartbeat);
app.route("/api/v1/user/machine-connectors").get(asUser, mc.listMachineConnectors).post(asUser, mc.createMachineConnector);
app.route("/api/v1/user/machine-connectors/:id").get(asUser, mc.getMachineConnectorById).put(asUser, mc.updateMachineConnector).delete(asUser, mc.deleteMachineConnector);
app.patch("/api/v1/user/machine-connectors/:id/toggle", asUser, mc.toggleMachineConnector);
app.post("/api/v1/user/machine-connectors/:id/test-connection", asUser, mc.testMachineConnection);
app.post("/api/v1/user/machine-connectors/:id/regenerate-key", asUser, mc.regenerateIngestKey);
app.get("/api/v1/user/machine-connectors/:id/bridge-package", asUser, mc.downloadBridgePackage);
app.post("/api/v1/user/machine-connectors/:id/test", asUser, mc.testMachineData);
app.get("/api/v1/user/machine-connectors/:id/recent-data", asUser, mc.getRecentMachineData);

let server = null;
let HTTP_PORT = 0;
async function startServer(port = 0) {
    server = await new Promise((resolve, reject) => {
        const s = app.listen(port, "127.0.0.1", () => resolve(s));
        s.on("error", reject);
    });
    HTTP_PORT = server.address().port;
}
async function stopServer() {
    if (!server) return;
    server.closeAllConnections();
    await new Promise((r) => server.close(() => r()));
    server = null;
}
await startServer();
const BASE = () => `http://127.0.0.1:${HTTP_PORT}/api/v1/user`;

async function call(method, url, { tenant = TENANT_A, body, headers = {}, raw = false } = {}) {
    const h = { ...headers };
    if (tenant) h["x-test-tenant"] = String(tenant);
    let payload;
    if (body !== undefined) {
        if (typeof body === "string") payload = body;
        else {
            payload = JSON.stringify(body);
            h["Content-Type"] = "application/json";
        }
    }
    const res = await fetch(`${BASE()}${url}`, { method, headers: h, body: payload });
    if (raw) return res;
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, body: json, text };
}

// pick free TCP ports for the analyzers
async function freePort() {
    return new Promise((resolve) => {
        const s = net.createServer();
        s.listen(0, "127.0.0.1", () => {
            const p = s.address().port;
            s.close(() => resolve(p));
        });
    });
}
const PORT_ASTM = await freePort();
const PORT_HL7 = await freePort();
const PORT_ANALYZER_SERVER = await freePort();
const WATCH_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lf-watch-"));
const BRIDGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "lf-bridge-"));

const ids = {};

await step("API: validation messages and port conflicts", async () => {
    let r = await call("POST", "/machine-connectors", { body: { machineName: "", connectionType: "tcpip", tcpPort: 5000 } });
    assert.equal(r.status, 400);
    assert.match(r.body.message, /name/i);
    r = await call("POST", "/machine-connectors", { body: { machineName: "Serial", machineType: "biochemistry", connectionType: "serial_rs232" } });
    assert.equal(r.status, 400);
    assert.match(r.body.message, /COM port/i);
    r = await call("POST", "/machine-connectors", { body: { machineName: "Client", machineType: "hematology", connectionType: "tcpip", tcpMode: "client", tcpPort: 5100 } });
    assert.equal(r.status, 400);
    assert.match(r.body.message, /IP address/i);
});

await step("API: create LAN / HL7 / client / file / RS-232 machines", async () => {
    const make = async (body, tenant = TENANT_A) => {
        const r = await call("POST", "/machine-connectors", { body, tenant });
        assert.equal(r.status, 201, JSON.stringify(r.body));
        assert.equal(r.body.data.ingestKey, undefined, "key never in list/create output");
        assert.equal(r.body.data.secured, true);
        return r.body.data._id;
    };
    ids.astm = await make({ machineName: "Sysmex XN", machineType: "hematology", connectionType: "tcpip", tcpMode: "server", tcpPort: PORT_ASTM, paramMappings: [{ machineKey: "NEUT%", testShortName: "Neutrophils" }] });
    ids.hl7 = await make({ machineName: "Mindray BC", machineType: "hematology", connectionType: "tcpip", tcpPort: PORT_HL7, protocol: "hl7_v2" });
    ids.client = await make({ machineName: "Erba XL", machineType: "biochemistry", connectionType: "tcpip", tcpMode: "client", tcpHost: "127.0.0.1", tcpPort: PORT_ANALYZER_SERVER });
    ids.file = await make({ machineName: "Urine files", machineType: "urine_analyzer", connectionType: "file_watch", watchDirectory: WATCH_DIR, filePattern: "*.csv,*.txt" });
    ids.serial = await make({ machineName: "Easylyte", machineType: "electrolyte", connectionType: "serial_rs232", serialPort: "com199", baudRate: 9600 });
    ids.other = await make({ machineName: "Other lab", machineType: "hematology", connectionType: "tcpip", tcpPort: PORT_ASTM }, TENANT_B);
    const dup = await call("POST", "/machine-connectors", { body: { machineName: "Dup", machineType: "other", connectionType: "tcpip", tcpPort: PORT_ASTM } });
    assert.equal(dup.status, 409);
    const serial = await MachineConnector.findById(ids.serial).lean();
    assert.equal(serial.serialPort, "COM199", "COM name upper-cased");
    const list = await call("GET", "/machine-connectors");
    assert.equal(list.body.data.length, 5, "only this lab's machines");
    assert.ok(list.body.data.every((c) => c.ingestKey === undefined));
});

const keys = {};
await step("API: connection details give URL + key; key protects ingest", async () => {
    for (const k of Object.keys(ids)) {
        const r = await call("POST", `/machine-connectors/${ids[k]}/test-connection`, { tenant: k === "other" ? TENANT_B : TENANT_A });
        assert.equal(r.status, 200);
        assert.match(r.body.data.ingestUrl, new RegExp(`/machine-connectors/ingest/${ids[k]}$`));
        assert.equal(r.body.data.ingestKey.length, 48);
        keys[k] = r.body.data.ingestKey;
    }
    const cross = await call("POST", `/machine-connectors/${ids.other}/test-connection`, { tenant: TENANT_A });
    assert.equal(cross.status, 404, "another lab's machine is invisible");
    const noKey = await call("POST", `/machine-connectors/ingest/${ids.astm}`, { tenant: null, body: "R|1|^^^WBC|7|" });
    assert.equal(noKey.status, 401);
    const badKey = await call("POST", `/machine-connectors/ingest/${ids.astm}`, { tenant: null, body: "x", headers: { "x-labflow-key": "f".repeat(48) } });
    assert.equal(badKey.status, 401);
    const flagged = await waitFor(async () => (await MachineConnector.findById(ids.astm).lean()).keyRejectedAt, { what: "old-key time recorded", timeout: 5000 });
    assert.ok(flagged instanceof Date, "page can say 'bridge has an old key'");
    const missing = await call("POST", `/machine-connectors/ingest/${new ObjectId()}`, { tenant: null, body: "x", headers: { "x-labflow-key": keys.astm } });
    assert.equal(missing.status, 404);
});

await step("API: raw ASTM text with 2 samples -> 2 records, mapping applied, duplicate skipped", async () => {
    const raw = ["H|\\^&|||XN", "P|1", "O|1|BC1001||^^^ALL", "R|1|^^^WBC|7.4|10*3/uL||N", "R|2|^^^NEUT%|60.1|%||N", "O|2|BC1002||^^^ALL", "R|1|^^^WBC|5.0|10*3/uL||L", "L|1|N"].join("\r");
    const headers = { "x-labflow-key": keys.astm, "x-labflow-message-id": "msg-1", "Content-Type": "text/plain" };
    const r = await call("POST", `/machine-connectors/ingest/${ids.astm}`, { tenant: null, body: raw, headers });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.data.saved, 2);
    const docs = await lisdata.find({ "lisData._connectorId": String(ids.astm) }).lean();
    const a = docs.find((d) => d.lisData.sample_id === "BC1001").lisData;
    assert.equal(a.WBC, "7.4");
    assert.equal(a.Neutrophils, "60.1", "NEUT% mapped to Neutrophils");
    assert.equal(a["NEUT%"], "60.1", "original code kept");
    assert.equal(a._tenantId, String(TENANT_A));
    assert.equal(a._units.WBC, "10*3/uL");
    const again = await call("POST", `/machine-connectors/ingest/${ids.astm}`, { tenant: null, body: raw, headers });
    assert.equal(again.body.duplicate, true);
    assert.equal(await lisdata.countDocuments({ "lisData._connectorId": String(ids.astm) }), 2);
    const conn = await MachineConnector.findById(ids.astm).lean();
    assert.equal(conn.lastSampleId, "BC1002");
    assert.equal(conn.lastDataReceivedCount, 2);
});

await step("API: unreadable message -> 422 + shown on the page; disabled machine -> 403", async () => {
    const r = await call("POST", `/machine-connectors/ingest/${ids.hl7}`, { tenant: null, body: "\x02READY\x03", headers: { "x-labflow-key": keys.hl7, "Content-Type": "text/plain" } });
    assert.equal(r.status, 422, r.text);
    const conn = await MachineConnector.findById(ids.hl7).lean();
    assert.ok(conn.lastUnreadable.at);
    assert.match(conn.lastUnreadable.preview, /<02>READY<03>/);
    await call("PATCH", `/machine-connectors/${ids.hl7}/toggle`, { body: { isActive: false } });
    const off = await call("POST", `/machine-connectors/ingest/${ids.hl7}`, { tenant: null, body: "{\"sample_id\":\"X\",\"WBC\":\"1\"}", headers: { "x-labflow-key": keys.hl7, "Content-Type": "application/json" } });
    assert.equal(off.status, 403);
    const on = await call("PATCH", `/machine-connectors/${ids.hl7}/toggle`, { body: { isActive: true } });
    assert.equal(on.status, 200);
});

await step("Get LIS: only this lab's results, never the generic /get-result data", async () => {
    await call("POST", "/get-result", { tenant: null, body: { sample_id: "BC1001", WBC: "99.9" } });
    await call("POST", `/machine-connectors/ingest/${ids.other}`, { tenant: null, body: { sample_id: "BC1001", WBC: "1.1" }, headers: { "x-labflow-key": keys.other } });
    const a = await call("POST", "/getbarcoderesult", { body: { barcodeIds: ["BC1001", "NOPE"] } });
    assert.equal(a.status, 200);
    assert.equal(a.body.data.BC1001.length, 1);
    assert.equal(a.body.data.BC1001[0].lisData.WBC, "7.4");
    assert.deepEqual(a.body.data.NOPE, []);
    const b = await call("POST", "/getbarcoderesult", { tenant: TENANT_B, body: { barcodeIds: ["BC1001"] } });
    assert.equal(b.body.data.BC1001.length, 1);
    assert.equal(b.body.data.BC1001[0].lisData.WBC, "1.1");
    const none = await call("POST", "/getbarcoderesult", { body: { barcodeIds: ["ZZZ"] } });
    assert.equal(none.body.data, null);
    assert.match(none.body.message, /No analyzer results/);
});

await step("Test tool: preview does not save, save stores a test result", async () => {
    const before = await lisdata.countDocuments();
    const p = await call("POST", `/machine-connectors/${ids.client}/test`, { body: { rawData: "Sample ID,GLU,UREA\nTT1,99,20" } });
    assert.equal(p.body.success, true);
    assert.equal(p.body.data.samples[0].sample_id, "TT1");
    assert.equal(await lisdata.countDocuments(), before);
    const s = await call("POST", `/machine-connectors/${ids.client}/test`, { body: { rawData: "Sample ID,GLU,UREA\nTT1,99,20", save: true } });
    assert.equal(s.body.success, true);
    assert.equal(await lisdata.countDocuments(), before + 1);
    const bad = await call("POST", `/machine-connectors/${ids.client}/test`, { body: { rawData: "hello" } });
    assert.equal(bad.body.success, false);
});

const BRIDGE_JS = path.join(BRIDGE_DIR, "labflow-machine-bridge.js");
await step("Bridge setup zip: unzips with Windows / unzip and has every file", async () => {
    const res = await call("GET", "/machine-connectors/all/bridge-package", { raw: true });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-disposition"), /LabFlow-Bridge-all-machines\.zip/);
    const zipPath = path.join(BRIDGE_DIR, "setup.zip");
    fs.writeFileSync(zipPath, Buffer.from(await res.arrayBuffer()));
    if (process.platform === "win32") {
        execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", `Expand-Archive -LiteralPath '${zipPath}' -DestinationPath '${BRIDGE_DIR}' -Force`]);
    } else {
        execFileSync("unzip", ["-o", zipPath, "-d", BRIDGE_DIR]);
    }
    for (const f of ["labflow-machine-bridge.js", "package.json", "labflow-bridge.json", "Start LabFlow Bridge.bat", "Install auto-start.bat", "List COM ports.bat", "start-bridge.sh", "README.txt"]) {
        assert.ok(fs.existsSync(path.join(BRIDGE_DIR, f)), `${f} in zip`);
    }
    assert.equal(JSON.parse(fs.readFileSync(path.join(BRIDGE_DIR, "package.json"), "utf8")).type, "commonjs");
    const cfg = JSON.parse(fs.readFileSync(path.join(BRIDGE_DIR, "labflow-bridge.json"), "utf8"));
    assert.equal(cfg.connections.length, 5);
    const byName = Object.fromEntries(cfg.connections.map((c) => [c.name, c]));
    assert.equal(byName["Sysmex XN"].type, "tcp-server");
    assert.equal(byName["Sysmex XN"].port, PORT_ASTM);
    assert.equal(byName["Sysmex XN"].key, keys.astm);
    assert.equal(byName["Erba XL"].type, "tcp-client");
    assert.equal(byName["Urine files"].type, "file");
    assert.equal(byName.Easylyte.type, "serial");
    assert.equal(byName.Easylyte.serialPort, "COM199");
    const one = await call("GET", `/machine-connectors/${ids.other}/bridge-package`, { raw: true });
    assert.equal(one.status, 404, "cannot download another lab's setup");
});

/* ================================================================ live bridge */

// A fake analyzer that listens (for the "LabFlow connects to the analyzer" machine)
const clientSideMessages = [];
const analyzerServer = net.createServer((socket) => {
    socket.on("error", () => {}); // the bridge is killed at the end
    clientSideMessages.push(socket);
});
await new Promise((r) => analyzerServer.listen(PORT_ANALYZER_SERVER, "127.0.0.1", r));

let bridge = null;
let bridgeLog = "";
function startBridge() {
    bridge = spawn(process.execPath, [BRIDGE_JS, "--config", path.join(BRIDGE_DIR, "labflow-bridge.json")], { cwd: BRIDGE_DIR, stdio: ["ignore", "pipe", "pipe"] });
    bridge.stdout.on("data", (d) => { bridgeLog += d.toString(); });
    bridge.stderr.on("data", (d) => { bridgeLog += d.toString(); });
}

/** Talks like an ASTM analyzer: ENQ, one frame per record (waits for ACK/NAK), EOT. */
async function sendAstm(socket, records, { corruptFirst = false } = {}) {
    const replies = [];
    let waiter = null;
    const onData = (d) => {
        for (const b of d) {
            replies.push(b);
            if (waiter) {
                const w = waiter;
                waiter = null;
                w(b);
            }
        }
    };
    socket.on("data", onData);
    const reply = () => new Promise((resolve, reject) => {
        if (replies.length) {
            resolve(replies.shift());
            return;
        }
        const t = setTimeout(() => reject(new Error("analyzer got no reply")), 5000);
        waiter = (b) => {
            clearTimeout(t);
            replies.shift();
            resolve(b);
        };
    });
    socket.write(Buffer.from([0x05]));
    assert.equal(await reply(), 0x06, "ENQ answered with ACK");
    for (let i = 0; i < records.length; i += 1) {
        const good = astmFrame((i + 1) % 8, `${records[i]}\r`);
        if (corruptFirst && i === 0) {
            const bad = Buffer.from(good);
            bad[bad.length - 4] = bad[bad.length - 4] === 0x41 ? 0x42 : 0x41; // wrong checksum
            socket.write(bad);
            assert.equal(await reply(), 0x15, "bad checksum answered with NAK");
        }
        socket.write(good);
        assert.equal(await reply(), 0x06, `frame ${i + 1} answered with ACK`);
    }
    socket.write(Buffer.from([0x04]));
    socket.off("data", onData);
}
const astmRecords = (barcode, wbc) => ["H|\\^&|||Analyzer^1", "P|1", `O|1|${barcode}||^^^ALL|R`, `R|1|^^^WBC|${wbc}|10*3/uL||N`, "R|2|^^^HGB|13.9|g/dL||N", "L|1|N"];
const resultFor = (barcode) => lisdata.findOne({ "lisData.sample_id": barcode }).lean();

try {
    startBridge();

    await step("Bridge: comes online and reports each link (page shows status within seconds)", async () => {
        const c = await waitFor(async () => {
            const d = await MachineConnector.findById(ids.astm).lean();
            return d.bridge && d.bridge.lastSeenAt && d.bridge.listening ? d : null;
        }, { what: "tcp server heartbeat", timeout: 25000 });
        assert.match(c.bridge.detail, new RegExp(`port ${PORT_ASTM}`));
        assert.equal(c.bridge.version, "2.0.0");
        const list = await call("GET", "/machine-connectors");
        assert.equal(list.body.data.find((x) => x._id === ids.astm).bridgeOnline, true);
    });

    await step("Bridge: ASTM over LAN with ENQ/ACK, NAK on a bad checksum -> saved", async () => {
        const s = net.connect(PORT_ASTM, "127.0.0.1");
        s.on("error", () => {});
        await new Promise((r) => s.on("connect", r));
        await sendAstm(s, astmRecords("LAN501", "6.6"), { corruptFirst: true });
        const doc = await waitFor(() => resultFor("LAN501"), { what: "LAN501 saved" });
        assert.equal(doc.lisData.WBC, "6.6");
        assert.equal(doc.lisData._source, "bridge");
        assert.equal(doc.lisData._tenantId, String(TENANT_A));
        assert.equal(await lisdata.countDocuments({ "lisData.sample_id": "LAN501" }), 1, "saved once");
        s.end();
    });

    await step("Bridge: HL7 over MLLP gets an HL7 ACK and is saved", async () => {
        const s = net.connect(PORT_HL7, "127.0.0.1");
        s.on("error", () => {});
        await new Promise((r) => s.on("connect", r));
        const msg = ["MSH|^~\\&|BC-5150|Mindray|||20261207||ORU^R01|CTRL777|P|2.3.1", "PID|1||P1", "OBR|1|HL7601|HL7601", "OBX|1|NM|6690-2^WBC^LN||8.8|10*3/uL||N|||F"].join("\r");
        const ack = new Promise((resolve) => {
            let buf = "";
            s.on("data", (d) => {
                buf += d.toString("latin1");
                if (buf.includes("\x1c")) resolve(buf);
            });
        });
        s.write(Buffer.concat([Buffer.from([0x0b]), Buffer.from(`${msg}\r`, "latin1"), Buffer.from([0x1c, 0x0d])]));
        const text = await Promise.race([ack, sleep(5000).then(() => "")]);
        assert.match(text, /MSA\|AA\|CTRL777/);
        assert.match(text, /ACK\^R01/);
        const doc = await waitFor(() => resultFor("HL7601"), { what: "HL7601 saved" });
        assert.equal(doc.lisData.WBC, "8.8");
        s.end();
    });

    await step("Bridge: connects to an analyzer that listens (tcp-client) and saves its result", async () => {
        const socket = await waitFor(() => clientSideMessages[0], { what: "bridge to connect to the analyzer", timeout: 15000 });
        await sendAstm(socket, astmRecords("CLI701", "5.5"));
        const doc = await waitFor(() => resultFor("CLI701"), { what: "CLI701 saved" });
        assert.equal(doc.lisData.WBC, "5.5");
        const c = await waitFor(async () => {
            const d = await MachineConnector.findById(ids.client).lean();
            return d.bridge && d.bridge.machineConnected ? d : null;
        }, { what: "client link reported" });
        assert.match(c.bridge.detail, /connected to analyzer/);
    });

    await step("Bridge: result file dropped in the folder is sent once", async () => {
        fs.writeFileSync(path.join(WATCH_DIR, "run1.csv"), "Sample ID,PH,SG\nFILE801,6.5,1.020\n");
        fs.writeFileSync(path.join(WATCH_DIR, "ignore.pdf"), "not a result");
        const doc = await waitFor(() => resultFor("FILE801"), { what: "FILE801 saved", timeout: 30000 });
        assert.equal(doc.lisData.PH, "6.5");
        await sleep(4000);
        assert.equal(await lisdata.countDocuments({ "lisData.sample_id": "FILE801" }), 1, "not sent twice");
    });

    await step("Bridge: missing COM port is reported to the page with a clear message", async () => {
        const c = await waitFor(async () => {
            const d = await MachineConnector.findById(ids.serial).lean();
            return d.bridge && d.bridge.lastError ? d : null;
        }, { what: "serial error reported", timeout: 30000 });
        assert.equal(c.bridge.listening, false);
        if (process.platform === "win32") assert.match(c.bridge.lastError, /COM199/i);
        assert.match(bridgeLog, /Serial port COM199/);
    });

    await step("Bridge: internet down -> kept on disk -> sent when back", async () => {
        await stopServer();
        const s = net.connect(PORT_ASTM, "127.0.0.1");
        s.on("error", () => {});
        await new Promise((r) => s.on("connect", r));
        await sendAstm(s, astmRecords("OFF901", "4.4"));
        s.end();
        const queueDir = path.join(BRIDGE_DIR, "labflow-bridge-data", "queue");
        await waitFor(() => fs.readdirSync(queueDir).some((f) => f.endsWith(".json")), { what: "message kept in queue" });
        await sleep(1500);
        assert.equal(await resultFor("OFF901"), null);
        await startServer(HTTP_PORT);
        const doc = await waitFor(() => resultFor("OFF901"), { what: "OFF901 sent after outage", timeout: 40000 });
        assert.equal(doc.lisData.WBC, "4.4");
        await waitFor(() => fs.readdirSync(queueDir).filter((f) => f.endsWith(".json")).length === 0, { what: "queue emptied" });
    });

    await step("Bridge: unreadable message moves to the failed folder", async () => {
        const s = net.connect(PORT_ASTM, "127.0.0.1");
        s.on("error", () => {});
        await new Promise((r) => s.on("connect", r));
        s.write("READY\r\n");
        const failedDir = path.join(BRIDGE_DIR, "labflow-bridge-data", "failed");
        await waitFor(() => fs.readdirSync(failedDir).some((f) => f.endsWith(".json")), { what: "failed copy", timeout: 20000 });
        s.end();
    });

    await step("Bridge: lists COM ports without crashing", async () => {
        const r = spawnSync(process.execPath, [BRIDGE_JS, "--list-ports"], { cwd: BRIDGE_DIR, encoding: "utf8", timeout: 60000 });
        const out = `${r.stdout}${r.stderr}`;
        assert.equal(r.status, 0, out);
        assert.match(out, /COM|serial|No COM ports/i);
        assert.doesNotMatch(out, /CLIXML|<Objs/, "no PowerShell noise for the user");
    });
} finally {
    if (bridge) {
        bridge.kill();
        await sleep(300);
    }
    analyzerServer.close();
    clientSideMessages.forEach((s) => s.destroy());
    await stopServer();
    await mongoose.connection.db.dropDatabase().catch(() => {});
    await mongoose.disconnect();
    fs.rmSync(WATCH_DIR, { recursive: true, force: true });
    fs.rmSync(BRIDGE_DIR, { recursive: true, force: true });
}

const failed = results.filter((r) => !r[0]);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
if (failed.length) {
    console.log("\n---- bridge log (last 60 lines) ----");
    console.log(bridgeLog.split("\n").slice(-60).join("\n"));
    process.exit(1);
}

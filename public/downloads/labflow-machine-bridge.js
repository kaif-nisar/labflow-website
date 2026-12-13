#!/usr/bin/env node
/**
 * ============================================================================
 * LabFlowLIS - Machine Bridge
 * ============================================================================
 * Runs on the lab computer next to the analyzer and forwards every result to
 * LabFlowLIS. No npm install needed - only Node.js (version 14 or newer).
 *
 *   LAN (TCP/IP)   - "tcp-server": the analyzer sends to this computer (most common)
 *                  - "tcp-client": this computer connects to the analyzer
 *   RS-232 serial  - COM port / USB-to-RS232 cable. Windows works out of the box
 *                    (built-in PowerShell); Linux/Mac use stty; the "serialport"
 *                    npm package is used automatically when it is installed.
 *   File export    - watches the folder the analyzer writes result files to
 *
 * Speaks ASTM E1381/E1394 (ENQ/ACK, frames, checksums, NAK on bad frames),
 * HL7 over MLLP (sends HL7 ACK) and plain text / CSV.
 *
 * Nothing is lost: every message is written to disk first and sent when the
 * internet is available; messages LabFlowLIS cannot read are kept in "failed".
 *
 * Normal use: download the ready-made setup from LabFlowLIS > Machine Connector
 * and double-click "Start LabFlow Bridge.bat".
 *
 * Manual use:
 *   node labflow-machine-bridge.js --config labflow-bridge.json
 *   node labflow-machine-bridge.js --port 5000 --ingestUrl <URL> --key <KEY>
 *   node labflow-machine-bridge.js --serial COM3 --baud 9600 --ingestUrl <URL> --key <KEY>
 *   node labflow-machine-bridge.js --machineHost 192.168.1.50 --machinePort 5100 --ingestUrl <URL> --key <KEY>
 *   node labflow-machine-bridge.js --watchDir "C:\\LabData" --filePattern "*.txt" --ingestUrl <URL> --key <KEY>
 *   node labflow-machine-bridge.js --list-ports
 * ============================================================================
 */
"use strict";

const net = require("net");
const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { spawn, execFile } = require("child_process");

const VERSION = "2.0.0";
const ENQ = 0x05, ACK = 0x06, NAK = 0x15, STX = 0x02, ETX = 0x03, ETB = 0x17, EOT = 0x04, CR = 0x0d, LF = 0x0a, VT = 0x0b, FS = 0x1c;

/* ============================================================ configuration */

function parseArgs(argv) {
    const out = {};
    for (let i = 0; i < argv.length; i += 1) {
        const a = argv[i];
        if (!a.startsWith("--")) continue;
        const key = a.slice(2);
        const next = argv[i + 1];
        if (next === undefined || next.startsWith("--")) out[key] = true;
        else {
            out[key] = next;
            i += 1;
        }
    }
    return out;
}

const args = parseArgs(process.argv.slice(2));
const SCRIPT_DIR = __dirname;

function readJson(file) {
    const text = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(text);
}

function loadConfig() {
    let file = args.config ? path.resolve(String(args.config)) : "";
    if (!file) {
        for (const candidate of [path.join(SCRIPT_DIR, "labflow-bridge.json"), path.join(process.cwd(), "labflow-bridge.json")]) {
            if (fs.existsSync(candidate)) {
                file = candidate;
                break;
            }
        }
    }
    const hasCliConnection = args.ingestUrl || args.port || args.serial || args.machineHost || args.watchDir;
    let config = { connections: [] };
    if (file && !hasCliConnection) {
        try {
            config = readJson(file);
        } catch (e) {
            fatal(`Could not read the settings file ${file}: ${e.message}\nDownload the bridge setup again from LabFlowLIS > Machine Connector.`);
        }
        config.__file = file;
    }
    if (hasCliConnection) {
        const common = { name: args.name || "Analyzer", ingestUrl: args.ingestUrl || "", key: args.key || "", protocol: args.protocol || "auto" };
        if (args.serial) {
            config.connections.push(Object.assign({}, common, { type: "serial", serialPort: String(args.serial), baudRate: Number(args.baud || 9600), dataBits: Number(args.dataBits || 8), parity: String(args.parity || "none"), stopBits: Number(args.stopBits || 1) }));
        }
        if (args.machineHost) {
            config.connections.push(Object.assign({}, common, { type: "tcp-client", machineHost: String(args.machineHost), machinePort: Number(args.machinePort || args.port || 5000) }));
        }
        if (args.watchDir) {
            config.connections.push(Object.assign({}, common, { type: "file", watchDir: String(args.watchDir), filePattern: String(args.filePattern || "*.txt,*.csv,*.hl7,*.astm") }));
        }
        if (args.port && !args.machineHost) {
            config.connections.push(Object.assign({}, common, { type: "tcp-server", port: Number(args.port), listenHost: String(args.host || args.listenHost || "0.0.0.0") }));
        }
        if (!config.connections.length) {
            config.connections.push(Object.assign({}, common, { type: "tcp-server", port: 5000, listenHost: "0.0.0.0" }));
        }
    }
    if (!Array.isArray(config.connections) || !config.connections.length) {
        fatal("No machine is configured.\nDownload the ready-made bridge setup from LabFlowLIS > Machine Connector, or run with --help.");
    }
    config.connections.forEach((c, i) => {
        c.index = i;
        c.name = String(c.name || `Machine ${i + 1}`);
        c.connectorId = String(c.connectorId || (String(c.ingestUrl || "").match(/ingest\/([a-f0-9]{24})/i) || [])[1] || `local-${i + 1}`);
        if (!c.ingestUrl) c.ingestUrl = "";
    });
    config.dataDir = path.resolve(String(args.dataDir || config.dataDir || path.join(path.dirname(config.__file || path.join(SCRIPT_DIR, "x")), "labflow-bridge-data")));
    return config;
}

/* ================================================================== logging */

let LOG_FILE = "";
const COLORS = { info: "\x1b[36m", ok: "\x1b[32m", warn: "\x1b[33m", error: "\x1b[31m", data: "\x1b[35m" };
const LABELS = { info: "INFO ", ok: "OK   ", warn: "WARN ", error: "ERROR", data: "DATA " };

function log(msg, type = "info", who = "") {
    const stamp = new Date().toLocaleString();
    const tag = who ? `[${who}] ` : "";
    const line = `[${stamp}] ${LABELS[type] || "INFO "} ${tag}${msg}`;
    const useColor = process.stdout.isTTY;
    console.log(useColor ? `${COLORS[type] || ""}${line}\x1b[0m` : line);
    if (LOG_FILE) {
        try {
            const st = fs.existsSync(LOG_FILE) ? fs.statSync(LOG_FILE) : null;
            if (st && st.size > 5 * 1024 * 1024) fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
            fs.appendFileSync(LOG_FILE, `${line}${os.EOL}`);
        } catch (_) { /* logging must never stop the bridge */ }
    }
}

function fatal(msg) {
    console.error(`\n  ERROR: ${msg}\n`);
    process.exit(1);
}

const short = (s, n = 160) => {
    const t = String(s || "").replace(/[\x00-\x1F\x7F]/g, (c) => ({ "\r": "\\r", "\n": "\\n" }[c] || `<${c.charCodeAt(0).toString(16).padStart(2, "0")}>`));
    return t.length > n ? `${t.slice(0, n)}...` : t;
};

/* =========================================================== disk outbox */

const state = { config: null, connections: new Map(), stopping: false, queueTimer: null, sending: false, memoryQueue: [] };

function ensureDirs(dataDir) {
    for (const d of [dataDir, path.join(dataDir, "queue"), path.join(dataDir, "failed"), path.join(dataDir, "state")]) {
        fs.mkdirSync(d, { recursive: true });
    }
}

function writeAtomic(file, text) {
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, file);
}

function decodeText(buf) {
    if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.slice(2).toString("utf16le");
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.slice(3).toString("utf8");
    const utf8 = buf.toString("utf8");
    return utf8.includes("\uFFFD") ? buf.toString("latin1") : utf8;
}

/** Save a complete machine message to the queue; the sender uploads it. */
function enqueue(conn, rawText, protocol) {
    const text = String(rawText || "");
    if (!text.trim()) return;
    const id = crypto.createHash("sha1").update(`${conn.connectorId}\n${text}`).digest("hex");
    const item = { id, connectorId: conn.connectorId, connection: conn.name, protocol: protocol || "auto", receivedAt: new Date().toISOString(), rawData: text, attempts: 0 };
    const file = path.join(state.config.dataDir, "queue", `${Date.now()}-${fileTag(conn)}-${id.slice(0, 10)}.json`);
    try {
        writeAtomic(file, JSON.stringify(item));
    } catch (e) {
        // disk full / no permission: keep it in memory so it is still delivered
        log(`Could not save the message to disk (${e.message}) - keeping it in memory until it is uploaded`, "error", conn.name);
        state.memoryQueue.push(item);
    }
    conn.status.lastMessageAt = new Date().toISOString();
    log(`Message received from the machine (${text.length} characters, ${protocol}) - queued for upload`, "data", conn.name);
    kickQueue(50);
}

function kickQueue(delay = 0) {
    if (state.stopping) return;
    clearTimeout(state.queueTimer);
    state.queueTimer = setTimeout(processQueue, delay);
}

/** Short tag of the machine inside queue file names, so counts can be shown per machine. */
const fileTag = (conn) => String(conn.connectorId || "x").replace(/[^A-Za-z0-9]/g, "").slice(-8) || "x";

function queueCounts(conn) {
    const tag = conn ? `-${fileTag(conn)}-` : "";
    const count = (dir) => {
        try {
            return fs.readdirSync(path.join(state.config.dataDir, dir)).filter((f) => f.endsWith(".json") && (!tag || f.includes(tag))).length;
        } catch (_) {
            return 0;
        }
    };
    return { queued: count("queue") + (conn ? state.memoryQueue.filter((m) => m.connectorId === conn.connectorId).length : state.memoryQueue.length), failed: count("failed") };
}

function connectionFor(connectorId) {
    return state.connections.get(connectorId) || null;
}

async function processQueue() {
    if (state.sending || state.stopping) return;
    state.sending = true;
    let nextDelay = 30000;
    try {
        const blocked = new Set();
        for (const item of state.memoryQueue.slice()) {
            const conn = connectionFor(item.connectorId);
            if (!conn || !conn.ingestUrl || blocked.has(item.connectorId)) continue;
            const result = await upload(conn, item);
            if (result.ok || result.permanent) {
                state.memoryQueue.splice(state.memoryQueue.indexOf(item), 1);
                log(result.ok ? "Uploaded (from memory)" : `LabFlowLIS could not read this message: ${result.error}`, result.ok ? "ok" : "error", conn.name);
            } else {
                blocked.add(item.connectorId);
                nextDelay = Math.min(nextDelay, 15000);
            }
        }
        const dir = path.join(state.config.dataDir, "queue");
        const files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")).sort();
        for (const name of files) {
            if (state.stopping) break;
            const file = path.join(dir, name);
            let item;
            try {
                item = JSON.parse(fs.readFileSync(file, "utf8"));
            } catch (e) {
                moveToFailed(file, name, `Unreadable queue file: ${e.message}`);
                continue;
            }
            const conn = connectionFor(item.connectorId);
            const key = item.connectorId;
            if (blocked.has(key)) continue;
            const wait = conn ? conn.retryAt - Date.now() : 0;
            if (wait > 0) {
                blocked.add(key);
                nextDelay = Math.min(nextDelay, wait);
                continue;
            }
            if (!conn || !conn.ingestUrl) {
                blocked.add(key);
                if (!conn) log(`A saved message belongs to a machine that is no longer in the settings (${item.connection}); it stays in the queue folder`, "warn");
                else log("No LabFlowLIS address (ingestUrl) in the settings - results are only kept on this computer", "warn", conn.name);
                continue;
            }
            const result = await upload(conn, item);
            if (result.ok) {
                try { fs.unlinkSync(file); } catch (_) { /* already gone */ }
                conn.backoff = 0;
                conn.retryAt = 0;
                conn.status.lastError = "";
                const d = result.json && result.json.data;
                if (result.json && result.json.duplicate) log("Already in LabFlowLIS (sent earlier) - removed from queue", "ok", conn.name);
                else if (d && Array.isArray(d.samples)) log(`Uploaded: ${d.samples.map((s) => `sample ${s.sample_id || "(no barcode)"} - ${s.parameters} results`).join("; ")}`, "ok", conn.name);
                else log("Uploaded to LabFlowLIS", "ok", conn.name);
                if (d && Array.isArray(d.warnings)) d.warnings.forEach((w) => log(w, "warn", conn.name));
                continue;
            }
            item.attempts = (item.attempts || 0) + 1;
            item.lastError = result.error;
            if (result.permanent) {
                moveToFailed(file, name, result.error, item);
                log(`LabFlowLIS could not read this message: ${result.error}. It was kept in labflow-bridge-data\\failed\\${name}`, "error", conn.name);
                conn.status.lastError = result.error;
                continue;
            }
            try { writeAtomic(file, JSON.stringify(item)); } catch (_) { /* keep old copy */ }
            conn.backoff = Math.min(Math.max((conn.backoff || 1000) * 2, 2000), result.slow ? 300000 : 120000);
            if (result.slow) conn.backoff = Math.max(conn.backoff, 60000);
            conn.retryAt = Date.now() + conn.backoff;
            conn.status.lastError = result.premium ? "Waiting for LabFlow Premium - results are kept on this computer" : result.error;
            blocked.add(key);
            nextDelay = Math.min(nextDelay, conn.backoff);
            if (result.premium) {
                if (!conn.premiumLogged) log(`${result.error} Results are kept in labflow-bridge-data\queue and sent by themselves after the upgrade.`, "warn", conn.name);
                conn.premiumLogged = true;
            } else {
                log(`Upload failed (${result.error}). Kept safely, retrying in ${Math.round(conn.backoff / 1000)} s`, result.slow ? "error" : "warn", conn.name);
            }
        }
    } catch (e) {
        log(`Queue error: ${e.message}`, "error");
    } finally {
        state.sending = false;
        kickQueue(nextDelay);
    }
}

function moveToFailed(file, name, reason, item) {
    try {
        const target = path.join(state.config.dataDir, "failed", name);
        if (item) writeAtomic(target, JSON.stringify(Object.assign({}, item, { failedReason: reason }), null, 2));
        else fs.renameSync(file, target);
        if (item) fs.unlinkSync(file);
        fs.writeFileSync(`${target}.reason.txt`, `${new Date().toISOString()}\r\n${reason}\r\n`);
    } catch (e) {
        log(`Could not move message to the failed folder: ${e.message}`, "error");
    }
}

/* ===================================================================== HTTP */

function request(urlString, { method = "POST", body = "", headers = {}, timeout = 20000 } = {}, redirects = 0) {
    return new Promise((resolve) => {
        let url;
        try {
            url = new URL(urlString);
        } catch (e) {
            resolve({ status: 0, error: `Invalid LabFlowLIS address: ${urlString}` });
            return;
        }
        const client = url.protocol === "https:" ? https : http;
        const data = Buffer.from(body, "utf8");
        const req = client.request({
            protocol: url.protocol,
            hostname: url.hostname,
            port: url.port || (url.protocol === "https:" ? 443 : 80),
            path: `${url.pathname}${url.search}`,
            method,
            headers: Object.assign({ "Content-Type": "application/json", "Content-Length": data.length, "User-Agent": `LabFlowBridge/${VERSION}` }, headers),
            timeout,
        }, (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => {
                const text = Buffer.concat(chunks).toString("utf8");
                if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 4) {
                    resolve(request(new URL(res.headers.location, url).toString(), { method, body, headers, timeout }, redirects + 1));
                    return;
                }
                let json = null;
                try { json = JSON.parse(text); } catch (_) { /* not json */ }
                resolve({ status: res.statusCode, json, text });
            });
        });
        req.on("timeout", () => req.destroy(new Error("timed out")));
        req.on("error", (e) => resolve({ status: 0, error: e.code === "ENOTFOUND" || e.code === "EAI_AGAIN" ? "no internet / server not reachable" : e.message }));
        req.end(data);
    });
}

async function upload(conn, item) {
    // Raw text, exactly as the analyzer sent it: the server parses ASTM / HL7 / CSV / text itself.
    const res = await request(conn.ingestUrl, {
        body: item.rawData,
        headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "x-labflow-key": conn.key || "",
            "x-labflow-message-id": item.id,
            "x-labflow-source": "bridge",
            "x-labflow-transport": String(item.protocol || "auto"),
            "x-labflow-bridge": VERSION,
        },
    });
    const message = (res.json && res.json.message) || res.error || `HTTP ${res.status}`;
    if (res.status >= 200 && res.status < 300 && (!res.json || res.json.success !== false)) return { ok: true, json: res.json };
    if (res.status === 400 || res.status === 413 || res.status === 422) return { ok: false, permanent: true, error: message };
    if (res.status === 401) return { ok: false, slow: true, error: `${message} (the key in labflow-bridge.json is not accepted)` };
    // 402 = the lab's LabFlow Premium plan / free trial is over: keep the message and retry slowly
    if (res.status === 402) return { ok: false, slow: true, premium: true, error: message };
    if (res.status === 404) return { ok: false, slow: true, error: message };
    if (res.status === 403) return { ok: false, slow: true, error: message };
    return { ok: false, error: message };
}

const statusSig = (conn) => `${Boolean(conn.status.listening)}|${Boolean(conn.status.machineConnected)}|${conn.status.lastError || ""}`;

async function heartbeat(conn) {
    if (!conn.ingestUrl || state.stopping || conn.beating) return;
    conn.beating = true;
    conn.lastBeatAt = Date.now();
    const sentSig = statusSig(conn);
    const counts = queueCounts(conn);
    const res = await request(`${conn.ingestUrl.replace(/\/+$/, "")}/ping`, {
        body: JSON.stringify({
            version: VERSION,
            hostname: os.hostname(),
            platform: `${process.platform} node ${process.version}`,
            mode: conn.type,
            listening: Boolean(conn.status.listening),
            machineConnected: Boolean(conn.status.machineConnected),
            detail: conn.status.detail || "",
            queued: counts.queued,
            failed: counts.failed,
            lastError: conn.status.lastError || "",
            lastMessageAt: conn.status.lastMessageAt || null,
            startedAt: state.startedAt,
        }),
        headers: { "x-labflow-key": conn.key || "" },
        timeout: 15000,
    });
    conn.beating = false;
    const ok = res.status >= 200 && res.status < 300;
    if (ok) conn.sentSig = sentSig;
    const info = (ok && res.json && res.json.data) || {};
    const locked = Boolean(info.locked);
    const sig = ok ? (locked ? "locked" : "ok") : `${res.status}:${(res.json && res.json.message) || res.error}`;
    if (sig !== conn.lastPingSig) {
        if (ok && locked) log(`${info.message || "This lab needs LabFlow Premium for Machine Connector."} Results are kept on this computer and sent by themselves after the upgrade.`, "warn", conn.name);
        else if (ok) log("Connected to LabFlowLIS - the Machine Connector page shows this bridge as online", "ok", conn.name);
        else if (res.status === 401 || res.status === 404) log(`LabFlowLIS refused this bridge: ${(res.json && res.json.message) || res.status}`, "error", conn.name);
        else log(`Cannot reach LabFlowLIS (${(res.json && res.json.message) || res.error || res.status}). Results are kept and sent later.`, "warn", conn.name);
        if (ok && !locked && conn.lastPingSig === "locked") {
            // Premium was just activated: send the waiting results now, not after the slow retry
            log("LabFlow Premium is active - sending the saved results now", "ok", conn.name);
            conn.backoff = 0;
            conn.retryAt = 0;
            conn.premiumLogged = false;
        }
        conn.lastPingSig = sig;
    }
    if (ok && !locked && counts.queued) kickQueue(0);
}

/** Tell LabFlowLIS within seconds when a link opens, drops or fails (not only once a minute). */
function watchStatusChanges() {
    setInterval(() => {
        state.connections.forEach((c) => {
            if (c.beating || statusSig(c) === c.sentSig || Date.now() - (c.lastBeatAt || 0) < 3000) return;
            heartbeat(c).catch(() => { c.beating = false; });
        });
    }, 1000);
}

/* ======================================================= protocol session */

function nowHl7() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function buildHl7Ack(message) {
    const msh = message.split(/\r\n|\r|\n/).find((s) => s.startsWith("MSH"));
    if (!msh) return null;
    const sep = msh[3] || "|";
    const f = msh.split(sep);
    const enc = f[1] || "^~\\&";
    const comp = enc[0] || "^";
    const control = f[9] || nowHl7();
    const trigger = String(f[8] || "").split(comp)[1] || "R01";
    const version = f[11] || "2.3.1";
    const ack = [
        ["MSH", enc, "LabFlowLIS", "LabFlow", f[2] || "", f[3] || "", nowHl7(), "", `ACK${comp}${trigger}`, control, f[10] || "P", version].join(sep),
        ["MSA", "AA", control, "Message accepted"].join(sep),
    ].join("\r") + "\r";
    return Buffer.concat([Buffer.from([VT]), Buffer.from(ack, "latin1"), Buffer.from([FS, CR])]);
}

/**
 * Byte-level conversation with one analyzer link (a TCP socket or a serial port).
 * Calls onMessage(text, protocol) for every complete message.
 */
function createSession(conn, write, onMessage) {
    const idleMs = Number(conn.idleFlushMs) || 1500;
    let frame = null;          // bytes of the current ASTM frame (after STX)
    let tail = null;           // checksum + CR LF bytes after ETX/ETB
    let terminator = 0;
    let astmText = "";
    let astmActive = false;
    let hl7 = null;            // bytes inside an MLLP block
    let raw = [];
    let idleTimer = null;
    let astmTimer = null;

    const send = (bytes) => {
        try { write(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes)); } catch (e) { log(`Could not answer the machine: ${e.message}`, "warn", conn.name); }
    };

    function finishAstm(reason) {
        clearTimeout(astmTimer);
        if (astmText.trim()) onMessage(astmText, "astm");
        else if (reason === "timeout") log("The machine started sending but stopped without data", "warn", conn.name);
        astmText = "";
        astmActive = false;
        frame = null;
        tail = null;
    }

    function finishFrame() {
        const body = Buffer.from(frame);
        const given = tail ? Buffer.from(tail).toString("latin1").replace(/[\r\n]/g, "").slice(0, 2).toUpperCase() : "";
        let sum = 0;
        for (const b of body) sum = (sum + b) & 0xff;
        sum = (sum + terminator) & 0xff;
        const expected = sum.toString(16).toUpperCase().padStart(2, "0");
        frame = null;
        tail = null;
        if (given.length === 2 && /^[0-9A-F]{2}$/.test(given) && given !== expected) {
            log(`Frame checksum wrong (got ${given}, expected ${expected}) - asking the machine to send it again`, "warn", conn.name);
            send([NAK]);
            return;
        }
        let text = body.toString("latin1");
        if (/^[0-7]/.test(text)) text = text.slice(1);
        if (terminator === ETX && !/[\r\n]$/.test(text)) text += "\r";
        astmText += text;
        send([ACK]);
        clearTimeout(astmTimer);
        astmTimer = setTimeout(() => finishAstm("timeout"), 30000);
    }

    function flushRaw() {
        clearTimeout(idleTimer);
        if (!raw.length) return;
        const buf = Buffer.from(raw);
        raw = [];
        const text = decodeText(buf);
        if (text.trim()) onMessage(text, "text");
    }

    function step(b) {
        // inside an HL7 MLLP block
        if (hl7) {
            if (b === FS) {
                const text = decodeText(Buffer.from(hl7));
                hl7 = null;
                const ack = buildHl7Ack(text);
                if (ack) send(ack);
                onMessage(text, "hl7");
                return;
            }
            hl7.push(b);
            if (hl7.length > 8 * 1024 * 1024) {
                onMessage(decodeText(Buffer.from(hl7)), "hl7");
                hl7 = null;
            }
            return;
        }
        // after ETX/ETB: two checksum characters then CR LF
        if (tail) {
            if (b === STX || b === EOT || b === ENQ) {
                finishFrame();
                step(b);
                return;
            }
            tail.push(b);
            if (b === LF || tail.length >= 4) finishFrame();
            return;
        }
        // inside an ASTM frame
        if (frame) {
            if (b === ETX || b === ETB) {
                terminator = b;
                tail = [];
                return;
            }
            if (b === STX) {
                frame = [];
                return;
            }
            if (b === EOT) {
                frame = null;
                finishAstm("eot");
                return;
            }
            frame.push(b);
            if (frame.length > 64 * 1024) {
                log("Frame too long - treating as plain text", "warn", conn.name);
                raw = raw.concat(frame);
                frame = null;
            }
            return;
        }
        switch (b) {
            case ENQ:
                flushRaw();
                astmActive = true;
                astmText = "";
                send([ACK]);
                clearTimeout(astmTimer);
                astmTimer = setTimeout(() => finishAstm("timeout"), 30000);
                return;
            case STX:
                flushRaw();
                astmActive = true;
                frame = [];
                return;
            case EOT:
                if (astmActive || astmText) finishAstm("eot");
                else flushRaw();
                return;
            case VT:
                flushRaw();
                hl7 = [];
                return;
            case ACK:
            case NAK:
                return; // replies from the analyzer to us - nothing to store
            default:
                if (astmActive && (b === CR || b === LF) && !raw.length) return;
                raw.push(b);
                // un-framed ASTM ends with an "L|" record
                if (b === CR || b === LF) {
                    const tailText = Buffer.from(raw.slice(-200)).toString("latin1");
                    if (/(^|[\r\n])[0-7]?L\|[^\r\n]*[\r\n]$/.test(tailText)) flushRaw();
                }
                if (raw.length > 4 * 1024 * 1024) flushRaw();
        }
    }

    return {
        onData(chunk) {
            for (const b of chunk) step(b);
            clearTimeout(idleTimer);
            if (raw.length) idleTimer = setTimeout(flushRaw, idleMs);
        },
        onClose() {
            clearTimeout(idleTimer);
            if (hl7 && hl7.length) onMessage(decodeText(Buffer.from(hl7)), "hl7");
            hl7 = null;
            if (frame || tail) frame = tail = null;
            if (astmText) finishAstm("close");
            clearTimeout(astmTimer);
            flushRaw();
        },
    };
}

/* ======================================================== connection types */

function localAddresses() {
    const out = [];
    const ifaces = os.networkInterfaces();
    for (const name of Object.keys(ifaces)) {
        for (const a of ifaces[name] || []) {
            if ((a.family === "IPv4" || a.family === 4) && !a.internal) out.push(a.address);
        }
    }
    return out;
}

function startTcpServer(conn) {
    const port = Number(conn.port) || 5000;
    const host = conn.listenHost || "0.0.0.0";
    const sockets = new Set();
    const server = net.createServer((socket) => {
        const who = `${String(socket.remoteAddress || "").replace(/^::ffff:/, "")}:${socket.remotePort}`;
        sockets.add(socket);
        conn.status.machineConnected = true;
        conn.status.detail = `analyzer ${who} connected to port ${port}`;
        log(`Analyzer connected from ${who}`, "ok", conn.name);
        socket.setKeepAlive(true, 30000);
        const session = createSession(conn, (b) => socket.write(b), (text, protocol) => enqueue(conn, text, protocol));
        socket.on("data", (chunk) => session.onData(chunk));
        socket.on("close", () => {
            session.onClose();
            sockets.delete(socket);
            conn.status.machineConnected = sockets.size > 0;
            if (!sockets.size) {
                const ips = localAddresses();
                conn.status.detail = `listening on ${ips.length ? ips.join(" / ") : "this computer"} port ${port}`;
            }
            log(`Analyzer ${who} disconnected`, "info", conn.name);
        });
        socket.on("error", (e) => log(`Connection error (${who}): ${e.message}`, "warn", conn.name));
    });
    server.on("error", (e) => {
        conn.status.listening = false;
        conn.status.lastError = e.code === "EADDRINUSE" ? `Port ${port} is already used by another program on this computer` : e.message;
        log(e.code === "EADDRINUSE" ? `Port ${port} is already in use on this computer (another bridge or LIS program?). Close it or change the port in LabFlowLIS. Retrying in 15 s.` : `Cannot listen on port ${port}: ${e.message}. Retrying in 15 s.`, "error", conn.name);
        setTimeout(() => { if (!state.stopping) server.listen(port, host); }, 15000);
    });
    server.on("listening", () => {
        conn.status.listening = true;
        conn.status.lastError = "";
        const ips = localAddresses();
        conn.status.detail = `listening on ${ips.length ? ips.join(" / ") : "this computer"} port ${port}`;
        log(`Listening on port ${port}. On the analyzer set LIS / Host IP = ${ips.length ? ips.join(" or ") : "this computer's IP"} and port = ${port}`, "ok", conn.name);
    });
    server.listen(port, host);
    conn.stop = () => {
        sockets.forEach((s) => s.destroy());
        server.close();
    };
}

function startTcpClient(conn) {
    const host = String(conn.machineHost || "");
    const port = Number(conn.machinePort) || 0;
    if (!host || !port) {
        log("Analyzer IP / port missing in the settings", "error", conn.name);
        return;
    }
    let socket = null;
    let delay = 2000;
    let timer = null;
    const connect = () => {
        if (state.stopping) return;
        conn.status.detail = `connecting to ${host}:${port}`;
        socket = net.connect({ host, port });
        socket.setKeepAlive(true, 30000);
        const session = createSession(conn, (b) => socket.write(b), (text, protocol) => enqueue(conn, text, protocol));
        socket.on("connect", () => {
            delay = 2000;
            conn.status.machineConnected = true;
            conn.status.listening = true;
            conn.status.lastError = "";
            conn.status.detail = `connected to analyzer ${host}:${port}`;
            log(`Connected to the analyzer at ${host}:${port}`, "ok", conn.name);
        });
        socket.on("data", (chunk) => session.onData(chunk));
        socket.on("error", (e) => {
            conn.status.lastError = `${host}:${port} - ${e.code || e.message}`;
        });
        socket.on("close", () => {
            session.onClose();
            const was = conn.status.machineConnected;
            conn.status.machineConnected = false;
            if (state.stopping) return;
            log(`${was ? "Analyzer connection closed" : `Cannot reach the analyzer at ${host}:${port} (${conn.status.lastError || "no answer"})`}. Trying again in ${Math.round(delay / 1000)} s`, was ? "warn" : "error", conn.name);
            timer = setTimeout(connect, delay);
            delay = Math.min(delay * 2, 30000);
        });
    };
    connect();
    conn.stop = () => {
        clearTimeout(timer);
        if (socket) socket.destroy();
    };
}

/* ------------------------------------------------------------------ serial */

function tryRequireSerialport() {
    const bases = [SCRIPT_DIR, process.cwd()];
    for (const base of bases) {
        try {
            const mod = require(require.resolve("serialport", { paths: [base] }));
            return mod.SerialPort || mod;
        } catch (_) { /* not installed */ }
    }
    return null;
}

const PS_PARITY = { none: "None", even: "Even", odd: "Odd", mark: "Mark", space: "Space" };
const PS_STOP = { 1: "One", 1.5: "OnePointFive", 2: "Two" };

function powershellEncoded(script) {
    return Buffer.from(script, "utf16le").toString("base64");
}

function windowsSerialScript(conn) {
    const port = String(conn.serialPort || "").trim().toUpperCase();
    return `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
try {
  $p = New-Object System.IO.Ports.SerialPort '${port}', ${Number(conn.baudRate) || 9600}, ([System.IO.Ports.Parity]::${PS_PARITY[String(conn.parity || "none").toLowerCase()] || "None"}), ${Number(conn.dataBits) || 8}, ([System.IO.Ports.StopBits]::${PS_STOP[Number(conn.stopBits) || 1] || "One"})
  $p.Handshake = [System.IO.Ports.Handshake]::None
  $p.DtrEnable = $true
  $p.RtsEnable = $true
  $p.ReadBufferSize = 65536
  $p.Open()
} catch {
  [Console]::Out.WriteLine('E' + $_.Exception.Message)
  [Console]::Out.Flush()
  exit 2
}
[Console]::Out.WriteLine('O')
[Console]::Out.Flush()
$reader = New-Object System.IO.StreamReader([Console]::OpenStandardInput())
$pending = $reader.ReadLineAsync()
$buf = New-Object byte[] 4096
try {
  while ($true) {
    if ($pending.IsCompleted) {
      $line = $pending.Result
      if ($line -eq $null) { break }
      if ($line.Length -ge 2) {
        $bytes = New-Object byte[] ([int]($line.Length / 2))
        for ($i = 0; $i -lt $bytes.Length; $i++) { $bytes[$i] = [Convert]::ToByte($line.Substring($i * 2, 2), 16) }
        $p.Write($bytes, 0, $bytes.Length)
      }
      $pending = $reader.ReadLineAsync()
    }
    $n = $p.BytesToRead
    if ($n -gt 0) {
      if ($n -gt $buf.Length) { $n = $buf.Length }
      $got = $p.Read($buf, 0, $n)
      [Console]::Out.WriteLine('D' + [BitConverter]::ToString($buf, 0, $got).Replace('-', ''))
      [Console]::Out.Flush()
    } else {
      Start-Sleep -Milliseconds 15
    }
  }
} catch {
  [Console]::Out.WriteLine('E' + $_.Exception.Message)
  [Console]::Out.Flush()
  exit 3
} finally {
  try { $p.Close() } catch {}
}
`;
}

/** Opens the COM port; returns { write, close } and calls handlers. */
function openSerial(conn, handlers) {
    const portName = String(conn.serialPort || "").trim();
    const SerialPortLib = tryRequireSerialport();
    if (SerialPortLib) {
        const options = { path: portName, baudRate: Number(conn.baudRate) || 9600, dataBits: Number(conn.dataBits) || 8, parity: String(conn.parity || "none"), stopBits: Number(conn.stopBits) || 1, autoOpen: false };
        const port = new SerialPortLib(options);
        port.on("data", handlers.onData);
        port.on("close", () => handlers.onClose("closed"));
        port.on("error", (e) => handlers.onError(e.message));
        port.open((err) => (err ? handlers.onClose(err.message) : handlers.onOpen("serialport package")));
        return { write: (b) => port.write(b), close: () => { try { port.close(); } catch (_) { /* closed */ } } };
    }

    if (process.platform === "win32") {
        if (!/^COM\d{1,3}$/i.test(portName)) {
            setImmediate(() => handlers.onClose(`"${portName}" is not a COM port name (example: COM3)`));
            return { write() {}, close() {} };
        }
        const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", powershellEncoded(windowsSerialScript(conn))], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
        let buffer = "";
        let errorText = "";
        let opened = false;
        child.stdout.setEncoding("latin1");
        child.stdout.on("data", (text) => {
            buffer += text;
            let idx;
            while ((idx = buffer.indexOf("\n")) >= 0) {
                const line = buffer.slice(0, idx).replace(/\r$/, "");
                buffer = buffer.slice(idx + 1);
                if (line === "O") {
                    opened = true;
                    handlers.onOpen("Windows built-in serial");
                } else if (line[0] === "D") {
                    handlers.onData(Buffer.from(line.slice(1), "hex"));
                } else if (line[0] === "E") {
                    errorText = line.slice(1);
                }
            }
        });
        child.stderr.on("data", (d) => {
            // PowerShell writes progress records as "#< CLIXML <Objs ...>" - never show that as an error
            const line = String(d).split(/\r?\n/).map((l) => l.trim()).find((l) => l && !/^#< CLIXML|^<Objs|^<\/?Obj|^<S S=/.test(l));
            if (line && !errorText) errorText = line.slice(0, 300);
        });
        child.on("error", (e) => { errorText = `PowerShell could not start: ${e.message}`; });
        child.on("close", () => handlers.onClose(errorText || (opened ? "port closed" : "could not open the port")));
        return {
            write: (b) => { if (!child.killed && child.stdin.writable) child.stdin.write(`${Buffer.from(b).toString("hex")}\n`); },
            close: () => { try { child.stdin.end(); } catch (_) { /* gone */ } setTimeout(() => { try { child.kill(); } catch (_) { /* gone */ } }, 1500); },
        };
    }

    // Linux / macOS: configure with stty, then read/write the device file
    const flag = process.platform === "darwin" ? "-f" : "-F";
    const parity = String(conn.parity || "none").toLowerCase();
    const sttyArgs = [flag, portName, String(Number(conn.baudRate) || 9600), `cs${Number(conn.dataBits) || 8}`, Number(conn.stopBits) === 2 ? "cstopb" : "-cstopb",
        parity === "none" ? "-parenb" : "parenb", parity === "odd" ? "parodd" : "-parodd", "raw", "-echo", "-ixon", "-ixoff", "-crtscts", "clocal"];
    let reader = null;
    let fd = null;
    execFile("stty", sttyArgs, (err) => {
        if (err) {
            handlers.onClose(`stty could not set up ${portName}: ${err.message.split("\n")[0]}`);
            return;
        }
        fs.open(portName, "r+", (openErr, handle) => {
            if (openErr) {
                handlers.onClose(openErr.code === "EACCES" ? `No permission for ${portName} (add this user to the "dialout" group)` : openErr.message);
                return;
            }
            fd = handle;
            reader = fs.createReadStream(null, { fd, autoClose: false, highWaterMark: 4096 });
            reader.on("data", handlers.onData);
            reader.on("error", (e) => handlers.onClose(e.message));
            reader.on("end", () => handlers.onClose("port closed"));
            handlers.onOpen("stty");
        });
    });
    return {
        write: (b) => { if (fd !== null) fs.write(fd, Buffer.from(b), () => {}); },
        close: () => {
            try { if (reader) reader.destroy(); } catch (_) { /* gone */ }
            try { if (fd !== null) fs.closeSync(fd); } catch (_) { /* gone */ }
            fd = null;
        },
    };
}

function startSerial(conn) {
    let link = null;
    let timer = null;
    let session = null;
    let lastFailure = "";
    const settings = `${conn.serialPort} ${Number(conn.baudRate) || 9600} baud ${Number(conn.dataBits) || 8}${String(conn.parity || "none")[0].toUpperCase()}${Number(conn.stopBits) || 1}`;
    const open = () => {
        if (state.stopping) return;
        conn.status.detail = `opening ${settings}`;
        session = createSession(conn, (b) => link && link.write(b), (text, protocol) => enqueue(conn, text, protocol));
        link = openSerial(conn, {
            onOpen(how) {
                lastFailure = "";
                conn.status.listening = true;
                conn.status.machineConnected = true;
                conn.status.lastError = "";
                conn.status.detail = `${settings} open`;
                log(`Serial port ${settings} is open (${how}) - waiting for results from the analyzer`, "ok", conn.name);
            },
            onData(chunk) {
                session.onData(chunk);
            },
            onError(message) {
                conn.status.lastError = message;
            },
            onClose(reason) {
                if (session) session.onClose();
                conn.status.listening = false;
                conn.status.machineConnected = false;
                conn.status.lastError = reason;
                if (state.stopping) return;
                if (reason !== lastFailure) {
                    const hint = /does not exist|not exist|cannot find|ENOENT/i.test(reason) ? " - check the COM number (run \"List COM ports.bat\")"
                        : /denied|in use|busy|EBUSY/i.test(reason) ? " - another program is using this COM port; close it" : "";
                    log(`Serial port ${conn.serialPort}: ${reason}${hint}. Trying again every 5 s`, "error", conn.name);
                    lastFailure = reason;
                }
                clearTimeout(timer);
                timer = setTimeout(open, 5000);
            },
        });
    };
    open();
    conn.stop = () => {
        clearTimeout(timer);
        if (link) link.close();
    };
}

/* ------------------------------------------------------------- file watch */

function globToRegex(pattern) {
    const parts = String(pattern || "*.*").split(/[;,]/).map((p) => p.trim()).filter(Boolean);
    const rx = parts.map((p) => `^${p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`);
    return new RegExp(rx.join("|") || "^.*$", "i");
}

function startFileWatch(conn) {
    const dir = String(conn.watchDir || "");
    const match = globToRegex(conn.filePattern || "*.txt");
    const stateFile = path.join(state.config.dataDir, "state", `files-${conn.connectorId}.json`);
    let seen = {};
    let firstRun = true;
    try {
        seen = JSON.parse(fs.readFileSync(stateFile, "utf8"));
        firstRun = false;
    } catch (_) { seen = {}; }
    const sizes = new Map();
    let warned = false;
    let timer = null;

    const scan = () => {
        if (state.stopping) return;
        try {
            const names = fs.readdirSync(dir);
            if (warned) log(`Folder ${dir} is available again`, "ok", conn.name);
            warned = false;
            conn.status.listening = true;
            conn.status.machineConnected = true;
            conn.status.detail = `watching ${dir} (${conn.filePattern})`;
            let changed = false;
            for (const name of names) {
                if (!match.test(name)) continue;
                const full = path.join(dir, name);
                let st;
                try { st = fs.statSync(full); } catch (_) { continue; }
                if (!st.isFile()) continue;
                const sig = `${st.size}:${Math.round(st.mtimeMs)}`;
                if (seen[name] === sig) continue;
                if (firstRun && Date.now() - st.mtimeMs > 24 * 3600 * 1000) {
                    seen[name] = sig; // older than a day when the bridge first started: not re-sent
                    changed = true;
                    continue;
                }
                // wait until the analyzer has finished writing the file
                if (sizes.get(name) !== st.size || Date.now() - st.mtimeMs < 2000) {
                    sizes.set(name, st.size);
                    continue;
                }
                let buf;
                try { buf = fs.readFileSync(full); } catch (_) { continue; } // still locked by the analyzer
                sizes.delete(name);
                seen[name] = sig;
                changed = true;
                if (!buf.length) continue;
                log(`New result file: ${name}`, "data", conn.name);
                enqueue(conn, decodeText(buf), "file");
            }
            if (firstRun) {
                firstRun = false;
                changed = true;
                log(`Started watching ${dir}. Files older than 24 hours are not sent again.`, "ok", conn.name);
            }
            if (changed) {
                const keys = Object.keys(seen);
                if (keys.length > 5000) keys.slice(0, keys.length - 5000).forEach((k) => delete seen[k]);
                try { writeAtomic(stateFile, JSON.stringify(seen)); } catch (_) { /* retried next scan */ }
            }
        } catch (e) {
            conn.status.listening = false;
            conn.status.machineConnected = false;
            conn.status.lastError = `Folder not available: ${dir}`;
            if (!warned) log(`Cannot open the folder ${dir} (${e.code || e.message}). Check the path / network share. Retrying.`, "error", conn.name);
            warned = true;
        } finally {
            timer = setTimeout(scan, Number(conn.pollMs) || 3000);
        }
    };
    scan();
    conn.stop = () => clearTimeout(timer);
}

/* ===================================================================== main */

function listPorts() {
    if (process.platform === "win32") {
        const script = "$ProgressPreference='SilentlyContinue'; $n=[System.IO.Ports.SerialPort]::GetPortNames(); try { $f = Get-CimInstance Win32_PnPEntity -ErrorAction Stop | Where-Object { $_.Name -match '\\(COM\\d+\\)' } | ForEach-Object { $_.Name } } catch { $f=@() }; if (-not $n -or $n.Count -eq 0) { 'No COM ports found. Plug in the RS-232 / USB-serial cable and try again.' } else { 'COM ports on this computer:'; foreach ($p in ($n | Sort-Object -Unique)) { $d = $f | Where-Object { $_ -match ('\\(' + $p + '\\)') } | Select-Object -First 1; if ($d) { '  ' + $p + '   ' + $d } else { '  ' + $p } } }";
        const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", powershellEncoded(script)], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
        let errText = "";
        child.stdout.pipe(process.stdout);
        child.stderr.on("data", (d) => { errText += String(d); });
        child.on("error", (e) => {
            console.log(`Could not run PowerShell to list COM ports (${e.message}). Open Device Manager > Ports (COM & LPT) instead.`);
            process.exit(1);
        });
        child.on("close", (code) => {
            if (code) {
                const msg = errText.split(/\r?\n/).map((l) => l.trim()).find((l) => l && !/^#< CLIXML|^<Objs|^<\/?Obj|^<S S=/.test(l));
                console.log(`Could not list COM ports${msg ? `: ${msg}` : ""}. Open Device Manager > Ports (COM & LPT) instead.`);
            }
            process.exit(code || 0);
        });
        return;
    }
    const dev = "/dev";
    let names = [];
    try { names = fs.readdirSync(dev).filter((n) => /^(ttyUSB|ttyACM|ttyS\d|cu\.|tty\.usb)/.test(n)); } catch (_) { /* none */ }
    console.log(names.length ? `Serial ports:\n${names.map((n) => `  ${dev}/${n}`).join("\n")}` : "No serial ports found.");
}

function printHelp() {
    console.log(`LabFlowLIS Machine Bridge ${VERSION}

Easiest: LabFlowLIS > Machine Connector > Connect > Download bridge setup,
then double-click "Start LabFlow Bridge.bat".

Options:
  --config <file>          settings file (default: labflow-bridge.json next to this script)
  --ingestUrl <url> --key <key>   where to send results (shown on the Connect screen)
  --port <n>               listen for an analyzer on this TCP port (analyzer sends to this PC)
  --machineHost <ip> --machinePort <n>   connect to an analyzer that waits for the LIS
  --serial <COM3> --baud 9600 --dataBits 8 --parity none --stopBits 1   RS-232 cable
  --watchDir <folder> --filePattern "*.txt,*.csv"   read result files the analyzer saves
  --list-ports             show the COM ports of this computer
  --dataDir <folder>       where queued / failed messages and the log are kept`);
}

function main() {
    if (args.help || args.h) {
        printHelp();
        return;
    }
    if (args["list-ports"]) {
        listPorts();
        return;
    }
    const major = Number(process.versions.node.split(".")[0]);
    if (major < 12) fatal(`Node.js ${process.version} is too old. Install the LTS version from https://nodejs.org`);

    const config = loadConfig();
    state.config = config;
    state.startedAt = new Date().toISOString();
    ensureDirs(config.dataDir);
    LOG_FILE = path.join(config.dataDir, "bridge.log");

    log("============================================================");
    log(`LabFlowLIS Machine Bridge ${VERSION} starting (${os.hostname()}, Node ${process.version})`);
    log(`Data folder: ${config.dataDir}`);

    for (const c of config.connections) {
        if (state.connections.has(c.connectorId)) c.connectorId = `${c.connectorId}-${c.index}`;
        c.status = { listening: false, machineConnected: false, detail: "", lastError: "", lastMessageAt: null };
        c.backoff = 0;
        c.retryAt = 0;
        state.connections.set(c.connectorId, c);
        if (!c.ingestUrl) log("No LabFlowLIS address in the settings - results are only saved on this computer", "warn", c.name);
        if (c.ingestUrl && !c.key) log("No connector key in the settings (older setup). Download a new setup from LabFlowLIS for a secured connection.", "warn", c.name);
        try {
            if (c.type === "serial") startSerial(c);
            else if (c.type === "tcp-client") startTcpClient(c);
            else if (c.type === "file") startFileWatch(c);
            else startTcpServer(c);
        } catch (e) {
            log(`Could not start: ${e.message}`, "error", c.name);
        }
    }

    const counts = queueCounts();
    if (counts.queued) log(`${counts.queued} saved message(s) from earlier will be sent now`, "info");
    kickQueue(500);

    const beat = () => state.connections.forEach((c) => { heartbeat(c).catch(() => { c.beating = false; }); });
    setTimeout(beat, 1500);
    setInterval(beat, 60000);
    watchStatusChanges();

    const stop = () => {
        if (state.stopping) return;
        state.stopping = true;
        log("Stopping the bridge...", "warn");
        state.connections.forEach((c) => { try { if (c.stop) c.stop(); } catch (_) { /* ignore */ } });
        setTimeout(() => process.exit(0), 800);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    process.on("uncaughtException", (e) => log(`Unexpected error (bridge keeps running): ${e && e.stack ? e.stack.split("\n").slice(0, 3).join(" | ") : e}`, "error"));
    process.on("unhandledRejection", (e) => log(`Unexpected error (bridge keeps running): ${e && e.message ? e.message : e}`, "error"));
}

if (require.main === module) main();

module.exports = { createSession, buildHl7Ack, globToRegex, decodeText, VERSION };

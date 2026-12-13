import crypto from "node:crypto";
import fs from "node:fs/promises";
import mongoose from "mongoose";
import { MachineConnector } from "../models/machineConnector.model.js";
import { lisdata } from "../models/lismodel.js";
import { buildLisRecords } from "../utils/lisRecords.js";
import { createZip } from "../utils/zipStore.js";
import { Tenant } from "../models/tenant.model.js";
import { superadminnotification } from "../models/superadminnotification.model.js";
import {
    getMachineConnectorAccess,
    machineConnectorAccess,
    premiumRequiredBody,
    startMachineConnectorTrial,
} from "../utils/premiumAccess.js";

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

const BRIDGE_ONLINE_MS = 150 * 1000; // the bridge pings every 60 s
const BRIDGE_SCRIPT_URL = new URL("../../public/downloads/labflow-machine-bridge.js", import.meta.url);

const MACHINE_TYPES = ["hematology", "biochemistry", "urine_analyzer", "immunoassay", "coagulation", "microbiology", "thyroid", "electrolyte", "blood_gas", "other"];
const CONNECTION_TYPES = ["tcpip", "serial_rs232", "file_watch"];
const PROTOCOLS = ["auto", "astm_e1394", "hl7_v2", "json_rest", "csv_flat", "custom"];
const BAUD_RATES = [1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200];
const PARITIES = ["none", "even", "odd", "mark", "space"];
const SAMPLE_ID_SOURCES = ["", "O3", "O4", "P3", "P4", "P5", "OBR2", "OBR3", "PID2", "PID3"];

/** LabFlowLIS keeps the lab in req.user.tenantId (populated by verifyJWT). */
function resolveTenantId(req) {
    const tenant = req.user?.tenantId;
    return tenant?._id || tenant || req.tenantId || req.user?._id || null;
}

const isObjectId = (id) => mongoose.Types.ObjectId.isValid(String(id || "")) && /^[a-f0-9]{24}$/i.test(String(id));
const newIngestKey = () => crypto.randomBytes(24).toString("hex");
const fail = (res, status, message, extra = {}) => res.status(status).json({ success: false, message, ...extra });

function publicBaseUrl(req) {
    const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "https").split(",")[0].trim();
    const host = String(req.headers["x-forwarded-host"] || req.get("host") || "localhost").split(",")[0].trim();
    return `${proto}://${host}`;
}

function ingestUrlFor(req, connector) {
    return `${publicBaseUrl(req)}/api/v1/user/machine-connectors/ingest/${connector._id}`;
}

function keysMatch(expected, given) {
    const a = Buffer.from(String(expected || ""));
    const b = Buffer.from(String(given || ""));
    return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

function bridgeState(connector) {
    const seen = connector?.bridge?.lastSeenAt ? new Date(connector.bridge.lastSeenAt).getTime() : 0;
    return { bridgeOnline: Boolean(seen && Date.now() - seen < BRIDGE_ONLINE_MS) };
}

/** Public view of a connector - never the key itself. */
function present(connector, extra = {}) {
    const doc = typeof connector.toObject === "function" ? connector.toObject() : { ...connector };
    const secured = Boolean(doc.ingestKey);
    delete doc.ingestKey;
    return { ...doc, secured, ...bridgeState(doc), ...extra };
}

function cleanMappings(list) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const m of list) {
        if (!m || typeof m !== "object") continue;
        const machineKey = String(m.machineKey || "").trim().slice(0, 80);
        const testShortName = String(m.testShortName || "").trim().slice(0, 120);
        if (!machineKey || !testShortName) continue;
        const sig = `${machineKey.toLowerCase()}\u0000${testShortName.toLowerCase()}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        out.push({ machineKey, testShortName, unit: String(m.unit || "").trim().slice(0, 40), notes: String(m.notes || "").trim().slice(0, 200) });
        if (out.length >= 400) break;
    }
    return out;
}

/**
 * Validate + normalise the connector form. `current` = existing values when editing.
 * Returns { data, error }.
 */
function normalizeConnectorInput(body = {}, current = {}) {
    const pick = (key, fallback) => (body[key] !== undefined ? body[key] : current[key] !== undefined ? current[key] : fallback);
    const str = (v, max = 200) => String(v ?? "").trim().slice(0, max);
    const data = {};

    data.machineName = str(pick("machineName", ""), 80);
    if (!data.machineName) return { error: "Machine name is required" };

    data.machineType = str(pick("machineType", "other"), 40) || "other";
    if (!MACHINE_TYPES.includes(data.machineType)) return { error: "Please choose a valid machine type" };

    data.manufacturer = str(pick("manufacturer", ""), 80);
    data.modelNumber = str(pick("modelNumber", ""), 80);

    data.connectionType = str(pick("connectionType", "tcpip"), 20);
    if (!CONNECTION_TYPES.includes(data.connectionType)) return { error: "Choose how the machine is connected: LAN (TCP/IP), RS-232 serial or file export" };

    data.protocol = str(pick("protocol", "auto"), 20) || "auto";
    if (!PROTOCOLS.includes(data.protocol)) return { error: "Unknown data protocol" };

    data.tcpMode = str(pick("tcpMode", "server"), 10) === "client" ? "client" : "server";
    data.tcpHost = str(pick("tcpHost", ""), 120);
    const portRaw = pick("tcpPort", null);
    data.tcpPort = portRaw === null || portRaw === "" || portRaw === undefined ? null : Number(portRaw);
    if (data.tcpPort !== null && (!Number.isInteger(data.tcpPort) || data.tcpPort < 1 || data.tcpPort > 65535)) return { error: "Port must be a whole number between 1 and 65535" };

    data.serialPort = str(pick("serialPort", ""), 60);
    if (/^com\d+$/i.test(data.serialPort)) data.serialPort = data.serialPort.toUpperCase();
    data.baudRate = Number(pick("baudRate", 9600)) || 9600;
    if (!BAUD_RATES.includes(data.baudRate)) return { error: "Choose a supported baud rate" };
    data.dataBits = Number(pick("dataBits", 8)) || 8;
    if (![5, 6, 7, 8].includes(data.dataBits)) return { error: "Data bits must be 5, 6, 7 or 8" };
    data.stopBits = Number(pick("stopBits", 1)) || 1;
    if (![1, 1.5, 2].includes(data.stopBits)) return { error: "Stop bits must be 1, 1.5 or 2" };
    data.parity = str(pick("parity", "none"), 10).toLowerCase() || "none";
    if (!PARITIES.includes(data.parity)) return { error: "Parity must be none, even, odd, mark or space" };

    data.watchDirectory = str(pick("watchDirectory", ""), 300);
    data.filePattern = str(pick("filePattern", "*.txt"), 80) || "*.txt";

    if (data.connectionType === "tcpip") {
        if (!data.tcpPort) return { error: data.tcpMode === "client" ? "Enter the analyzer's port number" : "Enter the port number the analyzer sends to (for example 5000)" };
        if (data.tcpMode === "client" && !data.tcpHost) return { error: "Enter the analyzer's IP address - LabFlow connects to it" };
        if (data.tcpHost && !/^[A-Za-z0-9.\-:]+$/.test(data.tcpHost)) return { error: "The IP address looks wrong (example: 192.168.1.50)" };
    }
    if (data.connectionType === "serial_rs232" && !data.serialPort) return { error: "Enter the COM port the cable is plugged into (for example COM3)" };
    if (data.connectionType === "file_watch" && !data.watchDirectory) return { error: "Enter the folder where the analyzer saves its result files" };

    data.sampleIdField = str(pick("sampleIdField", "sample_id"), 60) || "sample_id";
    data.sampleIdSource = str(pick("sampleIdSource", ""), 8).toUpperCase();
    if (!SAMPLE_ID_SOURCES.includes(data.sampleIdSource)) data.sampleIdSource = "";

    data.paramMappings = cleanMappings(pick("paramMappings", []));
    data.notes = str(pick("notes", ""), 1000);
    return { data };
}

async function findPortConflict(tenantId, data, excludeId = null) {
    if (data.connectionType !== "tcpip" || data.tcpMode !== "server" || !data.tcpPort) return null;
    const query = { tenantId, connectionType: "tcpip", tcpMode: "server", tcpPort: data.tcpPort, isActive: true };
    if (excludeId) query._id = { $ne: excludeId };
    return MachineConnector.findOne(query).select("machineName").lean();
}

function handleError(res, label, error) {
    if (error?.name === "ValidationError") {
        const first = Object.values(error.errors || {})[0];
        return fail(res, 400, first?.message || "Some values are not valid");
    }
    if (error?.name === "CastError") return fail(res, 400, "Invalid value");
    console.error(`[MachineConnector] ${label} error:`, error);
    return fail(res, 500, "Something went wrong on the server. Please try again.");
}

async function todayCounts(ids) {
    if (!ids.length) return new Map();
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const rows = await lisdata.aggregate([
        { $match: { "lisData._connectorId": { $in: ids.map(String) }, createdAt: { $gte: start } } },
        { $group: { _id: "$lisData._connectorId", n: { $sum: 1 } } },
    ]);
    return new Map(rows.map((r) => [String(r._id), r.n]));
}

// ─────────────────────────────────────────────────────────────────────────────
// CRUD (lab admin / staff with "manage tests")
// ─────────────────────────────────────────────────────────────────────────────

const createMachineConnector = async (req, res) => {
    try {
        const tenantId = resolveTenantId(req);
        if (!tenantId) return fail(res, 401, "Unauthorised: lab not resolved");

        const { data, error } = normalizeConnectorInput(req.body);
        if (error) return fail(res, 400, error);

        const conflict = await findPortConflict(tenantId, data);
        if (conflict) return fail(res, 409, `Port ${data.tcpPort} is already used by "${conflict.machineName}". Give each machine its own port (for example ${data.tcpPort + 1}).`);

        const connector = await MachineConnector.create({
            ...data,
            tenantId,
            createdBy: req.user?._id || tenantId,
            ingestKey: newIngestKey(),
        });

        return res.status(201).json({ success: true, message: "Machine saved. Now download the bridge setup and run it on the computer connected to the machine.", data: present(connector) });
    } catch (error) {
        return handleError(res, "create", error);
    }
};

const listMachineConnectors = async (req, res) => {
    try {
        const tenantId = resolveTenantId(req);
        if (!tenantId) return fail(res, 401, "Unauthorised");

        const connectors = await MachineConnector.find({ tenantId }).select("+ingestKey").sort({ createdAt: -1 }).lean();
        const counts = await todayCounts(connectors.map((c) => c._id));
        // A lab that set up machines before Premium existed gets its trial started (never cut off silently).
        const { access } = await getMachineConnectorAccess(tenantId, { autoStartTrial: connectors.length > 0 });
        return res.status(200).json({
            success: true,
            message: "Machine connectors fetched",
            serverTime: new Date().toISOString(),
            access,
            data: connectors.map((c) => present(c, { todayCount: counts.get(String(c._id)) || 0 })),
        });
    } catch (error) {
        return handleError(res, "list", error);
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// Premium plan: access, free trial, upgrade request
// ─────────────────────────────────────────────────────────────────────────────

/** Route guard for everything that sets up or uses the connector (402 when locked). */
const requireMachineConnectorAccess = async (req, res, next) => {
    try {
        const tenantId = resolveTenantId(req);
        const { access } = await getMachineConnectorAccess(tenantId);
        if (!access) return fail(res, 403, "Machine Connector is available for lab accounts only.", { code: "NO_LAB" });
        if (!access.allowed) return res.status(402).json(premiumRequiredBody(access));
        req.machineConnectorAccess = access;
        return next();
    } catch (error) {
        return handleError(res, "access", error);
    }
};

const getMachineConnectorAccessState = async (req, res) => {
    try {
        const tenantId = resolveTenantId(req);
        const hasMachines = await MachineConnector.exists({ tenantId });
        const { access } = await getMachineConnectorAccess(tenantId, { autoStartTrial: Boolean(hasMachines) });
        if (!access) return fail(res, 403, "Machine Connector is available for lab accounts only.", { code: "NO_LAB" });
        return res.status(200).json({ success: true, data: access });
    } catch (error) {
        return handleError(res, "access", error);
    }
};

const startMachineConnectorTrialHandler = async (req, res) => {
    try {
        const tenantId = resolveTenantId(req);
        const before = await getMachineConnectorAccess(tenantId);
        if (!before.access) return fail(res, 403, "Machine Connector is available for lab accounts only.", { code: "NO_LAB" });
        if (before.access.allowed) {
            return res.status(200).json({ success: true, message: before.access.state === "premium" ? "LabFlow Premium is already active." : "Your free trial is already running.", data: before.access });
        }
        if (before.access.state !== "trial_available") {
            return res.status(402).json(premiumRequiredBody(before.access, { message: before.access.state === "premium_ended" ? before.access.message : "The free trial has already been used for this lab. Upgrade to LabFlow Premium to continue." }));
        }
        const by = String(req.user?.fullName || req.user?.username || "lab").slice(0, 80);
        const tenant = await startMachineConnectorTrial(tenantId, by);
        const access = machineConnectorAccess(tenant);
        if (!access.allowed) return res.status(402).json(premiumRequiredBody(access));
        return res.status(200).json({ success: true, message: `Your free ${access.trial.days}-day trial has started. Enjoy Machine Connector!`, data: access });
    } catch (error) {
        return handleError(res, "trial", error);
    }
};

const REQUEST_REPEAT_MS = 30 * 60 * 1000;

const requestPremiumUpgrade = async (req, res) => {
    try {
        const tenantId = resolveTenantId(req);
        const { tenant, access } = await getMachineConnectorAccess(tenantId);
        if (!tenant) return fail(res, 403, "Machine Connector is available for lab accounts only.", { code: "NO_LAB" });
        if (access.state === "premium") return res.status(200).json({ success: true, message: "LabFlow Premium is already active for your lab.", data: access });

        const phone = String(req.body?.phone ?? req.user?.phoneNo ?? "").replace(/[^\d+\-\s]/g, "").trim().slice(0, 20);
        const note = String(req.body?.message ?? "").trim().slice(0, 500);
        const by = String(req.user?.fullName || req.user?.username || "Lab user").slice(0, 80);
        const last = tenant.premium?.request?.requestedAt ? new Date(tenant.premium.request.requestedAt).getTime() : 0;
        const repeat = last && Date.now() - last < REQUEST_REPEAT_MS;

        await Tenant.updateOne({ _id: tenant._id }, {
            $set: {
                "premium.request.requestedAt": repeat ? new Date(last) : new Date(),
                "premium.request.byUserId": req.user?._id || null,
                "premium.request.byName": by,
                "premium.request.phone": phone,
                "premium.request.message": note,
            },
        });
        if (!repeat) {
            try {
                await superadminnotification.create({
                    userId: req.user?._id,
                    userEmail: req.user?.email || "",
                    message: `Premium upgrade request: ${tenant.name || "A lab"} (${by}${phone ? `, ${phone}` : ""}) wants LabFlow Premium for Machine Connector (${access.price.text}).${note ? ` Note: ${note}` : ""}`,
                    relatedPlan: "premium",
                    type: "info",
                    deliveryStatus: "sent",
                });
            } catch (error) {
                console.warn("[MachineConnector] could not notify the Super Admin:", error.message);
            }
        }
        const fresh = await getMachineConnectorAccess(tenant._id);
        return res.status(200).json({
            success: true,
            alreadyRequested: Boolean(repeat),
            message: repeat
                ? "Your request is already with the LabFlow team. They will contact you shortly."
                : "Request sent. The LabFlow team will contact you shortly to activate Premium.",
            data: fresh.access,
        });
    } catch (error) {
        return handleError(res, "upgrade request", error);
    }
};

async function loadOwned(req, res, { withKey = false } = {}) {
    const tenantId = resolveTenantId(req);
    const { id } = req.params;
    if (!isObjectId(id)) {
        fail(res, 404, "Machine connector not found");
        return null;
    }
    const query = MachineConnector.findOne({ _id: id, tenantId });
    if (withKey) query.select("+ingestKey");
    const connector = await query;
    if (!connector) {
        fail(res, 404, "Machine connector not found");
        return null;
    }
    return connector;
}

const getMachineConnectorById = async (req, res) => {
    try {
        const connector = await loadOwned(req, res, { withKey: true });
        if (!connector) return null;
        return res.status(200).json({ success: true, data: present(connector) });
    } catch (error) {
        return handleError(res, "get", error);
    }
};

const updateMachineConnector = async (req, res) => {
    try {
        const connector = await loadOwned(req, res, { withKey: true });
        if (!connector) return null;

        const { data, error } = normalizeConnectorInput(req.body, connector.toObject());
        if (error) return fail(res, 400, error);

        if (connector.isActive) {
            const conflict = await findPortConflict(connector.tenantId, data, connector._id);
            if (conflict) return fail(res, 409, `Port ${data.tcpPort} is already used by "${conflict.machineName}". Give each machine its own port.`);
        }

        Object.assign(connector, data);
        if (typeof req.body.isActive === "boolean") connector.isActive = req.body.isActive;
        await connector.save();

        return res.status(200).json({ success: true, message: "Machine settings saved", data: present(connector) });
    } catch (error) {
        return handleError(res, "update", error);
    }
};

const deleteMachineConnector = async (req, res) => {
    try {
        const tenantId = resolveTenantId(req);
        const { id } = req.params;
        if (!isObjectId(id)) return fail(res, 404, "Machine connector not found");
        // Results already received stay in the database; Get LIS keeps working for them.
        const deleted = await MachineConnector.findOneAndDelete({ _id: id, tenantId });
        if (!deleted) return fail(res, 404, "Machine connector not found");
        return res.status(200).json({ success: true, message: "Machine removed. Results it already sent are kept." });
    } catch (error) {
        return handleError(res, "delete", error);
    }
};

const toggleMachineConnector = async (req, res) => {
    try {
        const connector = await loadOwned(req, res);
        if (!connector) return null;

        const enable = typeof req.body?.isActive === "boolean" ? req.body.isActive : !connector.isActive;
        if (enable) {
            const conflict = await findPortConflict(connector.tenantId, connector, connector._id);
            if (conflict) return fail(res, 409, `Cannot enable: port ${connector.tcpPort} is used by "${conflict.machineName}". Change the port first.`);
        }
        connector.isActive = enable;
        await connector.save();

        return res.status(200).json({
            success: true,
            message: enable ? "Machine enabled - results will be accepted again" : "Machine disabled - the bridge keeps new results waiting until you enable it again",
            data: { isActive: connector.isActive },
        });
    } catch (error) {
        return handleError(res, "toggle", error);
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// Connection details, key, bridge package
// ─────────────────────────────────────────────────────────────────────────────

const testMachineConnection = async (req, res) => {
    try {
        const connector = await loadOwned(req, res, { withKey: true });
        if (!connector) return null;
        const recent = await lisdata.find({ "lisData._connectorId": String(connector._id) }).sort({ createdAt: -1 }).limit(1).select("createdAt lisData.sample_id").lean();
        return res.status(200).json({
            success: true,
            message: "Connection details",
            data: {
                ...present(connector),
                connectorId: connector._id,
                ingestUrl: ingestUrlFor(req, connector),
                ingestKey: connector.ingestKey || "",
                lastResult: recent[0] ? { at: recent[0].createdAt, sample_id: recent[0].lisData?.sample_id || "" } : null,
            },
        });
    } catch (error) {
        return handleError(res, "details", error);
    }
};

const regenerateIngestKey = async (req, res) => {
    try {
        const connector = await loadOwned(req, res, { withKey: true });
        if (!connector) return null;
        connector.ingestKey = newIngestKey();
        await connector.save();
        return res.status(200).json({
            success: true,
            message: "New secure key created. Download the bridge setup again and replace the old one on the lab computer - results wait safely in the bridge until then.",
            data: { ingestKey: connector.ingestKey, ingestUrl: ingestUrlFor(req, connector) },
        });
    } catch (error) {
        return handleError(res, "regenerate key", error);
    }
};

function bridgeConnectionConfig(req, c) {
    const base = {
        name: c.machineName,
        connectorId: String(c._id),
        ingestUrl: ingestUrlFor(req, c),
        key: c.ingestKey || "",
        protocol: c.protocol || "auto",
    };
    if (c.connectionType === "serial_rs232") {
        return { ...base, type: "serial", serialPort: c.serialPort, baudRate: c.baudRate, dataBits: c.dataBits, parity: c.parity, stopBits: c.stopBits };
    }
    if (c.connectionType === "file_watch") {
        return { ...base, type: "file", watchDir: c.watchDirectory, filePattern: c.filePattern || "*.txt" };
    }
    if (c.tcpMode === "client") {
        return { ...base, type: "tcp-client", machineHost: c.tcpHost, machinePort: c.tcpPort };
    }
    return { ...base, type: "tcp-server", port: c.tcpPort || 5000, listenHost: "0.0.0.0" };
}

const safeFileName = (s) => String(s || "machine").replace(/[^A-Za-z0-9 _-]+/g, "").trim().replace(/\s+/g, "-").slice(0, 40) || "machine";

function packageFiles(req, connectors, bridgeScript) {
    const label = connectors.length === 1 ? connectors[0].machineName : `${connectors.length} machines`;
    const config = {
        _comment: "LabFlowLIS machine bridge settings. Edit in LabFlow > Machine Connector and download again rather than by hand.",
        createdAt: new Date().toISOString(),
        connections: connectors.map((c) => bridgeConnectionConfig(req, c)),
    };
    const shortcutName = `LabFlow Bridge - ${safeFileName(label)}`;
    const startBat = [
        "@echo off",
        `title LabFlow Machine Bridge - ${safeFileName(label)}`,
        "cd /d \"%~dp0\"",
        "where node >nul 2>nul",
        "if errorlevel 1 (",
        "  echo.",
        "  echo  Node.js is not installed on this computer.",
        "  echo  The download page is opening now - install the LTS version,",
        "  echo  then double-click this file again.",
        "  echo.",
        "  start \"\" https://nodejs.org/en/download",
        "  pause",
        "  exit /b 1",
        ")",
        ":run",
        "node labflow-machine-bridge.js --config labflow-bridge.json",
        "echo.",
        "echo  The bridge stopped. It will start again in 10 seconds (close this window to stop it).",
        "timeout /t 10 >nul",
        "goto run",
        "",
    ].join("\r\n");
    const autoStartBat = [
        "@echo off",
        "cd /d \"%~dp0\"",
        `powershell -NoProfile -ExecutionPolicy Bypass -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Startup')+'\\${shortcutName}.lnk');$s.TargetPath='%~dp0Start LabFlow Bridge.bat';$s.WorkingDirectory='%~dp0';$s.WindowStyle=7;$s.Save()"`,
        "if errorlevel 1 (",
        "  echo Could not add the bridge to Windows start-up.",
        ") else (",
        "  echo Done. The LabFlow bridge will now start automatically when this computer starts.",
        ")",
        "pause",
        "",
    ].join("\r\n");
    const listPortsBat = [
        "@echo off",
        "cd /d \"%~dp0\"",
        "node labflow-machine-bridge.js --list-ports",
        "pause",
        "",
    ].join("\r\n");
    const startSh = "#!/bin/sh\ncd \"$(dirname \"$0\")\"\nwhile true; do\n  node labflow-machine-bridge.js --config labflow-bridge.json\n  echo \"Bridge stopped - restarting in 10 s (Ctrl+C to quit)\"\n  sleep 10\ndone\n";
    const lines = connectors.map((c) => {
        const cfg = bridgeConnectionConfig(req, c);
        if (cfg.type === "serial") return `  - ${c.machineName}: RS-232 cable on ${cfg.serialPort} (${cfg.baudRate} baud, ${cfg.dataBits}${cfg.parity[0].toUpperCase()}${cfg.stopBits})`;
        if (cfg.type === "file") return `  - ${c.machineName}: reads result files from ${cfg.watchDir} (${cfg.filePattern})`;
        if (cfg.type === "tcp-client") return `  - ${c.machineName}: connects to the analyzer at ${cfg.machineHost}:${cfg.machinePort}`;
        return `  - ${c.machineName}: listens on port ${cfg.port} - set the analyzer's LIS/Host IP to this computer's IP and port ${cfg.port}`;
    });
    const readme = [
        "LabFlowLIS Machine Bridge",
        "=========================",
        "",
        "This folder connects your analyzer(s) to LabFlowLIS:",
        ...lines,
        "",
        "HOW TO START (Windows)",
        "  1. Copy this whole folder to the computer that is connected to the analyzer",
        "     (by LAN cable / same network, RS-232 cable, or the folder the analyzer exports to).",
        "  2. Double-click \"Start LabFlow Bridge.bat\". If Node.js is missing, the download page opens -",
        "     install the LTS version and double-click again.",
        "  3. Keep the black window open (you may minimise it). Results reach LabFlowLIS within seconds;",
        "     open Lab Report and press \"Get LIS\".",
        "  4. Optional: double-click \"Install auto-start.bat\" so the bridge starts with the computer.",
        "",
        "RS-232 (COM port) TIPS",
        "  - Double-click \"List COM ports.bat\" to see the COM ports of this computer.",
        "  - A USB-to-RS232 cable gets a COM number in Device Manager > Ports (COM & LPT).",
        "  - Baud rate, data bits, parity and stop bits must be the same as on the analyzer.",
        "  - Most analyzers need a NULL-MODEM (crossed) cable. If nothing arrives, try a null-modem adapter.",
        "",
        "LAN (TCP/IP) TIPS",
        "  - The analyzer and this computer must be on the same network.",
        "  - Allow the port in Windows Firewall when Windows asks (Allow access).",
        "  - Give this computer a fixed IP address so the analyzer always finds it.",
        "",
        "NO DATA IS LOST",
        "  - If the internet is down, results wait in the \"labflow-bridge-data\\queue\" folder and are",
        "    sent automatically when it is back.",
        "  - Messages LabFlowLIS could not read are kept in \"labflow-bridge-data\\failed\".",
        "  - The log is in \"labflow-bridge-data\\bridge.log\".",
        "",
        "Linux / Mac: run  sh start-bridge.sh",
        "",
    ].join("\r\n");

    return [
        { name: "labflow-machine-bridge.js", data: bridgeScript },
        // The bridge is CommonJS; this keeps Node from treating it as an ES module
        // even when the folder is unzipped inside another JavaScript project.
        { name: "package.json", data: JSON.stringify({ name: "labflow-machine-bridge", private: true, type: "commonjs", description: "LabFlowLIS machine bridge - no install needed" }, null, 2) },
        { name: "labflow-bridge.json", data: JSON.stringify(config, null, 2) },
        { name: "Start LabFlow Bridge.bat", data: startBat },
        { name: "Install auto-start.bat", data: autoStartBat },
        { name: "List COM ports.bat", data: listPortsBat },
        { name: "start-bridge.sh", data: startSh },
        { name: "README.txt", data: readme },
    ];
}

const downloadBridgePackage = async (req, res) => {
    try {
        const tenantId = resolveTenantId(req);
        const { id } = req.params;
        let connectors;
        if (id === "all") {
            connectors = await MachineConnector.find({ tenantId, isActive: true }).select("+ingestKey").sort({ createdAt: 1 });
            if (!connectors.length) return fail(res, 404, "No enabled machines to include");
            const ports = new Map();
            for (const c of connectors) {
                if (c.connectionType === "tcpip" && c.tcpMode === "server") {
                    if (ports.has(c.tcpPort)) return fail(res, 409, `"${c.machineName}" and "${ports.get(c.tcpPort)}" both use port ${c.tcpPort} - give each machine its own port first.`);
                    ports.set(c.tcpPort, c.machineName);
                }
            }
        } else {
            const one = await loadOwned(req, res, { withKey: true });
            if (!one) return null;
            connectors = [one];
        }
        const script = await fs.readFile(BRIDGE_SCRIPT_URL);
        const zip = createZip(packageFiles(req, connectors, script));
        const name = id === "all" ? "LabFlow-Bridge-all-machines" : `LabFlow-Bridge-${safeFileName(connectors[0].machineName)}`;
        res.setHeader("Content-Type", "application/zip");
        res.setHeader("Content-Disposition", `attachment; filename="${name}.zip"`);
        res.setHeader("Cache-Control", "no-store");
        return res.status(200).send(zip);
    } catch (error) {
        return handleError(res, "bridge package", error);
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// Test / preview from the page, recent results
// ─────────────────────────────────────────────────────────────────────────────

const testMachineData = async (req, res) => {
    try {
        const connector = await loadOwned(req, res);
        if (!connector) return null;
        const input = typeof req.body?.rawData === "string" ? req.body.rawData : req.body?.payload;
        if (input === undefined || input === null || (typeof input === "string" && !input.trim())) return fail(res, 400, "Paste a message from the machine or a JSON result first");

        const built = buildLisRecords(input, { connector, tenantId: connector.tenantId, source: "test" });
        const usable = built.records.filter((r) => r._parameters > 0);
        if (!usable.length) {
            return res.status(200).json({ success: false, message: built.warnings[0] || "No results could be read from this data", data: built });
        }
        if (req.body?.save === true) {
            await lisdata.insertMany(usable.map((r) => ({ lisData: r })));
            await MachineConnector.updateOne({ _id: connector._id }, {
                $set: { connectionStatus: "connected", lastDataReceivedAt: new Date(), lastSampleId: usable[usable.length - 1].sample_id, lastParameters: usable[usable.length - 1]._parameters },
                $inc: { lastDataReceivedCount: usable.length },
            });
        }
        return res.status(200).json({
            success: true,
            message: req.body?.save === true
                ? `Saved ${usable.length} sample(s). Open Lab Report for barcode ${usable.map((r) => r.sample_id || "?").join(", ")} and press "Get LIS".`
                : `Read ${usable.length} sample(s) - ${usable.reduce((n, r) => n + r._parameters, 0)} results`,
            data: built,
        });
    } catch (error) {
        return handleError(res, "test", error);
    }
};

const getRecentMachineData = async (req, res) => {
    try {
        const tenantId = resolveTenantId(req);
        const { id } = req.params;
        if (!isObjectId(id)) return fail(res, 404, "Machine connector not found");
        const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);

        const connector = await MachineConnector.findOne({ _id: id, tenantId }).select("_id").lean();
        if (!connector) return fail(res, 404, "Machine connector not found");

        const recent = await lisdata.find({ "lisData._connectorId": String(id) }).sort({ createdAt: -1 }).limit(limit).lean();
        return res.status(200).json({ success: true, data: recent, total: recent.length });
    } catch (error) {
        return handleError(res, "recent data", error);
    }
};

// ─────────────────────────────────────────────────────────────────────────────
// Public endpoints used by the bridge / analyzer (secured by the connector key)
// ─────────────────────────────────────────────────────────────────────────────

async function loadForIngest(req, res) {
    const { connectorId } = req.params;
    if (!isObjectId(connectorId)) {
        fail(res, 404, "Machine connector not found - download the bridge setup again from Machine Connector", { code: "CONNECTOR_NOT_FOUND" });
        return null;
    }
    const connector = await MachineConnector.findById(connectorId).select("+ingestKey");
    if (!connector) {
        fail(res, 404, "This machine was removed in LabFlowLIS - add it again and download a new bridge setup", { code: "CONNECTOR_NOT_FOUND" });
        return null;
    }
    if (connector.ingestKey) {
        const given = req.get("x-labflow-key") || req.query.key || "";
        if (!keysMatch(connector.ingestKey, given)) {
            // Remember it (at most once a minute) so the page can say "old key" instead of only "offline".
            const at = new Date();
            MachineConnector.updateOne(
                { _id: connector._id, $or: [{ keyRejectedAt: null }, { keyRejectedAt: { $lt: new Date(at.getTime() - 60000) } }] },
                { $set: { keyRejectedAt: at } },
                { timestamps: false }
            ).catch(() => {});
            fail(res, 401, "Wrong or old connector key - download the bridge setup again from Machine Connector", { code: "BAD_KEY" });
            return null;
        }
    }
    return connector;
}

/** Text bodies (raw ASTM / HL7 / CSV) arrive as strings, JSON as objects. */
function readIngestBody(req) {
    const body = req.body;
    if (typeof body === "string") return body.trim() ? body : null;
    if (Buffer.isBuffer(body)) return body.length ? body.toString("utf8") : null;
    if (body && typeof body === "object" && Object.keys(body).length) return body;
    return null;
}

const ingestMachineData = async (req, res) => {
    let connector = null;
    try {
        connector = await loadForIngest(req, res);
        if (!connector) return null;
        if (!connector.isActive) return fail(res, 403, "This machine is disabled in LabFlowLIS - enable it to accept results", { code: "CONNECTOR_DISABLED" });

        // Premium plan / free trial. When locked nothing is saved; the bridge keeps the
        // message on the lab computer and sends it after the upgrade (no data is lost).
        const { access } = await getMachineConnectorAccess(connector.tenantId, { autoStartTrial: true });
        if (access && !access.allowed) {
            MachineConnector.updateOne({ _id: connector._id }, { $set: { premiumBlockedAt: new Date() } }, { timestamps: false }).catch(() => {});
            return res.status(402).json(premiumRequiredBody(access, {
                message: `${access.message} Results are not saved until then - the LabFlow Bridge keeps them safely on the lab computer and sends them automatically after the upgrade.`,
            }));
        }

        const body = readIngestBody(req);
        if (!body) return fail(res, 400, "No data received in body", { code: "EMPTY" });

        const messageId = String(req.get("x-labflow-message-id") || (typeof body === "object" && !Array.isArray(body) ? body.messageId : "") || "").trim().slice(0, 120);
        if (messageId) {
            const already = await lisdata.exists({ "lisData._messageId": messageId, "lisData._connectorId": String(connector._id) });
            if (already) return res.status(200).json({ success: true, duplicate: true, message: "Already saved earlier", data: { saved: 0 } });
        }

        const source = String(req.get("x-labflow-source") || (typeof body === "object" && !Array.isArray(body) ? body.source : "") || "bridge").slice(0, 20);
        const built = buildLisRecords(body, { connector, tenantId: connector.tenantId, source, messageId });
        const usable = built.records.filter((r) => r._parameters > 0);

        if (!usable.length) {
            const raw = typeof body === "string" ? body : JSON.stringify(body);
            const reason = built.warnings[0] || "No test results could be read from this message";
            await MachineConnector.updateOne({ _id: connector._id }, {
                $set: {
                    connectionStatus: "error",
                    lastError: reason,
                    lastUnreadable: { at: new Date(), reason, preview: raw.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, (ch) => `<${ch.charCodeAt(0).toString(16).padStart(2, "0")}>`).slice(0, 3000) },
                },
            });
            return fail(res, 422, reason, { code: "UNREADABLE", protocol: built.protocol });
        }

        const docs = await lisdata.insertMany(usable.map((r) => ({ lisData: r })));
        const last = usable[usable.length - 1];
        await MachineConnector.updateOne({ _id: connector._id }, {
            $set: {
                connectionStatus: "connected",
                lastDataReceivedAt: new Date(),
                lastSampleId: last.sample_id,
                lastParameters: last._parameters,
                lastError: built.warnings.join(" ").slice(0, 500),
            },
            $inc: { lastDataReceivedCount: usable.length },
        });

        return res.status(200).json({
            success: true,
            message: `Saved ${usable.length} sample(s)`,
            data: {
                saved: docs.length,
                savedId: docs[0]?._id,
                protocol: built.protocol,
                sample_id: usable[0].sample_id || null,
                samples: usable.map((r) => ({ sample_id: r.sample_id, parameters: r._parameters, mapped: r._mapped || 0 })),
                warnings: built.warnings,
            },
        });
    } catch (error) {
        console.error("[MachineConnector] ingest error:", error);
        if (connector?._id) {
            MachineConnector.updateOne({ _id: connector._id }, { $set: { connectionStatus: "error", lastError: String(error.message || error).slice(0, 300) } }).catch(() => {});
        }
        return fail(res, 500, "Server could not save the results right now - the bridge will retry automatically");
    }
};

const bridgeHeartbeat = async (req, res) => {
    try {
        const connector = await loadForIngest(req, res);
        if (!connector) return null;
        const b = req.body && typeof req.body === "object" ? req.body : {};
        const text = (v, n = 120) => String(v ?? "").slice(0, n);
        const date = (v) => {
            const d = v ? new Date(v) : null;
            return d && Number.isFinite(d.getTime()) ? d : null;
        };
        await MachineConnector.updateOne({ _id: connector._id }, {
            $set: {
                bridge: {
                    lastSeenAt: new Date(),
                    version: text(b.version, 20),
                    hostname: text(b.hostname, 80),
                    platform: text(b.platform, 40),
                    ip: text(req.ip, 60),
                    mode: text(b.mode, 30),
                    listening: Boolean(b.listening),
                    machineConnected: Boolean(b.machineConnected),
                    detail: text(b.detail, 200),
                    queued: Math.max(0, Number(b.queued) || 0),
                    failed: Math.max(0, Number(b.failed) || 0),
                    lastError: text(b.lastError, 300),
                    lastMessageAt: date(b.lastMessageAt),
                    startedAt: date(b.startedAt),
                },
            },
        });
        // Heartbeats are always accepted (so the page shows the bridge), with the plan state.
        const { access } = await getMachineConnectorAccess(connector.tenantId);
        return res.status(200).json({
            success: true,
            data: {
                isActive: connector.isActive,
                machineName: connector.machineName,
                serverTime: new Date().toISOString(),
                locked: Boolean(access && !access.allowed),
                plan: access?.state || "",
                message: access && !access.allowed ? access.message : "",
            },
        });
    } catch (error) {
        return handleError(res, "heartbeat", error);
    }
};

export {
    requireMachineConnectorAccess,
    getMachineConnectorAccessState,
    startMachineConnectorTrialHandler,
    requestPremiumUpgrade,
    createMachineConnector,
    listMachineConnectors,
    getMachineConnectorById,
    updateMachineConnector,
    deleteMachineConnector,
    toggleMachineConnector,
    ingestMachineData,
    bridgeHeartbeat,
    testMachineConnection,
    regenerateIngestKey,
    downloadBridgePackage,
    testMachineData,
    getRecentMachineData,
};

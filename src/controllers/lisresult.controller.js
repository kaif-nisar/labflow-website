import { lisdata } from "../models/lismodel.js";
import { MachineConnector } from "../models/machineConnector.model.js";
import { buildLisRecords } from "../utils/lisRecords.js";

const SAMPLE_ID_PATHS = ["sample_id", "sampleId", "SampleID", "Sample_ID", "barcode", "sid", "SID"];

function resolveTenantId(req) {
    const tenant = req.user?.tenantId;
    return tenant?._id || tenant || req.user?._id || null;
}

/**
 * POST /get-result  (generic, no login)
 * Body: { sample_id, KEY: value, ... } | [ ...same ] | raw ASTM / HL7 / CSV text | { rawData: "..." }
 *
 * This endpoint cannot know which lab sent the data, so what it saves is not
 * shown by "Get LIS". Analyzers should send to their Machine Connector URL
 * (Machine Connector page -> Connect), which is tied to the lab.
 */
const getresult = async (req, res) => {
    try {
        const body = Buffer.isBuffer(req.body) ? req.body.toString("utf8") : req.body;
        const isEmpty = body === undefined || body === null
            || (typeof body === "string" && !body.trim())
            || (typeof body === "object" && !Array.isArray(body) && Object.keys(body).length === 0)
            || (Array.isArray(body) && body.length === 0);
        if (isEmpty) {
            return res.status(400).json({ data: null, message: "No data received in body", status: "Error", success: false });
        }

        const built = buildLisRecords(body, { source: "get-result" });
        const usable = built.records.filter((r) => r._parameters > 0);
        if (!usable.length) {
            return res.status(400).json({
                data: null,
                message: built.warnings[0] || "Could not parse machine data format",
                status: "Error",
                success: false,
            });
        }

        const docs = await lisdata.insertMany(usable.map((r) => ({ lisData: r })));
        return res.status(200).json({
            data: Array.isArray(body) || usable.length > 1 ? docs : usable[0],
            message: usable.length > 1 ? `${docs.length} machine data records saved successfully` : "data saved successfully",
            warnings: built.warnings,
            status: "success",
            success: true,
        });
    } catch (error) {
        console.error("[LIS Result Controller] getresult error:", error.message);
        return res.status(500).json({ data: null, message: "Internal server error: " + error.message, status: "Error", success: false });
    }
};

/**
 * POST /getbarcoderesult  { barcodeIds: [...] }   (logged-in lab users)
 * Returns { [barcode]: [ { lisData, createdAt, ... } ] } - only this lab's results,
 * oldest first so the newest run wins when Lab Report fills the inputs.
 */
const getbarcoderesult = async (req, res) => {
    try {
        const { barcodeIds } = req.body || {};
        if (!Array.isArray(barcodeIds) || barcodeIds.length === 0) {
            return res.status(400).json({ data: null, message: "barcodeIds should be a non-empty array", status: "Error", success: false });
        }
        const tenantId = resolveTenantId(req);
        if (!tenantId) {
            return res.status(401).json({ data: null, message: "Please sign in again", status: "Error", success: false });
        }
        const tenantKey = String(tenantId);

        const ids = barcodeIds
            .filter((id) => id !== undefined && id !== null && String(id).trim() !== "")
            .slice(0, 200);
        const querySet = new Set();
        ids.forEach((id) => {
            const s = String(id).trim();
            querySet.add(s);
            if (typeof id !== "object") querySet.add(id);
            if (s && !Number.isNaN(Number(s))) querySet.add(Number(s));
        });
        const queryList = Array.from(querySet);

        const docs = queryList.length ? await lisdata.find({
            "lisData._tenantId": tenantKey,
            $or: SAMPLE_ID_PATHS.map((p) => ({ [`lisData.${p}`]: { $in: queryList } })),
        }).sort({ createdAt: 1 }).lean() : [];

        const groupedResults = {};
        for (const rawBarcodeId of barcodeIds) {
            const target = String(rawBarcodeId ?? "").trim().toLowerCase();
            groupedResults[rawBarcodeId] = target ? docs
                .filter((doc) => {
                    const d = doc?.lisData;
                    if (!d) return false;
                    return SAMPLE_ID_PATHS.some((p) => d[p] !== undefined && d[p] !== null && String(d[p]).trim().toLowerCase() === target);
                })
                .map((doc) => ({ ...doc, lisData: { ...doc.lisData, sample_id: doc.lisData.sample_id || rawBarcodeId } })) : [];
        }

        const hasMatches = Object.values(groupedResults).some((arr) => Array.isArray(arr) && arr.length > 0);
        if (!hasMatches) {
            const hasMachine = await MachineConnector.exists({ tenantId });
            return res.status(200).json({
                data: null,
                message: hasMachine
                    ? `No analyzer results found for barcode(s): ${barcodeIds.join(", ")}. Check that the machine has run this sample with the same barcode (Machine Connector shows the last results received).`
                    : "No analyzer is connected yet. Add your machine in Settings > Machine Connector to fill results automatically.",
                status: "success",
                success: true,
            });
        }

        return res.status(200).json({ data: groupedResults, message: "fetch complete", status: "success", success: true });
    } catch (error) {
        console.error("[LIS Result Controller] getbarcoderesult error:", error);
        return res.status(500).json({ data: null, message: error.message || "Internal Server Error", status: "Error", success: false });
    }
};

export { getresult, getbarcoderesult };

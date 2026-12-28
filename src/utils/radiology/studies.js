/* ==========================================================================
   Which radiology studies does a booking contain?
   --------------------------------------------------------------------------
   A radiology study is an ordinary test with a `radiology` sub-document. It
   can be booked on its own or inside a panel / package (e.g. a health
   check-up with a chest X-ray and an abdomen ultrasound), so the index maps
   every panel and package of the lab to the radiology tests inside it.
   ========================================================================== */
import mongoose from "mongoose";
import { testSchema } from "../../models/newTest.model.js";
import { addPannel } from "../../models/AddPannel.model.js";
import { Package } from "../../models/addPackage.model.js";
import { normalizeBookingItemType } from "../bookingPackageResolver.js";

const idStr = (v) => {
    if (!v) return "";
    if (typeof v === "string") return v;
    if (v instanceof mongoose.Types.ObjectId) return String(v);
    if (typeof v === "object" && (v._id || v.id)) return String(v._id || v.id);
    return String(v);
};

const unique = (list) => [...new Set(list.filter(Boolean))];

/** Radiology tests of a lab + the panels / packages that contain them. */
export async function loadRadiologyIndex(tenantId) {
    const tests = await testSchema
        .find({ tenantId, radiology: { $exists: true, $ne: null } })
        .select("_id Name Short_name radiology isActive Price final_price bookingCode sampleType")
        .lean();
    const byId = new Map(tests.map((t) => [String(t._id), t]));
    const testIds = tests.map((t) => t._id);
    if (!testIds.length) {
        return { tests, byId, panelTests: new Map(), packageTests: new Map(), panelNames: new Map(), packageNames: new Map(), refIds: [] };
    }
    const panels = await addPannel.find({ tenantId, testsId: { $in: testIds } }).select("_id name testsId").lean();
    const panelTests = new Map(panels.map((p) => [String(p._id), unique((p.testsId || []).map(idStr)).filter((id) => byId.has(id))]));
    const panelNames = new Map(panels.map((p) => [String(p._id), p.name || ""]));
    const panelIds = panels.map((p) => p._id);
    const packages = await Package.find({
        tenantId,
        $or: [{ testIds: { $in: testIds } }, ...(panelIds.length ? [{ pannelIds: { $in: panelIds } }] : [])],
    }).select("_id packageName testIds pannelIds").lean();
    const packageTests = new Map(
        packages.map((pk) => [
            String(pk._id),
            unique([
                ...(pk.testIds || []).map(idStr).filter((id) => byId.has(id)),
                ...(pk.pannelIds || []).flatMap((pid) => panelTests.get(idStr(pid)) || []),
            ]),
        ])
    );
    const packageNames = new Map(packages.map((p) => [String(p._id), p.packageName || ""]));
    return {
        tests,
        byId,
        panelTests,
        packageTests,
        panelNames,
        packageNames,
        refIds: [...testIds, ...panelIds, ...packages.map((p) => p._id)],
    };
}

/** Every (item id, item type) a booking references, from its rows and its selected items. */
function bookingRefs(booking) {
    const refs = [];
    for (const row of booking?.tableData || []) {
        for (const entry of row?.ids || []) {
            const id = idStr(entry?.id);
            if (id) refs.push({ id, type: normalizeBookingItemType(entry?.collectionName) });
        }
    }
    for (const item of booking?.selectedItems || []) {
        const id = idStr(item?.itemId);
        if (id) refs.push({ id, type: normalizeBookingItemType(item?.itemType || item?.collectionName) });
    }
    return refs;
}

/**
 * Radiology studies of one booking, in booking order, one per test:
 * [{ testId, name, shortName, modality, pcpndt, templateId, views, bodyPart, via, viaName, isActive }]
 */
export function studiesForBooking(booking, index) {
    const out = new Map();
    const add = (testId, via, viaName = "") => {
        if (out.has(testId)) return;
        const t = index.byId.get(testId);
        if (!t) return;
        out.set(testId, {
            testId,
            name: t.Name,
            shortName: t.Short_name || "",
            modality: t.radiology?.modality || "OTHER",
            pcpndt: Boolean(t.radiology?.pcpndt),
            templateId: t.radiology?.templateId ? String(t.radiology.templateId) : "",
            views: t.radiology?.views || [],
            bodyPart: t.radiology?.bodyPart || "",
            catalogKey: t.radiology?.catalogKey || "",
            via,
            viaName,
        });
    };
    for (const { id, type } of bookingRefs(booking)) {
        if ((type === "test" || !type) && index.byId.has(id)) add(id, "test");
        else if ((type === "panel" || !type) && index.panelTests.has(id)) {
            for (const tid of index.panelTests.get(id)) add(tid, "panel", index.panelNames.get(id));
        } else if ((type === "package" || !type) && index.packageTests.has(id)) {
            for (const tid of index.packageTests.get(id)) add(tid, "package", index.packageNames.get(id));
        }
    }
    return [...out.values()];
}

/**
 * True when every booked item is a single radiology test. Panels and packages
 * count as mixed (they may hold pathology tests), so their bookings keep the
 * pathology report flow for the booking status.
 */
export function isRadiologyOnlyBooking(booking, index) {
    const refs = bookingRefs(booking);
    return refs.length > 0 && refs.every(({ id, type }) => (type === "test" || !type) && index.byId.has(id));
}

/** Mongo filter: bookings that reference any radiology test / panel / package of the lab. */
export function bookingsWithRadiologyFilter(index) {
    if (!index.refIds.length) return null;
    return {
        $or: [
            { "tableData.ids.id": { $in: index.refIds } },
            { "selectedItems.itemId": { $in: index.refIds } },
        ],
    };
}

/**
 * Enter Result (labreport) is the pathology result screen: radiology studies
 * are reported in the Radiology module, so they are taken out of the booked
 * tests it receives (single tests and panel members) and listed separately
 * as `radiologyStudies` for its banner. A panel left empty is dropped.
 */
export function stripRadiologyFromLabReport(result) {
    if (!result || typeof result !== "object") return result;
    const plain = (doc) => (doc && typeof doc.toObject === "function" ? doc.toObject() : doc);
    const isRad = (t) => Boolean(t && typeof t === "object" && t.radiology && t.radiology.modality);
    const studies = new Map();
    const note = (t) => {
        const id = idStr(t._id);
        if (id && !studies.has(id)) studies.set(id, { testId: id, name: t.Name || t.Short_name || "", modality: t.radiology.modality });
    };
    result.singleTests = (result.singleTests || []).map(plain).filter((t) => {
        if (!isRad(t)) return true;
        note(t);
        return false;
    });
    result.panels = (result.panels || [])
        .map(plain)
        .map((p) => {
            if (!p || !Array.isArray(p.testsId)) return p;
            const kept = p.testsId.filter((t) => {
                if (!isRad(t)) return true;
                note(t);
                return false;
            });
            if (kept.length === p.testsId.length) return p;
            return kept.length ? { ...p, testsId: kept } : null;
        })
        .filter(Boolean);
    result.radiologyStudies = [...studies.values()];
    return result;
}

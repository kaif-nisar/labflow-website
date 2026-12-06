import mongoose from "mongoose";
import { BOOKINGS_COLLECTION } from "./collections.js";

const HEX_ID = /^[0-9a-f]{24}$/i;

export const toObjectIdOrNull = (value) => {
    const hex = String(value?._id || value || "");
    return HEX_ID.test(hex) ? new mongoose.Types.ObjectId(hex) : null;
};

/** Map tenantId -> display name (missing tenants are reported as deleted). */
export async function tenantNameMap(db, ids) {
    const oids = [...new Set(ids.map((id) => String(id)))].map(toObjectIdOrNull).filter(Boolean);
    const docs = oids.length
        ? await db.collection("tenants").find({ _id: { $in: oids } }, { projection: { name: 1 } }).toArray()
        : [];
    const map = new Map();
    docs.forEach((doc) => map.set(String(doc._id), { name: String(doc.name || "").trim() || "Unnamed tenant", exists: true }));
    oids.forEach((oid) => {
        const key = String(oid);
        if (!map.has(key)) map.set(key, { name: `Deleted tenant …${key.slice(-6)}`, exists: false });
    });
    return map;
}

/**
 * Tenants a run works on. All tenants = every tenantId that owns bookings
 * (including tenants whose account was deleted), so nothing is skipped.
 */
export async function resolveScopeTenants(db, scope = {}, { collection = BOOKINGS_COLLECTION } = {}) {
    let ids;
    if (scope.allTenants === false && Array.isArray(scope.tenantIds) && scope.tenantIds.length) {
        ids = scope.tenantIds.map(toObjectIdOrNull).filter(Boolean);
    } else {
        ids = (await db.collection(collection).distinct("tenantId")).map(toObjectIdOrNull).filter(Boolean);
    }
    const names = await tenantNameMap(db, ids);
    return ids
        .map((id) => ({ id, key: String(id), name: names.get(String(id))?.name || String(id), exists: Boolean(names.get(String(id))?.exists) }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

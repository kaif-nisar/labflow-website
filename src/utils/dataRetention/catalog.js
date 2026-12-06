/* ==========================================================================
   Catalog resolver - which tests does a booking contain?
   --------------------------------------------------------------------------
   A booking references catalog items in two places:
     selectedItems[]      { itemId, itemType: test|panel|package, itemName }
     tableData[].ids[]    { id, collectionName: testSchema|addPannel|Package }
   Panels hold tests (testsId + names), packages hold tests and panels
   (testIds / pannelIds + names). Everything is expanded down to tests so the
   documented flag (testschemas.isDocumentedTest) and the WIDAL name can be
   checked per test.

   Anything that cannot be found is reported as "unresolved" - the policy then
   protects the booking for 12 months instead of guessing.
   ========================================================================== */
import mongoose from "mongoose";
import { isWidalName } from "./policy.js";

export const CATALOG_COLLECTIONS = Object.freeze({
    tests: "testschemas",
    panels: "pannels",
    packages: "packages",
});

const TEST_PROJECTION = { Name: 1, Short_name: 1, isDocumentedTest: 1, tenantId: 1 };
const PANEL_PROJECTION = { name: 1, Short_name: 1, tests: 1, testsId: 1, tenantId: 1 };
const PACKAGE_PROJECTION = { packageName: 1, testIds: 1, pannelIds: 1, testname: 1, pannelname: 1, tenantId: 1 };

const HEX_ID = /^[0-9a-f]{24}$/i;

export const idString = (value) => {
    if (!value) return "";
    if (value._id) return String(value._id);
    return String(value);
};

const normName = (value) => String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase();

const toObjectId = (value) => {
    const hex = idString(value);
    return HEX_ID.test(hex) ? new mongoose.Types.ObjectId(hex) : null;
};

const isDocumentedFlag = (value) => value === true || value === "true";

const asArray = (value) => (Array.isArray(value) ? value : value === null || value === undefined || value === "" ? [] : [value]);

function typeFromHint(hint) {
    const h = String(hint || "").toLowerCase();
    if (h.includes("pannel") || h.includes("panel")) return "panel";
    if (h.includes("package")) return "package";
    if (h.includes("test")) return "test";
    return "";
}

function testInfo(doc, source) {
    return {
        id: idString(doc._id),
        name: String(doc.Name || doc.Short_name || "").trim(),
        short: String(doc.Short_name || "").trim(),
        documented: isDocumentedFlag(doc.isDocumentedTest),
        isWidal: isWidalName(doc.Name, doc.Short_name),
        source,
    };
}

export class CatalogResolver {
    /** db: a mongodb Db (or anything with collection(name).find(filter, opts).toArray()). */
    constructor(db) {
        this.db = db;
        this.byId = new Map(); // id -> { kind, doc }
        this.missingIds = new Set();
        this.tenantNames = new Map(); // tenantId -> { tests, panels, packages } (name -> [doc])
    }

    remember(kind, doc) {
        this.byId.set(idString(doc._id), { kind, doc });
    }

    /** Loads the given ids (and the tests / panels they contain) into the cache. */
    async prefetchIds(ids, depth = 0) {
        const wanted = [];
        for (const raw of ids) {
            const key = idString(raw);
            if (!HEX_ID.test(key) || this.byId.has(key) || this.missingIds.has(key)) continue;
            wanted.push(key);
        }
        const unique = [...new Set(wanted)];
        if (!unique.length) return;

        const children = [];
        for (let i = 0; i < unique.length; i += 1000) {
            const chunk = unique.slice(i, i + 1000);
            const oids = chunk.map(toObjectId).filter(Boolean);
            const [tests, panels, packages] = await Promise.all([
                this.db.collection(CATALOG_COLLECTIONS.tests).find({ _id: { $in: oids } }, { projection: TEST_PROJECTION }).toArray(),
                this.db.collection(CATALOG_COLLECTIONS.panels).find({ _id: { $in: oids } }, { projection: PANEL_PROJECTION }).toArray(),
                this.db.collection(CATALOG_COLLECTIONS.packages).find({ _id: { $in: oids } }, { projection: PACKAGE_PROJECTION }).toArray(),
            ]);
            tests.forEach((doc) => this.remember("test", doc));
            panels.forEach((doc) => {
                this.remember("panel", doc);
                children.push(...asArray(doc.testsId));
            });
            packages.forEach((doc) => {
                this.remember("package", doc);
                children.push(...asArray(doc.testIds), ...asArray(doc.pannelIds));
            });
            chunk.forEach((key) => {
                if (!this.byId.has(key)) this.missingIds.add(key);
            });
        }
        if (children.length && depth < 3) await this.prefetchIds(children, depth + 1);
    }

    /** Name lookup tables for one tenant's catalog (cached for the whole run). */
    async loadTenantNames(tenantId) {
        const key = idString(tenantId);
        if (this.tenantNames.has(key)) return this.tenantNames.get(key);
        const index = { tests: new Map(), panels: new Map(), packages: new Map() };
        const tid = toObjectId(tenantId);
        if (tid) {
            const [tests, panels, packages] = await Promise.all([
                this.db.collection(CATALOG_COLLECTIONS.tests).find({ tenantId: tid }, { projection: TEST_PROJECTION }).toArray(),
                this.db.collection(CATALOG_COLLECTIONS.panels).find({ tenantId: tid }, { projection: PANEL_PROJECTION }).toArray(),
                this.db.collection(CATALOG_COLLECTIONS.packages).find({ tenantId: tid }, { projection: PACKAGE_PROJECTION }).toArray(),
            ]);
            const add = (map, name, doc) => {
                const n = normName(name);
                if (!n) return;
                if (!map.has(n)) map.set(n, []);
                map.get(n).push(doc);
            };
            tests.forEach((doc) => {
                this.remember("test", doc);
                add(index.tests, doc.Name, doc);
                add(index.tests, doc.Short_name, doc);
            });
            panels.forEach((doc) => {
                this.remember("panel", doc);
                add(index.panels, doc.name, doc);
                add(index.panels, doc.Short_name, doc);
            });
            packages.forEach((doc) => {
                this.remember("package", doc);
                add(index.packages, doc.packageName, doc);
            });
            // panels / packages of this tenant may point at tests by id only
            const childIds = [];
            panels.forEach((doc) => childIds.push(...asArray(doc.testsId)));
            packages.forEach((doc) => childIds.push(...asArray(doc.testIds), ...asArray(doc.pannelIds)));
            await this.prefetchIds(childIds);
        }
        this.tenantNames.set(key, index);
        return index;
    }

    /** Every catalog reference of a booking: [{ id, type, name, short }]. */
    static bookingRefs(booking) {
        const refs = [];
        asArray(booking?.selectedItems).forEach((item) => {
            if (!item) return;
            refs.push({
                id: idString(item.itemId),
                type: typeFromHint(item.itemType),
                name: String(item.itemName || "").trim(),
                short: String(item.shortName || "").trim(),
                origin: "selectedItems",
            });
        });
        asArray(booking?.tableData).forEach((row) => {
            if (!row) return;
            const ids = asArray(row.ids).filter((entry) => entry && entry.id);
            const rowName = String(row.testName || "").trim();
            // testName is "A, B, C" built from the same items as ids: pair them
            // when the counts agree, so a deleted item can still be found by name.
            const rowNames = rowName ? rowName.split(",").map((n) => n.trim()).filter(Boolean) : [];
            if (ids.length) {
                ids.forEach((entry, index) => refs.push({
                    id: idString(entry.id),
                    type: typeFromHint(entry.collectionName),
                    name: ids.length === 1 ? rowName : rowNames.length === ids.length ? rowNames[index] : "",
                    short: "",
                    origin: "tableData",
                    rowName,
                }));
            } else if (rowName) {
                refs.push({ id: "", type: "", name: String(row.testName).trim(), short: "", origin: "tableData" });
            }
        });
        return refs;
    }

    /** All ids a set of bookings needs (for prefetchIds). */
    static idsForBookings(bookings) {
        const ids = [];
        bookings.forEach((booking) => CatalogResolver.bookingRefs(booking).forEach((ref) => ref.id && ids.push(ref.id)));
        return ids;
    }

    findByName(tenantIndex, name, kinds = ["tests", "panels", "packages"]) {
        const n = normName(name);
        if (!n || !tenantIndex) return null;
        for (const kind of kinds) {
            const hits = tenantIndex[kind]?.get(n);
            if (hits && hits.length) {
                return { kind: kind === "tests" ? "test" : kind === "panels" ? "panel" : "package", doc: hits[0] };
            }
        }
        return null;
    }

    /**
     * Expands a catalog entry into tests. Members that cannot be found are
     * pushed to `unresolved`.
     */
    expand(entry, tenantIndex, out, unresolved, depth = 0) {
        if (!entry || depth > 4) return;
        const { kind, doc } = entry;
        if (kind === "test") {
            out.set(idString(doc._id), testInfo(doc, "catalog"));
            return;
        }
        if (kind === "panel") {
            this.expandMembers({
                ids: asArray(doc.testsId),
                names: asArray(doc.tests),
                memberKind: "tests",
                owner: doc.name,
                tenantIndex,
                out,
                unresolved,
                depth,
            });
            return;
        }
        if (kind === "package") {
            this.expandMembers({
                ids: asArray(doc.testIds),
                names: asArray(doc.testname),
                memberKind: "tests",
                owner: doc.packageName,
                tenantIndex,
                out,
                unresolved,
                depth,
            });
            this.expandMembers({
                ids: asArray(doc.pannelIds),
                names: asArray(doc.pannelname),
                memberKind: "panels",
                owner: doc.packageName,
                tenantIndex,
                out,
                unresolved,
                depth,
            });
        }
    }

    /**
     * Resolves the members of a panel / package. Ids are authoritative; names
     * only fill in members whose id is missing (or containers without ids).
     * Renamed tests therefore never make a booking "unresolved" as long as
     * their ids still exist.
     */
    expandMembers({ ids, names, memberKind, owner, tenantIndex, out, unresolved, depth }) {
        const wantedKind = memberKind === "tests" ? "test" : "panel";
        const found = [];
        let missing = 0;
        ids.forEach((raw) => {
            const entry = this.byId.get(idString(raw));
            if (entry && entry.kind === wantedKind) found.push(entry);
            else missing += 1;
        });
        found.forEach((entry) => this.expand(entry, tenantIndex, out, unresolved, depth + 1));

        const covered = new Set();
        found.forEach(({ doc }) => {
            [doc.Name, doc.Short_name, doc.name, doc.packageName].forEach((n) => n && covered.add(normName(n)));
        });
        const uncoveredNames = names.map((n) => String(n ?? "").trim()).filter((n) => n && !covered.has(normName(n)));

        // Names are needed when ids are missing, or when the container has no ids at all.
        const namesNeeded = ids.length === 0 ? uncoveredNames.length : missing;
        if (namesNeeded <= 0) return;

        let resolvedByName = 0;
        const stillUnknown = [];
        uncoveredNames.forEach((name) => {
            const hit = this.findByName(tenantIndex, name, [memberKind]);
            if (hit) {
                resolvedByName += 1;
                this.expand(hit, tenantIndex, out, unresolved, depth + 1);
            } else {
                stillUnknown.push(name);
            }
        });

        let gap = namesNeeded - resolvedByName;
        if (gap <= 0) return;
        // A WIDAL test that is missing from the catalog is still a WIDAL test.
        if (memberKind === "tests") {
            stillUnknown.forEach((name) => {
                if (gap > 0 && isWidalName(name)) {
                    out.set(`name:${normName(name)}`, {
                        id: "",
                        name,
                        short: "",
                        documented: false,
                        isWidal: true,
                        source: "name",
                    });
                    gap -= 1;
                }
            });
        }
        if (gap <= 0) return;
        const labels = stillUnknown.filter((name) => !(memberKind === "tests" && isWidalName(name)));
        for (let i = 0; i < gap; i += 1) {
            unresolved.push({
                type: memberKind === "tests" ? "test" : "panel",
                id: "",
                name: labels[i] || `${gap} item(s) of ${owner || "a panel/package"}`,
                via: owner || "",
            });
            if (!labels[i]) break;
        }
    }

    /**
     * Tests of one booking. Call prefetchIds(idsForBookings(...)) and
     * loadTenantNames(booking.tenantId) first.
     * Returns { tests: Map<key, testInfo>, unresolved: [{ type, id, name }] }.
     */
    resolveBooking(booking) {
        const tenantIndex = this.tenantNames.get(idString(booking?.tenantId)) || null;
        const out = new Map();
        const unresolved = [];
        const refs = CatalogResolver.bookingRefs(booking);
        const seenIds = new Set();

        for (const ref of refs) {
            if (ref.id) {
                if (seenIds.has(ref.id)) continue;
                seenIds.add(ref.id);
                const entry = this.byId.get(ref.id);
                if (entry) {
                    this.expand(entry, tenantIndex, out, unresolved);
                    continue;
                }
            }
            // id missing or not in the catalog any more: try the booked name
            const preferred = ref.type === "panel" ? ["panels", "tests", "packages"]
                : ref.type === "package" ? ["packages", "panels", "tests"]
                    : ["tests", "panels", "packages"];
            const names = [ref.name, ref.short].filter(Boolean);
            let hit = null;
            for (const name of names) {
                hit = this.findByName(tenantIndex, name, preferred);
                if (hit) break;
            }
            if (hit) {
                this.expand(hit, tenantIndex, out, unresolved);
                continue;
            }
            // tableData rows without ids: "A, B" style names
            if (!ref.id && ref.name && ref.name.includes(",")) {
                const parts = ref.name.split(",").map((p) => p.trim()).filter(Boolean);
                const unknownParts = [];
                parts.forEach((part) => {
                    const partHit = this.findByName(tenantIndex, part, ["tests", "panels", "packages"]);
                    if (partHit) this.expand(partHit, tenantIndex, out, unresolved);
                    else unknownParts.push(part);
                });
                unknownParts.forEach((part) => {
                    if (isWidalName(part)) {
                        out.set(`name:${normName(part)}`, { id: "", name: part, short: "", documented: false, isWidal: true, source: "name" });
                    } else {
                        unresolved.push({ type: "test", id: "", name: part, via: "" });
                    }
                });
                continue;
            }
            // a single TEST that is gone from the catalog but is named WIDAL is still WIDAL
            const isTestRef = ref.type === "test" || (!ref.type && !ref.id);
            if (isTestRef && isWidalName(ref.name, ref.short)) {
                out.set(`name:${normName(ref.name || ref.short)}`, {
                    id: ref.id,
                    name: ref.name || ref.short,
                    short: ref.short,
                    documented: false,
                    isWidal: true,
                    source: "name",
                });
                continue;
            }
            unresolved.push({ type: ref.type || "item", id: ref.id, name: ref.name || ref.short || ref.rowName || ref.id });
        }
        return { tests: out, unresolved };
    }

    /** Test info for a catalog test id (used for documented result entries). */
    testById(id) {
        const entry = this.byId.get(idString(id));
        return entry && entry.kind === "test" ? testInfo(entry.doc, "result") : null;
    }

    /** Tests matching a report's display names (uniquetestArray). */
    testsByNames(tenantId, names) {
        const tenantIndex = this.tenantNames.get(idString(tenantId));
        const found = [];
        asArray(names).forEach((name) => {
            const hit = this.findByName(tenantIndex, name, ["tests"]);
            if (hit) found.push(testInfo(hit.doc, "report"));
        });
        return found;
    }
}

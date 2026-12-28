/* ==========================================================================
   Radiology: every study of a lab finds its own report template
   --------------------------------------------------------------------------
   Studies are tests, and tests are copied between labs (catalogue
   assignment). Templates are not tests: a copied study used to keep the id of
   a template that belongs to the other lab, which the new lab cannot read, so
   all its reports opened as an empty "Basic report".

   ensureRadiologyTemplates(tenantId) repairs that: for every study whose
   template is not in its own lab it adds the starter template of that study
   (or a copy of the referenced one) to the lab and links it. It only adds
   templates and fixes broken links; a working link and the lab's own
   templates are never touched.
   ========================================================================== */
import { testSchema } from "../../models/newTest.model.js";
import { RadiologyPhrase, RadiologySettings, RadiologyTemplate } from "../../models/radiology.model.js";
import { CATALOG_VERSION, STARTER_PHRASES, STARTER_STUDIES, STARTER_TEMPLATES, getStarterStudy, getStarterTemplate } from "./catalog.js";

/** The starter-catalogue template used when a study matches nothing better. */
export const GENERIC_TEMPLATE_BY_MODALITY = Object.freeze({
    XRAY: "xr-generic",
    USG: "usg-generic",
    CT: "ct-generic",
    MRI: "mri-generic",
    MAMMO: "mammo",
    DEXA: "dexa",
    OTHER: "nm-generic",
});

// Catalogue versions 1 - 2: shared template -> the studies that used it and
// have a template of their own since version 3.
const LEGACY_SHARED = {
    "xr-generic": "xr-ribs xr-sternum xr-babygram xr-skeletal-survey",
    "xr-face": "xr-nasal xr-face xr-mandible xr-tmj xr-mastoid xr-orbit",
    "xr-dental": "xr-opg xr-ceph xr-iopa",
    "xr-lspine": "xr-dlspine xr-sacrum",
    "xr-pelvis": "xr-si xr-hip xr-hips-both xr-hip-frog",
    "xr-joint": "xr-thigh xr-leg xr-ankle xr-foot xr-feet-both xr-heel xr-toes xr-long-leg xr-shoulder xr-shoulder-2v xr-clavicle xr-scapula xr-arm xr-elbow xr-forearm xr-wrist xr-scaphoid xr-hand xr-hands-both xr-fingers",
    "xr-knee": "xr-knee-skyline",
    "xr-barium": "xr-barium-swallow xr-barium-meal xr-bmft xr-barium-enema",
    "xr-mcu-rgu": "xr-mcu xr-rgu",
    "xr-contrast": "xr-fistulogram xr-sialogram xr-tube-cholangiogram xr-dcg xr-loopogram",
    "usg-kub": "usg-kub-pvr",
    "usg-pelvis-male": "usg-trus",
    "usg-breast": "usg-breast-single",
    "usg-soft-tissue": "usg-axilla",
    "usg-msk": "usg-msk-shoulder usg-msk-knee",
    "usg-doppler-generic": "usg-doppler-avf usg-doppler-tcd",
    "ct-brain": "ct-brain-contrast",
    "ct-angio": "ct-brain-angio ct-venography ct-angio-peripheral ct-angio-renal ct-aortogram",
    "ct-generic": "ct-orbit ct-dental ct-whole-body",
    "ct-chest": "ct-chest-contrast",
    "ct-hrct": "ct-ldct",
    "ct-abdomen": "ct-abdomen-plain ct-abdomen-contrast ct-abdomen-triple ct-enterography ct-colonography",
    "ct-spine": "ct-cspine ct-dspine ct-lspine",
    "ct-msk": "ct-pelvis",
    "ct-coronary": "ct-calcium",
    "mri-brain": "mri-brain-contrast mri-brain-epilepsy",
    "mri-angio": "mri-brain-mra mri-brain-mrv",
    "mri-generic": "mri-orbit mri-iam mri-neck mri-mru mri-enterography mri-cardiac mri-whole-body",
    "mri-spine": "mri-cspine mri-dspine mri-lspine",
    "mri-joint": "mri-si mri-hips mri-ankle mri-wrist mri-elbow mri-limb",
    "mammo": "mammo-unilateral",
    "nm-generic": "nm-petct nm-bone nm-thyroid nm-dtpa nm-dmsa nm-hida",
};
const LEGACY_TEMPLATE_BY_STUDY = new Map(
    Object.entries(LEGACY_SHARED).flatMap(([tpl, studies]) => studies.split(" ").map((s) => [s, tpl]))
);

/** True when a catalogue study still points at the shared template of an older catalogue. */
export const isLegacyLink = (studyKey, templateKey) => Boolean(studyKey && templateKey && LEGACY_TEMPLATE_BY_STUDY.get(studyKey) === templateKey);

const idOf = (v) => (v ? String(v) : "");
const isDup = (error) => error?.code === 11000 || (error?.writeErrors || []).some((e) => (e?.code ?? e?.err?.code) === 11000);
const norm = (value) => String(value || "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();

/** Starter study with exactly this name / alias and modality (only when there is a single one). */
export function matchStarterStudy({ name, shortName = "", modality }) {
    const wanted = new Set([norm(name), norm(shortName)].filter((s) => s.length > 2));
    const hit = (byName) => STARTER_STUDIES.filter((s) => s.modality === modality && (byName ? [s.name] : [s.name, s.short, ...(s.aliases || [])]).some((n) => wanted.has(norm(n))));
    for (const list of [hit(true), hit(false)]) if (list.length === 1) return list[0];
    return null;
}

/**
 * Makes sure the lab has these starter templates. Returns Map key -> template
 * id. A template the lab already has (same lineage, or same name) is used as
 * it is, never overwritten.
 */
export async function ensureStarterTemplates(tenantId, keys, { userId = null } = {}) {
    const wanted = [...new Set(keys)].filter((k) => getStarterTemplate(k));
    const out = new Map();
    let added = 0;
    if (!wanted.length) return { ids: out, added };
    const load = async () => {
        const names = wanted.map((k) => getStarterTemplate(k).name);
        const rows = await RadiologyTemplate.find({ tenantId, $or: [{ catalogKey: { $in: wanted } }, { name: { $in: names } }] }).select("_id name catalogKey").sort({ createdAt: 1 }).lean();
        for (const k of wanted) {
            const row = rows.find((t) => t.catalogKey === k) || rows.find((t) => t.name === getStarterTemplate(k).name);
            if (row) out.set(k, row._id);
        }
    };
    await load();
    const missing = wanted.filter((k) => !out.has(k));
    if (missing.length) {
        try {
            const docs = await RadiologyTemplate.insertMany(
                missing.map((k) => ({ ...getStarterTemplate(k), tenantId, catalogKey: k, ...(userId ? { createdBy: userId, updatedBy: userId } : {}) })),
                { ordered: false }
            );
            added = docs.length;
        } catch (error) {
            // another request added the same template at this moment
            if (!isDup(error)) throw error;
            added = Number(error?.insertedDocs?.length || 0);
        }
        await load();
    }
    return { ids: out, added };
}

export async function addStarterPhrases(tenantId, { userId = null } = {}) {
    const used = new Set((await RadiologyPhrase.find({ tenantId }).select("shortcut").lean()).map((x) => x.shortcut).filter(Boolean));
    const rows = STARTER_PHRASES.filter((x) => !used.has(x.shortcut)).map((x) => ({ ...x, tenantId, catalogKey: x.shortcut, ...(userId ? { createdBy: userId } : {}) }));
    if (!rows.length) return 0;
    try {
        return (await RadiologyPhrase.insertMany(rows, { ordered: false })).length;
    } catch (error) {
        if (!isDup(error)) throw error;
        return Number(error?.insertedDocs?.length || 0);
    }
}

/** A copy, for this lab, of a template that was made in the lab the study was copied from. */
async function copyForeignTemplate(tenantId, src) {
    const { _id, tenantId: _t, createdAt, updatedAt, __v, createdBy, updatedBy, ...rest } = src;
    const same = await RadiologyTemplate.findOne({ tenantId, name: src.name }).select("_id modality").lean();
    if (same && same.modality === src.modality) return same._id;
    const name = same ? `${src.name} (${src.modality})` : src.name;
    try {
        return (await RadiologyTemplate.create({ ...rest, name, tenantId }))._id;
    } catch (error) {
        if (!isDup(error)) throw error;
        return (await RadiologyTemplate.findOne({ tenantId, name }).select("_id").lean())?._id || null;
    }
}

const running = new Map(); // one repair per lab at a time in this process

export function ensureRadiologyTemplates(tenantId) {
    const key = idOf(tenantId);
    if (!key) return Promise.resolve({ relinked: 0, templates: 0 });
    if (!running.has(key)) running.set(key, repair(tenantId).finally(() => running.delete(key)));
    return running.get(key);
}

/** Same, for read paths: a failed repair is logged and never blocks the page. */
export const healRadiologyTemplates = (tenantId) =>
    ensureRadiologyTemplates(tenantId).catch((error) => {
        console.warn("[radiology] template repair failed:", error?.message || error);
        return { relinked: 0, templates: 0 };
    });

async function repair(tenantId) {
    const result = { relinked: 0, templates: 0 };
    const [tests, own] = await Promise.all([
        testSchema.find({ tenantId, "radiology.templateId": { $ne: null } }).select("Name Short_name radiology").lean(),
        RadiologyTemplate.find({ tenantId }).select("_id").lean(),
    ]);
    const ownIds = new Set(own.map((t) => idOf(t._id)));
    const broken = tests.filter((t) => t.radiology?.templateId && !ownIds.has(idOf(t.radiology.templateId)));
    if (!broken.length) return result;

    const foreign = new Map(
        (await RadiologyTemplate.find({ _id: { $in: [...new Set(broken.map((t) => idOf(t.radiology.templateId)))] } }).lean()).map((t) => [idOf(t._id), t])
    );
    const starterKeyOf = (t) => {
        const byStudy = getStarterStudy(t.radiology.catalogKey);
        if (byStudy) return byStudy.template;
        const src = foreign.get(idOf(t.radiology.templateId));
        if (src) return src.catalogKey && getStarterTemplate(src.catalogKey) ? src.catalogKey : "";
        return matchStarterStudy({ name: t.Name, shortName: t.Short_name, modality: t.radiology.modality })?.template
            || GENERIC_TEMPLATE_BY_MODALITY[t.radiology.modality] || "";
    };
    const keyByTest = new Map(broken.map((t) => [idOf(t._id), starterKeyOf(t)]));
    const { ids, added } = await ensureStarterTemplates(tenantId, [...keyByTest.values()].filter(Boolean));
    result.templates = added;

    const copies = new Map();
    const ops = [];
    for (const t of broken) {
        const oldId = t.radiology.templateId;
        let newId = ids.get(keyByTest.get(idOf(t._id))) || null;
        if (!newId && foreign.has(idOf(oldId))) {
            if (!copies.has(idOf(oldId))) copies.set(idOf(oldId), await copyForeignTemplate(tenantId, foreign.get(idOf(oldId))));
            newId = copies.get(idOf(oldId));
        }
        if (!newId) continue;
        // the old id in the filter: a link changed meanwhile is left alone
        ops.push({ updateOne: { filter: { _id: t._id, tenantId, "radiology.templateId": oldId }, update: { $set: { "radiology.templateId": newId } } } });
    }
    if (ops.length) result.relinked = (await testSchema.bulkWrite(ops, { ordered: false })).modifiedCount || 0;

    if (!own.length) {
        // a lab that got its studies by copy: phrase library and version too
        if (!(await RadiologyPhrase.exists({ tenantId }))) await addStarterPhrases(tenantId);
        await RadiologySettings.updateOne({ tenantId }, { $set: { catalogVersion: CATALOG_VERSION }, $setOnInsert: { tenantId, catalogInstalledAt: new Date() } }, { upsert: true })
            .catch((error) => { if (!isDup(error)) throw error; });
    }
    console.log(`[radiology] templates repaired for lab ${idOf(tenantId)}: ${result.templates} added, ${result.relinked} studies linked`);
    return result;
}

/**
 * Moves a lab to the current catalogue templates (only on the admin's click):
 *  - studies still on an old shared template get their own template
 *  - starter templates the lab never edited get the current text
 * Templates edited by the lab, and studies the lab linked to another template,
 * stay as they are.
 */
export async function upgradeStarterTemplates(tenantId, { userId = null } = {}) {
    const { ids, added } = await ensureStarterTemplates(tenantId, STARTER_TEMPLATES.map((t) => t.key), { userId });
    const templates = await RadiologyTemplate.find({ tenantId, catalogKey: { $nin: [null, ""] } }).select("_id catalogKey createdAt updatedAt").lean();
    const byId = new Map(templates.map((t) => [idOf(t._id), t]));
    const unedited = (t) => Boolean(t?.createdAt && t.updatedAt && Math.abs(new Date(t.updatedAt) - new Date(t.createdAt)) < 5000);

    const refresh = templates
        .filter((t) => unedited(t) && getStarterTemplate(t.catalogKey))
        .map((t) => {
            const { sections, viewOptions } = getStarterTemplate(t.catalogKey);
            return RadiologyTemplate.updateOne({ _id: t._id, tenantId, updatedAt: t.updatedAt }, { $set: { sections, viewOptions: viewOptions || [] } }, { timestamps: false });
        });
    await Promise.all(refresh);

    const tests = await testSchema.find({ tenantId, "radiology.catalogKey": { $nin: [null, ""] } }).select("radiology").lean();
    const ops = [];
    for (const t of tests) {
        const current = byId.get(idOf(t.radiology?.templateId));
        if (!current || !unedited(current) || !isLegacyLink(t.radiology.catalogKey, current.catalogKey)) continue;
        const next = ids.get(getStarterStudy(t.radiology.catalogKey)?.template);
        if (!next) continue;
        ops.push({ updateOne: { filter: { _id: t._id, tenantId, "radiology.templateId": t.radiology.templateId }, update: { $set: { "radiology.templateId": next } } } });
    }
    const relinked = ops.length ? (await testSchema.bulkWrite(ops, { ordered: false })).modifiedCount || 0 : 0;
    return { added, relinked };
}

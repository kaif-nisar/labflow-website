/* ==========================================================================
   Radiology set-up: starter catalogue, studies, templates, phrases,
   radiologists and lab settings. Every query is scoped to the lab
   (tenantId); routes are in src/routes/radiology.routes.js.
   ========================================================================== */
import crypto from "crypto";
import fs from "fs/promises";
import { testSchema } from "../models/newTest.model.js";
import { categorydb } from "../models/category.model.js";
import { sampleSchema } from "../models/sampletype.model.js";
import { User } from "../models/user.model.js";
import {
    MODALITY_LABELS,
    RADIOLOGY_MODALITIES,
    Radiologist,
    RadiologyPhrase,
    RadiologyReport,
    RadiologySettings,
    RadiologyTemplate,
} from "../models/radiology.model.js";
import { addStarterPhrases, healRadiologyTemplates, upgradeStarterTemplates } from "../utils/radiology/provision.js";
import { CATALOG_VERSION, STARTER_PHRASES, STARTER_STUDIES, STARTER_TEMPLATES } from "../utils/radiology/catalog.js";
import { getNextBookingCodeForScope } from "../utils/bookingCode.js";
import { resolveCategoryForScope } from "../utils/categorySnapshot.js";
import { storeLocalFile } from "../utils/localStorage.js";
import { cleanText } from "../utils/radiology/sanitize.js";
import { cleanAliases } from "../utils/testAliases.js";
import { bool, normalizePhrase, normalizeTemplatePayload, numOrNull } from "../utils/radiology/normalize.js";
import { canSignReports, fail, handler, hasSetupRights, loadRadiologySettings, tenantOf, toObjectId } from "../utils/radiology/access.js";

const SAMPLE_TYPE_BY_MODALITY = { XRAY: "X-Ray", USG: "Ultrasound", CT: "CT Scan", MRI: "MRI", MAMMO: "Mammography", DEXA: "DEXA", OTHER: "Radiology" };
const CATEGORY_BY_MODALITY = SAMPLE_TYPE_BY_MODALITY;

const ownerIdOf = (user) => (user?.role === "staff" ? user?.parentUser?._id || user?.parentUser || user?._id : user?._id);
const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const isDup = (error) => error?.code === 11000;

/* ----------------------------------------------------------- shared bits */

async function ensureCategory(tenantId, name, createdBy) {
    let doc = await categorydb.findOne({ tenantId, category: { $regex: `^${escapeRegex(name)}$`, $options: "i" } }).lean();
    if (!doc) {
        const last = await categorydb.findOne({ tenantId }).sort({ orderId: -1 }).select("orderId").lean();
        doc = (await categorydb.create({
            tenantId,
            category: name,
            orderId: (Number(last?.orderId) || 0) + 1,
            createdBy,
            isBaseCategory: true,
            purchasedFromBaseCategory: false,
            createdByRole: "admin",
        })).toObject();
    }
    return resolveCategoryForScope({ categoryInput: String(doc._id), tenantId, createdBy });
}

async function ensureSampleType(tenantId, name, createdBy) {
    const exists = await sampleSchema.exists({ tenantId, Name: name });
    if (!exists) {
        await sampleSchema.create({ tenantId, Name: name, createdBy, isBaseSample: true, purchasedFromBaseSample: false, createdByRole: "admin" });
    }
}

const priceOf = (value, fallback) => {
    const n = numOrNull(value, { min: 0, max: 1000000 });
    return n === null ? fallback : Math.round(n * 100) / 100;
};

/** Creates one bookable radiology test (same fields as Test Database > Add test). */
async function createStudyTest({ tenantId, ownerId, name, shortName, modality, price, mrp, radiology, categories, aliases = [] }) {
    const categoryName = CATEGORY_BY_MODALITY[modality] || "Radiology";
    if (!categories.has(categoryName)) categories.set(categoryName, await ensureCategory(tenantId, categoryName, ownerId));
    const sampleType = SAMPLE_TYPE_BY_MODALITY[modality] || "Radiology";
    await ensureSampleType(tenantId, sampleType, ownerId);
    const last = await testSchema.findOne({ tenantId }).sort({ order: -1 }).select("order").lean();
    return testSchema.create({
        Name: name,
        Short_name: shortName || "",
        ...(aliases?.length ? { aliases } : {}),
        category: categories.get(categoryName) || categoryName,
        Price: price,
        final_price: mrp ?? price,
        parameters: [],
        sampleType,
        method: "",
        instrument: "",
        interpretation: "",
        hideMethod: true,
        hideInstrument: true,
        hideMethodInstrument: true,
        hideInterpretation: true,
        order: (Number(last?.order) || 0) + 1,
        bookingCode: await getNextBookingCodeForScope({ tenantId }),
        // kept for the documented-report data-retention class (12 months)
        isDocumentedTest: true,
        tat: "Same day",
        createdBy: ownerId,
        originalTestId: null,
        isBaseTest: true,
        purchasedFromBaseTest: false,
        tenantId,
        createdByRole: "admin",
        isActive: true,
        radiology,
    });
}

/* ------------------------------------------------------ starter catalogue */

export const getCatalog = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const [tests, templates, phrases, settings] = await Promise.all([
        testSchema.find({ tenantId }).select("Name radiology.catalogKey").lean(),
        RadiologyTemplate.find({ tenantId }).select("name catalogKey").lean(),
        RadiologyPhrase.find({ tenantId }).select("shortcut").lean(),
        RadiologySettings.findOne({ tenantId }).select("catalogInstalledAt catalogVersion").lean(),
    ]);
    const installedKeys = new Set(tests.map((t) => t.radiology?.catalogKey).filter(Boolean));
    const names = new Set(tests.map((t) => String(t.Name || "").trim().toLowerCase()));
    const templateKeys = new Set(templates.map((t) => t.catalogKey).filter(Boolean));
    const shortcuts = new Set(phrases.map((p) => p.shortcut).filter(Boolean));
    const templateNames = new Map(STARTER_TEMPLATES.map((t) => [t.key, t.name]));
    res.json({
        success: true,
        data: {
            version: CATALOG_VERSION,
            installedAt: settings?.catalogInstalledAt || null,
            studies: STARTER_STUDIES.map((s) => ({
                key: s.key,
                name: s.name,
                shortName: s.short,
                modality: s.modality,
                modalityLabel: MODALITY_LABELS[s.modality],
                views: s.views,
                bodyPart: s.bodyPart,
                aliases: s.aliases || [],
                price: s.price,
                pcpndt: s.pcpndt,
                template: templateNames.get(s.template) || "",
                installed: installedKeys.has(s.key),
                nameTaken: !installedKeys.has(s.key) && names.has(s.name.toLowerCase()),
            })),
            templates: STARTER_TEMPLATES.map((t) => ({ key: t.key, name: t.name, modality: t.modality, installed: templateKeys.has(t.key) })),
            phrases: { total: STARTER_PHRASES.length, installed: STARTER_PHRASES.filter((p) => shortcuts.has(p.shortcut)).length },
        },
    });
});

/**
 * Installs the chosen starter studies (with the price the admin typed), the
 * templates they use and, optionally, the phrase library. Idempotent: what is
 * already there is skipped, never overwritten.
 */
export const installCatalog = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const ownerId = ownerIdOf(req.user);
    const chosen = (Array.isArray(req.body?.studies) ? req.body.studies : []).slice(0, 500);
    const allTemplates = bool(req.body?.allTemplates, false);
    const withPhrases = bool(req.body?.phrases, true);
    const summary = { studies: 0, templates: 0, phrases: 0, skipped: [] };

    const byKey = new Map(STARTER_STUDIES.map((s) => [s.key, s]));
    const picks = chosen
        .map((c) => ({ study: byKey.get(String(c?.key || "")), price: c?.price, mrp: c?.mrp }))
        .filter((p) => p.study);

    // templates first (studies point at them)
    const neededTemplateKeys = new Set(allTemplates ? STARTER_TEMPLATES.map((t) => t.key) : picks.map((p) => p.study.template));
    const templateIdByKey = new Map();
    const existingTemplates = await RadiologyTemplate.find({ tenantId }).select("_id name catalogKey").lean();
    for (const t of existingTemplates) if (t.catalogKey) templateIdByKey.set(t.catalogKey, t._id);
    const existingByName = new Map(existingTemplates.map((t) => [t.name.toLowerCase(), t._id]));
    for (const tpl of STARTER_TEMPLATES) {
        if (!neededTemplateKeys.has(tpl.key) || templateIdByKey.has(tpl.key)) continue;
        if (existingByName.has(tpl.name.toLowerCase())) {
            templateIdByKey.set(tpl.key, existingByName.get(tpl.name.toLowerCase()));
            summary.skipped.push({ key: tpl.key, reason: `A template named "${tpl.name}" already exists; it is used as is.` });
            continue;
        }
        try {
            const doc = await RadiologyTemplate.create({ ...tpl, tenantId, catalogKey: tpl.key, createdBy: req.user._id, updatedBy: req.user._id });
            templateIdByKey.set(tpl.key, doc._id);
            summary.templates += 1;
        } catch (error) {
            if (!isDup(error)) throw error;
            const again = await RadiologyTemplate.findOne({ tenantId, name: tpl.name }).select("_id").lean();
            if (again) templateIdByKey.set(tpl.key, again._id);
        }
    }

    const tests = await testSchema.find({ tenantId }).select("Name radiology.catalogKey").lean();
    const installedKeys = new Set(tests.map((t) => t.radiology?.catalogKey).filter(Boolean));
    const names = new Set(tests.map((t) => String(t.Name || "").trim().toLowerCase()));
    const categories = new Map();
    for (const { study, price, mrp } of picks) {
        if (installedKeys.has(study.key)) continue;
        if (names.has(study.name.toLowerCase())) {
            summary.skipped.push({ key: study.key, reason: `A test named "${study.name}" already exists. Link it from Studies > Link existing test.` });
            continue;
        }
        try {
            const p = priceOf(price, study.price);
            await createStudyTest({
                tenantId,
                ownerId,
                name: study.name,
                shortName: study.short,
                aliases: cleanAliases(study.aliases || [], { name: study.name, shortName: study.short }),
                modality: study.modality,
                price: p,
                mrp: priceOf(mrp, p),
                categories,
                radiology: {
                    modality: study.modality,
                    templateId: templateIdByKey.get(study.template) || null,
                    views: study.views,
                    bodyPart: study.bodyPart,
                    pcpndt: Boolean(study.pcpndt),
                    catalogKey: study.key,
                },
            });
            names.add(study.name.toLowerCase());
            summary.studies += 1;
        } catch (error) {
            if (!isDup(error)) throw error;
            summary.skipped.push({ key: study.key, reason: "Already added." });
        }
    }

    if (withPhrases) summary.phrases = await addStarterPhrases(tenantId, { userId: req.user._id });

    // "every template" also moves the lab to the current catalogue: unedited
    // starter templates and studies on an old shared template (nothing edited)
    if (allTemplates) summary.relinked = (await upgradeStarterTemplates(tenantId, { userId: req.user._id })).relinked;

    // a lab on an older catalogue that only added a study keeps its update offer
    const before = await RadiologySettings.findOne({ tenantId }).select("catalogVersion").lean();
    const upToDate = allTemplates || !Number(before?.catalogVersion);
    await RadiologySettings.updateOne(
        { tenantId },
        { $set: { catalogInstalledAt: new Date(), ...(upToDate ? { catalogVersion: CATALOG_VERSION } : {}), updatedBy: req.user._id }, $setOnInsert: { tenantId } },
        { upsert: true }
    );
    res.json({ success: true, data: summary });
});

/* ------------------------------------------------------------- studies */

const studyView = (t, templateNames = new Map()) => ({
    _id: t._id,
    name: t.Name,
    shortName: t.Short_name || "",
    aliases: Array.isArray(t.aliases) ? t.aliases : [],
    price: t.Price,
    mrp: t.final_price,
    bookingCode: t.bookingCode ?? null,
    isActive: t.isActive !== false,
    modality: t.radiology?.modality || "OTHER",
    templateId: t.radiology?.templateId || null,
    templateName: templateNames.get(String(t.radiology?.templateId || "")) || "",
    views: t.radiology?.views || [],
    bodyPart: t.radiology?.bodyPart || "",
    pcpndt: Boolean(t.radiology?.pcpndt),
    catalogKey: t.radiology?.catalogKey || "",
});

export const listStudies = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    await healRadiologyTemplates(tenantId);
    const [tests, templates] = await Promise.all([
        testSchema.find({ tenantId, radiology: { $exists: true, $ne: null } }).select("Name Short_name aliases Price final_price bookingCode isActive radiology").sort({ Name: 1 }).lean(),
        RadiologyTemplate.find({ tenantId }).select("_id name").lean(),
    ]);
    const names = new Map(templates.map((t) => [String(t._id), t.name]));
    res.json({ success: true, data: tests.map((t) => studyView(t, names)) });
});

/** Tests of the lab that are not radiology studies yet (to link an existing X-ray / USG test). */
export const listLinkableTests = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const q = cleanText(req.query?.q, 60);
    const filter = { tenantId, $or: [{ radiology: { $exists: false } }, { radiology: null }] };
    if (q) filter.Name = { $regex: escapeRegex(q), $options: "i" };
    const tests = await testSchema.find(filter).select("Name Short_name Price sampleType").sort({ Name: 1 }).limit(50).lean();
    res.json({ success: true, data: tests.map((t) => ({ _id: t._id, name: t.Name, shortName: t.Short_name || "", price: t.Price, sampleType: t.sampleType || "" })) });
});

async function radiologyFromBody(tenantId, body, current = {}) {
    const modality = RADIOLOGY_MODALITIES.includes(body?.modality) ? body.modality : current.modality;
    if (!modality) throw fail(400, "Choose the modality.");
    let templateId = current.templateId || null;
    if (body?.templateId !== undefined) {
        templateId = toObjectId(body.templateId);
        if (body.templateId && !templateId) throw fail(400, "Unknown template.");
        if (templateId && !(await RadiologyTemplate.exists({ _id: templateId, tenantId }))) throw fail(400, "Unknown template.");
    }
    return {
        modality,
        templateId,
        views: body?.views !== undefined
            ? (Array.isArray(body.views) ? body.views : String(body.views || "").split(",")).map((v) => cleanText(v, 40)).filter(Boolean).slice(0, 10)
            : current.views || [],
        bodyPart: body?.bodyPart !== undefined ? cleanText(body.bodyPart, 60) : current.bodyPart || "",
        pcpndt: body?.pcpndt !== undefined ? bool(body.pcpndt) : Boolean(current.pcpndt),
        catalogKey: current.catalogKey || "",
    };
}

export const createStudy = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const name = cleanText(req.body?.name, 120);
    if (!name) throw fail(400, "Study name is required.");
    const price = priceOf(req.body?.price, null);
    if (price === null) throw fail(400, "Enter a valid price.");
    if (await testSchema.exists({ tenantId, Name: name })) throw fail(409, "A test with this name already exists.");
    const radiology = await radiologyFromBody(tenantId, req.body);
    try {
        const doc = await createStudyTest({
            tenantId,
            ownerId: ownerIdOf(req.user),
            name,
            shortName: cleanText(req.body?.shortName, 40),
            aliases: cleanAliases(req.body?.aliases, { name, shortName: req.body?.shortName }) || [],
            modality: radiology.modality,
            price,
            mrp: priceOf(req.body?.mrp, price),
            radiology,
            categories: new Map(),
        });
        res.status(201).json({ success: true, data: studyView(doc.toObject()) });
    } catch (error) {
        if (isDup(error)) throw fail(409, "A test with this name already exists.");
        throw error;
    }
});

export const updateStudy = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const id = toObjectId(req.params.testId);
    const test = id ? await testSchema.findOne({ _id: id, tenantId, radiology: { $exists: true, $ne: null } }) : null;
    if (!test) throw fail(404, "Study not found.");
    const body = req.body || {};
    if (body.name !== undefined) {
        const name = cleanText(body.name, 120);
        if (!name) throw fail(400, "Study name is required.");
        if (name !== test.Name && (await testSchema.exists({ tenantId, Name: name, _id: { $ne: test._id } }))) throw fail(409, "A test with this name already exists.");
        test.Name = name;
    }
    if (body.shortName !== undefined) test.Short_name = cleanText(body.shortName, 40);
    if (body.aliases !== undefined) test.aliases = cleanAliases(body.aliases, { name: test.Name, shortName: test.Short_name });
    if (body.price !== undefined) {
        const price = priceOf(body.price, null);
        if (price === null) throw fail(400, "Enter a valid price.");
        test.Price = price;
        if (body.mrp === undefined && Number(test.final_price) < price) test.final_price = price;
    }
    if (body.mrp !== undefined) {
        const mrp = priceOf(body.mrp, null);
        if (mrp === null) throw fail(400, "Enter a valid MRP.");
        test.final_price = mrp;
    }
    if (body.isActive !== undefined) test.isActive = bool(body.isActive, true);
    test.radiology = await radiologyFromBody(tenantId, body, test.radiology?.toObject?.() || test.radiology || {});
    await test.save();
    res.json({ success: true, data: studyView(test.toObject()) });
});

/** Turns an existing test (e.g. an X-ray already in the Test Database) into a radiology study. */
export const linkStudy = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const id = toObjectId(req.body?.testId);
    const test = id ? await testSchema.findOne({ _id: id, tenantId }) : null;
    if (!test) throw fail(404, "Test not found.");
    if (test.radiology?.modality) throw fail(409, "This test is already a radiology study.");
    test.radiology = await radiologyFromBody(tenantId, req.body);
    if (req.body?.aliases !== undefined) test.aliases = cleanAliases(req.body.aliases, { name: test.Name, shortName: test.Short_name });
    if (test.isActive === undefined || test.isActive === null) test.isActive = true;
    await test.save();
    res.json({ success: true, data: studyView(test.toObject()) });
});

/* ----------------------------------------------------------- templates */

const templateSummary = (t) => ({
    _id: t._id,
    name: t.name,
    code: t.code,
    modality: t.modality,
    description: t.description,
    pcpndt: t.pcpndt,
    formFRequired: t.formFRequired,
    laterality: t.laterality,
    isActive: t.isActive !== false,
    order: t.order,
    sectionCount: (t.sections || []).length,
    catalogKey: t.catalogKey || "",
    updatedAt: t.updatedAt,
});

export const listTemplates = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    await healRadiologyTemplates(tenantId);
    const filter = { tenantId };
    if (RADIOLOGY_MODALITIES.includes(req.query?.modality)) filter.modality = req.query.modality;
    if (!bool(req.query?.all, false)) filter.isActive = { $ne: false };
    const rows = await RadiologyTemplate.find(filter).sort({ modality: 1, order: 1, name: 1 }).lean();
    const full = bool(req.query?.full, false);
    res.json({ success: true, data: full ? rows : rows.map(templateSummary) });
});

export const getTemplate = handler(async (req, res) => {
    const id = toObjectId(req.params.id);
    const doc = id ? await RadiologyTemplate.findOne({ _id: id, tenantId: tenantOf(req) }).lean() : null;
    if (!doc) throw fail(404, "Template not found.");
    res.json({ success: true, data: doc });
});

export const createTemplate = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const payload = normalizeTemplatePayload(req.body);
    const last = await RadiologyTemplate.findOne({ tenantId, modality: payload.modality }).sort({ order: -1 }).select("order").lean();
    try {
        const doc = await RadiologyTemplate.create({ ...payload, tenantId, order: (Number(last?.order) || 0) + 1, createdBy: req.user._id, updatedBy: req.user._id });
        res.status(201).json({ success: true, data: doc.toObject() });
    } catch (error) {
        if (isDup(error)) throw fail(409, "A template with this name already exists.");
        throw error;
    }
});

export const updateTemplate = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const id = toObjectId(req.params.id);
    const payload = normalizeTemplatePayload(req.body);
    try {
        const doc = await RadiologyTemplate.findOneAndUpdate(
            { _id: id, tenantId },
            { $set: { ...payload, updatedBy: req.user._id } },
            { new: true, runValidators: true }
        ).lean();
        if (!doc) throw fail(404, "Template not found.");
        // reports keep the copy of the template they were started with
        res.json({ success: true, data: doc });
    } catch (error) {
        if (isDup(error)) throw fail(409, "A template with this name already exists.");
        throw error;
    }
});

export const cloneTemplate = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const id = toObjectId(req.params.id);
    const src = id ? await RadiologyTemplate.findOne({ _id: id, tenantId }).lean() : null;
    if (!src) throw fail(404, "Template not found.");
    let name = cleanText(req.body?.name, 120) || `${src.name} (copy)`;
    for (let i = 2; await RadiologyTemplate.exists({ tenantId, name }); i += 1) name = `${src.name} (copy ${i})`;
    const { _id, createdAt, updatedAt, __v, catalogKey, ...rest } = src;
    const doc = await RadiologyTemplate.create({ ...rest, name, catalogKey: "", order: (Number(src.order) || 0) + 0.5, createdBy: req.user._id, updatedBy: req.user._id });
    res.status(201).json({ success: true, data: doc.toObject() });
});

export const reorderTemplates = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(toObjectId).filter(Boolean).slice(0, 500);
    await Promise.all(ids.map((id, i) => RadiologyTemplate.updateOne({ _id: id, tenantId }, { $set: { order: i + 1 } })));
    res.json({ success: true });
});

export const deleteTemplate = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const id = toObjectId(req.params.id);
    if (!id || !(await RadiologyTemplate.exists({ _id: id, tenantId }))) throw fail(404, "Template not found.");
    const users = await testSchema.find({ tenantId, "radiology.templateId": id }).select("Name").limit(20).lean();
    if (users.length) {
        throw fail(409, `This template is the default of: ${users.map((u) => u.Name).join(", ")}. Choose another template for them first, or switch this one off.`);
    }
    await RadiologyTemplate.deleteOne({ _id: id, tenantId });
    // reports started from it keep their own copy of the sections
    res.json({ success: true });
});

/* ------------------------------------------------------------- phrases */

export const listPhrases = handler(async (req, res) => {
    const filter = { tenantId: tenantOf(req) };
    if (!bool(req.query?.all, false)) filter.isActive = { $ne: false };
    const rows = await RadiologyPhrase.find(filter).sort({ modality: 1, tag: 1, order: 1, title: 1 }).lean();
    res.json({ success: true, data: rows });
});

export const createPhrase = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const payload = normalizePhrase(req.body);
    try {
        const doc = await RadiologyPhrase.create({ ...payload, tenantId, createdBy: req.user._id });
        res.status(201).json({ success: true, data: doc.toObject() });
    } catch (error) {
        if (isDup(error)) throw fail(409, `The shortcut ;${payload.shortcut} is already used by another phrase.`);
        throw error;
    }
});

export const updatePhrase = handler(async (req, res) => {
    const payload = normalizePhrase(req.body);
    try {
        const doc = await RadiologyPhrase.findOneAndUpdate({ _id: toObjectId(req.params.id), tenantId: tenantOf(req) }, { $set: payload }, { new: true }).lean();
        if (!doc) throw fail(404, "Phrase not found.");
        res.json({ success: true, data: doc });
    } catch (error) {
        if (isDup(error)) throw fail(409, `The shortcut ;${payload.shortcut} is already used by another phrase.`);
        throw error;
    }
});

export const deletePhrase = handler(async (req, res) => {
    const out = await RadiologyPhrase.deleteOne({ _id: toObjectId(req.params.id), tenantId: tenantOf(req) });
    if (!out.deletedCount) throw fail(404, "Phrase not found.");
    res.json({ success: true });
});

/* ---------------------------------------------------------- radiologists */

async function radiologistPayload(tenantId, body) {
    const name = cleanText(body?.name, 120);
    if (!name) throw fail(400, "Doctor's name is required.");
    let userId = null;
    if (body?.userId) {
        userId = toObjectId(body.userId);
        const user = userId ? await User.findOne({ _id: userId, tenantId }).select("_id role parentRole").lean() : null;
        const labLogin = user && (user.role === "admin" || (user.role === "staff" && (!user.parentRole || user.parentRole === "admin")));
        if (!labLogin) throw fail(400, "The linked login must be the admin or a staff account of this lab.");
    }
    return {
        name,
        qualification: cleanText(body?.qualification, 160),
        designation: cleanText(body?.designation, 80) || "Consultant Radiologist",
        regNo: cleanText(body?.regNo, 60),
        userId,
        isDefault: bool(body?.isDefault, false),
        isActive: bool(body?.isActive, true),
        order: Math.round(numOrNull(body?.order, { min: 0, max: 10000 }) ?? 0),
    };
}

export const listRadiologists = handler(async (req, res) => {
    const filter = { tenantId: tenantOf(req) };
    if (!bool(req.query?.all, false)) filter.isActive = { $ne: false };
    const rows = await Radiologist.find(filter).sort({ order: 1, name: 1 }).lean();
    res.json({ success: true, data: rows });
});

/** Admin + staff logins of the lab (to link a radiologist to the account they sign in with). */
export const listLabLogins = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const users = await User.find({ tenantId, role: { $in: ["admin", "staff"] } }).select("_id fullName username role parentRole").limit(300).lean();
    res.json({
        success: true,
        data: users
            .filter((u) => u.role === "admin" || !u.parentRole || u.parentRole === "admin")
            .map((u) => ({ _id: u._id, name: u.fullName || u.username || "", username: u.username || "", role: u.role })),
    });
});

export const createRadiologist = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const payload = await radiologistPayload(tenantId, req.body);
    if (payload.isDefault) await Radiologist.updateMany({ tenantId }, { $set: { isDefault: false } });
    const doc = await Radiologist.create({ ...payload, tenantId });
    res.status(201).json({ success: true, data: doc.toObject() });
});

export const updateRadiologist = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const id = toObjectId(req.params.id);
    const payload = await radiologistPayload(tenantId, req.body);
    if (payload.isDefault) await Radiologist.updateMany({ tenantId, _id: { $ne: id } }, { $set: { isDefault: false } });
    const doc = await Radiologist.findOneAndUpdate({ _id: id, tenantId }, { $set: payload }, { new: true }).lean();
    if (!doc) throw fail(404, "Radiologist not found.");
    res.json({ success: true, data: doc });
});

const SIGNATURE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

export const uploadRadiologistSignature = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const file = req.file || req.files?.signature?.[0];
    const id = toObjectId(req.params.id);
    try {
        const doc = id ? await Radiologist.findOne({ _id: id, tenantId }) : null;
        if (!doc) throw fail(404, "Radiologist not found.");
        if (!file) throw fail(400, "Choose a signature image.");
        if (!SIGNATURE_TYPES.has(file.mimetype)) throw fail(400, "Signature must be a PNG, JPG or WEBP image.");
        if (file.size > 1024 * 1024) throw fail(400, "Signature image must be under 1 MB.");
        const ext = file.mimetype === "image/png" ? ".png" : file.mimetype === "image/webp" ? ".webp" : ".jpg";
        const stored = await storeLocalFile(file.path, { category: "signatures", fileName: `radiologist-${crypto.randomUUID()}${ext}` });
        doc.signatureUrl = stored.secure_url || stored.url;
        await doc.save();
        res.json({ success: true, data: doc.toObject() });
    } finally {
        if (file?.path) await fs.unlink(file.path).catch(() => {});
    }
});

/* -------------------------------------------------------------- settings */

export const getSettings = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const settings = await loadRadiologySettings(tenantId);
    res.json({ success: true, data: { ...settings, canSign: await canSignReports(req.user, tenantId) } });
});

export const updateSettings = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    const b = req.body || {};
    const set = {};
    const text = (key, max) => {
        if (b[key] !== undefined) set[key] = cleanText(b[key], max);
    };
    text("disclaimer", 600);
    text("pcpndtDeclaration", 300);
    text("pcpndtNotice", 300);
    text("pcpndtRegNo", 60);
    text("centreName", 120);
    text("centreAddress", 300);
    text("impressionLabel", 40);
    if (b.pcpndtDeclaration !== undefined && !set.pcpndtDeclaration) throw fail(400, "The PC&PNDT declaration cannot be empty.");
    if (b.fontSize !== undefined) set.fontSize = Math.round(numOrNull(b.fontSize, { min: 9, max: 16 }) ?? 12);
    if (b.imagesPerPage !== undefined) {
        const n = Number(b.imagesPerPage);
        if (![1, 2, 4, 6].includes(n)) throw fail(400, "Images per page must be 1, 2, 4 or 6.");
        set.imagesPerPage = n;
    }
    for (const key of ["showImagesInPrint", "imagesOnNewPage", "showMeasurementReference", "showAmendedNote", "prefillNormal"]) {
        if (b[key] !== undefined) set[key] = bool(b[key]);
    }
    if (b.reportTheme !== undefined) {
        if (!["blue", "teal", "green", "maroon", "gray"].includes(b.reportTheme)) throw fail(400, "Unknown report colour.");
        set.reportTheme = b.reportTheme;
    }
    if (b.pcpndtScope !== undefined) set.pcpndtScope = b.pcpndtScope === "all-usg" ? "all-usg" : "flagged";
    if (b.defaultRadiologistId !== undefined) {
        const rid = toObjectId(b.defaultRadiologistId);
        if (b.defaultRadiologistId && !(rid && (await Radiologist.exists({ _id: rid, tenantId })))) throw fail(400, "Unknown radiologist.");
        set.defaultRadiologistId = rid;
    }
    set.updatedBy = req.user._id;
    await RadiologySettings.updateOne({ tenantId }, { $set: set, $setOnInsert: { tenantId } }, { upsert: true, runValidators: true });
    res.json({ success: true, data: await loadRadiologySettings(tenantId) });
});

/* ------------------------------------------------------------- overview */

export const getOverview = handler(async (req, res) => {
    const tenantId = tenantOf(req);
    await healRadiologyTemplates(tenantId);
    const [studies, templates, phrases, radiologists, drafts, settings, installedKeys, templateKeys] = await Promise.all([
        testSchema.countDocuments({ tenantId, radiology: { $exists: true, $ne: null } }),
        RadiologyTemplate.countDocuments({ tenantId }),
        RadiologyPhrase.countDocuments({ tenantId }),
        Radiologist.countDocuments({ tenantId, isActive: { $ne: false } }),
        RadiologyReport.countDocuments({ tenantId, status: "draft" }),
        RadiologySettings.findOne({ tenantId }).select("catalogVersion").lean(),
        testSchema.distinct("radiology.catalogKey", { tenantId, "radiology.catalogKey": { $nin: [null, ""] } }),
        RadiologyTemplate.distinct("catalogKey", { tenantId, catalogKey: { $nin: [null, ""] } }),
    ]);
    // A lab that set up an older starter catalogue is told once that more
    // ready-made studies (CT, MRI, Mammography, DEXA...) can be added.
    const keys = new Set(installedKeys);
    const catalogUpdate = studies > 0 && Number(settings?.catalogVersion || 0) < CATALOG_VERSION
        ? { version: CATALOG_VERSION, newStudies: STARTER_STUDIES.filter((s) => !keys.has(s.key)).length, newTemplates: STARTER_TEMPLATES.filter((t) => !templateKeys.includes(t.key)).length }
        : null;
    res.json({ success: true, data: { studies, templates, phrases, radiologists, drafts, catalogUpdate, canSign: await canSignReports(req.user, tenantId), canManage: hasSetupRights(req.user) } });
});

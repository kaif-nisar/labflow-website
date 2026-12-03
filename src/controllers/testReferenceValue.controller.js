import mongoose from "mongoose";
import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { ApiError } from "../utils/apiError.js";
import { TestReferenceValue, TextValueLibrarySeed } from "../models/testReferenceValue.model.js";
import {
  DEFAULT_TEXT_VALUES_VERSION,
  DEFAULT_TEXT_VALUE_GROUPS,
  getDefaultTextValues,
} from "../utils/defaultTextReferenceValues.js";

const VALUE_NAME_MAX = 120;
const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const resolveTenantId = (user) => {
  if (!user) return null;
  // Staff should act on behalf of their parent admin
  if (user.role === "staff" && user.parentUser) return user.parentUser;
  // Admins carry tenantId._id; fallback to own _id
  if (user.tenantId && user.tenantId._id) return user.tenantId._id;
  return user._id || null;
};

/**
 * Adds the built-in qualitative value library to a lab once per library
 * version. Existing values with the same name (any case) keep the lab's own
 * abnormal flag and only receive group / order; values the lab deleted after a
 * seed are not brought back until the library version changes.
 */
const ensureDefaultTextValues = async (tenantId, userId) => {
  const seed = await TextValueLibrarySeed.findOne({ tenantId }).lean();
  const seededVersion = Number(seed?.version) || 0;
  if (seededVersion >= DEFAULT_TEXT_VALUES_VERSION) return;

  const defaults = getDefaultTextValues();
  const existing = await TestReferenceValue.find({ tenantId }).select("_id valueName group sortOrder isSystem").lean();
  const existingByName = new Map(existing.map((doc) => [String(doc.valueName || "").trim().toLowerCase(), doc]));

  const inserts = [];
  const updates = [];
  defaults.forEach((item) => {
    const match = existingByName.get(item.valueName.toLowerCase());
    if (!match) {
      // Only values introduced after this lab's last seed; anything the lab
      // deleted from an earlier version stays deleted.
      if (item.since <= seededVersion) return;
      inserts.push({
        tenantId,
        valueName: item.valueName,
        isAbnormal: item.isAbnormal,
        group: item.group,
        sortOrder: item.sortOrder,
        isSystem: true,
        createdBy: userId || null,
      });
      return;
    }
    // Fill in missing group / order; never override a group the lab chose on the
    // Result Values page or the lab's abnormal flag.
    const nextGroup = match.group || item.group;
    if (match.group !== nextGroup || match.sortOrder !== item.sortOrder) {
      updates.push({
        updateOne: {
          filter: { _id: match._id, tenantId },
          update: { $set: { group: nextGroup, sortOrder: item.sortOrder } },
        },
      });
    }
  });

  if (inserts.length) {
    try {
      await TestReferenceValue.insertMany(inserts, { ordered: false });
    } catch (error) {
      // A parallel request may have inserted some rows first; duplicates are fine.
      if (error?.code !== 11000 && !Array.isArray(error?.writeErrors)) throw error;
    }
  }
  if (updates.length) {
    await TestReferenceValue.bulkWrite(updates, { ordered: false });
  }

  await TextValueLibrarySeed.updateOne(
    { tenantId },
    { $set: { version: DEFAULT_TEXT_VALUES_VERSION } },
    { upsert: true }
  );
};

const listReferenceValues = asyncHandler(async (req, res) => {
  const tenantId = resolveTenantId(req.user);

  if (!tenantId) {
    throw new ApiError(400, "tenant information is required");
  }

  try {
    await ensureDefaultTextValues(tenantId, req.user?._id);
  } catch (error) {
    // Never block the list on seeding problems; the lab's own values still load.
    console.error("[TestReferenceValue] default library seed failed:", error?.message || error);
  }

  const values = await TestReferenceValue.find({ tenantId }).sort({ sortOrder: 1, createdAt: 1 });

  return res.status(200).json(new ApiResponse(200, values, "Reference values fetched"));
});

const createReferenceValue = asyncHandler(async (req, res) => {
  const { testId = null, parameterId = null, valueName, isAbnormal = false, group } = req.body;
  const tenantId = resolveTenantId(req.user);

  if (!valueName || !String(valueName).trim()) {
    throw new ApiError(400, "valueName is required");
  }

  const trimmedName = String(valueName).replace(/\s+/g, " ").trim();
  if (trimmedName.length > VALUE_NAME_MAX) {
    throw new ApiError(400, `valueName must be at most ${VALUE_NAME_MAX} characters`);
  }

  // Re-adding an existing library value in different case updates that value.
  const caseInsensitiveMatch = await TestReferenceValue.findOne({
    tenantId,
    valueName: { $regex: `^${trimmedName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, $options: "i" },
  }).select("valueName").lean();
  const storedName = caseInsensitiveMatch?.valueName || trimmedName;
  const groupUpdate = typeof group === "string" && group.trim() ? { group: group.trim() } : {};

  const record = await TestReferenceValue.findOneAndUpdate(
    {
      tenantId,
      valueName: storedName,
    },
    {
      $set: {
        testId,
        parameterId,
        isAbnormal: Boolean(isAbnormal),
        updatedBy: req.user?._id || null,
        ...groupUpdate,
      },
      $setOnInsert: {
        createdBy: req.user?._id || null,
      },
    },
    {
      new: true,
      upsert: true,
    }
  );

  return res
    .status(201)
    .json(new ApiResponse(201, record, "Reference value saved successfully"));
});

const updateReferenceValue = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { valueName, isAbnormal } = req.body;
  const tenantId = resolveTenantId(req.user);

  if (!id) {
    throw new ApiError(400, "id is required");
  }

  if (!mongoose.isValidObjectId(String(id))) {
    throw new ApiError(400, "Invalid value id");
  }

  const update = {
    updatedBy: req.user?._id || null,
  };

  if (typeof valueName === "string") {
    const trimmedName = valueName.replace(/\s+/g, " ").trim();
    if (!trimmedName) {
      throw new ApiError(400, "valueName cannot be empty");
    }
    if (trimmedName.length > VALUE_NAME_MAX) {
      throw new ApiError(400, `valueName must be at most ${VALUE_NAME_MAX} characters`);
    }
    const duplicate = await TestReferenceValue.exists({
      tenantId,
      _id: { $ne: id },
      valueName: { $regex: `^${escapeRegex(trimmedName)}$`, $options: "i" },
    });
    if (duplicate) {
      throw new ApiError(409, `"${trimmedName}" already exists in the value list`);
    }
    update.valueName = trimmedName;
  }

  if (typeof isAbnormal === "boolean") {
    update.isAbnormal = isAbnormal;
  }

  if (typeof req.body?.group === "string") {
    update.group = req.body.group.replace(/\s+/g, " ").trim().slice(0, 60);
  }

  let record;
  try {
    record = await TestReferenceValue.findOneAndUpdate(
      { _id: id, tenantId },
      { $set: update },
      { new: true }
    );
  } catch (error) {
    if (error?.code === 11000) {
      throw new ApiError(409, "A value with this name already exists");
    }
    throw error;
  }

  if (!record) {
    throw new ApiError(404, "Reference value not found");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, record, "Reference value updated"));
});

/**
 * Bulk changes from the Result Values page.
 * body: { ids: [...], action: "normal" | "abnormal" | "group" | "delete", group? }
 */
const bulkUpdateReferenceValues = asyncHandler(async (req, res) => {
  const { ids, action, group } = req.body || {};
  const tenantId = resolveTenantId(req.user);

  const cleanIds = [...new Set((Array.isArray(ids) ? ids : []).map(String))]
    .filter((id) => mongoose.isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));
  if (!cleanIds.length) {
    throw new ApiError(400, "Select at least one value");
  }
  if (cleanIds.length > 2000) {
    throw new ApiError(400, "Too many values in one request");
  }

  const filter = { tenantId, _id: { $in: cleanIds } };
  let affected = 0;

  if (action === "delete") {
    const result = await TestReferenceValue.deleteMany(filter);
    affected = result?.deletedCount || 0;
  } else if (action === "normal" || action === "abnormal") {
    const result = await TestReferenceValue.updateMany(filter, {
      $set: { isAbnormal: action === "abnormal", updatedBy: req.user?._id || null },
    });
    affected = result?.modifiedCount || 0;
  } else if (action === "group") {
    const nextGroup = String(group ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
    const result = await TestReferenceValue.updateMany(filter, {
      $set: { group: nextGroup, updatedBy: req.user?._id || null },
    });
    affected = result?.modifiedCount || 0;
  } else {
    throw new ApiError(400, "action must be normal, abnormal, group or delete");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, { affected }, "Values updated"));
});

/** Re-adds any built-in library value the lab no longer has (flags as shipped). */
const restoreDefaultReferenceValues = asyncHandler(async (req, res) => {
  const tenantId = resolveTenantId(req.user);
  if (!tenantId) {
    throw new ApiError(400, "tenant information is required");
  }

  const existing = await TestReferenceValue.find({ tenantId }).select("valueName").lean();
  const names = new Set(existing.map((doc) => String(doc.valueName || "").trim().toLowerCase()));
  const missing = getDefaultTextValues()
    .filter((item) => !names.has(item.valueName.toLowerCase()))
    .map((item) => ({
      tenantId,
      valueName: item.valueName,
      isAbnormal: item.isAbnormal,
      group: item.group,
      sortOrder: item.sortOrder,
      isSystem: true,
      createdBy: req.user?._id || null,
    }));

  let restored = 0;
  if (missing.length) {
    try {
      const inserted = await TestReferenceValue.insertMany(missing, { ordered: false });
      restored = inserted.length;
    } catch (error) {
      if (error?.code !== 11000 && !Array.isArray(error?.writeErrors)) throw error;
      restored = error?.insertedDocs?.length ?? error?.result?.insertedCount ?? 0;
    }
  }

  await TextValueLibrarySeed.updateOne(
    { tenantId },
    { $set: { version: DEFAULT_TEXT_VALUES_VERSION } },
    { upsert: true }
  );

  return res
    .status(200)
    .json(new ApiResponse(200, { restored }, restored ? `${restored} built-in value(s) restored` : "All built-in values are already present"));
});

/** Group names of the built-in library, in display order. */
const listReferenceValueGroups = asyncHandler(async (_req, res) => {
  return res
    .status(200)
    .json(new ApiResponse(200, DEFAULT_TEXT_VALUE_GROUPS.map((g) => g.group), "Groups fetched"));
});

/**
 * Copies one lab's Result Values library into another lab (SuperAdmin
 * "Admin Assignment" page).
 *   - values the target is missing are added;
 *   - overwrite: values the target already has (same name, any case) take the
 *     source's name casing, Normal/Abnormal flag, group and order;
 *   - values that exist only in the target are never removed.
 * Returns { added, updated, unchanged, total }.
 */
const copyResultValuesToTenant = async ({
  sourceScopeId,
  sourceUserId = null,
  targetScopeId,
  createdBy = null,
  overwrite = false,
}) => {
  const empty = { added: 0, updated: 0, unchanged: 0, total: 0 };
  if (!sourceScopeId || !targetScopeId || String(sourceScopeId) === String(targetScopeId)) return empty;

  // A source lab that never opened Result Values has not received the built-in library yet.
  try {
    await ensureDefaultTextValues(sourceScopeId, sourceUserId);
  } catch (error) {
    console.error("[TestReferenceValue] source seed before copy failed:", error?.message || error);
  }

  const [sourceValues, targetValues] = await Promise.all([
    TestReferenceValue.find({ tenantId: sourceScopeId }).sort({ sortOrder: 1, createdAt: 1 }).lean(),
    TestReferenceValue.find({ tenantId: targetScopeId }).lean(),
  ]);
  const keyOf = (name) => String(name || "").replace(/\s+/g, " ").trim().toLowerCase();
  const targetByName = new Map(targetValues.map((value) => [keyOf(value.valueName), value]));

  const inserts = [];
  const updates = [];
  let unchanged = 0;
  const seen = new Set();

  for (const value of sourceValues) {
    const valueName = String(value.valueName || "").replace(/\s+/g, " ").trim().slice(0, VALUE_NAME_MAX);
    const key = keyOf(valueName);
    if (!key || seen.has(key)) continue;
    seen.add(key);

    const fields = {
      isAbnormal: Boolean(value.isAbnormal),
      group: String(value.group || "").trim(),
      sortOrder: Number.isFinite(Number(value.sortOrder)) && value.sortOrder !== null ? Number(value.sortOrder) : null,
      isSystem: Boolean(value.isSystem),
    };
    const existing = targetByName.get(key);

    if (!existing) {
      inserts.push({
        tenantId: targetScopeId,
        valueName,
        ...fields,
        // per-test links point at the source lab's tests; values are lab-wide now
        testId: null,
        parameterId: null,
        createdBy,
        updatedBy: createdBy,
      });
      continue;
    }
    if (!overwrite) {
      unchanged += 1;
      continue;
    }

    const set = {};
    if (existing.valueName !== valueName) set.valueName = valueName; // case / spacing only
    if (Boolean(existing.isAbnormal) !== fields.isAbnormal) set.isAbnormal = fields.isAbnormal;
    if (String(existing.group || "") !== fields.group) set.group = fields.group;
    if ((existing.sortOrder ?? null) !== fields.sortOrder) set.sortOrder = fields.sortOrder;
    if (Boolean(existing.isSystem) !== fields.isSystem) set.isSystem = fields.isSystem;
    if (!Object.keys(set).length) {
      unchanged += 1;
      continue;
    }
    updates.push({
      updateOne: {
        filter: { _id: existing._id, tenantId: targetScopeId },
        update: { $set: { ...set, updatedBy: createdBy } },
      },
    });
  }

  let added = 0;
  if (inserts.length) {
    try {
      added = (await TestReferenceValue.insertMany(inserts, { ordered: false })).length;
    } catch (error) {
      if (error?.code !== 11000 && !Array.isArray(error?.writeErrors)) throw error;
      added = error?.insertedDocs?.length ?? error?.result?.insertedCount ?? 0;
    }
  }

  let updated = 0;
  if (updates.length) {
    try {
      const result = await TestReferenceValue.bulkWrite(updates, { ordered: false });
      updated = result?.modifiedCount ?? updates.length;
    } catch (error) {
      if (error?.code !== 11000 && !error?.writeErrors) throw error;
      updated = error?.result?.modifiedCount ?? error?.result?.nModified ?? 0;
    }
  }

  // The target now follows the source's library: its own first-visit seed must
  // not re-add built-in values the source lab deliberately deleted.
  await TextValueLibrarySeed.updateOne(
    { tenantId: targetScopeId },
    { $max: { version: DEFAULT_TEXT_VALUES_VERSION } },
    { upsert: true }
  );

  return { added, updated, unchanged, total: seen.size };
};

const deleteReferenceValue = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const tenantId = resolveTenantId(req.user);

  if (!id || !mongoose.isValidObjectId(String(id))) {
    throw new ApiError(400, "Valid id is required");
  }

  const deleted = await TestReferenceValue.findOneAndDelete({
    _id: id,
    tenantId,
  });

  if (!deleted) {
    throw new ApiError(404, "Reference value not found");
  }

  return res
    .status(200)
    .json(new ApiResponse(200, deleted, "Reference value deleted"));
});

export {
  listReferenceValues,
  createReferenceValue,
  updateReferenceValue,
  deleteReferenceValue,
  bulkUpdateReferenceValues,
  restoreDefaultReferenceValues,
  listReferenceValueGroups,
  // Shared with the AI Copilot so it works on exactly the same lab list.
  resolveTenantId,
  ensureDefaultTextValues,
  VALUE_NAME_MAX,
  // Used by the SuperAdmin catalog assignment (addtest.controller).
  copyResultValuesToTenant,
};

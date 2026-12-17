import { asyncHandler } from "../utils/asyncHandler.js";
import { testSchema } from "../models/newTest.model.js";
import { addPannel } from "../models/AddPannel.model.js";
import { Package } from "../models/addPackage.model.js";
import { Ledger } from "../models/ledger.model.js";
import { User } from "../models/user.model.js";
import { Types } from "mongoose";
import mongoose from "mongoose";
import { hydrateLiveCatalogSampleTypes } from "../utils/bookingPackageResolver.js";
import { ApiError } from "../utils/apiError.js";
import { NETWORK_ROLES, idOf, loadManagedUser, resolvePrincipal, toObjectId } from "../utils/franchiseHierarchy.js";

// ---------------------------------------------------------------------------
// Price assignment rules (Assign Price, Rate List, Bulk Pricing)
// ---------------------------------------------------------------------------
// - the lab prices any franchise account of the lab;
// - a franchise account prices only the accounts it created, and only items
//   assigned to itself, never below its own price: below it, the booking
//   commission chain would pay the network more than the child paid and the
//   lab would carry the loss;
// - the item's MRP (final_price) is the lab's: only the lab side changes it;
// - "assigned by" is always the signed-in account (staff: their parent).
const CATALOG_MODELS = [
  { type: "test", model: testSchema, label: "Test" },
  { type: "panel", model: addPannel, label: "Panel" },
  { type: "package", model: Package, label: "Package" },
];
const MAX_ITEM_PRICE = 10000000;

function createPriceGuard(req) {
  const principal = resolvePrincipal(req.user);
  const targetCache = new Map();
  return {
    principal,
    async checkTarget(franchiseeId) {
      const key = idOf(franchiseeId);
      if (!targetCache.has(key)) {
        targetCache.set(key, (async () => {
          const target = await loadManagedUser(principal, key, { projection: "_id createdBy role fullName" });
          if (!principal.isLabSide && idOf(target.createdBy) !== principal.id) {
            throw new ApiError(403, "You can set prices only for the accounts you created.");
          }
          return target;
        })());
      }
      return targetCache.get(key);
    },
    /** Lowest price the signed-in account may give for this catalog document. */
    floorFor(doc, itemName = "this item") {
      if (principal.isLabSide) return 0;
      const own = (doc?.assignedPrices || []).find((entry) => idOf(entry?.userId) === principal.id);
      if (!own) {
        throw new ApiError(403, `${itemName} is not assigned to you, so you cannot price it for others.`);
      }
      return Number(own.price) || 0;
    },
  };
}

const parsePriceValue = (value) => {
  if (value === undefined || value === null || value === "") return null;
  const price = Number(value);
  if (!Number.isFinite(price) || price < 0 || price > MAX_ITEM_PRICE) return null;
  return Math.round(price * 100) / 100;
};

const sendPricingError = (res, error, fallback) => {
  const statusCode = Number(error?.statusCode) || 500;
  if (statusCode >= 500) console.error(fallback, error);
  return res.status(statusCode).json({
    success: false,
    message: statusCode >= 500 ? fallback : error.message,
  });
};

// Pricing pages: whose prices a request may read.
// A franchise reads its own prices (staff: their parent's) and the prices of
// the accounts of its network; one price per account, whoever set it.
async function resolvePricingQueryScope(req, userId, oldId) {
  const principal = resolvePrincipal(req.user);
  const scopedUserId = principal.isLabSide ? String(userId || principal.id) : principal.id;
  const rawOldId = String(oldId || "").trim();
  const scopedOldId = rawOldId && rawOldId !== "undefined" && rawOldId !== "null" ? rawOldId : undefined;
  if (scopedOldId && scopedOldId !== principal.id && scopedOldId !== String(req.user._id)) {
    await loadManagedUser(principal, scopedOldId, { allowSelf: true, projection: "_id" });
  }
  return { userId: scopedUserId, oldId: scopedOldId };
}

// Bulk price assignment API (Rate List "Save")
const assignTestPrice = asyncHandler(async (req, res) => {
  try {
    const { items } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ message: "No prices to save." });
    }
    if (items.length > 5000) {
      return res.status(400).json({ message: "At most 5000 prices can be saved at once." });
    }

    const guard = createPriceGuard(req);
    const tenantId = guard.principal.tenantId;
    const failedItems = [];
    const buckets = { test: [], panel: [], package: [] };

    for (const item of items) {
      const { type, testId, price, commissionRate, franchiseeId } = item || {};
      if (!testId || !Types.ObjectId.isValid(String(testId))) {
        return res.status(400).json({ message: `Invalid testId format: ${testId}` });
      }
      const parsedPrice = parsePriceValue(price);
      if (parsedPrice === null) {
        return res.status(400).json({ message: `Price is missing or invalid for item: ${testId}` });
      }
      if (!franchiseeId) {
        return res.status(400).json({ message: `Missing required fields for item: ${testId}` });
      }
      if (!buckets[type]) {
        failedItems.push({ testId, reason: "Unknown item type" });
        continue;
      }
      buckets[type].push({
        testId: String(testId),
        price: parsedPrice,
        commissionRate: Number(commissionRate) || 0,
        franchiseeId: String(franchiseeId),
      });
    }

    // every account receiving a price must be one this account may price
    const allTargets = new Set(Object.values(buckets).flat().map((item) => item.franchiseeId));
    for (const targetId of allTargets) {
      await guard.checkTarget(targetId);
    }

    const assignedBy = guard.principal.objectId;
    const results = {};
    for (const { type, model } of CATALOG_MODELS) {
      const list = buckets[type];
      if (!list.length) {
        results[type] = 0;
        continue;
      }
      // only items of this lab; a franchise never below its own price
      const docs = await model
        .find({ _id: { $in: [...new Set(list.map((item) => item.testId))] }, tenantId })
        .select("assignedPrices Name name packageName")
        .lean();
      const docById = new Map(docs.map((doc) => [String(doc._id), doc]));
      const valid = [];
      for (const item of list) {
        const doc = docById.get(item.testId);
        if (!doc) {
          failedItems.push({ testId: item.testId, reason: "Not found in this lab" });
          continue;
        }
        const itemName = doc.Name || doc.name || doc.packageName || "This item";
        if (doc.assignedPrices !== undefined && doc.assignedPrices !== null && !Array.isArray(doc.assignedPrices)) {
          // old or imported data: a list update would fail for the whole batch
          failedItems.push({ testId: item.testId, reason: `${itemName}: its saved prices are damaged (not a list), so it cannot be priced` });
          continue;
        }
        const floor = guard.floorFor(doc, itemName);
        if (item.price < floor) {
          failedItems.push({ testId: item.testId, reason: `${itemName}: price below your own price ₹${floor}` });
          continue;
        }
        valid.push(item);
      }
      if (!valid.length) {
        results[type] = 0;
        continue;
      }

      // an entry may hold the account id as an ObjectId or (old data) as text:
      // update the first entry of the account either way, the one bookings
      // read, and store its id as an ObjectId from now on. Written through the
      // driver: mongoose would cast the text id in the filter to an ObjectId.
      const labId = toObjectId(tenantId);
      const accountIds = (item) => [new Types.ObjectId(item.franchiseeId), String(item.franchiseeId)];
      const updateOps = valid.map((item) => ({
        updateOne: {
          filter: { _id: new Types.ObjectId(item.testId), tenantId: labId, "assignedPrices.userId": { $in: accountIds(item) } },
          update: {
            $set: {
              "assignedPrices.$.userId": new Types.ObjectId(item.franchiseeId),
              "assignedPrices.$.price": item.price,
              "assignedPrices.$.commission": item.commissionRate,
              "assignedPrices.$.assignedBy": assignedBy,
              "assignedPrices.$.assignedAt": new Date(),
            },
          },
        },
      }));
      const pushOps = valid.map((item) => ({
        updateOne: {
          filter: { _id: new Types.ObjectId(item.testId), tenantId: labId, "assignedPrices.userId": { $nin: accountIds(item) } },
          update: {
            $push: {
              assignedPrices: {
                _id: new Types.ObjectId(),
                userId: new Types.ObjectId(item.franchiseeId),
                assignedBy,
                price: item.price,
                commission: item.commissionRate,
                assignedAt: new Date(),
              },
            },
          },
        },
      }));
      // update first, then push: run together, a fresh push could be updated
      // again by the first batch and counted twice. One bad document must not
      // fail the batch: its write error is reported for that item only.
      const runOps = async (ops) => {
        try {
          return (await model.collection.bulkWrite(ops, { ordered: false })).modifiedCount || 0;
        } catch (error) {
          if (!Array.isArray(error?.writeErrors) && !error?.result) throw error;
          (error.writeErrors || []).forEach((writeError) => {
            const failed = valid[writeError.index];
            if (failed) failedItems.push({ testId: failed.testId, reason: "Could not save this item's price" });
          });
          return error.result?.modifiedCount ?? error.result?.nModified ?? 0;
        }
      };
      const updated = await runOps(updateOps);
      const pushed = await runOps(pushOps);
      results[type] = updated + pushed;
    }

    const testSuccess = results.test || 0;
    const panelSuccess = results.panel || 0;
    const packageSuccess = results.package || 0;
    const successCount = testSuccess + panelSuccess + packageSuccess;

    return res.status(200).json({
      message: `${successCount} prices assigned successfully (${testSuccess} tests, ${panelSuccess} panels, ${packageSuccess} packages). ${failedItems.length} items failed.`,
      successCount,
      testSuccess,
      panelSuccess,
      packageSuccess,
      failedCount: failedItems.length,
      failedItems: failedItems.slice(0, 10),
    });
  } catch (error) {
    return sendPricingError(res, error, "Error during bulk assignment");
  }
});

// ---------------------------------------------------------------------------
// Assign Pricing sheet: everything the page needs in one request
// ---------------------------------------------------------------------------
// One row per catalog item the signed-in account may price for one franchise
// account: the lab side sees its whole catalog, a franchise only the items
// assigned to itself (the rule assignTestPrice enforces on save). Each row
// carries the franchise account's current price and, for a franchise, its own
// price (the floor). Only those two assignedPrices entries leave the database.
// Saving goes through assignTestPrice, which writes only the items it is sent.
const PRICING_SHEET_SOURCES = [
  { type: "test", model: testSchema, name: "$Name", short: "$Short_name", mrp: "$Price", fields: { name: "Name", short: "Short_name", mrp: "Price" } },
  { type: "panel", model: addPannel, name: "$name", short: "$Short_name", mrp: "$price", fields: { name: "name", short: "Short_name", mrp: "price" } },
  { type: "package", model: Package, name: "$packageName", short: { $literal: "" }, mrp: "$packageFee", fields: { name: "packageName", short: "", mrp: "packageFee" } },
];

/**
 * Counts only, for a lab whose sheet came back empty: its own catalog (the
 * Test Database filter), copies saved with the lab id as text or with the
 * admin's user id as lab, and items its admin created. Raw collection counts,
 * so the stored values are compared as is.
 */
async function describeLabCatalog(tenantId, adminId) {
  const counts = await Promise.all(CATALOG_MODELS.map(async ({ type, model }) => {
    const raw = model.collection;
    const [thisLab, labIdAsText, adminIdAsLab, createdByAdmin] = await Promise.all([
      model.countDocuments({ tenantId }),
      raw.countDocuments({ tenantId: String(tenantId) }),
      adminId ? raw.countDocuments({ tenantId: adminId }) : 0,
      adminId ? raw.countDocuments({ createdBy: adminId, tenantId: { $ne: tenantId } }) : 0,
    ]);
    return [type, { thisLab, labIdAsText, adminIdAsLab, createdByAdmin }];
  }));
  return Object.fromEntries(counts);
}

const toMoneyOrNull = (value) => {
  if (value === undefined || value === null || value === "") return null;
  const amount = Number(value);
  return Number.isFinite(amount) ? Math.round(amount * 100) / 100 : null;
};

// First assignedPrices entry of one account. Compared as strings so entries
// saved with a string userId still match, the way bookings read them.
// Tolerant of old or imported documents: a non-array assignedPrices or an
// unconvertible userId skips that entry instead of failing the whole sheet.
const assignedPriceEntryOf = (userId) => ({
  $arrayElemAt: [
    {
      $filter: {
        input: { $cond: [{ $isArray: "$assignedPrices" }, "$assignedPrices", []] },
        as: "entry",
        cond: {
          $eq: [
            { $convert: { input: "$$entry.userId", to: "string", onError: "", onNull: "" } },
            String(userId),
          ],
        },
      },
    },
    0,
  ],
});

/** One sheet row from a projected catalog document. */
const toSheetRow = (type, doc, isLabSide) => ({
  type,
  id: doc.id,
  name: String(doc.name ?? "").trim(),
  short: String(doc.short ?? "").trim(),
  code: Number.isFinite(Number(doc.code)) && doc.code !== null && doc.code !== "" ? Number(doc.code) : null,
  mrp: toMoneyOrNull(doc.mrp),
  billing: toMoneyOrNull(doc.billing),
  // the lowest price this account may give (assignTestPrice's floor)
  own: isLabSide ? 0 : (toMoneyOrNull(doc.own?.price) ?? 0),
  price: doc.target ? toMoneyOrNull(doc.target.price) : null,
  assignedAt: doc.target?.assignedAt || null,
  // lab side pricing a franchisee or sub franchisee: the rates of the accounts
  // above it (parent first), which bookings pay out up the chain
  uplinePrices: (Array.isArray(doc.upline) ? doc.upline : []).map((entry) => (entry ? toMoneyOrNull(entry.price) : null)),
  parentPrice: Array.isArray(doc.upline) && doc.upline[0] ? toMoneyOrNull(doc.upline[0].price) : null,
});

/**
 * The accounts above a franchise account, parent first, up to the lab: the
 * chain a booking by it pays commissions to. Stops at the first account that
 * is not a franchise account (the admin, or a staff creator).
 */
async function loadUpline(target, tenantId) {
  const chain = [];
  const seen = new Set([String(target._id)]);
  let cursor = toObjectId(target.createdBy);
  for (let depth = 0; cursor && depth < 8; depth += 1) {
    const key = String(cursor);
    if (seen.has(key)) break; // a loop in bad data
    seen.add(key);
    const row = await User.findOne({ _id: cursor, tenantId }).select("_id fullName username role createdBy").lean();
    if (!row || !NETWORK_ROLES.includes(row.role)) break;
    chain.push(row);
    cursor = toObjectId(row.createdBy);
  }
  return chain;
}

const entryIdOf = (entry) => {
  const value = entry?.userId;
  if (value === null || value === undefined) return "";
  try {
    return String(value._id ?? value);
  } catch {
    return "";
  }
};

/**
 * The lab sheet read the way Test Database reads the catalog (mongoose find,
 * same filter). Used only when the aggregation found nothing although the
 * catalog count says this lab has items.
 */
async function loadLabSheetWithFind(tenantId, targetId, uplineIds = []) {
  const key = String(targetId);
  const uplineKeys = uplineIds.map(String);
  const sheets = await Promise.all(PRICING_SHEET_SOURCES.map(async ({ type, model, fields }) => {
    const select = [fields.name, fields.short, fields.mrp, "bookingCode", "final_price", "assignedPrices"].filter(Boolean).join(" ");
    const docs = await model.find({ tenantId }).select(select).lean();
    return docs.map((doc) => {
      const entries = Array.isArray(doc.assignedPrices) ? doc.assignedPrices : [];
      return toSheetRow(type, {
        id: String(doc._id),
        name: doc[fields.name],
        short: fields.short ? doc[fields.short] : "",
        code: doc.bookingCode,
        mrp: doc[fields.mrp],
        billing: doc.final_price,
        target: entries.find((entry) => entryIdOf(entry) === key) || null,
        upline: uplineKeys.map((upKey) => entries.find((entry) => entryIdOf(entry) === upKey) || null),
      }, true);
    });
  }));
  return sheets.flat();
}

const getFranchisePricingSheet = asyncHandler(async (req, res) => {
  try {
    const franchiseeId = String(req.query?.franchiseeId || "").trim();
    if (!Types.ObjectId.isValid(franchiseeId)) {
      return res.status(400).json({ success: false, message: "Select a valid franchise account." });
    }

    const guard = createPriceGuard(req);
    const { principal } = guard;
    // same rule as saving: the lab prices any franchise account, a franchise only its own
    const target = await guard.checkTarget(franchiseeId);
    const tenantId = toObjectId(principal.tenantId);
    if (!tenantId) {
      return res.status(400).json({ success: false, message: "Lab context is missing." });
    }

    const match = principal.isLabSide
      ? { tenantId }
      : { tenantId, "assignedPrices.userId": { $in: [principal.objectId, principal.id] } };

    // the lab may price any level directly; below a super franchisee the
    // accounts above the target earn their cut of each booking
    const upline = principal.isLabSide ? await loadUpline(target, tenantId) : [];
    const parent = upline[0] || null;

    const sheets = await Promise.all(PRICING_SHEET_SOURCES.map(async (source) => {
      const project = {
        _id: 0,
        id: { $toString: "$_id" },
        name: source.name,
        short: source.short,
        code: "$bookingCode",
        mrp: source.mrp,
        billing: "$final_price",
        target: assignedPriceEntryOf(target._id),
      };
      if (!principal.isLabSide) project.own = assignedPriceEntryOf(principal.id);
      if (upline.length) project.upline = upline.map((account) => assignedPriceEntryOf(account._id));

      const docs = await source.model.aggregate([{ $match: match }, { $project: project }]);
      return docs.map((doc) => toSheetRow(source.type, doc, principal.isLabSide));
    }));

    let items = sheets.flat();
    let diagnostics = null;
    if (principal.isLabSide && !items.length) {
      // an empty lab sheet says where this lab's items are, so the page can
      // tell "nothing added yet" from "saved under another id"
      diagnostics = await describeLabCatalog(tenantId, principal.objectId);
      if (Object.values(diagnostics).some((counts) => counts.thisLab > 0)) {
        items = await loadLabSheetWithFind(tenantId, target._id, upline.map((account) => account._id));
      }
    }
    return res.status(200).json({
      success: true,
      data: {
        viewer: { isLabSide: principal.isLabSide, role: principal.role },
        franchisee: {
          id: String(target._id),
          fullName: target.fullName || "",
          role: target.role || "",
          parent: parent
            ? { id: String(parent._id), fullName: parent.fullName || "", username: parent.username || "", role: parent.role || "" }
            : null,
          upline: upline.map((account) => ({
            id: String(account._id),
            fullName: account.fullName || "",
            username: account.username || "",
            role: account.role || "",
          })),
        },
        items,
        diagnostics: items.length ? null : diagnostics,
      },
    });
  } catch (error) {
    return sendPricingError(res, error, "Could not load the price list.");
  }
});

// Accounts the Assign Pricing page offers: exactly the ones saving accepts.
// The lab (admin, admin staff) prices every franchise account of its lab, at
// any level; a franchise prices only the accounts it created.
const getPricingAccounts = asyncHandler(async (req, res) => {
  try {
    const principal = resolvePrincipal(req.user);
    const tenantId = toObjectId(principal.tenantId);
    if (!tenantId) {
      return res.status(400).json({ success: false, message: "Lab context is missing." });
    }
    const filter = { tenantId, role: { $in: NETWORK_ROLES } };
    if (!principal.isLabSide) filter.createdBy = principal.objectId;

    const users = await User.find(filter)
      .select("_id fullName username role city state isActive createdBy")
      .populate("createdBy", "fullName username role")
      .sort({ createdAt: 1 })
      .lean();

    const accounts = users.map((user) => {
      const creator = user.createdBy && typeof user.createdBy === "object" ? user.createdBy : null;
      const parent = creator && NETWORK_ROLES.includes(creator.role)
        ? { id: String(creator._id), fullName: creator.fullName || "", username: creator.username || "", role: creator.role }
        : null;
      return {
        _id: String(user._id),
        fullName: user.fullName || "",
        username: user.username || "",
        role: user.role,
        city: user.city || "",
        state: user.state || "",
        isActive: user.isActive !== false,
        parent,
      };
    });
    return res.status(200).json({
      success: true,
      data: { viewer: { isLabSide: principal.isLabSide, role: principal.role }, accounts },
    });
  } catch (error) {
    return sendPricingError(res, error, "Could not load franchise accounts.");
  }
});

// Single price assignment (Assign Price page)
const assignSingleTestPrice = asyncHandler(async (req, res) => {
  try {
    const { testId, price, commissionRate, finalPrice, franchiseeId } = req.body;

    if (!mongoose.Types.ObjectId.isValid(String(testId || "")) || !mongoose.Types.ObjectId.isValid(String(franchiseeId || ""))) {
      return res.status(400).json({ message: "Invalid testId or franchiseeId" });
    }
    const parsedPrice = parsePriceValue(price);
    if (parsedPrice === null) {
      return res.status(400).json({ message: "Price is required" });
    }

    const guard = createPriceGuard(req);
    const { principal } = guard;
    const tenantId = principal.tenantId;
    const target = await guard.checkTarget(franchiseeId);

    let catalog = null;
    let doc = null;
    for (const entry of CATALOG_MODELS) {
      doc = await entry.model.findOne({ _id: testId, tenantId }).select("assignedPrices Name name packageName").lean();
      if (doc) {
        catalog = entry;
        break;
      }
    }
    if (!doc) {
      return res.status(404).json({
        success: false,
        message: "No matching test, panel, or package found",
      });
    }

    const itemName = doc.Name || doc.name || doc.packageName || "This item";
    const floor = guard.floorFor(doc, itemName);
    if (parsedPrice < floor) {
      return res.status(400).json({
        success: false,
        message: `Price for ${itemName} cannot be below your own price ₹${floor}.`,
      });
    }

    const parsedFinalPrice = parsePriceValue(finalPrice);
    const priceData = {
      userId: new mongoose.Types.ObjectId(String(target._id)),
      price: parsedPrice,
      basePrice: parsedFinalPrice ?? parsedPrice,
      commission: Number(commissionRate) || 0,
      assignedBy: principal.objectId,
      assignedAt: new Date(),
    };

    // One price per account, replaced in a single atomic update so a booking
    // never sees the item without this account's price.
    const setStage = {
      assignedPrices: {
        $concatArrays: [
          {
            $filter: {
              input: { $ifNull: ["$assignedPrices", []] },
              cond: { $ne: ["$$this.userId", priceData.userId] },
            },
          },
          [{ $literal: priceData }],
        ],
      },
    };
    // MRP belongs to the lab: a franchise cannot change it for everyone.
    if (principal.isLabSide && parsedFinalPrice !== null) {
      setStage.final_price = parsedFinalPrice;
    }
    await catalog.model.updateOne({ _id: doc._id, tenantId }, [{ $set: setStage }]);

    if (req.user.role === "staff") {
      await User.findByIdAndUpdate(req.user._id, {
        $push: {
          activities: {
            activityType: "other",
            details: {
              staffId: req.user._id,
              staffName: req.user.fullName,
              action: "Staff assigned a single price",
              franchiseeId: priceData.userId,
              testId: doc._id,
            },
            reference: {
              model: "singlePriceAssignment",
              id: priceData.userId,
            },
            timestamp: new Date(),
          },
        },
      });
    }

    return res.status(200).json({
      success: true,
      message: `Price assigned successfully for ${catalog.label}`,
      data: priceData,
    });
  } catch (error) {
    return sendPricingError(res, error, "Internal server error");
  }
});


// const getAssignedTests = async (req, res) => {
//   try {
//     const { userId, oldId } = req.query; // Franchisee ID passed in the query parameters

//     if (!userId) {
//       return res.status(400).json({ message: 'User ID is required' });
//     }

//     let tests;

//     if (oldId) {
//       // Fetch tests assigned to the specific franchisee (oldId)
//       tests = await testSchema.find({
//         'assignedPrices.userId': oldId,
//       }).select('Name Price final_price assignedPrices sampleType');
//     } else {
//       // Fetch tests assigned to the current user (userId)
//       tests = await testSchema.find({
//         'assignedPrices.userId': userId,
//       }).select('Name Price final_price assignedPrices sampleType');
//     }

//     // Filter assignedPrices for the specific franchisee and include calculated prices
//     const result = tests.map(test => {
//       const assignedToUser = test.assignedPrices.find(ap => ap.userId.toString() === (oldId || userId));
//       const assignedByUser = test.assignedPrices.find(ap => ap.assignedBy.toString() === userId);

//       return {
//         testId: test._id,
//         testName: test.Name,
//         basePrice: test.Price,
//         mrpPrice: test.final_price,
//         sampleType: test.sampleType,
//         myPrice: assignedToUser?.price || 0,
//         assignedPriceToUser: assignedToUser ? assignedToUser.price : null,
//         commissionToUser: assignedToUser ? assignedToUser.commission : null,
//         assignedPriceByUser: assignedByUser ? assignedByUser.price : null,
//         commissionByUser: assignedByUser ? assignedByUser.commission : null,
//       };
//     });

//     res.status(200).json(result);
//   } catch (error) {
//     console.error(error);
//     res.status(500).json({ message: 'Internal Server Error' });
//   }
// };

const getAssignedTests = async (req, res) => {
  try {
    let { userId, oldId } = req.query; // Franchisee ID passed in the query parameters
    try {
      ({ userId, oldId } = await resolvePricingQueryScope(req, userId, oldId));
    } catch (scopeError) {
      return res.status(Number(scopeError?.statusCode) || 403).json({ message: scopeError.message });
    }
    const role = req.user.role;
    const parentRole = req.user.parentRole
    if (!userId) {
      return res.status(400).json({ message: "User ID is required" });
    }

    if (role === "admin" || (role === "staff" && parentRole === "admin")) {
      // If the role is admin, fetch all tests
      console.log("Admin role detected. Fetching all tests with appropriate prices.");

      // Get all tests
      // isActive: false = switched off (Radiology > Studies); old tests have no flag
      const allTests = await testSchema.find({ tenantId: req.user.tenantId, isActive: { $ne: false } })
        .select("Name Price final_price assignedPrices sampleType Short_name createdAt")
        .lean();

      // Map all tests with either assigned price to the franchisee or default price
      const result = allTests.map((test) => {
        // Check if the test has an assigned price for the specified franchisee (oldId)
        const assignedToFranchisee = test.assignedPrices?.find(
          (ap) => ap.userId.toString() === oldId
        );

        return {
          testId: test._id,
          testName: test.Name,
          basePrice: test.Price || 0,
          // If there's an assigned price for the franchisee, use it; otherwise use default
          franchiseePrice: assignedToFranchisee ? assignedToFranchisee.price : test.Price || 0,
          myPrice: assignedToFranchisee ? assignedToFranchisee.price : test.Price || 0,
          mrpPrice: test.final_price || 0,
          sampleType: test.sampleType || "N/A",
          assignedPriceToUser: assignedToFranchisee ? assignedToFranchisee.price : null,
          commissionToUser: assignedToFranchisee ? assignedToFranchisee.commission : null,
          // Flag to indicate if this test has been assigned to the franchisee
          isAssigned: !!assignedToFranchisee,
          Short_name: test.Short_name,
          createdAt: test.createdAt
        };
      });

      return res.status(200).json(result);
    } else {
      // For non-admin users, fetch only tests that have been assigned to them or by them
      const tests = await testSchema
        .find({
          isActive: { $ne: false },
          $or: [
            {
              // Prices assigned to the selected franchisee (oldId) by the current user (userId)
              "assignedPrices.userId": oldId,
            },
            {
              // Prices assigned to the current user (userId)
              "assignedPrices.userId": userId,
            },
          ],
        })
        .select("Name Short_name Price final_price assignedPrices sampleType createdAt")
        .lean();

      // Map the tests with appropriate prices
      const result = tests.map((test) => {
        // Find assignment to the franchisee by the current user
        const assignedToFranchisee = test.assignedPrices?.find(
          (ap) =>
            ap?.userId?.toString() === oldId
        );

        // Find assignment to the current user (regardless of who assigned it)
        const assignedToUser = test.assignedPrices?.find(
          (ap) => ap.userId.toString() === userId
        );

        return {
          testId: test._id,
          testName: test.Name,
          basePrice: test.Price || 0,
          mrpPrice: test.final_price || 0,
          sampleType: test.sampleType || "N/A",

          // Price assigned to the selected franchisee
          franchiseePrice: assignedToFranchisee ? assignedToFranchisee.price : test.Price || 0,
          assignedPriceToFranchisee: assignedToFranchisee ? assignedToFranchisee.price : null,
          commissionToFranchisee: assignedToFranchisee ? assignedToFranchisee.commission : null,

          // Price assigned to the current user
          myPrice: assignedToUser ? assignedToUser.price : test.Price || 0,
          assignedPriceToUser: assignedToUser ? assignedToUser.price : null,
          commissionToUser: assignedToUser ? assignedToUser.commission : null,

          // Flag to indicate if this test has been assigned to the franchisee
          isAssigned: !!assignedToFranchisee,
          Short_name: test.Short_name,
          createdAt: test.createdAt

        };
      });

      return res.status(200).json(result);
    }
  } catch (error) {
    console.error("Error fetching assigned tests:", error);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

const getAssignedPanels = async (req, res) => {
  try {
    let { userId, oldId } = req.query; // Franchisee ID passed in the query parameters
    try {
      ({ userId, oldId } = await resolvePricingQueryScope(req, userId, oldId));
    } catch (scopeError) {
      return res.status(Number(scopeError?.statusCode) || 403).json({ message: scopeError.message });
    }
    const role = req.user.role;
    const parentRole = req.user.parentRole
    if (!userId) {
      return res.status(400).json({ message: "User ID is required" });
    }

    let panels;

    if (role === "admin" || (role === "staff" && parentRole === "admin")) {
      // If the role is admin, fetch all tests
      console.log("Admin role detected. Fetching all tests with appropriate prices.");

      // Get all tests
      const panels = await addPannel
        .find({ tenantId: req.user.tenantId })
        .select("name Short_name price final_price assignedPrices testsId sample_types createdAt")
        .lean();
      const hydratedPanels = (await hydrateLiveCatalogSampleTypes({ panels, testSchema, addPannel })).panels;
      // Map all tests with either assigned price to the franchisee or default price
      const result = hydratedPanels.map((panel) => {
        // Check if the panel has an assigned price for the specified franchisee (oldId)
        const assignedToFranchisee = panel.assignedPrices?.find(
          (ap) => ap?.userId?.toString() === oldId
        );

        return {
          panelId: panel._id,
          panelName: panel.name,
          Short_name: panel.Short_name || "",
          shortName: panel.Short_name || "",
          basePrice: panel.price || 0,
          tests: panel.tests,
          // If there's an assigned price for the franchisee, use it; otherwise use default
          franchiseePrice: assignedToFranchisee ? assignedToFranchisee.price : panel.price || 0,
          myPrice: assignedToFranchisee ? assignedToFranchisee.price : panel.price || 0,
          mrpPrice: panel.final_price || 0,
          sampleType: (panel._liveSampleTypes?.length ? panel._liveSampleTypes : panel.sample_types) || "N/A",
          assignedPriceToUser: assignedToFranchisee ? assignedToFranchisee.price : null,
          commissionToUser: assignedToFranchisee ? assignedToFranchisee.commission : null,
          // Flag to indicate if this test has been assigned to the franchisee
          isAssigned: !!assignedToFranchisee,
          createdAt: panel.createdAt
        };
      });

      return res.status(200).json(result);
    } else {
      // Fetch panels where assignedPrices match either Condition 1 or Condition 2
      panels = await addPannel
        .find({
          $or: [
            {
              // Condition 1: Prices assigned to the selected franchisee (oldId) by the current user (userId)
              "assignedPrices.userId": oldId,
            },
            {
              // Condition 2: Prices assigned to the current user (userId)
              "assignedPrices.userId": userId,
            },
          ],
        })
        .select("name Short_name tests testsId price final_price assignedPrices sample_types createdAt")
        .lean();
      panels = (await hydrateLiveCatalogSampleTypes({ panels, testSchema, addPannel })).panels;
    }

    // Filter assignedPrices for the specific franchisee and include necessary fields
    const result = panels.map((panel) => {
      // Find the price assigned to the selected franchisee (oldId) by the current user (userId)
      const assignedToFranchisee = panel.assignedPrices.find(
        (ap) =>
          ap?.userId?.toString() === oldId
      );

      // Find the price assigned to the current user (userId)
      const assignedToUser = panel.assignedPrices.find(
        (ap) => ap?.userId?.toString() === userId
      );

      return {
        panelId: panel._id, // From pannelSchema
        panelName: panel.name, // From pannelSchema
        Short_name: panel.Short_name || "",
        shortName: panel.Short_name || "",
        tests: panel.tests, // From pannelSchema
        basePrice: panel.price, // From pannelSchema
        mrpPrice: panel.final_price,
        sampleType: (panel._liveSampleTypes?.length ? panel._liveSampleTypes : panel.sample_types),

        // Price assigned to the selected franchisee
        franchiseePrice: assignedToFranchisee?.price || 0,
        assignedPriceToFranchisee: assignedToFranchisee
          ? assignedToFranchisee.price
          : null,
        commissionToFranchisee: assignedToFranchisee
          ? assignedToFranchisee.commission
          : null,

        // Price assigned to the current user
        myPrice: assignedToUser?.price || 0,
        assignedPriceToUser: assignedToUser ? assignedToUser.price : null,
        commissionToUser: assignedToUser ? assignedToUser.commission : null,
        createdAt: panel.createdAt

      };
    });

    res.status(200).json(result);
  } catch (error) {
    console.error("Error fetching assigned panels:", error);
    res.status(500).json({ message: "Internal Server Error" });
  }
};
const getAssignedPackages = async (req, res) => {
  try {
    let { userId, oldId } = req.query; // Franchisee ID passed in the query parameters
    try {
      ({ userId, oldId } = await resolvePricingQueryScope(req, userId, oldId));
    } catch (scopeError) {
      return res.status(Number(scopeError?.statusCode) || 403).json({ message: scopeError.message });
    }
    const role = req.user.role;
    const parentRole = req.user.parentRole
    if (!userId) {
      return res.status(400).json({ message: "User ID is required" });
    }
    let packages;
    if (role === "admin" || (role === "staff" && parentRole === "admin")) {
      // If the role is admin, fetch all tests
      console.log("Admin role detected. Fetching all tests with appropriate prices.");
      // Get all tests
      const packages = await Package
        .find({ tenantId: req.user.tenantId })
        .select("packageName packageFee final_price assignedPrices testIds pannelIds testSample pannelSample createdAt")
        .lean();
      const hydratedPackages = (await hydrateLiveCatalogSampleTypes({ packages, testSchema, addPannel })).packages;
      // Map all tests with either assigned price to the franchisee or default price
      const result = hydratedPackages.map((packageList) => {
        // Check if the panel has an assigned price for the specified franchisee (oldId)
        const assignedToFranchisee = packageList.assignedPrices?.find(
          (ap) => ap.userId.toString() === oldId
        );
        return {
          packageId: packageList._id, // From packageSchema
          packageName: packageList.packageName, // From packageSchema
          testNames: packageList.testname, // From packageSchema
          panelNames: packageList.pannelname, // From packageSchema
          basePrice: packageList.packageFee, // From packageSchema
          mrpPrice: packageList.final_price,
          sampleType: (packageList._liveSampleTypes?.length ? packageList._liveSampleTypes : packageList.testSample),
          sample_types: packageList.pannelSample,
          // If there's an assigned price for the franchisee, use it; otherwise use default
          franchiseePrice: assignedToFranchisee ? assignedToFranchisee.price : packageList.packageFee || 0,
          myPrice: assignedToFranchisee ? assignedToFranchisee.price : packageList.packageFee || 0,
          mrpPrice: packageList.final_price || 0,
          assignedPriceToUser: assignedToFranchisee ? assignedToFranchisee.price : null,
          commissionToUser: assignedToFranchisee ? assignedToFranchisee.commission : null,
          // Flag to indicate if this test has been assigned to the franchisee
          isAssigned: !!assignedToFranchisee,
          createdAt: packageList.createdAt
        };
      });

      return res.status(200).json(result);
    } else {
      // Fetch packages where assignedPrices match either Condition 1 or Condition 2
      packages = await Package.find({
        $or: [

          {
            // Condition 2: Prices assigned to the current user (userId)
            "assignedPrices.userId": userId,
          },
        ],
      }).select(
        "packageName testname pannelname packageFee final_price assignedPrices testIds pannelIds testSample pannelSample createdAt"
      ).lean();
      packages = (await hydrateLiveCatalogSampleTypes({ packages, testSchema, addPannel })).packages;
    }
    // Filter assignedPrices for the specific franchisee and include necessary fields
    const result = packages.map((packageList) => {
      // Find the price assigned to the selected franchisee (oldId) by the current user (userId)
      const assignedToFranchisee = packageList.assignedPrices.find(
        (ap) =>
          ap?.userId?.toString() === oldId
      );

      // Find the price assigned to the current user (userId)
      const assignedToUser = packageList.assignedPrices.find(
        (ap) => ap.userId.toString() === userId
      );

      return {
        packageId: packageList._id, // From packageSchema
        packageName: packageList.packageName, // From packageSchema
        testNames: packageList.testname, // From packageSchema
        panelNames: packageList.pannelname, // From packageSchema
        basePrice: packageList.packageFee, // From packageSchema
        mrpPrice: packageList.final_price,
        sampleType: (packageList._liveSampleTypes?.length ? packageList._liveSampleTypes : packageList.testSample),
        sample_types: packageList.pannelSample,

        // Price assigned to the selected franchisee
        franchiseePrice: assignedToFranchisee?.price || 0,
        assignedPriceToFranchisee: assignedToFranchisee
          ? assignedToFranchisee.price
          : null,
        commissionToFranchisee: assignedToFranchisee
          ? assignedToFranchisee.commission
          : null,

        // Price assigned to the current user
        myPrice: assignedToUser?.price || 0,
        assignedPriceToUser: assignedToUser ? assignedToUser.price : null,
        commissionToUser: assignedToUser ? assignedToUser.commission : null,
        createdAt: packageList.createdAt
      };
    });
    res.status(200).json(result);
  } catch (error) {
    console.error("Error fetching assigned packages:", error);
    res.status(500).json({ message: "Internal Server Error" });
  }
};

// API to get ledger entries for a specific user
const listCommission = asyncHandler(async (req, res) => {
  try {
    const { userId, startDate, endDate } = req.query;
    // Fetch ledger entries for the given user, filtered by date
    // Validate userId
    if (Types.ObjectId.isValid(userId)) {
      return res.status(400).json({ error: "Invalid User ID format" });
    }

    // Build the query
    const query = {
      userId: new Types.ObjectId(userId),
      type: "credit",
    };
    if (startDate && endDate) {
      query.createdAt = {
        $gte: new Date(startDate),
        $lte: new Date(endDate),
      };
    } else {
      // If no date is provided, default to the last 7 days
      const today = new Date();
      const sevenDaysAgo = new Date();
      sevenDaysAgo.setDate(today.getDate() - 7);

      query.createdAt = {
        $gte: sevenDaysAgo,
        $lte: today,
      };
    }

    // Add condition to fetch entries where `remarks` is missing or null
    query.remarks = { $exists: false }; // Fetch only documents where `remarks` field is not present
    // Fetch ledger entries
    const ledgerEntries = await Ledger.find(query).sort({ createdAt: -1 });
    //  if (!ledgerEntries || ledgerEntries.length === 0) {
    //      return res.status(404).json({ message: "No ledger entries found" });
    //  }
    // Send successful response
    // console.log(ledgerEntries)
    res.status(200).json({ success: true, data: ledgerEntries });
  } catch (error) {
    console.error("Error fetching commission ledger:", error);
    res
      .status(500)
      .json({ success: false, message: "Failed to fetch ledger entries" });
  }
});

// API to get ledger total amount for a specific user
const totalCommission = asyncHandler(async (req, res) => {
  const { userId, startDate, endDate } = req.query;

  // Validate userId
  if (Types.ObjectId.isValid(userId)) {
    return res.status(400).json({ error: "Invalid User ID format" });
  }

  // Base query
  const baseQuery = {
    userId: new Types.ObjectId(userId),
    type: "credit",
  };
  baseQuery.remarks = { $exists: false };
  // Fetch total commission
  const totalCommission = await Ledger.aggregate([
    { $match: baseQuery },
    { $group: { _id: null, total: { $sum: "$amount" } } },
  ]);

  // Today's date range
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const todayEnd = new Date();
  todayEnd.setHours(23, 59, 59, 999);

  const todayQuery = {
    ...baseQuery,
    createdAt: { $gte: todayStart, $lte: todayEnd },
  };

  const todayCommission = await Ledger.aggregate([
    { $match: todayQuery },
    { $group: { _id: null, total: { $sum: "$amount" } } },
  ]);

  // This month's date range
  const monthStart = new Date(
    todayStart.getFullYear(),
    todayStart.getMonth(),
    1
  );
  const monthEnd = new Date(
    todayStart.getFullYear(),
    todayStart.getMonth() + 1,
    0,
    23,
    59,
    59
  );

  const monthQuery = {
    ...baseQuery,
    createdAt: { $gte: monthStart, $lte: monthEnd },
  };

  const monthCommission = await Ledger.aggregate([
    { $match: monthQuery },
    { $group: { _id: null, total: { $sum: "$amount" } } },
  ]);

  res.status(200).json({
    success: true,
    data: {
      today: todayCommission[0]?.total || 0,
      month: monthCommission[0]?.total || 0,
      total: totalCommission[0]?.total || 0,
    },
  });
});

const getLedger = asyncHandler(async (req, res) => {
  try {
    const { franchiseeId, startDate, endDate } = req.query;

    // Validate inputs
    if (!franchiseeId || !startDate || !endDate) {
      return res.status(400).json({ error: "Missing required parameters" });
    }

    // Parse dates for querying
    const start = new Date(startDate);
    const end = new Date(endDate);
    end.setHours(23, 59, 59, 999); // Include end date till midnight

    // Fetch all ledger entries within the date range for the franchisee
    const ledgerEntries = await Ledger.find({
      franchiseeId,
      transactionDate: { $gte: start, $lte: end },
    }).sort({ transactionDate: 1 });

    // Calculate opening balance
    const openingBalance = await Ledger.aggregate([
      { $match: { franchiseeId, transactionDate: { $lt: start } } },
      {
        $group: {
          _id: null,
          balance: {
            $sum: {
              $subtract: [
                { $ifNull: ["$credit", 0] },
                { $ifNull: ["$debit", 0] },
              ],
            },
          },
        },
      },
    ]);

    const openingBalanceValue =
      openingBalance.length > 0 ? openingBalance[0].balance : 0;

    // Calculate closing balance
    let currentBalance = openingBalanceValue;
    ledgerEntries.forEach((entry) => {
      currentBalance += (entry.credit || 0) - (entry.debit || 0);
    });

    // Return ledger data
    res.json({
      openingBalance: openingBalanceValue,
      closingBalance: currentBalance,
      ledgerEntries,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Internal Server Error" });
  }
});

const getLedgerSummary = asyncHandler(async (req, res) => {
  try {
    const { franchiseeId, startDate, endDate } = req.query;

    // Validate inputs
    if (!franchiseeId || !startDate || !endDate) {
      return res.status(400).json({ message: "Missing required parameters" });
    }

    // Parse dates
    const start = new Date(startDate);
    const end = new Date(endDate);

    // Fetch all ledger entries for the franchisee within the date range
    const ledgerEntries = await Ledger.find({
      franchiseeId,
      transactionDate: { $gte: start, $lte: end },
    });

    if (!ledgerEntries.length) {
      return res
        .status(404)
        .json({ message: "No transactions found for the given range" });
    }

    // Calculate Opening and Closing Balances
    const openingBalance = ledgerEntries[0].balanceBeforeTransaction || 0;
    const closingBalance =
      ledgerEntries[ledgerEntries.length - 1].balanceAfterTransaction || 0;

    // Summarize amounts
    const summary = {
      openingBalance,
      closingBalance,
      bookingAmount: ledgerEntries
        .filter((e) => e.type === "booking")
        .reduce((sum, e) => sum + e.amount, 0),
      cancellationRefund: ledgerEntries
        .filter((e) => e.type === "refund")
        .reduce((sum, e) => sum + e.amount, 0),
      commissionAmount: ledgerEntries
        .filter((e) => e.type === "commission")
        .reduce((sum, e) => sum + e.amount, 0),
      depositAmount: ledgerEntries
        .filter((e) => e.type === "deposit")
        .reduce((sum, e) => sum + e.amount, 0),
      inventoryDebit: ledgerEntries
        .filter((e) => e.type === "inventoryDebit")
        .reduce((sum, e) => sum + e.amount, 0),
      debitedAdjusted: ledgerEntries
        .filter((e) => e.type === "adjustment")
        .reduce((sum, e) => sum + e.amount, 0),
    };

    res.json(summary);
  } catch (error) {
    console.error("Error fetching ledger summary:", error);
    res.status(500).json({ message: "Internal server error" });
  }
});
async function getAccountSummary(userId, startDate, endDate) {
  const start = new Date(startDate);
  const end = new Date(endDate);

  // Fetch ledger transactions within the range
  const transactions = await Ledger.find({
    userId,
    createdAt: { $gte: start, $lte: end },
  }).sort({ createdAt: 1 });

  if (!transactions.length) {
    throw new Error("No transactions found in the given date range");
  }

  // Calculate opening balance from the first transaction in the range
  const openingBalance =
    transactions[0].balanceAfterTransaction - transactions[0].amount;

  // Calculate closing balance from the last transaction in the range
  const closingBalance =
    transactions[transactions.length - 1].balanceAfterTransaction;

  // Extract various amounts from transactions
  const summary = {
    openingBalance,
    closingBalance,
    // Commission: "credit" transactions with `description` as test IDs (e.g., "HL...").
    commission: transactions
      .filter((txn) => txn.type === "credit" && txn.description.match(/^HL\d+/))
      .reduce((sum, txn) => sum + txn.amount, 0),
    bookingAmount: transactions
      .filter(
        (txn) => txn.description.startsWith("Booking") && txn.type === "debit"
      )
      .reduce((sum, txn) => sum + txn.amount, 0),
    // Cancellation Refunds: "credit" transactions for cancellations/refunds.
    cancellationRefund: transactions
      .filter(
        (txn) =>
          txn.description.includes("Refund") ||
          txn.description.includes("Cancel")
      )
      .reduce((sum, txn) => sum + txn.amount, 0),

    // Deposits: "credit" transactions with `description` as "Received from ...".
    depositAmount: transactions
      .filter(
        (txn) => txn.type === "credit" && txn.description.startsWith("Received")
      )
      .reduce((sum, txn) => sum + txn.amount, 0),

    // Debit Adjusted Amount: "debit" transactions for online payments sent.
    debitedAdjustedAmount: transactions
      .filter(
        (txn) =>
          txn.type === "debit" && txn.description.startsWith("Transferred")
      )
      .reduce((sum, txn) => sum + txn.amount, 0),
  };

  return summary;
}

const accountSummary = asyncHandler(async (req, res) => {
  try {
    const { userId, startDate, endDate } = req.query; // Extract query parameters
    if (!startDate || !endDate) {
      return res.status(400).json({ error: "Missing required parameters" });
    }

    // Call the function to calculate summary
    const summary = await getAccountSummary(userId, startDate, endDate);

    // Send the result as response
    res.status(200).json(summary);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Something went wrong" });
  }
});

const getLedgerEntries = async (req, res) => {
  try {
    const { userId, startDate, endDate } = req.query;
    const start = new Date(startDate);
    const end = new Date(endDate);

    // Fetch transactions within date range
    const transactions = await Ledger.find({
      userId: userId,
      createdAt: { $gte: start, $lte: end },
    }).sort({ createdAt: 1 }).populate('caseId');

    if (!transactions.length) {
      return res
        .status(404)
        .json({ message: "No transactions found in the given range." });
    }

    // Prepare response with additional details
    const response = transactions.map((txn, index) => ({
      index: index + 1,
      franchiseeId: txn.userId,
      dateOfTransaction: txn.createdAt,
      debit: txn.type === "debit" ? txn.amount : null,
      credit: txn.type === "credit" ? txn.amount : null,
      remarks: txn.description || txn.remarks,
      reference: txn.transactionId || null,
      patient: txn.patientName || null,
      testName: txn.testDetails.map((obj) => {
        return obj.testName;
      }) || null,
      barcodeId: txn.sampleBarcodeId || null,
      // testName: txn.testDetails?.[0]?.testName || null,
      // barcodeId: txn.sampleBarcodeId?.[0] || null,
      closingBalance: txn.balanceAfterTransaction || null,
      discountamount: txn.discountamount || 0,
      discountunit: txn.discountunit || 0,
      booking: txn.caseId
    }));
    // Calculate opening balance
    const openingBalance =
      transactions[0].balanceAfterTransaction -
      (transactions[0].type === "debit"
        ? transactions[0].amount
        : -transactions[0].amount);
    console.log(openingBalance);
    res.json({ openingBalance, transactions: response });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: "Server error" });
  }
};

// Fetch business analytics for the current user and their sub-franchisees
const getBusinessAnalytics = asyncHandler(async (req, res) => {
  const { userId } = req.query; // Current user's ID
  const currentYear = new Date().getFullYear();
  const currentMonth = new Date().getMonth() + 1;

  if (!userId) {
    return res.status(400).json({ message: "User ID is required" });
  }

  try {
    // Fetch full year business data for the current user
    const userBusiness = await Ledger.aggregate([
      {
        $match: {
          userId: new Types.ObjectId(userId),
          type: "credit",
          createdAt: {
            $gte: new Date(currentYear, 0, 1), // Jan 1
            $lte: new Date(currentYear, 11, 31, 23, 59, 59), // Dec 31
          },
        },
      },
      {
        $group: {
          _id: {
            month: { $month: "$createdAt" },
            year: { $year: "$createdAt" },
          },
          totalBusiness: { $sum: "$amount" },
        },
      },
      { $sort: { "_id.month": 1 } },
    ]);
    console.log(userBusiness);
    // Fetch sub-franchisees
    const downlineFranchisees = await User.find({ createdBy: userId }).select(
      "_id username"
    );

    // Fetch current month's business data for sub-franchisees
    const downlineBusiness = await Ledger.aggregate([
      {
        $match: {
          userId: { $in: downlineFranchisees.map((f) => f._id) },
          type: "credit",
          createdAt: {
            $gte: new Date(currentYear, currentMonth - 1, 1),
            $lte: new Date(currentYear, currentMonth, 0, 23, 59, 59),
          },
        },
      },
      {
        $group: {
          _id: { userId: "$userId" },
          totalBusiness: { $sum: "$amount" },
        },
      },
    ]);

    // Format sub-franchisee data
    const downlineData = downlineFranchisees.map((franchisee) => {
      const thisMonthBusiness = downlineBusiness.find(
        (b) => b._id.userId.toString() === franchisee._id.toString()
      );
      return {
        franchiseeId: franchisee._id,
        franchiseeName: franchisee.username,
        thisMonthBusiness: thisMonthBusiness
          ? thisMonthBusiness.totalBusiness
          : 0,
      };
    });

    res.status(200).json({
      userBusiness,
      downlineData,
    });
  } catch (error) {
    console.error("Error fetching business analytics:", error);
    res.status(500).json({ message: "Internal Server Error" });
  }
});

export {
  assignTestPrice,
  getAssignedTests,
  getAssignedPanels,
  getAssignedPackages,
  listCommission,
  getLedger,
  getLedgerSummary,
  totalCommission,
  accountSummary,
  getLedgerEntries,
  assignSingleTestPrice,
  getFranchisePricingSheet,
  getPricingAccounts,
  getBusinessAnalytics,
};

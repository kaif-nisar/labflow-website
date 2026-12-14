/**
 * ============================================================================
 * LabFlow LIS — Shared Booking & Report Header Metadata Resolution
 * ============================================================================
 * Resolves patient age (`year`), gender, and the originating booking lab's name
 * consistently across booking creation, case lists, Enter Results (`labreport`),
 * and all Report Formats + server PDF generators.
 * ============================================================================
 */

const PLACEHOLDER_VALUE_RE =
  /^(?:undefined|null|none|n\/a|na|-+|--\s*(?:no\s+lab\s+selected|select\s+lab|select\s+franchisee|no\s+franchisee\s+available|no\s+franchisee\s+selected|select\s+doctor)\s*--|select\s+lab|select\s+franchisee)$/i;

export const cleanHeaderText = (value) => {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return "";
  const normalized = String(value).replace(/\s+/g, " ").trim();
  if (!normalized || PLACEHOLDER_VALUE_RE.test(normalized)) {
    return "";
  }
  return normalized;
};

/**
 * Formats purely all-lowercase user/lab names cleanly into Title Case while
 * leaving deliberately cased strings (`OK Path Lab`, `iCare Diagnostics`) untouched.
 */
export const formatDisplayLabName = (value) => {
  const cleaned = cleanHeaderText(value);
  if (!cleaned) return "";
  if (/[A-Z]/.test(cleaned)) {
    return cleaned;
  }
  return cleaned
    .split(" ")
    .map((word) => (word ? word.charAt(0).toUpperCase() + word.slice(1) : ""))
    .join(" ");
};

export const normalizeAgeText = (rawAge) => {
  if (rawAge === null || rawAge === undefined) return "";
  if (typeof rawAge === "number") {
    return Number.isFinite(rawAge) && rawAge >= 0 ? String(rawAge) : "";
  }
  return cleanHeaderText(rawAge);
};

/**
 * Every booking must carry a patient age. Pages send it as "<number> <unit>",
 * and an empty age box still sends the unit (" years"), so the number itself
 * is checked. Returns the reason the age is unusable, or "" when it is fine.
 * The booking pages apply the same rule (getPatientAgeError in
 * public/js/bookingPatientHelpers.js): keep the two in step.
 */
export const getPatientAgeError = (rawAge) => {
  const match = normalizeAgeText(rawAge).match(/^\d+(?:\.\d+)?/);
  if (!match) {
    return "Patient age is required";
  }
  if (!(Number(match[0]) > 0)) {
    return "Patient age must be greater than 0. For a newborn, enter the age in days";
  }
  return "";
};

const extractOwnerDisplayName = (userObj, tenantObj = null) => {
  if (!userObj || typeof userObj !== "object" || userObj._bsontype) {
    return "";
  }
  const role = cleanHeaderText(userObj.role).toLowerCase();
  const userHeading = cleanHeaderText(userObj.branding?.labHeading);
  const userFull = formatDisplayLabName(userObj.fullName || userObj.name);
  const userHandle = formatDisplayLabName(userObj.username);

  if (role && role !== "admin" && role !== "staff") {
    return userHeading || userFull || userHandle;
  }

  const tenantHeading = cleanHeaderText(tenantObj?.branding?.labHeading);
  const tenantName = cleanHeaderText(tenantObj?.name);
  return tenantHeading || tenantName || userHeading || userFull || userHandle;
};

/**
 * Resolves the name of the lab/centre that placed the booking:
 *   1. Explicit booking/report `labName` or `savedLab` (or populated `savedLabId`)
 *   2. Franchisee / sub-franchisee explicitly named on booking (`subFranchisee` / `franchisee`)
 *   3. Booking owner User account (`createdBy` — franchisee's fullName/heading, or tenant name for admin)
 *   4. Creator username string (`createdbyuser`)
 *   5. Tenant lab heading / name
 */
export const resolveBookingLabName = (
  record = {},
  { booking = null, ownerUser = null, tenant = null } = {}
) => {
  const r = record && typeof record === "object" ? record : {};
  const b = booking && typeof booking === "object" ? booking : {};

  const populatedSavedLab =
    (r.savedLabId && typeof r.savedLabId === "object" && !r.savedLabId._bsontype ? r.savedLabId : null) ||
    (b.savedLabId && typeof b.savedLabId === "object" && !b.savedLabId._bsontype ? b.savedLabId : null);

  const populatedSubFran =
    (r.subFranchiseeId && typeof r.subFranchiseeId === "object" && !r.subFranchiseeId._bsontype
      ? r.subFranchiseeId
      : null) ||
    (b.subFranchiseeId && typeof b.subFranchiseeId === "object" && !b.subFranchiseeId._bsontype
      ? b.subFranchiseeId
      : null);

  const populatedCreator =
    ownerUser ||
    (r.createdBy && typeof r.createdBy === "object" && !r.createdBy._bsontype ? r.createdBy : null) ||
    (b.createdBy && typeof b.createdBy === "object" && !b.createdBy._bsontype ? b.createdBy : null);

  const candidates = [
    cleanHeaderText(r.labName),
    cleanHeaderText(r.savedLab),
    cleanHeaderText(populatedSavedLab?.LabName || populatedSavedLab?.name),
    cleanHeaderText(b.labName),
    cleanHeaderText(b.savedLab),
    cleanHeaderText(r.subFranchisee),
    cleanHeaderText(r.franchisee),
    cleanHeaderText(b.subFranchisee),
    cleanHeaderText(b.franchisee),
    formatDisplayLabName(populatedSubFran?.fullName || populatedSubFran?.name || populatedSubFran?.username),
    extractOwnerDisplayName(populatedCreator, tenant),
    formatDisplayLabName(r.createdbyuser),
    formatDisplayLabName(b.createdbyuser),
    cleanHeaderText(tenant?.branding?.labHeading || tenant?.name),
  ];

  return candidates.find(Boolean) || "";
};

/**
 * Batch-enriches booking list documents with lightweight `createdBy` user
 * metadata plus resolved `labName` and normalized `year`, avoiding N+1 queries.
 */
export const enrichBookingsWithHeaderMeta = async (
  bookings = [],
  { UserModel = null, TenantModel = null, tenantId = null } = {}
) => {
  if (!Array.isArray(bookings) || bookings.length === 0) {
    return bookings;
  }

  const creatorIds = Array.from(
    new Set(
      bookings
        .map((b) => {
          if (!b?.createdBy) return "";
          if (typeof b.createdBy === "object" && b.createdBy._id) return String(b.createdBy._id);
          if (typeof b.createdBy === "object" && b.createdBy._bsontype) return String(b.createdBy);
          return typeof b.createdBy === "string" ? b.createdBy.trim() : "";
        })
        .filter((id) => /^[a-f0-9]{24}$/i.test(id))
    )
  );

  const resolvedTenantId =
    tenantId ||
    bookings.find((b) => b?.tenantId)?.tenantId ||
    null;

  const [users, tenant] = await Promise.all([
    UserModel && creatorIds.length > 0
      ? UserModel.find({ _id: { $in: creatorIds } })
          .select("fullName username role branding.labHeading")
          .lean()
      : Promise.resolve([]),
    TenantModel && resolvedTenantId
      ? TenantModel.findById(resolvedTenantId)
          .select("name branding.labHeading")
          .lean()
      : Promise.resolve(null),
  ]);

  const userById = new Map((users || []).map((u) => [String(u._id), u]));

  return bookings.map((b) => {
    const ownerObj =
      b.createdBy && typeof b.createdBy === "object" && !b.createdBy._bsontype && (b.createdBy.fullName || b.createdBy.username)
        ? b.createdBy
        : userById.get(String(b.createdBy?._id || b.createdBy || "")) || null;

    const resolvedLab = resolveBookingLabName(b, { ownerUser: ownerObj, tenant });
    const resolvedAge = normalizeAgeText(b.year) || normalizeAgeText(b.age);

    return {
      ...b,
      ...(ownerObj ? { createdBy: ownerObj } : {}),
      year: resolvedAge,
      labName: cleanHeaderText(b.labName) || resolvedLab,
      resolvedLabName: resolvedLab,
    };
  });
};

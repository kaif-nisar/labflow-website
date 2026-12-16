import jwt from "jsonwebtoken";
import { createHash } from "node:crypto";

import { SuperAdmin } from "../src/models/superAdmin.model.js";
import { User } from "../src/models/user.model.js";
import { Tenant } from "../src/models/tenant.model.js";
import { asyncHandler } from "../src/utils/asyncHandler.js";
import { ApiError } from "../src/utils/apiError.js";
import { getNetworkAccessBlock } from "../src/utils/franchiseHierarchy.js";
import {
  hashRefreshToken,
  isRefreshTokenTracked,
  readRotatedRefreshToken,
  registerRefreshToken,
  rememberRotatedRefreshToken,
} from "../src/utils/refreshTokenRegistry.js";
import {
  AUTH_COOKIE_NAMES,
  AUTH_HEADER_NAMES,
  DEVICE_SESSION_SCHEME,
  LEGACY_AUTH_COOKIE_NAMES,
  accessTokenVerifyOptions,
  refreshTokenVerifyOptions,
} from "../src/config/auth.config.js";
import {
  cloneSnapshot,
  readThroughAuthSessionCache,
} from "../src/utils/authSessionCache.js";

const ACCESS_TOKEN_COOKIE = AUTH_COOKIE_NAMES.access;
const REFRESH_TOKEN_COOKIE = AUTH_COOKIE_NAMES.refresh;
const DEVICE_SESSION_HEADER = AUTH_HEADER_NAMES.deviceSession;

/** jwt.verify for access tokens: secret + issuer + audience + algorithm. */
const verifyAccessToken = (token) =>
  jwt.verify(token, process.env.SUPER_ADMIN_ACCESS_TOKEN_SECRET, accessTokenVerifyOptions());

/** jwt.verify for refresh tokens. */
const verifyRefreshToken = (token) =>
  jwt.verify(token, process.env.SUPER_ADMIN_REFRESH_TOKEN_SECRET, refreshTokenVerifyOptions());

const USER_SAFE_SELECT = "-password -refreshToken";
const SUPER_ADMIN_SAFE_SELECT = "-password -refreshToken";

const getTenantSubscriptionGate = (tenant) => {
  const subscription = tenant?.subscriptionPlan || {};
  const endDate = subscription?.endDate ? new Date(subscription.endDate) : null;
  const graceUntil = subscription?.gracePeriod?.graceUntil
    ? new Date(subscription.gracePeriod.graceUntil)
    : null;
  const effectiveEnd = graceUntil || endDate;
  const now = new Date();
  const expiredByDate = effectiveEnd ? now > effectiveEnd : false;
  const isActiveByFlag = subscription?.isActive === true;

  return {
    isLocked: !isActiveByFlag || expiredByDate,
    reason: !isActiveByFlag
      ? "Parent client subscription is inactive"
      : "Parent client subscription has expired",
  };
};

const canWriteDuringSubscriptionLock = (path) => {
  const allowPaths = [
    "/api/v1/user/create-order",
    "/api/v1/user/verify-payment",
    "/api/v1/user/renew-with-commission",
    "/api/v1/user/upload-upi-screenshot",
    "/api/v1/user/check-subscription",
    "/api/v1/user/ReportData",
    "/api/v1/user/ReportData-user",
    "/api/v1/user/report-download-check",
    "/api/v1/user/isreportready",
    "/api/v1/user/get-pdf",
    "/api/v1/user/get-pdf-user",
    "/api/v1/user/generate-barcode",
    "/api/v1/user/generate-qr",
    "/api/v1/user/getDoctorsSign",
    "/api/v1/user/templates",
    "/api/v1/user/adding-pdf-data",
    "/api/v1/user/theme-preference",
    "/api/v1/user/logout",
  ];

  return allowPaths.some((allowedPath) => {
    return path === allowedPath || path.startsWith(`${allowedPath}/`);
  });
};

const isReadIntentPath = (path) => {
  const safeKeywords = [
    "get",
    "fetch",
    "find",
    "all",
    "list",
    "search",
    "status",
    "report",
    "details",
    "dashboard",
  ];
  const pathLower = String(path || "").toLowerCase();
  return safeKeywords.some((key) => pathLower.includes(key));
};

const shouldBlockWriteOnExpiry = (req, gate) => {
  if (!gate?.isLocked) {
    return false;
  }

  const method = String(req.method || "").toUpperCase();
  const path = String(req.originalUrl || req.path || "").split("?")[0];

  if (["GET", "HEAD", "OPTIONS"].includes(method)) {
    return false;
  }

  if (canWriteDuringSubscriptionLock(path)) {
    return false;
  }

  if (method === "POST" && isReadIntentPath(path)) {
    return false;
  }

  return ["POST", "PUT", "PATCH", "DELETE"].includes(method);
};

const normalizeSessionType = (value) => {
  if (value === "superAdmin") {
    return "superAdmin";
  }

  if (value === "user") {
    return "user";
  }

  return "any";
};

const buildUnauthorizedError = (message, code = "UNAUTHORIZED") => {
  const error = new ApiError(401, message);
  error.code = code;
  return error;
};

const buildForbiddenError = (message, code = "FORBIDDEN") => {
  const error = new ApiError(403, message);
  error.code = code;
  return error;
};

/**
 * True only for problems caused by the presented JWT itself (expired, malformed,
 * wrong secret). Anything else - MongoDB timeouts, replica set elections, DNS
 * hiccups - must never be reported as "session expired", because the client
 * reacts to a 401 by clearing the cookies and sending the user back to login.
 */
export const isTokenValidationError = (error) => {
  const name = String(error?.name || "");

  return (
    error instanceof jwt.JsonWebTokenError ||
    error instanceof jwt.TokenExpiredError ||
    error instanceof jwt.NotBeforeError ||
    name === "JsonWebTokenError" ||
    name === "TokenExpiredError" ||
    name === "NotBeforeError"
  );
};

const extractBearerToken = (authorizationHeader = "") => {
  if (!authorizationHeader || !authorizationHeader.startsWith("Bearer ")) {
    return "";
  }

  return authorizationHeader.slice("Bearer ".length).trim();
};

const getAccessTokenFromRequest = (req) => {
  return (
    req.cookies?.[ACCESS_TOKEN_COOKIE] ||
    req.header(DEVICE_SESSION_HEADER) ||
    extractBearerToken(req.header("Authorization"))
  );
};

const getRefreshTokenFromRequest = (req) => {
  return (
    req.cookies?.[REFRESH_TOKEN_COOKIE] ||
    req.body?.refreshToken ||
    req.header(AUTH_HEADER_NAMES.refresh)
  );
};

const getUserPortalRole = (user) => {
  if (user?.role === "staff" && user?.parentRole) {
    return user.parentRole;
  }

  return user?.role || null;
};

const normalizeDeviceLimit = (value) => {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) {
    return 1;
  }

  return Math.min(4, Math.max(1, parsed));
};

const hashDeviceSessionToken = (token) => {
  return createHash("sha256").update(String(token || "")).digest("hex");
};

const getDeviceFingerprintFromRequest = (req) => {
  return String(
    req.header(AUTH_HEADER_NAMES.deviceFingerprint) ||
      req.body?.deviceFingerprint ||
      req.query?.deviceFingerprint ||
      ""
  ).trim();
};

const getClientIpAddress = (req) => {
  const forwardedFor = req.headers?.["x-forwarded-for"];
  if (forwardedFor) {
    return String(forwardedFor).split(",")[0].trim();
  }

  return String(req.ip || req.socket?.remoteAddress || "").trim();
};

const toFiniteNumber = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const normalizeLocationData = (locationData = {}) => {
  const latitude = toFiniteNumber(
    locationData.latitude ??
      locationData.lat ??
      locationData.coords?.latitude ??
      locationData.coords?.lat
  );
  const longitude = toFiniteNumber(
    locationData.longitude ??
      locationData.lng ??
      locationData.lon ??
      locationData.coords?.longitude ??
      locationData.coords?.lng ??
      locationData.coords?.lon
  );
  const city = String(locationData.city || locationData.town || locationData.village || "").trim();
  const state = String(locationData.state || locationData.region || "").trim();
  const country = String(locationData.country || locationData.countryName || "").trim();
  const label = String(
    locationData.label ||
      locationData.locationLabel ||
      [city, state, country].filter(Boolean).join(", ")
  ).trim();
  const source = String(locationData.source || locationData.provider || "").trim();

  const hasLocation =
    latitude !== null ||
    longitude !== null ||
    Boolean(city || state || country || label || source);

  if (!hasLocation) {
    return null;
  }

  return {
    latitude,
    longitude,
    city,
    state,
    country,
    label,
    source,
  };
};

const getLocationDataFromRequest = (req) => {
  const locationPayload =
    req.body?.locationData ||
    req.body?.location ||
    req.query?.locationData ||
    {};

  const headerLocation = normalizeLocationData({
    latitude: req.header("x-location-latitude") || req.header("x-latitude"),
    longitude: req.header("x-location-longitude") || req.header("x-longitude"),
    city: req.header("x-location-city"),
    state: req.header("x-location-state"),
    country: req.header("x-location-country"),
    label: req.header("x-location-label"),
    source: req.header("x-location-source"),
  });

  const bodyLocation = normalizeLocationData(locationPayload);
  return bodyLocation || headerLocation;
};

const getActiveDeviceSessions = (user) => {
  return Array.isArray(user?.active_sessions) ? user.active_sessions : [];
};

const getDeviceSessionMatch = (user, sessionToken) => {
  const sessionHash = hashDeviceSessionToken(sessionToken);
  return getActiveDeviceSessions(user).find(
    (entry) => String(entry?.session_token || "") === sessionHash
  );
};

/** When the token stops being valid (its "exp" claim), or null. */
const getTokenExpiryDate = (token) => {
  const decoded = jwt.decode(token);
  return decoded?.exp ? new Date(decoded.exp * 1000) : null;
};

const buildDeviceSessionRecord = ({
  accessToken,
  refreshToken,
  deviceFingerprint,
  ipAddress,
  userAgent,
  expiresAt,
  location,
}) => {
  return {
    session_token: hashDeviceSessionToken(accessToken),
    refresh_token_hash: refreshToken ? hashRefreshToken(refreshToken) : "",
    scheme: DEVICE_SESSION_SCHEME,
    device_fingerprint: String(deviceFingerprint || "").trim(),
    last_activity_at: new Date(),
    ip_address: String(ipAddress || "").trim(),
    user_agent: String(userAgent || "").trim(),
    ...(location ? { location } : {}),
    expires_at: expiresAt ? new Date(expiresAt) : null,
  };
};

// "Last seen" bookkeeping of a device session (time, IP, fingerprint, location).
// It used to be an awaited write on EVERY authenticated request - every API call
// and every portal JS/CSS/HTML file - which made it the biggest source of writes
// in production. Now: at most one write per device session per minute, not
// awaited, and through the raw driver because no auth decision reads these
// fields (so it does not need to empty the session cache).
const ACTIVITY_WRITE_INTERVAL_MS = 60 * 1000;
const lastActivityWriteAt = new Map();

const recordDeviceSessionActivity = (userId, sessionHash, req) => {
  const now = Date.now();
  if (now - (lastActivityWriteAt.get(sessionHash) || 0) < ACTIVITY_WRITE_INTERVAL_MS) {
    return;
  }
  if (lastActivityWriteAt.size > 20000) {
    lastActivityWriteAt.clear();
  }
  lastActivityWriteAt.set(sessionHash, now);

  const deviceFingerprint = getDeviceFingerprintFromRequest(req);
  const location = getLocationDataFromRequest(req);

  User.collection
    .updateOne(
      { _id: userId, "active_sessions.session_token": sessionHash },
      {
        $set: {
          "active_sessions.$.last_activity_at": new Date(now),
          "active_sessions.$.ip_address": getClientIpAddress(req),
          ...(deviceFingerprint
            ? { "active_sessions.$.device_fingerprint": deviceFingerprint }
            : {}),
          ...(location ? { "active_sessions.$.location": location } : {}),
        },
      }
    )
    .catch((error) => {
      lastActivityWriteAt.delete(sessionHash);
      console.error("Device session activity update failed:", error?.message || error);
    });
};

// A session is dead when its access token expired, or when it was created for
// the token format used before iss/aud (such tokens can never sign in again).
const isDeadDeviceSession = (session, now) => {
  if (Number(session?.scheme) !== DEVICE_SESSION_SCHEME) {
    return true;
  }
  if (!session?.expires_at) {
    return false;
  }
  const expiresAt = new Date(session.expires_at).getTime();
  return Number.isFinite(expiresAt) ? expiresAt <= now : false;
};

const pruneExpiredDeviceSessions = async (user) => {
  const sessions = getActiveDeviceSessions(user);
  const now = Date.now();
  const filtered = sessions.filter((session) => !isDeadDeviceSession(session, now));

  if (filtered.length === sessions.length) {
    return user;
  }

  // $pull (not $set of the whole array) so a session another device added a
  // moment ago is never overwritten by this request's copy of the list.
  await User.updateOne(
    { _id: user._id },
    {
      $pull: {
        active_sessions: {
          $or: [
            { scheme: { $ne: DEVICE_SESSION_SCHEME } },
            { expires_at: { $lte: new Date(now) } },
          ],
        },
      },
    }
  );
  user.active_sessions = filtered;
  return user;
};

// The device check always uses the token that was actually verified, so a
// stale copy sent in another place (header, Bearer) can never decide it.
const validateUserDeviceSession = async (req, user, sessionToken = getAccessTokenFromRequest(req)) => {
  if (!user) {
    throw buildUnauthorizedError("Unauthorized request", "ACCESS_TOKEN_REQUIRED");
  }

  if (user.is_device_restriction_enabled === false) {
    return {
      restricted: false,
      matchedSession: null,
    };
  }

  if (!sessionToken) {
    throw buildUnauthorizedError(
      "Access token is required",
      "ACCESS_TOKEN_REQUIRED"
    );
  }

  await pruneExpiredDeviceSessions(user);

  const matchedSession = getDeviceSessionMatch(user, sessionToken);
  if (!matchedSession) {
    const error = buildUnauthorizedError(
      "This session has been revoked. Please sign in again.",
      "DEVICE_SESSION_INVALIDATED"
    );
    error.clearAuth = true;
    throw error;
  }

  recordDeviceSessionActivity(user._id, matchedSession.session_token, req);

  return {
    restricted: true,
    matchedSession,
  };
};

export const prepareUserDeviceSession = async (
  user,
  { accessToken, refreshToken, deviceFingerprint, ipAddress, userAgent, expiresAt, location, setFields = {} }
) => {
  const limit = normalizeDeviceLimit(user?.max_allowed_devices);
  const prunedUser = await pruneExpiredDeviceSessions(user);
  const sessions = getActiveDeviceSessions(prunedUser);

  if (prunedUser?.is_device_restriction_enabled !== false && sessions.length >= limit) {
    throw buildForbiddenError(
      "Device limit exceeded",
      "DEVICE_LIMIT_EXCEEDED"
    );
  }

  const sessionRecord = buildDeviceSessionRecord({
    accessToken,
    refreshToken,
    deviceFingerprint,
    ipAddress,
    userAgent,
    expiresAt,
    location,
  });

  await User.updateOne(
    { _id: prunedUser._id },
    {
      $set: {
        lastLogin: new Date(),
        ...setFields,
      },
      $push: {
        active_sessions: sessionRecord,
      },
    }
  );

  return sessionRecord;
};

/**
 * Token refresh: moves this device's session to the new token pair.
 *
 * Before this, a refresh issued a new access token but left the device session
 * pointing at the old one, so ~24 h after login every device-restricted user
 * (207 of 212 accounts) was treated as "revoked" and sent back to the password
 * form - the "logged out every day" complaint.
 *
 * Returns false when the device has lost its slot (its session expired and the
 * account's device limit is now used by other devices): the user must sign in
 * again, exactly as a fresh login on this device would require.
 */
const moveDeviceSessionToRotatedTokens = async (
  user,
  { previousRefreshToken, accessToken, refreshToken, req }
) => {
  const record = buildDeviceSessionRecord({
    accessToken,
    refreshToken,
    deviceFingerprint: req ? getDeviceFingerprintFromRequest(req) : "",
    ipAddress: req ? getClientIpAddress(req) : "",
    userAgent: req ? String(req.headers?.["user-agent"] || "").trim() : "",
    expiresAt: getTokenExpiryDate(accessToken),
    location: req ? getLocationDataFromRequest(req) : null,
  });

  const moved = await User.updateOne(
    {
      _id: user._id,
      active_sessions: {
        $elemMatch: {
          refresh_token_hash: hashRefreshToken(previousRefreshToken),
          scheme: DEVICE_SESSION_SCHEME,
        },
      },
    },
    {
      $set: {
        "active_sessions.$.session_token": record.session_token,
        "active_sessions.$.refresh_token_hash": record.refresh_token_hash,
        "active_sessions.$.expires_at": record.expires_at,
        "active_sessions.$.last_activity_at": record.last_activity_at,
        ...(record.ip_address ? { "active_sessions.$.ip_address": record.ip_address } : {}),
        ...(record.user_agent ? { "active_sessions.$.user_agent": record.user_agent } : {}),
        ...(record.device_fingerprint
          ? { "active_sessions.$.device_fingerprint": record.device_fingerprint }
          : {}),
      },
    }
  );

  if (moved.matchedCount > 0) {
    return true;
  }

  // The session is gone (pruned after its access token expired). Take a slot
  // again if the device limit allows it - checked atomically, so two devices
  // can never both squeeze into the last slot.
  await pruneExpiredDeviceSessions(user);
  const restricted = user.is_device_restriction_enabled !== false;
  const limit = normalizeDeviceLimit(user.max_allowed_devices);
  const added = await User.updateOne(
    {
      _id: user._id,
      ...(restricted ? { [`active_sessions.${limit - 1}`]: { $exists: false } } : {}),
    },
    { $push: { active_sessions: record } }
  );

  return added.matchedCount > 0;
};

export const replaceUserDeviceSessionToken = async (
  userId,
  previousAccessToken,
  nextAccessToken,
  { deviceFingerprint, ipAddress, userAgent, expiresAt, location } = {}
) => {
  if (!previousAccessToken) {
    return null;
  }

  const previousHash = hashDeviceSessionToken(previousAccessToken);
  const nextRecord = buildDeviceSessionRecord({
    accessToken: nextAccessToken,
    deviceFingerprint,
    ipAddress,
    userAgent,
    expiresAt,
    location,
  });

  const result = await User.updateOne(
    { _id: userId, "active_sessions.session_token": previousHash },
    {
      $set: {
        "active_sessions.$.session_token": nextRecord.session_token,
        "active_sessions.$.device_fingerprint": nextRecord.device_fingerprint,
        "active_sessions.$.last_activity_at": nextRecord.last_activity_at,
        "active_sessions.$.ip_address": nextRecord.ip_address,
        "active_sessions.$.user_agent": nextRecord.user_agent,
        ...(location ? { "active_sessions.$.location": nextRecord.location } : {}),
        "active_sessions.$.expires_at": nextRecord.expires_at,
      },
    }
  );

  return result;
};

export const removeUserDeviceSession = async (userId, accessToken) => {
  if (!accessToken) {
    return null;
  }

  return User.updateOne(
    { _id: userId },
    {
      $pull: {
        active_sessions: {
          session_token: hashDeviceSessionToken(accessToken),
        },
      },
    }
  );
};

export const purgeUserDeviceSessions = async (userId) => {
  return User.updateOne(
    { _id: userId },
    {
      $set: {
        active_sessions: [],
      },
    }
  );
};

export const trimUserDeviceSessionsToLimit = async (userId, limit) => {
  const user = await User.findById(userId).select("active_sessions");
  if (!user) {
    return null;
  }

  const normalizedLimit = normalizeDeviceLimit(limit);
  const sortedSessions = [...getActiveDeviceSessions(user)].sort((left, right) => {
    const leftTime = new Date(left?.last_activity_at || 0).getTime();
    const rightTime = new Date(right?.last_activity_at || 0).getTime();
    return rightTime - leftTime;
  });

  const trimmedSessions = sortedSessions.slice(0, normalizedLimit);
  await User.updateOne(
    { _id: userId },
    {
      $set: {
        active_sessions: trimmedSessions,
      },
    }
  );

  return trimmedSessions;
};

export const getSessionTokenHash = (sessionToken) => hashDeviceSessionToken(sessionToken);
export const resolveLocationDataFromRequest = (req) => getLocationDataFromRequest(req);

const DEFAULT_ACCESS_TOKEN_EXPIRY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_REFRESH_TOKEN_EXPIRY_MS = 10 * 24 * 60 * 60 * 1000;

/**
 * Converts a JWT style duration ("1d", "12h", "30m", "900s") into milliseconds
 * so the auth cookies expire together with the tokens they carry. Without a
 * maxAge the browser treated the portal login as a session cookie, and every
 * browser restart / mobile tab cleanup silently logged the user out.
 */
export const parseTokenDurationToMs = (value, fallbackMs) => {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 0 ? value * 1000 : fallbackMs;
  }

  const match = String(value ?? "")
    .trim()
    .match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w)?$/i);

  if (!match) {
    return fallbackMs;
  }

  const unitMs = {
    ms: 1,
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
    w: 7 * 24 * 60 * 60 * 1000,
  };

  const amount = Number.parseFloat(match[1]);
  const resolved = amount * (unitMs[String(match[2] || "ms").toLowerCase()] || 1);

  return Number.isFinite(resolved) && resolved > 0 ? Math.floor(resolved) : fallbackMs;
};

export const getAuthCookieOptions = () => {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: process.env.NODE_ENV === "production" ? "none" : "lax",
    path: "/",
  };
};

export const getAccessTokenCookieOptions = () => ({
  ...getAuthCookieOptions(),
  maxAge: parseTokenDurationToMs(
    process.env.ACCESS_TOKEN_EXPIRY,
    DEFAULT_ACCESS_TOKEN_EXPIRY_MS
  ),
});

export const getRefreshTokenCookieOptions = () => ({
  ...getAuthCookieOptions(),
  maxAge: parseTokenDurationToMs(
    process.env.REFRESH_TOKEN_EXPIRY,
    DEFAULT_REFRESH_TOKEN_EXPIRY_MS
  ),
});

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

// Old cookie names are only expired on this app's own domain names. On
// localhost, a dotless host or a bare IP (dev machines, LAN testing), another
// app on another port may own cookies with those names: cookies ignore ports.
const isNamedPublicHost = (hostname) => {
  const host = String(hostname || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || LOCAL_HOSTNAMES.has(host) || host.endsWith(".localhost") || !host.includes(".")) return false;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":")) return false;
  return true;
};

/**
 * Expires the cookies of the old generic names ("accessToken"/"refreshToken")
 * that this site used before the rename, so browsers drop them. Only done on a
 * named domain (see isNamedPublicHost): the other copy of this app may own
 * those names on a shared dev or LAN host.
 */
export const clearLegacyAuthCookies = (res) => {
  const req = res?.req;
  if (!req?.cookies || !isNamedPublicHost(req.hostname)) {
    return res;
  }
  for (const name of LEGACY_AUTH_COOKIE_NAMES) {
    if (name !== ACCESS_TOKEN_COOKIE && name !== REFRESH_TOKEN_COOKIE && req.cookies[name] !== undefined) {
      res.clearCookie(name, { ...getAuthCookieOptions(), maxAge: 0, expires: new Date(0) });
    }
  }
  return res;
};

export const applyAuthCookiesToResponse = (res, tokens) => {
  if (!tokens?.accessToken && !tokens?.refreshToken) {
    return res;
  }

  if (tokens.accessToken) {
    res.cookie(ACCESS_TOKEN_COOKIE, tokens.accessToken, getAccessTokenCookieOptions());
  }

  if (tokens.refreshToken) {
    res.cookie(REFRESH_TOKEN_COOKIE, tokens.refreshToken, getRefreshTokenCookieOptions());
  }

  clearLegacyAuthCookies(res);
  return res;
};

export const clearAuthCookies = (res) => {
  res.clearCookie(ACCESS_TOKEN_COOKIE, {
    ...getAccessTokenCookieOptions(),
    maxAge: 0,
    expires: new Date(0),
  });
  res.clearCookie(REFRESH_TOKEN_COOKIE, {
    ...getRefreshTokenCookieOptions(),
    maxAge: 0,
    expires: new Date(0),
  });
  clearLegacyAuthCookies(res);

  return res;
};

/** The access/refresh tokens this request carries (same sources the middleware reads). */
export const readAuthTokensFromRequest = (req) => ({
  accessToken: getAccessTokenFromRequest(req) || null,
  refreshToken: getRefreshTokenFromRequest(req) || null,
});

const setAuthCookies = (res, tokens) => applyAuthCookiesToResponse(res, tokens);

// The session user (loaded on every authenticated request) skips the activity
// log: it is only read by the activity pages, which query it themselves, and it
// is by far the largest part of a user document (several MB for busy staff).
// Activities are only ever added with atomic $push updates, so a session
// document without them can still be saved safely.
const USER_SESSION_SELECT = "-password -refreshToken -activities";

const USER_SESSION_PROJECTION = { password: 0, refreshToken: 0, activities: 0 };
const SUPER_ADMIN_SESSION_PROJECTION = { password: 0, refreshToken: 0 };

// The documents behind req.user are read through a short-lived cache (see
// src/utils/authSessionCache.js for the invalidation rules). Each request gets
// its OWN Mongoose document, rebuilt from the cached snapshot, with the same
// populated creator / tenant / tenant admin as a direct query would give.
const loadUserSession = async (userId) => {
  if (!userId) {
    return null;
  }

  const snapshot = await readThroughAuthSessionCache(`user:${userId}`, () =>
    User.findById(userId)
      .select(USER_SESSION_SELECT)
      .populate({ path: "createdBy", select: USER_SESSION_SELECT })
      .populate({
        path: "tenantId",
        populate: {
          path: "adminDetails.userId",
          select: USER_SESSION_SELECT,
        },
      })
      .lean()
  );

  return snapshot ? hydrateUserSessionSnapshot(snapshot) : null;
};

const isPopulatedValue = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value) && !value._bsontype && value._id !== undefined;

// Rebuilds the populated session document from a cached snapshot. The nested
// users are hydrated with the same projection the populate used, so the result
// is the same document a direct query gives (no defaults on excluded paths).
function hydrateUserSessionSnapshot(rawSnapshot) {
  const snapshot = cloneSnapshot(rawSnapshot);
  if (isPopulatedValue(snapshot.createdBy)) {
    snapshot.createdBy = User.hydrate(snapshot.createdBy, USER_SESSION_PROJECTION);
  }
  if (isPopulatedValue(snapshot.tenantId)) {
    const tenant = snapshot.tenantId;
    if (isPopulatedValue(tenant.adminDetails?.userId)) {
      tenant.adminDetails.userId = User.hydrate(tenant.adminDetails.userId, USER_SESSION_PROJECTION);
    }
    snapshot.tenantId = Tenant.hydrate(tenant, null, { hydratedPopulatedDocs: true });
  }
  return User.hydrate(snapshot, USER_SESSION_PROJECTION, { hydratedPopulatedDocs: true });
}

const loadSuperAdminSession = async (superAdminId) => {
  if (!superAdminId) {
    return null;
  }

  const snapshot = await readThroughAuthSessionCache(`superAdmin:${superAdminId}`, () =>
    SuperAdmin.findById(superAdminId).select(SUPER_ADMIN_SAFE_SELECT).lean()
  );

  return snapshot
    ? SuperAdmin.hydrate(cloneSnapshot(snapshot), SUPER_ADMIN_SESSION_PROJECTION)
    : null;
};

/** Cached super admin loader, shared with middlewares/superAdminMiddleware.js. */
export const loadSuperAdminPrincipal = loadSuperAdminSession;

/**
 * The same user session /api/session would resolve right after a login, so the
 * login response can carry it (one round trip less) - and the cache is warm for
 * the portal's first requests.
 */
export const loadUserPortalSession = async (userId) => {
  const user = await loadUserSession(userId);
  if (!user) {
    return null;
  }
  return {
    kind: "user",
    user,
    portalRole: getUserPortalRole(user),
    redirectTo: buildPortalRedirectPath("user", user),
  };
};

// Session rotation needs the stored refresh token, which the "safe" selects
// above strip out. Rotating with the safe loader compared `undefined` against
// the presented token, so a refresh could never succeed and every portal died
// with "session expired" as soon as its 24h access token expired.
// These documents stay server side - the payload sent to the browser is always
// re-read with the safe loaders.
const loadUserSessionForRotation = async (userId) => {
  // The activity log is never needed here (and is only ever changed with atomic
  // $push updates, so saving a document without it is safe).
  return User.findById(userId).select("-password -activities");
};

const loadSuperAdminSessionForRotation = async (superAdminId) => {
  return SuperAdmin.findById(superAdminId).select("-password");
};

/** Home page of a portal user (used for redirects after login / session restore). */
export const getPortalHomePath = (kind, principal) => buildPortalRedirectPath(kind, principal);

function buildPortalRedirectPath(kind, principal) {
  if (kind === "superAdmin") {
    return "/superAdmin/superAdmin.html";
  }

  switch (getUserPortalRole(principal)) {
    case "admin":
      return "/admin/admin.html";
    case "superFranchisee":
      return "/superFranchisee/superFranchisee.html";
    case "franchisee":
      return "/franchisee/franchisee.html";
    case "subFranchisee":
      return "/subFranchisee/subFranchisee.html";
    default:
      return "/franchiseelogin.html";
  }
}

const resolveAccessSession = async (accessToken, type, strict, req = null) => {
  if (!accessToken) {
    return null;
  }

  try {
    const decodedToken = verifyAccessToken(accessToken);

    const accessKind = decodedToken?.role === "superAdmin" ? "superAdmin" : "user";

    // Industry-standard role isolation: a superAdmin token can ONLY resolve a
    // superAdmin session, and a user token can ONLY resolve a user session.
    // `strict: false` only permits fallback when `type` is "any", never across roles.
    let candidates = [];

    if (type === "superAdmin") {
      candidates = ["superAdmin"];
    } else if (type === "user") {
      candidates = ["user"];
    } else {
      // type === "any"
      candidates = [accessKind];
    }

    for (const candidate of candidates) {
      if (candidate === "any") {
        continue;
      }

      if (candidate === "superAdmin") {
        const superAdmin = await loadSuperAdminSession(decodedToken?._id);
        if (superAdmin) {
          return {
            kind: "superAdmin",
            principal: superAdmin,
            superAdmin,
            portalRole: "superAdmin",
            redirectTo: buildPortalRedirectPath("superAdmin", superAdmin),
            tokens: null,
          };
        }
      }

      if (candidate === "user") {
        const user = await loadUserSession(decodedToken?._id);
        if (user) {
          const deviceSessionResult = await validateUserDeviceSession(
            req || {
              header: () => "",
              cookies: {},
              body: {},
              query: {},
              headers: {},
              ip: "",
              socket: {},
            },
            user,
            accessToken
          ).catch((error) => {
            if (error?.code === "DEVICE_SESSION_INVALIDATED") {
              return { revoked: true };
            }
            return null;
          });

          if (deviceSessionResult?.revoked) {
            return {
              kind: "user",
              principal: user,
              user,
              portalRole: getUserPortalRole(user),
              redirectTo: buildPortalRedirectPath("user", user),
              tokens: null,
              revoked: true,
            };
          }

          return {
            kind: "user",
            principal: user,
            user,
            portalRole: getUserPortalRole(user),
            redirectTo: buildPortalRedirectPath("user", user),
            tokens: null,
          };
        }
      }
    }
  } catch (error) {
    if (isTokenValidationError(error)) {
      // Expired / malformed access token: no access session, but the refresh
      // cookie may still restore this portal session.
      return null;
    }

    // A database outage or timeout must never be reported as "session expired".
    throw error;
  }

  return null;
};

const rotateUserSessionFromRefreshToken = async (refreshToken, req = null) => {
  const decodedToken = verifyRefreshToken(refreshToken);

  const user = await loadUserSessionForRotation(decodedToken?._id);

  if (!user) {
    return null;
  }

  // Two tabs (or one retried request) can present the same refresh token at the
  // same moment. Replaying the already rotated session keeps both tabs signed
  // in instead of invalidating the cookie of the losing request.
  const replayedSession = readRotatedRefreshToken(refreshToken);

  if (replayedSession) {
    return replayedSession;
  }

  if (!isRefreshTokenTracked(user, refreshToken)) {
    return null;
  }

  const accessToken = user.generateAccessToken();
  const nextRefreshToken = user.generateRefreshToken();

  // Move this device's session to the new tokens BEFORE handing them out: an
  // access token without a device session is rejected as "revoked".
  const sessionMoved = await moveDeviceSessionToRotatedTokens(user, {
    previousRefreshToken: refreshToken,
    accessToken,
    refreshToken: nextRefreshToken,
    req,
  });

  if (!sessionMoved) {
    return null;
  }

  registerRefreshToken(user, nextRefreshToken);
  await user.save({ validateBeforeSave: false });

  const refreshedUser = await loadUserSession(user._id);

  const session = {
    kind: "user",
    principal: refreshedUser,
    user: refreshedUser,
    portalRole: getUserPortalRole(refreshedUser),
    redirectTo: buildPortalRedirectPath("user", refreshedUser),
    tokens: {
      accessToken,
      refreshToken: nextRefreshToken,
    },
  };

  rememberRotatedRefreshToken(refreshToken, session);

  return session;
};

const rotateSuperAdminSessionFromRefreshToken = async (refreshToken) => {
  const decodedToken = verifyRefreshToken(refreshToken);

  const superAdmin = await loadSuperAdminSessionForRotation(decodedToken?._id);

  if (!superAdmin) {
    return null;
  }

  const replayedSession = readRotatedRefreshToken(refreshToken);

  if (replayedSession) {
    return replayedSession;
  }

  if (!isRefreshTokenTracked(superAdmin, refreshToken)) {
    return null;
  }

  const accessToken = superAdmin.generateAccessToken();
  const nextRefreshToken = superAdmin.generateRefreshToken();

  registerRefreshToken(superAdmin, nextRefreshToken);
  await superAdmin.save({ validateBeforeSave: false });

  const refreshedSuperAdmin = await loadSuperAdminSession(superAdmin._id);

  const session = {
    kind: "superAdmin",
    principal: refreshedSuperAdmin,
    superAdmin: refreshedSuperAdmin,
    portalRole: "superAdmin",
    redirectTo: buildPortalRedirectPath("superAdmin", refreshedSuperAdmin),
    tokens: {
      accessToken,
      refreshToken: nextRefreshToken,
    },
  };

  rememberRotatedRefreshToken(refreshToken, session);

  return session;
};

const resolveRefreshSession = async (refreshToken, type, strict, req = null) => {
  if (!refreshToken) {
    return null;
  }

  // Same role-isolation rule as resolveAccessSession: a "user" request is never
  // satisfied by a superAdmin refresh token and vice versa. Attempting to
  // decrypt a superAdmin refresh token with the user's path would throw anyway,
  // so we only try the matching role for the requested type.
  let candidates = [];

  if (type === "superAdmin") {
    candidates = ["superAdmin"];
  } else if (type === "user") {
    candidates = ["user"];
  } else {
    // type === "any": try user first (most common), then superAdmin.
    candidates = ["user", "superAdmin"];
  }

  for (const candidate of candidates) {
    try {
      if (candidate === "user") {
        const userSession = await rotateUserSessionFromRefreshToken(refreshToken, req);
        if (userSession) {
          return userSession;
        }
      }

      if (candidate === "superAdmin") {
        const superAdminSession =
          await rotateSuperAdminSessionFromRefreshToken(refreshToken);
        if (superAdminSession) {
          return superAdminSession;
        }
      }
    } catch (error) {
      if (!isTokenValidationError(error)) {
        throw error;
      }

      continue;
    }
  }

  return null;
};

export const resolvePortalSession = async (
  req,
  { type = "any", strict = false, allowRefresh = false } = {}
) => {
  const normalizedType = normalizeSessionType(type);
  const accessToken = getAccessTokenFromRequest(req);
  const refreshToken = getRefreshTokenFromRequest(req);

  const accessSession = await resolveAccessSession(
    accessToken,
    normalizedType,
    strict,
    req
  );

  if (accessSession) {
    if (accessSession.revoked) {
      return null;
    }
    return accessSession;
  }

  if (!allowRefresh) {
    return null;
  }

  const refreshSession = await resolveRefreshSession(
    refreshToken,
    normalizedType,
    strict,
    req
  );

  return refreshSession || null;
};

export const applyPortalSessionCookies = (res, session) => {
  setAuthCookies(res, session?.tokens);
  return res;
};

const requireUserAccess = async (req) => {
  const accessToken = getAccessTokenFromRequest(req);

  if (!accessToken) {
    throw buildUnauthorizedError("Access token is required", "ACCESS_TOKEN_REQUIRED");
  }

  try {
    const decodedToken = verifyAccessToken(accessToken);

    // If token indicates superAdmin role, resolve superAdmin directly
    if (decodedToken?.role === "superAdmin") {
      const superAdmin = await loadSuperAdminSession(decodedToken?._id);
      if (superAdmin) {
        return superAdmin;
      }
    }

    const user = await loadUserSession(decodedToken?._id);

    if (!user) {
      // Fallback check in superAdmin collection in case role was omitted from token
      const superAdmin = await loadSuperAdminSession(decodedToken?._id);
      if (superAdmin) {
        return superAdmin;
      }
      throw buildUnauthorizedError("Invalid or expired token", "INVALID_TOKEN");
    }

    return user;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    throw buildUnauthorizedError(
      "Unauthorized: Invalid or expired token",
      "INVALID_TOKEN"
    );
  }
};

const requireSuperAdminAccess = async (req) => {
  const accessToken = getAccessTokenFromRequest(req);

  if (!accessToken) {
    throw buildUnauthorizedError("Unauthorized request", "ACCESS_TOKEN_REQUIRED");
  }

  try {
    const decodedToken = verifyAccessToken(accessToken);

    const superAdmin = await loadSuperAdminSession(decodedToken?._id);

    if (!superAdmin) {
      throw buildUnauthorizedError("Invalid access token", "INVALID_TOKEN");
    }

    return superAdmin;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }

    throw buildUnauthorizedError(
      error?.message || "Invalid access token",
      "INVALID_TOKEN"
    );
  }
};

export const verifySuperAdmin = asyncHandler(async (req, res, next) => {
  const superAdmin = await requireSuperAdminAccess(req);
  req.superAdmin = superAdmin;
  req.user = superAdmin;
  next();
});

const verifyJWT = asyncHandler(async (req, res, next) => {
  const user = await requireUserAccess(req);

  // SuperAdmin has global administrative privileges and no tenant subscription locks
  if (user?.role === "superAdmin") {
    req.user = user;
    req.superAdmin = user;
    return next();
  }

  const gate = getTenantSubscriptionGate(user.tenantId);

  await validateUserDeviceSession(req, user, getAccessTokenFromRequest(req));

  // A deactivated franchise account (or one whose parent network account is
  // deactivated) and deactivated staff lose access at once, not only at the
  // next login. 401 + clearAuth sends the portal back to its login page.
  const networkBlock = await getNetworkAccessBlock(user);
  if (networkBlock) {
    const error = buildUnauthorizedError(networkBlock, "ACCOUNT_DEACTIVATED");
    error.clearAuth = true;
    throw error;
  }

  if (shouldBlockWriteOnExpiry(req, gate)) {
    const error = buildForbiddenError(
      "Subscription expired. Write actions are locked until recharge.",
      "SUBSCRIPTION_LOCKED"
    );
    error.subscriptionLocked = true;
    error.reason = gate.reason;
    throw error;
  }

  req.user = user;
  next();
});

/**
 * Portal page (GET *.html under /admin, /franchisee, /superAdmin, ...) whose
 * access token has expired while its refresh token is still valid: refresh right
 * here and serve the page. Before, the page answered 401 -> redirect to the login
 * page -> /api/session refresh -> redirect back to the page: three extra round
 * trips and a login page flashing up every morning.
 * It never blocks a request: on any problem the normal checks that follow decide.
 */
export const refreshExpiredPortalPageSession = (type = "user") => async (req, res, next) => {
  if (req.method !== "GET" || !/\.html?$/i.test(req.path || "")) {
    return next();
  }

  const refreshToken = req.cookies?.[REFRESH_TOKEN_COOKIE];
  if (!refreshToken) {
    return next();
  }

  const accessToken = getAccessTokenFromRequest(req);
  if (accessToken) {
    try {
      verifyAccessToken(accessToken);
      return next();
    } catch (error) {
      if (!isTokenValidationError(error)) {
        return next();
      }
    }
  }

  try {
    const session = await resolveRefreshSession(refreshToken, normalizeSessionType(type), true, req);
    if (session?.tokens?.accessToken) {
      applyAuthCookiesToResponse(res, session.tokens);
      req.cookies[ACCESS_TOKEN_COOKIE] = session.tokens.accessToken;
      req.cookies[REFRESH_TOKEN_COOKIE] = session.tokens.refreshToken;
    }
  } catch (error) {
    if (!isTokenValidationError(error)) {
      console.error("Portal page session refresh failed:", error?.message || error);
    }
  }

  return next();
};

export { verifyJWT };

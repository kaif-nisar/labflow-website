import { asyncHandler } from "../utils/asyncHandler.js";
import { ApiError } from "../utils/apiError.js";
import { ApiResponse } from "../utils/ApiResponse.js";
import { Ledger } from "../models/ledger.model.js";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import { unitdb } from "../models/category.model.js";
import { User } from "../models/user.model.js";
import { SuperAdmin } from "../models/superAdmin.model.js";
import { Staff } from "../models/staff.model.js";
import { Tenant } from "../models/tenant.model.js";
import { registerRefreshToken } from "../utils/refreshTokenRegistry.js";
import {
  prepareUserDeviceSession,
  removeUserDeviceSession,
  replaceUserDeviceSessionToken,
  getSessionTokenHash,
  applyAuthCookiesToResponse,
  clearAuthCookies,
  resolveLocationDataFromRequest,
  loadUserPortalSession,
} from "../../middlewares/auth.middleware.js";
import { toSafeSessionUser } from "../utils/sessionPayload.js";
import { AUTH_COOKIE_NAMES, AUTH_HEADER_NAMES, refreshTokenVerifyOptions } from "../config/auth.config.js";
import {
  CHILD_ROLE_BY_PARENT,
  ROLE_LABELS,
  SECRET_USER_FIELDS,
  childRoleFor,
  escapeRegex,
  findInactiveAncestor,
  getDownlineIds,
  loadManagedUser,
  resolvePrincipal,
  sendApiError,
} from "../utils/franchiseHierarchy.js";
import { topUpLabWallet, transferWithinNetwork } from "../utils/walletTransfer.js";

const isChildHierarchyRole = (role, parentRole) => {
  const childRoles = ["superFranchisee", "franchisee", "subFranchisee"];
  if (childRoles.includes(String(role || ""))) return true;
  if (String(role || "") === "staff" && childRoles.includes(String(parentRole || ""))) return true;
  return false;
};

const isTenantSubscriptionLocked = (tenant) => {
  const subscription = tenant?.subscriptionPlan || {};
  const endDate = subscription?.endDate ? new Date(subscription.endDate) : null;
  const graceUntil = subscription?.gracePeriod?.graceUntil
    ? new Date(subscription.gracePeriod.graceUntil)
    : null;
  const effectiveEnd = graceUntil || endDate;
  const expiredByDate = effectiveEnd ? new Date() > effectiveEnd : false;
  const isActiveByFlag = subscription?.isActive === true;
  return !isActiveByFlag || expiredByDate;
};
// generate accessToken and refreshToken for user to close session
const generateAccessAndRefreshToken = async (userId) => {
  try {
    const user = await User.findById(userId);
    const accessToken = user.generateAccessToken();
    const refreshToken = user.generateRefreshToken();
    // save refresh token in data base (multi-device safe list)

    registerRefreshToken(user, refreshToken);
    await user.save({ validateBeforeSave: false });

    return { accessToken, refreshToken };
  } catch (error) {
    throw new ApiError(
      501,
      "something went wrong while generating access and refresh token"
    );
  }
};
// User registration Session

const registerUser = asyncHandler(async (req, res) => {
  const {
    fullName,
    email,
    username,
    password,
    state,
    city,
    district,
    postOffice,
    pinCode,
    address,
    phoneNo,
    role,
  } = req.body;
  if (
    [fullName, email, username, password, phoneNo].some(
      (field) => field?.trim() === ""
    )
  ) {
    throw new ApiError(400, "All fields are required");
  }

  const alreadyExist = await User.findOne({
    $or: [{ username }, { email }],
  });
  if (alreadyExist) {
    throw new ApiError(409, "your username and email already exist");
  }
  const user = await User.create({
    fullName,
    username,
    password,
    email,
    role: "admin",
    state,
    city,
    district,
    postOffice,
    pinCode,
    address,
    phoneNo,
    wallet: role == "admin" ? 1000000 : 0,
  });
  const createdUser = await User.findById(user._id).select(
    "-password -refreshToken"
  );
  if (!createdUser) {
    throw new ApiError(500, "Something went wrong registring the new user");
  }
  return res
    .status(201)
    .json(new ApiResponse(200, createdUser, "user registerd"));
});

// User login session

// ✅ 1. UPDATED LOGIN CONTROLLER - Subscription check at login
const loginUser = asyncHandler(async (req, res) => {
  const { username, email, password } = req.body;

  // Ensure either username or email is provided
  if (!(username || email)) {
    return res.status(400).json({ message: "Email or username is required." });
  }

  // Find user by username or email
  // The activity log is not needed to sign in (logActivity appends with $push)
  // and is by far the largest part of a staff document.
  const user = await User.findOne({
    $or: [{ username }, { email }],
  })
    .select("-activities")
    .populate({
      path: "createdBy",
      select: "role tenantId",
    });

  // Check if user exists and password is correct
  if (!user || !(await user.isPasswordCorrect(password))) {
    return res.status(401).json({
      success: false,
      message: "Invalid credentials",
    });
  }

  const tenant = await Tenant.findById(user.tenantId).select("subscriptionPlan");
  if (tenant && isChildHierarchyRole(user.role, user.parentRole) && isTenantSubscriptionLocked(tenant)) {
    return res.status(403).json({
      success: false,
      subscriptionLocked: true,
      message: "Parent client subscription is inactive. Child portal login is blocked until recharge.",
    });
  }

  // ✅ CRITICAL: Check subscription status BEFORE allowing login
  // if (user.isSubscriptionExpired()) {
  //     // Deactivate expired subscription (update in database)
  //     await user.deactivateExpiredSubscription();

  //     return res.status(403).json({
  //         success: false,
  //         message: "Your subscription has expired. Please renew to continue access.",
  //         subscriptionExpired: true,
  //         subscriptionDetails: {
  //             plan: user.subscription.plan,
  //             expiredAt: user.subscription.endDate,
  //             renewalUrl: "/renew-subscription"
  //         }
  //     });
  // }

  // ✅ CRITICAL: Check subscription but allow login for renewal
  let subscriptionStatus = "active";
  let subscriptionMessage = null;

  if (user.isSubscriptionExpired()) {
    subscriptionStatus = "expired";
    subscriptionMessage =
      "Your subscription has expired. Renew to access premium features.";
    // Don't deactivate here - let them login to renew
  } else if (user.isSubscriptionExpiringSoon()) {
    subscriptionStatus = "expiring";
    const daysLeft = Math.ceil(
      (user.subscription.endDate - new Date()) / (1000 * 60 * 60 * 24)
    );
    subscriptionMessage = `Your subscription expires in ${daysLeft} days`;
  }

  // ✅ Allow login even if subscription expired (for renewal process)
  // Only block if account is manually deactivated by admin
  if (!user.isActive && !user.isSubscriptionExpired()) {
    return res.status(403).json({
      success: false,
      message: "Your account has been deactivated. Please contact support.",
      accountDeactivated: true,
    });
  }

  // A franchise account (or its staff) cannot work while an account above it
  // in the network is deactivated: deactivating a super franchisee must stop
  // its whole network, not only the accounts it created directly.
  if (isChildHierarchyRole(user.role, user.parentRole)) {
    const inactiveAncestor = await findInactiveAncestor(user);
    if (inactiveAncestor) {
      return res.status(403).json({
        success: false,
        accountDeactivated: true,
        message: `Your network account (${inactiveAncestor.fullName || inactiveAncestor.username}) is deactivated. Please contact your ${ROLE_LABELS[inactiveAncestor.role] || "parent"}.`,
      });
    }
  }
  if (!user.parentUser && user.createdBy) {
    user.parentUser = user.createdBy;
  }

  // Generate access and refresh tokens and register the device session before granting access.
  const accessToken = user.generateAccessToken();
  const refreshToken = user.generateRefreshToken();
  const decodedAccessToken = jwt.decode(accessToken);
  const accessTokenExpiresAt = decodedAccessToken?.exp
    ? new Date(decodedAccessToken.exp * 1000)
    : null;
  const deviceFingerprint = String(
    req.body?.deviceFingerprint ||
      req.header("x-device-fingerprint") ||
      ""
  ).trim();
  const locationData = resolveLocationDataFromRequest(req);
  const ipAddress = String(
    (req.headers?.["x-forwarded-for"] || "").split(",")[0].trim() ||
      req.ip ||
      req.socket?.remoteAddress ||
      ""
  ).trim();
  const userAgent = String(req.headers?.["user-agent"] || "").trim();

  // Track this device's refresh token so signing in here does not sign the other
  // devices out.
  registerRefreshToken(user, refreshToken);

  await prepareUserDeviceSession(user, {
    accessToken,
    refreshToken,
    deviceFingerprint,
    ipAddress,
    userAgent,
    expiresAt: accessTokenExpiresAt,
    location: locationData,
    setFields: {
      refreshToken,
      refreshTokenHashes: user.refreshTokenHashes,
    },
  });

  await user.logActivity("login", {
    deviceFingerprint,
    ipAddress,
    userAgent,
    location: locationData,
    sessionHash: getSessionTokenHash(accessToken),
    loginAt: new Date(),
  });

  // Create user data for frontend
  const userData = {
    _id: user._id,
    username: user.username,
    email: user.email,
    fullName: user.fullName,
    role: user.createdBy?.role || user.role,
    myrole: user.role,
    modelType: user.parentUser?.tenantId?.modelType || user.tenantId?.modelType,
    subscription: {
      plan: user.subscription.plan,
      isActive: user.subscription.isActive,
      endDate: user.subscription.endDate,
      isExpiringSoon: user.isSubscriptionExpiringSoon(),
    },
  };

  // Same cookie options as /api/session so a login never fights the session
  // cookie (httpOnly + path "/" + a maxAge that matches the token lifetime).
  applyAuthCookiesToResponse(res, { accessToken, refreshToken });

  // The session /api/session would return now: the login page uses it directly
  // instead of making that extra request before redirecting.
  const portalSession = await loadUserPortalSession(user._id);

  // Send response with subscription warning if needed
  const response = {
    statusCode: 200,
    accessToken,
    refreshToken,
    userData,
    message: "User logged in successfully",
    success: true,
  };

  // Add subscription warning if expiring soon
  if (user.isSubscriptionExpiringSoon()) {
    const daysLeft = Math.ceil(
      (user.subscription.endDate - new Date()) / (1000 * 60 * 60 * 24)
    );
    response.subscriptionWarning = {
      message: `Your subscription expires in ${daysLeft} days`,
      daysLeft: daysLeft,
      renewalUrl: "/renew-subscription",
    };
  }

  return res.status(200).json({
    statusCode: 200,
    accessToken,
    refreshToken,
    userData,
    // Where this account's portal lives + the /api/session payload, so the login
    // page can go straight there instead of asking /api/session first.
    redirectTo: portalSession?.redirectTo,
    session: portalSession
      ? {
          authenticated: true,
          kind: portalSession.kind,
          portalRole: portalSession.portalRole,
          redirectTo: portalSession.redirectTo,
          accessToken,
          user: toSafeSessionUser(portalSession.user),
          superAdmin: null,
        }
      : null,
    message: "User logged in successfully",
    success: true,
    ...(user.isSubscriptionExpiringSoon() && {
      subscriptionWarning: {
        message: `Your subscription expires in ${Math.ceil(
          (user.subscription.endDate - new Date()) / (1000 * 60 * 60 * 24)
        )} days`,
        daysLeft: Math.ceil(
          (user.subscription.endDate - new Date()) / (1000 * 60 * 60 * 24)
        ),
        renewalUrl: "/renew-subscription",
      },
    }),
  });
});

//user logout functnality
const logOutUser = asyncHandler(async (req, res) => {
  const accessToken =
    req.cookies?.[AUTH_COOKIE_NAMES.access] ||
    req.header(AUTH_HEADER_NAMES.deviceSession) ||
    req.body?.accessToken ||
    "";

  if (accessToken) {
    await req.user.logActivity("logout", {
      sessionHash: getSessionTokenHash(accessToken),
      ipAddress:
        String((req.headers?.["x-forwarded-for"] || "").split(",")[0].trim() || req.ip || req.socket?.remoteAddress || "").trim(),
      userAgent: String(req.headers?.["user-agent"] || "").trim(),
      logoutAt: new Date(),
    });
    await removeUserDeviceSession(req.user._id, accessToken);
  }

  await User.findByIdAndUpdate(
    req.user._id,
    {
      $set: {
        refreshToken: null,
        refreshTokenHashes: [],
      },
    },
    {
      new: true,
    }
  );

  clearAuthCookies(res);

  return res
    .status(200)
    .json(new ApiResponse(200, {}, "User logged Out"));
});

// Get current user details
const getCurrentUser = asyncHandler(async (req, res) => {
  if (!req.user) {
    throw new ApiError(401, "Unauthorized - User not found in request");
  }

  const user = await User.findById(req.user._id).select(
    "-password -refreshToken -refreshTokenHashes -resetPasswordToken -resetPasswordExpires -activities"
  );

  if (!user) {
    throw new ApiError(404, "User not found");
  }

  return res.status(200).json(
    new ApiResponse(200, user, "Current user retrieved successfully")
  );
});

// GENRATER ACCESS TOKEN AGAIN BASE ON REFRESH TOKEN FOR LOGIN LAST EVENT
const refreshAccessToken = asyncHandler(async (req, res) => {
  const incommingRefreshToken =
    req.cookies?.[AUTH_COOKIE_NAMES.refresh] ||
    req.body?.refreshToken ||
    req.header(AUTH_HEADER_NAMES.refresh);

  if (!incommingRefreshToken) {
    throw new ApiError(402, "unathorized access");
  }

  try {
    // Was process.env.REFRESH_TOKEN_SECRET, which is never set (route is disabled).
    const decodedToken = jwt.verify(
      incommingRefreshToken,
      process.env.SUPER_ADMIN_REFRESH_TOKEN_SECRET,
      refreshTokenVerifyOptions()
    );

    const user = await User.findById(decodedToken?._id);
    if (!user) {
      throw new ApiError(402, "invalid refresh Token");
    }

    const currentAccessToken =
      req.cookies?.[AUTH_COOKIE_NAMES.access] ||
      req.header(AUTH_HEADER_NAMES.deviceSession) ||
      req.header("Authorization")?.replace(/^Bearer\s+/i, "") ||
      "";

    if (user.is_device_restriction_enabled !== false) {
      if (!currentAccessToken) {
        throw new ApiError(401, "This session has been revoked. Please login again.");
      }

      const currentSessionHash = getSessionTokenHash(currentAccessToken);
      const hasActiveSession = Array.isArray(user.active_sessions)
        && user.active_sessions.some(
          (session) => String(session?.session_token || "") === currentSessionHash
        );

      if (!hasActiveSession) {
        throw new ApiError(401, "This session has been revoked. Please login again.");
      }
    }

    const accessToken = user.generateAccessToken();
    const newRefreshToken = user.generateRefreshToken();
    const decodedAccessToken = jwt.decode(accessToken);
    const accessTokenExpiresAt = decodedAccessToken?.exp
      ? new Date(decodedAccessToken.exp * 1000)
      : null;
    const deviceFingerprint = String(
      req.body?.deviceFingerprint ||
        req.header("x-device-fingerprint") ||
        ""
    ).trim();
    const locationData = resolveLocationDataFromRequest(req);
    const ipAddress = String(
      (req.headers?.["x-forwarded-for"] || "").split(",")[0].trim() ||
        req.ip ||
        req.socket?.remoteAddress ||
        ""
    ).trim();
    const userAgent = String(req.headers?.["user-agent"] || "").trim();

    if (currentAccessToken) {
      const sessionUpdate = await replaceUserDeviceSessionToken(
        user._id,
        currentAccessToken,
        accessToken,
        {
          deviceFingerprint,
          ipAddress,
          userAgent,
          expiresAt: accessTokenExpiresAt,
          location: locationData,
        }
      );

      if (user.is_device_restriction_enabled !== false && !sessionUpdate?.modifiedCount) {
        throw new ApiError(401, "This session has been revoked. Please login again.");
      }
    } else {
      await prepareUserDeviceSession(user, {
        accessToken,
        refreshToken: newRefreshToken,
        deviceFingerprint,
        ipAddress,
        userAgent,
        expiresAt: accessTokenExpiresAt,
        location: locationData,
        setFields: {
          refreshToken: newRefreshToken,
        },
      });
    }

    registerRefreshToken(user, newRefreshToken);
    await user.save({ validateBeforeSave: false });

    applyAuthCookiesToResponse(res, {
      accessToken,
      refreshToken: newRefreshToken,
    });

    return res
      .status(200)
      .json(
        new ApiResponse(
          200,
          {
            accessToken,
            refreshToken: newRefreshToken,
          },
          "Access Token Refreshed"
        )
      );
  } catch (error) {
    throw new ApiError(401, error?.message || "Invalid Refresh Token");
  }
});

// ---------------------------------------------------------------------------
// Create a franchise account (Add Franchise page)
// ---------------------------------------------------------------------------
// The new account's role is decided here, never by the browser:
//   admin -> superFranchisee -> franchisee -> subFranchisee
// and only as deep as the lab's layer model allows (2, 3 or 4 layers).
// Staff create accounts for their parent account.
const USERNAME_SUFFIX_PATTERN = /^[a-z0-9._@/-]{2,40}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const layerModelLabel = (modelType) => {
  const depth = Number(String(modelType || "").replace(/\D/g, "")) || 0;
  return depth ? `${depth}-layer` : "current";
};

const superFranchiseeCreate = asyncHandler(async (req, res) => {
  try {
    const body = req.body || {};
    const principal = resolvePrincipal(req.user);
    const modelType = req.user?.tenantId?.modelType;
    const newRole = childRoleFor(principal.role, modelType);

    if (!newRole) {
      const wouldBe = CHILD_ROLE_BY_PARENT[principal.role];
      return res.status(403).json({
        success: false,
        message: wouldBe
          ? `Your lab is on the ${layerModelLabel(modelType)} plan, so a ${ROLE_LABELS[principal.role]} cannot create a ${ROLE_LABELS[wouldBe]}.`
          : `A ${ROLE_LABELS[principal.role] || principal.role} account cannot create franchise accounts.`,
      });
    }
    if (body.role && String(body.role) !== newRole) {
      return res.status(400).json({
        success: false,
        message: `You can only create a ${ROLE_LABELS[newRole]}. Please reload the page and try again.`,
      });
    }

    const parent = await User.findOne({ _id: principal.objectId, tenantId: principal.tenantId })
      .select("username isActive role")
      .lean();
    if (!parent) {
      return res.status(404).json({ success: false, message: "Your account was not found." });
    }
    if (parent.isActive === false) {
      return res.status(403).json({ success: false, message: "Your account is deactivated." });
    }

    const fullName = String(body.fullName || "").trim();
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const phoneDigits = String(body.phoneNo ?? "").replace(/\D/g, "");
    const parentUsername = String(parent.username || "").toLowerCase();

    // The page shows "<parent username>" + an input pre-filled with "/xxxxxx".
    let suffix = String(body.username || "").trim().toLowerCase();
    if (parentUsername && suffix.startsWith(`${parentUsername}/`)) {
      suffix = suffix.slice(parentUsername.length);
    }
    if (suffix && !suffix.startsWith("/")) suffix = `/${suffix}`;

    const problems = [];
    if (fullName.length < 2) problems.push("Full name is required.");
    if (!EMAIL_PATTERN.test(email)) problems.push("A valid email is required.");
    if (!USERNAME_SUFFIX_PATTERN.test(suffix)) {
      problems.push("Username must be 2-40 characters: letters, numbers, . _ - @ only.");
    }
    if (password.length < 6) problems.push("Password must be at least 6 characters.");
    if (phoneDigits && (phoneDigits.length < 10 || phoneDigits.length > 13)) {
      problems.push("Phone number must have 10 digits.");
    }
    if (problems.length) {
      return res.status(400).json({ success: false, message: problems.join(" "), errors: problems });
    }

    const username = `${parentUsername}${suffix}`;
    const existingUser = await User.findOne({ $or: [{ username }, { email }] })
      .select("username email")
      .lean();
    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: existingUser.email === email
          ? "This email is already registered. Use another email."
          : `Username "${username}" is already taken. Choose another.`,
      });
    }

    const clean = (value) => String(value ?? "").trim();
    let newUser;
    try {
      newUser = await User.create({
        username,
        email,
        fullName,
        role: newRole,
        password,
        phoneNo: phoneDigits ? Number(phoneDigits) : undefined,
        address: clean(body.address),
        pinCode: clean(body.pinCode),
        state: clean(body.state),
        city: clean(body.city),
        district: clean(body.district),
        postOffice: clean(body.postOffice),
        parentUser: principal.objectId,
        parentRole: principal.role,
        tenantId: principal.tenantId,
        createdBy: principal.objectId,
      });
    } catch (error) {
      if (error?.code === 11000) {
        return res.status(409).json({
          success: false,
          message: "This username or email is already registered. Choose another.",
        });
      }
      if (error?.name === "ValidationError") {
        return res.status(400).json({
          success: false,
          message: Object.values(error.errors || {}).map((e) => e.message).join(" ") || "Invalid details.",
        });
      }
      throw error;
    }

    await Promise.all([
      User.updateOne({ _id: principal.objectId }, { $addToSet: { createdUsers: newUser._id } }),
      Tenant.updateOne({ _id: principal.tenantId }, { $inc: { "analytics.totalUsers": 1 } }),
      req.user.role === "staff"
        ? User.updateOne(
          { _id: req.user._id },
          {
            $push: {
              activities: {
                activityType: "user_management",
                details: {
                  staffId: req.user._id,
                  staffName: req.user.fullName,
                  action: `${req.user.fullName} created a new ${ROLE_LABELS[newRole]}`,
                  franchiseeName: fullName,
                  franchiseeId: newUser._id,
                },
                reference: { model: "franchisee", id: newUser._id },
                timestamp: new Date(),
              },
            },
          }
        )
        : null,
    ]);

    return res.status(201).json({
      success: true,
      message: `${ROLE_LABELS[newRole]} created successfully. Login username: ${newUser.username}`,
      user: {
        _id: newUser._id,
        username: newUser.username,
        email: newUser.email,
        role: newUser.role,
        fullName: newUser.fullName,
      },
    });
  } catch (error) {
    return sendApiError(res, error, "Could not create the account. Please try again.");
  }
});

// ---------------------------------------------------------------------------
// List my franchise accounts (List Franchise, Assign Price, Accounts, filters)
// ---------------------------------------------------------------------------
// Default: the accounts the signed-in account created (its direct children).
// ?scope=network: its whole downline, each row with its parent's name.
// The array is sent as `data` and, for older pages, also as `message`.
const getMyFranchisees = asyncHandler(async (req, res) => {
  try {
    const principal = resolvePrincipal(req.user);
    const wantsNetwork = String(req.query?.scope || "").toLowerCase() === "network";

    const filter = { tenantId: principal.tenantId, role: { $in: ["superFranchisee", "franchisee", "subFranchisee"] } };
    if (wantsNetwork) {
      filter._id = { $in: await getDownlineIds(principal.id, principal.tenantId) };
    } else {
      filter.createdBy = principal.objectId;
    }

    const franchisees = await User.find(filter)
      .select(`${SECRET_USER_FIELDS} -withdrawalRequests -subscription -createdUsers -bookingLedger -commissionLedger -upiScreenshots`)
      .populate("createdBy", "fullName username role")
      .sort({ createdAt: -1 })
      .lean();

    const childCounts = franchisees.length
      ? await User.aggregate([
        { $match: { tenantId: principal.tenantId, createdBy: { $in: franchisees.map((f) => f._id) }, role: { $ne: "staff" } } },
        { $group: { _id: "$createdBy", count: { $sum: 1 } } },
      ])
      : [];
    const countById = new Map(childCounts.map((row) => [String(row._id), row.count]));
    const rows = franchisees.map((franchisee) => ({
      ...franchisee,
      childCount: countById.get(String(franchisee._id)) || 0,
    }));

    return res.status(200).json({
      statusCode: 200,
      success: true,
      scope: wantsNetwork ? "network" : "direct",
      data: rows,
      message: rows,
    });
  } catch (error) {
    return sendApiError(res, error, "Could not load franchise accounts.");
  }
});


// ---------------------------------------------------------------------------
// Wallet transfers (Assign Credit pages)
// ---------------------------------------------------------------------------
// The URLs and payloads stay as the portals send them; the direction of each
// URL is unchanged. What changed: the paying side is always the signed-in
// account (staff act for their parent), the other user must be in its
// franchise network, and the money moves atomically (utils/walletTransfer.js).
//   send    = the signed-in account pays the selected user
//   reclaim = the signed-in account takes money back from the selected user
const pickTransferTargetId = (body = {}) =>
  body.franchiseeId || body.superId || body.subId || body.targetId || "";

const buildTransferHandler = (direction, successMessage) =>
  asyncHandler(async (req, res) => {
    try {
      const result = await transferWithinNetwork({
        actorUser: req.user,
        targetId: pickTransferTargetId(req.body),
        amount: req.body?.amount,
        direction,
        remarks: req.body?.remarks,
        requestKey: req.body?.requestKey,
      });
      return res.status(200).json({
        success: true,
        message: successMessage,
        data: {
          transactionId: result.transactionId,
          amount: result.amount,
          // kept under the names the portals already read
          adminWallet: result.actorWallet,
          myWallet: result.actorWallet,
          franchiseeWallet: result.targetWallet,
          targetWallet: result.targetWallet,
          target: result.target,
        },
      });
    } catch (error) {
      return sendApiError(res, error, "Transfer failed. Please try again.");
    }
  });

// Admin page "Credit" on a super franchisee (legacy name, pays the super franchisee)
const moneyDebitFromSuperFranchisee = buildTransferHandler("send", "Amount credited successfully");
// Admin page "Debit" on a super franchisee (takes money back)
const moneySendToSuperFranchisee = buildTransferHandler("reclaim", "Amount debited successfully");
const moneySendToFranchisee = buildTransferHandler("send", "Amount credited successfully");
const moneyDebitFromFranchisee = buildTransferHandler("reclaim", "Amount debited successfully");
const moneySendToSubFranchisee = buildTransferHandler("send", "Amount credited successfully");
const moneyDebitFromSubFranchisee = buildTransferHandler("reclaim", "Amount debited successfully");

// Super franchisee / franchisee "Assign Credits" page: Credit pays, Debit takes back.
const moneyTransferToMyFranchisee = (req, res, next) => {
  const wantsDebit = String(req.body?.transactionType || "").trim().toLowerCase() === "debit";
  const handler = wantsDebit ? moneyDebitFromFranchisee : moneySendToFranchisee;
  return handler(req, res, next);
};

// fetch franchise accounts for pickers (Assign Credit, Rate List, Overdraft ...)
// Lab side: every network account of the lab. Franchise side: its downline only.
const fetchAllFranchisee = asyncHandler(async (req, res) => {
  try {
    const principal = resolvePrincipal(req.user);
    const filter = {
      tenantId: principal.tenantId,
      role: { $in: ["superFranchisee", "franchisee", "subFranchisee"] },
    };
    if (!principal.isLabSide) {
      filter._id = { $in: await getDownlineIds(principal.id, principal.tenantId) };
    }
    const franchisees = await User.find(filter)
      .select(`${SECRET_USER_FIELDS} -withdrawalRequests -createdUsers`)
      .sort({ fullName: 1 })
      .lean();
    return res.status(200).json(new ApiResponse(200, franchisees, franchisees.length ? "Franchisee" : "No franchisees found"));
  } catch (error) {
    return sendApiError(res, error, "Could not load franchise accounts.");
  }
});

// Wallet balance: your own, or of an account in your network.
const amountUpdate = asyncHandler(async (req, res) => {
  try {
    const principal = resolvePrincipal(req.user);
    const requestedId = req.params.userId;
    const ownIds = [String(req.user._id), principal.id];
    const targetId = !requestedId || requestedId === "undefined" || requestedId === "null" || ownIds.includes(String(requestedId))
      ? principal.id
      : requestedId;
    const row = await loadManagedUser(principal, targetId, {
      allowSelf: true,
      projection: "bookingWallet overdraftAllowed overdraftLimit role",
    });
    return res.json({
      wallet: row.bookingWallet,
      overdraftAllowed: Boolean(row.overdraftAllowed),
      overdraftLimit: Number(row.overdraftLimit || 0),
    });
  } catch (error) {
    return sendApiError(res, error, "Could not load the wallet balance.");
  }
});

const addUnit = asyncHandler(async (req, res) => {

  const { unit } = req.body;

  const unitExists = await unitdb.findOne({ unit });
  if (unitExists) {
    throw new ApiError("Unit already exists");
  }
  const newUnit = new unitdb({ unit });
  await newUnit.save();

  return res.status(201).json({ unit: newUnit.unit });
});

const getUnits = asyncHandler(async (req, res) => {
  const units = await unitdb.find().sort({ unit: 1 });

  return res.status(200).json({ units });
});

// Get dashboard data based on user role and tenant model
const getDashboardData = async (req, res) => {
  try {
    const user = req.user;
    const tenantId = user.tenantId;

    // Basic stats for all roles
    const stats = {
      role: user.role,
      modelType: tenantId.modelType,
    };

    // Get user hierarchy data
    const hierarchyData = await getUserHierarchyStats(
      user._id,
      user.role,
      tenantId.modelType
    );

    // Get permissions based on role and model type
    const permissions = getPermissions(user.role, tenantId.modelType);

    // Combine all data
    const dashboardData = {
      userInfo: {
        _id: user._id,
        username: user.username,
        email: user.email,
        fullName: user.fullName,
        role: user.role,
        wallet: user.bookingWallet,
      },
      tenantInfo: {
        name: tenantId.name,
        modelType: tenantId.modelType,
        code: tenantId.code,
        status: tenantId.status,
      },
      stats: hierarchyData,
      permissions,
    };

    return res.status(200).json({
      success: true,
      dashboardData,
    });
  } catch (error) {
    console.error("Dashboard data error:", error);
    return res.status(500).json({
      success: false,
      message: "Internal server error",
    });
  }
};

// Helper function to get user hierarchy statistics
async function getUserHierarchyStats(userId, role, modelType) {
  const stats = {
    superFranchisees: 0,
    franchisees: 0,
    subFranchisees: 0,
    directUsers: 0,
    indirectUsers: 0,
    totalUsers: 0,
  };

  const userObjId = mongoose.Types.ObjectId.isValid(String(userId))
    ? new mongoose.Types.ObjectId(userId)
    : userId;

  // Single-query graph traversal aggregation pipeline
  const [hierarchyResult] = await User.aggregate([
    { $match: { _id: userObjId } },
    {
      $graphLookup: {
        from: "users",
        startWith: "$_id",
        connectFromField: "_id",
        connectToField: "createdBy",
        as: "network",
        maxDepth: 1, // Depth 0 = direct users, Depth 1 = indirect users
        depthField: "depth"
      }
    },
    {
      $project: {
        directUsers: {
          $filter: {
            input: "$network",
            as: "u",
            cond: { $eq: ["$$u.depth", 0] }
          }
        },
        indirectUsers: {
          $filter: {
            input: "$network",
            as: "u",
            cond: { $eq: ["$$u.depth", 1] }
          }
        }
      }
    }
  ]);

  if (!hierarchyResult) {
    return stats;
  }

  const directUsers = hierarchyResult.directUsers || [];
  const indirectUsers = hierarchyResult.indirectUsers || [];

  directUsers.forEach((u) => {
    if (u.role === "superFranchisee") stats.superFranchisees++;
    if (u.role === "franchisee") stats.franchisees++;
    if (u.role === "subFranchisee") stats.subFranchisees++;
  });

  stats.directUsers = directUsers.length;
  stats.indirectUsers = indirectUsers.length;
  stats.totalUsers = stats.directUsers + stats.indirectUsers;

  return stats;
}

// Helper function to determine user permissions based on role and model type
function getPermissions(role, modelType) {
  const permissions = {
    canCreateSuperFranchisee: false,
    canCreateFranchisee: false,
    canCreateSubFranchisee: false,
    canViewAnalytics: false,
    canManageTests: false,
    canManagePayments: false,
  };

  // Set permissions based on role
  switch (role) {
    case "admin":
      permissions.canViewAnalytics = true;
      permissions.canManageTests = true;
      permissions.canManagePayments = true;

      // Model-specific permissions for admin
      if (
        modelType === "2layer" ||
        modelType === "3layer" ||
        modelType === "4layer"
      ) {
        permissions.canCreateFranchisee = true;
      }

      if (modelType === "3layer" || modelType === "4layer") {
        permissions.canCreateSuperFranchisee = true;
      }
      break;

    case "superFranchisee":
      permissions.canViewAnalytics = true;
      permissions.canManagePayments = true;

      // Model-specific permissions for superFranchisee
      if (modelType === "3layer" || modelType === "4layer") {
        permissions.canCreateFranchisee = true;
      }

      if (modelType === "4layer") {
        permissions.canCreateSubFranchisee = true;
      }
      break;

    case "franchisee":
      permissions.canViewAnalytics = true;

      // Model-specific permissions for franchisee
      if (modelType === "4layer") {
        permissions.canCreateSubFranchisee = true;
      }
      break;

    case "subFranchisee":
      // SubFranchisee has limited permissions
      break;
  }

  return permissions;
}

// Profile of yourself or of an account in your franchise network
// (Update Profile, Edit Franchise, Rate List).
const TENANT_PUBLIC_FIELDS = "name code logo branding modelType status isActive";

const superFranchiseeUpdate = asyncHandler(async (req, res) => {
  try {
    const principal = resolvePrincipal(req.user);
    const requestedId = String(req.query?._id || req.body?._id || "").trim();
    const isOwnRow = !requestedId || requestedId === String(req.user._id);
    const targetId = isOwnRow ? req.user._id : requestedId;

    if (!isOwnRow) {
      await loadManagedUser(principal, targetId, { allowSelf: true, projection: "_id" });
    }

    const profile = await User.findOne({ _id: targetId, tenantId: principal.tenantId })
      .select(`${SECRET_USER_FIELDS} -withdrawalRequests -createdUsers -bookingLedger`)
      .populate("tenantId", TENANT_PUBLIC_FIELDS)
      .lean();
    if (!profile) {
      return res.status(404).json({ success: false, message: "User not found" });
    }
    return res.status(200).json(new ApiResponse(200, profile, "User fetched successfully"));
  } catch (error) {
    return sendApiError(res, error, "Could not load the profile.");
  }
});

// delete admin user & tenant by super admin 
const deleteAdminAndTenant = asyncHandler(async (req, res) => {
  try {
    const { Id } = req.params;
    // console.log("adminId", Id);
    const tenantUser = await Tenant.findById(Id);
    if (!tenantUser) {
      return res.status(404).json({ message: "Tenant not found" });
    }
    // Delete all users associated with this tenant
    await User.deleteMany({ tenantId: tenantUser._id });
    // Delete the tenant
    await Tenant.findByIdAndDelete(tenantUser._id);
    return res
      .status(200)
      .json({ message: "Tenant and associated users deleted successfully" });
  } catch (error) {
    console.error("Error deleting tenant and users:", error);
    return res.status(500).json({ message: "Internal server error" });
  }
});

// Lab top-up of its own wallet (older route; the Wallet Transfer page uses
// /wallet-transfer/top-up). Same atomic, idempotent path: utils/walletTransfer.js.
const addBookingWalletAmount = asyncHandler(async (req, res) => {
  try {
    const result = await topUpLabWallet({
      actorUser: req.user,
      amount: req.body?.amount,
      remarks: req.body?.remarks,
      requestKey: req.body?.requestKey,
    });
    return res.status(200).json({
      success: true,
      message: `₹${result.amount} added successfully to booking wallet`,
      data: {
        userId: resolvePrincipal(req.user).id,
        transactionId: result.transactionId,
        previousBalance: result.previousBalance,
        amountAdded: result.amount,
        currentBalance: result.balance,
        duplicate: result.duplicate,
        updatedAt: new Date(),
      },
    });
  } catch (error) {
    return sendApiError(res, error, "Could not add the money. Nothing was changed, please try again.");
  }
});

const franchisee = asyncHandler(async (req, res) => {
  try {
    const principal = resolvePrincipal(req.user);
    const franchisees = await User.find({
      createdBy: principal.objectId,
      tenantId: principal.tenantId,
      role: { $in: ["superFranchisee", "franchisee", "subFranchisee"] },
    })
      .select(`${SECRET_USER_FIELDS} -withdrawalRequests -createdUsers`)
      .sort({ fullName: 1 })
      .lean();

    if (franchisees.length === 0) {
      return res.status(200).json({ success: true, franchisees: [], message: 'No franchisees found' });
    }
    return res.status(200).json({ success: true, franchisees });
  } catch (error) {
    return sendApiError(res, error, "Could not load franchise accounts.");
  }
});

// Set overdraft permission & limit for an account of the network.
// Lab side: any franchise account. A franchise account: only its own
// downline, and only when the lab gave it "Can Manage Overdraft".
const MAX_OVERDRAFT_LIMIT = 10000000;
const setOverdraft = asyncHandler(async (req, res) => {
  try {
    const { userId, overdraftAllowed, overdraftLimit } = req.body;
    const principal = resolvePrincipal(req.user);

    if (!principal.isLabSide) {
      const owner = await User.findById(principal.objectId).select("canManageOverdraft").lean();
      if (!owner?.canManageOverdraft) {
        return res.status(403).json({ success: false, message: 'You are not allowed to manage overdraft limits. Ask the lab to enable it.' });
      }
    }

    const target = await loadManagedUser(principal, userId, { projection: "_id fullName username" });

    const updateObj = {};
    if (typeof overdraftAllowed === 'boolean') updateObj.overdraftAllowed = overdraftAllowed;
    if (typeof overdraftLimit !== 'undefined') {
      const limit = Number(overdraftLimit);
      if (!Number.isFinite(limit) || limit < 0 || limit > MAX_OVERDRAFT_LIMIT) {
        return res.status(400).json({ success: false, message: 'Overdraft limit must be between 0 and 1,00,00,000.' });
      }
      updateObj.overdraftLimit = Math.round(limit * 100) / 100;
    }
    if (!Object.keys(updateObj).length) {
      return res.status(400).json({ success: false, message: 'Nothing to update.' });
    }

    const updated = await User.findOneAndUpdate(
      { _id: target._id, tenantId: principal.tenantId },
      { $set: updateObj },
      { new: true, projection: "fullName username role overdraftAllowed overdraftLimit bookingWallet" }
    );
    if (!updated) return res.status(404).json({ success: false, message: 'User not found' });

    // logActivity uses updateOne and never throws
    await updated.logActivity('user_management', {
      action: 'set_overdraft',
      by: req.user._id,
      overdraftAllowed: updated.overdraftAllowed,
      overdraftLimit: updated.overdraftLimit,
    });

    return res.status(200).json({ success: true, message: 'Overdraft updated', user: updated });
  } catch (error) {
    return sendApiError(res, error, 'Could not update the overdraft.');
  }
});


const getThemePreference = asyncHandler(async (req, res) => {
  const theme = req.user?.themePreference === "dark" ? "dark" : "light";
  return res.status(200).json({
    success: true,
    themePreference: theme,
  });
});

const updateThemePreference = asyncHandler(async (req, res) => {
  const rawTheme = String(req.body?.themePreference || req.body?.theme || "")
    .trim()
    .toLowerCase();

  if (rawTheme !== "light" && rawTheme !== "dark") {
    throw new ApiError(400, "Invalid theme preference. Use 'light' or 'dark'.");
  }

  const userIdToUpdate = req.user?._id;
  if (!userIdToUpdate) {
    throw new ApiError(401, "Unauthorized user session");
  }

  if (req.user?.role === "superAdmin") {
    await SuperAdmin.updateOne(
      { _id: userIdToUpdate },
      { $set: { themePreference: rawTheme } }
    );
  } else {
    const userResult = await User.updateOne(
      { _id: userIdToUpdate },
      { $set: { themePreference: rawTheme } }
    );
    if (!userResult?.matchedCount) {
      await Staff.updateOne(
        { _id: userIdToUpdate },
        { $set: { themePreference: rawTheme } }
      );
    }
  }

  return res.status(200).json({
    success: true,
    themePreference: rawTheme,
    message: `Theme preference saved as ${rawTheme}`,
  });
});

export {
  registerUser,
  loginUser,
  logOutUser,
  getCurrentUser,
  refreshAccessToken,
  superFranchiseeCreate,
  // New: set overdraft permission and limit for franchisees
  setOverdraft,
  moneySendToFranchisee,
  moneySendToSubFranchisee,
  moneySendToSuperFranchisee,
  amountUpdate,
  getMyFranchisees,
  fetchAllFranchisee,
  moneyDebitFromSuperFranchisee,
  moneyDebitFromFranchisee,
  moneyDebitFromSubFranchisee,
  moneyTransferToMyFranchisee,
  addUnit,
  getUnits,
  superFranchiseeUpdate,
  deleteAdminAndTenant,
  getDashboardData,
  addBookingWalletAmount,
  franchisee,
  getThemePreference,
  updateThemePreference
};

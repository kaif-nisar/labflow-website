/* ==========================================================================
   What a portal receives about the signed-in user (/api/session, verify-token)
   --------------------------------------------------------------------------
   The session document carries the user, its creator (createdBy) and the
   lab admin (tenantId.adminDetails.userId), all populated. Secrets and other
   people's private data must not reach the browser:
   - for everyone: password / token hashes, reset tokens, activity logs;
   - for the signed-in user: its device-session records and heavy ledgers;
   - for the creator and the lab admin: also their wallets, devices, bank /
     withdrawal details, referral and subscription records.
   ========================================================================== */

const ALWAYS_HIDDEN = [
    "password",
    "refreshToken",
    "refreshTokenHashes",
    "resetPasswordToken",
    "resetPasswordExpires",
    "activities",
];

const OWN_HIDDEN = [
    ...ALWAYS_HIDDEN,
    "active_sessions",
    "bookingLedger",
    "commissionLedger",
    "withdrawalRequests",
    "upiScreenshots",
];

const OTHERS_HIDDEN = [
    ...OWN_HIDDEN,
    "bookingWallet",
    "commissionWallet",
    "overdraftAllowed",
    "overdraftLimit",
    "referral",
    "subscription",
    "createdUsers",
    "lastLogin",
];

const toPlain = (doc) => {
    if (!doc || typeof doc !== "object") return doc;
    if (typeof doc.toObject === "function") return doc.toObject({ virtuals: false });
    return { ...doc };
};

const omit = (doc, keys) => {
    if (!doc || typeof doc !== "object") return doc;
    const copy = { ...doc };
    for (const key of keys) delete copy[key];
    return copy;
};

/** A copy of the session user that is safe to send to its own browser. */
export function toSafeSessionUser(user) {
    if (!user) return user;
    const plain = toPlain(user);
    const safe = omit(plain, OWN_HIDDEN);
    if (Array.isArray(plain.active_sessions)) {
        safe.activeSessionCount = plain.active_sessions.length;
    }

    if (safe.createdBy && typeof safe.createdBy === "object" && !Array.isArray(safe.createdBy)) {
        safe.createdBy = omit(safe.createdBy, OTHERS_HIDDEN);
    }
    if (safe.parentUser && typeof safe.parentUser === "object" && safe.parentUser._id) {
        safe.parentUser = omit(safe.parentUser, OTHERS_HIDDEN);
    }

    const tenant = safe.tenantId;
    if (tenant && typeof tenant === "object" && tenant.adminDetails?.userId && typeof tenant.adminDetails.userId === "object") {
        const isOwnTenantAdmin = String(tenant.adminDetails.userId._id || "") === String(plain._id || "");
        safe.tenantId = {
            ...tenant,
            adminDetails: {
                ...tenant.adminDetails,
                userId: omit(tenant.adminDetails.userId, isOwnTenantAdmin ? OWN_HIDDEN : OTHERS_HIDDEN),
            },
        };
    }
    return safe;
}

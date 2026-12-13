/* ==========================================================================
   LabFlow Premium - who may use a premium feature (Machine Connector)
   --------------------------------------------------------------------------
   States (per lab / tenant):
     premium          Premium plan active                       -> allowed
     trial            free trial running                        -> allowed
     trial_available  never had Premium or a trial              -> locked until the trial is started
     trial_ended      trial over, never had Premium             -> locked, "Upgrade to Premium"
     premium_ended    Premium ended / switched back to Basic    -> locked, "Renew Premium"
   Always read fresh from the database, so a change made by the Super Admin
   takes effect on the very next request. Only the premium feature is locked;
   nothing else in LabFlowLIS depends on this.
   ========================================================================== */
import mongoose from "mongoose";
import { Tenant } from "../models/tenant.model.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export const PREMIUM_PRICE_INR = 699;
export const MACHINE_CONNECTOR_TRIAL_DAYS = Math.min(90, Math.max(1, Number.parseInt(process.env.MACHINE_CONNECTOR_TRIAL_DAYS, 10) || 14));

export const ACCESS_FIELDS = "name premium featureTrials.machineConnector";

const time = (value) => {
    if (!value) return null;
    const t = new Date(value).getTime();
    return Number.isFinite(t) ? t : null;
};

export function formatDate(value) {
    const t = time(value);
    if (!t) return "";
    try {
        return new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });
    } catch {
        return new Date(t).toISOString().slice(0, 10);
    }
}

export const priceOf = (tenant) => {
    const p = Number(tenant?.premium?.pricePerMonth);
    return Number.isFinite(p) && p > 0 ? Math.round(p) : PREMIUM_PRICE_INR;
};

/** Premium plan of a lab right now. */
export function premiumStatus(tenant, now = Date.now()) {
    const p = tenant?.premium || {};
    const onPremium = p.plan === "premium";
    const endsAt = time(p.endsAt);
    const active = onPremium && (!endsAt || endsAt > now);
    return {
        plan: onPremium ? "premium" : "basic",
        active,
        startedAt: p.startedAt || null,
        endsAt: p.endsAt || null,
        endedAt: p.endedAt || null,
        // had Premium before (expired or switched back to Basic)
        lapsed: !active && Boolean(time(p.startedAt)),
        lapsedAt: !active ? (onPremium ? p.endsAt : p.endedAt || p.endsAt) || null : null,
        daysLeft: active && endsAt ? Math.max(1, Math.ceil((endsAt - now) / DAY_MS)) : null,
        pricePerMonth: priceOf(tenant),
    };
}

/** Everything the page and the API need to know about Machine Connector access. */
export function machineConnectorAccess(tenant, now = Date.now()) {
    const premium = premiumStatus(tenant, now);
    const t = tenant?.featureTrials?.machineConnector || {};
    const trialStart = time(t.startedAt);
    const trialEnd = time(t.endsAt);
    const trialActive = Boolean(trialEnd && trialEnd > now);
    const trialUsed = Boolean(trialStart || trialEnd);

    let state;
    if (premium.active) state = "premium";
    else if (trialActive) state = "trial";
    else if (premium.lapsed) state = "premium_ended";
    else if (trialUsed) state = "trial_ended";
    else state = "trial_available";

    const price = priceOf(tenant);
    const priceText = `₹${price}/month`;
    const daysLeft = trialActive ? Math.max(1, Math.ceil((trialEnd - now) / DAY_MS)) : 0;
    const messages = {
        premium: premium.endsAt ? `LabFlow Premium is active until ${formatDate(premium.endsAt)}.` : "LabFlow Premium is active.",
        trial: `Free trial: ${daysLeft} day${daysLeft === 1 ? "" : "s"} left (ends ${formatDate(t.endsAt)}). Upgrade to LabFlow Premium (${priceText}) to keep using Machine Connector after the trial.`,
        trial_available: `Machine Connector is a LabFlow Premium feature. Start your free ${MACHINE_CONNECTOR_TRIAL_DAYS}-day trial - no payment needed.`,
        trial_ended: `Your free trial of Machine Connector ended on ${formatDate(t.endsAt)}. Upgrade to LabFlow Premium (${priceText}) to continue. Everything else in LabFlowLIS keeps working as usual.`,
        premium_ended: `Your LabFlow Premium plan ended on ${formatDate(premium.lapsedAt)}. Renew Premium (${priceText}) to continue using Machine Connector. Everything else in LabFlowLIS keeps working as usual.`,
    };

    return {
        feature: "machineConnector",
        allowed: state === "premium" || state === "trial",
        state,
        plan: premium.plan,
        message: messages[state],
        premium: {
            active: premium.active,
            startedAt: premium.startedAt,
            endsAt: premium.endsAt,
            lapsedAt: premium.lapsedAt,
            daysLeft: premium.daysLeft,
        },
        trial: {
            days: MACHINE_CONNECTOR_TRIAL_DAYS,
            startedAt: t.startedAt || null,
            endsAt: t.endsAt || null,
            active: trialActive,
            used: trialUsed,
            daysLeft,
            startedBy: t.startedBy || "",
        },
        price: { amount: price, currency: "INR", period: "month", text: priceText },
        upgradeRequestedAt: tenant?.premium?.request?.requestedAt || null,
        serverTime: new Date(now).toISOString(),
    };
}

const toObjectId = (id) => {
    const text = String(id?._id || id || "");
    return /^[0-9a-f]{24}$/i.test(text) ? new mongoose.Types.ObjectId(text) : null;
};

export async function loadAccessTenant(tenantId) {
    const id = toObjectId(tenantId);
    if (!id) return null;
    return Tenant.findById(id).select(ACCESS_FIELDS).lean();
}

/**
 * Starts the free trial once per lab (atomic: two clicks never give two trials,
 * and a lab that had Premium before gets no new trial).
 */
export async function startMachineConnectorTrial(tenantId, startedBy = "lab", days = MACHINE_CONNECTOR_TRIAL_DAYS) {
    const id = toObjectId(tenantId);
    if (!id) return null;
    const now = new Date();
    await Tenant.updateOne(
        {
            _id: id,
            "featureTrials.machineConnector.startedAt": null,
            "featureTrials.machineConnector.endsAt": null,
            "premium.startedAt": null,
        },
        {
            $set: {
                "featureTrials.machineConnector.startedAt": now,
                "featureTrials.machineConnector.endsAt": new Date(now.getTime() + days * DAY_MS),
                "featureTrials.machineConnector.startedBy": String(startedBy || "lab").slice(0, 80),
            },
        },
    );
    return loadAccessTenant(id);
}

/**
 * Access of a lab. With autoStartTrial the trial starts by itself for a lab
 * that already uses the feature (machines set up before Premium existed), so
 * no running lab is cut off without notice.
 */
export async function getMachineConnectorAccess(tenantId, { autoStartTrial = false } = {}) {
    let tenant = await loadAccessTenant(tenantId);
    if (!tenant) return { tenant: null, access: null };
    let access = machineConnectorAccess(tenant);
    if (autoStartTrial && access.state === "trial_available") {
        tenant = (await startMachineConnectorTrial(tenant._id, "auto")) || tenant;
        access = machineConnectorAccess(tenant);
    }
    return { tenant, access };
}

export function premiumRequiredBody(access, extra = {}) {
    return {
        success: false,
        code: "PREMIUM_REQUIRED",
        message: access?.message || "Machine Connector needs the LabFlow Premium plan.",
        access,
        ...extra,
    };
}

import { User } from "../../models/user.model.js";
import { SuperAdmin } from "../../models/superAdmin.model.js";

/**
 * Append a lightweight audit event onto User.activities (or SuperAdmin.activities).
 * Existing dataRetention/activityLogs.js trims old activity arrays safely.
 */
export async function recordExternalReportAudit({
    actor,
    activityType,
    bookingId = "",
    attachmentId = null,
    details = {},
}) {
    if (!actor?._id) {
        return;
    }

    const entry = {
        activityType,
        details: {
            actorId: String(actor._id),
            actorRole: String(actor.role || ""),
            actorName: String(actor.fullName || actor.username || ""),
            bookingId: String(bookingId || ""),
            ...details,
        },
        reference: attachmentId
            ? {
                  model: "ExternalReportAttachment",
                  id: attachmentId,
              }
            : undefined,
        timestamp: new Date(),
    };

    try {
        const TargetModel = actor.role === "superAdmin" ? SuperAdmin : User;
        await TargetModel.findByIdAndUpdate(actor._id, {
            $push: {
                activities: {
                    $each: [entry],
                    $slice: -25000,
                },
            },
        });
    } catch (err) {
        console.warn("[external-report-audit] Failed to record audit entry:", err?.message || err);
    }
}

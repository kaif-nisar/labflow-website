import mongoose, { Schema } from "mongoose";

/* --------------------------------------------------------------------------
   Audit trail of the Super Admin "User management" page.
   Every change made there is written here with the value before and after
   (passwords never). A deleted user keeps a full snapshot so it can be
   restored from the page. Edits are kept ~13 months, deletions 6 months
   (expireAt TTL).
   -------------------------------------------------------------------------- */
const actorSchema = new Schema(
    {
        id: { type: Schema.Types.ObjectId, default: null },
        name: { type: String, default: "" },
        role: { type: String, default: "" },
    },
    { _id: false }
);

const changeSchema = new Schema(
    {
        path: { type: String, required: true },
        from: { type: Schema.Types.Mixed, default: null },
        to: { type: Schema.Types.Mixed, default: null },
    },
    { _id: false }
);

export const AUDIT_ACTIONS = Object.freeze([
    "update",
    "password",
    "signOut",
    "wallet",
    "activate",
    "deactivate",
    "delete",
    "restore",
    "premium",
]);

const auditSchema = new Schema(
    {
        action: { type: String, enum: AUDIT_ACTIONS, required: true },
        userId: { type: Schema.Types.ObjectId, default: null },
        username: { type: String, default: "" },
        fullName: { type: String, default: "" },
        role: { type: String, default: "" },
        tenantId: { type: Schema.Types.ObjectId, default: null },
        tenantName: { type: String, default: "" },
        actor: { type: actorSchema, default: () => ({}) },
        changes: { type: [changeSchema], default: [] },
        tenantChanges: { type: [changeSchema], default: [] },
        note: { type: String, default: "" },
        // delete only: the raw documents as they were, for "Restore"
        snapshot: { type: Schema.Types.Mixed, default: null },
        restoredAt: { type: Date, default: null },
        restoredBy: { type: actorSchema, default: null },
        expireAt: { type: Date, required: true },
    },
    { timestamps: true, collection: "useradminaudits", minimize: false }
);
auditSchema.index({ userId: 1, createdAt: -1 });
auditSchema.index({ action: 1, createdAt: -1 });
auditSchema.index({ expireAt: 1 }, { expireAfterSeconds: 0 });

export const UserAdminAudit = mongoose.model("UserAdminAudit", auditSchema);

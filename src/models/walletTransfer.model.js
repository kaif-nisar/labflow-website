/* ==========================================================================
   Wallet transfer journal
   --------------------------------------------------------------------------
   One row per money movement made from the Assign Credit pages (send, take
   back, lab top-up). The Ledger rows stay the account statement; this row
   adds what the ledger cannot hold:
   - requestKey: the browser's idempotency key. A retried request (lost
     response, double submit, flaky network) finds this row and gets the first
     result back instead of moving the money a second time;
   - performedBy: the person who pressed the button (staff act for their
     parent account, the ledger only knows the account).
   ========================================================================== */
import mongoose, { Schema } from "mongoose";

const walletTransferSchema = new Schema(
    {
        tenantId: { type: Schema.Types.ObjectId, ref: "Tenant", index: true },
        transactionId: { type: String, required: true, unique: true },
        requestKey: { type: String },
        kind: { type: String, enum: ["send", "reclaim", "topup"], required: true },
        // the account the money moved for (staff: their parent account)
        accountId: { type: Schema.Types.ObjectId, ref: "User", required: true },
        // the other account (none for a top-up)
        targetId: { type: Schema.Types.ObjectId, ref: "User", default: null },
        targetRole: { type: String, default: "" },
        targetName: { type: String, default: "" },
        amount: { type: Number, required: true },
        remarks: { type: String, default: "" },
        status: { type: String, enum: ["pending", "completed"], default: "pending" },
        accountBalanceAfter: { type: Number, default: null },
        targetBalanceAfter: { type: Number, default: null },
        performedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
        performedByName: { type: String, default: "" },
        performedByRole: { type: String, default: "" },
    },
    { timestamps: true }
);

// One key per account: the same key can never move money twice.
walletTransferSchema.index(
    { accountId: 1, requestKey: 1 },
    { unique: true, partialFilterExpression: { requestKey: { $type: "string" } } }
);
walletTransferSchema.index({ accountId: 1, createdAt: -1 });

export const WalletTransfer = mongoose.model("WalletTransfer", walletTransferSchema);

import mongoose, { Schema } from "mongoose";

// Plain-language text printed next to a result on the Smart Report PDF.
// Only notes a doctor of the lab has approved are ever printed. The built-in drafts live in
// smartReportDrafts.js and reach this collection only when the lab saves or approves them.
const smartReportNoteSchema = new Schema(
    {
        tenantId: { type: Schema.Types.ObjectId, ref: "Tenant", required: true },
        slug: { type: String, required: true, trim: true },
        title: { type: String, required: true, trim: true },
        // Test names as they appear on the reports, and their normalized form used for matching.
        testNames: { type: [String], default: [] },
        testKeys: { type: [String], default: [] },
        about: { type: String, default: "" },
        low: { type: String, default: "" },
        high: { type: String, default: "" },
        isApproved: { type: Boolean, default: false },
        // Doctor who approved the wording, and the login the approval was saved from.
        approvedByName: { type: String, default: "" },
        approvedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
        approvedAt: { type: Date, default: null },
        updatedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    },
    { timestamps: true }
);

smartReportNoteSchema.index({ tenantId: 1, slug: 1 }, { unique: true });

export const SmartReportNote =
    mongoose.models.SmartReportNote || mongoose.model("SmartReportNote", smartReportNoteSchema);

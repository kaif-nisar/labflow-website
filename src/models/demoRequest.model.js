import mongoose from "mongoose";

// Leads from the "Book a Free Demo" form on the public landing page.
const demoRequestSchema = new mongoose.Schema(
    {
        fullName: { type: String, required: true, trim: true, maxlength: 80 },
        mobile: { type: String, required: true, trim: true, match: /^[6-9]\d{9}$/ },
        businessName: { type: String, required: true, trim: true, maxlength: 120 },
        city: { type: String, required: true, trim: true, maxlength: 60 },
        plan: { type: String, required: true, enum: ["basic", "pro", "not-sure"] },
        preferredDate: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
        preferredTime: { type: String, required: true, match: /^\d{2}:\d{2}$/ },
        message: { type: String, trim: true, maxlength: 500, default: "" },
        source: { type: String, trim: true, maxlength: 40, default: "landing" },
        status: { type: String, enum: ["new", "contacted", "scheduled", "done", "closed"], default: "new" },
        emailNotified: { type: Boolean, default: false },
    },
    { timestamps: true }
);

demoRequestSchema.index({ mobile: 1, createdAt: -1 });

export const DemoRequest = mongoose.model("DemoRequest", demoRequestSchema);

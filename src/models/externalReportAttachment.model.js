import mongoose, { Schema } from "mongoose";
import {
    HARD_LIMITS,
    SIXTY_DAYS_MS,
    computeExpiresAt,
} from "../config/externalReports.config.js";

const uploadedBySchema = new Schema(
    {
        id: { type: Schema.Types.ObjectId, default: null },
        role: { type: String, default: "" },
        name: { type: String, default: "" },
    },
    { _id: false }
);

const patientSnapshotSchema = new Schema(
    {
        name: { type: String, default: "" },
        patientId: { type: String, default: "" },
    },
    { _id: false }
);

const storageMetadataSchema = new Schema(
    {
        provider: {
            type: String,
            enum: ["cloudinary", "local"],
            required: true,
        },
        publicId: { type: String, required: true },
        resourceType: { type: String, default: "raw" },
        deliveryType: {
            type: String,
            enum: ["authenticated", "private", "local"],
            default: "authenticated",
        },
        bytes: { type: Number, required: true, min: 0 },
    },
    { _id: false }
);

const letterheadSettingsSchema = new Schema(
    {
        applyLetterhead: { type: Boolean, default: true },
        cropTopMm: {
            type: Number,
            default: 0,
            min: HARD_LIMITS.CROP_MM_MIN,
            max: HARD_LIMITS.CROP_MM_MAX,
        },
        cropBottomMm: {
            type: Number,
            default: 0,
            min: HARD_LIMITS.CROP_MM_MIN,
            max: HARD_LIMITS.CROP_MM_MAX,
        },
        fitMode: {
            type: String,
            enum: ["overlay", "fit-inside-safe-area"],
            default: "fit-inside-safe-area",
        },
    },
    { _id: false }
);

const externalReportAttachmentSchema = new Schema(
    {
        tenantId: {
            type: Schema.Types.ObjectId,
            ref: "Tenant",
            required: true,
        },
        bookingObjectId: {
            type: Schema.Types.ObjectId,
            ref: "newBooking",
            required: true,
        },
        bookingId: {
            type: String,
            required: true,
            trim: true,
        },
        patientSnapshot: {
            type: patientSnapshotSchema,
            default: () => ({}),
        },
        originalFileName: {
            type: String,
            required: true,
            trim: true,
        },
        displayLabel: {
            type: String,
            required: true,
            trim: true,
        },
        sourceLabName: {
            type: String,
            default: "Reference lab",
            trim: true,
        },
        testNames: {
            type: [String],
            default: [],
        },
        notes: {
            type: String,
            default: "",
            trim: true,
        },
        storage: {
            type: storageMetadataSchema,
            required: true,
        },
        mimeTypeOriginal: {
            type: String,
            enum: ["application/pdf", "image/jpeg", "image/png"],
            required: true,
        },
        pageCount: {
            type: Number,
            required: true,
            min: 1,
        },
        sha256: {
            type: String,
            required: true,
        },
        letterhead: {
            type: letterheadSettingsSchema,
            default: () => ({}),
        },
        includeByDefault: {
            type: Boolean,
            default: true,
        },
        sortOrder: {
            type: Number,
            default: 0,
        },
        uploadedBy: {
            type: uploadedBySchema,
            default: () => ({}),
        },
        uploadedAt: {
            type: Date,
            required: true,
            immutable: true,
            default: Date.now,
        },
        expiresAt: {
            type: Date,
            required: true,
            immutable: true,
        },
        status: {
            type: String,
            enum: ["active", "deleting", "deleted", "delete_failed"],
            default: "active",
        },
        deleteLeaseUntil: {
            type: Date,
            default: null,
        },
        deleteAttempts: {
            type: Number,
            default: 0,
        },
        nextRetryAt: {
            type: Date,
            default: null,
        },
        lastDeleteError: {
            type: String,
            default: "",
        },
        deletedAt: {
            type: Date,
            default: null,
        },
        deleteReason: {
            type: String,
            default: "",
        },
        bytesFreed: {
            type: Number,
            default: 0,
        },
    },
    {
        timestamps: true,
        collection: "externalreportattachments",
    }
);

externalReportAttachmentSchema.index({ bookingId: 1, status: 1 });
externalReportAttachmentSchema.index({ tenantId: 1, status: 1 });
externalReportAttachmentSchema.index({ expiresAt: 1, status: 1 });
externalReportAttachmentSchema.index({ sha256: 1, bookingId: 1 });
externalReportAttachmentSchema.index({ tenantId: 1, bookingId: 1, status: 1, sortOrder: 1 });
externalReportAttachmentSchema.index({ status: 1, nextRetryAt: 1 });

// Server-side immutable 60-day TTL ceiling: never allow an expiry beyond uploadedAt + 60 days.
externalReportAttachmentSchema.pre("validate", function enforceSixtyDayCeiling(next) {
    if (!this.uploadedAt) {
        this.uploadedAt = new Date();
    }
    const maxAllowed = new Date(this.uploadedAt.getTime() + SIXTY_DAYS_MS);
    if (!this.expiresAt) {
        this.expiresAt = computeExpiresAt(this.uploadedAt);
    } else if (this.expiresAt.getTime() > maxAllowed.getTime()) {
        this.expiresAt = maxAllowed;
    }
    next();
});

function rejectImmutableExpiryMutation(next) {
    const update = this.getUpdate ? this.getUpdate() : null;
    if (!update || typeof update !== "object") {
        return next();
    }
    const touchedSet = update.$set || {};
    const hasTopLevel =
        Object.prototype.hasOwnProperty.call(update, "expiresAt") ||
        Object.prototype.hasOwnProperty.call(update, "uploadedAt");
    const hasInSet =
        Object.prototype.hasOwnProperty.call(touchedSet, "expiresAt") ||
        Object.prototype.hasOwnProperty.call(touchedSet, "uploadedAt");
    if (hasTopLevel || hasInSet) {
        return next(new Error("expiresAt and uploadedAt are immutable on external report attachments"));
    }
    return next();
}

externalReportAttachmentSchema.pre("findOneAndUpdate", rejectImmutableExpiryMutation);
externalReportAttachmentSchema.pre("updateOne", rejectImmutableExpiryMutation);
externalReportAttachmentSchema.pre("updateMany", rejectImmutableExpiryMutation);

export const ExternalReportAttachment =
    mongoose.models.ExternalReportAttachment ||
    mongoose.model("ExternalReportAttachment", externalReportAttachmentSchema);

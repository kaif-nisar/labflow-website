import mongoose, { Schema } from "mongoose";

const testReferenceValueSchema = new Schema(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      index: true,
    },
    testId: {
      type: Schema.Types.ObjectId,
      ref: "testSchema",
      default: null,
      index: true,
    },
    parameterId: {
      type: Schema.Types.ObjectId,
      index: true,
      default: null,
    },
    valueName: {
      type: String,
      required: true,
      trim: true,
    },
    isAbnormal: {
      type: Boolean,
      default: false,
    },
    // Library grouping for the Enter Result picker ("Colour", "Grade", ...).
    group: {
      type: String,
      default: "",
      trim: true,
    },
    sortOrder: {
      type: Number,
      default: null,
    },
    // true when the value came from the built-in default library
    isSystem: {
      type: Boolean,
      default: false,
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    updatedBy: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
  },
  {
    timestamps: true,
  }
);

testReferenceValueSchema.index(
  { tenantId: 1, valueName: 1 },
  { unique: true, partialFilterExpression: { valueName: { $exists: true } } }
);

const TestReferenceValue =
  mongoose.models.TestReferenceValue ||
  mongoose.model("TestReferenceValue", testReferenceValueSchema);

// One row per lab: which version of the default value library it has received.
const textValueLibrarySeedSchema = new Schema(
  {
    tenantId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
    },
    version: {
      type: Number,
      default: 0,
    },
  },
  { timestamps: true }
);

const TextValueLibrarySeed =
  mongoose.models.TextValueLibrarySeed ||
  mongoose.model("TextValueLibrarySeed", textValueLibrarySeedSchema);

export { TestReferenceValue, TextValueLibrarySeed };

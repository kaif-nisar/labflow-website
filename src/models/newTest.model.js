import mongoose, { Schema } from "mongoose";

const defaultresultSchema = new Schema({
  gender: String,
  minAge: String,
  minAgeUnit: String,
  maxAge: String,
  maxAgeUnit: String,
  lowerValue: String,
  upperValue: String,
});

const parameterSchema = new Schema({
  originalParameterId: {
    type: Schema.Types.ObjectId,
    default: null,
  },
  masterParameterKey: {
    type: String,
    required: true,
    trim: true,
    index: true,
  },
  forRandom: {
    type: Boolean,
    default: false
  },
  order: Number,
  Para_name: String,
  unit: String,
  groupby: String,
  defaultresult: String,
  NormalValue: [defaultresultSchema],
  text: String,
  ValueType: String,
    lowerRange: Number,
  upperRange: Number
});

const radiologyStudySchema = new Schema(
  {
    modality: {
      type: String,
      enum: ["XRAY", "USG", "CT", "MRI", "MAMMO", "DEXA", "OTHER"],
      required: true,
    },
    templateId: { type: Schema.Types.ObjectId, ref: "radiologyTemplate", default: null },
    views: { type: [String], default: [] },
    bodyPart: { type: String, default: "" },
    // PC&PNDT: obstetric / pregnancy-related ultrasound
    pcpndt: { type: Boolean, default: false },
    // stable key of the starter catalogue entry this test was installed from
    catalogKey: { type: String, default: "" },
  },
  { _id: false }
);

const TestSchema = new Schema(
  {
    order: {
      type: Number,
      default: 1,
    },
    bookingCode: {
      type: Number,
      default: null,
      index: true,
    },
    Name: {
      type: String,
      required: true,
    },
    Short_name: {
      type: String,
    },
    // Other names the test is asked for ("Hemogram", "Sonography KUB" ...).
    // Only used by search (booking page); see src/utils/testAliases.js.
    aliases: {
      type: [String],
      default: undefined,
    },
    category: {
      type: Object,
    },
    Price: {
      type: Number,
      required: true,
    },
    final_price: {
      type: Number,
      required: true,
    },
    tat: {
      type: String,
    },
    parameters: [parameterSchema],
    sampleType: {
      type: String,
      required: true,
    },
    method: String,
    instrument: String,
    interpretation: String,
    hideMethod: {
      type: Boolean,
    },
    hideInstrument: {
      type: Boolean,
    },
    hideMethodInstrument: {
      type: Boolean,
      default: false,
    },
    hideInterpretation: {
      type: Boolean,
      default: false,
    },
    isDocumentedTest: {
      type: Boolean,
      default: false,
    },
    // Radiology study (X-Ray / Ultrasound ...). Absent on every pathology test.
    // The test books, bills and edits exactly like any other test; the
    // report is written in the Radiology module (src/models/radiology.model.js).
    radiology: {
      type: radiologyStudySchema,
      default: undefined,
    },
    // false = hidden from the booking catalogue (existing bookings keep it).
    // Missing on old tests, which therefore stay bookable.
    isActive: {
      type: Boolean,
      default: true,
    },

    // Multi-tenant fields
    tenantId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: function () {
        // Sirf SuperAdmin ke liye optional hai
        return this.createdByRole !== "superAdmin";
      },
      default: null, // Default to null for SuperAdmin tests
      index: true, // For faster queries by tenant
    },
    createdByRole: {
      type: String,
      enum: ["superAdmin", "admin"], // Role of the user who created the test
    },
    // Fields for test ownership and rental management
    isBaseTest: {
      type: Boolean,
      default: false, // True if created by SuperAdmin as a template
    },

    // If this test was rented/purchased from the SuperAdmin
    purchasedFromBaseTest: {
      type: Boolean,
      default: false,
    },

    // Reference to original test if purchased/rented
    originalTestId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "testSchema",
    },

    // For SuperAdmin tests: which tenants have purchased this test
    purchasedBy: [
      {
        tenantId: {
          type: mongoose.Schema.Types.ObjectId,
          ref: "User",
        },
        purchaseDate: {
          type: Date,
          default: Date.now,
        },
        purchasePrice: Number,
      },
    ],

    assignedPrices: [
      {
        userId: mongoose.Schema.Types.ObjectId, // Assignee (Franchisee or Subfranchisee)
        assignedBy: mongoose.Schema.Types.ObjectId, // Assigner (Admin, Superfranchisee, or Franchisee)
        basePrice: Number, // Original base price of the test
        price: Number, // Price set during assignment
        commission: Number, // Commission for the assigner
        assignedAt: { type: Date, default: Date.now }, // Timestamp
      },
    ],
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
  },
  {
    timestamps: true,
  }
);

TestSchema.index({ Name: 1, tenantId: 1 }, { unique: true });
TestSchema.index({ tenantId: 1, Name: 1 });
TestSchema.index({ tenantId: 1, "assignedPrices.userId": 1, Name: 1 });
TestSchema.index({ tenantId: 1, bookingCode: 1 });
TestSchema.index({ tenantId: 1, "radiology.modality": 1 });

// Create the model
const testSchema =
  mongoose.models.testSchema || mongoose.model("testSchema", TestSchema);

export { testSchema };

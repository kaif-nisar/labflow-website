import mongoose, { Schema } from "mongoose"

const tableSchema = new Schema({
    typeOfSample: {
        type: String
    },
    barcodeId: {
        type: String,
        required: true
    },
    testName: {
        type: String
    },
    ids: [
        {
            id: {
                type: mongoose.Types.ObjectId
            },
            collectionName: String
        },
    ]
})

const selectedBookingItemSchema = new Schema(
    {
        itemId: {
            type: mongoose.Schema.Types.ObjectId,
            required: true
        },
        itemType: {
            type: String,
            enum: ['test', 'panel', 'package'],
            required: true
        },
        itemName: {
            type: String,
            required: true
        },
        shortName: {
            type: String,
            default: ""
        },
        sampleTypes: {
            type: [String],
            default: []
        },
        price: {
            type: Number,
            required: true
        },
        basePrice: {
            type: Number,
            default: 0
        },
        mrpPrice: {
            type: Number,
            default: 0
        },
        rateSource: {
            type: String,
            enum: ['self', 'doctor-rate-card', 'catalog-default'],
            default: 'self'
        },
        selectedViaGroupId: {
            type: mongoose.Schema.Types.ObjectId,
            default: null
        },
        selectedViaGroupName: {
            type: String,
            default: ""
        }
    },
    { _id: false }
)

const doctorSnapshotSchema = new Schema(
    {
        displayName: {
            type: String,
            default: ""
        },
        email: {
            type: String,
            default: ""
        },
        firstName: {
            type: String,
            default: ""
        },
        lastName: {
            type: String,
            default: ""
        },
        source: {
            type: String,
            default: "snapshot"
        }
    },
    { _id: false }
)

// Cancellation lifecycle (see src/utils/bookingCancellation.js).
// A cancelled booking stays restorable until purgeAt; after that it and all
// related data are deleted by the purge job.
const bookingCancellationSchema = new Schema(
    {
        cancelledAt: { type: Date },
        cancelledBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
        cancelledByName: { type: String, default: "" },
        reason: { type: String, default: "" },
        previousStatus: { type: String, default: "" },
        retentionDays: { type: Number, default: 30 },
        purgeAt: { type: Date },
        // ledger entries written by the cancellation (mirrored again on restore)
        ledgerTransactionId: { type: String, default: "" },
        walletAdjusted: { type: Boolean, default: false },
        refundAmount: { type: Number, default: 0 },
        commissionReversed: { type: Number, default: 0 },
        targetId: { type: Schema.Types.ObjectId, default: null },
        targetAmount: { type: Number, default: 0 },
        // barcode state at cancel time, re-applied on restore
        acceptedBarcodes: { type: [Schema.Types.Mixed], default: [] },
        prePrintedBarcodes: { type: [String], default: [] },
        restorable: { type: Boolean, default: true },
        // set while a restore / purge is running (stale after 10 minutes)
        lockedAt: { type: Date, default: null },
    },
    { _id: false }
)

const bookingLifecycleEventSchema = new Schema(
    {
        action: { type: String, enum: ['cancelled', 'restored'] },
        at: { type: Date, default: Date.now },
        by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
        byName: { type: String, default: "" },
        reason: { type: String, default: "" },
    },
    { _id: false }
)

const reportReleaseSchema = new Schema(
    {
        released: { type: Boolean, default: false },
        at: { type: Date, default: Date.now },
        by: { type: Schema.Types.ObjectId, ref: 'User', default: null },
        byName: { type: String, default: "" },
        note: { type: String, default: "" },
    },
    { _id: false }
)

const paymentEntrySchema = new Schema(
    {
        amount: { type: Number, required: true },
        mode: { type: String, default: "Cash" },
        note: { type: String, default: "" },
        receivedAt: { type: Date, default: Date.now },
        receivedBy: { type: Schema.Types.ObjectId, ref: 'User' },
        receivedByName: { type: String, default: "" }
    },
    { _id: true }
)

// Franchise bookings: what the lab earns over its own price. Per item, the
// lab keeps the booker's rate minus the commissions paid up the network; its
// commission is that minus the item's own price (final_price) at booking time.
// Written once with the booking (src/utils/labCommission.js), never recomputed.
const labCommissionItemSchema = new Schema(
    {
        itemId: { type: Schema.Types.ObjectId },
        itemType: { type: String, default: "" },
        itemName: { type: String, default: "" },
        franchiseRate: { type: Number, default: 0 },
        labReceives: { type: Number, default: 0 },
        labPrice: { type: Number, default: null },
        commission: { type: Number, default: 0 },
    },
    { _id: false }
)

const labCommissionSchema = new Schema(
    {
        total: { type: Number, default: 0 },
        items: { type: [labCommissionItemSchema], default: [] },
    },
    { _id: false }
)

const TestBookingSchema = new Schema({
    bookingId: {
        type: String,
        unique: true,
        required: true
    },
    date: {
        type: Date
    },
    time: {
        type: String
    },
    courierName: {
        type: String
    },
    courierId: {
        type: String
    },
    patientName: {
        type: String,
        required: true
    },
    year: {
        type: String
    },
    gender: {
        type: String,
        required: true
    },
    patientPhone: {
        type: String,
    },
    doctorName: {
        type: String
    },
    labName: {
        type: String
    },
    franchisee: {
        type: String
    },
    clinicalHistory: {
        type: String
    },
    file: {
        type: String
    },
    editHistory: [
        {
            fieldName: String,              // kaunsi field change hui
            oldValue: mongoose.Schema.Types.Mixed, // pehle kya tha
            newValue: mongoose.Schema.Types.Mixed, // ab kya hai
            editedById: { type: Schema.Types.ObjectId, ref: 'User' },
            editedByName: String,
            editedAt: { type: Date, default: Date.now }
        }
    ],
    tableData: [tableSchema],
    selectedItems: {
        type: [selectedBookingItemSchema],
        default: []
    },
    total: {
        type: Number,
        required: true
    },
    subFranchisee: {
        type: String
    },
    subFranchiseeId: {
        type: Schema.Types.ObjectId
    },
    savedDoctor: {
        type: String
    },
    savedDoctorId: {
        type: Schema.Types.ObjectId,
        ref: "doctor"
    },
    savedDoctorEmail: {
        type: String,
        default: ""
    },
    savedDoctorMeta: {
        type: doctorSnapshotSchema,
        default: () => ({})
    },
    savedLab: {
        type: String
    },
    savedLabId: {
        type: Schema.Types.ObjectId
    },
    status: {
        type: String,
        default: 'On Hold'
    },
    isreportready: {
        type: Boolean,
        default: false
    },
    categorizedPDF: {
        type: Boolean,
        default: true
    },
    registeredOn: {
        type: String
    },
    collectedOn: {
        type: String
    },
    receivedOn: {
        type: String
    },
    reportedOn: {
        type: String
    },
    discountamount: {
        type: Number,
        default: 0
    },
    discountunit: {
        type: Number,
        default: 0
    },
    // ---- Patient payment / due tracking (see src/utils/bookingPayment.js) ----
    paymentTracked: {
        type: Boolean,
        default: false
    },
    netAmount: {
        type: Number,
        default: 0
    },
    amountPaid: {
        type: Number,
        default: 0
    },
    dueAmount: {
        type: Number,
        default: 0
    },
    paymentStatus: {
        type: String,
        enum: ['paid', 'partial', 'unpaid'],
        default: 'paid'
    },
    paymentMode: {
        type: String,
        default: ''
    },
    payments: {
        type: [paymentEntrySchema],
        default: []
    },
    // Lab override: let the patient download the report while a due is still
    // pending (see src/utils/reportPaymentGate.js). Absent = locked while due.
    reportRelease: {
        type: reportReleaseSchema,
        default: undefined
    },
    tenantId: { type: mongoose.Schema.Types.ObjectId, ref: 'Tenant' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // Reference to the creator
    createdbyuser: { type: String, ref: 'User' }, // Reference to the creator
    commissions: [
        {
            userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
            role: { type: String, enum: ['superFranchisee', 'franchisee', 'subFranchisee'] },
            amount: { type: Number },
            createdAt: { type: Date, default: Date.now },
        },
    ],
    cancellation: {
        type: bookingCancellationSchema,
        default: undefined
    },
    // franchise bookings only (see labCommissionSchema)
    labCommission: {
        type: labCommissionSchema,
        default: undefined
    },
    cancellationLog: {
        type: [bookingLifecycleEventSchema],
        default: []
    },
    createdAt: { type: Date, default: Date.now }
}, {
    timestamps: true
})

TestBookingSchema.index({ tenantId: 1, status: 1, createdAt: -1 });
TestBookingSchema.index({ tenantId: 1, createdAt: -1 });
TestBookingSchema.index({ tenantId: 1, createdBy: 1, createdAt: -1 });
TestBookingSchema.index({ tenantId: 1, date: -1 });
TestBookingSchema.index({ tenantId: 1, createdAt: -1, total: 1 });
TestBookingSchema.index({ tenantId: 1, createdAt: 1, status: 1, total: 1 });
TestBookingSchema.index({ tenantId: 1, createdBy: 1, createdAt: 1, status: 1 });
TestBookingSchema.index({ tenantId: 1, "tableData.testName": 1 });
TestBookingSchema.index({ tenantId: 1, "tableData.barcodeId": 1 });
TestBookingSchema.index({ tenantId: 1, bookingId: 1 });
TestBookingSchema.index({ tenantId: 1, patientName: 1 });
TestBookingSchema.index({ tenantId: 1, patientPhone: 1 });
TestBookingSchema.index({ tenantId: 1, paymentTracked: 1, paymentStatus: 1, createdAt: -1 });
// Cancelled tab (newest cancellations first) and the auto-delete job
TestBookingSchema.index({ tenantId: 1, status: 1, "cancellation.cancelledAt": -1 });
TestBookingSchema.index({ status: 1, "cancellation.purgeAt": 1 });

const newBooking = mongoose.model("testBooking", TestBookingSchema)

export { newBooking }

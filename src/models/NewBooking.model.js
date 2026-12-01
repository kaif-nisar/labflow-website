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

const newBooking = mongoose.model("testBooking", TestBookingSchema)

export { newBooking }

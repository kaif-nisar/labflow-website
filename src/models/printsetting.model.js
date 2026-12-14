import mongoose, { Schema } from "mongoose";

const customizationSchema = new mongoose.Schema({
    tenantId: {
        type: mongoose.Types.ObjectId,
        ref: 'User'
    },
    createdBy: {
        type: mongoose.Types.ObjectId,
        ref: 'User'
    },
    bookingId: {
        type: String,
        default: ""
    },
    DownloadPdf: {
        type: Boolean,
        default: false
    },
    showInvest: {
        type: Boolean,
        default: true
    },
    showInvestExplicit: {
        type: Boolean,
        default: false
    },
    signatureLayout: {
        type: mongoose.Schema.Types.Mixed,
        default: null
    },
    BoldRow: {
        type: Boolean,
        default: true
    },
    HLinred: {
        type: Boolean,
        default: true
    },
    HighLow: {
        type: Boolean,
        default: true
    },
    RowSpacing: {
        type: Number,
        default: 7
    },
    selectedFontSize: {
        type: Number,
        default: 12
    },
    selectedFontFamily: {
        type: String,
        default: "Arial"
    },
    hideCategories: {
        type: Boolean,
        default: false
    },
    hideTableHeadings: {
        type: Boolean,
        default: false
    },
    hasUserSavedPrintSettings: {
        type: Boolean,
        default: false
    },
    reportId: {
        type: Schema.Types.ObjectId
    },
    htmlContent: String, // Save only the path of the generated PDF
    cssContent: String,
    header: String,
    footer: String,
    backgroundImageUrl: String,  // Path to the saved PDF
    headermargin: {
        type: String,
        default: "2.8"
    },
    footermargin: {
        type: String,
        default: "1"
    },
    marginRight: {
        type: String,
        default: "0"
    },
    marginLeft: {
        type: String,
        default: "0"
    },
    LeftsignPd: {
        type: String,
        default: "0",
    },
    Rightsignpd: {
        type: String,
        default: "0",
    },
    investigationmargin: {
        type: Number,
        default: 1
    },
    showlab: {
        type: Boolean,
        default: false
    },
    showdoctorfirst: {
        type: Boolean,
        default: true
    },
    showdoctorsecond: {
        type: Boolean,
        default: true
    },
    fileInputLab: {
        type: String,
        default: ""
    },
    fileInputDoctorleft: {
        type: String,
        default: ""
    },
    fileInputDoctorright: {
        type: String,
        default: ""
    },
    fileInputLabtext: {
        type: String,
        default: ""
    },
    fileInputDoctorlefttext: {
        type: String,
        default: ""
    },
    fileInputDoctorrighttext: {
        type: String,
        default: ""
    },
    updatedAt: {
        type: Date,
        default: Date.now,
    },
    pdfformat: {
        type: String,
        default: ""
    },
    isdocumented: {
        type: Boolean,
        default: false
    }
},
    { timestamps: true }
);

customizationSchema.index({ reportId: 1 });
customizationSchema.index({ tenantId: 1, createdBy: 1, reportId: 1 });

const customization = mongoose.model('Customization', customizationSchema);

export { customization }

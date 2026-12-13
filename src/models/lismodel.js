import mongoose, {Schema} from "mongoose"

const lisschema = new Schema({
    lisData: {
        type: Object,
        default: null
    }
}, {
    timestamps: true
});

// "Get LIS" looks results up by barcode inside one lab; Machine Connector
// lists a machine's recent results and skips messages a bridge re-sends.
lisschema.index({ "lisData.sample_id": 1, createdAt: 1 });
lisschema.index({ "lisData._connectorId": 1, createdAt: -1 });
lisschema.index({ "lisData._messageId": 1 }, { sparse: true });

const lisdata = mongoose.model("lisdata", lisschema)

export {lisdata}
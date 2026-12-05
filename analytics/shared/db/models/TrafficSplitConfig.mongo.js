const { mongoose } = require("../mongo");

// Per-brand traffic split setup: the brand's own buckets (on top of the fixed Meta / Google / Direct / Others) and the
// rules that send a utm_source to a bucket. One document per brand.
const bucketSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    label: { type: String, required: true },
    color: { type: String, required: true },
  },
  { _id: false },
);

const ruleSchema = new mongoose.Schema(
  {
    id: { type: String, required: true },
    matchType: { type: String, required: true },
    pattern: { type: String, required: true },
    bucket: { type: String, required: true },
  },
  { _id: false },
);

const trafficSplitConfigSchema = new mongoose.Schema(
  {
    brand_key: { type: String, required: true, unique: true },
    buckets: { type: [bucketSchema], default: [] },
    rules: { type: [ruleSchema], default: [] },
    updated_by: { type: String, default: null },
    updated_at: { type: Date, default: Date.now },
  },
  { collection: "traffic_split_configs" },
);

module.exports = mongoose.models.TrafficSplitConfig
  || mongoose.model("TrafficSplitConfig", trafficSplitConfigSchema);

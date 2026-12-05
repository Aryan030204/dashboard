// Per-brand traffic split setup: custom buckets (added to the fixed Meta / Google / Direct / Others) and the rules that
// send a utm_source to a bucket. The dashboard does the bucketing; this only stores and checks the setup.

const DEFAULT_BUCKET_IDS = Object.freeze(["meta", "google", "direct", "others"]);
const DEFAULT_BUCKET_LABELS = Object.freeze(["Meta", "Google", "Direct", "Others"]);
const MATCH_TYPES = Object.freeze(["equals", "starts_with", "contains"]);
const MAX_CUSTOM_BUCKETS = 12;
const MAX_RULES = 200;
const MAX_LABEL = 30;
const MAX_PATTERN = 100;

const EMPTY_CONFIG = Object.freeze({ buckets: [], rules: [], updated_at: null, updated_by: null });

class ConfigValidationError extends Error {}

function fail(message) {
  throw new ConfigValidationError(message);
}

// The cleaned setup, or a ConfigValidationError naming the first problem.
function validateTrafficSplitConfig(input) {
  const rawBuckets = Array.isArray(input?.buckets) ? input.buckets : [];
  const rawRules = Array.isArray(input?.rules) ? input.rules : [];
  if (rawBuckets.length > MAX_CUSTOM_BUCKETS) fail(`At most ${MAX_CUSTOM_BUCKETS} custom buckets`);
  if (rawRules.length > MAX_RULES) fail(`At most ${MAX_RULES} rules`);

  const ids = new Set(DEFAULT_BUCKET_IDS);
  const labels = new Set(DEFAULT_BUCKET_LABELS.map((l) => l.toLowerCase()));
  const buckets = rawBuckets.map((raw) => {
    const id = String(raw?.id || "").trim().toLowerCase();
    const label = String(raw?.label || "").trim().replace(/\s+/g, " ");
    const color = String(raw?.color || "").trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(id)) fail("Bucket id must be 1-40 letters, digits, - or _");
    if (DEFAULT_BUCKET_IDS.includes(id)) fail(`"${id}" is a built-in bucket`);
    if (ids.has(id)) fail(`Bucket id "${id}" is used twice`);
    if (!label || label.length > MAX_LABEL) fail(`Bucket name must be 1-${MAX_LABEL} characters`);
    if (labels.has(label.toLowerCase())) fail(`A bucket named "${label}" already exists`);
    if (!/^#[0-9a-f]{6}$/.test(color)) fail(`Colour of "${label}" must look like #12ab34`);
    ids.add(id);
    labels.add(label.toLowerCase());
    return { id, label, color };
  });

  const seenMatchers = new Set();
  const rules = rawRules.map((raw, index) => {
    const id = String(raw?.id || "").trim().slice(0, 64) || `rule_${index + 1}`;
    const matchType = String(raw?.matchType || "").trim().toLowerCase();
    const pattern = String(raw?.pattern || "").trim().toLowerCase();
    const bucket = String(raw?.bucket || "").trim().toLowerCase();
    if (!MATCH_TYPES.includes(matchType)) fail(`Unknown match type "${matchType}"`);
    if (!pattern || pattern.length > MAX_PATTERN) fail(`Rule pattern must be 1-${MAX_PATTERN} characters`);
    if (!ids.has(bucket)) fail(`Rule "${pattern}" points to a bucket that does not exist`);
    const matcher = `${matchType}:${pattern}`;
    if (seenMatchers.has(matcher)) fail(`Rule "${pattern}" (${matchType}) is set twice`);
    seenMatchers.add(matcher);
    return { id, matchType, pattern, bucket };
  });

  return { buckets, rules };
}

function toResponse(doc) {
  if (!doc) return { ...EMPTY_CONFIG };
  return {
    buckets: (doc.buckets || []).map(({ id, label, color }) => ({ id, label, color })),
    rules: (doc.rules || []).map(({ id, matchType, pattern, bucket }) => ({ id, matchType, pattern, bucket })),
    updated_at: doc.updated_at || null,
    updated_by: doc.updated_by || null,
  };
}

function buildTrafficSplitConfigService({ model }) {
  return {
    async getConfig(brandKey) {
      const doc = await model.findOne({ brand_key: brandKey }).lean();
      return toResponse(doc);
    },
    async saveConfig(brandKey, input, updatedBy) {
      const clean = validateTrafficSplitConfig(input);
      const doc = await model
        .findOneAndUpdate(
          { brand_key: brandKey },
          { $set: { ...clean, updated_by: updatedBy || null, updated_at: new Date() } },
          { upsert: true, new: true, setDefaultsOnInsert: true },
        )
        .lean();
      return toResponse(doc);
    },
  };
}

module.exports = {
  buildTrafficSplitConfigService,
  validateTrafficSplitConfig,
  ConfigValidationError,
  DEFAULT_BUCKET_IDS,
  MAX_CUSTOM_BUCKETS,
};

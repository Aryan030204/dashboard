// Traffic split buckets: the fixed Meta / Google / Direct / Others plus a brand's own buckets, and which bucket a
// utm_source lands in. Keep this file free of imports (loaded by `node --test`).

export const DEFAULT_TRAFFIC_BUCKETS = Object.freeze([
  { id: "meta", label: "Meta", color: "#2a78d6", builtIn: true },
  { id: "google", label: "Google", color: "#eb6834", builtIn: true },
  { id: "direct", label: "Direct", color: "#1baf7a", builtIn: true },
  { id: "others", label: "Others", color: "#eda100", builtIn: true },
]);

// Colours offered for new buckets, distinct from the four above.
export const CUSTOM_BUCKET_COLORS = Object.freeze([
  "#7a5af8", "#e04f8c", "#0ea5b7", "#8a6d3b", "#5b8c2a", "#c2410c", "#4f46e5", "#64748b",
]);

const MATCH_PRIORITY = { equals: 1, starts_with: 2, contains: 3 };

// Defaults first, then the brand's custom buckets (anything malformed or clashing with a default is dropped).
export function trafficBuckets(customBuckets = []) {
  const out = DEFAULT_TRAFFIC_BUCKETS.map((b) => ({ ...b }));
  const ids = new Set(out.map((b) => b.id));
  for (const raw of Array.isArray(customBuckets) ? customBuckets : []) {
    const id = String(raw?.id || "").trim().toLowerCase();
    const label = String(raw?.label || "").trim();
    if (!id || !label || ids.has(id)) continue;
    ids.add(id);
    const color = /^#[0-9a-f]{6}$/i.test(String(raw?.color || "")) ? raw.color : CUSTOM_BUCKET_COLORS[(out.length - 4) % CUSTOM_BUCKET_COLORS.length];
    out.push({ id, label, color, builtIn: false });
  }
  return out;
}

// Usable rules, most specific match type first (equals, then starts with, then contains); rules to unknown buckets dropped.
export function normalizeTrafficRules(rules = [], bucketIds = DEFAULT_TRAFFIC_BUCKETS.map((b) => b.id)) {
  const known = new Set(bucketIds);
  return (Array.isArray(rules) ? rules : [])
    .map((rule) => {
      const type = String(rule?.matchType || rule?.type || "").toLowerCase().trim();
      const value = String(rule?.pattern || rule?.value || "").toLowerCase().trim();
      const bucket = String(rule?.bucket || rule?.category || "").toLowerCase().trim();
      if (!MATCH_PRIORITY[type] || !value || !known.has(bucket)) return null;
      return { type, value, bucket };
    })
    .filter(Boolean)
    .sort((a, b) => MATCH_PRIORITY[a.type] - MATCH_PRIORITY[b.type]);
}

// The bucket of a utm_source: the first matching rule, else the built-in Meta / Google / Direct matching, else Others.
export function bucketOfSource(name, normalizedRules = []) {
  const lower = String(name || "").trim().toLowerCase();
  for (const rule of normalizedRules) {
    if (rule.type === "equals" ? lower === rule.value : rule.type === "starts_with" ? lower.startsWith(rule.value) : lower.includes(rule.value)) {
      return rule.bucket;
    }
  }
  const tokens = lower.split(/[^a-z0-9]+/).filter(Boolean);
  if (
    lower.includes("instagram") || lower.includes("facebook") || lower.includes("meta") ||
    tokens.includes("ig") || tokens.includes("insta") || tokens.includes("fb")
  ) {
    return "meta";
  }
  if (lower.includes("google")) return "google";
  if (lower.includes("direct")) return "direct";
  return "others";
}

const pctChange = (curr, prev) => (prev === 0 ? (curr > 0 ? 100 : 0) : ((curr - prev) / prev) * 100);

// Sessions, ATC sessions and orders per bucket for the current and previous window, with each bucket's sources (current window,
// most sessions first). `entries` are { window: "current" | "previous", name, sessions, atc_sessions, orders? }.
export function splitTraffic(entries, { buckets = DEFAULT_TRAFFIC_BUCKETS, rules = [] } = {}) {
  const normalizedRules = normalizeTrafficRules(rules, buckets.map((b) => b.id));
  const stats = new Map(
    buckets.map((b) => [b.id, { curr: { sessions: 0, atc_sessions: 0, orders: 0 }, prev: { sessions: 0, atc_sessions: 0, orders: 0 }, sources: new Map() }]),
  );
  for (const entry of entries) {
    const name = String(entry?.name || "").trim() || "Unknown";
    const bucket = stats.get(bucketOfSource(name, normalizedRules)) || stats.get("others");
    const sessions = Number(entry?.sessions || 0);
    const atc = Number(entry?.atc_sessions || 0);
    const side = entry.window === "current" ? bucket.curr : bucket.prev;
    side.sessions += sessions;
    side.atc_sessions += atc;
    side.orders += Number(entry?.orders || 0);
    if (entry.window === "current") {
      const src = bucket.sources.get(name) || { name, sessions: 0, atc_sessions: 0 };
      src.sessions += sessions;
      src.atc_sessions += atc;
      bucket.sources.set(name, src);
    }
  }
  return buckets.map((b) => {
    const { curr, prev, sources } = stats.get(b.id);
    return {
      id: b.id,
      label: b.label,
      color: b.color,
      builtIn: b.builtIn !== false && DEFAULT_TRAFFIC_BUCKETS.some((d) => d.id === b.id),
      sessions: curr.sessions,
      atc_sessions: curr.atc_sessions,
      prev_sessions: prev.sessions,
      prev_atc_sessions: prev.atc_sessions,
      orders: curr.orders,
      prev_orders: prev.orders,
      delta: pctChange(curr.sessions, prev.sessions),
      atc_delta: pctChange(curr.atc_sessions, prev.atc_sessions),
      sources: Array.from(sources.values()).sort((x, y) => y.sessions - x.sessions),
    };
  });
}

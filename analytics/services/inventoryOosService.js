const { QueryTypes } = require("sequelize");
const { normalizeTimezone, shiftDays, daysInclusive } = require("../shared/utils/date");
const { getShopInventoryCache, getDefaultRedisClient } = require("./productConversionService");
const logger = require("../shared/utils/logger");
const { loadLostRevenueByVariant, lostRevenueFields } = require("./oosLostRevenueService");
const { pad2, zoneOffsetMs, localToUtcMs, parseDbUtc, toDbUtc } = require("../shared/utils/zonedTime");

// Out-of-stock history for the Inventory panel's trend chart.
//
// Source: `inventory_oos_history` in the brand database, written by the inventory ingestion pipeline. One row is
// one variant's stock-out: when it was first seen out of stock, and (once restocked) when it came back and with
// how many units. The pipeline stores UTC (`datetime.utcnow()`), so every timestamp here is read as UTC and only
// converted to the brand's timezone to decide which day/hour it falls in. There are no inventory readings between
// these events, so the chart shows stock-outs and restocks, not a stock level.

const MAX_RANGE_DAYS = 31;
const MAX_HOURLY_RANGE_DAYS = 7;
const EPISODE_LIST_CAP = 500;
const ROW_SAFETY_CAP = 50000;
const OPTIONS_ROW_CAP = 3000;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const HOUR_MS = 3600 * 1000;

const iso = (ms) => (ms === null || ms === undefined ? null : new Date(ms).toISOString());

// ---- request ---------------------------------------------------------------------------------------------------

function bad(message) {
  return { ok: false, status: 400, body: { error: message } };
}

function normalizeOosTrendRequest(query = {}, { timezone } = {}) {
  const start = String(query.start || "").trim();
  const end = String(query.end || query.start || "").trim();
  if (!ISO_DAY.test(start) || !ISO_DAY.test(end)) return bad("start and end must be dates in YYYY-MM-DD format");
  if (end < start) return bad("end cannot be before start");
  const days = daysInclusive(start, end);
  if (!Number.isFinite(days) || days < 1) return bad("start and end must be valid dates");
  if (days > MAX_RANGE_DAYS) return bad(`Date range cannot exceed ${MAX_RANGE_DAYS} days`);

  let granularity = String(query.granularity || "").trim().toLowerCase();
  if (!granularity) granularity = days <= 2 ? "hourly" : "daily";
  if (granularity !== "hourly" && granularity !== "daily") return bad("granularity must be hourly or daily");
  if (granularity === "hourly" && days > MAX_HOURLY_RANGE_DAYS) {
    return bad(`Hourly view is limited to ${MAX_HOURLY_RANGE_DAYS} days`);
  }

  let productId = null;
  if (query.product_id !== undefined && query.product_id !== null && String(query.product_id).trim() !== "") {
    productId = String(query.product_id).trim().split("/").pop();
    if (!/^\d{1,20}$/.test(productId)) return bad("product_id must be a numeric Shopify product id");
  }

  let variantId = null;
  if (query.variant_id !== undefined && query.variant_id !== null && String(query.variant_id).trim() !== "") {
    variantId = String(query.variant_id).trim().split("/").pop();
    if (!/^\d{1,20}$/.test(variantId)) return bad("variant_id must be a numeric Shopify variant id");
  }

  return { ok: true, spec: { start, end, granularity, productId, variantId, timezone: normalizeTimezone(timezone) } };
}

// The list behind the chart's product / variant filter: only the range matters.
function normalizeOosOptionsRequest(query = {}, { timezone } = {}) {
  const normalized = normalizeOosTrendRequest({ start: query.start, end: query.end, granularity: "daily" }, { timezone });
  if (!normalized.ok) return normalized;
  return { ok: true, spec: { start: normalized.spec.start, end: normalized.spec.end, timezone: normalized.spec.timezone } };
}

// ---- bucketing ---------------------------------------------------------------------------------------------------

function buildBuckets({ start, end, granularity, timezone }) {
  const buckets = [];
  for (let day = start; day <= end; day = shiftDays(day, 1)) {
    if (granularity === "daily") {
      buckets.push({ label: day, startMs: localToUtcMs(day, 0, timezone), endMs: localToUtcMs(shiftDays(day, 1), 0, timezone) });
      continue;
    }
    const dayStart = localToUtcMs(day, 0, timezone);
    const dayEnd = localToUtcMs(shiftDays(day, 1), 0, timezone);
    for (let hour = 0, at = dayStart; at < dayEnd; hour += 1, at += HOUR_MS) {
      buckets.push({ label: `${day} ${pad2(hour)}:00`, startMs: at, endMs: Math.min(at + HOUR_MS, dayEnd) });
    }
  }
  return buckets;
}

// `episodes`: [{ s, b, qty }] (epoch ms; b is null while still out of stock).
function fillBuckets(buckets, episodes, nowMs) {
  return buckets.map(({ label, startMs, endMs }) => {
    if (startMs > nowMs) {
      return { start: iso(startMs), label, oos_count: null, new_oos: 0, restocked: 0, restock_qty: 0, future: true };
    }
    // State at the end of the bucket, or right now for the bucket that is still running.
    const at = Math.min(endMs, nowMs + 1);
    let oos = 0;
    let started = 0;
    let restocked = 0;
    let qty = 0;
    for (const e of episodes) {
      if (e.s < at && (e.b === null || e.b >= at)) oos += 1;
      if (e.s >= startMs && e.s < endMs) started += 1;
      if (e.b !== null && e.b >= startMs && e.b < endMs) {
        restocked += 1;
        qty += e.qty || 0;
      }
    }
    return { start: iso(startMs), label, oos_count: oos, new_oos: started, restocked, restock_qty: qty, future: false };
  });
}

// ---- variant names (best effort, from the same Redis cache the inventory table uses) -------------------------

async function loadVariantNames(brandKey, resolveShopSubdomain) {
  try {
    const redis = getDefaultRedisClient();
    const shop = resolveShopSubdomain && resolveShopSubdomain(brandKey);
    if (!redis || !shop) return new Map();
    const cache = await getShopInventoryCache(redis, shop);
    const names = new Map();
    for (const item of (cache && cache.items) || []) {
      if (!item || item.variant_id === undefined || item.variant_id === null) continue;
      names.set(String(item.variant_id).split("/").pop(), {
        sku: String(item.sku || "").trim() || null,
        title: String(item.product_title || "").trim() || null,
      });
    }
    return names;
  } catch (err) {
    logger.warn("[inventoryOos] could not read variant names from the inventory cache", { error: err && err.message });
    return new Map();
  }
}

// ---- service -----------------------------------------------------------------------------------------------------

function isMissingTableError(err) {
  const e = (err && (err.original || err.parent)) || err || {};
  return (e.code === "ER_NO_SUCH_TABLE" || e.errno === 1146) && String(e.message || "").includes("inventory_oos_history");
}

function buildInventoryOosService({
  now = () => Date.now(),
  loadNames = loadVariantNames,
  loadLostRevenue = loadLostRevenueByVariant,
} = {}) {
  // Estimated revenue lost while out of stock in the range (oos_lost_revenue_estimates, same rules as the inventory
  // table's Lost revenue column). With a product / variant picked, only its variants count. Never fails the trend:
  // without the table, or when the query fails, lost_revenue_available is false.
  async function lostRevenueSummary({ conn, start, end, timezone, productId, variantId, episodes }) {
    let byVariant;
    try {
      byVariant = await loadLostRevenue({ conn, start, end, timezone });
    } catch (err) {
      logger.warn("[inventoryOos] could not read lost revenue estimates", { error: err && err.message });
      byVariant = null;
    }
    if (!byVariant) return { lost_revenue_available: false };
    // the estimates have no product id: a product's variants are those of its stock-outs in the range
    const ids = variantId
      ? [String(variantId)]
      : productId
        ? [...new Set(episodes.map((e) => e.variantId))]
        : [...byVariant.keys()];
    return { lost_revenue_available: true, ...lostRevenueFields(byVariant, ids) };
  }

  async function getOosTrend({ conn, brandKey, resolveShopSubdomain, start, end, granularity, productId, variantId = null, timezone }) {
    const nowMs = now();
    const buckets = buildBuckets({ start, end, granularity, timezone });
    const rangeStartMs = buckets[0].startMs;
    const rangeEndMs = buckets[buckets.length - 1].endMs;

    // Positional `?` only: the tenant connection (shared/db/tenantConnection.js) formats with mysql2, which does not
    // understand Sequelize's named `:name` replacements.
    const productClause = (productId ? " AND product_id = ?" : "") + (variantId ? " AND variant_id = ?" : "");
    const productParams = [...(productId ? [productId] : []), ...(variantId ? [variantId] : [])];
    let rows;
    let openNow;
    try {
      rows = await conn.query(
        `SELECT id, product_id, variant_id,
                DATE_FORMAT(out_of_stock_at, '%Y-%m-%d %H:%i:%s') AS oos_at,
                DATE_FORMAT(back_in_stock_at, '%Y-%m-%d %H:%i:%s') AS back_at,
                start_quantity, recovery_quantity
           FROM inventory_oos_history
          WHERE out_of_stock_at < ?
            AND (back_in_stock_at IS NULL OR back_in_stock_at >= ?)${productClause}
          ORDER BY out_of_stock_at DESC
          LIMIT ${ROW_SAFETY_CAP + 1}`,
        { type: QueryTypes.SELECT, replacements: [toDbUtc(rangeEndMs), toDbUtc(rangeStartMs), ...productParams] },
      );
      const openRows = await conn.query(
        `SELECT COUNT(*) AS n FROM inventory_oos_history WHERE back_in_stock_at IS NULL${productClause}`,
        { type: QueryTypes.SELECT, replacements: productParams },
      );
      openNow = Number((openRows[0] && openRows[0].n) || 0);
    } catch (err) {
      if (isMissingTableError(err)) return { available: false };
      throw err;
    }

    const truncated = rows.length > ROW_SAFETY_CAP;
    if (truncated) rows = rows.slice(0, ROW_SAFETY_CAP);

    const episodes = rows.map((r) => ({
      id: Number(r.id),
      productId: String(r.product_id),
      variantId: String(r.variant_id),
      s: parseDbUtc(r.oos_at),
      b: parseDbUtc(r.back_at),
      qty: r.recovery_quantity === null || r.recovery_quantity === undefined ? null : Number(r.recovery_quantity),
      startQty: r.start_quantity === null || r.start_quantity === undefined ? null : Number(r.start_quantity),
    })).filter((e) => e.s !== null);

    const outBuckets = fillBuckets(buckets, episodes, nowMs);

    const startedInRange = episodes.filter((e) => e.s >= rangeStartMs && e.s < rangeEndMs);
    const restockedInRange = episodes.filter((e) => e.b !== null && e.b >= rangeStartMs && e.b < rangeEndMs);
    const durations = restockedInRange.map((e) => (e.b - e.s) / 60000);
    const summary = {
      currently_out_of_stock: openNow,
      // out of stock when the range started (went out before it, back after it started or not yet), so that
      // out_at_range_start + stock_outs_in_range - restocks_in_range = out of stock at the end of the range
      out_at_range_start: episodes.filter((e) => e.s < rangeStartMs && (e.b === null || e.b >= rangeStartMs)).length,
      stock_outs_in_range: startedInRange.length,
      restocks_in_range: restockedInRange.length,
      units_restocked: restockedInRange.reduce((sum, e) => sum + (e.qty || 0), 0),
      avg_duration_minutes: durations.length ? Math.round(durations.reduce((a, b) => a + b, 0) / durations.length) : null,
      ...(await lostRevenueSummary({ conn, start, end, timezone, productId, variantId, episodes })),
    };

    let episodeList = [];
    if (productId || variantId) {
      const names = await loadNames(brandKey, resolveShopSubdomain);
      episodeList = episodes.slice(0, EPISODE_LIST_CAP).map((e) => {
        const name = names.get(e.variantId) || {};
        return {
          id: e.id,
          product_id: e.productId,
          variant_id: e.variantId,
          sku: name.sku || null,
          title: name.title || null,
          out_of_stock_at: iso(e.s),
          back_in_stock_at: iso(e.b),
          start_quantity: e.startQty,
          recovery_quantity: e.qty,
          duration_minutes: Math.max(0, Math.round(((e.b === null ? nowMs : e.b) - e.s) / 60000)),
          is_open: e.b === null,
        };
      });
    }

    return {
      available: true,
      range: { start, end },
      granularity,
      timezone,
      generated_at: iso(nowMs),
      truncated,
      product_id: productId,
      variant_id: variantId,
      buckets: outBuckets,
      summary,
      episodes: episodeList,
    };
  }

  // Products and variants that had a stock-out overlapping the range, with how many times each went out of stock
  // in it, for the chart's product / variant filter.
  async function getOosOptions({ conn, brandKey, resolveShopSubdomain, start, end, timezone }) {
    const rangeStartMs = localToUtcMs(start, 0, timezone);
    const rangeEndMs = localToUtcMs(shiftDays(end, 1), 0, timezone);
    const from = toDbUtc(rangeStartMs);
    const to = toDbUtc(rangeEndMs);
    let rows;
    try {
      rows = await conn.query(
        `SELECT product_id, variant_id,
                SUM(out_of_stock_at >= ? AND out_of_stock_at < ?) AS stock_outs,
                SUM(back_in_stock_at IS NULL) AS out_now
           FROM inventory_oos_history
          WHERE out_of_stock_at < ?
            AND (back_in_stock_at IS NULL OR back_in_stock_at >= ?)
          GROUP BY product_id, variant_id
          ORDER BY stock_outs DESC, product_id, variant_id
          LIMIT ${OPTIONS_ROW_CAP + 1}`,
        { type: QueryTypes.SELECT, replacements: [from, to, to, from] },
      );
    } catch (err) {
      if (isMissingTableError(err)) return { available: false };
      throw err;
    }
    const truncated = rows.length > OPTIONS_ROW_CAP;
    if (truncated) rows = rows.slice(0, OPTIONS_ROW_CAP);

    const names = await loadNames(brandKey, resolveShopSubdomain);
    const products = new Map();
    for (const r of rows) {
      const productId = String(r.product_id);
      const variantId = String(r.variant_id);
      const name = names.get(variantId) || {};
      if (!products.has(productId)) products.set(productId, { product_id: productId, title: null, stock_outs: 0, out_now: 0, variants: [] });
      const product = products.get(productId);
      if (!product.title && name.title) product.title = name.title;
      const stockOuts = Number(r.stock_outs || 0);
      const outNow = Number(r.out_now || 0);
      product.stock_outs += stockOuts;
      product.out_now += outNow;
      product.variants.push({ variant_id: variantId, sku: name.sku || null, stock_outs: stockOuts, out_now: outNow > 0 });
    }
    const list = [...products.values()].sort((a, b) => b.stock_outs - a.stock_outs || a.product_id.localeCompare(b.product_id));
    return { available: true, range: { start, end }, truncated, products: list };
  }

  return { getOosTrend, getOosOptions };
}

module.exports = {
  loadVariantNames,
  buildInventoryOosService,
  normalizeOosTrendRequest,
  normalizeOosOptionsRequest,
  MAX_RANGE_DAYS,
  MAX_HOURLY_RANGE_DAYS,
  EPISODE_LIST_CAP,
  _internal: { buildBuckets, fillBuckets, localToUtcMs, zoneOffsetMs, parseDbUtc, toDbUtc, isMissingTableError },
};

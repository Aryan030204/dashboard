const { QueryTypes } = require("sequelize");
const { normalizeTimezone, shiftDays } = require("../shared/utils/date");
const { localToUtcMs, parseDbUtc, toDbUtc } = require("../shared/utils/zonedTime");

// Estimated revenue lost to stock-outs, per variant, over a date range.
//
// Source: `oos_lost_revenue_estimates` in the brand database, written by the inventory ingestion pipeline
// (oos_lost_revenue.py): one row per stock-out, with the estimate for its whole length. All DATETIMEs are UTC.
// A stock-out that reaches outside the range counts only the share of its estimate that falls inside it.
// Stock-outs the pipeline could not estimate (e.g. no sales in the 7 days before) add no money and are counted apart.

const CALC_VERSION = "v1";
const ESTIMATED = new Set(["OK", "LOW_CONFIDENCE"]);

function isMissingTableError(err) {
  const e = (err && (err.original || err.parent)) || err || {};
  return (e.code === "ER_NO_SUCH_TABLE" || e.errno === 1146) && String(e.message || "").includes("oos_lost_revenue_estimates");
}

const emptyEntry = () => ({ revenue: 0, estimated: 0, unestimated: 0, lowConfidence: false });

// Returns Map(variant id -> { revenue, estimated, unestimated, lowConfidence }), or null without the table.
async function loadLostRevenueByVariant({ conn, start, end, timezone }) {
  const zone = normalizeTimezone(timezone);
  const rangeStartMs = localToUtcMs(start, 0, zone);
  const rangeEndMs = localToUtcMs(shiftDays(end, 1), 0, zone);
  let rows;
  try {
    // Positional `?` only: the tenant connection formats replacements with mysql2.
    // A row without an end (unreadable history) is kept only when it started inside the range.
    rows = await conn.query(
      `SELECT CAST(variant_id AS CHAR) AS variant_id,
              DATE_FORMAT(oos_started_at, '%Y-%m-%d %H:%i:%s') AS started_at,
              DATE_FORMAT(effective_end_at, '%Y-%m-%d %H:%i:%s') AS ended_at,
              estimated_lost_revenue, calculation_status
         FROM oos_lost_revenue_estimates
        WHERE calc_version = ?
          AND oos_started_at < ?
          AND (effective_end_at > ? OR (effective_end_at IS NULL AND oos_started_at >= ?))`,
      {
        type: QueryTypes.SELECT,
        replacements: [CALC_VERSION, toDbUtc(rangeEndMs), toDbUtc(rangeStartMs), toDbUtc(rangeStartMs)],
      },
    );
  } catch (err) {
    if (isMissingTableError(err)) return null;
    throw err;
  }

  const byVariant = new Map();
  for (const row of rows) {
    if (!row.variant_id) continue;
    const key = String(row.variant_id);
    if (!byVariant.has(key)) byVariant.set(key, emptyEntry());
    const entry = byVariant.get(key);
    const startedMs = parseDbUtc(row.started_at);
    const endedMs = parseDbUtc(row.ended_at);
    const amount = row.estimated_lost_revenue === null ? NaN : Number(row.estimated_lost_revenue);
    if (!ESTIMATED.has(row.calculation_status) || !Number.isFinite(amount) || !(endedMs > startedMs)) {
      entry.unestimated += 1;
      continue;
    }
    const inside = Math.min(endedMs, rangeEndMs) - Math.max(startedMs, rangeStartMs);
    entry.revenue += amount * (Math.max(0, inside) / (endedMs - startedMs));
    entry.estimated += 1;
    if (row.calculation_status === "LOW_CONFIDENCE") entry.lowConfidence = true;
  }
  return byVariant;
}

// The fields of one inventory row (which may stand for several variants of a SKU). lost_revenue is null when
// nothing could be estimated; the two counts tell "no stock-out" apart from "no estimate".
function lostRevenueFields(byVariant, variantIds) {
  const total = emptyEntry();
  for (const id of variantIds) {
    const entry = byVariant.get(String(id));
    if (!entry) continue;
    total.revenue += entry.revenue;
    total.estimated += entry.estimated;
    total.unestimated += entry.unestimated;
    total.lowConfidence = total.lowConfidence || entry.lowConfidence;
  }
  return {
    lost_revenue: total.estimated ? Math.round(total.revenue * 100) / 100 : null,
    lost_estimated_count: total.estimated,
    lost_unestimated_count: total.unestimated,
    lost_low_confidence: total.lowConfidence,
  };
}

module.exports = { loadLostRevenueByVariant, lostRevenueFields, isMissingTableError };

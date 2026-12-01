const { QueryTypes } = require("sequelize");
const { STATES, matchState } = require("../shared/utils/indiaStates");

// "Tier-Wise Data" panel: orders, revenue, sessions and add-to-cart sessions per state and city over a date range.
//
// Orders come from `daily_citywise_summary` and sessions from `daily_city_sessions_summary_shopify`, the same two
// sources the City filter uses. Both are written by the ETL, which also fills their `state` column. A brand whose
// tables do not have that column yet answers { stateAvailable: false }.
//
// `gross_revenue` follows the main dashboard's Gross Revenue, so that All India equals that card: order totals of
// the orders created in the range (after discounts, with shipping and GST), minus the refunds issued in the range
// (`returns_fact`, by refund date, placed in the order's shipping city). Without a `returns_fact` table the rows
// carry gross_revenue: null.

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const isDate = (value) => ISO_DATE.test(value) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;

function normalizeGeoRequest(query = {}) {
  const start = String(query.start || "");
  const end = String(query.end || "");
  let message = null;
  try {
    if (!isDate(start) || !isDate(end)) message = "start and end are required in YYYY-MM-DD format";
    else if (start > end) message = "start must be on or before end";
  } catch {
    message = "start and end are required in YYYY-MM-DD format"; // e.g. month 13
  }
  return message ? { ok: false, status: 400, body: { error: message } } : { ok: true, spec: { start, end } };
}

const databaseError = (err) => (err && (err.original || err.parent)) || err || {};

function isMissingColumn(err, column) {
  const e = databaseError(err);
  return (e.code === "ER_BAD_FIELD_ERROR" || e.errno === 1054) && new RegExp(`'(\\w+\\.)?${column}'`).test(String(e.message || ""));
}

function isStateDataMissing(err) {
  if (isMissingColumn(err, "state")) return true;
  const e = databaseError(err);
  const message = String(e.message || "");
  return (e.code === "ER_NO_SUCH_TABLE" || e.errno === 1146) && /city(wise|_sessions)_summary/.test(message);
}

const ORDER_ID_CHUNK = 1000;

// The refunds of the range, each with the shipping place of its order. Two queries on purpose: returns_fact and
// shopify_orders use different collations in some brand databases, so their order ids cannot be compared in SQL
// ("Illegal mix of collations"). Ids passed back as plain values take the column's collation and use its index.
async function queryRefundRows(conn, start, end) {
  const refunds = await conn.query(
    `SELECT CAST(order_id AS CHAR) AS order_id, SUM(amount) AS refunds
       FROM returns_fact
      WHERE event_type = 'REFUND' AND event_date >= ? AND event_date <= ?
      GROUP BY order_id`,
    { type: QueryTypes.SELECT, replacements: [start, end] },
  );
  const places = new Map();
  for (let at = 0; at < refunds.length; at += ORDER_ID_CHUNK) {
    const ids = refunds.slice(at, at + ORDER_ID_CHUNK).map((row) => String(row.order_id));
    // an order has one row per line item and only one of them holds the address
    const orders = await conn.query(
      `SELECT order_id, MAX(NULLIF(TRIM(shipping_province), '')) AS state, MAX(NULLIF(TRIM(shipping_city), '')) AS city
         FROM shopify_orders
        WHERE order_id IN (?)
        GROUP BY order_id`,
      { type: QueryTypes.SELECT, replacements: [ids] },
    );
    for (const order of orders) places.set(String(order.order_id), order);
  }
  // a refund whose order is not found still counts, in All India only
  return refunds.map((row) => {
    const place = places.get(String(row.order_id)) || {};
    return { state: place.state || null, city: place.city || null, refunds: row.refunds };
  });
}

function isMissingRefundTable(err) {
  const e = databaseError(err);
  return (e.code === "ER_NO_SUCH_TABLE" || e.errno === 1146) && /returns_fact/.test(String(e.message || ""));
}

const cityKey = (value) => String(value || "").trim().replace(/\s+/g, " ").toLowerCase();

// One row per state and city. Rows whose state is not recognised keep state = null: they count in the All India
// totals and are shown as unmapped, never dropped.
function mergeRows(orderRows, sessionRows, refundRows = []) {
  const merged = new Map();
  const add = (record, metrics) => {
    const state = matchState(record.state)?.code || null;
    const city = cityKey(record.city) || "unknown";
    const key = `${state || ""}|${city}`;
    let row = merged.get(key);
    if (!row) {
      row = { state, city, orders: 0, gross_revenue: 0, sessions: 0, atc_sessions: 0 };
      merged.set(key, row);
    }
    for (const metric of metrics) row[metric] += Number(record[metric] || 0);
  };
  for (const record of orderRows) add({ ...record, gross_revenue: record.revenue }, ["orders", "gross_revenue"]);
  for (const record of refundRows) add({ ...record, gross_revenue: -Number(record.refunds || 0) }, ["gross_revenue"]);
  for (const record of sessionRows) add(record, ["sessions", "atc_sessions"]);
  return [...merged.values()]
    .filter((row) => row.orders || row.gross_revenue || row.sessions || row.atc_sessions)
    .map((row) => ({ ...row, gross_revenue: Math.round(row.gross_revenue * 100) / 100 }));
}

function buildTierWiseService() {
  async function getSummary({ conn, start, end }) {
    const options = { type: QueryTypes.SELECT, replacements: [start, end] };
    // Positional `?` only: the tenant connection formats replacements with mysql2.
    let hasRevenue = true;
    let orderRows;
    let sessionRows;
    let refundRows;
    try {
      [orderRows, sessionRows, refundRows] = await Promise.all([
        conn.query(
          `SELECT state, city, SUM(total_orders) AS orders, SUM(total_revenue) AS revenue
             FROM daily_citywise_summary
            WHERE date >= ? AND date <= ?
            GROUP BY state, city`,
          options,
        ),
        conn.query(
          `SELECT state, city, SUM(sessions) AS sessions, SUM(atc_sessions) AS atc_sessions
             FROM daily_city_sessions_summary_shopify
            WHERE date >= ? AND date <= ?
            GROUP BY state, city`,
          options,
        ),
        queryRefundRows(conn, start, end).catch((err) => {
          if (!isMissingRefundTable(err)) throw err;
          hasRevenue = false;
          return [];
        }),
      ]);
    } catch (err) {
      if (isStateDataMissing(err)) return { stateAvailable: false };
      throw err;
    }

    return {
      stateAvailable: true,
      start,
      end,
      states: STATES.map(({ code, name }) => ({ code, name })),
      rows: mergeRows(orderRows, sessionRows, refundRows).map((row) => (hasRevenue ? row : { ...row, gross_revenue: null })),
    };
  }

  return { getSummary };
}

module.exports = { buildTierWiseService, normalizeGeoRequest, mergeRows };

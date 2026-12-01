const { QueryTypes } = require("sequelize");
const { STATES, matchState } = require("../shared/utils/indiaStates");

// "Tier-Wise Data" panel: orders, gross revenue, sessions and add-to-cart sessions per state and city over a date range.
//
// Orders come from `daily_citywise_summary` and sessions from `daily_city_sessions_summary_shopify`, the same two
// sources the City filter uses. Both are written by the ETL, which also fills their `state` column. A brand whose
// tables do not have that column yet answers { stateAvailable: false }. Without a `gross_revenue` column the rows
// carry gross_revenue: null.
//
// The table's gross_revenue includes GST; the panel shows it without, assuming 18% on every item (the same rule as
// the dashboard's Net Revenue).

const GST_DIVISOR = 1.18;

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

const cityKey = (value) => String(value || "").trim().replace(/\s+/g, " ").toLowerCase();

// One row per state and city. Rows whose state is not recognised keep state = null: they count in the All India
// totals and are shown as unmapped, never dropped.
function mergeRows(orderRows, sessionRows) {
  const merged = new Map();
  const add = (record, metrics) => {
    const state = matchState(record.state)?.code || null;
    const city = cityKey(record.city);
    const key = `${state || ""}|${city}`;
    let row = merged.get(key);
    if (!row) {
      row = { state, city, orders: 0, gross_revenue: 0, sessions: 0, atc_sessions: 0 };
      merged.set(key, row);
    }
    for (const metric of metrics) row[metric] += Number(record[metric] || 0);
  };
  for (const record of orderRows) add(record, ["orders", "gross_revenue"]);
  for (const record of sessionRows) add(record, ["sessions", "atc_sessions"]);
  return [...merged.values()]
    .filter((row) => row.orders || row.gross_revenue || row.sessions || row.atc_sessions)
    .map((row) => ({ ...row, gross_revenue: Math.round((row.gross_revenue / GST_DIVISOR) * 100) / 100 }));
}

function buildTierWiseService() {
  async function getSummary({ conn, start, end }) {
    const options = { type: QueryTypes.SELECT, replacements: [start, end] };
    // Positional `?` only: the tenant connection formats replacements with mysql2.
    const ordersQuery = (revenue) =>
      conn.query(
        `SELECT state, city, SUM(total_orders) AS orders${revenue ? ", SUM(gross_revenue) AS gross_revenue" : ""}
           FROM daily_citywise_summary
          WHERE date >= ? AND date <= ?
          GROUP BY state, city`,
        options,
      );
    let hasRevenue = true;
    let orderRows;
    let sessionRows;
    try {
      [orderRows, sessionRows] = await Promise.all([
        ordersQuery(true).catch((err) => {
          if (!isMissingColumn(err, "gross_revenue")) throw err;
          hasRevenue = false;
          return ordersQuery(false);
        }),
        conn.query(
          `SELECT state, city, SUM(sessions) AS sessions, SUM(atc_sessions) AS atc_sessions
             FROM daily_city_sessions_summary_shopify
            WHERE date >= ? AND date <= ?
            GROUP BY state, city`,
          options,
        ),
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
      rows: mergeRows(orderRows, sessionRows).map((row) => (hasRevenue ? row : { ...row, gross_revenue: null })),
    };
  }

  return { getSummary };
}

module.exports = { buildTierWiseService, normalizeGeoRequest, mergeRows };

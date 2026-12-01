/* eslint-env jest */

const {
  buildTierWiseService,
  normalizeGeoRequest,
  mergeRows,
} = require("../../../services/tierWiseService");
const { STATES, matchState } = require("../../../shared/utils/indiaStates");

const range = { start: "2026-11-01", end: "2026-11-07" };
const connection = ({ orders = [], sessions = [], refunds = [], error } = {}) => ({
  query: jest.fn(async (sql) => {
    if (error) throw error;
    if (sql.includes("returns_fact")) return refunds.map((row, i) => ({ order_id: String(i + 1), refunds: row.refunds }));
    if (sql.includes("shopify_orders")) return refunds.map((row, i) => ({ order_id: String(i + 1), state: row.state, city: row.city }));
    return sql.includes("daily_citywise_summary") ? orders : sessions;
  }),
});

describe("states", () => {
  test("there are 36, each with its own code", () => {
    expect(STATES).toHaveLength(36);
    expect(new Set(STATES.map((s) => s.code)).size).toBe(36);
    for (const state of STATES) expect(matchState(state.name)).toBe(state);
  });

  test("spellings are recognised, anything else is not", () => {
    expect(matchState("Orissa").code).toBe("OD");
    expect(matchState("NCT of Delhi").code).toBe("DL");
    expect(matchState("  JAMMU AND KASHMIR ").code).toBe("JK");
    expect(matchState("Pondicherry").code).toBe("PY");
    expect(matchState("Daman and Diu").code).toBe("DH");
    for (const value of [null, "", "unknown", "north east", "Dubai"]) expect(matchState(value)).toBeNull();
  });
});

describe("request", () => {
  test("accepts a range, rejects missing, malformed, impossible and reversed dates", () => {
    expect(normalizeGeoRequest(range)).toEqual({ ok: true, spec: range });
    for (const query of [
      {},
      { start: "2026-11-01" },
      { start: "1-11-2026", end: "2026-11-07" },
      { start: "2026-13-01", end: "2026-13-02" },
      { start: "2026-02-30", end: "2026-03-01" },
      { start: "2026-11-08", end: "2026-11-07" },
    ]) {
      expect(normalizeGeoRequest(query)).toMatchObject({ ok: false, status: 400 });
    }
  });
});

describe("merge", () => {
  test("joins orders and sessions on state and city, whatever the case or spacing", () => {
    const rows = mergeRows(
      [{ state: "Karnataka", city: "Bangalore", orders: "5", revenue: "1999.50" }],
      [{ state: "KARNATAKA", city: " bangalore ", sessions: "200", atc_sessions: "30" }],
    );
    expect(rows).toEqual([{ state: "KA", city: "bangalore", orders: 5, gross_revenue: 1999.5, sessions: 200, atc_sessions: 30 }]);
  });

  test("gross revenue keeps GST, like the main dashboard's Gross Revenue", () => {
    const [row] = mergeRows([{ state: "Uttar Pradesh", city: "agra", orders: 1, revenue: "1499.00" }], []);
    expect(row.gross_revenue).toBe(1499);
  });

  test("keeps the same city name apart in two states", () => {
    const rows = mergeRows(
      [
        { state: "Maharashtra", city: "aurangabad", orders: 3 },
        { state: "Bihar", city: "aurangabad", orders: 1 },
      ],
      [],
    );
    expect(rows.map((r) => [r.state, r.orders])).toEqual([["MH", 3], ["BR", 1]]);
  });

  test("keeps rows with only sessions, folds unknown states together and drops empty rows", () => {
    const rows = mergeRows(
      [
        { state: null, city: "x", orders: 2 },
        { state: "??", city: "x", orders: 1 },
        { state: "Goa", city: "y", orders: 0 },
      ],
      [{ state: "Goa", city: "panaji", sessions: 7, atc_sessions: null }],
    );
    expect(rows).toEqual([
      { state: null, city: "x", orders: 3, gross_revenue: 0, sessions: 0, atc_sessions: 0 },
      { state: "GA", city: "panaji", orders: 0, gross_revenue: 0, sessions: 7, atc_sessions: 0 },
    ]);
  });
});

describe("service", () => {
  test("reads the two daily tables for the range", async () => {
    const conn = connection({
      orders: [{ state: "Delhi", city: "west", orders: 4 }],
      sessions: [{ state: "Delhi", city: "west", sessions: 100, atc_sessions: 10 }],
    });
    const out = await buildTierWiseService().getSummary({ conn, ...range });
    expect(out.stateAvailable).toBe(true);
    expect(out.rows).toEqual([{ state: "DL", city: "west", orders: 4, gross_revenue: 0, sessions: 100, atc_sessions: 10 }]);
    expect(conn.query.mock.calls[0][0]).toContain("SUM(total_revenue)");
    expect(out.states).toHaveLength(36);
    expect(conn.query).toHaveBeenCalledTimes(3);
    const [[ordersSql, options], [sessionsSql], [refundsSql, refundOptions]] = conn.query.mock.calls;
    expect(refundsSql).not.toContain("shopify_orders");
    expect(refundsSql).toContain("event_type = 'REFUND'");
    expect(refundOptions.replacements).toEqual([range.start, range.end]);
    expect(ordersSql).toContain("FROM daily_citywise_summary");
    expect(sessionsSql).toContain("FROM daily_city_sessions_summary_shopify");
    expect(options.replacements).toEqual([range.start, range.end]);
  });

  test("says state data is not there yet instead of failing", async () => {
    for (const error of [
      { original: { code: "ER_BAD_FIELD_ERROR", errno: 1054, message: "Unknown column 'state' in 'field list'" } },
      { parent: { code: "ER_NO_SUCH_TABLE", errno: 1146, message: "Table 'X.daily_city_sessions_summary_shopify' doesn't exist" } },
    ]) {
      const out = await buildTierWiseService().getSummary({ conn: connection({ error }), ...range });
      expect(out).toEqual({ stateAvailable: false });
    }
  });

  test("takes refunds off their order's city", async () => {
    const out = await buildTierWiseService().getSummary({
      conn: connection({
        orders: [{ state: "Goa", city: "panaji", orders: 3, revenue: "3540" }, { state: "Unknown", city: "Unknown", orders: 1, revenue: "118" }],
        refunds: [
          { state: "goa", city: "Panaji ", refunds: "1180" },
          { state: null, city: null, refunds: "59" },
          // refunded now, ordered before the range: a city with no orders in it
          { state: "Kerala", city: "kochi", refunds: "236" },
        ],
      }),
      ...range,
    });
    expect(out.rows.map((r) => [r.state, r.city, r.orders, r.gross_revenue])).toEqual([
      ["GA", "panaji", 3, 2360],
      [null, "unknown", 1, 59],
      ["KL", "kochi", 0, -236],
    ]);
  });

  test("a brand without a refunds table still gives orders, with no revenue", async () => {
    const conn = {
      query: jest.fn(async (sql) => {
        if (sql.includes("returns_fact")) {
          throw { original: { code: "ER_NO_SUCH_TABLE", errno: 1146, message: "Table 'X.returns_fact' doesn't exist" } };
        }
        return sql.includes("daily_citywise_summary") ? [{ state: "Goa", city: "y", orders: 2, revenue: 10 }] : [];
      }),
    };
    const out = await buildTierWiseService().getSummary({ conn, ...range });
    expect(out.rows).toEqual([{ state: "GA", city: "y", orders: 2, gross_revenue: null, sessions: 0, atc_sessions: 0 }]);
  });

  test("any other database error is still an error", async () => {
    for (const error of [
      { original: { errno: 1054, code: "ER_BAD_FIELD_ERROR", message: "Unknown column 'atc_sessions' in 'field list'" } },
      new Error("connection lost"),
    ]) {
      await expect(buildTierWiseService().getSummary({ conn: connection({ error }), ...range })).rejects.toBe(error);
    }
  });
});

/* eslint-env jest */

const {
  buildMetricsSnapshotService,
} = require("../../../services/metricsSnapshotService");

const DEFAULT_INTENT_PAIR_ROW = {
  current_high_sessions: 0,
  current_medium_sessions: 0,
  current_low_sessions: 0,
  current_high_pct_weighted: 0,
  current_medium_pct_weighted: 0,
  current_low_pct_weighted: 0,
  current_total_sessions: 0,
  previous_high_sessions: 0,
  previous_medium_sessions: 0,
  previous_low_sessions: 0,
  previous_high_pct_weighted: 0,
  previous_medium_pct_weighted: 0,
  previous_low_pct_weighted: 0,
  previous_total_sessions: 0,
};

describe("metricsSnapshotService", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("uses batched cache path for single-day dashboard summaries", async () => {
    jest
      .spyOn(Date, "now")
      .mockReturnValue(new Date("2026-03-31T06:30:00Z").getTime());

    const conn = {
      query: jest
        .fn()
        .mockResolvedValueOnce([{ cancelled_orders: 1, refunded_orders: 2 }])
        .mockResolvedValueOnce([{ cancelled_orders: 0, refunded_orders: 1 }]),
    };
    const fetchCachedMetricsBatch = jest.fn().mockResolvedValue([
      {
        total_orders: 20,
        total_sales: 500,
        total_sessions: 100,
        total_atc_sessions: 30,
        average_order_value: 25,
        conversion_rate: 20,
      },
      {
        total_orders: 10,
        total_sales: 200,
        total_sessions: 80,
        total_atc_sessions: 15,
        average_order_value: 20,
        conversion_rate: 12.5,
      },
    ]);

    const service = buildMetricsSnapshotService({ fetchCachedMetricsBatch });
    const response = await service.getDashboardSummary({
      conn,
      brandKey: "PTS",
      start: "2026-03-30",
      end: "2026-03-30",
      compareStart: null,
      compareEnd: null,
      filters: {},
    });

    expect(fetchCachedMetricsBatch).toHaveBeenCalledWith("PTS", [
      "2026-03-30",
      "2026-03-29",
    ]);
    expect(conn.query).toHaveBeenCalledTimes(5);
    expect(response.metrics.total_sales).toEqual({
      value: 500,
      previous: 200,
      diff: 300,
      diff_pct: 150,
      direction: "up",
    });
    expect(response.sources).toEqual({
      current: "cache+db_returns",
      previous: "cache+db_returns",
      hourly_cutoff: null,
    });
  });

  test("returns intent summary metrics for current and previous ranges", async () => {
    const conn = {
      query: jest
        .fn()
        .mockResolvedValueOnce([
          {
            current_total_orders: 100,
            current_total_sales: 1000,
            current_total_sessions: 400,
            current_total_atc_sessions: 80,
            previous_total_orders: 80,
            previous_total_sales: 720,
            previous_total_sessions: 320,
            previous_total_atc_sessions: 48,
          },
        ])
        .mockResolvedValueOnce([
          {
            current_cancelled_orders: 4,
            current_refunded_orders: 1,
            previous_cancelled_orders: 3,
            previous_refunded_orders: 1,
          },
        ])
        .mockResolvedValueOnce([
          {
            current_high_sessions: 40,
            current_medium_sessions: 210,
            current_low_sessions: 150,
            current_high_pct_weighted: 4000,
            current_medium_pct_weighted: 21000,
            current_low_pct_weighted: 15000,
            current_total_sessions: 400,
            previous_high_sessions: 16,
            previous_medium_sessions: 160,
            previous_low_sessions: 144,
            previous_high_pct_weighted: 1600,
            previous_medium_pct_weighted: 16000,
            previous_low_pct_weighted: 14400,
            previous_total_sessions: 320,
          },
        ]),
    };

    const service = buildMetricsSnapshotService({
      now: () => new Date("2026-03-20T06:30:00Z"),
    });
    const response = await service.getDashboardSummary({
      conn,
      brandKey: "PTS",
      start: "2026-03-10",
      end: "2026-03-15",
      compareStart: "2026-03-04",
      compareEnd: "2026-03-09",
      filters: {},
    });

    expect(response.metrics.high_intent_sessions).toEqual({
      value: 40,
      previous: 16,
      diff: 24,
      diff_pct: 150,
      direction: "up",
    });
    expect(response.metrics.medium_intent_sessions).toEqual({
      value: 210,
      previous: 160,
      diff: 50,
      diff_pct: 31.25,
      direction: "up",
    });
    expect(response.metrics.low_intent_percent).toEqual({
      value: 37.5,
      previous: 45,
      diff: -7.5,
      diff_pct: -16.666666666666664,
      direction: "down",
    });
    expect(response.metrics.high_intent_percent).toEqual({
      value: 10,
      previous: 5,
      diff: 5,
      diff_pct: 100,
      direction: "up",
    });
  });

  test("uses actual hourly product sessions without distributing daily totals", async () => {
    jest
      .spyOn(Date, "now")
      .mockReturnValue(new Date("2026-03-31T06:30:00Z").getTime());

    const conn = {
      query: jest.fn().mockImplementation((sql) => {
        if (sql.includes("FROM hourly_product_sessions")) {
          return Promise.resolve([
            { date: "2026-03-30", hour: 10, sessions: 24, atc: 6 },
          ]);
        }
        if (sql.includes("FROM shopify_orders")) {
          return Promise.resolve([
            { date: "2026-03-30", hour: 10, sales: 120, orders: 3 },
          ]);
        }
        return Promise.resolve([]);
      }),
    };

    const service = buildMetricsSnapshotService();
    const response = await service.getTrend(
      {
        conn,
        brandKey: "PTS",
        start: "2026-03-30",
        end: "2026-03-30",
        compareStart: null,
        compareEnd: null,
        aggregate: "",
        filters: { product_id: "sku-1" },
        timezone: "Asia/Riyadh",
      },
      "hourly",
    );

    expect(response.timezone).toBe("Asia/Riyadh");
    expect(response.points).toHaveLength(24);
    expect(response.points[10].metrics.sessions).toBe(24);
    expect(response.points[10].metrics.atc).toBe(6);
    expect(response.points[9].metrics.sessions).toBe(0);
    expect(response.points[11].metrics.sessions).toBe(0);
  });

  // Same-time comparison: "previous" is cut to the time of day, and the change comes from the two shown numbers.
  // The previous day by hour: 2 sessions-worth of data per field so the scaling is visible.
  function sameTimeConn({ previousOrdersByNow = 4 } = {}) {
    const calls = [];
    const conn = {
      calls,
      query: jest.fn().mockImplementation((sql, options = {}) => {
        const r = options.replacements || [];
        calls.push({ sql, r });
        if (sql.includes("FROM daily_user_intent_summary")) {
          return Promise.resolve([{ ...DEFAULT_INTENT_PAIR_ROW, current_high_sessions: 5, previous_high_sessions: 50 }]);
        }
        if (sql.includes("FROM returns_fact")) {
          if (sql.includes("current_cancelled_orders")) {
            return Promise.resolve([{ current_cancelled_orders: 0, previous_cancelled_orders: 3 }]);
          }
          return Promise.resolve([{ cancelled_orders: 1, refunded_orders: 0, rto_orders: 0 }]);
        }
        if (sql.includes("current_total_orders")) {
          return Promise.resolve([{
            current_total_orders: 8, current_total_sales: 800, current_total_sessions: 200,
            current_total_atc_sessions: 20, previous_total_orders: 35, previous_total_sales: 3500,
            previous_total_sessions: 2000, previous_total_atc_sessions: 100,
          }]);
        }
        if (sql.includes("FROM overall_summary")) {
          // the full days before the last day of a longer previous range
          return Promise.resolve([{ total_orders: 100, total_sales: 10000, total_sessions: 1000, total_atc_sessions: 100 }]);
        }
        if (sql.includes("FROM shopify_orders")) {
          return Promise.resolve([{ total_orders: previousOrdersByNow, total_sales: previousOrdersByNow * 100 }]);
        }
        if (sql.includes("FROM hourly_sessions_summary_shopify")) {
          const cutoff = r[2];
          if (sql.includes("AS total_ci_events") && !sql.includes("total_atc_sessions")) {
            if (cutoff === undefined) return Promise.resolve([{ total_ci_events: r[0] === "2026-03-31" ? 6 : 40 }]);
            return Promise.resolve([{ total_ci_events: cutoff === 12 || cutoff === 0 ? 12 : 10 }]);
          }
          if (cutoff === 12) return Promise.resolve([{ total_sessions: 120, total_atc_sessions: 14 }]);
          if (cutoff === 0) return Promise.resolve([{ total_sessions: 30, total_atc_sessions: 4 }]);
          return Promise.resolve([{ total_sessions: 100, total_atc_sessions: 10 }]);
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
    };
    return conn;
  }

  const summary = (conn, nowIso, overrides = {}) =>
    buildMetricsSnapshotService({ now: () => new Date(nowIso) }).getDashboardSummary({
      conn,
      brandKey: "PTS",
      start: "2026-03-31",
      end: "2026-03-31",
      compareStart: "2026-03-24",
      compareEnd: "2026-03-24",
      filters: {},
      ...overrides,
    });
  const NOON_THIRTY = "2026-03-31T07:00:00Z"; // 12:30 IST

  test("today: previous is the same time of day and the change uses the shown numbers", async () => {
    const { metrics, sources } = await summary(sameTimeConn(), NOON_THIRTY);

    expect(sources.compare_basis).toBe("same_time");
    expect(metrics.total_orders).toEqual({
      value: 8, previous: 4, diff: 4, diff_pct: 100, direction: "up", previous_full: 35,
    });
    // completed hours (100) plus half of the running hour (120 - 100)
    expect(metrics.total_sessions.previous).toBe(110);
    expect(metrics.total_sessions.previous_full).toBe(2000);
    expect(metrics.total_sessions.diff_pct).toBeCloseTo(((200 - 110) / 110) * 100);
    expect(metrics.total_ci_events.previous).toBe(11);
    expect(metrics.conversion_rate.previous).toBeCloseTo((4 / 110) * 100);
    expect(metrics.cancelled_orders.previous).toBe(1);
    expect(metrics.cancelled_orders.previous_full).toBe(3);
    // daily-grain data cannot be cut: shown in full, with no change figure
    expect(metrics.high_intent_sessions).toEqual({
      value: 5, previous: 50, diff: null, diff_pct: null, direction: "flat", basis: "full_day",
    });
  });

  test("today in a longer range: earlier days count in full, only the last day is cut", async () => {
    const conn = sameTimeConn();
    const { metrics } = await summary(conn, NOON_THIRTY, {
      start: "2026-03-29", compareStart: "2026-03-22", compareEnd: "2026-03-24",
    });

    expect(metrics.total_orders.previous).toBe(104);
    expect(metrics.total_sessions.previous).toBe(1110);
    const orderCuts = conn.calls.filter((c) => c.sql.includes("created_time < ?") && c.sql.includes("COUNT(DISTINCT order_name)"));
    expect(orderCuts.length).toBeGreaterThan(0);
    orderCuts.forEach((c) => expect(c.r.slice(0, 2)).toEqual(["2026-03-24", "2026-03-24"]));
    const head = conn.calls.find((c) => c.sql.includes("FROM overall_summary") && !c.sql.includes("current_total_orders"));
    expect(head.r.slice(-2)).toEqual(["2026-03-22", "2026-03-23"]);
  });

  test("just after midnight the running first hour is scaled, not dropped", async () => {
    const { metrics } = await summary(sameTimeConn(), "2026-03-30T19:00:00Z"); // 00:30 IST on 31 Mar

    expect(metrics.total_sessions.previous).toBe(15);
    expect(metrics.total_ci_events.previous).toBe(6);
  });

  test("nothing to compare with gives no percentage instead of +100%", async () => {
    const { metrics } = await summary(sameTimeConn({ previousOrdersByNow: 0 }), NOON_THIRTY);

    expect(metrics.total_orders.previous).toBe(0);
    expect(metrics.total_orders.diff_pct).toBeNull();
    expect(metrics.total_orders.direction).toBe("up");
  });

  test("a sales channel filter is kept in the comparison", async () => {
    const conn = sameTimeConn();
    await summary(conn, NOON_THIRTY, { filters: { sales_channel: "web" } });

    const cutOrders = conn.calls.filter((c) => c.sql.includes("FROM shopify_orders") && c.sql.includes("COUNT(DISTINCT order_name)"));
    expect(cutOrders.length).toBeGreaterThan(0);
    cutOrders.forEach((c) => expect(c.r).toContain("web"));
  });

  test("a finished range compares whole periods", async () => {
    const { metrics, sources } = await summary(sameTimeConn(), "2026-04-05T07:00:00Z");

    expect(sources.compare_basis).toBe("full");
    expect(metrics.total_orders).toEqual({
      value: 8, previous: 35, diff: -27, diff_pct: (-27 / 35) * 100, direction: "down",
    });
  });

  test("builds summary filter options with discount codes", async () => {
    const conn = {
      query: jest
        .fn()
        .mockResolvedValueOnce([
          {
            utm_source: "google",
            utm_medium: "cpc",
            utm_campaign: "launch",
          },
        ])
        .mockResolvedValueOnce([{ discount_code: "SAVE10" }])
        .mockResolvedValueOnce([{ city: "Dubai" }, { city: "Mumbai" }]),
    };
    const service = buildMetricsSnapshotService();

    const result = await service.getSummaryFilterOptions({
      conn,
      start: "2026-03-01",
      end: "2026-03-31",
    });

    expect(conn.query).toHaveBeenCalledTimes(5);
    expect(result).toEqual({
      sales_channel: [],
      discount_codes: ["SAVE10"],
      city: ["Dubai", "Mumbai"],
      utm_tree: {
        google: {
          mediums: {
            cpc: {
              campaigns: {
                launch: {
                  terms: [],
                  contents: [],
                },
              },
            },
          },
        },
      },
    });
  });

  test("uses city summary tables for city-filtered dashboard summaries", async () => {
    const conn = {
      query: jest.fn().mockImplementation((sql, options = {}) => {
        const replacements = options.replacements || [];
        if (sql.includes("FROM daily_citywise_summary")) {
          if (sql.includes("SUM(total_orders)")) {
            if (replacements[0] === "2026-03-10") {
              return Promise.resolve([{ total_orders: 20, total_sales: 2000 }]);
            }
            return Promise.resolve([{ total_orders: 15, total_sales: 1500 }]);
          }
        }
        if (sql.includes("FROM daily_city_sessions_summary_shopify")) {
          if (replacements[0] === "2026-03-10") {
            return Promise.resolve([{ total_sessions: 400, total_atc_sessions: 80 }]);
          }
          return Promise.resolve([{ total_sessions: 300, total_atc_sessions: 45 }]);
        }
        if (sql.includes("FROM daily_user_intent_summary")) {
          return Promise.resolve([DEFAULT_INTENT_PAIR_ROW]);
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
    };

    const service = buildMetricsSnapshotService({
      now: () => new Date("2026-03-20T06:30:00Z"),
    });
    const response = await service.getDashboardSummary({
      conn,
      brandKey: "PTS",
      start: "2026-03-10",
      end: "2026-03-15",
      compareStart: "2026-03-04",
      compareEnd: "2026-03-09",
      filters: { city: ["Dubai", "Mumbai"] },
    });

    expect(response.metrics.total_orders.value).toBe(20);
    expect(response.metrics.total_sales.value).toBe(2000);
    expect(response.metrics.total_sessions.value).toBe(400);
    expect(response.metrics.total_atc_sessions.value).toBe(80);
    expect(response.metrics.total_ci_events.unavailable).toBe(true);
    expect(response.metrics.checkout_rate.unavailable).toBe(true);
    expect(response.metrics.cancelled_orders.unavailable).toBe(true);
    expect(response.metrics.refunded_orders.unavailable).toBe(true);
    expect(conn.query.mock.calls.some(([sql]) => sql.includes("FROM daily_citywise_summary"))).toBe(true);
    expect(
      conn.query.mock.calls.some(([sql]) =>
        sql.includes("FROM daily_city_sessions_summary_shopify"),
      ),
    ).toBe(true);
  });

  test("batches unfiltered historical current and previous dashboard summaries", async () => {
    const conn = {
      query: jest
        .fn()
        .mockResolvedValueOnce([
          {
            current_total_orders: 100,
            current_total_sales: 1000,
            current_total_sessions: 400,
            current_total_atc_sessions: 80,
            previous_total_orders: 60,
            previous_total_sales: 600,
            previous_total_sessions: 300,
            previous_total_atc_sessions: 45,
          },
        ])
        .mockResolvedValueOnce([
          {
            current_cancelled_orders: 4,
            current_refunded_orders: 2,
            previous_cancelled_orders: 3,
            previous_refunded_orders: 1,
          },
        ]),
    };

    const service = buildMetricsSnapshotService({
      now: () => new Date("2026-03-20T06:30:00Z"),
    });
    const response = await service.getDashboardSummary({
      conn,
      brandKey: "PTS",
      start: "2026-03-10",
      end: "2026-03-15",
      compareStart: "2026-03-04",
      compareEnd: "2026-03-09",
      filters: {},
    });

    expect(conn.query).toHaveBeenCalledTimes(3);
    expect(response.metrics.total_orders).toEqual({
      value: 100,
      previous: 60,
      diff: 40,
      diff_pct: 66.66666666666666,
      direction: "up",
    });
    expect(response.metrics.total_sessions).toEqual({
      value: 400,
      previous: 300,
      diff: 100,
      diff_pct: 33.33333333333333,
      direction: "up",
    });
    expect(response.metrics.cancelled_orders).toEqual({
      value: 4,
      previous: 3,
      diff: 1,
      diff_pct: 33.33333333333333,
      direction: "up",
    });
  });

  test("uses aggregate UTM daily tables for historical dashboard summaries", async () => {
    const conn = {
      query: jest.fn().mockResolvedValue([
        {
          current_total_orders: 12,
          current_total_sales: 1200,
          current_total_sessions: 300,
          current_total_atc_sessions: 60,
          current_cancelled_orders: 3,
          current_refunded_orders: 1,
          previous_total_orders: 10,
          previous_total_sales: 800,
          previous_total_sessions: 250,
          previous_total_atc_sessions: 50,
          previous_cancelled_orders: 2,
          previous_refunded_orders: 0,
        },
      ]),
    };

    const service = buildMetricsSnapshotService({
      now: () => new Date("2026-03-20T06:30:00Z"),
    });
    const response = await service.getDashboardSummary({
      conn,
      brandKey: "PTS",
      start: "2026-03-10",
      end: "2026-03-15",
      compareStart: "2026-03-04",
      compareEnd: "2026-03-09",
      filters: { utm_source: "google", utm_medium: "cpc" },
    });

    expect(conn.query).toHaveBeenCalledTimes(4);
    expect(conn.query.mock.calls[0][0]).toContain("FROM utm_source_medium_daily");
    expect(response.metrics.total_orders).toEqual({
      value: 12,
      previous: 10,
      diff: 2,
      diff_pct: 20,
      direction: "up",
    });
    expect(response.metrics.average_order_value).toEqual({
      value: 100,
      previous: 80,
      diff: 20,
      diff_pct: 25,
      direction: "up",
    });
    expect(response.metrics.cancelled_orders).toEqual({
      value: 3,
      previous: 2,
      diff: 1,
      diff_pct: 50,
      direction: "up",
    });
  });

  test("uses UTM daily aggregates for main values and hourly aggregates for deltas", async () => {
    const conn = {
      query: jest.fn().mockImplementation((sql, options = {}) => {
        if (
          sql.includes("FROM utm_source_medium_daily") &&
          sql.includes("current_total_orders")
        ) {
          return Promise.resolve([
            {
              current_total_orders: 15,
              current_total_sales: 1500,
              current_total_sessions: 150,
              current_total_atc_sessions: 30,
              current_cancelled_orders: 3,
              current_refunded_orders: 0,
              previous_total_orders: 12,
              previous_total_sales: 960,
              previous_total_sessions: 120,
              previous_total_atc_sessions: 24,
              previous_cancelled_orders: 2,
              previous_refunded_orders: 0,
            },
          ]);
        }

        if (
          sql.includes("FROM utm_source_medium_hourly") &&
          sql.includes("current_total_orders")
        ) {
          expect(options.replacements).toContain(11);
          return Promise.resolve([
            {
              current_total_orders: 11,
              current_total_sales: 1100,
              current_total_sessions: 110,
              current_total_atc_sessions: 22,
              current_cancelled_orders: 2,
              current_refunded_orders: 0,
              previous_total_orders: 10,
              previous_total_sales: 900,
              previous_total_sessions: 100,
              previous_total_atc_sessions: 20,
              previous_cancelled_orders: 1,
              previous_refunded_orders: 0,
            },
          ]);
        }

        if (
          sql.includes("FROM utm_source_medium_hourly") &&
          !sql.includes("current_total_orders")
        ) {
          const cutoffHour = options.replacements[2];
          if (cutoffHour === 11) {
            if (options.replacements[0] === "2026-03-31") {
              return Promise.resolve([
                {
                  total_orders: 11,
                  total_sales: 1100,
                  total_sessions: 110,
                  total_atc_sessions: 22,
                  cancelled_orders: 2,
                  refunded_orders: 0,
                },
              ]);
            }
            return Promise.resolve([
              {
                total_orders: 10,
                total_sales: 900,
                total_sessions: 100,
                total_atc_sessions: 20,
                cancelled_orders: 1,
                refunded_orders: 0,
              },
            ]);
          }
        }

        if (sql.includes("SUM(ci_events)")) {
          const cutoffHour = options.replacements?.[2];
          if (options.replacements?.[0] === "2026-03-31") {
            return Promise.resolve([
              { total_ci_events: cutoffHour === 11 ? 18 : 20 },
            ]);
          }
          return Promise.resolve([
            { total_ci_events: cutoffHour === 11 ? 16 : 17 },
          ]);
        }

        if (sql.includes("FROM daily_user_intent_summary")) {
          return Promise.resolve([DEFAULT_INTENT_PAIR_ROW]);
        }

        throw new Error(`Unexpected SQL: ${sql}`);
      }),
    };

    const service = buildMetricsSnapshotService({
      now: () => new Date("2026-03-31T06:30:00Z"),
    });
    const response = await service.getDashboardSummary({
      conn,
      brandKey: "PTS",
      start: "2026-03-31",
      end: "2026-03-31",
      compareStart: null,
      compareEnd: null,
      filters: { utm_source: "google", utm_medium: "cpc" },
    });

    expect(response.metrics.total_orders).toEqual({
      value: 15,
      previous: 12,
      diff: 1,
      diff_pct: 10,
      direction: "up",
    });
    expect(response.metrics.total_sales).toEqual({
      value: 1500,
      previous: 960,
      diff: 200,
      diff_pct: 22.22222222222222,
      direction: "up",
    });
    expect(response.metrics.average_order_value).toEqual({
      value: 100,
      previous: 80,
      diff: 10,
      diff_pct: 11.11111111111111,
      direction: "up",
    });
    expect(response.metrics.cancelled_orders).toEqual({
      value: 3,
      previous: 2,
      diff: 1,
      diff_pct: 100,
      direction: "up",
    });
    expect(response.metrics.total_sessions).toEqual({
      value: 150,
      previous: 120,
      diff: 10,
      diff_pct: 10,
      direction: "up",
    });
    expect(response.metrics.total_atc_sessions).toEqual({
      value: 30,
      previous: 24,
      diff: 2,
      diff_pct: 10,
      direction: "up",
    });
    expect(response.metrics.conversion_rate).toEqual({
      value: 10,
      previous: 10,
      diff: 0,
      diff_pct: 0,
      direction: "flat",
    });
    expect(response.metrics.atc_rate).toEqual({
      value: 20,
      previous: 20,
      diff: 0,
      diff_pct: 0,
      direction: "flat",
    });
    expect(response.metrics.checkout_rate).toEqual({
      value: 17,
      previous: 17,
      diff: 0,
      diff_pct: 0,
      direction: "flat",
    });
  });

  test("uses aggregate UTM hourly tables for hourly trends with comparison", async () => {
    const conn = {
      query: jest
        .fn()
        .mockResolvedValueOnce([
          { date: "2026-03-31", hour: 10, sales: 120, orders: 3, sessions: 60, atc: 12 },
          { date: "2026-03-31", hour: 11, sales: 150, orders: 4, sessions: 80, atc: 16 },
        ])
        .mockResolvedValueOnce([
          { date: "2026-03-30", hour: 10, sales: 90, orders: 2, sessions: 50, atc: 10 },
        ]),
    };

    const service = buildMetricsSnapshotService({
      now: () => new Date("2026-03-31T06:30:00Z"),
    });
    const response = await service.getTrend(
      {
        conn,
        brandKey: "PTS",
        start: "2026-03-31",
        end: "2026-03-31",
        compareStart: "2026-03-30",
        compareEnd: "2026-03-30",
        aggregate: "",
        filters: { utm_source: "google", utm_medium: "cpc", utm_campaign: "launch" },
      },
      "hourly",
    );

    expect(conn.query).toHaveBeenCalledTimes(2);
    expect(conn.query.mock.calls[0][0]).toContain("FROM utm_source_medium_campaign_hourly");
    expect(response.points[10].metrics.sales).toBe(120);
    expect(response.points[11].metrics.orders).toBe(4);
    expect(response.comparison.points[10].metrics.sessions).toBe(50);
  });

  test("uses discount daily aggregates for summary and marks unsupported KPIs unavailable", async () => {
    const conn = {
      query: jest.fn().mockResolvedValue([
        {
          current_total_orders: 12,
          current_total_sales: 1200,
          previous_total_orders: 10,
          previous_total_sales: 900,
        },
      ]),
    };

    const service = buildMetricsSnapshotService({
      now: () => new Date("2026-03-20T06:30:00Z"),
    });
    const response = await service.getDashboardSummary({
      conn,
      brandKey: "PTS",
      start: "2026-03-10",
      end: "2026-03-15",
      compareStart: "2026-03-04",
      compareEnd: "2026-03-09",
      filters: { discount_code: "SAVE10" },
    });

    expect(conn.query).toHaveBeenCalledTimes(4);
    expect(conn.query.mock.calls[0][0]).toContain("FROM dashboard_discount_daily");
    expect(response.metrics.total_orders.value).toBe(12);
    expect(response.metrics.total_sales.value).toBe(1200);
    expect(response.metrics.average_order_value.value).toBe(100);
    expect(response.metrics.total_sessions).toMatchObject({
      value: null,
      unavailable: true,
    });
    expect(response.metrics.conversion_rate).toMatchObject({
      value: null,
      unavailable: true,
    });
  });

  test("uses discount hourly aggregates for today summary deltas", async () => {
    const conn = {
      query: jest.fn().mockImplementation((sql, options = {}) => {
        if (sql.includes("FROM dashboard_discount_daily")) {
          return Promise.resolve([
            {
              current_total_orders: 15,
              current_total_sales: 1500,
              previous_total_orders: 12,
              previous_total_sales: 960,
            },
          ]);
        }
        if (sql.includes("FROM dashboard_discount_hourly")) {
          expect(options.replacements).toContain(11);
          return Promise.resolve([
            {
              current_total_orders: 11,
              current_total_sales: 1100,
              previous_total_orders: 10,
              previous_total_sales: 900,
            },
          ]);
        }
        if (sql.includes("SUM(ci_events)")) {
          return Promise.resolve([{ total_ci_events: 0 }]);
        }
        if (sql.includes("FROM daily_user_intent_summary")) {
          return Promise.resolve([DEFAULT_INTENT_PAIR_ROW]);
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
    };

    const service = buildMetricsSnapshotService({
      now: () => new Date("2026-03-31T06:30:00Z"),
    });
    const response = await service.getDashboardSummary({
      conn,
      brandKey: "PTS",
      start: "2026-03-31",
      end: "2026-03-31",
      compareStart: null,
      compareEnd: null,
      filters: { discount_code: "SAVE10" },
    });

    expect(conn.query.mock.calls[0][0]).toContain("FROM dashboard_discount_daily");
    expect(conn.query.mock.calls[1][0]).toContain("FROM dashboard_discount_hourly");
    expect(response.metrics.total_orders).toMatchObject({
      value: 15,
      previous: 12,
      diff: 1,
      diff_pct: 10,
    });
    expect(response.metrics.average_order_value.diff_pct).toBeCloseTo(11.111111);
  });

  test("uses discount hourly aggregate table for hourly trends", async () => {
    const conn = {
      query: jest
        .fn()
        .mockResolvedValueOnce([
          { date: "2026-03-31", hour: 10, sales: 120, orders: 3, sessions: 0, atc: 0 },
        ])
        .mockResolvedValueOnce([]),
    };

    const service = buildMetricsSnapshotService({
      now: () => new Date("2026-03-31T06:30:00Z"),
    });
    const response = await service.getTrend(
      {
        conn,
        brandKey: "PTS",
        start: "2026-03-31",
        end: "2026-03-31",
        compareStart: "2026-03-30",
        compareEnd: "2026-03-30",
        aggregate: "",
        filters: { discount_code: "SAVE10" },
      },
      "hourly",
    );

    expect(conn.query).toHaveBeenCalledTimes(2);
    expect(conn.query.mock.calls[0][0]).toContain("FROM dashboard_discount_hourly");
    expect(response.points[10].metrics.sales).toBe(120);
    expect(response.points[10].metrics.orders).toBe(3);
  });

  test("keeps term/content UTM filters on the legacy raw summary path", async () => {
    const conn = {
      query: jest.fn().mockImplementation((sql) => {
        if (sql.includes("FROM shopify_orders")) {
          return Promise.resolve([{ total_orders: 5, total_sales: 250 }]);
        }
        if (sql.includes("FROM product_sessions_snapshot")) {
          return Promise.resolve([{ total_sessions: 100, total_atc_sessions: 20 }]);
        }
        if (sql.includes("FROM returns_fact")) {
          return Promise.resolve([{ cancelled_orders: 1, refunded_orders: 0 }]);
        }
        if (sql.includes("SUM(ci_events)")) {
          return Promise.resolve([{ total_ci_events: 0 }]);
        }
        if (sql.includes("FROM daily_user_intent_summary")) {
          return Promise.resolve([DEFAULT_INTENT_PAIR_ROW]);
        }
        throw new Error(`Unexpected SQL: ${sql}`);
      }),
    };

    const service = buildMetricsSnapshotService({
      now: () => new Date("2026-03-20T06:30:00Z"),
    });
    await service.getDashboardSummary({
      conn,
      brandKey: "PTS",
      start: "2026-03-10",
      end: "2026-03-15",
      compareStart: "2026-03-04",
      compareEnd: "2026-03-09",
      filters: { utm_source: "google", utm_term: "brand" },
    });

    expect(
      conn.query.mock.calls.some(([sql]) => sql.includes("FROM shopify_orders")),
    ).toBe(true);
    expect(
      conn.query.mock.calls.some(([sql]) => sql.includes("FROM product_sessions_snapshot")),
    ).toBe(true);
  });
});

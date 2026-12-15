/* eslint-env jest */

jest.mock("../../../shared/db/redis", () => ({
  get: jest.fn(),
  scan: jest.fn(),
  mget: jest.fn(),
}));

const {
  buildProductConversionService,
} = require("../../../services/productConversionService");
const redisClient = require("../../../shared/db/redis");

describe("productConversionService", () => {
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  test("returns paginated rows with compare data and product-type parity", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-03-31T06:30:00Z"));

    const conn = {
      query: jest.fn().mockImplementation((sql) => {
        if (sql.includes("FROM product_landing_mapping m")) {
          return Promise.resolve([
            {
              product_id: "sku-1",
              landing_page_path: "/products/a",
              sessions: 100,
              atc: 25,
              atc_rate: 25,
              ci_events: 14,
              checkout_rate: 14,
              orders: 8,
              sales: 640,
              cvr: 8,
              prev_sessions: 80,
              prev_atc: 16,
              prev_atc_rate: 20,
              prev_ci_events: 9,
              prev_checkout_rate: 11.25,
              prev_orders: 6,
              prev_sales: 480,
              prev_cvr: 7.5,
              total_count: 1,
            },
          ]);
        }
        return Promise.resolve([]);
      }),
    };

    const service = buildProductConversionService();
    const normalized = service.normalizeProductConversionRequest({
      start: "2026-03-31",
      end: "2026-03-31",
      page: "1",
      page_size: "5",
      sort_by: "sales",
      sort_dir: "asc",
      compare_start: "2026-03-30",
      compare_end: "2026-03-30",
      search: "/products",
      product_types: JSON.stringify(["Bundle"]),
      page_types: JSON.stringify(["Product"]),
      filters: JSON.stringify([{ field: "sales", operator: "gt", value: 100 }]),
    });

    expect(normalized.ok).toBe(true);
    const response = await service.getProductConversion({
      ...normalized.spec,
      conn,
    });

    expect(conn.query.mock.calls[0][0]).toContain("COUNT(*) OVER() AS total_count");
    expect(conn.query.mock.calls[0][0]).toContain("FROM product_landing_mapping m");
    expect(conn.query.mock.calls[0][0]).toContain("m.product_type IN (?)");
    expect(conn.query.mock.calls[0][0]).toContain("LIMIT 5 OFFSET 0");
    expect(conn.query).toHaveBeenCalledTimes(1);
    expect(response.total_count).toBe(1);
    expect(response.rows[0]).toEqual(expect.objectContaining({
      product_id: "sku-1",
      landing_page_path: "/products/a",
      sessions: 100,
      atc: 25,
      atc_rate: 25,
      ci_events: 14,
      checkout_rate: 14,
      orders: 8,
      sales: 640,
      cvr: 8,
      previous: {
        sessions: 80,
        atc: 16,
        atc_rate: 20,
        ci_events: 9,
        checkout_rate: 11.25,
        orders: 6,
        sales: 480,
        cvr: 7.5,
      },
    }));
  });

  test("builds csv output with compare columns and visible-column parity", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-03-31T06:30:00Z"));

    const conn = {
      query: jest.fn().mockImplementation((sql) => {
        if (sql.includes("FROM sessions_60d s") && sql.includes("ORDER BY sessions DESC")) {
          return Promise.resolve([
            {
              product_id: "sku-1",
              landing_page_path: "/products/a",
              sessions: 100,
              atc: 25,
              atc_rate: 25,
              ci_events: 14,
              checkout_rate: 14,
              orders: 8,
              sales: 640,
              cvr: 8,
              prev_sessions: 80,
              prev_atc: 16,
              prev_atc_rate: 20,
              prev_ci_events: 9,
              prev_checkout_rate: 11.25,
              prev_orders: 6,
              prev_sales: 480,
              prev_cvr: 7.5,
            },
          ]);
        }
        return Promise.resolve([]);
      }),
    };

    const service = buildProductConversionService();
    const normalized = service.normalizeProductConversionRequest({
      start: "2026-03-31",
      end: "2026-03-31",
      compare_start: "2026-03-30",
      compare_end: "2026-03-30",
      visible_columns: JSON.stringify(["sessions", "ci_events", "checkout_rate", "cvr"]),
    });

    const response = await service.getProductConversionCsv({
      ...normalized.spec,
      conn,
    });

    expect(response.filename).toBe("product_conversion_2026-03-31.csv");
    expect(conn.query).toHaveBeenCalledTimes(1);
    expect(response.headers).toEqual([
      "landing_page_path",
      "sessions",
      "ci_events",
      "checkout_rate",
      "cvr",
      "prev_sessions",
      "prev_ci_events",
      "prev_checkout_rate",
      "prev_cvr",
    ]);
    expect(response.csv).toContain(
      "landing_page_path,sessions,ci_events,checkout_rate,cvr,prev_sessions,prev_ci_events,prev_checkout_rate,prev_cvr",
    );
    expect(response.csv).toContain("/products/a,100,14,14,8,80,9,11.25,7.5");
  });

  test("uses completed-hour cutoff symmetrically for compare mode when current range includes today", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-04-03T05:20:00Z"));

    const calls = [];
    const conn = {
      query: jest.fn().mockImplementation((sql, options = {}) => {
        calls.push({ sql, replacements: options.replacements || [] });
        return Promise.resolve([]);
      }),
    };

    const service = buildProductConversionService();
    const normalized = service.normalizeProductConversionRequest({
      start: "2026-04-03",
      end: "2026-04-03",
      compare_start: "2026-04-02",
      compare_end: "2026-04-02",
    });

    await service.getProductConversion({
      ...normalized.spec,
      conn,
    });

    expect(calls[0].sql).toContain("COUNT(*) OVER() AS total_count");
    expect(calls[0].sql).toContain("FROM hourly_product_sessions");
    expect(calls[0].sql).toContain("AND (created_date < ? OR created_time < ?)");
    expect(calls[0].sql).toContain("AND (date < ? OR hour <= ?)");
    expect(calls[0].sql).toContain("LIMIT 10 OFFSET 0");
    expect(calls).toHaveLength(1);
    expect(calls[0].replacements).toEqual(
      expect.arrayContaining([
        "2026-04-03",
        "2026-04-03",
        "10:00:00",
        9,
        "2026-04-02",
        "2026-04-02",
        "10:00:00",
        9,
      ]),
    );
    expect(calls[0].replacements).not.toContain("10:50:00");
  });

  test("falls back to the daily rollup for a compare range outside hourly retention, even when current range includes today", async () => {
    jest.useFakeTimers().setSystemTime(new Date("2026-09-28T05:20:00Z"));

    const calls = [];
    const conn = {
      query: jest.fn().mockImplementation((sql, options = {}) => {
        calls.push({ sql, replacements: options.replacements || [] });
        return Promise.resolve([]);
      }),
    };

    const service = buildProductConversionService();
    const normalized = service.normalizeProductConversionRequest({
      start: "2026-09-22",
      end: "2026-09-28",
      compare_start: "2026-09-01",
      compare_end: "2026-09-10",
    });

    await service.getProductConversion({
      ...normalized.spec,
      conn,
    });

    const sql = calls[0].sql;
    // Current period (includes today) still reads the hot hourly table.
    const sessionsCteSql = sql.slice(sql.indexOf("sessions_60d AS"), sql.indexOf("previous_orders AS"));
    expect(sessionsCteSql).toContain("FROM hourly_product_sessions");

    // Compare period is well outside the retention window (rows there are
    // purged/archived), so it must read the full-history daily rollup instead
    // of silently returning zero rows from the hourly table.
    const previousSessionsCteSql = sql.slice(sql.indexOf("previous_sessions AS"));
    expect(previousSessionsCteSql).toContain("FROM mv_product_sessions_by_path_daily");
    expect(previousSessionsCteSql).not.toContain("hourly_product_sessions");
    expect(previousSessionsCteSql).not.toContain("AND (date < ? OR hour <= ?)");

    expect(calls[0].replacements).toEqual(
      expect.arrayContaining(["2026-09-01", "2026-09-10"]),
    );
  });

  test("keeps full post-processing path for inventory-derived sorting and filtering", async () => {
    const conn = {
      query: jest.fn().mockResolvedValue([
        {
          product_id: "sku-1",
          landing_page_path: "/products/a",
          sessions: 100,
          atc: 25,
          atc_rate: 25,
          ci_events: 14,
          checkout_rate: 14,
          orders: 8,
          sales: 640,
          cvr: 8,
          drr: null,
          doh: null,
        },
      ]),
    };

    const service = buildProductConversionService();
    const normalized = service.normalizeProductConversionRequest({
      start: "2026-03-31",
      end: "2026-03-31",
      sort_by: "drr",
      filters: JSON.stringify([{ field: "doh", operator: "gt", value: 5 }]),
    });

    const response = await service.getProductConversion({
      ...normalized.spec,
      conn,
    });

    expect(conn.query).toHaveBeenCalledTimes(1);
    expect(conn.query.mock.calls[0][0]).not.toContain("COUNT(*) AS total_count");
    expect(response).toEqual(
      expect.objectContaining({
        total_count: 0,
        rows: [],
      }),
    );
  });

  test("inventory_only reads the new single-key inventory_cache shop payload and sums DOH from grouped SKUs", async () => {
    redisClient.scan.mockResolvedValue(["0", []]);
    redisClient.get.mockImplementation((key) => {
      if (key === "Inventory_cache:ajmal-perfumes-india") {
        return Promise.resolve(
          JSON.stringify({
            shop: "ajmal-perfumes-india",
            cached_at: "2026-08-18T08:48:42Z",
            row_count: 2,
            items: [
              {
                product_id: 8271489106090,
                product_title: "Aristocrat Perfume 14 ML for Men",
                variant_id: 47530002055338,
                sku: "ARISTOCRAT_EDP_14ML",
                inventory_available: 1000,
                drr_7d: 20,
                doh_7d: 50,
                updated_at: "2026-08-18 08:48:41",
              },
              {
                product_id: 7987757023402,
                product_title: "ARISTOCRAT",
                variant_id: 48165674647722,
                sku: "ARISTOCRAT_EDP_14ML",
                inventory_available: 500,
                drr_7d: 5,
                doh_7d: 100,
                updated_at: "2026-08-18 08:46:41",
              },
            ],
          }),
        );
      }
      return Promise.resolve(null);
    });

    const service = buildProductConversionService();
    const normalized = service.normalizeProductConversionRequest({
      start: "2026-08-18",
      end: "2026-08-18",
      inventory_period: "7d",
      inventory_only: "true",
    });

    const response = await service.getProductConversion({
      ...normalized.spec,
      resolveShopSubdomain: () => "ajmal-perfumes-india",
    });

    expect(redisClient.get).toHaveBeenCalledWith("Inventory_cache:ajmal-perfumes-india");
    expect(response.rows).toHaveLength(1);
    const [row] = response.rows;
    expect(row.sku).toBe("ARISTOCRAT_EDP_14ML");
    // Grouped by SKU: drr summed (20 + 5 = 25), inventory summed (1000 + 500 = 1500),
    // DOH derived from the summed values (1500 / 25 = 60) rather than either item's own doh_7d.
    expect(row.drr).toBe(25);
    expect(row.doh).toBe(60);
  });

  test("inventory_only adds the lost revenue of every variant of a SKU, and sorts on it", async () => {
    redisClient.scan.mockResolvedValue(["0", []]);
    const item = (variant, sku) => ({ product_id: variant, product_title: sku, variant_id: variant, sku, drr_7d: 1 });
    redisClient.get.mockImplementation((key) =>
      Promise.resolve(
        key === "Inventory_cache:lost-shop"
          ? JSON.stringify({ items: [item(11, "A"), item(12, "A"), item(21, "B"), item(31, "C")] })
          : null,
      ),
    );
    const estimate = (variant, amount) => ({
      variant_id: variant,
      started_at: "2026-08-18 00:00:00",
      ended_at: "2026-08-18 10:00:00",
      estimated_lost_revenue: amount,
      calculation_status: "OK",
    });
    const conn = { query: jest.fn(async () => [estimate("11", "10"), estimate("12", "5"), estimate("21", "40")]) };

    const service = buildProductConversionService();
    const normalized = service.normalizeProductConversionRequest(
      {
        start: "2026-08-18",
        end: "2026-08-18",
        inventory_only: "true",
        sort_by: "lost_revenue",
        oos_start: "2026-08-17",
        oos_end: "2026-08-19",
      },
      { timezone: "Asia/Kolkata" },
    );
    const response = await service.getProductConversion({
      ...normalized.spec,
      conn,
      resolveShopSubdomain: () => "lost-shop",
    });

    expect(response.lost_revenue_available).toBe(true);
    expect(response.rows.map((r) => [r.sku, r.lost_revenue])).toEqual([["B", 40], ["A", 15], ["C", null]]);
    expect(response.rows[0].variant_ids).toBeUndefined();
  });

  test("non-inventory-only path merges drr_/doh_ fields directly from the new cache shape", async () => {
    redisClient.get.mockImplementation((key) => {
      if (key === "Inventory_cache:ajmal-perfumes-india") {
        return Promise.resolve(
          JSON.stringify({
            shop: "ajmal-perfumes-india",
            cached_at: "2026-08-18T08:48:42Z",
            row_count: 1,
            items: [
              {
                product_id: 8271489106090,
                variant_id: 47530002055338,
                sku: "ARISTOCRAT_EDP_14ML",
                drr_7d: 20,
                doh_7d: 50,
                updated_at: "2026-08-18 08:48:41",
              },
            ],
          }),
        );
      }
      return Promise.resolve(null);
    });

    const conn = {
      query: jest.fn().mockImplementation((sql) => {
        if (sql.includes("COUNT(*) AS total_count")) {
          return Promise.resolve([{ total_count: 1 }]);
        }
        if (sql.includes("FROM sessions_60d s")) {
          return Promise.resolve([
            {
              product_id: "8271489106090",
              landing_page_path: "/products/aristocrat",
              sessions: 100,
              atc: 25,
              atc_rate: 25,
              ci_events: 14,
              checkout_rate: 14,
              orders: 8,
              sales: 640,
              cvr: 8,
              drr: null,
              doh: null,
            },
          ]);
        }
        return Promise.resolve([]);
      }),
    };

    const service = buildProductConversionService();
    const normalized = service.normalizeProductConversionRequest({
      start: "2026-08-18",
      end: "2026-08-18",
      inventory_period: "7d",
    });

    const response = await service.getProductConversion({
      ...normalized.spec,
      conn,
      resolveShopSubdomain: () => "ajmal-perfumes-india",
    });

    expect(response.rows).toHaveLength(1);
    expect(response.rows[0].drr).toBe(20);
    expect(response.rows[0].doh).toBe(50);
  });

  describe("landing-page CVR (collection / store page / homepage)", () => {
    const COLLECTION_TABLE = "mv_collection_sessions_by_path_daily";
    const PAGE_TABLE = "mv_page_sessions_by_path_daily";
    const HOMEPAGE_TABLE = "mv_homepage_sessions_daily";
    const PATH_KEY =
      "(CASE WHEN s.landing_page_path = '/' THEN '/' ELSE NULLIF(LOWER(TRIM(TRAILING '/' FROM s.landing_page_path)), '') END)";
    const RANGE = ["2026-04-01", "2026-04-07"];
    const PREV = ["2026-03-01", "2026-03-07"];

    function setup(rowsForQuery) {
      jest.useFakeTimers().setSystemTime(new Date("2026-04-10T06:30:00Z"));
      const calls = [];
      const conn = {
        query: jest.fn().mockImplementation((sql, options = {}) => {
          calls.push({ sql, replacements: options.replacements || [] });
          const handler = rowsForQuery || (() => []);
          return Promise.resolve(handler(sql, calls.length));
        }),
      };
      const service = buildProductConversionService();
      return { service, conn, calls };
    }

    const request = (service, extra = {}) =>
      service.normalizeProductConversionRequest({
        start: "2026-04-01",
        end: "2026-04-07",
        ...extra,
      }).spec;

    const missingTable = (table) =>
      Object.assign(new Error("wrapped"), {
        original: { code: "ER_NO_SUCH_TABLE", errno: 1146, message: `Table 'brand.${table}' doesn't exist` },
      });

    test("sessions-based listing reads all three aggregates in the same single query", async () => {
      const { service, conn, calls } = setup();
      await service.getProductConversion({ ...request(service), conn });

      expect(calls).toHaveLength(1);
      const sql = calls[0].sql;
      expect(sql).toContain("landing_cvr_60d AS (");
      expect(sql).toContain(`FROM ${COLLECTION_TABLE}`);
      expect(sql).toContain(`FROM ${PAGE_TABLE}`);
      expect(sql).toContain(`FROM ${HOMEPAGE_TABLE}`);
      expect(sql).toContain("'/' AS landing_path");
      // joined only for rows without a product, on the normalized path key ("/" kept for the homepage)
      expect(sql).toContain(`LEFT JOIN landing_cvr_60d cc ON s.product_id IS NULL AND cc.landing_path = ${PATH_KEY}`);
      expect(sql).toContain("COALESCE(o.orders, cc.orders, 0) AS orders");
      expect(calls[0].replacements).toEqual([
        ...RANGE, // orders_60d
        ...RANGE, // ci_60d
        ...RANGE, // sessions_60d
        ...RANGE, // landing_cvr_60d: collection
        ...RANGE, // landing_cvr_60d: page
        ...RANGE, // landing_cvr_60d: homepage
      ]);
    });

    test("landing CVR comes from the aggregate: orders / sessions * 100, PDP expression kept on the other branch", async () => {
      const { service, conn, calls } = setup();
      await service.getProductConversion({ ...request(service), conn });

      const sql = calls[0].sql;
      expect(sql).toContain("WHEN cc.landing_path IS NOT NULL");
      expect(sql).toContain("ROUND(cc.orders / cc.sessions * 100, 4)");
      expect(sql).toContain("WHEN s.sessions > 0 THEN ROUND(COALESCE(o.orders, 0) / s.sessions * 100, 4)");
      expect(sql).not.toContain("cc.product_id");
    });

    test.each([
      ["/collections/shoes", 1000, 50, 5],
      ["/pages/diwali-offer", 400, 8, 2],
      ["/", 2000, 30, 1.5],
    ])("a %s row is returned as-is", async (path, sessions, orders, cvr) => {
      const { service, conn } = setup(() => [
        { product_id: null, landing_page_path: path, sessions, atc: 0, atc_rate: 0, ci_events: 0, checkout_rate: 0, orders, sales: 0, cvr, total_count: 1 },
      ]);
      const response = await service.getProductConversion({ ...request(service), conn });
      expect(response.rows[0]).toEqual(
        expect.objectContaining({ product_id: null, landing_page_path: path, sessions, orders, cvr }),
      );
    });

    test("compare mode adds previous_landing_cvr and keeps parameters in SQL text order", async () => {
      const { service, conn, calls } = setup();
      await service.getProductConversion({
        ...request(service, { compare_start: "2026-03-01", compare_end: "2026-03-07" }),
        conn,
      });

      const sql = calls[0].sql;
      expect(calls).toHaveLength(1);
      expect(sql).toContain("previous_landing_cvr AS (");
      expect(sql).toContain(`LEFT JOIN previous_landing_cvr pcc ON s.product_id IS NULL AND pcc.landing_path = ${PATH_KEY}`);
      expect(sql).toContain("COALESCE(po.orders, pcc.orders, 0) AS prev_orders");
      expect(calls[0].replacements).toEqual([
        ...RANGE, ...RANGE, ...RANGE, // orders_60d, ci_60d, sessions_60d
        ...RANGE, ...RANGE, ...RANGE, // landing_cvr_60d (collection, page, homepage)
        ...PREV, ...PREV, ...PREV, // previous_orders, previous_ci, previous_sessions
        ...PREV, ...PREV, ...PREV, // previous_landing_cvr (collection, page, homepage)
      ]);
    });

    test("product-type (PDP mapping base) path is unchanged: no landing CTE or join", async () => {
      const { service, conn, calls } = setup();
      await service.getProductConversion({
        ...request(service, { product_types: JSON.stringify(["Bundle"]) }),
        conn,
      });

      const sql = calls[0].sql;
      expect(sql).toContain("FROM product_landing_mapping m");
      expect(sql).not.toContain("landing_cvr_60d");
      for (const table of [COLLECTION_TABLE, PAGE_TABLE, HOMEPAGE_TABLE]) expect(sql).not.toContain(table);
      expect(sql).toContain("COALESCE(o.orders, 0) AS orders");
      expect(calls[0].replacements).toHaveLength(6 + 1); // 3 CTE ranges + product_types filter
    });

    test("cvr / orders filters use the same landing-aware expression as the select list", async () => {
      const { service, conn, calls } = setup();
      await service.getProductConversion({
        ...request(service, { filters: JSON.stringify([{ field: "cvr", operator: "gt", value: 1 }]) }),
        conn,
      });

      const where = calls[0].sql.slice(calls[0].sql.indexOf("WHERE (CASE WHEN cc.landing_path"));
      expect(where).toContain("cc.landing_path IS NOT NULL");
      expect(where).toContain("cc.orders / cc.sessions * 100");
    });

    test("page type filters: Page = /pages/..., Homepage = /", async () => {
      const { service, conn, calls } = setup();
      await service.getProductConversion({
        ...request(service, { page_types: JSON.stringify(["Page", "Homepage"]) }),
        conn,
      });
      expect(calls[0].sql).toContain("(s.landing_page_path LIKE '/pages/%' OR s.landing_page_path = '/')");
    });

    test("an aggregate not created yet is left out; the others are still used", async () => {
      const { service, conn, calls } = setup((sql, callNumber) => {
        if (callNumber === 1) throw missingTable(HOMEPAGE_TABLE);
        return [];
      });
      await service.getProductConversion({ ...request(service), conn });

      expect(calls).toHaveLength(2);
      expect(calls[1].sql).toContain(`FROM ${COLLECTION_TABLE}`);
      expect(calls[1].sql).toContain(`FROM ${PAGE_TABLE}`);
      expect(calls[1].sql).not.toContain(HOMEPAGE_TABLE);
      expect(calls[1].replacements).toHaveLength(6 + 4); // 3 base ranges + 2 aggregates
    });

    test("falls back to the legacy SQL when none of the aggregates exist yet", async () => {
      const order = [COLLECTION_TABLE, PAGE_TABLE, HOMEPAGE_TABLE];
      const { service, conn, calls } = setup((sql, callNumber) => {
        if (callNumber <= 3) throw missingTable(order[callNumber - 1]);
        return [{ product_id: "p1", landing_page_path: "/products/a", sessions: 10, atc: 1, atc_rate: 10, ci_events: 0, checkout_rate: 0, orders: 1, sales: 5, cvr: 10, total_count: 1 }];
      });
      const response = await service.getProductConversion({ ...request(service), conn });

      expect(calls).toHaveLength(4);
      expect(calls[3].sql).not.toContain("landing_cvr_60d");
      expect(calls[3].sql).toContain("COALESCE(o.orders, 0) AS orders");
      expect(calls[3].replacements).toHaveLength(6); // legacy parameter list
      expect(response.rows[0]).toEqual(expect.objectContaining({ product_id: "p1", cvr: 10 }));
    });

    test("other database errors are not swallowed by the fallback", async () => {
      const boom = Object.assign(new Error("lock wait timeout"), {
        original: { code: "ER_LOCK_WAIT_TIMEOUT", errno: 1205, message: "lock wait timeout" },
      });
      const { service, conn, calls } = setup(() => {
        throw boom;
      });

      await expect(service.getProductConversion({ ...request(service), conn })).rejects.toThrow("lock wait timeout");
      expect(calls).toHaveLength(1);
    });

    test("a missing table other than the landing aggregates is not retried", async () => {
      const other = Object.assign(new Error("x"), {
        original: { code: "ER_NO_SUCH_TABLE", errno: 1146, message: "Table 'brand.hourly_product_sessions' doesn't exist" },
      });
      const { service, conn, calls } = setup(() => {
        throw other;
      });

      await expect(service.getProductConversion({ ...request(service), conn })).rejects.toThrow("x");
      expect(calls).toHaveLength(1);
    });

    test("csv export also carries the landing aggregates", async () => {
      const { service, conn, calls } = setup();
      await service.getProductConversionCsv({ ...request(service), conn });

      expect(calls).toHaveLength(1);
      expect(calls[0].sql).toContain("landing_cvr_60d AS (");
    });
  });
});

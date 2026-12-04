jest.mock("../../../shared/db/models/AdsAlertRule.mongo", () => ({
  ...jest.requireActual("../../../shared/db/models/AdsAlertRule.mongo"),
  AdsAlertRule: {},
}));
jest.mock("../../../shared/db/models/AdsAlertEvent.mongo", () => ({ AdsAlertEvent: {} }));

const service = require("../../../services/adsPerformance.service");

function missingTable() {
  return Object.assign(new Error("no table"), { original: { code: "ER_NO_SUCH_TABLE" } });
}

// Fake brand connection answering by which table the SQL reads.
function connWith(handlers) {
  const query = jest.fn(async (sql, opts) => {
    for (const [needle, handler] of Object.entries(handlers)) {
      if (sql.includes(needle)) return typeof handler === "function" ? handler(sql, opts) : handler;
    }
    return [];
  });
  return { query };
}

const CAMPAIGN = {
  channel: "meta",
  campaign_id: "c1",
  campaign_name: "TOF_Sales",
  campaign_status: "ACTIVE",
  campaign_type: "OUTCOME_SALES",
  currency: "INR",
  active_days: 3,
  spend: "1000.0000",
  impressions: "10000",
  clicks: "200",
  link_clicks: "150",
  landing_page_views: "60",
  platform_purchases: "4.0000",
  platform_purchase_value: "1500.0000",
  utm_orders: "5",
  utm_sales: "2500.00",
};

describe("adsPerformance.service", () => {
  test("rejects malformed ranges and channels", async () => {
    await expect(service.getCampaigns({ conn: connWith({}), start: "2026-10", end: "2026-10-20" })).rejects.toMatchObject({ status: 400 });
    await expect(service.getCampaigns({ conn: connWith({}), start: "2026-10-21", end: "2026-10-20" })).rejects.toMatchObject({ status: 400 });
    await expect(
      service.getCampaigns({ conn: connWith({}), start: "2026-10-20", end: "2026-10-20", channel: "tiktok" }),
    ).rejects.toMatchObject({ status: 400 });
  });

  test("campaigns carry both ROAS figures, LC->LPV and rule breaches", async () => {
    const conn = connWith({ ads_campaign_daily: [CAMPAIGN] });
    const result = await service.getCampaigns({
      conn,
      start: "2026-10-18",
      end: "2026-10-20",
      channel: "meta",
      rules: [{ rule_id: "r", name: "Low LPV", metric: "lpv_rate", threshold: 50 }],
    });
    expect(conn.query.mock.calls[0][1].replacements).toEqual(["2026-10-18", "2026-10-20", "meta"]);
    expect(result.campaigns[0]).toMatchObject({
      campaignId: "c1",
      spend: 1000,
      roas: 1.5,
      shopifyRoas: 2.5,
      lpvRate: 40,
      ctr: 2,
      cpc: 5,
      cpa: 250,
      cpm: 100,
    });
    expect(result.campaigns[0].alerts).toHaveLength(1);
  });

  test("a brand without migration 007 gets setup:false, not an error", async () => {
    const conn = connWith({ ads_campaign_daily: () => { throw missingTable(); } });
    await expect(service.getCampaigns({ conn, start: "2026-10-18", end: "2026-10-20" })).resolves.toEqual({ setup: false, campaigns: [] });
    const overview = await service.getOverview({ conn, start: "2026-10-18", end: "2026-10-20" });
    expect(overview.setup).toBe(false);
  });

  test("overview totals both channels and compares with the previous range", async () => {
    let call = 0;
    const conn = connWith({
      "GROUP BY channel": () => {
        call += 1;
        return call === 1
          ? [{ ...CAMPAIGN, day_count: 3 }, { ...CAMPAIGN, channel: "google", link_clicks: null, landing_page_views: null, day_count: 3 }]
          : [{ ...CAMPAIGN, spend: "1000.0000", platform_purchase_value: "1000", day_count: 3 }];
      },
      "GROUP BY date, channel": [
        { date: "2026-10-18", channel: "meta", spend: "300", platform_purchase_value: "450", utm_sales: "700" },
        { date: "2026-10-18", channel: "google", spend: "100", platform_purchase_value: "50", utm_sales: "0" },
      ],
      "COUNT(DISTINCT date) AS days": [{ days: 12, last_date: "2026-10-20" }],
    });
    const result = await service.getOverview({ conn, start: "2026-10-18", end: "2026-10-20" });
    expect(result.previousStart).toBe("2026-10-15");
    expect(result.previousEnd).toBe("2026-10-17");
    expect(result.total.spend).toBe(2000);
    expect(result.total.roas).toBe(1.5);
    expect(result.total.change.spend).toBe(100);
    expect(result.total.lpvRate).toBe(40);
    expect(result.channels.google.hasData).toBe(true);
    expect(result.trend[0]).toEqual({
      date: "2026-10-18",
      spend: 400,
      metaSpend: 300,
      googleSpend: 100,
      platformValue: 500,
      utmSales: 700,
      orders: 0,
      clicks: 0,
      impressions: 0,
    });
    expect(result.margin).toEqual({ source: null, cogsPct: null, grossMargin: null, breakEvenRoas: null });
    expect(result.coverage).toEqual({ daysInRange: 3, syncedDays: 12, lastSyncedDate: "2026-10-20" });
  });

  test("products pair each channel's spend with that channel's product revenue", async () => {
    const conn = connWith({
      ads_product_daily: [
        { product_id: "77", channel: "meta", spend: "400", clicks: "10", platform_purchase_value: "0" },
        { product_id: "77", channel: "google", spend: "100", clicks: "5", platform_purchase_value: "0" },
        { product_id: "0", channel: "meta", spend: "500", clicks: "9", platform_purchase_value: "0" },
      ],
      product_utm_daily: [{ product_id: "77", meta_sales: "1200", meta_orders: "3", google_sales: "500", google_orders: "1" }],
      product_landing_page_map: [{ product_id: "77", title: "Deal 5", path: "/products/deal-5" }],
    });
    const result = await service.getProducts({ conn, start: "2026-10-18", end: "2026-10-20" });
    const product = result.products.find((p) => p.productId === "77");
    expect(product).toMatchObject({ title: "Deal 5", spend: 500, metaRoas: 3, googleRoas: 5, roas: 3.4, orders: 4 });
    const unattributed = result.products.find((p) => p.unattributed);
    expect(unattributed).toMatchObject({ spend: 500, roas: null, sales: null });
    expect(result.totals).toEqual({ spend: 1000, attributedSpend: 500, attributedShare: 50, withImage: 0, products: 1 });
    expect(result.hasProductSales).toBe(false);
  });

  test("product revenue query binds every placeholder", async () => {
    const conn = connWith({
      ads_product_daily: [{ product_id: "77", channel: "meta", spend: "1", clicks: "0", platform_purchase_value: "0" }],
    });
    await service.getProducts({ conn, start: "2026-10-18", end: "2026-10-20" });
    const [sql, opts] = conn.query.mock.calls.find(([s]) => s.includes("product_utm_daily"));
    expect((sql.match(/\?/g) || []).length).toBe(opts.replacements.length);
  });

  test("landing pages join site speed and bucket LC->LPV by LCP", async () => {
    const conn = connWith({
      ads_ad_daily: [
        { landing_path: "/products/deal-5", ads: 2, spend: "500", clicks: "120", link_clicks: "100", landing_page_views: "50", platform_purchase_value: "0" },
        { landing_path: "/pages/sale", ads: 1, spend: "200", clicks: "60", link_clicks: "50", landing_page_views: "45", platform_purchase_value: "0" },
        { landing_path: "", ads: 1, spend: "10", clicks: "5", link_clicks: "5", landing_page_views: "1", platform_purchase_value: "0" },
      ],
      web_vitals_summary: [
        { url: "https://shop.myshopify.com/shop.myshopify.com/products/deal-5", lcp: "6.03", fcp: "4.3", performance: "67", samples: 2 },
        { url: "https://shop.myshopify.com/shop.myshopify.com/pages/sale/", lcp: "2.1", fcp: "1.2", performance: "90", samples: 1 },
      ],
    });
    const result = await service.getLandingPages({ conn, start: "2026-10-18", end: "2026-10-20" });
    const deal = result.pages.find((p) => p.landingPath === "/products/deal-5");
    expect(deal).toMatchObject({ lpvRate: 50, lostClicks: 50, lcp: 6.03, speedBucket: "poor" });
    const buckets = Object.fromEntries(result.speedBuckets.map((b) => [b.id, b]));
    expect(buckets.good.lpvRate).toBe(90);
    expect(buckets.poor.lpvRate).toBe(50);
    expect(result.unmeasuredPages).toBe(1);
  });

  test("overview filtered to one channel totals only that channel", async () => {
    const conn = connWith({
      "GROUP BY channel": [
        { ...CAMPAIGN, day_count: 3 },
        { ...CAMPAIGN, channel: "google", spend: "500", day_count: 2 },
      ],
      "GROUP BY date, channel": [
        { date: "2026-10-18", channel: "meta", spend: "300", platform_purchase_value: "0", utm_sales: "700", utm_orders: "2", clicks: "9", impressions: "90" },
        { date: "2026-10-18", channel: "google", spend: "100", platform_purchase_value: "0", utm_sales: "50", utm_orders: "1", clicks: "1", impressions: "10" },
      ],
      "COUNT(DISTINCT date) AS days": [{ days: 3, last_date: "2026-10-20" }],
    });
    const result = await service.getOverview({ conn, start: "2026-10-18", end: "2026-10-20", channel: "google" });
    expect(result.channel).toBe("google");
    expect(result.total.spend).toBe(500);
    expect(result.trend).toEqual([
      { date: "2026-10-18", spend: 100, metaSpend: 0, googleSpend: 100, platformValue: 0, utmSales: 50, orders: 1, clicks: 1, impressions: 10 },
    ]);
    expect(result.coverage.daysInRange).toBe(2);
  });

  test("margin comes from the P&L COGS percentage, net of GST", () => {
    const margin = service.marginFrom({ cogs: { valueType: "percentage", value: 32 }, gstPct: 18 });
    expect(margin.costShare).toBeCloseTo(0.32 / 1.18, 6);
    expect(service.productCost(margin, "1", 2, 1180)).toBeCloseTo(320, 6);
    expect(service.marginSummary(margin)).toMatchObject({ source: "cogs_pct", cogsPct: 32, breakEvenRoas: 1.37 });

    const perUnit = service.marginFrom({ cogs: { valueType: "flat", value: 9000 }, productCogs: { 7: { cogs: 150 }, 8: { cogs: null } } });
    expect(perUnit.costShare).toBeNull();
    expect(service.productCost(perUnit, "7", 3, 999)).toBe(450);
    expect(service.productCost(perUnit, "8", 3, 999)).toBeNull();
    expect(service.marginSummary(perUnit, { cost: 400, sales: 1000 })).toMatchObject({ source: "product_cogs", grossMargin: 0.6, breakEvenRoas: 1.67 });
  });

  test("products use the worker's sales columns, catalog images and P&L costs", async () => {
    let call = 0;
    const conn = connWith({
      ads_product_daily: () => {
        call += 1;
        if (call === 1) {
          return [
            { product_id: "77", channel: "meta", spend: "400", clicks: "10", impressions: "100", platform_purchase_value: "0", utm_orders: "3", utm_units: "4", utm_sales: "1180", utm_customers: "3", utm_new_customers: "2" },
            { product_id: "88", channel: "meta", spend: "0", clicks: "0", impressions: "0", platform_purchase_value: "0", utm_orders: "1", utm_units: "1", utm_sales: "300", utm_customers: "1", utm_new_customers: "1" },
            { product_id: "0", channel: "meta", spend: "100", clicks: "1", impressions: "5", platform_purchase_value: "0", utm_orders: null, utm_units: null, utm_sales: null, utm_customers: null, utm_new_customers: null },
          ];
        }
        return [{ product_id: "77", channel: "meta", spend: "200", clicks: "0", impressions: "0", platform_purchase_value: "0", utm_orders: "1", utm_units: "2", utm_sales: "400", utm_customers: "1", utm_new_customers: "1" }];
      },
      ads_product_catalog: [{ product_id: "77", title: "Oud Attar", handle: "oud-attar", product_type: "Attar", image_url: "https://cdn.shopify.com/oud.jpg", image_source: "shopify" }],
    });
    const result = await service.getProducts({
      conn,
      start: "2026-10-18",
      end: "2026-10-20",
      channel: "meta",
      margin: { cogs: { valueType: "percentage", value: 32 }, gstPct: 18 },
    });
    expect(conn.query.mock.calls.some(([sql]) => sql.includes("product_utm_daily"))).toBe(false);
    const catalogCall = conn.query.mock.calls.find(([sql]) => sql.includes("ads_product_catalog"));
    expect(catalogCall[1].replacements).toEqual([["77", "88"]]);
    const oud = result.products.find((p) => p.productId === "77");
    expect(oud).toMatchObject({
      title: "Oud Attar",
      imageUrl: "https://cdn.shopify.com/oud.jpg",
      productType: "Attar",
      path: "/products/oud-attar",
      sales: 1180,
      units: 4,
      customers: 3,
      newCustomers: 2,
      returningCustomers: 1,
      roas: 2.95,
      productCost: 320,
      grossProfit: 860,
      netProfit: 460,
      change: { roas: 47.5, units: 100, sales: 195 },
    });
    expect(result.products.find((p) => p.productId === "88")).toMatchObject({ spend: 0, sales: 300, roas: null });
    expect(result.hasProductSales).toBe(true);
    expect(result.totals).toMatchObject({ withImage: 1, products: 2 });
  });

  test("products fall back to product_utm_daily before migration 011", async () => {
    const conn = connWith({
      utm_units: () => {
        throw Object.assign(new Error("Unknown column"), { original: { code: "ER_BAD_FIELD_ERROR" } });
      },
      ads_product_daily: [{ product_id: "77", channel: "meta", spend: "400", clicks: "10", impressions: "0", platform_purchase_value: "0" }],
      product_utm_daily: [{ product_id: "77", meta_sales: "1200", meta_orders: "3", google_sales: "500", google_orders: "1" }],
    });
    const result = await service.getProducts({ conn, start: "2026-10-18", end: "2026-10-20", channel: "meta" });
    expect(result.hasProductSales).toBe(false);
    expect(result.products[0]).toMatchObject({ productId: "77", sales: 1200, orders: 3, units: null, roas: 3, netProfit: null });
  });

  test("campaigns carry the previous range and a bucketed ROAS trend", async () => {
    const conn = connWith({
      "GROUP BY channel, campaign_id, date": [
        { channel: "meta", campaign_id: "c1", date: "2026-10-18", spend: "100", utm_sales: "300", platform_purchase_value: "200" },
        { channel: "meta", campaign_id: "c1", date: "2026-10-20", spend: "50", utm_sales: "0", platform_purchase_value: "75" },
      ],
      ads_campaign_daily: (_sql, opts) =>
        opts.replacements[0] === "2026-10-15"
          ? [{ channel: "meta", campaign_id: "c1", spend: "500", utm_sales: "1000", utm_orders: "2", platform_purchase_value: "750" }]
          : [CAMPAIGN],
    });
    const result = await service.getCampaigns({ conn, start: "2026-10-18", end: "2026-10-20" });
    const [campaign] = result.campaigns;
    expect(campaign.previous).toMatchObject({ spend: 500, shopifyRoas: 2, roas: 1.5 });
    expect(campaign.trend).toEqual([
      { spend: 100, utmSales: 300, platformValue: 200 },
      { spend: 0, utmSales: 0, platformValue: 0 },
      { spend: 50, utmSales: 0, platformValue: 75 },
    ]);
  });

  test("campaign trends bucket long ranges to at most 14 points, latest last", () => {
    const rows = [
      { channel: "meta", campaign_id: "c", date: "2026-07-24", spend: "10", utm_sales: "0", platform_purchase_value: "0" },
      { channel: "meta", campaign_id: "c", date: "2026-10-21", spend: "20", utm_sales: "40", platform_purchase_value: "0" },
    ];
    const points = service.bucketCampaignTrends(rows, "2026-07-24", "2026-10-21").get("meta:c");
    expect(points).toHaveLength(13);
    expect(points[0].spend).toBe(10);
    expect(points[12]).toEqual({ spend: 20, utmSales: 40, platformValue: 0 });
  });

  test("vitalsPath drops the repeated shop domain segment", () => {
    expect(service.vitalsPath("https://a.myshopify.com/a.myshopify.com/products/x")).toBe("/products/x");
    expect(service.vitalsPath("https://a.com/")).toBe("/");
    expect(service.vitalsPath("not a url")).toBeNull();
  });
});

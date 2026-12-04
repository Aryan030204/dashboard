const { QueryTypes } = require("sequelize");
const { metricValue, breachesFor } = require("./adsAlertRules.service");

// Read side of the Ads page. Every figure comes from the per-brand tables the
// pipeline's P&L worker fills right after its spend rollups
// (workers/ads_performance.py, DDL migrations/007_ads_performance.sql):
//
//   ads_campaign_daily  (channel, date, campaign_id)
//   ads_ad_daily        (channel, date, ad_id)          Google: ad group
//   ads_product_daily   (channel, date, product_id)     0 = unattributed
//
// plus, read-only, the pipeline's own product_utm_daily (product revenue by
// utm_source, for per-product ROAS), product_landing_page_map (titles) and
// web_vitals_summary (site speed per landing page). This service only sums
// rows - it never calls an ad platform.
//
// Two ROAS figures are shown side by side on purpose:
//   roas         platform-reported purchase value / spend (what Ads Manager says)
//   shopifyRoas  Shopify orders whose UTMs carry the campaign's ids / spend

const CAMPAIGN_TABLE = "ads_campaign_daily";
const AD_TABLE = "ads_ad_daily";
const PRODUCT_TABLE = "ads_product_daily";
const CHANNELS = ["meta", "google"];
const UNATTRIBUTED_PRODUCT_ID = 0;

// Same lower-cased utm_source sets the worker attributes orders with.
const CHANNEL_UTM_SOURCES = {
  meta: ["facebook", "fb", "instagram", "ig", "meta", "an", "messenger"],
  google: ["google", "youtube", "gdn", "adwords"],
};

// Core Web Vitals LCP bands (seconds).
const LCP_BUCKETS = [
  { id: "good", label: "Good (≤ 2.5s)", max: 2.5 },
  { id: "needs_improvement", label: "Needs improvement (2.5–4s)", max: 4 },
  { id: "poor", label: "Poor (> 4s)", max: Infinity },
];

const MISSING_TABLE_CODES = new Set(["ER_NO_SUCH_TABLE", "ER_BAD_DB_ERROR"]);
const MAX_CAMPAIGNS = 1000;
// Campaign ROAS sparklines are bucketed down to at most this many points.
const TREND_POINTS = 14;
const DEFAULT_GST_PCT = 18;

function errorCode(error) {
  return error?.code || error?.original?.code || error?.parent?.code;
}

function isMissingTableError(error) {
  return MISSING_TABLE_CODES.has(errorCode(error));
}

// A brand DB that hasn't run pipeline migration 011 has ads_product_daily
// without the per-product Shopify sales columns.
function isMissingColumnError(error) {
  return errorCode(error) === "ER_BAD_FIELD_ERROR";
}

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function assertRange(start, end) {
  if (!ISO_DATE.test(String(start)) || !ISO_DATE.test(String(end))) {
    throw badRequest("start and end must be YYYY-MM-DD");
  }
  if (start > end) throw badRequest("start must be on or before end");
}

function normalizeChannel(channel) {
  if (!channel || channel === "all") return null;
  if (!CHANNELS.includes(channel)) throw badRequest(`channel must be one of all, ${CHANNELS.join(", ")}`);
  return channel;
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function nullableNum(value) {
  return value === null || value === undefined ? null : num(value);
}

function round(value, digits = 2) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function parseDateUTC(str) {
  const [y, m, d] = String(str).split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

function formatDateUTC(date) {
  return date.toISOString().slice(0, 10);
}

function previousRange(start, end) {
  const days = Math.round((parseDateUTC(end) - parseDateUTC(start)) / 86400000) + 1;
  const prevEnd = new Date(parseDateUTC(start).getTime() - 86400000);
  const prevStart = new Date(prevEnd.getTime() - (days - 1) * 86400000);
  return [formatDateUTC(prevStart), formatDateUTC(prevEnd)];
}

async function select(conn, sql, replacements) {
  return conn.query(sql, { type: QueryTypes.SELECT, replacements });
}

// Runs `fn`, turning "table doesn't exist" into `fallback` so a brand whose
// DB hasn't had migration 007 yet gets an empty page instead of a 500.
async function orMissing(fn, fallback) {
  try {
    return await fn();
  } catch (error) {
    if (isMissingTableError(error)) return fallback;
    throw error;
  }
}

const METRIC_SUMS = `
  COALESCE(SUM(spend), 0)                   AS spend,
  COALESCE(SUM(impressions), 0)             AS impressions,
  COALESCE(SUM(clicks), 0)                  AS clicks,
  SUM(link_clicks)                          AS link_clicks,
  SUM(landing_page_views)                   AS landing_page_views,
  COALESCE(SUM(platform_purchases), 0)      AS platform_purchases,
  COALESCE(SUM(platform_purchase_value), 0) AS platform_purchase_value,
  COALESCE(SUM(utm_orders), 0)              AS utm_orders,
  COALESCE(SUM(utm_sales), 0)               AS utm_sales`;

// Raw summed row (snake_case, what the alert evaluator reads) -> API shape.
function shapeMetrics(row) {
  return {
    spend: round(num(row.spend)),
    impressions: num(row.impressions),
    clicks: num(row.clicks),
    linkClicks: nullableNum(row.link_clicks),
    landingPageViews: nullableNum(row.landing_page_views),
    platformPurchases: round(num(row.platform_purchases)),
    platformPurchaseValue: round(num(row.platform_purchase_value)),
    utmOrders: num(row.utm_orders),
    utmSales: round(num(row.utm_sales)),
    roas: round(metricValue("roas", row)),
    shopifyRoas: round(metricValue("shopify_roas", row)),
    ctr: round(metricValue("ctr", row)),
    cpc: round(metricValue("cpc", row)),
    cpa: round(metricValue("cpa", row)),
    lpvRate: round(metricValue("lpv_rate", row)),
    cpm: num(row.impressions) > 0 ? round((num(row.spend) / num(row.impressions)) * 1000) : null,
  };
}

function sumRows(rows) {
  const total = {
    spend: 0,
    impressions: 0,
    clicks: 0,
    link_clicks: null,
    landing_page_views: null,
    platform_purchases: 0,
    platform_purchase_value: 0,
    utm_orders: 0,
    utm_sales: 0,
  };
  for (const row of rows) {
    for (const key of Object.keys(total)) {
      if (row[key] === null || row[key] === undefined) continue;
      total[key] = (total[key] || 0) + num(row[key]);
    }
  }
  return total;
}

function pctChange(current, previous) {
  if (current === null || previous === null || !previous) return null;
  return round(((current - previous) / Math.abs(previous)) * 100, 1);
}

async function fetchChannelTotals(conn, start, end) {
  return select(
    conn,
    `SELECT channel, ${METRIC_SUMS}, COUNT(DISTINCT date) AS day_count
     FROM \`${CAMPAIGN_TABLE}\`
     WHERE date >= ? AND date <= ?
     GROUP BY channel`,
    [start, end],
  );
}

// --- Margin (P&L cost settings) ---------------------------------------------

// Profit and break-even ROAS come from the brand's P&L cost settings:
//   total_config.costs.cogs   percentage of net sales (ex GST), the way the
//                             P&L worker applies it
//   product_config.<id>.cogs  flat cost per unit for one product
// Ad-driven sales are GST-inclusive order values, so GST comes out before
// the percentage is applied. Without either, profit figures are null.
function marginFrom({ cogs, gstPct, productCogs } = {}) {
  const gstValue = Number(gstPct);
  const gst = (gstPct === null || gstPct === undefined || !Number.isFinite(gstValue) ? DEFAULT_GST_PCT : gstValue) / 100;
  const pctValue = Number(cogs?.value);
  const pct = cogs && (cogs.valueType || cogs.value_type) === "percentage" && Number.isFinite(pctValue) ? pctValue / 100 : null;
  const unitCogs = new Map();
  for (const [id, entry] of Object.entries(productCogs || {})) {
    const value = Number(entry?.cogs);
    if (Number.isFinite(value) && value > 0) unitCogs.set(String(id), value);
  }
  return { costShare: pct === null ? null : pct / (1 + gst), cogsPct: pct === null ? null : round(pct * 100), unitCogs };
}

// Product cost for `units` sold for `sales`: the product's own unit cost
// when it has one, else the brand COGS share, else unknown (null).
function productCost(margin, productId, units, sales) {
  const unit = margin.unitCogs.get(String(productId));
  if (unit !== undefined && units !== null && units !== undefined) return unit * num(units);
  if (margin.costShare !== null) return num(sales) * margin.costShare;
  return null;
}

function marginSummary(margin, blended = null) {
  let grossMargin = null;
  let source = null;
  if (margin.costShare !== null) {
    grossMargin = 1 - margin.costShare;
    source = "cogs_pct";
  } else if (blended && blended.sales > 0) {
    grossMargin = 1 - blended.cost / blended.sales;
    source = "product_cogs";
  }
  return {
    source,
    cogsPct: margin.cogsPct,
    grossMargin: grossMargin === null ? null : round(grossMargin, 4),
    breakEvenRoas: grossMargin && grossMargin > 0 ? round(1 / grossMargin) : null,
  };
}

// --- Overview ---------------------------------------------------------------

function selectedChannels(ch) {
  return ch ? [ch] : CHANNELS;
}

function emptyDay(date) {
  return {
    date,
    spend: 0,
    metaSpend: 0,
    googleSpend: 0,
    platformValue: 0,
    utmSales: 0,
    orders: 0,
    clicks: 0,
    impressions: 0,
  };
}

async function getOverview({ conn, start, end, channel, margin: marginInput }) {
  assertRange(start, end);
  const ch = normalizeChannel(channel);
  const [prevStart, prevEnd] = previousRange(start, end);
  const base = { start, end, previousStart: prevStart, previousEnd: prevEnd, channel: ch || "all" };
  if (!conn) return { setup: false, ...base };

  const result = await orMissing(async () => {
    const [current, previous, trend, coverage] = await Promise.all([
      fetchChannelTotals(conn, start, end),
      fetchChannelTotals(conn, prevStart, prevEnd),
      select(
        conn,
        `SELECT DATE_FORMAT(date, '%Y-%m-%d') AS date, channel,
                COALESCE(SUM(spend), 0) AS spend,
                COALESCE(SUM(platform_purchase_value), 0) AS platform_purchase_value,
                COALESCE(SUM(utm_sales), 0) AS utm_sales,
                COALESCE(SUM(utm_orders), 0) AS utm_orders,
                COALESCE(SUM(clicks), 0) AS clicks,
                COALESCE(SUM(impressions), 0) AS impressions
         FROM \`${CAMPAIGN_TABLE}\`
         WHERE date >= ? AND date <= ?
         GROUP BY date, channel
         ORDER BY date`,
        [start, end],
      ),
      select(
        conn,
        `SELECT COUNT(DISTINCT date) AS days, DATE_FORMAT(MAX(date), '%Y-%m-%d') AS last_date
         FROM \`${CAMPAIGN_TABLE}\``,
        [],
      ),
    ]);
    return { current, previous, trend, coverage: coverage?.[0] || {} };
  }, null);

  if (!result) return { setup: false, ...base };

  const wanted = selectedChannels(ch);
  const channelRow = (rows, name) => rows.find((row) => row.channel === name) || sumRows([]);
  const channels = {};
  for (const name of CHANNELS) {
    const cur = shapeMetrics(channelRow(result.current, name));
    const prev = shapeMetrics(channelRow(result.previous, name));
    channels[name] = {
      ...cur,
      hasData: result.current.some((row) => row.channel === name),
      change: { spend: pctChange(cur.spend, prev.spend), roas: pctChange(cur.roas, prev.roas) },
    };
  }
  const inScope = (rows) => rows.filter((row) => wanted.includes(row.channel));
  const total = shapeMetrics(sumRows(inScope(result.current)));
  const prevTotal = shapeMetrics(sumRows(inScope(result.previous)));

  const trendByDate = new Map();
  for (const row of inScope(result.trend)) {
    const entry = trendByDate.get(row.date) || emptyDay(row.date);
    entry[`${row.channel}Spend`] = round(entry[`${row.channel}Spend`] + num(row.spend));
    entry.spend = round(entry.spend + num(row.spend));
    entry.platformValue = round(entry.platformValue + num(row.platform_purchase_value));
    entry.utmSales = round(entry.utmSales + num(row.utm_sales));
    entry.orders += num(row.utm_orders);
    entry.clicks += num(row.clicks);
    entry.impressions += num(row.impressions);
    trendByDate.set(row.date, entry);
  }

  const margin = marginFrom(marginInput);
  let blended = null;
  if (margin.costShare === null && margin.unitCogs.size > 0) {
    blended = await blendedProductCost(conn, start, end, ch, margin);
  }

  return {
    setup: true,
    ...base,
    total: {
      ...total,
      change: {
        spend: pctChange(total.spend, prevTotal.spend),
        roas: pctChange(total.roas, prevTotal.roas),
        shopifyRoas: pctChange(total.shopifyRoas, prevTotal.shopifyRoas),
        lpvRate: pctChange(total.lpvRate, prevTotal.lpvRate),
      },
    },
    previousTotal: prevTotal,
    channels,
    trend: [...trendByDate.values()],
    margin: marginSummary(margin, blended),
    coverage: {
      daysInRange: Math.max(0, ...inScope(result.current).map((row) => num(row.day_count))),
      syncedDays: num(result.coverage.days),
      lastSyncedDate: result.coverage.last_date || null,
    },
  };
}

// Cost and sales over the products that have their own unit cost, for a
// brand whose COGS is set per product rather than as a percentage.
async function blendedProductCost(conn, start, end, ch, margin) {
  let metrics;
  try {
    metrics = await loadProductMetrics(conn, start, end, ch);
  } catch (error) {
    if (isMissingTableError(error)) return null;
    throw error;
  }
  if (!metrics.hasUnits) return null;
  let cost = 0;
  let sales = 0;
  for (const entry of metrics.products.values()) {
    if (!margin.unitCogs.has(entry.productId) || !entry.sales) continue;
    cost += productCost(margin, entry.productId, entry.units, entry.sales);
    sales += entry.sales;
  }
  return { cost, sales };
}

// --- Campaigns --------------------------------------------------------------

function daysBetween(start, end) {
  return Math.round((parseDateUTC(end) - parseDateUTC(start)) / 86400000) + 1;
}

// Daily campaign rows -> { "<channel>:<id>": [{ spend, utmSales, platformValue }] }
// bucketed so a sparkline never has more than TREND_POINTS points. Buckets
// run backwards from `end` so the last point is always the latest days.
function bucketCampaignTrends(rows, start, end) {
  const days = daysBetween(start, end);
  const size = Math.max(1, Math.ceil(days / TREND_POINTS));
  const buckets = Math.ceil(days / size);
  const endTime = parseDateUTC(end).getTime();
  const out = new Map();
  for (const row of rows) {
    if (!row.date) continue;
    const back = Math.round((endTime - parseDateUTC(row.date).getTime()) / 86400000);
    if (back < 0 || back >= days) continue;
    const index = buckets - 1 - Math.floor(back / size);
    const key = `${row.channel}:${row.campaign_id}`;
    if (!out.has(key)) {
      out.set(
        key,
        Array.from({ length: buckets }, () => ({ spend: 0, utmSales: 0, platformValue: 0 })),
      );
    }
    const point = out.get(key)[index];
    point.spend += num(row.spend);
    point.utmSales += num(row.utm_sales);
    point.platformValue += num(row.platform_purchase_value);
  }
  for (const points of out.values()) {
    for (const point of points) {
      point.spend = round(point.spend);
      point.utmSales = round(point.utmSales);
      point.platformValue = round(point.platformValue);
    }
  }
  return out;
}

async function getCampaigns({ conn, start, end, channel, rules = [] }) {
  assertRange(start, end);
  const ch = normalizeChannel(channel);
  if (!conn) return { setup: false, campaigns: [] };
  const [prevStart, prevEnd] = previousRange(start, end);
  const filter = ch ? "AND channel = ?" : "";
  const args = (a, b) => (ch ? [a, b, ch] : [a, b]);

  const result = await orMissing(async () => {
    const [rows, previous, daily] = await Promise.all([
      select(
        conn,
        `SELECT channel, campaign_id,
                MAX(campaign_name) AS campaign_name,
                SUBSTRING_INDEX(GROUP_CONCAT(campaign_status ORDER BY date DESC SEPARATOR '|'), '|', 1) AS campaign_status,
                MAX(campaign_type) AS campaign_type,
                MAX(currency) AS currency,
                COUNT(DISTINCT CASE WHEN spend > 0 THEN date END) AS active_days,
                DATE_FORMAT(MIN(CASE WHEN spend > 0 THEN date END), '%Y-%m-%d') AS first_spend_date,
                DATE_FORMAT(MAX(CASE WHEN spend > 0 THEN date END), '%Y-%m-%d') AS last_spend_date,
                ${METRIC_SUMS}
         FROM \`${CAMPAIGN_TABLE}\`
         WHERE date >= ? AND date <= ? ${filter}
         GROUP BY channel, campaign_id
         ORDER BY spend DESC
         LIMIT ${MAX_CAMPAIGNS}`,
        args(start, end),
      ),
      select(
        conn,
        `SELECT channel, campaign_id,
                COALESCE(SUM(spend), 0) AS spend,
                COALESCE(SUM(utm_sales), 0) AS utm_sales,
                COALESCE(SUM(utm_orders), 0) AS utm_orders,
                COALESCE(SUM(platform_purchase_value), 0) AS platform_purchase_value
         FROM \`${CAMPAIGN_TABLE}\`
         WHERE date >= ? AND date <= ? ${filter}
         GROUP BY channel, campaign_id`,
        args(prevStart, prevEnd),
      ),
      select(
        conn,
        `SELECT channel, campaign_id, DATE_FORMAT(date, '%Y-%m-%d') AS date,
                COALESCE(SUM(spend), 0) AS spend,
                COALESCE(SUM(utm_sales), 0) AS utm_sales,
                COALESCE(SUM(platform_purchase_value), 0) AS platform_purchase_value
         FROM \`${CAMPAIGN_TABLE}\`
         WHERE date >= ? AND date <= ? ${filter}
         GROUP BY channel, campaign_id, date`,
        args(start, end),
      ),
    ]);
    return { rows, previous, daily };
  }, null);
  if (!result) return { setup: false, campaigns: [] };

  const prevByKey = new Map(result.previous.map((row) => [`${row.channel}:${row.campaign_id}`, row]));
  const trends = bucketCampaignTrends(result.daily, start, end);

  const campaigns = result.rows.map((row) => {
    const key = `${row.channel}:${row.campaign_id}`;
    const prev = prevByKey.get(key);
    const prevSpend = prev ? num(prev.spend) : 0;
    return {
      channel: row.channel,
      campaignId: row.campaign_id,
      campaignName: row.campaign_name || row.campaign_id,
      status: row.campaign_status || null,
      type: row.campaign_type || null,
      currency: row.currency || null,
      activeDays: num(row.active_days),
      firstSpendDate: row.first_spend_date || null,
      lastSpendDate: row.last_spend_date || null,
      ...shapeMetrics(row),
      previous: {
        spend: round(prevSpend),
        utmSales: prev ? round(num(prev.utm_sales)) : 0,
        utmOrders: prev ? num(prev.utm_orders) : 0,
        platformPurchaseValue: prev ? round(num(prev.platform_purchase_value)) : 0,
        roas: prevSpend > 0 ? round(num(prev.platform_purchase_value) / prevSpend) : null,
        shopifyRoas: prevSpend > 0 ? round(num(prev.utm_sales) / prevSpend) : null,
      },
      trend: trends.get(key) || [],
      alerts: breachesFor(rules, row),
    };
  });
  return { setup: true, start, end, previousStart: prevStart, previousEnd: prevEnd, channel: ch || "all", campaigns };
}

async function getCampaignAds({ conn, start, end, channel, campaignId }) {
  assertRange(start, end);
  const ch = normalizeChannel(channel);
  if (!ch) throw badRequest("channel is required");
  if (!campaignId) throw badRequest("campaign_id is required");
  if (!conn) return { ads: [] };

  const rows = await orMissing(
    () =>
      select(
        conn,
        `SELECT ad_id, MAX(ad_name) AS ad_name, MAX(adset_name) AS adset_name,
                MAX(landing_path) AS landing_path, MAX(product_id) AS product_id,
                ${METRIC_SUMS}
         FROM \`${AD_TABLE}\`
         WHERE date >= ? AND date <= ? AND channel = ? AND campaign_id = ?
         GROUP BY ad_id
         ORDER BY spend DESC
         LIMIT 500`,
        [start, end, ch, String(campaignId)],
      ),
    [],
  );
  return {
    ads: rows.map((row) => ({
      adId: row.ad_id,
      adName: row.ad_name || row.ad_id,
      adsetName: row.adset_name || null,
      landingPath: row.landing_path || null,
      productId: row.product_id ? String(row.product_id) : null,
      ...shapeMetrics(row),
    })),
  };
}

// --- Products ---------------------------------------------------------------

const CATALOG_TABLE = "ads_product_catalog";

async function fetchProductTitles(conn) {
  return orMissing(
    () =>
      select(
        conn,
        `SELECT product_id, MAX(product_title) AS title, MAX(landing_page_path) AS path
         FROM product_landing_page_map GROUP BY product_id`,
        [],
      ),
    [],
  );
}

// Title, image and type per product, from the catalog the pipeline keeps
// (Meta catalog image when the token can read the catalog, else Shopify's).
async function fetchCatalog(conn, productIds) {
  const ids = productIds.filter((id) => id && id !== String(UNATTRIBUTED_PRODUCT_ID));
  if (!ids.length) return [];
  return orMissing(
    () =>
      select(
        conn,
        `SELECT product_id, title, handle, product_type, image_url, image_source, price, product_url
         FROM \`${CATALOG_TABLE}\`
         WHERE product_id IN (?)`,
        [ids],
      ),
    [],
  );
}

// Product revenue each channel's traffic brought, from the pipeline's
// product_utm_daily (utm_source x product). Only used for brands whose
// ads_product_daily doesn't carry the per-product sales columns yet.
async function fetchProductRevenue(conn, start, end) {
  const sources = [...CHANNEL_UTM_SOURCES.meta, ...CHANNEL_UTM_SOURCES.google];
  const placeholders = sources.map(() => "?").join(", ");
  const metaPlaceholders = CHANNEL_UTM_SOURCES.meta.map(() => "?").join(", ");
  return orMissing(
    () =>
      select(
        conn,
        `SELECT product_id,
                SUM(CASE WHEN LOWER(utm_source) IN (${metaPlaceholders}) THEN sales ELSE 0 END)  AS meta_sales,
                SUM(CASE WHEN LOWER(utm_source) IN (${metaPlaceholders}) THEN orders ELSE 0 END) AS meta_orders,
                SUM(CASE WHEN LOWER(utm_source) NOT IN (${metaPlaceholders}) THEN sales ELSE 0 END)  AS google_sales,
                SUM(CASE WHEN LOWER(utm_source) NOT IN (${metaPlaceholders}) THEN orders ELSE 0 END) AS google_orders
         FROM product_utm_daily
         WHERE date >= ? AND date <= ? AND LOWER(utm_source) IN (${placeholders})
         GROUP BY product_id`,
        [
          ...CHANNEL_UTM_SOURCES.meta,
          ...CHANNEL_UTM_SOURCES.meta,
          ...CHANNEL_UTM_SOURCES.meta,
          ...CHANNEL_UTM_SOURCES.meta,
          start,
          end,
          ...sources,
        ],
      ),
    [],
  );
}

function ratio(numerator, denominator) {
  return denominator > 0 && numerator !== null && numerator !== undefined ? round(numerator / denominator) : null;
}

const PRODUCT_SPEND_SUMS = `
  COALESCE(SUM(spend), 0) AS spend,
  COALESCE(SUM(clicks), 0) AS clicks,
  COALESCE(SUM(impressions), 0) AS impressions,
  COALESCE(SUM(platform_purchase_value), 0) AS platform_purchase_value`;

// Raw SUMs (no COALESCE): all-NULL means the worker that wrote these days
// predates the sales columns, so the caller falls back to product_utm_daily.
const PRODUCT_SALES_SUMS = `
  SUM(utm_orders)        AS utm_orders,
  SUM(utm_units)         AS utm_units,
  SUM(utm_sales)         AS utm_sales,
  SUM(utm_customers)     AS utm_customers,
  SUM(utm_new_customers) AS utm_new_customers`;

async function fetchProductRows(conn, start, end, ch) {
  const tail = `FROM \`${PRODUCT_TABLE}\`
     WHERE date >= ? AND date <= ? ${ch ? "AND channel = ?" : ""}
     GROUP BY product_id, channel`;
  const args = ch ? [start, end, ch] : [start, end];
  try {
    const rows = await select(conn, `SELECT product_id, channel, ${PRODUCT_SPEND_SUMS}, ${PRODUCT_SALES_SUMS} ${tail}`, args);
    return { rows, hasSales: rows.some((row) => row.utm_sales !== null && row.utm_sales !== undefined) };
  } catch (error) {
    if (!isMissingColumnError(error)) throw error;
    return { rows: await select(conn, `SELECT product_id, channel, ${PRODUCT_SPEND_SUMS} ${tail}`, args), hasSales: false };
  }
}

function emptyProduct(id) {
  return {
    productId: id,
    metaSpend: 0,
    googleSpend: 0,
    platformValue: 0,
    clicks: 0,
    impressions: 0,
    metaSales: 0,
    googleSales: 0,
    sales: 0,
    orders: 0,
    units: null,
    customers: null,
    newCustomers: null,
  };
}

// Spend and Shopify sales per product for one range. Sales come from the
// per-product columns the worker writes (orders whose utm_source is that
// channel), else from product_utm_daily, which has no units or customers.
async function loadProductMetrics(conn, start, end, ch) {
  const { rows, hasSales } = await fetchProductRows(conn, start, end, ch);
  const products = new Map();
  const entryFor = (id) => {
    if (!products.has(id)) products.set(id, emptyProduct(id));
    return products.get(id);
  };
  for (const row of rows) {
    const entry = entryFor(String(row.product_id));
    entry[`${row.channel}Spend`] += num(row.spend);
    entry.platformValue += num(row.platform_purchase_value);
    entry.clicks += num(row.clicks);
    entry.impressions += num(row.impressions);
    if (hasSales) {
      entry[`${row.channel}Sales`] += num(row.utm_sales);
      entry.orders += num(row.utm_orders);
      entry.units = (entry.units || 0) + num(row.utm_units);
      entry.customers = (entry.customers || 0) + num(row.utm_customers);
      entry.newCustomers = (entry.newCustomers || 0) + num(row.utm_new_customers);
    }
  }
  if (!hasSales) {
    for (const rev of await fetchProductRevenue(conn, start, end)) {
      const id = String(rev.product_id);
      const meta = !ch || ch === "meta";
      const google = !ch || ch === "google";
      const sales = (meta ? num(rev.meta_sales) : 0) + (google ? num(rev.google_sales) : 0);
      if (!sales && !products.has(id)) continue;
      const entry = entryFor(id);
      if (meta) entry.metaSales += num(rev.meta_sales);
      if (google) entry.googleSales += num(rev.google_sales);
      entry.orders += (meta ? num(rev.meta_orders) : 0) + (google ? num(rev.google_orders) : 0);
    }
  }
  for (const entry of products.values()) {
    entry.spend = entry.metaSpend + entry.googleSpend;
    entry.sales = entry.metaSales + entry.googleSales;
  }
  return { products, hasSales, hasUnits: hasSales };
}

async function getProducts({ conn, start, end, channel, margin: marginInput }) {
  assertRange(start, end);
  const ch = normalizeChannel(channel);
  if (!conn) return { setup: false, products: [] };
  const [prevStart, prevEnd] = previousRange(start, end);

  const loaded = await orMissing(
    () => Promise.all([loadProductMetrics(conn, start, end, ch), loadProductMetrics(conn, prevStart, prevEnd, ch)]),
    null,
  );
  if (!loaded) return { setup: false, products: [] };
  const [current, previous] = loaded;

  const ids = [...current.products.keys()];
  const [titleRows, catalogRows] = await Promise.all([fetchProductTitles(conn), fetchCatalog(conn, ids)]);
  const titles = new Map(titleRows.map((row) => [String(row.product_id), row]));
  const catalog = new Map(catalogRows.map((row) => [String(row.product_id), row]));
  const margin = marginFrom(marginInput);

  const rows = [...current.products.values()].map((entry) => {
    const id = entry.productId;
    const unattributed = id === String(UNATTRIBUTED_PRODUCT_ID);
    const prev = previous.products.get(id);
    const info = catalog.get(id);
    const title = titles.get(id);
    const spend = round(entry.spend);
    const sales = unattributed ? null : round(entry.sales);
    const cost = unattributed ? null : productCost(margin, id, entry.units, entry.sales);
    const grossProfit = cost === null ? null : round(entry.sales - cost);
    const roas = unattributed ? null : ratio(entry.sales, entry.spend);
    const prevRoas = prev && !unattributed ? ratio(prev.sales, prev.spend) : null;
    return {
      productId: id,
      unattributed,
      title: unattributed ? "Not tied to one product" : info?.title || title?.title || `Product ${id}`,
      path: unattributed ? null : title?.path || (info?.handle ? `/products/${info.handle}` : null),
      imageUrl: unattributed ? null : info?.image_url || null,
      imageSource: unattributed ? null : info?.image_source || null,
      productType: unattributed ? null : info?.product_type || null,
      productUrl: unattributed ? null : info?.product_url || null,
      metaSpend: round(entry.metaSpend),
      googleSpend: round(entry.googleSpend),
      spend,
      platformValue: round(entry.platformValue),
      clicks: entry.clicks,
      metaSales: unattributed ? null : round(entry.metaSales),
      googleSales: unattributed ? null : round(entry.googleSales),
      sales,
      orders: unattributed ? null : entry.orders,
      units: unattributed ? null : entry.units,
      customers: unattributed ? null : entry.customers,
      newCustomers: unattributed ? null : entry.newCustomers,
      returningCustomers:
        unattributed || entry.customers === null ? null : Math.max(0, entry.customers - (entry.newCustomers || 0)),
      metaRoas: unattributed ? null : ratio(entry.metaSales, entry.metaSpend),
      googleRoas: unattributed ? null : ratio(entry.googleSales, entry.googleSpend),
      roas,
      productCost: cost === null ? null : round(cost),
      grossProfit,
      netProfit: grossProfit === null ? null : round(grossProfit - entry.spend),
      previous: prev
        ? { spend: round(prev.spend), sales: unattributed ? null : round(prev.sales), units: prev.units, roas: prevRoas }
        : null,
      change: {
        roas: pctChange(roas, prevRoas),
        units: prev && entry.units !== null ? pctChange(entry.units, prev.units) : null,
        sales: prev && !unattributed ? pctChange(entry.sales, prev.sales) : null,
      },
    };
  });
  rows.sort((a, b) => b.spend - a.spend || (b.sales || 0) - (a.sales || 0));

  const totalSpend = round(rows.reduce((acc, row) => acc + row.spend, 0));
  const attributedSpend = round(rows.filter((row) => !row.unattributed).reduce((acc, row) => acc + row.spend, 0));
  const named = rows.filter((row) => !row.unattributed);
  return {
    setup: true,
    start,
    end,
    previousStart: prevStart,
    previousEnd: prevEnd,
    channel: ch || "all",
    products: rows,
    hasProductSales: current.hasSales,
    margin: marginSummary(margin),
    totals: {
      spend: totalSpend,
      attributedSpend,
      attributedShare: totalSpend > 0 ? round((attributedSpend / totalSpend) * 100, 1) : null,
      withImage: named.filter((row) => row.imageUrl).length,
      products: named.length,
    },
  };
}

// --- Landing pages: LC -> LPV vs site speed ---------------------------------

// web_vitals_summary.url looks like https://<shop>/<shop>/products/x (the
// shop domain repeated as the first path segment), so drop a first segment
// that is a hostname before comparing with ads_ad_daily.landing_path.
function vitalsPath(url) {
  let path;
  try {
    path = new URL(String(url)).pathname;
  } catch {
    return null;
  }
  const parts = path.split("/").filter(Boolean);
  if (parts.length && parts[0].includes(".")) parts.shift();
  return `/${parts.join("/")}`.toLowerCase().replace(/\/+$/, "") || "/";
}

function lcpBucket(lcp) {
  if (lcp === null || lcp === undefined) return null;
  return LCP_BUCKETS.find((bucket) => lcp <= bucket.max)?.id || null;
}

async function fetchSiteSpeed(conn, start, end) {
  const rows = await orMissing(
    () =>
      select(
        conn,
        `SELECT url, AVG(lcp) AS lcp, AVG(fcp) AS fcp, AVG(performance) AS performance, COUNT(*) AS samples
         FROM web_vitals_summary
         WHERE date >= ? AND date <= ? AND lcp IS NOT NULL
         GROUP BY url`,
        [start, end],
      ),
    [],
  );
  const byPath = new Map();
  for (const row of rows) {
    const path = vitalsPath(row.url);
    if (!path) continue;
    const prev = byPath.get(path);
    const samples = num(row.samples);
    if (!prev) {
      byPath.set(path, { lcp: num(row.lcp), fcp: num(row.fcp), performance: num(row.performance), samples });
      continue;
    }
    // Same path under two URLs: sample-weighted average.
    const total = prev.samples + samples;
    for (const key of ["lcp", "fcp", "performance"]) {
      prev[key] = (prev[key] * prev.samples + num(row[key]) * samples) / total;
    }
    prev.samples = total;
  }
  return byPath;
}

async function getLandingPages({ conn, start, end }) {
  assertRange(start, end);
  if (!conn) return { setup: false, pages: [], speedBuckets: [] };

  const rows = await orMissing(
    () =>
      select(
        conn,
        `SELECT COALESCE(landing_path, '') AS landing_path,
                COUNT(DISTINCT ad_id) AS ads,
                COALESCE(SUM(spend), 0) AS spend,
                COALESCE(SUM(clicks), 0) AS clicks,
                COALESCE(SUM(link_clicks), 0) AS link_clicks,
                COALESCE(SUM(landing_page_views), 0) AS landing_page_views,
                COALESCE(SUM(platform_purchase_value), 0) AS platform_purchase_value
         FROM \`${AD_TABLE}\`
         WHERE date >= ? AND date <= ? AND channel = 'meta'
         GROUP BY COALESCE(landing_path, '')
         ORDER BY link_clicks DESC
         LIMIT 300`,
        [start, end],
      ),
    null,
  );
  if (!rows) return { setup: false, pages: [], speedBuckets: [] };

  const speed = await fetchSiteSpeed(conn, start, end);
  const pages = rows.map((row) => {
    const path = row.landing_path || null;
    const vitals = path ? speed.get(path) : null;
    const lcp = vitals ? round(vitals.lcp) : null;
    return {
      landingPath: path,
      ads: num(row.ads),
      spend: round(num(row.spend)),
      linkClicks: num(row.link_clicks),
      landingPageViews: num(row.landing_page_views),
      lpvRate: round(metricValue("lpv_rate", row)),
      lostClicks: Math.max(0, num(row.link_clicks) - num(row.landing_page_views)),
      roas: round(metricValue("roas", row)),
      lcp,
      fcp: vitals ? round(vitals.fcp) : null,
      performance: vitals ? Math.round(vitals.performance) : null,
      speedBucket: lcpBucket(lcp),
    };
  });

  // LC -> LPV rate per LCP band: the "is slowness costing us clicks" view.
  const speedBuckets = LCP_BUCKETS.map((bucket) => {
    const inBucket = pages.filter((page) => page.speedBucket === bucket.id);
    const linkClicks = inBucket.reduce((acc, page) => acc + page.linkClicks, 0);
    const lpv = inBucket.reduce((acc, page) => acc + page.landingPageViews, 0);
    return {
      id: bucket.id,
      label: bucket.label,
      pages: inBucket.length,
      linkClicks,
      landingPageViews: lpv,
      lpvRate: linkClicks > 0 ? round((lpv / linkClicks) * 100) : null,
    };
  });
  const unmeasured = pages.filter((page) => page.speedBucket === null);

  return {
    setup: true,
    start,
    end,
    pages,
    speedBuckets,
    unmeasuredPages: unmeasured.length,
  };
}

module.exports = {
  marginFrom,
  productCost,
  marginSummary,
  bucketCampaignTrends,
  getOverview,
  getCampaigns,
  getCampaignAds,
  getProducts,
  getLandingPages,
  vitalsPath,
  previousRange,
  CAMPAIGN_TABLE,
  AD_TABLE,
  PRODUCT_TABLE,
  CATALOG_TABLE,
};

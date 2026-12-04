// Pure view-model helpers for the Ads page: verdicts, channel groups,
// product signals and period deltas. No React, no formatting of currency
// (the page passes its brand currency formatter in) so this is unit tested
// with node:test (adsModel.node.test.js).

export const ROAS_SOURCES = {
  shopify: { id: "shopify", label: "Shopify" },
  platform: { id: "platform", label: "Ad platforms" },
};

// Campaign statuses the platforms report for something no longer delivering.
const STOPPED_STATUSES = new Set(["PAUSED", "ARCHIVED", "DELETED", "REMOVED", "ENDED", "CAMPAIGN_PAUSED", "ADSET_PAUSED"]);

export const VERDICTS = {
  scale: { label: "Scale", tone: "good", hint: "Returning well above break-even. Room for more budget." },
  keep: { label: "Keep", tone: "info", hint: "Profitable. Hold budget steady." },
  watch: { label: "Watch", tone: "warn", hint: "Only just above break-even." },
  cut: { label: "Cut", tone: "bad", hint: "Below break-even. Losing money after product costs." },
  bleeding: { label: "Bleeding", tone: "bad", hint: "Ad spend is more than the margin on its sales." },
  paused: { label: "Paused", tone: "neutral", hint: "No spend at the end of this range." },
  organic: { label: "No direct spend", tone: "neutral", hint: "Bought by ad visitors, but no ad spend was placed on it." },
};

// Labels for the campaign_type the worker stores: Meta's objective,
// Google's advertisingChannelType.
const TYPE_LABELS = {
  OUTCOME_SALES: "Sales",
  CONVERSIONS: "Sales",
  PRODUCT_CATALOG_SALES: "Catalogue sales",
  OUTCOME_TRAFFIC: "Traffic",
  LINK_CLICKS: "Traffic",
  OUTCOME_AWARENESS: "Awareness",
  REACH: "Awareness",
  BRAND_AWARENESS: "Awareness",
  OUTCOME_ENGAGEMENT: "Engagement",
  POST_ENGAGEMENT: "Engagement",
  VIDEO_VIEWS: "Video views",
  OUTCOME_LEADS: "Leads",
  LEAD_GENERATION: "Leads",
  MESSAGES: "Messages",
  OUTCOME_APP_PROMOTION: "App promotion",
  SEARCH: "Search",
  SHOPPING: "Shopping",
  PERFORMANCE_MAX: "Performance Max",
  DEMAND_GEN: "Demand Gen",
  DISCOVERY: "Demand Gen",
  DISPLAY: "Display",
  VIDEO: "YouTube",
  SMART: "Smart",
  LOCAL: "Local",
  MULTI_CHANNEL: "App",
};

export const PLATFORM_LABELS = { meta: "Meta", google: "Google" };

function finite(value) {
  return value !== null && value !== undefined && Number.isFinite(Number(value));
}

export function typeLabel(type) {
  if (!type) return "Other";
  const key = String(type).toUpperCase();
  if (TYPE_LABELS[key]) return TYPE_LABELS[key];
  const words = key.replace(/^OUTCOME_/, "").toLowerCase().split("_").filter(Boolean);
  if (!words.length) return "Other";
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function ratio(numerator, denominator) {
  return finite(numerator) && finite(denominator) && Number(denominator) > 0 ? Number(numerator) / Number(denominator) : null;
}

// Relative change, as a fraction. null when there is nothing to compare with.
export function change(current, previous) {
  if (!finite(current) || !finite(previous) || Number(previous) === 0) return null;
  return (Number(current) - Number(previous)) / Math.abs(Number(previous));
}

// { text: "↑ 12%", tone } for a fractional change. `prefer` is +1 when
// higher is better, -1 when lower is better, 0 when neither.
export function deltaOf(fraction, prefer = 1) {
  if (!finite(fraction)) return null;
  const value = Number(fraction);
  const abs = Math.abs(value);
  const pct = abs * 100;
  const text = `${value >= 0 ? "↑" : "↓"} ${pct < 10 ? pct.toFixed(1) : Math.round(pct)}%`;
  let tone = "flat";
  if (abs >= 0.005 && prefer) tone = value >= 0 === prefer > 0 ? "good" : "bad";
  return { text, tone };
}

// Every ROAS judgement on the page compares against this. With COGS set in
// the P&L it is the break-even ROAS; without it the page falls back to the
// blended ROAS of what's on screen, and says so.
export function roasReference(breakEvenRoas, blendedRoas) {
  if (finite(breakEvenRoas) && Number(breakEvenRoas) > 0) {
    return { value: Number(breakEvenRoas), kind: "break_even" };
  }
  if (finite(blendedRoas) && Number(blendedRoas) > 0) {
    return { value: Number(blendedRoas), kind: "average" };
  }
  return null;
}

export function campaignRoas(campaign, source) {
  return source === "platform" ? campaign.roas : campaign.shopifyRoas;
}

export function campaignSales(campaign, source) {
  return source === "platform" ? campaign.platformPurchaseValue : campaign.utmSales;
}

// Thresholds relative to the reference: against break-even the design's
// cut < 1x, watch < 1.3x, scale >= 2.3x; against the blended average the
// bands are wider because "average" is not a loss line.
function roasBand(roas, reference) {
  if (!reference || !finite(roas)) return "keep";
  const r = Number(roas) / reference.value;
  if (reference.kind === "break_even") {
    if (r < 1) return "cut";
    if (r < 1.3) return "watch";
    if (r >= 2.3) return "scale";
    return "keep";
  }
  if (r < 0.5) return "cut";
  if (r < 0.8) return "watch";
  if (r >= 1.5) return "scale";
  return "keep";
}

export function isStopped(campaign, end) {
  if (STOPPED_STATUSES.has(String(campaign.status || "").toUpperCase())) return true;
  if (!campaign.spend) return true;
  // Spent earlier in the range but nothing in its last two days.
  if (campaign.lastSpendDate && end) {
    const last = Date.parse(`${campaign.lastSpendDate}T00:00:00Z`);
    const stop = Date.parse(`${end}T00:00:00Z`);
    if (Number.isFinite(last) && Number.isFinite(stop) && stop - last > 86400000) return true;
  }
  return false;
}

export function campaignVerdict(campaign, { source, reference, end }) {
  if (isStopped(campaign, end)) return "paused";
  return roasBand(campaignRoas(campaign, source), reference);
}

export function campaignStatusLabel(campaign, { start, end }) {
  if (isStopped(campaign, end)) {
    const status = String(campaign.status || "").toUpperCase();
    if (status === "DELETED" || status === "REMOVED" || status === "ARCHIVED") return "Ended";
    return "Paused";
  }
  if (campaign.firstSpendDate && start && campaign.firstSpendDate > start) return `Started ${shortDate(campaign.firstSpendDate)}`;
  return "Active";
}

export function productVerdict(product, reference) {
  if (product.unattributed) return null;
  if (!product.spend) return "organic";
  if (finite(product.netProfit) && Number(product.netProfit) < 0) return "bleeding";
  const band = roasBand(product.roas, reference);
  return band === "cut" ? "bleeding" : band;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function shortDate(iso) {
  const [y, m, d] = String(iso).split("-").map(Number);
  if (!y || !m || !d) return String(iso || "");
  return `${d} ${MONTHS[m - 1]}`;
}

export function weekdayDate(iso) {
  const [y, m, d] = String(iso).split("-").map(Number);
  if (!y || !m || !d) return String(iso || "");
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}, ${d} ${MONTHS[m - 1]}`;
}

export function rangeLabel(start, end) {
  if (!start || !end) return "";
  const [sy, sm] = start.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  const tail = `${ed} ${MONTHS[em - 1]} ${ey}`;
  if (start === end) return tail;
  if (sy === ey && sm === em) return `${Number(start.split("-")[2])} – ${tail}`;
  if (sy === ey) return `${shortDate(start)} – ${tail}`;
  return `${shortDate(start)} ${sy} – ${tail}`;
}

// Campaigns grouped into "channels" (platform x campaign type), each with
// its share of spend against its share of sales.
export function channelMix(campaigns, source) {
  const groups = new Map();
  for (const campaign of campaigns || []) {
    const label = typeLabel(campaign.type);
    const key = `${campaign.channel}:${label}`;
    if (!groups.has(key)) {
      groups.set(key, { key, platform: campaign.channel, label, spend: 0, sales: 0, prevSales: 0, campaigns: 0 });
    }
    const group = groups.get(key);
    group.spend += Number(campaign.spend) || 0;
    group.sales += Number(campaignSales(campaign, source)) || 0;
    const prev = campaign.previous || {};
    group.prevSales += Number(source === "platform" ? prev.platformPurchaseValue : prev.utmSales) || 0;
    if (campaign.spend > 0) group.campaigns += 1;
  }
  const list = [...groups.values()].filter((group) => group.spend > 0);
  const totalSpend = list.reduce((acc, group) => acc + group.spend, 0);
  const totalSales = list.reduce((acc, group) => acc + group.sales, 0);
  return list
    .map((group) => ({
      ...group,
      spendShare: totalSpend > 0 ? group.spend / totalSpend : 0,
      salesShare: totalSales > 0 ? group.sales / totalSales : 0,
      roas: ratio(group.sales, group.spend),
      salesChange: group.sales - group.prevSales,
    }))
    .sort((a, b) => b.spend - a.spend);
}

// The headline product cards. Each pick needs real signal behind it, so a
// card is left out rather than shown with a weak or duplicate pick.
// `change` values are fractions (0.25 = +25%).
export function productSignals(products, reference) {
  const named = (products || []).filter((p) => !p.unattributed);
  const withSpend = named.filter((p) => p.spend > 0);
  const best = (list, score) =>
    list.reduce((top, item) => {
      const value = score(item);
      if (!finite(value)) return top;
      return !top || value > top.value ? { item, value } : top;
    }, null)?.item || null;

  const signals = [];
  const leader = best(named, (p) => p.sales);
  if (leader && leader.sales > 0) signals.push({ kind: "leader", product: leader });

  // Best ROAS among products with meaningful spend (at least 2% of product spend).
  const productSpend = withSpend.reduce((acc, p) => acc + p.spend, 0);
  const star = best(
    withSpend.filter((p) => p.spend >= productSpend * 0.02 && (p.orders || 0) >= 2),
    (p) => p.roas,
  );
  if (star && star !== leader) signals.push({ kind: "star", product: star });

  const profit = best(named, (p) => p.netProfit);
  if (profit && profit.netProfit > 0 && profit !== leader) signals.push({ kind: "profit", product: profit });

  const bleeder = best(withSpend, (p) => (finite(p.netProfit) ? -p.netProfit : null));
  if (bleeder && bleeder.netProfit < 0) {
    signals.push({ kind: "bleeder", product: bleeder });
  } else if (reference) {
    const worst = best(
      withSpend.filter((p) => finite(p.roas) && p.roas < reference.value),
      (p) => p.spend,
    );
    if (worst) signals.push({ kind: "bleeder", product: worst });
  }

  const rising = best(
    named.filter((p) => (p.units || 0) >= 5 && p.previous && (p.previous.units || 0) > 0),
    (p) => p.change?.units,
  );
  if (rising && rising.change.units > 0.1) signals.push({ kind: "rising", product: rising });

  return signals;
}

// Bucket daily trend rows so long ranges stay readable: one bar per day up
// to 45 days, else per 3 days, else per week.
export function bucketTrend(rows) {
  const list = rows || [];
  const size = list.length <= 45 ? 1 : list.length <= 120 ? 3 : 7;
  if (size === 1) return list.map((row) => ({ ...row, label: row.date, endDate: row.date }));
  const out = [];
  for (let end = list.length; end > 0; end -= size) {
    const slice = list.slice(Math.max(0, end - size), end);
    const sum = (key) => slice.reduce((acc, row) => acc + (Number(row[key]) || 0), 0);
    out.unshift({
      date: slice[0].date,
      endDate: slice[slice.length - 1].date,
      label: slice[0].date,
      spend: sum("spend"),
      metaSpend: sum("metaSpend"),
      googleSpend: sum("googleSpend"),
      utmSales: sum("utmSales"),
      platformValue: sum("platformValue"),
      orders: sum("orders"),
      clicks: sum("clicks"),
      impressions: sum("impressions"),
    });
  }
  return out;
}

// Per-day KPI series for the sparklines.
export function kpiSeries(rows) {
  const list = bucketTrend(rows);
  return {
    orders: list.map((row) => row.orders),
    cpo: list.map((row) => ratio(row.spend, row.orders)),
    ctr: list.map((row) => ratio(row.clicks, row.impressions)),
    cpm: list.map((row) => {
      const value = ratio(row.spend, row.impressions);
      return value === null ? null : value * 1000;
    }),
  };
}

// The hero's profit split: product cost, ad spend, what's left.
export function profitSplit(sales, spend, grossMargin) {
  if (!finite(grossMargin) || !finite(sales)) return null;
  const s = Number(sales);
  const ad = Number(spend) || 0;
  const cost = s * (1 - Number(grossMargin));
  const profit = s - cost - ad;
  return { sales: s, cost, spend: ad, profit, keepPer100: s > 0 ? (profit / s) * 100 : null };
}

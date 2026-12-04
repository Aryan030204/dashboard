import test from "node:test";
import assert from "node:assert/strict";
import {
  bucketTrend,
  campaignStatusLabel,
  campaignVerdict,
  change,
  channelMix,
  deltaOf,
  productSignals,
  productVerdict,
  profitSplit,
  rangeLabel,
  roasReference,
  typeLabel,
} from "./adsModel.js";

const BE = roasReference(2, 3);

test("the ROAS reference is break-even when COGS is set, else the blended average", () => {
  assert.deepEqual(roasReference(1.92, 3), { value: 1.92, kind: "break_even" });
  assert.deepEqual(roasReference(null, 3), { value: 3, kind: "average" });
  assert.equal(roasReference(null, null), null);
});

test("campaign verdicts follow the design's bands against break-even", () => {
  const base = { status: "ACTIVE", spend: 100, lastSpendDate: "2026-12-02" };
  const opts = { source: "shopify", reference: BE, end: "2026-12-02" };
  assert.equal(campaignVerdict({ ...base, shopifyRoas: 1.5 }, opts), "cut");
  assert.equal(campaignVerdict({ ...base, shopifyRoas: 2.4 }, opts), "watch");
  assert.equal(campaignVerdict({ ...base, shopifyRoas: 3 }, opts), "keep");
  assert.equal(campaignVerdict({ ...base, shopifyRoas: 5 }, opts), "scale");
  // The platform toggle judges the platform ROAS instead.
  assert.equal(campaignVerdict({ ...base, shopifyRoas: 1, roas: 5 }, { ...opts, source: "platform" }), "scale");
});

test("a campaign with no spend at the end of the range is paused, an archived one ended", () => {
  const opts = { source: "shopify", reference: BE, end: "2026-12-02" };
  assert.equal(campaignVerdict({ status: "ACTIVE", spend: 100, shopifyRoas: 9, lastSpendDate: "2026-11-25" }, opts), "paused");
  assert.equal(campaignVerdict({ status: "PAUSED", spend: 100, shopifyRoas: 9, lastSpendDate: "2026-12-02" }, opts), "paused");
  assert.equal(campaignStatusLabel({ status: "ARCHIVED", spend: 5 }, { start: "2026-11-26", end: "2026-12-02" }), "Ended");
  assert.equal(
    campaignStatusLabel({ status: "ACTIVE", spend: 5, firstSpendDate: "2026-11-29", lastSpendDate: "2026-12-02" }, { start: "2026-11-26", end: "2026-12-02" }),
    "Started 29 Nov",
  );
});

test("products losing money after product cost are bleeding; no spend is its own call", () => {
  assert.equal(productVerdict({ spend: 100, roas: 5, netProfit: -10 }, BE), "bleeding");
  assert.equal(productVerdict({ spend: 100, roas: 1.2, netProfit: null }, BE), "bleeding");
  assert.equal(productVerdict({ spend: 0, roas: null, sales: 500 }, BE), "organic");
  assert.equal(productVerdict({ unattributed: true, spend: 100 }, BE), null);
});

test("deltas carry direction and whether the move is good", () => {
  assert.deepEqual(deltaOf(change(120, 100), 1), { text: "↑ 20%", tone: "good" });
  assert.deepEqual(deltaOf(change(120, 100), -1), { text: "↑ 20%", tone: "bad" });
  assert.deepEqual(deltaOf(change(99.8, 100), 1), { text: "↓ 0.2%", tone: "flat" });
  assert.equal(deltaOf(change(5, 0), 1), null);
});

test("channel mix groups campaigns by platform and type, with spend and sales shares", () => {
  const mix = channelMix(
    [
      { channel: "meta", type: "OUTCOME_SALES", spend: 300, utmSales: 900, previous: { utmSales: 600 } },
      { channel: "meta", type: "OUTCOME_SALES", spend: 100, utmSales: 100, previous: { utmSales: 0 } },
      { channel: "google", type: "PERFORMANCE_MAX", spend: 100, utmSales: 0, previous: { utmSales: 50 } },
      { channel: "google", type: "SEARCH", spend: 0, utmSales: 0 },
    ],
    "shopify",
  );
  assert.equal(mix.length, 2);
  assert.deepEqual(
    mix.map((g) => [g.label, g.campaigns, g.spendShare, g.salesShare, g.roas, g.salesChange]),
    [
      ["Sales", 2, 0.8, 1, 2.5, 400],
      ["Performance Max", 1, 0.2, 0, 0, -50],
    ],
  );
  assert.equal(typeLabel("OUTCOME_APP_PROMOTION"), "App promotion");
  assert.equal(typeLabel("SOMETHING_NEW"), "Something new");
  assert.equal(typeLabel(null), "Other");
});

test("product signals skip picks without real signal behind them", () => {
  const products = [
    { productId: "1", title: "A", spend: 1000, sales: 5000, roas: 5, orders: 20, netProfit: 1500, units: 30, previous: { units: 10 }, change: { units: 2 } },
    { productId: "2", title: "B", spend: 500, sales: 400, roas: 0.8, orders: 2, netProfit: -300, units: 2, previous: null, change: {} },
    { productId: "3", title: "C", spend: 100, sales: 900, roas: 9, orders: 3, netProfit: 450, units: 3, previous: { units: 3 }, change: { units: 0 } },
    { productId: "0", unattributed: true, spend: 900 },
  ];
  const kinds = Object.fromEntries(productSignals(products, BE).map((s) => [s.kind, s.product.productId]));
  assert.deepEqual(kinds, { leader: "1", star: "3", bleeder: "2", rising: "1" });
});

test("long trends are bucketed so the latest days stay a full bucket", () => {
  const rows = Array.from({ length: 50 }, (_, i) => ({ date: `d${String(i).padStart(2, "0")}`, spend: 1, utmSales: 2, orders: 1 }));
  const out = bucketTrend(rows);
  assert.equal(out.length, 17);
  assert.equal(out.at(-1).spend, 3);
  assert.equal(out.at(-1).endDate, "d49");
  assert.equal(out[0].spend, 2);
  assert.equal(bucketTrend(rows.slice(0, 7)).length, 7);
});

test("profit split: product cost from the margin, then ad spend", () => {
  assert.deepEqual(profitSplit(1000, 300, 0.6), { sales: 1000, cost: 400, spend: 300, profit: 300, keepPer100: 30 });
  assert.equal(profitSplit(1000, 300, null), null);
});

test("range labels read like the design", () => {
  assert.equal(rangeLabel("2026-11-26", "2026-12-02"), "26 Nov – 2 Dec 2026");
  assert.equal(rangeLabel("2026-12-01", "2026-12-02"), "1 – 2 Dec 2026");
  assert.equal(rangeLabel("2025-12-20", "2026-01-02"), "20 Dec 2025 – 2 Jan 2026");
});

import { Skeleton } from "@mui/material";
import { Segmented } from "../../../components/datum/index.js";
import { BadgeCheck, Info, Megaphone } from "lucide-react";
import { Card, DeltaChip, Sparkline } from "./AdsBits.jsx";
import { change, deltaOf, kpiSeries, profitSplit, ratio } from "../adsModel.js";

function pct(value, digits = 0) {
  return value === null || value === undefined ? "–" : `${(value * 100).toFixed(digits)}%`;
}

function x2(value) {
  return value === null || value === undefined ? "–" : `${value.toFixed(2)}×`;
}

function RoasHero({ total, previous, source, onSourceChange, reference, who, money, unit }) {
  const platform = source === "platform";
  const shopRoas = ratio(total.utmSales, total.spend);
  const platRoas = ratio(total.platformPurchaseValue, total.spend);
  const roas = platform ? platRoas : shopRoas;
  const prevRoas = platform
    ? ratio(previous?.platformPurchaseValue, previous?.spend)
    : ratio(previous?.utmSales, previous?.spend);
  const sales = platform ? total.platformPurchaseValue : total.utmSales;
  const prevSales = platform ? previous?.platformPurchaseValue : previous?.utmSales;
  const maxBar = Math.max(sales || 0, total.spend || 0, 1);
  const over = shopRoas && platRoas ? platRoas / shopRoas - 1 : null;

  let sentence = "No ad spend in this range.";
  if (total.spend > 0 && roas !== null) {
    const per = `${unit}${roas.toFixed(2)}`;
    if (platform) {
      sentence = `${who} report ${per} in sales for every ${unit}1 spent.`;
      if (shopRoas !== null && over !== null) {
        sentence +=
          over >= 0
            ? ` Shopify can match ${unit}${shopRoas.toFixed(2)} of it to orders carrying their UTMs, so the platform figure is ${Math.round(over * 100)}% higher.`
            : ` Shopify matched ${unit}${shopRoas.toFixed(2)}, more than the platforms claim.`;
      }
    } else if (reference?.kind === "break_even") {
      sentence =
        roas >= reference.value
          ? `Every ${unit}1 spent on ads brought back ${per} in Shopify sales, ${Math.round((roas / reference.value - 1) * 100)}% above your break-even ROAS of ${x2(reference.value)}.`
          : `Every ${unit}1 spent on ads brought back ${per} in Shopify sales. That is below your break-even ROAS of ${x2(reference.value)}, so these ads lose money after product costs.`;
    } else {
      sentence = `Every ${unit}1 spent on ads brought back ${per} in Shopify sales from orders carrying ${who}'s UTMs.`;
    }
  }

  return (
    <Card aria-labelledby="ads-roas-title">
      <div className="ads-card-head">
        <div className="ads-head-inline">
          <h2 className="ads-h2" id="ads-roas-title">
            Return on ad spend
          </h2>
          <span className={`ads-pill ${platform ? "warn" : "good"}`}>
            {platform ? <Megaphone size={14} aria-hidden="true" /> : <BadgeCheck size={14} aria-hidden="true" />}
            {platform ? "Reported by ad platforms" : "Matched to Shopify orders"}
          </span>
        </div>
        <Segmented
          ariaLabel="ROAS source"
          value={source}
          onChange={onSourceChange}
          options={[
            { value: "shopify", label: "Shopify" },
            { value: "platform", label: "Ad platforms" },
          ]}
        />
      </div>
      <div className="ads-hero-body">
        <div>
          <div className="ads-hero-num">
            {roas === null ? "–" : roas.toFixed(2)}
            <small>×</small>
          </div>
          <div className="ads-hero-delta">
            <DeltaChip delta={deltaOf(change(roas, prevRoas), 1)} />
            <span>vs previous period</span>
          </div>
          <p className="ads-hero-sentence">{sentence}</p>
        </div>
        <div className="ads-bars">
          <div>
            <div className="ads-barhead">
              <span>Ad spend</span>
              <span>
                <b>{money(total.spend)}</b>
                <DeltaChip size="xs" delta={deltaOf(change(total.spend, previous?.spend), 0)} />
              </span>
            </div>
            <div className="ads-track">
              <div className="ads-fill spend" style={{ width: `${((total.spend || 0) / maxBar) * 100}%` }} />
            </div>
          </div>
          <div>
            <div className="ads-barhead">
              <span>{platform ? `Sales claimed by ${who}` : "Sales from ads"}</span>
              <span>
                <b>{money(sales)}</b>
                <DeltaChip size="xs" delta={deltaOf(change(sales, prevSales), 1)} />
              </span>
            </div>
            <div className="ads-track">
              <div className="ads-fill sales" style={{ width: `${((sales || 0) / maxBar) * 100}%` }} />
            </div>
          </div>
          {over !== null ? (
            <div className="ads-gap">
              <Info size={14} aria-hidden="true" />
              <span>
                Platforms report {Math.abs(Math.round(over * 100))}% {over >= 0 ? "more" : "less"} than Shopify matched
              </span>
            </div>
          ) : null}
        </div>
      </div>
    </Card>
  );
}

function ProfitCard({ total, previous, margin, money }) {
  const split = profitSplit(total.utmSales, total.spend, margin?.grossMargin);
  if (!split) {
    return (
      <Card aria-labelledby="ads-profit-title">
        <h2 className="ads-h2" id="ads-profit-title">
          Profit after ad spend
        </h2>
        <p className="ads-sub">
          Add your COGS on the P&amp;L page (as a percentage, or per product) to see what your ads earn after product
          costs, plus a break-even ROAS for every campaign and product below.
        </p>
        <div className="ads-legend-grid">
          <span className="ads-sw sales" />
          <span>Sales from ads</span>
          <b>{money(total.utmSales)}</b>
          <span className="ads-sw spend" />
          <span>Ad spend</span>
          <b>{money(total.spend)}</b>
        </div>
      </Card>
    );
  }
  const prevSplit = previous ? profitSplit(previous.utmSales, previous.spend, margin.grossMargin) : null;
  const loss = split.profit < 0;
  const whole = loss ? split.cost + split.spend : split.sales;
  const share = (value) => (whole > 0 ? (Math.max(0, value) / whole) * 100 : 0);
  const segments = [
    { cls: "cost", value: share(split.cost) },
    { cls: "spend", value: share(split.spend) },
    ...(loss ? [] : [{ cls: "profit", value: share(split.profit) }]),
  ];
  let delta = null;
  if (prevSplit) {
    delta =
      prevSplit.profit > 0
        ? deltaOf(change(split.profit, prevSplit.profit), 1)
        : {
            text: `${split.profit >= prevSplit.profit ? "↑" : "↓"} ${money(Math.abs(split.profit - prevSplit.profit))}`,
            tone: split.profit >= prevSplit.profit ? "good" : "bad",
          };
  }
  const marginPct = Math.round(margin.grossMargin * 100);
  return (
    <Card aria-labelledby="ads-profit-title">
      <div className="ads-card-head">
        <h2 className="ads-h2" id="ads-profit-title">
          {loss ? "Loss after ad spend" : "Profit after ad spend"}
        </h2>
        <DeltaChip delta={delta} />
      </div>
      <div>
        <div className={`ads-profit-val${loss ? " loss" : ""}`}>{money(Math.abs(split.profit))}</div>
        <p className="ads-sub">
          From {money(split.sales)} of sales from ads at a {marginPct}% margin after product cost
          {margin.source === "product_cogs" ? " (from your per-product COGS)" : ""}
        </p>
      </div>
      <div className="ads-segbar" aria-hidden="true">
        {segments.map((seg) => (
          <div key={seg.cls} className={`ads-sg ${seg.cls}`} style={{ flexBasis: `${seg.value}%` }}>
            {seg.value >= 14 ? `${Math.round(seg.value)}%` : ""}
          </div>
        ))}
      </div>
      <div className="ads-legend-grid">
        <span className="ads-sw cost" />
        <span>Product cost</span>
        <b>{money(split.cost)}</b>
        <span className="ads-sw spend" />
        <span>Ad spend</span>
        <b>{money(split.spend)}</b>
        <span className="ads-sw profit" />
        <span>Profit</span>
        <b>{money(Math.max(split.profit, 0))}</b>
      </div>
      <p className="ads-note">
        {loss
          ? `Ad spend is ${money(-split.profit)} more than the margin on these sales.`
          : `You keep ${money(split.keepPer100)} of every ${money(100)} your ads sell.`}
      </p>
    </Card>
  );
}

function Kpi({ label, value, delta, sub, series, seriesLabel }) {
  return (
    <Card className="ads-kpi">
      <div className="ads-kpi-top">
        <h3 className="ads-kpi-label">{label}</h3>
        <DeltaChip delta={delta} />
      </div>
      <div className="ads-kpi-val">{value}</div>
      <Sparkline values={series} label={seriesLabel} />
      <p className="ads-kpi-sub">{sub}</p>
    </Card>
  );
}

function Kpis({ overview, channel, money, formatAmount }) {
  const total = overview.total;
  const prev = overview.previousTotal || {};
  const series = kpiSeries(overview.trend);
  const cpo = ratio(total.spend, total.utmOrders);
  const prevCpo = ratio(prev.spend, prev.utmOrders);
  const ctr = ratio(total.clicks, total.impressions);
  const prevCtr = ratio(prev.clicks, prev.impressions);
  const cpm = total.impressions > 0 ? (total.spend / total.impressions) * 1000 : null;
  const prevCpm = prev.impressions > 0 ? (prev.spend / prev.impressions) * 1000 : null;
  const aov = ratio(total.utmSales, total.utmOrders);
  const meta = overview.channels?.meta;
  const google = overview.channels?.google;
  let cpmSub = `${Math.round(total.impressions || 0).toLocaleString("en-IN")} impressions`;
  if (channel === "all" && meta?.cpm && google?.cpm) {
    cpmSub = `Meta ${formatAmount(meta.cpm)}, Google ${formatAmount(google.cpm)}`;
  }
  return (
    <section className="ads-kpis" aria-label="Key ad metrics">
      <Kpi
        label="Orders from ads"
        value={Math.round(total.utmOrders || 0).toLocaleString("en-IN")}
        delta={deltaOf(change(total.utmOrders, prev.utmOrders), 1)}
        sub={aov !== null ? `${money(aov)} average order` : "Shopify orders carrying ad UTMs"}
        series={series.orders}
        seriesLabel="Orders per day"
      />
      <Kpi
        label="Cost per order"
        value={cpo === null ? "–" : formatAmount(cpo)}
        delta={deltaOf(change(cpo, prevCpo), -1)}
        sub={
          total.platformPurchases > 0
            ? `${formatAmount(total.spend / total.platformPurchases)} per purchase the platforms report`
            : "Ad spend per Shopify order"
        }
        series={series.cpo}
        seriesLabel="Cost per order per day"
      />
      <Kpi
        label="Click-through rate"
        value={pct(ctr, 2)}
        delta={deltaOf(change(ctr, prevCtr), 1)}
        sub={`${Math.round(total.clicks || 0).toLocaleString("en-IN")} clicks`}
        series={series.ctr}
        seriesLabel="Click-through rate per day"
      />
      <Kpi
        label="Cost per 1,000 impressions"
        value={cpm === null ? "–" : formatAmount(cpm)}
        delta={deltaOf(change(cpm, prevCpm), -1)}
        sub={cpmSub}
        series={series.cpm}
        seriesLabel="Cost per 1,000 impressions per day"
      />
    </section>
  );
}

export default function AdsSummary({ overview, loading, source, onSourceChange, reference, channel, money, formatAmount }) {
  if (loading && !overview?.total) {
    return (
      <>
        <div className="ads-hero-row">
          <Skeleton variant="rounded" height={230} />
          <Skeleton variant="rounded" height={230} />
        </div>
        <div className="ads-kpis">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} variant="rounded" height={150} />
          ))}
        </div>
      </>
    );
  }
  if (!overview?.total) return null;
  const who = channel === "meta" ? "Meta" : channel === "google" ? "Google" : "Meta and Google";
  const unit = formatAmount(0).replace(/[\d.,\s]/g, "") || "";
  return (
    <>
      <div className="ads-hero-row">
        <RoasHero
          total={overview.total}
          previous={overview.previousTotal}
          source={source}
          onSourceChange={onSourceChange}
          reference={reference}
          who={who}
          money={money}
          unit={unit}
        />
        <ProfitCard total={overview.total} previous={overview.previousTotal} margin={overview.margin} money={money} />
      </div>
      <Kpis overview={overview} channel={channel} money={money} formatAmount={formatAmount} />
    </>
  );
}

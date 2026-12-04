import { Skeleton } from "@mui/material";
import { AlertTriangle } from "lucide-react";
import { Card, DeltaChip } from "./AdsBits.jsx";
import { PLATFORM_LABELS, change, channelMix, deltaOf, ratio } from "../adsModel.js";

function sharePct(value) {
  if (value > 0 && value < 0.01) return "<1%";
  return `${Math.round(value * 100)}%`;
}

function ChannelMix({ campaigns, loading, source, reference, money }) {
  const groups = channelMix(campaigns, source);
  const maxShare = Math.max(0.0001, ...groups.map((g) => Math.max(g.spendShare, g.salesShare)));
  return (
    <Card aria-labelledby="ads-mix-title">
      <div className="ads-card-head">
        <div>
          <h2 className="ads-h2" id="ads-mix-title">
            Where your ad money goes
          </h2>
          <p className="ads-sub">Each campaign type&apos;s share of spend against its share of sales</p>
        </div>
        <div className="ads-chart-tools">
          <span className="ads-legend">
            <span className="ads-sw spend" />
            Share of spend
          </span>
          <span className="ads-legend">
            <span className="ads-sw sales" />
            Share of sales
          </span>
        </div>
      </div>
      {loading && !groups.length ? (
        <Skeleton variant="rounded" height={220} />
      ) : !groups.length ? (
        <div className="ads-empty">No campaign spend in this range.</div>
      ) : (
        <div className="ads-scrollx">
          <div className="ads-ch-row h">
            <span>Channel</span>
            <span>Spend and sales share</span>
            <span className="ads-r">ROAS</span>
            <span className="ads-r">Sales change</span>
          </div>
          {groups.map((group) => {
            const below = reference?.kind === "break_even" && group.roas !== null && group.roas < reference.value;
            const strong = reference && group.roas !== null && group.roas >= reference.value * 2;
            return (
              <div className="ads-ch-row" key={group.key}>
                <div className="ads-ch-name">
                  <span className={`ads-pdot ${group.platform}`} />
                  <div style={{ minWidth: 0 }}>
                    <div className="ads-nm">{group.label}</div>
                    <div className="ads-mt">
                      {PLATFORM_LABELS[group.platform]}, {group.campaigns} {group.campaigns === 1 ? "campaign" : "campaigns"}
                    </div>
                  </div>
                </div>
                <div>
                  <div className="ads-mini" title={`${money(group.spend)} spent`}>
                    <div className="ads-mtrack">
                      <div className="ads-mfill spend" style={{ width: `${(group.spendShare / maxShare) * 100}%` }} />
                    </div>
                    <span>{sharePct(group.spendShare)}</span>
                  </div>
                  <div className="ads-mini" title={`${money(group.sales)} in sales`}>
                    <div className="ads-mtrack">
                      <div className="ads-mfill sales" style={{ width: `${(group.salesShare / maxShare) * 100}%` }} />
                    </div>
                    <span>{sharePct(group.salesShare)}</span>
                  </div>
                </div>
                <div className="ads-r">
                  <span className={`ads-roasv${below ? " bad" : strong ? " good" : ""}`}>
                    {group.roas === null ? "–" : `${group.roas.toFixed(2)}×`}
                  </span>
                  {below ? <div className="ads-flag">Below break-even</div> : null}
                </div>
                <div className={`ads-r ads-dv ${group.salesChange >= 0 ? "good" : "bad"}`}>
                  {group.salesChange >= 0 ? "↑ " : "↓ "}
                  {money(Math.abs(group.salesChange))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

// One funnel step: the bar is this period's rate on a scale that fits both
// periods; the tick marks the previous period's rate.
function Step({ label, value, rate, prevRate, of, warn }) {
  const scale = Math.max(rate || 0, prevRate || 0) * 1.25 || 1;
  const fill = rate === null ? 0 : Math.min(rate / scale, 1);
  const tick = prevRate === null ? null : Math.min(prevRate / scale, 1);
  const worse = rate !== null && prevRate !== null && rate < prevRate * 0.9;
  const pct = rate === null ? "–" : `${(rate * 100).toFixed(rate < 0.1 ? 2 : 0)}%`;
  return (
    <div>
      <div className="ads-fhead">
        <span>{label}</span>
        <b>{value}</b>
      </div>
      <div className="ads-ftrack" style={{ position: "relative" }}>
        <div className={`ads-ffill${worse ? " warn" : ""}`} style={{ width: `${fill * 100}%` }} />
        {tick !== null ? (
          <span
            title="Previous period"
            style={{
              position: "absolute",
              top: -3,
              bottom: -3,
              left: `calc(${tick * 100}% - 1px)`,
              width: 2,
              borderRadius: 2,
              background: "var(--dz-text-2)",
            }}
          />
        ) : null}
      </div>
      <div className="ads-fmeta">
        <b>{pct}</b> {of}
        {prevRate !== null ? <> · {(prevRate * 100).toFixed(prevRate < 0.1 ? 2 : 0)}% last period</> : null}
        {" "}
        <DeltaChip size="xs" delta={deltaOf(change(rate, prevRate), 1)} />
      </div>
      {warn ? (
        <div className="ads-fwarn">
          <AlertTriangle size={15} aria-hidden="true" style={{ flex: "none", marginTop: 1 }} />
          <span>{warn}</span>
        </div>
      ) : null}
    </div>
  );
}

function count(value) {
  const n = Number(value) || 0;
  if (n >= 1e7) return `${(n / 1e7).toFixed(2)}Cr`;
  if (n >= 1e5) return `${(n / 1e5).toFixed(2)}L`;
  if (n >= 1e4) return `${(n / 1e3).toFixed(1)}K`;
  return Math.round(n).toLocaleString("en-IN");
}

function Funnel({ overview, loading, money, onOpenLanding }) {
  const total = overview?.total;
  const prev = overview?.previousTotal || {};
  if (loading && !total) {
    return (
      <Card>
        <Skeleton variant="rounded" height={260} />
      </Card>
    );
  }
  if (!total) return null;
  const ctr = ratio(total.clicks, total.impressions);
  const hasLpv = (total.linkClicks || 0) > 0;
  const lpvRate = hasLpv ? ratio(total.landingPageViews, total.linkClicks) : null;
  const prevLpvRate = ratio(prev.landingPageViews, prev.linkClicks);
  const lost = hasLpv ? Math.max(0, total.linkClicks - total.landingPageViews) : 0;
  const lostSpend = hasLpv && total.clicks > 0 ? (lost / total.clicks) * total.spend : 0;
  const orderRate = ratio(total.utmOrders, total.clicks);
  const prevOrderRate = ratio(prev.utmOrders, prev.clicks);
  const lpvWarn =
    hasLpv && lpvRate !== null && lpvRate < 0.75 ? (
      <>
        {count(lost)} link clicks left before the page loaded, about {money(lostSpend)} of spend. Slow landing pages are the
        usual cause.{" "}
        {onOpenLanding ? (
          <button type="button" className="ads-sortb" style={{ textDecoration: "underline" }} onClick={onOpenLanding}>
            See landing pages
          </button>
        ) : null}
      </>
    ) : null;
  return (
    <Card aria-labelledby="ads-funnel-title">
      <div>
        <h2 className="ads-h2" id="ads-funnel-title">
          From click to order
        </h2>
        <p className="ads-sub">
          {count(total.impressions)} impressions at a {ctr === null ? "–" : `${(ctr * 100).toFixed(2)}%`} click-through
          rate. Ticks mark the previous period.
        </p>
      </div>
      <div className="ads-fsteps">
        <Step
          label="Clicks"
          value={count(total.clicks)}
          rate={ctr}
          prevRate={ratio(prev.clicks, prev.impressions)}
          of={`of ${count(total.impressions)} impressions`}
        />
        {hasLpv ? (
          <Step
            label="Landing page views"
            value={count(total.landingPageViews)}
            rate={lpvRate}
            prevRate={prevLpvRate}
            of={`of ${count(total.linkClicks)} Meta link clicks`}
            warn={lpvWarn}
          />
        ) : null}
        <Step
          label="Orders"
          value={count(total.utmOrders)}
          rate={orderRate}
          prevRate={prevOrderRate}
          of="of clicks became a Shopify order"
        />
      </div>
    </Card>
  );
}

export default function AdsMixFunnel({ campaigns, campaignsLoading, overview, overviewLoading, source, reference, money, onOpenLanding }) {
  return (
    <div className="ads-split">
      <ChannelMix campaigns={campaigns} loading={campaignsLoading} source={source} reference={reference} money={money} />
      <Funnel overview={overview} loading={overviewLoading} money={money} onOpenLanding={onOpenLanding} />
    </div>
  );
}

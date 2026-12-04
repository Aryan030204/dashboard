import { Fragment, useEffect, useMemo, useState } from "react";
import { Skeleton, Tooltip } from "@mui/material";
import { AlertTriangle, ChevronDown, ChevronRight, Search } from "lucide-react";
import { getAdsCampaignAds } from "../../../lib/api.js";
import { Card, DeltaChip, Sparkline, VerdictPill } from "./AdsBits.jsx";
import {
  PLATFORM_LABELS,
  VERDICTS,
  campaignRoas,
  campaignSales,
  campaignStatusLabel,
  campaignVerdict,
  change,
  deltaOf,
  ratio,
  typeLabel,
} from "../adsModel.js";
import { ALERT_METRIC_BY_ID, formatMetric } from "../adsFormat.js";

const PAGE = 10;
const CHIP_ORDER = ["all", "scale", "keep", "watch", "cut", "paused"];
const SORTS = [
  { id: "spend", label: "Spend", defaultDir: -1 },
  { id: "sales", label: "Sales", defaultDir: -1 },
  { id: "roas", label: "ROAS", defaultDir: -1 },
  { id: "cpo", label: "Cost per order", defaultDir: 1 },
];

function x2(value) {
  return value === null || value === undefined ? "–" : `${value.toFixed(2)}×`;
}

function CampaignAds({ brandKey, start, end, campaign, source, money }) {
  const [state, setState] = useState({ loading: true, ads: [], error: false });
  useEffect(() => {
    let cancelled = false;
    getAdsCampaignAds({ brand_key: brandKey, start, end, channel: campaign.channel, campaignId: campaign.campaignId }).then(
      (result) => {
        if (!cancelled) setState({ loading: false, ads: result?.data?.ads || [], error: Boolean(result?.error) });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [brandKey, start, end, campaign.channel, campaign.campaignId]);

  if (state.loading) return <Skeleton height={48} />;
  if (state.error) return <div className="ads-note">Couldn&apos;t load this campaign&apos;s ads.</div>;
  if (!state.ads.length) return <div className="ads-note">No ad-level rows for this range.</div>;
  const isMeta = campaign.channel === "meta";
  return (
    <div>
      <div className="ads-ad-row h">
        <span>{isMeta ? "Ad" : "Ad group"}</span>
        <span>{isMeta ? "Landing page" : ""}</span>
        <span>Spend</span>
        <span>{source === "platform" ? "Platform sales" : "Sales from ads"}</span>
        <span>ROAS</span>
        <span>{isMeta ? "Page loads" : "CTR"}</span>
      </div>
      {state.ads.map((ad) => (
        <div className="ads-ad-row" key={ad.adId}>
          <span className="ads-trunc" title={ad.adName}>
            {ad.adName}
            {ad.adsetName ? <span className="ads-mt"> · {ad.adsetName}</span> : null}
          </span>
          <span className="ads-trunc ads-mt" title={ad.landingPath || ""}>
            {isMeta ? ad.landingPath || "–" : ""}
          </span>
          <span>{money(ad.spend)}</span>
          <span>{money(source === "platform" ? ad.platformPurchaseValue : ad.utmSales)}</span>
          <span>{x2(source === "platform" ? ad.roas : ad.shopifyRoas)}</span>
          <span>
            {isMeta
              ? ad.lpvRate === null
                ? "–"
                : `${ad.lpvRate.toFixed(0)}%`
              : ad.ctr === null
                ? "–"
                : `${ad.ctr.toFixed(2)}%`}
          </span>
        </div>
      ))}
    </div>
  );
}

function AlertMark({ alerts, formatAmount }) {
  if (!alerts?.length) return null;
  return (
    <Tooltip
      title={alerts
        .map(
          (a) =>
            `${a.name}: ${ALERT_METRIC_BY_ID[a.metric]?.label || a.metric} ${formatMetric(a.metric, a.value, formatAmount)} (${a.operator} ${formatMetric(a.metric, a.threshold, formatAmount)})`,
        )
        .join("\n")}
    >
      <span className="ads-stt" style={{ color: "var(--dz-warn)", background: "var(--dz-warn-bg)", display: "inline-flex", gap: 4, alignItems: "center" }}>
        <AlertTriangle size={11} aria-hidden="true" />
        {alerts.length === 1 ? "1 alert" : `${alerts.length} alerts`}
      </span>
    </Tooltip>
  );
}

export default function AdsCampaigns({ brandKey, start, end, campaigns, loading, source, reference, money, formatAmount }) {
  const [chip, setChip] = useState("all");
  const [sort, setSort] = useState({ id: "spend", dir: -1 });
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [open, setOpen] = useState(null);

  const rows = useMemo(
    () =>
      (campaigns || [])
        .filter((c) => c.spend > 0 || (c.previous?.spend || 0) > 0)
        .map((c) => {
          const roas = campaignRoas(c, source);
          const prevRoas = source === "platform" ? c.previous?.roas : c.previous?.shopifyRoas;
          return {
            ...c,
            key: `${c.channel}:${c.campaignId}`,
            viewRoas: roas,
            viewSales: campaignSales(c, source),
            cpo: ratio(c.spend, c.utmOrders),
            roasDelta: deltaOf(change(roas, prevRoas), 1),
            verdict: campaignVerdict(c, { source, reference, end }),
            statusLabel: campaignStatusLabel(c, { start, end }),
            spark: (c.trend || []).map((p) =>
              ratio(source === "platform" ? p.platformValue : p.utmSales, p.spend),
            ),
          };
        }),
    [campaigns, source, reference, start, end],
  );

  const counts = useMemo(() => {
    const out = { all: rows.length };
    for (const row of rows) out[row.verdict] = (out[row.verdict] || 0) + 1;
    return out;
  }, [rows]);

  const list = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const key = {
      spend: (r) => r.spend,
      sales: (r) => r.viewSales,
      roas: (r) => r.viewRoas,
      cpo: (r) => r.cpo,
    }[sort.id];
    return rows
      .filter((r) => chip === "all" || r.verdict === chip)
      .filter((r) => !needle || r.campaignName.toLowerCase().includes(needle) || String(r.campaignId).includes(needle))
      .sort((a, b) => {
        const av = key(a);
        const bv = key(b);
        // Missing values always sink, whichever way the column is sorted.
        if (av === null || av === undefined) return bv === null || bv === undefined ? 0 : 1;
        if (bv === null || bv === undefined) return -1;
        return (av - bv) * sort.dir;
      });
  }, [rows, chip, search, sort]);

  const visible = showAll ? list : list.slice(0, PAGE);
  const running = rows.filter((r) => r.verdict !== "paused").length;
  const refText = reference
    ? reference.kind === "break_even"
      ? `your ${x2(reference.value)} break-even`
      : `the ${x2(reference.value)} average across campaigns (add COGS on the P&L page to use break-even)`
    : null;

  const pickSort = (id) =>
    setSort((prev) =>
      prev.id === id ? { id, dir: -prev.dir } : { id, dir: SORTS.find((s) => s.id === id).defaultDir },
    );

  return (
    <Card flush aria-labelledby="ads-campaigns-title" id="ads-campaigns">
      <div className="ads-card-head">
        <div>
          <h2 className="ads-h2" id="ads-campaigns-title">
            Campaigns
          </h2>
          <p className="ads-sub">
            {running} running, {rows.length - running} paused or ended.
            {refText ? ` Datum's call compares each campaign's ROAS with ${refText}.` : ""}
          </p>
        </div>
        <div className="ads-chart-tools">
          <label className="dz-seg" style={{ alignItems: "center", gap: 6, padding: "0 10px", height: 32 }}>
            <Search size={14} aria-hidden="true" style={{ color: "var(--dz-muted)" }} />
            <input
              type="search"
              placeholder="Search campaigns"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search campaigns"
              style={{ border: 0, outline: 0, background: "transparent", color: "var(--dz-text)", font: "inherit", fontSize: 13, width: 170 }}
            />
          </label>
          <div className="ads-chips" role="group" aria-label="Filter campaigns by Datum's call">
            {CHIP_ORDER.filter((id) => id === "all" || counts[id] > 0 || chip === id).map((id) => (
              <button
                key={id}
                type="button"
                className="ads-cbtn"
                aria-pressed={chip === id}
                title={id === "all" ? undefined : VERDICTS[id].hint}
                onClick={() => {
                  setChip(id);
                  setShowAll(false);
                }}
              >
                {id === "all" ? "All" : VERDICTS[id].label}
                <span className="cnt">{counts[id] || 0}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      {loading && !rows.length ? (
        <div style={{ padding: "0 20px 20px" }}>
          <Skeleton variant="rounded" height={260} />
        </div>
      ) : (
        <div className="ads-scrollx">
          <div className="ads-c-row h" role="row">
            <span />
            <span>Campaign</span>
            {SORTS.map((s) => (
              <span className="ads-r" key={s.id}>
                <button
                  type="button"
                  className="ads-sortb"
                  aria-sort={sort.id === s.id ? (sort.dir < 0 ? "descending" : "ascending") : "none"}
                  onClick={() => pickSort(s.id)}
                >
                  {s.label}
                  <span aria-hidden="true">{sort.id === s.id ? (sort.dir < 0 ? "↓" : "↑") : ""}</span>
                </button>
              </span>
            ))}
            <span>ROAS trend</span>
            <span>Datum&apos;s call</span>
          </div>
          {visible.map((r) => {
            const isOpen = open === r.key;
            return (
              <Fragment key={r.key}>
                <div className={`ads-c-row${isOpen ? " open" : ""}`}>
                  <button
                    type="button"
                    className="ads-row-btn"
                    aria-expanded={isOpen}
                    aria-label={isOpen ? `Hide ads in ${r.campaignName}` : `Show ads in ${r.campaignName}`}
                    onClick={() => setOpen(isOpen ? null : r.key)}
                  >
                    {isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  </button>
                  <div className="ads-c-name">
                    <span className={`ads-pdot ${r.channel}`} />
                    <div style={{ minWidth: 0 }}>
                      <div className="ads-nm" title={r.campaignName}>
                        {r.campaignName}
                      </div>
                      <div className="ads-mt">
                        <span>
                          {PLATFORM_LABELS[r.channel]} {typeLabel(r.type).toLowerCase()}
                        </span>
                        <span
                          className={`ads-stt ${r.statusLabel === "Active" ? "on" : r.statusLabel.startsWith("Started") ? "new" : ""}`}
                        >
                          {r.statusLabel}
                        </span>
                        <AlertMark alerts={r.alerts} formatAmount={formatAmount} />
                      </div>
                    </div>
                  </div>
                  <div className="ads-c-num">{r.spend > 0 ? money(r.spend) : "–"}</div>
                  <div className="ads-c-num">{r.spend > 0 ? money(r.viewSales) : "–"}</div>
                  <div className="ads-c-num">
                    <span>{r.spend > 0 ? x2(r.viewRoas) : "–"}</span>
                    {r.spend > 0 ? <DeltaChip size="xs" delta={r.roasDelta} /> : null}
                  </div>
                  <div className="ads-c-num">
                    {r.cpo !== null ? formatAmount(r.cpo) : r.spend > 0 ? "No orders" : "–"}
                  </div>
                  <div>
                    {r.spend > 0 && r.spark.filter((v) => v !== null).length >= 2 ? (
                      <Sparkline small values={r.spark} label={`ROAS trend for ${r.campaignName}`} />
                    ) : (
                      <span className="ads-mt">{r.spend > 0 ? "Too few days" : "No spend"}</span>
                    )}
                  </div>
                  <div>
                    <VerdictPill
                      verdict={r.verdict}
                      label={r.verdict === "paused" && r.statusLabel === "Ended" ? "Ended" : undefined}
                    />
                  </div>
                </div>
                {isOpen ? (
                  <div className="ads-ads">
                    <CampaignAds brandKey={brandKey} start={start} end={end} campaign={r} source={source} money={money} />
                  </div>
                ) : null}
              </Fragment>
            );
          })}
          {!list.length ? <div className="ads-empty">No campaigns match this filter for the selected dates.</div> : null}
        </div>
      )}
      {list.length > PAGE ? (
        <div className="ads-more">
          <button type="button" className="ads-btn" onClick={() => setShowAll((v) => !v)}>
            {showAll ? `Show top ${PAGE}` : `Show all ${list.length} campaigns`}
          </button>
        </div>
      ) : null}
    </Card>
  );
}

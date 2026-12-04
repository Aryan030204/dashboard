import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Button, Tab, Tabs } from "@mui/material";
import SyncIcon from "@mui/icons-material/Sync";
import dayjs from "dayjs";
import { CalendarDays } from "lucide-react";
import {
  getAdsCampaigns,
  getAdsLandingPages,
  getAdsOverview,
  getAdsProducts,
  triggerAdsSync,
} from "../../lib/api.js";
import { useInrCurrency } from "../../lib/currency.js";
import { FunnelRangeOrDatePicker } from "../../components/DailyFunnelPanel.jsx";
import { PageHeader, Segmented } from "../../components/datum/index.js";
import AdsSummary from "./components/AdsSummary.jsx";
import AdsTrend from "./components/AdsTrend.jsx";
import AdsMixFunnel from "./components/AdsMixFunnel.jsx";
import AdsProducts from "./components/AdsProducts.jsx";
import AdsCampaigns from "./components/AdsCampaigns.jsx";
import AdsLandingPagesPanel from "./components/AdsLandingPagesPanel.jsx";
import AdsAlertsPanel from "./components/AdsAlertsPanel.jsx";
import { rangeLabel, ratio, roasReference } from "./adsModel.js";
import "./ads.css";

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "landing", label: "Landing pages & site speed" },
  { id: "alerts", label: "Alerts" },
];

const PRESETS = [
  { value: 7, label: "7 days" },
  { value: 30, label: "30 days" },
  { value: 90, label: "90 days" },
];

const PLATFORMS = [
  { value: "all", label: "All channels" },
  {
    value: "meta",
    label: (
      <>
        <span className="ads-pdot meta" />
        Meta
      </>
    ),
  },
  {
    value: "google",
    label: (
      <>
        <span className="ads-pdot google" />
        Google
      </>
    ),
  },
];

function formatDate(value) {
  return dayjs(value).format("YYYY-MM-DD");
}

// The worker syncs through yesterday, so presets end yesterday.
function presetRange(days) {
  return { start: formatDate(dayjs().subtract(days, "day")), end: formatDate(dayjs().subtract(1, "day")) };
}

function shiftRange(start, end) {
  const days = dayjs(end).diff(dayjs(start), "day") + 1;
  return {
    start: formatDate(dayjs(start).subtract(days, "day")),
    end: formatDate(dayjs(start).subtract(1, "day")),
  };
}

// Loads one block of data for the current filters; refetches when a dep changes.
function useAdsData(loader, args, enabled, deps) {
  const [state, setState] = useState({ data: null, loading: false, error: false });
  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    setState((prev) => ({ ...prev, loading: true, error: false }));
    loader(args).then((result) => {
      if (cancelled) return;
      setState({ data: result?.error ? null : result?.data || null, loading: false, error: Boolean(result?.error) });
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, ...deps]);
  return state;
}

export default function AdsPage({ brandKey }) {
  const [range, setRange] = useState(() => presetRange(7));
  const [tab, setTab] = useState("overview");
  const [channel, setChannel] = useState("all");
  const [source, setSource] = useState("shopify");
  const [refreshTick, setRefreshTick] = useState(0);
  const [syncNote, setSyncNote] = useState(null);
  const [syncing, setSyncing] = useState(false);

  const { formatAmount } = useInrCurrency(brandKey);
  const money = useCallback(
    (value) =>
      value === null || value === undefined || !Number.isFinite(Number(value))
        ? "–"
        : formatAmount(value, { notation: "compact", maximumFractionDigits: Math.abs(Number(value)) >= 1000 ? 1 : 0 }),
    [formatAmount],
  );

  const args = useMemo(
    () => ({ brand_key: brandKey, start: range.start, end: range.end, channel }),
    [brandKey, range, channel],
  );
  const deps = [brandKey, range.start, range.end, channel, refreshTick];
  const onOverview = Boolean(brandKey) && tab === "overview";

  const overview = useAdsData(getAdsOverview, args, Boolean(brandKey), deps);
  const campaigns = useAdsData(getAdsCampaigns, args, onOverview, deps);
  const products = useAdsData(getAdsProducts, args, onOverview, deps);
  const landing = useAdsData(getAdsLandingPages, args, Boolean(brandKey) && tab === "landing", deps);

  const activePreset = PRESETS.find((p) => {
    const r = presetRange(p.value);
    return r.start === range.start && r.end === range.end;
  })?.value;
  const prev = shiftRange(range.start, range.end);

  const ov = overview.data;
  const notSetUp = ov && ov.setup === false;
  const nothingSynced = ov?.setup && !ov.coverage?.syncedDays;
  const noneInRange = ov?.setup && ov.coverage?.syncedDays > 0 && !ov.coverage?.daysInRange;

  const blendedRoas = ov?.total
    ? ratio(source === "platform" ? ov.total.platformPurchaseValue : ov.total.utmSales, ov.total.spend)
    : null;
  const reference = roasReference(ov?.margin?.breakEvenRoas, blendedRoas);

  const handleSync = async () => {
    setSyncing(true);
    const result = await triggerAdsSync({ brand_key: brandKey });
    setSyncing(false);
    const data = result?.data || {};
    if (data.syncing) {
      setSyncNote({ severity: "success", text: "Sync started for the last 30 days. Figures update in a few minutes. Refresh to see them." });
    } else if (data.reason === "no_connections") {
      setSyncNote({ severity: "warning", text: "Connect Meta or Google on the P&L page first, then sync." });
    } else if (data.reason === "not_configured") {
      setSyncNote({ severity: "warning", text: "Manual sync isn't configured on this server; data refreshes with the nightly run." });
    } else {
      setSyncNote({ severity: "error", text: "Couldn't start a sync right now. Try again in a minute." });
    }
  };

  const rangeText = rangeLabel(range.start, range.end);

  return (
    <div className="ads">
      <PageHeader
        title="Ads"
        description="Meta and Google performance, matched to your Shopify orders"
        meta={[
          ov?.coverage?.lastSyncedDate ? `Synced through ${dayjs(ov.coverage.lastSyncedDate).format("D MMM YYYY")}` : null,
        ]}
        actions={
          <Button size="small" variant="outlined" startIcon={<SyncIcon />} onClick={handleSync} disabled={syncing || !brandKey}>
            {syncing ? "Starting…" : "Sync now"}
          </Button>
        }
      />

      <div className="ads-filters">
        <Segmented
          ariaLabel="Date range"
          value={activePreset}
          onChange={(days) => setRange(presetRange(days))}
          options={PRESETS}
        />
        <FunnelRangeOrDatePicker
          startDate={range.start}
          endDate={range.end}
          onApply={(start, end) => setRange({ start, end })}
          compact
        />
        <Segmented ariaLabel="Ad platform" value={channel} onChange={setChannel} options={PLATFORMS} />
        <span className="ads-when">
          <CalendarDays size={14} aria-hidden="true" style={{ alignSelf: "center" }} />
          {rangeText}
          <span>compared with {rangeLabel(prev.start, prev.end)}</span>
        </span>
      </div>

      {syncNote ? (
        <Alert severity={syncNote.severity} onClose={() => setSyncNote(null)}>
          {syncNote.text}
        </Alert>
      ) : null}
      {overview.error ? <Alert severity="error">Failed to load ad performance.</Alert> : null}
      {notSetUp ? (
        <Alert severity="info">
          Ad performance isn&apos;t set up for this brand yet. Once the pipeline&apos;s ads tables exist, the nightly P&amp;L
          run fills them from the Meta and Google accounts connected on the P&amp;L page.
        </Alert>
      ) : null}
      {nothingSynced ? (
        <Alert severity="info">
          No ad performance has been synced yet. Connect Meta or Google on the P&amp;L page, then use{" "}
          <strong>Sync now</strong> to backfill the last 30 days.
        </Alert>
      ) : null}
      {noneInRange ? (
        <Alert severity="info">Nothing synced for {rangeText}. Try a range ending on or before the last synced date.</Alert>
      ) : null}

      <Tabs value={tab} onChange={(_e, next) => setTab(next)} variant="scrollable" allowScrollButtonsMobile>
        {TABS.map((t) => (
          <Tab key={t.id} value={t.id} label={t.label} />
        ))}
      </Tabs>

      {tab === "overview" ? (
        <>
          <AdsSummary
            overview={ov}
            loading={overview.loading}
            source={source}
            onSourceChange={setSource}
            reference={reference}
            channel={channel}
            money={money}
            formatAmount={formatAmount}
          />
          <AdsTrend
            trend={ov?.trend}
            loading={overview.loading}
            source={source}
            reference={reference}
            rangeText={rangeText}
            money={money}
          />
          {campaigns.error ? <Alert severity="error">Failed to load campaigns.</Alert> : null}
          <AdsMixFunnel
            campaigns={campaigns.data?.campaigns}
            campaignsLoading={campaigns.loading}
            overview={ov}
            overviewLoading={overview.loading}
            source={source}
            reference={reference}
            money={money}
            onOpenLanding={() => setTab("landing")}
          />
          {products.error ? <Alert severity="error">Failed to load products.</Alert> : null}
          <AdsProducts data={products.data} loading={products.loading} reference={reference} money={money} />
          <AdsCampaigns
            brandKey={brandKey}
            start={range.start}
            end={range.end}
            campaigns={campaigns.data?.campaigns}
            loading={campaigns.loading}
            source={source}
            reference={reference}
            money={money}
            formatAmount={formatAmount}
          />
          <footer className="ads-footer">
            <span>
              Sales from ads are Shopify orders whose UTM source is Meta or Google.
              {ov?.margin?.breakEvenRoas
                ? ` Profit uses your ${ov.margin.cogsPct !== null ? `${ov.margin.cogsPct}% COGS` : "per-product COGS"} from P&L settings.`
                : ""}
            </span>
          </footer>
        </>
      ) : null}

      {tab === "landing" ? (
        <>
          {landing.error ? <Alert severity="error">Failed to load landing pages.</Alert> : null}
          <AdsLandingPagesPanel data={landing.data} loading={landing.loading} formatAmount={formatAmount} />
        </>
      ) : null}
      {tab === "alerts" ? (
        <AdsAlertsPanel brandKey={brandKey} formatAmount={formatAmount} onRulesChange={() => setRefreshTick((t) => t + 1)} />
      ) : null}
    </div>
  );
}

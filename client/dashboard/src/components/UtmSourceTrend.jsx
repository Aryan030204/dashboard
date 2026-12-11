import { useEffect, useMemo, useRef, useState } from "react";
import dayjs from "dayjs";
import { Alert, Box, Card, CardContent, MenuItem, Select, Skeleton, Stack, Typography, useTheme } from "@mui/material";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { Segmented } from "./datum/index.js";
import { getDailyTrend, getHourlyTrend } from "../lib/api.js";
import { useInrCurrency } from "../lib/currency.js";
import { getTokens } from "../design/tokens.js";
import { TREND_METRICS, axisSpread, buildChartRows, lastCompletedHour, slotColor } from "../lib/utmTrend.js";

const nfInt = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const nfCompact = new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 });

const rangeText = (start, end) => {
  const short = (date) => dayjs(date).format("D MMM");
  return start === end ? short(start) : `${short(start)} – ${short(end)}`;
};

// Hourly / daily trend of the sources picked in the UTM funnel table. `campaignOf`: set in the campaign drill-down,
// where the picked names are campaigns of that source.
export default function UtmSourceTrend({
  brandKey,
  selection,
  campaignOf,
  start: pickedStart,
  end: pickedEnd,
  compareStart: pickedCompareStart,
  compareEnd: pickedCompareEnd,
}) {
  const theme = useTheme();
  const tokens = theme.palette.datumTokens || getTokens(theme.palette.mode);
  const { convertAmount, formatConvertedAmount } = useInrCurrency(brandKey, end);
  const singleDay = pickedStart === pickedEnd;
  const [metricId, setMetricId] = useState("sessions");
  const [pickedGranularity, setPickedGranularity] = useState(null);
  const granularity = singleDay ? "hourly" : pickedGranularity || "daily";

  // Temporary: today's hourly UTM sessions are unreliable (the UTM pipeline filed them under the wrong hours), so the
  // hourly view moves a range that includes today back one day; with the current range moved, the compare range
  // moves too, keeping the same gap (today vs yesterday becomes yesterday vs the day before).
  const today = dayjs().format("YYYY-MM-DD");
  const dayBefore = (date) => (date ? dayjs(date).subtract(1, "day").format("YYYY-MM-DD") : date);
  const shiftCurrent = granularity === "hourly" && !!pickedEnd && pickedEnd >= today;
  const shiftCompare =
    granularity === "hourly" && !!pickedCompareStart && (shiftCurrent || (pickedCompareEnd || pickedCompareStart) >= today);
  const start = shiftCurrent ? dayBefore(pickedStart) : pickedStart;
  const end = shiftCurrent ? dayBefore(pickedEnd) : pickedEnd;
  const compareStart = shiftCompare ? dayBefore(pickedCompareStart) : pickedCompareStart;
  const compareEnd = shiftCompare ? dayBefore(pickedCompareEnd) : pickedCompareEnd;
  const [chartMode, setChartMode] = useState("line");
  const [hidden, setHidden] = useState([]);
  const [pickedScale, setPickedScale] = useState(null);
  const [state, setState] = useState({ key: "", results: {}, loading: false, error: false });
  const cache = useRef(new Map());

  const names = selection.map((item) => item.name);
  const requestKey = JSON.stringify([brandKey, campaignOf, start, end, compareStart, compareEnd, granularity, names]);

  useEffect(() => {
    if (!brandKey || !start || !end || names.length === 0) return undefined;
    let cancelled = false;
    setState((prev) => ({ ...prev, loading: true, error: false }));
    // a range that includes today is still filling up: never served from the cache
    const finished = end < today && (!compareStart || (compareEnd || compareStart) < today);

    const load = async (name) => {
      const params = {
        brand_key: brandKey,
        start,
        end,
        compare_start: compareStart,
        compare_end: compareEnd,
        utm_source: campaignOf || name,
        utm_campaign: campaignOf ? name : undefined,
      };
      const cacheKey = JSON.stringify([granularity, params]);
      if (finished && cache.current.has(cacheKey)) return cache.current.get(cacheKey);
      const response =
        granularity === "hourly"
          ? await getHourlyTrend({ ...params, aggregate: singleDay ? "" : "avg-by-hour" })
          : await getDailyTrend(params);
      if (response.error) throw new Error("trend request failed");
      const result = {
        timezone: response.timezone,
        points: granularity === "hourly" ? response.points : response.days,
        compare: (granularity === "hourly" ? response.comparison?.points : response.comparison?.days) || null,
      };
      if (finished) cache.current.set(cacheKey, result);
      return result;
    };

    Promise.all(names.map(load))
      .then((loaded) => {
        if (cancelled) return;
        const results = Object.fromEntries(names.map((name, i) => [name, loaded[i]]));
        setState({ key: requestKey, results, loading: false, error: false });
      })
      .catch(() => {
        if (!cancelled) setState({ key: requestKey, results: {}, loading: false, error: true });
      });

    return () => {
      cancelled = true;
    };
    // requestKey holds every value the requests depend on
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);

  const metric = TREND_METRICS.find((item) => item.id === metricId) || TREND_METRICS[0];
  const ready = state.key === requestKey && !state.loading;
  // the compare period is drawn for a single source only: several would be unreadable
  const showCompare = selection.length === 1;

  // with today in either range, both lines stop at the last completed hour
  const hourLimit =
    granularity === "hourly"
      ? lastCompletedHour([[start, end], [compareStart, compareEnd]], state.results[names[0]]?.timezone)
      : null;

  const rows = useMemo(() => {
    if (!ready) return [];
    const series = selection.map((item) => ({ slot: item.slot, points: state.results[item.name]?.points || [] }));
    const all = buildChartRows({
      series,
      comparePoints: showCompare ? state.results[selection[0].name]?.compare || null : null,
      metricId,
      granularity,
    });
    return hourLimit === null ? all : all.filter((row) => row.key <= hourLimit);
  }, [granularity, hourLimit, metricId, ready, selection, showCompare, state.results]);

  const format = (value) => {
    if (value === null || value === undefined) return "–";
    if (metric.kind === "percent") return `${Number(value).toFixed(2)}%`;
    if (metric.kind === "money") return formatConvertedAmount(convertAmount(value), { maximumFractionDigits: 0 });
    return nfInt.format(value);
  };
  const axisFormat = (value) => {
    if (metric.kind === "percent") return `${value}%`;
    if (metric.kind === "money") {
      return formatConvertedAmount(convertAmount(value), { notation: "compact", maximumFractionDigits: 1 });
    }
    return nfCompact.format(value);
  };

  const lines = [
    ...selection.map((item) => ({
      id: item.name,
      key: `s${item.slot}`,
      name: item.name,
      color: slotColor(tokens, item.slot),
    })),
    ...(showCompare && compareStart
      ? [{ id: "compare period", key: "compare", name: rangeText(compareStart, compareEnd || compareStart), color: tokens.prev, dashed: true }]
      : []),
  ];
  const visible = lines.filter((line) => !hidden.includes(line.id));
  const Chart = chartMode === "bar" ? BarChart : LineChart;
  // log by default when the lines are far apart, so small sources keep a visible shape
  const spread = axisSpread(rows, visible.map((line) => line.key));
  const scale = pickedScale || (spread.wide ? "log" : "linear");
  // symlog rather than log: hours with zero stay on the chart
  const logAxisProps = scale === "log" ? { scale: "symlog", domain: [0, spread.ticks.at(-1)], ticks: spread.ticks, interval: 0 } : {};

  return (
    <Card variant="outlined">
      <CardContent>
        <Box sx={{ display: "flex", justifyContent: "space-between", gap: 2, flexDirection: { xs: "column", md: "row" }, mb: 2 }}>
          <Stack spacing={1} sx={{ minWidth: 0 }}>
            <Typography variant="subtitle2" sx={{ fontWeight: 600, fontSize: "14.5px" }}>
              {granularity === "hourly" ? "Hour-wise trend" : "Day-wise trend"} · {metric.label}
              {campaignOf ? ` · ${campaignOf} campaigns` : ""}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {rangeText(start, end)}
              {shiftCurrent || shiftCompare ? " · today's hourly data is not ready, showing the day before" : ""}
              {granularity === "hourly" && !singleDay ? " · average per hour of the day" : ""}
              {hourLimit !== null ? " · completed hours only" : ""}
              {scale === "log" ? " · log scale" : ""}
              {" · tick rows in the table to compare"}
            </Typography>
            <Box sx={{ display: "flex", flexWrap: "wrap", gap: 2 }}>
              {lines.map((line) => {
                const on = !hidden.includes(line.id);
                return (
                  <Box
                    key={line.key}
                    component="button"
                    type="button"
                    aria-pressed={on}
                    onClick={() =>
                      setHidden((prev) => (on ? [...prev, line.id] : prev.filter((key) => key !== line.id)))
                    }
                    sx={{ display: "inline-flex", alignItems: "center", gap: 1, border: 0, p: 0, bgcolor: "transparent", cursor: "pointer", font: "inherit", color: on ? "text.primary" : "text.secondary" }}
                  >
                    <Box sx={{ width: 12, height: 12, borderRadius: "3px", border: `1px solid ${line.color}`, bgcolor: on ? line.color : "transparent" }} />
                    <Typography variant="caption" sx={{ fontWeight: 600, maxWidth: 200 }} noWrap>
                      {line.name}
                    </Typography>
                  </Box>
                );
              })}
            </Box>
          </Stack>
          <Stack direction="row" spacing={1} alignItems="flex-start" flexWrap="wrap" useFlexGap>
            <Select size="small" value={metricId} onChange={(event) => setMetricId(event.target.value)} aria-label="Trend metric" sx={{ minWidth: 160, fontSize: 13 }}>
              {TREND_METRICS.map((item) => (
                <MenuItem key={item.id} value={item.id}>
                  {item.label}
                </MenuItem>
              ))}
            </Select>
            <Segmented
              ariaLabel="View mode"
              value={granularity}
              onChange={setPickedGranularity}
              options={[
                { value: "hourly", label: "Hourly" },
                { value: "daily", label: "Daily", disabled: singleDay },
              ]}
            />
            <Segmented
              ariaLabel="Y axis scale"
              value={scale}
              onChange={setPickedScale}
              options={[
                { value: "linear", label: "Linear" },
                { value: "log", label: "Log" },
              ]}
            />
            <Segmented
              ariaLabel="Chart mode"
              value={chartMode}
              onChange={setChartMode}
              options={[
                { value: "line", label: "Line" },
                { value: "bar", label: "Bar" },
              ]}
            />
          </Stack>
        </Box>

        {state.error && ready ? (
          <Alert severity="error">Failed to load the trend.</Alert>
        ) : !ready ? (
          <Skeleton variant="rounded" width="100%" height={270} />
        ) : rows.length === 0 ? (
          <Box sx={{ height: 270, display: "flex", alignItems: "center", justifyContent: "center" }}>
            <Typography variant="body2" color="text.secondary">
              No data available.
            </Typography>
          </Box>
        ) : (
          <Box sx={{ width: "100%", height: 270 }}>
            <ResponsiveContainer width="100%" height="100%">
              <Chart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid stroke={tokens.grid} strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: tokens.muted }} tickLine={false} axisLine={false} minTickGap={16} />
                <YAxis {...logAxisProps} tickFormatter={axisFormat} tick={{ fontSize: 11, fill: tokens.muted }} tickLine={false} axisLine={false} width={56} />
                <Tooltip
                  formatter={(value, name) => [format(value), name]}
                  contentStyle={{ background: theme.palette.background.paper, border: `1px solid ${theme.palette.divider}`, borderRadius: 8, fontSize: 12 }}
                />
                {visible.map((line) =>
                  chartMode === "bar" ? (
                    <Bar key={line.key} dataKey={line.key} name={line.name} fill={line.color} radius={[4, 4, 0, 0]} maxBarSize={22} />
                  ) : (
                    <Line key={line.key} type="monotone" dataKey={line.key} name={line.name} stroke={line.color} strokeWidth={2} strokeDasharray={line.dashed ? "5 4" : undefined} dot={false} />
                  ),
                )}
              </Chart>
            </ResponsiveContainer>
          </Box>
        )}
      </CardContent>
    </Card>
  );
}

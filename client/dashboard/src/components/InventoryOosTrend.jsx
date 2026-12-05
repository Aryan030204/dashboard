import { memo, useCallback, useEffect, useMemo, useState } from "react";
import dayjs from "dayjs";
import {
  Autocomplete,
  Box,
  Card,
  CardContent,
  Chip,
  FormControl,
  MenuItem,
  Select,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Tooltip,
  Typography,
  useMediaQuery,
} from "@mui/material";
import { alpha, useTheme } from "@mui/material/styles";
import {
  Bar,
  BarChart,
  LabelList,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip as ChartTooltip,
  XAxis,
  YAxis,
} from "recharts";
import { getInventoryOosOptions, getInventoryOosTrend } from "../lib/api.js";
import { FunnelDateRangePicker } from "./DailyFunnelPanel.jsx";
import {
  MAX_RANGE_DAYS,
  buildFilterOptions,
  clampRange,
  filterOptions,
  formatBucketTitle,
  formatDuration,
  formatInstant,
  formatTick,
  hourlyAllowed,
  optionForSelection,
  optionText,
  resolveGranularity,
  suggestGranularity,
  toChartData,
} from "../lib/oosTrend.js";

const COLORS = {
  oos: "#f59e0b",
  newOos: "#ef4444",
  restocked: "#10b981",
};
const SERIES = [
  { key: "oos_count", name: "Out of stock", color: COLORS.oos },
  { key: "new_oos", name: "Went out of stock", color: COLORS.newOos },
  { key: "restocked", name: "Back in stock", color: COLORS.restocked },
];
const nfInt = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });

// The note under "Out of stock now": how the number adds up from the range (out at its start, plus went out, minus
// came back). Only when the range ends today; for an earlier range "now" and the end of the range are not the same day.
function outNowHint(summary, range, fallback) {
  const atStart = summary?.out_at_range_start;
  if (atStart === undefined || atStart === null || range.end !== dayjs().format("YYYY-MM-DD")) return fallback;
  return `${nfInt.format(atStart)} at start · +${nfInt.format(summary.stock_outs_in_range)} −${nfInt.format(summary.restocks_in_range)}`;
}

// One cell of the summary strip: small label, the figure, and a one-line note. `title`: text shown on hover.
function Stat({ label, value, hint, title, basis = 130 }) {
  return (
    <Box title={title} sx={{ flex: `1 1 ${basis}px`, minWidth: 0, px: 2, py: 1.25 }}>
      <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block", fontSize: 12.5, fontWeight: 500 }}>
        {label}
      </Typography>
      <Typography className="dz-num" sx={{ fontWeight: 620, fontSize: 24, letterSpacing: "-0.025em", lineHeight: 1.3 }}>{value}</Typography>
      {hint ? (
        <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block", fontSize: 11 }}>
          {hint}
        </Typography>
      ) : null}
    </Box>
  );
}

const LOST_REVENUE_TITLE =
  "Estimate of sales missed while out of stock in this range, based on the sales rate just before each stock-out. Includes GST. Not estimated: stock-outs shorter than 24 hours, and variants with no sales just before they ran out. Same figures as the inventory table's Lost revenue column.";

// The lost revenue card: { value, hint }. null amount with estimates missing = "No estimate"; no stock-outs = ₹0.
function lostRevenueStat(summary, scope) {
  const amount = summary.lost_revenue;
  const left = Number(summary.lost_unestimated_count || 0);
  const value =
    amount === null || amount === undefined
      ? left > 0 ? "No estimate" : "₹0"
      : `₹${nfInt.format(Math.round(Number(amount)))}`;
  const notes = [];
  if (left > 0) notes.push(`${nfInt.format(left)} not estimated`);
  if (summary.lost_low_confidence) notes.push("low confidence");
  return { value, hint: notes.length ? notes.join(" · ") : `while out of stock${scope}` };
}

// How to read the chart, in one line.
function ChartLegend({ granularity }) {
  const items = [
    { mark: "▲", color: COLORS.newOos, label: "Went out of stock" },
    { mark: "▼", color: COLORS.restocked, label: "Came back" },
    { mark: "12", color: COLORS.oos, label: `Top number: variants out at the end of the ${granularity === "hourly" ? "hour" : "day"}` },
  ];
  return (
    <Stack direction="row" flexWrap="wrap" columnGap={2} rowGap={0.5} sx={{ mb: 0.5, pl: 0.5 }}>
      {items.map((item) => (
        <Typography key={item.label} variant="caption" color="text.secondary" sx={{ fontWeight: 600 }}>
          <Box component="span" sx={{ color: item.color, fontWeight: 700, mr: 0.75 }}>
            {item.mark}
          </Box>
          {item.label}
        </Typography>
      ))}
    </Stack>
  );
}

// One column per day (or hour): newly out of stock goes up, restocked goes down, the total sits above.
export function OosChart({ data, granularity, isMobile, theme }) {
  const valueLabels = data.length <= 31;
  const signed = (value) => (value > 0 ? `+${nfInt.format(value)}` : value < 0 ? nfInt.format(value) : "");
  const axisText = { fontSize: 11, fill: theme.palette.text.secondary };
  return (
    <BarChart data={data} stackOffset="sign" margin={{ top: 4, right: 12, left: 12, bottom: 0 }}>
      <XAxis
        xAxisId="total"
        orientation="top"
        dataKey="label"
        tickLine={false}
        axisLine={false}
        interval={0}
        tickFormatter={(_label, index) => data[index]?.total_label || ""}
        tick={{ fontSize: 12, fontWeight: 700, fill: COLORS.oos }}
      />
      <XAxis
        dataKey="label"
        tickLine={false}
        axisLine={false}
        tickMargin={8}
        minTickGap={isMobile ? 18 : 12}
        interval="preserveStartEnd"
        tickFormatter={(label) => formatTick(label, granularity)}
        tick={axisText}
      />
      {/* No scale to read: every bar carries its own number. The padding leaves room for those numbers. */}
      <YAxis hide domain={[(min) => Math.min(min, -1) * 1.35, (max) => Math.max(max, 1) * 1.35]} />
      <ReferenceLine y={0} stroke={theme.palette.divider} />
      <ChartTooltip cursor={{ fill: alpha(theme.palette.divider, 0.2) }} content={<TrendTooltip granularity={granularity} />} />
      {/* Both series share a stack so a day's two bars sit in the same column. */}
      <Bar dataKey="new_oos" stackId="moves" fill={COLORS.newOos} maxBarSize={22} isAnimationActive={false}>
        {valueLabels ? <LabelList dataKey="new_oos" position="top" formatter={signed} style={axisText} /> : null}
      </Bar>
      <Bar dataKey="back_down" stackId="moves" fill={COLORS.restocked} maxBarSize={22} isAnimationActive={false}>
        {valueLabels ? <LabelList dataKey="back_down" position="top" formatter={signed} style={axisText} /> : null}
      </Bar>
      {/* Draws nothing; gives the top axis a series so that it is rendered. */}
      <Bar xAxisId="total" dataKey="none" legendType="none" isAnimationActive={false} />
    </BarChart>
  );
}

function TrendTooltip({ active, payload, granularity }) {
  if (!active || !payload?.length) return null;
  const point = payload[0].payload;
  return (
    <Box
      sx={{
        bgcolor: "background.paper",
        border: "1px solid",
        borderColor: "divider",
        borderRadius: 2,
        boxShadow: "0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)",
        p: 1.5,
        minWidth: 200,
      }}
    >
      <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 1, fontWeight: 600 }}>
        {formatBucketTitle(point.label, granularity)}
      </Typography>
      {point.future ? (
        <Typography variant="body2" color="text.secondary">
          Not reached yet
        </Typography>
      ) : (
        <>
          {SERIES.map((series) => (
            <Box key={series.key} sx={{ display: "flex", alignItems: "center", gap: 1, mb: 0.5 }}>
              <Box sx={{ width: 8, height: 8, borderRadius: 2, bgcolor: series.color }} />
              <Typography variant="body2" sx={{ fontWeight: 600 }}>
                {series.name}
              </Typography>
              <Typography variant="body2" sx={{ fontWeight: 700, ml: "auto" }}>
                {nfInt.format(point[series.key] || 0)}
              </Typography>
            </Box>
          ))}
          {point.restocked > 0 ? (
            <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.5 }}>
              {nfInt.format(point.restock_qty || 0)} units restocked
            </Typography>
          ) : null}
        </>
      )}
    </Box>
  );
}

function EpisodeList({ episodes, timezone }) {
  if (!episodes.length) {
    return (
      <Typography variant="body2" color="text.secondary" sx={{ py: 2 }}>
        No stock-outs for this product in the selected range.
      </Typography>
    );
  }
  return (
    <TableContainer
      sx={{
        maxHeight: 320,
        border: "1px solid",
        borderColor: "divider",
        borderRadius: 2,
        "& .MuiTableCell-root": { borderColor: "divider", py: 0.9 },
        "& .MuiTableCell-head": {
          bgcolor: "transparent",
          color: "text.secondary",
          fontSize: 11,
          fontWeight: 700,
          textTransform: "uppercase",
          letterSpacing: 0.4,
        },
        "& .MuiTableBody-root .MuiTableRow-root:last-of-type .MuiTableCell-root": { borderBottom: 0 },
      }}
    >
      <Table size="small" stickyHeader>
        <TableHead>
          <TableRow>
            <TableCell>Variant</TableCell>
            <TableCell>Went out of stock</TableCell>
            <TableCell>Back in stock</TableCell>
            <TableCell align="right">Out for</TableCell>
            <TableCell align="right">Came back with</TableCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {episodes.map((episode) => (
            <TableRow key={episode.id}>
              <TableCell>{episode.sku || episode.variant_id}</TableCell>
              <TableCell>{formatInstant(episode.out_of_stock_at, timezone)}</TableCell>
              <TableCell>
                {episode.is_open ? (
                  <Chip size="small" color="warning" variant="outlined" label="Still out of stock" />
                ) : (
                  formatInstant(episode.back_in_stock_at, timezone)
                )}
              </TableCell>
              <TableCell align="right">{formatDuration(episode.duration_minutes)}</TableCell>
              <TableCell align="right">
                {episode.recovery_quantity === null || episode.recovery_quantity === undefined
                  ? "-"
                  : `${nfInt.format(episode.recovery_quantity)} units`}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

// Product / variant filter. `selection` is { productId, title, variantId?, variantLabel? } or null (all products).
// Rows: a product (name, and how many variants or its SKU) followed by its variants, indented; counts and an
// "out now" marker on the right. The list opens directly under the input at the same width (MUI default placement),
// so it cannot drift away from it; long names are cut with an ellipsis and show in full on hover.
function ProductFilter({ options, loading, selection, onChange }) {
  const theme = useTheme();
  const value = useMemo(() => optionForSelection(selection, options), [selection, options]);
  const listed = useMemo(() => {
    if (!value || options.some((o) => o.key === value.key)) return options;
    return [value, ...options];
  }, [options, value]);
  return (
    <Autocomplete
      size="small"
      sx={{ width: "100%", maxWidth: 520 }}
      options={listed}
      value={value}
      loading={loading}
      loadingText="Loading products..."
      noOptionsText="No product went out of stock in this range"
      getOptionLabel={optionText}
      isOptionEqualToValue={(a, b) => a.key === b.key}
      filterOptions={(all, state) => filterOptions(all, state.inputValue)}
      onChange={(_event, option) =>
        onChange(
          option
            ? {
                productId: option.productId,
                title: option.title,
                variantId: option.variantId,
                variantLabel: option.variantId ? option.label : null,
              }
            : null,
        )
      }
      slotProps={{
        paper: {
          sx: {
            bgcolor: "background.paper",
            backgroundImage: "none",
            border: "1px solid",
            borderColor: "divider",
            borderRadius: 2,
            boxShadow: "0 12px 32px rgba(0, 0, 0, 0.45)",
            mt: 0.5,
          },
        },
        listbox: { sx: { py: 0.5, maxHeight: 300 } },
      }}
      renderInput={(params) => <TextField {...params} placeholder="All products and variants" />}
      renderOption={(props, option) => {
        const { key: _ignored, ...rest } = props;
        const isVariant = option.kind === "variant";
        return (
          <Box
            component="li"
            key={option.key}
            {...rest}
            sx={{
              display: "flex",
              alignItems: "center",
              gap: 1.5,
              py: isVariant ? 0.5 : 0.75,
              pl: isVariant ? 4 : 2,
              pr: 2,
              borderTop: !isVariant ? `1px solid ${alpha(theme.palette.divider, 0.5)}` : "none",
              "&:first-of-type": { borderTop: "none" },
            }}
          >
            {/* followCursor: the bubble is placed from the mouse position, not from the row. Anchored to a row inside the
                scrolling list it showed up hundreds of pixels away, over the inventory table. */}
            <Tooltip
              followCursor
              enterDelay={250}
              placement="bottom-start"
              slotProps={{ popper: { modifiers: [{ name: "offset", options: { offset: [0, 16] } }] } }}
              title={
                <Box>
                  <Typography variant="caption" sx={{ display: "block", fontWeight: 700 }}>
                    {option.title}
                  </Typography>
                  {isVariant ? (
                    <Typography variant="caption" sx={{ display: "block" }}>
                      {option.label}
                    </Typography>
                  ) : option.subtitle ? (
                    <Typography variant="caption" sx={{ display: "block" }}>
                      {option.subtitle}
                    </Typography>
                  ) : null}
                </Box>
              }
            >
              <Box sx={{ minWidth: 0, flex: 1 }}>
                <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, minWidth: 0 }}>
                  <Typography
                    variant="body2"
                    noWrap
                    sx={{ minWidth: 0, fontWeight: isVariant ? 400 : 600, fontSize: isVariant ? 13 : 14 }}
                  >
                    {option.label}
                  </Typography>
                  {/* The OOS tag sits right after the name; the name is what gets cut when space is short. */}
                  {option.outNow ? (
                    <Box
                      component="span"
                      sx={{
                        flexShrink: 0,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        height: 18,
                        px: 0.75,
                        borderRadius: "9px",
                        border: "1px solid",
                        borderColor: "warning.main",
                        color: "warning.main",
                        fontSize: 10.5,
                        fontWeight: 700,
                        letterSpacing: 0.3,
                        lineHeight: 1,
                      }}
                    >
                      OOS
                    </Box>
                  ) : null}
                </Box>
                {option.subtitle ? (
                  <Typography variant="caption" color="text.secondary" noWrap sx={{ display: "block" }}>
                    {option.subtitle}
                  </Typography>
                ) : null}
              </Box>
            </Tooltip>
            {/* The count has a fixed column on the right so the numbers line up in every row. */}
            <Typography
              variant="caption"
              color="text.secondary"
              sx={{ width: 30, flexShrink: 0, textAlign: "right", lineHeight: 1, alignSelf: "center" }}
            >
              {option.count > 0 ? `${nfInt.format(option.count)}x` : ""}
            </Typography>
          </Box>
        );
      }}
    />
  );
}

// `range` ({ start, end }) is owned by the page: the inventory table's lost revenue column uses it too.
function InventoryOosTrend({ brandKey, range, onRangeChange, selectedProduct = null, onSelectProduct, onClearProduct }) {
  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down("sm"));
  const [preferredGranularity, setPreferredGranularity] = useState(() => suggestGranularity(range.start, range.end));
  const [state, setState] = useState({ status: "idle", data: null });
  const [filterList, setFilterList] = useState({ loading: false, options: [] });

  const granularity = resolveGranularity(preferredGranularity, range.start, range.end);
  const productId = selectedProduct?.productId || null;
  const variantId = selectedProduct?.variantId || null;

  useEffect(() => {
    if (!brandKey) return undefined;
    const controller = new AbortController();
    setState((prev) => ({ status: "loading", data: prev.data }));
    getInventoryOosTrend(
      { brand_key: brandKey, start: range.start, end: range.end, granularity, product_id: productId, variant_id: variantId },
      { signal: controller.signal },
    ).then((resp) => {
      if (resp.aborted) return;
      if (resp.error) setState({ status: "failed", data: null });
      else setState({ status: "succeeded", data: resp });
    });
    return () => controller.abort();
  }, [brandKey, range.start, range.end, granularity, productId, variantId]);

  // The products and variants that went out of stock in the range, for the filter.
  useEffect(() => {
    if (!brandKey) return undefined;
    const controller = new AbortController();
    setFilterList((prev) => ({ ...prev, loading: true }));
    getInventoryOosOptions({ brand_key: brandKey, start: range.start, end: range.end }, { signal: controller.signal }).then((resp) => {
      if (resp.aborted) return;
      setFilterList({ loading: false, options: resp.error ? [] : buildFilterOptions(resp.products) });
    });
    return () => controller.abort();
  }, [brandKey, range.start, range.end]);

  const handleRange = useCallback((startDay, endDay) => {
    const next = clampRange(startDay.format("YYYY-MM-DD"), endDay.format("YYYY-MM-DD"), MAX_RANGE_DAYS);
    onRangeChange(next);
    setPreferredGranularity(suggestGranularity(next.start, next.end));
  }, [onRangeChange]);

  const data = state.data;
  const chartData = useMemo(() => toChartData(data?.buckets), [data]);
  const timezone = data?.timezone;

  // A brand whose database has no out-of-stock history has nothing to show: no empty card.
  if (data && data.available === false) return null;

  const summary = data?.summary;
  const hasAnyEvent = chartData.some((b) => b.new_oos > 0 || b.restocked > 0 || b.oos_count > 0);

  return (
    <Card variant="outlined">
      <CardContent sx={{ display: "flex", flexDirection: "column", gap: 2 }}>
        {/* Title on the left; date range and granularity stay together on the right and move below the title when there is no room. */}
        <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1.5, alignItems: "center", justifyContent: "space-between" }}>
          <Box sx={{ flex: "1 1 240px", minWidth: 0 }}>
            <Typography variant="h6" sx={{ fontWeight: 600, fontSize: "14.5px", letterSpacing: "-0.01em" }}>
              Out-of-stock
            </Typography>
            <Typography variant="caption" color="text.secondary">
              When variants went out of stock and when they came back{timezone ? ` (${timezone})` : ""}.
            </Typography>
          </Box>
          <Box
            sx={{
              display: "flex",
              flexWrap: { xs: "wrap", sm: "nowrap" },
              gap: 1,
              alignItems: "center",
              justifyContent: "flex-end",
              flex: { xs: "1 1 100%", sm: "0 1 auto" },
              minWidth: 0,
              maxWidth: "100%",
              "& > *": { flexShrink: 0 },
            }}
          >
            <FunnelDateRangePicker startDate={range.start} endDate={range.end} onApply={handleRange} />
            <FormControl size="small">
              <Select
                value={granularity}
                onChange={(event) => setPreferredGranularity(event.target.value)}
                inputProps={{ "aria-label": "Trend granularity" }}
                sx={{ height: 32, fontSize: 13, fontWeight: 500 }}
              >
                <MenuItem value="hourly" disabled={!hourlyAllowed(range.start, range.end)}>
                  Hourly
                </MenuItem>
                <MenuItem value="daily">Daily</MenuItem>
              </Select>
            </FormControl>
          </Box>
        </Box>

        {/* The filter has a row of its own: names and SKUs need the width, and the header keeps just date and granularity. */}
        <ProductFilter
          options={filterList.options}
          loading={filterList.loading}
          selection={selectedProduct}
          onChange={(selection) => (selection ? onSelectProduct?.(selection) : onClearProduct?.())}
        />

        {state.status === "failed" ? (
          <Typography variant="body2" color="error">
            Failed to load the out-of-stock trend.
          </Typography>
        ) : (
          <>
            <Box
              sx={{
                display: "flex",
                flexWrap: "wrap",
                border: "1px solid",
                borderColor: "divider",
                borderRadius: 2,
                "& > *:not(:first-of-type)": { borderLeft: { sm: "1px solid" }, borderColor: "divider" },
              }}
            >
              <Stat
                label="Out of stock now"
                value={summary ? nfInt.format(summary.currently_out_of_stock) : "-"}
                hint={outNowHint(summary, range, variantId ? "this variant" : productId ? "variants of this product" : "variants")}
              />
              <Stat
                label="Went out of stock"
                value={summary ? nfInt.format(summary.stock_outs_in_range) : "-"}
                hint={variantId ? "times, this variant" : productId ? "times, this product" : "in range"}
              />
              <Stat
                label="Back in stock"
                value={summary ? nfInt.format(summary.restocks_in_range) : "-"}
                hint={summary && summary.units_restocked ? `${nfInt.format(summary.units_restocked)} units` : "in range"}
              />
              <Stat
                label="Average time out"
                value={summary ? formatDuration(summary.avg_duration_minutes) : "-"}
                hint="for restocked variants"
              />
              {summary && summary.lost_revenue_available ? (
                <Stat
                  label="Est. revenue lost during OOS period"
                  basis={210}
                  title={LOST_REVENUE_TITLE}
                  {...lostRevenueStat(summary, variantId ? ", this variant" : productId ? ", this product" : "")}
                />
              ) : null}
            </Box>

            {state.status === "loading" && !data ? (
              <Skeleton variant="rounded" width="100%" height={260} />
            ) : !hasAnyEvent ? (
              <Box sx={{ height: 120, display: "flex", alignItems: "center", justifyContent: "center" }}>
                <Typography variant="body2" color="text.secondary">
                  No stock-outs in this range.
                </Typography>
              </Box>
            ) : (
              <Box sx={{ opacity: state.status === "loading" ? 0.5 : 1, transition: "opacity 0.2s" }}>
                <ChartLegend granularity={granularity} />
                <Box sx={{ width: "100%", height: 220 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    {OosChart({ data: chartData, granularity, isMobile, theme })}
                  </ResponsiveContainer>
                </Box>
              </Box>
            )}

            {productId || variantId ? <EpisodeList episodes={data?.episodes || []} timezone={timezone} /> : null}
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default memo(InventoryOosTrend);

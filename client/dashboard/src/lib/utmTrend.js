// Pure helpers of the trend graph under the UTM source funnel (no imports: loaded by `node --test`).

export const MAX_SERIES = 5;

export const TREND_METRICS = [
  { id: "sessions", label: "Sessions", read: (m) => m.sessions, kind: "count" },
  { id: "atc", label: "ATC sessions", read: (m) => m.atc, kind: "count" },
  { id: "orders", label: "Orders", read: (m) => m.orders, kind: "count" },
  { id: "sales", label: "Sales", read: (m) => m.sales, kind: "money" },
  { id: "cvr", label: "Conversion rate", read: (m) => m.cvr_percent, kind: "percent" },
];

// A selection is [{ name, slot }]; the slot picks the colour and stays with the source while it is selected.
// With nothing (still) selected the first listed row is plotted.
export function effectiveSelection(selection, allNames, firstListed) {
  const kept = (selection || []).filter((item) => allNames.includes(item.name));
  if (kept.length) return kept;
  return firstListed ? [{ name: firstListed, slot: 0 }] : [];
}

// At most MAX_SERIES, and never none.
export function toggleSelection(current, name) {
  if (current.some((item) => item.name === name)) {
    return current.length > 1 ? current.filter((item) => item.name !== name) : current;
  }
  if (current.length >= MAX_SERIES) return current;
  const used = new Set(current.map((item) => item.slot));
  let slot = 0;
  while (used.has(slot)) slot += 1;
  return [...current, { name, slot }];
}

const pad = (n) => String(n).padStart(2, "0");

function shortDate(date) {
  const parsed = new Date(`${date}T00:00:00Z`);
  return parsed.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
}

const valueOf = (point, metric) => (point ? Number(metric.read(point.metrics || {}) || 0) : null);

// One row per hour (or day) with a value per selected source: row.s<slot>. The compare period, when given, goes in
// row.compare: matched by hour in the hourly view and by position (1st day with 1st day) in the daily view.
export function buildChartRows({ series, comparePoints = null, metricId, granularity }) {
  const metric = TREND_METRICS.find((item) => item.id === metricId) || TREND_METRICS[0];
  const hourly = granularity === "hourly";
  const keyOf = (point) => (hourly ? Number(point.hour) : String(point.date));
  const keys = [...new Set(series.flatMap((entry) => entry.points.map(keyOf)))].sort((a, b) =>
    hourly ? a - b : a.localeCompare(b),
  );
  const lookups = series.map((entry) => ({ slot: entry.slot, map: new Map(entry.points.map((p) => [keyOf(p), p])) }));
  const compareByHour = hourly && comparePoints ? new Map(comparePoints.map((p) => [Number(p.hour), p])) : null;

  return keys.map((key, index) => {
    const row = { key, label: hourly ? `${pad(key)}:00` : shortDate(key) };
    lookups.forEach(({ slot, map }) => {
      row[`s${slot}`] = valueOf(map.get(key), metric);
    });
    if (comparePoints) {
      row.compare = valueOf(hourly ? compareByHour.get(key) : comparePoints[index], metric);
    }
    return row;
  });
}

// For the y axis: `wide` when one line peaks 10x (or more) above another, which flattens the smaller one on a linear
// axis. `ticks` are the round values of the log view: 0, 1, 3, 10, 30 ... (powers of ten only for large figures).
export function axisSpread(rows, keys) {
  const peaks = keys.map((key) => Math.max(0, ...rows.map((row) => Number(row[key]) || 0))).filter((peak) => peak > 0);
  const max = Math.max(0, ...peaks);
  const steps = max > 1000 ? [1] : [1, 3];
  const ticks = [0];
  for (let decade = 1; ticks[ticks.length - 1] < max || ticks.length < 2; decade *= 10) {
    for (const step of steps) {
      ticks.push(step * decade);
      if (step * decade >= max) break;
    }
  }
  return { wide: peaks.length > 1 && max / Math.min(...peaks) >= 10, ticks };
}

// Last completed hour in the store's timezone when any of the ranges ([start, end]) includes today, else null.
// Same rule as the dashboard trend graph (during the first hour of the day it stays at 0).
export function lastCompletedHour(ranges, timezone, now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone || "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const read = (type) => parts.find((part) => part.type === type)?.value;
  const today = `${read("year")}-${read("month")}-${read("day")}`;
  const includesToday = ranges.some(([start, end]) => start && start <= today && (end || start) >= today);
  return includesToday ? Math.max(0, Number(read("hour")) - 1) : null;
}

// Colour of a selection slot, shared by the chart lines and the table checkboxes.
export const slotColor = (tokens, slot) => tokens[`c${(slot % MAX_SERIES) + 1}`];

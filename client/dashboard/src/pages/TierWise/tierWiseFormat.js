// Pure helpers of the Tier-Wise Data panel. No imports, so `node --test` can load this file.
// A row is { state: "KA" | null, city, orders, gross_revenue, sessions, atc_sessions }; state null means it was not
// recognised, and gross_revenue null that the brand's table has no such column.

export const DASH = "—";

const percent = (part, whole) => (whole > 0 ? (part / whole) * 100 : null);

// Totals of some rows. CVR = orders ÷ sessions and ATC rate = ATC sessions ÷ sessions, both null without sessions.
export function totals(rows = []) {
  let orders = 0;
  let sessions = 0;
  let atcSessions = 0;
  let grossRevenue = 0;
  for (const row of rows) {
    grossRevenue = grossRevenue === null || row.gross_revenue === null ? null : grossRevenue + (row.gross_revenue || 0);
    orders += row.orders || 0;
    sessions += row.sessions || 0;
    atcSessions += row.atc_sessions || 0;
  }
  return { orders, grossRevenue, sessions, atcSessions, cvr: percent(orders, sessions), atcRate: percent(atcSessions, sessions) };
}

// The rows of the selection: a city, a state, or (nothing selected) all of India including unmapped rows.
export function selectRows(rows = [], { state = null, city = null } = {}) {
  if (!state) return rows;
  return rows.filter((row) => row.state === state && (city === null || row.city === city));
}

export const unmappedTotals = (rows = []) => totals(rows.filter((row) => !row.state));

// Cities that can be picked: those of one state, or of every state. Busiest first.
export function cityOptions(rows = [], state = null) {
  return rows
    .filter((row) => row.state && row.city && (!state || row.state === state))
    .sort((a, b) => b.orders - a.orders || b.sessions - a.sessions || a.city.localeCompare(b.city))
    .map((row) => ({ state: row.state, city: row.city }));
}

// A selection that no longer has data (another date range) falls back to its state.
export function validSelection(rows = [], { state = null, city = null } = {}) {
  if (city !== null && !rows.some((row) => row.state === state && row.city === city)) return { state, city: null };
  return { state, city };
}

const lookupKey = (name) => String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");

// Where a city's dot goes, from the district list of its state; null when the name is not known.
export function cityPoint(points, aliases, state, city) {
  const key = lookupKey(city);
  if (!state || !key) return null;
  return points[state]?.[key] || points[state]?.[aliases[state]?.[key]] || null;
}

export const titleCase = (value) => String(value || "").replace(/(^|[\s(/.-])([a-z])/g, (_, lead, letter) => lead + letter.toUpperCase());

export const formatCount = (value) => Number(value || 0).toLocaleString("en-IN");

export const formatRate = (value) => (value === null || value === undefined ? DASH : `${value.toFixed(2)}%`);

// The KPI cards, in the order they are shown. Each shades the map with its own colour, light (lowest) to dark
// (highest). `id` is the card; the ATC card is one of two metrics, picked by its rate / sessions toggle.
const AMBER = ["#fdecd6", "#e29a45", "#6e3600"];
export const METRICS = [
  { id: "sessions", key: "sessions", label: "Sessions", ramp: ["#dfeafb", "#5b8fdc", "#0d3472"] },
  { id: "atc", key: "atcRate", label: "ATC rate", ramp: AMBER, atcMode: "rate" },
  { id: "atc", key: "atcSessions", label: "ATC sessions", ramp: AMBER, atcMode: "sessions" },
  { id: "orders", key: "orders", label: "Orders", ramp: ["#dcf2e5", "#4fae80", "#07492c"] },
  { id: "cvr", key: "cvr", label: "CVR", ramp: ["#ece5fa", "#9479d4", "#38197a"] },
  { id: "grossRevenue", key: "grossRevenue", label: "Gross revenue", ramp: ["#fce4ee", "#d8659a", "#72103f"] },
];

// The five cards for an ATC mode ("rate" or "sessions").
export const metricsFor = (atcMode = "rate") => METRICS.filter((metric) => !metric.atcMode || metric.atcMode === atcMode);

// `money` writes an amount in the brand's currency.
export function formatMetric(key, value, money = formatCount) {
  if (key === "cvr" || key === "atcRate") return value === null || value === undefined ? DASH : formatRate(value);
  if (key === "grossRevenue") return value === null || value === undefined ? DASH : money(value);
  return formatCount(value);
}

// Totals of every state that has rows, by state code. Unmapped rows belong to no state.
export function stateTotals(rows = []) {
  const grouped = {};
  for (const row of rows) if (row.state) (grouped[row.state] ||= []).push(row);
  return Object.fromEntries(Object.entries(grouped).map(([code, list]) => [code, totals(list)]));
}

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

// The colour at t (0 = lightest, 1 = darkest) on a three-stop ramp.
export function rampColor(ramp, t) {
  const at = Math.max(0, Math.min(1, t)) * (ramp.length - 1);
  const low = Math.min(Math.floor(at), ramp.length - 2);
  const from = channels(ramp[low]);
  const to = channels(ramp[low + 1]);
  const mix = from.map((value, i) => Math.round(value + (to[i] - value) * (at - low)));
  return `#${mix.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
}

// How to shade the map for one KPI. A state without a value (no rows, or CVR without sessions) gets no colour, and
// nothing is shaded when no state is above zero: a scale from 0 to 0 would look like data.
// The square root keeps the order of the states but spreads out the many small ones, which one very large state
// would otherwise leave all equally pale.
export function shadeStates(byState, key) {
  const metric = METRICS.find((m) => m.key === key) || METRICS[0];
  const entries = Object.entries(byState)
    .map(([code, data]) => [code, data[metric.key]])
    .filter(([, value]) => value !== null);
  const values = entries.map(([, value]) => value);
  if (!values.some((value) => value > 0)) return { metric, colors: {}, min: null, max: null };
  const min = Math.min(...values);
  const max = Math.max(...values);
  const share = (value) => (max > min ? Math.sqrt((value - min) / (max - min)) : 1);
  const colors = Object.fromEntries(entries.map(([code, value]) => [code, rampColor(metric.ramp, share(value))]));
  return { metric, colors, min, max };
}

// What the table under the map lists: every state (and the sessions and orders that have none), or, once a state is
// picked, its cities. A row carries the same totals as a card: { orders, grossRevenue, sessions, atcSessions, cvr, atcRate }.
export function tableRows(rows = [], { state = null, city = null } = {}, names = {}) {
  if (!state) {
    const list = Object.entries(stateTotals(rows)).map(([code, data]) => ({
      id: `s:${code}`,
      kind: "state",
      state: code,
      city: null,
      name: names[code] || code,
      ...data,
    }));
    if (rows.some((row) => !row.state)) {
      list.push({ id: "unmapped", kind: "unmapped", state: null, city: null, name: "Not mapped to a state", ...unmappedTotals(rows) });
    }
    return { level: "state", rows: list };
  }
  const cities = new Map();
  for (const row of rows) if (row.state === state) (cities.get(row.city) || cities.set(row.city, []).get(row.city)).push(row);
  const list = [...cities].map(([name, group]) => ({
    id: `c:${state}|${name}`,
    kind: "city",
    state,
    city: name,
    name: titleCase(name) || "Unknown",
    selected: name === city,
    ...totals(group),
  }));
  return { level: "city", rows: list };
}

// Sorted copy: names alphabetically, numbers by value; a row without a value (e.g. no sessions for a rate) goes last
// whichever way it is sorted.
export function sortTableRows(list = [], key = "orders", direction = "desc") {
  const factor = direction === "asc" ? 1 : -1;
  return [...list].sort((a, b) => {
    const left = a[key];
    const right = b[key];
    if (left === null || left === undefined) return right === null || right === undefined ? 0 : 1;
    if (right === null || right === undefined) return -1;
    if (typeof left === "string" || typeof right === "string") return String(left).localeCompare(String(right)) * factor;
    return (left - right) * factor;
  });
}

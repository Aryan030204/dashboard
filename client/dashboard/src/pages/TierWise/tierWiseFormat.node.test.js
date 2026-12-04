// Run with: node --test src/pages/TierWise/tierWiseFormat.node.test.js
import test from "node:test";
import assert from "node:assert/strict";
import {
  DASH,
  METRICS,
  cityOptions,
  cityPoint,
  formatCount,
  formatMetric,
  formatRate,
  metricsFor,
  sortTableRows,
  tableRows,
  rampColor,
  shadeStates,
  stateTotals,
  selectRows,
  titleCase,
  totals,
  unmappedTotals,
  validSelection,
} from "./tierWiseFormat.js";
import { MAP_STATES, MAP_VIEWBOX } from "./indiaMap.js";
import { DISTRICT_ALIASES, DISTRICT_POINTS } from "./indiaDistricts.js";

const row = (state, city, orders, sessions, atc) => ({ state, city, orders, sessions, atc_sessions: atc });
const ROWS = [
  row("KA", "bangalore", 10, 400, 40),
  row("KA", "mysore", 2, 0, 0),
  row("MH", "pune", 20, 100, 25),
  row(null, "somewhere", 3, 50, 5),
];

test("totals and rates", () => {
  assert.deepEqual(totals(selectRows(ROWS, { state: "KA" })), { orders: 12, grossRevenue: 0, sessions: 400, atcSessions: 40, cvr: 3, atcRate: 10 });
  const noSessions = totals(selectRows(ROWS, { state: "KA", city: "mysore" }));
  assert.equal(noSessions.cvr, null);
  assert.equal(noSessions.atcRate, null);
  assert.deepEqual(totals([]), { orders: 0, grossRevenue: 0, sessions: 0, atcSessions: 0, cvr: null, atcRate: null });
});

test("All India includes unmapped rows; a state does not", () => {
  assert.equal(totals(selectRows(ROWS)).orders, 35);
  assert.equal(unmappedTotals(ROWS).orders, 3);
  assert.equal(totals(selectRows(ROWS, { state: "MH" })).orders, 20);
});

test("city options are per state, busiest first, without unmapped cities", () => {
  assert.deepEqual(cityOptions(ROWS).map((o) => o.city), ["pune", "bangalore", "mysore"]);
  assert.deepEqual(cityOptions(ROWS, "KA"), [{ state: "KA", city: "bangalore" }, { state: "KA", city: "mysore" }]);
});

test("a city without data in the new range falls back to its state", () => {
  assert.deepEqual(validSelection(ROWS, { state: "KA", city: "hubli" }), { state: "KA", city: null });
  assert.deepEqual(validSelection(ROWS, { state: "KA", city: "mysore" }), { state: "KA", city: "mysore" });
  assert.deepEqual(validSelection(ROWS, { state: null, city: null }), { state: null, city: null });
});

test("formatting", () => {
  assert.equal(formatCount(1234567), "12,34,567");
  assert.equal(formatRate(2.456), "2.46%");
  assert.equal(formatRate(0), "0.00%");
  assert.equal(formatRate(null), DASH);
  assert.equal(titleCase("north east"), "North East");
});

test("city dots: district names, other spellings, and none when unknown", () => {
  const at = (state, city) => cityPoint(DISTRICT_POINTS, DISTRICT_ALIASES, state, city);
  for (const [state, city] of [["KA", "bangalore"], ["KA", "mysore"], ["HR", "gurgaon"], ["UP", "noida"], ["DL", "north east"], ["TN", "tiruvallur"], ["MH", "pune"]]) {
    assert.ok(at(state, city), `${state} ${city}`);
  }
  assert.deepEqual(at("KA", "bangalore"), at("KA", "Bengaluru Urban"));
  assert.equal(at("KA", "atlantis"), null);
  assert.equal(at(null, "pune"), null);
});

test("the map has all 36 states and union territories inside its view box", () => {
  assert.equal(MAP_STATES.length, 36);
  assert.equal(new Set(MAP_STATES.map((s) => s.code)).size, 36);
  assert.deepEqual(Object.keys(DISTRICT_POINTS).sort(), MAP_STATES.map((s) => s.code).sort());
  const [, , width, height] = MAP_VIEWBOX.split(" ").map(Number);
  for (const state of MAP_STATES) {
    assert.ok(state.d.startsWith("M"), state.code);
    const [x, y] = state.centre;
    assert.ok(x > 0 && x < width && y > 0 && y < height, state.code);
  }
});

test("state totals leave unmapped rows out", () => {
  const byState = stateTotals(ROWS);
  assert.deepEqual(Object.keys(byState).sort(), ["KA", "MH"]);
  assert.equal(byState.KA.orders, 12);
});

test("each KPI has its own ramp, and every ramp gets darker", () => {
  assert.equal(new Set(METRICS.map((m) => m.ramp.join())).size, 5);
  const light = (hex) => [1, 3, 5].reduce((sum, i) => sum + parseInt(hex.slice(i, i + 2), 16), 0);
  for (const metric of METRICS) {
    const steps = [0, 0.25, 0.5, 0.75, 1].map((t) => light(rampColor(metric.ramp, t)));
    assert.deepEqual([...steps].sort((a, b) => b - a), steps, metric.key);
  }
  assert.equal(rampColor(METRICS[0].ramp, 0), METRICS[0].ramp[0]);
  assert.equal(rampColor(METRICS[0].ramp, 1), METRICS[0].ramp[2]);
});

const ramp = (key) => METRICS.find((m) => m.key === key).ramp;

test("the highest state is darkest and the lowest lightest, per KPI", () => {
  const byState = stateTotals(ROWS);
  const orders = shadeStates(byState, "orders");
  assert.deepEqual([orders.min, orders.max], [12, 20]);
  assert.equal(orders.colors.MH, ramp("orders")[2]);
  assert.equal(orders.colors.KA, ramp("orders")[0]);
  const sessions = shadeStates(byState, "sessions");
  assert.equal(sessions.colors.KA, ramp("sessions")[2]);
  assert.equal(sessions.colors.MH, ramp("sessions")[0]);
});

test("no value means no colour; equal values share one", () => {
  const byState = stateTotals([row("KA", "a", 5, 0, 0), row("MH", "b", 5, 100, 1)]);
  assert.deepEqual(Object.keys(shadeStates(byState, "cvr").colors), ["MH"]);
  const equal = shadeStates(byState, "orders");
  assert.equal(equal.colors.KA, equal.colors.MH);
  const nothing = { metric: METRICS.find((m) => m.key === "orders"), colors: {}, min: null, max: null };
  assert.deepEqual(shadeStates({}, "orders"), nothing);
  // every order unmapped: states have sessions but no orders
  const unmappedOrders = stateTotals([row("KA", "a", 0, 50, 5), row(null, "b", 9, 0, 0)]);
  assert.deepEqual(shadeStates(unmappedOrders, "orders"), nothing);
  assert.deepEqual(shadeStates(unmappedOrders, "cvr").colors, {});
  assert.deepEqual(Object.keys(shadeStates(unmappedOrders, "sessions").colors), ["KA"]);
});

test("gross revenue adds up, shades the map, and is blank when the table has none", () => {
  const rows = [{ ...row("KA", "a", 1, 10, 1), gross_revenue: 100.5 }, { ...row("MH", "b", 1, 10, 1), gross_revenue: 900 }];
  assert.equal(totals(rows).grossRevenue, 1000.5);
  const ramp = METRICS.find((m) => m.key === "grossRevenue").ramp;
  assert.equal(shadeStates(stateTotals(rows), "grossRevenue").colors.MH, ramp[2]);
  const none = rows.map((r) => ({ ...r, gross_revenue: null }));
  assert.equal(totals(none).grossRevenue, null);
  assert.deepEqual(shadeStates(stateTotals(none), "grossRevenue").colors, {});
  assert.equal(formatMetric("grossRevenue", null), DASH);
  assert.equal(formatMetric("grossRevenue", 5, (v) => `Rs ${v}`), "Rs 5");
});

test("the cards run Sessions, ATC, Orders, CVR, Gross revenue, and the ATC card is a rate or sessions", () => {
  assert.deepEqual(metricsFor("rate").map((m) => m.key), ["sessions", "atcRate", "orders", "cvr", "grossRevenue"]);
  assert.deepEqual(metricsFor("sessions").map((m) => m.key), ["sessions", "atcSessions", "orders", "cvr", "grossRevenue"]);
  assert.deepEqual(metricsFor().map((m) => m.id), ["sessions", "atc", "orders", "cvr", "grossRevenue"]);
  assert.equal(formatMetric("atcRate", 5.5), "5.50%");
  assert.equal(formatMetric("atcRate", null), DASH);
});

test("the map can be shaded by ATC rate", () => {
  const shades = shadeStates(stateTotals(ROWS), "atcRate");
  assert.equal(shades.metric.label, "ATC rate");
  assert.equal(shades.max, 25);
  assert.ok(shades.colors.MH);
});

test("the table lists the states, then the cities of a picked state", () => {
  const names = { KA: "Karnataka", MH: "Maharashtra" };
  const states = tableRows(ROWS, {}, names);
  assert.equal(states.level, "state");
  assert.deepEqual(states.rows.map((r) => [r.kind, r.name, r.orders]), [
    ["state", "Karnataka", 12],
    ["state", "Maharashtra", 20],
    ["unmapped", "Not mapped to a state", 3],
  ]);
  const cities = tableRows(ROWS, { state: "KA", city: "mysore" }, names);
  assert.equal(cities.level, "city");
  assert.deepEqual(cities.rows.map((r) => [r.name, r.orders, r.selected]), [["Bangalore", 10, false], ["Mysore", 2, true]]);
  assert.equal(tableRows(ROWS.filter((r) => r.state), {}, names).rows.some((r) => r.kind === "unmapped"), false);
});

test("table sorting puts rows without a value last in both directions", () => {
  const list = [{ name: "b", atcRate: 5 }, { name: "a", atcRate: null }, { name: "c", atcRate: 9 }];
  assert.deepEqual(sortTableRows(list, "atcRate", "desc").map((r) => r.name), ["c", "b", "a"]);
  assert.deepEqual(sortTableRows(list, "atcRate", "asc").map((r) => r.name), ["b", "c", "a"]);
  assert.deepEqual(sortTableRows(list, "name", "asc").map((r) => r.name), ["a", "b", "c"]);
});

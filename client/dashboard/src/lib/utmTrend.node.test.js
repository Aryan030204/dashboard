// Run with: node --test src/lib/utmTrend.node.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { MAX_SERIES, buildChartRows, effectiveSelection, toggleSelection } from "./utmTrend.js";

const names = ["google", "direct", "ig", "a", "b", "c"];

test("the first listed source is plotted until something is picked", () => {
  assert.deepEqual(effectiveSelection(null, names, "google"), [{ name: "google", slot: 0 }]);
  assert.deepEqual(effectiveSelection([{ name: "gone", slot: 2 }], names, "direct"), [{ name: "direct", slot: 0 }]);
  assert.deepEqual(effectiveSelection([{ name: "ig", slot: 3 }], names, "google"), [{ name: "ig", slot: 3 }]);
  assert.deepEqual(effectiveSelection(null, [], undefined), []);
});

test("colours stay with their source; never none, never more than the limit", () => {
  let selection = [{ name: "google", slot: 0 }];
  assert.equal(toggleSelection(selection, "google"), selection);
  selection = toggleSelection(toggleSelection(selection, "direct"), "ig");
  selection = toggleSelection(selection, "direct");
  assert.deepEqual(selection, [{ name: "google", slot: 0 }, { name: "ig", slot: 2 }]);
  selection = toggleSelection(selection, "a");
  assert.equal(selection.at(-1).slot, 1);
  selection = toggleSelection(toggleSelection(selection, "b"), "c");
  assert.equal(selection.length, MAX_SERIES);
  assert.equal(toggleSelection(selection, "direct"), selection);
});

test("hourly rows are matched by hour, with the compare period", () => {
  const point = (hour, sessions) => ({ hour, metrics: { sessions } });
  const rows = buildChartRows({
    series: [
      { slot: 0, points: [point(0, 5), point(1, 7)] },
      { slot: 1, points: [point(1, 2)] },
    ],
    comparePoints: [point(0, 4), point(1, 9), point(2, 100)],
    metricId: "sessions",
    granularity: "hourly",
  });
  assert.deepEqual(rows, [
    { key: 0, label: "00:00", s0: 5, s1: null, compare: 4 },
    { key: 1, label: "01:00", s0: 7, s1: 2, compare: 9 },
  ]);
});

test("daily rows compare by position and read the chosen metric", () => {
  const day = (date, cvr_percent) => ({ date, metrics: { cvr_percent } });
  const rows = buildChartRows({
    series: [{ slot: 2, points: [day("2026-12-01", 1.5), day("2026-12-02", 2)] }],
    comparePoints: [day("2026-11-24", 1), day("2026-11-25", 3)],
    metricId: "cvr",
    granularity: "daily",
  });
  assert.deepEqual(rows.map((r) => [r.label, r.s2, r.compare]), [["1 Dec", 1.5, 1], ["2 Dec", 2, 3]]);
});

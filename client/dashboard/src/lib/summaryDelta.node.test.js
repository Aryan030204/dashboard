// Run with: node --test src/lib/summaryDelta.node.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { deltaFrom, rateDelta } from "./summaryDelta.js";

test("no previous value stays null instead of becoming 0%", () => {
  assert.deepEqual(deltaFrom({ diff_pct: null, direction: "up" }), { diff_pct: null, direction: "up" });
  assert.deepEqual(deltaFrom(undefined), { diff_pct: null, direction: "flat" });
  assert.equal(deltaFrom({ diff_pct: null, basis: "full_day" }).direction, "full_day");
});

test("a rate delta compares the rates, not the counts", () => {
  // 2 of 10 now (20%) against 4 of 40 (10%): the count halved but the rate doubled
  const out = rateDelta({ value: 2, previous: 4 }, { value: 10, previous: 40 });
  assert.equal(Math.round(out.diff_pct), 100);
  assert.equal(out.direction, "up");
});

test("a rate with nothing to compare with has no percentage", () => {
  assert.equal(rateDelta({ value: 1, previous: 0 }, { value: 10, previous: 0 }).diff_pct, null);
  assert.equal(rateDelta({ value: 1, previous: 0 }, { value: 10, previous: 20 }).diff_pct, null);
  assert.equal(rateDelta({ value: 0, previous: 0 }, { value: 10, previous: 20 }).diff_pct, 0);
});

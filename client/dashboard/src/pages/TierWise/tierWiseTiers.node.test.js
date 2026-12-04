// Run with: node --test src/pages/TierWise/tierWiseTiers.node.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { cityTier, isUnlistedCity, groupByTier, tierLabel, tierRows } from "./tierWiseTiers.js";

test("listed cities and their other spellings have a tier, whatever the case or punctuation", () => {
  assert.equal(cityTier("bengaluru", "KA"), 1);
  assert.equal(cityTier("Bangalore", "KA"), 1);
  assert.equal(cityTier("navi mumbai", "MH"), 2);
  assert.equal(cityTier("kalyan-dombivli", "MH"), 2);
  assert.equal(cityTier("ahmed nagar", "MH"), 3);
  assert.equal(cityTier("agra", null), 2);
});

test("state rules: Delhi and Goa as a whole, Aurangabad only in Maharashtra", () => {
  assert.equal(cityTier("west delhi", "DL"), 1);
  assert.equal(cityTier("panaji", "GA"), 2);
  assert.equal(cityTier("aurangabad", "MH"), 2);
  assert.equal(cityTier("aurangabad", "BR"), 3);
});

test("cities on no list, and blank or unknown ones, count as Tier 3", () => {
  for (const city of ["somewhere", "unknown", "", null]) {
    assert.equal(cityTier(city, "KA"), 3);
    assert.equal(isUnlistedCity(city, "KA"), true);
  }
  assert.equal(isUnlistedCity("ahmednagar", "MH"), false);
  assert.equal(isUnlistedCity("pune", "MH"), false);
});

test("filtering and grouping by tier", () => {
  const rows = [{ state: "MH", city: "pune" }, { state: "UP", city: "agra" }, { state: "UP", city: "x" }];
  assert.equal(tierRows(rows, null), rows);
  assert.deepEqual(tierRows(rows, 2), [rows[1]]);
  assert.deepEqual(groupByTier(rows).map((g) => [tierLabel(g.tier), g.rows.length]), [["Tier 1", 1], ["Tier 2", 1], ["Tier 3", 1]]);
});


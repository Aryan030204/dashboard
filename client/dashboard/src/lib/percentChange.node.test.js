// Run with: node --test src/lib/percentChange.node.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { percentChange } from "./percentChange.js";

test("change against the previous window", () => {
  assert.equal(percentChange(110, 100), 10);
  assert.equal(percentChange(50, 100), -50);
  assert.equal(percentChange(100, 100), 0);
});

test("no previous value means no change to show", () => {
  assert.equal(percentChange(5, 0), null);
  assert.equal(percentChange(5, undefined), null);
  assert.equal(percentChange(undefined, 5), null);
});

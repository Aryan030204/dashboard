// Run with: node --test src/lib/sameTimeSplit.node.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { fetchSameTimeSplit, storeClock } from "./sameTimeSplit.js";

const fake = (calls) => async (args) => {
  calls.push(args);
  if (args.hour_lte === undefined) return { cod_orders: 100, total: 100, timezone: "Asia/Kolkata" };
  const n = args.hour_lte === 12 ? 30 : args.hour_lte === 11 ? 20 : 8;
  return { cod_orders: n, total: n, timezone: "Asia/Kolkata" };
};

test("only the last day is cut; the running hour is scaled", async () => {
  const calls = [];
  const out = await fetchSameTimeSplit(fake(calls), { start: "2026-11-22", end: "2026-11-24" }, { hour: 12, minute: 30 });
  assert.equal(out.cod_orders, 125); // 100 for the earlier days + 20 completed + half of the next 10
  assert.equal(out.timezone, "Asia/Kolkata");
  assert.deepEqual(calls[0], { start: "2026-11-22", end: "2026-11-23" });
  assert.deepEqual(calls.slice(1).map((c) => [c.start, c.end, c.hour_lte]), [
    ["2026-11-24", "2026-11-24", 12],
    ["2026-11-24", "2026-11-24", 11],
  ]);
});

test("a single day just after midnight", async () => {
  const calls = [];
  const out = await fetchSameTimeSplit(fake(calls), { start: "2026-11-30", end: "2026-11-30" }, { hour: 0, minute: 30 });
  assert.equal(calls.length, 1);
  assert.equal(out.total, 4);
});

test("clock in the store timezone", () => {
  assert.deepEqual(storeClock("Asia/Kolkata", new Date("2026-03-31T07:00:00Z")), { hour: 12, minute: 30 });
  assert.deepEqual(storeClock("Asia/Kolkata", new Date("2026-03-30T18:45:00Z")), { hour: 0, minute: 15 });
});

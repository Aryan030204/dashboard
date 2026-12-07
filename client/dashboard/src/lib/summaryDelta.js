// The change figure of a KPI card, from the dashboard summary's metric objects.
// Keep this file free of imports other than percentChange (loaded by `node --test`).
import { percentChange } from "./percentChange.js";

// diff_pct stays null when there is nothing to compare with (the card shows "—", not 0% or +100%).
// direction "full_day": the previous figure is a whole day and cannot be compared while today is running.
export function deltaFrom(metric) {
  return {
    diff_pct: metric?.diff_pct ?? null,
    direction: metric?.basis === "full_day" ? "full_day" : metric?.direction ?? "flat",
  };
}

const rate = (count, orders) => (Number(orders) > 0 ? Number(count || 0) / Number(orders) : null);

// Cancellation / refund RATE: the change between the two rates shown, not between the two order counts.
export function rateDelta(countMetric, ordersMetric) {
  const current = rate(countMetric?.value, ordersMetric?.value);
  const previous = rate(countMetric?.previous, ordersMetric?.previous);
  if (current == null || previous == null) return { diff_pct: null, direction: "flat" };
  const diffPct = previous > 0 ? percentChange(current, previous) : current === 0 ? 0 : null;
  const diff = current - previous;
  return { diff_pct: diffPct, direction: diff > 1e-9 ? "up" : diff < -1e-9 ? "down" : "flat" };
}

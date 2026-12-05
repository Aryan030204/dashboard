// % change from a previous value to a current one, or null when there is nothing to compare with (no previous value).
// Keep this file free of imports (loaded by `node --test`).
export function percentChange(current, previous) {
  const curr = Number(current);
  const prev = Number(previous);
  if (!Number.isFinite(curr) || !Number.isFinite(prev) || prev <= 0) return null;
  return ((curr - prev) / prev) * 100;
}

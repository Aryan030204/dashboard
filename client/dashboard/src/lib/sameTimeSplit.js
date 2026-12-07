// Payment-split figures of a previous period cut at the same time of day.
// Keep this file free of imports (loaded by `node --test`).

// Adds responses field by field, each times its weight: [[response, 1], [other, 0.5]]. Non-numbers are kept
// from the first response that has them (timezone, the "unavailable" flag).
export function addWeighted(parts) {
  const out = {};
  for (const [response, weight] of parts) {
    for (const [key, value] of Object.entries(response || {})) {
      if (typeof value === "number") out[key] = (out[key] || 0) + value * weight;
      else if (out[key] === undefined) out[key] = value;
    }
  }
  return out;
}

// Hour and minute of `now` in the store's timezone.
export function storeClock(timezone, now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone || "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const read = (type) => Number(parts.find((part) => part.type === type)?.value || 0);
  return { hour: read("hour"), minute: read("minute") };
}

// Every day in full except the last one, which stops now: the completed hours plus the running hour scaled by the
// minutes gone. fetchSplit({ start, end, hour_lte? }) is one split request.
export async function fetchSameTimeSplit(fetchSplit, range, { hour, minute }) {
  const lastDay = range.end;
  const dayBefore = new Date(Date.parse(`${lastDay}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const [head, upToNow, completed] = await Promise.all([
    range.start < lastDay ? fetchSplit({ start: range.start, end: dayBefore }) : null,
    fetchSplit({ start: lastDay, end: lastDay, hour_lte: hour }),
    hour > 0 ? fetchSplit({ start: lastDay, end: lastDay, hour_lte: hour - 1 }) : null,
  ]);
  const fraction = minute / 60;
  const merged = addWeighted([[head, 1], [completed, 1 - fraction], [upToNow, fraction]]);
  // order counts are whole numbers
  for (const key of Object.keys(merged)) {
    if (key === "total" || key.endsWith("_orders")) merged[key] = Math.round(merged[key]);
  }
  return merged;
}

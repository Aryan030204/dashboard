// Brand-timezone <-> UTC helpers for the DATETIME columns the pipelines write in UTC (no date library here).

// Offset of `timezone` from UTC at the instant `utcMs`, in milliseconds (positive east of UTC).
function zoneOffsetMs(utcMs, timezone) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  })
    .formatToParts(new Date(utcMs))
    .reduce((acc, p) => {
      if (p.type !== "literal") acc[p.type] = Number(p.value);
      return acc;
    }, {});
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return asUtc - Math.floor(utcMs / 1000) * 1000;
}

// The UTC instant at which the wall clock in `timezone` reads `dateStr` at `hour`:00.
function localToUtcMs(dateStr, hour, timezone) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d, hour, 0, 0);
  const first = guess - zoneOffsetMs(guess, timezone);
  const second = guess - zoneOffsetMs(first, timezone);
  return second;
}

const pad2 = (n) => String(n).padStart(2, "0");

// "2026-11-03 22:09:19" (UTC, as written by the pipeline) -> epoch ms, or null.
function parseDbUtc(value) {
  if (value === null || value === undefined || value === "") return null;
  const ms = Date.parse(`${String(value).replace(" ", "T")}Z`);
  return Number.isFinite(ms) ? ms : null;
}

// epoch ms -> "2026-11-03 22:09:19" for use as a query parameter against the UTC columns.
function toDbUtc(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}:${pad2(d.getUTCSeconds())}`;
}

module.exports = { pad2, zoneOffsetMs, localToUtcMs, parseDbUtc, toDbUtc };

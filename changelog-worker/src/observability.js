const prom = require("prom-client");
const prefix = "shopify_changelog_";

function instrument() {
  const registry = new prom.Registry();
  const histogram = (name, labelNames = []) => new prom.Histogram({ name: prefix + name, help: name, labelNames, registers: [registry] });
  const gauge = (name, labelNames = []) => new prom.Gauge({ name: prefix + name, help: name, labelNames, registers: [registry] });
  const counter = (name, labelNames = []) => new prom.Counter({ name: prefix + name, help: name, labelNames, registers: [registry] });
  const outcomes = counter("worker_outcomes_total", ["outcome"]);
  const diffs = counter("diffs_total");
  const noops = counter("noop_total");
  const failures = counter("snapshot_failures_total");
  const parked = counter("parked_total");
  const reconciliation = counter("reconciliation_failures_total", ["job"]);
  const themeFailures = counter("theme_scan_failures_total");
  const scans = histogram("theme_scan_seconds");
  const latency = histogram("shopify_request_seconds", ["operation", "outcome"]);
  const throttled = counter("shopify_throttled_total");
  const consumerLag = gauge("consumer_lag_records", ["partition"]);
  const oldest = gauge("oldest_unprocessed_seconds");
  const parkedAge = gauge("oldest_parked_seconds");
  const parkedCount = gauge("parked_pending");
  const baselineAge = gauge("oldest_baseline_seconds");
  const reconciliationAge = gauge("reconciliation_age_seconds", ["job"]);
  const processing = new Map();
  let durableAge = 0;
  return {
    registry,
    shopify(operation, outcome, seconds) {
      latency.labels(operation, outcome).observe(seconds);
      if (outcome === "throttled") throttled.inc();
    },
    record(outcome, data, count = 1) {
      if (outcome === "kafka") {
        consumerLag.labels(String(data.partition)).set(Math.max(0, data.lag));
        if (data.age) processing.set(data.partition, Date.now() - data.age * 1000);
        else processing.delete(data.partition);
        return;
      }
      if (outcome === "theme_scan") { scans.observe(count); return; }
      outcomes.labels(outcome).inc(count);
      if (outcome === "diff") diffs.inc(count);
      if (outcome === "noop") noops.inc(count);
      if (outcome === "worker_retry") failures.inc();
      if (outcome === "parked" || outcome === "invalid_envelope") parked.inc();
      if (outcome === "reconcile_failure") reconciliation.labels(data.sync_kind).inc();
      if (outcome === "theme_scan_failure") themeFailures.inc();
      if (outcome !== "noop") console.log(JSON.stringify({ component: "shopify-changelog", outcome,
        tenant_id: data.tenant_id, shop: data.shop_domain, delivery_id: data.delivery_id, resource_id: data.resource_id,
        event_id: data.event_id, topic: data.topic, resource_type: data.resource_type, job: data.sync_kind,
        partition: data.partition, offset: data.offset, code: data.code, count }));
    },
    lag(ends, offsets) {
      for (const { partition, offset, high, low } of ends) {
        const committed = offsets.find((row) => row.partition === partition)?.offset;
        const first = committed && committed !== "-1" ? committed : low || "0";
        const lag = Math.max(0, Number(BigInt(high || offset) - BigInt(first)));
        consumerLag.labels(String(partition)).set(lag);
        if (!lag) processing.delete(partition);
      }
    },
    db([receipts, jobs]) {
      const pending = receipts.filter((row) => row.status !== "parked");
      durableAge = Math.max(0, ...pending.map((row) => Number(row.age)));
      oldest.set(Math.max(durableAge, ...[...processing.values()].map((start) => (Date.now() - start) / 1000)));
      const stuck = receipts.find((row) => row.status === "parked");
      parkedAge.set(Number(stuck?.age || 0));
      parkedCount.set(Number(stuck?.count || 0));
      baselineAge.set(Math.max(0, ...jobs.filter((row) => row.sync_kind === "baseline" && row.status !== "ready").map((row) => Number(row.age))));
      for (const row of jobs.filter((entry) => entry.sync_kind !== "baseline")) {
        reconciliationAge.labels(row.sync_kind).set(Number(row.age));
      }
    },
  };
}

async function registerHealth(settings) {
  try {
    await fetch(settings.registrationUrl, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ serviceName: "changelog-worker", baseUrl: "http://changelog-worker:" + settings.port,
        healthEndpoint: "/health", dependencies: ["mysql", "kafka"],
        endpoints: [{ path: "/health", method: "GET", critical: true, intervalSeconds: 60, successStatusFamily: "2xx" },
          { path: "/ready", method: "GET", critical: true, intervalSeconds: 60, successStatusFamily: "2xx" }] }),
      signal: AbortSignal.timeout(2000),
    });
  } catch { console.warn("Changelog health registration unavailable"); }
}
module.exports = { instrument, registerHealth };

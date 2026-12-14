const http = require("node:http");
const { Kafka, logLevel } = require("kafkajs");
const mysql = require("mysql2/promise");
const { SHOPIFY_TOPIC } = require("../../events-service/contracts/shopify-change-v1");
const { config } = require("./config");
const { createRepo } = require("./repo");
const { createShopifyClient } = require("./shopifyClient");
const { createProcessor } = require("./processor");
const { createBatchHandler } = require("./consumer");
const { createScheduler } = require("./scheduler");
const { onboardRemaining } = require("./startupOnboarding");
const { instrument, registerHealth } = require("./observability");

async function start(settings = config()) {
  const metrics = instrument();
  const stop = new AbortController();
  let ready = false;
  const server = http.createServer((req, res) => {
    if (req.url === "/health") return res.end(settings.enabled ? "ok" : "disabled");
    if (req.url === "/ready") {
      res.statusCode = ready ? 200 : 503;
      return res.end(ready ? "ready" : "unavailable");
    }
    if (req.url === "/metrics" && settings.metricsToken && req.headers.authorization === "Bearer " + settings.metricsToken) {
      void metrics.registry.metrics().then((body) => {
        res.setHeader("content-type", metrics.registry.contentType);
        res.end(body);
      }, () => { res.statusCode = 500; res.end(); });
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  if (!settings.enabled) {
    console.warn("Changelog worker is disabled (SHOPIFY_CHANGELOG_WORKER_ENABLED is not true); no changes are processed");
    server.listen(settings.port);
    for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => server.close());
    return;
  }
  if (!settings.db.host || !settings.db.user || !settings.db.database || !settings.credentialKey) {
    throw new Error("Changelog worker configuration is incomplete");
  }

  const pool = mysql.createPool(settings.db);
  const repo = createRepo(pool, { retentionDays: settings.retentionDays });
  const kafka = new Kafka({ clientId: "shopify-changelog-worker", brokers: settings.brokers, logLevel: logLevel.NOTHING });
  const consumer = kafka.consumer({ groupId: settings.groupId, allowAutoTopicCreation: false });
  const admin = kafka.admin();
  const client = createShopifyClient(settings, { record: metrics.shopify });
  const processor = createProcessor(repo, client, metrics.record);
  const scheduler = createScheduler(repo, processor, settings, metrics.record);
  const wait = (ms) => require("node:timers/promises").setTimeout(ms, undefined, { signal: stop.signal }).catch(() => {});
  let schedulerTask;
  let lastProbe = 0;
  let lastPrune = 0;
  let joined = false;
  consumer.on(consumer.events.GROUP_JOIN, () => { joined = true; });
  consumer.on(consumer.events.CRASH, ({ payload }) => {
    ready = false;
    joined = false;
    metrics.record("consumer_crash", {});
    if (!payload.restart && !stop.signal.aborted) process.exit(1);
  });
  await repo.health();
  await consumer.connect();
  await admin.connect();
  await consumer.subscribe({ topic: SHOPIFY_TOPIC, fromBeginning: true });
  await consumer.run({ autoCommit: false, eachBatchAutoResolve: false,
    partitionsConsumedConcurrently: settings.liveConcurrency,
    eachBatch: createBatchHandler({ consumer, processor, repo, settings, record: metrics.record, stopping: () => stop.signal.aborted }),
  });
  server.listen(settings.port);
  void registerHealth(settings);
  const onboardingTask = (async () => {
    for (let attempt = 1; attempt <= 3 && !stop.signal.aborted; attempt++) {
      try {
        const { onboarded, skipped, retryableFailure } = await onboardRemaining(settings, repo, client, stop.signal);
        if (stop.signal.aborted) return;
        console.info("Changelog startup onboarding", { onboarded, skipped });
        if (!retryableFailure) break;
      } catch {
        if (stop.signal.aborted) return;
        console.warn("Changelog startup onboarding scan failed", { attempt });
      }
      if (attempt < 3) await wait(settings.pollMs);
    }
    // Pick up stores added after startup without a restart.
    while (!stop.signal.aborted) {
      await wait(settings.onboardMs);
      if (stop.signal.aborted) return;
      try {
        const { onboarded, skipped } = await onboardRemaining(settings, repo, client, stop.signal);
        if (onboarded) console.info("Changelog periodic onboarding", { onboarded, skipped });
      } catch {
        if (!stop.signal.aborted) console.warn("Changelog periodic onboarding scan failed");
      }
    }
  })();
  schedulerTask = (async () => {
    while (!stop.signal.aborted) {
      try {
        if (Date.now() > lastProbe + 15000) {
          await repo.health();
          const ends = await admin.fetchTopicOffsets(SHOPIFY_TOPIC);
          const [group] = await admin.fetchOffsets({ groupId: settings.groupId, topics: [SHOPIFY_TOPIC] });
          metrics.lag(ends, group?.partitions || []);
          metrics.db(await repo.stats());
          ready = joined;
          lastProbe = Date.now();
        }
        if (Date.now() > lastPrune + 3600000) {
          await repo.prune();
          lastPrune = Date.now();
        }
        await wait(await scheduler.tick());
      } catch {
        ready = false;
        metrics.record("scheduler_error", {});
        await wait(settings.pollMs);
      }
    }
  })();

  async function shutdown() {
    if (stop.signal.aborted) return;
    stop.abort();
    ready = false;
    const hard = setTimeout(() => process.exit(1), settings.shutdownMs);
    try {
      await Promise.allSettled([consumer.stop(), schedulerTask, onboardingTask]);
      await Promise.allSettled([consumer.disconnect(), admin.disconnect(), pool.end(), new Promise((resolve) => server.close(resolve))]);
    } finally { clearTimeout(hard); }
  }
  for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => { void shutdown(); });
}
if (require.main === module) start().catch((error) => { console.error("Changelog worker startup failed:", error.code || "", error.message); process.exit(1); });
module.exports = { start };

const { createHash } = require("node:crypto");
const { readProduct, productPage } = require("./products");
const { listThemes, readManifest } = require("./themes");
const { ShopifyError } = require("./shopifyClient");
const { Conflict, sqlTime, parse } = require("./repo");
const { retryDelay } = require("./consumer");

const at = (ms) => sqlTime(new Date(ms));
const millis = (sql) => Date.parse(String(sql).replace(" ", "T") + "Z");
const recSource = (kind) => kind === "theme_manifest" ? "theme_reconcile" : "product_reconcile";
function due(shop, ms) {
  const fraction = createHash("sha256").update(shop.shop_domain).digest().readUInt16BE(0) / 65536;
  return at(Date.now() + ms + ms * fraction / 10);
}

const log = (message, job, details = {}) => console.info("Changelog " + message, { shop: job.shop_domain, ...details });

function createScheduler(repo, processor, settings, record) {
  async function productWrites(job, ids, { baseline = false, catchup = false } = {}) {
    const graphql = processor.api(job, true);
    for (const id of ids) {
      await repo.renew(job, settings.leaseMs);
      const old = await repo.snapshot(job, "product", id);
      if (old?.deleted_at) continue;
      const fetched = await readProduct(graphql, id);
      if (!fetched) continue;
      const result = await repo.commit(job, { writes: [processor.write("product", id, old, fetched)],
        source: "product_reconcile", baseline, catchup, silent: baseline, lease: job });
      record(result.changes ? "diff" : "noop", job, result.changes || 1);
    }
  }

  async function incremental(job, progress, catchup) {
    const upper = progress.upper || at(Date.now() - settings.syncLagMs);
    const lower = progress.lower || at(millis(job.watermark_at || job.baseline_started_at || upper) - settings.overlapMs);
    if (upper <= lower) throw new ShopifyError("sync_window_not_ready", true);
    const iso = (value) => value.replace(" ", "T") + "Z";
    const search = "updated_at:>='" + iso(lower) + "' AND updated_at:<='" + iso(upper) + "'";
    const page = await productPage(processor.api(job, true), progress.cursor || null, search);
    if (page.cursor && (progress.seen || []).includes(page.cursor)) throw new ShopifyError("repeated_cursor", true);
    await productWrites(job, page.nodes, { catchup });
    const complete = !page.cursor;
    const next = complete && !catchup ? due(job, settings.incrementalMs) : at(Date.now());
    await repo.checkpoint(job, settings, {
      status: catchup ? "catching_up" : "idle",
      watermark: complete ? upper : job.watermark_at,
      next, success: complete && !catchup, release: true,
      checkpointJson: complete ? (catchup ? { stage: "drain" } : null) :
        { stage: "incremental", lower, upper, cursor: page.cursor, seen: [...(progress.seen || []).slice(-31), page.cursor] },
    });
  }

  async function scan(job, { baseline = false } = {}) {
    const started = Date.now();
    try {
      const graphql = processor.api(job, true);
      let themeJob = await repo.job(job, "theme_manifest");
      const roles = await processor.themeRoles(job, themeJob, graphql, { all: baseline });
      if (baseline || roles.theme.bump) {
        const result = await repo.commit(job, { ...roles, baseline, silent: baseline, lease: job, source: "theme_reconcile" });
        if (result.changes) record("diff", job, result.changes);
      }
      themeJob = await repo.job(job, "theme_manifest");
      const id = roles.theme.mainId;
      if (!id) return themeJob;
      const old = await repo.snapshot(job, "theme", id);
      if (!old || old.deleted_at || old.state_json.role !== "MAIN") throw new Conflict();
      const manifest = await readManifest(graphql, id, settings, old.state_json.manifest);
      if ((await listThemes(graphql)).mainId !== id) throw new Conflict();
      const result = await repo.commit(job, { baseline, lease: job, source: "theme_reconcile",
        theme: { revision: themeJob?.revision ?? null, manifestCommit: true }, silent: baseline,
        writes: [{ ...processor.write("theme", id, old, { state: { ...old.state_json, manifest } }, "files_changed"),
          silent: !old.state_json.manifest }] });
      record(result.changes ? "diff" : "noop", job, result.changes || 1);
      return themeJob;
    } finally { record("theme_scan", job, (Date.now() - started) / 1000); }
  }

  async function baseline(job, progress) {
    if (job.status === "baselining") {
      if (progress.stage === "themes") {
        log("baseline: reading themes", job);
        await scan(job, { baseline: true });
        log("baseline: themes saved, catching up on recent changes", job);
        return repo.checkpoint(job, settings, { status: "catching_up", checkpointJson: { stage: "incremental" }, release: true });
      }
      const next = await productPage(processor.api(job, true), progress.cursor || null, null);
      if (next.cursor && (progress.seen || []).includes(next.cursor)) throw new ShopifyError("repeated_cursor", true);
      await productWrites(job, next.nodes, { baseline: true });
      const products = (progress.products || 0) + next.nodes.length;
      log(next.cursor ? "baseline: reading products" : "baseline: all products read", job, { products });
      return repo.checkpoint(job, settings, { release: true, checkpointJson: next.cursor ?
        { stage: "products", products, cursor: next.cursor, seen: [...(progress.seen || []).slice(-31), next.cursor] } : { stage: "themes" } });
    }
    if (progress.stage !== "drain") {
      if (Date.now() - settings.syncLagMs <= millis(job.baseline_started_at)) {
        return repo.checkpoint(job, settings, { checkpointJson: progress, next: at(millis(job.baseline_started_at) + settings.syncLagMs + 1000), release: true });
      }
      return incremental(job, progress, true);
    }
    const row = await repo.deferred(job);
    if (row) {
      await processor.process(row.event, { partition: row.kafka_partition, offset: row.kafka_offset }, {
        queued: true, catchup: true, baselineStarted: job.baseline_started_at, attempts: Number(row.attempt_count),
        maxAttempts: settings.attempts,
      });
      return repo.checkpoint(job, settings, { checkpointJson: progress, release: true });
    }
    const result = await repo.ready(job, { product_incremental: due(job, settings.incrementalMs),
      product_ids: due(job, settings.inventoryMs), theme_manifest: due(job, settings.scanMs) });
    log(result ? "store is ready" : "store is waiting for pending webhook deliveries", job);
    if (!result) await repo.checkpoint(job, settings, { checkpointJson: progress, next: at(Date.now() + 60000), release: true });
  }

  async function ids(job) {
    const start = Date.now();
    const graphql = processor.api(job, true);
    const ids = new Set();
    const cursors = new Set();
    let cursor = null;
    do {
      const next = await productPage(graphql, cursor, null);
      for (const id of next.nodes) ids.add(id);
      cursor = next.cursor;
      if ((cursor && cursors.has(cursor)) || ids.size > settings.catalogMaxIds) throw new ShopifyError("product_id_scan_limit");
      cursors.add(cursor);
      await repo.checkpoint(job, settings);
    } while (cursor);
    let after = "";
    for (;;) {
      const rows = await repo.activeProducts(job, after);
      if (!rows.length) break;
      for (const { resource_id: id } of rows) {
        if (ids.has(id)) continue;
        await repo.renew(job, settings.leaseMs);
        const old = await repo.snapshot(job, "product", id);
        if (!old || old.deleted_at || millis(old.observed_at) > start) continue;
        if (await readProduct(graphql, id)) continue;
        const result = await repo.commit(job, { lease: job, writes: [processor.write("product", id, old)],
          source: "product_reconcile" });
        if (result.changes) record("diff", job, result.changes);
      }
      after = rows.at(-1).resource_id;
      await repo.checkpoint(job, settings);
    }
    await repo.checkpoint(job, settings, { next: due(job, settings.inventoryMs), success: true, release: true });
  }

  let replayAfter = 0;
  async function tick() {
    const replay = Date.now() < replayAfter ? null : await repo.replayPending();
    if (replay?.event) {
      const phase = await repo.job(replay, "baseline");
      if (phase && phase.status !== "baselining") {
        try {
          await processor.process(replay.event, { partition: replay.kafka_partition, offset: replay.kafka_offset },
            { queued: true, catchup: phase.status === "catching_up", baselineStarted: phase.baseline_started_at, maxAttempts: settings.attempts,
              attempts: Number(replay.attempt_count) });
          return 0;
        } catch (error) {
          // Back off the replay only; scheduled jobs below must still run.
          record("replay_retry", replay);
          replayAfter = Date.now() + Math.min(retryDelay(settings, error, error.attempts || 1), settings.retryCapMs);
        }
      }
    }
    const job = await repo.claim(settings.leaseMs);
    if (!job) return settings.pollMs;
    const progress = parse(job.checkpoint_json) || {};
    try {
      if (job.sync_kind === "baseline") await baseline(job, progress);
      else if (job.sync_kind === "product_incremental") await incremental(job, progress, false);
      else if (job.sync_kind === "product_ids") await ids(job);
      else {
        const theme = await scan(job);
        // A role refresh may have advanced the theme revision during this scan.
        await repo.checkpoint({ ...job, revision: theme?.revision ?? job.revision }, settings,
          { next: due(job, settings.scanMs), success: true, release: true });
      }
    } catch (error) {
      console.warn("Changelog sync failed", { shop: job.shop_domain, job: job.sync_kind, code: error.code || error.name,
        attempt: (progress.failures || 0) + 1, message: error.message });
      record("reconcile_failure", job);
      if (job.sync_kind === "theme_manifest") record("theme_scan_failure", job);
      const failures = Math.min((progress.failures || 0) + 1, 16);
      const backoff = Math.min(3600000, Math.max(settings.pollMs, retryDelay({ ...settings, retryCapMs: 3600000 }, error, failures)));
      const terminal = error instanceof ShopifyError && (!error.retryable || failures >= settings.attempts);
      const checkpointJson = error.code === "invalid_cursor" || error.code === "repeated_cursor" ?
        { ...progress, cursor: null, seen: [], failures } : { ...progress, failures };
      try {
        await repo.checkpoint(job, settings, { checkpointJson, next: terminal ? null : at(Date.now() + backoff), release: true,
          status: terminal && job.sync_kind !== "baseline" ? "failed" : job.status,
          error: error instanceof ShopifyError || error instanceof Conflict ? error.code : "database" });
      } catch (error) { if (!(error instanceof Conflict)) throw error; }
    }
    return 0;
  }
  return { tick };
}
module.exports = { createScheduler };

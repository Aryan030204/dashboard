const { diff, hash } = require("./diff");
const S = "shopify_changelog_snapshots";
const C = "shopify_changelog_changes";
const D = "shopify_changelog_deliveries";
const J = "shopify_changelog_sync_state";
const scope = "tenant_id = ? AND shop_domain = ?";
const receiptKey = scope + " AND delivery_id = ?";
const jobKey = scope + " AND sync_kind = ?";
const snapshotKey = scope + " AND resource_type = ? AND resource_id = ?";
const utc = "UTC_TIMESTAMP(6)";

function sqlTime(value) {
  if (!value) return null;
  const iso = new Date(value).toISOString();
  const micros = String(value).match(/\.(\d+)(?:Z|[+-])/);
  return iso.slice(0, 19).replace("T", " ") + "." +
    (micros ? micros[1].padEnd(6, "0").slice(0, 6) : iso.slice(20, 23) + "000");
}
const parse = (value) => typeof value === "string" ? JSON.parse(value) : value;
const shopKey = (event) => [event.tenant_id, event.shop_domain];

class Conflict extends Error {
  constructor() { super("revision_conflict"); this.code = "revision_conflict"; }
}

function createRepo(pool, { retentionDays = 0 } = {}) {
  const query = async (sql, args = [], conn = pool) => (await conn.execute(sql, args))[0];
  async function one(sql, args, conn) { return (await query(sql, args, conn))[0] || null; }
  async function tx(run) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const result = await run(conn);
      await conn.commit();
      return result;
    } catch (error) {
      await conn.rollback().catch(() => {});
      throw error;
    } finally { conn.release(); }
  }
  const suffix = (conn) => conn ? " FOR UPDATE" : "";
  function job(shop, kind, conn) { return one("SELECT * FROM " + J + " WHERE " + jobKey + suffix(conn), [...shopKey(shop), kind], conn); }
  function receipt(event, conn) { return one("SELECT * FROM " + D + " WHERE " + receiptKey + suffix(conn), [...shopKey(event), event.delivery_id], conn); }
  async function snapshot(shop, type, id, conn) {
    const row = await one("SELECT * FROM " + S + " WHERE " + snapshotKey + suffix(conn), [...shopKey(shop), type, id], conn);
    if (row) row.state_json = parse(row.state_json);
    return row;
  }

  async function writeReceipt(conn, event, coords, status, tries, code) {
    const cycle = status === "processed" ? null : event.resource_type ? JSON.stringify(event) : null;
    await query("INSERT INTO " + D + " (tenant_id,shop_domain,delivery_id,event_id,resource_type,resource_id,status,attempt_count," +
      "kafka_partition,kafka_offset,received_at,processed_at,status_changed_at,error_code,replay_json) VALUES " +
      "(?,?,?,?,?,?,?,?,?,?,?,IF(?='processed'," + utc + ",NULL)," + utc + ",?,?) " +
      "ON DUPLICATE KEY UPDATE status=VALUES(status),attempt_count=VALUES(attempt_count),processed_at=VALUES(processed_at)," +
      "status_changed_at=VALUES(status_changed_at),error_code=VALUES(error_code),replay_json=VALUES(replay_json)",
    [...shopKey(event), event.delivery_id, event.event_id ?? null, event.resource_type ?? null, event.resource_id ?? null,
      status, tries, coords?.partition ?? null, coords?.offset ?? null, sqlTime(event.received_at), status, code ?? null, cycle], conn);
  }

  async function admission(event, coords) {
    const phase = await job(event, "baseline");
    const row = await receipt(event);
    if (["processed", "parked", "deferred", "replay_ready"].includes(row?.status)) return { done: true, status: row.status };
    if (phase?.status === "ready") return { done: false, attempts: row?.attempt_count || 0 };
    return tx(async (conn) => {
      const current = await job(event, "baseline", conn);
      const prior = await receipt(event, conn);
      if (["processed", "parked", "deferred", "replay_ready"].includes(prior?.status)) return { done: true, status: prior.status };
      if (current?.status === "ready") return { done: false, attempts: prior?.attempt_count || 0 };
      const status = current ? "deferred" : "parked";
      await writeReceipt(conn, event, coords, status, 0, current ? null : "shop_not_onboarded");
      return { done: true, status };
    });
  }

  async function saveFailure(event, coords, tries, code, terminal) {
    return tx(async (conn) => {
      await job(event, "baseline", conn);
      const prior = await receipt(event, conn);
      if (prior?.status === "processed") return "processed";
      const status = terminal ? "parked" : ["deferred", "replay_ready"].includes(prior?.status) ? prior.status : "retrying";
      await writeReceipt(conn, event, coords, status, tries, code);
      return status;
    });
  }

  async function putSnapshot(conn, shop, write, old, metadata) {
    if ((old?.revision ?? null) !== (write.expected ?? null)) throw new Conflict();
    if (!write.state && (!old || old.deleted_at)) return 0;
    if (write.state && old?.deleted_at) return 0;
    let time = sqlTime(write.version);
    let state = write.state;
    if (old?.source_updated_at && time && time < old.source_updated_at) {
      if (!write.authoritativeRole || !state || !old.state_json) return 0;
      state = { ...old.state_json, role: state.role };
      time = old.source_updated_at;
    }
    time ||= old?.source_updated_at ?? null;
    const digest = state ? hash(state) : null;
    const unchanged = digest && old?.state_hash?.equals(digest);
    if (unchanged && old.source_updated_at === time && !write.force) return 0;
    const values = [...shopKey(shop), write.type, write.id, state ? JSON.stringify(state) : null, digest, time, !state];
    await query("INSERT INTO " + S + " (tenant_id,shop_domain,resource_type,resource_id,state_json,state_hash,source_updated_at,observed_at,deleted_at) " +
      "VALUES (?,?,?,?,?,?,?," + utc + ",IF(?," + utc + ",NULL)) ON DUPLICATE KEY UPDATE state_json=VALUES(state_json)," +
      "state_hash=VALUES(state_hash),source_updated_at=VALUES(source_updated_at),observed_at=VALUES(observed_at)," +
      "deleted_at=VALUES(deleted_at),revision=revision+1", values, conn);
    if (metadata.silent || write.silent || (unchanged && !write.force)) return 0;
    const before = old?.state_json;
    const changes = before && state ? diff(before, state) : [{
      op: state ? "add" : "remove", path: [],
      before: before ? { id: write.id, title: before.title ?? before.name } : null,
      after: state ? { id: write.id, title: state.title ?? state.name } : null,
    }];
    if (!changes.length && !write.force) return 0;
    const changeType = !state ? "deleted" : write.kind || (before ? "updated" : "discovered");
    const label = state || before;
    const name = label?.title ?? label?.name;
    const context = {};
    if (typeof name === "string" && name.trim()) context.name = name.slice(0, 255);
    if (write.type === "product" && /^[A-Z]{3}$/.test(label?.currency || "")) context.currency = label.currency;
    if (write.type === "product") {
      const variants = {};
      for (const { path: [root, id] } of changes) {
        if (root !== "variants" || !id) continue;
        const title = (state?.variants?.[id] ?? before?.variants?.[id])?.title;
        if (typeof title === "string" && title.trim()) variants[id] = title.slice(0, 255);
      }
      if (Object.keys(variants).length) context.variants = variants;
    }
    const details = { changes, context, ...(write.related ? { related_roles: write.related } : {}) };
    await query("INSERT INTO " + C + " (tenant_id,shop_domain,resource_type,resource_id,change_type,source,source_at,observed_at,delivery_id,diff_json)" +
      " VALUES (?,?,?,?,?,?,?," + utc + ",?,?)",
    [...shopKey(shop), write.type, write.id, changeType, metadata.source, sqlTime(metadata.sourceAt),
      metadata.event?.delivery_id ?? null, JSON.stringify(details)], conn);
    return 1;
  }

  async function commit(shop, plan) {
    return tx(async (conn) => {
      const phase = await job(shop, "baseline", conn);
      if (!phase || (plan.baseline ? phase.status !== "baselining" : plan.catchup ? phase.status !== "catching_up" : phase.status !== "ready")) {
        throw new Conflict();
      }
      if (plan.lease) {
        const active = plan.lease.sync_kind === "baseline" ? phase : await job(shop, plan.lease.sync_kind, conn);
        assertLease(active, plan.lease);
      }
      const previous = plan.event ? await receipt(plan.event, conn) : null;
      if (previous?.status === "processed" || (previous?.status === "parked" && !plan.replay)) return { changes: 0 };
      if (plan.theme) {
        const current = await job(shop, "theme_manifest", conn);
        if ((current?.revision ?? null) !== (plan.theme.revision ?? null)) throw new Conflict();
        // A shop-wide roles read must lose its fence if any concurrent lifecycle write commits.
        if (plan.theme.bump || plan.theme.schedule || (!plan.theme.manifestCommit && plan.writes.length)) {
          await query("INSERT INTO " + J + " (tenant_id,shop_domain,sync_kind,status,next_run_at,revision,main_theme_id,updated_at) " +
            "VALUES (?,?,'theme_manifest','idle',IF(?," + utc + ",NULL),1,?," + utc + ") " +
            "ON DUPLICATE KEY UPDATE revision=revision+1,main_theme_id=VALUES(main_theme_id)," +
            "next_run_at=IF(VALUES(next_run_at) IS NULL,next_run_at,VALUES(next_run_at)),updated_at=" + utc,
          [...shopKey(shop), Boolean(plan.theme.schedule), plan.theme.mainId ?? null], conn);
        }
      }
      let changes = 0;
      for (const write of [...plan.writes].sort((a, b) => a.id.localeCompare(b.id))) {
        const old = await snapshot(shop, write.type, write.id, conn);
        changes += await putSnapshot(conn, shop, write, old, plan);
      }
      if (plan.event) await writeReceipt(conn, plan.event, plan.coords, "processed", previous?.attempt_count || 0, null);
      return { changes };
    });
  }

  function assertLease(active, expected) {
    if (!active || active.lease_token !== expected.lease_token || !active.lease_until ||
        active.lease_until <= sqlTime(new Date())) throw new Conflict();
  }

  async function onboard(shop) {
    try {
      await query("INSERT INTO " + J + " (tenant_id,shop_domain,sync_kind,status,baseline_started_at,next_run_at,updated_at) " +
        "VALUES (?,?,'baseline','baselining'," + utc + ",NULL," + utc + ")", shopKey(shop));
      return true;
    } catch (error) {
      if (error.code === "ER_DUP_ENTRY") return false;
      throw error;
    }
  }
  async function activate(shop) {
    return query("UPDATE " + J + " SET next_run_at=" + utc +
      ",checkpoint_json=JSON_REMOVE(checkpoint_json,'$.failures'),error_code=NULL WHERE " + jobKey +
      " AND status IN ('baselining','catching_up') AND next_run_at IS NULL", [...shopKey(shop), "baseline"]);
  }

  async function schedule(shop, kind) {
    return tx(async (conn) => {
      const baseline = await job(shop, "baseline", conn);
      if (baseline?.status !== "ready") return false;
      const result = await query("UPDATE " + J + " SET next_run_at=" + utc +
        ",status=IF(status='failed','idle',status),checkpoint_json=JSON_REMOVE(checkpoint_json,'$.failures'),error_code=NULL WHERE " + jobKey,
        [...shopKey(shop), kind], conn);
      return result.affectedRows === 1;
    });
  }

  async function claim(leaseMs) {
    return tx(async (conn) => {
      const row = await one("SELECT j.* FROM " + J + " j WHERE j.next_run_at <= " + utc +
        " AND (j.lease_until IS NULL OR j.lease_until <= " + utc + ") AND (j.sync_kind='baseline' OR EXISTS (SELECT 1 FROM " +
        J + " b WHERE j.tenant_id=b.tenant_id AND j.shop_domain=b.shop_domain AND b.sync_kind='baseline' AND b.status='ready'))" +
        " ORDER BY j.next_run_at LIMIT 1 FOR UPDATE SKIP LOCKED", [], conn);
      if (!row) return null;
      await query("UPDATE " + J + " SET lease_token=lease_token+1,lease_until=TIMESTAMPADD(MICROSECOND,?," + utc +
        ") WHERE " + jobKey, [leaseMs * 1000, ...shopKey(row), row.sync_kind], conn);
      return job(row, row.sync_kind, conn);
    });
  }

  async function checkpoint(lease, settings, { status = lease.status, checkpointJson = null, watermark = lease.watermark_at,
    next = lease.next_run_at, success = false, error = null, release = false } = {}) {
    return tx(async (conn) => {
      const current = await job(lease, lease.sync_kind, conn);
      assertLease(current, lease);
      // Publish can queue a newer manifest while this scan is in progress.
      if (lease.sync_kind === "theme_manifest" && current.revision !== lease.revision && release && success) {
        throw new Conflict();
      }
      await query("UPDATE " + J + " SET status=?,checkpoint_json=?,watermark_at=?,next_run_at=?,error_code=?,last_success_at=IF(?," +
        utc + ",last_success_at),lease_until=IF(?,NULL,TIMESTAMPADD(MICROSECOND,?," + utc + ")),updated_at=" + utc +
        " WHERE " + jobKey, [status, checkpointJson == null ? null : JSON.stringify(checkpointJson), watermark, next, error, success,
        release, settings.leaseMs * 1000, ...shopKey(lease), lease.sync_kind], conn);
    });
  }

  async function renew(lease, leaseMs) {
    const result = await query("UPDATE " + J + " SET lease_until=TIMESTAMPADD(MICROSECOND,?," + utc + ") WHERE " + jobKey +
      " AND lease_token=? AND lease_until > " + utc, [leaseMs * 1000, ...shopKey(lease), lease.sync_kind, lease.lease_token]);
    if (!result.affectedRows) throw new Conflict();
  }

  async function ready(lease, due) {
    return tx(async (conn) => {
      const row = await job(lease, "baseline", conn);
      assertLease(row, lease);
      // Parked deliveries wait for an operator; they must not hold the whole store back.
      const open = await one("SELECT delivery_id FROM " + D + " WHERE " + scope +
        " AND status IN ('deferred','retrying','replay_ready') LIMIT 1", shopKey(lease), conn);
      if (open) return false;
      await query("UPDATE " + J + " SET status='ready',next_run_at=NULL,lease_until=NULL,last_success_at=" + utc + " WHERE " + jobKey,
        [...shopKey(lease), "baseline"], conn);
      for (const [kind, next] of Object.entries(due)) {
        await query("INSERT INTO " + J + " (tenant_id,shop_domain,sync_kind,status,watermark_at,next_run_at,last_success_at,updated_at) " +
          "VALUES (?,?,?,'idle',?,?," + utc + "," + utc + ") ON DUPLICATE KEY UPDATE next_run_at=VALUES(next_run_at)," +
          "last_success_at=COALESCE(last_success_at,VALUES(last_success_at))",
        [...shopKey(lease), kind, kind === "product_incremental" ? row.watermark_at : null, next], conn);
      }
      return true;
    });
  }

  async function deferred(shop) {
    const row = await one("SELECT * FROM " + D + " WHERE " + scope + " AND status='deferred' ORDER BY kafka_partition,kafka_offset LIMIT 1", shopKey(shop));
    return row && { ...row, event: parse(row.replay_json) };
  }
  async function replayPending() {
    // Skip shops whose baseline cannot process a replay yet, so they do not block other shops.
    const row = await one("SELECT d.* FROM " + D + " d JOIN " + J + " b ON b.tenant_id=d.tenant_id AND b.shop_domain=d.shop_domain " +
      "AND b.sync_kind='baseline' AND b.status IN ('catching_up','ready') WHERE d.status='replay_ready' ORDER BY d.status_changed_at LIMIT 1");
    return row && { ...row, event: parse(row.replay_json) };
  }
  async function replay(shop, delivery) {
    return query("UPDATE " + D + " SET status='replay_ready',attempt_count=0,status_changed_at=" + utc +
      " WHERE " + receiptKey + " AND status='parked' AND replay_json IS NOT NULL", [...shopKey(shop), delivery]);
  }
  async function activeProducts(shop, after) {
    return query("SELECT resource_id FROM " + S + " WHERE " + scope +
      " AND resource_type='product' AND resource_id > ? AND deleted_at IS NULL ORDER BY resource_id LIMIT 100", [...shopKey(shop), after]);
  }
  async function health() {
    await query("SELECT 1 FROM " + S + " LIMIT 1");
    await query("SELECT 1 FROM " + C + " LIMIT 1");
    await query("SELECT 1 FROM " + D + " LIMIT 1");
    await query("SELECT 1 FROM " + J + " LIMIT 1");
  }
  function stats() {
    return Promise.all([
      query("SELECT status,COUNT(*) AS count,GREATEST(0,TIMESTAMPDIFF(SECOND,MIN(received_at)," + utc +
        ")) AS age FROM " + D + " WHERE status IN ('deferred','retrying','parked','replay_ready') GROUP BY status"),
      query("SELECT sync_kind,status,GREATEST(0,TIMESTAMPDIFF(SECOND,MIN(COALESCE(last_success_at,baseline_started_at,updated_at))," +
        utc + ")) AS age FROM " + J + " GROUP BY sync_kind,status"),
    ]);
  }
  async function prune() {
    await query("DELETE FROM " + D + " WHERE status='processed' AND status_changed_at < " + utc + " - INTERVAL 30 DAY LIMIT 500");
    // History is kept forever unless a retention period is configured.
    if (!Number.isSafeInteger(retentionDays) || retentionDays < 1) return;
    for (let batch = 0; batch < 20; batch++) {
      const { affectedRows } = await query("DELETE FROM " + C + " WHERE observed_at < " + utc + " - INTERVAL " + retentionDays + " DAY LIMIT 500");
      if (affectedRows < 500) break;
    }
  }
  return { admission, saveFailure, snapshot, job, commit, claim, checkpoint, ready, deferred, replayPending, replay, activeProducts,
    onboard, activate, schedule, health, stats, prune, renew };
}
module.exports = { createRepo, Conflict, sqlTime, parse };

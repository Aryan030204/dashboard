const { createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const mysql = require("mysql2/promise");
const { normalizeShop, resourceId } = require("../../events-service/contracts/shopify-change-v1");
const { config } = require("./config");
const { sqlTime } = require("./repo");
const { createShopifyClient, page } = require("./shopifyClient");
const { listThemes } = require("./themes");

const DAY = 86400000;
const PRODUCT_ACTIONS = new Map([
  ["create", "created"], ["update", "updated"], ["destroy", "deleted"],
  ["published", "published"], ["unpublished", "updated"], ["status_changed", "updated"],
]);

function windowFor(timeZone, now) {
  if (!timeZone) throw new Error("missing_shop_timezone");
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const today = formatter.format(now);
  const first = new Date(Date.parse(today + "T00:00:00Z") - 7 * DAY).toISOString().slice(0, 10);
  function midnight(day) {
    const utcDate = Date.parse(day + "T00:00:00Z") / 1000;
    let low = utcDate - 2 * DAY / 1000;
    let high = utcDate + 2 * DAY / 1000;
    while (low < high) {
      const midpoint = Math.floor((low + high) / 2);
      if (formatter.format(midpoint * 1000) < day) low = midpoint + 1;
      else high = midpoint;
    }
    return new Date(low * 1000).toISOString();
  }
  return { since: midnight(first), until: midnight(today) };
}

function within(at, { since, until }) {
  const time = Date.parse(at);
  return time >= Date.parse(since) && time < Date.parse(until);
}

async function* pages(fetchPage) {
  const seen = new Set();
  let after = null;
  do {
    const result = page(await fetchPage(after), after);
    after = result.cursor;
    if (after && seen.has(after)) throw new Error("repeated_cursor");
    seen.add(after);
    yield result.nodes;
  } while (after);
}

async function* productHistory(graphql, range) {
  const query = `subject_type:PRODUCT AND created_at:>='${range.since}' AND created_at:<'${range.until}'`;
  for await (const events of pages(async (after) => (await graphql("BackfillProducts", `query BackfillProducts($after: String, $query: String!) {
    events(first: 100, after: $after, sortKey: CREATED_AT, query: $query) {
      nodes { id action createdAt ... on BasicEvent { subjectId subjectType } } pageInfo { hasNextPage endCursor }
    }
  }`, { after, query })).events)) {
    yield events.flatMap((event) => {
      const kind = PRODUCT_ACTIONS.get(event?.action);
      const id = resourceId(event?.subjectId, "product");
      if (!kind || event.subjectType !== "PRODUCT" || !id || typeof event.id !== "string" || !within(event.createdAt, range)) return [];
      return [{ type: "product", id, kind, at: event.createdAt, key: event.id, action: event.action }];
    });
  }
}

async function* themeHistory(graphql, range, settings) {
  const { themes } = await listThemes(graphql);
  for (const { id, version, state } of themes) {
    const name = state.name.slice(0, 255);
    const rows = [];
    if (within(state.created_at, range)) rows.push({ type: "theme", id, name, kind: "created", at: state.created_at });
    if (Date.parse(version) !== Date.parse(state.created_at) && within(version, range)) {
      rows.push({ type: "theme", id, name, kind: "updated", at: version });
    }
    yield rows;

    if (state.role !== "MAIN") continue;
    const themeId = `gid://shopify/OnlineStoreTheme/${id}`;
    const byTime = new Map();
    let files = 0;
    for await (const nodes of pages(async (after) => {
      const { theme } = await graphql("BackfillFiles", `query BackfillFiles($id: ID!, $after: String) {
        theme(id: $id) { id files(first: 100, after: $after) {
          nodes { filename updatedAt } pageInfo { hasNextPage endCursor }
        } }
      }`, { id: themeId, after });
      if (theme?.id !== themeId) throw new Error("theme_missing_during_backfill");
      return theme.files;
    })) {
      files += nodes.length;
      if (files > settings.manifestLimit) throw new Error("theme_backfill_file_limit");
      for (const file of nodes) {
        if (typeof file.filename !== "string" || !file.filename || !within(file.updatedAt, range)) continue;
        const at = new Date(file.updatedAt).toISOString();
        if (!byTime.has(at)) byTime.set(at, new Set());
        byTime.get(at).add(file.filename);
      }
    }
    for (const [at, names] of byTime) {
      const changes = [...names].sort().map((filename) => ({ op: "replace", path: ["manifest", filename], before: null, after: null }));
      yield [{ type: "theme", id, name, kind: "files_changed", at, changes }];
    }
  }
}

async function save(pool, shop, rows) {
  if (!rows.length) return 0;
  const scope = [shop.tenant_id, shop.shop_domain];
  const connection = await pool.getConnection();
  let inserted = 0;
  try {
    await connection.beginTransaction();
    const [baselines] = await connection.execute("SELECT status FROM shopify_changelog_sync_state " +
      "WHERE tenant_id=? AND shop_domain=? AND sync_kind='baseline' FOR UPDATE", scope);
    if (!baselines.length) throw new Error("baseline_missing");
    for (const row of rows) {
      const at = sqlTime(row.at);
      const key = "backfill:" + createHash("sha256").update(JSON.stringify([row.type, row.id, row.kind, at, row.key])).digest("hex");
      const [existing] = await connection.execute("SELECT id FROM shopify_changelog_changes " +
        "WHERE tenant_id=? AND shop_domain=? AND resource_type=? AND resource_id=? " +
        "AND (delivery_id=? OR (change_type=? AND source_at=? AND JSON_EXTRACT(diff_json,'$.context.backfill') IS NULL)) LIMIT 1",
        [...scope, row.type, row.id, key, row.kind, at]);
      if (existing.length) continue;
      const [result] = await connection.execute("INSERT INTO shopify_changelog_changes " +
        "(tenant_id,shop_domain,resource_type,resource_id,change_type,source,source_at,observed_at,delivery_id,diff_json) " +
        "VALUES (?,?,?,?,?,?,?,?,?,?)", [
        ...scope, row.type, row.id, row.kind, row.type === "product" ? "product_reconcile" : "theme_reconcile",
        at, at, key, JSON.stringify({ context: { name: row.name, backfill: true, action: row.action }, changes: row.changes || [] }),
      ]);
      inserted += result.affectedRows;
    }
    await connection.commit();
    return inserted;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally { connection.release(); }
}

async function run(settings = config(), now = new Date()) {
  if (!settings.db.host || !settings.db.database || !settings.db.user) throw new Error("missing_database_settings");
  const pool = mysql.createPool(settings.db);
  const client = createShopifyClient(settings);
  const report = { onboarded: 0, completed: 0, failed: 0, products: 0, themes: 0 };
  try {
    const [shops] = await pool.execute("SELECT tenant_id, shop_domain FROM shopify_changelog_sync_state WHERE sync_kind='baseline'");
    report.onboarded = shops.length;
    console.log(JSON.stringify({ startingBackfill: shops.length }));
    async function backfillShop(shop) {
      const totals = { products: 0, themes: 0 };
      const failures = [];
      async function graphql(operation, query, variables) {
        for (let attempt = 1; ; attempt++) {
          try { return await client.graphql(shop, operation, query, variables, true); }
          catch (error) {
            if (!error.retryable || attempt >= settings.attempts || error.delayMs > settings.retryCapMs) throw error;
            await delay(Math.max(error.delayMs || 0, settings.retryBaseMs * attempt));
          }
        }
      }
      try {
        if (!shop.shop_domain || normalizeShop(shop.shop_domain) !== shop.shop_domain) throw new Error("invalid_shop_domain");
        const metadata = await graphql("BackfillShop", "query BackfillShop { shop { ianaTimezone } }");
        const range = windowFor(metadata.shop?.ianaTimezone, now);
        console.log(JSON.stringify({ shop: shop.shop_domain, ...range, stage: "started" }));
        for (const [name, history] of [["products", productHistory(graphql, range)], ["themes", themeHistory(graphql, range, settings)]]) {
          try {
            for await (const rows of history) totals[name] += await save(pool, shop, rows);
          } catch (error) { failures.push(`${name}:${error.code || error.message}`); }
          console.log(JSON.stringify({ shop: shop.shop_domain, stage: name, inserted: totals[name], failures }));
        }
        console.log(JSON.stringify({ shop: shop.shop_domain, ...range, ...totals, failures }));
      } catch (error) {
        failures.push(error.code || error.message);
        console.log(JSON.stringify({ shop: shop.shop_domain, ...totals, failures }));
      }
      report.products += totals.products;
      report.themes += totals.themes;
      report[failures.length ? "failed" : "completed"]++;
    }
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, shops.length) }, async () => {
      while (next < shops.length) await backfillShop(shops[next++]);
    }));
    console.log(JSON.stringify(report));
    return report;
  } finally { await pool.end(); }
}

if (require.main === module) {
  run().then(({ failed }) => { if (failed) process.exitCode = 1; }).catch((error) => {
    console.error("Changelog backfill failed", error.code || "backfill_error");
    process.exitCode = 1;
  });
}
module.exports = { windowFor, within, productHistory, themeHistory };

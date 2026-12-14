const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { randomBytes } = require("node:crypto");
const { createRepo, sqlTime } = require("../src/repo");

test("MySQL baseline, atomic snapshots, grouped diffs, stale guards and replay", { skip: !process.env.CHANGELOG_TEST_MYSQL }, async (t) => {
  const mysql = require("mysql2/promise");
  const url = new URL(process.env.CHANGELOG_TEST_MYSQL);
  if (url.pathname !== "/changelog_ci") throw new Error("Use the disposable changelog_ci schema");
  const pool = mysql.createPool({ host: url.hostname, port: Number(url.port || 3306), user: url.username,
    password: url.password, database: "changelog_ci", dateStrings: true, supportBigNumbers: true, bigNumberStrings: true });
  const tenant = randomBytes(12).toString("hex");
  t.after(async () => {
    for (const table of ["changes", "snapshots", "deliveries", "sync_state"]) {
      await pool.execute("DELETE FROM shopify_changelog_" + table + " WHERE tenant_id=?", [tenant]);
    }
    await pool.end();
  });
  const migration = fs.readFileSync(path.join(__dirname, "../migrations/001-create-shopify-changelog.sql"), "utf8");
  for (const statement of migration.split(";").filter((value) => value.trim())) await pool.query(statement);
  const repo = createRepo(pool);
  const shop = { tenant_id: tenant, shop_domain: "sample.myshopify.com" };
  const date = "2026-12-03T12:00:00Z";
  const event = (delivery_id) => ({ ...shop, schema_version: 1, delivery_id, event_id: null, topic: "products/update",
    api_version: "2026-10", source_at: date, source_at_kind: "triggered_at", received_at: date,
    resource_id: "18446744073709551615", resource_type: "product" });
  const write = (state, expected, version = date) => ({ type: "product", id: event("").resource_id, state, expected, version });
  const history = async () => (await pool.execute("SELECT * FROM shopify_changelog_changes WHERE tenant_id=? ORDER BY id", [tenant]))[0];
  await repo.onboard(shop);
  await repo.activate(shop);
  const lease = await repo.claim(120000);
  assert.equal(lease.status, "baselining");
  assert.equal((await repo.admission(event("pending"), { partition: 0, offset: "0" })).status, "deferred");
  await repo.commit(shop, { writes: [write({ title: "A", currency: "INR", variants: {} }, null)], lease, baseline: true,
    silent: true, source: "product_reconcile" });
  assert.equal((await history()).length, 0);
  await repo.checkpoint(lease, { leaseMs: 120000 }, { status: "catching_up" });
  await assert.rejects(repo.commit(shop, { lease, baseline: true, writes: [], silent: true, source: "product_reconcile" }),
    { code: "revision_conflict" });
  assert.equal(await repo.ready(lease, {}), false);
  const initial = await repo.snapshot(shop, "product", event("").resource_id);
  await repo.commit(shop, { event: event("pending"), writes: [], catchup: true, source: "webhook" });
  assert.equal(await repo.ready(lease, {}), true);
  const change = write({ title: "B", currency: "INR", variants: { only: { price: "9", sku: "0001" } } }, initial.revision, "2026-12-04T00:00:00Z");
  const plan = { event: event("change"), source: "webhook", sourceAt: date, writes: [change] };
  assert.equal((await repo.commit(shop, plan)).changes, 1);
  assert.equal((await repo.commit(shop, plan)).changes, 0);
  const [row] = await history();
  const diffJson = typeof row.diff_json === "string" ? JSON.parse(row.diff_json) : row.diff_json;
  assert.equal(diffJson.changes.length, 2);
  assert.deepEqual(diffJson.context, { name: "B", currency: "INR" });
  const current = await repo.snapshot(shop, "product", event("").resource_id);
  assert.equal((await repo.commit(shop, { source: "webhook", event: event("stale"),
    writes: [write({ title: "stale" }, current.revision, date)] })).changes, 0);
  assert.equal((await repo.snapshot(shop, "product", event("").resource_id)).state_json.title, "B");
  const rollback = { source: "webhook", event: event("rollback"), writes: [
    { ...write({ title: "must roll back" }, null), id: "1" }, write({ title: "bad" }, "bad revision"),
  ] };
  await assert.rejects(repo.commit(shop, rollback), { code: "revision_conflict" });
  assert.equal(await repo.snapshot(shop, "product", "1"), null);
  assert.equal(await repo.receipt(event("rollback")), null);
  await repo.saveFailure(event("parked"), { partition: 1, offset: "4" }, 4, "auth", true);
  await repo.replay(shop, "parked");
  assert.equal((await repo.replayPending()).event.delivery_id, "parked");
  await repo.commit(shop, { event: event("parked"), source: "webhook", writes: [], replay: true });
  const deletion = await repo.commit(shop, { event: event("delete"), source: "webhook",
    writes: [write(null, current.revision, "2026-12-05T00:00:00Z")] });
  assert.equal(deletion.changes, 1);
  assert.ok((await repo.snapshot(shop, "product", event("").resource_id)).deleted_at);
  assert.equal(sqlTime("2026-12-01T12:00:02.123456789+05:30"), "2026-12-01 06:30:02.123456");
});

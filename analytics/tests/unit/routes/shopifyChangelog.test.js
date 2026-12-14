const { createHmac } = require("node:crypto");
const express = require("express");
const request = require("supertest");
const { requireChangelogPrincipal } = require("../../../shared/middleware/identityEdge");
const { createChangelogController } = require("../../../modules/shopify/changelogController");
const { createChangelogRepository } = require("../../../modules/shopify/changelogRepository");
const { buildShopifyRouter } = require("../../../modules/shopify");

// The anonymous upload request only exercises the missing-key branch.
jest.mock("bcrypt", () => ({}));

const secret = "test-secret";
const now = new Date("2026-12-14T11:00:00Z");
const dbTime = "2026-12-14 10:00:00.456789";
const a = { tenantId: "a".repeat(24), shop: "a.myshopify.com", timezone: "Asia/Kolkata" };
const b = { tenantId: "b".repeat(24), shop: "b.myshopify.com", timezone: "America/New_York" };
const grant = "shopify_changelog_view";
const bigId = "18446744073709551615";
const price = { op: "replace", path: ["variants", "gid://shopify/ProductVariant/123", "price"], before: "999", after: "1099" };
const events = [
  { tenantId: a.tenantId, shop: a.shop, id: bigId, observed_at: dbTime, source_at: dbTime, resource_type: "product", resource_id: bigId,
    change_type: "updated", changes_total: 3, changes: [price], context_name: "Nazarbattu Protector", currency: "INR", delivery_id: "private" },
  { tenantId: a.tenantId, shop: a.shop, id: "9007199254740993", observed_at: dbTime, resource_type: "theme", resource_id: "42",
    change_type: "published", current_name: "Dawn", related_roles: { main: "42", previous_main: "1", former_main_role: "UNPUBLISHED" } },
  { tenantId: a.tenantId, shop: a.shop, id: "31", observed_at: "2026-12-12 10:00:00.000001",
    resource_type: "product", resource_id: "77", change_type: "updated" },
  { tenantId: a.tenantId, shop: "retired.myshopify.com", id: "29", observed_at: dbTime, resource_type: "product", resource_id: "66" },
  { tenantId: b.tenantId, shop: b.shop, id: "28", observed_at: dbTime, resource_type: "product", resource_id: "55", change_type: "created" },
];

function sign({ brand = "A", role = "viewer", permission = grant, active = true, ts = String(+now / 1000) } = {}) {
  const context = Buffer.from(JSON.stringify(["user-1", brand, role, permission, ts, active])).toString("base64");
  return { "x-changelog-context": context,
    "x-changelog-signature": createHmac("sha256", secret).update("shopify-changelog-v1." + context).digest("hex") };
}

function mockDb(state) {
  return { execute: jest.fn(async (sql, parameters) => {
    if (sql.includes("sync_state")) {
      expect(sql).toContain("tenant_id = ? AND shop_domain = ? AND sync_kind = 'baseline'");
      return [state === "not_configured" ? [] : [{ status: state }]];
    }
    expect(sql).toContain("WHERE tenant_id = ? AND shop_domain = ? AND observed_at >= ? AND observed_at < ?");
    expect(sql).toContain("s.tenant_id = c.tenant_id AND s.shop_domain = c.shop_domain");
    expect(sql).toContain("ORDER BY c.observed_at DESC, c.id DESC");
    const [, tenant, shop, lower, upper, ...more] = parameters;
    const limit = more.pop();
    const type = sql.includes("AND resource_type = ?") ? more.shift() : null;
    if (more.length) expect(sql).toContain("observed_at = ? AND id < CAST(? AS UNSIGNED)");
    const [at, , id] = more;
    return [events.filter((row) => row.tenantId === tenant && row.shop === shop && row.observed_at >= lower &&
      row.observed_at < upper && (!type || row.resource_type === type) &&
      (!at || row.observed_at < at || (row.observed_at === at && BigInt(row.id) < BigInt(id)))).slice(0, limit)];
  }) };
}

function fixture(state = "ready", options = {}) {
  const db = mockDb(state);
  const app = express();
  app.get("/shopify/changelog", requireChangelogPrincipal({ secret, now: () => +now, ...options.auth }),
    createChangelogController({
      repository: createChangelogRepository(db),
      resolveShop: async (brand) => ({ A: a, B: b })[brand] ?? null, now: () => now, secret, ...options.controller,
    }));
  return { db, call: (params = {}, headers = sign()) => request(app).get("/shopify/changelog").query(params).set(headers) };
}

test("the Shopify router mounts changelog separately from API-key upload", async () => {
  const app = express();
  app.use("/shopify", buildShopifyRouter({ models: {} }));
  await request(app).get("/shopify/changelog").set("x-permissions", "all").expect(401);
  const upload = await request(app).post("/shopify/upload-file").expect(401);
  expect(upload.body.error_code).toBe("MISSING_API_KEY");
});

test("missing, spoofed, tampered and expired principals fail before database access", async () => {
  const { call, db } = fixture();
  await call({}, {}).expect(401);
  await call({}, { "x-user-id": "fake", "x-brand-id": "A", "x-role": "super_admin", "x-permissions": "all" }).expect(401);
  await call({}, { ...sign(), "x-changelog-context": sign({ role: "super_admin" })["x-changelog-context"] }).expect(401);
  await call({}, sign({ ts: String(+now / 1000 - 301) })).expect(401);
  await fixture("ready", { auth: { secret: "" } }).call().expect(401);
  expect(db.execute).not.toHaveBeenCalled();
});

test("requires an exact active membership and scoped permission while preserving elevated roles and all", async () => {
  const { call, db } = fixture();
  await call({}, sign({ permission: "", active: false })).expect(403);
  await call({}, sign({ permission: "all", active: false })).expect(403);
  await call({}, sign({ permission: "" })).expect(403);
  await call({ brand_key: "B" }).expect(403);
  await call({ brand_key: "a/b" }).expect(400);
  expect(db.execute).not.toHaveBeenCalled();
  await call({ brand_key: "a" }, sign({ role: "brand_user" })).expect(200);
  await call({}, sign({ permission: "all" })).expect(200);
  for (const role of ["super_admin", "author", "admin"]) await call({}, sign({ role, active: false, permission: "" })).expect(200);
});

test("uses signed scope and exact tuple ordering through first and next pages", async () => {
  const { call, db } = fixture();
  const first = (await call({ limit: 1 }, { ...sign(), "x-brand-id": "B", "x-user-id": "forged" }).expect(200)).body;
  expect(first.items.map((item) => item.id)).toEqual([bigId]);
  expect(first.items[0].resourceId).toBe("gid://shopify/Product/" + bigId);
  expect(first.items[0].observedAt).toBe("2026-12-14T10:00:00.456789Z");
  expect(first.items[0]).not.toHaveProperty("delivery_id");
  const second = (await call({ limit: 1, cursor: first.nextCursor }).expect(200)).body;
  expect(second.items.map((item) => item.id)).toEqual(["9007199254740993"]);
  const third = (await call({ limit: 1, cursor: second.nextCursor }).expect(200)).body;
  expect(third.items.map((item) => item.id)).toEqual(["31"]);
  expect(third.nextCursor).toBeNull();
  expect(db.execute.mock.calls.find(([, args]) => args.includes(bigId))[1]).toContain(dbTime);
  expect((await call({}, sign({ brand: "B" })).expect(200)).body.items.map((item) => item.id)).toEqual(["28"]);
  await call({ tenant_id: b.tenantId }).expect(400);
  await call({ shop_domain: b.shop }).expect(400);
});

test("rejects altered cursors or a change in brand, resource filter or local dates", async () => {
  const { call } = fixture();
  const { nextCursor } = (await call({ limit: 1 }).expect(200)).body;
  expect(nextCursor).toMatch(/^[\w-]+$/);
  await call({ cursor: (nextCursor[0] === "a" ? "b" : "a") + nextCursor.slice(1) }).expect(400);
  await call({ cursor: nextCursor, resource_type: "theme" }).expect(400);
  await call({ cursor: nextCursor, from: "2026-12-13" }).expect(400);
  await call({ cursor: nextCursor }, sign({ brand: "B" })).expect(400);
  await call({ limit: 0 }).expect(400);
  await call({ limit: 51 }).expect(400);
  await call({ resource_type: "order" }).expect(400);
  await call({ from: "2026-02-30" }).expect(400);
  await call({ from: "2026-12-20", to: "2026-12-10" }).expect(400);
});

test("applies resource filters and store-local inclusive dates with UTC half-open cutoffs", async () => {
  const { call, db } = fixture();
  const date = { from: "2026-12-14", to: "2026-12-14" };
  expect((await call({ resource_type: "product", ...date }).expect(200)).body.items.map(({ id }) => id)).toEqual([bigId]);
  expect(db.execute.mock.calls.at(-1)[1]).toEqual(expect.arrayContaining(["2026-12-13 18:30:00", "2026-12-14 18:30:00"]));
  expect((await call({ resource_type: "theme", ...date }).expect(200)).body.items.map(({ id }) => id)).toEqual(["9007199254740993"]);
  expect((await call({ ...date }).expect(200)).body.items).toHaveLength(2);
  await call({ from: "2026-03-08", to: "2026-03-08" }, sign({ brand: "B" })).expect(200);
  expect(db.execute.mock.calls.at(-1)[1]).toEqual(expect.arrayContaining(["2026-03-08 05:00:00", "2026-03-09 04:00:00"]));
});

test.each(["not_configured", "baselining", "catching_up"])("does not query history during %s", async (state) => {
  const { call, db } = fixture(state);
  expect((await call().expect(200)).body).toEqual({ state, storeTimezone: "Asia/Kolkata", items: [], nextCursor: null });
  expect(db.execute).toHaveBeenCalledTimes(1);
});

test("projects old and new rows and reports truncated changes", async () => {
  const { call } = fixture();
  const [product, theme, unlabeled] = (await call().expect(200)).body.items;
  expect(product).toMatchObject({ currency: "INR", changes: [price], changesTotal: 3 });
  expect(product.resourceLabel).toBe("Nazarbattu Protector");
  expect(theme).toMatchObject({ resourceLabel: "Dawn", currency: null, relatedRoles: [{ main: "42", previousMain: "1" }] });
  expect(unlabeled).toMatchObject({ resourceLabel: "gid://shopify/Product/77", currency: null });
  const large = { ...events[0], changes_total: 60, changes: Array.from({ length: 16 }, (_, i) =>
    ({ op: "replace", path: ["description", String(i)], before: "x".repeat(4096), after: "y".repeat(4096) })) };
  const { call: withLarge } = fixture("ready", { controller: { repository: {
    baseline: async () => "ready", list: async () => [large],
  } } });
  const result = (await withLarge().expect(200)).body.items[0];
  expect(result.changesTotal).toBe(60);
  expect(result.changes).toHaveLength(1);
});

test("directory and database errors become a generic 503; absent active tenant is forbidden", async () => {
  await fixture("ready", { controller: { resolveShop: async () => { throw new Error("directory secret"); } } })
    .call().expect(503, { error: "Shopify changelog is temporarily unavailable" });
  await fixture("ready", { controller: { repository: { baseline: async () => { throw new Error("SQL secret"); } } } })
    .call().expect(503, { error: "Shopify changelog is temporarily unavailable" });
  await fixture().call({}, sign({ brand: "C" })).expect(403);
});

const mysqlTest = process.env.CHANGELOG_TEST_MYSQL ? test : test.skip;
mysqlTest("MySQL executes the timeline against two tenant fixtures with tied microseconds and large IDs", async () => {
  const mysql = require("mysql2/promise");
  const url = new URL(process.env.CHANGELOG_TEST_MYSQL);
  if (!["localhost", "127.0.0.1"].includes(url.hostname) || url.pathname !== "/changelog_ci") {
    throw new Error("Use the disposable local changelog_ci database");
  }
  const connection = await mysql.createConnection({
    host: url.hostname, port: Number(url.port || 3306), user: url.username, password: url.password,
    database: "changelog_ci", dateStrings: true, supportBigNumbers: true, bigNumberStrings: true,
  });
  try {
    await connection.query("CREATE TEMPORARY TABLE shopify_changelog_sync_state (tenant_id CHAR(24), shop_domain VARCHAR(253), sync_kind VARCHAR(30), status VARCHAR(30))");
    await connection.query("CREATE TEMPORARY TABLE shopify_changelog_changes (id BIGINT UNSIGNED PRIMARY KEY, tenant_id CHAR(24), shop_domain VARCHAR(253), resource_type VARCHAR(10), resource_id VARCHAR(20), change_type VARCHAR(20), observed_at DATETIME(6), source_at DATETIME(6), diff_json JSON, KEY idx_timeline (tenant_id, observed_at, id))");
    await connection.query("CREATE TEMPORARY TABLE shopify_changelog_snapshots (tenant_id CHAR(24), shop_domain VARCHAR(253), resource_type VARCHAR(10), resource_id VARCHAR(20), state_json JSON)");
    await connection.execute("INSERT INTO shopify_changelog_sync_state VALUES (?, ?, 'baseline', 'ready')", [a.tenantId, a.shop]);
    for (const row of events) {
      await connection.execute("INSERT INTO shopify_changelog_changes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", [
        row.id, row.tenantId, row.shop, row.resource_type, row.resource_id, row.change_type || "updated",
        row.observed_at, row.source_at ?? null,
        JSON.stringify({ changes: row.changes || [], context: { name: row.context_name, currency: row.currency } }),
      ]);
    }
    await connection.execute("INSERT INTO shopify_changelog_snapshots VALUES (?, ?, 'theme', '42', ?)",
      [a.tenantId, a.shop, JSON.stringify({ name: "Dawn", hidden: "raw snapshot" })]);
    const { call } = fixture("ready", { controller: { repository: createChangelogRepository(connection) } });
    const first = (await call({ limit: 1 }).expect(200)).body;
    expect(first.items[0]).toMatchObject({ id: bigId, changes: [price] });
    const second = (await call({ cursor: first.nextCursor, limit: 1 }).expect(200)).body;
    expect(second.items[0]).toMatchObject({ id: "9007199254740993", resourceLabel: "Dawn" });
    expect(JSON.stringify(second)).not.toContain("raw snapshot");
    const last = (await call({ cursor: second.nextCursor, limit: 1 }).expect(200)).body;
    expect(last.items.map(({ id }) => id)).toEqual(["31"]);
    expect(last.nextCursor).toBeNull();
  } finally {
    await connection.end();
  }
});

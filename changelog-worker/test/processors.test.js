const test = require("node:test");
const assert = require("node:assert/strict");
const { createProcessor } = require("../src/processor");
const { createScheduler } = require("../src/scheduler");
const at = "2026-12-01T00:00:00Z";
const sqlDate = "2026-12-01 00:00:00.000000";
const shop = { tenant_id: "1".repeat(24), shop_domain: "demo.myshopify.com" };
const gqlTheme = (id, role) => ({ id: "gid://shopify/OnlineStoreTheme/" + id, name: role,
  role, themeStoreId: null, processing: false, processingFailed: false, createdAt: at, updatedAt: at });

test("theme create, metadata edit, publish and delete produce the expected atomic write plans", async () => {
  const plans = [];
  const state = new Map();
  let main = "10";
  let themeName = "Draft";
  const draft = gqlTheme("11", "UNPUBLISHED");
  const processor = createProcessor({
    async admission() { return { done: false }; },
    async snapshot(_shop, _type, id) { return state.get(id) || null; },
    async job() { return { revision: "1", main_theme_id: main }; },
    async commit(_shop, plan) { plans.push(plan); return { changes: 1 }; },
  }, {
    async authorize() {},
    async graphql(_shop, operation) {
      if (operation === "ThemeState") return { theme: { ...draft, name: themeName } };
      return { themes: { pageInfo: { hasNextPage: false }, nodes: [gqlTheme("10", "UNPUBLISHED"), gqlTheme("11", "MAIN")] } };
    },
  });
  const event = { ...shop, resource_type: "theme", resource_id: "11", source_at_kind: "triggered_at",
    source_at: "2026-12-02T00:00:00Z" };
  await processor.process({ ...event, topic: "themes/create" }, {}, { maxAttempts: 4 });
  assert.equal(plans.at(-1).writes[0].kind, "created");
  state.set("11", { revision: "1", source_updated_at: sqlDate, state_json: { name: "Draft", role: "UNPUBLISHED" } });
  themeName = "Renamed";
  await processor.process({ ...event, topic: "themes/update" }, {}, { maxAttempts: 4 });
  assert.equal(plans.at(-1).writes[0].state.name, "Renamed");
  state.set("10", { revision: "1", source_updated_at: sqlDate, state_json: { name: "Former", role: "MAIN" } });
  await processor.process({ ...event, topic: "themes/publish" }, {}, { maxAttempts: 4 });
  const { theme, writes } = plans.at(-1);
  assert.equal(theme.mainId, "11");
  assert.equal(theme.schedule, true);
  assert.equal(writes.find(({ id }) => id === "10").silent, true);
  assert.deepEqual(writes.find(({ id }) => id === "11").related,
    { previous_main: "10", main: "11", former_main_role: "UNPUBLISHED" });
  main = "11";
  await processor.process({ ...event, resource_id: "10", topic: "themes/delete" }, {}, { maxAttempts: 4 });
  assert.equal(plans.at(-1).writes[0].state, null);
});

test("deferred and duplicate receipts bypass all Shopify operations", async () => {
  for (const status of ["processed", "deferred", "parked"]) {
    const processor = createProcessor({ async admission() { return { done: true, status }; } }, {
      async authorize() { assert.fail("receipt must be checked before Shopify access"); },
    });
    await processor.process({ ...shop, topic: "products/update" }, {}, { maxAttempts: 4 });
  }
});

test("baseline restores the checkpoint and does not advance the cursor after a failed product page", async () => {
  const job = { ...shop, sync_kind: "baseline", status: "baselining",
    checkpoint_json: { stage: "products", cursor: "committed-page" } };
  const checkpoints = [];
  const repo = { async claim() { return job; }, async replayPending() { return null; },
    async checkpoint(_job, _settings, patch) { checkpoints.push(patch); } };
  const processor = { api() { return async (_operation, _query, vars) => {
    assert.equal(vars.after, "committed-page");
    return { products: { nodes: [{ id: "gid://shopify/Product/1", updatedAt: at }],
      pageInfo: { hasNextPage: true, endCursor: "uncommitted-page" } } };
  }; } };
  repo.renew = async () => {};
  repo.snapshot = async () => { throw new Error("simulated interrupted DB write"); };
  const scheduler = createScheduler(repo, processor, { pollMs: 10, retryBaseMs: 1 }, () => {});
  await scheduler.tick();
  assert.equal(checkpoints[0].checkpointJson.cursor, "committed-page");
  assert.equal(checkpoints[0].release, true);
});

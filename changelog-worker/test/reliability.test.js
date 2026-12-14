const test = require("node:test");
const assert = require("node:assert/strict");
const { keyFor } = require("../../events-service/contracts/shopify-change-v1");
const { createBatchHandler } = require("../src/consumer");
const timestamp = "2026-12-01T00:00:00Z";
const event = {
  schema_version: 1, tenant_id: "1".repeat(24), shop_domain: "test.myshopify.com", resource_type: "product",
  resource_id: "9007199254740999", topic: "products/delete", delivery_id: "test",
  event_id: null, api_version: "2026-10", source_at: timestamp, source_at_kind: "triggered_at", received_at: timestamp,
};
test("database failure leaves offset pending; post-commit offset failure replays a durable receipt", async () => {
  let state = "db_down";
  let writes = 0;
  let commits = 0;
  let seeks = 0;
  const handler = createBatchHandler({ processor: { async process() {
    if (state === "db_down") throw new Error("database");
    if (!writes) writes++;
  } }, consumer: { seek() { seeks++; }, async commitOffsets(offsets) {
    assert.equal(offsets[0].offset, "9007199254741000");
    if (state === "kafka_down") throw new Error("broker");
    commits++;
  } }, repo: {}, settings: { attempts: 4, retryCapMs: 1, retryBaseMs: 1 }, record() {}, stopping: () => false });
  const payload = { batch: { topic: "shopify-changes", partition: 0, highWatermark: "9007199254741000",
    messages: [{ offset: "9007199254740999", value: Buffer.from(JSON.stringify(event)),
      key: Buffer.from(keyFor(event)), timestamp: String(Date.now()) }] },
    heartbeat: async () => {}, isRunning: () => true, isStale: () => false, pause: () => () => {}, resolveOffset() {} };
  await handler(payload);
  assert.deepEqual([writes, commits, seeks], [0, 0, 1]);
  state = "kafka_down";
  await handler(payload);
  assert.deepEqual([writes, commits, seeks], [1, 0, 2]);
  state = "available";
  await handler(payload);
  assert.deepEqual([writes, commits, seeks], [1, 1, 2]);
});
test("theme Kafka key serializes different resources and product keys remain resource-specific", () => {
  const theme = { ...event, resource_type: "theme", topic: "themes/publish" };
  assert.equal(keyFor(theme), keyFor({ ...theme, resource_id: "91", topic: "themes/update" }));
  assert.notEqual(keyFor(event), keyFor({ ...event, resource_id: "91" }));
});

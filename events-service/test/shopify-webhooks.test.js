const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { createHmac } = require("node:crypto");
const { createWebhookHandler } = require("../routes/shopifyWebhooks");

test("Shopify ingress verifies raw input and awaits Kafka without leaking payload", async (t) => {
  const messages = [];
  let lookup = "a".repeat(24);
  let brokerDown = false;
  const server = http.createServer((req, res) => {
    void handler(req, Object.assign(res, { status(code) { this.statusCode = code; return this; } }));
  });
  const handler = createWebhookHandler({ publisher: { async publish(message) {
    if (brokerDown) throw new Error("offline");
    messages.push(message);
  } }, resolveShop: async () => {
    if (lookup === "ambiguous") throw new Error("duplicate_shop");
    return lookup;
  }, secrets: ["test-secret"], bodyLimit: 256, readMs: 1000, deadlineMs: 2000, lookupMs: 500, apiVersion: "2026-10", record() {} });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const send = (body, headers = {}) => fetch("http://127.0.0.1:" + server.address().port + "/webhooks/shopify", {
    method: "POST", body, headers: {
      "content-type": "application/json", "x-shopify-hmac-sha256": createHmac("sha256", "test-secret").update(body).digest("base64"),
      "x-shopify-webhook-id": "delivery-1", "x-shopify-shop-domain": "Sample.myshopify.com",
      "x-shopify-topic": "products/delete", "x-shopify-api-version": "2026-10", ...headers,
    },
  });
  const body = '{ "id": 18446744073709551615, "secret": "never-publish" }';
  assert.equal((await send(body)).status, 204);
  assert.equal((await send(body)).status, 204);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].topic, "shopify-changes");
  assert.equal(messages[0].key, "a".repeat(24) + "|sample.myshopify.com|product|18446744073709551615");
  assert.equal(JSON.parse(messages[0].value).resource_id, "18446744073709551615");
  assert.doesNotMatch(messages[0].value, /never-publish/);
  assert.equal((await send(body, { "x-shopify-hmac-sha256": "invalid" })).status, 401);
  assert.equal((await send('{"id":4,"admin_graphql_api_id":"gid://shopify/Product/5"}')).status, 400);
  assert.equal((await send("{")).status, 400);
  assert.equal((await send(" ".repeat(300))).status, 413);
  lookup = null;
  assert.equal((await send(body)).status, 204);
  lookup = "ambiguous";
  assert.equal((await send(body)).status, 503);
  lookup = "a".repeat(24);
  brokerDown = true;
  assert.equal((await send(body)).status, 503);
  assert.equal(messages.length, 2);
});

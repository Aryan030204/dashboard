const test = require("node:test");
const assert = require("node:assert/strict");
const { createShopifyClient } = require("../src/shopifyClient");

const settings = { tenantUrl: "http://router:3004", credentialKey: "k", version: "2026-10", timeoutMs: 1000 };
const shop = { tenant_id: "a".repeat(24), shop_domain: "shop.myshopify.com" };

const json = (status, body, headers = {}) => ({
  status, ok: status >= 200 && status < 300, headers: new Headers(headers), json: async () => body,
});

// `tokens` are returned by the router in turn; Shopify accepts only `valid`.
function fakes(tokens, valid, routerStatus = 200) {
  const lookups = [], sent = [];
  const fetchImpl = async (url, options) => {
    if (String(url).startsWith("http://router")) {
      lookups.push(JSON.parse(options.body));
      if (lookups.length > 1 && routerStatus !== 200) return json(routerStatus, {});
      return json(200, { shop_domain: shop.shop_domain, access_token: tokens.length > 1 ? tokens.shift() : tokens[0] });
    }
    const token = options.headers["x-shopify-access-token"];
    sent.push(token);
    if (token !== valid) return json(401, {});
    return json(200, { data: { ok: true } }, { "x-shopify-api-version": settings.version });
  };
  return { client: createShopifyClient(settings, { fetchImpl }), lookups, sent };
}

const run = (client) => client.graphql(shop, "Op", "query Op { ok }", {});

test("401 then success: asks with the rejected token and retries once", async () => {
  const { client, lookups, sent } = fakes(["A1", "A2"], "A2");
  assert.deepEqual(await run(client), { ok: true });
  assert.deepEqual(sent, ["A1", "A2"]);
  assert.equal(lookups[0].stale_token, undefined);
  assert.equal(lookups[1].stale_token, "A1");
  await run(client); // the new token is cached
  assert.deepEqual(sent, ["A1", "A2", "A2"]);
});

test("401 twice fails without looping", async () => {
  const { client, sent } = fakes(["A1", "A2"], "none");
  await assert.rejects(run(client), { code: "shopify_http_401", retryable: false });
  assert.deepEqual(sent, ["A1", "A2"]);
});

test("a legacy token that comes back unchanged is not resent", async () => {
  const { client, sent } = fakes(["A1"], "none");
  await assert.rejects(run(client), { code: "shopify_http_401", retryable: false });
  assert.deepEqual(sent, ["A1"]);
});

test("a temporary refresh failure stays retryable; reauthorization does not", async () => {
  await assert.rejects(run(fakes(["A1"], "A2", 503).client), { code: "credential_lookup", retryable: true });
  await assert.rejects(run(fakes(["A1"], "A2", 409).client), { code: "credential_lookup", retryable: false });
});

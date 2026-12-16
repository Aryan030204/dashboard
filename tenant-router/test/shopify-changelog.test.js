const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { buildShopifyChangelogRouter } = require("../src/routes/shopifyChangelog.routes");

test("pipeline credentials supply the shop while the active tenant supplies the changelog ID", async (t) => {
  const tenantId = "a".repeat(24);
  const credentialId = "b".repeat(24);
  const tenant = { _id: tenantId, brand_num: 42, shop_name: null, store_timezone: "Asia/Kolkata" };
  const credential = { _id: credentialId, brand_id: 42, shop_name: "Test", access_token: "encrypted" };
  let owners = [tenant];
  let mappings = [credential];
  const fakeQuery = (value) => {
    const query = { lean: async () => value };
    for (const method of ["collation", "select", "sort", "limit", "maxTimeMS"]) query[method] = () => query;
    return query;
  };
  const tenants = {
    find(query) {
      assert.equal(query.is_active, true);
      assert.equal(query.status, "active");
      assert.equal(query.shop_name, undefined);
      const brandNums = query.brand_num.$in || [query.brand_num];
      return fakeQuery(owners.filter((row) => brandNums.includes(row.brand_num)));
    },
    findOne(query) {
      assert.equal(query.is_active, true);
      assert.equal(query.status, "active");
      return fakeQuery(query.brand_id === "TEST" ? tenant : null);
    },
  };
  const credentials = {
    find(query) {
      assert.equal(query.is_active, true);
      if (query.shop_name.$in) {
        assert.ok(query.shop_name.$in.includes("test.myshopify.com"));
        return fakeQuery(mappings.filter((row) => query.shop_name.$in.includes(row.shop_name.toLowerCase())));
      }
      assert.equal(query.shop_name.$type, "string");
      assert.equal(query.access_token.$ne, "");
      return fakeQuery(mappings.filter((row) => !query._id || row._id > query._id.$gt));
    },
    findOne(query) {
      assert.equal(query.brand_id, 42);
      assert.equal(query.is_active, true);
      return fakeQuery(mappings.find((row) => row.brand_id === query.brand_id) || null);
    },
    decrypt: () => "token-42",
  };
  const app = express();
  app.use(express.json(), buildShopifyChangelogRouter({ tenants, credentials, env: {
    CHANGELOG_LOOKUP_KEY: "lookup", CHANGELOG_CREDENTIAL_KEY: "worker",
  } }));
  const server = await new Promise((resolve) => { const instance = app.listen(0, "127.0.0.1", () => resolve(instance)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const call = (path, key, tenant_id = tenantId, brand_key = "TEST", after) => fetch("http://127.0.0.1:" + server.address().port + path, {
    method: "POST", headers: { "content-type": "application/json", "x-changelog-key": key },
    body: JSON.stringify({ tenant_id, shop_domain: "test.myshopify.com", brand_key, after }),
  });
  assert.deepEqual(await (await call("/resolve", "lookup")).json(), { tenant_id: tenantId });
  assert.equal((await call("/read-scope", "worker")).status, 401);
  assert.equal((await call("/read-scope", "lookup", undefined, "UNKNOWN")).status, 404);
  assert.deepEqual(await (await call("/read-scope", "lookup")).json(), {
    tenant_id: tenantId, shop_domain: "test.myshopify.com", timezone: "Asia/Kolkata",
  });
  assert.equal((await call("/credentials", "lookup")).status, 401);
  assert.equal((await call("/credentials", "worker", credentialId)).status, 404);
  assert.deepEqual(await (await call("/credentials", "worker")).json(), { shop_domain: "test.myshopify.com", access_token: "token-42" });
  assert.equal((await call("/onboarding-candidates", "lookup")).status, 401);
  mappings = [
    credential,
    { _id: "c".repeat(24), brand_id: 50, shop_name: "unlinked.myshopify.com", access_token: "must-not-leak" },
  ];
  assert.deepEqual(await (await call("/onboarding-candidates", "worker")).json(), {
    shops: [{ tenant_id: tenantId, shop_domain: "test.myshopify.com" }], next: null,
  });
  assert.deepEqual(await (await call("/onboarding-candidates", "worker", undefined, undefined, credentialId)).json(), {
    shops: [], next: null,
  });
  owners = [];
  assert.equal((await call("/resolve", "lookup")).status, 404);
  owners = [tenant, { _id: "d".repeat(24), brand_num: 42 }];
  assert.equal((await call("/resolve", "lookup")).status, 409);
  assert.equal((await call("/read-scope", "lookup")).status, 409);
  owners = [tenant];
  mappings = [credential, { _id: "c".repeat(24), brand_id: 50, shop_name: "test.myshopify.com" }];
  assert.equal((await call("/resolve", "lookup")).status, 409);
  assert.equal((await call("/read-scope", "lookup")).status, 409);
});

test("a rejected expiring token is replaced through deployment-service; permanent tokens are not", async (t) => {
  const tenantId = "a".repeat(24);
  const credential = { _id: "b".repeat(24), brand_id: 42, shop_name: "test", access_token: "encrypted" };
  const fakeQuery = (value) => {
    const query = { lean: async () => value };
    for (const method of ["collation", "select", "sort", "limit", "maxTimeMS"]) query[method] = () => query;
    return query;
  };
  const tenants = { find: () => fakeQuery([{ _id: tenantId, brand_num: 42 }]) };
  const credentials = { find: () => fakeQuery([credential]), decrypt: () => "token-old" };
  const calls = [];
  let reply = () => new Response(JSON.stringify({ access_token: "token-new" }), { status: 200 });
  const app = express();
  app.use(express.json(), buildShopifyChangelogRouter({
    tenants, credentials,
    env: { CHANGELOG_LOOKUP_KEY: "lookup", CHANGELOG_CREDENTIAL_KEY: "worker",
      SHOPIFY_TOKEN_SERVICE_URL: "http://deployment-service:8001", SHOPIFY_TOKEN_SERVICE_KEY: "service" },
    fetchImpl: async (url, options) => { calls.push({ url: String(url), options }); return reply(); },
  }));
  const server = await new Promise((resolve) => { const instance = app.listen(0, "127.0.0.1", () => resolve(instance)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const call = (stale_token) => fetch("http://127.0.0.1:" + server.address().port + "/credentials", {
    method: "POST", headers: { "content-type": "application/json", "x-changelog-key": "worker" },
    body: JSON.stringify({ tenant_id: tenantId, shop_domain: "test.myshopify.com", stale_token }),
  });

  // Permanent token: returned as stored even when reported as rejected.
  assert.equal((await (await call("token-old")).json()).access_token, "token-old");
  assert.equal(calls.length, 0);

  credential.access_token_expires_at = new Date();
  assert.equal((await (await call()).json()).access_token, "token-old");
  assert.equal(calls.length, 0);
  assert.equal((await (await call("token-old")).json()).access_token, "token-new");
  assert.equal(calls[0].url, "http://deployment-service:8001/internal/shopify/token");
  assert.equal(calls[0].options.headers["x-token-service-key"], "service");
  assert.deepEqual(JSON.parse(calls[0].options.body), { brand_id: 42, stale_token: "token-old" });

  reply = () => new Response("{}", { status: 409 });
  assert.equal((await call("token-old")).status, 409);
  reply = () => new Response("{}", { status: 500 });
  assert.equal((await call("token-old")).status, 503);
  reply = () => { throw new Error("network down"); };
  assert.equal((await call("token-old")).status, 503);
});

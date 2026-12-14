const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { buildShopifyChangelogRouter } = require("../src/routes/shopifyChangelog.routes");

test("internal directory rejects ambiguity and projects only credentials scoped to the same tenant and shop", async (t) => {
  let rows = [{ _id: "a".repeat(24), brand_num: 42 }];
  const fakeQuery = (value) => {
    const query = { lean: async () => value };
    for (const method of ["collation", "select", "limit", "maxTimeMS"]) query[method] = () => query;
    return query;
  };
  const tenants = {
    find: () => fakeQuery(rows),
    findOne(query) {
      assert.equal(query.is_active, true);
      assert.equal(query.status, "active");
      return fakeQuery(query.brand_id === "TEST" ? {
        _id: "a".repeat(24), shop_name: "Test", store_timezone: "Asia/Kolkata",
      } : null);
    },
  };
  const credentials = {
    findOne(query) {
      assert.equal(query.brand_id, 42);
      assert.equal(query.is_active, true);
      assert.ok(query.shop_name.$in.includes("test.myshopify.com"));
      return fakeQuery({ access_token: "encrypted", db_password: "must-not-leak" });
    },
    decrypt: () => "token-42",
  };
  const app = express();
  app.use(express.json(), buildShopifyChangelogRouter({ tenants, credentials, env: {
    CHANGELOG_LOOKUP_KEY: "lookup", CHANGELOG_CREDENTIAL_KEY: "worker",
  } }));
  const server = await new Promise((resolve) => { const instance = app.listen(0, "127.0.0.1", () => resolve(instance)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const call = (path, key, tenant_id = "a".repeat(24), brand_key = "TEST") => fetch("http://127.0.0.1:" + server.address().port + path, {
    method: "POST", headers: { "content-type": "application/json", "x-changelog-key": key },
    body: JSON.stringify({ tenant_id, shop_domain: "test.myshopify.com", brand_key }),
  });
  assert.deepEqual(await (await call("/resolve", "lookup")).json(), { tenant_id: "a".repeat(24) });
  assert.equal((await call("/read-scope", "worker")).status, 401);
  assert.equal((await call("/read-scope", "lookup", undefined, "UNKNOWN")).status, 404);
  assert.deepEqual(await (await call("/read-scope", "lookup")).json(), {
    tenant_id: "a".repeat(24), shop_domain: "test.myshopify.com", timezone: "Asia/Kolkata",
  });
  assert.equal((await call("/credentials", "lookup")).status, 401);
  assert.equal((await call("/credentials", "worker", "b".repeat(24))).status, 404);
  assert.deepEqual(await (await call("/credentials", "worker")).json(), { shop_domain: "test.myshopify.com", access_token: "token-42" });
  rows = [];
  assert.equal((await call("/resolve", "lookup")).status, 404);
  rows = [{ _id: "a".repeat(24) }, { _id: "b".repeat(24) }];
  assert.equal((await call("/resolve", "lookup")).status, 409);
  assert.equal((await call("/read-scope", "lookup")).status, 409);
});

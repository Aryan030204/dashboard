// Run with: node --test tests/product_sessions_pipeline.shopify-auth.test.mjs
// The script is ESM inside a commonjs package and exports nothing, so this tests
// a temporary .mjs copy of it. Shopify, MySQL and the token service are faked.
import { test, beforeEach, afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import axios from "axios";

const copy = new URL(`../.sessions-pipeline-${process.pid}.mjs`, import.meta.url);
// node-cron is not a dependency of this package and only the main module schedules.
const source = fs
  .readFileSync(new URL("../product_sessions_pipeline.js", import.meta.url), "utf8")
  .replace('import cron from "node-cron";', "const cron = {};");
process.on("exit", () => fs.rmSync(copy, { force: true }));
fs.writeFileSync(
  copy,
  `${source}\nexport { processBrand, fetchShopifyQLSessions, fetchHourlyDimensionSessions };\n`,
);

process.env.DOTENV_CONFIG_PATH = "/nonexistent/.env";
process.env.SHOPIFY_TOKEN_SERVICE_URL = "http://tokens:8002";
process.env.SHOPIFY_TOKEN_SERVICE_KEY = "test-key";
process.env.SHOPIFYQL_HOURLY_DIM_MAX_RETRIES = "1";
const p = await import(copy.href);

let writes;
function makeBrand() {
  const conn = {
    async query(sql) {
      const text = String(sql);
      if (/^\s*(INSERT|DELETE|UPDATE|REPLACE|TRUNCATE)/i.test(text)) writes.push(text);
      if (/^\s*SHOW/i.test(text)) return [[{}], []];
      if (/SELECT NOW\(\)/.test(text)) return [[{ run_started_at: "2025-01-01 00:00:00" }], []];
      return [[], []];
    },
    release() {},
  };
  return {
    id: 7, tag: "tst", name: "TEST", shopName: "test-shop", apiVersion: "2025-10",
    accessToken: "tok", pool: { getConnection: async () => conn },
  };
}

const emptyResult = { status: 200, headers: {}, data: { data: { shopifyqlQuery: { tableData: { rows: [] }, parseErrors: [] } } } };
const unauthorized = { status: 401, headers: {}, data: {} };

beforeEach(() => {
  writes = [];
  for (const level of ["log", "warn", "error"]) mock.method(console, level, () => {});
});
afterEach(() => mock.restoreAll());

const tokenService = (status, token) =>
  mock.method(globalThis, "fetch", async () => ({ status, json: async () => ({ access_token: token }) }));

test("401 then success: retries once with the new token and keeps it", async () => {
  const service = tokenService(200, "tok2");
  const post = mock.method(axios, "post", async (_u, _b, options) =>
    options.headers["X-Shopify-Access-Token"] === "tok2" ? emptyResult : unauthorized,
  );
  const brand = makeBrand();
  assert.deepEqual(await p.fetchShopifyQLSessions(brand, "2024-06-01"), []);
  assert.equal(brand.accessToken, "tok2");
  assert.equal(post.mock.callCount(), 2);
  assert.equal(service.mock.callCount(), 1);
});

test("401 twice fails; a legacy token is not retried", async () => {
  tokenService(200, "tok2");
  const post = mock.method(axios, "post", async () => unauthorized);
  await assert.rejects(p.fetchShopifyQLSessions(makeBrand(), "2024-06-01"), /rejected the refreshed token/);
  assert.equal(post.mock.callCount(), 2);

  mock.restoreAll();
  tokenService(200, "tok");
  const legacy = mock.method(axios, "post", async () => unauthorized);
  await assert.rejects(p.fetchShopifyQLSessions(makeBrand(), "2024-06-01"), /no newer token/);
  assert.equal(legacy.mock.callCount(), 1);
});

test("an unrecoverable 401 deletes and writes nothing", async () => {
  tokenService(503);
  mock.method(axios, "get", async () => unauthorized);
  mock.method(axios, "post", async () => unauthorized);
  await p.processBrand(makeBrand(), "2024-06-01");
  assert.deepEqual(writes, []);
});

test("a partial hourly fetch is a failure, not a shorter day", async () => {
  mock.method(globalThis, "setTimeout", (fn) => queueMicrotask(fn));
  mock.method(axios, "post", async () => ({ status: 403, headers: {}, data: {} }));
  await assert.rejects(p.fetchHourlyDimensionSessions(makeBrand(), "2024-06-01"), /could not be fetched/);
});

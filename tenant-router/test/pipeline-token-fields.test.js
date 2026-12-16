const { test } = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const mongoose = require("mongoose");
const { MongoMemoryServer } = require("mongodb-memory-server");

process.env.PASSWORD_AES_KEY = "dummy-test-key";
process.env.X_PIPELINE_KEY = "pipeline-key";
const PipelineCreds = require("../src/models/pipelineCreds.model");
const pipelineRoutes = require("../src/routes/pipeline.routes");

const base = (brandId) => ({
  brand_id: brandId,
  brand_name: `B${brandId}`,
  db_host: "db",
  port: 3306,
  db_password: "pw",
  db_user: "admin",
  access_token: "shpat_access",
  api_version: "2026-01",
  app_id_mapping: "{}",
  brand_tag: `b${brandId}`,
  db_database: `B${brandId}`,
  my_sql_url: "mysql://x",
  shop_name: `shop-${brandId}`,
  store_timezone: "Asia/Kolkata",
});

const tokenFields = {
  refresh_token: "shprt_refresh",
  access_token_expires_at: "2026-12-16T13:00:00.000Z",
  refresh_token_expires_at: "2027-03-16T12:00:00.000Z",
};

test("expiring credential fields are stored encrypted and never returned", async (t) => {
  const mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  const app = express();
  app.use(express.json());
  app.use("/pipeline", pipelineRoutes);
  const server = app.listen(0);
  t.after(async () => {
    server.close();
    await mongoose.disconnect();
    await mongo.stop();
  });
  const call = async (method, path, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/pipeline${path}`, {
      method,
      headers: { "content-type": "application/json", "x-pipeline-key": "pipeline-key" },
      body: body && JSON.stringify(body),
    });
    return { status: response.status, text: await response.text() };
  };
  // no key, a wrong key, or an unconfigured router: nothing is served
  const url = `http://127.0.0.1:${server.address().port}/pipeline/brands`;
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await fetch(url, { headers: { "x-pipeline-key": "wrong" } })).status, 401);
  delete process.env.X_PIPELINE_KEY;
  assert.equal((await fetch(url, { headers: { "x-pipeline-key": "pipeline-key" } })).status, 401);
  process.env.X_PIPELINE_KEY = "pipeline-key";

  const hidden = (text) => {
    assert.ok(!text.includes('"refresh_token"'), "refresh_token must not be returned");
    assert.ok(!text.includes("shprt_refresh"));
  };
  const stored = (brandId) => PipelineCreds.collection.findOne({ brand_id: brandId });

  const created = await call("POST", "/credentials/create", { ...base(1), ...tokenFields });
  assert.equal(created.status, 201);
  hidden(created.text);
  const doc = await stored(1);
  assert.ok(doc.refresh_token.includes(":"));
  assert.equal(PipelineCreds.decrypt(doc.refresh_token), "shprt_refresh");
  assert.ok(doc.access_token_expires_at instanceof Date);
  assert.ok(doc.refresh_token_expires_at instanceof Date);

  hidden((await call("GET", "/brands/1")).text);
  process.env.RETURN_DECRYPTED_PIPELINECREDS = "true";
  hidden((await call("GET", "/brands/1")).text);
  delete process.env.RETURN_DECRYPTED_PIPELINECREDS;

  const updated = await call("PUT", `/credentials/${doc._id}`, { api_version: "2026-04" });
  assert.equal(updated.status, 200);
  hidden(updated.text);
  assert.equal((await stored(1)).refresh_token, doc.refresh_token, "update must keep the stored token");

  // legacy records need none of the new fields
  assert.equal((await call("POST", "/credentials/create", base(2))).status, 201);
  const legacy = await stored(2);
  for (const field of Object.keys(tokenFields)) assert.equal(field in legacy, false, field);
  assert.equal((await call("GET", "/brands/2")).status, 200);
});

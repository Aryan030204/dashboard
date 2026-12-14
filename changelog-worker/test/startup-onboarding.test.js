const { test } = require("node:test");
const assert = require("node:assert/strict");
const { onboardRemaining } = require("../src/startupOnboarding");

test("startup onboarding resumes across pages and preserves existing baselines", async () => {
  const shop = (id, name) => ({ tenant_id: id.repeat(24), shop_domain: `${name}.myshopify.com` });
  const existing = shop("a", "existing");
  const unverified = shop("b", "unverified");
  const remaining = shop("c", "remaining");
  const baselines = new Map([[existing.tenant_id, "ready"]]);
  const repo = {
    job: async ({ tenant_id }) => baselines.get(tenant_id),
    onboard: async ({ tenant_id }) => {
      assert.equal(baselines.has(tenant_id), false);
      baselines.set(tenant_id, "baselining");
      return true;
    },
  };
  const client = { async authorize(candidate) {
    assert.notEqual(candidate.tenant_id, existing.tenant_id);
    if (candidate.tenant_id === unverified.tenant_id) throw new Error("Missing credential");
  } };
  const cursors = [];
  const fetchDirectory = async (url, options) => {
    assert.equal(url.pathname, "/internal/shopify-changelog/onboarding-candidates");
    assert.equal(options.headers["x-changelog-key"], "worker-key");
    const { after } = JSON.parse(options.body);
    cursors.push(after);
    return Response.json(after === null
      ? { shops: [existing, unverified], next: unverified.tenant_id }
      : { shops: [remaining], next: null });
  };
  const settings = { tenantUrl: "http://tenant-router:3004", credentialKey: "worker-key", timeoutMs: 1000 };
  const signal = new AbortController().signal;
  assert.deepEqual(await onboardRemaining(settings, repo, client, signal, fetchDirectory), {
    onboarded: 1, skipped: 1, retryableFailure: false,
  });
  assert.deepEqual(await onboardRemaining(settings, repo, client, signal, fetchDirectory), {
    onboarded: 0, skipped: 1, retryableFailure: false,
  });
  assert.deepEqual(cursors, [null, unverified.tenant_id, null, unverified.tenant_id]);
  assert.deepEqual([...baselines.values()], ["ready", "baselining"]);
});

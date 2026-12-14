const { normalizeShop } = require("../../events-service/contracts/shopify-change-v1");

const tenantIdPattern = /^[0-9a-f]{24}$/;

async function onboardRemaining(settings, repo, client, signal, fetchImpl = fetch) {
  const url = new URL("/internal/shopify-changelog/onboarding-candidates", settings.tenantUrl);
  let after = null;
  let onboarded = 0;
  let skipped = 0;
  let retryableFailure = false;

  do {
    if (signal.aborted) break;
    const response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-changelog-key": settings.credentialKey },
      body: JSON.stringify({ after }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(settings.timeoutMs)]),
      redirect: "error",
    });
    if (!response.ok) throw new Error("Tenant directory request failed");
    const { shops, next } = await response.json();
    if (!Array.isArray(shops) || (next !== null &&
        (typeof next !== "string" || !tenantIdPattern.test(next) || (after && next <= after)))) {
      throw new Error("Invalid tenant directory page");
    }
    for (const shop of shops) {
      if (signal.aborted) break;
      if (typeof shop?.tenant_id !== "string" || !tenantIdPattern.test(shop.tenant_id) ||
          !shop.shop_domain || normalizeShop(shop.shop_domain) !== shop.shop_domain) {
        throw new Error("Invalid tenant directory shop");
      }
      const existing = await repo.job(shop, "baseline");
      // Never restart a baseline that stopped with an error; that needs an operator.
      const unstarted = existing?.status === "baselining" && existing.next_run_at === null && !existing.error_code;
      if (existing && !(settings.autoActivate && unstarted)) continue;
      try {
        await client.authorize(shop);
      } catch (error) {
        skipped++;
        if (error.retryable) retryableFailure = true;
        continue;
      }
      if (signal.aborted) break;
      if (!existing && await repo.onboard(shop)) onboarded++;
      if (settings.autoActivate) await repo.activate(shop);
    }
    after = next;
  } while (after);

  return { onboarded, skipped, retryableFailure };
}

module.exports = { onboardRemaining };

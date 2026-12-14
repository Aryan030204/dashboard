function createShopLookup({ base, key, ttlMs = 30000, limit = 1000, fetchImpl = fetch }) {
  const cache = new Map();
  return async function lookup(shop, timeout) {
    const hit = cache.get(shop);
    if (hit && hit.expires > Date.now()) return hit.tenant;
    cache.delete(shop);
    const response = await fetchImpl(new URL("/internal/shopify-changelog/resolve", base), {
      method: "POST", headers: { "content-type": "application/json", "x-changelog-key": key },
      body: JSON.stringify({ shop_domain: shop }), signal: AbortSignal.timeout(timeout), redirect: "error",
    });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error("shop_lookup_unavailable");
    const { tenant_id: tenant } = await response.json();
    if (typeof tenant !== "string" || !/^[0-9a-f]{24}$/.test(tenant)) throw new Error("invalid_tenant_route");
    if (cache.size >= limit) cache.delete(cache.keys().next().value);
    cache.set(shop, { tenant, expires: Date.now() + ttlMs });
    return tenant;
  };
}
module.exports = { createShopLookup };

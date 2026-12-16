const express = require("express");
const { timingSafeEqual } = require("node:crypto");
const Tenant = require("../models/tenant.model");
const PipelineCreds = require("../models/pipelineCreds.model");

function equalKey(supplied, expected) {
  if (!supplied || !expected) return false;
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

const canonicalShopPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/;
const tenantIdPattern = /^[0-9a-f]{24}$/;
const activeTenant = { is_active: true, status: "active" };

function storedShop(value) {
  const name = typeof value === "string" ? value.toLowerCase() : "";
  return name && (name.includes(".") ? name : name + ".myshopify.com");
}

function buildShopifyChangelogRouter({
  tenants = Tenant, credentials = PipelineCreds, env = process.env, fetchImpl = fetch,
} = {}) {
  const router = express.Router();
  // The credential key releases decrypted Shopify tokens, so it must not be the key read-only services hold.
  const credentialKey = env.CHANGELOG_CREDENTIAL_KEY === env.CHANGELOG_LOOKUP_KEY ? undefined : env.CHANGELOG_CREDENTIAL_KEY;
  if (env.CHANGELOG_CREDENTIAL_KEY && !credentialKey) {
    console.error("CHANGELOG_CREDENTIAL_KEY must differ from CHANGELOG_LOOKUP_KEY; changelog credential endpoints are disabled");
  }
  function activeShopCredentials(shop, fields = "brand_id") {
    return credentials.find({ shop_name: { $in: [shop, shop.split(".")[0]] }, is_active: true })
      .collation({ locale: "en", strength: 2 }).select(fields).limit(2).maxTimeMS(700).lean();
  }

  function activeTenantsForBrand(brandNum) {
    return tenants.find({ ...activeTenant, brand_num: brandNum }).select("_id").limit(2).maxTimeMS(700).lean();
  }

  // deployment-service is the only place expiring tokens are refreshed.
  async function currentToken(brandId, staleToken) {
    if (!env.SHOPIFY_TOKEN_SERVICE_URL || !env.SHOPIFY_TOKEN_SERVICE_KEY) return { status: 503 };
    const response = await fetchImpl(new URL("/internal/shopify/token", env.SHOPIFY_TOKEN_SERVICE_URL), {
      method: "POST",
      headers: { "content-type": "application/json", "x-token-service-key": env.SHOPIFY_TOKEN_SERVICE_KEY },
      body: JSON.stringify({ brand_id: brandId, stale_token: staleToken }),
      signal: AbortSignal.timeout(25000),
      redirect: "error",
    });
    if (!response.ok) {
      console.error("[ShopifyChangelog] token service returned " + response.status + " for brand " + brandId);
      // 409: the merchant has to reauthorize. Anything else may succeed later.
      return { status: response.status === 409 ? 409 : 503 };
    }
    const { access_token: token } = await response.json();
    return token ? { status: 200, token } : { status: 503 };
  }

  router.post("/read-scope", async (req, res) => {
    if (!equalKey(req.get("x-changelog-key"), env.CHANGELOG_LOOKUP_KEY)) return res.status(401).end();
    const brand = req.body?.brand_key;
    if (typeof brand !== "string" || !/^[A-Z0-9][A-Z0-9_.-]{0,63}$/.test(brand)) return res.status(400).end();
    try {
      const tenant = await tenants.findOne({ ...activeTenant, brand_id: brand })
        .select("_id brand_num store_timezone").maxTimeMS(700).lean();
      if (!tenant) return res.status(404).end();
      const tenantId = String(tenant._id);
      const mapping = Number.isSafeInteger(tenant.brand_num)
        ? await credentials.findOne({ brand_id: tenant.brand_num, is_active: true }).select("shop_name").maxTimeMS(700).lean()
        : null;
      const shop = storedShop(mapping?.shop_name);
      if (shop) {
        if (!canonicalShopPattern.test(shop)) return res.status(409).end();
        const [mappings, owners] = await Promise.all([
          activeShopCredentials(shop), activeTenantsForBrand(tenant.brand_num),
        ]);
        if (mappings.length !== 1 || mappings[0].brand_id !== tenant.brand_num) return res.status(409).end();
        if (owners.length !== 1 || String(owners[0]._id) !== tenantId) return res.status(409).end();
      }
      return res.set("Cache-Control", "no-store").json({
        tenant_id: tenantId, shop_domain: shop || null, timezone: tenant.store_timezone || null,
      });
    } catch {
      return res.status(503).end();
    }
  });

  router.post("/onboarding-candidates", async (req, res) => {
    if (!equalKey(req.get("x-changelog-key"), credentialKey)) return res.status(401).end();
    const after = req.body?.after;
    if (after != null && (typeof after !== "string" || !tenantIdPattern.test(after))) return res.status(400).end();
    const filter = { is_active: true, shop_name: { $type: "string", $ne: "" }, access_token: { $type: "string", $ne: "" } };
    if (after) filter._id = { $gt: after };
    try {
      const pageSize = 100;
      const rows = await credentials.find(filter).sort({ _id: 1 }).select("_id brand_id shop_name").limit(pageSize + 1).maxTimeMS(1500).lean();
      const next = rows.length > pageSize ? String(rows[pageSize - 1]._id) : null;
      const page = rows.slice(0, pageSize);
      const brandNums = page.map((row) => row.brand_id).filter(Number.isSafeInteger);
      const owners = await tenants.find({ ...activeTenant, brand_num: { $in: brandNums } })
        .select("_id brand_num").maxTimeMS(1500).lean();
      const ownerIds = new Map();
      for (const owner of owners) {
        ownerIds.set(owner.brand_num, ownerIds.has(owner.brand_num) ? null : String(owner._id));
      }
      const shops = page.map((row) => ({
        tenant_id: ownerIds.get(row.brand_id), shop_domain: storedShop(row.shop_name),
      })).filter(({ tenant_id, shop_domain }) => tenant_id && tenantIdPattern.test(tenant_id) && canonicalShopPattern.test(shop_domain));
      return res.set("Cache-Control", "no-store").json({ shops, next });
    } catch {
      return res.status(503).end();
    }
  });

  function handler(includeToken) {
    return async (req, res) => {
      const expected = includeToken ? credentialKey : env.CHANGELOG_LOOKUP_KEY;
      if (!equalKey(req.get("x-changelog-key"), expected)) return res.status(401).end();
      const { shop_domain: shop, tenant_id: tenantId, stale_token: staleToken } = req.body || {};
      if (typeof shop !== "string" || !canonicalShopPattern.test(shop) ||
          (includeToken && (typeof tenantId !== "string" || !tenantIdPattern.test(tenantId)))) {
        return res.status(400).end();
      }
      try {
        const matches = await activeShopCredentials(shop, includeToken ? "brand_id access_token access_token_expires_at" : "brand_id");
        if (!matches.length) return res.status(404).end();
        if (matches.length !== 1) return res.status(409).end();
        const [credential] = matches;
        if (!Number.isSafeInteger(credential.brand_id)) return res.status(404).end();
        const owners = await activeTenantsForBrand(credential.brand_id);
        if (!owners.length) return res.status(404).end();
        if (owners.length !== 1) return res.status(409).end();
        const [tenant] = owners;
        if (!includeToken) return res.json({ tenant_id: String(tenant._id) });
        if (String(tenant._id) !== tenantId) return res.status(404).end();
        if (!credential.access_token) return res.status(404).end();
        let token = credentials.decrypt(credential.access_token);
        if (!token || token.includes(":")) return res.status(503).end();
        // Only expiring credentials have an expiry; permanent tokens are returned as stored.
        if (typeof staleToken === "string" && staleToken && credential.access_token_expires_at) {
          const current = await currentToken(credential.brand_id, staleToken);
          if (current.status !== 200) return res.status(current.status).end();
          token = current.token;
        }
        return res.set("Cache-Control", "no-store").json({ shop_domain: shop, access_token: token });
      } catch {
        return res.status(503).end();
      }
    };
  }
  router.post("/resolve", handler(false));
  router.post("/credentials", handler(true));
  return router;
}
module.exports = { buildShopifyChangelogRouter };

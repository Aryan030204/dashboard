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

function buildShopifyChangelogRouter({ tenants = Tenant, credentials = PipelineCreds, env = process.env } = {}) {
  const router = express.Router();
  function activeShopOwners(shop) {
    return tenants.find({ shop_name: { $in: [shop, shop.split(".")[0]] }, is_active: true, status: "active" })
      .collation({ locale: "en", strength: 2 }).select("_id brand_num").limit(2).maxTimeMS(700).lean();
  }

  router.post("/read-scope", async (req, res) => {
    if (!equalKey(req.get("x-changelog-key"), env.CHANGELOG_LOOKUP_KEY)) return res.status(401).end();
    const brand = req.body?.brand_key;
    if (typeof brand !== "string" || !/^[A-Z0-9][A-Z0-9_.-]{0,63}$/.test(brand)) return res.status(400).end();
    try {
      const tenant = await tenants.findOne({ brand_id: brand, is_active: true, status: "active" })
        .select("_id shop_name store_timezone").maxTimeMS(700).lean();
      if (!tenant) return res.status(404).end();
      const stored = typeof tenant.shop_name === "string" ? tenant.shop_name.toLowerCase() : "";
      const shop = stored && (stored.includes(".") ? stored : stored + ".myshopify.com");
      const tenantId = String(tenant._id);
      if (shop) {
        if (!canonicalShopPattern.test(shop)) return res.status(409).end();
        const owners = await activeShopOwners(shop);
        if (owners.length !== 1 || String(owners[0]._id) !== tenantId) return res.status(409).end();
      }
      return res.set("Cache-Control", "no-store").json({
        tenant_id: tenantId, shop_domain: shop || null, timezone: tenant.store_timezone || null,
      });
    } catch {
      return res.status(503).end();
    }
  });

  function handler(includeToken) {
    return async (req, res) => {
      const expected = includeToken ? env.CHANGELOG_CREDENTIAL_KEY : env.CHANGELOG_LOOKUP_KEY;
      if (!equalKey(req.get("x-changelog-key"), expected)) return res.status(401).end();
      const { shop_domain: shop, tenant_id: tenantId } = req.body || {};
      if (typeof shop !== "string" || !canonicalShopPattern.test(shop) ||
          (includeToken && (typeof tenantId !== "string" || !/^[0-9a-f]{24}$/.test(tenantId)))) {
        return res.status(400).end();
      }
      try {
        const shops = [shop, shop.split(".")[0]];
        const matches = await activeShopOwners(shop);
        if (!matches.length) return res.status(404).end();
        if (matches.length !== 1) return res.status(409).end();
        const tenant = matches[0];
        if (!includeToken) return res.json({ tenant_id: String(tenant._id) });
        if (String(tenant._id) !== tenantId) return res.status(404).end();
        const credential = await credentials.findOne({ brand_id: tenant.brand_num, is_active: true, shop_name: { $in: shops } })
          .collation({ locale: "en", strength: 2 }).select("access_token").maxTimeMS(700).lean();
        if (!credential?.access_token) return res.status(404).end();
        const token = credentials.decrypt(credential.access_token);
        if (!token || token.includes(":")) return res.status(503).end();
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

const { resolveShopSubdomain } = require("./shop");

// The base address of a brand's Shopify store, e.g. "https://ajmalksa.myshopify.com" (Shopify redirects it to the
// brand's own domain), or null when the shop is unknown. Taken from SHOP_NAME_<BRAND> first, then from the tenant
// record's shop_name. Accepts a bare shop name, "<shop>.myshopify.com", or a full URL.
function storeBaseUrl(brandKey, tenantShopName) {
  const raw = String(resolveShopSubdomain(brandKey) || tenantShopName || "").trim().toLowerCase();
  if (!raw) return null;
  const host = raw.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(host)) return null;
  return `https://${host.includes(".") ? host : `${host}.myshopify.com`}`;
}

module.exports = { storeBaseUrl };

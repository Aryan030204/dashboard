const SHOPIFY_TOPIC = "shopify-changes";
const topics = Object.freeze(["products/create", "products/update", "products/delete",
  "themes/create", "themes/update", "themes/delete", "themes/publish"]);
const fields = ["schema_version", "tenant_id", "shop_domain", "resource_type", "resource_id",
  "topic", "delivery_id", "event_id", "api_version", "source_at", "source_at_kind", "received_at"];

function normalizeShop(value) {
  if (typeof value !== "string") return null;
  const shop = value.toLowerCase();
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/.test(shop) ? shop : null;
}

function resourceId(value, type) {
  if (typeof value !== "string") return null;
  const id = value.startsWith("gid://") ? value.split("/").at(-1) : value;
  if (!/^[1-9]\d{0,19}$/.test(id) || BigInt(id) > 18446744073709551615n) return null;
  if (value === id) return id;
  const types = type === "product" ? ["Product"] : ["Theme", "OnlineStoreTheme"];
  return types.some((name) => value === "gid://shopify/" + name + "/" + id) ? id : null;
}

function timestamp(value) {
  return typeof value === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

function identifier(value) {
  return typeof value === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(value);
}

function validEnvelope(event) {
  return Boolean(event && Object.keys(event).length === fields.length &&
    fields.every((field) => Object.hasOwn(event, field)) && event.schema_version === 1 &&
    typeof event.tenant_id === "string" && /^[0-9a-f]{24}$/.test(event.tenant_id) &&
    typeof event.shop_domain === "string" && normalizeShop(event.shop_domain) === event.shop_domain &&
    topics.includes(event.topic) && event.resource_type === (event.topic.startsWith("products/") ? "product" : "theme") &&
    typeof event.resource_id === "string" && resourceId(event.resource_id, event.resource_type) === event.resource_id &&
    identifier(event.delivery_id) &&
    (event.event_id === null || identifier(event.event_id)) && /^\d{4}-(01|04|07|10)$/.test(event.api_version) &&
    (event.source_at === null ? event.source_at_kind === "unavailable" :
      timestamp(event.source_at) && ["triggered_at", "payload_updated_at"].includes(event.source_at_kind)) &&
    timestamp(event.received_at));
}

function keyFor(event) {
  const shop = [event.tenant_id, event.shop_domain, event.resource_type];
  if (event.resource_type === "product") shop.push(event.resource_id);
  return shop.join("|");
}

module.exports = { SHOPIFY_TOPIC, topics, normalizeShop, resourceId, timestamp, identifier, validEnvelope, keyFor };

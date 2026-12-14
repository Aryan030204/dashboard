const { createHmac, timingSafeEqual } = require("node:crypto");
const { TextDecoder } = require("node:util");
const { SHOPIFY_TOPIC, topics, normalizeShop, resourceId, validEnvelope, keyFor } = require("../contracts/shopify-change-v1");

const PATH = "/webhooks/shopify";
const decoder = new TextDecoder("utf-8", { fatal: true });

function readHeader(req, name) {
  const values = req.headersDistinct[name];
  if (values?.length > 1) throw new Error("duplicate_header");
  return values?.[0] ?? null;
}

function verified(bytes, signature, secrets) {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(signature || "")) return false;
  const presented = Buffer.from(signature, "base64");
  return secrets.map((secret) => timingSafeEqual(createHmac("sha256", secret).update(bytes).digest(), presented)).includes(true);
}

// Each store's custom app signs with its own secret. The setting is a JSON object of shop domain to secret,
// or to [current, previous] while a secret is being rotated. Secret values are never logged.
function parseShopSecrets(raw, warn = console.warn) {
  const result = new Map();
  if (!String(raw || "").trim()) return result;
  let parsed;
  try { parsed = JSON.parse(raw); } catch { parsed = null; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    warn("SHOPIFY_WEBHOOK_SECRETS is not a JSON object; no per-store secrets loaded");
    return result;
  }
  let ignored = 0;
  for (const [domain, value] of Object.entries(parsed)) {
    const shop = normalizeShop(domain.trim());
    const list = [value].flat().filter((secret) => typeof secret === "string" && secret.trim()).map((secret) => secret.trim());
    if (shop && list.length) result.set(shop, list);
    else ignored++;
  }
  if (ignored) warn("SHOPIFY_WEBHOOK_SECRETS entries ignored (invalid shop domain or empty secret): " + ignored);
  return result;
}

function parsePayload(bytes) {
  const text = decoder.decode(bytes);
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("payload");
  // Preserve integer lexemes on Node 20, including numeric IDs larger than MAX_SAFE_INTEGER.
  return JSON.parse(text.replace(/"(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g,
    (token) => token.startsWith('"') ? token : JSON.stringify(token)));
}

function createWebhookHandler({ publisher, resolveShop, secrets, shopSecrets = new Map(), bodyLimit, readMs, deadlineMs, lookupMs, apiVersion, record }) {
  // Comma-separated so an API version upgrade can accept the old and new values together.
  const apiVersions = new Set(String(apiVersion).split(",").map((value) => value.trim()).filter(Boolean));
  return async function shopifyWebhook(req, res) {
    const started = Date.now();
    const receivedAt = new Date(started).toISOString();
    const send = (status, outcome) => {
      if (res.headersSent || res.destroyed) return;
      record(outcome);
      res.status(status).end();
    };
    const timer = setTimeout(() => send(503, "deadline"), deadlineMs);
    const bodyTimer = setTimeout(() => send(503, "body_timeout"), readMs);
    try {
      if (!secrets.length && !shopSecrets.size) return send(503, "disabled");
      if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] || "") ||
          !/^(?:identity)?$/i.test(req.headers["content-encoding"] || "")) return send(415, "content_type");
      if (Number(req.headers["content-length"]) > bodyLimit) return send(413, "oversize");
      const chunks = [];
      let size = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        if (res.headersSent) return;
        size += chunk.length;
        if (size > bodyLimit) {
          req.resume();
          return send(413, "oversize");
        }
        chunks.push(chunk);
      }
      clearTimeout(bodyTimer);
      if (res.headersSent) return;
      const bytes = Buffer.concat(chunks);
      let envelope;
      try {
        const shop = normalizeShop(readHeader(req, "x-shopify-shop-domain"));
        // The shop header only picks the key; the signature must still match that store's own secret.
        if (!verified(bytes, readHeader(req, "x-shopify-hmac-sha256"), shopSecrets.get(shop) || secrets)) return send(401, "hmac");
        const topic = readHeader(req, "x-shopify-topic");
        const version = readHeader(req, "x-shopify-api-version");
        if (!shop || !topics.includes(topic) || !apiVersions.has(version)) return send(400, "headers");
        const payload = parsePayload(bytes);
        const type = topic.startsWith("products/") ? "product" : "theme";
        const gid = payload.admin_graphql_api_id == null ? null : resourceId(payload.admin_graphql_api_id, type);
        const id = payload.id == null ? null : resourceId(payload.id, type);
        if ((payload.admin_graphql_api_id != null && !gid) || (payload.id != null && !id) ||
            (gid && id && gid !== id)) return send(400, "resource_id");
        const triggered = readHeader(req, "x-shopify-triggered-at");
        const source = triggered ?? payload.updated_at ?? null;
        envelope = {
          schema_version: 1, tenant_id: "0".repeat(24), shop_domain: shop, resource_type: type,
          resource_id: gid || id, topic, delivery_id: readHeader(req, "x-shopify-webhook-id"),
          event_id: readHeader(req, "x-shopify-event-id"), api_version: version, source_at: source,
          source_at_kind: triggered != null ? "triggered_at" : source != null ? "payload_updated_at" : "unavailable",
          received_at: receivedAt,
        };
        if (!validEnvelope(envelope)) return send(400, "payload");
      } catch {
        return send(400, "payload");
      }
      try {
        envelope.tenant_id = await resolveShop(envelope.shop_domain,
          Math.max(1, Math.min(lookupMs, deadlineMs - (Date.now() - started))));
      } catch {
        return send(503, "tenant_lookup");
      }
      if (res.headersSent) return;
      if (!envelope.tenant_id) return send(204, "unknown_shop");
      if (!validEnvelope(envelope)) return send(503, "tenant_lookup");
      try {
        await publisher.publish({ topic: SHOPIFY_TOPIC, key: keyFor(envelope), value: JSON.stringify(envelope) });
        return send(204, "accepted");
      } catch {
        return send(503, "kafka_publish");
      }
    } catch {
      return send(400, "body_read");
    } finally {
      clearTimeout(timer);
      clearTimeout(bodyTimer);
      if (!req.complete && !req.destroyed) req.resume();
    }
  };
}

module.exports = { PATH, createWebhookHandler, parseShopSecrets };

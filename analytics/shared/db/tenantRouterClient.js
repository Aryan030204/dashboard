// Canonical location. Moved from lib/tenantRouterClient.js
// lib/tenantRouterClient.js now re-exports from here.

const axios = require("axios");
const crypto = require("crypto");
const { LRUCache } = require("lru-cache");
const logger = require("../utils/logger");
const { getBrands } = require("../../config/brands");
const { DEFAULT_TIMEZONE, normalizeTimezone } = require("../utils/date");

const LOCAL_MODE = (process.env.LOCAL_MODE || "").toLowerCase() === "true";

const CACHE_TTL_MS = Number(process.env.TENANT_ROUTER_CACHE_TTL_MS || 300_000);
const CACHE_MAX = Number(process.env.TENANT_ROUTER_CACHE_SIZE || 200);
const cache = new LRUCache({
  max: CACHE_MAX,
  ttl: CACHE_TTL_MS,
  updateAgeOnGet: true,
});

function decryptPassword(enc) {
  if (!enc) return "";
  const key = process.env.PASSWORD_AES_KEY;
  if (!key) {
    logger.error("[tenantRouterClient] PASSWORD_AES_KEY not set; cannot decrypt password");
    return "";
  }
  try {
    let buf = Buffer.from(key);
    if (buf.length < 32) {
      const padded = Buffer.alloc(32);
      buf.copy(padded);
      buf = padded;
    } else if (buf.length > 32) {
      buf = buf.slice(0, 32);
    }
    const parts = enc.split(":");
    if (parts.length !== 2) return "";
    const iv = Buffer.from(parts[0], "base64");
    const decipher = crypto.createDecipheriv("aes-256-cbc", buf, iv);
    let dec = decipher.update(parts[1], "base64", "utf8");
    dec += decipher.final("utf8");
    return dec;
  } catch (e) {
    logger.error("[tenantRouterClient] password decrypt failed", { err: e.message });
    return "";
  }
}

function resolveFromEnv(brandKey) {
  const prefix = brandKey.toUpperCase();
  const host = process.env[`${prefix}_DB_HOST`];
  const user = process.env[`${prefix}_DB_USER`];
  const pass = process.env[`${prefix}_DB_PASS`];
  const dbName = process.env[`${prefix}_DB_NAME`] || brandKey;
  const port = Number(process.env[`${prefix}_DB_PORT`] || 3306);
  const timezone = normalizeTimezone(process.env[`${prefix}_STORE_TIMEZONE`] || DEFAULT_TIMEZONE);

  if (host && user && pass) {
    return { brandId: brandKey, host, port, user, password: pass, dbName, timezone };
  }
  return null;
}

function resolveRouteTimezone(rawTimezone, brandKey) {
  const fallback = DEFAULT_TIMEZONE;
  const candidate = (rawTimezone || "").toString().trim();
  const timezone = normalizeTimezone(candidate || fallback, fallback);
  if (!candidate || timezone !== candidate) {
    logger.warn("[tenantRouterClient] invalid or missing store_timezone; using fallback", {
      brand: brandKey,
      store_timezone: candidate || null,
      fallback,
    });
  }
  return timezone;
}

async function resolveFromTenantRouter(brandKey) {
  const key = brandKey.toUpperCase();
  const baseUrl = (process.env.TENANT_ROUTER_URL || "http://localhost:3004").replace(/\/+$/, "");
  const token = process.env.TENANT_ROUTER_TOKEN || "";

  try {
    const res = await axios.post(
      `${baseUrl}/tenant/resolve`,
      { brand_id: key },
      {
        timeout: Number(process.env.TENANT_ROUTER_TIMEOUT_MS || 5000),
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      },
    );
    const data = res.data || {};
    const password = decryptPassword(data.password);
    const route = {
      brandId: key,
      dbName: data.database || key,
      host: data.rds_proxy_endpoint,
      port: Number(data.port || 3306),
      user: data.user || "",
      password,
      timezone: resolveRouteTimezone(data.store_timezone, key),
      // the Shopify shop (for links to store pages), when the tenant record has one
      shopName: data.shop_name || null,
    };
    if (!route.host || !route.user || !route.password) {
      logger.error("[tenantRouterClient] incomplete route from tenant router", { brand: key });
      return { error: "routing_unavailable" };
    }
    logger.info("[tenantRouterClient] resolved route via HTTP", {
      brand: key,
      host: route.host,
      db: route.dbName,
    });
    return route;
  } catch (err) {
    const status = err?.response?.status;
    if (status === 404) return { error: "not_found" };
    if (status === 403) return { error: "suspended" };
    logger.error("[tenantRouterClient] resolve failed", { brand: key, err: err.message, status });
    return { error: "routing_unavailable" };
  }
}

async function resolveTenantRoute(brandKey) {
  const key = (brandKey || "").toString().trim().toUpperCase();
  if (!key) return { error: "missing_brand" };

  const cached = cache.get(key);
  if (cached) {
    logger.debug?.("[tenantRouterClient] cache hit", { brand: key, host: cached.host });
    return cached;
  }

  const route = LOCAL_MODE ? resolveFromEnv(key) : await resolveFromTenantRouter(key);

  if (!route) return { error: "not_found" };
  if (!route.error) cache.set(key, route);

  return route;
}

logger.info(`[tenantRouterClient] mode=${LOCAL_MODE ? "LOCAL (env)" : "REMOTE (tenant-router)"}`);

module.exports = { resolveTenantRoute };

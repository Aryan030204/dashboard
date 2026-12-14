require("dotenv").config();

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const mongoose = require("mongoose");

const logger = require("./utils/logger");
const { PATH: SHOPIFY_PATH, createWebhookHandler, parseShopSecrets } = require("./routes/shopifyWebhooks");
const { createShopLookup } = require("./services/shopifyTenantClient");
const { createKafkaPublisher, readKafkaConfig } = require("./services/intent/kafkaProducer");
const {
  initObservability,
  sentryErrorMiddleware,
  captureError,
  recordInventoryCacheRefreshSuccess,
  recordInventoryCacheRefreshFailure,
  recordInventoryEventIngest,
  recordMongoConnectionError,
} = require("./observability");
const PipelineCreds = require("./models/pipelineCreds");
const { getPool } = require("./utils/db");
const {
  collectRoutes,
  createHealthMonitorReporter,
  registerWithHealthMonitor,
} = require("./healthMonitor");

// Event ingestion and caching: POST /custom-events (pixel events -> Kafka), POST /track and GET /events (legacy
// events in MongoDB), POST /inventory (pipeline events -> Redis) and the scheduled inventory cache refresh.
const app = express();
app.use(helmet());
app.use(cors({ origin: true, credentials: true }));
const positive = (value, fallback) => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
const shopifyEnabled = process.env.SHOPIFY_CHANGELOG_ENABLED === "true";
const shopifyPublisher = shopifyEnabled ? createKafkaPublisher({
  config: {
    ...readKafkaConfig(), clientId: "shopify-webhooks",
    sendTimeoutMs: positive(process.env.SHOPIFY_KAFKA_SEND_MS, 2000),
    maxInFlight: positive(process.env.SHOPIFY_KAFKA_INFLIGHT, 32), connectWaitMs: 100,
  },
  logger,
}) : null;
const recordShopifyWebhook = require("./observability").recordShopifyWebhook;
app.post(SHOPIFY_PATH, createWebhookHandler({
  publisher: shopifyPublisher,
  resolveShop: createShopLookup({
    base: process.env.TENANT_ROUTER_INTERNAL_URL || "http://tenant-router:3004",
    key: process.env.CHANGELOG_LOOKUP_KEY || "",
  }),
  secrets: shopifyEnabled ? [process.env.SHOPIFY_WEBHOOK_SECRET, process.env.SHOPIFY_WEBHOOK_PREVIOUS_SECRET].filter(Boolean) : [],
  shopSecrets: parseShopSecrets(shopifyEnabled ? process.env.SHOPIFY_WEBHOOK_SECRETS : ""),
  bodyLimit: positive(process.env.SHOPIFY_WEBHOOK_MAX_BYTES, 2 * 1024 * 1024),
  readMs: positive(process.env.SHOPIFY_WEBHOOK_READ_MS, 1000),
  deadlineMs: Math.min(4500, positive(process.env.SHOPIFY_WEBHOOK_DEADLINE_MS, 4000)),
  lookupMs: positive(process.env.SHOPIFY_LOOKUP_MS, 800),
  apiVersion: process.env.SHOPIFY_WEBHOOK_API_VERSION || "2026-10",
  record: recordShopifyWebhook,
}));
app.use(express.json());
initObservability(app);
app.use(createHealthMonitorReporter({
  serviceName: "events-service",
  baseUrl: "http://events-service:5006",
  logger,
}));

// --- Mongo Connection --------------------------------------------------------
const MONGO_URI = process.env.MONGO_URI || "mongodb://localhost:27017";
const MONGO_DB = process.env.MONGO_DB || "alerts";

mongoose.set("strictQuery", true);

app.get("/health", (_req, res) => res.json({ ok: true }));
app.get("/health/monitor", (_req, res) =>
  res.json({ ok: true, service: "events-service", message: "probe_ok" }));

const redis = require("./utils/redis");

const INVENTORY_CACHE_TTL_SECONDS = 7 * 24 * 60 * 60;
const INVENTORY_EVENT_CACHE_TTL_SECONDS = 30 * 60;
const INVENTORY_CACHE_REFRESH_MS = 30 * 60 * 1000;

function toIstParts(dateValue) {
  const date = dateValue ? new Date(dateValue) : new Date();
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);

  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return {
    date: `${map.year}-${map.month}-${map.day}`,
    time: `${map.hour}:${map.minute}:${map.second}`,
  };
}

function buildInventoryCachePayload(row) {
  const updatedParts = toIstParts(row.updated_at);
  const numericProductId = row.product_id != null ? String(row.product_id) : "";
  const numericVariantId = row.variant_id != null ? String(row.variant_id) : "";

  return {
    sold7: Number(row.sold_units_7d || 0),
    sold30: Number(row.sold_units_30d || 0),
    sold90: Number(row.sold_units_90d || 0),
    drr7: Number(row.drr_7d || 0),
    drr30: Number(row.drr_30d || 0),
    drr90: Number(row.drr_90d || 0),
    doh7: Number(row.doh_7d || 0),
    doh30: Number(row.doh_30d || 0),
    doh90: Number(row.doh_90d || 0),
    liveQty: Number(row.inventory_available || 0),
    productId: numericProductId ? `gid://shopify/Product/${numericProductId}` : null,
    productTitle: row.product_title || "",
    sku: row.sku || "",
    variantId: numericVariantId ? `gid://shopify/ProductVariant/${numericVariantId}` : null,
    updatedAt: `${updatedParts.date} ${updatedParts.time}`,
    date: updatedParts.date,
  };
}

function requirePipelineKey(req, res, next) {
  const pipelineKey = req.headers["x-pipeline-key"];
  const expectedKey = process.env.X_PIPELINE_KEY;

  if (!expectedKey || pipelineKey !== expectedKey) {
    return res.status(401).json({ error: "unauthorized_pipeline_key" });
  }

  return next();
}

function normalizeBrandScope(shopDomain) {
  return String(shopDomain || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "-");
}

async function refreshInventoryCacheForBrand(credsDoc) {
  const dbPassword = PipelineCreds.decrypt(credsDoc.db_password);
  const pool = getPool({
    host: credsDoc.db_host,
    port: credsDoc.port,
    user: credsDoc.db_user,
    password: dbPassword,
    database: credsDoc.db_database
  });

  const [rows] = await pool.query(
    `
      SELECT
        product_id,
        product_title,
        variant_id,
        sku,
        sold_units_7d,
        sold_units_30d,
        sold_units_90d,
        drr_7d,
        drr_30d,
        drr_90d,
        doh_7d,
        doh_30d,
        doh_90d,
        inventory_available,
        updated_at
      FROM top_products_inventory
      WHERE variant_id IS NOT NULL
    `,
  );

  let cachedCount = 0;
  for (const row of rows) {
    const variantId = row.variant_id != null ? String(row.variant_id) : "";
    if (!variantId) continue;

    const cacheKey = `inventory:cache:${credsDoc.shop_name}:${variantId}`;
    const payload = buildInventoryCachePayload(row);
    await redis.set(cacheKey, JSON.stringify(payload), "EX", INVENTORY_CACHE_TTL_SECONDS);
    cachedCount += 1;
  }

  logger.info(`[inventory-cache] Refreshed ${cachedCount} cache entries for ${credsDoc.shop_name}`);
}

async function refreshInventoryCacheForAllBrands() {
  const archAuthDb = mongoose.connection.useDb("arch-auth", { useCache: true });
  const creds = await archAuthDb
    .model("PipelineCreds", PipelineCreds.schema)
    .find({})
    .lean();

  for (const credsDoc of creds) {
    try {
      await refreshInventoryCacheForBrand(credsDoc);
      recordInventoryCacheRefreshSuccess(credsDoc.shop_name);
    } catch (err) {
      recordInventoryCacheRefreshFailure(credsDoc.shop_name);
      captureError(err, null, {
        type: "inventory_cache_refresh",
        brand: credsDoc.shop_name,
      });
      logger.error(`[inventory-cache] Failed to refresh cache for ${credsDoc.shop_name}: ${err.message}`);
    }
  }
}

let inventoryCacheRefreshInFlight = false;

async function runInventoryCacheRefresh() {
  if (inventoryCacheRefreshInFlight) {
    logger.info("[inventory-cache] Refresh already running, skipping this schedule tick");
    return;
  }

  inventoryCacheRefreshInFlight = true;
  try {
    logger.info("[inventory-cache] Refresh started");
    await refreshInventoryCacheForAllBrands();
    logger.info("[inventory-cache] Refresh completed");
  } catch (err) {
    captureError(err, null, { type: "inventory_cache_refresh_global" });
    logger.error("[inventory-cache] Refresh failed:", err);
  } finally {
    inventoryCacheRefreshInFlight = false;
  }
}

const Session = require("./models/session");

app.post("/inventory", requirePipelineKey, async (req, res) => {
  try {
    const payload = req.body || {};
    const requiredFields = [
      "shop_domain",
      "product_id",
      "product_title",
      "variant_id",
      "variant_title",
      "sku",
      "inventory_quantity",
    ];

    const missingFields = requiredFields.filter((field) => {
      const value = payload[field];
      return value == null || String(value).trim() === "";
    });

    if (missingFields.length > 0) {
      return res.status(400).json({
        error: "missing_required_fields",
        fields: missingFields,
      });
    }

    const cachePayload = {
      ...payload,
      inventory_changed: true,
    };
    const brandScope = normalizeBrandScope(payload.shop_domain);
    const productScope = String(payload.product_id).trim();
    const cacheKey = `product_inventory:${brandScope}`;
    const cacheType = await redis.type(cacheKey);

    if (cacheType === "string") {
      const existingValue = await redis.get(cacheKey);

      if (existingValue) {
        try {
          const parsed = JSON.parse(existingValue);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            const entries = Object.entries(parsed).map(([productId, eventPayload]) => [
              productId,
              JSON.stringify(eventPayload),
            ]);

            if (entries.length > 0) {
              await redis.del(cacheKey);
              await redis.hset(cacheKey, ...entries.flat());
            } else {
              await redis.del(cacheKey);
            }
          } else {
            await redis.del(cacheKey);
          }
        } catch (parseError) {
          logger.warn(
            `[inventory] Failed to migrate existing cache for ${cacheKey}, resetting bucket`,
            parseError,
          );
          await redis.del(cacheKey);
        }
      }
    } else if (cacheType !== "none" && cacheType !== "hash") {
      await redis.del(cacheKey);
    }

    await redis.hset(cacheKey, productScope, JSON.stringify(cachePayload));
    await redis.expire(cacheKey, INVENTORY_EVENT_CACHE_TTL_SECONDS);
    recordInventoryEventIngest("success");

    return res.status(202).json({
      ok: true,
      cacheKey,
      productId: productScope,
      ttlSeconds: INVENTORY_EVENT_CACHE_TTL_SECONDS,
    });
  } catch (err) {
    recordInventoryEventIngest("error");
    captureError(err, req, { type: "inventory_event_ingest" });
    logger.error("[inventory] Failed to cache inventory event:", err);
    return res.status(500).json({ error: "failed_to_cache_inventory_event" });
  }
});

// ---- Event endpoints: /custom-events -> Kafka, /track -> Mongo -----------------
// Web-pixel intent events go to POST /custom-events (Kafka); the legacy CI / RS events stay on POST /track (Mongo).
// See routes/trackRoutes.js.
const { mountTrackRoutes } = require("./routes/trackRoutes");
const { createBrandAllowlist } = require("./services/intent/brandAllowlist");

// A bad allow-list must not take the alert features down with it: log loudly and let
// intent events answer 503 until INTENT_BRANDS_ALLOWLIST / INTENT_BRAND_TIMEZONES are fixed.
let intentBrandAllowlist = null;
try {
  intentBrandAllowlist = createBrandAllowlist(process.env);
} catch (err) {
  logger.error(`[events-service] intent brand allow-list invalid: ${err.message}`);
}
const kafkaPublisher = createKafkaPublisher({ logger });
mountTrackRoutes(app, { publisher: kafkaPublisher, brandAllowlist: intentBrandAllowlist, Session, logger });

// Fully public — no auth, no gateway trust headers, no nginx-level gating.
// Returns a count of session events matching { event, shop } from either the
// request body or query string, e.g. { shop: "tmc", event: "add_to_cart" }.
app.get("/events", async (req, res) => {
  try {
    const shop = (req.body?.shop || req.query?.shop || "").toString().trim();
    const event = (req.body?.event || req.query?.event || "").toString().trim();
    const date = (req.body?.date || req.query?.date || "").toString().trim();

    if (!shop || !event) {
      return res.status(400).json({ error: "shop and event are required" });
    }

    const filter = {
      event_type: event,
      shop_name: shop,
    };

    if (date) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        return res.status(400).json({ error: "date must be in yyyy-mm-dd format" });
      }
      const dayStart = new Date(`${date}T00:00:00.000Z`);
      if (Number.isNaN(dayStart.getTime())) {
        return res.status(400).json({ error: "date must be in yyyy-mm-dd format" });
      }
      const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
      filter.createdAt = { $gte: dayStart, $lt: dayEnd };
    }

    const count = await Session.countDocuments(filter);

    return res.status(200).json({ count });
  } catch (err) {
    logger.error("Error counting events:", err);
    return res.status(500).json({ error: "Failed to count events" });
  }
});

app.use(sentryErrorMiddleware);

// ---- Start ------------------------------------------------------------------
const MONGO_RETRY_MS = 5000;

// Keeps trying until Mongo answers, saying why each attempt failed.
async function connectMongo() {
  for (;;) {
    logger.info("[events-service] connecting to Mongo");
    try {
      await mongoose.connect(MONGO_URI, { dbName: MONGO_DB });
      break;
    } catch (err) {
      recordMongoConnectionError();
      captureError(err, null, { type: "startup" });
      logger.error(`[events-service] Mongo connection failed, retrying: ${err.name}: ${err.message}`);
      await new Promise((resolve) => setTimeout(resolve, MONGO_RETRY_MS));
    }
  }
  mongoose.connection.on("error", (err) => {
    recordMongoConnectionError();
    captureError(err, null, { type: "mongo_connection" });
  });
  logger.info("[events-service] Mongo connected");
}

// The inventory cache reads its brand credentials from Mongo, so it starts once Mongo is there.
function startInventoryCacheSchedule() {
  // Warm inventory cache in the background so nothing waits on cross-brand DB/Redis work.
  runInventoryCacheRefresh().catch((err) => {
    logger.error("[inventory-cache] Initial refresh error:", err);
  });

  setInterval(() => {
    runInventoryCacheRefresh().catch((err) => {
      logger.error("[inventory-cache] Scheduled refresh error:", err);
    });
  }, INVENTORY_CACHE_REFRESH_MS);
}

// Listens before Mongo is connected: /custom-events (Kafka) and /inventory (Redis) do not need it, and a slow or
// unreachable Mongo must not leave the container unhealthy.
function start() {
  shopifyPublisher?.start();
  kafkaPublisher.start(); // non-blocking; /custom-events answers 503 until Kafka connects
  const port = Number(process.env.PORT || 5006);
  app.listen(port, () => {
    logger.info(`[events-service] listening on :${port}`);
    registerWithHealthMonitor({
      serviceName: "events-service",
      baseUrl: "http://events-service:5006",
      healthEndpoint: "/health",
      dependencies: ["mongo", "redis", "kafka"],
      endpoints: [
        { path: "/health", method: "GET", critical: true, intervalSeconds: 3600, successStatusFamily: "2xx" },
        { path: "/health/monitor", method: "GET", critical: true, intervalSeconds: 3600, successStatusFamily: "2xx" },
      ],
      discoveredRoutes: collectRoutes(app, { sourceModule: "app.js" }),
    }, logger);

    connectMongo().then(startInventoryCacheSchedule);
  });
}

for (const signal of ["SIGTERM", "SIGINT"]) {
  process.once(signal, () => {
    Promise.allSettled([kafkaPublisher.shutdown(), shopifyPublisher?.shutdown()]).finally(() => process.exit(0));
  });
}

if (require.main === module) {
  start();
}

module.exports = { app, start, mongoose };

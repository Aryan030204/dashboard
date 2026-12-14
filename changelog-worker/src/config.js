function config(env = process.env) {
  function positive(name, fallback) {
    const value = Number(env[name] || fallback);
    if (!Number.isSafeInteger(value) || value < 1) throw new Error("Invalid setting " + name);
    return value;
  }
  const result = {
    enabled: env.SHOPIFY_CHANGELOG_WORKER_ENABLED === "true",
    db: { host: env.CHANGELOG_DB_HOST, port: positive("CHANGELOG_DB_PORT", 3306),
      user: env.CHANGELOG_DB_USER, password: env.CHANGELOG_DB_PASSWORD, database: env.CHANGELOG_DB_NAME,
      connectionLimit: positive("CHANGELOG_DB_POOL", 4), timezone: "Z", dateStrings: true,
      supportBigNumbers: true, bigNumberStrings: true, queueLimit: 20 },
    brokers: (env.KAFKA_BOOTSTRAP_SERVERS || "kafka-service:9092").split(",").map((value) => value.trim()).filter(Boolean),
    groupId: env.CHANGELOG_KAFKA_GROUP || "shopify-changelog-v1",
    version: env.SHOPIFY_ADMIN_API_VERSION || "2026-10",
    tenantUrl: env.TENANT_ROUTER_INTERNAL_URL || "http://tenant-router:3004",
    credentialKey: env.CHANGELOG_CREDENTIAL_KEY,
    metricsToken: env.METRICS_AUTH_TOKEN,
    registrationUrl: env.HEALTH_MONITOR_REGISTER_URL || "http://health-monitor-service:4015/register",
    port: positive("CHANGELOG_PORT", 4060),
    timeoutMs: positive("CHANGELOG_SHOPIFY_TIMEOUT_MS", 10000),
    attempts: positive("CHANGELOG_RETRY_ATTEMPTS", 4),
    retryBaseMs: positive("CHANGELOG_RETRY_BASE_MS", 1000),
    retryCapMs: positive("CHANGELOG_RETRY_CAP_MS", 30000),
    retryWaitMs: positive("CHANGELOG_RETRY_WAIT_MS", 90000),
    liveConcurrency: positive("CHANGELOG_LIVE_CONCURRENCY", 2),
    pollMs: positive("CHANGELOG_POLL_MS", 5000),
    leaseMs: positive("CHANGELOG_LEASE_MS", 240000),
    scanMs: positive("CHANGELOG_THEME_SCAN_MS", 21600000),
    manifestLimit: positive("CHANGELOG_MANIFEST_MAX_FILES", 10000),
    manifestBytes: positive("CHANGELOG_MANIFEST_MAX_BYTES", 2097152),
    catalogMaxIds: positive("CHANGELOG_MAX_CATALOG_IDS", 250000),
    scanTimeoutMs: positive("CHANGELOG_SCAN_TIMEOUT_MS", 180000),
    incrementalMs: positive("CHANGELOG_PRODUCT_SYNC_MS", 86400000),
    inventoryMs: positive("CHANGELOG_PRODUCT_IDS_MS", 604800000),
    overlapMs: positive("CHANGELOG_SYNC_OVERLAP_MS", 900000),
    syncLagMs: positive("CHANGELOG_SYNC_LAG_MS", 120000),
    shutdownMs: positive("CHANGELOG_DRAIN_MS", 30000),
    onboardMs: positive("CHANGELOG_ONBOARD_MS", 3600000),
    autoActivate: env.CHANGELOG_AUTO_ACTIVATE !== "false",
    // 0 keeps history forever.
    retentionDays: Number(env.CHANGELOG_RETENTION_DAYS || 0),
  };
  if (!Number.isSafeInteger(result.retentionDays) || result.retentionDays < 0) throw new Error("Invalid setting CHANGELOG_RETENTION_DAYS");
  if (!/^\d{4}-(01|04|07|10)$/.test(result.version)) throw new Error("Invalid Shopify API version");
  return result;
}
module.exports = { config };

const { createCipheriv, createDecipheriv, createHash, randomBytes } = require("node:crypto");
const { normalizeTimezone, getTodayInTimezone, shiftDays } = require("../../shared/utils/date");
const logger = require("../../shared/utils/logger");
const { createChangelogRepository } = require("./changelogRepository");

const queryKeys = new Set(["brand_key", "resource_type", "from", "to", "cursor", "limit"]);
const states = new Set(["ready", "baselining", "catching_up", "not_configured", "failed"]);
const MAX_ID = "18446744073709551615";
const DAY = 86400000;
const compactName = (value) => typeof value === "string" && value !== "null" ? value.trim().slice(0, 255) : "";
const validId = (value) => typeof value === "string" && /^[1-9]\d{0,19}$/.test(value) &&
  (value.length < MAX_ID.length || value <= MAX_ID);

class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function readFilters(query, brand) {
  for (const [key, value] of Object.entries(query)) {
    if (!queryKeys.has(key) || typeof value !== "string" || !value) throw new RequestError(400, "Invalid query parameters");
  }
  if (query.brand_key && !/^[A-Z0-9][A-Z0-9_.-]{0,63}$/i.test(query.brand_key)) throw new RequestError(400, "Invalid brand");
  if (query.brand_key && query.brand_key.toUpperCase() !== brand) throw new RequestError(403, "Forbidden");
  if (query.resource_type && !["product", "theme"].includes(query.resource_type)) throw new RequestError(400, "Invalid resource type");
  if (query.limit && !/^(?:[1-9]|[1-4][0-9]|50)$/.test(query.limit)) throw new RequestError(400, "Invalid limit");
  for (const day of [query.from, query.to].filter(Boolean)) {
    const date = new Date(day + "T00:00:00Z");
    if (!/^(?:19|20|21)\d{2}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(+date) || date.toISOString().slice(0, 10) !== day) {
      throw new RequestError(400, "Invalid date");
    }
  }
  if (query.from && query.to && query.from > query.to) throw new RequestError(400, "Invalid date range");
  if (query.cursor && (query.cursor.length > 2048 || !/^[\w-]+$/.test(query.cursor))) throw new RequestError(400, "Invalid cursor");
  return { type: query.resource_type ?? null, from: query.from, to: query.to, cursor: query.cursor, limit: Number(query.limit || 25) };
}

function localDayStart(day, timezone) {
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" });
  const midnight = Date.parse(day + "T00:00:00Z") / 1000;
  let low = midnight - 2 * DAY / 1000;
  let high = midnight + 2 * DAY / 1000;
  // Find the first UTC second in the local date. A skipped midnight naturally lands at the next valid hour.
  while (low < high) {
    const midpoint = Math.floor((low + high) / 2);
    const parts = Object.fromEntries(formatter.formatToParts(midpoint * 1000).map(({ type, value }) => [type, value]));
    if ([parts.year, parts.month, parts.day].join("-") < day) low = midpoint + 1;
    else high = midpoint;
  }
  return new Date(low * 1000).toISOString().slice(0, 19).replace("T", " ");
}

function cursorKey(secret) {
  if (!secret) throw new Error("Changelog cursor secret is not configured");
  return createHash("sha256").update("datum-shopify-changelog-cursor-v1\0").update(secret).digest();
}

function sealCursor(key, binding, row) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(binding));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify([row.observed_at, row.id])), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
}

function readCursor(key, binding, cursor) {
  try {
    const bytes = Buffer.from(cursor, "base64url");
    if (bytes.toString("base64url") !== cursor) throw new Error("Noncanonical cursor");
    const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    decipher.setAAD(Buffer.from(binding));
    decipher.setAuthTag(bytes.subarray(12, 28));
    const [at, id] = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString());
    if (typeof at !== "string" || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d(?:\.\d{1,6})?$/.test(at) || !validId(id)) throw new Error();
    return { at, id };
  } catch {
    throw new RequestError(400, "Invalid cursor");
  }
}

function json(value) {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value); } catch { return null; }
}

function projectItem(row) {
  const type = row.resource_type;
  const resourceId = "gid://shopify/" + (type === "product" ? "Product/" : "OnlineStoreTheme/") + row.resource_id;
  const stored = json(row.changes);
  const list = Array.isArray(stored) ? stored : stored?.op ? [stored] : [];
  const roles = json(row.related_roles);
  const parent = list.find((change) => change?.path?.length === 0);
  const label = compactName(row.context_name) || compactName((parent?.after ?? parent?.before)?.title) ||
    compactName(row.current_name) || resourceId;
  const changes = [];
  let remaining = 10000;
  for (const change of list) {
    if (!change || !["add", "remove", "replace"].includes(change.op) || !Array.isArray(change.path) ||
        change.path.some((part) => typeof part !== "string")) continue;
    const summary = (value) => value == null ? null : { title: compactName(value.title) || null };
    const root = change.path.length === 0;
    const item = { op: change.op, path: change.path,
      before: root ? summary(change.before) : change.before ?? null, after: root ? summary(change.after) : change.after ?? null };
    const size = Buffer.byteLength(JSON.stringify(item)) + 1;
    if (size > remaining) break;
    changes.push(item);
    remaining -= size;
  }
  const names = json(row.variant_names);
  const variantNames = {};
  for (const { path: [root, id] } of changes) {
    if (root === "variants" && id && compactName(names?.[id])) variantNames[id] = compactName(names[id]);
  }
  return {
    ...(Object.keys(variantNames).length ? { variantNames } : {}),
    ...(row.backfill === "true" ? { backfilled: true, backfillAction: row.backfill_action ?? null } : {}),
    id: row.id, resourceId, resourceType: type, changeType: row.change_type, resourceLabel: label,
    currency: /^[A-Z]{3}$/.test(row.currency || "") ? row.currency : null,
    observedAt: row.observed_at.replace(" ", "T") + "Z",
    sourceAt: row.source_at ? row.source_at.replace(" ", "T") + "Z" : null,
    changes, changesTotal: Math.max(changes.length, Number(row.changes_total) || 0),
    relatedRoles: roles && validId(roles.main) ? [{
      previousMain: validId(roles.previous_main) ? roles.previous_main : null,
      main: roles.main,
      formerMainRole: typeof roles.former_main_role === "string" ? roles.former_main_role.slice(0, 40) : null,
    }] : [],
  };
}

async function resolveChangelogShop(brand) {
  const base = process.env.TENANT_ROUTER_URL || "http://tenant-router:3004";
  const secret = process.env.CHANGELOG_LOOKUP_KEY;
  if (!secret) throw new Error("Changelog directory lookup is not configured");
  const result = await fetch(new URL("/internal/shopify-changelog/read-scope", base), {
    method: "POST",
    headers: { "content-type": "application/json", "x-changelog-key": secret },
    body: JSON.stringify({ brand_key: brand }),
    signal: AbortSignal.timeout(2000),
    redirect: "error",
  });
  if (result.status === 404) return null;
  if (!result.ok) throw new Error("Changelog directory lookup failed");
  const { tenant_id: tenantId, shop_domain: shop, timezone } = await result.json();
  if (typeof tenantId !== "string" || !/^[0-9a-f]{24}$/.test(tenantId) ||
      (shop !== null && (typeof shop !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.myshopify\.com$/.test(shop)))) {
    throw new Error("Invalid changelog shop scope");
  }
  return { tenantId, shop, timezone };
}

function createChangelogController({
  resolveShop = resolveChangelogShop,
  repository = createChangelogRepository(),
  secret = process.env.GATEWAY_SHARED_SECRET,
  now = () => new Date(),
  changeLimit = Number(process.env.CHANGELOG_READ_DIFF_LIMIT || 16),
} = {}) {
  const maxChanges = Number.isInteger(changeLimit) && changeLimit >= 1 && changeLimit <= 40 ? changeLimit : 16;
  return async (req, res) => {
    res.set("Cache-Control", "private, no-store");
    try {
      const brand = req.user.brandKey;
      const filters = readFilters(req.query, brand);
      const tenant = await resolveShop(brand);
      if (!tenant) return res.status(403).json({ error: "Forbidden", code: "CHANGELOG_BRAND_UNAVAILABLE" });
      // Tenant records may carry a display label such as "(GMT+05:30) Asia/Kolkata".
      const storeTimezone = normalizeTimezone(String(tenant.timezone || "").replace(/^\(GMT[^)]*\)\s*/i, ""));
      const to = filters.to || getTodayInTimezone(storeTimezone, now());
      const from = filters.from || shiftDays(to, -29);
      if (from > to) throw new RequestError(400, "Invalid date range");
      const scope = { tenantId: tenant.tenantId, shop: tenant.shop };
      const binding = JSON.stringify([brand, scope.tenantId, scope.shop, storeTimezone, filters.type, from, to]);
      const key = cursorKey(secret);
      const cursor = filters.cursor ? readCursor(key, binding, filters.cursor) : null;
      const state = scope.shop ? await repository.baseline(scope) : "not_configured";
      if (!states.has(state)) throw new Error("Invalid changelog baseline state");
      if (state !== "ready") return res.json({ state, storeTimezone, items: [], nextCursor: null });
      const rows = await repository.list({ ...scope, type: filters.type, limit: filters.limit, cursor, changeLimit: maxChanges,
        fromUtc: localDayStart(from, storeTimezone), toUtc: localDayStart(shiftDays(to, 1), storeTimezone) });
      const items = [];
      let remaining = 160 * 1024;
      for (const row of rows.slice(0, filters.limit)) {
        const item = projectItem(row);
        const size = Buffer.byteLength(JSON.stringify(item)) + 1;
        if (size > remaining && items.length) break;
        items.push(item);
        remaining -= size;
      }
      const nextCursor = items.length && items.length < rows.length ? sealCursor(key, binding, rows[items.length - 1]) : null;
      return res.json({ state, storeTimezone, items, nextCursor });
    } catch (error) {
      if (error instanceof RequestError) return res.status(error.status).json({ error: error.message });
      logger.error("[shopify-changelog] read failed", { brand: req.user?.brandKey, code: error.code, message: error.message });
      return res.status(503).json({ error: "Shopify changelog is temporarily unavailable" });
    }
  };
}

module.exports = { createChangelogController };

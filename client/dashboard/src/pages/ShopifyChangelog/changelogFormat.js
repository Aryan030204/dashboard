const productFields = {
  title: "Title", handle: "URL handle", vendor: "Vendor", type: "Product type", status: "Status",
  description: "Description", tags: "Tags", featured_media: "Featured media", currency: "Currency",
};
const variantFields = {
  title: "Title", options: "Options", price: "Price", compare_at_price: "Compare-at price",
  sku: "SKU", barcodes: "Barcode", position: "Position",
};
const mediaFields = { alt: "Alt text", position: "Position", type: "Type", url: "Image URL", width: "Width", height: "Height" };
const themeFields = { name: "Theme name", role: "Role", theme_store_id: "Theme store ID",
  processing: "Processing", processing_failed: "Processing failed", created_at: "Created at" };
const actions = { created: "created", discovered: "first observed", updated: "updated", deleted: "deleted",
  published: "published", files_changed: "files changed" };

export function canViewShopifyChangelog(user, brand) {
  if (!user) return false;
  if (["super_admin", "author", "admin"].includes(String(user.role).toLowerCase())) return true;
  const key = String(brand || "").trim().toUpperCase();
  if (!key || !Array.isArray(user.brand_memberships)) return false;
  const membership = user.brand_memberships.find((entry) => entry?.status === "active" &&
    String(entry.brand_id || "").trim().toUpperCase() === key);
  return Array.isArray(membership?.permissions) &&
    membership.permissions.some((permission) => permission === "all" || permission === "shopify_changelog_view");
}

export function eventTitle(item) {
  return (item.resourceType === "theme" ? "Theme" : "Product") + " " + (actions[item.changeType] || "changed");
}

export function timelineLabel(item) {
  return item.resourceLabel || item.resourceId;
}

function localDay(date, timezone) {
  const formatter = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" });
  const parts = Object.fromEntries(formatter.formatToParts(new Date(date)).map(({ type, value }) => [type, value]));
  return [parts.year, parts.month, parts.day].join("-");
}

export function defaultDates(timezone, now = new Date()) {
  const to = localDay(now, timezone);
  const start = new Date(to + "T00:00:00Z");
  start.setUTCDate(start.getUTCDate() - 29);
  return { from: start.toISOString().slice(0, 10), to };
}

export function groupTimeline(items, timezone) {
  const groups = new Map();
  const date = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, dateStyle: "medium" });
  const time = new Intl.DateTimeFormat("en", { timeZone: timezone, hour: "numeric", minute: "2-digit" });
  for (const item of items) {
    const key = localDay(item.observedAt, timezone);
    if (!groups.has(key)) groups.set(key, { key, label: date.format(new Date(item.observedAt)), entries: [] });
    groups.get(key).entries.push({ item, time: time.format(new Date(item.observedAt)) });
  }
  return [...groups.values()];
}

export function fieldLabel(path, type) {
  const [root, , field, nested] = path;
  if (root === "variants") return field ? variantFields[field] ?? field : "Variant";
  if (root === "media") return field ? mediaFields[nested || field] ?? field : "Media";
  if (root === "manifest") return ({ checksum: "Checksum", size: "Size (bytes)", content_type: "Content type" })[field] ?? "Theme file";
  return (type === "theme" ? themeFields : productFields)[root] ?? root ?? (type === "theme" ? "Theme" : "Product");
}

function plainText(value) {
  return value.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<[^>]*>/gi, " ").replace(/\s+/g, " ").trim();
}

function clip(value) { return value.length > 240 ? value.slice(0, 239) + "…" : value; }

export function formatValue(value, path, currency) {
  if (value == null || value === "") return "—";
  const field = path.at(-1);
  if (typeof value === "string") {
    if (field === "description") return clip(plainText(value)) || "—";
    if (["price", "compare_at_price"].includes(field) && /^[A-Z]{3}$/.test(currency || "") && /^-?\d+(?:\.\d+)?$/.test(value)) {
      return new Intl.NumberFormat("en-IN", { style: "currency", currency }).format(value);
    }
    return clip(value);
  }
  if (Array.isArray(value)) {
    const pairs = field === "options" || field === "barcodes";
    return clip(value.slice(0, 8).map((entry) => Array.isArray(entry) && pairs
      ? entry.filter((part) => part != null).join(": ") : formatValue(entry, path, currency)).join(", ") +
      (value.length > 8 ? " …" : "")) || "—";
  }
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "object") {
    if (typeof value.preview === "string") return clip((field === "description" ? plainText(value.preview) : value.preview) + "…");
    if (!path.length && value.title) return clip(String(value.title));
    return clip(Object.entries(value).slice(0, 4).map(([key, part]) =>
      fieldLabel([...path, key]) + ": " + formatValue(part, [...path, key], currency)).join(" · ")) || "—";
  }
  return String(value);
}

export function eventSummary(item) {
  if (item.backfilled) {
    if (item.backfillAction === "unpublished") return "Shopify recorded an unpublish event";
    if (item.backfillAction === "status_changed") return "Shopify recorded a status change";
    return item.changeType === "files_changed" ? "Imported from Shopify file timestamps" : "Imported from Shopify history";
  }
  if (item.changeType === "published" && item.resourceType !== "product") return "Published theme changed";
  if (item.changeType === "files_changed") {
    const count = new Set(item.changes.map(({ path }) => path[1]).filter(Boolean)).size;
    return item.changesTotal === item.changes.length && count ? count + (count === 1 ? " file changed" : " files changed") : "File changes observed";
  }
  if (item.changeType !== "updated" || !item.changesTotal) return "";
  const labels = [...new Set(item.changes.map(({ path }) => fieldLabel(path, item.resourceType)))];
  if (item.changesTotal <= 2 && labels.length) return labels.join(" and ") + " changed";
  return item.changesTotal + " fields changed";
}

export function changeGroups(item) {
  const groups = new Map();
  for (const change of item.changes) {
    const [root, id] = change.path;
    const kind = ["manifest", "variants", "media"].includes(root) && id ? root : "";
    const key = kind ? kind + ":" + id : "";
    if (!groups.has(key)) groups.set(key, {
      key, kind,
      name: kind === "manifest" ? id : kind === "variants" ? "Variant " + (item.variantNames?.[id] || id.split("/").at(-1)) :
        kind === "media" ? "Media " + id.split("/").at(-1) : null,
      changes: [], action: kind ? "Modified" : null, unresolved: false,
    });
    const group = groups.get(key);
    group.changes.push(change);
    if (kind && change.path.length === 2 && change.op !== "replace") group.action = change.op === "add" ? "Added" : "Deleted";
    if (kind === "manifest" && (change.after?.unresolved || change.before?.unresolved ||
      (change.path.at(-1) === "unresolved" && change.after === true))) group.unresolved = true;
  }
  return [...groups.values()];
}

export const stateMessages = {
  baselining: "Shopify changelog is being initialized. Changes will appear here once the initial sync is complete.",
  catching_up: "Shopify changelog is catching up. Changes will appear here once the store is ready.",
  not_configured: "Shopify changelog is not configured for this store.",
  failed: "The initial Shopify sync for this store stopped with an error. Please contact support.",
  ready: "No Shopify changes in this date range.",
};

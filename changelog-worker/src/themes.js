const { resourceId, timestamp } = require("../../events-service/contracts/shopify-change-v1");
const { ShopifyError, page } = require("./shopifyClient");
const fields = "id name role themeStoreId processing processingFailed createdAt updatedAt";
const fileFields = "nodes { filename checksumMd5 size contentType } pageInfo { hasNextPage endCursor }";
const gid = (id) => "gid://shopify/OnlineStoreTheme/" + id;

function normalizeTheme(theme) {
  const id = resourceId(theme?.id, "theme");
  if (!id || typeof theme.name !== "string" || typeof theme.role !== "string" ||
      typeof theme.processing !== "boolean" || typeof theme.processingFailed !== "boolean" ||
      !(theme.themeStoreId === null || Number.isInteger(theme.themeStoreId)) ||
      !timestamp(theme.updatedAt) || !timestamp(theme.createdAt)) throw new ShopifyError("incomplete_theme", true);
  return { id, version: theme.updatedAt, state: {
    name: theme.name, role: theme.role, theme_store_id: theme.themeStoreId,
    processing: theme.processing, processing_failed: theme.processingFailed, created_at: theme.createdAt,
  } };
}

async function readTheme(graphql, id) {
  const result = await graphql("ThemeState", "query ThemeState($id: ID!) { theme(id: $id) { " + fields + " } }", { id: gid(id) });
  if (result.theme === null) return null;
  const theme = normalizeTheme(result.theme);
  if (theme.id !== id) throw new ShopifyError("wrong_theme");
  return theme;
}

async function listThemes(graphql) {
  const themes = [];
  const ids = new Set();
  const cursors = new Set();
  let after = null;
  do {
    const result = await graphql("Themes", "query Themes($after: String) { themes(first: 25, after: $after) { nodes { " + fields + " } pageInfo { hasNextPage endCursor } } }", { after });
    const next = page(result.themes, after);
    for (const item of next.nodes) {
      const theme = normalizeTheme(item);
      if (ids.has(theme.id)) throw new ShopifyError("duplicate_theme", true);
      ids.add(theme.id);
      themes.push(theme);
    }
    after = next.cursor;
    if (after && cursors.has(after)) throw new ShopifyError("repeated_cursor", true);
    cursors.add(after);
  } while (after);
  const main = themes.filter((theme) => theme.state.role === "MAIN");
  if (main.length > 1) throw new ShopifyError("ambiguous_main_theme", true);
  return { themes, mainId: main[0]?.id ?? null };
}

async function readManifest(graphql, id, settings, previous = {}) {
  const manifest = Object.create(null);
  const cursors = new Set();
  const deadline = Date.now() + settings.scanTimeoutMs;
  let after = null;
  do {
    if (Date.now() >= deadline) throw new ShopifyError("theme_scan_timeout", true);
    const result = await graphql("ThemeFiles", "query ThemeFiles($id: ID!, $after: String) { theme(id: $id) { id role processing files(first: 100, after: $after) { " + fileFields + " } } }", { id: gid(id), after });
    if (result.theme?.id !== gid(id) || result.theme.role !== "MAIN" || result.theme.processing !== false) {
      throw new ShopifyError("theme_changed_during_scan", true);
    }
    const next = page(result.theme.files, after);
    for (const file of next.nodes) {
      const name = file.filename;
      if (typeof name !== "string" || !name || Object.hasOwn(manifest, name) || typeof file.contentType !== "string" ||
          !/^\d+$/.test(String(file.size)) || !(file.checksumMd5 === null || /^[a-f0-9]{32}$/i.test(file.checksumMd5))) {
        throw new ShopifyError("incomplete_theme_file", true);
      }
      const old = Object.hasOwn(previous, name) ? previous[name] : undefined;
      manifest[name] = { checksum: file.checksumMd5?.toLowerCase() ?? old?.checksum ?? null,
        unresolved: file.checksumMd5 === null, size: String(file.size), content_type: file.contentType };
    }
    after = next.cursor;
    if (after && cursors.has(after)) throw new ShopifyError("repeated_cursor", true);
    cursors.add(after);
    if (Object.keys(manifest).length > settings.manifestLimit || Buffer.byteLength(JSON.stringify(manifest)) > settings.manifestBytes) {
      throw new ShopifyError("theme_manifest_limit");
    }
  } while (after);

  const missing = Object.keys(previous).filter((name) => !Object.hasOwn(manifest, name));
  for (let start = 0; start < missing.length; start += 50) {
    if (Date.now() >= deadline) throw new ShopifyError("theme_scan_timeout", true);
    const names = missing.slice(start, start + 50);
    // Shopify accepts wildcard patterns in this argument. Never use ambiguous filenames to prove deletion.
    if (names.some((name) => name.includes("*"))) throw new ShopifyError("unverified_theme_file_removal");
    const result = await graphql("ConfirmFiles", "query ConfirmFiles($id: ID!, $names: [String!]!) { theme(id: $id) { id role files(first: 50, filenames: $names) { nodes { filename } pageInfo { hasNextPage endCursor } userErrors { filename code } } } }", { id: gid(id), names });
    const files = result.theme?.files;
    const response = page(files);
    if (result.theme.id !== gid(id) || result.theme.role !== "MAIN" || response.cursor || response.nodes.length ||
        files.userErrors?.some((error) => error.code !== "NOT_FOUND")) throw new ShopifyError("unverified_theme_file_removal", true);
  }
  return manifest;
}
module.exports = { readTheme, listThemes, readManifest };

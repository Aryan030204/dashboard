const test = require("node:test");
const assert = require("node:assert/strict");
const { listThemes, readManifest } = require("../src/themes");
const { diff } = require("../src/diff");
const id = "gid://shopify/OnlineStoreTheme/123";
const file = (filename, checksum = "a".repeat(32)) => ({ filename, checksumMd5: checksum, size: "100", contentType: "text/plain" });
const theme = (files) => ({ id, role: "MAIN", processing: false, files });
const page = (nodes, cursor) => ({ nodes, pageInfo: { hasNextPage: !!cursor, endCursor: cursor } });
const settings = { manifestLimit: 100, manifestBytes: 10000, scanTimeoutMs: 1000 };

test("manifest changes combine additions, modifications and confirmed removals", async () => {
  const previous = { "old": { checksum: "b".repeat(32) }, "edited": { checksum: "b".repeat(32), size: "100", content_type: "text/plain" },
    "unknown": { checksum: "c".repeat(32), size: "1", content_type: "text/plain" } };
  const result = await readManifest(async (op, _query, vars) => {
    if (op === "ConfirmFiles") {
      assert.deepEqual(vars.names, ["old"]);
      return { theme: theme(page([])) };
    }
    return { theme: theme(vars.after ? page([file("unknown", null)]) : page([file("added"), file("edited")], "next")) };
  }, "123", settings, previous);
  assert.equal(result.unknown.unresolved, true);
  assert.equal(result.unknown.checksum, previous.unknown.checksum);
  assert.deepEqual([...new Set(diff({ manifest: previous }, { manifest: result }).map((change) => change.path[1]))].sort(),
    ["added", "edited", "old"]);
});

test("first manifest seeds silently and interrupted or partial scans fail", async () => {
  assert.deepEqual(diff({}, { manifest: { "file": { checksum: "a" } } }), []);
  await assert.rejects(readManifest(async (_op, _query, vars) => {
    if (vars.after) throw new Error("interrupted");
    return { theme: theme(page([file("first")], "next")) };
  }, "123", settings), /interrupted/);
  await assert.rejects(readManifest(async () => ({ theme: theme(null) }), "123", settings), { code: "incomplete_page" });
});

test("theme metadata selects the actual MAIN, including after a replacement", async () => {
  const row = (number, role) => ({ id: "gid://shopify/OnlineStoreTheme/" + number,
    name: number, role, themeStoreId: null, processing: false, processingFailed: false,
    createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-02T00:00:00Z" });
  assert.equal((await listThemes(async () => ({ themes: page([row("123", "UNPUBLISHED"), row("456", "MAIN")]) }))).mainId, "456");
  await assert.rejects(listThemes(async () => ({ themes: page([row("123", "MAIN"), row("456", "MAIN")]) })), { code: "ambiguous_main_theme" });
});

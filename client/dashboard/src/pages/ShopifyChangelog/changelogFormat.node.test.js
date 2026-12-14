import test from "node:test";
import assert from "node:assert/strict";
import { canViewShopifyChangelog, changeGroups, defaultDates, eventSummary, eventTitle, fieldLabel,
  formatValue, groupTimeline, stateMessages, timelineLabel } from "./changelogFormat.js";
import { cursorPage, moveCursor } from "./useShopifyChangelog.js";

test("only an exact active brand membership grants non-elevated access", () => {
  const user = { role: "brand_user", brand_memberships: [
    { brand_id: "A", status: "active", permissions: ["shopify_changelog_view"] },
    { brand_id: "B", status: "active", permissions: [] },
    { brand_id: "C", status: "inactive", permissions: ["all"] },
    { brand_id: "D", status: "active", permissions: ["all"] },
  ] };
  assert.equal(canViewShopifyChangelog(user, "a"), true);
  assert.equal(canViewShopifyChangelog(user, "B"), false);
  assert.equal(canViewShopifyChangelog(user, "C"), false);
  assert.equal(canViewShopifyChangelog(user, "D"), true);
  assert.equal(canViewShopifyChangelog(user, "unknown"), false);
  assert.equal(canViewShopifyChangelog({ role: "super_admin" }, "B"), true);
});

test("maps tracked product fields and preserves IDs, SKUs and unknown currency", () => {
  const id = "gid://shopify/Product/18446744073709551615";
  const path = ["variants", id, "price"];
  const item = { resourceId: id, resourceType: "product", changeType: "updated", changesTotal: 2,
    changes: [{ path: ["title"] }, { path }] };
  assert.equal(timelineLabel(item), id);
  assert.equal(fieldLabel(["type"], "product"), "Product type");
  assert.equal(fieldLabel(["media", id, "alt"], "product"), "Alt text");
  assert.equal(eventSummary(item), "Title and Price changed");
  assert.equal(eventTitle({ ...item, changeType: "discovered" }), "Product first observed");
  assert.equal(formatValue("1099", path), "1099");
  assert.match(formatValue("1099", path, "INR"), /₹.*1,099/);
  assert.equal(formatValue("000123", ["variants", id, "sku"]), "000123");
  assert.equal(formatValue([[null, "0025"]], ["variants", id, "barcodes"]), "0025");
  assert.equal(formatValue("<p>Product</p><script>alert('bad')</script>", ["description"]), "Product");
});

test("groups real theme manifest paths with add, edit, removal and unknown checksum", () => {
  const item = { resourceType: "theme", changeType: "files_changed", changesTotal: 3, changes: [
    { op: "add", path: ["manifest", "templates/page.json"], after: { unresolved: true } },
    { op: "replace", path: ["manifest", "layout/theme.liquid", "checksum"] },
    { op: "remove", path: ["manifest", "assets/old.css"] },
  ] };
  assert.equal(eventTitle(item), "Theme files changed");
  assert.equal(eventTitle({ ...item, changeType: "published" }), "Theme published");
  assert.equal(eventSummary(item), "3 files changed");
  assert.deepEqual(changeGroups(item).map(({ action, unresolved }) => [action, unresolved]),
    [["Added", true], ["Modified", false], ["Deleted", false]]);
});

test("defaults to 30 store-local days and groups by the correct midnight", () => {
  assert.deepEqual(defaultDates("Asia/Kolkata", new Date("2026-12-31T20:00:00Z")), { from: "2026-12-03", to: "2027-01-01" });
  const input = [{ id: "1", observedAt: "2026-12-14T18:31:00Z" }, { id: "2", observedAt: "2026-12-14T18:29:00Z" }];
  assert.deepEqual(groupTimeline(input, "Asia/Kolkata").map(({ key }) => key), ["2026-12-15", "2026-12-14"]);
  assert.deepEqual(groupTimeline(input, "UTC").map(({ key }) => key), ["2026-12-14"]);
});

test("paging returns through previous cursors and resets on brand or filter changes", () => {
  const current = moveCursor(moveCursor(cursorPage({ scope: null }, "A|product|range"), "next", "one"), "next", "two");
  assert.equal(current.cursors[current.index], "two");
  assert.equal(moveCursor(current, "previous").cursors[1], "one");
  for (const scope of ["B|product|range", "A|theme|range", "A|product|other"]) {
    const reset = cursorPage(current, scope);
    assert.deepEqual(reset, { scope, index: 0, cursors: [null] });
  }
});

test("keeps initialization, catch-up, unconfigured and ready empty messages distinct", () => {
  assert.match(stateMessages.baselining, /initialized/);
  assert.match(stateMessages.catching_up, /catching up/);
  assert.match(stateMessages.not_configured, /not configured/);
  assert.match(stateMessages.ready, /date range/);
});

// Run with: node --test src/lib/clientWarning.node.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_WARNING, normalizeClientSettings, warningFor } from "./clientWarning.js";

const on = (extra = {}) => ({ dashboardBannerEnabled: true, bannerMessage: "Back at 6", bannerBrands: ["ALL"], ...extra });

test("settings are completed with the defaults", () => {
  assert.deepEqual(normalizeClientSettings(undefined), { dashboardBannerEnabled: false, bannerMessage: DEFAULT_WARNING, bannerBrands: ["ALL"] });
  assert.deepEqual(normalizeClientSettings({ dashboardBannerEnabled: 1, bannerMessage: "  ", bannerBrands: ["ajmal", " tmc "] }), {
    dashboardBannerEnabled: true,
    bannerMessage: DEFAULT_WARNING,
    bannerBrands: ["AJMAL", "TMC"],
  });
  assert.deepEqual(normalizeClientSettings({ bannerBrands: ["ajmal", "all"] }).bannerBrands, ["ALL"]);
  assert.deepEqual(normalizeClientSettings({ bannerBrands: [] }).bannerBrands, ["ALL"]);
});

test("the warning shows for all brands, or only for the listed ones", () => {
  assert.equal(warningFor(on(), "TMC"), "Back at 6");
  assert.equal(warningFor(on(), ""), "Back at 6");
  assert.equal(warningFor(on({ bannerBrands: ["AJMAL"] }), "ajmal"), "Back at 6");
  assert.equal(warningFor(on({ bannerBrands: ["AJMAL"] }), "TMC"), null);
  assert.equal(warningFor(on({ bannerBrands: ["AJMAL"] }), ""), null);
});

test("no warning when it is off, missing, or for an admin", () => {
  assert.equal(warningFor(on({ dashboardBannerEnabled: false }), "TMC"), null);
  assert.equal(warningFor(null, "TMC"), null);
  assert.equal(warningFor(on(), "TMC", true), null);
});

test("an empty message falls back to the default text", () => {
  assert.equal(warningFor(on({ bannerMessage: "" }), "TMC"), DEFAULT_WARNING);
});

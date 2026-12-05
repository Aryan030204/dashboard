// Run with: node --test src/lib/trafficBuckets.node.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { trafficBuckets, bucketOfSource, normalizeTrafficRules, splitTraffic } from "./trafficBuckets.js";

const custom = [{ id: "affiliates", label: "Affiliates", color: "#7a5af8" }];

test("the four default buckets always come first; custom ones are added after", () => {
  assert.deepEqual(trafficBuckets(custom).map((b) => b.id), ["meta", "google", "direct", "others", "affiliates"]);
  assert.deepEqual(trafficBuckets([{ id: "meta", label: "Mine" }]).map((b) => b.label), ["Meta", "Google", "Direct", "Others"]);
});

test("built-in matching when no rule applies", () => {
  assert.equal(bucketOfSource("Instagram"), "meta");
  assert.equal(bucketOfSource("fb_ads"), "meta");
  assert.equal(bucketOfSource("google-cpc"), "google");
  assert.equal(bucketOfSource("(direct)"), "direct");
  assert.equal(bucketOfSource("cuelinks"), "others");
});

test("rules win over the built-in matching, most specific match type first", () => {
  const ids = trafficBuckets(custom).map((b) => b.id);
  const rules = normalizeTrafficRules([
    { matchType: "contains", pattern: "link", bucket: "others" },
    { matchType: "equals", pattern: "CueLinks", bucket: "affiliates" },
    { matchType: "starts_with", pattern: "google_aff", bucket: "affiliates" },
  ], ids);
  assert.equal(bucketOfSource("cuelinks", rules), "affiliates");
  assert.equal(bucketOfSource("linktree", rules), "others");
  assert.equal(bucketOfSource("google_affiliate", rules), "affiliates");
  assert.equal(bucketOfSource("google", rules), "google");
});

test("rules pointing to a deleted bucket are ignored", () => {
  assert.deepEqual(normalizeTrafficRules([{ matchType: "equals", pattern: "x", bucket: "gone" }]), []);
});

test("splits both windows per bucket with each bucket's sources", () => {
  const buckets = trafficBuckets(custom);
  const rules = [{ matchType: "equals", pattern: "cuelinks", bucket: "affiliates" }];
  const out = splitTraffic([
    { window: "current", name: "cuelinks", sessions: 30, atc_sessions: 3 },
    { window: "current", name: "Instagram", sessions: 50, atc_sessions: 5 },
    { window: "current", name: "facebook", sessions: 70, atc_sessions: 2 },
    { window: "previous", name: "cuelinks", sessions: 20, atc_sessions: 4 },
    { window: "previous", name: "random", sessions: 10, atc_sessions: 0 },
  ], { buckets, rules });
  const byId = Object.fromEntries(out.map((b) => [b.id, b]));
  assert.equal(byId.affiliates.sessions, 30);
  assert.equal(byId.affiliates.delta, 50);
  assert.equal(byId.affiliates.atc_delta, -25);
  assert.deepEqual(byId.meta.sources.map((s) => s.name), ["facebook", "Instagram"]);
  assert.equal(byId.others.sessions, 0);
  assert.equal(byId.others.prev_sessions, 10);
  assert.equal(byId.others.delta, -100);
  assert.equal(byId.google.delta, 0);
});

// Run with: node --test src/lib/pageUrl.node.test.js
import test from "node:test";
import assert from "node:assert/strict";
import { pageLink, storePageUrl } from "./pageUrl.js";

test("a store's home page is labelled / and links to the store, never 'https://'", () => {
  assert.deepEqual(pageLink("https://ajmal-ksa.myshopify.com"), { label: "/", href: "https://ajmal-ksa.myshopify.com/" });
  assert.deepEqual(pageLink("https://www.ajmal.com/"), { label: "/", href: "https://www.ajmal.com/" });
});

test("a product page keeps its host in the link and shows only the path", () => {
  assert.deepEqual(pageLink("https://x.myshopify.com/products/oud"), { label: "/products/oud", href: "https://x.myshopify.com/products/oud" });
  assert.deepEqual(pageLink("https://shop.example.com/perfume-oil/products/musk-silk-new"), {
    label: "/perfume-oil/products/musk-silk-new",
    href: "https://shop.example.com/perfume-oil/products/musk-silk-new",
  });
});

test("a store host stuck inside the path is dropped from label and link", () => {
  assert.deepEqual(pageLink("https://blabliblulife.com/pypyyn-d1.myshopify.com/products/build-your-own-box"), {
    label: "/products/build-your-own-box",
    href: "https://blabliblulife.com/products/build-your-own-box",
  });
  assert.deepEqual(pageLink("https://blabliblulife.com/pypyyn-d1.myshopify.com/"), { label: "/", href: "https://blabliblulife.com/" });
  assert.deepEqual(pageLink("https://x.myshopify.com/www.brand.co.in/collections/all"), {
    label: "/collections/all",
    href: "https://x.myshopify.com/collections/all",
  });
  // ordinary paths with dots stay
  assert.equal(pageLink("https://x.com/products/oud-1.5ml").label, "/products/oud-1.5ml");
  assert.equal(pageLink("https://x.com/pages/v2.0").label, "/pages/v2.0");
});

test("double slashes are tidied and encoded paths are readable", () => {
  assert.equal(pageLink("https://x.com//collections//sale").label, "/collections/sale");
  assert.equal(pageLink("https://x.com/collections/%F0%9F%94%A5-sale").label, "/collections/🔥-sale");
});

test("what is not a URL is shown as it is, without a link", () => {
  assert.deepEqual(pageLink("/products/a"), { label: "/products/a", href: null });
  assert.deepEqual(pageLink(""), { label: "—", href: null });
  assert.deepEqual(pageLink("javascript:alert(1)"), { label: "javascript:alert(1)", href: null });
});

test("store page addresses", () => {
  assert.equal(storePageUrl("https://ajmal.myshopify.com", "/products/a"), "https://ajmal.myshopify.com/products/a");
  assert.equal(storePageUrl("https://ajmal.myshopify.com/", "/"), "https://ajmal.myshopify.com/");
  assert.equal(storePageUrl(null, "/products/a"), null);
  assert.equal(storePageUrl("https://ajmal.myshopify.com", "products/a"), null);
  assert.equal(storePageUrl("javascript:x", "/a"), null);
});

test("store links drop a host stuck in the path too", () => {
  assert.equal(storePageUrl("https://pypyyn-d1.myshopify.com", "/pypyyn-d1.myshopify.com/products/a"), "https://pypyyn-d1.myshopify.com/products/a");
});

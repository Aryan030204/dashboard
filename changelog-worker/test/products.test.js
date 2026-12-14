const test = require("node:test");
const assert = require("node:assert/strict");
const { readProduct } = require("../src/products");
const { diff } = require("../src/diff");
const { createShopifyClient } = require("../src/shopifyClient");
const at = "2026-12-01T12:00:00Z";
const page = (nodes, cursor = null) => ({ nodes, pageInfo: { hasNextPage: !!cursor, endCursor: cursor } });
const variant = (id) => ({ id: "gid://shopify/ProductVariant/" + id, title: "Small", position: id,
  selectedOptions: [{ name: "Size", value: "S" }], price: "25.00", compareAtPrice: null, sku: "001",
  updatedAt: at, barcodes: page([{ type: null, value: "001" }]) });
const product = () => ({ id: "gid://shopify/Product/99", title: "Top", descriptionHtml: "<p>Top</p>", status: "ACTIVE",
  handle: "top", vendor: "Shop", productType: "", tags: ["t"], featuredMedia: null,
  updatedAt: at, media: page([], "media"), variants: page([variant(1)], "variants") });

test("complete product pagination accumulates variants and gallery metadata", async () => {
  const calls = [];
  const result = await readProduct(async (operation) => {
    calls.push(operation);
    if (operation === "ProductState") return { shop: { currencyCode: "INR" }, product: product() };
    if (operation === "VariantPage") return { product: { variants: page([variant(2)]) } };
    if (operation === "MediaPage") return { product: { media: page([{
      id: "gid://shopify/MediaImage/8", mediaContentType: "IMAGE", alt: null,
      image: { url: "https://cdn.example.test/image", width: 80, height: 90 },
    }]) } };
    return { product: { id: "gid://shopify/Product/99", updatedAt: at } };
  }, "99");
  assert.deepEqual(calls, ["ProductState", "VariantPage", "MediaPage", "ProductRevision"]);
  assert.equal(result.state.variants["gid://shopify/ProductVariant/2"].price, "25");
  assert.equal(result.state.variants["gid://shopify/ProductVariant/2"].sku, "001");
  assert.equal(result.state.media["gid://shopify/MediaImage/8"].image.width, 80);
  assert.deepEqual(diff(result.state, structuredClone(result.state)), []);
  const changed = structuredClone(result.state);
  changed.title = "Different";
  changed.variants["gid://shopify/ProductVariant/1"].sku = "002";
  changed.variants["gid://shopify/ProductVariant/1"].price = "30";
  delete changed.media["gid://shopify/MediaImage/8"];
  assert.deepEqual(diff(result.state, changed).map(({ path }) => path.at(-1)), ["gid://shopify/MediaImage/8", "title", "price", "sku"]);
});

test("incomplete product page is an error; complete absence returns null", async () => {
  await assert.rejects(readProduct(async (op) => op === "ProductState" ?
    { product: product(), shop: { currencyCode: "INR" } } : { product: null }, "99"), { code: "incomplete_page" });
  assert.equal(await readProduct(async () => ({ product: null }), "99"), null);
});

test("GraphQL partial errors and 429 never become snapshots", async () => {
  let mode = "partial";
  const client = createShopifyClient({ tenantUrl: "http://tenant-router", timeoutMs: 1000, version: "2026-10" },
    { fetchImpl: async (url) => {
      if (String(url).startsWith("http:")) return Response.json({ shop_domain: "a.myshopify.com", access_token: "test" });
      if (mode === "429") return new Response(null, { status: 429, headers: { "retry-after": "2" } });
      return Response.json({ data: { product: product() }, errors: [{ extensions: { code: "ACCESS_DENIED" } }] },
        { headers: { "x-shopify-api-version": "2026-10" } });
    } });
  const shop = { shop_domain: "a.myshopify.com", tenant_id: "a".repeat(24) };
  await assert.rejects(client.graphql(shop, "ProductState", "", {}), { code: "shopify_graphql_error" });
  mode = "429";
  await assert.rejects(client.graphql(shop, "ProductState", "", {}), { code: "throttled", retryable: true, delayMs: 2000 });
});

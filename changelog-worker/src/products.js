const { resourceId, timestamp } = require("../../events-service/contracts/shopify-change-v1");
const { page, required, ShopifyError } = require("./shopifyClient");

const pagination = "pageInfo { hasNextPage endCursor }";
const barcodeFields = "nodes { type value } " + pagination;
const variantFields = "id title position selectedOptions { name value } price compareAtPrice sku updatedAt barcodes(first: 20) { " + barcodeFields + " }";
const mediaFields = "id mediaContentType alt ... on MediaImage { image { url width height } }";
const productFields = "id title descriptionHtml handle status vendor productType tags updatedAt featuredMedia { id }";
const first = "query ProductState($id: ID!) { shop { currencyCode } product(id: $id) { " + productFields +
  " variants(first: 20) { nodes { " + variantFields + " } " + pagination +
  " } media(first: 50) { nodes { " + mediaFields + " } " + pagination + " } } }";
const str = (value) => required(value, (item) => typeof item === "string");
const nullable = (value) => value === null ? null : str(value);
const money = (value) => str(value).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");

async function appendPages(initial, fetchPage) {
  const result = [];
  const cursors = new Set();
  let next = page(initial);
  for (;;) {
    result.push(...next.nodes);
    if (!next.cursor) return result;
    if (cursors.has(next.cursor)) throw new ShopifyError("repeated_cursor", true);
    cursors.add(next.cursor);
    next = page(await fetchPage(next.cursor), next.cursor);
  }
}

async function readProduct(graphql, id) {
  const gid = "gid://shopify/Product/" + id;
  const firstPage = await graphql("ProductState", first, { id: gid });
  const product = firstPage.product;
  if (product === null) return null;
  required(product, (value) => value && value.id === gid && timestamp(value.updatedAt));
  const currency = str(firstPage.shop?.currencyCode);
  let paginated = false;
  const variants = await appendPages(product.variants, async (after) => {
    paginated = true;
    const result = await graphql("VariantPage", "query VariantPage($id: ID!, $after: String!) { product(id: $id) { variants(first: 20, after: $after) { nodes { " + variantFields + " } " + pagination + " } } }", { id: gid, after });
    return result.product?.variants;
  });
  const media = await appendPages(product.media, async (after) => {
    paginated = true;
    const result = await graphql("MediaPage", "query MediaPage($id: ID!, $after: String!) { product(id: $id) { media(first: 50, after: $after) { nodes { " + mediaFields + " } " + pagination + " } } }", { id: gid, after });
    return result.product?.media;
  });
  const normalizedVariants = Object.create(null);
  let version = product.updatedAt;
  for (const variant of variants) {
    const variantId = str(variant.id);
    required(variantId, (value) => /^gid:\/\/shopify\/ProductVariant\/[1-9]\d*$/.test(value) && !Object.hasOwn(normalizedVariants, value));
    required(variant.updatedAt, timestamp);
    if (Date.parse(variant.updatedAt) > Date.parse(version)) version = variant.updatedAt;
    const barcodes = await appendPages(variant.barcodes, async (after) => {
      paginated = true;
      const result = await graphql("BarcodePage", "query BarcodePage($id: ID!, $after: String!) { productVariant(id: $id) { barcodes(first: 20, after: $after) { " + barcodeFields + " } } }", { id: variantId, after });
      return result.productVariant?.barcodes;
    });
    normalizedVariants[variantId] = {
      title: str(variant.title), position: required(variant.position, Number.isInteger),
      options: required(variant.selectedOptions, Array.isArray).map(({ name, value }) => [str(name), str(value)]).sort(byJson),
      price: money(variant.price), compare_at_price: variant.compareAtPrice === null ? null : money(variant.compareAtPrice),
      sku: nullable(variant.sku), barcodes: barcodes.map(({ type, value }) => [nullable(type), str(value)]).sort(byJson),
    };
  }
  if (paginated) {
    const check = await graphql("ProductRevision", "query ProductRevision($id: ID!) { product(id: $id) { id updatedAt } }", { id: gid });
    if (check.product?.id !== gid || check.product.updatedAt !== product.updatedAt) throw new ShopifyError("product_changed_during_read", true);
  }
  const normalizedMedia = Object.create(null);
  for (const [position, entry] of media.entries()) {
    const id = str(entry.id);
    if (Object.hasOwn(normalizedMedia, id)) throw new ShopifyError("duplicate_media", true);
    const type = str(entry.mediaContentType);
    if (type === "IMAGE" && !Object.hasOwn(entry, "image")) throw new ShopifyError("incomplete_image", true);
    normalizedMedia[id] = { type, alt: nullable(entry.alt), position, image: entry.image ? {
      url: str(entry.image.url), width: required(entry.image.width, (n) => n === null || Number.isInteger(n)),
      height: required(entry.image.height, (n) => n === null || Number.isInteger(n)),
    } : null };
  }
  return { version, state: {
    title: str(product.title), description: str(product.descriptionHtml).replace(/\r\n?/g, "\n"),
    handle: str(product.handle), status: str(product.status), vendor: str(product.vendor), type: str(product.productType),
    tags: [...new Set(required(product.tags, Array.isArray).map(str))].sort(), currency,
    featured_media: product.featuredMedia === null ? null : str(product.featuredMedia?.id),
    variants: normalizedVariants, media: normalizedMedia,
  } };
}

function byJson(a, b) { return JSON.stringify(a).localeCompare(JSON.stringify(b), "en"); }

async function productPage(graphql, after, search) {
  const data = await graphql("Products", "query Products($after: String, $search: String, $sort: ProductSortKeys!) { products(first: 50, after: $after, query: $search, sortKey: $sort) { nodes { id updatedAt } " + pagination + " } }",
    { after, search, sort: search ? "UPDATED_AT" : "ID" });
  const result = page(data.products, after);
  return { cursor: result.cursor, nodes: result.nodes.map((node) => {
    const id = resourceId(node.id, "product");
    if (!id || !timestamp(node.updatedAt)) throw new ShopifyError("incomplete_catalog", true);
    return id;
  }) };
}
module.exports = { readProduct, productPage };

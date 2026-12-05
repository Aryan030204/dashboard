// Page addresses as shown in lists (Top 5 pages, Product Funnel). Keep this file free of imports (loaded by `node --test`).

// A first path segment that is a host name, e.g. "/x.myshopify.com" or "/www.brand.co.in".
const HOST_SEGMENT = /^\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|in|co|net|org|shop|store|ae|sa|io|me|uk|us)(?:\.[a-z]{2})?(?=\/|$)/i;

// "/products/a" from "//x.myshopify.com//products/a": double slashes tidied, and a store host that got stuck at the
// start of the path (https://brand.com/x.myshopify.com/products/a) dropped. "/" for the home page.
export function cleanPagePath(path) {
  const tidy = String(path || "").replace(/\/{2,}/g, "/") || "/";
  return tidy.replace(HOST_SEGMENT, "") || "/";
}

// { label, href } for a page URL from the PageSpeed / web-vitals data. The label is the path ("/" for the store's home
// page); the link keeps the URL's own host. Anything that is not a full http(s) URL is shown as it is, without a link.
export function pageLink(raw) {
  const text = String(raw || "").trim();
  let url;
  try {
    url = new URL(text);
  } catch {
    return { label: text || "—", href: null };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { label: text, href: null };
  url.pathname = cleanPagePath(url.pathname);
  return { label: decodeSafe(url.pathname), href: url.toString() };
}

// The full address of a store path such as "/products/x", or null when the store is unknown or the path is not a path.
export function storePageUrl(storeUrl, path) {
  const base = String(storeUrl || "").trim().replace(/\/+$/, "");
  const page = String(path || "").trim();
  if (!/^https?:\/\/[^/]+$/i.test(base) || !page.startsWith("/")) return null;
  return `${base}${cleanPagePath(page)}`;
}

function decodeSafe(path) {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

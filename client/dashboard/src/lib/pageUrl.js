// Page addresses as shown in lists (Top 5 pages, Product Funnel). Keep this file free of imports (loaded by `node --test`).

// { label, href } for a page URL from the PageSpeed / web-vitals data. The label is the path ("/" for the store's home
// page); the link keeps the URL's own host, so it opens the page that was measured. Anything that is not a full
// http(s) URL is shown as it is, without a link.
export function pageLink(raw) {
  const text = String(raw || "").trim();
  let url;
  try {
    url = new URL(text);
  } catch {
    return { label: text || "—", href: null };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { label: text, href: null };
  const path = url.pathname.replace(/\/{2,}/g, "/") || "/";
  return { label: decodeSafe(path), href: url.toString() };
}

// The full address of a store path such as "/products/x", or null when the store is unknown or the path is not a path.
export function storePageUrl(storeUrl, path) {
  const base = String(storeUrl || "").trim().replace(/\/+$/, "");
  const page = String(path || "").trim();
  if (!/^https?:\/\/[^/]+$/i.test(base) || !page.startsWith("/")) return null;
  return `${base}${page}`;
}

function decodeSafe(path) {
  try {
    return decodeURI(path);
  } catch {
    return path;
  }
}

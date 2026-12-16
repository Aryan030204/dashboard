class ShopifyError extends Error {
  constructor(code, retryable = false, delayMs = 0) {
    super(code);
    this.code = code;
    this.retryable = retryable;
    this.delayMs = delayMs;
  }
}

// A token refresh can take longer than a normal Shopify call.
const TOKEN_REFRESH_TIMEOUT_MS = 30000;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createShopifyClient(settings, { fetchImpl = fetch, record = () => {} } = {}) {
  const queues = new Map();
  const throttle = new Map();
  const credentials = new Map();

  async function tokenFor(shop, signal, fresh = false, staleToken = undefined) {
    const key = shop.tenant_id + "|" + shop.shop_domain;
    const cached = credentials.get(key);
    if (!fresh && cached?.until > Date.now()) return cached.token;
    const response = await fetchImpl(new URL("/internal/shopify-changelog/credentials", settings.tenantUrl), {
      method: "POST", headers: { "content-type": "application/json", "x-changelog-key": settings.credentialKey },
      // stale_token tells the router Shopify rejected it, so an expiring token gets refreshed.
      body: JSON.stringify({ tenant_id: shop.tenant_id, shop_domain: shop.shop_domain, stale_token: staleToken }), signal, redirect: "error",
    });
    if (!response.ok) throw new ShopifyError("credential_lookup", response.status >= 500);
    const data = await response.json();
    if (data.shop_domain !== shop.shop_domain || typeof data.access_token !== "string" || !data.access_token) {
      throw new ShopifyError("credential_scope");
    }
    if (credentials.size >= 1000) credentials.delete(credentials.keys().next().value);
    credentials.set(key, { token: data.access_token, until: Date.now() + 60000 });
    return data.access_token;
  }

  async function request(shop, operation, query, variables) {
    const started = Date.now();
    const key = shop.tenant_id + "|" + shop.shop_domain;
    let outcome = "ok";
    try {
      const previous = throttle.get(key);
      if (previous?.until > Date.now()) throw new ShopifyError("throttled", true, previous.until - Date.now());
      let staleToken;
      for (let attempt = 0; attempt < 2; attempt++) {
        const token = staleToken
          ? await tokenFor(shop, AbortSignal.timeout(TOKEN_REFRESH_TIMEOUT_MS), true, staleToken)
          : await tokenFor(shop, AbortSignal.timeout(settings.timeoutMs));
        // A permanent token comes back unchanged: resending it cannot work.
        if (token === staleToken) throw new ShopifyError("shopify_http_401");
        const signal = AbortSignal.timeout(settings.timeoutMs);
        const response = await fetchImpl("https://" + shop.shop_domain + "/admin/api/" + settings.version + "/graphql.json", {
          method: "POST", headers: { "content-type": "application/json", "x-shopify-access-token": token },
          redirect: "error", signal, body: JSON.stringify({ query, variables, operationName: operation }),
        });
        if (response.status === 401 && attempt === 0) {
          credentials.delete(key);
          staleToken = token;
          continue;
        }
        const retryAfter = response.headers.get("retry-after");
        const waitMs = retryAfter == null ? 0 : /^\d+(?:\.\d+)?$/.test(retryAfter) ?
          Number(retryAfter) * 1000 : Math.max(0, Date.parse(retryAfter) - Date.now()) || 0;
        if (response.status === 429) throw new ShopifyError("throttled", true, waitMs);
        if (!response.ok) throw new ShopifyError("shopify_http_" + response.status, response.status >= 500, waitMs);
        if (response.headers.get("x-shopify-api-version") !== settings.version) throw new ShopifyError("api_version");
        const payload = await response.json();
        const cost = payload.extensions?.cost;
        if (cost?.throttleStatus?.restoreRate > 0) {
          const available = cost.throttleStatus.currentlyAvailable;
          const expected = Math.min(cost.requestedQueryCost || 0, cost.throttleStatus.maximumAvailable);
          const wait = Math.ceil(Math.max(0, expected - available) / cost.throttleStatus.restoreRate * 1000);
          if (throttle.size >= 1000) throttle.delete(throttle.keys().next().value);
          throttle.set(key, { until: Date.now() + wait });
        }
        if (payload.errors?.length) {
          const codes = payload.errors.map((error) => error.extensions?.code);
          if (codes.includes("THROTTLED")) throw new ShopifyError("throttled", true,
            Math.max(waitMs, (throttle.get(key)?.until || 0) - Date.now()));
          if (codes.includes("INTERNAL_SERVER_ERROR")) throw new ShopifyError("shopify_graphql_internal", true);
          throw new ShopifyError("shopify_graphql_error");
        }
        if (!payload.data || typeof payload.data !== "object") throw new ShopifyError("incomplete_response", true);
        return payload.data;
      }
    } catch (error) {
      const safe = error instanceof ShopifyError ? error : new ShopifyError("shopify_transport", true);
      outcome = safe.code;
      throw safe;
    } finally {
      record(operation, outcome, (Date.now() - started) / 1000);
    }
  }

  function graphql(shop, operation, query, variables, background = false) {
    const key = shop.tenant_id + "|" + shop.shop_domain;
    let queue = queues.get(key);
    if (!queue) {
      queue = { live: [], background: [], busy: false };
      queues.set(key, queue);
    }
    return new Promise((resolve, reject) => {
      const run = async () => {
        try {
          const wait = (throttle.get(key)?.until || 0) - Date.now();
          if (wait > 0 && wait <= 1000) await delay(wait);
          resolve(await request(shop, operation, query, variables));
        } catch (error) { reject(error); }
      };
      (background ? queue.background : queue.live).push(run);
      if (queue.busy) return;
      queue.busy = true;
      void (async () => {
        while (queue.live.length || queue.background.length) {
          await (queue.live.shift() || queue.background.shift())();
        }
        queues.delete(key);
      })();
    });
  }
  async function authorize(shop, fresh = false) {
    try {
      await tokenFor(shop, AbortSignal.timeout(settings.timeoutMs), fresh);
    } catch (error) {
      throw error instanceof ShopifyError ? error : new ShopifyError("credential_transport", true);
    }
  }
  return { graphql, authorize };
}

function page(connection, previous = null) {
  if (!Array.isArray(connection?.nodes) || typeof connection.pageInfo?.hasNextPage !== "boolean") {
    throw new ShopifyError("incomplete_page", true);
  }
  const cursor = connection.pageInfo.hasNextPage ? connection.pageInfo.endCursor : null;
  if (connection.pageInfo.hasNextPage && (typeof cursor !== "string" || !cursor || cursor === previous)) {
    throw new ShopifyError("invalid_cursor", true);
  }
  return { nodes: connection.nodes, cursor };
}

function required(value, condition) {
  if (!condition(value)) throw new ShopifyError("incomplete_resource", true);
  return value;
}
module.exports = { createShopifyClient, ShopifyError, page, required };

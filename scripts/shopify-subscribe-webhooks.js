// Creates the changelog webhook subscriptions for each store, using the store's own app token.
// Runs inside the changelog-worker container, from the repository root on the host:
//
//   docker exec -i -e WEBHOOK_URL=https://api.example.com/webhooks/shopify \
//     $(docker ps -qf name=changelog-worker) node - < scripts/shopify-subscribe-webhooks.js
//
// It only reports what is missing. Add -e APPLY=true to create the subscriptions, and
// -e SHOPS=one.myshopify.com,two.myshopify.com to limit the run. Nothing is updated or deleted.
const { config } = require("./src/config");

const TOPICS = ["PRODUCTS_CREATE", "PRODUCTS_UPDATE", "PRODUCTS_DELETE",
  "THEMES_CREATE", "THEMES_UPDATE", "THEMES_DELETE", "THEMES_PUBLISH"];

async function main() {
  const settings = config();
  const uri = process.env.WEBHOOK_URL || "";
  const apply = process.env.APPLY === "true";
  const only = (process.env.SHOPS || "").split(",").map((shop) => shop.trim().toLowerCase()).filter(Boolean);
  if (!/^https:\/\/[^/]+.*\/webhooks\/shopify$/.test(uri)) {
    throw new Error("Set WEBHOOK_URL to your public https address ending in /webhooks/shopify");
  }

  async function directory(path, body) {
    const response = await fetch(new URL("/internal/shopify-changelog/" + path, settings.tenantUrl), {
      method: "POST", headers: { "content-type": "application/json", "x-changelog-key": settings.credentialKey },
      body: JSON.stringify(body), signal: AbortSignal.timeout(10000), redirect: "error",
    });
    if (!response.ok) throw new Error("tenant-router " + path + " returned " + response.status);
    return response.json();
  }

  async function graphql(shop, token, query, variables) {
    const response = await fetch("https://" + shop + "/admin/api/" + settings.version + "/graphql.json", {
      method: "POST", headers: { "content-type": "application/json", "x-shopify-access-token": token },
      body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(20000), redirect: "error",
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload.errors) {
      const detail = typeof payload.errors === "string" ? payload.errors : payload.errors?.[0]?.message;
      throw new Error("Shopify " + response.status + (detail ? ": " + detail : ""));
    }
    return payload.data;
  }

  const shops = [];
  let after = null;
  do {
    const page = await directory("onboarding-candidates", { after });
    shops.push(...page.shops);
    after = page.next;
  } while (after);

  console.log(apply ? "Creating missing subscriptions" : "Dry run: nothing will be created (set APPLY=true)");
  for (const { tenant_id, shop_domain: shop } of shops) {
    if (only.length && !only.includes(shop)) continue;
    try {
      const { access_token: token } = await directory("credentials", { tenant_id, shop_domain: shop });
      const list = () => graphql(shop, token,
        "query($uri: String!) { webhookSubscriptions(first: 100, uri: $uri) { nodes { topic apiVersion { handle } } } }",
        { uri }).then((data) => data.webhookSubscriptions.nodes);
      let existing = await list();
      const missing = TOPICS.filter((topic) => !existing.some((item) => item.topic === topic));
      console.log(shop + ": " + (TOPICS.length - missing.length) + "/" + TOPICS.length + " present" +
        (missing.length ? ", missing " + missing.join(", ") : ""));
      if (apply && missing.length) {
        for (const topic of missing) {
          const data = await graphql(shop, token,
            "mutation($topic: WebhookSubscriptionTopic!, $uri: String!) { webhookSubscriptionCreate(topic: $topic, " +
            "webhookSubscription: { uri: $uri, format: JSON }) { userErrors { message } } }", { topic, uri });
          const errors = data.webhookSubscriptionCreate.userErrors;
          console.log("  " + topic + ": " + (errors.length ? errors.map((error) => error.message).join("; ") : "created"));
        }
        existing = await list();
      }
      const versions = [...new Set(existing.map((item) => item.apiVersion?.handle))].filter((v) => v && v !== settings.version);
      if (versions.length) {
        console.log("  warning: this app sends webhook API version " + versions.join(", ") + "; set it to " + settings.version +
          " in the app settings, or add it to SHOPIFY_WEBHOOK_API_VERSION in events-service");
      }
    } catch (error) {
      console.log(shop + ": failed - " + error.message);
    }
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });

const mysql = require("mysql2/promise");
const { normalizeShop, identifier } = require("../../events-service/contracts/shopify-change-v1");
const { createRepo } = require("./repo");
const { config } = require("./config");
const { createShopifyClient } = require("./shopifyClient");

async function run([command, tenant, domain, delivery]) {
  if (!["onboard", "activate", "replay", "reconcile"].includes(command) || !/^[a-f0-9]{24}$/.test(tenant || "") ||
      !domain || normalizeShop(domain) !== domain || (command === "replay" && !identifier(delivery)) ||
      (command === "reconcile" && !["product_incremental", "product_ids", "theme_manifest"].includes(delivery))) {
    throw new Error("Usage: operator.js onboard|activate|replay|reconcile <tenant-id> <shop-domain> [delivery-id|job-kind]");
  }
  const settings = config();
  if (!settings.db.host || !settings.db.database || !settings.db.user) throw new Error("Explicit changelog database settings required");
  const pool = mysql.createPool(settings.db);
  const repo = createRepo(pool);
  const shop = { tenant_id: tenant, shop_domain: domain };
  try {
    await createShopifyClient(settings).authorize(shop);
    if (command === "onboard" && !(await repo.onboard(shop))) {
      console.log("Changelog baseline already exists");
      return;
    }
    if (command === "activate" && !(await repo.activate(shop)).affectedRows) throw new Error("Activation did not match an unstarted baseline");
    if (command === "replay" && !(await repo.replay(shop, delivery)).affectedRows) throw new Error("Replay did not match a parked delivery");
    if (command === "reconcile" && !(await repo.schedule(shop, delivery))) throw new Error("No matching ready reconciliation job");
    console.log("Changelog operator command completed", command);
  } finally { await pool.end(); }
}
if (require.main === module) run(process.argv.slice(2)).catch(() => {
  console.error("Changelog operator command failed. Verify shop ownership, database settings and command arguments.");
  process.exitCode = 1;
});
module.exports = { run };

const mysql = require("mysql2/promise");

let pool;
function getPool() {
  if (!pool) {
    const { CHANGELOG_READ_DB_HOST: host, CHANGELOG_READ_DB_USER: user,
      CHANGELOG_READ_DB_PASSWORD: password, CHANGELOG_READ_DB_NAME: database,
      CHANGELOG_READ_DB_PORT: port = 3306 } = process.env;
    if (!host || !user || !database) throw new Error("Changelog read database is not configured");
    pool = mysql.createPool({
      host, user, password, database, port: Number(port), connectionLimit: 4, queueLimit: 20,
      timezone: "Z", dateStrings: true, supportBigNumbers: true, bigNumberStrings: true,
    });
  }
  return pool;
}

async function closeChangelogPool() {
  if (pool) await pool.end();
}

function createChangelogRepository(connection = null) {
  const execute = (...args) => (connection || getPool()).execute(...args);

  async function baseline({ tenantId, shop }) {
    const [rows] = await execute(
      "SELECT status FROM shopify_changelog_sync_state WHERE tenant_id = ? AND shop_domain = ? AND sync_kind = 'baseline'",
      [tenantId, shop],
    );
    return rows[0]?.status ?? "not_configured";
  }

  async function list({ tenantId, shop, type, fromUtc, toUtc, cursor, limit, changeLimit }) {
    const predicates = ["tenant_id = ?", "shop_domain = ?", "observed_at >= ?", "observed_at < ?"];
    const values = [tenantId, shop, fromUtc, toUtc];
    if (type) {
      predicates.push("resource_type = ?");
      values.push(type);
    }
    if (cursor) {
      predicates.push("(observed_at < ? OR (observed_at = ? AND id < CAST(? AS UNSIGNED)))");
      values.push(cursor.at, cursor.at, cursor.id);
    }
    const [rows] = await execute(
      "SELECT CAST(c.id AS CHAR) AS id, c.resource_type, c.resource_id, c.change_type, c.observed_at, c.source_at, " +
      "JSON_UNQUOTE(JSON_EXTRACT(c.diff_json, '$.context.name')) AS context_name, " +
      "JSON_UNQUOTE(JSON_EXTRACT(c.diff_json, '$.context.currency')) AS currency, " +
      "JSON_EXTRACT(c.diff_json, '$.related_roles') AS related_roles, " +
      "JSON_LENGTH(c.diff_json, '$.changes') AS changes_total, JSON_EXTRACT(c.diff_json, ?) AS changes, " +
      "CASE c.resource_type WHEN 'product' THEN JSON_UNQUOTE(JSON_EXTRACT(s.state_json, '$.title')) " +
      "ELSE JSON_UNQUOTE(JSON_EXTRACT(s.state_json, '$.name')) END AS current_name " +
      "FROM (SELECT id, tenant_id, shop_domain, resource_type, resource_id, change_type, observed_at, source_at, diff_json " +
      "FROM shopify_changelog_changes WHERE " + predicates.join(" AND ") +
      " ORDER BY observed_at DESC, id DESC LIMIT ?) c " +
      "LEFT JOIN shopify_changelog_snapshots s ON s.tenant_id = c.tenant_id AND s.shop_domain = c.shop_domain " +
      "AND s.resource_type = c.resource_type AND s.resource_id = c.resource_id " +
      "ORDER BY c.observed_at DESC, c.id DESC",
      ["$.changes[0 to " + (changeLimit - 1) + "]", ...values, limit + 1],
    );
    return rows;
  }
  return { baseline, list };
}
module.exports = { createChangelogRepository, closeChangelogPool };

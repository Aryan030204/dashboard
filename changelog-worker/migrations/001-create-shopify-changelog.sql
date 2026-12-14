-- Central MySQL 8. Apply manually against the designated reporting database.
CREATE TABLE IF NOT EXISTS shopify_changelog_snapshots (
  tenant_id CHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  shop_domain VARCHAR(253) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  resource_type ENUM('product','theme') NOT NULL,
  resource_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  state_json JSON NULL,
  state_hash BINARY(32) NULL,
  source_updated_at DATETIME(6) NULL,
  observed_at DATETIME(6) NOT NULL,
  deleted_at DATETIME(6) NULL,
  revision BIGINT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (tenant_id, shop_domain, resource_type, resource_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS shopify_changelog_changes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  tenant_id CHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  shop_domain VARCHAR(253) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  resource_type ENUM('product','theme') NOT NULL,
  resource_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  change_type ENUM('created','discovered','updated','deleted','published','files_changed') NOT NULL,
  source ENUM('webhook','product_reconcile','theme_reconcile') NOT NULL,
  source_at DATETIME(6) NULL,
  observed_at DATETIME(6) NOT NULL,
  delivery_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NULL,
  diff_json JSON NOT NULL,
  KEY idx_timeline (tenant_id, observed_at, id),
  KEY idx_resource (tenant_id, resource_type, resource_id, observed_at, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS shopify_changelog_deliveries (
  tenant_id CHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  shop_domain VARCHAR(253) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  delivery_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  event_id VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NULL,
  resource_type ENUM('product','theme') NULL,
  resource_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
  status ENUM('deferred','retrying','processed','parked','replay_ready') NOT NULL,
  attempt_count SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  kafka_partition INT UNSIGNED NULL,
  kafka_offset BIGINT UNSIGNED NULL,
  received_at DATETIME(6) NOT NULL,
  processed_at DATETIME(6) NULL,
  status_changed_at DATETIME(6) NOT NULL,
  error_code VARCHAR(48) CHARACTER SET ascii NULL,
  replay_json JSON NULL,
  PRIMARY KEY (tenant_id, shop_domain, delivery_id),
  KEY idx_processing (status, status_changed_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS shopify_changelog_sync_state (
  tenant_id CHAR(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  shop_domain VARCHAR(253) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  sync_kind ENUM('baseline','product_incremental','product_ids','theme_manifest') NOT NULL,
  status ENUM('baselining','catching_up','ready','idle','running','failed') NOT NULL,
  baseline_started_at DATETIME(6) NULL,
  watermark_at DATETIME(6) NULL,
  last_success_at DATETIME(6) NULL,
  next_run_at DATETIME(6) NULL,
  lease_until DATETIME(6) NULL,
  lease_token BIGINT UNSIGNED NOT NULL DEFAULT 0,
  revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
  main_theme_id VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NULL,
  checkpoint_json JSON NULL,
  error_code VARCHAR(48) CHARACTER SET ascii NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (tenant_id, shop_domain, sync_kind),
  KEY idx_due (sync_kind, next_run_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

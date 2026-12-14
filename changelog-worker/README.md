# Shopify tenant changelog

The gateway forwards signed Admin webhooks to events-service. Kafka buffers accepted deliveries for this worker. The worker records normalized current state and compact history in central MySQL. Shopify theme lifecycle webhooks and scheduled published-theme checksum scans cover different changes.

## Rollout

1. Verify the central reporting MySQL 8 target, configure a dedicated account for the four changelog tables, and apply `migrations/001-create-shopify-changelog.sql`. Run `kafka-init` through the existing Compose stack before enabling ingress.
2. Configure the distinct lookup and credential keys in tenant-router and the respective clients. Set the Shopify app secret in events-service. Check that the active tenant directory record and active pipeline credential agree on shop and brand number.
3. Deploy the worker with `SHOPIFY_CHANGELOG_WORKER_ENABLED=true`. Enable ingress with `SHOPIFY_CHANGELOG_ENABLED=true` after verifying worker readiness. Changes are captured for configured shops after onboarding begins.
4. Run `node src/operator.js onboard <tenant-id> <shop-domain>` inside the worker to establish the capture fence. Configure the seven Shopify subscriptions to HTTPS `/webhooks/shopify` using the selected app and verify deliveries. Run `node src/operator.js activate <tenant-id> <shop-domain>` to start baseline reads. Review the baseline and deferred metrics before expanding the rollout.
5. After correcting the cause of a parked event, run `node src/operator.js replay <tenant-id> <shop-domain> <delivery-id>`. Replay uses current state and the same idempotency rules.
6. After a delivery gap, request a shop-scoped sweep with `node src/operator.js reconcile <tenant-id> <shop-domain> <job>`. Jobs are `product_incremental`, `product_ids` and `theme_manifest`.

An exhausted background job preserves its checkpoint and stops until an operator corrects the cause. Use `activate` to resume a paused baseline or `reconcile` to resume a paused reconciliation.

The default theme checksum cadence is six hours, plus a scan on publish. Initial manifests seed silently. Files without a checksum are marked unresolved and file bodies are never fetched. Current state comparison can collapse multiple Shopify edits into one observed change.

Run `npm test` from this directory. Set `CHANGELOG_TEST_MYSQL` to the isolated `changelog_ci` database to run the MySQL repository integration test. The CI workflow provides an ephemeral MySQL 8 service.

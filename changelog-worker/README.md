# Shopify tenant changelog

The gateway forwards signed Admin webhooks to events-service. Kafka buffers accepted deliveries for this worker. The worker records normalized current state and compact history in central MySQL. Shopify theme lifecycle webhooks and scheduled published-theme checksum scans cover different changes.

## Rollout

1. Verify the central reporting MySQL 8 target, configure a dedicated account for the four changelog tables, and apply `migrations/001-create-shopify-changelog.sql`. Run `kafka-init` through the existing Compose stack before enabling ingress.
2. Configure the distinct lookup and credential keys in tenant-router and the respective clients. In events-service, set `SHOPIFY_WEBHOOK_SECRETS` to one line of JSON mapping each shop domain to its custom app's secret (`{"store.myshopify.com":"..."}`; use `["new","old"]` while rotating). `SHOPIFY_WEBHOOK_SECRET` applies only to shops missing from that map. Set the Shopify domain on the active `pipelinecreds` record. Its numeric `brand_id` must match the active tenant's `brand_num`.
3. Deploy the worker with `SHOPIFY_CHANGELOG_WORKER_ENABLED=true`. Enable ingress with `SHOPIFY_CHANGELOG_ENABLED=true` after verifying worker readiness. Changes are captured for configured shops after onboarding begins.
4. On startup, the enabled worker uses active `pipelinecreds` records to onboard shops linked to active tenants. Existing baselines are preserved. Onboarding repeats every `CHANGELOG_ONBOARD_MS` (default one hour), so shops added later are picked up without a restart; `node src/operator.js onboard <tenant-id> <shop-domain>` onboards one immediately. Onboarded shops are activated automatically, at startup and on each repeat, so their baseline reads start without a manual step. A baseline that stopped with an error is not restarted. Set `CHANGELOG_AUTO_ACTIVATE=false` to control the rollout with `activate` instead. Configure the seven Shopify subscriptions to HTTPS `/webhooks/shopify` using the selected app and verify deliveries. With auto-activation off, run `node src/operator.js activate <tenant-id> <shop-domain>` to start baseline reads. Review the baseline and deferred metrics before expanding the rollout.
5. After correcting the cause of a parked event, run `node src/operator.js replay <tenant-id> <shop-domain> <delivery-id>`. Replay uses current state and the same idempotency rules.
6. After a delivery gap, request a shop-scoped sweep with `node src/operator.js reconcile <tenant-id> <shop-domain> <job>`. Jobs are `product_incremental`, `product_ids` and `theme_manifest`.

A parked delivery does not stop a store from becoming ready; replay it after fixing the cause. History is kept forever unless `CHANGELOG_RETENTION_DAYS` is set. `CHANGELOG_CREDENTIAL_KEY` must differ from `CHANGELOG_LOOKUP_KEY`, or tenant-router refuses to release credentials. `SHOPIFY_WEBHOOK_API_VERSION` accepts a comma-separated list during a version upgrade.

Use two database accounts: the worker needs `SELECT, INSERT, UPDATE, DELETE` on the four changelog tables, and the analytics reader needs only `SELECT` on them.

An exhausted background job preserves its checkpoint and stops until an operator corrects the cause. Use `activate` to resume a paused baseline or `reconcile` to resume a paused reconciliation.

The default theme checksum cadence is six hours, plus a scan on publish. Initial manifests seed silently. Files without a checksum are marked unresolved and file bodies are never fetched. Current state comparison can collapse multiple Shopify edits into one observed change.

Run `npm test` from this directory. Set `CHANGELOG_TEST_MYSQL` to the isolated `changelog_ci` database to run the MySQL repository integration test. The CI workflow provides an ephemeral MySQL 8 service.

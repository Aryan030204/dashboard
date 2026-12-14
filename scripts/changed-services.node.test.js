// node --test scripts/changed-services.node.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const { servicesForChanges, ALL } = require("./changed-services");

test("a change in one service folder rebuilds only that service", () => {
  assert.deepEqual(servicesForChanges(["alerts-service/controllers/trackLegacy.js"]), ["alerts-service"]);
  assert.deepEqual(servicesForChanges(["analytics/services/tierWiseService.js", "analytics/package.json"]), ["analytics-service"]);
});

test("services built from one folder are rebuilt together", () => {
  assert.deepEqual(servicesForChanges(["weekly-reports-service/src/worker.js"]), ["weekly-reports-service", "weekly-reports-worker"]);
  assert.deepEqual(servicesForChanges(["ndd-sla-service/src/app.js"]), ["ndd-sla-service", "ndd-sla-worker"]);
});

test("api-gateway/ holds two images: the gateway (nginx + lua) and the auth service", () => {
  assert.deepEqual(servicesForChanges(["api-gateway/gateway/nginx.conf"]), ["api-gateway"]);
  assert.deepEqual(servicesForChanges(["api-gateway/gateway/lua/auth.lua"]), ["api-gateway"]);
  assert.deepEqual(servicesForChanges(["api-gateway/Dockerfile"]), ["api-gateway"]);
  assert.deepEqual(servicesForChanges(["api-gateway/src/controllers/auth.controller.js"]), ["auth-service"]);
  assert.deepEqual(servicesForChanges(["api-gateway/Dockerfile.auth", "api-gateway/package.json"]), ["auth-service"]);
  assert.deepEqual(servicesForChanges(["api-gateway/.dockerignore"]), ["api-gateway", "auth-service"]);
});

test("frontend, docs and CI-only changes deploy nothing", () => {
  assert.deepEqual(servicesForChanges(["client/dashboard/src/App.jsx", "docs/x.md", "documentation/index.html", ".github/workflows/ci.yml", "README.md"]), []);
});

test("compose files and the deploy tooling force a full deploy", () => {
  assert.equal(servicesForChanges(["docker-compose.yml"]), ALL);
  assert.equal(servicesForChanges(["alerts-service/app.js", "docker-compose.health-monitor.yml"]), ALL);
  assert.equal(servicesForChanges(["scripts/compose-stack.js"]), ALL);
  assert.equal(servicesForChanges(["scripts/sequential-build.js"]), ALL);
});

test("kafka topic changes re-run the topic job only; the broker is left alone", () => {
  assert.deepEqual(servicesForChanges(["kafka-service/topics.conf"]), ["kafka-init"]);
});

test("Shopify contract changes rebuild the publisher and worker", () => {
  assert.deepEqual(servicesForChanges(["events-service/contracts/shopify-change-v1.js"]), ["changelog-worker", "events-service"]);
  assert.deepEqual(servicesForChanges(["changelog-worker/src/worker.js"]), ["changelog-worker"]);
});

test("health monitor changes are skipped when HEALTH_MONITOR is off", () => {
  assert.deepEqual(servicesForChanges(["health-monitor-service/src/app.js"]), ["health-monitor-service"]);
  assert.deepEqual(servicesForChanges(["health-monitor-service/src/app.js"], { healthMonitor: false }), []);
});

test("several services together, sorted and without repeats", () => {
  assert.deepEqual(
    servicesForChanges(["tenant-router/src/app.js", "alerts-service/app.js", "alerts-service/test/x.js", "client/dashboard/vercel.json"]),
    ["alerts-service", "tenant-router"],
  );
});

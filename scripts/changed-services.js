#!/usr/bin/env node
// Decides what a production deploy has to rebuild and restart, from the files that changed since the last deploy.
//
//   node scripts/changed-services.js <last-deployed-sha> <new-sha>
//
// Prints one line: ALL (rebuild everything, the old behaviour), NONE (nothing to deploy) or the compose services to
// rebuild, separated by spaces. Without a usable last-deployed commit it prints ALL, so the first run and any doubt
// fall back to the full deploy.
const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

// Folder (or file) -> the compose services built from it. Longest match wins.
const SERVICE_PATHS = [
  // the gateway image copies only gateway/ and its own Dockerfile; everything else in api-gateway/ is the auth service
  ["api-gateway/gateway/", ["api-gateway"]],
  ["api-gateway/Dockerfile", ["api-gateway"]],
  ["api-gateway/.dockerignore", ["api-gateway", "auth-service"]],
  ["api-gateway/", ["auth-service"]],
  ["tenant-router/", ["tenant-router"]],
  ["alerts-service/", ["alerts-service"]],
  ["events-service/contracts/shopify-change-v1.js", ["events-service", "changelog-worker"]],
  ["events-service/", ["events-service"]],
  ["changelog-worker/", ["changelog-worker"]],
  ["merchant-requests-service/", ["merchant-requests-service"]],
  ["daily-insights-service/", ["daily-insights-service"]],
  ["weekly-reports-service/", ["weekly-reports-service", "weekly-reports-worker"]],
  ["ndd-sla-service/", ["ndd-sla-service", "ndd-sla-worker"]],
  ["analytics/", ["analytics-service"]],
  ["sessions-service/", ["sessions-service"]],
  ["health-monitor-service/", ["health-monitor-service"]],
  // topics.conf and the init script: re-running the one-shot job creates new topics; the broker itself is untouched
  ["kafka-service/", ["kafka-init"]],
];

// A change here can affect any container (wiring, networks, env files, the deploy tooling itself).
const FULL_DEPLOY_PATHS = [/^docker-compose[^/]*\.ya?ml$/, /^scripts\/compose-stack\.js$/, /^scripts\/sequential-build\.js$/];

// Not part of any backend image.
const IGNORED_PATHS = [/^client\//, /^docs\//, /^documentation\//, /^observability\//, /^\.github\//, /^\.idea\//, /^\.vscode\//, /\.md$/i];

const ALL = "ALL";

// files: changed paths (repo-relative, "/" separators). Returns "ALL" or a sorted list of services (empty = nothing).
function servicesForChanges(files, { healthMonitor = true } = {}) {
  const services = new Set();
  for (const file of files) {
    if (FULL_DEPLOY_PATHS.some((re) => re.test(file))) return ALL;
    // a folder entry ends with "/" and covers everything under it; any other entry is that one file
    const match = SERVICE_PATHS.filter(([prefix]) => (prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix)).sort((a, b) => b[0].length - a[0].length)[0];
    if (match) {
      match[1].forEach((service) => services.add(service));
      continue;
    }
    // anything else (top-level files, scripts/, ignored folders) builds into no image
    if (IGNORED_PATHS.some((re) => re.test(file))) continue;
  }
  if (!healthMonitor) services.delete("health-monitor-service");
  return [...services].sort();
}

// HEALTH_MONITOR from the root .env, as compose-stack.js reads it (default on).
function healthMonitorEnabled(root) {
  try {
    const line = fs.readFileSync(path.join(root, ".env"), "utf8").split(/\r?\n/).find((l) => /^\s*HEALTH_MONITOR\s*=/.test(l));
    if (!line) return true;
    const value = line.split("=").slice(1).join("=").trim().replace(/^["']|["']$/g, "").toLowerCase();
    return !["0", "false", "no", "off"].includes(value);
  } catch {
    return true;
  }
}

function git(args, cwd) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : null;
}

function plan(base, head, root) {
  if (!base || !head) return ALL;
  if (git(["cat-file", "-e", `${base}^{commit}`], root) === null) return ALL;
  const diff = git(["diff", "--name-only", base, head], root);
  if (diff === null) return ALL;
  const files = diff.split("\n").map((f) => f.trim()).filter(Boolean);
  const result = servicesForChanges(files, { healthMonitor: healthMonitorEnabled(root) });
  if (result === ALL) return ALL;
  return result.length ? result.join(" ") : "NONE";
}

if (require.main === module) {
  const root = path.resolve(__dirname, "..");
  process.stdout.write(`${plan(process.argv[2], process.argv[3], root)}\n`);
}

module.exports = { servicesForChanges, healthMonitorEnabled, plan, ALL };

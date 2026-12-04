#!/usr/bin/env node

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");
const { buildSequentially } = require("./sequential-build");

const ROOT_DIR = path.resolve(__dirname, "..");
const ENV_PATH = path.join(ROOT_DIR, ".env");
const BASE_COMPOSE_FILE = "docker-compose.yml";
const HEALTH_MONITOR_COMPOSE_FILE = "docker-compose.health-monitor.yml";

const BASE_SERVICES = [
  "api-gateway",
  "auth-service",
  "tenant-router",
  "alerts-service",
  "merchant-requests-service",
  "daily-insights-service",
  "weekly-reports-service",
  "weekly-reports-worker",
  "ndd-sla-service",
  "ndd-sla-worker",
  "analytics-service",
  "sessions-service",
  "kafka-service",
  "kafka-init",
];

function parseDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const content = fs.readFileSync(filePath, "utf8");
  const out = {};

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separatorIndex = line.indexOf("=");
    if (separatorIndex === -1) continue;
    const key = line.slice(0, separatorIndex).trim();
    let value = line.slice(separatorIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }

  return out;
}

function isEnabled(value, fallback = true) {
  if (value == null || value === "") return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  return fallback;
}

function findComposeCommand(args) {
  const optionsWithValue = new Set([
    "-p",
    "--project-name",
    "-f",
    "--file",
    "--profile",
    "--env-file",
    "--project-directory",
  ]);

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg.startsWith("-")) return arg;

    if (optionsWithValue.has(arg)) {
      index += 1;
      continue;
    }

    if (arg.startsWith("--project-name=") ||
        arg.startsWith("--file=") ||
        arg.startsWith("--profile=") ||
        arg.startsWith("--env-file=") ||
        arg.startsWith("--project-directory=")) {
      continue;
    }
  }

  return null;
}

// STACK_SERVICES (comma separated) narrows the stack, e.g. staging runs without the shared-host Kafka broker and the
// queue workers so it cannot compete with production for the same jobs.
function buildServiceList(healthMonitorEnabled) {
  const explicit = String(process.env.STACK_SERVICES || "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  if (explicit.length) return explicit;
  return healthMonitorEnabled
    ? ["health-monitor-service", ...BASE_SERVICES]
    : [...BASE_SERVICES];
}

function injectComposeFiles(args, healthMonitorEnabled) {
  const hasExplicitComposeFile = args.some(
    (arg) =>
      arg === "-f" ||
      arg === "--file" ||
      arg.startsWith("--file="),
  );

  if (hasExplicitComposeFile) return [...args];

  // COMPOSE_ENV_SUFFIX layers an environment-specific override on top of the base files
  // (COMPOSE_ENV_SUFFIX=staging -> docker-compose.staging.override.yml). That is how staging gets its own container
  // names, network, host ports and prebuilt GHCR images so it never collides with the production stack on this host.
  const envSuffix = String(process.env.COMPOSE_ENV_SUFFIX || "").trim();
  const addOverride = (file) => {
    if (envSuffix && fs.existsSync(path.join(ROOT_DIR, file))) files.push("-f", file);
  };

  const files = ["-f", BASE_COMPOSE_FILE];
  addOverride(`docker-compose.${envSuffix}.override.yml`);
  if (healthMonitorEnabled) {
    files.push("-f", HEALTH_MONITOR_COMPOSE_FILE);
    addOverride(`docker-compose.${envSuffix}.health-monitor.override.yml`);
  }
  return [...files, ...args];
}

const envFile = parseDotEnv(ENV_PATH);
const healthMonitorEnabled = isEnabled(envFile.HEALTH_MONITOR, true);
const rawArgs = process.argv.slice(2);
const composeCommand = findComposeCommand(rawArgs);
const serviceScopedCommands = new Set(["build", "pull", "up", "start", "restart", "stop", "rm"]);

const finalArgs = injectComposeFiles(rawArgs, healthMonitorEnabled);
// BUILD_SEQUENTIAL=1 (the production deploy): one image at a time instead of all in parallel.
const sequential = composeCommand === "build" && process.env.BUILD_SEQUENTIAL === "1";
if (composeCommand && serviceScopedCommands.has(composeCommand) && !sequential) {
  finalArgs.push(...buildServiceList(healthMonitorEnabled));
}

console.log(
  `[compose-stack] env=${process.env.COMPOSE_ENV_SUFFIX || "production"} HEALTH_MONITOR=${healthMonitorEnabled ? "true" : "false"}${composeCommand && serviceScopedCommands.has(composeCommand) ? ` | services=${buildServiceList(healthMonitorEnabled).join(",")}` : ""}`,
);

if (sequential) {
  buildSequentially({ services: buildServiceList(healthMonitorEnabled), composeArgs: finalArgs, cwd: ROOT_DIR })
    .then((status) => process.exit(status))
    .catch((error) => {
      console.error("[compose-stack] sequential build failed", error);
      process.exit(1);
    });
  return;
}

const result = spawnSync("docker", ["compose", ...finalArgs], {
  cwd: ROOT_DIR,
  stdio: "inherit",
  shell: process.platform === "win32",
});

if (result.error) {
  console.error("[compose-stack] failed to execute docker compose", result.error);
  process.exit(1);
}

process.exit(result.status == null ? 1 : result.status);

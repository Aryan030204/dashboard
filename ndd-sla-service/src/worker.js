require("dotenv").config();

const os = require("os");
const { getConfig, validateIntegrationConfig } = require("./config");
const { createPool } = require("./db/pool");
const { buildRepo } = require("./services/repo");
const { buildCredentials } = require("./services/credentials");
const { buildGmailClient, buildRefreshTokenProvider } = require("./integrations/gmailClient");
const { buildEasycomClient } = require("./integrations/easycomClient");
const { buildPipeline } = require("./services/pipeline");
const { createShutdown, runLoop, idleUntilStopped, listenForStop } = require("./workerLoop");
const { removeStaleFiles, AUTO_TMP } = require("./lib/staleFiles");
const { createLogger } = require("./logger");

const log = createLogger("worker");

async function main() {
  const config = getConfig();
  let pipeline = null;

  // Before anything else: as PID 1 the process ignores a signal it has no handler for, and Docker then waits the whole
  // grace period before killing it.
  const shutdown = createShutdown({
    drainMs: config.worker.shutdownDrainMs,
    hardMs: config.worker.shutdownHardMs,
    onDeadline: async () => {
      log.warn("the current run did not reach a checkpoint in time, releasing it and exiting");
      await Promise.race([
        pipeline ? pipeline.releaseCurrent().catch((err) => log.error("releasing the run failed", { error: err })) : null,
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
      process.exit(0);
    },
  });
  listenForStop(process, shutdown, log);

  // Manual-upload-only deployments: nothing to do, and no Gmail/EasyCom configuration is required.
  if (!config.autoEnabled) {
    log.warn("NDD_SLA_AUTO_ENABLED=false: automatic ingestion is off. This worker stays idle; reports come from manual upload.");
    await idleUntilStopped(shutdown);
    shutdown.done();
    process.exit(0);
  }

  // Production values this repo cannot know. Refuse to start rather than run a pipeline that cannot succeed.
  const missing = validateIntegrationConfig(config);
  if (missing.length) {
    log.error("missing required configuration, refusing to start", { missing });
    process.exit(1);
  }

  const pool = createPool(config);
  const repo = buildRepo(pool, { logger: log.child("repo") });
  const credentials = buildCredentials(pool, { aesKey: config.passwordAesKey });
  const gmail = buildGmailClient({
    getAccessToken: buildRefreshTokenProvider({
      getRefreshToken: () => credentials.getToken(config.brandKey, "GMAIL"),
      clientId: config.gmail.clientId,
      clientSecret: config.gmail.clientSecret,
    }),
    logger: log.child("gmail"),
  });
  const easycom = buildEasycomClient({
    config: config.easycom,
    getToken: () => credentials.getToken(config.brandKey, "EASYCOM"),
    logger: log.child("easycom"),
    signal: shutdown.signal,
  });
  const workerId = `${os.hostname()}:${process.pid}`;
  pipeline = buildPipeline({ config, repo, gmail, easycom, logger: log.child("pipeline"), workerId, shutdown });

  process.on("unhandledRejection", (reason) => log.error("unhandled promise rejection", { error: reason }));
  process.on("uncaughtException", (err) => {
    log.error("uncaught exception, exiting", { error: err });
    process.exit(1);
  });

  await repo.checkSchema();
  await removeStaleFiles(config.tmpDir, AUTO_TMP, config.worker.lockStaleMs, { log });
  log.info(`started as ${workerId}`, { brand: config.brandKey, pollMs: config.pollMs });

  await runLoop({ pipeline, pollMs: config.pollMs, shutdown, log });
  await pool.end();
  shutdown.done();
  log.info("stopped");
  process.exit(0);
}

main().catch((err) => {
  log.error("fatal, the worker could not start", { error: err });
  process.exit(1);
});

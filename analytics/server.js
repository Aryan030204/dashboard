require('dotenv').config();

// ── Startup banner (prints BEFORE logger can silence console) ──
const _realLog = process.stdout.write.bind(process.stdout);
_realLog(`\n========================================\n`);
_realLog(`  ANALYTICS SERVICE — NEW CODE v2026-02-14\n`);
_realLog(`  Started at: ${new Date().toISOString()}\n`);
_realLog(`  NODE_ENV:   ${process.env.NODE_ENV || '(not set)'}\n`);
_realLog(`========================================\n\n`);

const { init, sequelize } = require('./app');
const { closeAll: closeBrandConnections } = require('./shared/db/brandConnectionManager');
const logger = require('./shared/utils/logger');
const { captureError } = require('./observability');
const { closeChangelogPool } = require('./modules/shopify/changelogRepository');

let server = null;

async function gracefulShutdown(signal) {
  logger.info(`[${signal}] Graceful shutdown initiated...`);

    // Stop accepting new connections
  if (server) {
    server.close(() => {
      logger.info('[shutdown] HTTP server closed.');
    });
  }

  try {
    // Close all brand database connection pools
    await closeBrandConnections();
    await closeChangelogPool();

    // Close main database connection pool
    await sequelize.close();
    logger.info('[shutdown] Main database connection closed.');

    logger.info('[shutdown] Graceful shutdown complete.');
    
    // Small delay to ensure logs are flushed to stdout before exit
    await new Promise(resolve => setTimeout(resolve, 500));
    process.exit(0);
  } catch (e) {
    captureError(e, null, { type: 'shutdown' });
    logger.error('[shutdown] Error during graceful shutdown:', e.message);
    await new Promise(resolve => setTimeout(resolve, 500));
    process.exit(1);
  }
}

// Register shutdown handlers
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));

// Handle uncaught errors gracefully
process.on('uncaughtException', (err) => {
  captureError(err, null, { type: 'uncaughtException' });
  logger.error('[uncaughtException]', err);
  gracefulShutdown('uncaughtException');
});

process.on('unhandledRejection', (reason, promise) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  captureError(err, null, { type: 'unhandledRejection' });
  logger.error('[unhandledRejection] at:', promise, 'reason:', reason);
  // Don't exit on unhandled rejection, just log it
});

init()
  .then((httpServer) => {
    server = httpServer;
  })
  .catch((e) => {
    captureError(e, null, { type: 'startup' });
    logger.error('Startup failure', e);
    process.exit(1);
  });

const { SHOPIFY_TOPIC, validEnvelope, keyFor } = require("../../events-service/contracts/shopify-change-v1");
const { ShopifyError } = require("./shopifyClient");
const { Conflict } = require("./repo");

function retryDelay(settings, error, tries) {
  const cap = Math.min(settings.retryCapMs, settings.retryBaseMs * 2 ** Math.min(tries, 16));
  return Math.max(error.delayMs || 0, Math.floor(Math.random() * cap));
}

function createBatchHandler({ consumer, processor, repo, settings, record, stopping }) {
  return async function eachBatch({ batch, heartbeat, isRunning, isStale, pause, resolveOffset }) {
    const current = () => isRunning() && !isStale() && !stopping();
    for (const message of batch.messages) {
      if (!current()) return;
      const age = Math.max(0, Date.now() - Number(message.timestamp)) / 1000;
      record("kafka", { partition: batch.partition, lag: Number(BigInt(batch.highWatermark) - BigInt(message.offset)), age });
      let event;
      try { event = JSON.parse(message.value?.toString()); } catch { event = null; }
      const coords = { partition: batch.partition, offset: message.offset };
      let heartbeatError;
      const heartbeats = setInterval(() => {
        heartbeat().catch((error) => { heartbeatError = error; });
      }, 2500);
      try {
        if (batch.topic !== SHOPIFY_TOPIC || !validEnvelope(event) || keyFor(event) !== message.key?.toString()) {
          await repo.saveFailure({ tenant_id: "0".repeat(24), shop_domain: "",
            delivery_id: [batch.topic, batch.partition, message.offset].join(":"), received_at: new Date().toISOString() },
          coords, 1, "invalid_envelope", true);
          record("invalid_envelope", coords);
        } else {
          await processor.process(event, coords, { maxAttempts: settings.attempts, isCurrent: () => current() && !heartbeatError });
        }
        if (heartbeatError || !current()) return;
        await consumer.commitOffsets([{ topic: batch.topic, partition: batch.partition, offset: (BigInt(message.offset) + 1n).toString() }]);
        resolveOffset(message.offset);
        record("kafka", { partition: batch.partition, lag: Number(BigInt(batch.highWatermark) - BigInt(message.offset) - 1n), age: 0 });
        await heartbeat();
      } catch (error) {
        if (!current() || heartbeatError) return;
        record("worker_retry", { partition: batch.partition, offset: message.offset, code: error instanceof ShopifyError || error instanceof Conflict ? error.code : "database_or_offset" });
        const wait = retryDelay(settings, error, error.attempts || 1);
        const budget = settings.retryWaitMs || 90000;
        if (error instanceof ShopifyError && wait > budget / Math.max(1, settings.attempts - 1) && event) {
          await repo.saveFailure(event, coords, error.attempts, "retry_budget_exhausted", true);
          record("parked", coords);
        }
        // Seek to the failed record before resuming. This also invalidates the remainder of the batch.
        const resume = pause();
        setTimeout(() => { if (!stopping()) resume(); }, Math.min(wait, budget)).unref();
        consumer.seek({ topic: batch.topic, partition: batch.partition, offset: message.offset });
        return;
      } finally { clearInterval(heartbeats); }
    }
  };
}
module.exports = { createBatchHandler, retryDelay };

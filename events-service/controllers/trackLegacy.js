// Legacy /track handler (Mongo): the CI pixel (event_type + idempotency_key) and any event name outside the
// pixel list. Requires an idempotency_key, skips duplicates, and saves the payload as a Session.
// The Shopify web-pixel events (the Kafka ones) are sent to POST /custom-events, not here.
const { isKafkaEvent } = require("../services/intent/topicRouting");

function createLegacyTrack({ Session, logger }) {
  return async function legacyTrack(req, res) {
    try {
      const sessionData = req.body;

      // A pixel event posted to the old URL has no idempotency_key: say where it belongs, and leave a trace so
      // leftover traffic from a pixel that was not updated can be seen in the logs.
      if (!sessionData?.idempotency_key && isKafkaEvent(sessionData?.event_name)) {
        logger.warn(
          `[track] pixel event sent to /track, it belongs on /custom-events event_name=${sessionData.event_name} event_id=${sessionData.event_id ?? null}`,
        );
        return res.status(400).json({ error: "pixel events are sent to /custom-events" });
      }

      if (!sessionData?.idempotency_key) {
        return res.status(400).json({ error: "idempotency_key is required" });
      }

      const existingSession = await Session.findOne({
        idempotency_key: sessionData.idempotency_key,
      });
      if (existingSession) {
        return res
          .status(200)
          .json({ message: "Event already processed", session: existingSession });
      }

      const session = new Session(sessionData);
      await session.save();

      return res.status(201).json({ message: "Session tracked successfully" });
    } catch (err) {
      // A unique index refused the event: the same idempotency_key arrived twice at once, or a session sent a second
      // checkout_initiated / buy_now (one per session is kept, index unique_session_id_for_checkout_events). Either way
      // the event is already stored, so it is a duplicate, not a failure.
      if (err?.code === 11000) {
        const index = String(err.message || "").match(/index: (S+)/)?.[1] || "unknown";
        logger.info(`[track] duplicate event skipped index=${index} event_type=${req.body?.event_type ?? null}`);
        return res.status(200).json({ message: "Event already processed" });
      }
      // The payload is missing a required field (e.g. session_id): the sender has to fix it, so 400, logged in one line.
      if (err?.name === "ValidationError") {
        const fields = Object.keys(err.errors || {}).join(",");
        logger.warn(`[track] invalid event missing_or_invalid=${fields} event_type=${req.body?.event_type ?? null} shop=${req.body?.shop_name ?? null}`);
        return res.status(400).json({ error: `invalid event: ${fields || "validation failed"}` });
      }
      logger.error("Error tracking session:", err);
      return res.status(500).json({ error: "Failed to track alert" });
    }
  };
}

module.exports = { createLegacyTrack };

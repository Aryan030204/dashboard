const { normalizeIntentBody, classifyClick } = require("../services/intent/normalize");
const { toStoreLocalOccurredAt } = require("../services/intent/timezone");
const { normalizeOccurredAt } = require("../services/intent/timestampPolicy");
const { resolveProductId } = require("../services/intent/productResolution");
const {
  buildEventMessage,
  buildClickMessage,
  validateMessage,
  serializeMessage,
  messageBytes,
} = require("../services/intent/messageContract");
const { TOPICS, isKafkaEvent, topicForEvent, messageKey } = require("../services/intent/topicRouting");

const MAX_MESSAGE_BYTES = 256 * 1024;
const MAX_ID_LENGTH = 100;

function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

// Only payloads whose event_name is on the Kafka list (topicRouting.KAFKA_EVENTS) take
// the Kafka path; the middleware calls next() for everything else. POST /custom-events
// answers those with a 400 (createRejectUnsupportedEvent below). The CI pixel (it sends
// event_type, not event_name) and event names such as checkout_initiated, buy_now and
// add_to_cart belong to the legacy POST /track and Mongo.
function isIntentEvent(body) {
  return isKafkaEvent(body?.event_name);
}

// The brand of an intent event: the body's brand_id when the pixel sends one, otherwise the X-Brand header (the
// Click Signal V2 pixel sends the brand only in that header). A brand_id in the body always wins, and either way the
// value must be on the brand allow-list, so the header cannot be used to reach an unlisted brand.
function resolveBrand(req, body) {
  if (typeof body.brand_id === "string" && body.brand_id.trim() !== "") return body.brand_id;
  const header = typeof req.get === "function" ? req.get("x-brand") : req.headers?.["x-brand"];
  return typeof header === "string" && header.trim() !== "" ? header.trim() : null;
}

// Builds the normalized contract message (schema_version 1). Pure: no I/O.
function buildIntentMessage(body, brand, brandTimezone, now = new Date()) {
  const { kind, e, when, actorId } = normalizeIntentBody(body);
  // when = the client's clock. The time sessions are built with never runs ahead of the time we received the event by
  // more than the tolerance; the client's own value is kept (client_occurred_at) and the receipt time is stamped.
  const { effective } = normalizeOccurredAt(when, now);
  const common = {
    brand_id: brand,
    event_id: e.event_id, // preserved exactly as the pixel sent it
    event_name: e.event_name,
    actor_id: actorId,
    client_id: e.client_id || null,
    visitor_id: e.visitor_id || null,
    session_id: null,
    occurred_at: toStoreLocalOccurredAt(effective, brandTimezone),
    received_at: toStoreLocalOccurredAt(now, brandTimezone),
    client_occurred_at: toStoreLocalOccurredAt(when, brandTimezone),
    url: e.url || null,
    referrer: e.referrer || null,
    user_agent: e.user_agent || null,
    session_start: null,
    session_end: null,
    session_time_spent: null,
  };

  if (kind === "click") {
    return buildClickMessage({
      ...common,
      click: e.data.click,
      signals: e.data.signals,
      click_bucket: classifyClick(e.data.signals),
      raw: e,
    });
  }

  let raw = e.data ?? null;
  if (topicForEvent(e.event_name) === TOPICS.ATC) {
    raw = { ...(e.data || {}), product_id: resolveProductId(brand, null, e) };
  }
  return buildEventMessage({ ...common, raw });
}

// Express middleware for POST /custom-events. Handles intent events and calls next() for
// everything else. `tag` is the prefix of its log lines ("[custom-events] kafka ack ...").
function createIntentTrack({ publisher, brandAllowlist, logger, tag = "custom-events" }) {
  async function handle(req, res) {
    const body = req.body || {};
    const brand = resolveBrand(req, body);
    const ctx = { event_id: body.event_id ?? null, brand, event_name: body.event_name };

    if (!brandAllowlist) {
      logger.error(`[${tag}] intent ingestion is not configured (brand allow-list invalid)`);
      return res.status(503).json({ error: "Failed to queue event" });
    }
    if (!brand || !brandAllowlist.isKnownBrand(brand)) {
      return res.status(400).json({ error: "unknown or inactive brand_id" });
    }

    let message;
    try {
      message = buildIntentMessage(body, brand, brandAllowlist.getBrand(brand)?.store_timezone_iana ?? null);
      const problems = validateMessage(message);
      if (problems.length) throw httpError(400, problems.join("; "));
      const longIds = ["actor_id", "client_id"].filter(
        (f) => typeof message[f] === "string" && message[f].length > MAX_ID_LENGTH,
      );
      if (longIds.length) throw httpError(400, `${longIds.join(", ")} longer than ${MAX_ID_LENGTH} characters`);
      if (messageBytes(message) > MAX_MESSAGE_BYTES) throw httpError(413, "Event payload too large");
    } catch (err) {
      if (err?.status === 413) return res.status(413).json({ error: "Event payload too large" });
      if (err?.status === 400) {
        logger.warn(
          `[${tag}] rejected intent event event_id=${ctx.event_id} brand=${brand} event_name=${ctx.event_name}: ${err.message}`,
        );
        return res.status(400).json({ error: "invalid event payload" });
      }
      throw err;
    }

    if (message.occurred_at !== message.client_occurred_at) {
      logger.warn(
        `[${tag}] future client timestamp normalized event_id=${message.event_id} brand=${brand} event_name=${message.event_name} ` +
          `client=${message.client_occurred_at} received=${message.received_at}`,
      );
    }

    const topic = topicForEvent(message.event_name);
    try {
      const ack = await publisher.publish({
        topic,
        key: messageKey(message),
        value: serializeMessage(message),
      });
      logger.info(
        `[${tag}] kafka ack event_id=${message.event_id} brand=${brand} event_name=${message.event_name} ` +
          `topic=${topic} partition=${ack.partition} offset=${ack.offset}`,
      );
      return res.status(202).json({ message: "Event accepted", event_id: message.event_id });
    } catch (err) {
      logger.error(
        `[${tag}] kafka publish failed event_id=${message.event_id} brand=${brand} event_name=${message.event_name} ` +
          `topic=${topic} category=${err?.category || "unknown"}: ${err?.message}`,
      );
      return res.status(503).json({ error: "Failed to queue event" });
    }
  }

  return function intentTrack(req, res, next) {
    if (!isIntentEvent(req.body)) return next();
    handle(req, res).catch((err) => {
      logger.error(`[${tag}] unexpected intent error:`, err);
      if (!res.headersSent) res.status(500).json({ error: "Failed to track alert" });
    });
  };
}

// The end of the /custom-events chain: a payload that is not one of the pixel events (a legacy CI / RS event, an
// unknown event_name) is refused. It is never saved to Mongo here; legacy events are sent to POST /track.
function createRejectUnsupportedEvent({ logger }) {
  return function rejectUnsupportedEvent(req, res) {
    logger.warn(
      `[custom-events] unsupported payload event_name=${req.body?.event_name ?? null} event_type=${req.body?.event_type ?? null}`,
    );
    return res.status(400).json({ error: "unsupported event_name" });
  };
}

module.exports = { createIntentTrack, createRejectUnsupportedEvent, buildIntentMessage, isIntentEvent };

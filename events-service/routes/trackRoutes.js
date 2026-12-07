const { createIntentTrack, createRejectUnsupportedEvent } = require("../controllers/trackIntent");
const { createLegacyTrack } = require("../controllers/trackLegacy");

// The two public event endpoints (no login; the gateway rate-limits them):
//
//   POST /custom-events  the Shopify web-pixel intent events (page_viewed, product_viewed, collection_viewed,
//                        product_added_to_cart, product_removed_from_cart, checkout_started, checkout_completed, click,
//                        scroll_depth). Validated, normalised and published to Kafka (intent.*). Anything else is 400.
//   POST /track          the legacy CI / RS pixel events (event_type + idempotency_key), saved to MongoDB. A pixel event
//                        sent here by mistake is answered with a clear 400 (see controllers/trackLegacy.js).
function mountTrackRoutes(app, { publisher, brandAllowlist, Session, logger }) {
  app.post(
    "/custom-events",
    createIntentTrack({ publisher, brandAllowlist, logger, tag: "custom-events" }),
    createRejectUnsupportedEvent({ logger }),
  );
  app.post("/track", createLegacyTrack({ Session, logger }));
}

module.exports = { mountTrackRoutes };

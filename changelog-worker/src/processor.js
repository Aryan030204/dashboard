const { readProduct } = require("./products");
const { listThemes, readTheme } = require("./themes");
const { ShopifyError } = require("./shopifyClient");
const { Conflict, sqlTime } = require("./repo");

// Errors caused by the data itself: retrying forever would only block the partition.
const dataErrorCodes = new Set(["ER_DATA_TOO_LONG", "ER_TRUNCATED_WRONG_VALUE", "ER_WARN_DATA_OUT_OF_RANGE",
  "ER_INVALID_JSON_TEXT", "ER_CHECK_CONSTRAINT_VIOLATED", "ER_NET_PACKET_TOO_LARGE", "ER_BAD_NULL_ERROR"]);
const isDataError = (error) => error instanceof TypeError || error instanceof RangeError ||
  error instanceof SyntaxError || dataErrorCodes.has(error?.code);

function createProcessor(repo, shopify, record = () => {}) {
  const api = (shop, background = false) => (operation, query, variables) => shopify.graphql(shop, operation, query, variables, background);

  function write(type, id, old, fetched, kind) {
    return { type, id, expected: old?.revision ?? null, state: fetched?.state ?? null, version: fetched?.version ?? null, kind };
  }

  async function themeRoles(shop, themeState, graphql, options = {}) {
    const observed = await listThemes(graphql);
    const oldMain = themeState?.main_theme_id ?? null;
    const moved = oldMain !== observed.mainId;
    const ids = options.all ? observed.themes.map((theme) => theme.id) :
      [...new Set([options.eventId, oldMain, observed.mainId].filter(Boolean))];
    const writes = [];
    for (const id of ids) {
      const old = await repo.snapshot(shop, "theme", id);
      const current = observed.themes.find((theme) => theme.id === id);
      if (!current && !(options.delete && id === options.eventId)) {
        if (id === oldMain && moved) {
          if (old && !old.deleted_at) writes.push(write("theme", id, old, null));
        }
        continue;
      }
      if (current && old?.state_json?.manifest) current.state.manifest = old.state_json.manifest;
      const transition = write("theme", id, old, current, moved && id === observed.mainId ? "published" : undefined);
      transition.authoritativeRole = moved && [oldMain, observed.mainId].includes(id);
      if (transition.authoritativeRole && oldMain === id && observed.mainId) transition.silent = true;
      if (moved && id === observed.mainId) {
        transition.related = { previous_main: oldMain, main: id,
          former_main_role: observed.themes.find((theme) => theme.id === oldMain)?.state.role ?? null };
        transition.force = true;
      }
      writes.push(transition);
    }
    return { writes, theme: { revision: themeState?.revision ?? null, mainId: observed.mainId, bump: moved, schedule: moved } };
  }

  async function prepare(event, background) {
    const graphql = api(event, background);
    const type = event.resource_type;
    const id = event.resource_id;
    const old = await repo.snapshot(event, type, id);
    const deleting = event.topic.endsWith("/delete");
    const kind = event.topic.endsWith("/create") && !old ? "created" : undefined;
    if (type === "product") {
      if (old?.deleted_at) return { writes: [] };
      if (deleting && !old) return { writes: [] };
      if (deleting && event.source_at_kind === "triggered_at" && sqlTime(event.source_at) > (old.source_updated_at || "")) {
        return { writes: [{ ...write(type, id, old), version: event.source_at }] };
      }
      const current = await readProduct(graphql, id);
      if (deleting) return { writes: current ? [] : [write(type, id, old)] };
      if (!current) throw new ShopifyError("product_not_observable", true);
      return { writes: [write(type, id, old, current, kind)] };
    }

    const themeState = await repo.job(event, "theme_manifest");
    if (event.topic === "themes/publish" || (deleting && themeState?.main_theme_id === id)) {
      return themeRoles(event, themeState, graphql, { eventId: id, delete: deleting });
    }
    if (old?.deleted_at || (deleting && !old)) return { writes: [] };
    const themeFence = { revision: themeState?.revision ?? null, mainId: themeState?.main_theme_id ?? null };
    if (deleting && event.source_at_kind === "triggered_at" && sqlTime(event.source_at) > (old.source_updated_at || "")) {
      return { writes: [{ ...write(type, id, old), version: event.source_at }], theme: themeFence };
    }
    const current = await readTheme(graphql, id);
    if (deleting) return { writes: current ? [] : [write(type, id, old)], theme: themeFence };
    if (!current) throw new ShopifyError("theme_not_observable", true);
    if ((current.state.role === "MAIN") !== (themeState?.main_theme_id === id)) {
      return themeRoles(event, themeState, graphql, { eventId: id });
    }
    if (old?.state_json?.manifest) current.state.manifest = old.state_json.manifest;
    return { writes: [write(type, id, old, current, kind)], theme: themeFence };
  }

  async function process(event, coords, options = {}) {
    let tries = options.attempts ?? 0;
    if (!options.queued) {
      const admitted = await repo.admission(event, coords);
      if (admitted.done) {
        record(admitted.status === "parked" ? "parked" : "noop", event, 1);
        return;
      }
      tries = Number(admitted.attempts || 0);
    }
    try {
      await shopify.authorize(event, event.topic.endsWith("/delete"));
      const plan = await prepare(event, Boolean(options.queued));
      if (options.isCurrent && !options.isCurrent()) throw new Conflict();
      const result = await repo.commit(event, { ...plan, event, coords, source: "webhook",
        sourceAt: event.source_at, catchup: options.catchup, replay: options.queued,
        silent: Boolean(options.baselineStarted && sqlTime(event.source_at || event.received_at) < options.baselineStarted) });
      record(result.changes ? "diff" : "noop", event, result.changes || 1);
    } catch (error) {
      const shopifyError = error instanceof ShopifyError;
      if (!shopifyError && !isDataError(error)) throw error;
      tries++;
      const terminal = (shopifyError && !error.retryable) || tries >= options.maxAttempts;
      if (!shopifyError) console.warn("Changelog delivery processing error", { delivery: event.delivery_id, name: error.name, code: error.code });
      await repo.saveFailure(event, coords, tries, shopifyError ? error.code : "processing_error", terminal);
      if (terminal) { record("parked", event, 1); return; }
      error.attempts = tries;
      throw error;
    }
  }

  return { process, themeRoles, write, api };
}
module.exports = { createProcessor };

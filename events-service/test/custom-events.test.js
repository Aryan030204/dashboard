const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

const { mountTrackRoutes } = require('../routes/trackRoutes');
const { createBrandAllowlist } = require('../services/intent/brandAllowlist');
const { TOPICS, KAFKA_EVENTS } = require('../services/intent/topicRouting');

// The real wiring of app.js (routes/trackRoutes.js) with a fake Kafka publisher and a fake Mongo Session.
const ALLOW = createBrandAllowlist({
  INTENT_BRANDS_ALLOWLIST: 'bbb_shop,pts_shop',
  INTENT_BRAND_TIMEZONES: 'bbb_shop=Asia/Kolkata,pts_shop=Asia/Kolkata',
});

function recordingLogger() {
  const lines = { info: [], warn: [], error: [] };
  return { lines, info: (...a) => lines.info.push(a.join(' ')), warn: (...a) => lines.warn.push(a.join(' ')), error: (...a) => lines.error.push(a.join(' ')) };
}

async function start({ publish } = {}) {
  const sent = [];
  const saved = [];
  const logger = recordingLogger();
  class Session {
    constructor(doc) { this.doc = doc; }
    async save() { saved.push(this.doc); }
    static async findOne() { return null; }
  }
  const publisher = { publish: publish || (async (m) => (sent.push(m), { partition: 0, offset: '1' })) };
  const app = express();
  app.use(express.json());
  mountTrackRoutes(app, { publisher, brandAllowlist: ALLOW, Session, logger });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    sent, saved, logger,
    post: async (path, body, headers = {}) => {
      const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
      const text = await res.text();
      return { status: res.status, json: text ? JSON.parse(text) : null };
    },
    close: () => new Promise((done) => (server.closeAllConnections?.(), server.close(done))),
  };
}

const pixel = (o = {}) => ({
  brand_id: 'bbb_shop',
  event_id: 'sh-1',
  event_name: 'page_viewed',
  occurred_at: '2026-10-05T05:00:00.000Z',
  client_id: 'cid-1',
  visitor_id: null,
  actor_id: 'actor_1',
  url: 'https://blabliblulife.com/',
  referrer: null,
  user_agent: 'UA',
  session_id: null,
  data: {},
  ...o,
});
const click = () => pixel({
  event_name: 'click',
  data: {
    click: { x: 1, y: 2, tag_name: 'BUTTON', element_id: 'add', element_name: null, element_type: null, element_value: null, href: null },
    signals: { url_changed: false, cart_changed: true, ui_changed: false, meaningful_scroll: false },
  },
});
const legacy = (o = {}) => ({ event_id: 'e1', idempotency_key: 'idem-1', event_type: 'checkout_initiated', shop_name: 'bbb', session_id: 's', data: {}, ...o });

const EXPECTED_TOPIC = {
  checkout_started: TOPICS.CHECKOUT,
  checkout_completed: TOPICS.CHECKOUT,
  product_added_to_cart: TOPICS.ATC,
  click: TOPICS.CLICK,
  page_viewed: TOPICS.OTHER,
  product_viewed: TOPICS.OTHER,
  collection_viewed: TOPICS.OTHER,
  product_removed_from_cart: TOPICS.OTHER,
  scroll_depth: TOPICS.OTHER,
};

test('every pixel event posted to /custom-events is accepted and published to its Kafka topic', async () => {
  assert.deepEqual(Object.keys(EXPECTED_TOPIC).sort(), [...KAFKA_EVENTS].sort());
  const s = await start();
  try {
    for (const name of KAFKA_EVENTS) {
      const body = name === 'click' ? click() : pixel({ event_name: name, event_id: `id-${name}`, data: name === 'scroll_depth' ? { depth: 50 } : {} });
      const r = await s.post('/custom-events', name === 'click' ? { ...body, event_id: `id-${name}` } : body);
      assert.equal(r.status, 202, name);
      assert.equal(r.json.event_id, `id-${name}`);
    }
    assert.equal(s.sent.length, KAFKA_EVENTS.size);
    for (const message of s.sent) assert.equal(message.topic, EXPECTED_TOPIC[JSON.parse(message.value).event_name]);
    assert.equal(s.saved.length, 0, 'Mongo is never touched by /custom-events');
    assert.ok(s.logger.lines.info.every((line) => !line.startsWith('[track]')), 'logs use the [custom-events] tag');
    assert.ok(s.logger.lines.info.some((line) => line.startsWith('[custom-events] kafka ack')));
  } finally { await s.close(); }
});

test('/custom-events keeps the brand rules: the X-Brand header, the allow-list, and 503 when Kafka is down', async () => {
  const s = await start();
  try {
    const noBrand = pixel(); delete noBrand.brand_id;
    assert.equal((await s.post('/custom-events', noBrand, { 'X-Brand': 'pts_shop' })).status, 202);
    assert.equal(JSON.parse(s.sent[0].value).brand_id, 'pts_shop');
    assert.equal((await s.post('/custom-events', noBrand)).status, 400);
    assert.equal((await s.post('/custom-events', pixel({ brand_id: 'other_shop' }))).status, 400);
    assert.equal((await s.post('/custom-events', pixel({ event_id: '' }))).status, 400);
    assert.equal(s.sent.length, 1);
  } finally { await s.close(); }
  const down = await start({ publish: async () => { throw Object.assign(new Error('down'), { category: 'unavailable' }); } });
  try {
    assert.equal((await down.post('/custom-events', pixel())).status, 503);
  } finally { await down.close(); }
});

test('/custom-events refuses what is not a pixel event, and never saves it to Mongo', async () => {
  const s = await start();
  try {
    for (const body of [legacy(), pixel({ event_name: 'checkout_initiated' }), pixel({ event_name: 'add_to_cart' }), { orderId: 'ord-1' }, {}]) {
      const r = await s.post('/custom-events', body);
      assert.equal(r.status, 400, JSON.stringify(body).slice(0, 60));
      assert.deepEqual(r.json, { error: 'unsupported event_name' });
    }
    assert.equal(s.sent.length, 0);
    assert.equal(s.saved.length, 0);
    assert.equal(s.logger.lines.warn.length, 5);
  } finally { await s.close(); }
});

test('/track keeps taking the legacy events: saved to Mongo, nothing published', async () => {
  const s = await start();
  try {
    const r = await s.post('/track', legacy());
    assert.equal(r.status, 201);
    assert.equal(s.saved.length, 1);
    // an event name outside the pixel list is still legacy
    assert.equal((await s.post('/track', legacy({ idempotency_key: 'idem-2', event_name: 'checkout_initiated', event_type: 'checkout_initiated' }))).status, 201);
    assert.equal((await s.post('/track', { event_type: 'x' })).status, 400);
    assert.equal(s.sent.length, 0);
  } finally { await s.close(); }
});

test('a pixel event sent to /track is refused with a clear message and a warning, and goes nowhere', async () => {
  const s = await start();
  try {
    for (const name of KAFKA_EVENTS) {
      const r = await s.post('/track', pixel({ event_name: name }));
      assert.equal(r.status, 400, name);
      assert.deepEqual(r.json, { error: 'pixel events are sent to /custom-events' });
    }
    assert.equal(s.sent.length, 0, 'nothing reaches Kafka from /track any more');
    assert.equal(s.saved.length, 0);
    assert.equal(s.logger.lines.warn.length, KAFKA_EVENTS.size);
    assert.match(s.logger.lines.warn[0], /^\[track\] pixel event sent to \/track/);
  } finally { await s.close(); }
});

test('a legacy event that happens to carry a pixel-style event_name is still legacy when it has an idempotency_key', async () => {
  const s = await start();
  try {
    const r = await s.post('/track', legacy({ event_name: 'page_viewed', event_type: 'page_viewed' }));
    assert.equal(r.status, 201);
    assert.equal(s.saved.length, 1);
  } finally { await s.close(); }
});

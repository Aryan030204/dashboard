// Shutdown, crash recovery, retry limits, report sequencing, query reduction and temporary file cleanup.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");
const { testConfig, fakeRepo, fakeGmail, fakeEasycom } = require("./helpers/fakes");
const { buildPipeline } = require("../src/services/pipeline");
const { buildEasycomClient } = require("../src/integrations/easycomClient");
const { createShutdown, runLoop, idleUntilStopped, listenForStop } = require("../src/workerLoop");
const { removeStaleFiles, AUTO_TMP, UPLOAD_TMP } = require("../src/lib/staleFiles");
const { buildRepo } = require("../src/services/repo");
const { wallToEpochMs } = require("../src/lib/wall");

const TZ = "Asia/Kolkata";
const at = (wall) => wallToEpochMs(wall, TZ);
const CSV = "Reference Code,Client Location,Order Status,Courier Name,Order Date\n"
  + "R1,AJMAL & SONS,Delivered,BlitzNDD,2026-11-18 13:00:00\nR2,AJMAL & SONS,Delivered,Delhivery,2026-11-19 10:00:00\n";
const message = { id: "m1", from: "reports@gokwik.test", subject: "Orders report", receivedMs: at("2026-11-19 15:30:00"), attachments: [{ id: "a1", filename: "o.csv", size: CSV.length }] };
const PAGE = [{ reference: "R1", pickedAtRaw: "2026-11-18 14:00:00" }];
const quiet = { warn() {}, info() {}, error() {} };

// Its own folder: pipeline.test.js compares what is in the system temp folder, and test files run in parallel.
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "hardening-"));
test.after(() => fs.rmSync(TMP_DIR, { recursive: true, force: true }));

function setup({ pages = [PAGE], shutdown = null, easycom = null } = {}) {
  const state = { t: at("2026-11-19 16:00:00") };
  const config = testConfig({ tmpDir: TMP_DIR }, { NDD_SLA_SCHEDULE_LOOKBACK_DAYS: "0" });
  const repo = fakeRepo({ now: () => state.t });
  const pipeline = buildPipeline({
    config, repo, gmail: fakeGmail({ messages: [message], csvByMessage: { m1: CSV } }), easycom: easycom || fakeEasycom({ pages }),
    now: () => state.t, workerId: "w1", shutdown,
  });
  return { state, config, repo, pipeline };
}
const stopper = (over = {}) => createShutdown({ drainMs: 20, hardMs: 5000, onDeadline: () => {}, ...over });

// ---- shutdown --------------------------------------------------------------------------------------------------------

test("SIGTERM ends an idle (manual-only) worker at once", async () => {
  const processRef = new EventEmitter();
  const shutdown = stopper();
  listenForStop(processRef, shutdown, quiet);
  const done = idleUntilStopped(shutdown);
  processRef.emit("SIGTERM");
  await done;
  shutdown.done();
});

test("SIGTERM interrupts the poll sleep instead of waiting it out", async () => {
  const processRef = new EventEmitter();
  const shutdown = stopper();
  listenForStop(processRef, shutdown, quiet);
  let ticks = 0;
  const started = Date.now();
  const loop = runLoop({ pipeline: { tick: async () => { ticks += 1; return { outcome: "idle" }; } }, pollMs: 60000, shutdown, log: quiet });
  setTimeout(() => processRef.emit("SIGTERM"), 20);
  await loop;
  shutdown.done();
  assert.equal(ticks, 1);
  assert.ok(Date.now() - started < 2000);
});

test("a run still going after the drain time is released: not failed, not counted, picked up again", async () => {
  const shutdown = stopper({ drainMs: 10 });
  const slow = {
    async *fetchShipments() {
      shutdown.request();
      yield { page: 1, items: PAGE, rawCount: 1 };
      await new Promise((resolve) => setTimeout(resolve, 40)); // the drain time passes
      yield { page: 2, items: [], rawCount: 0 };
    },
  };
  const { repo, pipeline } = setup({ shutdown, easycom: slow });
  const result = await pipeline.tick();
  shutdown.done();
  assert.equal(result.outcome, "released");
  const run = repo._runs[0];
  assert.deepEqual([run.status, run.attempts, run.error_code, run.locked_by, run.active_generation], ["EASYCOM_FETCHING", 0, null, null, 0]);
  assert.equal(repo._orders.length, 0);
  const next = setup().pipeline; // a fresh process sharing the repository
  assert.ok(next);
  assert.equal((await repo.claimNext("AJMAL", "w2")).id, run.id);
});

test("a run that finishes within the drain time completes normally", async () => {
  const shutdown = stopper({ drainMs: 5000 });
  const quick = { async *fetchShipments() { shutdown.request(); yield { page: 1, items: PAGE, rawCount: 1 }; } };
  const { pipeline, repo } = setup({ shutdown, easycom: quick });
  assert.equal((await pipeline.tick()).outcome, "completed");
  shutdown.done();
  assert.equal(repo._runs[0].status, "COMPLETED");
});

test("a cancel pending while the worker stops is honoured, never left stuck", async () => {
  const stuck = setup();
  await stuck.pipeline.scheduleRuns();
  await stuck.repo.claimNext("AJMAL", "w1");
  stuck.repo._runs[0].control = "CANCEL";
  await stuck.repo.releaseRun(stuck.repo._runs[0].id, "w1");
  assert.deepEqual([stuck.repo._runs[0].status, stuck.repo._runs[0].control, stuck.repo._runs[0].next_attempt_at], ["CANCELLED", "NONE", null]);

  const calls = [];
  const query = async (sql) => { calls.push(sql.replace(/\s+/g, " ")); return /FOR UPDATE/.test(sql) ? [[{ status: "PROCESSING" }]] : [{ affectedRows: 1 }]; };
  const conn = { query, beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {} };
  await buildRepo({ query, getConnection: async () => conn }).releaseRun(1, "w1");
  const update = calls.find((sql) => sql.startsWith("UPDATE ndd_sla_runs"));
  assert.ok(update.indexOf("status = IF(control = 'CANCEL'") < update.indexOf("control = IF(control = 'CANCEL', 'NONE'"), "control is cleared last");
});

test("the hard deadline releases a run that never reaches a checkpoint", async () => {
  let release;
  const stuck = { async *fetchShipments() { await new Promise((resolve) => { release = resolve; }); } };
  const { repo, pipeline } = setup({ easycom: stuck });
  const running = pipeline.tick();
  while (!release) await new Promise((resolve) => setTimeout(resolve, 5));
  await pipeline.releaseCurrent();
  assert.deepEqual([repo._runs[0].locked_by, repo._runs[0].attempts], [null, 0]);
  release();
  assert.equal((await running).outcome, "lock_lost");
});

// ---- crash recovery ----------------------------------------------------------------------------------------------------

test("a worker that dies is recovered a bounded number of times, then the run is terminal; ownership holds", async () => {
  const { state, repo, pipeline, config } = setup();
  await pipeline.scheduleRuns();
  const [run] = repo._runs;
  const max = config.worker.maxAttempts; // 3 in the test configuration
  for (let crash = 1; crash < max; crash += 1) {
    const claimed = await repo.claimNext("AJMAL", `dead-${crash}`);
    assert.equal(claimed.id, run.id, `crash ${crash}: still recoverable`);
    run.status = "EASYCOM_FETCHING";
    assert.equal(await repo.claimNext("AJMAL", "other"), null, "no second owner while the lock is held");
    state.t += 16 * 60000;
    assert.equal(await repo.releaseStaleLocks(15 * 60000, null, { maxAttempts: max }), 1);
    assert.deepEqual([run.attempts, run.locked_by, run.status], [crash, null, "EASYCOM_FETCHING"]);
    await assert.rejects(repo.heartbeat(run.id, `dead-${crash}`), (e) => e.code === "LOCK_LOST");
  }
  await repo.claimNext("AJMAL", "dead-last");
  run.status = "EASYCOM_FETCHING";
  state.t += 16 * 60000;
  await repo.releaseStaleLocks(15 * 60000, null, { maxAttempts: max });
  assert.deepEqual([run.status, run.error_code, run.next_attempt_at, run.attempts], ["EASYCOM_FAILED", "WORKER_CRASH_LIMIT", null, max]);
  assert.equal(await repo.claimNext("AJMAL", "w9"), null, "terminal");
});

test("a run recovered after one crash completes", async () => {
  const { state, repo, pipeline } = setup();
  await pipeline.scheduleRuns();
  await repo.claimNext("AJMAL", "dead");
  repo._runs[0].status = "EASYCOM_FAILED"; // a retry that died before its first status change
  state.t += 16 * 60000;
  assert.equal((await pipeline.tick()).outcome, "completed");
  assert.deepEqual([repo._runs[0].status, repo._runs[0].attempts], ["COMPLETED", 1]);
});

test("stale-lock SQL: counts the crash, ends the run at the limit, keeps it claimable below it", async () => {
  const calls = [];
  const rows = [{ id: 1, status: "EASYCOM_FETCHING", attempts: 1 }, { id: 2, status: "PROCESSING", attempts: 4 }];
  const query = async (sql, args) => {
    calls.push([sql.replace(/\s+/g, " ").trim(), args]);
    if (/FOR UPDATE SKIP LOCKED/.test(sql)) return [rows];
    return [{ affectedRows: 0 }];
  };
  const conn = { query, beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {} };
  const repo = buildRepo({ query, getConnection: async () => conn });
  assert.equal(await repo.releaseStaleLocks(15 * 60000, null, { maxAttempts: 5 }), 2);
  const updates = calls.filter(([sql]) => /^UPDATE ndd_sla_runs SET (attempts|status = \?)/.test(sql));
  assert.deepEqual(updates[0][1], [2, 1]);
  assert.match(updates[0][0], /next_attempt_at = UTC_TIMESTAMP\(\)/);
  assert.deepEqual(updates[1][1], ["PROCESSING_FAILED", 5, 2]);
  assert.match(updates[1][0], /WORKER_CRASH_LIMIT.*next_attempt_at = NULL/);
});

// ---- Retry-After and credential reads ------------------------------------------------------------------------------------

const ecConfig = (over = {}) => ({
  baseUrl: "https://ec.test", endpoint: "ship", auth: { mode: "bearer" }, response: { itemsPath: "items" }, fields: { reference: "r", pickedAt: "p" },
  pagination: { mode: "page", pageSize: 2, pageSizeParam: "size", pageParam: "page" }, retryBaseMs: 10, ...over,
});
const ok = (items) => ({ ok: true, status: 200, json: async () => ({ items }) });
const busy = (retryAfter) => ({ ok: false, status: 429, headers: { get: () => retryAfter } });
const drain = async (client) => { const out = []; for await (const page of client.fetchShipments()) out.push(page); return out; };

test("Retry-After is honoured up to a maximum; without it the backoff is unchanged", async () => {
  const waits = [];
  const replies = [busy("2"), busy("86400"), busy(null), ok([])];
  await drain(buildEasycomClient({ config: ecConfig(), getToken: async () => "t", fetchImpl: async () => replies.shift(), sleepImpl: async (ms) => waits.push(ms) }));
  assert.deepEqual(waits, [2000, 60000, 40]);
});

test("the attempt limit still applies when every reply asks for a long wait", async () => {
  let requests = 0;
  const client = buildEasycomClient({ config: ecConfig(), getToken: async () => "t", fetchImpl: async () => { requests += 1; return busy("999999"); }, sleepImpl: async () => {} });
  await assert.rejects(drain(client), (e) => e.code === "EASYCOM_UNAVAILABLE");
  assert.equal(requests, 4);
});

test("the credential is read once for many pages; a rotated token is picked up once after a rejection", async () => {
  let reads = 0;
  const pages = [ok([1, 2]), ok([3, 4]), ok([5, 6]), ok([])];
  await drain(buildEasycomClient({ config: ecConfig(), getToken: async () => { reads += 1; return "t"; }, fetchImpl: async () => pages.shift() }));
  assert.equal(reads, 1);

  const tokens = ["old", "new"];
  const seen = [];
  const client = buildEasycomClient({
    config: ecConfig(), getToken: async () => tokens.shift() || "new",
    fetchImpl: async (_url, options) => { seen.push(options.headers.Authorization); return options.headers.Authorization === "Bearer new" ? ok([]) : { ok: false, status: 401 }; },
  });
  await drain(client);
  assert.deepEqual(seen, ["Bearer old", "Bearer new"]);
});

test("many fast pages cost far fewer heartbeats than pages, and a slow feed still beats", async () => {
  const pages = Array.from({ length: 50 }, () => [{ reference: "X", pickedAtRaw: "" }]);
  const fast = setup({ pages });
  let beats = 0;
  const real = fast.repo.heartbeat;
  fast.repo.heartbeat = async (...args) => { beats += 1; return real(...args); };
  await fast.pipeline.tick();
  assert.ok(beats < 15, `heartbeats for 50 pages: ${beats}`);

  let slowBeats = 0;
  const slow = setup({ easycom: { async *fetchShipments() { for (let i = 0; i < 10; i += 1) { slow.state.t += 3000; yield { page: i + 1, items: PAGE, rawCount: 1 }; } } } });
  const realSlow = slow.repo.heartbeat;
  slow.repo.heartbeat = async (...args) => { slowBeats += 1; return realSlow(...args); };
  await slow.pipeline.tick();
  assert.ok(slowBeats >= 10);
});

// ---- report sequencing -----------------------------------------------------------------------------------------------------

const WINDOWS = { ndd: { start: "2026-11-18 12:00:00", end: "2026-11-19 12:00:00" }, other: { start: "2026-11-18 15:00:00", end: "2026-11-19 15:00:00" } };
const claim = (repo, reserveAutomatic) => repo.claimForUpload({ brandKey: "AJMAL", reportDate: "2026-11-19", windows: WINDOWS, lockedBy: "manual:u", uploadedBy: "u", reserveAutomatic });

test("automatic mode: an upload made first does not block the automated report", async () => {
  const { repo, pipeline } = setup();
  assert.equal((await claim(repo, true)).run.report_seq, 2);
  assert.equal(await pipeline.scheduleRuns(), 1, "report #1 is still free");
  assert.deepEqual(repo._runs.map((r) => [r.report_seq, r.source_mode]).sort(), [[1, "AUTO"], [2, "MANUAL"]]);
  assert.equal((await claim(repo, true)).run.report_seq, 3);
});

test("manual-only mode numbers uploads from 1 as before", async () => {
  const { repo } = setup();
  assert.equal((await claim(repo, false)).run.report_seq, 1);
});

test("claimForUpload SQL path reserves #1 only when asked", async () => {
  for (const [reserveAutomatic, top, expected] of [[true, 0, 2], [false, 0, 1], [true, 3, 4]]) {
    let inserted;
    const query = async (sql, args) => {
      if (/MAX\(report_seq\)/.test(sql)) return [[{ top }]];
      if (/INSERT INTO ndd_sla_runs/.test(sql)) { inserted = args[2]; return [{ insertId: 9 }]; }
      return [[{ id: 9 }]];
    };
    const conn = { query, beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {} };
    await buildRepo({ query, getConnection: async () => conn }).claimForUpload({ brandKey: "A", reportDate: "2026-11-19", windows: WINDOWS, lockedBy: "m", uploadedBy: "u", reserveAutomatic });
    assert.equal(inserted, expected);
  }
});

// ---- report queries --------------------------------------------------------------------------------------------------------

test("an uploaded report loads with one newest-date read (from the summary) and the two order queries", async () => {
  const request = require("supertest");
  const { buildApp } = require("../src/app");
  const { repo, config } = setup();
  const { run } = await claim(repo, true);
  const order = { reference: "R1", location: "AJMAL_SONS", orderAt: "2026-11-18 13:00:00", orderDate: "2026-11-18", orderHour: 13, courier: "X", isNdd: true, marketplace: "Shopify", pickedAt: null, sla: "BREACHED" };
  const generation = await repo.beginGeneration(run.id, "manual:u");
  await repo.insertOrders(run.id, generation, [order]);
  await repo.insertSummary(run.id, generation, [{ location: order.location, orderDate: order.orderDate, orderHour: 13, met: 0, breached: 1, total: 1 }]);
  await repo.activate(run.id, "manual:u", generation, {});
  const calls = {};
  for (const name of ["lastOrderDate", "getSummary", "listMarketplaces"]) {
    const real = repo[name];
    repo[name] = (...args) => { calls[name] = (calls[name] || 0) + 1; return real(...args); };
  }
  await request(buildApp({ config, repo })).get(`/ndd-sla/runs/${run.id}`).set({ "x-user-id": "u", "x-brand-id": "AJMAL", "x-role": "author" }).expect(200);
  assert.deepEqual(calls, { lastOrderDate: 1, getSummary: 1, listMarketplaces: 1 });

  const sql = [];
  await buildRepo({ query: async (text) => { sql.push(text); return [[]]; } }).lastOrderDate(7, 2);
  assert.match(sql[0], /MAX\(order_date\) AS last FROM ndd_sla_summary/);
});

// ---- temporary files -----------------------------------------------------------------------------------------------------

test("only this service's old temporary files are removed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ndd-clean-"));
  const names = ["ndd-sla-4-77-1000.csv", "ndd-upload-0123456789abcdef", "ndd-upload-fedcba9876543210", "ndd-sla-notes.csv", "other.csv"];
  for (const name of names) fs.writeFileSync(path.join(dir, name), "x");
  const old = new Date(Date.now() - 60 * 60000);
  for (const name of [names[0], names[1], names[3], names[4]]) fs.utimesSync(path.join(dir, name), old, old);
  assert.equal(await removeStaleFiles(dir, AUTO_TMP, 15 * 60000), 1);
  assert.equal(await removeStaleFiles(dir, UPLOAD_TMP, 15 * 60000), 1);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["ndd-sla-notes.csv", "ndd-upload-fedcba9876543210", "other.csv"], "recent and unrelated files stay");
  assert.equal(await removeStaleFiles(path.join(dir, "missing"), AUTO_TMP, 1), 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

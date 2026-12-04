// Timeouts, the streamed PPTX rewrite, the byte-bounded cache, worker health, bounded retries and cleanup.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { Readable } = require("stream");
const JSZip = require("jszip");
const { S3Client } = require("@aws-sdk/client-s3");
const { buildStorage } = require("../src/services/storage");
const { buildProcessor } = require("../src/services/processor");
const { convertToPageImages } = require("../src/services/converter");
const { writeZip, normalizePptx } = require("../src/services/pptxNormalizer");
const { buildSlideCache } = require("../src/services/slideCache");
const { createHealth, checkHealth, STALE_MS, MAX_JOB_MS } = require("../src/services/health");
const { removeStaleWorkDirs } = require("../src/services/workDirs");
const { isTransient } = require("../src/services/transient");
const { buildReportsRepo } = require("../src/services/reportsRepo");
const { ACTIONS } = require("../src/services/audit");
const { httpError } = require("../src/errors");
const { baseConfig } = require("./helpers");

const quiet = { debug() {}, info() {}, warn() {}, error() {}, child() { return quiet; } };
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));

// ---- storage deadlines -----------------------------------------------------------------------------------------------------

// A storage client whose calls never answer; what was asked is recorded.
function hangingStorage(timeouts, send = () => new Promise(() => {})) {
  const realSend = S3Client.prototype.send;
  const seen = [];
  S3Client.prototype.send = function patched(command, options) {
    seen.push([command.constructor.name, !!options?.abortSignal]);
    return send(command, options);
  };
  const storage = buildStorage({ bucket: "b", region: "ap-south-1", timeouts }, { logger: quiet });
  return { storage, seen, restore: () => { S3Client.prototype.send = realSend; } };
}
const timedOut = (e) => e.code === "STORAGE_TIMEOUT";

test("every storage operation gives up instead of hanging, and passes an abort signal to the SDK", async () => {
  const keep = setInterval(() => {}, 1000); // AbortSignal.timeout does not hold the event loop open by itself
  const fake = hangingStorage({ downloadMs: 30, objectMs: 30, readMs: 30 });
  try {
    const dest = path.join(tmp("wr-dl"), "source");
    await assert.rejects(fake.storage.downloadToFile("k", dest), timedOut);
    await assert.rejects(fake.storage.getBuffer("k"), timedOut);
    await assert.rejects(fake.storage.remove("k"), timedOut);
    await assert.rejects(fake.storage.removePrefix("BBB/7/"), timedOut);
    assert.deepEqual(fake.seen.map(([, signal]) => signal), [true, true, true, true]);
  } finally {
    fake.restore();
    clearInterval(keep);
  }
});

test("a download whose body stalls half way is abandoned, and a cancel stops it as a cancel", async () => {
  const keep = setInterval(() => {}, 1000);
  const stalled = () => { const body = new Readable({ read() {} }); body.push("half"); return Promise.resolve({ Body: body }); };
  const fake = hangingStorage({ downloadMs: 60 }, stalled);
  try {
    await assert.rejects(fake.storage.downloadToFile("k", path.join(tmp("wr-dl"), "a")), timedOut);
    const cancel = new AbortController();
    setTimeout(() => cancel.abort(), 10);
    await assert.rejects(fake.storage.downloadToFile("k", path.join(tmp("wr-dl"), "b"), { signal: cancel.signal }), (e) => e.code === "ABORTED");
  } finally {
    fake.restore();
    clearInterval(keep);
  }
});

// ---- retries -------------------------------------------------------------------------------------------------------------------

function makeProcessor({ downloadError = null, convert, requeued = true } = {}) {
  const calls = { failed: null, requeued: [], released: [], completed: 0 };
  const repo = {
    async isDeleted() { return false; },
    async releaseLock(id) { calls.released.push(id); },
    async setProgress() {},
    async complete() { calls.completed += 1; },
    async markFailed(id, code) { calls.failed = { id, code }; },
    async requeue(id) { calls.requeued.push(id); return requeued; },
  };
  const storage = {
    slideKey: () => "s", thumbKey: () => "t",
    async downloadToFile(_key, dest) { if (downloadError) throw downloadError; fs.writeFileSync(dest, "x"); },
    async putBuffer() {},
  };
  const config = { ...baseConfig(), uploadTmpDir: os.tmpdir(), cancelPollMs: 20 };
  const processor = buildProcessor({ config, repo, storage, audit: { ACTIONS, async record() {} }, convert: convert || (async () => []), logger: quiet });
  return { processor, calls };
}
const job = (attempts) => ({ id: 7, brandKey: "BBB", sourceKey: "k", sourceType: "pptx", attempts });
const storageDown = () => Object.assign(new Error("slow"), { code: "STORAGE_TIMEOUT" });

test("a temporary failure is queued again, up to the attempt limit, then fails with its reason", async () => {
  for (const attempts of [1, 2]) {
    const { processor, calls } = makeProcessor({ downloadError: storageDown() });
    assert.deepEqual(await processor.process(job(attempts)), { retry: true, attempt: attempts });
    assert.deepEqual([calls.requeued, calls.failed, calls.completed], [[7], null, 0]);
  }
  const last = makeProcessor({ downloadError: storageDown() });
  assert.deepEqual(await last.processor.process(job(3)), { failed: "PROCESSING_ERROR" });
  assert.deepEqual([last.calls.requeued, last.calls.failed.code], [[], "PROCESSING_ERROR"]);
});

test("a hanging download fails the job cleanly and the next job still runs", async () => {
  const keep = setInterval(() => {}, 1000);
  const fake = hangingStorage({ downloadMs: 20 });
  try {
    const first = makeProcessor({});
    const processor = buildProcessor({
      config: { ...baseConfig(), uploadTmpDir: os.tmpdir(), cancelPollMs: 20 },
      repo: { async isDeleted() { return false; }, async releaseLock() {}, async setProgress() {}, async complete() {}, async markFailed(id, code) { first.calls.failed = { id, code }; }, async requeue() { return true; } },
      storage: fake.storage, audit: { ACTIONS, async record() {} }, convert: async () => [], logger: quiet,
    });
    assert.deepEqual(await processor.process(job(3)), { failed: "PROCESSING_ERROR" });
    assert.equal(first.calls.failed.id, 7);
    assert.deepEqual(await makeProcessor().processor.process(job(1)), { slides: 0 });
  } finally {
    fake.restore();
    clearInterval(keep);
  }
});

test("problems with the file itself are never retried", async () => {
  for (const code of ["CONVERSION_FAILED", "TOO_MANY_SLIDES", "PROCESSING_TIMEOUT"]) {
    const { processor, calls } = makeProcessor({ convert: async () => { throw httpError(422, code, "no"); } });
    assert.deepEqual(await processor.process(job(1)), { failed: code });
    assert.deepEqual(calls.requeued, []);
  }
  assert.equal(isTransient({ name: "NoSuchKey", $metadata: { httpStatusCode: 404 } }), false);
  assert.equal(isTransient({ name: "AccessDenied", $metadata: { httpStatusCode: 403 } }), false);
  assert.equal(isTransient({ $metadata: { httpStatusCode: 503 } }), true);
  assert.equal(isTransient({ code: "ENOSPC" }), true);
});

test("a converter killed from outside is retried; a retry of a cancelled report just releases it", async () => {
  const workDir = tmp("wr-conv");
  const source = path.join(workDir, "deck.pdf");
  fs.writeFileSync(source, "pdf");
  const killed = async () => ({ code: null, signal: "SIGKILL", stdout: "", stderr: "" });
  await assert.rejects(
    convertToPageImages({ sourcePath: source, workDir, config: { convertTimeoutMs: 60000, maxSlides: 10, slideWidth: 800 }, exec: killed, logger: quiet }),
    (e) => e.code === "CONVERTER_KILLED",
  );
  const { processor, calls } = makeProcessor({ convert: async () => { throw httpError(500, "CONVERTER_KILLED", "interrupted"); }, requeued: false });
  assert.equal((await processor.process(job(1))).retry, true);
  assert.deepEqual(calls.released, [7]);
});

test("repo SQL: claim reports the attempt number; interrupted jobs are queued again only below the limit", async () => {
  const seen = [];
  const query = async (sql, args) => {
    seen.push([sql.replace(/\s+/g, " "), args]);
    if (/FOR UPDATE SKIP LOCKED/.test(sql)) return [[{ id: 5, brand_key: "B", source_storage_key: "B/5/source/presentation.pdf", source_type: "pdf", attempts: 1 }]];
    return [{ affectedRows: 1 }];
  };
  const pool = { query, getConnection: async () => ({ query, beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {} }) };
  const repo = buildReportsRepo(pool, { logger: quiet });
  assert.equal((await repo.claimNext("w")).attempts, 2);
  seen.length = 0;
  await repo.failStale(360000, 3);
  assert.match(seen[0][0], /SET locked_at = NULL.*stage = 'QUEUED'.*locked_by <> 'upload' AND source_storage_key <> '' AND attempts < \?/);
  assert.deepEqual(seen[0][1], [360, 3]);
  assert.match(seen[1][0], /status = 'FAILED'/);
  seen.length = 0;
  await repo.failStale(360000);
  assert.equal(seen.length, 1, "without a limit it only fails, as before");
});

// ---- PPTX rewrite -------------------------------------------------------------------------------------------------------------

async function sampleZip() {
  const zip = new JSZip();
  const when = new Date("2026-01-01T00:00:00Z");
  zip.file("a.xml", "<a/>".repeat(1000), { date: when });
  zip.file("media/b.bin", Buffer.alloc(3 * 1024 * 1024, 7), { date: when });
  return JSZip.loadAsync(await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" }));
}

test("the streamed copy is byte for byte what building it in memory produced", async () => {
  const zip = await sampleZip();
  const expected = await zip.generateAsync({ type: "nodebuffer", compression: "STORE" });
  const dest = path.join(tmp("wr-zip"), "out.pptx");
  await writeZip(zip, dest);
  assert.ok(fs.readFileSync(dest).equals(expected));
  assert.equal(fs.existsSync(`${dest}.partial`), false);
});

test("a rewrite that fails half way leaves nothing behind", async () => {
  const dir = tmp("wr-zip");
  const dest = path.join(dir, "out.pptx");
  const zip = await sampleZip();
  zip.file("z.bin", Promise.reject(new Error("broken entry")));
  await assert.rejects(writeZip(zip, dest), /broken entry/);
  assert.deepEqual(fs.readdirSync(dir), []);
  await assert.rejects(normalizePptx(path.join(dir, "missing.pptx"), dest, { logger: quiet }));
  assert.deepEqual(fs.readdirSync(dir), []);
});

// ---- cache, health, cleanup ---------------------------------------------------------------------------------------------------

test("the slide cache is bounded by bytes as well as by count", () => {
  const cache = buildSlideCache(80, 100);
  cache.set("a", Buffer.alloc(40));
  cache.set("b", Buffer.alloc(40));
  cache.get("a");
  cache.set("c", Buffer.alloc(40));
  assert.deepEqual([!!cache.get("a"), !!cache.get("b"), !!cache.get("c"), cache.bytes], [true, false, true, 80]);
  cache.set("huge", Buffer.alloc(101));
  assert.deepEqual([cache.get("huge"), cache.size, cache.bytes], [undefined, 2, 80]);
  cache.set("a", Buffer.alloc(10));
  assert.equal(cache.bytes, 50);
});

test("health: idle is healthy; stalled, tool-less or stuck workers are not", () => {
  const file = path.join(tmp("wr-health"), "health.json");
  fs.writeFileSync(file, JSON.stringify({ beatAt: Date.now(), toolsOk: true }));
  let now = 1_000_000;
  const health = createHealth(file, { now: () => now });
  const verdict = () => checkHealth(file, { now }).ok;
  assert.equal(verdict(), false, "a previous process's record is not inherited");
  health.tools(true);
  health.beat();
  assert.equal(verdict(), true);
  now += STALE_MS + 1;
  assert.equal(verdict(), false);
  health.beat();
  health.jobStarted();
  now += MAX_JOB_MS + 1;
  health.beat();
  assert.equal(verdict(), false, "one job for too long");
  health.jobEnded();
  assert.equal(verdict(), true);
  health.tools(false);
  assert.equal(verdict(), false);
});

test("only old job folders are removed at start", async () => {
  const base = tmp("wr-base");
  const names = ["wr-12-abc", "wr-13-def", "wr-upload-xyz", "notes"];
  for (const name of names) fs.mkdirSync(path.join(base, name));
  const old = new Date(Date.now() - 60 * 60000);
  for (const name of ["wr-12-abc", "wr-upload-xyz", "notes"]) fs.utimesSync(path.join(base, name), old, old);
  assert.equal(await removeStaleWorkDirs(base, 15 * 60000), 1);
  assert.deepEqual(fs.readdirSync(base).sort(), ["notes", "wr-13-def", "wr-upload-xyz"]);
});

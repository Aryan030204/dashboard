// node --test scripts/sequential-build.node.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { EventEmitter } = require("events");
const { buildSequentially } = require("./sequential-build");

function fakeSpawn({ failOn = null, hangOn = null } = {}) {
  const built = [];
  let running = 0;
  let peak = 0;
  const spawnImpl = (_cmd, args) => {
    const service = args[args.length - 1];
    built.push(service);
    running += 1;
    peak = Math.max(peak, running);
    const child = new EventEmitter();
    child.pid = 999999; // no such process: the kill falls back to child.kill
    child.kill = () => { running -= 1; child.emit("close", null); };
    if (service !== hangOn) setImmediate(() => { running -= 1; child.emit("close", service === failOn ? 17 : 0); });
    return child;
  };
  return { spawnImpl, built, peak: () => peak };
}

const run = (fake, extra = {}) => buildSequentially({
  services: ["a", "b", "kafka-service", "c"], composeArgs: ["-p", "x", "build"], cwd: ".", env: {}, log: () => {},
  spawnImpl: fake.spawnImpl, ...extra,
});

test("one service at a time, image-only services skipped", async () => {
  const fake = fakeSpawn();
  assert.equal(await run(fake), 0);
  assert.deepEqual(fake.built, ["a", "b", "c"]);
  assert.equal(fake.peak(), 1);
});

test("a failed build stops the rest and returns its status", async () => {
  const fake = fakeSpawn({ failOn: "b" });
  assert.equal(await run(fake), 17);
  assert.deepEqual(fake.built, ["a", "b"]);
});

test("a refused resource check stops before the next build", async () => {
  const fake = fakeSpawn();
  let checks = 0;
  const status = await run(fake, { env: { PRE_BUILD_CHECK: "check.sh" }, checkImpl: () => ({ status: (checks += 1) > 1 ? 1 : 0 }) });
  assert.equal(status, 1);
  assert.deepEqual(fake.built, ["a"]);
});

test("a build is killed when memory drops below the critical floor", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "mem-")), "meminfo");
  fs.writeFileSync(file, "MemAvailable:     102400 kB\n"); // 100 MB
  const fake = fakeSpawn({ hangOn: "a" });
  assert.equal(await run(fake, { env: { MEMINFO_FILE: file, CRITICAL_AVAILABLE_MEM_MB: "300" }, watchMs: 5 }), 1);
  assert.deepEqual(fake.built, ["a"]);
});

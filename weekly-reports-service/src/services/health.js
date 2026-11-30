// "Is the worker alive and able to process work?" The worker records, in a small file, when it last made progress
// against the database, whether the converter tools exist, and since when it has been on the current job.
// healthcheck.js (run by Docker) reads it. Idle is healthy: the loop beats on every pass.
const fs = require("fs");
const path = require("path");

const HEALTH_FILE = ".worker-health.json";
const STALE_MS = 90 * 1000; // the loop passes every few seconds, and a running job checks the database every 2 s
const MAX_JOB_MS = 30 * 60 * 1000; // far beyond a legitimate 100-slide job

const healthFilePath = (dir) => path.join(dir, HEALTH_FILE);

function createHealth(file, { now = () => Date.now() } = {}) {
  const state = { beatAt: null, toolsOk: null, jobStartedAt: null };
  const write = () => {
    try {
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(state));
      fs.renameSync(`${file}.tmp`, file);
    } catch (_) {
      /* an unwritable file shows up as unhealthy, which is right */
    }
  };
  try {
    fs.unlinkSync(file); // never inherit the previous process's state
  } catch (_) {
    /* none */
  }
  return {
    beat() { state.beatAt = now(); write(); },
    tools(ok) { state.toolsOk = ok; write(); },
    jobStarted() { state.jobStartedAt = now(); write(); },
    jobEnded() { state.jobStartedAt = null; write(); },
  };
}

function checkHealth(file, { now = Date.now() } = {}) {
  let state;
  try {
    state = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (_) {
    return { ok: false, reason: "no health record yet" };
  }
  if (state.toolsOk === false) return { ok: false, reason: "a converter tool is missing" };
  if (!state.beatAt || now - state.beatAt > STALE_MS) return { ok: false, reason: "the worker has not made progress recently" };
  if (state.jobStartedAt && now - state.jobStartedAt > MAX_JOB_MS) return { ok: false, reason: "the current job has run far too long" };
  return { ok: true, reason: "ok" };
}

module.exports = { createHealth, checkHealth, healthFilePath, STALE_MS, MAX_JOB_MS };

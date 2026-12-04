// The worker's poll loop and how it stops. Kept apart from worker.js so shutdown can be tested without a database.
//
// On SIGTERM / SIGINT:
//   idle or sleeping   -> exits at once
//   run in progress    -> gets `drainMs` to finish; after that it stops at its next checkpoint and releases the run, which
//                         is then picked up again (not failed, and not counted as an attempt)
//   still running      -> after `hardMs` the lock is released directly and the process exits. Both stay below the
//                         container's stop_grace_period, so Docker never has to kill it.

function createShutdown({ drainMs, hardMs, onDeadline, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const requested = new AbortController(); // a stop was asked for: do not sleep, do not take more work
  const expired = new AbortController(); // the drain time is over: abandon the current run safely
  let drainTimer = null;
  let hardTimer = null;
  return {
    requestedSignal: requested.signal,
    signal: expired.signal,
    requested: () => requested.signal.aborted,
    request() {
      if (requested.signal.aborted) return;
      requested.abort();
      drainTimer = setTimer(() => expired.abort(), drainMs);
      hardTimer = setTimer(() => onDeadline(), hardMs);
    },
    done() {
      clearTimer(drainTimer);
      clearTimer(hardTimer);
    },
  };
}

// Resolves after `ms`, or immediately once a stop is requested.
function sleepUnlessStopping(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
    return undefined;
  });
}

async function runLoop({ pipeline, pollMs, shutdown, log }) {
  while (!shutdown.requested()) {
    let result = { outcome: "idle" };
    try {
      result = await pipeline.tick();
    } catch (err) {
      log.error("worker loop error (will retry)", { error: err });
    }
    // After real work, look again immediately; otherwise wait for the next poll.
    if (result.outcome === "idle" || result.outcome === "waiting") await sleepUnlessStopping(pollMs, shutdown.requestedSignal);
  }
}

// Waits for a stop without doing anything (manual-upload-only deployments).
function idleUntilStopped(shutdown) {
  return new Promise((resolve) => {
    const keepAlive = setInterval(() => {}, 60 * 60 * 1000);
    const done = () => {
      clearInterval(keepAlive);
      resolve();
    };
    if (shutdown.requested()) done();
    else shutdown.requestedSignal.addEventListener("abort", done, { once: true });
  });
}

// Registers the handlers. Node runs as PID 1 in the container, where a signal without a handler is ignored.
function listenForStop(processRef, shutdown, log) {
  for (const signal of ["SIGTERM", "SIGINT"]) {
    processRef.on(signal, () => {
      log.warn("stop requested", { signal });
      shutdown.request();
    });
  }
}

module.exports = { createShutdown, sleepUnlessStopping, runLoop, idleUntilStopped, listenForStop };

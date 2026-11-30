// Builds compose services one at a time, so a build on a live host never runs many images in parallel. Used by
// compose-stack.js when BUILD_SEQUENTIAL=1 (the production deploy).
const fs = require("fs");
const { spawn, spawnSync } = require("child_process");

// Services that only pull an image: there is nothing to build.
const IMAGE_ONLY = new Set(["kafka-service", "kafka-init"]);
const WATCH_MS = 5000;

function availableMemoryMb(meminfoFile) {
  try {
    const match = /^MemAvailable:\s+(\d+)/m.exec(fs.readFileSync(meminfoFile, "utf8"));
    return match ? Math.floor(Number(match[1]) / 1024) : null;
  } catch (_) {
    return null; // no /proc/meminfo: nothing to watch
  }
}

// Runs one build, killing it if the host drops below the critical memory floor. Resolves with the exit status.
function runWatched(command, args, { cwd, criticalMb, meminfoFile, watchMs, spawnImpl, log }) {
  return new Promise((resolve) => {
    const posix = process.platform !== "win32";
    const child = spawnImpl(command, args, { cwd, stdio: "inherit", detached: posix, shell: !posix });
    let killed = false;
    const timer = setInterval(() => {
      const available = availableMemoryMb(meminfoFile);
      if (available === null || available >= criticalMb || killed) return;
      killed = true;
      log(`[compose-stack] ABORTING the build: only ${available} MB memory available (critical floor ${criticalMb} MB)`);
      try {
        if (posix) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch (_) {
        child.kill("SIGKILL");
      }
    }, watchMs);
    child.on("error", (error) => {
      clearInterval(timer);
      log(`[compose-stack] could not run ${command}: ${error.message}`);
      resolve(1);
    });
    child.on("close", (code) => {
      clearInterval(timer);
      resolve(killed || code === null ? 1 : code);
    });
  });
}

// `composeArgs` is everything after `docker compose` up to and including "build" and its flags.
async function buildSequentially({
  services, composeArgs, cwd, env = process.env, watchMs = WATCH_MS,
  spawnImpl = spawn, checkImpl = spawnSync, log = console.log,
}) {
  const criticalMb = Number(env.CRITICAL_AVAILABLE_MEM_MB || 300);
  const meminfoFile = env.MEMINFO_FILE || "/proc/meminfo";
  for (const service of services) {
    if (IMAGE_ONLY.has(service)) continue;
    if (env.PRE_BUILD_CHECK) {
      const check = checkImpl("bash", [env.PRE_BUILD_CHECK], { cwd, stdio: "inherit" });
      if (check.status !== 0) {
        log(`[compose-stack] not building ${service}: the resource check refused`);
        return 1;
      }
    }
    log(`[compose-stack] building ${service}`);
    const status = await runWatched("docker", ["compose", ...composeArgs, service], {
      cwd, criticalMb, meminfoFile, watchMs, spawnImpl, log,
    });
    if (status !== 0) {
      log(`[compose-stack] build of ${service} failed (exit ${status}); stopping here`);
      return status;
    }
  }
  return 0;
}

module.exports = { IMAGE_ONLY, availableMemoryMb, buildSequentially };

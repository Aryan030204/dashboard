// Builds compose services one at a time, so a build on a live host never runs many images in parallel. Used by
// compose-stack.js when BUILD_SEQUENTIAL=1 (the production deploy).
const { spawn, spawnSync } = require("child_process");

// Services that only pull an image: there is nothing to build.
const IMAGE_ONLY = new Set(["kafka-service", "kafka-init"]);

// Runs one build. Resolves with the exit status.
function run(command, args, { cwd, spawnImpl, log }) {
  return new Promise((resolve) => {
    const child = spawnImpl(command, args, { cwd, stdio: "inherit", shell: process.platform === "win32" });
    child.on("error", (error) => {
      log(`[compose-stack] could not run ${command}: ${error.message}`);
      resolve(1);
    });
    child.on("close", (code) => resolve(code === null ? 1 : code));
  });
}

// `composeArgs` is everything after `docker compose` up to and including "build" and its flags.
async function buildSequentially({
  services, composeArgs, cwd, env = process.env,
  spawnImpl = spawn, checkImpl = spawnSync, log = console.log,
}) {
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
    const status = await run("docker", ["compose", ...composeArgs, service], { cwd, spawnImpl, log });
    if (status !== 0) {
      log(`[compose-stack] build of ${service} failed (exit ${status}); stopping here`);
      return status;
    }
  }
  return 0;
}

module.exports = { IMAGE_ONLY, buildSequentially };

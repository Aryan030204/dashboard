// A killed process leaves its temporary files behind. On start, remove this service's own old ones: only names that
// match `pattern`, and only when untouched for `olderThanMs`, so a file in use is never taken away.
const fs = require("fs");
const path = require("path");

const AUTO_TMP = /^ndd-sla-\d+-\d+-\d+\.csv$/; // the worker's downloaded attachment (pipeline.js)
const UPLOAD_TMP = /^ndd-upload-[0-9a-f]{16}$/; // the API's uploaded files (routes/nddSla.js)

async function removeStaleFiles(dir, pattern, olderThanMs, { now = Date.now(), log } = {}) {
  let names = [];
  try {
    names = await fs.promises.readdir(dir);
  } catch (_) {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!pattern.test(name)) continue;
    const file = path.join(dir, name);
    try {
      if (now - (await fs.promises.stat(file)).mtimeMs <= olderThanMs) continue;
      await fs.promises.unlink(file);
      removed += 1;
    } catch (_) {
      /* gone already */
    }
  }
  if (removed && log) log.info("removed temporary files left by an earlier process", { removed, dir });
  return removed;
}

module.exports = { removeStaleFiles, AUTO_TMP, UPLOAD_TMP };

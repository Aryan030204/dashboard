// A killed worker leaves its job folders (source file, page images) behind. On start, remove the old ones. Only
// "wr-<report id>-xxxxxx" folders match: upload folders ("wr-upload-…") belong to the API.
const fs = require("fs");
const path = require("path");

const WORK_DIR = /^wr-\d+-/;

async function removeStaleWorkDirs(base, olderThanMs, { now = Date.now(), log } = {}) {
  let names = [];
  try {
    names = await fs.promises.readdir(base);
  } catch (_) {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!WORK_DIR.test(name)) continue;
    const dir = path.join(base, name);
    try {
      const stat = await fs.promises.stat(dir);
      if (!stat.isDirectory() || now - stat.mtimeMs <= olderThanMs) continue;
      await fs.promises.rm(dir, { recursive: true, force: true });
      removed += 1;
    } catch (_) {
      /* gone already */
    }
  }
  if (removed && log) log.info("removed work folders left by an earlier run", { removed, base });
  return removed;
}

module.exports = { removeStaleWorkDirs };

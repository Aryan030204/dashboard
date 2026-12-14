const { createHash } = require("node:crypto");
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  return value;
}
function hash(state) { return createHash("sha256").update(JSON.stringify(canonical(state))).digest(); }
function compact(value) {
  if (value === undefined) return null;
  const json = JSON.stringify(value);
  if (Buffer.byteLength(json) <= 4096) return value;
  return { preview: json.slice(0, 1000), sha256: createHash("sha256").update(json).digest("hex") };
}
function diff(before, after) {
  const changes = [];
  function visit(a, b, path) {
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
        visit(Object.hasOwn(a, key) ? a[key] : undefined, Object.hasOwn(b, key) ? b[key] : undefined, [...path, key]);
      }
      return;
    }
    changes.push({ op: a === undefined ? "add" : b === undefined ? "remove" : "replace", path, before: compact(a), after: compact(b) });
  }
  const historyState = (state) => {
    const { manifest, ...fields } = state;
    return fields;
  };
  visit(canonical(historyState(before)), canonical(historyState(after)), []);
  if (before.manifest && after.manifest) {
    for (const path of new Set([...Object.keys(before.manifest), ...Object.keys(after.manifest)])) {
      const old = Object.hasOwn(before.manifest, path) ? before.manifest[path] : undefined;
      const next = Object.hasOwn(after.manifest, path) ? after.manifest[path] : undefined;
      if (!old || !next || (!next.unresolved && old.checksum && old.checksum !== next.checksum) ||
          (!next.unresolved && (old.size !== next.size || old.content_type !== next.content_type))) {
        visit(old, next, ["manifest", path]);
      }
    }
  }
  return changes;
}
module.exports = { diff, hash };

// Tiny in-memory LRU for slide images, so flipping back and forth does not re-read S3 each time.
// Authorization always runs BEFORE the cache is consulted (see the slide route), so a cached image
// is only ever handed to a caller who is allowed to see that report.
// Bounded twice: by number of images and by their total size.
function buildSlideCache(max, maxBytes = Infinity) {
  const map = new Map();
  let bytes = 0;
  const sizeOf = (value) => (value && value.length) || 0;
  const drop = (key) => {
    bytes -= sizeOf(map.get(key));
    map.delete(key);
  };
  return {
    get(key) {
      if (!map.has(key)) return undefined;
      const value = map.get(key);
      map.delete(key);
      map.set(key, value);
      return value;
    },
    set(key, value) {
      if (map.has(key)) drop(key);
      if (sizeOf(value) > maxBytes) return; // never keep one image that is bigger than the whole budget
      map.set(key, value);
      bytes += sizeOf(value);
      while (map.size > max || bytes > maxBytes) drop(map.keys().next().value);
    },
    get size() {
      return map.size;
    },
    get bytes() {
      return bytes;
    },
  };
}

module.exports = { buildSlideCache };

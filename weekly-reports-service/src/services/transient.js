// Which processing failures are worth another attempt: the network, storage or disk misbehaving, or the converter
// being killed from outside. Anything about the file itself (invalid, corrupt, too many slides, too slow to convert)
// fails the same way every time and is not retried.
const TRANSIENT_CODES = new Set([
  "STORAGE_TIMEOUT", "CONVERTER_KILLED",
  "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE", "EAI_AGAIN", "ENOTFOUND",
  "EIO", "ENOSPC", "EMFILE", "EBUSY", "EAGAIN", "ENOMEM",
  "PROTOCOL_CONNECTION_LOST", "ER_LOCK_WAIT_TIMEOUT", "ER_LOCK_DEADLOCK",
]);
const TRANSIENT_NAMES = new Set(["TimeoutError", "NetworkingError", "SlowDown", "ServiceUnavailable", "InternalError"]);

function isTransient(err) {
  if (!err) return false;
  if (TRANSIENT_CODES.has(err.code) || TRANSIENT_NAMES.has(err.name)) return true;
  const status = err.$metadata && err.$metadata.httpStatusCode;
  return status === 429 || status >= 500;
}

module.exports = { isTransient };

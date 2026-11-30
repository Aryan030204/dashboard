const fs = require("fs");
const { pipeline } = require("stream/promises");
const { S3Client, GetObjectCommand, DeleteObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } = require("@aws-sdk/client-s3");
const { Upload } = require("@aws-sdk/lib-storage");
const { ensureLogger, stopwatch } = require("../logger");

// Private bucket only. Nothing here ever builds a URL for a browser; slides are streamed back
// through the API after authorization (PRD section 19).
//
// Every call is logged with its key and timing. Per-slide writes and slide reads are "debug" (there are
// dozens per report and every slide view); everything else, and every failure, is "info"/"error".
function buildStorage(config, { logger } = {}) {
  if (!config.bucket) throw new Error("weekly-reports: WEEKLY_REPORTS_BUCKET must be set");
  const log = ensureLogger(logger, "storage");
  const client = new S3Client({
    region: config.region,
    ...(config.s3Endpoint ? { endpoint: config.s3Endpoint, forcePathStyle: true } : {}),
  });
  const Bucket = config.bucket;
  log.info("storage ready", { bucket: Bucket, region: config.region, endpoint: config.s3Endpoint || "aws" });

  const limits = { downloadMs: 300000, uploadMs: 90000, objectMs: 60000, readMs: 30000, ...(config.timeouts || {}) };

  // Runs one storage operation under a deadline (and an optional cancel signal). The signal is handed to the SDK, and
  // the race makes sure the caller is released even if something below ignores it.
  async function bounded(ms, cancel, fn) {
    const timeout = AbortSignal.timeout(ms);
    const signal = cancel ? AbortSignal.any([timeout, cancel]) : timeout;
    let onAbort;
    const aborted = new Promise((_, reject) => {
      onAbort = () => reject(
        cancel && cancel.aborted
          ? Object.assign(new Error("aborted"), { code: "ABORTED" })
          : Object.assign(new Error(`storage did not answer within ${ms} ms`), { code: "STORAGE_TIMEOUT" }),
      );
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      return await Promise.race([aborted, fn(signal)]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  const send = (command, signal) => client.send(command, { abortSignal: signal });

  async function streamToBuffer(body, signal) {
    const stop = () => body.destroy && body.destroy();
    signal.addEventListener("abort", stop, { once: true });
    try {
      const chunks = [];
      for await (const chunk of body) chunks.push(Buffer.from(chunk));
      return Buffer.concat(chunks);
    } finally {
      signal.removeEventListener("abort", stop);
    }
  }

  async function upload(params, ms, cancel) {
    await bounded(ms, cancel, async (signal) => {
      const abortController = new AbortController();
      signal.addEventListener("abort", () => abortController.abort(), { once: true });
      await new Upload({ client, params, abortController }).done();
    });
  }

  // Runs one storage call, logging how it went. `level` is where a success is written; a failure is always an error.
  async function traced(op, fields, level, fn) {
    const elapsed = stopwatch();
    try {
      const result = await fn();
      log[level](`${op} ok`, { ...fields, ms: elapsed() });
      return result;
    } catch (err) {
      const missing = err && (err.name === "NoSuchKey" || err.Code === "NoSuchKey");
      log[missing ? "warn" : "error"](`${op} failed`, { ...fields, bucket: Bucket, ms: elapsed(), error: err });
      throw err;
    }
  }

  return {
    sourceKey(brandKey, reportId, ext) {
      return `${brandKey}/${reportId}/source/presentation.${ext}`;
    },
    slideKey(brandKey, reportId, n) {
      return `${brandKey}/${reportId}/slides/${String(n).padStart(3, "0")}.webp`;
    },
    thumbKey(brandKey, reportId, n) {
      return `${brandKey}/${reportId}/thumbnails/${String(n).padStart(3, "0")}.webp`;
    },

    async putFile(key, filePath, contentType) {
      let bytes = null;
      try {
        bytes = fs.statSync(filePath).size;
      } catch (_) {
        /* the upload below reports the problem */
      }
      return traced("upload source to storage", { key, bytes, contentType }, "info", async () => {
        const body = fs.createReadStream(filePath);
        try {
          await upload({ Bucket, Key: key, Body: body, ContentType: contentType, ServerSideEncryption: "AES256" }, limits.uploadMs);
        } finally {
          body.destroy();
        }
      });
    },

    async putBuffer(key, buffer, contentType, { signal } = {}) {
      return traced("put object", { key, bytes: buffer.length }, "debug", () =>
        upload({ Bucket, Key: key, Body: buffer, ContentType: contentType, ServerSideEncryption: "AES256" }, limits.objectMs, signal));
    },

    async getBuffer(key) {
      return traced("get object", { key }, "debug", () =>
        bounded(limits.readMs, null, async (signal) => {
          const out = await send(new GetObjectCommand({ Bucket, Key: key }), signal);
          return streamToBuffer(out.Body, signal);
        }));
    },

    async downloadToFile(key, destPath, { signal: cancel } = {}) {
      return traced("download source from storage", { key }, "info", () =>
        bounded(limits.downloadMs, cancel, async (signal) => {
          const out = await send(new GetObjectCommand({ Bucket, Key: key }), signal);
          await pipeline(out.Body, fs.createWriteStream(destPath), { signal }); // destroys both ends on abort or error
        }));
    },

    async remove(key) {
      return traced("delete object", { key }, "info", async () => {
        await bounded(limits.objectMs, null, (signal) => send(new DeleteObjectCommand({ Bucket, Key: key }), signal));
      });
    },

    // Every object of one report lives under "<BRAND>/<report id>/" (source, slides, thumbnails).
    // The prefix is built only from a brand read from the database and a numeric id, and removePrefix
    // refuses anything that does not look exactly like that, so it can never wipe a wider path.
    reportPrefix(brandKey, reportId) {
      const brand = String(brandKey || "");
      const id = Number(reportId);
      if (!brand || brand.includes("/") || brand.includes("..") || !Number.isInteger(id) || id <= 0) {
        throw new Error("invalid report storage prefix");
      }
      return `${brand}/${id}/`;
    },

    // Deletes everything under the prefix. Throws if S3 reports any object it could not delete, so
    // the caller never marks the files as gone when they are not.
    async removePrefix(prefix) {
      if (!/^[^/]+\/\d+\/$/.test(prefix) || prefix.includes("..")) {
        log.error("refusing to delete an unexpected prefix", { prefix });
        throw new Error("refusing to delete an unexpected prefix");
      }
      return traced("delete everything under prefix", { prefix }, "info", async () => {
        let token;
        let removed = 0;
        do {
          const page = await bounded(limits.objectMs, null, (signal) => send(new ListObjectsV2Command({ Bucket, Prefix: prefix, ContinuationToken: token }), signal));
          const keys = (page.Contents || []).map((o) => ({ Key: o.Key }));
          if (keys.length) {
            const out = await bounded(limits.objectMs, null, (signal) => send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: keys, Quiet: true } }), signal));
            if (out.Errors && out.Errors.length) {
              log.error("storage refused to delete some objects", { prefix, failed: out.Errors.length, first: out.Errors[0] });
              throw new Error(`could not delete ${out.Errors.length} object(s): ${out.Errors[0].Code}`);
            }
            removed += keys.length;
          }
          token = page.IsTruncated ? page.NextContinuationToken : undefined;
        } while (token);
        log.info("objects deleted", { prefix, removed });
        return removed;
      });
    },
  };
}

module.exports = { buildStorage };

import { createHash } from "node:crypto";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import type { FastifyInstance } from "fastify";

const COMPRESSIBLE_TYPE = /\b(?:json|text|javascript|css|svg|xml|html)\b/i;
const MAX_COMPRESS_BYTES = 262_144;
const MIN_COMPRESS_BYTES = 1_024;

export function registerHttpPerformanceHooks(instance: FastifyInstance): void {
  instance.addHook("onSend", (request, reply, payload, done) => {
    const body = typeof payload === "string" ? Buffer.from(payload) : Buffer.isBuffer(payload) ? payload : null;
    if (body && body.length > 0 && body.length <= MAX_COMPRESS_BYTES) {
      const cacheControl = String(reply.getHeader("Cache-Control") ?? "");
      if (
        request.method === "GET" &&
        reply.statusCode === 200 &&
        !reply.hasHeader("ETag") &&
        !cacheControl.includes("no-store")
      ) {
        const etag = `W/"${createHash("sha1").update(body).digest("base64url").slice(0, 27)}"`;
        reply.header("ETag", etag);
        if (request.headers["if-none-match"] === etag) {
          reply.code(304);
          return done(null, "");
        }
      }
      const contentType = String(reply.getHeader("content-type") ?? "");
      const accept = String(request.headers["accept-encoding"] ?? "");
      const encoding =
        !reply.hasHeader("Content-Encoding") &&
        body.length >= MIN_COMPRESS_BYTES &&
        COMPRESSIBLE_TYPE.test(contentType)
          ? accept.includes("br")
            ? "br"
            : accept.includes("gzip")
              ? "gzip"
              : null
          : null;
      if (encoding) {
        const compressed =
          encoding === "br"
            ? brotliCompressSync(body, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } })
            : gzipSync(body, { level: 6 });
        if (compressed.length < body.length) {
          reply.header("Content-Encoding", encoding);
          reply.header("Vary", "Accept-Encoding");
          reply.removeHeader("Content-Length");
          return done(null, compressed);
        }
      }
    }
    done(null, payload);
  });

  instance.addHook("onResponse", (request, reply, done) => {
    request.log.info(
      {
        reqId: request.id,
        method: request.method,
        url: request.url,
        statusCode: reply.statusCode,
        durationMs: Math.round(reply.elapsedTime)
      },
      "http_request"
    );
    done();
  });
}

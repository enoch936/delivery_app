import assert from "node:assert/strict";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import Fastify from "fastify";
import test from "node:test";

import { registerHttpPerformanceHooks } from "../src/common/http-performance.js";

const payload = JSON.stringify({ items: Array.from({ length: 120 }, (_, index) => ({ id: index, name: `item-${index}` })) });

test("HTTP performance hooks compress responses and issue weak ETags on cacheable GETs", async (t) => {
  const app = Fastify();
  registerHttpPerformanceHooks(app);
  app.get("/public", (_request, reply) => {
    reply.header("Cache-Control", "public, max-age=60");
    return payload;
  });
  app.get("/private", (_request, reply) => {
    reply.header("Cache-Control", "no-store");
    return payload;
  });
  await app.ready();
  t.after(async () => {
    await app.close();
  });

  const br = await app.inject({
    method: "GET",
    url: "/public",
    headers: { "accept-encoding": "br, gzip" }
  });
  assert.equal(br.statusCode, 200);
  assert.equal(br.headers["content-encoding"], "br");
  assert.equal(br.headers["vary"], "Accept-Encoding");
  assert.equal(brotliDecompressSync(br.rawPayload).toString(), payload);
  const etag = String(br.headers.etag ?? "");
  assert.match(etag, /^W\/"/);

  const notModified = await app.inject({
    method: "GET",
    url: "/public",
    headers: { "if-none-match": etag }
  });
  assert.equal(notModified.statusCode, 304);

  const notModifiedList = await app.inject({
    method: "GET",
    url: "/public",
    headers: { "if-none-match": `"other-etag", ${etag}` }
  });
  assert.equal(notModifiedList.statusCode, 304);

  const gzip = await app.inject({
    method: "GET",
    url: "/public",
    headers: { "accept-encoding": "gzip" }
  });
  assert.equal(gzip.headers["content-encoding"], "gzip");
  assert.equal(gunzipSync(gzip.rawPayload).toString(), payload);

  const noStore = await app.inject({
    method: "GET",
    url: "/private",
    headers: { "accept-encoding": "gzip" }
  });
  assert.equal(noStore.headers["cache-control"], "no-store");
  assert.equal(noStore.headers.etag, undefined);
  assert.equal(gunzipSync(noStore.rawPayload).toString(), payload);
});

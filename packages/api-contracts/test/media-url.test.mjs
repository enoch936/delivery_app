import assert from "node:assert/strict";
import test from "node:test";
import { resolveApiMediaUrl } from "../dist/index.js";

const apiBase = "https://delivery-app-api-v2i0.onrender.com/api";

test("resolveApiMediaUrl resolves server-relative media paths against the /api base", () => {
  assert.equal(
    resolveApiMediaUrl("/v1/social/media/123", apiBase),
    "https://delivery-app-api-v2i0.onrender.com/api/v1/social/media/123"
  );
  assert.equal(
    resolveApiMediaUrl("v1/merchant/profile-images/1/logo?v=2", apiBase),
    "https://delivery-app-api-v2i0.onrender.com/api/v1/merchant/profile-images/1/logo?v=2"
  );
  assert.equal(
    resolveApiMediaUrl("https://res.cloudinary.com/demo/image/upload/a.jpg", apiBase),
    "https://res.cloudinary.com/demo/image/upload/a.jpg"
  );
  assert.equal(resolveApiMediaUrl(null, apiBase), null);
  assert.equal(resolveApiMediaUrl("   ", apiBase), null);
});

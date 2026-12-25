import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseService } from "../src/database/database.service.js";
import { api, createSession, createTestApp, databaseUrl, randomPhone } from "./support.js";

test("social merchant profile and post detail: public overview and getPost", { skip: !databaseUrl }, async (t) => {
  const { app } = await createTestApp();
  t.after(async () => {
    await app.close();
  });

  const db = app.get(DatabaseService);
  const row = await db.query<{ id: string }>("SELECT id FROM merchants WHERE slug = 'harvest-grocery' LIMIT 1");
  const merchantId = row.rows[0]?.id;
  assert.ok(merchantId, "Seed merchant harvest-grocery must exist");
  const viewer = await createSession(app, randomPhone());
  const merchant = await api(app, "GET", `/api/v1/merchants/${merchantId}?lat=9.01&lng=38.76`, { token: viewer.accessToken });
  assert.equal(merchant.statusCode, 200, merchant.body);

  const products = await api(app, "GET", `/api/v1/merchants/${merchantId}/products?limit=50&lat=9.01&lng=38.76`, { token: viewer.accessToken });
  assert.equal(products.statusCode, 200, products.body);
  assert.ok(Array.isArray(products.json().items));

  const profile = await api(app, "GET", `/api/v1/social/merchants/${merchantId}/profile`, { token: viewer.accessToken });
  assert.equal(profile.statusCode, 200, profile.body);
  assert.equal(typeof profile.json().merchantDetails.isVerified, "boolean");

  const created = await api(app, "POST", "/api/v1/social/posts", { token: viewer.accessToken, payload: { body: "Profile regression check" } });
  assert.equal(created.statusCode, 201, created.body);
  const postId = created.json().id as string;
  const detail = await api(app, "GET", `/api/v1/social/posts/${postId}`, { token: viewer.accessToken });
  assert.equal(detail.statusCode, 200, detail.body);
  assert.equal(detail.json().id, postId);
});

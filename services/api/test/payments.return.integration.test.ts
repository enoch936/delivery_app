import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { createTestApp, type TestApp } from "./support.js";

let app: TestApp;

before(async () => {
  app = await createTestApp();
});

after(async () => {
  await app.app.close();
});

test("payment return page is public and hands the customer back to the app", async () => {
  const response = await app.app.inject({
    method: "GET",
    url: "/api/v1/payments/return?result=success&orderNumber=ORD-9&orderId=8f7c6d4e-1b2a-4c3d-9e8f-7a6b5c4d3e2f"
  });

  assert.equal(response.statusCode, 200, response.body);
  assert.match(String(response.headers["content-type"]), /text\/html/);
  assert.match(response.body, /Payment received/);
  assert.match(response.body, /deliveryapp:\/\/payment\?result=success/);
  assert.match(response.body, /ORD-9/);
});

test("cancelled checkout returns render the cancellation state", async () => {
  const response = await app.app.inject({
    method: "GET",
    url: "/api/v1/payments/return?result=cancelled&orderNumber=ORD-9"
  });

  assert.equal(response.statusCode, 200, response.body);
  assert.match(response.body, /Payment cancelled/);
  assert.match(response.body, /No charge was made/);
});

import assert from "node:assert/strict";
import test from "node:test";
import { renderPaymentReturnPage } from "../src/modules/payments/payments.return-page.js";

test("payment return page points the customer back to the app", () => {
  const html = renderPaymentReturnPage({
    result: "success",
    orderNumber: "ORD-1024",
    orderId: "8f7c6d4e-1b2a-4c3d-9e8f-7a6b5c4d3e2f"
  });

  assert.match(html, /Payment received/);
  assert.match(html, /deliveryapp:\/\/payment\?result=success/);
  assert.match(html, /orderId=8f7c6d4e-1b2a-4c3d-9e8f-7a6b5c4d3e2f/);
  assert.match(html, /ORD-1024/);
  assert.doesNotMatch(html, /<script>alert/);
});

test("cancelled payments explain that nothing was charged", () => {
  const html = renderPaymentReturnPage({ result: "cancelled", orderNumber: null, orderId: null });

  assert.match(html, /Payment cancelled/);
  assert.match(html, /No charge was made/);
  assert.match(html, /result=cancelled/);
});

test("return page escapes untrusted query values", () => {
  const html = renderPaymentReturnPage({
    result: "success",
    orderNumber: "<img src=x onerror=alert(1)>",
    orderId: '"><script>alert(1)</script>'
  });

  assert.doesNotMatch(html, /<img src=x/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

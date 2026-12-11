import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseService } from "../src/database/database.service.js";
import { api, createSession, createTestApp, databaseUrl, placeOrder, randomPhone } from "./support.js";

type ReviewTarget = { subjectType: string; canReview: boolean; reviewId: string | null; rating: number | null };
type OrderReviewContext = { canReview: boolean; authorRole: string; targets: ReviewTarget[]; reviews: Array<{ id: string }> };
type OrderDetail = { capabilities: { canReview: boolean }; reviews: { pendingTargets: string[]; submittedTargets: string[] } };

test("two-way reviews: customer, merchant and courier can rate each other", { skip: !databaseUrl }, async (t) => {
  const { app } = await createTestApp();
  t.after(async () => {
    await app.close();
  });
  const db = app.get(DatabaseService);
  await db.query(
    `UPDATE merchant_locations SET opening_hours = '{"default":{"open":"00:00","close":"23:59"}}'::jsonb
     WHERE merchant_id = (SELECT id FROM merchants WHERE slug = 'harvest-grocery')`
  );

  const customer = await createSession(app, randomPhone());
  const placed = await placeOrder(app, customer, customer.user.phoneE164);

  const merchant = await createSession(app, randomPhone());
  await db.query(
    `INSERT INTO merchant_members (user_id, merchant_id, role, is_active)
     VALUES ($1, $2, 'owner', true)
     ON CONFLICT (user_id, merchant_id) DO UPDATE SET role = 'owner', is_active = true`,
    [merchant.user.id, placed.merchantId]
  );

  const courier = await createSession(app, randomPhone());
  const outsider = await createSession(app, randomPhone());

  const postReview = (token: string, payload: Record<string, unknown>) =>
    api(app, "POST", "/api/v1/reviews", { token, payload });

  // Before delivery every review is rejected.
  const early = await postReview(customer.accessToken, {
    orderId: placed.orderId,
    subjectType: "merchant",
    rating: 5
  });
  assert.equal(early.statusCode, 409, early.body);

  await db.query(
    `UPDATE orders SET status = 'DELIVERED', courier_user_id = $1, delivered_at = now() WHERE id = $2`,
    [courier.user.id, placed.orderId]
  );
  await db.query(
    `INSERT INTO delivery_assignments
       (order_id, courier_user_id, status, assigned_at, accepted_at, picked_up_at, delivered_at)
     VALUES ($1, $2, 'delivered', now(), now(), now(), now())`,
    [placed.orderId, courier.user.id]
  );

  const customerMerchant = await postReview(customer.accessToken, {
    orderId: placed.orderId,
    subjectType: "merchant",
    rating: 5,
    comment: "Great food"
  });
  assert.equal(customerMerchant.statusCode, 201, customerMerchant.body);

  const customerCourier = await postReview(customer.accessToken, {
    orderId: placed.orderId,
    subjectType: "courier",
    rating: 4
  });
  assert.equal(customerCourier.statusCode, 201, customerCourier.body);

  const duplicate = await postReview(customer.accessToken, {
    orderId: placed.orderId,
    subjectType: "merchant",
    rating: 1
  });
  assert.equal(duplicate.statusCode, 409, duplicate.body);

  const customerSelf = await postReview(customer.accessToken, {
    orderId: placed.orderId,
    subjectType: "customer",
    rating: 5
  });
  assert.equal(customerSelf.statusCode, 403, customerSelf.body);

  const merchantCustomer = await postReview(merchant.accessToken, {
    orderId: placed.orderId,
    subjectType: "customer",
    rating: 5,
    comment: "Polite customer"
  });
  assert.equal(merchantCustomer.statusCode, 201, merchantCustomer.body);

  const merchantCourier = await postReview(merchant.accessToken, {
    orderId: placed.orderId,
    subjectType: "courier",
    rating: 3
  });
  assert.equal(merchantCourier.statusCode, 201, merchantCourier.body);

  const courierCustomer = await postReview(courier.accessToken, {
    orderId: placed.orderId,
    subjectType: "customer",
    rating: 4
  });
  assert.equal(courierCustomer.statusCode, 201, courierCustomer.body);

  const courierMerchant = await postReview(courier.accessToken, {
    orderId: placed.orderId,
    subjectType: "merchant",
    rating: 5
  });
  assert.equal(courierMerchant.statusCode, 201, courierMerchant.body);

  const outsiderView = await api(app, "GET", `/api/v1/reviews/order/${placed.orderId}`, { token: outsider.accessToken });
  assert.equal(outsiderView.statusCode, 403, outsiderView.body);

  const customerView = await api(app, "GET", `/api/v1/reviews/order/${placed.orderId}`, { token: customer.accessToken });
  assert.equal(customerView.statusCode, 200, customerView.body);
  const customerContext = customerView.json() as OrderReviewContext;
  assert.equal(customerContext.authorRole, "customer");
  assert.equal(customerContext.canReview, false);
  assert.equal(customerContext.targets.length, 2);
  assert.ok(customerContext.targets.every((target) => target.reviewId !== null));
  assert.equal(customerContext.reviews.length, 6);

  const merchantView = await api(app, "GET", `/api/v1/reviews/order/${placed.orderId}`, { token: merchant.accessToken });
  assert.equal(merchantView.statusCode, 200, merchantView.body);
  const merchantContext = merchantView.json() as OrderReviewContext;
  assert.equal(merchantContext.authorRole, "merchant");
  assert.equal(merchantContext.canReview, false);

  const pending = await api(app, "GET", "/api/v1/reviews/pending", { token: merchant.accessToken });
  assert.equal(pending.statusCode, 200, pending.body);
  assert.ok(!(pending.json().items as Array<{ orderId: string }>).some((item) => item.orderId === placed.orderId));

  const orderDetail = await api(app, "GET", `/api/v1/orders/${placed.orderId}`, { token: customer.accessToken });
  assert.equal(orderDetail.statusCode, 200, orderDetail.body);
  const detail = orderDetail.json() as OrderDetail;
  assert.equal(detail.capabilities.canReview, false);
  assert.deepEqual(detail.reviews.pendingTargets, []);
  assert.deepEqual([...detail.reviews.submittedTargets].sort(), ["courier", "merchant"]);

  const merchantReviews = await api(app, "GET", `/api/v1/reviews/merchant/${placed.merchantId}`);
  assert.equal(merchantReviews.statusCode, 200, merchantReviews.body);
  const merchantSummary = merchantReviews.json() as { count: number; average: number; items: Array<{ rating: number; authorRole: string }> };
  assert.ok(merchantSummary.count >= 2, JSON.stringify(merchantSummary));
  assert.ok(merchantSummary.items.some((item) => item.authorRole === "customer"));
  assert.ok(merchantSummary.items.some((item) => item.authorRole === "courier"));

  const customerPublic = await api(app, "GET", `/api/v1/reviews/user/${customer.user.id}`, { token: merchant.accessToken });
  assert.equal(customerPublic.statusCode, 200, customerPublic.body);
  const customerSummary = customerPublic.json() as { count: number; items: Array<{ rating: number; authorRole: string }> };
  assert.ok(customerSummary.count >= 2, JSON.stringify(customerSummary));
  assert.ok(customerSummary.items.some((item) => item.authorRole === "merchant"));
  assert.ok(customerSummary.items.some((item) => item.authorRole === "courier"));

  const publicProfile = await api(app, "GET", `/api/v1/users/${customer.user.id}/public`, { token: merchant.accessToken });
  assert.equal(publicProfile.statusCode, 200, publicProfile.body);
  assert.ok(publicProfile.json().customer.ratingCount >= 2, publicProfile.body);

  const merchantProfile = await api(app, "GET", `/api/v1/users/${merchant.user.id}/public`, { token: customer.accessToken });
  assert.equal(merchantProfile.statusCode, 200, merchantProfile.body);
  assert.equal(merchantProfile.json().merchant.id, placed.merchantId);
});

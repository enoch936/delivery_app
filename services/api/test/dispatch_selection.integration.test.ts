import assert from "node:assert/strict";
import test from "node:test";
import type { NestFastifyApplication } from "@nestjs/platform-fastify";
import { DatabaseService } from "../src/database/database.service.js";
import { api, createSession, createTestApp, databaseUrl, placeOrder, randomPhone, type Session } from "./support.js";

process.env.OTP_REQUEST_LIMIT ??= "1000";

async function createOnlineCourier(app: NestFastifyApplication, db: DatabaseService, name: string): Promise<Session> {
  const initial = await createSession(app, randomPhone());
  await db.query("INSERT INTO user_role_assignments (user_id, role) VALUES ($1, 'courier') ON CONFLICT DO NOTHING", [initial.user.id]);
  await db.query(
    `INSERT INTO courier_profiles (user_id, status, full_name, vehicle_type)
     VALUES ($1, 'approved', $2, 'motorcycle')
     ON CONFLICT (user_id) DO UPDATE SET status = 'approved', full_name = EXCLUDED.full_name`,
    [initial.user.id, name]
  );
  await db.query(
    `INSERT INTO courier_availability (courier_user_id, is_online, accepting_offers, last_location, last_seen_at)
     VALUES ($1, true, true, ST_SetSRID(ST_MakePoint(38.779, 9.021), 4326), now())
     ON CONFLICT (courier_user_id) DO UPDATE
     SET is_online = true, accepting_offers = true, last_location = EXCLUDED.last_location, last_seen_at = now(), active_order_id = NULL`,
    [initial.user.id]
  );
  return createSession(app, initial.user.phoneE164);
}

test("customer chooses a courier, courier declines, and the order can be offered again", { skip: !databaseUrl }, async (t) => {
  const { app } = await createTestApp();
  t.after(async () => { await app.close(); });
  const db = app.get(DatabaseService);

  const courier = await createOnlineCourier(app, db, "Chosen Courier");
  const customer = await createSession(app, randomPhone());
  const placed = await placeOrder(app, customer, customer.user.phoneE164);
  await db.query("UPDATE orders SET status = 'READY_FOR_PICKUP' WHERE id = $1", [placed.orderId]);

  const listed = await api(app, "GET", `/api/v1/orders/${placed.orderId}/couriers`, { token: customer.accessToken });
  assert.equal(listed.statusCode, 200, listed.body);
  const selection = listed.json() as { orderStatus: string; items: Array<{ courierId: string; displayName: string }>; pendingRequest: unknown };
  assert.equal(selection.orderStatus, "READY_FOR_PICKUP");
  assert.ok(selection.items.some((item) => item.courierId === courier.user.id), "The online courier should be selectable");
  assert.equal(selection.pendingRequest, null);

  const requested = await api(app, "POST", `/api/v1/orders/${placed.orderId}/courier-requests`, {
    token: customer.accessToken,
    payload: { courierId: courier.user.id }
  });
  assert.equal(requested.statusCode, 201, requested.body);
  const requestBody = requested.json() as { offerId: string; assignmentId: string; courierId: string };
  assert.equal(requestBody.courierId, courier.user.id);

  const pending = await api(app, "GET", `/api/v1/orders/${placed.orderId}/couriers`, { token: customer.accessToken });
  assert.equal(pending.statusCode, 200, pending.body);
  const pendingBody = pending.json() as { pendingRequest: { courierId: string } | null };
  assert.equal(pendingBody.pendingRequest?.courierId, courier.user.id, "The customer should see the waiting request");

  const offers = await api(app, "GET", "/api/v1/courier/offers", { token: courier.accessToken });
  assert.equal(offers.statusCode, 200, offers.body);
  assert.ok((offers.json().items as Array<{ offerId: string }>).some((item) => item.offerId === requestBody.offerId));

  const rejected = await api(app, "POST", `/api/v1/courier/offers/${requestBody.offerId}/reject`, {
    token: courier.accessToken,
    payload: { reason: "Not available" }
  });
  assert.equal(rejected.statusCode, 201, rejected.body);
  assert.equal(rejected.json().rejected, true);

  const cancelled = await db.query<{ status: string }>("SELECT status FROM delivery_assignments WHERE id = $1", [requestBody.assignmentId]);
  assert.equal(cancelled.rows[0]?.status, "cancelled", "Declining should release the order for another choice");

  const afterDecline = await api(app, "GET", `/api/v1/orders/${placed.orderId}/couriers`, { token: customer.accessToken });
  assert.equal((afterDecline.json() as { pendingRequest: unknown }).pendingRequest, null);

  const requestedAgain = await api(app, "POST", `/api/v1/orders/${placed.orderId}/courier-requests`, {
    token: customer.accessToken,
    payload: { courierId: courier.user.id }
  });
  assert.equal(requestedAgain.statusCode, 201, requestedAgain.body);
  const secondOffer = requestedAgain.json().offerId as string;

  const accepted = await api(app, "POST", `/api/v1/courier/offers/${secondOffer}/accept`, { token: courier.accessToken });
  assert.equal(accepted.statusCode, 201, accepted.body);

  const order = await db.query<{ status: string; courier_user_id: string }>("SELECT status, courier_user_id FROM orders WHERE id = $1", [placed.orderId]);
  assert.equal(order.rows[0]?.status, "COURIER_ASSIGNED");
  assert.equal(order.rows[0]?.courier_user_id, courier.user.id);
});

test("merchant and operator can choose a courier, outsiders cannot", { skip: !databaseUrl }, async (t) => {
  const { app } = await createTestApp();
  t.after(async () => { await app.close(); });
  const db = app.get(DatabaseService);

  const courier = await createOnlineCourier(app, db, "Merchant Choice Courier");
  const customer = await createSession(app, randomPhone());
  const placed = await placeOrder(app, customer, customer.user.phoneE164);
  await db.query("UPDATE orders SET status = 'READY_FOR_PICKUP' WHERE id = $1", [placed.orderId]);
  const courierId = courier.user.id;

  const merchantInitial = await createSession(app, randomPhone());
  await db.query("INSERT INTO user_role_assignments (user_id, role) VALUES ($1, 'merchant_staff') ON CONFLICT DO NOTHING", [merchantInitial.user.id]);
  await db.query(
    `INSERT INTO merchant_members (user_id, merchant_id, role, permissions, is_active)
     VALUES ($1, $2, 'manager', '{}'::text[], true)
     ON CONFLICT (user_id, merchant_id) DO UPDATE SET is_active = true`,
    [merchantInitial.user.id, placed.merchantId]
  );
  const merchant = await createSession(app, merchantInitial.user.phoneE164);

  const merchantList = await api(app, "GET", `/api/v1/orders/${placed.orderId}/couriers`, { token: merchant.accessToken });
  assert.equal(merchantList.statusCode, 200, merchantList.body);
  assert.ok((merchantList.json().items as Array<{ courierId: string }>).some((item) => item.courierId === courierId));

  const merchantRequest = await api(app, "POST", `/api/v1/orders/${placed.orderId}/courier-requests`, {
    token: merchant.accessToken,
    payload: { courierId }
  });
  assert.equal(merchantRequest.statusCode, 201, merchantRequest.body);

  const outsider = await createSession(app, randomPhone());
  const outsiderList = await api(app, "GET", `/api/v1/orders/${placed.orderId}/couriers`, { token: outsider.accessToken });
  assert.equal(outsiderList.statusCode, 403, outsiderList.body);
  const outsiderRequest = await api(app, "POST", `/api/v1/orders/${placed.orderId}/courier-requests`, {
    token: outsider.accessToken,
    payload: { courierId }
  });
  assert.equal(outsiderRequest.statusCode, 403, outsiderRequest.body);

  const adminInitial = await createSession(app, randomPhone());
  await db.query("INSERT INTO user_role_assignments (user_id, role) VALUES ($1, 'operations') ON CONFLICT DO NOTHING", [adminInitial.user.id]);
  const operator = await createSession(app, adminInitial.user.phoneE164);

  const operatorBlocked = await api(app, "POST", `/api/v1/orders/${placed.orderId}/courier-requests`, {
    token: operator.accessToken,
    payload: { courierId }
  });
  assert.equal(operatorBlocked.statusCode, 409, "An operator cannot stack a request while one is pending");

  const declined = await api(app, "POST", `/api/v1/courier/offers/${(merchantRequest.json() as { offerId: string }).offerId}/reject`, {
    token: courier.accessToken,
    payload: { reason: "Busy" }
  });
  assert.equal(declined.statusCode, 201, declined.body);

  const operatorRequest = await api(app, "POST", `/api/v1/orders/${placed.orderId}/courier-requests`, {
    token: operator.accessToken,
    payload: { courierId }
  });
  assert.equal(operatorRequest.statusCode, 201, operatorRequest.body);
});

test("courier selection is rejected until the order is ready", { skip: !databaseUrl }, async (t) => {
  const { app } = await createTestApp();
  t.after(async () => { await app.close(); });
  const db = app.get(DatabaseService);

  const courier = await createOnlineCourier(app, db, "Early Courier");
  const customer = await createSession(app, randomPhone());
  const placed = await placeOrder(app, customer, customer.user.phoneE164);

  const list = await api(app, "GET", `/api/v1/orders/${placed.orderId}/couriers`, { token: customer.accessToken });
  assert.equal(list.statusCode, 200, list.body);
  const body = list.json() as { items: unknown[]; orderStatus: string };
  assert.equal(body.orderStatus, placed.status);
  assert.equal(body.items.length, 0);

  const request = await api(app, "POST", `/api/v1/orders/${placed.orderId}/courier-requests`, {
    token: customer.accessToken,
    payload: { courierId: courier.user.id }
  });
  assert.equal(request.statusCode, 409, request.body);
});

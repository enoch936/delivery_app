import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseService } from "../src/database/database.service.js";
import { api, createSession, createTestApp, databaseUrl, placeOrder, randomPhone } from "./support.js";

type Conversation = {
  id: string;
  channel: string | null;
  members: Array<{ userId: string; role: string }>;
};

type Message = { body: string };

test("order chat: customer, merchant, and courier share one delivery-session conversation", { skip: !databaseUrl }, async (t) => {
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
  await db.query("UPDATE orders SET courier_user_id = $1 WHERE id = $2", [courier.user.id, placed.orderId]);

  const openThread = async (token: string, channel: "merchant" | "courier") => {
    const response = await api(app, "POST", `/api/v1/conversations/orders/${placed.orderId}?channel=${channel}`, { token });
    assert.equal(response.statusCode, 201, response.body);
    return response.json() as Conversation;
  };

  const customerView = await openThread(customer.accessToken, "courier");
  const merchantView = await openThread(merchant.accessToken, "merchant");
  const courierView = await openThread(courier.accessToken, "courier");
  assert.equal(customerView.id, merchantView.id, "Customer and merchant open the same order chat");
  assert.equal(merchantView.id, courierView.id, "Merchant and courier open the same order chat");

  for (const view of [merchantView, courierView]) {
    assert.ok(view.members.some((member) => member.userId === customer.user.id && member.role === "customer"));
    assert.ok(view.members.some((member) => member.userId === merchant.user.id && member.role === "merchant"));
    assert.ok(view.members.some((member) => member.userId === courier.user.id && member.role === "courier"));
  }

  const send = async (conversationId: string, token: string, body: string) => {
    const response = await api(app, "POST", `/api/v1/conversations/${conversationId}/messages`, {
      token,
      payload: { body }
    });
    assert.equal(response.statusCode, 201, response.body);
  };
  await send(customerView.id, customer.accessToken, "Customer hello");
  await send(customerView.id, merchant.accessToken, "Merchant hello");
  await send(customerView.id, courier.accessToken, "Courier hello");

  const courierMessages = await api(app, "GET", `/api/v1/conversations/${customerView.id}/messages`, { token: courier.accessToken });
  assert.equal(courierMessages.statusCode, 200, courierMessages.body);
  const bodies = (courierMessages.json().items as Message[]).map((message) => message.body);
  assert.ok(bodies.includes("Customer hello"));
  assert.ok(bodies.includes("Merchant hello"));
  assert.ok(bodies.includes("Courier hello"));

  const merchantCrossOpen = await openThread(merchant.accessToken, "courier");
  assert.equal(merchantCrossOpen.id, customerView.id);

  const stranger = await createSession(app, randomPhone());
  const strangerOpen = await api(app, "POST", `/api/v1/conversations/orders/${placed.orderId}?channel=merchant`, { token: stranger.accessToken });
  assert.equal(strangerOpen.statusCode, 403, strangerOpen.body);
  const strangerRead = await api(app, "GET", `/api/v1/conversations/${customerView.id}/messages`, { token: stranger.accessToken });
  assert.equal(strangerRead.statusCode, 403, strangerRead.body);
});

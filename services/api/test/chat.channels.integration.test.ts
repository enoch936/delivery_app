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

test("order chat: merchant and courier threads stay separate", { skip: !databaseUrl }, async (t) => {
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

  const merchantThread = await openThread(customer.accessToken, "merchant");
  const courierThread = await openThread(customer.accessToken, "courier");
  assert.notEqual(merchantThread.id, courierThread.id, "Each party should get its own conversation");
  assert.equal(merchantThread.channel, "merchant");
  assert.equal(courierThread.channel, "courier");

  const send = async (conversationId: string, token: string, body: string) => {
    const response = await api(app, "POST", `/api/v1/conversations/${conversationId}/messages`, {
      token,
      payload: { body }
    });
    assert.equal(response.statusCode, 201, response.body);
  };
  await send(merchantThread.id, customer.accessToken, "Merchant hello");
  await send(courierThread.id, customer.accessToken, "Courier hello");

  const merchantView = await openThread(merchant.accessToken, "merchant");
  assert.equal(merchantView.id, merchantThread.id);
  assert.ok(merchantView.members.some((member) => member.userId === merchant.user.id && member.role === "merchant"));
  assert.ok(!merchantView.members.some((member) => member.userId === courier.user.id));

  const merchantMessages = await api(app, "GET", `/api/v1/conversations/${merchantThread.id}/messages`, { token: merchant.accessToken });
  assert.equal(merchantMessages.statusCode, 200, merchantMessages.body);
  const merchantBodies = (merchantMessages.json().items as Message[]).map((message) => message.body);
  assert.ok(merchantBodies.includes("Merchant hello"));
  assert.ok(!merchantBodies.includes("Courier hello"));

  const courierView = await openThread(courier.accessToken, "courier");
  assert.equal(courierView.id, courierThread.id);
  assert.ok(courierView.members.some((member) => member.userId === courier.user.id && member.role === "courier"));
  assert.ok(!courierView.members.some((member) => member.userId === merchant.user.id));

  const courierMessages = await api(app, "GET", `/api/v1/conversations/${courierThread.id}/messages`, { token: courier.accessToken });
  assert.equal(courierMessages.statusCode, 200, courierMessages.body);
  const courierBodies = (courierMessages.json().items as Message[]).map((message) => message.body);
  assert.ok(courierBodies.includes("Courier hello"));
  assert.ok(!courierBodies.includes("Merchant hello"));

  const merchantCrossRead = await api(app, "GET", `/api/v1/conversations/${courierThread.id}/messages`, { token: merchant.accessToken });
  assert.equal(merchantCrossRead.statusCode, 403, merchantCrossRead.body);
  const courierCrossRead = await api(app, "GET", `/api/v1/conversations/${merchantThread.id}/messages`, { token: courier.accessToken });
  assert.equal(courierCrossRead.statusCode, 403, courierCrossRead.body);

  const merchantCrossOpen = await api(app, "POST", `/api/v1/conversations/orders/${placed.orderId}?channel=courier`, { token: merchant.accessToken });
  assert.equal(merchantCrossOpen.statusCode, 403, merchantCrossOpen.body);
  const courierCrossOpen = await api(app, "POST", `/api/v1/conversations/orders/${placed.orderId}?channel=merchant`, { token: courier.accessToken });
  assert.equal(courierCrossOpen.statusCode, 403, courierCrossOpen.body);
});

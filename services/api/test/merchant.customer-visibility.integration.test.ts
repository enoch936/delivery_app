import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseService } from "../src/database/database.service.js";
import { api, createSession, createTestApp, databaseUrl, placeOrder, randomPhone } from "./support.js";

test("merchant order visibility: customer details only for authorized staff, courier details include contact", { skip: !databaseUrl }, async (t) => {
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
  await db.query("UPDATE users SET display_name = 'Visibility Customer' WHERE id = $1", [customer.user.id]);

  const owner = await createSession(app, randomPhone());
  await db.query(
    `INSERT INTO merchant_members (user_id, merchant_id, role, is_active)
     VALUES ($1, $2, 'owner', true)
     ON CONFLICT (user_id, merchant_id) DO UPDATE SET role = 'owner', is_active = true`,
    [owner.user.id, placed.merchantId]
  );
  await db.query("INSERT INTO user_role_assignments (user_id, role) VALUES ($1, 'merchant_staff') ON CONFLICT DO NOTHING", [owner.user.id]);

  const restrictedStaff = await createSession(app, randomPhone());
  await db.query(    `INSERT INTO merchant_members (user_id, merchant_id, role, permissions, is_active)
     VALUES ($1, $2, 'staff', $3::text[], true)
     ON CONFLICT (user_id, merchant_id) DO UPDATE SET role = 'staff', permissions = $3::text[], is_active = true`,
    [restrictedStaff.user.id, placed.merchantId, ["communication:manage"]]
  );
  await db.query("INSERT INTO user_role_assignments (user_id, role) VALUES ($1, 'merchant_staff') ON CONFLICT DO NOTHING", [restrictedStaff.user.id]);

  const courier = await createSession(app, randomPhone());
  await db.query("UPDATE users SET display_name = 'Visibility Courier' WHERE id = $1", [courier.user.id]);
  await db.query(
    `INSERT INTO delivery_assignments (order_id, courier_user_id, status, accepted_at)
     VALUES ($1, $2, 'accepted', now())`,
    [placed.orderId, courier.user.id]
  );

  const ownerDetail = await api(app, "GET", `/api/v1/merchant/orders/${placed.orderId}`, { token: owner.accessToken });
  assert.equal(ownerDetail.statusCode, 200, ownerDetail.body);
  const customerBlock = ownerDetail.json().customer;
  assert.ok(customerBlock, "Merchant staff must receive the customer block.");
  assert.equal(customerBlock.displayName, "Visibility Customer");
  assert.equal(customerBlock.phoneE164, customer.user.phoneE164);
  assert.equal(customerBlock.orderHistory.totalOrders, 1);
  assert.ok(
    (customerBlock.recentOrders as Array<{ orderNumber: string }>).some((recent) => recent.orderNumber === placed.orderNumber),
    "The merchant's own order history must list this order."
  );
  assert.ok(ownerDetail.json().deliveryAddress.addressLine, "The delivery address snapshot must be returned.");

  const courierBlock = ownerDetail.json().delivery.courier;
  assert.ok(courierBlock, "The assigned courier must be visible to the merchant.");
  assert.equal(courierBlock.displayName, "Visibility Courier");
  assert.equal(courierBlock.phoneE164, courier.user.phoneE164, "Merchant staff need the courier's contact number for pickup.");

  const ownerList = await api(app, "GET", "/api/v1/merchant/orders", { token: owner.accessToken });
  assert.equal(ownerList.statusCode, 200, ownerList.body);
  const listRow = (ownerList.json().items as Array<{ id: string; customerName: string | null }>).find((row) => row.id === placed.orderId);
  assert.ok(listRow);
  assert.equal(listRow.customerName, "Visibility Customer");

  const restrictedDetail = await api(app, "GET", `/api/v1/merchant/orders/${placed.orderId}`, { token: restrictedStaff.accessToken });
  assert.equal(restrictedDetail.statusCode, 403, "A staff member without orders permission must not read customer data.");
  const restrictedList = await api(app, "GET", "/api/v1/merchant/orders", { token: restrictedStaff.accessToken });
  assert.equal(restrictedList.statusCode, 403, "A staff member without orders permission must not list orders.");

  const customerMerchantView = await api(app, "GET", `/api/v1/merchant/orders/${placed.orderId}`, { token: customer.accessToken });
  assert.equal(customerMerchantView.statusCode, 403, "Customers must not read orders through the merchant API.");

  const customerOrderView = await api(app, "GET", `/api/v1/orders/${placed.orderId}`, { token: customer.accessToken });
  assert.equal(customerOrderView.statusCode, 200, customerOrderView.body);
  assert.equal(customerOrderView.json().customer, null, "Customers must not receive the merchant-only customer block.");

  const courierOrderView = await api(app, "GET", `/api/v1/orders/${placed.orderId}`, { token: courier.accessToken });
  assert.equal(courierOrderView.statusCode, 200, courierOrderView.body);
  assert.equal(courierOrderView.json().customer, null, "Couriers must not receive the merchant-only customer block.");
});

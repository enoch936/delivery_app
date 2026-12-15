import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { api, createSession, createTestApp, databaseUrl, randomPhone } from "./support.js";

test("table menu QR flows through live catalog, cart, quote, order, and order provenance", { skip: !databaseUrl }, async (t) => {
  const { app } = await createTestApp();
  const pool = new Pool({ connectionString: databaseUrl });
  t.after(async () => {
    await app.close();
    await pool.end();
  });

  const merchantList = await api(app, "GET", "/api/v1/merchants?limit=50");
  assert.equal(merchantList.statusCode, 200, merchantList.body);
  const merchant = (merchantList.json().items as Array<{ id: string; slug: string }>).find((entry) => entry.slug === "harvest-grocery");
  assert.ok(merchant, "Seeded merchant harvest-grocery is required.");

  const merchantDetails = await api(app, "GET", `/api/v1/merchants/${merchant.id}`);
  assert.equal(merchantDetails.statusCode, 200, merchantDetails.body);
  const location = (merchantDetails.json().pickupLocations as Array<{ id: string }>).at(0);
  assert.ok(location, "The test merchant needs an active pickup location.");

  const catalog = await api(app, "GET", `/api/v1/merchants/${merchant.id}/products?limit=50`);
  assert.equal(catalog.statusCode, 200, catalog.body);
  const product = (catalog.json().items as Array<{ id: string; sku: string | null }>).find((entry) => entry.sku === "TEFF-1KG");
  assert.ok(product, "Seeded product TEFF-1KG is required.");

  const code = `QR${randomBytes(12).toString("hex").toUpperCase()}`;
  const qr = await pool.query<{ id: string }>(
    `INSERT INTO menu_qr_codes (merchant_id, location_id, code, label, context)
     VALUES ($1, $2, $3, 'Integration table', $4::jsonb) RETURNING id`,
    [merchant.id, location.id, code, JSON.stringify({ fulfillmentMode: "table", tableLabel: "E2E A3" })]
  );
  const qrId = qr.rows[0]?.id;
  assert.ok(qrId);

  const resolved = await api(app, "GET", `/api/v1/menu/qr/${code}`);
  assert.equal(resolved.statusCode, 200, resolved.body);
  assert.equal(resolved.json().fulfillmentMode, "table");
  assert.equal(resolved.json().tableLabel, "E2E A3");

  const phoneE164 = randomPhone();
  const session = await createSession(app, phoneE164);
  const added = await api(app, "POST", "/api/v1/cart/items", {
    token: session.accessToken,
    payload: { productId: product.id, quantity: 1 }
  });
  assert.equal(added.statusCode, 201, added.body);

  const quoteResponse = await api(app, "POST", "/api/v1/checkout/quote", {
    token: session.accessToken,
    payload: {
      merchantId: merchant.id,
      fulfillmentType: "pickup",
      pickupLocationId: location.id,
      channel: "qr_table",
      menuQrCode: code,
      tipMinor: 0
    }
  });
  assert.equal(quoteResponse.statusCode, 201, quoteResponse.body);
  const quote = quoteResponse.json() as { quoteId: string; channel: string; tableReference: string | null };
  assert.equal(quote.channel, "qr_table");
  assert.equal(quote.tableReference, "E2E A3");

  const orderResponse = await api(app, "POST", "/api/v1/orders", {
    token: session.accessToken,
    headers: { "idempotency-key": `table-menu-${randomUUID()}` },
    payload: { quoteId: quote.quoteId }
  });
  assert.equal(orderResponse.statusCode, 201, orderResponse.body);
  const order = orderResponse.json() as { id: string; checkoutChannel: string; menuQrCodeId: string | null; tableReference: string | null; fulfillmentType: string };
  assert.equal(order.checkoutChannel, "qr_table");
  assert.equal(order.menuQrCodeId, qrId);
  assert.equal(order.tableReference, "E2E A3");
  assert.equal(order.fulfillmentType, "pickup");

  const persisted = await pool.query<{ checkout_channel: string; menu_qr_code_id: string; table_reference: string; fulfillment_type: string }>(
    "SELECT checkout_channel, menu_qr_code_id, table_reference, fulfillment_type FROM orders WHERE id = $1",
    [order.id]
  );
  assert.deepEqual(persisted.rows[0], {
    checkout_channel: "qr_table",
    menu_qr_code_id: qrId,
    table_reference: "E2E A3",
    fulfillment_type: "pickup"
  });
});

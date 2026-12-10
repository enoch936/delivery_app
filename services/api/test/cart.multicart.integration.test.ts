import assert from "node:assert/strict";
import test from "node:test";
import { api, createSession, createTestApp, databaseUrl, randomPhone } from "./support.js";

type MerchantItem = { id: string; slug: string };
type ProductItem = { id: string; sku: string | null };
type CartJson = { id: string | null; merchantId: string | null; itemCount: number; itemsSubtotalMinor: number };

test("multi-cart: one cart per merchant, switchable, clearable and quotable", { skip: !databaseUrl }, async (t) => {
  const { app } = await createTestApp();
  t.after(async () => {
    await app.close();
  });

  const phoneE164 = randomPhone();
  const session = await createSession(app, phoneE164);

  const merchants = await api(app, "GET", "/api/v1/merchants?limit=50");
  assert.equal(merchants.statusCode, 200, merchants.body);
  const merchantItems = merchants.json().items as MerchantItem[];
  const grocery = merchantItems.find((item) => item.slug === "harvest-grocery");
  const kitchen = merchantItems.find((item) => item.slug === "sunrise-kitchen");
  assert.ok(grocery, "Seeded merchant harvest-grocery is required.");
  assert.ok(kitchen, "Seeded merchant sunrise-kitchen is required.");

  const groceryProduct = await findProduct(app, grocery.id, "TEFF-1KG");
  const kitchenProduct = await findProduct(app, kitchen.id, "INJERA-PLATE");

  const first = await api(app, "POST", "/api/v1/cart/items", {
    token: session.accessToken,
    payload: { productId: groceryProduct.id, quantity: 1 }
  });
  assert.equal(first.statusCode, 201, first.body);
  const firstCart = first.json() as CartJson;
  assert.equal(firstCart.merchantId, grocery.id);
  assert.equal(firstCart.itemCount, 1);

  const second = await api(app, "POST", "/api/v1/cart/items", {
    token: session.accessToken,
    payload: { productId: kitchenProduct.id, quantity: 2 }
  });
  assert.equal(second.statusCode, 201, "Adding from a second merchant must not conflict.\n" + second.body);
  const secondCart = second.json() as CartJson;
  assert.equal(secondCart.merchantId, kitchen.id);
  assert.equal(secondCart.itemCount, 2);
  assert.notEqual(secondCart.id, firstCart.id);

  const all = await api(app, "GET", "/api/v1/cart/all", { token: session.accessToken });
  assert.equal(all.statusCode, 200, all.body);
  const carts = all.json() as CartJson[];
  assert.equal(carts.length, 2, "Each merchant should have its own cart.");
  assert.deepEqual(new Set(carts.map((cart) => cart.merchantId)), new Set([grocery.id, kitchen.id]));

  const onlyGrocery = await api(app, "GET", `/api/v1/cart?merchantId=${grocery.id}`, { token: session.accessToken });
  assert.equal(onlyGrocery.statusCode, 200, onlyGrocery.body);
  assert.equal((onlyGrocery.json() as CartJson).merchantId, grocery.id);

  const byId = await api(app, "GET", `/api/v1/cart?cartId=${secondCart.id}`, { token: session.accessToken });
  assert.equal(byId.statusCode, 200, byId.body);
  assert.equal((byId.json() as CartJson).merchantId, kitchen.id);

  const reconciled = await api(app, "POST", "/api/v1/cart/reconcile", { token: session.accessToken });
  assert.equal(reconciled.statusCode, 201, reconciled.body);
  const reconcileBody = reconciled.json() as { carts: CartJson[]; issues: unknown[] };
  assert.equal(reconcileBody.carts.length, 2);
  assert.ok(Array.isArray(reconcileBody.issues));

  const address = await api(app, "POST", "/api/v1/addresses", {
    token: session.accessToken,
    payload: {
      label: "Multi-cart Home",
      recipientName: "Multi Cart Customer",
      phoneE164,
      addressLine: "Integration test address, launch city",
      latitude: 9.03,
      longitude: 38.74
    }
  });
  assert.equal(address.statusCode, 201, address.body);
  const addressId = address.json().id as string;

  for (const merchant of [grocery, kitchen]) {
    const quote = await api(app, "POST", "/api/v1/checkout/quote", {
      token: session.accessToken,
      payload: { merchantId: merchant.id, deliveryAddressId: addressId, tipMinor: 0 }
    });
    assert.equal(quote.statusCode, 201, `${merchant.slug} quote failed: ${quote.body}`);
    assert.equal((quote.json() as { merchantId: string }).merchantId, merchant.id);
  }

  const clearGrocery = await api(app, "DELETE", `/api/v1/cart?merchantId=${grocery.id}`, { token: session.accessToken });
  assert.equal(clearGrocery.statusCode, 204, clearGrocery.body);
  const afterClear = await api(app, "GET", "/api/v1/cart/all", { token: session.accessToken });
  assert.equal(afterClear.statusCode, 200, afterClear.body);
  const remaining = afterClear.json() as CartJson[];
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0]?.merchantId, kitchen.id);

  const clearById = await api(app, "DELETE", `/api/v1/cart?cartId=${secondCart.id}`, { token: session.accessToken });
  assert.equal(clearById.statusCode, 204, clearById.body);
  const empty = await api(app, "GET", "/api/v1/cart/all", { token: session.accessToken });
  assert.equal(empty.statusCode, 200, empty.body);
  assert.equal((empty.json() as CartJson[]).length, 0);

  const deviceId = `device-${phoneE164.replace(/\D/g, "")}`;
  const deviceGrocery = await api(app, "POST", "/api/v1/cart/items", {
    headers: { "x-device-id": deviceId },
    payload: { productId: groceryProduct.id, quantity: 1 }
  });
  assert.equal(deviceGrocery.statusCode, 201, deviceGrocery.body);
  const deviceKitchen = await api(app, "POST", "/api/v1/cart/items", {
    headers: { "x-device-id": deviceId },
    payload: { productId: kitchenProduct.id, quantity: 1 }
  });
  assert.equal(deviceKitchen.statusCode, 201, deviceKitchen.body);
  const deviceAll = await api(app, "GET", "/api/v1/cart/all", { headers: { "x-device-id": deviceId } });
  assert.equal(deviceAll.statusCode, 200, deviceAll.body);
  assert.equal((deviceAll.json() as CartJson[]).length, 2, "Anonymous devices should also keep one cart per merchant.");

  const deviceClearAll = await api(app, "DELETE", "/api/v1/cart", { headers: { "x-device-id": deviceId } });
  assert.equal(deviceClearAll.statusCode, 204, deviceClearAll.body);
  const deviceEmpty = await api(app, "GET", "/api/v1/cart/all", { headers: { "x-device-id": deviceId } });
  assert.equal(deviceEmpty.statusCode, 200, deviceEmpty.body);
  assert.equal((deviceEmpty.json() as CartJson[]).length, 0);
});

async function findProduct(app: Awaited<ReturnType<typeof createTestApp>>["app"], merchantId: string, sku: string): Promise<ProductItem> {
  const products = await api(app, "GET", `/api/v1/merchants/${merchantId}/products?limit=50`);
  assert.equal(products.statusCode, 200, products.body);
  const product = (products.json().items as ProductItem[]).find((item) => item.sku === sku);
  assert.ok(product, `Seeded product ${sku} is required.`);
  return product;
}

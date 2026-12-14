import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient, QueryResult, QueryResultRow } from "pg";
import { AuditService } from "../../common/audit.service.js";
import { DatabaseService } from "../../database/database.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { OrdersService } from "../orders/orders.service.js";
import { DispatchService } from "../dispatch/dispatch.service.js";

type PurchaseItemInput = Readonly<{ productId: string; quantity: number }>;
type QuoteItemInput = Readonly<{ productId: string; unitPriceMinor: number }>;
type Query = <T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) => Promise<QueryResult<T>>;
type BusinessBudget = Readonly<{ spending_limit_minor: string | null; monthly_spending_limit_minor: string | null; monthly_spend_limit_minor: string | null }>;

@Injectable()
export class BusinessProcurementService {
  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly orders: OrdersService,
    private readonly dispatch: DispatchService
  ) {}

  async list(userId: string, accountId: string, limit: number, offset: number) {
    const membership = await this.requireMember(userId, accountId);
    if (membership.member_role === "driver") throw new ForbiddenException("Drivers do not have business purchasing access.");
    const orders = await this.database.query(
      `SELECT po.id, po.buyer_account_id, buyer.display_name AS buyer_name,
              po.supplier_account_id, supplier.display_name AS supplier_name, po.supplier_merchant_id,
              po.relationship_id, po.status, po.currency, po.buyer_note, po.supplier_note,
              po.requested_total_minor, po.quoted_total_minor, po.quoted_delivery_fee_minor, po.quote_expires_at,
              po.delivery_location_id, po.checkout_quote_id, po.delivery_order_id, po.delivery_assignment_id,
              o.order_number AS delivery_order_number, o.status AS delivery_order_status, o.payment_status,
              da.status AS delivery_assignment_status, po.created_at, po.updated_at
       FROM business_purchase_orders po
       JOIN business_accounts buyer ON buyer.id = po.buyer_account_id
       JOIN business_accounts supplier ON supplier.id = po.supplier_account_id
       LEFT JOIN orders o ON o.id = po.delivery_order_id
       LEFT JOIN delivery_assignments da ON da.id = po.delivery_assignment_id
       WHERE (po.buyer_account_id = $1 OR po.supplier_account_id = $1)
       ORDER BY po.created_at DESC, po.id LIMIT $2 OFFSET $3`, [accountId, limit, offset]
    );
    const ids = orders.rows.map((row) => row.id as string);
    const lineResult = ids.length === 0 ? { rows: [] as Record<string, unknown>[] } : await this.database.query(
      `SELECT purchase_order_id, product_id, product_name_snapshot, sku_snapshot, requested_quantity,
              request_unit_price_minor, quoted_unit_price_minor, currency
       FROM business_purchase_order_items WHERE purchase_order_id = ANY($1::uuid[])
       ORDER BY purchase_order_id, product_name_snapshot`, [ids]
    );
    const byOrder = new Map<string, Array<Record<string, unknown>>>();
    for (const row of lineResult.rows) {
      const orderId = row.purchase_order_id as string;
      const lines = byOrder.get(orderId) ?? [];
      lines.push({
        productId: row.product_id as string | null, productName: row.product_name_snapshot as string,
        sku: row.sku_snapshot as string | null, quantity: Number(row.requested_quantity),
        requestUnitPriceMinor: Number(row.request_unit_price_minor),
        quotedUnitPriceMinor: row.quoted_unit_price_minor === null ? null : Number(row.quoted_unit_price_minor),
        currency: row.currency as string
      });
      byOrder.set(orderId, lines);
    }
    return {
      items: orders.rows.map((row) => ({
        id: row.id as string, buyerAccountId: row.buyer_account_id as string, buyerName: row.buyer_name as string,
        supplierAccountId: row.supplier_account_id as string, supplierName: row.supplier_name as string,
        supplierMerchantId: row.supplier_merchant_id as string, relationshipId: row.relationship_id as string,
        status: row.status as string, currency: row.currency as string, buyerNote: row.buyer_note as string | null,
        supplierNote: row.supplier_note as string | null,
        requestedTotalMinor: Number(row.requested_total_minor),
        quotedTotalMinor: row.quoted_total_minor === null ? null : Number(row.quoted_total_minor),
        quotedDeliveryFeeMinor: Number(row.quoted_delivery_fee_minor ?? 0),
        deliveryLocationId: row.delivery_location_id as string | null,
        checkoutQuoteId: row.checkout_quote_id as string | null,
        deliveryOrderId: row.delivery_order_id as string | null,
        deliveryOrderNumber: row.delivery_order_number as string | null,
        deliveryOrderStatus: row.delivery_order_status as string | null,
        paymentStatus: row.payment_status as string | null,
        deliveryAssignmentId: row.delivery_assignment_id as string | null,
        deliveryAssignmentStatus: row.delivery_assignment_status as string | null,
        quoteExpiresAt: (row.quote_expires_at as Date | null)?.toISOString() ?? null,
        createdAt: (row.created_at as Date).toISOString(), updatedAt: (row.updated_at as Date).toISOString(),
        lines: byOrder.get(row.id as string) ?? []
      }))
    };
  }

  async create(userId: string, buyerAccountId: string, input: Readonly<{
    supplierAccountId: string; supplierMerchantId: string; relationshipId: string; deliveryLocationId: string; items: readonly PurchaseItemInput[]; buyerNote: string | null;
  }>, requestId: string | null) {
    if (buyerAccountId === input.supplierAccountId) throw new BadRequestException("A business cannot purchase from itself.");
    if (input.items.length < 1 || input.items.length > 100) throw new BadRequestException("A purchase order must contain between 1 and 100 products.");
    const productIds = input.items.map((item) => item.productId);
    if (new Set(productIds).size !== productIds.length) throw new BadRequestException("Each product may appear only once in a purchase order.");
    for (const item of input.items) {
      if (!Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 100000) throw new BadRequestException("Product quantity is outside the allowed range.");
    }

    const order = await this.database.withTransaction(async (client) => {
      const buyer = await this.requireAdministrator(userId, buyerAccountId, client.query.bind(client));
      const destination = await client.query<{ id: string }>(
        `SELECT id FROM business_locations
         WHERE id = $1 AND business_account_id = $2 AND location IS NOT NULL AND contact_phone_e164 IS NOT NULL FOR SHARE`,
        [input.deliveryLocationId, buyerAccountId]
      );
      if (!destination.rows[0]) throw new BadRequestException("Choose a business delivery location with map coordinates and a contact phone.");
      const supplier = await client.query<{ id: string }>("SELECT id FROM business_accounts WHERE id = $1 AND status = 'active' FOR SHARE", [input.supplierAccountId]);
      if (!supplier.rows[0]) throw new NotFoundException("Supplier business account is not active.");
      const relationship = await client.query<{ id: string }>(
        `SELECT id FROM business_relationships WHERE id = $1 AND status = 'active'
          AND ((requester_account_id = $2 AND responder_account_id = $3)
            OR (requester_account_id = $3 AND responder_account_id = $2)) FOR SHARE`,
        [input.relationshipId, buyerAccountId, input.supplierAccountId]
      );
      if (!relationship.rows[0]) throw new ForbiddenException("A live business relationship is required before purchasing.");
      const supplierMerchant = await client.query<{ id: string }>(
        `SELECT m.id FROM business_account_merchants bam JOIN merchants m ON m.id = bam.merchant_id
         WHERE bam.business_account_id = $1 AND bam.merchant_id = $2 AND bam.trade_role IN ('supplier','both')
           AND m.status = 'active' AND m.storefront_enabled = true
           AND (m.business_kind <> 'pharmacy' OR EXISTS (
             SELECT 1 FROM merchant_documents permit WHERE permit.merchant_id = m.id
               AND permit.document_type = 'operating_permit' AND permit.status = 'approved'
           ))`,
        [input.supplierAccountId, input.supplierMerchantId]
      );
      if (!supplierMerchant.rows[0]) throw new ForbiddenException("The selected merchant is not a published supplier for this business.");
      const products = await client.query<{
        id: string; display_name: string; sku: string | null; base_price_minor: string; currency: string;
        is_available: boolean; quantity_available: number | null;
      }>(
        `SELECT p.id, p.display_name, p.sku, p.base_price_minor::text, p.currency, p.is_available, i.quantity_available
         FROM products p LEFT JOIN inventory i ON i.product_id = p.id
         WHERE p.merchant_id = $1 AND p.id = ANY($2::uuid[]) AND p.archived_at IS NULL FOR SHARE OF p`,
        [input.supplierMerchantId, productIds]
      );
      if (products.rows.length !== productIds.length) throw new BadRequestException("A product is unavailable or does not belong to this supplier.");
      const byId = new Map(products.rows.map((product) => [product.id, product]));
      let currency: string | null = null;
      let requestTotal = 0n;
      for (const item of input.items) {
        const product = byId.get(item.productId);
        if (!product || !product.is_available) throw new ConflictException("A requested supplier product is not available.");
        if (product.quantity_available !== null && product.quantity_available < item.quantity) {
          throw new ConflictException(`${product.display_name} does not have enough available stock.`);
        }
        if (currency !== null && currency !== product.currency) throw new ConflictException("A B2B purchase order must use one currency.");
        if (product.currency !== buyer.currency) throw new ConflictException("Supplier products must match the buyer account currency.");
        currency = product.currency;
        requestTotal += BigInt(product.base_price_minor) * BigInt(item.quantity);
      }
      if (requestTotal > BigInt(Number.MAX_SAFE_INTEGER)) throw new BadRequestException("Purchase order value is too large.");
      await this.assertWithinBudget(client.query.bind(client), buyerAccountId, buyer, requestTotal);
      const created = await client.query<{ id: string }>(
        `INSERT INTO business_purchase_orders
           (buyer_account_id, supplier_account_id, supplier_merchant_id, relationship_id, created_by, currency, buyer_note, requested_total_minor, delivery_location_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [buyerAccountId, input.supplierAccountId, input.supplierMerchantId, input.relationshipId, userId, currency, input.buyerNote?.trim() || null, requestTotal.toString(), input.deliveryLocationId]
      );
      const id = created.rows[0]?.id;
      if (!id) throw new Error("Business purchase order could not be created.");
      for (const item of input.items) {
        const product = byId.get(item.productId)!;
        await client.query(
          `INSERT INTO business_purchase_order_items
             (purchase_order_id, product_id, product_name_snapshot, sku_snapshot, requested_quantity, request_unit_price_minor, currency)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [id, product.id, product.display_name, product.sku, item.quantity, product.base_price_minor, product.currency]
        );
      }
      await this.audit.record({ actorUserId: userId, action: "business.purchase_order_submitted", entityType: "business_purchase_order", entityId: id, requestId, metadata: { buyerAccountId, supplierAccountId: input.supplierAccountId, itemCount: input.items.length } }, client);
      await this.notifySupplier(client, input.supplierAccountId, id);
      return { id, currency, requestTotalMinor: Number(requestTotal) };
    });
    return { ...order, status: "submitted" };
  }

  async setDeliveryLocation(userId: string, buyerAccountId: string, purchaseOrderId: string, deliveryLocationId: string, requestId: string | null) {
    return this.database.withTransaction(async (client) => {
      await this.requireAdministrator(userId, buyerAccountId, client.query.bind(client));
      const current = await client.query<{ status: string; checkout_quote_id: string | null; delivery_order_id: string | null }>(
        "SELECT status, checkout_quote_id, delivery_order_id FROM business_purchase_orders WHERE id = $1 AND buyer_account_id = $2 FOR UPDATE",
        [purchaseOrderId, buyerAccountId]
      );
      const order = current.rows[0];
      if (!order) throw new NotFoundException("Purchase order not found.");
      const linkedOrder = await client.query("SELECT 1 FROM business_orders WHERE purchase_order_id = $1 LIMIT 1", [purchaseOrderId]);
      if (linkedOrder.rows[0]) throw new ConflictException("The delivery location cannot be changed after fulfillment order creation.");
      if (!(["submitted", "quoted", "accepted"].includes(order.status)) || order.delivery_order_id) {
        throw new ConflictException("The delivery location cannot be changed after fulfillment order creation.");
      }
      if (order.status === "accepted" && order.checkout_quote_id) {
        throw new ConflictException("An accepted checkout is already being created; wait for it to finish before changing the location.");
      }
      const location = await client.query<{ id: string }>(
        `SELECT id FROM business_locations
         WHERE id = $1 AND business_account_id = $2 AND location IS NOT NULL AND contact_phone_e164 IS NOT NULL FOR SHARE`,
        [deliveryLocationId, buyerAccountId]
      );
      if (!location.rows[0]) throw new BadRequestException("Choose a business location with map coordinates and a receiving phone.");
      await client.query("UPDATE business_purchase_orders SET delivery_location_id = $2 WHERE id = $1", [purchaseOrderId, deliveryLocationId]);
      await this.audit.record({ actorUserId: userId, action: "business.purchase_order_delivery_location_updated", entityType: "business_purchase_order", entityId: purchaseOrderId, requestId, metadata: { buyerAccountId, deliveryLocationId } }, client);
      return { id: purchaseOrderId, deliveryLocationId };
    });
  }

  async quote(userId: string, supplierAccountId: string, purchaseOrderId: string, input: Readonly<{
    items: readonly QuoteItemInput[]; deliveryFeeMinor: number; supplierNote: string | null; expiresAt: Date | null;
  }>, requestId: string | null) {
    if (input.items.length < 1 || input.items.length > 100) throw new BadRequestException("A quote must price all requested products.");
    if (!Number.isSafeInteger(input.deliveryFeeMinor) || input.deliveryFeeMinor < 0 || input.deliveryFeeMinor > 1_000_000_000) throw new BadRequestException("Delivery fee must be a valid non-negative minor-unit amount.");
    if (input.expiresAt && input.expiresAt <= new Date()) throw new BadRequestException("Quote expiry must be in the future.");
    const result = await this.database.withTransaction(async (client) => {
      await this.requireAdministrator(userId, supplierAccountId, client.query.bind(client));
      const poResult = await client.query<{ buyer_account_id: string; status: string; currency: string }>(
        "SELECT buyer_account_id, status, currency FROM business_purchase_orders WHERE id = $1 AND supplier_account_id = $2 FOR UPDATE",
        [purchaseOrderId, supplierAccountId]
      );
      const po = poResult.rows[0];
      if (!po) throw new NotFoundException("Purchase order not found.");
      if (!["submitted", "quoted"].includes(po.status)) throw new ConflictException("This purchase order can no longer be quoted.");
      const lineResult = await client.query<{ id: string; product_id: string | null; requested_quantity: number }>(
        "SELECT id, product_id, requested_quantity FROM business_purchase_order_items WHERE purchase_order_id = $1 FOR UPDATE", [purchaseOrderId]
      );
      if (lineResult.rows.length !== input.items.length) throw new BadRequestException("A quote must include one price for every requested product.");
      const quoteByProduct = new Map(input.items.map((item) => [item.productId, item.unitPriceMinor]));
      if (quoteByProduct.size !== input.items.length || input.items.some((item) => !Number.isSafeInteger(item.unitPriceMinor) || item.unitPriceMinor < 0)) {
        throw new BadRequestException("Quote prices must be unique non-negative minor-unit amounts.");
      }
      let quoteTotal = 0n;
      for (const line of lineResult.rows) {
        if (!line.product_id || !quoteByProduct.has(line.product_id)) throw new BadRequestException("The quote does not match the requested products.");
        const unitPrice = quoteByProduct.get(line.product_id)!;
        quoteTotal += BigInt(unitPrice) * BigInt(line.requested_quantity);
        await client.query("UPDATE business_purchase_order_items SET quoted_unit_price_minor = $2 WHERE id = $1", [line.id, unitPrice]);
      }
      if (quoteTotal > BigInt(Number.MAX_SAFE_INTEGER)) throw new BadRequestException("Quoted order value is too large.");
      const fullTotal = quoteTotal + BigInt(input.deliveryFeeMinor);
      if (fullTotal > BigInt(Number.MAX_SAFE_INTEGER)) throw new BadRequestException("Quoted order value is too large.");
      await client.query(
        `UPDATE checkout_quotes SET consumed_at = COALESCE(consumed_at, now()),
           business_account_id = NULL, business_location_id = NULL, business_purchase_order_id = NULL
         WHERE id = (SELECT checkout_quote_id FROM business_purchase_orders WHERE id = $1)
           AND NOT EXISTS (SELECT 1 FROM business_purchase_orders WHERE id = $1 AND delivery_order_id IS NOT NULL)`,
        [purchaseOrderId]
      );
      const saved = await client.query(
        `UPDATE business_purchase_orders SET status = 'quoted', supplier_note = $2, quoted_total_minor = $3,
           quoted_delivery_fee_minor = $4, quote_expires_at = $5, checkout_quote_id = NULL
         WHERE id = $1 RETURNING id`, [purchaseOrderId, input.supplierNote?.trim() || null, fullTotal.toString(), input.deliveryFeeMinor, input.expiresAt]
      );
      if (!saved.rows[0]) throw new ConflictException("The quote could not be saved.");
      await this.audit.record({ actorUserId: userId, action: "business.purchase_order_quoted", entityType: "business_purchase_order", entityId: purchaseOrderId, requestId, metadata: { supplierAccountId, buyerAccountId: po.buyer_account_id, itemsTotalMinor: Number(quoteTotal), deliveryFeeMinor: input.deliveryFeeMinor, quoteTotalMinor: Number(fullTotal) } }, client);
      await this.notifyAccount(client, po.buyer_account_id, "business.purchase_order_quoted", "Supplier quote received", "A supplier has sent a quote for your business purchase order.", purchaseOrderId);
      return { id: purchaseOrderId, status: "quoted", quotedItemsTotalMinor: Number(quoteTotal), quotedDeliveryFeeMinor: input.deliveryFeeMinor, quotedTotalMinor: Number(fullTotal), currency: po.currency };
    });
    return result;
  }

  async acceptQuote(userId: string, buyerAccountId: string, purchaseOrderId: string, requestId: string | null) {
    const checkout = await this.database.withTransaction(async (client) => {
      const buyer = await this.requireAdministrator(userId, buyerAccountId, client.query.bind(client));
      const currentResult = await client.query<{
        id: string; status: string; buyer_account_id: string; supplier_merchant_id: string; currency: string;
        requested_total_minor: string; quoted_total_minor: string | null; quoted_delivery_fee_minor: string;
        quote_expires_at: Date | null; delivery_location_id: string | null; checkout_quote_id: string | null;
        delivery_order_id: string | null;
      }>(
        `SELECT id, status, buyer_account_id, supplier_merchant_id, currency, requested_total_minor::text,
                quoted_total_minor::text, quoted_delivery_fee_minor::text, quote_expires_at,
                delivery_location_id, checkout_quote_id, delivery_order_id
         FROM business_purchase_orders WHERE id = $1 AND buyer_account_id = $2 FOR UPDATE`,
        [purchaseOrderId, buyerAccountId]
      );
      const po = currentResult.rows[0];
      if (!po) throw new NotFoundException("Purchase order not found.");
        if (po.delivery_order_id) return { quoteId: po.checkout_quote_id, orderId: po.delivery_order_id, checkoutUserId: userId };
      if (!(["quoted", "accepted"].includes(po.status)) || po.quoted_total_minor === null
        || (po.status === "quoted" && po.quote_expires_at !== null && po.quote_expires_at <= new Date())) {
        throw new ConflictException("A valid, unexpired quote is required before purchase approval.");
      }
      if (!po.delivery_location_id) throw new ConflictException("Add a mapped business delivery location and request an updated supplier quote.");
      const location = await client.query<{ id: string }>(
        `SELECT id FROM business_locations WHERE id = $1 AND business_account_id = $2
           AND location IS NOT NULL AND contact_phone_e164 IS NOT NULL FOR SHARE`, [po.delivery_location_id, buyerAccountId]
      );
      if (!location.rows[0]) throw new ConflictException("The selected business delivery location is incomplete or no longer available.");
      const total = BigInt(po.quoted_total_minor);
      await this.assertWithinBudget(client.query.bind(client), buyerAccountId, buyer, total, total);
      const lines = await client.query<{
        product_id: string | null; product_name_snapshot: string; requested_quantity: number;
        quoted_unit_price_minor: string | null; currency: string;
      }>(
        `SELECT product_id, product_name_snapshot, requested_quantity, quoted_unit_price_minor::text, currency
         FROM business_purchase_order_items WHERE purchase_order_id = $1 ORDER BY product_name_snapshot FOR UPDATE`, [purchaseOrderId]
      );
      if (lines.rows.length === 0 || lines.rows.some((line) => !line.product_id || line.quoted_unit_price_minor === null)) {
        throw new ConflictException("The supplier quote is missing one or more accepted product prices.");
      }
      const itemsTotal = lines.rows.reduce((sum, line) => sum + BigInt(line.quoted_unit_price_minor!) * BigInt(line.requested_quantity), 0n);
      if (itemsTotal + BigInt(po.quoted_delivery_fee_minor) !== total) throw new ConflictException("The saved quote total does not match its line items and delivery fee.");
      let quoteId = po.checkout_quote_id;
      let checkoutUserId = userId;
      if (!quoteId) {
        const quote = await client.query<{ id: string }>(
          `INSERT INTO checkout_quotes (
             user_id, merchant_id, delivery_address_id, currency, items_subtotal_minor, delivery_fee_minor,
             service_fee_minor, discount_minor, total_minor, line_items, expires_at, fulfillment_type,
             delivery_instructions, business_account_id, business_location_id, business_purchase_order_id
           ) VALUES ($1,$2,NULL,$3,$4,$5,0,0,$6,$7::jsonb,LEAST(COALESCE($8,now() + interval '30 minutes'),now() + interval '30 minutes'),'delivery',NULL,$9,$10,$11)
           RETURNING id`,
          [
            userId, po.supplier_merchant_id, po.currency, itemsTotal.toString(), po.quoted_delivery_fee_minor, total.toString(),
            JSON.stringify(lines.rows.map((line) => ({
              productId: line.product_id, displayName: line.product_name_snapshot, quantity: Number(line.requested_quantity),
              unitPriceMinor: Number(line.quoted_unit_price_minor),
              lineTotalMinor: Number(line.quoted_unit_price_minor) * Number(line.requested_quantity), currency: line.currency
            }))), po.quote_expires_at, buyerAccountId, po.delivery_location_id, purchaseOrderId
          ]
        );
        quoteId = quote.rows[0]?.id ?? null;
        if (!quoteId) throw new Error("Business checkout quote could not be created.");
      } else {
        const existingQuote = await client.query<{ user_id: string }>(
          "SELECT user_id FROM checkout_quotes WHERE id = $1 AND business_purchase_order_id = $2",
          [quoteId, purchaseOrderId]
        );
        if (!existingQuote.rows[0]) throw new ConflictException("The saved supplier checkout quote is no longer valid. Ask the supplier to send an updated quote.");
        checkoutUserId = existingQuote.rows[0].user_id;
      }
      if (po.status === "quoted") {
        await client.query("UPDATE business_purchase_orders SET status = 'accepted', checkout_quote_id = $2 WHERE id = $1 AND status = 'quoted'", [purchaseOrderId, quoteId]);
        await this.audit.record({ actorUserId: userId, action: "business.purchase_order_accepted", entityType: "business_purchase_order", entityId: purchaseOrderId, requestId, metadata: { buyerAccountId, quoteId, totalMinor: Number(total) } }, client);
      } else {
        await client.query("UPDATE checkout_quotes SET expires_at = now() + interval '30 minutes' WHERE id = $1 AND consumed_at IS NULL AND expires_at <= now()", [quoteId]);
      }
      return { quoteId, orderId: null, checkoutUserId };
    });

    if (checkout.orderId) {
      const existing = await this.database.query<{ order_number: string; status: string; payment_status: string; total_minor: string }>(
        `SELECT o.order_number, o.status, o.payment_status, o.total_minor::text
         FROM orders o JOIN business_orders bo ON bo.order_id = o.id
         WHERE o.id = $1 AND bo.business_account_id = $2`,
        [checkout.orderId, buyerAccountId]
      );
      const order = existing.rows[0];
      if (!order) throw new ConflictException("The linked B2B fulfillment order could not be loaded.");
      return { id: purchaseOrderId, status: "accepted", checkoutQuoteId: checkout.quoteId, deliveryOrderId: checkout.orderId,
        deliveryOrderNumber: order.order_number, deliveryOrderStatus: order.status, paymentStatus: order.payment_status, totalMinor: Number(order.total_minor) };
    }
    if (!checkout.quoteId) throw new Error("Business checkout quote was not retained.");

    const order = await this.orders.create({
      userId: checkout.checkoutUserId, quoteId: checkout.quoteId, idempotencyKey: `b2b-po-${purchaseOrderId.replaceAll("-", "")}`,
      requestId, ipHash: null, businessPurchaseOrderId: purchaseOrderId
    });
    await this.database.withTransaction(async (client) => {
      const updated = await client.query<{ buyer_account_id: string; supplier_account_id: string }>(
        `UPDATE business_purchase_orders SET delivery_order_id = $3
         WHERE id = $1 AND buyer_account_id = $2 AND delivery_order_id IS NULL AND status = 'accepted'
         RETURNING buyer_account_id, supplier_account_id`, [purchaseOrderId, buyerAccountId, order.id]
      );
      const row = updated.rows[0];
      if (row) {
        await this.notifyAccount(client, row.supplier_account_id, "business.purchase_order_accepted", "Purchase order accepted", "The buyer accepted the quote. A fulfillment order is waiting in your merchant dashboard.", purchaseOrderId);
      } else {
        const linked = await client.query("SELECT 1 FROM business_purchase_orders WHERE id = $1 AND delivery_order_id = $2 AND status IN ('accepted','shipping','fulfilled')", [purchaseOrderId, order.id]);
        if (!linked.rows[0]) throw new ConflictException("The purchase order changed while its checkout was being created.");
      }
    });
    return { id: purchaseOrderId, status: "accepted", checkoutQuoteId: checkout.quoteId, deliveryOrderId: order.id,
      deliveryOrderNumber: order.orderNumber, deliveryOrderStatus: order.status, paymentStatus: order.paymentStatus, totalMinor: order.totals.totalMinor };
  }

  async cancel(userId: string, buyerAccountId: string, purchaseOrderId: string, requestId: string | null) {
    return this.changeStatus(userId, buyerAccountId, purchaseOrderId, "buyer", "cancelled", ["submitted", "quoted", "accepted"], requestId);
  }

  async decline(userId: string, supplierAccountId: string, purchaseOrderId: string, requestId: string | null) {
    return this.changeStatus(userId, supplierAccountId, purchaseOrderId, "supplier", "declined", ["submitted", "quoted"], requestId);
  }

  async fulfill(userId: string, supplierAccountId: string, purchaseOrderId: string, requestId: string | null) {
    const po = await this.database.withTransaction(async (client) => {
      await this.requireAdministrator(userId, supplierAccountId, client.query.bind(client));
      const result = await client.query<{
        id: string; status: string; delivery_order_id: string | null; delivery_assignment_id: string | null;
        order_status: string | null; payment_status: string | null; delivery_fee_minor: string | null; tip_minor: string | null;
      }>(
        `SELECT po.id, po.status, po.delivery_order_id, po.delivery_assignment_id, o.status AS order_status,
                o.payment_status, o.delivery_fee_minor::text, o.tip_minor::text
         FROM business_purchase_orders po LEFT JOIN orders o ON o.id = po.delivery_order_id
         WHERE po.id = $1 AND po.supplier_account_id = $2 FOR UPDATE OF po`, [purchaseOrderId, supplierAccountId]
      );
      const row = result.rows[0];
      if (!row) throw new NotFoundException("Purchase order not found.");
      return row;
    });
    if (!po.delivery_order_id) throw new ConflictException("Accepting the supplier quote must create the fulfillment order before dispatch.");
    if (po.status === "shipping" && po.delivery_assignment_id) {
      return { id: po.id, status: po.status, deliveryOrderId: po.delivery_order_id, deliveryAssignmentId: po.delivery_assignment_id, offersCreated: 0 };
    }
    if (po.status !== "accepted") throw new ConflictException("This purchase order is not ready to dispatch.");
    if (po.order_status !== "READY_FOR_PICKUP") throw new ConflictException("The supplier must prepare the linked merchant order and mark it ready before dispatch.");
    if (po.payment_status === "PENDING") throw new ConflictException("Payment must be confirmed before courier dispatch.");
    const dispatch = await this.dispatch.offerOrder({ orderId: po.delivery_order_id, actorUserId: userId, requestId, allowExisting: true });
    if (!dispatch.assignmentId) throw new ConflictException("No eligible courier offers could be created. Keep the order ready and retry dispatch shortly.");
    await this.database.withTransaction(async (client) => {
      const updated = await client.query<{ buyer_account_id: string }>(
        `UPDATE business_purchase_orders SET status = 'shipping', delivery_assignment_id = $3
         WHERE id = $1 AND supplier_account_id = $2 AND status = 'accepted' RETURNING buyer_account_id`,
        [purchaseOrderId, supplierAccountId, dispatch.assignmentId]
      );
      const buyer = updated.rows[0];
      if (!buyer) {
        const existing = await client.query("SELECT 1 FROM business_purchase_orders WHERE id = $1 AND status IN ('shipping','fulfilled') AND delivery_assignment_id = $2", [purchaseOrderId, dispatch.assignmentId]);
        if (!existing.rows[0]) throw new ConflictException("The purchase order changed while courier dispatch was being created.");
        return;
      }
      await this.audit.record({ actorUserId: userId, action: "business.purchase_order_dispatch_requested", entityType: "business_purchase_order", entityId: purchaseOrderId, requestId, metadata: { supplierAccountId, deliveryOrderId: po.delivery_order_id, assignmentId: dispatch.assignmentId, offersCreated: dispatch.offersCreated } }, client);
      await this.notifyAccount(client, buyer.buyer_account_id, "business.purchase_order_shipping", "Courier dispatch requested", "Your supplier has prepared your purchase and courier offers are being sent.", purchaseOrderId);
    });
    return { id: po.id, status: "shipping", deliveryOrderId: po.delivery_order_id, deliveryAssignmentId: dispatch.assignmentId, offersCreated: dispatch.offersCreated };
  }

  private async changeStatus(userId: string, accountId: string, purchaseOrderId: string, side: "buyer" | "supplier", nextStatus: string, allowedStatuses: readonly string[], requestId: string | null) {
    return this.database.withTransaction(async (client) => {
      const membership = await this.requireAdministrator(userId, accountId, client.query.bind(client));
      const column = side === "buyer" ? "buyer_account_id" : "supplier_account_id";
      const current = await client.query<{ status: string; delivery_order_id: string | null }>(
        `SELECT status, delivery_order_id FROM business_purchase_orders WHERE id = $1 AND ${column} = $2 FOR UPDATE`,
        [purchaseOrderId, accountId]
      );
      if (!current.rows[0] || !allowedStatuses.includes(current.rows[0].status)) {
        throw new ConflictException("Purchase order is missing or cannot move to that state.");
      }
      if (nextStatus === "cancelled") {
        const linkedOrder = await client.query("SELECT 1 FROM business_orders WHERE purchase_order_id = $1 LIMIT 1", [purchaseOrderId]);
        if (current.rows[0].delivery_order_id || linkedOrder.rows[0]) {
          throw new ConflictException("Use the linked fulfillment order's cancellation flow after checkout has started.");
        }
      }
      const result = await client.query<{ id: string; status: string; buyer_account_id: string; supplier_account_id: string }>(
        `UPDATE business_purchase_orders SET status = $3 WHERE id = $1 AND ${column} = $2 AND status = ANY($4::text[])
           AND ($3 <> 'accepted' OR quote_expires_at IS NULL OR quote_expires_at > now())
           AND ($3 <> 'cancelled' OR (delivery_order_id IS NULL AND NOT EXISTS (
             SELECT 1 FROM business_orders bo WHERE bo.purchase_order_id = business_purchase_orders.id
           )))
         RETURNING id, status, buyer_account_id, supplier_account_id`,
        [purchaseOrderId, accountId, nextStatus, allowedStatuses]
      );
      const row = result.rows[0];
      if (!row) throw new ConflictException("Purchase order is missing, expired, or cannot move to that state.");
      await this.audit.record({ actorUserId: userId, action: `business.purchase_order_${nextStatus}`, entityType: "business_purchase_order", entityId: row.id, requestId, metadata: { businessAccountId: accountId, role: membership.member_role } }, client);
      const recipient = side === "buyer" ? row.supplier_account_id : row.buyer_account_id;
      await this.notifyAccount(client, recipient, `business.purchase_order_${nextStatus}`, `Purchase order ${nextStatus}`, `A business purchase order is now ${nextStatus}.`, row.id);
      return { id: row.id, status: row.status };
    });
  }

  private async requireMember(userId: string, accountId: string) {
    const result = await this.database.query<{ member_role: string }>(
      `SELECT bm.member_role FROM business_members bm JOIN business_accounts ba ON ba.id = bm.business_account_id
       WHERE bm.business_account_id = $1 AND bm.user_id = $2 AND ba.status = 'active'`, [accountId, userId]
    );
    const row = result.rows[0];
    if (!row) throw new ForbiddenException("An active business account membership is required.");
    return row;
  }

  private async requireAdministrator(userId: string, accountId: string, query: Query = this.database.query.bind(this.database)) {
    const result = await query<{ member_role: string; currency: string; spending_limit_minor: string | null; monthly_spending_limit_minor: string | null; monthly_spend_limit_minor: string | null }>(
      `SELECT bm.member_role, ba.currency, ba.spending_limit_minor::text, ba.monthly_spending_limit_minor::text, ba.monthly_spend_limit_minor::text
       FROM business_members bm JOIN business_accounts ba ON ba.id = bm.business_account_id
       WHERE bm.business_account_id = $1 AND bm.user_id = $2 AND ba.status = 'active' FOR UPDATE OF bm, ba`, [accountId, userId]
    );
    const row = result.rows[0];
    if (!row) throw new ForbiddenException("An active business account membership is required.");
    if (row.member_role !== "owner" && row.member_role !== "admin") throw new ForbiddenException("Only business owners and admins can manage purchase orders.");
    return row;
  }

  private async assertWithinBudget(query: Query, accountId: string, budget: BusinessBudget, amount: bigint, replacingMinor = 0n) {
    if (budget.spending_limit_minor !== null && amount > BigInt(budget.spending_limit_minor)) {
      throw new ConflictException("This purchase order exceeds the business account spending limit.");
    }
    const monthlyLimit = budget.monthly_spending_limit_minor ?? budget.monthly_spend_limit_minor;
    if (monthlyLimit === null) return;
    const committed = await query<{ amount_minor: string }>(
      `SELECT ((SELECT COALESCE(sum(COALESCE(quoted_total_minor, requested_total_minor)),0) FROM business_purchase_orders
                 WHERE buyer_account_id = $1 AND created_at >= date_trunc('month',now())
                   AND delivery_order_id IS NULL AND status IN ('submitted','quoted','accepted','dispatching','shipping','fulfilled'))
              + (SELECT COALESCE(sum(o.total_minor),0) FROM business_orders bo JOIN orders o ON o.id = bo.order_id
                 WHERE bo.business_account_id = $1 AND o.created_at >= date_trunc('month',now())
                   AND o.status NOT IN ('CANCELLED','FAILED')))::text AS amount_minor`, [accountId]
    );
    const nextTotal = BigInt(committed.rows[0]?.amount_minor ?? "0") - replacingMinor + amount;
    if (nextTotal > BigInt(monthlyLimit)) throw new ConflictException("This purchase order exceeds the business account monthly spending limit.");
  }

  private async notifySupplier(client: PoolClient, supplierAccountId: string, purchaseOrderId: string) {
    await this.notifyAccount(client, supplierAccountId, "business.purchase_order_submitted", "New business purchase order", "A connected business has submitted a purchase order.", purchaseOrderId);
  }

  private async notifyAccount(client: PoolClient, accountId: string, type: string, title: string, body: string, purchaseOrderId: string) {
    const members = await client.query<{ user_id: string }>("SELECT user_id FROM business_members WHERE business_account_id = $1 AND member_role IN ('owner','admin')", [accountId]);
    for (const member of members.rows) await this.notifications.create({
      userId: member.user_id, type, title, body,
      data: { businessAccountId: accountId, purchaseOrderId }
    }, client);
  }

}

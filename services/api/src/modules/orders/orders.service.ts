import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
  Optional
} from "@nestjs/common";
import { createHmac, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import type { Pool, PoolClient, QueryResult, QueryResultRow } from "pg";
import {
  allowedCourierActions,
  canTransition,
  decideCancellation,
  effectiveProofMode,
  failureReason,
  parseQrPayload,
  type CourierAction,
  type FailureReasonCode,
  type OrderStatus
} from "@delivery-app/domain";
import { readRuntimeConfig, type RuntimeConfig } from "../../config/runtime-config.js";
import { DatabaseService } from "../../database/database.service.js";
import { AuditService } from "../../common/audit.service.js";
import { decodeKeysetCursor, encodeKeysetCursor } from "../../common/cursor.js";
import { courierAvailabilityKey } from "../../redis/latest-location.service.js";
import { RedisService } from "../../redis/redis.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { LedgerService } from "../ledger/ledger.service.js";
import type {
  OrderCourierProfileRecord,
  OrderDetailRecord,
  OrderEventRecord,
  OrderIssueRecord,
  OrderItemRecord,
  OrderListCounts,
  OrderProofRecord,
  OrderSummaryRecord,
  OrderViewer
} from "./orders.types.js";

type Queryable = Pool | PoolClient;

type OrderBucket = "all" | "active" | "past" | "cancelled" | "failed";

const ACTIVE_ORDER_STATUSES = [
  "PENDING_CONFIRMATION",
  "AWAITING_PAYMENT",
  "CONFIRMED",
  "ACCEPTED_BY_MERCHANT",
  "PREPARING",
  "READY_FOR_PICKUP",
  "COURIER_ASSIGNED",
  "COURIER_ARRIVING_PICKUP",
  "PICKED_UP",
  "IN_TRANSIT"
] as const;
const PAST_ORDER_STATUSES = ["DELIVERED", "REFUNDED"] as const;
const CANCELLED_ORDER_STATUSES = ["CANCELLED"] as const;
const FAILED_ORDER_STATUSES = ["FAILED", "REFUND_PENDING"] as const;

type OrderRow = {
  id: string;
  order_number: string;
  user_id: string;
  merchant_id: string;
  merchant_name: string;
  delivery_address_id: string | null;
  status: string;
  kind: string;
  payment_status: string;
  payment_method: string | null;
  currency: string;
  cancellation_reason: string | null;
  items_subtotal_minor: string;
  delivery_fee_minor: string;
  service_fee_minor: string;
  discount_minor: string;
  tax_minor: string;
  tip_minor: string;
  total_minor: string;
  version: number;
  delivery_instructions: string | null;
  delivery_address_snapshot: Record<string, unknown> | null;
  fulfillment_type: "delivery" | "pickup";
  pickup_location_id: string | null;
  checkout_channel: "app" | "web_storefront" | "qr_table" | "qr_pickup";
  menu_qr_code_id: string | null;
  table_reference?: string | null;
  scheduled_for: Date | null;
  delivery_estimate_minutes: number | null;
  distance_meters: number | null;
  delivery_otp_hash: string | null;
  delivery_proof_required: boolean;
  delivery_proof_mode: string | null;
  delivery_attempt_count: number;
  created_at: Date;
  updated_at: Date;
  accepted_at: Date | null;
  delivered_at: Date | null;
};

type QuoteRow = {
  id: string;
  user_id: string;
  merchant_id: string;
  delivery_address_id: string | null;
  fulfillment_type: "delivery" | "pickup";
  scheduled_for: Date | null;
  pickup_location_id: string | null;
  delivery_instructions: string | null;
  currency: string;
  items_subtotal_minor: string;
  delivery_fee_minor: string;
  service_fee_minor: string;
  discount_minor: string;
  total_minor: string;
  line_items: QuoteLineRow[];
  expires_at: Date;
  consumed_at: Date | null;
  tip_minor: string;
  tax_minor: string;
  distance_meters: number | null;
  distance_source: string;
  delivery_estimate_minutes: number | null;
  promotion_id: string | null;
  pricing_rule_id: string | null;
  checkout_channel: "app" | "web_storefront" | "qr_table" | "qr_pickup";
  menu_qr_code_id: string | null;
  table_reference?: string | null;
  business_account_id: string | null;
  business_location_id: string | null;
  business_purchase_order_id: string | null;
};

type QuoteLineRow = {
  productId: string;
  displayName: string;
  quantity: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
  currency: string;
  options?: readonly { optionId: string; displayName: string; priceDeltaMinor: number }[];
};

type VariantRow = {
  id: string;
  price_minor: string;
  quantity_available: number;
  is_available: boolean;
};

type AddressSnapshot = {
  label: string;
  recipientName: string;
  phoneE164: string;
  addressLine: string;
  deliveryInstructions: string | null;
  latitude: number | null;
  longitude: number | null;
};

@Injectable()
export class OrdersService {
  private readonly config: RuntimeConfig;

  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly ledger: LedgerService,
    @Optional() private readonly redis?: RedisService
  ) {
    this.config = readRuntimeConfig();
  }

  private variantSignature(options: readonly { optionId: string }[] | undefined): string {
    return (options ?? []).map((option) => option.optionId).sort().join(",");
  }

  private async findVariant(client: Queryable, productId: string, signature: string): Promise<VariantRow | null> {
    const exists = await client.query<{ exists: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'product_variants') AS exists`
    ).catch(() => ({ rows: [{ exists: false }] }));
    if (!exists.rows[0]?.exists) return null;
    const result = await client.query<VariantRow>(
      `SELECT id, price_minor, quantity_available, is_available FROM product_variants
       WHERE product_id = $1 AND option_signature = $2 LIMIT 1 FOR UPDATE`,
      [productId, signature]
    );
    const row = result.rows[0] ?? null;
    if (!row) {
      const any = await client.query<{ exists: boolean }>("SELECT EXISTS (SELECT 1 FROM product_variants WHERE product_id = $1) AS exists", [productId]);
      if (any.rows[0]?.exists) throw new ConflictException("This product configuration is not currently available.");
    }
    return row;
  }

  private async restockLine(client: Queryable, productId: string, quantity: number, options: unknown): Promise<void> {
    const parsed = Array.isArray(options) ? options as { optionId?: unknown }[] : [];
    const optionIds = parsed.map((option) => option.optionId).filter((id): id is string => typeof id === "string");
    const variant = await this.findVariant(client, productId, optionIds.sort().join(","));
    if (variant) {
      await client.query("UPDATE product_variants SET quantity_available = quantity_available + $2 WHERE id = $1", [variant.id, quantity]);
      return;
    }
    await client.query("UPDATE inventory SET quantity_available = quantity_available + $2 WHERE product_id = $1", [productId, quantity]);
  }

  async create(input: Readonly<{ userId: string; quoteId: string; idempotencyKey: string; requestId: string | null; ipHash: string | null; businessPurchaseOrderId?: string | null }>): Promise<OrderDetailRecord> {
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(input.idempotencyKey)) throw new BadRequestException("A valid Idempotency-Key header is required.");
    let createdOrder = false;
    let redeemedPromotion = false;
    const detail = await this.database.withTransaction(async (client): Promise<OrderDetailRecord> => {
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`order:${input.userId}:${input.idempotencyKey}`]);
      const existing = await client.query<{ response_status: number; response_body: OrderDetailRecord }>(
        "SELECT response_status, response_body FROM idempotency_records WHERE user_id = $1 AND idempotency_key = $2",
        [input.userId, input.idempotencyKey]
      );
      if (existing.rows[0]) {
        if (existing.rows[0].response_status === 0) throw new ConflictException("A request with this idempotency key is still being processed.");
        return existing.rows[0].response_body;
      }

      const quoteResult = await client.query<QuoteRow>("SELECT * FROM checkout_quotes WHERE id = $1 AND user_id = $2 FOR UPDATE", [input.quoteId, input.userId]);
      const quote = quoteResult.rows[0];
      if (!quote) throw new NotFoundException("Checkout quote not found.");
      if (quote.business_purchase_order_id && input.businessPurchaseOrderId !== quote.business_purchase_order_id) {
        throw new ForbiddenException("Business purchase quotes must be accepted through the procurement workflow.");
      }
      if (!quote.business_purchase_order_id && input.businessPurchaseOrderId) {
        throw new BadRequestException("The checkout quote is not linked to that business purchase order.");
      }
      if (quote.consumed_at) throw new ConflictException("This checkout quote has already been used.");
      if (quote.expires_at <= new Date()) throw new GoneException("This checkout quote has expired. Please request a new quote.");
      const hasCheckoutProvenance = Object.prototype.hasOwnProperty.call(quote, "checkout_channel")
        && Object.prototype.hasOwnProperty.call(quote, "menu_qr_code_id");
      if (!hasCheckoutProvenance && (quote.menu_qr_code_id || quote.checkout_channel === "qr_pickup")) {
        throw new ConflictException("QR pickup checkout is not available until its additive database migration is applied.");
      }
      const hasTableReference = Object.prototype.hasOwnProperty.call(quote, "table_reference");
      if (quote.checkout_channel === "qr_table" && (!hasTableReference || !quote.menu_qr_code_id || quote.fulfillment_type !== "pickup" || !quote.table_reference?.trim())) {
        throw new ConflictException("This table menu quote is incomplete. Scan the table code and request a new quote.");
      }
      if (quote.checkout_channel === "qr_pickup" && (!quote.menu_qr_code_id || quote.fulfillment_type !== "pickup")) {
        throw new ConflictException("This QR pickup quote is incomplete. Scan the store code and request a new quote.");
      }
      if (quote.menu_qr_code_id) {
        const activeQr = await client.query<{ context: unknown }>(
          `SELECT q.id, q.context FROM menu_qr_codes q
           JOIN merchant_locations ml ON ml.id = q.location_id AND ml.merchant_id = q.merchant_id AND ml.is_active = true
           WHERE q.id = $1 AND q.merchant_id = $2 AND q.location_id = $3 AND q.is_active = true
           FOR SHARE OF q, ml`,
          [quote.menu_qr_code_id, quote.merchant_id, quote.pickup_location_id]
        );
        if ((activeQr.rowCount ?? 0) === 0) {
          throw new ConflictException("This menu QR code is no longer active. Scan the current store code and request a new quote.");
        }
        const menuContext = parseMenuQrContext(activeQr.rows[0]?.context);
        if ((quote.checkout_channel === "qr_table" && (menuContext.fulfillmentMode !== "table" || menuContext.tableLabel !== quote.table_reference))
          || (quote.checkout_channel === "qr_pickup" && menuContext.fulfillmentMode !== "pickup")) {
          throw new ConflictException("This menu QR context changed. Scan the current code and request a new quote.");
        }
      }

      const isPickup = quote.fulfillment_type === "pickup";
      let businessSnapshot: AddressSnapshot | null = null;
      let address: { label: string; recipient_name: string; phone_e164: string; address_line: string; delivery_instructions: string | null; latitude: number | null; longitude: number | null } | null = null;
      if (quote.business_purchase_order_id) {
        if (!quote.business_account_id || !quote.business_location_id || isPickup) {
          throw new ConflictException("The business checkout quote is incomplete.");
        }
        const contextResult = await client.query<{
          buyer_account_id: string; supplier_merchant_id: string; quoted_total_minor: string | null;
          quoted_delivery_fee_minor: string; currency: string; label: string; address_line: string;
          recipient_name: string; phone_e164: string | null; latitude: number | null; longitude: number | null;
        }>(
          `SELECT po.buyer_account_id, po.supplier_merchant_id, po.quoted_total_minor::text,
                  po.quoted_delivery_fee_minor::text, po.currency, bl.label, bl.address_line,
                  COALESCE(bl.contact_name, u.display_name, ba.display_name) AS recipient_name,
                  COALESCE(bl.contact_phone_e164, u.phone_e164, ba.billing_phone_e164) AS phone_e164,
                  ST_Y(bl.location::geometry) AS latitude, ST_X(bl.location::geometry) AS longitude
           FROM business_purchase_orders po
           JOIN business_accounts ba ON ba.id = po.buyer_account_id AND ba.status = 'active'
           JOIN business_locations bl ON bl.id = $3 AND bl.business_account_id = ba.id
           JOIN business_members bm ON bm.business_account_id = ba.id AND bm.user_id = $4 AND bm.member_role IN ('owner','admin')
           JOIN users u ON u.id = $4
           WHERE po.id = $1 AND po.buyer_account_id = $2 AND po.checkout_quote_id = $5
             AND po.delivery_location_id = $3 AND po.supplier_merchant_id = $6 AND po.currency = $7
             AND po.status IN ('quoted','accepted')
           FOR SHARE OF po, ba, bl, bm`,
          [quote.business_purchase_order_id, quote.business_account_id, quote.business_location_id, input.userId, quote.id, quote.merchant_id, quote.currency]
        );
        const context = contextResult.rows[0];
        if (!context) throw new ForbiddenException("This business purchase is not available to your account.");
        if (context.quoted_total_minor === null || BigInt(context.quoted_total_minor) !== BigInt(quote.total_minor)
          || BigInt(context.quoted_delivery_fee_minor) !== BigInt(quote.delivery_fee_minor) || context.currency !== quote.currency) {
          throw new ConflictException("The business checkout total no longer matches the supplier's quote.");
        }
        if (!context.phone_e164 || context.latitude === null || context.longitude === null) {
          throw new ConflictException("Add a delivery contact phone and mapped business location before accepting this quote.");
        }
        businessSnapshot = {
          label: context.label, recipientName: context.recipient_name, phoneE164: context.phone_e164,
          addressLine: context.address_line, deliveryInstructions: null,
          latitude: Number(context.latitude), longitude: Number(context.longitude)
        };
      } else if (quote.business_account_id || quote.business_location_id) {
        throw new ConflictException("The business checkout quote is incomplete.");
      } else if (!isPickup) {
        const addressResult = await client.query<{ label: string; recipient_name: string; phone_e164: string; address_line: string; delivery_instructions: string | null; latitude: number | null; longitude: number | null }>(
          `SELECT label, recipient_name, phone_e164, address_line, delivery_instructions,
                  ST_Y(location::geometry) AS latitude, ST_X(location::geometry) AS longitude
           FROM customer_addresses WHERE id = $1 AND user_id = $2`,
          [quote.delivery_address_id, input.userId]
        );
        address = addressResult.rows[0] ?? null;
      }
      if (!isPickup && !address && !businessSnapshot) throw new ConflictException("The delivery address is no longer available.");
      if (isPickup && !quote.pickup_location_id) throw new ConflictException("This collection quote is missing its store location.");

      const merchantResult = await client.query<{ id: string; display_name: string; location_id: string; commission_bps: number }>(
        `SELECT m.id, m.display_name, ml.id AS location_id,
                COALESCE((SELECT commission_bps FROM pricing_rules WHERE id = $2), 1500) AS commission_bps
         FROM merchants m JOIN merchant_locations ml ON ml.merchant_id = m.id AND ml.is_active = true
         WHERE m.id = $1 AND m.status = 'active' ORDER BY ml.created_at LIMIT 1`,
        [quote.merchant_id, quote.pricing_rule_id]
      );
      const merchant = merchantResult.rows[0];
      if (!merchant) throw new ConflictException("The merchant is no longer available.");

      const lineItems = Array.isArray(quote.line_items) ? quote.line_items : [];
      if (lineItems.length === 0) throw new BadRequestException("The checkout quote has no items.");
      let businessItemsTotal = 0n;
      if (quote.business_purchase_order_id) {
        const lineCount = await client.query<{ count: string }>(
          "SELECT count(*)::text AS count FROM business_purchase_order_items WHERE purchase_order_id = $1",
          [quote.business_purchase_order_id]
        );
        if (Number(lineCount.rows[0]?.count ?? 0) !== lineItems.length) {
          throw new ConflictException("The business checkout does not contain every accepted purchase line.");
        }
      }
      for (const line of lineItems) {
        if (quote.business_purchase_order_id && (!line.productId || !Number.isSafeInteger(line.quantity) || line.quantity < 1
          || !Number.isSafeInteger(line.unitPriceMinor) || line.unitPriceMinor < 0)) {
          throw new ConflictException("A business purchase line is invalid.");
        }
        const product = await client.query<{ base_price_minor: string; is_available: boolean; quantity_available: number | null; merchant_id: string }>(
          `SELECT p.base_price_minor, p.is_available, i.quantity_available, p.merchant_id
           FROM products p LEFT JOIN inventory i ON i.product_id = p.id WHERE p.id = $1 FOR UPDATE OF p`,
          [line.productId]
        );
        const current = product.rows[0];
        if (!current || !current.is_available) throw new ConflictException(`${line.displayName} is no longer available.`);
        const variant = await this.findVariant(client, line.productId, this.variantSignature(line.options));
        if (quote.business_purchase_order_id) {
          if (line.options?.length || !Number.isSafeInteger(line.unitPriceMinor) || !Number.isSafeInteger(line.lineTotalMinor)
            || BigInt(line.lineTotalMinor) !== BigInt(line.unitPriceMinor) * BigInt(line.quantity)) {
            throw new ConflictException("A business purchase line has invalid quoted amounts.");
          }
          businessItemsTotal += BigInt(line.lineTotalMinor);
          const quotedLine = await client.query<{ requested_quantity: number; quoted_unit_price_minor: string | null; currency: string }>(
            `SELECT requested_quantity, quoted_unit_price_minor::text, currency
             FROM business_purchase_order_items WHERE purchase_order_id = $1 AND product_id = $2 FOR SHARE`,
            [quote.business_purchase_order_id, line.productId]
          );
          const agreed = quotedLine.rows[0];
          if (!agreed || Number(agreed.requested_quantity) !== line.quantity
            || agreed.quoted_unit_price_minor === null
            || Number(agreed.quoted_unit_price_minor) !== line.unitPriceMinor
            || agreed.currency !== line.currency || current.merchant_id !== quote.merchant_id) {
            throw new ConflictException("A business purchase line no longer matches the supplier's quote.");
          }
        } else if (variant) {
          if (Number(variant.price_minor) !== line.unitPriceMinor) throw new ConflictException(`The price of ${line.displayName} has changed. Please request a new quote.`);
        } else {
          const optionDelta = (line.options ?? []).reduce((sum, option) => sum + Number(option.priceDeltaMinor), 0);
          if (Number(current.base_price_minor) + optionDelta !== line.unitPriceMinor) throw new ConflictException(`The price of ${line.displayName} has changed. Please request a new quote.`);
        }
        if (variant) {
          if (!variant.is_available) throw new ConflictException(`${line.displayName} is no longer available for the selected options.`);
          if (variant.quantity_available < line.quantity) throw new ConflictException(`There is not enough stock for ${line.displayName}.`);
        } else if (current.quantity_available !== null && current.quantity_available < line.quantity) {
          throw new ConflictException(`There is not enough stock for ${line.displayName}.`);
        }
      }
      if (quote.business_purchase_order_id) {
        if (businessItemsTotal !== BigInt(quote.items_subtotal_minor)) throw new ConflictException("The business checkout subtotal does not match its accepted lines.");
        const expectedTotal = businessItemsTotal + BigInt(quote.delivery_fee_minor) + BigInt(quote.service_fee_minor)
          + BigInt(quote.tax_minor) + BigInt(quote.tip_minor) - BigInt(quote.discount_minor);
        if (expectedTotal !== BigInt(quote.total_minor)) throw new ConflictException("The business checkout total is invalid.");
      }

      const paymentRequired = this.config.paymentsProvider !== "disabled";
      const initialStatus: OrderStatus = paymentRequired ? "AWAITING_PAYMENT" : "CONFIRMED";
      const snapshot: AddressSnapshot | null = businessSnapshot ?? (address
        ? {
            label: address.label,
            recipientName: address.recipient_name,
            phoneE164: address.phone_e164,
            addressLine: address.address_line,
            deliveryInstructions: address.delivery_instructions,
            latitude: address.latitude === null ? null : Number(address.latitude),
            longitude: address.longitude === null ? null : Number(address.longitude)
          }
        : null);
      const orderValues = [
        input.userId, quote.merchant_id, isPickup ? quote.pickup_location_id : merchant.location_id, quote.delivery_address_id, quote.id,
        "MERCHANT_DELIVERY", initialStatus, quote.currency,
        quote.items_subtotal_minor, quote.delivery_fee_minor, quote.service_fee_minor, quote.discount_minor, quote.total_minor,
        input.idempotencyKey, quote.tip_minor, quote.tax_minor,
        paymentRequired ? "PENDING" : "UNPAID", quote.delivery_instructions ?? snapshot?.deliveryInstructions ?? null, snapshot?.latitude ?? null, snapshot?.longitude ?? null,
        snapshot ? JSON.stringify(snapshot) : null, merchant.display_name,
        quote.scheduled_for, quote.distance_meters, quote.delivery_estimate_minutes, this.config.deliveryProofOtpRequired, quote.promotion_id,
        quote.fulfillment_type ?? "delivery", isPickup ? quote.pickup_location_id : null
      ];
      const insert = hasCheckoutProvenance && hasTableReference
        ? await client.query<OrderRow>(
            `INSERT INTO orders (
               order_number, user_id, merchant_id, merchant_location_id, delivery_address_id, quote_id, kind, status, currency,
               items_subtotal_minor, delivery_fee_minor, service_fee_minor, discount_minor, total_minor, idempotency_key,
               tip_minor, tax_minor, payment_status, delivery_instructions, delivery_lat, delivery_lng,
               delivery_address_snapshot, merchant_name_snapshot, scheduled_for, distance_meters,
               delivery_estimate_minutes, delivery_otp_hash, delivery_proof_required, promotion_id,
               fulfillment_type, pickup_location_id, checkout_channel, menu_qr_code_id, table_reference
             ) VALUES (
               'D-' || to_char(now(), 'YYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
               $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,
               $22,$23,$24,$25,NULL,$26,$27,$28,$29,$30,$31,$32
             ) RETURNING *`,
            [...orderValues, quote.checkout_channel ?? "app", quote.menu_qr_code_id ?? null, quote.table_reference ?? null]
          )
        : hasCheckoutProvenance
        ? await client.query<OrderRow>(
            `INSERT INTO orders (
               order_number, user_id, merchant_id, merchant_location_id, delivery_address_id, quote_id, kind, status, currency,
               items_subtotal_minor, delivery_fee_minor, service_fee_minor, discount_minor, total_minor, idempotency_key,
               tip_minor, tax_minor, payment_status, delivery_instructions, delivery_lat, delivery_lng,
               delivery_address_snapshot, merchant_name_snapshot, scheduled_for, distance_meters,
               delivery_estimate_minutes, delivery_otp_hash, delivery_proof_required, promotion_id,
               fulfillment_type, pickup_location_id, checkout_channel, menu_qr_code_id
             ) VALUES (
               'D-' || to_char(now(), 'YYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
               $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,
               $22,$23,$24,$25,NULL,$26,$27,$28,$29,$30,$31
             ) RETURNING *`,
            [...orderValues, quote.checkout_channel ?? "app", quote.menu_qr_code_id ?? null]
          )
        : await client.query<OrderRow>(
            `INSERT INTO orders (
               order_number, user_id, merchant_id, merchant_location_id, delivery_address_id, quote_id, kind, status, currency,
               items_subtotal_minor, delivery_fee_minor, service_fee_minor, discount_minor, total_minor, idempotency_key,
               tip_minor, tax_minor, payment_status, delivery_instructions, delivery_lat, delivery_lng,
               delivery_address_snapshot, merchant_name_snapshot, scheduled_for, distance_meters,
               delivery_estimate_minutes, delivery_otp_hash, delivery_proof_required, promotion_id,
               fulfillment_type, pickup_location_id
             ) VALUES (
               'D-' || to_char(now(), 'YYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8)),
               $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,
               $22,$23,$24,$25,NULL,$26,$27,$28,$29
             ) RETURNING *`,
            orderValues
          );
      const order = insert.rows[0];
      if (!order) throw new Error("Order insert did not return a row.");
      createdOrder = true;
      await client.query("UPDATE orders SET delivery_otp_hash = $2 WHERE id = $1", [order.id, this.hashCode(this.deliveryCodeForOrder(order))]);

      for (const line of lineItems) {
        await client.query(
          `INSERT INTO order_items (order_id, product_id, display_name, quantity, unit_price_minor, line_total_minor, currency, options)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [order.id, line.productId, line.displayName, line.quantity, line.unitPriceMinor, line.lineTotalMinor, line.currency, JSON.stringify(line.options ?? [])]
        );
        const variant = await this.findVariant(client, line.productId, this.variantSignature(line.options));
        if (variant) {
          const updatedVariant = await client.query(
            "UPDATE product_variants SET quantity_available = quantity_available - $2 WHERE id = $1 AND quantity_available >= $2 AND is_available = true",
            [variant.id, line.quantity]
          );
          if (updatedVariant.rowCount === 0) throw new ConflictException(`${line.displayName} just went out of stock.`);
        } else {
          const inventory = await client.query(
            "UPDATE inventory SET quantity_available = quantity_available - $2 WHERE product_id = $1 AND quantity_available >= $2",
            [line.productId, line.quantity]
          );
          if (inventory.rowCount === 0) throw new ConflictException(`${line.displayName} just went out of stock.`);
        }
      }
      if (quote.business_purchase_order_id && quote.business_account_id) {
        await client.query(
          `INSERT INTO business_orders (order_id, business_account_id, reference_code, created_by, purchase_order_id)
           VALUES ($1,$2,$3,$4,$5) ON CONFLICT (order_id) DO NOTHING`,
          [order.id, quote.business_account_id, `B2B:${quote.business_purchase_order_id}`, input.userId, quote.business_purchase_order_id]
        );
      }
      await client.query("UPDATE checkout_quotes SET consumed_at = now() WHERE id = $1", [quote.id]);
      await this.insertEvent(client, order.id, null, "PENDING_CONFIRMATION", input.userId, "Order created");
      await this.insertEvent(client, order.id, "PENDING_CONFIRMATION", initialStatus, input.userId, paymentRequired ? "Awaiting payment" : "Platform confirmed");

      const commissionRateBps = merchant.commission_bps;
      const commissionBaseMinor = Number(quote.items_subtotal_minor);
      const commissionMinor = Math.floor((commissionBaseMinor * commissionRateBps) / 10_000);
      await client.query(
        `INSERT INTO order_financials (order_id, merchant_gross_minor, commission_minor, courier_earning_minor, platform_revenue_minor, tax_minor, tip_minor, currency, commission_rate_bps, commission_base_minor, provider_fee_minor)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [order.id, quote.items_subtotal_minor, commissionMinor, quote.delivery_fee_minor,
          commissionMinor + Number(quote.service_fee_minor), quote.tax_minor, quote.tip_minor, quote.currency,
          commissionRateBps, commissionBaseMinor, 0]
      );
      if (quote.promotion_id && Number(quote.discount_minor) > 0) {
        await client.query(
          "INSERT INTO promotion_redemptions (promotion_id, user_id, order_id, discount_minor) VALUES ($1,$2,$3,$4)",
          [quote.promotion_id, input.userId, order.id, quote.discount_minor]
        );
        redeemedPromotion = true;
      }
      await this.notifications.create({
        userId: input.userId, type: "order.created", title: "Order received",
        body: `Your order ${order.order_number} has been sent to ${merchant.display_name}.`,
        data: { orderId: order.id }
      }, client);
      const merchantRecipients = await client.query<{ user_id: string }>(
        "SELECT user_id FROM merchant_members WHERE merchant_id = $1 AND is_active = true",
        [order.merchant_id]
      );
      for (const recipient of merchantRecipients.rows) {
        await this.notifications.create({
          userId: recipient.user_id, type: "merchant.order.created", title: "New order",
          body: `Order ${order.order_number} for ${quote.currency} ${(Number(quote.total_minor) / 100).toFixed(2)} is waiting for your team.`,
          data: { orderId: order.id }
        }, client);
      }
      await client.query(
        "INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload) VALUES ('order.created', 'order', $1, $2)",
        [order.id, JSON.stringify({ orderId: order.id, userId: input.userId, totalMinor: Number(quote.total_minor), currency: quote.currency })]
      );
      await this.audit.record({ actorUserId: input.userId, action: "order.created", entityType: "order", entityId: order.id, requestId: input.requestId, ipHash: input.ipHash, metadata: { totalMinor: Number(quote.total_minor), currency: quote.currency } }, client);
      const detail = await this.loadDetail(client, order.id, { userId: input.userId, roles: ["customer"] });
      await client.query(
        `INSERT INTO idempotency_records (user_id, idempotency_key, request_path, response_status, response_body)
         VALUES ($1,$2,'/v1/orders',201,$3)`,
        [input.userId, input.idempotencyKey, JSON.stringify(detail)]
      );
      return detail;
    });
    if (createdOrder && this.redis) {
      void this.redis.publish("app:realtime", {
        userId: input.userId,
        type: "order.created",
        data: { orderId: detail.id, status: detail.status }
      });
    }
    if (redeemedPromotion && this.redis) {
      void this.redis.publish("app:realtime", {
        userId: input.userId,
        type: "offers.changed",
        data: {}
      });
    }
    return detail;
  }

  async list(input: Readonly<{
    userId: string;
    status?: string | undefined;
    bucket?: string | undefined;
    limit: number;
    offset: number;
    cursor?: string | undefined;
  }>): Promise<{ items: OrderSummaryRecord[]; total: number; counts: OrderListCounts; nextCursor: string | null }> {
    const bucket = parseBucket(input.bucket);
    const cursor = decodeKeysetCursor(input.cursor);
    const baseParams: unknown[] = [input.userId];
    let baseFilter = "";
    if (input.status) {
      baseParams.push(input.status);
      baseFilter = `AND o.status = $${baseParams.length}`;
    } else if (bucket !== "all") {
      baseParams.push(orderStatusesForBucket(bucket));
      baseFilter = `AND o.status = ANY($${baseParams.length}::text[])`;
    }
    const [count, counts] = await Promise.all([
      this.database.query<{ count: string }>(`SELECT count(*)::text AS count FROM orders o WHERE o.user_id = $1 ${baseFilter}`, baseParams),
      this.database.query<{
        all: string; active: string; past: string; cancelled: string; failed: string;
      }>(
        `SELECT count(*)::text AS all,
                count(*) FILTER (WHERE o.status = ANY($2::text[]))::text AS active,
                count(*) FILTER (WHERE o.status = ANY($3::text[]))::text AS past,
                count(*) FILTER (WHERE o.status = ANY($4::text[]))::text AS cancelled,
                count(*) FILTER (WHERE o.status = ANY($5::text[]))::text AS failed
         FROM orders o WHERE o.user_id = $1`,
        [
          input.userId,
          [...ACTIVE_ORDER_STATUSES],
          [...PAST_ORDER_STATUSES],
          [...CANCELLED_ORDER_STATUSES],
          [...FAILED_ORDER_STATUSES]
        ]
      )
    ]);
    const listParams = [...baseParams];
    let listFilter = baseFilter;
    if (cursor) {
      listParams.push(cursor.createdAt, cursor.id);
      const timeParam = listParams.length - 1;
      const idParam = listParams.length;
      listFilter += ` AND (o.created_at < $${timeParam}::timestamptz OR (o.created_at = $${timeParam}::timestamptz AND o.id < $${idParam}::uuid))`;
    }
    listParams.push(Math.min(Math.max(input.limit, 1), 50), cursor ? 0 : Math.max(input.offset, 0));
    const result = await this.database.query<{ id: string; order_number: string; status: string; payment_status: string; currency: string; total_minor: string; merchant_name: string; item_count: string; delivery_estimate_minutes: number | null; created_at: Date; updated_at: Date }>(
      `SELECT o.id, o.order_number, o.status, o.payment_status, o.currency, o.total_minor,
              COALESCE(o.merchant_name_snapshot, m.display_name) AS merchant_name,
              (SELECT COALESCE(sum(oi.quantity), 0)::text FROM order_items oi WHERE oi.order_id = o.id) AS item_count,
              o.delivery_estimate_minutes,
              o.created_at, o.updated_at
       FROM orders o JOIN merchants m ON m.id = o.merchant_id
       WHERE o.user_id = $1 ${listFilter}
       ORDER BY o.created_at DESC, o.id DESC LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
      listParams
    );
    const countRow = counts.rows[0];
    const lastRow = result.rows[result.rows.length - 1];
    return {
      items: result.rows.map((row) => ({
        id: row.id, orderNumber: row.order_number, status: row.status, paymentStatus: row.payment_status,
        currency: row.currency, totalMinor: Number(row.total_minor), merchantName: row.merchant_name,
        itemCount: Number(row.item_count), deliveryEstimateMinutes: row.delivery_estimate_minutes,
        createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString()
      })),
      total: Number(count.rows[0]?.count ?? "0"),
      nextCursor: lastRow ? encodeKeysetCursor(lastRow) : null,
      counts: {
        all: Number(countRow?.all ?? "0"),
        active: Number(countRow?.active ?? "0"),
        past: Number(countRow?.past ?? "0"),
        cancelled: Number(countRow?.cancelled ?? "0"),
        failed: Number(countRow?.failed ?? "0")
      }
    };
  }

  async detail(orderId: string, viewer: OrderViewer): Promise<OrderDetailRecord> {
    return this.database.withTransaction(async (client) => this.loadDetail(client, orderId, viewer));
  }

  /**
   * Order-scoped courier profile for the customer (and other participants).
   * Personal details are only returned to someone who can already see the
   * order, and live location is only exposed while the assignment is active.
   */
  async courierProfile(orderId: string, viewer: OrderViewer): Promise<OrderCourierProfileRecord> {
    const result = await this.database.query<{
      order_id: string; order_status: string; customer_user_id: string;
      assignment_id: string | null; assignment_status: string | null; accepted_at: Date | null; picked_up_at: Date | null; delivered_at: Date | null;
      courier_user_id: string | null; display_name: string | null; phone_e164: string | null; user_avatar_url: string | null; user_created_at: Date | null;
      profile_avatar_url: string | null; full_name: string | null; vehicle_type: string | null; vehicle_plate: string | null; vehicle_model: string | null;
      verification_status: string | null; completed_deliveries: number | null; approved_at: Date | null;
      latitude: number | null; longitude: number | null; last_seen_at: Date | null; is_merchant: boolean;
    }>(
      `SELECT o.id AS order_id, o.status AS order_status, o.user_id AS customer_user_id,
              da.id AS assignment_id, da.status AS assignment_status, da.accepted_at, da.picked_up_at, da.delivered_at,
              u.id AS courier_user_id, u.display_name, u.phone_e164, u.avatar_url AS user_avatar_url, u.created_at AS user_created_at,
              cp.avatar_url AS profile_avatar_url, COALESCE(cp.full_name, u.display_name) AS full_name,
              cp.vehicle_type, cp.vehicle_plate, cp.vehicle_model, cp.status AS verification_status,
              cp.completed_deliveries, cp.approved_at,
              ST_Y(ca.last_location::geometry) AS latitude, ST_X(ca.last_location::geometry) AS longitude, ca.last_seen_at,
              EXISTS (SELECT 1 FROM merchant_members mm
                       WHERE mm.merchant_id = o.merchant_id AND mm.user_id = $2 AND mm.is_active = true) AS is_merchant
         FROM orders o
         LEFT JOIN delivery_assignments da ON da.order_id = o.id
              AND da.status IN ('accepted','arrived_pickup','picked_up','delivered')
         LEFT JOIN users u ON u.id = da.courier_user_id
         LEFT JOIN courier_profiles cp ON cp.user_id = u.id
         LEFT JOIN courier_availability ca ON ca.courier_user_id = u.id
        WHERE o.id = $1
        ORDER BY da.created_at DESC NULLS LAST
        LIMIT 1`,
      [orderId, viewer.userId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Order not found.");
    const isOwner = row.customer_user_id === viewer.userId;
    const isCourier = row.courier_user_id === viewer.userId;
    const roles = Array.isArray(viewer.roles) ? viewer.roles : [];
    const isStaff = roles.some((role) => ["admin", "support", "operations"].includes(role));
    if (!isOwner && !row.is_merchant && !isCourier && !isStaff) throw new NotFoundException("Order not found.");
    if (!row.courier_user_id || !row.assignment_id) {
      return { orderId, orderStatus: row.order_status, assignment: null, courier: null };
    }
    const activeAssignment = ["accepted", "arrived_pickup", "picked_up"].includes(row.assignment_status ?? "");
    const lastSeen = row.last_seen_at;
    const online = lastSeen !== null && Date.now() - lastSeen.getTime() < 120_000;
    // Reviews are read through the same order-scoped authorization boundary so
    // the public review listing (which includes order numbers) is not needed.
    const [reviewSummary, reviewItems] = await Promise.all([
      this.database.query<{ average: string; count: number }>(
        `SELECT COALESCE(round(avg(rating)::numeric, 2), 0)::text AS average, count(*)::int AS count
           FROM party_reviews
          WHERE subject_type = 'courier' AND subject_user_id = $1 AND is_hidden = false`,
        [row.courier_user_id]
      ),
      this.database.query<{
        id: string; rating: number; comment: string | null; created_at: Date;
        author_name: string | null; author_avatar_url: string | null;
      }>(
        `SELECT pr.id, pr.rating, pr.comment, pr.created_at,
                au.display_name AS author_name, au.avatar_url AS author_avatar_url
           FROM party_reviews pr
           JOIN users au ON au.id = pr.author_user_id
          WHERE pr.subject_type = 'courier' AND pr.subject_user_id = $1 AND pr.is_hidden = false
          ORDER BY pr.created_at DESC LIMIT 10`,
        [row.courier_user_id]
      )
    ]);
    const reviewAverage = Number(reviewSummary.rows[0]?.average ?? 0);
    const reviewCount = reviewSummary.rows[0]?.count ?? 0;
    return {
      orderId,
      orderStatus: row.order_status,
      assignment: {
        id: row.assignment_id,
        status: row.assignment_status ?? "unknown",
        acceptedAt: row.accepted_at?.toISOString() ?? null,
        pickedUpAt: row.picked_up_at?.toISOString() ?? null,
        deliveredAt: row.delivered_at?.toISOString() ?? null
      },
      courier: {
        userId: row.courier_user_id,
        displayName: row.full_name,
        avatarUrl: row.user_avatar_url ?? row.profile_avatar_url,
        ratingAverage: reviewAverage,
        ratingCount: reviewCount,
        verification: {
          status: row.verification_status,
          verified: row.verification_status === "approved",
          approvedAt: row.approved_at?.toISOString() ?? null
        },
        completedDeliveries: row.completed_deliveries ?? 0,
        memberSince: (row.user_created_at ?? new Date()).toISOString(),
        vehicle: {
          type: row.vehicle_type,
          // The plate identifies the vehicle at the door; only order
          // participants reach this payload.
          plate: row.vehicle_plate,
          model: row.vehicle_model
        },
        // Only order participants reach this branch, so the assigned courier's
        // contact number is operationally appropriate here.
        contact: { phoneE164: row.phone_e164, chatAvailable: true },
        reviews: {
          average: reviewAverage,
          count: reviewCount,
          items: reviewItems.rows.map((review) => ({
            id: review.id,
            rating: review.rating,
            comment: review.comment,
            authorName: review.author_name,
            authorAvatarUrl: review.author_avatar_url,
            createdAt: review.created_at.toISOString()
          }))
        },
        live: {
          active: activeAssignment,
          status: row.assignment_status ?? "unknown",
          online,
          lastSeenAt: lastSeen?.toISOString() ?? null,
          location: activeAssignment && row.latitude !== null && row.longitude !== null
            ? { latitude: Number(row.latitude), longitude: Number(row.longitude) }
            : null
        }
      }
    };
  }

  async cancel(input: Readonly<{ orderId: string; userId: string; reason: string; requestId: string | null; ipHash: string | null }>): Promise<OrderDetailRecord> {
    await this.database.withTransaction(async (client) => {
      const orderResult = await client.query<OrderRow & { accepted_at: Date | null; courier_picked_up_at: Date | null }>(
        `SELECT o.*, da.picked_up_at AS courier_picked_up_at,
                COALESCE(o.merchant_name_snapshot, m.display_name) AS merchant_name
         FROM orders o JOIN merchants m ON m.id = o.merchant_id
         LEFT JOIN delivery_assignments da ON da.order_id = o.id AND da.status IN ('accepted','arrived_pickup','picked_up')
         WHERE o.id = $1 AND o.user_id = $2 FOR UPDATE OF o`,
        [input.orderId, input.userId]
      );
      const order = orderResult.rows[0];
      if (!order) throw new NotFoundException("Order not found.");
      const decision = decideCancellation({
        status: order.status as OrderStatus,
        paymentStatus: order.payment_status as "UNPAID" | "PENDING" | "PAID" | "PARTIALLY_REFUNDED" | "REFUNDED" | "FAILED",
        orderCreatedAt: order.created_at,
        merchantAcceptedAt: order.accepted_at,
        courierPickedUpAt: order.courier_picked_up_at,
        now: new Date(),
        freeCancellationWindowSeconds: 120
      });
      if (!decision.allowed) throw new ConflictException(decision.reason);
      if (!canTransition("MERCHANT_DELIVERY", order.status as OrderStatus, "CANCELLED")) throw new ConflictException("This order cannot be cancelled in its current state.");
      await client.query("UPDATE orders SET status = 'CANCELLED', cancellation_reason = $2, cancelled_at = now(), version = version + 1 WHERE id = $1", [order.id, input.reason]);
      await client.query("UPDATE business_purchase_orders SET status = 'cancelled', delivery_assignment_id = NULL WHERE delivery_order_id = $1 AND status IN ('accepted','dispatching','shipping')", [order.id]);
      const items = await client.query<{ product_id: string | null; quantity: number; options: unknown }>("SELECT product_id, quantity, options FROM order_items WHERE order_id = $1", [order.id]);
      for (const item of items.rows) {
        if (item.product_id) await this.restockLine(client, item.product_id, item.quantity, item.options);
      }
      await client.query("UPDATE delivery_assignments SET status = 'cancelled', cancelled_at = now(), cancellation_reason = $2 WHERE order_id = $1 AND status IN ('offered','accepted','arrived_pickup')", [order.id, "Customer cancelled"]);
      await client.query("UPDATE dispatch_offers SET status = 'cancelled', responded_at = now() WHERE order_id = $1 AND status = 'pending'", [order.id]);
      await this.insertEvent(client, order.id, order.status, "CANCELLED", input.userId, decision.reason);
      let refundId: string | null = null;
      if (order.payment_status === "PAID" || order.payment_status === "PARTIALLY_REFUNDED") {
        const payment = await client.query<{ id: string; amount_minor: string }>("SELECT id, amount_minor FROM payments WHERE order_id = $1 AND status = 'SUCCEEDED' ORDER BY created_at DESC LIMIT 1", [order.id]);
        if (payment.rows[0]) {
          const refund = await client.query<{ id: string }>(
            `INSERT INTO refunds (payment_id, order_id, amount_minor, currency, status, reason, requested_by, provider_merchant_reference)
             VALUES ($1,$2,$3,$4,'PENDING',$5,$6,$7) RETURNING id`,
            [payment.rows[0].id, order.id, payment.rows[0].amount_minor, order.currency, input.reason, input.userId, `RF-${randomUUID().replace(/-/g, "").slice(0, 16).toUpperCase()}`]
          );
          refundId = refund.rows[0]?.id ?? null;
          await client.query("UPDATE orders SET status = 'REFUND_PENDING', version = version + 1 WHERE id = $1", [order.id]);
          await this.insertEvent(client, order.id, "CANCELLED", "REFUND_PENDING", input.userId, "Refund requested");
        }
      }
      await this.notifications.create({
        userId: order.user_id, type: "order.cancelled", title: "Order cancelled",
        body: refundId ? `Order ${order.order_number} was cancelled. A refund is pending review.` : `Order ${order.order_number} was cancelled.`,
        data: { orderId: order.id, refundId }
      }, client);
      await client.query("INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload) VALUES ('order.cancelled','order',$1,$2)", [order.id, JSON.stringify({ orderId: order.id, refundId })]);
      await this.audit.record({ actorUserId: input.userId, action: "order.cancelled", entityType: "order", entityId: order.id, requestId: input.requestId, ipHash: input.ipHash, metadata: { reason: input.reason, refundId } }, client);
    });
    return this.detail(input.orderId, { userId: input.userId, roles: ["customer"] });
  }

  async requestRefund(input: Readonly<{
    orderId: string;
    userId: string;
    reason: string;
    requestId: string | null;
    ipHash: string | null;
  }>): Promise<OrderDetailRecord> {
    await this.database.withTransaction(async (client) => {
      const orderResult = await client.query<OrderRow>(
        `SELECT o.*, COALESCE(o.merchant_name_snapshot, m.display_name) AS merchant_name
         FROM orders o JOIN merchants m ON m.id = o.merchant_id
         WHERE o.id = $1 AND o.user_id = $2 FOR UPDATE OF o`,
        [input.orderId, input.userId]
      );
      const order = orderResult.rows[0];
      if (!order) throw new NotFoundException("Order not found.");
      if (!["PAID", "PARTIALLY_REFUNDED"].includes(order.payment_status)) {
        throw new ConflictException("This order has no captured payment to refund. Report the delivery issue instead.");
      }
      if (["PENDING_CONFIRMATION", "AWAITING_PAYMENT"].includes(order.status)) {
        throw new ConflictException("Finish payment before requesting a refund.");
      }
      const existing = await client.query<{ status: string }>(
        "SELECT status FROM refunds WHERE order_id = $1 ORDER BY created_at DESC",
        [order.id]
      );
      if (existing.rows.some((refund) => ["PENDING", "APPROVED", "PROCESSING"].includes(refund.status))) {
        throw new ConflictException("A refund for this order is already under review.");
      }
      const payment = await client.query<{ id: string; amount_minor: string }>(
        "SELECT id, amount_minor FROM payments WHERE order_id = $1 AND status IN ('SUCCEEDED','PARTIALLY_REFUNDED') ORDER BY created_at DESC LIMIT 1",
        [order.id]
      );
      if (!payment.rows[0]) throw new ConflictException("No captured payment was found for this order.");
      const alreadyRefunded = await client.query<{ amount: string }>(
        `SELECT COALESCE(sum(amount_minor), 0)::text AS amount FROM refunds
         WHERE order_id = $1 AND status IN ('APPROVED','PROCESSING','SUCCEEDED')`,
        [order.id]
      );
      const refundable = Number(payment.rows[0].amount_minor) - Number(alreadyRefunded.rows[0]?.amount ?? "0");
      if (refundable <= 0) throw new ConflictException("This order has already been fully refunded.");
      const refund = await client.query<{ id: string }>(
        `INSERT INTO refunds (payment_id, order_id, amount_minor, currency, status, reason, requested_by, provider_merchant_reference)
         VALUES ($1,$2,$3,$4,'PENDING',$5,$6,$7) RETURNING id`,
        [
          payment.rows[0].id,
          order.id,
          refundable,
          order.currency,
          input.reason,
          input.userId,
          `RF-${randomUUID().replace(/-/g, "").slice(0, 16).toUpperCase()}`
        ]
      );
      const refundId = refund.rows[0]?.id ?? null;
      await this.notifications.create({
        userId: order.user_id,
        type: "order.refund_requested",
        title: "Refund request received",
        body: `Your refund request for order ${order.order_number} is under review.`,
        data: { orderId: order.id, refundId }
      }, client);
      await client.query(
        "INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload) VALUES ('order.refund_requested','order',$1,$2)",
        [order.id, JSON.stringify({ orderId: order.id, refundId, amountMinor: refundable })]
      );
      await this.audit.record({
        actorUserId: input.userId,
        action: "order.refund_requested",
        entityType: "order",
        entityId: order.id,
        requestId: input.requestId,
        ipHash: input.ipHash,
        metadata: { reason: input.reason, refundId, amountMinor: refundable }
      }, client);
    });
    return this.detail(input.orderId, { userId: input.userId, roles: ["customer"] });
  }

  async reportIssue(input: Readonly<{
    orderId: string;
    userId: string;
    category: string;
    description: string;
    priority?: string | undefined;
    requestId: string | null;
    ipHash: string | null;
  }>): Promise<OrderIssueRecord> {
    return this.database.withTransaction(async (client) => {
      const orderResult = await client.query<{ id: string; user_id: string; order_number: string; status: string }>(
        "SELECT id, user_id, order_number, status FROM orders WHERE id = $1 AND user_id = $2 FOR UPDATE",
        [input.orderId, input.userId]
      );
      const order = orderResult.rows[0];
      if (!order) throw new NotFoundException("Order not found.");
      if (["CANCELLED", "REFUNDED"].includes(order.status)) {
        throw new ConflictException("A new issue cannot be filed for this order. Contact support if you need more help.");
      }
      const open = await client.query<{ count: string }>(
        "SELECT count(*)::text AS count FROM order_issues WHERE order_id = $1 AND status IN ('OPEN','UNDER_REVIEW')",
        [order.id]
      );
      if (Number(open.rows[0]?.count ?? "0") >= 3) {
        throw new ConflictException("You already have open issues for this order. Our team is reviewing them.");
      }
      const result = await client.query<{
        id: string; category: string; description: string; status: string; priority: string;
        resolution: string | null; refund_id: string | null; created_at: Date; updated_at: Date; resolved_at: Date | null;
      }>(
        `INSERT INTO order_issues (order_id, user_id, category, description, priority)
         VALUES ($1,$2,$3,$4,$5)
         RETURNING id, category, description, status, priority, resolution, refund_id, created_at, updated_at, resolved_at`,
        [order.id, input.userId, input.category, input.description, input.priority ?? "NORMAL"]
      );
      const issue = result.rows[0];
      if (!issue) throw new Error("Issue creation failed.");
      await this.notifications.create({
        userId: order.user_id,
        type: "order.issue_reported",
        title: "Issue reported",
        body: `We received your report for order ${order.order_number}. Support will follow up.`,
        data: { orderId: order.id, issueId: issue.id }
      }, client);
      await client.query(
        "INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload) VALUES ('order.issue_reported','order',$1,$2)",
        [order.id, JSON.stringify({ orderId: order.id, issueId: issue.id, category: input.category })]
      );
      await this.audit.record({
        actorUserId: input.userId,
        action: "order.issue_reported",
        entityType: "order",
        entityId: order.id,
        requestId: input.requestId,
        ipHash: input.ipHash,
        metadata: { issueId: issue.id, category: input.category, priority: input.priority ?? "NORMAL" }
      }, client);
      return {
        id: issue.id,
        category: issue.category,
        description: issue.description,
        status: issue.status as OrderIssueRecord["status"],
        priority: issue.priority,
        resolution: issue.resolution,
        refundId: issue.refund_id,
        createdAt: issue.created_at.toISOString(),
        updatedAt: issue.updated_at.toISOString(),
        resolvedAt: issue.resolved_at?.toISOString() ?? null
      };
    });
  }

  async listIssues(orderId: string, viewer: OrderViewer): Promise<readonly OrderIssueRecord[]> {
    return (await this.detail(orderId, viewer)).issues;
  }

  async adminListIssues(input: Readonly<{ status?: string | undefined; limit: number; offset: number }>) {
    const result = await this.database.query(
      `SELECT i.id, i.order_id, i.category, i.description, i.status, i.priority, i.resolution, i.refund_id,
              i.assigned_to, i.created_at, i.updated_at, i.resolved_at, o.order_number, u.phone_e164 AS customer_phone
       FROM order_issues i
       JOIN orders o ON o.id = i.order_id
       JOIN users u ON u.id = i.user_id
       WHERE ($1::text IS NULL OR i.status = $1)
       ORDER BY CASE i.priority WHEN 'URGENT' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'NORMAL' THEN 2 ELSE 3 END, i.created_at ASC
       LIMIT $2 OFFSET $3`,
      [input.status ?? null, input.limit, input.offset]
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id as string,
        orderId: row.order_id as string,
        orderNumber: row.order_number as string,
        category: row.category as string,
        description: row.description as string,
        status: row.status as string,
        priority: row.priority as string,
        resolution: row.resolution as string | null,
        refundId: row.refund_id as string | null,
        assignedTo: row.assigned_to as string | null,
        customerPhone: row.customer_phone as string | null,
        createdAt: (row.created_at as Date).toISOString(),
        updatedAt: (row.updated_at as Date).toISOString(),
        resolvedAt: (row.resolved_at as Date | null)?.toISOString() ?? null
      }))
    };
  }

  async resolveIssue(input: Readonly<{
    issueId: string;
    actorUserId: string;
    status: "OPEN" | "UNDER_REVIEW" | "RESOLVED" | "REJECTED";
    resolution?: string | undefined;
    requestId: string | null;
    ipHash: string | null;
  }>): Promise<{ id: string; status: string }> {
    return this.database.withTransaction(async (client) => {
      const issue = await client.query<{ id: string; order_id: string; user_id: string; status: string }>(
        "SELECT id, order_id, user_id, status FROM order_issues WHERE id = $1 FOR UPDATE",
        [input.issueId]
      );
      const row = issue.rows[0];
      if (!row) throw new NotFoundException("Issue not found.");
      if ((input.status === "RESOLVED" || input.status === "REJECTED") && !input.resolution?.trim()) {
        throw new BadRequestException("A resolution note is required to close an issue.");
      }
      await client.query(
        `UPDATE order_issues
         SET status = $2, resolution = COALESCE($3, resolution), assigned_to = $4,
             resolved_at = CASE WHEN $2 IN ('RESOLVED','REJECTED') THEN now() ELSE NULL END
         WHERE id = $1`,
        [input.issueId, input.status, input.resolution ?? null, input.actorUserId]
      );
      await this.notifications.create({
        userId: row.user_id,
        type: "order.issue_updated",
        title: input.status === "RESOLVED" ? "Issue resolved" : input.status === "REJECTED" ? "Issue update" : "Issue under review",
        body: input.resolution?.trim() || `Your order issue is now ${input.status.toLowerCase().replace(/_/g, " ")}.`,
        data: { orderId: row.order_id, issueId: input.issueId }
      }, client);
      await this.audit.record({
        actorUserId: input.actorUserId,
        action: "order.issue_updated",
        entityType: "order_issue",
        entityId: input.issueId,
        requestId: input.requestId,
        ipHash: input.ipHash,
        metadata: { status: input.status, resolution: input.resolution ?? null }
      }, client);
      return { id: input.issueId, status: input.status };
    });
  }

  async merchantTransition(input: Readonly<{ orderId: string; actorUserId: string; action: "accept" | "prepare" | "ready" | "reject" | "collected" | "picked_up"; reason?: string | undefined; pickupCode?: string | undefined; requestId: string | null; ipHash: string | null }>): Promise<OrderDetailRecord> {
    await this.database.withTransaction(async (client) => {
      const order = await this.lockMerchantOrder(client, input.orderId, input.actorUserId);
      if (input.action === "collected") {
        if (order.fulfillment_type !== "pickup") throw new ConflictException("Only a pickup order can be marked collected by the merchant.");
        if (order.status === "DELIVERED") return;
        if (!canTransition("MERCHANT_DELIVERY", order.status as OrderStatus, "DELIVERED", "pickup")) {
          throw new ConflictException("This pickup order is not ready to be collected.");
        }
        const pickupCode = input.pickupCode?.trim() ?? "";
        if (!/^\d{6}$/.test(pickupCode) || !order.delivery_otp_hash || !this.matchesCode(pickupCode, order.delivery_otp_hash)) {
          throw new BadRequestException("Enter the correct 6-digit pickup code shown in the customer's app.");
        }
        await client.query(
          "UPDATE orders SET status = 'DELIVERED', delivered_at = now(), version = version + 1 WHERE id = $1",
          [order.id]
        );
        await this.awardLoyaltyPoints(client, order.user_id, Number(order.items_subtotal_minor), `order:${order.id}`);
        await this.insertEvent(client, order.id, order.status, "DELIVERED", input.actorUserId, "Merchant confirmed customer pickup");
        await this.notifications.create({
          userId: order.user_id, type: "order.delivered", title: "Order collected",
          body: `You collected order ${order.order_number} from the merchant.`, data: { orderId: order.id, status: "DELIVERED", fulfillmentType: "pickup" }
        }, client);
        await client.query(
          "INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload) VALUES ('order.status_changed','order',$1,$2)",
          [order.id, JSON.stringify({ orderId: order.id, status: "DELIVERED", fulfillmentType: "pickup" })]
        );
        await this.audit.record({
          actorUserId: input.actorUserId, action: "merchant.order_collected", entityType: "order", entityId: order.id,
          requestId: input.requestId, ipHash: input.ipHash, metadata: { from: order.status, to: "DELIVERED", fulfillmentType: "pickup" }
        }, client);
        return;
      }
      const target: OrderStatus = input.action === "accept" ? "ACCEPTED_BY_MERCHANT" : input.action === "prepare" ? "PREPARING" : input.action === "ready" ? "READY_FOR_PICKUP" : input.action === "picked_up" ? "PICKED_UP" : "CANCELLED";
      if (input.action === "reject") {
        if (["PICKED_UP", "IN_TRANSIT", "DELIVERED", "CANCELLED", "REFUNDED", "REFUND_PENDING"].includes(order.status)) throw new ConflictException("This order can no longer be rejected.");
      } else if (input.action === "picked_up") {
        if (order.fulfillment_type !== "delivery") throw new ConflictException("Only a delivery order can be handed to a courier.");
        if (!canTransition("MERCHANT_DELIVERY", order.status as OrderStatus, target, "delivery")) {
          throw new ConflictException(`Cannot ${input.action} an order that is ${order.status}.`);
        }
      } else if (!canTransition("MERCHANT_DELIVERY", order.status as OrderStatus, target)) {
        throw new ConflictException(`Cannot ${input.action} an order that is ${order.status}.`);
      }
      if (input.action === "reject" && !input.reason?.trim()) throw new BadRequestException("A rejection reason is required.");
      if (input.action === "picked_up") {
        await client.query(
          `UPDATE delivery_assignments SET status = 'picked_up', picked_up_at = now(), updated_at = now()
           WHERE order_id = $1 AND status IN ('accepted','arrived_pickup')`,
          [order.id]
        );
      }
      await client.query(
        `UPDATE orders SET status = $2, version = version + 1,
           accepted_at = CASE WHEN $2 = 'ACCEPTED_BY_MERCHANT' THEN now() ELSE accepted_at END,
           cancellation_reason = CASE WHEN $2 = 'CANCELLED' THEN $3 ELSE cancellation_reason END
         WHERE id = $1`,
        [order.id, target, input.reason ?? null]
      );
      if (input.action === "reject") {
        await client.query("UPDATE business_purchase_orders SET status = 'cancelled', delivery_assignment_id = NULL WHERE delivery_order_id = $1 AND status IN ('accepted','dispatching','shipping')", [order.id]);
        const items = await client.query<{ product_id: string | null; quantity: number }>("SELECT product_id, quantity FROM order_items WHERE order_id = $1", [order.id]);
        for (const item of items.rows) {
          if (item.product_id) await client.query("UPDATE inventory SET quantity_available = quantity_available + $2 WHERE product_id = $1", [item.product_id, item.quantity]);
        }
        await client.query("UPDATE delivery_assignments SET status = 'cancelled', cancelled_at = now(), cancellation_reason = $2 WHERE order_id = $1 AND status IN ('offered','accepted','arrived_pickup')", [order.id, "Merchant rejected"]);
        await client.query("UPDATE dispatch_offers SET status = 'cancelled', responded_at = now() WHERE order_id = $1 AND status = 'pending'", [order.id]);
      }
      await this.insertEvent(client, order.id, order.status, target, input.actorUserId, input.reason ?? `Merchant ${input.action}`);
      await this.notifications.create({
        userId: order.user_id, type: `order.${target.toLowerCase()}`, title: "Order update",
        body: `Order ${order.order_number} is now ${labelStatus(target)}.`, data: { orderId: order.id, status: target }
      }, client);
      await client.query("INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload) VALUES ('order.status_changed','order',$1,$2)", [order.id, JSON.stringify({ orderId: order.id, status: target })]);
      await this.audit.record({ actorUserId: input.actorUserId, action: `merchant.order_${input.action}`, entityType: "order", entityId: order.id, requestId: input.requestId, ipHash: input.ipHash, metadata: { from: order.status, to: target } }, client);
    });
    return this.detail(input.orderId, { userId: input.actorUserId, roles: ["merchant_staff"] });
  }

  async courierTransition(input: Readonly<{
    orderId: string;
    courierUserId: string;
    action: CourierAction;
    proofCode?: string | undefined;
    proofStorageKey?: string | undefined;
    recipientName?: string | undefined;
    notes?: string | undefined;
    failureReason?: FailureReasonCode | undefined;
    returnRequired?: boolean | undefined;
    requestId: string | null;
    ipHash: string | null;
    idempotencyKey?: string | undefined;
  }>): Promise<OrderDetailRecord> {
    if (input.idempotencyKey && !/^[A-Za-z0-9_-]{16,128}$/.test(input.idempotencyKey)) {
      throw new BadRequestException("A valid Idempotency-Key header is required.");
    }
    const requestPath = `/v1/courier/deliveries/${input.orderId}/${input.action}`;
    return this.database.withTransaction(async (client) => {
      if (input.idempotencyKey) {
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`courier:${input.courierUserId}:${input.idempotencyKey}`]);
        const existing = await client.query<{ request_path: string; response_body: OrderDetailRecord }>(
          "SELECT request_path, response_body FROM idempotency_records WHERE user_id = $1 AND idempotency_key = $2",
          [input.courierUserId, input.idempotencyKey]
        );
        if (existing.rows[0]) {
          if (existing.rows[0].request_path !== requestPath) throw new ConflictException("This operation ID was already used for a different request.");
          return existing.rows[0].response_body;
        }
      }
      const orderResult = await client.query<OrderRow>(
        `SELECT o.*, COALESCE(o.merchant_name_snapshot, m.display_name) AS merchant_name
         FROM orders o JOIN merchants m ON m.id = o.merchant_id
         WHERE o.id = $1 FOR UPDATE OF o`,
        [input.orderId]
      );
      const order = orderResult.rows[0];
      if (!order) throw new NotFoundException("Order not found.");
      const assignment = await client.query<{ id: string; status: string; return_required: boolean; return_status: string }>(
        `SELECT id, status, return_required, return_status FROM delivery_assignments
         WHERE order_id = $1 AND courier_user_id = $2
           AND status IN ('accepted','arrived_pickup','picked_up','failed')
         ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [order.id, input.courierUserId]
      );
      const active = assignment.rows[0];
      if (!active) throw new ForbiddenException("You are not assigned to this delivery.");

      const allowed = allowedCourierActions({
        assignmentStatus: active.status,
        orderStatus: order.status,
        returnRequired: active.return_required,
        returnStatus: active.return_status
      });
      if (!allowed.includes(input.action)) {
        throw new ConflictException(this.actionConflictMessage(input.action, order.status, active.status, allowed));
      }

      if (input.action === "returned") {
        const returnNotes = input.notes?.trim() || null;
        await client.query(
          `UPDATE delivery_assignments SET return_status = 'completed', return_confirmed_at = now(), return_notes = $2, updated_at = now() WHERE id = $1`,
          [active.id, returnNotes]
        );
        await this.insertEvent(client, order.id, order.status, order.status, input.courierUserId, returnNotes ? `Returned to merchant: ${returnNotes}` : "Returned to merchant");
        await this.notifications.create({
          userId: order.user_id, type: "order.returned", title: "Return completed",
          body: `Order ${order.order_number} was returned to the merchant.`, data: { orderId: order.id, status: order.status }
        }, client);
        await this.audit.record({ actorUserId: input.courierUserId, action: "courier.returned", entityType: "order", entityId: order.id, requestId: input.requestId, ipHash: input.ipHash, metadata: { assignmentId: active.id, notes: returnNotes } }, client);
        const detail = await this.loadDetail(client, input.orderId, { userId: input.courierUserId, roles: ["courier"] });
        if (input.idempotencyKey) {
          await client.query(
            `INSERT INTO idempotency_records (user_id, idempotency_key, request_path, response_status, response_body)
             VALUES ($1,$2,$3,200,$4)`,
            [input.courierUserId, input.idempotencyKey, requestPath, JSON.stringify(detail)]
          );
        }
        return detail;
      }

      const target: OrderStatus =
        input.action === "arrived_pickup" ? "COURIER_ARRIVING_PICKUP" :
        input.action === "picked_up" ? "PICKED_UP" :
        input.action === "in_transit" ? "IN_TRANSIT" :
        input.action === "delivered" ? "DELIVERED" : "FAILED";
      if (!canTransition(order.kind, order.status as OrderStatus, target)) throw new ConflictException(`Cannot move this order from ${order.status} to ${target}.`);

      const proofMode = effectiveProofMode({ proofMode: order.delivery_proof_mode, proofRequired: order.delivery_proof_required });
      const proofNotes = input.notes?.trim() || null;
      let proofType: string | null = null;
      let proofStorageKey: string | null = null;
      let recipientName: string | null = null;
      if (input.action === "delivered") {
        if (proofMode === "otp" || proofMode === "qr") {
          const raw = input.proofCode?.trim() ?? "";
          let code = raw;
          if (proofMode === "qr") {
            const parsed = parseQrPayload(raw);
            if (!parsed || (parsed.orderId !== "" && parsed.orderId !== order.id)) {
              throw new BadRequestException("Scan a valid delivery QR code for this order.");
            }
            code = parsed.code;
          }
          if (!/^\d{4,12}$/.test(code)) {
            throw new BadRequestException(proofMode === "qr" ? "Scan a valid delivery QR code." : "Enter the delivery verification code.");
          }
          if (!order.delivery_otp_hash || this.hashCode(code) !== order.delivery_otp_hash) {
            throw new BadRequestException("The delivery verification code is incorrect.");
          }
          proofType = proofMode;
        } else if (proofMode === "photo" || proofMode === "signature") {
          const evidence = input.proofStorageKey?.trim() ?? "";
          if (!this.isValidProofEvidence(evidence)) {
            throw new BadRequestException(proofMode === "photo" ? "Capture a delivery photo before completing the delivery." : "Capture the recipient signature before completing the delivery.");
          }
          const signer = input.recipientName?.trim() ?? "";
          if (proofMode === "signature" && signer.length < 2) throw new BadRequestException("Record who signed for the delivery.");
          proofType = proofMode;
          proofStorageKey = evidence;
          recipientName = signer || null;
        } else {
          proofType = "customer_handoff";
          recipientName = input.recipientName?.trim() || null;
        }
      }

      if (input.action === "failed") {
        const reason = input.failureReason ? failureReason(input.failureReason) : undefined;
        if (!reason) throw new BadRequestException("Select a reason for the failed delivery.");
        const failureNotes = input.notes?.trim() ?? "";
        if (reason.requiresNotes && failureNotes.length < 10) throw new BadRequestException("Describe what happened in at least 10 characters.");
        const returnRequired = input.returnRequired ?? reason.requiresReturn;
        await client.query(
          `UPDATE delivery_assignments SET status = 'failed', cancelled_at = now(), cancellation_reason = $2,
             failure_reason_code = $3, failure_notes = $4, return_required = $5,
             return_status = CASE WHEN $5 THEN 'pending' ELSE 'not_required' END, updated_at = now()
           WHERE id = $1`,
          [active.id, `${reason.label}${failureNotes ? `: ${failureNotes}` : ""}`, reason.code, failureNotes || null, returnRequired]
        );
        await client.query("UPDATE dispatch_offers SET status = 'cancelled', responded_at = now() WHERE order_id = $1 AND status = 'pending'", [order.id]);
        await client.query("UPDATE courier_availability SET active_order_id = NULL, updated_at = now() WHERE courier_user_id = $1", [input.courierUserId]);
      } else {
        const assignmentStatus = input.action === "arrived_pickup" ? "arrived_pickup" : input.action === "picked_up" ? "picked_up" : input.action === "delivered" ? "delivered" : active.status;
        const assignmentTimeColumn = input.action === "arrived_pickup" ? "arrived_at" : input.action === "picked_up" ? "picked_up_at" : input.action === "delivered" ? "delivered_at" : null;
        await client.query(
          `UPDATE delivery_assignments SET status = $2${assignmentTimeColumn ? `, ${assignmentTimeColumn} = now()` : ""}, updated_at = now() WHERE id = $1`,
          [active.id, assignmentStatus]
        );
      }

      await client.query(
        `UPDATE orders SET status = $2, version = version + 1,
           delivered_at = CASE WHEN $2 = 'DELIVERED' THEN now() ELSE delivered_at END,
           delivery_attempt_count = delivery_attempt_count + CASE WHEN $2 = 'FAILED' THEN 1 ELSE 0 END,
           courier_user_id = $3
         WHERE id = $1`,
        [order.id, target, input.courierUserId]
      );
      if (input.action === "delivered") {
        await client.query("UPDATE business_purchase_orders SET status = 'fulfilled' WHERE delivery_order_id = $1 AND status = 'shipping'", [order.id]);
        await client.query(
          `INSERT INTO delivery_proofs (order_id, assignment_id, proof_type, storage_key, recipient_name, notes, captured_by)
           VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [order.id, active.id, proofType, proofStorageKey, recipientName, proofNotes, input.courierUserId]
        );
        await client.query("UPDATE courier_profiles SET completed_deliveries = completed_deliveries + 1 WHERE user_id = $1", [input.courierUserId]);
        await client.query("UPDATE courier_availability SET active_order_id = NULL, updated_at = now() WHERE courier_user_id = $1", [input.courierUserId]);
        await this.awardLoyaltyPoints(client, order.user_id, Number(order.items_subtotal_minor), `order:${order.id}`);
      }
      await this.insertEvent(
        client,
        order.id,
        order.status,
        target,
        input.courierUserId,
        input.action === "failed"
          ? `Delivery failed (${input.failureReason})${proofNotes ? `: ${proofNotes}` : ""}`
          : proofNotes ?? `Courier ${input.action}`
      );
      await this.notifications.create({
        userId: order.user_id, type: `order.${target.toLowerCase()}`, title: "Delivery update",
        body: `Order ${order.order_number} is now ${labelStatus(target)}.`, data: { orderId: order.id, status: target }
      }, client);
      await client.query("INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload) VALUES ('order.status_changed','order',$1,$2)", [order.id, JSON.stringify({ orderId: order.id, status: target })]);
      await this.audit.record({
        actorUserId: input.courierUserId, action: `courier.${input.action}`, entityType: "order", entityId: order.id,
        requestId: input.requestId, ipHash: input.ipHash,
        metadata: { from: order.status, to: target, assignmentId: active.id, proofMode, proofType, failureReason: input.failureReason ?? null }
      }, client);
      const detail = await this.loadDetail(client, input.orderId, { userId: input.courierUserId, roles: ["courier"] });
      if (input.idempotencyKey) {
        await client.query(
          `INSERT INTO idempotency_records (user_id, idempotency_key, request_path, response_status, response_body)
           VALUES ($1,$2,$3,200,$4)`,
          [input.courierUserId, input.idempotencyKey, requestPath, JSON.stringify(detail)]
        );
      }
      return detail;
    }).then(async (detail) => {
      if (input.action === "failed" || input.action === "delivered") {
        await this.redis?.del(courierAvailabilityKey(input.courierUserId));
      }
      return detail;
    });
  }

  private actionConflictMessage(action: CourierAction, orderStatus: string, assignmentStatus: string, allowed: readonly CourierAction[]): string {
    if (assignmentStatus === "failed") return "This delivery is closed. Confirm the merchant return if one is pending.";
    if (assignmentStatus === "delivered") return "This delivery is already complete.";
    if (assignmentStatus === "cancelled") return "This delivery was cancelled and can no longer be updated.";
    if (action === "picked_up" && assignmentStatus !== "arrived_pickup") return "Confirm arrival at the merchant before confirming pickup.";
    if (action === "in_transit" && assignmentStatus !== "picked_up") return "Confirm pickup before starting the delivery.";
    if (action === "delivered" && assignmentStatus !== "picked_up") return "The package has not been picked up yet.";
    if (action === "returned") return "No merchant return is pending for this delivery.";
    if (action === "arrived_pickup") return "Arrival can only be confirmed once the delivery is accepted.";
    return `This action is not allowed from order status ${orderStatus}. Allowed actions: ${allowed.length > 0 ? allowed.join(", ") : "none"}.`;
  }

  private isValidProofEvidence(value: string): boolean {
    if (value.length < 3 || value.length > 700_000) return false;
    if (value.startsWith("data:image/")) return /^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(value);
    return /^[A-Za-z0-9][A-Za-z0-9._/-]{2,499}$/.test(value) && !value.includes("..");
  }

  async confirmHandoff(input: Readonly<{ orderId: string; userId: string; requestId: string | null; ipHash: string | null }>): Promise<OrderDetailRecord> {
    await this.database.withTransaction(async (client) => {
      const row = await this.lockOrder(client, input.orderId);
      if (row.user_id !== input.userId) throw new ForbiddenException("You do not have access to this order.");
      if (row.status === "DELIVERED") return;
      if (row.status !== "IN_TRANSIT" && row.status !== "PICKED_UP") {
        throw new ConflictException("This order is not ready for delivery confirmation yet.");
      }
      const assignment = await client.query<{ id: string; courier_user_id: string; status: string }>(
        `SELECT id, courier_user_id, status FROM delivery_assignments
         WHERE order_id = $1 AND status IN ('accepted','arrived_pickup','picked_up')
         ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [row.id]
      );
      const active = assignment.rows[0];
      if (!active) throw new ConflictException("No active courier assignment was found for this order.");
      const fromStatus = row.status as OrderStatus;
      if (fromStatus === "PICKED_UP") {
        if (!canTransition(row.kind, fromStatus, "IN_TRANSIT") || !canTransition(row.kind, "IN_TRANSIT", "DELIVERED")) {
          throw new ConflictException("This order cannot be confirmed in its current state.");
        }
        await client.query(`UPDATE orders SET status = 'IN_TRANSIT', version = version + 1, courier_user_id = $2 WHERE id = $1`, [row.id, active.courier_user_id]);
        await client.query(`UPDATE delivery_assignments SET status = 'picked_up', updated_at = now() WHERE id = $1`, [active.id]);
        await this.insertEvent(client, row.id, fromStatus, "IN_TRANSIT", input.userId, "Customer confirmed handoff (in transit)");
      } else if (!canTransition(row.kind, fromStatus, "DELIVERED")) {
        throw new ConflictException("This order cannot be confirmed in its current state.");
      }
      await client.query(
        `UPDATE orders SET status = 'DELIVERED', version = version + 1, delivered_at = now(), courier_user_id = $2 WHERE id = $1`,
        [row.id, active.courier_user_id]
      );
      await client.query(`UPDATE delivery_assignments SET status = 'delivered', delivered_at = now(), updated_at = now() WHERE id = $1`, [active.id]);
      await client.query("UPDATE business_purchase_orders SET status = 'fulfilled' WHERE delivery_order_id = $1 AND status = 'shipping'", [row.id]);
      await client.query(
        `INSERT INTO delivery_proofs (order_id, assignment_id, proof_type, storage_key, recipient_name, notes, captured_by)
         VALUES ($1,$2,'customer_handoff',NULL,NULL,$3,$4)`,
        [row.id, active.id, "Customer confirmed receipt in app", input.userId]
      );
      await client.query("UPDATE courier_profiles SET completed_deliveries = completed_deliveries + 1 WHERE user_id = $1", [active.courier_user_id]);
      await client.query("UPDATE courier_availability SET active_order_id = NULL, updated_at = now() WHERE courier_user_id = $1", [active.courier_user_id]);
      await this.awardLoyaltyPoints(client, row.user_id, Number(row.items_subtotal_minor), `order:${row.id}`);
      await this.insertEvent(client, row.id, fromStatus === "PICKED_UP" ? "IN_TRANSIT" : fromStatus, "DELIVERED", input.userId, "Customer confirmed delivery");
      await this.notifications.create({
        userId: row.user_id, type: "order.delivered", title: "Delivery confirmed",
        body: `Order ${row.order_number} was confirmed as delivered.`, data: { orderId: row.id, status: "DELIVERED" }
      }, client);
      await this.notifications.create({
        userId: active.courier_user_id, type: "order.delivered", title: "Customer confirmed delivery",
        body: `Customer confirmed order ${row.order_number} was delivered.`, data: { orderId: row.id, status: "DELIVERED" }
      }, client);
      await client.query("INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload) VALUES ('order.status_changed','order',$1,$2)", [row.id, JSON.stringify({ orderId: row.id, status: "DELIVERED", confirmedBy: "customer" })]);
      await this.audit.record({ actorUserId: input.userId, action: "customer.confirm_handoff", entityType: "order", entityId: row.id, requestId: input.requestId, ipHash: input.ipHash, metadata: { from: fromStatus, to: "DELIVERED", assignmentId: active.id } }, client);
      return active.courier_user_id;
    }).then(async (courierUserId) => {
      if (courierUserId) await this.redis?.del(courierAvailabilityKey(courierUserId));
    });
    return this.detail(input.orderId, { userId: input.userId, roles: ["customer"] });
  }

  async markPaymentSucceeded(orderId: string, paymentId: string, requestId: string | null, existingClient?: PoolClient): Promise<void> {
    if (existingClient) return this.markPaymentSucceededInTransaction(existingClient, orderId, paymentId, requestId);
    await this.database.withTransaction((client) => this.markPaymentSucceededInTransaction(client, orderId, paymentId, requestId));
  }

  private async markPaymentSucceededInTransaction(client: PoolClient, orderId: string, paymentId: string, requestId: string | null): Promise<void> {
      const orderResult = await client.query<OrderRow>(
        `SELECT o.*, COALESCE(o.merchant_name_snapshot, m.display_name) AS merchant_name
         FROM orders o JOIN merchants m ON m.id = o.merchant_id WHERE o.id = $1 FOR UPDATE OF o`,
        [orderId]
      );
      const order = orderResult.rows[0];
      if (!order) throw new NotFoundException("Order not found.");
      await client.query("UPDATE orders SET payment_status = 'PAID', version = version + 1 WHERE id = $1", [order.id]);
      if (order.status === "AWAITING_PAYMENT" && canTransition(order.kind, order.status as OrderStatus, "CONFIRMED")) {
        await client.query("UPDATE orders SET status = 'CONFIRMED' WHERE id = $1", [order.id]);
        await this.insertEvent(client, order.id, order.status, "CONFIRMED", null, "Payment confirmed");
      }
      const financials = await client.query<{ merchant_gross_minor: string; commission_minor: string; courier_earning_minor: string; platform_revenue_minor: string; tax_minor: string; tip_minor: string; currency: string }>(
        "SELECT * FROM order_financials WHERE order_id = $1", [order.id]
      );
      const financial = financials.rows[0];
      if (financial) {
        await this.ledger.post({
          referenceType: "payment", referenceId: paymentId, description: `Payment for ${order.order_number}`,
          lines: [
            { accountCode: "payment_clearing", side: "debit", amountMinor: Number(order.total_minor), currency: order.currency },
            { accountCode: "discount_expense", side: "debit", amountMinor: Number(order.discount_minor), currency: order.currency },
            { accountCode: "merchant_payable", side: "credit", amountMinor: Number(financial.merchant_gross_minor) - Number(financial.commission_minor), currency: order.currency },
            { accountCode: "platform_revenue", side: "credit", amountMinor: Number(financial.platform_revenue_minor), currency: order.currency },
            { accountCode: "courier_payable", side: "credit", amountMinor: Number(financial.courier_earning_minor), currency: order.currency },
            { accountCode: "tax_payable", side: "credit", amountMinor: Number(financial.tax_minor), currency: order.currency },
            { accountCode: "tips_payable", side: "credit", amountMinor: Number(financial.tip_minor), currency: order.currency }
          ]
        }, client);
      }
      await this.notifications.create({
        userId: order.user_id, type: "payment.succeeded", title: "Payment confirmed",
        body: `Payment for order ${order.order_number} was confirmed.`, data: { orderId: order.id, paymentId }
      }, client);
      await this.audit.record({ actorUserId: null, action: "payment.confirmed", entityType: "order", entityId: order.id, requestId, metadata: { paymentId } }, client);
  }

  private async lockOrder(client: PoolClient, orderId: string): Promise<OrderRow> {
    const result = await client.query<OrderRow>(
      `SELECT o.*, COALESCE(o.merchant_name_snapshot, m.display_name) AS merchant_name
       FROM orders o JOIN merchants m ON m.id = o.merchant_id
       WHERE o.id = $1 FOR UPDATE OF o`,
      [orderId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Order not found.");
    return row;
  }

  private async lockMerchantOrder(client: PoolClient, orderId: string, actorUserId: string): Promise<OrderRow> {
    const result = await client.query<OrderRow & { member_role: string }>(
      `SELECT o.*, COALESCE(o.merchant_name_snapshot, m.display_name) AS merchant_name, mm.role AS member_role
       FROM orders o JOIN merchants m ON m.id = o.merchant_id
       JOIN merchant_members mm ON mm.merchant_id = o.merchant_id AND mm.user_id = $2 AND mm.is_active = true
       WHERE o.id = $1 FOR UPDATE OF o`,
      [orderId, actorUserId]
    );
    const order = result.rows[0];
    if (!order) throw new NotFoundException("Order not found or you are not a member of this merchant.");
    return order;
  }

  private async loadDetail(executor: Queryable, orderId: string, viewer: OrderViewer): Promise<OrderDetailRecord> {
    const orderResult = await executor.query<OrderRow & { merchant_logo_url?: string | null }>(
      `SELECT o.*, COALESCE(o.merchant_name_snapshot, m.display_name) AS merchant_name, m.logo_url AS merchant_logo_url
       FROM orders o JOIN merchants m ON m.id = o.merchant_id WHERE o.id = $1`,
      [orderId]
    );
    const order = orderResult.rows[0];
    if (!order) throw new NotFoundException("Order not found.");
    const isOwner = order.user_id === viewer.userId;
    const roles = Array.isArray((viewer as any).roles) ? (viewer as any).roles : []; const isAdmin = roles.includes("admin") || roles.includes("support");
    const membership = await executor.query("SELECT 1 FROM merchant_members WHERE merchant_id = $1 AND user_id = $2 AND is_active = true", [order.merchant_id, viewer.userId]);
    const isMerchant = (membership.rowCount ?? 0) > 0;
    const assignmentResult = await executor.query<{
      id: string; status: string; courier_user_id: string; accepted_at: Date | null; picked_up_at: Date | null; delivered_at: Date | null;
      display_name: string | null; phone_e164: string | null; avatar_url: string | null; vehicle_type: string | null; rating_average: string | null;
      latitude: number | null; longitude: number | null; last_seen_at: Date | null;
    }>(
      `SELECT da.id, da.status, da.courier_user_id, da.accepted_at, da.picked_up_at, da.delivered_at,
              u.display_name, u.phone_e164, COALESCE(u.avatar_url, cp.avatar_url) AS avatar_url, cp.vehicle_type, cp.rating_average,
              ST_Y(ca.last_location::geometry) AS latitude, ST_X(ca.last_location::geometry) AS longitude, ca.last_seen_at
       FROM delivery_assignments da
       JOIN users u ON u.id = da.courier_user_id
       LEFT JOIN courier_profiles cp ON cp.user_id = u.id
       LEFT JOIN courier_availability ca ON ca.courier_user_id = u.id
       WHERE da.order_id = $1 AND da.status IN ('accepted','arrived_pickup','picked_up','delivered')
       ORDER BY da.created_at DESC LIMIT 1`,
      [orderId]
    );
    const assignment = assignmentResult.rows[0] ?? null;
    const isCourier = assignment?.courier_user_id === viewer.userId;
    if (!isOwner && !isMerchant && !isCourier && !isAdmin) throw new NotFoundException("Order not found.");

    // Merchant staff need the customer's name, photo and contact details to
    // prepare and hand off the order, plus their history with this merchant.
    // Customers and couriers viewing their own order get no customer record.
    const [customerResult, recentOrdersResult] = isMerchant || isAdmin
      ? await Promise.all([
          executor.query<{
            id: string; display_name: string | null; first_name: string | null; last_name: string | null;
            avatar_url: string | null; phone_e164: string | null; email: string | null;
            rating_average: string; rating_count: number;
            total_orders: number; completed_orders: number; cancelled_orders: number;
            first_order_at: Date | null; last_order_at: Date | null;
          }>(
            `SELECT u.id, u.display_name, to_jsonb(u)->>'first_name' AS first_name, to_jsonb(u)->>'last_name' AS last_name,
                    u.avatar_url, u.phone_e164, u.email, u.rating_average, u.rating_count,
                    (SELECT count(*)::int FROM orders o2 WHERE o2.user_id = u.id AND o2.merchant_id = $2) AS total_orders,
                    (SELECT count(*)::int FROM orders o2 WHERE o2.user_id = u.id AND o2.merchant_id = $2 AND o2.status = 'DELIVERED') AS completed_orders,
                    (SELECT count(*)::int FROM orders o2 WHERE o2.user_id = u.id AND o2.merchant_id = $2 AND o2.status IN ('CANCELLED','FAILED')) AS cancelled_orders,
                    (SELECT min(o2.created_at) FROM orders o2 WHERE o2.user_id = u.id AND o2.merchant_id = $2) AS first_order_at,
                    (SELECT max(o2.created_at) FROM orders o2 WHERE o2.user_id = u.id AND o2.merchant_id = $2) AS last_order_at
               FROM users u WHERE u.id = $1`,
            [order.user_id, order.merchant_id]
          ),
          executor.query<{ id: string; order_number: string; status: string; total_minor: string; currency: string; created_at: Date }>(
            `SELECT id, order_number, status, total_minor::text AS total_minor, currency, created_at
               FROM orders WHERE user_id = $1 AND merchant_id = $2
               ORDER BY created_at DESC LIMIT 5`,
            [order.user_id, order.merchant_id]
          )
        ])
      : [null, null];
    const customer = customerResult?.rows[0] ?? null;

    const items = await executor.query<{ id: string; product_id: string | null; display_name: string; quantity: number; unit_price_minor: string; line_total_minor: string; options: unknown; image_url: string | null }>(
      `SELECT oi.id, oi.product_id, oi.display_name, oi.quantity, oi.unit_price_minor, oi.line_total_minor, oi.options,
              COALESCE((SELECT pi.image_url FROM product_images pi WHERE pi.product_id = p.id ORDER BY pi.is_primary DESC, pi.sort_order, pi.created_at LIMIT 1), p.image_url) AS image_url
         FROM order_items oi LEFT JOIN products p ON p.id = oi.product_id
        WHERE oi.order_id = $1 ORDER BY oi.display_name`,
      [orderId]
    );
    const events = await executor.query<{ id: string; from_status: string | null; to_status: string; actor_user_id: string | null; metadata: Record<string, unknown>; created_at: Date }>(
      "SELECT id, from_status, to_status, actor_user_id, metadata, created_at FROM order_status_events WHERE order_id = $1 ORDER BY created_at ASC",
      [orderId]
    );
    const refunds = await executor.query<{ id: string; status: string; amount_minor: string; reason: string; created_at: Date }>(
      "SELECT id, status, amount_minor, reason, created_at FROM refunds WHERE order_id = $1 ORDER BY created_at DESC",
      [orderId]
    );
    const proofs = await executor.query<{
      id: string; proof_type: string; storage_key: string | null; recipient_name: string | null;
      notes: string | null; captured_by: string | null; created_at: Date;
    }>(
      `SELECT id, proof_type, storage_key, recipient_name, notes, captured_by, created_at
       FROM delivery_proofs WHERE order_id = $1 ORDER BY created_at DESC`,
      [orderId]
    );
    const issues = await executor.query<{
      id: string; category: string; description: string; status: string; priority: string;
      resolution: string | null; refund_id: string | null; created_at: Date; updated_at: Date; resolved_at: Date | null;
    }>(
      `SELECT id, category, description, status, priority, resolution, refund_id, created_at, updated_at, resolved_at
       FROM order_issues WHERE order_id = $1 ORDER BY created_at DESC`,
      [orderId]
    );
    const reviewAuthorRole: "customer" | "merchant" | "courier" | null = isOwner
      ? "customer"
      : isMerchant
        ? "merchant"
        : isCourier
          ? "courier"
          : null;
    const reviewSubjects: Array<"customer" | "merchant" | "courier"> = reviewAuthorRole === "customer"
      ? ["merchant", "courier"]
      : reviewAuthorRole === "merchant"
        ? ["customer", "courier"]
        : reviewAuthorRole === "courier"
          ? ["customer", "merchant"]
          : [];
    const submittedReviews = reviewAuthorRole
      ? await executor.query<{ subject_type: string }>(
          "SELECT subject_type FROM party_reviews WHERE order_id = $1 AND author_role = $2",
          [orderId, reviewAuthorRole]
        )
      : { rows: [] as Array<{ subject_type: string }> };
    const submittedSubjects = new Set(submittedReviews.rows.map((row) => row.subject_type));
    const pendingReviewTargets = reviewSubjects.filter((subject) => {
      if (subject === "courier" && !assignment?.courier_user_id) return false;
      return !submittedSubjects.has(subject);
    });
    const canReview = order.status === "DELIVERED" && reviewAuthorRole !== null && pendingReviewTargets.length > 0;
    const assignmentPickedUp = assignment?.picked_up_at ?? null;
    const decision = decideCancellation({
      status: order.status as OrderStatus,
      paymentStatus: order.payment_status as "UNPAID" | "PENDING" | "PAID" | "PARTIALLY_REFUNDED" | "REFUNDED" | "FAILED",
      orderCreatedAt: order.created_at,
      merchantAcceptedAt: order.accepted_at,
      courierPickedUpAt: assignmentPickedUp,
      now: new Date(),
      freeCancellationWindowSeconds: 120
    });
    const snapshot = (order.delivery_address_snapshot ?? {}) as Record<string, unknown>;
    const pickup = order.fulfillment_type === "pickup" && order.pickup_location_id
      ? (await executor.query<{ id: string; name: string; address_line: string | null }>(
          "SELECT id, name, address_line FROM merchant_locations WHERE id = $1",
          [order.pickup_location_id]
        )).rows[0] ?? null
      : null;
    const locationFresh = assignment?.last_seen_at ? Date.now() - assignment.last_seen_at.getTime() < 120_000 : false;
    const pickupReadyForCollection = order.fulfillment_type === "pickup" && order.status === "READY_FOR_PICKUP";
    const deliveryCode = isOwner && (pickupReadyForCollection || ["COURIER_ASSIGNED", "COURIER_ARRIVING_PICKUP", "PICKED_UP", "IN_TRANSIT"].includes(order.status))
      ? this.deliveryCodeForOrder(order)
      : null;
    const refundInFlight = refunds.rows.some((refund) =>
      ["PENDING", "APPROVED", "PROCESSING"].includes(refund.status)
    );
    const canRequestRefund = isOwner
      && ["PAID", "PARTIALLY_REFUNDED"].includes(order.payment_status)
      && !refundInFlight
      && !["PENDING_CONFIRMATION", "AWAITING_PAYMENT"].includes(order.status);
    const canReportIssue = isOwner && !["CANCELLED", "REFUNDED"].includes(order.status);
    return {
      id: order.id,
      orderNumber: order.order_number,
      status: order.status,
      kind: order.kind,
      checkoutChannel: order.checkout_channel ?? "app",
      menuQrCodeId: order.menu_qr_code_id ?? null,
      tableReference: order.table_reference ?? null,
      paymentStatus: order.payment_status,
      paymentMethod: order.payment_method ?? null,
      currency: order.currency,
      merchant: { id: order.merchant_id, displayName: order.merchant_name, logoUrl: order.merchant_logo_url ?? null },
      totals: {
        itemsSubtotalMinor: Number(order.items_subtotal_minor), deliveryFeeMinor: Number(order.delivery_fee_minor),
        serviceFeeMinor: Number(order.service_fee_minor), discountMinor: Number(order.discount_minor),
        taxMinor: Number(order.tax_minor), tipMinor: Number(order.tip_minor), totalMinor: Number(order.total_minor), currency: order.currency
      },
      items: items.rows.map((item) => ({
        id: item.id, productId: item.product_id, displayName: item.display_name, quantity: item.quantity,
        unitPriceMinor: Number(item.unit_price_minor), lineTotalMinor: Number(item.line_total_minor), options: item.options,
        imageUrl: item.image_url
      })),
      deliveryAddress: Object.keys(snapshot).length > 0 ? snapshot : { addressId: order.delivery_address_id },
      fulfillmentType: order.fulfillment_type ?? "delivery",
      pickupLocation: pickup ? { id: pickup.id, name: pickup.name, addressLine: pickup.address_line } : null,
      deliveryInstructions: order.delivery_instructions,
      customer: customer
        ? {
            id: customer.id,
            displayName: resolveCustomerName({
              displayName: customer.display_name,
              firstName: customer.first_name,
              lastName: customer.last_name,
              addressName: snapshot.recipientName,
              phone: customer.phone_e164,
              email: customer.email
            }),
            avatarUrl: customer.avatar_url,
            phoneE164: customer.phone_e164,
            ratingAverage: Number(customer.rating_average ?? 0),
            ratingCount: customer.rating_count ?? 0,
            orderHistory: {
              totalOrders: customer.total_orders ?? 0,
              completedOrders: customer.completed_orders ?? 0,
              cancelledOrders: customer.cancelled_orders ?? 0,
              firstOrderAt: customer.first_order_at?.toISOString() ?? null,
              lastOrderAt: customer.last_order_at?.toISOString() ?? null
            },
            recentOrders: (recentOrdersResult?.rows ?? []).map((recent) => ({
              id: recent.id,
              orderNumber: recent.order_number,
              status: recent.status,
              totalMinor: Number(recent.total_minor),
              currency: recent.currency,
              createdAt: recent.created_at.toISOString()
            }))
          }
        : null,
      scheduledFor: order.scheduled_for?.toISOString() ?? null,
      deliveryEstimateMinutes: order.delivery_estimate_minutes,
      distanceMeters: order.distance_meters,
      timeline: events.rows.map((event) => ({
        id: event.id, fromStatus: event.from_status, toStatus: event.to_status, actorUserId: event.actor_user_id,
        metadata: event.metadata, createdAt: event.created_at.toISOString()
      })) satisfies OrderEventRecord[],
      delivery: {
        assignmentId: assignment?.id ?? null,
        status: assignment?.status ?? null,
        courier: assignment ? {
          id: assignment.courier_user_id, displayName: isOwner || isMerchant || isCourier || isAdmin ? assignment.display_name : null,
          phoneE164: isOwner || isMerchant || isCourier || isAdmin ? assignment.phone_e164 : null,
          avatarUrl: assignment.avatar_url,
          vehicleType: assignment.vehicle_type, rating: assignment.rating_average === null ? null : Number(assignment.rating_average)
        } : null,
        acceptedAt: assignment?.accepted_at?.toISOString() ?? null,
        pickedUpAt: assignment?.picked_up_at?.toISOString() ?? null,
        deliveredAt: assignment?.delivered_at?.toISOString() ?? null,
        lastLocation: assignment?.latitude !== null && assignment?.latitude !== undefined && assignment.longitude !== null && assignment.longitude !== undefined && assignment.last_seen_at
          ? { latitude: Number(assignment.latitude), longitude: Number(assignment.longitude), recordedAt: assignment.last_seen_at.toISOString(), stale: !locationFresh }
          : null
      },
      proofOfDelivery: proofs.rows.map((proof): OrderProofRecord => ({
        id: proof.id,
        type: proof.proof_type,
        storageKey: proof.storage_key,
        recipientName: proof.recipient_name,
        notes: proof.notes,
        capturedBy: proof.captured_by,
        createdAt: proof.created_at.toISOString()
      })),
      issues: issues.rows.map((issue): OrderIssueRecord => ({
        id: issue.id,
        category: issue.category,
        description: issue.description,
        status: issue.status as OrderIssueRecord["status"],
        priority: issue.priority,
        resolution: issue.resolution,
        refundId: issue.refund_id,
        createdAt: issue.created_at.toISOString(),
        updatedAt: issue.updated_at.toISOString(),
        resolvedAt: issue.resolved_at?.toISOString() ?? null
      })),
      refunds: refunds.rows.map((refund) => ({ id: refund.id, status: refund.status, amountMinor: Number(refund.amount_minor), reason: refund.reason, createdAt: refund.created_at.toISOString() })),
      cancellationReason: order.cancellation_reason ?? null,
      capabilities: {
        canCancel: isOwner && decision.allowed,
        canReview,
        canRate: canReview,
        canRequestRefund,
        canReportIssue,
        canConfirmHandoff: isOwner && ["PICKED_UP", "IN_TRANSIT"].includes(order.status),
        isOwner, isMerchant, isCourier, isAdmin
      },
      reviews: {
        authorRole: reviewAuthorRole,
        canReview,
        pendingTargets: pendingReviewTargets,
        submittedTargets: Array.from(submittedSubjects)
      },
      deliveryCode,
      version: order.version,
      createdAt: order.created_at.toISOString(),
      updatedAt: order.updated_at.toISOString()
    };
  }

  private deliveryCodeForOrder(order: { id: string }): string {
    return this.computeCode(`order:${order.id}`);
  }

  private computeCode(seed: string): string {
    const secret = this.config.authTokenSecret ?? "development-delivery-code-secret";
    const digest = createHmac("sha256", secret).update(seed).digest();
    const value = digest.readUInt32BE(0) % 1_000_000;
    return value.toString().padStart(6, "0");
  }

  private hashCode(code: string): string {
    const secret = this.config.authTokenSecret ?? "development-delivery-code-secret";
    return createHmac("sha256", secret).update(`verify:${code}`).digest("hex");
  }

  private matchesCode(code: string, expectedHash: string): boolean {
    const expected = Buffer.from(expectedHash, "hex");
    const actual = Buffer.from(this.hashCode(code), "hex");
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  }

  private async insertEvent(client: Queryable, orderId: string, fromStatus: string | null, toStatus: string, actorUserId: string | null, note: string): Promise<void> {
    await client.query(
      "INSERT INTO order_status_events (order_id, from_status, to_status, actor_user_id, metadata) VALUES ($1,$2,$3,$4,$5)",
      [orderId, fromStatus, toStatus, actorUserId, JSON.stringify({ note })]
    );
  }

  private async awardLoyaltyPoints(client: Queryable, userId: string, orderTotalMinor: number, reference: string): Promise<void> {
    const points = Math.max(5, Math.floor(orderTotalMinor / 100));
    await client.query(
      `INSERT INTO loyalty_accounts (user_id, points) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET points = loyalty_accounts.points + $2, updated_at = now()`,
      [userId, points]
    );
    await client.query(
      `INSERT INTO loyalty_transactions (user_id, points, type, source, reference) VALUES ($1, $2, 'earn', 'order_delivery', $3)`,
      [userId, points, reference]
    );
  }
}

function parseBucket(value: string | undefined): OrderBucket {
  return value === "active" || value === "past" || value === "cancelled" || value === "failed"
    ? value
    : "all";
}

function parseMenuQrContext(value: unknown): { fulfillmentMode: "pickup" | "table"; tableLabel: string | null } {
  let context: unknown = value;
  if (typeof context === "string") {
    try { context = JSON.parse(context) as unknown; } catch { context = null; }
  }
  if (!context || typeof context !== "object" || Array.isArray(context)) return { fulfillmentMode: "pickup", tableLabel: null };
  const record = context as Record<string, unknown>;
  const fulfillmentMode = record.fulfillmentMode === "table" ? "table" : "pickup";
  const tableLabel = typeof record.tableLabel === "string" ? record.tableLabel.trim().slice(0, 48) : null;
  return { fulfillmentMode, tableLabel: fulfillmentMode === "table" ? tableLabel : null };
}

function orderStatusesForBucket(bucket: OrderBucket): readonly string[] {
  switch (bucket) {
    case "active":
      return ACTIVE_ORDER_STATUSES;
    case "past":
      return PAST_ORDER_STATUSES;
    case "cancelled":
      return CANCELLED_ORDER_STATUSES;
    case "failed":
      return FAILED_ORDER_STATUSES;
    default:
      return [];
  }
}

function labelStatus(status: string): string {
  return status.toLowerCase().replace(/_/g, " ");
}

function resolveCustomerName(input: Readonly<Record<string, unknown>>): string {
  const text = (value: unknown) => typeof value === "string" ? value.trim() : "";
  const displayName = text(input.displayName);
  if (displayName) return displayName;
  const fullName = [text(input.firstName), text(input.lastName)].filter(Boolean).join(" ");
  if (fullName) return fullName;
  const addressName = text(input.addressName);
  if (addressName) return addressName;
  const phone = text(input.phone);
  if (phone) return `${phone.slice(0, Math.min(4, phone.length))}${"•".repeat(Math.max(2, phone.length - 7))}${phone.slice(-3)}`;
  const email = text(input.email);
  if (email.includes("@")) {
    const [local = "", domain = ""] = email.split("@", 2);
    return `${local.slice(0, 1)}•••@${domain}`;
  }
  return "Customer";
}




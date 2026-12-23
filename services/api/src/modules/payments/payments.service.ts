import { BadGatewayException, BadRequestException, ConflictException, Inject, Injectable, NotFoundException, ServiceUnavailableException, UnauthorizedException } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { readRuntimeConfig, type RuntimeConfig } from "../../config/runtime-config.js";
import { DatabaseService } from "../../database/database.service.js";
import { AuditService } from "../../common/audit.service.js";
import { OrdersService } from "../orders/orders.service.js";
import { LedgerService } from "../ledger/ledger.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { ChapaPaymentProvider, SandboxPaymentProvider, StripePaymentProvider } from "./payments.providers.js";
import { TelebirrPaymentProvider } from "./payments.telebirr.js";
import type { PaymentMethod, PaymentProvider, RefundResult } from "./payments.types.js";

type PaymentRow = {
  id: string; order_id: string | null; parcel_request_id: string | null; user_id: string; provider: string; provider_reference: string | null;
  amount_minor: string; currency: string; status: string; checkout_url: string | null; expires_at: Date | null; paid_at: Date | null;
  parcel_commission_bps: number | null;
};

export type ParcelRefundOutcome = Readonly<{
  status: "not_required" | "succeeded" | "processing" | "failed";
  parcelRequestId: string;
  refundId?: string;
  amountMinor?: number;
  currency?: string;
  reason?: string;
}>;

const PARCEL_COMMISSION_DEFAULT_BPS = 1500;

function objectValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function webhookData(payload: Record<string, unknown>): Record<string, unknown> {
  const data = objectValue(payload["data"]);
  if (!data) return payload;
  return objectValue(data["object"]) ?? data;
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === "string" && value !== "") return value;
    if (typeof value === "number" || typeof value === "boolean") return String(value);
  }
  return "";
}

function paymentMethodFromProvider(provider: string): PaymentMethod | null {
  return provider === "chapa" || provider === "stripe" || provider === "sandbox" || provider === "telebirr" ? provider : null;
}

function webhookReferences(payload: Record<string, unknown>, data: Record<string, unknown>): string[] {
  const values = [
    data.chapa_reference, data.merchant_reference, data.merch_order_id, data.merchOrderId,
    data.out_trade_no, data.outTradeNo, data.tx_ref, data.trx_ref, data.reference, data.id,
    data.refund_request_no, data.refundRequestNo, data.refund_order_id, data.refundOrderId,
    payload.chapa_reference, payload.merchant_reference, payload.tx_ref
  ];
  return [...new Set(values.filter((value): value is string => typeof value === "string" && value !== ""))];
}

@Injectable()
export class PaymentsService {
  private readonly config: RuntimeConfig;

  constructor(
    private readonly database: DatabaseService,
    private readonly orders: OrdersService,
    private readonly ledger: LedgerService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService
  ) {
    this.config = readRuntimeConfig();
  }

  async initiate(input: Readonly<{ userId: string; orderId: string; method: PaymentMethod; idempotencyKey: string | null; requestId: string | null }>) {
    const method = input.method;
    if (method === "chapa" && this.config.paymentsProvider !== "chapa") throw new ServiceUnavailableException("Chapa payments are not enabled.");
    if (method === "stripe" && this.config.paymentsProvider !== "stripe") throw new ServiceUnavailableException("Stripe card payments are not enabled.");
    if (method === "sandbox" && this.config.paymentsProvider !== "sandbox") throw new ServiceUnavailableException("The sandbox payment provider is not enabled.");
    if (method === "telebirr" && this.config.paymentsProvider !== "telebirr") throw new ServiceUnavailableException("Telebirr payments are not enabled.");
    return this.database.withTransaction(async (client) => {
      const orderResult = await client.query<{ id: string; user_id: string; status: string; payment_status: string; total_minor: string; currency: string; order_number: string; merchant_id: string; fulfillment_type: string; checkout_channel: string }>(
        `SELECT o.id, o.user_id, o.status, o.payment_status, o.total_minor, o.currency, o.order_number,
                o.merchant_id, o.fulfillment_type, COALESCE(to_jsonb(o)->>'checkout_channel', 'app') AS checkout_channel
         FROM orders o WHERE o.id = $1 AND (
           o.user_id = $2 OR EXISTS (
             SELECT 1 FROM business_orders bo
             JOIN business_members bm ON bm.business_account_id = bo.business_account_id AND bm.user_id = $2
             JOIN business_accounts ba ON ba.id = bm.business_account_id AND ba.status = 'active'
             WHERE bo.order_id = o.id AND bm.member_role IN ('owner','admin')
           )
         ) FOR UPDATE OF o`,
        [input.orderId, input.userId]
      );
      const order = orderResult.rows[0];
      if (!order) throw new NotFoundException("Order not found.");
      if (order.payment_status === "PAID") throw new ConflictException("This order is already paid.");
      if (order.status !== "AWAITING_PAYMENT" && order.status !== "CONFIRMED") throw new ConflictException("This order is not awaiting payment.");
      if (method === "cash" && order.fulfillment_type === "pickup") {
        const merchant = await client.query<{ allows_cash_at_pickup: boolean }>(
          "SELECT allows_cash_at_pickup FROM merchants WHERE id = $1",
          [order.merchant_id]
        );
        if (merchant.rows[0]?.allows_cash_at_pickup !== true) {
          throw new BadRequestException("This merchant does not accept cash at pickup or at the table.");
        }
      }
      await client.query("UPDATE payments SET status = 'EXPIRED', updated_at = now() WHERE order_id = $1 AND status = 'PENDING' AND expires_at IS NOT NULL AND expires_at < now()", [order.id]);
      let cashPaymentId: string | null = null;
      if (method === "cash") {
        const existingCash = await client.query<{ id: string }>("SELECT id FROM payments WHERE order_id = $1 AND provider = 'cash' AND status = 'PENDING' LIMIT 1", [order.id]);
        cashPaymentId = existingCash.rows[0]?.id ?? null;
        if (!cashPaymentId) {
          const createdCash = await client.query<{ id: string }>(
            "INSERT INTO payments (order_id, user_id, provider, amount_minor, currency, status) VALUES ($1,$2,'cash',$3,$4,'PENDING') RETURNING id",
            [order.id, order.user_id, order.total_minor, order.currency]
          );
          cashPaymentId = createdCash.rows[0]?.id ?? null;
        }
        await client.query("UPDATE orders SET payment_method = 'cash', payment_status = 'UNPAID' WHERE id = $1", [order.id]);
        if (order.status === "AWAITING_PAYMENT") {
          await client.query("UPDATE orders SET status = 'CONFIRMED', version = version + 1 WHERE id = $1", [order.id]);
          await client.query("INSERT INTO order_status_events (order_id, from_status, to_status, actor_user_id, metadata) VALUES ($1,'AWAITING_PAYMENT','CONFIRMED',$2,$3)", [order.id, input.userId, JSON.stringify({ note: "Cash on delivery selected" })]);
        }
        return { paymentId: cashPaymentId, method, checkoutUrl: null, providerReference: null, status: "PENDING" as const };
      }
      const provider = this.providerFor(method);
      const user = await client.query<{ phone_e164: string | null; email: string | null }>("SELECT phone_e164, email FROM users WHERE id = $1", [order.user_id]);
      const idempotencyKey = input.idempotencyKey ?? `pay-${randomUUID()}`;
      const existing = await client.query<PaymentRow>("SELECT * FROM payments WHERE user_id = $1 AND idempotency_key = $2", [order.user_id, idempotencyKey]);
      if (existing.rows[0]) return this.toPaymentView(existing.rows[0]);
      const payment = await client.query<PaymentRow>(
        `INSERT INTO payments (order_id, user_id, provider, amount_minor, currency, status, idempotency_key, expires_at)
         VALUES ($1,$2,$3,$4,$5,'PENDING',$6, now() + interval '30 minutes') RETURNING *`,
        [order.id, order.user_id, provider.name, order.total_minor, order.currency, idempotencyKey]
      );
      const paymentRow = payment.rows[0];
      if (!paymentRow) throw new Error("Payment creation failed.");
      const { returnUrl, cancelUrl } = this.checkoutReturnUrls(order);
      const session = await provider.createCheckout({
        paymentId: paymentRow.id, orderId: order.id, amountMinor: Number(order.total_minor), currency: order.currency,
        customerEmail: user.rows[0]?.email ?? null, customerPhone: user.rows[0]?.phone_e164 ?? "+251000000000",
        returnUrl,
        cancelUrl,
        idempotencyKey: `checkout-${paymentRow.id}`
      });
      const updated = await client.query<PaymentRow>(
        `UPDATE payments SET provider_reference = $2, provider_merchant_reference = $3,
                checkout_url = $4, expires_at = $5, updated_at = now() WHERE id = $1 RETURNING *`,
        [paymentRow.id, session.providerReference, session.merchantReference ?? null, session.checkoutUrl, session.expiresAt]
      );
      await client.query("UPDATE orders SET payment_status = 'PENDING', payment_method = $2 WHERE id = $1", [order.id, provider.name]);
      await client.query("INSERT INTO payment_attempts (payment_id, status, provider_reference, response_metadata) VALUES ($1,'PENDING',$2,$3)", [paymentRow.id, session.providerReference, JSON.stringify({ checkoutUrl: session.checkoutUrl })]);
      await this.audit.record({ actorUserId: input.userId, action: "payment.initiated", entityType: "payment", entityId: paymentRow.id, requestId: input.requestId, metadata: { orderId: order.id, method: provider.name } }, client);
      return this.toPaymentView(updated.rows[0] ?? paymentRow);
    });
  }

  parcelPaymentMethods() {
    const items: Array<{ method: PaymentMethod; currencies: string[] }> = [];
    if (this.config.paymentsProvider === "telebirr") items.push({ method: "telebirr", currencies: ["ETB"] });
    if (this.config.paymentsProvider === "chapa") items.push({ method: "chapa", currencies: ["ETB"] });
    if (this.config.paymentsProvider === "stripe") items.push({ method: "stripe", currencies: ["ETB"] });
    if (this.config.paymentsProvider === "sandbox" && this.config.nodeEnv !== "production") items.push({ method: "sandbox", currencies: ["ETB"] });
    return { items };
  }

  async initiateParcel(input: Readonly<{
    userId: string; parcelRequestId: string; method: PaymentMethod; idempotencyKey: string | null; requestId: string | null;
  }>) {
    if (input.method === "cash") throw new BadRequestException("Parcel requests must be paid before courier dispatch.");
    if (!this.parcelPaymentMethods().items.some((item) => item.method === input.method)) {
      throw new ServiceUnavailableException(`The ${input.method} provider is not enabled for parcel payments.`);
    }
    if (!input.idempotencyKey || !/^[A-Za-z0-9_-]{16,128}$/.test(input.idempotencyKey)) {
      throw new BadRequestException("A valid Idempotency-Key header is required.");
    }
    return this.database.withTransaction(async (client) => {
      const parcelResult = await client.query<{
        id: string; requester_user_id: string; status: string; payment_status: string;
        estimated_price_minor: string; currency: string; delivery_type_slug: string;
      }>(
        `SELECT id, requester_user_id, status, payment_status, estimated_price_minor, currency, delivery_type_slug
         FROM parcel_requests WHERE id = $1 FOR UPDATE`, [input.parcelRequestId]
      );
      const parcel = parcelResult.rows[0];
      if (!parcel || parcel.requester_user_id !== input.userId) throw new NotFoundException("Parcel request not found.");
      if (parcel.payment_status === "PAID") throw new ConflictException("This parcel request is already paid.");
      if (parcel.status !== "quoted") throw new ConflictException("Only a quoted parcel request can be paid.");
      const amountMinor = Number(parcel.estimated_price_minor);
      if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw new ConflictException("This parcel has no payable quote.");
      await client.query(
        "UPDATE payments SET status = 'EXPIRED', updated_at = now() WHERE parcel_request_id = $1 AND status = 'PENDING' AND expires_at IS NOT NULL AND expires_at < now()",
        [parcel.id]
      );
      const existing = await client.query<PaymentRow>(
        "SELECT * FROM payments WHERE user_id = $1 AND idempotency_key = $2 FOR UPDATE",
        [input.userId, input.idempotencyKey]
      );
      if (existing.rows[0]) {
        if (existing.rows[0].parcel_request_id !== parcel.id || existing.rows[0].order_id !== null) {
          throw new ConflictException("This idempotency key was already used for a different payment.");
        }
        return this.toPaymentView(existing.rows[0]);
      }
      const pending = await client.query<PaymentRow>(
        "SELECT * FROM payments WHERE parcel_request_id = $1 AND status = 'PENDING' AND (expires_at IS NULL OR expires_at > now()) ORDER BY created_at DESC LIMIT 1 FOR UPDATE",
        [parcel.id]
      );
      if (pending.rows[0]) return this.toPaymentView(pending.rows[0]);

      const commission = await client.query<{ commission_bps: number }>(
        `SELECT commission_bps FROM pricing_rules
         WHERE is_active = true AND city_id IS NULL AND service_category_slug IN ($1, 'parcel')
           AND effective_from <= now() AND (effective_to IS NULL OR effective_to > now())
         ORDER BY CASE WHEN service_category_slug = $1 THEN 0 ELSE 1 END, effective_from DESC LIMIT 1`,
        [parcel.delivery_type_slug]
      );
      const commissionBps = Number(commission.rows[0]?.commission_bps ?? PARCEL_COMMISSION_DEFAULT_BPS);
      if (!Number.isInteger(commissionBps) || commissionBps < 0 || commissionBps > 10000) {
        throw new ServiceUnavailableException("Parcel commission configuration is invalid.");
      }
      const paymentResult = await client.query<PaymentRow>(
        `INSERT INTO payments
          (order_id, parcel_request_id, user_id, provider, amount_minor, currency, status, idempotency_key, expires_at, parcel_commission_bps)
         VALUES (NULL,$1,$2,$3,$4,$5,'PENDING',$6,now() + interval '30 minutes',$7) RETURNING *`,
        [parcel.id, input.userId, input.method, amountMinor, parcel.currency, input.idempotencyKey, commissionBps]
      );
      const payment = paymentResult.rows[0];
      if (!payment) throw new Error("Parcel payment creation failed.");
      const user = await client.query<{ phone_e164: string | null; email: string | null }>(
        "SELECT phone_e164, email FROM users WHERE id = $1", [input.userId]
      );
      const subjectId = `PARCEL-${parcel.id}`;
      const { returnUrl, cancelUrl } = this.checkoutReturnUrls({ id: parcel.id, order_number: subjectId });
      const checkout = await this.providerFor(input.method).createCheckout({
        paymentId: payment.id, orderId: subjectId, amountMinor, currency: parcel.currency,
        customerEmail: user.rows[0]?.email ?? null,
        customerPhone: user.rows[0]?.phone_e164 ?? "+251000000000",
        returnUrl, cancelUrl, idempotencyKey: `checkout-${payment.id}`
      });
      const updated = await client.query<PaymentRow>(
        `UPDATE payments SET provider_reference = $2, provider_merchant_reference = $3,
                checkout_url = $4, expires_at = $5, updated_at = now() WHERE id = $1 RETURNING *`,
        [payment.id, checkout.providerReference, checkout.merchantReference ?? null, checkout.checkoutUrl, checkout.expiresAt]
      );
      await client.query("UPDATE parcel_requests SET payment_status = 'PENDING' WHERE id = $1 AND status = 'quoted'", [parcel.id]);
      await client.query(
        "INSERT INTO payment_attempts (payment_id, status, provider_reference, response_metadata) VALUES ($1,'PENDING',$2,$3)",
        [payment.id, checkout.providerReference, JSON.stringify({ checkoutUrl: checkout.checkoutUrl, parcelRequestId: parcel.id })]
      );
      await this.audit.record({
        actorUserId: input.userId, action: "parcel.payment_initiated", entityType: "payment", entityId: payment.id,
        requestId: input.requestId, metadata: { parcelRequestId: parcel.id, method: input.method, amountMinor, currency: parcel.currency }
      }, client);
      return this.toPaymentView(updated.rows[0] ?? payment);
    });
  }

  async parcelPaymentState(userId: string, parcelRequestId: string) {
    const result = await this.database.query<{
      id: string; status: string; payment_status: string; latest_payment_id: string | null;
      provider: string | null; payment_state: string | null; checkout_url: string | null; paid_at: Date | null;
      refund_id: string | null; refund_state: string | null; refund_amount_minor: string | null;
      refund_currency: string | null; refund_reason: string | null; refund_updated_at: Date | null;
    }>(
      `SELECT pr.id, pr.status, pr.payment_status, p.id AS latest_payment_id, p.provider, p.status AS payment_state,
              p.checkout_url, p.paid_at, r.id AS refund_id, r.status AS refund_state,
              r.amount_minor::text AS refund_amount_minor, r.currency AS refund_currency,
              r.failure_reason AS refund_reason, r.updated_at AS refund_updated_at
       FROM parcel_requests pr LEFT JOIN LATERAL (
         SELECT id, provider, status, checkout_url, paid_at FROM payments
         WHERE parcel_request_id = pr.id AND user_id = $2 ORDER BY created_at DESC LIMIT 1
       ) p ON true LEFT JOIN LATERAL (
         SELECT id, status, amount_minor, currency, failure_reason, updated_at FROM parcel_refunds
         WHERE parcel_request_id = pr.id ORDER BY created_at DESC LIMIT 1
       ) r ON true
       WHERE pr.id = $1 AND pr.requester_user_id = $2`, [parcelRequestId, userId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Parcel request not found.");
    return {
      parcelRequestId: row.id, parcelStatus: row.status, paymentStatus: row.payment_status,
      payment: row.latest_payment_id ? {
        id: row.latest_payment_id, provider: row.provider, status: row.payment_state,
        checkoutUrl: row.checkout_url, paidAt: row.paid_at?.toISOString() ?? null
      } : null,
      refundStatus: row.refund_state?.toLowerCase() ?? null,
      refund: row.refund_id ? {
        id: row.refund_id, status: row.refund_state?.toLowerCase() ?? "processing",
        amountMinor: Number(row.refund_amount_minor), currency: row.refund_currency,
        reason: row.refund_reason, updatedAt: row.refund_updated_at?.toISOString() ?? null
      } : null
    };
  }

  async retryParcelRefund(input: Readonly<{ parcelRequestId: string; actorUserId: string; requestId: string | null; reason: string }>): Promise<ParcelRefundOutcome> {
    const result = await this.database.query<{ status: string; parcel_status: string; assigned_courier_user_id: string | null }>(
      `SELECT r.status, pr.status AS parcel_status, pr.assigned_courier_user_id
       FROM parcel_refunds r JOIN parcel_requests pr ON pr.id = r.parcel_request_id
       WHERE r.parcel_request_id = $1 ORDER BY r.created_at DESC LIMIT 1`, [input.parcelRequestId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Parcel refund not found.");
    if (!["FAILED", "PROCESSING"].includes(row.status)) throw new ConflictException("Only failed or processing parcel refunds can be retried.");
    if (row.assigned_courier_user_id !== null || !["cancelled", "failed", "expired"].includes(row.parcel_status)) {
      throw new ConflictException("Only terminal, unassigned parcel refunds can be retried.");
    }
    const outcome = await this.refundParcelIfUnassigned(input.parcelRequestId, input.reason, true);
    await this.audit.record({
      actorUserId: input.actorUserId, action: "parcel.refund_retry_requested", entityType: "parcel_request",
      entityId: input.parcelRequestId, requestId: input.requestId, metadata: { outcome: outcome.status }
    });
    return outcome;
  }

  async syncParcelPayments(userId: string, parcelRequestId: string, requestId: string | null) {
    const result = await this.database.query<PaymentRow>(
      `SELECT * FROM payments WHERE parcel_request_id = $1 AND user_id = $2 AND provider <> 'cash'
         AND status = 'PENDING' AND provider_reference IS NOT NULL AND (expires_at IS NULL OR expires_at > now())
       ORDER BY created_at DESC`, [parcelRequestId, userId]
    );
    let confirmed = false;
    for (const payment of result.rows) {
      const method = paymentMethodFromProvider(payment.provider);
      if (!method) continue;
      const remote = await this.providerFor(method).fetchStatus({
        providerReference: payment.provider_reference ?? "",
        amountMinor: Number(payment.amount_minor), currency: payment.currency
      });
      if (remote.status !== "succeeded") continue;
      if ((remote.amountMinor !== undefined && remote.amountMinor !== Number(payment.amount_minor)) ||
          (remote.currency && remote.currency.toUpperCase() !== payment.currency.toUpperCase())) {
        throw new ConflictException("The payment provider returned an amount or currency that does not match this parcel quote.");
      }
      await this.markSucceeded(payment, requestId);
      confirmed = true;
      await this.audit.record({
        actorUserId: userId, action: "parcel.payment_synced_succeeded", entityType: "payment", entityId: payment.id,
        requestId, metadata: { parcelRequestId, provider: payment.provider, source: "mobile_return" }
      });
    }
    const state = await this.parcelPaymentState(userId, parcelRequestId);
    return { confirmed, ...state };
  }

  async get(userId: string, paymentId: string) {
    await this.expirePending(userId);
    const result = await this.database.query<PaymentRow>("SELECT * FROM payments WHERE id = $1 AND user_id = $2", [paymentId, userId]);
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Payment not found.");
    return this.toPaymentView(row);
  }

  async listForOrder(userId: string, orderId: string) {
    await this.expirePending(userId, orderId);
    const result = await this.database.query<PaymentRow>("SELECT * FROM payments WHERE order_id = $1 AND user_id = $2 ORDER BY created_at DESC", [orderId, userId]);
    return { items: result.rows.map((row) => this.toPaymentView(row)) };
  }

  /**
   * Verifies any still-pending provider payment for the customer's order. Called
   * when the app comes back from the hosted checkout so the confirmation shows
   * immediately instead of waiting for the provider webhook.
   */
  async syncOrderPayments(userId: string, orderId: string, requestId: string | null) {
    const pending = await this.database.query<PaymentRow>(
      `SELECT * FROM payments
       WHERE order_id = $1 AND user_id = $2 AND provider <> 'cash' AND status = 'PENDING'
         AND provider_reference IS NOT NULL AND (expires_at IS NULL OR expires_at > now())
       ORDER BY created_at DESC`,
      [orderId, userId]
    );
    let confirmed = false;
    for (const payment of pending.rows) {
      const method = paymentMethodFromProvider(payment.provider);
      if (!method) continue;
      try {
        const remote = await this.providerFor(method).fetchStatus({
          providerReference: payment.provider_reference ?? "",
          amountMinor: Number(payment.amount_minor),
          currency: payment.currency
        });
        if (remote.status !== "succeeded") continue;
        if (remote.amountMinor !== undefined && remote.amountMinor !== Number(payment.amount_minor)) continue;
        await this.markSucceeded(payment, requestId);
        confirmed = true;
        await this.audit.record({
          actorUserId: userId, action: "payment.synced_succeeded", entityType: "payment",
          entityId: payment.id, requestId, metadata: { provider: payment.provider, source: "mobile_return" }
        });
      } catch {
        // A provider hiccup must not break the customer's return flow.
      }
    }
    return { confirmed };
  }

  private async expirePending(userId: string, orderId?: string): Promise<void> {
    await this.database.query(
      "UPDATE payments SET status = 'EXPIRED', updated_at = now() WHERE user_id = $1 AND status = 'PENDING' AND expires_at IS NOT NULL AND expires_at < now() AND ($2::uuid IS NULL OR order_id = $2)",
      [userId, orderId ?? null]
    );
  }

  async sandboxComplete(userId: string, paymentId: string, outcome: "succeeded" | "failed", requestId: string | null): Promise<void> {
    if (this.config.paymentsProvider !== "sandbox") throw new ServiceUnavailableException("The sandbox payment provider is not enabled.");
    const result = await this.database.query<PaymentRow>("SELECT * FROM payments WHERE id = $1 AND user_id = $2 AND provider = 'sandbox'", [paymentId, userId]);
    const payment = result.rows[0];
    if (!payment) throw new NotFoundException("Sandbox payment not found.");
    if (payment.status === "SUCCEEDED") return;
    if (outcome === "failed") {
      await this.markPaymentFailed(payment, "Sandbox declined");
      return;
    }
    await this.markSucceeded(payment, requestId);
  }

  async handleWebhook(providerName: string, rawBody: string, signature: string | undefined, payload: Record<string, unknown>): Promise<{ received: boolean }> {
    const method = paymentMethodFromProvider(providerName);
    if (!method) throw new BadRequestException("Unsupported payment provider.");
    const provider = this.providerFor(method);
    const valid = provider.verifyWebhook(rawBody, signature, payload);
    const data = webhookData(payload);
    const references = webhookReferences(payload, data);
    const eventStatus = firstString(data.trade_status, data.tradeStatus, data.payment_status, data.status, payload.status, payload.event);
    const payloadHash = createHash("sha256").update(rawBody).digest("hex");
    const eventId = firstString(payload.id, payload.event_id) || payloadHash;
    const inserted = await this.database.query<{ id: string }>(
      `INSERT INTO payment_webhook_events (provider, provider_event_id, payload, payload_hash, signature_valid)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (provider, provider_event_id) DO NOTHING RETURNING id`,
      [providerName, eventId, JSON.stringify(payload), payloadHash, valid]
    );
    const event = inserted.rows[0];
    if (!event) return { received: true };
    if (!valid) {
      await this.database.query("UPDATE payment_webhook_events SET processed_at = now(), processing_error = 'Invalid signature' WHERE id = $1", [event.id]);
      throw new UnauthorizedException("Invalid webhook signature.");
    }
    try {
      return await this.applyWebhookPayload(payload, event.id, providerName);
    } catch (error) {
      await this.database.query("UPDATE payment_webhook_events SET processed_at = now(), processing_error = $2 WHERE id = $1", [event.id, error instanceof Error ? error.message : "unknown"]);
      throw error;
    }
  }

  private async applyWebhookPayload(payload: Record<string, unknown>, eventId: string, providerName: string): Promise<{ received: boolean }> {
    const data = webhookData(payload);
    const webhookType = firstString(payload.webhook_type, data.webhook_type, payload.webhookType, payload.type, payload.event).toLowerCase();
    if (webhookType === "refund" || webhookType.includes("refund")) {
      const references = webhookReferences(payload, data);
      if (references.length > 0) {
        const refund = await this.database.query<{ id: string; provider_reference: string | null }>(
          `SELECT r.id, r.provider_reference FROM parcel_refunds r JOIN payments p ON p.id = r.payment_id
           WHERE p.provider = $1 AND (r.provider_reference = ANY($2::text[]) OR r.id::text = ANY($2::text[]))
           ORDER BY r.created_at DESC LIMIT 1`, [providerName, references]
        );
        const row = refund.rows[0];
        if (row) {
          const status = firstString(data.refund_status, data.refundStatus, data.status, payload.status).toLowerCase();
          if (["succeeded", "success", "completed", "refunded", "refund_success"].includes(status)) {
            await this.applyParcelRefundWebhookResult(row.id, "succeeded", references[0] ?? row.provider_reference, null);
          } else if (["failed", "failure", "cancelled", "canceled", "refund_failed"].includes(status)) {
            await this.applyParcelRefundWebhookResult(row.id, "failed", references[0] ?? row.provider_reference, status);
          }
        }
      }
      await this.database.query("UPDATE payment_webhook_events SET processed_at = now(), processing_error = NULL WHERE id = $1", [eventId]);
      return { received: true };
    }
    const references = webhookReferences(payload, data);
    if (references.length === 0) throw new Error("Webhook does not include a provider reference.");
    const paymentResult = await this.database.query<PaymentRow>(
      `SELECT * FROM payments
       WHERE provider = $1 AND (provider_reference = ANY($2::text[]) OR provider_merchant_reference = ANY($2::text[]))
       ORDER BY created_at DESC LIMIT 1`,
      [providerName, references]
    );
    const payment = paymentResult.rows[0];
    if (!payment) throw new Error(`No payment matches provider reference ${references[0]}.`);
    const status = firstString(data.trade_status, data.tradeStatus, data.payment_status, data.status, payload.status, payload.event).toLowerCase();
    const eventType = firstString(payload.type, payload.event).toLowerCase();
    const paid = ["success", "succeeded", "paid", "charge.success", "completed", "pay_success", "payment.success"].includes(status)
      || eventType === "payment.success" || eventType === "checkout.session.async_payment_succeeded";
    if (paid && payment.provider === "telebirr") {
      const amount = Number(data.total_amount ?? data.totalAmount ?? data.amount);
      if (!Number.isFinite(amount)) throw new Error("Telebirr webhook does not include a valid total amount.");
      if (Math.round(amount * 100) !== Number(payment.amount_minor)) {
        throw new Error(`Telebirr amount ${Math.round(amount * 100)} does not match ${payment.amount_minor}.`);
      }
      const currency = firstString(data.trans_currency, data.transCurrency);
      if (currency && currency.toUpperCase() !== payment.currency.toUpperCase()) {
        throw new Error(`Telebirr currency ${currency} does not match ${payment.currency}.`);
      }
    }
    if (paid && payment.provider === "chapa") {
      const remote = await this.providerFor("chapa").fetchStatus({
        providerReference: payment.provider_reference ?? references[0] ?? "",
        amountMinor: Number(payment.amount_minor),
        currency: payment.currency
      });
      if (remote.status !== "succeeded") {
        throw new Error(`Chapa verification did not confirm payment ${payment.id}: ${remote.failureReason ?? remote.status}.`);
      }
      if (remote.amountMinor !== undefined && remote.amountMinor !== Number(payment.amount_minor)) {
        throw new Error(`Chapa amount ${remote.amountMinor} does not match ${payment.amount_minor}.`);
      }
      if (remote.currency && remote.currency.toUpperCase() !== payment.currency.toUpperCase()) {
        throw new Error(`Chapa currency ${remote.currency} does not match ${payment.currency}.`);
      }
      if (remote.providerFeeMinor !== undefined) {
        await this.database.query("UPDATE payments SET provider_fee_minor = $2, updated_at = now() WHERE id = $1", [payment.id, remote.providerFeeMinor]);
      }
    }
    if (paid) await this.markSucceeded(payment, null);
    else if (["failed", "cancelled", "canceled", "expired", "unpaid", "incomplete", "blocked", "auth_needed", "pay_failed", "pay_cancel", "cancel"].includes(status) || eventType === "checkout.session.expired") {
      await this.markPaymentFailed(payment, status);
    }
    await this.database.query("UPDATE payment_webhook_events SET processed_at = now(), processing_error = NULL WHERE id = $1", [eventId]);
    return { received: true };
  }

  private async applyParcelRefundWebhookResult(
    refundId: string, result: "succeeded" | "failed", providerReference: string | null, failureReason: string | null
  ): Promise<void> {
    await this.database.withTransaction(async (client) => {
      const selected = await client.query<{
        id: string; parcel_request_id: string; payment_id: string; user_id: string; amount_minor: string; currency: string; status: string;
      }>(
        `SELECT r.id, r.parcel_request_id, r.payment_id, p.user_id, r.amount_minor, r.currency, r.status
         FROM parcel_refunds r JOIN payments p ON p.id = r.payment_id WHERE r.id = $1 FOR UPDATE OF r`, [refundId]
      );
      const refund = selected.rows[0];
      if (!refund || refund.status === "SUCCEEDED") return;
      if (result === "failed") {
        await client.query(
          "UPDATE parcel_refunds SET status = 'FAILED', provider_reference = COALESCE($2, provider_reference), failure_reason = $3, updated_at = now() WHERE id = $1",
          [refund.id, providerReference, failureReason ?? "Provider reported refund failure."]
        );
        await this.audit.record({
          actorUserId: null, action: "parcel.refund_failed", entityType: "parcel_request", entityId: refund.parcel_request_id,
          requestId: null, metadata: { refundId: refund.id, source: "provider_webhook", reason: failureReason }
        }, client);
        return;
      }
      await this.ledger.post({
        referenceType: "parcel_refund", referenceId: refund.id, description: `Refund for parcel ${refund.parcel_request_id}`,
        lines: [
          { accountCode: "parcel_escrow", side: "debit", amountMinor: Number(refund.amount_minor), currency: refund.currency },
          { accountCode: "payment_clearing", side: "credit", amountMinor: Number(refund.amount_minor), currency: refund.currency }
        ], metadata: { parcelRequestId: refund.parcel_request_id, paymentId: refund.payment_id, source: "provider_webhook" }
      }, client);
      await client.query(
        "UPDATE parcel_refunds SET status = 'SUCCEEDED', provider_reference = COALESCE($2, provider_reference), failure_reason = NULL, completed_at = now(), updated_at = now() WHERE id = $1",
        [refund.id, providerReference]
      );
      await client.query("UPDATE payments SET status = 'REFUNDED', updated_at = now() WHERE id = $1 AND status = 'SUCCEEDED'", [refund.payment_id]);
      await client.query("UPDATE parcel_requests SET payment_status = 'REFUNDED', updated_at = now() WHERE id = $1 AND payment_status = 'PAID'", [refund.parcel_request_id]);
      await this.notifications.create({
        userId: refund.user_id, type: "parcel.refund_succeeded", title: "Parcel payment refunded",
        body: "Your parcel payment has been refunded.", data: { parcelRequestId: refund.parcel_request_id, refundId: refund.id, amountMinor: Number(refund.amount_minor) }
      }, client);
      await this.audit.record({
        actorUserId: null, action: "parcel.refund_succeeded", entityType: "parcel_request", entityId: refund.parcel_request_id,
        requestId: null, metadata: { refundId: refund.id, paymentId: refund.payment_id, source: "provider_webhook" }
      }, client);
    });
  }

  async reconciliationSummary() {
    const counts = await this.database.query<{
      pending_payments: number; expired_payments: number; invalid_webhooks: number; failed_webhooks: number;
      succeeded_unreflected: number; paid_without_payment: number; pending_merchant_settlements: number; pending_courier_payouts: number;
    }>(
      `SELECT
        (SELECT count(*)::int FROM payments WHERE provider <> 'cash' AND status = 'PENDING') AS pending_payments,
        (SELECT count(*)::int FROM payments WHERE provider <> 'cash' AND status = 'PENDING' AND expires_at < now()) AS expired_payments,
        (SELECT count(*)::int FROM payment_webhook_events WHERE signature_valid = false) AS invalid_webhooks,
        (SELECT count(*)::int FROM payment_webhook_events WHERE processing_error IS NOT NULL) AS failed_webhooks,
        (SELECT count(*)::int FROM payments p JOIN orders o ON o.id = p.order_id
          WHERE p.status = 'SUCCEEDED' AND o.payment_status NOT IN ('PAID','PARTIALLY_REFUNDED','REFUNDED')) AS succeeded_unreflected,
        (SELECT count(*)::int FROM orders o WHERE o.payment_status IN ('PAID','PARTIALLY_REFUNDED')
          AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status IN ('SUCCEEDED','REFUNDED','PARTIALLY_REFUNDED'))) AS paid_without_payment,
        (SELECT count(*)::int FROM merchant_settlements WHERE status = 'PENDING') AS pending_merchant_settlements,
        (SELECT count(*)::int FROM courier_payouts WHERE status = 'PENDING') AS pending_courier_payouts`
    );
    const row = counts.rows[0];
    const succeededWithoutOrderPaid = await this.database.query(
      `SELECT p.id AS payment_id, p.provider, p.status AS payment_status, o.id AS order_id, o.order_number, o.payment_status AS order_payment_status
       FROM payments p JOIN orders o ON o.id = p.order_id
       WHERE p.status = 'SUCCEEDED' AND o.payment_status NOT IN ('PAID','PARTIALLY_REFUNDED','REFUNDED')
       ORDER BY p.updated_at DESC LIMIT 20`
    );
    const paidWithoutSucceededPayment = await this.database.query(
      `SELECT o.id AS order_id, o.order_number, o.payment_status, o.status
       FROM orders o WHERE o.payment_status IN ('PAID','PARTIALLY_REFUNDED')
         AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status IN ('SUCCEEDED','REFUNDED','PARTIALLY_REFUNDED'))
       ORDER BY o.created_at DESC LIMIT 20`
    );
    return {
      counts: {
        pendingPayments: row?.pending_payments ?? 0, expiredPayments: row?.expired_payments ?? 0,
        invalidWebhooks: row?.invalid_webhooks ?? 0, failedWebhooks: row?.failed_webhooks ?? 0,
        succeededUnreflected: row?.succeeded_unreflected ?? 0, paidWithoutPayment: row?.paid_without_payment ?? 0,
        pendingMerchantSettlements: row?.pending_merchant_settlements ?? 0, pendingCourierPayouts: row?.pending_courier_payouts ?? 0
      },
      issues: {
        succeededWithoutOrderPaid: succeededWithoutOrderPaid.rows,
        paidWithoutSucceededPayment: paidWithoutSucceededPayment.rows
      }
    };
  }

  async listWebhookEvents(filter: string | undefined, limit: number, offset: number) {
    const result = await this.database.query<{
      id: string; provider: string; provider_event_id: string; signature_valid: boolean;
      processed_at: Date | null; processing_error: string | null; created_at: Date;
    }>(
      `SELECT id, provider, provider_event_id, signature_valid, processed_at, processing_error, created_at
       FROM payment_webhook_events
       WHERE ($1::text IS NULL
         OR ($1 = 'failed' AND processing_error IS NOT NULL)
         OR ($1 = 'invalid' AND signature_valid = false)
         OR ($1 = 'unprocessed' AND processed_at IS NULL))
       ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
      [filter ?? null, limit, offset]
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id, provider: row.provider, providerEventId: row.provider_event_id, signatureValid: row.signature_valid,
        processedAt: row.processed_at?.toISOString() ?? null, processingError: row.processing_error,
        createdAt: row.created_at.toISOString(), replayable: row.signature_valid && (row.processing_error !== null || row.processed_at === null)
      }))
    };
  }

  async replayWebhookEvent(input: Readonly<{ eventId: string; actorUserId: string; requestId: string | null }>) {
    const result = await this.database.query<{ id: string; provider: string; payload: Record<string, unknown>; signature_valid: boolean; processed_at: Date | null; processing_error: string | null }>(
      "SELECT id, provider, payload, signature_valid, processed_at, processing_error FROM payment_webhook_events WHERE id = $1",
      [input.eventId]
    );
    const event = result.rows[0];
    if (!event) throw new NotFoundException("Webhook event not found.");
    if (!event.signature_valid) throw new BadRequestException("Only webhook events with a valid signature can be replayed.");
    if (event.processed_at && !event.processing_error) throw new ConflictException("This webhook event has already been processed.");
    try {
      await this.applyWebhookPayload(event.payload, event.id, event.provider);
    } catch (error) {
      await this.database.query("UPDATE payment_webhook_events SET processed_at = now(), processing_error = $2 WHERE id = $1", [event.id, error instanceof Error ? error.message : "unknown"]);
      throw error;
    }
    await this.audit.record({
      actorUserId: input.actorUserId, action: "payment.webhook_replayed", entityType: "payment_webhook_event",
      entityId: event.id, requestId: input.requestId, metadata: { provider: event.provider, previousError: event.processing_error }
    });
    return { replayed: true };
  }

  async reconcilePayments(input: Readonly<{ actorUserId: string; requestId: string | null; paymentId?: string | undefined; limit: number }>) {
    const result = await this.database.query<PaymentRow>(
      `SELECT * FROM payments
       WHERE provider <> 'cash' AND status = 'PENDING' AND provider_reference IS NOT NULL
         AND created_at < now() - interval '2 minutes'
         AND ($1::uuid IS NULL OR id = $1)
       ORDER BY created_at ASC LIMIT $2`,
      [input.paymentId ?? null, input.limit]
    );
    const summary = { checked: result.rows.length, succeeded: 0, failed: 0, pending: 0, errors: 0, issues: [] as Array<{ paymentId: string; reason: string }> };
    for (const payment of result.rows) {
      const method = paymentMethodFromProvider(payment.provider);
      if (!method) {
        summary.errors++;
        summary.issues.push({ paymentId: payment.id, reason: `Unsupported payment provider ${payment.provider}.` });
        continue;
      }
      try {
        const remote = await this.providerFor(method).fetchStatus({
          providerReference: payment.provider_reference ?? "", amountMinor: Number(payment.amount_minor), currency: payment.currency
        });
        if (payment.provider === "chapa" && remote.providerFeeMinor !== undefined) {
          await this.database.query("UPDATE payments SET provider_fee_minor = $2, updated_at = now() WHERE id = $1", [payment.id, remote.providerFeeMinor]);
        }
        if (remote.status === "succeeded") {
          if (remote.amountMinor !== undefined && remote.amountMinor !== Number(payment.amount_minor)) {
            summary.issues.push({ paymentId: payment.id, reason: `Provider amount ${remote.amountMinor} does not match ${payment.amount_minor}.` });
            continue;
          }
          await this.markSucceeded(payment, input.requestId);
          summary.succeeded++;
          await this.audit.record({
            actorUserId: input.actorUserId, action: "payment.reconciled_succeeded", entityType: "payment",
            entityId: payment.id, requestId: input.requestId, metadata: { provider: payment.provider }
          });
        } else if (remote.status === "failed") {
          await this.database.withTransaction(async (client) => {
            const failureReason = remote.failureReason ?? `Provider reported ${remote.status}`;
            await client.query("UPDATE payments SET status = 'FAILED', failure_reason = $2, updated_at = now() WHERE id = $1 AND status = 'PENDING'", [payment.id, failureReason]);
            await client.query("INSERT INTO payment_attempts (payment_id, status, provider_reference) VALUES ($1,'FAILED',$2)", [payment.id, payment.provider_reference]);
            await client.query("UPDATE orders SET payment_status = 'FAILED' WHERE id = $1 AND payment_status = 'PENDING'", [payment.order_id]);
            await this.audit.record({
              actorUserId: input.actorUserId, action: "payment.reconciled_failed", entityType: "payment",
              entityId: payment.id, requestId: input.requestId, metadata: { provider: payment.provider, failureReason }
            }, client);
          });
          summary.failed++;
        } else {
          summary.pending++;
          if (remote.status === "unknown" || remote.failureReason) {
            summary.issues.push({ paymentId: payment.id, reason: remote.failureReason ?? "Provider returned an unknown status." });
          }
        }
      } catch (error) {
        summary.errors++;
        summary.issues.push({ paymentId: payment.id, reason: error instanceof Error ? error.message : "Reconciliation failed." });
      }
    }
    await this.audit.record({
      actorUserId: input.actorUserId, action: "payment.reconciliation_run", entityType: "payment", entityId: null, requestId: input.requestId,
      metadata: { checked: summary.checked, succeeded: summary.succeeded, failed: summary.failed, pending: summary.pending, errors: summary.errors }
    });
    return summary;
  }

  async listRefunds(status: string | undefined, limit: number, offset: number) {
    const result = await this.database.query(
      `SELECT r.*, o.order_number, u.phone_e164 AS requester_phone
       FROM refunds r JOIN orders o ON o.id = r.order_id JOIN users u ON u.id = r.requested_by
       WHERE ($1::text IS NULL OR r.status = $1) ORDER BY r.created_at ASC LIMIT $2 OFFSET $3`,
      [status ?? null, limit, offset]
    );
    return {
      items: result.rows.map((row) => ({
        id: row.id as string, orderId: row.order_id as string, orderNumber: row.order_number as string,
        amountMinor: Number(row.amount_minor), currency: row.currency as string, status: row.status as string,
        reason: row.reason as string, providerReference: row.provider_reference as string | null,
        requesterPhone: row.requester_phone as string | null, createdAt: (row.created_at as Date).toISOString()
      }))
    };
  }

  async reviewRefund(input: Readonly<{ refundId: string; actorUserId: string; decision: "approve" | "reject"; note?: string | undefined; requestId: string | null }>) {
    const note = input.note?.trim() || null;
    if (input.decision === "reject" && !note) {
      throw new BadRequestException("A reason is required when rejecting a refund.");
    }
    const staged = await this.database.withTransaction(async (client) => {
      const result = await client.query<{ id: string; payment_id: string; order_id: string; amount_minor: string; currency: string; status: string; reason: string }>(
        "SELECT * FROM refunds WHERE id = $1 FOR UPDATE", [input.refundId]
      );
      const refund = result.rows[0];
      if (!refund) throw new NotFoundException("Refund not found.");
      if (refund.status !== "PENDING") throw new ConflictException("Only pending refunds can be reviewed.");
      if (input.decision === "reject") {
        await client.query("UPDATE refunds SET status = 'REJECTED', reviewed_by = $2, reviewed_at = now(), updated_at = now(), failure_reason = $3 WHERE id = $1", [refund.id, input.actorUserId, note]);
        await client.query("UPDATE orders SET status = 'CANCELLED' WHERE id = $1 AND status = 'REFUND_PENDING'", [refund.order_id]);
        await this.audit.record({ actorUserId: input.actorUserId, action: "refund.rejected", entityType: "refund", entityId: refund.id, requestId: input.requestId, metadata: { note } }, client);
        return null;
      }
      await client.query("UPDATE refunds SET status = 'PROCESSING', reviewed_by = $2, reviewed_at = now(), updated_at = now() WHERE id = $1", [refund.id, input.actorUserId]);
      const payment = await client.query<PaymentRow>("SELECT * FROM payments WHERE id = $1 FOR UPDATE", [refund.payment_id]);
      return { refund, payment: payment.rows[0] };
    });
    if (!staged) return { status: "REJECTED" as const };
    const { refund, payment } = staged;
    if (!payment) throw new NotFoundException("The payment for this refund no longer exists.");
    let result: RefundResult = { status: "succeeded", providerReference: payment.provider_reference ?? refund.id };
    if (payment.provider !== "cash") {
      const method = paymentMethodFromProvider(payment.provider);
      if (!method) throw new BadRequestException(`Unsupported payment provider ${payment.provider}.`);
      const order = await this.database.query<{ total_minor: string }>("SELECT total_minor FROM orders WHERE id = $1", [refund.order_id]);
      const fullRefund = Number(refund.amount_minor) >= Number(order.rows[0]?.total_minor ?? "0");
      result = await this.providerFor(method).refund({
        providerReference: payment.provider_reference ?? "",
        amountMinor: Number(refund.amount_minor),
        currency: refund.currency,
        reason: refund.reason,
        idempotencyKey: `refund-${refund.id}`,
        fullRefund
      });
    }
    await this.database.withTransaction(async (client) => {
      if (result.status === "failed") {
        await client.query("UPDATE refunds SET status = 'FAILED', provider_reference = COALESCE($2, provider_reference), failure_reason = $3, updated_at = now() WHERE id = $1", [refund.id, result.providerReference, result.failureReason ?? "Provider refund failed"]);
        await this.audit.record({ actorUserId: input.actorUserId, action: "refund.failed", entityType: "refund", entityId: refund.id, requestId: input.requestId, metadata: { failure: result.failureReason ?? null } }, client);
        return;
      }
      await client.query("UPDATE refunds SET status = $2, provider_reference = COALESCE($3, provider_reference), completed_at = now(), updated_at = now() WHERE id = $1", [refund.id, result.status === "pending" ? "PROCESSING" : "SUCCEEDED", result.providerReference]);
      if (result.status === "succeeded") {
        const order = await client.query<{ id: string; status: string; total_minor: string; discount_minor: string; currency: string; order_number: string }>(
          "SELECT id, status, total_minor, discount_minor, currency, order_number FROM orders WHERE id = $1 FOR UPDATE", [refund.order_id]
        );
        const orderRow = order.rows[0];
        if (!orderRow) throw new NotFoundException("Order not found.");
        const fullRefund = Number(refund.amount_minor) >= Number(orderRow.total_minor);
        await client.query("UPDATE orders SET payment_status = $2, status = $3, version = version + 1 WHERE id = $1", [orderRow.id, fullRefund ? "REFUNDED" : "PARTIALLY_REFUNDED", fullRefund ? "REFUNDED" : orderRow.status]);
        await this.postRefundLedger(client, refund.id, orderRow, Number(refund.amount_minor), fullRefund);
        await this.notifications.create({ userId: payment.user_id, type: "refund.succeeded", title: "Refund completed", body: `Your refund for order ${orderRow.order_number} has been processed.`, data: { orderId: orderRow.id, refundId: refund.id } }, client);
        await this.audit.record({ actorUserId: input.actorUserId, action: "refund.succeeded", entityType: "refund", entityId: refund.id, requestId: input.requestId, metadata: { amountMinor: Number(refund.amount_minor) } }, client);
      }
    });
    return { status: result.status };
  }

  private async markSucceeded(payment: PaymentRow, requestId: string | null): Promise<void> {
    let parcelRequestId: string | null = null;
    await this.database.withTransaction(async (client) => {
      const result = await client.query<PaymentRow>("SELECT * FROM payments WHERE id = $1 FOR UPDATE", [payment.id]);
      const row = result.rows[0];
      if (!row) throw new NotFoundException("Payment not found.");
      parcelRequestId = row.parcel_request_id;
      if (row.status === "SUCCEEDED" || row.status === "REFUNDED") return;
      if ((row.order_id === null) === (row.parcel_request_id === null)) throw new ConflictException("Payment must reference exactly one order or parcel request.");
      await client.query("UPDATE payments SET status = 'SUCCEEDED', paid_at = now(), failure_reason = NULL, updated_at = now() WHERE id = $1", [row.id]);
      await client.query("INSERT INTO payment_attempts (payment_id, status, provider_reference) VALUES ($1,'SUCCEEDED',$2)", [row.id, row.provider_reference]);
      if (row.order_id) await this.orders.markPaymentSucceeded(row.order_id, row.id, requestId, client);
      else if (row.parcel_request_id) await this.markParcelPaymentSucceeded(client, row, requestId);
    });
    // A late provider success for a cancelled, failed or expired parcel is
    // first persisted and escrowed transactionally. The provider refund starts
    // only after that transaction commits, so webhook retries cannot erase a
    // real collection because dispatch eligibility changed in the meantime.
    if (parcelRequestId) await this.refundParcelIfUnassigned(parcelRequestId, "Parcel request became terminal before payment confirmation.");
  }

  private async markParcelPaymentSucceeded(client: PoolClient, payment: PaymentRow, requestId: string | null): Promise<void> {
    const result = await client.query<{
      id: string; requester_user_id: string; status: string; payment_status: string; assigned_courier_user_id: string | null;
      estimated_price_minor: string; currency: string;
    }>(
      "SELECT id, requester_user_id, status, payment_status, assigned_courier_user_id, estimated_price_minor, currency FROM parcel_requests WHERE id = $1 FOR UPDATE",
      [payment.parcel_request_id]
    );
    const parcel = result.rows[0];
    if (!parcel) throw new NotFoundException("Parcel request not found.");
    const quoteMatches = Number(parcel.estimated_price_minor) === Number(payment.amount_minor) && parcel.currency === payment.currency;
    const canDispatch = quoteMatches && parcel.payment_status !== "PAID" && ["quoted", "requested"].includes(parcel.status);
    const commissionBps = payment.parcel_commission_bps ?? PARCEL_COMMISSION_DEFAULT_BPS;
    await client.query(
      `INSERT INTO parcel_financials (parcel_request_id, payment_id, total_amount_minor, platform_commission_bps, currency)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (parcel_request_id) DO NOTHING`,
      [parcel.id, payment.id, payment.amount_minor, commissionBps, payment.currency]
    );
    await client.query(
      `UPDATE parcel_requests SET payment_status = 'PAID',
          status = CASE WHEN $2::boolean THEN 'requested' ELSE status END, updated_at = now()
       WHERE id = $1`, [parcel.id, canDispatch]
    );
    if (canDispatch && parcel.status === "quoted") {
      await client.query(
        `INSERT INTO parcel_status_events (parcel_request_id, from_status, to_status, actor_user_id, metadata)
         VALUES ($1,'quoted','requested',NULL,$2)`,
        [parcel.id, JSON.stringify({ paymentId: payment.id })]
      );
      await client.query(
        "INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload) VALUES ('parcel.payment_succeeded','parcel_request',$1,$2)",
        [parcel.id, JSON.stringify({ parcelRequestId: parcel.id, paymentId: payment.id })]
      );
    }
    await this.ledger.post({
      referenceType: "parcel_payment", referenceId: payment.id, description: `Prepayment for parcel ${parcel.id}`,
      lines: [
        { accountCode: "payment_clearing", side: "debit", amountMinor: Number(payment.amount_minor), currency: payment.currency },
        { accountCode: "parcel_escrow", side: "credit", amountMinor: Number(payment.amount_minor), currency: payment.currency }
      ], metadata: { parcelRequestId: parcel.id }
    }, client);
    await this.notifications.create({
      userId: parcel.requester_user_id,
      type: canDispatch ? "parcel.payment_succeeded" : "parcel.payment_refund_required",
      title: canDispatch ? "Parcel payment confirmed" : "Parcel payment received",
      body: canDispatch ? "Your parcel is paid and available for courier dispatch." : "The parcel can no longer be dispatched. We are processing a refund.",
      data: { parcelRequestId: parcel.id, paymentId: payment.id }
    }, client);
    await this.audit.record({
      actorUserId: null, action: canDispatch ? "parcel.payment_confirmed" : "parcel.payment_refund_required",
      entityType: "parcel_request", entityId: parcel.id,
      requestId, metadata: {
        paymentId: payment.id, amountMinor: Number(payment.amount_minor), currency: payment.currency,
        parcelStatus: parcel.status, quoteMatches, assignedCourier: parcel.assigned_courier_user_id !== null
      }
    }, client);
  }

  /**
   * Refunds captured parcel funds only after the parcel is terminal and has no
   * courier assignment. A PROCESSING row reserves the idempotency key before
   * contacting a provider, so retries reuse the same provider idempotency key.
   */
  async refundParcelIfUnassigned(parcelRequestId: string, reason: string, retryProcessing = false): Promise<ParcelRefundOutcome> {
    const staged = await this.database.withTransaction(async (client) => {
      const parcelResult = await client.query<{
        id: string; status: string; payment_status: string; assigned_courier_user_id: string | null;
      }>("SELECT id, status, payment_status, assigned_courier_user_id FROM parcel_requests WHERE id = $1 FOR UPDATE", [parcelRequestId]);
      const parcel = parcelResult.rows[0];
      if (!parcel) throw new NotFoundException("Parcel request not found.");
      if (parcel.assigned_courier_user_id !== null) return { outcome: { status: "not_required", parcelRequestId, reason: "courier_assigned" } as const };
      if (!["cancelled", "failed", "expired"].includes(parcel.status)) {
        return { outcome: { status: "not_required", parcelRequestId, reason: "parcel_not_terminal" } as const };
      }
      if (!["PAID", "REFUNDED"].includes(parcel.payment_status)) {
        return { outcome: { status: "not_required", parcelRequestId, reason: "parcel_not_paid" } as const };
      }
      const paymentResult = await client.query<PaymentRow>(
        `SELECT * FROM payments WHERE parcel_request_id = $1 AND status IN ('SUCCEEDED','REFUNDED')
         ORDER BY paid_at DESC NULLS LAST, created_at DESC LIMIT 1 FOR UPDATE`, [parcelRequestId]
      );
      const payment = paymentResult.rows[0];
      if (!payment) return { outcome: { status: "failed", parcelRequestId, reason: "successful_payment_missing" } as const };
      const existingResult = await client.query<{
        id: string; status: string; amount_minor: string; currency: string; idempotency_key: string;
        provider_reference: string | null; payment_id: string;
      }>("SELECT * FROM parcel_refunds WHERE parcel_request_id = $1 FOR UPDATE", [parcelRequestId]);
      const existing = existingResult.rows[0];
      if (existing?.status === "SUCCEEDED") {
        return { outcome: { status: "succeeded", parcelRequestId, refundId: existing.id, amountMinor: Number(existing.amount_minor), currency: existing.currency } as const };
      }
      if ((existing?.status === "PROCESSING" || existing?.status === "PENDING") && !retryProcessing) {
        return { outcome: { status: "processing", parcelRequestId, refundId: existing.id, amountMinor: Number(existing.amount_minor), currency: existing.currency } as const };
      }
      if (parcel.payment_status === "REFUNDED" && !existing) {
        return { outcome: { status: "not_required", parcelRequestId, reason: "already_refunded" } as const };
      }
      if (existing) {
        await client.query(
          `UPDATE parcel_refunds SET payment_id = $2, amount_minor = $3, currency = $4, status = 'PROCESSING',
              provider_reference = NULL, failure_reason = NULL, updated_at = now(), completed_at = NULL WHERE id = $1`,
          [existing.id, payment.id, payment.amount_minor, payment.currency]
        );
        return { payment, refundId: existing.id, amountMinor: Number(payment.amount_minor), currency: payment.currency, idempotencyKey: existing.idempotency_key };
      }
      const idempotencyKey = `parcel-refund-${parcelRequestId}`;
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO parcel_refunds (parcel_request_id, payment_id, amount_minor, currency, status, idempotency_key)
         VALUES ($1,$2,$3,$4,'PROCESSING',$5) RETURNING id`,
        [parcelRequestId, payment.id, payment.amount_minor, payment.currency, idempotencyKey]
      );
      const refundId = inserted.rows[0]?.id;
      if (!refundId) throw new Error("Parcel refund reservation failed.");
      return { payment, refundId, amountMinor: Number(payment.amount_minor), currency: payment.currency, idempotencyKey };
    });
    if ("outcome" in staged) return staged.outcome;

    let providerResult: RefundResult;
    try {
      const method = paymentMethodFromProvider(staged.payment.provider);
      if (!method || method === "cash") throw new BadRequestException(`Unsupported refund provider ${staged.payment.provider}.`);
      if (!staged.payment.provider_reference) throw new BadRequestException("The parcel payment has no provider reference.");
      providerResult = await this.providerFor(method).refund({
        providerReference: staged.payment.provider_reference, amountMinor: staged.amountMinor, currency: staged.currency,
        reason: reason.slice(0, 400), idempotencyKey: staged.idempotencyKey, fullRefund: true
      });
    } catch (error) {
      providerResult = {
        providerReference: staged.payment.provider_reference ?? staged.refundId,
        status: "failed", failureReason: error instanceof Error ? error.message : "Parcel refund provider failed."
      };
    }

    await this.database.withTransaction(async (client) => {
      const refundResult = await client.query<{ id: string; status: string }>("SELECT id, status FROM parcel_refunds WHERE id = $1 FOR UPDATE", [staged.refundId]);
      const refund = refundResult.rows[0];
      if (!refund || refund.status === "SUCCEEDED") return;
      if (providerResult.status === "failed") {
        await client.query(
          "UPDATE parcel_refunds SET status = 'FAILED', provider_reference = $2, failure_reason = $3, updated_at = now() WHERE id = $1",
          [staged.refundId, providerResult.providerReference, providerResult.failureReason ?? "Provider refund failed."]
        );
        await this.audit.record({
          actorUserId: null, action: "parcel.refund_failed", entityType: "parcel_request", entityId: parcelRequestId,
          requestId: null, metadata: { refundId: staged.refundId, reason: providerResult.failureReason ?? null }
        }, client);
        return;
      }
      if (providerResult.status === "pending") {
        await client.query(
          "UPDATE parcel_refunds SET status = 'PROCESSING', provider_reference = $2, failure_reason = NULL, updated_at = now() WHERE id = $1",
          [staged.refundId, providerResult.providerReference]
        );
        return;
      }
      const parcel = await client.query<{ status: string; payment_status: string; assigned_courier_user_id: string | null }>(
        "SELECT status, payment_status, assigned_courier_user_id FROM parcel_requests WHERE id = $1 FOR UPDATE", [parcelRequestId]
      );
      const parcelRow = parcel.rows[0];
      if (!parcelRow || parcelRow.assigned_courier_user_id !== null || !["cancelled", "failed", "expired"].includes(parcelRow.status)) {
        throw new ConflictException("Parcel state changed while its refund was being processed.");
      }
      await this.ledger.post({
        referenceType: "parcel_refund", referenceId: staged.refundId, description: `Refund for parcel ${parcelRequestId}`,
        lines: [
          { accountCode: "parcel_escrow", side: "debit", amountMinor: staged.amountMinor, currency: staged.currency },
          { accountCode: "payment_clearing", side: "credit", amountMinor: staged.amountMinor, currency: staged.currency }
        ], metadata: { parcelRequestId, paymentId: staged.payment.id, providerReference: providerResult.providerReference }
      }, client);
      await client.query(
        "UPDATE parcel_refunds SET status = 'SUCCEEDED', provider_reference = $2, failure_reason = NULL, completed_at = now(), updated_at = now() WHERE id = $1",
        [staged.refundId, providerResult.providerReference]
      );
      await client.query("UPDATE payments SET status = 'REFUNDED', updated_at = now() WHERE id = $1 AND status = 'SUCCEEDED'", [staged.payment.id]);
      await client.query("UPDATE parcel_requests SET payment_status = 'REFUNDED', updated_at = now() WHERE id = $1 AND payment_status = 'PAID'", [parcelRequestId]);
      await this.notifications.create({
        userId: staged.payment.user_id, type: "parcel.refund_succeeded", title: "Parcel payment refunded",
        body: "Your parcel payment has been refunded.", data: { parcelRequestId, refundId: staged.refundId, amountMinor: staged.amountMinor }
      }, client);
      await this.audit.record({
        actorUserId: null, action: "parcel.refund_succeeded", entityType: "parcel_request", entityId: parcelRequestId,
        requestId: null, metadata: { refundId: staged.refundId, paymentId: staged.payment.id, amountMinor: staged.amountMinor, currency: staged.currency }
      }, client);
    });
    if (providerResult.status === "failed") {
      return { status: "failed", parcelRequestId, refundId: staged.refundId, amountMinor: staged.amountMinor, currency: staged.currency, reason: providerResult.failureReason ?? "provider_refund_failed" };
    }
    if (providerResult.status === "pending") {
      return { status: "processing", parcelRequestId, refundId: staged.refundId, amountMinor: staged.amountMinor, currency: staged.currency };
    }
    return { status: "succeeded", parcelRequestId, refundId: staged.refundId, amountMinor: staged.amountMinor, currency: staged.currency };
  }

  /** Called inside the parcel delivery-code transaction after the request is marked delivered. */
  async recordParcelDelivered(parcelRequestId: string, courierUserId: string, client: PoolClient): Promise<void> {
    const parcelResult = await client.query<{ id: string; status: string; payment_status: string; assigned_courier_user_id: string | null }>(
      "SELECT id, status, payment_status, assigned_courier_user_id FROM parcel_requests WHERE id = $1 FOR UPDATE",
      [parcelRequestId]
    );
    const parcel = parcelResult.rows[0];
    if (!parcel) throw new NotFoundException("Parcel request not found.");
    if (parcel.status !== "delivered" || parcel.assigned_courier_user_id !== courierUserId) {
      throw new ConflictException("Only the assigned courier can settle a delivered parcel.");
    }
    if (parcel.payment_status !== "PAID") throw new ConflictException("A parcel must be paid before it can be completed.");
    const financialResult = await client.query<{
      payment_id: string; total_amount_minor: string; platform_commission_bps: number; currency: string;
      courier_user_id: string | null; courier_earning_minor: string | null;
    }>("SELECT * FROM parcel_financials WHERE parcel_request_id = $1 FOR UPDATE", [parcelRequestId]);
    const financial = financialResult.rows[0];
    if (!financial) throw new ConflictException("Parcel payment escrow is missing.");
    if (financial.courier_earning_minor !== null) {
      if (financial.courier_user_id !== courierUserId) throw new ConflictException("Parcel earnings are already assigned to another courier.");
      return;
    }
    const total = Number(financial.total_amount_minor);
    const platformRevenue = Math.floor(total * financial.platform_commission_bps / 10_000);
    const courierEarning = total - platformRevenue;
    if (!Number.isSafeInteger(total) || total <= 0 || platformRevenue < 0 || courierEarning < 0) {
      throw new ConflictException("Parcel financial totals are invalid.");
    }
    await client.query(
      `UPDATE parcel_financials SET courier_user_id = $2, platform_revenue_minor = $3,
          courier_earning_minor = $4, delivered_at = now()
       WHERE parcel_request_id = $1 AND courier_earning_minor IS NULL`,
      [parcelRequestId, courierUserId, platformRevenue, courierEarning]
    );
    await this.ledger.post({
      referenceType: "parcel_delivery", referenceId: parcelRequestId, description: `Settled parcel ${parcelRequestId}`,
      lines: [
        { accountCode: "parcel_escrow", side: "debit", amountMinor: total, currency: financial.currency },
        { accountCode: "platform_revenue", side: "credit", amountMinor: platformRevenue, currency: financial.currency },
        { accountCode: "courier_payable", side: "credit", amountMinor: courierEarning, currency: financial.currency }
      ], metadata: { courierUserId, paymentId: financial.payment_id }
    }, client);
    await this.audit.record({
      actorUserId: courierUserId, action: "parcel.earning_recorded", entityType: "parcel_request", entityId: parcelRequestId,
      requestId: null, metadata: { courierEarningMinor: courierEarning, platformRevenueMinor: platformRevenue, currency: financial.currency }
    }, client);
  }

  private async markPaymentFailed(payment: PaymentRow, reason: string): Promise<void> {
    await this.database.withTransaction(async (client) => {
      await client.query(
        "UPDATE payments SET status = 'FAILED', failure_reason = $2, updated_at = now() WHERE id = $1 AND status = 'PENDING'",
        [payment.id, reason]
      );
      if (payment.order_id) {
        await client.query("UPDATE orders SET payment_status = 'FAILED' WHERE id = $1 AND payment_status = 'PENDING'", [payment.order_id]);
      } else if (payment.parcel_request_id) {
        await client.query("UPDATE parcel_requests SET payment_status = 'FAILED' WHERE id = $1 AND payment_status = 'PENDING'", [payment.parcel_request_id]);
      }
    });
  }

  private async postRefundLedger(client: import("pg").PoolClient, refundId: string, order: Readonly<{ id: string; total_minor: string; discount_minor: string; currency: string }>, amountMinor: number, fullRefund: boolean): Promise<void> {
    if (!fullRefund) {
      await this.ledger.post({
        referenceType: "refund", referenceId: refundId, description: "Partial refund",
        lines: [
          { accountCode: "refund_expense", side: "debit", amountMinor, currency: order.currency },
          { accountCode: "payment_clearing", side: "credit", amountMinor, currency: order.currency }
        ]
      }, client);
      return;
    }
    const financials = await client.query<{ merchant_gross_minor: string; commission_minor: string; courier_earning_minor: string; platform_revenue_minor: string; tax_minor: string; tip_minor: string }>(
      "SELECT * FROM order_financials WHERE order_id = $1", [order.id]
    );
    const financial = financials.rows[0];
    if (!financial) throw new Error("Cannot post a refund without order financials.");
    await this.ledger.post({
      referenceType: "refund", referenceId: refundId, description: "Full refund reversal",
      lines: [
        { accountCode: "merchant_payable", side: "debit", amountMinor: Number(financial.merchant_gross_minor) - Number(financial.commission_minor), currency: order.currency },
        { accountCode: "platform_revenue", side: "debit", amountMinor: Number(financial.platform_revenue_minor), currency: order.currency },
        { accountCode: "courier_payable", side: "debit", amountMinor: Number(financial.courier_earning_minor), currency: order.currency },
        { accountCode: "tax_payable", side: "debit", amountMinor: Number(financial.tax_minor), currency: order.currency },
        { accountCode: "tips_payable", side: "debit", amountMinor: Number(financial.tip_minor), currency: order.currency },
        { accountCode: "payment_clearing", side: "credit", amountMinor: Number(order.total_minor), currency: order.currency },
        { accountCode: "discount_expense", side: "credit", amountMinor: Number(order.discount_minor), currency: order.currency }
      ]
    }, client);
  }

  private checkoutReturnUrls(order: Readonly<{ id: string; order_number: string; merchant_id?: string; checkout_channel?: string }>): { returnUrl: string; cancelUrl: string } {
    const isStorefrontOrder = order.merchant_id && ["web_storefront", "qr_table", "qr_pickup"].includes(order.checkout_channel ?? "");
    if (isStorefrontOrder) {
      const storefrontBase = (this.config.publicStorefrontBaseUrl ?? "https://delivery-merchant-azure.vercel.app").replace(/\/$/, "");
      const buildStorefront = (result: "success" | "cancelled") => {
        const url = new URL(`/store/${encodeURIComponent(order.merchant_id!)}`, `${storefrontBase}/`);
        url.searchParams.set("orderId", order.id);
        url.searchParams.set("paymentResult", result);
        return url.toString();
      };
      return { returnUrl: buildStorefront("success"), cancelUrl: buildStorefront("cancelled") };
    }
    const fallback = `${this.config.publicApiBaseUrl.replace(/\/$/, "")}/api/v1/payments/return`;
    const build = (base: string, result: "success" | "cancelled"): string => {
      try {
        const url = new URL(base);
        url.searchParams.set("orderId", order.id);
        url.searchParams.set("orderNumber", order.order_number);
        url.searchParams.set("result", result);
        return url.toString();
      } catch {
        return base;
      }
    };
    return {
      returnUrl: build(this.config.paymentReturnUrl ?? fallback, "success"),
      cancelUrl: build(this.config.paymentCancelUrl ?? this.config.paymentReturnUrl ?? fallback, "cancelled")
    };
  }

  private providerFor(method: PaymentMethod): PaymentProvider {
    if (method === "chapa") {
      if (!this.config.chapaSecretKey) throw new ServiceUnavailableException("Chapa is not configured.");
      return new ChapaPaymentProvider(this.config.chapaSecretKey, this.config.chapaWebhookSecret, {
        baseUrl: this.config.chapaBaseUrl,
        callbackUrl: `${this.config.publicApiBaseUrl.replace(/\/$/, "")}/api/v1/payments/webhooks/chapa`
      });
    }
    if (method === "stripe") {
      if (!this.config.stripeSecretKey) throw new ServiceUnavailableException("Stripe is not configured.");
      return new StripePaymentProvider(this.config.stripeSecretKey, this.config.stripeWebhookSecret);
    }
    if (method === "telebirr") {
      const required = {
        fabricAppId: this.config.telebirrFabricAppId,
        appSecret: this.config.telebirrAppSecret,
        merchantAppId: this.config.telebirrMerchantAppId,
        merchantCode: this.config.telebirrMerchantCode,
        privateKey: this.config.telebirrPrivateKey,
        publicKey: this.config.telebirrPublicKey
      };
      if (Object.values(required).some((value) => !value)) throw new ServiceUnavailableException("Telebirr is not configured.");
      return new TelebirrPaymentProvider({
        baseUrl: this.config.telebirrBaseUrl,
        webBaseUrl: this.config.telebirrWebBaseUrl,
        fabricAppId: required.fabricAppId!,
        appSecret: required.appSecret!,
        merchantAppId: required.merchantAppId!,
        merchantCode: required.merchantCode!,
        privateKey: required.privateKey!,
        publicKey: required.publicKey!,
        notifyUrl: this.config.telebirrNotifyUrl,
        redirectUrl: this.config.telebirrRedirectUrl ?? this.config.paymentReturnUrl ?? this.config.publicApiBaseUrl
      });
    }
    if (method === "sandbox") return new SandboxPaymentProvider(this.config.publicApiBaseUrl, this.config.paymentWebhookSecret);
    throw new BadRequestException("Cash payments do not use a payment provider.");
  }

  private toPaymentView(row: PaymentRow) {
    return {
      id: row.id, orderId: row.order_id, provider: row.provider, status: row.status,
      amountMinor: Number(row.amount_minor), currency: row.currency, checkoutUrl: row.checkout_url,
      providerReference: row.provider_reference, expiresAt: row.expires_at?.toISOString() ?? null,
      paidAt: row.paid_at?.toISOString() ?? null
    };
  }
}



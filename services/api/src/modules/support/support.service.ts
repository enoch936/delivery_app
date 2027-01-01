import { BadRequestException, ForbiddenException, HttpException, HttpStatus, Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import { DatabaseService } from "../../database/database.service.js";
import { RedisService } from "../../redis/redis.service.js";
import { AuditService } from "../../common/audit.service.js";
import { StorageService } from "../../common/storage/storage.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { SUPPORT_CATEGORIES, SUPPORT_FAQS, RUNTIME_CONFIG, SUPPORT_STATUS_TRANSITIONS, SUPPORT_TICKET_STATUSES, DEFAULT_SUPPORT_SLA_POLICY, canTransitionSupportStatus, isSupportTicketStatus, normalizeSupportPriority, supportStatusRequiresReason } from "./support.types.js";
import type { SupportSlaPolicy, SupportTicketPriority } from "./support.types.js";
import type { RuntimeConfig } from "../../config/runtime-config.js";

type TicketRow = {
  id: string; ticket_number: string | number | null; user_id: string; order_id: string | null; merchant_id: string | null;
  subject: string; description: string | null; category: string; subcategory: string | null; status: string; priority: string;
  requester_role: string; source: string; assigned_to: string | null; resolution_note: string | null; rating: number | null;
  rating_comment: string | null; rated_at: Date | null; created_at: Date; updated_at: Date; last_message_at: Date | null; last_message_by: string | null;
  reopened_at: Date | null; reopen_count: number; order_number: string | null; requester_name: string | null; requester_phone: string | null;
  assigned_name: string | null; requester_last_read_at: Date | null; staff_last_read_at: Date | null; requester_last_read_message_id: string | null; staff_last_read_message_id: string | null;
};

const CATEGORIES = new Map(SUPPORT_CATEGORIES.map((category) => [category.code, category]));
const ALLOWED_ATTACHMENT_TYPES = new Map<string, string>([["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"], ["application/pdf", "pdf"], ["text/plain", "txt"]]);
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const MAX_ATTACHMENTS_PER_MESSAGE = 5;

@Injectable()
export class SupportService {
  private static readonly RATE_LIMITS = {
    attachment: { max: 20, windowMs: 10 * 60 * 1000 },
    create: { max: 10, windowMs: 60 * 60 * 1000 },
    reply: { max: 30, windowMs: 10 * 60 * 1000 },
  } as const;

  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly storage: StorageService,
    @Inject(RUNTIME_CONFIG) private readonly config: RuntimeConfig,
    @Optional() private readonly redis: RedisService | null = null
  ) {}

  private async publishSupportEvent(
    type: "support.ticket.created" | "support.message.new" | "support.ticket.updated" | "support.ticket.read",
    ticket: Readonly<{ id: string; user_id: string; merchant_id?: string | null; ticket_number?: string | number | null }>,
    data: Record<string, unknown>,
    options: Readonly<{ staffOnly?: boolean }> = {}
  ): Promise<void> {
    if (!this.redis) return;
    const payload = {
      ticketId: ticket.id,
      ticketNumber: this.ticketNumber(ticket.ticket_number ?? null, ticket.id),
      ...data
    };
    void this.redis.publish("app:realtime", {
      targetRoles: ["admin", "support", "operations"],
      type,
      data: payload
    });
    if (options.staffOnly) return;
    const recipients = new Set<string>();
    if (ticket.user_id) recipients.add(ticket.user_id);
    if (ticket.merchant_id) {
      try {
        const merchantUsers = await this.database.query<{ user_id: string }>(
          `SELECT user_id FROM merchant_members
           WHERE merchant_id = $1 AND is_active = true
             AND ('support:manage' = ANY(permissions) OR role IN ('owner','manager'))`,
          [ticket.merchant_id]
        );
        for (const row of merchantUsers.rows) recipients.add(row.user_id);
      } catch {
        // Best-effort fan-out; requester still gets the live event.
      }
    }
    for (const userId of recipients) {
      void this.redis.publish("app:realtime", { userId, type, data: payload });
    }
  }

  private async enforceRateLimit(userId: string, action: keyof typeof SupportService.RATE_LIMITS) {
    const rule = SupportService.RATE_LIMITS[action];
    const key = `support:rate:${action}:${userId}`;
    const now = Date.now();
    const result = await this.database.query<{ count: number }>(
      `INSERT INTO support_settings (key, value_json, updated_at)
       VALUES ($1, jsonb_build_object('count', 1, 'resetAt', to_char(to_timestamp(($2::bigint + $3::bigint)/1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')), now())
       ON CONFLICT (key) DO UPDATE SET
         value_json = CASE
           WHEN COALESCE((support_settings.value_json->>'resetAt')::timestamptz, to_timestamp(0)) <= to_timestamp($2::bigint/1000.0)
             THEN jsonb_build_object('count', 1, 'resetAt', to_char(to_timestamp(($2::bigint + $3::bigint)/1000.0) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
             ELSE jsonb_build_object('count', COALESCE((support_settings.value_json->>'count')::int, 0) + 1, 'resetAt', support_settings.value_json->'resetAt')
         END,
         updated_at = now()
       RETURNING (value_json->>'count')::int AS count`,
      [key, now, rule.windowMs]
    );
    if (Number(result.rows[0]?.count ?? 0) > rule.max) throw new HttpException("Too many support requests. Please wait and try again.", HttpStatus.TOO_MANY_REQUESTS);
  }

  async create(userId: string, input: Readonly<{ subject: string; category: string; subcategory?: string | null; orderId: string | null; priority: string; message: string; source?: string; requesterRole?: string; attachmentIds?: readonly string[]; merchantId?: string | null }>) {
    await this.enforceRateLimit(userId, "create");
    const category = this.normalizeCategory(input.category, input.subcategory ?? null);
    const priority = this.normalizePriority(input.priority);
    const attachmentIds = this.normalizeAttachmentIds(input.attachmentIds);
    let merchantId: string | null = input.merchantId ?? null;
    let orderNumber: string | null = null;
    if (input.orderId) {
      if (merchantId) {
        const order = await this.database.query<{ merchant_id: string; order_number: string }>("SELECT merchant_id, order_number FROM orders WHERE id = $1 AND merchant_id = $2", [input.orderId, merchantId]);
        const row = order.rows[0];
        if (!row) throw new NotFoundException("Order not found.");
        orderNumber = row.order_number;
      } else if (input.requesterRole === "courier") {
        const order = await this.database.query<{ merchant_id: string; order_number: string }>(
          `SELECT o.merchant_id, o.order_number
           FROM orders o
           WHERE o.id = $1 AND (
             EXISTS (SELECT 1 FROM delivery_assignments da WHERE da.order_id = o.id AND da.courier_user_id = $2)
             OR EXISTS (SELECT 1 FROM dispatch_offers dof WHERE dof.order_id = o.id AND dof.courier_user_id = $2)
           )`,
          [input.orderId, userId]
        );
        const row = order.rows[0];
        if (!row) throw new NotFoundException("Order not found.");
        merchantId = row.merchant_id;
        orderNumber = row.order_number;
      } else {
        const order = await this.database.query<{ merchant_id: string; order_number: string }>("SELECT merchant_id, order_number FROM orders WHERE id = $1 AND user_id = $2", [input.orderId, userId]);
        const row = order.rows[0];
        if (!row) throw new NotFoundException("Order not found.");
        merchantId = row.merchant_id;
        orderNumber = row.order_number;
      }
    }
    const policy = await this.getSlaPolicy();
    const ticket = await this.database.withTransaction(async (client) => {
      const created = await client.query<{ id: string; ticket_number: string | number | null; created_at: Date }>(
        `INSERT INTO support_tickets (user_id, order_id, merchant_id, subject, description, category, subcategory, priority, requester_role, source, last_message_at, last_message_by, metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now(), $1, $11::jsonb)
         RETURNING id, ticket_number, created_at`,
        [userId, input.orderId, merchantId, input.subject.trim(), input.message.trim(), category.code, category.subcategory, priority, input.requesterRole ?? "customer", input.source ?? "app", JSON.stringify({ orderNumber, merchantId })]
      );
      const row = created.rows[0];
      if (!row) throw new Error("Ticket creation failed.");
      const sla = this.computeSlaDueDates(row.created_at, category.code, priority, policy);
      await client.query(`UPDATE support_tickets SET first_response_due_at=$2, resolution_due_at=$3, sla_due_at=$3, sla_policy_snapshot=$4::jsonb, priority=$5 WHERE id=$1`, [row.id, sla.firstResponseDueAt.toISOString(), sla.resolutionDueAt.toISOString(), JSON.stringify(sla.snapshot), priority]);
      const message = await client.query<{ id: string }>("INSERT INTO support_messages (ticket_id, sender_user_id, body) VALUES ($1,$2,$3) RETURNING id", [row.id, userId, input.message.trim()]);
      const messageId = message.rows[0]?.id;
      if (!messageId) throw new Error("Ticket message creation failed.");
      await this.attachToMessage(client, row.id, messageId, userId, attachmentIds, false);
      await client.query("INSERT INTO support_ticket_events (ticket_id, actor_user_id, event_type, to_status, note, metadata) VALUES ($1,$2,'created','OPEN',$3,$4)", [row.id, userId, "Ticket created", JSON.stringify({ category: category.code, subcategory: category.subcategory, orderId: input.orderId, attachmentCount: attachmentIds.length, merchantId, priority, firstResponseDueAt: sla.firstResponseDueAt.toISOString(), resolutionDueAt: sla.resolutionDueAt.toISOString() })]);
      await this.audit.record({ actorUserId: userId, action: "support.ticket_created", entityType: "support_ticket", entityId: row.id, requestId: null, metadata: { category: category.code, subcategory: category.subcategory, orderId: input.orderId, attachmentCount: attachmentIds.length, merchantId, source: input.source ?? "app", priority, firstResponseDueAt: sla.firstResponseDueAt.toISOString(), resolutionDueAt: sla.resolutionDueAt.toISOString() } }, client);
      await client.query("INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload) VALUES ('support.ticket_created','support_ticket',$1,$2)", [row.id, JSON.stringify({ ticketId: row.id, ticketNumber: this.ticketNumber(row.ticket_number, row.id), orderId: input.orderId, merchantId, priority })]);
      return row;
    });
    const createdAtIso = ticket.created_at.toISOString();
    const ticketNumber = this.ticketNumber(ticket.ticket_number, ticket.id);
    void this.publishSupportEvent(
      "support.ticket.created",
      { id: ticket.id, user_id: userId, merchant_id: merchantId, ticket_number: ticket.ticket_number },
      {
        ticket: {
          id: ticket.id,
          ticketNumber,
          subject: input.subject.trim(),
          category: category.code,
          subcategory: category.subcategory,
          status: "OPEN",
          priority,
          requesterRole: input.requesterRole ?? "customer",
          orderNumber,
          assignedTo: null,
          assigneeName: null,
          lastMessageAt: createdAtIso,
          createdAt: createdAtIso,
          updatedAt: createdAtIso,
          messageCount: 1
        }
      }
    );
    return { id: ticket.id, ticketNumber, status: "OPEN", createdAt: createdAtIso };
  }

  async uploadAttachment(userId: string, input: Readonly<{ fileName: string; contentType: string; dataBase64: string }>) {
    await this.enforceRateLimit(userId, "attachment");
    const contentType = input.contentType.trim().toLowerCase();
    const ext = ALLOWED_ATTACHMENT_TYPES.get(contentType);
    if (!ext) throw new BadRequestException("Unsupported attachment type. Use an image, PDF, or text file.");
    const raw = input.dataBase64.includes(",") ? input.dataBase64.split(",").pop() ?? "" : input.dataBase64;
    let buffer: Buffer;
    try { buffer = Buffer.from(raw, "base64"); } catch { throw new BadRequestException("Invalid attachment data."); }
    if (buffer.length < 1 || buffer.length > MAX_ATTACHMENT_BYTES) throw new BadRequestException("Attachment must be between 1 byte and 5 MB.");
    const detected = this.detectContentType(buffer);
    if (!detected || detected !== contentType) throw new BadRequestException("Attachment content does not match its declared type.");
    const safeName = this.sanitizeFileName(input.fileName, ext);
    const stored = await this.storage.put({
      ownerId: userId,
      fileName: safeName,
      contentType,
      data: buffer,
      folder: "support-attachments",
      visibility: "private"
    });
    const result = await this.database.query<{ id: string; created_at: Date }>(
      `INSERT INTO support_message_attachments (message_id, ticket_id, uploaded_by, storage_key, file_name, content_type, size_bytes, checksum_sha256, storage_provider)
       VALUES (NULL, NULL, $1, $2, $3, $4, $5, $6, $7) RETURNING id, created_at`,
      [userId, stored.url ?? stored.storageKey, safeName, contentType, buffer.length, stored.checksumSha256, stored.provider]
    );
    const row = result.rows[0];
    if (!row) throw new Error("Attachment upload failed.");
    await this.audit.record({ actorUserId: userId, action: "support.attachment_uploaded", entityType: "support_attachment", entityId: row.id, requestId: null, metadata: { contentType, sizeBytes: buffer.length, storageProvider: stored.provider } });
    return { id: row.id, fileName: safeName, contentType, sizeBytes: buffer.length, createdAt: row.created_at.toISOString() };
  }

  async downloadAttachment(userId: string, attachmentId: string, staff: boolean) {
    const result = await this.database.query<{ id: string; ticket_id: string | null; message_id: string | null; uploaded_by: string; storage_key: string; file_name: string; content_type: string; storage_provider: string | null; ticket_user_id: string | null; merchant_id: string | null; message_is_internal: boolean | null }>(
      `SELECT a.id, a.ticket_id, a.message_id, a.uploaded_by, a.storage_key, a.file_name, a.content_type, a.storage_provider,
              t.user_id AS ticket_user_id, t.merchant_id, m.is_internal AS message_is_internal
       FROM support_message_attachments a
       LEFT JOIN support_tickets t ON t.id = a.ticket_id
       LEFT JOIN support_messages m ON m.id = a.message_id
       WHERE a.id = $1`,
      [attachmentId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Attachment not found.");
    const staffAccess = staff || row.uploaded_by === userId && await this.isStaffUser(userId) || await this.isStaffUser(userId);
    if (row.message_is_internal && !staffAccess) throw new ForbiddenException("Attachment not found.");
    const canRead = staffAccess || row.uploaded_by === userId || row.ticket_user_id === userId || await this.isMerchantMember(userId, row.merchant_id);
    if (!canRead) throw new ForbiddenException("Attachment not found.");
    const body = await this.storage.read(row.storage_key, row.storage_provider, row.storage_key.startsWith("http") ? row.storage_key : null);
    return { body, fileName: row.file_name, contentType: row.content_type };
  }

  async mine(userId: string, status: string | undefined, limit: number, offset: number, category?: string) {
    const result = await this.database.query(
      `SELECT t.id, t.ticket_number, t.subject, t.description, t.category, t.subcategory, t.status, t.priority, t.created_at, t.updated_at, t.last_message_at, t.rating,
              o.order_number, (SELECT count(*)::int FROM support_messages sm WHERE sm.ticket_id = t.id AND sm.is_internal = false) AS message_count
       FROM support_tickets t LEFT JOIN orders o ON o.id = t.order_id
       WHERE t.user_id = $1 AND ($2::text IS NULL OR t.status = $2) AND ($3::text IS NULL OR t.category = $3)
       ORDER BY COALESCE(t.last_message_at, t.updated_at) DESC, t.created_at DESC LIMIT $4 OFFSET $5`,
      [userId, status ?? null, category ?? null, limit, offset]
    );
    return { items: result.rows.map((row) => ({
      id: row.id as string, ticketNumber: this.ticketNumber(row.ticket_number as string | number | null, row.id as string),
      subject: row.subject as string, description: row.description as string | null, category: row.category as string,
      subcategory: row.subcategory as string | null, status: row.status as string, priority: row.priority as string,
      orderNumber: row.order_number as string | null, messageCount: row.message_count as number,
      rating: row.rating as number | null, lastMessageAt: (row.last_message_at as Date | null)?.toISOString() ?? null,
      createdAt: (row.created_at as Date).toISOString(), updatedAt: (row.updated_at as Date).toISOString()
    })) };
  }

  async detail(userId: string, ticketId: string, staff: boolean, messageLimit?: number) {
    const ticket = await this.lookup(ticketId);
    const merchantMember = !staff && ticket.user_id !== userId ? await this.isMerchantMember(userId, ticket.merchant_id) : false;
    if (!staff && ticket.user_id !== userId && !merchantMember) throw new ForbiddenException("Ticket not found.");
    const limit = Number.isFinite(messageLimit) && (messageLimit as number) > 0 ? Math.min(Math.floor(messageLimit as number), 200) : null;
    const msgSql = limit
      ? `SELECT * FROM (SELECT m.id, m.sender_user_id, m.body, m.is_internal, m.created_at, u.display_name AS sender_name
         FROM support_messages m LEFT JOIN users u ON u.id = m.sender_user_id
         WHERE m.ticket_id = $1 AND ($2::boolean OR m.is_internal = false)
         ORDER BY m.created_at DESC LIMIT $3) recent ORDER BY created_at ASC`
      : `SELECT m.id, m.sender_user_id, m.body, m.is_internal, m.created_at, u.display_name AS sender_name
         FROM support_messages m LEFT JOIN users u ON u.id = m.sender_user_id
         WHERE m.ticket_id = $1 AND ($2::boolean OR m.is_internal = false)
         ORDER BY m.created_at ASC`;
    const msgParams = limit ? [ticketId, staff, limit] : [ticketId, staff];
    const [messages, attachments, events, users] = await Promise.all([
      this.database.query(msgSql, msgParams),
      this.database.query(`SELECT a.id, a.message_id, a.uploaded_by, a.storage_key, a.file_name, a.content_type, a.size_bytes, a.created_at, m.is_internal
         FROM support_message_attachments a LEFT JOIN support_messages m ON m.id = a.message_id
         WHERE a.ticket_id = $1 ORDER BY a.created_at ASC`, [ticketId]),
      this.database.query(`SELECT e.id, e.actor_user_id, e.event_type, e.from_status, e.to_status, e.note, e.metadata, e.created_at, u.display_name AS actor_name
         FROM support_ticket_events e LEFT JOIN users u ON u.id = e.actor_user_id
         WHERE e.ticket_id = $1 ORDER BY e.created_at ASC`, [ticketId]),
      this.database.query(`SELECT id, display_name FROM users WHERE id = ANY($1::uuid[])`, [[ticket.user_id, ticket.assigned_to, ticket.last_message_by].filter(Boolean)])
    ]);
    const names = new Map((users.rows as any[]).map((r) => [r.id as string, (r.display_name as string | null) ?? null]));
    const byMessage = new Map<string, any[]>();
    for (const row of attachments.rows as any[]) {
      if (!staff && row.is_internal) continue;
      const list = byMessage.get(row.message_id as string) ?? [];
      list.push(this.mapAttachment(row));
      byMessage.set(row.message_id as string, list);
    }
    const requesterLastReadAt = (ticket as any).requester_last_read_at as Date | null;
    const staffLastReadAt = (ticket as any).staff_last_read_at as Date | null;
    const lastPublicMessage = [...(messages.rows as any[])].reverse().find((m) => !m.is_internal);
    return {
      id: ticket.id, ticketNumber: this.ticketNumber(ticket.ticket_number, ticket.id), subject: ticket.subject,
      description: ticket.description ?? ticket.subject, category: ticket.category, subcategory: ticket.subcategory,
      status: ticket.status, priority: ticket.priority, source: ticket.source, requesterRole: ticket.requester_role,
      orderId: ticket.order_id, orderNumber: ticket.order_number, requesterName: ticket.requester_name, requesterPhone: ticket.requester_phone,
      assignedTo: ticket.assigned_to, assigneeName: ticket.assigned_name ?? (ticket.assigned_to ? names.get(ticket.assigned_to) ?? null : null),
      resolutionNote: ticket.resolution_note,
      rating: ticket.rating, ratingComment: ticket.rating_comment, ratedAt: ticket.rated_at?.toISOString() ?? null,
      canReopen: ticket.user_id === userId && ["RESOLVED", "CLOSED", "CANCELLED"].includes(ticket.status) && ticket.reopen_count < 3 && (Date.now() - ticket.updated_at.getTime()) <= 14 * 24 * 60 * 60 * 1000,
      canRate: ticket.user_id === userId && ["RESOLVED", "CLOSED"].includes(ticket.status) && !ticket.rating,
      allowedTransitions: staff ? (SUPPORT_STATUS_TRANSITIONS[ticket.status as keyof typeof SUPPORT_STATUS_TRANSITIONS] ?? []) : [],
      reopenCount: ticket.reopen_count, createdAt: ticket.created_at.toISOString(), updatedAt: ticket.updated_at.toISOString(),
      lastMessageAt: ticket.last_message_at?.toISOString() ?? ticket.updated_at.toISOString(),
      readState: {
        requesterLastReadAt: requesterLastReadAt?.toISOString?.() ?? null,
        staffLastReadAt: staffLastReadAt?.toISOString?.() ?? null,
        lastPublicMessageAt: (lastPublicMessage?.created_at as Date | undefined)?.toISOString?.() ?? null,
      },
      messages: (messages.rows as any[]).map((message) => {
        const isRequester = message.sender_user_id === ticket.user_id;
        const isInternal = message.is_internal as boolean;
        const createdAt = (message.created_at as Date).toISOString();
        return {
          id: message.id as string,
          senderUserId: message.sender_user_id as string,
          senderName: (message.sender_name as string | null) ?? (isRequester ? (ticket.requester_name ?? null) : null),
          senderRole: isRequester ? "requester" : (isInternal ? "staff_internal" : "staff"),
          body: message.body as string,
          isInternal,
          attachments: byMessage.get(message.id as string) ?? [],
          createdAt,
          readByRequester: !isRequester && !isInternal && requesterLastReadAt ? requesterLastReadAt >= (message.created_at as Date) : false,
          readByStaff: isRequester && staffLastReadAt ? staffLastReadAt >= (message.created_at as Date) : false,
        };
      }),
      events: (events.rows as any[]).map((event) => ({ id: event.id as string, actorUserId: event.actor_user_id as string | null, actorName: (event.actor_name as string | null) ?? null, type: event.event_type as string, fromStatus: event.from_status as string | null, toStatus: event.to_status as string | null, note: event.note as string | null, metadata: event.metadata ?? {}, createdAt: (event.created_at as Date).toISOString(), system: true })),
      faq: SUPPORT_FAQS.filter((item) => item.category === ticket.category).slice(0, 3)
    };
  }


  async markRead(userId: string, ticketId: string, staff: boolean) {
    const ticket = await this.lookup(ticketId);
    const merchantMember = !staff && ticket.user_id !== userId ? await this.isMerchantMember(userId, ticket.merchant_id) : false;
    if (!staff && ticket.user_id !== userId && !merchantMember) throw new ForbiddenException("Ticket not found.");
    const column = staff ? 'staff_last_read_at' : 'requester_last_read_at';
    const idColumn = staff ? 'staff_last_read_message_id' : 'requester_last_read_message_id';
    const msg = await this.database.query(`SELECT id, created_at FROM support_messages WHERE ticket_id = $1 AND ($2::boolean OR is_internal = false) ORDER BY created_at DESC LIMIT 1`, [ticketId, staff]);
    const last = msg.rows[0] as { id: string; created_at: Date } | undefined;
    const readAt = new Date().toISOString();
    await this.database.query(`UPDATE support_tickets SET ${column} = now(), ${idColumn} = COALESCE($2::uuid, ${idColumn}), updated_at = now() WHERE id = $1`, [ticketId, last?.id ?? null]);
    const notifications = await this.database.query<{ id: string }>(
      `UPDATE notifications SET read_at = COALESCE(read_at, now())
       WHERE user_id = $1 AND notification_type LIKE 'support.%'
         AND data->>'ticketId' = $2 AND read_at IS NULL
       RETURNING id`,
      [userId, ticketId]
    );
    for (const notification of notifications.rows) {
      void this.redis?.publish("app:realtime", {
        userId,
        type: "notification.read",
        data: { notificationId: notification.id, category: "other", readAt }
      });
    }
    await this.audit.record({ actorUserId: userId, action: "support.ticket_read", entityType: "support_ticket", entityId: ticketId, requestId: null, metadata: { staff, lastMessageId: last?.id ?? null } });
    void this.publishSupportEvent("support.ticket.read", ticket, { staff, readAt, lastMessageId: last?.id ?? null, actorUserId: userId });
    return { ok: true, readAt, lastMessageId: last?.id ?? null };
  }
  async reply(userId: string, ticketId: string, body: string, staff: boolean, internal: boolean, attachmentIds: readonly string[] = []) {
    await this.enforceRateLimit(userId, "reply");
    const ticket = await this.lookup(ticketId);
    const merchantMember = !staff && ticket.user_id !== userId ? await this.isMerchantMember(userId, ticket.merchant_id) : false;
    if (!staff && ticket.user_id !== userId && !merchantMember) throw new ForbiddenException("Ticket not found.");
    if (["CLOSED","CANCELLED"].includes(ticket.status)) throw new ForbiddenException("This ticket is closed.");
    const trimmed = body.trim();
    if (!trimmed) throw new BadRequestException("Message body cannot be empty.");
    const ids = this.normalizeAttachmentIds(attachmentIds);
    const isInternal = staff && internal;
    const nextStatus = ticket.status === "OPEN" && staff ? "IN_PROGRESS" : ticket.status === "RESOLVED" && !staff ? "OPEN" : ticket.status;
    const created = await this.database.withTransaction(async (client) => {
      const message = await client.query<{ id: string; created_at: Date }>("INSERT INTO support_messages (ticket_id, sender_user_id, body, is_internal) VALUES ($1,$2,$3,$4) RETURNING id, created_at", [ticketId, userId, trimmed, isInternal]);
      const messageRow = message.rows[0];
      const messageId = messageRow?.id;
      if (!messageId) throw new Error("Message creation failed.");
      await this.attachToMessage(client, ticketId, messageId, userId, ids, staff);
      await client.query(`UPDATE support_tickets SET status = CASE WHEN status = 'OPEN' AND $2::boolean THEN 'IN_PROGRESS' WHEN status = 'RESOLVED' AND NOT $2::boolean THEN 'OPEN' ELSE status END, updated_at = now(), last_message_at = now(), last_message_by = $3, first_response_at = CASE WHEN $2::boolean AND NOT $4::boolean AND first_response_at IS NULL THEN now() ELSE first_response_at END WHERE id = $1`, [ticketId, staff, userId, internal]);
      await client.query("INSERT INTO support_ticket_events (ticket_id, actor_user_id, event_type, note, metadata) VALUES ($1,$2,$3,$4,$5)", [ticketId, userId, isInternal ? "internal_note" : "message", isInternal ? "Internal note added" : "Message added", JSON.stringify({ internal: isInternal, attachmentCount: ids.length, actorMerchantMember: merchantMember })]);
      if (staff && !internal) {
        await this.notifications.create({ userId: ticket.user_id, type: "support.reply", title: "Support replied", body: trimmed.slice(0, 160), data: { ticketId, ticketNumber: this.ticketNumber(ticket.ticket_number, ticket.id) } }, client);
      } else if (!staff && ticket.assigned_to) {
        await this.notifications.create({ userId: ticket.assigned_to, type: "support.customer_reply", title: "Customer replied", body: trimmed.slice(0, 160), data: { ticketId, ticketNumber: this.ticketNumber(ticket.ticket_number, ticket.id) } }, client);
      }
      await this.audit.record({ actorUserId: userId, action: "support.ticket_message", entityType: "support_ticket", entityId: ticketId, requestId: null, metadata: { internal: isInternal, attachmentCount: ids.length } }, client);
      const createdAtIso = messageRow?.created_at instanceof Date ? messageRow.created_at.toISOString() : new Date().toISOString();
      const attachments = ids.length
        ? (await client.query(`SELECT id, message_id, file_name, content_type, size_bytes, created_at FROM support_message_attachments WHERE message_id = $1 ORDER BY created_at ASC`, [messageId])).rows.map((a) => this.mapAttachment(a))
        : [];
      const senderRes = await client.query<{ display_name: string | null }>("SELECT display_name FROM users WHERE id = $1", [userId]);
      const senderName = senderRes.rows[0]?.display_name ?? null;
      return { id: messageId, createdAt: createdAtIso, attachments, senderName };
    });
    void this.publishSupportEvent(
      "support.message.new",
      ticket,
      {
        status: nextStatus,
        lastMessageAt: created.createdAt,
        updatedAt: created.createdAt,
        message: {
          id: created.id,
          senderUserId: userId,
          senderName: created.senderName ?? (userId === ticket.user_id ? (ticket.requester_name ?? null) : null),
          senderRole: userId === ticket.user_id ? "requester" : (isInternal ? "staff_internal" : "staff"),
          body: trimmed,
          isInternal,
          attachments: created.attachments,
          createdAt: created.createdAt,
          readByRequester: false,
          readByStaff: staff
        }
      },
      { staffOnly: isInternal }
    );
    return { sent: true, id: created.id, createdAt: created.createdAt };
  }

  async adminList(status: string | undefined, priority: string | undefined, assignedTo: string | undefined, query: string | undefined, limit: number, offset: number, category?: string, subcategory?: string, unassigned?: boolean, requesterRole?: string, from?: string, to?: string, overdue?: boolean) {
    if (status) this.normalizeStatus(status);
    const priorityNorm = priority ? this.normalizePriority(priority) : null;
    await this.runSlaAutomation(null).catch(() => undefined);
    const result = await this.database.query(
      `SELECT t.id, t.ticket_number, t.subject, t.category, t.subcategory, t.status, t.priority, t.created_at, t.updated_at, t.last_message_at,
              t.assigned_to, t.first_response_at, t.first_response_due_at, t.resolution_due_at, t.sla_breached_at, t.escalated_at,
              u.phone_e164 AS requester_phone, u.display_name AS requester_name, o.order_number, au.display_name AS assignee_name,
              t.requester_role
       FROM support_tickets t JOIN users u ON u.id = t.user_id LEFT JOIN users au ON au.id = t.assigned_to LEFT JOIN orders o ON o.id = t.order_id
       WHERE ($1::text IS NULL OR t.status = $1) AND ($2::text IS NULL OR t.priority = $2) AND ($3::uuid IS NULL OR t.assigned_to = $3::uuid)
         AND ($4::text IS NULL OR t.subject ILIKE '%' || $4 || '%' OR t.description ILIKE '%' || $4 || '%' OR u.phone_e164 ILIKE '%' || $4 || '%' OR o.order_number ILIKE '%' || $4 || '%' OR t.category ILIKE '%' || $4 || '%')
         AND ($5::text IS NULL OR t.category = $5) AND ($6::text IS NULL OR t.subcategory = $6)
         AND ($7::boolean IS NOT TRUE OR t.assigned_to IS NULL)
         AND ($8::text IS NULL OR t.requester_role = $8)
         AND ($9::timestamptz IS NULL OR t.created_at >= $9::timestamptz)
         AND ($10::timestamptz IS NULL OR t.created_at <= $10::timestamptz)
         AND ($11::boolean IS NOT TRUE OR (t.status NOT IN ('RESOLVED','CLOSED','CANCELLED') AND ((t.first_response_at IS NULL AND t.first_response_due_at IS NOT NULL AND t.first_response_due_at < now()) OR (t.resolution_due_at IS NOT NULL AND t.resolution_due_at < now()))))
       ORDER BY CASE WHEN t.status IN ('OPEN','REOPENED','ASSIGNED','IN_PROGRESS','ESCALATED','WAITING_CUSTOMER','WAITING_MERCHANT','WAITING_COURIER','WAITING_THIRD_PARTY') THEN 0 ELSE 1 END,
                CASE t.priority WHEN 'CRITICAL' THEN 0 WHEN 'URGENT' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'NORMAL' THEN 2 ELSE 3 END,
                COALESCE(t.last_message_at, t.updated_at) DESC LIMIT $12 OFFSET $13`,
      [status ?? null, priorityNorm, assignedTo ?? null, query ?? null, category ?? null, subcategory ?? null, unassigned ?? null, requesterRole ?? null, from ?? null, to ?? null, overdue ?? null, limit, offset]
    );
    return { items: result.rows.map((row) => {
      const firstResponseDueAt = (row.first_response_due_at as Date | null)?.toISOString() ?? null;
      const resolutionDueAt = (row.resolution_due_at as Date | null)?.toISOString() ?? null;
      const firstResponseAt = (row.first_response_at as Date | null)?.toISOString() ?? null;
      const st = row.status as string;
      const overdue = !['RESOLVED','CLOSED','CANCELLED'].includes(st) && ((firstResponseAt == null && firstResponseDueAt != null && new Date(firstResponseDueAt) < new Date()) || (resolutionDueAt != null && new Date(resolutionDueAt) < new Date()));
      return {
      id: row.id as string, ticketNumber: this.ticketNumber(row.ticket_number as string | number | null, row.id as string),
      subject: row.subject as string, category: row.category as string, subcategory: row.subcategory as string | null,
      status: st, priority: row.priority as string, requesterPhone: row.requester_phone as string | null,
      requesterName: row.requester_name as string | null, orderNumber: row.order_number as string | null,
      assignedTo: row.assigned_to as string | null, assigneeName: row.assignee_name as string | null,
      requesterRole: row.requester_role as string | null,
      firstResponseAt, firstResponseDueAt, resolutionDueAt,
      slaBreachedAt: (row.sla_breached_at as Date | null)?.toISOString() ?? null,
      escalatedAt: (row.escalated_at as Date | null)?.toISOString() ?? null,
      overdue,
      lastMessageAt: (row.last_message_at as Date | null)?.toISOString() ?? null,
      createdAt: (row.created_at as Date).toISOString(), updatedAt: (row.updated_at as Date).toISOString()
    }; }) };
  }

  private normalizeStatus(status: string) {
    const value = status.trim().toUpperCase();
    if (!isSupportTicketStatus(value)) throw new BadRequestException("Invalid ticket status.");
    return value;
  }

  private normalizePriority(priority: string): SupportTicketPriority {
    try { return normalizeSupportPriority(priority); } catch { throw new BadRequestException("Invalid ticket priority."); }
  }

  private normalizeSlaPolicy(raw: any): SupportSlaPolicy {
    const d = DEFAULT_SUPPORT_SLA_POLICY;
    const p = raw && typeof raw === 'object' ? raw : {};
    const hhmm = (v: any, fallback: string) => typeof v === 'string' && /^([01]\d|2[0-3]):([0-5]\d)$/.test(v) ? v : fallback;
    const tz = typeof p.timezone === 'string' && p.timezone.trim() ? p.timezone.trim() : d.timezone;
    // validate timezone
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date()); } catch { throw new BadRequestException('Invalid SLA timezone.'); }
    const bh = p.businessHours && typeof p.businessHours === 'object' ? p.businessHours : d.businessHours;
    const days: number[] = Array.isArray((bh as any).days) ? (bh as any).days.map((n: any) => Number(n)).filter((n: number) => Number.isInteger(n) && n >= 0 && n <= 6) : [...d.businessHours.days];
    const start = hhmm((bh as any).start, d.businessHours.start); const end = hhmm((bh as any).end, d.businessHours.end);
    if (start >= end) throw new BadRequestException('SLA businessHours.start must be before end.');
    const num = (v: any, fb: number, min: number, max: number) => { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? Math.round(n) : fb; };
    const mapMins = (obj: any, fb: Record<SupportTicketPriority, number>, min: number, max: number) => ({ LOW: num(obj?.LOW, fb.LOW, min, max), NORMAL: num(obj?.NORMAL, fb.NORMAL, min, max), HIGH: num(obj?.HIGH, fb.HIGH, min, max), CRITICAL: num(obj?.CRITICAL ?? obj?.URGENT, fb.CRITICAL, min, max) });
    const overridesRaw = p.categoryOverrides && typeof p.categoryOverrides === 'object' ? p.categoryOverrides : {};
    const categoryOverrides: SupportSlaPolicy['categoryOverrides'] = {};
    for (const [cat, val] of Object.entries(overridesRaw)) {
      if (!CATEGORIES.has(cat as any) || !val || typeof val !== 'object') continue;
      const out: any = {};
      for (const pr of ['LOW','NORMAL','HIGH','CRITICAL'] as const) {
        const v = (val as any)[pr] ?? ((pr === 'CRITICAL') ? (val as any).URGENT : undefined);
        if (!v || typeof v !== 'object') continue;
        const fr = (v as any).firstResponseMinutes === undefined ? undefined : num((v as any).firstResponseMinutes, d.firstResponseMinutes[pr], 1, 10080);
        const rr = (v as any).resolutionMinutes === undefined ? undefined : num((v as any).resolutionMinutes, d.resolutionMinutes[pr], 1, 43200);
        out[pr] = { ...(fr !== undefined ? { firstResponseMinutes: fr } : {}), ...(rr !== undefined ? { resolutionMinutes: rr } : {}) };
      }
      if (Object.keys(out).length) categoryOverrides[cat] = out;
    }
    return {
      enabled: p.enabled !== false,
      timezone: tz,
      businessHours: { days: (days.length ? Array.from(new Set(days)).sort((a,b)=>a-b) : [...d.businessHours.days]), start, end },
      firstResponseMinutes: mapMins(p.firstResponseMinutes, d.firstResponseMinutes, 1, 10080),
      resolutionMinutes: mapMins(p.resolutionMinutes, d.resolutionMinutes, 1, 43200),
      categoryOverrides,
      reopenWindowDays: num(p.reopenWindowDays, d.reopenWindowDays, 1, 30),
      maxReopens: num(p.maxReopens, d.maxReopens, 0, 10),
      autoEscalateOverdue: p.autoEscalateOverdue !== false,
      autoEscalateCritical: p.autoEscalateCritical !== false,
    };
  }

  private async getSlaPolicy(): Promise<SupportSlaPolicy> {
    const result = await this.database.query(`SELECT value_json FROM support_settings WHERE key = 'sla_policy' LIMIT 1`).catch(() => ({ rows: [] as any[] }));
    return this.normalizeSlaPolicy((result as any).rows?.[0]?.value_json ?? DEFAULT_SUPPORT_SLA_POLICY);
  }

  private zonedParts(date: Date, timeZone: string) {
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, weekday: 'short' });
    const parts = Object.fromEntries(fmt.formatToParts(date).filter(p=>p.type!=='literal').map(p=>[p.type,p.value])) as Record<string,string>;
    const wd: Record<string, number> = { Sun:0, Mon:1, Tue:2, Wed:3, Thu:4, Fri:5, Sat:6 };
    return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour === '24' ? '0' : parts.hour), minute: Number(parts.minute), second: Number(parts.second), weekday: wd[parts.weekday ?? 'Sun'] ?? 0 };
  }
  private zonedToUtcMs(y:number,m:number,d:number,hh:number,mm:number,ss:number,timeZone:string) {
    let utc = Date.UTC(y,m-1,d,hh,mm,ss);
    for (let i=0;i<4;i++) {
      const p = this.zonedParts(new Date(utc), timeZone);
      const want = Date.UTC(y,m-1,d,hh,mm,ss);
      const got = Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second);
      const diff = want - got;
      utc += diff;
      if (Math.abs(diff) < 1000) break;
    }
    return utc;
  }
  private addBusinessMinutes(start: Date, minutes: number, policy: SupportSlaPolicy): Date {
    if (!policy.enabled || minutes <= 0) return new Date(start.getTime() + Math.max(0, minutes) * 60000);
    const tz = policy.timezone; const bh = policy.businessHours;
    const [sh, sm] = bh.start.split(':').map((v) => Number(v)); const [eh, em] = bh.end.split(':').map((v) => Number(v));
    const startH = sh ?? 8; const startM = sm ?? 0; const endH = eh ?? 20; const endM = em ?? 0;
    let cursor = new Date(start);
    let remaining = minutes;
    // move cursor to next business opening if needed
    for (let guard=0; guard<370 && remaining>0; guard++) {
      const p = this.zonedParts(cursor, tz);
      const dayStart = this.zonedToUtcMs(p.year,p.month,p.day,startH,startM,0,tz);
      const dayEnd = this.zonedToUtcMs(p.year,p.month,p.day,endH,endM,0,tz);
      const cur = cursor.getTime();
      if (!bh.days.includes(p.weekday) || cur >= dayEnd) {
        // advance to next day start
        const next = new Date(Date.UTC(p.year,p.month-1,p.day,12,0,0) + 24*60*60*1000);
        const np = this.zonedParts(next, tz);
        cursor = new Date(this.zonedToUtcMs(np.year,np.month,np.day,startH,startM,0,tz));
        continue;
      }
      if (cur < dayStart) { cursor = new Date(dayStart); continue; }
      const avail = Math.floor((dayEnd - cursor.getTime())/60000);
      if (remaining <= avail) { return new Date(cursor.getTime() + remaining*60000); }
      remaining -= Math.max(0, avail);
      const next = new Date(Date.UTC(p.year,p.month-1,p.day,12,0,0) + 24*60*60*1000);
      const np = this.zonedParts(next, tz);
      cursor = new Date(this.zonedToUtcMs(np.year,np.month,np.day,startH,startM,0,tz));
    }
    return new Date(start.getTime() + minutes*60000);
  }

  private slaMinutes(policy: SupportSlaPolicy, category: string, priority: SupportTicketPriority) {
    const o = policy.categoryOverrides?.[category]?.[priority] ?? {};
    return {
      firstResponseMinutes: Number(o.firstResponseMinutes ?? policy.firstResponseMinutes[priority]),
      resolutionMinutes: Number(o.resolutionMinutes ?? policy.resolutionMinutes[priority]),
    };
  }

  private computeSlaDueDates(createdAt: Date, category: string, priorityRaw: string, policy: SupportSlaPolicy) {
    const priority = this.normalizePriority(priorityRaw);
    const mins = this.slaMinutes(policy, category, priority);
    return {
      priority,
      firstResponseDueAt: this.addBusinessMinutes(createdAt, mins.firstResponseMinutes, policy),
      resolutionDueAt: this.addBusinessMinutes(createdAt, mins.resolutionMinutes, policy),
      snapshot: { policyEnabled: policy.enabled, timezone: policy.timezone, businessHours: policy.businessHours, category, priority, ...mins }
    };
  }


  private requireStatusReason(to: string, reason?: string | null) {
    const note = reason?.trim() || null;
    if (to === "RESOLVED" && !note) throw new BadRequestException("Resolution note is required.");
    if (supportStatusRequiresReason(to) && !note) throw new BadRequestException(`Reason is required when moving ticket to ${to.toLowerCase().replace(/_/g, " ")}.`);
    return note;
  }

  private async applyStatusChange(params: { ticketId: string; actorUserId: string | null; to: string; reason?: string | null; eventType?: string; notify?: boolean; allowSame?: boolean; client?: any; metadata?: Record<string, unknown>; }) {
    const db = params.client ?? this.database;
    const current = (await db.query(`SELECT id, user_id, ticket_number, status, resolution_note, assigned_to, reopen_count FROM support_tickets WHERE id = $1 FOR UPDATE`, [params.ticketId])).rows[0] as TicketRow | undefined;
    if (!current) throw new NotFoundException("Ticket not found.");
    const to = this.normalizeStatus(params.to);
    const from = this.normalizeStatus(current.status);
    if (from === to) {
      if (params.allowSame) return { status: to, changed: false, ticket: current, from, reason: params.reason ?? null };
      throw new BadRequestException(`Ticket is already ${to.toLowerCase().replace(/_/g, " ")}.`);
    }
    if (!canTransitionSupportStatus(from, to)) throw new BadRequestException(`Cannot change ticket status from ${from.toLowerCase().replace(/_/g, " ")} to ${to.toLowerCase().replace(/_/g, " ")}.`);
    const reason = this.requireStatusReason(to, params.reason ?? null);
    const result = await db.query(
      `UPDATE support_tickets
          SET status = $2,
              resolution_note = CASE WHEN $2 IN ('RESOLVED','CLOSED','CANCELLED') THEN COALESCE($3, resolution_note) ELSE resolution_note END,
              status_reason = $3,
              status_changed_at = now(),
              status_changed_by = $4,
              resolved_at = CASE WHEN $2 = 'RESOLVED' THEN now() WHEN $2 IN ('OPEN','REOPENED','ASSIGNED','IN_PROGRESS','WAITING_CUSTOMER','WAITING_MERCHANT','WAITING_COURIER','WAITING_THIRD_PARTY','ESCALATED') THEN NULL ELSE resolved_at END,
              closed_at = CASE WHEN $2 IN ('CLOSED','CANCELLED') THEN now() WHEN $2 IN ('OPEN','REOPENED','ASSIGNED','IN_PROGRESS','WAITING_CUSTOMER','WAITING_MERCHANT','WAITING_COURIER','WAITING_THIRD_PARTY','ESCALATED','RESOLVED') THEN NULL ELSE closed_at END,
              reopened_at = CASE WHEN $2 = 'REOPENED' THEN now() ELSE reopened_at END,
              reopen_count = CASE WHEN $2 = 'REOPENED' THEN reopen_count + 1 ELSE reopen_count END,
              updated_at = now()
        WHERE id = $1
        RETURNING id, user_id, ticket_number, status, assigned_to, reopen_count`,
      [params.ticketId, to, reason, params.actorUserId]
    );
    const row = result.rows[0] as { id: string; user_id: string; ticket_number: string | number | null; status: string; assigned_to: string | null; reopen_count: number };
    await db.query(
      "INSERT INTO support_ticket_events (ticket_id, actor_user_id, event_type, from_status, to_status, note, metadata) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)",
      [params.ticketId, params.actorUserId, params.eventType ?? "status_changed", from, to, reason, JSON.stringify({ from, to, reason, actorUserId: params.actorUserId, ...(params.metadata ?? {}) })]
    );
    await this.audit.record({ actorUserId: params.actorUserId, action: "support.ticket_status_changed", entityType: "support_ticket", entityId: params.ticketId, requestId: null, metadata: { from, to, reason, ...(params.metadata ?? {}) } }, params.client);
    if (params.notify !== false) {
      await this.notifications.create({ userId: row.user_id, type: "support.status_changed", title: "Support ticket updated", body: `Your ticket ${this.ticketNumber(row.ticket_number, row.id)} is now ${to.toLowerCase().replace(/_/g, " ")}.${reason ? ` ${reason}` : ""}`.slice(0, 240), data: { ticketId: params.ticketId, status: to } }, params.client);
    }
    void this.publishSupportEvent("support.ticket.updated", row, { status: to, fromStatus: from, resolutionNote: to === "RESOLVED" || to === "CLOSED" || to === "CANCELLED" ? reason : undefined, updatedAt: new Date().toISOString() });
    return { status: to, changed: true, ticket: row, from, reason };
  }

  async assign(ticketId: string, actorUserId: string, assignedTo: string | null) {
    const out = await this.database.withTransaction(async (client) => {
      const current = (await client.query(`SELECT id, user_id, merchant_id, ticket_number, status, assigned_to FROM support_tickets WHERE id = $1 FOR UPDATE`, [ticketId])).rows[0] as TicketRow | undefined;
      if (!current) throw new NotFoundException("Ticket not found.");
      const fromStatus = this.normalizeStatus(current.status);
      if (["CLOSED", "CANCELLED", "RESOLVED"].includes(fromStatus)) throw new BadRequestException("Cannot assign a resolved or closed ticket. Reopen it first.");
      await client.query(`UPDATE support_tickets SET assigned_to = $2, updated_at = now() WHERE id = $1`, [ticketId, assignedTo]);
      await client.query("INSERT INTO support_ticket_events (ticket_id, actor_user_id, event_type, note, metadata) VALUES ($1,$2,'assigned',$3,$4::jsonb)", [ticketId, actorUserId, assignedTo ? "Ticket assigned" : "Ticket unassigned", JSON.stringify({ assignedTo, fromStatus })]);
      await this.audit.record({ actorUserId, action: "support.ticket_assigned", entityType: "support_ticket", entityId: ticketId, requestId: null, metadata: { assignedTo, fromStatus } }, client);

      let status = fromStatus;
      if (assignedTo && ["OPEN", "REOPENED"].includes(fromStatus)) {
        const changed = await this.applyStatusChange({ ticketId, actorUserId, to: "ASSIGNED", reason: "Assigned to support agent", eventType: "status_changed", notify: true, client });
        status = changed.status as any;
      } else if (!assignedTo && fromStatus === "ASSIGNED") {
        const changed = await this.applyStatusChange({ ticketId, actorUserId, to: "OPEN", reason: "Ticket unassigned", eventType: "status_changed", notify: true, client });
        status = changed.status as any;
      }
      if (assignedTo) await this.notifications.create({ userId: assignedTo, type: "support.assigned", title: "Ticket assigned", body: `Ticket ${this.ticketNumber(current.ticket_number, current.id)} was assigned to you.`, data: { ticketId } }, client);
      return { assignedTo, status, ticket: current };
    });
    void this.publishSupportEvent("support.ticket.updated", out.ticket, { assignedTo: out.assignedTo, status: out.status, updatedAt: new Date().toISOString() });
    return { assignedTo: out.assignedTo, status: out.status };
  }

  async setStatus(ticketId: string, actorUserId: string, status: string, resolutionNote?: string | null) {
    return this.database.withTransaction(async (client) => {
      const result = await this.applyStatusChange({ ticketId, actorUserId, to: status, reason: resolutionNote ?? null, eventType: "status_changed", notify: true, client });
      return { status: result.status };
    });
  }

  async setPriority(ticketId: string, actorUserId: string, priority: string, note: string | null) {
    const current = await this.lookup(ticketId);
    const normalized = this.normalizePriority(priority);
    const policy = await this.getSlaPolicy();
    const base = (current as any).created_at ? new Date((current as any).created_at) : new Date();
    const sla = this.computeSlaDueDates(base, current.category, normalized, policy);
    const result = await this.database.query(
      `UPDATE support_tickets
          SET priority = $2, updated_at = now(),
              first_response_due_at = COALESCE(first_response_due_at, $3),
              resolution_due_at = CASE WHEN status IN ('RESOLVED','CLOSED','CANCELLED') THEN resolution_due_at ELSE $4 END,
              sla_due_at = CASE WHEN status IN ('RESOLVED','CLOSED','CANCELLED') THEN sla_due_at ELSE $4 END,
              sla_policy_snapshot = COALESCE(NULLIF(sla_policy_snapshot, '{}'::jsonb), $5::jsonb)
        WHERE id = $1 RETURNING id, user_id, ticket_number`,
      [ticketId, normalized, sla.firstResponseDueAt.toISOString(), sla.resolutionDueAt.toISOString(), JSON.stringify(sla.snapshot)]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Ticket not found.");
    await this.database.query("INSERT INTO support_ticket_events (ticket_id, actor_user_id, event_type, note, metadata) VALUES ($1,$2,'priority_changed',$3,$4::jsonb)", [ticketId, actorUserId, note ?? `Priority changed to ${normalized}`, JSON.stringify({ from: this.normalizePriority(String(current.priority || 'NORMAL')), to: normalized, firstResponseDueAt: sla.firstResponseDueAt.toISOString(), resolutionDueAt: sla.resolutionDueAt.toISOString() })]);
    await this.audit.record({ actorUserId, action: "support.ticket_priority_changed", entityType: "support_ticket", entityId: ticketId, requestId: null, metadata: { from: current.priority, to: normalized } });
    void this.publishSupportEvent("support.ticket.updated", current, { priority: normalized, updatedAt: new Date().toISOString() });
    return { priority: normalized };
  }

  async setCategory(ticketId: string, actorUserId: string, category: string, subcategory: string | null, note: string | null) {
    const current = await this.lookup(ticketId);
    const normalized = this.normalizeCategory(category, subcategory);
    const result = await this.database.query(`UPDATE support_tickets SET category = $2, subcategory = $3, updated_at = now() WHERE id = $1 RETURNING id`, [ticketId, normalized.code, normalized.subcategory]);
    if ((result.rowCount ?? 0) === 0) throw new NotFoundException("Ticket not found.");
    await this.database.query("INSERT INTO support_ticket_events (ticket_id, actor_user_id, event_type, note, metadata) VALUES ($1,$2,'category_changed',$3,$4)", [ticketId, actorUserId, note ?? "Category updated", JSON.stringify({ fromCategory: current.category, fromSubcategory: current.subcategory, toCategory: normalized.code, toSubcategory: normalized.subcategory })]);
    await this.audit.record({ actorUserId, action: "support.ticket_category_changed", entityType: "support_ticket", entityId: ticketId, requestId: null, metadata: { fromCategory: current.category, fromSubcategory: current.subcategory, toCategory: normalized.code, toSubcategory: normalized.subcategory } });
    void this.publishSupportEvent("support.ticket.updated", current, { category: normalized.code, subcategory: normalized.subcategory, updatedAt: new Date().toISOString() });
    return { category: normalized.code, subcategory: normalized.subcategory };
  }

  async requestEvidence(ticketId: string, actorUserId: string, message: string) {
    const ticket = await this.lookup(ticketId);
    const body = message.trim();
    if (!body) throw new BadRequestException("Message cannot be empty.");
    const created = await this.database.withTransaction(async (client) => {
      const msg = await client.query<{ id: string; created_at: Date }>("INSERT INTO support_messages (ticket_id, sender_user_id, body, is_internal) VALUES ($1,$2,$3,false) RETURNING id, created_at", [ticketId, actorUserId, body]);
      const msgRow = msg.rows[0];
      if (!msgRow?.id) throw new Error("Message creation failed.");
      const current = this.normalizeStatus(ticket.status);
      let nextStatus = current;
      if (["OPEN","REOPENED","ASSIGNED","IN_PROGRESS"].includes(current)) {
        await this.applyStatusChange({ ticketId, actorUserId, to: "WAITING_CUSTOMER", reason: "Evidence requested from customer", eventType: "status_changed", notify: false, client });
        nextStatus = "WAITING_CUSTOMER";
      }
      await client.query(`UPDATE support_tickets SET updated_at = now(), last_message_at = now(), last_message_by = $2 WHERE id = $1`, [ticketId, actorUserId]);
      await client.query("INSERT INTO support_ticket_events (ticket_id, actor_user_id, event_type, note, metadata) VALUES ($1,$2,'evidence_requested',$3,'{}'::jsonb)", [ticketId, actorUserId, body.slice(0, 500)]);
      await this.notifications.create({ userId: ticket.user_id, type: "support.evidence_requested", title: "More information needed", body: body.slice(0, 160), data: { ticketId, ticketNumber: this.ticketNumber(ticket.ticket_number, ticket.id) } }, client);
      await this.audit.record({ actorUserId, action: "support.evidence_requested", entityType: "support_ticket", entityId: ticketId, requestId: null, metadata: { length: body.length } }, client);
      return { id: msgRow.id, createdAt: msgRow.created_at instanceof Date ? msgRow.created_at.toISOString() : new Date().toISOString(), status: nextStatus };
    });
    void this.publishSupportEvent("support.message.new", ticket, {
      status: created.status,
      lastMessageAt: created.createdAt,
      updatedAt: created.createdAt,
      message: {
        id: created.id,
        senderUserId: actorUserId,
        senderName: null,
        senderRole: "staff",
        body,
        isInternal: false,
        attachments: [],
        createdAt: created.createdAt,
        readByRequester: false,
        readByStaff: true
      }
    });
    return { requested: true };
  }

  async adminReopen(ticketId: string, actorUserId: string, note: string | null) {
    const ticket = await this.lookup(ticketId);
    if (!["RESOLVED", "CLOSED", "CANCELLED"].includes(ticket.status)) throw new BadRequestException("Only resolved, closed, or cancelled tickets can be reopened.");
    const reason = note?.trim() || "Reopened by support staff";
    await this.database.withTransaction(async (client) => {
      if (note?.trim()) await client.query("INSERT INTO support_messages (ticket_id, sender_user_id, body, is_internal) VALUES ($1,$2,$3,true)", [ticketId, actorUserId, `[REOPENED BY STAFF] ${note.trim()}`]);
      await this.applyStatusChange({ ticketId, actorUserId, to: "REOPENED", reason, eventType: "reopened_by_staff", notify: true, client });
      await client.query(`UPDATE support_tickets SET last_message_at = now(), last_message_by = $2, updated_at = now() WHERE id = $1`, [ticketId, actorUserId]);
    });
    return { reopened: true, status: "REOPENED" };
  }

  async escalate(ticketId: string, actorUserId: string, note: string | null) {
    const reason = note?.trim() || "Escalated as critical";
    return this.database.withTransaction(async (client) => {
      const current = (await client.query(`SELECT * FROM support_tickets WHERE id = $1 FOR UPDATE`, [ticketId])).rows[0] as TicketRow | undefined;
      if (!current) throw new NotFoundException("Ticket not found.");
      const from = this.normalizeStatus(current.status);
      if (["RESOLVED","CLOSED","CANCELLED"].includes(from)) throw new BadRequestException("Cannot escalate a resolved or closed ticket. Reopen it first.");
      await client.query(`UPDATE support_tickets SET priority = 'CRITICAL', escalated_at = COALESCE(escalated_at, now()), updated_at = now() WHERE id = $1`, [ticketId]);
      if (note?.trim()) await client.query("INSERT INTO support_messages (ticket_id, sender_user_id, body, is_internal) VALUES ($1,$2,$3,true)", [ticketId, actorUserId, `[ESCALATED] ${note.trim()}`]);
      await client.query("INSERT INTO support_ticket_events (ticket_id, actor_user_id, event_type, note, metadata) VALUES ($1,$2,'escalated',$3,$4::jsonb)", [ticketId, actorUserId, reason, JSON.stringify({ fromPriority: current.priority, toPriority: 'CRITICAL', fromStatus: from })]);
      if (from !== "ESCALATED") {
        await this.applyStatusChange({ ticketId, actorUserId, to: "ESCALATED", reason, eventType: "status_changed", notify: true, client });
      } else {
        await this.notifications.create({ userId: current.user_id, type: "support.escalated", title: "Ticket escalated", body: "Your support ticket was escalated for faster handling.", data: { ticketId } }, client);
      }
      await this.audit.record({ actorUserId, action: "support.ticket_escalated", entityType: "support_ticket", entityId: ticketId, requestId: null, metadata: { note: reason, fromPriority: current.priority, toPriority: "CRITICAL" } }, client);
      return { escalated: true, status: "ESCALATED", priority: "CRITICAL" };
    });
  }

  async reopen(userId: string, ticketId: string, note: string | null) {
    const ticket = await this.lookup(ticketId);
    if (ticket.user_id !== userId) throw new ForbiddenException("Ticket not found.");
    if (!["RESOLVED", "CLOSED", "CANCELLED"].includes(ticket.status)) throw new BadRequestException("Only resolved, closed, or cancelled tickets can be reopened.");
    if (ticket.reopen_count >= 3) throw new BadRequestException("This ticket cannot be reopened again. Please create a new ticket.");
    if ((Date.now() - ticket.updated_at.getTime()) > 14 * 24 * 60 * 60 * 1000) throw new BadRequestException("This ticket can no longer be reopened. Please create a new ticket.");
    const reason = note?.trim() || "Ticket reopened by requester";
    await this.database.withTransaction(async (client) => {
      if (note?.trim()) await client.query("INSERT INTO support_messages (ticket_id, sender_user_id, body, is_internal) VALUES ($1,$2,$3,false)", [ticketId, userId, note.trim()]);
      await this.applyStatusChange({ ticketId, actorUserId: userId, to: "REOPENED", reason, eventType: "reopened", notify: true, client });
      await client.query(`UPDATE support_tickets SET last_message_at = now(), last_message_by = $2, updated_at = now() WHERE id = $1`, [ticketId, userId]);
    });
    return { reopened: true, status: "REOPENED" };
  }

  async rate(userId: string, ticketId: string, rating: number, comment: string | null) {
    const ticket = await this.lookup(ticketId);
    if (ticket.user_id !== userId) throw new ForbiddenException("Ticket not found.");
    if (!["RESOLVED", "CLOSED"].includes(ticket.status)) throw new BadRequestException("You can rate support after the ticket is resolved.");
    if (ticket.rating) throw new BadRequestException("This ticket has already been rated.");
    await this.database.query("UPDATE support_tickets SET rating = $2, rating_comment = $3, rated_at = now(), updated_at = now() WHERE id = $1", [ticketId, rating, comment?.trim() || null]);
    await this.database.query("INSERT INTO support_ticket_events (ticket_id, actor_user_id, event_type, note, metadata) VALUES ($1,$2,'rated',$3,$4)", [ticketId, userId, comment?.trim() || null, JSON.stringify({ rating })]);
    await this.audit.record({ actorUserId: userId, action: "support.ticket_rated", entityType: "support_ticket", entityId: ticketId, requestId: null, metadata: { rating } });
    return { rated: true };
  }

  async categories() {
    const cfg = await this.getCategorySettings();
    const items = SUPPORT_CATEGORIES.map((c) => {
      const override = (cfg.items as any[] | undefined)?.find((x) => x?.code === c.code);
      const hidden = Array.isArray(override?.hiddenSubcategories) ? override.hiddenSubcategories.filter((v: any) => typeof v === 'string') : [];
      const extra = Array.isArray(override?.extraSubcategories) ? override.extraSubcategories.filter((v: any) => typeof v === 'string' && /^[a-z0-9_]{1,60}$/.test(v)) : [];
      const subcategories = [...c.subcategories.filter((s: string) => !hidden.includes(s)), ...extra.filter((s: string) => !c.subcategories.includes(s as never))];
      return { ...c, subcategories, enabled: override?.enabled !== false };
    }).filter((c) => c.enabled);
    return { items, faqs: SUPPORT_FAQS };
  }

  async getCategorySettings() {
    const result = await this.database.query(`SELECT value_json FROM support_settings WHERE key = 'categories_config' LIMIT 1`).catch(() => ({ rows: [] as any[] }));
    const row = (result as any).rows?.[0];
    return (row?.value_json ?? { items: [] }) as { items: Array<{ code: string; enabled?: boolean; hiddenSubcategories?: string[]; extraSubcategories?: string[] }> };
  }

  async saveCategorySettings(actorUserId: string, input: { items: Array<{ code: string; enabled?: boolean; hiddenSubcategories?: string[]; extraSubcategories?: string[] }> }) {
    const allowed = new Set(SUPPORT_CATEGORIES.map((c) => c.code));
    const items = (input.items ?? []).filter((i) => i && allowed.has(i.code as any)).map((i) => ({
      code: i.code,
      enabled: i.enabled !== false,
      hiddenSubcategories: Array.isArray(i.hiddenSubcategories) ? i.hiddenSubcategories.filter((v): v is string => typeof v === 'string').slice(0, 100) : [],
      extraSubcategories: Array.isArray(i.extraSubcategories) ? Array.from(new Set(i.extraSubcategories.filter((v): v is string => typeof v === 'string' && /^[a-z0-9_]{1,60}$/.test(v)))).slice(0, 50) : []
    }));
    const value = { items };
    await this.database.query(`INSERT INTO support_settings (key, value_json, updated_by, updated_at) VALUES ('categories_config', $1::jsonb, $2, now()) ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_by = EXCLUDED.updated_by, updated_at = now()`, [JSON.stringify(value), actorUserId]);
    await this.audit.record({ actorUserId, action: "support.categories_updated", entityType: "support_settings", entityId: "categories_config", requestId: null, metadata: { count: items.length } });
    return this.categories();
  }

  async adminContext(ticketId: string) {
    const ticket = await this.lookup(ticketId);
    const [order, payments, refunds, deliveries, relatedTickets, requester] = await Promise.all([
      ticket.order_id ? this.database.query(`SELECT o.id, o.order_number, o.status, o.payment_status, o.total_minor, o.currency, o.created_at, o.delivered_at, o.merchant_id, m.display_name AS merchant_name, u.display_name AS customer_name, u.phone_e164 AS customer_phone FROM orders o LEFT JOIN merchants m ON m.id = o.merchant_id LEFT JOIN users u ON u.id = o.user_id WHERE o.id = $1`, [ticket.order_id]).then(r=>r.rows[0] ?? null) : Promise.resolve(null),
      ticket.order_id ? this.database.query(`SELECT id, provider, status, amount_minor, currency, created_at, updated_at, failure_reason FROM payments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 10`, [ticket.order_id]).then(r=>r.rows) : Promise.resolve([]),
      ticket.order_id ? this.database.query(`SELECT id, amount_minor, currency, status, reason, created_at, processed_at FROM refunds WHERE order_id = $1 ORDER BY created_at DESC LIMIT 10`, [ticket.order_id]).then(r=>r.rows) : Promise.resolve([]),
      ticket.order_id ? this.database.query(`SELECT da.id, da.status, da.courier_user_id, da.assigned_at, da.accepted_at, da.picked_up_at, da.delivered_at, da.cancelled_at, u.display_name AS courier_name, u.phone_e164 AS courier_phone FROM delivery_assignments da LEFT JOIN users u ON u.id = da.courier_user_id WHERE da.order_id = $1 ORDER BY da.assigned_at DESC NULLS LAST LIMIT 10`, [ticket.order_id]).then(r=>r.rows).catch(()=>[]) : Promise.resolve([]),
      this.database.query(`SELECT id, ticket_number, subject, status, priority, category, created_at FROM support_tickets WHERE id <> $1 AND (user_id = $2 OR ($3::uuid IS NOT NULL AND order_id = $3::uuid)) ORDER BY created_at DESC LIMIT 10`, [ticketId, ticket.user_id, ticket.order_id]).then(r=>r.rows),
      this.database.query(`SELECT id, phone_e164, display_name, created_at FROM users WHERE id = $1`, [ticket.user_id]).then(r=>r.rows[0] ?? null)
    ]);
    return {
      ticket: { id: ticket.id, ticketNumber: this.ticketNumber(ticket.ticket_number, ticket.id), status: ticket.status, priority: ticket.priority, category: ticket.category, subcategory: ticket.subcategory, requesterRole: ticket.requester_role },
      requester,
      order,
      payments: (payments as any[]).map((p) => ({ id: p.id, provider: p.provider, status: p.status, amountMinor: Number(p.amount_minor ?? 0), currency: p.currency, failureReason: p.failure_reason ?? null, createdAt: p.created_at?.toISOString?.() ?? p.created_at, updatedAt: p.updated_at?.toISOString?.() ?? p.updated_at })),
      refunds: (refunds as any[]).map((r) => ({ id: r.id, amountMinor: Number(r.amount_minor ?? 0), currency: r.currency, status: r.status, reason: r.reason ?? null, createdAt: r.created_at?.toISOString?.() ?? r.created_at, processedAt: r.processed_at?.toISOString?.() ?? r.processed_at ?? null })),
      deliveries: (deliveries as any[]).map((d) => ({ id: d.id, status: d.status, courierUserId: d.courier_user_id, courierName: d.courier_name ?? null, courierPhone: d.courier_phone ?? null, assignedAt: d.assigned_at?.toISOString?.() ?? d.assigned_at ?? null, acceptedAt: d.accepted_at?.toISOString?.() ?? d.accepted_at ?? null, pickedUpAt: d.picked_up_at?.toISOString?.() ?? d.picked_up_at ?? null, deliveredAt: d.delivered_at?.toISOString?.() ?? d.delivered_at ?? null, cancelledAt: d.cancelled_at?.toISOString?.() ?? d.cancelled_at ?? null })),
      relatedTickets: (relatedTickets as any[]).map((t) => ({ id: t.id, ticketNumber: this.ticketNumber(t.ticket_number, t.id), subject: t.subject, status: t.status, priority: t.priority, category: t.category, createdAt: t.created_at?.toISOString?.() ?? t.created_at }))
    };
  }

  async adminStats() {
    const result = await this.database.query(`
      SELECT count(*) FILTER (WHERE status = 'OPEN')::int AS open_count,
        count(*) FILTER (WHERE status = 'ASSIGNED')::int AS assigned_count,
        count(*) FILTER (WHERE status = 'IN_PROGRESS')::int AS in_progress_count,
        count(*) FILTER (WHERE status = 'WAITING_CUSTOMER')::int AS waiting_customer_count,
        count(*) FILTER (WHERE status = 'WAITING_MERCHANT')::int AS waiting_merchant_count,
        count(*) FILTER (WHERE status = 'WAITING_COURIER')::int AS waiting_courier_count,
        count(*) FILTER (WHERE status = 'WAITING_THIRD_PARTY')::int AS waiting_third_party_count,
        count(*) FILTER (WHERE status = 'ESCALATED')::int AS escalated_count,
        count(*) FILTER (WHERE status = 'RESOLVED')::int AS resolved_count,
        count(*) FILTER (WHERE status = 'CLOSED')::int AS closed_count,
        count(*) FILTER (WHERE status = 'REOPENED')::int AS reopened_count,
        count(*) FILTER (WHERE status = 'CANCELLED')::int AS cancelled_count,
        count(*) FILTER (WHERE priority IN ('CRITICAL','URGENT') AND status NOT IN ('RESOLVED','CLOSED','CANCELLED'))::int AS critical_count,
        count(*) FILTER (WHERE status NOT IN ('RESOLVED','CLOSED','CANCELLED') AND ((first_response_at IS NULL AND first_response_due_at IS NOT NULL AND first_response_due_at < now()) OR (resolution_due_at IS NOT NULL AND resolution_due_at < now())))::int AS overdue_count,
        count(*) FILTER (WHERE created_at >= now() - interval '24 hours')::int AS opened_24h,
        count(*) FILTER (WHERE updated_at >= now() - interval '24 hours' AND status = 'RESOLVED')::int AS resolved_24h,
        count(*) FILTER (WHERE assigned_to IS NULL AND status IN ('OPEN','REOPENED'))::int AS unassigned_count,
        round(avg(extract(epoch from (first_response_at - created_at))/60) FILTER (WHERE first_response_at IS NOT NULL))::numeric AS avg_first_response_minutes,
        round(avg(extract(epoch from (COALESCE(resolved_at, updated_at) - created_at))/60) FILTER (WHERE status IN ('RESOLVED','CLOSED','CANCELLED')))::numeric AS avg_resolution_minutes
      FROM support_tickets`);
    const row = result.rows[0];
    const open = row?.open_count ?? 0; const assigned = row?.assigned_count ?? 0; const inProgress = row?.in_progress_count ?? 0;
    const waitingCustomer = row?.waiting_customer_count ?? 0; const waitingMerchant = row?.waiting_merchant_count ?? 0; const waitingCourier = row?.waiting_courier_count ?? 0; const waitingThirdParty = row?.waiting_third_party_count ?? 0;
    const escalated = row?.escalated_count ?? 0; const resolved = row?.resolved_count ?? 0; const closed = row?.closed_count ?? 0; const reopened = row?.reopened_count ?? 0; const cancelled = row?.cancelled_count ?? 0;
    const overdue = row?.overdue_count ?? 0; const total = open+assigned+inProgress+waitingCustomer+waitingMerchant+waitingCourier+waitingThirdParty+escalated+resolved+closed+reopened+cancelled;
    const awaitingResponse = waitingCustomer+waitingMerchant+waitingCourier+waitingThirdParty;
    const active = Math.max(0, total - resolved - closed - cancelled);
    const slaCompliancePct = active > 0 ? Number((((active - overdue) / active) * 100).toFixed(1)) : 100;
    return { total, open, assigned, inProgress, waitingCustomer, waitingMerchant, waitingCourier, waitingThirdParty, awaitingResponse, escalated, resolved, closed, reopened, cancelled, critical: row?.critical_count ?? 0, urgent: row?.critical_count ?? 0, overdue, opened24h: row?.opened_24h ?? 0, resolved24h: row?.resolved_24h ?? 0, unassigned: row?.unassigned_count ?? 0, avgFirstResponseMinutes: Number(row?.avg_first_response_minutes ?? 0), avgResolutionMinutes: Number(row?.avg_resolution_minutes ?? 0), avgResolutionHours: Number(((row?.avg_resolution_minutes ?? 0) / 60).toFixed(2)), slaCompliancePct };
  }

  async adminReport() {
    const [byCategory, byStatus, byPriority, byRole, byDay, agentLoad, recent, overdue, metrics] = await Promise.all([
      this.database.query(`SELECT category, count(*)::int AS count FROM support_tickets GROUP BY category ORDER BY count DESC`),
      this.database.query(`SELECT status, count(*)::int AS count FROM support_tickets GROUP BY status ORDER BY count DESC`),
      this.database.query(`SELECT priority, count(*)::int AS count FROM support_tickets GROUP BY priority ORDER BY count DESC`),
      this.database.query(`SELECT COALESCE(requester_role,'unknown') AS role, count(*)::int AS count FROM support_tickets GROUP BY COALESCE(requester_role,'unknown') ORDER BY count DESC`),
      this.database.query(`SELECT date_trunc('day', created_at)::date::text AS day, count(*)::int AS created, count(*) FILTER (WHERE status IN ('RESOLVED','CLOSED'))::int AS resolved FROM support_tickets WHERE created_at >= now() - interval '14 days' GROUP BY 1 ORDER BY 1 ASC`),
      this.database.query(`SELECT t.assigned_to AS user_id, COALESCE(u.display_name, u.phone_e164, left(t.assigned_to::text,8)) AS name, count(*) FILTER (WHERE t.status NOT IN ('RESOLVED','CLOSED','CANCELLED'))::int AS active_count, count(*) FILTER (WHERE t.status IN ('RESOLVED','CLOSED'))::int AS resolved_count FROM support_tickets t LEFT JOIN users u ON u.id = t.assigned_to WHERE t.assigned_to IS NOT NULL GROUP BY t.assigned_to, u.display_name, u.phone_e164 ORDER BY active_count DESC, resolved_count DESC LIMIT 10`),
      this.database.query(`SELECT id, ticket_number, subject, status, priority, category, created_at, updated_at FROM support_tickets ORDER BY updated_at DESC LIMIT 20`),
      this.database.query(`SELECT id, ticket_number, subject, status, priority, category, assigned_to, created_at, first_response_due_at, resolution_due_at, first_response_at, escalated_at
         FROM support_tickets
        WHERE status NOT IN ('RESOLVED','CLOSED','CANCELLED')
          AND ((first_response_at IS NULL AND first_response_due_at IS NOT NULL AND first_response_due_at < now())
            OR (resolution_due_at IS NOT NULL AND resolution_due_at < now()))
        ORDER BY COALESCE(resolution_due_at, first_response_due_at) ASC LIMIT 50`),
      this.database.query(`SELECT
          round(avg(extract(epoch from (first_response_at - created_at))/60) FILTER (WHERE first_response_at IS NOT NULL))::numeric AS avg_first_response_minutes,
          round(avg(extract(epoch from (COALESCE(resolved_at, updated_at) - created_at))/60) FILTER (WHERE status IN ('RESOLVED','CLOSED','CANCELLED')))::numeric AS avg_resolution_minutes,
          count(*) FILTER (WHERE status NOT IN ('RESOLVED','CLOSED','CANCELLED') AND ((first_response_at IS NULL AND first_response_due_at < now()) OR (resolution_due_at < now())))::int AS overdue_count,
          count(*)::int AS total_count,
          count(*) FILTER (WHERE reopen_count > 0)::int AS reopened_count,
          count(*) FILTER (WHERE rating IS NOT NULL)::int AS rated_count,
          round(avg(rating) FILTER (WHERE rating IS NOT NULL), 2)::numeric AS avg_rating
        FROM support_tickets`)
    ]);
    const m = metrics.rows[0] as any;
    const total = Number(m?.total_count ?? 0);
    const reopened = Number(m?.reopened_count ?? 0);
    return {
      byCategory: byCategory.rows.map((r) => ({ category: r.category as string, count: r.count as number })),
      byStatus: byStatus.rows.map((r) => ({ status: r.status as string, count: r.count as number })),
      byPriority: byPriority.rows.map((r) => ({ priority: r.priority as string, count: r.count as number })),
      byRole: byRole.rows.map((r) => ({ role: String((r as any).role), count: Number((r as any).count ?? 0) })),
      byDay: byDay.rows.map((r) => ({ day: String((r as any).day), created: Number((r as any).created ?? 0), resolved: Number((r as any).resolved ?? 0) })),
      agentWorkload: agentLoad.rows.map((r) => ({ userId: String((r as any).user_id), name: String((r as any).name ?? "Agent"), activeCount: Number((r as any).active_count ?? 0), resolvedCount: Number((r as any).resolved_count ?? 0) })),
      recent: recent.rows.map((r) => ({ id: r.id as string, ticketNumber: this.ticketNumber(r.ticket_number as string | number | null, r.id as string), subject: r.subject as string, status: r.status as string, priority: r.priority as string, category: r.category as string, createdAt: (r.created_at as Date).toISOString(), updatedAt: (r.updated_at as Date).toISOString() })),
      overdue: overdue.rows.map((r) => ({ id: r.id as string, ticketNumber: this.ticketNumber(r.ticket_number as string | number | null, r.id as string), subject: r.subject as string, status: r.status as string, priority: r.priority as string, category: r.category as string, assignedTo: (r.assigned_to as string | null) ?? null, createdAt: (r.created_at as Date).toISOString(), firstResponseDueAt: (r.first_response_due_at as Date | null)?.toISOString() ?? null, resolutionDueAt: (r.resolution_due_at as Date | null)?.toISOString() ?? null, firstResponseAt: (r.first_response_at as Date | null)?.toISOString() ?? null, escalatedAt: (r.escalated_at as Date | null)?.toISOString() ?? null })),
      metrics: {
        avgFirstResponseMinutes: Number(m?.avg_first_response_minutes ?? 0),
        avgResolutionMinutes: Number(m?.avg_resolution_minutes ?? 0),
        overdueCount: Number(m?.overdue_count ?? 0),
        reopenedCount: reopened,
        reopenedRatePct: total > 0 ? Number(((reopened / total) * 100).toFixed(1)) : 0,
        avgRating: Number(m?.avg_rating ?? 0),
        ratedCount: Number(m?.rated_count ?? 0),
      }
    };
  }

  async getSlaSettings() {
    return this.getSlaPolicy();
  }

  async saveSlaSettings(actorUserId: string, input: any) {
    const value = this.normalizeSlaPolicy(input);
    await this.database.query(`INSERT INTO support_settings (key, value_json, updated_by, updated_at) VALUES ('sla_policy', $1::jsonb, $2, now()) ON CONFLICT (key) DO UPDATE SET value_json = EXCLUDED.value_json, updated_by = EXCLUDED.updated_by, updated_at = now()`, [JSON.stringify(value), actorUserId]);
    await this.audit.record({ actorUserId, action: "support.sla_updated", entityType: "support_settings", entityId: null, requestId: null, metadata: { key: "sla_policy", ...value } });
    return value;
  }

  async runSlaAutomation(actorUserId: string | null = null) {
    const policy = await this.getSlaPolicy();
    if (!policy.enabled) return { scanned: 0, escalated: 0, breached: 0, warnings: 0 };
    const due = await this.database.query(
      `SELECT id, user_id, ticket_number, status, priority, category, created_at, first_response_at, first_response_due_at, resolution_due_at, sla_breached_at, escalated_at
         FROM support_tickets
        WHERE status NOT IN ('RESOLVED','CLOSED','CANCELLED')
          AND ((first_response_at IS NULL AND first_response_due_at IS NOT NULL)
            OR resolution_due_at IS NOT NULL)`
    );
    let escalated = 0; let breached = 0; let warnings = 0;
    const now = Date.now();
    const warnMs = 30 * 60 * 1000;
    for (const row of due.rows as any[]) {
      const frDue = row.first_response_due_at ? new Date(row.first_response_due_at).getTime() : null;
      const resDue = row.resolution_due_at ? new Date(row.resolution_due_at).getTime() : null;
      const firstOverdue = row.first_response_at == null && frDue != null && frDue < now;
      const resOverdue = resDue != null && resDue < now;
      const overdue = firstOverdue || resOverdue;
      const firstApproaching = row.first_response_at == null && frDue != null && frDue >= now && frDue - now <= warnMs;
      const resApproaching = !resOverdue && resDue != null && resDue >= now && resDue - now <= warnMs;
      if ((firstApproaching || resApproaching) && !overdue) {
        let didWarn = false;
        await this.database.withTransaction(async (client) => {
          await client.query(`SELECT pg_advisory_xact_lock(hashtext($1)::bigint)`, [row.id]);
          const exists = await client.query(`SELECT 1 FROM support_ticket_events WHERE ticket_id=$1 AND event_type='sla_warning' AND created_at > now() - interval '30 minutes' LIMIT 1`, [row.id]);
          if ((exists.rowCount ?? 0) > 0) return;
          await client.query(`INSERT INTO support_ticket_events (ticket_id, actor_user_id, event_type, note, metadata) VALUES ($1,$2,'sla_warning',$3,$4::jsonb)`, [row.id, actorUserId, 'SLA deadline approaching', JSON.stringify({ firstResponseDueAt: row.first_response_due_at, resolutionDueAt: row.resolution_due_at, priority: row.priority, status: row.status })]);
          didWarn = true;
        });
        if (didWarn) {
          await this.notifications.create({ userId: row.user_id, type: 'support.sla_warning', title: 'Support ticket SLA approaching', body: `Ticket ${this.ticketNumber(row.ticket_number, row.id)} is nearing its response deadline.`, data: { ticketId: row.id, ticketNumber: this.ticketNumber(row.ticket_number, row.id) } } as any).catch(() => undefined);
          warnings++;
        }
      }
      if (!overdue) continue;
      if (!row.sla_breached_at) {
        const marked = await this.database.query(`UPDATE support_tickets SET sla_breached_at = now(), updated_at = now() WHERE id = $1 AND sla_breached_at IS NULL RETURNING id`, [row.id]);
        if ((marked.rowCount ?? 0) > 0) {
          await this.database.query(`INSERT INTO support_ticket_events (ticket_id, actor_user_id, event_type, note, metadata) VALUES ($1,$2,'sla_breached',$3,$4::jsonb)`, [row.id, actorUserId, 'SLA breached', JSON.stringify({ firstResponseDueAt: row.first_response_due_at, resolutionDueAt: row.resolution_due_at, priority: row.priority, status: row.status })]);
          await this.audit.record({ actorUserId, action: 'support.ticket_sla_breached', entityType: 'support_ticket', entityId: row.id, requestId: null, metadata: { priority: row.priority, status: row.status } });
          breached++;
        }
      }
      const priority = this.normalizePriority(String(row.priority || 'NORMAL'));
      const shouldEscalate = policy.autoEscalateOverdue || (policy.autoEscalateCritical && priority === 'CRITICAL');
      const status = this.normalizeStatus(String(row.status));
      if (shouldEscalate && !['ESCALATED','RESOLVED','CLOSED','CANCELLED'].includes(status)) {
        let didEscalate = false;
        await this.database.withTransaction(async (client) => {
          const current = (await client.query(`SELECT * FROM support_tickets WHERE id = $1 FOR UPDATE`, [row.id])).rows[0] as any;
          if (!current) return;
          const from = this.normalizeStatus(String(current.status));
          if (['ESCALATED','RESOLVED','CLOSED','CANCELLED'].includes(from)) return;
          const exists = await client.query(`SELECT 1 FROM support_ticket_events WHERE ticket_id=$1 AND event_type='escalated' AND note='Automatic SLA escalation' LIMIT 1`, [row.id]);
          if ((exists.rowCount ?? 0) > 0) return;
          await client.query(`UPDATE support_tickets SET priority = 'CRITICAL', escalated_at = COALESCE(escalated_at, now()), updated_at = now() WHERE id = $1`, [row.id]);
          await client.query(`INSERT INTO support_ticket_events (ticket_id, actor_user_id, event_type, note, metadata) VALUES ($1,$2,'escalated',$3,$4::jsonb)`, [row.id, actorUserId, 'Automatic SLA escalation', JSON.stringify({ reason: 'sla_overdue', fromPriority: current.priority, toPriority: 'CRITICAL' })]);
          await this.applyStatusChange({ ticketId: row.id, actorUserId, to: 'ESCALATED', reason: 'Automatic escalation: SLA overdue', eventType: 'status_changed', notify: true, client, metadata: { automatic: true, sla: true } });
          await this.audit.record({ actorUserId, action: 'support.ticket_auto_escalated', entityType: 'support_ticket', entityId: row.id, requestId: null, metadata: { fromPriority: current.priority, toPriority: 'CRITICAL' } }, client);
          didEscalate = true;
        });
        if (didEscalate) escalated++;
      }
    }
    return { scanned: due.rowCount ?? 0, escalated, breached, warnings };
  }

  private async attachToMessage(client: any, ticketId: string, messageId: string, userId: string, attachmentIds: readonly string[], staff: boolean) {
    if (attachmentIds.length === 0) return;
    const owned = await client.query(
      `SELECT id FROM support_message_attachments
       WHERE id = ANY($1::uuid[]) AND uploaded_by = $2 AND message_id IS NULL AND ($3::boolean OR ticket_id IS NULL OR ticket_id = $4::uuid)`,
      [attachmentIds, userId, staff, ticketId]
    );
    if (owned.rowCount !== attachmentIds.length) throw new ForbiddenException("One or more attachments are invalid.");
    await client.query("UPDATE support_message_attachments SET ticket_id = $2, message_id = $3 WHERE id = ANY($1::uuid[])", [attachmentIds, ticketId, messageId]);
  }

  private normalizeAttachmentIds(ids: readonly string[] | undefined) {
    const unique = Array.from(new Set((ids ?? []).filter((id): id is string => typeof id === "string" && id.length > 0)));
    if (unique.length > MAX_ATTACHMENTS_PER_MESSAGE) throw new BadRequestException(`A maximum of ${MAX_ATTACHMENTS_PER_MESSAGE} attachments is allowed.`);
    return unique;
  }

  private async lookup(ticketId: string): Promise<TicketRow> {
    const ticket = await this.database.query(`SELECT t.*, t.ticket_number, o.order_number, u.display_name AS requester_name, u.phone_e164 AS requester_phone, au.display_name AS assigned_name FROM support_tickets t LEFT JOIN orders o ON o.id = t.order_id LEFT JOIN users u ON u.id = t.user_id LEFT JOIN users au ON au.id = t.assigned_to WHERE t.id = $1`, [ticketId]);
    const row = ticket.rows[0] as TicketRow | undefined;
    if (!row) throw new NotFoundException("Ticket not found.");
    return row;
  }

  private mapAttachment(row: any) {
    return { id: row.id as string, messageId: row.message_id as string, fileName: row.file_name as string, contentType: row.content_type as string, sizeBytes: Number(row.size_bytes), url: `/v1/support/attachments/${row.id as string}`, createdAt: (row.created_at as Date).toISOString() };
  }

  private normalizeCategory(category: string, subcategory: string | null) {
    const entry = CATEGORIES.get(category as any);
    if (!entry) throw new BadRequestException("Invalid support category.");
    if (subcategory && !entry.subcategories.includes(subcategory as never)) throw new BadRequestException("Invalid support subcategory.");
    return { code: entry.code, subcategory: subcategory ?? null };
  }

  private ticketNumber(value: string | number | null, id: string) {
    if (value === null || value === undefined) return `T-${id.slice(0, 8).toUpperCase()}`;
    return `T-${String(value).padStart(6, "0")}`;
  }

  private sanitizeFileName(fileName: string, ext: string) {
    const cleaned = fileName.replace(/[^A-Za-z0-9._ -]/g, "_").trim().slice(0, 120) || `attachment.${ext}`;
    return cleaned.toLowerCase().endsWith(`.${ext}`) ? cleaned : `${cleaned}.${ext}`;
  }

  private detectContentType(buffer: Buffer): string | null {
    if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
    if (buffer.length >= 8 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return "image/png";
    if (buffer.length >= 12 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
    if (buffer.length >= 5 && buffer.toString("ascii", 0, 5) === "%PDF-") return "application/pdf";
    const sample = buffer.subarray(0, Math.min(buffer.length, 512));
    for (const byte of sample) if (byte === 0) return null;
    try { const text = sample.toString("utf8"); if (text.length > 0) return "text/plain"; } catch { return null; }
    return null;
  }

  private async isMerchantMember(userId: string, merchantId: string | null) {
    if (!merchantId) return false;
    const result = await this.database.query(
      `SELECT 1 FROM merchant_members WHERE user_id = $1 AND merchant_id = $2 AND is_active = true AND ('support:manage' = ANY(permissions) OR role IN ('owner','manager')) LIMIT 1`,
      [userId, merchantId]
    );
    return (result.rowCount ?? 0) > 0;
  }

  private async isStaffUser(userId: string) {
    const result = await this.database.query(
      `SELECT 1 FROM user_role_assignments WHERE user_id = $1 AND role IN ('admin','support','operations') LIMIT 1`,
      [userId]
    );
    return (result.rowCount ?? 0) > 0;
  }


}



import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseService } from "../../database/database.service.js";
import { AuditService } from "../../common/audit.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { SUPPORT_CATEGORIES, SUPPORT_FAQS, RUNTIME_CONFIG } from "./support.types.js";
import type { RuntimeConfig } from "../../config/runtime-config.js";

type TicketRow = {
  id: string; ticket_number: string | number | null; user_id: string; order_id: string | null; merchant_id: string | null;
  subject: string; description: string | null; category: string; subcategory: string | null; status: string; priority: string;
  requester_role: string; source: string; assigned_to: string | null; resolution_note: string | null; rating: number | null;
  rating_comment: string | null; rated_at: Date | null; created_at: Date; updated_at: Date; last_message_at: Date | null;
  reopened_at: Date | null; reopen_count: number; order_number: string | null; requester_name: string | null; requester_phone: string | null;
  assigned_name: string | null;
};

const CATEGORIES = new Map(SUPPORT_CATEGORIES.map((category) => [category.code, category]));
const ALLOWED_ATTACHMENT_TYPES = new Map<string, string>([["image/jpeg", "jpg"], ["image/png", "png"], ["image/webp", "webp"], ["application/pdf", "pdf"], ["text/plain", "txt"]]);
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const MAX_ATTACHMENTS_PER_MESSAGE = 5;

@Injectable()
export class SupportService {
  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    @Inject(RUNTIME_CONFIG) private readonly config: RuntimeConfig
  ) {}

  async create(userId: string, input: Readonly<{ subject: string; category: string; subcategory?: string | null; orderId: string | null; priority: string; message: string; source?: string; requesterRole?: string; attachmentIds?: readonly string[]; merchantId?: string | null }>) {
    const category = this.normalizeCategory(input.category, input.subcategory ?? null);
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
    const ticket = await this.database.withTransaction(async (client) => {
      const created = await client.query<{ id: string; ticket_number: string | number | null; created_at: Date }>(
        `INSERT INTO support_tickets (user_id, order_id, merchant_id, subject, description, category, subcategory, priority, requester_role, source, last_message_at, last_message_by, metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, now(), $1, $11::jsonb)
         RETURNING id, ticket_number, created_at`,
        [userId, input.orderId, merchantId, input.subject.trim(), input.message.trim(), category.code, category.subcategory, input.priority, input.requesterRole ?? "customer", input.source ?? "app", JSON.stringify({ orderNumber, merchantId })]
      );
      const row = created.rows[0];
      if (!row) throw new Error("Ticket creation failed.");
      const message = await client.query<{ id: string }>("INSERT INTO support_messages (ticket_id, sender_user_id, body) VALUES ($1,$2,$3) RETURNING id", [row.id, userId, input.message.trim()]);
      const messageId = message.rows[0]?.id;
      if (!messageId) throw new Error("Ticket message creation failed.");
      await this.attachToMessage(client, row.id, messageId, userId, attachmentIds, false);
      await client.query("INSERT INTO support_ticket_events (ticket_id, actor_user_id, event_type, to_status, note, metadata) VALUES ($1,$2,'created','OPEN',$3,$4)", [row.id, userId, "Ticket created", JSON.stringify({ category: category.code, subcategory: category.subcategory, orderId: input.orderId, attachmentCount: attachmentIds.length, merchantId })]);
      await this.audit.record({ actorUserId: userId, action: "support.ticket_created", entityType: "support_ticket", entityId: row.id, requestId: null, metadata: { category: category.code, subcategory: category.subcategory, orderId: input.orderId, attachmentCount: attachmentIds.length, merchantId, source: input.source ?? "app" } }, client);
      return row;
    });
    return { id: ticket.id, ticketNumber: this.ticketNumber(ticket.ticket_number, ticket.id), status: "OPEN", createdAt: ticket.created_at.toISOString() };
  }

  async uploadAttachment(userId: string, input: Readonly<{ fileName: string; contentType: string; dataBase64: string }>) {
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
    const root = this.storageRoot();
    const dir = join(root, userId);
    await mkdir(dir, { recursive: true });
    const storageKey = join(userId, `${Date.now()}-${randomUUID()}.${ext}`).replace(/\\/g, "/");
    await writeFile(join(root, storageKey), buffer);
    const checksum = createHash("sha256").update(buffer).digest("hex");
    const result = await this.database.query<{ id: string; created_at: Date }>(
      `INSERT INTO support_message_attachments (message_id, ticket_id, uploaded_by, storage_key, file_name, content_type, size_bytes, checksum_sha256, storage_provider)
       VALUES (NULL, NULL, $1, $2, $3, $4, $5, $6, 'local_private') RETURNING id, created_at`,
      [userId, storageKey, safeName, contentType, buffer.length, checksum]
    );
    const row = result.rows[0];
    if (!row) throw new Error("Attachment upload failed.");
    await this.audit.record({ actorUserId: userId, action: "support.attachment_uploaded", entityType: "support_attachment", entityId: row.id, requestId: null, metadata: { contentType, sizeBytes: buffer.length } });
    return { id: row.id, fileName: safeName, contentType, sizeBytes: buffer.length, createdAt: row.created_at.toISOString() };
  }

  async downloadAttachment(userId: string, attachmentId: string, staff: boolean) {
    const result = await this.database.query<{ id: string; ticket_id: string | null; uploaded_by: string; storage_key: string; file_name: string; content_type: string; ticket_user_id: string | null; merchant_id: string | null }>(
      `SELECT a.id, a.ticket_id, a.uploaded_by, a.storage_key, a.file_name, a.content_type, t.user_id AS ticket_user_id, t.merchant_id
       FROM support_message_attachments a LEFT JOIN support_tickets t ON t.id = a.ticket_id WHERE a.id = $1`,
      [attachmentId]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Attachment not found.");
    const canRead = staff || row.uploaded_by === userId || row.ticket_user_id === userId || await this.isMerchantMember(userId, row.merchant_id);
    if (!canRead) throw new ForbiddenException("Attachment not found.");
    const normalized = row.storage_key.replace(/\\/g, "/");
    if (normalized.includes("..") || normalized.startsWith("/") || normalized.includes(":")) throw new ForbiddenException("Attachment not found.");
    const body = await readFile(join(this.storageRoot(), normalized));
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

  async detail(userId: string, ticketId: string, staff: boolean) {
    const ticket = await this.lookup(ticketId);
    const merchantMember = !staff && ticket.user_id !== userId ? await this.isMerchantMember(userId, ticket.merchant_id) : false;
    if (!staff && ticket.user_id !== userId && !merchantMember) throw new ForbiddenException("Ticket not found.");
    const participant = staff || ticket.user_id === userId || merchantMember;
    const [messages, attachments, events] = await Promise.all([
      this.database.query(`SELECT id, sender_user_id, body, is_internal, created_at FROM support_messages WHERE ticket_id = $1 AND ($2::boolean OR is_internal = false) ORDER BY created_at ASC`, [ticketId, staff]),
      this.database.query(`SELECT id, message_id, uploaded_by, storage_key, file_name, content_type, size_bytes, created_at FROM support_message_attachments WHERE ticket_id = $1 ORDER BY created_at ASC`, [ticketId]),
      this.database.query(`SELECT id, actor_user_id, event_type, from_status, to_status, note, metadata, created_at FROM support_ticket_events WHERE ticket_id = $1 ORDER BY created_at ASC`, [ticketId])
    ]);
    const byMessage = new Map<string, any[]>();
    for (const row of attachments.rows as any[]) {
      if (!staff && row.is_internal) continue;
      const list = byMessage.get(row.message_id as string) ?? [];
      list.push(this.mapAttachment(row));
      byMessage.set(row.message_id as string, list);
    }
    return {
      id: ticket.id, ticketNumber: this.ticketNumber(ticket.ticket_number, ticket.id), subject: ticket.subject,
      description: ticket.description ?? ticket.subject, category: ticket.category, subcategory: ticket.subcategory,
      status: ticket.status, priority: ticket.priority, source: ticket.source, requesterRole: ticket.requester_role,
      orderId: ticket.order_id, orderNumber: ticket.order_number, requesterName: ticket.requester_name, requesterPhone: ticket.requester_phone,
      assignedTo: ticket.assigned_to, assigneeName: ticket.assigned_name, resolutionNote: ticket.resolution_note,
      rating: ticket.rating, ratingComment: ticket.rating_comment, ratedAt: ticket.rated_at?.toISOString() ?? null,
      canReopen: ticket.user_id === userId && ["RESOLVED", "CLOSED"].includes(ticket.status) && ticket.reopen_count < 3 && (Date.now() - ticket.updated_at.getTime()) <= 14 * 24 * 60 * 60 * 1000,
      canRate: ticket.user_id === userId && ["RESOLVED", "CLOSED"].includes(ticket.status) && !ticket.rating,
      reopenCount: ticket.reopen_count, createdAt: ticket.created_at.toISOString(), updatedAt: ticket.updated_at.toISOString(),
      lastMessageAt: ticket.last_message_at?.toISOString() ?? ticket.updated_at.toISOString(),
      messages: messages.rows.map((message) => ({ id: message.id as string, senderUserId: message.sender_user_id as string, body: message.body as string, isInternal: message.is_internal as boolean, attachments: byMessage.get(message.id as string) ?? [], createdAt: (message.created_at as Date).toISOString() })),
      events: events.rows.map((event) => ({ id: event.id as string, actorUserId: event.actor_user_id as string | null, type: event.event_type as string, fromStatus: event.from_status as string | null, toStatus: event.to_status as string | null, note: event.note as string | null, metadata: event.metadata ?? {}, createdAt: (event.created_at as Date).toISOString() })),
      faq: SUPPORT_FAQS.filter((item) => item.category === ticket.category).slice(0, 3)
    };
  }

  async reply(userId: string, ticketId: string, body: string, staff: boolean, internal: boolean, attachmentIds: readonly string[] = []) {
    const ticket = await this.lookup(ticketId);
    const merchantMember = !staff && ticket.user_id !== userId ? await this.isMerchantMember(userId, ticket.merchant_id) : false;
    if (!staff && ticket.user_id !== userId && !merchantMember) throw new ForbiddenException("Ticket not found.");
    if (ticket.status === "CLOSED") throw new ForbiddenException("This ticket is closed.");
    const trimmed = body.trim();
    if (!trimmed) throw new BadRequestException("Message body cannot be empty.");
    const ids = this.normalizeAttachmentIds(attachmentIds);
    await this.database.withTransaction(async (client) => {
      const message = await client.query<{ id: string }>("INSERT INTO support_messages (ticket_id, sender_user_id, body, is_internal) VALUES ($1,$2,$3,$4) RETURNING id", [ticketId, userId, trimmed, staff && internal]);
      const messageId = message.rows[0]?.id;
      if (!messageId) throw new Error("Message creation failed.");
      await this.attachToMessage(client, ticketId, messageId, userId, ids, staff);
      await client.query(`UPDATE support_tickets SET status = CASE WHEN status = 'OPEN' AND $2::boolean THEN 'IN_PROGRESS' WHEN status = 'RESOLVED' AND NOT $2::boolean THEN 'OPEN' ELSE status END, updated_at = now(), last_message_at = now(), last_message_by = $3 WHERE id = $1`, [ticketId, staff, userId]);
      await client.query("INSERT INTO support_ticket_events (ticket_id, actor_user_id, event_type, note, metadata) VALUES ($1,$2,$3,$4,$5)", [ticketId, userId, staff && internal ? "internal_note" : "message", staff && internal ? "Internal note added" : "Message added", JSON.stringify({ internal: staff && internal, attachmentCount: ids.length, actorMerchantMember: merchantMember })]);
      if (staff && !internal) {
        await this.notifications.create({ userId: ticket.user_id, type: "support.reply", title: "Support replied", body: trimmed.slice(0, 160), data: { ticketId, ticketNumber: this.ticketNumber(ticket.ticket_number, ticket.id) } }, client);
      } else if (!staff && ticket.assigned_to) {
        await this.notifications.create({ userId: ticket.assigned_to, type: "support.customer_reply", title: "Customer replied", body: trimmed.slice(0, 160), data: { ticketId, ticketNumber: this.ticketNumber(ticket.ticket_number, ticket.id) } }, client);
      }
      await this.audit.record({ actorUserId: userId, action: "support.ticket_message", entityType: "support_ticket", entityId: ticketId, requestId: null, metadata: { internal: staff && internal, attachmentCount: ids.length } }, client);
    });
    return { sent: true };
  }

  async adminList(status: string | undefined, priority: string | undefined, assignedTo: string | undefined, query: string | undefined, limit: number, offset: number) {
    const result = await this.database.query(
      `SELECT t.id, t.ticket_number, t.subject, t.category, t.subcategory, t.status, t.priority, t.created_at, t.updated_at, t.last_message_at,
              t.assigned_to, u.phone_e164 AS requester_phone, u.display_name AS requester_name, o.order_number, au.display_name AS assignee_name
       FROM support_tickets t JOIN users u ON u.id = t.user_id LEFT JOIN users au ON au.id = t.assigned_to LEFT JOIN orders o ON o.id = t.order_id
       WHERE ($1::text IS NULL OR t.status = $1) AND ($2::text IS NULL OR t.priority = $2) AND ($3::uuid IS NULL OR t.assigned_to = $3::uuid)
         AND ($4::text IS NULL OR t.subject ILIKE '%' || $4 || '%' OR t.description ILIKE '%' || $4 || '%' OR u.phone_e164 ILIKE '%' || $4 || '%' OR o.order_number ILIKE '%' || $4 || '%')
       ORDER BY CASE t.priority WHEN 'URGENT' THEN 0 WHEN 'HIGH' THEN 1 WHEN 'NORMAL' THEN 2 ELSE 3 END,
                CASE t.status WHEN 'OPEN' THEN 0 WHEN 'IN_PROGRESS' THEN 1 WHEN 'RESOLVED' THEN 2 ELSE 3 END,
                COALESCE(t.last_message_at, t.updated_at) DESC LIMIT $5 OFFSET $6`,
      [status ?? null, priority ?? null, assignedTo ?? null, query ?? null, limit, offset]
    );
    return { items: result.rows.map((row) => ({
      id: row.id as string, ticketNumber: this.ticketNumber(row.ticket_number as string | number | null, row.id as string),
      subject: row.subject as string, category: row.category as string, subcategory: row.subcategory as string | null,
      status: row.status as string, priority: row.priority as string, requesterPhone: row.requester_phone as string | null,
      requesterName: row.requester_name as string | null, orderNumber: row.order_number as string | null,
      assignedTo: row.assigned_to as string | null, assigneeName: row.assignee_name as string | null,
      lastMessageAt: (row.last_message_at as Date | null)?.toISOString() ?? null,
      createdAt: (row.created_at as Date).toISOString(), updatedAt: (row.updated_at as Date).toISOString()
    })) };
  }

  async assign(ticketId: string, actorUserId: string, assignedTo: string | null) {
    const result = await this.database.query(`UPDATE support_tickets SET assigned_to = $2, status = CASE WHEN $2::uuid IS NULL THEN status ELSE 'IN_PROGRESS' END, updated_at = now() WHERE id = $1 RETURNING id, ticket_number, user_id`, [ticketId, assignedTo]);
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Ticket not found.");
    await this.database.query("INSERT INTO support_ticket_events (ticket_id, actor_user_id, event_type, note, metadata) VALUES ($1,$2,'assigned',$3,$4)", [ticketId, actorUserId, assignedTo ? "Ticket assigned" : "Ticket unassigned", JSON.stringify({ assignedTo })]);
    if (assignedTo) await this.notifications.create({ userId: assignedTo, type: "support.assigned", title: "Ticket assigned", body: `Ticket ${this.ticketNumber(row.ticket_number, row.id as string)} was assigned to you.`, data: { ticketId } });
    await this.audit.record({ actorUserId, action: "support.ticket_assigned", entityType: "support_ticket", entityId: ticketId, requestId: null, metadata: { assignedTo } });
    return { assignedTo };
  }

  async setStatus(ticketId: string, actorUserId: string, status: string, resolutionNote?: string | null) {
    const current = await this.lookup(ticketId);
    if (status === "RESOLVED" && !(resolutionNote ?? current.resolution_note)?.trim()) throw new BadRequestException("Resolution note is required.");
    const result = await this.database.query(`UPDATE support_tickets SET status = $2, resolution_note = CASE WHEN $2 IN ('RESOLVED','CLOSED') THEN COALESCE($3, resolution_note) ELSE resolution_note END, resolved_at = CASE WHEN $2 = 'RESOLVED' THEN now() WHEN $2 = 'OPEN' THEN NULL ELSE resolved_at END, closed_at = CASE WHEN $2 = 'CLOSED' THEN now() WHEN $2 = 'OPEN' THEN NULL ELSE closed_at END, updated_at = now() WHERE id = $1 RETURNING id, user_id, ticket_number`, [ticketId, status, resolutionNote ?? null]);
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Ticket not found.");
    await this.database.query("INSERT INTO support_ticket_events (ticket_id, actor_user_id, event_type, from_status, to_status, note) VALUES ($1,$2,'status_changed',$3,$4,$5)", [ticketId, actorUserId, current.status, status, resolutionNote ?? null]);
    await this.notifications.create({ userId: row.user_id as string, type: "support.status_changed", title: "Support ticket updated", body: `Your ticket ${this.ticketNumber(row.ticket_number as string | number | null, row.id as string)} is now ${status.toLowerCase().replace(/_/g, " ")}.`, data: { ticketId, status } });
    await this.audit.record({ actorUserId, action: "support.ticket_status_changed", entityType: "support_ticket", entityId: ticketId, requestId: null, metadata: { from: current.status, to: status } });
    return { status };
  }

  async escalate(ticketId: string, actorUserId: string, note: string | null) {
    const result = await this.database.query("UPDATE support_tickets SET priority = 'URGENT', status = 'IN_PROGRESS', updated_at = now() WHERE id = $1 RETURNING id, user_id, ticket_number", [ticketId]);
    const row = result.rows[0];
    if (!row) throw new NotFoundException("Ticket not found.");
    if (note?.trim()) await this.database.query("INSERT INTO support_messages (ticket_id, sender_user_id, body, is_internal) VALUES ($1,$2,$3,true)", [ticketId, actorUserId, `[ESCALATED] ${note.trim()}`]);
    await this.database.query("INSERT INTO support_ticket_events (ticket_id, actor_user_id, event_type, note, metadata) VALUES ($1,$2,'escalated',$3,'{}'::jsonb)", [ticketId, actorUserId, note ?? "Escalated to urgent"]);
    await this.notifications.create({ userId: row.user_id as string, type: "support.escalated", title: "Ticket escalated", body: "Your support ticket was escalated for faster handling.", data: { ticketId } });
    await this.audit.record({ actorUserId, action: "support.ticket_escalated", entityType: "support_ticket", entityId: ticketId, requestId: null, metadata: { note } });
    return { escalated: true };
  }

  async reopen(userId: string, ticketId: string, note: string | null) {
    const ticket = await this.lookup(ticketId);
    if (ticket.user_id !== userId) throw new ForbiddenException("Ticket not found.");
    if (!["RESOLVED", "CLOSED"].includes(ticket.status)) throw new BadRequestException("Only resolved or closed tickets can be reopened.");
    if (ticket.reopen_count >= 3) throw new BadRequestException("This ticket cannot be reopened again. Please create a new ticket.");
    if ((Date.now() - ticket.updated_at.getTime()) > 14 * 24 * 60 * 60 * 1000) throw new BadRequestException("This ticket can no longer be reopened. Please create a new ticket.");
    await this.database.withTransaction(async (client) => {
      await client.query("UPDATE support_tickets SET status = 'OPEN', reopened_at = now(), reopen_count = reopen_count + 1, closed_at = NULL, resolved_at = NULL, updated_at = now(), last_message_at = now(), last_message_by = $2 WHERE id = $1", [ticketId, userId]);
      if (note?.trim()) await client.query("INSERT INTO support_messages (ticket_id, sender_user_id, body, is_internal) VALUES ($1,$2,$3,false)", [ticketId, userId, note.trim()]);
      await client.query("INSERT INTO support_ticket_events (ticket_id, actor_user_id, event_type, from_status, to_status, note) VALUES ($1,$2,'reopened',$3,'OPEN',$4)", [ticketId, userId, ticket.status, note ?? "Ticket reopened by requester"]);
      await this.audit.record({ actorUserId: userId, action: "support.ticket_reopened", entityType: "support_ticket", entityId: ticketId, requestId: null }, client);
    });
    return { reopened: true };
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

  async categories() { return { items: SUPPORT_CATEGORIES, faqs: SUPPORT_FAQS }; }

  async adminStats() {
    const result = await this.database.query(`
      SELECT count(*) FILTER (WHERE status = 'OPEN')::int AS open_count, count(*) FILTER (WHERE status = 'IN_PROGRESS')::int AS in_progress_count,
        count(*) FILTER (WHERE status = 'RESOLVED')::int AS resolved_count, count(*) FILTER (WHERE status = 'CLOSED')::int AS closed_count,
        count(*) FILTER (WHERE priority = 'URGENT' AND status NOT IN ('RESOLVED','CLOSED'))::int AS urgent_count,
        count(*) FILTER (WHERE created_at >= now() - interval '24 hours')::int AS opened_24h,
        count(*) FILTER (WHERE updated_at >= now() - interval '24 hours' AND status = 'RESOLVED')::int AS resolved_24h,
        round(avg(extract(epoch from (COALESCE(resolved_at, updated_at) - created_at))/3600) FILTER (WHERE status IN ('RESOLVED','CLOSED'))::numeric, 1) AS avg_resolution_hours
      FROM support_tickets`);
    const row = result.rows[0];
    return { open: row?.open_count ?? 0, inProgress: row?.in_progress_count ?? 0, resolved: row?.resolved_count ?? 0, closed: row?.closed_count ?? 0, urgent: row?.urgent_count ?? 0, opened24h: row?.opened_24h ?? 0, resolved24h: row?.resolved_24h ?? 0, avgResolutionHours: Number(row?.avg_resolution_hours ?? 0) };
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

  private storageRoot() {
    return process.env.SUPPORT_ATTACHMENT_STORAGE_DIR || join(process.cwd(), "var", "support-attachments");
  }
}



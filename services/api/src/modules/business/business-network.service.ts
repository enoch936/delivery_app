import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { QueryResult, QueryResultRow } from "pg";
import { isBusinessKind, type BusinessKind } from "@delivery-app/domain";
import { AuditService } from "../../common/audit.service.js";
import { DatabaseService } from "../../database/database.service.js";

type BusinessRole = "owner" | "admin" | "member" | "driver";
type OpportunityType = "supply_request" | "supply_offer" | "partnership" | "distribution" | "service";
type Query = <T extends QueryResultRow = QueryResultRow>(text: string, values?: readonly unknown[]) => Promise<QueryResult<T>>;

@Injectable()
export class BusinessNetworkService {
  constructor(private readonly database: DatabaseService, private readonly audit: AuditService) {}

  async profile(userId: string, accountId: string) {
    await this.requireMember(userId, accountId);
    const [account, merchants] = await Promise.all([
      this.database.query(
        `SELECT id, business_kind, public_description, website_url, tags, is_discoverable
         FROM business_accounts WHERE id = $1 AND status = 'active'`, [accountId]
      ),
      this.database.query(
        `SELECT bam.merchant_id, bam.trade_role, bam.is_public, m.display_name AS merchant_name, m.storefront_slug
         FROM business_account_merchants bam JOIN merchants m ON m.id = bam.merchant_id
         WHERE bam.business_account_id = $1 ORDER BY bam.created_at`, [accountId]
      )
    ]);
    const row = account.rows[0];
    if (!row) throw new NotFoundException("Active business profile not found.");
    return {
      id: row.id as string, businessKind: row.business_kind as BusinessKind,
      publicDescription: row.public_description as string | null, websiteUrl: row.website_url as string | null,
      tags: Array.isArray(row.tags) ? row.tags as string[] : [], isDiscoverable: row.is_discoverable as boolean,
      merchants: merchants.rows.map((merchant) => ({
        merchantId: merchant.merchant_id as string, tradeRole: merchant.trade_role as string,
        isPublic: merchant.is_public as boolean, merchantName: merchant.merchant_name as string,
        storefrontSlug: merchant.storefront_slug as string | null
      }))
    };
  }

  async updateProfile(userId: string, accountId: string, input: Readonly<{
    businessKind: string; publicDescription: string | null; websiteUrl: string | null; tags: readonly string[]; isDiscoverable: boolean;
  }>, requestId: string | null) {
    const kind = this.parseBusinessKind(input.businessKind);
    return this.database.withTransaction(async (client) => {
      await this.requireAdministrator(userId, accountId, client.query.bind(client));
      const result = await client.query<{ id: string }>(
        `UPDATE business_accounts SET business_kind = $2, public_description = $3, website_url = $4, tags = $5, is_discoverable = $6, updated_at = now()
         WHERE id = $1 AND status = 'active' RETURNING id`,
        [accountId, kind, input.publicDescription?.trim() || null, input.websiteUrl,
          [...new Set(input.tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean))], input.isDiscoverable]
      );
      if (!result.rows[0]) throw new NotFoundException("Active business account not found.");
      await this.audit.record({
        actorUserId: userId, action: "business.profile_updated", entityType: "business_account", entityId: accountId,
        requestId, metadata: { businessKind: kind, isDiscoverable: input.isDiscoverable }
      }, client);
      return { updated: true };
    });
  }

  async linkMerchant(userId: string, accountId: string, input: Readonly<{ merchantId: string; tradeRole: "supplier" | "buyer" | "both"; isPublic: boolean }>, requestId: string | null) {
    try {
      return await this.database.withTransaction(async (client) => {
        await this.requireAdministrator(userId, accountId, client.query.bind(client));
        const ownership = await client.query<{ business_status: string; merchant_status: string }>(
          `SELECT ba.status AS business_status, m.status AS merchant_status
           FROM business_accounts ba
           JOIN merchant_members mm ON mm.user_id = $2 AND mm.role = 'owner' AND mm.is_active = true
           JOIN merchants m ON m.id = $3 AND m.id = mm.merchant_id
           WHERE ba.id = $1
           FOR SHARE OF ba, mm, m`,
          [accountId, userId, input.merchantId]
        );
        const row = ownership.rows[0];
        if (!row) throw new ForbiddenException("Linking requires owner access to both the business and merchant accounts.");
        if (row.business_status !== "active" || row.merchant_status !== "active") {
          throw new ConflictException("Both accounts must be active before they can join the business network.");
        }
        await client.query(
          `INSERT INTO business_account_merchants (business_account_id, merchant_id, trade_role, is_public, linked_by)
           VALUES ($1,$2,$3,$4,$5)
           ON CONFLICT (business_account_id, merchant_id) DO UPDATE
             SET trade_role = EXCLUDED.trade_role, is_public = EXCLUDED.is_public, linked_by = EXCLUDED.linked_by`,
          [accountId, input.merchantId, input.tradeRole, input.isPublic, userId]
        );
        await this.audit.record({
          actorUserId: userId, action: "business.merchant_linked", entityType: "business_account", entityId: accountId,
          requestId, metadata: { merchantId: input.merchantId, tradeRole: input.tradeRole, isPublic: input.isPublic }
        }, client);
        return { linked: true, merchantId: input.merchantId, tradeRole: input.tradeRole, isPublic: input.isPublic };
      });
    } catch (cause) {
      if (isUniqueViolation(cause)) throw new ConflictException("This merchant is already linked to another business account.");
      throw cause;
    }
  }

  async directory(input: Readonly<{ q?: string | undefined; businessKind?: string | undefined; tradeRole?: string | undefined; limit: number; offset: number }>) {
    const kind = input.businessKind ? this.parseBusinessKind(input.businessKind) : null;
    const role = input.tradeRole ?? null;
    if (role && !["supplier", "buyer", "both"].includes(role)) throw new BadRequestException("Unsupported trade role.");
    const search = input.q?.trim().slice(0, 100) || null;
    const params = [kind, role, search ? `%${escapeLike(search)}%` : null, input.limit, input.offset];
    const eligibility = `ba.status = 'active' AND ba.is_discoverable = true
      AND ($1::text IS NULL OR ba.business_kind = $1)
      AND ($2::text IS NULL OR listing.trade_role = $2)
      AND ($3::text IS NULL OR ba.display_name ILIKE $3 OR COALESCE(ba.public_description,'') ILIKE $3
        OR ba.tags::text ILIKE $3 OR COALESCE(listing.merchant_name,'') ILIKE $3)`;
    const from = `FROM business_accounts ba
      LEFT JOIN LATERAL (
        SELECT bam.trade_role, m.id AS merchant_id, m.display_name AS merchant_name, m.storefront_slug
        FROM business_account_merchants bam JOIN merchants m ON m.id = bam.merchant_id
        WHERE bam.business_account_id = ba.id AND bam.is_public = true
          AND ($2::text IS NULL OR bam.trade_role = $2)
          AND m.status = 'active' AND m.storefront_enabled = true
          AND (m.business_kind <> 'pharmacy' OR EXISTS (
          SELECT 1 FROM merchant_documents permit WHERE permit.merchant_id = m.id
            AND permit.document_type = 'operating_permit' AND permit.status = 'approved'
          ))
        ORDER BY CASE WHEN bam.trade_role IN ('supplier','both') THEN 0 ELSE 1 END, bam.created_at DESC, m.id LIMIT 1
      ) listing ON true
      WHERE ${eligibility}`;
    const [items, total] = await Promise.all([
      this.database.query(
        `SELECT ba.id, ba.display_name, ba.business_kind, ba.public_description, ba.website_url, ba.tags,
                listing.trade_role, listing.merchant_id, listing.merchant_name, listing.storefront_slug
         ${from} ORDER BY ba.display_name, ba.id LIMIT $4 OFFSET $5`, params
      ),
      this.database.query<{ count: string }>(`SELECT count(DISTINCT ba.id)::text AS count ${from}`, params.slice(0, 3))
    ]);
    return {
      items: items.rows.map((row) => ({
        id: row.id as string, name: row.display_name as string, businessKind: row.business_kind as BusinessKind,
        description: row.public_description as string | null, websiteUrl: row.website_url as string | null,
        tags: Array.isArray(row.tags) ? row.tags as string[] : [], tradeRole: row.trade_role as string | null,
        merchantId: row.merchant_id as string | null, merchantName: row.merchant_name as string | null,
        storefrontSlug: row.storefront_slug as string | null
      })),
      total: Number(total.rows[0]?.count ?? 0), limit: input.limit, offset: input.offset
    };
  }

  async opportunities(userId: string, input: Readonly<{ accountId?: string | undefined; type?: string | undefined; limit: number; offset: number }>) {
    if (input.accountId) await this.requireMember(userId, input.accountId);
    const type = input.type ?? null;
    if (type && !isOpportunityType(type)) throw new BadRequestException("Unsupported opportunity type.");
    const params = [input.accountId ?? null, type, input.limit, input.offset];
    const where = `ba.status = 'active' AND bo.status = 'open' AND (bo.expires_at IS NULL OR bo.expires_at > now())
      AND ($2::text IS NULL OR bo.opportunity_type = $2)
      AND (bo.visibility = 'public' OR ($1::uuid IS NOT NULL AND EXISTS (
        SELECT 1 FROM business_relationships r WHERE r.status = 'active'
          AND ((r.requester_account_id = $1 AND r.responder_account_id = ba.id)
            OR (r.responder_account_id = $1 AND r.requester_account_id = ba.id))
      )))`;
    const from = `FROM business_opportunities bo JOIN business_accounts ba ON ba.id = bo.business_account_id WHERE ${where}`;
    const [items, total] = await Promise.all([
      this.database.query(
        `SELECT bo.id, bo.business_account_id, ba.display_name AS business_name, ba.business_kind,
                bo.opportunity_type, bo.title, bo.description, bo.tags, bo.location_label, bo.visibility,
                bo.expires_at, bo.created_at
         ${from} ORDER BY bo.created_at DESC, bo.id LIMIT $3 OFFSET $4`, params
      ),
      this.database.query<{ count: string }>(`SELECT count(*)::text AS count ${from}`, params.slice(0, 2))
    ]);
    return {
      items: items.rows.map((row) => ({
        id: row.id as string, businessAccountId: row.business_account_id as string,
        businessName: row.business_name as string, businessKind: row.business_kind as BusinessKind,
        type: row.opportunity_type as OpportunityType, title: row.title as string,
        description: row.description as string, tags: Array.isArray(row.tags) ? row.tags as string[] : [],
        locationLabel: row.location_label as string | null, visibility: row.visibility as string,
        expiresAt: (row.expires_at as Date | null)?.toISOString() ?? null, createdAt: (row.created_at as Date).toISOString()
      })), total: Number(total.rows[0]?.count ?? 0), limit: input.limit, offset: input.offset
    };
  }

  async createOpportunity(userId: string, accountId: string, input: Readonly<{
    type: string; title: string; description: string; tags: readonly string[]; locationLabel: string | null; visibility: "public" | "connections"; expiresAt: Date | null;
  }>, requestId: string | null) {
    if (!isOpportunityType(input.type)) throw new BadRequestException("Unsupported opportunity type.");
    if (input.expiresAt && input.expiresAt <= new Date()) throw new BadRequestException("Opportunity expiry must be in the future.");
    const title = input.title.trim();
    const description = input.description.trim();
    if (title.length < 3 || title.length > 160 || description.length < 1 || description.length > 4000) {
      throw new BadRequestException("Opportunity title or description is outside the allowed length.");
    }
    return this.database.withTransaction(async (client) => {
      await this.requireAdministrator(userId, accountId, client.query.bind(client));
      const result = await client.query<{ id: string }>(
        `INSERT INTO business_opportunities (business_account_id, created_by, opportunity_type, title, description, tags, location_label, visibility, expires_at)
         SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9 WHERE EXISTS (SELECT 1 FROM business_accounts WHERE id = $1 AND status = 'active')
         RETURNING id`,
        [accountId, userId, input.type, title, description, [...new Set(input.tags.map((tag) => tag.trim().toLowerCase()))], input.locationLabel?.trim() || null, input.visibility, input.expiresAt]
      );
      const row = result.rows[0];
      if (!row) throw new ConflictException("Only active business accounts can publish opportunities.");
      await this.audit.record({ actorUserId: userId, action: "business.opportunity_created", entityType: "business_opportunity", entityId: row.id, requestId, metadata: { businessAccountId: accountId, type: input.type, visibility: input.visibility } }, client);
      return { id: row.id, status: "open" };
    });
  }

  async updateOpportunity(userId: string, accountId: string, opportunityId: string, input: Readonly<{ status?: "open" | "closed" | "archived" }>, requestId: string | null) {
    if (!input.status || !["open", "closed", "archived"].includes(input.status)) throw new BadRequestException("Unsupported opportunity status.");
    return this.database.withTransaction(async (client) => {
      await this.requireAdministrator(userId, accountId, client.query.bind(client));
      const result = await client.query<{ id: string; status: string }>(
        `UPDATE business_opportunities SET status = $3 WHERE id = $1 AND business_account_id = $2 RETURNING id, status`,
        [opportunityId, accountId, input.status]
      );
      const row = result.rows[0];
      if (!row) throw new NotFoundException("Business opportunity not found.");
      await this.audit.record({ actorUserId: userId, action: "business.opportunity_updated", entityType: "business_opportunity", entityId: row.id, requestId, metadata: { status: row.status } }, client);
      return { id: row.id, status: row.status };
    });
  }

  async messages(userId: string, accountId: string, relationshipId: string, limit: number, offset: number) {
    await this.requireRelationshipMember(userId, accountId, relationshipId);
    const result = await this.database.query(
      `SELECT id, sender_account_id, body, created_at
       FROM business_relationship_messages WHERE relationship_id = $1
       ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`, [relationshipId, limit, offset]
    );
    return { items: result.rows.map((row) => ({
      id: row.id as string, senderAccountId: row.sender_account_id as string,
      body: row.body as string,
      createdAt: (row.created_at as Date).toISOString()
    })).reverse(), limit, offset };
  }

  async sendMessage(userId: string, accountId: string, relationshipId: string, body: string, requestId: string | null) {
    const message = body.trim();
    if (message.length < 1 || message.length > 4000) throw new BadRequestException("Message must contain 1 to 4000 characters.");
    return this.database.withTransaction(async (client) => {
      await this.requireRelationshipMember(userId, accountId, relationshipId, client.query.bind(client));
      const result = await client.query<{ id: string; created_at: Date }>(
        `INSERT INTO business_relationship_messages (relationship_id, sender_account_id, sender_user_id, body)
         VALUES ($1,$2,$3,$4) RETURNING id, created_at`,
        [relationshipId, accountId, userId, message]
      );
      const row = result.rows[0];
      if (!row) throw new Error("Business message could not be saved.");
      await this.audit.record({ actorUserId: userId, action: "business.relationship_message_sent", entityType: "business_relationship", entityId: relationshipId, requestId, metadata: { businessAccountId: accountId } }, client);
      return { id: row.id, createdAt: row.created_at.toISOString() };
    });
  }

  private async requireRelationshipMember(userId: string, accountId: string, relationshipId: string, query: Query = this.database.query.bind(this.database)): Promise<void> {
    const result = await query<{ id: string }>(
      `SELECT r.id FROM business_relationships r
       JOIN business_accounts ba ON ba.id = $2 AND ba.status = 'active'
       JOIN business_members bm ON bm.business_account_id = ba.id AND bm.user_id = $3
         AND bm.member_role IN ('owner','admin','member')
       WHERE r.id = $1 AND r.status = 'active'
         AND (r.requester_account_id = $2 OR r.responder_account_id = $2)
       FOR SHARE OF r, ba, bm`,
      [relationshipId, accountId, userId]
    );
    if (!result.rows[0]) throw new NotFoundException("Active business relationship not found.");
  }

  private async requireAdministrator(userId: string, accountId: string, query: Query = this.database.query.bind(this.database)): Promise<{ role: BusinessRole }> {
    const result = await query<{ member_role: BusinessRole }>(
      `SELECT bm.member_role FROM business_members bm JOIN business_accounts ba ON ba.id = bm.business_account_id
       WHERE bm.business_account_id = $1 AND bm.user_id = $2 AND ba.status = 'active' FOR UPDATE OF bm, ba`, [accountId, userId]
    );
    const role = result.rows[0]?.member_role;
    if (!role) throw new ForbiddenException("An active business account membership is required.");
    if (role !== "owner" && role !== "admin") throw new ForbiddenException("Only business owners and admins can manage this resource.");
    return { role };
  }

  private async requireMember(userId: string, accountId: string): Promise<{ role: BusinessRole }> {
    const result = await this.database.query<{ member_role: BusinessRole }>(
      `SELECT bm.member_role FROM business_members bm JOIN business_accounts ba ON ba.id = bm.business_account_id
       WHERE bm.business_account_id = $1 AND bm.user_id = $2 AND ba.status = 'active'`, [accountId, userId]
    );
    const row = result.rows[0];
    if (!row) throw new ForbiddenException("An active business account membership is required.");
    return { role: row.member_role };
  }

  private parseBusinessKind(value: string): BusinessKind {
    const normalized = value.trim().toLowerCase();
    if (!isBusinessKind(normalized)) throw new BadRequestException("Unsupported business type.");
    return normalized;
  }
}

function isOpportunityType(value: string): value is OpportunityType {
  return ["supply_request", "supply_offer", "partnership", "distribution", "service"].includes(value);
}

function isUniqueViolation(cause: unknown): boolean {
  return typeof cause === "object" && cause !== null && "code" in cause && cause.code === "23505";
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import type { PoolClient } from "pg";
import { AuditService } from "../../common/audit.service.js";
import { DatabaseService } from "../../database/database.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";

type RelationshipRow = Readonly<{
  id: string;
  requester_account_id: string;
  responder_account_id: string;
  status: "pending" | "active" | "declined" | "blocked";
  relationship_type: "supplier" | "buyer" | "partner" | "distributor" | "producer" | "service_provider";
  initiated_by_user_id: string | null;
  created_at: Date;
  updated_at: Date;
}>;

type RelationshipAction = "accept" | "decline";
type RelationshipType = RelationshipRow["relationship_type"];

@Injectable()
export class BusinessRelationshipsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService
  ) {}

  async request(userId: string, requesterAccountId: string, responderAccountId: string, requestId: string | null, relationshipType: RelationshipType = "partner") {
    if (requesterAccountId === responderAccountId) throw new BadRequestException("A business cannot request a relationship with itself.");
    if (!["supplier", "buyer", "partner", "distributor", "producer", "service_provider"].includes(relationshipType)) {
      throw new BadRequestException("Unsupported business relationship type.");
    }

    return this.database.withTransaction(async (client) => {
      const requesterMembership = await client.query<{ member_role: string; status: string }>(
        `SELECT bm.member_role, ba.status
         FROM business_members bm JOIN business_accounts ba ON ba.id = bm.business_account_id
         WHERE bm.business_account_id = $1 AND bm.user_id = $2
         FOR SHARE OF bm`,
        [requesterAccountId, userId]
      );
      const membership = requesterMembership.rows[0];
      if (!membership) throw new ForbiddenException("You are not a member of the requesting business account.");
      this.assertAdministrator(membership.member_role);

      const accounts = await client.query<{ id: string; status: string }>(
        "SELECT id, status FROM business_accounts WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE",
        [[requesterAccountId, responderAccountId]]
      );
      if (accounts.rows.length !== 2) throw new NotFoundException("The other business account was not found.");
      if (accounts.rows.some((account) => account.status !== "active")) {
        throw new ConflictException("Business relationships require both accounts to be active and verified.");
      }
      if (relationshipType !== "partner") {
        const target = await client.query<{ business_kind: string; can_supply: boolean; can_buy: boolean }>(
          `SELECT ba.business_kind,
                  COALESCE(bool_or(bam.trade_role IN ('supplier','both') AND bam.is_public = true
                    AND m.status = 'active' AND m.storefront_enabled = true
                    AND (m.business_kind <> 'pharmacy' OR EXISTS (
                      SELECT 1 FROM merchant_documents permit WHERE permit.merchant_id = m.id
                        AND permit.document_type = 'operating_permit' AND permit.status = 'approved'
                    ))), false) AS can_supply,
                  COALESCE(bool_or(bam.trade_role IN ('buyer','both') AND bam.is_public = true
                    AND m.status = 'active' AND m.storefront_enabled = true
                    AND (m.business_kind <> 'pharmacy' OR EXISTS (
                      SELECT 1 FROM merchant_documents permit WHERE permit.merchant_id = m.id
                        AND permit.document_type = 'operating_permit' AND permit.status = 'approved'
                    ))), false) AS can_buy
           FROM business_accounts ba
           LEFT JOIN business_account_merchants bam ON bam.business_account_id = ba.id
           LEFT JOIN merchants m ON m.id = bam.merchant_id
           WHERE ba.id = $1 AND ba.status = 'active'
           GROUP BY ba.business_kind`, [responderAccountId]
        );
        const profile = target.rows[0];
        const roleMatches = relationshipType === "supplier"
          ? profile?.can_supply === true
          : relationshipType === "buyer"
            ? profile?.can_buy === true
            : relationshipType === "producer"
              ? profile?.business_kind === "agriculture"
              : relationshipType === "service_provider"
                ? profile?.business_kind === "services"
                : relationshipType === "distributor"
                  ? profile?.business_kind === "wholesale" || profile?.business_kind === "logistics"
                    || profile?.can_supply === true
                  : true;
        if (!roleMatches) throw new ConflictException("The other business account has not published this type of trade profile.");
      }

      const existing = await client.query<RelationshipRow>(
        `SELECT id, requester_account_id, responder_account_id, status, initiated_by_user_id, created_at, updated_at
         FROM business_relationships
         WHERE (requester_account_id = $1 AND responder_account_id = $2)
            OR (requester_account_id = $2 AND responder_account_id = $1)
         ORDER BY id FOR UPDATE`,
        [requesterAccountId, responderAccountId]
      );
      if (existing.rows.length > 1) throw new ConflictException("This business pair has inconsistent relationship records. Contact platform support.");
      const prior = existing.rows[0];
      if (prior?.status === "blocked") throw new ConflictException("This business relationship is blocked.");
      if (prior?.status === "pending") throw new ConflictException(
        prior.requester_account_id === requesterAccountId
          ? "A relationship request is already pending."
          : "This business already sent you a request. Accept or decline its incoming request."
      );
      if (prior?.status === "active") throw new ConflictException("These businesses already have an active relationship.");

      const saved = prior
        ? await client.query<RelationshipRow>(
            `UPDATE business_relationships
             SET requester_account_id = $2, responder_account_id = $3, status = 'pending', initiated_by_user_id = $4,
                 relationship_type = $5, updated_at = now()
             WHERE id = $1
             RETURNING id, requester_account_id, responder_account_id, status, relationship_type, initiated_by_user_id, created_at, updated_at`,
            [prior.id, requesterAccountId, responderAccountId, userId, relationshipType]
          )
        : await client.query<RelationshipRow>(
            `INSERT INTO business_relationships (requester_account_id, responder_account_id, status, initiated_by_user_id, relationship_type)
             VALUES ($1, $2, 'pending', $3, $4)
             RETURNING id, requester_account_id, responder_account_id, status, relationship_type, initiated_by_user_id, created_at, updated_at`,
            [requesterAccountId, responderAccountId, userId, relationshipType]
          );
      const row = saved.rows[0];
      if (!row) throw new Error("Business relationship request could not be saved.");

      await this.audit.record({
        actorUserId: userId,
        action: "business.relationship_requested",
        entityType: "business_relationship",
        entityId: row.id,
        requestId,
        metadata: { requesterAccountId, responderAccountId, reopened: prior !== undefined }
      }, client);
      await this.notifyAccountAdministrators(client, responderAccountId, {
        type: "business.relationship_requested",
        title: "Business relationship request",
        body: "A business has requested to connect with your organization.",
        data: { relationshipId: row.id, businessAccountId: responderAccountId }
      });
      return this.toRecord(row, requesterAccountId);
    });
  }

  async list(userId: string, accountId: string, status: string | undefined, limit: number, offset: number) {
    const membership = await this.database.query<{ member_role: string }>(
      `SELECT bm.member_role FROM business_members bm JOIN business_accounts ba ON ba.id = bm.business_account_id
       WHERE bm.business_account_id = $1 AND bm.user_id = $2 AND ba.status = 'active'`,
      [accountId, userId]
    );
    const role = membership.rows[0]?.member_role;
    if (!role || role === "driver") throw new ForbiddenException("An active business member is required to view relationships.");
    // Members can collaborate on active connections, while pending requests stay
    // private to the business owners and admins who are allowed to respond.
    const visibleStatus = role === "owner" || role === "admin" ? status ?? null : "active";
    const [items, total] = await Promise.all([
      this.database.query<RelationshipRow & { requester_name: string; responder_name: string }>(
        `SELECT r.id, r.requester_account_id, r.responder_account_id, r.status, r.relationship_type, r.initiated_by_user_id, r.created_at, r.updated_at,
                requester.display_name AS requester_name, responder.display_name AS responder_name
         FROM business_relationships r
         JOIN business_accounts requester ON requester.id = r.requester_account_id
         JOIN business_accounts responder ON responder.id = r.responder_account_id
         WHERE (r.requester_account_id = $1 OR r.responder_account_id = $1)
           AND ($2::text IS NULL OR r.status = $2)
         ORDER BY r.updated_at DESC, r.id
         LIMIT $3 OFFSET $4`,
        [accountId, visibleStatus, limit, offset]
      ),
      this.database.query<{ count: string }>(
        `SELECT count(*)::text AS count FROM business_relationships
         WHERE (requester_account_id = $1 OR responder_account_id = $1)
           AND ($2::text IS NULL OR status = $2)`,
        [accountId, visibleStatus]
      )
    ]);
    return {
      items: items.rows.map((row) => ({
        ...this.toRecord(row, accountId),
        requesterName: row.requester_name,
        responderName: row.responder_name
      })),
      total: Number(total.rows[0]?.count ?? 0),
      limit,
      offset
    };
  }

  async respond(userId: string, accountId: string, relationshipId: string, action: RelationshipAction, requestId: string | null) {
    return this.database.withTransaction(async (client) => {
      const pair = await client.query<Pick<RelationshipRow, "requester_account_id" | "responder_account_id">>(
        "SELECT requester_account_id, responder_account_id FROM business_relationships WHERE id = $1 AND responder_account_id = $2",
        [relationshipId, accountId]
      );
      const pairRow = pair.rows[0];
      if (!pairRow) throw new NotFoundException("Incoming business relationship request not found.");

      const accounts = await client.query<{ id: string; status: string }>(
        "SELECT id, status FROM business_accounts WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE",
        [[pairRow.requester_account_id, pairRow.responder_account_id]]
      );
      if (accounts.rows.length !== 2) throw new NotFoundException("A business account in this relationship no longer exists.");
      if (accounts.rows.some((account) => account.status !== "active")) {
        throw new ConflictException("Both business accounts must remain active to respond to this request.");
      }
      const membership = await client.query<{ member_role: string }>(
        "SELECT member_role FROM business_members WHERE business_account_id = $1 AND user_id = $2 FOR SHARE",
        [accountId, userId]
      );
      const memberRole = membership.rows[0]?.member_role;
      if (!memberRole) throw new ForbiddenException("You are not a member of this business account.");
      this.assertAdministrator(memberRole);

      const result = await client.query<RelationshipRow>(
        `SELECT id, requester_account_id, responder_account_id, status, relationship_type, initiated_by_user_id, created_at, updated_at
         FROM business_relationships WHERE id = $1 AND responder_account_id = $2 FOR UPDATE`,
        [relationshipId, accountId]
      );
      const row = result.rows[0];
      if (!row) throw new NotFoundException("Incoming business relationship request not found.");
      if (row.status !== "pending") throw new ConflictException("Only a pending request can be accepted or declined.");

      const nextStatus = action === "accept" ? "active" : "declined";
      const updated = await client.query<RelationshipRow>(
        `UPDATE business_relationships SET status = $2, updated_at = now()
         WHERE id = $1 AND responder_account_id = $3 AND status = 'pending'
         RETURNING id, requester_account_id, responder_account_id, status, relationship_type, initiated_by_user_id, created_at, updated_at`,
        [relationshipId, nextStatus, accountId]
      );
      const saved = updated.rows[0];
      if (!saved) throw new ConflictException("This request has already been answered.");
      await this.audit.record({
        actorUserId: userId,
        action: action === "accept" ? "business.relationship_accepted" : "business.relationship_declined",
        entityType: "business_relationship",
        entityId: saved.id,
        requestId,
        metadata: { requesterAccountId: saved.requester_account_id, responderAccountId: accountId }
      }, client);
      await this.notifyAccountAdministrators(client, saved.requester_account_id, {
        type: action === "accept" ? "business.relationship_accepted" : "business.relationship_declined",
        title: action === "accept" ? "Business relationship accepted" : "Business relationship declined",
        body: action === "accept"
          ? "Your business relationship request was accepted."
          : "Your business relationship request was declined.",
        data: { relationshipId: saved.id, businessAccountId: saved.requester_account_id, status: nextStatus }
      });
      return this.toRecord(saved, accountId);
    });
  }

  private async requireAdministrator(userId: string, accountId: string): Promise<void> {
    const membership = await this.database.query<{ member_role: string; status: string }>(
      `SELECT bm.member_role, ba.status
       FROM business_members bm JOIN business_accounts ba ON ba.id = bm.business_account_id
       WHERE bm.business_account_id = $1 AND bm.user_id = $2`,
      [accountId, userId]
    );
    const row = membership.rows[0];
    if (!row) throw new ForbiddenException("You are not a member of this business account.");
    this.assertAdministrator(row.member_role);
    if (row.status !== "active") throw new ConflictException("Only active business accounts can manage relationships.");
  }

  private assertAdministrator(role: string): void {
    if (role !== "owner" && role !== "admin") {
      throw new ForbiddenException("Only business owners and admins can manage business relationships.");
    }
  }

  private async notifyAccountAdministrators(
    client: PoolClient,
    accountId: string,
    notification: { type: string; title: string; body: string; data: Record<string, unknown> }
  ): Promise<void> {
    const recipients = await client.query<{ user_id: string }>(
      "SELECT user_id FROM business_members WHERE business_account_id = $1 AND member_role IN ('owner','admin')",
      [accountId]
    );
    for (const recipient of recipients.rows) {
      await this.notifications.create({ userId: recipient.user_id, ...notification }, client);
    }
  }

  private toRecord(row: RelationshipRow, currentAccountId: string) {
    return {
      id: row.id,
      requesterAccountId: row.requester_account_id,
      responderAccountId: row.responder_account_id,
      status: row.status,
      relationshipType: row.relationship_type ?? "partner",
      direction: row.requester_account_id === currentAccountId ? "outbound" : "inbound",
      initiatedByUserId: row.initiated_by_user_id,
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString()
    };
  }
}

import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { randomBytes } from "node:crypto";
import { AuditService } from "../../common/audit.service.js";
import { DatabaseService } from "../../database/database.service.js";

@Injectable()
export class MenuService {
  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService
  ) {}

  async resolve(code: string): Promise<{
    code: string;
    merchantId: string;
    merchantSlug: string;
    merchantName: string;
    locationId: string | null;
    locationName: string | null;
    context: Record<string, unknown>;
  }> {
    const normalized = code.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{5,127}$/.test(normalized)) {
      throw new BadRequestException("QR menu code is invalid.");
    }
    const result = await this.database.query<{
      code: string;
      merchant_id: string;
      merchant_slug: string;
      merchant_name: string;
      location_id: string | null;
      location_name: string | null;
      context: unknown;
    }>(
      `SELECT q.code, q.merchant_id, m.slug AS merchant_slug, m.display_name AS merchant_name,
              q.location_id, ml.name AS location_name, q.context
       FROM menu_qr_codes q
       JOIN merchants m ON m.id = q.merchant_id
       LEFT JOIN merchant_locations ml ON ml.id = q.location_id AND ml.merchant_id = q.merchant_id AND ml.is_active = true
       WHERE q.code = $1 AND q.is_active = true AND m.status = 'active'
         AND (q.location_id IS NULL OR ml.id IS NOT NULL)`,
      [normalized]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("QR menu code not found.");
    return {
      code: row.code,
      merchantId: row.merchant_id,
      merchantSlug: row.merchant_slug,
      merchantName: row.merchant_name,
      locationId: row.location_id,
      locationName: row.location_name,
      context: (row.context && typeof row.context === "object" ? row.context : {}) as Record<string, unknown>
    };
  }

  async createForMerchant(
    userId: string,
    membership: { merchantId: string; role: string },
    input: { label?: string; locationId?: string | null },
    requestId: string | null
  ): Promise<{ id: string; code: string }> {
    const code = this.generateCode();
    return this.database.withTransaction(async (client) => {
      if (input.locationId) {
        const location = await client.query(
          "SELECT 1 FROM merchant_locations WHERE id = $1 AND merchant_id = $2 AND is_active = true FOR SHARE",
          [input.locationId, membership.merchantId]
        );
        if ((location.rowCount ?? 0) === 0) {
          throw new BadRequestException("Choose an active pickup location that belongs to this merchant.");
        }
      }

      const result = await client.query<{ id: string; code: string }>(
        `INSERT INTO menu_qr_codes (merchant_id, location_id, code, label, created_by)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, code`,
        [membership.merchantId, input.locationId ?? null, code, input.label?.trim() || null, userId]
      );
      const row = result.rows[0];
      if (!row) throw new Error("Failed to create QR code.");

      await this.audit.record({
        actorUserId: userId,
        action: "merchant.menu_qr_created",
        entityType: "menu_qr_code",
        entityId: row.id,
        requestId,
        metadata: { merchantId: membership.merchantId, locationId: input.locationId ?? null }
      }, client);
      return { id: row.id, code: row.code };
    });
  }

  async listForMerchant(merchantId: string): Promise<readonly { id: string; code: string; label: string | null; locationId: string | null; isActive: boolean; createdAt: string }[]> {
    const result = await this.database.query<{
      id: string; code: string; label: string | null; location_id: string | null; is_active: boolean; created_at: Date;
    }>(
      `SELECT id, code, label, location_id, is_active, created_at
       FROM menu_qr_codes WHERE merchant_id = $1 ORDER BY created_at DESC LIMIT 200`,
      [merchantId]
    );
    return result.rows.map((r) => ({
      id: r.id,
      code: r.code,
      label: r.label,
      locationId: r.location_id,
      isActive: r.is_active,
      createdAt: r.created_at.toISOString()
    }));
  }

  private generateCode(): string {
    return `QR${randomBytes(12).toString("hex").toUpperCase()}`;
  }
}

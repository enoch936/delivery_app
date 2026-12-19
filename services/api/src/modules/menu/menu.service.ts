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
    locationId: string;
    locationName: string;
    fulfillmentMode: "pickup" | "table";
    tableLabel: string | null;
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
      location_id: string;
      location_name: string;
      context: unknown;
    }>(
      `SELECT q.code, q.merchant_id, m.slug AS merchant_slug, m.display_name AS merchant_name,
              q.location_id, ml.name AS location_name, q.context
       FROM menu_qr_codes q
       JOIN merchants m ON m.id = q.merchant_id AND m.storefront_enabled = true
       LEFT JOIN merchant_locations ml ON ml.id = q.location_id AND ml.merchant_id = q.merchant_id AND ml.is_active = true
       WHERE q.code = $1 AND q.is_active = true AND m.status = 'active'
         AND (m.business_kind <> 'pharmacy' OR EXISTS (
           SELECT 1 FROM merchant_documents approved_permit
           WHERE approved_permit.merchant_id = m.id
             AND approved_permit.document_type = 'operating_permit'
             AND approved_permit.status = 'approved'
         ))
         AND q.location_id IS NOT NULL AND ml.id IS NOT NULL`,
      [normalized]
    );
    const row = result.rows[0];
    if (!row) throw new NotFoundException("QR menu code not found.");
    const context = (row.context && typeof row.context === "object" ? row.context : {}) as Record<string, unknown>;
    const menuContext = readQrContext(context);
    return {
      code: row.code,
      merchantId: row.merchant_id,
      merchantSlug: row.merchant_slug,
      merchantName: row.merchant_name,
      locationId: row.location_id,
      locationName: row.location_name,
      ...menuContext,
    };
  }

  async createForMerchant(
    userId: string,
    membership: { merchantId: string; role: string },
    input: { label?: string; locationId?: string | null; fulfillmentMode?: "pickup" | "table"; tableLabel?: string },
    requestId: string | null
  ): Promise<{ id: string; code: string }> {
    const code = this.generateCode();
    const fulfillmentMode = input.fulfillmentMode ?? "pickup";
    const tableLabel = input.tableLabel?.trim() ?? "";
    if (fulfillmentMode === "table" && (tableLabel.length < 1 || tableLabel.length > 48)) {
      throw new BadRequestException("Enter a table label between 1 and 48 characters.");
    }
    if (fulfillmentMode === "table" && !input.locationId) {
      throw new BadRequestException("Choose an active location for this table menu QR code.");
    }
    if (!input.locationId) {
      throw new BadRequestException("Choose an active business location for this menu QR code.");
    }
    return this.database.withTransaction(async (client) => {
      const merchant = await client.query<{ storefront_enabled: boolean; status: string; public_eligible: boolean }>(
        `SELECT m.storefront_enabled, m.status,
                (m.business_kind <> 'pharmacy' OR EXISTS (
                  SELECT 1 FROM merchant_documents permit
                  WHERE permit.merchant_id = m.id
                    AND permit.document_type = 'operating_permit'
                    AND permit.status = 'approved'
                )) AS public_eligible
         FROM merchants m WHERE m.id = $1 FOR SHARE`,
        [membership.merchantId]
      );
      if (merchant.rows[0]?.status !== "active" || merchant.rows[0]?.storefront_enabled !== true) {
        throw new BadRequestException("Enable the public storefront before creating a menu QR code.");
      }
      if (merchant.rows[0].public_eligible !== true) {
        throw new BadRequestException("An approved operating permit is required before creating a public pharmacy QR code.");
      }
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
        `INSERT INTO menu_qr_codes (merchant_id, location_id, code, label, context, created_by)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6)
         RETURNING id, code`,
        [membership.merchantId, input.locationId, code, input.label?.trim() || null,
          JSON.stringify({ fulfillmentMode, ...(fulfillmentMode === "table" ? { tableLabel } : {}) }), userId]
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

  async listForMerchant(merchantId: string): Promise<readonly { id: string; code: string; label: string | null; locationId: string | null; isActive: boolean; fulfillmentMode: "pickup" | "table"; tableLabel: string | null; createdAt: string }[]> {
    const result = await this.database.query<{
      id: string; code: string; label: string | null; location_id: string | null; is_active: boolean; context: unknown; created_at: Date;
    }>(
      `SELECT id, code, label, location_id, is_active, context, created_at
       FROM menu_qr_codes WHERE merchant_id = $1 ORDER BY created_at DESC LIMIT 200`,
      [merchantId]
    );
    return result.rows.map((r) => ({
      id: r.id,
      code: r.code,
      label: r.label,
      locationId: r.location_id,
      isActive: r.is_active,
      fulfillmentMode: readQrContext(r.context).fulfillmentMode,
      tableLabel: readQrContext(r.context).tableLabel,
      createdAt: r.created_at.toISOString()
    }));
  }

  async setActive(userId: string, merchantId: string, id: string, isActive: boolean, requestId: string | null): Promise<{ id: string; isActive: boolean }> {
    return this.database.withTransaction(async (client) => {
      if (isActive) {
        const merchant = await client.query<{ storefront_enabled: boolean; status: string; public_eligible: boolean }>(
          `SELECT m.storefront_enabled, m.status,
                  (m.business_kind <> 'pharmacy' OR EXISTS (
                    SELECT 1 FROM merchant_documents permit
                    WHERE permit.merchant_id = m.id
                      AND permit.document_type = 'operating_permit'
                      AND permit.status = 'approved'
                  )) AS public_eligible
           FROM merchants m WHERE m.id = $1 FOR SHARE`,
          [merchantId]
        );
        if (merchant.rows[0]?.status !== "active" || merchant.rows[0]?.storefront_enabled !== true) {
          throw new BadRequestException("Enable the public storefront before activating a menu QR code.");
        }
        if (merchant.rows[0].public_eligible !== true) {
          throw new BadRequestException("An approved operating permit is required before activating a public pharmacy QR code.");
        }
      }
      const result = await client.query<{ id: string; is_active: boolean }>(
        `UPDATE menu_qr_codes SET is_active = $3
         WHERE id = $1 AND merchant_id = $2
         RETURNING id, is_active`,
        [id, merchantId, isActive]
      );
      const row = result.rows[0];
      if (!row) throw new NotFoundException("Menu QR code not found.");
      await this.audit.record({
        actorUserId: userId,
        action: isActive ? "merchant.menu_qr_activated" : "merchant.menu_qr_deactivated",
        entityType: "menu_qr_code",
        entityId: row.id,
        requestId,
        metadata: { merchantId, isActive }
      }, client);
      return { id: row.id, isActive: row.is_active };
    });
  }

  private generateCode(): string {
    return `QR${randomBytes(12).toString("hex").toUpperCase()}`;
  }
}

function readQrContext(value: unknown): { fulfillmentMode: "pickup" | "table"; tableLabel: string | null } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { fulfillmentMode: "pickup", tableLabel: null };
  const context = value as Record<string, unknown>;
  const fulfillmentMode = context.fulfillmentMode === "table" ? "table" : "pickup";
  const tableLabel = typeof context.tableLabel === "string" ? context.tableLabel.trim().slice(0, 48) : null;
  return { fulfillmentMode, tableLabel: fulfillmentMode === "table" ? tableLabel : null };
}

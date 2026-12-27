import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import { AuditService } from "../../common/audit.service.js";
import { DatabaseService } from "../../database/database.service.js";
import type { AddressRecord, AddressType } from "./addresses.types.js";

const MAX_ADDRESSES_PER_USER = 20;

type AddressRow = {
  id: string;
  label: string;
  address_type: AddressType | null;
  recipient_name: string;
  phone_e164: string;
  address_line: string;
  delivery_instructions: string | null;
  latitude: number | null;
  longitude: number | null;
  service_zone_id: string | null;
  is_default: boolean;
  created_at: Date;
  updated_at: Date;
};

export type AddressInput = Readonly<{
  label?: string;
  addressType?: AddressType;
  recipientName?: string;
  phoneE164?: string;
  addressLine?: string;
  deliveryInstructions?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  isDefault?: boolean;
}>;

@Injectable()
export class AddressesService {
  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AuditService
  ) {}

  async list(userId: string): Promise<{ items: AddressRecord[] }> {
    const result = await this.database.query<AddressRow>(
      `SELECT id, label, address_type, recipient_name, phone_e164, address_line, delivery_instructions,
              ST_Y(location::geometry) AS latitude, ST_X(location::geometry) AS longitude,
              service_zone_id, is_default, created_at, updated_at
       FROM customer_addresses WHERE user_id = $1 ORDER BY is_default DESC, created_at DESC`,
      [userId]
    );
    return { items: result.rows.map(mapAddress) };
  }

  async create(
    userId: string,
    input: Required<Pick<AddressInput, "label" | "recipientName" | "phoneE164" | "addressLine">> & AddressInput,
    requestId: string | null = null
  ): Promise<AddressRecord> {
    return this.database.withTransaction(async (client) => {
      const count = await client.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM customer_addresses WHERE user_id = $1",
        [userId]
      );
      if ((count.rows[0]?.count ?? 0) >= MAX_ADDRESSES_PER_USER) {
        throw new BadRequestException(`You can save up to ${MAX_ADDRESSES_PER_USER} delivery addresses.`);
      }
      if (input.isDefault) await client.query("UPDATE customer_addresses SET is_default = false WHERE user_id = $1 AND is_default = true", [userId]);
      const isDefault = input.isDefault || (count.rows[0]?.count ?? 0) === 0;
      const result = await client.query<AddressRow>(
        `INSERT INTO customer_addresses (user_id, label, address_type, recipient_name, phone_e164, address_line, delivery_instructions, location, is_default)
         VALUES ($1, $2, $3, $4, $5, $6, $7,
           CASE WHEN $8::double precision IS NULL OR $9::double precision IS NULL THEN NULL
                ELSE ST_SetSRID(ST_MakePoint($9, $8), 4326) END,
           $10)
         RETURNING id, label, address_type, recipient_name, phone_e164, address_line, delivery_instructions,
                   ST_Y(location::geometry) AS latitude, ST_X(location::geometry) AS longitude,
                   service_zone_id, is_default, created_at, updated_at`,
        [userId, input.label, input.addressType ?? 'other', input.recipientName, input.phoneE164, input.addressLine, input.deliveryInstructions ?? null, input.latitude ?? null, input.longitude ?? null, isDefault]
      );
      const row = result.rows[0];
      if (!row) throw new Error("Address insert did not return a row.");
      await client.query(
        `UPDATE customer_addresses ca SET service_zone_id = sz.id
         FROM service_zones sz
         WHERE ca.id = $1 AND ca.location IS NOT NULL AND sz.is_active = true
           AND ST_Contains(sz.boundary, ca.location::geometry)`,
        [row.id]
      );
      await this.audit.record({
        actorUserId: userId,
        action: "account.address_created",
        entityType: "customer_address",
        entityId: row.id,
        requestId,
        metadata: { label: row.label }
      }, client);
      return mapAddress(row);
    });
  }

  async update(userId: string, addressId: string, input: AddressInput, requestId: string | null = null): Promise<AddressRecord> {
    return this.database.withTransaction(async (client) => {
      const existing = await client.query<AddressRow>(
        `SELECT id, label, address_type, recipient_name, phone_e164, address_line, delivery_instructions,
                ST_Y(location::geometry) AS latitude, ST_X(location::geometry) AS longitude,
                service_zone_id, is_default, created_at, updated_at
         FROM customer_addresses WHERE id = $1 AND user_id = $2 FOR UPDATE`,
        [addressId, userId]
      );
      const current = existing.rows[0];
      if (!current) throw new NotFoundException("Address not found.");
      if (input.isDefault) await client.query("UPDATE customer_addresses SET is_default = false WHERE user_id = $1 AND is_default = true", [userId]);
      const latitude = input.latitude === undefined ? current.latitude : input.latitude;
      const longitude = input.longitude === undefined ? current.longitude : input.longitude;
      const result = await client.query<AddressRow>(
        `UPDATE customer_addresses SET
           label = COALESCE($3, label),
           address_type = COALESCE($4, address_type),
           recipient_name = COALESCE($5, recipient_name),
           phone_e164 = COALESCE($6, phone_e164),
           address_line = COALESCE($7, address_line),
           delivery_instructions = CASE WHEN $8 THEN $9 ELSE delivery_instructions END,
           location = CASE WHEN $10::double precision IS NULL OR $11::double precision IS NULL THEN NULL
                           ELSE ST_SetSRID(ST_MakePoint($11, $10), 4326) END,
           is_default = COALESCE($12, is_default)
         WHERE id = $1 AND user_id = $2
         RETURNING id, label, address_type, recipient_name, phone_e164, address_line, delivery_instructions,
                   ST_Y(location::geometry) AS latitude, ST_X(location::geometry) AS longitude,
                   service_zone_id, is_default, created_at, updated_at`,
        [addressId, userId, input.label ?? null, input.addressType ?? null, input.recipientName ?? null, input.phoneE164 ?? null, input.addressLine ?? null,
          input.deliveryInstructions !== undefined, input.deliveryInstructions ?? null, latitude, longitude, input.isDefault ?? null]
      );
      const row = result.rows[0];
      if (!row) throw new Error("Address update did not return a row.");
      await client.query(
        `UPDATE customer_addresses ca SET service_zone_id = (
           SELECT sz.id FROM service_zones sz WHERE sz.is_active = true AND ca.location IS NOT NULL
           AND ST_Contains(sz.boundary, ca.location::geometry) ORDER BY sz.created_at LIMIT 1)
         WHERE ca.id = $1`,
        [addressId]
      );
      await this.audit.record({
        actorUserId: userId,
        action: "account.address_updated",
        entityType: "customer_address",
        entityId: addressId,
        requestId,
        metadata: { label: row.label }
      }, client);
      return mapAddress(row);
    });
  }

  async remove(userId: string, addressId: string, requestId: string | null = null): Promise<void> {
    await this.database.withTransaction(async (client) => {
      const deleted = await client.query<{ is_default: boolean; label: string }>(
        "DELETE FROM customer_addresses WHERE id = $1 AND user_id = $2 RETURNING is_default, label",
        [addressId, userId]
      );
      const row = deleted.rows[0];
      if (!row) throw new NotFoundException("Address not found.");
      if (row.is_default) {
        // Keep one default address so checkout always preselects a saved option.
        await client.query(
          `UPDATE customer_addresses SET is_default = true
           WHERE id = (SELECT id FROM customer_addresses WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1)
             AND NOT EXISTS (SELECT 1 FROM customer_addresses WHERE user_id = $1 AND is_default = true)`,
          [userId]
        );
      }
      await this.audit.record({
        actorUserId: userId,
        action: "account.address_deleted",
        entityType: "customer_address",
        entityId: addressId,
        requestId,
        metadata: { label: row.label }
      }, client);
    });
  }
}

function mapAddress(row: AddressRow): AddressRecord {
  return {
    id: row.id,
    label: row.label,
    addressType: row.address_type ?? 'other',
    recipientName: row.recipient_name,
    phoneE164: row.phone_e164,
    addressLine: row.address_line,
    deliveryInstructions: row.delivery_instructions,
    latitude: row.latitude === null ? null : Number(row.latitude),
    longitude: row.longitude === null ? null : Number(row.longitude),
    serviceZoneId: row.service_zone_id,
    isDefault: row.is_default,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString()
  };
}

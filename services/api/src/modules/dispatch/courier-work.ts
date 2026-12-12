import type { PoolClient } from "pg";

/** These fields are available from parcel migration 0038, so order workflows do not depend on 0042. */
export const ACTIVE_PARCEL_REQUEST_STATUSES = ["assigned", "picked_up", "in_transit"] as const;

export async function hasActiveParcelRequest(client: Pick<PoolClient, "query">, courierUserId: string): Promise<boolean> {
  const schema = await client.query<{ available: boolean }>(
    "SELECT to_regclass('public.parcel_requests') IS NOT NULL AS available"
  );
  if (!schema.rows[0]?.available) return false;

  const result = await client.query(
    `SELECT 1 FROM parcel_requests
     WHERE assigned_courier_user_id = $1 AND status = ANY($2::text[])
     LIMIT 1`,
    [courierUserId, [...ACTIVE_PARCEL_REQUEST_STATUSES]]
  );
  return (result.rowCount ?? result.rows.length) > 0;
}

export function canCourierTakeDeliveryOrder(hasActiveParcel: boolean): boolean {
  return !hasActiveParcel;
}

export function canCourierAcceptParcel(input: Readonly<{
  activeOrderId: string | null;
  hasActiveDeliveryAssignment: boolean;
  hasActiveParcel: boolean;
}>): boolean {
  return input.activeOrderId === null && !input.hasActiveDeliveryAssignment && !input.hasActiveParcel;
}

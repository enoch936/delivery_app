export type ParcelRequestStatus =
  | "quoted"
  | "requested"
  | "matching"
  | "assigned"
  | "picked_up"
  | "in_transit"
  | "delivered"
  | "cancelled"
  | "expired"
  | "failed";

const transitions: Record<ParcelRequestStatus, readonly ParcelRequestStatus[]> = {
  quoted: ["requested", "cancelled", "expired"],
  requested: ["matching", "assigned", "cancelled", "expired", "failed"],
  matching: ["assigned", "matching", "cancelled", "expired", "failed"],
  assigned: ["picked_up", "cancelled", "failed"],
  picked_up: ["in_transit", "delivered", "failed"],
  in_transit: ["delivered", "failed"],
  delivered: [],
  cancelled: [],
  expired: [],
  failed: []
};

export function canTransitionParcel(from: ParcelRequestStatus, to: ParcelRequestStatus): boolean {
  return transitions[from]?.includes(to) ?? false;
}

export function assertParcelTransition(from: ParcelRequestStatus, to: ParcelRequestStatus): void {
  if (!canTransitionParcel(from, to)) {
    throw new Error(`Invalid parcel transition: ${from} -> ${to}`);
  }
}

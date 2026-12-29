export type DriverRequestMode = "send_package" | "driver_request";

export type DriverRequestStatus =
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

const transitions: Record<DriverRequestStatus, readonly DriverRequestStatus[]> = {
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

export function canTransitionDriverRequest(from: DriverRequestStatus, to: DriverRequestStatus): boolean {
  return transitions[from]?.includes(to) ?? false;
}

export function assertDriverRequestTransition(from: DriverRequestStatus, to: DriverRequestStatus): void {
  if (!canTransitionDriverRequest(from, to)) {
    throw new Error(`Invalid driver request transition: ${from} -> ${to}`);
  }
}

const OPERATOR_ASSIGNABLE_STATUSES = new Set([
  "CONFIRMED",
  "READY_FOR_PICKUP",
  "PENDING_CONFIRMATION",
  "PREPARING"
]);

export function canDispatchOrderToCourier(fulfillmentType: string, status: string): boolean {
  return fulfillmentType === "delivery" && status === "READY_FOR_PICKUP";
}

export function canOperatorAssignCourier(
  fulfillmentType: string,
  status: string,
  allowReassign = false
): boolean {
  return fulfillmentType === "delivery" && (
    OPERATOR_ASSIGNABLE_STATUSES.has(status) || (allowReassign && status === "COURIER_ASSIGNED")
  );
}

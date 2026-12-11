export type SelectableCourier = Readonly<{
  courierId: string;
  displayName: string | null;
  vehicleType: string | null;
  rating: number;
  completedDeliveries: number;
  distanceToPickupMeters: number;
  estimatedPickupMinutes: number;
}>;

export type CourierSelection = Readonly<{
  orderStatus: string;
  items: readonly SelectableCourier[];
  pendingRequest: Readonly<{ courierId: string; displayName: string | null; expiresAt: string }> | null;
}>;

export type DispatchOfferRecord = Readonly<{
  offerId: string;
  assignmentId: string;
  orderId: string;
  orderNumber: string;
  merchantName: string;
  pickupAddress: string | null;
  deliveryAddress: string | null;
  distanceToPickupMeters: number;
  deliveryDistanceMeters: number | null;
  estimatedMinutes: number | null;
  compensationMinor: number;
  tipMinor: number;
  currency: string;
  expiresAt: string;
  createdAt: string;
}>;

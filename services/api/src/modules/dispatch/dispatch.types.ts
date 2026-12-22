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
  /** Coarse drop-off area only. Exact customer address is released after acceptance. */
  deliveryAddress: string | null;
  deliveryArea: string | null;
  pickupLatitude: number | null;
  pickupLongitude: number | null;
  dropoffAreaLatitude: number | null;
  dropoffAreaLongitude: number | null;
  distanceToPickupMeters: number;
  deliveryDistanceMeters: number | null;
  estimatedMinutes: number | null;
  compensationMinor: number;
  tipMinor: number;
  currency: string;
  expiresAt: string;
  createdAt: string;
}>;

/** Stable business taxonomy shared by merchant and discovery workflows. */
export const BUSINESS_KINDS = [
  "restaurant",
  "grocery",
  "retail",
  "pharmacy",
  "electronics",
  "fashion",
  "industrial",
  "agriculture",
  "wholesale",
  "services",
  "logistics",
  "hotel",
  "guest_house",
  "pension",
  "individual_seller",
  "other"
] as const;

export type BusinessKind = (typeof BUSINESS_KINDS)[number];

export function isBusinessKind(value: string): value is BusinessKind {
  return (BUSINESS_KINDS as readonly string[]).includes(value);
}

export const BOOKING_BUSINESS_KINDS = ["hotel", "guest_house", "pension"] as const;
export type BookingBusinessKind = (typeof BOOKING_BUSINESS_KINDS)[number];

export function isBookingBusinessKind(value: string): value is BookingBusinessKind {
  return (BOOKING_BUSINESS_KINDS as readonly string[]).includes(value);
}

export type AddressType = 'home' | 'work' | 'other' | 'saved_place';

export type AddressRecord = Readonly<{
  id: string;
  label: string;
  addressType: AddressType;
  recipientName: string;
  phoneE164: string;
  addressLine: string;
  deliveryInstructions: string | null;
  latitude: number | null;
  longitude: number | null;
  serviceZoneId: string | null;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}>;

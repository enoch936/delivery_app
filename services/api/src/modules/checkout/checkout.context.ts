import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";

export type CheckoutChannel = "app" | "web_storefront" | "qr_table" | "qr_pickup";

export type ResolvedCheckoutContext = Readonly<{
  channel: CheckoutChannel;
  menuQrCodeId: string | null;
}>;

export function resolveCheckoutContext(input: Readonly<{
  requestedChannel?: CheckoutChannel;
  hasMenuQrCode: boolean;
  qrCode: Readonly<{ id: string; merchantId: string; locationId: string | null }> | null;
  cartMerchantId: string;
  fulfillmentType: "delivery" | "pickup";
  pickupLocationId?: string;
}>): ResolvedCheckoutContext {
  if (input.requestedChannel === "qr_table") {
    throw new BadRequestException("Table ordering is not available yet. Use a pickup QR code.");
  }

  if (!input.hasMenuQrCode) {
    if (input.requestedChannel === "qr_pickup") {
      throw new BadRequestException("A valid pickup QR code is required for QR checkout.");
    }
    return { channel: input.requestedChannel ?? "app", menuQrCodeId: null };
  }

  if (!input.qrCode) throw new NotFoundException("QR menu code not found or inactive.");
  if (input.requestedChannel && input.requestedChannel !== "app" && input.requestedChannel !== "qr_pickup") {
    throw new BadRequestException("The selected checkout channel does not match this QR code.");
  }
  if (input.qrCode.merchantId !== input.cartMerchantId) {
    throw new ConflictException("This QR code belongs to a different merchant than your cart.");
  }
  if (!input.qrCode.locationId) {
    throw new ConflictException("This QR code is not linked to a pickup location yet.");
  }
  if (input.fulfillmentType !== "pickup") {
    throw new ConflictException("Orders from a pickup QR code must be collected at the store.");
  }
  if (input.pickupLocationId !== input.qrCode.locationId) {
    throw new ConflictException("Choose the pickup location linked to this QR code.");
  }
  return { channel: "qr_pickup", menuQrCodeId: input.qrCode.id };
}

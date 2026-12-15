import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";

export type CheckoutChannel = "app" | "web_storefront" | "qr_table" | "qr_pickup";

export type ResolvedCheckoutContext = Readonly<{
  channel: CheckoutChannel;
  menuQrCodeId: string | null;
  tableReference: string | null;
}>;

export function resolveCheckoutContext(input: Readonly<{
  requestedChannel?: CheckoutChannel;
  hasMenuQrCode: boolean;
  qrCode: Readonly<{ id: string; merchantId: string; locationId: string | null; fulfillmentMode?: "pickup" | "table"; tableLabel?: string | null }> | null;
  cartMerchantId: string;
  fulfillmentType: "delivery" | "pickup";
  pickupLocationId?: string;
}>): ResolvedCheckoutContext {
  if (!input.hasMenuQrCode) {
    if (input.requestedChannel === "qr_pickup" || input.requestedChannel === "qr_table") {
      throw new BadRequestException("A valid menu QR code is required for QR checkout.");
    }
    return { channel: input.requestedChannel ?? "app", menuQrCodeId: null, tableReference: null };
  }

  if (!input.qrCode) throw new NotFoundException("QR menu code not found or inactive.");
  const fulfillmentMode = input.qrCode.fulfillmentMode ?? "pickup";
  const channel = fulfillmentMode === "table" ? "qr_table" : "qr_pickup";
  if (input.requestedChannel && input.requestedChannel !== "app" && input.requestedChannel !== channel) {
    throw new BadRequestException("The selected checkout channel does not match this QR code.");
  }
  if (input.qrCode.merchantId !== input.cartMerchantId) {
    throw new ConflictException("This QR code belongs to a different merchant than your cart.");
  }
  if (!input.qrCode.locationId) {
    throw new ConflictException("This QR code is not linked to a pickup location yet.");
  }
  if (input.fulfillmentType !== "pickup") {
    throw new ConflictException(fulfillmentMode === "table"
      ? "Orders from a table menu must be served at that location."
      : "Orders from a pickup QR code must be collected at the store.");
  }
  if (input.pickupLocationId !== input.qrCode.locationId) {
    throw new ConflictException("Choose the pickup location linked to this QR code.");
  }
  if (fulfillmentMode === "table") {
    const tableReference = input.qrCode.tableLabel?.trim() ?? "";
    if (tableReference.length < 1 || tableReference.length > 48) {
      throw new ConflictException("This table QR code has no valid table label. Ask the merchant to replace it.");
    }
    return { channel, menuQrCodeId: input.qrCode.id, tableReference };
  }
  return { channel, menuQrCodeId: input.qrCode.id, tableReference: null };
}

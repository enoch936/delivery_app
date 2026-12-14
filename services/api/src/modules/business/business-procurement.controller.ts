import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDateString, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min, ValidateNested } from "class-validator";
import { RateLimit, RateLimitGuard } from "../../common/rate-limit.guard.js";
import { requireUser, requestId } from "../../common/auth-context.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { RolesGuard } from "../auth/roles.guard.js";
import { BusinessProcurementService } from "./business-procurement.service.js";

class PurchaseOrderLineDto {
  @IsUUID() productId!: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(100000) quantity!: number;
}

class CreatePurchaseOrderDto {
  @IsUUID() supplierAccountId!: string;
  @IsUUID() supplierMerchantId!: string;
  @IsUUID() relationshipId!: string;
  @IsUUID() deliveryLocationId!: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => PurchaseOrderLineDto) items!: PurchaseOrderLineDto[];
  @IsOptional() @IsString() @Length(0, 2000) buyerNote?: string;
}

class QuoteLineDto {
  @IsUUID() productId!: string;
  @Type(() => Number) @IsInt() @Min(0) @Max(1000000000) unitPriceMinor!: number;
}

class QuotePurchaseOrderDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => QuoteLineDto) items!: QuoteLineDto[];
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000000000) deliveryFeeMinor?: number;
  @IsOptional() @IsString() @Length(0, 2000) supplierNote?: string;
  @IsOptional() @IsDateString() expiresAt?: string;
}

class DeliveryLocationDto {
  @IsUUID() deliveryLocationId!: string;
}

class PurchaseOrderPageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}

@ApiTags("business procurement")
@ApiBearerAuth()
@UseGuards(SessionGuard, RolesGuard, RateLimitGuard)
@Controller("v1/business/accounts/:accountId/purchase-orders")
export class BusinessProcurementController {
  constructor(private readonly service: BusinessProcurementService) {}

  @Get()
  @RateLimit({ points: 120, durationSeconds: 60, keyPrefix: "business-purchase-order-list" })
  list(@Req() request: AuthenticatedRequest, @Param("accountId", ParseUUIDPipe) accountId: string, @Query() query: PurchaseOrderPageQuery) {
    return this.service.list(requireUser(request).id, accountId, query.limit ?? 50, query.offset ?? 0);
  }

  @Post()
  @RateLimit({ points: 10, durationSeconds: 60, keyPrefix: "business-purchase-order-create" })
  create(@Req() request: AuthenticatedRequest, @Param("accountId", ParseUUIDPipe) accountId: string, @Body() body: CreatePurchaseOrderDto) {
    return this.service.create(requireUser(request).id, accountId, {
      supplierAccountId: body.supplierAccountId, supplierMerchantId: body.supplierMerchantId,
      relationshipId: body.relationshipId, deliveryLocationId: body.deliveryLocationId,
      items: body.items.map((item) => ({ productId: item.productId, quantity: item.quantity })),
      buyerNote: body.buyerNote ?? null
    }, requestId(request));
  }

  @Post(":purchaseOrderId/quote")
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "business-purchase-order-quote" })
  quote(@Req() request: AuthenticatedRequest, @Param("accountId", ParseUUIDPipe) accountId: string, @Param("purchaseOrderId", ParseUUIDPipe) purchaseOrderId: string, @Body() body: QuotePurchaseOrderDto) {
    return this.service.quote(requireUser(request).id, accountId, purchaseOrderId, {
      items: body.items.map((item) => ({ productId: item.productId, unitPriceMinor: item.unitPriceMinor })),
      deliveryFeeMinor: body.deliveryFeeMinor ?? 0,
      supplierNote: body.supplierNote ?? null, expiresAt: body.expiresAt ? new Date(body.expiresAt) : null
    }, requestId(request));
  }

  @Post(":purchaseOrderId/delivery-location")
  @RateLimit({ points: 20, durationSeconds: 60, keyPrefix: "business-purchase-order-location" })
  setDeliveryLocation(@Req() request: AuthenticatedRequest, @Param("accountId", ParseUUIDPipe) accountId: string, @Param("purchaseOrderId", ParseUUIDPipe) purchaseOrderId: string, @Body() body: DeliveryLocationDto) {
    return this.service.setDeliveryLocation(requireUser(request).id, accountId, purchaseOrderId, body.deliveryLocationId, requestId(request));
  }

  @Post(":purchaseOrderId/accept-quote")
  @RateLimit({ points: 20, durationSeconds: 60, keyPrefix: "business-purchase-order-accept" })
  acceptQuote(@Req() request: AuthenticatedRequest, @Param("accountId", ParseUUIDPipe) accountId: string, @Param("purchaseOrderId", ParseUUIDPipe) purchaseOrderId: string) {
    return this.service.acceptQuote(requireUser(request).id, accountId, purchaseOrderId, requestId(request));
  }

  @Post(":purchaseOrderId/cancel")
  @RateLimit({ points: 20, durationSeconds: 60, keyPrefix: "business-purchase-order-cancel" })
  cancel(@Req() request: AuthenticatedRequest, @Param("accountId", ParseUUIDPipe) accountId: string, @Param("purchaseOrderId", ParseUUIDPipe) purchaseOrderId: string) {
    return this.service.cancel(requireUser(request).id, accountId, purchaseOrderId, requestId(request));
  }

  @Post(":purchaseOrderId/decline")
  @RateLimit({ points: 20, durationSeconds: 60, keyPrefix: "business-purchase-order-decline" })
  decline(@Req() request: AuthenticatedRequest, @Param("accountId", ParseUUIDPipe) accountId: string, @Param("purchaseOrderId", ParseUUIDPipe) purchaseOrderId: string) {
    return this.service.decline(requireUser(request).id, accountId, purchaseOrderId, requestId(request));
  }

  @Post(":purchaseOrderId/fulfill")
  @RateLimit({ points: 20, durationSeconds: 60, keyPrefix: "business-purchase-order-fulfill" })
  fulfill(@Req() request: AuthenticatedRequest, @Param("accountId", ParseUUIDPipe) accountId: string, @Param("purchaseOrderId", ParseUUIDPipe) purchaseOrderId: string) {
    return this.service.fulfill(requireUser(request).id, accountId, purchaseOrderId, requestId(request));
  }
}

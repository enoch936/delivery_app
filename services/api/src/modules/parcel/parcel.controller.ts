import { BadRequestException, Body, Controller, Get, Header, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, StreamableFile, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { Transform, Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsISO8601, IsLatitude, IsLongitude, IsOptional, IsString, IsUUID, Length, Matches, Max, Min } from "class-validator";
import type { FastifyReply } from "fastify";
import { requireUser, requestId } from "../../common/auth-context.js";
import { RateLimit, RateLimitGuard } from "../../common/rate-limit.guard.js";
import { Roles } from "../auth/roles.decorator.js";
import { RolesGuard } from "../auth/roles.guard.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { ParcelService } from "./parcel.service.js";
import { SocialMediaService } from "../social/social-media.service.js";

function normalizeOptionalPhone(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed;
}

function normalizeOptionalString(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed;
}

class CreateParcelDto {
  @IsString() @Length(3, 500) pickupAddressLine!: string;
  @Type(() => Number) @IsLatitude() pickupLatitude!: number;
  @Type(() => Number) @IsLongitude() pickupLongitude!: number;
  @IsString() @Length(3, 500) dropoffAddressLine!: string;
  @Type(() => Number) @IsLatitude() dropoffLatitude!: number;
  @Type(() => Number) @IsLongitude() dropoffLongitude!: number;
  @IsOptional() @Transform(({ value }) => normalizeOptionalString(value)) @IsString() @Length(1, 120) recipientName?: string;
  @IsOptional() @Transform(({ value }) => normalizeOptionalPhone(value)) @IsString() @Length(7, 25) recipientPhoneE164?: string;
  @IsOptional() @Transform(({ value }) => normalizeOptionalString(value)) @IsString() @Length(1, 500) packageDescription?: string;
  @IsOptional() @IsString() @Length(2, 80) @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) deliveryTypeSlug?: string;
  @IsOptional() @IsIn(["send_package", "driver_request"]) requestMode?: "send_package" | "driver_request";
  @IsOptional() @IsArray() @ArrayMaxSize(3) @IsUUID(undefined, { each: true }) mediaUploadIds?: string[];
  @IsOptional() @IsIn(["xs", "small", "medium", "large", "xl"]) packageSize?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) declaredValueMinor?: number;
  @IsOptional() @IsString() @Length(0, 2000) notes?: string;
  @IsOptional() @IsISO8601() scheduledPickupAt?: string;
}

class ParcelQuoteDto {
  @Type(() => Number) @IsLatitude() pickupLatitude!: number;
  @Type(() => Number) @IsLongitude() pickupLongitude!: number;
  @Type(() => Number) @IsLatitude() dropoffLatitude!: number;
  @Type(() => Number) @IsLongitude() dropoffLongitude!: number;
  @IsOptional() @IsString() @Length(2, 80) @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) deliveryTypeSlug?: string;
  @IsOptional() @IsIn(["send_package", "driver_request"]) requestMode?: "send_package" | "driver_request";
}

class ListQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
  @IsOptional() @IsIn(["send_package", "driver_request"]) requestMode?: "send_package" | "driver_request";
}

class CancelParcelDto {
  @IsOptional() @IsString() @Length(0, 500) reason?: string;
}

class RejectParcelOfferDto {
  @IsOptional() @IsString() @Length(0, 300) reason?: string;
}

class DeliveryTypeDto {
  @IsString() @Length(2, 80) @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) slug!: string;
  @IsString() @Length(2, 80) displayName!: string;
  @IsString() @Length(2, 300) description!: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10000) sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class UpdateDeliveryTypeDto {
  @IsOptional() @IsString() @Length(2, 80) displayName?: string;
  @IsOptional() @IsString() @Length(2, 300) description?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10000) sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class CourierParcelTransitionDto {
  @IsOptional() @IsString() @Matches(/^\d{6}$/) deliveryCode?: string;
}

@ApiTags("parcel")
@ApiBearerAuth()
@UseGuards(SessionGuard, RolesGuard, RateLimitGuard)
@Controller("v1/parcel-requests")
export class ParcelController {
  constructor(private readonly parcel: ParcelService, private readonly media: SocialMediaService) {}

  @Get("delivery-types")
  deliveryTypes() { return this.parcel.deliveryTypes(); }

  @Get("admin/delivery-types")
  @Roles("admin", "operations")
  adminDeliveryTypes() { return this.parcel.deliveryTypes(true); }

  @Get("admin")
  @Roles("admin", "operations")
  @ApiOkResponse({ description: "List parcel and driver requests for operations." })
  adminList(@Query() query: ListQueryDto) {
    return this.parcel.adminList(query.limit ?? 50, query.offset ?? 0, query.requestMode);
  }

  @Post("admin/delivery-types")
  @Roles("admin", "operations")
  createDeliveryType(@Req() request: AuthenticatedRequest, @Body() body: DeliveryTypeDto) {
    return this.parcel.createDeliveryType(requireUser(request).id, body, requestId(request));
  }

  @Patch("admin/delivery-types/:slug")
  @Roles("admin", "operations")
  updateDeliveryType(@Req() request: AuthenticatedRequest, @Param("slug") slug: string, @Body() body: UpdateDeliveryTypeDto) {
    return this.parcel.updateDeliveryType(requireUser(request).id, slug, body, requestId(request));
  }

  @Post()
  @RateLimit({ points: 8, durationSeconds: 60, keyPrefix: "parcel-create" })
  @ApiCreatedResponse({ description: "Create and price a P2P parcel delivery request." })
  create(@Req() request: AuthenticatedRequest, @Body() body: CreateParcelDto, @Headers("idempotency-key") idempotencyKey: string | undefined) {
    if (!idempotencyKey) throw new BadRequestException("An Idempotency-Key header is required.");
    return this.parcel.create(requireUser(request).id, body, idempotencyKey, requestId(request));
  }

  @Post("quote")
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "parcel-quote" })
  quote(@Body() body: ParcelQuoteDto) {
    return this.parcel.estimateQuote(body);
  }

  @Get()
  @ApiOkResponse({ description: "List your parcel requests." })
  list(@Req() request: AuthenticatedRequest, @Query() query: ListQueryDto) {
    return this.parcel.listMine(requireUser(request).id, query.limit ?? 20, query.offset ?? 0);
  }

  @Get("courier/available")
  @Roles("courier")
  @RateLimit({ points: 60, durationSeconds: 60, keyPrefix: "parcel-courier-list" })
  available(@Req() request: AuthenticatedRequest, @Query() query: ListQueryDto) {
    return this.parcel.availableForCourier(requireUser(request).id, query.limit ?? 30, query.offset ?? 0);
  }

  @Get("courier/active")
  @Roles("courier")
  active(@Req() request: AuthenticatedRequest) {
    return this.parcel.activeForCourier(requireUser(request).id);
  }

  @Get("courier/history")
  @Roles("courier")
  courierHistory(@Req() request: AuthenticatedRequest, @Query() query: ListQueryDto) {
    return this.parcel.courierHistory(requireUser(request).id, query.limit ?? 30, query.offset ?? 0);
  }

  @Post("courier/offers/:offerId/accept")
  @Roles("courier")
  @RateLimit({ points: 12, durationSeconds: 60, keyPrefix: "parcel-courier-offer-accept" })
  acceptDispatchOffer(@Req() request: AuthenticatedRequest, @Param("offerId", ParseUUIDPipe) offerId: string) {
    return this.parcel.acceptDispatchOffer(requireUser(request).id, offerId, requestId(request));
  }

  @Post(":id/reject")
  @Roles("courier")
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "parcel-courier-offer-reject" })
  rejectOffer(@Req() request: AuthenticatedRequest, @Param("id", ParseUUIDPipe) id: string, @Body() body: RejectParcelOfferDto = {}) {
    return this.parcel.rejectParcelOffer(requireUser(request).id, id, body.reason, requestId(request));
  }

  @Get(":id/tracking")
  @ApiOkResponse({ description: "Live parcel location for its requester or assigned courier." })
  tracking(@Req() request: AuthenticatedRequest, @Param("id", ParseUUIDPipe) id: string) {
    return this.parcel.tracking(requireUser(request).id, id);
  }

  @Get(":id/media/:uploadId")
  @Header("Cache-Control", "private, no-store")
  async mediaFile(@Req() request: AuthenticatedRequest, @Param("id", ParseUUIDPipe) id: string, @Param("uploadId", ParseUUIDPipe) uploadId: string, @Res({ passthrough: true }) reply: FastifyReply) {
    const file = await this.media.downloadParcelMedia(requireUser(request).id, id, uploadId);
    reply.header("Content-Type", file.contentType);
    reply.header("Content-Length", String(file.sizeBytes));
    reply.header("X-Content-Type-Options", "nosniff");
    return new StreamableFile(file.body);
  }

  @Get(":id")
  @ApiOkResponse({ description: "Parcel request detail (owner only)." })
  detail(@Req() request: AuthenticatedRequest, @Param("id", ParseUUIDPipe) id: string) {
    return this.parcel.detail(requireUser(request).id, id);
  }

  @Post(":id/accept")
  @Roles("courier")
  @RateLimit({ points: 12, durationSeconds: 60, keyPrefix: "parcel-courier-accept" })
  accept(@Req() request: AuthenticatedRequest, @Param("id", ParseUUIDPipe) id: string) {
    return this.parcel.accept(requireUser(request).id, id, requestId(request));
  }

  @Post(":id/courier/:action")
  @Roles("courier")
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "parcel-courier-transition" })
  courierTransition(
    @Req() request: AuthenticatedRequest,
    @Param("id", ParseUUIDPipe) id: string,
    @Param("action") action: string,
    @Body() body: CourierParcelTransitionDto
  ) {
    if (!(["picked_up", "in_transit", "delivered"] as const).includes(action as "picked_up" | "in_transit" | "delivered")) {
      throw new BadRequestException("Unsupported parcel action.");
    }
    return this.parcel.transitionAsCourier(
      requireUser(request).id,
      id,
      action as "picked_up" | "in_transit" | "delivered",
      body.deliveryCode,
      requestId(request)
    );
  }

  @Patch(":id/cancel")
  @ApiOkResponse({ description: "Cancel a parcel request." })
  cancel(@Req() request: AuthenticatedRequest, @Param("id", ParseUUIDPipe) id: string, @Body() body: CancelParcelDto) {
    return this.parcel.cancel(requireUser(request).id, id, body.reason, requestId(request));
  }
}

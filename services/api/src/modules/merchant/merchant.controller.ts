import { BadRequestException, Body, Controller, Delete, Get, Header, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, StreamableFile, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import type { FastifyReply } from "fastify";
import { Type } from "class-transformer";
import { IsArray, IsBoolean, IsDateString, IsEmail, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, IsUrl, IsUUID, Length, Matches, Max, Min, ArrayMaxSize, ArrayMinSize, ArrayUnique, ValidateBy, ValidateNested, isURL } from "class-validator";
import { BUSINESS_KINDS } from "@delivery-app/domain";
import { requireUser, requestId } from "../../common/auth-context.js";
import { Roles } from "../auth/roles.decorator.js";
import { RolesGuard } from "../auth/roles.guard.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { RateLimit, RateLimitGuard } from "../../common/rate-limit.guard.js";
import { MERCHANT_PERMISSIONS } from "./merchant.permissions.js";
import { MerchantService } from "./merchant.service.js";

const MERCHANT_RELATIVE_MEDIA_PATH = /^\/v1\/merchant\/profile-images\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(?:logo|cover)(?:\?[A-Za-z0-9_=&-]+)?$/i;

function IsMerchantMediaUrl() {
  return ValidateBy({
    name: "isMerchantMediaUrl",
    validator: {
      validate(value: unknown) {
        if (value === null || value === undefined) return true;
        if (typeof value !== "string") return false;
        const trimmed = value.trim();
        if (!trimmed || trimmed.length > 500) return false;
        return MERCHANT_RELATIVE_MEDIA_PATH.test(trimmed) || isURL(trimmed, { protocols: ["http", "https"], require_protocol: true });
      },
      defaultMessage() {
        return "Must be a valid http(s) URL or uploaded merchant image path.";
      }
    }
  });
}

export class UpdateMerchantDto {
  @IsOptional() @IsString() @Length(2, 120) displayName?: string;
  @IsOptional() @IsString() @Length(0, 2000) description?: string;
  @IsOptional() @IsMerchantMediaUrl() logoUrl?: string | null;
  @IsOptional() @IsMerchantMediaUrl() coverImageUrl?: string | null;
  @IsOptional() @IsString() @Length(0, 160) legalName?: string;
  @IsOptional() @IsString() @Length(0, 40) businessPhone?: string;
  @IsOptional() @IsEmail() businessEmail?: string;
  @IsOptional() @IsUrl({ protocols: ["http", "https"], require_protocol: true }) @Length(1, 300) websiteUrl?: string;
  @IsOptional() @IsString() @Length(0, 120) taxId?: string;
  @IsOptional() @IsString() @Length(0, 120) registrationNumber?: string;
  @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) establishedAt?: string;
  @IsOptional() @IsString() @Length(0, 120) ownerDisplayName?: string;
  @IsOptional() @IsString() @Length(0, 1000) verificationNote?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(12) @IsUrl({ protocols: ["http", "https"], require_protocol: true }, { each: true }) @Length(1, 500, { each: true }) galleryUrls?: string[];
  @IsOptional() @IsString() @IsIn([...BUSINESS_KINDS]) businessKind?: string;
  @IsOptional() @IsBoolean() storefrontEnabled?: boolean;
  @IsOptional() @IsString() @Matches(/^(?![0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$)[a-z0-9]+(?:-[a-z0-9]+)*$/) storefrontSlug?: string | null;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @Length(1, 48, { each: true }) tags?: string[];
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10000) commissionBps?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50000) deliveryRadiusKm?: number;
  @IsOptional() @IsString() @Length(0, 2000) cancellationPolicy?: string;
  @IsOptional() @IsString() @Length(0, 2000) refundPolicy?: string;
}

class LocationActiveDto {
  @IsBoolean() active!: boolean;
}

class LocationHoursDto {
  @IsObject() openingHours!: Record<string, unknown>;
}

class OrderListQuery {
  @IsOptional() @IsString() status?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
  @IsOptional() @IsString() @Length(1, 512) cursor?: string;
}

class RejectOrderDto {
  @IsOptional() @IsString() @Length(0, 300) reason?: string;
  @IsOptional() @IsString() @Matches(/^\d{6}$/) pickupCode?: string;
}

class CategoryDto {
  @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) slug!: string;
  @IsString() @Length(1, 80) displayName!: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000) sortOrder?: number;
  @IsOptional() @IsUUID() parentId?: string;
  @IsOptional() @IsUUID() catalogCategoryId?: string;
  @IsOptional() @IsString() @Length(0, 500) description?: string;
  @IsOptional() @IsUrl({ protocols: ["http", "https"], require_protocol: true }) @Length(1, 2000) imageUrl?: string;
  @IsOptional() @IsString() @Length(0, 60) icon?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class CategoryUpdateDto {
  @IsOptional() @IsString() @Length(1, 80) displayName?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000) sortOrder?: number;
  @IsOptional() @IsUUID() parentId?: string | null;
  @IsOptional() @IsUUID() catalogCategoryId?: string | null;
  @IsOptional() @IsString() @Length(0, 500) description?: string | null;
  @IsOptional() @IsUrl({ protocols: ["http", "https"], require_protocol: true }) @Length(1, 2000) imageUrl?: string | null;
  @IsOptional() @IsString() @Length(0, 60) icon?: string | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class CategoryAttributeDto {
  @IsString() @Matches(/^[a-z0-9_]+(?:-[a-z0-9_]+)*$/) key!: string;
  @IsString() @Length(1, 120) label!: string;
  @IsIn(["text","number","boolean","select","multiselect"]) fieldType!: string;
  @IsOptional() @IsArray() @IsString({ each: true }) options?: string[];
  @IsOptional() @IsBoolean() isRequired?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000) sortOrder?: number;
}

class CategoryAttributeUpdateDto {
  @IsOptional() @IsString() @Length(1, 120) label?: string;
  @IsOptional() @IsIn(["text","number","boolean","select","multiselect"]) fieldType?: string;
  @IsOptional() @IsArray() @IsString({ each: true }) options?: string[];
  @IsOptional() @IsBoolean() isRequired?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000) sortOrder?: number;
}

class ProductImageDto {
  @IsUrl({ protocols: ["http", "https"], require_protocol: true }) @Length(1, 2000) imageUrl!: string;
  @IsOptional() @IsString() @Length(0, 200) altText?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000) sortOrder?: number;
  @IsOptional() @IsBoolean() isPrimary?: boolean;
}

class ProductImageUploadDto {
  @IsIn(["image/jpeg", "image/png", "image/webp"]) contentType!: string;
  @IsString() @Length(1, 14_000_000) dataBase64!: string;
  @IsOptional() @IsString() @Length(0, 200) altText?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000) sortOrder?: number;
  @IsOptional() @IsBoolean() isPrimary?: boolean;
}

class MerchantProfileImageUploadDto {
  @IsIn(["image/jpeg", "image/png", "image/webp"]) contentType!: string;
  @IsString() @Length(1, 14_000_000) dataBase64!: string;
}

class ProductImageUpdateDto {
  @IsOptional() @IsUrl({ protocols: ["http", "https"], require_protocol: true }) @Length(1, 2000) imageUrl?: string;
  @IsOptional() @IsString() @Length(0, 200) altText?: string | null;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000) sortOrder?: number;
  @IsOptional() @IsBoolean() isPrimary?: boolean;
}

class CreateProductDto {
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsString() @Length(0, 80) sku?: string;
  @IsString() @Length(1, 160) displayName!: string;
  @IsOptional() @IsString() @Length(0, 2000) description?: string;
  @IsOptional() @IsUrl({ protocols: ["http", "https"], require_protocol: true }) @Length(1, 2000) imageUrl?: string;
  @Type(() => Number) @IsInt() @Min(0) basePriceMinor!: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) compareAtPriceMinor?: number;
  @IsString() @Matches(/^[A-Z]{3}$/) currency!: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) initialStock?: number;
  @IsOptional() @IsString() @Length(0, 120) brand?: string;
  @IsOptional() @IsObject() attributes?: Record<string, unknown>;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000) prepMinutes?: number;
}

class UpdateProductDto {
  @IsOptional() @IsString() @Length(1, 160) displayName?: string;
  @IsOptional() @IsString() @Length(0, 2000) description?: string;
  @IsOptional() @IsUrl({ protocols: ["http", "https"], require_protocol: true }) @Length(1, 2000) imageUrl?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) basePriceMinor?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) compareAtPriceMinor?: number | null;
  @IsOptional() @IsBoolean() isAvailable?: boolean;
  @IsOptional() @IsUUID() categoryId?: string | null;
  @IsOptional() @IsBoolean() archived?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000) prepMinutes?: number;
  @IsOptional() @IsString() @Length(0, 120) brand?: string;
  @IsOptional() @IsObject() attributes?: Record<string, unknown>;
}

class BulkImportItemDto {
  @IsString() @Length(1, 160) displayName!: string;
  @IsOptional() @IsUUID() categoryId?: string;
  @IsOptional() @IsString() @Length(0, 60) sku?: string;
  @IsOptional() @IsString() @Length(0, 2000) description?: string;
  @IsOptional() @IsUrl({ protocols: ["http", "https"], require_protocol: true }) @Length(1, 2000) imageUrl?: string;
  @IsInt() @Min(0) basePriceMinor!: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) initialStock?: number;
  @IsString() @Length(3, 3) currency!: string;
}

class BulkImportDto {
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => BulkImportItemDto) items!: BulkImportItemDto[];
}

class BulkArchiveDto {
  @IsArray() @ArrayUnique() @ArrayMinSize(1) @IsUUID("4", { each: true }) ids!: string[];
}

class InventoryDto {
  @Type(() => Number) @IsInt() @Min(0) @Max(100000) quantity!: number;
}

class ProductOptionGroupDto {
  @IsString() @Length(1, 120) displayName!: string;
  @IsOptional() @IsString() @Length(0, 500) description?: string;
  @IsIn(["single", "multi"]) selectionType?: string;
  @IsOptional() @IsBoolean() isRequired?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(20) minSelections?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20) maxSelections?: number;
}

class OptionTemplateOptionDto {
  @IsString() @Length(1, 120) displayName!: string;
  @IsOptional() @IsString() @Length(0, 500) description?: string;
  @Type(() => Number) @IsInt() @Min(0) @Max(1000000000) priceDeltaMinor!: number;
  @IsOptional() @IsBoolean() isPaidExtra?: boolean;
  @IsOptional() @IsBoolean() isDefault?: boolean;
}

class OptionTemplateGroupDto {
  @IsString() @Length(1, 120) displayName!: string;
  @IsOptional() @IsString() @Length(0, 500) description?: string;
  @IsIn(["single", "multi"]) selectionType!: "single" | "multi";
  @IsOptional() @IsBoolean() isRequired?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(20) minSelections?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20) maxSelections?: number;
  @IsArray() @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => OptionTemplateOptionDto) options!: OptionTemplateOptionDto[];
}

class CreateOptionTemplateDto {
  @IsString() @Length(1, 120) displayName!: string;
  @IsOptional() @IsString() @Length(0, 500) description?: string;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => OptionTemplateGroupDto) groups!: OptionTemplateGroupDto[];
}

class ProductOptionDto {
  @IsString() @Length(1, 120) displayName!: string;
  @IsOptional() @IsString() @Length(0, 500) description?: string;
  @IsInt() @Min(0) priceDeltaMinor!: number;
  @IsOptional() @IsBoolean() isAvailable?: boolean;
  @IsOptional() @IsBoolean() isDefault?: boolean;
  @IsOptional() @IsBoolean() isPaidExtra?: boolean;
}

class UpdateProductOptionDto {
  @IsOptional() @IsString() @Length(1, 120) displayName?: string;
  @IsOptional() @IsString() @Length(0, 500) description?: string | null;
  @IsOptional() @IsInt() @Min(0) priceDeltaMinor?: number;
  @IsOptional() @IsBoolean() isAvailable?: boolean;
  @IsOptional() @IsBoolean() isDefault?: boolean;
  @IsOptional() @IsBoolean() isPaidExtra?: boolean;
}

class UpdateProductOptionGroupDto {
  @IsOptional() @IsString() @Length(1, 120) displayName?: string;
  @IsOptional() @IsString() @Length(0, 500) description?: string | null;
  @IsOptional() @IsIn(["single", "multi"]) selectionType?: "single" | "multi";
  @IsOptional() @IsBoolean() isRequired?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(20) minSelections?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20) maxSelections?: number;
}

class ProductVariantDto {
  @IsOptional() @IsString() @Length(0, 80) sku?: string;
  @IsString() @Length(1, 160) displayName!: string;
  @IsArray() @ArrayUnique() @ArrayMaxSize(40) @IsUUID("4", { each: true }) optionIds!: string[];
  @Type(() => Number) @IsInt() @Min(0) @Max(1000000000) priceMinor!: number;
  @IsString() @Matches(/^[A-Z]{3}$/) currency!: string;
  @Type(() => Number) @IsInt() @Min(0) @Max(100000) quantityAvailable!: number;
  @IsOptional() @IsBoolean() isAvailable?: boolean;
  @IsOptional() @IsBoolean() isDefault?: boolean;
}

class UpdateProductVariantDto {
  @IsOptional() @IsString() @Length(0, 80) sku?: string | null;
  @IsOptional() @IsString() @Length(1, 160) displayName?: string;
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(40) @IsUUID("4", { each: true }) optionIds?: string[];
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000000000) priceMinor?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100000) quantityAvailable?: number;
  @IsOptional() @IsBoolean() isAvailable?: boolean;
  @IsOptional() @IsBoolean() isDefault?: boolean;
}

class MerchantDocumentDto {
  @IsIn(["business_registration", "tax_identification", "trading_license", "operating_permit", "insurance", "profile_photo"]) documentType!: string;
  @IsString() @Length(3, 500) storageKey!: string;
}

class InviteStaffDto {
  @IsString() @Matches(/^\+[1-9]\d{7,14}$/) phoneE164!: string;
  @IsIn(["manager", "staff"]) role!: "manager" | "staff";
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(MERCHANT_PERMISSIONS.length) @IsIn([...MERCHANT_PERMISSIONS], { each: true }) permissions?: string[];
}

class UpdateStaffDto {
  @IsOptional() @IsIn(["manager", "staff"]) role?: "manager" | "staff";
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(MERCHANT_PERMISSIONS.length) @IsIn([...MERCHANT_PERMISSIONS], { each: true }) permissions?: string[];
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class FulfillmentDto {
  @IsBoolean() supportsDelivery!: boolean;
  @IsBoolean() supportsPickup!: boolean;
  @IsBoolean() allowsScheduling!: boolean;
  @IsOptional() @IsBoolean() allowsCashAtPickup?: boolean;
  @IsOptional() @IsString() @Length(0, 1000) pickupInstructions?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(10080) minScheduleLeadMinutes?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(30) maxScheduleDays?: number;
}

class AvailabilityDto {
  @IsBoolean() acceptingOrders!: boolean;
  @IsOptional() @IsString() @Length(0, 300) note?: string;
}

class ClosureDto {
  @IsOptional() @IsUUID() locationId?: string;
  @IsDateString() startsAt!: string;
  @IsDateString() endsAt!: string;
  @IsOptional() @IsString() @Length(0, 300) reason?: string;
}

class SupportTicketDto {
  @IsString() @Length(3, 160) subject!: string;
  @IsOptional() @IsString() @Length(1, 40) category?: string;
  @IsOptional() @IsString() @Length(1, 60) subcategory?: string;
  @IsOptional() @IsUUID() orderId?: string;
  @IsOptional() @IsIn(["LOW", "NORMAL", "HIGH", "URGENT"]) priority?: string;
  @IsString() @Length(1, 4000) message!: string;
  @IsOptional() @IsArray() @ArrayMaxSize(5) @IsUUID("4", { each: true }) attachmentIds?: string[];
}

class SupportReplyDto {
  @IsString() @Length(1, 4000) body!: string;
  @IsOptional() @IsArray() @ArrayMaxSize(5) @IsUUID("4", { each: true }) attachmentIds?: string[];
}

class SupportReopenDto {
  @IsOptional() @IsString() @Length(0, 1000) reason?: string;
}

class SupportRateDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(5) rating!: number;
  @IsOptional() @IsString() @Length(0, 1000) comment?: string;
}

class CreateMerchantPromotionDto {
  @IsString() @Matches(/^[A-Za-z0-9-]{3,40}$/) code!: string;
  @IsString() @Length(1, 120) displayName!: string;
  @IsIn(["PERCENT", "FIXED"]) kind!: "PERCENT" | "FIXED";
  @Type(() => Number) @IsInt() @Min(1) @Max(1000000000) value!: number;
  @IsString() @Matches(/^[A-Z]{3}$/) currency!: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000000000) minimumOrderMinor?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000000000) maximumDiscountMinor?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000000) usageLimit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) perUserLimit?: number;
  @IsOptional() @IsDateString() startsAt?: string;
  @IsOptional() @IsDateString() endsAt?: string;
}

class UpdateMerchantPromotionDto {
  @IsOptional() @IsString() @Length(1, 120) displayName?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsDateString() endsAt?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000000) usageLimit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(1000000000) maximumDiscountMinor?: number;
}

class SupportStatusDto {
  @IsIn(["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"]) status!: "OPEN" | "IN_PROGRESS" | "RESOLVED" | "CLOSED";
}

class PageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}

class SalesQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(365) days?: number;
}

@ApiTags("merchant")
@ApiBearerAuth()
@UseGuards(SessionGuard, RolesGuard)
@Controller("v1/merchant")
export class MerchantController {
  constructor(private readonly service: MerchantService) {}

  @Get("me")
  @Roles("merchant_staff", "admin")
  me(@Req() request: AuthenticatedRequest) {
    return this.service.me(requireUser(request).id);
  }

  @Get("overview")
  @Roles("merchant_staff", "admin")
  overview(@Req() request: AuthenticatedRequest) {
    return this.service.overview(requireUser(request).id);
  }

  @Patch("me")
  @Roles("merchant_staff")
  update(@Req() request: AuthenticatedRequest, @Body() body: UpdateMerchantDto) {
    return this.service.updateMerchant(requireUser(request).id, body);
  }

  @Post("me/images/:kind")
  @Roles("merchant_staff")
  @UseGuards(RateLimitGuard)
  @RateLimit({ points: 20, durationSeconds: 60 })
  uploadProfileImage(@Req() request: AuthenticatedRequest, @Param("kind") kind: string, @Body() body: MerchantProfileImageUploadDto) {
    return this.service.uploadProfileImage(requireUser(request).id, kind, body, requestId(request));
  }

  @Get("staff")
  @Roles("merchant_staff", "admin")
  staff(@Req() request: AuthenticatedRequest) {
    return this.service.members(requireUser(request).id);
  }

  @Get("members")
  @Roles("merchant_staff", "admin")
  members(@Req() request: AuthenticatedRequest) {
    return this.service.members(requireUser(request).id);
  }

  @Post("staff/invitations")
  @Roles("merchant_staff")
  inviteStaff(@Req() request: AuthenticatedRequest, @Body() body: InviteStaffDto) {
    return this.service.inviteMember(requireUser(request).id, body, requestId(request));
  }

  @Patch("staff/:userId")
  @Roles("merchant_staff")
  updateStaff(@Req() request: AuthenticatedRequest, @Param("userId", ParseUUIDPipe) userId: string, @Body() body: UpdateStaffDto) {
    return this.service.updateMember(requireUser(request).id, userId, body, requestId(request));
  }

  @Delete("staff/:userId")
  @Roles("merchant_staff")
  removeStaff(@Req() request: AuthenticatedRequest, @Param("userId", ParseUUIDPipe) userId: string) {
    return this.service.removeMember(requireUser(request).id, userId, requestId(request));
  }

  @Post("staff/invitations/:invitationId/revoke")
  @Roles("merchant_staff")
  revokeInvitation(@Req() request: AuthenticatedRequest, @Param("invitationId", ParseUUIDPipe) invitationId: string) {
    return this.service.revokeInvitation(requireUser(request).id, invitationId, requestId(request));
  }

  @Get("settings/fulfillment")
  @Roles("merchant_staff", "admin")
  fulfillment(@Req() request: AuthenticatedRequest) {
    return this.service.fulfillmentSettings(requireUser(request).id);
  }

  @Patch("settings/fulfillment")
  @Roles("merchant_staff")
  updateFulfillment(@Req() request: AuthenticatedRequest, @Body() body: FulfillmentDto) {
    return this.service.updateFulfillmentSettings(requireUser(request).id, body, requestId(request));
  }

  @Get("fulfillment")
  @Roles("merchant_staff", "admin")
  legacyFulfillment(@Req() request: AuthenticatedRequest) {
    return this.service.fulfillmentSettings(requireUser(request).id);
  }

  @Patch("fulfillment")
  @Roles("merchant_staff")
  legacyUpdateFulfillment(@Req() request: AuthenticatedRequest, @Body() body: FulfillmentDto) {
    return this.service.updateFulfillmentSettings(requireUser(request).id, body, requestId(request));
  }

  @Patch("settings/availability")
  @Roles("merchant_staff")
  updateAvailability(@Req() request: AuthenticatedRequest, @Body() body: AvailabilityDto) {
    return this.service.updateAvailability(requireUser(request).id, body, requestId(request));
  }

  @Get("closures")
  @Roles("merchant_staff", "admin")
  closures(@Req() request: AuthenticatedRequest) {
    return this.service.closures(requireUser(request).id);
  }

  @Post("closures")
  @Roles("merchant_staff")
  createClosure(@Req() request: AuthenticatedRequest, @Body() body: ClosureDto) {
    return this.service.createClosure(requireUser(request).id, body, requestId(request));
  }

  @Delete("closures/:closureId")
  @Roles("merchant_staff")
  deleteClosure(@Req() request: AuthenticatedRequest, @Param("closureId", ParseUUIDPipe) closureId: string) {
    return this.service.deleteClosure(requireUser(request).id, closureId, requestId(request));
  }

  @Get("audit-log")
  @Roles("merchant_staff", "admin")
  merchantAudit(@Req() request: AuthenticatedRequest, @Query() query: PageQuery) {
    return this.service.merchantAudit(requireUser(request).id, query.limit ?? 50, query.offset ?? 0);
  }

  @Get("support/tickets")
  @Roles("merchant_staff", "admin")
  supportTickets(@Req() request: AuthenticatedRequest, @Query() query: PageQuery) {
    return this.service.supportTickets(requireUser(request).id, query.limit ?? 50, query.offset ?? 0);
  }

  @Post("support/tickets")
  @Roles("merchant_staff")
  createSupportTicket(@Req() request: AuthenticatedRequest, @Body() body: SupportTicketDto) {
    return this.service.createSupportTicket(requireUser(request).id, {
      subject: body.subject,
      category: body.category ?? "merchant_store",
      subcategory: body.subcategory ?? null,
      orderId: body.orderId ?? null,
      priority: body.priority ?? "NORMAL",
      message: body.message,
      attachmentIds: body.attachmentIds ?? []
    }, requestId(request));
  }

  @Get("support/tickets/:ticketId")
  @Roles("merchant_staff", "admin")
  supportTicket(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Query("messageLimit") messageLimit?: string) {
    const lim = messageLimit ? Number(messageLimit) : undefined;
    return this.service.supportTicketDetail(requireUser(request).id, ticketId, Number.isFinite(lim) ? lim : undefined);
  }

  @Post("support/tickets/:ticketId/messages")
  @Roles("merchant_staff")
  replySupportTicket(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: SupportReplyDto) {
    return this.service.replySupportTicket(requireUser(request).id, ticketId, body.body, requestId(request), body.attachmentIds ?? []);
  }

  @Post("support/tickets/:ticketId/reopen")
  @Roles("merchant_staff")
  reopenSupportTicket(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: SupportReopenDto) {
    return this.service.reopenSupportTicket(requireUser(request).id, ticketId, body.reason ?? null, requestId(request));
  }

  @Post("support/tickets/:ticketId/rating")
  @Roles("merchant_staff")
  rateSupportTicket(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: SupportRateDto) {
    return this.service.rateSupportTicket(requireUser(request).id, ticketId, body.rating, body.comment ?? null, requestId(request));
  }

  @Patch("support/tickets/:ticketId/status")
  @Roles("merchant_staff")
  setSupportTicketStatus(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: SupportStatusDto) {
    return this.service.setSupportTicketStatus(requireUser(request).id, ticketId, body.status, requestId(request));
  }

  @Patch("locations/:locationId")
  @Roles("merchant_staff")
  setLocation(@Req() request: AuthenticatedRequest, @Param("locationId", ParseUUIDPipe) locationId: string, @Body() body: LocationActiveDto) {
    return this.service.setLocationActive(requireUser(request).id, locationId, body.active);
  }

  @Patch("locations/:locationId/hours")
  @Roles("merchant_staff")
  setLocationHours(@Req() request: AuthenticatedRequest, @Param("locationId", ParseUUIDPipe) locationId: string, @Body() body: LocationHoursDto) {
    return this.service.setLocationHours(requireUser(request).id, locationId, body.openingHours);
  }

  @Get("orders")
  @Roles("merchant_staff", "admin")
  orders(@Req() request: AuthenticatedRequest, @Query() query: OrderListQuery) {
    return this.service.listOrders(requireUser(request).id, query.status, query.limit ?? 50, query.offset ?? 0, query.cursor);
  }

  @Get("orders/:orderId")
  @Roles("merchant_staff", "admin")
  order(@Req() request: AuthenticatedRequest, @Param("orderId", ParseUUIDPipe) orderId: string) {
    return this.service.orderDetail(requireUser(request).id, orderId);
  }

  @Post("orders/:orderId/:action")
  @Roles("merchant_staff", "admin")
  transition(@Req() request: AuthenticatedRequest, @Param("orderId", ParseUUIDPipe) orderId: string, @Param("action") action: string, @Body() body: RejectOrderDto) {
    const user = requireUser(request);
    if (!["accept", "prepare", "ready", "reject", "collected", "picked_up"].includes(action)) throw new BadRequestException("Unsupported action.");
    return this.service.transition(user.id, orderId, action as "accept" | "prepare" | "ready" | "reject" | "collected" | "picked_up", body.reason, requestId(request), body.pickupCode);
  }

  @Get("menu")
  @Roles("merchant_staff", "admin")
  menu(@Req() request: AuthenticatedRequest) {
    return this.service.menu(requireUser(request).id);
  }

  @Post("categories")
  @Roles("merchant_staff")
  createCategory(@Req() request: AuthenticatedRequest, @Body() body: CategoryDto) {
    return this.service.createCategory(requireUser(request).id, { slug: body.slug, displayName: body.displayName, sortOrder: body.sortOrder ?? 0, parentId: body.parentId, catalogCategoryId: body.catalogCategoryId, description: body.description, imageUrl: body.imageUrl, icon: body.icon, isActive: body.isActive });
  }

  @Patch("categories/:categoryId")
  @Roles("merchant_staff")
  updateCategory(@Req() request: AuthenticatedRequest, @Param("categoryId", ParseUUIDPipe) categoryId: string, @Body() body: CategoryUpdateDto) {
    return this.service.updateCategory(requireUser(request).id, categoryId, { displayName: body.displayName, sortOrder: body.sortOrder, parentId: body.parentId ?? undefined, catalogCategoryId: body.catalogCategoryId, description: body.description, imageUrl: body.imageUrl, icon: body.icon, isActive: body.isActive }, requestId(request));
  }

  @Post("categories/:categoryId/archive")
  @Roles("merchant_staff")
  archiveCategory(@Req() request: AuthenticatedRequest, @Param("categoryId", ParseUUIDPipe) categoryId: string) {
    const user = requireUser(request);
    return this.service.archiveCategory(user.id, categoryId, requestId(request));
  }

  @Get("categories/:categoryId/attributes")
  @Roles("merchant_staff", "admin")
  listCategoryAttributes(@Req() request: AuthenticatedRequest, @Param("categoryId", ParseUUIDPipe) categoryId: string) {
    return this.service.listCategoryAttributes(requireUser(request).id, categoryId);
  }

  @Post("categories/:categoryId/attributes")
  @Roles("merchant_staff")
  createCategoryAttribute(@Req() request: AuthenticatedRequest, @Param("categoryId", ParseUUIDPipe) categoryId: string, @Body() body: CategoryAttributeDto) {
    return this.service.createCategoryAttribute(requireUser(request).id, categoryId, body, requestId(request));
  }

  @Patch("category-attributes/:attributeId")
  @Roles("merchant_staff")
  updateCategoryAttribute(@Req() request: AuthenticatedRequest, @Param("attributeId", ParseUUIDPipe) attributeId: string, @Body() body: CategoryAttributeUpdateDto) {
    return this.service.updateCategoryAttribute(requireUser(request).id, attributeId, body, requestId(request));
  }

  @Delete("category-attributes/:attributeId")
  @Roles("merchant_staff")
  deleteCategoryAttribute(@Req() request: AuthenticatedRequest, @Param("attributeId", ParseUUIDPipe) attributeId: string) {
    return this.service.deleteCategoryAttribute(requireUser(request).id, attributeId, requestId(request));
  }

  @Get("products/:productId/images")
  @Roles("merchant_staff", "admin")
  listProductImages(@Req() request: AuthenticatedRequest, @Param("productId", ParseUUIDPipe) productId: string) {
    return this.service.listProductImages(requireUser(request).id, productId);
  }

  @Post("products/:productId/images")
  @Roles("merchant_staff")
  addProductImage(@Req() request: AuthenticatedRequest, @Param("productId", ParseUUIDPipe) productId: string, @Body() body: ProductImageDto) {
    return this.service.addProductImage(requireUser(request).id, productId, body, requestId(request));
  }

  @Post("products/:productId/images/upload")
  @Roles("merchant_staff")
  uploadProductImage(@Req() request: AuthenticatedRequest, @Param("productId", ParseUUIDPipe) productId: string, @Body() body: ProductImageUploadDto) {
    return this.service.uploadProductImage(requireUser(request).id, productId, body, requestId(request));
  }

  @Patch("product-images/:imageId")
  @Roles("merchant_staff")
  updateProductImage(@Req() request: AuthenticatedRequest, @Param("imageId", ParseUUIDPipe) imageId: string, @Body() body: ProductImageUpdateDto) {
    return this.service.updateProductImage(requireUser(request).id, imageId, body, requestId(request));
  }

  @Delete("product-images/:imageId")
  @Roles("merchant_staff")
  deleteProductImage(@Req() request: AuthenticatedRequest, @Param("imageId", ParseUUIDPipe) imageId: string) {
    return this.service.deleteProductImage(requireUser(request).id, imageId, requestId(request));
  }

  @Post("products")
  @Roles("merchant_staff")
  createProduct(@Req() request: AuthenticatedRequest, @Body() body: CreateProductDto) {
    return this.service.createProduct(requireUser(request).id, body);
  }

  @Patch("products/:productId")
  @Roles("merchant_staff")
  updateProduct(@Req() request: AuthenticatedRequest, @Param("productId", ParseUUIDPipe) productId: string, @Body() body: UpdateProductDto) {
    return this.service.updateProduct(requireUser(request).id, productId, body, requestId(request));
  }

  @Patch("products/:productId/inventory")
  @Roles("merchant_staff")
  inventory(@Req() request: AuthenticatedRequest, @Param("productId", ParseUUIDPipe) productId: string, @Body() body: InventoryDto) {
    return this.service.setInventory(requireUser(request).id, productId, body.quantity);
  }

  @Get("products/:productId/options")
  @Roles("merchant_staff", "admin")
  listOptions(@Req() request: AuthenticatedRequest, @Param("productId", ParseUUIDPipe) productId: string) {
    return this.service.listOptions(requireUser(request).id, productId);
  }

  @Post("products/:productId/options")
  @Roles("merchant_staff")
  createOptionGroup(@Req() request: AuthenticatedRequest, @Param("productId", ParseUUIDPipe) productId: string, @Body() body: ProductOptionGroupDto) {
    return this.service.createOptionGroup(requireUser(request).id, productId, { displayName: body.displayName, description: body.description, selectionType: body.selectionType, isRequired: body.isRequired, minSelections: body.minSelections, maxSelections: body.maxSelections }, requestId(request));
  }

  @Patch("products/option-groups/:groupId")
  @Roles("merchant_staff")
  updateOptionGroup(@Req() request: AuthenticatedRequest, @Param("groupId", ParseUUIDPipe) groupId: string, @Body() body: UpdateProductOptionGroupDto) {
    return this.service.updateOptionGroup(requireUser(request).id, groupId, body, requestId(request));
  }

  @Get("option-templates")
  @Roles("merchant_staff")
  listOptionTemplates(@Req() request: AuthenticatedRequest) {
    return this.service.listOptionTemplates(requireUser(request).id);
  }

  @Post("option-templates")
  @Roles("merchant_staff")
  createOptionTemplate(@Req() request: AuthenticatedRequest, @Body() body: CreateOptionTemplateDto) {
    return this.service.createOptionTemplate(requireUser(request).id, body, requestId(request));
  }

  @Patch("option-templates/:templateId")
  @Roles("merchant_staff")
  updateOptionTemplate(@Req() request: AuthenticatedRequest, @Param("templateId", ParseUUIDPipe) templateId: string, @Body() body: CreateOptionTemplateDto) {
    return this.service.updateOptionTemplate(requireUser(request).id, templateId, body, requestId(request));
  }

  @Post("products/:productId/options/templates/:templateId/apply")
  @Roles("merchant_staff")
  applyOptionTemplate(@Req() request: AuthenticatedRequest, @Param("productId", ParseUUIDPipe) productId: string, @Param("templateId", ParseUUIDPipe) templateId: string) {
    return this.service.applyOptionTemplate(requireUser(request).id, productId, templateId, requestId(request));
  }

  @Post("products/:productId/options/:optionId")
  @Roles("merchant_staff")
  createOption(@Req() request: AuthenticatedRequest, @Param("productId", ParseUUIDPipe) productId: string, @Param("optionId", ParseUUIDPipe) optionId: string, @Body() body: ProductOptionDto) {
    return this.service.createOption(requireUser(request).id, productId, optionId, { displayName: body.displayName, description: body.description, priceDeltaMinor: body.priceDeltaMinor, isAvailable: body.isAvailable, isDefault: body.isDefault, isPaidExtra: body.isPaidExtra }, requestId(request));
  }

  @Patch("products/options/:optionId")
  @Roles("merchant_staff")
  updateOption(@Req() request: AuthenticatedRequest, @Param("optionId", ParseUUIDPipe) optionId: string, @Body() body: UpdateProductOptionDto) {
    return this.service.updateOption(requireUser(request).id, optionId, { displayName: body.displayName, description: body.description, priceDeltaMinor: body.priceDeltaMinor, isAvailable: body.isAvailable, isDefault: body.isDefault, isPaidExtra: body.isPaidExtra }, requestId(request));
  }

  @Delete("products/options/:optionId")
  @Roles("merchant_staff")
  deleteOption(@Req() request: AuthenticatedRequest, @Param("optionId", ParseUUIDPipe) optionId: string) {
    return this.service.deleteOption(requireUser(request).id, optionId, requestId(request));
  }

  @Get("products/:productId/variants")
  @Roles("merchant_staff", "admin")
  listVariants(@Req() request: AuthenticatedRequest, @Param("productId", ParseUUIDPipe) productId: string) {
    return this.service.listVariants(requireUser(request).id, productId);
  }

  @Post("products/:productId/variants")
  @Roles("merchant_staff")
  createVariant(@Req() request: AuthenticatedRequest, @Param("productId", ParseUUIDPipe) productId: string, @Body() body: ProductVariantDto) {
    return this.service.createVariant(requireUser(request).id, productId, { ...body }, requestId(request));
  }

  @Patch("products/variants/:variantId")
  @Roles("merchant_staff")
  updateVariant(@Req() request: AuthenticatedRequest, @Param("variantId", ParseUUIDPipe) variantId: string, @Body() body: UpdateProductVariantDto) {
    return this.service.updateVariant(requireUser(request).id, variantId, { ...body }, requestId(request));
  }

  @Delete("products/variants/:variantId")
  @Roles("merchant_staff")
  deleteVariant(@Req() request: AuthenticatedRequest, @Param("variantId", ParseUUIDPipe) variantId: string) {
    return this.service.deleteVariant(requireUser(request).id, variantId, requestId(request));
  }

  @Post("products/bulk")
  @Roles("merchant_staff")
  bulkImport(@Req() request: AuthenticatedRequest, @Body() body: BulkImportDto) {
    const user = requireUser(request);
    return this.service.bulkImport(user.id, body.items ?? [], requestId(request));
  }

  @Get("products/export")
  @Roles("merchant_staff", "admin")
  export(@Req() request: AuthenticatedRequest) {
    const user = requireUser(request);
    return this.service.exportProducts(user.id);
  }

  @Post("products/bulk-archive")
  @Roles("merchant_staff")
  bulkArchive(@Req() request: AuthenticatedRequest, @Body() body: BulkArchiveDto) {
    const user = requireUser(request);
    return this.service.bulkArchive(user.id, body.ids ?? [], requestId(request));
  }

  @Post("products/:productId/archive")
  @Roles("merchant_staff")
  archiveProduct(@Req() request: AuthenticatedRequest, @Param("productId", ParseUUIDPipe) productId: string) {
    const user = requireUser(request);
    return this.service.archiveProduct(user.id, productId, requestId(request));
  }

  @Post("products/:productId/restore")
  @Roles("merchant_staff")
  restoreProduct(@Req() request: AuthenticatedRequest, @Param("productId", ParseUUIDPipe) productId: string) {
    const user = requireUser(request);
    return this.service.restoreProduct(user.id, productId, requestId(request));
  }

  @Get("settlements")
  @Roles("merchant_staff", "admin")
  settlements(@Req() request: AuthenticatedRequest, @Query() query: PageQuery) {
    return this.service.settlements(requireUser(request).id, query.limit ?? 50, query.offset ?? 0);
  }

  @Get("analytics/sales")
  @Roles("merchant_staff", "admin")
  sales(@Req() request: AuthenticatedRequest, @Query() query: SalesQuery) {
    return this.service.salesSummary(requireUser(request).id, query.days ?? 30);
  }

  @Get("analytics/products")
  @Roles("merchant_staff", "admin")
  productPerformance(@Req() request: AuthenticatedRequest, @Query() query: SalesQuery) {
    return this.service.productPerformance(requireUser(request).id, query.days ?? 30);
  }

  @Get("reviews")
  @Roles("merchant_staff", "admin")
  reviews(@Req() request: AuthenticatedRequest, @Query() query: PageQuery) {
    return this.service.merchantReviews(requireUser(request).id, query.limit ?? 50, query.offset ?? 0);
  }

  @Get("promotions")
  @Roles("merchant_staff", "admin")
  promotions(@Req() request: AuthenticatedRequest) {
    return this.service.merchantPromotions(requireUser(request).id);
  }

  @Post("promotions")
  @Roles("merchant_staff")
  createPromotion(@Req() request: AuthenticatedRequest, @Body() body: CreateMerchantPromotionDto) {
    return this.service.createMerchantPromotion(requireUser(request).id, {
      code: body.code, displayName: body.displayName, kind: body.kind, value: body.value, currency: body.currency,
      minimumOrderMinor: body.minimumOrderMinor ?? 0, maximumDiscountMinor: body.maximumDiscountMinor ?? null,
      usageLimit: body.usageLimit ?? null, perUserLimit: body.perUserLimit ?? 1,
      startsAt: body.startsAt ? new Date(body.startsAt) : null, endsAt: body.endsAt ? new Date(body.endsAt) : null
    }, requestId(request));
  }

  @Patch("promotions/:promotionId")
  @Roles("merchant_staff")
  updatePromotion(@Req() request: AuthenticatedRequest, @Param("promotionId", ParseUUIDPipe) promotionId: string, @Body() body: UpdateMerchantPromotionDto) {
    return this.service.updateMerchantPromotion(requireUser(request).id, promotionId, {
      displayName: body.displayName, isActive: body.isActive, endsAt: body.endsAt,
      usageLimit: body.usageLimit, maximumDiscountMinor: body.maximumDiscountMinor
    }, requestId(request));
  }

  @Get("reports/sales.csv")
  @Roles("merchant_staff", "admin")
  @Header("Content-Type", "text/csv; charset=utf-8")
  @Header("Content-Disposition", "attachment; filename=merchant-sales.csv")
  async salesReport(@Req() request: AuthenticatedRequest, @Query() query: SalesQuery, @Res() reply: FastifyReply) {
    const csv = await this.service.salesCsv(requireUser(request).id, query.days ?? 30);
    reply.header("Content-Type", "text/csv; charset=utf-8");
    reply.header("Content-Disposition", 'attachment; filename="merchant-sales.csv"');
    return reply.send(csv);
  }

  @Get("documents")
  @Roles("merchant_staff", "admin")
  documents(@Req() request: AuthenticatedRequest) {
    return this.service.documents(requireUser(request).id);
  }

  @Post("documents")
  @Roles("merchant_staff")
  addDocument(@Req() request: AuthenticatedRequest, @Body() body: MerchantDocumentDto) {
    return this.service.addDocument(requireUser(request).id, { documentType: body.documentType, storageKey: body.storageKey });
  }
}

/**
 * Public, cacheable product photo route. Uploaded images are stored optimized,
 * so this serves the single canonical copy used by storefronts and apps.
 */
@ApiTags("catalog")
@Controller("v1/products/images")
export class ProductImagesController {
  constructor(private readonly service: MerchantService) {}

  @Get(":imageId")
  @UseGuards(RateLimitGuard)
  @RateLimit({ points: 600, durationSeconds: 60 })
  async image(@Param("imageId", ParseUUIDPipe) imageId: string, @Res({ passthrough: true }) response: FastifyReply) {
    const file = await this.service.productImageFile(imageId);
    response.header("Content-Type", file.contentType);
    response.header("Cache-Control", "public, max-age=86400, immutable");
    return new StreamableFile(file.buffer);
  }
}

@ApiTags("merchant")
@Controller("v1/merchant/profile-images")
export class MerchantProfileImagesController {
  constructor(private readonly service: MerchantService) {}

  @Get(":merchantId/:kind")
  @UseGuards(RateLimitGuard)
  @RateLimit({ points: 600, durationSeconds: 60 })
  async image(
    @Param("merchantId", ParseUUIDPipe) merchantId: string,
    @Param("kind") kind: string,
    @Res({ passthrough: true }) response: FastifyReply,
    @Query("v") version?: string
  ) {
    const file = await this.service.profileImageFile(merchantId, kind);
    response.header("Content-Type", file.contentType);
    // Versioned URLs (?v=...) are safe to cache longer; unversioned URLs revalidate quickly.
    response.header("Cache-Control", version ? "public, max-age=86400" : "public, max-age=60, must-revalidate");
    return new StreamableFile(file.buffer);
  }
}


import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsOptional, IsString, IsUrl, IsUUID, Length, Max, Min } from "class-validator";
import { BUSINESS_KINDS } from "@delivery-app/domain";
import { RateLimit, RateLimitGuard } from "../../common/rate-limit.guard.js";
import { requireUser, requestId } from "../../common/auth-context.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { RolesGuard } from "../auth/roles.guard.js";
import { BusinessNetworkService } from "./business-network.service.js";

class BusinessDirectoryQuery {
  @IsOptional() @IsString() @Length(1, 100) q?: string;
  @IsOptional() @IsIn([...BUSINESS_KINDS]) businessKind?: string;
  @IsOptional() @IsIn(["supplier", "buyer", "both"]) tradeRole?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}

class UpdateBusinessProfileDto {
  @IsIn([...BUSINESS_KINDS]) businessKind!: string;
  @IsOptional() @IsString() @Length(0, 2000) publicDescription?: string | null;
  @IsOptional() @IsUrl({ protocols: ["http", "https"], require_protocol: true }) @Length(1, 300) websiteUrl?: string | null;
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(20) @IsString({ each: true }) @Length(1, 48, { each: true }) tags?: string[];
  @IsBoolean() isDiscoverable!: boolean;
}

class LinkMerchantDto {
  @IsUUID() merchantId!: string;
  @IsIn(["supplier", "buyer", "both"]) tradeRole!: "supplier" | "buyer" | "both";
  @IsOptional() @IsBoolean() isPublic?: boolean;
}

class OpportunityQuery {
  @IsOptional() @IsUUID() accountId?: string;
  @IsOptional() @IsIn(["supply_request", "supply_offer", "partnership", "distribution", "service"]) type?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}

class CreateOpportunityDto {
  @IsIn(["supply_request", "supply_offer", "partnership", "distribution", "service"]) type!: string;
  @IsString() @Length(3, 160) title!: string;
  @IsString() @Length(1, 4000) description!: string;
  @IsOptional() @IsArray() @ArrayUnique() @ArrayMaxSize(20) @IsString({ each: true }) @Length(1, 48, { each: true }) tags?: string[];
  @IsOptional() @IsString() @Length(0, 120) locationLabel?: string;
  @IsOptional() @IsIn(["public", "connections"]) visibility?: "public" | "connections";
  @IsOptional() @IsDateString() expiresAt?: string;
}

class UpdateOpportunityDto {
  @IsIn(["open", "closed", "archived"]) status!: "open" | "closed" | "archived";
}

class MessageDto {
  @IsString() @Length(1, 4000) body!: string;
}

class MessageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}

@ApiTags("business network")
@ApiBearerAuth()
@UseGuards(SessionGuard, RolesGuard, RateLimitGuard)
@Controller("v1/business")
export class BusinessNetworkController {
  constructor(private readonly service: BusinessNetworkService) {}

  @Get("directory")
  @RateLimit({ points: 120, durationSeconds: 60, keyPrefix: "business-directory" })
  directory(@Query() query: BusinessDirectoryQuery) {
    return this.service.directory({
      q: query.q, businessKind: query.businessKind, tradeRole: query.tradeRole,
      limit: query.limit ?? 20, offset: query.offset ?? 0
    });
  }

  @Get("accounts/:accountId/profile")
  @RateLimit({ points: 60, durationSeconds: 60, keyPrefix: "business-profile" })
  profile(@Req() request: AuthenticatedRequest, @Param("accountId", ParseUUIDPipe) accountId: string) {
    return this.service.profile(requireUser(request).id, accountId);
  }

  @Patch("accounts/:accountId/profile")
  @RateLimit({ points: 20, durationSeconds: 60, keyPrefix: "business-profile-update" })
  updateProfile(@Req() request: AuthenticatedRequest, @Param("accountId", ParseUUIDPipe) accountId: string, @Body() body: UpdateBusinessProfileDto) {
    return this.service.updateProfile(requireUser(request).id, accountId, {
      businessKind: body.businessKind, publicDescription: body.publicDescription ?? null,
      websiteUrl: body.websiteUrl ?? null, tags: body.tags ?? [], isDiscoverable: body.isDiscoverable
    }, requestId(request));
  }

  @Post("accounts/:accountId/merchants")
  @RateLimit({ points: 10, durationSeconds: 60, keyPrefix: "business-merchant-link" })
  linkMerchant(@Req() request: AuthenticatedRequest, @Param("accountId", ParseUUIDPipe) accountId: string, @Body() body: LinkMerchantDto) {
    return this.service.linkMerchant(requireUser(request).id, accountId, {
      merchantId: body.merchantId, tradeRole: body.tradeRole, isPublic: body.isPublic ?? true
    }, requestId(request));
  }

  @Get("opportunities")
  @RateLimit({ points: 120, durationSeconds: 60, keyPrefix: "business-opportunities" })
  opportunities(@Req() request: AuthenticatedRequest, @Query() query: OpportunityQuery) {
    return this.service.opportunities(requireUser(request).id, {
      accountId: query.accountId, type: query.type, limit: query.limit ?? 20, offset: query.offset ?? 0
    });
  }

  @Post("accounts/:accountId/opportunities")
  @RateLimit({ points: 10, durationSeconds: 60, keyPrefix: "business-opportunity-create" })
  createOpportunity(@Req() request: AuthenticatedRequest, @Param("accountId", ParseUUIDPipe) accountId: string, @Body() body: CreateOpportunityDto) {
    return this.service.createOpportunity(requireUser(request).id, accountId, {
      type: body.type, title: body.title, description: body.description, tags: body.tags ?? [],
      locationLabel: body.locationLabel ?? null, visibility: body.visibility ?? "public",
      expiresAt: body.expiresAt ? new Date(body.expiresAt) : null
    }, requestId(request));
  }

  @Patch("accounts/:accountId/opportunities/:opportunityId")
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "business-opportunity-update" })
  updateOpportunity(@Req() request: AuthenticatedRequest, @Param("accountId", ParseUUIDPipe) accountId: string, @Param("opportunityId", ParseUUIDPipe) opportunityId: string, @Body() body: UpdateOpportunityDto) {
    return this.service.updateOpportunity(requireUser(request).id, accountId, opportunityId, body, requestId(request));
  }

  @Get("accounts/:accountId/relationships/:relationshipId/messages")
  @RateLimit({ points: 120, durationSeconds: 60, keyPrefix: "business-messages-read" })
  messages(@Req() request: AuthenticatedRequest, @Param("accountId", ParseUUIDPipe) accountId: string, @Param("relationshipId", ParseUUIDPipe) relationshipId: string, @Query() query: MessageQuery) {
    return this.service.messages(requireUser(request).id, accountId, relationshipId, query.limit ?? 50, query.offset ?? 0);
  }

  @Post("accounts/:accountId/relationships/:relationshipId/messages")
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "business-messages-send" })
  sendMessage(@Req() request: AuthenticatedRequest, @Param("accountId", ParseUUIDPipe) accountId: string, @Param("relationshipId", ParseUUIDPipe) relationshipId: string, @Body() body: MessageDto) {
    return this.service.sendMessage(requireUser(request).id, accountId, relationshipId, body.body, requestId(request));
  }
}

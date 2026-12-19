import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsBoolean, IsIn, IsInt, IsOptional, Max, Min } from "class-validator";
import { requireUser } from "../../common/auth-context.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { RateLimit, RateLimitGuard } from "../../common/rate-limit.guard.js";
import { NotificationsService } from "./notifications.service.js";

class PaginationQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
  @IsOptional() @IsIn(["order", "social", "message", "community", "offers"]) category?: string;
}

class PreferencesDto {
  @IsOptional() @IsBoolean() pushEnabled?: boolean;
  @IsOptional() @IsBoolean() smsEnabled?: boolean;
  @IsOptional() @IsBoolean() emailEnabled?: boolean;
  @IsOptional() @IsBoolean() orderUpdates?: boolean;
  @IsOptional() @IsBoolean() promotions?: boolean;
  @IsOptional() @IsBoolean() offerPushEnabled?: boolean;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(5) offerPushDailyCap?: number;
  @IsOptional() @IsBoolean() securityAlerts?: boolean;
}

@ApiTags("notifications")
@ApiBearerAuth()
@UseGuards(SessionGuard)
@Controller("v1/notifications")
export class NotificationsController {
  constructor(private readonly service: NotificationsService) {}

  @Get()
  @UseGuards(RateLimitGuard)
  @RateLimit({ points: 120, durationSeconds: 60, keyPrefix: "notification-list" })
  list(@Req() request: AuthenticatedRequest, @Query() query: PaginationQuery) {
    return this.service.list(requireUser(request).id, query.limit ?? 20, query.offset ?? 0, query.category);
  }

  @Post(":notificationId/read")
  @HttpCode(HttpStatus.NO_CONTENT)
  async markRead(@Req() request: AuthenticatedRequest, @Param("notificationId", ParseUUIDPipe) notificationId: string): Promise<void> {
    await this.service.markRead(requireUser(request).id, notificationId);
  }

  @Post("read-all")
  @HttpCode(HttpStatus.NO_CONTENT)
  async markAllRead(@Req() request: AuthenticatedRequest): Promise<void> {
    await this.service.markAllRead(requireUser(request).id);
  }

  @Post("offers/:offerId/read")
  @UseGuards(RateLimitGuard)
  @RateLimit({ points: 60, durationSeconds: 60, keyPrefix: "notification-offer-read" })
  @HttpCode(HttpStatus.NO_CONTENT)
  async markOfferRead(@Req() request: AuthenticatedRequest, @Param("offerId") offerId: string): Promise<void> {
    await this.service.markOfferRead(requireUser(request).id, offerId);
  }

  @Post("offers/:offerId/dismiss")
  @UseGuards(RateLimitGuard)
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "notification-offer-dismiss" })
  @HttpCode(HttpStatus.NO_CONTENT)
  async dismissOffer(@Req() request: AuthenticatedRequest, @Param("offerId") offerId: string): Promise<void> {
    await this.service.markOfferRead(requireUser(request).id, offerId, true);
  }

  @Get("preferences")
  getPreferences(@Req() request: AuthenticatedRequest) {
    return this.service.getPreferences(requireUser(request).id);
  }

  @Patch("preferences")
  updatePreferences(@Req() request: AuthenticatedRequest, @Body() body: PreferencesDto) {
    return this.service.updatePreferences(requireUser(request).id, body);
  }
}

@ApiTags("realtime")
@ApiBearerAuth()
@UseGuards(SessionGuard)
@Controller("v1/realtime")
export class RealtimeSnapshotController {
  constructor(private readonly service: NotificationsService) {}

  @Get("snapshot")
  snapshot(@Req() request: AuthenticatedRequest) {
    const user = requireUser(request);
    return this.service.realtimeSnapshot(user.id, user.roles);
  }
}

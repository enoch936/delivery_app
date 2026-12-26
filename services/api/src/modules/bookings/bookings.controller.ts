import { Body, Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsDateString, IsInt, IsOptional, IsString, Length, Max, Min } from "class-validator";
import { requireUser, requestId } from "../../common/auth-context.js";
import { RateLimit, RateLimitGuard } from "../../common/rate-limit.guard.js";
import { RolesGuard } from "../auth/roles.guard.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { BookingsService } from "./bookings.service.js";

class CreateBookingDto {
  @IsString() @Length(1, 120) merchantId!: string;
  @IsDateString() checkInDate!: string;
  @IsOptional() @IsDateString() checkOutDate?: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(50) guestCount: number = 1;
  @IsOptional() @IsString() @Length(0, 120) roomType?: string;
  @IsOptional() @IsString() @Length(0, 1000) specialRequests?: string;
}
class ListQuery { @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number; @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number; }

@ApiTags("bookings")
@ApiBearerAuth()
@UseGuards(SessionGuard, RolesGuard, RateLimitGuard)
@Controller("v1/bookings")
export class BookingsController {
  constructor(private readonly bookings: BookingsService) {}
  @Post()
  @RateLimit({ points: 20, durationSeconds: 60, keyPrefix: "booking-create" })
  create(@Req() request: AuthenticatedRequest, @Body() body: CreateBookingDto) {
    return this.bookings.create(requireUser(request).id, body, requestId(request));
  }
  @Get("mine")
  mine(@Req() request: AuthenticatedRequest, @Query() query: ListQuery) {
    return this.bookings.listMine(requireUser(request).id, query.limit ?? 30, query.offset ?? 0);
  }
  @Get("merchant/:merchantId")
  forMerchant(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) merchantId: string, @Query() query: ListQuery) {
    return this.bookings.listForMerchant(requireUser(request).id, merchantId, query.limit ?? 30, query.offset ?? 0);
  }
  @Patch(":bookingId/cancel")
  cancel(@Req() request: AuthenticatedRequest, @Param("bookingId", ParseUUIDPipe) bookingId: string) {
    return this.bookings.cancel(requireUser(request).id, bookingId, requestId(request));
  }
  @Patch(":bookingId/confirm")
  confirm(@Req() request: AuthenticatedRequest, @Param("bookingId", ParseUUIDPipe) bookingId: string) {
    return this.bookings.confirm(requireUser(request).id, bookingId, requestId(request));
  }
  @Get("admin")
  adminList(@Req() request: AuthenticatedRequest, @Query() query: ListQuery) {
    const user = requireUser(request);
    const role = (user as any).role;
    if (role !== "admin" && role !== "support" && role !== "ops") throw new ForbiddenException("Admin access required.");
    return this.bookings.listForAdmin(query.limit ?? 50, query.offset ?? 0);
  }
}

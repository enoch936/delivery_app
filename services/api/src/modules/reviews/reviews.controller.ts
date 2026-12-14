import { BadRequestException, Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from "class-validator";
import { requireUser } from "../../common/auth-context.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { RateLimit, RateLimitGuard } from "../../common/rate-limit.guard.js";
import { ReviewsService } from "./reviews.service.js";
import type { ReviewSubjectType } from "./reviews.types.js";

class CreateReviewDto {
  @IsUUID() orderId!: string;
  @IsOptional() @IsIn(["customer", "merchant", "courier"]) subjectType?: ReviewSubjectType;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5) rating?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5) merchantRating?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5) courierRating?: number;
  @IsOptional() @IsString() @Length(0, 2000) comment?: string;
}

class PageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}

@ApiTags("reviews")
@Controller("v1/reviews")
export class ReviewsController {
  constructor(private readonly service: ReviewsService) {}

  @Post()
  @ApiBearerAuth()
  @UseGuards(SessionGuard)
  create(@Req() request: AuthenticatedRequest, @Body() body: CreateReviewDto) {
    const userId = requireUser(request).id;
    if (body.subjectType && body.rating !== undefined) {
      return this.service.create(userId, {
        orderId: body.orderId,
        subjectType: body.subjectType,
        rating: body.rating,
        comment: body.comment ?? null
      });
    }
    if (body.merchantRating !== undefined) {
      return this.service.create(userId, {
        orderId: body.orderId,
        merchantRating: body.merchantRating,
        courierRating: body.courierRating ?? null,
        comment: body.comment ?? null
      });
    }
    throw new BadRequestException("Provide subjectType and rating, or a merchantRating.");
  }

  @Get("me")
  @ApiBearerAuth()
  @UseGuards(SessionGuard)
  mine(@Req() request: AuthenticatedRequest) {
    return this.service.mine(requireUser(request).id);
  }

  @Get("pending")
  @ApiBearerAuth()
  @UseGuards(SessionGuard)
  pending(@Req() request: AuthenticatedRequest) {
    return this.service.pending(requireUser(request).id);
  }

  @Get("order/:orderId")
  @ApiBearerAuth()
  @UseGuards(SessionGuard)
  forOrder(@Req() request: AuthenticatedRequest, @Param("orderId", ParseUUIDPipe) orderId: string) {
    return this.service.forOrder(requireUser(request).id, orderId);
  }

  @Get("merchant/:merchantId")
  @UseGuards(RateLimitGuard)
  @RateLimit({ points: 60, durationSeconds: 60 })
  forMerchant(@Param("merchantId", ParseUUIDPipe) merchantId: string, @Query() query: PageQuery) {
    return this.service.forMerchant(merchantId, query.limit ?? 20, query.offset ?? 0);
  }

  @Get("user/:userId")
  forUser(@Param("userId", ParseUUIDPipe) userId: string, @Query() query: PageQuery) {
    return this.service.forUser(userId, query.limit ?? 20, query.offset ?? 0);
  }

  @Delete(":reviewId")
  @ApiBearerAuth()
  @UseGuards(SessionGuard)
  remove(@Req() request: AuthenticatedRequest, @Param("reviewId", ParseUUIDPipe) reviewId: string) {
    return this.service.remove(requireUser(request).id, reviewId);
  }
}

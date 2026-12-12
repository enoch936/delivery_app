import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsString, Length, Max, Min } from "class-validator";
import { RateLimit, RateLimitGuard } from "../../common/rate-limit.guard.js";
import { requireUser, requestId } from "../../common/auth-context.js";
import { Roles } from "../auth/roles.decorator.js";
import { RolesGuard } from "../auth/roles.guard.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { SocialService } from "./social.service.js";

class UpsertSocialProfileDto {
  @IsOptional() @IsString() handle?: string | null;
  @IsOptional() @IsString() bio?: string | null;
  @IsOptional() @IsString() avatarUrl?: string | null;
  @IsOptional() @IsIn(["public", "private"]) visibility?: "public" | "private";
}

class CreatePostDto {
  @IsString() @Length(1, 2000) body!: string;
}

class ReportPostDto {
  @IsIn(["spam", "harassment", "hate", "misinformation", "unsafe", "other"]) reason!: string;
  @IsOptional() @IsString() @Length(0, 500) details?: string;
}

class ModerateReportDto {
  @IsIn(["hide_post", "dismiss"]) decision!: "hide_post" | "dismiss";
  @IsOptional() @IsString() @Length(0, 500) note?: string;
}

class PageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
  @IsOptional() @IsIn(["open", "resolved", "dismissed"]) status?: "open" | "resolved" | "dismissed";
}

@ApiTags("social")
@ApiBearerAuth()
@UseGuards(SessionGuard, RolesGuard, RateLimitGuard)
@Controller("v1/social")
export class SocialController {
  constructor(private readonly social: SocialService) {}

  @Get("profile/me")
  me(@Req() request: AuthenticatedRequest) {
    return this.social.getProfile(requireUser(request).id);
  }

  @Post("profile")
  upsert(@Req() request: AuthenticatedRequest, @Body() body: UpsertSocialProfileDto) {
    return this.social.upsertProfile(requireUser(request).id, body);
  }

  @Post("follow/:userId")
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "social-follow" })
  follow(@Req() request: AuthenticatedRequest, @Param("userId", ParseUUIDPipe) userId: string) {
    return this.social.follow(requireUser(request).id, userId);
  }

  @Delete("follow/:userId")
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "social-unfollow" })
  unfollow(@Req() request: AuthenticatedRequest, @Param("userId", ParseUUIDPipe) userId: string) {
    return this.social.unfollow(requireUser(request).id, userId);
  }

  @Post("posts")
  @RateLimit({ points: 10, durationSeconds: 60, keyPrefix: "social-post" })
  createPost(@Req() request: AuthenticatedRequest, @Body() body: CreatePostDto) {
    return this.social.createPost(requireUser(request).id, body.body);
  }

  @Get("feed")
  feed(@Req() request: AuthenticatedRequest, @Query() query: PageQuery) {
    return this.social.feed(requireUser(request).id, query.limit ?? 20, query.offset ?? 0);
  }

  @Post("blocks/:userId")
  @RateLimit({ points: 20, durationSeconds: 60, keyPrefix: "social-block" })
  block(@Req() request: AuthenticatedRequest, @Param("userId", ParseUUIDPipe) userId: string) {
    return this.social.block(requireUser(request).id, userId);
  }

  @Delete("blocks/:userId")
  @RateLimit({ points: 20, durationSeconds: 60, keyPrefix: "social-unblock" })
  unblock(@Req() request: AuthenticatedRequest, @Param("userId", ParseUUIDPipe) userId: string) {
    return this.social.unblock(requireUser(request).id, userId);
  }

  @Post("posts/:postId/report")
  @RateLimit({ points: 5, durationSeconds: 3600, keyPrefix: "social-report" })
  reportPost(@Req() request: AuthenticatedRequest, @Param("postId", ParseUUIDPipe) postId: string, @Body() body: ReportPostDto) {
    return this.social.reportPost(requireUser(request).id, postId, body.reason, body.details);
  }

  @Get("admin/reports")
  @Roles("admin")
  listReports(@Query() query: PageQuery) {
    return this.social.listReports(query.limit ?? 20, query.offset ?? 0, query.status ?? "open");
  }

  @Patch("admin/reports/:reportId")
  @Roles("admin")
  @RateLimit({ points: 60, durationSeconds: 60, keyPrefix: "social-moderate" })
  moderateReport(@Req() request: AuthenticatedRequest, @Param("reportId", ParseUUIDPipe) reportId: string, @Body() body: ModerateReportDto) {
    return this.social.moderateReport(requireUser(request).id, reportId, body.decision, body.note, requestId(request));
  }
}

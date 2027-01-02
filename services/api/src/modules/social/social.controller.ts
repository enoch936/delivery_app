import { createHash } from "node:crypto";
import { Body, Controller, Delete, Get, Header, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res, StreamableFile, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, Min } from "class-validator";
import type { FastifyReply } from "fastify";
import { RateLimit, RateLimitGuard } from "../../common/rate-limit.guard.js";
import { requireUser, requestId } from "../../common/auth-context.js";
import { Roles } from "../auth/roles.decorator.js";
import { RolesGuard } from "../auth/roles.guard.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { SocialMediaService } from "./social-media.service.js";
import { SocialService } from "./social.service.js";

class UpsertProfileDto {
  @IsOptional() @IsString() @Length(0, 30) handle?: string | null;
  @IsOptional() @IsString() @Length(0, 500) bio?: string | null;
  @IsOptional() @IsString() @Length(0, 2048) avatarUrl?: string | null;
  @IsOptional() @IsIn(["public", "private"]) visibility?: "public" | "private";
}
class EntityProfileDto extends UpsertProfileDto {
  @IsOptional() @IsUUID() merchantId?: string | null;
  @IsOptional() @IsUUID() businessAccountId?: string | null;
}
class CreatePostDto {
  @IsOptional() @IsString() @Length(0, 2000) body?: string | null;
  @IsOptional() @IsIn(["public", "followers", "private"]) visibility?: "public" | "followers" | "private";
  @IsOptional() @IsUUID() productId?: string | null;
  @IsOptional() @IsUUID() promotionId?: string | null;
  @IsOptional() @IsUUID() communityId?: string | null;
  @IsOptional() @IsUUID() repostOfPostId?: string | null;
  @IsOptional() @IsArray() @ArrayMaxSize(5) @IsUUID(undefined, { each: true }) mediaUploadIds?: string[];
}
class EditPostDto {
  @IsOptional() @IsString() @Length(0, 2000) body?: string | null;
  @IsOptional() @IsIn(["public", "followers", "private"]) visibility?: "public" | "followers" | "private";
}
class ReportPostDto {
  @IsIn(["spam", "harassment", "hate", "misinformation", "unsafe", "other"]) reason!: string;
  @IsOptional() @IsString() @Length(0, 500) details?: string;
}
export class ModerateReportDto {
  @IsOptional() @IsIn(["hide_post", "dismiss", "dismissed", "resolve", "resolved", "hide_message", "remove_member"]) decision?: "hide_post" | "dismiss" | "dismissed" | "resolve" | "resolved" | "hide_message" | "remove_member";
  @IsOptional() @IsString() @Length(0, 500) note?: string;
  @IsOptional() @IsIn(["post", "community"]) reportType?: "post" | "community";
}
class FollowDecisionDto { @IsIn(["accept", "decline"]) decision!: "accept" | "decline"; }
export class PageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(50) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
  @IsOptional() @IsString() @Length(1, 512) cursor?: string;
  @IsOptional() @IsIn(["open", "resolved", "dismissed"]) status?: "open" | "resolved" | "dismissed";
  @IsOptional() @IsBoolean() mine?: boolean;
  @IsOptional() @IsString() @Length(1, 120) q?: string;
}
export class DiscoverQuery extends PageQuery {
  @IsOptional() @IsString() @Length(0, 120) declare q?: string;
  @IsOptional() @IsString() @Length(1, 120) @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  catalog?: string;
}
export class CommunityListQuery extends PageQuery {
  @IsOptional() @IsString() @Length(1, 120) @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  catalog?: string;
}
class CommentDto {
  @IsOptional() @IsString() @Length(0, 2000) body?: string | null;
  @IsOptional() @IsUUID() parentCommentId?: string | null;
  @IsOptional() @IsArray() @ArrayMaxSize(1) @IsUUID(undefined, { each: true }) mediaUploadIds?: string[];
}
class CommentEditDto { @IsString() @Length(1, 2000) body!: string; }
class CommentReactionDto { @IsOptional() @IsIn(["like","love","care","celebrate"]) reaction?: "like" | "love" | "care" | "celebrate"; }
class ShareDto {
  @IsOptional() @IsString() @Length(0, 500) caption?: string;
  @IsOptional() @IsIn(["in_app","copy_link","external"]) channel?: "in_app" | "copy_link" | "external";
}
export class CommunityDto {
  @IsString() @Length(2, 80) name!: string;
  @IsOptional() @IsString() @Matches(/^[a-z0-9][a-z0-9-]{2,59}$/) slug?: string;
  @IsString() @Length(1, 1200) description!: string;
  @IsIn(["public", "private"]) visibility!: "public" | "private";
  @IsOptional() @IsIn(["group", "channel"]) communityType?: "group" | "channel";
  @IsOptional() @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) catalog?: string;
  @IsOptional() @IsString() @Length(0, 2000) rules?: string;
  @IsOptional() @IsBoolean() joinRequiresApproval?: boolean;
  @IsOptional() @IsString() @Length(1, 2048) avatarUrl?: string;
  @IsOptional() @IsString() @Length(1, 2048) coverUrl?: string;
  @IsOptional() @IsUUID() merchantId?: string | null;
  @IsOptional() @IsUUID() businessAccountId?: string | null;
}
class UpdateCommunityDto {
  @IsOptional() @IsString() @Length(2, 80) name?: string;
  @IsOptional() @IsString() @Length(1, 1200) description?: string;
  @IsOptional() @IsIn(["public", "private"]) visibility?: "public" | "private";
  @IsOptional() @IsIn(["group", "channel"]) communityType?: "group" | "channel";
  @IsOptional() @IsString() @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/) catalog?: string;
  @IsOptional() @IsString() @Length(0, 2000) rules?: string;
  @IsOptional() @IsBoolean() joinRequiresApproval?: boolean;
  @IsOptional() @IsString() @Length(1, 2048) avatarUrl?: string | null;
  @IsOptional() @IsString() @Length(1, 2048) coverUrl?: string | null;
}
class TransferCommunityDto { @IsUUID() targetUserId!: string; }
class MessageStartDto {
  @IsOptional() @IsUUID() userId?: string | null;
  @IsOptional() @IsUUID() merchantId?: string | null;
  @IsOptional() @IsUUID() businessAccountId?: string | null;
  @IsString() @Length(1, 4000) body!: string;
}
class MessageDto { @IsString() @Length(1, 4000) body!: string; }
class UploadStartDto {
  @IsString() @Length(1, 255) fileName!: string;
  @IsString() @Length(3, 80) contentType!: string;
  @Type(() => Number) @IsInt() @Min(1) sizeBytes!: number;
  @IsString() @Length(64, 64) checksumSha256!: string;
}
class UploadChunkDto {
  @IsString() @Length(4, 700000) dataBase64!: string;
  @IsString() @Length(64, 64) checksumSha256!: string;
}

@ApiTags("social")
@ApiBearerAuth()
@UseGuards(SessionGuard, RolesGuard, RateLimitGuard)
@Controller("v1/social")
export class SocialController {
  constructor(private readonly social: SocialService, private readonly media: SocialMediaService) {}

  @Get("profile/me")
  me(@Req() request: AuthenticatedRequest) {
    const userId = requireUser(request).id;
    return this.social.profileOverview(userId,userId);
  }

  @Get("profiles/:userId")
  profile(@Req() request: AuthenticatedRequest, @Param("userId", ParseUUIDPipe) userId: string) {
    return this.social.profileOverview(requireUser(request).id,userId);
  }

  @Get("profiles/:userId/posts")
  profilePosts(@Req() request: AuthenticatedRequest, @Param("userId", ParseUUIDPipe) userId: string, @Query() query: PageQuery) {
    return this.social.userProfileFeed(requireUser(request).id,userId,query.limit ?? 20,query.offset ?? 0,query.cursor);
  }

  @Get("profiles/:userId/followers")
  followers(@Req() request: AuthenticatedRequest, @Param("userId", ParseUUIDPipe) userId: string, @Query() query: PageQuery) {
    return this.social.connectionList(requireUser(request).id,"user",userId,"followers",query.limit ?? 30,query.cursor);
  }

  @Get("profiles/:userId/following")
  following(@Req() request: AuthenticatedRequest, @Param("userId", ParseUUIDPipe) userId: string, @Query() query: PageQuery) {
    return this.social.connectionList(requireUser(request).id,"user",userId,"following",query.limit ?? 30,query.cursor);
  }

  @Post("profile")
  profileUpdate(@Req() request: AuthenticatedRequest, @Body() body: UpsertProfileDto) {
    return this.social.upsertProfile(requireUser(request).id,body);
  }

  @Get("actors/me")
  actors(@Req() request: AuthenticatedRequest) { return this.social.managedActors(requireUser(request).id); }

  @Get("discover")
  @Header("Cache-Control", "private, max-age=15, stale-while-revalidate=60")
  discover(@Req() request: AuthenticatedRequest, @Query() query: DiscoverQuery) {
    return this.social.discover(requireUser(request).id,query.q,query.limit ?? 15,query.offset ?? 0,query.catalog);
  }

  @Post("follow/:userId")
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "social-follow" })
  follow(@Req() request: AuthenticatedRequest, @Param("userId", ParseUUIDPipe) userId: string) {
    return this.social.follow(requireUser(request).id,userId);
  }

  @Delete("follow/:userId")
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "social-follow" })
  unfollowUser(@Req() request: AuthenticatedRequest, @Param("userId", ParseUUIDPipe) userId: string) {
    return this.social.unfollow(requireUser(request).id,{ userId });
  }

  @Get("follow-requests")
  followRequests(@Req() request: AuthenticatedRequest, @Query() query: PageQuery) {
    return this.social.followRequests(requireUser(request).id,query.limit ?? 20,query.offset ?? 0);
  }

  @Post("follow-requests/:userId/respond")
  respondFollow(@Req() request: AuthenticatedRequest, @Param("userId", ParseUUIDPipe) userId: string, @Body() body: FollowDecisionDto) {
    return this.social.respondFollow(requireUser(request).id,userId,body.decision,requestId(request));
  }

  @Get("merchants/:merchantId/profile")
  merchantProfile(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) id: string) {
    return this.social.merchantProfileOverview(requireUser(request).id,id);
  }

  @Get("merchants/:merchantId/followers")
  merchantFollowers(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    return this.social.connectionList(requireUser(request).id,"merchant",id,"followers",query.limit ?? 30,query.cursor);
  }

  @Get("merchants/:merchantId/studio/profile")
  merchantStudioProfile(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) id: string) {
    return this.social.merchantProfile(requireUser(request).id,id,true);
  }

  @Post("merchants/:merchantId/profile")
  updateMerchantProfile(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) id: string, @Body() body: UpsertProfileDto) {
    return this.social.upsertEntityProfile(requireUser(request).id,{ ...body,merchantId:id });
  }

  @Post("merchants/:merchantId/follow")
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "social-follow" })
  followMerchant(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) id: string) {
    return this.social.followEntity(requireUser(request).id,{ merchantId:id });
  }

  @Delete("merchants/:merchantId/follow")
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "social-follow" })
  unfollowMerchant(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) id: string) {
    return this.social.unfollow(requireUser(request).id,{ merchantId:id });
  }

  @Get("merchants/:merchantId/follow-requests")
  merchantFollowRequests(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    return this.social.entityFollowRequests(requireUser(request).id,"merchant",id,query.limit ?? 20,query.offset ?? 0);
  }

  @Post("merchants/:merchantId/follow-requests/:userId/respond")
  merchantFollowResponse(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) id: string, @Param("userId", ParseUUIDPipe) userId: string, @Body() body: FollowDecisionDto) {
    return this.social.respondEntityFollow(requireUser(request).id,"merchant",id,userId,body.decision,requestId(request));
  }

  @Get("businesses/:businessAccountId/profile")
  businessProfile(@Req() request: AuthenticatedRequest, @Param("businessAccountId", ParseUUIDPipe) id: string) {
    return this.social.businessProfileOverview(requireUser(request).id,id);
  }

  @Get("businesses/:businessAccountId/followers")
  businessFollowers(@Req() request: AuthenticatedRequest, @Param("businessAccountId", ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    return this.social.connectionList(requireUser(request).id,"business",id,"followers",query.limit ?? 30,query.cursor);
  }

  @Get("businesses/:businessAccountId/studio/profile")
  businessStudioProfile(@Req() request: AuthenticatedRequest, @Param("businessAccountId", ParseUUIDPipe) id: string) {
    return this.social.businessProfile(requireUser(request).id,id,true);
  }

  @Post("businesses/:businessAccountId/profile")
  updateBusinessProfile(@Req() request: AuthenticatedRequest, @Param("businessAccountId", ParseUUIDPipe) id: string, @Body() body: UpsertProfileDto) {
    return this.social.upsertEntityProfile(requireUser(request).id,{ ...body,businessAccountId:id });
  }

  @Post("businesses/:businessAccountId/follow")
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "social-follow" })
  followBusiness(@Req() request: AuthenticatedRequest, @Param("businessAccountId", ParseUUIDPipe) id: string) {
    return this.social.followEntity(requireUser(request).id,{ businessAccountId:id });
  }

  @Delete("businesses/:businessAccountId/follow")
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "social-follow" })
  unfollowBusiness(@Req() request: AuthenticatedRequest, @Param("businessAccountId", ParseUUIDPipe) id: string) {
    return this.social.unfollow(requireUser(request).id,{ businessAccountId:id });
  }

  @Get("businesses/:businessAccountId/follow-requests")
  businessFollowRequests(@Req() request: AuthenticatedRequest, @Param("businessAccountId", ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    return this.social.entityFollowRequests(requireUser(request).id,"business",id,query.limit ?? 20,query.offset ?? 0);
  }

  @Post("businesses/:businessAccountId/follow-requests/:userId/respond")
  businessFollowResponse(@Req() request: AuthenticatedRequest, @Param("businessAccountId", ParseUUIDPipe) id: string, @Param("userId", ParseUUIDPipe) userId: string, @Body() body: FollowDecisionDto) {
    return this.social.respondEntityFollow(requireUser(request).id,"business",id,userId,body.decision,requestId(request));
  }

  @Post("posts")
  @RateLimit({ points: 10, durationSeconds: 60, keyPrefix: "social-post" })
  createPost(@Req() request: AuthenticatedRequest, @Body() body: CreatePostDto) {
    return this.social.createPost(requireUser(request).id,body,requestId(request));
  }

  @Post("merchants/:merchantId/posts")
  @RateLimit({ points: 10, durationSeconds: 60, keyPrefix: "social-post" })
  merchantPost(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) id: string, @Body() body: CreatePostDto) {
    return this.social.createPost(requireUser(request).id,{ ...body,merchantId:id },requestId(request));
  }

  @Get("merchants/:merchantId/posts")
  merchantPosts(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    return this.social.publicEntityFeed(requireUser(request).id,{ merchantId:id },query.limit ?? 20,query.offset ?? 0,query.cursor);
  }

  @Get("merchants/:merchantId/studio/posts")
  merchantStudioPosts(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    return this.social.entityFeed(requireUser(request).id,{ merchantId:id },query.limit ?? 20,query.offset ?? 0,query.cursor);
  }

  @Delete("merchants/:merchantId/posts/:postId")
  deleteMerchantPost(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) merchantId: string, @Param("postId", ParseUUIDPipe) postId: string) {
    return this.social.deleteEntityPost(requireUser(request).id,"merchant",merchantId,postId,requestId(request));
  }

  @Post("businesses/:businessAccountId/posts")
  @RateLimit({ points: 10, durationSeconds: 60, keyPrefix: "social-post" })
  businessPost(@Req() request: AuthenticatedRequest, @Param("businessAccountId", ParseUUIDPipe) id: string, @Body() body: CreatePostDto) {
    return this.social.createPost(requireUser(request).id,{ ...body,businessAccountId:id },requestId(request));
  }

  @Get("businesses/:businessAccountId/posts")
  businessPosts(@Req() request: AuthenticatedRequest, @Param("businessAccountId", ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    return this.social.publicEntityFeed(requireUser(request).id,{ businessAccountId:id },query.limit ?? 20,query.offset ?? 0,query.cursor);
  }

  @Get("businesses/:businessAccountId/studio/posts")
  businessStudioPosts(@Req() request: AuthenticatedRequest, @Param("businessAccountId", ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    return this.social.entityFeed(requireUser(request).id,{ businessAccountId:id },query.limit ?? 20,query.offset ?? 0,query.cursor);
  }

  @Delete("businesses/:businessAccountId/posts/:postId")
  deleteBusinessPost(@Req() request: AuthenticatedRequest, @Param("businessAccountId", ParseUUIDPipe) businessAccountId: string, @Param("postId", ParseUUIDPipe) postId: string) {
    return this.social.deleteEntityPost(requireUser(request).id,"business",businessAccountId,postId,requestId(request));
  }

  @Get("feed")
  @Header("Cache-Control", "private, max-age=15, stale-while-revalidate=60")
  feed(@Req() request: AuthenticatedRequest, @Query() query: PageQuery) {
    return this.social.feed(requireUser(request).id,query.limit ?? 20,query.offset ?? 0,undefined,undefined,false,undefined,query.cursor,query.q);
  }

  @Get("posts/:postId")
  @Header("Cache-Control", "private, max-age=15, stale-while-revalidate=60")
  post(@Req() request: AuthenticatedRequest, @Param("postId", ParseUUIDPipe) id: string) {
    return this.social.getPost(requireUser(request).id, id);
  }

  @Patch("posts/:postId")
  editPost(@Req() request: AuthenticatedRequest, @Param("postId", ParseUUIDPipe) id: string, @Body() body: EditPostDto) {
    return this.social.editPost(requireUser(request).id,id,body,requestId(request));
  }

  @Delete("posts/:postId")
  deletePost(@Req() request: AuthenticatedRequest, @Param("postId", ParseUUIDPipe) id: string) {
    return this.social.deletePost(requireUser(request).id,id,requestId(request));
  }

  @Post("posts/:postId/bookmark")
  bookmark(@Req() request: AuthenticatedRequest, @Param("postId", ParseUUIDPipe) id: string) { return this.social.bookmark(requireUser(request).id,id,true); }

  @Delete("posts/:postId/bookmark")
  unbookmark(@Req() request: AuthenticatedRequest, @Param("postId", ParseUUIDPipe) id: string) { return this.social.bookmark(requireUser(request).id,id,false); }

  @Get("bookmarks")
  bookmarks(@Req() request: AuthenticatedRequest, @Query() query: PageQuery) { return this.social.bookmarks(requireUser(request).id,query.limit ?? 20,query.offset ?? 0); }

  @Post("posts/:postId/repost")
  @RateLimit({ points: 20, durationSeconds: 60, keyPrefix: "social-repost" })
  repost(@Req() request: AuthenticatedRequest, @Param("postId", ParseUUIDPipe) id: string, @Body() body: ShareDto) {
    return this.social.repost(requireUser(request).id,id,body.caption,requestId(request));
  }

  @Delete("posts/:postId/repost")
  unrepost(@Req() request: AuthenticatedRequest, @Param("postId", ParseUUIDPipe) id: string) { return this.social.unrepost(requireUser(request).id,id); }

  @Get("communities/:communityId/posts")
  communityFeed(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    return this.social.feed(requireUser(request).id,query.limit ?? 20,query.offset ?? 0,id);
  }

  @Get("trending/posts")
  @Header("Cache-Control", "private, max-age=15, stale-while-revalidate=60")
  trendingPosts(@Req() request: AuthenticatedRequest, @Query() query: PageQuery) {
    return this.social.trendingPosts(requireUser(request).id,query.limit ?? 20);
  }

  @Get("trending")
  @Header("Cache-Control", "private, max-age=15, stale-while-revalidate=60")
  trending(@Req() request: AuthenticatedRequest, @Query() query: PageQuery) { return this.social.trending(requireUser(request).id,query.limit ?? 20); }

  @Post("posts/:postId/like")
  @RateLimit({ points: 60, durationSeconds: 60, keyPrefix: "social-like" })
  like(@Req() request: AuthenticatedRequest, @Param("postId", ParseUUIDPipe) id: string) { return this.social.like(requireUser(request).id,id,true); }

  @Delete("posts/:postId/like")
  unlike(@Req() request: AuthenticatedRequest, @Param("postId", ParseUUIDPipe) id: string) { return this.social.like(requireUser(request).id,id,false); }

  @Get("posts/:postId/comments")
  comments(@Req() request: AuthenticatedRequest, @Param("postId", ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    return this.social.comments(requireUser(request).id,id,query.limit ?? 50,query.offset ?? 0);
  }

  @Post("posts/:postId/comments")
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "social-comment" })
  comment(@Req() request: AuthenticatedRequest, @Param("postId", ParseUUIDPipe) id: string, @Body() body: CommentDto) {
    return this.social.comment(requireUser(request).id,id,body.body ?? "",body.parentCommentId ?? null,requestId(request),body.mediaUploadIds ?? []);
  }

  @Patch("comments/:commentId")
  editComment(@Req() request: AuthenticatedRequest, @Param("commentId", ParseUUIDPipe) id: string, @Body() body: CommentEditDto) {
    return this.social.editComment(requireUser(request).id,id,body.body,requestId(request));
  }

  @Delete("comments/:commentId")
  deleteComment(@Req() request: AuthenticatedRequest, @Param("commentId", ParseUUIDPipe) id: string) { return this.social.deleteComment(requireUser(request).id,id); }

  @Post("comments/:commentId/reactions")
  @RateLimit({ points: 60, durationSeconds: 60, keyPrefix: "social-comment-react" })
  reactComment(@Req() request: AuthenticatedRequest, @Param("commentId", ParseUUIDPipe) id: string, @Body() body: CommentReactionDto) {
    return this.social.reactToComment(requireUser(request).id,id,body.reaction ?? 'like',true);
  }

  @Delete("comments/:commentId/reactions")
  unreactComment(@Req() request: AuthenticatedRequest, @Param("commentId", ParseUUIDPipe) id: string) {
    return this.social.reactToComment(requireUser(request).id,id,'like',false);
  }

  @Post("posts/:postId/share")
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "social-share" })
  share(@Req() request: AuthenticatedRequest, @Param("postId", ParseUUIDPipe) id: string, @Body() body: ShareDto) {
    return this.social.share(requireUser(request).id,id,body.caption,body.channel ?? 'in_app',requestId(request));
  }

  @Post("blocks/:userId")
  @RateLimit({ points: 20, durationSeconds: 60, keyPrefix: "social-block" })
  block(@Req() request: AuthenticatedRequest, @Param("userId", ParseUUIDPipe) id: string) { return this.social.block(requireUser(request).id,id); }

  @Get("blocks")
  blockedUsers(@Req() request: AuthenticatedRequest) { return this.social.blockedUsers(requireUser(request).id); }

  @Delete("blocks/:userId")
  unblock(@Req() request: AuthenticatedRequest, @Param("userId", ParseUUIDPipe) id: string) { return this.social.unblock(requireUser(request).id,id); }

  @Post("posts/:postId/report")
  @RateLimit({ points: 5, durationSeconds: 3600, keyPrefix: "social-report" })
  reportPost(@Req() request: AuthenticatedRequest, @Param("postId", ParseUUIDPipe) id: string, @Body() body: ReportPostDto) {
    return this.social.reportPost(requireUser(request).id,id,body.reason,body.details);
  }

  @Get("admin/reports")
  @Roles("admin", "support", "operations")
  listReports(@Query() query: PageQuery) { return this.social.listReports(query.limit ?? 20,query.offset ?? 0,query.status ?? "open"); }

  @Patch("admin/reports/:reportId")
  @Roles("admin", "support", "operations")
  @RateLimit({ points: 60, durationSeconds: 60, keyPrefix: "social-moderate" })
  moderateReport(@Req() request: AuthenticatedRequest, @Param("reportId", ParseUUIDPipe) id: string, @Body() body: ModerateReportDto) {
    return this.social.moderateReport(requireUser(request).id,id,body.decision ?? "dismiss",body.note,requestId(request),body.reportType);
  }

  @Get("communities")
  @Header("Cache-Control", "private, max-age=15, stale-while-revalidate=60")
  communities(@Req() request: AuthenticatedRequest, @Query() query: CommunityListQuery) {
    return this.social.communities(requireUser(request).id,query.q,query.limit ?? 30,query.offset ?? 0,false,query.catalog);
  }

  @Get("communities/mine")
  myCommunities(@Req() request: AuthenticatedRequest, @Query() query: CommunityListQuery) {
    return this.social.communities(requireUser(request).id,query.q,query.limit ?? 30,query.offset ?? 0,true,query.catalog);
  }

  @Post("communities")
  @RateLimit({ points: 20, durationSeconds: 3600, keyPrefix: "social-community-create" })
  createCommunity(@Req() request: AuthenticatedRequest, @Body() body: CommunityDto) {
    return this.social.createCommunity(requireUser(request).id,body,requestId(request));
  }

  @Patch("communities/:communityId")
  updateCommunity(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) id: string, @Body() body: UpdateCommunityDto) {
    return this.social.updateCommunityProfile(requireUser(request).id,id,body,requestId(request));
  }

  @Post("communities/:communityId/transfer")
  @RateLimit({ points: 20, durationSeconds: 3600, keyPrefix: "social-community-transfer" })
  transferCommunity(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) id: string, @Body() body: TransferCommunityDto) {
    return this.social.transferOwnership(requireUser(request).id,id,body.targetUserId,requestId(request));
  }

  @Post("communities/:communityId/join")
  joinCommunity(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) id: string) { return this.social.joinCommunity(requireUser(request).id,id); }

  @Delete("communities/:communityId/membership")
  leaveCommunity(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) id: string) { return this.social.leaveCommunity(requireUser(request).id,id); }

  @Get("communities/:communityId/requests")
  communityRequests(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    return this.social.communityRequests(requireUser(request).id,id,query.limit ?? 30,query.offset ?? 0);
  }

  @Post("communities/:communityId/requests/:userId/respond")
  respondCommunityRequest(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) communityId: string, @Param("userId", ParseUUIDPipe) userId: string, @Body() body: FollowDecisionDto) {
    return this.social.respondCommunityRequest(requireUser(request).id,communityId,userId,body.decision,requestId(request));
  }

  @Post("conversations")
  @RateLimit({ points: 10, durationSeconds: 60, keyPrefix: "social-dm-start" })
  startConversation(@Req() request: AuthenticatedRequest, @Body() body: MessageStartDto) {
    return this.social.createConversation(requireUser(request).id,body,body.body,requestId(request));
  }

  @Get("conversations")
  conversations(@Req() request: AuthenticatedRequest, @Query() query: PageQuery) {
    return this.social.conversations(requireUser(request).id,{ userId: requireUser(request).id },query.limit ?? 30,query.offset ?? 0);
  }

  @Get("conversations/:conversationId/messages")
  messages(@Req() request: AuthenticatedRequest, @Param("conversationId", ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    return this.social.messages(requireUser(request).id,id,{ userId: requireUser(request).id },query.limit ?? 50,query.offset ?? 0,query.cursor);
  }

  @Post("conversations/:conversationId/messages")
  @RateLimit({ points: 60, durationSeconds: 60, keyPrefix: "social-dm" })
  sendMessage(@Req() request: AuthenticatedRequest, @Param("conversationId", ParseUUIDPipe) id: string, @Body() body: MessageDto) {
    return this.social.sendMessage(requireUser(request).id,id,body.body,{ userId: requireUser(request).id },requestId(request));
  }

  @Post("conversations/:conversationId/respond")
  respondConversation(@Req() request: AuthenticatedRequest, @Param("conversationId", ParseUUIDPipe) id: string, @Body() body: FollowDecisionDto) {
    return this.social.respondConversation(requireUser(request).id,id,{ userId: requireUser(request).id },body.decision,requestId(request));
  }

  @Get("merchants/:merchantId/conversations")
  merchantConversations(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    return this.social.conversations(requireUser(request).id,{ merchantId:id },query.limit ?? 30,query.offset ?? 0);
  }

  @Get("merchants/:merchantId/conversations/:conversationId/messages")
  merchantMessages(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) merchantId: string, @Param("conversationId", ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    return this.social.messages(requireUser(request).id,id,{ merchantId },query.limit ?? 50,query.offset ?? 0,query.cursor);
  }

  @Post("merchants/:merchantId/conversations/:conversationId/messages")
  merchantSendMessage(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) merchantId: string, @Param("conversationId", ParseUUIDPipe) id: string, @Body() body: MessageDto) {
    return this.social.sendMessage(requireUser(request).id,id,body.body,{ merchantId },requestId(request));
  }

  @Post("merchants/:merchantId/conversations/:conversationId/respond")
  merchantRespondConversation(@Req() request: AuthenticatedRequest, @Param("merchantId", ParseUUIDPipe) merchantId: string, @Param("conversationId", ParseUUIDPipe) id: string, @Body() body: FollowDecisionDto) {
    return this.social.respondConversation(requireUser(request).id,id,{ merchantId },body.decision,requestId(request));
  }

  @Get("businesses/:businessAccountId/conversations")
  businessConversations(@Req() request: AuthenticatedRequest, @Param("businessAccountId", ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    return this.social.conversations(requireUser(request).id,{ businessAccountId:id },query.limit ?? 30,query.offset ?? 0);
  }

  @Get("businesses/:businessAccountId/conversations/:conversationId/messages")
  businessMessages(@Req() request: AuthenticatedRequest, @Param("businessAccountId", ParseUUIDPipe) businessAccountId: string, @Param("conversationId", ParseUUIDPipe) id: string, @Query() query: PageQuery) {
    return this.social.messages(requireUser(request).id,id,{ businessAccountId },query.limit ?? 50,query.offset ?? 0,query.cursor);
  }

  @Post("businesses/:businessAccountId/conversations/:conversationId/messages")
  businessSendMessage(@Req() request: AuthenticatedRequest, @Param("businessAccountId", ParseUUIDPipe) businessAccountId: string, @Param("conversationId", ParseUUIDPipe) id: string, @Body() body: MessageDto) {
    return this.social.sendMessage(requireUser(request).id,id,body.body,{ businessAccountId },requestId(request));
  }

  @Post("businesses/:businessAccountId/conversations/:conversationId/respond")
  businessRespondConversation(@Req() request: AuthenticatedRequest, @Param("businessAccountId", ParseUUIDPipe) businessAccountId: string, @Param("conversationId", ParseUUIDPipe) id: string, @Body() body: FollowDecisionDto) {
    return this.social.respondConversation(requireUser(request).id,id,{ businessAccountId },body.decision,requestId(request));
  }

  @Post("media/uploads")
  @RateLimit({ points: 10, durationSeconds: 3600, keyPrefix: "social-media-start" })
  startMediaUpload(@Req() request: AuthenticatedRequest, @Body() body: UploadStartDto) { return this.media.startUpload(requireUser(request).id,body,requestId(request)); }

  @Put("media/uploads/:uploadId/chunks/:chunkIndex")
  @RateLimit({ points: 120, durationSeconds: 60, keyPrefix: "social-media-chunk" })
  uploadMediaChunk(@Req() request: AuthenticatedRequest, @Param("uploadId", ParseUUIDPipe) uploadId: string, @Param("chunkIndex", ParseIntPipe) chunkIndex: number, @Body() body: UploadChunkDto) {
    return this.media.uploadChunk(requireUser(request).id,uploadId,chunkIndex,body.dataBase64,body.checksumSha256);
  }

  @Post("media/uploads/:uploadId/complete")
  completeMediaUpload(@Req() request: AuthenticatedRequest, @Param("uploadId", ParseUUIDPipe) uploadId: string) { return this.media.completeUpload(requireUser(request).id,uploadId,requestId(request)); }

  @Delete("media/uploads/:uploadId")
  abortMediaUpload(@Req() request: AuthenticatedRequest, @Param("uploadId", ParseUUIDPipe) uploadId: string) {
    return this.media.abortUpload(requireUser(request).id,uploadId,requestId(request));
  }

  @Get("media/:uploadId")
  async mediaFile(@Req() request: AuthenticatedRequest, @Param("uploadId", ParseUUIDPipe) id: string, @Res({ passthrough: true }) reply: FastifyReply) {
    return sendMediaDelivery(request, reply, id, "private, max-age=86400, immutable", (range) => this.media.mediaDelivery(requireUser(request).id, id, range));
  }
}

@ApiTags("public-social")
@Controller("v1/social/public")
@UseGuards(RateLimitGuard)
export class PublicSocialController {
  constructor(private readonly social: SocialService, private readonly media: SocialMediaService) {}

  @Get("merchants/:merchantId/feed")
  @Header("Cache-Control", "public, max-age=60, stale-while-revalidate=300")
  @RateLimit({ points: 120, durationSeconds: 60, keyPrefix: "social-public-feed" })
  merchantFeed(@Param("merchantId", ParseUUIDPipe) merchantId: string, @Query() query: PageQuery) {
    return this.social.publicMerchantStorefrontFeed(merchantId, query.limit ?? 20, query.offset ?? 0, query.cursor);
  }

  @Get("posts/:postId")
  @Header("Cache-Control", "public, max-age=15, stale-while-revalidate=60")
  @RateLimit({ points: 120, durationSeconds: 60, keyPrefix: "social-public-post" })
  post(@Param("postId", ParseUUIDPipe) postId: string) {
    return this.social.publicPost(postId);
  }

  @Get("media/:uploadId")
  @RateLimit({ points: 300, durationSeconds: 60, keyPrefix: "social-public-media" })
  async merchantMedia(@Req() request: AuthenticatedRequest, @Param("uploadId", ParseUUIDPipe) uploadId: string, @Res({ passthrough: true }) reply: FastifyReply) {
    return sendMediaDelivery(request, reply, uploadId, "public, max-age=86400, immutable", (range) => this.media.publicMediaDelivery(uploadId, range));
  }
}

type MediaDeliveryResult = Awaited<ReturnType<SocialMediaService["mediaDelivery"]>>;

function matchesIfNoneMatch(headerValue: string | string[] | undefined, etag: string): boolean {
  if (!headerValue) return false;
  const raw = Array.isArray(headerValue) ? headerValue.join(",") : headerValue;
  const normalized = etag.replace(/^W\//, "");
  return raw.split(",").map((part) => part.trim()).some((candidate) => candidate === "*" || candidate === etag || candidate.replace(/^W\//, "") === normalized);
}

/** Streams local bytes with ETag/Range support, or redirects Cloudinary media to its CDN URL. */
async function sendMediaDelivery(
  request: AuthenticatedRequest,
  reply: FastifyReply,
  uploadId: string,
  cacheControl: string,
  load: (range: string | undefined) => Promise<MediaDeliveryResult>
) {
  const rawRange = request.headers.range;
  const range = Array.isArray(rawRange) ? "invalid-range" : rawRange;
  const file = await load(range);
  reply.header("Cache-Control", cacheControl);
  reply.header("X-Content-Type-Options", "nosniff");
  reply.header("Content-Security-Policy", "default-src 'none'; sandbox");

  if (file.kind === "redirect") {
    reply.code(302);
    reply.header("Location", file.url);
    return reply.send();
  }

  const etag = `"${createHash("sha1").update(uploadId).digest("hex")}"`;
  reply.header("ETag", etag);
  if (!range && matchesIfNoneMatch(request.headers["if-none-match"], etag)) {
    reply.code(304);
    return reply.send();
  }
  if (file.rangeNotSatisfiable) {
    reply.code(416);
    reply.header("Content-Range", `bytes */${file.totalBytes}`);
    reply.header("Accept-Ranges", "bytes");
    reply.header("Content-Length", "0");
    return new StreamableFile(Buffer.alloc(0));
  }
  if (file.partial) {
    reply.code(206);
    reply.header("Content-Range", file.contentRange ?? "");
  }
  reply.header("Accept-Ranges", "bytes");
  reply.header("Content-Type", file.contentType);
  reply.header("Content-Length", String(file.sizeBytes));
  reply.header("Content-Disposition", `inline; filename="${file.fileName.replace(/"/g, "")}"`);
  return new StreamableFile(file.body);
}


import { Body, Controller, Delete, Get, Param, ParseEnumPipe, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from "class-validator";
import { RateLimit, RateLimitGuard } from "../../common/rate-limit.guard.js";
import { requireUser, requestId } from "../../common/auth-context.js";
import { RolesGuard } from "../auth/roles.guard.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { CommunitiesService } from "./communities.service.js";
import { CHANNEL_CAPABILITIES, GROUP_CAPABILITIES } from "./community-permissions.js";

class UpdateCommunityDto {
  @IsOptional() @IsString() @Length(2, 80) name?: string;
  @IsOptional() @IsString() @Length(1, 1200) description?: string;
  @IsOptional() @IsString() @Length(0, 2000) rules?: string | null;
  @IsOptional() @IsBoolean() joinRequiresApproval?: boolean;
  @IsOptional() @IsIn(["public", "private"]) visibility?: "public" | "private";
}
class PermissionDto {
  @IsUUID() targetUserId!: string;
  @IsIn(["group", "channel"]) scope!: "group" | "channel";
  @IsOptional() @IsUUID() channelId?: string | null;
  @IsString() @IsIn([...GROUP_CAPABILITIES, ...CHANNEL_CAPABILITIES]) capability!: string;
}
class MembershipDto { @IsUUID() targetUserId!: string; }
class CreateChannelDto {
  @IsString() @Length(3, 60) slug!: string;
  @IsString() @Length(2, 80) name!: string;
  @IsOptional() @IsString() @Length(0, 500) description?: string;
  @IsOptional() @IsIn(["public", "private"]) visibility?: "public" | "private";
}
class UpdateChannelDto {
  @IsOptional() @IsString() @Length(2, 80) name?: string;
  @IsOptional() @IsString() @Length(0, 500) description?: string;
  @IsOptional() @IsIn(["public", "private"]) visibility?: "public" | "private";
}
class PostMessageDto {
  @IsOptional() @IsUUID() channelId?: string | null;
  @IsString() @Length(1, 4000) body!: string;
  @IsOptional() @IsArray() @ArrayMaxSize(5) @ArrayUnique() @IsString({ each: true }) @Length(1, 700, { each: true }) mediaUrls?: string[];
}
class MemberQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}
class MessageQuery extends MemberQuery {
  @IsOptional() @IsUUID() channelId?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) beforeSeq?: number;
}
class EventsQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) sinceSeq?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

@ApiTags("communities")
@ApiBearerAuth()
@UseGuards(SessionGuard, RolesGuard, RateLimitGuard)
@Controller("v1/communities")
export class CommunitiesController {
  constructor(private readonly communities: CommunitiesService) {}

  @Get(":communityId")
  get(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) communityId: string) {
    return this.communities.getCommunity(requireUser(request).id, communityId);
  }

  @Patch(":communityId")
  update(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) communityId: string, @Body() body: UpdateCommunityDto) {
    return this.communities.updateCommunity(requireUser(request).id, communityId, body, requestId(request));
  }

  @Get(":communityId/members")
  members(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) communityId: string, @Query() query: MemberQuery) {
    return this.communities.listMembers(requireUser(request).id, communityId, query.limit ?? 50, query.offset ?? 0);
  }

  @Post(":communityId/members")
  @RateLimit({ points: 60, durationSeconds: 60, keyPrefix: "community-add-member" })
  addMember(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) communityId: string, @Body() body: MembershipDto) {
    return this.communities.setMembership(requireUser(request).id, communityId, body.targetUserId, "add", requestId(request));
  }

  @Delete(":communityId/members/:targetUserId")
  removeMember(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) communityId: string, @Param("targetUserId", ParseUUIDPipe) targetUserId: string) {
    return this.communities.setMembership(requireUser(request).id, communityId, targetUserId, "remove", requestId(request));
  }

  @Post(":communityId/permissions")
  @RateLimit({ points: 120, durationSeconds: 60, keyPrefix: "community-permission" })
  grant(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) communityId: string, @Body() body: PermissionDto) {
    return this.communities.grantPermission(requireUser(request).id, communityId, body, requestId(request));
  }

  @Post(":communityId/permissions/revoke")
  revoke(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) communityId: string, @Body() body: PermissionDto) {
    return this.communities.revokePermission(requireUser(request).id, communityId, body, requestId(request));
  }

  @Get(":communityId/channels")
  channels(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) communityId: string) {
    return this.communities.listChannels(requireUser(request).id, communityId);
  }

  @Post(":communityId/channels")
  @RateLimit({ points: 20, durationSeconds: 3600, keyPrefix: "community-channel-create" })
  createChannel(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) communityId: string, @Body() body: CreateChannelDto) {
    return this.communities.createChannel(requireUser(request).id, communityId, body, requestId(request));
  }

  @Patch(":communityId/channels/:channelId")
  updateChannel(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) communityId: string, @Param("channelId", ParseUUIDPipe) channelId: string, @Body() body: UpdateChannelDto) {
    return this.communities.updateChannel(requireUser(request).id, communityId, channelId, body, requestId(request));
  }

  @Post(":communityId/channels/:channelId/boost")
  @RateLimit({ points: 30, durationSeconds: 3600, keyPrefix: "community-channel-boost" })
  boostChannel(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) communityId: string, @Param("channelId", ParseUUIDPipe) channelId: string) {
    return this.communities.boostChannel(requireUser(request).id, communityId, channelId, requestId(request));
  }

  @Get(":communityId/messages")
  messages(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) communityId: string, @Query() query: MessageQuery) {
    return this.communities.listMessages(requireUser(request).id, communityId, query.channelId ?? null, query.limit ?? 50, query.beforeSeq);
  }

  @Post(":communityId/messages")
  @RateLimit({ points: 120, durationSeconds: 60, keyPrefix: "community-message" })
  postMessage(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) communityId: string, @Body() body: PostMessageDto) {
    return this.communities.postMessage(requireUser(request).id, communityId, body, requestId(request));
  }

  @Post(":communityId/messages/:messageId/:action")
  @RateLimit({ points: 120, durationSeconds: 60, keyPrefix: "community-message-moderate" })
  moderateMessage(
    @Req() request: AuthenticatedRequest,
    @Param("communityId", ParseUUIDPipe) communityId: string,
    @Param("messageId", ParseUUIDPipe) messageId: string,
    @Param("action", new ParseEnumPipe(["pin", "unpin", "delete"])) action: "pin" | "unpin" | "delete"
  ) {
    return this.communities.moderateMessage(requireUser(request).id, communityId, messageId, action, requestId(request));
  }

  @Get(":communityId/join-requests")
  joinRequests(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) communityId: string) {
    return this.communities.listJoinRequests(requireUser(request).id, communityId);
  }

  @Post(":communityId/join-requests/:targetUserId/:action")
  @RateLimit({ points: 60, durationSeconds: 60, keyPrefix: "community-join-review" })
  reviewJoinRequest(
    @Req() request: AuthenticatedRequest,
    @Param("communityId", ParseUUIDPipe) communityId: string,
    @Param("targetUserId", ParseUUIDPipe) targetUserId: string,
    @Param("action", new ParseEnumPipe(["approve", "reject"])) action: "approve" | "reject"
  ) {
    return this.communities.reviewJoinRequest(requireUser(request).id, communityId, targetUserId, action, requestId(request));
  }

  @Get(":communityId/events")
  events(@Req() request: AuthenticatedRequest, @Param("communityId", ParseUUIDPipe) communityId: string, @Query() query: EventsQuery) {
    return this.communities.eventsSince(requireUser(request).id, communityId, query.sinceSeq ?? 0, query.limit ?? 100);
  }
}


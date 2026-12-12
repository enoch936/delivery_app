import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsUUID, Max, Min } from "class-validator";
import { requireUser, requestId } from "../../common/auth-context.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { RolesGuard } from "../auth/roles.guard.js";
import { BusinessRelationshipsService } from "./business-relationships.service.js";

class RequestBusinessRelationshipDto {
  @IsUUID() responderAccountId!: string;
}

class BusinessRelationshipQuery {
  @IsOptional() @IsIn(["pending", "active", "declined", "blocked"]) status?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number;
}

@ApiTags("business relationships")
@ApiBearerAuth()
@UseGuards(SessionGuard, RolesGuard)
@Controller("v1/business/accounts/:accountId/relationships")
export class BusinessRelationshipsController {
  constructor(private readonly service: BusinessRelationshipsService) {}

  @Post()
  request(
    @Req() request: AuthenticatedRequest,
    @Param("accountId", ParseUUIDPipe) accountId: string,
    @Body() body: RequestBusinessRelationshipDto
  ) {
    const user = requireUser(request);
    return this.service.request(user.id, accountId, body.responderAccountId, requestId(request));
  }

  @Get()
  list(
    @Req() request: AuthenticatedRequest,
    @Param("accountId", ParseUUIDPipe) accountId: string,
    @Query() query: BusinessRelationshipQuery
  ) {
    return this.service.list(
      requireUser(request).id,
      accountId,
      query.status,
      query.limit ?? 50,
      query.offset ?? 0
    );
  }

  @Post(":relationshipId/accept")
  accept(
    @Req() request: AuthenticatedRequest,
    @Param("accountId", ParseUUIDPipe) accountId: string,
    @Param("relationshipId", ParseUUIDPipe) relationshipId: string
  ) {
    return this.service.respond(requireUser(request).id, accountId, relationshipId, "accept", requestId(request));
  }

  @Post(":relationshipId/decline")
  decline(
    @Req() request: AuthenticatedRequest,
    @Param("accountId", ParseUUIDPipe) accountId: string,
    @Param("relationshipId", ParseUUIDPipe) relationshipId: string
  ) {
    return this.service.respond(requireUser(request).id, accountId, relationshipId, "decline", requestId(request));
  }
}

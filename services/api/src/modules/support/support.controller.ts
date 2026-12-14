import { BadRequestException, Body, Controller, Get, Header, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, StreamableFile, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Max, Min } from "class-validator";
import type { FastifyReply } from "fastify";
import { requireUser } from "../../common/auth-context.js";
import { Roles } from "../auth/roles.decorator.js";
import { RolesGuard } from "../auth/roles.guard.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { SupportService } from "./support.service.js";

class CreateTicketDto {
  @IsString() @Length(3, 160) subject!: string;
  @IsOptional() @IsString() @Length(1, 40) category?: string;
  @IsOptional() @IsString() @Length(1, 60) subcategory?: string;
  @IsOptional() @IsUUID() orderId?: string;
  @IsOptional() @IsIn(["LOW", "NORMAL", "HIGH", "URGENT"]) priority?: string;
  @IsString() @Length(1, 4000) message!: string;
  @IsOptional() @IsArray() @ArrayMaxSize(5) @IsUUID('4', { each: true }) attachmentIds?: string[];
}

class ReplyDto {
  @IsString() @Length(1, 4000) body!: string;
  @IsOptional() @IsBoolean() internal?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(5) @IsUUID('4', { each: true }) attachmentIds?: string[];
}

class UploadDto {
  @IsString() @Length(1, 255) fileName!: string;
  @IsString() @Length(3, 120) contentType!: string;
  @IsString() @Length(1, 15_000_000) dataBase64!: string;
}

class AssignDto { @IsOptional() @IsUUID() assignedTo?: string | null; }
class StatusDto { @IsIn(["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"]) status!: string; @IsOptional() @IsString() @Length(0, 1000) resolutionNote?: string; }
class EscalateDto { @IsOptional() @IsString() @Length(0, 500) note?: string; }
class ReopenDto { @IsOptional() @IsString() @Length(0, 1000) note?: string; }
class RateDto { @Type(() => Number) @IsInt() @Min(1) @Max(5) rating!: number; @IsOptional() @IsString() @Length(0, 1000) comment?: string; }

class PageQuery { @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number; @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number; }
class MyTicketQuery extends PageQuery { @IsOptional() @IsIn(["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"]) status?: string; }
class AdminTicketQuery extends PageQuery { @IsOptional() @IsIn(["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"]) status?: string; @IsOptional() @IsIn(["LOW", "NORMAL", "HIGH", "URGENT"]) priority?: string; @IsOptional() @IsUUID() assignedTo?: string; @IsOptional() @IsString() @Length(1, 120) q?: string; }

@ApiTags("support")
@ApiBearerAuth()
@UseGuards(SessionGuard, RolesGuard)
@Controller("v1")
export class SupportController {
  constructor(private readonly service: SupportService) {}

  @Get("support/categories")
  categories() { return this.service.categories(); }

  @Post("support/attachments")
  upload(@Req() request: AuthenticatedRequest, @Body() body: UploadDto) {
    return this.service.uploadAttachment(requireUser(request).id, body);
  }

  @Get("support/attachments/:attachmentId")
  @Header("Cache-Control", "private, max-age=0, no-store")
  async attachment(@Req() request: AuthenticatedRequest, @Param("attachmentId", ParseUUIDPipe) attachmentId: string, @Res({ passthrough: true }) reply: FastifyReply) {
    const user = requireUser(request);
    const roles = Array.isArray((user as any).roles) ? (user as any).roles : [];
    const file = await this.service.downloadAttachment(user.id, attachmentId, roles.some((role: string) => ["admin", "support", "operations"].includes(role)));
    reply.header("Content-Type", file.contentType);
    reply.header("Content-Disposition", `inline; filename=\"${file.fileName.replace(/\"/g, "")}\"`);
    reply.header("X-Content-Type-Options", "nosniff");
    return new StreamableFile(file.body);
  }

  @Post("support/tickets")
  create(@Req() request: AuthenticatedRequest, @Body() body: CreateTicketDto) {
    return this.service.create(requireUser(request).id, {
      subject: body.subject, category: body.category ?? "general", subcategory: body.subcategory ?? null,
      orderId: body.orderId ?? null, priority: body.priority ?? "NORMAL", message: body.message,
      source: "app", requesterRole: "customer", attachmentIds: body.attachmentIds ?? []
    });
  }

  @Get("support/tickets")
  mine(@Req() request: AuthenticatedRequest, @Query() query: MyTicketQuery) {
    return this.service.mine(requireUser(request).id, query.status, query.limit ?? 30, query.offset ?? 0);
  }

  @Get("support/tickets/:ticketId")
  detail(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string) {
    const user = requireUser(request);
    const roles = Array.isArray((user as any).roles) ? (user as any).roles : [];
    return this.service.detail(user.id, ticketId, roles.some((role: string) => ["admin", "support", "operations"].includes(role)));
  }

  @Post("support/tickets/:ticketId/messages")
  replyMessage(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: ReplyDto) {
    const user = requireUser(request);
    const roles = Array.isArray((user as any).roles) ? (user as any).roles : [];
    return this.service.reply(user.id, ticketId, body.body, roles.some((role: string) => ["admin", "support", "operations"].includes(role)), body.internal ?? false, body.attachmentIds ?? []);
  }

  @Post("support/tickets/:ticketId/reopen")
  reopen(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: ReopenDto) {
    return this.service.reopen(requireUser(request).id, ticketId, body.note ?? null);
  }

  @Post("support/tickets/:ticketId/rating")
  rate(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: RateDto) {
    return this.service.rate(requireUser(request).id, ticketId, body.rating, body.comment ?? null);
  }

  @Get("admin/support/tickets")
  @Roles("admin", "support", "operations")
  adminList(@Query() query: AdminTicketQuery) { return this.service.adminList(query.status, query.priority, query.assignedTo, query.q, query.limit ?? 50, query.offset ?? 0); }

  @Get("admin/support/tickets/:ticketId")
  @Roles("admin", "support", "operations")
  adminDetail(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string) { return this.service.detail(requireUser(request).id, ticketId, true); }

  @Post("admin/support/tickets/:ticketId/messages")
  @Roles("admin", "support", "operations")
  adminReply(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: ReplyDto) { return this.service.reply(requireUser(request).id, ticketId, body.body, true, body.internal ?? false, body.attachmentIds ?? []); }

  @Patch("admin/support/tickets/:ticketId/assignment")
  @Roles("admin", "support", "operations")
  assign(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: AssignDto) { return this.service.assign(ticketId, requireUser(request).id, body.assignedTo ?? null); }

  @Patch("admin/support/tickets/:ticketId/status")
  @Roles("admin", "support", "operations")
  status(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: StatusDto) { return this.service.setStatus(ticketId, requireUser(request).id, body.status, body.resolutionNote ?? null); }

  @Post("admin/support/tickets/:ticketId/escalate")
  @Roles("admin", "support", "operations")
  escalate(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: EscalateDto) { return this.service.escalate(ticketId, requireUser(request).id, body.note ?? null); }

  @Get("admin/support/stats")
  @Roles("admin", "support", "operations")
  stats() { return this.service.adminStats(); }
}


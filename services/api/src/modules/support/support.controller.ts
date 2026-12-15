import { BadRequestException, Body, Controller, Get, Header, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res, StreamableFile, UseGuards, HttpException, HttpStatus } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Length, Max, Min, ValidateNested } from "class-validator";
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
  @IsOptional() @IsIn(["LOW", "NORMAL", "HIGH", "CRITICAL", "URGENT"]) priority?: string;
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
class StatusDto { @IsIn(["OPEN","ASSIGNED","IN_PROGRESS","WAITING_CUSTOMER","WAITING_MERCHANT","WAITING_COURIER","WAITING_THIRD_PARTY","ESCALATED","RESOLVED","CLOSED","REOPENED","CANCELLED"]) status!: string; @IsOptional() @IsString() @Length(0, 1000) resolutionNote?: string; }
class EscalateDto { @IsOptional() @IsString() @Length(0, 500) note?: string; }
class ReopenDto { @IsOptional() @IsString() @Length(0, 1000) note?: string; }
class RateDto { @Type(() => Number) @IsInt() @Min(1) @Max(5) rating!: number; @IsOptional() @IsString() @Length(0, 1000) comment?: string; }
class PriorityDto { @IsIn(["LOW", "NORMAL", "HIGH", "CRITICAL", "URGENT"]) priority!: string; @IsOptional() @IsString() @Length(0, 500) note?: string; }
class CategoryDto { @IsString() @Length(1, 40) category!: string; @IsOptional() @IsString() @Length(1, 60) subcategory?: string; @IsOptional() @IsString() @Length(0, 500) note?: string; }
class EvidenceRequestDto { @IsString() @Length(1, 2000) message!: string; }
class SlaMinutesDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(10080) LOW!: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(10080) NORMAL!: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(10080) HIGH!: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(10080) CRITICAL!: number;
}
class SlaResolutionMinutesDto {
  @Type(() => Number) @IsInt() @Min(1) @Max(43200) LOW!: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(43200) NORMAL!: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(43200) HIGH!: number;
  @Type(() => Number) @IsInt() @Min(1) @Max(43200) CRITICAL!: number;
}
class SlaBusinessHoursDto {
  @IsArray() @ArrayMaxSize(7) @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true }) days!: number[];
  @IsString() @Length(5,5) start!: string;
  @IsString() @Length(5,5) end!: string;
}
class SlaSettingsDto {
  @IsBoolean() enabled!: boolean;
  @IsOptional() @IsString() @Length(2, 64) timezone?: string;
  @IsOptional() @ValidateNested() @Type(() => SlaBusinessHoursDto) businessHours?: SlaBusinessHoursDto;
  @IsOptional() @ValidateNested() @Type(() => SlaMinutesDto) firstResponseMinutes?: SlaMinutesDto;
  @IsOptional() @ValidateNested() @Type(() => SlaResolutionMinutesDto) resolutionMinutes?: SlaResolutionMinutesDto;
  @IsOptional() @IsObject() categoryOverrides?: Record<string, any>;
  @Type(() => Number) @IsInt() @Min(1) @Max(30) reopenWindowDays!: number;
  @Type(() => Number) @IsInt() @Min(0) @Max(10) maxReopens!: number;
  @IsOptional() @IsBoolean() autoEscalateOverdue?: boolean;
  @IsOptional() @IsBoolean() autoEscalateCritical?: boolean;

  // backward-compatible legacy flat fields
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10080) lowResponseMinutes?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10080) normalResponseMinutes?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10080) highResponseMinutes?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(10080) urgentResponseMinutes?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(43200) lowResolutionMinutes?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(43200) normalResolutionMinutes?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(43200) highResolutionMinutes?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(43200) urgentResolutionMinutes?: number;
}

class PageQuery { @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number; @IsOptional() @Type(() => Number) @IsInt() @Min(0) offset?: number; }
class MyTicketQuery extends PageQuery { @IsOptional() @IsIn(["OPEN","ASSIGNED","IN_PROGRESS","WAITING_CUSTOMER","WAITING_MERCHANT","WAITING_COURIER","WAITING_THIRD_PARTY","ESCALATED","RESOLVED","CLOSED","REOPENED","CANCELLED"]) status?: string; }
class AdminTicketQuery extends PageQuery { @IsOptional() @IsIn(["OPEN","ASSIGNED","IN_PROGRESS","WAITING_CUSTOMER","WAITING_MERCHANT","WAITING_COURIER","WAITING_THIRD_PARTY","ESCALATED","RESOLVED","CLOSED","REOPENED","CANCELLED"]) status?: string; @IsOptional() @IsIn(["LOW", "NORMAL", "HIGH", "CRITICAL", "URGENT"]) priority?: string; @IsOptional() @IsUUID() assignedTo?: string; @IsOptional() @IsString() @Length(1, 120) q?: string; @IsOptional() @IsString() @Length(1, 40) category?: string; @IsOptional() @IsString() @Length(1, 60) subcategory?: string; @IsOptional() @IsIn(["true","false","1","0"]) unassigned?: string; @IsOptional() @IsIn(["customer","courier","merchant","admin","support","operations"]) requesterRole?: string; @IsOptional() @IsString() @Length(10, 30) from?: string; @IsOptional() @IsString() @Length(10, 30) to?: string; @IsOptional() @IsIn(["true","false","1","0"]) overdue?: string; }

@ApiTags("support")
@ApiBearerAuth()
@UseGuards(SessionGuard, RolesGuard)
@Controller("v1")
export class SupportController {
  private readonly rateBuckets = new Map<string, { count: number; resetAt: number }>();
  constructor(private readonly service: SupportService) {}

  private limit(key: string, max: number, windowMs: number) {
    const now = Date.now();
    const cur = this.rateBuckets.get(key);
    if (!cur || cur.resetAt <= now) { this.rateBuckets.set(key, { count: 1, resetAt: now + windowMs }); return; }
    if (cur.count >= max) throw new HttpException("Too many support requests. Please wait and try again.", HttpStatus.TOO_MANY_REQUESTS);
    cur.count += 1;
  }

  @Get("support/categories")
  categories() { return this.service.categories(); }

  @Post("support/attachments")
  upload(@Req() request: AuthenticatedRequest, @Body() body: UploadDto) {
    const user = requireUser(request);
    this.limit(`att:${user.id}`, 20, 10 * 60 * 1000);
    return this.service.uploadAttachment(user.id, body);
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
    const user = requireUser(request);
    this.limit(`create:${user.id}`, 10, 60 * 60 * 1000);
    return this.service.create(user.id, {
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
  detail(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Query("messageLimit") messageLimit?: string) {
    const user = requireUser(request);
    const roles = Array.isArray((user as any).roles) ? (user as any).roles : [];
    const lim = messageLimit ? Number(messageLimit) : undefined;
    return this.service.detail(user.id, ticketId, roles.some((role: string) => ["admin", "support", "operations"].includes(role)), Number.isFinite(lim) ? lim : undefined);
  }

  @Post("support/tickets/:ticketId/messages")
  replyMessage(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: ReplyDto) {
    const user = requireUser(request);
    this.limit(`reply:${user.id}`, 30, 10 * 60 * 1000);
    const roles = Array.isArray((user as any).roles) ? (user as any).roles : [];
    return this.service.reply(user.id, ticketId, body.body, roles.some((role: string) => ["admin", "support", "operations"].includes(role)), body.internal ?? false, body.attachmentIds ?? []);
  }

  @Post("support/tickets/:ticketId/read")
  markRead(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string) {
    const user = requireUser(request);
    const roles = Array.isArray((user as any).roles) ? (user as any).roles : [];
    return this.service.markRead(user.id, ticketId, roles.some((role: string) => ["admin", "support", "operations"].includes(role)));
  }

  @Post("admin/support/tickets/:ticketId/read")
  @Roles("admin", "support", "operations")
  adminMarkRead(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string) {
    return this.service.markRead(requireUser(request).id, ticketId, true);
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
  adminList(@Query() query: AdminTicketQuery) { return this.service.adminList(query.status, query.priority, query.assignedTo, query.q, query.limit ?? 50, query.offset ?? 0, query.category, query.subcategory, query.unassigned === 'true' || query.unassigned === '1', query.requesterRole, query.from, query.to, query.overdue === 'true' || query.overdue === '1'); }

  @Get("admin/support/tickets/:ticketId")
  @Roles("admin", "support", "operations")
  adminDetail(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string) { return this.service.detail(requireUser(request).id, ticketId, true); }

  @Post("admin/support/tickets/:ticketId/messages")
  @Roles("admin", "support")
  adminReply(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: ReplyDto) { return this.service.reply(requireUser(request).id, ticketId, body.body, true, body.internal ?? false, body.attachmentIds ?? []); }

  @Patch("admin/support/tickets/:ticketId/assignment")
  @Roles("admin", "support")
  assign(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: AssignDto) { return this.service.assign(ticketId, requireUser(request).id, body.assignedTo ?? null); }

  @Patch("admin/support/tickets/:ticketId/priority")
  @Roles("admin", "support")
  priority(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: PriorityDto) { return this.service.setPriority(ticketId, requireUser(request).id, body.priority, body.note ?? null); }

  @Patch("admin/support/tickets/:ticketId/category")
  @Roles("admin", "support")
  category(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: CategoryDto) { return this.service.setCategory(ticketId, requireUser(request).id, body.category, body.subcategory ?? null, body.note ?? null); }

  @Post("admin/support/tickets/:ticketId/request-evidence")
  @Roles("admin", "support")
  requestEvidence(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: EvidenceRequestDto) { return this.service.requestEvidence(ticketId, requireUser(request).id, body.message); }

  @Patch("admin/support/tickets/:ticketId/status")
  @Roles("admin", "support")
  status(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: StatusDto) { return this.service.setStatus(ticketId, requireUser(request).id, body.status, body.resolutionNote ?? null); }

  @Post("admin/support/tickets/:ticketId/reopen")
  @Roles("admin", "support")
  adminReopen(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: ReopenDto) { return this.service.adminReopen(ticketId, requireUser(request).id, body.note ?? null); }

  @Post("admin/support/tickets/:ticketId/escalate")
  @Roles("admin", "support")
  escalate(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: EscalateDto) { return this.service.escalate(ticketId, requireUser(request).id, body.note ?? null); }

  @Get("admin/support/stats")
  @Roles("admin", "support", "operations")
  stats() { return this.service.adminStats(); }

  @Get("admin/support/report")
  @Roles("admin", "support", "operations")
  report() { return this.service.adminReport(); }

  @Get("admin/support/tickets/:ticketId/context")
  @Roles("admin", "support", "operations")
  context(@Param("ticketId", ParseUUIDPipe) ticketId: string) { return this.service.adminContext(ticketId); }

  @Get("admin/support/sla")
  @Roles("admin", "support", "operations")
  getSla() { return this.service.getSlaSettings(); }

  @Put("admin/support/sla")
  @Roles("admin")
  saveSla(@Req() request: AuthenticatedRequest, @Body() body: SlaSettingsDto) {
    const normalized = {
      enabled: body.enabled,
      timezone: body.timezone,
      businessHours: body.businessHours,
      firstResponseMinutes: body.firstResponseMinutes ?? (body.lowResponseMinutes !== undefined ? { LOW: body.lowResponseMinutes, NORMAL: body.normalResponseMinutes ?? 480, HIGH: body.highResponseMinutes ?? 120, CRITICAL: body.urgentResponseMinutes ?? 30 } : undefined),
      resolutionMinutes: body.resolutionMinutes ?? (body.lowResolutionMinutes !== undefined ? { LOW: body.lowResolutionMinutes, NORMAL: body.normalResolutionMinutes ?? 2880, HIGH: body.highResolutionMinutes ?? 1440, CRITICAL: body.urgentResolutionMinutes ?? 480 } : undefined),
      categoryOverrides: body.categoryOverrides ?? {},
      reopenWindowDays: body.reopenWindowDays,
      maxReopens: body.maxReopens,
      autoEscalateOverdue: body.autoEscalateOverdue,
      autoEscalateCritical: body.autoEscalateCritical,
    };
    return this.service.saveSlaSettings(requireUser(request).id, normalized);
  }

  @Post("admin/support/sla/run")
  @Roles("admin", "support")
  runSla(@Req() request: AuthenticatedRequest) { return this.service.runSlaAutomation(requireUser(request).id); }

  @Get("admin/support/categories/config")
  @Roles("admin", "support", "operations")
  getCategoryConfig() { return this.service.getCategorySettings(); }

  @Put("admin/support/categories/config")
  @Roles("admin")
  saveCategoryConfig(@Req() request: AuthenticatedRequest, @Body() body: any) { return this.service.saveCategorySettings(requireUser(request).id, body ?? { items: [] }); }
}


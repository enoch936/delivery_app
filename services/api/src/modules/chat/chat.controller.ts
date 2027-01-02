import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UseGuards,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsArray, IsIn, IsInt, IsOptional, IsString, Length, Matches, Max, Min, ValidateNested } from "class-validator";
import type { FastifyReply } from "fastify";
import { requireUser } from "../../common/auth-context.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { ChatMediaService } from "./chat-media.service.js";
import { ChatService, type OrderChatChannel } from "./chat.service.js";
import { RateLimit, RateLimitGuard } from "../../common/rate-limit.guard.js";

class AttachmentDto {
  @IsString() @Length(3, 500) storageKey!: string;
  @IsString() @Length(3, 120) contentType!: string;
  @Type(() => Number) @IsInt() @Min(1) @Max(10_485_760) sizeBytes!: number;
  @IsOptional() @IsString() @Length(1, 255) fileName?: string;
}

class MessageDto {
  @IsOptional() @IsString() @Length(0, 4000) body?: string;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => AttachmentDto) attachments?: AttachmentDto[];
}

class MessageQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @IsOptional() @IsString() before?: string;
}

class OrderConversationQuery {
  @IsOptional() @IsIn(["merchant", "courier"]) channel?: OrderChatChannel;
}

class ChatUploadStartDto {
  @IsString() @Length(1, 255) fileName!: string;
  @IsOptional() @IsString() @Length(1, 160) contentType?: string;
  @Type(() => Number) @IsInt() @Min(0) sizeBytes!: number;
  @IsOptional() @IsString() @Matches(/^[a-fA-F0-9]{64}$/) checksumSha256?: string;
}

class ChatUploadChunkDto {
  @IsString() @Length(1, 800_000) dataBase64!: string;
  @IsOptional() @IsString() @Matches(/^[a-fA-F0-9]{64}$/) checksumSha256?: string;
}

function matchesIfNoneMatch(headerValue: string | string[] | undefined, etag: string): boolean {
  if (!headerValue) return false;
  const raw = Array.isArray(headerValue) ? headerValue.join(",") : headerValue;
  const normalized = etag.replace(/^W\//, "");
  return raw.split(",").map((part) => part.trim()).some((candidate) => candidate === "*" || candidate === etag || candidate.replace(/^W\//, "") === normalized);
}

function contentDispositionHeader(fileName: string, contentType: string): string {
  const asciiFallback = fileName.replace(/[^\x20-\x7E]/g, "_").replace(/"/g, "'").slice(0, 150) || "attachment";
  const encoded = encodeURIComponent(fileName).replace(/'/g, "%27");
  const inline = /^(image\/|audio\/|video\/|application\/pdf|text\/plain|text\/csv)/.test(contentType);
  return `${inline ? "inline" : "attachment"}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

@ApiTags("chat")
@ApiBearerAuth()
@UseGuards(SessionGuard)
@UseGuards(RateLimitGuard)
@Controller("v1/conversations")
export class ChatController {
  constructor(
    private readonly service: ChatService,
    private readonly chatMedia: ChatMediaService,
  ) {}

  @Get()
  list(@Req() request: AuthenticatedRequest) {
    return this.service.list(requireUser(request).id);
  }

  @Post("orders/:orderId")
  orderConversation(
    @Req() request: AuthenticatedRequest,
    @Param("orderId", ParseUUIDPipe) orderId: string,
    @Query() query: OrderConversationQuery
  ) {
    return this.service.ensureOrderConversation(requireUser(request).id, orderId, query.channel ?? "merchant");
  }

  @Post("media/uploads")
  @RateLimit({ points: 90, durationSeconds: 60, keyPrefix: "chat-media-start" })
  startMediaUpload(@Req() request: AuthenticatedRequest, @Body() body: ChatUploadStartDto) {
    return this.chatMedia.startUpload(requireUser(request).id, body);
  }

  @Post("media/uploads/:uploadId/chunks/:chunkIndex")
  @RateLimit({ points: 600, durationSeconds: 60, keyPrefix: "chat-media-chunk" })
  uploadMediaChunk(
    @Req() request: AuthenticatedRequest,
    @Param("uploadId", ParseUUIDPipe) uploadId: string,
    @Param("chunkIndex", ParseIntPipe) chunkIndex: number,
    @Body() body: ChatUploadChunkDto,
  ) {
    return this.chatMedia.uploadChunk(requireUser(request).id, uploadId, chunkIndex, body);
  }

  @Post("media/uploads/:uploadId/complete")
  @RateLimit({ points: 120, durationSeconds: 60, keyPrefix: "chat-media-complete" })
  completeMediaUpload(@Req() request: AuthenticatedRequest, @Param("uploadId", ParseUUIDPipe) uploadId: string) {
    return this.chatMedia.completeUpload(requireUser(request).id, uploadId);
  }

  @Delete("media/uploads/:uploadId")
  abortMediaUpload(@Req() request: AuthenticatedRequest, @Param("uploadId", ParseUUIDPipe) uploadId: string) {
    return this.chatMedia.abortUpload(requireUser(request).id, uploadId);
  }

  @Get("media/:uploadId")
  @RateLimit({ points: 600, durationSeconds: 60, keyPrefix: "chat-media-download" })
  async downloadMedia(
    @Req() request: AuthenticatedRequest,
    @Param("uploadId", ParseUUIDPipe) uploadId: string,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const rawRange = request.headers.range;
    const range = Array.isArray(rawRange) ? "invalid-range" : rawRange;
    const file = await this.chatMedia.prepareDownload(requireUser(request).id, uploadId, range);
    const etag = `"chat-media-${uploadId}"`;

    reply.header("Cache-Control", "private, max-age=3600");
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Accept-Ranges", "bytes");
    reply.header("ETag", etag);
    if (!range && matchesIfNoneMatch(request.headers["if-none-match"], etag)) {
      reply.code(304);
      return reply.send();
    }
    if (file.rangeNotSatisfiable) {
      reply.code(416);
      reply.header("Content-Range", `bytes */${file.totalBytes}`);
      reply.header("Content-Length", "0");
      return new StreamableFile(Buffer.alloc(0));
    }
    if (file.partial) {
      reply.code(206);
      reply.header("Content-Range", file.contentRange ?? "");
    }
    reply.header("Content-Type", file.contentType);
    reply.header("Content-Length", String(file.sizeBytes));
    reply.header("Content-Disposition", contentDispositionHeader(file.fileName, file.contentType));
    return new StreamableFile(file.body);
  }

  @Get(":conversationId/messages")
  messages(@Req() request: AuthenticatedRequest, @Param("conversationId", ParseUUIDPipe) conversationId: string, @Query() query: MessageQuery) {
    return this.service.messages(conversationId, requireUser(request).id, query.limit ?? 50, query.before);
  }

  @Post(":conversationId/messages")
  send(@Req() request: AuthenticatedRequest, @Param("conversationId", ParseUUIDPipe) conversationId: string, @Body() body: MessageDto) {
    return this.service.send(conversationId, requireUser(request).id, body.body ?? "", body.attachments ?? []);
  }

  @Post(":conversationId/read")
  read(@Req() request: AuthenticatedRequest, @Param("conversationId", ParseUUIDPipe) conversationId: string) {
    return this.service.markRead(conversationId, requireUser(request).id);
  }

  @Post(":conversationId/delivered")
  delivered(@Req() request: AuthenticatedRequest, @Param("conversationId", ParseUUIDPipe) conversationId: string) {
    return this.service.markDelivered(conversationId, requireUser(request).id);
  }

  @Post(":conversationId/messages/:messageId/attachments")
  attachment(
    @Req() request: AuthenticatedRequest,
    @Param("conversationId", ParseUUIDPipe) conversationId: string,
    @Param("messageId", ParseUUIDPipe) messageId: string,
    @Body() body: AttachmentDto
  ) {
    return this.service.addAttachment(conversationId, messageId, requireUser(request).id, body);
  }
}

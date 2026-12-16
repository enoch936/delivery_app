import { Body, Controller, Param, ParseUUIDPipe, Post, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiCreatedResponse, ApiTags } from "@nestjs/swagger";
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, Length } from "class-validator";
import { requireUser, requestId } from "../../common/auth-context.js";
import { RateLimit, RateLimitGuard } from "../../common/rate-limit.guard.js";
import { Roles } from "../auth/roles.decorator.js";
import { RolesGuard } from "../auth/roles.guard.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { AiSuggestionsService } from "./ai-suggestions.service.js";

class ProductDraftDto {
  @IsString() @Length(2, 120) displayName!: string;
  @IsOptional() @IsString() @Length(1, 80) category?: string;
  @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) @Length(1, 160, { each: true }) features?: string[];
  @IsIn(["warm", "premium", "concise"]) tone!: string;
  @IsIn(["en", "am"]) language!: string;
}

class SupportDraftDto {
  @IsIn(["warm", "premium", "concise"]) tone!: string;
  @IsIn(["en", "am"]) language!: string;
}

@ApiTags("ai-suggestions")
@ApiBearerAuth()
@UseGuards(SessionGuard, RolesGuard, RateLimitGuard)
@Controller("v1")
export class AiSuggestionsController {
  constructor(private readonly service: AiSuggestionsService) {}

  @Post("merchant/ai/product-description-draft")
  @Roles("merchant_staff")
  @RateLimit({ points: 20, durationSeconds: 60, keyPrefix: "ai-product-draft" })
  @ApiCreatedResponse({ description: "A review-only product description draft." })
  productDraft(@Req() request: AuthenticatedRequest, @Body() body: ProductDraftDto) {
    const user = requireUser(request);
    return this.service.draftProduct(user.id, body, requestId(request));
  }

  @Post("admin/support/tickets/:ticketId/reply-draft")
  @Roles("admin", "support", "operations")
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "ai-support-draft" })
  @ApiCreatedResponse({ description: "A review-only support reply draft." })
  supportDraft(@Req() request: AuthenticatedRequest, @Param("ticketId", ParseUUIDPipe) ticketId: string, @Body() body: SupportDraftDto) {
    const user = requireUser(request);
    return this.service.draftSupportReply(user.id, ticketId, body, requestId(request));
  }
}

import { Body, Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiSecurity, ApiTags } from "@nestjs/swagger";
import { IsArray, IsInt, IsOptional, IsString, Length, Max, Min } from "class-validator";
import { Type } from "class-transformer";
import { requireUser } from "../../common/auth-context.js";
import { RateLimit, RateLimitGuard } from "../../common/rate-limit.guard.js";
import { Roles } from "../auth/roles.decorator.js";
import { RolesGuard } from "../auth/roles.guard.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { IntegrationApiKeyGuard, type IntegrationRequest } from "./integration-api-key.guard.js";
import { IntegrationsService } from "./integrations.service.js";
import { DiscoveryService } from "../discovery/discovery.service.js";
import { ReportsService } from "../reports/reports.service.js";
import { DatabaseService } from "../../database/database.service.js";

class CreateKeyDto { @IsString() @Length(2, 120) name!: string; @IsArray() @IsString({ each: true }) scopes!: string[]; }
class CreateWebhookDto { @IsString() @Length(2, 120) name!: string; @IsString() @Length(8, 500) targetUrl!: string; @IsArray() @IsString({ each: true }) eventTypes!: string[]; @IsOptional() @IsString() @Length(8, 128) secret?: string; }
class LimitQuery { @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number; }

@ApiTags("integrations")
@ApiSecurity("api-key")
@Controller("v1")
export class IntegrationsController {
  constructor(private readonly service: IntegrationsService, private readonly discovery: DiscoveryService, private readonly reports: ReportsService, private readonly database: DatabaseService) {}

  @ApiBearerAuth()
  @UseGuards(SessionGuard, RolesGuard)
  @Roles("admin")
  @Get("admin/integrations/scopes")
  scopes() { return this.service.scopes(); }

  @ApiBearerAuth()
  @UseGuards(SessionGuard, RolesGuard)
  @Roles("admin")
  @Get("admin/integrations/api-keys")
  keys() { return this.service.listKeys(); }

  @ApiBearerAuth()
  @UseGuards(SessionGuard, RolesGuard)
  @Roles("admin")
  @Post("admin/integrations/api-keys")
  createKey(@Req() request: AuthenticatedRequest, @Body() body: CreateKeyDto) { return this.service.createKey(requireUser(request).id, body); }

  @ApiBearerAuth()
  @UseGuards(SessionGuard, RolesGuard)
  @Roles("admin")
  @Post("admin/integrations/api-keys/:keyId/revoke")
  revokeKey(@Req() request: AuthenticatedRequest, @Param("keyId", ParseUUIDPipe) keyId: string) { return this.service.revokeKey(requireUser(request).id, keyId); }

  @ApiBearerAuth()
  @UseGuards(SessionGuard, RolesGuard)
  @Roles("admin")
  @Get("admin/integrations/webhooks")
  webhooks() { return this.service.listWebhooks(); }

  @ApiBearerAuth()
  @UseGuards(SessionGuard, RolesGuard)
  @Roles("admin")
  @Post("admin/integrations/webhooks")
  createWebhook(@Req() request: AuthenticatedRequest, @Body() body: CreateWebhookDto) { return this.service.createWebhook(requireUser(request).id, body); }

  @ApiBearerAuth()
  @UseGuards(SessionGuard, RolesGuard)
  @Roles("admin")
  @Post("admin/integrations/webhooks/:webhookId/disable")
  disableWebhook(@Req() request: AuthenticatedRequest, @Param("webhookId", ParseUUIDPipe) webhookId: string) { return this.service.disableWebhook(requireUser(request).id, webhookId); }

  @ApiBearerAuth()
  @UseGuards(SessionGuard, RolesGuard)
  @Roles("admin")
  @Get("admin/integrations/webhooks/deliveries")
  deliveries(@Query() query: LimitQuery) { return this.service.listDeliveries(query.limit ?? 50); }

  @ApiBearerAuth()
  @UseGuards(SessionGuard, RolesGuard)
  @Roles("admin")
  @Post("admin/integrations/webhooks/relay")
  relay() { return this.service.relayPendingEvents(); }

  @UseGuards(IntegrationApiKeyGuard, RateLimitGuard)
  @RateLimit({ points: 120, durationSeconds: 60, keyPrefix: "integration-status" })
  @Get("integrations/status")
  status(@Req() request: IntegrationRequest) { return { ok: true, integration: request.integration ?? null, version: "v1" }; }

  @UseGuards(IntegrationApiKeyGuard, RateLimitGuard)
  @RateLimit({ points: 60, durationSeconds: 60, keyPrefix: "integration-storefront" })
  @Get("integrations/storefronts/:storefrontSlug")
  storefront(@Req() request: IntegrationRequest, @Param("storefrontSlug") storefrontSlug: string) { this.requireScope(request, "storefronts:read"); return this.discovery.getStorefront(storefrontSlug); }

  @UseGuards(IntegrationApiKeyGuard, RateLimitGuard)
  @RateLimit({ points: 60, durationSeconds: 60, keyPrefix: "integration-orders" })
  @Get("integrations/orders")
  async orders(@Req() request: IntegrationRequest, @Query() query: LimitQuery) {
    this.requireScope(request, "orders:read");
    const limit = query.limit ?? 50;
    const result = await this.database.query(`SELECT id, order_number, status, payment_status, total_minor, currency, created_at, updated_at FROM orders ORDER BY created_at DESC LIMIT $1`, [limit]);
    return { items: result.rows.map((r: any) => ({ id: r.id, orderNumber: r.order_number, status: r.status, paymentStatus: r.payment_status, totalMinor: Number(r.total_minor ?? 0), currency: r.currency, createdAt: r.created_at?.toISOString?.() ?? null, updatedAt: r.updated_at?.toISOString?.() ?? null })) };
  }

  @UseGuards(IntegrationApiKeyGuard, RateLimitGuard)
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "integration-reports" })
  @Get("integrations/reports/summary")
  summary(@Req() request: IntegrationRequest) {
    this.requireScope(request, "analytics:read");
    const to = new Date();
    const from = new Date(to.getTime() - 30 * 24 * 60 * 60 * 1000);
    return this.reports.summary(from, to);
  }

  private requireScope(request: IntegrationRequest, scope: string) {
    const scopes = request.integration?.scopes ?? [];
    if (!scopes.includes(scope)) throw new ForbiddenException("API key scope is not permitted for this action.");
  }
}

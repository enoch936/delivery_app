import { Body, Controller, ForbiddenException, Get, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, MaxLength } from "class-validator";
import { requireUser } from "../../common/auth-context.js";
import { Roles } from "../auth/roles.decorator.js";
import { RolesGuard } from "../auth/roles.guard.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { hasMerchantPermission } from "../merchant/merchant.permissions.js";
import { MerchantService } from "../merchant/merchant.service.js";
import { MenuService } from "./menu.service.js";
import { RateLimit, RateLimitGuard } from "../../common/rate-limit.guard.js";

class CreateMenuQrDto {
  @IsOptional() @IsString() @MaxLength(120) label?: string;
  @IsOptional() @IsUUID() locationId?: string;
  @IsOptional() @IsIn(["pickup", "table"]) fulfillmentMode?: "pickup" | "table";
  @IsOptional() @IsString() @MaxLength(48) tableLabel?: string;
}

class UpdateMenuQrDto {
  @IsBoolean() isActive!: boolean;
}

@ApiTags("menu")
@Controller("v1/menu")
export class MenuController {
  constructor(private readonly menu: MenuService) {}

  @Get("qr/:code")
  @UseGuards(RateLimitGuard)
  @RateLimit({ points: 30, durationSeconds: 60, keyPrefix: "menu-qr-resolve" })
  resolve(@Param("code") code: string) {
    return this.menu.resolve(code);
  }
}

@ApiTags("merchant")
@ApiBearerAuth()
@UseGuards(SessionGuard, RolesGuard)
@Controller("v1/merchant/menu-qr")
export class MerchantMenuQrController {
  constructor(
    private readonly menu: MenuService,
    private readonly merchant: MerchantService
  ) {}

  @Get()
  @Roles("merchant_staff")
  async list(@Req() request: AuthenticatedRequest) {
    const user = requireUser(request);
    const membership = await this.merchant.membership(user.id);
    this.requireSettingsPermission(membership);
    return { items: await this.menu.listForMerchant(membership.merchantId) };
  }

  @Post()
  @Roles("merchant_staff")
  async create(@Req() request: AuthenticatedRequest, @Body() body: CreateMenuQrDto) {
    const user = requireUser(request);
    const membership = await this.merchant.membership(user.id);
    this.requireSettingsPermission(membership);
    const requestIdHeader = request.headers["x-request-id"];
    return this.menu.createForMerchant(user.id, { merchantId: membership.merchantId, role: membership.role }, {
      ...(body.label !== undefined ? { label: body.label } : {}),
      locationId: body.locationId ?? null,
      fulfillmentMode: body.fulfillmentMode ?? "pickup",
      ...(body.tableLabel !== undefined ? { tableLabel: body.tableLabel } : {})
    }, typeof requestIdHeader === "string" ? requestIdHeader : null);
  }

  @Patch(":id")
  @Roles("merchant_staff")
  async update(@Req() request: AuthenticatedRequest, @Param("id", ParseUUIDPipe) id: string, @Body() body: UpdateMenuQrDto) {
    const user = requireUser(request);
    const membership = await this.merchant.membership(user.id);
    this.requireSettingsPermission(membership);
    const requestIdHeader = request.headers["x-request-id"];
    return this.menu.setActive(user.id, membership.merchantId, id, body.isActive, typeof requestIdHeader === "string" ? requestIdHeader : null);
  }

  private requireSettingsPermission(membership: Readonly<{ role: "owner" | "manager" | "staff"; permissions: readonly string[] }>): void {
    if (!hasMerchantPermission(membership.role, membership.permissions, "settings:manage")) {
      throw new ForbiddenException("Your merchant role does not include this permission.");
    }
  }
}

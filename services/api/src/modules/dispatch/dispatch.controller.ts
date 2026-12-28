import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { IsOptional, IsString, IsUUID, Length } from "class-validator";
import { hashIp, requireUser, requestId } from "../../common/auth-context.js";
import { Roles } from "../auth/roles.decorator.js";
import { RolesGuard } from "../auth/roles.guard.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { DispatchService } from "./dispatch.service.js";
import { RateLimitGuard } from "../../common/rate-limit.guard.js";

class ReassignDto {
  @IsUUID() courierId!: string;
  @IsString() @Length(3, 300) reason!: string;
}

class RejectOfferDto {
  @IsOptional() @IsString() @Length(0, 300) reason?: string;
}

class ChooseCourierDto {
  @IsUUID() courierId!: string;
}

@ApiTags("dispatch")
@ApiBearerAuth()
@UseGuards(RateLimitGuard)
@Controller("v1")
@UseGuards(SessionGuard, RolesGuard)
export class DispatchController {
  constructor(private readonly service: DispatchService) {}

  @Get("admin/dispatch/orders/:orderId/candidates")
  @Roles("admin", "operations", "support")
  candidates(@Param("orderId", ParseUUIDPipe) orderId: string) {
    return this.service.findCandidates(orderId).then((items) => ({ items }));
  }

  @Post("admin/dispatch/orders/:orderId/offer")
  @Roles("admin", "operations")
  async offer(@Req() request: AuthenticatedRequest, @Param("orderId", ParseUUIDPipe) orderId: string) {
    const user = requireUser(request);
    return this.service.offerOrder({ orderId, actorUserId: user.id, requestId: requestId(request) });
  }

  @Post("admin/dispatch/orders/:orderId/reassign")
  @Roles("admin", "operations")
  async reassign(@Req() request: AuthenticatedRequest, @Param("orderId", ParseUUIDPipe) orderId: string, @Body() body: ReassignDto) {
    const user = requireUser(request);
    await this.service.reassign({ orderId, courierId: body.courierId, actorUserId: user.id, roles: user.roles, reason: body.reason, requestId: requestId(request) });
    return { reassigned: true };
  }

  @Get("orders/:orderId/couriers")
  @Roles("customer", "merchant_staff", "admin", "operations", "support")
  couriers(@Req() request: AuthenticatedRequest, @Param("orderId", ParseUUIDPipe) orderId: string) {
    const user = requireUser(request);
    return this.service.listSelectableCouriers(orderId, { userId: user.id, roles: user.roles });
  }

  @Post("orders/:orderId/courier-requests")
  @Roles("customer", "merchant_staff", "admin", "operations")
  async requestCourier(@Req() request: AuthenticatedRequest, @Param("orderId", ParseUUIDPipe) orderId: string, @Body() body: ChooseCourierDto) {
    const user = requireUser(request);
    const requestedAs = user.roles.includes("admin") || user.roles.includes("operations")
      ? "operations"
      : user.roles.includes("merchant_staff")
        ? "merchant"
        : "customer";
    return this.service.requestCourier({
      orderId,
      courierId: body.courierId,
      actorUserId: user.id,
      roles: user.roles,
      requestedAs,
      requestId: requestId(request)
    });
  }

  @Get("courier/offers")
  @Roles("courier")
  listOffers(@Req() request: AuthenticatedRequest) {
    return this.service.listOffers(requireUser(request).id);
  }

  @Post("courier/offers/:offerId/seen")
  @Roles("courier")
  async markSeen(@Req() request: AuthenticatedRequest, @Param("offerId", ParseUUIDPipe) offerId: string) {
    const user = requireUser(request);
    return this.service.markOfferSeen(user.id, offerId);
  }

  @Post("courier/offers/:offerId/accept")
  @Roles("courier")
  accept(@Req() request: AuthenticatedRequest, @Param("offerId", ParseUUIDPipe) offerId: string) {
    const user = requireUser(request);
    return this.service.acceptOffer(user.id, offerId, requestId(request));
  }

  @Post("courier/offers/:offerId/reject")
  @Roles("courier")
  async reject(@Req() request: AuthenticatedRequest, @Param("offerId", ParseUUIDPipe) offerId: string, @Body() body: RejectOfferDto) {
    const user = requireUser(request);
    await this.service.rejectOffer(user.id, offerId, body.reason, requestId(request));
    return { rejected: true };
  }
}


import { Body, Controller, Delete, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Req, UseGuards } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { Transform } from "class-transformer";
import { IsBoolean, IsIn, IsLatitude, IsLongitude, IsOptional, IsString, Length, Matches, MaxLength } from "class-validator";
import { requireUser } from "../../common/auth-context.js";
import { RateLimit, RateLimitGuard } from "../../common/rate-limit.guard.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { AddressesService } from "./addresses.service.js";

const trim = ({ value }: { value: unknown }) => (typeof value === "string" ? value.trim() : value);

class CreateAddressDto {
  @Transform(trim) @IsString() @Length(1, 40) label!: string;
  @IsOptional() @IsIn(['home', 'work', 'other', 'saved_place']) addressType?: 'home' | 'work' | 'other' | 'saved_place';
  @Transform(trim) @IsString() @Length(2, 120) recipientName!: string;
  @Transform(trim) @Matches(/^\+[1-9]\d{7,14}$/) phoneE164!: string;
  @Transform(trim) @IsString() @Length(5, 400) addressLine!: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500) deliveryInstructions?: string;
  @IsOptional() @IsLatitude() latitude?: number;
  @IsOptional() @IsLongitude() longitude?: number;
  @IsOptional() @IsBoolean() isDefault?: boolean;
}

class UpdateAddressDto {
  @IsOptional() @Transform(trim) @IsString() @Length(1, 40) label?: string;
  @IsOptional() @IsIn(['home', 'work', 'other', 'saved_place']) addressType?: 'home' | 'work' | 'other' | 'saved_place';
  @IsOptional() @Transform(trim) @IsString() @Length(2, 120) recipientName?: string;
  @IsOptional() @Transform(trim) @Matches(/^\+[1-9]\d{7,14}$/) phoneE164?: string;
  @IsOptional() @Transform(trim) @IsString() @Length(5, 400) addressLine?: string;
  @IsOptional() @Transform(trim) @IsString() @MaxLength(500) deliveryInstructions?: string | null;
  @IsOptional() @IsLatitude() latitude?: number | null;
  @IsOptional() @IsLongitude() longitude?: number | null;
  @IsOptional() @IsBoolean() isDefault?: boolean;
}

@ApiTags("addresses")
@ApiBearerAuth()
@UseGuards(SessionGuard, RateLimitGuard)
@Controller("v1/addresses")
export class AddressesController {
  constructor(private readonly service: AddressesService) {}

  @Get()
  @RateLimit({ points: 120, durationSeconds: 60 })
  list(@Req() request: AuthenticatedRequest) {
    return this.service.list(requireUser(request).id);
  }

  @Post()
  @RateLimit({ points: 30, durationSeconds: 60 })
  create(
    @Req() request: AuthenticatedRequest,
    @Body() body: CreateAddressDto,
    @Headers("x-request-id") requestId: string | undefined
  ) {
    return this.service.create(requireUser(request).id, body, requestId ?? null);
  }

  @Patch(":addressId")
  @RateLimit({ points: 60, durationSeconds: 60 })
  update(
    @Req() request: AuthenticatedRequest,
    @Param("addressId", ParseUUIDPipe) addressId: string,
    @Body() body: UpdateAddressDto,
    @Headers("x-request-id") requestId: string | undefined
  ) {
    return this.service.update(requireUser(request).id, addressId, body, requestId ?? null);
  }

  @Delete(":addressId")
  @HttpCode(HttpStatus.NO_CONTENT)
  @RateLimit({ points: 30, durationSeconds: 60 })
  async remove(
    @Req() request: AuthenticatedRequest,
    @Param("addressId", ParseUUIDPipe) addressId: string,
    @Headers("x-request-id") requestId: string | undefined
  ): Promise<void> {
    await this.service.remove(requireUser(request).id, addressId, requestId ?? null);
  }
}

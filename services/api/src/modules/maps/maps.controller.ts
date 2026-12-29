import {
  BadRequestException,
  Body,
  Controller,
  Get,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
  UseGuards
} from "@nestjs/common";
import { ApiBearerAuth, ApiOkResponse, ApiTags } from "@nestjs/swagger";
import { createHash } from "node:crypto";
import { Type } from "class-transformer";
import type { FastifyReply } from "fastify";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
  ValidateNested
} from "class-validator";
import { requireUser } from "../../common/auth-context.js";
import { RateLimit, RateLimitGuard } from "../../common/rate-limit.guard.js";
import { SessionGuard, type AuthenticatedRequest } from "../auth/session.guard.js";
import { MapsService } from "./maps.service.js";
import { MapTileDatabaseService } from "./map-tile-database.service.js";
import type { DeliveryRouteTarget, GeoPoint, RouteProfile } from "./maps.types.js";

const PROFILES = ["auto", "motorcycle", "pedestrian", "bicycle"] as const;
const DELIVERY_TARGETS = ["auto", "pickup", "dropoff"] as const;

class CoordinateDto {
  @Type(() => Number) @IsNumber() @Min(-90) @Max(90) latitude!: number;
  @Type(() => Number) @IsNumber() @Min(-180) @Max(180) longitude!: number;
}

class RouteDto {
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(25) @ValidateNested({ each: true }) @Type(() => CoordinateDto)
  locations!: CoordinateDto[];

  @IsOptional() @IsIn(PROFILES) profile?: RouteProfile;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2) alternates?: number;
  @IsOptional() @IsString() @Length(2, 8) language?: string;
}

class MatrixDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => CoordinateDto)
  sources!: CoordinateDto[];

  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ValidateNested({ each: true }) @Type(() => CoordinateDto)
  targets!: CoordinateDto[];

  @IsOptional() @IsIn(PROFILES) profile?: RouteProfile;
}

class MatchDto {
  @IsArray() @ArrayMinSize(2) @ArrayMaxSize(1000) @ValidateNested({ each: true }) @Type(() => CoordinateDto)
  shape!: CoordinateDto[];

  @IsOptional() @IsIn(PROFILES) profile?: RouteProfile;
}

class SearchDto {
  @IsString() @Length(1, 200) q!: string;
  @IsOptional() @IsString() @Length(2, 2) countryCode?: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20) limit?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(-90) @Max(90) latitude?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(-180) @Max(180) longitude?: number;
  @IsOptional() @IsString() @Length(3, 64) proximity?: string;
  @IsOptional() @IsIn(["full", "autocomplete"]) mode?: "full" | "autocomplete";
  @IsOptional() @IsString() @Length(2, 8) language?: string;
}

class ReverseDto {
  @Type(() => Number) @IsNumber() @Min(-90) @Max(90) latitude!: number;
  @Type(() => Number) @IsNumber() @Min(-180) @Max(180) longitude!: number;
  @IsOptional() @IsString() @Length(2, 8) language?: string;
}

class NearbyDto {
  @Type(() => Number) @IsNumber() @Min(-90) @Max(90) latitude!: number;
  @Type(() => Number) @IsNumber() @Min(-180) @Max(180) longitude!: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(50) @Max(20_000) radiusMeters?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @IsOptional() @IsString() kinds?: string;
}

class BuildingsQueryDto {
  @IsString() bbox!: string;
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5_000) limit?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) @Max(0.001) simplify?: number;
}

class DeliveryRouteQueryDto {
  @IsOptional() @IsIn(PROFILES) profile?: RouteProfile;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(-90) @Max(90) originLat?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(-180) @Max(180) originLng?: number;
  @IsOptional() @IsIn(DELIVERY_TARGETS) target?: DeliveryRouteTarget;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(2) alternates?: number;
  @IsOptional() @IsString() @Length(2, 8) language?: string;
}

@ApiTags("maps")
@Controller("v1/maps")
export class MapsController {
  constructor(private readonly maps: MapsService, private readonly mapTiles: MapTileDatabaseService) {}

  @Get("tiles/:z/:x/:y.pbf")
  async tile(
    @Param("z") rawZ: string,
    @Param("x") rawX: string,
    @Param("y") rawY: string,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: FastifyReply
  ) {
    const z = Number(rawZ);
    const x = Number(rawX);
    const y = Number(rawY);
    const extent = 2 ** z;
    if (!Number.isInteger(z) || z < 0 || z > 14 || !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= extent || y >= extent) {
      throw new BadRequestException("Tile coordinates are out of range.");
    }
    const tile = await this.mapTiles.tile(z, x, y);
    if (!tile) throw new NotFoundException("Map tile was not found.");
    const etag = `"${tile.etag}"`;
    response.header("Content-Type", "application/x-protobuf");
    response.header("Cache-Control", "public, max-age=86400");
    response.header("ETag", etag);
    response.header("X-Content-Type-Options", "nosniff");
    if (tile.content[0] === 0x1f && tile.content[1] === 0x8b) response.header("Content-Encoding", "gzip");
    if (request.headers["if-none-match"] === etag) {
      response.status(304);
      return undefined;
    }
    return new StreamableFile(tile.content);
  }

  @Get("fonts/:fontstack/:range.pbf")
  async glyph(
    @Param("fontstack") fontstack: string,
    @Param("range") range: string,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: FastifyReply
  ) {
    if (fontstack !== "Noto Sans Ethiopic Regular" || !/^\d{1,6}-\d{1,6}$/.test(range)) {
      throw new BadRequestException("Unsupported glyph request.");
    }
    const [startRaw, endRaw] = range.split("-");
    const start = Number(startRaw);
    const end = Number(endRaw);
    if (
      !Number.isInteger(start)
      || !Number.isInteger(end)
      || start < 0
      || start % 256 !== 0
      || end !== start + 255
      || end > 65_535
    ) {
      throw new BadRequestException("Unsupported glyph range.");
    }
    const asset = await this.mapTiles.asset(`fonts/${fontstack}/${range}.pbf`);
    if (asset) return this.sendAsset(asset, request, response);
    // Return a valid empty fontstack protobuf for Unicode blocks absent from the
    // stored font subset so MapLibre falls back to local glyph rendering cleanly
    // without logging 404 console errors for punctuation or secondary scripts.
    const empty = encodeEmptyGlyphStack(fontstack, range);
    return this.sendAsset(
      {
        content: empty,
        contentType: "application/x-protobuf",
        etag: createHash("md5").update(empty).digest("hex")
      },
      request,
      response
    );
  }

  @Get("sprites/:file")
  async sprite(
    @Param("file") file: string,
    @Req() request: AuthenticatedRequest,
    @Res({ passthrough: true }) response: FastifyReply
  ) {
    if (!/^map(?:@2x)?\.(?:json|png)$/.test(file)) throw new BadRequestException("Unsupported sprite request.");
    return this.mapAsset(`sprites/${file}`, request, response);
  }

  private async mapAsset(path: string, request: AuthenticatedRequest, response: FastifyReply) {
    const asset = await this.mapTiles.asset(path);
    if (!asset) throw new NotFoundException("Map asset was not found.");
    return this.sendAsset(asset, request, response);
  }

  private sendAsset(
    asset: Readonly<{ content: Buffer; contentType: string; etag: string }>,
    request: AuthenticatedRequest,
    response: FastifyReply
  ) {
    const etag = `"${asset.etag}"`;
    response.header("Content-Type", asset.contentType);
    response.header("Cache-Control", "public, max-age=86400");
    response.header("ETag", etag);
    response.header("X-Content-Type-Options", "nosniff");
    if (request.headers["if-none-match"] === etag) {
      response.status(304);
      return undefined;
    }
    return new StreamableFile(asset.content);
  }

  @Get("config")
  @ApiOkResponse({ description: "Map, routing, geocoding and tracking client configuration." })
  config() {
    return this.maps.config();
  }

  @Get("styles/:style/style.json")
  @ApiOkResponse({ description: "MapLibre standard vector style JSON." })
  style(@Param("style") style: string) {
    return this.maps.style(style);
  }

  @Get("search")
  @UseGuards(SessionGuard, RateLimitGuard)
  @ApiBearerAuth()
  @RateLimit({ points: 60, durationSeconds: 60, keyPrefix: "map-search" })
  async search(
    @Req() request: AuthenticatedRequest,
    @Query() query: SearchDto,
    @Res({ passthrough: true }) response: FastifyReply
  ) {
    const user = requireUser(request);
    const proximity = parseProximity(query.latitude, query.longitude, query.proximity);
    const result = await this.maps.search(query.q, query.limit ?? 10, query.countryCode, {
      userId: user.id,
      proximity,
      mode: query.mode ?? "full",
      ...(query.language ? { language: query.language } : {})
    });
    response.header("Server-Timing", `search;dur=${result.durationMs}`);
    return result;
  }

  @Get("reverse")
  @UseGuards(SessionGuard, RateLimitGuard)
  @ApiBearerAuth()
  @RateLimit({ points: 60, durationSeconds: 60, keyPrefix: "map-reverse" })
  async reverse(@Query() query: ReverseDto, @Res({ passthrough: true }) response: FastifyReply) {
    const result = await this.maps.reverse(query.latitude, query.longitude, query.language);
    response.header("Server-Timing", `reverse;dur=${result.durationMs}`);
    return result;
  }

  @Post("route")
  @UseGuards(SessionGuard)
  @ApiBearerAuth()
  route(@Body() body: RouteDto) {
    return this.maps.route({
      locations: body.locations.map(toPoint),
      profile: body.profile ?? "auto",
      alternates: body.alternates ?? 0,
      language: body.language ?? "en"
    });
  }

  @Post("matrix")
  @UseGuards(SessionGuard)
  @ApiBearerAuth()
  matrix(@Body() body: MatrixDto) {
    return this.maps.matrix({
      sources: body.sources.map(toPoint),
      targets: body.targets.map(toPoint),
      profile: body.profile ?? "auto"
    });
  }

  @Post("match")
  @UseGuards(SessionGuard)
  @ApiBearerAuth()
  match(@Body() body: MatchDto) {
    return this.maps.match({ shape: body.shape.map(toPoint), profile: body.profile ?? "auto" });
  }

  @Get("buildings")
  @UseGuards(SessionGuard)
  @ApiBearerAuth()
  buildings(@Query() query: BuildingsQueryDto) {
    const parts = query.bbox.split(",").map(Number);
    if (parts.length !== 4 || parts.some((value) => !Number.isFinite(value))) {
      throw new BadRequestException("bbox must be minLng,minLat,maxLng,maxLat.");
    }
    const [minLng, minLat, maxLng, maxLat] = parts as [number, number, number, number];
    if (minLng < -180 || maxLng > 180 || minLat < -90 || maxLat > 90) {
      throw new BadRequestException("bbox coordinates are out of range.");
    }
    return this.maps.buildings([minLng, minLat, maxLng, maxLat], query.limit ?? 2_000, query.simplify ?? 0.00002);
  }

  @Get("nearby")
  @UseGuards(SessionGuard)
  @ApiBearerAuth()
  nearby(@Query() query: NearbyDto) {
    const allowed = new Set(["merchant", "building", "access_point"]);
    const kinds = (query.kinds ?? "merchant,access_point")
      .split(",")
      .map((kind) => kind.trim())
      .filter((kind) => allowed.has(kind)) as ("merchant" | "building" | "access_point")[];
    if (kinds.length === 0) throw new BadRequestException("kinds must include merchant, building or access_point.");
    return this.maps.nearby({
      latitude: query.latitude,
      longitude: query.longitude,
      radiusMeters: query.radiusMeters ?? 1_000,
      limit: query.limit ?? 50,
      kinds
    });
  }
}

@ApiTags("deliveries")
@ApiBearerAuth()
@UseGuards(SessionGuard)
@Controller("v1/deliveries")
export class DeliveryMapsController {
  constructor(private readonly maps: MapsService) {}

  @Get(":orderId/route")
  @ApiOkResponse({ description: "Server-calculated delivery route for an accessible delivery." })
  route(
    @Req() request: AuthenticatedRequest,
    @Param("orderId", ParseUUIDPipe) orderId: string,
    @Query() query: DeliveryRouteQueryDto
  ) {
    const hasLat = typeof query.originLat === "number";
    const hasLng = typeof query.originLng === "number";
    if (hasLat !== hasLng) {
      throw new BadRequestException("Both originLat and originLng are required when specifying an origin.");
    }
    const user = requireUser(request);
    return this.maps.deliveryRoute(
      orderId,
      { userId: user.id, roles: user.roles },
      {
        ...(hasLat && hasLng ? { origin: { latitude: query.originLat!, longitude: query.originLng! } } : {}),
        ...(query.profile ? { profile: query.profile } : {}),
        ...(query.target ? { target: query.target } : {}),
        ...(query.alternates !== undefined ? { alternates: query.alternates } : {}),
        ...(query.language ? { language: query.language } : {})
      }
    );
  }
}

function toPoint(point: CoordinateDto): GeoPoint {
  return { latitude: point.latitude, longitude: point.longitude };
}

function parseProximity(latitude?: number, longitude?: number, raw?: string): GeoPoint | null {
  if (typeof latitude === "number" && typeof longitude === "number") {
    return { latitude, longitude };
  }
  if (typeof latitude === "number" || typeof longitude === "number") {
    throw new BadRequestException("Both latitude and longitude are required for proximity bias.");
  }
  if (!raw) return null;
  const parts = raw.split(",").map((part) => Number(part.trim()));
  if (parts.length !== 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) {
    throw new BadRequestException("proximity must be formatted as latitude,longitude.");
  }
  const [lat, lng] = parts as [number, number];
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new BadRequestException("proximity coordinates are out of range.");
  }
  return { latitude: lat, longitude: lng };
}

function encodeVarint(value: number): Buffer {
  const bytes: number[] = [];
  let n = value;
  while (n >= 0x80) {
    bytes.push((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  bytes.push(n);
  return Buffer.from(bytes);
}

export function encodeEmptyGlyphStack(fontstack: string, range: string): Buffer {
  const nameBytes = Buffer.from(fontstack, "utf8");
  const rangeBytes = Buffer.from(range, "utf8");
  const stackBody = Buffer.concat([
    Buffer.from([0x0a]),
    encodeVarint(nameBytes.length),
    nameBytes,
    Buffer.from([0x12]),
    encodeVarint(rangeBytes.length),
    rangeBytes
  ]);
  return Buffer.concat([Buffer.from([0x0a]), encodeVarint(stackBody.length), stackBody]);
}

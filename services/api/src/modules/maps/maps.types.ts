export type MapStyleName = "standard" | "dark";

export type MapSearchMode = "full" | "autocomplete";

export type MapSearchItemType =
  | "saved_address"
  | "merchant"
  | "building"
  | "access_point"
  | "place";

export type MapSearchItem = Readonly<{
  id: string;
  primaryText: string;
  secondaryText: string;
  formattedAddress: string;
  latitude: number;
  longitude: number;
  type: MapSearchItemType;
  category: string | null;
  source: string;
  distanceMeters: number | null;
  confidence: number;
  boundingBox?: readonly [number, number, number, number] | null;
}>;

export type MapSearchResponse = Readonly<{
  results: MapSearchItem[];
  provider: string;
  geocodingProvider: string;
  cached: boolean;
  mode: MapSearchMode;
  count: number;
  durationMs: number;
}>;

export type MapRuntimeSettings = Readonly<{
  tilesUrlTemplate: string | undefined;
  glyphsUrl: string | undefined;
  spriteUrl: string | undefined;
  attribution: string;
  buildingsSourceLayer: string;
}>;

export type GeoPoint = Readonly<{
  latitude: number;
  longitude: number;
}>;

export type RouteProfile = "auto" | "motorcycle" | "pedestrian" | "bicycle";

export type RouteManeuver = Readonly<{
  instruction: string;
  spokenInstruction: string;
  type: number;
  streetNames: readonly string[];
  distanceMeters: number;
  durationSeconds: number;
  beginShapeIndex: number;
  endShapeIndex: number;
  roundaboutExit: number | null;
}>;

export type RouteLeg = Readonly<{
  distanceMeters: number;
  durationSeconds: number;
  maneuvers: readonly RouteManeuver[];
}>;

export type RouteResult = Readonly<{
  provider: "valhalla" | "estimate";
  profile: RouteProfile;
  distanceMeters: number;
  durationSeconds: number;
  geometry: Readonly<{ type: "LineString"; coordinates: readonly (readonly [number, number])[] }>;
  legs: readonly RouteLeg[];
  alternatives: readonly Readonly<{
    distanceMeters: number;
    durationSeconds: number;
    geometry: Readonly<{ type: "LineString"; coordinates: readonly (readonly [number, number])[] }>;
  }>[];
  fallback?: boolean;
  fallbackReason?: string;
}>;

export type DeliveryRouteTarget = "auto" | "pickup" | "dropoff";

export type DeliveryRouteOptions = Readonly<{
  origin?: GeoPoint;
  profile?: RouteProfile;
  target?: DeliveryRouteTarget;
  alternates?: number;
  language?: string;
}>;

export function mapProfileFromVehicleType(vehicleType: string | null | undefined): RouteProfile {
  switch ((vehicleType ?? "").trim().toLowerCase()) {
    case "walking":
    case "foot":
    case "pedestrian":
      return "pedestrian";
    case "bicycle":
    case "bike":
      return "bicycle";
    case "motorcycle":
    case "motorbike":
    case "scooter":
      return "motorcycle";
    default:
      return "auto";
  }
}

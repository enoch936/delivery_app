export type Coordinates = Readonly<{ latitude: number; longitude: number }>;

const EARTH_RADIUS_METERS = 6_371_000;

/** Great-circle distance in meters between two WGS84 coordinates. */
export function haversineMeters(from: Coordinates, to: Coordinates): number {
  assertCoordinates(from);
  assertCoordinates(to);
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const latitudeDelta = radians(to.latitude - from.latitude);
  const longitudeDelta = radians(to.longitude - from.longitude);
  const latitude1 = radians(from.latitude);
  const latitude2 = radians(to.latitude);
  const a = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(latitude1) * Math.cos(latitude2) * Math.sin(longitudeDelta / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.sqrt(Math.min(1, a)));
}

export function estimateDistanceMeters(points: readonly Coordinates[], detourFactor: number): number {
  if (!Number.isFinite(detourFactor) || detourFactor < 1) {
    throw new RangeError("The route detour factor must be a finite number of at least 1.");
  }
  if (points.length < 2) throw new RangeError("At least two coordinates are required to estimate a route.");
  let straightLineMeters = 0;
  for (let index = 1; index < points.length; index += 1) {
    straightLineMeters += haversineMeters(points[index - 1]!, points[index]!);
  }
  return Math.round(straightLineMeters * detourFactor);
}

export function estimateDurationSeconds(distanceMeters: number, averageSpeedKph: number): number {
  if (!Number.isFinite(distanceMeters) || distanceMeters < 0) {
    throw new RangeError("Distance must be a finite non-negative number.");
  }
  if (!Number.isFinite(averageSpeedKph) || averageSpeedKph <= 0) {
    throw new RangeError("Average speed must be a finite positive number.");
  }
  return Math.round(distanceMeters / (averageSpeedKph * 1_000 / 3_600));
}

function assertCoordinates(point: Coordinates): void {
  if (
    !Number.isFinite(point.latitude) || point.latitude < -90 || point.latitude > 90
    || !Number.isFinite(point.longitude) || point.longitude < -180 || point.longitude > 180
  ) {
    throw new RangeError("Coordinates must be valid latitude and longitude values.");
  }
}

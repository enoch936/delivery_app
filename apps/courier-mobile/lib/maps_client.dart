import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:maplibre_gl/maplibre_gl.dart';
import 'package:url_launcher/url_launcher.dart';

typedef MapGetFn = Future<dynamic> Function(String path);
typedef MapPostFn = Future<dynamic> Function(String path, Object? body);
typedef UriLaunchFn = Future<bool> Function(Uri uri);

const LatLng defaultMapFallbackCenter = LatLng(9.0192, 38.7578);
const String defaultMapStylePath = '/api/v1/maps/styles/standard/style.json';

/// Shared routing profile matching the backend maps interface (`auto | motorcycle | pedestrian | bicycle`).
enum MapProfile {
  auto('auto', 'driving', 'd', 25.0),
  motorcycle('motorcycle', 'driving', 'd', 30.0),
  bicycle('bicycle', 'bicycling', 'b', 15.0),
  pedestrian('pedestrian', 'walking', 'w', 5.0);

  const MapProfile(
    this.apiValue,
    this.googleTravelMode,
    this.googleAndroidMode,
    this.defaultSpeedKph,
  );

  final String apiValue;
  final String googleTravelMode;
  final String googleAndroidMode;
  final double defaultSpeedKph;
}

MapProfile mapProfileFromVehicleType(String? vehicleType) {
  switch ((vehicleType ?? '').trim().toLowerCase()) {
    case 'walking':
    case 'foot':
    case 'pedestrian':
      return MapProfile.pedestrian;
    case 'bicycle':
    case 'bike':
      return MapProfile.bicycle;
    case 'motorcycle':
    case 'motorbike':
    case 'scooter':
      return MapProfile.motorcycle;
    default:
      return MapProfile.auto;
  }
}

MapProfile mapProfileFromApi(String? profile) {
  switch ((profile ?? '').trim().toLowerCase()) {
    case 'pedestrian':
      return MapProfile.pedestrian;
    case 'bicycle':
      return MapProfile.bicycle;
    case 'motorcycle':
      return MapProfile.motorcycle;
    default:
      return MapProfile.auto;
  }
}

double haversineMeters(LatLng a, LatLng b) {
  const earthRadius = 6371000.0;
  final lat1 = a.latitude * math.pi / 180;
  final lat2 = b.latitude * math.pi / 180;
  final deltaLat = (b.latitude - a.latitude) * math.pi / 180;
  final deltaLng = (b.longitude - a.longitude) * math.pi / 180;
  final h =
      math.sin(deltaLat / 2) * math.sin(deltaLat / 2) +
      math.cos(lat1) *
          math.cos(lat2) *
          math.sin(deltaLng / 2) *
          math.sin(deltaLng / 2);
  return 2 * earthRadius * math.asin(math.sqrt(h.clamp(0.0, 1.0)));
}

double bearingDegrees(LatLng from, LatLng to) {
  final lat1 = from.latitude * math.pi / 180;
  final lat2 = to.latitude * math.pi / 180;
  final deltaLng = (to.longitude - from.longitude) * math.pi / 180;
  final y = math.sin(deltaLng) * math.cos(lat2);
  final x =
      math.cos(lat1) * math.sin(lat2) -
      math.sin(lat1) * math.cos(lat2) * math.cos(deltaLng);
  final degrees = math.atan2(y, x) * 180 / math.pi;
  return (degrees + 360) % 360;
}

String compassCardinal(double bearing) {
  const directions = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  final normalized = ((bearing % 360) + 360) % 360;
  return directions[((normalized + 22.5) ~/ 45) % 8];
}

String formatDistanceMeters(double? meters) {
  if (meters == null || !meters.isFinite || meters < 0) return '—';
  if (meters < 1000) return '${meters.round()} m';
  final km = meters / 1000;
  return '${km.toStringAsFixed(km < 10 ? 1 : 0)} km';
}

String formatDurationSeconds(int? seconds) {
  if (seconds == null || seconds < 0) return '—';
  final minutes = math.max(1, (seconds / 60).round());
  if (minutes < 60) return '$minutes min';
  final hours = minutes ~/ 60;
  final remaining = minutes % 60;
  return remaining == 0 ? '$hours h' : '$hours h $remaining min';
}

String formatEtaClock(DateTime eta) {
  final local = eta.toLocal();
  final hh = local.hour.toString().padLeft(2, '0');
  final mm = local.minute.toString().padLeft(2, '0');
  return '$hh:$mm';
}

String resolveAbsoluteMapStyleUrl(String stylePath, String apiBaseUrl) {
  final parsed = Uri.tryParse(stylePath);
  if (parsed != null && parsed.hasScheme) return stylePath;
  final base = Uri.parse(apiBaseUrl);
  final normalizedPath = stylePath.startsWith('/') ? stylePath : '/$stylePath';
  return base.replace(path: normalizedPath, query: null, fragment: null).toString();
}

Map<String, dynamic> _asMap(Object? value) =>
    value is Map ? Map<String, dynamic>.from(value) : <String, dynamic>{};

List<dynamic> _asList(Object? value) => value is List ? value : const [];

double? _asDouble(Object? value) => value is num ? value.toDouble() : null;

int? _asInt(Object? value) => value is num ? value.round() : null;

class MapConfig {
  const MapConfig({
    required this.defaultStyle,
    required this.styleUrls,
    required this.routingProvider,
    required this.routingMode,
    required this.routingAvailable,
    required this.roadRouting,
    required this.searchAvailable,
    required this.detourFactor,
  });

  factory MapConfig.fallback() => const MapConfig(
    defaultStyle: 'standard',
    styleUrls: {'standard': defaultMapStylePath},
    routingProvider: 'estimate',
    routingMode: 'estimate',
    routingAvailable: false,
    roadRouting: false,
    searchAvailable: false,
    detourFactor: 1.3,
  );

  factory MapConfig.fromJson(Map<String, dynamic> json) {
    final stylesRaw = _asMap(json['styleUrls']);
    final styleUrls = <String, String>{
      for (final entry in stylesRaw.entries)
        if (entry.value != null) entry.key: entry.value.toString(),
    };
    if (styleUrls.isEmpty) {
      styleUrls['standard'] = defaultMapStylePath;
    }
    final routing = _asMap(json['routing']);
    final capabilities = _asMap(json['capabilities']);
    final provider = routing['provider']?.toString() ?? 'estimate';
    final roadRouting = routing['roadRouting'] == true ||
        (provider == 'valhalla' && routing['available'] == true);
    final detourRaw = _asDouble(routing['detourFactor']);
    return MapConfig(
      defaultStyle: json['defaultStyle']?.toString() ?? 'standard',
      styleUrls: styleUrls,
      routingProvider: provider,
      routingMode: routing['mode']?.toString() ??
          (roadRouting ? 'valhalla' : 'estimate'),
      routingAvailable: routing['available'] == true ||
          capabilities['routing'] == true,
      roadRouting: roadRouting,
      searchAvailable: capabilities['search'] == true,
      detourFactor: detourRaw != null && detourRaw >= 1.0 ? detourRaw : 1.3,
    );
  }

  final String defaultStyle;
  final Map<String, String> styleUrls;
  final String routingProvider;
  final String routingMode;
  final bool routingAvailable;
  final bool roadRouting;
  final bool searchAvailable;
  final double detourFactor;

  String styleUrl(String apiBaseUrl) {
    final path =
        styleUrls[defaultStyle] ??
        styleUrls['standard'] ??
        defaultMapStylePath;
    return resolveAbsoluteMapStyleUrl(path, apiBaseUrl);
  }
}

class RouteManeuver {
  const RouteManeuver({
    required this.instruction,
    required this.spokenInstruction,
    required this.type,
    required this.streetNames,
    required this.distanceMeters,
    required this.durationSeconds,
    required this.beginShapeIndex,
    required this.endShapeIndex,
    this.roundaboutExit,
  });

  factory RouteManeuver.fromJson(Map<String, dynamic> json) {
    return RouteManeuver(
      instruction: json['instruction']?.toString() ?? '',
      spokenInstruction:
          json['spokenInstruction']?.toString() ??
          json['instruction']?.toString() ??
          '',
      type: _asInt(json['type']) ?? 0,
      streetNames: _asList(json['streetNames'])
          .map((item) => item.toString())
          .where((item) => item.isNotEmpty)
          .toList(),
      distanceMeters: _asDouble(json['distanceMeters']) ?? 0,
      durationSeconds: _asInt(json['durationSeconds']) ?? 0,
      beginShapeIndex: _asInt(json['beginShapeIndex']) ?? 0,
      endShapeIndex: _asInt(json['endShapeIndex']) ?? 0,
      roundaboutExit: _asInt(json['roundaboutExit']),
    );
  }

  final String instruction;
  final String spokenInstruction;
  final int type;
  final List<String> streetNames;
  final double distanceMeters;
  final int durationSeconds;
  final int beginShapeIndex;
  final int endShapeIndex;
  final int? roundaboutExit;
}

class RouteLeg {
  const RouteLeg({
    required this.distanceMeters,
    required this.durationSeconds,
    required this.maneuvers,
  });

  factory RouteLeg.fromJson(Map<String, dynamic> json) {
    return RouteLeg(
      distanceMeters: _asDouble(json['distanceMeters']) ?? 0,
      durationSeconds: _asInt(json['durationSeconds']) ?? 0,
      maneuvers: _asList(json['maneuvers'])
          .map((item) => RouteManeuver.fromJson(_asMap(item)))
          .toList(),
    );
  }

  final double distanceMeters;
  final int durationSeconds;
  final List<RouteManeuver> maneuvers;
}

class RouteAlternative {
  const RouteAlternative({
    required this.distanceMeters,
    required this.durationSeconds,
    required this.geometry,
  });

  factory RouteAlternative.fromJson(Map<String, dynamic> json) {
    return RouteAlternative(
      distanceMeters: _asDouble(json['distanceMeters']) ?? 0,
      durationSeconds: _asInt(json['durationSeconds']) ?? 0,
      geometry: _parseLineString(json['geometry']),
    );
  }

  final double distanceMeters;
  final int durationSeconds;
  final List<LatLng> geometry;
}

class CalculatedRoute {
  const CalculatedRoute({
    required this.provider,
    required this.profile,
    required this.distanceMeters,
    required this.durationSeconds,
    required this.geometry,
    required this.legs,
    required this.alternatives,
    this.fallback = false,
    this.fallbackReason,
    this.etaAt,
    this.legKind,
  });

  factory CalculatedRoute.fromApiJson(
    Map<String, dynamic> json, {
    String? etaAtIso,
    String? legKind,
  }) {
    final legs = _asList(json['legs'])
        .map((item) => RouteLeg.fromJson(_asMap(item)))
        .toList();
    final alternatives = _asList(json['alternatives'])
        .map((item) => RouteAlternative.fromJson(_asMap(item)))
        .where((alt) => alt.geometry.length >= 2)
        .toList();
    final durationSeconds = _asInt(json['durationSeconds']) ?? 0;
    final parsedEta = etaAtIso == null ? null : DateTime.tryParse(etaAtIso);
    return CalculatedRoute(
      provider: json['provider']?.toString() ?? 'estimate',
      profile: mapProfileFromApi(json['profile']?.toString()),
      distanceMeters: _asDouble(json['distanceMeters']) ?? 0,
      durationSeconds: durationSeconds,
      geometry: _parseLineString(json['geometry']),
      legs: legs,
      alternatives: alternatives,
      fallback: json['fallback'] == true,
      fallbackReason: json['fallbackReason']?.toString(),
      etaAt: parsedEta,
      legKind: legKind,
    );
  }

  factory CalculatedRoute.localEstimate({
    required List<LatLng> locations,
    MapProfile profile = MapProfile.auto,
    double detourFactor = 1.3,
    String? fallbackReason = 'offline_estimate',
    DateTime? now,
  }) {
    var straightLine = 0.0;
    for (var i = 1; i < locations.length; i++) {
      straightLine += haversineMeters(locations[i - 1], locations[i]);
    }
    final distance = (straightLine * detourFactor).roundToDouble();
    final speedMps = profile.defaultSpeedKph * 1000 / 3600;
    final duration = speedMps > 0 ? (distance / speedMps).round() : 0;
    final baseTime = now ?? DateTime.now();
    return CalculatedRoute(
      provider: 'local_estimate',
      profile: profile,
      distanceMeters: distance,
      durationSeconds: duration,
      geometry: List<LatLng>.unmodifiable(locations),
      legs: [
        RouteLeg(
          distanceMeters: distance,
          durationSeconds: duration,
          maneuvers: const [],
        ),
      ],
      alternatives: const [],
      fallback: true,
      fallbackReason: fallbackReason,
      etaAt: baseTime.add(Duration(seconds: duration)),
    );
  }

  final String provider;
  final MapProfile profile;
  final double distanceMeters;
  final int durationSeconds;
  final List<LatLng> geometry;
  final List<RouteLeg> legs;
  final List<RouteAlternative> alternatives;
  final bool fallback;
  final String? fallbackReason;
  final DateTime? etaAt;
  final String? legKind;

  bool get isRoadRoute => provider == 'valhalla';
  bool get isEstimate => provider != 'valhalla';
  bool get isOfflineFallback => provider == 'local_estimate';

  List<RouteManeuver> get allManeuvers => [
    for (final leg in legs) ...leg.maneuvers,
  ];
}

List<LatLng> _parseLineString(Object? value) {
  final map = _asMap(value);
  final rawCoords = _asList(map['coordinates']);
  final points = <LatLng>[];
  for (final entry in rawCoords) {
    if (entry is List && entry.length >= 2) {
      final lng = _asDouble(entry[0]);
      final lat = _asDouble(entry[1]);
      if (lat != null && lng != null && lat.isFinite && lng.isFinite) {
        points.add(LatLng(lat, lng));
      }
    }
  }
  return points;
}

class NavigationProgress {
  const NavigationProgress({
    required this.snappedPoint,
    required this.snappedSegmentIndex,
    required this.crossTrackMeters,
    required this.remainingMeters,
    required this.remainingSeconds,
    required this.etaAt,
    required this.completedGeometry,
    required this.remainingGeometry,
    required this.bearingToDestinationDegrees,
    required this.bearingCardinal,
    required this.distanceToDestinationMeters,
    required this.isOffRoute,
    required this.hasArrived,
    this.nextManeuver,
    this.distanceToNextManeuverMeters,
  });

  final LatLng snappedPoint;
  final int snappedSegmentIndex;
  final double crossTrackMeters;
  final double remainingMeters;
  final int remainingSeconds;
  final DateTime etaAt;
  final List<LatLng> completedGeometry;
  final List<LatLng> remainingGeometry;
  final double bearingToDestinationDegrees;
  final String bearingCardinal;
  final double distanceToDestinationMeters;
  final bool isOffRoute;
  final bool hasArrived;
  final RouteManeuver? nextManeuver;
  final double? distanceToNextManeuverMeters;
}

NavigationProgress computeNavigationProgress({
  required CalculatedRoute route,
  required LatLng current,
  required LatLng destination,
  double detourFactor = 1.3,
  double offRouteThresholdMeters = 60,
  double arrivalThresholdMeters = 40,
  DateTime? now,
}) {
  final clock = now ?? DateTime.now();
  final straightToDest = haversineMeters(current, destination);
  final bearing = bearingDegrees(current, destination);
  final cardinal = compassCardinal(bearing);
  final hasArrived = straightToDest <= arrivalThresholdMeters;

  final geometry = route.geometry;
  if (geometry.length < 2) {
    final estMeters = route.isEstimate ? straightToDest * detourFactor : straightToDest;
    final speedMps = route.profile.defaultSpeedKph * 1000 / 3600;
    final estSeconds = speedMps > 0 ? (estMeters / speedMps).round() : 0;
    return NavigationProgress(
      snappedPoint: current,
      snappedSegmentIndex: 0,
      crossTrackMeters: 0,
      remainingMeters: estMeters,
      remainingSeconds: estSeconds,
      etaAt: clock.add(Duration(seconds: estSeconds)),
      completedGeometry: const [],
      remainingGeometry: [current, destination],
      bearingToDestinationDegrees: bearing,
      bearingCardinal: cardinal,
      distanceToDestinationMeters: straightToDest,
      isOffRoute: false,
      hasArrived: hasArrived,
    );
  }

  var bestIndex = 0;
  var bestCrossTrack = double.infinity;
  var bestPoint = geometry.first;

  for (var i = 0; i < geometry.length - 1; i++) {
    final projection = _projectOntoSegment(current, geometry[i], geometry[i + 1]);
    if (projection.distanceMeters < bestCrossTrack) {
      bestCrossTrack = projection.distanceMeters;
      bestIndex = i;
      bestPoint = projection.point;
    }
  }

  final completed = <LatLng>[
    for (var i = 0; i <= bestIndex; i++) geometry[i],
    bestPoint,
  ];
  final remaining = <LatLng>[
    bestPoint,
    for (var i = bestIndex + 1; i < geometry.length; i++) geometry[i],
  ];

  double remainingMeters;
  if (route.isEstimate && geometry.length == 2) {
    remainingMeters = straightToDest * detourFactor;
  } else {
    remainingMeters = 0;
    for (var i = 1; i < remaining.length; i++) {
      remainingMeters += haversineMeters(remaining[i - 1], remaining[i]);
    }
    if (route.isEstimate && remainingMeters > 0) {
      final fullStraight = _polylineLengthMeters(geometry);
      if (fullStraight > 0) {
        remainingMeters = remainingMeters * (route.distanceMeters / fullStraight);
      }
    }
  }

  int remainingSeconds;
  if (route.distanceMeters > 0 && route.durationSeconds > 0) {
    remainingSeconds =
        ((remainingMeters / route.distanceMeters) * route.durationSeconds)
            .round()
            .clamp(0, 86400);
  } else {
    final speedMps = route.profile.defaultSpeedKph * 1000 / 3600;
    remainingSeconds = speedMps > 0 ? (remainingMeters / speedMps).round() : 0;
  }

  RouteManeuver? nextManeuver;
  double? distanceToManeuver;
  final maneuvers = route.allManeuvers;
  if (maneuvers.isNotEmpty) {
    RouteManeuver? upcoming;
    for (final maneuver in maneuvers) {
      if (maneuver.beginShapeIndex > bestIndex) {
        upcoming = maneuver;
        break;
      }
    }
    nextManeuver = upcoming ?? maneuvers.last;
    final targetIdx = nextManeuver.beginShapeIndex.clamp(0, geometry.length - 1);
    if (targetIdx <= bestIndex) {
      distanceToManeuver = 0;
    } else {
      var dist = haversineMeters(bestPoint, geometry[bestIndex + 1]);
      for (var i = bestIndex + 1; i < targetIdx; i++) {
        dist += haversineMeters(geometry[i], geometry[i + 1]);
      }
      distanceToManeuver = dist;
    }
  }

  final isOffRoute =
      !hasArrived &&
      geometry.length >= 3 &&
      bestCrossTrack > offRouteThresholdMeters;

  return NavigationProgress(
    snappedPoint: bestPoint,
    snappedSegmentIndex: bestIndex,
    crossTrackMeters: bestCrossTrack,
    remainingMeters: remainingMeters,
    remainingSeconds: remainingSeconds,
    etaAt: clock.add(Duration(seconds: remainingSeconds)),
    completedGeometry: completed,
    remainingGeometry: remaining,
    bearingToDestinationDegrees: bearing,
    bearingCardinal: cardinal,
    distanceToDestinationMeters: straightToDest,
    isOffRoute: isOffRoute,
    hasArrived: hasArrived,
    nextManeuver: nextManeuver,
    distanceToNextManeuverMeters: distanceToManeuver,
  );
}

double _polylineLengthMeters(List<LatLng> points) {
  var total = 0.0;
  for (var i = 1; i < points.length; i++) {
    total += haversineMeters(points[i - 1], points[i]);
  }
  return total;
}

({LatLng point, double distanceMeters}) _projectOntoSegment(
  LatLng p,
  LatLng a,
  LatLng b,
) {
  const metersPerDegLat = 111320.0;
  final cosLat = math.cos(p.latitude * math.pi / 180).clamp(0.01, 1.0);
  final metersPerDegLng = metersPerDegLat * cosLat;

  final ax = (a.longitude - p.longitude) * metersPerDegLng;
  final ay = (a.latitude - p.latitude) * metersPerDegLat;
  final bx = (b.longitude - p.longitude) * metersPerDegLng;
  final by = (b.latitude - p.latitude) * metersPerDegLat;
  final dx = bx - ax;
  final dy = by - ay;
  final lenSq = dx * dx + dy * dy;
  if (lenSq == 0) {
    return (point: a, distanceMeters: math.sqrt(ax * ax + ay * ay));
  }
  final t = (-(ax * dx + ay * dy) / lenSq).clamp(0.0, 1.0);
  final px = ax + t * dx;
  final py = ay + t * dy;
  final lat = a.latitude + t * (b.latitude - a.latitude);
  final lng = a.longitude + t * (b.longitude - a.longitude);
  return (point: LatLng(lat, lng), distanceMeters: math.sqrt(px * px + py * py));
}

/// Shared courier maps client sitting behind the backend Item 20 maps interface.
class MapsClient {
  MapsClient({
    required this.get,
    required this.post,
    required this.apiBaseUrl,
  });

  final MapGetFn get;
  final MapPostFn post;
  final String apiBaseUrl;

  MapConfig? _cachedConfig;

  Future<MapConfig> getConfig({bool forceRefresh = false}) async {
    if (!forceRefresh && _cachedConfig != null) return _cachedConfig!;
    try {
      final raw = _asMap(await get('/v1/maps/config'));
      final parsed = MapConfig.fromJson(raw);
      _cachedConfig = parsed;
      return parsed;
    } catch (_) {
      return _cachedConfig ?? MapConfig.fallback();
    }
  }

  Future<LatLng?> searchFirst(String query) async {
    final trimmed = query.trim();
    if (trimmed.isEmpty) return null;
    final raw = _asMap(
      await get('/v1/maps/search?q=${Uri.encodeQueryComponent(trimmed)}&limit=1'),
    );
    final rows = _asList(raw['results']);
    if (rows.isEmpty) return null;
    final first = _asMap(rows.first);
    final lat = _asDouble(first['latitude']);
    final lng = _asDouble(first['longitude']);
    if (lat == null || lng == null) return null;
    return LatLng(lat, lng);
  }

  /// Calculates a route for an order through `/v1/deliveries/:orderId/route`,
  /// falling back to `POST /v1/maps/route` if an older API ignores `origin`.
  Future<CalculatedRoute> fetchDeliveryRoute({
    required String orderId,
    LatLng? origin,
    LatLng? destination,
    MapProfile? profile,
    String target = 'auto',
    int alternates = 1,
    String language = 'en',
    double detourFactor = 1.3,
  }) async {
    final params = <String, String>{
      'target': target,
      'alternates': '$alternates',
      'language': language,
    };
    if (profile != null) params['profile'] = profile.apiValue;
    if (origin != null) {
      params['originLat'] = origin.latitude.toStringAsFixed(6);
      params['originLng'] = origin.longitude.toStringAsFixed(6);
    }
    final query = Uri(queryParameters: params).query;
    try {
      final raw = _asMap(await get('/v1/deliveries/$orderId/route?$query'));
      final routeJson = _asMap(raw['route']);
      final serverEchoedOrigin = raw['origin'] is Map;
      if (raw['available'] == true &&
          routeJson.isNotEmpty &&
          (origin == null || serverEchoedOrigin)) {
        final parsed = CalculatedRoute.fromApiJson(
          routeJson,
          etaAtIso: raw['etaAt']?.toString(),
          legKind: raw['leg']?.toString(),
        );
        if (parsed.geometry.length >= 2) return parsed;
      }
      if (origin != null && destination != null) {
        return await calculateRoute(
          locations: [origin, destination],
          profile: profile ?? mapProfileFromApi(raw['profile']?.toString()),
          alternates: alternates,
          language: language,
          detourFactor: detourFactor,
        );
      }
    } catch (_) {
      if (origin != null && destination != null) {
        return calculateRoute(
          locations: [origin, destination],
          profile: profile ?? MapProfile.auto,
          alternates: alternates,
          language: language,
          detourFactor: detourFactor,
        );
      }
    }
    if (origin != null && destination != null) {
      return CalculatedRoute.localEstimate(
        locations: [origin, destination],
        profile: profile ?? MapProfile.auto,
        detourFactor: detourFactor,
      );
    }
    return CalculatedRoute.localEstimate(
      locations: const [],
      profile: profile ?? MapProfile.auto,
      detourFactor: detourFactor,
      fallbackReason: 'route_unavailable',
    );
  }

  /// Calculates a route across `[origin, ..., destination]` via `POST /v1/maps/route`,
  /// falling back to a labelled local estimate if offline or unreachable.
  Future<CalculatedRoute> calculateRoute({
    required List<LatLng> locations,
    MapProfile profile = MapProfile.auto,
    int alternates = 1,
    String language = 'en',
    double detourFactor = 1.3,
  }) async {
    if (locations.length < 2) {
      return CalculatedRoute.localEstimate(
        locations: locations,
        profile: profile,
        detourFactor: detourFactor,
        fallbackReason: 'insufficient_points',
      );
    }
    try {
      final raw = _asMap(
        await post('/v1/maps/route', {
          'locations': [
            for (final point in locations)
              {'latitude': point.latitude, 'longitude': point.longitude},
          ],
          'profile': profile.apiValue,
          'alternates': alternates,
          'language': language,
        }),
      );
      final parsed = CalculatedRoute.fromApiJson(raw);
      if (parsed.geometry.length >= 2) return parsed;
    } catch (_) {
      // Fall through to an explicitly marked local estimate so navigation stays usable offline.
    }
    return CalculatedRoute.localEstimate(
      locations: locations,
      profile: profile,
      detourFactor: detourFactor,
    );
  }

  static Uri buildGoogleMapsNavigationUri({
    required LatLng destination,
    LatLng? origin,
    MapProfile profile = MapProfile.auto,
  }) {
    final query = <String, String>{
      'api': '1',
      'destination': '${destination.latitude},${destination.longitude}',
      'travelmode': profile.googleTravelMode,
      'dir_action': 'navigate',
    };
    if (origin != null) {
      query['origin'] = '${origin.latitude},${origin.longitude}';
    }
    return Uri.https('www.google.com', '/maps/dir/', query);
  }

  static Uri buildAndroidGoogleMapsNavigationUri({
    required LatLng destination,
    MapProfile profile = MapProfile.auto,
  }) {
    return Uri(
      scheme: 'google.navigation',
      query:
          'q=${destination.latitude},${destination.longitude}&mode=${profile.googleAndroidMode}',
    );
  }

  /// Opens Google Maps turn-by-turn navigation directly.
  /// On Android it launches `google.navigation:` first so turn-by-turn starts
  /// automatically, falling back to the cross-platform HTTPS navigation URL.
  static Future<bool> openGoogleMapsNavigation({
    required LatLng destination,
    LatLng? origin,
    MapProfile profile = MapProfile.auto,
    UriLaunchFn? launcher,
    bool? isAndroidOverride,
  }) async {
    final launch =
        launcher ??
        (uri) => launchUrl(uri, mode: LaunchMode.externalApplication);
    final useAndroidNative =
        isAndroidOverride ??
        (!kIsWeb && defaultTargetPlatform == TargetPlatform.android);
    if (useAndroidNative) {
      final nativeUri = buildAndroidGoogleMapsNavigationUri(
        destination: destination,
        profile: profile,
      );
      try {
        if (await launch(nativeUri)) return true;
      } catch (_) {
        // Fall through to HTTPS Google Maps turn-by-turn URL.
      }
    }
    // Omit origin so Google Maps immediately launches turn-by-turn from live GPS.
    final fallbackUri = buildGoogleMapsNavigationUri(
      destination: destination,
      origin: null,
      profile: profile,
    );
    try {
      return await launch(fallbackUri);
    } catch (_) {
      return false;
    }
  }
}

import 'dart:math' as math;

import 'package:maplibre_gl/maplibre_gl.dart';

const LatLng defaultAddisAbabaCenter = LatLng(9.0192, 38.7578);
const String defaultStandardStylePath = '/api/v1/maps/styles/standard/style.json';
const String defaultDarkStylePath = '/api/v1/maps/styles/dark/style.json';

class AddressLocation {
  const AddressLocation({
    required this.latitude,
    required this.longitude,
    required this.addressLine,
    this.landmark,
    this.zoneId,
    this.zoneName,
    this.serviceable,
  });

  final double latitude;
  final double longitude;
  final String addressLine;
  final String? landmark;
  final String? zoneId;
  final String? zoneName;
  final bool? serviceable;
}

enum MapPageMode { picker, orderTracking, viewPlace }

enum MapLayerPreference {
  auto('auto'),
  standard('standard'),
  dark('dark');

  const MapLayerPreference(this.storageValue);
  final String storageValue;

  static MapLayerPreference fromStorage(String? value) => switch (value) {
    'standard' => MapLayerPreference.standard,
    'dark' => MapLayerPreference.dark,
    _ => MapLayerPreference.auto,
  };
}

enum MapPlaceType {
  savedAddress,
  recent,
  merchant,
  building,
  accessPoint,
  place;

  static MapPlaceType fromApi(String? raw) => switch (raw) {
    'saved_address' => MapPlaceType.savedAddress,
    'recent' => MapPlaceType.recent,
    'merchant' => MapPlaceType.merchant,
    'building' => MapPlaceType.building,
    'access_point' => MapPlaceType.accessPoint,
    _ => MapPlaceType.place,
  };

  int get rankPriority => switch (this) {
    MapPlaceType.savedAddress => 5,
    MapPlaceType.recent => 4,
    MapPlaceType.merchant => 3,
    MapPlaceType.accessPoint || MapPlaceType.building => 2,
    MapPlaceType.place => 1,
  };
}

class MapPlaceResult {
  const MapPlaceResult({
    required this.id,
    required this.primaryText,
    required this.secondaryText,
    required this.formattedAddress,
    required this.latitude,
    required this.longitude,
    required this.type,
    this.source = 'place',
    this.category,
    this.landmark,
    this.distanceMeters,
    this.confidence = 0,
  });

  final String id;
  final String primaryText;
  final String secondaryText;
  final String formattedAddress;
  final double latitude;
  final double longitude;
  final MapPlaceType type;
  final String source;
  final String? category;
  final String? landmark;
  final double? distanceMeters;
  final double confidence;

  LatLng get latLng => LatLng(latitude, longitude);

  factory MapPlaceResult.fromApiJson(Map<String, dynamic> json, {LatLng? reference}) {
    final lat = (json['latitude'] as num?)?.toDouble() ?? 0;
    final lng = (json['longitude'] as num?)?.toDouble() ?? 0;
    final formatted = (json['formattedAddress']?.toString() ?? '').trim();
    final parts = formatted.split(',').map((e) => e.trim()).where((e) => e.isNotEmpty).toList();
    final primaryRaw = json['primaryText']?.toString().trim();
    final secondaryRaw = json['secondaryText']?.toString().trim();
    final primary = (primaryRaw != null && primaryRaw.isNotEmpty)
        ? primaryRaw
        : (parts.isNotEmpty ? parts.first : formatted);
    final secondary = (secondaryRaw != null && secondaryRaw.isNotEmpty)
        ? secondaryRaw
        : (parts.length > 1 ? parts.skip(1).take(2).join(', ') : '');
    final apiDist = (json['distanceMeters'] as num?)?.toDouble();
    final computedDist = apiDist ?? (reference == null ? null : haversineMeters(reference, LatLng(lat, lng)));
    return MapPlaceResult(
      id: json['id']?.toString() ?? '${lat.toStringAsFixed(5)}:${lng.toStringAsFixed(5)}:$primary',
      primaryText: primary,
      secondaryText: secondary,
      formattedAddress: formatted.isNotEmpty ? formatted : primary,
      latitude: lat,
      longitude: lng,
      type: MapPlaceType.fromApi(json['type']?.toString()),
      source: json['source']?.toString() ?? 'geocoder',
      category: json['category']?.toString(),
      landmark: json['landmark']?.toString(),
      distanceMeters: computedDist,
      confidence: (json['confidence'] as num?)?.toDouble() ?? 0,
    );
  }

  factory MapPlaceResult.fromSavedAddress(Map<String, dynamic> json, {LatLng? reference}) {
    final lat = (json['latitude'] as num?)?.toDouble();
    final lng = (json['longitude'] as num?)?.toDouble();
    final label = (json['label']?.toString() ?? 'Saved address').trim();
    final line = (json['addressLine']?.toString() ?? '').trim();
    final landmark = json['landmark']?.toString().trim();
    final formatted = [
      label,
      if (line.isNotEmpty && line.toLowerCase() != label.toLowerCase()) line,
    ].join(', ');
    final safeLat = lat ?? 0;
    final safeLng = lng ?? 0;
    return MapPlaceResult(
      id: 'saved:${json['id']?.toString() ?? label}',
      primaryText: label,
      secondaryText: line,
      formattedAddress: formatted.isNotEmpty ? formatted : label,
      latitude: safeLat,
      longitude: safeLng,
      type: MapPlaceType.savedAddress,
      source: 'saved_address',
      category: json['addressType']?.toString(),
      landmark: (landmark != null && landmark.isNotEmpty) ? landmark : null,
      distanceMeters: (reference != null && lat != null && lng != null)
          ? haversineMeters(reference, LatLng(lat, lng))
          : null,
      confidence: 1.0,
    );
  }

  factory MapPlaceResult.fromRecentMap(Map<String, dynamic> json, {LatLng? reference}) {
    final lat = (json['latitude'] as num?)?.toDouble() ?? 0;
    final lng = (json['longitude'] as num?)?.toDouble() ?? 0;
    final formatted = (json['formattedAddress']?.toString() ?? '').trim();
    final primary = (json['primaryText']?.toString() ?? '').trim();
    final secondary = (json['secondaryText']?.toString() ?? '').trim();
    return MapPlaceResult(
      id: json['id']?.toString() ?? 'recent:${lat.toStringAsFixed(5)}:${lng.toStringAsFixed(5)}',
      primaryText: primary.isNotEmpty ? primary : formatted,
      secondaryText: secondary,
      formattedAddress: formatted.isNotEmpty ? formatted : primary,
      latitude: lat,
      longitude: lng,
      type: MapPlaceType.recent,
      source: 'recent',
      distanceMeters: reference != null ? haversineMeters(reference, LatLng(lat, lng)) : null,
      confidence: 0.9,
    );
  }

  Map<String, dynamic> toRecentJson() => {
    'id': id,
    'primaryText': primaryText,
    'secondaryText': secondaryText,
    'formattedAddress': formattedAddress,
    'latitude': latitude,
    'longitude': longitude,
    'type': 'recent',
  };
}

class MapMarkerData {
  const MapMarkerData({
    required this.id,
    required this.kind,
    required this.latitude,
    required this.longitude,
    this.label = '',
    this.stale = false,
  });

  final String id;
  final String kind; // courier | merchant | customer | operator
  final double latitude;
  final double longitude;
  final String label;
  final bool stale;

  LatLng get latLng => LatLng(latitude, longitude);
}

class MapZoneCheckResult {
  const MapZoneCheckResult({
    required this.serviceable,
    this.zoneId,
    this.zoneName,
    this.citySlug,
    this.error,
  });

  final bool serviceable;
  final String? zoneId;
  final String? zoneName;
  final String? citySlug;
  final String? error;

  factory MapZoneCheckResult.fromJson(Map<String, dynamic> json) {
    final zone = json['zone'] is Map ? Map<String, dynamic>.from(json['zone'] as Map) : null;
    return MapZoneCheckResult(
      serviceable: json['serviceable'] == true,
      zoneId: zone?['id']?.toString(),
      zoneName: zone?['displayName']?.toString(),
      citySlug: zone?['citySlug']?.toString(),
      error: json['error']?.toString(),
    );
  }
}

class MapServerConfig {
  const MapServerConfig({
    required this.defaultStyle,
    required this.styleUrls,
    required this.countryCode,
    required this.searchAvailable,
    required this.minSearchChars,
    required this.defaultSearchLimit,
  });

  factory MapServerConfig.fallback() => const MapServerConfig(
    defaultStyle: 'standard',
    styleUrls: {
      'standard': defaultStandardStylePath,
      'dark': defaultDarkStylePath,
    },
    countryCode: 'ET',
    searchAvailable: true,
    minSearchChars: 2,
    defaultSearchLimit: 10,
  );

  factory MapServerConfig.fromJson(Map<String, dynamic> json) {
    final stylesRaw = json['styleUrls'] is Map
        ? Map<String, dynamic>.from(json['styleUrls'] as Map)
        : const <String, dynamic>{};
    final styleUrls = <String, String>{
      for (final entry in stylesRaw.entries)
        if (entry.value != null && entry.value.toString().isNotEmpty)
          entry.key: entry.value.toString(),
    };
    styleUrls.putIfAbsent('standard', () => defaultStandardStylePath);
    styleUrls.putIfAbsent('dark', () => defaultDarkStylePath);
    final geocoding = json['geocoding'] is Map
        ? Map<String, dynamic>.from(json['geocoding'] as Map)
        : const <String, dynamic>{};
    final search = json['search'] is Map
        ? Map<String, dynamic>.from(json['search'] as Map)
        : const <String, dynamic>{};
    final capabilities = json['capabilities'] is Map
        ? Map<String, dynamic>.from(json['capabilities'] as Map)
        : const <String, dynamic>{};
    final country = (search['countryCode'] ?? geocoding['countryCode'] ?? 'ET')
        .toString()
        .toUpperCase();
    return MapServerConfig(
      defaultStyle: json['defaultStyle']?.toString() ?? 'standard',
      styleUrls: styleUrls,
      countryCode: country.length == 2 ? country : 'ET',
      searchAvailable: capabilities['search'] != false,
      minSearchChars: (search['minChars'] as num?)?.toInt() ?? 2,
      defaultSearchLimit: (search['defaultLimit'] as num?)?.toInt() ?? 10,
    );
  }

  final String defaultStyle;
  final Map<String, String> styleUrls;
  final String countryCode;
  final bool searchAvailable;
  final int minSearchChars;
  final int defaultSearchLimit;

  String stylePathFor(String styleId) {
    if (styleUrls.containsKey(styleId)) return styleUrls[styleId]!;
    if (styleId == 'dark') return defaultDarkStylePath;
    return styleUrls[defaultStyle] ?? defaultStandardStylePath;
  }
}

enum LocationFixStatus {
  granted,
  gpsDisabled,
  permissionDenied,
  permissionDeniedForever,
  failed,
}

class LocationFixResult {
  const LocationFixResult({
    required this.status,
    this.position,
    this.accuracyMeters,
    this.message,
  });

  final LocationFixStatus status;
  final LatLng? position;
  final double? accuracyMeters;
  final String? message;
}

abstract class MapLocationProvider {
  Future<bool> hasGrantedPermission();
  Future<LocationFixResult> getCurrentLocation({required bool requestPermission});
  Future<bool> openAppSettings();
  Future<bool> openLocationSettings();
}

double haversineMeters(LatLng a, LatLng b) {
  const earthRadius = 6371000.0;
  final lat1 = a.latitude * math.pi / 180;
  final lat2 = b.latitude * math.pi / 180;
  final dLat = (b.latitude - a.latitude) * math.pi / 180;
  final dLng = (b.longitude - a.longitude) * math.pi / 180;
  final h =
      math.sin(dLat / 2) * math.sin(dLat / 2) +
      math.cos(lat1) *
          math.cos(lat2) *
          math.sin(dLng / 2) *
          math.sin(dLng / 2);
  return 2 * earthRadius * math.asin(math.sqrt(h.clamp(0.0, 1.0)));
}

String formatMapDistance(double? meters) {
  if (meters == null || !meters.isFinite || meters < 0) return '';
  if (meters < 1000) return '${meters.round()} m';
  final km = meters / 1000;
  return '${km.toStringAsFixed(km < 10 ? 1 : 0)} km';
}

/// Rounds coordinates to ~11 m precision for reverse-geocoding and zone caching.
String roundCoordKey(double latitude, double longitude, {int decimals = 4}) =>
    '${latitude.toStringAsFixed(decimals)}:${longitude.toStringAsFixed(decimals)}';

String normalizePlaceQuery(String raw) =>
    raw.toLowerCase().replaceAll(RegExp(r'\s+'), ' ').trim();

double _bigramDice(String a, String b) {
  if (a.length < 2 || b.length < 2) return a == b ? 1.0 : 0.0;
  final counts = <String, int>{};
  for (var i = 0; i < a.length - 1; i++) {
    final gram = a.substring(i, i + 2);
    counts[gram] = (counts[gram] ?? 0) + 1;
  }
  var matches = 0;
  for (var i = 0; i < b.length - 1; i++) {
    final gram = b.substring(i, i + 2);
    final count = counts[gram] ?? 0;
    if (count > 0) {
      matches++;
      counts[gram] = count - 1;
    }
  }
  return (2 * matches) / (a.length + b.length - 2);
}

double placeFuzzyMatchScore(String rawQuery, String rawTarget) {
  final q = normalizePlaceQuery(rawQuery);
  final t = normalizePlaceQuery(rawTarget);
  if (q.isEmpty || t.isEmpty) return 0;
  if (t == q) return 1.0;
  if (t.startsWith(q)) return 0.94;
  if (t.contains(' $q')) return 0.88;
  if (t.contains(q)) return 0.80;
  final tokens = t.split(RegExp(r'[\s,·/\-]+')).where((e) => e.isNotEmpty).toList();
  var best = _bigramDice(q, t);
  for (final token in tokens) {
    if (token.startsWith(q)) {
      best = math.max(best, 0.86);
    } else {
      best = math.max(best, _bigramDice(q, token));
    }
  }
  final qTokens = q.split(RegExp(r'[\s,·/\-]+')).where((e) => e.isNotEmpty).toList();
  if (qTokens.length > 1) {
    var sum = 0.0;
    for (final qt in qTokens) {
      var tokenBest = 0.0;
      for (final tt in tokens) {
        if (tt.startsWith(qt)) {
          tokenBest = math.max(tokenBest, 0.95);
        } else if (tt.includes(qt)) {
          tokenBest = math.max(tokenBest, 0.82);
        } else {
          tokenBest = math.max(tokenBest, _bigramDice(qt, tt));
        }
      }
      sum += tokenBest;
    }
    best = math.max(best, sum / qTokens.length);
  }
  return best.clamp(0.0, 1.0);
}

extension on String {
  bool includes(String other) => contains(other);
}

/// Merges saved addresses, recent places, DB businesses and geocoder results,
/// deduplicating nearby duplicates and capping at [limit].
List<MapPlaceResult> rankAndMergePlaceResults({
  required String query,
  required List<MapPlaceResult> candidates,
  LatLng? reference,
  int limit = 10,
}) {
  final enriched = candidates.map((item) {
    final dist = item.distanceMeters ??
        (reference == null ? null : haversineMeters(reference, item.latLng));
    final textScore = query.trim().isEmpty
        ? item.confidence
        : math.max(
            placeFuzzyMatchScore(query, item.primaryText),
            placeFuzzyMatchScore(query, item.formattedAddress) * 0.92,
          );
    return (item: item, dist: dist, textScore: textScore);
  }).toList();

  enriched.sort((a, b) {
    final pDiff = b.item.type.rankPriority.compareTo(a.item.type.rankPriority);
    if (pDiff != 0) return pDiff;
    final sDiff = b.textScore.compareTo(a.textScore);
    if (sDiff.abs() > 0.05) return sDiff;
    if (a.dist != null && b.dist != null) {
      final dDiff = a.dist!.compareTo(b.dist!);
      if (dDiff != 0) return dDiff;
    }
    return a.item.primaryText.toLowerCase().compareTo(b.item.primaryText.toLowerCase());
  });

  final kept = <MapPlaceResult>[];
  for (final entry in enriched) {
    final item = entry.item;
    final normPrimary = normalizePlaceQuery(item.primaryText);
    final isDup = kept.any((existing) {
      if (existing.id == item.id) return true;
      if (normalizePlaceQuery(existing.primaryText) != normPrimary) return false;
      return haversineMeters(existing.latLng, item.latLng) < 40;
    });
    if (isDup) continue;
    kept.add(MapPlaceResult(
      id: item.id,
      primaryText: item.primaryText,
      secondaryText: item.secondaryText,
      formattedAddress: item.formattedAddress,
      latitude: item.latitude,
      longitude: item.longitude,
      type: item.type,
      source: item.source,
      category: item.category,
      landmark: item.landmark,
      distanceMeters: entry.dist,
      confidence: entry.textScore,
    ));
    if (kept.length >= limit) break;
  }
  return kept;
}

/// Builds a GeoJSON FeatureCollection approximating a GPS accuracy circle in meters.
Map<String, dynamic> buildAccuracyCircleGeoJson(
  LatLng center,
  double radiusMeters, {
  int steps = 48,
}) {
  final clampedRadius = radiusMeters.clamp(5.0, 5000.0);
  const earthRadius = 6378137.0;
  final latRad = center.latitude * math.pi / 180;
  final ring = <List<double>>[];
  for (var i = 0; i <= steps; i++) {
    final angle = (i / steps) * 2 * math.pi;
    final dLat = (clampedRadius * math.cos(angle)) / earthRadius;
    final dLng = (clampedRadius * math.sin(angle)) /
        (earthRadius * math.cos(latRad).clamp(0.01, 1.0));
    ring.add([
      center.longitude + dLng * 180 / math.pi,
      center.latitude + dLat * 180 / math.pi,
    ]);
  }
  return {
    'type': 'FeatureCollection',
    'features': [
      {
        'type': 'Feature',
        'id': 'accuracy-circle',
        'geometry': {
          'type': 'Polygon',
          'coordinates': [ring],
        },
        'properties': {'radiusMeters': clampedRadius},
      },
    ],
  };
}

Map<String, dynamic> buildPointGeoJson(LatLng? point, {String id = 'user-point'}) {
  if (point == null) {
    return const {'type': 'FeatureCollection', 'features': []};
  }
  return {
    'type': 'FeatureCollection',
    'features': [
      {
        'type': 'Feature',
        'id': id,
        'geometry': {
          'type': 'Point',
          'coordinates': [point.longitude, point.latitude],
        },
        'properties': <String, dynamic>{},
      },
    ],
  };
}

/// Builds a GeoJSON FeatureCollection for the style's clustered `participants` source.
Map<String, dynamic> buildMarkersGeoJson(List<MapMarkerData> markers) {
  return {
    'type': 'FeatureCollection',
    'features': [
      for (final m in markers)
        {
          'type': 'Feature',
          'id': m.id,
          'geometry': {
            'type': 'Point',
            'coordinates': [m.longitude, m.latitude],
          },
          'properties': {
            'kind': m.kind,
            'label': m.label,
            'stale': m.stale,
          },
        },
    ],
  };
}

Map<String, dynamic> buildLineGeoJson(List<LatLng> points, {String id = 'route-line'}) {
  if (points.length < 2) {
    return const {'type': 'FeatureCollection', 'features': []};
  }
  return {
    'type': 'FeatureCollection',
    'features': [
      {
        'type': 'Feature',
        'id': id,
        'geometry': {
          'type': 'LineString',
          'coordinates': [for (final p in points) [p.longitude, p.latitude]],
        },
        'properties': <String, dynamic>{},
      },
    ],
  };
}

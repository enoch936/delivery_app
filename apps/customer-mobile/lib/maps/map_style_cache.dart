import 'dart:convert';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:geolocator/geolocator.dart';
import 'package:http/http.dart' as http;
import 'package:maplibre_gl/maplibre_gl.dart';

import '../app_storage.dart';
import '../main.dart';
import 'map_models.dart';

/// Configures MapLibre's native ambient tile/style disk cache once per process.
class MapStyleCache {
  static bool _ambientConfigured = false;
  static final Map<String, String> _memoryStyles = {};
  static MapServerConfig? _memoryConfig;
  static DateTime? _configFetchedAt;
  static const int _ambientCacheBytes = 100 * 1024 * 1024; // 100 MB on-device tile cache

  static Future<void> ensureAmbientDiskCache() async {
    if (_ambientConfigured || kIsWeb) return;
    if (!Platform.isAndroid && !Platform.isIOS) return;
    _ambientConfigured = true;
    try {
      await setMaximumAmbientCacheSize(_ambientCacheBytes);
    } catch (_) {
      // Safe to ignore in tests or unsupported builds.
    }
  }

  static String resolveAbsoluteUrl(String path) {
    final parsed = Uri.tryParse(path);
    if (parsed != null && parsed.hasScheme) return path;
    final base = Uri.parse(apiBaseUrl);
    final normalizedPath = path.startsWith('/') ? path : '/$path';
    return base.replace(path: normalizedPath, query: null, fragment: null).toString();
  }

  /// Resolves the effective style ID (`standard` or `dark`) from user choice and brightness.
  static String effectiveStyleId(MapLayerPreference preference, Brightness brightness) {
    return switch (preference) {
      MapLayerPreference.standard => 'standard',
      MapLayerPreference.dark => 'dark',
      MapLayerPreference.auto => brightness == Brightness.dark ? 'dark' : 'standard',
    };
  }

  static Future<MapServerConfig> loadConfig(
    ApiClient client, {
    bool forceRefresh = false,
  }) async {
    final fresh = _memoryConfig != null &&
        _configFetchedAt != null &&
        DateTime.now().difference(_configFetchedAt!) < const Duration(minutes: 10);
    if (!forceRefresh && fresh) return _memoryConfig!;
    try {
      final raw = asMap(await client.get('/v1/maps/config'));
      final parsed = MapServerConfig.fromJson(raw);
      _memoryConfig = parsed;
      _configFetchedAt = DateTime.now();
      return parsed;
    } catch (_) {
      return _memoryConfig ?? MapServerConfig.fallback();
    }
  }

  /// Loads a MapLibre style JSON string using memory cache, disk cache and network.
  /// Throws when neither network nor cached style JSON is available so the UI
  /// can show a crisp retry card instead of a blank screen.
  static Future<({String styleJson, String styleId, bool fromCache, MapServerConfig config})>
      loadStyleJson({
    required ApiClient client,
    required AppStorage storage,
    required String styleId,
    bool forceRefresh = false,
  }) async {
    await ensureAmbientDiskCache();
    final config = await loadConfig(client, forceRefresh: forceRefresh);
    final targetId = styleId == 'dark' ? 'dark' : 'standard';

    if (!forceRefresh) {
      final inMemory = _memoryStyles[targetId];
      if (inMemory != null && inMemory.isNotEmpty) {
        return (styleJson: inMemory, styleId: targetId, fromCache: true, config: config);
      }
      final onDisk = storage.readCachedMapStyle(targetId);
      if (onDisk != null && onDisk.isNotEmpty) {
        _memoryStyles[targetId] = onDisk;
        return (styleJson: onDisk, styleId: targetId, fromCache: true, config: config);
      }
    }

    final url = resolveAbsoluteUrl(config.stylePathFor(targetId));
    try {
      final response = await http
          .get(Uri.parse(url))
          .timeout(const Duration(seconds: 10));
      if (response.statusCode >= 200 && response.statusCode < 300 && response.body.isNotEmpty) {
        final decoded = jsonDecode(response.body);
        if (decoded is Map && decoded.containsKey('sources') && decoded.containsKey('layers')) {
          _memoryStyles[targetId] = response.body;
          await storage.saveCachedMapStyle(targetId, response.body);
          return (styleJson: response.body, styleId: targetId, fromCache: false, config: config);
        }
      }
      throw HttpException('Style request returned HTTP ${response.statusCode}.');
    } catch (_) {
      final stale = storage.readCachedMapStyle(targetId, allowStale: true);
      if (stale != null && stale.isNotEmpty) {
        _memoryStyles[targetId] = stale;
        return (styleJson: stale, styleId: targetId, fromCache: true, config: config);
      }
      // If dark style fails on an older API server, fall back to cached or remote standard style once.
      if (targetId == 'dark') {
        final stdCached = _memoryStyles['standard'] ??
            storage.readCachedMapStyle('standard', allowStale: true);
        if (stdCached != null && stdCached.isNotEmpty) {
          return (styleJson: stdCached, styleId: 'standard', fromCache: true, config: config);
        }
      }
      rethrow;
    }
  }
}

/// Default device GPS provider backed by `geolocator`.
class GeolocatorMapLocationProvider implements MapLocationProvider {
  const GeolocatorMapLocationProvider();

  @override
  Future<bool> hasGrantedPermission() async {
    try {
      if (!await Geolocator.isLocationServiceEnabled()) return false;
      final permission = await Geolocator.checkPermission();
      return permission == LocationPermission.whileInUse ||
          permission == LocationPermission.always;
    } catch (_) {
      return false;
    }
  }

  @override
  Future<LocationFixResult> getCurrentLocation({required bool requestPermission}) async {
    try {
      final enabled = await Geolocator.isLocationServiceEnabled();
      if (!enabled) {
        return const LocationFixResult(status: LocationFixStatus.gpsDisabled);
      }
      var permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied && requestPermission) {
        permission = await Geolocator.requestPermission();
      }
      if (permission == LocationPermission.deniedForever) {
        return const LocationFixResult(status: LocationFixStatus.permissionDeniedForever);
      }
      if (permission != LocationPermission.whileInUse &&
          permission != LocationPermission.always) {
        return const LocationFixResult(status: LocationFixStatus.permissionDenied);
      }
      final position = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.high,
          timeLimit: Duration(seconds: 12),
        ),
      );
      return LocationFixResult(
        status: LocationFixStatus.granted,
        position: LatLng(position.latitude, position.longitude),
        accuracyMeters: position.accuracy.isFinite ? position.accuracy : null,
      );
    } catch (cause) {
      return LocationFixResult(
        status: LocationFixStatus.failed,
        message: cause.toString(),
      );
    }
  }

  @override
  Future<bool> openAppSettings() => Geolocator.openAppSettings();

  @override
  Future<bool> openLocationSettings() => Geolocator.openLocationSettings();
}

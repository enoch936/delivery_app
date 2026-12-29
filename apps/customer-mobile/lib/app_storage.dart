import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

class OfflineQueueItem {
  OfflineQueueItem({
    required this.id,
    required this.method,
    required this.path,
    this.body,
    this.headers,
    required this.createdAt,
  });

  final String id;
  final String method;
  final String path;
  final Object? body;
  final Map<String, String>? headers;
  final DateTime createdAt;

  Map<String, dynamic> toJson() => {
        'id': id,
        'method': method,
        'path': path,
        'body': body,
        'headers': headers,
        'createdAt': createdAt.toIso8601String(),
      };

  factory OfflineQueueItem.fromJson(Map<String, dynamic> json) => OfflineQueueItem(
        id: json['id'] as String,
        method: json['method'] as String,
        path: json['path'] as String,
        body: json['body'],
        headers: (json['headers'] as Map?)?.map((key, value) => MapEntry(key.toString(), value.toString())),
        createdAt: DateTime.tryParse(json['createdAt']?.toString() ?? '') ?? DateTime.now(),
      );
}

class AppStorage {
  AppStorage(this._preferences, this._secureStorage);

  final SharedPreferences _preferences;
  final FlutterSecureStorage _secureStorage;
  final Random _random = Random.secure();

  static const _sessionKey = 'delivery.session.v1';
  static const _queueKey = 'delivery.offline_queue.v1';
  static const _cachePrefix = 'delivery.cache.v2.';
  static const _legacyCachePrefix = 'delivery.cache.';
  static const _cacheIndexKey = 'delivery.cache.index.v2';
  // Keep SharedPreferences tiny: Android rewrites one XML file on every write.
  // Large list/feed/ETag bodies live in JSON files (LocalFeedCache / EtagCache).
  static const _cacheMaxEntries = 10;
  static const _cacheMaxChars = 140000;
  static const _cacheMaxEntryChars = 20000;
  static const _cacheTtl = Duration(days: 7);
  static const _cacheEnvelopeVersion = 2;
  static const _accountScopeKey = 'delivery.storage.account_scope.v1';
  static const _localeKey = 'delivery.locale.v1';
  static const _themeModeKey = 'delivery.themeMode.v1';
  static const _welcomeKey = 'delivery.welcome.completed.v1';
  static const _favoritesKey = 'delivery.favorites.v1';
  static const _recentSearchesKey = 'delivery.recent_searches.v1';
  static const _locationKey = 'delivery.selected_location.v1';
  static const _deviceKey = 'delivery.device_id.v1';
  static const _discoverCatalogKey = 'delivery.discover_catalog.v1';
  static const _communityCatalogKey = 'delivery.community_catalog.v1';

  List<String>? _cacheOrder;
  Future<void> _cacheWriteTail = Future<void>.value();

  /// Invoked when all account-scoped data must be dropped (account switch/sign-out)
  /// so disk image, video, list and ETag caches do not leak across accounts.
  Future<void> Function()? onAccountDataCleared;

  static Future<AppStorage> open() async {
    final preferences = await SharedPreferences.getInstance();
    const secureStorage = FlutterSecureStorage(
      aOptions: AndroidOptions(),
      iOptions: IOSOptions(accessibility: KeychainAccessibility.first_unlock_this_device),
    );
    final storage = AppStorage(preferences, secureStorage);
    await storage._removeLegacyCache();
    return storage;
  }

  /// Stable anonymous identity so a cart survives app restarts before sign-in.
  String? get deviceId => _preferences.getString(_deviceKey);

  String ensureDeviceId() {
    final existing = deviceId;
    if (existing != null && existing.length >= 8) return existing;
    final bytes = List<int>.generate(16, (_) => _random.nextInt(256));
    final generated = 'dev-${bytes.map((byte) => byte.toRadixString(16).padLeft(2, '0')).join()}';
    unawaited(_preferences.setString(_deviceKey, generated));
    return generated;
  }

  Future<void> saveSession(Map<String, dynamic> session) =>
      _secureStorage.write(key: _sessionKey, value: jsonEncode(session));

  Future<Map<String, dynamic>?> readSession() async {
    final value = await _secureStorage.read(key: _sessionKey);
    if (value == null || value.isEmpty) return null;
    try {
      final decoded = jsonDecode(value);
      return decoded is Map ? Map<String, dynamic>.from(decoded) : null;
    } catch (_) {
      await clearSession();
      return null;
    }
  }

  Future<void> clearSession() => _secureStorage.delete(key: _sessionKey);

  Future<void> bindAccount(String? accountId) async {
    final nextAccountId = accountId?.trim();
    if (nextAccountId == null || nextAccountId.isEmpty) return;
    final previousAccountId = _preferences.getString(_accountScopeKey);
    if (previousAccountId != null && previousAccountId != nextAccountId) {
      await clearApiCache();
      await clearQueued();
      await onAccountDataCleared?.call();
    }
    await _preferences.setString(_accountScopeKey, nextAccountId);
  }

  Future<void> clearAccountBinding() => _preferences.remove(_accountScopeKey);

  Future<void> clearDiscoveryData() async {
    await clearApiCache();
    await onAccountDataCleared?.call();
    await Future.wait([
      _preferences.remove(_favoritesKey),
      _preferences.remove(_recentSearchesKey),
    ]);
  }

  Future<void> cacheResponse(String path, dynamic value) => _serializeCache(() async {
        try {
          final encoded = jsonEncode({
            '_deliveryCacheVersion': _cacheEnvelopeVersion,
            'cachedAt': DateTime.now().millisecondsSinceEpoch,
            'value': value,
          });
          if (encoded.length > _cacheMaxEntryChars) return;
          final index = _cacheOrderState
            ..remove(path)
            ..add(path);
          while (index.isNotEmpty &&
              (index.length > _cacheMaxEntries ||
                  _cacheSize(index, extraPath: path, extraValue: encoded) >
                      _cacheMaxChars)) {
            final oldest = index.removeAt(0);
            await _preferences.remove('$_cachePrefix$oldest');
          }
          await _preferences.setString('$_cachePrefix$path', encoded);
          await _preferences.setStringList(_cacheIndexKey, index);
        } catch (_) {
          // Cache writes are best effort and must never fail a live request.
        }
      });

  int _cacheSize(List<String> paths, {String? extraPath, String? extraValue}) {
    var total = extraValue?.length ?? 0;
    for (final path in paths) {
      if (path == extraPath) continue;
      total += _preferences.getString('$_cachePrefix$path')?.length ?? 0;
    }
    return total;
  }

  dynamic readCachedResponse(String path) {
    final value = _preferences.getString('$_cachePrefix$path');
    if (value == null) return null;
    try {
      final decoded = jsonDecode(value);
      if (decoded is! Map || decoded['_deliveryCacheVersion'] != _cacheEnvelopeVersion) {
        unawaited(_removeCacheEntry(path));
        return null;
      }
      final cachedAt = decoded['cachedAt'];
      final age = cachedAt is num
          ? DateTime.now().millisecondsSinceEpoch - cachedAt.toInt()
          : -1;
      if (age < 0 || age > _cacheTtl.inMilliseconds) {
        unawaited(_removeCacheEntry(path));
        return null;
      }
      _cacheOrderState
        ..remove(path)
        ..add(path);
      // LRU touches stay in memory; the next cache write persists the order,
      // avoiding a disk write for every offline cache hit.
      return decoded['value'];
    } catch (_) {
      unawaited(_removeCacheEntry(path));
      return null;
    }
  }

  Future<void> clearApiCache() => _serializeCache(() async {
        final keys = _preferences
            .getKeys()
            .where((key) => key.startsWith(_cachePrefix))
            .toList();
        _cacheOrderState.clear();
        await Future.wait([
          ...keys.map(_preferences.remove),
          _preferences.remove(_cacheIndexKey),
        ]);
      });

  Future<void> _removeLegacyCache() async {
    final legacyKeys = _preferences.getKeys().where((key) =>
        key.startsWith(_legacyCachePrefix) && !key.startsWith(_cachePrefix));
    await Future.wait(legacyKeys.map(_preferences.remove));
  }

  List<String> get _cacheOrderState => _cacheOrder ??= List<String>.from(
        _preferences.getStringList(_cacheIndexKey) ?? const <String>[],
      );

  Future<void> _removeCacheEntry(String path) => _serializeCache(() async {
        _cacheOrderState.remove(path);
        await Future.wait([
          _preferences.remove('$_cachePrefix$path'),
          _preferences.setStringList(_cacheIndexKey, _cacheOrderState),
        ]);
      });

  Future<void> _serializeCache(Future<void> Function() operation) {
    final next = _cacheWriteTail.then((_) => operation());
    _cacheWriteTail = next.catchError((Object _) {});
    return next;
  }

  List<OfflineQueueItem> queue() {
    final raw = _preferences.getString(_queueKey);
    if (raw == null || raw.isEmpty) return [];
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! List) return [];
      return decoded
          .whereType<Map>()
          .map((item) => OfflineQueueItem.fromJson(Map<String, dynamic>.from(item)))
          .toList();
    } catch (_) {
      return [];
    }
  }

  Future<void> enqueue({
    required String method,
    required String path,
    Object? body,
    Map<String, String>? headers,
  }) async {
    final items = queue();
    final id = '${DateTime.now().microsecondsSinceEpoch}-${_random.nextInt(1 << 32)}';
    items.add(OfflineQueueItem(
      id: id,
      method: method,
      path: path,
      body: body,
      headers: headers,
      createdAt: DateTime.now(),
    ));
    await _writeQueue(items);
  }

  Future<void> removeQueued(String id) async {
    final items = queue()..removeWhere((item) => item.id == id);
    await _writeQueue(items);
  }

  Future<void> clearQueued() async {
    await _preferences.remove(_queueKey);
  }

  Future<void> _writeQueue(List<OfflineQueueItem> items) async {
    await _preferences.setString(
      _queueKey,
      jsonEncode(items.map((item) => item.toJson()).toList()),
    );
  }

  String? get localeCode => _preferences.getString(_localeKey);

  Future<void> setLocaleCode(String? code) async {
    if (code == null || code.isEmpty) {
      await _preferences.remove(_localeKey);
    } else {
      await _preferences.setString(_localeKey, code);
    }
  }

  String? get themeModeCode => _preferences.getString(_themeModeKey);

  Future<void> setThemeModeCode(String? code) async {
    if (code == null || code.isEmpty) {
      await _preferences.remove(_themeModeKey);
    } else {
      await _preferences.setString(_themeModeKey, code);
    }
  }

  bool get welcomeCompleted => _preferences.getBool(_welcomeKey) ?? false;

  Future<void> setWelcomeCompleted() => _preferences.setBool(_welcomeKey, true);

  List<String> get favoriteMerchantIds => _preferences.getStringList(_favoritesKey) ?? [];

  Future<bool> toggleFavoriteMerchant(String id) async {
    final list = List<String>.from(favoriteMerchantIds);
    bool added = false;
    if (list.contains(id)) {
      list.remove(id);
    } else {
      list.add(id);
      added = true;
    }
    await _preferences.setStringList(_favoritesKey, list);
    return added;
  }

  List<String> get recentSearches => _preferences.getStringList(_recentSearchesKey) ?? [];

  Future<void> addRecentSearch(String term) async {
    final trimmed = term.trim();
    if (trimmed.isEmpty) return;
    final list = List<String>.from(recentSearches)..remove(trimmed);
    list.insert(0, trimmed);
    if (list.length > 8) list.removeLast();
    await _preferences.setStringList(_recentSearchesKey, list);
  }

  Future<void> clearRecentSearches() => _preferences.remove(_recentSearchesKey);

  String? get discoverCatalog => _preferences.getString(_discoverCatalogKey);

  Future<void> setDiscoverCatalog(String? slug) async {
    if (slug == null || slug.isEmpty) {
      await _preferences.remove(_discoverCatalogKey);
    } else {
      await _preferences.setString(_discoverCatalogKey, slug);
    }
  }

  String? get communityCatalog => _preferences.getString(_communityCatalogKey);

  Future<void> setCommunityCatalog(String? slug) async {
    if (slug == null || slug.isEmpty) {
      await _preferences.remove(_communityCatalogKey);
    } else {
      await _preferences.setString(_communityCatalogKey, slug);
    }
  }

  String get selectedLocation => _preferences.getString(_locationKey) ?? 'Bole, Addis Ababa';

  Future<void> setSelectedLocation(String location) => _preferences.setString(_locationKey, location);

  double? get selectedLatitude => _preferences.getDouble('delivery.location.latitude');
  double? get selectedLongitude => _preferences.getDouble('delivery.location.longitude');

  Future<void> saveDeliveryLocation(String label, double latitude, double longitude) async {
    await _preferences.setString(_locationKey, label);
    await _preferences.setDouble('delivery.location.latitude', latitude);
    await _preferences.setDouble('delivery.location.longitude', longitude);
  }

  static const _mapLastCameraKey = 'delivery.map.last_camera.v1';
  static const _mapRecentPlacesKey = 'delivery.map.recent_places.v1';
  static const _mapLayerModeKey = 'delivery.map.layer_mode.v1';
  static const _mapStyleCachePrefix = 'delivery.map.style_cache.v1.';
  static const _mapStyleCacheTtlMs = 24 * 60 * 60 * 1000;

  ({double latitude, double longitude, double zoom})? get lastMapCamera {
    final raw = _preferences.getString(_mapLastCameraKey);
    if (raw == null || raw.isEmpty) return null;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return null;
      final lat = (decoded['latitude'] as num?)?.toDouble();
      final lng = (decoded['longitude'] as num?)?.toDouble();
      final zoom = (decoded['zoom'] as num?)?.toDouble();
      if (lat == null || lng == null || zoom == null) return null;
      if (!lat.isFinite || !lng.isFinite || !zoom.isFinite) return null;
      return (latitude: lat, longitude: lng, zoom: zoom);
    } catch (_) {
      return null;
    }
  }

  Future<void> saveLastMapCamera(double latitude, double longitude, double zoom) async {
    if (!latitude.isFinite || !longitude.isFinite || !zoom.isFinite) return;
    await _preferences.setString(
      _mapLastCameraKey,
      jsonEncode({'latitude': latitude, 'longitude': longitude, 'zoom': zoom}),
    );
  }

  List<Map<String, dynamic>> get recentMapPlaces {
    final raw = _preferences.getString(_mapRecentPlacesKey);
    if (raw == null || raw.isEmpty) return const [];
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! List) return const [];
      return decoded
          .whereType<Map>()
          .map((item) => Map<String, dynamic>.from(item))
          .toList();
    } catch (_) {
      return const [];
    }
  }

  Future<void> addRecentMapPlace(Map<String, dynamic> place) async {
    final lat = (place['latitude'] as num?)?.toDouble();
    final lng = (place['longitude'] as num?)?.toDouble();
    final formatted = place['formattedAddress']?.toString().trim() ?? '';
    if (lat == null || lng == null || formatted.isEmpty) return;
    final list = List<Map<String, dynamic>>.from(recentMapPlaces)
      ..removeWhere((item) {
        final existingAddr = item['formattedAddress']?.toString().trim().toLowerCase();
        final existingLat = (item['latitude'] as num?)?.toDouble();
        final existingLng = (item['longitude'] as num?)?.toDouble();
        if (existingAddr == formatted.toLowerCase()) return true;
        if (existingLat != null && existingLng != null) {
          return (existingLat - lat).abs() < 0.0002 && (existingLng - lng).abs() < 0.0002;
        }
        return false;
      });
    list.insert(0, {
      'id': place['id']?.toString() ?? 'recent:${lat.toStringAsFixed(5)}:${lng.toStringAsFixed(5)}',
      'primaryText': place['primaryText']?.toString() ?? formatted,
      'secondaryText': place['secondaryText']?.toString() ?? '',
      'formattedAddress': formatted,
      'latitude': lat,
      'longitude': lng,
      'type': 'recent',
      'timestamp': DateTime.now().millisecondsSinceEpoch,
    });
    if (list.length > 10) list.removeRange(10, list.length);
    await _preferences.setString(_mapRecentPlacesKey, jsonEncode(list));
  }

  Future<void> clearRecentMapPlaces() => _preferences.remove(_mapRecentPlacesKey);

  String get mapLayerMode => _preferences.getString(_mapLayerModeKey) ?? 'auto';

  Future<void> setMapLayerMode(String mode) => _preferences.setString(_mapLayerModeKey, mode);

  String? readCachedMapStyle(String styleId, {bool allowStale = false}) {
    final raw = _preferences.getString('$_mapStyleCachePrefix$styleId');
    if (raw == null || raw.isEmpty) return null;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return null;
      final savedAt = (decoded['savedAt'] as num?)?.toInt() ?? 0;
      final json = decoded['styleJson']?.toString();
      if (json == null || json.isEmpty) return null;
      if (!allowStale && DateTime.now().millisecondsSinceEpoch - savedAt > _mapStyleCacheTtlMs) {
        return null;
      }
      return json;
    } catch (_) {
      return null;
    }
  }

  Future<void> saveCachedMapStyle(String styleId, String styleJson) async {
    if (styleJson.isEmpty || styleJson.length > 400000) return;
    try {
      await _preferences.setString(
        '$_mapStyleCachePrefix$styleId',
        jsonEncode({
          'savedAt': DateTime.now().millisecondsSinceEpoch,
          'styleJson': styleJson,
        }),
      );
    } catch (_) {
      // Style caching is best effort.
    }
  }

  static const _textScaleKey = 'delivery.a11y.text_scale.v1';
  static const _reduceMotionKey = 'delivery.a11y.reduce_motion.v1';
  static const _highContrastKey = 'delivery.a11y.high_contrast.v1';
  static const _screenReaderHintsKey = 'delivery.a11y.screen_reader_hints.v1';

  double get textScale => _preferences.getDouble(_textScaleKey) ?? 1.0;
  bool get reduceMotion => _preferences.getBool(_reduceMotionKey) ?? false;
  bool get highContrast => _preferences.getBool(_highContrastKey) ?? false;
  bool get screenReaderHints => _preferences.getBool(_screenReaderHintsKey) ?? true;

  Future<void> saveAccessibility({
    required double textScale,
    required bool reduceMotion,
    required bool highContrast,
    required bool screenReaderHints,
  }) async {
    await Future.wait([
      _preferences.setDouble(_textScaleKey, textScale.clamp(1.0, 2.0)),
      _preferences.setBool(_reduceMotionKey, reduceMotion),
      _preferences.setBool(_highContrastKey, highContrast),
      _preferences.setBool(_screenReaderHintsKey, screenReaderHints),
    ]);
  }
}

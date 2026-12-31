import 'dart:async';
import 'dart:collection';
import 'dart:convert';

import 'feed_cache.dart';

/// Returns the client-side stale-while-revalidate TTL for a GET [path], or
/// [Duration.zero] when the endpoint must never be TTL-cached (auth, live
/// location/tracking, payments/checkout, chat/messages, realtime, media bytes).
Duration readCacheTtlForPath(String path) {
  final q = path.indexOf('?');
  final raw = q >= 0 ? path.substring(0, q) : path;
  final p = raw.trim().toLowerCase();
  if (!p.startsWith('/v1/')) return Duration.zero;

  // Hard exclusions: never serve TTL-cached copies of sensitive or live data.
  const neverPrefixes = <String>[
    '/v1/auth',
    '/v1/payments',
    '/v1/payment',
    '/v1/checkout',
    '/v1/notifications',
    '/v1/realtime',
    '/v1/tracking',
    '/v1/location',
    '/v1/admin',
  ];
  for (final prefix in neverPrefixes) {
    if (p.startsWith(prefix)) return Duration.zero;
  }
  const neverSubstrings = <String>[
    '/auth/',
    '/location',
    '/tracking',
    '/track/',
    '/payments',
    '/payment',
    '/checkout',
    '/conversations',
    '/messages',
    '/chat',
    '/quote',
    '/offers',
    '/promo',
    '/notifications',
    '/realtime',
    '/ws',
    '/sessions',
    '/export',
    '/deletion',
    '/admin',
    '/media/',
    '/uploads',
    '/stream',
  ];
  for (final token in neverSubstrings) {
    if (p.contains(token)) return Duration.zero;
  }
  if (p.startsWith('/v1/communities/') && p.endsWith('/read')) {
    return Duration.zero; // community channel read markers / chat history
  }

  // Cart & rapidly changing operational data: a few seconds only.
  if (p == '/v1/cart' || p.startsWith('/v1/cart/')) {
    return const Duration(seconds: 5);
  }
  if (p.startsWith('/v1/orders')) {
    if (p.contains('/history') || p.contains('/past')) {
      return const Duration(seconds: 15);
    }
    return const Duration(seconds: 4);
  }
  if (p.startsWith('/v1/parcel-requests')) {
    if (p == '/v1/parcel-requests/delivery-types') {
      return const Duration(seconds: 120);
    }
    if (p.contains('/history')) return const Duration(seconds: 15);
    return const Duration(seconds: 4);
  }
  if (p.startsWith('/v1/courier')) {
    if (p.startsWith('/v1/courier/earnings')) {
      return const Duration(seconds: 10);
    }
    if (p == '/v1/courier/me' || p.startsWith('/v1/courier/profile')) {
      return const Duration(seconds: 15);
    }
    if (p.contains('/history')) return const Duration(seconds: 15);
    if (p.contains('/deliveries') || p.contains('/active')) {
      return const Duration(seconds: 3);
    }
    return const Duration(seconds: 8);
  }

  // Static / slowly changing configuration & catalogs.
  const configPaths = <String>{
    '/v1/catalog-categories',
    '/v1/service-categories',
    '/v1/maps/config',
    '/v1/support/categories',
    '/v1/loyalty/rewards',
  };
  if (configPaths.contains(p)) return const Duration(seconds: 120);
  if (p.startsWith('/v1/loyalty/rewards/')) {
    return const Duration(seconds: 120);
  }

  // Discovery, merchants, products, menus and search.
  if (p.startsWith('/v1/discovery')) return const Duration(seconds: 45);
  if (p.startsWith('/v1/merchants') ||
      p.startsWith('/v1/products') ||
      p.startsWith('/v1/menu')) {
    return const Duration(seconds: 30);
  }
  if (p.startsWith('/v1/maps/search')) return const Duration(seconds: 30);
  if (p.startsWith('/v1/bookings')) return const Duration(seconds: 10);

  // Social graph, feed, posts, comments, profiles and communities.
  if (p.startsWith('/v1/social/feed')) return const Duration(seconds: 15);
  if (p.startsWith('/v1/social/trending')) return const Duration(seconds: 20);
  if (p.contains('/comments')) return const Duration(seconds: 15);
  if (p.startsWith('/v1/social/posts')) return const Duration(seconds: 15);
  if (p.startsWith('/v1/social/communities')) return const Duration(seconds: 12);
  if (p.startsWith('/v1/social/follow-requests')) return const Duration(seconds: 10);
  if (p.startsWith('/v1/social/blocks')) return const Duration(seconds: 30);
  if (p.startsWith('/v1/social')) return const Duration(seconds: 15);
  if (p.startsWith('/v1/communities')) return const Duration(seconds: 10);

  // Account-adjacent lists and public profiles.
  if (p.startsWith('/v1/addresses')) return const Duration(seconds: 20);
  if (p.startsWith('/v1/favorites')) return const Duration(seconds: 20);
  if (p.startsWith('/v1/reviews')) return const Duration(seconds: 15);
  if (p.startsWith('/v1/users/')) return const Duration(seconds: 20);
  if (p.startsWith('/v1/referrals')) return const Duration(seconds: 10);
  if (p.startsWith('/v1/loyalty')) return const Duration(seconds: 10);
  if (p.startsWith('/v1/support')) return const Duration(seconds: 10);
  if (p.startsWith('/v1/search')) return const Duration(seconds: 15);

  // Conservative fallback for any other /v1/ GET not explicitly listed above.
  return const Duration(seconds: 5);
}

/// Maps a successful non-GET mutation to the cached GET path prefixes that
/// should be invalidated. Returns an empty list for reads or high-frequency
/// no-op pings (location, typing, quotes, auth token refresh).
List<String> readCacheInvalidationPrefixes(String method, String path) {
  final verb = method.toUpperCase();
  if (verb == 'GET' || verb == 'HEAD' || verb == 'OPTIONS') return const [];
  final q = path.indexOf('?');
  final raw = q >= 0 ? path.substring(0, q) : path;
  final p = raw.trim().toLowerCase();
  if (p.startsWith('/v1/auth') ||
      p.contains('/auth/') ||
      p.contains('/location') ||
      p.contains('/typing') ||
      p.contains('/quote')) {
    return const [];
  }

  final base = path.split('?').first;
  final prefixes = <String>{base};

  if (p.startsWith('/v1/social')) {
    prefixes.addAll(<String>['/v1/social', '/v1/communities']);
    if (p.contains('/comments')) {
      prefixes.addAll(<String>['/v1/social/feed', '/v1/social/posts']);
    }
  }
  if (p.startsWith('/v1/communities')) {
    prefixes.addAll(<String>[
      '/v1/communities',
      '/v1/social/communities',
      '/v1/social/feed',
    ]);
  }
  if (p.startsWith('/v1/cart')) {
    prefixes.add('/v1/cart');
  }
  if (p.startsWith('/v1/orders') || p.startsWith('/v1/checkout')) {
    prefixes.addAll(<String>[
      '/v1/orders',
      '/v1/cart',
      '/v1/loyalty',
      '/v1/referrals',
      '/v1/discovery/home',
    ]);
  }
  if (p.startsWith('/v1/parcel-requests')) {
    prefixes.add('/v1/parcel-requests');
  }
  if (p.startsWith('/v1/courier')) {
    prefixes.addAll(<String>[
      '/v1/courier',
      '/v1/orders',
      '/v1/parcel-requests',
    ]);
  }
  if (p.startsWith('/v1/merchants') ||
      p.startsWith('/v1/merchant/') ||
      p.startsWith('/v1/products') ||
      p.startsWith('/v1/menu')) {
    prefixes.addAll(<String>[
      '/v1/merchants',
      '/v1/discovery',
      '/v1/products',
      '/v1/menu',
    ]);
  }
  if (p.startsWith('/v1/catalog-categories') ||
      p.startsWith('/v1/service-categories')) {
    prefixes.addAll(<String>[
      '/v1/catalog-categories',
      '/v1/service-categories',
    ]);
  }
  if (p.startsWith('/v1/favorites')) {
    prefixes.addAll(<String>['/v1/favorites', '/v1/merchants', '/v1/discovery']);
  }
  if (p.startsWith('/v1/addresses')) {
    prefixes.add('/v1/addresses');
  }
  if (p.startsWith('/v1/users/me')) {
    prefixes.addAll(<String>[
      '/v1/users/me',
      '/v1/social/profile',
      '/v1/social/actors',
      '/v1/social/feed',
    ]);
  }
  if (p.startsWith('/v1/reviews')) {
    prefixes.addAll(<String>['/v1/reviews', '/v1/merchants', '/v1/orders']);
  }
  if (p.startsWith('/v1/bookings')) {
    prefixes.addAll(<String>['/v1/bookings', '/v1/merchants']);
  }
  if (p.startsWith('/v1/referrals')) {
    prefixes.addAll(<String>['/v1/referrals', '/v1/loyalty']);
  }
  if (p.startsWith('/v1/loyalty')) {
    prefixes.addAll(<String>['/v1/loyalty', '/v1/cart']);
  }
  if (p.startsWith('/v1/support')) {
    prefixes.add('/v1/support');
  }
  if (p.startsWith('/v1/search')) {
    prefixes.add('/v1/search');
  }
  return prefixes.toList(growable: false);
}

/// JSON encoding with recursively sorted object keys so semantic equality of
/// two API payloads can be checked with a single string comparison.
String canonicalJsonEncode(dynamic value) => jsonEncode(_canonicalize(value));

dynamic _canonicalize(dynamic value) {
  if (value is Map) {
    final keys = value.keys.map((key) => key.toString()).toList()..sort();
    return <String, dynamic>{
      for (final key in keys) key: _canonicalize(value[key]),
    };
  }
  if (value is List) return <dynamic>[for (final item in value) _canonicalize(item)];
  return value;
}

typedef ApiReadNetworkFetch = Future<dynamic> Function(
  String path, {
  Duration? timeout,
  int? maxAttempts,
  bool cacheResponse,
  bool conditional,
});

/// One cached API GET response for a single account.
class ApiReadCacheEntry {
  ApiReadCacheEntry({
    required this.path,
    required this.accountKey,
    required this.value,
    required this.encoded,
    required this.savedAtMs,
    this.stale = false,
  });

  final String path;
  final String accountKey;
  dynamic value;
  String encoded;
  int savedAtMs;
  bool stale;

  int ageMs([int? nowMs]) =>
      (nowMs ?? DateTime.now().millisecondsSinceEpoch) - savedAtMs;
}

class _BackgroundReadFlight {
  _BackgroundReadFlight(this.accountKey);

  final String accountKey;
  final List<void Function(dynamic fresh)> callbacks =
      <void Function(dynamic fresh)>[];
}

/// Account-scoped, bounded stale-while-revalidate cache for API GET reads.
///
/// - Fresh hit: returns cached immediately without touching the network.
/// - Stale hit: returns cached immediately and revalidates once in the
///   background; emits [updates] (and fires joined callbacks) only when the
///   refreshed payload actually differs from the cached payload.
/// - Miss / explicit force: deduplicated single-flight network fetch.
/// - Mutations bump per-key generations so a slow pre-mutation response can
///   never overwrite or resurrect invalidated data.
class ApiReadCache {
  ApiReadCache(
    this._accountKeyFor,
    this._isOffline,
    this._fetchNetwork,
    this._backend, {
    this.maxEntries = 120,
    this.maxEntryChars = 900000,
    this.maxStale = const Duration(hours: 24),
  });

  final String Function() _accountKeyFor;
  final bool Function() _isOffline;
  final ApiReadNetworkFetch _fetchNetwork;
  final LocalCacheBackend? _backend;

  final int maxEntries;
  final int maxEntryChars;
  final Duration maxStale;

  /// Optional per-call/test TTL override hook (defaults to [readCacheTtlForPath]).
  Duration Function(String path)? ttlResolver;

  final LinkedHashMap<String, ApiReadCacheEntry> _entries =
      LinkedHashMap<String, ApiReadCacheEntry>();
  final Map<String, Future<dynamic>> _inFlightForeground =
      <String, Future<dynamic>>{};
  final Map<String, _BackgroundReadFlight> _inFlightBackground =
      <String, _BackgroundReadFlight>{};
  final Map<String, int> _generation = <String, int>{};
  final Set<String> _bypassFreshOnce = <String>{};
  final Map<String, Duration> _ttlOverrideOnce = <String, Duration>{};
  final Map<String, List<void Function(dynamic fresh)>> _pendingCallbacks =
      <String, List<void Function(dynamic fresh)>>{};
  final Map<String, String> _persistedBackendKeys = <String, String>{};

  final StreamController<String> _updates =
      StreamController<String>.broadcast();

  /// Emits a `path` whenever a background revalidation replaces a cached entry
  /// with a different payload. Foreground fetches never emit here (their callers
  /// already receive the fresh result from their `await`).
  Stream<String> get updates => _updates.stream;

  String _keyFor(String accountKey, String path) => '$accountKey|$path';

  String _backendKeyFor(String accountKey, String path) =>
      'api_read.v1.$accountKey.${base64Url.encode(utf8.encode(path))}';

  /// Runs [run] with one-shot request options applied. Because [get] consumes
  /// those options synchronously, cleanup in `finally` is a no-op for real
  /// clients and prevents leaks when test subclasses override `get(String)`.
  T withRequestOptions<T>(
    String path, {
    bool forceRefresh = false,
    Duration? ttl,
    void Function(dynamic fresh)? onFresh,
    required T Function() run,
  }) {
    final key = _keyFor(_accountKeyFor(), path);
    if (forceRefresh) _bypassFreshOnce.add(key);
    if (ttl != null) _ttlOverrideOnce[key] = ttl;
    if (onFresh != null) {
      _pendingCallbacks
          .putIfAbsent(key, () => <void Function(dynamic)>[])
          .add(onFresh);
    }
    try {
      return run();
    } finally {
      _bypassFreshOnce.remove(key);
      _ttlOverrideOnce.remove(key);
      _pendingCallbacks.remove(key);
    }
  }

  /// Synchronous cache-first lookup. Do not mark `async`: synchronous entry is
  /// what guarantees single-flight registration and option consumption happen
  /// before control returns to callers.
  Future<dynamic> get(
    String path, {
    Duration? timeout,
    int? maxAttempts,
    bool cacheResponse = true,
    bool conditional = true,
  }) {
    final accountKey = _accountKeyFor();
    final key = _keyFor(accountKey, path);
    final ttlOverride = _ttlOverrideOnce.remove(key);
    final bypass = _bypassFreshOnce.remove(key);
    final callbacks = _pendingCallbacks.remove(key) ??
        const <void Function(dynamic)>[];
    final ttl = ttlOverride ?? ttlResolver?.call(path) ?? readCacheTtlForPath(path);

    if (!cacheResponse || ttl <= Duration.zero) {
      return _fetchNetwork(
        path,
        timeout: timeout,
        maxAttempts: maxAttempts,
        cacheResponse: cacheResponse,
        conditional: conditional,
      );
    }

    final entry = _entryFor(key, accountKey, path);
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    if (!bypass &&
        entry != null &&
        !entry.stale &&
        entry.ageMs(nowMs) >= 0 &&
        entry.ageMs(nowMs) < ttl.inMilliseconds) {
      _touch(key, entry);
      return Future<dynamic>.value(entry.value);
    }

    if (entry != null &&
        entry.ageMs(nowMs) >= 0 &&
        entry.ageMs(nowMs) < maxStale.inMilliseconds) {
      if (!bypass) {
        _startBackgroundRefresh(
          path: path,
          key: key,
          accountKey: accountKey,
          entry: entry,
          cacheResponse: cacheResponse,
          conditional: conditional,
          callbacks: callbacks,
        );
        return Future<dynamic>.value(entry.value);
      }
    }

    return _fetchForeground(
      path: path,
      key: key,
      accountKey: accountKey,
      fallbackEntry: entry,
      timeout: timeout,
      maxAttempts: maxAttempts,
      cacheResponse: cacheResponse,
      conditional: conditional,
    );
  }

  Future<dynamic> _fetchForeground({
    required String path,
    required String key,
    required String accountKey,
    required ApiReadCacheEntry? fallbackEntry,
    required Duration? timeout,
    required int? maxAttempts,
    required bool cacheResponse,
    required bool conditional,
  }) {
    final pending = _inFlightForeground[key];
    if (pending != null) return pending;

    final startGen = _generation[key] ?? 0;
    final future = () async {
      try {
        final result = await _fetchNetwork(
          path,
          timeout: timeout,
          maxAttempts: maxAttempts,
          cacheResponse: cacheResponse,
          conditional: conditional,
        );
        if (!_isOffline() &&
            accountKey == _accountKeyFor() &&
            (_generation[key] ?? 0) == startGen) {
          storeForAccount(accountKey, path, result);
        }
        return result;
      } catch (_) {
        final cached = _entries[key] ?? fallbackEntry;
        if (cached != null &&
            cached.accountKey == accountKey &&
            (_generation[key] ?? 0) == startGen) {
          return cached.value;
        }
        rethrow;
      } finally {
        _inFlightForeground.remove(key);
      }
    }();
    _inFlightForeground[key] = future;
    return future;
  }

  void _startBackgroundRefresh({
    required String path,
    required String key,
    required String accountKey,
    required ApiReadCacheEntry entry,
    required bool cacheResponse,
    required bool conditional,
    required List<void Function(dynamic)> callbacks,
  }) {
    final existing = _inFlightBackground[key];
    if (existing != null && existing.accountKey == accountKey) {
      existing.callbacks.addAll(callbacks);
      return;
    }

    final flight = _BackgroundReadFlight(accountKey)..callbacks.addAll(callbacks);
    _inFlightBackground[key] = flight;
    final startGen = _generation[key] ?? 0;
    final previousEncoded = entry.encoded;

    final future = () async {
      try {
        final fresh = await _fetchNetwork(
          path,
          timeout: const Duration(seconds: 12),
          maxAttempts: 1,
          cacheResponse: cacheResponse,
          conditional: conditional,
        );
        if (_isOffline() || accountKey != _accountKeyFor()) return;
        if ((_generation[key] ?? 0) != startGen) return;

        final String encoded;
        try {
          encoded = canonicalJsonEncode(fresh);
        } catch (_) {
          return;
        }
        if (encoded.length > maxEntryChars) return;

        final changed = encoded != previousEncoded ||
            (_entries[key] != null && encoded != _entries[key]!.encoded);
        final stored = storeForAccount(
          accountKey,
          path,
          fresh,
          encodedValue: encoded,
        );
        if (changed && stored) {
          final callbacksToRun =
              List<void Function(dynamic)>.of(flight.callbacks);
          for (final callback in callbacksToRun) {
            try {
              callback(fresh);
            } catch (_) {}
          }
          if (!_updates.isClosed) _updates.add(path);
        }
      } catch (_) {
        // Background refresh is best-effort: visible cached data stays intact.
      } finally {
        if (identical(_inFlightBackground[key], flight)) {
          _inFlightBackground.remove(key);
        }
      }
    }();
    unawaited(future);
  }

  ApiReadCacheEntry? _entryFor(String key, String accountKey, String path) {
    final mem = _entries[key];
    if (mem != null) {
      if (mem.accountKey != accountKey ||
          mem.ageMs() < 0 ||
          mem.ageMs() > maxStale.inMilliseconds) {
        _entries.remove(key);
      } else {
        return mem;
      }
    }

    final backend = _backend;
    if (backend == null) return null;
    final backendKey = _backendKeyFor(accountKey, path);
    try {
      final raw = backend.read(backendKey);
      if (raw == null || raw.isEmpty) return null;
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return null;
      if (decoded['account']?.toString() != accountKey) return null;
      final savedAt = (decoded['savedAt'] as num?)?.toInt() ?? 0;
      final encoded = decoded['encoded'];
      if (encoded is! String) return null;
      final nowMs = DateTime.now().millisecondsSinceEpoch;
      final age = nowMs - savedAt;
      if (age < 0 || age > maxStale.inMilliseconds) {
        unawaited(backend.remove(backendKey));
        return null;
      }
      final value = jsonDecode(encoded);
      final entry = ApiReadCacheEntry(
        path: path,
        accountKey: accountKey,
        value: value,
        encoded: encoded,
        savedAtMs: savedAt,
      );
      _entries[key] = entry;
      _persistedBackendKeys[key] = backendKey;
      _evictIfNeeded();
      return entry;
    } catch (_) {
      unawaited(backend.remove(backendKey));
      return null;
    }
  }

  void _touch(String key, ApiReadCacheEntry entry) {
    _entries.remove(key);
    _entries[key] = entry;
  }

  void _evictIfNeeded() {
    while (_entries.length > maxEntries) {
      final oldestKey = _entries.keys.first;
      _entries.remove(oldestKey);
      final backendKey = _persistedBackendKeys.remove(oldestKey);
      final backend = _backend;
      if (backendKey != null && backend != null) {
        unawaited(backend.remove(backendKey));
      }
    }
  }

  /// Stores a freshly obtained payload (network GET or explicit snapshot such as
  /// a reconciled cart) into the current-account cache.
  bool storeSnapshot(String path, dynamic value) {
    final accountKey = _accountKeyFor();
    final stored = storeForAccount(accountKey, path, value);
    if (stored) {
      _generation[_keyFor(accountKey, path)] =
          (_generation[_keyFor(accountKey, path)] ?? 0) + 1;
    }
    return stored;
  }

  bool storeForAccount(
    String accountKey,
    String path,
    dynamic value, {
    String? encodedValue,
  }) {
    if (value == null) return false;
    final String encoded;
    try {
      encoded = encodedValue ?? canonicalJsonEncode(value);
    } catch (_) {
      return false;
    }
    if (encoded.length > maxEntryChars) return false;
    final key = _keyFor(accountKey, path);
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final entry = ApiReadCacheEntry(
      path: path,
      accountKey: accountKey,
      value: value,
      encoded: encoded,
      savedAtMs: nowMs,
    );
    _touch(key, entry);
    _evictIfNeeded();

    final backend = _backend;
    if (backend != null && path.startsWith('/v1/')) {
      final backendKey = _backendKeyFor(accountKey, path);
      _persistedBackendKeys[key] = backendKey;
      try {
        final envelope = jsonEncode(<String, dynamic>{
          'v': 1,
          'account': accountKey,
          'savedAt': nowMs,
          'encoded': encoded,
        });
        unawaited(backend.write(backendKey, envelope).catchError((Object _) {}));
      } catch (_) {}
    }
    return true;
  }

  /// Returns the cached value for [path] for the current account (regardless of
  /// soft TTL, bounded by [maxStale]), or `null` when nothing usable is cached.
  /// Never falls back to SharedPreferences so [invalidate] and [clear] are
  /// immediately observable by readers.
  dynamic read(String path) {
    final accountKey = _accountKeyFor();
    final key = _keyFor(accountKey, path);
    final entry = _entryFor(key, accountKey, path);
    if (entry == null) return null;
    final age = entry.ageMs();
    if (age < 0 || age > maxStale.inMilliseconds) return null;
    _touch(key, entry);
    return entry.value;
  }

  /// Marks matching current-account entries stale without removing them, so
  /// callers get instant stale data plus a background network revalidation.
  void markStale([String? pathPrefix]) {
    final accountKey = _accountKeyFor();
    for (final entry in _entries.values) {
      if (entry.accountKey != accountKey) continue;
      if (pathPrefix != null && !entry.path.startsWith(pathPrefix)) continue;
      entry.stale = true;
    }
  }

  /// Invalidates matching cached entries for the current account and prevents
  /// any in-flight request started before now from repopulating them.
  void invalidate([String? pathPrefix]) {
    _invalidateForAccount(_accountKeyFor(), pathPrefix);
  }

  void invalidateForMutation(String method, String path) {
    final prefixes = readCacheInvalidationPrefixes(method, path);
    if (prefixes.isEmpty) return;
    final accountKey = _accountKeyFor();
    for (final prefix in prefixes) {
      _invalidateForAccount(accountKey, prefix);
    }
  }

  void _invalidateForAccount(String accountKey, String? pathPrefix) {
    bool matches(String kPath) =>
        pathPrefix == null || kPath.startsWith(pathPrefix);

    final keysToTouch = <String>{};
    for (final entry in _entries.values) {
      if (entry.accountKey == accountKey && matches(entry.path)) {
        keysToTouch.add(_keyFor(accountKey, entry.path));
      }
    }
    for (final key in _generation.keys) {
      if (!key.startsWith('$accountKey|')) continue;
      if (matches(key.substring(accountKey.length + 1))) keysToTouch.add(key);
    }
    for (final key in _inFlightForeground.keys) {
      if (key.startsWith('$accountKey|') &&
          matches(key.substring(accountKey.length + 1))) {
        keysToTouch.add(key);
      }
    }
    for (final key in _inFlightBackground.keys) {
      if (key.startsWith('$accountKey|') &&
          matches(key.substring(accountKey.length + 1))) {
        keysToTouch.add(key);
      }
    }

    for (final key in keysToTouch) {
      _generation[key] = (_generation[key] ?? 0) + 1;
      _entries.remove(key);
    }

    final backend = _backend;
    if (backend != null) {
      final persistedKeys = _persistedBackendKeys.keys.toList();
      for (final cacheKey in persistedKeys) {
        final sep = cacheKey.indexOf('|');
        if (sep < 0) continue;
        final keyAccount = cacheKey.substring(0, sep);
        final keyPath = cacheKey.substring(sep + 1);
        if (keyAccount != accountKey || !matches(keyPath)) continue;
        final backendKey = _persistedBackendKeys.remove(cacheKey);
        if (backendKey != null) {
          unawaited(backend.remove(backendKey));
        }
      }
    }
  }

  /// Drops cached read data for every account (account switch, sign-out, 401).
  void clear() {
    for (final key in _generation.keys.toList()) {
      _generation[key] = (_generation[key] ?? 0) + 1;
    }
    _entries.clear();
    _bypassFreshOnce.clear();
    _ttlOverrideOnce.clear();
    _pendingCallbacks.clear();

    final backend = _backend;
    if (backend != null) {
      final keys = _persistedBackendKeys.values.toSet().toList();
      _persistedBackendKeys.clear();
      for (final backendKey in keys) {
        unawaited(backend.remove(backendKey));
      }
      unawaited(clearAllBackend?.call());
    }
  }

  /// Optional hook to wipe every persisted entry (including ones from a prior
  /// app process whose keys are not in `_persistedBackendKeys`).
  Future<void> Function()? clearAllBackend;

  void dispose() {
    _updates.close();
  }
}

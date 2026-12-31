import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:path_provider/path_provider.dart';

Duration courierReadCacheTtlForPath(String path) {
  final q = path.indexOf('?');
  final raw = (q >= 0 ? path.substring(0, q) : path).trim().toLowerCase();
  if (!raw.startsWith('/v1/')) return Duration.zero;
  const never = <String>[
    '/v1/auth',
    '/v1/payments',
    '/v1/payment',
    '/v1/realtime',
    '/v1/tracking',
    '/v1/chat',
    '/v1/messages',
  ];
  for (final p in never) {
    if (raw.startsWith(p) || raw.contains(p)) return Duration.zero;
  }
  // Live location/tracking paths (including /v1/courier/location) must not be TTL-cached.
  if (raw.contains('/location') || raw.contains('/tracking')) return Duration.zero;
  // Never TTL-cache offer endpoints (courier offer flows are time-sensitive).
  if (raw.contains('/offers')) return Duration.zero;
  if (raw == '/v1/courier/me' || raw.startsWith('/v1/courier/profile')) {
    return const Duration(seconds: 15);
  }
  if (raw.startsWith('/v1/courier/earnings')) return const Duration(seconds: 10);
  if (raw.startsWith('/v1/parcel-requests/courier/history')) {
    return const Duration(seconds: 15);
  }
  if (raw.startsWith('/v1/reviews/pending')) return const Duration(seconds: 10);
  if (raw.startsWith('/v1/maps/config')) return const Duration(seconds: 60);
  if (raw.startsWith('/v1/courier/deliveries')) {
    return const Duration(seconds: 3);
  }
  if (raw.startsWith('/v1/parcel-requests/courier')) {
    return const Duration(seconds: 3);
  }
  if (raw.startsWith('/v1/courier/')) return const Duration(seconds: 8);
  return Duration.zero;
}

bool shouldInvalidateCourierReadCacheForMutation(String method, String path) {
  final verb = method.toUpperCase();
  if (verb == 'GET' || verb == 'HEAD' || verb == 'OPTIONS') return false;
  final q = path.indexOf('?');
  final raw = (q >= 0 ? path.substring(0, q) : path).trim().toLowerCase();
  // High-frequency location pings must not wipe caches.
  if (raw == '/v1/courier/location' || raw.endsWith('/location')) return false;
  if (raw.startsWith('/v1/auth')) return false;
  return raw.startsWith('/v1/');
}

List<String> courierInvalidationPrefixesForMutation(String method, String path) {
  if (!shouldInvalidateCourierReadCacheForMutation(method, path)) {
    return const <String>[];
  }
  final q = path.indexOf('?');
  final raw = q >= 0 ? path.substring(0, q) : path;
  final p = raw.trim().toLowerCase();
  final out = <String>{raw};
  if (p.startsWith('/v1/courier/deliveries')) {
    out.addAll(<String>['/v1/courier/deliveries', '/v1/courier/me', '/v1/courier/earnings']);
  }
  if (p.startsWith('/v1/parcel-requests/courier')) {
    out.addAll(<String>['/v1/parcel-requests/courier', '/v1/courier/me']);
  }
  if (p.startsWith('/v1/courier/me') || p.startsWith('/v1/users/me')) {
    out.addAll(<String>['/v1/courier/me', '/v1/users/me']);
  }
  return out.toList(growable: false);
}

class _CourierCacheEntry {
  _CourierCacheEntry({
    required this.path,
    required this.accountKey,
    required this.value,
    required this.savedAtMs,
  });
  final String path;
  final String accountKey;
  final dynamic value;
  final int savedAtMs;
}

class CourierReadCache {
  CourierReadCache({this.maxEntries = 120, this.maxAge = const Duration(hours: 24)});

  final int maxEntries;
  final Duration maxAge;
  final Map<String, _CourierCacheEntry> _mem = <String, _CourierCacheEntry>{};
  Map<String, dynamic>? _disk;
  String? _diskPath;
  bool _loaded = false;

  String _key(String accountKey, String path) => '$accountKey|$path';

  Future<void> _ensureLoaded() async {
    if (_loaded) return;
    _loaded = true;
    try {
      final dir = await getApplicationSupportDirectory();
      _diskPath = '${dir.path}${Platform.pathSeparator}courier_read_cache_v1.json';
      final file = File(_diskPath!);
      if (!await file.exists()) return;
      final raw = await file.readAsString();
      if (raw.isEmpty) return;
      final decoded = jsonDecode(raw);
      if (decoded is Map<String, dynamic>) {
        _disk = decoded;
      } else if (decoded is Map) {
        _disk = Map<String, dynamic>.from(decoded);
      }
    } catch (_) {
      _disk = <String, dynamic>{};
    }
  }

  Future<void> _persist() async {
    final path = _diskPath;
    if (path == null) return;
    try {
      final file = File(path);
      await file.writeAsString(jsonEncode(_disk ?? <String, dynamic>{}), flush: false);
    } catch (_) {}
  }

  bool _isFresh(_CourierCacheEntry entry, Duration ttl) {
    final age = DateTime.now().millisecondsSinceEpoch - entry.savedAtMs;
    return age >= 0 && age < ttl.inMilliseconds;
  }

  Future<dynamic> readFresh(String accountKey, String path, Duration ttl) async {
    if (ttl <= Duration.zero) return null;
    final key = _key(accountKey, path);
    final mem = _mem[key];
    if (mem != null && mem.accountKey == accountKey && _isFresh(mem, ttl)) {
      return mem.value;
    }
    await _ensureLoaded();
    final disk = _disk;
    if (disk == null) return null;
    final raw = disk[key];
    if (raw is! Map) return null;
    final savedAt = (raw['savedAt'] as num?)?.toInt() ?? 0;
    final age = DateTime.now().millisecondsSinceEpoch - savedAt;
    if (age < 0 || age >= ttl.inMilliseconds || age > maxAge.inMilliseconds) return null;
    final value = raw['value'];
    _mem[key] = _CourierCacheEntry(
      path: path,
      accountKey: accountKey,
      value: value,
      savedAtMs: savedAt,
    );
    _trim();
    return value;
  }

  Future<dynamic> readAny(String accountKey, String path) async {
    final key = _key(accountKey, path);
    final mem = _mem[key];
    if (mem != null && mem.accountKey == accountKey) {
      final age = DateTime.now().millisecondsSinceEpoch - mem.savedAtMs;
      if (age >= 0 && age <= maxAge.inMilliseconds) return mem.value;
    }
    await _ensureLoaded();
    final disk = _disk;
    final raw = disk?[key];
    if (raw is! Map) return null;
    final savedAt = (raw['savedAt'] as num?)?.toInt() ?? 0;
    final age = DateTime.now().millisecondsSinceEpoch - savedAt;
    if (age < 0 || age > maxAge.inMilliseconds) return null;
    return raw['value'];
  }

  Future<void> write(String accountKey, String path, dynamic value) async {
    if (!path.startsWith('/v1/')) return;
    try {
      jsonEncode(value);
    } catch (_) {
      return;
    }
    await _ensureLoaded();
    final key = _key(accountKey, path);
    final now = DateTime.now().millisecondsSinceEpoch;
    _mem[key] = _CourierCacheEntry(
      path: path,
      accountKey: accountKey,
      value: value,
      savedAtMs: now,
    );
    _disk ??= <String, dynamic>{};
    _disk![key] = <String, dynamic>{
      'account': accountKey,
      'path': path,
      'savedAt': now,
      'value': value,
    };
    _trim();
    await _persist();
  }

  void _trim() {
    while (_mem.length > maxEntries) {
      _mem.remove(_mem.keys.first);
    }
    final disk = _disk;
    if (disk == null) return;
    while (disk.length > maxEntries * 2) {
      final first = disk.keys.first;
      disk.remove(first);
    }
  }

  Future<void> invalidate(String accountKey, String prefix) async {
    _mem.removeWhere((k, v) => k.startsWith('$accountKey|') && v.path.startsWith(prefix));
    await _ensureLoaded();
    final disk = _disk;
    if (disk == null) return;
    disk.removeWhere((k, v) {
      if (!k.startsWith('$accountKey|')) return false;
      if (v is Map) return (v['path']?.toString() ?? '').startsWith(prefix);
      return true;
    });
    await _persist();
  }

  Future<void> invalidateForMutation(String accountKey, String method, String path) async {
    final prefixes = courierInvalidationPrefixesForMutation(method, path);
    for (final prefix in prefixes) {
      await invalidate(accountKey, prefix);
    }
  }

  Future<void> clear() async {
    _mem.clear();
    _disk = <String, dynamic>{};
    await _persist();
  }
}

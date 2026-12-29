import 'dart:convert';

import 'feed_cache.dart';

class EtagCacheEntry {
  const EtagCacheEntry({
    required this.etag,
    required this.bodyJson,
    required this.savedAtMs,
  });

  final String etag;
  final String bodyJson;
  final int savedAtMs;
}

/// Conditional-request (`ETag` / `If-None-Match`) cache for GET JSON endpoints.
///
/// Works against any [LocalCacheBackend] (in-memory for tests, file-backed in the
/// app). Pure Dart and deterministic given an injectable [clock] for tests.
class EtagCache {
  EtagCache({
    required LocalCacheBackend backend,
    this.maxEntries = 40,
    this.maxEntryChars = 650000,
    this.maxTotalChars = 4000000,
    DateTime Function()? clock,
  })  : _backend = backend, // ignore: prefer_initializing_formals
        _clock = clock ?? DateTime.now;

  final LocalCacheBackend _backend;
  final int maxEntries;
  final int maxEntryChars;
  final int maxTotalChars;
  final DateTime Function() _clock;

  static const _prefix = 'delivery.etag.v1.';
  static const _indexKey = '$_prefix.index';

  List<String>? _indexCache;

  List<String> get _index {
    if (_indexCache != null) return _indexCache!;
    try {
      final raw = _backend.read(_indexKey);
      final decoded = raw == null ? null : jsonDecode(raw);
      if (decoded is List) {
        _indexCache = decoded.map((e) => e.toString()).toList();
      } else {
        _indexCache = <String>[];
      }
    } catch (_) {
      _indexCache = <String>[];
    }
    return _indexCache!;
  }

  String _entryKey(String path) => '$_prefix.entry.$path';

  EtagCacheEntry? get(String path) {
    try {
      final raw = _backend.read(_entryKey(path));
      if (raw == null || raw.isEmpty) return null;
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return null;
      final etag = decoded['etag']?.toString() ?? '';
      final bodyJson = decoded['bodyJson'];
      if (etag.isEmpty || bodyJson is! String) return null;
      return EtagCacheEntry(
        etag: etag,
        bodyJson: bodyJson,
        savedAtMs: (decoded['savedAt'] as num?)?.toInt() ?? 0,
      );
    } catch (_) {
      return null;
    }
  }

  String? ifNoneMatchFor(String path) => get(path)?.etag;

  Future<void> put(String path, String etag, String bodyJson) async {
    if (etag.trim().isEmpty || bodyJson.isEmpty || bodyJson.length > maxEntryChars) {
      return;
    }
    final payload = jsonEncode({
      'etag': etag.trim(),
      'bodyJson': bodyJson,
      'savedAt': _clock().millisecondsSinceEpoch,
    });
    if (payload.length > maxEntryChars + 256) return;

    await _backend.write(_entryKey(path), payload);
    final index = _index..remove(path);
    index.add(path);

    var total = _indexChars(index);
    final toRemove = <String>[];
    for (final candidate in List<String>.from(index)) {
      if (index.length - toRemove.length <= maxEntries && total <= maxTotalChars) {
        break;
      }
      toRemove.add(candidate);
      final body = _backend.read(_entryKey(candidate));
      total -= body?.length ?? 0;
    }
    for (final victim in toRemove) {
      index.remove(victim);
      await _backend.remove(_entryKey(victim));
    }
    await _persistIndex();
  }

  int _indexChars(List<String> paths) {
    var sum = 0;
    for (final path in paths) {
      sum += _backend.read(_entryKey(path))?.length ?? 0;
    }
    return sum;
  }

  Future<void> remove(String path) async {
    _index.remove(path);
    await Future.wait([
      _backend.remove(_entryKey(path)),
      _persistIndex(),
    ]);
  }

  Future<void> clear() async {
    final index = List<String>.from(_index);
    _index.clear();
    for (final path in index) {
      await _backend.remove(_entryKey(path));
    }
    await _backend.remove(_indexKey);
  }

  Future<void> _persistIndex() => _backend.write(_indexKey, jsonEncode(_index));
}

EtagCache? _sharedEtagCache;

EtagCache get sharedEtagCache =>
    _sharedEtagCache ??= EtagCache(backend: sharedListCacheBackend);

void setSharedEtagCache(EtagCache cache) {
  _sharedEtagCache = cache;
}

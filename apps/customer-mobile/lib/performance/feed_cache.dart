import 'dart:convert';

/// Synchronous key-value backend for instant first-frame reads plus async persistence.
/// `SharedPreferences` on mobile is already memory-backed after `AppStorage.open()`,
/// so [read] completes with zero I/O on the hot path.
abstract class LocalCacheBackend {
  String? read(String key);
  Future<void> write(String key, String value);
  Future<void> remove(String key);
}

class InMemoryLocalCacheBackend implements LocalCacheBackend {
  final Map<String, String> data;

  InMemoryLocalCacheBackend([Map<String, String>? initial]) : data = {...?initial};

  @override
  String? read(String key) => data[key];

  @override
  Future<void> write(String key, String value) async {
    data[key] = value;
  }

  @override
  Future<void> remove(String key) async {
    data.remove(key);
  }
}

/// Identifies a feed item for deduplication and in-place refresh merging.
String feedItemKey(Map<String, dynamic> item) {
  final id = item['id']?.toString().trim();
  if (id != null && id.isNotEmpty) return 'id:$id';
  final author = item['authorEntityId']?.toString() ?? item['authorUserId']?.toString() ?? '';
  final created = item['createdAt']?.toString() ?? '';
  final body = item['body']?.toString() ?? '';
  return 'fallback:$author|$created|${body.hashCode}';
}

/// Merges list items by key without changing the position of already-visible items.
///
/// - Existing items stay at their exact indices (so the list never jumps while reading).
/// - Fresh payloads refresh fields of matching items in place, keeping local-only `_...` keys.
/// - Brand-new items are appended at the end of the current block (page 1 refresh) so the
///   viewport above the user is not pushed down.
List<Map<String, dynamic>> mergeFeedItemsInPlace(
  List<Map<String, dynamic>> existing,
  List<Map<String, dynamic>> fresh, {
  int? maxItems,
}) {
  if (existing.isEmpty) {
    final result = <Map<String, dynamic>>[
      for (final item in fresh) Map<String, dynamic>.from(item),
    ];
    if (maxItems != null && result.length > maxItems) return result.sublist(0, maxItems);
    return result;
  }
  if (fresh.isEmpty) {
    return existing.map((e) => Map<String, dynamic>.from(e)).toList();
  }
  final freshByKey = <String, Map<String, dynamic>>{};
  for (final item in fresh) {
    freshByKey.putIfAbsent(feedItemKey(item), () => item);
  }
  final seen = <String>{};
  final merged = <Map<String, dynamic>>[];
  for (final local in existing) {
    final key = feedItemKey(local);
    if (!seen.add(key)) continue;
    final update = freshByKey.remove(key);
    if (update == null) {
      merged.add(Map<String, dynamic>.from(local));
      continue;
    }
    final combined = <String, dynamic>{...local, ...update};
    for (final entry in local.entries) {
      if (entry.key.startsWith('_') && entry.value != null) {
        combined[entry.key] = entry.value;
      }
    }
    merged.add(combined);
  }
  for (final entry in freshByKey.entries) {
    if (seen.add(entry.key)) merged.add(Map<String, dynamic>.from(entry.value));
  }
  if (maxItems != null && merged.length > maxItems) return merged.sublist(0, maxItems);
  return merged;
}

/// Appends a newly loaded page to already-loaded items, dropping duplicate IDs.
List<Map<String, dynamic>> appendFeedPage(
  List<Map<String, dynamic>> existing,
  List<Map<String, dynamic>> page, {
  int maxItems = 180,
}) {
  final seen = <String>{for (final item in existing) feedItemKey(item)};
  final result = <Map<String, dynamic>>[
    for (final item in existing) Map<String, dynamic>.from(item),
  ];
  for (final item in page) {
    final key = feedItemKey(item);
    if (!seen.add(key)) continue;
    result.add(Map<String, dynamic>.from(item));
    if (result.length >= maxItems) break;
  }
  return result;
}

class FeedSnapshot {
  const FeedSnapshot({
    required this.items,
    required this.cachedAt,
    this.nextCursor,
    this.isFromCache = true,
  });

  final List<Map<String, dynamic>> items;
  final DateTime cachedAt;
  final String? nextCursor;
  final bool isFromCache;
}

/// Persists the first page (plus cursor for page 2) of the feed, Discover and other
/// main lists in a size-bounded, TTL-bounded, account-scoped local store.
class LocalFeedCache {
  LocalFeedCache({
    required LocalCacheBackend backend,
    required this.scopeId,
    this.ttl = const Duration(days: 7),
    this.maxSerializedChars = 750000,
  }) : _backend = backend; // ignore: prefer_initializing_formals

  final LocalCacheBackend _backend;
  final String scopeId;
  final Duration ttl;
  final int maxSerializedChars;

  static const _prefix = 'delivery.list_cache.v1';

  String _key(String name) => '$_prefix.$scopeId.$name';

  FeedSnapshot? readSnapshot(String name, {DateTime? now}) {
    final raw = _backend.read(_key(name));
    if (raw == null || raw.isEmpty) return null;
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return null;
      final savedAtMs = (decoded['savedAt'] as num?)?.toInt() ?? 0;
      final current = (now ?? DateTime.now()).millisecondsSinceEpoch;
      final age = current - savedAtMs;
      if (savedAtMs <= 0 || age < 0 || age > ttl.inMilliseconds) {
        return null;
      }
      final items = asMapList(decoded['items']);
      if (items.isEmpty) return null;
      return FeedSnapshot(
        items: items,
        nextCursor: decoded['nextCursor']?.toString(),
        cachedAt: DateTime.fromMillisecondsSinceEpoch(savedAtMs),
      );
    } catch (_) {
      return null;
    }
  }

  Future<void> saveSnapshot(
    String name, {
    required List<Map<String, dynamic>> items,
    String? nextCursor,
    DateTime? now,
  }) async {
    if (items.isEmpty) return;
    final trimmed = items.take(90).toList();
    var payload = _encodeEnvelope(trimmed, nextCursor, now);
    while (payload.length > maxSerializedChars && trimmed.length > 5) {
      trimmed.removeRange((trimmed.length * 0.75).floor(), trimmed.length);
      payload = _encodeEnvelope(trimmed, nextCursor, now);
    }
    if (payload.length > maxSerializedChars) return;
    await _backend.write(_key(name), payload);
  }

  String? readJson(String name, {DateTime? now}) {
    final raw = _backend.read(_key('json.$name'));
    if (raw == null) return null;
    try {
      final map = jsonDecode(raw);
      if (map is! Map) return null;
      final savedAtMs = (map['savedAt'] as num?)?.toInt() ?? 0;
      final age = (now ?? DateTime.now()).millisecondsSinceEpoch - savedAtMs;
      if (savedAtMs <= 0 || age < 0 || age > ttl.inMilliseconds) return null;
      return map['value'] == null ? null : jsonEncode(map['value']);
    } catch (_) {
      return null;
    }
  }

  dynamic readValue(String name, {DateTime? now}) {
    final raw = readJson(name, now: now);
    return raw == null ? null : jsonDecode(raw);
  }

  Future<void> saveValue(String name, dynamic value, {DateTime? now}) async {
    if (value == null) return;
    final encoded = jsonEncode({
      'savedAt': (now ?? DateTime.now()).millisecondsSinceEpoch,
      'value': value,
    });
    if (encoded.length > maxSerializedChars) return;
    await _backend.write(_key('json.$name'), encoded);
  }

  String _encodeEnvelope(List<Map<String, dynamic>> items, String? nextCursor, DateTime? now) {
    return jsonEncode({
      'version': 1,
      'savedAt': (now ?? DateTime.now()).millisecondsSinceEpoch,
      'nextCursor': nextCursor,
      'items': items,
    });
  }
}

/// Shared process-wide list cache backend. `main()` replaces this with a disk-backed
/// implementation before `runApp`; tests and cold widget pumps get an isolated
/// in-memory backend by default (no cross-test/process leakage).
LocalCacheBackend? _sharedListCacheBackend;

LocalCacheBackend get sharedListCacheBackend =>
    _sharedListCacheBackend ?? InMemoryLocalCacheBackend();

void setSharedListCacheBackend(LocalCacheBackend backend) {
  _sharedListCacheBackend = backend;
}

List<Map<String, dynamic>> asMapList(dynamic raw) {
  if (raw is! List) return const [];
  return [
    for (final item in raw)
      if (item is Map) Map<String, dynamic>.from(item),
  ];
}

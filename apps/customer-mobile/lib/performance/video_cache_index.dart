import 'dart:convert';

import 'cache_policy.dart';

class VideoCacheEntry {
  const VideoCacheEntry({
    required this.key,
    required this.fileName,
    required this.sizeBytes,
    required this.lastUsedMs,
  });

  final String key;
  final String fileName;
  final int sizeBytes;
  final int lastUsedMs;

  Map<String, dynamic> toJson() => {
        'key': key,
        'fileName': fileName,
        'sizeBytes': sizeBytes,
        'lastUsedMs': lastUsedMs,
      };

  factory VideoCacheEntry.fromJson(Map<String, dynamic> json) => VideoCacheEntry(
        key: json['key']?.toString() ?? '',
        fileName: json['fileName']?.toString() ?? '',
        sizeBytes: (json['sizeBytes'] as num?)?.toInt() ?? 0,
        lastUsedMs: (json['lastUsedMs'] as num?)?.toInt() ?? 0,
      );
}

/// Pure Dart LRU index of cached videos on disk, bounded by byte size, file count and TTL.
class VideoCacheIndex {
  VideoCacheIndex({
    this.maxBytes = 160 * 1024 * 1024,
    this.maxFiles = 40,
    this.ttl = const Duration(days: 7),
    Map<String, VideoCacheEntry>? entries,
  }) : _entries = {...?entries};

  final int maxBytes;
  final int maxFiles;
  final Duration ttl;
  final Map<String, VideoCacheEntry> _entries;

  Map<String, VideoCacheEntry> get entries => Map<String, VideoCacheEntry>.unmodifiable(_entries);

  int get totalBytes => _entries.values.fold<int>(0, (sum, e) => sum + e.sizeBytes);
  int get length => _entries.length;

  VideoCacheEntry? lookup(String key, {int? nowMs}) {
    final entry = _entries[key];
    if (entry == null) return null;
    final now = nowMs ?? DateTime.now().millisecondsSinceEpoch;
    if (now - entry.lastUsedMs > ttl.inMilliseconds) {
      _entries.remove(key);
      return null;
    }
    final updated = VideoCacheEntry(
      key: entry.key,
      fileName: entry.fileName,
      sizeBytes: entry.sizeBytes,
      lastUsedMs: now,
    );
    _entries[key] = updated;
    return updated;
  }

  VideoCacheEntry? peek(String key) => _entries[key];

  void record({
    required String key,
    required String fileName,
    required int sizeBytes,
    required int nowMs,
  }) {
    if (sizeBytes <= 0 || sizeBytes > maxBytes) return;
    _entries[key] = VideoCacheEntry(
      key: key,
      fileName: fileName,
      sizeBytes: sizeBytes,
      lastUsedMs: nowMs,
    );
  }

  void remove(String key) => _entries.remove(key);

  void clear() => _entries.clear();

  /// Returns the list of entries to delete to satisfy size/count/TTL budgets.
  List<VideoCacheEntry> prune({
    required int nowMs,
    Set<String> protectedKeys = const <String>{},
  }) {
    final expired = <VideoCacheEntry>[];
    for (final entry in _entries.values) {
      if (nowMs - entry.lastUsedMs > ttl.inMilliseconds && !protectedKeys.contains(entry.key)) {
        expired.add(entry);
      }
    }
    for (final e in expired) {
      _entries.remove(e.key);
    }
    final evictKeys = planLruEvictions(
      entries: [
        for (final e in _entries.values)
          LruSizeEntry(key: e.key, sizeBytes: e.sizeBytes, lastUsedMs: e.lastUsedMs),
      ],
      maxBytes: maxBytes,
      maxEntries: maxFiles,
      protectedKeys: protectedKeys,
    ).toSet();
    final toRemove = <VideoCacheEntry>[];
    for (final key in evictKeys) {
      final entry = _entries.remove(key);
      if (entry != null) toRemove.add(entry);
    }
    return [...expired, ...toRemove];
  }

  String encode() => jsonEncode({
        'version': 1,
        'entries': [for (final e in _entries.values) e.toJson()],
      });

  static VideoCacheIndex decode(
    String raw, {
    int maxBytes = 160 * 1024 * 1024,
    int maxFiles = 40,
    Duration ttl = const Duration(days: 7),
  }) {
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return VideoCacheIndex(maxBytes: maxBytes, maxFiles: maxFiles, ttl: ttl);
      final list = decoded['entries'];
      final map = <String, VideoCacheEntry>{};
      if (list is List) {
        for (final item in list) {
          if (item is Map) {
            final entry = VideoCacheEntry.fromJson(Map<String, dynamic>.from(item));
            if (entry.key.isNotEmpty && entry.fileName.isNotEmpty) {
              map[entry.key] = entry;
            }
          }
        }
      }
      return VideoCacheIndex(maxBytes: maxBytes, maxFiles: maxFiles, ttl: ttl, entries: map);
    } catch (_) {
      return VideoCacheIndex(maxBytes: maxBytes, maxFiles: maxFiles, ttl: ttl);
    }
  }
}

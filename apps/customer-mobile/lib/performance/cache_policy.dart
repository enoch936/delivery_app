import 'dart:collection';

/// Immutable LRU metadata entry used by the byte-budget eviction planner.
class LruSizeEntry {
  const LruSizeEntry({
    required this.key,
    required this.sizeBytes,
    required this.lastUsedMs,
  });

  final String key;
  final int sizeBytes;
  final int lastUsedMs;
}

/// Returns the keys that must be evicted (oldest used first, never [protectedKeys])
/// so total bytes stay <= [maxBytes] and entry count <= [maxEntries] after adding
/// [incomingBytes] for key [incomingKey] (which may already exist in [entries]).
List<String> planLruEvictions({
  required List<LruSizeEntry> entries,
  required int maxBytes,
  int? maxEntries,
  int incomingBytes = 0,
  String? incomingKey,
  Set<String> protectedKeys = const <String>{},
}) {
  final effective = <String, LruSizeEntry>{};
  for (final entry in entries) {
    if (entry.key == incomingKey) continue;
    effective[entry.key] = entry;
  }
  final protectedInBudget = effective.entries
      .where((e) => protectedKeys.contains(e.key))
      .toList();
  final candidates = effective.entries
      .where((e) => !protectedKeys.contains(e.key))
      .toList()
    ..sort((a, b) => a.value.lastUsedMs.compareTo(b.value.lastUsedMs));

  var usedBytes = protectedInBudget.fold<int>(0, (sum, e) => sum + e.value.sizeBytes);
  usedBytes += candidates.fold<int>(0, (sum, e) => sum + e.value.sizeBytes);
  usedBytes += incomingBytes;
  var count = protectedInBudget.length + candidates.length + (incomingKey != null ? 1 : 0);

  final evicted = <String>[];
  for (final candidate in candidates) {
    final bytesOk = usedBytes <= maxBytes;
    final countOk = maxEntries == null || count <= maxEntries;
    if (bytesOk && countOk) break;
    evicted.add(candidate.key);
    usedBytes -= candidate.value.sizeBytes;
    count--;
  }
  return evicted;
}

/// Tracks at most [maxPlayers] live media player handles and disposes the least
/// recently used unpinned players when new ones are registered.
///
/// Pure Dart so the eviction behavior can be verified with fake controllers.
class BoundedPlayerPool<T> {
  BoundedPlayerPool({
    this.maxPlayers = 3,
    required void Function(T handle) dispose,
    void Function(String id, T handle)? onEvict,
  })  : _dispose = dispose, // ignore: prefer_initializing_formals
        _onEvict = onEvict; // ignore: prefer_initializing_formals

  final int maxPlayers;
  final void Function(T handle) _dispose;
  final void Function(String id, T handle)? _onEvict;
  final Map<String, T> _handles = <String, T>{};
  final Set<String> _pinned = <String>{};
  final LinkedHashSet<String> _recency = LinkedHashSet<String>();

  int get length => _handles.length;
  Set<String> get activeIds => Set<String>.unmodifiable(_handles.keys);
  bool contains(String id) => _handles.containsKey(id);
  T? operator [](String id) => _handles[id];

  void register(String id, T handle, {bool pinned = false}) {
    if (_handles.containsKey(id) && identical(_handles[id], handle)) {
      touch(id);
      if (pinned) _pinned.add(id);
      return;
    }
    final previous = _handles.remove(id);
    _recency.remove(id);
    if (previous != null) _dispose(previous);
    if (pinned) {
      _pinned.add(id);
    } else {
      _pinned.remove(id);
    }
    _handles[id] = handle;
    _recency.add(id);
    _enforceLimit();
  }

  void setPinned(String id, bool pinned) {
    if (!_handles.containsKey(id)) return;
    if (pinned) {
      _pinned.add(id);
    } else {
      _pinned.remove(id);
    }
  }

  void touch(String id) {
    if (!_handles.containsKey(id)) return;
    _recency.remove(id);
    _recency.add(id);
  }

  void release(String id) {
    _evictInternal(id, notifyEvict: false);
  }

  void _evictInternal(String id, {required bool notifyEvict}) {
    final handle = _handles.remove(id);
    _recency.remove(id);
    _pinned.remove(id);
    if (handle != null) {
      if (notifyEvict) _onEvict?.call(id, handle);
      _dispose(handle);
    }
  }

  void releaseAll() {
    for (final id in _handles.keys.toList()) {
      release(id);
    }
  }

  /// Disposes least-recently-used unpinned handles until `length <= maxPlayers`.
  /// Returns the number of handles evicted.
  int _enforceLimit() {
    var evicted = 0;
    final candidates = _recency.where((id) => !_pinned.contains(id)).toList();
    for (final id in candidates) {
      if (_handles.length <= maxPlayers) break;
      _evictInternal(id, notifyEvict: true);
      evicted++;
    }
    // If pinned handles alone exceed maxPlayers, evict oldest pinned non-current ones
    // only as a last resort so we never leak memory unboundedly.
    if (_handles.length > maxPlayers) {
      for (final id in _recency.toList()) {
        if (_handles.length <= maxPlayers) break;
        _evictInternal(id, notifyEvict: true);
        evicted++;
      }
    }
    return evicted;
  }
}

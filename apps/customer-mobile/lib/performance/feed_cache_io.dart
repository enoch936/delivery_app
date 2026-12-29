import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:path_provider/path_provider.dart';

import 'feed_cache.dart';

/// Disk-backed [LocalCacheBackend] with an in-memory mirror.
///
/// - Files live in their own directory (never in `SharedPreferences`, whose Android
///   implementation rewrites a single XML file on every write).
/// - All files are read concurrently once during `open()` (before `runApp`), so
///   [read] on the first frame is a pure in-memory map lookup.
/// - Writes update memory synchronously and persist asynchronously (serialized).
class PersistentLocalCacheBackend implements LocalCacheBackend {
  PersistentLocalCacheBackend._(
    this.directory,
    this._byKey, {
    required this.maxFiles,
    required this.maxTotalBytes,
  });

  final Directory directory;
  final Map<String, String> _byKey;
  final int maxFiles;
  final int maxTotalBytes;

  final Map<String, int> _lastTouchedMs = <String, int>{};
  Future<void> _writeTail = Future<void>.value();

  static Future<PersistentLocalCacheBackend> open({
    required String folderName,
    Future<Directory> Function()? directoryProvider,
    int maxFiles = 120,
    int maxTotalBytes = 8 * 1024 * 1024,
  }) async {
    final dir = await (directoryProvider != null
        ? directoryProvider()
        : _defaultDirectory(folderName));
    if (!dir.existsSync()) {
      dir.createSync(recursive: true);
    }
    final files = <File>[];
    await for (final entity in dir.list()) {
      if (entity is! File) continue;
      if (entity.path.endsWith('.json')) {
        files.add(entity);
      } else if (entity.path.endsWith('.tmp')) {
        try {
          await entity.delete();
        } catch (_) {}
      }
    }

    final loaded = await Future.wait(files.map((file) async {
      try {
        final raw = await file.readAsString();
        if (raw.isEmpty || raw.length > 2 * 1024 * 1024) return null;
        final decoded = jsonDecode(raw);
        if (decoded is! Map) return null;
        final key = decoded['key']?.toString();
        final value = decoded['value'];
        if (key == null || value is! String) return null;
        final stat = await file.stat();
        return _LoadedFile(file, key, value, stat.modified.millisecondsSinceEpoch, raw.length);
      } catch (_) {
        return null;
      }
    }));

    final valid = loaded.whereType<_LoadedFile>().toList()
      ..sort((a, b) => b.modifiedMs.compareTo(a.modifiedMs));
    final keep = <String, String>{};
    var usedBytes = 0;
    final keepPaths = <String>{};
    for (final item in valid) {
      if (keep.length >= maxFiles || usedBytes + item.byteLength > maxTotalBytes) {
        try {
          await item.file.delete();
        } catch (_) {}
        continue;
      }
      keep[item.key] = item.value;
      keepPaths.add(item.file.path);
      usedBytes += item.byteLength;
    }
    // Also remove corrupt/unreadable files we skipped above.
    for (final file in files) {
      if (!keepPaths.contains(file.path)) {
        try {
          await file.delete();
        } catch (_) {}
      }
    }

    final backend = PersistentLocalCacheBackend._(
      dir,
      keep,
      maxFiles: maxFiles,
      maxTotalBytes: maxTotalBytes,
    );
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    for (final item in valid) {
      if (keep.containsKey(item.key)) backend._lastTouchedMs[item.key] = item.modifiedMs;
    }
    backend._lastTouchedMs.removeWhere((k, _) => !keep.containsKey(k));
    for (final key in keep.keys) {
      backend._lastTouchedMs.putIfAbsent(key, () => nowMs);
    }
    return backend;
  }

  static Future<Directory> _defaultDirectory(String folderName) async {
    final base = await getApplicationSupportDirectory();
    return Directory('${base.path}/$folderName');
  }

  String _fileNameFor(String key) =>
      '${sha256.convert(utf8.encode(key)).toString()}.json';

  File _fileForKey(String key) =>
      File('${directory.path}/${_fileNameFor(key)}');

  @override
  String? read(String key) => _byKey[key];

  @override
  Future<void> write(String key, String value) {
    _byKey[key] = value;
    _lastTouchedMs[key] = DateTime.now().millisecondsSinceEpoch;
    return _enqueueDisk(() async {
      final encoded = jsonEncode({'key': key, 'value': value});
      if (encoded.length > maxTotalBytes) return;
      final target = _fileForKey(key);
      final tmp = File('${target.path}.tmp');
      await tmp.writeAsString(encoded, flush: true);
      if (target.existsSync()) await target.delete();
      await tmp.rename(target.path);
      await _pruneToBudget();
    });
  }

  @override
  Future<void> remove(String key) {
    _byKey.remove(key);
    _lastTouchedMs.remove(key);
    return _enqueueDisk(() async {
      final file = _fileForKey(key);
      if (file.existsSync()) await file.delete();
    });
  }

  /// Removes keys matching [predicate] (for account-switch / sign-out cleanup).
  Future<void> clearWhere(bool Function(String key) predicate) {
    final removedKeys = _byKey.keys.where(predicate).toList();
    for (final key in removedKeys) {
      _byKey.remove(key);
      _lastTouchedMs.remove(key);
    }
    return _enqueueDisk(() async {
      for (final key in removedKeys) {
        final file = _fileForKey(key);
        if (file.existsSync()) {
          try {
            await file.delete();
          } catch (_) {}
        }
      }
    });
  }

  Future<void> clearAll() => clearWhere((_) => true);

  Future<void> _pruneToBudget() async {
    if (_byKey.length <= maxFiles && _totalChars() <= maxTotalBytes ~/ 2) return;
    final entries = _byKey.entries.toList()
      ..sort((a, b) => (_lastTouchedMs[a.key] ?? 0).compareTo(_lastTouchedMs[b.key] ?? 0));
    final toRemove = <String>{};
    var total = _totalChars();
    for (final entry in entries) {
      if (_byKey.length - toRemove.length <= maxFiles &&
          total <= maxTotalBytes ~/ 2) {
        break;
      }
      toRemove.add(entry.key);
      total -= entry.value.length;
    }
    for (final key in toRemove) {
      _byKey.remove(key);
      final file = _fileForKey(key);
      if (file.existsSync()) {
        try {
          await file.delete();
        } catch (_) {}
      }
    }
  }

  int _totalChars() {
    var sum = 0;
    for (final v in _byKey.values) {
      sum += v.length;
    }
    return sum;
  }

  Future<void> _enqueueDisk(Future<void> Function() action) {
    final next = _writeTail.then((_) => action()).catchError((Object _) {});
    _writeTail = next;
    return next;
  }
}

class _LoadedFile {
  const _LoadedFile(
    this.file,
    this.key,
    this.value,
    this.modifiedMs,
    this.byteLength,
  );

  final File file;
  final String key;
  final String value;
  final int modifiedMs;
  final int byteLength;
}

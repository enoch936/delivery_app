import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:path_provider/path_provider.dart';

import 'perf_monitor.dart';
import 'video_cache_index.dart';

class VideoSourcePlan {
  const VideoSourcePlan({
    required this.url,
    required this.isHls,
  });

  final String url;
  final bool isHls;
}

/// Prefers an adaptive HLS stream when available so playback starts without
/// downloading the whole file. Progressive URLs are returned as-is.
VideoSourcePlan selectVideoSource({required String url, String? hlsUrl}) {
  final adaptive = hlsUrl?.trim();
  if (adaptive != null && adaptive.isNotEmpty) {
    return VideoSourcePlan(url: adaptive, isHls: true);
  }
  final clean = url.split('?').first.toLowerCase();
  if (clean.endsWith('.m3u8')) return VideoSourcePlan(url: url, isHls: true);
  return VideoSourcePlan(url: url, isHls: false);
}

/// Disk cache for progressive videos with an LRU byte budget (default 160 MB).
/// HLS streams are never whole-file cached (they stream adaptively from the host).
class VideoDiskCache {
  VideoDiskCache({
    this.maxBytes = 160 * 1024 * 1024,
    this.maxPrefetchFileBytes = 40 * 1024 * 1024,
    this.maxFiles = 40,
    http.Client? httpClient,
    Future<Directory> Function()? directoryProvider,
  })  : _http = httpClient ?? http.Client(),
        _directoryProvider = directoryProvider ?? _defaultDirectory;

  static final VideoDiskCache instance = VideoDiskCache();

  final int maxBytes;
  final int maxPrefetchFileBytes;
  final int maxFiles;
  final http.Client _http;
  final Future<Directory> Function() _directoryProvider;

  VideoCacheIndex? _index;
  Directory? _directory;
  Future<void>? _initFuture;
  final Map<String, Future<File?>> _inFlight = <String, Future<File?>>{};
  final Set<String> _activeFiles = <String>{};
  final Set<String> _protectedKeys = <String>{};
  Future<void> _persistTail = Future<void>.value();

  static Future<Directory> _defaultDirectory() async {
    final base = await getTemporaryDirectory();
    return Directory('${base.path}/delivery_video_cache');
  }

  String _keyFor(String url) => sha256.convert(utf8.encode(url)).toString();

  Future<void> init() => _initFuture ??= _loadIndex();

  Future<void> _loadIndex() async {
    try {
      final dir = await _directoryProvider();
      if (!dir.existsSync()) dir.createSync(recursive: true);
      _directory = dir;
      final indexFile = File('${dir.path}/index.json');
      if (indexFile.existsSync()) {
        _index = VideoCacheIndex.decode(
          await indexFile.readAsString(),
          maxBytes: maxBytes,
          maxFiles: maxFiles,
        );
      } else {
        _index = VideoCacheIndex(maxBytes: maxBytes, maxFiles: maxFiles);
      }
      await _sweepOrphansAndPrune(includeUntrackedMp4: true);
    } catch (e) {
      debugPrint('[PERF] video cache init skipped: $e');
      _index ??= VideoCacheIndex(maxBytes: maxBytes, maxFiles: maxFiles);
    }
  }

  Future<VideoCacheIndex> _readyIndex() async {
    await init();
    return _index!;
  }

  Future<File> _fileFor(VideoCacheIndex index, String fileName) async {
    final dir = _directory ?? await _directoryProvider();
    _directory = dir;
    return File('${dir.path}/$fileName');
  }

  /// Returns a local file path if the video is already cached on disk, and marks
  /// it protected from eviction while a player is using it.
  Future<String?> getCachedPath(String url) async {
    final key = _keyFor(url);
    final index = await _readyIndex();
    final entry = index.lookup(key);
    if (entry == null) return null;
    final file = await _fileFor(index, entry.fileName);
    if (!file.existsSync()) {
      index.remove(key);
      unawaited(_persistIndex());
      return null;
    }
    PerfMonitor.instance.recordVideoCacheAccess(fromCache: true);
    unawaited(_persistIndex());
    PerfMonitor.instance.updateStorageStats(
      videoBytes: index.totalBytes,
      videoFiles: index.length,
    );
    return file.path;
  }

  void markProtected(String url, bool protected) {
    final key = _keyFor(url);
    if (protected) {
      _protectedKeys.add(key);
    } else {
      _protectedKeys.remove(key);
    }
  }

  /// Downloads and stores a progressive video on disk. Concurrent calls for the
  /// same URL share one download.
  Future<File?> cache(
    String url, {
    Map<String, String>? headers,
    bool prefetch = false,
  }) {
    final existing = _inFlight[url];
    if (existing != null) return existing;
    final task = _downloadToDisk(url, headers: headers, prefetch: prefetch);
    _inFlight[url] = task;
    return task.whenComplete(() {
      _inFlight.remove(url);
    });
  }

  Future<File?> _downloadToDisk(
    String url, {
    Map<String, String>? headers,
    required bool prefetch,
  }) async {
    final plan = selectVideoSource(url: url);
    if (plan.isHls) return null;
    final index = await _readyIndex();
    final key = _keyFor(url);
    final fileName = '$key.mp4';
    final target = await _fileFor(index, fileName);
    if (target.existsSync() && target.lengthSync() > 0) {
      index.record(key: key, fileName: fileName, sizeBytes: target.lengthSync(), nowMs: DateTime.now().millisecondsSinceEpoch);
      return target;
    }

    final cap = prefetch ? maxPrefetchFileBytes : maxBytes ~/ 2;
    final part = await _fileFor(index, '$key.mp4.part');
    http.StreamedResponse? response;
    IOSink? sink;
    try {
      final request = http.Request('GET', Uri.parse(plan.url));
      if (headers != null) request.headers.addAll(headers);
      response = await _http.send(request).timeout(const Duration(seconds: 20));
      if (response.statusCode < 200 || response.statusCode >= 300) return null;
      final contentLength = response.contentLength;
      if (contentLength != null && contentLength > cap) return null;
      if (part.existsSync()) part.deleteSync();
      _activeFiles.add(part.path);
      sink = part.openWrite();
      var written = 0;
      await for (final chunk in response.stream) {
        written += chunk.length;
        if (written > cap) return null;
        sink.add(chunk);
      }
      await sink.flush();
      await sink.close();
      sink = null;
      if (!part.existsSync() || part.lengthSync() == 0) return null;
      if (target.existsSync()) target.deleteSync();
      await part.rename(target.path);
      index.record(
        key: key,
        fileName: fileName,
        sizeBytes: target.lengthSync(),
        nowMs: DateTime.now().millisecondsSinceEpoch,
      );
      await _sweepOrphansAndPrune();
      return target;
    } catch (_) {
      return null;
    } finally {
      _activeFiles.remove(part.path);
      if (sink != null) await sink.close();
      try {
        if (part.existsSync()) part.deleteSync();
      } catch (_) {}
    }
  }

  Future<void> _sweepOrphansAndPrune({bool includeUntrackedMp4 = false}) async {
    final index = _index;
    final dir = _directory;
    if (index == null || dir == null || !dir.existsSync()) return;
    final nowMs = DateTime.now().millisecondsSinceEpoch;
    final victims = index.prune(nowMs: nowMs, protectedKeys: _protectedKeys);
    for (final victim in victims) {
      final file = await _fileFor(index, victim.fileName);
      try {
        if (file.existsSync()) await file.delete();
      } catch (_) {}
    }
    // Remove orphan .part files from interrupted sessions (never active downloads).
    // Only delete untracked .mp4 files during initial load, before downloads start.
    final knownFiles = index.entries.values.map((e) => e.fileName).toSet();
    try {
      await for (final entity in dir.list()) {
        if (entity is! File || _activeFiles.contains(entity.path)) continue;
        final name = entity.path.split(Platform.pathSeparator).last;
        final stalePart = entity.path.endsWith('.part');
        final orphanMp4 = includeUntrackedMp4 &&
            entity.path.endsWith('.mp4') &&
            !knownFiles.contains(name);
        if (stalePart || orphanMp4) {
          try {
            await entity.delete();
          } catch (_) {}
        }
      }
    } catch (_) {}
    await _persistIndex();
  }

  /// Deletes all cached video files (used on sign-out / account switch).
  Future<void> clear() async {
    _protectedKeys.clear();
    _inFlight.clear();
    final index = await _readyIndex();
    index.clear();
    await _sweepOrphansAndPrune();
  }

  Future<void> _writeIndexSnapshot(String snapshot, Directory dir, int bytes, int files) async {
    try {
      final file = File('${dir.path}/index.json');
      final tmp = File('${dir.path}/index.json.tmp');
      await tmp.writeAsString(snapshot, flush: true);
      if (file.existsSync()) await file.delete();
      await tmp.rename(file.path);
      PerfMonitor.instance.updateStorageStats(
        videoBytes: bytes,
        videoFiles: files,
      );
    } catch (_) {}
  }

  Future<void> _persistIndex() {
    final index = _index;
    final dir = _directory;
    if (index == null || dir == null) return Future<void>.value();
    final snapshot = index.encode();
    final bytes = index.totalBytes;
    final files = index.length;
    final next = _persistTail.then((_) => _writeIndexSnapshot(snapshot, dir, bytes, files));
    _persistTail = next.catchError((Object _) {});
    return next;
  }

  Future<int> getTotalBytes() async {
    final index = await _readyIndex();
    return index.totalBytes;
  }
}

/// Serial prefetch queue for preloading the next video in the feed while the current
/// one plays. Keeps concurrency at 1 and yields when the app is backgrounded.
class VideoPrefetchQueue {
  VideoPrefetchQueue({VideoDiskCache? diskCache}) : _diskCache = diskCache ?? VideoDiskCache.instance;

  final VideoDiskCache _diskCache;
  final List<_PrefetchTask> _queue = <_PrefetchTask>[];
  final Set<String> _queued = <String>{};
  bool _running = false;
  bool enabled = true;

  /// Pending (not yet started) URLs in priority order.
  List<String> get pendingUrls =>
      List<String>.unmodifiable(_queue.map((task) => task.url));

  /// Appends a single URL to the prefetch queue. When more than two items are
  /// waiting, the least-recent (tail) item is dropped so the closest next videos
  /// are never evicted by far-away posts.
  void enqueue(String? url, {Map<String, String>? headers}) {
    if (!enabled || url == null || url.trim().isEmpty) return;
    final clean = url.trim();
    // Adaptive HLS streams segments on demand and are not whole-file cached.
    if (selectVideoSource(url: clean).isHls) return;
    if (_queued.contains(clean)) return;
    _queued.add(clean);
    _queue.add(_PrefetchTask(clean, headers));
    while (_queue.length > 2) {
      final removed = _queue.removeLast();
      _queued.remove(removed.url);
    }
    unawaited(_pump());
  }

  /// Reconciles pending downloads with the next 1–2 videos after the active post.
  /// [urls] is ordered highest priority first; anything still queued that is no
  /// longer wanted is dropped so scrolling never downloads stale backlogs before
  /// the videos the user is about to watch. An in-flight download finishes and
  /// lands on disk cache (and is protected from LRU while playing).
  void prioritizeNext(
    Iterable<String?> urls, {
    Map<String, String>? headers,
    Map<String, String>? Function(String url)? headersResolver,
  }) {
    if (!enabled) return;
    final desired = <String>[];
    for (final raw in urls) {
      final clean = raw?.trim() ?? '';
      if (clean.isEmpty || selectVideoSource(url: clean).isHls) continue;
      if (!desired.contains(clean)) desired.add(clean);
      if (desired.length >= 2) break;
    }
    final existing = <String, _PrefetchTask>{
      for (final task in _queue) task.url: task,
    };
    _queue.clear();
    _queued.clear();
    for (final url in desired) {
      _queue.add(
        existing[url] ??
            _PrefetchTask(url, headersResolver?.call(url) ?? headers),
      );
      _queued.add(url);
    }
    unawaited(_pump());
  }

  Future<void> _pump() async {
    if (_running) return;
    _running = true;
    try {
      while (_queue.isNotEmpty) {
        final task = _queue.removeAt(0);
        _queued.remove(task.url);
        try {
          final cached = await _diskCache.getCachedPath(task.url);
          if (cached == null) {
            await _diskCache.cache(task.url, headers: task.headers, prefetch: true);
          }
        } catch (_) {}
      }
    } finally {
      _running = false;
    }
  }

  void clear() {
    _queue.clear();
    _queued.clear();
  }
}

class _PrefetchTask {
  const _PrefetchTask(this.url, this.headers);
  final String url;
  final Map<String, String>? headers;
}

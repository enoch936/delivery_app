import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

/// Runtime performance metrics for feed, image and video caching.
///
/// Prints concise `[PERF]` lines to debug logs and powers an opt-in debug overlay
/// (`--dart-define=PERF_OVERLAY=true` in debug builds).
class PerfMonitor extends ChangeNotifier {
  PerfMonitor._();

  static final PerfMonitor instance = PerfMonitor._();

  int appStartMs = DateTime.now().millisecondsSinceEpoch;
  int? firstContentMs;
  bool firstContentFromCache = false;
  String firstContentSource = 'feed';
  int? firstImageMs;
  bool firstImageFromCache = false;
  int? firstVideoFrameMs;
  bool firstVideoFromCache = false;

  int feedCacheHits = 0;
  int feedCacheMisses = 0;
  int imageCacheHits = 0;
  int imageCacheMisses = 0;
  int videoCacheHits = 0;
  int videoCacheMisses = 0;
  int etagRevalidations304 = 0;
  int etag200Responses = 0;

  void recordVideoCacheAccess({required bool fromCache}) {
    if (fromCache) {
      videoCacheHits++;
    } else {
      videoCacheMisses++;
    }
    _notifySoon();
  }

  void recordEtag304() {
    etagRevalidations304++;
    _notifySoon();
  }

  void recordEtag200() {
    etag200Responses++;
    _notifySoon();
  }

  int imageDiskBytes = 0;
  int videoDiskBytes = 0;
  int videoDiskFiles = 0;
  int liveVideoControllers = 0;
  int peakVideoControllers = 0;
  bool lastFeedRefreshFromCache = false;
  bool lastImageFromCache = false;

  void noteImageSource({required bool fromCache}) {
    lastImageFromCache = fromCache;
  }

  void recordMemoryImageHit() {
    imageCacheHits++;
    _notifySoon();
  }

  static const bool overlayCompileTimeFlag = bool.fromEnvironment(
    'PERF_OVERLAY',
    defaultValue: false,
  );

  bool overlayVisible = kDebugMode && overlayCompileTimeFlag;

  Timer? _notifyTimer;

  void markAppStart({DateTime? now}) {
    appStartMs = (now ?? DateTime.now()).millisecondsSinceEpoch;
    firstContentMs = null;
    firstImageMs = null;
    firstVideoFrameMs = null;
    _notifySoon();
  }

  void recordFirstContent({required bool fromCache, String source = 'feed', DateTime? now}) {
    feedCacheHits = fromCache ? feedCacheHits + 1 : feedCacheHits;
    if (!fromCache) feedCacheMisses++;
    if (firstContentMs == null) {
      final ms = _elapsed(now);
      firstContentMs = ms;
      firstContentFromCache = fromCache;
      firstContentSource = source;
      debugPrint(
        '[PERF] timeToFirstContent=${ms}ms (source=$source, fromCache=$fromCache)',
      );
      notifyListeners();
    } else {
      _notifySoon();
    }
  }

  void recordFeedRefresh({required bool servedFromCache}) {
    lastFeedRefreshFromCache = servedFromCache;
    if (servedFromCache) {
      feedCacheHits++;
    } else {
      feedCacheMisses++;
    }
    _notifySoon();
  }

  void recordImage({required bool fromCache}) {
    if (fromCache) {
      imageCacheHits++;
    } else {
      imageCacheMisses++;
    }
    _notifySoon();
  }

  void recordFirstImage({required bool fromCache, DateTime? now}) {
    if (firstImageMs == null) {
      final ms = _elapsed(now);
      firstImageMs = ms;
      firstImageFromCache = fromCache;
      debugPrint('[PERF] timeToFirstImage=${ms}ms (fromCache=$fromCache)');
      notifyListeners();
    }
  }

  void recordFirstVideoFrame({required bool fromCache, DateTime? now}) {
    if (fromCache) {
      videoCacheHits++;
    } else {
      videoCacheMisses++;
    }
    if (firstVideoFrameMs == null) {
      final ms = _elapsed(now);
      firstVideoFrameMs = ms;
      firstVideoFromCache = fromCache;
      debugPrint('[PERF] timeToFirstVideoFrame=${ms}ms (fromCache=$fromCache)');
      notifyListeners();
    } else {
      _notifySoon();
    }
  }

  void updateVideoControllerCount(int count) {
    liveVideoControllers = count;
    if (count > peakVideoControllers) peakVideoControllers = count;
    _notifySoon();
  }

  void updateStorageStats({
    int? imageBytes,
    int? videoBytes,
    int? videoFiles,
  }) {
    if (imageBytes != null) imageDiskBytes = imageBytes;
    if (videoBytes != null) videoDiskBytes = videoBytes;
    if (videoFiles != null) videoDiskFiles = videoFiles;
    _notifySoon();
  }

  int _elapsed(DateTime? now) {
    final current = (now ?? DateTime.now()).millisecondsSinceEpoch;
    return (current - appStartMs).clamp(0, 1 << 30);
  }

  void _notifySoon() {
    if (_notifyTimer?.isActive ?? false) return;
    _notifyTimer = Timer(const Duration(milliseconds: 300), () {
      notifyListeners();
    });
  }

  String summaryLine() {
    final totalImages = imageCacheHits + imageCacheMisses;
    final hitRate = totalImages == 0 ? 0 : (imageCacheHits * 100 / totalImages).round();
    return 'feed:${firstContentMs ?? '-'}ms${firstContentFromCache ? '(cache)' : ''} '
        'img:${firstImageMs ?? '-'}ms '
        'vid:${firstVideoFrameMs ?? '-'}ms '
        'hit:$hitRate%';
  }

  @override
  void dispose() {
    _notifyTimer?.cancel();
    super.dispose();
  }
}

/// Small, non-blocking debug overlay for cache hits and first-content timings.
/// Only rendered in debug builds when enabled.
class PerfDebugOverlay extends StatefulWidget {
  const PerfDebugOverlay({super.key, this.child});

  final Widget? child;

  @override
  State<PerfDebugOverlay> createState() => _PerfDebugOverlayState();
}

class _PerfDebugOverlayState extends State<PerfDebugOverlay> {
  bool _expanded = false;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: PerfMonitor.instance,
      builder: (context, _) {
        final monitor = PerfMonitor.instance;
        return Stack(
          children: [
            if (widget.child != null) widget.child!,
            Positioned(
              left: 8,
              bottom: 96,
              child: SafeArea(
                child: Material(
                  color: Colors.black.withValues(alpha: 0.78),
                  borderRadius: BorderRadius.circular(10),
                  child: InkWell(
                    borderRadius: BorderRadius.circular(10),
                    onTap: () => setState(() => _expanded = !_expanded),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 5),
                      child: _expanded
                          ? Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Text(
                                  monitor.summaryLine(),
                                  style: const TextStyle(color: Colors.white, fontSize: 10, fontFamily: 'monospace'),
                                ),
                                Text(
                                  'img hits ${monitor.imageCacheHits}/${monitor.imageCacheHits + monitor.imageCacheMisses}  '
                                  'feed hits ${monitor.feedCacheHits}/${monitor.feedCacheHits + monitor.feedCacheMisses}',
                                  style: const TextStyle(color: Colors.greenAccent, fontSize: 10),
                                ),
                                Text(
                                  'disk img ${_mb(monitor.imageDiskBytes)}MB | vid ${_mb(monitor.videoDiskBytes)}MB (${monitor.videoDiskFiles})',
                                  style: const TextStyle(color: Colors.white70, fontSize: 10),
                                ),
                                Text(
                                  'players ${monitor.liveVideoControllers} (peak ${monitor.peakVideoControllers})  304:${monitor.etagRevalidations304}',
                                  style: const TextStyle(color: Colors.white70, fontSize: 10),
                                ),
                              ],
                            )
                          : Text(
                              monitor.summaryLine(),
                              style: const TextStyle(color: Colors.white, fontSize: 10),
                            ),
                    ),
                  ),
                ),
              ),
            ),
          ],
        );
      },
    );
  }

  String _mb(int bytes) => (bytes / (1024 * 1024)).toStringAsFixed(1);
}

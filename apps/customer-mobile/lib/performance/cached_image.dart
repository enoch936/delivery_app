import 'dart:async';
import 'dart:math' as math;

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_cache_manager/flutter_cache_manager.dart';

import 'cache_policy.dart';
import 'media_urls.dart';
import 'perf_monitor.dart';

/// Shared disk-backed cache manager for all network images in the app.
///
/// Limits: 7 days idle lifetime, max 900 cached objects and max 128 MB on disk
/// (enforced via least-recently-used eviction in addition to `flutter_cache_manager`'s
/// count/age eviction).
class AppImageCacheManager extends CacheManager {
  AppImageCacheManager._()
      : super(
          Config(
            'deliveryImageCacheV1',
            stalePeriod: const Duration(days: 7),
            maxNrOfCacheObjects: 900,
          ),
        );

  static final AppImageCacheManager instance = AppImageCacheManager._();

  static const int maxDiskBytes = 128 * 1024 * 1024;

  bool _budgetRunning = false;
  DateTime _lastBudgetRun = DateTime.fromMillisecondsSinceEpoch(0);

  @override
  Stream<FileResponse> getFileStream(
    String url, {
    String? key,
    Map<String, String>? headers,
    bool withProgress = false,
  }) {
    var reported = false;
    return super
        .getFileStream(
          url,
          key: key,
          headers: headers,
          withProgress: withProgress,
        )
        .map((response) {
      if (!reported && response is FileInfo) {
        reported = true;
        final cached = response.source == FileSource.Cache;
        PerfMonitor.instance.noteImageSource(fromCache: cached);
        PerfMonitor.instance.recordImage(fromCache: cached);
      }
      return response;
    });
  }

  /// Evicts least-recently-used files until the cache fits [maxDiskBytes].
  Future<void> enforceByteBudget({bool force = false}) async {
    final now = DateTime.now();
    if (!force && now.difference(_lastBudgetRun).inSeconds < 45) return;
    if (_budgetRunning) return;
    _budgetRunning = true;
    _lastBudgetRun = now;
    try {
      await config.repo.open();
      final all = await config.repo.getAllObjects();
      final entries = [
        for (final obj in all)
          LruSizeEntry(
            key: obj.key,
            sizeBytes: obj.length ?? 0,
            lastUsedMs: (obj.touched ?? DateTime.fromMillisecondsSinceEpoch(0))
                .millisecondsSinceEpoch,
          ),
      ];
      final evictKeys =
          planLruEvictions(entries: entries, maxBytes: maxDiskBytes).toSet();
      for (final obj in all) {
        if (evictKeys.contains(obj.key)) {
          try {
            await store.removeCachedFile(obj);
          } catch (_) {}
        }
      }
      final size = await store.getCacheSize();
      PerfMonitor.instance.updateStorageStats(imageBytes: size);
    } catch (_) {
      // Best-effort maintenance; caching itself never depends on it.
    } finally {
      _budgetRunning = false;
    }
  }
}

/// Optional app-wide hooks configured once in `main()`.
/// - [appMediaUrlResolver]: turns relative `/v1/...` paths into absolute API URLs.
/// - [appMediaHeadersResolver]: returns auth/device headers for API-hosted media.
String? Function(String rawUrl)? appMediaUrlResolver;
Map<String, String>? Function(String resolvedUrl)? appMediaHeadersResolver;

String? resolveAppMediaUrl(String? raw) {
  final trimmed = raw?.trim();
  if (trimmed == null || trimmed.isEmpty) return null;
  final resolver = appMediaUrlResolver;
  if (resolver != null) return resolver(trimmed) ?? trimmed;
  return trimmed;
}

Map<String, String>? appImageHeadersFor(
  String resolvedUrl, [
  Map<String, String>? explicit,
]) {
  final auto = appMediaHeadersResolver?.call(resolvedUrl);
  if (explicit == null && auto == null) return null;
  return <String, String>{...?auto, ...?explicit};
}

/// Builds a disk-cached [ImageProvider] with in-memory decode bounds.
/// Used by `CachedAppImage` and avatars (`CircleAvatar`, `DecorationImage`).
ImageProvider appCachedImageProvider(
  String url, {
  Map<String, String>? headers,
  int? memCacheWidth,
  int? memCacheHeight,
  int? cloudinaryWidth,
}) {
  final resolved = resolveAppMediaUrl(url) ?? url;
  final networkUrl = cloudinaryWidth != null
      ? (cloudinaryImageUrl(resolved, width: cloudinaryWidth) ?? resolved)
      : resolved;
  final base = CachedNetworkImageProvider(
    networkUrl,
    cacheManager: AppImageCacheManager.instance,
    headers: appImageHeadersFor(networkUrl, headers),
  );
  return ResizeImage.resizeIfNeeded(memCacheWidth, memCacheHeight, base);
}

/// Evicts an image from both the memory image cache and the shared disk cache.
Future<void> evictCachedAppImage(String? url) async {
  final resolved = resolveAppMediaUrl(url);
  if (resolved == null || resolved.isEmpty) return;
  final candidates = <String>{
    resolved,
    ?cloudinaryImageUrl(resolved, width: 32),
    ?cloudinaryImageUrl(resolved, width: 96),
    ?cloudinaryImageUrl(resolved, width: 160),
    ?cloudinaryImageUrl(resolved, width: 240),
    ?cloudinaryImageUrl(resolved, width: 360),
    ?cloudinaryImageUrl(resolved, width: 540),
    ?cloudinaryImageUrl(resolved, width: 720),
    ?cloudinaryImageUrl(resolved, width: 960),
    ?cloudinaryImageUrl(resolved, width: 1280),
    ?cloudinaryImageUrl(resolved, width: 1440),
  };
  for (final networkUrl in candidates) {
    final base = CachedNetworkImageProvider(
      networkUrl,
      cacheManager: AppImageCacheManager.instance,
    );
    PaintingBinding.instance.imageCache.evict(base);
    for (final width in const [32, 96, 160, 240, 360, 540, 720, 960, 1280, 1440]) {
      PaintingBinding.instance.imageCache.evict(
        ResizeImage.resizeIfNeeded(width, null, base),
      );
    }
    try {
      await AppImageCacheManager.instance.removeFile(networkUrl);
    } catch (_) {}
  }
}

/// Drops all in-memory and on-disk image cache entries (account switch / sign-out).
Future<void> clearAllAppImageCaches() async {
  PaintingBinding.instance.imageCache
    ..clear()
    ..clearLiveImages();
  try {
    await AppImageCacheManager.instance.emptyCache();
  } catch (_) {}
}

/// Precaches upcoming feed images into memory + disk so they are ready before
/// they scroll into view. Uses the exact same URL transform and decode bucket
/// as `CachedAppImage` with the same `defaultTargetWidth` so entries are shared.
void precacheUpcomingImages(
  BuildContext context,
  Iterable<String?> urls, {
  double logicalWidth = 360,
  int maxItems = 4,
  int defaultTargetWidth = 720,
}) {
  final dpr = MediaQuery.maybeDevicePixelRatioOf(context) ?? 2.0;
  final bucket = bucketDecodeWidth(
    logicalWidth,
    dpr,
    maxWidth: defaultTargetWidth,
  );
  for (final raw in urls.take(maxItems)) {
    final resolved = resolveAppMediaUrl(raw);
    if (resolved == null || resolved.isEmpty) continue;
    final networkUrl =
        cloudinaryImageUrl(resolved, width: bucket) ?? resolved;
    final provider = appCachedImageProvider(
      networkUrl,
      memCacheWidth: bucket,
    );
    unawaited(
      precacheImage(provider, context).catchError((Object _) {}),
    );
  }
}

/// Builds auth headers for API-hosted media when the URL belongs to our API.
Map<String, String>? defaultApiImageHeaders(
  String? resolvedUrl, {
  required String apiBase,
  required String? Function() deviceId,
  required String? Function() accessToken,
}) {
  if (resolvedUrl == null || resolvedUrl.isEmpty) return null;
  final base = apiBase.replaceAll(RegExp(r'/+$'), '');
  final isApi = (base.isNotEmpty && resolvedUrl.startsWith('$base/')) ||
      resolvedUrl.contains('/v1/social/media/') ||
      resolvedUrl.contains('/v1/conversations/media/');
  if (!isApi) return null;
  final device = deviceId();
  final token = accessToken();
  final headers = <String, String>{};
  if (device != null) headers['x-device-id'] = device;
  if (token != null) headers['authorization'] = 'Bearer $token';
  return headers;
}

/// One shared network image widget for the entire app.
///
/// - Disk cache: `AppImageCacheManager` (7 days / 900 files / 128 MB LRU budget).
/// - Cloudinary `f_auto,q_auto` and card/viewer width transforms.
/// - `memCacheWidth` / `memCacheHeight` bounded decoding (via `ResizeImage`),
///   using discrete buckets so precached and rendered images share bitmaps.
/// - Instant tiny blurred or solid-color placeholder, 200 ms crossfade, and
///   immediate (zero-fade) display on in-memory cache hits.
/// - Small, tappable retry error state (no full-screen spinners).
class CachedAppImage extends StatefulWidget {
  const CachedAppImage({
    super.key,
    required this.url,
    this.fallback,
    this.placeholderUrl,
    this.width,
    this.height,
    this.fit = BoxFit.cover,
    this.alignment = Alignment.center,
    this.cacheWidth,
    this.cacheHeight,
    this.memCacheWidth,
    this.memCacheHeight,
    this.httpHeaders,
    this.color,
    this.colorBlendMode,
    this.filterQuality = FilterQuality.low,
    this.defaultTargetWidth = 720,
    this.showRetry = true,
    this.useBlurPlaceholder = true,
  });

  final String? url;
  final Widget? fallback;
  final String? placeholderUrl;
  final double? width;
  final double? height;
  final BoxFit? fit;
  final AlignmentGeometry alignment;

  /// Physical-pixel decode width hint (compatible with `Image.network(cacheWidth:)`).
  final int? cacheWidth;
  final int? cacheHeight;

  /// Explicit physical-pixel decode bounds (`memCacheWidth` / `memCacheHeight`).
  final int? memCacheWidth;
  final int? memCacheHeight;

  final Map<String, String>? httpHeaders;
  final Color? color;
  final BlendMode? colorBlendMode;
  final FilterQuality filterQuality;

  /// Upper bound for derived Cloudinary width (720 cards, 1440 full screen).
  final int defaultTargetWidth;
  final bool showRetry;
  final bool useBlurPlaceholder;

  @override
  State<CachedAppImage> createState() => _CachedAppImageState();
}

class _CachedAppImageState extends State<CachedAppImage> {
  int _attempt = 0;
  bool _recordedFirstFrame = false;
  bool _recordedMemoryHit = false;

  @override
  void didUpdateWidget(covariant CachedAppImage oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.url != widget.url) {
      _recordedFirstFrame = false;
      _recordedMemoryHit = false;
      _attempt = 0;
    }
  }

  Widget _colorFallback(BuildContext context) {
    if (widget.fallback != null) {
      return SizedBox(
        width: widget.width,
        height: widget.height,
        child: widget.fallback,
      );
    }
    return Container(
      width: widget.width,
      height: widget.height,
      color: widget.color?.withValues(alpha: 0.12) ??
          Theme.of(context)
              .colorScheme
              .surfaceContainerHighest
              .withValues(alpha: 0.65),
    );
  }

  Future<void> _retry(String effectiveUrl) async {
    await evictCachedAppImage(widget.url);
    if (mounted) {
      setState(() {
        _attempt++;
        _recordedFirstFrame = false;
        _recordedMemoryHit = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final raw = resolveAppMediaUrl(widget.url);
    if (raw == null || raw.isEmpty) return _colorFallback(context);

    return LayoutBuilder(
      builder: (context, constraints) {
        final dpr = MediaQuery.maybeDevicePixelRatioOf(context) ?? 2.0;
        final explicitMemW = widget.memCacheWidth ??
            (widget.cacheWidth != null && widget.cacheWidth! > 0
                ? snapDecodeBucket(widget.cacheWidth!, maxWidth: widget.defaultTargetWidth)
                : null);
        final finiteW = (widget.width != null && widget.width!.isFinite && widget.width! > 0)
            ? widget.width
            : (constraints.maxWidth.isFinite && constraints.maxWidth > 0
                ? constraints.maxWidth
                : null);
        final finiteH = (widget.height != null && widget.height!.isFinite && widget.height! > 0)
            ? widget.height
            : (constraints.maxHeight.isFinite && constraints.maxHeight > 0
                ? constraints.maxHeight
                : null);

        final int memWidth;
        if (widget.memCacheWidth != null && widget.memCacheWidth! > 0) {
          memWidth = math.min(widget.memCacheWidth!, 2560);
        } else if (explicitMemW != null) {
          memWidth = math.min(explicitMemW, 2560);
        } else if (finiteW != null) {
          memWidth = bucketDecodeWidth(finiteW, dpr, maxWidth: widget.defaultTargetWidth);
        } else {
          memWidth = math.min(widget.defaultTargetWidth, 1440);
        }

        final memHeight = widget.memCacheHeight ??
            (widget.cacheHeight != null && widget.cacheHeight! > 0
                ? widget.cacheHeight
                : null);

        final networkUrl =
            cloudinaryImageUrl(raw, width: math.min(memWidth, widget.defaultTargetWidth)) ??
                raw;
        final effectiveHeaders = appImageHeadersFor(networkUrl, widget.httpHeaders);
        final cacheKey = '$networkUrl#attempt=$_attempt';
        final baseProvider = CachedNetworkImageProvider(
          networkUrl,
          cacheManager: AppImageCacheManager.instance,
          headers: effectiveHeaders,
        );
        // Pass only width to ResizeImage so aspect ratio is always preserved.
        final ImageProvider imageProvider = memHeight != null
            ? ResizeImage(
                baseProvider,
                width: memWidth,
                height: memHeight,
                policy: ResizeImagePolicy.fit,
              )
            : ResizeImage.resizeIfNeeded(memWidth, null, baseProvider);

        Widget buildPlaceholder() {
          if (widget.fallback != null) return _colorFallback(context);
          final blurRaw = widget.placeholderUrl ??
              (widget.useBlurPlaceholder
                  ? cloudinaryImageUrl(raw, blurPlaceholder: true)
                  : null);
          if (blurRaw == null || blurRaw.isEmpty || blurRaw == raw) {
            return _colorFallback(context);
          }
          final blurUrl = blurRaw.contains('res.cloudinary.com')
              ? (cloudinaryImageUrl(blurRaw, width: 32) ?? blurRaw)
              : blurRaw;
          final blurProvider = CachedNetworkImageProvider(
            blurUrl,
            cacheManager: AppImageCacheManager.instance,
            headers: appImageHeadersFor(blurUrl, widget.httpHeaders),
          );
          return SizedBox(
            width: finiteW ?? widget.width,
            height: finiteH ?? widget.height,
            child: Stack(
              fit: StackFit.expand,
              children: [
                _colorFallback(context),
                // The 32px source is already blurred (`e_blur:600`) — plain bilinear
                // upscaling is smooth and avoids GPU blur shaders on low-end phones.
                Image(
                  image: blurProvider,
                  fit: BoxFit.cover,
                  filterQuality: FilterQuality.low,
                  frameBuilder: (context, child, frame, wasSync) =>
                      frame == null ? const SizedBox.shrink() : child,
                  errorBuilder: (_, _, _) => const SizedBox.shrink(),
                ),
              ],
            ),
          );
        }

        final placeholder = buildPlaceholder();

        return Image(
          key: ValueKey(cacheKey),
          image: imageProvider,
          width: finiteW ?? widget.width,
          height: finiteH ?? widget.height,
          fit: widget.fit,
          alignment: widget.alignment,
          color: widget.color,
          colorBlendMode: widget.colorBlendMode,
          filterQuality: widget.filterQuality,
          gaplessPlayback: true,
          frameBuilder: (context, child, frame, wasSynchronouslyLoaded) {
            if (frame == null) {
              return placeholder;
            }
            if (!_recordedFirstFrame) {
              _recordedFirstFrame = true;
              unawaited(AppImageCacheManager.instance.enforceByteBudget());
              if (wasSynchronouslyLoaded) {
                if (!_recordedMemoryHit) {
                  _recordedMemoryHit = true;
                  PerfMonitor.instance.recordMemoryImageHit();
                }
                PerfMonitor.instance.recordFirstImage(fromCache: true);
              } else {
                PerfMonitor.instance.recordFirstImage(
                  fromCache: PerfMonitor.instance.lastImageFromCache,
                );
              }
            }
            if (wasSynchronouslyLoaded) return child;
            return _CrossfadeFrame(placeholder: placeholder, child: child);
          },
          errorBuilder: (context, error, stackTrace) {
            if (!widget.showRetry) return _colorFallback(context);
            final custom = widget.fallback;
            return GestureDetector(
              behavior: HitTestBehavior.opaque,
              onTap: () => unawaited(_retry(networkUrl)),
              child: Container(
                width: finiteW ?? widget.width,
                height: finiteH ?? widget.height,
                color: Theme.of(context)
                    .colorScheme
                    .surfaceContainerHighest
                    .withValues(alpha: 0.5),
                alignment: Alignment.center,
                child: custom != null
                    ? Stack(
                        alignment: Alignment.center,
                        children: [
                          custom,
                          const Positioned(
                            right: 4,
                            bottom: 4,
                            child: Icon(Icons.refresh_rounded, size: 14, color: Colors.white70),
                          ),
                        ],
                      )
                    : const Column(
                        mainAxisSize: MainAxisSize.min,
                        mainAxisAlignment: MainAxisAlignment.center,
                        children: [
                          Icon(Icons.broken_image_outlined, size: 20, color: Color(0xFF7A8379)),
                          SizedBox(height: 4),
                          Text(
                            'Retry',
                            style: TextStyle(fontSize: 11, color: Color(0xFF68716B)),
                          ),
                        ],
                      ),
              ),
            );
          },
        );
      },
    );
  }
}

/// Crossfades from placeholder to loaded image over 200 ms and then drops the
/// placeholder subtree so it costs no memory or paint time while scrolling.
class _CrossfadeFrame extends StatefulWidget {
  const _CrossfadeFrame({required this.placeholder, required this.child});

  final Widget placeholder;
  final Widget child;

  @override
  State<_CrossfadeFrame> createState() => _CrossfadeFrameState();
}

class _CrossfadeFrameState extends State<_CrossfadeFrame>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller = AnimationController(
    vsync: this,
    duration: const Duration(milliseconds: 200),
  );
  late final Animation<double> _opacity = CurvedAnimation(
    parent: _controller,
    curve: Curves.easeOut,
  );

  @override
  void initState() {
    super.initState();
    unawaited(_controller.forward());
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _opacity,
      child: widget.child,
      builder: (context, child) {
        final t = _opacity.value;
        return Stack(
          fit: StackFit.passthrough,
          alignment: Alignment.center,
          children: [
            if (t < 0.999) Opacity(opacity: 1 - t, child: widget.placeholder),
            Opacity(opacity: t, child: child),
          ],
        );
      },
    );
  }
}

part of '../main.dart';

/// Raw `width / height` ratio from server media metadata without card clamping,
/// so a single image or video keeps its real proportions before playback starts.
double? rawMediaAspectRatio(Map<String, dynamic>? media) {
  if (media == null) return null;
  final rawW = media['width'];
  final rawH = media['height'];
  final w = rawW is num ? rawW.toDouble() : double.tryParse('$rawW');
  final h = rawH is num ? rawH.toDouble() : double.tryParse('$rawH');
  if (w != null &&
      h != null &&
      w > 0 &&
      h > 0 &&
      w.isFinite &&
      h.isFinite &&
      (w / h).isFinite &&
      (w / h) > 0) {
    return w / h;
  }
  final rawRatio = media['aspectRatio'];
  final parsedRatio = rawRatio is num
      ? rawRatio.toDouble()
      : double.tryParse('${rawRatio ?? ''}');
  if (parsedRatio != null && parsedRatio > 0 && parsedRatio.isFinite) {
    return parsedRatio;
  }
  return null;
}

/// Frame size for a single feed photo/video: full [cardWidth], real [aspectRatio],
/// never taller than [maxHeightFraction] of [screenHeight]. Pixels inside the
/// frame are drawn with `BoxFit.contain` so narrow media is never cropped.
Size socialSingleMediaBoxSize({
  required double cardWidth,
  required double screenHeight,
  required double aspectRatio,
  double maxHeightFraction = 0.75,
}) {
  final ratio = (aspectRatio.isFinite && aspectRatio > 0)
      ? aspectRatio
      : (4 / 5);
  final width = cardWidth.isFinite && cardWidth > 0 ? cardWidth : 0.0;
  final screenH = screenHeight.isFinite && screenHeight > 0
      ? screenHeight
      : width;
  final maxHeight = screenH * maxHeightFraction;
  final height = min(maxHeight, width / ratio);
  return Size(width, height > 0 ? height : maxHeight);
}

class _SocialGridVideoThumb extends StatelessWidget {
  const _SocialGridVideoThumb({
    required this.client,
    required this.path,
    this.thumbnailUrl,
  });
  final ApiClient client;
  final String path;
  final String? thumbnailUrl;

  @override
  Widget build(BuildContext context) {
    final resolved = resolveAppMediaUrl(path);
    final poster = (thumbnailUrl != null && thumbnailUrl!.trim().isNotEmpty)
        ? resolveAppMediaUrl(thumbnailUrl)
        : cloudinaryVideoPosterUrl(resolved, width: 480);
    return Stack(
      fit: StackFit.expand,
      children: [
        if (poster != null)
          CachedAppImage(
            url: poster,
            fit: BoxFit.cover,
            defaultTargetWidth: 480,
            memCacheWidth: 360,
            useBlurPlaceholder: false,
            showRetry: false,
            fallback: Container(color: AppColors.surfaceHigh(context)),
          )
        else
          Container(color: AppColors.surfaceHigh(context)),
        Container(color: Colors.black26),
        Center(
          child: Icon(
            Icons.play_circle_outline_rounded,
            color: Colors.white70,
            size: 34,
          ),
        ),
      ],
    );
  }
}

Widget _socialPostSkeleton(BuildContext context) {
  final outline = Theme.of(context).colorScheme.outlineVariant;
  return Container(
    margin: const EdgeInsets.only(bottom: AppSpace.x3),
    padding: const EdgeInsets.all(AppSpace.x4),
    decoration: BoxDecoration(
      color: Theme.of(context).colorScheme.surface,
      border: Border.all(color: outline.withValues(alpha: .65)),
      borderRadius: BorderRadius.circular(AppRadius.card),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            const SkeletonBox(width: 42, height: 42, borderRadius: 24),
            SizedBox(width: 10),
            const Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  SkeletonBox(width: 132, height: 14, borderRadius: 8),
                  SizedBox(height: 7),
                  SkeletonBox(width: 84, height: 10, borderRadius: 8),
                ],
              ),
            ),
            SkeletonBox(width: 26, height: 26, borderRadius: 20),
          ],
        ),
        SizedBox(height: 14),
        const SkeletonBox(width: double.infinity, height: 14, borderRadius: 8),
        SizedBox(height: 8),
        const SkeletonBox(width: 210, height: 14, borderRadius: 8),
        SizedBox(height: 14),
        const SkeletonBox(
          width: double.infinity,
          height: 178,
          borderRadius: 12,
        ),
        SizedBox(height: 14),
        const SkeletonBox(width: 150, height: 14, borderRadius: 8),
      ],
    ),
  );
}

class _SocialMediaCollage extends StatelessWidget {
  const _SocialMediaCollage({required this.client, required this.media});
  final ApiClient client;
  final List<Map<String, dynamic>> media;

  @override
  Widget build(BuildContext context) {
    final items = media.take(5).toList();
    final extra = media.length - items.length;
    void open(int index) {
      Navigator.of(context).push<void>(
        MaterialPageRoute<void>(
          builder: (_) => _SocialMediaViewer(
            client: client,
            media: media,
            initialIndex: index,
          ),
        ),
      );
    }

    Widget tile(int index, {double? height, BorderRadius? radius}) {
      final item = asMap(items[index]);
      final isVideo = (item['contentType']?.toString() ?? '').startsWith(
        'video/',
      );
      return Expanded(
        child: Padding(
          padding: const EdgeInsets.all(2),
          child: ClipRRect(
            borderRadius: radius ?? BorderRadius.circular(10),
            child: GestureDetector(
              onTap: () => open(index),
              child: Stack(
                fit: StackFit.expand,
                children: [
                  SizedBox(
                    height: height,
                    child: isVideo
                        ? _VisibleSocialVideo(
                            client: client,
                            path: item['url']?.toString() ?? '',
                            posterUrl: item['thumbnailUrl']?.toString(),
                            hlsUrl: item['hlsUrl']?.toString(),
                            blurPlaceholderUrl: blurPlaceholderUrlFromMedia(
                              item,
                            ),
                          )
                        : _SocialImage(
                            client: client,
                            path:
                                cardImageUrlFromMedia(item) ??
                                item['url']?.toString() ??
                                '',
                            height: height,
                            placeholderUrl: blurPlaceholderUrlFromMedia(item),
                            defaultTargetWidth: 720,
                          ),
                  ),
                  if (extra > 0 && index == items.length - 1)
                    Container(
                      color: AppColors.scrim(context, opacity: 0.53),
                      child: Center(
                        child: Text(
                          '+${extra + 1}',
                          style: TextStyle(
                            color: Colors.white,
                            fontSize: 28,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                      ),
                    ),
                  if (isVideo)
                    const Positioned(
                      right: 8,
                      bottom: 8,
                      child: Icon(
                        Icons.videocam_rounded,
                        color: Colors.white,
                        size: 18,
                      ),
                    ),
                ],
              ),
            ),
          ),
        ),
      );
    }

    if (items.length == 1) {
      return _SingleSocialMedia(
        client: client,
        item: asMap(items.first),
        onOpen: () => open(0),
      );
    }
    if (items.length == 2) {
      return SizedBox(
        height: 260,
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [tile(0), tile(1)],
        ),
      );
    }
    if (items.length == 3) {
      return SizedBox(
        height: 280,
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            tile(0),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [tile(1), tile(2)],
              ),
            ),
          ],
        ),
      );
    }
    return SizedBox(
      height: 300,
      child: Column(
        children: [
          Expanded(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [tile(0), tile(1)],
            ),
          ),
          Expanded(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [tile(2), tile(items.length > 4 ? 3 : 3)],
            ),
          ),
        ],
      ),
    );
  }
}

class _SingleSocialMedia extends StatefulWidget {
  const _SingleSocialMedia({
    required this.client,
    required this.item,
    required this.onOpen,
  });

  final ApiClient client;
  final Map<String, dynamic> item;
  final VoidCallback onOpen;

  @override
  State<_SingleSocialMedia> createState() => _SingleSocialMediaState();
}

class _SingleSocialMediaState extends State<_SingleSocialMedia> {
  double? _controllerRatio;

  @override
  Widget build(BuildContext context) {
    final item = widget.item;
    final client = widget.client;
    final isVideo = isVideoMedia(item);
    final posterBlur = blurPlaceholderUrlFromMedia(item);
    return LayoutBuilder(
      builder: (context, constraints) {
        final screenW = MediaQuery.sizeOf(context).width;
        final cardWidth =
            constraints.maxWidth.isFinite && constraints.maxWidth > 0
            ? constraints.maxWidth
            : (screenW - 32) > 0
            ? screenW - 32
            : 0.0;
        final serverRatio = rawMediaAspectRatio(item) ?? (4 / 5);
        final ratio = (isVideo ? _controllerRatio : null) ?? serverRatio;
        final box = socialSingleMediaBoxSize(
          cardWidth: cardWidth,
          screenHeight: MediaQuery.sizeOf(context).height,
          aspectRatio: ratio,
        );
        return ClipRRect(
          borderRadius: BorderRadius.circular(14),
          child: SizedBox(
            key: const ValueKey('social-single-media-box'),
            width: box.width,
            height: box.height,
            child: isVideo
                ? Stack(
                    fit: StackFit.expand,
                    children: [
                      Positioned.fill(
                        child: _VisibleSocialVideo(
                          client: client,
                          path: item['url']?.toString() ?? '',
                          posterUrl: item['thumbnailUrl']?.toString(),
                          hlsUrl: item['hlsUrl']?.toString(),
                          blurPlaceholderUrl: posterBlur,
                          contain: true,
                          showProgress: true,
                          onAspectRatioChanged: (value) {
                            if (!mounted) return;
                            if ((_controllerRatio ?? 0) != value) {
                              setState(() => _controllerRatio = value);
                            }
                          },
                        ),
                      ),
                      Positioned(
                        left: 8,
                        top: 8,
                        child: Tooltip(
                          message: 'Open full screen',
                          child: Material(
                            color: AppColors.scrim(context, opacity: 0.67),
                            shape: const CircleBorder(),
                            child: InkWell(
                              key: const ValueKey(
                                'social-single-video-fullscreen',
                              ),
                              customBorder: const CircleBorder(),
                              onTap: widget.onOpen,
                              child: const Padding(
                                padding: EdgeInsets.all(8),
                                child: Icon(
                                  Icons.fullscreen_rounded,
                                  color: Colors.white,
                                  size: 22,
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ],
                  )
                : GestureDetector(
                    onTap: widget.onOpen,
                    child: ColoredBox(
                      color: AppColors.surfaceLow(context),
                      child: _SocialImage(
                        client: client,
                        path:
                            cardImageUrlFromMedia(item) ??
                            item['url']?.toString() ??
                            '',
                        height: box.height,
                        fit: BoxFit.contain,
                        placeholderUrl: posterBlur,
                        defaultTargetWidth: 1080,
                      ),
                    ),
                  ),
          ),
        );
      },
    );
  }
}

class _SocialImage extends StatelessWidget {
  const _SocialImage({
    required this.client,
    required this.path,
    this.height,
    this.fit,
    this.placeholderUrl,
    this.defaultTargetWidth,
  });
  final ApiClient client;
  final String path;
  final double? height;
  final BoxFit? fit;
  final String? placeholderUrl;
  final int? defaultTargetWidth;

  @override
  Widget build(BuildContext context) {
    final resolved = resolveMediaUrl(path) ?? path.trim();
    if (resolved.isEmpty) {
      return Container(
        height: height ?? 180,
        color: AppColors.surfaceLow(context),
        alignment: Alignment.center,
        child: Icon(
          Icons.broken_image_outlined,
          color: AppColors.muted(context),
        ),
      );
    }
    return CachedAppImage(
      url: resolved,
      width: double.infinity,
      height: height,
      fit: fit ?? (height == null ? BoxFit.contain : BoxFit.cover),
      defaultTargetWidth: defaultTargetWidth ?? (height == null ? 1440 : 720),
      placeholderUrl: placeholderUrl,
      useBlurPlaceholder: placeholderUrl != null,
      httpHeaders: client.mediaHeadersForUrl(resolved),
      fallback: Container(
        height: height ?? 180,
        color: AppColors.surfaceLow(context),
        alignment: Alignment.center,
        child: Icon(
          Icons.broken_image_outlined,
          color: AppColors.muted(context),
        ),
      ),
    );
  }
}

class _SocialMediaViewer extends StatefulWidget {
  const _SocialMediaViewer({
    required this.client,
    required this.media,
    required this.initialIndex,
  });
  final ApiClient client;
  final List<Map<String, dynamic>> media;
  final int initialIndex;
  @override
  State<_SocialMediaViewer> createState() => _SocialMediaViewerState();
}

class _SocialMediaViewerState extends State<_SocialMediaViewer>
    with WidgetsBindingObserver {
  late final PageController controller = PageController(
    initialPage: widget.initialIndex,
  );
  late int index = widget.initialIndex;
  bool inForeground = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final foreground = state == AppLifecycleState.resumed;
    if (foreground != inForeground) setState(() => inForeground = foreground);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        title: Text('${index + 1}/${widget.media.length}'),
      ),
      body: PageView.builder(
        controller: controller,
        itemCount: widget.media.length,
        onPageChanged: (value) => setState(() => index = value),
        itemBuilder: (context, i) {
          final item = asMap(widget.media[i]);
          final type = item['contentType']?.toString() ?? '';
          final path = item['url']?.toString() ?? '';
          final policy = SocialVideoPolicy(
            index: i,
            activeIndex: index,
            inForeground: inForeground,
          );
          if (type.startsWith('video/')) {
            return Center(
              child: _SocialVideo(
                client: widget.client,
                path: path,
                posterUrl: item['thumbnailUrl']?.toString(),
                hlsUrl: item['hlsUrl']?.toString(),
                blurPlaceholderUrl: blurPlaceholderUrlFromMedia(item),
                active: policy.active,
                preload: policy.preload,
              ),
            );
          }
          if (type.startsWith('audio/')) {
            return Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: _InlineAudioPlayer(url: path),
              ),
            );
          }
          return InteractiveViewer(
            child: Center(
              child: _SocialImage(
                client: widget.client,
                path: fullImageUrlFromMedia(item) ?? path,
                height: null,
                placeholderUrl: blurPlaceholderUrlFromMedia(item),
                defaultTargetWidth: 1440,
              ),
            ),
          );
        },
      ),
    );
  }
}

class _RepostPreview extends StatelessWidget {
  const _RepostPreview({
    required this.client,
    required this.original,
    required this.onTap,
    required this.onAuthorTap,
  });
  final ApiClient client;
  final Map<String, dynamic> original;
  final VoidCallback onTap;
  final VoidCallback onAuthorTap;
  @override
  Widget build(BuildContext context) {
    final media = asList(original['media']);
    return GestureDetector(
      onTap: onTap,
      child: Container(
        margin: const EdgeInsets.fromLTRB(12, 0, 12, 8),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          border: Border.all(color: AppColors.border(context)),
          borderRadius: BorderRadius.circular(14),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            InkWell(
              onTap: onAuthorTap,
              borderRadius: BorderRadius.circular(12),
              child: Row(
                children: [
                  _SocialAvatar(
                    client: client,
                    url: original['authorAvatarUrl']?.toString(),
                    name: original['authorName']?.toString() ?? 'Member',
                    radius: 16,
                  ),
                  SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      original['authorName']?.toString() ?? 'Original post',
                      style: TextStyle(
                        fontWeight: FontWeight.w700,
                        fontSize: 13,
                      ),
                    ),
                  ),
                ],
              ),
            ),
            if ((original['body']?.toString() ?? '').isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text(
                  original['body'].toString(),
                  maxLines: 4,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            if (media.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(10),
                  child: SizedBox(
                    height: 140,
                    width: double.infinity,
                    child: () {
                      final first = asMap(media.first);
                      final type = first['contentType']?.toString() ?? '';
                      final path = first['url']?.toString() ?? '';
                      if (type.startsWith('video/')) {
                        return _SocialVideo(
                          client: client,
                          path: path,
                          posterUrl: first['thumbnailUrl']?.toString(),
                          hlsUrl: first['hlsUrl']?.toString(),
                          blurPlaceholderUrl: blurPlaceholderUrlFromMedia(
                            first,
                          ),
                          active: false,
                          preload: false,
                        );
                      }
                      if (type.startsWith('audio/')) {
                        return Center(child: _InlineAudioPlayer(url: path));
                      }
                      return _SocialImage(
                        client: client,
                        path: cardImageUrlFromMedia(first) ?? path,
                        height: 140,
                        placeholderUrl: blurPlaceholderUrlFromMedia(first),
                        defaultTargetWidth: 720,
                      );
                    }(),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class SocialVideoPolicy {
  const SocialVideoPolicy({
    required this.index,
    required this.activeIndex,
    required this.inForeground,
  });

  final int index;
  final int activeIndex;
  final bool inForeground;

  bool get active => inForeground && index == activeIndex;
  bool get preload => (index - activeIndex).abs() <= 1;

  static bool shouldLoop(Duration duration) =>
      duration <= const Duration(seconds: 30);

  static double volumeFor({required bool muted}) => muted ? 0 : 1;
}

class _InlineAudioPlayer extends StatefulWidget {
  const _InlineAudioPlayer({required this.url});
  final String url;

  @override
  State<_InlineAudioPlayer> createState() => _InlineAudioPlayerState();
}

class _InlineAudioPlayerState extends State<_InlineAudioPlayer> {
  final AudioPlayer _player = AudioPlayer();
  bool _playing = false;

  @override
  void dispose() {
    unawaited(_player.dispose());
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final resolved = _socialAbsoluteUrl(widget.url) ?? widget.url;
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppColors.surfaceLow(context),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: AppColors.border(context)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          IconButton.filledTonal(
            onPressed: () async {
              try {
                if (_playing) {
                  await _player.pause();
                  if (mounted) setState(() => _playing = false);
                } else {
                  await _player.play(UrlSource(resolved));
                  if (mounted) setState(() => _playing = true);
                  _player.onPlayerComplete.first.then((_) {
                    if (mounted) setState(() => _playing = false);
                  });
                }
              } catch (_) {}
            },
            icon: Icon(
              _playing ? Icons.pause_rounded : Icons.play_arrow_rounded,
            ),
          ),
          SizedBox(width: 12),
          Text('Audio post', style: TextStyle(fontWeight: FontWeight.w700)),
        ],
      ),
    );
  }
}

class _SocialVideoPlaybackCoordinator {
  static final _SocialVideoPlaybackCoordinator instance =
      _SocialVideoPlaybackCoordinator();
  _SocialVideoState? _active;

  void claim(_SocialVideoState player) {
    if (_active == player) return;
    _active?.pauseForCoordinator();
    _active = player;
  }

  void release(_SocialVideoState player) {
    if (_active == player) _active = null;
  }
}

class _VisibleSocialVideo extends StatefulWidget {
  const _VisibleSocialVideo({
    required this.client,
    required this.path,
    this.posterUrl,
    this.hlsUrl,
    this.blurPlaceholderUrl,
    this.contain = false,
    this.showProgress = true,
    this.onAspectRatioChanged,
  });
  final ApiClient client;
  final String path;
  final String? posterUrl;
  final String? hlsUrl;
  final String? blurPlaceholderUrl;
  final bool contain;
  final bool showProgress;
  final ValueChanged<double>? onAspectRatioChanged;

  @override
  State<_VisibleSocialVideo> createState() => _VisibleSocialVideoState();
}

class _VisibleSocialVideoState extends State<_VisibleSocialVideo>
    with WidgetsBindingObserver {
  double _visibleFraction = 0;
  bool _foreground = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    final state = WidgetsBinding.instance.lifecycleState;
    _foreground = state == null || state == AppLifecycleState.resumed;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final foreground = state == AppLifecycleState.resumed;
    if (foreground != _foreground) setState(() => _foreground = foreground);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final active = _foreground && _visibleFraction >= 0.55;
    final preload = _visibleFraction >= 0.2;
    return VisibilityDetector(
      key: ValueKey<String>('feed-video:${widget.path}:${widget.hlsUrl ?? ''}'),
      onVisibilityChanged: (info) {
        if (!mounted) return;
        final next = info.visibleFraction;
        if ((next - _visibleFraction).abs() < 0.05 && next != 0 && next != 1) {
          return;
        }
        setState(() => _visibleFraction = next);
      },
      child: _SocialVideo(
        client: widget.client,
        path: widget.path,
        posterUrl: widget.posterUrl,
        hlsUrl: widget.hlsUrl,
        blurPlaceholderUrl: widget.blurPlaceholderUrl,
        active: active,
        preload: preload,
        interactive: true,
        showProgress: widget.showProgress,
        contain: widget.contain,
        onAspectRatioChanged: widget.onAspectRatioChanged,
      ),
    );
  }
}

class _SocialVideo extends StatefulWidget {
  const _SocialVideo({
    required this.client,
    required this.path,
    this.posterUrl,
    this.hlsUrl,
    this.blurPlaceholderUrl,
    this.active = true,
    this.preload = true,
    this.interactive = true,
    this.showProgress = true,
    this.contain = false,
    this.onAspectRatioChanged,
  });
  final ApiClient client;
  final String path;
  final String? posterUrl;
  final String? hlsUrl;
  final String? blurPlaceholderUrl;
  final bool active;
  final bool preload;
  final bool interactive;
  final bool showProgress;

  /// Draws inside the parent's box at the video's real ratio with `contain`
  /// sizing, over a dim blurred thumbnail backdrop (never crops the frame).
  final bool contain;
  final ValueChanged<double>? onAspectRatioChanged;

  @override
  State<_SocialVideo> createState() => _SocialVideoState();
}

class _SocialVideoState extends State<_SocialVideo>
    with WidgetsBindingObserver {
  VideoPlayerController? controller;
  String? error;
  bool muted = false;
  bool _appForeground = true;
  bool _initializing = false;
  bool _userActivated = false;
  bool _fromCache = false;
  bool _reportedFirstFrame = false;
  double? _lastReportedRatio;
  static int _nextPoolSeq = 0;
  static final Map<String, _SocialVideoState> _poolOwners =
      <String, _SocialVideoState>{};
  late final String _poolId = 'social-video-${_nextPoolSeq++}';

  static void handlePoolEviction(String id, VideoPlayerController evicted) {
    final owner = _poolOwners.remove(id);
    if (owner == null || !identical(owner.controller, evicted)) return;
    owner._handleEvicted();
  }

  void _handleEvicted() {
    final evicted = controller;
    controller = null;
    if (evicted != null) {
      _SocialVideoPlaybackCoordinator.instance.release(this);
      evicted.removeListener(_markFirstFrameIfReady);
      evicted.removeListener(_notifyAspectRatio);
      final source = selectVideoSource(
        url: _resolvedPath,
        hlsUrl: widget.hlsUrl,
      );
      if (!source.isHls) {
        VideoDiskCache.instance.markProtected(source.url, false);
      }
    }
    PerfMonitor.instance.updateVideoControllerCount(appVideoPlayerPool.length);
    if (mounted) setState(() {});
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    final state = WidgetsBinding.instance.lifecycleState;
    _appForeground = state == null || state == AppLifecycleState.resumed;
    _maybeInit();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final foreground = state == AppLifecycleState.resumed;
    if (foreground == _appForeground) return;
    _appForeground = foreground;
    _syncPlayback();
  }

  @override
  void didUpdateWidget(_SocialVideo oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.path != widget.path || oldWidget.hlsUrl != widget.hlsUrl) {
      _disposeController();
      error = null;
      muted = false;
      _initializing = false;
      _userActivated = false;
      _reportedFirstFrame = false;
      _fromCache = false;
      _lastReportedRatio = null;
      _maybeInit();
      return;
    }
    if (!widget.preload && !widget.active && !_userActivated) {
      _disposeController();
      return;
    }
    _maybeInit();
    _syncPlayback();
  }

  String get _resolvedPath => resolveMediaUrl(widget.path) ?? widget.path;

  String? get _posterUrl {
    final explicit = widget.posterUrl?.trim();
    if (explicit != null && explicit.isNotEmpty) {
      return resolveMediaUrl(explicit) ?? explicit;
    }
    return cloudinaryVideoPosterUrl(_resolvedPath, width: 720);
  }

  void _maybeInit() {
    if (controller != null || _initializing || error != null) return;
    if (!(widget.preload || widget.active || _userActivated)) return;
    unawaited(_initialize());
  }

  Future<void> _initialize() async {
    if (_initializing || controller != null) return;
    _initializing = true;
    final source = selectVideoSource(url: _resolvedPath, hlsUrl: widget.hlsUrl);
    try {
      VideoPlayerController next;
      if (source.isHls) {
        next = VideoPlayerController.networkUrl(
          Uri.parse(source.url),
          httpHeaders:
              widget.client.mediaHeadersForUrl(source.url) ??
              const <String, String>{},
        );
        _fromCache = false;
      } else {
        final cached = await VideoDiskCache.instance.getCachedPath(source.url);
        if (cached != null) {
          next = VideoPlayerController.file(File(cached));
          _fromCache = true;
          VideoDiskCache.instance.markProtected(source.url, true);
        } else {
          next = VideoPlayerController.networkUrl(
            Uri.parse(source.url),
            httpHeaders:
                widget.client.mediaHeadersForUrl(source.url) ??
                const <String, String>{},
          );
          _fromCache = false;
          unawaited(
            VideoDiskCache.instance.cache(
              source.url,
              headers: widget.client.mediaHeadersForUrl(source.url),
            ),
          );
        }
      }
      await next.initialize();
      if (!mounted) {
        await next.dispose();
        return;
      }
      controller = next;
      _poolOwners[_poolId] = this;
      appVideoPlayerPool.register(_poolId, next, pinned: widget.active);
      PerfMonitor.instance.updateVideoControllerCount(
        appVideoPlayerPool.length,
      );
      await next.setLooping(SocialVideoPolicy.shouldLoop(next.value.duration));
      await next.setVolume(SocialVideoPolicy.volumeFor(muted: muted));
      if (!mounted) return;
      setState(() {
        _initializing = false;
        error = null;
      });
      _syncPlayback();
      _markFirstFrameIfReady();
      next.addListener(_markFirstFrameIfReady);
      if (widget.onAspectRatioChanged != null) {
        next.addListener(_notifyAspectRatio);
        _notifyAspectRatio();
      }
    } catch (cause) {
      if (!mounted) return;
      setState(() {
        _initializing = false;
        error = cause.toString();
      });
    }
  }

  void _markFirstFrameIfReady() {
    if (_reportedFirstFrame) return;
    final player = controller;
    if (player == null || !player.value.isInitialized) return;
    if (!player.value.isPlaying && player.value.position == Duration.zero) {
      return;
    }
    _reportedFirstFrame = true;
    PerfMonitor.instance.recordFirstVideoFrame(fromCache: _fromCache);
  }

  void _notifyAspectRatio() {
    if (widget.onAspectRatioChanged == null) return;
    final player = controller;
    if (player == null || !player.value.isInitialized) return;
    final size = player.value.size;
    if (size.width <= 0 || size.height <= 0) return;
    final ratio = size.width / size.height;
    final last = _lastReportedRatio;
    if (last != null && (ratio - last).abs() < 0.0005) return;
    _lastReportedRatio = ratio;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) widget.onAspectRatioChanged?.call(ratio);
    });
  }

  void _syncPlayback() {
    final player = controller;
    if (player == null || !player.value.isInitialized) return;
    if (widget.active && _appForeground) {
      appVideoPlayerPool.setPinned(_poolId, true);
      appVideoPlayerPool.touch(_poolId);
      _SocialVideoPlaybackCoordinator.instance.claim(this);
      if (!player.value.isPlaying) {
        unawaited(player.play());
        _markFirstFrameIfReady();
      }
    } else {
      appVideoPlayerPool.setPinned(_poolId, false);
      _SocialVideoPlaybackCoordinator.instance.release(this);
      if (player.value.isPlaying) unawaited(player.pause());
    }
  }

  void pauseForCoordinator() {
    final player = controller;
    if (player != null && player.value.isPlaying) unawaited(player.pause());
  }

  void _disposeController() {
    final player = controller;
    controller = null;
    _lastReportedRatio = null;
    _poolOwners.remove(_poolId);
    if (player != null) {
      _SocialVideoPlaybackCoordinator.instance.release(this);
      player.removeListener(_markFirstFrameIfReady);
      player.removeListener(_notifyAspectRatio);
      final source = selectVideoSource(
        url: _resolvedPath,
        hlsUrl: widget.hlsUrl,
      );
      if (!source.isHls) {
        VideoDiskCache.instance.markProtected(source.url, false);
      }
      if (appVideoPlayerPool.contains(_poolId)) {
        appVideoPlayerPool.release(_poolId);
      } else {
        unawaited(player.pause().catchError((_) {}));
        unawaited(player.dispose().catchError((_) {}));
      }
      PerfMonitor.instance.updateVideoControllerCount(
        appVideoPlayerPool.length,
      );
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _disposeController();
    super.dispose();
  }

  Widget _videoBackdrop() {
    final poster = _posterUrl;
    return ColoredBox(
      color: const Color(0xFF141414),
      child: Stack(
        fit: StackFit.expand,
        children: [
          if (poster != null)
            Positioned.fill(
              child: ClipRect(
                child: CachedAppImage(
                  url: poster,
                  fit: BoxFit.cover,
                  defaultTargetWidth: 64,
                  memCacheWidth: 48,
                  useBlurPlaceholder: false,
                  showRetry: false,
                  fallback: const SizedBox.shrink(),
                ),
              ),
            ),
          // Softens and dims the upscaled thumbnail into a blurred backdrop so
          // side gaps never look like plain bars.
          Positioned.fill(
            child: ColoredBox(color: Colors.black.withValues(alpha: 0.45)),
          ),
        ],
      ),
    );
  }

  Widget _containPoster({required bool showPlay}) {
    final poster = _posterUrl;
    return Stack(
      fit: StackFit.expand,
      children: [
        Positioned.fill(child: _videoBackdrop()),
        if (poster != null)
          Positioned.fill(
            child: CachedAppImage(
              url: poster,
              fit: BoxFit.contain,
              defaultTargetWidth: 1080,
              placeholderUrl: widget.blurPlaceholderUrl,
              useBlurPlaceholder: widget.blurPlaceholderUrl != null,
              showRetry: false,
              fallback: const SizedBox.shrink(),
            ),
          ),
        const Positioned.fill(child: ColoredBox(color: Colors.black26)),
        if (showPlay)
          Center(
            child: CircleAvatar(
              backgroundColor: AppColors.scrim(context, opacity: 0.67),
              child: Icon(
                Icons.play_arrow_rounded,
                color: Colors.white,
                size: 34,
              ),
            ),
          ),
      ],
    );
  }

  Widget _poster({bool showPlay = true}) {
    if (widget.contain) return _containPoster(showPlay: showPlay);
    final poster = _posterUrl;
    return AspectRatio(
      aspectRatio: 16 / 9,
      child: Stack(
        fit: StackFit.expand,
        children: [
          if (poster != null)
            CachedAppImage(
              url: poster,
              fit: BoxFit.cover,
              defaultTargetWidth: 720,
              memCacheWidth: 720,
              placeholderUrl: widget.blurPlaceholderUrl,
              useBlurPlaceholder: widget.blurPlaceholderUrl != null,
              showRetry: false,
              fallback: Container(color: AppColors.surfaceHigh(context)),
            )
          else
            Container(color: AppColors.surfaceHigh(context)),
          Container(color: Colors.black26),
          if (showPlay)
            Center(
              child: CircleAvatar(
                backgroundColor: AppColors.scrim(context, opacity: 0.67),
                child: Icon(
                  Icons.play_arrow_rounded,
                  color: Colors.white,
                  size: 34,
                ),
              ),
            ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final player = controller;
    if (error != null) {
      return GestureDetector(
        onTap: () {
          setState(() {
            error = null;
            _initializing = false;
          });
          _maybeInit();
        },
        child: Stack(
          fit: widget.contain ? StackFit.expand : StackFit.loose,
          children: [
            _poster(showPlay: false),
            const Positioned.fill(
              child: Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.refresh_rounded, color: Colors.white, size: 28),
                    SizedBox(height: 6),
                    Text('Tap to retry', style: TextStyle(color: Colors.white)),
                  ],
                ),
              ),
            ),
          ],
        ),
      );
    }
    if (player == null || !player.value.isInitialized) {
      return GestureDetector(
        onTap: widget.interactive
            ? () {
                setState(() => _userActivated = true);
                _maybeInit();
              }
            : null,
        child: _poster(showPlay: true),
      );
    }
    final aspect = player.value.aspectRatio > 0
        ? player.value.aspectRatio
        : (16 / 9);
    if (widget.contain) {
      Widget contained = Stack(
        fit: StackFit.expand,
        children: [
          Positioned.fill(child: _videoBackdrop()),
          Center(
            child: AspectRatio(aspectRatio: aspect, child: VideoPlayer(player)),
          ),
          if (!player.value.isPlaying && widget.interactive)
            Center(
              child: IgnorePointer(
                child: CircleAvatar(
                  backgroundColor: AppColors.scrim(context, opacity: 0.67),
                  child: Icon(
                    Icons.play_arrow_rounded,
                    color: Colors.white,
                    size: 34,
                  ),
                ),
              ),
            ),
          if (widget.interactive) ...[
            Positioned(
              right: 12,
              top: 12,
              child: GestureDetector(
                onTap: () async {
                  final nextMuted = !muted;
                  await player.setVolume(
                    SocialVideoPolicy.volumeFor(muted: nextMuted),
                  );
                  if (mounted) setState(() => muted = nextMuted);
                },
                child: CircleAvatar(
                  backgroundColor: AppColors.scrim(context, opacity: 0.67),
                  child: Icon(
                    muted ? Icons.volume_off_rounded : Icons.volume_up_rounded,
                    color: Colors.white,
                  ),
                ),
              ),
            ),
            if (widget.showProgress)
              Positioned(
                left: 12,
                right: 12,
                bottom: 8,
                child: VideoProgressIndicator(
                  player,
                  allowScrubbing: true,
                  colors: VideoProgressColors(
                    playedColor: AppColors.primary(context),
                    bufferedColor: Colors.white54,
                    backgroundColor: Colors.black26,
                  ),
                ),
              ),
          ],
        ],
      );
      if (widget.interactive) {
        contained = GestureDetector(
          behavior: HitTestBehavior.opaque,
          onTap: () {
            if (player.value.isPlaying) {
              unawaited(player.pause());
              setState(() {});
            } else {
              setState(() => _userActivated = true);
              _SocialVideoPlaybackCoordinator.instance.claim(this);
              unawaited(player.play());
              _markFirstFrameIfReady();
              setState(() {});
            }
          },
          child: contained,
        );
      }
      return contained;
    }
    Widget content = AspectRatio(
      aspectRatio: aspect,
      child: Stack(
        alignment: Alignment.center,
        children: [
          VideoPlayer(player),
          if (!player.value.isPlaying && widget.interactive)
            CircleAvatar(
              backgroundColor: AppColors.scrim(context, opacity: 0.67),
              child: Icon(
                Icons.play_arrow_rounded,
                color: Colors.white,
                size: 34,
              ),
            ),
          if (widget.interactive) ...[
            Positioned(
              right: 12,
              top: 12,
              child: GestureDetector(
                onTap: () async {
                  final nextMuted = !muted;
                  await player.setVolume(
                    SocialVideoPolicy.volumeFor(muted: nextMuted),
                  );
                  if (mounted) setState(() => muted = nextMuted);
                },
                child: CircleAvatar(
                  backgroundColor: AppColors.scrim(context, opacity: 0.67),
                  child: Icon(
                    muted ? Icons.volume_off_rounded : Icons.volume_up_rounded,
                    color: Colors.white,
                  ),
                ),
              ),
            ),
            if (widget.showProgress)
              Positioned(
                left: 12,
                right: 12,
                bottom: 8,
                child: VideoProgressIndicator(
                  player,
                  allowScrubbing: true,
                  colors: VideoProgressColors(
                    playedColor: AppColors.primary(context),
                    bufferedColor: Colors.white54,
                    backgroundColor: Colors.black26,
                  ),
                ),
              ),
          ],
        ],
      ),
    );
    if (widget.interactive) {
      content = GestureDetector(
        onTap: () {
          if (player.value.isPlaying) {
            unawaited(player.pause());
            setState(() {});
          } else {
            setState(() => _userActivated = true);
            _SocialVideoPlaybackCoordinator.instance.claim(this);
            unawaited(player.play());
            _markFirstFrameIfReady();
            setState(() {});
          }
        },
        child: content,
      );
    }
    return content;
  }
}

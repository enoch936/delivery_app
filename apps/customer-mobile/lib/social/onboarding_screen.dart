part of '../main.dart';

/// The brand mark is deliberately shared by the splash, intro and login.
/// Keeping the same Hero tag makes the mark travel into its final login
/// position instead of appearing again as a new, unrelated widget.
Widget _brandMark(BuildContext context, {double size = 54, bool hero = false}) {
  final mark = Container(
    width: size,
    height: size,
    decoration: BoxDecoration(
      color: AppColors.primary(context),
      borderRadius: BorderRadius.only(
        topLeft: Radius.circular(size * .5),
        topRight: Radius.circular(size * .5),
        bottomLeft: Radius.circular(size * .5),
        bottomRight: Radius.circular(size * .12),
      ),
      boxShadow: [
        BoxShadow(
          color: AppColors.primary(context).withValues(alpha: .22),
          blurRadius: size * .28,
          offset: Offset(0, size * .12),
        ),
      ],
    ),
    child: Center(
      child: Text(
        'd',
        style: TextStyle(
          color: Theme.of(context).colorScheme.onPrimary,
          fontSize: size * .63,
          fontFamily: 'serif',
          fontWeight: FontWeight.w700,
          height: 1,
        ),
      ),
    ),
  );
  return hero ? Hero(tag: 'launch-logo', child: mark) : mark;
}

class _OnboardingSlide {
  const _OnboardingSlide({
    required this.index,
    required this.eyebrow,
    required this.title,
    required this.body,
    required this.icon,
    required this.color,
    required this.imageAsset,
    required this.videoAsset,
  });

  final int index;
  final String eyebrow;
  final String title;
  final String body;
  final IconData icon;
  final Color color;
  final String imageAsset;
  final String videoAsset;
}

List<_OnboardingSlide> _onboardingSlides(
  BuildContext context,
  AppLocalizations l10n,
) => [
  _OnboardingSlide(
    index: 0,
    eyebrow: l10n.welcomeShoppingEyebrow,
    title: l10n.welcomeShoppingTitle,
    body: l10n.welcomeShoppingBody,
    icon: Icons.storefront_outlined,
    color: AppColors.primary(context),
    imageAsset: 'assets/images/onboarding_slide1_shopping.jpg',
    videoAsset: 'assets/videos/onboarding_slide1_shopping.mp4',
  ),
  _OnboardingSlide(
    index: 1,
    eyebrow: l10n.welcomeParcelEyebrow,
    title: l10n.welcomeParcelTitle,
    body: l10n.welcomeParcelBody,
    icon: Icons.local_shipping_outlined,
    color: Theme.of(context).colorScheme.tertiary,
    imageAsset: 'assets/images/onboarding_slide2_parcel.jpg',
    videoAsset: 'assets/videos/onboarding_slide2_parcel.mp4',
  ),
  _OnboardingSlide(
    index: 2,
    eyebrow: l10n.welcomeSocialEyebrow,
    title: l10n.welcomeSocialTitle,
    body: l10n.welcomeSocialBody,
    icon: Icons.forum_outlined,
    color: Theme.of(context).colorScheme.secondary,
    imageAsset: 'assets/images/onboarding_slide3_social.jpg',
    videoAsset: 'assets/videos/onboarding_slide3_social.mp4',
  ),
  _OnboardingSlide(
    index: 3,
    eyebrow: l10n.welcomeSecurityEyebrow,
    title: l10n.welcomeSecurityTitle,
    body: l10n.welcomeSecurityBody,
    icon: Icons.shield_outlined,
    color: Theme.of(context).colorScheme.onSurface,
    imageAsset: 'assets/images/onboarding_slide4_security.jpg',
    videoAsset: 'assets/videos/onboarding_slide4_security.mp4',
  ),
];

/// A short, non-blocking launch moment. The logo is the source Hero for the
/// intro and login routes, so it lands in the same position on both screens.
class LaunchSplashScreen extends StatefulWidget {
  const LaunchSplashScreen({
    super.key,
    required this.storage,
    required this.onReady,
  });

  final AppStorage storage;
  final void Function(bool firstLaunch) onReady;

  @override
  State<LaunchSplashScreen> createState() => _LaunchSplashScreenState();
}

class _LaunchSplashScreenState extends State<LaunchSplashScreen>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller;
  bool _done = false;
  bool _reduceMotion = false;
  bool _started = false;

  @override
  void initState() {
    super.initState();
    _controller = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1900),
    );
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_started) return;
    _started = true;
    _reduceMotion =
        widget.storage.reduceMotion || MediaQuery.disableAnimationsOf(context);
    if (_reduceMotion) {
      _finish();
    } else {
      unawaited(_controller.forward().then((_) => _finish()));
    }
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _finish() {
    if (_done) return;
    _done = true;
    widget.onReady(!widget.storage.welcomeCompleted);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: _finish,
        child: AnimatedBuilder(
          animation: _controller,
          builder: (context, _) {
            final progress = _reduceMotion ? 1.0 : _controller.value;
            final reveal = Curves.easeOutCubic.transform(progress);
            final scale = Tween<double>(
              begin: .72,
              end: 1.0,
            ).transform(Curves.easeOutBack.transform(progress));
            return Container(
              width: double.infinity,
              height: double.infinity,
              decoration: BoxDecoration(
                gradient: LinearGradient(
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                  colors: [
                    Theme.of(context).colorScheme.surfaceContainerLow,
                    Theme.of(context).colorScheme.surface,
                  ],
                ),
              ),
              child: Stack(
                fit: StackFit.expand,
                children: [
                  Positioned(
                    top: -120,
                    right: -80,
                    child: Opacity(
                      opacity: .22 * reveal,
                      child: Container(
                        width: 300,
                        height: 300,
                        decoration: BoxDecoration(
                          shape: BoxShape.circle,
                          color: AppColors.primary(context)
                              .withValues(alpha: .3),
                        ),
                      ),
                    ),
                  ),
                  Center(
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Opacity(
                          opacity: reveal,
                          child: Transform.scale(
                            scale: scale,
                            child: _brandMark(context, size: 88, hero: true),
                          ),
                        ),
                        const SizedBox(height: 24),
                        Opacity(
                          opacity: reveal,
                          child: Text(
                            'delivery',
                            style: TextStyle(
                              fontSize: 27,
                              fontWeight: FontWeight.w800,
                              letterSpacing: -1,
                              color: Theme.of(context).colorScheme.onSurface,
                            ),
                          ),
                        ),
                        const SizedBox(height: 10),
                        Opacity(
                          opacity: (reveal * .7).clamp(0, 1),
                          child: Text(
                            'everything closer',
                            style: TextStyle(
                              fontSize: 12,
                              fontWeight: FontWeight.w600,
                              letterSpacing: 1.2,
                              color: Theme.of(context)
                                  .colorScheme
                                  .onSurfaceVariant,
                            ),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
            );
          },
        ),
      ),
    );
  }
}

/// The first-launch journey. It is intentionally immersive: the image/video
/// fills the viewport, while copy and controls sit above one calm gradient.
class WelcomeScreen extends StatefulWidget {
  const WelcomeScreen({
    super.key,
    required this.storage,
    required this.onComplete,
  });

  final AppStorage storage;
  final VoidCallback onComplete;

  @override
  State<WelcomeScreen> createState() => _WelcomeScreenState();
}

class _WelcomeScreenState extends State<WelcomeScreen>
    with SingleTickerProviderStateMixin {
  late final PageController _pageController;
  late final AnimationController _contentController;
  bool _started = false;
  int _page = 0;
  double _pageOffset = 0;

  bool get _reduceMotion =>
      widget.storage.reduceMotion || MediaQuery.disableAnimationsOf(context);

  @override
  void initState() {
    super.initState();
    _pageController = PageController();
    _pageController.addListener(_onPageScroll);
    _contentController = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 680),
    );
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_started) return;
    _started = true;
    _contentController.value = 1;
    final slides = _onboardingSlides(context, AppLocalizations.of(context));
    // Only the first poster is explicitly warmed. Other pages load from their
    // own widgets after the first frame, keeping app start responsive.
    unawaited(_warmFirstSlide(slides.first.imageAsset));
  }

  Future<void> _warmFirstSlide(String asset) async {
    try {
      // Check the bundle first so a missing poster never reports an image
      // service exception. Resolving after the load warms the first frame
      // without holding app startup on image decoding.
      final bundle = DefaultAssetBundle.of(context);
      final imageConfiguration = createLocalImageConfiguration(context);
      await bundle.load(asset);
      if (!mounted) return;
      AssetImage(asset).resolve(imageConfiguration);
    } catch (_) {
      // Missing customer media is expected during development and uses the
      // gradient fallback in _OnboardingMedia.
    }
  }

  void _onPageScroll() {
    if (!_pageController.hasClients) return;
    final nextOffset = _pageController.page ?? _page.toDouble();
    if ((nextOffset - _pageOffset).abs() < .008) return;
    setState(() => _pageOffset = nextOffset);
  }

  void _onPageChanged(int index) {
    if (index == _page) return;
    setState(() => _page = index);
    if (_reduceMotion) {
      _contentController.value = 1;
    } else {
      _contentController.forward(from: 0);
    }
  }

  @override
  void dispose() {
    _pageController
      ..removeListener(_onPageScroll)
      ..dispose();
    _contentController.dispose();
    super.dispose();
  }

  Future<void> _complete() async {
    await widget.storage.setWelcomeCompleted();
    if (mounted) widget.onComplete();
  }

  Future<void> _next(int count) async {
    if (_page >= count - 1) {
      await _complete();
      return;
    }
    final target = _page + 1;
    if (_reduceMotion) {
      _pageController.jumpToPage(target);
    } else {
      await _pageController.animateToPage(
        target,
        duration: const Duration(milliseconds: 560),
        curve: Curves.easeOutCubic,
      );
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final slides = _onboardingSlides(context, l10n);
    final pageProgress = (_pageOffset - _page).abs().clamp(0.0, 1.0);

    return Scaffold(
      backgroundColor: AppColors.surface(context),
      body: Stack(
        fit: StackFit.expand,
        children: [
          PageView.builder(
            controller: _pageController,
            itemCount: slides.length,
            onPageChanged: _onPageChanged,
            itemBuilder: (context, index) {
              final slide = slides[index];
              final parallax = (index - _pageOffset).clamp(-1.0, 1.0);
              return _OnboardingSlidePage(
                slide: slide,
                parallax: parallax.toDouble(),
                active: index == _page,
                reduceMotion: _reduceMotion,
                contentAnimation: _contentController,
              );
            },
          ),
          // A quiet top scrim keeps the controls readable over either a market
          // photo or the clean fallback gradient.
          IgnorePointer(
            child: Align(
              alignment: Alignment.topCenter,
              child: SizedBox(
                height: 170,
                width: double.infinity,
                child: DecoratedBox(
                  decoration: BoxDecoration(
                    gradient: LinearGradient(
                      begin: Alignment.topCenter,
                      end: Alignment.bottomCenter,
                      colors: [
                        AppColors.scrim(context, opacity: .67),
                        AppColors.scrim(context, opacity: 0),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          ),
          SafeArea(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(22, 12, 14, 0),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  _brandMark(context, size: 42, hero: true),
                  const Spacer(),
                  TextButton(
                    style: TextButton.styleFrom(
                      foregroundColor: Colors.white,
                      backgroundColor: AppColors.scrim(context, opacity: .2),
                      padding: const EdgeInsets.symmetric(horizontal: 16),
                    ),
                    onPressed: () => unawaited(_complete()),
                    child: Text(l10n.skip),
                  ),
                ],
              ),
            ),
          ),
          SafeArea(
            child: Align(
              alignment: Alignment.bottomCenter,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(24, 0, 24, 22),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.center,
                  children: [
                    Semantics(
                      label: '${_page + 1} of ${slides.length}',
                      child: Row(
                        children: List.generate(
                          slides.length,
                          (index) => AnimatedContainer(
                            duration: _reduceMotion
                                ? Duration.zero
                                : const Duration(milliseconds: 240),
                            curve: Curves.easeOutCubic,
                            width: index == _page ? 28 : 8,
                            height: 8,
                            margin: const EdgeInsets.only(right: 6),
                            decoration: BoxDecoration(
                              color: index == _page
                                  ? Colors.white
                                  : Colors.white.withValues(alpha: .42),
                              borderRadius: BorderRadius.circular(8),
                            ),
                          ),
                        ),
                      ),
                    ),
                    const Spacer(),
                    FilledButton(
                      style: FilledButton.styleFrom(
                        backgroundColor: Theme.of(context).colorScheme.primary,
                        foregroundColor: Theme.of(context)
                            .colorScheme
                            .onPrimary,
                        padding: const EdgeInsets.symmetric(
                          horizontal: 20,
                          vertical: 14,
                        ),
                      ),
                      onPressed: () => unawaited(_next(slides.length)),
                      child: AnimatedSwitcher(
                        duration: _reduceMotion
                            ? Duration.zero
                            : const Duration(milliseconds: 180),
                        child: Text(
                          key: ValueKey(_page == slides.length - 1),
                          _page == slides.length - 1
                              ? l10n.welcomeContinue
                              : l10n.next,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
          if (pageProgress > 0)
            IgnorePointer(
              child: Opacity(
                opacity: pageProgress * .12,
                child: ColoredBox(
                  color: AppColors.scrim(context, opacity: .12),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _OnboardingSlidePage extends StatefulWidget {
  const _OnboardingSlidePage({
    required this.slide,
    required this.parallax,
    required this.active,
    required this.reduceMotion,
    required this.contentAnimation,
  });

  final _OnboardingSlide slide;
  final double parallax;
  final bool active;
  final bool reduceMotion;
  final Animation<double> contentAnimation;

  @override
  State<_OnboardingSlidePage> createState() => _OnboardingSlidePageState();
}

class _OnboardingSlidePageState extends State<_OnboardingSlidePage> {
  @override
  Widget build(BuildContext context) {
    final slide = widget.slide;
    final animation = widget.active
        ? widget.contentAnimation
        : const AlwaysStoppedAnimation<double>(1);
    return Stack(
      fit: StackFit.expand,
      children: [
        _OnboardingMedia(
          slide: slide,
          parallax: widget.parallax,
          visible: widget.active,
          reduceMotion: widget.reduceMotion,
        ),
        IgnorePointer(
          child: DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [
                  AppColors.scrim(context, opacity: 0),
                  AppColors.scrim(context, opacity: .08),
                  AppColors.scrim(context, opacity: .93),
                ],
                stops: [0, .38, 1],
              ),
            ),
          ),
        ),
        SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(26, 94, 26, 120),
            child: Align(
              alignment: Alignment.bottomLeft,
              child: AnimatedBuilder(
                animation: animation,
                builder: (context, child) {
                  final eased = Curves.easeOutCubic.transform(animation.value);
                  return Opacity(
                    opacity: widget.active ? eased : .48,
                    child: Transform.translate(
                      offset: Offset(0, widget.active ? (1 - eased) * 28 : 0),
                      child: child,
                    ),
                  );
                },
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 520),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      DecoratedBox(
                        decoration: BoxDecoration(
                          color: slide.color.withValues(alpha: .92),
                          borderRadius: BorderRadius.circular(30),
                        ),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 13,
                            vertical: 8,
                          ),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(slide.icon, size: 16, color: Colors.white),
                              const SizedBox(width: 7),
                              Text(
                                slide.eyebrow,
                                style: const TextStyle(
                                  color: Colors.white,
                                  fontSize: 12,
                                  fontWeight: FontWeight.w800,
                                  letterSpacing: .5,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                      const SizedBox(height: 16),
                      Text(
                        slide.title,
                        style: Theme.of(context).textTheme.displaySmall
                            ?.copyWith(
                              color: Colors.white,
                              fontWeight: FontWeight.w800,
                              letterSpacing: -1.8,
                              height: .98,
                            ),
                      ),
                      const SizedBox(height: 14),
                      Text(
                        slide.body,
                        style: Theme.of(context).textTheme.bodyLarge?.copyWith(
                          color: Colors.white.withValues(alpha: .86),
                          height: 1.42,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ],
    );
  }
}

class _OnboardingMedia extends StatefulWidget {
  const _OnboardingMedia({
    required this.slide,
    required this.parallax,
    required this.visible,
    required this.reduceMotion,
  });

  final _OnboardingSlide slide;
  final double parallax;
  final bool visible;
  final bool reduceMotion;

  @override
  State<_OnboardingMedia> createState() => _OnboardingMediaState();
}

class _OnboardingMediaState extends State<_OnboardingMedia>
    with SingleTickerProviderStateMixin {
  late final AnimationController _driftController;
  bool _imageProbed = false;
  bool _imageReady = false;
  bool _videoLoading = false;
  VideoPlayerController? _video;

  @override
  void initState() {
    super.initState();
    _driftController = AnimationController(
      vsync: this,
      duration: const Duration(seconds: 12),
    );
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!_imageProbed) {
      _imageProbed = true;
      unawaited(_probeImage());
    }
    _syncVisibility();
  }

  @override
  void didUpdateWidget(covariant _OnboardingMedia oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.visible != widget.visible ||
        oldWidget.reduceMotion != widget.reduceMotion) {
      _syncVisibility();
    }
  }

  void _syncVisibility() {
    final animate = widget.visible && !widget.reduceMotion;
    if (animate) {
      if (!_driftController.isAnimating) {
        _driftController.repeat(reverse: true);
      }
      unawaited(_startVideo());
    } else {
      _driftController.stop();
      unawaited(_stopVideo());
    }
  }

  Future<void> _probeImage() async {
    try {
      await DefaultAssetBundle.of(context).load(widget.slide.imageAsset);
      if (mounted) setState(() => _imageReady = true);
    } catch (_) {
      // The first release can ship before customer media is copied in. The
      // gradient fallback below is a complete, branded slide on its own.
    }
  }

  Future<void> _startVideo() async {
    if (!widget.visible ||
        widget.reduceMotion ||
        _video != null ||
        _videoLoading ||
        !mounted) {
      return;
    }
    _videoLoading = true;
    VideoPlayerController? candidate;
    try {
      await DefaultAssetBundle.of(context).load(widget.slide.videoAsset);
      candidate = VideoPlayerController.asset(widget.slide.videoAsset);
      await candidate.initialize();
      if (!mounted || !widget.visible || widget.reduceMotion) {
        await candidate.dispose();
        return;
      }
      await candidate.setLooping(true);
      await candidate.setVolume(0);
      setState(() => _video = candidate);
      await candidate.play();
    } catch (_) {
      // Video is optional. The real poster or gradient remains in place.
      if (candidate != null) {
        if (identical(_video, candidate)) {
          _video = null;
          if (mounted) setState(() {});
        }
        await candidate.dispose();
      }
    } finally {
      _videoLoading = false;
    }
  }

  Future<void> _stopVideo() async {
    final controller = _video;
    if (controller == null) return;
    _video = null;
    if (mounted) setState(() {});
    await controller.pause();
    await controller.dispose();
  }

  @override
  void dispose() {
    _driftController.dispose();
    unawaited(_video?.dispose());
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final slide = widget.slide;
    return AnimatedBuilder(
      animation: _driftController,
      builder: (context, _) {
        final drift = widget.reduceMotion ? 0.0 : _driftController.value;
        final driftX = (drift - .5) * 12;
        final driftY = (drift - .5) * 18;
        return ClipRect(
          child: Stack(
            fit: StackFit.expand,
            children: [
              Transform.translate(
                offset: Offset(widget.parallax * -34 + driftX, driftY),
                child: Transform.scale(
                  scale: 1.08 + (widget.reduceMotion ? 0 : drift * .015),
                  child: _imageReady
                      ? Image.asset(
                          slide.imageAsset,
                          fit: BoxFit.cover,
                          errorBuilder: (_, _, _) => _gradientFallback(slide),
                        )
                      : _gradientFallback(slide),
                ),
              ),
              if (_video != null && _video!.value.isInitialized)
                IgnorePointer(
                  child: FittedBox(
                    fit: BoxFit.cover,
                    child: SizedBox(
                      width: _video!.value.size.width,
                      height: _video!.value.size.height,
                      child: VideoPlayer(_video!),
                    ),
                  ),
                ),
              DecoratedBox(
                decoration: BoxDecoration(
                  gradient: LinearGradient(
                    begin: Alignment.topCenter,
                    end: Alignment.bottomCenter,
                    colors: [
                      AppColors.scrim(context, opacity: .2),
                      AppColors.scrim(context, opacity: .03),
                    ],
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _gradientFallback(_OnboardingSlide slide) {
    return DecoratedBox(
      key: ValueKey('onboarding-media-fallback-${slide.index}'),
      decoration: BoxDecoration(
        gradient: LinearGradient(
          begin: Alignment.topLeft,
          end: Alignment.bottomRight,
          colors: [
            slide.color,
            Color.lerp(slide.color, AppColors.surface(context), .32)!,
            AppColors.surface(context),
          ],
        ),
      ),
      child: Center(
        child: Icon(
          slide.icon,
          size: 92,
          color: Colors.white.withValues(alpha: .11),
        ),
      ),
    );
  }
}

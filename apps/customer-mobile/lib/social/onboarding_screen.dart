part of '../main.dart';

/// Shared brand mark used in the launch splash, onboarding and sign-in screens.
/// The Hero tag carries the mark smoothly from the splash into the next route.
Widget _brandMark({double size = 54, bool hero = false}) {
  final mark = Container(
    width: size,
    height: size,
    decoration: const BoxDecoration(
      color: Color(0xFFE8613D),
      borderRadius: BorderRadius.only(
        topLeft: Radius.circular(27),
        topRight: Radius.circular(27),
        bottomLeft: Radius.circular(27),
        bottomRight: Radius.circular(6),
      ),
    ),
    child: Center(
      child: Text(
        'd',
        style: TextStyle(
          color: Colors.white,
          fontSize: size * 0.63,
          fontFamily: 'serif',
          height: 1,
        ),
      ),
    ),
  );
  return hero
      ? Hero(tag: 'launch-logo', child: mark)
      : mark;
}

class _OnboardingSlide {
  const _OnboardingSlide({
    required this.title,
    required this.body,
    required this.icon,
    required this.color,
    required this.imageAsset,
    required this.videoAsset,
  });

  final String title;
  final String body;
  final IconData icon;
  final Color color;
  final String imageAsset;
  final String videoAsset;
}

List<_OnboardingSlide> _onboardingSlides(AppLocalizations l10n) => [
      _OnboardingSlide(
        title: l10n.welcomeTitle,
        body: l10n.welcomeBody,
        icon: Icons.delivery_dining_outlined,
        color: const Color(0xFFE8613D),
        imageAsset: 'assets/images/onboarding_slide1_shopping.jpg',
        videoAsset: 'assets/videos/onboarding_slide1_shopping.mp4',
      ),
      _OnboardingSlide(
        title: l10n.welcomeDiscoveryTitle,
        body: l10n.welcomeDiscoveryBody,
        icon: Icons.storefront_outlined,
        color: const Color(0xFF2F6B4F),
        imageAsset: 'assets/images/onboarding_slide2_parcel.jpg',
        videoAsset: 'assets/videos/onboarding_slide2_parcel.mp4',
      ),
      _OnboardingSlide(
        title: l10n.welcomeTrustTitle,
        body: l10n.welcomeTrustBody,
        icon: Icons.track_changes_outlined,
        color: const Color(0xFF1E2A24),
        imageAsset: 'assets/images/onboarding_slide3_social.jpg',
        videoAsset: 'assets/videos/onboarding_slide3_social.mp4',
      ),
      _OnboardingSlide(
        title: l10n.welcomeParcelTitle,
        body: l10n.welcomeParcelBody,
        icon: Icons.verified_user_outlined,
        color: const Color(0xFF5A4632),
        imageAsset: 'assets/images/onboarding_slide4_security.jpg',
        videoAsset: 'assets/videos/onboarding_slide4_security.mp4',
      ),
    ];

/// Logo splash shown once per app launch. Transitions to the onboarding slides
/// on first launch, or directly to sign-in for returning customers.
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
      duration: const Duration(milliseconds: 1200),
    );
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_started) return;
    _started = true;
    _reduceMotion = widget.storage.reduceMotion ||
        MediaQuery.disableAnimationsOf(context);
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
    final scale = _reduceMotion
        ? 1.0
        : Tween<double>(begin: 0.72, end: 1.0)
            .transform(Curves.easeOutBack.transform(_controller.value));
    final opacity = _reduceMotion ? 1.0 : _controller.value.clamp(0.0, 1.0);
    return Scaffold(
      body: GestureDetector(
        behavior: HitTestBehavior.opaque,
        onTap: _finish,
        child: Container(
          width: double.infinity,
          height: double.infinity,
          decoration: const BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [Color(0xFFFBF7F0), Color(0xFFF2E9DC)],
            ),
          ),
          child: Center(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Opacity(
                  opacity: opacity,
                  child: Transform.scale(
                    scale: scale,
                    child: _brandMark(size: 84, hero: true),
                  ),
                ),
                const SizedBox(height: 22),
                Opacity(
                  opacity: opacity,
                  child: const Text(
                    'delivery',
                    style: TextStyle(
                      fontSize: 26,
                      fontWeight: FontWeight.w800,
                      letterSpacing: -0.8,
                      color: Color(0xFF1E2A24),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Four parallax onboarding slides with optional looping video and image assets,
/// plus a gradient/icon fallback when the asset files are not yet bundled.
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

class _WelcomeScreenState extends State<WelcomeScreen> {
  final _controller = PageController();
  int page = 0;
  double _pageOffset = 0;

  bool get _reduceMotion =>
      widget.storage.reduceMotion || MediaQuery.disableAnimationsOf(context);

  @override
  void initState() {
    super.initState();
    _controller.addListener(_onPageChanged);
  }

  void _onPageChanged() {
    final offset = _controller.page ?? page.toDouble();
    if ((offset - _pageOffset).abs() < 0.01) return;
    setState(() {
      _pageOffset = offset;
      page = offset.round();
    });
  }

  @override
  void dispose() {
    _controller.removeListener(_onPageChanged);
    _controller.dispose();
    super.dispose();
  }

  Future<void> _complete() async {
    await widget.storage.setWelcomeCompleted();
    if (mounted) widget.onComplete();
  }

  Future<void> _next(int count) async {
    final target = (page + 1).clamp(0, count - 1);
    if (target == page) {
      await _complete();
      return;
    }
    await _controller.animateToPage(
      target,
      duration: _reduceMotion
          ? Duration.zero
          : const Duration(milliseconds: 320),
      curve: Curves.easeOutCubic,
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final slides = _onboardingSlides(l10n);
    return Scaffold(
      body: SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(24, 12, 12, 4),
              child: Row(
                children: [
                  _brandMark(size: 40, hero: true),
                  const Spacer(),
                  TextButton(
                    onPressed: _complete,
                    child: Text(l10n.skip),
                  ),
                ],
              ),
            ),
            Expanded(
              child: PageView.builder(
                controller: _controller,
                itemCount: slides.length,
                itemBuilder: (context, index) {
                  final slide = slides[index];
                  final parallax = (index - _pageOffset).clamp(-1.0, 1.0);
                  final active = page == index;
                  return Padding(
                    padding: const EdgeInsets.fromLTRB(28, 12, 28, 20),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(
                          child: _OnboardingMedia(
                            slide: slide,
                            parallax: _reduceMotion ? 0 : parallax,
                          ),
                        ),
                        const SizedBox(height: 28),
                        AnimatedOpacity(
                          opacity: active ? 1 : 0.35,
                          duration: _reduceMotion
                              ? Duration.zero
                              : const Duration(milliseconds: 240),
                          child: AnimatedSlide(
                            offset: active ? Offset.zero : const Offset(0, 0.03),
                            duration: _reduceMotion
                                ? Duration.zero
                                : const Duration(milliseconds: 240),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  slide.title,
                                  style: Theme.of(context)
                                      .textTheme
                                      .displaySmall
                                      ?.copyWith(
                                        fontWeight: FontWeight.w800,
                                        letterSpacing: -1.5,
                                      ),
                                ),
                                const SizedBox(height: 14),
                                Text(
                                  slide.body,
                                  style: Theme.of(context)
                                      .textTheme
                                      .bodyLarge
                                      ?.copyWith(
                                        color: const Color(0xFF6B7468),
                                        height: 1.5,
                                      ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ],
                    ),
                  );
                },
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(28, 8, 28, 28),
              child: Row(
                children: [
                  Row(
                    children: List.generate(
                      slides.length,
                      (index) => AnimatedContainer(
                        duration: _reduceMotion
                            ? Duration.zero
                            : const Duration(milliseconds: 220),
                        width: index == page ? 22 : 8,
                        height: 8,
                        margin: const EdgeInsets.only(right: 6),
                        decoration: BoxDecoration(
                          color: index == page
                              ? const Color(0xFFE8613D)
                              : const Color(0xFFD9D5C7),
                          borderRadius: BorderRadius.circular(4),
                        ),
                      ),
                    ),
                  ),
                  const Spacer(),
                  FilledButton(
                    onPressed: () => unawaited(_next(slides.length)),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 12),
                      child: Text(
                        page == slides.length - 1
                            ? l10n.getStarted
                            : l10n.next,
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _OnboardingMedia extends StatefulWidget {
  const _OnboardingMedia({
    required this.slide,
    required this.parallax,
  });

  final _OnboardingSlide slide;
  final double parallax;

  @override
  State<_OnboardingMedia> createState() => _OnboardingMediaState();
}

class _OnboardingMediaState extends State<_OnboardingMedia> {
  bool _probed = false;
  bool _imageReady = false;
  VideoPlayerController? _video;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!_probed) {
      _probed = true;
      unawaited(_probeAssets());
    }
  }

  Future<void> _probeAssets() async {
    final bundle = DefaultAssetBundle.of(context);
    try {
      await bundle.load(widget.slide.imageAsset);
      if (!mounted) return;
      setState(() => _imageReady = true);
    } catch (_) {
      // Gradient fallback stays visible until real assets are bundled.
    }
    try {
      await bundle.load(widget.slide.videoAsset);
      final controller = VideoPlayerController.asset(widget.slide.videoAsset);
      await controller.initialize();
      if (!mounted) {
        await controller.dispose();
        return;
      }
      setState(() => _video = controller);
      await controller.setLooping(true);
      await controller.setVolume(0);
      if (mounted) await controller.play();
    } catch (_) {
      // Video is optional; the poster image or gradient remains visible.
    }
  }

  @override
  void dispose() {
    unawaited(_video?.dispose());
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final slide = widget.slide;
    return ClipRRect(
      borderRadius: BorderRadius.circular(28),
      child: Stack(
        fit: StackFit.expand,
        children: [
          Transform.translate(
            offset: Offset(0, widget.parallax * 28),
            child: Transform.scale(
              scale: 1.08,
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
            FittedBox(
              fit: BoxFit.cover,
              child: SizedBox(
                width: _video!.value.size.width,
                height: _video!.value.size.height,
                child: VideoPlayer(_video!),
              ),
            ),
          const DecoratedBox(
            decoration: BoxDecoration(
              gradient: LinearGradient(
                begin: Alignment.topCenter,
                end: Alignment.bottomCenter,
                colors: [Color(0x22000000), Color(0x66000000)],
              ),
            ),
          ),
          Center(child: Icon(slide.icon, size: 72, color: Colors.white)),
        ],
      ),
    );
  }

  Widget _gradientFallback(_OnboardingSlide slide) => DecoratedBox(
        decoration: BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [
              slide.color,
              slide.color.withValues(alpha: 0.72),
              const Color(0xFFF4F1E8),
            ],
          ),
        ),
      );
}

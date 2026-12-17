
import 'dart:math' as math;
import 'package:flutter/material.dart';

bool reduceMotionOf(BuildContext context) => MediaQuery.maybeOf(context)?.disableAnimations ?? false;

class AppMotion {
  static const fast = Duration(milliseconds: 180);
  static const normal = Duration(milliseconds: 320);
  static const slow = Duration(milliseconds: 520);
  static const curve = Curves.easeOutCubic;
  static const pop = Curves.easeOutBack;
}

Future<void> showAppCelebration(
  BuildContext context, {
  required String title,
  required String message,
  IconData icon = Icons.check_rounded,
  Color? color,
  String actionLabel = 'Continue',
}) async {
  final c = color ?? const Color(0xFF1F6A45);
  final reduce = reduceMotionOf(context);
  await showGeneralDialog<void>(
    context: context,
    barrierDismissible: true,
    barrierLabel: 'celebration',
    barrierColor: Colors.black.withValues(alpha: 0.28),
    transitionDuration: Duration(milliseconds: reduce ? 0 : 420),
    pageBuilder: (ctx, a1, a2) => const SizedBox.shrink(),
    transitionBuilder: (ctx, anim, secondary, _) {
      final curved = CurvedAnimation(parent: anim, curve: Curves.easeOutCubic);
      final scale = Tween(begin: 0.92, end: 1.0).animate(CurvedAnimation(parent: anim, curve: Curves.easeOutBack));
      return Opacity(
        opacity: curved.value,
        child: Center(
          child: ScaleTransition(
            scale: scale,
            child: Material(
              color: Colors.transparent,
              child: Container(
                margin: const EdgeInsets.symmetric(horizontal: 28),
                padding: const EdgeInsets.fromLTRB(24, 26, 24, 18),
                decoration: BoxDecoration(
                  color: Theme.of(ctx).brightness == Brightness.dark ? const Color(0xFF171D19) : const Color(0xFFFCFBF6),
                  borderRadius: BorderRadius.circular(28),
                ),
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  _CelebrationBurst(color: c, icon: icon, progress: curved),
                  const SizedBox(height: 18),
                  Text(title, textAlign: TextAlign.center, style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w800, height: 1.2)),
                  const SizedBox(height: 8),
                  Text(message, textAlign: TextAlign.center, style: TextStyle(color: Theme.of(ctx).colorScheme.onSurfaceVariant, height: 1.4)),
                  const SizedBox(height: 18),
                  SizedBox(
                    width: double.infinity,
                    child: FilledButton(
                      onPressed: () => Navigator.of(ctx).pop(),
                      style: FilledButton.styleFrom(backgroundColor: c, foregroundColor: Colors.white, padding: const EdgeInsets.symmetric(vertical: 14), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14))),
                      child: Text(actionLabel, style: const TextStyle(fontWeight: FontWeight.w700)),
                    ),
                  ),
                ]),
              ),
            ),
          ),
        ),
      );
    },
  );
}

class _CelebrationBurst extends StatelessWidget {
  const _CelebrationBurst({required this.color, required this.icon, required this.progress});
  final Color color;
  final IconData icon;
  final Animation<double> progress;

  @override
  Widget build(BuildContext context) {
    return SizedBox(
      width: 120,
      height: 120,
      child: AnimatedBuilder(
        animation: progress,
        builder: (context, _) {
          final t = progress.value;
          final reduce = MediaQuery.maybeOf(context)?.disableAnimations ?? false;
          if (reduce) {
            return Stack(alignment: Alignment.center, children: [
              Container(width: 96, height: 96, decoration: BoxDecoration(color: color.withValues(alpha: 0.10), shape: BoxShape.circle)),
              Container(width: 58, height: 58, decoration: BoxDecoration(color: color, shape: BoxShape.circle), child: Icon(icon, color: Colors.white, size: 30)),
            ]);
          }
          return Stack(alignment: Alignment.center, children: [
            Transform.scale(scale: 0.6 + (t * 0.4), child: Container(width: 96, height: 96, decoration: BoxDecoration(color: color.withValues(alpha: 0.10), shape: BoxShape.circle))),
            Transform.scale(scale: 0.75 + (t * 0.25), child: Container(width: 72, height: 72, decoration: BoxDecoration(color: color.withValues(alpha: 0.16), shape: BoxShape.circle))),
            ...List.generate(8, (i) {
              final angle = (i / 8) * math.pi * 2;
              final r = 38 + (t * 16);
              final s = (1 - (t * 0.35)).clamp(0.0, 1.0);
              return Transform.translate(
                offset: Offset(math.cos(angle) * r, math.sin(angle) * r),
                child: Opacity(opacity: (0.25 + (1 - t) * 0.55).clamp(0.0, 1.0), child: Transform.scale(scale: 0.7 + s * 0.5, child: Container(width: i.isEven ? 7 : 5, height: i.isEven ? 7 : 5, decoration: BoxDecoration(color: [color, const Color(0xFFE8613D), const Color(0xFFF2C94C), const Color(0xFF5B8DEF)][i % 4].withValues(alpha: 0.85), shape: i % 3 == 0 ? BoxShape.circle : BoxShape.rectangle, borderRadius: i % 3 == 0 ? null : BorderRadius.circular(2))))),
              );
            }),
            Transform.scale(
              scale: Curves.elasticOut.transform(t.clamp(0.0, 1.0)),
              child: Container(width: 58, height: 58, decoration: BoxDecoration(color: color, shape: BoxShape.circle, boxShadow: [BoxShadow(color: color.withValues(alpha: 0.28), blurRadius: 18, offset: const Offset(0, 8))]), child: Icon(icon, color: Colors.white, size: 30)),
            ),
          ]);
        },
      ),
    );
  }
}

void showCartAddedMotion(BuildContext context, String name) {
  final overlay = Overlay.of(context);
  late OverlayEntry entry;
  entry = OverlayEntry(builder: (_) => _CartAddedToast(name: name, onDone: () { entry.remove(); }));
  overlay.insert(entry);
}

class _CartAddedToast extends StatefulWidget {
  const _CartAddedToast({required this.name, required this.onDone});
  final String name;
  final VoidCallback onDone;
  @override
  State<_CartAddedToast> createState() => _CartAddedToastState();
}

class _CartAddedToastState extends State<_CartAddedToast> with SingleTickerProviderStateMixin {
  late final AnimationController c = AnimationController(vsync: this, duration: const Duration(milliseconds: 1600))..forward();
  @override
  void initState() {
    super.initState();
    c.addStatusListener((s) { if (s == AnimationStatus.completed) widget.onDone(); });
  }
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (reduceMotionOf(context)) {
      // Skip animation on reduced-motion devices.
      WidgetsBinding.instance.addPostFrameCallback((_) { if (mounted) widget.onDone(); });
    }
  }
  @override
  void dispose() { c.dispose(); super.dispose(); }
  @override
  Widget build(BuildContext context) {
    final inCurve = CurvedAnimation(parent: c, curve: const Interval(0.0, 0.18, curve: Curves.easeOutBack));
    final outCurve = CurvedAnimation(parent: c, curve: const Interval(0.72, 1.0, curve: Curves.easeInCubic));
    final slide = Tween(begin: const Offset(0, 0.5), end: Offset.zero).animate(inCurve);
    final fade = Tween(begin: 0.0, end: 1.0).animate(inCurve);
    final outFade = Tween(begin: 1.0, end: 0.0).animate(outCurve);
    final bottom = MediaQuery.of(context).padding.bottom + 92;
    return Positioned(
      left: 20, right: 20, bottom: bottom,
      child: AnimatedBuilder(
        animation: c,
        builder: (context, child) => Opacity(opacity: (fade.value * outFade.value).clamp(0.0, 1.0), child: FractionalTranslation(translation: slide.value, child: child)),
        child: Material(
          color: Colors.transparent,
          child: Center(
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
              decoration: BoxDecoration(color: const Color(0xFF1F2A22), borderRadius: BorderRadius.circular(18), boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: 0.18), blurRadius: 20, offset: const Offset(0, 8))]),
              child: Row(mainAxisSize: MainAxisSize.min, children: [
                TweenAnimationBuilder<double>(tween: Tween(begin: 0.6, end: 1.0), duration: const Duration(milliseconds: 420), curve: Curves.elasticOut, builder: (context, v, child) => Transform.scale(scale: v, child: child), child: Container(width: 30, height: 30, decoration: const BoxDecoration(color: Color(0xFF2E7D57), shape: BoxShape.circle), child: const Icon(Icons.shopping_bag_rounded, color: Colors.white, size: 16))),
                const SizedBox(width: 12),
                Flexible(child: Text(widget.name.isEmpty ? 'Added to cart' : '${widget.name} added', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700))),
                const SizedBox(width: 8),
                const Icon(Icons.check_circle_rounded, color: Color(0xFF7BE0A2), size: 18),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}


class AnimatedSuccessIcon extends StatefulWidget {
  const AnimatedSuccessIcon({super.key, this.size = 72, this.color = const Color(0xFF1F6A45), this.icon = Icons.check_rounded});
  final double size; final Color color; final IconData icon;
  @override State<AnimatedSuccessIcon> createState() => _AnimatedSuccessIconState();
}
class _AnimatedSuccessIconState extends State<AnimatedSuccessIcon> with SingleTickerProviderStateMixin {
  late final AnimationController c = AnimationController(vsync: this, duration: const Duration(milliseconds: 900))..forward();
  @override void dispose(){ c.dispose(); super.dispose(); }
  @override Widget build(BuildContext context){
    if (reduceMotionOf(context)) {
      return SizedBox(width: widget.size, height: widget.size, child: Center(child: Container(width: widget.size*0.72, height: widget.size*0.72, decoration: BoxDecoration(shape: BoxShape.circle, color: widget.color), child: Icon(widget.icon, color: Colors.white, size: widget.size*0.36))));
    }
    return SizedBox(width: widget.size, height: widget.size, child: AnimatedBuilder(animation: c, builder: (context,_){
      final t = Curves.easeOutCubic.transform(c.value);
      final pop = Curves.elasticOut.transform(c.value.clamp(0.0,1.0));
      return Stack(alignment: Alignment.center, children:[
        Transform.scale(scale: 0.5 + t*0.5, child: Container(width: widget.size, height: widget.size, decoration: BoxDecoration(shape: BoxShape.circle, color: widget.color.withValues(alpha: 0.10*(1-t*0.2))))),
        Transform.scale(scale: 0.2 + pop*0.8, child: Container(width: widget.size*0.72, height: widget.size*0.72, decoration: BoxDecoration(shape: BoxShape.circle, color: widget.color, boxShadow:[BoxShadow(color: widget.color.withValues(alpha: 0.25), blurRadius: 18, offset: const Offset(0,8))]), child: Icon(widget.icon, color: Colors.white, size: widget.size*0.36))),
        ...List.generate(6,(i){ final a=(i/6)*math.pi*2; final r=widget.size*(0.28+t*0.28); return Transform.translate(offset: Offset(math.cos(a)*r, math.sin(a)*r), child: Opacity(opacity: (1-t).clamp(0.0,1.0), child: Container(width:4,height:4, decoration: BoxDecoration(color: [widget.color,const Color(0xFFE8613D),const Color(0xFFF2C94C)][i%3], shape: BoxShape.circle)))); }),
      ]);
    }));
  }
}

class StatusPulse extends StatefulWidget {
  const StatusPulse({super.key, required this.color, required this.child, this.size = 72});
  final Color color;
  final Widget child;
  final double size;
  @override
  State<StatusPulse> createState() => _StatusPulseState();
}
class _StatusPulseState extends State<StatusPulse> with SingleTickerProviderStateMixin {
  late final AnimationController c = AnimationController(vsync: this, duration: const Duration(milliseconds: 1600))..repeat();
  @override
  void dispose() { c.dispose(); super.dispose(); }
  @override
  Widget build(BuildContext context) {
    if (reduceMotionOf(context)) {
      return SizedBox(width: widget.size, height: widget.size, child: Stack(alignment: Alignment.center, children: [
        Container(width: widget.size*0.84, height: widget.size*0.84, decoration: BoxDecoration(shape: BoxShape.circle, color: widget.color.withValues(alpha: 0.12))),
        widget.child,
      ]));
    }
    return SizedBox(width: widget.size, height: widget.size, child: AnimatedBuilder(animation: c, builder: (context, child){
      final t = c.value;
      return Stack(alignment: Alignment.center, children: [
        Container(width: widget.size*(0.78+t*0.22), height: widget.size*(0.78+t*0.22), decoration: BoxDecoration(shape: BoxShape.circle, color: widget.color.withValues(alpha: (0.16*(1-t)).clamp(0.0,1.0)))),
        Container(width: widget.size*0.72, height: widget.size*0.72, decoration: BoxDecoration(shape: BoxShape.circle, color: widget.color.withValues(alpha: 0.14))),
        child!,
      ]);
    }, child: widget.child));
  }
}


class Appear extends StatelessWidget {
  const Appear({super.key, required this.child, this.delay = 0, this.y = 14, this.duration = const Duration(milliseconds: 420)});
  final Widget child;
  final int delay;
  final double y;
  final Duration duration;
  @override
  Widget build(BuildContext context) {
    if (reduceMotionOf(context)) return child;
    return TweenAnimationBuilder<double>(
      tween: Tween(begin: 0, end: 1),
      duration: Duration(milliseconds: duration.inMilliseconds + delay),
      curve: Curves.easeOutCubic,
      builder: (context, value, child) {
        final t = delay == 0 ? value : ((value * (duration.inMilliseconds + delay) - delay) / duration.inMilliseconds).clamp(0.0, 1.0);
        final c = Curves.easeOutCubic.transform(t);
        return Opacity(opacity: c, child: Transform.translate(offset: Offset(0, (1 - c) * y), child: child));
      },
      child: child,
    );
  }
}

class ShimmerBox extends StatefulWidget {
  const ShimmerBox({super.key, this.height = 14, this.width, this.radius = 10});
  final double height; final double? width; final double radius;
  @override State<ShimmerBox> createState() => _ShimmerBoxState();
}
class _ShimmerBoxState extends State<ShimmerBox> with SingleTickerProviderStateMixin {
  late final AnimationController c = AnimationController(vsync: this, duration: const Duration(milliseconds: 1400))..repeat();
  @override void dispose(){ c.dispose(); super.dispose(); }
  @override Widget build(BuildContext context){
    final isDark = Theme.of(context).brightness == Brightness.dark;
    final base = isDark ? Colors.white.withValues(alpha: 0.06) : const Color(0xFFEAE7DE);
    final hi = isDark ? Colors.white.withValues(alpha: 0.12) : const Color(0xFFF6F4EE);
    return AnimatedBuilder(animation: c, builder: (context,_){
      return Container(width: widget.width, height: widget.height, decoration: BoxDecoration(borderRadius: BorderRadius.circular(widget.radius), gradient: LinearGradient(begin: Alignment(-1.0 + c.value*2, 0), end: Alignment(-0.2 + c.value*2, 0), colors: [base, hi, base], stops: const [0.0,0.5,1.0])));
    });
  }
}

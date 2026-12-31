import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

/// Fixed, solid-color status bar strip that sits above every screen's content
/// and headers from the very top of the screen down to `MediaQuery` padding top.
///
/// Content and slide-away headers keep their existing structure and animations:
/// they render behind/below this strip and pass underneath it when sliding out,
/// so nothing ever shows behind the camera cutout or status bar icons. Status
/// bar icon brightness is derived from (and always matches) the strip color.
class StatusBarStrip extends StatelessWidget {
  const StatusBarStrip({
    super.key,
    required this.child,
    this.color,
  });

  final Widget child;

  /// Optional explicit strip color. Defaults to the theme's app bar background
  /// (or `colorScheme.surface` when unset), keeping it theme-aware.
  final Color? color;

  static Color resolveColor(BuildContext context, {Color? color}) {
    if (color != null) return color;
    final theme = Theme.of(context);
    return theme.appBarTheme.backgroundColor ?? theme.colorScheme.surface;
  }

  /// Builds a [SystemUiOverlayStyle] whose status bar icons contrast with
  /// [stripColor] on both Android and iOS.
  static SystemUiOverlayStyle overlayStyleFor(Color stripColor) {
    final isLightStrip =
        ThemeData.estimateBrightnessForColor(stripColor) == Brightness.light;
    return SystemUiOverlayStyle(
      statusBarColor: stripColor,
      // Android: icon brightness (dark icons on light strip, light on dark).
      statusBarIconBrightness: isLightStrip ? Brightness.dark : Brightness.light,
      // iOS: background brightness (light background -> dark icons).
      statusBarBrightness: isLightStrip ? Brightness.light : Brightness.dark,
      systemStatusBarContrastEnforced: false,
    );
  }

  @override
  Widget build(BuildContext context) {
    final stripColor = resolveColor(context, color: color);
    final topInset = MediaQuery.paddingOf(context).top;
    return Stack(
      fit: StackFit.expand,
      children: [
        Positioned.fill(child: child),
        if (topInset > 0)
          Positioned(
            top: 0,
            left: 0,
            right: 0,
            height: topInset,
            child: AnnotatedRegion<SystemUiOverlayStyle>(
              value: overlayStyleFor(stripColor),
              child: IgnorePointer(
                child: ColoredBox(
                  key: const ValueKey('status-bar-strip-surface'),
                  color: stripColor,
                ),
              ),
            ),
          ),
      ],
    );
  }
}

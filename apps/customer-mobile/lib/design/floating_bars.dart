import 'dart:math' as math;
import 'dart:ui' show ImageFilter;

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';

import 'motion.dart';

class FloatingBarTokens {
  const FloatingBarTokens._();

  static const Color ink = Color(0xFF20261F);
  static const Color inkElevated = Color(0xFF1E2A24);
  static const Color inkBorder = Color(0xFF35463C);
  static const Color accent = Color(0xFFE8613D);
  static const Color paper = Color(0xFFF5F2E8);
  static const Color panel = Color(0xFFFFFDF7);
  static const Color line = Color(0xFFD9D5C7);
  static const Color muted = Color(0xFF6B7468);
  static const Color onDark = Color(0xFFEEF0E6);
  static const Color onDarkMuted = Color(0xFFE6EDE7);
  static const Color onLightMuted = Color(0xFF2F3A32);
  static const Color disabled = Color(0xFF8C948D);

  static const Duration motion = Duration(milliseconds: 280);
  static const Curve motionCurve = Curves.easeOutCubic;
}

class FloatingBarItem {
  const FloatingBarItem({
    required this.icon,
    required this.label,
    this.selectedIcon,
    this.badge,
    this.enabled = true,
  });

  final IconData icon;
  final IconData? selectedIcon;
  final String label;
  final String? badge;
  final bool enabled;
}

/// Drives slide-out / slide-in navigation bars from vertical scroll activity.
///
/// Designed to be shared by every main tab via a
/// `NotificationListener<ScrollNotification>`:
/// - Scrolling down accumulates movement and hides the bars once [hideThreshold]
///   consecutive downward pixels are crossed, so tiny wiggles never flicker.
/// - Scrolling back up by any amount (even a fraction of a pixel) shows them.
/// - At the very top of a feed (`pixels <= minScrollExtent + topTolerance`) the
///   bars are always shown.
/// - Horizontal scrollables and nested (`depth != 0`) notifications are ignored.
class FloatingBarsController extends ChangeNotifier {
  FloatingBarsController({
    this.hideThreshold = 14,
    this.topTolerance = 2,
  })  : assert(hideThreshold > 0),
        assert(topTolerance >= 0);

  /// Consecutive downward travel required to hide the bars.
  final double hideThreshold;

  /// Distance from the minimum scroll extent treated as "at the top".
  final double topTolerance;

  bool _visible = true;
  double _downwardAccumulated = 0;

  bool get visible => _visible;

  void show() {
    _downwardAccumulated = 0;
    if (!_visible) {
      _visible = true;
      notifyListeners();
    }
  }

  void hide() {
    _downwardAccumulated = 0;
    if (_visible) {
      _visible = false;
      notifyListeners();
    }
  }

  /// Handles a bubbled [ScrollNotification]. Always returns `false` so other
  /// listeners (infinite scroll, dividers, etc.) still receive it.
  bool handleScrollNotification(ScrollNotification notification) {
    if (notification.depth != 0) return false;
    final metrics = notification.metrics;
    if (metrics.axis != Axis.vertical) return false;

    if (notification is ScrollStartNotification ||
        notification is ScrollEndNotification) {
      _downwardAccumulated = 0;
      if (metrics.pixels <= metrics.minScrollExtent + topTolerance) {
        show();
      }
      return false;
    }

    if (notification is! ScrollUpdateNotification) return false;

    final pixels = metrics.pixels;
    final minExtent = metrics.minScrollExtent;
    if (pixels <= minExtent + topTolerance) {
      _downwardAccumulated = 0;
      show();
      return false;
    }

    final delta = notification.scrollDelta ?? 0;
    if (delta < 0) {
      // Even the smallest reversal back toward the top reveals the bars.
      show();
    } else if (delta > 0 && _visible) {
      _downwardAccumulated += delta;
      if (_downwardAccumulated >= hideThreshold &&
          pixels > minExtent + hideThreshold) {
        hide();
      }
    }
    return false;
  }
}

/// Shares a [FloatingBarsController] with descendant tabs and strips.
class FloatingBarsScope extends InheritedNotifier<FloatingBarsController> {
  const FloatingBarsScope({
    super.key,
    required FloatingBarsController controller,
    required super.child,
  }) : super(notifier: controller);

  static FloatingBarsController? maybeOf(BuildContext context) {
    return context
        .dependOnInheritedWidgetOfExactType<FloatingBarsScope>()
        ?.notifier;
  }
}

/// Builds [builder] with the shared bar visibility (defaults to visible).
class FloatingBarsVisibilityBuilder extends StatelessWidget {
  const FloatingBarsVisibilityBuilder({
    super.key,
    required this.builder,
    this.controller,
  });

  final FloatingBarsController? controller;
  final Widget Function(BuildContext context, bool visible) builder;

  @override
  Widget build(BuildContext context) {
    final resolved = controller ?? FloatingBarsScope.maybeOf(context);
    if (resolved == null) return builder(context, true);
    return ListenableBuilder(
      listenable: resolved,
      builder: (context, _) => builder(context, resolved.visible),
    );
  }
}

/// A secondary top strip (for example feed section icons or filter pills) that
/// slides out above the screen together with the main floating top bar, leaving
/// the feed edge-to-edge with no gap.
class FloatingSecondaryStrip extends StatelessWidget {
  const FloatingSecondaryStrip({
    super.key,
    required this.child,
    required this.height,
    this.topOffset,
    this.controller,
  });

  final Widget child;

  /// Exact laid-out height of [child].
  final double height;

  /// Defaults to `MediaQuery.paddingOf(context).top`.
  final double? topOffset;
  final FloatingBarsController? controller;

  @override
  Widget build(BuildContext context) {
    final top = topOffset ?? MediaQuery.paddingOf(context).top;
    final resolved = controller ?? FloatingBarsScope.maybeOf(context);
    if (resolved == null) {
      return Positioned(top: top, left: 0, right: 0, child: child);
    }
    return Positioned(
      top: top,
      left: 0,
      right: 0,
      child: ListenableBuilder(
        listenable: resolved,
        builder: (context, _) {
          final visible = resolved.visible;
          return IgnorePointer(
            ignoring: !visible,
            child: ExcludeSemantics(
              excluding: !visible,
              child: AnimatedSlide(
                offset: Offset(0, visible ? 0 : -(top + height) / height),
                duration: reduceMotionOf(context)
                    ? Duration.zero
                    : FloatingBarTokens.motion,
                curve: FloatingBarTokens.motionCurve,
                child: child,
              ),
            ),
          );
        },
      ),
    );
  }
}

/// A theme-aware frosted glass backdrop for floating bars and headers.
class FrostedGlass extends StatelessWidget {
  const FrostedGlass({
    super.key,
    required this.child,
    this.sigma = 18,
    this.opacity,
    this.borderRadius,
    this.color,
  });

  final Widget child;
  final double sigma;
  final double? opacity;
  final BorderRadius? borderRadius;

  /// Optional explicit surface color. Defaults to the theme's `surface`.
  final Color? color;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;
    final base = color ?? theme.colorScheme.surface;
    final tint = base.withValues(
      alpha: opacity ?? (isDark ? 0.74 : 0.80),
    );
    final radius = borderRadius;
    final content = BackdropFilter(
      filter: ImageFilter.blur(sigmaX: sigma, sigmaY: sigma),
      child: ColoredBox(color: tint, child: child),
    );
    if (radius != null) {
      return ClipRRect(borderRadius: radius, child: content);
    }
    return ClipRect(child: content);
  }
}

class FloatingNavigationBar extends StatelessWidget {
  const FloatingNavigationBar({
    super.key,
    required this.items,
    required this.selectedIndex,
    required this.onSelected,
    this.semanticsLabel = 'Primary navigation',
    this.minItemWidth = 72,
    this.frosted = true,
  });

  final List<FloatingBarItem> items;
  final int selectedIndex;
  final ValueChanged<int> onSelected;
  final String semanticsLabel;
  final double minItemWidth;

  /// When true (default) the bar uses translucent theme surface + blur so feed
  /// content shows behind it in both light and dark mode.
  final bool frosted;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final isDark = theme.brightness == Brightness.dark;
    return Semantics(
      container: true,
      label: semanticsLabel,
      child: _ScrollablePillBar(
        items: items,
        selectedIndex: selectedIndex,
        onSelected: onSelected,
        height: 68,
        minItemWidth: minItemWidth,
        style: _PillBarStyle(
          background: frosted
              ? scheme.surface.withValues(alpha: isDark ? 0.72 : 0.78)
              : (isDark ? const Color(0xFF1B2420) : Colors.white),
          borderColor: frosted
              ? scheme.outlineVariant.withValues(alpha: isDark ? 0.4 : 0.5)
              : (isDark
                  ? const Color(0xFF2C3832)
                  : const Color(0xFFEAE8E1)),
          shadowColor: isDark
              ? const Color(0x44000000)
              : const Color(0x1A1F2A1F),
          selectedBackground: scheme.primary.withValues(
            alpha: isDark ? 0.22 : 0.10,
          ),
          selectedForeground: scheme.primary,
          unselectedForeground: scheme.onSurfaceVariant.withValues(alpha: 0.88),
          disabledForeground: theme.disabledColor,
          hoverOverlay: scheme.primary.withValues(alpha: 0.06),
          badgeBackground: scheme.primary.withValues(alpha: 0.12),
          accent: scheme.primary,
          iconSize: 24,
          labelSize: 11,
          dense: false,
          innerPadding: 4,
          floating: false,
          frosted: frosted,
        ),
      ),
    );
  }
}

class FloatingCategoryBar extends StatelessWidget {
  const FloatingCategoryBar({
    super.key,
    required this.items,
    required this.selectedIndex,
    required this.onSelected,
    this.dark = false,
    this.semanticsLabel = 'Categories and filters',
    this.minItemWidth = 74,
    this.frosted = false,
  });

  final List<FloatingBarItem> items;
  final int selectedIndex;
  final ValueChanged<int> onSelected;
  final bool dark;
  final String semanticsLabel;
  final double minItemWidth;
  final bool frosted;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final isDark = theme.brightness == Brightness.dark;
    return Semantics(
      container: true,
      label: semanticsLabel,
      child: _ScrollablePillBar(
        items: items,
        selectedIndex: selectedIndex,
        onSelected: onSelected,
        height: 54,
        minItemWidth: minItemWidth,
        style: dark
            ? const _PillBarStyle(
                background: FloatingBarTokens.inkElevated,
                borderColor: FloatingBarTokens.inkBorder,
                shadowColor: Color(0x33000000),
                selectedBackground: Color(0x33E8613D),
                selectedForeground: Colors.white,
                unselectedForeground: FloatingBarTokens.onDarkMuted,
                disabledForeground: FloatingBarTokens.disabled,
                hoverOverlay: Color(0x1FFFFFFF),
                badgeBackground: Color(0x33FFFFFF),
                accent: FloatingBarTokens.accent,
                iconSize: 17,
                labelSize: 11.5,
                dense: true,
                innerPadding: 5,
                floating: false,
              )
            : _PillBarStyle(
                background: frosted
                    ? scheme.surface.withValues(alpha: isDark ? 0.72 : 0.78)
                    : (isDark ? const Color(0xFF1B2420) : Colors.white),
                borderColor: frosted
                    ? scheme.outlineVariant.withValues(
                        alpha: isDark ? 0.4 : 0.5,
                      )
                    : (isDark
                        ? const Color(0xFF2C3832)
                        : const Color(0xFFEAE8E1)),
                shadowColor: isDark
                    ? const Color(0x33000000)
                    : const Color(0x141F2A1F),
                selectedBackground: scheme.secondaryContainer.withValues(
                  alpha: 0.85,
                ),
                selectedForeground: scheme.onSecondaryContainer,
                unselectedForeground: scheme.onSurfaceVariant,
                disabledForeground: theme.disabledColor,
                hoverOverlay: scheme.primary.withValues(alpha: 0.06),
                badgeBackground: scheme.secondaryContainer,
                accent: scheme.primary,
                iconSize: 17,
                labelSize: 11.5,
                dense: true,
                innerPadding: 4,
                floating: frosted,
                frosted: frosted,
              ),
      ),
    );
  }
}

class FloatingBarDock extends StatelessWidget {
  const FloatingBarDock({
    super.key,
    required this.primary,
    this.contextual,
    this.horizontalPadding = 0,
    this.bottomPadding = 0,
  });

  final Widget primary;
  final Widget? contextual;
  final double horizontalPadding;
  final double bottomPadding;

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.viewPaddingOf(context).bottom;
    return Padding(
      padding: EdgeInsets.fromLTRB(
        horizontalPadding,
        0,
        horizontalPadding,
        bottomInset > 0 ? 6 : bottomPadding,
      ),
      child: SafeArea(
        top: false,
        minimum: EdgeInsets.only(bottom: bottomInset > 0 ? 4 : 0),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (contextual != null) ...[
              contextual!,
              const SizedBox(height: 10),
            ],
            primary,
          ],
        ),
      ),
    );
  }
}

class _PillBarStyle {
  const _PillBarStyle({
    required this.background,
    required this.borderColor,
    required this.shadowColor,
    required this.selectedBackground,
    required this.selectedForeground,
    required this.unselectedForeground,
    required this.disabledForeground,
    required this.hoverOverlay,
    required this.badgeBackground,
    required this.accent,
    required this.iconSize,
    required this.labelSize,
    required this.dense,
    required this.innerPadding,
    required this.floating,
    this.frosted = false,
  });

  final Color background;
  final Color borderColor;
  final Color shadowColor;
  final Color selectedBackground;
  final Color selectedForeground;
  final Color unselectedForeground;
  final Color disabledForeground;
  final Color hoverOverlay;
  final Color badgeBackground;
  final Color accent;
  final double iconSize;
  final double labelSize;
  final bool dense;
  final double innerPadding;
  final bool floating;
  final bool frosted;
}

class _ScrollablePillBar extends StatefulWidget {
  const _ScrollablePillBar({
    required this.items,
    required this.selectedIndex,
    required this.onSelected,
    required this.height,
    required this.minItemWidth,
    required this.style,
  });

  final List<FloatingBarItem> items;
  final int selectedIndex;
  final ValueChanged<int> onSelected;
  final double height;
  final double minItemWidth;
  final _PillBarStyle style;

  @override
  State<_ScrollablePillBar> createState() => _ScrollablePillBarState();
}

class _ScrollablePillBarState extends State<_ScrollablePillBar> {
  final ScrollController _controller = ScrollController();
  List<double> _widths = const [];
  double _viewportWidth = 0;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _revealSelected());
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  void didUpdateWidget(covariant _ScrollablePillBar oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.selectedIndex != widget.selectedIndex ||
        oldWidget.items.length != widget.items.length) {
      WidgetsBinding.instance.addPostFrameCallback((_) => _revealSelected());
    }
  }

  void _revealSelected() {
    if (!_controller.hasClients || _widths.isEmpty || _viewportWidth <= 0) {
      return;
    }
    final index = widget.selectedIndex.clamp(0, _widths.length - 1);
    final max = _controller.position.maxScrollExtent;
    if (max <= 0) return;
    var leading = 0.0;
    for (var i = 0; i < index; i++) {
      leading += _widths[i];
    }
    final target = (leading + _widths[index] / 2 - _viewportWidth / 2).clamp(
      0.0,
      max,
    );
    _controller.animateTo(
      target,
      duration: FloatingBarTokens.motion,
      curve: FloatingBarTokens.motionCurve,
    );
  }

  void _handlePointerSignal(PointerSignalEvent event) {
    if (event is! PointerScrollEvent || !_controller.hasClients) return;
    final delta = event.scrollDelta.dy != 0
        ? event.scrollDelta.dy
        : event.scrollDelta.dx;
    if (delta == 0) return;
    final next = (_controller.offset + delta).clamp(
      0.0,
      _controller.position.maxScrollExtent,
    );
    _controller.jumpTo(next);
  }

  double _measureItem(
    BuildContext context,
    int index, {
    required double minimumWidth,
  }) {
    final item = widget.items[index];
    final style = widget.style;
    final scaler = MediaQuery.textScalerOf(context);
    final label = TextPainter(
      text: TextSpan(
        text: item.label,
        style: TextStyle(
          fontSize: style.labelSize,
          fontWeight: FontWeight.w700,
          letterSpacing: 0,
        ),
      ),
      maxLines: 1,
      textDirection: TextDirection.ltr,
      textScaler: scaler,
    )..layout();
    var badgeWidth = 0.0;
    if (item.badge != null && item.badge!.isNotEmpty) {
      final badge = TextPainter(
        text: TextSpan(
          text: item.badge!,
          style: const TextStyle(fontSize: 9, fontWeight: FontWeight.w800),
        ),
        maxLines: 1,
        textDirection: TextDirection.ltr,
        textScaler: scaler,
      )..layout();
      badgeWidth = badge.width + 14;
    }
    final itemPadding = (style.dense ? 10.0 : 8.0) * 2;
    final contentWidth = style.dense
        ? style.iconSize + 5 + label.width + badgeWidth + itemPadding
        : math.max(style.iconSize + badgeWidth, label.width) + itemPadding;
    return math.max(minimumWidth, contentWidth + 4);
  }

  @override
  Widget build(BuildContext context) {
    final style = widget.style;
    if (widget.items.isEmpty) return const SizedBox.shrink();
    return LayoutBuilder(
      builder: (context, constraints) {
        _viewportWidth = constraints.maxWidth;
        final maxBarWidth = style.floating
            ? math.min(constraints.maxWidth, 560.0)
            : constraints.maxWidth;
        final minimumWidth = math.max(
          widget.minItemWidth,
          (maxBarWidth - style.innerPadding * 2) / widget.items.length,
        );
        _widths = [
          for (var i = 0; i < widget.items.length; i++)
            _measureItem(context, i, minimumWidth: minimumWidth),
        ];
        final selected = widget.selectedIndex.clamp(0, widget.items.length - 1);
        var selectedLeft = style.innerPadding;
        for (var i = 0; i < selected; i++) {
          selectedLeft += _widths[i];
        }
        final selectedWidth = _widths[selected];
        final radius = BorderRadius.circular(widget.height / 2);
        Widget content = Listener(
          onPointerSignal: _handlePointerSignal,
          child: SingleChildScrollView(
            controller: _controller,
            scrollDirection: Axis.horizontal,
            physics: const BouncingScrollPhysics(
              parent: AlwaysScrollableScrollPhysics(),
            ),
            padding: EdgeInsets.all(style.innerPadding),
            child: Stack(
              children: [
                AnimatedPositioned(
                  duration: const Duration(milliseconds: 320),
                  curve: Curves.easeOutCubic,
                  left: selectedLeft + 2,
                  top: 0,
                  bottom: 0,
                  width: math.max(0, selectedWidth - 4),
                  child: AnimatedContainer(
                    duration: FloatingBarTokens.motion,
                    curve: FloatingBarTokens.motionCurve,
                    decoration: BoxDecoration(
                      color: style.selectedBackground,
                      borderRadius: BorderRadius.circular(
                        (widget.height - style.innerPadding * 2) / 2,
                      ),
                    ),
                  ),
                ),
                Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    for (var index = 0; index < widget.items.length; index++)
                      SizedBox(
                        width: _widths[index],
                        height: widget.height - style.innerPadding * 2,
                        child: _buildItem(index),
                      ),
                  ],
                ),
              ],
            ),
          ),
        );
        if (style.frosted) {
          content = BackdropFilter(
            filter: ImageFilter.blur(sigmaX: 16, sigmaY: 16),
            child: ColoredBox(color: style.background, child: content),
          );
        }
        final bar = Container(
          height: widget.height,
          constraints: BoxConstraints(maxWidth: maxBarWidth),
          decoration: BoxDecoration(
            color: style.frosted ? Colors.transparent : style.background,
            borderRadius: radius,
            border: style.frosted || style.borderColor == Colors.transparent
                ? null
                : Border.all(color: style.borderColor, width: 1),
            boxShadow: style.floating || style.frosted
                ? [
                    BoxShadow(
                      color: style.shadowColor,
                      blurRadius: 24,
                      offset: const Offset(0, 10),
                    ),
                    BoxShadow(
                      color: style.shadowColor.withValues(alpha: 0.35),
                      blurRadius: 6,
                      offset: const Offset(0, 2),
                    ),
                  ]
                : const [],
          ),
          foregroundDecoration: style.frosted &&
                  style.borderColor != Colors.transparent
              ? BoxDecoration(
                  borderRadius: radius,
                  border: Border.all(color: style.borderColor, width: 1),
                )
              : null,
          clipBehavior: Clip.antiAlias,
          child: content,
        );
        return Align(alignment: Alignment.center, child: bar);
      },
    );
  }

  Widget _buildItem(int index) {
    final item = widget.items[index];
    final style = widget.style;
    final selected = index == widget.selectedIndex;
    final foreground = !item.enabled
        ? style.disabledForeground
        : selected
        ? style.selectedForeground
        : style.unselectedForeground;
    final radius = BorderRadius.circular(
      (widget.height - style.innerPadding * 2) / 2,
    );
    return Semantics(
      button: true,
      selected: selected,
      enabled: item.enabled,
      label: item.badge == null ? item.label : '${item.label}, ${item.badge}',
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 2),
        child: Material(
          color: Colors.transparent,
          child: InkWell(
            onTap: item.enabled ? () => widget.onSelected(index) : null,
            borderRadius: radius,
            hoverColor: style.hoverOverlay,
            focusColor: style.hoverOverlay,
            splashColor: style.hoverOverlay,
            highlightColor: style.hoverOverlay,
            child: Padding(
              padding: EdgeInsets.symmetric(
                horizontal: style.dense ? 8 : 6,
                vertical: 4,
              ),
              child: style.dense
                  ? _denseContent(item, selected, foreground, style)
                  : _stackedContent(item, selected, foreground, style),
            ),
          ),
        ),
      ),
    );
  }

  Widget _denseContent(
    FloatingBarItem item,
    bool selected,
    Color foreground,
    _PillBarStyle style,
  ) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.center,
      children: [
        _icon(item, selected, foreground, style),
        const SizedBox(width: 5),
        Flexible(child: _label(item, selected, foreground, style)),
        if (item.badge != null && item.badge!.isNotEmpty) ...[
          const SizedBox(width: 4),
          _badge(item.badge!, selected, style),
        ],
      ],
    );
  }

  Widget _stackedContent(
    FloatingBarItem item,
    bool selected,
    Color foreground,
    _PillBarStyle style,
  ) {
    return Column(
      mainAxisAlignment: MainAxisAlignment.center,
      mainAxisSize: MainAxisSize.min,
      children: [
        Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            _icon(item, selected, foreground, style),
            if (item.badge != null && item.badge!.isNotEmpty) ...[
              const SizedBox(width: 4),
              _badge(item.badge!, selected, style),
            ],
          ],
        ),
        const SizedBox(height: 3),
        _label(item, selected, foreground, style),
      ],
    );
  }

  Widget _icon(
    FloatingBarItem item,
    bool selected,
    Color foreground,
    _PillBarStyle style,
  ) {
    return AnimatedScale(
      duration: FloatingBarTokens.motion,
      curve: FloatingBarTokens.motionCurve,
      scale: selected ? 1.0 : 0.92,
      child: AnimatedSwitcher(
        duration: const Duration(milliseconds: 220),
        switchInCurve: Curves.easeOut,
        switchOutCurve: Curves.easeOut,
        transitionBuilder: (child, animation) => FadeTransition(
          opacity: animation,
          child: ScaleTransition(
            scale: Tween<double>(begin: 0.86, end: 1.0).animate(animation),
            child: child,
          ),
        ),
        child: Icon(
          selected ? (item.selectedIcon ?? item.icon) : item.icon,
          key: ValueKey<bool>(selected),
          size: style.iconSize,
          color: foreground,
        ),
      ),
    );
  }

  Widget _label(
    FloatingBarItem item,
    bool selected,
    Color foreground,
    _PillBarStyle style,
  ) {
    return AnimatedDefaultTextStyle(
      duration: FloatingBarTokens.motion,
      curve: FloatingBarTokens.motionCurve,
      style: TextStyle(
        fontSize: style.labelSize,
        fontWeight: selected ? FontWeight.w800 : FontWeight.w600,
        color: foreground,
        letterSpacing: 0,
        height: 1.1,
      ),
      child: Text(
        item.label,
        maxLines: 1,
        softWrap: false,
        overflow: TextOverflow.ellipsis,
      ),
    );
  }

  Widget _badge(String value, bool selected, _PillBarStyle style) {
    return AnimatedContainer(
      duration: FloatingBarTokens.motion,
      curve: FloatingBarTokens.motionCurve,
      padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
      decoration: BoxDecoration(
        color: selected
            ? style.selectedForeground.withValues(alpha: 0.14)
            : style.badgeBackground,
        borderRadius: BorderRadius.circular(8),
      ),
      child: AnimatedSwitcher(
        duration: const Duration(milliseconds: 180),
        transitionBuilder: (child, animation) => FadeTransition(
          opacity: animation,
          child: ScaleTransition(scale: Tween<double>(begin: 0.82, end: 1).animate(animation), child: child),
        ),
        child: Text(
          value,
          key: ValueKey(value),
          style: TextStyle(
            fontSize: 9,
            height: 1.2,
            fontWeight: FontWeight.w800,
            color: selected ? style.selectedForeground : style.accent,
          ),
        ),
      ),
    );
  }
}

import 'package:customer_mobile/design/floating_bars.dart';
import 'package:customer_mobile/design/status_bar_strip.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void _setPhoneViewport(WidgetTester tester, {double topInset = 24}) {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(360, 800);
  tester.view.padding = FakeViewPadding(top: topInset, bottom: 34);
  tester.view.viewPadding = FakeViewPadding(top: topInset, bottom: 34);
  addTearDown(() {
    tester.view.resetPhysicalSize();
    tester.view.resetDevicePixelRatio();
    tester.view.resetPadding();
    tester.view.resetViewPadding();
  });
}

Finder _stripSurfaceFinder() =>
    find.byKey(const ValueKey('status-bar-strip-surface'));

AnnotatedRegion<SystemUiOverlayStyle> _stripRegion(WidgetTester tester) {
  return tester.widget<AnnotatedRegion<SystemUiOverlayStyle>>(
    find.ancestor(
      of: _stripSurfaceFinder(),
      matching: find.byType(AnnotatedRegion<SystemUiOverlayStyle>),
    ),
  );
}

void main() {
  group('StatusBarStrip.overlayStyleFor', () {
    test('uses dark icons and light background brightness on light strip', () {
      const strip = Color(0xFFF6F6F2);
      final style = StatusBarStrip.overlayStyleFor(strip);
      expect(style.statusBarColor, strip);
      expect(style.statusBarIconBrightness, Brightness.dark);
      expect(style.statusBarBrightness, Brightness.light);
      expect(style.systemStatusBarContrastEnforced, isFalse);
    });

    test('uses light icons and dark background brightness on dark strip', () {
      const strip = Color(0xFF141A16);
      final style = StatusBarStrip.overlayStyleFor(strip);
      expect(style.statusBarColor, strip);
      expect(style.statusBarIconBrightness, Brightness.light);
      expect(style.statusBarBrightness, Brightness.dark);
      expect(style.systemStatusBarContrastEnforced, isFalse);
    });
  });

  group('StatusBarStrip widget', () {
    testWidgets('covers exactly top to MediaQuery padding top with solid color',
        (tester) async {
      _setPhoneViewport(tester, topInset: 28);
      const customColor = Color(0xFFE8613D); // dark accent -> light icons

      await tester.pumpWidget(
        MaterialApp(
          home: StatusBarStrip(
            color: customColor,
            child: Container(color: Colors.blue),
          ),
        ),
      );

      expect(tester.getRect(_stripSurfaceFinder()), const Rect.fromLTWH(0, 0, 360, 28));
      final box = tester.widget<ColoredBox>(_stripSurfaceFinder());
      expect(box.color, customColor);

      final region = _stripRegion(tester);
      expect(region.value.statusBarColor, customColor);
      expect(region.value.statusBarIconBrightness, Brightness.light);
      expect(region.value.statusBarBrightness, Brightness.dark);
    });

    testWidgets('theme-aware color matches icon brightness in light and dark',
        (tester) async {
      _setPhoneViewport(tester, topInset: 24);

      Widget buildApp(ThemeData theme) {
        return MaterialApp(
          theme: theme,
          home: StatusBarStrip(
            child: Scaffold(
              appBar: AppBar(title: const Text('Screen')),
              body: const SizedBox.expand(),
            ),
          ),
        );
      }

      final lightTheme = ThemeData(
        useMaterial3: true,
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFFE8613D),
          surface: const Color(0xFFF6F6F2),
        ),
        scaffoldBackgroundColor: const Color(0xFFF6F6F2),
        appBarTheme: const AppBarTheme(backgroundColor: Color(0xFFF6F6F2)),
      );
      await tester.pumpWidget(buildApp(lightTheme));
      final lightBox = tester.widget<ColoredBox>(_stripSurfaceFinder());
      expect(lightBox.color, const Color(0xFFF6F6F2));
      expect(_stripRegion(tester).value.statusBarIconBrightness, Brightness.dark);

      final darkTheme = ThemeData(
        useMaterial3: true,
        brightness: Brightness.dark,
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFFE8613D),
          brightness: Brightness.dark,
          surface: const Color(0xFF141A16),
        ),
      );
      await tester.pumpWidget(buildApp(darkTheme));
      await tester.pumpAndSettle();
      final darkBox = tester.widget<ColoredBox>(_stripSurfaceFinder());
      expect(darkBox.color, const Color(0xFF141A16));
      expect(_stripRegion(tester).value.statusBarIconBrightness, Brightness.light);
      expect(tester.getRect(_stripSurfaceFinder()),
          const Rect.fromLTWH(0, 0, 360, 24));
    });

    testWidgets('stays fixed while floating headers hide and show below it',
        (tester) async {
      _setPhoneViewport(tester, topInset: 24);
      final controller = FloatingBarsController();
      addTearDown(controller.dispose);
      var headerTaps = 0;

      await tester.pumpWidget(
        MaterialApp(
          theme: ThemeData(
            useMaterial3: true,
            colorScheme: ColorScheme.fromSeed(
              seedColor: const Color(0xFFE8613D),
              surface: const Color(0xFFF6F6F2),
            ),
            appBarTheme: const AppBarTheme(
              backgroundColor: Color(0xFFF6F6F2),
            ),
          ),
          home: StatusBarStrip(
            child: FloatingBarsScope(
              controller: controller,
              child: Scaffold(
                extendBody: true,
                extendBodyBehindAppBar: true,
                body: Stack(
                  fit: StackFit.expand,
                  children: [
                    ListView.builder(
                      itemCount: 30,
                      itemBuilder: (_, i) => SizedBox(
                        height: 60,
                        child: Text('Row $i'),
                      ),
                    ),
                    FloatingSecondaryStrip(
                      height: 56,
                      child: SizedBox(
                        height: 56,
                        child: Material(
                          color: Colors.transparent,
                          child: InkWell(
                            key: const ValueKey('secondary-header'),
                            onTap: () => headerTaps++,
                            child: const ColoredBox(color: Colors.white),
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ),
      );

      final headerFinder = find.byKey(const ValueKey('secondary-header'));
      expect(tester.getRect(_stripSurfaceFinder()),
          const Rect.fromLTWH(0, 0, 360, 24));
      expect(tester.getTopLeft(headerFinder).dy, 24);
      await tester.tap(headerFinder);
      expect(headerTaps, 1);

      controller.hide();
      await tester.pumpAndSettle();
      expect(controller.visible, isFalse);
      expect(tester.getBottomLeft(headerFinder).dy, lessThanOrEqualTo(0));
      // Strip never moves or changes while header hides underneath it.
      expect(tester.getRect(_stripSurfaceFinder()),
          const Rect.fromLTWH(0, 0, 360, 24));
      expect(tester.widget<ColoredBox>(_stripSurfaceFinder()).color,
          const Color(0xFFF6F6F2));
      expect(_stripRegion(tester).value.statusBarIconBrightness, Brightness.dark);
      // Hidden header no longer receives taps in the strip region or below it.
      await tester.tapAt(const Offset(180, 12));
      expect(headerTaps, 1);

      controller.show();
      await tester.pumpAndSettle();
      expect(controller.visible, isTrue);
      expect(tester.getTopLeft(headerFinder).dy, 24);
      await tester.tap(headerFinder);
      expect(headerTaps, 2);
    });

    testWidgets('one shared strip stays above every pushed screen',
        (tester) async {
      _setPhoneViewport(tester, topInset: 24);
      final navigatorKey = GlobalKey<NavigatorState>();

      await tester.pumpWidget(
        MaterialApp(
          navigatorKey: navigatorKey,
          builder: (context, child) =>
              StatusBarStrip(child: child ?? const SizedBox.shrink()),
          home: Scaffold(
            appBar: AppBar(title: const Text('First')),
            body: const SizedBox.shrink(),
          ),
        ),
      );
      expect(_stripSurfaceFinder(), findsOneWidget);

      navigatorKey.currentState!.push(
        MaterialPageRoute<void>(
          builder: (_) => Scaffold(
            appBar: AppBar(title: const Text('Second')),
            body: ListView(
              children: [
                Container(height: 300, color: Colors.red),
                Container(height: 300, color: Colors.green),
              ],
            ),
          ),
        ),
      );
      await tester.pumpAndSettle();

      // Still a single fixed strip from y=0 to padding.top, never duplicated
      // per screen and still above the pushed route's AppBar.
      expect(_stripSurfaceFinder(), findsOneWidget);
      expect(tester.getRect(_stripSurfaceFinder()),
          const Rect.fromLTWH(0, 0, 360, 24));
      final stack = tester.widget<Stack>(
        find
            .ancestor(
              of: _stripSurfaceFinder(),
              matching: find.byType(Stack),
            )
            .first,
      );
      expect(stack.children.length, 2);
      expect(stack.children.last, isA<Positioned>());
    });
  });
}

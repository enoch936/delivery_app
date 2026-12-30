import 'dart:io';

import 'package:customer_mobile/app_localizations.dart';
import 'package:customer_mobile/app_storage.dart';
import 'package:customer_mobile/design/floating_bars.dart';
import 'package:customer_mobile/main.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:visibility_detector/visibility_detector.dart';

class _FakeHomeClient extends ApiClient {
  _FakeHomeClient(super.storage);

  @override
  Future<dynamic> get(String path) async {
    if (path.startsWith('/v1/social/feed')) {
      return {
        'items': List<Map<String, dynamic>>.generate(
          12,
          (i) => {
            'id': 'post-$i',
            'authorName': 'Merchant $i',
            'authorType': 'merchant',
            'authorHandle': 'merchant$i',
            'createdAt': '2026-12-20T10:00:00.000Z',
            'body':
                'Post $i body text that is long enough to make the feed scrollable in tests. '
                'More content keeps the card tall and stable.',
            'likeCount': i,
            'viewerLiked': false,
            'commentCount': 0,
            'shareCount': 0,
            'repostCount': 0,
            'media': const <Map<String, dynamic>>[],
          },
        ),
        'nextCursor': null,
      };
    }
    if (path.startsWith('/v1/social/communities')) {
      return {'items': <dynamic>[], 'hasMore': false};
    }
    if (path == '/v1/social/profile/me' || path == '/v1/social/actors/me') {
      return <String, dynamic>{
        'id': 'u1',
        'displayName': 'Test User',
        'followersCount': 1,
        'followingCount': 2,
      };
    }
    if (path.startsWith('/v1/social/inbox') ||
        path.startsWith('/v1/social/requests') ||
        path.startsWith('/v1/social/discover')) {
      return {'items': <dynamic>[]};
    }
    if (path.startsWith('/v1/discovery/home')) {
      return <String, dynamic>{
        'categories': <dynamic>[],
        'featured': <dynamic>[],
        'recommendations': <dynamic>[],
        'popularProducts': <dynamic>[],
        'recentlyOrdered': <dynamic>[],
        'recentlyOrderedProducts': <dynamic>[],
        'banners': <dynamic>[],
        'offers': <dynamic>[],
        'stats': {'merchantCount': 0, 'openNowCount': 0},
      };
    }
    if (path.startsWith('/v1/merchants') ||
        path.startsWith('/v1/catalog-categories') ||
        path.startsWith('/v1/discovery/products') ||
        path.startsWith('/v1/search')) {
      return {
        'items': <dynamic>[],
        'total': 0,
        'merchants': <dynamic>[],
        'products': <dynamic>[],
        'services': <dynamic>[],
        'suggestions': <dynamic>[],
        'query': '',
      };
    }
    if (path.startsWith('/v1/orders')) {
      return {
        'items': <dynamic>[],
        'counts': {
          'active': 0,
          'past': 0,
          'cancelled': 0,
          'failed': 0,
          'all': 0,
        },
      };
    }
    if (path.startsWith('/v1/addresses')) return {'items': <dynamic>[]};
    if (path.startsWith('/v1/payments/parcels/methods')) {
      return {'items': <dynamic>[]};
    }
    if (path.startsWith('/v1/users/me')) {
      return <String, dynamic>{
        'id': 'u1',
        'displayName': 'Test User',
        'email': 'test@example.com',
        'emailVerified': true,
      };
    }
    if (path.startsWith('/v1/favorites/products')) {
      return {'items': <dynamic>[]};
    }
    if (path.startsWith('/v1/favorites') || path.startsWith('/v1/bookings')) {
      return <dynamic>[];
    }
    if (path.startsWith('/v1/notifications')) return {'items': <dynamic>[]};
    return <String, dynamic>{};
  }

  @override
  Future<dynamic> getWithOptions(
    String path, {
    Duration? timeout,
    int? maxAttempts,
    bool cacheResponse = true,
    bool conditional = true,
  }) {
    return get(path);
  }

  @override
  Future<dynamic> post(
    String path, [
    Object? body,
    Map<String, String>? headers,
  ]) async {
    return <String, dynamic>{};
  }
}

Future<_FakeHomeClient> _makeClient() async {
  SharedPreferences.setMockInitialValues(<String, Object>{});
  final storage = AppStorage(
    await SharedPreferences.getInstance(),
    const FlutterSecureStorage(),
  );
  final client = _FakeHomeClient(storage);
  client.session = Session(
    accessToken: '',
    refreshToken: '',
    user: <String, dynamic>{
      'id': 'u1',
      'displayName': 'Test User',
      'avatarUrl': null,
    },
  );
  client.connectionState.value = ConnectionStateLabel.connected;
  return client;
}

void _setupTestEnvironment() {
  TestWidgetsFlutterBinding.ensureInitialized();
  VisibilityDetectorController.instance.updateInterval = Duration.zero;
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  messenger.setMockMethodCallHandler(
    const MethodChannel('plugins.flutter.io/path_provider'),
    (call) async => Directory.systemTemp.createTempSync('floating_bars_').path,
  );
}

Widget _app({
  required ApiClient client,
  ThemeMode mode = ThemeMode.light,
  bool disableAnimations = false,
}) {
  ThemeData theme(Brightness brightness) {
    final scheme = ColorScheme.fromSeed(
      seedColor: const Color(0xFFE8613D),
      brightness: brightness,
      surface: brightness == Brightness.dark
          ? const Color(0xFF141A16)
          : const Color(0xFFF6F6F2),
    );
    return ThemeData(useMaterial3: true, colorScheme: scheme);
  }

  return MaterialApp(
    locale: const Locale('en'),
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    theme: theme(Brightness.light),
    darkTheme: theme(Brightness.dark),
    themeMode: mode,
    builder: (context, child) {
      final media = MediaQuery.of(context);
      return MediaQuery(
        data: media.copyWith(disableAnimations: disableAnimations),
        child: child!,
      );
    },
    home: CustomerHome(
      client: client,
      onSignedOut: () {},
      onLocaleChanged: (_) {},
      themeMode: mode,
      onThemeModeChanged: (_) {},
    ),
  );
}

void _setPhoneViewport(WidgetTester tester) {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(360, 800);
  tester.view.padding = const FakeViewPadding(top: 24, bottom: 34);
  tester.view.viewPadding = const FakeViewPadding(top: 24, bottom: 34);
  addTearDown(() {
    tester.view.resetPhysicalSize();
    tester.view.resetDevicePixelRatio();
    tester.view.resetPadding();
    tester.view.resetViewPadding();
  });
}

Future<void> _drainHome(WidgetTester tester) async {
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 120));
  await tester.pump(const Duration(milliseconds: 120));
}

Finder _topSlideFinder() => find.ancestor(
      of: find.byType(AppBar),
      matching: find.byType(AnimatedSlide),
    );

Finder _bottomSlideFinder() => find.ancestor(
      of: find.byType(FloatingBarDock),
      matching: find.byType(AnimatedSlide),
    );

void main() {
  _setupTestEnvironment();

  group('FloatingBarsController', () {
    testWidgets('hides on sustained downward scroll and shows on tiny upward scroll',
        (tester) async {
      late BuildContext ctx;
      await tester.pumpWidget(
        MaterialApp(home: Builder(builder: (context) {
          ctx = context;
          return const SizedBox();
        })),
      );

      final controller = FloatingBarsController();
      ScrollUpdateNotification update(double pixels, double delta,
          {int depth = 0, Axis axis = Axis.vertical}) {
        return ScrollUpdateNotification(
          metrics: FixedScrollMetrics(
            minScrollExtent: 0,
            maxScrollExtent: 1000,
            pixels: pixels,
            viewportDimension: 800,
            axisDirection:
                axis == Axis.vertical ? AxisDirection.down : AxisDirection.right,
            devicePixelRatio: 1,
          ),
          context: ctx,
          scrollDelta: delta,
          depth: depth,
        );
      }

      expect(controller.visible, isTrue);
      controller.handleScrollNotification(update(8, 8));
      expect(controller.visible, isTrue, reason: 'small wiggle should not hide');
      controller.handleScrollNotification(update(20, 12));
      expect(controller.visible, isFalse, reason: 'crossed hide threshold');

      controller.handleScrollNotification(update(19.5, -0.5));
      expect(controller.visible, isTrue, reason: 'tiny upward scroll reveals');
    });

    testWidgets('shows at top and ignores nested/horizontal notifications',
        (tester) async {
      late BuildContext ctx;
      await tester.pumpWidget(
        MaterialApp(home: Builder(builder: (context) {
          ctx = context;
          return const SizedBox();
        })),
      );

      final controller = FloatingBarsController();
      FixedScrollMetrics metrics(double pixels, {Axis axis = Axis.vertical}) {
        return FixedScrollMetrics(
          minScrollExtent: 0,
          maxScrollExtent: 1000,
          pixels: pixels,
          viewportDimension: 800,
          axisDirection:
              axis == Axis.vertical ? AxisDirection.down : AxisDirection.right,
          devicePixelRatio: 1,
        );
      }

      controller.handleScrollNotification(
        ScrollUpdateNotification(
          metrics: metrics(40),
          context: ctx,
          scrollDelta: 20,
          depth: 0,
        ),
      );
      expect(controller.visible, isFalse);

      controller.handleScrollNotification(
        ScrollUpdateNotification(
          metrics: metrics(60),
          context: ctx,
          scrollDelta: 20,
          depth: 1,
        ),
      );
      expect(controller.visible, isFalse, reason: 'nested scroll ignored');

      controller.handleScrollNotification(
        ScrollUpdateNotification(
          metrics: metrics(60, axis: Axis.horizontal),
          context: ctx,
          scrollDelta: 20,
          depth: 0,
        ),
      );
      expect(controller.visible, isFalse, reason: 'horizontal scroll ignored');

      controller.handleScrollNotification(
        ScrollUpdateNotification(
          metrics: metrics(0),
          context: ctx,
          scrollDelta: -1,
          depth: 0,
        ),
      );
      expect(controller.visible, isTrue, reason: 'top always shows bars');
    });
  });

  group('CustomerHome floating bars', () {
    testWidgets('hide/reveal on scroll, tap active tab, and keep badges intact',
        (tester) async {
      _setPhoneViewport(tester);
      final client = await _makeClient();
      client.realtime.unreadMessages.value = 5;
      client.realtime.unreadNotificationsByCategory.value = {
        'order': 2,
        'social': 0,
        'message': 0,
        'community': 0,
        'offers': 0,
        'other': 0,
      };

      await tester.pumpWidget(_app(client: client, mode: ThemeMode.light));
      await _drainHome(tester);

      expect(tester.takeException(), isNull);
      expect(find.text('Home'), findsWidgets);
      expect(find.text('7'), findsWidgets); // home badge total
      expect(find.text('2'), findsWidgets); // orders badge
      expect(find.byType(BackdropFilter), findsWidgets);

      final topSlide = tester.widget<AnimatedSlide>(_topSlideFinder().first);
      final bottomSlide =
          tester.widget<AnimatedSlide>(_bottomSlideFinder().first);
      expect(topSlide.offset, Offset.zero);
      expect(bottomSlide.offset, Offset.zero);

      final feed = find.byKey(const PageStorageKey<String>('social-feed-list'));
      expect(feed, findsOneWidget);

      await tester.drag(feed, const Offset(0, -320));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      final topHidden = tester.widget<AnimatedSlide>(_topSlideFinder().first);
      final bottomHidden =
          tester.widget<AnimatedSlide>(_bottomSlideFinder().first);
      expect(topHidden.offset.dy, lessThan(0));
      expect(bottomHidden.offset.dy, greaterThan(0));

      await tester.drag(feed, const Offset(0, 24));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 50));

      final topShown = tester.widget<AnimatedSlide>(_topSlideFinder().first);
      final bottomShown =
          tester.widget<AnimatedSlide>(_bottomSlideFinder().first);
      expect(topShown.offset, Offset.zero);
      expect(bottomShown.offset, Offset.zero);

      final scrollable = tester.state<ScrollableState>(
        find.descendant(of: feed, matching: find.byType(Scrollable)).first,
      );
      expect(scrollable.position.pixels, greaterThan(10));

      // Tap the active Home tab to scroll back to top and keep bars shown.
      final homeTab = find.descendant(
        of: find.byType(FloatingNavigationBar),
        matching: find.text('Home'),
      );
      expect(homeTab, findsOneWidget);
      await tester.tap(homeTab);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 320));

      expect(
        tester.widget<AnimatedSlide>(_topSlideFinder().first).offset,
        Offset.zero,
      );
      expect(
        tester.widget<AnimatedSlide>(_bottomSlideFinder().first).offset,
        Offset.zero,
      );
      expect(scrollable.position.pixels, closeTo(0, 1));

      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump(const Duration(milliseconds: 800));
    });

    testWidgets('respects reduce motion and works in dark mode at 360px',
        (tester) async {
      _setPhoneViewport(tester);
      final client = await _makeClient();

      await tester.pumpWidget(
        _app(client: client, mode: ThemeMode.dark, disableAnimations: true),
      );
      await _drainHome(tester);

      expect(tester.takeException(), isNull);
      expect(Theme.of(tester.element(find.byType(CustomerHome))).brightness,
          Brightness.dark);
      expect(find.byType(BackdropFilter), findsWidgets);

      final feed = find.byKey(const PageStorageKey<String>('social-feed-list'));
      await tester.drag(feed, const Offset(0, -320));
      await tester.pump();

      final bottomHidden =
          tester.widget<AnimatedSlide>(_bottomSlideFinder().first);
      expect(bottomHidden.offset.dy, greaterThan(0));
      expect(bottomHidden.duration, Duration.zero);

      final topHidden = tester.widget<AnimatedSlide>(_topSlideFinder().first);
      expect(topHidden.duration, Duration.zero);

      await tester.drag(feed, const Offset(0, 30));
      await tester.pump();
      expect(
        tester.widget<AnimatedSlide>(_bottomSlideFinder().first).offset,
        Offset.zero,
      );

      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump(const Duration(milliseconds: 800));
    });
  });
}

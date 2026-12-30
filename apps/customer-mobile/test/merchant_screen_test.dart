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

class _FakeMerchantClient extends ApiClient {
  _FakeMerchantClient(super.storage);

  @override
  Future<dynamic> get(String path) async {
    if (path.startsWith('/v1/merchants/m1/products')) {
      return {
        'total': 6,
        'categories': [
          {
            'id': 'c1',
            'parentId': null,
            'slug': 'food',
            'displayName': 'Food',
            'sortOrder': 0,
            'isActive': true,
            'productCount': 4,
          },
          {
            'id': 'c2',
            'parentId': 'c1',
            'slug': 'snacks',
            'displayName': 'Snacks',
            'sortOrder': 0,
            'isActive': true,
            'productCount': 1,
          },
          {
            'id': 'c3',
            'parentId': null,
            'slug': 'services',
            'displayName': 'Services',
            'sortOrder': 1,
            'isActive': true,
            'productCount': 2,
          },
        ],
        'items': [
          for (var i = 0; i < 4; i++)
            {
              'id': 'p$i',
              'categoryId': 'c1',
              'displayName': 'Product $i',
              'description': 'Tasty item $i',
              'basePriceMinor': 12000 + i * 1000,
              'currency': 'ETB',
              'isAvailable': true,
              'stockState': 'in_stock',
              'optionGroups': const <dynamic>[],
              'images': const <dynamic>[],
            },
          {
            'id': 'p4',
            'categoryId': 'c2',
            'displayName': 'Crispy Snack',
            'basePriceMinor': 9000,
            'currency': 'ETB',
            'isAvailable': true,
            'stockState': 'in_stock',
            'optionGroups': const <dynamic>[],
          },
          {
            'id': 's1',
            'categoryId': 'c3',
            'displayName': 'Delivery Service',
            'description': 'Scheduled courier pickup',
            'durationMinutes': 45,
            'basePriceMinor': 25000,
            'currency': 'ETB',
            'isAvailable': true,
            'stockState': 'in_stock',
            'optionGroups': const <dynamic>[],
            'attributes': {'isService': true},
          },
        ],
      };
    }
    if (path.startsWith('/v1/merchants/m1?')) {
      return {
        'id': 'm1',
        'displayName': 'Test Merchant',
        'description': 'A store for testing.',
        'isOpen': true,
        'isDeliverable': true,
        'rating': 4.7,
        'ratingCount': 12,
        'businessKind': 'restaurant',
      };
    }
    if (path.startsWith('/v1/social/merchants/m1/profile')) {
      return {
        'id': 'm1',
        'type': 'merchant',
        'name': 'Test Merchant',
        'followerCount': 5,
        'isFollowing': false,
        'postTypes': ['News', 'Offers'],
        'posts': [
          {
            'id': 'post-1',
            'postType': 'News',
            'authorName': 'Test Merchant',
            'authorType': 'merchant',
            'authorHandle': 'testmerchant',
            'createdAt': '2026-12-20T10:00:00.000Z',
            'body': 'Fresh updates from our store.',
            'likeCount': 0,
            'viewerLiked': false,
            'commentCount': 0,
            'shareCount': 0,
            'repostCount': 0,
            'media': const <dynamic>[],
          },
          {
            'id': 'post-2',
            'postType': 'Offers',
            'authorName': 'Test Merchant',
            'authorType': 'merchant',
            'authorHandle': 'testmerchant',
            'createdAt': '2026-12-20T11:00:00.000Z',
            'body': 'Limited offer this week.',
            'likeCount': 1,
            'viewerLiked': false,
            'commentCount': 0,
            'shareCount': 0,
            'repostCount': 0,
            'media': const <dynamic>[],
          },
        ],
      };
    }
    if (path.startsWith('/v1/favorites/products') ||
        path.startsWith('/v1/cart')) {
      return {
        'items': const <dynamic>[],
        'itemCount': 0,
        'itemsSubtotalMinor': 0,
        'currency': 'ETB',
      };
    }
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
}

Future<_FakeMerchantClient> _makeClient() async {
  SharedPreferences.setMockInitialValues(<String, Object>{});
  final storage = AppStorage(
    await SharedPreferences.getInstance(),
    const FlutterSecureStorage(),
  );
  final client = _FakeMerchantClient(storage);
  client.session = Session(
    accessToken: '',
    refreshToken: '',
    user: <String, dynamic>{
      'id': 'u1',
      'displayName': 'Test User',
      'avatarUrl': null,
    },
  );
  return client;
}

void _setupTestEnvironment() {
  TestWidgetsFlutterBinding.ensureInitialized();
  VisibilityDetectorController.instance.updateInterval = Duration.zero;
  TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
      .setMockMethodCallHandler(
    const MethodChannel('plugins.flutter.io/path_provider'),
    (call) async => Directory.systemTemp.createTempSync('merchant_store_').path,
  );
}

Widget _app({required ApiClient client, ThemeMode mode = ThemeMode.light}) {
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
    home: MerchantScreen(client: client, merchantId: 'm1'),
  );
}

void _setPhoneViewport(WidgetTester tester) {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(360, 800);
  tester.view.padding = const FakeViewPadding(top: 24, bottom: 0);
  tester.view.viewPadding = const FakeViewPadding(top: 24, bottom: 0);
  addTearDown(() {
    tester.view.resetPhysicalSize();
    tester.view.resetDevicePixelRatio();
    tester.view.resetPadding();
    tester.view.resetViewPadding();
  });
}

Future<void> _pumpLoaded(WidgetTester tester) async {
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 200));
  await tester.pump();
}

void main() {
  _setupTestEnvironment();

  testWidgets('collapsing hero gives products >= 70% of phone height',
      (tester) async {
    _setPhoneViewport(tester);
    final client = await _makeClient();
    await tester.pumpWidget(_app(client: client));
    await _pumpLoaded(tester);

    expect(find.byType(NestedScrollView), findsOneWidget);
    expect(find.text('Test Merchant'), findsOneWidget);
    expect(find.text('Product 0'), findsOneWidget);
    expect(find.text('45 min'), findsNothing);

    final nestedRect = tester.getRect(find.byType(NestedScrollView));
    const pinnedHeight = 46.0 + 44.0;
    final productViewport = nestedRect.height - pinnedHeight;
    expect(productViewport, greaterThanOrEqualTo(800 * 0.70));

    await tester.drag(find.byType(NestedScrollView), const Offset(0, -400));
    await tester.pumpAndSettle();

    expect(find.text('Test Merchant'), findsNothing);
    expect(find.text('Shop'), findsOneWidget);
    expect(find.text('Posts'), findsOneWidget);
    expect(find.textContaining('All'), findsOneWidget);
    expect(find.byType(FrostedGlass), findsWidgets);

    final productCardWidth = tester.getRect(find.text('Product 0')).width;
    expect(productCardWidth, lessThan(nestedRect.width * 0.5));

    await tester.drag(find.byType(NestedScrollView), const Offset(0, -700));
    await tester.pumpAndSettle();
    expect(find.text('Delivery Service'), findsOneWidget);
    expect(find.text('45 min'), findsOneWidget);
    final serviceRect = tester.getRect(find.text('Delivery Service'));
    expect(serviceRect.width, greaterThan(nestedRect.width * 0.35));
  });

  testWidgets('category chips are Shop-only and post types use a filter button',
      (tester) async {
    _setPhoneViewport(tester);
    final client = await _makeClient();
    await tester.pumpWidget(_app(client: client));
    await _pumpLoaded(tester);

    expect(find.text('Food  5'), findsOneWidget);
    await tester.tap(find.text('Food  5'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Snacks'), findsOneWidget);

    await tester.tap(find.text('Posts'));
    await tester.pumpAndSettle();
    expect(find.text('Food  5'), findsNothing);
    expect(find.textContaining('All'), findsNothing);
    expect(find.byTooltip('Filter posts'), findsOneWidget);

    await tester.tap(find.byTooltip('Filter posts'));
    await tester.pumpAndSettle();
    expect(find.text('Filter posts'), findsWidgets);
    expect(find.text('Offers'), findsOneWidget);
    await tester.tap(find.text('Offers').last);
    await tester.pumpAndSettle();
    expect(find.text('Limited offer this week.'), findsOneWidget);
    expect(find.text('Fresh updates from our store.'), findsNothing);
  });

  testWidgets('renders in dark mode', (tester) async {
    _setPhoneViewport(tester);
    final client = await _makeClient();
    await tester.pumpWidget(_app(client: client, mode: ThemeMode.dark));
    await _pumpLoaded(tester);

    expect(tester.takeException(), isNull);
    expect(find.text('Product 1'), findsOneWidget);
    expect(find.byType(BackdropFilter), findsWidgets);
  });
}

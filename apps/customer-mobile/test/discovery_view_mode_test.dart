import 'dart:io';

import 'package:customer_mobile/app_storage.dart';
import 'package:customer_mobile/discovery/discovery_screen.dart';
import 'package:customer_mobile/main.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

class _DiscoveryClient extends ApiClient {
  _DiscoveryClient(super.storage);

  final List<String> paths = [];

  @override
  Future<dynamic> get(String path) async {
    paths.add(path);
    if (path.startsWith('/v1/discovery/home')) {
      return {
        'categories': [
          {'slug': 'grocery', 'displayName': 'Grocery', 'merchantCount': 2},
          {'slug': 'pharmacy', 'displayName': 'Pharmacy', 'merchantCount': 1},
        ],
        'featured': <dynamic>[],
        'recommendations': <dynamic>[],
        'popularProducts': <dynamic>[],
        'recentlyOrdered': <dynamic>[],
        'recentlyOrderedProducts': <dynamic>[],
        'banners': <dynamic>[],
        'offers': <dynamic>[],
        'stats': {'merchantCount': 2, 'openNowCount': 2},
      };
    }
    if (path.startsWith('/v1/merchants')) {
      return {
        'items': [
          {
            'id': 'm1',
            'slug': 'sunrise-kitchen',
            'displayName': 'Sunrise Kitchen',
            'logoUrl': null,
            'coverImageUrl': null,
            'serviceCategorySlugs': ['grocery'],
            'primaryLocationName': 'Bole',
            'rating': 4.8,
            'ratingCount': 10,
            'isOpen': true,
            'isFeatured': false,
            'etaMinMinutes': 20,
            'etaMaxMinutes': 35,
            'distanceKm': 1.2,
            'deliveryFeeMinor': 0,
          },
        ],
        'total': 1,
      };
    }
    if (path.startsWith('/v1/catalog-categories')) {
      return {
        'items': [
          {'slug': 'spices', 'displayName': 'Spices', 'merchantCount': 3},
          {'slug': 'phones', 'displayName': 'Phones', 'merchantCount': 1},
        ],
      };
    }
    if (path.startsWith('/v1/discovery/products')) {
      return {
        'items': [
          {
            'id': 'p1',
            'merchantId': 'm1',
            'displayName': 'Berbere',
            'imageUrl': null,
            'basePriceMinor': 15000,
            'currency': 'ETB',
            'isAvailable': true,
            'merchant': {
              'id': 'm1',
              'slug': 'sunrise-kitchen',
              'displayName': 'Sunrise Kitchen',
              'logoUrl': null,
              'coverImageUrl': null,
              'rating': 4.8,
            },
          },
        ],
        'total': 1,
      };
    }
    if (path.startsWith('/v1/search')) {
      return {'query': '', 'items': [], 'total': 0, 'merchants': [], 'products': [], 'services': [], 'suggestions': []};
    }
    if (path.startsWith('/v1/social/')) {
      return {'items': <dynamic>[]};
    }
    return <String, dynamic>{};
  }
}

Future<_DiscoveryClient> _makeClient() async {
  SharedPreferences.setMockInitialValues(<String, Object>{});
  final storage = AppStorage(
    await SharedPreferences.getInstance(),
    const FlutterSecureStorage(),
  );
  return _DiscoveryClient(storage);
}

void _setup() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  messenger.setMockMethodCallHandler(
    const MethodChannel('plugins.flutter.io/path_provider'),
    (call) async => Directory.systemTemp.createTempSync('disc_test_').path,
  );
}

void main() {
  _setup();

  testWidgets('Discovery switches between By Business and By Product', (tester) async {
    tester.view.devicePixelRatio = 1;
    tester.view.physicalSize = const Size(500, 900);
    addTearDown(() {
      tester.view.resetPhysicalSize();
      tester.view.resetDevicePixelRatio();
    });

    final client = await _makeClient();
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(body: DiscoveryScreen(client: client)),
    ));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 200));
    await tester.pump(const Duration(milliseconds: 200));

    expect(find.byKey(const ValueKey('discovery-view-mode')), findsOneWidget);
    expect(find.text('By Business'), findsOneWidget);
    expect(find.text('By Product'), findsOneWidget);
    expect(find.text('Sunrise Kitchen'), findsWidgets);

    await tester.tap(find.text('By Product'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pump(const Duration(milliseconds: 300));

    expect(find.text('Berbere'), findsWidgets);
    expect(find.text('Sunrise Kitchen'), findsWidgets);
    expect(find.byKey(const ValueKey('product-sort-price_asc')), findsOneWidget);
    expect(client.paths.any((p) => p.startsWith('/v1/discovery/products')), isTrue);

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump(const Duration(milliseconds: 300));
  });
}

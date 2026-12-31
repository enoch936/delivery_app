import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:visibility_detector/visibility_detector.dart';

import 'package:customer_mobile/app_storage.dart';
import 'package:customer_mobile/main.dart';

class _HomeRailsApiClient extends ApiClient {
  _HomeRailsApiClient(super.storage);

  static Map<String, dynamic> _merchant(String id, String name) => {
    'id': id,
    'displayName': name,
    'isOpen': true,
    'isDeliverable': true,
    'ratingCount': 0,
  };

  @override
  Future<dynamic> get(String path) async {
    if (path.startsWith('/v1/discovery/home')) {
      return <String, dynamic>{
        'featured': [
          _merchant('f1', 'For You One'),
          _merchant('f2', 'For You Two'),
          _merchant('f3', 'For You Three'),
        ],
        'recommendations': <Map<String, dynamic>>[],
        'recentlyOrderedProducts': <Map<String, dynamic>>[],
        'popularProducts': <Map<String, dynamic>>[],
      };
    }
    if (path.startsWith('/v1/merchants?')) {
      return <String, dynamic>{
        'items': [
          _merchant('n1', 'Nearby One'),
          _merchant('n2', 'Nearby Two'),
          _merchant('n3', 'Nearby Three'),
        ],
      };
    }
    if (path.startsWith('/v1/social/')) {
      return <String, dynamic>{'items': <Map<String, dynamic>>[]};
    }
    return <String, dynamic>{};
  }
}

Future<_HomeRailsApiClient> _makeClient() async {
  SharedPreferences.setMockInitialValues({});
  final storage = AppStorage(
    await SharedPreferences.getInstance(),
    const FlutterSecureStorage(),
  );
  final client = _HomeRailsApiClient(storage);
  client.session = Session(
    accessToken: 'access',
    refreshToken: 'refresh',
    user: {'id': 'viewer-1'},
  );
  return client;
}

void main() {
  setUpAll(() {
    VisibilityDetectorController.instance.updateInterval = Duration.zero;
  });

  testWidgets('For You and Nearby rails start at left and advance rightward', (
    tester,
  ) async {
    final client = await _makeClient();
    await tester.pumpWidget(
      MaterialApp(home: Scaffold(body: SocialScreen(client: client))),
    );
    await tester.pumpAndSettle();

    final forYouRail = find.byKey(const ValueKey('discovery-rail-For You'));
    final nearbyRail = find.byKey(const ValueKey('discovery-rail-Nearby'));
    expect(forYouRail, findsOneWidget);
    expect(nearbyRail, findsOneWidget);

    final forYouCard = find
        .descendant(of: forYouRail, matching: find.byType(MerchantCard))
        .first;
    final nearbyCard = find
        .descendant(of: nearbyRail, matching: find.byType(MerchantCard))
        .first;
    expect(tester.getRect(forYouCard).left, moreOrLessEquals(16, epsilon: 1));
    expect(tester.getRect(nearbyCard).left, moreOrLessEquals(16, epsilon: 1));
    expect(Directionality.of(tester.element(forYouRail)), TextDirection.ltr);

    final pageView = tester.widget<PageView>(forYouRail);
    expect(pageView.reverse, isFalse);
    expect(pageView.controller!.page, moreOrLessEquals(0, epsilon: 0.01));

    await tester.fling(forYouRail, const Offset(-400, 0), 1200);
    await tester.pumpAndSettle();
    expect(pageView.controller!.page, moreOrLessEquals(1, epsilon: 0.01));
    expect(find.text('For You Two'), findsOneWidget);

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump(const Duration(milliseconds: 400));
  });
}

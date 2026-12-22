import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:customer_mobile/account/notifications_screen.dart';
import 'package:customer_mobile/app_storage.dart';
import 'package:customer_mobile/main.dart';

class _FakeApiClient extends ApiClient {
  _FakeApiClient(super.storage, this.routes);

  final Map<String, dynamic> routes;
  final List<String> requests = [];

  @override
  Future<dynamic> get(String path) async {
    requests.add('GET $path');
    return routes['GET $path'] ?? {'items': <dynamic>[]};
  }

  @override
  Future<dynamic> post(
    String path, [
    Object? body,
    Map<String, String>? headers,
  ]) async {
    requests.add('POST $path');
    return routes['POST $path'] ?? {'ok': true};
  }
}

Future<_FakeApiClient> _client(List<Map<String, dynamic>> items) async {
  SharedPreferences.setMockInitialValues({});
  final storage = AppStorage(
    await SharedPreferences.getInstance(),
    const FlutterSecureStorage(),
  );
  return _FakeApiClient(storage, {
    'GET /v1/notifications?limit=50&offset=0': {'items': items},
  });
}

Map<String, dynamic> _notification({
  required String id,
  required String category,
  required DateTime createdAt,
  String? readAt,
  String? code,
  String? imageUrl,
}) => {
  'id': id,
  'category': category,
  'title': category == 'offers' ? 'Weekend offer' : '$category update',
  'body': category == 'offers'
      ? 'Save on your next delivery.'
      : 'A new update is ready.',
  'createdAt': createdAt.toIso8601String(),
  'readAt': readAt,
  'data': {
    'code': code,
    'imageUrl': imageUrl,
    'offerKind': 'PERCENT',
    'offerValue': 15,
  },
};

void main() {
  testWidgets(
    'notification center shows day groups and live category counts, then marks unread on swipe',
    (tester) async {
      final now = DateTime.now();
      final client = await _client([
        _notification(id: 'order-1', category: 'order', createdAt: now),
        _notification(
          id: 'message-1',
          category: 'message',
          createdAt: now.subtract(const Duration(days: 1)),
        ),
        _notification(
          id: 'social-1',
          category: 'social',
          createdAt: now.subtract(const Duration(days: 4)),
        ),
      ]);

      await tester.pumpWidget(
        MaterialApp(home: NotificationCenterScreen(client: client)),
      );
      await tester.pumpAndSettle();
      client.realtime.unreadNotificationsByCategory.value = {
        'order': 2,
        'social': 1,
        'message': 3,
        'community': 0,
        'offers': 4,
        'other': 0,
      };
      await tester.pump();

      expect(find.text('Today'), findsOneWidget);
      expect(find.text('Yesterday'), findsOneWidget);
      expect(find.text('Earlier'), findsOneWidget);
      expect(find.text('All · 10'), findsOneWidget);
      expect(find.text('Orders · 2'), findsOneWidget);

      await tester.drag(
        find.byKey(const ValueKey('notification-order-1')),
        const Offset(420, 0),
      );
      await tester.pumpAndSettle();
      expect(client.requests, contains('POST /v1/notifications/order-1/read'));
      expect(find.text('All · 9'), findsOneWidget);
    },
  );

  testWidgets('offer cards expose a large image and copy the promotion code', (
    tester,
  ) async {
    final client = await _client([
      _notification(
        id: 'offer-1',
        category: 'offers',
        createdAt: DateTime.now(),
        code: 'SAVE15',
        imageUrl: 'https://example.test/offer.jpg',
      ),
    ]);
    String? copiedText;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') {
          copiedText = (call.arguments as Map)['text']?.toString();
        }
        return null;
      },
    );

    await tester.pumpWidget(
      MaterialApp(home: NotificationCenterScreen(client: client)),
    );
    await tester.pumpAndSettle();

    expect(find.text('Weekend offer'), findsOneWidget);
    expect(find.text('Code SAVE15'), findsOneWidget);
    await tester.tap(find.text('Code SAVE15'));
    await tester.pumpAndSettle();
    expect(copiedText, 'SAVE15');
    expect(find.text('Offer code copied'), findsOneWidget);
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      null,
    );
  });
}

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:maplibre_gl/maplibre_gl.dart';

import 'package:courier_mobile/app_storage.dart';
import 'package:courier_mobile/main.dart';
import 'package:courier_mobile/navigation_screen.dart';
import 'package:courier_mobile/push_service.dart';

void main() {
  testWidgets('shows the courier sign-in screen', (WidgetTester tester) async {
    SharedPreferences.setMockInitialValues({});
    final storage = AppStorage(await SharedPreferences.getInstance(), const FlutterSecureStorage());
    final client = ApiClient(storage);
    final push = PushService(
      app: 'courier',
      post: (path, body) async => {},
      delete: (path) async {},
      hasSession: () => false,
    );

    await tester.pumpWidget(CourierApp(client: client, storage: storage, push: push));
    await tester.pumpAndSettle();

    expect(find.text('Ready to\nhit the road?'), findsOneWidget);
    expect(find.text('Send sign-in code'), findsOneWidget);
    expect(find.text('Phone number'), findsOneWidget);
  });

  test('straight-line distance uses local haversine without a routing server', () {
    final a = LatLng(9.03, 38.74);
    final b = LatLng(9.04, 38.75);
    final meters = NavigationScreen.straightLineMeters(a, b);
    expect(meters, greaterThan(1400));
    expect(meters, lessThan(1600));
    expect(NavigationScreen.straightLineMeters(a, a), 0);
  });
}

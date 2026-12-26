import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:customer_mobile/app_storage.dart';
import 'package:customer_mobile/main.dart';
import 'package:customer_mobile/push_service.dart';

Future<AppStorage> _storage() async {
  SharedPreferences.setMockInitialValues({});
  return AppStorage(
    await SharedPreferences.getInstance(),
    const FlutterSecureStorage(),
  );
}

PushService _push() => PushService(
      app: 'customer',
      post: (path, body) async => {},
      delete: (path) async => {},
      hasSession: () => false,
    );

void main() {
  testWidgets('launch splash transitions into four parallax onboarding slides and sign-in', (WidgetTester tester) async {
    final storage = await _storage();
    final client = ApiClient(storage);

    await tester.pumpWidget(
      DeliveryApp(client: client, storage: storage, push: _push()),
    );
    await tester.pumpAndSettle();

    expect(find.text('Delivery that fits your day.'), findsOneWidget);
    expect(find.text('Skip'), findsOneWidget);
    await tester.tap(find.text('Next'));
    await tester.pumpAndSettle();
    expect(find.text('Everything nearby.'), findsOneWidget);
    await tester.tap(find.text('Next'));
    await tester.pumpAndSettle();
    expect(find.text('Always in the loop.'), findsOneWidget);
    await tester.tap(find.text('Next'));
    await tester.pumpAndSettle();
    expect(find.text('Send parcels safely'), findsOneWidget);
    await tester.tap(find.text('Get started'));
    await tester.pumpAndSettle();

    expect(find.text('Good food,\nright now.'), findsOneWidget);
    expect(find.text('Send sign-in code'), findsOneWidget);
    expect(storage.welcomeCompleted, isTrue);
  });

  testWidgets('reduce motion skips the splash animation and skip finishes onboarding', (WidgetTester tester) async {
    final storage = await _storage();
    await storage.saveAccessibility(
      textScale: 1.0,
      reduceMotion: true,
      highContrast: false,
      screenReaderHints: true,
    );
    final client = ApiClient(storage);

    await tester.pumpWidget(
      DeliveryApp(client: client, storage: storage, push: _push()),
    );
    await tester.pumpAndSettle();

    expect(find.text('Delivery that fits your day.'), findsOneWidget);
    await tester.tap(find.text('Skip'));
    await tester.pumpAndSettle();

    expect(find.text('Send sign-in code'), findsOneWidget);
    expect(storage.welcomeCompleted, isTrue);
  });

  testWidgets('returning customers see the launch splash then sign-in without slides', (WidgetTester tester) async {
    final storage = await _storage();
    await storage.setWelcomeCompleted();
    final client = ApiClient(storage);

    await tester.pumpWidget(
      DeliveryApp(client: client, storage: storage, push: _push()),
    );
    await tester.pumpAndSettle();

    expect(find.text('Delivery that fits your day.'), findsNothing);
    expect(find.text('Good food,\nright now.'), findsOneWidget);
  });
}

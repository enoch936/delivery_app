import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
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

class _MissingAssetBundle extends CachingAssetBundle {
  @override
  Future<ByteData> load(String key) async =>
      throw FlutterError('Missing test asset: $key');
}

Future<void> _reachWelcome(WidgetTester tester, AppStorage storage) async {
  final client = ApiClient(storage);
  await tester.pumpWidget(
    DeliveryApp(client: client, storage: storage, push: _push()),
  );
  await tester.pump(const Duration(milliseconds: 100));
  await tester.pump(const Duration(milliseconds: 1900));
  // The route replacement is scheduled after the splash animation completes.
  await tester.pump();
}

void main() {
  testWidgets('first launch shows the intro and persists its completion flag',
      (WidgetTester tester) async {
    final storage = await _storage();

    await _reachWelcome(tester, storage);

    expect(storage.welcomeCompleted, isFalse);
    expect(find.text('Your city,\nat your door.'), findsOneWidget);
    expect(find.text('Skip'), findsOneWidget);

    await tester.tap(find.text('Skip'));
    await tester.pump();
    await tester.pump();

    expect(storage.welcomeCompleted, isTrue);
    expect(find.text('Send sign-in code'), findsOneWidget);
  });

  testWidgets('missing onboarding media keeps a clean branded fallback',
      (WidgetTester tester) async {
    final storage = await _storage();
    await tester.pumpWidget(
      MaterialApp(
        home: DefaultAssetBundle(
          bundle: _MissingAssetBundle(),
          child: WelcomeScreen(
            storage: storage,
            onComplete: () {},
          ),
        ),
      ),
    );
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 80));

    expect(
      find.byKey(const ValueKey('onboarding-media-fallback-0')),
      findsOneWidget,
    );
    expect(find.text('Your city,\nat your door.'), findsOneWidget);
  });

  testWidgets('reduce motion skips the launch animation',
      (WidgetTester tester) async {
    final storage = await _storage();
    await storage.saveAccessibility(
      textScale: 1.0,
      reduceMotion: true,
      highContrast: false,
      screenReaderHints: true,
    );

    await tester.pumpWidget(
      DeliveryApp(client: ApiClient(storage), storage: storage, push: _push()),
    );
    await tester.pump();

    expect(find.text('Your city,\nat your door.'), findsOneWidget);
    await tester.tap(find.text('Skip'));
    await tester.pump();
    await tester.pump();
    expect(find.text('Send sign-in code'), findsOneWidget);
  });

  testWidgets('returning customers bypass the intro',
      (WidgetTester tester) async {
    final storage = await _storage();
    await storage.setWelcomeCompleted();

    await tester.pumpWidget(
      DeliveryApp(client: ApiClient(storage), storage: storage, push: _push()),
    );
    await tester.pump(const Duration(milliseconds: 100));
    await tester.pump(const Duration(milliseconds: 1900));
    await tester.pump();

    expect(find.text('Your city,\nat your door.'), findsNothing);
    expect(find.text('Good food,\nright now.'), findsOneWidget);
  });
}

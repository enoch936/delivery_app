import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:courier_mobile/offer_alert.dart';

Widget _host(Widget child) => MaterialApp(home: Scaffold(body: child));

void main() {
  testWidgets('offer alert can always be closed via Close button', (tester) async {
    var declined = false;
    var closed = false;
    await tester.pumpWidget(_host(Builder(builder: (context) {
      return ElevatedButton(
        onPressed: () {
          showOfferForegroundAlert(
            context: context,
            payoutLabel: 'ETB 120',
            merchantName: 'Cafe',
            pickupArea: 'Bole',
            dropoffArea: 'Kazanchis',
            distanceLabel: 'Pickup 1.2 km',
            remaining: const Duration(seconds: 30),
            totalSeconds: 45,
            canAccept: false,
            canAcceptNow: () => false,
            remainingNow: () => const Duration(seconds: 30),
            onAccept: () {},
            onDecline: () => declined = true,
            onClose: () => closed = true,
          );
        },
        child: const Text('open'),
      );
    })));

    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();

    expect(find.text('New delivery offer'), findsOneWidget);
    expect(find.byKey(const Key('offer-alert-close')), findsOneWidget);

    // Accept is disabled when canAccept is false.
    final accept = tester.widget<FilledButton>(find.byKey(const Key('offer-alert-accept')));
    expect(accept.onPressed, isNull);

    await tester.tap(find.byKey(const Key('offer-alert-close')));
    await tester.pumpAndSettle();

    expect(find.text('New delivery offer'), findsNothing);
    expect(declined, isFalse);
    expect(closed, isTrue);
  });

  testWidgets('offer alert decline closes first then calls callback', (tester) async {
    var declined = false;
    await tester.pumpWidget(_host(Builder(builder: (context) {
      return ElevatedButton(
        onPressed: () {
          showOfferForegroundAlert(
            context: context,
            payoutLabel: 'ETB 120',
            merchantName: 'Cafe',
            pickupArea: 'Bole',
            dropoffArea: 'Kazanchis',
            distanceLabel: 'Pickup 1.2 km',
            remaining: const Duration(seconds: 30),
            totalSeconds: 45,
            canAccept: true,
            canAcceptNow: () => true,
            remainingNow: () => const Duration(seconds: 30),
            onAccept: () {},
            onDecline: () => declined = true,
          );
        },
        child: const Text('open'),
      );
    })));

    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('offer-alert-decline')));
    await tester.pumpAndSettle();

    expect(find.text('New delivery offer'), findsNothing);
    expect(declined, isTrue);
  });

  testWidgets('offer alert auto-closes when countdown reaches zero', (tester) async {
    await tester.pumpWidget(_host(Builder(builder: (context) {
      return ElevatedButton(
        onPressed: () {
          showOfferForegroundAlert(
            context: context,
            payoutLabel: 'ETB 120',
            merchantName: 'Cafe',
            pickupArea: 'Bole',
            dropoffArea: 'Kazanchis',
            distanceLabel: 'Pickup 1.2 km',
            remaining: const Duration(seconds: 1),
            totalSeconds: 45,
            canAccept: true,
            canAcceptNow: () => true,
            remainingNow: () => Duration.zero,
            onAccept: () {},
            onDecline: () {},
          );
        },
        child: const Text('open'),
      );
    })));

    await tester.tap(find.text('open'));
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
    await tester.pumpAndSettle();

    expect(find.text('New delivery offer'), findsNothing);
  });
}

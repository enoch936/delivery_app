import 'package:customer_mobile/realtime/unread_notification_counts.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test(
    'live notifications update a visible badge and deduplicate event ids',
    () {
      final counts = UnreadNotificationCounts();
      addTearDown(counts.dispose);

      counts.applySnapshot({'order': 2, 'message': 1});
      expect(counts.value.value['order'], 2);
      expect(counts.applyCreated('order', 'notification-3'), isTrue);
      expect(counts.value.value['order'], 3);
      expect(counts.applyCreated('order', 'notification-3'), isFalse);
      expect(counts.value.value['order'], 3);
      expect(counts.applyCreated('missing-category', 'notification-4'), isTrue);
      expect(counts.value.value['other'], 1);
    },
  );

  test(
    'read actions revise the live value and snapshot restores server state',
    () {
      final counts = UnreadNotificationCounts();
      addTearDown(counts.dispose);

      counts.applySnapshot({'message': 3, 'community': 2});
      final beforeRead = counts.revision;
      counts.markRead('message');
      expect(counts.value.value['message'], 2);
      expect(counts.revision, beforeRead + 1);

      counts.markAllRead();
      expect(counts.value.value.values.every((count) => count == 0), isTrue);
      counts.applySnapshot({'message': 1});
      expect(counts.value.value['message'], 1);
      expect(counts.value.value['community'], 0);
    },
  );

  testWidgets('notification badge changes while its icon stays closed', (
    tester,
  ) async {
    final counts = UnreadNotificationCounts();
    addTearDown(counts.dispose);

    await tester.pumpWidget(
      MaterialApp(
        home: Scaffold(
          appBar: AppBar(
            actions: [
              IconButton(
                onPressed: () {},
                icon: RealtimeNotificationBadge(
                  valueListenable: counts.value,
                  child: const Icon(Icons.notifications_none_rounded),
                ),
              ),
            ],
          ),
        ),
      ),
    );
    expect(find.text('2'), findsNothing);

    counts.applyCreated('order', 'notification-1');
    counts.applyCreated('social', 'notification-2');
    await tester.pumpAndSettle();

    expect(find.text('2'), findsOneWidget);
    expect(find.byIcon(Icons.notifications_none_rounded), findsOneWidget);
  });
}

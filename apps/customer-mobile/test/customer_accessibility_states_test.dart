import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:customer_mobile/account/account_ui.dart';
import 'package:customer_mobile/main.dart';

void main() {
  testWidgets('shared states and account rows wrap long Amharic in dark mode', (
    tester,
  ) async {
    await tester.binding.setSurfaceSize(const Size(320, 720));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    var retried = false;
    const longAmharic =
        'የደንበኛ መለያ መረጃ እና የመላኪያ ማስታወሻ በዚህ ቦታ ላይ በትክክል እንዲታይ ረጅም ጽሑፍ';

    await tester.pumpWidget(
      MaterialApp(
        theme: ThemeData(brightness: Brightness.dark, useMaterial3: true),
        home: MediaQuery(
          data: const MediaQueryData(
            size: Size(320, 720),
            textScaler: TextScaler.linear(1.8),
          ),
          child: Scaffold(
            body: SingleChildScrollView(
              child: Column(
                children: [
                  EmptyState(
                    icon: Icons.inbox_outlined,
                    title: longAmharic,
                    message: longAmharic,
                  ),
                  ErrorBanner(
                    message: longAmharic,
                    onRetry: () => retried = true,
                  ),
                  AccountTile(
                    icon: Icons.person_outline,
                    title: longAmharic,
                    subtitle: longAmharic,
                    onTap: () {},
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
    await tester.pump();

    expect(tester.takeException(), isNull);
    final retryButton = find.byKey(const ValueKey('error-banner-retry'));
    await tester.ensureVisible(retryButton);
    await tester.pump();
    expect(tester.getSize(retryButton).height, greaterThanOrEqualTo(48));
    await tester.tap(retryButton);
    expect(retried, isTrue);
  });
}

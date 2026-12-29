import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:customer_mobile/app_localizations.dart';
import 'package:customer_mobile/app_storage.dart';
import 'package:customer_mobile/main.dart';

const _catalogs = <DiscoverCatalogOption>[
  DiscoverCatalogOption(slug: 'restaurant', displayName: 'Restaurants'),
  DiscoverCatalogOption(slug: 'pharmacy', displayName: 'Pharmacy'),
  DiscoverCatalogOption(slug: 'hotel', displayName: 'Hotels'),
  DiscoverCatalogOption(slug: 'new-catalog', displayName: 'New catalog'),
];

class _SelectorHarness extends StatefulWidget {
  const _SelectorHarness({
    this.loading = false,
    this.error,
    this.onSelect,
    this.onRetry,
  });

  final bool loading;
  final String? error;
  final ValueChanged<String?>? onSelect;
  final VoidCallback? onRetry;

  @override
  State<_SelectorHarness> createState() => _SelectorHarnessState();
}

class _SelectorHarnessState extends State<_SelectorHarness> {
  late final ValueNotifier<String?> _selected =
      ValueNotifier<String?>('restaurant');

  @override
  void dispose() {
    _selected.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      home: Scaffold(
        body: DiscoverCatalogSelector(
          catalogs: _catalogs,
          selectedCatalog: _selected,
          loading: widget.loading,
          error: widget.error,
          onSelect: (slug) {
            _selected.value = _selected.value == slug ? null : slug;
            widget.onSelect?.call(_selected.value);
          },
          onRetry: widget.onRetry ?? () {},
        ),
      ),
    );
  }
}

class _DiscoverApiClient extends ApiClient {
  _DiscoverApiClient(super.storage, this.catalogs, this.discover);

  final List<Map<String, dynamic>> catalogs;
  final Map<String, dynamic> Function(String path) discover;
  final List<String> requests = [];
  bool failCatalogs = false;
  bool failDiscover = false;

  @override
  Future<dynamic> get(String path) async {
    requests.add(path);
    if (path == '/v1/catalog-categories') {
      if (failCatalogs) throw Exception('catalogs failed');
      return {'items': catalogs};
    }
    if (path.startsWith('/v1/social/discover')) {
      if (failDiscover) throw Exception('discover failed');
      return discover(path);
    }
    return {'items': <dynamic>[]};
  }
}

Future<_DiscoverApiClient> _client({
  required List<Map<String, dynamic>> catalogs,
  required Map<String, dynamic> Function(String path) discover,
  Map<String, String> initialValues = const {},
}) async {
  SharedPreferences.setMockInitialValues(initialValues);
  final storage = AppStorage(
    await SharedPreferences.getInstance(),
    const FlutterSecureStorage(),
  );
  return _DiscoverApiClient(storage, catalogs, discover);
}

Map<String, dynamic> _account(String id, String type) => {
      'id': id,
      'type': type,
      'name': id,
      'handle': id,
      'avatarUrl': null,
      'followerCount': 1,
    };

Map<String, dynamic> _discoverPayload({
  List<Map<String, dynamic>> users = const [],
  List<Map<String, dynamic>> merchants = const [],
  List<Map<String, dynamic>> businesses = const [],
}) => {'users': users, 'merchants': merchants, 'businesses': businesses};

Future<void> _openDiscover(WidgetTester tester) async {
  await tester.tap(find.byWidgetPredicate(
    (widget) => widget is Tooltip && widget.message == 'Discover',
  ));
  await tester.pump();
  await tester.pump(const Duration(milliseconds: 50));
  await tester.pump(const Duration(milliseconds: 50));
}

void main() {
  testWidgets('selector shows All first, semantic labels, icons and 48px chips', (
    tester,
  ) async {
    String? selected;
    await tester.pumpWidget(
      _SelectorHarness(
        onSelect: (slug) => selected = slug,
      ),
    );

    final chips = find.byType(ChoiceChip);
    expect(chips, findsNWidgets(5));
    expect(tester.widget<ChoiceChip>(chips.at(0)).label, isA<Text>());
    expect(
      (tester.widget<ChoiceChip>(chips.at(0)).label as Text).data,
      'All',
    );
    expect(
      (tester.widget<ChoiceChip>(chips.at(1)).label as Text).data,
      'Restaurants',
    );
    expect(
      (tester.widget<ChoiceChip>(chips.at(2)).label as Text).data,
      'Pharmacy',
    );
    expect(find.bySemanticsLabel('Catalog: Pharmacy'), findsOneWidget);
    expect(
      tester.widget<Icon>(find.descendant(
        of: find.byKey(const ValueKey('discover-catalog-chip-pharmacy')),
        matching: find.byIcon(Icons.local_pharmacy_rounded),
      )),
      isNotNull,
    );
    expect(
      tester.widget<Icon>(find.descendant(
        of: find.byKey(const ValueKey('discover-catalog-chip-new-catalog')),
        matching: find.byIcon(Icons.storefront_rounded),
      )),
      isNotNull,
    );
    expect(
      tester.getSize(
        find.byKey(const ValueKey('discover-catalog-chip-pharmacy')),
      ).height,
      greaterThanOrEqualTo(48),
    );

    await tester.tap(find.byKey(const ValueKey('discover-catalog-chip-pharmacy')));
    await tester.pumpAndSettle();
    expect(selected, 'pharmacy');
    await tester.tap(find.byKey(const ValueKey('discover-catalog-chip-pharmacy')));
    await tester.pumpAndSettle();
    expect(selected, null);
  });

  testWidgets('selector renders skeletons and a retry action for failed loads', (
    tester,
  ) async {
    var retries = 0;
    await tester.pumpWidget(_SelectorHarness(loading: true));
    expect(find.byType(SkeletonBox), findsWidgets);
    expect(find.bySemanticsLabel('Loading catalogs…'), findsOneWidget);

    await tester.pumpWidget(
      _SelectorHarness(
        loading: false,
        error: 'offline',
        onRetry: () => retries++,
      ),
    );
    expect(find.text('Could not load catalogs.'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('discover-catalog-retry')));
    expect(retries, 1);
  });

  testWidgets('Discover tab filters by catalog, combines search, and toggles back to All', (
    tester,
  ) async {
    final client = await _client(
      catalogs: [
        {'slug': 'pharmacy', 'displayName': 'Pharmacy', 'merchantCount': 1},
        {'slug': 'restaurant', 'displayName': 'Restaurants', 'merchantCount': 2},
        {'slug': 'empty', 'displayName': 'Empty', 'merchantCount': 0},
      ],
      discover: (path) {
        if (path.contains('catalog=pharmacy')) {
          return _discoverPayload(
            merchants: [_account('pharma-one', 'merchant')],
            businesses: [_account('org-one', 'business')],
          );
        }
        return _discoverPayload(
          users: [_account('person-one', 'user')],
          merchants: [_account('shop-one', 'merchant')],
          businesses: [_account('org-one', 'business')],
        );
      },
    );

    await tester.pumpWidget(
      MaterialApp(home: Scaffold(body: SocialScreen(client: client))),
    );
    await tester.pumpAndSettle();
    await _openDiscover(tester);

    expect(
      find.byKey(const ValueKey('discover-catalog-chip-empty')),
      findsNothing,
    );
    expect(
      find.byKey(const ValueKey('discover-catalog-chip-pharmacy')),
      findsOneWidget,
    );
    expect(client.requests, contains('/v1/catalog-categories'));
    expect(
      client.requests,
      contains('/v1/social/discover?limit=20&q='),
    );
    expect(find.text('People'), findsOneWidget);
    expect(find.text('Merchants'), findsOneWidget);
    expect(find.text('person-one'), findsOneWidget);

    await tester.tap(
      find.byKey(const ValueKey('discover-catalog-chip-pharmacy')),
    );
    await tester.pumpAndSettle();

    expect(
      client.requests,
      contains('/v1/social/discover?limit=20&q=&catalog=pharmacy'),
    );
    expect(find.text('People'), findsNothing);
    expect(find.text('pharma-one'), findsOneWidget);
    expect(find.text('org-one'), findsOneWidget);
    final merchantIndex = tester.getTopLeft(find.text('Merchants')).dy;
    final organizationIndex = tester.getTopLeft(find.text('Organizations')).dy;
    expect(merchantIndex, lessThan(organizationIndex));
    expect(client.storage.discoverCatalog, 'pharmacy');

    await tester.enterText(find.byType(TextField), 'pharma');
    await tester.testTextInput.receiveAction(TextInputAction.search);
    await tester.pumpAndSettle();
    expect(
      client.requests,
      contains('/v1/social/discover?limit=20&q=pharma&catalog=pharmacy'),
    );

    await tester.tap(
      find.byKey(const ValueKey('discover-catalog-chip-pharmacy')),
    );
    await tester.pumpAndSettle();
    expect(client.storage.discoverCatalog, isNull);
    expect(
      client.requests,
      contains('/v1/social/discover?limit=20&q=pharma'),
    );
  });

  testWidgets('Discover tab restores valid saved catalog and resets stale ones', (
    tester,
  ) async {
    final client = await _client(
      catalogs: [
        {'slug': 'pharmacy', 'displayName': 'Pharmacy', 'merchantCount': 1},
      ],
      discover: (path) => _discoverPayload(),
      initialValues: {'delivery.discover_catalog.v1': 'pharmacy'},
    );

    await tester.pumpWidget(
      MaterialApp(home: Scaffold(body: SocialScreen(client: client))),
    );
    await tester.pumpAndSettle();
    await _openDiscover(tester);

    expect(client.storage.discoverCatalog, 'pharmacy');
    expect(
      client.requests,
      contains('/v1/social/discover?limit=20&q=&catalog=pharmacy'),
    );

    client.catalogs.removeWhere((row) => row['slug'] == 'pharmacy');
    await tester.drag(find.byType(RefreshIndicator), const Offset(0, 200));
    await tester.pumpAndSettle();

    expect(client.storage.discoverCatalog, isNull);
    expect(
      client.requests,
      contains('/v1/social/discover?limit=20&q='),
    );
  });

  testWidgets('Discover tab shows empty state with clear filter and retry on failure', (
    tester,
  ) async {
    final client = await _client(
      catalogs: [
        {'slug': 'pharmacy', 'displayName': 'Pharmacy', 'merchantCount': 1},
      ],
      discover: (path) => _discoverPayload(),
    );

    await tester.pumpWidget(
      MaterialApp(home: Scaffold(body: SocialScreen(client: client))),
    );
    await tester.pumpAndSettle();
    await _openDiscover(tester);

    await tester.tap(
      find.byKey(const ValueKey('discover-catalog-chip-pharmacy')),
    );
    await tester.pumpAndSettle();
    expect(find.text('No merchants in this catalog.'), findsOneWidget);
    expect(find.byKey(const ValueKey('discover-clear-filter')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('discover-clear-filter')));
    await tester.pumpAndSettle();
    expect(client.storage.discoverCatalog, isNull);
    expect(find.byKey(const ValueKey('discover-clear-filter')), findsNothing);

    client.failDiscover = true;
    await tester.tap(
      find.byKey(const ValueKey('discover-catalog-chip-pharmacy')),
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('discover-results-retry')), findsOneWidget);
    client.failDiscover = false;
    await tester.tap(find.byKey(const ValueKey('discover-results-retry')));
    await tester.pumpAndSettle();
    expect(find.text('No merchants in this catalog.'), findsOneWidget);
  });

  testWidgets('Discover catalog labels follow Amharic localization', (tester) async {
    final client = await _client(
      catalogs: [
        {'slug': 'pharmacy', 'displayName': 'Pharmacy', 'merchantCount': 1},
      ],
      discover: (path) => _discoverPayload(),
    );

    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('am'),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: Scaffold(body: SocialScreen(client: client)),
      ),
    );
    await tester.pumpAndSettle();
    await _openDiscover(tester);

    expect(
      (tester.widget<ChoiceChip>(
        find.byKey(const ValueKey('discover-catalog-chip-all')),
      ).label as Text).data,
      'ሁሉም',
    );
    expect(find.bySemanticsLabel('ካታሎግ፦ Pharmacy'), findsOneWidget);
  });
}

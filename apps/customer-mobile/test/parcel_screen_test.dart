import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:maplibre_gl/maplibre_gl.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:customer_mobile/app_localizations.dart';
import 'package:customer_mobile/app_storage.dart';
import 'package:customer_mobile/main.dart';
import 'package:customer_mobile/maps/map_models.dart';
import 'package:customer_mobile/parcel/parcel_helpers.dart';
import 'package:customer_mobile/parcel/parcel_screen.dart';

typedef _GetFn = Future<dynamic> Function(String path);
typedef _PostFn = Future<dynamic> Function(String path, Object? body);

class _FakeParcelClient extends ApiClient {
  _FakeParcelClient(super.storage, {required this.onGet, required this.onPost});

  final _GetFn onGet;
  final _PostFn onPost;
  final List<({String method, String path, Object? body, String? key})> calls = [];

  @override
  Future<dynamic> get(String path) {
    calls.add((method: 'GET', path: path, body: null, key: null));
    return onGet(path);
  }

  @override
  Future<dynamic> post(
    String path, [
    Object? body,
    Map<String, String>? headers,
  ]) {
    calls.add((method: 'POST', path: path, body: body, key: headers?['idempotency-key']));
    return onPost(path, body);
  }

  @override
  Future<List<Map<String, dynamic>>> listParcelDeliveryTypes() async {
    final res = await get('/v1/parcel-requests/delivery-types');
    return asList(asMap(res)['items']);
  }

  @override
  Future<Map<String, dynamic>> listParcelRequests({int limit = 20, int offset = 0}) async {
    final res = await get('/v1/parcel-requests?limit=$limit&offset=$offset');
    return asMap(res);
  }

  @override
  Future<Map<String, dynamic>> createParcelRequest(
    Map<String, dynamic> body, {
    required String idempotencyKey,
  }) async {
    final res = await post(
      '/v1/parcel-requests',
      body,
      {'idempotency-key': idempotencyKey},
    );
    return asMap(res);
  }

  @override
  Future<Map<String, dynamic>> getParcelRequest(String id) async {
    final res = await get('/v1/parcel-requests/$id');
    return asMap(res);
  }

  @override
  Future<Map<String, dynamic>> cancelParcelRequest(String id) async =>
      {'id': id, 'status': 'cancelled'};
}

class _FakeGps implements MapLocationProvider {
  @override
  Future<bool> hasGrantedPermission() async => true;

  @override
  Future<LocationFixResult> getCurrentLocation({required bool requestPermission}) async =>
      const LocationFixResult(
        status: LocationFixStatus.granted,
        position: LatLng(9.0005, 38.7860),
        accuracyMeters: 12,
      );

  @override
  Future<bool> openAppSettings() async => true;

  @override
  Future<bool> openLocationSettings() async => true;
}

Future<({AppStorage storage, _FakeParcelClient client})> _harness({
  required _GetFn onGet,
  required _PostFn onPost,
  bool signedIn = true,
}) async {
  SharedPreferences.setMockInitialValues({});
  final storage = AppStorage(
    await SharedPreferences.getInstance(),
    const FlutterSecureStorage(),
  );
  final client = _FakeParcelClient(storage, onGet: onGet, onPost: onPost);
  if (signedIn) {
    client.session = Session(
      accessToken: 'tok',
      refreshToken: 'ref',
      user: {'id': 'user-1'},
    );
  }
  return (storage: storage, client: client);
}

Future<({String styleJson, String styleId, bool fromCache, MapServerConfig config})>
_fakeStyleLoader({
  required ApiClient client,
  required AppStorage storage,
  required String styleId,
  bool forceRefresh = false,
}) async => (
  styleJson: '{"version":8,"sources":{},"layers":[]}',
  styleId: styleId,
  fromCache: true,
  config: MapServerConfig.fallback(),
);

void main() {
  test('normalizeParcelPhone handles Ethiopian local and international formats', () {
    expect(normalizeParcelPhone('0911234567'), '+251911234567');
    expect(normalizeParcelPhone('07 1122 3344'), '+251711223344');
    expect(normalizeParcelPhone('911234567'), '+251911234567');
    expect(normalizeParcelPhone('251911234567'), '+251911234567');
    expect(normalizeParcelPhone('+251911234567'), '+251911234567');
    expect(normalizeParcelPhone('00251911234567'), '+251911234567');
    expect(normalizeParcelPhone('12345'), isNull);
    expect(normalizeParcelPhone('   '), isNull);
  });

  test('humanizeParcelError hides raw technical messages', () {
    const l10n = AppLocalizations(Locale('en'));
    expect(
      humanizeParcelError(ApiException('SocketException failed', 0), l10n),
      l10n.parcelOfflineError,
    );
    expect(
      humanizeParcelError(ApiException('Request timed out', 0), l10n),
      l10n.parcelTimeoutError,
    );
    expect(
      humanizeParcelError(
        ApiException('bind message supplies 18 parameters, prepared requires 17', 500),
        l10n,
      ),
      l10n.parcelGenericError,
    );
    expect(
      humanizeParcelError(
        ApiException('recipientPhoneE164 must match ^\\+[1-9]', 400),
        l10n,
      ),
      l10n.parcelInvalidPhone,
    );
    expect(
      humanizeParcelError(ApiException('Please wait a moment.', 429), l10n),
      l10n.parcelRateLimitedError,
    );
  });

  test('buildParcelCreatePayload sends requestMode and omits package fields for driver_request', () {
    const pickup = AddressLocation(latitude: 9.01, longitude: 38.76, addressLine: 'Bole');
    const dropoff = AddressLocation(latitude: 9.02, longitude: 38.77, addressLine: 'Kazanchis');

    final driverPayload = buildParcelCreatePayload(
      requestMode: 'driver_request',
      pickup: pickup,
      dropoff: dropoff,
      deliveryTypeSlug: 'parcel',
      packageSize: 'large',
      recipientName: 'Ignored Name',
      recipientPhone: '',
      packageDescription: 'Ignored Box',
      notes: 'Pick me up at gate',
      mediaUploadIds: const ['u1'],
    );
    expect(driverPayload['requestMode'], 'driver_request');
    expect(driverPayload.containsKey('packageSize'), isFalse);
    expect(driverPayload.containsKey('recipientName'), isFalse);
    expect(driverPayload.containsKey('recipientPhoneE164'), isFalse);
    expect(driverPayload.containsKey('packageDescription'), isFalse);
    expect(driverPayload.containsKey('mediaUploadIds'), isFalse);
    expect(driverPayload['notes'], 'Pick me up at gate');

    final pkgPayload = buildParcelCreatePayload(
      requestMode: 'send_package',
      pickup: pickup,
      dropoff: dropoff,
      deliveryTypeSlug: 'parcel',
      packageSize: 'medium',
      recipientName: 'Abebe',
      recipientPhone: '0911223344',
      packageDescription: 'Books',
    );
    expect(pkgPayload['requestMode'], 'send_package');
    expect(pkgPayload['packageSize'], 'medium');
    expect(pkgPayload['recipientPhoneE164'], '+251911223344');
    expect(pkgPayload['packageDescription'], 'Books');
  });

  testWidgets('switching modes hides package fields and driver_request succeeds without recipient phone', (tester) async {
    await tester.binding.setSurfaceSize(const Size(430, 920));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    final createCalls = <Map<String, dynamic>>[];
    final h = await _harness(
      onGet: (path) async {
        if (path == '/v1/parcel-requests/delivery-types') {
          return {'items': [{'slug': 'parcel', 'displayName': 'Parcel'}]};
        }
        if (path == '/v1/addresses') {
          return {
            'items': [
              {
                'id': 'a1',
                'label': 'Home',
                'addressLine': 'Bole Home',
                'latitude': 9.001,
                'longitude': 38.785,
              },
              {
                'id': 'a2',
                'label': 'Work',
                'addressLine': 'Kazanchis Office',
                'latitude': 9.018,
                'longitude': 38.765,
              },
            ],
          };
        }
        if (path == '/v1/payments/parcels/methods') {
          return {'items': [{'method': 'telebirr'}]};
        }
        if (path.startsWith('/v1/parcel-requests?')) {
          return {'items': [], 'total': 0};
        }
        if (path == '/v1/parcel-requests/drv-1') {
          return {
            'id': 'drv-1',
            'status': 'quoted',
            'requestMode': 'driver_request',
            'requiresDeliveryCode': false,
            'deliveryCode': null,
            'pickup': {'addressLine': 'Kazanchis Office'},
            'dropoff': {'addressLine': 'Bole Home'},
            'estimatedPriceMinor': 8500,
            'currency': 'ETB',
          };
        }
        return {};
      },
      onPost: (path, body) async {
        if (path == '/v1/parcel-requests/quote') {
          return {
            'requestMode': (body as Map)['requestMode'],
            'distanceMeters': 3200,
            'durationSeconds': 540,
            'estimatedDurationMinutes': 9,
            'distanceProvider': 'estimate',
            'estimatedPriceMinor': 8500,
            'currency': 'ETB',
          };
        }
        if (path == '/v1/parcel-requests') {
          createCalls.add(Map<String, dynamic>.from(body as Map));
          return {
            'id': 'drv-1',
            'status': 'quoted',
            'requestMode': 'driver_request',
            'requiresDeliveryCode': false,
            'estimatedPriceMinor': 8500,
            'currency': 'ETB',
          };
        }
        return {};
      },
    );

    await tester.pumpWidget(
      MaterialApp(
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: ParcelScreen(
          client: h.client,
          locationProvider: _FakeGps(),
          styleLoader: _fakeStyleLoader,
          previewMapBuilder: (_, _, _) => const SizedBox.expand(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    // Package mode shows size cards
    expect(find.byKey(const ValueKey('parcel-size-small')), findsOneWidget);

    // Switch to Request a driver: package controls disappear
    await tester.tap(find.byKey(const ValueKey('parcel-mode-driver')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('parcel-size-small')), findsNothing);
    expect(find.byKey(const ValueKey('parcel-description-field')), findsNothing);
    expect(find.byKey(const ValueKey('parcel-driver-phone-field')), findsOneWidget);

    // Quick-pick saved addresses: first sets pickup, then auto-advances to drop-off
    await tester.tap(find.text('Home'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Work'));
    await tester.pumpAndSettle();

    // Swap button swaps pickup and drop-off labels cleanly
    await tester.tap(find.byKey(const ValueKey('parcel-swap-btn')));
    await tester.pumpAndSettle();
    expect(
      find.descendant(
        of: find.byKey(const ValueKey('parcel-from-row')),
        matching: find.text('Kazanchis Office'),
      ),
      findsOneWidget,
    );

    // Scroll to Review button and verify fee + ETA are rendered
    final reviewBtn = find.byKey(const ValueKey('parcel-review-btn'));
    await tester.scrollUntilVisible(reviewBtn, 200, scrollable: find.byType(Scrollable).first);
    await tester.pumpAndSettle();
    expect(find.textContaining('~9 min'), findsOneWidget);

    // Open Review sheet and verify "No code needed" badge
    await tester.tap(reviewBtn);
    await tester.pumpAndSettle();
    expect(find.text('No code needed'), findsOneWidget);

    // Confirm request (only 1 POST sent)
    await tester.tap(find.byKey(const ValueKey('parcel-confirm-request-btn')));
    await tester.pumpAndSettle();
    expect(createCalls.length, 1);
    expect(createCalls.first['requestMode'], 'driver_request');
    expect(createCalls.first.containsKey('recipientPhoneE164'), isFalse);
    expect(find.text('Driver requested'), findsOneWidget);
    expect(find.textContaining('No handoff code is needed'), findsOneWidget);
  });

  testWidgets('send_package normalizes local phone and displays 6-digit delivery code', (tester) async {
    await tester.binding.setSurfaceSize(const Size(430, 1200));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    final createCalls = <Map<String, dynamic>>[];
    final h = await _harness(
      onGet: (path) async {
        if (path == '/v1/parcel-requests/delivery-types') {
          return {'items': [{'slug': 'parcel', 'displayName': 'Parcel'}]};
        }
        if (path == '/v1/addresses') {
          return {
            'items': [
              {'id': 'a1', 'label': 'Home', 'addressLine': 'Bole', 'latitude': 9.001, 'longitude': 38.785},
              {'id': 'a2', 'label': 'Work', 'addressLine': 'Piassa', 'latitude': 9.032, 'longitude': 38.752},
            ],
          };
        }
        if (path == '/v1/payments/parcels/methods') {
          return {'items': [{'method': 'sandbox'}]};
        }
        if (path.startsWith('/v1/parcel-requests?')) return {'items': [], 'total': 0};
        if (path == '/v1/parcel-requests/pkg-1') {
          return {
            'id': 'pkg-1',
            'status': 'assigned',
            'requestMode': 'send_package',
            'requiresDeliveryCode': true,
            'deliveryCode': '482910',
            'pickup': {'addressLine': 'Bole'},
            'dropoff': {'addressLine': 'Piassa'},
            'estimatedPriceMinor': 5300,
            'currency': 'ETB',
          };
        }
        return {};
      },
      onPost: (path, body) async {
        if (path == '/v1/parcel-requests/quote') {
          return {
            'requestMode': 'send_package',
            'distanceMeters': 4100,
            'durationSeconds': 600,
            'estimatedDurationMinutes': 10,
            'distanceProvider': 'valhalla',
            'estimatedPriceMinor': 5300,
            'currency': 'ETB',
          };
        }
        if (path == '/v1/parcel-requests') {
          createCalls.add(Map<String, dynamic>.from(body as Map));
          return {
            'id': 'pkg-1',
            'status': 'quoted',
            'requestMode': 'send_package',
            'requiresDeliveryCode': true,
            'estimatedPriceMinor': 5300,
            'currency': 'ETB',
          };
        }
        return {};
      },
    );

    await tester.pumpWidget(
      MaterialApp(
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: ParcelScreen(
          client: h.client,
          locationProvider: _FakeGps(),
          styleLoader: _fakeStyleLoader,
          previewMapBuilder: (_, _, _) => const SizedBox.expand(),
        ),
      ),
    );
    await tester.pumpAndSettle();

    await tester.tap(find.text('Home'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Work'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('parcel-size-medium')));
    await tester.pumpAndSettle();

    final listScroll = find.byType(Scrollable).first;
    await tester.scrollUntilVisible(find.byKey(const ValueKey('parcel-recipient-name-field')), 180, scrollable: listScroll);
    await tester.enterText(find.byKey(const ValueKey('parcel-recipient-name-field')), 'Abebe');
    await tester.enterText(find.byKey(const ValueKey('parcel-recipient-phone-field')), '0911223344');

    await tester.scrollUntilVisible(find.byKey(const ValueKey('parcel-description-field')), 180, scrollable: listScroll);
    await tester.enterText(find.byKey(const ValueKey('parcel-description-field')), 'Gift box');

    final reviewBtn = find.byKey(const ValueKey('parcel-review-btn'));
    await tester.scrollUntilVisible(reviewBtn, 200, scrollable: listScroll);
    await tester.tap(reviewBtn);
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const ValueKey('parcel-confirm-request-btn')));
    await tester.pumpAndSettle();

    expect(createCalls.length, 1);
    expect(createCalls.first['requestMode'], 'send_package');
    expect(createCalls.first['packageSize'], 'medium');
    expect(createCalls.first['recipientPhoneE164'], '+251911223344');
    expect(find.text('482910'), findsOneWidget);
  });

  testWidgets('recent tab shows cards and dark Amharic mode renders with 48px touch targets', (tester) async {
    await tester.binding.setSurfaceSize(const Size(360, 780));
    addTearDown(() => tester.binding.setSurfaceSize(null));

    final h = await _harness(
      onGet: (path) async {
        if (path == '/v1/parcel-requests/delivery-types') {
          return {'items': [{'slug': 'parcel', 'displayName': 'Parcel'}]};
        }
        if (path == '/v1/addresses') return {'items': []};
        if (path == '/v1/payments/parcels/methods') return {'items': []};
        if (path.startsWith('/v1/parcel-requests?')) {
          return {
            'items': [
              {
                'id': 'p1',
                'status': 'delivered',
                'requestMode': 'driver_request',
                'pickupAddressLine': 'ቦሌ',
                'dropoffAddressLine': 'ካዛንቺስ',
                'estimatedPriceMinor': 9000,
                'currency': 'ETB',
                'createdAt': '2026-12-29T09:00:00Z',
              },
            ],
            'total': 1,
          };
        }
        return {};
      },
      onPost: (_, _) async => {},
    );

    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('am'),
        theme: ThemeData(brightness: Brightness.dark, useMaterial3: true),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: MediaQuery(
          data: const MediaQueryData(
            size: Size(360, 780),
            textScaler: TextScaler.linear(1.4),
          ),
          child: ParcelScreen(
            client: h.client,
            locationProvider: _FakeGps(),
            styleLoader: _fakeStyleLoader,
            previewMapBuilder: (_, _, _) => const SizedBox.expand(),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(tester.takeException(), isNull);
    expect(tester.getSize(find.byKey(const ValueKey('parcel-mode-package'))).height, greaterThanOrEqualTo(48));
    expect(tester.getSize(find.byKey(const ValueKey('parcel-mode-driver'))).height, greaterThanOrEqualTo(48));

    // Switch to Recent requests tab
    await tester.tap(find.text('የቅርብ ጊዜ'));
    await tester.pumpAndSettle();
    expect(find.textContaining('ቦሌ → ካዛንቺስ'), findsOneWidget);
  });
}

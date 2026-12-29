import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:maplibre_gl/maplibre_gl.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:customer_mobile/account/address_map_picker.dart';
import 'package:customer_mobile/app_localizations.dart';
import 'package:customer_mobile/app_storage.dart';
import 'package:customer_mobile/main.dart';
import 'package:customer_mobile/maps/map_models.dart';
import 'package:customer_mobile/maps/map_picker_controller.dart';

typedef FakeHandler = Future<dynamic> Function(String path);

class _FakeMapApiClient extends ApiClient {
  _FakeMapApiClient(super.storage, this.handler);

  final FakeHandler handler;
  final List<String> getCalls = [];

  @override
  Future<dynamic> get(String path) async {
    getCalls.add(path);
    return handler(path);
  }
}

class _FakeLocationProvider implements MapLocationProvider {
  _FakeLocationProvider({
    this.granted = false,
    this.fix = const LocationFixResult(
      status: LocationFixStatus.granted,
      position: LatLng(9.005, 38.775),
      accuracyMeters: 18,
    ),
  });

  bool granted;
  LocationFixResult fix;
  int requests = 0;

  @override
  Future<bool> hasGrantedPermission() async => granted;

  @override
  Future<LocationFixResult> getCurrentLocation({required bool requestPermission}) async {
    requests++;
    return fix;
  }

  @override
  Future<bool> openAppSettings() async => true;

  @override
  Future<bool> openLocationSettings() async => true;
}

class _FakeMapHandle {
  void Function(bool isUserGesture)? onCameraMoveStarted;
  void Function(CameraPosition position)? onCameraMove;
  void Function(LatLng? target)? onCameraIdle;
  void Function(LatLng coordinates)? onMapClick;
  void Function(LatLng coordinates)? onMapLongClick;
  VoidCallback? onStyleLoaded;
}

Future<({AppStorage storage, _FakeMapApiClient client})> _makeHarness(
  FakeHandler handler, {
  Map<String, Object> prefs = const {},
}) async {
  SharedPreferences.setMockInitialValues(prefs);
  final storage = AppStorage(
    await SharedPreferences.getInstance(),
    const FlutterSecureStorage(),
  );
  return (storage: storage, client: _FakeMapApiClient(storage, handler));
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
  test('pure geo helpers format distance, round coords, build polygons and rank results', () {
    expect(formatMapDistance(240), '240 m');
    expect(formatMapDistance(1460), '1.5 km');
    expect(formatMapDistance(12400), '12 km');
    expect(roundCoordKey(9.01924, 38.75781), '9.0192:38.7578');

    final circle = buildAccuracyCircleGeoJson(const LatLng(9.0, 38.75), 50);
    final features = circle['features'] as List;
    expect(features.length, 1);

    final markers = buildMarkersGeoJson(const [
      MapMarkerData(id: 'm1', kind: 'merchant', latitude: 9.01, longitude: 38.76, label: 'Cafe'),
    ]);
    expect((markers['features'] as List).length, 1);

    final ranked = rankAndMergePlaceResults(
      query: 'bole',
      reference: const LatLng(9.0, 38.78),
      candidates: const [
        MapPlaceResult(
          id: 'geo-1',
          primaryText: 'Bole Road',
          secondaryText: 'Addis Ababa',
          formattedAddress: 'Bole Road, Addis Ababa',
          latitude: 9.001,
          longitude: 38.781,
          type: MapPlaceType.place,
        ),
        MapPlaceResult(
          id: 'm-1',
          primaryText: 'Bole Bakery',
          secondaryText: 'Bole',
          formattedAddress: 'Bole Bakery, Bole',
          latitude: 9.002,
          longitude: 38.782,
          type: MapPlaceType.merchant,
        ),
        MapPlaceResult(
          id: 'r-1',
          primaryText: 'Bole Gym',
          secondaryText: 'Bole',
          formattedAddress: 'Bole Gym, Bole',
          latitude: 9.003,
          longitude: 38.783,
          type: MapPlaceType.recent,
        ),
        MapPlaceResult(
          id: 's-1',
          primaryText: 'Bole Home',
          secondaryText: 'Bole',
          formattedAddress: 'Bole Home, Bole',
          latitude: 9.004,
          longitude: 38.784,
          type: MapPlaceType.savedAddress,
        ),
      ],
    );
    expect(ranked.map((e) => e.id).toList(), ['s-1', 'r-1', 'm-1', 'geo-1']);
  });

  test('MapPickerController prevents programmatic move vs camera idle drift race', () async {
    final harness = await _makeHarness((path) async {
      if (path.startsWith('/v1/maps/reverse')) {
        return {
          'provider': 'nominatim_self',
          'landmark': 'Edna Mall',
          'result': {'formattedAddress': 'Bole Medhanialem, Addis Ababa'},
        };
      }
      if (path.startsWith('/v1/zones/check')) {
        return {
          'serviceable': true,
          'zone': {'id': 'z1', 'displayName': 'Bole', 'citySlug': 'addis-ababa'},
        };
      }
      return {};
    });

    Completer<void>? moveCompleter;
    final controller = MapPickerController(
      client: harness.client,
      storage: harness.storage,
      locationProvider: _FakeLocationProvider(),
      enforceServiceZone: true,
      showNearbyMerchants: false,
      initialLatitude: 9.01,
      initialLongitude: 38.75,
      reverseDebounce: const Duration(milliseconds: 50),
      cameraMover: (target, {zoom, bearing, tilt, duration = Duration.zero}) {
        moveCompleter = Completer<void>();
        return moveCompleter!.future;
      },
    );
    addTearDown(controller.dispose);

    const place = MapPlaceResult(
      id: 'p1',
      primaryText: 'Bole Home',
      secondaryText: 'Addis Ababa',
      formattedAddress: 'Bole Home, Addis Ababa',
      latitude: 9.00050,
      longitude: 38.78600,
      type: MapPlaceType.savedAddress,
    );

    final selectFuture = controller.selectPlace(place);
    expect(controller.isProgrammaticMove, isTrue);
    // Simulate a slightly drifted idle coordinate (e.g. 2 px Web Mercator snap).
    controller.onCameraIdle(const LatLng(9.00053, 38.78604));
    moveCompleter!.complete();
    await selectFuture;

    expect(controller.selected.latitude, 9.00050);
    expect(controller.selected.longitude, 38.78600);
    expect(controller.address, 'Bole Home, Addis Ababa');
    expect(controller.isProgrammaticMove, isFalse);

    // Now simulate a genuine user drag; selected point MUST follow camera center.
    controller.onCameraMoveStarted(isUserGesture: true);
    expect(controller.isCameraMoving, isTrue);
    controller.onCameraIdle(const LatLng(9.02111, 38.76222));
    expect(controller.isCameraMoving, isFalse);
    expect(controller.selected.latitude, closeTo(9.02111, 1e-9));
    expect(controller.selected.longitude, closeTo(38.76222, 1e-9));
    // Address must NOT be wiped immediately while waiting for reverse lookup.
    expect(controller.address, 'Bole Home, Addis Ababa');
  });

  test('MapPickerController keeps last good address when reverse lookup fails and caches hits', () async {
    var reverseCalls = 0;
    var failNext = false;
    final harness = await _makeHarness((path) async {
      if (path.startsWith('/v1/maps/reverse')) {
        reverseCalls++;
        if (failNext) throw ApiException('network error', 0);
        return {
          'provider': 'nominatim_self',
          'landmark': 'Friendship Park',
          'result': {'formattedAddress': 'Kazanchis, Addis Ababa'},
        };
      }
      return {'serviceable': true, 'zone': null};
    });

    final controller = MapPickerController(
      client: harness.client,
      storage: harness.storage,
      locationProvider: _FakeLocationProvider(),
      enforceServiceZone: false,
      showNearbyMerchants: false,
      initialLatitude: 9.01800,
      initialLongitude: 38.76500,
    );
    addTearDown(controller.dispose);

    await controller.lookupPinnedAddress();
    expect(controller.address, 'Kazanchis, Addis Ababa');
    expect(controller.landmark, 'Friendship Park');
    expect(reverseCalls, 1);

    // Tiny drift within ~11 m rounded key hits cache.
    await controller.lookupPinnedAddress();
    expect(reverseCalls, 1);

    failNext = true;
    await controller.lookupPinnedAddress(force: true);
    expect(controller.address, 'Kazanchis, Addis Ababa');
    expect(controller.reverseError, 'reverse_failed');
  });

  testWidgets('full-screen picker handles tap, search without auto-confirm, and zone block', (tester) async {
    final handle = _FakeMapHandle();
    var zoneAllowed = false;
    final harness = await _makeHarness((path) async {
      if (path.startsWith('/v1/maps/search')) {
        return {
          'provider': 'local',
          'geocodingProvider': 'nominatim_self',
          'results': [
            {
              'id': 'merchant:m1',
              'primaryText': 'Bole Coffee House',
              'secondaryText': 'Cameroon Street, Bole',
              'formattedAddress': 'Bole Coffee House, Cameroon Street, Bole',
              'latitude': 9.002,
              'longitude': 38.788,
              'type': 'merchant',
              'distanceMeters': 350,
            },
          ],
        };
      }
      if (path.startsWith('/v1/maps/reverse')) {
        return {
          'provider': 'nominatim_self',
          'landmark': 'Edna Mall',
          'result': {'formattedAddress': 'Bole Medhanialem, Addis Ababa'},
        };
      }
      if (path.startsWith('/v1/zones/check')) {
        return {
          'serviceable': zoneAllowed,
          'zone': zoneAllowed
              ? {'id': 'z-bole', 'displayName': 'Bole', 'citySlug': 'addis-ababa'}
              : null,
        };
      }
      return {'results': []};
    });

    AddressLocation? poppedResult;
    await tester.pumpWidget(
      MaterialApp(
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: Builder(
          builder: (context) => Scaffold(
            body: Center(
              child: ElevatedButton(
                onPressed: () async {
                  poppedResult = await Navigator.of(context).push<AddressLocation>(
                    MaterialPageRoute(
                      builder: (_) => AddressMapPickerScreen(
                        client: harness.client,
                        savedAddresses: const [
                          {
                            'id': 'a1',
                            'label': 'Home',
                            'addressType': 'home',
                            'addressLine': 'Near Bole',
                            'latitude': 9.001,
                            'longitude': 38.785,
                            'isDefault': true,
                          },
                        ],
                        locationProvider: _FakeLocationProvider(),
                        styleLoader: _fakeStyleLoader,
                        showNearbyMerchants: false,
                        searchDebounce: const Duration(milliseconds: 50),
                        reverseDebounce: const Duration(milliseconds: 50),
                        cameraMover: (target, {zoom, bearing, tilt, duration = Duration.zero}) async {
                          handle.onCameraIdle?.call(target);
                        },
                        mapBuilder: (
                          context, {
                          required styleJson,
                          required initialCameraPosition,
                          required onMapCreated,
                          required onStyleLoaded,
                          required onCameraMoveStarted,
                          required onCameraMove,
                          required onCameraIdle,
                          required onMapClick,
                          required onMapLongClick,
                        }) {
                          handle.onCameraMoveStarted = onCameraMoveStarted;
                          handle.onCameraMove = onCameraMove;
                          handle.onCameraIdle = onCameraIdle;
                          handle.onMapClick = onMapClick;
                          handle.onMapLongClick = onMapLongClick;
                          handle.onStyleLoaded = onStyleLoaded;
                          return const SizedBox.expand();
                        },
                      ),
                    ),
                  );
                },
                child: const Text('Open'),
              ),
            ),
          ),
        ),
      ),
    );

    await tester.tap(find.text('Open'));
    await tester.pumpAndSettle();

    // Outside delivery zone initially: warning shown and confirm disabled.
    handle.onStyleLoaded?.call();
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('map-outside-zone-banner')), findsOneWidget);
    final confirmButton = tester.widget<FilledButton>(find.byKey(const ValueKey('map-confirm-btn')));
    expect(confirmButton.onPressed, isNull);

    // Search with 1 letter must NOT call API; 2+ letters debounces and searches.
    final searchField = find.byKey(const ValueKey('map-search-field'));
    await tester.tap(searchField);
    await tester.enterText(searchField, 'B');
    await tester.pump(const Duration(milliseconds: 120));
    expect(harness.client.getCalls.any((c) => c.startsWith('/v1/maps/search')), isFalse);

    zoneAllowed = true;
    await tester.enterText(searchField, 'Bo');
    await tester.pump(const Duration(milliseconds: 120));
    await tester.pumpAndSettle();
    expect(harness.client.getCalls.any((c) => c.contains('mode=autocomplete') && c.contains('limit=10')), isTrue);
    expect(find.text('Bole Coffee House'), findsOneWidget);

    // Tapping a search result moves the pin WITHOUT auto-confirming.
    await tester.tap(find.text('Bole Coffee House'));
    await tester.pumpAndSettle();
    expect(poppedResult, isNull);
    expect(find.textContaining('Bole Coffee House'), findsWidgets);
    expect(harness.storage.recentMapPlaces.length, 1);

    // Tap map to move pin and trigger reverse lookup.
    handle.onMapClick?.call(const LatLng(9.003, 38.789));
    await tester.pump(const Duration(milliseconds: 120));
    await tester.pumpAndSettle();
    expect(find.text('Bole Medhanialem, Addis Ababa'), findsOneWidget);
    expect(find.text('Near: Edna Mall'), findsOneWidget);

    // Confirm button is now enabled and pops the picked location.
    final enabledBtn = tester.widget<FilledButton>(find.byKey(const ValueKey('map-confirm-btn')));
    expect(enabledBtn.onPressed, isNotNull);
    await tester.tap(find.byKey(const ValueKey('map-confirm-btn')));
    await tester.pumpAndSettle();
    expect(poppedResult, isNotNull);
    expect(poppedResult!.latitude, closeTo(9.003, 0.0001));
    expect(poppedResult!.zoneName, 'Bole');
  });

  testWidgets('style load failure shows retry card and recovers on retry', (tester) async {
    var shouldFail = true;
    final harness = await _makeHarness((_) async => {'serviceable': true});

    await tester.pumpWidget(
      MaterialApp(
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: AddressMapPickerScreen(
          client: harness.client,
          locationProvider: _FakeLocationProvider(),
          styleLoader: ({required client, required storage, required styleId, forceRefresh = false}) async {
            if (shouldFail) throw Exception('Offline');
            return _fakeStyleLoader(
              client: client,
              storage: storage,
              styleId: styleId,
              forceRefresh: forceRefresh,
            );
          },
          mapBuilder: (
            context, {
            required styleJson,
            required initialCameraPosition,
            required onMapCreated,
            required onStyleLoaded,
            required onCameraMoveStarted,
            required onCameraMove,
            required onCameraIdle,
            required onMapClick,
            required onMapLongClick,
          }) => const SizedBox.expand(key: ValueKey('loaded-map-surface')),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(find.byKey(const ValueKey('map-style-retry-btn')), findsOneWidget);
    expect(tester.getSize(find.byKey(const ValueKey('map-style-retry-btn'))).height, greaterThanOrEqualTo(48));

    shouldFail = false;
    await tester.tap(find.byKey(const ValueKey('map-style-retry-btn')));
    await tester.pumpAndSettle();
    expect(find.byKey(const ValueKey('loaded-map-surface')), findsOneWidget);
  });

  testWidgets('Amharic dark mode renders cleanly with 48px touch targets and permission explanation', (tester) async {
    await tester.binding.setSurfaceSize(const Size(360, 780));
    addTearDown(() => tester.binding.setSurfaceSize(null));
    final location = _FakeLocationProvider(
      granted: false,
      fix: const LocationFixResult(status: LocationFixStatus.gpsDisabled),
    );
    final harness = await _makeHarness((_) async => {
      'serviceable': true,
      'zone': {'id': 'z1', 'displayName': 'ቦሌ', 'citySlug': 'addis-ababa'},
    });

    await tester.pumpWidget(
      MaterialApp(
        locale: const Locale('am'),
        theme: ThemeData(brightness: Brightness.dark, useMaterial3: true),
        localizationsDelegates: AppLocalizations.localizationsDelegates,
        supportedLocales: AppLocalizations.supportedLocales,
        home: MediaQuery(
          data: const MediaQueryData(
            size: Size(360, 780),
            textScaler: TextScaler.linear(1.5),
          ),
          child: AddressMapPickerScreen(
            client: harness.client,
            locationProvider: location,
            styleLoader: _fakeStyleLoader,
            showNearbyMerchants: false,
            mapBuilder: (
              context, {
              required styleJson,
              required initialCameraPosition,
              required onMapCreated,
              required onStyleLoaded,
              required onCameraMoveStarted,
              required onCameraMove,
              required onCameraIdle,
              required onMapClick,
              required onMapLongClick,
            }) => const SizedBox.expand(),
          ),
        ),
      ),
    );
    await tester.pumpAndSettle();

    expect(tester.takeException(), isNull);
    for (final key in const [
      ValueKey('map-layers-btn'),
      ValueKey('map-compass-btn'),
      ValueKey('map-my-location-btn'),
      ValueKey('map-confirm-btn'),
    ]) {
      final size = tester.getSize(find.byKey(key));
      expect(size.height, greaterThanOrEqualTo(48));
      expect(size.width, greaterThanOrEqualTo(48));
    }

    // Pressing My Location opens the permission explanation dialog first.
    await tester.tap(find.byKey(const ValueKey('map-my-location-btn')));
    await tester.pumpAndSettle();
    expect(find.text('አካባቢዎን ያጋሩ?'), findsOneWidget);
    await tester.tap(find.text('አካባቢ ፍቀድ'));
    await tester.pumpAndSettle();
    expect(location.requests, 1);
    // GPS off fallback message is visible.
    expect(find.textContaining('GPS'), findsWidgets);
  });
}

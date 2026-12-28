import 'package:flutter_test/flutter_test.dart';
import 'package:maplibre_gl/maplibre_gl.dart';

import 'package:courier_mobile/maps_client.dart';

void main() {
  test('mapProfileFromVehicleType maps courier vehicles to routing profiles', () {
    expect(mapProfileFromVehicleType('motorcycle'), MapProfile.motorcycle);
    expect(mapProfileFromVehicleType('bicycle'), MapProfile.bicycle);
    expect(mapProfileFromVehicleType('walking'), MapProfile.pedestrian);
    expect(mapProfileFromVehicleType('car'), MapProfile.auto);
    expect(mapProfileFromVehicleType(null), MapProfile.auto);
  });

  test('MapConfig resolves style URLs safely whether API base has /api or not', () {
    final config = MapConfig.fromJson({
      'defaultStyle': 'standard',
      'styleUrls': {'standard': '/api/v1/maps/styles/standard/style.json'},
      'capabilities': {'search': true, 'routing': true},
      'routing': {
        'provider': 'valhalla',
        'mode': 'valhalla',
        'available': true,
        'roadRouting': true,
        'detourFactor': 1.4,
      },
    });
    expect(
      config.styleUrl('https://api.example.test/api'),
      'https://api.example.test/api/v1/maps/styles/standard/style.json',
    );
    expect(config.roadRouting, isTrue);
    expect(config.routingAvailable, isTrue);
    expect(config.detourFactor, 1.4);
  });

  test('CalculatedRoute parses Valhalla GeoJSON [lng, lat] and maneuvers', () {
    final route = CalculatedRoute.fromApiJson({
      'provider': 'valhalla',
      'profile': 'motorcycle',
      'distanceMeters': 2400,
      'durationSeconds': 420,
      'geometry': {
        'type': 'LineString',
        'coordinates': [
          [38.75, 9.01],
          [38.755, 9.015],
          [38.76, 9.02],
        ],
      },
      'legs': [
        {
          'distanceMeters': 2400,
          'durationSeconds': 420,
          'maneuvers': [
            {
              'instruction': 'Head northeast.',
              'spokenInstruction': 'Head northeast.',
              'type': 1,
              'streetNames': ['Bole Rd'],
              'distanceMeters': 800,
              'durationSeconds': 140,
              'beginShapeIndex': 0,
              'endShapeIndex': 1,
            },
            {
              'instruction': 'Turn right onto Africa Ave.',
              'spokenInstruction': 'Turn right onto Africa Ave.',
              'type': 10,
              'streetNames': ['Africa Ave'],
              'distanceMeters': 1600,
              'durationSeconds': 280,
              'beginShapeIndex': 1,
              'endShapeIndex': 2,
            },
          ],
        },
      ],
      'alternatives': [],
    });

    expect(route.isRoadRoute, isTrue);
    expect(route.isEstimate, isFalse);
    expect(route.geometry.first.latitude, 9.01);
    expect(route.geometry.first.longitude, 38.75);
    expect(route.allManeuvers.length, 2);

    final progress = computeNavigationProgress(
      route: route,
      current: const LatLng(9.0125, 38.7525),
      destination: const LatLng(9.02, 38.76),
      now: DateTime.utc(2026, 12, 28, 10, 0),
    );
    expect(progress.snappedSegmentIndex, 0);
    expect(progress.completedGeometry.length, 2);
    expect(progress.remainingGeometry.length, 3);
    expect(progress.nextManeuver?.instruction, 'Turn right onto Africa Ave.');
    expect(progress.isOffRoute, isFalse);
    expect(progress.hasArrived, isFalse);
    expect(progress.remainingSeconds, greaterThan(0));
    expect(progress.etaAt.isAfter(DateTime.utc(2026, 12, 28, 10, 0)), isTrue);
  });

  test('computeNavigationProgress detects off-route and arrival states', () {
    final route = CalculatedRoute.fromApiJson({
      'provider': 'valhalla',
      'profile': 'auto',
      'distanceMeters': 1500,
      'durationSeconds': 300,
      'geometry': {
        'type': 'LineString',
        'coordinates': [
          [38.75, 9.01],
          [38.755, 9.01],
          [38.76, 9.01],
        ],
      },
      'legs': [],
      'alternatives': [],
    });

    final offRoute = computeNavigationProgress(
      route: route,
      current: const LatLng(9.013, 38.755),
      destination: const LatLng(9.01, 38.76),
    );
    expect(offRoute.isOffRoute, isTrue);
    expect(offRoute.hasArrived, isFalse);

    final arrived = computeNavigationProgress(
      route: route,
      current: const LatLng(9.0101, 38.7601),
      destination: const LatLng(9.01, 38.76),
    );
    expect(arrived.hasArrived, isTrue);
    expect(arrived.isOffRoute, isFalse);
  });

  test('MapsClient falls back to POST /v1/maps/route when older delivery route omits origin', () async {
    var postedRoute = false;
    final client = MapsClient(
      apiBaseUrl: 'https://api.example.test/api',
      get: (path) async => {
        'available': true,
        'route': {
          'provider': 'estimate',
          'profile': 'auto',
          'distanceMeters': 1000,
          'durationSeconds': 144,
          'geometry': {
            'type': 'LineString',
            'coordinates': [
              [38.74, 9.0],
              [38.76, 9.02],
            ],
          },
          'legs': [],
          'alternatives': [],
        },
      },
      post: (path, body) async {
        postedRoute = path == '/v1/maps/route';
        return {
          'provider': 'valhalla',
          'profile': 'motorcycle',
          'distanceMeters': 1850,
          'durationSeconds': 290,
          'geometry': {
            'type': 'LineString',
            'coordinates': [
              [38.75, 9.01],
              [38.755, 9.015],
              [38.76, 9.02],
            ],
          },
          'legs': [],
          'alternatives': [],
        };
      },
    );

    final route = await client.fetchDeliveryRoute(
      orderId: 'order-123',
      origin: const LatLng(9.01, 38.75),
      destination: const LatLng(9.02, 38.76),
      profile: MapProfile.motorcycle,
    );
    expect(postedRoute, isTrue);
    expect(route.isRoadRoute, isTrue);
    expect(route.distanceMeters, 1850);
  });

  test('MapsClient falls back to labelled local estimate when network fails', () async {
    final client = MapsClient(
      apiBaseUrl: 'https://api.example.test/api',
      get: (_) async => throw Exception('offline'),
      post: (_, _) async => throw Exception('offline'),
    );
    final route = await client.calculateRoute(
      locations: const [LatLng(9.01, 38.75), LatLng(9.02, 38.76)],
      profile: MapProfile.motorcycle,
    );
    expect(route.isOfflineFallback, isTrue);
    expect(route.isEstimate, isTrue);
    expect(route.distanceMeters, greaterThan(1500));
    expect(route.durationSeconds, greaterThan(0));
  });

  test('openGoogleMapsNavigation tries native Android intent then HTTPS fallback', () async {
    final launched = <Uri>[];
    final ok = await MapsClient.openGoogleMapsNavigation(
      destination: const LatLng(9.02, 38.76),
      profile: MapProfile.bicycle,
      isAndroidOverride: true,
      launcher: (uri) async {
        launched.add(uri);
        return uri.scheme == 'https';
      },
    );
    expect(ok, isTrue);
    expect(launched.length, 2);
    expect(launched.first.scheme, 'google.navigation');
    expect(launched.first.query, contains('mode=b'));
    expect(launched.last.scheme, 'https');
    expect(launched.last.queryParameters['travelmode'], 'bicycling');
    expect(launched.last.queryParameters['dir_action'], 'navigate');
    expect(launched.last.queryParameters['origin'], isNull);
  });

  test('distance and duration formatters match portal conventions', () {
    expect(formatDistanceMeters(450), '450 m');
    expect(formatDistanceMeters(2340), '2.3 km');
    expect(formatDistanceMeters(15200), '15 km');
    expect(formatDurationSeconds(40), '1 min');
    expect(formatDurationSeconds(840), '14 min');
    expect(formatDurationSeconds(3600), '1 h');
    expect(formatDurationSeconds(5400), '1 h 30 min');
    expect(formatEtaClock(DateTime(2026, 12, 28, 9, 5)), '09:05');
  });
}

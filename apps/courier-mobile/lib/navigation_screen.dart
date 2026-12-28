import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:geolocator/geolocator.dart';
import 'package:maplibre_gl/maplibre_gl.dart';

import 'app_localizations.dart';
import 'location_service.dart';
import 'main.dart';
import 'maps_client.dart';

class NavigationScreen extends StatefulWidget {
  const NavigationScreen({
    super.key,
    required this.client,
    required this.location,
    required this.title,
    this.orderId,
    this.orderStatus,
    this.vehicleType,
    this.isPickupLeg,
    this.pickupLatitude,
    this.pickupLongitude,
    this.pickupName,
    this.latitude,
    this.longitude,
    this.address,
  });

  final ApiClient client;
  final LocationService location;
  final String title;
  final String? orderId;
  final String? orderStatus;
  final String? vehicleType;
  final bool? isPickupLeg;
  final double? pickupLatitude;
  final double? pickupLongitude;
  final String? pickupName;
  final double? latitude;
  final double? longitude;
  final String? address;

  static double straightLineMeters(LatLng a, LatLng b) => haversineMeters(a, b);

  @override
  State<NavigationScreen> createState() => _NavigationScreenState();
}

class _NavigationScreenState extends State<NavigationScreen> {
  static const Duration _rerouteCooldown = Duration(seconds: 15);
  static const double _rerouteMinMoveMeters = 35;

  late final MapsClient _maps = MapsClient(
    get: widget.client.get,
    post: widget.client.post,
    apiBaseUrl: apiBaseUrl,
  );

  MapLibreMapController? _map;
  MapConfig _config = MapConfig.fallback();
  LatLng? _origin;
  LatLng? _pickup;
  LatLng? _destination;
  LatLng? _lastRouteOrigin;
  CalculatedRoute? _route;
  NavigationProgress? _progress;
  String _styleUrl = resolveAbsoluteMapStyleUrl(defaultMapStylePath, apiBaseUrl);
  String? _error;
  double? _lastHeading;
  double? _lastSpeed;
  bool _loading = true;
  bool _routing = false;
  bool _styleReady = false;
  bool _fitted = false;
  bool _following = false;
  bool _syncing = false;
  bool _syncQueued = false;
  DateTime? _lastRouteRequestAt;

  MapProfile get _profile => mapProfileFromVehicleType(widget.vehicleType);

  @override
  void initState() {
    super.initState();
    widget.location.addDisplayListener(_onLivePosition);
    _prepare();
  }

  @override
  void dispose() {
    widget.location.removeDisplayListener(_onLivePosition);
    super.dispose();
  }

  void _onLivePosition(Position position) {
    if (!mounted) return;
    final nextOrigin = LatLng(position.latitude, position.longitude);
    _lastHeading = position.heading >= 0 ? position.heading : _lastHeading;
    _lastSpeed = position.speed >= 0 ? position.speed : _lastSpeed;
    NavigationProgress? progress;
    if (_route != null && _destination != null) {
      progress = computeNavigationProgress(
        route: _route!,
        current: nextOrigin,
        destination: _destination!,
        detourFactor: _config.detourFactor,
      );
    }
    setState(() {
      _origin = nextOrigin;
      if (progress != null) _progress = progress;
    });
    unawaited(_syncMap());
    if (_following) {
      unawaited(_followCamera(nextOrigin));
    }
    _maybeReroute(nextOrigin, progress);
  }

  void _maybeReroute(LatLng nextOrigin, NavigationProgress? progress) {
    if (_routing || _destination == null) return;
    final needsInitialOriginRoute = _route == null || _lastRouteOrigin == null;
    final offRoute = progress?.isOffRoute == true;
    if (!needsInitialOriginRoute && !offRoute) return;

    final now = DateTime.now();
    if (_lastRouteRequestAt != null &&
        now.difference(_lastRouteRequestAt!) < _rerouteCooldown) {
      return;
    }
    if (_lastRouteOrigin != null &&
        haversineMeters(_lastRouteOrigin!, nextOrigin) < _rerouteMinMoveMeters) {
      return;
    }
    unawaited(_calculateRoute(silent: true));
  }

  Future<void> _prepare() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final config = await _maps.getConfig();
      if (!mounted) return;
      _config = config;
      final nextStyleUrl = config.styleUrl(apiBaseUrl);
      if (nextStyleUrl != _styleUrl) {
        _styleReady = false;
        _styleUrl = nextStyleUrl;
      }

      _pickup = widget.pickupLatitude != null && widget.pickupLongitude != null
          ? LatLng(widget.pickupLatitude!, widget.pickupLongitude!)
          : null;
      _destination = _destinationFromWidget() ?? await _maps.searchFirst(widget.address ?? '');
      if (_destination == null) {
        throw const FormatException('no_map_location');
      }
      _origin = await _currentLocation();
      if (!mounted) return;
      await _calculateRoute(silent: false, fitAfter: true);
    } catch (cause) {
      if (!mounted) return;
      final raw = cause.toString().replaceFirst('FormatException: ', '');
      _error = raw == 'no_map_location'
          ? AppLocalizations.of(context).t(
              'This stop has no usable map location.',
              'ለዚህ ማቆሚያ የሚጠቅም የካርታ ቦታ የለም።',
            )
          : raw;
    } finally {
      if (mounted) {
        setState(() => _loading = false);
        unawaited(_syncMap());
      }
    }
  }

  LatLng? _destinationFromWidget() {
    final latitude = widget.latitude;
    final longitude = widget.longitude;
    if (latitude == null || longitude == null) return null;
    return LatLng(latitude, longitude);
  }

  Future<LatLng?> _currentLocation() async {
    try {
      final position = await widget.location.currentPosition();
      _lastHeading = position.heading >= 0 ? position.heading : null;
      _lastSpeed = position.speed >= 0 ? position.speed : null;
      return LatLng(position.latitude, position.longitude);
    } catch (_) {
      return null;
    }
  }

  Future<void> _calculateRoute({
    required bool silent,
    bool fitAfter = false,
  }) async {
    final destination = _destination;
    if (destination == null || _routing) return;
    final origin = _origin;
    final start = origin ?? _pickup;
    if (start == null) {
      if (!mounted) return;
      setState(() {
        _route = null;
        _progress = null;
      });
      return;
    }
    _lastRouteRequestAt = DateTime.now();
    if (!silent && mounted) {
      setState(() => _routing = true);
    } else {
      _routing = true;
    }
    try {
      final orderId = widget.orderId;
      final CalculatedRoute calculated;
      if (orderId != null && orderId.isNotEmpty) {
        final target = widget.isPickupLeg == true
            ? 'pickup'
            : widget.isPickupLeg == false
            ? 'dropoff'
            : 'auto';
        calculated = await _maps.fetchDeliveryRoute(
          orderId: orderId,
          origin: origin,
          destination: destination,
          profile: widget.vehicleType == null ? null : _profile,
          target: target,
          alternates: 1,
          detourFactor: _config.detourFactor,
        );
      } else {
        calculated = await _maps.calculateRoute(
          locations: [start, destination],
          profile: _profile,
          alternates: 1,
          detourFactor: _config.detourFactor,
        );
      }
      if (!mounted) return;
      final progress = origin == null
          ? null
          : computeNavigationProgress(
              route: calculated,
              current: origin,
              destination: destination,
              detourFactor: _config.detourFactor,
            );
      setState(() {
        _route = calculated;
        _progress = progress;
        _lastRouteOrigin = origin;
        if (fitAfter) _fitted = false;
      });
      unawaited(_syncMap());
    } finally {
      _routing = false;
      if (mounted && !silent) {
        setState(() {});
      }
    }
  }

  Future<void> _openGoogleMapsNavigation() async {
    final destination = _destination;
    if (destination == null) return;
    final opened = await MapsClient.openGoogleMapsNavigation(
      destination: destination,
      origin: _origin,
      profile: _route?.profile ?? _profile,
    );
    if (!opened && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            AppLocalizations.of(context).t(
              'Could not open Google Maps navigation.',
              'Google Maps አቅጣጫን መክፈት አልተቻለም።',
            ),
          ),
        ),
      );
    }
  }

  Future<void> _toggleInAppNavigation() async {
    HapticFeedback.selectionClick();
    final nextFollowing = !_following;
    setState(() => _following = nextFollowing);
    if (nextFollowing) {
      if (_origin != null) {
        await _followCamera(_origin!);
      } else {
        final fetched = await _currentLocation();
        if (!mounted) return;
        if (fetched != null) {
          setState(() => _origin = fetched);
          await _calculateRoute(silent: true);
          await _followCamera(fetched);
        } else {
          setState(() => _following = false);
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(
                AppLocalizations.of(context).t(
                  'Turn on location access to follow turn-by-turn inside the app.',
                  'በመተግበሪያው ውስጥ አቅጣጫ ለመከተል የአካባቢ ፈቃድ ያብሩ።',
                ),
              ),
            ),
          );
        }
      }
    } else {
      await _fitRoute();
    }
  }

  Future<void> _followCamera(LatLng origin) async {
    final map = _map;
    if (!_styleReady || map == null) return;
    final heading = (_lastSpeed ?? 0) > 1.0 && _lastHeading != null
        ? _lastHeading!
        : (_progress?.bearingToDestinationDegrees ?? 0);
    try {
      await map.animateCamera(
        CameraUpdate.newCameraPosition(
          CameraPosition(
            target: origin,
            zoom: 16.2,
            bearing: heading,
            tilt: 38,
          ),
        ),
        duration: const Duration(milliseconds: 550),
      );
    } catch (_) {
      // Keep map usable even if a camera animation is interrupted.
    }
  }

  Future<void> _fitRoute() async {
    final map = _map;
    if (!_styleReady || map == null) return;
    final points = <LatLng>[
      ...(_route?.geometry ?? const <LatLng>[]),
      ?_pickup,
      ?_origin,
      ?_destination,
    ];
    if (points.isEmpty) return;
    await _fit(map, points);
  }

  Future<void> _syncMap() async {
    final map = _map;
    if (!_styleReady || map == null) return;
    if (_syncing) {
      _syncQueued = true;
      return;
    }
    _syncing = true;
    try {
      await map.clearLines();
      await map.clearCircles();

      final route = _route;
      if (route != null) {
        for (final alt in route.alternatives) {
          if (alt.geometry.length >= 2) {
            await map.addLine(
              LineOptions(
                geometry: alt.geometry,
                lineColor: '#7FA6C9',
                lineWidth: 3.5,
                lineOpacity: 0.55,
                lineJoin: 'round',
              ),
            );
          }
        }
      }

      final completed = _progress?.completedGeometry ?? const <LatLng>[];
      if (completed.length >= 2) {
        await map.addLine(
          LineOptions(
            geometry: completed,
            lineColor: '#78877A',
            lineWidth: 4.5,
            lineOpacity: 0.72,
            lineJoin: 'round',
          ),
        );
      }

      final remaining = _progress?.remainingGeometry.length != null &&
              _progress!.remainingGeometry.length >= 2
          ? _progress!.remainingGeometry
          : (route?.geometry ?? const <LatLng>[]);
      if (remaining.length >= 2) {
        await map.addLine(
          LineOptions(
            geometry: remaining,
            lineColor: '#143A24',
            lineWidth: 9,
            lineOpacity: 0.78,
            lineJoin: 'round',
          ),
        );
        await map.addLine(
          LineOptions(
            geometry: remaining,
            lineColor: route?.isRoadRoute == true ? '#2E9E62' : '#0B6E99',
            lineWidth: 5.5,
            lineOpacity: 0.96,
            lineJoin: 'round',
          ),
        );
      }

      if (_pickup != null &&
          (_destination == null || haversineMeters(_pickup!, _destination!) > 25)) {
        await map.addCircle(
          CircleOptions(
            geometry: _pickup,
            circleRadius: 8.5,
            circleColor: '#2F6B4F',
            circleStrokeColor: '#FFFFFF',
            circleStrokeWidth: 2.5,
          ),
        );
      }
      if (_destination != null) {
        await map.addCircle(
          CircleOptions(
            geometry: _destination,
            circleRadius: 10,
            circleColor: '#E8613D',
            circleStrokeColor: '#FFFFFF',
            circleStrokeWidth: 2.5,
          ),
        );
      }
      if (_origin != null) {
        await map.addCircle(
          CircleOptions(
            geometry: _origin,
            circleRadius: 15,
            circleColor: '#0B6E99',
            circleOpacity: 0.22,
          ),
        );
        await map.addCircle(
          CircleOptions(
            geometry: _origin,
            circleRadius: 8,
            circleColor: '#0B6E99',
            circleStrokeColor: '#FFFFFF',
            circleStrokeWidth: 2.5,
          ),
        );
      }

      if (!_fitted && !_following) {
        final focus = <LatLng>[
          ...(route?.geometry ?? const <LatLng>[]),
          ?_pickup,
          ?_origin,
          ?_destination,
        ];
        if (focus.isNotEmpty) {
          _fitted = true;
          await _fit(map, focus);
        }
      }
    } catch (_) {
      // Retain the last drawn state if a map update races with style reload.
    } finally {
      _syncing = false;
      if (_syncQueued && mounted) {
        _syncQueued = false;
        await _syncMap();
      }
    }
  }

  Future<void> _fit(MapLibreMapController map, List<LatLng> points) async {
    if (points.length == 1) {
      await map.animateCamera(
        CameraUpdate.newLatLngZoom(points.first, 15.5),
        duration: const Duration(milliseconds: 350),
      );
      return;
    }
    var south = points.first.latitude;
    var north = points.first.latitude;
    var west = points.first.longitude;
    var east = points.first.longitude;
    for (final point in points.skip(1)) {
      south = point.latitude < south ? point.latitude : south;
      north = point.latitude > north ? point.latitude : north;
      west = point.longitude < west ? point.longitude : west;
      east = point.longitude > east ? point.longitude : east;
    }
    await map.animateCamera(
      CameraUpdate.newLatLngBounds(
        LatLngBounds(
          southwest: LatLng(south, west),
          northeast: LatLng(north, east),
        ),
        left: 44,
        right: 56,
        top: 120,
        bottom: 265,
      ),
      duration: const Duration(milliseconds: 400),
    );
  }

  void _showStepsSheet() {
    final maneuvers = _route?.allManeuvers ?? const <RouteManeuver>[];
    if (maneuvers.isEmpty) return;
    final l10n = AppLocalizations.of(context);
    showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (sheetContext) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.55,
        minChildSize: 0.3,
        maxChildSize: 0.85,
        builder: (_, controller) => ListView.separated(
          controller: controller,
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
          itemCount: maneuvers.length,
          separatorBuilder: (_, _) => const Divider(height: 1),
          itemBuilder: (_, index) {
            final step = maneuvers[index];
            return ListTile(
              leading: Icon(
                _maneuverIcon(step.type),
                color: const Color(0xFF1F6A45),
              ),
              title: Text(
                step.instruction.isEmpty
                    ? l10n.t('Continue', 'ቀጥል')
                    : step.instruction,
              ),
              subtitle: step.streetNames.isEmpty
                  ? null
                  : Text(step.streetNames.join(' · ')),
              trailing: Text(
                formatDistanceMeters(step.distanceMeters),
                style: const TextStyle(fontWeight: FontWeight.w700),
              ),
            );
          },
        ),
      ),
    );
  }

  IconData _maneuverIcon(int type) {
    // Valhalla maneuver types: https://valhalla.github.io/valhalla/api/turn-by-turn/api-reference/
    switch (type) {
      case 4:
      case 5:
      case 6:
        return Icons.flag_rounded;
      case 9:
      case 10:
      case 11:
      case 12:
      case 13:
        return Icons.turn_right_rounded;
      case 14:
      case 15:
      case 16:
        return Icons.turn_left_rounded;
      case 17:
      case 18:
      case 19:
        return Icons.u_turn_left_rounded;
      case 26:
      case 27:
        return Icons.roundabout_right_rounded;
      default:
        return Icons.straight_rounded;
    }
  }

  double? get _activeDistanceMeters =>
      _progress?.remainingMeters ?? _route?.distanceMeters ?? _fallbackMeters;

  double? get _fallbackMeters {
    final reference = _origin ?? _pickup;
    if (reference == null || _destination == null) return null;
    return NavigationScreen.straightLineMeters(reference, _destination!);
  }

  int? get _activeDurationSeconds =>
      _progress?.remainingSeconds ?? _route?.durationSeconds;

  DateTime? get _activeEtaAt =>
      _progress?.etaAt ??
      _route?.etaAt ??
      (_activeDurationSeconds == null
          ? null
          : DateTime.now().add(Duration(seconds: _activeDurationSeconds!)));

  String _routeBadgeLabel(AppLocalizations l10n) {
    final route = _route;
    if (route == null) return l10n.t('Pin only', 'ቦታ ብቻ');
    if (route.isRoadRoute) return l10n.t('Road route', 'የመንገድ መስመር');
    if (route.isOfflineFallback) return l10n.t('Offline estimate', 'ከመስመር ውጭ ግምት');
    return l10n.t('Estimated route', 'የግምት መስመር');
  }

  Widget _topNavigationBanner(AppLocalizations l10n) {
    final progress = _progress;
    final route = _route;
    final next = progress?.nextManeuver;
    final arrived = progress?.hasArrived == true;
    final isEstimate = route == null || route.isEstimate;

    final IconData icon;
    final String headline;
    final String subtitle;

    if (arrived) {
      icon = Icons.flag_rounded;
      headline = l10n.t('You have arrived', 'ደርሰዋል');
      subtitle = widget.title;
    } else if (next != null && next.instruction.isNotEmpty) {
      icon = _maneuverIcon(next.type);
      headline = next.instruction;
      final turnDist = progress?.distanceToNextManeuverMeters;
      final street = next.streetNames.join(' · ');
      subtitle = [
        if (turnDist != null) formatDistanceMeters(turnDist),
        if (street.isNotEmpty) street,
      ].join(' · ');
    } else if (progress != null) {
      icon = Icons.navigation_rounded;
      headline = l10n.t(
        'Head ${progress.bearingCardinal} toward ${widget.title}',
        'ወደ ${widget.title} (${progress.bearingCardinal}) ይሂዱ',
      );
      subtitle = route?.isOfflineFallback == true
          ? l10n.t(
              'Offline estimate · live road routing unavailable',
              'ከመስመር ውጭ ግምት · ቀጥታ መንገድ አይገኝም',
            )
          : l10n.t(
              'In-app guidance · follow the route line on the map',
              'የውስጠ-መተግበሪያ መመሪያ · በካርታው ላይ መስመሩን ይከተሉ',
            );
    } else {
      icon = Icons.route_rounded;
      headline = widget.title;
      subtitle = isEstimate
          ? l10n.t(
              'Estimated route and ETA ready',
              'የግምት መስመር እና የሚደርሱበት ጊዜ ዝግጁ ነው',
            )
          : l10n.t('Road route and ETA ready', 'የመንገድ መስመር እና ጊዜ ዝግጁ ነው');
    }

    return Material(
      color: arrived ? const Color(0xFF1F6A45) : const Color(0xFF123626),
      borderRadius: BorderRadius.circular(16),
      elevation: 4,
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        child: Row(
          children: [
            Container(
              width: 40,
              height: 40,
              decoration: BoxDecoration(
                color: Colors.white.withValues(alpha: 0.14),
                borderRadius: BorderRadius.circular(12),
              ),
              child: Icon(icon, color: const Color(0xFFB6F34A), size: 22),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    headline,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      color: Colors.white,
                      fontWeight: FontWeight.w800,
                      fontSize: 14.5,
                      height: 1.2,
                    ),
                  ),
                  if (subtitle.isNotEmpty) ...[
                    const SizedBox(height: 2),
                    Text(
                      subtitle,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        color: Color(0xFFD2E7D9),
                        fontSize: 12,
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final l10n = AppLocalizations.of(context);
    final center = _destination ?? _pickup ?? defaultMapFallbackCenter;
    final route = _route;
    final distanceMeters = _activeDistanceMeters;
    final durationSeconds = _activeDurationSeconds;
    final etaAt = _activeEtaAt;
    final isEstimate = route == null || route.isEstimate;
    final prefix = isEstimate && distanceMeters != null ? '~' : '';
    final hasManeuvers = (route?.allManeuvers.length ?? 0) > 0;

    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.t('Navigate to ${widget.title}', 'ወደ ${widget.title} አምራ')),
        actions: [
          IconButton(
            tooltip: l10n.t('Recalculate route', 'መስመሩን እንደገና አስላ'),
            onPressed: _loading || _routing ? null : _prepare,
            icon: const Icon(Icons.refresh_rounded),
          ),
        ],
      ),
      body: Stack(
        children: [
          Listener(
            onPointerDown: (_) {
              if (_following) {
                setState(() => _following = false);
              }
            },
            child: MapLibreMap(
              key: ValueKey(_styleUrl),
              styleString: _styleUrl,
              initialCameraPosition: CameraPosition(target: center, zoom: 14),
              onMapCreated: (controller) => _map = controller,
              onStyleLoadedCallback: () {
                _styleReady = true;
                unawaited(_syncMap());
              },
            ),
          ),
          if (_loading || _routing)
            const Positioned(
              left: 0,
              right: 0,
              top: 0,
              child: LinearProgressIndicator(minHeight: 3),
            ),
          Positioned(
            left: 12,
            right: 12,
            top: 12,
            child: _topNavigationBanner(l10n),
          ),
          Positioned(
            right: 12,
            bottom: 240,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                FloatingActionButton.small(
                  heroTag: 'nav_fit',
                  tooltip: l10n.t('Fit route', 'ሙሉ መስመር አሳይ'),
                  backgroundColor: theme.colorScheme.surface,
                  foregroundColor: const Color(0xFF144C30),
                  onPressed: () {
                    setState(() => _following = false);
                    unawaited(_fitRoute());
                  },
                  child: const Icon(Icons.fit_screen_rounded),
                ),
                const SizedBox(height: 8),
                FloatingActionButton.small(
                  heroTag: 'nav_follow',
                  tooltip: l10n.t('Follow my location', 'አካባቢዬን ተከተል'),
                  backgroundColor: _following
                      ? const Color(0xFF1F6A45)
                      : theme.colorScheme.surface,
                  foregroundColor: _following
                      ? Colors.white
                      : const Color(0xFF144C30),
                  onPressed: () => unawaited(_toggleInAppNavigation()),
                  child: Icon(
                    _following
                        ? Icons.navigation_rounded
                        : Icons.my_location_rounded,
                  ),
                ),
                if (hasManeuvers) ...[
                  const SizedBox(height: 8),
                  FloatingActionButton.small(
                    heroTag: 'nav_steps',
                    tooltip: l10n.t('Route steps', 'የመንገድ እርምጃዎች'),
                    backgroundColor: theme.colorScheme.surface,
                    foregroundColor: const Color(0xFF144C30),
                    onPressed: _showStepsSheet,
                    child: const Icon(Icons.list_alt_rounded),
                  ),
                ],
              ],
            ),
          ),
          Positioned(
            left: 12,
            right: 12,
            bottom: 16,
            child: Card(
              elevation: 4,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                durationSeconds != null
                                    ? '$prefix${formatDurationSeconds(durationSeconds)}'
                                    : l10n.t('Calculating…', 'በማስላት ላይ…'),
                                style: theme.textTheme.headlineSmall?.copyWith(
                                  fontWeight: FontWeight.w900,
                                  color: const Color(0xFF123626),
                                  height: 1.1,
                                ),
                              ),
                              const SizedBox(height: 2),
                              Text(
                                [
                                  if (distanceMeters != null)
                                    '$prefix${formatDistanceMeters(distanceMeters)}',
                                  if (etaAt != null)
                                    '${l10n.t('ETA', 'መድረሻ')} ${formatEtaClock(etaAt)}',
                                ].join(' · '),
                                style: theme.textTheme.bodyMedium?.copyWith(
                                  fontWeight: FontWeight.w700,
                                  color: const Color(0xFF36463A),
                                ),
                              ),
                            ],
                          ),
                        ),
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 10,
                            vertical: 5,
                          ),
                          decoration: BoxDecoration(
                            color: route?.isRoadRoute == true
                                ? const Color(0xFFE4F4EA)
                                : const Color(0xFFFFF4E5),
                            borderRadius: BorderRadius.circular(999),
                          ),
                          child: Text(
                            _routeBadgeLabel(l10n),
                            style: TextStyle(
                              fontSize: 11,
                              fontWeight: FontWeight.w800,
                              color: route?.isRoadRoute == true
                                  ? const Color(0xFF144C30)
                                  : const Color(0xFF8A5200),
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 12,
                      runSpacing: 4,
                      children: [
                        _legendDot(const Color(0xFF0B6E99), l10n.t('You', 'እርስዎ')),
                        if (_pickup != null)
                          _legendDot(
                            const Color(0xFF2F6B4F),
                            widget.pickupName ?? l10n.t('Pickup', 'መነሻ'),
                          ),
                        _legendDot(const Color(0xFFE8613D), widget.title),
                      ],
                    ),
                    if (_error != null) ...[
                      const SizedBox(height: 8),
                      Text(
                        _error!,
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: theme.colorScheme.error,
                        ),
                      ),
                    ],
                    if (_origin == null && !_loading) ...[
                      const SizedBox(height: 6),
                      Text(
                        l10n.t(
                          'Live GPS is unavailable. Showing route from pickup; enable location access to navigate live.',
                          'ቀጥታ GPS አይገኝም። ከመነሻው መስመር እየታየ ነው፤ በቀጥታ ለመምራት የአካባቢ ፈቃድ ያብሩ።',
                        ),
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: const Color(0xFFB26A00),
                        ),
                      ),
                    ],
                    const SizedBox(height: 12),
                    Row(
                      children: [
                        Expanded(
                          child: OutlinedButton.icon(
                            onPressed: _destination == null
                                ? null
                                : () => unawaited(_toggleInAppNavigation()),
                            icon: Icon(
                              _following
                                  ? Icons.pause_circle_outline_rounded
                                  : Icons.route_rounded,
                            ),
                            label: Text(
                              _following
                                  ? l10n.t('Following', 'በመከተል ላይ')
                                  : l10n.t('In-app nav', 'በመተግበሪያው'),
                              overflow: TextOverflow.ellipsis,
                            ),
                            style: OutlinedButton.styleFrom(
                              minimumSize: const Size.fromHeight(48),
                              foregroundColor: const Color(0xFF144C30),
                              side: BorderSide(
                                color: _following
                                    ? const Color(0xFF1F6A45)
                                    : const Color(0xFFB6C6BC),
                                width: _following ? 2 : 1,
                              ),
                            ),
                          ),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: FilledButton.icon(
                            onPressed: _destination == null
                                ? null
                                : () {
                                    HapticFeedback.mediumImpact();
                                    unawaited(_openGoogleMapsNavigation());
                                  },
                            icon: const Icon(Icons.navigation_rounded),
                            label: Text(
                              l10n.t('Open navigation', 'አቅጣጫ ክፈት'),
                              overflow: TextOverflow.ellipsis,
                            ),
                            style: FilledButton.styleFrom(
                              minimumSize: const Size.fromHeight(48),
                              backgroundColor: const Color(0xFF1F6A45),
                            ),
                          ),
                        ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _legendDot(Color color, String label) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          width: 10,
          height: 10,
          decoration: BoxDecoration(color: color, shape: BoxShape.circle),
        ),
        const SizedBox(width: 4),
        Text(label, style: Theme.of(context).textTheme.bodySmall),
      ],
    );
  }
}

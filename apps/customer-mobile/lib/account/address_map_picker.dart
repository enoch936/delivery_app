import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:maplibre_gl/maplibre_gl.dart';

import '../app_localizations.dart';
import '../app_storage.dart';
import '../design/motion.dart';
import '../main.dart';
import '../maps/map_models.dart';
import '../maps/map_picker_controller.dart';
import '../maps/map_style_cache.dart';

export '../maps/map_models.dart'
    show
        AddressLocation,
        LocationFixResult,
        LocationFixStatus,
        MapLayerPreference,
        MapLocationProvider,
        MapMarkerData,
        MapPageMode,
        MapPlaceResult,
        MapPlaceType;

typedef MapStyleLoaderFn = Future<({String styleJson, String styleId, bool fromCache, MapServerConfig config})> Function({
  required ApiClient client,
  required AppStorage storage,
  required String styleId,
  bool forceRefresh,
});

typedef MapWidgetBuilder = Widget Function(
  BuildContext context, {
  required String styleJson,
  required CameraPosition initialCameraPosition,
  required void Function(MapLibreMapController controller) onMapCreated,
  required VoidCallback onStyleLoaded,
  required void Function(bool isUserGesture) onCameraMoveStarted,
  required void Function(CameraPosition position) onCameraMove,
  required void Function(LatLng? target) onCameraIdle,
  required void Function(LatLng coordinates) onMapClick,
  required void Function(LatLng coordinates) onMapLongClick,
});

/// Unified full-screen edge-to-edge map page used for address selection,
/// checkout pinning, parcel pickup/drop-off, live order tracking, and place preview.
class AddressMapPickerScreen extends StatefulWidget {
  const AddressMapPickerScreen({
    super.key,
    required this.client,
    this.mode = MapPageMode.picker,
    this.title,
    this.confirmLabel,
    this.initialLatitude,
    this.initialLongitude,
    this.initialAddress,
    this.savedAddresses,
    this.enforceServiceZone = true,
    this.showNearbyMerchants = true,
    this.markers = const [],
    this.initialTracking,
    this.orderId,
    this.orderStatusLabel,
    this.orderSummary,
    this.trackingStream,
    this.locationProvider,
    this.styleLoader,
    this.mapBuilder,
    this.cameraMover,
    this.searchDebounce = const Duration(milliseconds: 250),
    this.reverseDebounce = const Duration(milliseconds: 400),
    this.styleTimeout = const Duration(seconds: 10),
  });

  const AddressMapPickerScreen.orderTracking({
    super.key,
    required this.client,
    required this.orderId,
    this.initialTracking,
    this.orderStatusLabel,
    this.orderSummary,
    this.trackingStream,
    this.title,
    this.locationProvider,
    this.styleLoader,
    this.mapBuilder,
    this.cameraMover,
  }) : mode = MapPageMode.orderTracking,
       confirmLabel = null,
       initialLatitude = null,
       initialLongitude = null,
       initialAddress = null,
       savedAddresses = null,
       enforceServiceZone = false,
       showNearbyMerchants = false,
       markers = const [],
       searchDebounce = const Duration(milliseconds: 250),
       reverseDebounce = const Duration(milliseconds: 400),
       styleTimeout = const Duration(seconds: 10);

  const AddressMapPickerScreen.viewPlace({
    super.key,
    required this.client,
    required this.initialLatitude,
    required this.initialLongitude,
    this.initialAddress,
    this.title,
    this.markers = const [],
    this.locationProvider,
    this.styleLoader,
    this.mapBuilder,
    this.cameraMover,
  }) : mode = MapPageMode.viewPlace,
       confirmLabel = null,
       savedAddresses = null,
       enforceServiceZone = false,
       showNearbyMerchants = false,
       initialTracking = null,
       orderId = null,
       orderStatusLabel = null,
       orderSummary = null,
       trackingStream = null,
       searchDebounce = const Duration(milliseconds: 250),
       reverseDebounce = const Duration(milliseconds: 400),
       styleTimeout = const Duration(seconds: 10);

  final ApiClient client;
  final MapPageMode mode;
  final String? title;
  final String? confirmLabel;
  final double? initialLatitude;
  final double? initialLongitude;
  final String? initialAddress;
  final List<Map<String, dynamic>>? savedAddresses;
  final bool enforceServiceZone;
  final bool showNearbyMerchants;
  final List<MapMarkerData> markers;
  final Map<String, dynamic>? initialTracking;
  final String? orderId;
  final String? orderStatusLabel;
  final String? orderSummary;
  final Stream<Map<String, dynamic>>? trackingStream;

  // Injection points for headless widget tests
  final MapLocationProvider? locationProvider;
  final MapStyleLoaderFn? styleLoader;
  final MapWidgetBuilder? mapBuilder;
  final MapCameraMover? cameraMover;
  final Duration searchDebounce;
  final Duration reverseDebounce;
  final Duration styleTimeout;

  @override
  State<AddressMapPickerScreen> createState() => _AddressMapPickerScreenState();
}

class _AddressMapPickerScreenState extends State<AddressMapPickerScreen>
    with SingleTickerProviderStateMixin {
  static const _accuracySourceId = 'customer-user-accuracy-src';
  static const _accuracyFillLayerId = 'customer-user-accuracy-fill';
  static const _accuracyStrokeLayerId = 'customer-user-accuracy-stroke';
  static const _userDotSourceId = 'customer-user-dot-src';
  static const _userDotLayerId = 'customer-user-dot-layer';

  late final TextEditingController _searchController;
  late final FocusNode _searchFocus;
  late final AnimationController _pinDropController;
  late final Animation<double> _pinBounceOffset;
  late final MapPickerController _picker;
  late final MapLocationProvider _locationProvider;

  MapLibreMapController? _map;
  MapLayerPreference _layerPref = MapLayerPreference.auto;
  String? _styleJson;
  String? _activeStyleId;
  bool _loadingStyle = true;
  bool _styleReady = false;
  bool _styleFailed = false;
  String? _styleErrorMessage;
  Timer? _styleTimeoutTimer;
  Brightness? _lastBrightness;

  int _lastPinDropVersion = 0;
  bool _userLayersInstalled = false;
  bool _syncingOverlays = false;
  bool _overlaySyncQueued = false;
  bool _fittedInitialOrder = false;

  Map<String, dynamic>? _tracking;
  StreamSubscription<Map<String, dynamic>>? _trackingSub;
  String? _locationNotice;
  LocationFixStatus? _locationNoticeStatus;

  bool _isPickerMode = true;
  bool _isOrderMode = false;

  @override
  void initState() {
    super.initState();
    _isPickerMode = widget.mode == MapPageMode.picker;
    _isOrderMode = widget.mode == MapPageMode.orderTracking;
    _tracking = widget.initialTracking;
    _layerPref = MapLayerPreference.fromStorage(widget.client.storage.mapLayerMode);
    _locationProvider = widget.locationProvider ?? const GeolocatorMapLocationProvider();

    _searchController = TextEditingController();
    _searchFocus = FocusNode();
    _searchFocus.addListener(() {
      if (mounted) _picker.setSearchFocused(_searchFocus.hasFocus);
    });

    _pinDropController = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 340),
    );
    _pinBounceOffset = TweenSequence<double>([
      TweenSequenceItem(
        tween: Tween<double>(begin: -12, end: 0).chain(CurveTween(curve: Curves.easeIn)),
        weight: 45,
      ),
      TweenSequenceItem(
        tween: Tween<double>(begin: 0, end: -6).chain(CurveTween(curve: Curves.easeOut)),
        weight: 28,
      ),
      TweenSequenceItem(
        tween: Tween<double>(begin: -6, end: 0).chain(CurveTween(curve: Curves.bounceOut)),
        weight: 27,
      ),
    ]).animate(_pinDropController);

    _picker = MapPickerController(
      client: widget.client,
      storage: widget.client.storage,
      locationProvider: _locationProvider,
      enforceServiceZone: _isPickerMode && widget.enforceServiceZone,
      showNearbyMerchants: _isPickerMode && widget.showNearbyMerchants,
      initialLatitude: widget.initialLatitude,
      initialLongitude: widget.initialLongitude,
      initialAddress: widget.initialAddress,
      savedAddresses: widget.savedAddresses ?? const [],
      searchDebounce: widget.searchDebounce,
      reverseDebounce: widget.reverseDebounce,
      cameraMover: widget.cameraMover ?? _animateMapCamera,
      onNearbyMarkersChanged: (_) => unawaited(_syncMapOverlays()),
    );
    _picker.addListener(_handleControllerChange);
    _lastPinDropVersion = _picker.pinDropVersion;

    if (_isPickerMode && widget.savedAddresses == null) {
      unawaited(_loadSavedAddresses());
    }
    if (_isOrderMode) {
      _subscribeOrderTracking();
    }
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final brightness = Theme.of(context).brightness;
    final localeCode = Localizations.maybeLocaleOf(context)?.languageCode ?? 'en';
    if (_lastBrightness != brightness) {
      _lastBrightness = brightness;
      final desired = MapStyleCache.effectiveStyleId(_layerPref, brightness);
      if (_styleJson == null || (_layerPref == MapLayerPreference.auto && _activeStyleId != desired)) {
        unawaited(_loadStyle(desired));
      }
    }
    // Keep server-side language in sync when locale changes.
    _picker.languageCode = localeCode;
  }

  @override
  void dispose() {
    _styleTimeoutTimer?.cancel();
    _trackingSub?.cancel();
    if (_isOrderMode && widget.orderId != null && widget.orderId!.isNotEmpty) {
      widget.client.realtime.unsubscribeTracking('order', widget.orderId!);
    }
    _picker.removeListener(_handleControllerChange);
    _picker.dispose();
    _pinDropController.dispose();
    _searchController.dispose();
    _searchFocus.dispose();
    _map = null;
    super.dispose();
  }

  void _subscribeOrderTracking() {
    if (widget.trackingStream != null) {
      _trackingSub = widget.trackingStream!.listen((data) {
        if (!mounted || data.isEmpty) return;
        setState(() => _tracking = data);
        unawaited(_syncMapOverlays());
      });
      return;
    }
    final orderId = widget.orderId;
    if (orderId == null || orderId.isEmpty) return;
    widget.client.realtime.subscribeTracking('order', orderId, (data) {
      if (!mounted || data.isEmpty) return;
      setState(() => _tracking = data);
      unawaited(_syncMapOverlays());
    });
  }

  Future<void> _loadSavedAddresses() async {
    if (widget.client.session == null) return;
    try {
      final result = asMap(await widget.client.get('/v1/addresses'));
      if (!mounted) return;
      _picker.updateSavedAddresses(asList(result['items']));
    } catch (_) {
      // Picker remains usable without saved addresses.
    }
  }

  void _handleControllerChange() {
    if (!mounted) return;
    if (_picker.pinDropVersion != _lastPinDropVersion) {
      _lastPinDropVersion = _picker.pinDropVersion;
      if (!reduceMotionOf(context)) {
        _pinDropController.forward(from: 0);
      }
    }
    if (_picker.searchQuery != _searchController.text && !_searchFocus.hasFocus) {
      _searchController.value = TextEditingValue(
        text: _picker.searchQuery,
        selection: TextSelection.collapsed(offset: _picker.searchQuery.length),
      );
    }
    if (_picker.userLocation != null) {
      unawaited(_syncMapOverlays());
    }
    setState(() {});
  }

  Future<void> _loadStyle(String styleId, {bool forceRefresh = false}) async {
    final loader = widget.styleLoader ?? MapStyleCache.loadStyleJson;
    if (mounted) {
      setState(() {
        _loadingStyle = true;
        _styleFailed = false;
        _styleErrorMessage = null;
      });
    }
    try {
      final loaded = await loader(
        client: widget.client,
        storage: widget.client.storage,
        styleId: styleId,
        forceRefresh: forceRefresh,
      );
      if (!mounted) return;
      _picker.updateServerConfig(loaded.config);
      final switchingExistingMap = _map != null && _styleJson != null && _styleReady;
      _styleJson = loaded.styleJson;
      _activeStyleId = loaded.styleId;
      _styleReady = false;
      _userLayersInstalled = false;
      _startStyleTimeout();
      setState(() {
        _loadingStyle = false;
        _styleFailed = false;
      });
      if (switchingExistingMap && _map != null) {
        try {
          await _map!.setStyle(loaded.styleJson);
        } catch (_) {
          // If live style swap fails, rebuild triggers reload safely.
        }
      }
    } catch (cause) {
      if (!mounted) return;
      _styleTimeoutTimer?.cancel();
      setState(() {
        _loadingStyle = false;
        _styleFailed = true;
        _styleErrorMessage = cause.toString().replaceFirst('Exception: ', '');
      });
    }
  }

  void _startStyleTimeout() {
    _styleTimeoutTimer?.cancel();
    _styleTimeoutTimer = Timer(widget.styleTimeout, () {
      if (!mounted || _styleReady) return;
      setState(() {
        _styleFailed = true;
        _styleErrorMessage = null;
      });
    });
  }

  Future<void> _animateMapCamera(
    LatLng target, {
    double? zoom,
    double? bearing,
    double? tilt,
    Duration duration = const Duration(milliseconds: 380),
  }) async {
    final map = _map;
    if (map == null) return;
    final current = map.cameraPosition;
    final nextZoom = zoom ?? current?.zoom ?? _picker.zoom;
    final nextBearing = bearing ?? current?.bearing ?? _picker.bearing;
    final nextTilt = tilt ?? current?.tilt ?? _picker.tilt;
    await map.animateCamera(
      CameraUpdate.newCameraPosition(
        CameraPosition(
          target: target,
          zoom: nextZoom,
          bearing: nextBearing,
          tilt: nextTilt,
        ),
      ),
      duration: duration,
    );
  }

  void _onStyleLoaded() {
    _styleTimeoutTimer?.cancel();
    if (!mounted) return;
    setState(() {
      _styleReady = true;
      _styleFailed = false;
      _loadingStyle = false;
    });
    _picker.bootstrapLookups();
    unawaited(_syncMapOverlays());
  }

  Future<void> _syncMapOverlays() async {
    final map = _map;
    if (!_styleReady || map == null) return;
    if (_syncingOverlays) {
      _overlaySyncQueued = true;
      return;
    }
    _syncingOverlays = true;
    try {
      // 1) Clustered markers via style's existing `participants` GeoJSON source.
      final allMarkers = <MapMarkerData>[
        ...widget.markers,
        ..._picker.nearbyMerchants,
        ..._orderMarkers(),
      ];
      try {
        await map.setGeoJsonSource('participants', buildMarkersGeoJson(allMarkers));
      } catch (_) {}

      // 2) Delivery route polyline for order tracking mode.
      if (_isOrderMode) {
        final routePoints = _orderRoutePoints();
        try {
          await map.setGeoJsonSource('delivery-route', buildLineGeoJson(routePoints));
        } catch (_) {}
        if (!_fittedInitialOrder) {
          final fitPoints = [
            ...routePoints,
            for (final m in _orderMarkers()) m.latLng,
          ];
          if (fitPoints.isNotEmpty) {
            _fittedInitialOrder = true;
            await _fitBounds(map, fitPoints);
          }
        }
      }

      // 3) User GPS dot + accuracy circle.
      final userLoc = _picker.userLocation;
      if (userLoc != null) {
        final accuracyGeoJson = buildAccuracyCircleGeoJson(
          userLoc,
          _picker.userAccuracyMeters ?? 25,
        );
        final dotGeoJson = buildPointGeoJson(userLoc);
        if (!_userLayersInstalled) {
          await _installUserLocationLayers(map, accuracyGeoJson, dotGeoJson);
          _userLayersInstalled = true;
        } else {
          try {
            await map.setGeoJsonSource(_accuracySourceId, accuracyGeoJson);
            await map.setGeoJsonSource(_userDotSourceId, dotGeoJson);
          } catch (_) {
            _userLayersInstalled = false;
          }
        }
      }
    } finally {
      _syncingOverlays = false;
      if (_overlaySyncQueued && mounted) {
        _overlaySyncQueued = false;
        await _syncMapOverlays();
      }
    }
  }

  Future<void> _installUserLocationLayers(
    MapLibreMapController map,
    Map<String, dynamic> accuracyGeoJson,
    Map<String, dynamic> dotGeoJson,
  ) async {
    try {
      await map.addGeoJsonSource(_accuracySourceId, accuracyGeoJson);
      await map.addFillLayer(
        _accuracySourceId,
        _accuracyFillLayerId,
        const FillLayerProperties(fillColor: '#1E88E5', fillOpacity: 0.14),
      );
      await map.addLineLayer(
        _accuracySourceId,
        _accuracyStrokeLayerId,
        const LineLayerProperties(lineColor: '#1E88E5', lineWidth: 1.5, lineOpacity: 0.45),
      );
      await map.addGeoJsonSource(_userDotSourceId, dotGeoJson);
      await map.addCircleLayer(
        _userDotSourceId,
        _userDotLayerId,
        const CircleLayerProperties(
          circleRadius: 7,
          circleColor: '#1E88E5',
          circleStrokeColor: '#FFFFFF',
          circleStrokeWidth: 2.5,
        ),
      );
    } catch (_) {
      // Layers may already exist after a rapid style reload.
    }
  }

  List<MapMarkerData> _orderMarkers() {
    final tracking = _tracking;
    if (tracking == null) return const [];
    final items = <MapMarkerData>[];
    final pickup = _extractLatLng(tracking['pickup']);
    if (pickup != null) {
      items.add(MapMarkerData(
        id: 'order-pickup',
        kind: 'merchant',
        latitude: pickup.latitude,
        longitude: pickup.longitude,
        label: 'Store',
      ));
    }
    final destination = _extractLatLng(tracking['destination']);
    if (destination != null) {
      items.add(MapMarkerData(
        id: 'order-dropoff',
        kind: 'customer',
        latitude: destination.latitude,
        longitude: destination.longitude,
        label: 'You',
      ));
    }
    final courierMap = asMap(tracking['courier']);
    final courier = _extractLatLng(courierMap['location']);
    if (courier != null) {
      items.add(MapMarkerData(
        id: 'order-courier',
        kind: 'courier',
        latitude: courier.latitude,
        longitude: courier.longitude,
        label: courierMap['displayName']?.toString() ?? 'Courier',
        stale: asMap(tracking['eta'])['stale'] == true,
      ));
    }
    return items;
  }

  List<LatLng> _orderRoutePoints() {
    final rawRoute = _tracking?['route'];
    if (rawRoute is! List) return const [];
    return rawRoute.map(_extractLatLng).whereType<LatLng>().toList();
  }

  LatLng? _extractLatLng(dynamic value) {
    if (value is! Map) return null;
    final map = asMap(value);
    final lat = map['latitude'];
    final lng = map['longitude'];
    if (lat is num && lng is num) return LatLng(lat.toDouble(), lng.toDouble());
    return null;
  }

  Future<void> _fitBounds(MapLibreMapController map, List<LatLng> points) async {
    if (points.isEmpty) return;
    if (points.length == 1) {
      await _animateMapCamera(points.first, zoom: 15.5, duration: const Duration(milliseconds: 420));
      return;
    }
    var south = points.first.latitude;
    var north = points.first.latitude;
    var west = points.first.longitude;
    var east = points.first.longitude;
    for (final p in points.skip(1)) {
      if (p.latitude < south) south = p.latitude;
      if (p.latitude > north) north = p.latitude;
      if (p.longitude < west) west = p.longitude;
      if (p.longitude > east) east = p.longitude;
    }
    await map.animateCamera(
      CameraUpdate.newLatLngBounds(
        LatLngBounds(
          southwest: LatLng(south, west),
          northeast: LatLng(north, east),
        ),
        left: 56,
        right: 56,
        top: 120,
        bottom: 220,
      ),
      duration: const Duration(milliseconds: 480),
    );
  }

  Future<void> _onMyLocationPressed() async {
    final l10n = AppLocalizations.of(context);
    var alreadyGranted = await _locationProvider.hasGrantedPermission();
    if (!alreadyGranted && mounted) {
      final proceed = await showDialog<bool>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: Text(l10n.mapPermissionTitle),
          content: Text(l10n.mapPermissionBody),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext, false),
              child: Text(l10n.mapPermissionNotNow),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(dialogContext, true),
              child: Text(l10n.mapPermissionAllow),
            ),
          ],
        ),
      );
      if (proceed != true || !mounted) return;
    }
    final fix = await _picker.useCurrentLocation(requestPermission: true);
    if (!mounted) return;
    switch (fix.status) {
      case LocationFixStatus.granted:
        setState(() {
          _locationNotice = null;
          _locationNoticeStatus = null;
        });
      case LocationFixStatus.gpsDisabled:
        setState(() {
          _locationNotice = l10n.mapGpsOff;
          _locationNoticeStatus = fix.status;
        });
      case LocationFixStatus.permissionDenied:
        setState(() {
          _locationNotice = l10n.mapPermissionDenied;
          _locationNoticeStatus = fix.status;
        });
      case LocationFixStatus.permissionDeniedForever:
        setState(() {
          _locationNotice = l10n.mapPermissionPermanent;
          _locationNoticeStatus = fix.status;
        });
      case LocationFixStatus.failed:
        setState(() {
          _locationNotice = l10n.mapLocationFailed;
          _locationNoticeStatus = fix.status;
        });
    }
  }

  Future<void> _openLayerSheet() async {
    final l10n = AppLocalizations.of(context);
    final selected = await showModalBottomSheet<MapLayerPreference>(
      context: context,
      showDragHandle: true,
      builder: (sheetContext) {
        final theme = Theme.of(sheetContext);
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Padding(
                  padding: const EdgeInsets.only(left: 8, bottom: 8),
                  child: Text(
                    l10n.mapLayerTitle,
                    style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w800),
                  ),
                ),
                for (final option in [
                  (MapLayerPreference.auto, l10n.mapLayerAuto, Icons.brightness_auto_rounded),
                  (MapLayerPreference.standard, l10n.mapLayerStandard, Icons.light_mode_rounded),
                  (MapLayerPreference.dark, l10n.mapLayerDark, Icons.dark_mode_rounded),
                ])
                  ListTile(
                    minTileHeight: 52,
                    leading: Icon(option.$3),
                    title: Text(option.$2),
                    trailing: _layerPref == option.$1
                        ? Icon(Icons.check_rounded, color: theme.colorScheme.primary)
                        : null,
                    onTap: () => Navigator.pop(sheetContext, option.$1),
                  ),
              ],
            ),
          ),
        );
      },
    );
    if (selected == null || !mounted || selected == _layerPref) return;
    setState(() => _layerPref = selected);
    await widget.client.storage.setMapLayerMode(selected.storageValue);
    if (!mounted) return;
    final desired = MapStyleCache.effectiveStyleId(selected, Theme.of(context).brightness);
    if (desired != _activeStyleId) {
      await _loadStyle(desired);
    }
  }

  void _confirmSelection() {
    if (!_picker.canConfirm) return;
    HapticFeedback.lightImpact();
    Navigator.pop(context, _picker.buildSelectedLocation());
  }

  IconData _iconForPlace(MapPlaceResult place) => switch (place.type) {
    MapPlaceType.savedAddress => switch (place.category) {
      'home' => Icons.home_rounded,
      'work' => Icons.work_rounded,
      _ => Icons.bookmark_rounded,
    },
    MapPlaceType.recent => Icons.history_rounded,
    MapPlaceType.merchant => Icons.storefront_rounded,
    MapPlaceType.building => Icons.apartment_rounded,
    MapPlaceType.accessPoint => Icons.flag_rounded,
    MapPlaceType.place => Icons.place_outlined,
  };

  String _typeLabel(AppLocalizations l10n, MapPlaceType type) => switch (type) {
    MapPlaceType.savedAddress => l10n.mapTypeSaved,
    MapPlaceType.recent => l10n.mapTypeRecent,
    MapPlaceType.merchant => l10n.mapTypeMerchant,
    MapPlaceType.building => l10n.mapTypeBuilding,
    MapPlaceType.accessPoint => l10n.mapTypeAccessPoint,
    MapPlaceType.place => '',
  };

  Widget _buildMapSurface(ThemeData theme, AppLocalizations l10n) {
    final styleJson = _styleJson;
    if (_styleFailed) {
      return _StyleErrorCard(
        message: l10n.mapStyleLoadFailed,
        detail: _styleErrorMessage,
        retryLabel: l10n.mapRetry,
        onRetry: () {
          final desired = MapStyleCache.effectiveStyleId(_layerPref, theme.brightness);
          unawaited(_loadStyle(desired, forceRefresh: true));
        },
      );
    }
    if (styleJson == null || _loadingStyle) {
      return ColoredBox(
        color: theme.brightness == Brightness.dark
            ? const Color(0xFF121815)
            : const Color(0xFFEEF0E8),
        child: const Center(child: CircularProgressIndicator()),
      );
    }

    final initialCam = CameraPosition(
      target: _picker.selected,
      zoom: _picker.zoom,
    );
    final builder = widget.mapBuilder;
    if (builder != null) {
      return builder(
        context,
        styleJson: styleJson,
        initialCameraPosition: initialCam,
        onMapCreated: (controller) => _map = controller,
        onStyleLoaded: _onStyleLoaded,
        onCameraMoveStarted: (isUser) => _picker.onCameraMoveStarted(isUserGesture: isUser),
        onCameraMove: _picker.onCameraMove,
        onCameraIdle: _picker.onCameraIdle,
        onMapClick: (coords) {
          _searchFocus.unfocus();
          if (_isPickerMode) unawaited(_picker.handleMapTap(coords));
        },
        onMapLongClick: (coords) {
          _searchFocus.unfocus();
          if (_isPickerMode) unawaited(_picker.handleMapLongClick(coords));
        },
      );
    }

    return MapLibreMap(
      styleString: styleJson,
      initialCameraPosition: initialCam,
      trackCameraPosition: true,
      compassEnabled: false,
      myLocationEnabled: false,
      rotateGesturesEnabled: true,
      tiltGesturesEnabled: true,
      zoomGesturesEnabled: true,
      scrollGesturesEnabled: true,
      onMapCreated: (controller) => _map = controller,
      onStyleLoadedCallback: _onStyleLoaded,
      onCameraMoveStarted: (reason) => _picker.onCameraMoveStarted(
        isUserGesture: reason == CameraMoveReason.gesture,
      ),
      onCameraMove: _picker.onCameraMove,
      onCameraIdle: () => _picker.onCameraIdle(_map?.cameraPosition?.target),
      onMapClick: (_, coords) {
        _searchFocus.unfocus();
        if (_isPickerMode) unawaited(_picker.handleMapTap(coords));
      },
      onMapLongClick: (_, coords) {
        _searchFocus.unfocus();
        if (_isPickerMode) unawaited(_picker.handleMapLongClick(coords));
      },
    );
  }

  Widget _buildCenterPin(ThemeData theme, AppLocalizations l10n) {
    final moving = _picker.isCameraMoving;
    final reduce = reduceMotionOf(context);
    final pinColor = _picker.zoneServiceable == false && widget.enforceServiceZone
        ? theme.colorScheme.error
        : theme.colorScheme.primary;
    return Positioned.fill(
      child: IgnorePointer(
        child: Center(
          child: Semantics(
            label: l10n.mapPinSemantics,
            child: Transform.translate(
              // Anchor the pin tip precisely on the exact center coordinate.
              offset: const Offset(0, -24),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  AnimatedBuilder(
                    animation: _pinDropController,
                    builder: (context, child) {
                      final bounceY = reduce ? 0.0 : (_pinDropController.isAnimating ? _pinBounceOffset.value : 0.0);
                      return AnimatedSlide(
                        duration: reduce ? Duration.zero : const Duration(milliseconds: 140),
                        curve: Curves.easeOutCubic,
                        offset: Offset(0, moving ? -0.26 : 0),
                        child: AnimatedScale(
                          duration: reduce ? Duration.zero : const Duration(milliseconds: 140),
                          scale: moving ? 1.08 : 1.0,
                          child: Transform.translate(
                            offset: Offset(0, bounceY),
                            child: child,
                          ),
                        ),
                      );
                    },
                    child: Icon(
                      Icons.location_pin,
                      key: const ValueKey('map-center-pin'),
                      size: 50,
                      color: pinColor,
                      shadows: const [
                        Shadow(color: Colors.black38, blurRadius: 8, offset: Offset(0, 3)),
                      ],
                    ),
                  ),
                  AnimatedContainer(
                    duration: reduce ? Duration.zero : const Duration(milliseconds: 140),
                    width: moving ? 16 : 9,
                    height: moving ? 6 : 4,
                    decoration: BoxDecoration(
                      color: Colors.black.withValues(alpha: moving ? 0.16 : 0.34),
                      borderRadius: BorderRadius.circular(99),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }

  Widget _buildTopOverlay(ThemeData theme, AppLocalizations l10n, EdgeInsets padding) {
    final isDark = theme.brightness == Brightness.dark;
    final cardColor = (isDark ? const Color(0xFF19211C) : Colors.white).withValues(alpha: 0.96);
    final showResultsDropdown = _isPickerMode &&
        (_searchFocus.hasFocus ||
            _picker.searchResults.isNotEmpty ||
            _picker.searching ||
            _picker.searchError != null);

    return Positioned(
      left: 12,
      right: 12,
      top: padding.top + 8,
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Material(
            elevation: 6,
            shadowColor: Colors.black.withValues(alpha: isDark ? 0.45 : 0.16),
            color: cardColor,
            borderRadius: BorderRadius.circular(20),
            child: Container(
              constraints: const BoxConstraints(minHeight: 54),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(20),
                border: Border.all(
                  color: theme.colorScheme.outlineVariant.withValues(alpha: isDark ? 0.45 : 0.3),
                ),
              ),
              child: Row(
                children: [
                  Semantics(
                    button: true,
                    label: l10n.mapBackSemantics,
                    child: SizedBox(
                      width: 48,
                      height: 48,
                      child: IconButton(
                        tooltip: l10n.mapBackSemantics,
                        onPressed: () => Navigator.of(context).maybePop(),
                        icon: const Icon(Icons.arrow_back_rounded),
                      ),
                    ),
                  ),
                  if (_isPickerMode) ...[
                    Expanded(
                      child: Semantics(
                        textField: true,
                        label: l10n.mapSearchSemantics,
                        child: TextField(
                          key: const ValueKey('map-search-field'),
                          controller: _searchController,
                          focusNode: _searchFocus,
                          textInputAction: TextInputAction.search,
                          onChanged: _picker.onSearchChanged,
                          onSubmitted: (value) async {
                            final rows = await _picker.searchPlaces(value);
                            if (rows.isNotEmpty && mounted) {
                              _searchFocus.unfocus();
                              await _picker.selectPlace(rows.first);
                            }
                          },
                          decoration: InputDecoration(
                            filled: false,
                            border: InputBorder.none,
                            enabledBorder: InputBorder.none,
                            focusedBorder: InputBorder.none,
                            contentPadding: const EdgeInsets.symmetric(vertical: 14),
                            hintText: l10n.mapSearchHint,
                          ),
                        ),
                      ),
                    ),
                    if (_picker.searching)
                      const SizedBox(
                        width: 48,
                        height: 48,
                        child: Center(
                          child: SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          ),
                        ),
                      )
                    else if (_searchController.text.isNotEmpty)
                      Semantics(
                        button: true,
                        label: l10n.mapSearchClear,
                        child: SizedBox(
                          width: 48,
                          height: 48,
                          child: IconButton(
                            tooltip: l10n.mapSearchClear,
                            onPressed: () {
                              _searchController.clear();
                              _picker.clearSearch();
                            },
                            icon: const Icon(Icons.close_rounded),
                          ),
                        ),
                      )
                    else
                      const SizedBox(width: 12),
                  ] else ...[
                    Expanded(
                      child: Text(
                        widget.title ??
                            (_isOrderMode
                                ? l10n.mapOrderTrackingTitle
                                : l10n.mapViewPlaceTitle),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w800),
                      ),
                    ),
                    const SizedBox(width: 12),
                  ],
                ],
              ),
            ),
          ),
          if (showResultsDropdown) ...[
            const SizedBox(height: 6),
            _buildSearchResultsCard(theme, l10n, cardColor),
          ],
          if (_locationNotice != null) ...[
            const SizedBox(height: 8),
            _buildLocationNoticeBanner(theme, l10n),
          ],
        ],
      ),
    );
  }

  Widget _buildSearchResultsCard(ThemeData theme, AppLocalizations l10n, Color cardColor) {
    final results = _picker.searchResults;
    final query = _picker.searchQuery.trim();
    final isShort = query.length < _picker.minSearchChars;
    final hasRecents = results.any((item) => item.type == MapPlaceType.recent);
    return Material(
      elevation: 8,
      color: cardColor,
      borderRadius: BorderRadius.circular(18),
      clipBehavior: Clip.antiAlias,
      child: ConstrainedBox(
        constraints: const BoxConstraints(maxHeight: 320),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            if (_picker.searchProviderOff)
              _MiniBanner(
                icon: Icons.location_off_outlined,
                message: l10n.mapSearchProviderOff,
                color: theme.colorScheme.secondaryContainer,
                textColor: theme.colorScheme.onSecondaryContainer,
              ),
            if (_picker.searchOffline)
              _MiniBanner(
                icon: Icons.wifi_off_rounded,
                message: l10n.mapOfflineSearch,
                color: theme.colorScheme.errorContainer,
                textColor: theme.colorScheme.onErrorContainer,
                actionLabel: l10n.mapRetry,
                onAction: () => unawaited(_picker.searchPlaces(query)),
              ),
            if (isShort && results.isNotEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(14, 8, 8, 4),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        l10n.mapSavedSection,
                        style: theme.textTheme.labelMedium?.copyWith(
                          color: theme.colorScheme.onSurfaceVariant,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ),
                    if (hasRecents)
                      TextButton(
                        style: TextButton.styleFrom(minimumSize: const Size(48, 40)),
                        onPressed: () async {
                          await widget.client.storage.clearRecentMapPlaces();
                          _picker.clearSearch();
                        },
                        child: Text(l10n.mapClearRecent),
                      ),
                  ],
                ),
              ),
            if (results.isEmpty && !_picker.searching && !isShort)
              Padding(
                padding: const EdgeInsets.all(18),
                child: Text(
                  l10n.mapNoSearchResults,
                  textAlign: TextAlign.center,
                  style: theme.textTheme.bodyMedium?.copyWith(
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                ),
              )
            else if (results.isNotEmpty)
              Flexible(
                child: ListView.separated(
                  padding: const EdgeInsets.symmetric(vertical: 4),
                  shrinkWrap: true,
                  itemCount: results.length,
                  separatorBuilder: (_, _) => const Divider(height: 1, indent: 56),
                  itemBuilder: (context, index) {
                    final place = results[index];
                    final distanceText = formatMapDistance(place.distanceMeters);
                    final kindLabel = _typeLabel(l10n, place.type);
                    return Semantics(
                      button: true,
                      label: '${place.primaryText}, ${place.secondaryText}',
                      child: InkWell(
                        onTap: () {
                          _searchFocus.unfocus();
                          _searchController.text = place.primaryText;
                          unawaited(_picker.selectPlace(place));
                        },
                        child: ConstrainedBox(
                          constraints: const BoxConstraints(minHeight: 56),
                          child: Padding(
                            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                            child: Row(
                              children: [
                                Container(
                                  width: 36,
                                  height: 36,
                                  decoration: BoxDecoration(
                                    color: theme.colorScheme.primary.withValues(alpha: 0.12),
                                    borderRadius: BorderRadius.circular(10),
                                  ),
                                  child: Icon(
                                    _iconForPlace(place),
                                    size: 19,
                                    color: theme.colorScheme.primary,
                                  ),
                                ),
                                const SizedBox(width: 12),
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment: CrossAxisAlignment.start,
                                    children: [
                                      Text(
                                        place.primaryText,
                                        maxLines: 1,
                                        overflow: TextOverflow.ellipsis,
                                        style: theme.textTheme.bodyMedium?.copyWith(
                                          fontWeight: FontWeight.w700,
                                        ),
                                      ),
                                      if (place.secondaryText.isNotEmpty)
                                        Text(
                                          place.secondaryText,
                                          maxLines: 1,
                                          overflow: TextOverflow.ellipsis,
                                          style: theme.textTheme.bodySmall?.copyWith(
                                            color: theme.colorScheme.onSurfaceVariant,
                                          ),
                                        ),
                                    ],
                                  ),
                                ),
                                const SizedBox(width: 8),
                                Column(
                                  crossAxisAlignment: CrossAxisAlignment.end,
                                  mainAxisAlignment: MainAxisAlignment.center,
                                  children: [
                                    if (distanceText.isNotEmpty)
                                      Text(
                                        distanceText,
                                        style: theme.textTheme.labelSmall?.copyWith(
                                          fontWeight: FontWeight.w700,
                                        ),
                                      ),
                                    if (kindLabel.isNotEmpty)
                                      Text(
                                        kindLabel,
                                        style: theme.textTheme.labelSmall?.copyWith(
                                          color: theme.colorScheme.onSurfaceVariant,
                                        ),
                                      ),
                                  ],
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    );
                  },
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _buildLocationNoticeBanner(ThemeData theme, AppLocalizations l10n) {
    final canOpenSettings = _locationNoticeStatus == LocationFixStatus.permissionDeniedForever ||
        _locationNoticeStatus == LocationFixStatus.gpsDisabled;
    return Material(
      elevation: 4,
      color: theme.colorScheme.errorContainer,
      borderRadius: BorderRadius.circular(14),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 8, 8, 8),
        child: Row(
          children: [
            Icon(Icons.gps_off_rounded, size: 18, color: theme.colorScheme.onErrorContainer),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                _locationNotice!,
                style: theme.textTheme.bodySmall?.copyWith(
                  color: theme.colorScheme.onErrorContainer,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
            if (canOpenSettings)
              TextButton(
                style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                onPressed: () {
                  if (_locationNoticeStatus == LocationFixStatus.gpsDisabled) {
                    unawaited(_locationProvider.openLocationSettings());
                  } else {
                    unawaited(_locationProvider.openAppSettings());
                  }
                },
                child: Text(l10n.mapOpenSettings),
              ),
            SizedBox(
              width: 48,
              height: 48,
              child: IconButton(
                tooltip: l10n.mapSearchClear,
                onPressed: () => setState(() {
                  _locationNotice = null;
                  _locationNoticeStatus = null;
                }),
                icon: Icon(Icons.close_rounded, color: theme.colorScheme.onErrorContainer),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildSideControls(ThemeData theme, AppLocalizations l10n) {
    final isDark = theme.brightness == Brightness.dark;
    final bg = (isDark ? const Color(0xFF19211C) : Colors.white).withValues(alpha: 0.96);
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        _FloatingMapButton(
          key: const ValueKey('map-layers-btn'),
          backgroundColor: bg,
          semanticLabel: l10n.mapLayersSemantics,
          onPressed: _openLayerSheet,
          child: Icon(
            _layerPref == MapLayerPreference.dark
                ? Icons.dark_mode_rounded
                : _layerPref == MapLayerPreference.standard
                    ? Icons.light_mode_rounded
                    : Icons.layers_rounded,
          ),
        ),
        const SizedBox(height: 10),
        _FloatingMapButton(
          key: const ValueKey('map-compass-btn'),
          backgroundColor: bg,
          semanticLabel: l10n.mapCompassSemantics,
          onPressed: () => unawaited(_picker.resetCompass()),
          child: Transform.rotate(
            angle: -_picker.bearing * math.pi / 180,
            child: Icon(
              Icons.explore_rounded,
              color: _picker.bearing.abs() > 1
                  ? theme.colorScheme.primary
                  : theme.colorScheme.onSurface,
            ),
          ),
        ),
        if (_isOrderMode) ...[
          const SizedBox(height: 10),
          _FloatingMapButton(
            key: const ValueKey('map-fit-route-btn'),
            backgroundColor: bg,
            semanticLabel: l10n.mapFitRouteSemantics,
            onPressed: () {
              final map = _map;
              if (map == null) return;
              final pts = [
                ..._orderRoutePoints(),
                for (final m in _orderMarkers()) m.latLng,
              ];
              unawaited(_fitBounds(map, pts));
            },
            child: const Icon(Icons.fit_screen_rounded),
          ),
        ],
        const SizedBox(height: 10),
        _FloatingMapButton(
          key: const ValueKey('map-my-location-btn'),
          backgroundColor: bg,
          semanticLabel: l10n.mapMyLocationSemantics,
          onPressed: _picker.locating ? null : _onMyLocationPressed,
          child: _picker.locating
              ? const SizedBox(
                  width: 20,
                  height: 20,
                  child: CircularProgressIndicator(strokeWidth: 2),
                )
              : Icon(
                  Icons.my_location_rounded,
                  color: _picker.userLocation != null
                      ? const Color(0xFF1E88E5)
                      : theme.colorScheme.onSurface,
                ),
        ),
      ],
    );
  }

  Widget _buildBottomCard(ThemeData theme, AppLocalizations l10n) {
    final isDark = theme.brightness == Brightness.dark;
    final bg = (isDark ? const Color(0xFF19211C) : Colors.white).withValues(alpha: 0.98);
    return Material(
      elevation: 10,
      shadowColor: Colors.black.withValues(alpha: isDark ? 0.5 : 0.18),
      color: bg,
      borderRadius: BorderRadius.circular(24),
      child: Container(
        width: double.infinity,
        decoration: BoxDecoration(
          borderRadius: BorderRadius.circular(24),
          border: Border.all(
            color: theme.colorScheme.outlineVariant.withValues(alpha: isDark ? 0.45 : 0.25),
          ),
        ),
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
        child: _isOrderMode
            ? _buildOrderBottomContent(theme, l10n)
            : widget.mode == MapPageMode.viewPlace
                ? _buildViewPlaceBottomContent(theme, l10n)
                : _buildPickerBottomContent(theme, l10n),
      ),
    );
  }

  Widget _buildPickerBottomContent(ThemeData theme, AppLocalizations l10n) {
    final coords =
        '${_picker.selected.latitude.toStringAsFixed(5)}, ${_picker.selected.longitude.toStringAsFixed(5)}';
    final outsideZone = widget.enforceServiceZone && _picker.zoneServiceable == false;
    final inZone = widget.enforceServiceZone && _picker.zoneServiceable == true;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      mainAxisSize: MainAxisSize.min,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                widget.title ?? l10n.mapPinDeliveryTitle,
                style: theme.textTheme.labelLarge?.copyWith(
                  fontWeight: FontWeight.w800,
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
            ),
            if (_picker.userAccuracyMeters != null)
              Text(
                l10n.mapAccuracyLabel(_picker.userAccuracyMeters!.round()),
                style: theme.textTheme.labelSmall?.copyWith(
                  color: const Color(0xFF1E88E5),
                  fontWeight: FontWeight.w700,
                ),
              ),
          ],
        ),
        const SizedBox(height: 8),
        if (_picker.resolving) ...[
          const ShimmerBox(height: 18, width: 230, radius: 6),
          const SizedBox(height: 6),
          const ShimmerBox(height: 13, width: 150, radius: 6),
          if (_picker.address != null && _picker.address!.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(
              _picker.address!,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: theme.textTheme.bodySmall?.copyWith(
                color: theme.colorScheme.onSurfaceVariant,
              ),
            ),
          ],
        ] else ...[
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(
                Icons.location_on_rounded,
                size: 20,
                color: outsideZone ? theme.colorScheme.error : theme.colorScheme.primary,
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      (_picker.address?.isNotEmpty == true)
                          ? _picker.address!
                          : l10n.mapMoveHint,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.bodyMedium?.copyWith(
                        fontWeight: FontWeight.w700,
                        height: 1.3,
                      ),
                    ),
                    if (_picker.landmark != null && _picker.landmark!.isNotEmpty) ...[
                      const SizedBox(height: 3),
                      Text(
                        '${l10n.mapNearbyLandmark}: ${_picker.landmark!}',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: theme.colorScheme.onSurfaceVariant,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
        ],
        const SizedBox(height: 6),
        Wrap(
          spacing: 8,
          runSpacing: 4,
          alignment: WrapAlignment.spaceBetween,
          crossAxisAlignment: WrapCrossAlignment.center,
          children: [
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.pin_drop_outlined, size: 14, color: theme.colorScheme.onSurfaceVariant),
                const SizedBox(width: 4),
                Flexible(
                  child: Text(
                    coords,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: theme.textTheme.labelSmall?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                      fontFeatures: const [FontFeature.tabularFigures()],
                    ),
                  ),
                ),
              ],
            ),
            if (_picker.zoneChecking)
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const SizedBox(
                    width: 12,
                    height: 12,
                    child: CircularProgressIndicator(strokeWidth: 1.8),
                  ),
                  const SizedBox(width: 6),
                  Flexible(child: Text(l10n.mapCheckingZone, style: theme.textTheme.labelSmall)),
                ],
              )
            else if (inZone)
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  const Icon(Icons.check_circle_rounded, size: 14, color: Color(0xFF2E7D5B)),
                  const SizedBox(width: 4),
                  Flexible(
                    child: Text(
                      _picker.zoneName != null && _picker.zoneName!.isNotEmpty
                          ? l10n.mapInServiceZoneNamed(_picker.zoneName!)
                          : l10n.mapInServiceArea,
                      style: theme.textTheme.labelSmall?.copyWith(
                        color: const Color(0xFF2E7D5B),
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                ],
              ),
          ],
        ),
        if (_picker.reverseProviderOff) ...[
          const SizedBox(height: 8),
          Text(
            l10n.mapReverseProviderOff,
            style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant),
          ),
        ] else if (_picker.reverseError != null) ...[
          const SizedBox(height: 6),
          Row(
            children: [
              Expanded(
                child: Text(
                  l10n.mapReverseErrorKeepLast,
                  style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.error),
                ),
              ),
              TextButton(
                style: TextButton.styleFrom(minimumSize: const Size(48, 40)),
                onPressed: () => unawaited(_picker.lookupPinnedAddress(force: true)),
                child: Text(l10n.mapRetry),
              ),
            ],
          ),
        ],
        if (outsideZone) ...[
          const SizedBox(height: 8),
          Container(
            key: const ValueKey('map-outside-zone-banner'),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            decoration: BoxDecoration(
              color: theme.colorScheme.errorContainer,
              borderRadius: BorderRadius.circular(12),
            ),
            child: Row(
              children: [
                Icon(Icons.error_outline_rounded, size: 18, color: theme.colorScheme.onErrorContainer),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    l10n.mapOutsideServiceArea,
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.colorScheme.onErrorContainer,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ],
            ),
          ),
        ] else if (widget.enforceServiceZone && _picker.zoneError != null) ...[
          const SizedBox(height: 8),
          Row(
            children: [
              Icon(Icons.cloud_off_rounded, size: 16, color: theme.colorScheme.error),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  l10n.mapZoneCheckError,
                  style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.error),
                ),
              ),
              TextButton(
                style: TextButton.styleFrom(minimumSize: const Size(48, 40)),
                onPressed: () => unawaited(_picker.checkServiceZone(_picker.selected, force: true)),
                child: Text(l10n.mapRetry),
              ),
            ],
          ),
        ],
        const SizedBox(height: 12),
        SizedBox(
          width: double.infinity,
          height: 50,
          child: FilledButton.icon(
            key: const ValueKey('map-confirm-btn'),
            onPressed: _picker.canConfirm ? _confirmSelection : null,
            icon: const Icon(Icons.check_rounded),
            label: Text(widget.confirmLabel ?? l10n.mapConfirmLocation),
          ),
        ),
      ],
    );
  }

  Widget _buildOrderBottomContent(ThemeData theme, AppLocalizations l10n) {
    final eta = asMap(_tracking?['eta']);
    final distanceMeters = eta['distanceMeters'];
    final minEta = eta['minMinutes'];
    final maxEta = eta['maxMinutes'];
    final etaText = minEta is num && maxEta is num
        ? '${minEta.round()}–${maxEta.round()} min'
        : (distanceMeters is num ? '${(distanceMeters / 1000).toStringAsFixed(1)} km' : null);
    final markers = _orderMarkers();
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                widget.orderStatusLabel ?? l10n.mapOrderTrackingTitle,
                style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w800),
              ),
            ),
            if (etaText != null)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
                decoration: BoxDecoration(
                  color: theme.colorScheme.primary.withValues(alpha: 0.14),
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Text(
                  etaText,
                  style: theme.textTheme.labelMedium?.copyWith(
                    color: theme.colorScheme.primary,
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
          ],
        ),
        const SizedBox(height: 6),
        Text(
          markers.isEmpty
              ? l10n.mapWaitingCourier
              : (widget.orderSummary ??
                  (distanceMeters is num
                      ? '${(distanceMeters / 1000).toStringAsFixed(1)} km remaining'
                      : l10n.mapOrderTrackingTitle)),
          style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant),
        ),
        const SizedBox(height: 10),
        Wrap(
          spacing: 14,
          runSpacing: 6,
          children: [
            _LegendDot(color: const Color(0xFFB6F34A), label: l10n.mapCourierLegend),
            _LegendDot(color: const Color(0xFFF2A65A), label: l10n.mapStoreLegend),
            _LegendDot(color: const Color(0xFF6EC1E4), label: l10n.mapYouLegend),
          ],
        ),
      ],
    );
  }

  Widget _buildViewPlaceBottomContent(ThemeData theme, AppLocalizations l10n) {
    final coords =
        '${_picker.selected.latitude.toStringAsFixed(5)}, ${_picker.selected.longitude.toStringAsFixed(5)}';
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          widget.title ?? l10n.mapViewPlaceTitle,
          style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w800),
        ),
        if (_picker.address != null && _picker.address!.isNotEmpty) ...[
          const SizedBox(height: 4),
          Text(_picker.address!, style: theme.textTheme.bodyMedium),
        ],
        const SizedBox(height: 4),
        Text(
          coords,
          style: theme.textTheme.labelSmall?.copyWith(
            color: theme.colorScheme.onSurfaceVariant,
            fontFeatures: const [FontFeature.tabularFigures()],
          ),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final l10n = AppLocalizations.of(context);
    final padding = MediaQuery.paddingOf(context);
    return Scaffold(
      extendBodyBehindAppBar: true,
      resizeToAvoidBottomInset: false,
      body: Stack(
        fit: StackFit.expand,
        children: [
          _buildMapSurface(theme, l10n),
          if (_isPickerMode && !_styleFailed) _buildCenterPin(theme, l10n),
          _buildTopOverlay(theme, l10n, padding),
          Positioned(
            left: 12,
            right: 12,
            bottom: math.max(12.0, padding.bottom + 8),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                if (!_styleFailed) ...[
                  _buildSideControls(theme, l10n),
                  const SizedBox(height: 12),
                ],
                _buildBottomCard(theme, l10n),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _FloatingMapButton extends StatelessWidget {
  const _FloatingMapButton({
    super.key,
    required this.backgroundColor,
    required this.semanticLabel,
    required this.onPressed,
    required this.child,
  });

  final Color backgroundColor;
  final String semanticLabel;
  final VoidCallback? onPressed;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    final isDark = Theme.of(context).brightness == Brightness.dark;
    return Semantics(
      button: true,
      label: semanticLabel,
      child: Material(
        elevation: 5,
        shadowColor: Colors.black.withValues(alpha: isDark ? 0.45 : 0.18),
        color: backgroundColor,
        shape: const CircleBorder(),
        child: SizedBox(
          width: 48,
          height: 48,
          child: IconButton(
            tooltip: semanticLabel,
            onPressed: onPressed,
            icon: child,
          ),
        ),
      ),
    );
  }
}

class _MiniBanner extends StatelessWidget {
  const _MiniBanner({
    required this.icon,
    required this.message,
    required this.color,
    required this.textColor,
    this.actionLabel,
    this.onAction,
  });

  final IconData icon;
  final String message;
  final Color color;
  final Color textColor;
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) {
    return Container(
      color: color,
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      child: Row(
        children: [
          Icon(icon, size: 16, color: textColor),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              message,
              style: Theme.of(context).textTheme.bodySmall?.copyWith(
                color: textColor,
                fontWeight: FontWeight.w600,
              ),
            ),
          ),
          if (actionLabel != null && onAction != null)
            TextButton(
              style: TextButton.styleFrom(minimumSize: const Size(48, 40)),
              onPressed: onAction,
              child: Text(actionLabel!),
            ),
        ],
      ),
    );
  }
}

class _LegendDot extends StatelessWidget {
  const _LegendDot({required this.color, required this.label});

  final Color color;
  final String label;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          width: 10,
          height: 10,
          decoration: BoxDecoration(
            color: color,
            shape: BoxShape.circle,
            border: Border.all(color: Colors.black26, width: 1),
          ),
        ),
        const SizedBox(width: 5),
        Text(label, style: Theme.of(context).textTheme.labelSmall),
      ],
    );
  }
}

class _StyleErrorCard extends StatelessWidget {
  const _StyleErrorCard({
    required this.message,
    this.detail,
    required this.retryLabel,
    required this.onRetry,
  });

  final String message;
  final String? detail;
  final String retryLabel;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return ColoredBox(
      color: theme.colorScheme.surface,
      child: Center(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 28),
          child: Card(
            elevation: 4,
            child: Padding(
              padding: const EdgeInsets.all(20),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.map_outlined, size: 42, color: theme.colorScheme.error),
                  const SizedBox(height: 12),
                  Text(
                    message,
                    textAlign: TextAlign.center,
                    style: theme.textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w700),
                  ),
                  if (detail != null && detail!.isNotEmpty) ...[
                    const SizedBox(height: 6),
                    Text(
                      detail!,
                      textAlign: TextAlign.center,
                      maxLines: 3,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                  ],
                  const SizedBox(height: 14),
                  SizedBox(
                    height: 48,
                    child: FilledButton.icon(
                      key: const ValueKey('map-style-retry-btn'),
                      onPressed: onRetry,
                      icon: const Icon(Icons.refresh_rounded),
                      label: Text(retryLabel),
                    ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:geolocator/geolocator.dart';
import 'package:maplibre_gl/maplibre_gl.dart';
import 'package:url_launcher/url_launcher.dart';

import 'app_localizations.dart';
import 'location_service.dart';
import 'main.dart';

class NavigationScreen extends StatefulWidget {
  const NavigationScreen({
    super.key,
    required this.client,
    required this.location,
    required this.title,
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
  final double? pickupLatitude;
  final double? pickupLongitude;
  final String? pickupName;
  final double? latitude;
  final double? longitude;
  final String? address;

  static double straightLineMeters(LatLng a, LatLng b) {
    const earthRadius = 6371000.0;
    final lat1 = a.latitude * math.pi / 180;
    final lat2 = b.latitude * math.pi / 180;
    final deltaLat = (b.latitude - a.latitude) * math.pi / 180;
    final deltaLng = (b.longitude - a.longitude) * math.pi / 180;
    final h = math.sin(deltaLat / 2) * math.sin(deltaLat / 2) +
        math.cos(lat1) * math.cos(lat2) * math.sin(deltaLng / 2) *
            math.sin(deltaLng / 2);
    return 2 * earthRadius * math.asin(math.sqrt(h.clamp(0.0, 1.0)));
  }

  @override
  State<NavigationScreen> createState() => _NavigationScreenState();
}

class _NavigationScreenState extends State<NavigationScreen> {
  MapLibreMapController? _map;
  LatLng? _origin;
  LatLng? _pickup;
  LatLng? _destination;
  String _styleUrl = _absoluteStyle('/api/v1/maps/styles/standard/style.json');
  String? _error;
  bool _loading = true;
  bool _styleReady = false;
  bool _drawn = false;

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

  static String _absoluteStyle(String path) {
    final value = Uri.tryParse(path);
    if (value != null && value.hasScheme) return path;
    final base = Uri.parse(apiBaseUrl);
    return base
        .replace(
          path: path.startsWith('/') ? path : '/$path',
          query: null,
          fragment: null,
        )
        .toString();
  }

  void _onLivePosition(Position position) {
    if (!mounted) return;
    setState(() {
      _origin = LatLng(position.latitude, position.longitude);
    });
    _draw();
  }

  Future<void> _prepare() async {
    setState(() {
      _loading = true;
      _drawn = false;
      _error = null;
    });
    try {
      final config = asMap(await widget.client.get('/v1/maps/config'));
      final defaultStyle = config['defaultStyle']?.toString() ?? 'standard';
      final styles = asMap(config['styleUrls']);
      final path =
          styles[defaultStyle]?.toString() ??
          '/api/v1/maps/styles/standard/style.json';
      _styleUrl = _absoluteStyle(path);

      _pickup = widget.pickupLatitude != null && widget.pickupLongitude != null
          ? LatLng(widget.pickupLatitude!, widget.pickupLongitude!)
          : null;
      _destination = _destinationFromWidget() ?? await _geocodeAddress();
      if (_destination == null) {
        throw const FormatException('no_map_location');
      }
      _origin = await _currentLocation();
    } catch (cause) {
      if (!mounted) return;
      _error = cause.toString().replaceFirst('FormatException: ', '') == 'no_map_location'
          ? AppLocalizations.of(context).t(
              'This stop has no usable map location.',
              'ለዚህ ማቆሚያ የሚጠቅም የካርታ ቦታ የለም።',
            )
          : cause.toString().replaceFirst('FormatException: ', '');
    } finally {
      if (mounted) {
        setState(() => _loading = false);
        _draw();
      }
    }
  }

  LatLng? _destinationFromWidget() {
    final latitude = widget.latitude;
    final longitude = widget.longitude;
    if (latitude == null || longitude == null) return null;
    return LatLng(latitude, longitude);
  }

  Future<LatLng?> _geocodeAddress() async {
    final address = widget.address?.trim() ?? '';
    if (address.isEmpty) return null;
    final result = asMap(
      await widget.client.get(
        '/v1/maps/search?q=${Uri.encodeQueryComponent(address)}&limit=1',
      ),
    );
    final rows = asList(result['results']);
    if (rows.isEmpty) return null;
    final first = asMap(rows.first);
    final latitude = (first['latitude'] as num?)?.toDouble();
    final longitude = (first['longitude'] as num?)?.toDouble();
    if (latitude == null || longitude == null) return null;
    return LatLng(latitude, longitude);
  }

  Future<LatLng?> _currentLocation() async {
    try {
      final position = await widget.location.currentPosition();
      return LatLng(position.latitude, position.longitude);
    } catch (_) {
      return null;
    }
  }

  Future<void> _openExternalNavigation() async {
    final destination = _destination;
    if (destination == null) return;
    final query = <String, String>{
      'api': '1',
      'destination': '${destination.latitude},${destination.longitude}',
      'travelmode': 'driving',
      'dir_action': 'navigate',
    };
    if (_origin != null) {
      query['origin'] = '${_origin!.latitude},${_origin!.longitude}';
    }
    final uri = Uri.https('www.google.com', '/maps/dir/', query);
    try {
      final opened = await launchUrl(uri, mode: LaunchMode.externalApplication);
      if (!opened && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              AppLocalizations.of(context).t(
                'Could not open a navigation app.',
                'የአቅጣጫ መተግበሪያን መክፈት አልተቻለም።',
              ),
            ),
          ),
        );
      }
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              AppLocalizations.of(context).t(
                'Could not open a navigation app.',
                'የአቅጣጫ መተግበሪያን መክፈት አልተቻለም።',
              ),
            ),
          ),
        );
      }
    }
  }

  Future<void> _draw() async {
    final map = _map;
    if (!_styleReady || map == null || _drawn) return;
    _drawn = true;
    try {
      await map.clearLines();
      await map.clearCircles();
      if (_pickup != null) {
        await map.addCircle(
          CircleOptions(
            geometry: _pickup,
            circleRadius: 9,
            circleColor: '#2F6B4F',
            circleStrokeColor: '#FFFFFF',
            circleStrokeWidth: 2.5,
          ),
        );
      }
      if (_origin != null) {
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
      if (_destination != null) {
        await map.addCircle(
          CircleOptions(
            geometry: _destination,
            circleRadius: 9,
            circleColor: '#E8613D',
            circleStrokeColor: '#FFFFFF',
            circleStrokeWidth: 2.5,
          ),
        );
      }
      final focus = <LatLng>[
        ?_pickup,
        ?_origin,
        ?_destination,
      ];
      if (focus.isNotEmpty) await _fit(map, focus);
    } catch (_) {
      _drawn = false;
    }
  }

  Future<void> _fit(MapLibreMapController map, List<LatLng> points) async {
    if (points.length == 1) {
      await map.animateCamera(
        CameraUpdate.newLatLngZoom(points.first, 15),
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
        right: 44,
        top: 44,
        bottom: 220,
      ),
      duration: const Duration(milliseconds: 350),
    );
  }

  String _distanceLabel(AppLocalizations l10n) {
    final reference = _origin ?? _pickup;
    if (reference == null || _destination == null) {
      return l10n.t('Pin unavailable', 'ካርታ ቦታ አይገኝም');
    }
    final meters = NavigationScreen.straightLineMeters(reference, _destination!);
    if (meters < 1000) {
      return l10n.t('${meters.round()} m straight line', '${meters.round()} ሜትር ቀጥታ መስመር');
    }
    return l10n.t(
      '${(meters / 1000).toStringAsFixed(1)} km straight line',
      '${(meters / 1000).toStringAsFixed(1)} ኪሜ ቀጥታ መስመር',
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final l10n = AppLocalizations.of(context);
    final center = _destination ?? _pickup ?? const LatLng(8.9806, 38.7578);
    return Scaffold(
      appBar: AppBar(
        title: Text(l10n.t('Navigate to ${widget.title}', 'ወደ ${widget.title} አምራ')),
        actions: [
          IconButton(
            tooltip: l10n.t('Refresh location', 'አካባቢን አድስ'),
            onPressed: _loading ? null : _prepare,
            icon: const Icon(Icons.refresh_rounded),
          ),
        ],
      ),
      body: Stack(
        children: [
          MapLibreMap(
            styleString: _styleUrl,
            initialCameraPosition: CameraPosition(target: center, zoom: 14),
            onMapCreated: (controller) => _map = controller,
            onStyleLoadedCallback: () {
              _styleReady = true;
              _drawn = false;
              _draw();
            },
          ),
          if (_loading)
            const Positioned(
              left: 0,
              right: 0,
              top: 0,
              child: LinearProgressIndicator(minHeight: 3),
            ),
          Positioned(
            left: 12,
            right: 12,
            bottom: 16,
            child: Card(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 14, 16, 14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Row(
                      children: [
                        Icon(
                          Icons.near_me_rounded,
                          color: theme.colorScheme.primary,
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            _distanceLabel(l10n),
                            style: theme.textTheme.titleMedium?.copyWith(
                              fontWeight: FontWeight.w800,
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
                    const SizedBox(height: 8),
                    Text(
                      l10n.t(
                        'Your live position updates while you are online or on an active delivery.',
                        'በመስመር ላይ ወይም ገባሪ ማድረሻ ላይ ሳሉ ቀጥታ አካባቢዎ ይዘምናል።',
                      ),
                      style: theme.textTheme.bodySmall,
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
                      const SizedBox(height: 8),
                      Text(
                        l10n.t(
                          'Current location is unavailable. Enable location access to see your position live.',
                          'የአሁኑ አካባቢ አይገኝም። ቀጥታ ቦታዎን ለማየት የአካባቢ ፈቃድ ያብሩ።',
                        ),
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: const Color(0xFFB26A00),
                        ),
                      ),
                    ],
                    const SizedBox(height: 10),
                    SizedBox(
                      width: double.infinity,
                      child: FilledButton.icon(
                        onPressed: _destination == null
                            ? null
                            : () {
                                HapticFeedback.mediumImpact();
                                unawaited(_openExternalNavigation());
                              },
                        icon: const Icon(Icons.navigation_rounded),
                        label: Text(l10n.t('Open navigation app', 'የአቅጣጫ መተግበሪያን ክፈት')),
                      ),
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

import 'dart:async';

import 'package:flutter/material.dart';
import 'package:maplibre_gl/maplibre_gl.dart';

import '../account/address_map_picker.dart';
import '../app_localizations.dart';
import '../main.dart';
import '../maps/map_models.dart';
import '../maps/map_style_cache.dart';

/// Design-token accent color (`--delivery-color-action` in `packages/design-tokens/tokens.css`).
const Color parcelAccent = Color(0xFFED6947);
const Color parcelPickupDot = Color(0xFF2E7D5B);

/// Accepts Ethiopian local numbers (`09...`, `07...`, `9...`, `7...`, `251...`)
/// and E.164 international numbers, returning normalized `+...` or `null`.
String? normalizeParcelPhone(String raw) {
  final cleaned = raw.trim().replaceAll(RegExp(r'[\s().\-]'), '');
  if (cleaned.isEmpty) return null;
  if (RegExp(r'^\+[1-9]\d{7,14}$').hasMatch(cleaned)) return cleaned;
  if (RegExp(r'^00[1-9]\d{7,14}$').hasMatch(cleaned)) {
    return '+${cleaned.substring(2)}';
  }
  if (RegExp(r'^0[79]\d{8}$').hasMatch(cleaned)) {
    return '+251${cleaned.substring(1)}';
  }
  if (RegExp(r'^[79]\d{8}$').hasMatch(cleaned)) {
    return '+251$cleaned';
  }
  if (RegExp(r'^251[79]\d{8}$').hasMatch(cleaned)) {
    return '+$cleaned';
  }
  return null;
}

/// Converts any exception or server response into a calm, readable sentence.
/// Never surfaces raw stack traces, HTTP codes, or backend JSON dumps.
String humanizeParcelError(Object cause, AppLocalizations l10n) {
  if (cause is ApiException) {
    final lower = cause.message.toLowerCase();
    if (cause.statusCode == 0) {
      if (lower.contains('timed out') || lower.contains('timeout')) {
        return l10n.parcelTimeoutError;
      }
      return l10n.parcelOfflineError;
    }
    if (cause.statusCode == 401) return l10n.parcelSessionExpiredError;
    if (cause.statusCode == 429) return l10n.parcelRateLimitedError;
    if (cause.statusCode >= 500) return l10n.parcelGenericError;
    // Allow short, already human-friendly 4xx messages; sanitize technical ones.
    if (cause.statusCode >= 400 && cause.statusCode < 500) {
      final msg = cause.message.trim();
      final looksTechnical = msg.isEmpty ||
          msg.length > 140 ||
          msg.contains('{') ||
          msg.contains('Exception') ||
          msg.contains('Dto') ||
          msg.contains('E164') ||
          msg.contains('bind message') ||
          msg.contains('constraint') ||
          msg.contains('should match') ||
          msg.contains('must be a');
      if (looksTechnical) {
        if (lower.contains('phone')) return l10n.parcelInvalidPhone;
        if (lower.contains('payment')) return l10n.parcelPaymentFailedError;
        return l10n.parcelGenericError;
      }
      return msg;
    }
  }
  final text = cause.toString().toLowerCase();
  if (text.contains('socket') || text.contains('offline') || text.contains('network')) {
    return l10n.parcelOfflineError;
  }
  if (text.contains('timeout') || text.contains('timed out')) {
    return l10n.parcelTimeoutError;
  }
  if (text.contains('payment') || text.contains('checkout')) {
    return l10n.parcelPaymentFailedError;
  }
  return l10n.parcelGenericError;
}

/// Builds the `/v1/parcel-requests` POST body with mode-specific fields.
Map<String, dynamic> buildParcelCreatePayload({
  required String requestMode,
  required AddressLocation pickup,
  required AddressLocation dropoff,
  required String deliveryTypeSlug,
  String packageSize = 'small',
  String? recipientName,
  String? recipientPhone,
  String? packageDescription,
  String? notes,
  List<String> mediaUploadIds = const [],
}) {
  final isDriver = requestMode == 'driver_request';
  final normalizedPhone = normalizeParcelPhone(recipientPhone ?? '');
  final trimmedName = (recipientName ?? '').trim();
  final trimmedDesc = (packageDescription ?? '').trim();
  final trimmedNotes = (notes ?? '').trim();
  return <String, dynamic>{
    'requestMode': isDriver ? 'driver_request' : 'send_package',
    'pickupAddressLine': pickup.addressLine,
    'pickupLatitude': pickup.latitude,
    'pickupLongitude': pickup.longitude,
    'dropoffAddressLine': dropoff.addressLine,
    'dropoffLatitude': dropoff.latitude,
    'dropoffLongitude': dropoff.longitude,
    'deliveryTypeSlug': deliveryTypeSlug,
    if (!isDriver) 'packageSize': packageSize,
    if (!isDriver && recipientName != null && trimmedName.isNotEmpty) 'recipientName': trimmedName,
    'recipientPhoneE164': ?normalizedPhone,
    if (!isDriver && trimmedDesc.isNotEmpty) 'packageDescription': trimmedDesc,
    if (!isDriver && mediaUploadIds.isNotEmpty)
      'mediaUploadIds': List<String>.from(mediaUploadIds),
    if (trimmedNotes.isNotEmpty) 'notes': trimmedNotes,
  };
}

String parcelPaymentLabel(String method) => switch (method) {
  'stripe' => 'Card',
  'telebirr' => 'Telebirr',
  'chapa' => 'Chapa',
  'sandbox' => 'Test payment',
  _ => label(method),
};

IconData parcelPaymentIcon(String method) => switch (method) {
  'stripe' => Icons.credit_card_rounded,
  'telebirr' => Icons.phone_android_rounded,
  'chapa' => Icons.account_balance_wallet_rounded,
  'sandbox' => Icons.science_outlined,
  _ => Icons.payments_outlined,
};

IconData parcelDeliveryTypeIcon(String slug) => switch (slug) {
  'documents' || 'document' => Icons.description_outlined,
  'food' => Icons.lunch_dining_outlined,
  'grocery' || 'groceries' => Icons.local_grocery_store_outlined,
  'pharmacy' || 'medicine' => Icons.medication_outlined,
  'flowers' => Icons.local_florist_outlined,
  'fragile' => Icons.wine_bar_outlined,
  _ => Icons.inventory_2_outlined,
};

class ParcelSizeOption {
  const ParcelSizeOption({
    required this.id,
    required this.labelEn,
    required this.labelAm,
    required this.hintEn,
    required this.hintAm,
    required this.weightEn,
    required this.boxScale,
  });

  final String id;
  final String labelEn;
  final String labelAm;
  final String hintEn;
  final String hintAm;
  final String weightEn;
  final double boxScale;

  String labelFor(Locale locale) => locale.languageCode == 'am' ? labelAm : labelEn;
  String hintFor(Locale locale) => locale.languageCode == 'am' ? hintAm : hintEn;
}

const parcelSizeOptions = <ParcelSizeOption>[
  ParcelSizeOption(
    id: 'xs',
    labelEn: 'Tiny',
    labelAm: 'በጣም ትንሽ',
    hintEn: 'Keys, envelope',
    hintAm: 'ቁልፍ፣ ፖስታ',
    weightEn: '< 1 kg',
    boxScale: 0.56,
  ),
  ParcelSizeOption(
    id: 'small',
    labelEn: 'Small',
    labelAm: 'ትንሽ',
    hintEn: 'Shoe box, bag',
    hintAm: 'የጫማ ሳጥን',
    weightEn: '1–3 kg',
    boxScale: 0.72,
  ),
  ParcelSizeOption(
    id: 'medium',
    labelEn: 'Medium',
    labelAm: 'መካከለኛ',
    hintEn: 'Backpack size',
    hintAm: 'የጀርባ ቦርሳ',
    weightEn: '3–8 kg',
    boxScale: 0.86,
  ),
  ParcelSizeOption(
    id: 'large',
    labelEn: 'Large',
    labelAm: 'ትልቅ',
    hintEn: 'Suitcase, crate',
    hintAm: 'ሻንጣ፣ ሳጥን',
    weightEn: '8–20 kg',
    boxScale: 1.0,
  ),
  ParcelSizeOption(
    id: 'xl',
    labelEn: 'Extra',
    labelAm: 'በጣም ትልቅ',
    hintEn: 'Car trunk load',
    hintAm: 'ትልቅ ጭነት',
    weightEn: '20+ kg',
    boxScale: 1.12,
  ),
];

/// Simple, calm illustration of a parcel box scaled by size tier.
class ParcelBoxIllustration extends StatelessWidget {
  const ParcelBoxIllustration({
    super.key,
    required this.scale,
    required this.selected,
  });

  final double scale;
  final bool selected;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final primary = selected ? parcelAccent : theme.colorScheme.onSurfaceVariant;
    final fill = selected
        ? parcelAccent.withValues(alpha: 0.16)
        : theme.colorScheme.surfaceContainerHighest;
    return SizedBox(
      width: 44,
      height: 36,
      child: Center(
        child: CustomPaint(
          size: Size(28 * scale, 24 * scale),
          painter: _BoxPainter(stroke: primary, fill: fill),
        ),
      ),
    );
  }
}

class _BoxPainter extends CustomPainter {
  _BoxPainter({required this.stroke, required this.fill});
  final Color stroke;
  final Color fill;

  @override
  void paint(Canvas canvas, Size size) {
    final w = size.width;
    final h = size.height;
    final top = Path()
      ..moveTo(w * 0.5, 0)
      ..lineTo(w, h * 0.28)
      ..lineTo(w * 0.5, h * 0.55)
      ..lineTo(0, h * 0.28)
      ..close();
    final left = Path()
      ..moveTo(0, h * 0.28)
      ..lineTo(w * 0.5, h * 0.55)
      ..lineTo(w * 0.5, h)
      ..lineTo(0, h * 0.72)
      ..close();
    final right = Path()
      ..moveTo(w, h * 0.28)
      ..lineTo(w * 0.5, h * 0.55)
      ..lineTo(w * 0.5, h)
      ..lineTo(w, h * 0.72)
      ..close();

    final fillPaint = Paint()..style = PaintingStyle.fill;
    fillPaint.color = fill.withValues(alpha: (fill.a * 1.1).clamp(0.0, 1.0));
    canvas.drawPath(top, fillPaint);
    fillPaint.color = fill;
    canvas.drawPath(left, fillPaint);
    fillPaint.color = stroke.withValues(alpha: 0.12);
    canvas.drawPath(right, fillPaint);

    final edge = Paint()
      ..color = stroke
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.5
      ..strokeJoin = StrokeJoin.round;
    canvas.drawPath(top, edge);
    canvas.drawPath(left, edge);
    canvas.drawPath(right, edge);
  }

  @override
  bool shouldRepaint(covariant _BoxPainter oldDelegate) =>
      oldDelegate.stroke != stroke || oldDelegate.fill != fill;
}

typedef ParcelPreviewMapBuilder = Widget Function(
  BuildContext context,
  AddressLocation? pickup,
  AddressLocation? dropoff,
);

/// Cached light/dark MapLibre preview that shows pickup, drop-off, and route line.
class ParcelRoutePreviewMap extends StatefulWidget {
  const ParcelRoutePreviewMap({
    super.key,
    required this.client,
    required this.pickup,
    required this.dropoff,
    this.styleLoader,
    this.interactive = true,
    this.onTap,
    this.builder,
  });

  final ApiClient client;
  final AddressLocation? pickup;
  final AddressLocation? dropoff;
  final MapStyleLoaderFn? styleLoader;
  final bool interactive;
  final VoidCallback? onTap;
  final ParcelPreviewMapBuilder? builder;

  @override
  State<ParcelRoutePreviewMap> createState() => _ParcelRoutePreviewMapState();
}

class _ParcelRoutePreviewMapState extends State<ParcelRoutePreviewMap> {
  MapLibreMapController? _map;
  String? _styleJson;
  bool _styleReady = false;
  bool _failed = false;
  Brightness? _lastBrightness;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final brightness = Theme.of(context).brightness;
    if (_lastBrightness != brightness) {
      _lastBrightness = brightness;
      unawaited(_loadStyle(brightness));
    }
  }

  @override
  void didUpdateWidget(covariant ParcelRoutePreviewMap oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.pickup?.latitude != widget.pickup?.latitude ||
        oldWidget.pickup?.longitude != widget.pickup?.longitude ||
        oldWidget.dropoff?.latitude != widget.dropoff?.latitude ||
        oldWidget.dropoff?.longitude != widget.dropoff?.longitude) {
      unawaited(_sync());
    }
  }

  @override
  void dispose() {
    _map = null;
    super.dispose();
  }

  Future<void> _loadStyle(Brightness brightness, {bool forceRefresh = false}) async {
    final pref = MapLayerPreference.fromStorage(widget.client.storage.mapLayerMode);
    final styleId = MapStyleCache.effectiveStyleId(pref, brightness);
    final loader = widget.styleLoader ?? MapStyleCache.loadStyleJson;
    try {
      final loaded = await loader(
        client: widget.client,
        storage: widget.client.storage,
        styleId: styleId,
        forceRefresh: forceRefresh,
      );
      if (!mounted) return;
      final swap = _map != null && _styleReady && _styleJson != null;
      setState(() {
        _styleJson = loaded.styleJson;
        _failed = false;
        _styleReady = false;
      });
      if (swap) {
        try {
          await _map!.setStyle(loaded.styleJson);
        } catch (_) {}
      }
    } catch (_) {
      if (!mounted) return;
      setState(() => _failed = true);
    }
  }

  Future<void> _sync() async {
    final map = _map;
    if (!_styleReady || map == null) return;
    final pickup = widget.pickup;
    final dropoff = widget.dropoff;
    final markers = <MapMarkerData>[
      if (pickup != null)
        MapMarkerData(
          id: 'parcel-pickup',
          kind: 'customer',
          latitude: pickup.latitude,
          longitude: pickup.longitude,
          label: 'From',
        ),
      if (dropoff != null)
        MapMarkerData(
          id: 'parcel-dropoff',
          kind: 'merchant',
          latitude: dropoff.latitude,
          longitude: dropoff.longitude,
          label: 'To',
        ),
    ];
    final routePoints = pickup != null && dropoff != null
        ? [
            LatLng(pickup.latitude, pickup.longitude),
            LatLng(dropoff.latitude, dropoff.longitude),
          ]
        : const <LatLng>[];
    try {
      await map.setGeoJsonSource('participants', buildMarkersGeoJson(markers));
      await map.setGeoJsonSource('delivery-route', buildLineGeoJson(routePoints));
    } catch (_) {}
    if (pickup != null && dropoff != null) {
      final south = pickup.latitude < dropoff.latitude ? pickup.latitude : dropoff.latitude;
      final north = pickup.latitude > dropoff.latitude ? pickup.latitude : dropoff.latitude;
      final west = pickup.longitude < dropoff.longitude ? pickup.longitude : dropoff.longitude;
      final east = pickup.longitude > dropoff.longitude ? pickup.longitude : dropoff.longitude;
      try {
        await map.animateCamera(
          CameraUpdate.newLatLngBounds(
            LatLngBounds(
              southwest: LatLng(south, west),
              northeast: LatLng(north, east),
            ),
            left: 56,
            right: 56,
            top: 90,
            bottom: 80,
          ),
          duration: const Duration(milliseconds: 420),
        );
      } catch (_) {}
    } else {
      final focus = pickup ?? dropoff;
      if (focus != null) {
        try {
          await map.animateCamera(
            CameraUpdate.newLatLngZoom(LatLng(focus.latitude, focus.longitude), 15.0),
            duration: const Duration(milliseconds: 380),
          );
        } catch (_) {}
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final customBuilder = widget.builder;
    if (customBuilder != null) {
      return customBuilder(context, widget.pickup, widget.dropoff);
    }
    final theme = Theme.of(context);
    final l10n = AppLocalizations.of(context);
    final styleJson = _styleJson;
    if (_failed) {
      return ColoredBox(
        color: theme.brightness == Brightness.dark
            ? const Color(0xFF141B17)
            : const Color(0xFFEDEBE3),
        child: Center(
          child: TextButton.icon(
            style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
            onPressed: () => unawaited(_loadStyle(theme.brightness, forceRefresh: true)),
            icon: const Icon(Icons.refresh_rounded, size: 18),
            label: Text(l10n.mapRetry),
          ),
        ),
      );
    }
    if (styleJson == null) {
      return ColoredBox(
        color: theme.brightness == Brightness.dark
            ? const Color(0xFF141B17)
            : const Color(0xFFEDEBE3),
      );
    }
    final lastCam = widget.client.storage.lastMapCamera;
    final initial = widget.pickup != null
        ? LatLng(widget.pickup!.latitude, widget.pickup!.longitude)
        : widget.dropoff != null
            ? LatLng(widget.dropoff!.latitude, widget.dropoff!.longitude)
            : lastCam != null
                ? LatLng(lastCam.latitude, lastCam.longitude)
                : defaultAddisAbabaCenter;
    return GestureDetector(
      onTap: widget.onTap,
      child: AbsorbPointer(
        absorbing: !widget.interactive,
        child: MapLibreMap(
          styleString: styleJson,
          initialCameraPosition: CameraPosition(target: initial, zoom: 13.5),
          compassEnabled: false,
          rotateGesturesEnabled: false,
          tiltGesturesEnabled: false,
          scrollGesturesEnabled: widget.interactive,
          zoomGesturesEnabled: widget.interactive,
          onMapCreated: (controller) => _map = controller,
          onStyleLoadedCallback: () {
            _styleReady = true;
            unawaited(_sync());
          },
        ),
      ),
    );
  }
}

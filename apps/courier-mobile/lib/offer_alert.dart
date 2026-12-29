import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:maplibre_gl/maplibre_gl.dart';

/// Matches COURIER_OFFER_TIMEOUT_SECONDS in the API runtime configuration.
const int offerCountdownSeconds = 45;

/// Countdown ring for the 45-second dispatch offer window.
class OfferCountdownRing extends StatelessWidget {
  const OfferCountdownRing({
    super.key,
    required this.remaining,
    required this.totalSeconds,
  });

  final Duration remaining;
  final int totalSeconds;

  @override
  Widget build(BuildContext context) {
    final secondsLeft = math.max(remaining.inSeconds, 0);
    final progress = totalSeconds > 0
        ? (secondsLeft / totalSeconds).clamp(0.0, 1.0)
        : 0.0;
    final color = secondsLeft <= 10
        ? const Color(0xFFC43E32)
        : secondsLeft <= 20
            ? const Color(0xFFC87A0E)
            : const Color(0xFF1F6A45);
    return SizedBox(
      width: 62,
      height: 62,
      child: CustomPaint(
        painter: _RingPainter(progress: progress, color: color),
        child: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                '$secondsLeft',
                style: TextStyle(
                  fontSize: 21,
                  fontWeight: FontWeight.w900,
                  color: color,
                  height: 1,
                ),
              ),
              Text(
                'sec',
                style: TextStyle(
                  fontSize: 10,
                  fontWeight: FontWeight.w700,
                  color: color,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _RingPainter extends CustomPainter {
  const _RingPainter({required this.progress, required this.color});

  final double progress;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    final center = Offset(size.width / 2, size.height / 2);
    final radius = size.width / 2 - 5;
    final background = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 5
      ..color = const Color(0xFFDCE4DC);
    canvas.drawCircle(center, radius, background);
    final foreground = Paint()
      ..style = PaintingStyle.stroke
      ..strokeWidth = 5
      ..strokeCap = StrokeCap.round
      ..color = color;
    canvas.drawArc(
      Rect.fromCircle(center: center, radius: radius),
      -math.pi / 2,
      math.pi * 2 * progress,
      false,
      foreground,
    );
  }

  @override
  bool shouldRepaint(covariant _RingPainter old) =>
      old.progress != progress || old.color != color;
}

/// Small street-map preview of pickup and a coarse drop-off area.
/// No exact customer coordinates are ever passed to a pending offer.
class OfferRoutePreview extends StatefulWidget {
  const OfferRoutePreview({
    super.key,
    required this.styleUrl,
    required this.pickup,
    required this.dropoffArea,
  });

  final String styleUrl;
  final LatLng? pickup;
  final LatLng? dropoffArea;

  @override
  State<OfferRoutePreview> createState() => _OfferRoutePreviewState();
}

class _OfferRoutePreviewState extends State<OfferRoutePreview> {
  MapLibreMapController? _map;
  bool _styleReady = false;
  bool _drawn = false;

  @override
  void didUpdateWidget(covariant OfferRoutePreview oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.pickup != widget.pickup ||
        oldWidget.dropoffArea != widget.dropoffArea) {
      _drawn = false;
      unawaited(_draw());
    }
  }

  LatLng get _center {
    final pickup = widget.pickup;
    final dropoff = widget.dropoffArea;
    if (pickup == null) return dropoff ?? const LatLng(9.0192, 38.7578);
    if (dropoff == null) return pickup;
    return LatLng(
      (pickup.latitude + dropoff.latitude) / 2,
      (pickup.longitude + dropoff.longitude) / 2,
    );
  }

  Future<void> _draw() async {
    final map = _map;
    if (!_styleReady || map == null || _drawn) return;
    _drawn = true;
    try {
      await map.clearCircles();
      await map.clearLines();
      final pickup = widget.pickup;
      final dropoff = widget.dropoffArea;
      if (pickup != null && dropoff != null) {
        await map.addLine(
          LineOptions(
            geometry: [pickup, dropoff],
            lineColor: '#1F6A45',
            lineWidth: 4,
            lineOpacity: 0.85,
          ),
        );
      }
      if (pickup != null) {
        await map.addCircle(
          CircleOptions(
            geometry: pickup,
            circleRadius: 8,
            circleColor: '#1F6A45',
            circleStrokeColor: '#FFFFFF',
            circleStrokeWidth: 2.5,
          ),
        );
      }
      if (dropoff != null) {
        await map.addCircle(
          CircleOptions(
            geometry: dropoff,
            circleRadius: 8,
            circleColor: '#E8613D',
            circleStrokeColor: '#FFFFFF',
            circleStrokeWidth: 2.5,
          ),
        );
      }
      await map.animateCamera(
        CameraUpdate.newLatLngZoom(_center, 12),
        duration: const Duration(milliseconds: 250),
      );
    } catch (_) {
      _drawn = false;
    }
  }

  @override
  Widget build(BuildContext context) {
    if (widget.pickup == null && widget.dropoffArea == null) {
      return _schematicFallback(context);
    }
    return ClipRRect(
      borderRadius: BorderRadius.circular(12),
      child: SizedBox(
        height: 104,
        child: Stack(
          children: [
            MapLibreMap(
              styleString: widget.styleUrl,
              initialCameraPosition: CameraPosition(target: _center, zoom: 12),
              rotateGesturesEnabled: false,
              scrollGesturesEnabled: false,
              tiltGesturesEnabled: false,
              zoomGesturesEnabled: false,
              doubleClickZoomEnabled: false,
              onMapCreated: (controller) {
                _map = controller;
                unawaited(_draw());
              },
              onStyleLoadedCallback: () {
                _styleReady = true;
                _drawn = false;
                unawaited(_draw());
              },
            ),
            Positioned(
              left: 8,
              bottom: 8,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
                decoration: BoxDecoration(
                  color: Colors.white.withValues(alpha: 0.9),
                  borderRadius: BorderRadius.circular(8),
                ),
                child: const Text(
                  'Approximate route preview',
                  style: TextStyle(fontSize: 10, fontWeight: FontWeight.w700),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _schematicFallback(BuildContext context) {
    return Container(
      height: 72,
      padding: const EdgeInsets.symmetric(horizontal: 14),
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.surfaceContainerHighest,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Row(
        children: [
          const Icon(Icons.storefront, color: Color(0xFF1F6A45)),
          Expanded(
            child: Container(
              height: 3,
              margin: const EdgeInsets.symmetric(horizontal: 8),
              decoration: BoxDecoration(
                color: const Color(0xFF1F6A45),
                borderRadius: BorderRadius.circular(3),
              ),
            ),
          ),
          const Icon(Icons.location_on_outlined, color: Color(0xFFE8613D)),
        ],
      ),
    );
  }
}

/// Full-screen foreground alert so a courier can decide in seconds.
Future<bool?> showOfferForegroundAlert({
  required BuildContext context,
  required String payoutLabel,
  required String merchantName,
  required String pickupArea,
  required String dropoffArea,
  required String distanceLabel,
  required Duration remaining,
  required int totalSeconds,
  required bool canAccept,
  bool Function()? canAcceptNow,
  Duration Function()? remainingNow,
  required VoidCallback onAccept,
  required VoidCallback onDecline,
  VoidCallback? onClose,
}) {
  return showDialog<bool>(
    context: context,
    useRootNavigator: true,
    useSafeArea: true,
    barrierDismissible: false,
    barrierColor: const Color(0xCC0E1A12),
    builder: (dialogContext) => OfferForegroundAlertDialog(
      payoutLabel: payoutLabel,
      merchantName: merchantName,
      pickupArea: pickupArea,
      dropoffArea: dropoffArea,
      distanceLabel: distanceLabel,
      initialRemaining: remaining,
      totalSeconds: totalSeconds,
      canAccept: canAccept,
      canAcceptNow: canAcceptNow,
      remainingNow: remainingNow,
      onAccept: onAccept,
      onDecline: onDecline,
      onClose: onClose,
    ),
  );
}

class OfferForegroundAlertDialog extends StatefulWidget {
  const OfferForegroundAlertDialog({
    super.key,
    required this.payoutLabel,
    required this.merchantName,
    required this.pickupArea,
    required this.dropoffArea,
    required this.distanceLabel,
    required this.initialRemaining,
    required this.totalSeconds,
    required this.canAccept,
    this.canAcceptNow,
    this.remainingNow,
    required this.onAccept,
    required this.onDecline,
    this.onClose,
  });

  final String payoutLabel;
  final String merchantName;
  final String pickupArea;
  final String dropoffArea;
  final String distanceLabel;
  final Duration initialRemaining;
  final int totalSeconds;
  final bool canAccept;
  final bool Function()? canAcceptNow;
  final Duration Function()? remainingNow;
  final VoidCallback onAccept;
  final VoidCallback onDecline;
  final VoidCallback? onClose;

  @override
  State<OfferForegroundAlertDialog> createState() => _OfferForegroundAlertDialogState();
}

class _OfferForegroundAlertDialogState extends State<OfferForegroundAlertDialog> {
  late Duration _remaining;
  Timer? _timer;
  bool _closed = false;

  @override
  void initState() {
    super.initState();
    _remaining = _currentRemaining();
    _timer = Timer.periodic(const Duration(seconds: 1), (_) => _tick());
  }

  Duration _currentRemaining() {
    final now = widget.remainingNow?.call() ?? _remaining;
    if (now.isNegative) return Duration.zero;
    return now;
  }

  void _tick() {
    if (!mounted || _closed) return;
    final next = _currentRemaining();
    if (next <= Duration.zero) {
      _close(result: false);
      return;
    }
    setState(() => _remaining = next);
  }

  bool get _canAccept => widget.canAcceptNow?.call() ?? widget.canAccept;

  void _close({bool? result, VoidCallback? then}) {
    if (_closed) return;
    _closed = true;
    _timer?.cancel();
    final navigator = Navigator.of(context);
    if (navigator.canPop()) {
      navigator.pop(result);
    }
    // Always run callback after the dialog is dismissed/closing.
    then?.call();
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final canAccept = _canAccept;
    return PopScope(
      canPop: true,
      onPopInvokedWithResult: (didPop, _) {
        if (didPop && !_closed) {
          _closed = true;
          _timer?.cancel();
          widget.onClose?.call();
        }
      },
      child: Scaffold(
        backgroundColor: const Color(0xFF123626),
        body: SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(24, 16, 24, 24),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Align(
                  alignment: Alignment.centerRight,
                  child: TextButton.icon(
                    key: const Key('offer-alert-close'),
                    onPressed: () => _close(result: false, then: widget.onClose),
                    icon: const Icon(Icons.close, color: Colors.white),
                    label: const Text('Close', style: TextStyle(color: Colors.white)),
                  ),
                ),
                Row(
                  children: [
                    OfferCountdownRing(
                      remaining: _remaining,
                      totalSeconds: widget.totalSeconds,
                    ),
                    const SizedBox(width: 16),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Text(
                            'New delivery offer',
                            style: TextStyle(
                              color: Color(0xFFB6D9C2),
                              fontSize: 14,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            widget.payoutLabel,
                            style: const TextStyle(
                              color: Colors.white,
                              fontSize: 42,
                              fontWeight: FontWeight.w900,
                              height: 1,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 20),
                Expanded(
                  child: SingleChildScrollView(
                    child: Container(
                      padding: const EdgeInsets.all(18),
                      decoration: BoxDecoration(
                        color: Colors.white.withValues(alpha: 0.1),
                        borderRadius: BorderRadius.circular(18),
                      ),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Row(
                            children: [
                              Icon(Icons.storefront, color: Color(0xFF88C9A3)),
                              SizedBox(width: 10),
                              Text(
                                'Pickup',
                                style: TextStyle(
                                  color: Color(0xFFB6D9C2),
                                  fontSize: 12,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 4),
                          Text(
                            widget.merchantName,
                            style: const TextStyle(
                              color: Colors.white,
                              fontSize: 20,
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                          Text(
                            widget.pickupArea,
                            style: const TextStyle(
                              color: Color(0xFFD2E7D9),
                              fontSize: 14,
                            ),
                          ),
                          const Padding(
                            padding: EdgeInsets.symmetric(vertical: 14),
                            child: Divider(color: Color(0x33FFFFFF), height: 1),
                          ),
                          const Row(
                            children: [
                              Icon(Icons.location_on_outlined, color: Color(0xFFF0B085)),
                              SizedBox(width: 10),
                              Text(
                                'Drop-off area',
                                style: TextStyle(
                                  color: Color(0xFFF0B085),
                                  fontSize: 12,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 4),
                          Text(
                            widget.dropoffArea,
                            style: const TextStyle(
                              color: Colors.white,
                              fontSize: 20,
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                          const SizedBox(height: 12),
                          Text(
                            widget.distanceLabel,
                            style: const TextStyle(
                              color: Color(0xFFD2E7D9),
                              fontSize: 14,
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
                const SizedBox(height: 16),
                SizedBox(
                  height: 60,
                  child: FilledButton(
                    key: const Key('offer-alert-accept'),
                    style: FilledButton.styleFrom(
                      backgroundColor: const Color(0xFF7CE0A5),
                      foregroundColor: const Color(0xFF0F3021),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(16),
                      ),
                    ),
                    onPressed: canAccept
                        ? () => _close(result: true, then: widget.onAccept)
                        : null,
                    child: const Text(
                      'Accept delivery',
                      style: TextStyle(fontSize: 18, fontWeight: FontWeight.w900),
                    ),
                  ),
                ),
                const SizedBox(height: 12),
                SizedBox(
                  height: 56,
                  child: OutlinedButton(
                    key: const Key('offer-alert-decline'),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: Colors.white,
                      side: const BorderSide(color: Color(0x66FFFFFF)),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(16),
                      ),
                    ),
                    onPressed: () => _close(result: false, then: widget.onDecline),
                    child: const Text('Decline', style: TextStyle(fontSize: 16)),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// Alerts the device even when the screen is dark or the app was in the background.
Future<void> alertOfferArrival() async {
  try {
    await HapticFeedback.heavyImpact();
    await HapticFeedback.vibrate();
    await SystemSound.play(SystemSoundType.alert);
  } catch (_) {
    // Sound/haptics are best effort on unsupported devices.
  }
}

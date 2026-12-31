import 'dart:async';
import 'dart:convert';
import 'dart:ui' as ui;

import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:maplibre_gl/maplibre_gl.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:url_launcher/url_launcher.dart';

import 'location_service.dart';
import 'main.dart';
import 'maps_client.dart';
import 'navigation_screen.dart';
import 'order_chat_sheet.dart';
import 'design/motion.dart';

/// Delivery execution surface for one assigned order.
///
/// The API returns the authoritative `allowedActions` list for the current
/// assignment. The UI mirrors the same rules offline so an impossible step can
/// never be queued, and every submit is still validated again by the server.
class DeliveryExecutionScreen extends StatefulWidget {
  const DeliveryExecutionScreen({
    super.key,
    required this.client,
    required this.location,
    required this.orderId,
    this.initial,
  });

  final ApiClient client;
  final LocationService location;
  final String orderId;
  final Map<String, dynamic>? initial;

  @override
  State<DeliveryExecutionScreen> createState() =>
      _DeliveryExecutionScreenState();
}

class _DeliveryExecutionScreenState extends State<DeliveryExecutionScreen> {
  Map<String, dynamic>? _detail;
  bool _busy = false;
  bool _hasQueuedChanges = false;
  String? _error;

  Map<String, dynamic> get _delivery =>
      asMap(_detail?['delivery'] ?? widget.initial);

  List<String> get _allowed {
    if (_detail == null) return _fallbackAllowedActions(_delivery);
    return ((_detail!['allowedActions'] as List?) ?? const [])
        .map((action) => action.toString())
        .toList();
  }

  bool _can(String action) => _allowed.contains(action);

  @override
  void initState() {
    super.initState();
    widget.client.pendingSync.addListener(_onSyncChanged);
    widget.client.connectionState.addListener(_onSyncChanged);
    _load();
  }

  @override
  void dispose() {
    widget.client.pendingSync.removeListener(_onSyncChanged);
    widget.client.connectionState.removeListener(_onSyncChanged);
    super.dispose();
  }

  void _onSyncChanged() {
    if (!mounted) return;
    if (widget.client.pendingSync.value == 0 && _hasQueuedChanges) {
      _hasQueuedChanges = false;
      unawaited(_load());
    }
    setState(() {});
  }

  Future<void> _load() async {
    setState(() => _error = null);
    try {
      final result = asMap(
        await widget.client.get('/v1/courier/deliveries/${widget.orderId}'),
      );
      if (!mounted) return;
      setState(() => _detail = result);
    } on ApiException catch (cause) {
      if (!mounted) return;
      setState(() => _error = cause.message);
    } catch (cause) {
      if (!mounted) return;
      setState(() => _error = cause.toString());
    }
  }

  Future<bool> _submit(
    String action, {
    Map<String, Object?> body = const <String, Object?>{},
  }) async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final result = await widget.client.postQueued(
        '/v1/courier/deliveries/${widget.orderId}/$action',
        body,
      );
      final queued = result is Map && result['queued'] == true;
      if (!mounted) return true;
      if (queued) {
        _hasQueuedChanges = true;
        await _applyQueuedAction(action, body);
        if (widget.client.pendingSync.value == 0) {
          _hasQueuedChanges = false;
          await _load();
        }
      }
      if (!mounted) return true;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            queued
                ? 'Saved on this phone, will upload when your connection returns.'
                : 'Delivery updated: ${_actionLabel(action)}.',
          ),
        ),
      );
      if (!queued) await _load();
      return true;
    } on ApiException catch (cause) {
      if (cause.statusCode == 404 || cause.statusCode == 409) await _load();
      if (!mounted) return false;
      setState(() => _error = cause.message);
      return false;
    } catch (cause) {
      if (!mounted) return false;
      setState(() => _error = cause.toString());
      return false;
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _applyQueuedAction(
    String action,
    Map<String, Object?> body,
  ) async {
    final delivery = Map<String, dynamic>.from(_delivery);
    var allowedActions = <String>[];
    switch (action) {
      case 'arrived_pickup':
        delivery['assignmentStatus'] = 'arrived_pickup';
        delivery['orderStatus'] = 'COURIER_ARRIVING_PICKUP';
        allowedActions = ['picked_up', 'failed'];
      case 'picked_up':
        delivery['assignmentStatus'] = 'picked_up';
        delivery['orderStatus'] = 'PICKED_UP';
        allowedActions = ['in_transit', 'failed'];
      case 'in_transit':
        delivery['orderStatus'] = 'IN_TRANSIT';
        allowedActions = ['delivered', 'failed'];
      case 'delivered':
        delivery['assignmentStatus'] = 'delivered';
        delivery['orderStatus'] = 'DELIVERED';
      case 'failed':
        final returnRequired = body['returnRequired'] == true;
        delivery['assignmentStatus'] = 'failed';
        delivery['orderStatus'] = 'FAILED';
        delivery['failure'] = {
          'reasonCode': body['failureReason'],
          'notes': body['notes'],
          'returnRequired': returnRequired,
          'returnStatus': returnRequired ? 'pending' : 'not_required',
        };
        if (returnRequired) allowedActions = ['returned'];
      case 'returned':
        final failure = Map<String, dynamic>.from(asMap(delivery['failure']));
        delivery['failure'] = {...failure, 'returnStatus': 'completed'};
      default:
        return;
    }
    final detail = {
      ...?_detail,
      'delivery': delivery,
      'allowedActions': allowedActions,
    };
    setState(() => _detail = detail);
    await widget.client.cacheGetResponse(
      '/v1/courier/deliveries/${widget.orderId}',
      detail,
    );
  }

  Future<bool> _confirm({
    required String title,
    required String message,
    required String confirmLabel,
    bool destructive = false,
  }) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: Text(title),
        content: Text(message),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            style: destructive
                ? FilledButton.styleFrom(
                    backgroundColor: const Color(0xFFA63A32),
                  )
                : null,
            onPressed: () => Navigator.pop(dialogContext, true),
            child: Text(confirmLabel),
          ),
        ],
      ),
    );
    return confirmed == true;
  }

  Future<void> _handlePrimary() async {
    final action = _primaryAction();
    if (action == null || _busy) return;
    switch (action) {
      case 'arrived_pickup':
        if (!await _confirm(
          title: 'Arrived at merchant',
          message:
              'Confirm you are at ${_delivery['merchantName'] ?? 'the merchant'} and ready to collect the order.',
          confirmLabel: 'Confirm arrival',
        )) {
          return;
        }
        HapticFeedback.selectionClick();
        await _submit('arrived_pickup');
      case 'picked_up':
        if (!await _confirm(
          title: 'Confirm package handoff',
          message: 'Confirm the merchant handed over the sealed package and the items match the order before you leave.',
          confirmLabel: 'Confirm pickup',
        )) {
          return;
        }
        HapticFeedback.mediumImpact();
        await _submit(
          'picked_up',
          body: {'notes': 'Package handed over by merchant'},
        );
      case 'in_transit':
        if (!await _confirm(
          title: 'Start delivery',
          message: 'The customer will be told you are on the way. Drive safely and follow the delivery instructions.',
          confirmLabel: 'Start delivery',
        )) {
          return;
        }
        HapticFeedback.mediumImpact();
        await _submit('in_transit');
      case 'delivered':
        await _completeDelivery();
      case 'returned':
        if (!await _confirm(
          title: 'Confirm merchant return',
          message: 'Confirm the goods were handed back to the merchant and the return is complete.',
          confirmLabel: 'Confirm return',
        )) {
          return;
        }
        if (await _submit('returned')) { HapticFeedback.mediumImpact(); _close(); }
    }
  }

  Future<void> _completeDelivery() async {
    final delivery = _delivery;
    final result = await showModalBottomSheet<Map<String, Object?>>(
      context: context,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
      ),
      builder: (sheetContext) => _ProofSheet(delivery: delivery),
    );
    if (result == null) return;
    final submitted = await _submit('delivered', body: result);
    if (submitted && mounted) {
      HapticFeedback.heavyImpact();
      await showAppCelebration(context, title: 'Delivered!', message: 'Delivery completed.', icon: Icons.celebration_rounded, color: const Color(0xFF1F6A45));
      await _openReviews();
      if (mounted) _close();
    }
  }

  Future<void> _reportFailure() async {
    final delivery = _delivery;
    final result = await showModalBottomSheet<Map<String, Object?>>(
      context: context,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
      ),
      builder: (sheetContext) => _FailureSheet(delivery: delivery),
    );
    if (result == null) return;
    final submitted = await _submit('failed', body: result);
    if (submitted && mounted) { HapticFeedback.mediumImpact(); _close(); }
  }

  Future<void> _openReviews() async {
    if (_busy) return;
    setState(() => _busy = true);
    Map<String, dynamic> reviewContext;
    try {
      reviewContext = asMap(
        await widget.client.get('/v1/reviews/order/${widget.orderId}'),
      );
    } on ApiException catch (cause) {
      if (mounted) {
        setState(() => _busy = false);
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.message)));
      }
      return;
    } catch (cause) {
      if (mounted) {
        setState(() => _busy = false);
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
      return;
    }
    if (!mounted) return;
    setState(() => _busy = false);
    final submitted = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
      ),
      builder: (_) => _CourierReviewSheet(
        client: widget.client,
        orderId: widget.orderId,
        reviewContext: reviewContext,
      ),
    );
    if (submitted == true && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Thanks! Your review was submitted.')),
      );
    }
  }

  void _close() {
    Navigator.of(context).pop(true);
  }

  String? _primaryAction() {
    for (final action in const [
      'arrived_pickup',
      'picked_up',
      'in_transit',
      'delivered',
      'returned',
    ]) {
      if (_can(action)) return action;
    }
    return null;
  }

  String _actionLabel(String action) {
    switch (action) {
      case 'arrived_pickup':
        return 'Arrived at pickup';
      case 'picked_up':
        return 'Package picked up';
      case 'in_transit':
        return 'En route';
      case 'delivered':
        return 'Delivered';
      case 'failed':
        return 'Delivery failed';
      case 'returned':
        return 'Returned to merchant';
      default:
        return label(action);
    }
  }

  /// Mirrors the shared domain rules. Only used before the detail response
  /// arrives; the server list always wins once loaded.
  List<String> _fallbackAllowedActions(Map<String, dynamic> delivery) {
    final assignment = delivery['assignmentStatus']?.toString() ?? '';
    final order = delivery['orderStatus']?.toString() ?? '';
    final failure = asMap(delivery['failure']);
    switch (assignment) {
      case 'accepted':
        return order == 'COURIER_ASSIGNED'
            ? const ['arrived_pickup', 'failed']
            : const ['failed'];
      case 'arrived_pickup':
        return order == 'COURIER_ARRIVING_PICKUP'
            ? const ['picked_up', 'failed']
            : const ['failed'];
      case 'picked_up':
        return order == 'IN_TRANSIT'
            ? const ['delivered', 'failed']
            : const ['in_transit', 'failed'];
      case 'failed':
        return failure['returnRequired'] == true &&
                failure['returnStatus'] == 'pending'
            ? const ['returned']
            : const <String>[];
      default:
        return const <String>[];
    }
  }

  String? _cleanPhone(Object? value) {
    final raw = value?.toString().trim() ?? '';
    if (raw.isEmpty) return null;
    if (!RegExp(r'^\+?[0-9][0-9 ()-]{6,20}$').hasMatch(raw)) return null;
    return raw.replaceAll(RegExp(r'[^+0-9]'), '');
  }

  Future<void> _openUri(Uri uri, String failureMessage) async {
    try {
      if (await canLaunchUrl(uri)) {
        await launchUrl(uri, mode: LaunchMode.externalApplication);
        return;
      }
    } catch (_) {
      // Fall through to the user-facing message below.
    }
    if (mounted) {
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(failureMessage)));
    }
  }

  Future<void> _call(Object? phoneValue) async {
    final phone = _cleanPhone(phoneValue);
    if (phone == null) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('No permitted phone number is available.'),
        ),
      );
      return;
    }
    await _openUri(
      Uri(scheme: 'tel', path: phone),
      'Calling is not available on this device.',
    );
  }

  Future<void> _message(Object? phoneValue, String orderNumber) async {
    final phone = _cleanPhone(phoneValue);
    if (phone == null) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('No permitted phone number is available.'),
        ),
      );
      return;
    }
    final body =
        'Hello, this is your courier for order $orderNumber. I am on my way.';
    await _openUri(
      Uri(
        scheme: 'sms',
        path: phone,
        queryParameters: <String, String>{'body': body},
      ),
      'Messaging is not available on this device.',
    );
  }

  Future<void> _navigate(
    Map<String, dynamic> stop,
    String fallbackName, {
    required bool isPickupLeg,
  }) async {
    final latitude = (stop['latitude'] as num?)?.toDouble();
    final longitude = (stop['longitude'] as num?)?.toDouble();
    final address = (stop['address']?.toString() ?? '').trim();
    if (latitude == null && longitude == null && address.isEmpty) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text('$fallbackName has no map location yet.')),
      );
      return;
    }
    final pickup = asMap(_delivery['pickup']);
    final orderStatus = _delivery['orderStatus']?.toString();
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => NavigationScreen(
          client: widget.client,
          location: widget.location,
          title: fallbackName,
          orderId: widget.orderId,
          orderStatus: orderStatus,
          isPickupLeg: isPickupLeg,
          pickupLatitude: (pickup['latitude'] as num?)?.toDouble(),
          pickupLongitude: (pickup['longitude'] as num?)?.toDouble(),
          pickupName: pickup['name']?.toString(),
          latitude: latitude,
          longitude: longitude,
          address: address,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final delivery = _delivery;
    final orderNumber = delivery['orderNumber']?.toString() ?? 'Delivery';
    final primary = _primaryAction();
    final step = _guidedStep(primary, delivery);
    final atPickup = step <= 1;
    final target = asMap(atPickup ? delivery['pickup'] : delivery['dropoff']);
    final targetName = target['name']?.toString().isNotEmpty == true
        ? target['name'].toString()
        : (atPickup
            ? delivery['merchantName']?.toString() ?? 'Merchant'
            : delivery['customerName']?.toString() ?? 'Customer');
    final address = target['address']?.toString() ??
        (atPickup
            ? delivery['pickupAddress']?.toString()
            : delivery['deliveryAddress']?.toString()) ??
        'Address on order';
    final landmark = target['instructions']?.toString() ??
        delivery['deliveryInstructions']?.toString();
    final phone = target['contactPhone'] ??
        (atPickup ? null : delivery['customerPhone']);
    final instruction = _guidedInstruction(step, targetName, delivery);
    return Scaffold(
      appBar: AppBar(
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(orderNumber),
            Text(
              _currentStepLabel(delivery),
              style: const TextStyle(
                fontSize: 12,
                color: Color(0xFF6B7468),
                fontWeight: FontWeight.w600,
              ),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: 'Refresh delivery',
            onPressed: _busy ? null : _load,
            icon: const Icon(Icons.refresh),
          ),
          IconButton(
            tooltip: 'Delivery details',
            onPressed: _openDetails,
            icon: const Icon(Icons.list_alt_outlined),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            if (widget.client.pendingSync.value > 0 ||
                widget.client.connectionState.value != ConnectionStateLabel.connected)
              _compactSyncBanner(),
            if (_error != null)
              Padding(
                padding: const EdgeInsets.fromLTRB(18, 6, 18, 0),
                child: ErrorBanner(message: _error!),
              ),
            _guidedStepper(theme, step, delivery),
            Expanded(
              child: SingleChildScrollView(
                physics: const AlwaysScrollableScrollPhysics(),
                padding: const EdgeInsets.fromLTRB(18, 6, 18, 18),
                child: _guidedCard(
                  theme: theme,
                  step: step,
                  instruction: instruction,
                  targetName: targetName,
                  address: address,
                  landmark: landmark,
                  phone: phone,
                  orderNumber: orderNumber,
                  target: target,
                  delivery: delivery,
                ),
              ),
            ),
            _bottomAction(primary, delivery),
          ],
        ),
      ),
    );
  }

  Widget _compactSyncBanner() {
    final pending = widget.client.pendingSync.value;
    final connected = widget.client.connectionState.value == ConnectionStateLabel.connected;
    return Container(
      margin: const EdgeInsets.fromLTRB(18, 6, 18, 0),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(
        color: const Color(0xFFFDF3E0),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Row(
        children: [
          const Icon(Icons.cloud_off_outlined,
              size: 17, color: Color(0xFF8A5A00)),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              !connected
                  ? 'Offline · $pending action${pending == 1 ? '' : 's'} saved on this phone'
                  : '$pending action${pending == 1 ? '' : 's'} saved on this phone, will upload',
              style: const TextStyle(
                color: Color(0xFF8A5A00),
                fontSize: 12,
                fontWeight: FontWeight.w700,
              ),
            ),
          ),
          if (pending > 0)
            TextButton(
              onPressed: () => unawaited(widget.client.flushQueue()),
              child: const Text('Sync'),
            ),
        ],
      ),
    );
  }

  int _guidedStep(String? primary, Map<String, dynamic> delivery) {
    switch (primary) {
      case 'arrived_pickup':
        return 0;
      case 'picked_up':
        return 1;
      case 'in_transit':
      case 'delivered':
        return 2;
      default:
        return delivery['assignmentStatus']?.toString() == 'delivered' ||
                delivery['deliveredAt'] != null
            ? 3
            : 2;
    }
  }

  String? _slideAction(String? primary) {
    switch (primary) {
      case 'picked_up':
      case 'delivered':
      case 'returned':
        return primary;
      default:
        return null;
    }
  }

  String _slideLabel(String action) {
    switch (action) {
      case 'picked_up':
        return 'Slide to confirm pickup';
      case 'delivered':
        return 'Slide to confirm delivery';
      case 'returned':
        return 'Slide to confirm return';
      default:
        return _actionLabel(action);
    }
  }

  String _guidedInstruction(
    int step,
    String targetName,
    Map<String, dynamic> delivery,
  ) {
    final proofMode = delivery['deliveryProofMode']?.toString() ?? 'handoff';
    return switch (step) {
      0 => 'Go to pickup',
      1 => 'Pick up the order',
      2 => switch (proofMode) {
            'otp' => 'Go to customer · delivery code required',
            'qr' => 'Go to customer · QR proof required',
            'photo' => 'Go to customer · photo proof required',
            _ => 'Go to customer',
          },
      _ => 'Delivered',
    };
  }

  Widget _guidedStepper(
    ThemeData theme,
    int activeStep,
    Map<String, dynamic> delivery,
  ) {
    const labels = ['Go to pickup', 'Picked up', 'Go to customer', 'Delivered'];
    final failed = delivery['assignmentStatus']?.toString() == 'failed';
    return Padding(
      padding: const EdgeInsets.fromLTRB(18, 10, 18, 6),
      child: Row(
        children: [
          for (var i = 0; i < labels.length; i++) ...[
            Expanded(
              child: Column(
                children: [
                  AnimatedContainer(
                    duration: AppMotion.normal,
                    curve: AppMotion.curve,
                    height: 6,
                    decoration: BoxDecoration(
                      color: i <= activeStep && !failed
                          ? const Color(0xFF1F6A45)
                          : const Color(0xFFD5DCD3),
                      borderRadius: BorderRadius.circular(99),
                    ),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    labels[i],
                    textAlign: TextAlign.center,
                    style: TextStyle(
                      fontSize: 10,
                      fontWeight: FontWeight.w800,
                      color: i == activeStep && !failed
                          ? const Color(0xFF144C30)
                          : theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
                ],
              ),
            ),
            if (i < labels.length - 1) const SizedBox(width: 6),
          ],
        ],
      ),
    );
  }

  Widget _guidedCard({
    required ThemeData theme,
    required int step,
    required String instruction,
    required String targetName,
    required String address,
    required String? landmark,
    required Object? phone,
    required String orderNumber,
    required Map<String, dynamic> target,
    required Map<String, dynamic> delivery,
  }) {
    final payout = money(
      delivery['courierEarningMinor'] as num?,
      delivery['currency']?.toString(),
    );
    return Card(
      elevation: 0,
      color: const Color(0xFFF4F9F4),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(20),
        side: const BorderSide(color: Color(0xFFB6D9C2)),
      ),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(18, 18, 18, 16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                Text(
                  'STEP ${step + 1} OF 4',
                  style: const TextStyle(
                    fontSize: 11,
                    fontWeight: FontWeight.w900,
                    letterSpacing: 1.1,
                    color: Color(0xFF2F6B4F),
                  ),
                ),
                const Spacer(),
                Text(
                  payout,
                  style: const TextStyle(
                    fontSize: 16,
                    fontWeight: FontWeight.w900,
                    color: Color(0xFF144C30),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            Text(
              instruction,
              style: theme.textTheme.headlineSmall?.copyWith(
                fontWeight: FontWeight.w900,
                color: const Color(0xFF123626),
                height: 1.15,
              ),
            ),
            const SizedBox(height: 14),
            Text(
              targetName,
              style: const TextStyle(
                fontSize: 18,
                fontWeight: FontWeight.w800,
              ),
            ),
            const SizedBox(height: 4),
            Text(
              address,
              style: const TextStyle(
                fontSize: 15,
                height: 1.4,
                color: Color(0xFF36463A),
              ),
            ),
            if (landmark != null && landmark.isNotEmpty) ...[
              const SizedBox(height: 10),
              Container(
                padding: const EdgeInsets.symmetric(
                    horizontal: 12, vertical: 10),
                decoration: BoxDecoration(
                  color: const Color(0xFFFFF4E5),
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Icon(Icons.flag_outlined,
                        size: 18, color: Color(0xFFB26A00)),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        landmark,
                        style: const TextStyle(
                          fontSize: 13,
                          height: 1.4,
                          color: Color(0xFF6B4A00),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ],
            const SizedBox(height: 14),
            _guidedMiniMap(step, delivery, target, targetName),
            const SizedBox(height: 14),
            SizedBox(
              height: 56,
              child: FilledButton.icon(
                onPressed: () => _navigate(
                  target,
                  targetName,
                  isPickupLeg: step <= 1,
                ),
                icon: const Icon(Icons.navigation_outlined),
                label: const Text(
                  'Navigate',
                  style: TextStyle(fontSize: 17, fontWeight: FontWeight.w800),
                ),
                style: FilledButton.styleFrom(
                  backgroundColor: const Color(0xFF1F6A45),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(14),
                  ),
                ),
              ),
            ),
            const SizedBox(height: 10),
            Row(
              children: [
                Expanded(
                  child: SizedBox(
                    height: 56,
                    child: OutlinedButton.icon(
                      onPressed: () => _call(phone),
                      icon: const Icon(Icons.call_outlined),
                      label: const Text('Call'),
                    ),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: SizedBox(
                    height: 56,
                    child: OutlinedButton.icon(
                      onPressed: () {
                        showModalBottomSheet<void>(
                          context: context,
                          isScrollControlled: true,
                          showDragHandle: true,
                          builder: (_) => CourierOrderChatSheet(
                            client: widget.client,
                            orderId: widget.orderId,
                            orderNumber: orderNumber,
                            onSmsFallback: () => _message(phone, orderNumber),
                          ),
                        );
                      },
                      icon: const Icon(Icons.chat_bubble_outline),
                      label: const Text('Chat'),
                    ),
                  ),
                ),
              ],
            ),
            if (step == 3) ...[
              const SizedBox(height: 12),
              SizedBox(
                height: 56,
                child: OutlinedButton.icon(
                  onPressed: _busy ? null : _openReviews,
                  icon: const Icon(Icons.star_outline_rounded),
                  label: const Text('Rate customer & merchant'),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _guidedMiniMap(
    int step,
    Map<String, dynamic> delivery,
    Map<String, dynamic> targetStop,
    String targetName,
  ) {
    final pickup = asMap(delivery['pickup']);
    final dropoff = asMap(delivery['dropoff']);
    LatLng? pointOf(Map<String, dynamic> stop) {
      final lat = stop['latitude'] as num?;
      final lng = stop['longitude'] as num?;
      return lat == null || lng == null
          ? null
          : LatLng(lat.toDouble(), lng.toDouble());
    }

    final pickupPoint = pointOf(pickup);
    final dropoffPoint = pointOf(dropoff);
    final isPickupLeg = step <= 1;
    final target = isPickupLeg ? pickupPoint : dropoffPoint;
    if (target == null) {
      return Container(
        height: 92,
        decoration: BoxDecoration(
          color: Theme.of(context).colorScheme.surfaceContainerHighest,
          borderRadius: BorderRadius.circular(14),
        ),
        alignment: Alignment.center,
        child: const Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            Icon(Icons.location_on_outlined, color: Color(0xFF2F6B4F)),
            SizedBox(width: 8),
            Text('Pin unavailable on this order'),
          ],
        ),
      );
    }
    return GestureDetector(
      onTap: () => _navigate(
        targetStop,
        targetName,
        isPickupLeg: isPickupLeg,
      ),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(14),
        child: SizedBox(
          height: 164,
          child: _GuidedMiniMap(
            client: widget.client,
            orderId: widget.orderId,
            pickup: pickupPoint,
            dropoff: dropoffPoint,
            focus: target,
            isPickupLeg: isPickupLeg,
          ),
        ),
      ),
    );
  }

  Widget _bottomAction(String? primary, Map<String, dynamic> delivery) {
    final slideAction = _slideAction(primary);
    final delivered = delivery['assignmentStatus']?.toString() == 'delivered';
    return Container(
      padding: const EdgeInsets.fromLTRB(18, 10, 18, 16),
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.surface,
        border: Border(
          top: BorderSide(color: Theme.of(context).colorScheme.outlineVariant),
        ),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (_busy)
            const Padding(
              padding: EdgeInsets.only(bottom: 8),
              child: LinearProgressIndicator(minHeight: 3),
            ),
          if (slideAction != null)
            _SlideToConfirm(
              label: _slideLabel(slideAction),
              enabled: !_busy,
              onConfirm: () => unawaited(_handlePrimary()),
            )
          else if (primary != null)
            SizedBox(
              width: double.infinity,
              height: 64,
              child: FilledButton.icon(
                onPressed: _busy ? null : _handlePrimary,
                icon: Icon(_actionIcon(primary)),
                label: Text(
                  _actionLabel(primary),
                  style: const TextStyle(
                      fontSize: 18, fontWeight: FontWeight.w900),
                ),
                style: FilledButton.styleFrom(
                  backgroundColor: const Color(0xFF1F6A45),
                  shape: RoundedRectangleBorder(
                    borderRadius: BorderRadius.circular(16),
                  ),
                ),
              ),
            )
          else if (delivered)
            SizedBox(
              width: double.infinity,
              height: 56,
              child: OutlinedButton.icon(
                onPressed: _busy ? null : _openReviews,
                icon: const Icon(Icons.star_outline_rounded),
                label: const Text('Rate customer & merchant'),
              ),
            )
          else
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 12),
              child: Text(
                'No remaining courier actions for this delivery.',
                textAlign: TextAlign.center,
                style: TextStyle(color: Color(0xFF6B7468), fontSize: 13),
              ),
            ),
        ],
      ),
    );
  }

  Future<void> _openDetails() async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      backgroundColor: Theme.of(context).colorScheme.surface,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
      ),
      builder: (sheetContext) => DraggableScrollableSheet(
        expand: false,
        initialChildSize: 0.72,
        minChildSize: 0.4,
        maxChildSize: 0.92,
        builder: (_, controller) => ListView(
          controller: controller,
          padding: const EdgeInsets.fromLTRB(18, 4, 18, 28),
          children: [
            Text(
              'Delivery details',
              style: Theme.of(context).textTheme.titleLarge?.copyWith(
                    fontWeight: FontWeight.w900,
                  ),
            ),
            const SizedBox(height: 12),
            _paymentSummaryCard(_delivery),
            const SizedBox(height: 12),
            _proofExpectationCard(Theme.of(context), _delivery),
            const SizedBox(height: 12),
            if (asMap(_delivery['failure'])['returnStatus'] == 'pending' &&
                asMap(_delivery['failure'])['returnRequired'] == true) ...[
              _pendingReturnCard(Theme.of(context), _delivery),
              const SizedBox(height: 12),
            ],
            _timelineCard(Theme.of(context), _delivery),
            if (_detail != null) ...[
              const SizedBox(height: 12),
              _eventTimeline(Theme.of(context)),
            ],
            if (_can('failed')) ...[
              const SizedBox(height: 12),
              OutlinedButton.icon(
                onPressed: () {
                  Navigator.of(sheetContext).pop();
                  unawaited(_reportFailure());
                },
                icon: const Icon(Icons.report_gmailerrorred_outlined),
                label: const Text('Report a problem'),
                style: OutlinedButton.styleFrom(
                  minimumSize: const Size.fromHeight(56),
                  foregroundColor: const Color(0xFFA63A32),
                  side: const BorderSide(color: Color(0xFFEFC7C1)),
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _paymentSummaryCard(Map<String, dynamic> delivery) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('Payment & earnings',
                style: TextStyle(fontWeight: FontWeight.w800)),
            const SizedBox(height: 8),
            _detailRow('Order total',
                money(delivery['totalMinor'] as num?, delivery['currency']?.toString())),
            _detailRow('Payment status',
                label(delivery['paymentStatus']?.toString())),
            _detailRow('Your earning',
                money(delivery['courierEarningMinor'] as num?, delivery['currency']?.toString())),
            if ((delivery['tipMinor'] as num? ?? 0) > 0)
              _detailRow('Tip',
                  money(delivery['tipMinor'] as num?, delivery['currency']?.toString())),
          ],
        ),
      ),
    );
  }

  Widget _detailRow(String labelText, String value) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        children: [
          Expanded(child: Text(labelText, style: const TextStyle(fontSize: 13))),
          Text(value,
              style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w800)),
        ],
      ),
    );
  }

  String _currentStepLabel(Map<String, dynamic> delivery) {
    final assignment = delivery['assignmentStatus']?.toString() ?? '';
    final order = delivery['orderStatus']?.toString() ?? '';
    if (assignment == 'delivered' || order == 'DELIVERED') {
      return 'Delivered';
    }
    if (assignment == 'failed') return 'Delivery failed';
    if (order == 'IN_TRANSIT') return 'En route to customer';
    if (assignment == 'picked_up') return 'Package collected';
    if (assignment == 'arrived_pickup') return 'At the merchant';
    return 'Heading to pickup';
  }

  Widget _pendingReturnCard(ThemeData theme, Map<String, dynamic> delivery) {
    final failure = asMap(delivery['failure']);
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: const Color(0xFFFFF4E5),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: const Color(0xFFEBCFA6)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              const Icon(
                Icons.assignment_return_outlined,
                color: Color(0xFFB26A00),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  'Return to merchant pending',
                  style: theme.textTheme.titleSmall?.copyWith(
                    fontWeight: FontWeight.w800,
                    color: const Color(0xFF8A5200),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 6),
          Text(
            '${failure['reasonLabel'] ?? 'Delivery failed'}. Hand the goods back to ${delivery['merchantName'] ?? 'the merchant'} and confirm the return.',
            style: const TextStyle(fontSize: 13, height: 1.4),
          ),
        ],
      ),
    );
  }

  Widget _proofExpectationCard(ThemeData theme, Map<String, dynamic> delivery) {
    if (_delivery['assignmentStatus'] == 'delivered') {
      return const SizedBox.shrink();
    }
    final mode = delivery['deliveryProofMode']?.toString() ?? 'handoff';
    final (icon, text) = switch (mode) {
      'otp' => (
        Icons.pin_outlined,
        'Ask the customer for their delivery code before completing the delivery.',
      ),
      'qr' => (
        Icons.qr_code_scanner,
        'Scan the customer delivery QR code before completing the delivery.',
      ),
      'photo' => (
        Icons.camera_alt_outlined,
        'Capture a delivery photo at the drop-off before completing the delivery.',
      ),
      'signature' => (
        Icons.draw_outlined,
        'Collect the recipient signature before completing the delivery.',
      ),
      _ => (
        Icons.handshake_outlined,
        'Confirm the package was handed to the right person.',
      ),
    };
    return Card(
      child: ListTile(
        leading: Icon(icon, color: const Color(0xFF2F6B4F)),
        title: Text(
          'Proof of delivery',
          style: theme.textTheme.titleSmall?.copyWith(
            fontWeight: FontWeight.w800,
          ),
        ),
        subtitle: Text(text, style: const TextStyle(height: 1.4)),
      ),
    );
  }

  IconData _actionIcon(String action) {
    switch (action) {
      case 'arrived_pickup':
        return Icons.location_on_outlined;
      case 'picked_up':
        return Icons.inventory_2_outlined;
      case 'in_transit':
        return Icons.two_wheeler;
      case 'delivered':
        return Icons.task_alt;
      case 'returned':
        return Icons.keyboard_return;
      default:
        return Icons.arrow_forward;
    }
  }

  Widget _timelineCard(ThemeData theme, Map<String, dynamic> delivery) {
    final rows = <(String, Object?, IconData)>[
      ('Accepted', delivery['acceptedAt'], Icons.assignment_turned_in_outlined),
      ('At merchant', delivery['arrivedAt'], Icons.storefront),
      ('Picked up', delivery['pickedUpAt'], Icons.inventory_2_outlined),
      ('Delivered', delivery['deliveredAt'], Icons.task_alt),
    ];
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Delivery timeline',
              style: theme.textTheme.titleSmall?.copyWith(
                fontWeight: FontWeight.w800,
              ),
            ),
            const SizedBox(height: 10),
            for (final row in rows)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 4),
                child: Row(
                  children: [
                    Icon(
                      row.$2 == null ? row.$3 : Icons.check_circle,
                      size: 17,
                      color: row.$2 == null
                          ? const Color(0xFFB9BDB4)
                          : const Color(0xFF2F6B4F),
                    ),
                    const SizedBox(width: 8),
                    SizedBox(
                      width: 96,
                      child: Text(
                        row.$1,
                        style: TextStyle(
                          fontSize: 12,
                          color: row.$2 == null
                              ? const Color(0xFF9AA096)
                              : const Color(0xFF20261F),
                        ),
                      ),
                    ),
                    Expanded(
                      child: Text(
                        row.$2 == null
                            ? 'Pending'
                            : shortDate(row.$2.toString()),
                        style: const TextStyle(
                          fontSize: 12,
                          color: Color(0xFF6B7468),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _eventTimeline(ThemeData theme) {
    final events = (_detail!['timeline'] as List?) ?? const [];
    if (events.isEmpty) return const SizedBox.shrink();
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Activity',
              style: theme.textTheme.titleSmall?.copyWith(
                fontWeight: FontWeight.w800,
              ),
            ),
            const SizedBox(height: 8),
            for (final raw in events.reversed.take(6))
              Builder(
                builder: (_) {
                  final event = asMap(raw);
                  return Padding(
                    padding: const EdgeInsets.symmetric(vertical: 4),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Icon(
                          Icons.circle,
                          size: 7,
                          color: Color(0xFF88C9A3),
                        ),
                        const SizedBox(width: 8),
                        Expanded(
                          child: Text(
                            '${label(event['toStatus']?.toString())}'
                            '${(event['note']?.toString() ?? '').isEmpty ? '' : ' · ${event['note']}'}'
                            '\n${shortDate(event['at']?.toString())}',
                            style: const TextStyle(
                              fontSize: 12,
                              color: Color(0xFF6B7468),
                              height: 1.4,
                            ),
                          ),
                        ),
                      ],
                    ),
                  );
                },
              ),
          ],
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Proof of delivery
// ---------------------------------------------------------------------------

class _ProofSheet extends StatefulWidget {
  const _ProofSheet({required this.delivery});

  final Map<String, dynamic> delivery;

  @override
  State<_ProofSheet> createState() => _ProofSheetState();
}

class _ProofSheetState extends State<_ProofSheet> {
  final _otpController = TextEditingController();
  final _qrController = TextEditingController();
  final _recipientController = TextEditingController();
  final _notesController = TextEditingController();
  final _signature = _SignatureModel();
  final _picker = ImagePicker();

  String? _photoDataUrl;
  String? _error;
  bool _capturing = false;
  bool _cameraOpened = false;
  String _otpDigits = '';

  String get _mode =>
      widget.delivery['deliveryProofMode']?.toString() ?? 'handoff';

  @override
  void initState() {
    super.initState();
    if (_mode == 'photo') {
      WidgetsBinding.instance.addPostFrameCallback((_) => _capturePhoto());
    }
  }

  @override
  void dispose() {
    _otpController.dispose();
    _qrController.dispose();
    _recipientController.dispose();
    _notesController.dispose();
    super.dispose();
  }

  Future<void> _scanQr() async {
    final payload = await Navigator.of(context)
        .push<String>(MaterialPageRoute(builder: (_) => const _QrScanScreen()));
    if (payload != null && payload.isNotEmpty && mounted) {
      setState(() {
        _qrController.text = payload;
        _error = null;
      });
    }
  }

  Future<void> _capturePhoto() async {
    if (_capturing) return;
    _cameraOpened = true;
    setState(() {
      _capturing = true;
      _error = null;
    });
    try {
      final file = await _picker.pickImage(
        source: ImageSource.camera,
        maxWidth: 1080,
        imageQuality: 45,
        preferredCameraDevice: CameraDevice.rear,
      );
      if (file == null) return;
      final bytes = await file.readAsBytes();
      if (bytes.length > 480000) {
        setState(
          () => _error = 'The photo is too large. Retake it and try again.',
        );
        return;
      }
      setState(() {
        _photoDataUrl = 'data:image/jpeg;base64,${base64Encode(bytes)}';
      });
    } catch (cause) {
      if (mounted) setState(() => _error = 'Camera unavailable: $cause');
    } finally {
      if (mounted) setState(() => _capturing = false);
    }
  }

  Future<String?> _signatureDataUrl() async {
    if (_signature.isEmpty) return null;
    final picture = _signature.toPicture();
    final image = await picture.toImage(640, 240);
    final data = await image.toByteData(format: ui.ImageByteFormat.png);
    image.dispose();
    if (data == null) return null;
    return 'data:image/png;base64,${base64Encode(data.buffer.asUint8List())}';
  }

  Future<void> _complete() async {
    final notes = _notesController.text.trim();
    final recipient = _recipientController.text.trim();
    Map<String, Object?>? body;
    switch (_mode) {
      case 'otp':
        final code = _otpDigits;
        if (!RegExp(r'^\d{4,12}$').hasMatch(code)) {
          setState(() => _error = 'Enter the 4–12 digit delivery code.');
          return;
        }
        body = {'proofCode': code};
      case 'qr':
        final payload = _qrController.text.trim();
        if (payload.isEmpty) {
          setState(() => _error = 'Scan or enter the customer QR code.');
          return;
        }
        body = {'proofCode': payload};
      case 'photo':
        if (_photoDataUrl == null) {
          setState(() => _error = 'Capture a delivery photo first.');
          return;
        }
        body = {'proofStorageKey': _photoDataUrl};
      case 'signature':
        if (recipient.length < 2) {
          setState(() => _error = 'Enter the name of the person signing.');
          return;
        }
        final dataUrl = await _signatureDataUrl();
        if (dataUrl == null) {
          setState(() => _error = 'Collect the recipient signature first.');
          return;
        }
        body = {'proofStorageKey': dataUrl, 'recipientName': recipient};
      default:
        body = {if (recipient.isNotEmpty) 'recipientName': recipient};
    }
    if (notes.isNotEmpty) body['notes'] = notes;
    if (!mounted) return;
    Navigator.of(context).pop(body);
  }

  void _pressDigit(String digit) {
    if (_otpDigits.length >= 6) return;
    setState(() {
      _otpDigits += digit;
      _otpController.text = _otpDigits;
      _error = null;
    });
    HapticFeedback.selectionClick();
  }

  void _eraseDigit() {
    if (_otpDigits.isEmpty) return;
    setState(() {
      _otpDigits = _otpDigits.substring(0, _otpDigits.length - 1);
      _otpController.text = _otpDigits;
      _error = null;
    });
  }

  Future<void> _openFullScreenSignature() async {
    await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        fullscreenDialog: true,
        builder: (_) => _FullScreenSignatureScreen(model: _signature),
      ),
    );
    if (mounted) setState(() {});
  }

  Widget _otpKeypad() {
    return Column(
      children: [
        Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            for (var i = 0; i < 6; i++)
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4),
                child: Container(
                  width: 42,
                  height: 56,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    color: Colors.white,
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(
                      color: i < _otpDigits.length
                          ? const Color(0xFF1F6A45)
                          : const Color(0xFFC9D3CA),
                      width: i < _otpDigits.length ? 2 : 1,
                    ),
                  ),
                  child: Text(
                    i < _otpDigits.length ? _otpDigits[i] : '',
                    style: const TextStyle(
                      fontSize: 28,
                      fontWeight: FontWeight.w900,
                    ),
                  ),
                ),
              ),
          ],
        ),
        const SizedBox(height: 14),
        for (final row in const [
          ['1', '2', '3'],
          ['4', '5', '6'],
          ['7', '8', '9'],
          ['', '0', '⌫'],
        ])
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Row(
              children: [
                for (final key in row)
                  Expanded(
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 4),
                      child: SizedBox(
                        height: 64,
                        child: key.isEmpty
                            ? const SizedBox.shrink()
                            : OutlinedButton(
                                onPressed: key == '⌫'
                                    ? _eraseDigit
                                    : () => _pressDigit(key),
                                style: OutlinedButton.styleFrom(
                                  shape: RoundedRectangleBorder(
                                    borderRadius: BorderRadius.circular(12),
                                  ),
                                ),
                                child: Text(
                                  key,
                                  style: const TextStyle(
                                    fontSize: 24,
                                    fontWeight: FontWeight.w800,
                                  ),
                                ),
                              ),
                      ),
                    ),
                  ),
              ],
            ),
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final bottom = MediaQuery.of(context).viewInsets.bottom;
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 18, 20, 18 + bottom),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Proof of delivery',
              style: theme.textTheme.titleLarge?.copyWith(
                fontWeight: FontWeight.w800,
              ),
            ),
            const SizedBox(height: 4),
            Text(
              _modeDescription(),
              style: const TextStyle(color: Color(0xFF6B7468), fontSize: 13),
            ),
            const SizedBox(height: 16),
            if (_mode == 'otp') _otpKeypad(),
            if (_mode == 'qr') ...[
              TextField(
                controller: _qrController,
                decoration: const InputDecoration(
                  labelText: 'QR payload',
                  hintText: 'Scan the customer QR code',
                ),
              ),
              const SizedBox(height: 10),
              OutlinedButton.icon(
                onPressed: _scanQr,
                icon: const Icon(Icons.qr_code_scanner),
                label: const Text('Scan QR code'),
              ),
            ],
            if (_mode == 'photo') ...[
              if (_photoDataUrl != null)
                ClipRRect(
                  borderRadius: BorderRadius.circular(12),
                  child: Image.memory(
                    base64Decode(_photoDataUrl!.split(',').last),
                    height: 160,
                    width: double.infinity,
                    fit: BoxFit.cover,
                  ),
                ),
              const SizedBox(height: 8),
              SizedBox(
                width: double.infinity,
                height: 56,
                child: OutlinedButton.icon(
                  onPressed: _capturing ? null : _capturePhoto,
                  icon: const Icon(Icons.camera_alt_outlined),
                  label: Text(
                    _capturing
                        ? 'Opening camera…'
                        : _photoDataUrl == null
                        ? 'Capture delivery photo'
                        : 'Retake photo',
                  ),
                ),
              ),
              if (!_cameraOpened)
                const Padding(
                  padding: EdgeInsets.only(top: 6),
                  child: Text(
                    'Camera opens directly in photo mode.',
                    style: TextStyle(fontSize: 12, color: Color(0xFF6B7468)),
                  ),
                ),
            ],
            if (_mode == 'signature') ...[
              TextField(
                controller: _recipientController,
                decoration: const InputDecoration(labelText: 'Recipient name'),
              ),
              const SizedBox(height: 10),
              SizedBox(
                width: double.infinity,
                height: 56,
                child: FilledButton.icon(
                  onPressed: _openFullScreenSignature,
                  icon: const Icon(Icons.draw_outlined),
                  label: Text(
                    _signature.isEmpty
                        ? 'Open full-screen signature pad'
                        : 'Edit full-screen signature',
                  ),
                ),
              ),
              const SizedBox(height: 6),
              Text(
                _signature.isEmpty
                    ? 'Ask the recipient to sign on the full-screen pad.'
                    : 'Signature captured.',
                style: const TextStyle(
                  fontSize: 12,
                  color: Color(0xFF6B7468),
                ),
              ),
            ],
            if (_mode == 'handoff')
              TextField(
                controller: _recipientController,
                textCapitalization: TextCapitalization.words,
                decoration: const InputDecoration(
                  labelText: 'Received by (optional)',
                ),
              ),
            const SizedBox(height: 10),
            TextField(
              controller: _notesController,
              maxLines: 2,
              maxLength: 500,
              decoration: const InputDecoration(
                labelText: 'Delivery notes (optional)',
                counterText: '',
              ),
            ),
            if (_error != null) ...[
              const SizedBox(height: 8),
              ErrorBanner(message: _error!),
            ],
            const SizedBox(height: 10),
            const Row(
              children: [
                Icon(Icons.cloud_off_outlined,
                    size: 16, color: Color(0xFF8A5A00)),
                SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'Saved on this phone, will upload when your connection returns.',
                    style: TextStyle(
                      fontSize: 12,
                      color: Color(0xFF8A5A00),
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 14),
            SizedBox(
              width: double.infinity,
              height: 56,
              child: FilledButton.icon(
                onPressed: _complete,
                icon: const Icon(Icons.verified_outlined),
                label: const Text('Verify and complete delivery'),
              ),
            ),
          ],
        ),
      ),
    );
  }

  String _modeDescription() {
    switch (_mode) {
      case 'otp':
        return 'Enter the delivery code shown on the customer app.';
      case 'qr':
        return 'Scan the customer delivery QR code.';
      case 'photo':
        return 'Capture the package at the drop-off location.';
      case 'signature':
        return 'Collect a signature from the person receiving the package.';
      default:
        return 'Confirm the package was handed to the right person.';
    }
  }
}

class _FailureSheet extends StatefulWidget {
  const _FailureSheet({required this.delivery});

  final Map<String, dynamic> delivery;

  @override
  State<_FailureSheet> createState() => _FailureSheetState();
}

class _FailureSheetState extends State<_FailureSheet> {
  static const _primaryCodes = <String>[
    'recipient_unavailable',
    'inaccessible_address',
    'recipient_refused',
    'other',
  ];

  static const _reasons = <Map<String, Object>>[
    {
      'code': 'recipient_unavailable',
      'label': 'Customer not reachable',
      'requiresReturn': true,
      'requiresNotes': false,
    },
    {
      'code': 'inaccessible_address',
      'label': 'Wrong address',
      'requiresReturn': true,
      'requiresNotes': false,
    },
    {
      'code': 'recipient_refused',
      'label': 'Refused delivery',
      'requiresReturn': true,
      'requiresNotes': false,
    },
    {
      'code': 'other',
      'label': 'Other',
      'requiresReturn': true,
      'requiresNotes': true,
    },
    {
      'code': 'damaged_goods',
      'label': 'Goods damaged',
      'requiresReturn': true,
      'requiresNotes': true,
    },
    {
      'code': 'order_not_ready',
      'label': 'Order not ready at pickup',
      'requiresReturn': false,
      'requiresNotes': false,
    },
    {
      'code': 'safety_concern',
      'label': 'Safety concern',
      'requiresReturn': true,
      'requiresNotes': true,
    },
    {
      'code': 'vehicle_issue',
      'label': 'Vehicle breakdown',
      'requiresReturn': false,
      'requiresNotes': false,
    },
  ];

  bool _showMore = false;
  final _notesController = TextEditingController();
  late String _code;
  late bool _returnRequired;
  String? _error;

  @override
  void initState() {
    super.initState();
    _code = _reasons.first['code']! as String;
    _returnRequired = _reasons.first['requiresReturn']! as bool;
  }

  @override
  void dispose() {
    _notesController.dispose();
    super.dispose();
  }

  Map<String, Object> get _reason =>
      _reasons.firstWhere((reason) => reason['code'] == _code);

  void _submit() {
    final notes = _notesController.text.trim();
    if (_reason['requiresNotes'] == true && notes.length < 10) {
      setState(
        () => _error = 'Describe what happened in at least 10 characters.',
      );
      return;
    }
    Navigator.of(context).pop(<String, Object?>{
      'failureReason': _code,
      'notes': notes,
      'returnRequired': _returnRequired,
    });
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final bottom = MediaQuery.of(context).viewInsets.bottom;
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 18, 20, 18 + bottom),
      child: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Report a delivery problem',
              style: theme.textTheme.titleLarge?.copyWith(
                fontWeight: FontWeight.w800,
              ),
            ),
            const SizedBox(height: 4),
            const Text(
              'This closes the delivery and alerts the customer and operations.',
              style: TextStyle(color: Color(0xFF6B7468), fontSize: 13),
            ),
            const SizedBox(height: 16),
            Text(
              'Choose a reason',
              style: theme.textTheme.titleSmall
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 8),
            for (final reason in _reasons.where(
              (item) =>
                  _showMore ||
                  _primaryCodes.contains(item['code']! as String),
            ))
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: SizedBox(
                  width: double.infinity,
                  height: 60,
                  child: OutlinedButton.icon(
                    onPressed: () {
                      setState(() {
                        _code = reason['code']! as String;
                        _returnRequired = reason['requiresReturn']! as bool;
                        _error = null;
                      });
                      HapticFeedback.selectionClick();
                    },
                    icon: Icon(
                      _code == reason['code']
                          ? Icons.radio_button_checked
                          : Icons.radio_button_unchecked,
                    ),
                    label: Align(
                      alignment: Alignment.centerLeft,
                      child: Text(
                        reason['label']! as String,
                        style: const TextStyle(
                          fontSize: 15,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                    ),
                    style: OutlinedButton.styleFrom(
                      foregroundColor: _code == reason['code']
                          ? const Color(0xFFA63A32)
                          : null,
                      side: BorderSide(
                        color: _code == reason['code']
                            ? const Color(0xFFA63A32)
                            : const Color(0xFFD5DCD3),
                        width: _code == reason['code'] ? 2 : 1,
                      ),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12),
                      ),
                    ),
                  ),
                ),
              ),
            TextButton.icon(
              onPressed: () => setState(() => _showMore = !_showMore),
              icon: Icon(_showMore
                  ? Icons.expand_less
                  : Icons.expand_more),
              label: Text(_showMore ? 'Fewer reasons' : 'More reasons'),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: _notesController,
              maxLines: 3,
              maxLength: 500,
              decoration: InputDecoration(
                labelText: _reason['requiresNotes'] == true
                    ? 'What happened? (required)'
                    : 'What happened? (optional)',
                counterText: '',
              ),
            ),
            SwitchListTile.adaptive(
              contentPadding: EdgeInsets.zero,
              title: const Text('Return goods to merchant'),
              subtitle: const Text(
                'A pending return will appear until you confirm hand-back.',
                style: TextStyle(fontSize: 12),
              ),
              value: _returnRequired,
              onChanged: (value) => setState(() => _returnRequired = value),
            ),
            if (_error != null) ...[
              const SizedBox(height: 8),
              ErrorBanner(message: _error!),
            ],
            const SizedBox(height: 8),
            const Text(
              'Saved on this phone, will upload when your connection returns.',
              style: TextStyle(
                fontSize: 12,
                color: Color(0xFF8A5A00),
                fontWeight: FontWeight.w700,
              ),
            ),
            const SizedBox(height: 14),
            SizedBox(
              width: double.infinity,
              height: 56,
              child: FilledButton.icon(
                onPressed: _submit,
                style: FilledButton.styleFrom(
                  backgroundColor: const Color(0xFFA63A32),
                ),
                icon: const Icon(Icons.report_gmailerrorred_outlined),
                label: const Text('Report failed delivery'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _QrScanScreen extends StatefulWidget {
  const _QrScanScreen();

  @override
  State<_QrScanScreen> createState() => _QrScanScreenState();
}

class _QrScanScreenState extends State<_QrScanScreen> {
  final _controller = MobileScannerController(
    detectionSpeed: DetectionSpeed.noDuplicates,
    formats: const [BarcodeFormat.qrCode],
  );
  bool _handled = false;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  void _onDetect(BarcodeCapture capture) {
    if (_handled) return;
    final barcodes = capture.barcodes;
    if (barcodes.isEmpty) return;
    final value = barcodes.first.rawValue;
    if (value == null || value.isEmpty) return;
    _handled = true;
    Navigator.of(context).pop(value);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        title: const Text('Scan delivery QR'),
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        actions: [
          IconButton(
            tooltip: 'Toggle torch',
            onPressed: () => _controller.toggleTorch(),
            icon: const Icon(Icons.flashlight_on_outlined),
          ),
        ],
      ),
      body: Stack(
        children: [
          MobileScanner(controller: _controller, onDetect: _onDetect),
          Align(
            alignment: Alignment.bottomCenter,
            child: Container(
              margin: const EdgeInsets.all(24),
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: Colors.black.withValues(alpha: 0.65),
                borderRadius: BorderRadius.circular(12),
              ),
              child: const Text(
                'Point the camera at the customer delivery QR code.',
                textAlign: TextAlign.center,
                style: TextStyle(color: Colors.white),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// Signature capture
// ---------------------------------------------------------------------------

class _SignatureModel {
  final List<List<Offset>> strokes = [];
  List<Offset>? _current;

  bool get isEmpty =>
      strokes.isEmpty || strokes.every((stroke) => stroke.length < 2);

  void clear() {
    strokes.clear();
    _current = null;
  }

  void start(Offset point) {
    _current = [point];
    strokes.add(_current!);
  }

  void extend(Offset point) {
    _current?.add(point);
  }

  void end() {
    _current = null;
  }

  ui.Picture toPicture() {
    const size = Size(640, 240);
    final recorder = ui.PictureRecorder();
    final canvas = Canvas(recorder);
    canvas.drawRect(
      Rect.fromLTWH(0, 0, size.width, size.height),
      Paint()..color = Colors.white,
    );
    final paint = Paint()
      ..color = const Color(0xFF20261F)
      ..strokeWidth = 3.2
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round
      ..style = PaintingStyle.stroke;
    for (final stroke in strokes) {
      if (stroke.length < 2) continue;
      final path = Path()
        ..moveTo(stroke.first.dx * size.width, stroke.first.dy * size.height);
      for (final point in stroke.skip(1)) {
        path.lineTo(point.dx * size.width, point.dy * size.height);
      }
      canvas.drawPath(path, paint);
    }
    return recorder.endRecording();
  }
}

class _SignaturePad extends StatefulWidget {
  const _SignaturePad({required this.model});

  final _SignatureModel model;

  @override
  State<_SignaturePad> createState() => _SignaturePadState();
}

class _SignaturePadState extends State<_SignaturePad> {
  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        Offset normalize(Offset local) => Offset(
          (local.dx / constraints.maxWidth).clamp(0.0, 1.0),
          (local.dy / constraints.maxHeight).clamp(0.0, 1.0),
        );
        return GestureDetector(
          behavior: HitTestBehavior.opaque,
          onPanStart: (details) {
            setState(
              () => widget.model.start(normalize(details.localPosition)),
            );
          },
          onPanUpdate: (details) {
            setState(
              () => widget.model.extend(normalize(details.localPosition)),
            );
          },
          onPanEnd: (_) => widget.model.end(),
          child: CustomPaint(
            painter: _SignaturePainter(widget.model),
            size: Size.infinite,
          ),
        );
      },
    );
  }
}

class _SignaturePainter extends CustomPainter {
  _SignaturePainter(this.model);

  final _SignatureModel model;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = const Color(0xFF20261F)
      ..strokeWidth = 2.6
      ..strokeCap = StrokeCap.round
      ..style = PaintingStyle.stroke;
    for (final stroke in model.strokes) {
      if (stroke.length < 2) continue;
      final path = Path()
        ..moveTo(stroke.first.dx * size.width, stroke.first.dy * size.height);
      for (final point in stroke.skip(1)) {
        path.lineTo(point.dx * size.width, point.dy * size.height);
      }
      canvas.drawPath(path, paint);
    }
  }

  @override
  bool shouldRepaint(covariant _SignaturePainter oldDelegate) => true;
}

class _CourierStarRating extends StatelessWidget {
  const _CourierStarRating({
    required this.value,
    this.onChanged,
    this.size = 32,
  });

  final int value;
  final ValueChanged<int>? onChanged;
  final double size;

  @override
  Widget build(BuildContext context) {
    final interactive = onChanged != null;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        for (var index = 1; index <= 5; index++) ...[
          if (index > 1) const SizedBox(width: 4),
          InkWell(
            borderRadius: BorderRadius.circular(20),
            onTap: interactive ? () => onChanged!(index) : null,
            child: Padding(
              padding: const EdgeInsets.all(2),
              child: Icon(
                value >= index ? Icons.star_rounded : Icons.star_border_rounded,
                size: size,
                color: const Color(0xFFE8613D),
              ),
            ),
          ),
        ],
      ],
    );
  }
}

class _CourierReviewAvatar extends StatelessWidget {
  const _CourierReviewAvatar({required this.name, required this.avatarUrl});

  final String? name;
  final String? avatarUrl;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final label = (name ?? '').trim();
    final initial = label.isEmpty ? '?' : label[0].toUpperCase();
    final url = avatarUrl?.trim();
    const radius = 22.0;
    if (url != null && url.isNotEmpty) {
      return CircleAvatar(
        radius: radius,
        backgroundColor: theme.colorScheme.primaryContainer,
        backgroundImage: CachedNetworkImageProvider(url, cacheKey: url),
        onBackgroundImageError: (_, _) {},
        child: const SizedBox.shrink(),
      );
    }
    return CircleAvatar(
      radius: radius,
      backgroundColor: theme.colorScheme.primaryContainer,
      child: Text(
        initial,
        style: TextStyle(
          fontWeight: FontWeight.w800,
          color: theme.colorScheme.onPrimaryContainer,
          fontSize: radius * 0.8,
        ),
      ),
    );
  }
}

class _CourierReviewSheet extends StatefulWidget {
  const _CourierReviewSheet({
    required this.client,
    required this.orderId,
    required this.reviewContext,
  });

  final ApiClient client;
  final String orderId;
  final Map<String, dynamic> reviewContext;

  @override
  State<_CourierReviewSheet> createState() => _CourierReviewSheetState();
}

class _CourierReviewSheetState extends State<_CourierReviewSheet> {
  final Map<String, int> _ratings = {};
  final Map<String, TextEditingController> _comments = {};
  bool _submitting = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    for (final target in asList(widget.reviewContext['targets'])) {
      final type = target['subjectType']?.toString();
      if (type == null) continue;
      _ratings[type] = 0;
      _comments[type] = TextEditingController();
    }
  }

  @override
  void dispose() {
    for (final controller in _comments.values) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> _submit() async {
    final targets = asList(widget.reviewContext['targets'])
        .where((target) => target['canReview'] == true)
        .toList();
    final selected = targets.where((target) {
      final type = target['subjectType']?.toString();
      return type != null && (_ratings[type] ?? 0) > 0;
    }).toList();
    if (selected.isEmpty) {
      setState(() => _error = 'Select a star rating before submitting.');
      return;
    }
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      for (final target in selected) {
        final type = target['subjectType']!.toString();
        final comment = _comments[type]?.text.trim();
        await widget.client.post('/v1/reviews', {
          'orderId': widget.orderId,
          'subjectType': type,
          'rating': _ratings[type],
          'comment': (comment == null || comment.isEmpty) ? null : comment,
        });
      }
      if (mounted) Navigator.of(context).pop(true);
    } catch (cause) {
      if (mounted) {
        setState(() {
          _submitting = false;
          _error = cause.toString();
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final targets = asList(widget.reviewContext['targets']);
    final pending = targets
        .where((target) => target['canReview'] == true)
        .toList();
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: SafeArea(
        top: false,
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxHeight: MediaQuery.sizeOf(context).height * 0.86,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 0, 20, 6),
                child: Row(
                  children: [
                    Icon(
                      Icons.rate_review_rounded,
                      color: theme.colorScheme.primary,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        'Rate this delivery',
                        style: theme.textTheme.titleLarge?.copyWith(
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: Text(
                    pending.isEmpty
                        ? 'You have reviewed everyone on this order.'
                        : 'Share your experience with the customer and merchant.',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
                ),
              ),
              Flexible(
                child: ListView(
                  shrinkWrap: true,
                  padding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
                  children: [
                    for (final target in targets) _targetCard(target),
                    if (_error != null) ...[
                      const SizedBox(height: 8),
                      Text(
                        _error!,
                        style: TextStyle(
                          color: theme.colorScheme.error,
                          fontSize: 13,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
                child: Row(
                  children: [
                    Expanded(
                      child: OutlinedButton(
                        onPressed: _submitting
                            ? null
                            : () => Navigator.of(context).pop(),
                        child: const Text('Close'),
                      ),
                    ),
                    if (pending.isNotEmpty) ...[
                      const SizedBox(width: 12),
                      Expanded(
                        child: FilledButton(
                          onPressed: _submitting ? null : _submit,
                          child: _submitting
                              ? const SizedBox(
                                  width: 18,
                                  height: 18,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                  ),
                                )
                              : const Text('Submit'),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _targetCard(Map<String, dynamic> target) {
    final theme = Theme.of(context);
    final type = target['subjectType']?.toString() ?? '';
    final canReview = target['canReview'] == true;
    final hasReview = target['reviewId'] != null;
    final existingRating = (target['rating'] as num?)?.toInt();
    final existingComment = target['comment']?.toString();
    final average = (target['ratingAverage'] as num?)?.toDouble() ?? 0;
    final count = (target['ratingCount'] as num?)?.toInt() ?? 0;
    return Card(
      margin: const EdgeInsets.only(bottom: 12),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 14, 14, 12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                _CourierReviewAvatar(
                  name: target['name']?.toString(),
                  avatarUrl: target['avatarUrl']?.toString(),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        target['name']?.toString() ?? label(type),
                        style: const TextStyle(
                          fontWeight: FontWeight.w800,
                          fontSize: 15,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Row(
                        children: [
                          Text(
                            label(type),
                            style: theme.textTheme.labelSmall?.copyWith(
                              color: theme.colorScheme.onSurfaceVariant,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          if (count > 0) ...[
                            const SizedBox(width: 8),
                            const Icon(
                              Icons.star_rounded,
                              size: 14,
                              color: Color(0xFFE8613D),
                            ),
                            const SizedBox(width: 2),
                            Text(
                              '${average.toStringAsFixed(1)} ($count)',
                              style: theme.textTheme.labelSmall?.copyWith(
                                color: theme.colorScheme.onSurfaceVariant,
                              ),
                            ),
                          ],
                        ],
                      ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            if (canReview) ...[
              _CourierStarRating(
                value: _ratings[type] ?? 0,
                onChanged: (value) => setState(() => _ratings[type] = value),
              ),
              const SizedBox(height: 8),
              TextField(
                controller: _comments[type],
                maxLines: 3,
                maxLength: 1000,
                textCapitalization: TextCapitalization.sentences,
                decoration: const InputDecoration(
                  labelText: 'Comment (optional)',
                  hintText: 'Tell others about your experience',
                  border: OutlineInputBorder(),
                  isDense: true,
                ),
              ),
            ] else if (hasReview) ...[
              Row(
                children: [
                  _CourierStarRating(value: existingRating ?? 0, size: 22),
                  const SizedBox(width: 8),
                  Text(
                    'Reviewed',
                    style: theme.textTheme.labelMedium?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ],
              ),
              if (existingComment != null &&
                  existingComment.trim().isNotEmpty) ...[
                const SizedBox(height: 6),
                Text(
                  '"${existingComment.trim()}"',
                  style: theme.textTheme.bodySmall?.copyWith(
                    fontStyle: FontStyle.italic,
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                ),
              ],
            ],
          ],
        ),
      ),
    );
  }
}

/// Opens the two-way review sheet for [orderId] from anywhere in the courier
/// app (for example, the pending-reviews list on the Today tab).
Future<void> showCourierReviewFlow(
  BuildContext context,
  ApiClient client,
  String orderId,
) async {
  Map<String, dynamic> reviewContext;
  try {
    reviewContext = asMap(await client.get('/v1/reviews/order/$orderId'));
  } on ApiException catch (cause) {
    if (context.mounted) {
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(cause.message)));
    }
    return;
  } catch (cause) {
    if (context.mounted) {
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(cause.toString())));
    }
    return;
  }
  if (!context.mounted) return;
  final submitted = await showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    showDragHandle: true,
    shape: const RoundedRectangleBorder(
      borderRadius: BorderRadius.vertical(top: Radius.circular(22)),
    ),
    builder: (_) => _CourierReviewSheet(
      client: client,
      orderId: orderId,
      reviewContext: reviewContext,
    ),
  );
  if (submitted == true && context.mounted) {
    ScaffoldMessenger.of(context).showSnackBar(
      const SnackBar(content: Text('Thanks! Your review was submitted.')),
    );
  }
}

/// Lightweight street map that previews the calculated delivery route,
/// distance, and ETA behind the shared MapsClient interface.
class _GuidedMiniMap extends StatefulWidget {
  const _GuidedMiniMap({
    required this.client,
    required this.orderId,
    required this.pickup,
    required this.dropoff,
    required this.focus,
    required this.isPickupLeg,
  });

  final ApiClient client;
  final String orderId;
  final LatLng? pickup;
  final LatLng? dropoff;
  final LatLng focus;
  final bool isPickupLeg;

  @override
  State<_GuidedMiniMap> createState() => _GuidedMiniMapState();
}

class _GuidedMiniMapState extends State<_GuidedMiniMap> {
  late final MapsClient _maps = MapsClient(
    get: widget.client.get,
    post: widget.client.post,
    apiBaseUrl: apiBaseUrl,
  );

  MapLibreMapController? _map;
  String _styleUrl = resolveAbsoluteMapStyleUrl(defaultMapStylePath, apiBaseUrl);
  CalculatedRoute? _route;
  bool _styleReady = false;
  bool _drawn = false;

  @override
  void initState() {
    super.initState();
    unawaited(_loadMapData());
  }

  @override
  void didUpdateWidget(covariant _GuidedMiniMap oldWidget) {
    super.didUpdateWidget(oldWidget);
    final changed =
        oldWidget.orderId != widget.orderId ||
        oldWidget.pickup != widget.pickup ||
        oldWidget.dropoff != widget.dropoff ||
        oldWidget.focus != widget.focus ||
        oldWidget.isPickupLeg != widget.isPickupLeg;
    if (changed) {
      _drawn = false;
      unawaited(_loadMapData());
    }
  }

  Future<void> _loadMapData() async {
    final config = await _maps.getConfig();
    if (!mounted) return;
    final nextStyle = config.styleUrl(apiBaseUrl);
    if (nextStyle != _styleUrl) {
      setState(() {
        _styleUrl = nextStyle;
        _styleReady = false;
        _drawn = false;
      });
    }
    CalculatedRoute? route;
    if (widget.pickup != null && widget.dropoff != null) {
      route = await _maps.fetchDeliveryRoute(
        orderId: widget.orderId,
        destination: widget.dropoff,
        target: 'auto',
        alternates: 0,
        detourFactor: config.detourFactor,
      );
      if (route.geometry.length < 2) {
        route = await _maps.calculateRoute(
          locations: [widget.pickup!, widget.dropoff!],
          alternates: 0,
          detourFactor: config.detourFactor,
        );
      }
    }
    if (!mounted) return;
    setState(() {
      _route = route;
      _drawn = false;
    });
    unawaited(_draw());
  }

  Future<void> _draw() async {
    final map = _map;
    if (!_styleReady || map == null || _drawn) return;
    _drawn = true;
    try {
      await map.clearCircles();
      await map.clearLines();
      final pickup = widget.pickup;
      final dropoff = widget.dropoff;
      final routeGeometry = _route?.geometry ??
          (pickup != null && dropoff != null
              ? <LatLng>[pickup, dropoff]
              : const <LatLng>[]);
      if (routeGeometry.length >= 2) {
        await map.addLine(
          LineOptions(
            geometry: routeGeometry,
            lineColor: '#143A24',
            lineWidth: 6.5,
            lineOpacity: 0.65,
            lineJoin: 'round',
          ),
        );
        await map.addLine(
          LineOptions(
            geometry: routeGeometry,
            lineColor: _route?.isRoadRoute == true ? '#2E9E62' : '#0B6E99',
            lineWidth: 3.5,
            lineOpacity: 0.94,
            lineJoin: 'round',
          ),
        );
      }
      if (pickup != null) {
        await map.addCircle(
          CircleOptions(
            geometry: pickup,
            circleRadius: pickup == widget.focus ? 10 : 7,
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
            circleRadius: dropoff == widget.focus ? 10 : 7,
            circleColor: '#E8613D',
            circleStrokeColor: '#FFFFFF',
            circleStrokeWidth: 2.5,
          ),
        );
      }
      final fitPoints = <LatLng>[
        ...routeGeometry,
        ?pickup,
        ?dropoff,
      ];
      if (fitPoints.length >= 2) {
        var south = fitPoints.first.latitude;
        var north = fitPoints.first.latitude;
        var west = fitPoints.first.longitude;
        var east = fitPoints.first.longitude;
        for (final point in fitPoints.skip(1)) {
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
            left: 32,
            right: 32,
            top: 28,
            bottom: 42,
          ),
          duration: const Duration(milliseconds: 250),
        );
      } else {
        await map.animateCamera(
          CameraUpdate.newLatLngZoom(widget.focus, 15),
          duration: const Duration(milliseconds: 250),
        );
      }
    } catch (_) {
      _drawn = false;
    }
  }

  String _summaryLabel() {
    final route = _route;
    if (route == null) {
      return widget.isPickupLeg ? 'Tap to navigate to pickup' : 'Tap to navigate to customer';
    }
    final prefix = route.isEstimate ? '~' : '';
    final dist = formatDistanceMeters(route.distanceMeters);
    final eta = formatDurationSeconds(route.durationSeconds);
    final kind = route.isRoadRoute ? 'road' : 'est.';
    return '$prefix$dist · $prefix$eta ($kind)';
  }

  @override
  Widget build(BuildContext context) {
    return Stack(
      children: [
        MapLibreMap(
          key: ValueKey(_styleUrl),
          styleString: _styleUrl,
          initialCameraPosition:
              CameraPosition(target: widget.focus, zoom: 14),
          rotateGesturesEnabled: false,
          tiltGesturesEnabled: false,
          scrollGesturesEnabled: false,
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
          left: 10,
          bottom: 10,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
            decoration: BoxDecoration(
              color: Colors.white.withValues(alpha: 0.94),
              borderRadius: BorderRadius.circular(999),
            ),
            child: Text(
              _summaryLabel(),
              style: const TextStyle(
                fontSize: 11,
                fontWeight: FontWeight.w800,
                color: Color(0xFF123626),
              ),
            ),
          ),
        ),
        Positioned(
          right: 10,
          top: 10,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
            decoration: BoxDecoration(
              color: const Color(0xFF123626).withValues(alpha: 0.88),
              borderRadius: BorderRadius.circular(999),
            ),
            child: const Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(Icons.open_in_full_rounded, size: 12, color: Colors.white),
                SizedBox(width: 4),
                Text(
                  'Open map',
                  style: TextStyle(
                    fontSize: 10,
                    fontWeight: FontWeight.w700,
                    color: Colors.white,
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

/// Requires a deliberate horizontal slide so a pocket tap cannot confirm an
/// irreversible delivery step.
class _SlideToConfirm extends StatefulWidget {
  const _SlideToConfirm({
    required this.label,
    required this.enabled,
    required this.onConfirm,
  });

  final String label;
  final bool enabled;
  final VoidCallback onConfirm;

  @override
  State<_SlideToConfirm> createState() => _SlideToConfirmState();
}

class _SlideToConfirmState extends State<_SlideToConfirm> {
  double _dragX = 0;
  double _maxDrag = 0;
  bool _completed = false;

  void _endDrag(DragEndDetails details) {
    if (!widget.enabled || _completed) return;
    if (_maxDrag > 0 && _dragX >= _maxDrag * 0.72) {
      setState(() {
        _dragX = _maxDrag;
        _completed = true;
      });
      HapticFeedback.heavyImpact();
      widget.onConfirm();
    } else {
      setState(() => _dragX = 0);
    }
  }

  @override
  Widget build(BuildContext context) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final thumbSize = 56.0;
        _maxDrag = (constraints.maxWidth - thumbSize).clamp(0.0, 10000.0);
        final progress = _maxDrag > 0 ? (_dragX / _maxDrag).clamp(0.0, 1.0) : 0.0;
        return GestureDetector(
          onHorizontalDragStart: widget.enabled ? (_) {} : null,
          onHorizontalDragUpdate: widget.enabled && !_completed
              ? (details) {
                  setState(() {
                    _dragX =
                        (_dragX + details.delta.dx).clamp(0.0, _maxDrag);
                  });
                }
              : null,
          onHorizontalDragEnd: widget.enabled && !_completed ? _endDrag : null,
          child: AnimatedContainer(
            duration: AppMotion.normal,
            height: 64,
            decoration: BoxDecoration(
              color: widget.enabled
                  ? const Color(0xFF1F6A45)
                  : const Color(0xFF96A89C),
              borderRadius: BorderRadius.circular(16),
            ),
            child: Stack(
              alignment: Alignment.centerLeft,
              children: [
                AnimatedPositioned(
                  duration: _completed ? Duration.zero : AppMotion.normal,
                  left: _dragX,
                  top: 4,
                  child: Container(
                    width: thumbSize,
                    height: thumbSize,
                    decoration: BoxDecoration(
                      color: Colors.white,
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: const Icon(
                      Icons.chevron_right_rounded,
                      color: Color(0xFF1F6A45),
                      size: 30,
                    ),
                  ),
                ),
                Center(
                  child: Opacity(
                    opacity: (1 - progress * 1.4).clamp(0.0, 1.0),
                    child: Text(
                      widget.label,
                      style: const TextStyle(
                        color: Colors.white,
                        fontSize: 17,
                        fontWeight: FontWeight.w900,
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }
}

/// Full-screen signature capture for bright outdoor conditions and large writing.
class _FullScreenSignatureScreen extends StatefulWidget {
  const _FullScreenSignatureScreen({required this.model});

  final _SignatureModel model;

  @override
  State<_FullScreenSignatureScreen> createState() =>
      _FullScreenSignatureScreenState();
}

class _FullScreenSignatureScreenState extends State<_FullScreenSignatureScreen> {
  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.white,
      appBar: AppBar(
        title: const Text('Recipient signature'),
        backgroundColor: Colors.white,
        foregroundColor: const Color(0xFF123626),
        actions: [
          IconButton(
            tooltip: 'Clear signature',
            onPressed: () => setState(widget.model.clear),
            icon: const Icon(Icons.delete_outline),
          ),
        ],
      ),
      body: SafeArea(
        child: Column(
          children: [
            const Padding(
              padding: EdgeInsets.fromLTRB(20, 12, 20, 8),
              child: Text(
                'Ask the recipient to sign with their finger in the space below.',
                style: TextStyle(fontSize: 15, color: Color(0xFF6B7468)),
              ),
            ),
            Expanded(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
                child: Container(
                  clipBehavior: Clip.antiAlias,
                  decoration: BoxDecoration(
                    color: Colors.white,
                    borderRadius: BorderRadius.circular(16),
                    border: Border.all(color: const Color(0xFFD9D5C7)),
                  ),
                  child: _SignaturePad(model: widget.model),
                ),
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 8, 20, 20),
              child: SizedBox(
                width: double.infinity,
                height: 60,
                child: FilledButton(
                  onPressed: () => Navigator.of(context).pop(true),
                  child: const Text(
                    'Done',
                    style: TextStyle(fontSize: 18, fontWeight: FontWeight.w900),
                  ),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:url_launcher/url_launcher.dart';

import '../account/address_map_picker.dart';
import '../main.dart';

class ParcelScreen extends StatefulWidget {
  const ParcelScreen({super.key, required this.client});

  final ApiClient client;

  @override
  State<ParcelScreen> createState() => _ParcelScreenState();
}

class _ParcelScreenState extends State<ParcelScreen> {
  final _recipientName = TextEditingController();
  final _recipientPhone = TextEditingController(text: '+251');
  final _description = TextEditingController();
  final _notes = TextEditingController();
  AddressLocation? _pickup;
  AddressLocation? _dropoff;
  String _size = 'small';
  String _deliveryType = 'parcel';
  List<Map<String, dynamic>> _deliveryTypes = const [{'slug': 'parcel', 'displayName': 'Parcel'}];
  final List<String> _packagePhotoUploadIds = [];
  bool _uploadingPhoto = false;
  bool _busy = false;
  String? _error;
  String? _success;
  String? _pendingIdempotencyKey;
  String? _pendingRequestFingerprint;
  List<Map<String, dynamic>> _recent = [];

  @override
  void initState() {
    super.initState();
    _loadRecent();
    _loadDeliveryTypes();
  }

  Future<void> _loadDeliveryTypes() async {
    try {
      final types = await widget.client.listParcelDeliveryTypes();
      if (!mounted || types.isEmpty) return;
      setState(() {
        _deliveryTypes = types;
        if (!types.any((item) => item['slug'] == _deliveryType)) _deliveryType = types.first['slug']?.toString() ?? 'parcel';
      });
    } catch (_) {
      // Keep the request flow available if categories are temporarily unavailable.
    }
  }

  @override
  void dispose() {
    _recipientName.dispose();
    _recipientPhone.dispose();
    _description.dispose();
    _notes.dispose();
    super.dispose();
  }

  Future<void> _loadRecent() async {
    if (widget.client.session == null) return;
    try {
      final result = await widget.client.listParcelRequests(
        limit: 10,
        offset: 0,
      );
      if (mounted) setState(() => _recent = asList(result['items']));
    } catch (_) {
      // Keep the draft usable if the history endpoint is temporarily unavailable.
    }
  }

  Future<void> _addPackagePhoto() async {
    if (widget.client.session == null || _packagePhotoUploadIds.length >= 3 || _uploadingPhoto) return;
    final file = await ImagePicker().pickImage(source: ImageSource.gallery, maxWidth: 1800, imageQuality: 84);
    if (file == null || !mounted) return;
    final bytes = await file.readAsBytes();
    final type = (file.mimeType ?? 'image/jpeg').toLowerCase();
    if (bytes.isEmpty || bytes.length > 8 * 1024 * 1024 || !const {'image/jpeg', 'image/png', 'image/webp'}.contains(type)) {
      setState(() => _error = 'Choose a JPEG, PNG or WebP photo up to 8 MB.');
      return;
    }
    setState(() { _uploadingPhoto = true; _error = null; });
    String? uploadId;
    try {
      final started = asMap(await widget.client.post('/v1/social/media/uploads', {
        'fileName': file.name, 'contentType': type, 'sizeBytes': bytes.length,
        'checksumSha256': sha256.convert(bytes).toString(),
      }));
      uploadId = started['uploadId']?.toString();
      if (uploadId == null || uploadId.isEmpty) throw ApiException('Photo upload could not start.');
      const chunkSize = 512 * 1024;
      final count = (bytes.length / chunkSize).ceil();
      for (var index = 0; index < count; index++) {
        final start = index * chunkSize;
        final chunk = bytes.sublist(start, min(start + chunkSize, bytes.length));
        await widget.client.put('/v1/social/media/uploads/$uploadId/chunks/$index', {
          'dataBase64': base64Encode(chunk), 'checksumSha256': sha256.convert(chunk).toString(),
        });
      }
      await widget.client.post('/v1/social/media/uploads/$uploadId/complete');
      if (mounted) setState(() => _packagePhotoUploadIds.add(uploadId!));
    } catch (cause) {
      if (uploadId != null) { try { await widget.client.delete('/v1/social/media/uploads/$uploadId'); } catch (_) {} }
      if (mounted) setState(() => _error = _message(cause));
    } finally {
      if (mounted) setState(() => _uploadingPhoto = false);
    }
  }

  Future<void> _pickLocation({required bool pickup}) async {
    final current = pickup ? _pickup : _dropoff;
    final selected = await Navigator.of(context).push<AddressLocation>(
      MaterialPageRoute(
        builder: (_) => AddressMapPickerScreen(
          client: widget.client,
          initialLatitude: current?.latitude,
          initialLongitude: current?.longitude,
          initialAddress: current?.addressLine,
        ),
      ),
    );
    if (selected == null || !mounted) return;
    setState(() {
      if (pickup) {
        _pickup = selected;
      } else {
        _dropoff = selected;
      }
      _error = null;
    });
  }

  Future<void> _cancelParcel(String id) async {
    setState(() {
      _busy = true;
      _error = null;
      _success = null;
    });
    try {
      final result = await widget.client.cancelParcelRequest(id);
      if (!mounted) return;
      final refundStatus = result['refundStatus']?.toString();
      final refundMessage = switch (refundStatus) {
        'succeeded' => ' Your payment was refunded.',
        'processing' || 'PENDING' => ' Your refund is processing.',
        'failed' => ' Refund processing failed; contact support for help.',
        _ => '',
      };
      setState(() => _success = 'Parcel request cancelled.$refundMessage');
      await _loadRecent();
    } catch (cause) {
      if (mounted) setState(() => _error = _message(cause));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _submit() async {
    if (widget.client.session == null) {
      setState(() => _error = 'Sign in to request a courier.');
      return;
    }
    final pickup = _pickup;
    final dropoff = _dropoff;
    final phone = _recipientPhone.text.trim().replaceAll(
      RegExp(r'[\s()-]'),
      '',
    );
    if (pickup == null || dropoff == null) {
      setState(
        () => _error = 'Pin both pickup and drop-off locations on the map.',
      );
      return;
    }
    if (_recipientName.text.trim().length < 2 ||
        !RegExp(r'^\+[1-9]\d{7,14}$').hasMatch(phone)) {
      setState(
        () => _error = 'Add the recipient name and phone number in international format (for example, +251…).',
      );
      return;
    }
    if (_description.text.trim().length < 3) {
      setState(
        () => _error =
            'Describe the parcel so your courier can handle it safely.',
      );
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
      _success = null;
    });
    final requestBody = <String, dynamic>{
      'pickupAddressLine': pickup.addressLine,
      'pickupLatitude': pickup.latitude,
      'pickupLongitude': pickup.longitude,
      'dropoffAddressLine': dropoff.addressLine,
      'dropoffLatitude': dropoff.latitude,
      'dropoffLongitude': dropoff.longitude,
      'recipientName': _recipientName.text.trim(),
      'recipientPhoneE164': phone,
      'deliveryTypeSlug': _deliveryType,
      'packageSize': _size,
      'packageDescription': _description.text.trim(),
      if (_packagePhotoUploadIds.isNotEmpty) 'mediaUploadIds': List<String>.from(_packagePhotoUploadIds),
      if (_notes.text.trim().isNotEmpty) 'notes': _notes.text.trim(),
    };
    final fingerprint = jsonEncode(requestBody);
    if (_pendingIdempotencyKey == null ||
        _pendingRequestFingerprint != fingerprint) {
      _pendingIdempotencyKey = _newIdempotencyKey();
      _pendingRequestFingerprint = fingerprint;
    }
    try {
      final created = await widget.client.createParcelRequest(
        requestBody,
        idempotencyKey: _pendingIdempotencyKey!,
      );
      if (!mounted) return;
      final price = (created['estimatedPriceMinor'] as num?)?.toInt();
      final currency = created['currency']?.toString() ?? 'ETB';
      setState(() {
        _success =
            'Request created. Estimated fee: ${price == null ? 'pending' : '$currency ${(price / 100).toStringAsFixed(2)}'}. You can view your recipient code in the request details.';
        _pendingIdempotencyKey = null;
        _pendingRequestFingerprint = null;
        _pickup = null;
        _dropoff = null;
      });
      _recipientName.clear();
      _recipientPhone.text = '+251';
      _description.clear();
      _notes.clear();
      _packagePhotoUploadIds.clear();
      await _loadRecent();
      final id = created['id']?.toString();
      if (id != null && id.isNotEmpty && mounted) await _openDetails(id);
    } catch (cause) {
      if (mounted) setState(() => _error = _message(cause));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  String _newIdempotencyKey() {
    final random = Random.secure();
    return List.generate(
      24,
      (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ).join();
  }

  String _message(Object cause) => cause is ApiException
      ? cause.message
      : cause.toString().replaceFirst('Exception: ', '');

  Future<void> _openDetails(String id) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => ParcelDetailsSheet(client: widget.client, id: id),
    );
    await _loadRecent();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('Parcel & courier')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (widget.client.session == null) ...[
            const ErrorBanner(
              message:
                  'Sign in from the account tab to request a courier pickup.',
            ),
            const SizedBox(height: 12),
          ],
          Text(
            'Send a package',
            style: theme.textTheme.titleLarge?.copyWith(
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 8),
          const Text(
            'A local courier picks up your parcel and delivers it to the recipient. Pin both locations for an accurate quote.',
          ),
          const SizedBox(height: 16),
          if (_error != null) ...[
            ErrorBanner(message: _error!),
            const SizedBox(height: 12),
          ],
          if (_success != null) ...[
            Card(
              color: const Color(0xFFE6F4EA),
              child: Padding(
                padding: const EdgeInsets.all(12),
                child: Text(
                  _success!,
                  style: const TextStyle(color: Color(0xFF1E4620)),
                ),
              ),
            ),
            const SizedBox(height: 12),
          ],
          _LocationPickerTile(
            title: 'Pickup',
            value: _pickup,
            icon: Icons.upload_rounded,
            onTap: () => _pickLocation(pickup: true),
          ),
          const SizedBox(height: 10),
          _LocationPickerTile(
            title: 'Drop-off',
            value: _dropoff,
            icon: Icons.flag_rounded,
            onTap: () => _pickLocation(pickup: false),
          ),
          const SizedBox(height: 16),
          Text(
            'Recipient',
            style: theme.textTheme.titleMedium?.copyWith(
              fontWeight: FontWeight.w700,
            ),
          ),
          const SizedBox(height: 10),
          TextField(
            controller: _recipientName,
            textCapitalization: TextCapitalization.words,
            decoration: const InputDecoration(labelText: 'Recipient name'),
          ),
          const SizedBox(height: 10),
          TextField(
            controller: _recipientPhone,
            keyboardType: TextInputType.phone,
            decoration: const InputDecoration(
              labelText: 'Phone number',
              helperText: 'Use international format, for example +251…',
            ),
          ),
          const SizedBox(height: 16),
          DropdownButtonFormField<String>(
            initialValue: _deliveryTypes.any((item) => item['slug'] == _deliveryType)
                ? _deliveryType
                : _deliveryTypes.first['slug']?.toString() ?? 'parcel',
            decoration: const InputDecoration(labelText: 'Courier service'),
            items: _deliveryTypes.map((item) => DropdownMenuItem<String>(
              value: item['slug']?.toString() ?? 'parcel',
              child: Text(item['displayName']?.toString() ?? 'Parcel'),
            )).toList(),
            onChanged: (value) => setState(() => _deliveryType = value ?? 'parcel'),
          ),
          const SizedBox(height: 10),
          DropdownButtonFormField<String>(
            initialValue: _size,
            decoration: const InputDecoration(labelText: 'Package size'),
            items: const [
              DropdownMenuItem(value: 'xs', child: Text('Extra small')),
              DropdownMenuItem(value: 'small', child: Text('Small')),
              DropdownMenuItem(value: 'medium', child: Text('Medium')),
              DropdownMenuItem(value: 'large', child: Text('Large')),
              DropdownMenuItem(value: 'xl', child: Text('Extra large')),
            ],
            onChanged: (v) => setState(() => _size = v ?? 'small'),
          ),
          const SizedBox(height: 10),
          TextField(
            controller: _description,
            decoration: const InputDecoration(
              labelText: 'What are you sending?',
            ),
            maxLines: 2,
            maxLength: 500,
          ),
          OutlinedButton.icon(
            onPressed: _uploadingPhoto || _packagePhotoUploadIds.length >= 3 ? null : _addPackagePhoto,
            icon: _uploadingPhoto
                ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                : const Icon(Icons.add_a_photo_outlined),
            label: Text(_uploadingPhoto ? 'Uploading photo…' : 'Add package photo (${_packagePhotoUploadIds.length}/3)'),
          ),
          const SizedBox(height: 10),
          TextField(
            controller: _notes,
            decoration: const InputDecoration(
              labelText: 'Courier instructions (optional)',
            ),
            maxLines: 2,
          ),
          const SizedBox(height: 20),
          FilledButton.icon(
            onPressed: _busy ? null : _submit,
            icon: _busy
                ? const SizedBox(
                    height: 18,
                    width: 18,
                    child: CircularProgressIndicator(strokeWidth: 2),
                  )
                : const Icon(Icons.local_shipping_outlined),
            label: Text(_busy ? 'Requesting courier…' : 'Request courier'),
          ),
          const SizedBox(height: 24),
          Text(
            'Recent requests',
            style: theme.textTheme.titleMedium?.copyWith(
              fontWeight: FontWeight.w700,
            ),
          ),
          const SizedBox(height: 8),
          if (widget.client.session == null)
            const Text(
              'Sign in to see your requests.',
              style: TextStyle(color: Color(0xFF6B7468)),
            )
          else if (_recent.isEmpty)
            const Text(
              'No parcel requests yet.',
              style: TextStyle(color: Color(0xFF6B7468)),
            )
          else
            ..._recent.map((r) {
              final id = r['id']?.toString() ?? '';
              final status = r['status']?.toString() ?? '';
              final canCancel = const {
                'quoted',
                'requested',
                'matching',
                'assigned',
              }.contains(status);
              return Card(
                margin: const EdgeInsets.only(bottom: 8),
                child: ListTile(
                  onTap: id.isEmpty ? null : () => _openDetails(id),
                  title: Text(
                    '${r['pickupAddressLine'] ?? 'Pickup'} → ${r['dropoffAddressLine'] ?? 'Drop-off'}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  subtitle: Text(
                    '${label(status)} · ${r['deliveryTypeLabel'] ?? 'Parcel'} · ${r['packageSize'] ?? 'small'}',
                  ),
                  trailing: canCancel && id.isNotEmpty
                      ? IconButton(
                          tooltip: 'Cancel request',
                          onPressed: _busy ? null : () => _cancelParcel(id),
                          icon: const Icon(Icons.close_rounded),
                        )
                      : const Icon(Icons.chevron_right_rounded),
                ),
              );
            }),
        ],
      ),
    );
  }
}

class _LocationPickerTile extends StatelessWidget {
  const _LocationPickerTile({
    required this.title,
    required this.value,
    required this.icon,
    required this.onTap,
  });
  final String title;
  final AddressLocation? value;
  final IconData icon;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Card(
    child: ListTile(
      onTap: onTap,
      leading: Icon(icon, color: Theme.of(context).colorScheme.primary),
      title: Text(title, style: const TextStyle(fontWeight: FontWeight.w700)),
      subtitle: Text(
        value?.addressLine ?? 'Tap to pin on map',
        maxLines: 2,
        overflow: TextOverflow.ellipsis,
      ),
      trailing: const Icon(Icons.map_outlined),
    ),
  );
}

class ParcelDetailsSheet extends StatefulWidget {
  const ParcelDetailsSheet({super.key, required this.client, required this.id});
  final ApiClient client;
  final String id;

  @override
  State<ParcelDetailsSheet> createState() => _ParcelDetailsSheetState();
}

class _ParcelDetailsSheetState extends State<ParcelDetailsSheet>
    with WidgetsBindingObserver {
  Map<String, dynamic>? _detail;
  Map<String, dynamic>? _tracking;
  Map<String, dynamic> _paymentState = const {};
  List<Map<String, dynamic>> _paymentMethods = const [];
  String? _selectedPaymentMethod;
  String? _error;
  bool _loading = true;
  bool _paymentBusy = false;
  Timer? _poll;
  WebSocket? _trackingSocket;
  StreamSubscription<dynamic>? _trackingSubscription;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _load();
    _loadPaymentMethods();
    _poll = Timer.periodic(
      const Duration(seconds: 20),
      (_) => _load(quiet: true),
    );
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _poll?.cancel();
    _closeTracking();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) unawaited(_syncPaymentAndLoad());
  }

  Future<void> _loadPaymentMethods() async {
    try {
      final result = await widget.client.get('/v1/payments/parcels/methods');
      final methods = asList(asMap(result)['items']);
      if (!mounted) return;
      setState(() {
        _paymentMethods = methods;
        if (!methods.any((item) => item['method'] == _selectedPaymentMethod)) {
          _selectedPaymentMethod = methods.isEmpty
              ? null
              : methods.first['method']?.toString();
        }
      });
    } catch (_) {
      // A payment configuration outage should not hide the quoted parcel.
    }
  }

  Future<void> _payAndDispatch() async {
    final method = _selectedPaymentMethod;
    if (method == null || _paymentBusy) return;
    setState(() { _paymentBusy = true; _error = null; });
    try {
      final payment = asMap(await widget.client.post(
        '/v1/payments/parcels/${widget.id}/initiate',
        {'method': method},
        {'Idempotency-Key': _newParcelPaymentKey()},
      ));
      if (method == 'sandbox') {
        final paymentId = payment['id']?.toString();
        if (paymentId == null || paymentId.isEmpty) {
          throw StateError('The payment service did not return a payment ID.');
        }
        await widget.client.post(
          '/v1/payments/sandbox/$paymentId/complete',
          {'outcome': 'succeeded'},
        );
        await _syncPaymentAndLoad();
        return;
      }
      final checkoutUrl = payment['checkoutUrl']?.toString();
      if (checkoutUrl == null || checkoutUrl.isEmpty) {
        throw StateError('The payment provider did not return a checkout page.');
      }
      final opened = await launchUrl(
        Uri.parse(checkoutUrl),
        mode: LaunchMode.externalApplication,
      );
      if (!opened) throw StateError('Could not open the secure payment page.');
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(
        content: Text('Complete payment securely. Courier dispatch starts after payment is confirmed.'),
      ));
      await _load();
    } catch (cause) {
      if (mounted) {
        setState(() => _error = cause is ApiException
            ? cause.message
            : cause.toString().replaceFirst('Exception: ', ''));
      }
    } finally {
      if (mounted) setState(() => _paymentBusy = false);
    }
  }

  Future<void> _syncPaymentAndLoad() async {
    try {
      await widget.client.post('/v1/payments/parcels/${widget.id}/sync', {});
    } catch (_) {
      // Provider webhooks remain authoritative; keep showing the last state.
    }
    await _load(quiet: true);
  }

  String _newParcelPaymentKey() {
    final random = Random.secure();
    return List.generate(
      24,
      (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ).join();
  }

  Future<void> _connectTracking() async {
    if (_trackingSubscription != null) return;
    try {
      final socket = await widget.client.openParcelTracking(widget.id);
      if (!mounted) { await socket.close(); return; }
      _trackingSocket = socket;
      _trackingSubscription = socket.listen((event) {
        try {
          final message = asMap(jsonDecode(event as String));
          if (!const {'snapshot', 'tracking'}.contains(message['type'])) return;
          final tracking = asMap(message['data']);
          if (mounted && tracking.isNotEmpty) setState(() => _tracking = tracking);
        } catch (_) {
          // Keep the last REST snapshot when a frame is malformed.
        }
      }, onDone: _resetTracking, onError: (_) => _resetTracking());
    } catch (_) {
      // REST polling remains the fallback.
    }
  }

  void _resetTracking() {
    _trackingSubscription = null;
    _trackingSocket = null;
  }

  void _closeTracking() {
    final subscription = _trackingSubscription;
    final socket = _trackingSocket;
    _trackingSubscription = null;
    _trackingSocket = null;
    if (subscription != null) unawaited(subscription.cancel());
    if (socket != null) unawaited(socket.close());
  }

  Future<void> _load({bool quiet = false}) async {
    try {
      final detail = await widget.client.getParcelRequest(widget.id);
      Map<String, dynamic> paymentState = const {};
      try {
        paymentState = asMap(
          await widget.client.get('/v1/payments/parcels/${widget.id}'),
        );
      } catch (_) {
        // Older API deployments can still show parcel status while payment routes roll out.
      }
      Map<String, dynamic>? tracking;
      if (const {
        'assigned',
        'picked_up',
        'in_transit',
      }.contains(detail['status'])) {
        tracking = await widget.client.trackParcelRequest(widget.id);
      }
      if (!mounted) return;
      setState(() {
        _detail = detail;
        _paymentState = paymentState;
        _tracking = tracking;
        _error = null;
        _loading = false;
      });
      if (const {'assigned', 'picked_up', 'in_transit'}.contains(detail['status'])) {
        unawaited(_connectTracking());
      } else {
        _closeTracking();
      }
    } catch (cause) {
      if (!mounted) return;
      setState(() {
        _error = cause is ApiException ? cause.message : cause.toString();
        _loading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final detail = _detail;
    if (_loading && detail == null) {
      return const SizedBox(
        height: 240,
        child: Center(child: CircularProgressIndicator()),
      );
    }
    if (detail == null) {
      return Padding(
        padding: const EdgeInsets.all(24),
        child: Text(_error ?? 'Parcel details are unavailable.'),
      );
    }
    final pickup = asMap(detail['pickup']);
    final dropoff = asMap(detail['dropoff']);
    final courier = asMap(asMap(_tracking)['courier']);
    final location = asMap(courier['location']);
    final paymentStatus = _paymentState['paymentStatus']?.toString() ?? 'UNPAID';
    final refund = asMap(_paymentState['refund']);
    final refundStatus = _paymentState['refundStatus']?.toString();
    final canPay = detail['status'] == 'quoted' && paymentStatus != 'PAID';
    final code = detail['deliveryCode']?.toString();
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 12, 20, 24),
      child: ListView(
        shrinkWrap: true,
        children: [
          Center(
            child: Container(
              width: 36,
              height: 4,
              decoration: BoxDecoration(
                color: Colors.black26,
                borderRadius: BorderRadius.circular(9),
              ),
            ),
          ),
          const SizedBox(height: 16),
          Text(
            'Parcel ${widget.id.substring(0, 8)}',
            style: Theme.of(context).textTheme.titleLarge
                ?.copyWith(fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 4),
          Text(
            label(detail['status']?.toString() ?? 'requested'),
            style: TextStyle(
              color: Theme.of(context).colorScheme.primary,
              fontWeight: FontWeight.w700,
            ),
          ),
          const SizedBox(height: 16),
          _detailRow(
            Icons.upload_rounded,
            'Pickup',
            pickup['addressLine']?.toString() ?? '—',
          ),
          _detailRow(
            Icons.flag_rounded,
            'Drop-off',
            dropoff['addressLine']?.toString() ?? '—',
          ),
          _detailRow(
            Icons.person_outline,
            'Recipient',
            asMap(detail['recipient'])['name']?.toString() ?? '—',
          ),
          _detailRow(
            Icons.inventory_2_outlined,
            'Package',
            '${detail['deliveryTypeLabel'] ?? 'Parcel'} · ${detail['packageDescription'] ?? 'Parcel'} · ${detail['packageSize'] ?? 'small'}',
          ),
          if (asList(detail['media']).isNotEmpty) ...[
            const Text('Package photos', style: TextStyle(fontWeight: FontWeight.w700)),
            const SizedBox(height: 8),
            SizedBox(height: 100, child: ListView(scrollDirection: Axis.horizontal, children: asList(detail['media']).map((item) => _ParcelPhotoPreview(client: widget.client, path: item['url']?.toString() ?? '')).toList())),
          ],
          _detailRow(
            Icons.payments_outlined,
            'Delivery fee',
            '${detail['currency'] ?? 'ETB'} ${(((detail['estimatedPriceMinor'] as num?)?.toDouble() ?? 0) / 100).toStringAsFixed(2)}',
          ),
          if (refundStatus != null)
            _detailRow(
              Icons.currency_exchange_rounded,
              'Refund',
              '${label(refundStatus)}${refund['amountMinor'] == null ? '' : ' · ${refund['currency'] ?? detail['currency'] ?? 'ETB'} ${(((refund['amountMinor'] as num).toDouble()) / 100).toStringAsFixed(2)}'}',
            ),
          if (canPay) ...[
            const SizedBox(height: 4),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      paymentStatus == 'PENDING'
                          ? 'Payment is pending'
                          : 'Pay to dispatch your courier',
                      style: const TextStyle(fontWeight: FontWeight.w800),
                    ),
                    const SizedBox(height: 4),
                    const Text(
                      'The courier is offered this request after the payment provider confirms your payment.',
                    ),
                    if (_paymentMethods.length > 1) ...[
                      const SizedBox(height: 10),
                      DropdownButtonFormField<String>(
                        initialValue: _paymentMethods.any(
                          (item) => item['method'] == _selectedPaymentMethod,
                        ) ? _selectedPaymentMethod : null,
                        decoration: const InputDecoration(
                          labelText: 'Payment method',
                          isDense: true,
                        ),
                        items: _paymentMethods.map((item) {
                          final method = item['method']?.toString() ?? '';
                          return DropdownMenuItem(
                            value: method,
                            child: Text(_paymentMethodLabel(method)),
                          );
                        }).toList(),
                        onChanged: _paymentBusy
                            ? null
                            : (value) => setState(
                                  () => _selectedPaymentMethod = value,
                                ),
                      ),
                    ] else if (_paymentMethods.length == 1) ...[
                      const SizedBox(height: 6),
                      Text('Secure payment via ${_paymentMethodLabel(_selectedPaymentMethod ?? '')}'),
                    ],
                    const SizedBox(height: 12),
                    FilledButton.icon(
                      onPressed: _paymentBusy || _selectedPaymentMethod == null
                          ? null
                          : _payAndDispatch,
                      icon: _paymentBusy
                          ? const SizedBox(
                              width: 18,
                              height: 18,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : const Icon(Icons.lock_outline_rounded),
                      label: Text(_paymentMethods.isEmpty
                          ? 'Payments unavailable'
                          : paymentStatus == 'PENDING'
                              ? 'Continue secure payment'
                              : 'Pay and request courier'),
                    ),
                    if (_paymentMethods.isEmpty)
                      const Padding(
                        padding: EdgeInsets.only(top: 8),
                        child: Text(
                          'No parcel payment provider is currently enabled. Your quote is saved; try again later.',
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ] else if (detail['status'] == 'requested' || detail['status'] == 'matching') ...[
            _detailRow(Icons.payments_outlined, 'Payment', paymentStatus == 'PAID'
                ? 'Paid · courier dispatch in progress'
                : paymentStatus),
          ],
          if (detail['assignedCourier'] != null)
            _detailRow(
              Icons.delivery_dining,
              'Courier',
              asMap(detail['assignedCourier'])['displayName']?.toString() ??
                  'Assigned',
            ),
          if (location['latitude'] != null && location['longitude'] != null)
            _detailRow(
              Icons.my_location_rounded,
              'Courier location',
              '${(location['latitude'] as num).toStringAsFixed(5)}, ${(location['longitude'] as num).toStringAsFixed(5)}${courier['isFresh'] == true ? '' : ' · last known'}',
            ),
          if (code != null && code.isNotEmpty) ...[
            const SizedBox(height: 14),
            Card(
              color: const Color(0xFFE9F2EA),
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text(
                      'Recipient delivery code',
                      style: TextStyle(fontWeight: FontWeight.w700),
                    ),
                    const SizedBox(height: 4),
                    SelectableText(
                      code,
                      style: Theme.of(context).textTheme.headlineMedium
                          ?.copyWith(
                            letterSpacing: 6,
                            fontWeight: FontWeight.w800,
                          ),
                    ),
                    const Text(
                      'Share this code with the recipient only. The courier needs it to confirm delivery.',
                    ),
                  ],
                ),
              ),
            ),
          ],
          if (_error != null)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Text(
                _error!,
                style: TextStyle(color: Theme.of(context).colorScheme.error),
              ),
            ),
          const SizedBox(height: 12),
          OutlinedButton.icon(
            onPressed: _load,
            icon: const Icon(Icons.refresh),
            label: const Text('Refresh status'),
          ),
        ],
      ),
    );
  }

  String _paymentMethodLabel(String method) => switch (method) {
        'stripe' => 'Card',
        'telebirr' => 'Telebirr',
        'chapa' => 'Chapa',
        'sandbox' => 'Test payment',
        _ => method,
      };

  Widget _detailRow(IconData icon, String title, String value) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(icon, size: 20),
        const SizedBox(width: 10),
        SizedBox(
          width: 92,
          child: Text(
            title,
            style: const TextStyle(fontWeight: FontWeight.w600),
          ),
        ),
        Expanded(child: Text(value)),
      ],
    ),
  );
}

class _ParcelPhotoPreview extends StatefulWidget {
  const _ParcelPhotoPreview({required this.client, required this.path});
  final ApiClient client;
  final String path;

  @override
  State<_ParcelPhotoPreview> createState() => _ParcelPhotoPreviewState();
}

class _ParcelPhotoPreviewState extends State<_ParcelPhotoPreview> {
  late final Future<Uint8List> bytes = widget.client.getBytes(widget.path);

  @override
  Widget build(BuildContext context) => FutureBuilder<Uint8List>(
    future: bytes,
    builder: (context, snapshot) {
      if (!snapshot.hasData) return const SizedBox(width: 96, child: Center(child: CircularProgressIndicator(strokeWidth: 2)));
      if (snapshot.hasError) return const SizedBox(width: 96, child: Icon(Icons.broken_image_outlined));
      return Padding(padding: const EdgeInsets.only(right: 8), child: ClipRRect(borderRadius: BorderRadius.circular(10), child: Image.memory(snapshot.data!, width: 96, height: 96, fit: BoxFit.cover)));
    },
  );
}

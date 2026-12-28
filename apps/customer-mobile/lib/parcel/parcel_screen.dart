import 'dart:async';
import 'dart:convert';
import 'dart:math';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:url_launcher/url_launcher.dart';

import '../account/account_ui.dart';
import '../account/address_map_picker.dart';
import '../design/connecting_loader.dart';
import '../main.dart';

String _parcelPaymentLabel(String method) => switch (method) {
  'stripe' => 'Card',
  'telebirr' => 'Telebirr',
  'chapa' => 'Chapa',
  'sandbox' => 'Test payment',
  _ => label(method),
};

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
  String _requestMode = 'send_package';
  final List<String> _packagePhotoUploadIds = [];
  int _step = 0;
  int _quoteSequence = 0;
  Map<String, dynamic>? _quote;
  List<Map<String, dynamic>> _paymentOptions = const [];
  String? _selectedPaymentMethod;
  String? _quoteError;
  bool _quoteLoading = false;
  bool _uploadingPhoto = false;
  bool _busy = false;
  String? _error;
  String? _success;
  String? _pendingIdempotencyKey;
  String? _pendingRequestFingerprint;
  List<Map<String, dynamic>> _recent = [];
  bool _recentLoading = true;
  String? _recentError;
  StreamSubscription<RealtimeEvent>? _realtime;

  @override
  void initState() {
    super.initState();
    _loadRecent();
    _loadDeliveryTypes();
    _loadPaymentOptions();
    _realtime = widget.client.realtime.events.listen((event) {
      if (event.type == RealtimeEventType.reconnected ||
          (event.type == RealtimeEventType.notificationCreated &&
              event.data['parcelRequestId'] != null)) {
        unawaited(_loadRecent());
      }
    });
  }

  Future<void> _loadDeliveryTypes() async {
    try {
      final types = await widget.client.listParcelDeliveryTypes();
      if (!mounted || types.isEmpty) return;
      var typeChanged = false;
      setState(() {
        _deliveryTypes = types;
        if (!types.any((item) => item['slug'] == _deliveryType)) {
          _deliveryType = types.first['slug']?.toString() ?? 'parcel';
          typeChanged = true;
        }
      });
      if (typeChanged) unawaited(_estimateQuote());
    } catch (_) {
      // Keep the request flow available if categories are temporarily unavailable.
    }
  }

  Future<void> _loadPaymentOptions() async {
    try {
      final result = asMap(await widget.client.get('/v1/payments/parcels/methods'));
      final methods = asList(result['items']);
      if (!mounted) return;
      setState(() {
        _paymentOptions = methods;
        if (!methods.any((item) => item['method'] == _selectedPaymentMethod)) {
          _selectedPaymentMethod = methods.isEmpty
              ? null
              : methods.first['method']?.toString();
        }
      });
    } catch (_) {
      // Payment setup can be retried from the request details after quoting.
    }
  }

  Future<void> _estimateQuote() async {
    final pickup = _pickup;
    final dropoff = _dropoff;
    final sequence = ++_quoteSequence;
    if (pickup == null || dropoff == null) {
      setState(() {
        _quote = null;
        _quoteLoading = false;
        _quoteError = null;
      });
      return;
    }
    setState(() {
      _quote = null;
      _quoteLoading = true;
      _quoteError = null;
    });
    try {
      final quote = asMap(await widget.client.post('/v1/parcel-requests/quote', {
        'pickupLatitude': pickup.latitude,
        'pickupLongitude': pickup.longitude,
        'dropoffLatitude': dropoff.latitude,
        'dropoffLongitude': dropoff.longitude,
        'deliveryTypeSlug': _deliveryType,
        'requestMode': _requestMode,
      }));
      if (!mounted || sequence != _quoteSequence) return;
      setState(() => _quote = quote);
    } catch (cause) {
      if (!mounted || sequence != _quoteSequence) return;
      setState(() => _quoteError = _message(cause));
    } finally {
      if (mounted && sequence == _quoteSequence) {
        setState(() => _quoteLoading = false);
      }
    }
  }

  void _continueStep() {
    if (_step == 0 && _pickup == null) {
      setState(() => _error = 'Pin the pickup location to continue.');
      return;
    }
    if (_step == 1) {
      final phone = _recipientPhone.text.trim().replaceAll(RegExp(r'[\s()-]'), '');
      if (_dropoff == null || _recipientName.text.trim().length < 2 ||
          !RegExp(r'^\+[1-9]\d{7,14}$').hasMatch(phone)) {
        setState(() => _error = 'Pin the drop-off and add the recipient name and international phone number.');
        return;
      }
    }
    if (_step == 2 && _description.text.trim().length < 3) {
      setState(() => _error = 'Describe the parcel in at least 3 characters.');
      return;
    }
    if (_step == 3 && _quote == null) {
      setState(() => _error = _quoteError ?? 'Wait for the delivery estimate before requesting a courier.');
      return;
    }
    if (_step == 3 && _paymentOptions.isNotEmpty && _selectedPaymentMethod == null) {
      setState(() => _error = 'Choose a payment method to continue.');
      return;
    }
    if (_step < 3) {
      setState(() {
        _error = null;
        _step++;
      });
    } else {
      unawaited(_submit());
    }
  }

  @override
  void dispose() {
    _realtime?.cancel();
    _recipientName.dispose();
    _recipientPhone.dispose();
    _description.dispose();
    _notes.dispose();
    super.dispose();
  }

  Future<void> _loadRecent() async {
    if (widget.client.session == null) return;
    if (mounted) {
      setState(() {
        _recentLoading = true;
        _recentError = null;
      });
    }
    try {
      final result = await widget.client.listParcelRequests(
        limit: 10,
        offset: 0,
      );
      if (mounted) setState(() => _recent = asList(result['items']));
    } catch (cause) {
      if (mounted) setState(() => _recentError = _message(cause));
    } finally {
      if (mounted) setState(() => _recentLoading = false);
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
    unawaited(_estimateQuote());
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
        _quote = null;
        _quoteSequence++;
        _step = 0;
      });
      _recipientName.clear();
      _recipientPhone.text = '+251';
      _description.clear();
      _notes.clear();
      _packagePhotoUploadIds.clear();
      await _loadRecent();
      final id = created['id']?.toString();
      if (id != null && id.isNotEmpty && mounted) {
        await _openDetails(id, initialPaymentMethod: _selectedPaymentMethod);
      }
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

  Future<void> _openDetails(String id, {String? initialPaymentMethod}) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => ParcelDetailsSheet(
        client: widget.client,
        id: id,
        initialPaymentMethod: initialPaymentMethod,
      ),
    );
    await _loadRecent();
  }

  Widget _buildStepContent(ThemeData theme) {
    switch (_step) {
      case 0:
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Pickup point', style: theme.textTheme.titleMedium),
            const SizedBox(height: 8),
            _LocationPickerTile(
              title: 'From', value: _pickup, icon: Icons.upload_rounded,
              onTap: () => _pickLocation(pickup: true),
            ),
          ],
        );
      case 1:
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Delivery destination', style: theme.textTheme.titleMedium),
            const SizedBox(height: 8),
            _LocationPickerTile(
              title: 'To', value: _dropoff, icon: Icons.flag_rounded,
              onTap: () => _pickLocation(pickup: false),
            ),
            const SizedBox(height: 16),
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
          ],
        );
      case 2:
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            DropdownButtonFormField<String>(
              initialValue: _deliveryTypes.any((item) => item['slug'] == _deliveryType)
                  ? _deliveryType
                  : _deliveryTypes.first['slug']?.toString() ?? 'parcel',
              decoration: const InputDecoration(labelText: 'Courier service'),
              items: _deliveryTypes.map((item) => DropdownMenuItem<String>(
                value: item['slug']?.toString() ?? 'parcel',
                child: Text(item['displayName']?.toString() ?? 'Parcel'),
              )).toList(),
              onChanged: (value) {
                setState(() => _deliveryType = value ?? 'parcel');
                unawaited(_estimateQuote());
              },
            ),
            const SizedBox(height: 12),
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
              onChanged: (value) => setState(() => _size = value ?? 'small'),
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _description,
              decoration: const InputDecoration(labelText: 'What are you sending?'),
              maxLines: 2,
              maxLength: 500,
            ),
            OutlinedButton.icon(
              onPressed: _uploadingPhoto || _packagePhotoUploadIds.length >= 3
                  ? null
                  : _addPackagePhoto,
              icon: _uploadingPhoto
                  ? const SizedBox(width: 16, height: 16,
                      child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.add_a_photo_outlined),
              label: Text(_uploadingPhoto
                  ? 'Uploading photo…'
                  : 'Add package photo (${_packagePhotoUploadIds.length}/3)'),
            ),
            const SizedBox(height: 8),
            TextField(
              controller: _notes,
              decoration: const InputDecoration(labelText: 'Courier instructions (optional)'),
              maxLines: 2,
            ),
          ],
        );
      default:
        final quote = _quote;
        return Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Card(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text('Delivery estimate', style: theme.textTheme.titleMedium),
                    const SizedBox(height: 6),
                    if (_quoteLoading)
                      const LinearProgressIndicator()
                    else if (quote != null) ...[
                      Text(
                        money(quote['estimatedPriceMinor'] as num?, quote['currency']?.toString()),
                        style: theme.textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w800),
                      ),
                      Text(
                        '${(((quote['distanceMeters'] as num?)?.toDouble() ?? 0) / 1000).toStringAsFixed(1)} km \u00B7 ${quote['distanceProvider'] == 'valhalla' ? 'road route' : 'distance estimate'}',
                        style: theme.textTheme.bodySmall,
                      ),
                    ] else
                      Text(_quoteError ?? 'Set both locations to calculate your delivery price.'),
                  ],
                ),
              ),
            ),
            if (_paymentOptions.isNotEmpty) ...[
              const SizedBox(height: 8),
              Text('Payment method', style: theme.textTheme.titleMedium),
              const SizedBox(height: 4),
              RadioGroup<String>(
                groupValue: _selectedPaymentMethod,
                onChanged: (value) => setState(() => _selectedPaymentMethod = value),
                child: Column(
                  children: [
                    for (final option in _paymentOptions)
                      RadioListTile<String>(
                        value: option['method']?.toString() ?? '',
                        title: Text(_parcelPaymentLabel(option['method']?.toString() ?? '')),
                        secondary: const Icon(Icons.lock_outline_rounded),
                        contentPadding: EdgeInsets.zero,
                      ),
                  ],
                ),
              ),
            ] else
              const Text('Payment methods are unavailable right now. You can still save the quote and retry payment from its details.'),
            const SizedBox(height: 8),
            const Text('Your courier request is dispatched after the payment provider confirms payment.'),
          ],
        );
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('Parcel & courier')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 30),
        children: [
          if (widget.client.session == null) ...[
            const ErrorBanner(
              message:
                  'Sign in from the account tab to request a courier pickup.',
            ),
            const SizedBox(height: 12),
          ],
          Text(
            _requestMode == 'driver_request' ? 'Request a driver' : 'Send a package',
            style: theme.textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 8),
          const Text('Choose what you need. Distance-based price and commission are shown before you confirm.'),
          const SizedBox(height: 12),
          Row(children: [
            Expanded(child: FilledButton.icon(
              onPressed: () => setState(() { _requestMode = 'send_package'; }),
              icon: const Icon(Icons.inventory_2_outlined),
              style: FilledButton.styleFrom(backgroundColor: _requestMode == 'send_package' ? null : Theme.of(context).colorScheme.surfaceContainerHighest, foregroundColor: _requestMode == 'send_package' ? null : Theme.of(context).colorScheme.onSurface),
              label: const Text('Send a package'),
            )),
            const SizedBox(width: 10),
            Expanded(child: FilledButton.icon(
              onPressed: () => setState(() { _requestMode = 'driver_request'; }),
              icon: const Icon(Icons.local_taxi_outlined),
              style: FilledButton.styleFrom(backgroundColor: _requestMode == 'driver_request' ? null : Theme.of(context).colorScheme.surfaceContainerHighest, foregroundColor: _requestMode == 'driver_request' ? null : Theme.of(context).colorScheme.onSurface),
              label: const Text('Request a driver'),
            )),
          ]),
          const SizedBox(height: 10),
          Text(
            _requestMode == 'driver_request'
                ? 'A nearby driver/courier with driver permission will receive your request. Price is calculated by distance.'
                : 'A local courier picks up your parcel and delivers it to the recipient. Pin both locations for an accurate quote.',
          ),
          const SizedBox(height: 16),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(14),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text('Step ${_step + 1} of 4 \u00B7 ${const ['From', 'To', 'Package details', 'Price & payment'][_step]}',
                      style: theme.textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w800)),
                  const SizedBox(height: 10),
                  ClipRRect(
                    borderRadius: BorderRadius.circular(99),
                    child: LinearProgressIndicator(value: (_step + 1) / 4, minHeight: 5),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 12),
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
          _buildStepContent(theme),
          const SizedBox(height: 24),
          Row(
            children: [
              Expanded(
                child: Text(
                  'Recent requests',
                  style: theme.textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
              if (widget.client.session != null && _recent.isNotEmpty)
                TextButton.icon(
                  onPressed: _recentLoading ? null : _loadRecent,
                  icon: const Icon(Icons.refresh_rounded, size: 16),
                  label: const Text('Refresh'),
                ),
            ],
          ),
          const SizedBox(height: 8),
          if (widget.client.session == null)
            const Text(
              'Sign in to see your requests.',
              style: TextStyle(color: Color(0xFF6B7468)),
            )
          else if (_recentLoading && _recent.isEmpty)
            const AppListLoading(itemCount: 2)
          else if (_recentError != null && _recent.isEmpty)
            ErrorBanner(message: _recentError!, onRetry: _loadRecent)
          else if (_recent.isEmpty)
            const EmptyState(
              icon: Icons.inventory_2_outlined,
              title: 'No parcel requests yet',
              message: 'Your recent parcel bookings will appear here.',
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
              final fee = r['estimatedPriceMinor'];
              final createdAt = DateTime.tryParse(r['createdAt']?.toString() ?? '');
              final statusColor = switch (status) {
                'delivered' || 'completed' => accountSuccess,
                'cancelled' || 'failed' || 'expired' => accountDanger,
                'assigned' || 'in_transit' || 'picked_up' || 'en_route' =>
                  theme.colorScheme.primary,
                _ => accountMuted,
              };
              return Card(
                margin: const EdgeInsets.only(bottom: 8),
                child: InkWell(
                  borderRadius: BorderRadius.circular(12),
                  onTap: id.isEmpty ? null : () => _openDetails(id),
                  child: Padding(
                    padding: const EdgeInsets.fromLTRB(14, 12, 8, 12),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.center,
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  Expanded(
                                    child: Text(
                                      '${r['pickupAddressLine'] ?? 'Pickup'} → ${r['dropoffAddressLine'] ?? 'Drop-off'}',
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: const TextStyle(
                                        fontWeight: FontWeight.w700,
                                      ),
                                    ),
                                  ),
                                  const SizedBox(width: 8),
                                  StatusPill(
                                    label: label(status),
                                    color: statusColor,
                                  ),
                                ],
                              ),
                              const SizedBox(height: 4),
                              Text(
                                [
                                  r['deliveryTypeLabel']?.toString() ?? 'Parcel',
                                  (r['packageSize']?.toString() ?? 'small')
                                      .replaceAll('_', ' '),
                                  if (createdAt != null)
                                    '${createdAt.month}/${createdAt.day} ${createdAt.hour.toString().padLeft(2, '0')}:${createdAt.minute.toString().padLeft(2, '0')}',
                                ].join(' · '),
                                style: theme.textTheme.bodySmall?.copyWith(
                                  color: accountMuted,
                                ),
                              ),
                              if (fee != null)
                                Padding(
                                  padding: const EdgeInsets.only(top: 4),
                                  child: Text(
                                    money(fee as num?, r['currency']?.toString()),
                                    style: theme.textTheme.bodySmall?.copyWith(
                                      fontWeight: FontWeight.w800,
                                      color: accountSuccess,
                                    ),
                                  ),
                                ),
                            ],
                          ),
                        ),
                        if (canCancel && id.isNotEmpty)
                          IconButton(
                            tooltip: 'Cancel request',
                            onPressed: _busy ? null : () => _cancelParcel(id),
                            icon: const Icon(Icons.close_rounded),
                          )
                        else
                          const Icon(Icons.chevron_right_rounded),
                      ],
                    ),
                  ),
                ),
              );
            }),
        ],
      ),
      bottomNavigationBar: SafeArea(
        top: false,
        child: Container(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
          decoration: BoxDecoration(
            color: theme.colorScheme.surface,
            border: Border(top: BorderSide(color: theme.colorScheme.outlineVariant)),
          ),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const Text('Estimated fee', style: TextStyle(fontSize: 12)),
                    Text(
                      _quoteLoading
                          ? 'Calculating…'
                          : _quote == null
                              ? 'Pin both locations'
                              : money(_quote!['estimatedPriceMinor'] as num?, _quote!['currency']?.toString()),
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w800),
                    ),
                  ],
                ),
              ),
              if (_step > 0) ...[
                OutlinedButton(onPressed: _busy ? null : () => setState(() { _step--; _error = null; }), child: const Text('Back')),
                const SizedBox(width: 8),
              ],
              FilledButton.icon(
                onPressed: _busy || (_step == 3 && _quoteLoading) ? null : _continueStep,
                icon: _busy
                    ? const SizedBox(width: 17, height: 17, child: CircularProgressIndicator(strokeWidth: 2))
                    : Icon(_step == 3 ? Icons.lock_outline_rounded : Icons.arrow_forward_rounded),
                label: Text(_busy ? 'Please wait…' : _step == 3 ? 'Request courier' : 'Continue'),
              ),
            ],
          ),
        ),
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
  const ParcelDetailsSheet({
    super.key,
    required this.client,
    required this.id,
    this.initialPaymentMethod,
  });
  final ApiClient client;
  final String id;
  final String? initialPaymentMethod;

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
  StreamSubscription<RealtimeEvent>? _realtime;

  @override
  void initState() {
    super.initState();
    _selectedPaymentMethod = widget.initialPaymentMethod;
    WidgetsBinding.instance.addObserver(this);
    _load();
    _loadPaymentMethods();
    _realtime = widget.client.realtime.events.listen((event) {
      if (event.type == RealtimeEventType.reconnected ||
          (event.type == RealtimeEventType.notificationCreated &&
              event.data['parcelRequestId']?.toString() == widget.id)) {
        unawaited(_load(quiet: true));
      }
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _realtime?.cancel();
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
    widget.client.realtime.subscribeTracking('parcel', widget.id, (tracking) {
      if (mounted && tracking.isNotEmpty) setState(() => _tracking = tracking);
    });
  }

  void _closeTracking() {
    widget.client.realtime.unsubscribeTracking('parcel', widget.id);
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
      if (quiet && _detail != null) return;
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
      return SizedBox(
        height: 240,
        child: ConnectingLoader(message: 'Connecting…', onRetry: _load),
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

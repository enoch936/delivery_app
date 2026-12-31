import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:image_picker/image_picker.dart';
import 'package:url_launcher/url_launcher.dart';

import '../account/account_ui.dart';
import '../account/address_map_picker.dart';
import '../app_localizations.dart';
import '../design/connecting_loader.dart';
import '../design/floating_bars.dart';
import '../design/motion.dart';
import '../main.dart';
import '../maps/map_style_cache.dart';
import 'parcel_helpers.dart';

class ParcelScreen extends StatefulWidget {
  const ParcelScreen({
    super.key,
    required this.client,
    this.locationProvider,
    this.styleLoader,
    this.previewMapBuilder,
    this.initialRequestMode = 'send_package',
  });

  final ApiClient client;
  final MapLocationProvider? locationProvider;
  final MapStyleLoaderFn? styleLoader;
  final ParcelPreviewMapBuilder? previewMapBuilder;
  final String initialRequestMode;

  @override
  State<ParcelScreen> createState() => _ParcelScreenState();
}

class _ParcelScreenState extends State<ParcelScreen> {
  final _recipientName = TextEditingController();
  final _recipientPhone = TextEditingController();
  final _description = TextEditingController();
  final _notes = TextEditingController();
  final _sheetController = DraggableScrollableController();

  late String _requestMode;
  bool _showRecentTab = false;
  bool _activeTargetIsPickup = true;

  AddressLocation? _pickup;
  AddressLocation? _dropoff;
  String _size = 'small';
  String _deliveryType = 'parcel';
  List<Map<String, dynamic>> _deliveryTypes = const [
    {'slug': 'parcel', 'displayName': 'Parcel'},
  ];
  final List<String> _packagePhotoUploadIds = [];

  List<Map<String, dynamic>> _savedAddresses = const [];
  List<Map<String, dynamic>> _paymentOptions = const [];
  String? _selectedPaymentMethod;

  int _quoteSequence = 0;
  Map<String, dynamic>? _quote;
  String? _quoteError;
  bool _quoteLoading = false;
  bool _locating = false;
  bool _uploadingPhoto = false;
  bool _submitting = false;

  String? _error;
  String? _pendingIdempotencyKey;
  String? _pendingRequestFingerprint;

  List<Map<String, dynamic>> _recent = [];
  bool _recentLoading = true;
  String? _recentError;
  StreamSubscription<RealtimeEvent>? _realtime;
  StreamSubscription<String>? _readCacheSub;

  late final MapLocationProvider _locationProvider;

  bool get _isDriverMode => _requestMode == 'driver_request';

  @override
  void initState() {
    super.initState();
    _requestMode = widget.initialRequestMode == 'driver_request'
        ? 'driver_request'
        : 'send_package';
    _locationProvider =
        widget.locationProvider ?? const GeolocatorMapLocationProvider();
    _recipientName.addListener(_onFieldChanged);
    _recipientPhone.addListener(_onFieldChanged);
    _description.addListener(_onFieldChanged);
    _notes.addListener(_onFieldChanged);

    const recentPath = '/v1/parcel-requests?limit=15&offset=0';
    final cachedRecent = widget.client.readCached(recentPath);
    if (cachedRecent is Map && asList(cachedRecent['items']).isNotEmpty) {
      _recent = asList(cachedRecent['items']);
      _recentLoading = false;
    }
    _readCacheSub = widget.client.cacheUpdates.listen((path) {
      if (!mounted || path != recentPath) return;
      final value = widget.client.readCached(path);
      if (value is! Map) return;
      final items = asList(value['items']);
      if (items.isEmpty && _recent.isNotEmpty) return;
      setState(() {
        _recent = items;
        _recentError = null;
        _recentLoading = false;
      });
    });
    unawaited(_loadRecent());
    unawaited(_loadDeliveryTypes());
    unawaited(_loadPaymentOptions());
    unawaited(_loadSavedAddresses());
    _realtime = widget.client.realtime.events.listen((event) {
      if (event.type == RealtimeEventType.reconnected ||
          (event.type == RealtimeEventType.notificationCreated &&
              event.data['parcelRequestId'] != null)) {
        unawaited(_loadRecent());
      }
    });
  }

  @override
  void dispose() {
    _readCacheSub?.cancel();
    _realtime?.cancel();
    _recipientName.dispose();
    _recipientPhone.dispose();
    _description.dispose();
    _notes.dispose();
    _sheetController.dispose();
    super.dispose();
  }

  void _onFieldChanged() {
    if (mounted) setState(() {});
  }

  Future<void> _loadSavedAddresses() async {
    if (widget.client.session == null) return;
    try {
      final result = asMap(await widget.client.get('/v1/addresses'));
      if (!mounted) return;
      setState(() => _savedAddresses = asList(result['items']));
    } catch (_) {
      // Saved addresses are optional shortcuts.
    }
  }

  Future<void> _loadDeliveryTypes() async {
    try {
      final types = await widget.client.listParcelDeliveryTypes();
      if (!mounted || types.isEmpty) return;
      var changed = false;
      setState(() {
        _deliveryTypes = types;
        if (!types.any((item) => item['slug'] == _deliveryType)) {
          _deliveryType = types.first['slug']?.toString() ?? 'parcel';
          changed = true;
        }
      });
      if (changed) unawaited(_estimateQuote());
    } catch (_) {
      // Keep the default parcel type available if types temporarily fail.
    }
  }

  Future<void> _loadPaymentOptions() async {
    try {
      final result = asMap(
        await widget.client.get('/v1/payments/parcels/methods'),
      );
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
      // Users can still quote and retry payment from request details.
    }
  }

  Future<void> _refreshRecentFromPull() async {
    widget.client.invalidateReadCache('/v1/parcel-requests');
    await _loadRecent();
  }

  Future<void> _loadRecent() async {
    if (widget.client.session == null) {
      if (mounted) setState(() => _recentLoading = false);
      return;
    }
    if (mounted) {
      setState(() {
        _recentLoading = _recent.isEmpty;
        _recentError = null;
      });
    }
    try {
      final result = await widget.client.listParcelRequests(
        limit: 15,
        offset: 0,
      );
      if (!mounted) return;
      setState(() {
        _recent = asList(result['items']);
        _recentError = null;
      });
    } catch (cause) {
      if (!mounted) return;
      final l10n = AppLocalizations.of(context);
      setState(() => _recentError = humanizeParcelError(cause, l10n));
    } finally {
      if (mounted) setState(() => _recentLoading = false);
    }
  }

  void _switchMode(String nextMode) {
    if (_requestMode == nextMode) return;
    HapticFeedback.selectionClick();
    setState(() {
      _requestMode = nextMode;
      _error = null;
      // Rotate idempotency key when switching flows so stale keys are never reused.
      _pendingIdempotencyKey = null;
      _pendingRequestFingerprint = null;
    });
    if (_pickup != null && _dropoff != null) {
      unawaited(_estimateQuote());
    }
    if (_sheetController.isAttached) {
      final target = nextMode == 'driver_request' ? 0.56 : 0.68;
      unawaited(
        _sheetController.animateTo(
          target,
          duration: const Duration(milliseconds: 260),
          curve: Curves.easeOutCubic,
        ),
      );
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
      _quoteLoading = true;
      _quoteError = null;
    });
    try {
      final quote = asMap(
        await widget.client.post('/v1/parcel-requests/quote', {
          'pickupLatitude': pickup.latitude,
          'pickupLongitude': pickup.longitude,
          'dropoffLatitude': dropoff.latitude,
          'dropoffLongitude': dropoff.longitude,
          'deliveryTypeSlug': _deliveryType,
          'requestMode': _requestMode,
        }),
      );
      if (!mounted || sequence != _quoteSequence) return;
      setState(() {
        _quote = quote;
        _quoteError = null;
      });
    } catch (cause) {
      if (!mounted || sequence != _quoteSequence) return;
      final l10n = AppLocalizations.of(context);
      setState(() {
        _quote = null;
        _quoteError = humanizeParcelError(cause, l10n);
      });
    } finally {
      if (mounted && sequence == _quoteSequence) {
        setState(() => _quoteLoading = false);
      }
    }
  }

  Future<void> _pickLocation({required bool pickup}) async {
    final l10n = AppLocalizations.of(context);
    setState(() => _activeTargetIsPickup = pickup);
    final current = pickup ? _pickup : _dropoff;
    final selected = await Navigator.of(context).push<AddressLocation>(
      MaterialPageRoute(
        builder: (_) => AddressMapPickerScreen(
          client: widget.client,
          title: pickup ? l10n.mapPinPickupTitle : l10n.mapPinDropoffTitle,
          confirmLabel: pickup ? l10n.mapConfirmPickup : l10n.mapConfirmDropoff,
          initialLatitude: current?.latitude,
          initialLongitude: current?.longitude,
          initialAddress: current?.addressLine,
          savedAddresses: _savedAddresses,
          enforceServiceZone: true,
          locationProvider: widget.locationProvider,
          styleLoader: widget.styleLoader,
        ),
      ),
    );
    if (selected == null || !mounted) return;
    _applyPickedLocation(selected, pickup: pickup);
  }

  void _applyPickedLocation(AddressLocation location, {required bool pickup}) {
    setState(() {
      if (pickup) {
        _pickup = location;
        if (_dropoff == null) _activeTargetIsPickup = false;
      } else {
        _dropoff = location;
      }
      _error = null;
    });
    unawaited(
      widget.client.storage.saveDeliveryLocation(
        location.addressLine,
        location.latitude,
        location.longitude,
      ),
    );
    unawaited(_estimateQuote());
  }

  void _swapLocations() {
    if (_pickup == null && _dropoff == null) return;
    HapticFeedback.selectionClick();
    setState(() {
      final prev = _pickup;
      _pickup = _dropoff;
      _dropoff = prev;
      _error = null;
    });
    unawaited(_estimateQuote());
  }

  Future<void> _useCurrentLocationForActivePoint() async {
    if (_locating) return;
    final l10n = AppLocalizations.of(context);
    setState(() {
      _locating = true;
      _error = null;
    });
    try {
      final fix = await _locationProvider.getCurrentLocation(
        requestPermission: true,
      );
      if (!mounted) return;
      if (fix.status != LocationFixStatus.granted || fix.position == null) {
        setState(() {
          _error = switch (fix.status) {
            LocationFixStatus.gpsDisabled => l10n.mapGpsOff,
            LocationFixStatus.permissionDeniedForever =>
              l10n.mapPermissionPermanent,
            LocationFixStatus.permissionDenied => l10n.mapPermissionDenied,
            _ => l10n.mapLocationFailed,
          };
        });
        return;
      }
      final point = fix.position!;
      String addressLine =
          '${point.latitude.toStringAsFixed(5)}, ${point.longitude.toStringAsFixed(5)}';
      String? landmark;
      try {
        final raw = asMap(
          await widget.client.get(
            '/v1/maps/reverse?latitude=${point.latitude.toStringAsFixed(6)}'
            '&longitude=${point.longitude.toStringAsFixed(6)}',
          ),
        );
        final formatted = asMap(raw['result'])['formattedAddress']?.toString().trim();
        if (formatted != null && formatted.isNotEmpty) addressLine = formatted;
        final rawLandmark = raw['landmark']?.toString().trim();
        if (rawLandmark != null && rawLandmark.isNotEmpty) landmark = rawLandmark;
      } catch (_) {
        // Coordinates remain usable when reverse geocoding is slow or offline.
      }
      if (!mounted) return;
      _applyPickedLocation(
        AddressLocation(
          latitude: point.latitude,
          longitude: point.longitude,
          addressLine: addressLine,
          landmark: landmark,
        ),
        pickup: _activeTargetIsPickup,
      );
    } finally {
      if (mounted) setState(() => _locating = false);
    }
  }

  Future<void> _addPackagePhoto() async {
    if (widget.client.session == null ||
        _packagePhotoUploadIds.length >= 3 ||
        _uploadingPhoto) {
      return;
    }
    final file = await ImagePicker().pickImage(
      source: ImageSource.gallery,
      maxWidth: 1800,
      imageQuality: 84,
    );
    if (file == null || !mounted) return;
    final bytes = await file.readAsBytes();
    final type = (file.mimeType ?? 'image/jpeg').toLowerCase();
    if (bytes.isEmpty ||
        bytes.length > 8 * 1024 * 1024 ||
        !const {'image/jpeg', 'image/png', 'image/webp'}.contains(type)) {
      setState(() => _error = 'Choose a JPEG, PNG, or WebP photo up to 8 MB.');
      return;
    }
    setState(() {
      _uploadingPhoto = true;
      _error = null;
    });
    String? uploadId;
    try {
      final started = asMap(
        await widget.client.post('/v1/social/media/uploads', {
          'fileName': file.name,
          'contentType': type,
          'sizeBytes': bytes.length,
          'checksumSha256': sha256.convert(bytes).toString(),
        }),
      );
      uploadId = started['uploadId']?.toString();
      if (uploadId == null || uploadId.isEmpty) {
        throw StateError('upload_start_failed');
      }
      const chunkSize = 512 * 1024;
      final count = (bytes.length / chunkSize).ceil();
      for (var index = 0; index < count; index++) {
        final start = index * chunkSize;
        final chunk = bytes.sublist(start, min(start + chunkSize, bytes.length));
        await widget.client.put(
          '/v1/social/media/uploads/$uploadId/chunks/$index',
          {
            'dataBase64': base64Encode(chunk),
            'checksumSha256': sha256.convert(chunk).toString(),
          },
        );
      }
      await widget.client.post('/v1/social/media/uploads/$uploadId/complete');
      if (mounted) setState(() => _packagePhotoUploadIds.add(uploadId!));
    } catch (cause) {
      if (uploadId != null) {
        try {
          await widget.client.delete('/v1/social/media/uploads/$uploadId');
        } catch (_) {}
      }
      if (mounted) {
        setState(
          () => _error = humanizeParcelError(cause, AppLocalizations.of(context)),
        );
      }
    } finally {
      if (mounted) setState(() => _uploadingPhoto = false);
    }
  }

  double get _progressValue {
    var score = 0.0;
    if (_pickup != null) score += 0.28;
    if (_dropoff != null) score += 0.28;
    if (_isDriverMode) {
      if (_pickup != null && _dropoff != null) score += 0.22;
      if (_quote != null) score += 0.22;
    } else {
      final hasRecipient =
          _recipientName.text.trim().length >= 2 &&
          normalizeParcelPhone(_recipientPhone.text) != null;
      if (hasRecipient) score += 0.16;
      if (_description.text.trim().length >= 3) score += 0.12;
      if (_quote != null) score += 0.16;
    }
    return score.clamp(0.0, 1.0);
  }

  String? _validateBeforeReview(AppLocalizations l10n) {
    if (widget.client.session == null) return l10n.parcelSignInNeeded;
    if (_pickup == null || _dropoff == null) return l10n.parcelNeedBothPoints;
    if (_isDriverMode) {
      final phoneRaw = _recipientPhone.text.trim();
      if (phoneRaw.isNotEmpty && normalizeParcelPhone(phoneRaw) == null) {
        return l10n.parcelInvalidPhone;
      }
    } else {
      if (_recipientName.text.trim().length < 2) {
        return l10n.parcelNeedRecipient;
      }
      if (normalizeParcelPhone(_recipientPhone.text) == null) {
        return l10n.parcelInvalidPhone;
      }
      if (_description.text.trim().length < 3) {
        return l10n.parcelNeedDescription;
      }
    }
    if (_quote == null) {
      return _quoteError ?? l10n.parcelWaitEstimate;
    }
    return null;
  }

  Future<void> _openReview() async {
    final l10n = AppLocalizations.of(context);
    final validationError = _validateBeforeReview(l10n);
    if (validationError != null) {
      setState(() => _error = validationError);
      return;
    }
    setState(() => _error = null);
    final confirmed = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: true,
      backgroundColor: Theme.of(context).brightness == Brightness.dark
          ? const Color(0xFF161D18)
          : const Color(0xFFFAF9F5),
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(28)),
      ),
      builder: (sheetContext) => _ReviewSheet(
        client: widget.client,
        requestMode: _requestMode,
        pickup: _pickup!,
        dropoff: _dropoff!,
        quote: _quote!,
        deliveryTypeLabel: _selectedDeliveryTypeLabel,
        packageSize: _size,
        description: _description.text.trim(),
        recipientName: _recipientName.text.trim(),
        recipientPhone: normalizeParcelPhone(_recipientPhone.text),
        notes: _notes.text.trim(),
        paymentMethod: _selectedPaymentMethod,
        submitting: _submitting,
        styleLoader: widget.styleLoader,
        previewMapBuilder: widget.previewMapBuilder,
        onConfirm: () => Navigator.pop(sheetContext, true),
      ),
    );
    if (confirmed == true && mounted) {
      await _submit();
    }
  }

  String get _selectedDeliveryTypeLabel {
    final match = _deliveryTypes.cast<Map<String, dynamic>?>().firstWhere(
      (item) => item?['slug'] == _deliveryType,
      orElse: () => null,
    );
    return match?['displayName']?.toString() ?? 'Parcel';
  }

  Future<void> _submit() async {
    // Synchronous guard prevents double-taps from issuing duplicate orders.
    if (_submitting) return;
    final l10n = AppLocalizations.of(context);
    final validationError = _validateBeforeReview(l10n);
    if (validationError != null) {
      setState(() => _error = validationError);
      return;
    }
    _submitting = true;
    setState(() => _error = null);

    final requestBody = buildParcelCreatePayload(
      requestMode: _requestMode,
      pickup: _pickup!,
      dropoff: _dropoff!,
      deliveryTypeSlug: _deliveryType,
      packageSize: _size,
      recipientName: _recipientName.text,
      recipientPhone: _recipientPhone.text,
      packageDescription: _description.text,
      notes: _notes.text,
      mediaUploadIds: _packagePhotoUploadIds,
    );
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
      final id = created['id']?.toString();
      final requiresCode =
          created['requiresDeliveryCode'] != false &&
          (!_isDriverMode || normalizeParcelPhone(_recipientPhone.text) != null);
      final isDriver = _isDriverMode;
      final selectedMethod = _selectedPaymentMethod;

      // Clear draft & idempotency key after confirmed creation.
      _pendingIdempotencyKey = null;
      _pendingRequestFingerprint = null;
      setState(() {
        _pickup = null;
        _dropoff = null;
        _quote = null;
        _quoteError = null;
        _quoteSequence++;
        _packagePhotoUploadIds.clear();
        _activeTargetIsPickup = true;
      });
      _recipientName.clear();
      _recipientPhone.clear();
      _description.clear();
      _notes.clear();
      unawaited(_loadRecent());

      // Fetch detail once so the confirmation sheet can display a delivery code if present.
      String? deliveryCode;
      if (id != null && id.isNotEmpty) {
        try {
          final detail = await widget.client.getParcelRequest(id);
          deliveryCode = detail['deliveryCode']?.toString();
        } catch (_) {}
      }
      _submitting = false;
      if (!mounted) return;
      setState(() {});
      HapticFeedback.mediumImpact();
      await _showSuccessSheet(
        isDriver: isDriver,
        requiresCode: requiresCode,
        deliveryCode: deliveryCode,
        onTrack: () {
          if (id != null && id.isNotEmpty && mounted) {
            unawaited(
              _openDetails(id, initialPaymentMethod: selectedMethod),
            );
          }
        },
      );
    } catch (cause) {
      // Rotate key on definitive 4xx failures so the next edited submit gets a fresh key.
      if (cause is ApiException && cause.statusCode >= 400 && cause.statusCode < 500) {
        _pendingIdempotencyKey = null;
        _pendingRequestFingerprint = null;
      }
      if (mounted) {
        setState(() => _error = humanizeParcelError(cause, l10n));
      }
    } finally {
      _submitting = false;
      if (mounted) setState(() {});
    }
  }

  Future<void> _showSuccessSheet({
    required bool isDriver,
    required bool requiresCode,
    required String? deliveryCode,
    required VoidCallback onTrack,
  }) async {
    final l10n = AppLocalizations.of(context);
    final openTracking = await showModalBottomSheet<bool>(
      context: context,
      useSafeArea: true,
      isDismissible: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(28)),
      ),
      builder: (ctx) {
        final theme = Theme.of(ctx);
        return Padding(
          padding: const EdgeInsets.fromLTRB(24, 24, 24, 24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const AnimatedSuccessIcon(
                size: 76,
                color: parcelPickupDot,
                icon: Icons.check_rounded,
              ),
              const SizedBox(height: 16),
              Text(
                isDriver
                    ? l10n.parcelSuccessDriverTitle
                    : l10n.parcelSuccessPackageTitle,
                textAlign: TextAlign.center,
                style: theme.textTheme.headlineSmall?.copyWith(
                  fontWeight: FontWeight.w800,
                ),
              ),
              const SizedBox(height: 8),
              Text(
                requiresCode
                    ? l10n.parcelSuccessWithCode
                    : l10n.parcelSuccessNoCode,
                textAlign: TextAlign.center,
                style: theme.textTheme.bodyMedium?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
              if (deliveryCode != null && deliveryCode.isNotEmpty) ...[
                const SizedBox(height: 16),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 20,
                    vertical: 12,
                  ),
                  decoration: BoxDecoration(
                    color: parcelPickupDot.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(16),
                  ),
                  child: SelectableText(
                    deliveryCode,
                    style: theme.textTheme.headlineMedium?.copyWith(
                      letterSpacing: 6,
                      fontWeight: FontWeight.w800,
                      color: parcelPickupDot,
                    ),
                  ),
                ),
              ],
              const SizedBox(height: 20),
              SizedBox(
                width: double.infinity,
                height: 50,
                child: FilledButton.icon(
                  style: FilledButton.styleFrom(
                    backgroundColor: parcelAccent,
                    foregroundColor: Colors.white,
                  ),
                  onPressed: () => Navigator.pop(ctx, true),
                  icon: const Icon(Icons.my_location_rounded),
                  label: Text(l10n.parcelTrackLive),
                ),
              ),
            ],
          ),
        );
      },
    );
    if (openTracking == true) onTrack();
  }

  Future<void> _openDetails(String id, {String? initialPaymentMethod}) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(28)),
      ),
      builder: (_) => ParcelDetailsSheet(
        client: widget.client,
        id: id,
        initialPaymentMethod: initialPaymentMethod,
      ),
    );
    await _loadRecent();
  }

  Future<void> _cancelParcel(String id) async {
    final l10n = AppLocalizations.of(context);
    try {
      await widget.client.cancelParcelRequest(id);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Request cancelled.')),
      );
      await _loadRecent();
    } catch (cause) {
      if (mounted) {
        setState(() => _error = humanizeParcelError(cause, l10n));
      }
    }
  }

  String _newIdempotencyKey() {
    final random = Random.secure();
    return List.generate(
      24,
      (_) => random.nextInt(256).toRadixString(16).padLeft(2, '0'),
    ).join();
  }

  Widget _buildHeader(ThemeData theme, AppLocalizations l10n, bool isDark) {
    final surface = theme.colorScheme.surface;
    final mutedBg = isDark
        ? Colors.white.withValues(alpha: 0.08)
        : const Color(0xFFEEECE4);
    return FrostedGlass(
      color: surface,
      opacity: isDark ? 0.80 : 0.84,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
        child: Column(
          mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  l10n.parcelTitle,
                  style: theme.textTheme.titleLarge?.copyWith(
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
              Semantics(
                button: true,
                label: _showRecentTab ? l10n.parcelNewTab : l10n.parcelRecentTab,
                child: TextButton.icon(
                  style: TextButton.styleFrom(
                    minimumSize: const Size(48, 48),
                    foregroundColor: _showRecentTab
                        ? parcelAccent
                        : theme.colorScheme.onSurface,
                  ),
                  onPressed: () {
                    setState(() => _showRecentTab = !_showRecentTab);
                    if (_showRecentTab) unawaited(_loadRecent());
                  },
                  icon: Icon(
                    _showRecentTab ? Icons.add_rounded : Icons.history_rounded,
                    size: 19,
                  ),
                  label: Text(
                    _showRecentTab ? l10n.parcelNewTab : l10n.parcelRecentTab,
                  ),
                ),
              ),
            ],
          ),
          if (!_showRecentTab) ...[
            const SizedBox(height: 8),
            // Soft segmented mode switch
            Container(
              padding: const EdgeInsets.all(4),
              decoration: BoxDecoration(
                color: mutedBg,
                borderRadius: BorderRadius.circular(16),
              ),
              child: Row(
                children: [
                  Expanded(
                    child: _ModePill(
                      key: const ValueKey('parcel-mode-package'),
                      selected: !_isDriverMode,
                      icon: Icons.inventory_2_outlined,
                      label: l10n.parcelModePackage,
                      onTap: () => _switchMode('send_package'),
                    ),
                  ),
                  const SizedBox(width: 4),
                  Expanded(
                    child: _ModePill(
                      key: const ValueKey('parcel-mode-driver'),
                      selected: _isDriverMode,
                      icon: Icons.local_taxi_outlined,
                      label: l10n.parcelModeDriver,
                      onTap: () => _switchMode('driver_request'),
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 8),
            AnimatedSwitcher(
              duration: const Duration(milliseconds: 220),
              child: Text(
                _isDriverMode
                    ? l10n.parcelModeDriverSubtitle
                    : l10n.parcelModePackageSubtitle,
                key: ValueKey(_requestMode),
                textAlign: TextAlign.center,
                style: theme.textTheme.bodySmall?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
            ),
          ],
        ],
          ),
        ),
    );
  }

  Widget _buildQuickPlaceChips(ThemeData theme, AppLocalizations l10n) {
    final recents = widget.client.storage.recentMapPlaces;
    final chips = <Widget>[
      ActionChip(
        key: const ValueKey('parcel-chip-current-location'),
        avatar: _locating
            ? const SizedBox(
                width: 14,
                height: 14,
                child: CircularProgressIndicator(strokeWidth: 2),
              )
            : const Icon(Icons.my_location_rounded, size: 16, color: parcelAccent),
        label: Text(l10n.parcelCurrentLocation),
        onPressed: _locating ? null : _useCurrentLocationForActivePoint,
      ),
    ];

    for (final addr in _savedAddresses.take(3)) {
      final lat = (addr['latitude'] as num?)?.toDouble();
      final lng = (addr['longitude'] as num?)?.toDouble();
      if (lat == null || lng == null) continue;
      final name = addr['label']?.toString() ?? 'Saved';
      final line = addr['addressLine']?.toString() ?? name;
      chips.add(
        ActionChip(
          avatar: const Icon(Icons.bookmark_rounded, size: 16),
          label: Text(name),
          onPressed: () => _applyPickedLocation(
            AddressLocation(
              latitude: lat,
              longitude: lng,
              addressLine: line,
              landmark: addr['landmark']?.toString(),
            ),
            pickup: _activeTargetIsPickup,
          ),
        ),
      );
    }

    for (final recent in recents.take(3)) {
      final lat = (recent['latitude'] as num?)?.toDouble();
      final lng = (recent['longitude'] as num?)?.toDouble();
      if (lat == null || lng == null) continue;
      final title = recent['primaryText']?.toString() ?? 'Recent';
      final formatted = recent['formattedAddress']?.toString() ?? title;
      chips.add(
        ActionChip(
          avatar: const Icon(Icons.history_rounded, size: 16),
          label: Text(title, maxLines: 1, overflow: TextOverflow.ellipsis),
          onPressed: () => _applyPickedLocation(
            AddressLocation(
              latitude: lat,
              longitude: lng,
              addressLine: formatted,
            ),
            pickup: _activeTargetIsPickup,
          ),
        ),
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(bottom: 6),
          child: Text(
            _activeTargetIsPickup
                ? l10n.parcelUseForPickup
                : l10n.parcelUseForDropoff,
            style: theme.textTheme.labelSmall?.copyWith(
              color: theme.colorScheme.onSurfaceVariant,
              fontWeight: FontWeight.w600,
            ),
          ),
        ),
        Wrap(
          spacing: 8,
          runSpacing: 6,
          children: chips,
        ),
      ],
    );
  }

  Widget _buildRouteCard(ThemeData theme, AppLocalizations l10n, bool isDark) {
    final cardColor = isDark ? const Color(0xFF1C241E) : Colors.white;
    return Container(
      decoration: BoxDecoration(
        color: cardColor,
        borderRadius: BorderRadius.circular(22),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: isDark ? 0.28 : 0.05),
            blurRadius: 14,
            offset: const Offset(0, 4),
          ),
        ],
      ),
      padding: const EdgeInsets.fromLTRB(14, 12, 8, 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.center,
        children: [
          // Connected dots + vertical route line
          Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: 12,
                height: 12,
                decoration: const BoxDecoration(
                  color: parcelPickupDot,
                  shape: BoxShape.circle,
                ),
              ),
              Container(
                width: 2,
                height: 36,
                margin: const EdgeInsets.symmetric(vertical: 3),
                color: theme.colorScheme.outlineVariant,
              ),
              const Icon(
                Icons.location_pin,
                size: 18,
                color: parcelAccent,
              ),
            ],
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                _RouteRow(
                  key: const ValueKey('parcel-from-row'),
                  label: l10n.parcelFrom,
                  value: _pickup?.addressLine,
                  placeholder: l10n.parcelTapToPin,
                  landmark: _pickup?.landmark,
                  selected: _activeTargetIsPickup,
                  onTap: () => unawaited(_pickLocation(pickup: true)),
                ),
                Divider(
                  height: 10,
                  color: theme.colorScheme.outlineVariant.withValues(alpha: 0.5),
                ),
                _RouteRow(
                  key: const ValueKey('parcel-to-row'),
                  label: l10n.parcelTo,
                  value: _dropoff?.addressLine,
                  placeholder: l10n.parcelTapToPin,
                  landmark: _dropoff?.landmark,
                  selected: !_activeTargetIsPickup,
                  onTap: () => unawaited(_pickLocation(pickup: false)),
                ),
              ],
            ),
          ),
          const SizedBox(width: 4),
          Semantics(
            button: true,
            label: l10n.parcelSwapLocations,
            child: SizedBox(
              width: 48,
              height: 48,
              child: IconButton(
                key: const ValueKey('parcel-swap-btn'),
                tooltip: l10n.parcelSwapLocations,
                onPressed: (_pickup != null || _dropoff != null)
                    ? _swapLocations
                    : null,
                icon: const Icon(Icons.swap_vert_rounded),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildPriceCard(ThemeData theme, AppLocalizations l10n, bool isDark) {
    final cardColor = isDark ? const Color(0xFF1C241E) : Colors.white;
    final quote = _quote;
    final priceMinor = quote?['estimatedPriceMinor'] as num?;
    final currency = quote?['currency']?.toString() ?? 'ETB';
    final distMeters = (quote?['distanceMeters'] as num?)?.toDouble();
    final etaMinutes = (quote?['estimatedDurationMinutes'] as num?)?.round();
    final isRoad = quote?['distanceProvider'] == 'valhalla';
    return Container(
      decoration: BoxDecoration(
        color: cardColor,
        borderRadius: BorderRadius.circular(20),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: isDark ? 0.25 : 0.05),
            blurRadius: 12,
            offset: const Offset(0, 3),
          ),
        ],
      ),
      padding: const EdgeInsets.all(16),
      child: AnimatedSwitcher(
        duration: const Duration(milliseconds: 240),
        child: _quoteLoading
            ? Column(
                key: const ValueKey('price-loading'),
                crossAxisAlignment: CrossAxisAlignment.start,
                children: const [
                  ShimmerBox(height: 12, width: 90, radius: 6),
                  SizedBox(height: 8),
                  ShimmerBox(height: 26, width: 140, radius: 8),
                  SizedBox(height: 8),
                  ShimmerBox(height: 12, width: 180, radius: 6),
                ],
              )
            : quote != null && priceMinor != null
                ? Row(
                    key: ValueKey('price-$priceMinor-$_requestMode'),
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              l10n.parcelPriceTitle,
                              style: theme.textTheme.labelMedium?.copyWith(
                                color: theme.colorScheme.onSurfaceVariant,
                              ),
                            ),
                            const SizedBox(height: 4),
                            Text(
                              money(priceMinor, currency),
                              style: theme.textTheme.headlineSmall?.copyWith(
                                fontWeight: FontWeight.w800,
                                color: parcelAccent,
                              ),
                            ),
                          ],
                        ),
                      ),
                      Column(
                        crossAxisAlignment: CrossAxisAlignment.end,
                        children: [
                          if (etaMinutes != null)
                            Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                const Icon(Icons.schedule_rounded, size: 15),
                                const SizedBox(width: 4),
                                Text(
                                  '~$etaMinutes min',
                                  style: theme.textTheme.labelLarge?.copyWith(
                                    fontWeight: FontWeight.w700,
                                  ),
                                ),
                              ],
                            ),
                          if (distMeters != null)
                            Text(
                              '${(distMeters / 1000).toStringAsFixed(1)} km · ${isRoad ? l10n.parcelEstimateRoad : l10n.parcelEstimateApprox}',
                              style: theme.textTheme.labelSmall?.copyWith(
                                color: theme.colorScheme.onSurfaceVariant,
                              ),
                            ),
                        ],
                      ),
                    ],
                  )
                : Row(
                    key: ValueKey('price-empty-${_quoteError ?? ''}'),
                    children: [
                      Icon(
                        _quoteError != null
                            ? Icons.info_outline_rounded
                            : Icons.route_rounded,
                        size: 20,
                        color: _quoteError != null
                            ? theme.colorScheme.error
                            : theme.colorScheme.onSurfaceVariant,
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Text(
                          _quoteError ?? l10n.parcelNeedBothPoints,
                          style: theme.textTheme.bodySmall?.copyWith(
                            color: _quoteError != null
                                ? theme.colorScheme.error
                                : theme.colorScheme.onSurfaceVariant,
                          ),
                        ),
                      ),
                      if (_quoteError != null)
                        TextButton(
                          style: TextButton.styleFrom(
                            minimumSize: const Size(48, 48),
                          ),
                          onPressed: _estimateQuote,
                          child: Text(l10n.mapRetry),
                        ),
                    ],
                  ),
      ),
    );
  }

  Widget _buildModeDetails(ThemeData theme, AppLocalizations l10n, bool isDark) {
    final locale = Localizations.maybeLocaleOf(context) ?? const Locale('en');
    final cardColor = isDark ? const Color(0xFF1C241E) : Colors.white;
    return AnimatedSize(
      duration: const Duration(milliseconds: 260),
      curve: Curves.easeOutCubic,
      alignment: Alignment.topCenter,
      child: AnimatedSwitcher(
        duration: const Duration(milliseconds: 220),
        child: _isDriverMode
            ? Column(
                key: const ValueKey('driver-details'),
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    l10n.parcelOptionalContactTitle,
                    style: theme.textTheme.titleSmall?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Container(
                    decoration: BoxDecoration(
                      color: cardColor,
                      borderRadius: BorderRadius.circular(20),
                    ),
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      children: [
                        TextField(
                          key: const ValueKey('parcel-driver-phone-field'),
                          controller: _recipientPhone,
                          keyboardType: TextInputType.phone,
                          decoration: InputDecoration(
                            labelText: l10n.parcelOptionalPhone,
                            hintText: '0911234567',
                            helperText: l10n.parcelOptionalPhoneHint,
                            helperMaxLines: 2,
                            prefixIcon: const Icon(Icons.phone_outlined),
                            border: InputBorder.none,
                          ),
                        ),
                        Divider(
                          height: 16,
                          color: theme.colorScheme.outlineVariant.withValues(alpha: 0.4),
                        ),
                        TextField(
                          key: const ValueKey('parcel-notes-field'),
                          controller: _notes,
                          maxLines: 2,
                          decoration: InputDecoration(
                            labelText: l10n.parcelNoteTitle,
                            hintText: l10n.parcelNoteHint,
                            prefixIcon: const Icon(Icons.sticky_note_2_outlined),
                            border: InputBorder.none,
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              )
            : Column(
                key: const ValueKey('package-details'),
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  // Delivery type cards
                  Text(
                    l10n.parcelServiceType,
                    style: theme.textTheme.titleSmall?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 8),
                  SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Row(
                      children: [
                        for (final item in _deliveryTypes) ...[
                          _SelectableOptionCard(
                            selected: item['slug']?.toString() == _deliveryType,
                            icon: parcelDeliveryTypeIcon(
                              item['slug']?.toString() ?? 'parcel',
                            ),
                            label: item['displayName']?.toString() ?? 'Parcel',
                            onTap: () {
                              final slug = item['slug']?.toString() ?? 'parcel';
                              setState(() => _deliveryType = slug);
                              unawaited(_estimateQuote());
                            },
                          ),
                          const SizedBox(width: 8),
                        ],
                      ],
                    ),
                  ),
                  const SizedBox(height: 16),

                  // Visual size illustration cards
                  Text(
                    l10n.parcelSizeTitle,
                    style: theme.textTheme.titleSmall?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 8),
                  SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Row(
                      children: [
                        for (final option in parcelSizeOptions) ...[
                          _SizeCard(
                            key: ValueKey('parcel-size-${option.id}'),
                            option: option,
                            locale: locale,
                            selected: _size == option.id,
                            onTap: () {
                              HapticFeedback.selectionClick();
                              setState(() => _size = option.id);
                            },
                          ),
                          const SizedBox(width: 8),
                        ],
                      ],
                    ),
                  ),
                  const SizedBox(height: 16),

                  // Recipient card
                  Text(
                    l10n.parcelRecipientTitle,
                    style: theme.textTheme.titleSmall?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 8),
                  Container(
                    decoration: BoxDecoration(
                      color: cardColor,
                      borderRadius: BorderRadius.circular(20),
                    ),
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      children: [
                        TextField(
                          key: const ValueKey('parcel-recipient-name-field'),
                          controller: _recipientName,
                          textCapitalization: TextCapitalization.words,
                          decoration: InputDecoration(
                            labelText: l10n.parcelRecipientName,
                            prefixIcon: const Icon(Icons.person_outline_rounded),
                            border: InputBorder.none,
                          ),
                        ),
                        Divider(
                          height: 16,
                          color: theme.colorScheme.outlineVariant.withValues(alpha: 0.4),
                        ),
                        TextField(
                          key: const ValueKey('parcel-recipient-phone-field'),
                          controller: _recipientPhone,
                          keyboardType: TextInputType.phone,
                          decoration: InputDecoration(
                            labelText: l10n.parcelRecipientPhone,
                            hintText: '0911234567',
                            helperText: l10n.parcelRecipientPhoneWhy,
                            helperMaxLines: 2,
                            prefixIcon: const Icon(Icons.phone_outlined),
                            border: InputBorder.none,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 16),

                  // Package description, photo & notes
                  Container(
                    decoration: BoxDecoration(
                      color: cardColor,
                      borderRadius: BorderRadius.circular(20),
                    ),
                    padding: const EdgeInsets.all(14),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        TextField(
                          key: const ValueKey('parcel-description-field'),
                          controller: _description,
                          maxLines: 2,
                          maxLength: 500,
                          decoration: InputDecoration(
                            labelText: l10n.parcelWhatSending,
                            hintText: l10n.parcelWhatSendingHint,
                            counterText: '',
                            prefixIcon: const Icon(Icons.inventory_2_outlined),
                            border: InputBorder.none,
                          ),
                        ),
                        const SizedBox(height: 8),
                        Wrap(
                          spacing: 8,
                          runSpacing: 8,
                          children: [
                            OutlinedButton.icon(
                              style: OutlinedButton.styleFrom(
                                minimumSize: const Size(48, 48),
                              ),
                              onPressed:
                                  _uploadingPhoto ||
                                      _packagePhotoUploadIds.length >= 3
                                  ? null
                                  : _addPackagePhoto,
                              icon: _uploadingPhoto
                                  ? const SizedBox(
                                      width: 16,
                                      height: 16,
                                      child: CircularProgressIndicator(
                                        strokeWidth: 2,
                                      ),
                                    )
                                  : const Icon(Icons.add_a_photo_outlined),
                              label: Text(
                                _uploadingPhoto
                                    ? l10n.parcelUploadingPhoto
                                    : '${l10n.parcelAddPhoto} (${_packagePhotoUploadIds.length}/3)',
                              ),
                            ),
                          ],
                        ),
                        Divider(
                          height: 20,
                          color: theme.colorScheme.outlineVariant.withValues(alpha: 0.4),
                        ),
                        TextField(
                          controller: _notes,
                          maxLines: 2,
                          decoration: InputDecoration(
                            labelText: l10n.parcelNoteTitle,
                            hintText: l10n.parcelNoteHint,
                            prefixIcon: const Icon(Icons.sticky_note_2_outlined),
                            border: InputBorder.none,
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

  Widget _buildPaymentCards(ThemeData theme, AppLocalizations l10n) {
    if (_paymentOptions.isEmpty) {
      return Padding(
        padding: const EdgeInsets.only(top: 6),
        child: Text(
          l10n.parcelNoPaymentMethods,
          style: theme.textTheme.bodySmall?.copyWith(
            color: theme.colorScheme.onSurfaceVariant,
          ),
        ),
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          l10n.parcelPaymentTitle,
          style: theme.textTheme.titleSmall?.copyWith(
            fontWeight: FontWeight.w800,
          ),
        ),
        const SizedBox(height: 8),
        Wrap(
          spacing: 8,
          runSpacing: 8,
          children: [
            for (final option in _paymentOptions)
              _SelectableOptionCard(
                selected:
                    option['method']?.toString() == _selectedPaymentMethod,
                icon: parcelPaymentIcon(option['method']?.toString() ?? ''),
                label: parcelPaymentLabel(option['method']?.toString() ?? ''),
                onTap: () => setState(
                  () => _selectedPaymentMethod = option['method']?.toString(),
                ),
              ),
          ],
        ),
      ],
    );
  }

  Widget _buildRecentView(ThemeData theme, AppLocalizations l10n, bool isDark) {
    final bg = isDark ? const Color(0xFF101613) : const Color(0xFFFAF9F5);
    final cardColor = isDark ? const Color(0xFF1C241E) : Colors.white;
    return ColoredBox(
      color: bg,
      child: RefreshIndicator(
        onRefresh: _refreshRecentFromPull,
        child: ListView(
          padding: EdgeInsets.fromLTRB(
            16,
            MediaQuery.paddingOf(context).top + 82,
            16,
            MediaQuery.paddingOf(context).bottom + 20,
          ),
          children: [
            if (widget.client.session == null)
              EmptyState(
                icon: Icons.lock_outline_rounded,
                title: l10n.parcelTitle,
                message: l10n.parcelSignInNeeded,
              )
            else if (_recentLoading && _recent.isEmpty)
              Column(
                children: [
                  for (var i = 0; i < 3; i++)
                    Container(
                      margin: const EdgeInsets.only(bottom: 12),
                      padding: const EdgeInsets.all(16),
                      decoration: BoxDecoration(
                        color: cardColor,
                        borderRadius: BorderRadius.circular(20),
                      ),
                      child: const Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          ShimmerBox(height: 14, width: 120, radius: 6),
                          SizedBox(height: 10),
                          ShimmerBox(height: 16, radius: 6),
                          SizedBox(height: 8),
                          ShimmerBox(height: 12, width: 160, radius: 6),
                        ],
                      ),
                    ),
                ],
              )
            else if (_recentError != null && _recent.isEmpty)
              ErrorBanner(message: _recentError!, onRetry: _loadRecent)
            else if (_recent.isEmpty)
              EmptyState(
                icon: Icons.local_shipping_outlined,
                title: l10n.parcelNoRecentTitle,
                message: l10n.parcelNoRecentBody,
              )
            else
              for (final item in _recent)
                _RecentRequestCard(
                  item: item,
                  cardColor: cardColor,
                  isDark: isDark,
                  onTap: () {
                    final id = item['id']?.toString() ?? '';
                    if (id.isNotEmpty) unawaited(_openDetails(id));
                  },
                  onCancel: const {
                    'quoted',
                    'requested',
                    'matching',
                    'assigned',
                  }.contains(item['status']?.toString())
                      ? () {
                          final id = item['id']?.toString() ?? '';
                          if (id.isNotEmpty) unawaited(_cancelParcel(id));
                        }
                      : null,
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
    final isDark = theme.brightness == Brightness.dark;
    final sheetBg = isDark ? const Color(0xFF141B17) : const Color(0xFFFAF9F5);

    return Scaffold(
      body: Stack(
        fit: StackFit.expand,
        children: [
          if (_showRecentTab)
            _buildRecentView(theme, l10n, isDark)
          else ...[
            // Live route preview map behind the draggable bottom sheet
            Positioned.fill(
              child: ParcelRoutePreviewMap(
                client: widget.client,
                pickup: _pickup,
                dropoff: _dropoff,
                styleLoader: widget.styleLoader,
                builder: widget.previewMapBuilder,
                onTap: () => unawaited(_pickLocation(pickup: _activeTargetIsPickup)),
              ),
            ),
            // Draggable calm bottom sheet
            DraggableScrollableSheet(
              controller: _sheetController,
              initialChildSize: _isDriverMode ? 0.56 : 0.68,
              minChildSize: 0.34,
              maxChildSize: 0.88,
              snap: true,
              snapSizes: const [0.34, 0.58, 0.86],
              builder: (context, scrollController) {
                return Container(
                  decoration: BoxDecoration(
                    color: sheetBg,
                    borderRadius: const BorderRadius.vertical(
                      top: Radius.circular(28),
                    ),
                    boxShadow: [
                      BoxShadow(
                        color: Colors.black.withValues(alpha: isDark ? 0.45 : 0.14),
                        blurRadius: 24,
                        offset: const Offset(0, -6),
                      ),
                    ],
                  ),
                  child: ListView(
                    controller: scrollController,
                    padding: EdgeInsets.fromLTRB(
                      16,
                      10,
                      16,
                      MediaQuery.paddingOf(context).bottom + 28,
                    ),
                    children: [
                      Center(
                        child: Container(
                          width: 40,
                          height: 4,
                          decoration: BoxDecoration(
                            color: theme.colorScheme.outlineVariant,
                            borderRadius: BorderRadius.circular(99),
                          ),
                        ),
                      ),
                      const SizedBox(height: 12),
                      // Smooth filling progress indicator
                      ClipRRect(
                        borderRadius: BorderRadius.circular(99),
                        child: TweenAnimationBuilder<double>(
                          tween: Tween(end: _progressValue),
                          duration: const Duration(milliseconds: 300),
                          curve: Curves.easeOutCubic,
                          builder: (_, value, _) => LinearProgressIndicator(
                            value: value,
                            minHeight: 4,
                            color: parcelAccent,
                            backgroundColor: parcelAccent.withValues(alpha: 0.14),
                          ),
                        ),
                      ),
                      const SizedBox(height: 14),
                      if (widget.client.session == null) ...[
                        ErrorBanner(message: l10n.parcelSignInNeeded),
                        const SizedBox(height: 12),
                      ],
                      if (_error != null) ...[
                        ErrorBanner(message: _error!),
                        const SizedBox(height: 12),
                      ],
                      _buildRouteCard(theme, l10n, isDark),
                      const SizedBox(height: 12),
                      _buildQuickPlaceChips(theme, l10n),
                      const SizedBox(height: 18),
                      _buildModeDetails(theme, l10n, isDark),
                      const SizedBox(height: 16),
                      _buildPriceCard(theme, l10n, isDark),
                      const SizedBox(height: 16),
                      _buildPaymentCards(theme, l10n),
                      const SizedBox(height: 20),
                      SizedBox(
                        width: double.infinity,
                        height: 52,
                        child: FilledButton.icon(
                          key: const ValueKey('parcel-review-btn'),
                          style: FilledButton.styleFrom(
                            backgroundColor: parcelAccent,
                            foregroundColor: Colors.white,
                            shape: RoundedRectangleBorder(
                              borderRadius: BorderRadius.circular(18),
                            ),
                          ),
                          onPressed: _submitting || _quoteLoading
                              ? null
                              : _openReview,
                          icon: _submitting
                              ? const SizedBox(
                                  width: 18,
                                  height: 18,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                    color: Colors.white,
                                  ),
                                )
                              : const Icon(Icons.arrow_forward_rounded),
                          label: Text(
                            _submitting
                                ? l10n.sending
                                : l10n.parcelReviewButton,
                            style: const TextStyle(fontWeight: FontWeight.w800),
                          ),
                        ),
                      ),
                    ],
                  ),
                );
              },
            ),
          ],
          // Floating clean frosted header below the app bar
          Positioned.fill(
            child: FloatingBarsVisibilityBuilder(
              builder: (context, visible) {
                final bodyPadding = MediaQuery.paddingOf(context);
                return Stack(
                  children: [
                    AnimatedPositioned(
                      top: visible
                          ? bodyPadding.top
                          : MediaQuery.viewPaddingOf(context).top,
                      left: 0,
                      right: 0,
                      duration: reduceMotionOf(context)
                          ? Duration.zero
                          : FloatingBarTokens.motion,
                      curve: FloatingBarTokens.motionCurve,
                      child: _buildHeader(theme, l10n, isDark),
                    ),
                  ],
                );
              },
            ),
          ),
        ],
      ),
    );
  }
}

class _ModePill extends StatelessWidget {
  const _ModePill({
    super.key,
    required this.selected,
    required this.icon,
    required this.label,
    required this.onTap,
  });

  final bool selected;
  final IconData icon;
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;
    return Semantics(
      button: true,
      selected: selected,
      child: InkWell(
        borderRadius: BorderRadius.circular(12),
        onTap: onTap,
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 220),
          curve: Curves.easeOutCubic,
          constraints: const BoxConstraints(minHeight: 48),
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
          decoration: BoxDecoration(
            color: selected
                ? (isDark ? const Color(0xFF28332B) : Colors.white)
                : Colors.transparent,
            borderRadius: BorderRadius.circular(12),
            boxShadow: selected
                ? [
                    BoxShadow(
                      color: Colors.black.withValues(alpha: isDark ? 0.3 : 0.08),
                      blurRadius: 8,
                      offset: const Offset(0, 2),
                    ),
                  ]
                : null,
          ),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(
                icon,
                size: 18,
                color: selected
                    ? parcelAccent
                    : theme.colorScheme.onSurfaceVariant,
              ),
              const SizedBox(width: 6),
              Flexible(
                child: Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: theme.textTheme.labelMedium?.copyWith(
                    fontWeight: selected ? FontWeight.w800 : FontWeight.w600,
                    color: selected
                        ? theme.colorScheme.onSurface
                        : theme.colorScheme.onSurfaceVariant,
                  ),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _RouteRow extends StatelessWidget {
  const _RouteRow({
    super.key,
    required this.label,
    required this.value,
    required this.placeholder,
    required this.selected,
    required this.onTap,
    this.landmark,
  });

  final String label;
  final String? value;
  final String placeholder;
  final String? landmark;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return InkWell(
      borderRadius: BorderRadius.circular(12),
      onTap: onTap,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 48),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 4),
          child: Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Text(
                      label,
                      style: theme.textTheme.labelSmall?.copyWith(
                        color: selected
                            ? parcelAccent
                            : theme.colorScheme.onSurfaceVariant,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    Text(
                      value ?? placeholder,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.bodyMedium?.copyWith(
                        fontWeight: value != null ? FontWeight.w700 : FontWeight.w500,
                        color: value != null
                            ? theme.colorScheme.onSurface
                            : theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                    if (landmark != null && landmark!.isNotEmpty)
                      Text(
                        landmark!,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.labelSmall?.copyWith(
                          color: theme.colorScheme.onSurfaceVariant,
                        ),
                      ),
                  ],
                ),
              ),
              Icon(
                Icons.chevron_right_rounded,
                size: 18,
                color: theme.colorScheme.onSurfaceVariant,
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _SelectableOptionCard extends StatelessWidget {
  const _SelectableOptionCard({
    required this.selected,
    required this.icon,
    required this.label,
    required this.onTap,
  });

  final bool selected;
  final IconData icon;
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;
    return Semantics(
      button: true,
      selected: selected,
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: onTap,
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 180),
          constraints: const BoxConstraints(minHeight: 48, minWidth: 88),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: BoxDecoration(
            color: selected
                ? parcelAccent.withValues(alpha: isDark ? 0.22 : 0.12)
                : (isDark ? const Color(0xFF1C241E) : Colors.white),
            borderRadius: BorderRadius.circular(16),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: isDark ? 0.22 : 0.04),
                blurRadius: 8,
                offset: const Offset(0, 2),
              ),
            ],
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                icon,
                size: 18,
                color: selected
                    ? parcelAccent
                    : theme.colorScheme.onSurfaceVariant,
              ),
              const SizedBox(width: 8),
              Text(
                label,
                style: theme.textTheme.labelMedium?.copyWith(
                  fontWeight: selected ? FontWeight.w800 : FontWeight.w600,
                  color: selected
                      ? parcelAccent
                      : theme.colorScheme.onSurface,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _SizeCard extends StatelessWidget {
  const _SizeCard({
    super.key,
    required this.option,
    required this.locale,
    required this.selected,
    required this.onTap,
  });

  final ParcelSizeOption option;
  final Locale locale;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isDark = theme.brightness == Brightness.dark;
    return Semantics(
      button: true,
      selected: selected,
      child: InkWell(
        borderRadius: BorderRadius.circular(18),
        onTap: onTap,
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 180),
          width: 106,
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
          decoration: BoxDecoration(
            color: selected
                ? parcelAccent.withValues(alpha: isDark ? 0.22 : 0.12)
                : (isDark ? const Color(0xFF1C241E) : Colors.white),
            borderRadius: BorderRadius.circular(18),
            boxShadow: [
              BoxShadow(
                color: Colors.black.withValues(alpha: isDark ? 0.22 : 0.04),
                blurRadius: 8,
                offset: const Offset(0, 2),
              ),
            ],
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              ParcelBoxIllustration(scale: option.boxScale, selected: selected),
              const SizedBox(height: 6),
              Text(
                option.labelFor(locale),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: theme.textTheme.labelMedium?.copyWith(
                  fontWeight: FontWeight.w800,
                  color: selected ? parcelAccent : theme.colorScheme.onSurface,
                ),
              ),
              Text(
                option.hintFor(locale),
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                textAlign: TextAlign.center,
                style: theme.textTheme.labelSmall?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                  fontSize: 10,
                ),
              ),
              Text(
                option.weightEn,
                style: theme.textTheme.labelSmall?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                  fontSize: 10,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _ReviewSheet extends StatelessWidget {
  const _ReviewSheet({
    required this.client,
    required this.requestMode,
    required this.pickup,
    required this.dropoff,
    required this.quote,
    required this.deliveryTypeLabel,
    required this.packageSize,
    required this.description,
    required this.recipientName,
    required this.recipientPhone,
    required this.notes,
    required this.paymentMethod,
    required this.submitting,
    required this.onConfirm,
    this.styleLoader,
    this.previewMapBuilder,
  });

  final ApiClient client;
  final String requestMode;
  final AddressLocation pickup;
  final AddressLocation dropoff;
  final Map<String, dynamic> quote;
  final String deliveryTypeLabel;
  final String packageSize;
  final String description;
  final String recipientName;
  final String? recipientPhone;
  final String notes;
  final String? paymentMethod;
  final bool submitting;
  final VoidCallback onConfirm;
  final MapStyleLoaderFn? styleLoader;
  final ParcelPreviewMapBuilder? previewMapBuilder;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final l10n = AppLocalizations.of(context);
    final isDriver = requestMode == 'driver_request';
    final distKm = (((quote['distanceMeters'] as num?)?.toDouble() ?? 0) / 1000)
        .toStringAsFixed(1);
    final etaMin = (quote['estimatedDurationMinutes'] as num?)?.round();
    final priceMinor = quote['estimatedPriceMinor'] as num?;
    final currency = quote['currency']?.toString() ?? 'ETB';
    return SingleChildScrollView(
      padding: EdgeInsets.fromLTRB(
        20,
        4,
        20,
        MediaQuery.paddingOf(context).bottom + 24,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Text(
            l10n.parcelReviewTitle,
            style: theme.textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 12),
          ClipRRect(
            borderRadius: BorderRadius.circular(20),
            child: SizedBox(
              height: 140,
              width: double.infinity,
              child: ParcelRoutePreviewMap(
                client: client,
                pickup: pickup,
                dropoff: dropoff,
                interactive: false,
                styleLoader: styleLoader,
                builder: previewMapBuilder,
              ),
            ),
          ),
          const SizedBox(height: 14),
          _ReviewRow(
            icon: Icons.trip_origin_rounded,
            iconColor: parcelPickupDot,
            title: l10n.parcelFrom,
            value: pickup.addressLine,
          ),
          _ReviewRow(
            icon: Icons.location_pin,
            iconColor: parcelAccent,
            title: l10n.parcelTo,
            value: dropoff.addressLine,
          ),
          if (!isDriver) ...[
            _ReviewRow(
              icon: Icons.person_outline_rounded,
              title: l10n.parcelRecipientTitle,
              value: '$recipientName · ${recipientPhone ?? ''}',
            ),
            _ReviewRow(
              icon: Icons.inventory_2_outlined,
              title: deliveryTypeLabel,
              value: '$packageSize · $description',
            ),
          ] else ...[
            _ReviewRow(
              icon: Icons.verified_user_outlined,
              title: l10n.parcelModeDriver,
              value: recipientPhone != null
                  ? '$recipientPhone · ${l10n.parcelCodeBadge}'
                  : l10n.parcelNoCodeBadge,
            ),
          ],
          if (notes.isNotEmpty)
            _ReviewRow(
              icon: Icons.sticky_note_2_outlined,
              title: l10n.parcelNoteTitle,
              value: notes,
            ),
          if (paymentMethod != null)
            _ReviewRow(
              icon: parcelPaymentIcon(paymentMethod!),
              title: l10n.parcelPaymentTitle,
              value: parcelPaymentLabel(paymentMethod!),
            ),
          const SizedBox(height: 8),
          Container(
            width: double.infinity,
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: parcelAccent.withValues(alpha: 0.1),
              borderRadius: BorderRadius.circular(18),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    '$distKm km${etaMin == null ? '' : ' · ~$etaMin min'}',
                    style: theme.textTheme.bodyMedium?.copyWith(
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ),
                Text(
                  money(priceMinor, currency),
                  style: theme.textTheme.titleLarge?.copyWith(
                    fontWeight: FontWeight.w800,
                    color: parcelAccent,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),
          SizedBox(
            width: double.infinity,
            height: 54,
            child: FilledButton.icon(
              key: const ValueKey('parcel-confirm-request-btn'),
              style: FilledButton.styleFrom(
                backgroundColor: parcelAccent,
                foregroundColor: Colors.white,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(18),
                ),
              ),
              onPressed: submitting ? null : onConfirm,
              icon: Icon(
                isDriver
                    ? Icons.local_taxi_outlined
                    : Icons.send_rounded,
              ),
              label: Text(
                isDriver
                    ? l10n.parcelRequestDriverButton
                    : l10n.parcelRequestPackageButton,
                style: const TextStyle(fontWeight: FontWeight.w800),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _ReviewRow extends StatelessWidget {
  const _ReviewRow({
    required this.icon,
    required this.title,
    required this.value,
    this.iconColor,
  });

  final IconData icon;
  final String title;
  final String value;
  final Color? iconColor;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Icon(icon, size: 19, color: iconColor ?? theme.colorScheme.onSurfaceVariant),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: theme.textTheme.labelSmall?.copyWith(
                    color: theme.colorScheme.onSurfaceVariant,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                Text(value, style: theme.textTheme.bodyMedium),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _RecentRequestCard extends StatelessWidget {
  const _RecentRequestCard({
    required this.item,
    required this.cardColor,
    required this.isDark,
    required this.onTap,
    this.onCancel,
  });

  final Map<String, dynamic> item;
  final Color cardColor;
  final bool isDark;
  final VoidCallback onTap;
  final VoidCallback? onCancel;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final l10n = AppLocalizations.of(context);
    final isDriver = item['requestMode']?.toString() == 'driver_request';
    final status = item['status']?.toString() ?? '';
    final fee = item['estimatedPriceMinor'] as num?;
    final createdAt = DateTime.tryParse(item['createdAt']?.toString() ?? '');
    final statusColor = switch (status) {
      'delivered' || 'completed' => accountSuccess,
      'cancelled' || 'failed' || 'expired' => accountDanger,
      'assigned' || 'in_transit' || 'picked_up' || 'en_route' => parcelAccent,
      _ => accountMuted,
    };
    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      decoration: BoxDecoration(
        color: cardColor,
        borderRadius: BorderRadius.circular(20),
        boxShadow: [
          BoxShadow(
            color: Colors.black.withValues(alpha: isDark ? 0.24 : 0.05),
            blurRadius: 12,
            offset: const Offset(0, 3),
          ),
        ],
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(20),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Row(
            children: [
              Container(
                width: 42,
                height: 42,
                decoration: BoxDecoration(
                  color: statusColor.withValues(alpha: 0.14),
                  borderRadius: BorderRadius.circular(14),
                ),
                child: Icon(
                  isDriver
                      ? Icons.local_taxi_outlined
                      : Icons.inventory_2_outlined,
                  color: statusColor,
                  size: 20,
                ),
              ),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            isDriver
                                ? l10n.parcelModeDriver
                                : (item['deliveryTypeLabel']?.toString() ??
                                      l10n.parcelModePackage),
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(fontWeight: FontWeight.w800),
                          ),
                        ),
                        const SizedBox(width: 8),
                        StatusPill(label: label(status), color: statusColor),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      '${item['pickupAddressLine'] ?? 'Pickup'} → ${item['dropoffAddressLine'] ?? 'Drop-off'}',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Wrap(
                      spacing: 8,
                      runSpacing: 4,
                      alignment: WrapAlignment.spaceBetween,
                      crossAxisAlignment: WrapCrossAlignment.center,
                      children: [
                        if (createdAt != null)
                          Text(
                            '${createdAt.month}/${createdAt.day} ${createdAt.hour.toString().padLeft(2, '0')}:${createdAt.minute.toString().padLeft(2, '0')}',
                            style: theme.textTheme.labelSmall?.copyWith(
                              color: theme.colorScheme.onSurfaceVariant,
                            ),
                          ),
                        if (fee != null)
                          Text(
                            money(fee, item['currency']?.toString()),
                            style: theme.textTheme.labelMedium?.copyWith(
                              fontWeight: FontWeight.w800,
                              color: parcelAccent,
                            ),
                          ),
                      ],
                    ),
                  ],
                ),
              ),
              if (onCancel != null)
                SizedBox(
                  width: 48,
                  height: 48,
                  child: IconButton(
                    tooltip: 'Cancel request',
                    onPressed: onCancel,
                    icon: const Icon(Icons.close_rounded, size: 20),
                  ),
                ),
            ],
          ),
        ),
      ),
    );
  }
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
    unawaited(_load());
    unawaited(_loadPaymentMethods());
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
    } catch (_) {}
  }

  Future<void> _payAndDispatch() async {
    final method = _selectedPaymentMethod;
    if (method == null || _paymentBusy) return;
    final l10n = AppLocalizations.of(context);
    setState(() {
      _paymentBusy = true;
      _error = null;
    });
    try {
      final payment = asMap(
        await widget.client.post(
          '/v1/payments/parcels/${widget.id}/initiate',
          {'method': method},
          {'Idempotency-Key': _newParcelPaymentKey()},
        ),
      );
      if (method == 'sandbox') {
        final paymentId = payment['id']?.toString();
        if (paymentId == null || paymentId.isEmpty) {
          throw StateError('payment_missing_id');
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
        throw StateError('payment_missing_url');
      }
      final opened = await launchUrl(
        Uri.parse(checkoutUrl),
        mode: LaunchMode.externalApplication,
      );
      if (!opened) throw StateError('payment_open_failed');
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Complete payment securely. Your courier is notified once payment is confirmed.',
          ),
        ),
      );
      await _load();
    } catch (cause) {
      if (mounted) {
        setState(() {
          _error = cause is ApiException
              ? humanizeParcelError(cause, l10n)
              : l10n.parcelPaymentFailedError;
        });
      }
    } finally {
      if (mounted) setState(() => _paymentBusy = false);
    }
  }

  Future<void> _syncPaymentAndLoad() async {
    try {
      await widget.client.post('/v1/payments/parcels/${widget.id}/sync', {});
    } catch (_) {}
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
      } catch (_) {}
      Map<String, dynamic>? tracking;
      if (const {'assigned', 'picked_up', 'in_transit'}.contains(detail['status'])) {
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
      final l10n = AppLocalizations.of(context);
      setState(() {
        _error = humanizeParcelError(cause, l10n);
        _loading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final detail = _detail;
    if (_loading && detail == null) {
      return SizedBox(
        height: 240,
        child: ConnectingLoader(message: l10n.connecting, onRetry: _load),
      );
    }
    if (detail == null) {
      return Padding(
        padding: const EdgeInsets.all(24),
        child: Text(_error ?? l10n.parcelGenericError),
      );
    }
    final isDriver = detail['requestMode']?.toString() == 'driver_request';
    final requiresCode = !isDriver || detail['requiresDeliveryCode'] != false;
    final pickup = asMap(detail['pickup']);
    final dropoff = asMap(detail['dropoff']);
    final recipient = asMap(detail['recipient']);
    final courier = asMap(asMap(_tracking)['courier']);
    final location = asMap(courier['location']);
    final paymentStatus = _paymentState['paymentStatus']?.toString() ?? 'UNPAID';
    final refund = asMap(_paymentState['refund']);
    final refundStatus = _paymentState['refundStatus']?.toString();
    final canPay = detail['status'] == 'quoted' && paymentStatus != 'PAID';
    final code = detail['deliveryCode']?.toString();

    return Padding(
      padding: EdgeInsets.fromLTRB(
        20,
        12,
        20,
        MediaQuery.paddingOf(context).bottom + 24,
      ),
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
          Row(
            children: [
              Expanded(
                child: Text(
                  isDriver ? l10n.parcelModeDriver : l10n.parcelModePackage,
                  style: Theme.of(context).textTheme.titleLarge?.copyWith(
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
              StatusPill(
                label: label(detail['status']?.toString() ?? 'requested'),
                color: parcelAccent,
              ),
            ],
          ),
          const SizedBox(height: 16),
          _detailRow(Icons.trip_origin_rounded, l10n.parcelFrom, pickup['addressLine']?.toString() ?? '—'),
          _detailRow(Icons.location_pin, l10n.parcelTo, dropoff['addressLine']?.toString() ?? '—'),
          if (recipient.isNotEmpty)
            _detailRow(
              Icons.person_outline_rounded,
              isDriver ? 'Contact' : l10n.parcelRecipientTitle,
              [recipient['name'], recipient['phoneE164']]
                  .where((e) => e != null && e.toString().isNotEmpty)
                  .join(' · '),
            ),
          if (!isDriver)
            _detailRow(
              Icons.inventory_2_outlined,
              'Package',
              '${detail['deliveryTypeLabel'] ?? 'Parcel'} · ${detail['packageDescription'] ?? '—'} · ${detail['packageSize'] ?? 'small'}',
            ),
          if (!requiresCode)
            _detailRow(
              Icons.verified_user_outlined,
              'Handoff',
              l10n.parcelNoCodeBadge,
            ),
          if (asList(detail['media']).isNotEmpty) ...[
            const Text('Package photos', style: TextStyle(fontWeight: FontWeight.w700)),
            const SizedBox(height: 8),
            SizedBox(
              height: 100,
              child: ListView(
                scrollDirection: Axis.horizontal,
                children: asList(detail['media'])
                    .map(
                      (item) => _ParcelPhotoPreview(
                        client: widget.client,
                        path: item['url']?.toString() ?? '',
                      ),
                    )
                    .toList(),
              ),
            ),
            const SizedBox(height: 10),
          ],
          _detailRow(
            Icons.payments_outlined,
            l10n.parcelPriceTitle,
            money(detail['estimatedPriceMinor'] as num?, detail['currency']?.toString()),
          ),
          if (refundStatus != null)
            _detailRow(
              Icons.currency_exchange_rounded,
              'Refund',
              '${label(refundStatus)}${refund['amountMinor'] == null ? '' : ' · ${money(refund['amountMinor'] as num?, refund['currency']?.toString() ?? detail['currency']?.toString())}'}',
            ),
          if (canPay) ...[
            const SizedBox(height: 6),
            Card(
              child: Padding(
                padding: const EdgeInsets.all(14),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    Text(
                      paymentStatus == 'PENDING'
                          ? 'Payment is pending'
                          : 'Complete payment to dispatch',
                      style: const TextStyle(fontWeight: FontWeight.w800),
                    ),
                    const SizedBox(height: 8),
                    if (_paymentMethods.isNotEmpty)
                      Wrap(
                        spacing: 8,
                        runSpacing: 8,
                        children: [
                          for (final option in _paymentMethods)
                            _SelectableOptionCard(
                              selected:
                                  option['method']?.toString() ==
                                  _selectedPaymentMethod,
                              icon: parcelPaymentIcon(
                                option['method']?.toString() ?? '',
                              ),
                              label: parcelPaymentLabel(
                                option['method']?.toString() ?? '',
                              ),
                              onTap: _paymentBusy
                                  ? () {}
                                  : () => setState(
                                      () => _selectedPaymentMethod =
                                          option['method']?.toString(),
                                    ),
                            ),
                        ],
                      )
                    else
                      Text(
                        l10n.parcelNoPaymentMethods,
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    const SizedBox(height: 12),
                    SizedBox(
                      height: 50,
                      child: FilledButton.icon(
                        style: FilledButton.styleFrom(
                          backgroundColor: parcelAccent,
                          foregroundColor: Colors.white,
                        ),
                        onPressed:
                            _paymentBusy || _selectedPaymentMethod == null
                            ? null
                            : _payAndDispatch,
                        icon: _paymentBusy
                            ? const SizedBox(
                                width: 18,
                                height: 18,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: Colors.white,
                                ),
                              )
                            : const Icon(Icons.lock_outline_rounded),
                        label: Text(
                          _paymentMethods.isEmpty
                              ? 'Payments unavailable'
                              : paymentStatus == 'PENDING'
                                  ? 'Continue payment'
                                  : 'Pay & dispatch',
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ],
          if (detail['assignedCourier'] != null)
            _detailRow(
              Icons.delivery_dining,
              isDriver ? 'Driver' : 'Courier',
              asMap(detail['assignedCourier'])['displayName']?.toString() ??
                  'Assigned',
            ),
          if (location['latitude'] != null && location['longitude'] != null)
            _detailRow(
              Icons.my_location_rounded,
              'Live location',
              '${(location['latitude'] as num).toStringAsFixed(5)}, ${(location['longitude'] as num).toStringAsFixed(5)}${courier['isFresh'] == true ? '' : ' · last known'}',
            ),
          if (requiresCode && code != null && code.isNotEmpty) ...[
            const SizedBox(height: 14),
            Container(
              padding: const EdgeInsets.all(14),
              decoration: BoxDecoration(
                color: parcelPickupDot.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(18),
              ),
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
                    style: Theme.of(context).textTheme.headlineMedium?.copyWith(
                      letterSpacing: 6,
                      fontWeight: FontWeight.w800,
                      color: parcelPickupDot,
                    ),
                  ),
                  Text(l10n.parcelSuccessWithCode),
                ],
              ),
            ),
          ],
          if (_error != null) ...[
            const SizedBox(height: 10),
            ErrorBanner(message: _error!, onRetry: _load),
          ],
          const SizedBox(height: 12),
          SizedBox(
            height: 48,
            child: OutlinedButton.icon(
              onPressed: _load,
              icon: const Icon(Icons.refresh_rounded),
              label: Text(l10n.refresh),
            ),
          ),
        ],
      ),
    );
  }

  Widget _detailRow(IconData icon, String title, String value) => Padding(
    padding: const EdgeInsets.only(bottom: 12),
    child: Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(icon, size: 20),
        const SizedBox(width: 10),
        SizedBox(
          width: 96,
          child: Text(
            title,
            style: const TextStyle(fontWeight: FontWeight.w700),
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
      if (!snapshot.hasData) {
        return const SizedBox(
          width: 96,
          child: Center(child: CircularProgressIndicator(strokeWidth: 2)),
        );
      }
      if (snapshot.hasError) {
        return const SizedBox(
          width: 96,
          child: Icon(Icons.broken_image_outlined),
        );
      }
      return Padding(
        padding: const EdgeInsets.only(right: 8),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(12),
          child: Image.memory(
            snapshot.data!,
            width: 96,
            height: 96,
            fit: BoxFit.cover,
          ),
        ),
      );
    },
  );
}

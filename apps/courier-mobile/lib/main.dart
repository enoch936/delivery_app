import 'dart:async';
import 'dart:typed_data';
import 'dart:convert';
import 'package:flutter_cache_manager/flutter_cache_manager.dart';
import 'package:crypto/crypto.dart';

import 'package:shared_preferences/shared_preferences.dart';

import 'dart:io';
import 'package:http/http.dart' as http;

import 'package:cached_network_image/cached_network_image.dart';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'delivery_execution_screen.dart';
import 'design/floating_bars.dart';
import 'design/motion.dart';

import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:geolocator/geolocator.dart';
import 'package:maplibre_gl/maplibre_gl.dart';
import 'package:image_picker/image_picker.dart';
import 'package:url_launcher/url_launcher.dart';

import 'app_localizations.dart';
import 'app_realtime.dart';
import 'app_storage.dart';
import 'performance/read_cache.dart';
import 'location_service.dart';
import 'offer_alert.dart';

import 'push_service.dart';
import 'security/app_security.dart';

part 'notifications_screen.dart';

/// Visible connecting state with timeout and retry for courier loading screens.
class CourierConnectingLoader extends StatefulWidget {
  const CourierConnectingLoader({
    super.key,
    this.message = 'Connecting to server…',
    this.timeout = const Duration(seconds: 12),
    this.onRetry,
  });

  final String message;
  final Duration timeout;
  final Future<void> Function()? onRetry;

  @override
  State<CourierConnectingLoader> createState() => _CourierConnectingLoaderState();
}

class _CourierConnectingLoaderState extends State<CourierConnectingLoader> {
  Timer? _timer;
  bool _timedOut = false;

  void _startTimer() {
    _timer?.cancel();
    _timer = Timer(widget.timeout, () {
      if (mounted) setState(() => _timedOut = true);
    });
  }

  @override
  void initState() {
    super.initState();
    _startTimer();
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final muted = Theme.of(context).colorScheme.onSurfaceVariant;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (!_timedOut)
              const SizedBox(
                width: 24,
                height: 24,
                child: CircularProgressIndicator(strokeWidth: 2.5),
              )
            else
              Icon(Icons.wifi_tethering, color: muted, size: 32),
            const SizedBox(height: 14),
            Text(
              _timedOut
                  ? '${widget.message} Taking longer than usual.'
                  : widget.message,
              textAlign: TextAlign.center,
              style: TextStyle(color: muted),
            ),
            if (_timedOut && widget.onRetry != null) ...[
              const SizedBox(height: 14),
              FilledButton.icon(
                onPressed: () async {
                  setState(() => _timedOut = false);
                  await widget.onRetry?.call();
                  if (mounted) _startTimer();
                },
                icon: const Icon(Icons.refresh),
                label: const Text('Retry'),
              ),
            ],
          ],
        ),
      ),
    );
  }
}
const String _apiBaseUrlEnv = String.fromEnvironment('API_BASE_URL');
const String _apiCertPinsEnv = String.fromEnvironment('API_CERT_SHA256_PINS');
const String _defaultApiBaseUrl =
    'https://delivery-app-api-v2i0.onrender.com/api';
String get apiBaseUrl {
  if (_apiBaseUrlEnv.isNotEmpty) return _apiBaseUrlEnv;
  if (kDebugMode) return 'http://localhost:3000/api';
  return _defaultApiBaseUrl;
}
bool get hasApiBaseUrl => apiBaseUrl.trim().isNotEmpty;
Set<String> get _configuredApiCertPins => _apiCertPinsEnv
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .where((e) => e.isNotEmpty)
    .toSet();

String? resolveMediaUrl(String? value) {
  final raw = value?.trim();
  if (raw == null || raw.isEmpty) return null;
  if (raw.startsWith('http://') || raw.startsWith('https://')) return raw;
  final base = apiBaseUrl.replaceAll(RegExp(r'/+$'), '');
  if (base.isEmpty) return null;
  return '$base${raw.startsWith('/') ? raw : '/$raw'}';
}

final scaffoldMessengerKey = GlobalKey<ScaffoldMessengerState>();

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final storage = await AppStorage.open();
  final client = ApiClient(storage);
  await client.restoreSession();
  await client.startSync();
  final push = PushService(
    app: 'courier',
    post: client.post,
    delete: client.delete,
    hasSession: () => client.session != null,
    messengerKey: scaffoldMessengerKey,
  );
  runApp(CourierApp(client: client, storage: storage, push: push));
  unawaited(client.warmUp());
  unawaited(push.initialize());
}

class CourierApp extends StatefulWidget {
  const CourierApp({
    super.key,
    required this.client,
    required this.storage,
    required this.push,
  });

  final ApiClient client;
  final AppStorage storage;
  final PushService push;

  @override
  State<CourierApp> createState() => _CourierAppState();
}

class _CourierAppState extends State<CourierApp> {
  Locale? _locale;
  ThemeMode _themeMode = ThemeMode.light;
  bool _highContrast = false;
  final GlobalKey<NavigatorState> _navKey = GlobalKey<NavigatorState>();
  bool _securityWarned = false;

  @override
  void initState() {
    super.initState();
    final code = widget.storage.localeCode;
    if (code != null && code.isNotEmpty) _locale = Locale(code);
    _themeMode = _themeModeFromCode(widget.storage.themeModeCode);
    _highContrast = widget.storage.highContrast;
    WidgetsBinding.instance.addPostFrameCallback((_) => _warnSecurityOnce());
  }

  Future<void> _warnSecurityOnce() async {
    if (_securityWarned) return;
    _securityWarned = true;
    final ctx = _navKey.currentContext;
    if (ctx == null || !ctx.mounted) return;
    await AppSecurity.warnIfUnsafe(ctx, action: 'use courier account features');
  }

  void _changeLocale(String code) {
    setState(() => _locale = Locale(code));
    unawaited(widget.storage.setLocaleCode(code));
  }

  void _changeThemeMode(ThemeMode mode) {
    setState(() => _themeMode = mode);
    unawaited(widget.storage.setThemeModeCode(_themeModeToCode(mode)));
  }

  void _changeHighContrast(bool enabled) {
    setState(() => _highContrast = enabled);
    unawaited(widget.storage.setHighContrast(enabled));
  }

  static ThemeMode _themeModeFromCode(String? code) {
    switch (code) {
      case 'dark':
        return ThemeMode.dark;
      case 'system':
        return ThemeMode.system;
      case 'light':
      default:
        return ThemeMode.light;
    }
  }

  static String _themeModeToCode(ThemeMode mode) {
    switch (mode) {
      case ThemeMode.light:
        return 'light';
      case ThemeMode.dark:
        return 'dark';
      case ThemeMode.system:
        return 'system';
    }
  }

  @override
  Widget build(BuildContext context) {
    const canvas = Color(0xFFF6F6F2);
    final high = _highContrast;
    final lightCanvas = high ? Colors.white : canvas;
    final darkCanvas = high ? Colors.black : const Color(0xFF141A16);
    final scheme = high
        ? const ColorScheme.light(
            primary: Color(0xFF003B22),
            onPrimary: Colors.white,
            secondary: Color(0xFF004D2F),
            onSecondary: Colors.white,
            surface: Colors.white,
            onSurface: Color(0xFF0A0F0C),
            outline: Color(0xFF0A0F0C),
            outlineVariant: Color(0xFF425049),
            error: Color(0xFF9B1C1C),
            onError: Colors.white,
          )
        : ColorScheme.fromSeed(
            seedColor: const Color(0xFF2F6B4F),
            brightness: Brightness.light,
            surface: canvas,
          );
    final darkScheme = high
        ? const ColorScheme.dark(
            primary: Color(0xFF8CF2B0),
            onPrimary: Colors.black,
            secondary: Color(0xFFB5F5CE),
            onSecondary: Colors.black,
            surface: Colors.black,
            onSurface: Colors.white,
            outline: Colors.white,
            outlineVariant: Color(0xFFB0BDB5),
            error: Color(0xFFFFB4AB),
            onError: Colors.black,
          )
        : ColorScheme.fromSeed(
            seedColor: const Color(0xFF2F6B4F),
            brightness: Brightness.dark,
            surface: const Color(0xFF141A16),
          );
    final textTheme = const TextTheme(
      headlineSmall: TextStyle(fontSize: 26, fontWeight: FontWeight.w700),
      titleLarge: TextStyle(fontSize: 22, fontWeight: FontWeight.w700),
      titleMedium: TextStyle(fontSize: 18, fontWeight: FontWeight.w600),
      titleSmall: TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
      bodyMedium: TextStyle(fontSize: 16, height: 1.4),
      bodySmall: TextStyle(fontSize: 14, height: 1.4),
      labelLarge: TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
      labelSmall: TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
    );
    final lightBorder = BorderSide(
      color: high ? const Color(0xFF0A0F0C) : const Color(0xFFD9D5C7),
      width: high ? 2 : 1,
    );
    final darkBorder = BorderSide(
      color: high ? Colors.white : const Color(0xFF33403A),
      width: high ? 2 : 1,
    );
    return MaterialApp(
      title: 'delivery_app courier',
      debugShowCheckedModeBanner: false,
      locale: _locale,
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      themeMode: _themeMode,
      darkTheme: ThemeData(
        useMaterial3: true,
        colorScheme: darkScheme,
        scaffoldBackgroundColor: darkCanvas,
        textTheme: textTheme,
        appBarTheme: AppBarTheme(
          backgroundColor: darkCanvas,
          surfaceTintColor: Colors.transparent,
          elevation: 0,
          titleTextStyle: TextStyle(
            color: high ? Colors.white : const Color(0xFFEAF1EB),
            fontSize: 22,
            fontWeight: FontWeight.w700,
            letterSpacing: -0.6,
          ),
        ),
        cardTheme: CardThemeData(
          color: high ? Colors.black : Colors.transparent,
          surfaceTintColor: Colors.transparent,
          elevation: 0,
          margin: EdgeInsets.zero,
          shape: RoundedRectangleBorder(
            borderRadius: const BorderRadius.all(Radius.circular(16)),
            side: high ? darkBorder : BorderSide.none,
          ),
        ),
        inputDecorationTheme: InputDecorationTheme(
          filled: true,
          fillColor: high ? Colors.black : const Color(0xFF171E19),
          border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(12),
            borderSide: darkBorder,
          ),
          enabledBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(12),
            borderSide: darkBorder,
          ),
        ),
        filledButtonTheme: FilledButtonThemeData(
          style: FilledButton.styleFrom(
            minimumSize: const Size(0, 56),
            textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(12),
            ),
          ),
        ),
        outlinedButtonTheme: OutlinedButtonThemeData(
          style: OutlinedButton.styleFrom(
            side: darkBorder,
            minimumSize: const Size(0, 56),
            textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(12),
            ),
          ),
        ),
        textButtonTheme: TextButtonThemeData(
          style: TextButton.styleFrom(
            minimumSize: const Size(0, 56),
            textStyle: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
          ),
        ),
        iconButtonTheme: IconButtonThemeData(
          style: IconButton.styleFrom(minimumSize: const Size(56, 56)),
        ),
        listTileTheme: const ListTileThemeData(minVerticalPadding: 10),
      ),
      theme: ThemeData(
        useMaterial3: true,
        colorScheme: scheme,
        scaffoldBackgroundColor: lightCanvas,
        textTheme: textTheme,
        appBarTheme: AppBarTheme(
          backgroundColor: lightCanvas,
          surfaceTintColor: Colors.transparent,
          elevation: 0,
          titleTextStyle: TextStyle(
            color: high ? Colors.black : const Color(0xFF20261F),
            fontSize: 22,
            fontWeight: FontWeight.w700,
            letterSpacing: -0.6,
          ),
        ),
        cardTheme: CardThemeData(
          color: high ? Colors.white : Colors.transparent,
          surfaceTintColor: Colors.transparent,
          elevation: 0,
          margin: EdgeInsets.zero,
          shape: RoundedRectangleBorder(
            borderRadius: const BorderRadius.all(Radius.circular(16)),
            side: high ? lightBorder : BorderSide.none,
          ),
        ),
        inputDecorationTheme: InputDecorationTheme(
          filled: true,
          fillColor: Colors.white,
          border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(12),
            borderSide: lightBorder,
          ),
          enabledBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(12),
            borderSide: lightBorder,
          ),
        ),
        filledButtonTheme: FilledButtonThemeData(
          style: FilledButton.styleFrom(
            backgroundColor: high ? Colors.black : const Color(0xFF1E2A24),
            foregroundColor: Colors.white,
            minimumSize: const Size(0, 56),
            textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(12),
            ),
          ),
        ),
        outlinedButtonTheme: OutlinedButtonThemeData(
          style: OutlinedButton.styleFrom(
            foregroundColor: high ? Colors.black : const Color(0xFF20261F),
            side: lightBorder,
            minimumSize: const Size(0, 56),
            textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w700),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(12),
            ),
          ),
        ),
        textButtonTheme: TextButtonThemeData(
          style: TextButton.styleFrom(
            minimumSize: const Size(0, 56),
            textStyle: const TextStyle(fontSize: 15, fontWeight: FontWeight.w700),
          ),
        ),
        iconButtonTheme: IconButtonThemeData(
          style: IconButton.styleFrom(minimumSize: const Size(56, 56)),
        ),
        listTileTheme: const ListTileThemeData(minVerticalPadding: 10),
      ),
      builder: (context, child) => MediaQuery(
        data: MediaQuery.of(context).copyWith(
          textScaler: const TextScaler.linear(1.08),
        ),
        child: ScaffoldMessenger(
          key: scaffoldMessengerKey,
          child: child ?? const SizedBox.shrink(),
        ),
      ),
      home: CourierGate(
        client: widget.client,
        push: widget.push,
        onLocaleChanged: _changeLocale,
        themeMode: _themeMode,
        onThemeModeChanged: _changeThemeMode,
        highContrast: _highContrast,
        onHighContrastChanged: _changeHighContrast,
      ),
    );
  }
}

class Session {
  Session({
    required this.accessToken,
    required this.refreshToken,
    required this.user,
  });

  final String accessToken;
  final String refreshToken;
  final Map<String, dynamic> user;

  factory Session.fromJson(Map<String, dynamic> json) => Session(
    accessToken: json['accessToken'] as String,
    refreshToken: json['refreshToken'] as String,
    user: asMap(json['user']),
  );

  Map<String, dynamic> toJson() => {
    'accessToken': accessToken,
    'refreshToken': refreshToken,
    'user': user,
  };
}

String apiErrorMessage(dynamic body, int status) {
  if (body is Map) {
    final error = body['error'];
    if (error is Map) {
      final details = error['details'];
      if (details is List && details.isNotEmpty) {
        return details.map((item) => item.toString()).join(', ');
      }
      if (details is String && details.trim().isNotEmpty) return details;
      final message = error['message'];
      if (message is List && message.isNotEmpty) {
        return message.map((item) => item.toString()).join(', ');
      }
      if (message != null) return message.toString();
    }
    final message = body['message'];
    if (message is List && message.isNotEmpty) {
      return message.map((item) => item.toString()).join(', ');
    }
    if (message != null) return message.toString();
  }
  return 'Request failed ($status)';
}

class ApiException implements Exception {
  ApiException(this.message, [this.statusCode = 0]);
  final String message;
  final int statusCode;

  @override
  String toString() => message;
}

enum ConnectionStateLabel { connecting, connected, disconnected }

class ApiClient {
  ApiClient(this.storage);

  final HttpClient _http = HttpClient();
  final AppStorage storage;
  final CourierReadCache _readCache = CourierReadCache();
  final ValueNotifier<int> pendingSync = ValueNotifier(0);
  final ValueNotifier<int> rejectedSync = ValueNotifier(0);
  final ValueNotifier<ConnectionStateLabel> connectionState =
      ValueNotifier<ConnectionStateLabel>(ConnectionStateLabel.connecting);
  final ValueNotifier<DateTime?> lastLocationSync = ValueNotifier(null);
  late final CourierRealtimeService realtime = CourierRealtimeService(
    apiBaseUrl: () => apiBaseUrl,
    accessToken: () => accessToken,
    fetchSnapshot: () async => asMap(await get('/v1/realtime/snapshot')),
  );
  Session? session;
  bool _flushing = false;
  bool offline = false;

  String get _cacheAccountKey {
    final user = session?.user;
    final id = user?['id']?.toString() ?? user?['userId']?.toString();
    if (id != null && id.trim().isNotEmpty) return id.trim();
    return 'anon';
  }
  bool _warmedUp = false;

  Future<void> warmUp() async {
    if (_warmedUp) return;
    connectionState.value = ConnectionStateLabel.connecting;
    for (var attempt = 0; attempt < 3; attempt++) {
      try {
        final request = await _http
            .getUrl(Uri.parse('$apiBaseUrl/health/live'))
            .timeout(const Duration(seconds: 10));
        final response = await request.close().timeout(const Duration(seconds: 10));
        await response.drain<void>();
        if (response.statusCode >= 200 && response.statusCode < 300) {
          _warmedUp = true;
          offline = false;
          connectionState.value = ConnectionStateLabel.connected;
          return;
        }
      } catch (_) {}
      if (attempt < 2) {
        await Future<void>.delayed(Duration(milliseconds: 500 << attempt));
      }
    }
    connectionState.value = ConnectionStateLabel.disconnected;
  }

  Future<dynamic> get(String path) => _send('GET', path);

  Future<dynamic> post(
    String path, [
    Object? body,
    Map<String, String>? headers,
  ]) => _send('POST', path, body: body, headers: headers);

  Future<dynamic> put(String path, [Object? body]) =>
      _send('PUT', path, body: body);

  Future<dynamic> patch(String path, [Object? body]) =>
      _send('PATCH', path, body: body);

  Future<dynamic> delete(String path) => _send('DELETE', path);
  Map<String, String>? mediaHeadersForUrl(String? url) {
    final value = url?.trim();
    if (value == null || value.isEmpty) return null;
    final base = apiBaseUrl.trim().replaceAll(RegExp(r'/+$'), '');
    final isApi = (base.isNotEmpty && value.startsWith('/')) || value.contains('/v1/social/media/') || value.contains('/v1/conversations/media/');
    if (!isApi) return null;
    final headers = <String, String>{};
    final device = storage.ensureDeviceId();
    if (device.isNotEmpty) headers['x-device-id'] = device;
    final token = session?.accessToken;
    if (token != null && token.isNotEmpty) headers['authorization'] = 'Bearer $token';
    return headers;
  }

  Future<Map<String, dynamic>> uploadSocialMediaBytes({
    required String fileName,
    required List<int> bytes,
    required String contentType,
    void Function(int sent, int total)? onProgress,
  }) async {
    final checksum = sha256.convert(bytes).toString();
    final started = asMap(await _send('POST', '/v1/social/media/uploads', body: {
      'fileName': fileName,
      'contentType': contentType,
      'sizeBytes': bytes.length,
      'checksumSha256': checksum,
    }));
    final uploadId = started['uploadId']?.toString();
    final chunkSize = (started['chunkSizeBytes'] as num?)?.toInt() ?? (512 * 1024);
    if (uploadId == null || uploadId.isEmpty) throw ApiException('Upload could not be started.', 0);
    final total = bytes.length;
    var offset = 0;
    var chunkIndex = 0;
    while (offset < total) {
      final end = (offset + chunkSize) > total ? total : (offset + chunkSize);
      final chunk = bytes.sublist(offset, end);
      await _send('POST', '/v1/social/media/uploads/$uploadId/chunks/$chunkIndex', body: {
        'dataBase64': base64Encode(chunk),
        'checksumSha256': sha256.convert(chunk).toString(),
      });
      offset = end;
      chunkIndex += 1;
      onProgress?.call(offset, total);
    }
    final completed = asMap(await _send('POST', '/v1/social/media/uploads/$uploadId/complete'));
    return { ...completed, 'uploadId': uploadId, 'contentType': contentType, 'fileName': fileName, 'sizeBytes': total };
  }

  Future<Map<String, dynamic>> uploadChatAttachment({
    required String fileName,
    required List<int> bytes,
    required String contentType,
    void Function(int sent, int total)? onProgress,
  }) async {
    const maxBytes = 10 * 1024 * 1024;
    if (bytes.isEmpty) throw ApiException('"$fileName" is empty. Choose a non-empty file.', 400);
    if (bytes.length > maxBytes) {
      final mb = (bytes.length / (1024 * 1024)).toStringAsFixed(1);
      throw ApiException('"$fileName" is $mb MB. Chat attachments must be 10 MB or smaller.', 400);
    }
    final checksum = sha256.convert(bytes).toString();
    final started = asMap(await _send('POST', '/v1/conversations/media/uploads', body: {
      'fileName': fileName,
      'contentType': contentType,
      'sizeBytes': bytes.length,
      'checksumSha256': checksum,
    }));
    final uploadId = started['uploadId']?.toString();
    final chunkSize = (started['chunkSizeBytes'] as num?)?.toInt() ?? (512 * 1024);
    if (uploadId == null || uploadId.isEmpty) throw ApiException('Upload could not be started. Please try again.', 0);
    final total = bytes.length;
    var offset = 0;
    var chunkIndex = 0;
    while (offset < total) {
      final end = (offset + chunkSize) > total ? total : (offset + chunkSize);
      final chunk = bytes.sublist(offset, end);
      await _send('POST', '/v1/conversations/media/uploads/$uploadId/chunks/$chunkIndex', body: {
        'dataBase64': base64Encode(chunk),
        'checksumSha256': sha256.convert(chunk).toString(),
      });
      offset = end;
      chunkIndex += 1;
      onProgress?.call(offset, total);
    }
    final completed = asMap(await _send('POST', '/v1/conversations/media/uploads/$uploadId/complete'));
    return { ...completed, 'uploadId': uploadId, 'contentType': contentType, 'fileName': fileName, 'sizeBytes': total };
  }

  Future<Uint8List> getBytes(String path, {Duration timeout = const Duration(seconds: 30)}) async {
    await _verifyCertPinIfConfigured();
    final uri = Uri.parse('$_requiredApiBaseUrl$path');
    final request = await _http.getUrl(uri);
    final token = session?.accessToken;
    if (token != null && token.isNotEmpty) request.headers.set('authorization', 'Bearer $token');
    final device = storage.ensureDeviceId();
    if (device.isNotEmpty) request.headers.set('x-device-id', device);
    final response = await request.close().timeout(timeout);
    final builder = BytesBuilder(copy: false);
    await for (final chunk in response) {
      builder.add(chunk);
    }
    final bytes = builder.takeBytes();
    if (response.statusCode >= 200 && response.statusCode < 300) return Uint8List.fromList(bytes);
    String message = 'Request failed.';
    try {
      final decoded = jsonDecode(utf8.decode(bytes));
      message = _message(decoded, response.statusCode);
    } catch (_) {}
    throw ApiException(message, response.statusCode);
  }

  String? get accessToken => session?.accessToken;

  Future<void> restoreSession() async {
    final json = await storage.readSession();
    if (json != null) {
      try {
        session = Session.fromJson(json);
      } catch (_) {
        await storage.clearSession();
      }
    }
    pendingSync.value = (await storage.queue()).length;
    rejectedSync.value = (await storage.rejectedQueue()).length;
    lastLocationSync.value = await storage.readLastLocationSync();
    if (session != null) realtime.start();
  }

  Future<void> startSync() async {
    pendingSync.value = (await storage.queue()).length;
    final initialConnectivity = await Connectivity().checkConnectivity();
    _updateConnectivity(initialConnectivity);
    Connectivity().onConnectivityChanged.listen((results) {
      _updateConnectivity(results);
    });
    await flushQueue();
  }

  void _updateConnectivity(List<ConnectivityResult> results) {
    final online = results.any((result) => result != ConnectivityResult.none);
    offline = !online;
    connectionState.value = online
        ? ConnectionStateLabel.connected
        : ConnectionStateLabel.disconnected;
    if (online) unawaited(flushQueue());
  }

  Future<dynamic> postQueued(
    String path, [
    Object? body,
    Map<String, String>? headers,
  ]) async {
    if (path.startsWith('/v1/courier/deliveries/')) {
      final queued = (await storage.queue()).where(
        (item) => item.method == 'POST' && item.path == path,
      );
      if (queued.isNotEmpty) {
        return {'queued': true, 'operationId': queued.first.id};
      }
    }
    final operationId = headers?['idempotency-key'] ?? storage.newOperationId();
    final operationHeaders = {...?headers, 'idempotency-key': operationId};
    try {
      return await post(path, body, operationHeaders);
    } on ApiException catch (error) {
      if (error.statusCode != 0) rethrow;
      await storage.enqueue(
        method: 'POST',
        path: path,
        body: body,
        headers: operationHeaders,
        operationId: operationId,
      );
      pendingSync.value = (await storage.queue()).length;
      rejectedSync.value = (await storage.rejectedQueue()).length;
      return {'queued': true};
    }
  }

  Future<dynamic> putQueued(String path, [Object? body]) async {
    final operationId = storage.newOperationId();
    try {
      return await _send(
        'PUT',
        path,
        body: body,
        headers: {'idempotency-key': operationId},
      );
    } on ApiException catch (error) {
      if (error.statusCode != 0) rethrow;
      await storage.enqueue(
        method: 'PUT',
        path: path,
        body: body,
        headers: {'idempotency-key': operationId},
        operationId: operationId,
      );
      pendingSync.value = (await storage.queue()).length;
      return {'queued': true};
    }
  }

  Future<int> flushQueue() async {
    if (_flushing || session == null) return (await storage.queue()).length;
    _flushing = true;
    try {
      for (final item in await storage.queue()) {
        try {
          await _send(
            item.method,
            item.path,
            body: item.body,
            headers: item.headers,
          );
          await storage.removeQueued(item.id);
          if (item.path == '/v1/courier/location') {
            final syncedAt = DateTime.now();
            lastLocationSync.value = syncedAt;
            await storage.saveLastLocationSync(syncedAt);
          }
        } on ApiException catch (error) {
          final permanent =
              error.statusCode >= 400 &&
              error.statusCode < 500 &&
              error.statusCode != 408 &&
              error.statusCode != 429;
          if (permanent) {
            await storage.rejectQueued(item.id, error.message);
            continue;
          }
          break;
        } catch (_) {
          break;
        }
      }
      final queue = await storage.queue();
      pendingSync.value = queue.length;
      rejectedSync.value = (await storage.rejectedQueue()).length;
      return pendingSync.value;
    } finally {
      _flushing = false;
    }
  }

  bool _certPinChecked = false;

  Future<void> _verifyCertPinIfConfigured() async {
    final pins = _configuredApiCertPins;
    if (pins.isEmpty || _certPinChecked) return;
    final uri = Uri.parse(_requiredApiBaseUrl);
    if (uri.scheme != 'https') {
      if (kDebugMode) {
        _certPinChecked = true;
        return;
      }
      throw ApiException('Secure connection required.', 0);
    }
    final socket = await SecureSocket.connect(
      uri.host,
      uri.hasPort ? uri.port : 443,
      timeout: const Duration(seconds: 10),
      onBadCertificate: (_) => false,
    );
    try {
      final cert = socket.peerCertificate;
      final der = cert?.der;
      if (der == null) throw ApiException('Secure connection could not be verified.', 0);
      final digest = sha256.convert(der);
      final hex = digest.toString().toLowerCase();
      final b64 = base64Encode(digest.bytes);
      final ok = pins.contains(hex) || pins.contains(b64.toLowerCase()) || pins.contains('sha256/$b64'.toLowerCase()) || pins.contains('sha256/$hex');
      if (!ok) {
        throw ApiException('Secure connection check failed. Please update the official app.', 0);
      }
      _certPinChecked = true;
    } finally {
      socket.destroy();
    }
  }

  String get _requiredApiBaseUrl {
    final base = apiBaseUrl.trim();
    if (base.isEmpty) {
      throw ApiException(
        kDebugMode
            ? 'API_BASE_URL is missing. Run with --dart-define=API_BASE_URL=http://localhost:3000/api'
            : 'This app build is not configured correctly. Please update or reinstall the official app.',
        0,
      );
    }
    return base;
  }

  Future<dynamic> _send(
    String method,
    String path, {
    Object? body,
    Map<String, String>? headers,
    bool auth = true,
    bool retry = true,
  }) async {
    final ttl = method.toUpperCase() == 'GET'
        ? courierReadCacheTtlForPath(path)
        : Duration.zero;
    if (method.toUpperCase() == 'GET' && ttl > Duration.zero) {
      final cached = await _readCache.readFresh(_cacheAccountKey, path, ttl);
      if (cached != null) {
        offline = false;
        connectionState.value = ConnectionStateLabel.connected;
        return cached;
      }
    }

    final maxAttempts = method == 'GET' ? 3 : 1;
    for (var attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await _verifyCertPinIfConfigured();
      final request = await _http
          .openUrl(
            method,
            Uri.parse('$_requiredApiBaseUrl$path'),
          )
          .timeout(const Duration(seconds: 20));
      final hasBody = body != null;
      if (hasBody) request.headers.contentType = ContentType.json;
      if (headers != null) headers.forEach(request.headers.set);
      if (auth && session != null) {
        request.headers.set('authorization', 'Bearer ${session!.accessToken}');
      }
      if (hasBody) request.write(jsonEncode(body));
      final response = await request.close().timeout(const Duration(seconds: 20));
      final text = await utf8.decoder.bind(response).join().timeout(const Duration(seconds: 20));
      dynamic decoded;
      if (text.isNotEmpty) {
        try {
          decoded = jsonDecode(text);
        } catch (_) {
          decoded = text;
        }
      }
      if (response.statusCode >= 200 && response.statusCode < 300) {
        offline = false;
        connectionState.value = ConnectionStateLabel.connected;
        if (method == 'GET' &&
            path.startsWith('/v1/') &&
            !path.contains('/auth/')) {
          await storage.cacheResponse(path, decoded);
          if (courierReadCacheTtlForPath(path) > Duration.zero) {
            await _readCache.write(_cacheAccountKey, path, decoded);
          } else {
            // Keep a non-TTL fallback copy coherent for offline reads.
            await _readCache.write(_cacheAccountKey, path, decoded);
          }
        } else if (method.toUpperCase() != 'GET') {
          await _readCache.invalidateForMutation(_cacheAccountKey, method, path);
        }
        return decoded;
      }
      if (response.statusCode == 401 && auth && retry) {
        if (await _refresh()) {
          return await _send(
            method,
            path,
            body: body,
            headers: headers,
            retry: false,
          );
        }
        session = null;
        realtime.stop();
        await _readCache.clear();
        await storage.clearSession();
      }
      if (response.statusCode >= 500 &&
          method == 'GET' &&
          attempt < maxAttempts - 1) {
        await Future<void>.delayed(Duration(milliseconds: 400 << attempt));
        continue;
      }
      throw ApiException(
        _message(decoded, response.statusCode),
        response.statusCode,
      );
    } on SocketException catch (error) {
      if (method == 'GET' && attempt < maxAttempts - 1) {
        await Future<void>.delayed(Duration(milliseconds: 400 << attempt));
        continue;
      }
      return _networkFailure(method, path, error.message);
    } on HttpException catch (error) {
      if (method == 'GET' && attempt < maxAttempts - 1) {
        await Future<void>.delayed(Duration(milliseconds: 400 << attempt));
        continue;
      }
      return _networkFailure(method, path, error.message);
    } on TimeoutException {
      if (method == 'GET' && attempt < maxAttempts - 1) {
        await Future<void>.delayed(Duration(milliseconds: 400 << attempt));
        continue;
      }
      return _networkFailure(method, path, 'The request timed out.');
    }
    }
    throw ApiException('You are offline. The request failed.', 0);
  }

  Future<dynamic> _networkFailure(
    String method,
    String path,
    String message,
  ) async {
    offline = true;
    connectionState.value = ConnectionStateLabel.disconnected;
    if (method == 'GET') {
      final cached = await _readCache.readAny(_cacheAccountKey, path);
      if (cached != null) return cached;
      final legacy = await storage.readCachedResponse(path);
      if (legacy != null) return legacy;
    }
    throw ApiException('You are offline. $message', 0);
  }

  Future<void> cacheGetResponse(String path, dynamic value) async {
    await storage.cacheResponse(path, value);
    await _readCache.write(_cacheAccountKey, path, value);
  }

  Future<bool> _refresh() async {
    final current = session;
    if (current == null) return false;
    try {
      final result = await _send(
        'POST',
        '/v1/auth/refresh',
        body: {'refreshToken': current.refreshToken},
        auth: false,
        retry: false,
      );
      session = Session.fromJson(asMap(result));
      await storage.saveSession(session!.toJson());
      realtime.start();
      return true;
    } catch (_) {
      return false;
    }
  }

  String _message(dynamic body, int status) => apiErrorMessage(body, status);

  Future<Map<String, dynamic>> requestOtp(String phone) async {
    final result = await _send(
      'POST',
      '/v1/auth/otp/request',
      body: {'phoneE164': phone},
      auth: false,
    );
    return asMap(result);
  }

  Future<Session> verifyOtp(
    String phone,
    String code,
    String challengeId,
  ) async {
    final result = await _send(
      'POST',
      '/v1/auth/otp/verify',
      body: {'phoneE164': phone, 'code': code, 'challengeId': challengeId},
      auth: false,
    );
    session = Session.fromJson(asMap(result));
    await storage.saveSession(session!.toJson());
    realtime.start();
    return session!;
  }

  Future<void> signOut() async {
    final current = session;
    session = null;
    realtime.stop();
    await _readCache.clear();
    await storage.clearSensitiveData();
    pendingSync.value = 0;
    rejectedSync.value = 0;
    lastLocationSync.value = null;
    if (current == null) return;
    try {
      await _send(
        'POST',
        '/v1/auth/logout',
        body: {'refreshToken': current.refreshToken},
        auth: false,
        retry: false,
      );
    } catch (_) {
      // Local credentials are discarded even when the server session expired.
    }
  }

  void dispose() {
    unawaited(storage.clearSensitiveData());
    pendingSync.value = 0;
    rejectedSync.value = 0;
    lastLocationSync.value = null;
    _http.close(force: true);
  }
}

Map<String, dynamic> asMap(dynamic value) {
  if (value is Map<String, dynamic>) return value;
  if (value is Map) return Map<String, dynamic>.from(value);
  return <String, dynamic>{};
}

List<Map<String, dynamic>> asList(dynamic value) {
  if (value is! List) return <Map<String, dynamic>>[];
  return value.map(asMap).toList();
}

String money(num? minor, [String? currency]) {
  final value = (minor ?? 0) / 100;
  final parts = value.toStringAsFixed(2).split('.');
  final whole = parts[0].replaceAllMapped(
    RegExp(r'(\d)(?=(\d{3})+(?!\d))'),
    (match) => '${match[1]},',
  );
  return '$whole.${parts[1]} ${currency ?? 'ETB'}';
}

String label(String? value) {
  if (value == null || value.isEmpty) return '—';
  return value
      .toLowerCase()
      .split('_')
      .map(
        (word) =>
            word.isEmpty ? word : word[0].toUpperCase() + word.substring(1),
      )
      .join(' ');
}

String shortDate(String? value) {
  if (value == null) return '—';
  final date = DateTime.tryParse(value)?.toLocal();
  if (date == null) return '—';
  return '${date.day}/${date.month}/${date.year} ${date.hour.toString().padLeft(2, '0')}:${date.minute.toString().padLeft(2, '0')}';
}

class CourierGate extends StatefulWidget {
  const CourierGate({
    super.key,
    required this.client,
    required this.push,
    required this.onLocaleChanged,
    required this.themeMode,
    required this.onThemeModeChanged,
    required this.highContrast,
    required this.onHighContrastChanged,
  });

  final ApiClient client;
  final PushService push;
  final ValueChanged<String> onLocaleChanged;
  final ThemeMode themeMode;
  final ValueChanged<ThemeMode> onThemeModeChanged;
  final bool highContrast;
  final ValueChanged<bool> onHighContrastChanged;

  @override
  State<CourierGate> createState() => _CourierGateState();
}

class _CourierGateState extends State<CourierGate> {
  @override
  void initState() {
    super.initState();
    if (widget.client.session != null) {
      unawaited(widget.push.registerForSession());
      unawaited(widget.client.flushQueue());
    }
  }

  void _signedIn() {
    setState(() {});
    unawaited(widget.push.registerForSession());
    unawaited(widget.client.flushQueue());
  }

  Future<void> _signedOut() async {
    await widget.push.unregister();
    await widget.client.signOut();
    if (mounted) setState(() {});
  }

  @override
  Widget build(BuildContext context) {
    if (widget.client.session == null) {
      return LoginScreen(client: widget.client, onSignedIn: _signedIn);
    }
    return CourierHome(
      client: widget.client,
      push: widget.push,
      onSignedOut: _signedOut,
      onLocaleChanged: widget.onLocaleChanged,
      themeMode: widget.themeMode,
      onThemeModeChanged: widget.onThemeModeChanged,
      highContrast: widget.highContrast,
      onHighContrastChanged: widget.onHighContrastChanged,
    );
  }
}

class LoginScreen extends StatefulWidget {
  const LoginScreen({
    super.key,
    required this.client,
    required this.onSignedIn,
  });

  final ApiClient client;
  final VoidCallback onSignedIn;

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  final phoneController = TextEditingController();
  final codeController = TextEditingController();
  String? challengeId;
  bool busy = false;
  bool connecting = false;
  String? error;

  @override
  void dispose() {
    phoneController.dispose();
    codeController.dispose();
    super.dispose();
  }

  Future<void> sendCode() async {
    setState(() {
      busy = true;
      connecting = true;
      error = null;
    });
    try {
      await widget.client.warmUp();
      if (!mounted) return;
      setState(() => connecting = false);
      final challenge = await widget.client.requestOtp(
        phoneController.text.trim(),
      );
      setState(() => challengeId = challenge['challengeId'] as String?);
    } catch (cause) {
      setState(() => error = cause.toString());
    } finally {
      if (mounted) {
        setState(() {
          busy = false;
          connecting = false;
        });
      }
    }
  }

  Future<void> verify() async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await widget.client.verifyOtp(
        phoneController.text.trim(),
        codeController.text.trim(),
        challengeId!,
      );
      widget.onSignedIn();
    } catch (cause) {
      setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final l10n = AppLocalizations.of(context);
    return Scaffold(
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(24, 60, 24, 32),
          children: [
            Container(
              width: 54,
              height: 54,
              decoration: const BoxDecoration(
                color: Color(0xFF2F6B4F),
                borderRadius: BorderRadius.only(
                  topLeft: Radius.circular(27),
                  topRight: Radius.circular(27),
                  bottomLeft: Radius.circular(27),
                  bottomRight: Radius.circular(6),
                ),
              ),
              child: const Icon(
                Icons.delivery_dining,
                color: Colors.white,
                size: 30,
              ),
            ),
            const SizedBox(height: 28),
            Text(
              l10n.courierSignInTitle,
              style: theme.textTheme.displaySmall?.copyWith(
                fontWeight: FontWeight.w800,
                letterSpacing: -1.6,
                height: 1.02,
              ),
            ),
            const SizedBox(height: 14),
            Text(
              challengeId == null
                  ? l10n.courierSignInSubtitle
                  : l10n.enterCodeTo(phoneController.text.trim()),
              style: theme.textTheme.bodyLarge?.copyWith(
                color: const Color(0xFF6B7468),
                height: 1.5,
              ),
            ),
            const SizedBox(height: 32),
            if (challengeId == null) ...[
              TextField(
                controller: phoneController,
                keyboardType: TextInputType.phone,
                decoration: InputDecoration(
                  labelText: l10n.phoneNumber,
                  hintText: '+2519XXXXXXXX',
                ),
                onSubmitted: (_) => sendCode(),
              ),
              if (error != null) ...[
                const SizedBox(height: 12),
                ErrorBanner(message: error!),
              ],
              const SizedBox(height: 20),
              FilledButton(
                onPressed: busy ? null : sendCode,
                child: Text(connecting
                    ? l10n.connecting
                    : busy
                        ? l10n.sending
                        : l10n.sendSignInCode),
              ),
            ] else ...[
              TextField(
                controller: codeController,
                keyboardType: TextInputType.number,
                autofocus: true,
                decoration: InputDecoration(
                  labelText: l10n.oneTimeCode,
                  hintText: '123456',
                ),
                onSubmitted: (_) => verify(),
              ),
              if (error != null) ...[
                const SizedBox(height: 12),
                ErrorBanner(message: error!),
              ],
              const SizedBox(height: 20),
              FilledButton(
                onPressed: busy ? null : verify,
                child: Text(busy ? l10n.verifying : l10n.continueLabel),
              ),
              const SizedBox(height: 8),
              TextButton(
                onPressed: busy
                    ? null
                    : () => setState(() {
                        challengeId = null;
                        codeController.clear();
                        error = null;
                      }),
                child: Text(l10n.differentNumber),
              ),
            ],
            const SizedBox(height: 40),
            Text(
              '${l10n.courierAccessNote} API: $apiBaseUrl',
              style: theme.textTheme.bodySmall?.copyWith(
                color: const Color(0xFF6B7468),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class ErrorBanner extends StatelessWidget {
  const ErrorBanner({super.key, required this.message});
  final String message;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: const Color(0xFFFBEAE7),
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: const Color(0xFFEFC7C1)),
      ),
      child: Text(
        message,
        style: const TextStyle(color: Color(0xFFA63A32), fontSize: 13),
      ),
    );
  }
}

class CourierHome extends StatefulWidget {
  const CourierHome({
    super.key,
    required this.client,
    required this.push,
    required this.onSignedOut,
    required this.onLocaleChanged,
    required this.themeMode,
    required this.onThemeModeChanged,
    required this.highContrast,
    required this.onHighContrastChanged,
  });

  final ApiClient client;
  final PushService push;
  final Future<void> Function() onSignedOut;
  final ValueChanged<String> onLocaleChanged;
  final ThemeMode themeMode;
  final ValueChanged<ThemeMode> onThemeModeChanged;
  final bool highContrast;
  final ValueChanged<bool> onHighContrastChanged;

  @override
  State<CourierHome> createState() => _CourierHomeState();
}

class _CourierHomeState extends State<CourierHome> with WidgetsBindingObserver {
  int index = 0;
  bool initializing = true;
  bool needsOnboarding = false;
  Map<String, dynamic>? profile;
  Map<String, dynamic>? activeDelivery;
  Map<String, dynamic>? activeParcel;
  List<Map<String, dynamic>> offers = [];
  List<Map<String, dynamic>> parcelRequests = [];
  List<Map<String, dynamic>> parcelHistory = [];
  bool parcelFeatureAvailable = true;
  List<Map<String, dynamic>> pendingReturns = [];
  List<Map<String, dynamic>> pendingReviews = [];
  List<Map<String, dynamic>> disputes = [];
  Map<String, dynamic>? earnings;
  bool busy = false;
  bool _photoUploading = false;
  String? _photoStatus;
  String? _photoError;
  String? error;
  bool _sendingLocation = false;
  bool _locationConsent = false;
  bool _savingWorkArea = false;
  bool? _trackingForDelivery;
  int _lastPendingSync = 0;
  String _todayFilter = 'offers';
  bool _todayFilterTouched = false;
  String _earningsFilter = 'all';
  Map<String, dynamic>? _workArea;
  final TextEditingController _workAreaLabel = TextEditingController(text: 'My work area');
  final TextEditingController _workAreaAddress = TextEditingController();
  final TextEditingController _workAreaRadius = TextEditingController(text: '3000');
  final LocationService _location = LocationService();
  final Set<String> _knownOfferIds = <String>{};
  bool _offerDialogOpen = false;
  String? _alertingOfferId;
  Timer? _offerCountdown;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    widget.client.pendingSync.addListener(_onPendingSync);
    widget.client.rejectedSync.addListener(_onPendingSync);
    widget.client.connectionState.addListener(_onPendingSync);
    widget.client.lastLocationSync.addListener(_onPendingSync);
    widget.push.addForegroundListener(_onPushMessage);
    _lastPendingSync = widget.client.pendingSync.value;
    unawaited(_initialize());
  }

  Future<void> _initialize() async {
    _locationConsent = await widget.client.storage.hasLocationConsent();
    await _load();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    widget.client.pendingSync.removeListener(_onPendingSync);
    widget.client.rejectedSync.removeListener(_onPendingSync);
    widget.client.connectionState.removeListener(_onPendingSync);
    widget.client.lastLocationSync.removeListener(_onPendingSync);
    widget.push.removeForegroundListener(_onPushMessage);
    _offerCountdown?.cancel();
    _offerCountdown = null;
    _workAreaLabel.dispose();
    _workAreaAddress.dispose();
    _workAreaRadius.dispose();
    unawaited(_location.stop());
    super.dispose();
  }

  void _onPushMessage(RemoteMessage message) {
    if (message.data.containsKey('offerId')) {
      unawaited(_refreshData());
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      unawaited(widget.client.flushQueue());
      unawaited(_refreshData());
      if (_locationConsent) {
        unawaited(
          _location.stop().then((_) {
            _trackingForDelivery = null;
            _syncLocationHeartbeat();
          }),
        );
      }
    }
  }

  void _onPendingSync() {
    final pending = widget.client.pendingSync.value;
    final completed = _lastPendingSync > 0 && pending == 0;
    _lastPendingSync = pending;
    if (mounted) setState(() {});
    if (completed &&
        mounted &&
        widget.client.session != null &&
        profile != null) {
      unawaited(_refreshData());
    }
  }

  Future<void> _load() async {
    setState(() {
      initializing = true;
      error = null;
    });
    try {
      final result = asMap(await widget.client.get('/v1/courier/me'));
      final active = asMap(
        await widget.client.get('/v1/courier/deliveries/active'),
      );
      final offerResult = asMap(await widget.client.get('/v1/courier/offers'));
      final loadedOffers = asList(offerResult['items']);
      final earningsResult = asMap(
        await widget.client.get('/v1/courier/earnings'),
      );
      final returnResult = asMap(
        await widget.client.get('/v1/courier/returns'),
      );
      Map<String, dynamic> disputeResult = <String, dynamic>{};
      try {
        disputeResult = asMap(
          await widget.client.get('/v1/courier/earnings/disputes'),
        );
      } catch (_) {
        // Older backends may not expose earnings disputes yet.
      }
      if (!mounted) return;
      _knownOfferIds
        ..clear()
        ..addAll(loadedOffers.map((offer) => _offerId(offer)));
      final loadedWorkArea = result['workArea'] is Map ? asMap(result['workArea']) : <String, dynamic>{};
      setState(() {
        profile = result;
        _workArea = loadedWorkArea.isEmpty ? null : loadedWorkArea;
        if ((loadedWorkArea['label'] ?? '').toString().trim().isNotEmpty) {
          _workAreaLabel.text = loadedWorkArea['label'].toString();
        }
        if ((loadedWorkArea['addressLine'] ?? '').toString().trim().isNotEmpty) {
          _workAreaAddress.text = loadedWorkArea['addressLine'].toString();
        }
        if (loadedWorkArea['radiusMeters'] != null) {
          _workAreaRadius.text = loadedWorkArea['radiusMeters'].toString();
        }
        activeDelivery = active['delivery'] == null
            ? null
            : asMap(active['delivery']);
        offers = loadedOffers;
        pendingReturns = asList(returnResult['items']);
        disputes = asList(disputeResult['items']);
        earnings = earningsResult;
        needsOnboarding = false;
      });
      await _refreshParcelData();
      _autoSelectTodayFilter();
      _startOfferCountdown();
      _syncLocationHeartbeat();
      unawaited(_refreshPendingReviews());
    } on ApiException catch (cause) {
      if (cause.statusCode == 403 || cause.statusCode == 404) {
        if (mounted) {
          setState(() {
            needsOnboarding = true;
            error = null;
          });
        }
      } else if (mounted) {
        setState(() => error = cause.message);
      }
    } catch (cause) {
      if (mounted) {
        final isNotFound =
            cause.toString().contains('404') ||
            cause.toString().contains('403');
        setState(() {
          if (isNotFound) {
            needsOnboarding = true;
            error = null;
          } else {
            error = cause.toString();
          }
        });
      }
    } finally {
      if (mounted) setState(() => initializing = false);
    }
  }

  Future<void> _refreshData() async {
    if (needsOnboarding || profile == null) return;
    final previousOfferIds = Set<String>.from(_knownOfferIds);
    try {
      final active = asMap(
        await widget.client.get('/v1/courier/deliveries/active'),
      );
      final offerResult = asMap(await widget.client.get('/v1/courier/offers'));
      final nextOffers = asList(offerResult['items']);
      final earningsResult = asMap(
        await widget.client.get('/v1/courier/earnings'),
      );
      final returnResult = asMap(
        await widget.client.get('/v1/courier/returns'),
      );
      Map<String, dynamic> disputeResult = <String, dynamic>{};
      try {
        disputeResult = asMap(
          await widget.client.get('/v1/courier/earnings/disputes'),
        );
      } catch (_) {
        // Older backends may not expose earnings disputes yet.
      }
      if (!mounted) return;
      setState(() {
        activeDelivery = active['delivery'] == null
            ? null
            : asMap(active['delivery']);
        offers = nextOffers;
        pendingReturns = asList(returnResult['items']);
        disputes = asList(disputeResult['items']);
        earnings = earningsResult;
      });
      _handleOfferArrival(previousOfferIds, nextOffers);
      await _refreshParcelData();
      _autoSelectTodayFilter();
      _startOfferCountdown();
      _syncLocationHeartbeat();
      unawaited(_refreshPendingReviews());
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    }
  }

  Future<void> _refreshParcelData() async {
    if (widget.client.session == null) return;
    try {
      final responses = await Future.wait([
        widget.client.get(
          '/v1/parcel-requests/courier/available?limit=30&offset=0',
        ),
        widget.client.get('/v1/parcel-requests/courier/active'),
      ]);
      if (!mounted) return;
      final available = asMap(responses[0]);
      final active = asMap(responses[1]);
      List<Map<String, dynamic>> history = [];
      try {
        history = asList(
          asMap(
            await widget.client.get(
              '/v1/parcel-requests/courier/history?limit=30&offset=0',
            ),
          )['items'],
        );
      } catch (_) {
        // Older APIs can still serve available and active parcel work.
      }
      setState(() {
        parcelRequests = asList(available['items']);
        activeParcel = active['item'] == null ? null : asMap(active['item']);
        parcelHistory = history;
        parcelFeatureAvailable = true;
      });
    } catch (cause) {
      // Older servers and databases may not have parcel logistics migrations yet.
      if (!mounted) return;
      setState(() {
        parcelRequests = [];
        activeParcel = null;
        parcelHistory = [];
        parcelFeatureAvailable = false;
      });
      if (cause is ApiException &&
          cause.statusCode != 404 &&
          cause.statusCode < 500) {
        setState(() => error = cause.message);
      }
    }
  }

  Future<void> _acceptParcel(Map<String, dynamic> request) async {
    if (activeDelivery != null || activeParcel != null) {
      setState(
        () => error =
            'Finish your active delivery before accepting another request.',
      );
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final offerId = request['dispatchOfferId']?.toString();
      if (offerId != null && offerId.isNotEmpty) {
        await widget.client.post(
          '/v1/parcel-requests/courier/offers/$offerId/accept',
        );
      } else {
        await widget.client.post('/v1/parcel-requests/${request['id']}/accept');
      }
      await _refreshData();
      if (mounted) {
        HapticFeedback.mediumImpact();
        setState(() => _todayFilter = 'parcels');
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Parcel accepted'), behavior: SnackBarBehavior.floating, duration: Duration(seconds: 2)));
      }
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _rejectParcel(Map<String, dynamic> request) async {
    final id = request['id']?.toString();
    if (id == null || id.isEmpty || request['dispatchOfferId'] == null) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await widget.client.post('/v1/parcel-requests/$id/reject');
      await _refreshData();
      if (mounted) HapticFeedback.selectionClick();
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _advanceParcel(
    Map<String, dynamic> parcel,
    String action,
  ) async {
    final id = parcel['id']?.toString();
    if (id == null || id.isEmpty) return;
    final isDriverRequest = parcel['requestMode']?.toString() == 'driver_request';
    final requiresCode = !isDriverRequest || parcel['requiresDeliveryCode'] != false;
    String? deliveryCode;
    if (action == 'delivered' && requiresCode) {
      final controller = TextEditingController();
      deliveryCode = await showDialog<String>(
        context: context,
        builder: (dialogContext) => AlertDialog(
          title: const Text('Confirm recipient handoff'),
          content: TextField(
            controller: controller,
            autofocus: true,
            keyboardType: TextInputType.number,
            maxLength: 6,
            decoration: const InputDecoration(
              labelText: 'Recipient delivery code',
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('Back'),
            ),
            FilledButton(
              onPressed: () =>
                  Navigator.pop(dialogContext, controller.text.trim()),
              child: const Text('Confirm'),
            ),
          ],
        ),
      );
      controller.dispose();
      if (deliveryCode == null) return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await widget.client.post(
        '/v1/parcel-requests/$id/courier/$action',
        deliveryCode == null ? null : {'deliveryCode': deliveryCode},
      );
      await _refreshData();
      if (action == 'delivered' && mounted) {
        HapticFeedback.heavyImpact();
        await showAppCelebration(
          context,
          title: isDriverRequest ? 'Trip completed!' : 'Delivered!',
          message: isDriverRequest
              ? 'Driver trip completed successfully.'
              : 'Parcel delivered successfully.',
          icon: Icons.celebration_rounded,
          color: const Color(0xFF1F6A45),
        );
      } else if (mounted) {
        HapticFeedback.lightImpact();
      }
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _refreshPendingReviews() async {
    if (widget.client.session == null) return;
    try {
      final result = asMap(await widget.client.get('/v1/reviews/pending'));
      if (!mounted) return;
      setState(() => pendingReviews = asList(result['items']));
    } catch (_) {
      // Reviews are optional; keep the rest of the dashboard usable.
    }
  }

  Future<void> _openPendingReview(Map<String, dynamic> item) async {
    final orderId = item['orderId']?.toString();
    if (orderId == null || orderId.isEmpty) return;
    await showCourierReviewFlow(context, widget.client, orderId);
    await _refreshPendingReviews();
  }

  Widget _pendingReviewCard(Map<String, dynamic> item) {
    final names = asList(item['targets'])
        .map((target) => asMap(target)['name']?.toString() ?? '')
        .where((name) => name.isNotEmpty)
        .join(' & ');
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      child: ListTile(
        contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
        leading: const Icon(
          Icons.star_outline_rounded,
          color: Color(0xFFB26A00),
        ),
        title: Text(
          item['orderNumber']?.toString() ?? 'Order',
          style: const TextStyle(fontWeight: FontWeight.w800),
        ),
        subtitle: Text(names.isEmpty ? 'Rate your experience' : 'Rate $names'),
        trailing: FilledButton(
          onPressed: busy ? null : () => _openPendingReview(item),
          child: const Text('Rate'),
        ),
      ),
    );
  }

  String _offerId(Map<String, dynamic> offer) =>
      offer['offerId']?.toString() ?? offer['orderNumber']?.toString() ?? '';

  void _handleOfferArrival(
    Set<String> previousIds,
    List<Map<String, dynamic>> nextOffers,
  ) {
    final currentIds = nextOffers.map(_offerId).toSet();
    _knownOfferIds
      ..removeWhere((id) => !currentIds.contains(id))
      ..addAll(currentIds);
    if (_alertingOfferId != null && !currentIds.contains(_alertingOfferId)) {
      _dismissOfferAlert();
    }
    final fresh = nextOffers
        .where(
          (offer) =>
              !previousIds.contains(_offerId(offer)) && !_offerExpired(offer),
        )
        .toList();
    if (fresh.isEmpty || !mounted) return;
    unawaited(alertOfferArrival());
    if (!_offerDialogOpen && index == 0) {
      _showForegroundOfferAlert(fresh.first);
    }
  }

  Future<void> _showForegroundOfferAlert(Map<String, dynamic> offer) async {
    if (_offerDialogOpen || !mounted) return;
    final offerId = _offerId(offer);
    _offerDialogOpen = true;
    _alertingOfferId = offerId;
    final compensationMinor =
        (offer['compensationMinor'] as num? ?? 0).toInt();
    final deductionsMinor = (offer['deductionsMinor'] as num? ?? 0).toInt();
    final distanceToPickup =
        (offer['distanceToPickupMeters'] as num? ?? 0) / 1000;
    final deliveryDistance = offer['deliveryDistanceMeters'] as num?;
    final totalDistance = deliveryDistance == null
        ? distanceToPickup
        : deliveryDistance / 1000;
    try {
      await showOfferForegroundAlert(
        context: context,
        payoutLabel: money(
          compensationMinor - (deductionsMinor > 0 ? deductionsMinor : 0),
          offer['currency']?.toString(),
        ),
        merchantName: offer['merchantName']?.toString() ?? 'Merchant',
        pickupArea: offer['pickupAddress']?.toString() ??
            offer['merchantName']?.toString() ??
            'Pickup location',
        dropoffArea: offer['deliveryArea']?.toString() ??
            offer['deliveryAddress']?.toString() ??
            'Approximate drop-off area',
        distanceLabel:
            'Pickup ${distanceToPickup.toStringAsFixed(1)} km · Total ${totalDistance.toStringAsFixed(1)} km',
        remaining: _offerRemaining(offer),
        totalSeconds: offerCountdownSeconds,
        canAccept: _canAcceptOffer(offer),
        onAccept: () => _acceptOffer(offer),
        onDecline: () => _rejectOffer(offer),
      );
    } finally {
      _offerDialogOpen = false;
      if (_alertingOfferId == offerId) _alertingOfferId = null;
    }
  }

  void _dismissOfferAlert() {
    if (!_offerDialogOpen || !mounted) return;
    final navigator = Navigator.of(context, rootNavigator: true);
    if (navigator.canPop()) navigator.pop();
  }

  DateTime? _offerExpiresAt(Map<String, dynamic> offer) {
    final raw = offer['expiresAt']?.toString();
    if (raw == null) return null;
    return DateTime.tryParse(raw);
  }

  Duration _offerRemaining(Map<String, dynamic> offer) {
    final expiresAt = _offerExpiresAt(offer);
    if (expiresAt == null) return const Duration(seconds: 0);
    final remaining = expiresAt.difference(DateTime.now());
    return remaining.isNegative ? const Duration(seconds: 0) : remaining;
  }

  bool _offerExpired(Map<String, dynamic> offer) =>
      _offerRemaining(offer) <= Duration.zero;

  bool _canAcceptOffer(Map<String, dynamic> offer) {
    if (busy) return false;
    if (_offerExpired(offer)) return false;
    final availability = asMap(profile?['availability']);
    final online = availability['isOnline'] == true;
    final acceptingOffers = availability['acceptingOffers'] == true;
    final approved = (profile?['status']?.toString() ?? '') == 'approved';
    if (!online || !acceptingOffers || !approved) return false;
    if (activeDelivery != null || activeParcel != null) return false;
    return true;
  }

  void _startOfferCountdown() {
    _stopOfferCountdown();
    if (offers.isEmpty) return;
    _offerCountdown = Timer.periodic(const Duration(seconds: 1), (_) {
      unawaited(_tickOfferCountdown());
    });
  }

  void _stopOfferCountdown() {
    _offerCountdown?.cancel();
    _offerCountdown = null;
  }

  Future<void> _tickOfferCountdown() async {
    if (!mounted) return;
    for (final offer in offers) {
      if (_offerExpired(offer)) {
        // Offers past their expiry are dropped by the backend on the next sync.
        await _refreshData();
        return;
      }
    }
    if (mounted) setState(() {});
  }

  Future<void> _setAvailability({bool? online, bool? accepting}) async {
    final availability = asMap(profile?['availability']);
    final isOnline = online ?? availability['isOnline'] == true;
    if (isOnline && availability['isOnline'] != true) {
      if (!await _confirmLocationSharing()) return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final position = isOnline ? await _location.currentPosition() : null;
      final result = asMap(
        await widget.client.put('/v1/courier/availability', {
          'isOnline': isOnline,
          'acceptingOffers':
              accepting ?? availability['acceptingOffers'] ?? true,
          if (position != null) 'latitude': position.latitude,
          if (position != null) 'longitude': position.longitude,
        }),
      );
      if (!mounted) return;
      if (isOnline) {
        _locationConsent = true;
        await widget.client.storage.saveLocationConsent(true);
      }
      setState(() {
        profile = {
          ...?profile,
          'availability': {...availability, ...result},
        };
      });
      _syncLocationHeartbeat();
      if (!isOnline) {
        _stopOfferCountdown();
      } else {
        _startOfferCountdown();
      }
      await _refreshData();
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<bool> _confirmLocationSharing() async {
    final accepted = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Location sharing while on duty'),
        content: const Text(
          'When you go online, the app sends your location to support dispatch and active delivery progress. Location updates may continue in the background while you are on duty; your device will show its location indicator or foreground notification. During an active delivery, limited location samples are encrypted on this device if the network is unavailable and are removed after the server accepts them. Tracking stops when you go offline.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('Not now'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Continue'),
          ),
        ],
      ),
    );
    return accepted == true;
  }

  Future<void> _enableLocationSharing() async {
    if (!await _confirmLocationSharing()) return;
    try {
      await _location.currentPosition();
      _locationConsent = true;
      await widget.client.storage.saveLocationConsent(true);
      _syncLocationHeartbeat();
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    }
  }

  Future<void> _openBackgroundLocationSettings() async {
    final openSettings = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Allow background location'),
        content: const Text(
          'To keep delivery progress current while the app is in the background, change this app’s location access to “Allow all the time” in system settings. Foreground tracking remains available if you do not enable it.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Open settings'),
          ),
        ],
      ),
    );
    if (openSettings == true) await _location.openAppSettings();
  }

  Future<void> _showRejectedOperations() async {
    final rejected = await widget.client.storage.rejectedQueue();
    if (!mounted || rejected.isEmpty) return;
    await showDialog<void>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Updates needing attention'),
        content: SizedBox(
          width: 440,
          child: ListView.separated(
            shrinkWrap: true,
            itemCount: rejected.length,
            separatorBuilder: (_, _) => const Divider(height: 20),
            itemBuilder: (context, index) {
              final item = rejected[index];
              final segments = item.path.split('/');
              final action = segments.isNotEmpty ? segments.last : item.path;
              return Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    label(action),
                    style: const TextStyle(fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    item.rejection ?? 'The server did not accept this update.',
                  ),
                  const SizedBox(height: 4),
                  Text(
                    shortDate(item.createdAt.toIso8601String()),
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                ],
              );
            },
          ),
        ),
        actions: [
          TextButton(
            onPressed: () async {
              await widget.client.storage.clearRejected();
              widget.client.rejectedSync.value = 0;
              if (dialogContext.mounted) Navigator.pop(dialogContext);
            },
            child: const Text('Dismiss reviewed updates'),
          ),
        ],
      ),
    );
  }

  void _syncLocationHeartbeat() {
    final online = asMap(profile?['availability'])['isOnline'] == true;
    if ((!online && activeDelivery == null) || !_locationConsent) {
      unawaited(
        _location.stop().then((_) {
          if (mounted) setState(() {});
        }),
      );
      _trackingForDelivery = null;
      return;
    }
    unawaited(_startLocationTracking());
  }

  Future<void> _startLocationTracking() async {
    final active = activeDelivery != null;
    if (_location.isRunning && _trackingForDelivery == active) return;
    if (_location.isRunning) await _location.stop();
    final l10n = mounted ? AppLocalizations.of(context) : null;
    final notificationTitle = l10n?.courierLocationTitle ?? 'Courier location';
    final notificationText = l10n?.courierLocationText ?? 'Sharing location';
    try {
      await _location.start(
        onPosition: (position) => unawaited(_reportPosition(position)),
        onError: (cause) {
          if (mounted) setState(() => error = cause.toString());
        },
        notificationTitle: notificationTitle,
        notificationText: notificationText,
        activeDelivery: active,
      );
      _trackingForDelivery = active;
      if (mounted) setState(() {});
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    }
  }

  Future<bool> _reportPosition(Position position) async {
    final online = asMap(profile?['availability'])['isOnline'] == true;
    if (_sendingLocation ||
        !_locationConsent ||
        widget.client.session == null ||
        (!online && activeDelivery == null)) {
      return false;
    }
    _sendingLocation = true;
    final operationId = widget.client.storage.newOperationId();
    final headers = {'idempotency-key': operationId};
    final body = {
      'latitude': position.latitude,
      'longitude': position.longitude,
      'accuracyMeters': position.accuracy,
      'headingDegrees': position.heading,
      'speedMps': position.speed,
    };
    try {
      final result = activeDelivery != null
          ? await widget.client.postQueued(
              '/v1/courier/location',
              body,
              headers,
            )
          : await widget.client.post('/v1/courier/location', body, headers);
      if (result is Map && result['queued'] == true) return false;
      final syncedAt = DateTime.now();
      widget.client.lastLocationSync.value = syncedAt;
      await widget.client.storage.saveLastLocationSync(syncedAt);
      return true;
    } catch (cause) {
      if (cause is ApiException &&
          cause.statusCode >= 400 &&
          widget.client.session != null) {
        try {
          await widget.client.storage.recordRejected(
            id: operationId,
            method: 'POST',
            path: '/v1/courier/location',
            body: body,
            headers: headers,
            reason: cause.message,
          );
          widget.client.rejectedSync.value =
              (await widget.client.storage.rejectedQueue()).length;
        } catch (_) {
          if (mounted) setState(() => error = cause.message);
        }
      }
      return false;
    } finally {
      _sendingLocation = false;
    }
  }

  Future<void> _sendLocation() async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final position = await _location.currentPosition();
      if (!await _reportPosition(position)) {
        throw ApiException('Location is waiting for network sync.', 0);
      }
      if (!mounted) return;
      final l10n = AppLocalizations.of(context);
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(l10n.liveLocationSent)));
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _acceptOffer(Map<String, dynamic> offer) async {
    setState(() => busy = true);
    try {
      await widget.client.post('/v1/courier/offers/${offer['offerId']}/accept');
      await _refreshData();
      if (mounted) {
        HapticFeedback.mediumImpact();
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(behavior: SnackBarBehavior.floating, backgroundColor: const Color(0xFF1F6A45), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)), content: Row(children:[const Icon(Icons.check_circle_rounded,color: Colors.white,size:18), const SizedBox(width:10), Expanded(child: Text('${offer['orderNumber']} accepted. Head to the merchant.'))])));
      }
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _rejectOffer(Map<String, dynamic> offer) async {
    setState(() => busy = true);
    try {
      await widget.client.post(
        '/v1/courier/offers/${offer['offerId']}/reject',
        {'reason': 'Not available'},
      );
      await _refreshData();
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _openDelivery(Map<String, dynamic> delivery) async {
    await Navigator.of(context).push<bool>(
      MaterialPageRoute(
        builder: (_) => DeliveryExecutionScreen(
          client: widget.client,
          location: _location,
          orderId: delivery['orderId'].toString(),
          initial: delivery,
        ),
      ),
    );
    if (mounted) await _refreshData();
  }

  Future<void> _signOut() async {
    await _location.stop();
    await widget.onSignedOut();
  }

  void _onRegistered(Map<String, dynamic> registered) {
    setState(() {
      profile = registered;
      needsOnboarding = false;
    });
    _load();
  }

  Widget _syncStatusBanner(
    AppLocalizations l10n,
    bool offlineNow,
    int pendingCount,
  ) {
    final theme = Theme.of(context);
    final high = theme.colorScheme.outline == const Color(0xFF0A0F0C);
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
      decoration: BoxDecoration(
        color: high ? Colors.white : const Color(0xFFF5F1E6),
        border: Border(
          bottom: BorderSide(
            color: high ? Colors.black : const Color(0xFFE3DCC8),
            width: high ? 1.5 : 1,
          ),
        ),
      ),
      child: Row(
        children: [
          Icon(
            offlineNow
                ? Icons.cloud_off_outlined
                : Icons.cloud_sync_outlined,
            color: high ? Colors.black : const Color(0xFF6B5E42),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Text(
              offlineNow
                  ? '${l10n.offlineBanner} ${l10n.pendingActionsCount(pendingCount)}'
                  : l10n.pendingActionsCount(pendingCount),
              style: theme.textTheme.bodyMedium?.copyWith(
                fontWeight: FontWeight.w600,
                color: high ? Colors.black : const Color(0xFF5B5139),
              ),
            ),
          ),
          if (pendingCount > 0 && !offlineNow)
            TextButton(
              onPressed: () {
                HapticFeedback.selectionClick();
                unawaited(widget.client.flushQueue());
              },
              child: Text(l10n.syncPendingActions),
            ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    if (initializing) {
      return const Scaffold(
        body: CourierConnectingLoader(message: 'Starting courier app…'),
      );
    }
    if (needsOnboarding) {
      return OnboardingScreen(
        client: widget.client,
        onRegistered: _onRegistered,
        onSignOut: widget.onSignedOut,
      );
    }
    final availability = asMap(profile?['availability']);
    final online = availability['isOnline'] == true;
    final rawRoles = widget.client.session?.user['roles'];
    final roles =
        (rawRoles is List
                ? rawRoles
                : rawRoles is String
                ? rawRoles.split(',')
                : const <dynamic>[])
            .map((role) => label(role.toString()))
            .join(', ');
    final pendingCount = widget.client.pendingSync.value;
    final offlineNow = widget.client.offline;
    return Scaffold(
      appBar: AppBar(
        title: Text([l10n.today, l10n.earnings, l10n.profile][index]),
        actions: [
          ValueListenableBuilder<int>(
            valueListenable: widget.client.realtime.unreadNotificationCount,
            builder: (context, unread, _) => IconButton(
              tooltip: unread == 0 ? 'Notifications' : '$unread notifications',
              onPressed: () => Navigator.of(context).push<void>(
                MaterialPageRoute<void>(
                  builder: (_) => CourierNotificationsScreen(client: widget.client),
                ),
              ),
              icon: Badge(
                isLabelVisible: unread > 0,
                label: Text(unread > 99 ? '99+' : '$unread'),
                child: const Icon(Icons.notifications_none_rounded),
              ),
            ),
          ),
          if (pendingCount > 0)
            Padding(
              padding: const EdgeInsets.only(right: 4),
              child: Badge(
                label: Text('$pendingCount'),
                child: IconButton(
                  tooltip: l10n.pendingSync,
                  onPressed: () {
                    HapticFeedback.selectionClick();
                    unawaited(widget.client.flushQueue());
                  },
                  icon: const Icon(Icons.cloud_upload_outlined),
                ),
              ),
            ),
          IconButton(
            tooltip: l10n.refresh,
            onPressed: busy ? null : _load,
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: Column(
        children: [
          _CourierConnectionStatusBadge(client: widget.client),
          if (offlineNow || pendingCount > 0)
            _syncStatusBanner(l10n, offlineNow, pendingCount),
          Expanded(
            child: Builder(builder: (context) {
              final driverEnabled = profile?['driverEnabled'] == true || profile?['driver_enabled'] == true;
              final tabs = <Widget>[
                _todayView(online, availability),
                _earningsView(),
                if (driverEnabled) _driverView(online, availability),
                _profileView(roles),
              ];
              final safeIndex = index >= tabs.length ? tabs.length - 1 : index;
              return IndexedStack(index: safeIndex, children: tabs);
            }),
          ),
        ],
      ),
      bottomNavigationBar: FloatingBarDock(
        contextual: _safetyQuickActions(),
        primary: Builder(builder: (context) {
          final driverEnabled = profile?['driverEnabled'] == true || profile?['driver_enabled'] == true;
          final items = <FloatingBarItem>[
            FloatingBarItem(icon: Icons.two_wheeler_outlined, selectedIcon: Icons.two_wheeler, label: l10n.today, badge: activeDelivery == null ? null : '1'),
            FloatingBarItem(icon: Icons.payments_outlined, selectedIcon: Icons.payments, label: l10n.earnings),
            if (driverEnabled) FloatingBarItem(icon: Icons.local_taxi_outlined, selectedIcon: Icons.local_taxi, label: 'Driver', badge: offers.isEmpty ? null : ''),
            FloatingBarItem(icon: Icons.person_outline, selectedIcon: Icons.person, label: l10n.profile),
          ];
          final safeIndex = index >= items.length ? items.length - 1 : index;
          return FloatingNavigationBar(
            semanticsLabel: 'Courier navigation',
            selectedIndex: safeIndex,
            onSelected: (value) => setState(() => index = value),
            items: items,
          );
        }),
      ),
    );
  }

  void _autoSelectTodayFilter() {
    if (_todayFilterTouched || !mounted) return;
    final activeCount = (activeDelivery == null ? 0 : 1) +
        (activeParcel == null ? 0 : 1) +
        pendingReturns.length;
    final parcelCount = (activeParcel == null ? 0 : 1) +
        parcelRequests.length;
    final next = offers.isNotEmpty
        ? 'offers'
        : activeCount > 0
        ? 'active'
        : parcelCount > 0
        ? 'parcels'
        : 'offers';
    if (_todayFilter != next) setState(() => _todayFilter = next);
  }

  Widget _todayFilterBar() {
    final l10n = AppLocalizations.of(context);
    final activeCount = (activeDelivery == null ? 0 : 1) +
        (activeParcel == null ? 0 : 1) +
        pendingReturns.length;
    final parcelCount = (activeParcel == null ? 0 : 1) +
        parcelRequests.length;
    return SizedBox(
      width: double.infinity,
      child: SegmentedButton<String>(
        segments: [
          ButtonSegment<String>(
            value: 'offers',
            icon: const Icon(Icons.notifications_active_outlined, size: 18),
            label: Text(
              '${l10n.offers}${offers.isEmpty ? '' : ' ${offers.length}'}',
            ),
          ),
          ButtonSegment<String>(
            value: 'active',
            icon: const Icon(Icons.local_shipping_outlined, size: 18),
            label: Text(
              '${l10n.active}${activeCount == 0 ? '' : ' $activeCount'}',
            ),
          ),
          ButtonSegment<String>(
            value: 'parcels',
            icon: const Icon(Icons.inventory_2_outlined, size: 18),
            label: Text(
              '${l10n.parcels}${parcelCount == 0 ? '' : ' $parcelCount'}',
            ),
          ),
        ],
        selected: <String>{_todayFilter},
        showSelectedIcon: false,
        style: ButtonStyle(
          minimumSize: const WidgetStatePropertyAll(Size.fromHeight(56)),
          textStyle: const WidgetStatePropertyAll(
            TextStyle(fontWeight: FontWeight.w800, fontSize: 13),
          ),
        ),
        onSelectionChanged: (selection) {
          if (selection.isEmpty) return;
          setState(() {
            _todayFilter = selection.first;
            _todayFilterTouched = true;
          });
        },
      ),
    );
  }

  Widget _earningsFilterBar() {
    const values = ['all', 'summary', 'deliveries', 'parcels', 'payouts'];
    final selected = values.indexOf(_earningsFilter);
    final data = earnings ?? <String, dynamic>{};
    final payouts = asList(data['payouts']);
    return FloatingCategoryBar(
      semanticsLabel: 'Earnings view filters',
      selectedIndex: selected < 0 ? 0 : selected,
      minItemWidth: 86,
      onSelected: (value) => setState(() => _earningsFilter = values[value]),
      items: [
        const FloatingBarItem(
          icon: Icons.pie_chart_outline_rounded,
          label: 'All',
        ),
        const FloatingBarItem(icon: Icons.summarize_outlined, label: 'Summary'),
        FloatingBarItem(
          icon: Icons.receipt_long_outlined,
          label: 'Deliveries',
          badge: (data['recentDeliveries'] as List? ?? const []).isEmpty
              ? null
              : '${(data['recentDeliveries'] as List).length}',
        ),
        FloatingBarItem(
          icon: Icons.local_shipping_outlined,
          label: 'Parcels',
          badge: parcelHistory.isEmpty ? null : '${parcelHistory.length}',
        ),
        FloatingBarItem(
          icon: Icons.account_balance_wallet_outlined,
          label: 'Payouts',
          badge: payouts.isEmpty ? null : '${payouts.length}',
        ),
      ],
    );
  }

  Widget _todayView(bool online, Map<String, dynamic> availability) {
    final theme = Theme.of(context);
    final l10n = AppLocalizations.of(context);
    final status = profile?['status']?.toString() ?? 'pending';
    final approved = status == 'approved';
    final showActive = _todayFilter == 'active';
    final showOffers = _todayFilter == 'offers';
    final showParcels = _todayFilter == 'parcels';
    final locationReady = _locationConsent && _location.backgroundEnabled;
    final showChecklist = (online || activeDelivery != null) && !locationReady;
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(20, 8, 20, 30),
        children: [
        Padding(
          padding: EdgeInsets.zero,
          child: _todayFilterBar(),
        ),
        // Slim status + heartbeat for clean offers view
        Padding(
          padding: const EdgeInsets.fromLTRB(0, 4, 0, 4),
          child: Row(children: [
            Icon(online ? Icons.circle : Icons.circle_outlined, size: 10, color: online ? Colors.green : Colors.grey),
            const SizedBox(width: 6),
            Expanded(child: Text(online ? 'Online ? location heartbeat active' : 'Offline', style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600))),
            if (_location.backgroundEnabled) const Text('GPS on', style: TextStyle(fontSize: 11, color: Color(0xFF6B7468))),
          ]),
        ),
        if (showOffers)
          Padding(
            padding: const EdgeInsets.only(bottom: 6),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
              decoration: BoxDecoration(color: const Color(0xFFF6F6F2), borderRadius: BorderRadius.circular(10), border: Border.all(color: const Color(0xFFD8DCD7))),
              child: Text(offers.isEmpty ? 'No new offers. Staying online keeps your location fresh.' : '${offers.length} new offer waiting.', style: const TextStyle(fontSize: 12)),
            ),
          ),
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: _workAreaCard(),
        ),
        if (!showOffers) _onlineHero(online, approved, l10n),
        if (!showOffers && showChecklist) _locationChecklistCard(l10n),
        if (error != null) ...[
                  ErrorBanner(message: error!),
                  const SizedBox(height: 12),
                ],
                if (!approved)
                  Container(
                    margin: const EdgeInsets.only(bottom: 12),
                    padding: const EdgeInsets.all(14),
                    decoration: BoxDecoration(
                      color: theme.colorScheme.secondaryContainer,
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'Account ${label(status)}',
                          style: TextStyle(
                            color: theme.colorScheme.onSecondaryContainer,
                            fontWeight: FontWeight.w700,
                          ),
                        ),
                        const SizedBox(height: 4),
                        Text(
                          status == 'pending'
                              ? 'Operations are reviewing your documents. You can go online after approval.'
                              : profile?['rejectionReason']?.toString() ??
                                  'Contact support to restore your courier account.',
                          style: TextStyle(
                            color: theme.colorScheme.onSecondaryContainer,
                            fontSize: 13,
                            height: 1.4,
                          ),
                        ),
                      ],
                    ),
                  ),
                const SizedBox(height: 12),
                _onDutyControls(online, approved, availability),
                const SizedBox(height: 12),
                Row(
                  children: [
                    Expanded(
                      child: _statCard(
                        'Rating',
                        (profile?['ratingAverage'] as num? ?? 0)
                            .toStringAsFixed(1),
                        Icons.star_outline,
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: _statCard(
                        'Deliveries',
                        '${profile?['completedDeliveries'] ?? 0}',
                        Icons.check_circle_outline,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    Expanded(
                      child: _statCard(
                        'Capacity',
                        '${profile?['capacityUnits'] ?? 1} units',
                        Icons.inventory_2_outlined,
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: _statCard(
                        'Workload',
                        activeDelivery == null ? 'Idle' : 'On delivery',
                        activeDelivery == null
                            ? Icons.hourglass_empty_outlined
                            : Icons.local_shipping_outlined,
                      ),
                    ),
                  ],
                ),
                if (pendingReviews.isNotEmpty) ...[
                  const SizedBox(height: 20),
                  Text(
                    'Rate your deliveries',
                    style: theme.textTheme.titleLarge?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 10),
                  ...pendingReviews.map(_pendingReviewCard),
                ],
                const SizedBox(height: 20),
                if (showActive) ...[
                  Text(
                    'Active delivery',
                    style: theme.textTheme.titleLarge?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 10),
                  if (activeDelivery == null)
                    const Padding(
                      padding: EdgeInsets.symmetric(vertical: 20),
                      child: Center(
                        child: Text(
                          'No active delivery right now.',
                          style: TextStyle(color: Color(0xFF6B7468)),
                        ),
                      ),
                    )
                  else
                    _activeDeliveryCard(activeDelivery!),
                  const SizedBox(height: 20),
                ],
                if (showActive && pendingReturns.isNotEmpty) ...[
                  Text(
                    'Returns to merchant',
                    style: theme.textTheme.titleLarge?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 10),
                  ...pendingReturns.map(_returnCard),
                  const SizedBox(height: 20),
                ],
                if (showOffers) ...[
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        'Offers for you',
                        style: theme.textTheme.titleLarge?.copyWith(
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      if (busy)
                        const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        ),
                    ],
                  ),
                  const SizedBox(height: 10),
                  if (offers.isEmpty)
                    const Padding(
                      padding: EdgeInsets.symmetric(vertical: 32),
                      child: Center(
                        child: Text(
                          'No offers right now. Stay online near busy merchants.',
                          textAlign: TextAlign.center,
                          style: TextStyle(color: Color(0xFF6B7468)),
                        ),
                      ),
                    ),
                  ...offers.map(_offerCard),
                ],
                if (showParcels) ...[
                  const SizedBox(height: 20),
                  Text(
                    'Parcel requests',
                    style: theme.textTheme.titleLarge?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 10),
                  if (!parcelFeatureAvailable)
                    const Text(
                      'Parcel requests will appear when logistics is enabled for this server.',
                      style: TextStyle(color: Color(0xFF6B7468)),
                    )
                  else if (activeParcel != null)
                    _activeParcelCard(activeParcel!)
                  else if (parcelRequests.isEmpty)
                    const Padding(
                      padding: EdgeInsets.symmetric(vertical: 22),
                      child: Center(
                        child: Text(
                          'No parcel requests near you right now.',
                          style: TextStyle(color: Color(0xFF6B7468)),
                        ),
                      ),
                    )
                  else
                    ...parcelRequests.map(_parcelRequestCard),
                ],
        ],
      ),
    );
  }

  Widget _onlineHero(bool online, bool approved, AppLocalizations l10n) {
    final state = widget.client.connectionState.value;
    final pending = widget.client.pendingSync.value;
    final rejected = widget.client.rejectedSync.value;
    final heroColor = online
        ? const Color(0xFF1F6A45)
        : const Color(0xFF5B665D);
    final lastSync = widget.client.lastLocationSync.value;
    return Container(
      margin: const EdgeInsets.fromLTRB(20, 10, 20, 2),
      padding: const EdgeInsets.fromLTRB(18, 16, 12, 14),
      decoration: BoxDecoration(
        color: online ? const Color(0xFFE8F3EB) : const Color(0xFFECEFEA),
        borderRadius: BorderRadius.circular(18),
        border: Border.all(
          color: online ? const Color(0xFFB6D9C2) : const Color(0xFFD5DCD3),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        Icon(
                          online ? Icons.radio_button_checked : Icons.power_settings_new,
                          color: heroColor,
                          size: 20,
                        ),
                        const SizedBox(width: 8),
                        Text(
                          online ? l10n.online : l10n.offline,
                          style: DefaultTextStyle.of(context).style.copyWith(
                            color: heroColor,
                            fontSize: 26,
                            fontWeight: FontWeight.w900,
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 4),
                    Text(
                      online ? l10n.onlineHint : l10n.offlineHint,
                      style: TextStyle(
                        color: heroColor.withValues(alpha: 0.88),
                        fontSize: 14,
                        height: 1.3,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      children: [
                        _syncChip(state, pending),
                        if (lastSync != null)
                          Container(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 9,
                              vertical: 5,
                            ),
                            decoration: BoxDecoration(
                              color: Colors.white.withValues(alpha: 0.75),
                              borderRadius: BorderRadius.circular(999),
                            ),
                            child: Text(
                              'Sync ${shortDate(lastSync.toIso8601String())}',
                              style: const TextStyle(fontSize: 11),
                            ),
                          ),
                      ],
                    ),
                  ],
                ),
              ),
              const SizedBox(width: 8),
              Semantics(
                label: online ? l10n.online : l10n.offline,
                button: true,
                child: SizedBox(
                  width: 84,
                  height: 64,
                  child: Center(
                    child: Transform.scale(
                      scale: 1.45,
                      child: Switch(
                        value: online,
                        activeThumbColor: const Color(0xFF1F6A45),
                        inactiveThumbColor: Colors.white,
                        inactiveTrackColor: const Color(0xFFB8C0B7),
                        materialTapTargetSize: MaterialTapTargetSize.padded,
                        onChanged: approved && !busy
                            ? (value) => _setAvailability(
                                  online: value,
                                  accepting: value,
                                )
                            : null,
                      ),
                    ),
                  ),
                ),
              ),
            ],
          ),
          if (!approved) ...[
            const SizedBox(height: 8),
            Text(
              'Available after account approval.',
              style: TextStyle(
                color: heroColor.withValues(alpha: 0.85),
                fontSize: 12,
              ),
            ),
          ],
          if (rejected > 0) ...[
            const SizedBox(height: 8),
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(
                onPressed: _showRejectedOperations,
                icon: const Icon(Icons.warning_amber_outlined, size: 17),
                label: Text(
                  '$rejected update${rejected == 1 ? '' : 's'} rejected; review',
                ),
                style: TextButton.styleFrom(
                  foregroundColor: const Color(0xFFA63A32),
                  minimumSize: const Size.fromHeight(44),
                ),
              ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _syncChip(ConnectionStateLabel state, int pending) {
    final connected = state == ConnectionStateLabel.connected;
    final connecting = state == ConnectionStateLabel.connecting;
    final color = connected
        ? const Color(0xFF28744C)
        : connecting
            ? const Color(0xFF8A6A1F)
            : const Color(0xFFA63A32);
    final label = connected
        ? (pending > 0 ? '$pending pending' : 'Up to date')
        : connecting
            ? 'Connecting...'
            : (pending > 0 ? 'Offline · $pending pending' : 'Offline');
    return InkWell(
      onTap: pending > 0 ? () => unawaited(widget.client.flushQueue()) : null,
      borderRadius: BorderRadius.circular(999),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 5),
        decoration: BoxDecoration(
          color: Colors.white.withValues(alpha: 0.82),
          borderRadius: BorderRadius.circular(999),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              connected ? Icons.wifi : connecting ? Icons.wifi_tethering : Icons.wifi_off,
              size: 13,
              color: color,
            ),
            const SizedBox(width: 5),
            Text(label, style: TextStyle(color: color, fontSize: 11, fontWeight: FontWeight.w700)),
          ],
        ),
      ),
    );
  }

  Future<void> _saveWorkArea({double? latitude, double? longitude}) async {
    if (_savingWorkArea) return;
    setState(() { _savingWorkArea = true; error = null; });
    try {
      double? lat = latitude;
      double? lng = longitude;
      if (lat == null || lng == null) {
        final position = await _location.currentPosition();
        lat = position.latitude;
        lng = position.longitude;
      }
      final radius = int.tryParse(_workAreaRadius.text.trim());
      final response = asMap(await widget.client.put('/v1/courier/work-area', <String, dynamic>{
        'latitude': lat,
        'longitude': lng,
        'radiusMeters': ?radius,
        'addressLine': _workAreaAddress.text.trim(),
        'label': _workAreaLabel.text.trim().isEmpty ? 'My work area' : _workAreaLabel.text.trim(),
      }));
      if (!mounted) return;
      setState(() {
        _workArea = asMap(response['workArea']);
      });
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Work area saved. Nearby dispatch can use this area.')));
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => _savingWorkArea = false);
    }
  }

  Future<void> _pickWorkAreaOnMap() async {
    final initialLat = (_workArea?['latitude'] as num?)?.toDouble();
    final initialLng = (_workArea?['longitude'] as num?)?.toDouble();
    final radius = int.tryParse(_workAreaRadius.text.trim()) ?? 3000;
    final picked = await showModalBottomSheet<Map<String, double>>(
      context: context,
      isScrollControlled: true,
      builder: (context) {
        double? lat = initialLat;
        double? lng = initialLng;
        double pickedRadius = radius.toDouble();
        return StatefulBuilder(builder: (context, setSheet) {
          return SizedBox(
            height: MediaQuery.of(context).size.height * 0.82,
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                const Text('Pin your work area', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w700)),
                const SizedBox(height: 6),
                const Text('Tap the map to choose where you work from. This helps dispatch and nearby requests.'),
                const SizedBox(height: 10),
                Expanded(
                  child: ClipRRect(
                    borderRadius: BorderRadius.circular(14),
                    child: MapLibreMap(
                      styleString: '$apiBaseUrl/v1/maps/styles/standard/style.json',
                      initialCameraPosition: CameraPosition(target: LatLng(lat ?? 8.9806, lng ?? 38.7578), zoom: lat == null ? 11 : 14),
                      onMapClick: (point, coordinates) => setSheet(() {
                        lat = coordinates.latitude;
                        lng = coordinates.longitude;
                      }),
                      onStyleLoadedCallback: () {},
                      myLocationEnabled: false,
                    ),
                  ),
                ),
                const SizedBox(height: 10),
                if (lat != null && lng != null)
                  Text('Pinned: ${lat!.toStringAsFixed(5)}, ${lng!.toStringAsFixed(5)}', style: const TextStyle(fontWeight: FontWeight.w600)),
                Row(children: [
                  const Text('Area radius'),
                  Expanded(child: Slider(min: 500, max: 20000, divisions: 39, value: pickedRadius, label: '${pickedRadius.round()} m', onChanged: (v) => setSheet(() => pickedRadius = v))),
                  Text('${pickedRadius.round()} m'),
                ]),
                Row(children: [
                  Expanded(child: OutlinedButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel'))),
                  const SizedBox(width: 8),
                  Expanded(child: FilledButton(
                    onPressed: lat == null || lng == null ? null : () => Navigator.pop(context, {'lat': lat!, 'lng': lng!, 'radius': pickedRadius}),
                    child: const Text('Use this spot'),
                  )),
                ]),
              ]),
            ),
          );
        });
      },
    );
    if (picked == null || !mounted) return;
    _workAreaRadius.text = picked['radius']!.round().toString();
    await _saveWorkArea(latitude: picked['lat'], longitude: picked['lng']);
  }

  Widget _workAreaCard() {
    final area = _workArea ?? const <String, dynamic>{};
    final lat = (area['latitude'] as num?)?.toDouble();
    final lng = (area['longitude'] as num?)?.toDouble();
    final radius = (area['radiusMeters'] as num?)?.toInt();
    final label = (area['label'] ?? '').toString().trim();
    final address = (area['addressLine'] ?? '').toString().trim();
    final updatedAt = (area['updatedAt'] ?? '').toString();
    return Container(
      margin: const EdgeInsets.only(top: 10),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(14), border: Border.all(color: const Color(0xFFE0DDD6))),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        const Row(children: [Icon(Icons.place_outlined, color: Color(0xFFD8572A)), SizedBox(width: 8), Expanded(child: Text('Work area', style: TextStyle(fontWeight: FontWeight.w700)))]),
        const SizedBox(height: 6),
        Text(lat == null ? 'Pin where you work from so dispatch and merchants can find you nearby.' : '${label.isEmpty ? 'My work area' : label}${address.isEmpty ? '' : ' · $address'}'),
        if (lat != null && lng != null)
          Padding(padding: const EdgeInsets.only(top: 4), child: Text('Pinned: ${lat.toStringAsFixed(5)}, ${lng.toStringAsFixed(5)}${radius == null ? '' : ' · ${radius}m radius'}', style: const TextStyle(fontSize: 12, color: Color(0xFF5A6258)))),
        if (updatedAt.isNotEmpty)
          Padding(padding: const EdgeInsets.only(top: 2), child: Text('Updated: $updatedAt', style: const TextStyle(fontSize: 11, color: Color(0xFF7A7A72)))),
        const SizedBox(height: 10),
        TextField(controller: _workAreaLabel, decoration: const InputDecoration(labelText: 'Area label (e.g. Bole, Piassa)', border: OutlineInputBorder())),
        const SizedBox(height: 8),
        TextField(controller: _workAreaAddress, decoration: const InputDecoration(labelText: 'Work address / landmark (optional)', border: OutlineInputBorder())),
        const SizedBox(height: 8),
        TextField(controller: _workAreaRadius, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'Work radius meters', border: OutlineInputBorder())),
        const SizedBox(height: 10),
        Wrap(spacing: 8, runSpacing: 8, children: [
          FilledButton.icon(onPressed: _savingWorkArea ? null : () => _saveWorkArea(), icon: const Icon(Icons.my_location), label: Text(_savingWorkArea ? 'Saving…' : 'I work from here (current location)')),
          OutlinedButton.icon(onPressed: _savingWorkArea ? null : _pickWorkAreaOnMap, icon: const Icon(Icons.map_outlined), label: const Text('Pin on map')),
        ]),
      ]),
    );
  }

  Widget _locationChecklistCard(AppLocalizations l10n) {
    return Container(
      margin: const EdgeInsets.fromLTRB(20, 8, 20, 2),
      padding: const EdgeInsets.fromLTRB(16, 12, 12, 10),
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.surface,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: const Color(0xFFD5DCD3)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            l10n.locationChecklistTitle,
            style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 6),
          _checklistRow(
            done: _locationConsent,
            title: l10n.allowLocation,
            action: _locationConsent ? null : _enableLocationSharing,
          ),
          if (_locationConsent)
            _checklistRow(
              done: _location.backgroundEnabled,
              title: l10n.allowBackground,
              action: _location.backgroundEnabled
                  ? null
                  : _openBackgroundLocationSettings,
            ),
        ],
      ),
    );
  }

  Widget _checklistRow({
    required bool done,
    required String title,
    required Future<void> Function()? action,
  }) {
    return SizedBox(
      height: 56,
      child: Row(
        children: [
          Icon(
            done ? Icons.check_circle : Icons.radio_button_unchecked,
            size: 20,
            color: done ? const Color(0xFF28744C) : const Color(0xFFB26A00),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              title,
              style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
            ),
          ),
          if (action != null)
            TextButton(
              onPressed: () => unawaited(action()),
              child: const Text('Fix'),
            ),
        ],
      ),
    );
  }

  Widget _onDutyControls(bool online, bool approved, Map<String, dynamic> availability) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 4, 12, 8),
        child: Column(
          children: [
            SwitchListTile.adaptive(
              contentPadding: EdgeInsets.zero,
              title: const Text('Accept new offers'),
              subtitle: const Text('Pause this while you are on a delivery.'),
              value: availability['acceptingOffers'] == true,
              onChanged: online && approved && !busy
                  ? (value) => _setAvailability(accepting: value)
                  : null,
              activeThumbColor: const Color(0xFF88C9A3),
            ),
            SizedBox(
              width: double.infinity,
              height: 48,
              child: OutlinedButton.icon(
                onPressed:
                    busy || !_locationConsent || (!online && activeDelivery == null)
                        ? null
                        : _sendLocation,
                icon: const Icon(Icons.my_location),
                label: const Text('Send location heartbeat'),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _statCard(String title, String value, IconData icon) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Row(
          children: [
            Icon(icon, color: const Color(0xFF2F6B4F)),
            const SizedBox(width: 10),
            Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  title,
                  style: const TextStyle(
                    color: Color(0xFF6B7468),
                    fontSize: 12,
                  ),
                ),
                Text(
                  value,
                  style: const TextStyle(
                    fontWeight: FontWeight.w800,
                    fontSize: 20,
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _offerCard(Map<String, dynamic> offer) {
    final theme = Theme.of(context);
    final remaining = _offerRemaining(offer);
    final expired = remaining <= Duration.zero;
    final canAccept = _canAcceptOffer(offer);
    final compensationMinor =
        (offer['compensationMinor'] as num? ?? 0).toInt();
    final tipMinor = (offer['tipMinor'] as num? ?? 0).toInt();
    final deductionsMinor = (offer['deductionsMinor'] as num? ?? 0).toInt();
    final payout = money(
      compensationMinor - (deductionsMinor > 0 ? deductionsMinor : 0),
      offer['currency']?.toString(),
    );
    final distanceToPickup =
        (offer['distanceToPickupMeters'] as num? ?? 0) / 1000;
    final deliveryDistance = offer['deliveryDistanceMeters'] as num?;
    final totalDistance = deliveryDistance == null
        ? null
        : deliveryDistance / 1000;
    final pickupLat = offer['pickupLatitude'] as num?;
    final pickupLng = offer['pickupLongitude'] as num?;
    final areaLat = offer['dropoffAreaLatitude'] as num?;
    final areaLng = offer['dropoffAreaLongitude'] as num?;
    final availability = asMap(profile?['availability']);
    final online = availability['isOnline'] == true;
    final acceptingOffers = availability['acceptingOffers'] == true;
    final approved = (profile?['status']?.toString() ?? '') == 'approved';
    String? eligibilityNote;
    if (busy) {
      eligibilityNote = 'Updating your delivery state.';
    } else if (expired) {
      eligibilityNote = 'This offer expired. Waiting for the next delivery.';
    } else if (activeDelivery != null || activeParcel != null) {
      eligibilityNote =
          'Finish your active delivery before accepting another offer.';
    } else if (!online) {
      eligibilityNote =
          'You are offline. Go online to receive and accept offers.';
    } else if (!acceptingOffers) {
      eligibilityNote =
          'Offer intake is paused. Resume accepting offers to take this delivery.';
    } else if (!approved) {
      eligibilityNote =
          'Your courier account is still awaiting operations approval.';
    }

    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Card(
        elevation: 0,
        color: expired
            ? const Color(0xFFFCEDEC)
            : const Color(0xFFF4F9F4),
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(18),
          side: BorderSide(
            color: expired
                ? const Color(0xFFEAC3BE)
                : const Color(0xFFB6D9C2),
            width: 1.5,
          ),
        ),
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Row(
                children: [
                  OfferCountdownRing(
                    remaining: remaining,
                    totalSeconds: offerCountdownSeconds,
                  ),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          expired
                              ? 'Offer expired'
                              : 'New delivery offer',
                          style: TextStyle(
                            color: expired
                                ? const Color(0xFFB71C1C)
                                : const Color(0xFF2F6B4F),
                            fontSize: 12,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        Text(
                          payout,
                          style: theme.textTheme.displaySmall?.copyWith(
                            fontWeight: FontWeight.w900,
                            color: expired
                                ? const Color(0xFFB71C1C)
                                : const Color(0xFF144C30),
                            height: 1.05,
                          ),
                        ),
                        Text(
                          '${offer['orderNumber']?.toString() ?? 'Offer'}'
                          '${tipMinor > 0 ? ' · includes ${money(tipMinor, offer['currency']?.toString())} tip' : ''}',
                          style: const TextStyle(
                            fontSize: 12,
                            color: Color(0xFF6B7468),
                          ),
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              OfferRoutePreview(
                styleUrl: '$apiBaseUrl/v1/maps/styles/standard/style.json',
                pickup: pickupLat != null && pickupLng != null
                    ? LatLng(pickupLat.toDouble(), pickupLng.toDouble())
                    : null,
                dropoffArea: areaLat != null && areaLng != null
                    ? LatLng(areaLat.toDouble(), areaLng.toDouble())
                    : null,
              ),
              const SizedBox(height: 12),
              _stopRow(
                Icons.storefront,
                'Pickup',
                offer['merchantName']?.toString() ?? 'Merchant',
                offer['pickupAddress']?.toString(),
              ),
              const SizedBox(height: 8),
              _stopRow(
                Icons.location_on_outlined,
                'Drop-off area',
                offer['deliveryArea']?.toString() ??
                    offer['deliveryAddress']?.toString() ??
                    'Approximate area',
                'Exact address shared after you accept',
              ),
              const SizedBox(height: 12),
              Row(
                children: [
                  Expanded(
                    child: _offerDistanceTile(
                      'To pickup',
                      '${distanceToPickup.toStringAsFixed(1)} km',
                    ),
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: _offerDistanceTile(
                      'Total distance',
                      totalDistance == null
                          ? '—'
                          : '${totalDistance.toStringAsFixed(1)} km',
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 14),
              Row(
                children: [
                  Expanded(
                    child: SizedBox(
                      height: 56,
                      child: OutlinedButton(
                        onPressed: (!busy && !expired)
                            ? () => _rejectOffer(offer)
                            : null,
                        child: const Text(
                          'Decline',
                          style: TextStyle(fontWeight: FontWeight.w800),
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(width: 10),
                  Expanded(
                    flex: 2,
                    child: SizedBox(
                      height: 56,
                      child: FilledButton(
                        onPressed: canAccept ? () => _acceptOffer(offer) : null,
                        child: const Text(
                          'Accept',
                          style: TextStyle(
                            fontSize: 18,
                            fontWeight: FontWeight.w900,
                          ),
                        ),
                      ),
                    ),
                  ),
                ],
              ),
              if (eligibilityNote != null) ...[
                const SizedBox(height: 8),
                Text(
                  eligibilityNote,
                  style: const TextStyle(
                    color: Color(0xFFB26A00),
                    fontSize: 12,
                    height: 1.4,
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }

  Widget _offerDistanceTile(String label, String value) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: Colors.white,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: const Color(0xFFDCE4DC)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            style: const TextStyle(
              fontSize: 11,
              color: Color(0xFF6B7468),
              fontWeight: FontWeight.w700,
            ),
          ),
          const SizedBox(height: 2),
          Text(
            value,
            style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w900),
          ),
        ],
      ),
    );
  }

  Widget _parcelRequestCard(Map<String, dynamic> request) {
    final availability = asMap(profile?['availability']);
    final online = availability['isOnline'] == true;
    final accepting = availability['acceptingOffers'] == true;
    final approved = profile?['status']?.toString() == 'approved';
    final isOffer = request['dispatchOfferId'] != null;
    final canAccept =
        approved &&
        online &&
        accepting &&
        activeDelivery == null &&
        activeParcel == null &&
        !busy;
    final isDriverRequest = request['requestMode']?.toString() == 'driver_request';
    final price = (request['estimatedPriceMinor'] as num?)?.toDouble();
    return Card(
      margin: const EdgeInsets.only(bottom: 10),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(
                  isDriverRequest
                      ? Icons.local_taxi_outlined
                      : Icons.inventory_2_outlined,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    isDriverRequest
                        ? 'Driver request'
                        : '${request['deliveryTypeLabel'] ?? 'Parcel'} · ${label(request['packageSize']?.toString() ?? 'small')}',
                    style: const TextStyle(fontWeight: FontWeight.w800),
                  ),
                ),
                if (price != null)
                  Text(
                    '${request['currency'] ?? 'ETB'} ${(price / 100).toStringAsFixed(2)}',
                    style: const TextStyle(fontWeight: FontWeight.w800),
                  ),
              ],
            ),
            const SizedBox(height: 10),
            if (!isDriverRequest)
              Text(
                request['packageDescription']?.toString() ?? 'Parcel delivery',
              )
            else if ((request['notes']?.toString() ?? '').trim().isNotEmpty)
              Text(request['notes'].toString().trim()),
            const SizedBox(height: 8),
            _parcelAddressRow(
              Icons.upload_rounded,
              request['pickupAddressLine']?.toString() ?? 'Pickup location',
            ),
            const SizedBox(height: 4),
            _parcelAddressRow(
              Icons.flag_rounded,
              request['dropoffAddressLine']?.toString() ?? 'Drop-off location',
            ),
            if (request['distanceToPickupMeters'] != null) ...[
              const SizedBox(height: 8),
              Text(
                'Pickup ${(request['distanceToPickupMeters'] as num).toInt()} m away',
                style: const TextStyle(color: Color(0xFF6B7468), fontSize: 12),
              ),
            ],
            if (isOffer) ...[
              const SizedBox(height: 6),
              Text(
                request['offerExpiresAt'] == null
                    ? 'Courier offer'
                    : 'Courier offer · expires ${shortDate(request['offerExpiresAt']?.toString())}',
                style: const TextStyle(
                  color: Color(0xFFB26A00),
                  fontWeight: FontWeight.w700,
                  fontSize: 12,
                ),
              ),
            ],
            const SizedBox(height: 12),
            if (isOffer)
              Row(
                children: [
                  Expanded(
                    child: FilledButton(
                      onPressed: canAccept
                          ? () => _acceptParcel(request)
                          : null,
                      child: Text(
                        !approved
                            ? 'Courier approval required'
                            : !online || !accepting
                            ? 'Go online to accept'
                            : activeDelivery != null || activeParcel != null
                            ? 'Finish active work first'
                            : busy
                            ? 'Updating…'
                            : 'Accept offer',
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  OutlinedButton(
                    onPressed: busy ? null : () => _rejectParcel(request),
                    child: const Text('Pass'),
                  ),
                ],
              )
            else
              SizedBox(
                width: double.infinity,
                child: FilledButton(
                  onPressed: canAccept ? () => _acceptParcel(request) : null,
                  child: Text(
                    !approved
                        ? 'Courier approval required'
                        : !online || !accepting
                        ? 'Go online and accept offers'
                        : activeDelivery != null
                        ? 'Finish active delivery first'
                        : busy
                        ? 'Updating…'
                        : 'Accept parcel',
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }

  Widget _activeParcelCard(Map<String, dynamic> parcel) {
    final isDriverRequest = parcel['requestMode']?.toString() == 'driver_request';
    final requiresCode = !isDriverRequest || parcel['requiresDeliveryCode'] != false;
    final status = parcel['status']?.toString() ?? 'assigned';
    final pickup = asMap(parcel['pickup']);
    final dropoff = asMap(parcel['dropoff']);
    final recipient = asMap(parcel['recipient']);
    final nextAction = switch (status) {
      'assigned' => 'picked_up',
      'picked_up' => 'in_transit',
      'in_transit' => 'delivered',
      _ => null,
    };
    final actionLabel = switch (nextAction) {
      'picked_up' => isDriverRequest ? 'Confirm pickup' : 'Confirm pickup',
      'in_transit' => isDriverRequest ? 'Start trip' : 'Start delivery',
      'delivered' => isDriverRequest
          ? (requiresCode ? 'Confirm arrival with code' : 'Complete trip')
          : 'Confirm recipient handoff',
      _ => null,
    };
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(
                  isDriverRequest
                      ? Icons.local_taxi_outlined
                      : Icons.local_shipping_outlined,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    '${isDriverRequest ? 'Driver request' : (parcel['deliveryTypeLabel'] ?? 'Parcel')} · ${label(status)}',
                    style: const TextStyle(fontWeight: FontWeight.w800),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            _parcelAddressRow(
              Icons.upload_rounded,
              pickup['addressLine']?.toString() ?? 'Pickup location',
            ),
            const SizedBox(height: 6),
            _parcelAddressRow(
              Icons.flag_rounded,
              dropoff['addressLine']?.toString() ?? 'Drop-off location',
            ),
            if (recipient['name'] != null || recipient['phoneE164'] != null) ...[
              const SizedBox(height: 8),
              Text(
                '${isDriverRequest ? 'Contact' : 'Recipient'}: ${[recipient['name'], recipient['phoneE164']].where((v) => v != null && v.toString().isNotEmpty).join(' · ')}',
                style: const TextStyle(fontSize: 13),
              ),
            ],
            if (!isDriverRequest &&
                (parcel['packageDescription']?.toString() ?? '')
                    .isNotEmpty) ...[
              const SizedBox(height: 6),
              Text(
                'Package: ${parcel['packageDescription']}',
                style: const TextStyle(fontSize: 13),
              ),
            ],
            if ((parcel['notes']?.toString() ?? '').trim().isNotEmpty) ...[
              const SizedBox(height: 6),
              Text(
                'Note: ${parcel['notes']}',
                style: const TextStyle(fontSize: 13),
              ),
            ],
            if (actionLabel != null) ...[
              const SizedBox(height: 14),
              SizedBox(
                width: double.infinity,
                child: FilledButton(
                  onPressed: busy
                      ? null
                      : () => _advanceParcel(parcel, nextAction!),
                  child: Text(actionLabel),
                ),
              ),
            ],
            if (status == 'in_transit') ...[
              const SizedBox(height: 8),
              Text(
                requiresCode
                    ? 'Ask the recipient for their six-digit handoff code before confirming delivery.'
                    : 'No handoff code is required for this driver request. Complete the trip once you arrive.',
                style: const TextStyle(fontSize: 12, color: Color(0xFF6B7468)),
              ),
            ],
          ],
        ),
      ),
    );
  }

  Widget _parcelAddressRow(IconData icon, String value) => Row(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Icon(icon, size: 17, color: const Color(0xFF536259)),
      const SizedBox(width: 8),
      Expanded(child: Text(value, style: const TextStyle(fontSize: 13))),
    ],
  );

  Widget _returnCard(Map<String, dynamic> delivery) {
    final failure = asMap(delivery['failure']);
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Card(
        child: ListTile(
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 16,
            vertical: 6,
          ),
          leading: const Icon(
            Icons.assignment_return_outlined,
            color: Color(0xFFB26A00),
          ),
          title: Text(
            delivery['orderNumber']?.toString() ?? 'Return',
            style: const TextStyle(fontWeight: FontWeight.w800),
          ),
          subtitle: Text(
            '${delivery['merchantName'] ?? 'Merchant'} · ${failure['reasonLabel'] ?? 'Failed delivery'}',
          ),
          trailing: TextButton(
            onPressed: () => _openDelivery(delivery),
            child: const Text('Open'),
          ),
        ),
      ),
    );
  }

  Widget _activeDeliveryCard(Map<String, dynamic> delivery) {
    final theme = Theme.of(context);
    final assignmentStatus = delivery['assignmentStatus']?.toString();
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(18),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Expanded(
                  child: Text(
                    delivery['orderNumber']?.toString() ?? 'Delivery',
                    style: theme.textTheme.titleLarge?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 9,
                    vertical: 5,
                  ),
                  decoration: BoxDecoration(
                    color: const Color(0xFFE4F0E8),
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Text(
                    label(assignmentStatus),
                    style: const TextStyle(
                      color: Color(0xFF2F6B4F),
                      fontSize: 11,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            _stopRow(
              Icons.storefront,
              'Pickup',
              delivery['merchantName']?.toString() ?? '',
              delivery['pickupAddress']?.toString(),
            ),
            const SizedBox(height: 10),
            _stopRow(
              Icons.location_on_outlined,
              'Drop-off',
              delivery['customerName']?.toString() ?? 'Customer',
              delivery['deliveryAddress']?.toString(),
            ),
            if (delivery['customerPhone'] != null) ...[
              const SizedBox(height: 8),
              Text(
                'Customer phone: ${delivery['customerPhone']}',
                style: const TextStyle(fontSize: 13),
              ),
            ],
            const SizedBox(height: 12),
            Row(
              children: [
                Expanded(
                  child: Text(
                    'Your earning',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: const Color(0xFF6B7468),
                    ),
                  ),
                ),
                Text(
                  money(
                    delivery['courierEarningMinor'] as num?,
                    delivery['currency']?.toString(),
                  ),
                  style: const TextStyle(fontWeight: FontWeight.w800),
                ),
              ],
            ),
            const SizedBox(height: 14),
            FilledButton.icon(
              onPressed: busy ? null : () => _openDelivery(delivery),
              icon: const Icon(Icons.assignment_outlined),
              label: const Text('Open delivery'),
            ),
          ],
        ),
      ),
    );
  }

  Widget _stopRow(IconData icon, String title, String name, String? address) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(icon, size: 19, color: const Color(0xFF2F6B4F)),
        const SizedBox(width: 10),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                title,
                style: const TextStyle(
                  fontSize: 11,
                  color: Color(0xFF6B7468),
                  fontWeight: FontWeight.w700,
                ),
              ),
              Text(name, style: const TextStyle(fontWeight: FontWeight.w700)),
              if (address != null && address.isNotEmpty)
                Text(
                  address,
                  style: const TextStyle(
                    fontSize: 12,
                    color: Color(0xFF6B7468),
                  ),
                ),
            ],
          ),
        ),
      ],
    );
  }

  Widget _earningsView() {
    final theme = Theme.of(context);
    final data = earnings ?? <String, dynamic>{};
    final payouts = asList(data['payouts']);
    final recent = asList(data['recentDeliveries']);
    final weekly = asList(data['weeklyEarnings']);
    final cash = asMap(data['cashOnHand']);
    final cashItems = asList(cash['items']);
    final showSummary =
        _earningsFilter == 'all' || _earningsFilter == 'summary';
    final showDeliveries =
        _earningsFilter == 'all' || _earningsFilter == 'deliveries';
    final showPayouts =
        _earningsFilter == 'all' || _earningsFilter == 'payouts';
    final showParcels =
        _earningsFilter == 'all' || _earningsFilter == 'parcels';
    final todayMinor = (data['todayEarningsMinor'] as num?) ??
        (weekly.isNotEmpty ? (weekly.last['earningsMinor'] as num? ?? 0) : 0);
    final todayDeliveries = (data['todayDeliveries'] as num?) ??
        (weekly.isNotEmpty ? (weekly.last['deliveries'] as num? ?? 0) : 0);
    final maxWeek = weekly.fold<num>(0, (max, day) {
      final value = (day['earningsMinor'] as num?) ?? 0;
      return value > max ? value : max;
    });
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
          child: _earningsFilterBar(),
        ),
        Expanded(
          child: RefreshIndicator(
            onRefresh: _refreshData,
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: const EdgeInsets.fromLTRB(20, 8, 20, 30),
              children: [
                if (error != null) ...[
                  ErrorBanner(message: error!),
                  const SizedBox(height: 12),
                ],
                if (showSummary) ...[
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(20),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text('Today\'s earnings',
                              style: theme.textTheme.labelLarge?.copyWith(color: theme.colorScheme.onSurfaceVariant)),
                          const SizedBox(height: 8),
                          Text(money(todayMinor),
                              style: theme.textTheme.headlineMedium?.copyWith(fontWeight: FontWeight.w900)),
                          const SizedBox(height: 4),
                          Text('${todayDeliveries.toInt()} completed deliveries today',
                              style: const TextStyle(color: Color(0xFF6B7468), fontSize: 13)),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 12),
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(18),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Row(children: [
                            Expanded(child: Text('This week', style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w800))),
                            Text(money(weekly.fold<num>(0, (sum, d) => sum + ((d['earningsMinor'] as num?) ?? 0))),
                                style: const TextStyle(fontWeight: FontWeight.w700, color: Color(0xFF2F6B4F))),
                          ]),
                          const SizedBox(height: 14),
                          SizedBox(
                            height: 132,
                            child: Row(
                              crossAxisAlignment: CrossAxisAlignment.end,
                              children: weekly.isEmpty
                                  ? [const Expanded(child: Center(child: Text('No weekly data yet.', style: TextStyle(color: Color(0xFF6B7468)))))]
                                  : weekly.map((day) {
                                      final minor = (day['earningsMinor'] as num?) ?? 0;
                                      final h = maxWeek <= 0 ? 8.0 : (28 + (84 * (minor / maxWeek))).toDouble();
                                      final isToday = day == weekly.last;
                                      final date = DateTime.tryParse(day['date']?.toString() ?? '');
                                      final labelDay = date == null ? '' : const ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][date.weekday - 1];
                                      return Expanded(
                                        child: Padding(
                                          padding: const EdgeInsets.symmetric(horizontal: 3),
                                          child: Column(
                                            mainAxisAlignment: MainAxisAlignment.end,
                                            children: [
                                              Text(minor == 0 ? '' : '${(minor / 100).round()}',
                                                  style: const TextStyle(fontSize: 9, color: Color(0xFF6B7468))),
                                              const SizedBox(height: 4),
                                              Container(
                                                height: h,
                                                decoration: BoxDecoration(
                                                  color: isToday ? const Color(0xFF2F6B4F) : const Color(0xFFB9D7C8),
                                                  borderRadius: BorderRadius.circular(8),
                                                ),
                                              ),
                                              const SizedBox(height: 6),
                                              Text(labelDay, style: TextStyle(fontSize: 11, fontWeight: isToday ? FontWeight.w700 : FontWeight.w500)),
                                            ],
                                          ),
                                        ),
                                      );
                                    }).toList(),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 12),
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(18),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Row(children: [
                          const Icon(Icons.payments_outlined, color: Color(0xFF2F6B4F)),
                          const SizedBox(width: 10),
                          Expanded(child: Text('Cash on hand', style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w800))),
                          Text(money(cash['amountMinor'] as num?, cash['currency']?.toString()),
                              style: const TextStyle(fontWeight: FontWeight.w900, fontSize: 16)),
                        ]),
                        const SizedBox(height: 6),
                        Text('${(cash['itemCount'] as num? ?? cashItems.length).toInt()} cash deliveries to hand in.',
                            style: const TextStyle(color: Color(0xFF6B7468), fontSize: 13)),
                        if (cashItems.isNotEmpty) ...[
                          const SizedBox(height: 10),
                          ...cashItems.take(3).map((item) => Padding(
                                padding: const EdgeInsets.only(bottom: 6),
                                child: Row(children: [
                                  Expanded(child: Text(item['orderNumber']?.toString() ?? 'Order', style: const TextStyle(fontWeight: FontWeight.w600))),
                                  Text(money(item['amountMinor'] as num?, item['currency']?.toString()), style: const TextStyle(color: Color(0xFF6B7468))),
                                ]),
                              )),
                        ],
                      ]),
                    ),
                  ),
                  const SizedBox(height: 12),
                  Row(children: [
                    Expanded(child: _darkStat('Lifetime', money(data['lifetimeEarningsMinor'] as num?))),
                    const SizedBox(width: 12),
                    Expanded(child: _darkStat('Pending payout', money(data['pendingPayoutMinor'] as num?))),
                  ]),
                  const SizedBox(height: 10),
                  Row(children: [
                    Expanded(child: _darkStat('Tips', money(data['tipsMinor'] as num?))),
                    const SizedBox(width: 12),
                    Expanded(child: _darkStat('Deductions', money(_deductions(data, payouts)))),
                  ]),
                  const SizedBox(height: 14),
                  Row(
                    children: [
                      Expanded(child: _statCard('Completed', '${data['completedDeliveries'] ?? 0}', Icons.check_circle_outline)),
                      const SizedBox(width: 10),
                      Expanded(child: _statCard('Acceptance', '${(((data['acceptanceRate'] as num?) ?? 0.75) * 100).toStringAsFixed(0)}%', Icons.percent)),
                      const SizedBox(width: 10),
                      Expanded(child: _statCard('Payouts', '${payouts.length}', Icons.account_balance_wallet_outlined)),
                    ],
                  ),
                  const SizedBox(height: 14),
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(18),
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Row(children: [
                          const Icon(Icons.support_agent_outlined, color: Color(0xFF2F6B4F)),
                          const SizedBox(width: 10),
                          Expanded(child: Text('Earnings support', style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w800))),
                          OutlinedButton.icon(
                            onPressed: busy ? null : _earningsDisputeModal,
                            icon: const Icon(Icons.report_problem_outlined, size: 16),
                            label: const Text('Report issue', style: TextStyle(fontSize: 12)),
                            style: OutlinedButton.styleFrom(padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4), minimumSize: const Size(0, 32)),
                          ),
                        ]),
                        const SizedBox(height: 6),
                        const Text('Flag missing earnings, incorrect deductions or payout problems. Operations review these against financial records.',
                            style: TextStyle(color: Color(0xFF6B7468), fontSize: 13)),
                        if (disputes.isNotEmpty) ...[
                          const SizedBox(height: 12),
                          ...disputes.map((dispute) => Padding(
                                padding: const EdgeInsets.only(bottom: 8),
                                child: Text('${dispute['subject'] ?? 'Dispute'} · ${label(dispute['status']?.toString())} · ${shortDate(dispute['updatedAt']?.toString())}',
                                    style: const TextStyle(color: Color(0xFF6B7468), fontSize: 12)),
                              )),
                        ],
                      ]),
                    ),
                  ),
                  const SizedBox(height: 22),
                ],
                if (showDeliveries) ...[
                  Text('Recent deliveries', style: theme.textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
                  const SizedBox(height: 8),
                  if (recent.isEmpty)
                    const Text('Delivered orders will appear here.', style: TextStyle(color: Color(0xFF6B7468))),
                  ...recent.map((item) {
                    final breakdown = asMap(item['breakdown']);
                    final currency = item['currency']?.toString();
                    final base = (breakdown['baseDistanceMinor'] as num?) ?? (item['earningMinor'] as num? ?? 0);
                    final tip = (breakdown['tipMinor'] as num?) ?? (item['tipMinor'] as num? ?? 0);
                    final bonus = (breakdown['bonusMinor'] as num?) ?? 0;
                    final deduction = breakdown['deductionsMinor'] as num?;
                    final total = (item['earningMinor'] as num? ?? 0) + (item['tipMinor'] as num? ?? 0);
                    final parts = <String>['Base ${money(base, currency)}', 'Tip ${money(tip, currency)}', 'Bonus ${money(bonus, currency)}'];
                    if (deduction != null) parts.add('Deduction ${money(deduction, currency)}');
                    return Card(
                      margin: const EdgeInsets.only(bottom: 8),
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(14, 12, 8, 8),
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Row(children: [
                            Expanded(child: Text(item['orderNumber']?.toString() ?? '', style: const TextStyle(fontWeight: FontWeight.w800))),
                            Text(money(total, currency), style: const TextStyle(fontWeight: FontWeight.w800)),
                            IconButton(
                              tooltip: 'View details',
                              onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => DeliveryDetailScreen(item: Map<String, dynamic>.from(item)))),
                              icon: const Icon(Icons.chevron_right_rounded),
                            ),
                            IconButton(
                              tooltip: 'Dispute this earning',
                              onPressed: busy ? null : () => _earningsDisputeModal(orderRef: item['orderNumber']?.toString()),
                              icon: const Icon(Icons.flag_outlined, size: 20),
                            ),
                          ]),
                          Text('${shortDate(item['deliveredAt']?.toString())} · ${item['paymentMethod']?.toString() == 'cash' ? 'Cash collected' : 'Paid in app'}',
                              style: const TextStyle(color: Color(0xFF6B7468), fontSize: 12)),
                          const SizedBox(height: 6),
                          Text(parts.join(' · '), style: const TextStyle(color: Color(0xFF6B7468), fontSize: 12)),
                        ]),
                      ),
                    );
                  }),
                  const SizedBox(height: 20),
                ],
                if (showParcels) ...[
                  Text('Parcel history', style: theme.textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
                  const SizedBox(height: 8),
                  const Text('Completed parcel earnings appear after confirmed delivery; other amounts are estimates.',
                      style: TextStyle(color: Color(0xFF6B7468), fontSize: 12)),
                  const SizedBox(height: 8),
                  if (parcelHistory.isEmpty)
                    const Text('Completed or cancelled parcel requests will appear here.', style: TextStyle(color: Color(0xFF6B7468))),
                  ...parcelHistory.map((parcel) {
                    final earning = parcel['courierEarningMinor'] as num?;
                    final isEarned = parcel['feeStatus'] == 'earned' && earning != null;
                    final status = parcel['status']?.toString() ?? '';
                    final statusColor = switch (status) {
                      'delivered' || 'completed' => const Color(0xFF2F6B4F),
                      'cancelled' || 'failed' || 'expired' => const Color(0xFFB83A3A),
                      _ => const Color(0xFF6B7468),
                    };
                    return Card(
                      margin: const EdgeInsets.only(bottom: 8),
                      child: Padding(
                        padding: const EdgeInsets.fromLTRB(14, 12, 14, 12),
                        child: Row(children: [
                          Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                            Text('${parcel['deliveryTypeLabel'] ?? 'Parcel'} · ${parcel['packageDescription'] ?? 'Delivery'}',
                                maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700)),
                            const SizedBox(height: 4),
                            Text('${isEarned ? 'Courier earning' : 'Estimate · no earning recorded'} · ${shortDate(parcel['deliveredAt']?.toString() ?? parcel['requestedAt']?.toString())}',
                                style: const TextStyle(color: Color(0xFF6B7468), fontSize: 12)),
                          ])),
                          const SizedBox(width: 10),
                          Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
                            Text(money(isEarned ? earning : parcel['quotedFeeMinor'] as num?, parcel['currency']?.toString()),
                                style: TextStyle(fontSize: 13, color: isEarned ? Theme.of(context).colorScheme.primary : const Color(0xFF6B7468), fontWeight: FontWeight.w700)),
                            const SizedBox(height: 6),
                            Container(
                              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                              decoration: BoxDecoration(color: statusColor.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(999)),
                              child: Text(label(status), style: TextStyle(color: statusColor, fontSize: 11, fontWeight: FontWeight.w700)),
                            ),
                          ]),
                        ]),
                      ),
                    );
                  }),
                  const SizedBox(height: 20),
                ],
                if (showPayouts) ...[
                  Text('Payouts', style: theme.textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
                  const SizedBox(height: 8),
                  if (payouts.isEmpty)
                    const Text('Payout statements will appear here.', style: TextStyle(color: Color(0xFF6B7468))),
                  ...payouts.map((payout) {
                    final status = payout['status']?.toString() ?? 'pending';
                    final statusColor = status == 'paid' ? const Color(0xFF2F6B4F) : status == 'failed' ? const Color(0xFFB83A3A) : const Color(0xFF8A6A1F);
                    return Card(
                      margin: const EdgeInsets.only(bottom: 8),
                      child: ListTile(
                        title: Text('${shortDate(payout['periodStart']?.toString())} – ${shortDate(payout['periodEnd']?.toString())}'),
                        subtitle: Text('Gross ${money(payout['grossEarningsMinor'] as num?, payout['currency']?.toString())} · Deductions ${money(payout['deductionsMinor'] as num?, payout['currency']?.toString())}'),
                        trailing: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.end, children: [
                          Text(money(payout['netPayableMinor'] as num?, payout['currency']?.toString()), style: const TextStyle(fontWeight: FontWeight.w800)),
                          const SizedBox(height: 4),
                          Container(
                            padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
                            decoration: BoxDecoration(color: statusColor.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(999)),
                            child: Text(label(status), style: TextStyle(color: statusColor, fontSize: 11, fontWeight: FontWeight.w700)),
                          ),
                        ]),
                        onTap: busy ? null : () => _earningsDisputeModal(payoutId: payout['id']?.toString()),
                      ),
                    );
                  }),
                ],
              ],
            ),
          ),
        ),
      ],
    );
  }

  num _lifetimeDeductions(List<Map<String, dynamic>> payouts) {
    var total = 0;
    for (final payout in payouts) {
      total += (payout['deductionsMinor'] as num? ?? 0).toInt();
    }
    return total;
  }

  num _deductions(
    Map<String, dynamic> data,
    List<Map<String, dynamic>> payouts,
  ) => (data['deductionsMinor'] as num?) ?? _lifetimeDeductions(payouts);

  Widget _darkStat(String title, String value) {
    final theme = Theme.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          title,
          style: theme.textTheme.bodySmall?.copyWith(
            color: theme.colorScheme.onSurfaceVariant,
          ),
        ),
        const SizedBox(height: 2),
        Text(
          value,
          style: theme.textTheme.bodyMedium?.copyWith(
            fontWeight: FontWeight.w600,
          ),
        ),
      ],
    );
  }

  Future<void> _uploadDocumentModal([String? initialType]) async {
    String selectedType = initialType ?? 'national_id';
    final docTypes = <String, String>{
      'national_id': 'National ID / Passport',
      'driving_license': 'Driving License',
      'vehicle_registration': 'Vehicle Logbook / Registration',
      'insurance': 'Vehicle Insurance Policy',
      'profile_photo': 'Courier Profile Photo',
    };

    final picker = ImagePicker();
    final picked = await picker.pickImage(
      source: ImageSource.gallery,
      maxWidth: 1600,
      imageQuality: 85,
    );
    if (picked == null || !mounted) return;
    final bytes = await picked.readAsBytes();
    if (bytes.length > 5 * 1024 * 1024) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Document must be 5 MB or smaller.')),
      );
      return;
    }
    final contentType = picked.mimeType ?? 'image/jpeg';
    if (!const {
      'image/jpeg',
      'image/png',
      'image/webp',
      'application/pdf',
    }.contains(contentType)) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Use a JPEG, PNG, WebP, or PDF document.'),
        ),
      );
      return;
    }

    if (!mounted) return;
    final confirmed = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (sheetContext) {
        return StatefulBuilder(
          builder: (sheetContext, setSheetState) {
            return Padding(
              padding: EdgeInsets.fromLTRB(
                20,
                20,
                20,
                20 + MediaQuery.of(sheetContext).viewInsets.bottom,
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      const Icon(
                        Icons.verified_outlined,
                        color: Color(0xFF2F6B4F),
                      ),
                      const SizedBox(width: 8),
                      Text(
                        'Upload verification document',
                        style: Theme.of(sheetContext).textTheme.titleLarge
                            ?.copyWith(fontWeight: FontWeight.w800),
                      ),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Text(
                    'Selected: ${picked.name} (${(bytes.length / 1024).toStringAsFixed(0)} KB)',
                    style: const TextStyle(
                      color: Color(0xFF6B7468),
                      fontSize: 13,
                    ),
                  ),
                  const SizedBox(height: 14),
                  DropdownButtonFormField<String>(
                    initialValue: selectedType,
                    decoration: const InputDecoration(
                      labelText: 'Document type',
                    ),
                    items: docTypes.entries
                        .map(
                          (entry) => DropdownMenuItem(
                            value: entry.key,
                            child: Text(entry.value),
                          ),
                        )
                        .toList(),
                    onChanged: (value) {
                      if (value != null) {
                        setSheetState(() => selectedType = value);
                      }
                    },
                  ),
                  const SizedBox(height: 16),
                  SizedBox(
                    width: double.infinity,
                    child: FilledButton.icon(
                      onPressed: () => Navigator.pop(sheetContext, true),
                      icon: const Icon(Icons.cloud_upload_outlined),
                      label: const Text('Submit for review'),
                    ),
                  ),
                ],
              ),
            );
          },
        );
      },
    );

    if (confirmed != true || !mounted) return;
    setState(() => busy = true);
    try {
      await widget.client.post('/v1/courier/documents/upload', {
        'documentType': selectedType,
        'fileName': picked.name,
        'contentType': contentType,
        'dataBase64': base64Encode(bytes),
      });
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Document submitted successfully for Operations review.',
          ),
        ),
      );
      _load();
    } catch (cause) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(cause.toString())));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _earningsDisputeModal({String? payoutId, String? orderRef}) async {
    String issue = 'Missing or incorrect earning';
    final payoutOptions = asList((earnings ?? <String, dynamic>{})['payouts']);
    final validPayoutIds = payoutOptions.map((p) => p['id']?.toString()).whereType<String>().toSet();
    String? selectedPayoutId = (payoutId != null && validPayoutIds.contains(payoutId)) ? payoutId : null;
    final messageController = TextEditingController(
      text: orderRef == null ? '' : 'Issue with delivery $orderRef: ',
    );
    const issueOptions = [
      'Missing or incorrect earning',
      'Payout not received',
      'Incorrect deduction',
      'Incorrect tip amount',
      'Other',
    ];

    final submitted = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (sheetContext) => StatefulBuilder(
        builder: (sheetContext, setSheetState) => Padding(
          padding: EdgeInsets.fromLTRB(
            20,
            20,
            20,
            20 + MediaQuery.of(sheetContext).viewInsets.bottom,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  const Icon(
                    Icons.report_problem_outlined,
                    color: Color(0xFF2F6B4F),
                  ),
                  const SizedBox(width: 8),
                  Text(
                    'Report an earnings issue',
                    style: Theme.of(sheetContext).textTheme.titleLarge
                        ?.copyWith(fontWeight: FontWeight.w800),
                  ),
                ],
              ),
              const SizedBox(height: 12),
              DropdownButtonFormField<String>(
                initialValue: issue,
                decoration: const InputDecoration(labelText: 'Issue type'),
                items: issueOptions
                    .map(
                      (item) =>
                          DropdownMenuItem(value: item, child: Text(item)),
                    )
                    .toList(),
                onChanged: (value) {
                  if (value != null) setSheetState(() => issue = value);
                },
              ),
              if (payoutOptions.isNotEmpty) ...[
                const SizedBox(height: 12),
                DropdownButtonFormField<String?>(
                  initialValue: selectedPayoutId,
                  decoration: const InputDecoration(
                    labelText: 'Related payout (optional)',
                  ),
                  items: [
                    const DropdownMenuItem<String?>(
                      value: null,
                      child: Text('Not linked to a payout'),
                    ),
                    ...payoutOptions.map(
                      (payout) => DropdownMenuItem<String?>(
                        value: payout['id']?.toString(),
                        child: Text(
                          '${shortDate(payout['periodStart']?.toString())} – ${shortDate(payout['periodEnd']?.toString())}',
                        ),
                      ),
                    ),
                  ],
                  onChanged: (value) =>
                      setSheetState(() => selectedPayoutId = value),
                ),
              ],
              const SizedBox(height: 12),
              TextField(
                controller: messageController,
                maxLines: 3,
                decoration: const InputDecoration(
                  labelText: 'Describe the issue',
                ),
              ),
              const SizedBox(height: 16),
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  onPressed: () => Navigator.pop(sheetContext, true),
                  icon: const Icon(Icons.send_outlined),
                  label: const Text('Submit dispute'),
                ),
              ),
            ],
          ),
        ),
      ),
    );

    final message = messageController.text.trim();
    messageController.dispose();
    if (submitted != true || !mounted) return;
    if (message.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Please describe the issue.')),
      );
      return;
    }
    setState(() => busy = true);
    try {
      await widget.client.post('/v1/courier/earnings/disputes', {
        'subject': issue,
        'message': message,
        'payoutId': ?selectedPayoutId,
      });
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Earnings dispute submitted. Operations will reconcile it against financial records.',
          ),
        ),
      );
      await _refreshData();
    } catch (cause) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(cause.toString())));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  String _resolveApiUrl(String value) => resolveMediaUrl(value) ?? value;

  void _evictImage(String? rawUrl) {
    final resolved = resolveMediaUrl(rawUrl);
    if (resolved == null) return;
    PaintingBinding.instance.imageCache.evict(NetworkImage(resolved));
    PaintingBinding.instance.imageCache.evict(
      CachedNetworkImageProvider(resolved, cacheKey: resolved),
    );
    unawaited(DefaultCacheManager().removeFile(resolved));
  }

  Future<void> _uploadProfilePhoto() async {
    final picked = await ImagePicker().pickImage(
      source: ImageSource.gallery,
      maxWidth: 1024,
      maxHeight: 1024,
      imageQuality: 85,
    );
    if (picked == null || !mounted) return;
    final previousAvatarUrl = profile?['avatarUrl']?.toString();
    setState(() {
      busy = true;
      _photoUploading = true;
      _photoStatus = 'Uploading profile photo…';
      _photoError = null;
    });
    try {
      final bytes = await picked.readAsBytes();
      if (bytes.length > 2 * 1024 * 1024) {
        if (mounted) {
          setState(() {
            _photoStatus = null;
            _photoError = 'Choose a photo smaller than 2 MB.';
          });
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('Choose a photo smaller than 2 MB.')),
          );
        }
        return;
      }
      final lower = picked.name.toLowerCase();
      final mime = lower.endsWith('.png')
          ? 'image/png'
          : lower.endsWith('.webp')
          ? 'image/webp'
          : 'image/jpeg';
      final updated = asMap(
        await widget.client.post('/v1/users/me/avatar', {
          'fileName': picked.name,
          'contentType': mime,
          'dataBase64': base64Encode(bytes),
        }),
      );
      await widget.client.storage.clearApiCache();
      _evictImage(previousAvatarUrl);
      _evictImage(updated['avatarUrl']?.toString());
      widget.client.session?.user['avatarUrl'] = updated['avatarUrl'];
      if (!mounted) return;
      setState(() {
        profile = {...?profile, 'avatarUrl': updated['avatarUrl']};
        _photoStatus = 'Profile photo updated.';
        _photoError = null;
      });
      await _refreshData();
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Profile photo updated.')));
    } catch (cause) {
      if (mounted) {
        final message = cause.toString();
        setState(() {
          _photoStatus = null;
          _photoError = message;
        });
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(message)));
      }
    } finally {
      if (mounted) {
        setState(() {
          busy = false;
          _photoUploading = false;
        });
      }
    }
  }

  String _themeModeLabel(ThemeMode mode, AppLocalizations l10n) {
    switch (mode) {
      case ThemeMode.light:
        return l10n.t('Light (day)', 'ብርሃን (ቀን)');
      case ThemeMode.dark:
        return l10n.t('Dark', 'ጨለማ');
      case ThemeMode.system:
        return l10n.t('System default', 'የስርዓት ነባሪ');
    }
  }

  IconData _themeModeIcon(ThemeMode mode) {
    switch (mode) {
      case ThemeMode.light:
        return Icons.light_mode_outlined;
      case ThemeMode.dark:
        return Icons.dark_mode_outlined;
      case ThemeMode.system:
        return Icons.brightness_auto_outlined;
    }
  }

  Future<void> _changeThemeMode() async {
    final l10n = AppLocalizations.of(context);
    final selected = await showModalBottomSheet<ThemeMode>(
      context: context,
      showDragHandle: true,
      builder: (context) {
        final current = widget.themeMode;
        Widget option(ThemeMode mode, String label, IconData icon) {
          final isSelected = mode == current;
          return ListTile(
            leading: Icon(icon),
            title: Text(label),
            trailing: Icon(
              isSelected ? Icons.radio_button_checked : Icons.radio_button_off,
              color: isSelected ? Theme.of(context).colorScheme.primary : null,
            ),
            onTap: () => Navigator.pop(context, mode),
            selected: isSelected,
          );
        }

        return SafeArea(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              ListTile(
                title: Text(l10n.appearance),
                subtitle: Text(l10n.t('Choose day, dark, or system theme', 'የቀን፣ ጨለማ ወይም የስርዓት መልክ ይምረጡ')),
              ),
              option(
                ThemeMode.light,
                _themeModeLabel(ThemeMode.light, l10n),
                Icons.light_mode_outlined,
              ),
              option(
                ThemeMode.dark,
                _themeModeLabel(ThemeMode.dark, l10n),
                Icons.dark_mode_outlined,
              ),
              option(
                ThemeMode.system,
                _themeModeLabel(ThemeMode.system, l10n),
                Icons.brightness_auto_outlined,
              ),
              const SizedBox(height: 8),
            ],
          ),
        );
      },
    );
    if (selected != null) {
      HapticFeedback.selectionClick();
      widget.onThemeModeChanged(selected);
    }
  }

  Widget _driverView(bool online, Map<String, dynamic> availability) {
    final acceptingOffers = availability['acceptingOffers'] == true;
    final driverEnabled = profile?['driverEnabled'] == true || profile?['driver_enabled'] == true;
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Text('Driver requests', style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
        const SizedBox(height: 8),
        Text(online ? (acceptingOffers ? 'You are online. New driver/package requests will appear here.' : 'You are online but not accepting offers.') : 'Go online to receive driver requests.'),
        const SizedBox(height: 12),
        Card(child: SwitchListTile(
          title: const Text('Enable driver mode'),
          subtitle: const Text('Optional. Register as a driver to receive driver requests.'),
          value: driverEnabled,
          onChanged: busy ? null : (value) async {
            try {
              final updated = asMap(await widget.client.put('/v1/courier/me', {'driverEnabled': value}));
              if (!mounted) return;
              setState(() => profile = {...?profile, ...updated});
            } catch (e) { if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString()))); }
          },
        )),
        Card(child: SwitchListTile(
          title: const Text('Accept driver/package requests'),
          subtitle: const Text('Turn on to receive offers'),
          value: acceptingOffers,
          onChanged: (busy || !online) ? null : (value) => _setAvailability(accepting: value),
        )),
        const SizedBox(height: 12),
        if (offers.isEmpty)
          const Card(child: Padding(padding: EdgeInsets.all(16), child: Text('No active offers right now.')))
        else
          ...offers.map((offer) => Card(child: ListTile(
            leading: const Icon(Icons.local_taxi_outlined),
            title: Text((offer['type'] ?? 'Request').toString()),
            subtitle: Text((offer['pickupAddress'] ?? offer['merchantName'] ?? 'New request').toString()),
          ))),
      ],
    );
  }

  Widget _profileView(String roles) {
    final theme = Theme.of(context);
    final l10n = AppLocalizations.of(context);
    final documents = asList(profile?['documents']);
    final vehicles = asList(profile?['vehicles']);
    final avatarUrl = profile?['avatarUrl']?.toString();
    final progress = asMap(profile?['verificationProgress']);
    final steps = asList(progress['steps']);
    final completed = (progress['completed'] as num? ?? 0).toInt();
    final total = (progress['total'] as num? ?? steps.length).toInt();
    final percent = (progress['percent'] as num? ?? 0).toInt().clamp(0, 100);
    final rating = (profile?['ratingAverage'] as num?) ?? 0;
    final deliveries = (profile?['completedDeliveries'] as num?) ?? 0;
    return ListView(
      padding: const EdgeInsets.fromLTRB(20, 8, 20, 30),
      children: [
        if (error != null) ...[
          ErrorBanner(message: error!),
          const SizedBox(height: 12),
        ],
        Card(
          child: Padding(
            padding: const EdgeInsets.all(18),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    const Icon(Icons.task_alt_outlined, color: Color(0xFF2F6B4F)),
                    const SizedBox(width: 10),
                    Expanded(
                        child: Text(
                          l10n.verificationProgress,
                          style: theme.textTheme.titleMedium?.copyWith(
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                      ),
                      Text(
                        l10n.t(
                          '$completed of $total ready ($percent%)',
                          '$completed ከ $total ዝግጁ ($percent%)',
                        ),
                      style: const TextStyle(
                        fontWeight: FontWeight.w700,
                        fontSize: 12,
                        color: Color(0xFF2F6B4F),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
                ClipRRect(
                  borderRadius: BorderRadius.circular(8),
                  child: LinearProgressIndicator(
                    value: percent / 100,
                    minHeight: 8,
                    backgroundColor: const Color(0xFFE6E4DA),
                    color: const Color(0xFF2F6B4F),
                  ),
                ),
                if (steps.isEmpty)
                  Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: Text(
                      l10n.t('Loading verification checklist…', 'የማረጋገጫ ዝርዝር በመጫን ላይ…'),
                      style: const TextStyle(color: Color(0xFF6B7468), fontSize: 13),
                    ),
                  ),
                ...steps.map((step) {
                  final done = step['done'] == true;
                  final missing = asList(step['missing']);
                  return Padding(
                    padding: const EdgeInsets.only(top: 12),
                    child: Row(
                      children: [
                        Icon(
                          done
                              ? Icons.check_circle
                              : Icons.radio_button_unchecked,
                          color: done
                              ? const Color(0xFF2E7D32)
                              : const Color(0xFFB26A00),
                          size: 20,
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                step['label']?.toString() ?? '',
                                style: const TextStyle(
                                  fontWeight: FontWeight.w700,
                                  fontSize: 13,
                                ),
                              ),
                              if (missing.isNotEmpty)
                                Padding(
                                  padding: const EdgeInsets.only(top: 2),
                                    child: Text(
                                      l10n.t(
                                        'Missing: ${missing.join(', ')}',
                                        'የጎደሉት፦ ${missing.join(', ')}',
                                      ),
                                    style: const TextStyle(
                                      color: Color(0xFF8A4B2A),
                                      fontSize: 12,
                                    ),
                                  ),
                                ),
                            ],
                          ),
                        ),
                        if (!done)
                          TextButton(
                            onPressed: busy
                                ? null
                                : () => _fixVerificationStep(step),
                            child: Text(l10n.t('Fix', 'አስተካክል')),
                          ),
                      ],
                    ),
                  );
                }),
              ],
            ),
          ),
        ),
        const SizedBox(height: 14),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(18),
            child: Row(
              children: [
                const Icon(Icons.star_rounded, color: Color(0xFFC98B18), size: 28),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        l10n.t(
                          '${rating.toStringAsFixed(1)} rating',
                          '${rating.toStringAsFixed(1)} ደረጃ',
                        ),
                        style: theme.textTheme.titleMedium?.copyWith(
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      Text(
                        l10n.t(
                          '$deliveries completed deliveries',
                          '$deliveries የተጠናቀቁ ማድረሻዎች',
                        ),
                        style: const TextStyle(
                          color: Color(0xFF6B7468),
                          fontSize: 12,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        ),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(20),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    GestureDetector(
                      onTap: busy ? null : _uploadProfilePhoto,
                      child: Stack(
                        children: [
                          CircleAvatar(
                            radius: 30,
                            backgroundColor: const Color(0xFF1E2A24),
                            child: (() {
                              final fallback = Text(
                                (profile?['fullName']?.toString().trim().isNotEmpty == true
                                        ? profile!['fullName'].toString().trim()
                                        : 'C')
                                    .characters
                                    .first
                                    .toUpperCase(),
                                style: const TextStyle(
                                  color: Colors.white,
                                  fontSize: 22,
                                  fontWeight: FontWeight.w800,
                                ),
                              );
                              if (avatarUrl == null || avatarUrl.isEmpty) {
                                return fallback;
                              }
                              final resolvedAvatar = _resolveApiUrl(avatarUrl);
                              return ClipOval(
                                child: CachedNetworkImage(
                                  imageUrl: resolvedAvatar,
                                  cacheKey: resolvedAvatar,
                                  width: 60,
                                  height: 60,
                                  fit: BoxFit.cover,
                                  fadeInDuration: Duration.zero,
                                  fadeOutDuration: Duration.zero,
                                  placeholder: (_, _) => fallback,
                                  errorWidget: (_, _, _) => fallback,
                                ),
                              );
                            })(),
                          ),
                          Positioned(
                            right: -2,
                            bottom: -2,
                            child: CircleAvatar(
                              radius: 12,
                              backgroundColor: theme.colorScheme.primary,
                              child: _photoUploading
                                  ? const SizedBox(
                                      width: 12,
                                      height: 12,
                                      child: CircularProgressIndicator(
                                        strokeWidth: 2,
                                        color: Colors.white,
                                      ),
                                    )
                                  : const Icon(
                                      Icons.photo_camera,
                                      size: 13,
                                      color: Colors.white,
                                    ),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            profile?['fullName']?.toString() ?? 'Courier',
                            style: theme.textTheme.titleLarge?.copyWith(
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            label(profile?['status']?.toString()),
                            style: const TextStyle(color: Color(0xFF6B7468)),
                          ),
                          if (_photoUploading) ...[
                            const SizedBox(height: 6),
                            const LinearProgressIndicator(minHeight: 3),
                          ],
                          if (_photoStatus != null && _photoError == null) ...[
                            const SizedBox(height: 4),
                            Text(
                              _photoStatus!,
                              style: const TextStyle(
                                color: Color(0xFF2F6B4F),
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ],
                          if (_photoError != null) ...[
                            const SizedBox(height: 4),
                            Text(
                              _photoError!,
                              style: TextStyle(
                                color: theme.colorScheme.error,
                                fontSize: 12,
                                fontWeight: FontWeight.w600,
                              ),
                            ),
                          ],
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 16),
                _profileRow(
                  'Vehicle',
                  label(profile?['vehicleType']?.toString()),
                ),
                _profileRow(
                  'Plate',
                  profile?['vehiclePlate']?.toString() ?? '—',
                ),
                _profileRow(
                  'Capacity',
                  '${profile?['capacityUnits'] ?? 1} units',
                ),
                _profileRow(
                  'Phone',
                  widget.client.session?.user['phoneE164']?.toString() ?? '—',
                ),
                _profileRow('Roles', roles),
              ],
            ),
          ),
        ),
        const SizedBox(height: 14),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(18),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  mainAxisAlignment: MainAxisAlignment.spaceBetween,
                  children: [
                    Text(
                      'Verification Documents',
                      style: theme.textTheme.titleMedium?.copyWith(
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    OutlinedButton.icon(
                      onPressed: busy ? null : () => _uploadDocumentModal(),
                      icon: const Icon(Icons.add, size: 16),
                      label: const Text(
                        'Upload',
                        style: TextStyle(fontSize: 12),
                      ),
                      style: OutlinedButton.styleFrom(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 10,
                          vertical: 4,
                        ),
                        minimumSize: const Size(0, 32),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 12),
                if (documents.isEmpty)
                  const Padding(
                    padding: EdgeInsets.symmetric(vertical: 8),
                    child: Text(
                      'No verification documents uploaded yet. Upload your National ID and Driving License to get approved.',
                      style: TextStyle(color: Color(0xFF6B7468), fontSize: 13),
                    ),
                  ),
                ...documents.map((document) {
                  final docStatus = document['status']?.toString() ?? 'pending';
                  final isRejected = docStatus == 'rejected';
                  final isApproved = docStatus == 'approved';
                  final docType = document['documentType']?.toString() ?? '';
                  return Container(
                    margin: const EdgeInsets.only(bottom: 8),
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: isApproved
                          ? const Color(0xFFE8F5E9)
                          : isRejected
                          ? const Color(0xFFFFEBEE)
                          : const Color(0xFFF5F2E8),
                      borderRadius: BorderRadius.circular(12),
                      border: Border.all(
                        color: isApproved
                            ? const Color(0xFFA5D6A7)
                            : isRejected
                            ? const Color(0xFFEF9A9A)
                            : const Color(0xFFD9D5C7),
                      ),
                    ),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            Icon(
                              isApproved
                                  ? Icons.check_circle_outline
                                  : isRejected
                                  ? Icons.error_outline
                                  : Icons.hourglass_empty,
                              color: isApproved
                                  ? const Color(0xFF2E7D32)
                                  : isRejected
                                  ? const Color(0xFFC62828)
                                  : const Color(0xFFB26A00),
                              size: 18,
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                label(docType),
                                style: const TextStyle(
                                  fontWeight: FontWeight.w800,
                                  fontSize: 13,
                                ),
                              ),
                            ),
                            Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 8,
                                vertical: 2,
                              ),
                              decoration: BoxDecoration(
                                color: isApproved
                                    ? const Color(0xFFC8E6C9)
                                    : isRejected
                                    ? const Color(0xFFFFCDD2)
                                    : const Color(0xFFFFE0B2),
                                borderRadius: BorderRadius.circular(6),
                              ),
                              child: Text(
                                label(docStatus).toUpperCase(),
                                style: TextStyle(
                                  fontSize: 10,
                                  fontWeight: FontWeight.w800,
                                  color: isApproved
                                      ? const Color(0xFF1B5E20)
                                      : isRejected
                                      ? const Color(0xFFB71C1C)
                                      : const Color(0xFFE65100),
                                ),
                              ),
                            ),
                          ],
                        ),
                        if (document['reviewNotes'] != null) ...[
                          const SizedBox(height: 6),
                          Text(
                            document['reviewNotes'].toString(),
                            style: TextStyle(
                              fontSize: 12,
                              color: isRejected
                                  ? const Color(0xFFC62828)
                                  : const Color(0xFF6B7468),
                            ),
                          ),
                        ],
                        if (isRejected) ...[
                          const SizedBox(height: 8),
                          OutlinedButton.icon(
                            onPressed: busy
                                ? null
                                : () => _uploadDocumentModal(docType),
                            icon: const Icon(Icons.refresh, size: 14),
                            label: const Text(
                              'Re-upload Document',
                              style: TextStyle(fontSize: 11),
                            ),
                            style: OutlinedButton.styleFrom(
                              foregroundColor: const Color(0xFFC62828),
                              side: const BorderSide(color: Color(0xFFEF9A9A)),
                              minimumSize: const Size(0, 30),
                              padding: const EdgeInsets.symmetric(
                                horizontal: 10,
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                  );
                }),
                if (vehicles.isNotEmpty) ...[
                  const Divider(height: 26),
                  Text(
                    'Vehicles',
                    style: theme.textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  ...vehicles.map(
                    (vehicle) => ListTile(
                      contentPadding: EdgeInsets.zero,
                      dense: true,
                      title: Text(
                        '${label(vehicle['vehicleType']?.toString())} ${vehicle['plateNumber'] ?? ''}',
                      ),
                      subtitle: Text(vehicle['makeModel']?.toString() ?? ''),
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
        const SizedBox(height: 14),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(18),
            child: Row(
              children: [
                const Icon(Icons.language),
                const SizedBox(width: 12),
                Expanded(child: Text(AppLocalizations.of(context).language)),
                DropdownButton<String>(
                  value: Localizations.localeOf(context).languageCode == 'am'
                      ? 'am'
                      : 'en',
                  underline: const SizedBox.shrink(),
                  items: [
                    DropdownMenuItem(
                      value: 'en',
                      child: Text(AppLocalizations.of(context).english),
                    ),
                    DropdownMenuItem(
                      value: 'am',
                      child: Text(AppLocalizations.of(context).amharic),
                    ),
                  ],
                  onChanged: (value) {
                    if (value != null) widget.onLocaleChanged(value);
                  },
                ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 14),
        Card(
          child: ListTile(
            leading: Icon(_themeModeIcon(widget.themeMode)),
            title: Text(AppLocalizations.of(context).appearance),
            subtitle: Text(_themeModeLabel(widget.themeMode, AppLocalizations.of(context))),
            trailing: const Icon(Icons.chevron_right),
            onTap: _changeThemeMode,
          ),
        ),
        const SizedBox(height: 14),
        Card(
          child: SwitchListTile(
            secondary: const Icon(Icons.contrast_outlined),
            title: Text(AppLocalizations.of(context).highContrast),
            subtitle: Text(AppLocalizations.of(context).highContrastHint),
            value: widget.highContrast,
            onChanged: (enabled) {
              HapticFeedback.selectionClick();
              widget.onHighContrastChanged(enabled);
            },
          ),
        ),
        const SizedBox(height: 14),
        Card(
          child: ListTile(
            leading: const Icon(Icons.logout),
            title: Text(AppLocalizations.of(context).signOut),
            onTap: _signOut,
          ),
        ),
        const SizedBox(height: 18),
        Text(
          '${AppLocalizations.of(context).connectedTo} $apiBaseUrl',
          textAlign: TextAlign.center,
          style: const TextStyle(color: Color(0xFF6B7468), fontSize: 12),
        ),
      ],
    );
  }

  Widget _profileRow(String title, String value) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 4),
      child: Row(
        children: [
          SizedBox(
            width: 92,
            child: Text(
              title,
              style: const TextStyle(color: Color(0xFF6B7468), fontSize: 13),
            ),
          ),
          Expanded(
            child: Text(
              value,
              style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
            ),
          ),
        ],
      ),
    );
  }

  Widget _safetyQuickActions() {
    final l10n = AppLocalizations.of(context);
    return Row(
      children: [
        Expanded(
          child: SizedBox(
            height: 56,
            child: FilledButton.icon(
              onPressed: () {
                HapticFeedback.heavyImpact();
                unawaited(_openEmergencyDialer());
              },
              icon: const Icon(Icons.emergency_share_outlined, size: 20),
              label: Text(l10n.emergencyCall),
              style: FilledButton.styleFrom(
                backgroundColor: const Color(0xFFB3261E),
              ),
            ),
          ),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: SizedBox(
            height: 56,
            child: OutlinedButton.icon(
              onPressed: () {
                HapticFeedback.selectionClick();
                _openCourierSupport();
              },
              icon: const Icon(Icons.support_agent_outlined, size: 20),
              label: Text(l10n.support),
            ),
          ),
        ),
      ],
    );
  }

  Future<void> _fixVerificationStep(Map<String, dynamic> step) async {
    final action = step['fixAction']?.toString();
    if (action == null || action.isEmpty) return;
    HapticFeedback.mediumImpact();
    if (action.startsWith('upload_document:')) {
      await _uploadDocumentModal(action.substring('upload_document:'.length));
      return;
    }
    switch (action) {
      case 'edit_vehicle':
        await _editVehicleModal();
      case 'add_payout':
        _openCourierSupport();
      case 'complete_training':
        await _completeTrainingModal();
    }
  }

  Future<void> _editVehicleModal() async {
    final typeController = TextEditingController(
      text: profile?['vehicleType']?.toString() ?? '',
    );
    final plateController = TextEditingController(
      text: profile?['vehiclePlate']?.toString() ?? '',
    );
    const vehicleTypes = ['walking', 'bicycle', 'motorcycle', 'car', 'van'];
    String selectedType = vehicleTypes.contains(typeController.text)
        ? typeController.text
        : 'motorcycle';
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (sheetContext) {
        return StatefulBuilder(
          builder: (sheetContext, setSheetState) {
            return Padding(
              padding: EdgeInsets.fromLTRB(
                20,
                20,
                20,
                20 + MediaQuery.of(sheetContext).viewInsets.bottom,
              ),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    AppLocalizations.of(sheetContext).t('Update vehicle details', 'የተሽከርካሪ መረጃን አዘምን'),
                    style: Theme.of(sheetContext).textTheme.titleLarge
                        ?.copyWith(fontWeight: FontWeight.w800),
                  ),
                  const SizedBox(height: 14),
                  DropdownButtonFormField<String>(
                    initialValue: selectedType,
                    decoration: const InputDecoration(labelText: 'Vehicle type'),
                    items: vehicleTypes
                        .map(
                          (type) => DropdownMenuItem(
                            value: type,
                            child: Text(label(type)),
                          ),
                        )
                        .toList(),
                    onChanged: (value) {
                      if (value != null) {
                        setSheetState(() => selectedType = value);
                      }
                    },
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: plateController,
                    textCapitalization: TextCapitalization.characters,
                    decoration: const InputDecoration(labelText: 'Plate number'),
                  ),
                  const SizedBox(height: 16),
                  SizedBox(
                    width: double.infinity,
                    child: FilledButton(
                      onPressed: () => Navigator.pop(sheetContext, true),
                      child: const Text('Save vehicle'),
                    ),
                  ),
                ],
              ),
            );
          },
        );
      },
    );
    if (saved != true || !mounted) return;
    final plate = plateController.text.trim();
    if (plate.isEmpty) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Enter your vehicle plate number.')),
      );
      return;
    }
    setState(() => busy = true);
    try {
      await widget.client.patch('/v1/courier/me', {
        'vehicleType': selectedType,
        'vehiclePlate': plate,
      });
      if (!mounted) return;
      _load();
    } catch (cause) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(cause.toString())));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _completeTrainingModal() async {
    final confirmed = await showModalBottomSheet<bool>(
      context: context,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (sheetContext) {
        return Padding(
          padding: const EdgeInsets.all(20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                AppLocalizations.of(sheetContext).t('Safety training', 'የደህንነት ስልጠና'),
                style: Theme.of(sheetContext).textTheme.titleLarge
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 10),
              Text(
                AppLocalizations.of(sheetContext).t(
                  'Confirm you know how to handle proof of delivery, keep customer details private, stay reachable during active deliveries, and call local emergency services for accidents or threats.',
                  'የማድረሻ ማረጋገጫን እንዴት እንደሚይዙ፣ የደንበኛ መረጃን ሚስጥራዊ እንደሚጠብቁ፣ በገባሪ ማድረሻ ጊዜ እንደሚገኙ እና ለአደጋ ወይም ስጋት የአካባቢውን አስቸኳይ አገልግሎት እንደሚደውሉ ያረጋግጡ።',
                ),
                style: const TextStyle(fontSize: 14, color: Color(0xFF4C554B)),
              ),
              const SizedBox(height: 16),
              SizedBox(
                width: double.infinity,
                child: FilledButton(
                  onPressed: () => Navigator.pop(sheetContext, true),
                  child: Text(AppLocalizations.of(sheetContext).t('I have completed training', 'ስልጠናውን አጠናቅቄዋለሁ')),
                ),
              ),
            ],
          ),
        );
      },
    );
    if (confirmed != true || !mounted) return;
    setState(() => busy = true);
    try {
      await widget.client.post('/v1/courier/onboarding/training', {
        'trainingAcknowledged': true,
      });
      if (!mounted) return;
      _load();
    } catch (cause) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(cause.toString())));
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _openEmergencyDialer() async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) {
        return AlertDialog(
          title: Text(AppLocalizations.of(context).emergencyCall),
          content: Text(AppLocalizations.of(context).t(
            'For accidents, threats, or medical emergencies contact local emergency services first (991). Support tickets are not an emergency response.',
            'ለአደጋ፣ ለስጋት ወይም ለሕክምና አስቸኳይ ጊዜ መጀመሪያ የአካባቢውን አስቸኳይ አገልግሎት (991) ይደውሉ። የድጋፍ መልእክት የአስቸኳይ ምላሽ አይደለም።',
          )),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext, false),
              child: Text(AppLocalizations.of(context).t('Cancel', 'ሰርዝ')),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(dialogContext, true),
              child: Text(AppLocalizations.of(context).t('Call 991', '991 ይደውሉ')),
            ),
          ],
        );
      },
    );
    if (confirmed != true || !mounted) return;
    final uri = Uri(scheme: 'tel', path: '991');
    final ok = await launchUrl(uri);
    if (!ok && mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text(
            'Could not open the emergency dialer. Call your local emergency number directly.',
          ),
        ),
      );
    }
  }

  Future<void> _openCourierSupport() async {
    await Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => CourierSupportScreen(
          client: widget.client,
          profile: profile ?? const {},
        ),
      ),
    );
  }
}

class OnboardingScreen extends StatefulWidget {
  const OnboardingScreen({
    super.key,
    required this.client,
    required this.onRegistered,
    required this.onSignOut,
  });

  final ApiClient client;
  final ValueChanged<Map<String, dynamic>> onRegistered;
  final Future<void> Function() onSignOut;

  @override
  State<OnboardingScreen> createState() => _OnboardingScreenState();
}

class _OnboardingScreenState extends State<OnboardingScreen> {
  final nameController = TextEditingController();
  final emailController = TextEditingController();
  final plateController = TextEditingController();
  final vehicleModelController = TextEditingController();
  final licenseController = TextEditingController();
  final capacityController = TextEditingController(text: '1');
  String vehicleType = 'motorcycle';
  bool busy = false;
  String? error;

  @override
  void dispose() {
    nameController.dispose();
    emailController.dispose();
    plateController.dispose();
    vehicleModelController.dispose();
    licenseController.dispose();
    capacityController.dispose();
    super.dispose();
  }

  Future<void> _register() async {
    final name = nameController.text.trim();
    if (name.length < 2) {
      setState(
        () => error = 'Please enter your full name (at least 2 characters).',
      );
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final result = asMap(
        await widget.client.post('/v1/courier/register', {
          'fullName': name,
          if (emailController.text.trim().isNotEmpty)
            'email': emailController.text.trim(),
          'vehicleType': vehicleType,
          if (vehicleModelController.text.trim().isNotEmpty)
            'vehicleModel': vehicleModelController.text.trim(),
          if (plateController.text.trim().isNotEmpty)
            'vehiclePlate': plateController.text.trim(),
          if (licenseController.text.trim().isNotEmpty)
            'licenseNumber': licenseController.text.trim(),
          'capacityUnits': int.tryParse(capacityController.text.trim()) ?? 1,
        }),
      );
      widget.onRegistered(result);
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(
        title: const Text('Become a courier'),
        actions: [
          IconButton(
            tooltip: 'Sign out',
            onPressed: () => widget.onSignOut(),
            icon: const Icon(Icons.logout),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 8, 20, 30),
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Earn on your schedule.',
                  style: theme.textTheme.headlineMedium?.copyWith(
                    color: theme.colorScheme.onSurface,
                    fontWeight: FontWeight.w700,
                  ),
                ),
                const SizedBox(height: 8),
                Text(
                  'Tell us about your vehicle. Operations will review your profile before you can go online.',
                  style: TextStyle(
                    color: theme.colorScheme.onSurfaceVariant,
                    height: 1.5,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 20),
          if (error != null) ...[
            ErrorBanner(message: error!),
            const SizedBox(height: 12),
          ],
          TextField(
            controller: nameController,
            textCapitalization: TextCapitalization.words,
            decoration: const InputDecoration(labelText: 'Full name'),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: emailController,
            keyboardType: TextInputType.emailAddress,
            decoration: const InputDecoration(labelText: 'Email (optional)'),
          ),
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            initialValue: vehicleType,
            decoration: const InputDecoration(labelText: 'Vehicle'),
            items: const [
              DropdownMenuItem(value: 'walking', child: Text('Walking')),
              DropdownMenuItem(value: 'bicycle', child: Text('Bicycle')),
              DropdownMenuItem(value: 'motorcycle', child: Text('Motorcycle')),
              DropdownMenuItem(value: 'car', child: Text('Car')),
              DropdownMenuItem(value: 'van', child: Text('Van')),
            ],
            onChanged: (value) =>
                setState(() => vehicleType = value ?? 'motorcycle'),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: vehicleModelController,
            textCapitalization: TextCapitalization.words,
            decoration: const InputDecoration(
              labelText: 'Vehicle model (optional)',
            ),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: plateController,
            textCapitalization: TextCapitalization.characters,
            decoration: const InputDecoration(
              labelText: 'Vehicle plate (optional)',
            ),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: licenseController,
            decoration: const InputDecoration(
              labelText: 'License number (optional)',
            ),
          ),
          const SizedBox(height: 12),
          TextField(
            controller: capacityController,
            keyboardType: TextInputType.number,
            decoration: const InputDecoration(labelText: 'Capacity units'),
          ),
          const SizedBox(height: 20),
          FilledButton(
            onPressed: busy ? null : _register,
            child: Text(busy ? 'Creating profile…' : 'Create courier profile'),
          ),
          const SizedBox(height: 10),
          const Text(
            'After registration, upload identity and vehicle documents through operations before your first delivery.',
            style: TextStyle(
              color: Color(0xFF6B7468),
              fontSize: 12,
              height: 1.5,
            ),
          ),
        ],
      ),
    );
  }
}

class CourierSupportScreen extends StatefulWidget {
  const CourierSupportScreen({
    super.key,
    required this.client,
    required this.profile,
  });
  final ApiClient client;
  final Map<String, dynamic> profile;
  @override
  State<CourierSupportScreen> createState() => _CourierSupportScreenState();
}

class _CourierSupportScreenState extends State<CourierSupportScreen> {
  bool loading = true;
  bool submitting = false;
  bool loadingMore = false;
  bool hasMore = true;
  bool loadingFullHistory = false;
  bool fullHistory = false;
  String? error;
  String? actionError;
  List<Map<String, dynamic>> tickets = [];
  Map<String, dynamic>? detail;
  final subject = TextEditingController();
  final message = TextEditingController();
  final reply = TextEditingController();
  final orderId = TextEditingController();
  final ratingComment = TextEditingController();
  final search = TextEditingController();
  Timer? _searchDebounce;
  Timer? _draftDebounce;
  StreamSubscription<CourierRealtimeEvent>? _realtime;
  String query = '';
  int offset = 0;
  static const int pageSize = 20;
  String category = 'delivery';
  String subcategory = 'failed_delivery';
  String priority = 'NORMAL';
  int rating = 5;
  final List<XFile> files = [];
  final List<XFile> replyFiles = [];
  String get _draftKey =>
      'courier_support_draft_${widget.profile['id'] ?? 'me'}';

  static const categories = <Map<String, dynamic>>[
    {
      'code': 'delivery',
      'label': 'Pickup / delivery problem',
      'subs': [
        'failed_pickup',
        'failed_delivery',
        'incorrect_address',
        'customer_unavailable',
        'courier_delay',
        'pickup_issue',
        'other',
      ],
    },
    {
      'code': 'order',
      'label': 'Customer / order dispute',
      'subs': [
        'wrong_order',
        'missing_items',
        'damaged_order',
        'cancelation',
        'other',
      ],
    },
    {
      'code': 'safety',
      'label': 'Safety / accident / breakdown',
      'subs': [
        'accident',
        'safety_incident',
        'harassment_threat',
        'medical_emergency',
        'vehicle_breakdown',
        'other',
      ],
    },
    {
      'code': 'earnings',
      'label': 'Payment / cash collection',
      'subs': [
        'cash_collection',
        'payout_discrepancy',
        'missing_payment',
        'commission_discrepancy',
        'other',
      ],
    },
    {
      'code': 'assignment',
      'label': 'Assignment / app issue',
      'subs': [
        'assignment_problem',
        'app_issue',
        'navigation_issue',
        'account_access',
        'other',
      ],
    },
    {
      'code': 'general',
      'label': 'General',
      'subs': ['question', 'feedback', 'other'],
    },
  ];

  @override
  void initState() {
    super.initState();
    _restoreDraft();
    subject.addListener(_scheduleDraftSave);
    message.addListener(_scheduleDraftSave);
    orderId.addListener(_scheduleDraftSave);
    _realtime = widget.client.realtime.events.listen((event) {
      if (!mounted) return;
      if (event.type == CourierRealtimeEventType.reconnected) {
        unawaited(_load(openId: detail?['id']?.toString(), reset: true));
        return;
      }
      if (event.type == CourierRealtimeEventType.supportTicketCreated) {
        final rawTicket = event.data['ticket'];
        if (rawTicket is Map) {
          final incoming = Map<String, dynamic>.from(rawTicket);
          final id = incoming['id']?.toString();
          if (id != null && !tickets.any((t) => t['id']?.toString() == id)) {
            setState(() => tickets = [incoming, ...tickets]);
          }
        } else {
          unawaited(_load(openId: detail?['id']?.toString(), reset: true));
        }
        return;
      }
      final ticketId = event.data['ticketId']?.toString();
      if (ticketId == null || ticketId.isEmpty) return;
      if (event.type == CourierRealtimeEventType.supportTicketUpdated ||
          event.type == CourierRealtimeEventType.supportMessageNew) {
        final idx = tickets.indexWhere((t) => t['id']?.toString() == ticketId);
        setState(() {
          if (idx >= 0) {
            final updated = Map<String, dynamic>.from(tickets[idx]);
            if (event.data['status'] is String) {
              updated['status'] = event.data['status'];
            }
            if (event.data['priority'] is String) {
              updated['priority'] = event.data['priority'];
            }
            if (event.data['updatedAt'] is String) {
              updated['updatedAt'] = event.data['updatedAt'];
            }
            if (event.data['lastMessageAt'] is String) {
              updated['lastMessageAt'] = event.data['lastMessageAt'];
            }
            final message = asMap(event.data['message']);
            if (event.type == CourierRealtimeEventType.supportMessageNew &&
                message['body'] is String) {
              updated['lastMessagePreview'] = message['body'];
            }
            final next = List<Map<String, dynamic>>.from(tickets);
            next.removeAt(idx);
            next.insert(0, updated);
            tickets = next;
          }
          if (detail?['id']?.toString() == ticketId) {
            final nextDetail = Map<String, dynamic>.from(detail!);
            if (event.data['status'] is String) {
              nextDetail['status'] = event.data['status'];
            }
            if (event.data['priority'] is String) {
              nextDetail['priority'] = event.data['priority'];
            }
            if (event.type == CourierRealtimeEventType.supportMessageNew &&
                event.data['message'] is Map) {
              final incoming = Map<String, dynamic>.from(
                event.data['message'] as Map,
              );
              if (incoming['isInternal'] != true) {
                final existing = asList(nextDetail['messages']).map(asMap).toList();
                final msgId = incoming['id']?.toString();
                if (msgId == null ||
                    !existing.any((m) => m['id']?.toString() == msgId)) {
                  existing.add(incoming);
                  nextDetail['messages'] = existing;
                  if (incoming['body'] is String) {
                    nextDetail['lastMessagePreview'] = incoming['body'];
                  }
                  unawaited(
                    widget.client
                        .post('/v1/support/tickets/$ticketId/read', const {})
                        .catchError((_) => <String, dynamic>{}),
                  );
                }
              }
            }
            detail = nextDetail;
          }
        });
      }
    });
    _load();
  }

  @override
  void dispose() {
    _realtime?.cancel();
    _searchDebounce?.cancel();
    _draftDebounce?.cancel();
    subject.removeListener(_scheduleDraftSave);
    message.removeListener(_scheduleDraftSave);
    orderId.removeListener(_scheduleDraftSave);
    _saveDraftNow();
    search.dispose();
    subject.dispose();
    message.dispose();
    reply.dispose();
    orderId.dispose();
    ratingComment.dispose();
    super.dispose();
  }

  Future<void> _restoreDraft() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_draftKey);
      if (raw == null || raw.isEmpty) return;
      final map = asMap(jsonDecode(raw));
      if (!mounted) return;
      subject.text = (map['subject'] ?? '').toString();
      message.text = (map['message'] ?? '').toString();
      orderId.text = (map['orderId'] ?? '').toString();
      category = (map['category'] ?? category).toString();
      subcategory = (map['subcategory'] ?? subcategory).toString();
      priority = (map['priority'] ?? priority).toString();
      if (!subs.contains(subcategory)) subcategory = subs.first;
      setState(() {});
    } catch (_) {}
  }

  void _scheduleDraftSave() {
    _draftDebounce?.cancel();
    _draftDebounce = Timer(const Duration(milliseconds: 400), _saveDraftNow);
  }

  Future<void> _saveDraftNow() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final payload = {
        'subject': subject.text,
        'message': message.text,
        'orderId': orderId.text,
        'category': category,
        'subcategory': subcategory,
        'priority': priority,
      };
      final hasAny =
          subject.text.trim().isNotEmpty ||
          message.text.trim().isNotEmpty ||
          orderId.text.trim().isNotEmpty;
      if (!hasAny) {
        await prefs.remove(_draftKey);
      } else {
        await prefs.setString(_draftKey, jsonEncode(payload));
      }
    } catch (_) {}
  }

  List<String> get subs => List<String>.from(
    (categories.firstWhere(
          (c) => c['code'] == category,
          orElse: () => categories.first,
        )['subs']
        as List),
  );

  Future<void> _load({String? openId, bool reset = true}) async {
    if (reset) {
      setState(() {
        loading = true;
        error = null;
        offset = 0;
        hasMore = true;
      });
    } else {
      setState(() {
        loadingMore = true;
        error = null;
      });
    }
    try {
      final result = asMap(
        await widget.client.get(
          '/v1/courier/support/tickets?limit=$pageSize&offset=${reset ? 0 : offset}',
        ),
      );
      final items = asList(result['items']).map(asMap).toList();
      Map<String, dynamic>? nextDetail = detail;
      final target = openId ?? detail?['id']?.toString();
      if (target != null && target.isNotEmpty) {
        final lim = fullHistory ? '' : '?messageLimit=60';
        nextDetail = asMap(
          await widget.client.get('/v1/courier/support/tickets/$target$lim'),
        );
        unawaited(
          widget.client
              .post('/v1/support/tickets/$target/read', const {})
              .catchError((_) => <String, dynamic>{}),
        );
      } else {
        nextDetail = null;
      }
      if (!mounted) return;
      setState(() {
        if (reset) {
          tickets = items;
        } else {
          final seen = tickets.map((t) => t['id']?.toString()).toSet();
          tickets = [
            ...tickets,
            ...items.where((t) => !seen.contains(t['id']?.toString())),
          ];
        }
        offset = tickets.length;
        hasMore = items.length >= pageSize;
        detail = nextDetail;
        loading = false;
        loadingMore = false;
      });
    } catch (e) {
      if (!mounted) return;
      setState(() {
        error = e.toString();
        loading = false;
        loadingMore = false;
      });
    }
  }

  Future<void> _loadMore() async {
    if (loading || loadingMore || !hasMore) return;
    await _load(reset: false);
  }

  Future<void> _loadFullHistory() async {
    if (detail == null) return;
    setState(() {
      fullHistory = true;
      loadingFullHistory = true;
    });
    await _load(openId: detail?['id']?.toString());
    if (mounted) setState(() => loadingFullHistory = false);
  }

  Future<List<String>> _upload(List<XFile> selected) async {
    final ids = <String>[];
    for (final file in selected.take(5)) {
      final bytes = await file.readAsBytes();
      if (bytes.length > 5 * 1024 * 1024) {
        throw Exception(
          '${file.name} is larger than 5 MB. Please choose a smaller image.',
        );
      }
      final lower = file.name.toLowerCase();
      final contentType = lower.endsWith('.png')
          ? 'image/png'
          : lower.endsWith('.webp')
          ? 'image/webp'
          : lower.endsWith('.pdf')
          ? 'application/pdf'
          : lower.endsWith('.txt')
          ? 'text/plain'
          : 'image/jpeg';
      final res = asMap(
        await widget.client.post('/v1/support/attachments', {
          'fileName': file.name,
          'contentType': contentType,
          'dataBase64': base64Encode(bytes),
        }),
      );
      ids.add(res['id'].toString());
    }
    return ids;
  }

  Future<void> _create() async {
    if (subject.text.trim().length < 3 || message.text.trim().isEmpty) return;
    setState(() => submitting = true);
    try {
      final attachmentIds = await _upload(files);
      final created = asMap(
        await widget.client.post('/v1/courier/support/tickets', {
          'subject': subject.text.trim(),
          'category': category,
          'subcategory': subcategory,
          'orderId': orderId.text.trim().isEmpty ? null : orderId.text.trim(),
          'priority': priority,
          'message': message.text.trim(),
          'attachmentIds': attachmentIds,
        }),
      );
      subject.clear();
      message.clear();
      orderId.clear();
      files.clear();
      priority = 'NORMAL';
      await _load(openId: created['id']?.toString());
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('Support ticket submitted.')),
        );
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(e.toString())));
      }
    } finally {
      if (mounted) setState(() => submitting = false);
    }
  }

  Future<void> _reply() async {
    final id = detail?['id']?.toString();
    if (id == null || reply.text.trim().isEmpty) return;
    setState(() => submitting = true);
    try {
      final attachmentIds = await _upload(replyFiles);
      await widget.client.post('/v1/courier/support/tickets/$id/messages', {
        'body': reply.text.trim(),
        'attachmentIds': attachmentIds,
      });
      reply.clear();
      replyFiles.clear();
      await _load(openId: id);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(e.toString())));
      }
    } finally {
      if (mounted) setState(() => submitting = false);
    }
  }

  Future<void> _reopen() async {
    final id = detail?['id']?.toString();
    if (id == null) return;
    setState(() => submitting = true);
    try {
      await widget.client.post('/v1/courier/support/tickets/$id/reopen', {
        'reason': 'Issue still not resolved',
      });
      await _load(openId: id);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(e.toString())));
      }
    } finally {
      if (mounted) setState(() => submitting = false);
    }
  }

  Future<void> _rate() async {
    final id = detail?['id']?.toString();
    if (id == null) return;
    setState(() => submitting = true);
    try {
      await widget.client.post('/v1/courier/support/tickets/$id/rating', {
        'rating': rating,
        'comment': ratingComment.text.trim().isEmpty
            ? null
            : ratingComment.text.trim(),
      });
      ratingComment.clear();
      await _load(openId: id);
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(e.toString())));
      }
    } finally {
      if (mounted) setState(() => submitting = false);
    }
  }

  Future<void> _pickFiles({required bool forReply}) async {
    final picker = ImagePicker();
    final picked = await picker.pickMultiImage(imageQuality: 85);
    if (!mounted) return;
    setState(() {
      if (forReply) {
        replyFiles
          ..clear()
          ..addAll(picked.take(5));
      } else {
        files
          ..clear()
          ..addAll(picked.take(5));
      }
    });
  }

  @override
  Widget build(BuildContext context) {
    final d = detail;
    return Scaffold(
      appBar: AppBar(title: const Text('Courier support')),
      body: loading
          ? CourierConnectingLoader(
              message: 'Loading support tickets…',
              onRetry: () => _load(),
            )
          : ListView(
              padding: const EdgeInsets.all(16),
              children: [
                if (error != null)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 12),
                    child: ErrorBanner(message: error!),
                  ),
                Card(
                  color: const Color(0xFFFFF6EF),
                  child: const Padding(
                    padding: EdgeInsets.all(14),
                    child: Text(
                      'Emergency? Call local emergency services first. This ticket is for support follow-up, not emergency dispatch.',
                      style: TextStyle(color: Color(0xFF8A4B2A)),
                    ),
                  ),
                ),
                const SizedBox(height: 12),
                Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'Report an issue',
                          style: TextStyle(
                            fontSize: 16,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        const SizedBox(height: 10),
                        DropdownButtonFormField<String>(
                          key: ValueKey(category),
                          initialValue: category,
                          decoration: const InputDecoration(
                            labelText: 'Category',
                          ),
                          items: categories
                              .map(
                                (c) => DropdownMenuItem(
                                  value: c['code'] as String,
                                  child: Text(c['label'] as String),
                                ),
                              )
                              .toList(),
                          onChanged: (v) => setState(() {
                            category = v ?? category;
                            subcategory = subs.first;
                          }),
                        ),
                        const SizedBox(height: 8),
                        DropdownButtonFormField<String>(
                          key: ValueKey(
                            '$category:${subs.contains(subcategory) ? subcategory : subs.first}',
                          ),
                          initialValue: subs.contains(subcategory)
                              ? subcategory
                              : subs.first,
                          decoration: const InputDecoration(
                            labelText: 'Subcategory',
                          ),
                          items: subs
                              .map(
                                (s) => DropdownMenuItem(
                                  value: s,
                                  child: Text(label(s)),
                                ),
                              )
                              .toList(),
                          onChanged: (v) =>
                              setState(() => subcategory = v ?? subcategory),
                        ),
                        const SizedBox(height: 8),
                        DropdownButtonFormField<String>(
                          key: ValueKey(priority),
                          initialValue: priority,
                          decoration: const InputDecoration(
                            labelText: 'Priority',
                          ),
                          items: const ['LOW', 'NORMAL', 'HIGH', 'URGENT']
                              .map(
                                (p) =>
                                    DropdownMenuItem(value: p, child: Text(p)),
                              )
                              .toList(),
                          onChanged: (v) =>
                              setState(() => priority = v ?? priority),
                        ),
                        const SizedBox(height: 8),
                        TextField(
                          controller: orderId,
                          decoration: const InputDecoration(
                            labelText: 'Related order ID (optional)',
                          ),
                        ),
                        const SizedBox(height: 8),
                        TextField(
                          controller: subject,
                          decoration: const InputDecoration(
                            labelText: 'Subject',
                          ),
                          maxLength: 160,
                        ),
                        TextField(
                          controller: message,
                          decoration: const InputDecoration(
                            labelText: 'Details',
                          ),
                          minLines: 3,
                          maxLines: 6,
                          maxLength: 4000,
                        ),
                        const SizedBox(height: 6),
                        Row(
                          children: [
                            OutlinedButton.icon(
                              onPressed: submitting
                                  ? null
                                  : () => _pickFiles(forReply: false),
                              icon: const Icon(Icons.attach_file),
                              label: const Text('Add photos'),
                            ),
                            const SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                files.isEmpty
                                    ? 'No photos selected'
                                    : files.map((f) => f.name).join(', '),
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 10),
                        FilledButton(
                          onPressed: submitting ? null : _create,
                          child: Text(
                            submitting ? 'Submitting...' : 'Submit ticket',
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                const SizedBox(height: 14),
                const Text(
                  'Your tickets',
                  style: TextStyle(fontSize: 16, fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: search,
                  decoration: const InputDecoration(
                    prefixIcon: Icon(Icons.search),
                    labelText: 'Search tickets',
                    border: OutlineInputBorder(),
                  ),
                  onChanged: (v) {
                    _searchDebounce?.cancel();
                    _searchDebounce = Timer(
                      const Duration(milliseconds: 300),
                      () {
                        if (!mounted) return;
                        setState(() => query = v.trim().toLowerCase());
                      },
                    );
                  },
                ),
                const SizedBox(height: 8),
                ...(() {
                  final q = query;
                  final visible = q.isEmpty
                      ? tickets
                      : tickets
                            .where(
                              (t) =>
                                  '${t['ticketNumber'] ?? ''} ${t['subject'] ?? ''} ${t['category'] ?? ''} ${t['status'] ?? ''}'
                                      .toLowerCase()
                                      .contains(q),
                            )
                            .toList();
                  if (visible.isEmpty) {
                    return [
                      const Card(
                        child: ListTile(
                          title: Text('No matching support tickets'),
                        ),
                      ),
                    ];
                  }
                  return [
                    ...visible
                        .take(20)
                        .map(
                          (t) => Card(
                            child: ListTile(
                              onTap: () => _load(openId: t['id']?.toString()),
                              title: Text(
                                '${t['ticketNumber'] ?? t['id'].toString().substring(0, 8)} · ${t['subject'] ?? ''}',
                              ),
                              subtitle: Text(
                                '${label(t['category']?.toString())} · ${label(t['status']?.toString())}${t['orderNumber'] != null ? ' · ${t['orderNumber']}' : ''}',
                              ),
                              trailing: const Icon(Icons.chevron_right),
                            ),
                          ),
                        ),
                    if (hasMore)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 8),
                        child: Center(
                          child: loadingMore
                              ? const CircularProgressIndicator()
                              : OutlinedButton(
                                  onPressed: _loadMore,
                                  child: const Text('Load more'),
                                ),
                        ),
                      ),
                  ];
                }()),
                if (d != null) ...[
                  const SizedBox(height: 14),
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            '${d['ticketNumber'] ?? ''} · ${d['subject'] ?? ''}',
                            style: const TextStyle(fontWeight: FontWeight.w800),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            '${label(d['category']?.toString())} / ${label(d['subcategory']?.toString())} · ${label(d['status']?.toString())}',
                          ),
                          if ((d['resolutionNote']?.toString() ?? '')
                              .isNotEmpty)
                            Padding(
                              padding: const EdgeInsets.only(top: 8),
                              child: Text(
                                'Resolution: ${d['resolutionNote']}',
                                style: const TextStyle(
                                  color: Color(0xFF2F6B4F),
                                ),
                              ),
                            ),
                          const Divider(height: 20),
                          if (!fullHistory &&
                              asList(d['messages']).length >= 60)
                            Align(
                              alignment: Alignment.centerLeft,
                              child: TextButton(
                                onPressed: loadingFullHistory
                                    ? null
                                    : _loadFullHistory,
                                child: Text(
                                  loadingFullHistory
                                      ? 'Loading...'
                                      : 'Load earlier messages',
                                ),
                              ),
                            ),
                          ...asList(d['messages'])
                              .map(asMap)
                              .map(
                                (m) => Padding(
                                  padding: const EdgeInsets.only(bottom: 10),
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      Text(m['body']?.toString() ?? ''),
                                      if (asList(m['attachments']).isNotEmpty)
                                        Padding(
                                          padding: const EdgeInsets.only(
                                            top: 4,
                                          ),
                                          child: Text(
                                            'Attachments: ${asList(m['attachments']).map((a) => asMap(a)['fileName']).join(', ')}',
                                            style: const TextStyle(
                                              fontSize: 12,
                                              color: Color(0xFF6B7468),
                                            ),
                                          ),
                                        ),
                                      Text(
                                        m['createdAt']?.toString() ?? '',
                                        style: const TextStyle(
                                          fontSize: 11,
                                          color: Color(0xFF6B7468),
                                        ),
                                      ),
                                    ],
                                  ),
                                ),
                              ),
                          if (d['canReopen'] == true)
                            Align(
                              alignment: Alignment.centerLeft,
                              child: OutlinedButton(
                                onPressed: submitting ? null : _reopen,
                                child: const Text('Reopen ticket'),
                              ),
                            ),
                          TextField(
                            controller: reply,
                            decoration: const InputDecoration(
                              labelText: 'Reply to support',
                            ),
                            minLines: 2,
                            maxLines: 5,
                          ),
                          const SizedBox(height: 8),
                          Row(
                            children: [
                              OutlinedButton.icon(
                                onPressed: submitting
                                    ? null
                                    : () => _pickFiles(forReply: true),
                                icon: const Icon(Icons.attach_file),
                                label: const Text('Reply photos'),
                              ),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Text(
                                  replyFiles.isEmpty
                                      ? 'No photos'
                                      : replyFiles
                                            .map((f) => f.name)
                                            .join(', '),
                                  maxLines: 2,
                                  overflow: TextOverflow.ellipsis,
                                ),
                              ),
                            ],
                          ),
                          const SizedBox(height: 8),
                          if (actionError != null)
                            Padding(
                              padding: const EdgeInsets.only(bottom: 8),
                              child: Text(
                                actionError!,
                                style: const TextStyle(
                                  color: Colors.red,
                                  fontSize: 12,
                                ),
                              ),
                            ),
                          FilledButton(
                            onPressed: submitting ? null : _reply,
                            child: const Text('Send reply'),
                          ),
                          if (d['canRate'] == true) ...[
                            const Divider(height: 20),
                            const Text(
                              'Rate support',
                              style: TextStyle(fontWeight: FontWeight.w700),
                            ),
                            DropdownButtonFormField<int>(
                              key: ValueKey(rating),
                              initialValue: rating,
                              items: [5, 4, 3, 2, 1]
                                  .map(
                                    (v) => DropdownMenuItem(
                                      value: v,
                                      child: Text(
                                        '$v star${v == 1 ? '' : 's'}',
                                      ),
                                    ),
                                  )
                                  .toList(),
                              onChanged: (v) => setState(() => rating = v ?? 5),
                            ),
                            TextField(
                              controller: ratingComment,
                              decoration: const InputDecoration(
                                labelText: 'Feedback (optional)',
                              ),
                            ),
                            const SizedBox(height: 8),
                            OutlinedButton(
                              onPressed: submitting ? null : _rate,
                              child: const Text('Submit rating'),
                            ),
                          ],
                          if (d['rating'] != null)
                            Padding(
                              padding: const EdgeInsets.only(top: 8),
                              child: Text('Rated: ${d['rating']}/5'),
                            ),
                        ],
                      ),
                    ),
                  ),
                ],
              ],
            ),
    );
  }
}

class _CourierConnectionStatusBadge extends StatelessWidget {
  const _CourierConnectionStatusBadge({required this.client});
  final ApiClient client;

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<ConnectionStateLabel>(
      valueListenable: client.connectionState,
      builder: (context, state, _) {
        final color = switch (state) {
          ConnectionStateLabel.connected => const Color(0xFF2E7D52),
          ConnectionStateLabel.connecting => const Color(0xFF8A6A1F),
          ConnectionStateLabel.disconnected => const Color(0xFFC62828),
        };
        final label = switch (state) {
          ConnectionStateLabel.connected => 'Connected',
          ConnectionStateLabel.connecting => 'Connecting...',
          ConnectionStateLabel.disconnected => 'Offline — reconnecting',
        };
        return Container(
          width: double.infinity,
          color: color,
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 3),
          child: Text(
            label,
            textAlign: TextAlign.center,
            style: const TextStyle(color: Colors.white, fontSize: 10, fontWeight: FontWeight.w700),
          ),
        );
      },
    );
  }
}

class DeliveryDetailScreen extends StatelessWidget {
  const DeliveryDetailScreen({super.key, required this.item});
  final Map<String, dynamic> item;

  @override
  Widget build(BuildContext context) {
    final breakdown = asMap(item['breakdown']);
    final currency = item['currency']?.toString() ?? 'ETB';
    final total = ((item['earningMinor'] as num?) ?? 0) + ((item['tipMinor'] as num?) ?? 0);
    String money(dynamic minor) => '${(minor is num ? minor : 0) / 100} $currency';
    String text(dynamic value, {String fallback = 'Not recorded'}) {
      final s = value?.toString().trim() ?? '';
      return s.isEmpty ? fallback : s;
    }
    String when(dynamic value) {
      final dt = DateTime.tryParse(value?.toString() ?? '');
      if (dt == null) return 'Not recorded';
      final local = dt.toLocal();
      return '${local.year}-${local.month.toString().padLeft(2, '0')}-${local.day.toString().padLeft(2, '0')} ${local.hour.toString().padLeft(2, '0')}:${local.minute.toString().padLeft(2, '0')}';
    }
    Widget row(String label, String value) => Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [SizedBox(width: 130, child: Text(label, style: const TextStyle(color: Color(0xFF6B7468)))), Expanded(child: Text(value, style: const TextStyle(fontWeight: FontWeight.w600)))]),
    );
    final distance = item['distanceKm'] != null
        ? '${item['distanceKm']} km'
        : (item['distanceMeters'] is num ? '${((item['distanceMeters'] as num) / 1000).toStringAsFixed(2)} km' : 'Not recorded');
    return Scaffold(
      appBar: AppBar(title: const Text('Delivery details')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Card(child: Padding(padding: const EdgeInsets.all(16), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(text(item['orderNumber'], fallback: 'Delivery'), style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
            const SizedBox(height: 4),
            Text(item['paymentMethod']?.toString() == 'cash' ? 'Cash collected' : 'Paid in app', style: const TextStyle(color: Color(0xFF6B7468))),
            const SizedBox(height: 12),
            row('Customer', text(item['customerName'] ?? item['recipientName'], fallback: 'Customer')),
            row('What was delivered', text(item['summary'] ?? item['itemSummary'] ?? item['packageDescription'], fallback: 'Order delivery')),
            row('Picked up', when(item['pickedUpAt'] ?? item['createdAt'])),
            row('Delivered at', when(item['deliveredAt'])),
            row('Pickup', text(item['pickupAddress'] ?? item['merchantName'])),
            row('Dropoff / route', text(item['dropoffAddress'] ?? item['deliveryAddress'])),
            row('Distance', distance),
            row('Total earning', money(total)),
            row('Base', money(breakdown['baseDistanceMinor'] ?? item['earningMinor'] ?? 0)),
            row('Tip', money(breakdown['tipMinor'] ?? item['tipMinor'] ?? 0)),
            row('Bonus', money(breakdown['bonusMinor'] ?? 0)),
            row('Deduction', money(breakdown['deductionsMinor'] ?? 0)),
          ]))),
        ],
      ),
    );
  }
}







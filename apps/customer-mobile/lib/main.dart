import 'dart:async';
import 'dart:convert';
import 'dart:math' show max, min;

import 'package:app_links/app_links.dart';
import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:http/http.dart' as http;
import 'package:file_picker/file_picker.dart';
import 'package:image_picker/image_picker.dart';
import 'package:image/image.dart' as img;
import 'dart:io';
import 'package:path_provider/path_provider.dart';

import 'package:video_player/video_player.dart';
import 'package:visibility_detector/visibility_detector.dart';
import 'package:record/record.dart';
import 'package:audioplayers/audioplayers.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

import 'parcel/parcel_screen.dart';

import 'design/connecting_loader.dart';
import 'design/floating_bars.dart';
import 'design/status_bar_strip.dart';
import 'design/motion.dart';
import 'design/tokens.dart';

import 'package:maplibre_gl/maplibre_gl.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import 'account/accessibility_controller.dart';
import 'account/account_screen.dart';
import 'account/address_map_picker.dart';
import 'account/support_screen.dart';
import 'account/notifications_screen.dart';
import 'realtime/unread_notification_counts.dart';
import 'app_localizations.dart';
import 'app_storage.dart';
export 'performance/cache_policy.dart';
export 'performance/cached_image.dart';
export 'performance/etag_cache.dart';
export 'performance/feed_cache.dart';
export 'performance/feed_cache_io.dart';
export 'performance/media_urls.dart';
export 'performance/perf_monitor.dart';
export 'performance/read_cache_policy.dart';
export 'performance/video_cache.dart';
export 'performance/video_cache_index.dart';

import 'discovery/discovery_screen.dart';
import 'performance/cache_policy.dart';
import 'performance/cached_image.dart';
import 'performance/etag_cache.dart';
import 'performance/feed_cache.dart';
import 'performance/feed_cache_io.dart';
import 'performance/media_urls.dart';
import 'performance/perf_monitor.dart';
import 'performance/read_cache_policy.dart';
import 'performance/video_cache.dart';
import 'maps/map_models.dart';
import 'maps/map_style_cache.dart';
import 'menu/qr_menu_code.dart';
import 'menu/qr_scan_screen.dart';
import 'orders/chat_message_sync.dart';
import 'push_service.dart';

part 'orders/courier_profile_screen.dart';
part 'orders/order_experience.dart';
part 'social/social_screen.dart';
part 'social/post_card.dart';
part 'social/media.dart';
part 'social/comments.dart';
part 'social/composer.dart';
part 'social/profile.dart';
part 'social/conversation.dart';
part 'social/discover_catalog_selector.dart';
part 'social/community_chat_widget.dart';
part 'social/community_form_sheet.dart';
part 'social/community_page.dart';
part 'social/community_management_sheet.dart';
part 'social/onboarding_screen.dart';
part 'social/social_api_limits.dart';
part 'social/social_search_screen.dart';
part 'realtime/app_realtime.dart';

/// Booking-first businesses (hotels, guest houses, pensions) use the booking
/// experience instead of delivery/pickup checkout.
bool isBookingBusinessKind(String? kind) =>
    kind == 'hotel' || kind == 'guest_house' || kind == 'pension';

const String _apiBaseUrlEnv = String.fromEnvironment('API_BASE_URL');
const String _apiCertPinsEnv = String.fromEnvironment('API_CERT_SHA256_PINS');
const String _defaultApiBaseUrl =
    'https://delivery-app-api-v2i0.onrender.com/api';
String get apiBaseUrl {
  if (_apiBaseUrlEnv.isNotEmpty) return _apiBaseUrlEnv;
  return _defaultApiBaseUrl;
}
bool get hasApiBaseUrl => apiBaseUrl.trim().isNotEmpty;

const String _defaultPublicStorefrontBaseUrl =
    'https://delivery-merchant-azure.vercel.app';
const String _publicStorefrontBaseUrlEnv = String.fromEnvironment(
  'PUBLIC_STOREFRONT_BASE_URL',
  defaultValue: _defaultPublicStorefrontBaseUrl,
);

String get publicStorefrontBaseUrl {
  final configured = _publicStorefrontBaseUrlEnv.trim();
  final base = (configured.isEmpty
          ? _defaultPublicStorefrontBaseUrl
          : configured)
      .replaceAll(RegExp(r'/+$'), '');
  return base.isEmpty ? _defaultPublicStorefrontBaseUrl : base;
}

String socialPostPublicUrl(String postId) =>
    '$publicStorefrontBaseUrl/p/${Uri.encodeComponent(postId)}';

String socialPostAppLink(String postId) =>
    'deliveryapp://post/${Uri.encodeComponent(postId)}';

String? parseSocialPostId(Uri uri) {
  final scheme = uri.scheme.toLowerCase();
  final host = uri.host.toLowerCase();
  final segments = uri.pathSegments
      .where((segment) => segment.isNotEmpty)
      .toList(growable: false);
  String? candidate;
  if (scheme == 'deliveryapp') {
    if (host == 'post' && segments.length == 1) {
      candidate = segments.first;
    } else if (host.isEmpty &&
        segments.length == 2 &&
        (segments[0] == 'post' || segments[0] == 'p')) {
      candidate = segments[1];
    }
  } else if (scheme == 'https' && segments.length == 2 && segments[0] == 'p') {
    final storefrontHost = Uri.tryParse(publicStorefrontBaseUrl)?.host.toLowerCase();
    if (storefrontHost != null && storefrontHost == host) candidate = segments[1];
  }
  if (candidate == null || candidate.isEmpty || candidate.length > 128) {
    return null;
  }
  return candidate;
}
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

/// Shared post-launch media services (also used by social/discovery widgets).
final VideoPrefetchQueue appVideoPrefetchQueue = VideoPrefetchQueue();
final BoundedPlayerPool<VideoPlayerController> appVideoPlayerPool =
    BoundedPlayerPool<VideoPlayerController>(
  maxPlayers: 3,
  onEvict: _SocialVideoState.handlePoolEviction,
  dispose: (controller) {
    try {
      controller.pause();
    } catch (_) {}
    try {
      controller.dispose();
    } catch (_) {}
  },
);

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  PerfMonitor.instance.markAppStart();

  // Only the minimum work needed for the first frame runs before `runApp`:
  // open prefs, preload the small disk list/ETag mirrors into memory, restore session.
  PersistentLocalCacheBackend? listBackend;
  PersistentLocalCacheBackend? etagBackend;
  PersistentLocalCacheBackend? readCacheBackend;
  try {
    final results = await Future.wait<PersistentLocalCacheBackend>([
      PersistentLocalCacheBackend.open(
        folderName: 'delivery_list_cache',
        maxFiles: 90,
        maxTotalBytes: 10 * 1024 * 1024,
      ),
      PersistentLocalCacheBackend.open(
        folderName: 'delivery_etag_cache',
        maxFiles: 48,
        maxTotalBytes: 5 * 1024 * 1024,
      ),
      PersistentLocalCacheBackend.open(
        folderName: 'delivery_read_cache',
        maxFiles: 120,
        maxTotalBytes: 8 * 1024 * 1024,
      ),
    ]);
    listBackend = results[0];
    etagBackend = results[1];
    readCacheBackend = results[2];
  } catch (error) {
    debugPrint('[PERF] disk cache preload skipped: $error');
  }
  if (listBackend != null) setSharedListCacheBackend(listBackend);
  final etagCache = EtagCache(
    backend: etagBackend ?? sharedListCacheBackend,
  );
  setSharedEtagCache(etagCache);

  final storage = await AppStorage.open();
  final client = ApiClient(storage, readCacheBackend: readCacheBackend);
  appMediaUrlResolver = resolveMediaUrl;
  appMediaHeadersResolver = client.mediaHeadersForUrl;

  final capturedListBackend = listBackend;
  final capturedReadCacheBackend = readCacheBackend;
  client._readCache.clearAllBackend = capturedReadCacheBackend?.clearAll;
  storage.onAccountDataCleared = () async {
    client.clearReadCache();
    try {
      await Future.wait<void>([
        if (capturedListBackend != null) capturedListBackend.clearAll(),
        if (capturedReadCacheBackend != null) capturedReadCacheBackend.clearAll(),
        etagCache.clear(),
        clearAllAppImageCaches(),
        VideoDiskCache.instance.clear(),
      ]);
      appVideoPrefetchQueue.clear();
    } catch (_) {}
  };

  await client.restoreSession(deferCartMerge: true);
  final push = PushService(
    app: 'customer',
    post: client.post,
    delete: client.delete,
    hasSession: () => client.session != null,
    messengerKey: scaffoldMessengerKey,
  );
  runApp(DeliveryApp(client: client, storage: storage, push: push));

  // Defer non-essential startup work until after the first frame is on screen so
  // the first feed request and cached render never compete with health checks,
  // sync loops, Firebase push setup, cart merge or websocket handshakes.
  WidgetsBinding.instance.addPostFrameCallback((_) {
    unawaited(
      Future<void>.delayed(const Duration(milliseconds: 350), () {
        unawaited(client.warmUp());
      }),
    );
    unawaited(
      Future<void>.delayed(const Duration(milliseconds: 900), () {
        unawaited(client.startSync());
        if (client.session != null) unawaited(client.mergeGuestCart());
      }),
    );
    unawaited(
      Future<void>.delayed(const Duration(milliseconds: 1400), () {
        unawaited(push.initialize());
        unawaited(VideoDiskCache.instance.init());
      }),
    );
  });
}

class DeliveryApp extends StatefulWidget {
  const DeliveryApp({
    super.key,
    required this.client,
    required this.storage,
    required this.push,
  });

  final ApiClient client;
  final AppStorage storage;
  final PushService push;

  @override
  State<DeliveryApp> createState() => _DeliveryAppState();
}

class _DeliveryAppState extends State<DeliveryApp> {
  final GlobalKey<NavigatorState> _navigatorKey = GlobalKey<NavigatorState>();
  late final AppLinks _appLinks;
  StreamSubscription<Uri>? _appLinkSubscription;
  String? _openingMenuQrCode;
  String? _openingCommunityToken;
  String? _openingPostId;
  Locale? _locale;
  ThemeMode _themeMode = ThemeMode.light;

  @override
  void initState() {
    super.initState();
    _appLinks = AppLinks();
    _appLinkSubscription = _appLinks.uriLinkStream.listen(
      (uri) => unawaited(_openAppLink(uri)),
      onError: (Object _) {},
    );
    unawaited(_openInitialAppLink());
    final code = widget.storage.localeCode;
    if (code != null && code.isNotEmpty) _locale = Locale(code);
    _themeMode = _themeModeFromCode(widget.storage.themeModeCode);
    unawaited(accessibilityController.load(widget.storage));
  }

  @override
  void dispose() {
    unawaited(_appLinkSubscription?.cancel());
    super.dispose();
  }

  Future<void> _openAppLink(Uri uri) async {
    const storefrontHost = 'delivery-merchant-azure.vercel.app';
    final scheme = uri.scheme.toLowerCase();
    final host = uri.host.toLowerCase();
    final segments = uri.pathSegments;

    final postId = parseSocialPostId(uri);
    if (postId != null) {
      if (_openingPostId != postId) {
        _openingPostId = postId;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          unawaited(_resolveAndOpenSocialPost(postId));
        });
      }
      return;
    }

    if (scheme == 'deliveryapp' && host == 'community' && segments.isNotEmpty) {
      final token = segments.first;
      if (token.isNotEmpty && _openingCommunityToken != token) {
        _openingCommunityToken = token;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          unawaited(_resolveAndOpenCommunityInvite(token));
        });
      }
      return;
    }

    if (scheme == 'https' &&
        host == storefrontHost &&
        segments.length == 2 &&
        segments[0] == 'c') {
      final token = segments[1];
      if (token.isNotEmpty && _openingCommunityToken != token) {
        _openingCommunityToken = token;
        WidgetsBinding.instance.addPostFrameCallback((_) {
          unawaited(_resolveAndOpenCommunityInvite(token));
        });
      }
      return;
    }

    if (scheme != 'https' || host != storefrontHost) return;
    if (segments.length != 3 || segments[0] != 'menu' || segments[1] != 'qr') {
      return;
    }
    final code = parseMenuQrCode(uri.toString());
    if (code == null || _openingMenuQrCode == code) return;
    _openingMenuQrCode = code;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      unawaited(_resolveAndOpenMenuQr(code));
    });
  }

  Future<void> _openInitialAppLink() async {
    try {
      final initialLink = await _appLinks.getInitialLink();
      if (initialLink != null) await _openAppLink(initialLink);
    } catch (_) {
      // A malformed or unavailable initial URL should leave the app on Home.
    }
  }

  Future<void> _resolveAndOpenMenuQr(String code) async {
    try {
      final resolved = asMap(
        await widget.client.get('/v1/menu/qr/${Uri.encodeComponent(code)}'),
      );
      final merchantId = resolved['merchantId']?.toString() ?? '';
      final locationId = resolved['locationId']?.toString() ?? '';
      final fulfillmentMode = resolved['fulfillmentMode'] == 'table'
          ? 'table'
          : 'pickup';
      final tableLabel = resolved['tableLabel']?.toString();
      if (merchantId.isEmpty || locationId.isEmpty) {
        throw ApiException('This QR code is not linked to an active location.');
      }
      if (fulfillmentMode == 'table' &&
          (tableLabel == null || tableLabel.trim().isEmpty)) {
        throw ApiException(
          'This table menu needs to be refreshed by the merchant.',
        );
      }
      final navigator = _navigatorKey.currentState;
      if (!mounted || navigator == null) return;
      await navigator.push(
        MaterialPageRoute<void>(
          builder: (_) => MerchantScreen(
            client: widget.client,
            merchantId: merchantId,
            menuQrCode: code,
            qrPickupLocationId: locationId,
            qrPickupLocationName: resolved['locationName']?.toString(),
            qrFulfillmentMode: fulfillmentMode,
            qrTableLabel: tableLabel,
          ),
        ),
      );
    } catch (cause) {
      scaffoldMessengerKey.currentState?.showSnackBar(
        SnackBar(content: Text(cause.toString())),
      );
    } finally {
      _openingMenuQrCode = null;
    }
  }

  Future<void> _resolveAndOpenCommunityInvite(String token) async {
    final l10n = AppLocalizations.of(context);
    try {
      if (widget.client.session == null) {
        scaffoldMessengerKey.currentState?.showSnackBar(
          SnackBar(content: Text(l10n.communitySignInForInvite)),
        );
        return;
      }
      final resolved = asMap(
        await widget.client
            .get('/v1/communities/invites/${Uri.encodeComponent(token)}'),
      );
      final communityId = resolved['communityId']?.toString() ?? '';
      if (communityId.isEmpty) {
        throw StateError(l10n.communityInviteInvalid);
      }
      final navigator = _navigatorKey.currentState;
      if (!mounted || navigator == null) return;
      await navigator.push(
        MaterialPageRoute<void>(
          builder: (_) => CommunityPage(
            client: widget.client,
            communityId: communityId,
          ),
        ),
      );
    } catch (cause) {
      scaffoldMessengerKey.currentState?.showSnackBar(
        SnackBar(
          content: Text(
            cause is StateError
                ? cause.message.replaceFirst('StateError: ', '')
                : l10n.communityInviteFailed,
          ),
        ),
      );
    } finally {
      _openingCommunityToken = null;
    }
  }

  Future<void> _resolveAndOpenSocialPost(String postId) async {
    try {
      if (widget.client.session == null) {
        scaffoldMessengerKey.currentState?.showSnackBar(
          const SnackBar(content: Text('Sign in to view this post.')),
        );
        return;
      }
      final post = asMap(
        await widget.client.get(
          '/v1/social/posts/${Uri.encodeComponent(postId)}',
        ),
      );
      if ((post['id']?.toString() ?? '').isEmpty) {
        throw StateError('This post is no longer available.');
      }
      final navigator = _navigatorKey.currentState;
      if (!mounted || navigator == null) return;
      await _openSocialPostDetailsOnNavigator(
        navigator,
        widget.client,
        post,
        realtime: _SocialRealtime(widget.client),
      );
    } catch (cause) {
      scaffoldMessengerKey.currentState?.showSnackBar(
        SnackBar(
          content: Text(
            cause is StateError
                ? cause.message.replaceFirst('StateError: ', '')
                : 'This post is not available.',
          ),
        ),
      );
    } finally {
      _openingPostId = null;
    }
  }

  void _changeLocale(String code) {
    setState(() => _locale = Locale(code));
    unawaited(widget.storage.setLocaleCode(code));
  }

  void _changeThemeMode(ThemeMode mode) {
    setState(() => _themeMode = mode);
    unawaited(widget.storage.setThemeModeCode(_themeModeToCode(mode)));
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
    final scheme = ColorScheme.fromSeed(
      seedColor: const Color(0xFFE8613D),
      brightness: Brightness.light,
      surface: canvas,
    );
    final darkScheme = ColorScheme.fromSeed(
      seedColor: const Color(0xFFE8613D),
      brightness: Brightness.dark,
      surface: const Color(0xFF141A16),
    );
    return MaterialApp(
      navigatorKey: _navigatorKey,
      title: 'delivery_app',
      debugShowCheckedModeBanner: false,
      locale: _locale,
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      themeMode: _themeMode,
      darkTheme: ThemeData(
        useMaterial3: true,
        colorScheme: darkScheme,
        scaffoldBackgroundColor: const Color(0xFF101613),
        visualDensity: VisualDensity.adaptivePlatformDensity,
        cardTheme: const CardThemeData(
          color: Colors.transparent,
          surfaceTintColor: Colors.transparent,
          elevation: 0,
          margin: EdgeInsets.zero,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.all(Radius.circular(16)),
            side: BorderSide.none,
          ),
        ),
        inputDecorationTheme: InputDecorationTheme(
          filled: true,
          fillColor: const Color(0xFF171E19),
          border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(16),
            borderSide: const BorderSide(color: Color(0xFF33403A)),
          ),
          enabledBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(16),
            borderSide: const BorderSide(color: Color(0xFF33403A)),
          ),
        ),
        filledButtonTheme: FilledButtonThemeData(
          style: FilledButton.styleFrom(minimumSize: const Size(0, 50)),
        ),
        outlinedButtonTheme: OutlinedButtonThemeData(
          style: OutlinedButton.styleFrom(minimumSize: const Size(0, 48)),
        ),
        textButtonTheme: TextButtonThemeData(
          style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
        ),
        iconButtonTheme: IconButtonThemeData(
          style: IconButton.styleFrom(
            minimumSize: const Size(48, 48),
            tapTargetSize: MaterialTapTargetSize.padded,
          ),
        ),
        bottomSheetTheme: const BottomSheetThemeData(
          backgroundColor: Color(0xFF171E19),
          surfaceTintColor: Colors.transparent,
          showDragHandle: true,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.vertical(top: Radius.circular(26)),
          ),
        ),
        dialogTheme: DialogThemeData(
          backgroundColor: const Color(0xFF171E19),
          surfaceTintColor: Colors.transparent,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
          insetPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
          actionsPadding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
        ),
        popupMenuTheme: PopupMenuThemeData(
          color: const Color(0xFF171E19),
          surfaceTintColor: Colors.transparent,
          elevation: 6,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
          menuPadding: const EdgeInsets.symmetric(vertical: 8),
        ),
        dropdownMenuTheme: DropdownMenuThemeData(
          menuStyle: MenuStyle(
            backgroundColor: const WidgetStatePropertyAll(Color(0xFF171E19)),
            surfaceTintColor: const WidgetStatePropertyAll(Colors.transparent),
            shape: WidgetStatePropertyAll(
              RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
            ),
          ),
        ),
        chipTheme: ChipThemeData(
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12)),
          side: const BorderSide(color: Color(0xFF33403A)),
          labelPadding: const EdgeInsets.symmetric(horizontal: 10, vertical: 2),
        ),
      ),
      theme: ThemeData(
        useMaterial3: true,
        colorScheme: scheme,
        scaffoldBackgroundColor: canvas,
        splashFactory: InkSparkle.splashFactory,
        visualDensity: VisualDensity.adaptivePlatformDensity,
        textTheme: const TextTheme(
          displaySmall: TextStyle(
            fontSize: 30,
            fontWeight: FontWeight.w800,
            letterSpacing: 0,
          ),
          headlineSmall: TextStyle(
            fontSize: 24,
            fontWeight: FontWeight.w800,
            letterSpacing: 0,
          ),
          titleLarge: TextStyle(
            fontSize: 20,
            fontWeight: FontWeight.w800,
            letterSpacing: 0,
          ),
          titleMedium: TextStyle(
            fontSize: 16,
            fontWeight: FontWeight.w700,
            letterSpacing: -0.3,
          ),
          titleSmall: TextStyle(fontSize: 14, fontWeight: FontWeight.w700),
          bodyMedium: TextStyle(fontSize: 14, height: 1.35),
          bodySmall: TextStyle(fontSize: 12, height: 1.35),
          labelLarge: TextStyle(fontSize: 13, fontWeight: FontWeight.w700),
          labelSmall: TextStyle(fontSize: 11, fontWeight: FontWeight.w600),
        ),
        appBarTheme: const AppBarTheme(
          backgroundColor: canvas,
          surfaceTintColor: Colors.transparent,
          elevation: 0,
          scrolledUnderElevation: 0,
          centerTitle: false,
          iconTheme: IconThemeData(color: Color(0xFF20261F)),
          titleTextStyle: TextStyle(
            color: Color(0xFF20261F),
            fontSize: 22,
            fontWeight: FontWeight.w800,
            letterSpacing: 0,
          ),
        ),
        cardTheme: const CardThemeData(
          color: Colors.transparent,
          surfaceTintColor: Colors.transparent,
          elevation: 0,
          margin: EdgeInsets.zero,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.all(Radius.circular(16)),
            side: BorderSide.none,
          ),
        ),
        inputDecorationTheme: InputDecorationTheme(
          filled: true,
          fillColor: const Color(0xFFFFFDF7),
          hintStyle: const TextStyle(color: Color(0xFF8A928B)),
          prefixIconColor: const Color(0xFF6B7468),
          suffixIconColor: const Color(0xFF6B7468),
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 16,
            vertical: 15,
          ),
          border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(16),
            borderSide: const BorderSide(color: Color(0xFFE6E1D3)),
          ),
          enabledBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(16),
            borderSide: const BorderSide(color: Color(0xFFE6E1D3)),
          ),
          focusedBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(16),
            borderSide: const BorderSide(color: Color(0xFFE8613D), width: 1.6),
          ),
        ),
        filledButtonTheme: FilledButtonThemeData(
          style: FilledButton.styleFrom(
            backgroundColor: const Color(0xFF20261F),
            foregroundColor: Colors.white,
            minimumSize: const Size(0, 50),
            padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 12),
            textStyle: const TextStyle(
              fontWeight: FontWeight.w700,
              fontSize: 14,
            ),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(14),
            ),
          ),
        ),
        outlinedButtonTheme: OutlinedButtonThemeData(
          style: OutlinedButton.styleFrom(
            foregroundColor: const Color(0xFF20261F),
            side: const BorderSide(color: Color(0xFFE6E1D3)),
            minimumSize: const Size(0, 48),
            padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 10),
            textStyle: const TextStyle(
              fontWeight: FontWeight.w700,
              fontSize: 13,
            ),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(14),
            ),
          ),
        ),
        textButtonTheme: TextButtonThemeData(
          style: TextButton.styleFrom(
            foregroundColor: const Color(0xFFE8613D),
            minimumSize: const Size(48, 48),
            textStyle: const TextStyle(fontWeight: FontWeight.w700),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(12),
            ),
          ),
        ),
        iconButtonTheme: IconButtonThemeData(
          style: IconButton.styleFrom(
            minimumSize: const Size(48, 48),
            tapTargetSize: MaterialTapTargetSize.padded,
          ),
        ),
        chipTheme: const ChipThemeData(
          side: BorderSide(color: Color(0xFFE6E1D3)),
          backgroundColor: Color(0xFFFFFDF7),
          selectedColor: Color(0xFF20261F),
          secondarySelectedColor: Color(0xFF20261F),
          checkmarkColor: Colors.white,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.all(Radius.circular(12)),
          ),
          labelStyle: TextStyle(
            fontSize: 12,
            fontWeight: FontWeight.w600,
            color: Color(0xFF20261F),
          ),
          secondaryLabelStyle: TextStyle(
            fontSize: 12,
            fontWeight: FontWeight.w700,
            color: Colors.white,
          ),
          padding: EdgeInsets.symmetric(horizontal: 8, vertical: 2),
        ),
        snackBarTheme: SnackBarThemeData(
          behavior: SnackBarBehavior.floating,
          backgroundColor: const Color(0xFF20261F),
          actionTextColor: const Color(0xFFE8613D),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.circular(14),
          ),
        ),
        bottomSheetTheme: const BottomSheetThemeData(
          backgroundColor: Color(0xFFFFFDF7),
          surfaceTintColor: Colors.transparent,
          showDragHandle: true,
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.vertical(top: Radius.circular(26)),
          ),
        ),
        dialogTheme: DialogThemeData(
          backgroundColor: const Color(0xFFFFFDF7),
          surfaceTintColor: Colors.transparent,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(24)),
          insetPadding: const EdgeInsets.symmetric(horizontal: 20, vertical: 24),
          titleTextStyle: const TextStyle(
            color: Color(0xFF151816),
            fontSize: 20,
            fontWeight: FontWeight.w700,
          ),
          contentTextStyle: const TextStyle(
            color: Color(0xFF5F6A64),
            fontSize: 14,
            height: 1.45,
          ),
          actionsPadding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
        ),
        popupMenuTheme: PopupMenuThemeData(
          color: const Color(0xFFFFFDF7),
          surfaceTintColor: Colors.transparent,
          elevation: 6,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
          menuPadding: const EdgeInsets.symmetric(vertical: 8),
        ),
        dropdownMenuTheme: DropdownMenuThemeData(
          menuStyle: MenuStyle(
            backgroundColor: const WidgetStatePropertyAll(Color(0xFFFFFDF7)),
            surfaceTintColor: const WidgetStatePropertyAll(Colors.transparent),
            shape: WidgetStatePropertyAll(
              RoundedRectangleBorder(borderRadius: BorderRadius.circular(16)),
            ),
            padding: const WidgetStatePropertyAll(EdgeInsets.symmetric(vertical: 8)),
          ),
        ),

        dividerTheme: const DividerThemeData(
          color: Color(0xFFD8DCD7),
          thickness: 1,
          space: 1,
        ),
        progressIndicatorTheme: const ProgressIndicatorThemeData(
          color: Color(0xFFE8613D),
        ),
        listTileTheme: const ListTileThemeData(
          iconColor: Color(0xFF6B7468),
          shape: RoundedRectangleBorder(
            borderRadius: BorderRadius.all(Radius.circular(14)),
          ),
        ),
        pageTransitionsTheme: const PageTransitionsTheme(
          builders: {TargetPlatform.android: ZoomPageTransitionsBuilder()},
        ),
      ),
      builder: (context, child) =>
          ValueListenableBuilder<AccessibilitySettings>(
            valueListenable: accessibilityController,
            builder: (context, settings, _) {
              final base = MediaQuery.of(context);
              final systemScale = base.textScaler.scale(16) / 16;
              return MediaQuery(
                data: base.copyWith(
                  textScaler: TextScaler.linear(
                    systemScale * settings.textScale,
                  ),
                  disableAnimations:
                      base.disableAnimations || settings.reduceMotion,
                  highContrast: base.highContrast || settings.highContrast,
                ),
                child: ScaffoldMessenger(
                  key: scaffoldMessengerKey,
                  child: StatusBarStrip(
                    child: PerfMonitor.instance.overlayVisible
                        ? PerfDebugOverlay(
                            child: child ?? const SizedBox.shrink(),
                          )
                        : (child ?? const SizedBox.shrink()),
                  ),
                ),
              );
            },
          ),
      home: AuthGate(
        client: widget.client,
        storage: widget.storage,
        push: widget.push,
        onLocaleChanged: _changeLocale,
        themeMode: _themeMode,
        onThemeModeChanged: _changeThemeMode,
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

/// Converts local Ethiopian phone numbers (09XXXXXXXX / 00951...) into the
/// E.164 format required by the API before any request is sent.
String? normalizePhoneE164(String raw) {
  var cleaned = raw.replaceAll(RegExp(r'[\s\-().]'), '');
  if (cleaned.startsWith('00')) cleaned = '+${cleaned.substring(2)}';
  if (cleaned.startsWith('0') && cleaned.length == 10) {
    cleaned = '+251${cleaned.substring(1)}';
  }
  return RegExp(r'^\+[1-9]\d{7,14}$').hasMatch(cleaned) ? cleaned : null;
}

String _friendlyFieldName(String raw) {
  final cleaned = raw.replaceAll(RegExp(r'[^A-Za-z0-9_ ]'), ' ').trim();
  if (cleaned.isEmpty) return 'This field';
  final words = cleaned
      .replaceAllMapped(RegExp(r'([a-z0-9])([A-Z])'), (m) => '${m.group(1)} ${m.group(2)}')
      .split(RegExp(r'[\s_]+'))
      .where((word) => word.isNotEmpty)
      .toList();
  if (words.isEmpty) return 'This field';
  return words.map((word) {
    final lower = word.toLowerCase();
    if (lower == 'id') return 'ID';
    return '${lower[0].toUpperCase()}${lower.substring(1)}';
  }).join(' ');
}

String _friendlyValidationMessage(String raw) {
  final value = raw.trim();
  if (value.isEmpty) return 'Please check the highlighted fields.';
  final lower = value.toLowerCase();
  final field = value.split(RegExp(r'\s+')).first
      .replaceAll(RegExp(r'[^a-zA-Z0-9_]'), '')
      .toLowerCase();
  if (lower.contains('phonee164') && lower.contains('must match')) {
    return 'Enter a valid phone number (e.g. +251911234567).';
  }
  if ((field == 'code' || lower.contains(r'\d{6}')) && lower.contains('must match')) {
    return 'Enter the 6-digit verification code.';
  }
  if (field == 'challengeid' || lower.contains('challengeid must')) {
    return 'Request a new sign-in code and try again.';
  }
  if (field == 'merchantid' || lower.contains('must be a uuid')) {
    return 'This item is unavailable. Please go back and try again.';
  }
  if (lower.contains('whitelistvalidation') || lower.contains('should not exist')) {
    final unexpected = RegExp(r'^([A-Za-z0-9_.-]+)\s+should not exist')
        .firstMatch(value);
    if (unexpected != null) {
      final name = _friendlyFieldName(unexpected.group(1)!);
      return '$name is not accepted for this request. Please refresh and try again.';
    }
    return 'Some information could not be submitted. Please refresh and try again.';
  }
  if (lower.contains('should not be empty') || lower.contains('must not be empty')) {
    final empty = RegExp(r'^([A-Za-z0-9_.-]+)\s+(?:should|must) not be empty')
        .firstMatch(value);
    if (empty != null) {
      return '${_friendlyFieldName(empty.group(1)!)} is required.';
    }
    return 'Please fill in all required fields.';
  }
  if (lower.contains('must be an email')) return 'Please enter a valid email address.';
  if (lower.contains('must be a number') ||
      lower.contains('must be an integer') ||
      lower.contains('must be a positive')) {
    return 'Please enter a valid number.';
  }
  final lengthMatch = RegExp(
    r'^([A-Za-z0-9_.-]+)\s+must be (longer|shorter) than or equal to (\d+)',
  ).firstMatch(value);
  if (lengthMatch != null) {
    final name = _friendlyFieldName(lengthMatch.group(1)!);
    final bound = lengthMatch.group(3)!;
    return lengthMatch.group(2) == 'longer'
        ? '$name must be at least $bound characters.'
        : '$name must be at most $bound characters.';
  }
  if (lower.contains('must be longer than or equal to') ||
      lower.contains('must be shorter than or equal to') ||
      lower.contains('maxlength') ||
      lower.contains('minlength')) {
    return 'Please check the length of the information you entered.';
  }
  if (lower.contains('must be a string')) return 'Please enter valid text.';
  if (lower.contains('must be')) return 'Please check the information you entered and try again.';
  return value;
}

Object? _normalizeRequestBody(Object? body) {
  if (body is! Map) return body;
  final phone = body['phoneE164'];
  if (phone is! String) return body;
  final normalized = normalizePhoneE164(phone);
  if (normalized == null) {
    throw ApiException('Enter a valid phone number (e.g. +251911234567).', 400);
  }
  return {...body, 'phoneE164': normalized};
}

String apiErrorMessage(dynamic body, int status) {
  if (body is Map) {
    final error = body['error'];
    if (error is Map) {
      final details = error['details'];
      if (details is List && details.isNotEmpty) {
        final messages = details
            .map((item) => _friendlyValidationMessage(item.toString()))
            .where((item) => item.trim().isNotEmpty)
            .toSet()
            .toList();
        if (messages.isNotEmpty) return messages.join(' ');
      }
      if (details is String && details.trim().isNotEmpty) {
        return _friendlyValidationMessage(details);
      }
      final message = error['message'];
      if (message is List && message.isNotEmpty) {
        final messages = message
            .map((item) => _friendlyValidationMessage(item.toString()))
            .where((item) => item.trim().isNotEmpty)
            .toSet()
            .toList();
        if (messages.isNotEmpty) return messages.join(' ');
      }
      if (message != null) return _friendlyValidationMessage(message.toString());
    }
    final message = body['message'];
    if (message is List && message.isNotEmpty) {
      final messages = message
          .map((item) => _friendlyValidationMessage(item.toString()))
          .where((item) => item.trim().isNotEmpty)
          .toSet()
          .toList();
      if (messages.isNotEmpty) return messages.join(' ');
    }
    if (message != null) return _friendlyValidationMessage(message.toString());
  }
  return status >= 500
      ? 'Something went wrong. Please try again.'
      : 'Request failed. Please try again.';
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
  ApiClient(
    this.storage, {
    http.Client? httpClient,
    LocalCacheBackend? readCacheBackend,
  }) : _http = httpClient ?? http.Client() {
    _readCache = ApiReadCache(
      () => session?.user['id']?.toString() ?? 'guest',
      () => offline,
      (
        path, {
        timeout,
        maxAttempts,
        cacheResponse = true,
        conditional = true,
      }) =>
          _send(
        'GET',
        path,
        timeout: timeout,
        maxAttemptsOverride: maxAttempts,
        cacheResponse: cacheResponse,
        conditional: conditional,
      ),
      readCacheBackend,
    );
  }

  late final ApiReadCache _readCache;

  final http.Client _http;
  final AppStorage storage;
  final ValueNotifier<int> pendingSync = ValueNotifier(0);
  final ValueNotifier<ConnectionStateLabel> connectionState =
      ValueNotifier<ConnectionStateLabel>(ConnectionStateLabel.connecting);
  AppRealtimeService? _realtime;
  AppRealtimeService get realtime => _realtime ??= AppRealtimeService(this);
  Session? session;
  StreamSubscription<List<ConnectivityResult>>? _connectivity;
  bool _flushing = false;
  bool offline = false;
  bool _warmedUp = false;

  Future<void> warmUp() async {
    if (_warmedUp) return;
    if (connectionState.value != ConnectionStateLabel.connected) {
      connectionState.value = ConnectionStateLabel.connecting;
    }
    for (var attempt = 0; attempt < 3; attempt++) {
      if (_warmedUp) return;
      try {
        final response = await _http
            .get(Uri.parse('$apiBaseUrl/health/live'))
            .timeout(const Duration(seconds: 8));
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
    if (!_warmedUp) connectionState.value = ConnectionStateLabel.disconnected;
  }

  /// Cache-first GET with stale-while-revalidate for cacheable `/v1/` paths.
  /// Sensitive/live paths (location, tracking, payments, chat, auth) and calls
  /// with `cacheResponse: false` bypass the read cache and hit `_send` directly.
  Future<dynamic> get(String path) => _cachedGet(path);

  Future<dynamic> _cachedGet(
    String path, {
    Duration? timeout,
    int? maxAttempts,
    bool cacheResponse = true,
    bool conditional = true,
  }) =>
      _readCache.get(
        path,
        timeout: timeout,
        maxAttempts: maxAttempts,
        cacheResponse: cacheResponse,
        conditional: conditional,
      );

  /// GET with explicit timeout, attempt budget and conditional (`ETag`) control.
  /// Kept separate from [get] so subclasses overriding `get(String)` are unaffected.
  Future<dynamic> getWithOptions(
    String path, {
    Duration? timeout,
    int? maxAttempts,
    bool cacheResponse = true,
    bool conditional = true,
  }) =>
      _cachedGet(
        path,
        timeout: timeout,
        maxAttempts: maxAttempts,
        cacheResponse: cacheResponse,
        conditional: conditional,
      );

  /// Explicit cache-first read API.
  ///
  /// Calls virtual [get] so test subclasses overriding `get(String)` still
  /// intercept every read. On the real client: fresh entries return without
  /// network; stale entries return instantly while a single background refresh
  /// revalidates and invokes [onFresh] (and emits [cacheUpdates]) only when the
  /// payload changed; misses and [forceRefresh] await a single-flight fetch.
  Future<dynamic> getCacheFirst(
    String path, {
    bool forceRefresh = false,
    Duration? ttl,
    void Function(dynamic fresh)? onFresh,
  }) {
    return _readCache.withRequestOptions(
      path,
      forceRefresh: forceRefresh,
      ttl: ttl,
      onFresh: forceRefresh ? null : onFresh,
      run: () {
        final future = get(path);
        if (forceRefresh && onFresh != null) {
          return future.then((value) {
            onFresh(value);
            return value;
          });
        }
        return future;
      },
    );
  }

  /// Emits the request `path` when a background SWR refresh changes cached data.
  Stream<String> get cacheUpdates => _readCache.updates;

  /// Synchronous cache-first lookup for the current account (never returns data
  /// from another account and never resurrects explicitly invalidated keys).
  dynamic readCached(String path) => _readCache.read(path);

  /// Drops matching cached reads for the current account and prevents any
  /// already in-flight request started earlier from repopulating them.
  void invalidateReadCache([String? pathPrefix]) =>
      _readCache.invalidate(pathPrefix);

  /// Stores an already-fresh snapshot (e.g. reconciled cart) into the read cache.
  bool storeReadCacheSnapshot(String path, dynamic value) =>
      _readCache.storeSnapshot(path, value);

  /// Clears read caches across accounts (sign-out, account switch, 401).
  void clearReadCache() => _readCache.clear();

  /// Headers required to fetch media hosted by our API (`/v1/social/media/...`).
  Map<String, String>? mediaHeadersForUrl(String resolvedUrl) {
    return defaultApiImageHeaders(
      resolvedUrl,
      apiBase: apiBaseUrl,
      deviceId: storage.ensureDeviceId,
      accessToken: () => session?.accessToken,
    );
  }

  Future<dynamic> post(
    String path, [
    Object? body,
    Map<String, String>? headers,
  ]) => _send('POST', path, body: body, headers: headers);

  Future<dynamic> patch(String path, [Object? body]) =>
      _send('PATCH', path, body: body);

  Future<dynamic> put(String path, [Object? body]) =>
      _send('PUT', path, body: body);

  Future<dynamic> delete(String path) => _send('DELETE', path);

  Future<Map<String, dynamic>> uploadBytes(
    String path, {
    required String fieldName,
    required String fileName,
    required List<int> bytes,
    required String contentType,
    Map<String, String>? fields,
  }) async {
    final result = await _send(
      'POST',
      path,
      body: {
        'fileName': fileName,
        'contentType': contentType,
        'dataBase64': base64Encode(bytes),
      },
    );
    return asMap(result);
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
    if (uploadId == null || uploadId.isEmpty) {
      throw ApiException('Upload could not be started.', 0);
    }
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
    return {
      ...completed,
      'uploadId': uploadId,
      'contentType': contentType,
      'fileName': fileName,
      'sizeBytes': total,
    };
  }

  Future<Map<String, dynamic>> uploadChatAttachment({
    required String fileName,
    required List<int> bytes,
    required String contentType,
    void Function(int sent, int total)? onProgress,
  }) async {
    const maxBytes = 10 * 1024 * 1024;
    if (bytes.isEmpty) {
      throw ApiException('"$fileName" is empty. Choose a non-empty file.', 400);
    }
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
    if (uploadId == null || uploadId.isEmpty) {
      throw ApiException('Upload could not be started. Please try again.', 0);
    }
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
    return {
      ...completed,
      'uploadId': uploadId,
      'contentType': contentType,
      'fileName': fileName,
      'sizeBytes': total,
    };
  }

  Future<Uint8List> getBytes(String path) async {
    await _verifyCertPinIfConfigured();
    final headers = <String, String>{'x-device-id': storage.ensureDeviceId()};
    if (session != null) headers['authorization'] = 'Bearer ${session!.accessToken}';
    final response = await _http.get(Uri.parse('$_requiredApiBaseUrl$path'), headers: headers).timeout(const Duration(seconds: 20));
    final bytes = response.bodyBytes;
    if (response.statusCode >= 200 && response.statusCode < 300) return bytes;
    String message = 'Request failed.';
    try {
      final decoded = jsonDecode(utf8.decode(bytes));
      message = _message(decoded, response.statusCode);
    } catch (_) {}
    throw ApiException(message, response.statusCode);
  }

  String? get accessToken => session?.accessToken;

  Future<void> restoreSession({bool deferCartMerge = false}) async {
    final json = await storage.readSession();
    if (json != null) {
      try {
        session = Session.fromJson(json);
        await storage.bindAccount(session!.user['id']?.toString());
      } catch (_) {
        await storage.clearSession();
      }
    }
    pendingSync.value = storage.queue().length;
    if (session != null && !deferCartMerge) unawaited(mergeGuestCart());
  }

  /// Folds the pre-sign-in device cart into the account cart. Best effort:
  /// a failed merge must never block sign-in.
  Future<void> mergeGuestCart() async {
    if (session == null) return;
    try {
      await _send('POST', '/v1/cart/merge', body: const <String, dynamic>{});
    } catch (_) {
      // The guest cart stays on the device and can be merged on the next launch.
    }
  }

  Future<Map<String, dynamic>> reconcileCart() async {
    final result = asMap(
      await _send(
        'POST',
        '/v1/cart/reconcile',
        body: const <String, dynamic>{},
      ),
    );
    _readCache.storeSnapshot('/v1/cart/reconcile', result);
    return result;
  }

  Future<void> startSync() async {
    pendingSync.value = storage.queue().length;
    _connectivity = Connectivity().onConnectivityChanged.listen((results) {
      final online = results.any((result) => result != ConnectivityResult.none);
      offline = !online;
      if (online) unawaited(flushQueue());
    });
    await flushQueue();
  }

  Future<dynamic> postQueued(
    String path, [
    Object? body,
    Map<String, String>? headers,
  ]) async {
    try {
      return await post(path, body, headers);
    } on ApiException catch (error) {
      if (error.statusCode != 0) rethrow;
      await storage.enqueue(
        method: 'POST',
        path: path,
        body: body,
        headers: headers,
      );
      pendingSync.value = storage.queue().length;
      return {'queued': true};
    }
  }

  Future<dynamic> putQueued(String path, [Object? body]) async {
    try {
      return await put(path, body);
    } on ApiException catch (error) {
      if (error.statusCode != 0) rethrow;
      await storage.enqueue(method: 'PUT', path: path, body: body);
      pendingSync.value = storage.queue().length;
      return {'queued': true};
    }
  }

  Future<int> flushQueue() async {
    if (_flushing || session == null) return storage.queue().length;
    _flushing = true;
    try {
      for (final item in storage.queue()) {
        try {
          await _send(
            item.method,
            item.path,
            body: item.body,
            headers: item.headers,
          );
          await storage.removeQueued(item.id);
        } on ApiException catch (error) {
          final permanent =
              error.statusCode >= 400 &&
              error.statusCode < 500 &&
              error.statusCode != 408 &&
              error.statusCode != 429;
          if (permanent) {
            await storage.removeQueued(item.id);
            continue;
          }
          break;
        } catch (_) {
          break;
        }
      }
      pendingSync.value = storage.queue().length;
      return pendingSync.value;
    } finally {
      _flushing = false;
    }
  }

  Future<WebSocketChannel> openTracking(String orderId) async {
    final token = accessToken;
    if (token == null) throw ApiException('Please sign in again.');
    final base = Uri.parse(apiBaseUrl);
    final basePath = base.path.endsWith('/')
        ? base.path.substring(0, base.path.length - 1)
        : base.path;
    final uri = base.replace(
      scheme: base.scheme == 'https' ? 'wss' : 'ws',
      path: '$basePath/v1/tracking/$orderId/ws',
      queryParameters: {'token': token},
    );
    return WebSocketChannel.connect(uri);
  }

  Future<WebSocketChannel> openParcelTracking(String parcelRequestId) async {
    final token = accessToken;
    if (token == null) throw ApiException('Please sign in again.');
    final base = Uri.parse(apiBaseUrl);
    final basePath = base.path.endsWith('/')
        ? base.path.substring(0, base.path.length - 1)
        : base.path;
    final uri = base.replace(
      scheme: base.scheme == 'https' ? 'wss' : 'ws',
      path: '$basePath/v1/parcel-requests/$parcelRequestId/tracking/ws',
      queryParameters: {'token': token},
    );
    return WebSocketChannel.connect(uri);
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
    bool cacheResponse = true,
    bool conditional = true,
    Duration? timeout,
    int? maxAttemptsOverride,
  }) async {
    final requestBody = _normalizeRequestBody(body);
    final cacheAccountId = session?.user['id']?.toString();
    final maxAttempts = maxAttemptsOverride ?? (method == 'GET' ? 3 : 1);
    final effectiveTimeout = timeout ?? const Duration(seconds: 20);
    final etagEligible = method == 'GET' &&
        cacheResponse &&
        conditional &&
        path.startsWith('/v1/') &&
        !path.contains('/auth/');
    final storedEtag = etagEligible ? sharedEtagCache.get(path) : null;
    for (var attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      await _verifyCertPinIfConfigured();
      final uri = Uri.parse('$_requiredApiBaseUrl$path');
      final requestHeaders = <String, String>{'x-device-id': storage.ensureDeviceId(), ...?headers};
      if (auth && session != null) requestHeaders['authorization'] = 'Bearer ${session!.accessToken}';
      if (requestBody != null) requestHeaders['content-type'] = 'application/json';
      if (storedEtag != null) requestHeaders['if-none-match'] = storedEtag.etag;
      final encodedBody = requestBody == null ? null : jsonEncode(requestBody);
      late http.Response response;
      switch (method) {
        case 'GET': response = await _http.get(uri, headers: requestHeaders).timeout(effectiveTimeout);
        case 'POST': response = await _http.post(uri, headers: requestHeaders, body: encodedBody).timeout(effectiveTimeout);
        case 'PATCH': response = await _http.patch(uri, headers: requestHeaders, body: encodedBody).timeout(effectiveTimeout);
        case 'PUT': response = await _http.put(uri, headers: requestHeaders, body: encodedBody).timeout(effectiveTimeout);
        case 'DELETE': response = await _http.delete(uri, headers: requestHeaders, body: encodedBody).timeout(effectiveTimeout);
        default: response = await _http.get(uri, headers: requestHeaders).timeout(effectiveTimeout);
      }

      if (response.statusCode == 304 &&
          etagEligible &&
          cacheAccountId == session?.user['id']?.toString()) {
        final entry = sharedEtagCache.get(path);
        if (entry != null) {
          offline = false;
          _warmedUp = true;
          connectionState.value = ConnectionStateLabel.connected;
          PerfMonitor.instance.recordEtag304();
          return jsonDecode(entry.bodyJson);
        }
        // Stale ETag without a stored body: fetch unconditionally once.
        unawaited(sharedEtagCache.remove(path));
        return await _send(
          method,
          path,
          body: body,
          headers: headers,
          auth: auth,
          retry: retry,
          cacheResponse: cacheResponse,
          conditional: false,
          timeout: timeout,
          maxAttemptsOverride: maxAttemptsOverride,
        );
      }

      final text = response.body;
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
        _warmedUp = true;
        connectionState.value = ConnectionStateLabel.connected;
        if (cacheResponse &&
            method == 'GET' &&
            path.startsWith('/v1/') &&
            !path.contains('/auth/') &&
            cacheAccountId == session?.user['id']?.toString()) {
          unawaited(storage.cacheResponse(path, decoded));
          final etag = response.headers['etag'];
          if (conditional && etag != null && etag.isNotEmpty && text.isNotEmpty) {
            unawaited(sharedEtagCache.put(path, etag, text));
            PerfMonitor.instance.recordEtag200();
          }
        }
        if (method != 'GET') {
          _readCache.invalidateForMutation(method, path);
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
            cacheResponse: cacheResponse,
            timeout: timeout,
            maxAttemptsOverride: maxAttemptsOverride,
          );
        }
        session = null;
        clearReadCache();
        await storage.clearSession();
        await storage.clearDiscoveryData();
        pendingSync.value = storage.queue().length;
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
    } on http.ClientException catch (error) {
      if (attempt < maxAttempts - 1) {
        if (offline) connectionState.value = ConnectionStateLabel.connecting;
        await Future<void>.delayed(Duration(milliseconds: 600 << attempt));
        continue;
      }
      return _networkFailure(
        method,
        path,
        error.message,
        allowCache: cacheResponse,
      );
    } on TimeoutException {
      if (attempt < maxAttempts - 1) {
        if (offline) connectionState.value = ConnectionStateLabel.connecting;
        await Future<void>.delayed(Duration(milliseconds: 600 << attempt));
        continue;
      }
      return _networkFailure(
        method,
        path,
        'The request timed out. Check your connection and try again.',
        allowCache: cacheResponse,
      );
    }
    }
    throw ApiException('You are offline. The request failed.', 0);
  }

  dynamic _networkFailure(
    String method,
    String path,
    String message, {
    bool allowCache = true,
  }) {
    offline = true;
    connectionState.value = ConnectionStateLabel.disconnected;
    if (method == 'GET' && allowCache) {
      final cached = storage.readCachedResponse(path);
      if (cached != null) return cached;
    }
    throw ApiException('You are offline. $message', 0);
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
      await storage.bindAccount(session!.user['id']?.toString());
      await storage.saveSession(session!.toJson());
      await mergeGuestCart();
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
    clearReadCache();
    session = Session.fromJson(asMap(result));
    await storage.bindAccount(session!.user['id']?.toString());
    await storage.saveSession(session!.toJson());
    await mergeGuestCart();
    return session!;
  }

  Future<Map<String, dynamic>> createParcelRequest(
    Map<String, dynamic> body, {
    required String idempotencyKey,
  }) async {
    final result = await _send(
      'POST',
      '/v1/parcel-requests',
      body: body,
      headers: {'idempotency-key': idempotencyKey},
    );
    return asMap(result);
  }

  Future<Map<String, dynamic>> listParcelRequests({
    int limit = 20,
    int offset = 0,
  }) async {
    final result = await get(
      '/v1/parcel-requests?limit=$limit&offset=$offset',
    );
    return asMap(result);
  }

  Future<Map<String, dynamic>> cancelParcelRequest(String id) async {
    final result = await _send('PATCH', '/v1/parcel-requests/$id/cancel');
    return asMap(result);
  }

  Future<Map<String, dynamic>> getParcelRequest(String id) async {
    final result = await _send(
      'GET',
      '/v1/parcel-requests/$id',
      cacheResponse: false,
    );
    return asMap(result);
  }

  Future<Map<String, dynamic>> trackParcelRequest(String id) async {
    final result = await _send(
      'GET',
      '/v1/parcel-requests/$id/tracking',
      cacheResponse: false,
    );
    return asMap(result);
  }

  Future<List<Map<String, dynamic>>> listParcelDeliveryTypes() async {
    final result = await _send(
      'GET',
      '/v1/parcel-requests/delivery-types',
      cacheResponse: false,
    );
    return asList(asMap(result)['items']);
  }

  Future<void> signOut() async {
    _realtime?.stop();
    final current = session;
    session = null;
    clearReadCache();
    await storage.clearSession();
    await storage.clearQueued();
    await storage.clearDiscoveryData();
    await storage.clearAccountBinding();
    pendingSync.value = 0;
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
      // The local session is discarded even if the server token expired.
    }
  }

  void disposeRealtime() {
    _realtime?.dispose();
    _realtime = null;
  }

  void dispose() {
    _connectivity?.cancel();
    _readCache.dispose();
    _http.close();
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
  return '$whole.${parts[1]} $currency';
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

String formatClockTime(DateTime value) {
  final local = value.toLocal();
  final hour = local.hour.toString().padLeft(2, '0');
  final minute = local.minute.toString().padLeft(2, '0');
  return '$hour:$minute';
}

/// "Today 19:30", "Tomorrow 08:00" or "Sat 2 Nov, 19:30" for scheduled orders.
String formatSchedule(DateTime value) {
  final local = value.toLocal();
  final now = DateTime.now();
  final today = DateTime(now.year, now.month, now.day);
  final day = DateTime(local.year, local.month, local.day);
  final clock = formatClockTime(local);
  if (day == today) return 'Today $clock';
  if (day == today.add(const Duration(days: 1))) return 'Tomorrow $clock';
  const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  return '${names[local.weekday - 1]} ${local.day}/${local.month} $clock';
}

/// Human opening-hours state for a merchant payload: "Open · closes 22:00",
/// "Closed · opens 07:00" or "Unavailable in your area".
String merchantHoursLabel(Map<String, dynamic> merchant) {
  if (merchant['isDeliverable'] == false) return 'Unavailable';
  final today = asMap(merchant['todayHours']);
  final isOpen = merchant['isOpen'] == true;
  if (today.isEmpty) return isOpen ? 'Open now' : 'Closed';
  if (today['closed'] == true) return 'Closed today';
  final open = today['open']?.toString();
  final close = today['close']?.toString();
  if (isOpen) return close == null ? 'Open now' : 'Open · closes $close';
  return open == null ? 'Closed' : 'Closed · opens $open';
}

String shortDate(String? value) {
  if (value == null) return '—';
  final date = DateTime.tryParse(value)?.toLocal();
  if (date == null) return '—';
  return '${date.day}/${date.month}/${date.year} ${date.hour.toString().padLeft(2, '0')}:${date.minute.toString().padLeft(2, '0')}';
}

class AuthGate extends StatefulWidget {
  const AuthGate({
    super.key,
    required this.client,
    required this.storage,
    required this.push,
    required this.onLocaleChanged,
    required this.themeMode,
    required this.onThemeModeChanged,
  });

  final ApiClient client;
  final AppStorage storage;
  final PushService push;
  final ValueChanged<String> onLocaleChanged;
  final ThemeMode themeMode;
  final ValueChanged<ThemeMode> onThemeModeChanged;

  @override
  State<AuthGate> createState() => _AuthGateState();
}

class _AuthGateState extends State<AuthGate> {
  GlobalKey<NavigatorState> _launchNavigator = GlobalKey<NavigatorState>();

  void _signedIn() {
    setState(() {});
    unawaited(widget.push.registerForSession());
    unawaited(widget.client.flushQueue());
  }

  Future<void> _signedOut() async {
    await widget.push.unregister();
    await widget.client.signOut();
    if (mounted) {
      setState(() => _launchNavigator = GlobalKey<NavigatorState>());
    }
  }

  void _openLaunchRoute(String route) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      _launchNavigator.currentState?.pushReplacementNamed(route);
    });
  }

  @override
  Widget build(BuildContext context) {
    if (widget.client.session != null) {
      return CustomerHome(
        client: widget.client,
        onSignedOut: _signedOut,
        onLocaleChanged: widget.onLocaleChanged,
        themeMode: widget.themeMode,
        onThemeModeChanged: widget.onThemeModeChanged,
      );
    }
    return Navigator(
      key: _launchNavigator,
      initialRoute: '/launch',
      onGenerateRoute: (settings) {
        switch (settings.name) {
          case '/launch':
            return MaterialPageRoute<void>(
              builder: (_) => LaunchSplashScreen(
                storage: widget.storage,
                onReady: (firstLaunch) =>
                    _openLaunchRoute(firstLaunch ? '/onboarding' : '/login'),
              ),
            );
          case '/onboarding':
            return MaterialPageRoute<void>(
              builder: (_) => WelcomeScreen(
                storage: widget.storage,
                onComplete: () => _openLaunchRoute('/login'),
              ),
            );
          default:
            return MaterialPageRoute<void>(
              builder: (_) => LoginScreen(
                client: widget.client,
                onSignedIn: _signedIn,
              ),
            );
        }
      },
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
  String? challengePhone;
  bool busy = false;
  bool connecting = false;
  int resendSeconds = 0;
  Timer? resendTimer;
  String? error;

  @override
  void dispose() {
    phoneController.dispose();
    codeController.dispose();
    resendTimer?.cancel();
    super.dispose();
  }

  void _startResendCooldown() {
    resendTimer?.cancel();
    setState(() => resendSeconds = 30);
    resendTimer = Timer.periodic(const Duration(seconds: 1), (timer) {
      if (!mounted) {
        timer.cancel();
        return;
      }
      if (resendSeconds <= 1) {
        timer.cancel();
        setState(() => resendSeconds = 0);
      } else {
        setState(() => resendSeconds -= 1);
      }
    });
  }

  Future<void> sendCode() async {
    final phone = normalizePhoneE164(phoneController.text.trim());
    if (phone == null) {
      setState(() => error = 'Enter a valid phone number (e.g. +251911234567).');
      return;
    }
    setState(() {
      busy = true;
      connecting = true;
      error = null;
    });
    try {
      unawaited(widget.client.warmUp());
      final challenge = await widget.client.requestOtp(phone);
      if (!mounted) return;
      setState(() {
        challengeId = challenge['challengeId'] as String?;
        challengePhone = phone;
        connecting = false;
      });
      _startResendCooldown();
    } catch (cause) {
      if (mounted) {
        setState(() {
          error = cause.toString();
          connecting = false;
        });
      }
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
    final challenge = challengeId;
    if (challenge == null || challenge.isEmpty) {
      setState(() => error = 'Request a sign-in code first.');
      return;
    }
    final code = codeController.text.trim();
    if (!RegExp(r'^\d{6}$').hasMatch(code)) {
      setState(() => error = 'Enter the 6-digit sign-in code.');
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await widget.client.verifyOtp(
        challengePhone ?? phoneController.text.trim(),
        code,
        challenge,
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
            _brandMark(context, size: 54, hero: true),
            const SizedBox(height: 28),
            Text(
              l10n.signInTitle,
              style: theme.textTheme.displaySmall?.copyWith(
                fontWeight: FontWeight.w800,
                letterSpacing: -1.6,
                height: 1.02,
              ),
            ),
            const SizedBox(height: 14),
            Text(
              challengeId == null
                  ? l10n.signInSubtitle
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
                textInputAction: TextInputAction.done,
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
                textInputAction: TextInputAction.done,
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
                        challengePhone = null;
                        codeController.clear();
                        error = null;
                      }),
                child: Text(l10n.differentNumber),
              ),
              TextButton(
                onPressed: busy || resendSeconds > 0 ? null : sendCode,
                child: Text(
                  resendSeconds > 0
                      ? '${l10n.resendCode} ${resendSeconds}s'
                      : l10n.resendCode,
                ),
              ),
            ],
            const SizedBox(height: 40),
            Text(
              l10n.terms,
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
  const ErrorBanner({super.key, required this.message, this.onRetry});
  final String message;
  final VoidCallback? onRetry;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Container(
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: scheme.errorContainer,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: scheme.error.withValues(alpha: 0.35)),
      ),
      child: Row(
        children: [
          Expanded(
            child: Text(
              message,
              style: TextStyle(color: scheme.onErrorContainer, fontSize: 13),
            ),
          ),
          if (onRetry != null) ...[
            const SizedBox(width: 8),
            TextButton.icon(
              key: const ValueKey('error-banner-retry'),
              onPressed: onRetry,
              icon: const Icon(Icons.refresh_rounded, size: 18),
              label: const Text('Retry'),
            ),
          ],
        ],
      ),
    );
  }
}

class CustomerHome extends StatefulWidget {
  const CustomerHome({
    super.key,
    required this.client,
    required this.onSignedOut,
    required this.onLocaleChanged,
    required this.themeMode,
    required this.onThemeModeChanged,
  });

  final ApiClient client;
  final VoidCallback onSignedOut;
  final ValueChanged<String> onLocaleChanged;
  final ThemeMode themeMode;
  final ValueChanged<ThemeMode> onThemeModeChanged;

  @override
  State<CustomerHome> createState() => _CustomerHomeState();
}

class _CustomerHomeState extends State<CustomerHome> {
  int index = 0;
  late final PageController _pageController;
  final FloatingBarsController _barsController = FloatingBarsController();
  late final List<ScrollController> _tabScrollControllers = List.generate(
    5,
    (_) => ScrollController(),
  );
  final List<GlobalKey> _tabKeys = List.generate(5, (_) => GlobalKey());
  late final DiscoverySharedData _discoveryData = DiscoverySharedData.forClient(
    widget.client,
  );
  final GlobalKey<_SocialScreenState> _socialKey =
      GlobalKey<_SocialScreenState>();
  StreamSubscription<RealtimeEvent>? _realtimeSub;

  Timer? _realtimeStartTimer;

  @override
  void initState() {
    super.initState();
    _pageController = PageController(initialPage: 0);
    // Connect websockets after first frame so the handshake never competes with
    // initial render and feed requests.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _realtimeStartTimer = Timer(const Duration(milliseconds: 700), () {
        if (mounted) widget.client.realtime.start();
      });
    });
    _realtimeSub = widget.client.realtime.events.listen((event) {
      if (event.type != RealtimeEventType.socialEvent) return;
      final type = event.data['type']?.toString();
      if (type == 'profile.avatar.updated') {
        final userId = event.data['userId']?.toString();
        final myId =
            (widget.client.session?.user['id'] ??
                    widget.client.session?.user['userId'])
                ?.toString();
        if (userId != null && userId == myId) {
          final previous = resolveMediaUrl(
            widget.client.session?.user['avatarUrl']?.toString(),
          );
          if (previous != null) {
            unawaited(evictCachedAppImage(previous));
          }
          widget.client.session?.user['avatarUrl'] = event.data['avatarUrl'];
          if (mounted) setState(() {});
        }
      } else if (type == 'merchant.profile.updated') {
        unawaited(widget.client.storage.clearApiCache());
        unawaited(_discoveryData.refreshAll());
      }
    });
  }

  @override
  void dispose() {
    _realtimeStartTimer?.cancel();
    _realtimeSub?.cancel();
    widget.client.disposeRealtime();
    _discoveryData.dispose();
    _barsController.dispose();
    for (final controller in _tabScrollControllers) {
      controller.dispose();
    }
    _pageController.dispose();
    super.dispose();
  }

  Future<void> openCart() async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => CartScreen(client: widget.client),
      ),
    );
  }

  Future<void> openNotifications() async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => NotificationCenterScreen(client: widget.client),
      ),
    );
  }

  Future<void> openMyProfile() async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => MySocialProfileScreen(
          client: widget.client,
          onSettings: () {
            Navigator.of(context).pop();
            _onTabTapped(4);
          },
          onCompose: composeSocialPost,
        ),
      ),
    );
    if (mounted) setState(() {});
  }

  Future<void> composeSocialPost() async {
    final published = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      showDragHandle: false,
      backgroundColor: Colors.transparent,
      builder: (sheetContext) => FractionallySizedBox(
        heightFactor: .94,
        child: ClipRRect(
          borderRadius: const BorderRadius.vertical(top: Radius.circular(26)),
          child: SocialComposerPage(
            client: widget.client,
            communityId: _socialKey.currentState?.composeCommunityId,
          ),
        ),
      ),
    );
    if (published == true) await _socialKey.currentState?.refreshPosts();
  }

  void openHomeInbox() => _socialKey.currentState?.openInbox();

  void openPeopleSearch() => _socialKey.currentState?.openPeopleSearch();

  Future<void> _scanMenuQr() async {
    final raw = await Navigator.of(context).push<String>(
      MaterialPageRoute<String>(builder: (_) => const QrScanScreen()),
    );
    if (!mounted || raw == null) return;
    final code = parseMenuQrCode(raw);
    if (code == null) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('This QR code is not a merchant digital menu.'),
        ),
      );
      return;
    }
    try {
      final resolved = asMap(
        await widget.client.get('/v1/menu/qr/${Uri.encodeComponent(code)}'),
      );
      final merchantId = resolved['merchantId']?.toString() ?? '';
      final locationId = resolved['locationId']?.toString() ?? '';
      final fulfillmentMode = resolved['fulfillmentMode'] == 'table'
          ? 'table'
          : 'pickup';
      final tableLabel = resolved['tableLabel']?.toString();
      if (merchantId.isEmpty || locationId.isEmpty) {
        throw ApiException('This QR code is not linked to an active location.');
      }
      if (fulfillmentMode == 'table' &&
          (tableLabel == null || tableLabel.trim().isEmpty)) {
        throw ApiException(
          'This table menu needs to be refreshed by the merchant.',
        );
      }
      if (!mounted) return;
      await Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => MerchantScreen(
            client: widget.client,
            merchantId: merchantId,
            menuQrCode: code,
            qrPickupLocationId: locationId,
            qrPickupLocationName: resolved['locationName']?.toString(),
            qrFulfillmentMode: fulfillmentMode,
            qrTableLabel: tableLabel,
          ),
        ),
      );
    } catch (cause) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(cause.toString())));
    }
  }

  Future<void> signOut() async {
    widget.onSignedOut();
  }

  void _onTabTapped(int value) {
    _barsController.show();
    final reduceMotion = reduceMotionOf(context);
    if (value == index) {
      _scrollActiveTabToTop(reduceMotion: reduceMotion);
      return;
    }
    setState(() => index = value);
    if (reduceMotion) {
      _pageController.jumpToPage(value);
    } else {
      _pageController.animateToPage(
        value,
        duration: const Duration(milliseconds: 260),
        curve: Curves.fastOutSlowIn,
      );
    }
  }

  void _scrollActiveTabToTop({required bool reduceMotion}) {
    final duration = reduceMotion
        ? Duration.zero
        : const Duration(milliseconds: 280);
    final controller = _tabScrollControllers[index];
    if (controller.hasClients && controller.positions.length == 1) {
      _animatePositionToMin(controller.position, duration);
      return;
    }

    // Fallback for feeds that manage their own ScrollController (e.g. Parcel).
    final positions = <ScrollPosition>[];
    void visit(Element element) {
      final state = element is StatefulElement ? element.state : null;
      if (state is ScrollableState) {
        if (state.position.axis == Axis.vertical) {
          positions.add(state.position);
        }
        return;
      }
      element.visitChildElements(visit);
    }

    final root = _tabKeys[index].currentContext;
    if (root is Element) root.visitChildElements(visit);
    for (final position in positions) {
      _animatePositionToMin(position, duration);
    }
  }

  void _animatePositionToMin(ScrollPosition position, Duration duration) {
    final target = position.minScrollExtent;
    if ((position.pixels - target).abs() < 0.5) return;
    if (duration == Duration.zero) {
      position.jumpTo(target);
    } else {
      position.animateTo(target, duration: duration, curve: Curves.easeOutCubic);
    }
  }

  Widget _tabPage(int tabIndex, Widget child) {
    return _KeptAlivePage(
      key: _tabKeys[tabIndex],
      child: PrimaryScrollController(
        controller: _tabScrollControllers[tabIndex],
        child: NotificationListener<ScrollNotification>(
          onNotification: _barsController.handleScrollNotification,
          child: child,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final user = widget.client.session?.user ?? <String, dynamic>{};
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final titles = ['Home', l10n.discover, l10n.orders, 'Parcel', l10n.profile];
    final reduceMotion = reduceMotionOf(context);
    final motionDuration = reduceMotion
        ? Duration.zero
        : FloatingBarTokens.motion;
    return Scaffold(
      backgroundColor: theme.scaffoldBackgroundColor,
      extendBody: true,
      extendBodyBehindAppBar: true,
      appBar: PreferredSize(
        preferredSize: const Size.fromHeight(kToolbarHeight + 48),
        child: ValueListenableBuilder<ConnectionStateLabel>(
          valueListenable: widget.client.connectionState,
          builder: (context, connectionState, _) {
            final showBanner = connectionState != ConnectionStateLabel.connected;
            return ListenableBuilder(
              listenable: _barsController,
              builder: (context, _) {
                final visible = _barsController.visible;
                return IgnorePointer(
                  ignoring: !visible,
                  child: ExcludeSemantics(
                    excluding: !visible,
                    child: AnimatedSlide(
                      offset: Offset(0, visible ? 0 : -1),
                      duration: motionDuration,
                      curve: FloatingBarTokens.motionCurve,
                      child: FrostedGlass(
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            AppBar(
                              backgroundColor: Colors.transparent,
                              surfaceTintColor: Colors.transparent,
                              elevation: 0,
                              scrolledUnderElevation: 0,
                              shadowColor: Colors.transparent,
                              forceMaterialTransparency: true,
                              foregroundColor: scheme.onSurface,
                              iconTheme: IconThemeData(color: scheme.onSurface),
                              titleTextStyle: theme.textTheme.titleLarge
                                  ?.copyWith(color: scheme.onSurface),
                              leading: IconButton(
                                tooltip: 'My profile',
                                onPressed: openMyProfile,
                                icon: CircleAvatar(
                                  radius: 17,
                                  backgroundColor:
                                      scheme.primaryContainer,
                                  child: (() {
                                    final resolved = resolveMediaUrl(
                                      user['avatarUrl']?.toString(),
                                    );
                                    final fallback = Text(
                                      (user['displayName']
                                                      ?.toString()
                                                      .trim()
                                                      .isNotEmpty ==
                                                  true
                                              ? user['displayName']
                                                  .toString()
                                                  .trim()
                                                  .characters
                                                  .first
                                              : 'Y')
                                          .toUpperCase(),
                                      style: const TextStyle(
                                        fontSize: 13,
                                        fontWeight: FontWeight.w800,
                                      ),
                                    );
                                    if (resolved == null) return fallback;
                                    return ClipOval(
                                      child: CachedAppImage(
                                        url: resolved,
                                        width: 34,
                                        height: 34,
                                        memCacheWidth: 96,
                                        fit: BoxFit.cover,
                                        fallback: fallback,
                                        useBlurPlaceholder: false,
                                      ),
                                    );
                                  })(),
                                ),
                              ),
                              title: Text(titles[index]),
                              actions: [
                                if (index != 0)
                                  ValueListenableBuilder<int>(
                                    valueListenable: widget.client.pendingSync,
                                    builder: (context, pending, _) {
                                      if (pending == 0) return const SizedBox.shrink();
                                      return Center(
                                        child: Padding(
                                          padding: const EdgeInsets.symmetric(
                                            horizontal: 4,
                                          ),
                                          child: Tooltip(
                                            message: '${l10n.pendingSync}: $pending',
                                            child: Badge(
                                              label: Text('$pending'),
                                              child: const Icon(
                                                Icons.cloud_upload_outlined,
                                              ),
                                            ),
                                          ),
                                        ),
                                      );
                                    },
                                  ),
                                if (index == 0)
                                  IconButton(
                                    tooltip: 'Find people and businesses',
                                    onPressed: openPeopleSearch,
                                    icon: const Icon(Icons.search_rounded),
                                  ),
                                if (index == 0)
                                  IconButton(
                                    tooltip: 'Messages',
                                    onPressed: openHomeInbox,
                                    icon: ValueListenableBuilder<int>(
                                      valueListenable: widget
                                          .client.realtime.unreadMessages,
                                      builder: (context, unread, _) => AnimatedSwitcher(
                                        duration: const Duration(
                                          milliseconds: 180,
                                        ),
                                        transitionBuilder: (child, animation) => FadeTransition(
                                          opacity: animation,
                                          child: ScaleTransition(
                                            scale: Tween<double>(
                                              begin: .82,
                                              end: 1,
                                            ).animate(animation),
                                            child: child,
                                          ),
                                        ),
                                        child: Badge(
                                          key: ValueKey(unread),
                                          isLabelVisible: unread > 0,
                                          label: Text(
                                            unread > 99 ? '99+' : '$unread',
                                          ),
                                          child: const Icon(
                                            Icons.mark_unread_chat_alt_outlined,
                                          ),
                                        ),
                                      ),
                                    ),
                                  ),
                                IconButton(
                                  tooltip: 'Notifications',
                                  onPressed: openNotifications,
                                  icon: RealtimeNotificationBadge(
                                    valueListenable: widget
                                        .client
                                        .realtime
                                        .unreadNotificationsByCategory,
                                    child: const Icon(
                                      Icons.notifications_none_rounded,
                                    ),
                                  ),
                                ),
                                if (index != 0) ...[
                                  IconButton(
                                    tooltip: 'Scan pickup menu',
                                    onPressed: _scanMenuQr,
                                    icon: const Icon(
                                      Icons.qr_code_scanner_rounded,
                                    ),
                                  ),
                                  IconButton(
                                    tooltip: l10n.cart,
                                    onPressed: openCart,
                                    icon: const Icon(
                                      Icons.shopping_bag_outlined,
                                    ),
                                  ),
                                  IconButton(
                                    tooltip: l10n.signOut,
                                    onPressed: signOut,
                                    icon: const Icon(Icons.logout),
                                  ),
                                ],
                              ],
                            ),
                            if (showBanner)
                              ConnectionStatusBadge(client: widget.client),
                          ],
                        ),
                      ),
                    ),
                  ),
                );
              },
            );
          },
        ),
      ),
      body: FloatingBarsScope(
        controller: _barsController,
        child: PageView(
          controller: _pageController,
          onPageChanged: (value) {
            setState(() => index = value);
            _barsController.show();
          },
          children: [
            _tabPage(
              0,
              SocialScreen(
                key: _socialKey,
                client: widget.client,
                sharedData: _discoveryData,
              ),
            ),
            _tabPage(
              1,
              DiscoveryScreen(client: widget.client, sharedData: _discoveryData),
            ),
            _tabPage(2, OrdersScreen(client: widget.client)),
            _tabPage(3, ParcelScreen(client: widget.client)),
            _tabPage(
              4,
              AccountScreen(
                user: user,
                client: widget.client,
                onSignOut: signOut,
                onLocaleChanged: widget.onLocaleChanged,
                onOpenCart: openCart,
                themeMode: widget.themeMode,
                onThemeModeChanged: widget.onThemeModeChanged,
              ),
            ),
          ],
        ),
      ),
      floatingActionButton: index == 0
          ? ListenableBuilder(
              listenable: _barsController,
              builder: (context, _) {
                final visible = _barsController.visible;
                return IgnorePointer(
                  ignoring: !visible,
                  child: AnimatedOpacity(
                    opacity: visible ? 1 : 0,
                    duration: motionDuration,
                    child: AnimatedSlide(
                      offset: Offset(0, visible ? 0 : 1.5),
                      duration: motionDuration,
                      curve: FloatingBarTokens.motionCurve,
                      child: FloatingActionButton.extended(
                        onPressed: composeSocialPost,
                        icon: const Icon(Icons.add_rounded),
                        label: const Text('Create post'),
                      ),
                    ),
                  ),
                );
              },
            )
          : null,
      bottomNavigationBar: ValueListenableBuilder<int>(
        valueListenable: widget.client.realtime.unreadMessages,
        builder: (context, unreadMessages, _) =>
            ValueListenableBuilder<Map<String, int>>(
          valueListenable:
              widget.client.realtime.unreadNotificationsByCategory,
          builder: (context, notificationCounts, _) {
            final unreadHome =
                unreadMessages +
                    notificationCounts.entries
                        .where((entry) => entry.key != 'message')
                        .fold<int>(0, (sum, entry) => sum + entry.value);
            return ListenableBuilder(
              listenable: _barsController,
              builder: (context, _) {
                final visible = _barsController.visible;
                return IgnorePointer(
                  ignoring: !visible,
                  child: ExcludeSemantics(
                    excluding: !visible,
                    child: AnimatedSlide(
                      offset: Offset(0, visible ? 0 : 1),
                      duration: motionDuration,
                      curve: FloatingBarTokens.motionCurve,
                      child: FloatingBarDock(
                        horizontalPadding: 12,
                        bottomPadding: 12,
                        primary: FloatingNavigationBar(
                          semanticsLabel: 'Customer sections',
                          selectedIndex: index,
                          onSelected: _onTabTapped,
                          minItemWidth: 0,
                          items: [
                            FloatingBarItem(
                              icon: Icons.home_outlined,
                              selectedIcon: Icons.home_rounded,
                              label: 'Home',
                              badge: unreadHome > 0
                                  ? (unreadHome > 99 ? '99+' : '$unreadHome')
                                  : null,
                            ),
                            FloatingBarItem(
                              icon: Icons.explore_outlined,
                              selectedIcon: Icons.explore,
                              label: l10n.discover,
                            ),
                            FloatingBarItem(
                              icon: Icons.receipt_long_outlined,
                              selectedIcon: Icons.receipt_long,
                              label: l10n.orders,
                              badge: (notificationCounts['order'] ?? 0) > 0
                                  ? ((notificationCounts['order'] ?? 0) > 99
                                        ? '99+'
                                        : '${notificationCounts['order']}')
                                  : null,
                            ),
                            FloatingBarItem(
                              icon: Icons.local_shipping_outlined,
                              selectedIcon: Icons.local_shipping,
                              label: 'Parcel',
                            ),
                            FloatingBarItem(
                              icon: Icons.person_outline,
                              selectedIcon: Icons.person,
                              label: l10n.profile,
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                );
              },
            );
          },
        ),
      ),
    );
  }
}

class _KeptAlivePage extends StatefulWidget {
  const _KeptAlivePage({super.key, required this.child});
  final Widget child;

  @override
  State<_KeptAlivePage> createState() => _KeptAlivePageState();
}

class _KeptAlivePageState extends State<_KeptAlivePage>
    with AutomaticKeepAliveClientMixin<_KeptAlivePage> {
  @override
  bool get wantKeepAlive => true;

  @override
  Widget build(BuildContext context) {
    super.build(context);
    return widget.child;
  }
}

class ExploreScreen extends StatefulWidget {
  const ExploreScreen({super.key, required this.client});
  final ApiClient client;

  @override
  State<ExploreScreen> createState() => _ExploreScreenState();
}

class _ExploreScreenState extends State<ExploreScreen> {
  final searchController = TextEditingController();
  List<Map<String, dynamic>> merchants = [];
  List<Map<String, dynamic>> categories = [];
  Set<String> favorites = {};
  List<String> recentSearches = [];
  String currentLocation = 'Bole, Addis Ababa';

  String? selectedCategory;
  bool openNowOnly = false;
  bool favoritesOnly = false;
  bool loading = true;
  String? error;

  int promoIndex = 0;
  Timer? promoTimer;
  StreamSubscription<String>? _readCacheSub;

  String get _merchantsListPath {
    final query = <String>[];
    if (selectedCategory != null) query.add('category=$selectedCategory');
    final search = searchController.text.trim();
    if (search.isNotEmpty) {
      query.add('q=${Uri.encodeQueryComponent(search)}');
    }
    return query.isEmpty ? '/v1/merchants' : '/v1/merchants?${query.join('&')}';
  }

  final List<Map<String, dynamic>> promoBanners = [
    {
      'title': 'Express Delivery',
      'subtitle': 'Hot meals & essentials in 25 mins',
      'code': 'FAST25',
      'action': null,
    },
    {
      'title': '20% OFF First Order',
      'subtitle': 'Valid on all local merchants',
      'code': 'WELCOME20',
      'action': null,
    },
    {
      'title': 'Parcel & Courier',
      'subtitle': 'Send packages anywhere in Addis',
      'code': 'PARCEL',
      'action': 'parcel',
    },
  ];

  @override
  void initState() {
    super.initState();
    _loadStateAndData();
    promoTimer = Timer.periodic(const Duration(seconds: 4), (_) {
      if (mounted) {
        setState(() => promoIndex = (promoIndex + 1) % promoBanners.length);
      }
    });
  }

  @override
  void dispose() {
    _readCacheSub?.cancel();
    searchController.dispose();
    promoTimer?.cancel();
    super.dispose();
  }

  void _loadStateAndData() {
    favorites = widget.client.storage.favoriteMerchantIds.toSet();
    recentSearches = widget.client.storage.recentSearches;
    currentLocation = widget.client.storage.selectedLocation;
    _seedFromReadCache();
    _readCacheSub = widget.client.cacheUpdates.listen(_onReadCacheUpdated);
    _load();
  }

  void _seedFromReadCache() {
    final cats = widget.client.readCached('/v1/service-categories');
    if (cats is Map && asList(cats['items']).isNotEmpty) {
      categories = asList(cats['items']);
    }
    final list = widget.client.readCached(_merchantsListPath);
    if (list is Map && asList(list['items']).isNotEmpty) {
      merchants = asList(list['items']);
    }
    if (categories.isNotEmpty || merchants.isNotEmpty) {
      loading = false;
    }
  }

  void _onReadCacheUpdated(String path) {
    if (!mounted) return;
    if (path == '/v1/service-categories') {
      final value = widget.client.readCached(path);
      if (value is Map && asList(value['items']).isNotEmpty) {
        setState(() => categories = asList(value['items']));
      }
      return;
    }
    if (path == _merchantsListPath) {
      final value = widget.client.readCached(path);
      if (value is! Map) return;
      final items = asList(value['items']);
      if (items.isEmpty && merchants.isNotEmpty) return;
      setState(() {
        merchants = items;
        loading = false;
        error = null;
      });
    }
  }

  Future<void> _refreshExplore() async {
    widget.client.invalidateReadCache('/v1/service-categories');
    widget.client.invalidateReadCache('/v1/merchants');
    await _load();
  }

  Future<void> _load() async {
    setState(() {
      loading = merchants.isEmpty && categories.isEmpty;
      error = null;
    });
    try {
      final query = <String>[];
      if (selectedCategory != null) query.add('category=$selectedCategory');
      final search = searchController.text.trim();
      if (search.isNotEmpty) {
        query.add('q=${Uri.encodeQueryComponent(search)}');
        await widget.client.storage.addRecentSearch(search);
        recentSearches = widget.client.storage.recentSearches;
      }
      final suffix = query.isEmpty ? '' : '?${query.join('&')}';
      final results = await Future.wait([
        widget.client.get('/v1/service-categories'),
        widget.client.get('/v1/merchants$suffix'),
      ]);
      if (!mounted) return;
      var fetched = asList(asMap(results[1])['items']);

      if (favoritesOnly) {
        fetched = fetched
            .where((m) => favorites.contains(m['id']?.toString()))
            .toList();
      }
      if (openNowOnly) {
        fetched = fetched
            .where((m) => m['status'] == 'active' || m['isOpen'] == true)
            .toList();
      }

      setState(() {
        categories = asList(asMap(results[0])['items']);
        merchants = fetched;
      });
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  void _toggleFavorite(String merchantId) async {
    final added = await widget.client.storage.toggleFavoriteMerchant(
      merchantId,
    );
    setState(() {
      if (added) {
        favorites.add(merchantId);
      } else {
        favorites.remove(merchantId);
      }
    });
  }

  void _changeLocation() async {
    final l10n = AppLocalizations.of(context);
    final locations = [
      'Bole, Addis Ababa',
      'Kazanchis, Addis Ababa',
      'CMC, Addis Ababa',
      'Sarbet, Addis Ababa',
      'Old Airport, Addis Ababa',
      'Piassa, Addis Ababa',
      'Megenagna, Addis Ababa',
    ];
    final selected = await showModalBottomSheet<String>(
      context: context,
      shape: const RoundedRectangleBorder(
        borderRadius: BorderRadius.vertical(top: Radius.circular(20)),
      ),
      builder: (sheetContext) {
        return SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(20),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Select Delivery Location',
                  style: Theme.of(sheetContext).textTheme.titleLarge
                      ?.copyWith(fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 12),
                FilledButton.icon(
                  style: FilledButton.styleFrom(
                    minimumSize: const Size(double.infinity, 48),
                  ),
                  onPressed: () => Navigator.pop(sheetContext, '__open_map__'),
                  icon: const Icon(Icons.map_outlined),
                  label: Text(l10n.mapPickOnMap),
                ),
                const SizedBox(height: 10),
                ...locations.map(
                  (loc) => ListTile(
                    minTileHeight: 48,
                    leading: Icon(
                      Icons.location_on_outlined,
                      color: loc == currentLocation
                          ? const Color(0xFFE8613D)
                          : null,
                    ),
                    title: Text(
                      loc,
                      style: TextStyle(
                        fontWeight: loc == currentLocation
                            ? FontWeight.w800
                            : FontWeight.w500,
                      ),
                    ),
                    trailing: loc == currentLocation
                        ? const Icon(Icons.check, color: Color(0xFFE8613D))
                        : null,
                    onTap: () => Navigator.pop(sheetContext, loc),
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
    if (selected == '__open_map__' && mounted) {
      final picked = await Navigator.of(context).push<AddressLocation>(
        MaterialPageRoute<AddressLocation>(
          builder: (_) => AddressMapPickerScreen(
            client: widget.client,
            title: l10n.mapPinDeliveryTitle,
            confirmLabel: l10n.mapConfirmLocation,
          ),
        ),
      );
      if (picked != null && mounted) {
        await widget.client.storage.saveDeliveryLocation(
          picked.addressLine,
          picked.latitude,
          picked.longitude,
        );
        setState(() => currentLocation = picked.addressLine);
        _load();
      }
      return;
    }
    if (selected != null && selected != currentLocation) {
      await widget.client.storage.setSelectedLocation(selected);
      setState(() => currentLocation = selected);
      _load();
    }
  }

  void _resetFilters() {
    searchController.clear();
    setState(() {
      selectedCategory = null;
      openNowOnly = false;
      favoritesOnly = false;
    });
    _load();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final promo = promoBanners[promoIndex];

    return RefreshIndicator(
      onRefresh: _refreshExplore,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(20, 8, 20, 32),
        children: [
          // Location Selector Header
          InkWell(
            onTap: _changeLocation,
            borderRadius: BorderRadius.circular(12),
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              decoration: BoxDecoration(
                color: const Color(0xFFE2DDD0).withValues(alpha: 0.5),
                borderRadius: BorderRadius.circular(12),
              ),
              child: Row(
                children: [
                  const Icon(
                    Icons.location_on,
                    color: Color(0xFFE8613D),
                    size: 20,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          'DELIVER TO',
                          style: theme.textTheme.labelSmall?.copyWith(
                            fontSize: 10,
                            color: const Color(0xFF6B7468),
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        Text(
                          currentLocation,
                          style: theme.textTheme.bodyMedium?.copyWith(
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const Icon(
                    Icons.keyboard_arrow_down,
                    color: Color(0xFF6B7468),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 16),

          // Search & Header Banner
          InkWell(
            onTap: () {
              if (promo['action'] == 'parcel') {
                Navigator.of(context).push(
                  MaterialPageRoute(
                    builder: (_) => ParcelScreen(client: widget.client),
                  ),
                );
              }
            },
            borderRadius: BorderRadius.circular(24),
            child: Container(
              padding: const EdgeInsets.all(20),
              decoration: BoxDecoration(
                gradient: const LinearGradient(
                  begin: Alignment.topLeft,
                  end: Alignment.bottomRight,
                  colors: [Color(0xFF2D2620), Color(0xFF1A1612)],
                ),
                borderRadius: BorderRadius.circular(24),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        'DELIVERED AROUND ADDIS',
                        style: theme.textTheme.labelSmall?.copyWith(
                          color: const Color(0xFFF18A68),
                          letterSpacing: 1.6,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 8,
                          vertical: 3,
                        ),
                        decoration: BoxDecoration(
                          color: const Color(0xFFE8613D),
                          borderRadius: BorderRadius.circular(8),
                        ),
                        child: Text(
                          promo['action'] == 'parcel'
                              ? 'OPEN'
                              : (promo['code']?.toString() ?? ''),
                          style: const TextStyle(
                            color: Colors.white,
                            fontSize: 10,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Text(
                    promo['title']?.toString() ?? '',
                    style: theme.textTheme.headlineSmall?.copyWith(
                      color: const Color(0xFFEEF0E6),
                      fontWeight: FontWeight.w800,
                      letterSpacing: -0.8,
                    ),
                  ),
                  Text(
                    promo['subtitle']?.toString() ?? '',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: const Color(0xFFB0B7AC),
                    ),
                  ),
                  if (promo['action'] == 'parcel') ...[
                    const SizedBox(height: 8),
                    const Text(
                      'Tap to request a courier pickup',
                      style: TextStyle(
                        color: Color(0xFFE8613D),
                        fontSize: 12,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ],
                  const SizedBox(height: 16),
                  TextField(
                    controller: searchController,
                    textInputAction: TextInputAction.search,
                    onSubmitted: (_) => _load(),
                    decoration: InputDecoration(
                      hintText: 'Search meals, shops, products',
                      fillColor: const Color(0xFFFFFDF7),
                      prefixIcon: const Icon(Icons.search),
                      suffixIcon: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          if (searchController.text.isNotEmpty)
                            IconButton(
                              icon: const Icon(Icons.clear, size: 18),
                              onPressed: () {
                                searchController.clear();
                                _load();
                              },
                            ),
                          IconButton(
                            onPressed: _load,
                            icon: const Icon(Icons.arrow_forward),
                          ),
                        ],
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 16),

          // Recent Searches Chips
          if (recentSearches.isNotEmpty) ...[
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(
                  'Recent Searches',
                  style: theme.textTheme.labelMedium?.copyWith(
                    fontWeight: FontWeight.w800,
                    color: const Color(0xFF6B7468),
                  ),
                ),
                TextButton(
                  onPressed: () async {
                    await widget.client.storage.clearRecentSearches();
                    setState(() => recentSearches = []);
                  },
                  child: const Text('Clear', style: TextStyle(fontSize: 12)),
                ),
              ],
            ),
            SizedBox(
              height: 32,
              child: ListView(
                scrollDirection: Axis.horizontal,
                children: recentSearches
                    .map(
                      (term) => Padding(
                        padding: const EdgeInsets.only(right: 6),
                        child: ActionChip(
                          label: Text(
                            term,
                            style: const TextStyle(fontSize: 11),
                          ),
                          avatar: const Icon(Icons.history, size: 14),
                          onPressed: () {
                            searchController.text = term;
                            _load();
                          },
                        ),
                      ),
                    )
                    .toList(),
              ),
            ),
            const SizedBox(height: 16),
          ],

          // Quick Service Categories Tiles
          SizedBox(
            height: 80,
            child: ListView(
              scrollDirection: Axis.horizontal,
              children: [
                _buildServiceTile(
                  Icons.restaurant,
                  'Food',
                  const Color(0xFFE8613D),
                  () {
                    setState(() => selectedCategory = 'restaurants');
                    _load();
                  },
                ),
                _buildServiceTile(
                  Icons.shopping_basket,
                  'Grocery',
                  const Color(0xFF2F6B4F),
                  () {
                    setState(() => selectedCategory = 'groceries');
                    _load();
                  },
                ),
                _buildServiceTile(
                  Icons.medical_services,
                  'Pharmacy',
                  const Color(0xFF1E88E5),
                  () {
                    setState(() => selectedCategory = 'pharmacy');
                    _load();
                  },
                ),
                _buildServiceTile(
                  Icons.storefront,
                  'Retail',
                  const Color(0xFF8E24AA),
                  () {
                    setState(() => selectedCategory = 'retail');
                    _load();
                  },
                ),
                _buildServiceTile(
                  Icons.local_shipping,
                  'Parcel',
                  const Color(0xFFD81B60),
                  () {
                    ScaffoldMessenger.of(context).showSnackBar(
                      const SnackBar(
                        content: Text(
                          'Express Parcel Courier Booking active in Addis Ababa',
                        ),
                      ),
                    );
                  },
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),

          // Category & Filter Chips
          SizedBox(
            height: 38,
            child: ListView(
              scrollDirection: Axis.horizontal,
              children: [
                Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: ChoiceChip(
                    label: const Text('All'),
                    selected:
                        selectedCategory == null &&
                        !openNowOnly &&
                        !favoritesOnly,
                    onSelected: (_) => _resetFilters(),
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: FilterChip(
                    avatar: const Icon(
                      Icons.star,
                      size: 16,
                      color: Color(0xFFE8613D),
                    ),
                    label: const Text('Favorites'),
                    selected: favoritesOnly,
                    onSelected: (val) {
                      setState(() => favoritesOnly = val);
                      _load();
                    },
                  ),
                ),
                Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: FilterChip(
                    avatar: const Icon(Icons.schedule, size: 16),
                    label: const Text('Open Now'),
                    selected: openNowOnly,
                    onSelected: (val) {
                      setState(() => openNowOnly = val);
                      _load();
                    },
                  ),
                ),
                ...categories.map(
                  (category) => Padding(
                    padding: const EdgeInsets.only(right: 8),
                    child: ChoiceChip(
                      label: Text(category['displayName']?.toString() ?? ''),
                      selected: selectedCategory == category['slug'],
                      onSelected: (_) {
                        setState(
                          () => selectedCategory = category['slug'] as String?,
                        );
                        _load();
                      },
                    ),
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(height: 22),

          // Merchant List Header
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(
                error == null
                    ? 'Nearby Merchants (${merchants.length})'
                    : 'Something went wrong',
                style: theme.textTheme.titleLarge?.copyWith(
                  fontWeight: FontWeight.w800,
                ),
              ),
              if (loading)
                const SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(strokeWidth: 2),
                ),
            ],
          ),
          const SizedBox(height: 12),

          if (error != null) ...[
            ErrorBanner(message: error!),
            Padding(
              padding: const EdgeInsets.only(top: 2),
              child: OutlinedButton.icon(
                onPressed: _load,
                icon: const Icon(Icons.refresh_rounded),
                label: const Text('Retry'),
              ),
            ),
          ],

          // Skeleton Loader while loading
          if (loading && merchants.isEmpty) ...[
            const MerchantCardSkeleton(),
            const MerchantCardSkeleton(),
            const MerchantCardSkeleton(),
          ],

          // Empty state with retry action
          if (!loading && error == null && merchants.isEmpty)
            Card(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Column(
                  children: [
                    const Icon(
                      Icons.storefront_outlined,
                      size: 48,
                      color: Color(0xFF6B7468),
                    ),
                    const SizedBox(height: 12),
                    Text(
                      'No merchants found',
                      style: theme.textTheme.titleMedium?.copyWith(
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 6),
                    Text(
                      'No matching stores or products found for current filters.',
                      textAlign: TextAlign.center,
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: const Color(0xFF6B7468),
                      ),
                    ),
                    const SizedBox(height: 16),
                    FilledButton(
                      onPressed: _resetFilters,
                      child: const Text('Reset All Filters'),
                    ),
                  ],
                ),
              ),
            ),

          // Merchant Cards
          if (!loading || merchants.isNotEmpty)
            ...merchants.map((merchant) {
              final id = merchant['id']?.toString() ?? '';
              return Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: MerchantCard(
                  merchant: merchant,
                  isFavorite: favorites.contains(id),
                  onFavoriteToggle: () => _toggleFavorite(id),
                  onTap: () => Navigator.of(context).push(
                    MaterialPageRoute<void>(
                      builder: (_) =>
                          MerchantScreen(client: widget.client, merchantId: id),
                    ),
                  ),
                ),
              );
            }),
        ],
      ),
    );
  }

  Widget _buildServiceTile(
    IconData icon,
    String title,
    Color color,
    VoidCallback onTap,
  ) {
    return Container(
      width: 76,
      margin: const EdgeInsets.only(right: 10),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(16),
        child: Column(
          children: [
            Container(
              width: 52,
              height: 52,
              decoration: BoxDecoration(
                color: color.withValues(alpha: 0.12),
                borderRadius: BorderRadius.circular(16),
              ),
              child: Icon(icon, color: color, size: 26),
            ),
            const SizedBox(height: 6),
            Text(
              title,
              style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w700),
              maxLines: 1,
            ),
          ],
        ),
      ),
    );
  }
}

class MerchantCard extends StatelessWidget {
  const MerchantCard({
    super.key,
    required this.merchant,
    required this.onTap,
    required this.isFavorite,
    required this.onFavoriteToggle,
    this.onProfileTap,
    this.reasonLabel,
  });

  final Map<String, dynamic> merchant;
  final VoidCallback onTap;
  final bool isFavorite;
  final VoidCallback onFavoriteToggle;
  final VoidCallback? onProfileTap;
  final String? reasonLabel;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final categoryList = (merchant['serviceCategorySlugs'] as List? ?? const [])
        .map((value) => label(value.toString()))
        .take(2)
        .join(' · ');
    final isOpen = merchant['isOpen'] is bool
        ? merchant['isOpen'] as bool
        : merchant['acceptingOrders'] == true || merchant['status'] == 'open';
    final deliverable = merchant['isDeliverable'] != false;
    final ratingCount = (merchant['ratingCount'] as num?)?.toInt() ?? 0;
    final ratingValue = (merchant['rating'] as num?)?.toDouble();
    final rating = ratingCount > 0 && ratingValue != null
        ? ratingValue.toStringAsFixed(1)
        : 'New';
    final etaMin = merchant['etaMinMinutes'];
    final etaMax = merchant['etaMaxMinutes'];
    final estTime = etaMin != null && etaMax != null
        ? '$etaMin-$etaMax min'
        : merchant['estimatedDeliveryTime']?.toString() ?? '25-35 min';
    final isBooking = isBookingBusinessKind(
      merchant['businessKind']?.toString() ?? '',
    );
    final deliveryFeeMinor = merchant['deliveryFeeMinor'];
    final fee = deliveryFeeMinor is num
        ? money(deliveryFeeMinor, merchant['currency']?.toString() ?? 'ETB')
        : merchant['deliveryFee']?.toString() ?? 'Fee varies';
    final category = categoryList.isNotEmpty
        ? categoryList
        : merchant['categoryName']?.toString() ??
              merchant['businessKind']?.toString() ??
              'Local business';

    final statusColor = !deliverable
        ? const Color(0xFF6B7468)
        : isOpen
        ? const Color(0xFF2E7D32)
        : const Color(0xFFC62828);
    final statusBackground = !deliverable
        ? const Color(0xFFF0EEE8)
        : isOpen
        ? const Color(0xFFE8F5E9)
        : const Color(0xFFFFEBEE);

    return Material(
      color: theme.colorScheme.surface,
      elevation: 0,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(18),
        side: BorderSide(color: theme.colorScheme.outlineVariant),
      ),
      child: InkWell(
        borderRadius: BorderRadius.circular(18),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(10, 10, 10, 12),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Stack(
                clipBehavior: Clip.none,
                children: [
                  ClipRRect(
                    borderRadius: BorderRadius.circular(14),
                    child: SizedBox(
                      height: 134,
                      width: double.infinity,
                      child: Stack(
                        fit: StackFit.expand,
                        children: [
                          AppNetworkImage(
                            url: merchant['coverImageUrl']?.toString(),
                            fit: BoxFit.cover,
                            cacheWidth: 900,
                            fallback: Container(
                              decoration: const BoxDecoration(
                                gradient: LinearGradient(
                                  colors: [
                                    Color(0xFFF4D7BF),
                                    Color(0xFFECA88D),
                                  ],
                                  begin: Alignment.topLeft,
                                  end: Alignment.bottomRight,
                                ),
                              ),
                              child: const Center(
                                child: Icon(
                                  Icons.storefront_rounded,
                                  size: 42,
                                  color: Colors.white70,
                                ),
                              ),
                            ),
                          ),
                          const DecoratedBox(
                            decoration: BoxDecoration(
                              gradient: LinearGradient(
                                begin: Alignment.topCenter,
                                end: Alignment.bottomCenter,
                                colors: [Colors.transparent, Color(0xB3000000)],
                              ),
                            ),
                          ),
                          if (reasonLabel != null)
                            Positioned(
                              top: 9,
                              left: 9,
                              child: Container(
                                constraints: const BoxConstraints(
                                  maxWidth: 170,
                                ),
                                padding: const EdgeInsets.symmetric(
                                  horizontal: 9,
                                  vertical: 5,
                                ),
                                decoration: BoxDecoration(
                                  color: theme.colorScheme.surface.withValues(
                                    alpha: .94,
                                  ),
                                  borderRadius: BorderRadius.circular(999),
                                ),
                                child: Text(
                                  reasonLabel!,
                                  maxLines: 1,
                                  overflow: TextOverflow.ellipsis,
                                  style: theme.textTheme.labelSmall?.copyWith(
                                    fontWeight: FontWeight.w800,
                                  ),
                                ),
                              ),
                            ),
                          Positioned(
                            right: 9,
                            bottom: 9,
                            child: Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 9,
                                vertical: 5,
                              ),
                              decoration: BoxDecoration(
                                color: statusBackground,
                                borderRadius: BorderRadius.circular(999),
                              ),
                              child: Text(
                                !deliverable
                                    ? 'Unavailable'
                                    : isOpen
                                    ? 'Open now'
                                    : 'Closed',
                                style: theme.textTheme.labelSmall?.copyWith(
                                  color: statusColor,
                                  fontWeight: FontWeight.w800,
                                ),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  Positioned(
                    left: 12,
                    bottom: -20,
                    child: Material(
                      color: theme.colorScheme.surface,
                      borderRadius: BorderRadius.circular(18),
                      elevation: 2,
                      child: InkWell(
                        onTap: onProfileTap,
                        borderRadius: BorderRadius.circular(18),
                        child: Padding(
                          padding: const EdgeInsets.all(3),
                          child: ClipRRect(
                            borderRadius: BorderRadius.circular(15),
                            child: SizedBox(
                              width: 52,
                              height: 52,
                              child: AppNetworkImage(
                                url: merchant['logoUrl']?.toString(),
                                fit: BoxFit.cover,
                                cacheWidth: 200,
                                fallback: Container(
                                  color: const Color(0xFFF0EAD9),
                                  alignment: Alignment.center,
                                  child: Text(
                                    (merchant['displayName']?.toString() ?? 'S')
                                        .characters
                                        .first
                                        .toUpperCase(),
                                    style: const TextStyle(
                                      fontSize: 22,
                                      fontWeight: FontWeight.w800,
                                      color: Color(0xFFE8613D),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                  Positioned(
                    right: 4,
                    top: 4,
                    child: Material(
                      color: theme.colorScheme.surface.withValues(alpha: .94),
                      shape: const CircleBorder(),
                      child: Semantics(
                        button: true,
                        label: isFavorite
                            ? 'Remove from favorites'
                            : 'Add to favorites',
                        child: IconButton(
                          constraints: const BoxConstraints(
                            minWidth: 48,
                            minHeight: 48,
                          ),
                          tooltip: isFavorite
                              ? 'Remove from favorites'
                              : 'Add to favorites',
                          icon: Icon(
                            isFavorite
                                ? Icons.favorite_rounded
                                : Icons.favorite_border_rounded,
                            color: isFavorite
                                ? const Color(0xFFE8613D)
                                : theme.colorScheme.onSurfaceVariant,
                            size: 21,
                          ),
                          onPressed: onFavoriteToggle,
                        ),
                      ),
                    ),
                  ),
                ],
              ),
              const SizedBox(height: 24),
              Row(
                children: [
                  Expanded(
                    child: InkWell(
                      onTap: onProfileTap,
                      borderRadius: BorderRadius.circular(8),
                      child: Text(
                        merchant['displayName']?.toString() ?? 'Store',
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.titleMedium?.copyWith(
                          fontWeight: FontWeight.w800,
                          height: 1.15,
                        ),
                      ),
                    ),
                  ),
                  const Icon(
                    Icons.chevron_right_rounded,
                    size: 20,
                    color: Color(0xFFB7B3AB),
                  ),
                ],
              ),
              const SizedBox(height: 3),
              Text(
                category,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: theme.textTheme.bodySmall?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
              const SizedBox(height: 8),
              Wrap(
                spacing: 6,
                runSpacing: 4,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  _MetaPill(
                    label: rating,
                    icon: Icons.star_rounded,
                    foreground: const Color(0xFFB26500),
                    background: const Color(0xFFFFF4E0),
                  ),
                  if (isBooking)
                    _MetaPill(
                      label: 'Booking · Request a stay',
                      icon: Icons.calendar_month_rounded,
                      foreground: const Color(0xFF1F6A45),
                      background: const Color(0xFFE8F5E9),
                    )
                  else ...[
                    _MetaPill(label: estTime, icon: Icons.schedule_rounded),
                    _MetaPill(
                      label: fee,
                      icon: Icons.delivery_dining_rounded,
                      foreground: const Color(0xFFE8613D),
                      background: const Color(0xFFFBEAE7),
                    ),
                  ],
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _MetaPill extends StatelessWidget {
  const _MetaPill({
    required this.label,
    required this.icon,
    this.foreground = const Color(0xFF6B7468),
    this.background = const Color(0xFFF4F1E7),
  });

  final String label;
  final IconData icon;
  final Color foreground;
  final Color background;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 3),
      decoration: BoxDecoration(
        color: background,
        borderRadius: BorderRadius.circular(8),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 13, color: foreground),
          const SizedBox(width: 3),
          Text(
            label,
            style: TextStyle(
              fontSize: 10.5,
              height: 1.2,
              fontWeight: FontWeight.w700,
              color: foreground,
            ),
          ),
        ],
      ),
    );
  }
}

class _StoreCategoryChip {
  const _StoreCategoryChip(this.id, this.label, this.count, this.isChild);

  final String? id;
  final String label;
  final int count;
  final bool isChild;
}

class _CollapsingStoreHeroDelegate extends SliverPersistentHeaderDelegate {
  const _CollapsingStoreHeroDelegate({
    required this.maxExtent,
    required this.builder,
  }) : minExtent = 0.0;

  @override
  final double minExtent;
  @override
  final double maxExtent;
  final Widget Function(BuildContext context, double collapseProgress) builder;

  @override
  Widget build(BuildContext context, double shrinkOffset, bool overlapsContent) {
    final progress = maxExtent > minExtent
        ? (shrinkOffset / (maxExtent - minExtent)).clamp(0.0, 1.0)
        : 1.0;
    return ClipRect(
      child: OverflowBox(
        alignment: Alignment.topCenter,
        minHeight: 0,
        maxHeight: maxExtent,
        child: builder(context, progress),
      ),
    );
  }

  @override
  bool shouldRebuild(covariant _CollapsingStoreHeroDelegate oldDelegate) => true;
}

class _PinnedStoreBarDelegate extends SliverPersistentHeaderDelegate {
  const _PinnedStoreBarDelegate({
    required this.height,
    required this.child,
  });

  @override
  double get minExtent => height;
  @override
  double get maxExtent => height;

  final double height;
  final Widget child;

  @override
  Widget build(BuildContext context, double shrinkOffset, bool overlapsContent) =>
      child;

  @override
  bool shouldRebuild(covariant _PinnedStoreBarDelegate oldDelegate) =>
      oldDelegate.height != height || oldDelegate.child != child;
}

class MerchantScreen extends StatefulWidget {
  const MerchantScreen({
    super.key,
    required this.client,
    required this.merchantId,
    this.latitude,
    this.longitude,
    this.menuQrCode,
    this.qrPickupLocationId,
    this.qrPickupLocationName,
    this.qrFulfillmentMode = 'pickup',
    this.qrTableLabel,
    this.initialProductId,
  });

  final ApiClient client;
  final String merchantId;
  final double? latitude;
  final double? longitude;
  final String? menuQrCode;
  final String? qrPickupLocationId;
  final String? qrPickupLocationName;
  final String qrFulfillmentMode;
  final String? qrTableLabel;
  final String? initialProductId;

  @override
  State<MerchantScreen> createState() => _MerchantScreenState();
}

class _MerchantScreenState extends State<MerchantScreen>
    with SingleTickerProviderStateMixin {
  Map<String, dynamic>? merchant;
  Map<String, dynamic> _socialProfile = {};
  List<Map<String, dynamic>> _socialPosts = [];
  bool _socialPostsLoading = true;
  String? _socialPostsError;
  List<Map<String, dynamic>> products = [];
  List<Map<String, dynamic>> categories = [];
  int catalogTotal = 0;
  final TextEditingController _productSearchController =
      TextEditingController();
  String _productQuery = '';
  String? selectedCategoryId;
  bool loading = true;
  String? error;
  final Set<String> _addingProductIds = <String>{};
  int _cartItemCount = 0;
  int _cartSubtotalMinor = 0;
  String _cartCurrency = 'ETB';
  Set<String> favoriteProducts = <String>{};
  bool _initialProductOpened = false;
  late final TabController _storeTabs;
  late final _SocialFollowStore _followStore;
  StreamSubscription<String>? _readCacheSub;
  final Map<String, GlobalKey> _categorySectionKeys = {};
  final GlobalKey _productListStartKey = GlobalKey();
  String? _selectedPostType;

  bool get _isBookingBusiness => isBookingBusinessKind(
        merchant?['businessKind']?.toString(),
      );

  @override
  void initState() {
    super.initState();
    _storeTabs = TabController(length: 2, vsync: this)
      ..addListener(_onStoreTabChanged);
    _followStore = _SocialFollowStore.forClient(widget.client)
      ..addListener(_onFollowStoreChanged);
    _seedMerchantFromReadCache();
    _readCacheSub = widget.client.cacheUpdates.listen(_onReadCacheUpdated);
    _load();
    _loadFavoriteProducts();
    unawaited(_loadSocialProfile());
    unawaited(_refreshCartSummary());
  }

  String get _merchantLocationQuery =>
      widget.latitude != null && widget.longitude != null
      ? 'lat=${widget.latitude}&lng=${widget.longitude}'
      : '';

  String get _merchantDetailPath =>
      '/v1/merchants/${widget.merchantId}?$_merchantLocationQuery';

  String get _merchantProductsFirstPath =>
      '/v1/merchants/${widget.merchantId}/products?limit=50&$_merchantLocationQuery';

  void _applyCatalogPayload(dynamic rawCatalog, {bool mergeItems = false}) {
    final catalog = asMap(rawCatalog);
    final nextItems = asList(catalog['items']);
    final nextCats = asList(catalog['categories'])
        .where((category) => category['isActive'] != false)
        .toList();
    if (nextItems.isEmpty && products.isNotEmpty) return;
    products = mergeItems
        ? mergeFeedItemsInPlace(products, nextItems, maxItems: 500)
        : nextItems;
    catalogTotal = (catalog['total'] as num?)?.toInt() ?? products.length;
    if (nextCats.isNotEmpty || categories.isEmpty) {
      categories = nextCats;
    }
    if (selectedCategoryId != null &&
        !categories.any(
          (category) => category['id']?.toString() == selectedCategoryId,
        )) {
      selectedCategoryId = null;
    }
  }

  void _seedMerchantFromReadCache() {
    final detail = widget.client.readCached(_merchantDetailPath);
    if (detail is Map && detail.isNotEmpty) {
      merchant = Map<String, dynamic>.from(detail);
    }
    final catalog = widget.client.readCached(_merchantProductsFirstPath);
    if (catalog is Map) {
      _applyCatalogPayload(catalog);
    }
    final favs = widget.client.readCached('/v1/favorites/products');
    if (favs is Map) {
      favoriteProducts = <String>{
        for (final item in asList(favs['items']))
          if (item['id'] != null) item['id'].toString(),
      };
    }
    if (merchant != null || products.isNotEmpty) {
      loading = false;
    }
  }

  void _onReadCacheUpdated(String path) {
    if (!mounted) return;
    if (path == _merchantDetailPath) {
      final value = widget.client.readCached(path);
      if (value is Map && value.isNotEmpty) {
        setState(() {
          merchant = Map<String, dynamic>.from(value);
          error = null;
        });
      }
      return;
    }
    if (path == _merchantProductsFirstPath) {
      if (_addingProductIds.isNotEmpty) return;
      final value = widget.client.readCached(path);
      if (value is! Map) return;
      setState(() {
        _applyCatalogPayload(value, mergeItems: products.isNotEmpty);
        loading = false;
        error = null;
      });
      return;
    }
    if (path == '/v1/favorites/products') {
      final value = widget.client.readCached(path);
      if (value is! Map) return;
      setState(() {
        favoriteProducts = <String>{
          for (final item in asList(value['items']))
            if (item['id'] != null) item['id'].toString(),
        };
      });
    }
  }

  Future<void> _refreshMerchant() async {
    widget.client.invalidateReadCache('/v1/merchants/${widget.merchantId}');
    widget.client.invalidateReadCache('/v1/favorites/products');
    await Future.wait([_load(), _loadFavoriteProducts()]);
  }

  Future<void> _refreshMerchantSocialProfile() async {
    widget.client.invalidateReadCache(
      '/v1/social/merchants/${widget.merchantId}/profile',
    );
    await _loadSocialProfile();
  }

  void _onStoreTabChanged() {
    if (mounted) setState(() {});
  }

  void _onFollowStoreChanged() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    _readCacheSub?.cancel();
    _followStore.removeListener(_onFollowStoreChanged);
    _storeTabs
      ..removeListener(_onStoreTabChanged)
      ..dispose();
    _productSearchController.dispose();
    super.dispose();
  }

  Future<void> _loadSocialProfile() async {
    if (widget.client.session == null) {
      if (mounted) setState(() => _socialPostsLoading = false);
      return;
    }
    if (mounted) {
      setState(() {
        _socialPostsLoading = true;
        _socialPostsError = null;
      });
    }
    try {
      final result = asMap(
        await widget.client.get(
          '/v1/social/merchants/${widget.merchantId}/profile',
        ),
      );
      if (!mounted) return;
      _followStore.seed(result, type: 'merchant', id: widget.merchantId);
      setState(() {
        _socialProfile = _followStore.read(
          result,
          type: 'merchant',
          id: widget.merchantId,
        );
        _socialPosts = asList(result['posts']);
      });
    } catch (cause) {
      if (mounted) setState(() => _socialPostsError = cause.toString());
    } finally {
      if (mounted) setState(() => _socialPostsLoading = false);
    }
  }

  Future<void> _toggleMerchantFollow() async {
    try {
      await _followStore.toggle(
        _socialProfile.isEmpty
            ? {
                'id': widget.merchantId,
                'type': 'merchant',
                'name': merchant?['displayName'] ?? 'Store',
              }
            : _socialProfile,
        type: 'merchant',
        id: widget.merchantId,
      );
    } catch (cause) {
      if (!mounted) return;
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(cause.toString())));
    }
  }

  Future<void> _load() async {
    setState(() {
      loading = merchant == null && products.isEmpty;
      error = null;
    });
    try {
      final locationQuery = _merchantLocationQuery;
      final results = await Future.wait([
        widget.client.get(_merchantDetailPath),
        widget.client.get(_merchantProductsFirstPath),
      ]);
      final catalog = asMap(results[1]);
      final items = asList(catalog['items']).toList();
      final total = (catalog['total'] as num?)?.toInt() ?? items.length;
      while (items.length < total) {
        final page = asMap(
          await widget.client.get(
            '/v1/merchants/${widget.merchantId}/products?limit=50&offset=${items.length}&$locationQuery',
          ),
        );
        final pageItems = asList(page['items']);
        if (pageItems.isEmpty) break;
        items.addAll(pageItems);
      }
      if (!mounted) return;
      setState(() {
        merchant = asMap(results[0]);
        products = items;
        catalogTotal = total;
        categories = asList(catalog['categories'])
            .where((category) => category['isActive'] != false)
            .toList();
        if (selectedCategoryId != null &&
            !categories.any(
              (category) => category['id']?.toString() == selectedCategoryId,
            )) {
          selectedCategoryId = null;
        }
      });
      final initialProductId = widget.initialProductId;
      if (initialProductId != null && !_initialProductOpened) {
        final product = items.cast<Map<String, dynamic>?>().firstWhere(
          (item) => item?['id']?.toString() == initialProductId,
          orElse: () => null,
        );
        if (product != null) {
          _initialProductOpened = true;
          WidgetsBinding.instance.addPostFrameCallback((_) {
            if (mounted) unawaited(_add(product));
          });
        }
      }
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> _loadFavoriteProducts() async {
    try {
      final results = await widget.client.get('/v1/favorites/products');
      final items = asList(asMap(results)['items']);
      final ids = <String>{};
      for (final item in items) {
        final id = item['id']?.toString();
        if (id != null) ids.add(id);
      }
      if (mounted) setState(() => favoriteProducts = ids);
    } catch (_) {
      // Favorites are optional; ignore load failures and keep the default empty set.
    }
  }

  Future<void> _refreshCartSummary([Map<String, dynamic>? cart]) async {
    try {
      final result =
          cart ??
          asMap(
            await widget.client.get(
              '/v1/cart?merchantId=${Uri.encodeQueryComponent(widget.merchantId)}',
            ),
          );
      if (!mounted) return;
      setState(() {
        _cartItemCount = (result['itemCount'] as num?)?.toInt() ?? 0;
        _cartSubtotalMinor =
            (result['itemsSubtotalMinor'] as num?)?.toInt() ?? 0;
        _cartCurrency = result['currency']?.toString() ?? 'ETB';
      });
    } catch (_) {
      // Cart state is refreshed again after a successful add.
    }
  }

  Future<void> _toggleFavoriteProduct(String productId) async {
    final added = !favoriteProducts.contains(productId);
    setState(() {
      if (added) {
        favoriteProducts.add(productId);
      } else {
        favoriteProducts.remove(productId);
      }
    });
    if (widget.client.session == null) return;
    try {
      if (added) {
        await widget.client.post('/v1/favorites/products/$productId');
      } else {
        await widget.client.delete('/v1/favorites/products/$productId');
      }
    } catch (_) {
      if (!mounted) return;
      if (!mounted) return;
      setState(() {
        if (added) {
          favoriteProducts.remove(productId);
        } else {
          favoriteProducts.add(productId);
        }
      });
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not sync favorites. Try again.')),
      );
    }
  }

  Future<void> _add(Map<String, dynamic> product) async {
    final groups = asList(product['optionGroups']);
    final currency = product['currency']?.toString();
    final basePrice = (product['basePriceMinor'] as num?) ?? 0;
    final images = <String>[];
    for (final item in asList(product['images'])) {
      final url = asMap(item)['imageUrl']?.toString();
      if (url != null && url.isNotEmpty) images.add(url);
    }
    final primaryImage = product['imageUrl']?.toString();
    if (primaryImage != null &&
        primaryImage.isNotEmpty &&
        !images.contains(primaryImage)) {
      images.insert(0, primaryImage);
    }
    final available = product['quantityAvailable'] is num
        ? (product['quantityAvailable'] as num).toInt()
        : null;
    final maxQuantity = available == null ? 20 : available.clamp(1, 20);
    final selected = <String, Set<String>>{};
    var quantity = 1;
    for (final group in groups) {
      final groupId = group['id'].toString();
      selected[groupId] = asList(group['options'])
          .where(
            (option) =>
                option['isDefault'] == true && option['isAvailable'] != false,
          )
          .map((option) => option['id'].toString())
          .toSet();
    }
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (sheetContext) => StatefulBuilder(
        builder: (sheetContext, setSheetState) {
          double unitPrice = basePrice.toDouble();
          for (final group in groups) {
            final chosen = selected[group['id'].toString()] ?? <String>{};
            for (final option in asList(group['options'])) {
              if (chosen.contains(option['id'].toString())) {
                unitPrice +=
                    (option['priceDeltaMinor'] as num?)?.toDouble() ?? 0;
              }
            }
          }
          final missing = groups.where((group) {
            final chosen = selected[group['id'].toString()]?.length ?? 0;
            final configuredMinimum = (group['minSelections'] as num?)?.toInt() ?? 0;
            final minimum = (group['isRequired'] == true ? configuredMinimum.clamp(1, 20) : configuredMinimum.clamp(0, 20));
            return chosen < minimum;
          }).toList();
          final multipleUnits = currency != null
              ? money((unitPrice * quantity).round(), currency)
              : '—';
          return Padding(
            padding: EdgeInsets.fromLTRB(
              20,
              4,
              20,
              20 + MediaQuery.of(sheetContext).viewInsets.bottom,
            ),
            child: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (images.isNotEmpty)
                    ClipRRect(
                      borderRadius: BorderRadius.circular(16),
                      child: SizedBox(
                        height: 190,
                        child: PageView.builder(
                          itemCount: images.length,
                          itemBuilder: (context, index) => AppNetworkImage(
                            url: images[index],
                            fit: BoxFit.cover,
                            fallback: const ColoredBox(
                              color: Color(0xFFF0EAD9),
                              child: Icon(Icons.local_mall_rounded, size: 44),
                            ),
                          ),
                        ),
                      ),
                    )
                  else
                    Container(
                      height: 160,
                      width: double.infinity,
                      decoration: BoxDecoration(
                        color: const Color(0xFFF0EAD9),
                        borderRadius: BorderRadius.circular(16),
                      ),
                      child: const Icon(
                        Icons.local_mall_rounded,
                        color: Color(0xFFE8613D),
                        size: 44,
                      ),
                    ),
                  if (images.length > 1)
                    Padding(
                      padding: const EdgeInsets.only(top: 6),
                      child: Text(
                        'Swipe to view all ${images.length} photos',
                        style: Theme.of(sheetContext).textTheme.bodySmall,
                      ),
                    ),
                  const SizedBox(height: 14),
                  Text(
                    product['displayName']?.toString() ?? 'Item',
                    style: Theme.of(sheetContext).textTheme.titleLarge
                        ?.copyWith(fontWeight: FontWeight.w800),
                  ),
                  if (product['description'] != null) ...[
                    const SizedBox(height: 4),
                    Text(
                      product['description'].toString(),
                      style: const TextStyle(
                        color: Color(0xFF6B7468),
                        fontSize: 13,
                      ),
                    ),
                  ],
                  const SizedBox(height: 8),
                  Text(
                    money(basePrice, currency),
                    style: const TextStyle(
                      color: Color(0xFFE8613D),
                      fontWeight: FontWeight.w800,
                      fontSize: 17,
                    ),
                  ),
                  const SizedBox(height: 14),
                  for (final group in groups) ...[
                    Text(
                      '${group['displayName']}${group['isRequired'] == true ? ' · required' : ''}${group['selectionType'] == 'multi' ? ' · choose ${(group['minSelections'] as num?)?.toInt() ?? 0}–${(group['maxSelections'] as num?)?.toInt() ?? 1}' : ''}',
                      style: const TextStyle(
                        fontWeight: FontWeight.w700,
                        fontSize: 13,
                      ),
                    ),
                    if ((group['description']?.toString() ?? '').isNotEmpty) ...[
                      const SizedBox(height: 3),
                      Text(group['description'].toString(), style: const TextStyle(fontSize: 12, color: Color(0xFF6B7468))),
                    ],
                    const SizedBox(height: 6),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: asList(group['options']).map((option) {
                        final groupId = group['id'].toString();
                        final optionId = option['id'].toString();
                        final chosen =
                            selected[groupId]?.contains(optionId) ?? false;
                        final disabled = option['isAvailable'] == false;
                        final delta =
                            (option['priceDeltaMinor'] as num?)?.toInt() ?? 0;
                        final paidExtra = option['isPaidExtra'] == true || (option['isPaidExtra'] == null && delta > 0);
                        final label = paidExtra && delta > 0
                            ? '${option['displayName']} +${money(delta, currency)}'
                            : '${option['displayName']} · included';
                        final optionDescription = option['description']?.toString() ?? '';
                        if (group['selectionType'] == 'multi') {
                          return Tooltip(
                            message: optionDescription,
                            child: FilterChip(
                              label: Text(label, style: const TextStyle(fontSize: 12)),
                              selected: chosen,
                              onSelected: disabled || (!chosen && (selected[groupId]?.length ?? 0) >= ((group['maxSelections'] as num?)?.toInt() ?? 1))
                                  ? null
                                  : (value) {
                                    setSheetState(() {
                                      final set = selected.putIfAbsent(
                                        groupId,
                                        () => <String>{},
                                      );
                                      final max =
                                          (group['maxSelections'] as num?)
                                              ?.toInt() ??
                                          1;
                                      if (value) {
                                        if (set.length >= max) return;
                                        set.add(optionId);
                                      } else {
                                        set.remove(optionId);
                                      }
                                    });
                                  },
                            ),
                          );
                        }
                        return Tooltip(
                          message: optionDescription,
                          child: ChoiceChip(
                            label: Text(label, style: const TextStyle(fontSize: 12)),
                            selected: chosen,
                            onSelected: disabled
                                ? null
                                : (_) => setSheetState(() => selected[groupId] = {optionId}),
                          ),
                        );
                      }).toList(),
                    ),
                    const SizedBox(height: 12),
                  ],
                  Row(
                    children: [
                      const Text(
                        'Quantity',
                        style: TextStyle(fontWeight: FontWeight.w700),
                      ),
                      const Spacer(),
                      IconButton.filledTonal(
                        onPressed: quantity <= 1
                            ? null
                            : () => setSheetState(() => quantity--),
                        icon: const Icon(Icons.remove, size: 18),
                      ),
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 12),
                        child: Text(
                          '$quantity',
                          style: const TextStyle(fontWeight: FontWeight.w800),
                        ),
                      ),
                      IconButton.filledTonal(
                        onPressed: quantity >= maxQuantity
                            ? null
                            : () => setSheetState(() => quantity++),
                        icon: const Icon(Icons.add, size: 18),
                      ),
                    ],
                  ),
                  if (available != null && available <= 5)
                    Padding(
                      padding: const EdgeInsets.only(top: 4),
                      child: Text(
                        available <= 0
                            ? 'Out of stock'
                            : 'Only $available left',
                        style: TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w700,
                          color: available <= 0
                              ? const Color(0xFFC62828)
                              : const Color(0xFFB26A00),
                        ),
                      ),
                    ),
                  if (missing.isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: Text(
                        'Choose ${missing.map((group) => group['displayName']).join(', ')} to continue.',
                        style: const TextStyle(
                          fontSize: 12,
                          color: Color(0xFFC62828),
                        ),
                      ),
                    ),
                  const SizedBox(height: 16),
                  SizedBox(
                    width: double.infinity,
                    child: FilledButton.icon(
                      onPressed: missing.isNotEmpty || available == 0
                          ? null
                          : () async {
                              if (_isBookingBusiness) {
                                Navigator.of(sheetContext).pop();
                                await _openBookingSheet();
                                return;
                              }
                              final productId = product['id']?.toString();
                              if (productId == null ||
                                  _addingProductIds.contains(productId)) {
                                return;
                              }
                              setState(() => _addingProductIds.add(productId));
                              Navigator.of(sheetContext).pop();
                              try {
                                final cart = asMap(
                                  await widget.client.post('/v1/cart/items', {
                                    'productId': product['id'],
                                    'quantity': quantity,
                                    'optionIds': selected.values
                                        .expand((value) => value)
                                        .toList(),
                                  }),
                                );
                                if (!mounted) return;
                                await _refreshCartSummary(cart);
                                if (!mounted) return;
                                HapticFeedback.lightImpact();
                                showCartAddedMotion(
                                  context,
                                  product['displayName']?.toString() ?? 'Item',
                                );
                              } catch (cause) {
                                if (!mounted) return;
                                ScaffoldMessenger.of(context).showSnackBar(
                                  SnackBar(content: Text(cause.toString())),
                                );
                              } finally {
                                if (mounted) {
                                  setState(
                                    () => _addingProductIds.remove(productId),
                                  );
                                }
                              }
                            },
                      icon: Icon(_isBookingBusiness ? Icons.calendar_month_rounded : Icons.shopping_bag_outlined),
                      label: Text(_isBookingBusiness ? 'Book this stay' : 'Add · $multipleUnits'),
                    ),
                  ),
                ],
              ),
            ),
          );
        },
      ),
    );
  }

  Widget _availabilityCard(ThemeData theme) {
    final data = merchant ?? const <String, dynamic>{};
    final isOpen = data['isOpen'] == true;
    final deliverable = data['isDeliverable'] != false;
    final weekly = asList(data['weeklyHours']);
    final distance = data['distanceKm'];
    final fee = data['deliveryFeeMinor'] is num
        ? money(data['deliveryFeeMinor'] as num, 'ETB')
        : '—';
    final minOrder = data['minOrderMinor'] is num
        ? money(data['minOrderMinor'] as num, 'ETB')
        : '—';
    final nextOpen = DateTime.tryParse(data['nextOpenAt']?.toString() ?? '');
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 8),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 8,
                    vertical: 3,
                  ),
                  decoration: BoxDecoration(
                    color: !deliverable
                        ? const Color(0xFFEFEAE0)
                        : isOpen
                        ? const Color(0xFFE8F5E9)
                        : const Color(0xFFFFEBEE),
                    borderRadius: BorderRadius.circular(8),
                  ),
                  child: Text(
                    !deliverable
                        ? 'NOT DELIVERABLE'
                        : isOpen
                        ? 'OPEN NOW'
                        : 'CLOSED',
                    style: TextStyle(
                      fontSize: 10,
                      fontWeight: FontWeight.w800,
                      color: !deliverable
                          ? const Color(0xFF6B7468)
                          : isOpen
                          ? const Color(0xFF2E7D32)
                          : const Color(0xFFC62828),
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    merchantHoursLabel(data),
                    style: theme.textTheme.bodySmall?.copyWith(
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
              ],
            ),
            if (!deliverable) ...[
              const SizedBox(height: 8),
              Text(
                data['deliveryUnavailableReason']?.toString() ?? 'Your delivery location is outside this merchant\'s service area.',
                style: theme.textTheme.bodySmall?.copyWith(
                  color: const Color(0xFFC62828),
                ),
              ),
            ],
            if (!isOpen && nextOpen != null) ...[
              const SizedBox(height: 6),
              Text(
                'Opens ${formatClockTime(nextOpen)}',
                style: theme.textTheme.bodySmall,
              ),
            ],
            const SizedBox(height: 10),
            Wrap(
              spacing: 16,
              runSpacing: 6,
              children: [
                _availabilityStat(
                  Icons.delivery_dining_rounded,
                  'Delivery',
                  '${data['etaMinMinutes'] ?? '—'}–${data['etaMaxMinutes'] ?? '—'} min',
                ),
                _availabilityStat(
                  Icons.near_me_outlined,
                  'Distance',
                  distance is num ? '${distance.toStringAsFixed(1)} km' : '—',
                ),
                _availabilityStat(Icons.payments_outlined, 'Fee', fee),
                _availabilityStat(
                  Icons.shopping_basket_outlined,
                  'Min order',
                  minOrder,
                ),
              ],
            ),
            if (weekly.isNotEmpty)
              ExpansionTile(
                tilePadding: EdgeInsets.zero,
                childrenPadding: const EdgeInsets.only(bottom: 8),
                title: const Text(
                  'Opening hours',
                  style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13),
                ),
                children: [
                  for (final day in weekly)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 4),
                      child: Row(
                        children: [
                          Expanded(
                            child: Text(
                              day['label']?.toString() ?? '',
                              style: theme.textTheme.bodySmall,
                            ),
                          ),
                          Text(
                            day['closed'] == true
                                ? 'Closed'
                                : day['open'] == null || day['close'] == null
                                ? 'Open all day'
                                : '${day['open']} – ${day['close']}',
                            style: theme.textTheme.bodySmall?.copyWith(
                              fontWeight: FontWeight.w600,
                            ),
                          ),
                        ],
                      ),
                    ),
                ],
              ),
          ],
        ),
      ),
    );
  }

  Widget _availabilityStat(IconData icon, String label, String value) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Icon(icon, size: 15, color: const Color(0xFF6B7468)),
        const SizedBox(width: 4),
        Text(
          '$label: ',
          style: const TextStyle(fontSize: 11, color: Color(0xFF6B7468)),
        ),
        Text(
          value,
          style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w700),
        ),
      ],
    );
  }

  Widget _storefrontInfoCard(ThemeData theme) {
    final data = merchant ?? const <String, dynamic>{};
    final fulfillment = asMap(data['fulfillment']);
    final policy = asMap(data['policy']);
    final pickupLocations = asList(data['pickupLocations']);
    if (fulfillment.isEmpty && policy.isEmpty) return const SizedBox.shrink();
    final supportsPickup = fulfillment['supportsPickup'] == true;
    final allowsScheduling = fulfillment['allowsScheduling'] == true;
    final lead = (fulfillment['minScheduleLeadMinutes'] as num?)?.toInt() ?? 60;
    final days = (fulfillment['maxScheduleDays'] as num?)?.toInt() ?? 0;
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 10),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'How this store works',
              style: TextStyle(fontWeight: FontWeight.w800, fontSize: 13),
            ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                _serviceChip(
                  Icons.storefront_outlined,
                  supportsPickup ? 'Collection available' : 'Delivery only',
                ),
                _serviceChip(
                  Icons.schedule,
                  allowsScheduling && days > 0
                      ? 'Schedule up to $days day${days == 1 ? '' : 's'} · $lead min lead'
                      : 'No scheduled orders',
                ),
              ],
            ),
            if (supportsPickup &&
                fulfillment['pickupInstructions'] != null) ...[
              const SizedBox(height: 10),
              Text(
                fulfillment['pickupInstructions'].toString(),
                style: theme.textTheme.bodySmall?.copyWith(
                  color: const Color(0xFF6B7468),
                ),
              ),
            ],
            if (pickupLocations.isNotEmpty && supportsPickup) ...[
              const SizedBox(height: 6),
              for (final location in pickupLocations)
                Padding(
                  padding: const EdgeInsets.only(top: 4),
                  child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Icon(
                        Icons.place_outlined,
                        size: 14,
                        color: Color(0xFF6B7468),
                      ),
                      const SizedBox(width: 6),
                      Expanded(
                        child: Text(
                          '${location['name']}${location['addressLine'] == null ? '' : ' · ${location['addressLine']}'}',
                          style: theme.textTheme.bodySmall,
                        ),
                      ),
                    ],
                  ),
                ),
            ],
            const SizedBox(height: 6),
            ExpansionTile(
              tilePadding: EdgeInsets.zero,
              childrenPadding: const EdgeInsets.only(bottom: 6),
              title: const Text(
                'Policies',
                style: TextStyle(fontWeight: FontWeight.w700, fontSize: 13),
              ),
              children: [
                if (policy['cancellationPolicy'] != null)
                  _policyRow(
                    'Cancellation',
                    policy['cancellationPolicy'].toString(),
                  ),
                if (policy['refundPolicy'] != null)
                  _policyRow('Refunds', policy['refundPolicy'].toString()),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Widget _serviceChip(IconData icon, String label) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: const Color(0xFFF4F0E8),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 13, color: const Color(0xFF6B7468)),
          const SizedBox(width: 5),
          Text(
            label,
            style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w700),
          ),
        ],
      ),
    );
  }

  Widget _policyRow(String label, String value) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            label,
            style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 12),
          ),
          Text(
            value,
            style: const TextStyle(fontSize: 12, color: Color(0xFF6B7468)),
          ),
        ],
      ),
    );
  }

  Future<void> _openCart() async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => CartScreen(
          client: widget.client,
          qrMenuCode: widget.menuQrCode,
          qrMerchantId: widget.menuQrCode == null ? null : widget.merchantId,
          qrPickupLocationId: widget.qrPickupLocationId,
          qrPickupLocationName: widget.qrPickupLocationName,
          qrFulfillmentMode: widget.qrFulfillmentMode,
          qrTableLabel: widget.qrTableLabel,
        ),
      ),
    );
    if (mounted) await _refreshCartSummary();
  }

  Future<void> _openBookingSheet() async {
    if (widget.client.session == null) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Sign in to make a booking.')));
      return;
    }
    final checkIn = ValueNotifier<DateTime>(DateTime.now().add(const Duration(days: 1)));
    final checkOut = ValueNotifier<DateTime?>(DateTime.now().add(const Duration(days: 2)));
    final guests = ValueNotifier<int>(1);
    final notes = TextEditingController();
    final roomType = TextEditingController();
    final formKey = GlobalKey<FormState>();
    var saving = false;
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (sheetContext) => StatefulBuilder(builder: (sheetContext, setSheetState) {
        Future<void> pickDate({required bool isOut}) async {
          final initial = isOut ? (checkOut.value ?? checkIn.value.add(const Duration(days: 1))) : checkIn.value;
          final picked = await showDatePicker(
            context: sheetContext,
            initialDate: initial,
            firstDate: DateTime.now(),
            lastDate: DateTime.now().add(const Duration(days: 365)),
          );
          if (picked == null) return;
          if (isOut) {
            checkOut.value = picked;
          } else {
            checkIn.value = picked;
            if (checkOut.value != null && !checkOut.value!.isAfter(picked)) {
              checkOut.value = picked.add(const Duration(days: 1));
            }
          }
          setSheetState(() {});
        }
        return Padding(
          padding: EdgeInsets.fromLTRB(16, 16, 16, 16 + MediaQuery.viewInsetsOf(sheetContext).bottom),
          child: Form(
            key: formKey,
            child: SingleChildScrollView(
              child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('Book your stay', style: Theme.of(sheetContext).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
                const SizedBox(height: 6),
                Text('This business uses booking (not delivery).', style: Theme.of(sheetContext).textTheme.bodyMedium),
                const SizedBox(height: 14),
                ListTile(contentPadding: EdgeInsets.zero, title: const Text('Check-in'), subtitle: Text('${checkIn.value.year}-${checkIn.value.month.toString().padLeft(2,'0')}-${checkIn.value.day.toString().padLeft(2,'0')}'), trailing: const Icon(Icons.calendar_today_rounded), onTap: () => pickDate(isOut: false)),
                ListTile(contentPadding: EdgeInsets.zero, title: const Text('Check-out'), subtitle: Text(checkOut.value == null ? 'Select date' : '${checkOut.value!.year}-${checkOut.value!.month.toString().padLeft(2,'0')}-${checkOut.value!.day.toString().padLeft(2,'0')}'), trailing: const Icon(Icons.calendar_today_rounded), onTap: () => pickDate(isOut: true)),
                Row(children: [const Expanded(child: Text('Guests')), IconButton(onPressed: guests.value > 1 ? () { guests.value--; setSheetState(() {}); } : null, icon: const Icon(Icons.remove_circle_outline)), Text('${guests.value}'), IconButton(onPressed: guests.value < 50 ? () { guests.value++; setSheetState(() {}); } : null, icon: const Icon(Icons.add_circle_outline))]),
                const SizedBox(height: 8),
                TextFormField(controller: roomType, decoration: const InputDecoration(labelText: 'Room type (optional)')),
                const SizedBox(height: 10),
                TextFormField(controller: notes, decoration: const InputDecoration(labelText: 'Special requests (optional)'), maxLines: 3),
                const SizedBox(height: 16),
                SizedBox(width: double.infinity, child: FilledButton(
                  onPressed: saving ? null : () async {
                    if (checkOut.value != null && !checkOut.value!.isAfter(checkIn.value)) {
                      ScaffoldMessenger.of(sheetContext).showSnackBar(const SnackBar(content: Text('Check-out must be after check-in.')));
                      return;
                    }
                    setSheetState(() => saving = true);
                    try {
                      await widget.client.post('/v1/bookings', {
                        'merchantId': widget.merchantId,
                        'checkInDate': '${checkIn.value.year}-${checkIn.value.month.toString().padLeft(2,'0')}-${checkIn.value.day.toString().padLeft(2,'0')}',
                        if (checkOut.value != null) 'checkOutDate': '${checkOut.value!.year}-${checkOut.value!.month.toString().padLeft(2,'0')}-${checkOut.value!.day.toString().padLeft(2,'0')}',
                        'guestCount': guests.value,
                        if (roomType.text.trim().isNotEmpty) 'roomType': roomType.text.trim(),
                        if (notes.text.trim().isNotEmpty) 'specialRequests': notes.text.trim(),
                      });
                      if (!mounted) return;
                      if (sheetContext.mounted) Navigator.of(sheetContext).pop();
                      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Booking request sent. The business will confirm it.')));
                    } catch (e) {
                      if (!mounted) return;
                      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
                    } finally {
                      if (sheetContext.mounted) setSheetState(() => saving = false);
                    }
                  },
                  child: Text(saving ? 'Sending...' : 'Request booking'),
                )),
              ]),
            ),
          ),
        );
      }),
    );
  }

  bool _matchesProductQuery(Map<String, dynamic> product) {
    final query = _productQuery.trim().toLowerCase();
    if (query.isEmpty) return true;
    final haystack =
        '${product['displayName'] ?? ''} ${product['description'] ?? ''} ${product['sku'] ?? ''}'
            .toLowerCase();
    return haystack.contains(query);
  }

  List<Map<String, dynamic>> get _filteredProducts {
    return products.where(_matchesProductQuery).toList();
  }

  List<Map<String, dynamic>> get _visibleSelectedProducts {
    final selectedId = selectedCategoryId;
    if (selectedId == null) return _filteredProducts;
    final subtree = _categorySubtreeIds(selectedId);
    return _filteredProducts
        .where((product) => subtree.contains(product['categoryId']?.toString()))
        .toList();
  }

  List<Map<String, dynamic>> get _selectedCategoryPath {
    final path = <Map<String, dynamic>>[];
    var currentId = selectedCategoryId;
    final seen = <String>{};
    while (currentId != null && seen.add(currentId)) {
      final category = categories.cast<Map<String, dynamic>?>().firstWhere(
        (entry) => entry?['id']?.toString() == currentId,
        orElse: () => null,
      );
      if (category == null) break;
      path.add(category);
      currentId = category['parentId']?.toString();
    }
    return path.reversed.toList();
  }

  void _selectCategory(String? categoryId) {
    setState(() => selectedCategoryId = categoryId);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final target = categoryId == null
          ? _productListStartKey.currentContext
          : _categorySectionKeys.putIfAbsent(categoryId, GlobalKey.new)
                .currentContext;
      if (target != null) {
        unawaited(
          Scrollable.ensureVisible(
            target,
            duration: const Duration(milliseconds: 360),
            curve: Curves.easeInOutCubic,
            alignment: .08,
          ),
        );
      }
    });
  }

  List<Map<String, dynamic>> _categoryChildren(String? parentId) =>
      categories
          .where((category) => category['parentId']?.toString() == parentId)
          .toList()
        ..sort(
          (a, b) => ((a['sortOrder'] as num?)?.toInt() ?? 0).compareTo(
            (b['sortOrder'] as num?)?.toInt() ?? 0,
          ),
        );

  Set<String> _categorySubtreeIds(String rootId) {
    final byParent = <String?, List<Map<String, dynamic>>>{};
    for (final category in categories) {
      byParent
          .putIfAbsent(category['parentId']?.toString(), () => [])
          .add(category);
    }
    final found = <String>{};
    final pending = <String>[rootId];
    while (pending.isNotEmpty) {
      final current = pending.removeLast();
      if (!found.add(current)) continue;
      for (final child in byParent[current] ?? const <Map<String, dynamic>>[]) {
        final id = child['id']?.toString();
        if (id != null && id.isNotEmpty && !found.contains(id)) pending.add(id);
      }
    }
    return found;
  }

  int _categoryProductCount(String categoryId) {
    final ids = _categorySubtreeIds(categoryId);
    return products
        .where((product) => ids.contains(product['categoryId']?.toString()))
        .length;
  }

  Widget _productsHeader(ThemeData theme) {
    final count = _visibleSelectedProducts.length;
    return Column(
      key: _productListStartKey,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                'Products & services',
                style: AppTextStyles.sectionTitle(context).copyWith(
                  fontSize: theme.textTheme.titleLarge?.fontSize ?? 20,
                ),
              ),
            ),
            if (products.isNotEmpty)
              Container(
                padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
                decoration: BoxDecoration(
                  color: AppColors.surfaceLow(context),
                  borderRadius: BorderRadius.circular(999),
                ),
                child: Text(
                  '$count',
                  style: AppTextStyles.metadata(context).copyWith(
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ),
          ],
        ),
        const SizedBox(height: AppSpace.x2),
        TextField(
          controller: _productSearchController,
          onChanged: (value) => setState(() => _productQuery = value),
          textInputAction: TextInputAction.search,
          decoration: InputDecoration(
            hintText: 'Search products and services',
            prefixIcon: const Icon(Icons.search_rounded, size: 20),
            suffixIcon: _productQuery.isEmpty
                ? null
                : IconButton(
                    icon: const Icon(Icons.close_rounded, size: 18),
                    onPressed: () {
                      _productSearchController.clear();
                      setState(() => _productQuery = '');
                    },
                  ),
            isDense: true,
            filled: true,
            fillColor: AppColors.surfaceLow(context),
            contentPadding: const EdgeInsets.symmetric(
              horizontal: AppSpace.x3,
              vertical: 12,
            ),
            border: OutlineInputBorder(
              borderRadius: BorderRadius.circular(AppRadius.control),
              borderSide: BorderSide.none,
            ),
          ),
        ),
      ],
    );
  }

  List<Map<String, dynamic>> get _visibleRootCategories =>
      _categoryChildren(null)
          .where((category) =>
              _categoryProductCount(category['id']?.toString() ?? '') > 0)
          .toList();

  List<Map<String, dynamic>> _visibleChildrenOf(String? parentId) =>
      _categoryChildren(parentId)
          .where((category) =>
              _categoryProductCount(category['id']?.toString() ?? '') > 0)
          .toList();

  List<_StoreCategoryChip> _flatCategoryChips() {
    final chips = <_StoreCategoryChip>[
      _StoreCategoryChip(null, 'All', catalogTotal, false),
    ];
    final expandedRootIds = <String>{
      for (final entry in _selectedCategoryPath)
        entry['id']?.toString() ?? '',
    };
    for (final root in _visibleRootCategories) {
      final rootId = root['id']?.toString() ?? '';
      chips.add(
        _StoreCategoryChip(
          rootId,
          root['displayName']?.toString() ?? 'Category',
          _categoryProductCount(rootId),
          false,
        ),
      );
      if (expandedRootIds.contains(rootId)) {
        for (final child in _visibleChildrenOf(rootId)) {
          final childId = child['id']?.toString() ?? '';
          chips.add(
            _StoreCategoryChip(
              childId,
              child['displayName']?.toString() ?? 'Category',
              _categoryProductCount(childId),
              true,
            ),
          );
        }
      }
    }
    return chips;
  }

  Widget _categoryChip(
    ThemeData theme,
    String label,
    String? categoryId,
    int count, {
    bool isChild = false,
  }) {
    final scheme = theme.colorScheme;
    final isSelected = selectedCategoryId == categoryId;
    return InkWell(
      borderRadius: BorderRadius.circular(999),
      onTap: () => _selectCategory(categoryId),
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 160),
        padding: EdgeInsets.symmetric(
          horizontal: isChild ? AppSpace.x3 : 14,
          vertical: 7,
        ),
        decoration: BoxDecoration(
          color: isSelected
              ? scheme.primary.withValues(alpha: theme.brightness == Brightness.dark ? 0.28 : 0.14)
              : scheme.surface.withValues(alpha: theme.brightness == Brightness.dark ? 0.34 : 0.42),
          borderRadius: BorderRadius.circular(999),
          border: Border.all(
            color: isSelected
                ? scheme.primary
                : scheme.outlineVariant.withValues(alpha: 0.65),
          ),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (isChild) ...[
              Icon(
                Icons.subdirectory_arrow_right_rounded,
                size: 13,
                color: isSelected ? scheme.primary : AppColors.muted(context),
              ),
              const SizedBox(width: 2),
            ],
            Text(
              count > 0 ? '$label  $count' : label,
              style: TextStyle(
                fontSize: 12,
                fontWeight: FontWeight.w700,
                color: isSelected
                    ? scheme.primary
                    : scheme.onSurface.withValues(alpha: 0.9),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _categoryBreadcrumbs(ThemeData theme) {
    final path = _selectedCategoryPath;
    if (path.isEmpty) return const SizedBox.shrink();
    return SizedBox(
      height: 32,
      child: ListView.separated(
        padding: const EdgeInsets.symmetric(horizontal: AppSpace.x3),
        scrollDirection: Axis.horizontal,
        itemCount: path.length,
        separatorBuilder: (_, _) => Icon(
          Icons.chevron_right,
          size: 16,
          color: AppColors.muted(context),
        ),
        itemBuilder: (context, index) {
          final category = path[index];
          final id = category['id']?.toString();
          final last = index == path.length - 1;
          return TextButton(
            onPressed: id == null || last ? null : () => _selectCategory(id),
            style: TextButton.styleFrom(
              foregroundColor: last ? AppColors.primary(context) : AppColors.muted(context),
              textStyle: TextStyle(
                fontWeight: last ? FontWeight.w800 : FontWeight.w600,
                fontSize: 12,
              ),
              padding: const EdgeInsets.symmetric(horizontal: 6),
              minimumSize: Size.zero,
              tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            ),
            child: Text(category['displayName']?.toString() ?? 'Category'),
          );
        },
      ),
    );
  }

  Widget _storeTabBar(ThemeData theme) {
    final scheme = theme.colorScheme;
    final isPosts = _storeTabs.index == 1;
    final postTypes = _availablePostTypes;
    return FrostedGlass(
      sigma: 16,
      opacity: theme.brightness == Brightness.dark ? 0.82 : 0.86,
      child: Row(
        children: [
          Expanded(
            child: TabBar(
              controller: _storeTabs,
              labelPadding: const EdgeInsets.symmetric(horizontal: AppSpace.x2),
              indicatorSize: TabBarIndicatorSize.label,
              labelStyle: const TextStyle(fontSize: 13, fontWeight: FontWeight.w800),
              unselectedLabelStyle: const TextStyle(fontSize: 13, fontWeight: FontWeight.w600),
              tabs: const [
                Tab(
                  height: 46,
                  icon: Icon(Icons.storefront_outlined, size: 18),
                  text: 'Shop',
                ),
                Tab(
                  height: 46,
                  icon: Icon(Icons.dynamic_feed_outlined, size: 18),
                  text: 'Posts',
                ),
              ],
            ),
          ),
          if (isPosts && postTypes.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(right: AppSpace.x2),
              child: IconButton(
                tooltip: 'Filter posts',
                visualDensity: VisualDensity.compact,
                style: IconButton.styleFrom(
                  backgroundColor: _selectedPostType == null
                      ? scheme.surfaceContainerLow.withValues(alpha: 0.7)
                      : scheme.primary.withValues(alpha: 0.18),
                  foregroundColor: _selectedPostType == null
                      ? scheme.onSurfaceVariant
                      : scheme.primary,
                  side: BorderSide(
                    color: _selectedPostType == null
                        ? scheme.outlineVariant.withValues(alpha: 0.6)
                        : scheme.primary,
                  ),
                ),
                icon: const Icon(Icons.filter_list_rounded, size: 19),
                onPressed: _openPostTypeSheet,
              ),
            ),
        ],
      ),
    );
  }

  Widget _storeCategoryStrip(ThemeData theme) {
    final chips = _flatCategoryChips();
    if (chips.isEmpty) return const SizedBox.shrink();
    return FrostedGlass(
      sigma: 14,
      opacity: theme.brightness == Brightness.dark ? 0.62 : 0.68,
      child: ListView.separated(
        padding: const EdgeInsets.symmetric(
          horizontal: AppSpace.x3,
          vertical: 5,
        ),
        scrollDirection: Axis.horizontal,
        itemCount: chips.length,
        separatorBuilder: (_, _) => const SizedBox(width: AppSpace.x2),
        itemBuilder: (context, index) {
          final entry = chips[index];
          return _categoryChip(
            theme,
            entry.label,
            entry.id,
            entry.count,
            isChild: entry.isChild,
          );
        },
      ),
    );
  }

  List<String> get _availablePostTypes {
    final types = <String>[];
    void addType(Object? raw) {
      if (raw is Map) {
        raw = raw['displayName'] ?? raw['label'] ?? raw['name'] ?? raw['type'];
      }
      final label = raw?.toString().trim();
      if (label != null && label.isNotEmpty && !types.contains(label)) {
        types.add(label);
      }
    }

    for (final raw in asList(_socialProfile['postTypes'])) {
      addType(raw);
    }
    for (final raw in asList(merchant?['postTypes'])) {
      addType(raw);
    }
    for (final post in _socialPosts) {
      addType(post['postType'] ?? post['type'] ?? post['kind']);
    }
    return types;
  }

  List<Map<String, dynamic>> get _filteredSocialPosts {
    final type = _selectedPostType;
    if (type == null) return _socialPosts;
    return _socialPosts.where((post) {
      final raw = post['postType'] ?? post['type'] ?? post['kind'];
      final label = raw is Map
          ? (raw['displayName'] ?? raw['label'] ?? raw['name'])?.toString()
          : raw?.toString();
      return label == type;
    }).toList();
  }

  Future<void> _openPostTypeSheet() async {
    final types = _availablePostTypes;
    if (types.isEmpty) return;
    final picked = await showModalBottomSheet<String?>(
      context: context,
      showDragHandle: true,
      builder: (sheetContext) {
        final scheme = Theme.of(sheetContext).colorScheme;
        return SafeArea(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(AppSpace.x4, 0, AppSpace.x4, AppSpace.x2),
                child: Text(
                  'Filter posts',
                  style: AppTextStyles.sectionTitle(sheetContext),
                ),
              ),
              ListTile(
                leading: const Icon(Icons.dynamic_feed_outlined),
                title: const Text('All posts'),
                trailing: _selectedPostType == null
                    ? Icon(Icons.check_rounded, color: scheme.primary)
                    : null,
                onTap: () => Navigator.of(sheetContext).pop(null),
              ),
              for (final type in types)
                ListTile(
                  leading: const Icon(Icons.label_outline_rounded),
                  title: Text(type),
                  trailing: _selectedPostType == type
                      ? Icon(Icons.check_rounded, color: scheme.primary)
                      : null,
                  onTap: () => Navigator.of(sheetContext).pop(type),
                ),
              const SizedBox(height: AppSpace.x2),
            ],
          ),
        );
      },
    );
    if (mounted) setState(() => _selectedPostType = picked);
  }

  bool _isServiceProduct(Map<String, dynamic> product) {
    if (_isBookingBusiness) return true;
    final type = (product['type'] ?? product['productType'] ?? product['kind'])
        ?.toString()
        .toLowerCase();
    if (type == 'service' || type == 'booking' || type == 'room') return true;
    final attrs = asMap(product['attributes']);
    if (attrs['isService'] == true ||
        attrs['service'] == true ||
        attrs['durationMinutes'] != null ||
        attrs['duration'] != null ||
        attrs['serviceDurationMinutes'] != null) {
      return true;
    }
    if (product['durationMinutes'] != null || product['duration'] != null) {
      return true;
    }
    final category = categories.cast<Map<String, dynamic>?>().firstWhere(
          (entry) =>
              entry?['id']?.toString() == product['categoryId']?.toString(),
          orElse: () => null,
        );
    final slug = (category?['slug']?.toString() ?? '').toLowerCase();
    final name = (category?['displayName']?.toString() ?? '').toLowerCase();
    return slug.contains('service') ||
        slug.contains('booking') ||
        name.contains('service');
  }

  String? _serviceDurationLabel(Map<String, dynamic> product) {
    final attrs = asMap(product['attributes']);
    final raw = product['durationMinutes'] ??
        product['duration'] ??
        attrs['durationMinutes'] ??
        attrs['duration'] ??
        attrs['serviceDurationMinutes'];
    if (raw == null) return null;
    final minutes = raw is num ? raw.toInt() : int.tryParse(raw.toString());
    if (minutes == null || minutes <= 0) {
      final text = raw.toString().trim();
      return text.isEmpty ? null : text;
    }
    if (minutes < 60) return '$minutes min';
    final hours = minutes ~/ 60;
    final rest = minutes % 60;
    return rest == 0 ? '$hours hr' : '$hours hr $rest min';
  }

  List<Widget> _catalogSections(ThemeData theme) {
    final filtered = _visibleSelectedProducts;
    if (filtered.isEmpty) {
      final selected = categories.cast<Map<String, dynamic>?>().firstWhere(
            (entry) =>
                entry?['id']?.toString() == selectedCategoryId,
            orElse: () => null,
          );
      final categoryName = selected?['displayName']?.toString();
      return [
        EmptyState(
          icon: Icons.restaurant_menu,
          title: categoryName == null
              ? 'No products found'
              : 'Nothing in $categoryName yet',
          message: _productQuery.trim().isEmpty
              ? 'Try another category to see more products and services.'
              : 'Try another category or search term.',
        ),
      ];
    }
    final widgets = <Widget>[];
    final categorizedIds = categories
        .map((category) => category['id']?.toString())
        .whereType<String>()
        .toSet();
    void appendCategory(Map<String, dynamic> category, int depth) {
      final id = category['id']?.toString();
      if (id == null || id.isEmpty) return;
      final descendants = _categorySubtreeIds(id);
      final items = filtered
          .where((product) => product['categoryId']?.toString() == id)
          .toList();
      final visibleCount = filtered
          .where((product) => descendants.contains(product['categoryId']?.toString()))
          .length;
      if (visibleCount == 0) return;
      widgets.add(
        KeyedSubtree(
          key: _categorySectionKeys.putIfAbsent(id, GlobalKey.new),
          child: _productCategoryHeader(
            theme,
            category['displayName']?.toString() ?? 'Category',
            visibleCount,
            depth: depth,
          ),
        ),
      );
      if (items.isNotEmpty) widgets.add(_catalogTiles(items, theme));
      for (final child in _categoryChildren(id)) {
        appendCategory(child, depth + 1);
      }
    }

    final selected = selectedCategoryId == null
        ? _categoryChildren(null)
        : categories.where((category) => category['id']?.toString() == selectedCategoryId);
    for (final category in selected) {
      appendCategory(category, selectedCategoryId == null ? 0 : _selectedCategoryPath.length - 1);
    }
    final uncategorised = (selectedCategoryId == null ? filtered : const <Map<String, dynamic>>[])
        .where((product) {
          final id = product['categoryId']?.toString();
          return id == null || !categorizedIds.contains(id);
        })
        .toList();
    if (uncategorised.isNotEmpty) {
      widgets.add(
        _productCategoryHeader(theme, 'Other items', uncategorised.length),
      );
      widgets.add(_catalogTiles(uncategorised, theme));
    }
    return widgets;
  }

  Widget _catalogTiles(List<Map<String, dynamic>> items, ThemeData theme) {
    return LayoutBuilder(
      builder: (context, constraints) {
        const spacing = AppSpace.x3;
        final cardWidth = (constraints.maxWidth - spacing) / 2;
        return Wrap(
          spacing: spacing,
          runSpacing: spacing,
          children: items.map((product) {
            final service = _isServiceProduct(product);
            return SizedBox(
              width: service ? constraints.maxWidth : cardWidth,
              child: service
                  ? _serviceCard(product, theme)
                  : _productGridCard(product, theme),
            );
          }).toList(),
        );
      },
    );
  }

  Widget _catalogImage(Map<String, dynamic> product, {double? width, double? height}) {
    final fallback = Container(
      width: width,
      height: height,
      color: AppColors.surfaceLow(context),
      alignment: Alignment.center,
      child: Icon(
        _isServiceProduct(product)
            ? Icons.spa_outlined
            : Icons.local_mall_rounded,
        size: 34,
        color: AppColors.primary(context),
      ),
    );
    final url = product['imageUrl']?.toString();
    if (url == null || url.isEmpty) return fallback;
    return AppNetworkImage(
      url: url,
      fit: BoxFit.cover,
      cacheWidth: 480,
      fallback: fallback,
    );
  }

  Widget _catalogFavoriteButton(Map<String, dynamic> product) {
    final id = product['id']?.toString() ?? '';
    final favorite = favoriteProducts.contains(id);
    return IconButton.filledTonal(
      tooltip: favorite ? 'Remove from favorites' : 'Add to favorites',
      visualDensity: VisualDensity.compact,
      constraints: const BoxConstraints(minWidth: 34, minHeight: 34),
      style: IconButton.styleFrom(
        backgroundColor: Theme.of(context)
            .colorScheme
            .surface
            .withValues(alpha: 0.82),
        foregroundColor: favorite
            ? AppColors.primary(context)
            : AppColors.muted(context),
      ),
      icon: Icon(
        favorite ? Icons.favorite_rounded : Icons.favorite_border_rounded,
        size: 18,
      ),
      onPressed: () => _toggleFavoriteProduct(id),
    );
  }

  Widget _catalogActionButton(
    Map<String, dynamic> product,
    ThemeData theme, {
    bool compact = false,
  }) {
    final id = product['id']?.toString();
    final adding = _addingProductIds.contains(id);
    final unavailable = product['isAvailable'] == false ||
        product['stockState'] == 'out_of_stock';
    final enabled = !adding &&
        !unavailable &&
        product['isAvailable'] == true &&
        merchant?['isDeliverable'] != false &&
        merchant?['isOpen'] != false;
    final booking = _isBookingBusiness;
    return FilledButton.tonal(
      onPressed: enabled ? () => _add(product) : null,
      style: FilledButton.styleFrom(
        minimumSize: Size(compact ? 40 : 44, compact ? 36 : 40),
        padding: EdgeInsets.symmetric(horizontal: compact ? 10 : 12),
      ),
      child: adding
          ? const SizedBox(
              width: 16,
              height: 16,
              child: CircularProgressIndicator(strokeWidth: 2),
            )
          : Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  booking
                      ? Icons.calendar_month_rounded
                      : Icons.add_rounded,
                  size: 17,
                ),
                if (!compact) ...[
                  const SizedBox(width: 4),
                  Text(booking ? 'Book' : 'Add'),
                ],
              ],
            ),
    );
  }

  Widget _stockHint(Map<String, dynamic> product) {
    if (product['stockState'] == 'low_stock') {
      return Padding(
        padding: const EdgeInsets.only(top: 3),
        child: Text(
          'Low stock',
          style: TextStyle(
            fontSize: 11,
            color: Theme.of(context).brightness == Brightness.dark
                ? const Color(0xFFFFCC80)
                : const Color(0xFFB26A00),
            fontWeight: FontWeight.w700,
          ),
        ),
      );
    }
    if (product['stockState'] == 'out_of_stock' ||
        product['isAvailable'] == false) {
      return Padding(
        padding: const EdgeInsets.only(top: 3),
        child: Text(
          'Out of stock',
          style: TextStyle(
            fontSize: 11,
            color: AppColors.error(context),
            fontWeight: FontWeight.w700,
          ),
        ),
      );
    }
    return const SizedBox.shrink();
  }

  Widget _productGridCard(Map<String, dynamic> product, ThemeData theme) {
    final scheme = theme.colorScheme;
    final price = money(
      product['basePriceMinor'] as num?,
      product['currency']?.toString(),
    );
    final customizable = asList(product['optionGroups']).isNotEmpty;
    return Card(
      clipBehavior: Clip.antiAlias,
      margin: EdgeInsets.zero,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Stack(
            children: [
              SizedBox(
                height: 156,
                width: double.infinity,
                child: _catalogImage(product),
              ),
              Positioned(
                top: 6,
                right: 6,
                child: _catalogFavoriteButton(product),
              ),
              if (customizable)
                Positioned(
                  bottom: 6,
                  left: 6,
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 7,
                      vertical: 3,
                    ),
                    decoration: BoxDecoration(
                      color: scheme.surface.withValues(alpha: 0.86),
                      borderRadius: BorderRadius.circular(999),
                    ),
                    child: Text(
                      'Customisable',
                      style: AppTextStyles.metadata(context).copyWith(
                        fontSize: 10,
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                  ),
                ),
            ],
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(AppSpace.x3, AppSpace.x2, AppSpace.x3, AppSpace.x3),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  product['displayName']?.toString() ?? 'Item',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: theme.textTheme.titleSmall?.copyWith(
                    fontWeight: FontWeight.w800,
                    height: 1.2,
                  ),
                ),
                if (product['description'] != null) ...[
                  const SizedBox(height: 3),
                  Text(
                    product['description'].toString(),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTextStyles.metadata(context),
                  ),
                ],
                _stockHint(product),
                const SizedBox(height: AppSpace.x2),
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        price,
                        style: TextStyle(
                          color: AppColors.primary(context),
                          fontWeight: FontWeight.w800,
                          fontSize: 15,
                        ),
                      ),
                    ),
                    _catalogActionButton(product, theme, compact: true),
                  ],
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _serviceCard(Map<String, dynamic> product, ThemeData theme) {
    final scheme = theme.colorScheme;
    final price = money(
      product['basePriceMinor'] as num?,
      product['currency']?.toString(),
    );
    final duration = _serviceDurationLabel(product);
    return Card(
      clipBehavior: Clip.antiAlias,
      margin: EdgeInsets.zero,
      child: InkWell(
        onTap: _addingProductIds.contains(product['id']?.toString())
            ? null
            : () => unawaited(_add(product)),
        child: Padding(
          padding: const EdgeInsets.all(AppSpace.x3),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              ClipRRect(
                borderRadius: BorderRadius.circular(AppRadius.control),
                child: SizedBox(
                  width: 96,
                  height: 104,
                  child: _catalogImage(product, width: 96, height: 104),
                ),
              ),
              const SizedBox(width: AppSpace.x3),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      product['displayName']?.toString() ?? 'Service',
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.titleSmall?.copyWith(
                        fontWeight: FontWeight.w800,
                        height: 1.2,
                      ),
                    ),
                    if (product['description'] != null) ...[
                      const SizedBox(height: 3),
                      Text(
                        product['description'].toString(),
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: AppTextStyles.metadata(context),
                      ),
                    ],
                    if (duration != null)
                      Padding(
                        padding: const EdgeInsets.only(top: 6),
                        child: Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 7,
                            vertical: 3,
                          ),
                          decoration: BoxDecoration(
                            color: scheme.secondaryContainer.withValues(alpha: 0.75),
                            borderRadius: BorderRadius.circular(8),
                          ),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              Icon(
                                Icons.schedule_rounded,
                                size: 12,
                                color: scheme.onSecondaryContainer,
                              ),
                              const SizedBox(width: 4),
                              Text(
                                duration,
                                style: AppTextStyles.metadata(context).copyWith(
                                  color: scheme.onSecondaryContainer,
                                  fontSize: 11,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    _stockHint(product),
                    const SizedBox(height: AppSpace.x2),
                    Row(
                      children: [
                        Expanded(
                          child: Text(
                            price,
                            style: TextStyle(
                              color: AppColors.primary(context),
                              fontWeight: FontWeight.w800,
                              fontSize: 15,
                            ),
                          ),
                        ),
                        _catalogFavoriteButton(product),
                        const SizedBox(width: 4),
                        _catalogActionButton(product, theme),
                      ],
                    ),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _productCategoryHeader(
    ThemeData theme,
    String label,
    int count, {
    int depth = 0,
  }) {
    return Padding(
      padding: EdgeInsetsDirectional.fromSTEB(depth * 10.0, 12, 0, AppSpace.x2),
      child: Row(
        children: [
          Container(
            width: 4,
            height: 16,
            decoration: BoxDecoration(
              color: AppColors.primary(context),
              borderRadius: BorderRadius.circular(2),
            ),
          ),
          const SizedBox(width: AppSpace.x2),
          Expanded(
            child: Text(
              label,
              style: theme.textTheme.titleSmall?.copyWith(
                fontWeight: FontWeight.w800,
              ),
            ),
          ),
          Text(
            '$count',
            style: AppTextStyles.metadata(context).copyWith(
              fontWeight: FontWeight.w700,
            ),
          ),
        ],
      ),
    );
  }

  Widget _ourStoryCard(ThemeData theme) {
    final description = merchant?['description']?.toString().trim();
    if (description == null || description.isEmpty) {
      return const SizedBox.shrink();
    }
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(
                  Icons.auto_stories_outlined,
                  size: 18,
                  color: Color(0xFFE8613D),
                ),
                const SizedBox(width: 8),
                Text(
                  'Our Story',
                  style: theme.textTheme.titleSmall?.copyWith(
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Text(
              description,
              style: theme.textTheme.bodyMedium?.copyWith(
                color: const Color(0xFF4A5247),
                height: 1.45,
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _merchantHero(ThemeData theme) {
    final data = merchant ?? const <String, dynamic>{};
    final followerAccount = _followStore.read(
      {
        ..._socialProfile,
        'id': widget.merchantId,
        'type': 'merchant',
        'name': data['displayName'] ?? 'Store',
        'avatarUrl': data['logoUrl'],
      },
      type: 'merchant',
      id: widget.merchantId,
    );
    final followerCount =
        (followerAccount['followerCount'] as num?)?.toInt() ?? 0;
    final following = followerAccount['isFollowing'] == true;
    final requested = followerAccount['followStatus'] == 'pending';
    final ratingCount = (data['ratingCount'] as num?)?.toInt() ?? 0;
    final rating = (data['rating'] as num?)?.toDouble();
    final roots = _visibleRootCategories;
    final category = roots.isNotEmpty
        ? roots.map((item) => item['displayName']).whereType<String>().join(' · ')
        : data['businessKind']?.toString() ?? 'Local business';
    final isDark = theme.brightness == Brightness.dark;
    return Padding(
      padding: const EdgeInsets.fromLTRB(AppSpace.x4, AppSpace.x3, AppSpace.x4, 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Stack(
            clipBehavior: Clip.none,
            children: [
              ClipRRect(
                borderRadius: BorderRadius.circular(AppRadius.card + 4),
                child: SizedBox(
                  height: 156,
                  width: double.infinity,
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      AppNetworkImage(
                        url: data['coverImageUrl']?.toString(),
                        fit: BoxFit.cover,
                        cacheWidth: 1000,
                        fallback: Container(
                          decoration: const BoxDecoration(
                            gradient: LinearGradient(
                              colors: [Color(0xFFCB8C68), Color(0xFF553C31)],
                              begin: Alignment.topLeft,
                              end: Alignment.bottomRight,
                            ),
                          ),
                          child: const Icon(
                            Icons.storefront_rounded,
                            size: 48,
                            color: Colors.white70,
                          ),
                        ),
                      ),
                      const DecoratedBox(
                        decoration: BoxDecoration(
                          gradient: LinearGradient(
                            begin: Alignment.topCenter,
                            end: Alignment.bottomCenter,
                            colors: [Colors.transparent, Color(0xC9000000)],
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
              Positioned(
                left: 14,
                bottom: -20,
                child: Material(
                  color: theme.colorScheme.surface,
                  shape: const CircleBorder(),
                  elevation: 3,
                  child: Padding(
                    padding: const EdgeInsets.all(4),
                    child: ClipOval(
                      child: SizedBox(
                        width: 58,
                        height: 58,
                        child: AppNetworkImage(
                          url: data['logoUrl']?.toString(),
                          fit: BoxFit.cover,
                          cacheWidth: 240,
                          fallback: Container(
                            color: AppColors.surfaceLow(context),
                            alignment: Alignment.center,
                            child: Text(
                              (data['displayName']?.toString() ?? 'S')
                                  .characters
                                  .first
                                  .toUpperCase(),
                              style: TextStyle(
                                color: AppColors.primary(context),
                                fontSize: 26,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ],
          ),
          const SizedBox(height: 24),
          Row(
            crossAxisAlignment: CrossAxisAlignment.center,
            children: [
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      data['displayName']?.toString() ?? 'Store',
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.titleLarge?.copyWith(
                        fontWeight: FontWeight.w800,
                        height: 1.12,
                      ),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      category,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                  ],
                ),
              ),
              if (widget.client.session != null) ...[
                const SizedBox(width: 8),
                OutlinedButton(
                  onPressed: _toggleMerchantFollow,
                  style: OutlinedButton.styleFrom(
                    minimumSize: const Size(48, 48),
                    padding: const EdgeInsets.symmetric(horizontal: 14),
                  ),
                  child: Text(
                    requested
                        ? 'Requested'
                        : following
                        ? 'Following'
                        : 'Follow',
                  ),
                ),
              ],
            ],
          ),
          const SizedBox(height: 7),
          Wrap(
            spacing: 12,
            runSpacing: 6,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              _MetaPill(
                label: ratingCount > 0 && rating != null
                    ? rating.toStringAsFixed(1)
                    : 'New',
                icon: Icons.star_rounded,
                foreground: isDark
                    ? const Color(0xFFFFCC80)
                    : const Color(0xFFB26500),
                background: AppColors.successSurface(context),
              ),
              _MetaPill(
                label: merchantHoursLabel(data),
                icon: data['isOpen'] == true
                    ? Icons.schedule_rounded
                    : Icons.schedule_outlined,
                foreground: data['isOpen'] == true
                    ? AppColors.onSuccessSurface(context)
                    : AppColors.muted(context),
                background: data['isOpen'] == true
                    ? AppColors.successSurface(context)
                    : AppColors.surfaceLow(context),
              ),
              Text(
                '$followerCount followers',
                style: theme.textTheme.labelMedium?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _merchantPostsTab(ThemeData theme) {
    final sessionMissing = widget.client.session == null;
    final posts = _filteredSocialPosts;
    return RefreshIndicator(
      onRefresh: _refreshMerchantSocialProfile,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(AppSpace.x4, 14, AppSpace.x4, 28),
        children: [
          if (sessionMissing)
            const EmptyState(
              icon: Icons.lock_outline_rounded,
              title: 'Sign in to see store posts',
              message: 'The store feed is available with your customer account.',
            )
          else if (_socialPostsLoading && _socialPosts.isEmpty)
            ...List.generate(
              3,
              (_) => const Padding(
                padding: EdgeInsets.only(bottom: 12),
                child: SkeletonBox(
                  width: double.infinity,
                  height: 210,
                  borderRadius: 18,
                ),
              ),
            )
          else if (_socialPostsError != null && _socialPosts.isEmpty) ...[
            ErrorBanner(message: _socialPostsError!),
            OutlinedButton.icon(
              onPressed: _loadSocialProfile,
              icon: const Icon(Icons.refresh_rounded),
              label: const Text('Retry'),
            ),
          ]
          else if (posts.isEmpty)
            EmptyState(
              icon: Icons.dynamic_feed_outlined,
              title: _selectedPostType == null ? 'No posts yet' : 'No $_selectedPostType posts',
              message: _selectedPostType == null
                  ? 'This store’s updates and stories will appear here.'
                  : 'Try another filter or view all posts.',
            )
          else ...[
            for (final post in posts)
              Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: _SocialPostCard(
                  key: ValueKey('store-post-${post['id']}'),
                  client: widget.client,
                  post: post,
                  onChanged: _loadSocialProfile,
                  onMessage: (account) => _startSocialConversation(
                    context,
                    widget.client,
                    account,
                  ),
                  onNotice: (message) => ScaffoldMessenger.of(
                    context,
                  ).showSnackBar(SnackBar(content: Text(message))),
                ),
              ),
          ],
        ],
      ),
    );
  }

  Widget _shopTab(ThemeData theme) {
    final owner = merchant?['owner'] is Map<String, dynamic>
        ? merchant!['owner'] as Map<String, dynamic>
        : <String, dynamic>{};
    final ownerAvatar = owner['avatarUrl']?.toString();
    final muted = AppColors.muted(context);
    return RefreshIndicator(
      onRefresh: _refreshMerchant,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(AppSpace.x3, AppSpace.x2, AppSpace.x3, 30),
        children: [
          if (merchant?['addressLine'] != null)
            Text(
              merchant!['addressLine'].toString(),
              style: theme.textTheme.bodyMedium?.copyWith(color: muted),
            ),
          if (merchant?['isVerified'] == true ||
              owner.isNotEmpty ||
              merchant?['ownerDisplayName'] != null)
            Padding(
              padding: const EdgeInsets.only(top: AppSpace.x2),
              child: Wrap(
                spacing: 10,
                runSpacing: 6,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  if (merchant?['isVerified'] == true)
                    Container(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 3,
                      ),
                      decoration: BoxDecoration(
                        color: AppColors.successSurface(context),
                        borderRadius: BorderRadius.circular(8),
                      ),
                      child: Text(
                        '✓ VERIFIED BUSINESS',
                        style: TextStyle(
                          fontSize: 10,
                          fontWeight: FontWeight.w800,
                          color: AppColors.onSuccessSurface(context),
                        ),
                      ),
                    ),
                  if ((merchant?['completedOrders'] as num?) != null &&
                      (merchant!['completedOrders'] as num) > 0)
                    Text(
                      '${merchant!['completedOrders']} orders delivered',
                      style: AppTextStyles.metadata(context)
                          .copyWith(fontWeight: FontWeight.w600),
                    ),
                  if (ownerAvatar != null && ownerAvatar.isNotEmpty)
                    ClipOval(
                      child: CachedAppImage(
                        url: resolveMediaUrl(ownerAvatar) ?? ownerAvatar,
                        width: 30,
                        height: 30,
                        memCacheWidth: 96,
                        fit: BoxFit.cover,
                        fallback: CircleAvatar(
                          radius: 15,
                          backgroundColor: AppColors.surfaceHigh(context),
                          child: Icon(Icons.person, size: 16, color: muted),
                        ),
                        useBlurPlaceholder: false,
                      ),
                    ),
                  if (owner.isNotEmpty ||
                      merchant?['ownerDisplayName'] != null)
                    Text(
                      'Represented by ${owner['name'] ?? merchant!['ownerDisplayName']}',
                      style: AppTextStyles.metadata(context),
                    ),
                ],
              ),
            ),
          const SizedBox(height: AppSpace.x2),
          _productsHeader(theme),
          if (selectedCategoryId != null) _categoryBreadcrumbs(theme),
          ..._catalogSections(theme),
          const SizedBox(height: AppSpace.x4),
          _availabilityCard(theme),
          const SizedBox(height: AppSpace.x2),
          _ourStoryCard(theme),
          const SizedBox(height: AppSpace.x2),
          _storefrontInfoCard(theme),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(
        title: const Text('Store'),
      ),
      body: loading
          ? ListView(
              padding: const EdgeInsets.fromLTRB(20, 8, 20, 30),
              children: [
                const SkeletonBox(width: 220, height: 16),
                const SizedBox(height: 8),
                const SkeletonBox(
                  width: double.infinity,
                  height: 132,
                  borderRadius: 18,
                ),
                const SizedBox(height: 20),
                const SkeletonBox(width: 160, height: 20),
                const SizedBox(height: 12),
                ...List.generate(
                  4,
                  (_) => const Padding(
                    padding: EdgeInsets.only(bottom: 10),
                    child: SkeletonBox(
                      width: double.infinity,
                      height: 76,
                      borderRadius: 16,
                    ),
                  ),
                ),
              ],
            )
          : error != null
          ? Padding(
              padding: const EdgeInsets.all(20),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  ErrorBanner(message: error!),
                  OutlinedButton(onPressed: _load, child: const Text('Retry')),
                ],
              ),
            )
          : NestedScrollView(
              headerSliverBuilder: (context, innerBoxIsScrolled) {
                final isShop = _storeTabs.index == 0;
                return [
                  SliverPersistentHeader(
                    delegate: _CollapsingStoreHeroDelegate(
                      maxExtent: 322,
                      builder: (context, progress) => Opacity(
                        opacity: (1 - progress * 1.15).clamp(0.0, 1.0),
                        child: Transform.translate(
                          offset: Offset(0, -progress * 20),
                          child: _merchantHero(theme),
                        ),
                      ),
                    ),
                  ),
                  SliverPersistentHeader(
                    pinned: true,
                    delegate: _PinnedStoreBarDelegate(
                      height: 46,
                      child: _storeTabBar(theme),
                    ),
                  ),
                  if (isShop)
                    SliverPersistentHeader(
                      pinned: true,
                      delegate: _PinnedStoreBarDelegate(
                        height: 44,
                        child: _storeCategoryStrip(theme),
                      ),
                    ),
                ];
              },
              body: TabBarView(
                controller: _storeTabs,
                children: [
                  _shopTab(theme),
                  _merchantPostsTab(theme),
                ],
              ),
            ),
      bottomNavigationBar: _isBookingBusiness
          ? SafeArea(
              top: false,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 6, 16, 10),
                child: FilledButton.icon(
                  onPressed: _openBookingSheet,
                  icon: const Icon(Icons.calendar_month_rounded),
                  label: const Text('Book stay / visit'),
                ),
              ),
            )
          : _cartItemCount == 0
          ? null
          : SafeArea(
              top: false,
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 6, 16, 10),
                child: Material(
                  color: const Color(0xFF20261F),
                  borderRadius: BorderRadius.circular(18),
                  child: InkWell(
                    borderRadius: BorderRadius.circular(18),
                    onTap: _openCart,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 16,
                        vertical: 12,
                      ),
                      child: Row(
                        children: [
                          Container(
                            width: 34,
                            height: 34,
                            alignment: Alignment.center,
                            decoration: const BoxDecoration(
                              color: Color(0xFFE8613D),
                              shape: BoxShape.circle,
                            ),
                            child: Text(
                              '$_cartItemCount',
                              style: const TextStyle(
                                color: Colors.white,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                          ),
                          const SizedBox(width: 10),
                          const Expanded(
                            child: Text(
                              'View cart',
                              style: TextStyle(
                                color: Colors.white,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                          ),
                          Text(
                            money(_cartSubtotalMinor, _cartCurrency),
                            style: const TextStyle(
                              color: Colors.white,
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                          const SizedBox(width: 6),
                          const Icon(
                            Icons.arrow_forward_rounded,
                            color: Colors.white,
                            size: 18,
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
    );
  }
}

class CartScreen extends StatefulWidget {
  const CartScreen({
    super.key,
    required this.client,
    this.qrMenuCode,
    this.qrMerchantId,
    this.qrPickupLocationId,
    this.qrPickupLocationName,
    this.qrFulfillmentMode = 'pickup',
    this.qrTableLabel,
  });
  final ApiClient client;
  final String? qrMenuCode;
  final String? qrMerchantId;
  final String? qrPickupLocationId;
  final String? qrPickupLocationName;
  final String qrFulfillmentMode;
  final String? qrTableLabel;

  @override
  State<CartScreen> createState() => _CartScreenState();
}

class _CartScreenState extends State<CartScreen> {
  List<Map<String, dynamic>> carts = [];
  int selected = 0;
  bool loading = true;
  String? error;
  bool updating = false;
  final TextEditingController _promoController = TextEditingController();
  bool _promoBusy = false;
  String? _appliedPromoCode;
  int _promoDiscountMinor = 0;
  String? _promoMessage;
  bool _promoApplied = false;
  StreamSubscription<String>? _readCacheSub;

  Map<String, dynamic>? get cart =>
      carts.isEmpty ? null : carts[_safeIndex(selected, carts.length)];

  bool get qrContextMatchesCart =>
      widget.qrMenuCode == null ||
      (cart?['merchantId']?.toString() == widget.qrMerchantId &&
          widget.qrPickupLocationId != null);

  static int _safeIndex(int index, int length) {
    if (length <= 0) return 0;
    if (index < 0) return 0;
    if (index >= length) return length - 1;
    return index;
  }

  int _indexOfId(String? id) {
    if (id == null || carts.isEmpty) return 0;
    final index = carts.indexWhere((entry) => entry['id']?.toString() == id);
    return _safeIndex(index < 0 ? 0 : index, carts.length);
  }

  List<Map<String, dynamic>> _extractCarts(Map<String, dynamic> result) {
    final list = asList(result['carts'])
        .map(asMap)
        .where((entry) => asList(entry['items']).isNotEmpty)
        .toList();
    if (list.isNotEmpty) return list;
    final single = asMap(result['cart']);
    return asList(single['items']).isEmpty
        ? <Map<String, dynamic>>[]
        : [single];
  }

  @override
  void initState() {
    super.initState();
    final cachedReconcile = widget.client.readCached('/v1/cart/reconcile');
    if (cachedReconcile is Map && cachedReconcile.isNotEmpty) {
      carts = _extractCarts(asMap(cachedReconcile));
      loading = false;
    } else {
      final cachedSingle = widget.client.readCached('/v1/cart');
      if (cachedSingle is Map && cachedSingle.isNotEmpty) {
        carts = _extractCarts(<String, dynamic>{
          'cart': cachedSingle,
          'carts': <dynamic>[],
        });
        loading = false;
      }
    }
    _readCacheSub = widget.client.cacheUpdates.listen(_onReadCacheUpdated);
    _load();
  }

  void _onReadCacheUpdated(String path) {
    if (!mounted || updating || _promoBusy) return;
    if (path != '/v1/cart/reconcile' && path != '/v1/cart') return;
    final cached = widget.client.readCached(path);
    if (cached is! Map || cached.isEmpty) return;
    final result = path == '/v1/cart/reconcile'
        ? asMap(cached)
        : <String, dynamic>{'cart': cached, 'carts': <dynamic>[]};
    final previousId = cart?['id']?.toString();
    final next = _extractCarts(result);
    setState(() {
      carts = next;
      selected = _indexOfId(previousId);
      loading = false;
      error = null;
    });
  }

  Future<void> _refreshCartFromPull() async {
    widget.client.invalidateReadCache('/v1/cart');
    await _load();
  }

  @override
  void dispose() {
    _readCacheSub?.cancel();
    _promoController.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    if (mounted) setState(() => loading = carts.isEmpty);
    try {
      Map<String, dynamic> result;
      try {
        result = asMap(await widget.client.reconcileCart());
      } on ApiException catch (cause) {
        if (cause.statusCode != 404) rethrow;
        final single = asMap(await widget.client.get('/v1/cart'));
        result = {'cart': single, 'carts': <dynamic>[], 'issues': <dynamic>[]};
        widget.client.storeReadCacheSnapshot('/v1/cart/reconcile', result);
      }
      final issues = asList(result['issues']);
      if (!mounted) return;
      final previousId = cart?['id']?.toString();
      final next = _extractCarts(result);
      setState(() {
        carts = next;
        selected = _indexOfId(previousId);
        error = null;
      });
      _showIssues(issues);
    } on ApiException catch (cause) {
      // A stale offline cache must not hide the latest server carts.
      if (cause.statusCode == 0) {
        try {
          dynamic raw;
          try {
            raw = await widget.client.get('/v1/cart/all');
          } on ApiException catch (inner) {
            if (inner.statusCode != 404) rethrow;
            raw = await widget.client.get('/v1/cart');
          }
          final next = raw is List
              ? asList(raw)
                    .map(asMap)
                    .where((entry) => asList(entry['items']).isNotEmpty)
                    .toList()
              : _extractCarts({'cart': asMap(raw)});
          if (!mounted) return;
          final previousId = cart?['id']?.toString();
          setState(() {
            carts = next;
            selected = _indexOfId(previousId);
            error = null;
          });
          return;
        } catch (_) {
          if (mounted) setState(() => error = cause.toString());
        }
      } else if (mounted) {
        setState(() => error = cause.toString());
      }
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  void _showIssues(List<dynamic> issues) {
    if (issues.isEmpty || !mounted) return;
    final messages = issues
        .map((issue) => issue['message']?.toString() ?? '')
        .where((message) => message.isNotEmpty);
    if (messages.isEmpty) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(messages.join('\n')),
        duration: const Duration(seconds: 5),
      ),
    );
  }

  void _applyUpdatedCart(Map<String, dynamic> updated, String? previousId) {
    final id = updated['id']?.toString() ?? previousId;
    final hasItems = asList(updated['items']).isNotEmpty;
    setState(() {
      if (_appliedPromoCode != null) {
        _appliedPromoCode = null;
        _promoDiscountMinor = 0;
        _promoMessage = 'Cart changed. Apply the code again.';
        _promoApplied = false;
      }
      if (!hasItems) {
        carts.removeWhere((entry) => entry['id']?.toString() == id);
        selected = _safeIndex(selected, carts.length);
        return;
      }
      final index = carts.indexWhere((entry) => entry['id']?.toString() == id);
      if (index >= 0) {
        carts[index] = updated;
        selected = index;
      } else {
        carts.insert(0, updated);
        selected = 0;
      }
    });
  }

  Future<void> _update(Map<String, dynamic> item, int quantity) async {
    final previousId = cart?['id']?.toString();
    setState(() => updating = true);
    try {
      final result = asMap(
        await widget.client.patch('/v1/cart/items/${item['id']}', {
          'quantity': quantity,
        }),
      );
      if (!mounted) return;
      quantity <= 0
          ? HapticFeedback.lightImpact()
          : HapticFeedback.selectionClick();
      _applyUpdatedCart(result, previousId);
    } catch (cause) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(cause.toString())));
    } finally {
      if (mounted) setState(() => updating = false);
    }
  }

  Future<void> _clear() async {
    final id = cart?['id']?.toString();
    if (id == null) return;
    setState(() => updating = true);
    try {
      await widget.client.delete(
        '/v1/cart?cartId=${Uri.encodeQueryComponent(id)}',
      );
      if (!mounted) return;
      HapticFeedback.lightImpact();
      setState(() {
        carts.removeWhere((entry) => entry['id']?.toString() == id);
        selected = _safeIndex(selected, carts.length);
      });
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => updating = false);
    }
  }

  Future<void> _clearAll() async {
    setState(() => updating = true);
    try {
      await widget.client.delete('/v1/cart');
      if (!mounted) return;
      HapticFeedback.lightImpact();
      setState(() {
        carts = [];
        selected = 0;
      });
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => updating = false);
    }
  }

  Future<void> _applyPromotion() async {
    final current = cart;
    final code = _promoController.text.trim().toUpperCase();
    final merchantId = current?['merchantId']?.toString();
    if (current == null || merchantId == null || code.isEmpty) {
      setState(() {
        _promoMessage = 'Enter a promotion code first.';
        _promoApplied = false;
      });
      return;
    }
    setState(() {
      _promoBusy = true;
      _promoMessage = null;
      _promoApplied = false;
      _appliedPromoCode = null;
      _promoDiscountMinor = 0;
    });
    try {
      final result = asMap(
        await widget.client.post('/v1/promotions/validate', {
          'code': code,
          'merchantId': merchantId,
          'subtotalMinor': current['itemsSubtotalMinor'] ?? 0,
          'currency': current['currency']?.toString() ?? 'ETB',
        }),
      );
      if (!mounted) return;
      final discount = (result['discountMinor'] as num?)?.toInt() ?? 0;
      setState(() {
        _appliedPromoCode = result['code']?.toString() ?? code;
        _promoDiscountMinor = discount;
        _promoMessage = 'Applied ${result['code'] ?? code} · saved ${money(discount, current['currency']?.toString())}';
        _promoApplied = true;
      });
      HapticFeedback.selectionClick();
    } catch (cause) {
      if (!mounted) return;
      setState(() {
        _promoMessage = cause is ApiException ? cause.message : cause.toString();
        _promoApplied = false;
      });
    } finally {
      if (mounted) setState(() => _promoBusy = false);
    }
  }

  void _clearPromotion() {
    setState(() {
          _promoController.clear();
      _appliedPromoCode = null;
      _promoDiscountMinor = 0;
      _promoMessage = 'Promotion removed.';
      _promoApplied = false;
    });
  }

  int _extrasTotalMinor(List<Map<String, dynamic>> items) => items.fold<int>(
    0,
    (sum, item) =>
        sum +
        asList(item['options']).fold<int>(
          0,
          (optionSum, option) =>
              optionSum +
              ((option['priceDeltaMinor'] as num?)?.toInt() ?? 0) *
                  ((item['quantity'] as num?)?.toInt() ?? 1),
        ),
  );

  Widget _cartSummaryRow(
    String title,
    String value, {
    bool bold = false,
    Color? color,
  }) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 5),
    child: Row(
      children: [
        Expanded(
          child: Text(
            title,
            style: TextStyle(
              fontWeight: bold ? FontWeight.w800 : FontWeight.w500,
              color: color,
            ),
          ),
        ),
        Text(
          value,
          style: TextStyle(
            fontWeight: bold ? FontWeight.w800 : FontWeight.w600,
            color: color,
          ),
        ),
      ],
    ),
  );

  Widget _cartSummaryCard(Map<String, dynamic> current, int extrasMinor) {
    final currency = current['currency']?.toString() ?? 'ETB';
    final subtotal = (current['itemsSubtotalMinor'] as num?)?.toInt() ?? 0;
    final baseItems = (subtotal - extrasMinor).clamp(0, subtotal);
    final itemsTotal = (subtotal - _promoDiscountMinor).clamp(0, subtotal);
    return Card(
      margin: EdgeInsets.zero,
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          children: [
            _cartSummaryRow('Items', money(baseItems, currency)),
            _cartSummaryRow('Paid extras', money(extrasMinor, currency)),
            _cartSummaryRow('Subtotal', money(subtotal, currency)),
            _cartSummaryRow('Delivery fee', 'Calculated at checkout'),
            _cartSummaryRow('Service fee', 'Calculated at checkout'),
            if (_promoDiscountMinor > 0)
              _cartSummaryRow(
                'Discount',
                '−${money(_promoDiscountMinor, currency)}',
                color: const Color(0xFF2E7D32),
              ),
            const Divider(height: 18),
            _cartSummaryRow(
              'Items total',
              money(itemsTotal, currency),
              bold: true,
            ),
            const SizedBox(height: 4),
            Align(
              alignment: Alignment.centerLeft,
              child: Text(
                'Final total includes delivery, service fee, and tax after you choose checkout details.',
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                  color: Theme.of(context).colorScheme.onSurfaceVariant,
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  Widget _promotionEntry() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Expanded(
              child: TextField(
                controller: _promoController,
                enabled: !_promoBusy,
                textCapitalization: TextCapitalization.characters,
                textInputAction: TextInputAction.done,
                onSubmitted: (_) => _applyPromotion(),
                decoration: InputDecoration(
                  labelText: 'Promo code',
                  hintText: 'WELCOME20',
                  isDense: true,
                  suffixIcon: _appliedPromoCode == null
                      ? null
                      : IconButton(
                          tooltip: 'Clear promo code',
                          onPressed: _promoBusy ? null : _clearPromotion,
                          icon: const Icon(Icons.close_rounded),
                        ),
                ),
              ),
            ),
            const SizedBox(width: 8),
            FilledButton.tonal(
              onPressed: _promoBusy ? null : _applyPromotion,
              child: _promoBusy
                  ? const SizedBox(
                      width: 18,
                      height: 18,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Text('Apply'),
            ),
          ],
        ),
        if (_promoMessage != null) ...[
          const SizedBox(height: 6),
          Text(
            _promoMessage!,
            style: TextStyle(
              fontSize: 12,
              color: _promoApplied
                  ? const Color(0xFF2E7D32)
                  : Theme.of(context).colorScheme.error,
              fontWeight: FontWeight.w600,
            ),
          ),
        ],
      ],
    );
  }

  Widget _cartSwitcher() {
    return SizedBox(
      height: 42,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        itemCount: carts.length,
        separatorBuilder: (_, _) => const SizedBox(width: 8),
        itemBuilder: (context, index) {
          final entry = carts[index];
          final count =
              (entry['itemCount'] as num?)?.toInt() ??
              asList(entry['items']).length;
          final isSelected = index == selected;
          return ChoiceChip(
            selected: isSelected,
            onSelected: (_) => setState(() {
              selected = index;
              _promoController.clear();
              _appliedPromoCode = null;
              _promoDiscountMinor = 0;
              _promoMessage = null;
              _promoApplied = false;
            }),
            avatar: Icon(
              isSelected ? Icons.check_rounded : Icons.storefront_outlined,
              size: 16,
              color: isSelected ? Colors.white : const Color(0xFF6B7468),
            ),
            label: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 190),
              child: Text(
                '${entry['merchantName'] ?? 'Store'} · $count',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
            ),
          );
        },
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final items = asList(cart?['items']);
    final empty = cart == null || items.isEmpty;
    final theme = Theme.of(context);
    final fulfillment = asMap(cart?['fulfillment']);
    final extrasMinor = _extrasTotalMinor(items);
    final itemsTotal =
        ((cart?['itemsSubtotalMinor'] as num?)?.toInt() ?? 0) -
        _promoDiscountMinor;
    return Scaffold(
      appBar: AppBar(
        title: Text(
          carts.length > 1 ? 'Your carts (${carts.length})' : 'Your cart',
        ),
        actions: [
          IconButton(
            tooltip: 'Refresh cart',
            onPressed: updating ? null : _refreshCartFromPull,
            icon: const Icon(Icons.refresh_rounded),
          ),
          if (!empty)
            IconButton(
              tooltip: 'Clear this cart',
              onPressed: updating ? null : _clear,
              icon: const Icon(Icons.delete_outline),
            ),
          if (carts.length > 1)
            PopupMenuButton<String>(
              enabled: !updating,
              tooltip: 'Cart options',
              onSelected: (value) {
                if (value == 'clear_all') _clearAll();
              },
              itemBuilder: (context) => const [
                PopupMenuItem(
                  value: 'clear_all',
                  child: Text('Clear all carts'),
                ),
              ],
            ),
        ],
      ),
      body: AnimatedSwitcher(
        duration: AppMotion.normal,
        switchInCurve: AppMotion.curve,
        switchOutCurve: Curves.easeInCubic,
        child: loading
            ? ConnectingLoader(
                key: const ValueKey('cart-loading'),
                message: 'Loading your cart…',
                onRetry: _load,
              )
            : error != null
            ? Padding(
                key: const ValueKey('cart-error'),
                padding: const EdgeInsets.all(20),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    ErrorBanner(message: error!),
                    const SizedBox(height: 12),
                    OutlinedButton.icon(
                      onPressed: _load,
                      icon: const Icon(Icons.refresh_rounded),
                      label: const Text('Retry'),
                    ),
                  ],
                ),
              )
            : empty
            ? const EmptyState(
                key: ValueKey('cart-empty'),
                icon: Icons.shopping_bag_outlined,
                title: 'Your carts are empty',
                message: 'Add something from any store and it will start a separate cart you can switch between.',
              )
            : ListView(
                key: ValueKey(cart?['id']?.toString() ?? 'cart'),
                padding: const EdgeInsets.fromLTRB(20, 8, 20, 140),
                children: [
                  if (carts.length > 1) ...[
                    _cartSwitcher(),
                    const SizedBox(height: 14),
                  ],
                  Text(
                    cart!['merchantName']?.toString() ?? '',
                    style: theme.textTheme.titleLarge?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  if (widget.qrMenuCode != null) ...[
                    const SizedBox(height: 8),
                    Container(
                      padding: const EdgeInsets.all(12),
                      decoration: BoxDecoration(
                        color: qrContextMatchesCart
                            ? const Color(0xFFEAF2E9)
                            : const Color(0xFFFFF1E9),
                        borderRadius: BorderRadius.circular(14),
                      ),
                      child: Text(
                        qrContextMatchesCart
                            ? widget.qrFulfillmentMode == 'table'
                                  ? 'Table ${widget.qrTableLabel} · ${widget.qrPickupLocationName ?? 'this location'}'
                                  : 'Pickup order at ${widget.qrPickupLocationName ?? 'the selected store'}'
                            : 'Switch to ${widget.qrPickupLocationName ?? 'the QR store'} to continue this QR order.',
                        style: const TextStyle(fontWeight: FontWeight.w700),
                      ),
                    ),
                  ],
                  const SizedBox(height: 12),
                  ...items.map(
                    (item) => Padding(
                      padding: const EdgeInsets.only(bottom: 10),
                      child: Card(
                        child: Padding(
                          padding: const EdgeInsets.all(14),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              ClipRRect(
                                borderRadius: BorderRadius.circular(12),
                                child: SizedBox(
                                  width: 64,
                                  height: 64,
                                  child: AppNetworkImage(
                                    url: item['imageUrl']?.toString(),
                                    fit: BoxFit.cover,
                                    cacheWidth: 200,
                                    fallback: Container(
                                      color: const Color(0xFFF0EAD9),
                                      alignment: Alignment.center,
                                      child: const Icon(
                                        Icons.local_mall_outlined,
                                        color: Color(0xFFE8613D),
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                              const SizedBox(width: 12),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(
                                      item['displayName']?.toString() ?? 'Item',
                                      style: const TextStyle(
                                        fontWeight: FontWeight.w700,
                                      ),
                                    ),
                                    if (asList(item['options']).isNotEmpty) ...[
                                      const SizedBox(height: 2),
                                      for (final option in asList(
                                        item['options'],
                                      ))
                                        Padding(
                                          padding: const EdgeInsets.only(top: 2),
                                          child: Text(
                                            '${option['displayName'] ?? 'Extra'}${((option['priceDeltaMinor'] as num?)?.toInt() ?? 0) > 0 ? ' · +${money(option['priceDeltaMinor'] as num?, item['currency']?.toString())} each' : ' · included'}',
                                            maxLines: 1,
                                            overflow: TextOverflow.ellipsis,
                                            style: const TextStyle(
                                              fontSize: 11,
                                              color: Color(0xFF6B7468),
                                            ),
                                          ),
                                        ),
                                    ],
                                    const SizedBox(height: 4),
                                    Text(
                                      '${money(item['unitPriceMinor'] as num?, item['currency']?.toString())} · ${money(item['lineTotalMinor'] as num?, item['currency']?.toString())}',
                                      style: theme.textTheme.bodySmall
                                          ?.copyWith(
                                            color: const Color(0xFF6B7468),
                                          ),
                                    ),
                                    if (item['stockIssue'] != null)
                                      Text(
                                        item['stockIssue'].toString(),
                                        style: const TextStyle(
                                          color: Color(0xFFA63A32),
                                          fontSize: 12,
                                        ),
                                      ),
                                    if (item['stockState'] == 'low_stock')
                                      const Text(
                                        'Low stock',
                                        style: TextStyle(
                                          color: Color(0xFFB26A00),
                                          fontSize: 11,
                                          fontWeight: FontWeight.w700,
                                        ),
                                      ),
                                  ],
                                ),
                              ),
                              if (item['isAvailable'] == false)
                                IconButton(
                                  tooltip: 'Remove',
                                  onPressed: updating
                                      ? null
                                      : () => _update(item, 0),
                                  icon: const Icon(Icons.delete_outline),
                                )
                              else ...[
                                IconButton(
                                  onPressed: updating
                                      ? null
                                      : () => _update(
                                          item,
                                          (item['quantity'] as num).toInt() - 1,
                                        ),
                                  icon: Icon(
                                    (item['quantity'] as num).toInt() <= 1
                                        ? Icons.delete_outline
                                        : Icons.remove_circle_outline,
                                  ),
                                ),
                                AnimatedSwitcher(
                                  duration: AppMotion.fast,
                                  transitionBuilder: (child, anim) =>
                                      ScaleTransition(
                                        scale: anim,
                                        child: child,
                                      ),
                                  child: Text(
                                    '${item['quantity']}',
                                    key: ValueKey(
                                      '${item['id']}-${item['quantity']}',
                                    ),
                                    style: const TextStyle(
                                      fontWeight: FontWeight.w800,
                                    ),
                                  ),
                                ),
                                IconButton(
                                  onPressed:
                                      updating ||
                                          (item['quantity'] as num).toInt() >=
                                              ((item['maxQuantity'] as num?)
                                                      ?.toInt() ??
                                                  99)
                                      ? null
                                      : () => _update(
                                          item,
                                          (item['quantity'] as num).toInt() + 1,
                                        ),
                                  icon: const Icon(Icons.add_circle_outline),
                                ),
                              ],
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(height: 10),
                  _cartSummaryCard(cart!, extrasMinor),
                  const SizedBox(height: 14),
                  _promotionEntry(),
                  if (fulfillment['supportsPickup'] == true ||
                      fulfillment['allowsScheduling'] == true) ...[
                    const SizedBox(height: 14),
                    Wrap(
                      spacing: 8,
                      runSpacing: 6,
                      children: [
                        if (fulfillment['supportsPickup'] == true)
                          const _CartHint(
                            icon: Icons.storefront_outlined,
                            label: 'Collect in store available',
                          ),
                        if (fulfillment['allowsScheduling'] == true &&
                            ((fulfillment['maxScheduleDays'] as num?)
                                        ?.toInt() ??
                                    0) >
                                0)
                          const _CartHint(
                            icon: Icons.schedule,
                            label: 'Schedule for later',
                          ),
                      ],
                    ),
                  ],
                  if (cart?['policy'] is Map &&
                      asMap(cart!['policy'])['cancellationPolicy'] != null) ...[
                    const SizedBox(height: 12),
                    Text(
                      asMap(cart!['policy'])['cancellationPolicy'].toString(),
                      style: const TextStyle(
                        fontSize: 11,
                        color: Color(0xFF6B7468),
                      ),
                    ),
                  ],
                ],
              ),
      ),
      bottomNavigationBar: empty
          ? null
          : SafeArea(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(20, 8, 20, 16),
                child: FilledButton(
                  onPressed: updating || !qrContextMatchesCart
                      ? null
                      : () async {
                          final navigator = Navigator.of(context);
                          final placed = await navigator.push<bool>(
                            MaterialPageRoute<bool>(
                              builder: (_) => CheckoutScreen(
                                client: widget.client,
                                merchantId: cart!['merchantId'] as String,
                                initialPromotionCode: _appliedPromoCode,
                                initialItemsTotalMinor:
                                    (((cart!['itemsSubtotalMinor'] as num?)
                                                    ?.toInt() ??
                                                0) -
                                            _promoDiscountMinor)
                                        .clamp(
                                          0,
                                          (cart!['itemsSubtotalMinor'] as num?)
                                                  ?.toInt() ??
                                              0,
                                        )
                                        .toInt(),
                                initialCurrency:
                                    cart!['currency']?.toString() ?? 'ETB',
                                menuQrCode: widget.qrMenuCode,
                                qrPickupLocationId: widget.qrPickupLocationId,
                                qrPickupLocationName:
                                    widget.qrPickupLocationName,
                                qrFulfillmentMode: widget.qrFulfillmentMode,
                                qrTableLabel: widget.qrTableLabel,
                              ),
                            ),
                          );
                          if (placed == true && mounted) navigator.pop();
                        },
                  style: FilledButton.styleFrom(
                    minimumSize: const Size.fromHeight(56),
                    padding: const EdgeInsets.symmetric(horizontal: 18),
                  ),
                  child: Row(
                    children: [
                      const Expanded(
                        child: Text(
                          'Continue to checkout',
                          style: TextStyle(fontWeight: FontWeight.w800),
                        ),
                      ),
                      Text(
                        money(itemsTotal, cart!['currency']?.toString()),
                        style: const TextStyle(fontWeight: FontWeight.w800),
                      ),
                    ],
                  ),
                ),
              ),
            ),
    );
  }
}

class CheckoutScreen extends StatefulWidget {
  const CheckoutScreen({
    super.key,
    required this.client,
    required this.merchantId,
    this.initialPromotionCode,
    this.initialItemsTotalMinor = 0,
    this.initialCurrency = 'ETB',
    this.menuQrCode,
    this.qrPickupLocationId,
    this.qrPickupLocationName,
    this.qrFulfillmentMode = 'pickup',
    this.qrTableLabel,
  });

  final ApiClient client;
  final String merchantId;
  final String? initialPromotionCode;
  final int initialItemsTotalMinor;
  final String initialCurrency;
  final String? menuQrCode;
  final String? qrPickupLocationId;
  final String? qrPickupLocationName;
  final String qrFulfillmentMode;
  final String? qrTableLabel;

  @override
  State<CheckoutScreen> createState() => _CheckoutScreenState();
}

class _CheckoutScreenState extends State<CheckoutScreen>
    with WidgetsBindingObserver {
  List<Map<String, dynamic>> addresses = [];
  String? selectedAddress;
  Map<String, dynamic>? quote;
  Map<String, dynamic>? order;
  bool loading = true;
  bool busy = false;
  String? error;
  bool showAddressForm = false;
  String fulfillmentType = 'delivery';
  int _checkoutStep = 0;
  Map<String, dynamic>? merchantInfo;
  String? pickupLocationId;
  DateTime? scheduledFor;
  double? _newAddressLatitude;
  double? _newAddressLongitude;
  String? _pinnedAddress;

  final labelController = TextEditingController(text: 'Home');
  final recipientController = TextEditingController();
  final phoneController = TextEditingController();
  final addressController = TextEditingController();
  final instructionsController = TextEditingController();
  final orderInstructionsController = TextEditingController();

  int tipMinor = 0;
  final tipController = TextEditingController();
  String? appliedPromoCode;
  String? paymentMethod;
  late final String _orderKey;
  List<Map<String, dynamic>> payments = [];
  bool _awaitingProviderReturn = false;
  bool _verifyingPayment = false;
  bool _trackingOpened = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _orderKey =
        'mobile-${DateTime.now().microsecondsSinceEpoch}-${identityHashCode(this)}';
    if (widget.menuQrCode != null) {
      fulfillmentType = 'pickup';
      pickupLocationId = widget.qrPickupLocationId;
    }
    appliedPromoCode = widget.initialPromotionCode;
    _loadAddresses();
    _loadMerchant();
    if (widget.menuQrCode == null) {
      WidgetsBinding.instance.addPostFrameCallback((_) async {
        await Future<void>.delayed(const Duration(milliseconds: 250));
        if (mounted) _chooseFulfillmentMode();
      });
    }
  }

  Future<void> _chooseFulfillmentMode() async {
    if (!mounted) return;
    final supportsPickup = _fulfillment['supportsPickup'] == true;
    final selected = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (context) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 8, 20, 20),
          child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('How do you want to get this order?', style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
            const SizedBox(height: 12),
            ListTile(
              leading: const Icon(Icons.delivery_dining_outlined),
              title: const Text('Delivery'),
              subtitle: const Text('Courier brings it to your address.'),
              onTap: () => Navigator.pop(context, 'delivery'),
            ),
            if (supportsPickup)
              ListTile(
                leading: const Icon(Icons.storefront_outlined),
                title: const Text('Pickup'),
                subtitle: const Text('You collect it from the business. No delivery fee.'),
                onTap: () => Navigator.pop(context, 'pickup'),
              ),
          ]),
        ),
      ),
    );
    if (!mounted || selected == null) return;
    setState(() {
      fulfillmentType = selected;
      if (fulfillmentType == 'pickup') { tipMinor = 0; tipController.clear(); }
      quote = null;
      _checkoutStep = 0;
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _awaitingProviderReturn) {
      _confirmReturnedPayment();
    }
  }

  Future<void> _loadMerchant() async {
    try {
      final result = asMap(
        await widget.client.get('/v1/merchants/${widget.merchantId}'),
      );
      if (!mounted) return;
      final locations = asList(result['pickupLocations']);
      setState(() {
        merchantInfo = result;
        pickupLocationId =
            pickupLocationId ??
            (locations.isEmpty ? null : locations.first['id']?.toString());
      });
    } catch (_) {
      // Delivery checkout still works when storefront details cannot be loaded.
    }
  }

  Map<String, dynamic> get _fulfillment => asMap(merchantInfo?['fulfillment']);

  Future<void> _pickSchedule() async {
    final maxDays = (_fulfillment['maxScheduleDays'] as num?)?.toInt() ?? 0;
    if (maxDays <= 0) return;
    final now = DateTime.now();
    final date = await showDatePicker(
      context: context,
      firstDate: DateTime(now.year, now.month, now.day),
      lastDate: now.add(Duration(days: maxDays)),
      initialDate: now,
      helpText: 'Choose an order date',
    );
    if (date == null || !mounted) return;
    final time = await showTimePicker(
      context: context,
      initialTime: TimeOfDay.fromDateTime(now.add(const Duration(hours: 1))),
    );
    if (time == null || !mounted) return;
    setState(() {
      scheduledFor = DateTime(
        date.year,
        date.month,
        date.day,
        time.hour,
        time.minute,
      );
      quote = null;
    });
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    labelController.dispose();
    recipientController.dispose();
    phoneController.dispose();
    addressController.dispose();
    instructionsController.dispose();
    orderInstructionsController.dispose();
    tipController.dispose();
    super.dispose();
  }

  Future<void> _loadAddresses() async {
    try {
      final result = await widget.client.get('/v1/addresses');
      final items = asList(asMap(result)['items']);
      if (!mounted) return;
      setState(() {
        addresses = items;
        selectedAddress = items.isEmpty
            ? null
            : items.firstWhere(
                    (address) => address['isDefault'] == true,
                    orElse: () => items.first,
                  )['id']
                  as String?;
        showAddressForm = items.isEmpty;
        error = null;
      });
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> _createAddress() async {
    if (_newAddressLatitude == null || _newAddressLongitude == null) {
      setState(
        () => error = 'Pin the delivery point on the map before saving.',
      );
      return;
    }
    if (addressController.text.trim().length < 5) {
      setState(() => error = 'Enter an address or nearby landmark.');
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final result = await widget.client.post('/v1/addresses', {
        'label': labelController.text.trim(),
        'recipientName': recipientController.text.trim(),
        'phoneE164': phoneController.text.trim(),
        'addressLine': addressController.text.trim(),
        'deliveryInstructions': instructionsController.text.trim().isEmpty
            ? null
            : instructionsController.text.trim(),
        'latitude': _newAddressLatitude,
        'longitude': _newAddressLongitude,
        'isDefault': true,
      });
      final created = asMap(result);
      await _loadAddresses();
      if (mounted) {
        setState(() {
          selectedAddress = created['id'] as String?;
          showAddressForm = false;
        });
      }
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _pickCheckoutLocation() async {
    final l10n = AppLocalizations.of(context);
    final selected = await Navigator.of(context).push<AddressLocation>(
      MaterialPageRoute<AddressLocation>(
        builder: (_) => AddressMapPickerScreen(
          client: widget.client,
          title: l10n.mapPinDeliveryTitle,
          confirmLabel: l10n.mapConfirmLocation,
          initialLatitude: _newAddressLatitude,
          initialLongitude: _newAddressLongitude,
          initialAddress: addressController.text.trim().isEmpty
              ? null
              : addressController.text.trim(),
          savedAddresses: addresses,
          enforceServiceZone: true,
        ),
      ),
    );
    if (selected == null || !mounted) return;
    setState(() {
      _newAddressLatitude = selected.latitude;
      _newAddressLongitude = selected.longitude;
      _pinnedAddress = selected.addressLine;
      if (addressController.text.trim().length < 5) {
        addressController.text = selected.addressLine;
      }
      error = null;
    });
    unawaited(
      widget.client.storage.saveDeliveryLocation(
        selected.addressLine,
        selected.latitude,
        selected.longitude,
      ),
    );
  }

  Future<void> _quoteOrder() async {
    if (fulfillmentType == 'delivery' && selectedAddress == null) return;
    if (fulfillmentType == 'pickup' && pickupLocationId == null) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final result = await widget.client.post('/v1/checkout/quote', {
        'merchantId': widget.merchantId,
        'fulfillmentType': fulfillmentType,
        if (widget.menuQrCode != null) ...{
          'channel': widget.qrFulfillmentMode == 'table'
              ? 'qr_table'
              : 'qr_pickup',
          'menuQrCode': widget.menuQrCode,
        },
        if (fulfillmentType == 'delivery') 'deliveryAddressId': selectedAddress,
        if (fulfillmentType == 'pickup') 'pickupLocationId': pickupLocationId,
        if (scheduledFor != null)
          'scheduledFor': scheduledFor!.toUtc().toIso8601String(),
        'tipMinor': tipMinor,
        if (orderInstructionsController.text.trim().isNotEmpty)
          'deliveryInstructions': orderInstructionsController.text.trim(),
        if (appliedPromoCode != null && appliedPromoCode!.isNotEmpty)
          'promotionCode': appliedPromoCode,
      });
      if (mounted) {
        setState(() {
          quote = asMap(result);
          _checkoutStep = 1;
          final provider = asMap(
            asMap(result)['breakdown'],
          )['paymentProvider']?.toString();
          paymentMethod ??= provider == null || provider == 'disabled'
              ? 'cash'
              : provider;
        });
      }
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _placeOrder() async {
    final currentQuote = quote;
    if (currentQuote == null) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final result = asMap(
        await widget.client.postQueued(
          '/v1/orders',
          {'quoteId': currentQuote['quoteId']},
          {'Idempotency-Key': _orderKey},
        ),
      );
      if (!mounted) return;
      if (result['queued'] == true) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(AppLocalizations.of(context).savedOffline)),
        );
      } else {
        setState(() => order = result);
        HapticFeedback.mediumImpact();
        await showAppCelebration(
          context,
          title: 'Order placed!',
          message: result['status'] == 'AWAITING_PAYMENT'
              ? 'Your order is ready. Complete payment to confirm it.'
              : 'We got your order. You can track it live.',
          icon: Icons.shopping_bag_rounded,
          color: const Color(0xFF1F6A45),
        );
        if (result['status'] == 'AWAITING_PAYMENT' && paymentMethod != null) {
          await _pay(paymentMethod!);
        }
        if (mounted && order?['status'] != 'AWAITING_PAYMENT') {
          await _navigateToTracking();
        }
      }
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _pay(String method) async {
    final currentOrder = order;
    if (currentOrder == null) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final payment = asMap(
        await widget.client.post(
          '/v1/payments/orders/${currentOrder['id']}/initiate',
          {'method': method},
          {'Idempotency-Key': 'mobile-${currentOrder['id']}-$method'},
        ),
      );
      if (method == 'sandbox') {
        await widget.client.post(
          '/v1/payments/sandbox/${payment['paymentId']}/complete',
          {'outcome': 'succeeded'},
        );
      }
      if (method == 'stripe' || method == 'telebirr' || method == 'chapa') {
        final checkoutUrl = payment['checkoutUrl']?.toString();
        if (checkoutUrl == null || checkoutUrl.isEmpty) {
          throw StateError(
            'The payment provider did not return a checkout URL.',
          );
        }
        final launched = await launchUrl(
          Uri.parse(checkoutUrl),
          mode: LaunchMode.externalApplication,
        );
        if (!launched) throw StateError('Could not open the payment page.');
        _awaitingProviderReturn = true;
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              method == 'telebirr'
                  ? "Complete the Telebirr payment. We'll confirm it automatically when you come back."
                  : "Complete the card payment. We'll confirm it automatically when you come back.",
            ),
          ),
        );
        return;
      }
      final refreshed = await widget.client.get(
        '/v1/orders/${currentOrder['id']}',
      );
      if (mounted) setState(() => order = asMap(refreshed));
      await _loadPayments(currentOrder['id'].toString());
      if (!mounted) return;
      if (method != 'cash') {
        HapticFeedback.mediumImpact();
        await showAppCelebration(
          context,
          title: 'Payment successful',
          message: 'Your order is confirmed and moving forward.',
          icon: Icons.verified_rounded,
          color: const Color(0xFF1F6A45),
        );
      } else {
        HapticFeedback.lightImpact();
      }
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _loadPayments(String orderId) async {
    try {
      final result = await widget.client.get('/v1/payments/orders/$orderId');
      if (!mounted) return;
      setState(() => payments = asList(asMap(result)['items']));
    } catch (_) {
      // Payment history is supplementary to the order confirmation.
    }
  }

  /// Runs when the customer comes back from the hosted checkout. It asks the
  /// API to verify the provider payment (so we don't wait on a webhook) and
  /// then refreshes the order until the confirmation state is visible.
  Future<void> _confirmReturnedPayment() async {
    final currentOrder = order;
    if (currentOrder == null || _verifyingPayment) return;
    if (currentOrder['status'] != 'AWAITING_PAYMENT') return;
    _verifyingPayment = true;
    setState(() => busy = true);
    try {
      final orderId = currentOrder['id'].toString();
      for (var attempt = 0; attempt < 8; attempt++) {
        if (!mounted) return;
        try {
          await widget.client.post(
            '/v1/payments/orders/$orderId/sync',
            const <String, dynamic>{},
          );
        } catch (_) {
          // The order refresh below still helps if the provider check fails.
        }
        final refreshed = asMap(await widget.client.get('/v1/orders/$orderId'));
        if (!mounted) return;
        setState(() => order = refreshed);
        if (refreshed['status'] != 'AWAITING_PAYMENT') {
          _awaitingProviderReturn = false;
          await _loadPayments(orderId);
          if (!mounted) return;
          await showAppCelebration(
            context,
            title: 'Payment confirmed',
            message: 'Your order is ready to follow live.',
            icon: Icons.verified_rounded,
            color: const Color(0xFF1F6A45),
          );
          await _navigateToTracking();
          return;
        }
        if (attempt < 7) {
          await Future<void>.delayed(const Duration(seconds: 2));
        }
      }
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      _verifyingPayment = false;
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _navigateToTracking() async {
    final orderId = order?['id']?.toString();
    if (orderId == null || orderId.isEmpty || _trackingOpened || !mounted) {
      return;
    }
    _trackingOpened = true;
    await Navigator.of(context).pushReplacement<void, bool>(
      MaterialPageRoute<void>(
        builder: (_) =>
            OrderDetailScreen(client: widget.client, orderId: orderId),
      ),
      result: true,
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    if (loading) {
      return Scaffold(
        appBar: AppBar(title: const Text('Checkout')),
        body: ConnectingLoader(message: 'Connecting to checkout…', onRetry: _loadAddresses),
      );
    }
    if (order != null) {
      return _orderView(theme);
    }
    return Scaffold(
      appBar: AppBar(title: const Text('Checkout')),
      body: Column(
        children: [
          _checkoutProgress(theme),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 24),
              children: [
                if (error != null) ...[
                  ErrorBanner(message: error!),
                  const SizedBox(height: 14),
                ],
                if (widget.menuQrCode != null) ...[
                  Container(
                    padding: const EdgeInsets.all(14),
                    decoration: BoxDecoration(
                      color: const Color(0xFFEAF2E9),
                      borderRadius: BorderRadius.circular(16),
                    ),
                    child: Row(
                      children: [
                        const Icon(
                          Icons.qr_code_2_rounded,
                          color: Color(0xFF3C7046),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            widget.qrFulfillmentMode == 'table'
                                ? 'Order for table ${widget.qrTableLabel ?? ''} · ${widget.qrPickupLocationName ?? 'this location'}'
                                : 'Pickup at ${widget.qrPickupLocationName ?? 'the location on this QR code'}',
                            style: const TextStyle(fontWeight: FontWeight.w700),
                          ),
                        ),
                      ],
                    ),
                  ),
                  const SizedBox(height: 18),
                ],
                Text(
                  'Fulfillment',
                  style: theme.textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 8),
                SegmentedButton<String>(
                  segments: [
                    if (widget.menuQrCode == null)
                      const ButtonSegment(
                        value: 'delivery',
                        icon: Icon(Icons.delivery_dining_outlined),
                        label: Text('Delivery'),
                      ),
                    if (widget.menuQrCode == null &&
                        _fulfillment['supportsPickup'] == true)
                      const ButtonSegment(
                        value: 'pickup',
                        icon: Icon(Icons.storefront_outlined),
                        label: Text('Pickup'),
                      ),
                    if (widget.menuQrCode != null &&
                        widget.qrFulfillmentMode == 'table')
                      const ButtonSegment(
                        value: 'table',
                        icon: Icon(Icons.table_restaurant_outlined),
                        label: Text('Table'),
                      ),
                    if (widget.menuQrCode != null &&
                        widget.qrFulfillmentMode != 'table')
                      const ButtonSegment(
                        value: 'pickup',
                        icon: Icon(Icons.storefront_outlined),
                        label: Text('Pickup'),
                      ),
                  ],
                  selected: {
                    widget.menuQrCode != null &&
                            widget.qrFulfillmentMode == 'table'
                        ? 'table'
                        : fulfillmentType,
                  },
                  onSelectionChanged: (selection) {
                    if (widget.menuQrCode != null) return;
                    HapticFeedback.selectionClick();
                    setState(() {
                      fulfillmentType = selection.first;
                      if (fulfillmentType == 'pickup') {
                        tipMinor = 0;
                        tipController.clear();
                      }
                      quote = null;
                      _checkoutStep = 0;
                    });
                  },
                ),
                const SizedBox(height: 8),
                Text(
                  fulfillmentType == 'pickup'
                      ? 'Pickup: collect from the business. No delivery fee is charged.'
                      : 'Delivery: a courier brings your order to your address.',
                  style: theme.textTheme.bodySmall?.copyWith(color: const Color(0xFF5F6A5D)),
                ),
                const SizedBox(height: 12),
                if (_checkoutStep == 0) ...[
                  if (fulfillmentType == 'delivery') ...[
                    Text(
                      'Deliver to',
                      style: theme.textTheme.titleLarge?.copyWith(
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 10),
                    RadioGroup<String>(
                      groupValue: selectedAddress,
                      onChanged: (value) {
                        HapticFeedback.selectionClick();
                        setState(() {
                          selectedAddress = value;
                          quote = null;
                        });
                      },
                      child: Column(
                        children: addresses
                            .map(
                              (address) => Padding(
                                padding: const EdgeInsets.only(bottom: 8),
                                child: AnimatedContainer(
                                  duration: AppMotion.fast,
                                  curve: AppMotion.curve,
                                  decoration: BoxDecoration(
                                    borderRadius: BorderRadius.circular(14),
                                    color: selectedAddress == address['id']
                                        ? const Color(0xFFF4FAF5)
                                        : const Color(0xFFFFFDF7),
                                  ),
                                  child: RadioListTile<String>(
                                    value: address['id'] as String,
                                    title: Text(
                                      '${address['label']} · ${address['recipientName']}',
                                    ),
                                    subtitle: Text(
                                      address['addressLine']?.toString() ?? '',
                                    ),
                                    tileColor: Colors.transparent,
                                    shape: RoundedRectangleBorder(
                                      borderRadius: BorderRadius.circular(14),
                                      side: BorderSide(
                                        color: selectedAddress == address['id']
                                            ? const Color(0xFF8FB79A)
                                            : const Color(0xFFD9D5C7),
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                            )
                            .toList(),
                      ),
                    ),
                    TextButton.icon(
                      onPressed: () =>
                          setState(() => showAddressForm = !showAddressForm),
                      icon: Icon(
                        showAddressForm
                            ? Icons.close
                            : Icons.add_location_alt_outlined,
                      ),
                      label: Text(
                        showAddressForm
                            ? 'Cancel new address'
                            : 'Add a new address',
                      ),
                    ),
                    AnimatedSize(
                      duration: AppMotion.normal,
                      curve: AppMotion.curve,
                      child: AnimatedSwitcher(
                        duration: AppMotion.normal,
                        child: !showAddressForm
                            ? const SizedBox.shrink()
                            : Column(
                                key: const ValueKey('addr-form'),
                                children: [
                                  const SizedBox(height: 6),
                                  TextField(
                                    controller: labelController,
                                    decoration: const InputDecoration(
                                      labelText: 'Label',
                                    ),
                                  ),
                                  const SizedBox(height: 10),
                                  TextField(
                                    controller: recipientController,
                                    decoration: const InputDecoration(
                                      labelText: 'Recipient name',
                                    ),
                                  ),
                                  const SizedBox(height: 10),
                                  TextField(
                                    controller: phoneController,
                                    keyboardType: TextInputType.phone,
                                    decoration: const InputDecoration(
                                      labelText: 'Phone (+251…)',
                                    ),
                                  ),
                                  const SizedBox(height: 10),
                                  TextField(
                                    controller: addressController,
                                    maxLines: 2,
                                    maxLength: 400,
                                    decoration: const InputDecoration(
                                      labelText: 'Address or nearby landmark',
                                      hintText:
                                          'Building, street, area or landmark',
                                      counterText: '',
                                    ),
                                  ),
                                  Align(
                                    alignment: Alignment.centerLeft,
                                    child: OutlinedButton.icon(
                                      onPressed: busy
                                          ? null
                                          : _pickCheckoutLocation,
                                      icon: Icon(
                                        _newAddressLatitude == null
                                            ? Icons.add_location_alt_outlined
                                            : Icons.location_on_rounded,
                                      ),
                                      label: Text(
                                        _newAddressLatitude == null
                                            ? 'Pin exact location on map'
                                            : 'Location pinned · ${_pinnedAddress ?? 'Tap to adjust'}',
                                      ),
                                    ),
                                  ),
                                  const SizedBox(height: 10),
                                  TextField(
                                    controller: instructionsController,
                                    decoration: const InputDecoration(
                                      labelText:
                                          'Delivery instructions (optional)',
                                    ),
                                  ),
                                  const SizedBox(height: 10),
                                  OutlinedButton(
                                    onPressed: busy ? null : _createAddress,
                                    child: const Text('Save address'),
                                  ),
                                ],
                              ),
                      ),
                    ),
                  ] else ...[
                    Text(
                      widget.qrFulfillmentMode == 'table'
                          ? 'Table service'
                          : 'Collect from',
                      style: theme.textTheme.titleLarge?.copyWith(
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 10),
                    if (widget.menuQrCode != null)
                      Container(
                        width: double.infinity,
                        padding: const EdgeInsets.all(14),
                        decoration: BoxDecoration(
                          color: const Color(0xFFEAF2E9),
                          borderRadius: BorderRadius.circular(14),
                        ),
                        child: Row(
                          children: [
                            const Icon(Icons.storefront_outlined),
                            const SizedBox(width: 10),
                            Expanded(
                              child: Text(
                                widget.qrFulfillmentMode == 'table'
                                    ? 'Table ${widget.qrTableLabel ?? ''} · ${widget.qrPickupLocationName ?? 'this location'}'
                                    : widget.qrPickupLocationName ?? 'Pickup location from scanned QR code',
                                style: const TextStyle(
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                            ),
                            const Icon(Icons.lock_outline, size: 18),
                          ],
                        ),
                      )
                    else
                      RadioGroup<String>(
                        groupValue: pickupLocationId,
                        onChanged: (value) => setState(() {
                          pickupLocationId = value;
                          quote = null;
                        }),
                        child: Column(
                          children: asList(merchantInfo?['pickupLocations'])
                              .map(
                                (location) => Padding(
                                  padding: const EdgeInsets.only(bottom: 8),
                                  child: RadioListTile<String>(
                                    value: location['id'] as String,
                                    title: Text(
                                      location['name']?.toString() ?? 'Store',
                                    ),
                                    subtitle: Text(
                                      location['addressLine']?.toString() ?? '',
                                    ),
                                    tileColor: const Color(0xFFFFFDF7),
                                    shape: RoundedRectangleBorder(
                                      borderRadius: BorderRadius.circular(14),
                                      side: const BorderSide(
                                        color: Color(0xFFD9D5C7),
                                      ),
                                    ),
                                  ),
                                ),
                              )
                              .toList(),
                        ),
                      ),
                    AnimatedSwitcher(
                      duration: AppMotion.fast,
                      child: _fulfillment['pickupInstructions'] == null
                          ? const SizedBox.shrink()
                          : Text(
                              _fulfillment['pickupInstructions'].toString(),
                              key: ValueKey(
                                _fulfillment['pickupInstructions'].toString(),
                              ),
                              style: theme.textTheme.bodySmall?.copyWith(
                                color: const Color(0xFF6B7468),
                              ),
                            ),
                    ),
                  ],
                  if ((_fulfillment['maxScheduleDays'] as num? ?? 0) > 0) ...[
                    const SizedBox(height: 16),
                    Text(
                      'When?',
                      style: theme.textTheme.titleMedium?.copyWith(
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                    const SizedBox(height: 8),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        ChoiceChip(
                          label: const Text('As soon as possible'),
                          selected: scheduledFor == null,
                          onSelected: (_) {
                            HapticFeedback.selectionClick();
                            setState(() {
                              scheduledFor = null;
                              quote = null;
                            });
                          },
                        ),
                        ChoiceChip(
                          avatar: const Icon(Icons.schedule, size: 16),
                          label: Text(
                            scheduledFor == null
                                ? 'Schedule for later'
                                : formatSchedule(scheduledFor!),
                          ),
                          selected: scheduledFor != null,
                          onSelected: (_) {
                            HapticFeedback.selectionClick();
                            _pickSchedule();
                          },
                        ),
                      ],
                    ),
                  ],
                  const SizedBox(height: 18),
                  Text(
                    'Tip and notes',
                    style: theme.textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  if (appliedPromoCode != null)
                    Padding(
                      padding: const EdgeInsets.only(top: 8),
                      child: Text(
                        'Promo $appliedPromoCode was validated in your cart and will be included in the checkout total.',
                        style: const TextStyle(
                          fontSize: 11,
                          color: Color(0xFF2F6B4F),
                        ),
                      ),
                    ),
                  const SizedBox(height: 12),
                  if (fulfillmentType == 'pickup') ...[
                    Row(
                      children: [
                        Icon(
                          Icons.check_circle_outline,
                          size: 18,
                          color: theme.colorScheme.primary,
                        ),
                        const SizedBox(width: 8),
                        const Expanded(
                          child: Text(
                            'Pickup at the counter · no delivery fee',
                            style: TextStyle(fontWeight: FontWeight.w600),
                          ),
                        ),
                      ],
                    ),
                  ] else if (widget.qrFulfillmentMode != 'table') ...[
                    Text(
                      'Courier tip',
                      style: theme.textTheme.bodyMedium?.copyWith(
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                    const SizedBox(height: 6),
                    Wrap(
                      spacing: 8,
                      children: [0, 1000, 2000, 3000, 5000]
                          .map(
                            (amount) => ChoiceChip(
                              label: Text(
                                amount == 0 ? 'No tip' : 'ETB ${amount ~/ 100}',
                              ),
                              selected: tipMinor == amount,
                              onSelected: (_) {
                                HapticFeedback.selectionClick();
                                setState(() {
                                  tipMinor = amount;
                                  final text =
                                      amount == 0 ? '' : '${amount ~/ 100}';
                                  if (tipController.text != text) {
                                    tipController.value = TextEditingValue(
                                      text: text,
                                      selection: TextSelection.collapsed(
                                        offset: text.length,
                                      ),
                                    );
                                  }
                                  quote = null;
                                });
                              },
                            ),
                          )
                          .toList(),
                    ),
                    const SizedBox(height: 8),
                    TextField(
                      controller: tipController,
                      keyboardType:
                          const TextInputType.numberWithOptions(decimal: true),
                      inputFormatters: [
                        FilteringTextInputFormatter.allow(
                          RegExp(r'^\d{0,5}(\.\d{0,2})?$'),
                        ),
                      ],
                      decoration: const InputDecoration(
                        labelText: 'Custom tip in ETB (optional)',
                        hintText: 'Up to 10,000 ETB',
                        prefixText: 'ETB ',
                      ),
                      onChanged: (value) {
                        final parsed = double.tryParse(value.trim());
                        final minor = parsed == null
                            ? 0
                            : (parsed * 100).round().clamp(0, 1000000);
                        setState(() {
                          tipMinor = minor;
                          quote = null;
                        });
                      },
                    ),
                  ],
                  if (fulfillmentType == 'delivery') ...[
                    const SizedBox(height: 12),
                    TextField(
                      controller: orderInstructionsController,
                      maxLength: 500,
                      decoration: const InputDecoration(
                        labelText: 'Delivery instructions (optional)',
                      ),
                      onChanged: (_) => setState(() => quote = null),
                    ),
                  ],
                ],
                if (_checkoutStep == 1 && quote != null) ...[
                  _paymentStepView(theme),
                ],
                if (_checkoutStep == 2 && quote != null) ...[_quoteView(theme)],
              ],
            ),
          ),
        ],
      ),
      bottomNavigationBar: _checkoutActionBar(),
    );
  }

  int get _checkoutTotalMinor =>
      (asMap(quote?['breakdown'])['totalMinor'] as num?)?.toInt() ??
      widget.initialItemsTotalMinor;

  String get _checkoutCurrency =>
      asMap(quote?['breakdown'])['currency']?.toString() ??
      widget.initialCurrency;

  Widget _checkoutProgress(ThemeData theme) {
    const labels = ['Address', 'Payment', 'Confirm'];
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 8, 20, 14),
      child: Column(
        children: [
          ClipRRect(
            borderRadius: BorderRadius.circular(99),
            child: LinearProgressIndicator(
              value: (_checkoutStep + 1) / 3,
              minHeight: 3,
              backgroundColor: theme.colorScheme.surfaceContainerHighest,
              color: theme.colorScheme.primary,
            ),
          ),
          const SizedBox(height: 8),
          Row(
            children: [
              for (var index = 0; index < labels.length; index++) ...[
                if (index > 0) const Spacer(),
                Text(
                  labels[index],
                  style: theme.textTheme.labelSmall?.copyWith(
                    fontWeight: index == _checkoutStep
                        ? FontWeight.w800
                        : FontWeight.w500,
                    color: index <= _checkoutStep
                        ? theme.colorScheme.primary
                        : theme.colorScheme.onSurfaceVariant,
                  ),
                ),
              ],
            ],
          ),
        ],
      ),
    );
  }

  Widget _paymentStepView(ThemeData theme) {
    final breakdown = asMap(quote?['breakdown']);
    final options = _paymentOptions(breakdown);
    if (options.isEmpty) {
      return const EmptyState(
        icon: Icons.payment_outlined,
        title: 'No payment method available',
        message: 'Go back and try again after checking the order details.',
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'Choose how to pay',
          style: theme.textTheme.titleLarge?.copyWith(
            fontWeight: FontWeight.w800,
          ),
        ),
        const SizedBox(height: 4),
        Text(
          'Order total · ${money(_checkoutTotalMinor, _checkoutCurrency)}',
          style: theme.textTheme.bodyMedium?.copyWith(
            color: theme.colorScheme.onSurfaceVariant,
          ),
        ),
        const SizedBox(height: 14),
        for (final entry in options.entries)
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: Material(
              color: paymentMethod == entry.key
                  ? theme.colorScheme.secondaryContainer.withValues(alpha: .45)
                  : theme.colorScheme.surface,
              borderRadius: BorderRadius.circular(16),
              child: InkWell(
                borderRadius: BorderRadius.circular(16),
                onTap: busy
                    ? null
                    : () => setState(() => paymentMethod = entry.key),
                child: Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    borderRadius: BorderRadius.circular(16),
                    border: Border.all(
                      color: paymentMethod == entry.key
                          ? theme.colorScheme.primary
                          : theme.colorScheme.outlineVariant,
                      width: paymentMethod == entry.key ? 1.5 : 1,
                    ),
                  ),
                  child: Row(
                    children: [
                      Container(
                        width: 44,
                        height: 44,
                        alignment: Alignment.center,
                        decoration: BoxDecoration(
                          color: _paymentColor(entry.key)
                              .withValues(alpha: .12),
                          borderRadius: BorderRadius.circular(12),
                        ),
                        child: _paymentMark(entry.key),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              entry.value,
                              style: const TextStyle(
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                            const SizedBox(height: 3),
                            Text(
                              _paymentDescription(entry.key),
                              style: theme.textTheme.bodySmall?.copyWith(
                                color: theme.colorScheme.onSurfaceVariant,
                              ),
                            ),
                          ],
                        ),
                      ),
                      Icon(
                        paymentMethod == entry.key
                            ? Icons.radio_button_checked_rounded
                            : Icons.radio_button_unchecked_rounded,
                        color: paymentMethod == entry.key
                            ? theme.colorScheme.primary
                            : theme.colorScheme.onSurfaceVariant,
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
      ],
    );
  }

  Color _paymentColor(String method) => switch (method) {
    'cash' => const Color(0xFF2F6B4F),
    'telebirr' => const Color(0xFF1E88E5),
    'stripe' => const Color(0xFF6772E5),
    'chapa' => const Color(0xFF4C6B35),
    _ => const Color(0xFFE8613D),
  };

  Widget _paymentMark(String method) => switch (method) {
    'cash' => Icon(Icons.payments_outlined, color: _paymentColor(method)),
    'telebirr' => Text(
      'T',
      style: TextStyle(
        color: _paymentColor(method),
        fontWeight: FontWeight.w900,
        fontSize: 23,
      ),
    ),
    'stripe' => Icon(Icons.credit_card_rounded, color: _paymentColor(method)),
    'chapa' => Text(
      'C',
      style: TextStyle(
        color: _paymentColor(method),
        fontWeight: FontWeight.w900,
        fontSize: 23,
      ),
    ),
    'sandbox' => Icon(Icons.science_outlined, color: _paymentColor(method)),
    _ => Icon(
      Icons.account_balance_wallet_outlined,
      color: _paymentColor(method),
    ),
  };

  String _paymentDescription(String method) => switch (method) {
    'cash' =>
      widget.qrFulfillmentMode == 'table'
          ? 'Pay the merchant when your table is served.'
          : fulfillmentType == 'pickup'
          ? 'Pay at the pickup counter.'
          : 'Pay the courier at your door.',
    'telebirr' => 'Pay securely with Telebirr.',
    'stripe' => 'Pay by card through Stripe.',
    'chapa' => 'Pay securely through Chapa.',
    'sandbox' => 'Simulated payment for testing.',
    _ => 'Continue to the secure payment provider.',
  };

  Widget _checkoutActionBar() {
    if (order != null || loading) return const SizedBox.shrink();
    final canContinue = switch (_checkoutStep) {
      0 =>
        fulfillmentType == 'delivery'
            ? selectedAddress != null
            : pickupLocationId != null,
      1 => quote != null && paymentMethod != null,
      _ => quote != null,
    };
    final title = switch (_checkoutStep) {
      0 => 'Continue to payment',
      1 => 'Review your order',
      _ => busy ? 'Placing order…' : 'Place order',
    };
    return SafeArea(
      top: false,
      child: Container(
        padding: const EdgeInsets.fromLTRB(16, 10, 16, 12),
        decoration: BoxDecoration(
          color: Theme.of(context).colorScheme.surface,
          border: Border(
            top: BorderSide(
              color: Theme.of(context).colorScheme.outlineVariant,
            ),
          ),
        ),
        child: Row(
          children: [
            Expanded(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    quote == null ? 'Items total' : 'Order total',
                    style: Theme.of(context).textTheme.labelSmall?.copyWith(
                      color: Theme.of(context).colorScheme.onSurfaceVariant,
                    ),
                  ),
                  Text(
                    money(_checkoutTotalMinor, _checkoutCurrency),
                    style: Theme.of(context).textTheme.titleMedium
                        ?.copyWith(fontWeight: FontWeight.w800),
                  ),
                ],
              ),
            ),
            if (_checkoutStep > 0) ...[
              TextButton(
                onPressed: busy ? null : () => setState(() => _checkoutStep--),
                child: const Text('Back'),
              ),
              const SizedBox(width: 4),
            ],
            FilledButton(
              onPressed: busy || !canContinue
                  ? null
                  : () {
                      if (_checkoutStep == 0) {
                        if (quote != null) {
                          setState(() => _checkoutStep = 1);
                        } else {
                          _quoteOrder();
                        }
                      } else if (_checkoutStep == 1) {
                        if (paymentMethod == null) return;
                        setState(() => _checkoutStep = 2);
                      } else {
                        _placeOrder();
                      }
                    },
              style: FilledButton.styleFrom(
                minimumSize: const Size(48, 52),
                padding: const EdgeInsets.symmetric(horizontal: 18),
              ),
              child: Text(title),
            ),
          ],
        ),
      ),
    );
  }

  Widget _quoteView(ThemeData theme) {
    final breakdown = asMap(quote!['breakdown']);
    final lines = asList(quote!['lines']);
    final fulfillment = asMap(quote!['fulfillment']);
    final isPickup = fulfillment['type'] == 'pickup';
    final pickup = asMap(fulfillment['pickup']);
    final scheduledAt = DateTime.tryParse(
      fulfillment['scheduledFor']?.toString() ?? '',
    );
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'Order summary',
          style: theme.textTheme.titleLarge?.copyWith(
            fontWeight: FontWeight.w800,
          ),
        ),
        const SizedBox(height: 10),
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              children: [
                ...lines.map(
                  (line) => Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                '${line['quantity']} × ${line['displayName']}',
                              ),
                              for (final option in asList(line['options']))
                                Padding(
                                  padding: const EdgeInsets.only(top: 2),
                                  child: Text(
                                    '${option['displayName'] ?? 'Extra'}${((option['priceDeltaMinor'] as num?)?.toInt() ?? 0) > 0 ? ' · +${money(option['priceDeltaMinor'] as num?, line['currency']?.toString())} each' : ' · included'}',
                                    style: const TextStyle(fontSize: 11, color: Color(0xFF6B7468)),
                                  ),
                                ),
                            ],
                          ),
                        ),
                        Text(
                          money(
                            line['lineTotalMinor'] as num?,
                            line['currency']?.toString(),
                          ),
                        ),
                      ],
                    ),
                  ),
                ),
                const Divider(height: 24),
                _amountRow(
                  'Items',
                  breakdown['itemsSubtotalMinor'] as num?,
                  breakdown['currency']?.toString(),
                ),
                _amountRow(
                  widget.qrFulfillmentMode == 'table'
                      ? 'Table service'
                      : isPickup
                      ? 'Collection'
                      : 'Delivery',
                  breakdown['deliveryFeeMinor'] as num?,
                  breakdown['currency']?.toString(),
                ),
                _amountRow(
                  'Service fee',
                  breakdown['serviceFeeMinor'] as num?,
                  breakdown['currency']?.toString(),
                ),
                if ((breakdown['tipMinor'] as num? ?? 0) > 0)
                  _amountRow(
                    'Courier tip',
                    breakdown['tipMinor'] as num?,
                    breakdown['currency']?.toString(),
                  ),
                if ((breakdown['discountMinor'] as num? ?? 0) > 0)
                  _amountRow(
                    'Promo discount',
                    -(breakdown['discountMinor'] as num),
                    breakdown['currency']?.toString(),
                  ),
                _amountRow(
                  'Tax',
                  breakdown['taxMinor'] as num?,
                  breakdown['currency']?.toString(),
                ),
                const Divider(height: 24),
                _amountRow(
                  'Total',
                  breakdown['totalMinor'] as num?,
                  breakdown['currency']?.toString(),
                  bold: true,
                ),
                const SizedBox(height: 8),
                Align(
                  alignment: Alignment.centerLeft,
                  child: Text(
                    widget.qrFulfillmentMode == 'table'
                        ? 'For table ${widget.qrTableLabel ?? ''} · preparing at ${pickup['name'] ?? 'the store'}'
                        : isPickup
                        ? 'Collect from ${pickup['name'] ?? 'the store'} · ready in about ${breakdown['deliveryEstimateMinutes'] ?? '—'} min'
                        : 'Estimated ${breakdown['deliveryEstimateMinutes'] ?? '—'} min · ${((breakdown['distanceMeters'] as num? ?? 0) / 1000).toStringAsFixed(1)} km',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: const Color(0xFF6B7468),
                    ),
                  ),
                ),
                if (scheduledAt != null)
                  Align(
                    alignment: Alignment.centerLeft,
                    child: Padding(
                      padding: const EdgeInsets.only(top: 4),
                      child: Text(
                        'Scheduled for ${formatSchedule(scheduledAt)}',
                        style: const TextStyle(
                          fontSize: 12,
                          fontWeight: FontWeight.w700,
                          color: Color(0xFF2E7D32),
                        ),
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
        const SizedBox(height: 14),
        Card(
          child: ListTile(
            leading: Icon(switch (paymentMethod) {
              'cash' => Icons.payments_outlined,
              'telebirr' => Icons.phone_android_rounded,
              'stripe' => Icons.credit_card_rounded,
              _ => Icons.account_balance_wallet_outlined,
            }, color: theme.colorScheme.primary),
            title: Text(
              _paymentOptions(breakdown)[paymentMethod] ?? 'Payment method',
              style: const TextStyle(fontWeight: FontWeight.w700),
            ),
            subtitle: const Text('Selected payment method'),
            trailing: TextButton(
              onPressed: () => setState(() => _checkoutStep = 1),
              child: const Text('Change'),
            ),
          ),
        ),
      ],
    );
  }

  Map<String, String> _paymentOptions(Map<String, dynamic> breakdown) {
    final provider = breakdown['paymentProvider']?.toString();
    return {
      'cash': widget.qrFulfillmentMode == 'table'
          ? 'Cash at table'
          : fulfillmentType == 'pickup'
          ? 'Cash at store'
          : 'Cash on delivery',
      if (provider != null && provider != 'disabled' && provider != 'cash')
        provider: switch (provider) {
          'sandbox' => 'Sandbox card',
          'stripe' => 'Card (Stripe)',
          'telebirr' => 'Telebirr',
          'chapa' => 'Chapa',
          _ => provider,
        },
    };
  }

  Widget _paymentTile({
    required IconData icon,
    required String title,
    required String subtitle,
    required Color color,
    required VoidCallback? onTap,
  }) {
    return Card(
      margin: const EdgeInsets.only(bottom: 8),
      child: ListTile(
        onTap: onTap,
        leading: Container(
          padding: const EdgeInsets.all(8),
          decoration: BoxDecoration(
            color: color.withValues(alpha: 0.12),
            borderRadius: BorderRadius.circular(10),
          ),
          child: Icon(icon, color: color, size: 22),
        ),
        title: Text(
          title,
          style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 14),
        ),
        subtitle: Text(
          subtitle,
          style: const TextStyle(fontSize: 11, color: Color(0xFF6B7468)),
        ),
        trailing: const Icon(Icons.chevron_right, size: 18),
      ),
    );
  }

  Widget _orderView(ThemeData theme) {
    final current = order!;
    final awaitingPayment = current['status'] == 'AWAITING_PAYMENT';
    final totals = asMap(current['totals']);
    return Scaffold(
      appBar: AppBar(
        title: Text(awaitingPayment ? 'Complete payment' : 'Order confirmed'),
        automaticallyImplyLeading: false,
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 20, 20, 32),
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Appear(
                  y: 10,
                  child: AnimatedSuccessIcon(
                    size: 72,
                    color: Color(0xFF1F6A45),
                    icon: Icons.check_rounded,
                  ),
                ),
                const SizedBox(height: 14),
                Text(
                  current['orderNumber']?.toString() ?? 'Order',
                  style: theme.textTheme.headlineSmall?.copyWith(
                    color: theme.colorScheme.onSurface,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 6),
                Text(
                  '${label(current['status']?.toString())} · ${money(totals['totalMinor'] as num?, current['currency']?.toString())}',
                  style: theme.textTheme.bodyMedium?.copyWith(
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                ),
                if (current['tableReference'] != null) ...[
                  const SizedBox(height: 6),
                  Text(
                    'Table ${current['tableReference']}',
                    style: theme.textTheme.bodyMedium?.copyWith(
                      fontWeight: FontWeight.w700,
                      color: theme.colorScheme.primary,
                    ),
                  ),
                ],
              ],
            ),
          ),
          const SizedBox(height: 18),
          if (!awaitingPayment && current['paymentStatus'] == 'PAID') ...[
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
              decoration: BoxDecoration(
                color: theme.colorScheme.secondaryContainer,
                borderRadius: BorderRadius.circular(12),
              ),
              child: Row(
                children: [
                  Icon(
                    Icons.verified_rounded,
                    color: theme.colorScheme.primary,
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Text(
                      'Payment confirmed — your order is being prepared.',
                      style: theme.textTheme.bodyMedium?.copyWith(
                        color: theme.colorScheme.onSecondaryContainer,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                ],
              ),
            ),
            const SizedBox(height: 14),
          ],
          if (error != null) ...[
            ErrorBanner(message: error!),
            const SizedBox(height: 12),
          ],
          if (awaitingPayment) ...[
            Text(
              'Select Payment Method',
              style: theme.textTheme.titleMedium?.copyWith(
                fontWeight: FontWeight.w800,
              ),
            ),
            const SizedBox(height: 10),
            ..._paymentOptions(asMap(quote?['breakdown'])).entries.map(
              (entry) => _paymentTile(
                icon: switch (entry.key) {
                  'cash' => Icons.money_rounded,
                  'telebirr' => Icons.phone_android_rounded,
                  'stripe' => Icons.credit_card_rounded,
                  'sandbox' => Icons.science_outlined,
                  _ => Icons.account_balance_wallet_outlined,
                },
                title: entry.value,
                subtitle: switch (entry.key) {
                  'cash' =>
                    widget.qrFulfillmentMode == 'table'
                        ? 'Pay the merchant when they serve your table'
                        : fulfillmentType == 'pickup'
                        ? 'Pay at the pickup counter'
                        : 'Pay the courier when your order arrives',
                  'telebirr' => 'Instant mobile payment via Telebirr',
                  'stripe' => 'Pay securely with Visa or Mastercard',
                  'sandbox' => 'Simulate an instant payment',
                  _ => 'Complete payment in the provider checkout',
                },
                color: switch (entry.key) {
                  'cash' => const Color(0xFF2F6B4F),
                  'telebirr' => const Color(0xFF1E88E5),
                  'stripe' => const Color(0xFF6772E5),
                  _ => const Color(0xFFE8613D),
                },
                onTap: busy ? null : () => _pay(entry.key),
              ),
            ),
            if (payments.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text(
                  'Latest payment: ${label(payments.first['status']?.toString())}'
                  '${payments.first['failureReason'] == null ? '' : ' · ${payments.first['failureReason']}'}',
                  style: const TextStyle(
                    fontSize: 12,
                    color: Color(0xFF6B7468),
                  ),
                ),
              ),
            const SizedBox(height: 12),
            Center(
              child: TextButton.icon(
                onPressed: busy ? null : _confirmReturnedPayment,
                icon: const Icon(Icons.refresh, size: 18),
                label: const Text('Check payment status'),
              ),
            ),
          ],
          const SizedBox(height: 16),
          Card(
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'Receipt',
                    style: theme.textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 10),
                  _amountRow(
                    'Items',
                    totals['itemsSubtotalMinor'] as num?,
                    current['currency']?.toString(),
                  ),
                  _amountRow(
                    'Delivery',
                    totals['deliveryFeeMinor'] as num?,
                    current['currency']?.toString(),
                  ),
                  _amountRow(
                    'Service fee',
                    totals['serviceFeeMinor'] as num?,
                    current['currency']?.toString(),
                  ),
                  if ((totals['discountMinor'] as num? ?? 0) > 0)
                    _amountRow(
                      'Discount',
                      -(totals['discountMinor'] as num),
                      current['currency']?.toString(),
                    ),
                  _amountRow(
                    'Tax',
                    totals['taxMinor'] as num?,
                    current['currency']?.toString(),
                  ),
                  if ((totals['tipMinor'] as num? ?? 0) > 0)
                    _amountRow(
                      'Courier tip',
                      totals['tipMinor'] as num?,
                      current['currency']?.toString(),
                    ),
                  const Divider(height: 22),
                  _amountRow(
                    'Total',
                    totals['totalMinor'] as num?,
                    current['currency']?.toString(),
                    bold: true,
                  ),
                  if (current['deliveryInstructions'] != null) ...[
                    const SizedBox(height: 10),
                    Text(
                      'Instructions: ${current['deliveryInstructions']}',
                      style: const TextStyle(
                        fontSize: 12,
                        color: Color(0xFF6B7468),
                      ),
                    ),
                  ],
                  if (current['scheduledFor'] != null) ...[
                    const SizedBox(height: 6),
                    Text(
                      'Scheduled: ${formatSchedule(DateTime.parse(current['scheduledFor'].toString()))}',
                      style: const TextStyle(
                        fontSize: 12,
                        color: Color(0xFF2E7D32),
                      ),
                    ),
                  ],
                ],
              ),
            ),
          ),
          const SizedBox(height: 16),
          if (awaitingPayment) ...[
            FilledButton.icon(
              onPressed: busy ? null : _confirmReturnedPayment,
              icon: const Icon(Icons.refresh_rounded),
              label: const Text('Check payment status'),
            ),
            TextButton(
              onPressed: () => Navigator.of(context).pop(false),
              child: const Text('Back to cart'),
            ),
          ] else
            FilledButton.icon(
              onPressed: _navigateToTracking,
              icon: const Icon(Icons.location_searching_rounded),
              label: const Text('Track your order'),
            ),
        ],
      ),
    );
  }

  Widget _amountRow(
    String title,
    num? amount,
    String? currency, {
    bool bold = false,
  }) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        children: [
          Expanded(
            child: Text(
              title,
              style: TextStyle(
                fontWeight: bold ? FontWeight.w800 : FontWeight.w400,
              ),
            ),
          ),
          Text(
            money(amount, currency),
            style: TextStyle(
              fontWeight: bold ? FontWeight.w800 : FontWeight.w400,
            ),
          ),
        ],
      ),
    );
  }
}

class LegacyOrdersScreen extends StatefulWidget {
  const LegacyOrdersScreen({super.key, required this.client});
  final ApiClient client;

  @override
  State<LegacyOrdersScreen> createState() => _LegacyOrdersScreenState();
}

class _LegacyOrdersScreenState extends State<LegacyOrdersScreen> {
  static const _ordersPath = '/v1/orders?limit=50';
  List<Map<String, dynamic>> orders = [];
  bool loading = true;
  String? error;
  StreamSubscription<String>? _readCacheSub;

  @override
  void initState() {
    super.initState();
    final cached = widget.client.readCached(_ordersPath);
    if (cached is Map && asList(cached['items']).isNotEmpty) {
      orders = asList(cached['items']);
      loading = false;
    }
    _readCacheSub = widget.client.cacheUpdates.listen(_onReadCacheUpdated);
    _load();
  }

  @override
  void dispose() {
    _readCacheSub?.cancel();
    super.dispose();
  }

  void _onReadCacheUpdated(String path) {
    if (!mounted || path != _ordersPath) return;
    final value = widget.client.readCached(path);
    if (value is! Map) return;
    final items = asList(value['items']);
    if (items.isEmpty && orders.isNotEmpty) return;
    setState(() {
      orders = items;
      loading = false;
      error = null;
    });
  }

  Future<void> _refreshOrders() async {
    widget.client.invalidateReadCache('/v1/orders');
    await _load();
  }

  Future<void> _load() async {
    setState(() {
      loading = orders.isEmpty;
      error = null;
    });
    try {
      final result = await widget.client.get(_ordersPath);
      if (!mounted) return;
      setState(() => orders = asList(asMap(result)['items']));
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return RefreshIndicator(
      onRefresh: _refreshOrders,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(20, 8, 20, 30),
        children: [
          if (error != null && error!.contains('401')) ...[
            Card(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Column(
                  children: [
                    const Icon(
                      Icons.lock_clock_outlined,
                      size: 48,
                      color: Color(0xFFE8613D),
                    ),
                    const SizedBox(height: 12),
                    const Text(
                      'Session Expired',
                      style: TextStyle(
                        fontWeight: FontWeight.w800,
                        fontSize: 18,
                      ),
                    ),
                    const SizedBox(height: 6),
                    const Text(
                      'Please sign in again to view your active orders and delivery history.',
                      textAlign: TextAlign.center,
                      style: TextStyle(color: Color(0xFF6B7468)),
                    ),
                    const SizedBox(height: 16),
                    FilledButton(
                      onPressed: () async {
                        await widget.client.signOut();
                      },
                      child: const Text('Sign in with Phone'),
                    ),
                  ],
                ),
              ),
            ),
          ] else if (error != null) ...[
            ErrorBanner(message: error!),
            const SizedBox(height: 12),
            Center(
              child: OutlinedButton(
                onPressed: _load,
                child: const Text('Try Again'),
              ),
            ),
          ],
          if (loading && orders.isEmpty)
            const Padding(
              padding: EdgeInsets.only(top: 120),
              child: ConnectingLoader(message: 'Loading orders…'),
            ),
          if (!loading && orders.isEmpty && error == null)
            const EmptyState(
              icon: Icons.receipt_long_outlined,
              title: 'No orders yet',
              message: 'Your delivery history will appear here.',
            ),
          ...orders.map(
            (order) => Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Card(
                child: ListTile(
                  contentPadding: const EdgeInsets.all(14),
                  title: Text(
                    order['merchantName']?.toString() ?? 'Merchant',
                    style: const TextStyle(fontWeight: FontWeight.w800),
                  ),
                  subtitle: Padding(
                    padding: const EdgeInsets.only(top: 5),
                    child: Text(
                      '${order['orderNumber']} · ${order['itemCount']} items\n${label(order['status']?.toString())} · ${shortDate(order['createdAt']?.toString())}',
                      style: const TextStyle(height: 1.4),
                    ),
                  ),
                  isThreeLine: true,
                  trailing: Text(
                    money(
                      order['totalMinor'] as num?,
                      order['currency']?.toString(),
                    ),
                    style: const TextStyle(fontWeight: FontWeight.w800),
                  ),
                  onTap: () async {
                    await Navigator.of(context).push(
                      MaterialPageRoute<void>(
                        builder: (_) => OrderDetailScreen(
                          client: widget.client,
                          orderId: order['id'] as String,
                        ),
                      ),
                    );
                    _load();
                  },
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class LegacyOrderDetailScreen extends StatefulWidget {
  const LegacyOrderDetailScreen({
    super.key,
    required this.client,
    required this.orderId,
  });

  final ApiClient client;
  final String orderId;

  @override
  State<LegacyOrderDetailScreen> createState() =>
      _LegacyOrderDetailScreenState();
}

class _LegacyOrderDetailScreenState extends State<LegacyOrderDetailScreen> {
  Map<String, dynamic>? order;
  Map<String, dynamic>? liveTracking;
  WebSocketChannel? _liveSocket;
  Timer? _reconnectTimer;
  int _reconnectAttempt = 0;
  bool liveConnected = false;
  bool loading = true;
  bool busy = false;
  String? error;
  StreamSubscription<String>? _readCacheSub;

  String get _orderDetailPath => '/v1/orders/${widget.orderId}';

  @override
  void initState() {
    super.initState();
    final cached = widget.client.readCached(_orderDetailPath);
    if (cached is Map && cached.isNotEmpty) {
      order = Map<String, dynamic>.from(cached);
      loading = false;
    }
    _readCacheSub = widget.client.cacheUpdates.listen((path) {
      if (!mounted || path != _orderDetailPath || busy) return;
      final value = widget.client.readCached(path);
      if (value is! Map || value.isEmpty) return;
      setState(() {
        order = Map<String, dynamic>.from(value);
        loading = false;
        error = null;
      });
    });
    _load();
    _connectLiveTracking();
  }

  Future<void> _refreshLegacyOrder() async {
    widget.client.invalidateReadCache(_orderDetailPath);
    await _load();
  }

  Future<void> _connectLiveTracking() async {
    if (!mounted || widget.client.accessToken == null) return;
    _reconnectTimer?.cancel();
    try {
      final socket = await widget.client.openTracking(widget.orderId);
      if (!mounted) {
        await socket.sink.close();
        return;
      }
      _liveSocket?.sink.close();
      _liveSocket = socket;
      _reconnectAttempt = 0;
      setState(() => liveConnected = true);
      socket.stream.listen(
        (message) {
          try {
            final decoded = jsonDecode(message.toString());
            if (decoded is Map && decoded['data'] is Map && mounted) {
              setState(() => liveTracking = asMap(decoded['data']));
            }
          } catch (_) {
            // Ignore malformed frames and keep the last good snapshot.
          }
        },
        onDone: _scheduleReconnect,
        onError: (_) => _scheduleReconnect(),
        cancelOnError: true,
      );
    } catch (_) {
      _scheduleReconnect();
    }
  }

  void _scheduleReconnect() {
    if (!mounted) return;
    setState(() => liveConnected = false);
    if (_reconnectTimer?.isActive ?? false) return;
    if (_reconnectAttempt >= 5) return;
    const delays = [2, 5, 10, 20, 30];
    final delay = delays[_reconnectAttempt.clamp(0, delays.length - 1)];
    _reconnectAttempt += 1;
    _reconnectTimer = Timer(Duration(seconds: delay), _connectLiveTracking);
  }

  @override
  void dispose() {
    _readCacheSub?.cancel();
    _reconnectTimer?.cancel();
    _liveSocket?.sink.close();
    super.dispose();
  }

  Future<void> _load() async {
    if (mounted) {
      setState(() {
        loading = order == null;
        error = null;
      });
    }
    try {
      final result = await widget.client.get(_orderDetailPath);
      if (!mounted) return;
      setState(() {
        order = asMap(result);
        error = null;
      });
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> _cancel() async {
    final reasonController = TextEditingController();
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Cancel this order?'),
        content: TextField(
          controller: reasonController,
          decoration: const InputDecoration(labelText: 'Reason'),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('Keep order'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('Cancel order'),
          ),
        ],
      ),
    );
    final reason = reasonController.text.trim();
    reasonController.dispose();
    if (confirmed != true) return;
    if (reason.length < 3) {
      setState(() => error = 'Please give a cancellation reason.');
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final result = asMap(
        await widget.client.postQueued('/v1/orders/${widget.orderId}/cancel', {
          'reason': reason,
        }),
      );
      if (!mounted) return;
      if (result['queued'] == true) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(AppLocalizations.of(context).savedOffline)),
        );
      } else {
        setState(() => order = result);
      }
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _reportIssue() async {
    String selectedCategory = 'delivery_issue';
    final messageController = TextEditingController();
    final categories = {
      'delivery_issue': 'Delivery Issue / Delay',
      'missing_item': 'Missing or Wrong Items',
      'damaged_item': 'Damaged Package',
      'payment_issue': 'Payment or Billing Question',
    };

    final submitted = await showModalBottomSheet<bool>(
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
                    'Report Delivery Issue',
                    style: Theme.of(sheetContext).textTheme.titleLarge
                        ?.copyWith(fontWeight: FontWeight.w800),
                  ),
                  const SizedBox(height: 6),
                  const Text(
                    'Select an issue category and describe what happened.',
                    style: TextStyle(color: Color(0xFF6B7468), fontSize: 13),
                  ),
                  const SizedBox(height: 14),
                  DropdownButtonFormField<String>(
                    initialValue: selectedCategory,
                    decoration: const InputDecoration(
                      labelText: 'Issue Category',
                    ),
                    items: categories.entries
                        .map(
                          (entry) => DropdownMenuItem(
                            value: entry.key,
                            child: Text(entry.value),
                          ),
                        )
                        .toList(),
                    onChanged: (val) {
                      if (val != null) {
                        setSheetState(() => selectedCategory = val);
                      }
                    },
                  ),
                  const SizedBox(height: 12),
                  TextField(
                    controller: messageController,
                    maxLines: 3,
                    decoration: const InputDecoration(
                      labelText: 'Describe the issue',
                      hintText:
                          'Provide details to help support resolve your issue…',
                    ),
                  ),
                  const SizedBox(height: 16),
                  SizedBox(
                    width: double.infinity,
                    child: FilledButton(
                      onPressed: () => Navigator.pop(sheetContext, true),
                      child: const Text('Submit Ticket'),
                    ),
                  ),
                ],
              ),
            );
          },
        );
      },
    );

    if (submitted == true && mounted) {
      final msg = messageController.text.trim();
      messageController.dispose();
      if (msg.isEmpty) return;
      setState(() => busy = true);
      try {
        await widget.client.post('/v1/support/tickets', {
          'subject': 'Issue report for order ${order?['orderNumber'] ?? ''}',
          'category': selectedCategory,
          'orderId': widget.orderId,
          'priority': 'NORMAL',
          'message': msg,
        });
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Support ticket created. Our team will review your report.',
            ),
          ),
        );
      } catch (cause) {
        if (!mounted) return;
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      } finally {
        if (mounted) setState(() => busy = false);
      }
    }
  }

  Future<void> _openChat() async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => OrderChatScreen(
          client: widget.client,
          orderId: widget.orderId,
          title: 'Order chat',
          subtitle: order?['orderNumber']?.toString(),
          channel: 'courier',
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(title: Text(order?['orderNumber']?.toString() ?? 'Order')),
      body: loading
          ? ConnectingLoader(message: 'Loading order…', onRetry: _load)
          : order == null
          ? Padding(
              padding: const EdgeInsets.all(20),
              child: ErrorBanner(message: error ?? 'Order not found'),
            )
          : RefreshIndicator(
              onRefresh: _refreshLegacyOrder,
              child: ListView(
                physics: const AlwaysScrollableScrollPhysics(),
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
                          Text(
                            order!['merchant'] is Map
                                ? asMap(
                                        order!['merchant'],
                                      )['displayName']?.toString() ??
                                      ''
                                : '',
                            style: theme.textTheme.titleLarge?.copyWith(
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                          const SizedBox(height: 6),
                          Text(
                            '${label(order!['status']?.toString())} · ${label(order!['paymentStatus']?.toString())}',
                            style: theme.textTheme.bodyMedium?.copyWith(
                              color: const Color(0xFF6B7468),
                            ),
                          ),
                          if (order!['deliveryCode'] != null) ...[
                            const SizedBox(height: 14),
                            Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 14,
                                vertical: 10,
                              ),
                              decoration: BoxDecoration(
                                color: const Color(0xFFF0EAD9),
                                borderRadius: BorderRadius.circular(10),
                              ),
                              child: Text(
                                'Delivery code: ${order!['deliveryCode']}',
                                style: const TextStyle(
                                  fontWeight: FontWeight.w800,
                                  letterSpacing: 1.2,
                                ),
                              ),
                            ),
                          ],
                        ],
                      ),
                    ),
                  ),
                  if (liveTracking != null) ...[
                    const SizedBox(height: 14),
                    LegacyTrackingCard(
                      tracking: liveTracking!,
                      connected: liveConnected,
                    ),
                  ],
                  const SizedBox(height: 14),
                  Text(
                    'Items',
                    style: theme.textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 8),
                  ...asList(order!['items']).map(
                    (item) => Padding(
                      padding: const EdgeInsets.symmetric(vertical: 4),
                      child: Row(
                        children: [
                          Expanded(
                            child: Text(
                              '${item['quantity']} × ${item['displayName']}',
                            ),
                          ),
                          Text(
                            money(
                              item['lineTotalMinor'] as num?,
                              order!['currency']?.toString(),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  const Divider(height: 28),
                  ..._totals(order!),
                  const SizedBox(height: 18),
                  Text(
                    'Timeline',
                    style: theme.textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 8),
                  ...asList(order!['timeline']).map(
                    (event) => Padding(
                      padding: const EdgeInsets.symmetric(vertical: 4),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          const Padding(
                            padding: EdgeInsets.only(top: 4),
                            child: Icon(
                              Icons.circle,
                              size: 8,
                              color: Color(0xFFE8613D),
                            ),
                          ),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              '${label(event['toStatus']?.toString())} · ${shortDate(event['createdAt']?.toString())}',
                              style: const TextStyle(fontSize: 13),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                  const SizedBox(height: 16),
                  Row(
                    children: [
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: busy ? null : _openChat,
                          icon: const Icon(Icons.chat_outlined, size: 18),
                          label: const Text('Contact Courier'),
                        ),
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: busy ? null : _reportIssue,
                          icon: const Icon(
                            Icons.report_problem_outlined,
                            size: 18,
                          ),
                          label: const Text('Report Issue'),
                        ),
                      ),
                    ],
                  ),
                  if (asMap(order!['capabilities'])['canCancel'] == true) ...[
                    const SizedBox(height: 10),
                    SizedBox(
                      width: double.infinity,
                      child: OutlinedButton(
                        onPressed: busy ? null : _cancel,
                        style: OutlinedButton.styleFrom(
                          foregroundColor: const Color(0xFFA63A32),
                        ),
                        child: const Text('Cancel order'),
                      ),
                    ),
                  ],
                ],
              ),
            ),
    );
  }

  List<Widget> _totals(Map<String, dynamic> detail) {
    final totals = asMap(detail['totals']);
    final currency = detail['currency']?.toString();
    Widget row(String title, num? amount, {bool bold = false}) => Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Row(
        children: [
          Expanded(
            child: Text(
              title,
              style: TextStyle(
                fontWeight: bold ? FontWeight.w800 : FontWeight.w400,
              ),
            ),
          ),
          Text(
            money(amount, currency),
            style: TextStyle(
              fontWeight: bold ? FontWeight.w800 : FontWeight.w400,
            ),
          ),
        ],
      ),
    );
    return [
      row('Items', totals['itemsSubtotalMinor'] as num?),
      row('Delivery', totals['deliveryFeeMinor'] as num?),
      row('Service fee', totals['serviceFeeMinor'] as num?),
      row('Tax', totals['taxMinor'] as num?),
      row('Tip', totals['tipMinor'] as num?),
      row('Total', totals['totalMinor'] as num?, bold: true),
    ];
  }
}

class LegacyTrackingCard extends StatelessWidget {
  const LegacyTrackingCard({
    super.key,
    required this.tracking,
    required this.connected,
  });

  final Map<String, dynamic> tracking;
  final bool connected;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final courier = asMap(tracking['courier']);
    final location = asMap(courier['location']);
    final distance = courier['distanceToDestinationMeters'] as num?;
    final eta = courier['etaMinutes'] as num?;
    final destination = asMap(tracking['destination']);
    final active = tracking['liveTrackingEnabled'] == true;
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(18),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(Icons.near_me_outlined, size: 20),
                const SizedBox(width: 8),
                Text(
                  'Live delivery',
                  style: theme.textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const Spacer(),
                Container(
                  width: 8,
                  height: 8,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: connected
                        ? const Color(0xFF2F6B4F)
                        : const Color(0xFFA63A32),
                  ),
                ),
                const SizedBox(width: 6),
                Text(
                  connected ? 'Live' : 'Reconnecting',
                  style: theme.textTheme.labelSmall,
                ),
              ],
            ),
            const SizedBox(height: 10),
            Text(
              label(tracking['status']?.toString()),
              style: const TextStyle(fontWeight: FontWeight.w700),
            ),
            if (courier['displayName'] != null) ...[
              const SizedBox(height: 6),
              Text('Courier: ${courier['displayName']}'),
            ],
            if (courier['vehicleType'] != null)
              Text('Vehicle: ${label(courier['vehicleType']?.toString())}'),
            if (distance != null || eta != null) ...[
              const SizedBox(height: 8),
              Text(
                [
                  if (distance != null)
                    '${(distance / 1000).toStringAsFixed(1)} km away',
                  if (eta != null) 'about $eta min',
                ].join(' · '),
              ),
            ],
            if (location['lastSeenAt'] != null) ...[
              const SizedBox(height: 4),
              Text(
                'Location updated ${shortDate(location['lastSeenAt']?.toString())}',
                style: theme.textTheme.labelSmall,
              ),
            ],
            if (destination['latitude'] != null &&
                destination['longitude'] != null) ...[
              const SizedBox(height: 4),
              Text(
                'Destination: ${(destination['latitude'] as num).toStringAsFixed(5)}, ${(destination['longitude'] as num).toStringAsFixed(5)}',
                style: theme.textTheme.labelSmall,
              ),
            ],
            if (!active) ...[
              const SizedBox(height: 8),
              Text(
                'Live location is paused for this order.',
                style: theme.textTheme.labelSmall,
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _CartHint extends StatelessWidget {
  const _CartHint({required this.icon, required this.label});

  final IconData icon;
  final String label;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
      decoration: BoxDecoration(
        color: const Color(0xFFF4F0E8),
        borderRadius: BorderRadius.circular(10),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 13, color: const Color(0xFF6B7468)),
          const SizedBox(width: 5),
          Text(
            label,
            style: const TextStyle(fontSize: 11, fontWeight: FontWeight.w700),
          ),
        ],
      ),
    );
  }
}

class EmptyState extends StatelessWidget {
  const EmptyState({
    super.key,
    required this.icon,
    required this.title,
    required this.message,
    this.action,
  });

  final IconData icon;
  final String title;
  final String message;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 56, horizontal: 24),
      child: Column(
        children: [
          Container(
            width: 84,
            height: 84,
            decoration: BoxDecoration(
              color: scheme.surfaceContainerHighest,
              shape: BoxShape.circle,
            ),
            child: Icon(icon, size: 40, color: scheme.onSurfaceVariant),
          ),
          const SizedBox(height: 16),
          Text(
            title,
            textAlign: TextAlign.center,
            style: theme.textTheme.titleMedium?.copyWith(
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 6),
          ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: Text(
              message,
              textAlign: TextAlign.center,
              style: theme.textTheme.bodySmall?.copyWith(
                color: scheme.onSurfaceVariant,
                height: 1.4,
              ),
            ),
          ),
          if (action != null) ...[const SizedBox(height: 16), action!],
        ],
      ),
    );
  }
}

class SkeletonBox extends StatefulWidget {
  const SkeletonBox({
    super.key,
    required this.width,
    required this.height,
    this.borderRadius = 12.0,
  });

  final double width;
  final double height;
  final double borderRadius;

  @override
  State<SkeletonBox> createState() => _SkeletonBoxState();
}

class _SkeletonBoxState extends State<SkeletonBox>
    with SingleTickerProviderStateMixin {
  late final AnimationController _controller;
  late final Animation<double> _animation;

  @override
  void initState() {
    super.initState();
    _controller = AnimationController(
      vsync: this,
      duration: const Duration(milliseconds: 1000),
    )..repeat(reverse: true);
    _animation = Tween<double>(begin: 0.35, end: 0.75).animate(_controller);
  }

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _animation,
      builder: (context, _) {
        return Container(
          width: widget.width,
          height: widget.height,
          decoration: BoxDecoration(
            color: Theme.of(context)
                .colorScheme
                .onSurface
                .withValues(alpha: 0.06 + (_animation.value * 0.08)),
            borderRadius: BorderRadius.circular(widget.borderRadius),
          ),
        );
      },
    );
  }
}

class MerchantCardSkeleton extends StatelessWidget {
  const MerchantCardSkeleton({super.key});

  @override
  Widget build(BuildContext context) {
    return const AppListLoading(itemCount: 1);
  }
}

/// Shared skeleton state for paged and searchable lists.
class AppListLoading extends StatelessWidget {
  const AppListLoading({super.key, this.itemCount = 3});

  final int itemCount;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      label: 'Loading items',
      liveRegion: true,
      child: Column(
        children: List.generate(
          itemCount,
          (index) => Card(
            key: ValueKey('list-loading-$index'),
            margin: const EdgeInsets.only(bottom: 12),
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Row(
                children: [
                  const SkeletonBox(width: 56, height: 56, borderRadius: 14),
                  const SizedBox(width: 14),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        SkeletonBox(
                          width: 135 + (index.isOdd ? 0 : 20),
                          height: 15,
                        ),
                        const SizedBox(height: 9),
                        const SkeletonBox(width: 110, height: 12),
                        const SizedBox(height: 9),
                        const SkeletonBox(width: 82, height: 12),
                      ],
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

class AppNetworkImage extends StatelessWidget {
  const AppNetworkImage({
    super.key,
    required this.url,
    required this.fallback,
    this.fit = BoxFit.cover,
    this.cacheWidth,
  });

  final String? url;
  final Widget fallback;
  final BoxFit fit;
  final int? cacheWidth;

  @override
  Widget build(BuildContext context) {
    final value = resolveMediaUrl(url);
    if (value == null) return fallback;
    final targetWidth =
        cacheWidth != null && cacheWidth! > 720 ? 1440 : 720;
    return CachedAppImage(
      url: value,
      fallback: fallback,
      fit: fit,
      cacheWidth: cacheWidth,
      defaultTargetWidth: targetWidth,
      filterQuality: FilterQuality.low,
      useBlurPlaceholder: false,
    );
  }
}

/// Small connectivity banner: hidden while online, compact amber/red strip when
/// reconnecting or offline so cached content stays visible and browsable.
class ConnectionStatusBadge extends StatelessWidget {
  const ConnectionStatusBadge({super.key, required this.client});

  final ApiClient client;

  @override
  Widget build(BuildContext context) {
    return ValueListenableBuilder<ConnectionStateLabel>(
      valueListenable: client.connectionState,
      builder: (context, state, _) {
        final showConnecting =
            state == ConnectionStateLabel.connecting && client.offline;
        if (state == ConnectionStateLabel.connected && !showConnecting) {
          return const SizedBox.shrink();
        }
        final disconnected = state == ConnectionStateLabel.disconnected;
        final color = disconnected
            ? const Color(0xFFB3261E)
            : const Color(0xFFC98A1E);
        final label = disconnected
            ? 'Offline — showing saved content'
            : 'Reconnecting…';
        return Container(
          width: double.infinity,
          color: color,
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
          child: Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(
                disconnected ? Icons.wifi_off_rounded : Icons.sync_rounded,
                size: 12,
                color: Colors.white,
              ),
              const SizedBox(width: 6),
              Text(
                label,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  color: Colors.white,
                  fontSize: 11,
                  fontWeight: FontWeight.w700,
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}


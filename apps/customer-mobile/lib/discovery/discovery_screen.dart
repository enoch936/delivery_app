import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../account/address_book_screen.dart';
import '../design/floating_bars.dart';
import '../design/motion.dart';
import '../design/tokens.dart';
import '../main.dart';
import '../account/account_screen.dart';

const Map<String, IconData> discoveryCategoryIcons = <String, IconData>{
  'restaurant': Icons.restaurant_rounded,
  'grocery': Icons.local_grocery_store_rounded,
  'retail': Icons.shopping_bag_rounded,
  'pharmacy': Icons.local_pharmacy_rounded,
  'parcel': Icons.inventory_2_rounded,
  'courier': Icons.delivery_dining_rounded,
};

IconData discoveryCategoryIcon(String? slug) =>
    discoveryCategoryIcons[slug] ?? Icons.storefront_rounded;

String? toggleDiscoveryCategory(String? selected, String? slug) =>
    selected == slug ? null : slug;

class DiscoveryScreen extends StatefulWidget {
  const DiscoveryScreen({
    super.key,
    required this.client,
    this.sharedData,
    this.initialCategorySlug,
  });

  final ApiClient client;
  final DiscoverySharedData? sharedData;
  final String? initialCategorySlug;

  @override
  State<DiscoveryScreen> createState() => _DiscoveryScreenState();
}

/// Shares the discovery payload between Home and Discover so the app makes
/// one request for recommendations, featured businesses, and nearby businesses.
class DiscoverySharedData extends ChangeNotifier {
  static const locations = <String, List<double>>{
    'Bole, Addis Ababa': [9.0110, 38.7865],
    'Kazanchis, Addis Ababa': [9.0186, 38.7801],
    'CMC, Addis Ababa': [9.0269, 38.7991],
    'Sarbet, Addis Ababa': [9.0083, 38.7712],
    'Old Airport, Addis Ababa': [8.9972, 38.7889],
    'Piassa, Addis Ababa': [9.0340, 38.7590],
    'Megenagna, Addis Ababa': [9.0148, 38.7661],
  };

  DiscoverySharedData._(this.client, this.latitude, this.longitude)
    : homePath = _homePath(latitude, longitude),
      nearbyPath = _nearbyPath(latitude, longitude) {
    _cacheSub = client.cacheUpdates.listen(_onCachePathUpdated);
  }

  StreamSubscription<String>? _cacheSub;

  factory DiscoverySharedData.forClient(ApiClient client) {
    final storedLocation = client.storage.selectedLocation;
    final fallback = locations[storedLocation] ?? locations.values.first;
    return DiscoverySharedData._(
      client,
      client.storage.selectedLatitude ?? fallback.first,
      client.storage.selectedLongitude ?? fallback.last,
    );
  }

  final ApiClient client;
  final double latitude;
  final double longitude;

  LocalFeedCache get diskCache => LocalFeedCache(
    backend: sharedListCacheBackend,
    scopeId: client.session?.user['id']?.toString() ?? 'anon',
  );

  void hydrateFromDisk() {
    final readHome = client.readCached(homePath);
    final cachedHome = readHome is Map
        ? readHome
        : diskCache.readValue('discovery.home.$homePath');
    if (cachedHome is Map) {
      final map = asMap(cachedHome);
      if (map.isNotEmpty) {
        _homeCache[homePath] = map;
        home = map;
      }
    }
    final readNearby = client.readCached(nearbyPath);
    final cachedNearby = readNearby is Map
        ? readNearby
        : diskCache.readValue('discovery.nearby.$nearbyPath');
    if (cachedNearby is Map) {
      final map = asMap(cachedNearby);
      _nearbyCache[nearbyPath] = map;
      nearby = asList(map['items']);
    }
  }

  final Map<String, Future<Map<String, dynamic>>> _homeRequests = {};
  final Map<String, Future<Map<String, dynamic>>> _nearbyRequests = {};
  final Map<String, Map<String, dynamic>> _homeCache = {};
  final Map<String, Map<String, dynamic>> _nearbyCache = {};
  bool _disposed = false;

  String homePath;
  String nearbyPath;
  Map<String, dynamic> home = {};
  List<Map<String, dynamic>> nearby = [];

  static String _homePath(double latitude, double longitude) =>
      '/v1/discovery/home?lat=$latitude&lng=$longitude';

  static String _nearbyPath(double latitude, double longitude) =>
      '/v1/merchants?sort=recommended&lat=$latitude&lng=$longitude';

  String homePathFor(double latitude, double longitude) =>
      _homePath(latitude, longitude);

  String nearbyPathFor(double latitude, double longitude) =>
      _nearbyPath(latitude, longitude);

  void _onCachePathUpdated(String path) {
    if (_disposed) return;
    if (path == homePath || _homeCache.containsKey(path)) {
      final value = client.readCached(path);
      if (value is Map) {
        final map = asMap(value);
        if (map.isNotEmpty) {
          _homeCache[path] = map;
          unawaited(diskCache.saveValue('discovery.home.$path', map));
          if (path == homePath) home = map;
        }
      }
    }
    if (path == nearbyPath || _nearbyCache.containsKey(path)) {
      final value = client.readCached(path);
      if (value is Map) {
        final map = asMap(value);
        _nearbyCache[path] = map;
        unawaited(diskCache.saveValue('discovery.nearby.$path', map));
        if (path == nearbyPath) nearby = asList(map['items']);
      }
    }
    if (!_disposed) notifyListeners();
  }

  Future<Map<String, dynamic>> loadHome(String path, {bool refresh = false}) {
    _selectPaths(home: path);
    if (refresh) client.invalidateReadCache(path);
    final cached = _homeCache[path];
    // Test doubles overriding `get` do not populate `readCached`; keep their
    // memoized behavior while real clients route through SWR-enabled `get`.
    if (!refresh && cached != null && client.readCached(path) == null) {
      return Future.value(cached);
    }
    final pending = _homeRequests[path];
    if (pending != null) return pending;
    final request = client.get(path).then((value) => asMap(value)).then((
      value,
    ) {
      if (value.isNotEmpty) {
        _homeCache[path] = value;
        if (!_disposed) {
          unawaited(diskCache.saveValue('discovery.home.$path', value));
        }
      }
      if (!_disposed && homePath == path && value.isNotEmpty) {
        home = value;
        notifyListeners();
      }
      return value;
    });
    _homeRequests[path] = request;
    unawaited(
      request.then<void>(
        (_) {
          _homeRequests.remove(path);
        },
        onError: (Object _) {
          _homeRequests.remove(path);
        },
      ),
    );
    return request;
  }

  Future<Map<String, dynamic>> loadNearby(String path, {bool refresh = false}) {
    _selectPaths(nearby: path);
    if (refresh) client.invalidateReadCache(path);
    final cached = _nearbyCache[path];
    if (!refresh && cached != null && client.readCached(path) == null) {
      return Future.value(cached);
    }
    final pending = _nearbyRequests[path];
    if (pending != null) return pending;
    final request = client.get(path).then((value) => asMap(value)).then((
      value,
    ) {
      _nearbyCache[path] = value;
      if (!_disposed) {
        unawaited(diskCache.saveValue('discovery.nearby.$path', value));
      }
      if (!_disposed && nearbyPath == path) {
        nearby = asList(value['items']);
        notifyListeners();
      }
      return value;
    });
    _nearbyRequests[path] = request;
    unawaited(
      request.then<void>(
        (_) {
          _nearbyRequests.remove(path);
        },
        onError: (Object _) {
          _nearbyRequests.remove(path);
        },
      ),
    );
    return request;
  }

  void _selectPaths({String? home, String? nearby}) {
    var changed = false;
    if (home != null && homePath != home) {
      homePath = home;
      final readHome = client.readCached(home);
      this.home = _homeCache[home] ??
          (readHome is Map ? asMap(readHome) : <String, dynamic>{});
      changed = true;
    }
    if (nearby != null && nearbyPath != nearby) {
      nearbyPath = nearby;
      final readNearby = client.readCached(nearby);
      final next = _nearbyCache[nearby] ??
          (readNearby is Map ? asMap(readNearby) : null);
      if (next != null) _nearbyCache[nearby] = next;
      this.nearby = asList(next?['items']);
      changed = true;
    }
    if (changed && !_disposed) notifyListeners();
  }

  Future<void> refreshAll() async {
    _homeCache.clear();
    _nearbyCache.clear();
    client.invalidateReadCache('/v1/discovery');
    client.invalidateReadCache('/v1/merchants');
    await Future.wait([
      loadHome(homePath, refresh: true),
      loadNearby(nearbyPath, refresh: true),
    ]);
  }

  @override
  void dispose() {
    _disposed = true;
    _cacheSub?.cancel();
    super.dispose();
  }
}

class _DiscoveryScreenState extends State<DiscoveryScreen> {
  late final DiscoverySharedData _sharedData;
  late final bool _ownsSharedData;
  final searchController = TextEditingController();
  final ValueNotifier<String> _browseFilter = ValueNotifier('for_you');

  Map<String, dynamic> home = <String, dynamic>{};
  List<Map<String, dynamic>> merchants = [];
  List<Map<String, dynamic>> categories = [];
  List<Map<String, dynamic>> recentlyOrdered = [];
  List<Map<String, dynamic>> communityPosts = [];
  List<Map<String, dynamic>> communityTrending = [];
  Map<String, dynamic> searchResult = <String, dynamic>{};

  Set<String> favorites = {};
  List<String> recentSearches = [];
  List<Map<String, dynamic>> suggestions = [];
  String location = 'Bole, Addis Ababa';
  String? selectedCategory;
  String? selectedBusinessKind;
  String searchType = 'all';
  String sort = 'recommended';
  bool openNow = false;
  bool favoritesOnly = false;
  bool loading = true;
  bool loadingList = false;
  bool searching = false;
  String viewMode = 'business'; // business | product
  String? selectedProductCategory;
  String productSort = 'recommended';
  List<Map<String, dynamic>> productCategories = [];
  List<Map<String, dynamic>> products = [];
  bool loadingProducts = false;
  bool loadingMoreProducts = false;
  String? productError;
  int productTotal = 0;
  static const _viewModePrefKey = 'discovery.viewMode';
  static const _productCategoryPrefKey = 'discovery.productCategory';
  String? error;
  String? searchError;
  int _searchGeneration = 0;
  int _suggestionGeneration = 0;
  int _feedGeneration = 0;
  int _listGeneration = 0;
  int merchantTotal = 0;
  bool searchLoading = false;
  bool citywideMode = false;
  bool nearbyView = false;
  bool loadingCommunityPicks = false;
  bool _refreshFailed = false;
  bool _recordedFirstContent = false;
  double? _latitude;
  double? _longitude;

  Timer? _debounce;
  static const _locations = DiscoverySharedData.locations;

  static const _businessKinds = <(String, String, IconData)>[
    ('restaurant', 'Food', Icons.restaurant_rounded),
    ('grocery', 'Grocery', Icons.local_grocery_store_rounded),
    ('retail', 'Retail', Icons.shopping_bag_rounded),
    ('pharmacy', 'Pharmacy', Icons.local_pharmacy_rounded),
    ('electronics', 'Electronics', Icons.devices_rounded),
    ('fashion', 'Fashion', Icons.checkroom_rounded),
    ('industrial', 'Industrial', Icons.factory_outlined),
    ('agriculture', 'Agriculture', Icons.agriculture_rounded),
    ('wholesale', 'Wholesale', Icons.inventory_2_rounded),
    ('services', 'Services', Icons.home_repair_service_rounded),
    ('logistics', 'Logistics', Icons.local_shipping_rounded),
    ('hotel', 'Hotels', Icons.hotel_rounded),
    ('guest_house', 'Guest houses', Icons.bed_rounded),
    ('pension', 'Pensions', Icons.house_rounded),
    ('individual_seller', 'Independent', Icons.storefront_rounded),
    ('other', 'Other', Icons.more_horiz_rounded),
  ];

  double get latitude => _latitude ?? _locations[location]?.first ?? 9.0110;
  double get longitude => _longitude ?? _locations[location]?.last ?? 38.7865;
  String get browseFilter => _browseFilter.value;

  @override
  void initState() {
    super.initState();
    _ownsSharedData = widget.sharedData == null;
    _sharedData =
        widget.sharedData ?? DiscoverySharedData.forClient(widget.client);
    selectedCategory = widget.initialCategorySlug;
    favorites = widget.client.storage.favoriteMerchantIds.toSet();
    recentSearches = widget.client.storage.recentSearches;
    location = widget.client.storage.selectedLocation;
    _latitude = widget.client.storage.selectedLatitude;
    _longitude = widget.client.storage.selectedLongitude;
    _sharedData.hydrateFromDisk();
    if (_sharedData.home.isNotEmpty) home = _sharedData.home;
    if (_sharedData.nearby.isNotEmpty) merchants = _sharedData.nearby;
    _hydrateFromCache();
    _sharedData.addListener(_onSharedDataChanged);
    _cacheSub = widget.client.cacheUpdates.listen(_onReadCacheUpdated);
    unawaited(_restoreViewPrefs().then((_) {
      if (!mounted) return;
      _bootstrap();
      unawaited(_loadProductCategories());
      if (viewMode == 'product') unawaited(_loadProducts());
    }));
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) unawaited(_loadCommunityPicks());
    });
  }

  LocalFeedCache get _listCache => LocalFeedCache(
    backend: sharedListCacheBackend,
    scopeId: widget.client.session?.user['id']?.toString() ?? 'anon',
  );

  void _hydrateFromCache() {
    final diskHome = _listCache.readValue(
      'discovery.home.${_sharedData.homePathFor(latitude, longitude)}',
    );
    final diskMerchants = _listCache.readValue(
      'discovery.nearby.${_sharedData.nearbyPathFor(latitude, longitude)}',
    );
    final cachedFeed = asMap(
      diskHome is Map
          ? diskHome
          : widget.client.storage.readCachedResponse(
              _sharedData.homePathFor(latitude, longitude),
            ),
    );
    final cachedMerchants = asMap(
      diskMerchants is Map
          ? diskMerchants
          : widget.client.storage.readCachedResponse(
              '/v1/merchants?${_merchantQuery()}',
            ),
    );
    final diskPosts = _listCache.readValue('discovery.communityPosts');
    final diskTrending = _listCache.readValue('discovery.communityTrending');
    if (diskPosts is List) communityPosts = asList(diskPosts);
    if (diskTrending is List) communityTrending = asList(diskTrending);

    if (cachedFeed.isNotEmpty || cachedMerchants.isNotEmpty) {
      home = cachedFeed.isNotEmpty ? cachedFeed : home;
      categories = asList(home['categories']);
      recentlyOrdered = asList(home['recentlyOrdered']);
      final items = asList(cachedMerchants['items']);
      if (items.isNotEmpty) {
        merchants = items;
        merchantTotal =
            (cachedMerchants['total'] as num?)?.toInt() ?? items.length;
      }
    }
    loading = home.isEmpty && merchants.isEmpty;
    if (!loading) {
      _noteContent(fromCache: true);
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) PerfMonitor.instance.recordFirstContent(fromCache: true);
      });
    }
  }

  void _noteContent({required bool fromCache}) {
    if (_recordedFirstContent) {
      PerfMonitor.instance.recordFeedRefresh(servedFromCache: fromCache);
      return;
    }
    _recordedFirstContent = true;
    if (!fromCache) PerfMonitor.instance.recordFirstContent(fromCache: false);
  }

  Widget _offlineBanner() {
    if (!_refreshFailed) {
      return ValueListenableBuilder<ConnectionStateLabel>(
        valueListenable: widget.client.connectionState,
        builder: (context, state, _) {
          if (state != ConnectionStateLabel.disconnected ||
              !widget.client.offline) {
            return const SizedBox.shrink();
          }
          return _staleChip('Offline — showing saved businesses');
        },
      );
    }
    return ValueListenableBuilder<ConnectionStateLabel>(
      valueListenable: widget.client.connectionState,
      builder: (context, state, _) {
        return _staleChip(
          state == ConnectionStateLabel.disconnected || widget.client.offline
              ? 'Offline — showing saved businesses'
              : 'Showing saved results — pull to retry',
        );
      },
    );
  }

  Widget _staleChip(String label) {
    return Padding(
      padding: const EdgeInsets.only(top: AppSpace.x2),
      child: Align(
        alignment: Alignment.centerLeft,
        child: Container(
          padding: const EdgeInsets.symmetric(
            horizontal: AppSpace.x2,
            vertical: AppSpace.x1,
          ),
          decoration: BoxDecoration(
            color: Theme.of(context).colorScheme.primaryContainer,
            borderRadius: BorderRadius.circular(999),
            border: Border.all(color: AppColors.primary(context)),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(
                Icons.wifi_off_rounded,
                size: 13,
                color: AppColors.muted(context),
              ),
              SizedBox(width: 5),
              Text(
                label,
                style: AppTextStyles.metadata(context).copyWith(
                  fontSize: 11,
                  fontWeight: FontWeight.w700,
                  color: AppColors.muted(context),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  StreamSubscription<String>? _cacheSub;

  @override
  void dispose() {
    _cacheSub?.cancel();
    _sharedData.removeListener(_onSharedDataChanged);
    if (_ownsSharedData) _sharedData.dispose();
    searchController.dispose();
    _browseFilter.dispose();
    _debounce?.cancel();
    super.dispose();
  }

  void _onSharedDataChanged() {
    if (!mounted) return;
    final nextHome = _sharedData.home;
    final canApplyNearby = sort == 'recommended' &&
        selectedCategory == null &&
        selectedBusinessKind == null &&
        !openNow &&
        !favoritesOnly &&
        searchController.text.trim().isEmpty;
    setState(() {
      if (nextHome.isNotEmpty) {
        home = nextHome;
        categories = asList(nextHome['categories']);
        recentlyOrdered = asList(nextHome['recentlyOrdered']);
        loading = false;
      }
      if (canApplyNearby && _sharedData.nearby.isNotEmpty) {
        merchants = mergeFeedItemsInPlace(merchants, _sharedData.nearby);
        merchantTotal = merchants.length > merchantTotal
            ? merchants.length
            : merchantTotal;
      }
    });
  }

  /// Applies background SWR updates for product/merchant/category queries.
  /// Reads only `readCached` (never calls `get`), so this can never loop.
  void _onReadCacheUpdated(String path) {
    if (!mounted || searchController.text.trim().isNotEmpty) return;
    if (path == '/v1/catalog-categories') {
      final cached = widget.client.readCached(path);
      if (cached == null) return;
      final items = asList(asMap(cached)['items']);
      setState(() => productCategories = items);
      return;
    }
    if (path.startsWith('/v1/discovery/products?')) {
      if (path != '/v1/discovery/products?${_productQuery()}&offset=0') return;
      final cached = widget.client.readCached(path);
      if (cached == null) return;
      final payload = asMap(cached);
      final next = asList(payload['items']);
      setState(() {
        products = next;
        productTotal = (payload['total'] as num?)?.toInt() ?? next.length;
      });
      return;
    }
    if (path.startsWith('/v1/merchants?')) {
      final expected =
          '/v1/merchants?${_merchantQuery(withLocation: !citywideMode)}&offset=0';
      if (path != expected) return;
      final cached = widget.client.readCached(path);
      if (cached == null) return;
      final payload = asMap(cached);
      final next = asList(payload['items']);
      if (next.isEmpty) return;
      setState(() {
        merchants = mergeFeedItemsInPlace(merchants, next);
        merchantTotal = (payload['total'] as num?)?.toInt() ?? merchants.length;
      });
    }
  }

  Future<void> _restoreViewPrefs() async {
    final prefs = await SharedPreferences.getInstance();
    final mode = prefs.getString(_viewModePrefKey);
    final cat = prefs.getString(_productCategoryPrefKey);
    if (!mounted) return;
    setState(() {
      if (mode == 'business' || mode == 'product') viewMode = mode!;
      selectedProductCategory = (cat == null || cat.isEmpty) ? null : cat;
    });
  }

  Future<void> _persistViewPrefs() async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.setString(_viewModePrefKey, viewMode);
    if (selectedProductCategory == null || selectedProductCategory!.isEmpty) {
      await prefs.remove(_productCategoryPrefKey);
    } else {
      await prefs.setString(_productCategoryPrefKey, selectedProductCategory!);
    }
  }

  Future<void> _bootstrap({bool refreshDiscovery = false}) async {
    final generation = ++_feedGeneration;
    final listGeneration = ++_listGeneration;
    final hasContent = home.isNotEmpty || merchants.isNotEmpty;
    setState(() {
      loading = !hasContent;
      error = null;
      _refreshFailed = false;
    });
    try {
      Future<dynamic> safeGet(String path) => widget.client
          .getWithOptions(
            path,
            maxAttempts: hasContent ? 1 : 2,
            timeout: Duration(seconds: hasContent ? 12 : 20),
          )
          .catchError((_) => <String, dynamic>{});
      final results = await Future.wait<dynamic>([
        _sharedData
            .loadHome(
              _sharedData.homePathFor(latitude, longitude),
              refresh: refreshDiscovery,
            )
            .catchError((_) => <String, dynamic>{}),
        _sharedData
            .loadNearby(
              _sharedData.nearbyPathFor(latitude, longitude),
              refresh: refreshDiscovery,
            )
            .catchError((_) => <String, dynamic>{}),
      ]);
      var feed = asMap(results[0]);
      var merchantPayload = asMap(results[1]);
      var usedCitywide = false;
      if (_feedIsEmpty(feed) && _listIsEmpty(merchantPayload)) {
        if (!mounted || generation != _feedGeneration) return;
        final cityResults = await Future.wait<dynamic>([
          _sharedData
              .loadHome('/v1/discovery/home')
              .catchError((_) => <String, dynamic>{}),
          safeGet('/v1/merchants?${_merchantQuery(withLocation: false)}'),
        ]);
        final cityFeed = asMap(cityResults[0]);
        final cityMerchants = asMap(cityResults[1]);
        if (!_feedIsEmpty(cityFeed) || !_listIsEmpty(cityMerchants)) {
          feed = cityFeed;
          merchantPayload = cityMerchants;
          usedCitywide = true;
        }
      }
      if (!mounted || generation != _feedGeneration) return;
      if (_feedIsEmpty(feed) && _listIsEmpty(merchantPayload) && !hasContent) {
        throw StateError('Could not load the home feed.');
      }
      final gotFresh = !_feedIsEmpty(feed) || !_listIsEmpty(merchantPayload);
      if (gotFresh && mounted && generation == _feedGeneration) {
        setState(() {
          if (!_feedIsEmpty(feed)) {
            home = feed;
            categories = asList(feed['categories']);
            recentlyOrdered = asList(feed['recentlyOrdered']);
          }
          if (listGeneration == _listGeneration &&
              !_listIsEmpty(merchantPayload)) {
            final nextItems = asList(merchantPayload['items']);
            if (merchants.isNotEmpty && !appendDiffersSort()) {
              merchants = mergeFeedItemsInPlace(merchants, nextItems);
            } else {
              merchants = nextItems;
            }
            merchantTotal =
                (merchantPayload['total'] as num?)?.toInt() ?? merchants.length;
          }
          if (listGeneration == _listGeneration) citywideMode = usedCitywide;
          loading = false;
          _refreshFailed = widget.client.offline;
        });
        _noteContent(fromCache: widget.client.offline);
      } else if (!gotFresh &&
          mounted &&
          generation == _feedGeneration &&
          hasContent) {
        setState(() {
          _refreshFailed = true;
          loading = false;
        });
      }
      unawaited(_loadAccountExtras(generation));
    } catch (cause) {
      if (mounted && generation == _feedGeneration) {
        if (!hasContent) {
          setState(() => error = cause.toString());
        } else {
          setState(() => _refreshFailed = true);
        }
      }
    } finally {
      if (mounted && generation == _feedGeneration) {
        setState(() => loading = false);
      }
    }
  }

  Future<void> _loadAccountExtras(int generation) async {
    if (widget.client.session == null) return;
    Future<dynamic> safeGet(String path) =>
        widget.client.get(path).catchError((_) => <String, dynamic>{});
    final extras = await Future.wait<dynamic>([
      safeGet('/v1/favorites?lat=$latitude&lng=$longitude'),
      safeGet('/v1/search/recent'),
    ]);
    if (!mounted || generation != _feedGeneration) return;
    setState(() {
      favorites = {};
      for (final merchant in asList(asMap(extras[0])['items'])) {
        final id = merchant['id']?.toString();
        if (id != null) favorites.add(id);
      }
      final serverTerms = asList(asMap(extras[1])['items'])
          .map((item) => item['term']?.toString())
          .whereType<String>();
      recentSearches = {...serverTerms, ...recentSearches}.take(8).toList();
    });
  }

  bool appendDiffersSort() => sort != 'recommended' || selectedCategory != null;

  bool _feedIsEmpty(Map<String, dynamic> feed) =>
      feed.isEmpty ||
      (asList(feed['categories']).isEmpty &&
          asList(feed['featured']).isEmpty &&
          asList(feed['recommendations']).isEmpty);

  bool _listIsEmpty(Map<String, dynamic> payload) =>
      payload.isEmpty || asList(payload['items']).isEmpty;

  Future<void> _refresh() async {
    if (searchController.text.trim().isNotEmpty) {
      if (viewMode == 'product') {
        await Future.wait([_loadProducts(), _loadCommunityPicks()]);
      } else {
        await Future.wait([
          _runSearch(searchController.text.trim()),
          _loadCommunityPicks(),
        ]);
      }
      return;
    }
    widget.client.invalidateReadCache('/v1/discovery');
    widget.client.invalidateReadCache('/v1/merchants');
    widget.client.invalidateReadCache('/v1/social/feed');
    widget.client.invalidateReadCache('/v1/social/trending');
    await Future.wait([
      _bootstrap(refreshDiscovery: true),
      if (viewMode == 'product') _loadProducts() else Future<void>.value(),
      _loadCommunityPicks(),
    ]);
  }

  int _communityGeneration = 0;

  Future<void> _loadCommunityPicks() async {
    final generation = ++_communityGeneration;
    if (mounted) setState(() => loadingCommunityPicks = true);
    Future<dynamic> safeGet(String path) =>
        widget.client.get(path).catchError((_) => <String, dynamic>{});
    try {
      final results = await Future.wait<dynamic>([
        safeGet('/v1/social/feed?limit=3'),
        safeGet('/v1/social/trending?limit=6'),
      ]);
      if (!mounted || generation != _communityGeneration) return;
      final nextPosts = asList(asMap(results[0])['items']);
      final nextTrending = asList(asMap(results[1])['items']);
      setState(() {
        if (nextPosts.isNotEmpty) communityPosts = nextPosts;
        if (nextTrending.isNotEmpty) communityTrending = nextTrending;
      });
      if (nextPosts.isNotEmpty) {
        unawaited(
          _listCache.saveValue('discovery.communityPosts', communityPosts),
        );
      }
      if (nextTrending.isNotEmpty) {
        unawaited(
          _listCache.saveValue(
            'discovery.communityTrending',
            communityTrending,
          ),
        );
      }
    } finally {
      if (mounted && generation == _communityGeneration) {
        setState(() => loadingCommunityPicks = false);
      }
    }
  }

  String _merchantQuery({bool withSearch = false, bool withLocation = true}) {
    final query = <String>[
      'sort=$sort',
      if (withLocation) 'lat=$latitude',
      if (withLocation) 'lng=$longitude',
      if (selectedCategory != null) 'category=$selectedCategory',
      if (selectedBusinessKind != null)
        'businessKind=${Uri.encodeQueryComponent(selectedBusinessKind!)}',
      if (openNow) 'openNow=true',
      if (favoritesOnly) 'favorites=true',
      if (withSearch && searchController.text.trim().isNotEmpty)
        'q=${Uri.encodeQueryComponent(searchController.text.trim())}',
    ];
    return query.join('&');
  }

  Future<void> _loadProductCategories() async {
    try {
      final result = asMap(await widget.client.get('/v1/catalog-categories'));
      final items = asList(result['items']);
      if (!mounted) return;
      setState(() {
        productCategories = items
            .where((item) => ((item['merchantCount'] as num?)?.toInt() ?? 0) > 0 || true)
            .toList();
      });
    } catch (_) {
      // Keep existing categories; browse still works.
    }
  }

  String _productQuery({bool includeLocation = true}) {
    final params = <String>[
      'sort=$productSort',
      'limit=30',
      if (selectedProductCategory != null)
        'category=${Uri.encodeQueryComponent(selectedProductCategory!)}',
      if (selectedBusinessKind != null)
        'businessKind=${Uri.encodeQueryComponent(selectedBusinessKind!)}',
      if (includeLocation) 'lat=$latitude',
      if (includeLocation) 'lng=$longitude',
    ];
    final q = searchController.text.trim();
    if (q.isNotEmpty && viewMode == 'product') {
      params.add('q=${Uri.encodeQueryComponent(q)}');
    }
    return params.join('&');
  }

  Future<void> _loadProducts({bool append = false}) async {
    if (loadingProducts || loadingMoreProducts) return;
    if (!append && products.isEmpty) {
      final cachedPath =
          '/v1/discovery/products?${_productQuery()}&offset=0';
      final cached = widget.client.readCached(cachedPath);
      if (cached != null) {
        final payload = asMap(cached);
        final items = asList(payload['items']);
        if (items.isNotEmpty) {
          products = items;
          productTotal = (payload['total'] as num?)?.toInt() ?? items.length;
        }
      }
    }
    final generation = ++_listGeneration;
    setState(() {
      if (append) {
        loadingMoreProducts = true;
      } else {
        loadingProducts = products.isEmpty;
        productError = null;
        if (products.isEmpty) productTotal = 0;
      }
    });
    try {
      final offset = append ? products.length : 0;
      final path = '/v1/discovery/products?${_productQuery()}&offset=$offset';
      final payload = asMap(await widget.client.get(path));
      if (!mounted || generation != _listGeneration) return;
      final next = asList(payload['items']);
      setState(() {
        if (append) {
          products = [...products, ...next];
        } else {
          products = next;
        }
        productTotal = (payload['total'] as num?)?.toInt() ?? products.length;
      });
    } catch (cause) {
      if (mounted && generation == _listGeneration) {
        setState(() => productError = cause.toString());
      }
    } finally {
      if (mounted && generation == _listGeneration) {
        setState(() {
          loadingProducts = false;
          loadingMoreProducts = false;
        });
      }
    }
  }

  Future<void> _loadMerchants({
    bool append = false,
    bool preserveExisting = true,
  }) async {
    if (!append && merchants.isEmpty) {
      final firstPage =
          '/v1/merchants?${_merchantQuery(withLocation: !citywideMode)}&offset=0';
      final cached = widget.client.readCached(firstPage);
      if (cached != null) {
        final payload = asMap(cached);
        final items = asList(payload['items']);
        if (items.isNotEmpty) {
          merchants = items;
          merchantTotal = (payload['total'] as num?)?.toInt() ?? items.length;
        }
      }
    }
    final generation = ++_listGeneration;
    setState(() {
      loadingList = merchants.isEmpty;
      error = null;
      if (!append) _refreshFailed = false;
      if (!append && !preserveExisting) {
        merchantTotal = merchantTotal == 0 ? merchants.length : merchantTotal;
        merchants = [];
      }
    });
    try {
      final offset = append ? merchants.length : 0;
      final primary = asMap(
        await widget.client.get(
          '/v1/merchants?${_merchantQuery(withLocation: !citywideMode)}&offset=$offset',
        ),
      );
      var payload = primary;
      var usedFallback = citywideMode;
      if (!citywideMode && !favoritesOnly && !append && _listIsEmpty(payload)) {
        final cityPayload = asMap(
          await widget.client.get(
            '/v1/merchants?${_merchantQuery(withLocation: false)}&offset=$offset',
          ),
        );
        if (!_listIsEmpty(cityPayload)) {
          payload = cityPayload;
          usedFallback = true;
        }
      }
      if (!mounted || generation != _listGeneration) return;
      setState(() {
        final next = asList(payload['items']);
        if (append) {
          merchants = [...merchants, ...next];
        } else if (merchants.isNotEmpty) {
          merchants = mergeFeedItemsInPlace(merchants, next);
        } else {
          merchants = next;
        }
        merchantTotal = (payload['total'] as num?)?.toInt() ?? merchants.length;
        citywideMode = usedFallback;
        _refreshFailed = false;
      });
      if (!append && !widget.client.offline) {
        unawaited(
          _listCache.saveValue(
            'discovery.nearby.${_sharedData.nearbyPathFor(latitude, longitude)}',
            payload,
          ),
        );
      }
      _noteContent(fromCache: false);
    } catch (cause) {
      if (mounted && generation == _listGeneration) {
        if (merchants.isEmpty) {
          setState(() => error = cause.toString());
        } else {
          setState(() => _refreshFailed = true);
        }
      }
    } finally {
      if (mounted && generation == _listGeneration) {
        setState(() => loadingList = false);
      }
    }
  }

  void _onSearchChanged(String value) {
    _debounce?.cancel();
    ++_searchGeneration;
    final term = value.trim();
    if (term.isEmpty) {
      setState(() {
        searching = false;
        searchResult = <String, dynamic>{};
        suggestions = [];
        searchError = null;
      });
      if (viewMode == 'product') {
        unawaited(_loadProducts());
      }
      return;
    }
    _debounce = Timer(const Duration(milliseconds: 300), () {
      if (viewMode == 'product') {
        setState(() {
          searching = false;
          searchResult = <String, dynamic>{};
          suggestions = [];
          searchError = null;
        });
        unawaited(_loadProducts());
      } else {
        unawaited(_loadSuggestions(term));
        unawaited(_runSearch(term));
      }
    });
  }

  Future<void> _loadSuggestions(String term) async {
    final trimmed = term.trim();
    final generation = ++_suggestionGeneration;
    if (trimmed.length < 2) {
      if (mounted) setState(() => suggestions = []);
      return;
    }
    try {
      final result = asMap(
        await widget.client.get(
          '/v1/search/suggestions?q=${Uri.encodeQueryComponent(trimmed)}&limit=8&lat=$latitude&lng=$longitude',
        ),
      );
      if (!mounted || generation != _suggestionGeneration) return;
      setState(() => suggestions = asList(result['items']));
    } catch (_) {
      if (mounted && generation == _suggestionGeneration) {
        setState(() => suggestions = []);
      }
    }
  }

  Future<void> _runSearch(String term) async {
    final generation = ++_searchGeneration;
    setState(() {
      searching = true;
      searchLoading = true;
      searchError = null;
    });
    try {
      String buildPath({required bool withLocation}) {
        final filters = <String>[
          'q=${Uri.encodeQueryComponent(term)}',
          if (withLocation) 'lat=$latitude',
          if (withLocation) 'lng=$longitude',
          'limit=30',
          'sort=$sort',
          'type=$searchType',
          if (selectedCategory != null) 'category=$selectedCategory',
          if (selectedBusinessKind != null)
            'businessKind=${Uri.encodeQueryComponent(selectedBusinessKind!)}',
          if (openNow) 'openNow=true',
        ];
        return '/v1/search?${filters.join('&')}';
      }

      var result = asMap(
        await widget.client.get(buildPath(withLocation: !citywideMode)),
      );
      var usedFallback = citywideMode;
      if (!citywideMode && !favoritesOnly && asList(result['items']).isEmpty) {
        final cityResult = asMap(
          await widget.client.get(buildPath(withLocation: false)),
        );
        if (asList(cityResult['items']).isNotEmpty) {
          result = cityResult;
          usedFallback = true;
        }
      }
      if (!mounted || generation != _searchGeneration) return;
      setState(() {
        searchResult = result;
        citywideMode = usedFallback;
      });
    } catch (cause) {
      if (mounted && generation == _searchGeneration) {
        setState(() {
          searchError = cause.toString();
          searchResult = <String, dynamic>{};
        });
      }
    } finally {
      if (mounted && generation == _searchGeneration) {
        setState(() => searchLoading = false);
      }
    }
  }

  Future<void> _commitSearch(String raw) async {
    _debounce?.cancel();
    final term = raw.trim();
    if (term.isEmpty) return;
    searchController.text = term;
    await widget.client.storage.addRecentSearch(term);
    recentSearches = widget.client.storage.recentSearches;
    if (widget.client.session != null) {
      unawaited(
        widget.client
            .post('/v1/search/recent', {'term': term})
            .catchError((_) => null),
      );
    }
    if (viewMode == 'product') {
      await _loadProducts();
    } else {
      await _runSearch(term);
    }
  }

  Future<void> _clearRecent() async {
    await widget.client.storage.clearRecentSearches();
    recentSearches = [];
    if (widget.client.session != null) {
      try {
        await widget.client.delete('/v1/search/recent');
      } catch (_) {
        // Local history is already cleared.
      }
    }
    if (mounted) setState(() {});
  }

  Future<void> _toggleFavorite(String merchantId) async {
    final added = !favorites.contains(merchantId);
    setState(() {
      if (added) {
        favorites.add(merchantId);
      } else {
        favorites.remove(merchantId);
      }
    });
    await widget.client.storage.toggleFavoriteMerchant(merchantId);
    if (widget.client.session == null) return;
    try {
      if (added) {
        await widget.client.post('/v1/favorites/$merchantId');
      } else {
        await widget.client.delete('/v1/favorites/$merchantId');
      }
    } catch (_) {
      await widget.client.storage.toggleFavoriteMerchant(merchantId);
      if (!mounted) return;
      setState(() {
        if (added) {
          favorites.remove(merchantId);
        } else {
          favorites.add(merchantId);
        }
      });
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Could not sync favorites. Try again.')),
      );
    }
  }

  Future<void> _changeLocation() async {
    List<Map<String, dynamic>> addresses = [];
    if (widget.client.session != null) {
      try {
        addresses = asList(
          asMap(await widget.client.get('/v1/addresses'))['items'],
        );
      } catch (cause) {
        if (!mounted) return;
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Saved addresses unavailable: $cause')),
        );
      }
    }
    if (!mounted) return;
    final selected = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (context) => ListView(
        shrinkWrap: true,
        padding: const EdgeInsets.fromLTRB(20, 0, 20, 24),
        children: [
          Text(
            'Delivery location',
            style: Theme.of(context).textTheme.titleLarge
                ?.copyWith(fontWeight: FontWeight.w800),
          ),
          SizedBox(height: 4),
          Text(
            'Availability, ETA and fees update for your area.',
            style: Theme.of(context).textTheme.bodySmall,
          ),
          SizedBox(height: 12),
          for (final address in addresses)
            ListTile(
              leading: Icon(Icons.home_outlined),
              title: Text(address['label']?.toString() ?? 'Saved address'),
              subtitle: Text(address['addressLine']?.toString() ?? ''),
              onTap: () => Navigator.pop(context, 'address:${address['id']}'),
            ),
          if (widget.client.session != null)
            ListTile(
              leading: Icon(Icons.add_location_alt_outlined),
              title: Text('Manage saved addresses'),
              onTap: () => Navigator.pop(context, 'manage-addresses'),
            ),
          ..._locations.keys.map(
            (entry) => ListTile(
              contentPadding: EdgeInsets.zero,
              leading: Icon(
                Icons.location_on_outlined,
                color: entry == location ? AppColors.primary(context) : null,
              ),
              title: Text(
                entry,
                style: TextStyle(
                  fontWeight: entry == location
                      ? FontWeight.w800
                      : FontWeight.w500,
                ),
              ),
              trailing: entry == location
                  ? Icon(Icons.check_circle, color: AppColors.primary(context))
                  : null,
              onTap: () => Navigator.pop(context, entry),
            ),
          ),
        ],
      ),
    );
    if (selected == null) return;
    if (selected == 'manage-addresses') {
      if (!mounted) return;
      await Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (_) => AddressBookScreen(client: widget.client),
        ),
      );
      return;
    }
    var label = selected;
    double nextLatitude;
    double nextLongitude;
    if (selected.startsWith('address:')) {
      final address = addresses.firstWhere(
        (item) => 'address:${item['id']}' == selected,
      );
      if (address['latitude'] is! num || address['longitude'] is! num) return;
      label = address['label']?.toString() ?? 'Saved address';
      nextLatitude = (address['latitude'] as num).toDouble();
      nextLongitude = (address['longitude'] as num).toDouble();
    } else {
      nextLatitude = _locations[selected]!.first;
      nextLongitude = _locations[selected]!.last;
    }
    await widget.client.storage.saveDeliveryLocation(
      label,
      nextLatitude,
      nextLongitude,
    );
    if (!mounted) return;
    ++_searchGeneration;
    setState(() {
      location = label;
      _latitude = nextLatitude;
      _longitude = nextLongitude;
      citywideMode = false;
    });
    await _bootstrap();
    if (mounted && searchController.text.trim().isNotEmpty) {
      await _runSearch(searchController.text.trim());
    }
  }

  Future<void> _openFilters() async {
    var nextSort = sort;
    var nextOpen = openNow;
    var nextFavorites = favoritesOnly;
    var nextCategory = selectedCategory;
    var nextBusinessKind = selectedBusinessKind;
    await showModalBottomSheet<void>(
      context: context,
      showDragHandle: true,
      isScrollControlled: true,
      builder: (context) => StatefulBuilder(
        builder: (context, setSheetState) => Padding(
          padding: EdgeInsets.fromLTRB(
            20,
            0,
            20,
            24 + MediaQuery.of(context).viewInsets.bottom,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'Sort & filters',
                style: Theme.of(context).textTheme.titleLarge
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
              SizedBox(height: 16),
              Text(
                'Sort by',
                style: Theme.of(context).textTheme.labelLarge
                    ?.copyWith(fontWeight: FontWeight.w700),
              ),
              SizedBox(height: 8),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  for (final option in const {
                    'recommended': 'Recommended',
                    'distance': 'Nearest',
                    'rating': 'Top rated',
                    'eta': 'Fastest',
                    'name': 'A to Z',
                  }.entries)
                    ChoiceChip(
                      label: Text(option.value),
                      selected: nextSort == option.key,
                      onSelected: (_) =>
                          setSheetState(() => nextSort = option.key),
                    ),
                ],
              ),
              SizedBox(height: 12),
              Text(
                'Business type',
                style: Theme.of(context).textTheme.labelLarge
                    ?.copyWith(fontWeight: FontWeight.w700),
              ),
              SizedBox(height: 8),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: [
                  ChoiceChip(
                    label: Text('All businesses'),
                    selected: nextBusinessKind == null,
                    onSelected: (_) =>
                        setSheetState(() => nextBusinessKind = null),
                  ),
                  for (final (kind, label, _) in _businessKinds)
                    ChoiceChip(
                      label: Text(label),
                      selected: nextBusinessKind == kind,
                      onSelected: (_) =>
                          setSheetState(() => nextBusinessKind = kind),
                    ),
                ],
              ),
              if (categories.isNotEmpty) ...[
                SizedBox(height: 12),
                Text(
                  'Service category',
                  style: Theme.of(context).textTheme.labelLarge
                      ?.copyWith(fontWeight: FontWeight.w700),
                ),
                SizedBox(height: 8),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    ChoiceChip(
                      label: Text('All categories'),
                      selected: nextCategory == null,
                      onSelected: (_) =>
                          setSheetState(() => nextCategory = null),
                    ),
                    for (final category in categories)
                      ChoiceChip(
                        label: Text(
                          category['displayName']?.toString() ?? 'Category',
                        ),
                        selected: nextCategory == category['slug']?.toString(),
                        onSelected: (_) => setSheetState(
                          () => nextCategory = category['slug']?.toString(),
                        ),
                      ),
                  ],
                ),
              ],
              SizedBox(height: 12),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: Text('Open now'),
                subtitle: Text('Hide merchants that are currently closed'),
                value: nextOpen,
                onChanged: (value) => setSheetState(() => nextOpen = value),
              ),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: Text('Favorites only'),
                subtitle: Text('Show merchants you saved'),
                value: nextFavorites,
                onChanged: (value) =>
                    setSheetState(() => nextFavorites = value),
              ),
              SizedBox(height: 12),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      onPressed: () {
                        setSheetState(() {
                          nextSort = 'recommended';
                          nextOpen = false;
                          nextFavorites = false;
                          nextCategory = null;
                          nextBusinessKind = null;
                        });
                      },
                      child: Text('Reset'),
                    ),
                  ),
                  SizedBox(width: 12),
                  Expanded(
                    child: FilledButton(
                      onPressed: () => Navigator.pop(context),
                      child: Text('Apply filters'),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
    if (!mounted) return;
    final changed =
        nextSort != sort ||
        nextOpen != openNow ||
        nextFavorites != favoritesOnly ||
        nextCategory != selectedCategory ||
        nextBusinessKind != selectedBusinessKind;
    setState(() {
      sort = nextSort;
      openNow = nextOpen;
      favoritesOnly = nextFavorites;
      selectedCategory = nextCategory;
      selectedBusinessKind = nextBusinessKind;
    });
    if (changed) {
      if (searchController.text.trim().isNotEmpty) {
        await _runSearch(searchController.text.trim());
      } else {
        await _loadMerchants();
      }
    }
  }

  void _selectCategory(String? slug) {
    setState(
      () => selectedCategory = toggleDiscoveryCategory(selectedCategory, slug),
    );
    if (searchController.text.trim().isNotEmpty) {
      _runSearch(searchController.text.trim());
    } else {
      _loadMerchants();
    }
  }

  Future<void> _openProductDetail(Map<String, dynamic> product) async {
    final merchant = asMap(product['merchant']);
    final merchantId =
        merchant['id']?.toString() ?? product['merchantId']?.toString();
    final productId = product['id']?.toString();
    if (merchantId == null || merchantId.isEmpty || productId == null) return;
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => MerchantScreen(
          client: widget.client,
          merchantId: merchantId,
          latitude: latitude,
          longitude: longitude,
          initialProductId: productId,
        ),
      ),
    );
  }

  void _openMerchant(String? id, {String? initialProductId}) {
    if (id == null) return;
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => MerchantScreen(
          client: widget.client,
          merchantId: id,
          latitude: latitude,
          longitude: longitude,
          initialProductId: initialProductId,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final width = MediaQuery.sizeOf(context).width;
    final horizontal = width >= 1000
        ? 32.0
        : width >= 700
        ? 24.0
        : 16.0;
    final showPinnedFilters =
        !searching &&
        !nearbyView &&
        !(loading && home.isEmpty && merchants.isEmpty) &&
        error == null;
    final bodyPadding = MediaQuery.paddingOf(context);
    final topInset = bodyPadding.top;
    final searchTypeBarHeight = searching ? 72.0 : 0.0;
    return Stack(
      fit: StackFit.expand,
      children: [
        Positioned.fill(
          child: RefreshIndicator.adaptive(
            onRefresh: _refresh,
            child: CustomScrollView(
              key: const PageStorageKey('discovery-main-scroll'),
              scrollCacheExtent: const ScrollCacheExtent.pixels(1200),
              physics: const AlwaysScrollableScrollPhysics(),
              slivers: [
                SliverPadding(
                  padding: EdgeInsets.fromLTRB(
                    horizontal,
                    topInset + searchTypeBarHeight + 8,
                    horizontal,
                    0,
                  ),
                  sliver: SliverToBoxAdapter(
                    child: Center(
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(maxWidth: 1120),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            _locationHeader(),
                            _offlineBanner(),
                            SizedBox(height: 12),
                            _viewModeSwitch(),
                            SizedBox(height: 12),
                            _searchBar(),
                            if (citywideMode && !searching && viewMode == 'business') ...[
                              SizedBox(height: 10),
                              _citywideBanner(),
                            ],
                            if (viewMode == 'business' && !searching) ...[
                              SizedBox(height: 10),
                              _businessCategoryChips(),
                            ],
                            if (viewMode == 'product' && !searching) ...[
                              SizedBox(height: 10),
                              _productCategoryChips(),
                            ],
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
                if (showPinnedFilters && viewMode == 'business')
                  SliverPersistentHeader(
                    pinned: true,
                    delegate: _PinnedBrowseFilterDelegate(
                      height: 50,
                      topInset: topInset,
                      color: Theme.of(context).scaffoldBackgroundColor,
                      horizontalPadding: horizontal,
                      child: Center(
                        child: ConstrainedBox(
                          constraints: const BoxConstraints(maxWidth: 1120),
                          child: _browseFilterRail(),
                        ),
                      ),
                    ),
                  ),
                SliverPadding(
                  padding: EdgeInsets.fromLTRB(
                    horizontal,
                    8,
                    horizontal,
                    bodyPadding.bottom + 28,
                  ),
                  sliver: SliverToBoxAdapter(
                    child: Center(
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(maxWidth: 1120),
                        child: AnimatedSwitcher(
                          duration: const Duration(milliseconds: 180),
                          child: searching
                              ? KeyedSubtree(
                                  key: const ValueKey('search-body'),
                                  child: Padding(
                                    padding: const EdgeInsets.only(top: 8),
                                    child: _searchBody(),
                                  ),
                                )
                              : viewMode == 'product'
                                  ? KeyedSubtree(
                                      key: const ValueKey('product-body'),
                                      child: Padding(
                                        padding: const EdgeInsets.only(top: 8),
                                        child: _productBrowseBody(),
                                      ),
                                    )
                                  : KeyedSubtree(
                                      key: const ValueKey('discover-body'),
                                      child: Column(
                                        crossAxisAlignment:
                                            CrossAxisAlignment.stretch,
                                        children: [
                                          if (recentSearches.isNotEmpty) ...[
                                            _recentSearches(),
                                            SizedBox(height: 12),
                                          ],
                                          if (loading &&
                                              home.isEmpty &&
                                              merchants.isEmpty)
                                            _homeSkeleton()
                                          else if (error != null &&
                                              home.isEmpty &&
                                              merchants.isEmpty)
                                            _errorState()
                                          else ...[
                                            if (nearbyView)
                                              _nearbyIntro()
                                            else if (recentlyOrdered
                                                .isNotEmpty) ...[
                                              _recentOrderRail(),
                                              SizedBox(height: 12),
                                            ],
                                            _merchantBrowseContent(),
                                          ],
                                        ],
                                      ),
                                    ),
                        ),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
        if (searching)
          FloatingSecondaryStrip(
            height: 72,
            topOffset: topInset,
            child: Padding(
              padding: EdgeInsets.fromLTRB(horizontal, 6, horizontal, 4),
              child: Padding(
                key: const ValueKey('search-type-bar'),
                padding: const EdgeInsets.only(bottom: 8),
                child: _floatingSearchTypeBar(),
              ),
            ),
          ),
      ],
    );
  }

  Widget _citywideBanner() {
    final theme = Theme.of(context);
    return Container(
      padding: const EdgeInsets.fromLTRB(14, 10, 10, 10),
      decoration: BoxDecoration(
        color: theme.colorScheme.secondaryContainer,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Row(
        children: [
          Icon(Icons.explore_rounded, size: 20),
          SizedBox(width: 10),
          Expanded(
            child: Text(
              'Nearby coverage is limited, so we are showing every business in the city.',
              style: theme.textTheme.bodySmall?.copyWith(
                color: theme.colorScheme.onSecondaryContainer,
                height: 1.3,
              ),
            ),
          ),
          TextButton(
            onPressed: _showNearbyAgain,
            style: TextButton.styleFrom(
              foregroundColor: theme.colorScheme.onSecondaryContainer,
              visualDensity: VisualDensity.compact,
            ),
            child: Text('Try nearby'),
          ),
        ],
      ),
    );
  }

  Widget _nearbyIntro() => Padding(
    padding: const EdgeInsets.only(top: 8, bottom: 4),
    child: Text(
      'Nearby businesses · ${location.split(',').first}',
      style: Theme.of(context).textTheme.titleMedium
          ?.copyWith(fontWeight: FontWeight.w800),
    ),
  );

  Future<void> _showNearbyAgain() async {
    setState(() => citywideMode = false);
    await _bootstrap();
  }

  Widget _locationHeader() {
    final theme = Theme.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                _greeting(),
                style: theme.textTheme.titleLarge?.copyWith(
                  fontWeight: FontWeight.w800,
                  letterSpacing: 0,
                ),
              ),
            ),
            if (widget.client.offline)
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(
                    Icons.cloud_off,
                    size: 14,
                    color: AppColors.primary(context),
                  ),
                  SizedBox(width: 5),
                  Text(
                    'Offline',
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w700,
                      color: AppColors.primary(context),
                    ),
                  ),
                ],
              ),
          ],
        ),
        SizedBox(height: 10),
        InkWell(
          onTap: _changeLocation,
          borderRadius: BorderRadius.circular(18),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            child: Row(
              children: [
                Container(
                  width: 38,
                  height: 38,
                  decoration: BoxDecoration(
                    color: theme.colorScheme.primaryContainer,
                    borderRadius: BorderRadius.circular(13),
                  ),
                  child: Icon(
                    Icons.near_me_rounded,
                    color: theme.colorScheme.primary,
                    size: 19,
                  ),
                ),
                SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Deliver to',
                        style: theme.textTheme.labelSmall?.copyWith(
                          color: AppColors.muted(context),
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      Text(
                        location,
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.titleSmall?.copyWith(
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                    ],
                  ),
                ),
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 10,
                    vertical: 5,
                  ),
                  decoration: BoxDecoration(
                    color: AppColors.successSurface(context),
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: Text(
                    'Now',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w800,
                      color: AppColors.onSuccessSurface(context),
                    ),
                  ),
                ),
                SizedBox(width: 4),
                Icon(Icons.keyboard_arrow_down_rounded),
              ],
            ),
          ),
        ),
      ],
    );
  }

  String _greeting() {
    final hour = DateTime.now().hour;
    if (hour < 12) return 'Good morning';
    if (hour < 17) return 'Good afternoon';
    return 'Good evening';
  }

  Widget _viewModeSwitch() {
    final theme = Theme.of(context);
    return Semantics(
      label: 'Discover view mode',
      child: SegmentedButton<String>(
        key: const ValueKey('discovery-view-mode'),
        segments: const [
          ButtonSegment<String>(
            value: 'business',
            label: Text('By Business'),
            icon: Icon(Icons.storefront_outlined),
          ),
          ButtonSegment<String>(
            value: 'product',
            label: Text('By Product'),
            icon: Icon(Icons.shopping_bag_outlined),
          ),
        ],
        selected: {viewMode},
        showSelectedIcon: false,
        onSelectionChanged: (selection) {
          final next = selection.first;
          if (next == viewMode) return;
          setState(() {
            viewMode = next;
            searching = false;
            searchError = null;
            if (viewMode == 'product') {
              searchResult = <String, dynamic>{};
            }
          });
          unawaited(_persistViewPrefs());
          if (viewMode == 'product') {
            if (productCategories.isEmpty) unawaited(_loadProductCategories());
            unawaited(_loadProducts());
          } else {
            unawaited(_loadMerchants());
          }
        },
        style: ButtonStyle(
          visualDensity: VisualDensity.comfortable,
          tapTargetSize: MaterialTapTargetSize.padded,
          side: WidgetStatePropertyAll(
            BorderSide(color: theme.colorScheme.outlineVariant),
          ),
        ),
      ),
    );
  }

  Widget _categoryChipRow({
    required List<Map<String, dynamic>> items,
    required String? selected,
    required ValueChanged<String?> onSelected,
    required String keyPrefix,
  }) {
    final chips = <Map<String, dynamic>>[
      {'slug': null, 'displayName': 'All'},
      ...items,
    ];
    return SizedBox(
      height: 42,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        itemCount: chips.length,
        separatorBuilder: (_, _) => const SizedBox(width: 8),
        itemBuilder: (context, index) {
          final item = chips[index];
          final slug = item['slug']?.toString();
          final label = item['displayName']?.toString() ?? 'Category';
          final isSelected = selected == slug || (slug == null && selected == null);
          return ChoiceChip(
            key: ValueKey('$keyPrefix-${slug ?? "all"}'),
            label: Text(label),
            selected: isSelected,
            showCheckmark: false,
            onSelected: (_) => onSelected(slug),
          );
        },
      ),
    );
  }

  Widget _businessCategoryChips() {
    final cats = categories
        .where((c) => (c['slug']?.toString().isNotEmpty ?? false))
        .where((c) => ((c['merchantCount'] as num?)?.toInt() ?? 1) > 0)
        .toList();
    if (cats.isEmpty) return const SizedBox.shrink();
    return _categoryChipRow(
      items: cats,
      selected: selectedCategory,
      keyPrefix: 'business-cat',
      onSelected: (slug) {
        setState(() => selectedCategory = slug);
        unawaited(_loadMerchants());
      },
    );
  }

  Widget _productCategoryChips() {
    final cats = productCategories
        .where((c) => (c['slug']?.toString().isNotEmpty ?? false))
        .toList();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _categoryChipRow(
          items: cats,
          selected: selectedProductCategory,
          keyPrefix: 'product-cat',
          onSelected: (slug) {
            setState(() => selectedProductCategory = slug);
            unawaited(_persistViewPrefs());
            unawaited(_loadProducts());
          },
        ),
        const SizedBox(height: 8),
        Row(
          children: [
            Text('Sort by', style: Theme.of(context).textTheme.labelLarge),
            const SizedBox(width: 8),
            Expanded(
              child: SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    for (final option in const [
                      ('recommended', 'Recommended'),
                      ('price_asc', 'Price: low'),
                      ('price_desc', 'Price: high'),
                      ('distance', 'Nearest'),
                      ('name', 'Name'),
                    ])
                      Padding(
                        padding: const EdgeInsets.only(right: 8),
                        child: ChoiceChip(
                          key: ValueKey('product-sort-${option.$1}'),
                          label: Text(option.$2),
                          selected: productSort == option.$1,
                          showCheckmark: false,
                          onSelected: (_) {
                            setState(() => productSort = option.$1);
                            unawaited(_loadProducts());
                          },
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ],
        ),
      ],
    );
  }

  Widget _productBrowseBody() {
    if (loadingProducts && products.isEmpty) {
      return _productGridSkeleton();
    }
    if (productError != null && products.isEmpty) {
      return Column(
        key: const ValueKey('products-error'),
        children: [
          const SizedBox(height: 24),
          Icon(Icons.error_outline_rounded, size: 40, color: AppColors.error(context)),
          const SizedBox(height: 12),
          Text('Could not load products', style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
          const SizedBox(height: 8),
          Text(productError!, textAlign: TextAlign.center, style: AppTextStyles.metadata(context)),
          const SizedBox(height: 12),
          FilledButton.icon(onPressed: () => _loadProducts(), icon: const Icon(Icons.refresh_rounded), label: const Text('Retry')),
        ],
      );
    }
    if (products.isEmpty) {
      return Column(
        key: const ValueKey('products-empty'),
        children: [
          const SizedBox(height: 24),
          Icon(Icons.shopping_bag_outlined, size: 44, color: AppColors.muted(context)),
          const SizedBox(height: 12),
          Text('No products found', style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
          const SizedBox(height: 8),
          Text(
            searchController.text.trim().isNotEmpty ? 'Try a different name or category.' : 'Products from businesses will appear here.',
            textAlign: TextAlign.center,
            style: AppTextStyles.metadata(context),
          ),
          const SizedBox(height: 12),
          OutlinedButton(onPressed: () => _loadProducts(), child: const Text('Refresh')),
        ],
      );
    }
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                'Products',
                style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w800),
              ),
            ),
            Text(
              '$productTotal items',
              style: AppTextStyles.metadata(context),
            ),
          ],
        ),
        const SizedBox(height: 10),
        _productGrid(products),
        if (products.length < productTotal) ...[
          const SizedBox(height: 10),
          OutlinedButton.icon(
            key: const ValueKey('products-load-more'),
            onPressed: loadingMoreProducts ? null : () => _loadProducts(append: true),
            icon: loadingMoreProducts
                ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2))
                : const Icon(Icons.expand_more_rounded),
            label: Text(loadingMoreProducts ? 'Loading...' : 'Load more products'),
          ),
        ],
      ],
    );
  }

  Widget _productGrid(List<Map<String, dynamic>> items) {
    return LayoutBuilder(
      builder: (context, constraints) {
        final columns = constraints.maxWidth >= 900 ? 4 : (constraints.maxWidth >= 560 ? 3 : 2);
        final width = (constraints.maxWidth - ((columns - 1) * 10)) / columns;
        return Wrap(
          spacing: 10,
          runSpacing: 10,
          children: [
            for (final item in items)
              SizedBox(width: width, child: _productCard(asMap(item))),
          ],
        );
      },
    );
  }

  Widget _productCard(Map<String, dynamic> product) {
    final merchant = asMap(product['merchant']);
    final imageUrl = product['imageUrl']?.toString();
    final name = product['displayName']?.toString() ?? 'Product';
    final price = (product['basePriceMinor'] as num?)?.toInt();
    final currency = product['currency']?.toString() ?? 'ETB';
    final merchantName = merchant['displayName']?.toString() ?? 'Business';
    final productId = product['id']?.toString() ?? '';
    final merchantId = (product['merchantId'] ?? merchant['id'])?.toString();
    return Card(
      key: ValueKey('product-$productId'),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: merchantId == null || merchantId.isEmpty
            ? null
            : () => _openMerchant(merchantId, initialProductId: productId),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            AspectRatio(
              aspectRatio: 1,
              child: imageUrl == null || imageUrl.isEmpty
                  ? Container(
                      color: AppColors.surfaceLow(context),
                      child: Icon(Icons.shopping_bag_outlined, color: AppColors.muted(context), size: 34),
                    )
                  : AppNetworkImage(
                      url: imageUrl,
                      fit: BoxFit.cover,
                      fallback: Container(
                        color: AppColors.surfaceLow(context),
                        child: Icon(Icons.shopping_bag_outlined, color: AppColors.muted(context), size: 34),
                      ),
                    ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(10, 10, 10, 6),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    name,
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13, height: 1.25),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    merchantName,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTextStyles.metadata(context),
                  ),
                  const SizedBox(height: 8),
                  Text(
                    price == null ? '' : money(price, currency),
                    style: TextStyle(fontWeight: FontWeight.w800, color: AppColors.primary(context)),
                  ),
                  const SizedBox(height: 8),
                  SizedBox(
                    width: double.infinity,
                    height: 40,
                    child: FilledButton.tonalIcon(
                      key: ValueKey('product-add-$productId'),
                      onPressed: merchantId == null || merchantId.isEmpty
                          ? null
                          : () => _openMerchant(merchantId, initialProductId: productId),
                      icon: const Icon(Icons.add_shopping_cart_rounded, size: 18),
                      label: const Text('Add to cart'),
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

  Widget _productGridSkeleton() {
    return LayoutBuilder(
      builder: (context, constraints) {
        final columns = constraints.maxWidth >= 900 ? 4 : (constraints.maxWidth >= 560 ? 3 : 2);
        final width = (constraints.maxWidth - ((columns - 1) * 10)) / columns;
        return Wrap(
          spacing: 10,
          runSpacing: 10,
          children: List.generate(6, (index) {
            return SizedBox(
              width: width,
              child: Card(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    AspectRatio(aspectRatio: 1, child: Container(color: AppColors.surfaceHigh(context))),
                    Padding(
                      padding: const EdgeInsets.all(10),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Container(height: 10, width: width * 0.7, color: AppColors.surfaceHigh(context)),
                          const SizedBox(height: 8),
                          Container(height: 10, width: width * 0.45, color: AppColors.surfaceHigh(context)),
                          const SizedBox(height: 12),
                          Container(height: 36, width: double.infinity, color: AppColors.surfaceHigh(context)),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            );
          }),
        );
      },
    );
  }

  Widget _searchBar() {
    final filtersActive =
        selectedCategory != null ||
        selectedBusinessKind != null ||
        openNow ||
        favoritesOnly ||
        sort != 'recommended';
    return TextField(
      controller: searchController,
      textInputAction: TextInputAction.search,
      onChanged: _onSearchChanged,
      onSubmitted: _commitSearch,
      onTapOutside: (_) => FocusScope.of(context).unfocus(),
      decoration: InputDecoration(
        hintText: viewMode == 'product'
            ? 'Search products by name...'
            : 'Search businesses by name...',
        prefixIcon: Icon(Icons.search_rounded),
        suffixIcon: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (searchController.text.isNotEmpty)
              IconButton(
                tooltip: 'Clear search',
                icon: Icon(Icons.close_rounded),
                onPressed: () {
                  searchController.clear();
                  _searchGeneration++;
                  setState(() {
                    searching = false;
                    searchResult = <String, dynamic>{};
                  });
                },
              ),
            IconButton(
              tooltip: 'Sort and filters',
              icon: Stack(
                clipBehavior: Clip.none,
                children: [
                  Icon(Icons.tune_rounded),
                  if (filtersActive)
                    Positioned(
                      right: -9,
                      top: -8,
                      child: Container(
                        padding: const EdgeInsets.symmetric(
                          horizontal: 4,
                          vertical: 1,
                        ),
                        decoration: BoxDecoration(
                          color: AppColors.primary(context),
                          borderRadius: BorderRadius.circular(999),
                        ),
                        child: Text(
                          'ON',
                          style: TextStyle(
                            color: Colors.white,
                            fontSize: 8,
                            fontWeight: FontWeight.w900,
                          ),
                        ),
                      ),
                    ),
                ],
              ),
              onPressed: _openFilters,
            ),
          ],
        ),
        contentPadding: const EdgeInsets.symmetric(
          horizontal: 16,
          vertical: 15,
        ),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(18),
          borderSide: BorderSide.none,
        ),
      ),
    );
  }

  Widget _floatingSearchTypeBar() {
    const options = <String, String>{
      'all': 'Everything',
      'merchant': 'Stores',
      'product': 'Products',
      'service': 'Services',
    };
    final keys = options.keys.toList();
    final selected = keys.indexOf(searchType);
    return FloatingCategoryBar(
      semanticsLabel: 'Search result types',
      selectedIndex: selected < 0 ? 0 : selected,
      onSelected: (index) {
        final key = keys[index];
        if (key == searchType) return;
        setState(() => searchType = key);
        final term = searchController.text.trim();
        if (term.isNotEmpty) _runSearch(term);
      },
      frosted: true,
      items: const [
        FloatingBarItem(icon: Icons.grid_view_rounded, label: 'Everything'),
        FloatingBarItem(icon: Icons.storefront_outlined, label: 'Businesses'),
        FloatingBarItem(
          icon: Icons.shopping_basket_outlined,
          label: 'Products',
        ),
        FloatingBarItem(icon: Icons.build_circle_outlined, label: 'Services'),
      ],
    );
  }

  Widget _recentSearches() {
    return Padding(
      padding: const EdgeInsets.only(top: 4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text(
                'Recent searches',
                style: Theme.of(context).textTheme.labelLarge
                    ?.copyWith(fontWeight: FontWeight.w700),
              ),
              const Spacer(),
              TextButton(onPressed: _clearRecent, child: Text('Clear')),
            ],
          ),
          Wrap(
            spacing: 6,
            runSpacing: 4,
            children: recentSearches
                .map(
                  (term) => ActionChip(
                    avatar: Icon(Icons.history, size: 16),
                    label: Text(term),
                    onPressed: () => _commitSearch(term),
                  ),
                )
                .toList(),
          ),
        ],
      ),
    );
  }

  Widget _recentOrderRail() {
    final seen = <String>{};
    final recent = recentlyOrdered
        .where((entry) {
          final merchant = asMap(entry['merchant'] ?? entry);
          final id = merchant['id']?.toString() ?? '';
          return id.isNotEmpty && seen.add(id);
        })
        .take(5)
        .toList();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(bottom: 6),
          child: Text(
            'Order again',
            style: Theme.of(context).textTheme.labelLarge
                ?.copyWith(fontWeight: FontWeight.w800),
          ),
        ),
        SizedBox(
          height: 78,
          child: ListView.separated(
            scrollDirection: Axis.horizontal,
            itemCount: recent.length,
            separatorBuilder: (_, _) => SizedBox(width: 10),
            itemBuilder: (context, index) {
              final merchant = asMap(
                recent[index]['merchant'] ?? recent[index],
              );
              final name = merchant['displayName']?.toString() ?? 'Merchant';
              final initial = name.trim().isEmpty
                  ? 'M'
                  : name.characters.first.toUpperCase();
              final image = (merchant['logoUrl'] ?? merchant['coverImageUrl'])
                  ?.toString();
              return SizedBox(
                width: 70,
                child: Semantics(
                  button: true,
                  label: 'Order again from $name',
                  child: InkWell(
                    borderRadius: BorderRadius.circular(14),
                    onTap: () => _openMerchant(merchant['id']?.toString()),
                    child: Padding(
                      padding: const EdgeInsets.symmetric(vertical: 2),
                      child: Column(
                        children: [
                          ClipOval(
                            child: SizedBox(
                              width: 46,
                              height: 46,
                              child: AppNetworkImage(
                                url: image,
                                fit: BoxFit.cover,
                                fallback: ColoredBox(
                                  color: AppColors.surfaceLow(context),
                                  child: Center(
                                    child: Text(
                                      initial,
                                      style: TextStyle(
                                        fontWeight: FontWeight.w800,
                                        color: AppColors.primary(context),
                                      ),
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          ),
                          SizedBox(height: 4),
                          Text(
                            name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            textAlign: TextAlign.center,
                            style: Theme.of(context).textTheme.labelSmall,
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
    );
  }

  Set<String> get _orderAgainMerchantIds => recentlyOrdered
      .map((entry) => asMap(entry['merchant'] ?? entry)['id']?.toString() ?? '')
      .where((id) => id.isNotEmpty)
      .toSet();

  Set<String> get _communityMerchantIds => {
    ...communityTrending.map((item) => item['merchantId']?.toString() ?? ''),
    ...communityPosts.map((item) => item['merchantId']?.toString() ?? ''),
  }..remove('');

  List<Map<String, dynamic>> get _browseMerchants {
    final items = merchants.toList();
    switch (browseFilter) {
      case 'featured':
        return items.where((item) => item['isFeatured'] == true).toList();
      case 'new':
        final cutoff = DateTime.now().subtract(const Duration(days: 30));
        return items.where((item) {
          final createdAt = DateTime.tryParse(
            item['createdAt']?.toString() ?? '',
          );
          return createdAt != null && createdAt.isAfter(cutoff);
        }).toList()..sort(
          (a, b) =>
              (DateTime.tryParse(b['createdAt']?.toString() ?? '') ??
                      DateTime(0))
                  .compareTo(
                    DateTime.tryParse(a['createdAt']?.toString() ?? '') ??
                        DateTime(0),
                  ),
        );
      case 'popular':
        final popular = items
            .where(
              (item) =>
                  (item['ratingCount'] as num?)?.toInt() != null &&
                  ((item['ratingCount'] as num).toInt() > 0),
            )
            .toList();
        popular.sort(
          (a, b) => ((b['rating'] as num?)?.toDouble() ?? 0).compareTo(
            (a['rating'] as num?)?.toDouble() ?? 0,
          ),
        );
        return popular;
      case 'order_again':
        final ids = _orderAgainMerchantIds;
        return items
            .where((item) => ids.contains(item['id']?.toString()))
            .toList();
      case 'community_picks':
        final ids = _communityMerchantIds;
        return items
            .where((item) => ids.contains(item['id']?.toString()))
            .toList();
      default:
        return items;
    }
  }

  String? _reasonForMerchant(Map<String, dynamic> merchant) =>
      switch (browseFilter) {
        'featured' => 'Featured',
        'new' => 'New',
        'popular' => 'Popular',
        'order_again' => 'Ordered before',
        'community_picks' => 'Community pick',
        _ =>
          merchant['isFeatured'] == true
              ? 'Featured'
              : _orderAgainMerchantIds.contains(merchant['id']?.toString())
              ? 'Ordered before'
              : null,
      };

  Widget _browseFilterRail() {
    final available = <(String, String, int)>[
      ('for_you', 'For you', merchants.length),
      (
        'order_again',
        'Orders',
        merchants
            .where(
              (item) => _orderAgainMerchantIds.contains(item['id']?.toString()),
            )
            .length,
      ),
      (
        'popular',
        'Popular',
        merchants
            .where((item) => ((item['ratingCount'] as num?)?.toInt() ?? 0) > 0)
            .length,
      ),
      (
        'featured',
        'Features',
        merchants.where((item) => item['isFeatured'] == true).length,
      ),
      (
        'community_picks',
        'Community picks',
        merchants
            .where(
              (item) => _communityMerchantIds.contains(item['id']?.toString()),
            )
            .length,
      ),
      (
        'new',
        'New',
        merchants.where((item) {
          final createdAt = DateTime.tryParse(
            item['createdAt']?.toString() ?? '',
          );
          return createdAt != null &&
              createdAt.isAfter(
                DateTime.now().subtract(const Duration(days: 30)),
              );
        }).length,
      ),
    ].where((option) => option.$3 > 0).toList();
    return ValueListenableBuilder<String>(
      valueListenable: _browseFilter,
      builder: (context, selectedFilter, _) => SizedBox(
        height: 42,
        child: ListView.separated(
          scrollDirection: Axis.horizontal,
          itemCount: available.length,
          separatorBuilder: (_, _) => SizedBox(width: 7),
          itemBuilder: (context, index) {
            final (key, label, _) = available[index];
            return ChoiceChip(
              label: Text(label),
              selected: selectedFilter == key,
              showCheckmark: false,
              onSelected: (_) =>
                  _browseFilter.value = selectedFilter == key ? 'for_you' : key,
            );
          },
        ),
      ),
    );
  }

  Widget _allMerchantsHeader() {
    final activeFilters = <String>[
      if (selectedBusinessKind != null)
        _businessKinds
            .firstWhere((entry) => entry.$1 == selectedBusinessKind)
            .$2,
      if (openNow) 'Open now',
      if (favoritesOnly) 'Favorites',
      if (sort != 'recommended') 'Sort: ${_sortLabel(sort)}',
    ];
    final filterLabel = switch (browseFilter) {
      'featured' => 'Features',
      'new' => 'New businesses',
      'popular' => 'Popular',
      'order_again' => 'Orders',
      'community_picks' => 'Community picks',
      _ =>
        selectedBusinessKind != null
            ? _businessKinds
                  .firstWhere((entry) => entry.$1 == selectedBusinessKind)
                  .$2
            : selectedCategory == null
            ? 'All businesses'
            : 'Businesses in this category',
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          filterLabel,
          style: Theme.of(context).textTheme.titleSmall
              ?.copyWith(fontWeight: FontWeight.w800),
        ),
        SizedBox(height: 3),
        Row(
          children: [
            Expanded(
              child: Text(
                '${_browseMerchants.length}${merchantTotal > merchants.length ? ' of $merchantTotal' : ''} businesses · ${location.split(',').first}${activeFilters.isEmpty ? '' : ' · ${activeFilters.join(' · ')}'}',
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: Theme.of(context).textTheme.bodySmall?.copyWith(
                  color: Theme.of(context).colorScheme.onSurfaceVariant,
                ),
              ),
            ),
            TextButton.icon(
              onPressed: () => Navigator.of(context).push(
                MaterialPageRoute<void>(
                  builder: (_) => SavedBusinessesScreen(client: widget.client),
                ),
              ),
              icon: Icon(Icons.favorite_border_rounded, size: 18),
              label: Text('Saved'),
            ),
          ],
        ),
      ],
    );
  }

  Widget _merchantBrowseContent() => ValueListenableBuilder<String>(
    valueListenable: _browseFilter,
    builder: (context, _, _) => Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        _allMerchantsHeader(),
        SizedBox(height: 8),
        AnimatedSwitcher(
          duration: const Duration(milliseconds: 180),
          child: KeyedSubtree(
            key: ValueKey(browseFilter),
            child: _merchantsSection(),
          ),
        ),
        if (merchants.length < merchantTotal && !loadingList) ...[
          SizedBox(height: 10),
          OutlinedButton.icon(
            onPressed: () => _loadMerchants(append: true),
            icon: Icon(Icons.expand_more_rounded),
            label: Text('Load more businesses'),
          ),
        ],
      ],
    ),
  );

  Widget _merchantGrid(
    List<Map<String, dynamic>> items, {
    bool skeleton = false,
    bool showReasonLabels = true,
  }) {
    if (items.isEmpty) return const SizedBox.shrink();
    return LayoutBuilder(
      builder: (context, constraints) {
        final columns = constraints.maxWidth >= 1000
            ? 3
            : constraints.maxWidth >= 640
            ? 2
            : 1;
        Widget cardFor(Map<String, dynamic> merchant, int index) {
          if (skeleton) {
            return const Padding(
              padding: EdgeInsets.symmetric(vertical: 10),
              child: MerchantCardSkeleton(key: ValueKey('merchant-skeleton')),
            );
          }
          final id = merchant['id']?.toString() ?? 'merchant-$index';
          return MerchantCard(
            key: ValueKey('merchant-$id'),
            merchant: merchant,
            reasonLabel: showReasonLabels ? _reasonForMerchant(merchant) : null,
            isFavorite: favorites.contains(merchant['id']?.toString()),
            onFavoriteToggle: () =>
                _toggleFavorite(merchant['id']?.toString() ?? ''),
            onTap: () => _openMerchant(merchant['id']?.toString()),
          );
        }

        if (columns == 1) {
          return Column(
            children: [
              for (var i = 0; i < items.length; i++)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: cardFor(items[i], i),
                ),
            ],
          );
        }
        const spacing = 12.0;
        final itemWidth =
            (constraints.maxWidth - spacing * (columns - 1)) / columns;
        return Wrap(
          spacing: spacing,
          runSpacing: spacing,
          children: [
            for (var i = 0; i < items.length; i++)
              SizedBox(width: itemWidth, child: cardFor(items[i], i)),
          ],
        );
      },
    );
  }

  Widget _merchantsSection() {
    final displayedMerchants = _browseMerchants;
    if (error != null && merchants.isEmpty) return _errorState();
    if (!loadingList && displayedMerchants.isEmpty) {
      return Column(
        children: [
          EmptyState(
            icon: favoritesOnly
                ? Icons.favorite_border
                : Icons.storefront_outlined,
            title: favoritesOnly ? 'No favorites yet' : 'No businesses found',
            message: favoritesOnly
                ? 'Tap the heart on a business to save it here.'
                : 'Try another category, clear filters or switch your delivery location.',
          ),
          SizedBox(height: 12),
          Wrap(
            spacing: 10,
            runSpacing: 10,
            alignment: WrapAlignment.center,
            children: [
              if (selectedCategory != null ||
                  selectedBusinessKind != null ||
                  openNow ||
                  favoritesOnly ||
                  browseFilter != 'for_you')
                FilledButton.tonalIcon(
                  onPressed: () {
                    setState(() {
                      selectedCategory = null;
                      selectedBusinessKind = null;
                      openNow = false;
                      favoritesOnly = false;
                    });
                    _browseFilter.value = 'for_you';
                    _loadMerchants();
                  },
                  icon: Icon(Icons.filter_alt_off_rounded),
                  label: Text('Clear filters'),
                ),
              OutlinedButton.icon(
                onPressed: _showNearbyAgain,
                icon: Icon(Icons.near_me_rounded),
                label: Text('Search nearby'),
              ),
            ],
          ),
        ],
      );
    }

    final itemCount = merchants.isNotEmpty ? merchants.length : 3;
    return Column(
      children: [
        if (loadingList && merchants.isNotEmpty)
          const Padding(
            padding: EdgeInsets.only(bottom: 10),
            child: LinearProgressIndicator(minHeight: 2),
          ),
        AnimatedOpacity(
          duration: const Duration(milliseconds: 150),
          opacity: loadingList && merchants.isNotEmpty ? 0.72 : 1,
          child: _merchantGrid(
            displayedMerchants.isNotEmpty
                ? displayedMerchants
                : List<Map<String, dynamic>>.generate(
                    itemCount,
                    (_) => const <String, dynamic>{},
                  ),
            skeleton:
                merchants.isEmpty ||
                (loadingList && displayedMerchants.isEmpty),
          ),
        ),
      ],
    );
  }

  Widget _errorState() {
    return Column(
      children: [
        ErrorBanner(
          message: error ?? 'Something went wrong.',
          onRetry: _bootstrap,
        ),
        SizedBox(height: 12),
        Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            SizedBox(width: 10),
            OutlinedButton.icon(
              onPressed: _showNearbyAgain,
              icon: Icon(Icons.near_me_rounded),
              label: Text('All city'),
            ),
          ],
        ),
      ],
    );
  }

  Widget _homeSkeleton() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        ...List.generate(
          3,
          (_) => const Padding(
            padding: EdgeInsets.only(bottom: 10),
            child: MerchantCardSkeleton(),
          ),
        ),
      ],
    );
  }

  Widget _searchBody() {
    final results = asMap(searchResult);
    final items = asList(results['items']);
    final merchantsResult = asList(results['merchants']);
    final productsResult = asList(results['products']);
    final servicesResult = asList(results['services']);
    final termSuggestions = (results['suggestions'] as List? ?? const [])
        .whereType<String>()
        .toList();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        if (searchError != null) ...[
          ErrorBanner(
            message: searchError!,
            onRetry: () => _runSearch(searchController.text.trim()),
          ),
        ],
        SizedBox(
          height: 2,
          child: searchLoading
              ? const LinearProgressIndicator(minHeight: 2)
              : const SizedBox.shrink(),
        ),
        if (searchResult.isEmpty && searchError == null)
          Column(
            children: List.generate(
              4,
              (_) => const Padding(
                padding: EdgeInsets.only(top: 10),
                child: MerchantCardSkeleton(),
              ),
            ),
          ),
        if (suggestions.isNotEmpty) ...[
          Text(
            'Suggestions',
            style: Theme.of(context).textTheme.labelLarge
                ?.copyWith(fontWeight: FontWeight.w700),
          ),
          SizedBox(height: 8),
          Column(
            children: suggestions.take(5).map((suggestion) {
              final type = suggestion['type']?.toString() ?? 'merchant';
              final icon = type == 'product'
                  ? Icons.local_mall_rounded
                  : type == 'service'
                  ? Icons.local_offer_outlined
                  : Icons.storefront_rounded;
              return ListTile(
                dense: true,
                contentPadding: EdgeInsets.zero,
                leading: Icon(
                  icon,
                  size: 20,
                  color: AppColors.primary(context),
                ),
                title: Text(
                  suggestion['label']?.toString() ?? '',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
                subtitle: Text(suggestion['subtitle']?.toString() ?? ''),
                trailing: Icon(Icons.north_west_rounded, size: 16),
                onTap: () {
                  if (type == 'service') {
                    final slug = suggestion['categorySlug']?.toString();
                    searchController.clear();
                    setState(() {
                      searching = false;
                      suggestions = [];
                    });
                    _selectCategory(slug);
                    return;
                  }
                  _commitSearch(suggestion['label']?.toString() ?? '');
                },
              );
            }).toList(),
          ),
          SizedBox(height: 12),
        ],
        if (termSuggestions.isNotEmpty && suggestions.isEmpty) ...[
          Wrap(
            spacing: 6,
            runSpacing: 4,
            children: termSuggestions
                .take(6)
                .map(
                  (term) => ActionChip(
                    label: Text(term),
                    onPressed: () => _commitSearch(term),
                  ),
                )
                .toList(),
          ),
          SizedBox(height: 16),
        ],
        if (searchResult.isNotEmpty && items.isEmpty && searchError == null)
          Column(
            children: [
              EmptyState(
                icon: Icons.search_off_rounded,
                title: 'No matches yet',
                message: 'Try a dish, business, product or service name, or switch the filter above.',
                action: OutlinedButton.icon(
                  onPressed: () => _runSearch(searchController.text.trim()),
                  icon: Icon(Icons.refresh_rounded),
                  label: Text('Search again'),
                ),
              ),
            ],
          )
        else ...[
          if (merchantsResult.isNotEmpty) ...[
            Text(
              'Stores',
              style: Theme.of(context).textTheme.titleMedium
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
            SizedBox(height: 8),
            _merchantGrid(merchantsResult, showReasonLabels: false),
            SizedBox(height: 8),
          ],
          if (productsResult.isNotEmpty) ...[
            Text(
              'Products',
              style: Theme.of(context).textTheme.titleMedium
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
            SizedBox(height: 8),
            ...productsResult.map(
              (product) => InkWell(
                borderRadius: BorderRadius.circular(14),
                onTap: () => _openProductDetail(asMap(product)),
                child: Padding(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 2,
                    vertical: 10,
                  ),
                  child: Row(
                    children: [
                      ClipRRect(
                        borderRadius: BorderRadius.circular(12),
                        child: Container(
                          width: 48,
                          height: 48,
                          color: AppColors.surfaceLow(context),
                          child: AppNetworkImage(
                            url: product['imageUrl']?.toString(),
                            fit: BoxFit.cover,
                            fallback: ColoredBox(
                              color: AppColors.surfaceLow(context),
                              child: Icon(
                                Icons.local_mall_rounded,
                                color: AppColors.primary(context),
                                size: 20,
                              ),
                            ),
                          ),
                        ),
                      ),
                      SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              product['displayName']?.toString() ?? 'Item',
                              style: TextStyle(fontWeight: FontWeight.w700),
                            ),
                            SizedBox(height: 2),
                            Text(
                              asMap(
                                    product['merchant'],
                                  )['displayName']?.toString() ??
                                  'Merchant',
                              style: TextStyle(
                                fontSize: 12,
                                color: AppColors.muted(context),
                              ),
                            ),
                          ],
                        ),
                      ),
                      SizedBox(width: 8),
                      Text(
                        money(
                          product['basePriceMinor'] as num?,
                          product['currency']?.toString() ?? 'ETB',
                        ),
                        style: TextStyle(fontWeight: FontWeight.w800),
                      ),
                    ],
                  ),
                ),
              ),
            ),
            SizedBox(height: 8),
          ],
          if (servicesResult.isNotEmpty) ...[
            Text(
              'Services',
              style: Theme.of(context).textTheme.titleMedium
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
            SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: servicesResult
                  .map(
                    (service) => ActionChip(
                      avatar: Icon(
                        discoveryCategoryIcon(service['slug']?.toString()),
                        size: 16,
                      ),
                      label: Text(
                        service['displayName']?.toString() ?? 'Service',
                      ),
                      onPressed: () {
                        searchController.clear();
                        setState(() => searching = false);
                        _selectCategory(service['slug']?.toString());
                      },
                    ),
                  )
                  .toList(),
            ),
          ],
        ],
      ],
    );
  }

  String _sortLabel(String value) {
    return const {
          'recommended': 'Recommended',
          'distance': 'Nearest',
          'rating': 'Top rated',
          'eta': 'Fastest',
          'name': 'A-Z',
        }[value] ??
        'Recommended';
  }
}

class _PinnedBrowseFilterDelegate extends SliverPersistentHeaderDelegate {
  const _PinnedBrowseFilterDelegate({
    required this.height,
    required this.topInset,
    required this.color,
    required this.horizontalPadding,
    required this.child,
  });

  final double height;
  final double topInset;
  final Color color;
  final double horizontalPadding;
  final Widget child;

  @override
  double get minExtent => height + topInset;

  @override
  double get maxExtent => height + topInset;

  @override
  Widget build(
    BuildContext context,
    double shrinkOffset,
    bool overlapsContent,
  ) {
    final safeTop = MediaQuery.viewPaddingOf(context).top;
    return FloatingBarsVisibilityBuilder(
      builder: (context, barsVisible) {
        return Stack(
          fit: StackFit.expand,
          children: [
            AnimatedPositioned(
              top: barsVisible ? topInset : safeTop,
              left: 0,
              right: 0,
              height: height,
              duration: reduceMotionOf(context)
                  ? Duration.zero
                  : FloatingBarTokens.motion,
              curve: FloatingBarTokens.motionCurve,
              child: FrostedGlass(
                child: Container(
                  padding: EdgeInsets.symmetric(horizontal: horizontalPadding),
                  decoration: BoxDecoration(
                    border: Border(
                      bottom: BorderSide(
                        color: Theme.of(
                          context,
                        ).dividerColor.withValues(alpha: .35),
                      ),
                    ),
                  ),
                  child: child,
                ),
              ),
            ),
          ],
        );
      },
    );
  }

  @override
  bool shouldRebuild(covariant _PinnedBrowseFilterDelegate oldDelegate) =>
      height != oldDelegate.height ||
      topInset != oldDelegate.topInset ||
      color != oldDelegate.color ||
      horizontalPadding != oldDelegate.horizontalPadding ||
      child != oldDelegate.child;
}

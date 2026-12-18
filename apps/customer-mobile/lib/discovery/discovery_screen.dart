import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../account/address_book_screen.dart';
import '../design/floating_bars.dart';
import '../design/motion.dart';
import '../main.dart';

class DiscoveryScreen extends StatefulWidget {
  const DiscoveryScreen({super.key, required this.client, this.onOpenSocial});

  final ApiClient client;
  final VoidCallback? onOpenSocial;

  @override
  State<DiscoveryScreen> createState() => _DiscoveryScreenState();
}

class _DiscoveryScreenState extends State<DiscoveryScreen> {
  final searchController = TextEditingController();
  final pageController = PageController(viewportFraction: 0.92);

  Map<String, dynamic> home = <String, dynamic>{};
  List<Map<String, dynamic>> merchants = [];
  List<Map<String, dynamic>> categories = [];
  List<Map<String, dynamic>> banners = [];
  List<Map<String, dynamic>> offers = [];
  List<Map<String, dynamic>> recommendations = [];
  List<Map<String, dynamic>> featured = [];
  List<Map<String, dynamic>> products = [];
  List<Map<String, dynamic>> recentlyOrdered = [];
  List<Map<String, dynamic>> recentlyOrderedProducts = [];
  List<Map<String, dynamic>> communityPosts = [];
  List<Map<String, dynamic>> communityTrending = [];
  Map<String, dynamic> searchResult = <String, dynamic>{};

  Set<String> favorites = {};
  Set<String> favoriteProducts = <String>{};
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
  String? error;
  String? searchError;
  int promoIndex = 0;
  int _searchGeneration = 0;
  int _suggestionGeneration = 0;
  int _feedGeneration = 0;
  int _listGeneration = 0;
  int merchantTotal = 0;
  bool searchLoading = false;
  bool citywideMode = false;
  bool nearbyView = false;
  bool loadingCommunityPicks = false;
  double? _latitude;
  double? _longitude;

  Timer? _debounce;
  static const _locations = <String, List<double>>{
    'Bole, Addis Ababa': [9.0110, 38.7865],
    'Kazanchis, Addis Ababa': [9.0186, 38.7801],
    'CMC, Addis Ababa': [9.0269, 38.7991],
    'Sarbet, Addis Ababa': [9.0083, 38.7712],
    'Old Airport, Addis Ababa': [8.9972, 38.7889],
    'Piassa, Addis Ababa': [9.0340, 38.7590],
    'Megenagna, Addis Ababa': [9.0148, 38.7661],
  };

  static const _categoryIcons = <String, IconData>{
    'restaurant': Icons.restaurant_rounded,
    'grocery': Icons.local_grocery_store_rounded,
    'retail': Icons.shopping_bag_rounded,
    'pharmacy': Icons.local_pharmacy_rounded,
    'parcel': Icons.inventory_2_rounded,
    'courier': Icons.delivery_dining_rounded,
  };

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
    ('individual_seller', 'Independent', Icons.storefront_rounded),
    ('other', 'Other', Icons.more_horiz_rounded),
  ];

  double get latitude => _latitude ?? _locations[location]?.first ?? 9.0110;
  double get longitude => _longitude ?? _locations[location]?.last ?? 38.7865;

  @override
  void initState() {
    super.initState();
    favorites = widget.client.storage.favoriteMerchantIds.toSet();
    recentSearches = widget.client.storage.recentSearches;
    location = widget.client.storage.selectedLocation;
    _latitude = widget.client.storage.selectedLatitude;
    _longitude = widget.client.storage.selectedLongitude;
    _hydrateFromCache();
    _bootstrap();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) unawaited(_loadCommunityPicks());
    });
  }

  void _hydrateFromCache() {
    final cachedFeed = asMap(
      widget.client.storage.readCachedResponse(
        '/v1/discovery/home?lat=$latitude&lng=$longitude',
      ),
    );
    final cachedMerchants = asMap(
      widget.client.storage.readCachedResponse(
        '/v1/merchants?${_merchantQuery()}',
      ),
    );
    if (cachedFeed.isEmpty && cachedMerchants.isEmpty) return;
    home = cachedFeed.isNotEmpty ? cachedFeed : home;
    banners = asList(home['banners']);
    offers = asList(home['offers']);
    recommendations = asList(home['recommendations']);
    categories = asList(home['categories']);
    featured = asList(home['featured']);
    products = asList(home['popularProducts']);
    recentlyOrdered = asList(home['recentlyOrdered']);
    recentlyOrderedProducts = asList(home['recentlyOrderedProducts']);
    final items = asList(cachedMerchants['items']);
    if (items.isNotEmpty) {
      merchants = items;
      merchantTotal =
          (cachedMerchants['total'] as num?)?.toInt() ?? items.length;
    }
    loading = home.isEmpty && merchants.isEmpty;
  }

  @override
  void dispose() {
    searchController.dispose();
    pageController.dispose();
    _debounce?.cancel();
    super.dispose();
  }

  Future<void> _bootstrap() async {
    final generation = ++_feedGeneration;
    final listGeneration = ++_listGeneration;
    final hasContent = home.isNotEmpty || merchants.isNotEmpty;
    setState(() {
      loading = !hasContent;
      error = null;
    });
    try {
      Future<dynamic> safeGet(String path) =>
          widget.client.get(path).catchError((_) => <String, dynamic>{});
      final results = await Future.wait<dynamic>([
        safeGet('/v1/discovery/home?lat=$latitude&lng=$longitude'),
        safeGet('/v1/merchants?${_merchantQuery()}'),
      ]);
      var feed = asMap(results[0]);
      var merchantPayload = asMap(results[1]);
      var usedCitywide = false;
      if (_feedIsEmpty(feed) && _listIsEmpty(merchantPayload)) {
        if (!mounted || generation != _feedGeneration) return;
        final cityResults = await Future.wait<dynamic>([
          safeGet('/v1/discovery/home'),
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
      if (!_feedIsEmpty(feed) || !_listIsEmpty(merchantPayload)) {
        setState(() {
          if (!_feedIsEmpty(feed)) {
            home = feed;
            banners = asList(feed['banners']);
            offers = asList(feed['offers']);
            recommendations = asList(feed['recommendations']);
            categories = asList(feed['categories']);
            featured = asList(feed['featured']);
            products = asList(feed['popularProducts']);
            recentlyOrdered = asList(feed['recentlyOrdered']);
            recentlyOrderedProducts = asList(feed['recentlyOrderedProducts']);
          }
          if (listGeneration == _listGeneration &&
              !_listIsEmpty(merchantPayload)) {
            merchants = asList(merchantPayload['items']);
            merchantTotal = (merchantPayload['total'] as num?)?.toInt() ??
                merchants.length;
          }
          if (listGeneration == _listGeneration) citywideMode = usedCitywide;
          loading = false;
        });
      }
      unawaited(_loadAccountExtras(generation));
    } catch (cause) {
      if (mounted && generation == _feedGeneration && !hasContent) {
        setState(() => error = cause.toString());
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
      safeGet('/v1/favorites/products?lat=$latitude&lng=$longitude'),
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
      favoriteProducts = {};
      for (final product in asList(asMap(extras[2])['items'])) {
        final id = product['id']?.toString();
        if (id != null) favoriteProducts.add(id);
      }
    });
  }

  bool _feedIsEmpty(Map<String, dynamic> feed) =>
      feed.isEmpty ||
      (asList(feed['categories']).isEmpty &&
          asList(feed['featured']).isEmpty &&
          asList(feed['recommendations']).isEmpty);

  bool _listIsEmpty(Map<String, dynamic> payload) =>
      payload.isEmpty || asList(payload['items']).isEmpty;

  Future<void> _refresh() async {
    if (searchController.text.trim().isNotEmpty) {
      await Future.wait([
        _runSearch(searchController.text.trim()),
        _loadCommunityPicks(),
      ]);
      return;
    }
    await Future.wait([_bootstrap(), _loadCommunityPicks()]);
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
      setState(() {
        communityPosts = asList(asMap(results[0])['items']);
        communityTrending = asList(asMap(results[1])['items']);
      });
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

  Future<void> _loadMerchants({
    bool append = false,
    bool preserveExisting = true,
  }) async {
    final generation = ++_listGeneration;
    setState(() {
      loadingList = true;
      error = null;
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
        merchants = append ? [...merchants, ...next] : next;
        merchantTotal = (payload['total'] as num?)?.toInt() ?? merchants.length;
        citywideMode = usedFallback;
      });
    } catch (cause) {
      if (mounted && generation == _listGeneration && merchants.isEmpty) {
        setState(() => error = cause.toString());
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
      return;
    }
    _debounce = Timer(const Duration(milliseconds: 300), () {
      unawaited(_loadSuggestions(term));
      unawaited(_runSearch(term));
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
    await _runSearch(term);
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
          const SizedBox(height: 4),
          Text(
            'Availability, ETA and fees update for your area.',
            style: Theme.of(context).textTheme.bodySmall,
          ),
          const SizedBox(height: 12),
          for (final address in addresses)
            ListTile(
              leading: const Icon(Icons.home_outlined),
              title: Text(address['label']?.toString() ?? 'Saved address'),
              subtitle: Text(address['addressLine']?.toString() ?? ''),
              onTap: () => Navigator.pop(context, 'address:${address['id']}'),
            ),
          if (widget.client.session != null)
            ListTile(
              leading: const Icon(Icons.add_location_alt_outlined),
              title: const Text('Manage saved addresses'),
              onTap: () => Navigator.pop(context, 'manage-addresses'),
            ),
          ..._locations.keys.map(
            (entry) => ListTile(
              contentPadding: EdgeInsets.zero,
              leading: Icon(
                Icons.location_on_outlined,
                color: entry == location ? const Color(0xFFE8613D) : null,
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
                  ? const Icon(Icons.check_circle, color: Color(0xFFE8613D))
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
              const SizedBox(height: 16),
              Text(
                'Sort by',
                style: Theme.of(context).textTheme.labelLarge
                    ?.copyWith(fontWeight: FontWeight.w700),
              ),
              const SizedBox(height: 8),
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
              const SizedBox(height: 12),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('Open now'),
                subtitle: const Text(
                  'Hide merchants that are currently closed',
                ),
                value: nextOpen,
                onChanged: (value) => setSheetState(() => nextOpen = value),
              ),
              SwitchListTile(
                contentPadding: EdgeInsets.zero,
                title: const Text('Favorites only'),
                subtitle: const Text('Show merchants you saved'),
                value: nextFavorites,
                onChanged: (value) =>
                    setSheetState(() => nextFavorites = value),
              ),
              const SizedBox(height: 12),
              Row(
                children: [
                  Expanded(
                    child: OutlinedButton(
                      onPressed: () {
                        setSheetState(() {
                          nextSort = 'recommended';
                          nextOpen = false;
                          nextFavorites = false;
                        });
                      },
                      child: const Text('Reset'),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: FilledButton(
                      onPressed: () => Navigator.pop(context),
                      child: const Text('Apply filters'),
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
        nextFavorites != favoritesOnly;
    setState(() {
      sort = nextSort;
      openNow = nextOpen;
      favoritesOnly = nextFavorites;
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
    setState(() => selectedCategory = slug);
    if (searchController.text.trim().isNotEmpty) {
      _runSearch(searchController.text.trim());
    } else {
      _loadMerchants();
    }
  }

  void _selectBusinessKind(String? businessKind) {
    if (selectedBusinessKind == businessKind) return;
    setState(() => selectedBusinessKind = businessKind);
    if (searchController.text.trim().isNotEmpty) {
      _runSearch(searchController.text.trim());
    } else {
      _loadMerchants();
    }
  }

  void _openProductDetail(Map<String, dynamic> product) {
    final merchant = asMap(product['merchant']);
    final images = <String>[];
    final rawImages = (product['images'] as List?) ?? const [];
    for (final item in rawImages) {
      final url = asMap(item)['imageUrl']?.toString();
      if (url != null && url.isNotEmpty) images.add(url);
    }
    final primary = product['imageUrl']?.toString();
    if (primary != null && primary.isNotEmpty && !images.contains(primary)) {
      images.insert(0, primary);
    }
    final attrs = asMap(product['attributes']);
    final compareAt = (product['compareAtPriceMinor'] as num?)?.toInt();
    final base = (product['basePriceMinor'] as num?)?.toInt() ?? 0;
    final currency = product['currency']?.toString() ?? 'ETB';
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (context) {
        return DraggableScrollableSheet(
          expand: false,
          initialChildSize: 0.82,
          minChildSize: 0.5,
          maxChildSize: 0.95,
          builder: (context, scrollController) {
            return ListView(
              controller: scrollController,
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 24),
              children: [
                if (images.isNotEmpty)
                  SizedBox(
                    height: 260,
                    child: PageView.builder(
                      itemCount: images.length,
                      itemBuilder: (context, index) => Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 4),
                        child: ClipRRect(
                          borderRadius: BorderRadius.circular(16),
                          child: Image.network(
                            images[index],
                            fit: BoxFit.cover,
                            errorBuilder: (_, _, _) => const ColoredBox(
                              color: Color(0xFFF0EAD9),
                              child: Icon(
                                Icons.local_mall_rounded,
                                size: 48,
                                color: Color(0xFFE8613D),
                              ),
                            ),
                          ),
                        ),
                      ),
                    ),
                  )
                else
                  Container(
                    height: 180,
                    decoration: BoxDecoration(
                      color: const Color(0xFFF0EAD9),
                      borderRadius: BorderRadius.circular(16),
                    ),
                    child: const Icon(
                      Icons.local_mall_rounded,
                      size: 48,
                      color: Color(0xFFE8613D),
                    ),
                  ),
                if (images.length > 1)
                  Padding(
                    padding: const EdgeInsets.only(top: 8),
                    child: Text(
                      '${images.length} photos ? swipe to view',
                      textAlign: TextAlign.center,
                      style: const TextStyle(
                        fontSize: 12,
                        color: Color(0xFF7A6A5F),
                      ),
                    ),
                  ),
                const SizedBox(height: 14),
                Text(
                  product['displayName']?.toString() ?? 'Item',
                  style: const TextStyle(
                    fontSize: 22,
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 4),
                Text(
                  merchant['displayName']?.toString() ?? 'Merchant',
                  style: const TextStyle(color: Color(0xFF6B7468)),
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Text(
                      '$currency ${(base / 100).toStringAsFixed(2)}',
                      style: const TextStyle(
                        fontSize: 18,
                        fontWeight: FontWeight.w800,
                        color: Color(0xFFE8613D),
                      ),
                    ),
                    if (compareAt != null && compareAt > base) ...[
                      const SizedBox(width: 8),
                      Text(
                        '$currency ${(compareAt / 100).toStringAsFixed(2)}',
                        style: const TextStyle(
                          color: Color(0xFF9A8D82),
                          decoration: TextDecoration.lineThrough,
                        ),
                      ),
                    ],
                  ],
                ),
                if ((product['brand']?.toString() ?? '').isNotEmpty) ...[
                  const SizedBox(height: 8),
                  Text(
                    'Brand: ${product['brand']}',
                    style: const TextStyle(fontWeight: FontWeight.w600),
                  ),
                ],
                if ((product['description']?.toString() ?? '').isNotEmpty) ...[
                  const SizedBox(height: 10),
                  Text(
                    product['description'].toString(),
                    style: const TextStyle(height: 1.4),
                  ),
                ],
                if (attrs.isNotEmpty) ...[
                  const SizedBox(height: 12),
                  const Text(
                    'Details',
                    style: TextStyle(fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 6),
                  ...attrs.entries.map(
                    (e) => Padding(
                      padding: const EdgeInsets.only(bottom: 4),
                      child: Text(
                        '${e.key}: ${e.value is List ? (e.value as List).join(', ') : e.value}',
                      ),
                    ),
                  ),
                ],
                const SizedBox(height: 16),
                FilledButton(
                  onPressed: () {
                    Navigator.pop(context);
                    _openMerchant(
                      merchant['id']?.toString() ??
                          product['merchantId']?.toString(),
                    );
                  },
                  child: const Text('Open merchant'),
                ),
              ],
            );
          },
        );
      },
    );
  }

  void _openMerchant(String? id) {
    if (id == null) return;
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => MerchantScreen(
          client: widget.client,
          merchantId: id,
          latitude: latitude,
          longitude: longitude,
        ),
      ),
    );
  }

  void _openSocial() {
    final openSocial = widget.onOpenSocial;
    if (openSocial != null) {
      openSocial();
      return;
    }
    Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => SocialScreen(client: widget.client),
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
    return Column(
      children: [
        Padding(
          padding: EdgeInsets.fromLTRB(horizontal, 6, horizontal, 4),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              AnimatedSwitcher(
                duration: const Duration(milliseconds: 180),
                child: searching
                    ? Padding(
                        key: const ValueKey('search-type-bar'),
                        padding: const EdgeInsets.only(bottom: 8),
                        child: _floatingSearchTypeBar(),
                      )
                    : const SizedBox.shrink(key: ValueKey('search-type-none')),
              ),
              _floatingCategoryBar(),
            ],
          ),
        ),
        Expanded(
          child: RefreshIndicator.adaptive(
            onRefresh: _refresh,
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: EdgeInsets.fromLTRB(horizontal, 8, horizontal, 28),
              children: [
                Center(
                  child: ConstrainedBox(
                    constraints: const BoxConstraints(maxWidth: 1120),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        _locationHeader(),
                        const SizedBox(height: 12),
                        _searchBar(),
                        const SizedBox(height: 8),
                        _businessKindRail(),
                        if (!searching) _discoveryViewSelector(),
                        if (citywideMode && !searching) ...[
                          const SizedBox(height: 10),
                          _citywideBanner(),
                        ],
                        AnimatedSwitcher(
                          duration: const Duration(milliseconds: 180),
                          child: searching
                              ? KeyedSubtree(
                                  key: const ValueKey('search-body'),
                                  child: Padding(
                                    padding: const EdgeInsets.only(top: 12),
                                    child: _searchBody(),
                                  ),
                                )
                              : KeyedSubtree(
                                  key: const ValueKey('discover-body'),
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
                                    children: [
                                      if (recentSearches.isNotEmpty) ...[
                                        const SizedBox(height: 14),
                                        _recentSearches(),
                                      ],
                                      const SizedBox(height: 16),
                                      if (loading &&
                                          home.isEmpty &&
                                          merchants.isEmpty)
                                        _homeSkeleton()
                                      else if (error != null &&
                                          home.isEmpty &&
                                          merchants.isEmpty)
                                        _errorState()
                                      else ...[
                                        AnimatedSwitcher(
                                          duration: const Duration(milliseconds: 260),
                                          switchInCurve: Curves.easeOutCubic,
                                          switchOutCurve: Curves.easeInCubic,
                                          layoutBuilder: (current, previous) => Stack(alignment: Alignment.topLeft, children: <Widget>[...previous, if (current != null) current]),
                                          transitionBuilder: (child, anim) => FadeTransition(opacity: anim, child: SlideTransition(position: Tween(begin: const Offset(0, 0.012), end: Offset.zero).animate(anim), child: child)),
                                          child: KeyedSubtree(
                                            key: ValueKey(nearbyView ? 'nearby' : 'foryou'),
                                            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                                              if (nearbyView)
                                                Appear(child: _nearbyIntro())
                                              else ...[
                                                Appear(child: _forYouIntro()),
                                                Appear(delay: 60, child: _homeFeedSection()),
                                                Appear(delay: 120, child: _communityPicksSection()),
                                              ],
                                              const SizedBox(height: 24),
                                              _allMerchantsHeader(),
                                              const SizedBox(height: 10),
                                              _merchantsSection(),
                                            ]),
                                          ),
                                        ),
                                        if (merchants.length < merchantTotal &&
                                            !loadingList) ...[
                                          const SizedBox(height: 10),
                                          OutlinedButton.icon(
                                            onPressed: () =>
                                                _loadMerchants(append: true),
                                            icon: const Icon(
                                              Icons.expand_more_rounded,
                                            ),
                                            label: const Text(
                                              'Load more stores',
                                            ),
                                          ),
                                        ],
                                      ],
                                    ],
                                  ),
                                ),
                        ),
                      ],
                    ),
                  ),
                ),
              ],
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
          const Icon(Icons.explore_rounded, size: 20),
          const SizedBox(width: 10),
          Expanded(
            child: Text(
              'Nearby coverage is limited, so we are showing every store in the city.',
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
            child: const Text('Try nearby'),
          ),
        ],
      ),
    );
  }

  Widget _discoveryViewSelector() {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.only(top: 12, bottom: 2),
      child: Semantics(
        label: 'Discovery view',
        child: Container(
          padding: const EdgeInsets.all(4),
          decoration: BoxDecoration(
            color: theme.colorScheme.surfaceContainerHighest.withValues(
              alpha: 0.58,
            ),
            borderRadius: BorderRadius.circular(18),
          ),
          child: Row(
            children: [
              _discoveryViewChoice(
                label: 'For you',
                icon: Icons.auto_awesome_rounded,
                selected: !nearbyView,
                onTap: () => setState(() => nearbyView = false),
              ),
              _discoveryViewChoice(
                label: 'Nearby',
                icon: Icons.near_me_rounded,
                selected: nearbyView,
                onTap: () => setState(() => nearbyView = true),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _discoveryViewChoice({
    required String label,
    required IconData icon,
    required bool selected,
    required VoidCallback onTap,
  }) {
    final theme = Theme.of(context);
    return Expanded(
      child: Semantics(
        button: true,
        selected: selected,
        child: AnimatedContainer(
          duration: const Duration(milliseconds: 180),
          curve: Curves.easeOutCubic,
          decoration: BoxDecoration(
            color: selected ? theme.colorScheme.surface : Colors.transparent,
            borderRadius: BorderRadius.circular(14),
            boxShadow: selected
                ? [
                    BoxShadow(
                      color: theme.colorScheme.shadow.withValues(alpha: 0.08),
                      blurRadius: 8,
                      offset: const Offset(0, 2),
                    ),
                  ]
                : null,
          ),
          child: Material(
            color: Colors.transparent,
            child: InkWell(
              borderRadius: BorderRadius.circular(14),
              onTap: onTap,
              child: Padding(
                padding: const EdgeInsets.symmetric(vertical: 10),
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Icon(
                      icon,
                      size: 18,
                      color: selected
                          ? theme.colorScheme.primary
                          : theme.colorScheme.onSurfaceVariant,
                    ),
                    const SizedBox(width: 8),
                    Text(
                      label,
                      style: theme.textTheme.labelLarge?.copyWith(
                        fontWeight: FontWeight.w800,
                        color: selected
                            ? theme.colorScheme.onSurface
                            : theme.colorScheme.onSurfaceVariant,
                      ),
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

  Widget _forYouIntro() {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.only(top: 18, bottom: 2),
      child: Row(
        children: [
          Container(
            width: 42,
            height: 42,
            decoration: BoxDecoration(
              color: theme.colorScheme.primaryContainer,
              borderRadius: BorderRadius.circular(14),
            ),
            child: Icon(
              Icons.auto_awesome_rounded,
              color: theme.colorScheme.onPrimaryContainer,
            ),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'For you',
                  style: theme.textTheme.titleLarge?.copyWith(
                    fontWeight: FontWeight.w900,
                    letterSpacing: -0.5,
                  ),
                ),
                Text(
                  'Good finds and community updates, together.',
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 7),
            decoration: BoxDecoration(
              color: theme.colorScheme.surfaceContainerHighest,
              borderRadius: BorderRadius.circular(99),
            ),
            child: Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Icon(
                  Icons.location_on_outlined,
                  size: 15,
                  color: theme.colorScheme.primary,
                ),
                const SizedBox(width: 4),
                Text(
                  location.split(',').first,
                  style: theme.textTheme.labelSmall?.copyWith(
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _nearbyIntro() {
    return Padding(
      padding: const EdgeInsets.only(top: 18, bottom: 2),
      child: _sectionHeader(
        'Nearby businesses',
        'Explore what is serving ${location.split(',').first}',
      ),
    );
  }

  Widget _communityPicksSection() {
    if (communityPosts.isEmpty && communityTrending.isEmpty) {
      if (loadingCommunityPicks) {
        return const Padding(
          padding: EdgeInsets.only(top: 22),
          child: LinearProgressIndicator(minHeight: 2),
        );
      }
      return Padding(
        padding: const EdgeInsets.only(top: 18),
        child: OutlinedButton.icon(
          onPressed: _openSocial,
          icon: const Icon(Icons.forum_outlined),
          label: const Text('Discover community updates'),
        ),
      );
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SizedBox(height: 24),
        _sectionHeader(
          'Community picks',
          'Updates and popular products shared across the network',
        ),
        if (communityTrending.isNotEmpty) ...[
          const SizedBox(height: 12),
          SizedBox(
            height: 112,
            child: ListView.separated(
              scrollDirection: Axis.horizontal,
              itemCount: communityTrending.length,
              separatorBuilder: (_, _) => const SizedBox(width: 10),
              itemBuilder: (context, index) {
                final item = communityTrending[index];
                return SizedBox(
                  width: 218,
                  child: Material(
                    color: Theme.of(context).brightness == Brightness.dark ? Colors.white.withValues(alpha: 0.06) : Theme.of(context).colorScheme.surfaceContainerLow,
                    borderRadius: BorderRadius.circular(18),
                    clipBehavior: Clip.antiAlias,
                    child: InkWell(
                      onTap: () =>
                          _openMerchant(item['merchantId']?.toString()),
                      child: Padding(
                        padding: const EdgeInsets.all(13),
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Row(
                              children: [
                                Icon(
                                  Icons.trending_up_rounded,
                                  size: 16,
                                  color: Theme.of(context)
                                      .colorScheme
                                      .inversePrimary,
                                ),
                                const SizedBox(width: 6),
                                Text(
                                  'TRENDING',
                                  style: Theme.of(context).textTheme.labelSmall
                                      ?.copyWith(
                                        color: Theme.of(context)
                                            .colorScheme
                                            .inversePrimary,
                                        fontWeight: FontWeight.w900,
                                        letterSpacing: 0.6,
                                      ),
                                ),
                              ],
                            ),
                            Text(
                              item['name']?.toString() ?? 'Popular item',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: Theme.of(context).textTheme.titleSmall
                                  ?.copyWith(
                                    color: Theme.of(context)
                                        .colorScheme
                                        .onInverseSurface,
                                    fontWeight: FontWeight.w800,
                                  ),
                            ),
                            Text(
                              '${item['merchantName'] ?? 'Local business'} · ${money(item['priceMinor'] as num?, item['currency']?.toString())}',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: Theme.of(context).textTheme.bodySmall
                                  ?.copyWith(
                                    color: Theme.of(context)
                                        .colorScheme
                                        .onInverseSurface
                                        .withValues(alpha: 0.75),
                                  ),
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
        if (communityPosts.isNotEmpty) ...[
          const SizedBox(height: 12),
          ...communityPosts.take(2).map((post) {
            final author = post['authorName']?.toString() ?? 'Community member';
            final body = post['body']?.toString().trim() ?? '';
            return Column(children:[InkWell(
              borderRadius: BorderRadius.circular(16),
              onTap: _openSocial,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 10),
                child: Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      CircleAvatar(
                        radius: 18,
                        backgroundColor: Theme.of(context)
                            .colorScheme
                            .primaryContainer,
                        child: Text(
                          author.isEmpty
                              ? 'C'
                              : author.characters.first.toUpperCase(),
                          style: TextStyle(
                            color: Theme.of(context)
                                .colorScheme
                                .onPrimaryContainer,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                      ),
                      const SizedBox(width: 11),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Row(
                              children: [
                                Expanded(
                                  child: Text(
                                    author,
                                    maxLines: 1,
                                    overflow: TextOverflow.ellipsis,
                                    style: Theme.of(context)
                                        .textTheme
                                        .labelLarge
                                        ?.copyWith(fontWeight: FontWeight.w800),
                                  ),
                                ),
                                if (post['authorType'] == 'merchant' ||
                                    post['authorType'] == 'business')
                                  const Icon(
                                    Icons.verified_rounded,
                                    size: 15,
                                    color: Color(0xFF56816A),
                                  ),
                              ],
                            ),
                            if (body.isNotEmpty) ...[
                              const SizedBox(height: 4),
                              Text(
                                body,
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: Theme.of(context).textTheme.bodySmall,
                              ),
                            ],
                            const SizedBox(height: 7),
                            Text(
                              '${post['likeCount'] ?? 0} likes · ${post['commentCount'] ?? 0} comments',
                              style: Theme.of(context).textTheme.labelSmall
                                  ?.copyWith(
                                    color: Theme.of(context)
                                        .colorScheme
                                        .onSurfaceVariant,
                                  ),
                            ),
                          ],
                        ),
                      ),
                      const SizedBox(width: 8),
                      Icon(
                        Icons.arrow_outward_rounded,
                        size: 17,
                        color: Theme.of(context).colorScheme.onSurfaceVariant,
                      ),
                    ],
                  ),
                ),
              ), const Divider(height: 1)],);
          }),
        ],
        Align(
          alignment: Alignment.centerRight,
          child: TextButton.icon(
            onPressed: _openSocial,
            icon: const Icon(Icons.forum_outlined, size: 18),
            label: const Text('Open community'),
          ),
        ),
      ],
    );
  }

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
              const Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.cloud_off, size: 14, color: Color(0xFFE65100)),
                  SizedBox(width: 5),
                  Text(
                    'Offline',
                    style: TextStyle(
                      fontSize: 12,
                      fontWeight: FontWeight.w700,
                      color: Color(0xFFE65100),
                    ),
                  ),
                ],
              ),
          ],
        ),
        const SizedBox(height: 10),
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
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Deliver to',
                        style: theme.textTheme.labelSmall?.copyWith(
                          color: const Color(0xFF6B7468),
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
                    color: const Color(0xFFE8F5E9),
                    borderRadius: BorderRadius.circular(10),
                  ),
                  child: const Text(
                    'Now',
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w800,
                      color: Color(0xFF2E7D32),
                    ),
                  ),
                ),
                const SizedBox(width: 4),
                const Icon(Icons.keyboard_arrow_down_rounded),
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

  Widget _searchBar() {
    return TextField(
      controller: searchController,
      textInputAction: TextInputAction.search,
      onChanged: _onSearchChanged,
      onSubmitted: _commitSearch,
      onTapOutside: (_) => FocusScope.of(context).unfocus(),
      decoration: InputDecoration(
        hintText: 'Search stores, food, groceries...',
        prefixIcon: const Icon(Icons.search_rounded),
        suffixIcon: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (searchController.text.isNotEmpty)
              IconButton(
                tooltip: 'Clear search',
                icon: const Icon(Icons.close_rounded),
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
              icon: const Icon(Icons.tune_rounded),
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

  Widget _businessKindRail() {
    final theme = Theme.of(context);
    return Semantics(
      label: 'Browse businesses by type',
      child: SizedBox(
        height: 52,
        child: ListView(
          scrollDirection: Axis.horizontal,
          children: [
            _businessKindChip(
              null,
              'All businesses',
              Icons.apps_rounded,
              theme,
            ),
            for (final (kind, label, icon) in _businessKinds)
              _businessKindChip(kind, label, icon, theme),
          ],
        ),
      ),
    );
  }

  Widget _businessKindChip(
    String? kind,
    String label,
    IconData icon,
    ThemeData theme,
  ) {
    return Padding(
      padding: const EdgeInsets.only(right: 6),
      child: ChoiceChip(
        avatar: Icon(icon, size: 16),
        label: Text(label),
        selected: selectedBusinessKind == kind,
        showCheckmark: false,
        side: BorderSide.none,
        visualDensity: VisualDensity.compact,
        selectedColor: theme.colorScheme.secondaryContainer,
        onSelected: (_) => _selectBusinessKind(kind),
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
      items: [
        const FloatingBarItem(
          icon: Icons.grid_view_rounded,
          label: 'Everything',
        ),
        const FloatingBarItem(icon: Icons.storefront_outlined, label: 'Stores'),
        const FloatingBarItem(
          icon: Icons.shopping_basket_outlined,
          label: 'Products',
        ),
        const FloatingBarItem(
          icon: Icons.build_circle_outlined,
          label: 'Services',
        ),
      ],
    );
  }

  Widget _workWithText(String text) {
    return Text(
      text,
      style: Theme.of(context).textTheme.titleMedium
          ?.copyWith(fontWeight: FontWeight.w800, letterSpacing: -0.3),
    );
  }

  Widget _sectionHeader(String title, String subtitle) {
    return Row(
      crossAxisAlignment: CrossAxisAlignment.center,
      children: [
        Container(
          width: 4,
          height: 30,
          margin: const EdgeInsets.only(right: 10),
          decoration: BoxDecoration(
            color: const Color(0xFFE8613D),
            borderRadius: BorderRadius.circular(2),
          ),
        ),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              _workWithText(title),
              const SizedBox(height: 2),
              Text(
                subtitle,
                style: Theme.of(context).textTheme.bodySmall
                    ?.copyWith(color: const Color(0xFF6B7468)),
              ),
            ],
          ),
        ),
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
              TextButton(onPressed: _clearRecent, child: const Text('Clear')),
            ],
          ),
          Wrap(
            spacing: 6,
            runSpacing: 4,
            children: recentSearches
                .map(
                  (term) => ActionChip(
                    avatar: const Icon(Icons.history, size: 16),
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

  Widget _floatingCategoryBar() {
    final items = <FloatingBarItem>[
      const FloatingBarItem(icon: Icons.apps_rounded, label: 'All'),
      for (final category in categories)
        FloatingBarItem(
          icon:
              _categoryIcons[category['slug']?.toString()] ??
              Icons.storefront_rounded,
          label: category['displayName']?.toString() ?? 'Category',
          badge: category['merchantCount']?.toString(),
        ),
      FloatingBarItem(
        icon: Icons.tune_rounded,
        label: 'Filters',
        badge: (openNow || favoritesOnly || sort != 'recommended')
            ? 'ON'
            : null,
      ),
    ];
    final selectedSlug = selectedCategory;
    var selectedIndex = 0;
    if (selectedSlug != null) {
      final categoryIndex = categories.indexWhere(
        (category) => category['slug']?.toString() == selectedSlug,
      );
      if (categoryIndex >= 0) selectedIndex = categoryIndex + 1;
    }
    return SizedBox(
      height: 54,
      child: AnimatedSwitcher(
        duration: const Duration(milliseconds: 150),
        child: loading && categories.isEmpty
            ? const _CategoryBarSkeleton(key: ValueKey('category-skeleton'))
            : FloatingCategoryBar(
                key: const ValueKey('category-bar'),
                semanticsLabel: 'Service categories and filters',
                selectedIndex: selectedIndex,
                minItemWidth: 82,
                onSelected: (index) {
                  if (index == items.length - 1) {
                    _openFilters();
                    return;
                  }
                  if (index == 0) {
                    _selectCategory(null);
                    return;
                  }
                  _selectCategory(categories[index - 1]['slug']?.toString());
                },
                items: items,
              ),
      ),
    );
  }

  Widget _bannerCarousel() {
    final bannerHeight = _bannerHeight(context);
    return Column(
      children: [
        SizedBox(
          height: bannerHeight,
          child: RepaintBoundary(
            child: PageView.builder(
              controller: pageController,
              itemCount: banners.length,
              onPageChanged: (value) => setState(() => promoIndex = value),
              itemBuilder: (context, index) {
                final banner = banners[index];
                final accent = _parseColor(banner['accentColor']?.toString());
                return Padding(
                  padding: const EdgeInsets.only(right: 10),
                  child: InkWell(
                    borderRadius: BorderRadius.circular(22),
                    onTap: () {
                      final merchantId = banner['targetMerchantId']?.toString();
                      final categorySlug = banner['targetCategorySlug']
                          ?.toString();
                      if (merchantId != null && merchantId.isNotEmpty) {
                        _openMerchant(merchantId);
                        return;
                      }
                      searchController.clear();
                      setState(() => searching = false);
                      _selectCategory(categorySlug);
                      final code = banner['code']?.toString();
                      if (code != null) {
                        ScaffoldMessenger.of(context).showSnackBar(
                          SnackBar(content: Text('Use code $code at checkout')),
                        );
                      }
                    },
                    child: Container(
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(22),
                        color: accent ?? const Color(0xFF20261F),
                      ),
                      clipBehavior: Clip.antiAlias,
                      child: Stack(
                        fit: StackFit.expand,
                        children: [
                          if (banner['imageUrl'] != null)
                            AppNetworkImage(
                              url: banner['imageUrl'].toString(),
                              fit: BoxFit.cover,
                              cacheWidth: 900,
                              fallback: const SizedBox.shrink(),
                            ),
                          Positioned.fill(
                            child: DecoratedBox(
                              decoration: BoxDecoration(
                                gradient: LinearGradient(
                                  begin: Alignment.topCenter,
                                  end: Alignment.bottomCenter,
                                  colors: [
                                    Colors.transparent,
                                    Colors.black.withValues(alpha: 0.55),
                                  ],
                                ),
                              ),
                            ),
                          ),
                          Padding(
                            padding: const EdgeInsets.all(20),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              mainAxisAlignment: MainAxisAlignment.end,
                              children: [
                                if (banner['code'] != null)
                                  Container(
                                    padding: const EdgeInsets.symmetric(
                                      horizontal: 8,
                                      vertical: 4,
                                    ),
                                    decoration: BoxDecoration(
                                      color: Colors.white.withValues(
                                        alpha: 0.2,
                                      ),
                                      borderRadius: BorderRadius.circular(8),
                                    ),
                                    child: Text(
                                      'CODE ${banner['code']}',
                                      style: const TextStyle(
                                        color: Colors.white,
                                        fontSize: 10,
                                        fontWeight: FontWeight.w800,
                                        letterSpacing: 0.8,
                                      ),
                                    ),
                                  ),
                                const SizedBox(height: 8),
                                Text(
                                  banner['title']?.toString() ?? 'Offer',
                                  style: const TextStyle(
                                    color: Colors.white,
                                    fontSize: 22,
                                    height: 1.05,
                                    fontWeight: FontWeight.w800,
                                  ),
                                ),
                                const SizedBox(height: 4),
                                Text(
                                  banner['subtitle']?.toString() ?? '',
                                  maxLines: 2,
                                  overflow: TextOverflow.ellipsis,
                                  style: TextStyle(
                                    color: Colors.white.withValues(alpha: 0.85),
                                    fontSize: 12,
                                  ),
                                ),
                                const SizedBox(height: 8),
                                Row(
                                  children: [
                                    Text(
                                      banner['ctaLabel']?.toString() ??
                                          'Explore',
                                      style: const TextStyle(
                                        color: Colors.white,
                                        fontWeight: FontWeight.w800,
                                        fontSize: 12,
                                      ),
                                    ),
                                    const SizedBox(width: 4),
                                    const Icon(
                                      Icons.arrow_forward_rounded,
                                      color: Colors.white,
                                      size: 15,
                                    ),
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
              },
            ),
          ),
        ),
        if (banners.length > 1) ...[
          const SizedBox(height: 8),
          Row(
            mainAxisAlignment: MainAxisAlignment.center,
            children: List.generate(
              banners.length,
              (index) => AnimatedContainer(
                duration: const Duration(milliseconds: 220),
                margin: const EdgeInsets.symmetric(horizontal: 3),
                width: index == promoIndex ? 18 : 6,
                height: 6,
                decoration: BoxDecoration(
                  color: index == promoIndex
                      ? const Color(0xFFE8613D)
                      : const Color(0xFFD9D5C7),
                  borderRadius: BorderRadius.circular(3),
                ),
              ),
            ),
          ),
        ],
      ],
    );
  }

  Widget _statsRow() {
    final stats = asMap(home['stats']);
    return Row(
      children: [
        Expanded(
          child: _statTile(
            citywideMode ? 'City stores' : 'Nearby stores',
            stats['merchantCount']?.toString() ?? '${merchants.length}',
            Icons.storefront_rounded,
          ),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: _statTile(
            'Open now',
            stats['openNowCount']?.toString() ?? '—',
            Icons.bolt_rounded,
          ),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: _statTile(
            'Delivery',
            _deliveryWindow(),
            Icons.delivery_dining_rounded,
          ),
        ),
      ],
    );
  }

  String _deliveryWindow() {
    final values = <int>[];
    for (final merchant in [...featured, ...recommendations]) {
      for (final key in ['etaMinMinutes', 'etaMaxMinutes']) {
        final value = (asMap(merchant)[key] as num?)?.toInt();
        if (value != null) values.add(value);
      }
    }
    if (values.isEmpty) return '—';
    return '${values.reduce((a, b) => a < b ? a : b)}-${values.reduce((a, b) => a > b ? a : b)} min';
  }

  Widget _statTile(String labelText, String value, IconData icon) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6, horizontal: 2),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Container(
            width: 30,
            height: 30,
            decoration: BoxDecoration(
              color: theme.colorScheme.primaryContainer,
              borderRadius: BorderRadius.circular(9),
            ),
            child: Icon(icon, size: 17, color: theme.colorScheme.primary),
          ),
          const SizedBox(height: 8),
          Text(
            value,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: theme.textTheme.titleSmall?.copyWith(
              fontWeight: FontWeight.w700,
            ),
          ),
          Text(
            labelText,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: theme.textTheme.labelSmall?.copyWith(
              color: theme.colorScheme.onSurfaceVariant,
            ),
          ),
        ],
      ),
    );
  }

  Widget _featuredRail() {
    final wide = MediaQuery.sizeOf(context).width >= 700;
    return SizedBox(
      height: wide ? 225 : 205,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        itemCount: featured.length,
        separatorBuilder: (_, _) => const SizedBox(width: 12),
        itemBuilder: (context, index) {
          final merchant = featured[index];
          return _FeaturedMerchantCard(
            key: ValueKey('featured-${merchant['id'] ?? index}'),
            merchant: merchant,
            width: wide ? 260 : 224,
            isFavorite: favorites.contains(merchant['id']?.toString()),
            onFavorite: () => _toggleFavorite(merchant['id']?.toString() ?? ''),
            onTap: () => _openMerchant(merchant['id']?.toString()),
          );
        },
      ),
    );
  }

  Widget _productRail(List<Map<String, dynamic>> items) {
    final wide = MediaQuery.sizeOf(context).width >= 700;
    return SizedBox(
      height: wide ? 205 : 190,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        itemCount: items.length,
        separatorBuilder: (_, _) => const SizedBox(width: 10),
        itemBuilder: (context, index) {
          final product = items[index];
          final merchant = asMap(product['merchant']);
          final images = (product['images'] as List?) ?? const [];
          final image =
              (images.isNotEmpty ? (images.first as Map)['imageUrl'] : null)
                  ?.toString() ??
              product['imageUrl']?.toString();
          final compareAt = (product['compareAtPriceMinor'] as num?)?.toInt();
          final base = (product['basePriceMinor'] as num?)?.toInt() ?? 0;
          final productId = product['id']?.toString() ?? '';
          final isFavorite =
              productId.isNotEmpty && favoriteProducts.contains(productId);
          return SizedBox(
            width: wide ? 168 : 150,
            child: Material(
              color: Colors.transparent,
              borderRadius: BorderRadius.circular(16),
              clipBehavior: Clip.antiAlias,
              child: InkWell(
                borderRadius: BorderRadius.circular(16),
                onTap: () => _openProductDetail(product),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    SizedBox(
                      height: 92,
                      width: double.infinity,
                      child: Stack(
                        children: [
                          AppNetworkImage(
                            url: image,
                            fit: BoxFit.cover,
                            cacheWidth: 320,
                            fallback: const ColoredBox(
                              color: Color(0xFFF0EAD9),
                              child: Icon(
                                Icons.local_mall_rounded,
                                color: Color(0xFFE8613D),
                              ),
                            ),
                          ),
                          Positioned(
                            top: 6,
                            right: 6,
                            child: IconButton(
                              iconSize: 22,
                              padding: EdgeInsets.zero,
                              constraints: const BoxConstraints(),
                              tooltip: isFavorite
                                  ? 'Remove from favorites'
                                  : 'Add to favorites',
                              icon: AnimatedSwitcher(
                                duration: const Duration(milliseconds: 220),
                                transitionBuilder: (child, anim) => ScaleTransition(scale: CurvedAnimation(parent: anim, curve: Curves.easeOutBack), child: child),
                                child: Icon(
                                  isFavorite ? Icons.favorite_rounded : Icons.favorite_border_rounded,
                                  key: ValueKey(isFavorite),
                                  color: isFavorite ? const Color(0xFFE8613D) : const Color(0xFF9E9E9E),
                                ),
                              ),
                              onPressed: () => _toggleFavoriteProduct(
                                product['id']?.toString() ?? '',
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                    Padding(
                      padding: const EdgeInsets.fromLTRB(10, 8, 10, 10),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            product['displayName']?.toString() ?? 'Item',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontWeight: FontWeight.w700,
                              fontSize: 13,
                            ),
                          ),
                          const SizedBox(height: 2),
                          Text(
                            merchant['displayName']?.toString() ?? 'Merchant',
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: const TextStyle(
                              fontSize: 10,
                              color: Color(0xFF6B7468),
                            ),
                          ),
                          const SizedBox(height: 6),
                          Row(
                            children: [
                              Expanded(
                                child: Text(
                                  money(
                                    product['basePriceMinor'] as num?,
                                    product['currency']?.toString() ?? 'ETB',
                                  ),
                                  style: const TextStyle(
                                    fontWeight: FontWeight.w800,
                                    fontSize: 12,
                                  ),
                                ),
                              ),
                              if (compareAt != null && compareAt > base)
                                Text(
                                  money(
                                    compareAt,
                                    product['currency']?.toString() ?? 'ETB',
                                  ),
                                  style: const TextStyle(
                                    fontSize: 10,
                                    color: Color(0xFF8A7B72),
                                    decoration: TextDecoration.lineThrough,
                                  ),
                                ),
                            ],
                          ),
                          if (images.length > 1)
                            Text(
                              '${images.length} photos',
                              style: const TextStyle(
                                fontSize: 10,
                                color: Color(0xFF7A6A5F),
                              ),
                            ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
          );
        },
      ),
    );
  }

  Widget _recentOrderRail() {
    return SizedBox(
      height: 86,
      child: ListView.separated(
        scrollDirection: Axis.horizontal,
        itemCount: recentlyOrdered.length,
        separatorBuilder: (_, _) => const SizedBox(width: 10),
        itemBuilder: (context, index) {
          final entry = recentlyOrdered[index];
          final merchant = asMap(entry['merchant'] ?? entry);
          return SizedBox(
            width: 230,
            child: InkWell(
              borderRadius: BorderRadius.circular(14),
              onTap: () => _openMerchant(merchant['id']?.toString()),
              child: Padding(padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 10), child: Row(children:[
                CircleAvatar(backgroundColor: const Color(0xFFF0EAD9), child: Text((merchant['displayName']?.toString() ?? 'S').characters.first, style: const TextStyle(fontWeight: FontWeight.w800, color: Color(0xFFE8613D)))),
                const SizedBox(width: 12),
                Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisAlignment: MainAxisAlignment.center, children:[
                  Text(merchant['displayName']?.toString() ?? 'Merchant', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13)),
                  const SizedBox(height: 2),
                  const Text('Order again', style: TextStyle(fontSize: 11, color: Color(0xFF68716B))),
                ])),
              ])),
            ),
          );
        },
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
    return _sectionHeader(
      selectedBusinessKind != null
          ? _businessKinds
                .firstWhere((entry) => entry.$1 == selectedBusinessKind)
                .$2
          : selectedCategory == null
          ? 'All businesses'
          : 'Businesses in this category',
      '${merchants.length}${merchantTotal > merchants.length ? ' of $merchantTotal' : ''} stores · ${location.split(',').first}${activeFilters.isEmpty ? '' : ' · ${activeFilters.join(' · ')}'}',
    );
  }

  Widget _merchantGrid(
    List<Map<String, dynamic>> items, {
    bool skeleton = false,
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
    if (error != null && merchants.isEmpty) return _errorState();
    if (!loadingList && merchants.isEmpty) {
      return Column(
        children: [
          EmptyState(
            icon: favoritesOnly
                ? Icons.favorite_border
                : Icons.storefront_outlined,
            title: favoritesOnly ? 'No favorites yet' : 'No stores found',
            message: favoritesOnly
                ? 'Tap the heart on a store to save it here.'
                : 'Try another category, clear filters or switch your delivery location.',
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 10,
            runSpacing: 10,
            alignment: WrapAlignment.center,
            children: [
              if (selectedCategory != null ||
                  selectedBusinessKind != null ||
                  openNow ||
                  favoritesOnly)
                FilledButton.tonalIcon(
                  onPressed: () {
                    setState(() {
                      selectedCategory = null;
                      selectedBusinessKind = null;
                      openNow = false;
                      favoritesOnly = false;
                    });
                    _loadMerchants();
                  },
                  icon: const Icon(Icons.filter_alt_off_rounded),
                  label: const Text('Clear filters'),
                ),
              OutlinedButton.icon(
                onPressed: _showNearbyAgain,
                icon: const Icon(Icons.near_me_rounded),
                label: const Text('Search nearby'),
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
            merchants.isNotEmpty
                ? merchants
                : List<Map<String, dynamic>>.generate(
                    itemCount,
                    (_) => const <String, dynamic>{},
                  ),
            skeleton: merchants.isEmpty,
          ),
        ),
      ],
    );
  }

  Widget _errorState() {
    return Column(
      children: [
        ErrorBanner(message: error ?? 'Something went wrong.'),
        const SizedBox(height: 12),
        Row(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            FilledButton.tonalIcon(
              onPressed: _bootstrap,
              icon: const Icon(Icons.refresh_rounded),
              label: const Text('Try again'),
            ),
            const SizedBox(width: 10),
            OutlinedButton.icon(
              onPressed: _showNearbyAgain,
              icon: const Icon(Icons.near_me_rounded),
              label: const Text('All city'),
            ),
          ],
        ),
      ],
    );
  }

  Widget _homeFeedSection() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SizedBox(
          height: (loading && banners.isEmpty) || banners.isNotEmpty
              ? _bannerHeight(context)
              : 0,
          child: loading && banners.isEmpty
              ? const SkeletonBox(
                  width: double.infinity,
                  height: double.infinity,
                  borderRadius: 22,
                )
              : banners.isNotEmpty
              ? _bannerCarousel()
              : const SizedBox.shrink(),
        ),
        const SizedBox(height: 16),
        _statsRow(),
        if (offers.isNotEmpty) ...[
          const SizedBox(height: 22),
          _sectionHeader(
            'Offers for you',
            'Eligibility is checked again at checkout',
          ),
          const SizedBox(height: 10),
          ...offers.map(
            (offer) => InkWell(
              borderRadius: BorderRadius.circular(14),
              onTap: () async {
                await Clipboard.setData(ClipboardData(text: offer['code'].toString()));
                if (!mounted) return;
                ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Offer code copied')));
              },
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 10),
                child: Row(children:[
                  Container(width: 40, height: 40, decoration: BoxDecoration(color: const Color(0xFFF0EAD9), borderRadius: BorderRadius.circular(12)), child: const Icon(Icons.local_offer_outlined, color: Color(0xFFE8613D))),
                  const SizedBox(width: 12),
                  Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children:[
                    Text(offer['displayName']?.toString() ?? 'Offer', style: const TextStyle(fontWeight: FontWeight.w800)),
                    const SizedBox(height: 2),
                    Text('Minimum ${money(offer['minimumOrderMinor'] as num?, offer['currency']?.toString())} · ${offer['code']}', style: const TextStyle(fontSize: 12, color: Color(0xFF68716B))),
                  ])),
                  const Icon(Icons.copy_rounded, size: 18, color: Color(0xFF68716B)),
                ]),
              ),
            ),
          ),
        ],
        if (recommendations.isNotEmpty) ...[
          const SizedBox(height: 22),
          _sectionHeader(
            'Recommended for you',
            'Highly rated stores serving your location',
          ),
          const SizedBox(height: 10),
          _merchantGrid(recommendations.take(3).toList()),
        ],
        AnimatedSize(
          duration: const Duration(milliseconds: 180),
          alignment: Alignment.topCenter,
          child: featured.isNotEmpty
              ? Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const SizedBox(height: 22),
                    _sectionHeader(
                      'Featured near you',
                      'Curated for ${location.split(',').first}',
                    ),
                    const SizedBox(height: 10),
                    _featuredRail(),
                  ],
                )
              : const SizedBox.shrink(),
        ),
        if (products.isNotEmpty) ...[
          const SizedBox(height: 22),
          _sectionHeader('Popular picks', 'Ready to add to your cart'),
          const SizedBox(height: 10),
          _productRail(products),
        ],
        if (recentlyOrdered.isNotEmpty) ...[
          const SizedBox(height: 22),
          _sectionHeader('Order again', 'Your recent favorites'),
          const SizedBox(height: 10),
          _recentOrderRail(),
        ],
        if (recentlyOrderedProducts.isNotEmpty) ...[
          const SizedBox(height: 22),
          _sectionHeader('Buy it again', 'Products from your previous orders'),
          const SizedBox(height: 10),
          _productRail(recentlyOrderedProducts),
        ],
      ],
    );
  }

  double _bannerHeight(BuildContext context) {
    final width = MediaQuery.sizeOf(context).width;
    return width >= 700
        ? 240.0
        : width >= 400
        ? 190.0
        : 170.0;
  }

  Widget _homeSkeleton() {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        const SkeletonBox(
          width: double.infinity,
          height: 170,
          borderRadius: 22,
        ),
        const SizedBox(height: 18),
        const SkeletonBox(width: 180, height: 20),
        const SizedBox(height: 10),
        SizedBox(
          height: 205,
          child: ListView.separated(
            scrollDirection: Axis.horizontal,
            itemCount: 3,
            separatorBuilder: (_, _) => const SizedBox(width: 12),
            itemBuilder: (_, _) =>
                const SkeletonBox(width: 220, height: 205, borderRadius: 18),
          ),
        ),
        const SizedBox(height: 18),
        ...List.generate(
          2,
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
          ErrorBanner(message: searchError!),
          OutlinedButton(
            onPressed: () => _runSearch(searchController.text.trim()),
            child: const Text('Retry search'),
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
          const SizedBox(height: 8),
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
                leading: Icon(icon, size: 20, color: const Color(0xFFE8613D)),
                title: Text(
                  suggestion['label']?.toString() ?? '',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
                subtitle: Text(suggestion['subtitle']?.toString() ?? ''),
                trailing: const Icon(Icons.north_west_rounded, size: 16),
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
          const SizedBox(height: 12),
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
          const SizedBox(height: 16),
        ],
        if (searchResult.isNotEmpty && items.isEmpty && searchError == null)
          Column(
            children: [
              EmptyState(
                icon: Icons.search_off_rounded,
                title: 'No matches yet',
                message: 'Try a dish, store, product or service name, or switch the filter above.',
                action: OutlinedButton.icon(
                  onPressed: () => _runSearch(searchController.text.trim()),
                  icon: const Icon(Icons.refresh_rounded),
                  label: const Text('Search again'),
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
            const SizedBox(height: 8),
            _merchantGrid(merchantsResult),
            const SizedBox(height: 8),
          ],
          if (productsResult.isNotEmpty) ...[
            Text(
              'Products',
              style: Theme.of(context).textTheme.titleMedium
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 8),
            ...productsResult.map(
              (product) => InkWell(
                borderRadius: BorderRadius.circular(14),
                onTap: () => _openMerchant(asMap(product['merchant'])['id']?.toString()),
                child: Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 10),
                  child: Row(children:[
                    ClipRRect(borderRadius: BorderRadius.circular(12), child: Container(width: 48, height: 48, color: const Color(0xFFF0EAD9), child: product['imageUrl'] != null ? Image.network(product['imageUrl'].toString(), fit: BoxFit.cover, errorBuilder: (context, error, stack) => const Icon(Icons.local_mall_rounded, color: Color(0xFFE8613D), size: 20)) : const Icon(Icons.local_mall_rounded, color: Color(0xFFE8613D), size: 20))),
                    const SizedBox(width: 12),
                    Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children:[
                      Text(product['displayName']?.toString() ?? 'Item', style: const TextStyle(fontWeight: FontWeight.w700)),
                      const SizedBox(height: 2),
                      Text(asMap(product['merchant'])['displayName']?.toString() ?? 'Merchant', style: const TextStyle(fontSize: 12, color: Color(0xFF68716B))),
                    ])),
                    const SizedBox(width: 8),
                    Text(money(product['basePriceMinor'] as num?, product['currency']?.toString() ?? 'ETB'), style: const TextStyle(fontWeight: FontWeight.w800)),
                  ]),
                ),
              ),
            ),
            const SizedBox(height: 8),
          ],
          if (servicesResult.isNotEmpty) ...[
            Text(
              'Services',
              style: Theme.of(context).textTheme.titleMedium
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 8),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: servicesResult
                  .map(
                    (service) => ActionChip(
                      avatar: Icon(
                        _categoryIcons[service['slug']?.toString()] ??
                            Icons.storefront_rounded,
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

  Color? _parseColor(String? value) {
    if (value == null) return null;
    final hex = value.replaceFirst('#', '');
    if (hex.length != 6) return null;
    final parsed = int.tryParse(hex, radix: 16);
    return parsed == null ? null : Color(0xFF000000 | parsed);
  }
}

class _CategoryBarSkeleton extends StatelessWidget {
  const _CategoryBarSkeleton({super.key});

  @override
  Widget build(BuildContext context) {
    return ListView.separated(
      scrollDirection: Axis.horizontal,
      itemCount: 6,
      separatorBuilder: (_, _) => const SizedBox(width: 8),
      itemBuilder: (_, _) =>
          const SkeletonBox(width: 86, height: 54, borderRadius: 27),
    );
  }
}

class _FeaturedMerchantCard extends StatelessWidget {
  const _FeaturedMerchantCard({
    super.key,
    required this.merchant,
    required this.isFavorite,
    required this.onFavorite,
    required this.onTap,
    this.width = 224,
  });

  final Map<String, dynamic> merchant;
  final bool isFavorite;
  final VoidCallback onFavorite;
  final VoidCallback onTap;
  final double width;

  @override
  Widget build(BuildContext context) {
    final cover = merchant['coverImageUrl'] ?? merchant['logoUrl'];
    final rating = merchant['rating']?.toString() ?? '4.8';
    final eta =
        merchant['etaMinMinutes'] != null && merchant['etaMaxMinutes'] != null
        ? '${merchant['etaMinMinutes']}-${merchant['etaMaxMinutes']} min'
        : '25-35 min';
    return SizedBox(
      width: width,
      child: Material(
        color: Colors.transparent,
        borderRadius: BorderRadius.circular(18),
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          borderRadius: BorderRadius.circular(18),
          onTap: onTap,
          child: Stack(
            children: [
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  AspectRatio(
                    aspectRatio: 16 / 9,
                    child: AppNetworkImage(
                      url: cover?.toString(),
                      fit: BoxFit.cover,
                      cacheWidth: 600,
                      fallback: const ColoredBox(
                        color: Color(0xFFF0EAD9),
                        child: Icon(
                          Icons.storefront_rounded,
                          size: 42,
                          color: Color(0xFFE8613D),
                        ),
                      ),
                    ),
                  ),
                  Padding(
                    padding: const EdgeInsets.fromLTRB(12, 10, 12, 12),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          merchant['displayName']?.toString() ?? 'Merchant',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontWeight: FontWeight.w800,
                            fontSize: 14,
                          ),
                        ),
                        const SizedBox(height: 3),
                        Row(
                          children: [
                            const Icon(
                              Icons.star_rounded,
                              size: 15,
                              color: Color(0xFFE8613D),
                            ),
                            const SizedBox(width: 2),
                            Text(
                              rating,
                              style: const TextStyle(
                                fontSize: 11,
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                            const SizedBox(width: 8),
                            const Icon(
                              Icons.access_time_rounded,
                              size: 13,
                              color: Color(0xFF6B7468),
                            ),
                            const SizedBox(width: 2),
                            Expanded(
                              child: Text(
                                eta,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                  fontSize: 11,
                                  color: Color(0xFF6B7468),
                                ),
                              ),
                            ),
                          ],
                        ),
                      ],
                    ),
                  ),
                ],
              ),
              Positioned(
                right: 8,
                top: 8,
                child: Material(
                  color: Colors.white.withValues(alpha: 0.92),
                  shape: const CircleBorder(),
                  child: IconButton(
                    visualDensity: VisualDensity.compact,
                    iconSize: 18,
                    onPressed: onFavorite,
                    icon: Icon(
                      isFavorite
                          ? Icons.favorite_rounded
                          : Icons.favorite_border_rounded,
                      color: isFavorite
                          ? const Color(0xFFE8613D)
                          : const Color(0xFF20261F),
                    ),
                  ),
                ),
              ),
              if (merchant['isFeatured'] == true)
                Positioned(
                  left: 8,
                  top: 8,
                  child: Container(
                    padding: const EdgeInsets.symmetric(
                      horizontal: 7,
                      vertical: 3,
                    ),
                    decoration: BoxDecoration(
                      color: const Color(0xFF20261F),
                      borderRadius: BorderRadius.circular(7),
                    ),
                    child: const Text(
                      'FEATURED',
                      style: TextStyle(
                        color: Colors.white,
                        fontSize: 8,
                        fontWeight: FontWeight.w800,
                        letterSpacing: 0.6,
                      ),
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

part of '../main.dart';

enum _SocialSection { feed, discover, communities, inbox }

String? _socialAbsoluteUrl(String? url) => resolveMediaUrl(url);

Future<void> openNotificationDestination(
  BuildContext context,
  ApiClient client,
  Map<String, dynamic> notification,
) async {
  final data = asMap(notification['data']);
  final category = notification['category']?.toString() ?? 'other';
  final type = notification['type']?.toString() ?? '';
  final orderId = data['orderId']?.toString();
  final conversationId = data['conversationId']?.toString();
  final postId = data['postId']?.toString();
  final communityId = data['communityId']?.toString();

  try {
    if (category == 'order') {
      if (orderId == null || orderId.isEmpty) {
        await Navigator.of(context).push<void>(
          MaterialPageRoute<void>(builder: (_) => OrdersScreen(client: client)),
        );
      } else {
        await Navigator.of(context).push<void>(
          MaterialPageRoute<void>(
            builder: (_) => OrderDetailScreen(client: client, orderId: orderId),
          ),
        );
      }
      return;
    }

    if (category == 'message') {
      if (conversationId != null && type.startsWith('social.')) {
        await Navigator.of(context).push<void>(
          MaterialPageRoute<void>(
            builder: (_) => _SocialConversationScreen(
              client: client,
              conversation: {
                'id': conversationId,
                'status': type.contains('request') ? 'pending' : 'active',
                'counterpartName': notification['title'] ?? 'Conversation',
              },
            ),
          ),
        );
        return;
      }
      if (orderId != null && orderId.isNotEmpty) {
        await Navigator.of(context).push<void>(
          MaterialPageRoute<void>(
            builder: (_) => OrderChatScreen(
              client: client,
              orderId: orderId,
              title: notification['title']?.toString() ?? 'Order messages',
              subtitle: 'Message about your order',
              channel: data['channel']?.toString() ?? 'merchant',
            ),
          ),
        );
        return;
      }
      if (conversationId != null && conversationId.isNotEmpty) {
        final conversations = asList(
          asMap(await client.get('/v1/conversations'))['items'],
        );
        if (!context.mounted) return;
        Map<String, dynamic>? match;
        for (final raw in conversations) {
          final candidate = asMap(raw);
          if (candidate['id']?.toString() == conversationId) {
            match = candidate;
            break;
          }
        }
        final matchedOrderId = match?['orderId']?.toString();
        if (matchedOrderId != null && matchedOrderId.isNotEmpty) {
          await Navigator.of(context).push<void>(
            MaterialPageRoute<void>(
              builder: (_) => OrderChatScreen(
                client: client,
                orderId: matchedOrderId,
                title: notification['title']?.toString() ?? 'Order messages',
                subtitle: match?['orderNumber']?.toString(),
                channel: match?['channel']?.toString() ?? 'merchant',
              ),
            ),
          );
          return;
        }
      }
      await Navigator.of(context).push<void>(
        MaterialPageRoute<void>(
          builder: (_) => SocialScreen(client: client, openInbox: true),
        ),
      );
      return;
    }

    if ((category == 'social' || category == 'community') &&
        postId != null &&
        postId.isNotEmpty) {
      final post = asMap(await client.get('/v1/social/posts/$postId'));
      if (!context.mounted) return;
      await _openSocialPostDetails(context, client, post);
      return;
    }

    if (category == 'community' || communityId != null) {
      await Navigator.of(context).push<void>(
        MaterialPageRoute<void>(
          builder: (_) =>
              SocialScreen(client: client, initialCommunityId: communityId),
        ),
      );
      return;
    }

    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(builder: (_) => SocialScreen(client: client)),
    );
  } catch (cause) {
    if (context.mounted) {
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(cause.toString())));
    }
  }
}

Future<void> _openSocialPostDetails(
  BuildContext context,
  ApiClient client,
  Map<String, dynamic> post, {
  _SocialRealtime? realtime,
}) {
  return _openSocialPostDetailsOnNavigator(
    Navigator.of(context),
    client,
    post,
    realtime: realtime,
  );
}

Future<void> _openSocialPostDetailsOnNavigator(
  NavigatorState navigator,
  ApiClient client,
  Map<String, dynamic> post, {
  _SocialRealtime? realtime,
}) {
  return navigator.push<void>(
    MaterialPageRoute<void>(
      builder: (routeContext) => _SocialPostDetailScreen(
        client: client,
        post: post,
        realtime: realtime ?? _SocialRealtime(client),
        onChanged: () async {},
        onMessage: (account) =>
            _startSocialConversation(routeContext, client, account),
      ),
    ),
  );
}

Future<void> _startSocialConversation(
  BuildContext context,
  ApiClient client,
  Map<String, dynamic> account,
) async {
  final id = account['id']?.toString() ?? '';
  final type = account['type']?.toString() ?? 'user';
  if (id.isEmpty) return;
  final target = switch (type) {
    'merchant' => {'merchantId': id},
    'business' => {'businessAccountId': id},
    _ => {'userId': id},
  };
  final result = asMap(
    await client.post('/v1/social/conversations', {
      ...target,
      'body': 'Hello, I found your profile on delivery_app.',
    }),
  );
  if (!context.mounted) return;
  await Navigator.of(context).push<void>(
    MaterialPageRoute<void>(
      builder: (_) => _SocialConversationScreen(
        client: client,
        conversation: {
          'id': result['id'],
          'status': result['status'],
          'counterpartName': account['displayName'] ?? account['name'],
          'createdByMe': true,
        },
      ),
    ),
  );
}

class SocialScreen extends StatefulWidget {
  const SocialScreen({
    super.key,
    required this.client,
    this.sharedData,
    this.initialCommunityId,
    this.openInbox = false,
  });
  final ApiClient client;
  final DiscoverySharedData? sharedData;
  final String? initialCommunityId;
  final bool openInbox;

  @override
  State<SocialScreen> createState() => _SocialScreenState();
}

class _SocialRealtime {
  _SocialRealtime(this.client) : service = client.realtime;
  final ApiClient client;
  final AppRealtimeService service;
  Stream<RealtimeEvent> get stream => service.events;
  void connect() {}
  void dispose() {}
}

class _FollowEntry {
  _FollowEntry({
    required this.following,
    required this.status,
    required this.followerCount,
    required this.hasFollowState,
    required this.hasFollowerCount,
  });

  bool following;
  String? status;
  int followerCount;
  bool hasFollowState;
  bool hasFollowerCount;

  _FollowEntry copy() => _FollowEntry(
    following: following,
    status: status,
    followerCount: followerCount,
    hasFollowState: hasFollowState,
    hasFollowerCount: hasFollowerCount,
  );
}

class _SocialFollowStore extends ChangeNotifier {
  _SocialFollowStore._(this.client)
    : userId =
          (client.session?.user['id'] ?? client.session?.user['userId'])
              ?.toString() ??
          '' {
    _events = client.realtime.events.listen(_handleEvent);
  }

  static final Expando<_SocialFollowStore> _stores =
      Expando<_SocialFollowStore>('social-follow-store');

  static _SocialFollowStore forClient(ApiClient client) =>
      _stores[client] ??= _SocialFollowStore._(client);

  final ApiClient client;
  final String userId;
  final Map<String, _FollowEntry> _entries = {};
  final Set<String> _busy = {};
  final Map<String, int> _eventVersions = {};
  final Map<String, int> _viewerEventVersions = {};
  late final StreamSubscription<RealtimeEvent> _events;
  int? followingCount;

  @override
  void dispose() {
    _events.cancel();
    super.dispose();
  }

  String _key(String type, String id) => '$type:$id';

  void seed(
    Map<String, dynamic> account, {
    required String type,
    required String id,
  }) {
    if (id.isEmpty) return;
    final key = _key(type, id);
    final existing = _entries[key];
    if (existing == null) {
      _entries[key] = _FollowEntry(
        following: account['isFollowing'] == true,
        status: account['followStatus']?.toString(),
        followerCount: (account['followerCount'] as num?)?.toInt() ?? 0,
        hasFollowState:
            account.containsKey('isFollowing') ||
            account.containsKey('followStatus'),
        hasFollowerCount: account.containsKey('followerCount'),
      );
    } else {
      if (!existing.hasFollowState &&
          (account.containsKey('isFollowing') ||
              account.containsKey('followStatus'))) {
        existing.following = account['isFollowing'] == true;
        existing.status = account['followStatus']?.toString();
        existing.hasFollowState = true;
      }
      if (!existing.hasFollowerCount && account.containsKey('followerCount')) {
        existing.followerCount =
            (account['followerCount'] as num?)?.toInt() ?? 0;
        existing.hasFollowerCount = true;
      }
    }
    if (type == 'user' && id == userId) seedFollowingCount(account);
  }

  void seedFollowingCount(Map<String, dynamic> profile) {
    followingCount ??= (profile['followingCount'] as num?)?.toInt() ?? 0;
  }

  Map<String, dynamic> read(
    Map<String, dynamic> account, {
    String? type,
    String? id,
  }) {
    final accountType =
        type ??
        account['type']?.toString() ??
        account['entityType']?.toString() ??
        'user';
    final accountId =
        id ??
        account['id']?.toString() ??
        account['userId']?.toString() ??
        account['merchantId']?.toString() ??
        account['businessAccountId']?.toString() ??
        '';
    seed(account, type: accountType, id: accountId);
    final entry = _entries[_key(accountType, accountId)];
    if (entry == null) return Map<String, dynamic>.from(account);
    return {
      ...account,
      'followerCount': entry.followerCount,
      'isFollowing': entry.following,
      'followStatus': entry.status,
      if (accountType == 'user' &&
          accountId == userId &&
          followingCount != null)
        'followingCount': followingCount,
    };
  }

  Future<void> toggle(
    Map<String, dynamic> account, {
    String? type,
    String? id,
  }) async {
    final accountType =
        type ??
        account['type']?.toString() ??
        account['entityType']?.toString() ??
        'user';
    final accountId =
        id ??
        account['id']?.toString() ??
        account['userId']?.toString() ??
        account['merchantId']?.toString() ??
        account['businessAccountId']?.toString() ??
        '';
    if (accountId.isEmpty) return;
    seed(account, type: accountType, id: accountId);
    final key = _key(accountType, accountId);
    if (!_busy.add(key)) return;
    final entry = _entries[key]!;
    final previous = entry.copy();
    final previousFollowingCount = followingCount;
    final startingVersion = _viewerEventVersions[key] ?? 0;
    final startingFollowerEventVersion = _eventVersions[key] ?? 0;
    final cancelRequest = entry.status == 'pending';
    final unfollow = entry.following || cancelRequest;
    final privateAccount = account['visibility'] == 'private';

    if (unfollow) {
      entry.following = false;
      entry.status = null;
      if (previous.following) {
        entry.followerCount = (entry.followerCount - 1)
            .clamp(0, 1 << 30)
            .toInt();
        if (followingCount != null) {
          followingCount = (followingCount! - 1).clamp(0, 1 << 30).toInt();
        }
      }
    } else {
      entry.following = !privateAccount;
      entry.status = privateAccount ? 'pending' : 'accepted';
      if (!privateAccount) {
        entry.followerCount++;
        if (followingCount != null) followingCount = followingCount! + 1;
      }
    }
    notifyListeners();
    unawaited(
      HapticFeedback.selectionClick().then<void>((_) {}, onError: (_) {}),
    );

    final path = switch (accountType) {
      'merchant' => '/v1/social/merchants/$accountId/follow',
      'business' => '/v1/social/businesses/$accountId/follow',
      _ => '/v1/social/follow/$accountId',
    };
    try {
      final response = asMap(
        unfollow ? await client.delete(path) : await client.post(path),
      );
      entry.following = response['following'] == true;
      entry.status = response['status']?.toString();
      if (response['followerCount'] is num) {
        entry.followerCount = (response['followerCount'] as num).toInt();
        entry.hasFollowerCount = true;
      }
      entry.hasFollowState = true;
      if (response['followingCount'] is num) {
        followingCount = (response['followingCount'] as num).toInt();
      }
    } catch (_) {
      // A realtime event can arrive before a request times out. In that case
      // its server counts are newer than the optimistic snapshot.
      if ((_viewerEventVersions[key] ?? 0) == startingVersion) {
        if ((_eventVersions[key] ?? 0) != startingFollowerEventVersion) {
          previous.followerCount = entry.followerCount;
          previous.hasFollowerCount = entry.hasFollowerCount;
        }
        _entries[key] = previous;
        followingCount = previousFollowingCount;
      }
      rethrow;
    } finally {
      _busy.remove(key);
      notifyListeners();
    }
  }

  void _handleEvent(RealtimeEvent event) {
    final data = event.data;
    if (event.type != RealtimeEventType.socialEvent) return;
    final accountType = data['accountType']?.toString() ?? 'user';
    final accountId = data['accountId']?.toString() ?? '';
    if (accountId.isEmpty) return;
    final key = _key(accountType, accountId);
    if (data['type'] == 'follow.counts.changed') {
      if (data['followerCount'] is num) {
        final entry = _entries.putIfAbsent(
          key,
          () => _FollowEntry(
            following: false,
            status: null,
            followerCount: (data['followerCount'] as num).toInt(),
            hasFollowState: false,
            hasFollowerCount: true,
          ),
        );
        entry.followerCount = (data['followerCount'] as num).toInt();
        entry.hasFollowerCount = true;
        notifyListeners();
      }
      return;
    }
    if (data['type'] != 'follow.changed') return;
    final actorIsViewer = data['actorUserId']?.toString() == userId;
    final entry = _entries.putIfAbsent(
      key,
      () => _FollowEntry(
        following: actorIsViewer && data['following'] == true,
        status: actorIsViewer ? data['status']?.toString() : null,
        followerCount: (data['followerCount'] as num?)?.toInt() ?? 0,
        hasFollowState: actorIsViewer,
        hasFollowerCount: data['followerCount'] is num,
      ),
    );
    if (data['followerCount'] is num) {
      entry.followerCount = (data['followerCount'] as num).toInt();
      entry.hasFollowerCount = true;
    }
    if (actorIsViewer) {
      _viewerEventVersions[key] = (_viewerEventVersions[key] ?? 0) + 1;
      entry.following = data['following'] == true;
      entry.status = data['status']?.toString();
      entry.hasFollowState = true;
      if (data['followingCount'] is num) {
        followingCount = (data['followingCount'] as num).toInt();
      }
    }
    _eventVersions[key] = (_eventVersions[key] ?? 0) + 1;
    notifyListeners();
  }
}

class SocialFollowCounts extends ChangeNotifier {
  SocialFollowCounts(ApiClient client)
    : _store = _SocialFollowStore.forClient(client) {
    _store.addListener(_forward);
  }

  final _SocialFollowStore _store;

  void _forward() => notifyListeners();

  void seedOwnProfile(Map<String, dynamic> profile, String userId) =>
      _store.seed(profile, type: 'user', id: userId);

  Map<String, dynamic> readOwnProfile(
    Map<String, dynamic> profile,
    String userId,
  ) => _store.read(profile, type: 'user', id: userId);

  int? get followingCount => _store.followingCount;

  @override
  void dispose() {
    _store.removeListener(_forward);
    super.dispose();
  }
}

class _SocialAvatar extends StatefulWidget {
  const _SocialAvatar({
    required this.client,
    required this.name,
    required this.radius,
    this.url,
  });

  final ApiClient client;
  final String name;
  final String? url;
  final double radius;

  @override
  State<_SocialAvatar> createState() => _SocialAvatarState();
}

class _SocialAvatarState extends State<_SocialAvatar> {
  Future<Uint8List>? _bytes;
  String? _apiPath;

  @override
  void initState() {
    super.initState();
    _resolveImage();
  }

  @override
  void didUpdateWidget(covariant _SocialAvatar oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.url != widget.url) _resolveImage();
  }

  void _resolveImage() {
    final value = widget.url?.trim();
    _apiPath = null;
    _bytes = null;
    if (value == null || value.isEmpty) return;
    if (value.startsWith('/')) {
      _apiPath = value;
    } else {
      final uri = Uri.tryParse(value);
      final base = Uri.tryParse(apiBaseUrl);
      if (uri != null && base != null && uri.origin == base.origin) {
        _apiPath = '${uri.path}${uri.hasQuery ? '?${uri.query}' : ''}';
      }
    }
    if (_apiPath != null) _bytes = widget.client.getBytes(_apiPath!);
  }

  Widget _fallbackChild() => Text(
    widget.name.trim().isEmpty
        ? '•'
        : widget.name.characters.first.toUpperCase(),
  );

  Widget _fallback() =>
      CircleAvatar(radius: widget.radius, child: _fallbackChild());

  @override
  Widget build(BuildContext context) {
    if (_bytes != null) {
      return FutureBuilder<Uint8List>(
        future: _bytes,
        builder: (context, snapshot) => CircleAvatar(
          radius: widget.radius,
          backgroundImage: snapshot.hasData
              ? MemoryImage(snapshot.data!)
              : null,
          child: snapshot.hasData ? null : _fallbackChild(),
        ),
      );
    }
    final value = widget.url?.trim();
    if (value == null || value.isEmpty) return _fallback();
    final resolved = _socialAbsoluteUrl(value) ?? value;
    final diameter = widget.radius * 2;
    return ClipOval(
      child: CachedAppImage(
        url: resolved,
        width: diameter,
        height: diameter,
        memCacheWidth: bucketDecodeWidth(diameter, 3, maxWidth: 360),
        fit: BoxFit.cover,
        useBlurPlaceholder: false,
        showRetry: false,
        fallback: _fallback(),
      ),
    );
  }
}

class _DiscoverCatalogsState {
  const _DiscoverCatalogsState({
    this.catalogs = const [],
    this.loading = true,
    this.error,
  });

  final List<DiscoverCatalogOption> catalogs;
  final bool loading;
  final String? error;
}

class _DiscoverResultsState {
  const _DiscoverResultsState({
    this.data = const {},
    this.loading = false,
    this.error,
  });

  final Map<String, dynamic> data;
  final bool loading;
  final String? error;
}

class _DiscoverHighlightsState {
  const _DiscoverHighlightsState({
    this.posts = const [],
    this.communities = const [],
    this.loading = false,
    this.error,
  });

  final List<Map<String, dynamic>> posts;
  final List<Map<String, dynamic>> communities;
  final bool loading;
  final String? error;
}

Widget _emptyState(
  BuildContext context,
  String title,
  String body,
  IconData icon,
) => Padding(
  padding: const EdgeInsets.symmetric(vertical: 40, horizontal: 18),
  child: Column(
    children: [
      Icon(icon, size: 42, color: AppColors.muted(context)),
      SizedBox(height: 12),
      Text(
        title,
        style: TextStyle(fontWeight: FontWeight.w800, fontSize: 17),
      ),
      SizedBox(height: 5),
      Text(
        body,
        textAlign: TextAlign.center,
        style: TextStyle(color: AppColors.muted(context)),
      ),
    ],
  ),
);

class _CommunityListState {
  const _CommunityListState({
    this.items = const [],
    this.loading = true,
    this.error,
    this.offset = 0,
    this.hasMore = false,
    this.loadingMore = false,
  });

  final List<Map<String, dynamic>> items;
  final bool loading;
  final String? error;
  final int offset;
  final bool hasMore;
  final bool loadingMore;
}

class _CommunityCatalogSelector extends StatelessWidget {
  const _CommunityCatalogSelector({
    required this.catalogs,
    required this.selectedCatalog,
    required this.loading,
    required this.error,
    required this.onSelect,
    required this.onRetry,
  });

  final List<DiscoverCatalogOption> catalogs;
  final ValueNotifier<String?> selectedCatalog;
  final bool loading;
  final String? error;
  final ValueChanged<String?> onSelect;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    if (loading) {
      return Semantics(
        label: l10n.communityCatalogLoading,
        liveRegion: true,
        child: SizedBox(
          height: 56,
          child: ListView.separated(
            scrollDirection: Axis.horizontal,
            padding: EdgeInsets.zero,
            itemCount: 3,
            separatorBuilder: (_, _) => SizedBox(width: 8),
            itemBuilder: (_, index) => Padding(
              padding: const EdgeInsets.symmetric(vertical: 4),
              child: SkeletonBox(
                width: 96 + index * 16,
                height: 48,
                borderRadius: 24,
              ),
            ),
          ),
        ),
      );
    }
    if (error != null) {
      return Row(
        children: [
          Expanded(
            child: Text(
              l10n.communityCatalogError,
              style: Theme.of(context).textTheme.bodyMedium,
            ),
          ),
          TextButton.icon(
            key: const ValueKey('community-catalog-retry'),
            onPressed: onRetry,
            icon: Icon(Icons.refresh_rounded),
            label: Text(l10n.communityRetry),
          ),
        ],
      );
    }
    return ValueListenableBuilder<String?>(
      valueListenable: selectedCatalog,
      builder: (context, selected, _) => SizedBox(
        height: 56,
        child: ListView.separated(
          key: const ValueKey('community-catalog-list'),
          scrollDirection: Axis.horizontal,
          padding: EdgeInsets.zero,
          itemCount: catalogs.length + 1,
          separatorBuilder: (_, _) => SizedBox(width: 8),
          itemBuilder: (context, index) {
            if (index == 0) {
              return _chip(
                key: const ValueKey('community-catalog-chip-all'),
                context: context,
                slug: null,
                label: l10n.discoverCatalogAll,
                semanticsLabel: l10n.discoverCatalogAll,
                icon: Icons.apps_rounded,
                selected: selected == null,
              );
            }
            final option = catalogs[index - 1];
            return _chip(
              key: ValueKey('community-catalog-chip-${option.slug}'),
              context: context,
              slug: option.slug,
              label: option.displayName,
              semanticsLabel: l10n.communityCatalogSemantics(
                option.displayName,
              ),
              icon: discoveryCategoryIcon(option.slug),
              selected: selected == option.slug,
            );
          },
        ),
      ),
    );
  }

  Widget _chip({
    required Key key,
    required BuildContext context,
    required String? slug,
    required String label,
    required String semanticsLabel,
    required IconData icon,
    required bool selected,
  }) {
    return Semantics(
      button: true,
      selected: selected,
      label: semanticsLabel,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 48),
        child: ChoiceChip(
          key: key,
          avatar: Icon(icon, size: 18),
          label: Text(label),
          selected: selected,
          showCheckmark: false,
          visualDensity: VisualDensity.standard,
          onSelected: (_) => onSelect(slug),
        ),
      ),
    );
  }
}

class _SocialScreenState extends State<SocialScreen> {
  _SocialSection section = _SocialSection.feed;
  List<Map<String, dynamic>> posts = [];
  List<Map<String, dynamic>> trending = [];
  List<Map<String, dynamic>> communities = [];
  Map<String, dynamic> communityDetails = {};
  List<Map<String, dynamic>> conversations = [];
  String? inboxError;
  bool inboxLoading = false;
  List<Map<String, dynamic>> followRequests = [];
  Map<String, dynamic> actors = {};
  final ValueNotifier<String?> _selectedCatalog = ValueNotifier<String?>(null);
  final ValueNotifier<_DiscoverCatalogsState> _catalogState = ValueNotifier(
    const _DiscoverCatalogsState(),
  );
  final ValueNotifier<_DiscoverResultsState> _discoverState = ValueNotifier(
    const _DiscoverResultsState(),
  );
  final ValueNotifier<_DiscoverHighlightsState> _discoverHighlights =
      ValueNotifier(const _DiscoverHighlightsState());
  final ValueNotifier<String?> _communityCatalog = ValueNotifier<String?>(null);
  final ValueNotifier<_DiscoverCatalogsState> _communityCatalogState =
      ValueNotifier(const _DiscoverCatalogsState());
  final ValueNotifier<_CommunityListState> _communityListState = ValueNotifier(
    const _CommunityListState(),
  );
  final TextEditingController _communitySearchController =
      TextEditingController();
  Timer? _communitySearchDebounce;
  int _discoverGeneration = 0;
  int _catalogGeneration = 0;
  int _communityCatalogGeneration = 0;
  Map<String, dynamic> discoveryHome = {};
  List<Map<String, dynamic>> nearbyBusinesses = [];
  late final DiscoverySharedData _sharedData;
  late final _SocialFollowStore _followStore;
  late final bool _ownsSharedData;
  late final LocalFeedCache _listCache;
  bool loading = true;
  bool homeScrolled = false;
  late final FloatingBarsController _standaloneBarsController =
      FloatingBarsController();
  String? error;
  String? selectedCommunityId;
  String? _postsCommunityId;
  String? feedNextCursor;
  bool hasMorePosts = true;
  bool loadingMorePosts = false;
  bool _feedRefreshFailed = false;
  bool _recordedFirstContent = false;
  Timer? _realtimeConnectTimer;
  final Map<int, double> _postVisibility = <int, double>{};
  int _activePostIndex = 0;
  Timer? _mediaPrefetchDebounce;
  final Set<String> _protectedVideoUrls = <String>{};
  final searchController = TextEditingController();
  final PageController _forYouRailController = PageController(
    viewportFraction: .82,
  );
  final PageController _nearbyRailController = PageController(
    viewportFraction: .82,
  );
  _SocialRealtime? _realtime;
  StreamSubscription<RealtimeEvent>? _realtimeSub;
  StreamSubscription<String>? _readCacheSub;
  ValueNotifier<Map<String, Map<String, dynamic>>>? _postStats;

  Future<void> refreshPosts() {
    _invalidateFeedReads();
    return _load(refreshDiscovery: true);
  }

  void _invalidateFeedReads() {
    widget.client.invalidateReadCache('/v1/social/feed');
    widget.client.invalidateReadCache('/v1/social/communities');
    widget.client.invalidateReadCache('/v1/social/trending');
    widget.client.invalidateReadCache('/v1/discovery');
    widget.client.invalidateReadCache('/v1/merchants');
  }

  String get _currentFeedPath {
    final communityId = selectedCommunityId;
    return communityId == null
        ? '/v1/social/feed?limit=${SocialApiLimits.pageSize}'
        : '/v1/social/communities/$communityId/posts?limit=${SocialApiLimits.pageSize}';
  }

  String get _currentDiscoverPath {
    final query = Uri.encodeQueryComponent(searchController.text.trim());
    final catalog = _selectedCatalog.value;
    final catalogPart = catalog == null
        ? ''
        : '&catalog=${Uri.encodeQueryComponent(catalog)}';
    return '/v1/social/discover?limit=${SocialApiLimits.pageSize}&q=$query$catalogPart';
  }
  String? get composeCommunityId => selectedCommunityId;

  String get _feedScope {
    final id = widget.client.session?.user['id']?.toString();
    return (id == null || id.isEmpty) ? 'anon' : id;
  }

  String _feedCacheNameFor([String? communityId]) {
    final id = communityId?.trim();
    if (id == null || id.isEmpty) return 'posts.global';
    return 'posts.community.$id';
  }

  void _noteFirstContent(bool fromCache) {
    if (_recordedFirstContent) return;
    _recordedFirstContent = true;
    PerfMonitor.instance.recordFirstContent(
      fromCache: fromCache,
      source: 'social-feed',
    );
  }

  void _noteFeedRefresh(bool fromCache) {
    if (!_recordedFirstContent) {
      _noteFirstContent(fromCache);
      return;
    }
    PerfMonitor.instance.recordFeedRefresh(servedFromCache: fromCache);
  }

  @override
  void initState() {
    super.initState();
    _ownsSharedData = widget.sharedData == null;
    _sharedData =
        widget.sharedData ?? DiscoverySharedData.forClient(widget.client);
    _sharedData.addListener(_onDiscoveryDataChanged);
    _followStore = _SocialFollowStore.forClient(widget.client);
    _followStore.addListener(_onFollowStoreChanged);
    selectedCommunityId = widget.initialCommunityId;
    _postsCommunityId = selectedCommunityId;
    if (widget.openInbox) section = _SocialSection.inbox;
    _selectedCatalog.value = widget.client.storage.discoverCatalog;
    _communityCatalog.value = widget.client.storage.communityCatalog;
    _listCache = LocalFeedCache(
      backend: sharedListCacheBackend,
      scopeId: _feedScope,
    );
    _hydrateFromDisk();
    _seedFromReadCache();
    _readCacheSub = widget.client.cacheUpdates.listen(_onReadCacheUpdated);
    if (posts.isNotEmpty) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _noteFirstContent(true);
      });
    }
    unawaited(_loadCatalogs());
    unawaited(_loadCommunityCatalogs());
    unawaited(_loadCommunities(reset: true));
    _realtime = _SocialRealtime(widget.client);
    _postStats = widget.client.realtime.postStats;
    _postStats!.addListener(_onPostStatsChanged);
    _realtimeSub = _realtime!.stream.listen((event) {
      if (event.type == RealtimeEventType.socialEvent) {
        unawaited(_handleRealtime(event.data));
      }
      if (event.type == RealtimeEventType.reconnected) {
        unawaited(_load());
        unawaited(_refreshConversations());
        unawaited(_refreshFollowRequests());
      }
      if (event.type == RealtimeEventType.communityEvent ||
          event.type == RealtimeEventType.communityResume) {
        unawaited(_load());
        unawaited(_loadCommunities(reset: true));
      }
      if (event.type == RealtimeEventType.notificationCreated) {
        final type = event.data['type']?.toString() ?? '';
        final category = event.data['category']?.toString() ?? '';
        if (type.startsWith('social.message') ||
            type.startsWith('social.message_request')) {
          unawaited(_refreshConversations());
        }
        if (type.startsWith('social.follow') || category == 'social') {
          unawaited(_refreshFollowRequests());
        }
      }
      final eventType = event.data['type']?.toString() ?? '';
      if (eventType == 'message.created' || eventType == 'message.read') {
        unawaited(_refreshConversations());
      }
    });
    _realtimeConnectTimer = Timer(const Duration(milliseconds: 700), () {
      if (!mounted) return;
      try {
        _realtime?.connect();
      } catch (_) {}
    });
    unawaited(_load());
  }

  void _hydrateFromDisk() {
    try {
      final postSnap = _listCache.readSnapshot(
        _feedCacheNameFor(selectedCommunityId),
      );
      if (postSnap != null && postSnap.items.isNotEmpty) {
        posts = postSnap.items;
        feedNextCursor = postSnap.nextCursor;
        hasMorePosts =
            postSnap.nextCursor != null || postSnap.items.length >= 25;
        loading = false;
      }
      trending = asMapList(_listCache.readValue('trending'));
      conversations = asMapList(_listCache.readValue('conversations'));
      followRequests = asMapList(_listCache.readValue('followRequests'));
      final actorsRaw = _listCache.readValue('actors');
      if (actorsRaw is Map) actors = Map<String, dynamic>.from(actorsRaw);
      final home = _listCache.readValue('discovery.home');
      if (home is Map) discoveryHome = Map<String, dynamic>.from(home);
      final nearby = _listCache.readValue('discovery.nearby');
      nearbyBusinesses = asMapList(nearby);
      final comm = _listCache.readValue('social.communities.default');
      if (comm is Map) {
        final items = asMapList(comm['items']);
        if (items.isNotEmpty && _communityListState.value.items.isEmpty) {
          _communityListState.value = _CommunityListState(
            items: items,
            loading: false,
            error: null,
            offset: (comm['offset'] as num?)?.toInt() ?? items.length,
            hasMore: comm['hasMore'] == true,
            loadingMore: false,
          );
        }
      }
      final discoverRaw = _listCache.readValue('social.discover.default');
      if (discoverRaw is Map && _discoverState.value.data.isEmpty) {
        _discoverState.value = _DiscoverResultsState(
          data: Map<String, dynamic>.from(discoverRaw),
        );
      }
    } catch (_) {}
  }

  @override
  void dispose() {
    _readCacheSub?.cancel();
    _standaloneBarsController.dispose();
    _mediaPrefetchDebounce?.cancel();
    for (final url in _protectedVideoUrls) {
      VideoDiskCache.instance.markProtected(url, false);
    }
    _protectedVideoUrls.clear();
    _realtimeConnectTimer?.cancel();
    _realtimeSub?.cancel();
    _postStats?.removeListener(_onPostStatsChanged);
    _realtime?.dispose();
    _sharedData.removeListener(_onDiscoveryDataChanged);
    _followStore.removeListener(_onFollowStoreChanged);
    if (_ownsSharedData) _sharedData.dispose();
    _forYouRailController.dispose();
    _nearbyRailController.dispose();
    _communitySearchDebounce?.cancel();
    searchController.dispose();
    _communitySearchController.dispose();
    _selectedCatalog.dispose();
    _catalogState.dispose();
    _discoverState.dispose();
    _communityCatalog.dispose();
    _communityCatalogState.dispose();
    _communityListState.dispose();
    super.dispose();
  }

  void _seedFromReadCache() {
    if (posts.isEmpty) {
      final cached = widget.client.readCached(_currentFeedPath);
      if (cached is Map) {
        final fresh = asList(cached['items']);
        if (fresh.isNotEmpty) {
          posts = <Map<String, dynamic>>[
            for (final item in fresh) Map<String, dynamic>.from(item),
          ];
          feedNextCursor = cached['nextCursor']?.toString();
          hasMorePosts = feedNextCursor != null || fresh.length >= 30;
          loading = false;
        }
      }
    }
    final cachedTrending = widget.client.readCached(
      '/v1/social/trending?limit=${SocialApiLimits.pageSize}',
    );
    if (cachedTrending is Map && asList(cachedTrending['items']).isNotEmpty) {
      trending = asList(cachedTrending['items']);
    }
    final cachedActors = widget.client.readCached('/v1/social/actors/me');
    if (cachedActors is Map && cachedActors.isNotEmpty) {
      actors = Map<String, dynamic>.from(cachedActors);
    }
  }

  /// Applies background SWR cache replacements in place without touching the
  /// network or resetting scroll. Never calls `get`, so updates cannot loop.
  void _onReadCacheUpdated(String path) {
    if (!mounted) return;
    if (path == _currentFeedPath) {
      final value = widget.client.readCached(path);
      if (value is! Map || selectedCommunityId != _postsCommunityId) return;
      final fresh = asList(value['items']);
      if (fresh.isEmpty && posts.isNotEmpty) return;
      final nextCursor = value['nextCursor']?.toString();
      setState(() {
        final hadMorePages = posts.length > fresh.length;
        posts = posts.isEmpty
            ? <Map<String, dynamic>>[
                for (final item in fresh) Map<String, dynamic>.from(item),
              ]
            : mergeFeedItemsInPlace(posts, fresh, maxItems: 120);
        if (!hadMorePages) {
          feedNextCursor = (nextCursor != null && nextCursor.isNotEmpty)
              ? nextCursor
              : null;
          hasMorePosts = selectedCommunityId == null
              ? (feedNextCursor != null || fresh.length >= 30)
              : fresh.length >= 30;
        }
        loading = false;
        error = null;
      });
      widget.client.realtime.seedPostStats([...posts, ...trending]);
      unawaited(
        _listCache.saveSnapshot(
          _feedCacheNameFor(selectedCommunityId),
          items: posts,
          nextCursor: feedNextCursor,
        ),
      );
      return;
    }
    if (path == '/v1/social/trending?limit=${SocialApiLimits.pageSize}') {
      final value = widget.client.readCached(path);
      if (value is Map && asList(value['items']).isNotEmpty) {
        setState(() => trending = asList(value['items']));
      }
      return;
    }
    if (path == '/v1/social/actors/me') {
      final value = widget.client.readCached(path);
      if (value is Map && value.isNotEmpty) {
        setState(() => actors = Map<String, dynamic>.from(value));
      }
      return;
    }
    if (path.startsWith('/v1/social/discover?')) {
      if (path != _currentDiscoverPath || _discoverState.value.loading) return;
      final value = widget.client.readCached(path);
      if (value is Map && value.isNotEmpty) {
        _discoverState.value = _DiscoverResultsState(data: asMap(value));
      }
      return;
    }
    if (path.startsWith('/v1/social/communities?') &&
        _communitySearchController.text.trim().isEmpty) {
      if (_communityListState.value.loading) return;
      final value = widget.client.readCached(path);
      if (value is! Map) return;
      final all = asList(value['items']);
      if (all.isEmpty) return;
      _communityListState.value = _CommunityListState(
        items: mergeFeedItemsInPlace(_communityListState.value.items, all),
        loading: false,
        offset: _communityListState.value.offset,
        hasMore: _communityListState.value.hasMore,
      );
      return;
    }
    final communityId = selectedCommunityId;
    if (communityId != null &&
        path == '/v1/communities/$communityId' &&
        selectedCommunityId == communityId) {
      final value = widget.client.readCached(path);
      if (value is Map && value.isNotEmpty) {
        setState(() => communityDetails = Map<String, dynamic>.from(value));
      }
    }
  }

  void _onDiscoveryDataChanged() {
    if (!mounted) return;
    setState(() {
      discoveryHome = _sharedData.home;
      nearbyBusinesses = _sharedData.nearby;
    });
  }

  void _onFollowStoreChanged() {
    if (mounted) setState(() {});
  }

  void _onPostStatsChanged() {
    if (!mounted) return;
    final stats = _postStats?.value ?? const {};
    final myId =
        (widget.client.session?.user['id'] ??
                widget.client.session?.user['userId'])
            ?.toString();
    Map<String, dynamic> patch(dynamic raw) {
      final p = asMap(raw);
      final id = p['id']?.toString();
      final event = id == null ? null : stats[id];
      if (event == null) return p;
      final next = Map<String, dynamic>.from(p);
      if (event['likeCount'] is num) next['likeCount'] = event['likeCount'];
      if (event['commentCount'] is num) {
        next['commentCount'] = event['commentCount'];
      }
      if (event['shareCount'] is num) next['shareCount'] = event['shareCount'];
      if (event['repostCount'] is num) {
        next['repostCount'] = event['repostCount'];
      }
      if (event['viewerReposted'] is bool &&
          myId != null &&
          event['actorUserId']?.toString() == myId) {
        next['viewerReposted'] = event['viewerReposted'];
      }
      return next;
    }

    setState(() {
      posts = posts.map(patch).toList();
      trending = trending.map(patch).toList();
    });
  }

  Future<void> _handleRealtime(Map<String, dynamic> event) async {
    final type = event['type']?.toString();
    if (type == 'profile.avatar.updated') {
      final userId = event['userId']?.toString();
      final nextAvatar = event['avatarUrl']?.toString();
      final myId =
          (widget.client.session?.user['id'] ??
                  widget.client.session?.user['userId'])
              ?.toString();
      if (userId != null && userId == myId) {
        final previous = resolveMediaUrl(
          widget.client.session?.user['avatarUrl']?.toString(),
        );
        await evictCachedAppImage(previous);
        widget.client.session?.user['avatarUrl'] = nextAvatar;
      }
      await widget.client.storage.clearApiCache();
      await _load();
      return;
    }
    if (type == 'merchant.profile.updated') {
      await widget.client.storage.clearApiCache();
      unawaited(_sharedData.refreshAll());
      await _load();
      return;
    }
    final postId = event['postId']?.toString();
    if (postId == null) return;
    final myId =
        (widget.client.session?.user['id'] ??
                widget.client.session?.user['userId'])
            ?.toString();
    final actorId = event['actorUserId']?.toString();
    final fromMe = myId != null && actorId == myId;
    if (!mounted) return;
    if (type == 'post.created') {
      if (fromMe) return;
      await _load();
      return;
    }
    if (type == 'post.deleted') {
      setState(() {
        posts = posts
            .where((p) => asMap(p)['id']?.toString() != postId)
            .toList();
        trending = trending
            .where((p) => asMap(p)['id']?.toString() != postId)
            .toList();
      });
      return;
    }
    if (type == 'post.updated') {
      if (fromMe) return;
      try {
        final fresh = asMap(
          await widget.client.get('/v1/social/posts/$postId'),
        );
        if (!mounted) return;
        setState(() {
          posts = posts
              .map((p) => asMap(p)['id']?.toString() == postId ? fresh : p)
              .toList();
          trending = trending
              .map((p) => asMap(p)['id']?.toString() == postId ? fresh : p)
              .toList();
        });
      } catch (_) {}
      return;
    }
    if (type == 'post.stats') return;
  }

  Future<void> _load({
    bool first = false,
    bool refreshDiscovery = false,
  }) async {
    final communityId = selectedCommunityId;
    final switchedCommunity = _postsCommunityId != communityId;
    _postsCommunityId = communityId;
    if (mounted) {
      setState(() {
        loading = posts.isEmpty;
        error = posts.isEmpty ? null : error;
        if (switchedCommunity) {
          posts = [];
          _activePostIndex = 0;
          _postVisibility.clear();
          feedNextCursor = null;
          hasMorePosts = true;
          loadingMorePosts = false;
          loading = true;
          error = null;
        }
      });
    }

    final feedPath = communityId == null
        ? '/v1/social/feed?limit=${SocialApiLimits.pageSize}'
        : '/v1/social/communities/$communityId/posts?limit=${SocialApiLimits.pageSize}';

    Future<void> loadFeed() async {
      try {
        final result = asMap(await widget.client.get(feedPath));
        if (!mounted || selectedCommunityId != communityId) return;
        final fresh = asList(result['items']);
        final nextCursor = result['nextCursor']?.toString();
        final merged = switchedCommunity || posts.isEmpty
            ? <Map<String, dynamic>>[
                for (final item in fresh) Map<String, dynamic>.from(item),
              ]
            : mergeFeedItemsInPlace(posts, fresh, maxItems: 120);
        setState(() {
          posts = merged;
          feedNextCursor = (nextCursor != null && nextCursor.isNotEmpty)
              ? nextCursor
              : null;
          hasMorePosts = communityId == null
              ? (feedNextCursor != null || fresh.length >= 30)
              : fresh.length >= 30;
          loading = false;
          _feedRefreshFailed = false;
          error = posts.isEmpty ? error : null;
        });
        widget.client.realtime.seedPostStats([...posts, ...trending]);
        _noteFeedRefresh(false);
        unawaited(
          _listCache.saveSnapshot(
            _feedCacheNameFor(communityId),
            items: posts,
            nextCursor: feedNextCursor,
          ),
        );
        unawaited(_prefetchUpcomingPostMedia());
      } catch (cause) {
        if (!mounted || selectedCommunityId != communityId) return;
        final hasCache = posts.isNotEmpty;
        setState(() {
          loading = false;
          _feedRefreshFailed = true;
          if (!hasCache) error = cause.toString();
        });
        if (hasCache) _noteFeedRefresh(true);
      }
    }

    Future<void> loadSecondary() async {
      final futures = <Future<void>>[
        () async {
          try {
            final result = asMap(
              await widget.client.get('/v1/social/trending?limit=${SocialApiLimits.pageSize}'),
            );
            if (!mounted) return;
            setState(() => trending = asList(result['items']));
            widget.client.realtime.seedPostStats([...posts, ...trending]);
            unawaited(_listCache.saveValue('trending', trending));
          } catch (_) {}
        }(),
        () async {
          try {
            final result = asMap(
              await widget.client.get('/v1/social/conversations?limit=${SocialApiLimits.maxPageSize}'),
            );
            if (!mounted) return;
            setState(() {
              conversations = asList(result['items']);
              inboxError = null;
            });
            unawaited(_listCache.saveValue('conversations', conversations));
          } catch (cause) {
            if (!mounted) return;
            final message = cause is ApiException ? cause.message.trim() : '';
            final generic = message.isEmpty ||
                message.toLowerCase() == 'internal server error' ||
                message == 'Something went wrong. Please try again.' ||
                message == 'Request failed. Please try again.';
            setState(() {
              inboxError = generic ? 'Could not load inbox. Please try again.' : message;
            });
          }
        }(),
        () async {
          try {
            final result = asMap(
              await widget.client.get('/v1/social/actors/me'),
            );
            if (!mounted) return;
            setState(() => actors = asMap(result));
            unawaited(_listCache.saveValue('actors', actors));
          } catch (_) {}
        }(),
        () async {
          try {
            final result = asMap(
              await widget.client.get('/v1/social/follow-requests?limit=${SocialApiLimits.pageSize}'),
            );
            if (!mounted) return;
            setState(() => followRequests = asList(result['items']));
            unawaited(_listCache.saveValue('followRequests', followRequests));
          } catch (_) {}
        }(),
        () async {
          try {
            final home = await _sharedData.loadHome(
              _sharedData.homePath,
              refresh: refreshDiscovery || first,
            );
            if (!mounted) return;
            setState(() => discoveryHome = asMap(home));
            unawaited(_listCache.saveValue('discovery.home', discoveryHome));
          } catch (_) {}
        }(),
        () async {
          try {
            final nearby = await _sharedData.loadNearby(
              _sharedData.nearbyPath,
              refresh: refreshDiscovery || first,
            );
            if (!mounted) return;
            setState(() => nearbyBusinesses = asList(nearby['items']));
            unawaited(
              _listCache.saveValue('discovery.nearby', nearbyBusinesses),
            );
          } catch (_) {}
        }(),
        if (communityId != null)
          () async {
            try {
              final details = asMap(
                await widget.client.get('/v1/communities/$communityId'),
              );
              if (!mounted || selectedCommunityId != communityId) return;
              setState(() => communityDetails = details);
            } catch (_) {}
          }(),
        if (section == _SocialSection.discover) _searchPeople(),
      ];
      await Future.wait(futures);
    }

    await loadFeed();
    if (!mounted) return;
    unawaited(loadSecondary());
  }

  Future<void> _loadMorePosts() async {
    if (loadingMorePosts || !hasMorePosts || posts.isEmpty || loading) return;
    final communityId = selectedCommunityId;
    setState(() => loadingMorePosts = true);
    try {
      String path;
      if (communityId == null) {
        final cursor = feedNextCursor;
        if (cursor == null || cursor.isEmpty) {
          // No cursor means server returned no next page token; stop paging.
          if (mounted) setState(() => hasMorePosts = false);
          return;
        }
        path =
            '/v1/social/feed?limit=${SocialApiLimits.pageSize}&cursor=${Uri.encodeQueryComponent(cursor)}';
      } else {
        path =
            '/v1/social/communities/$communityId/posts?limit=${SocialApiLimits.pageSize}&offset=${posts.length}';
      }
      final result = asMap(await widget.client.get(path));
      if (!mounted || selectedCommunityId != communityId) return;
      final page = asList(result['items']);
      final nextCursor = result['nextCursor']?.toString();
      setState(() {
        posts = appendFeedPage(posts, page, maxItems: 180);
        feedNextCursor = (nextCursor != null && nextCursor.isNotEmpty)
            ? nextCursor
            : feedNextCursor;
        hasMorePosts = communityId == null
            ? ((nextCursor != null && nextCursor.isNotEmpty) && page.isNotEmpty)
            : page.length >= 30;
        loadingMorePosts = false;
      });
      widget.client.realtime.seedPostStats(posts);
      unawaited(
        _listCache.saveSnapshot(
          _feedCacheNameFor(communityId),
          items: posts,
          nextCursor: feedNextCursor,
        ),
      );
      unawaited(_prefetchUpcomingPostMedia());
    } catch (_) {
      if (mounted) setState(() => loadingMorePosts = false);
    }
  }

  String? _progressiveVideoUrlForPost(Map<String, dynamic> post) {
    final media = asList(post['media']);
    for (final raw in media.take(2)) {
      final item = asMap(raw);
      if (!isVideoMedia(item)) continue;
      final source = selectVideoSource(
        url: item['url']?.toString() ?? '',
        hlsUrl: item['hlsUrl']?.toString(),
      );
      if (source.isHls || source.url.trim().isEmpty) continue;
      return resolveMediaUrl(source.url) ?? source.url;
    }
    return null;
  }

  void _onPostVisibilityChanged(int postIndex, double visibleFraction) {
    if (!mounted || postIndex >= posts.length) return;
    _postVisibility[postIndex] = visibleFraction;
    var anchor = -1;
    for (final entry in _postVisibility.entries) {
      if (entry.key >= posts.length || entry.value < 0.45) continue;
      if (anchor == -1 || entry.key < anchor) anchor = entry.key;
    }
    if (anchor == -1 && _postVisibility.isNotEmpty) {
      var bestFraction = -1.0;
      for (final entry in _postVisibility.entries) {
        if (entry.key >= posts.length) continue;
        if (entry.value > bestFraction) {
          bestFraction = entry.value;
          anchor = entry.key;
        }
      }
    }
    if (anchor < 0) return;
    final changed = anchor != _activePostIndex;
    _activePostIndex = anchor;
    if (changed) _scheduleUpcomingMediaPrefetch();
  }

  void _scheduleUpcomingMediaPrefetch() {
    _mediaPrefetchDebounce?.cancel();
    _mediaPrefetchDebounce = Timer(const Duration(milliseconds: 120), () {
      if (!mounted) return;
      unawaited(_prefetchUpcomingPostMedia());
    });
  }

  Future<void> _prefetchUpcomingPostMedia() async {
    if (!mounted || posts.isEmpty) return;
    final anchor = _activePostIndex.clamp(0, posts.length - 1).toInt();
    final window = posts.skip(anchor).take(6).toList();
    final imageUrls = <String?>[];
    for (final rawPost in window) {
      final media = asList(asMap(rawPost)['media']);
      if (media.isEmpty) continue;
      final first = asMap(media.first);
      imageUrls.add(
        cardImageUrlFromMedia(first) ??
            first['thumbnailUrl']?.toString() ??
            first['url']?.toString(),
      );
    }
    final width = MediaQuery.maybeSizeOf(context)?.width ?? 360;
    precacheUpcomingImages(
      context,
      imageUrls,
      logicalWidth: width - 32,
      maxItems: 5,
      defaultTargetWidth: 720,
    );

    // Keep the playing/nearby videos protected from LRU cleanup while prefetching
    // only the next 1–2 progressive videos in priority order on disk.
    final protectNow = <String>{};
    for (final rawPost in posts.skip(anchor).take(2)) {
      final url = _progressiveVideoUrlForPost(asMap(rawPost));
      if (url != null) protectNow.add(url);
    }
    for (final url in _protectedVideoUrls.toList()) {
      if (!protectNow.contains(url)) {
        VideoDiskCache.instance.markProtected(url, false);
        _protectedVideoUrls.remove(url);
      }
    }
    for (final url in protectNow) {
      if (_protectedVideoUrls.add(url)) {
        VideoDiskCache.instance.markProtected(url, true);
      }
    }

    final nextVideos = <String>[];
    for (final rawPost in posts.skip(anchor + 1).take(6)) {
      final url = _progressiveVideoUrlForPost(asMap(rawPost));
      if (url != null && !nextVideos.contains(url)) nextVideos.add(url);
      if (nextVideos.length >= 2) break;
    }
    appVideoPrefetchQueue.prioritizeNext(
      nextVideos,
      headersResolver: widget.client.mediaHeadersForUrl,
    );
  }

  Future<void> _loadCatalogs() async {
    final generation = ++_catalogGeneration;
    _catalogState.value = _DiscoverCatalogsState(
      catalogs: _catalogState.value.catalogs,
      loading: true,
    );
    try {
      final result = asMap(await widget.client.get('/v1/catalog-categories'));
      if (!mounted || generation != _catalogGeneration) return;
      final catalogs = <DiscoverCatalogOption>[];
      final slugs = <String>{};
      for (final raw in asList(result['items'])) {
        final row = asMap(raw);
        final slug = row['slug']?.toString().trim() ?? '';
        final merchantCount = (row['merchantCount'] as num?)?.toInt() ?? 0;
        if (slug.isEmpty || merchantCount <= 0 || !slugs.add(slug)) continue;
        final name = row['displayName']?.toString().trim() ?? '';
        catalogs.add(
          DiscoverCatalogOption(
            slug: slug,
            displayName: name.isEmpty ? slug : name,
          ),
        );
      }
      _catalogState.value = _DiscoverCatalogsState(
        catalogs: catalogs,
        loading: false,
      );
      await _syncStoredCatalog(catalogs);
    } catch (cause) {
      if (!mounted || generation != _catalogGeneration) return;
      _catalogState.value = _DiscoverCatalogsState(
        catalogs: _catalogState.value.catalogs,
        loading: false,
        error: cause.toString(),
      );
    }
  }

  Future<void> _syncStoredCatalog(List<DiscoverCatalogOption> catalogs) async {
    final stored = _selectedCatalog.value;
    if (stored == null || catalogs.any((option) => option.slug == stored)) {
      return;
    }
    _selectedCatalog.value = null;
    await widget.client.storage.setDiscoverCatalog(null);
    unawaited(_searchPeople());
  }

  Future<void> _selectCatalog(String? slug) async {
    final next = toggleDiscoveryCategory(_selectedCatalog.value, slug);
    if (next == _selectedCatalog.value) return;
    _selectedCatalog.value = next;
    await widget.client.storage.setDiscoverCatalog(next);
    await _searchPeople();
  }

  Future<void> _clearDiscoverFilters() async {
    searchController.clear();
    if (_selectedCatalog.value != null) {
      _selectedCatalog.value = null;
      await widget.client.storage.setDiscoverCatalog(null);
    }
    await _searchPeople();
  }

  Future<void> _refreshDiscover() async {
    widget.client.invalidateReadCache('/v1/catalog-categories');
    widget.client.invalidateReadCache('/v1/social/discover');
    await Future.wait([
      _loadCatalogs(),
      _searchPeople(),
      _refreshDiscoverHighlights(),
    ]);
  }

  Future<Map<String, dynamic>?> _tryDiscoverGet(String path) async {
    try {
      return asMap(await widget.client.get(path));
    } catch (_) {
      return null;
    }
  }

  Future<void> _refreshDiscoverHighlights() async {
    final previous = _discoverHighlights.value;
    _discoverHighlights.value = _DiscoverHighlightsState(
      posts: previous.posts,
      communities: previous.communities,
      loading: previous.posts.isEmpty && previous.communities.isEmpty,
    );
    final results = await Future.wait([
      _tryDiscoverGet('/v1/social/trending/posts?limit=6'),
      _tryDiscoverGet('/v1/social/communities?limit=12'),
    ]);
    if (!mounted) return;
    final postData = results[0];
    final communityData = results[1];
    final posts = asList(postData?['items'])
        .map((e) => Map<String, dynamic>.from(asMap(e)))
        .toList();
    final suggested = asList(communityData?['items'])
        .map((e) => Map<String, dynamic>.from(asMap(e)))
        .where((c) => c['privateMasked'] != true)
        .toList()
      ..sort((a, b) =>
          ((b['memberCount'] as num?)?.toInt() ?? 0).compareTo(
            (a['memberCount'] as num?)?.toInt() ?? 0,
          ));
    _discoverHighlights.value = _DiscoverHighlightsState(
      posts: posts,
      communities: suggested.take(6).toList(),
      error: posts.isEmpty && suggested.isEmpty && postData == null && communityData == null
          ? 'Could not load Discover highlights. Pull to retry.'
          : null,
    );
  }

  Future<void> _searchPeople() async {
    final generation = ++_discoverGeneration;
    final path = _currentDiscoverPath;
    final seed = _discoverState.value.data.isEmpty
        ? widget.client.readCached(path)
        : null;
    _discoverState.value = _DiscoverResultsState(
      data: seed is Map ? asMap(seed) : _discoverState.value.data,
      loading: _discoverState.value.data.isEmpty && seed == null,
    );
    try {
      final result = await widget.client.get(path);
      if (!mounted || generation != _discoverGeneration) return;
      final data = asMap(result);
      _discoverState.value = _DiscoverResultsState(data: data);
      final q = searchController.text.trim();
      if (q.isEmpty && _selectedCatalog.value == null) {
        unawaited(_listCache.saveValue('social.discover.default', data));
      }
    } catch (cause) {
      if (!mounted || generation != _discoverGeneration) return;
      _discoverState.value = _DiscoverResultsState(
        data: _discoverState.value.data,
        error: cause.toString(),
      );
    }
  }

  Future<void> _selectSection(int index) async {
    final next = _SocialSection.values[index];
    setState(() => section = next);
    if (next == _SocialSection.discover) {
      if (_discoverState.value.data.isEmpty &&
          !(_discoverState.value.loading)) {
        await _searchPeople();
      }
      unawaited(_refreshDiscoverHighlights());
      return;
    }
    if (next == _SocialSection.communities) {
      if (_communityListState.value.items.isEmpty &&
          !_communityListState.value.loading) {
        await _refreshCommunities();
      } else {
        unawaited(_loadCommunities(reset: false));
      }
      return;
    }
    if (next == _SocialSection.inbox) {
      unawaited(_refreshConversations());
    }
  }

  Future<void> openInbox() async {
    await _selectSection(_SocialSection.inbox.index);
  }

  Future<void> openPeopleSearch() async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => _SocialSearchScreen(
          client: widget.client,
          realtime: _realtime,
          onChanged: () => _load(refreshDiscovery: false),
          onMessage: _startMessage,
          onNotice: _showMessage,
          onOpenProfile: _openSocialProfile,
          onOpenCommunity: _openCommunityPage,
        ),
      ),
    );
  }

  Future<void> _refreshConversations() async {
    if (mounted) {
      setState(() {
        inboxLoading = conversations.isEmpty;
        inboxError = null;
      });
    }
    try {
      final result = asMap(
        await widget.client.get('/v1/social/conversations?limit=${SocialApiLimits.maxPageSize}'),
      );
      if (!mounted) return;
      setState(() {
        conversations = asList(result['items']);
        inboxError = null;
        inboxLoading = false;
      });
      unawaited(_listCache.saveValue('conversations', conversations));
    } catch (cause) {
      if (!mounted) return;
      setState(() {
        inboxLoading = false;
        final message = cause is ApiException ? cause.message.trim() : '';
        final generic = message.isEmpty ||
            message.toLowerCase() == 'internal server error' ||
            message == 'Something went wrong. Please try again.' ||
            message == 'Request failed. Please try again.';
        inboxError = generic ? 'Could not load inbox. Please try again.' : message;
      });
    }
  }

  Future<void> _refreshFollowRequests() async {
    try {
      final result = asMap(
        await widget.client.get('/v1/social/follow-requests?limit=${SocialApiLimits.pageSize}'),
      );
      if (!mounted) return;
      setState(() => followRequests = asList(result['items']));
      unawaited(_listCache.saveValue('followRequests', followRequests));
    } catch (_) {}
  }

  Future<void> _manageBlockedAccounts() async {
    try {
      final result = asMap(await widget.client.get('/v1/social/blocks'));
      if (!mounted) return;
      var blocked = asList(result['items']);
      await showModalBottomSheet<void>(
        context: context,
        builder: (sheetContext) => StatefulBuilder(
          builder: (context, setSheetState) => SafeArea(
            child: SizedBox(
              height: MediaQuery.sizeOf(context).height * .6,
              child: Column(
                children: [
                  Padding(
                    padding: const EdgeInsets.all(16),
                    child: Text(
                      'Blocked accounts',
                      style: Theme.of(context).textTheme.titleLarge
                          ?.copyWith(fontWeight: FontWeight.w800),
                    ),
                  ),
                  Expanded(
                    child: blocked.isEmpty
                        ? Center(child: Text('You have not blocked anyone.'))
                        : ListView(
                            children: blocked
                                .map(
                                  (account) => ListTile(
                                    leading: CircleAvatar(
                                      child: Icon(Icons.person_off_outlined),
                                    ),
                                    title: Text(
                                      account['displayName']?.toString() ??
                                          'Account',
                                    ),
                                    subtitle: Text(
                                      '@${account['handle'] ?? 'member'}',
                                    ),
                                    trailing: TextButton(
                                      onPressed: () async {
                                        try {
                                          await widget.client.delete(
                                            '/v1/social/blocks/${account['userId']}',
                                          );
                                          setSheetState(
                                            () => blocked = blocked
                                                .where(
                                                  (entry) =>
                                                      entry['userId'] !=
                                                      account['userId'],
                                                )
                                                .toList(),
                                          );
                                          await _load();
                                        } catch (cause) {
                                          if (mounted) {
                                            _showMessage(cause.toString());
                                          }
                                        }
                                      },
                                      child: Text('Unblock'),
                                    ),
                                  ),
                                )
                                .toList(),
                          ),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
    } catch (cause) {
      if (mounted) _showMessage(cause.toString());
    }
  }

  Future<void> manageBlockedAccounts() => _manageBlockedAccounts();

  Future<void> _follow(Map<String, dynamic> account) async {
    try {
      await _followStore.toggle(account);
    } catch (cause) {
      if (mounted) _showMessage(cause.toString());
    }
  }

  Future<void> _startMessage(Map<String, dynamic> account) async {
    final id = account['id']?.toString() ?? '';
    final type = account['type']?.toString() ?? 'user';
    if (id.isEmpty) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('This profile is not available right now.'),
          ),
        );
      }
      return;
    }
    final target = switch (type) {
      'merchant' => {'merchantId': id},
      'business' => {'businessAccountId': id},
      _ => {'userId': id},
    };
    try {
      final result = asMap(
        await widget.client.post('/v1/social/conversations', {
          ...target,
          'body': 'Hello, I found your profile on delivery_app.',
        }),
      );
      if (!mounted) return;
      await Navigator.of(context).push<void>(
        MaterialPageRoute<void>(
          builder: (_) => _SocialConversationScreen(
            client: widget.client,
            conversation: {
              'id': result['id'],
              'status': result['status'],
              'counterpartName': account['name'] ?? 'Conversation',
              'createdByMe': true,
            },
          ),
        ),
      );
      await _load();
    } catch (cause) {
      if (mounted) _showMessage(cause.toString());
    }
  }

  Future<void> _openSocialProfile(Map<String, dynamic> account) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => _SocialProfileScreen(
          client: widget.client,
          account: account,
          onMessage: _startMessage,
        ),
      ),
    );
  }

  bool _isJoinedCommunity(Map<String, dynamic> community) =>
      community['membershipStatus'] == 'active' ||
      community['isOwner'] == true ||
      community['memberRole']?.toString().toLowerCase() == 'owner';

  bool _requiresApproval(Map<String, dynamic> community) =>
      community['privateMasked'] == true ||
      community['visibility'] == 'private' ||
      community['joinRequiresApproval'] == true;

  bool _canManageCommunity(Map<String, dynamic> community) {
    if (community['isOwner'] == true || community['canManage'] == true) {
      return true;
    }
    final role = community['memberRole']?.toString().toLowerCase();
    if (role == 'owner' || role == 'admin') return true;
    final accountId = widget.client.session?.user['id']?.toString();
    final managedMerchantIds = asList(actors['merchants'])
        .map((row) => row['id']?.toString())
        .toSet();
    final managedBusinessIds = asList(actors['businesses'])
        .map((row) => row['id']?.toString())
        .toSet();
    return community['ownerUserId']?.toString() == accountId ||
        managedMerchantIds.contains(community['ownerMerchantId']?.toString()) ||
        managedBusinessIds.contains(
          community['ownerBusinessAccountId']?.toString(),
        );
  }

  String? _communityCatalogDisplayName(String? slug) {
    if (slug == null || slug.isEmpty) return null;
    for (final option in _communityCatalogState.value.catalogs) {
      if (option.slug == slug) return option.displayName;
    }
    return slug;
  }

  Future<void> _loadCommunityCatalogs() async {
    final generation = ++_communityCatalogGeneration;
    _communityCatalogState.value = _DiscoverCatalogsState(
      catalogs: _communityCatalogState.value.catalogs,
      loading: true,
    );
    try {
      final result = asMap(await widget.client.get('/v1/catalog-categories'));
      if (!mounted || generation != _communityCatalogGeneration) return;
      final catalogs = <DiscoverCatalogOption>[];
      final slugs = <String>{};
      for (final raw in asList(result['items'])) {
        final row = asMap(raw);
        final slug = row['slug']?.toString().trim() ?? '';
        if (slug.isEmpty || !slugs.add(slug)) continue;
        final name =
            (row['displayName'] ?? row['display_name'])?.toString().trim() ??
            '';
        catalogs.add(
          DiscoverCatalogOption(
            slug: slug,
            displayName: name.isEmpty ? slug : name,
          ),
        );
      }
      _communityCatalogState.value = _DiscoverCatalogsState(
        catalogs: catalogs,
        loading: false,
      );
      await _syncStoredCommunityCatalog(catalogs);
    } catch (cause) {
      if (!mounted || generation != _communityCatalogGeneration) return;
      _communityCatalogState.value = _DiscoverCatalogsState(
        catalogs: _communityCatalogState.value.catalogs,
        loading: false,
        error: cause.toString(),
      );
    }
  }

  Future<void> _syncStoredCommunityCatalog(
    List<DiscoverCatalogOption> catalogs,
  ) async {
    final stored = _communityCatalog.value;
    if (stored == null || catalogs.any((option) => option.slug == stored)) {
      return;
    }
    _communityCatalog.value = null;
    await widget.client.storage.setCommunityCatalog(null);
    unawaited(_loadCommunities(reset: true));
  }

  Future<void> _selectCommunityCatalog(String? slug) async {
    final next = toggleDiscoveryCategory(_communityCatalog.value, slug);
    if (next == _communityCatalog.value) return;
    _communityCatalog.value = next;
    await widget.client.storage.setCommunityCatalog(next);
    await _loadCommunities(reset: true);
  }

  void _onCommunitySearchChanged(String _) {
    _communitySearchDebounce?.cancel();
    _communitySearchDebounce = Timer(const Duration(milliseconds: 400), () {
      unawaited(_loadCommunities(reset: true));
    });
  }

  Future<void> _clearCommunityFilters() async {
    _communitySearchDebounce?.cancel();
    _communitySearchController.clear();
    if (_communityCatalog.value != null) {
      _communityCatalog.value = null;
      await widget.client.storage.setCommunityCatalog(null);
    }
    await _loadCommunities(reset: true);
  }

  Future<void> _loadCommunities({
    bool reset = true,
    int? offset,
    bool append = false,
  }) async {
    final start = append ? (offset ?? _communityListState.value.offset) : 0;
    const limit = SocialApiLimits.pageSize;
    final previous = _communityListState.value;
    _communityListState.value = _CommunityListState(
      items: previous.items,
      loading: !append && previous.items.isEmpty,
      error: null,
      offset: start,
      hasMore: append ? previous.hasMore : false,
      loadingMore: append,
    );
    try {
      final query = Uri.encodeQueryComponent(
        _communitySearchController.text.trim(),
      );
      final catalog = _communityCatalog.value;
      final catalogPart = catalog == null
          ? ''
          : '&catalog=${Uri.encodeQueryComponent(catalog)}';
      final results = await Future.wait<dynamic>([
        widget.client.get(
          '/v1/social/communities?q=$query&limit=$limit&offset=$start$catalogPart',
        ),
        widget.client
            .get(
              '/v1/social/communities/mine?q=$query&limit=$limit&offset=$start$catalogPart',
            )
            .catchError((_) => <String, dynamic>{}),
      ]);
      if (!mounted) return;
      final mine = asList(asMap(results[1])['items']);
      final all = asList(asMap(results[0])['items']);
      final items = <String, Map<String, dynamic>>{};
      for (final item in [...mine, ...all]) {
        final id = item['id']?.toString();
        if (id != null) items.putIfAbsent(id, () => item);
      }
      final ordered = items.values.toList()
        ..sort(
          (a, b) => (_isJoinedCommunity(b) ? 1 : 0).compareTo(
            _isJoinedCommunity(a) ? 1 : 0,
          ),
        );
      final combined = append ? [...previous.items, ...ordered] : ordered;
      final unique = <String, Map<String, dynamic>>{};
      for (final item in combined) {
        final id = item['id']?.toString();
        if (id != null) unique[id] = item;
      }
      _communityListState.value = _CommunityListState(
        items: unique.values.toList(),
        loading: false,
        offset: start + limit,
        hasMore: all.length >= limit || mine.length >= limit,
      );
    } catch (cause) {
      if (!mounted) return;
      final message = cause is ApiException ? cause.message.trim() : '';
      final generic = message.isEmpty ||
          message.toLowerCase() == 'internal server error' ||
          message == 'Something went wrong. Please try again.' ||
          message == 'Request failed. Please try again.';
      _communityListState.value = _CommunityListState(
        items: append ? previous.items : const [],
        loading: false,
        error: generic ? 'Could not load communities. Pull to refresh or try again.' : message,
        offset: start,
        hasMore: append ? previous.hasMore : false,
      );
    }
  }

  Future<void> _refreshCommunities() {
    widget.client.invalidateReadCache('/v1/social/communities');
    widget.client.invalidateReadCache('/v1/communities');
    return Future.wait<dynamic>([
      _load(),
      _loadCommunityCatalogs(),
      _loadCommunities(reset: true),
    ]);
  }

  void _replaceCommunityItem(String id, Map<String, dynamic> replacement) {
    Map<String, dynamic> patch(Map<String, dynamic> item) =>
        item['id']?.toString() == id ? replacement : item;
    final state = _communityListState.value;
    _communityListState.value = _CommunityListState(
      items: state.items.map(patch).toList(),
      loading: state.loading,
      error: state.error,
      offset: state.offset,
      hasMore: state.hasMore,
      loadingMore: state.loadingMore,
    );
    communities = communities.map(patch).toList();
  }

  Future<void> _joinOrRequestCommunity(Map<String, dynamic> community) async {
    final id = community['id']?.toString() ?? '';
    if (id.isEmpty) return;
    final desired = _requiresApproval(community) ? 'pending' : 'active';
    final previous = Map<String, dynamic>.from(community);
    final optimistic = Map<String, dynamic>.from(community)
      ..['membershipStatus'] = desired;
    if (desired == 'active') {
      final count = (community['memberCount'] as num?)?.toInt();
      if (count != null) optimistic['memberCount'] = count + 1;
    }
    _replaceCommunityItem(id, optimistic);
    if (mounted) setState(() {});
    try {
      final result = asMap(
        await widget.client.post('/v1/social/communities/$id/join'),
      );
      final status = result['status']?.toString() == 'pending'
          ? 'pending'
          : desired;
      _replaceCommunityItem(id, {...optimistic, 'membershipStatus': status});
      if (mounted) setState(() {});
    } catch (cause) {
      _replaceCommunityItem(id, previous);
      if (mounted) {
        setState(() {});
        _showMessage(cause.toString());
      }
    }
  }

  Future<void> _leaveCommunity(Map<String, dynamic> community) async {
    final id = community['id']?.toString() ?? '';
    if (id.isEmpty) return;
    final previous = Map<String, dynamic>.from(community);
    final optimistic = Map<String, dynamic>.from(community)
      ..remove('membershipStatus');
    final count = (community['memberCount'] as num?)?.toInt();
    if (count != null) optimistic['memberCount'] = count - 1;
    _replaceCommunityItem(id, optimistic);
    if (mounted) setState(() {});
    try {
      await widget.client.delete('/v1/social/communities/$id/membership');
      await _load();
    } catch (cause) {
      _replaceCommunityItem(id, previous);
      if (mounted) {
        setState(() {});
        _showMessage(cause.toString());
      }
    }
  }

  Future<void> _openCommunityPage(Map<String, dynamic> community) async {
    final id = community['id']?.toString() ?? '';
    if (id.isEmpty) return;
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => CommunityPage(
          client: widget.client,
          communityId: id,
          realtime: widget.client.realtime,
          initialCommunity: community,
        ),
      ),
    );
    await _refreshCommunities();
  }

  Future<void> _createCommunity() async {
    final created = await CommunityFormSheet.show(
      context,
      client: widget.client,
      initialCatalog: _communityCatalog.value,
    );
    if (created == null || created.isEmpty) return;
    await Future.wait<dynamic>([_load(), _loadCommunities(reset: true)]);
    final id = created['id']?.toString() ?? '';
    if (!mounted || id.isEmpty) return;
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => CommunityPage(
          client: widget.client,
          communityId: id,
          realtime: widget.client.realtime,
          initialCommunity: created,
        ),
      ),
    );
    await _refreshCommunities();
  }

  Future<void> _editCommunity(Map<String, dynamic> community) async {
    final updated = await CommunityFormSheet.show(
      context,
      client: widget.client,
      initialCommunity: community,
    );
    if (updated == null) return;
    await _refreshCommunities();
    if (mounted) {
      _showMessage(AppLocalizations.of(context).communityUpdatedMessage);
    }
  }

  Future<void> _manageCommunityRequests(Map<String, dynamic> community) async {
    final communityId = community['id']?.toString() ?? '';
    try {
      final result = asMap(
        await widget.client.get(
          '/v1/social/communities/$communityId/requests?limit=${SocialApiLimits.maxPageSize}',
        ),
      );
      if (!mounted) return;
      var requests = asList(result['items']);
      await showModalBottomSheet<void>(
        context: context,
        builder: (context) => StatefulBuilder(
          builder: (context, setSheetState) => SafeArea(
            child: SizedBox(
              height: MediaQuery.sizeOf(context).height * .62,
              child: Column(
                children: [
                  Padding(
                    padding: const EdgeInsets.all(16),
                    child: Text(
                      'Join requests · ${community['name']}',
                      style: Theme.of(context).textTheme.titleLarge
                          ?.copyWith(fontWeight: FontWeight.w800),
                    ),
                  ),
                  Expanded(
                    child: requests.isEmpty
                        ? Center(child: Text('No one is waiting to join.'))
                        : ListView(
                            children: requests
                                .map(
                                  (request) => ListTile(
                                    leading: CircleAvatar(
                                      child: Icon(Icons.person_outline),
                                    ),
                                    title: Text(
                                      request['displayName']?.toString() ??
                                          'Member',
                                    ),
                                    subtitle: Text(
                                      '@${request['handle'] ?? 'member'}',
                                    ),
                                    trailing: Wrap(
                                      children: [
                                        TextButton(
                                          onPressed: () async {
                                            try {
                                              await widget.client.post(
                                                '/v1/social/communities/$communityId/requests/${request['userId']}/respond',
                                                {'decision': 'decline'},
                                              );
                                              setSheetState(
                                                () => requests = requests
                                                    .where(
                                                      (row) =>
                                                          row['userId'] !=
                                                          request['userId'],
                                                    )
                                                    .toList(),
                                              );
                                            } catch (cause) {
                                              if (mounted) {
                                                _showMessage(cause.toString());
                                              }
                                            }
                                          },
                                          child: Text('Decline'),
                                        ),
                                        FilledButton.tonal(
                                          onPressed: () async {
                                            try {
                                              await widget.client.post(
                                                '/v1/social/communities/$communityId/requests/${request['userId']}/respond',
                                                {'decision': 'accept'},
                                              );
                                              setSheetState(
                                                () => requests = requests
                                                    .where(
                                                      (row) =>
                                                          row['userId'] !=
                                                          request['userId'],
                                                    )
                                                    .toList(),
                                              );
                                            } catch (cause) {
                                              if (mounted) {
                                                _showMessage(cause.toString());
                                              }
                                            }
                                          },
                                          child: Text('Approve'),
                                        ),
                                      ],
                                    ),
                                  ),
                                )
                                .toList(),
                          ),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
    } catch (cause) {
      if (mounted) _showMessage(cause.toString());
    }
  }

  Future<void> _decideFollow(String userId, String decision) async {
    try {
      await widget.client.post('/v1/social/follow-requests/$userId/respond', {
        'decision': decision,
      });
      await _load();
    } catch (cause) {
      if (mounted) _showMessage(cause.toString());
    }
  }

  Future<void> _openConversation(Map<String, dynamic> conversation) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => _SocialConversationScreen(
          client: widget.client,
          conversation: conversation,
        ),
      ),
    );
    await _load();
  }

  void _showMessage(String text) {
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  static const double _sectionBarHeight = 56;

  double get _listTopInset =>
      MediaQuery.paddingOf(context).top + _sectionBarHeight + 8;

  double get _listBottomInset => MediaQuery.paddingOf(context).bottom + 20;

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Stack(
      fit: StackFit.expand,
      children: [
        Positioned.fill(
          child: NotificationListener<ScrollNotification>(
            onNotification: (notification) {
              if (notification.metrics.axis == Axis.vertical &&
                  notification.depth == 0) {
                final next = notification.metrics.pixels > 2;
                if (next != homeScrolled) setState(() => homeScrolled = next);
              }
              if (FloatingBarsScope.maybeOf(context) == null) {
                _standaloneBarsController.handleScrollNotification(notification);
              }
              return false;
            },
            child: _sectionBody(),
          ),
        ),
        FloatingSecondaryStrip(
          height: _sectionBarHeight,
          controller: FloatingBarsScope.maybeOf(context) ??
              _standaloneBarsController,
          child: FrostedGlass(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                ValueListenableBuilder<int>(
                  valueListenable: widget.client.realtime.unreadMessages,
                  builder: (context, unreadMessages, _) => Padding(
                    padding: const EdgeInsets.fromLTRB(12, 2, 12, 2),
                    child: Row(
                      children: [
                        _sectionIcon(
                          0,
                          Icons.dynamic_feed_outlined,
                          Icons.dynamic_feed_rounded,
                          'Feed',
                          unreadMessages,
                        ),
                        _sectionIcon(
                          1,
                          Icons.travel_explore_outlined,
                          Icons.travel_explore_rounded,
                          'Discover',
                          unreadMessages,
                        ),
                        _sectionIcon(
                          2,
                          Icons.groups_outlined,
                          Icons.groups_rounded,
                          'Communities',
                          unreadMessages,
                        ),
                        _sectionIcon(
                          3,
                          Icons.mark_unread_chat_alt_outlined,
                          Icons.mark_unread_chat_alt,
                          'Messages',
                          unreadMessages,
                        ),
                      ],
                    ),
                  ),
                ),
                Divider(
                  height: 1,
                  thickness: 1,
                  color: homeScrolled
                      ? scheme.outlineVariant.withValues(alpha: .55)
                      : Colors.transparent,
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }

  Widget _sectionIcon(
    int index,
    IconData icon,
    IconData selectedIcon,
    String label,
    int unreadMessages,
  ) {
    final selected = section.index == index;
    final display = index == 3 && unreadMessages > 0
        ? Badge(
            label: Text(unreadMessages > 99 ? '99+' : '$unreadMessages'),
            child: Icon(selected ? selectedIcon : icon),
          )
        : Icon(selected ? selectedIcon : icon);
    return Expanded(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          SizedBox(
            height: 48,
            child: Semantics(
              button: true,
              selected: selected,
              label: label,
              child: Tooltip(
                message: label,
                child: IconButton(
                  constraints: const BoxConstraints(
                    minWidth: 48,
                    minHeight: 48,
                  ),
                  onPressed: () => unawaited(_selectSection(index)),
                  color: selected
                      ? Theme.of(context).colorScheme.primary
                      : Theme.of(context).colorScheme.onSurfaceVariant,
                  icon: display,
                ),
              ),
            ),
          ),
          AnimatedContainer(
            duration: const Duration(milliseconds: 180),
            width: selected ? 18 : 4,
            height: 3,
            decoration: BoxDecoration(
              color: selected
                  ? Theme.of(context).colorScheme.primary
                  : Colors.transparent,
              borderRadius: BorderRadius.circular(4),
            ),
          ),
        ],
      ),
    );
  }

  Widget _sectionBody() {
    if (loading && posts.isEmpty && section == _SocialSection.feed) {
      return ConnectingLoader(message: 'Loading communities…', onRetry: _load);
    }
    return switch (section) {
      _SocialSection.feed => _feedBody(),
      _SocialSection.discover => _discoverBody(),
      _SocialSection.communities => _communitiesBody(),
      _SocialSection.inbox => _inboxBody(),
    };
  }

  Widget _feedBody() {
    final headerWidgets = <Widget>[
      if (error != null && posts.isEmpty)
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Material(
            color: Theme.of(context).colorScheme.errorContainer,
            borderRadius: BorderRadius.circular(14),
            child: ListTile(
              dense: true,
              leading: const Icon(Icons.info_outline),
              title: Text(
                error!,
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
              ),
              trailing: IconButton(
                onPressed: () => unawaited(_load()),
                icon: const Icon(Icons.refresh),
              ),
            ),
          ),
        ),
      if (selectedCommunityId == null) _discoveryRails(),
      if (selectedCommunityId != null) _communityFilterHeader(),
      if (followRequests.isNotEmpty) _followRequestsCard(),
      if (selectedCommunityId == null && trending.isNotEmpty) _trendingStrip(),
      if (_feedRefreshFailed && posts.isNotEmpty)
        Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: _offlineFeedBanner(),
        ),
    ];

    final footerWidgets = <Widget>[
      if (loading && posts.isEmpty)
        ...List.generate(2, (_) => _socialPostSkeleton(context)),
      if (!loading && posts.isEmpty)
        _emptyState(
          context,
          'Your feed is ready for new stories.',
          'Follow people and businesses or publish your first update.',
          Icons.auto_awesome_outlined,
        ),
      if (loadingMorePosts)
        const Padding(
          padding: EdgeInsets.symmetric(vertical: 18),
          child: Center(child: CircularProgressIndicator(strokeWidth: 2)),
        ),
      if (!loadingMorePosts && hasMorePosts && posts.isNotEmpty)
        Padding(
          padding: const EdgeInsets.only(top: 4, bottom: 8),
          child: Center(
            child: FilledButton.tonal(
              onPressed: () => unawaited(_loadMorePosts()),
              child: Text('Load more'),
            ),
          ),
        ),
    ];

    final itemCount =
        headerWidgets.length + posts.length + footerWidgets.length;
    return RefreshIndicator(
      onRefresh: refreshPosts,
      child: NotificationListener<ScrollNotification>(
        onNotification: (notification) {
          if (notification.metrics.axis == Axis.vertical &&
              notification.metrics.extentAfter < 600 &&
              hasMorePosts &&
              !loadingMorePosts &&
              !loading &&
              posts.isNotEmpty) {
            unawaited(_loadMorePosts());
          }
          return false;
        },
        child: ListView.builder(
          key: const PageStorageKey<String>('social-feed-list'),
          physics: const AlwaysScrollableScrollPhysics(),
          scrollCacheExtent: const ScrollCacheExtent.pixels(1200),
          padding: EdgeInsets.fromLTRB(16, _listTopInset, 16, _listBottomInset),
          itemCount: itemCount,
          itemBuilder: (context, index) {
            if (index < headerWidgets.length) return headerWidgets[index];
            final postIndex = index - headerWidgets.length;
            if (postIndex < posts.length) {
              final post = asMap(posts[postIndex]);
              final postId = post['id']?.toString() ?? 'post-$postIndex';
              return VisibilityDetector(
                key: ValueKey<String>('feed-post-visibility-$postId'),
                onVisibilityChanged: (info) =>
                    _onPostVisibilityChanged(postIndex, info.visibleFraction),
                child: RepaintBoundary(
                  key: ValueKey<String>('post-$postId'),
                  child: _SocialPostCard(
                    client: widget.client,
                    post: post,
                    onChanged: () => _load(refreshDiscovery: false),
                    onMessage: _startMessage,
                    onNotice: _showMessage,
                    realtime: _realtime,
                  ),
                ),
              );
            }
            return footerWidgets[postIndex - posts.length];
          },
        ),
      ),
    );
  }

  Widget _offlineFeedBanner() {
    return ValueListenableBuilder<ConnectionStateLabel>(
      valueListenable: widget.client.connectionState,
      builder: (context, state, _) {
        final offline =
            widget.client.offline || state != ConnectionStateLabel.connected;
        final label = offline
            ? 'Offline — showing saved posts'
            : 'Saved posts — pull to refresh';
        final icon = offline
            ? Icons.wifi_off_rounded
            : Icons.cloud_done_outlined;
        return Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(
            color: Theme.of(context).colorScheme.surfaceContainerHighest
                .withValues(alpha: 0.7),
            borderRadius: BorderRadius.circular(12),
          ),
          child: Row(
            children: [
              Icon(icon, size: 16),
              SizedBox(width: 8),
              Expanded(
                child: Text(
                  label,
                  style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _discoveryRails() {
    final featured = asList(discoveryHome['featured']).map(asMap).toList();
    final recommendations = asList(discoveryHome['recommendations'])
        .map(asMap)
        .toList();
    final products = [
      ...asList(discoveryHome['recentlyOrderedProducts']),
      ...asList(discoveryHome['popularProducts']),
    ].map(asMap).toList();
    final productIds = <String>{};
    final uniqueProducts = products
        .where((product) {
          final id = product['id']?.toString();
          return id != null && productIds.add(id);
        })
        .take(8)
        .toList();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        _discoveryRail('For You', _forYouRailController, [
          ...featured.map((item) => {'_kind': 'business', ...item}),
          ...recommendations.map((item) => {'_kind': 'business', ...item}),
          ...uniqueProducts.map((item) => {'_kind': 'product', ...item}),
        ]),
        _discoveryRail('Nearby', _nearbyRailController, [
          ...nearbyBusinesses.map((item) => {'_kind': 'business', ...item}),
          ...asList(discoveryHome['popularProducts'])
              .map(asMap)
              .take(8)
              .map((item) => {'_kind': 'product', ...item}),
        ]),
      ],
    );
  }

  Widget _discoveryRail(
    String title,
    PageController controller,
    List<Map<String, dynamic>> entries,
  ) {
    if (entries.isEmpty) return const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(2, 12, 2, 7),
          child: Text(
            title,
            style: Theme.of(context).textTheme.titleMedium
                ?.copyWith(fontWeight: FontWeight.w800),
          ),
        ),
        SizedBox(
          height: 330,
          child: Directionality(
            textDirection: TextDirection.ltr,
            child: PageView.builder(
              key: ValueKey('discovery-rail-$title'),
              controller: controller,
              padEnds: false,
              reverse: false,
              itemCount: entries.length,
              itemBuilder: (context, index) {
                final entry = entries[index];
                return Padding(
                  padding: const EdgeInsets.only(right: 10),
                  child: entry['_kind'] == 'business'
                      ? MerchantCard(
                          merchant: entry,
                          reasonLabel: entry['isFeatured'] == true
                              ? 'Featured'
                              : null,
                          isFavorite: widget.client.storage.favoriteMerchantIds
                              .contains(entry['id']?.toString()),
                          onFavoriteToggle: () => _toggleDiscoveryFavorite(
                            entry['id']?.toString() ?? '',
                          ),
                          onProfileTap: () => _openSocialProfile({
                            'id': entry['id'],
                            'type': 'merchant',
                            'name': entry['displayName'],
                            'avatarUrl':
                                entry['logoUrl'] ?? entry['coverImageUrl'],
                          }),
                          onTap: () => _openMerchant(entry['id']?.toString()),
                        )
                      : _discoveryProductCard(entry),
                );
              },
            ),
          ),
        ),
      ],
    );
  }

  Widget _discoveryProductCard(Map<String, dynamic> product) {
    final merchant = asMap(product['merchant']);
    final merchantId =
        merchant['id']?.toString() ?? product['merchantId']?.toString();
    final name = product['displayName']?.toString() ?? 'Popular item';
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: () => _openMerchant(
          merchantId,
          initialProductId: product['id']?.toString(),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Expanded(
              child: Stack(
                fit: StackFit.expand,
                children: [
                  AppNetworkImage(
                    url: product['imageUrl']?.toString(),
                    fit: BoxFit.cover,
                    cacheWidth: 420,
                    fallback: ColoredBox(
                      color: AppColors.surfaceLow(context),
                      child: Icon(Icons.shopping_bag_outlined, size: 36),
                    ),
                  ),
                  Positioned(
                    right: 8,
                    bottom: 8,
                    child: FilledButton.tonalIcon(
                      onPressed: () => _openMerchant(
                        merchantId,
                        initialProductId: product['id']?.toString(),
                      ),
                      icon: Icon(Icons.add_rounded, size: 18),
                      label: Text('Add'),
                    ),
                  ),
                ],
              ),
            ),
            Padding(
              padding: const EdgeInsets.fromLTRB(11, 8, 11, 10),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontWeight: FontWeight.w800),
                  ),
                  SizedBox(height: 2),
                  Text(
                    '${merchant['displayName'] ?? product['merchantName'] ?? 'Local business'} · ${money(product['basePriceMinor'] as num?, product['currency']?.toString())}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.bodySmall,
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _toggleDiscoveryFavorite(String merchantId) async {
    if (merchantId.isEmpty) return;
    final added = await widget.client.storage.toggleFavoriteMerchant(
      merchantId,
    );
    if (mounted) setState(() {});
    if (widget.client.session == null) return;
    try {
      if (added) {
        await widget.client.post('/v1/favorites/$merchantId');
      } else {
        await widget.client.delete('/v1/favorites/$merchantId');
      }
    } catch (_) {
      await widget.client.storage.toggleFavoriteMerchant(merchantId);
      if (mounted) setState(() {});
      if (mounted) _showMessage('Could not sync favorites. Try again.');
    }
  }

  Widget _communityFilterHeader() {
    final selected = communities
        .where((item) => item['id'] == selectedCommunityId)
        .toList();
    final name = selected.isEmpty
        ? 'Community'
        : selected.first['name']?.toString() ?? 'Community';
    final rules = communityDetails['rules']?.toString().trim() ?? '';
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          ListTile(
            contentPadding: const EdgeInsets.symmetric(horizontal: 4),
            leading: Icon(Icons.groups_rounded),
            title: Text(name, style: TextStyle(fontWeight: FontWeight.w700)),
            subtitle: Text(
              rules.isEmpty ? 'Community discussion' : 'Rules: $rules',
              maxLines: 3,
              overflow: TextOverflow.ellipsis,
            ),
            trailing: IconButton(
              tooltip: 'Back to your feed',
              onPressed: () {
                setState(() => selectedCommunityId = null);
                unawaited(_load());
              },
              icon: Icon(Icons.close),
            ),
          ),
          if (communityDetails['joinRequiresApproval'] == true)
            Padding(
              padding: const EdgeInsets.fromLTRB(8, 0, 8, 6),
              child: Text(
                'Joining requires approval from the owner or an admin with approve permission. '
                'Pending requests are visible to them in Requests.',
                style: TextStyle(
                  color: AppColors.muted(context),
                  fontSize: 12,
                  height: 1.35,
                ),
              ),
            ),
        ],
      ),
    );
  }

  Widget _followRequestsCard() => Container(
    margin: const EdgeInsets.only(bottom: 8),
    padding: const EdgeInsets.all(14),
    decoration: BoxDecoration(
      color: AppColors.surfaceLow(context),
      borderRadius: BorderRadius.circular(16),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'Follow requests · ${followRequests.length}',
          style: TextStyle(fontWeight: FontWeight.w800),
        ),
        SizedBox(height: 6),
        ...followRequests.map(
          (request) => Row(
            children: [
              Expanded(
                child: Text(
                  request['displayName']?.toString() ??
                      '@${request['handle'] ?? 'member'}',
                ),
              ),
              TextButton(
                onPressed: () =>
                    _decideFollow(request['userId'].toString(), 'decline'),
                child: Text('Decline'),
              ),
              FilledButton.tonal(
                onPressed: () =>
                    _decideFollow(request['userId'].toString(), 'accept'),
                child: Text('Approve'),
              ),
            ],
          ),
        ),
      ],
    ),
  );

  Widget _trendingStrip() => Column(
    crossAxisAlignment: CrossAxisAlignment.start,
    children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(2, 8, 2, 4),
        child: Text(
          'Trending nearby',
          style: Theme.of(context).textTheme.titleMedium
              ?.copyWith(fontWeight: FontWeight.w800),
        ),
      ),
      SizedBox(
        height: 112,
        child: ListView.separated(
          scrollDirection: Axis.horizontal,
          itemCount: trending.take(8).length,
          separatorBuilder: (_, _) => SizedBox(width: 10),
          itemBuilder: (context, index) {
            final product = trending[index];
            return SizedBox(
              width: 218,
              child: Material(
                color: AppColors.surfaceHigh(context),
                borderRadius: BorderRadius.circular(18),
                child: InkWell(
                  borderRadius: BorderRadius.circular(18),
                  onTap: () => _openMerchant(
                    product['merchantId']?.toString(),
                    initialProductId: product['id']?.toString(),
                  ),
                  child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      mainAxisAlignment: MainAxisAlignment.spaceBetween,
                      children: [
                        Text(
                          product['name']?.toString() ?? 'Popular item',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(
                            color: Colors.white,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        Text(
                          '${product['merchantName'] ?? 'Local business'} · ${money(product['priceMinor'] as num?, product['currency']?.toString())}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(color: Colors.white70, fontSize: 12),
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
      SizedBox(height: 6),
    ],
  );

  Widget _discoverBody() => RefreshIndicator(
    onRefresh: _refreshDiscover,
    child: ListView(
      key: const PageStorageKey<String>('social-discover-list'),
      physics: const AlwaysScrollableScrollPhysics(),
      scrollCacheExtent: const ScrollCacheExtent.pixels(1000),
      padding: EdgeInsets.fromLTRB(16, _listTopInset, 16, _listBottomInset),
      children: [
        Text(
          'Discover',
          style: Theme.of(context).textTheme.headlineSmall
              ?.copyWith(fontWeight: FontWeight.w800),
        ),
        SizedBox(height: 4),
        Text(
          'Trending posts, communities, merchants and people to follow.',
          style: Theme.of(context).textTheme.bodyMedium,
        ),
        SizedBox(height: 16),
        ValueListenableBuilder<_DiscoverHighlightsState>(
          valueListenable: _discoverHighlights,
          builder: (context, state, _) => Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (state.loading && state.posts.isEmpty && state.communities.isEmpty)
                const AppListLoading(itemCount: 3),
              if (state.error != null) ...[
                _discoverErrorBanner(state.error!, _refreshDiscoverHighlights),
                SizedBox(height: 8),
              ],
              ..._trendingPostsSection(state.posts),
              ..._suggestedCommunitiesSection(state.communities),
            ],
          ),
        ),
        ValueListenableBuilder<_DiscoverCatalogsState>(
          valueListenable: _catalogState,
          builder: (context, catalogState, _) => DiscoverCatalogSelector(
            catalogs: catalogState.catalogs,
            selectedCatalog: _selectedCatalog,
            loading: catalogState.loading,
            error: catalogState.error,
            onSelect: _selectCatalog,
            onRetry: _loadCatalogs,
          ),
        ),
        SizedBox(height: 12),
        ValueListenableBuilder<_DiscoverResultsState>(
          valueListenable: _discoverState,
          builder: (context, state, _) => _discoverResults(state),
        ),
      ],
    ),
  );

  Widget _discoverErrorBanner(String message, Future<void> Function() onRetry) {
    final scheme = Theme.of(context).colorScheme;
    return Material(
      color: scheme.errorContainer,
      borderRadius: BorderRadius.circular(14),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Row(
          children: [
            Icon(Icons.info_outline_rounded, color: scheme.onErrorContainer),
            SizedBox(width: 8),
            Expanded(
              child: Text(
                message,
                style: TextStyle(color: scheme.onErrorContainer),
              ),
            ),
            TextButton(
              onPressed: () => unawaited(onRetry()),
              child: const Text('Retry'),
            ),
          ],
        ),
      ),
    );
  }

  Widget _discoverSectionHeader(String title, {String? subtitle}) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(2, 12, 2, 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            title,
            style: Theme.of(context).textTheme.titleMedium
                ?.copyWith(fontWeight: FontWeight.w800),
          ),
          if (subtitle != null) ...[
            SizedBox(height: 2),
            Text(subtitle, style: Theme.of(context).textTheme.bodySmall),
          ],
        ],
      ),
    );
  }

  List<Widget> _trendingPostsSection(List<Map<String, dynamic>> posts) {
    if (posts.isEmpty) return [];
    return [
      _discoverSectionHeader('Trending posts', subtitle: 'Popular right now'),
      ...posts.take(4).map(
        (post) => Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: _SocialPostCard(
            client: widget.client,
            post: post,
            onChanged: () => _refreshDiscoverHighlights(),
            onMessage: _startMessage,
            onNotice: _showMessage,
            realtime: _realtime,
          ),
        ),
      ),
    ];
  }

  List<Widget> _suggestedCommunitiesSection(
    List<Map<String, dynamic>> communities,
  ) {
    if (communities.isEmpty) return [];
    return [
      _discoverSectionHeader('Suggested communities'),
      SizedBox(
        height: 152,
        child: ListView.separated(
          scrollDirection: Axis.horizontal,
          key: const ValueKey('discover-suggested-communities'),
          padding: const EdgeInsets.symmetric(horizontal: 2),
          itemCount: communities.length,
          separatorBuilder: (context, _) => const SizedBox(width: 10),
          itemBuilder: (context, index) {
            final community = communities[index];
            final avatar = resolveMediaUrl(community['avatarUrl']?.toString());
            final name = community['name']?.toString() ?? 'Community';
            final members =
                (community['memberCount'] as num?)?.toInt() ?? 0;
            return SizedBox(
              width: 196,
              child: Material(
                color: Theme.of(context).colorScheme.surfaceContainerLow,
                borderRadius: BorderRadius.circular(16),
                clipBehavior: Clip.antiAlias,
                child: InkWell(
                  borderRadius: BorderRadius.circular(16),
                  onTap: () => unawaited(_openCommunityPage(community)),
                  child: Padding(
                    padding: const EdgeInsets.all(12),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          children: [
                            _SocialAvatar(
                              client: widget.client,
                              url: avatar,
                              name: name,
                              radius: 18,
                            ),
                            SizedBox(width: 8),
                            Expanded(
                              child: Text(
                                name,
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(fontWeight: FontWeight.w700),
                              ),
                            ),
                          ],
                        ),
                        SizedBox(height: 10),
                        Text(
                          '$members members',
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                        SizedBox(height: 4),
                        Text(
                          community['description']?.toString() ?? '',
                          maxLines: 2,
                          overflow: TextOverflow.ellipsis,
                          style: Theme.of(context).textTheme.bodySmall,
                        ),
                        const Spacer(),
                        Align(
                          alignment: Alignment.centerRight,
                          child: Text(
                            'Open community',
                            style: TextStyle(
                              color: Theme.of(context).colorScheme.primary,
                              fontWeight: FontWeight.w700,
                              fontSize: 12,
                            ),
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
      SizedBox(height: 8),
    ];
  }

  Widget _discoverResults(_DiscoverResultsState state) {
    final l10n = AppLocalizations.of(context);
    final hasResults =
        asList(state.data['users']).isNotEmpty ||
        asList(state.data['merchants']).isNotEmpty ||
        asList(state.data['businesses']).isNotEmpty;
    if (state.loading && !hasResults) return const AppListLoading(itemCount: 3);
    if (state.error != null && !hasResults) {
      return Column(
        children: [
          Text(state.error!, textAlign: TextAlign.center),
          SizedBox(height: 8),
          FilledButton.icon(
            key: const ValueKey('discover-results-retry'),
            onPressed: _searchPeople,
            icon: Icon(Icons.refresh_rounded),
            label: Text(l10n.discoverRetry),
          ),
        ],
      );
    }
    final data = state.data;
    final catalog = _selectedCatalog.value;
    final merchants = _sortByFollowers(asList(data['merchants'])).take(8).toList();
    final people = _sortByFollowers(asList(data['users'])).take(8).toList();
    final children = <Widget>[
      if (catalog == null)
        ..._discoveryGroup(
          l10n.discoverPeople,
          people,
          Icons.person_outline_rounded,
          fallbackHandle: 'people',
        ),
      ..._discoveryGroup(
        l10n.discoverMerchants,
        merchants,
        Icons.storefront_outlined,
        fallbackHandle: 'merchants',
      ),
      ..._discoveryGroup(
        l10n.discoverOrganizations,
        _sortByFollowers(asList(data['businesses'])),
        Icons.apartment_rounded,
        fallbackHandle: 'organizations',
      ),
    ];
    if (children.isEmpty) {
      final hasQuery = searchController.text.trim().isNotEmpty;
      children.add(
        Column(
          children: [
            _emptyState(
              context,
              catalog != null && !hasQuery
                  ? l10n.discoverNoCatalogResults
                  : l10n.discoverNoResults,
              l10n.discoverNoResultsHint,
              Icons.search_off_rounded,
            ),
            if (catalog != null || hasQuery)
              FilledButton.tonalIcon(
                key: const ValueKey('discover-clear-filter'),
                onPressed: _clearDiscoverFilters,
                icon: Icon(Icons.close_rounded),
                label: Text(l10n.discoverClearFilter),
              ),
          ],
        ),
      );
    }
    return Column(children: children);
  }

  List<Map<String, dynamic>> _sortByFollowers(
    List<Map<String, dynamic>> items,
  ) {
    final sorted = items.map((item) {
      final state = _followStore.read(item);
      return {...item, 'followerCount': state['followerCount'] ?? 0};
    }).toList();
    sorted.sort((a, b) =>
        ((b['followerCount'] as num?)?.toInt() ?? 0).compareTo(
          (a['followerCount'] as num?)?.toInt() ?? 0,
        ));
    return sorted;
  }

  List<Widget> _discoveryGroup(
    String title,
    List<Map<String, dynamic>> items,
    IconData icon, {
    String fallbackHandle = 'people',
  }) {
    if (items.isEmpty) return [];
    return [
      Padding(
        padding: const EdgeInsets.fromLTRB(2, 0, 2, 5),
        child: Text(
          title,
          style: Theme.of(context).textTheme.titleMedium
              ?.copyWith(fontWeight: FontWeight.w800),
        ),
      ),
      ...items.map((account) {
        final followState = _followStore.read(account);
        return Column(
          children: [
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: _SocialAvatar(
                client: widget.client,
                url: account['avatarUrl']?.toString(),
                name: account['name']?.toString() ?? 'Account',
                radius: 20,
              ),
              title: Text(
                account['name']?.toString() ?? 'Account',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontWeight: FontWeight.w600),
              ),
              subtitle: Text(
                '@${account['handle'] ?? fallbackHandle} · ${followState['followerCount'] ?? 0} followers',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
              ),
              trailing: Wrap(
                spacing: 0,
                children: [
                  IconButton(
                    tooltip: 'Message',
                    onPressed: () => _startMessage(account),
                    icon: Icon(Icons.chat_bubble_outline_rounded),
                  ),
                  TextButton(
                    onPressed: () => _follow(followState),
                    child: Text(
                      followState['followStatus'] == 'pending'
                          ? 'Requested'
                          : followState['isFollowing'] == true
                          ? 'Following'
                          : 'Follow',
                    ),
                  ),
                ],
              ),
              onTap: () => _openSocialProfile(account),
            ),
            const Divider(height: 1),
          ],
        );
      }),
      SizedBox(height: 12),
    ];
  }

  Widget _communitiesBody() => RefreshIndicator(
    onRefresh: _refreshCommunities,
    child: ValueListenableBuilder<_DiscoverCatalogsState>(
      valueListenable: _communityCatalogState,
      builder: (context, catalogState, _) =>
          ValueListenableBuilder<_CommunityListState>(
            valueListenable: _communityListState,
            builder: (context, listState, _) {
              final l10n = AppLocalizations.of(context);
              return ListView(
                key: const PageStorageKey<String>('social-communities-list'),
                physics: const AlwaysScrollableScrollPhysics(),
                scrollCacheExtent: const ScrollCacheExtent.pixels(1000),
                padding: EdgeInsets.fromLTRB(
                  16,
                  _listTopInset,
                  16,
                  _listBottomInset,
                ),
                children: [
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          l10n.communityFindYourPeople,
                          style: Theme.of(context).textTheme.titleLarge
                              ?.copyWith(fontWeight: FontWeight.w800),
                        ),
                      ),
                      FilledButton.icon(
                        key: const ValueKey('community-create-button'),
                        onPressed: _createCommunity,
                        icon: Icon(Icons.add),
                        label: Text(l10n.communityCreate),
                      ),
                    ],
                  ),
                  SizedBox(height: 4),
                  Text(l10n.communityFindSubtitle),
                  SizedBox(height: 12),
                  Semantics(
                    textField: true,
                    label: l10n.communitySearchSemantics,
                    child: TextField(
                      key: const ValueKey('community-search-field'),
                      controller: _communitySearchController,
                      onChanged: _onCommunitySearchChanged,
                      decoration: InputDecoration(
                        hintText: l10n.communitySearchHint,
                        prefixIcon: Icon(Icons.search_rounded),
                        contentPadding: const EdgeInsets.symmetric(
                          horizontal: 12,
                          vertical: 14,
                        ),
                        border: const OutlineInputBorder(),
                      ),
                    ),
                  ),
                  if (_communityCatalog.value != null ||
                      _communitySearchController.text.trim().isNotEmpty)
                    Align(
                      alignment: Alignment.centerLeft,
                      child: TextButton.icon(
                        key: const ValueKey('community-clear-filters'),
                        onPressed: _clearCommunityFilters,
                        icon: Icon(Icons.close_rounded),
                        label: Text(l10n.communityClearFilter),
                      ),
                    ),
                  _CommunityCatalogSelector(
                    catalogs: catalogState.catalogs,
                    selectedCatalog: _communityCatalog,
                    loading: catalogState.loading,
                    error: catalogState.error,
                    onSelect: _selectCommunityCatalog,
                    onRetry: _loadCommunityCatalogs,
                  ),
                  SizedBox(height: 12),
                  ..._communitySectionWidgets(context, listState, l10n),
                ],
              );
            },
          ),
    ),
  );

  List<Widget> _communitySectionWidgets(
    BuildContext context,
    _CommunityListState state,
    AppLocalizations l10n,
  ) {
    if (state.loading) {
      return [
        Semantics(
          label: l10n.communityLoading,
          liveRegion: true,
          child: Column(
            children: List<Widget>.generate(
              3,
              (index) => Padding(
                padding: const EdgeInsets.only(bottom: 12),
                child: SkeletonBox(
                  width: double.infinity,
                  height: 88,
                  borderRadius: 16,
                ),
              ),
            ),
          ),
        ),
      ];
    }
    if (state.error != null) {
      return [
        _emptyState(context, l10n.communityError, state.error!, Icons.error_outline),
        Center(
          child: FilledButton.tonalIcon(
            key: const ValueKey('community-list-retry'),
            onPressed: () => unawaited(_loadCommunities(reset: true)),
            icon: Icon(Icons.refresh_rounded),
            label: Text(l10n.communityRetry),
          ),
        ),
      ];
    }
    if (state.items.isEmpty) {
      return [
        _emptyState(
          context,
          l10n.communityEmpty,
          l10n.communityEmptyHint,
          Icons.groups_outlined,
        ),
      ];
    }
    final joined = state.items.where(_isJoinedCommunity).toList();
    final suggested = state.items.where((c) => !_isJoinedCommunity(c)).toList();
    final widgets = <Widget>[];
    for (final entry in [
      MapEntry(l10n.communityJoined, joined),
      MapEntry(l10n.communitySuggested, suggested),
    ]) {
      if (entry.value.isEmpty) continue;
      widgets.add(
        Padding(
          padding: const EdgeInsets.only(top: 4, bottom: 8),
          child: Text(
            entry.key,
            style: Theme.of(context).textTheme.titleMedium
                ?.copyWith(fontWeight: FontWeight.w800),
          ),
        ),
      );
      for (final community in entry.value) {
        widgets.add(_communityListCard(community, l10n));
      }
    }
    if (state.loadingMore) {
      widgets.add(
        const Padding(
          padding: EdgeInsets.symmetric(vertical: 16),
          child: Center(child: CircularProgressIndicator()),
        ),
      );
    } else if (state.hasMore) {
      widgets.add(
        Center(
          child: FilledButton.tonalIcon(
            key: const ValueKey('community-load-more'),
            onPressed: () =>
                unawaited(_loadCommunities(offset: state.offset, append: true)),
            icon: Icon(Icons.expand_more_rounded),
            label: Text(l10n.communityLoadMore),
          ),
        ),
      );
    }
    return widgets;
  }

  Widget _communityListCard(
    Map<String, dynamic> community,
    AppLocalizations l10n,
  ) {
    final id = community['id']?.toString() ?? '';
    final name = community['name']?.toString() ?? '';
    final masked = community['privateMasked'] == true;
    final joined = _isJoinedCommunity(community);
    final pending = community['membershipStatus'] == 'pending';
    final typeLabel = community['communityType'] == 'channel'
        ? l10n.communityChannel
        : l10n.communityGroup;
    final catalogLabel = masked
        ? null
        : _communityCatalogDisplayName(community['catalog']?.toString());
    final avatarUrl = resolveMediaUrl(community['avatarUrl']?.toString());
    return Semantics(
      button: true,
      label: l10n.communityCardSemantics(name),
      child: InkWell(
        key: ValueKey('community-card-$id'),
        borderRadius: BorderRadius.circular(16),
        onTap: () => unawaited(_openCommunityPage(community)),
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 10),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  if (!masked) ...[
                    Container(
                      width: 44,
                      height: 44,
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(12),
                        color: AppColors.successSurface(context),
                      ),
                      clipBehavior: Clip.antiAlias,
                      child: avatarUrl != null
                          ? CachedAppImage(
                              url: avatarUrl,
                              width: 44,
                              height: 44,
                              fit: BoxFit.cover,
                              memCacheWidth: 120,
                              defaultTargetWidth: 160,
                              useBlurPlaceholder: false,
                              showRetry: false,
                              fallback: Icon(Icons.groups_rounded, size: 22),
                            )
                          : Icon(Icons.groups_rounded, size: 22),
                    ),
                    SizedBox(width: 10),
                  ],
                  Expanded(
                    child: Text(
                      name,
                      style: TextStyle(
                        fontWeight: FontWeight.w800,
                        fontSize: 16,
                      ),
                    ),
                  ),
                  SizedBox(width: 8),
                  Chip(
                    key: ValueKey('community-type-$id'),
                    label: Text(typeLabel),
                    visualDensity: VisualDensity.compact,
                  ),
                ],
              ),
              if (!masked) ...[
                SizedBox(height: 6),
                Text(
                  community['description']?.toString() ?? '',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    color: AppColors.muted(context),
                    height: 1.35,
                  ),
                ),
                if (catalogLabel != null) ...[
                  SizedBox(height: 6),
                  Chip(
                    label: Text(catalogLabel),
                    visualDensity: VisualDensity.compact,
                  ),
                ],
              ],
              SizedBox(height: 8),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  if (!masked)
                    Text(
                      l10n.communityMembersCount(
                        (community['memberCount'] as num?)?.toInt() ?? 0,
                      ),
                      style: TextStyle(
                        color: AppColors.muted(context),
                        fontSize: 13,
                      ),
                    ),
                  if (!masked &&
                      _canManageCommunity(community) &&
                      (community['joinRequiresApproval'] == true ||
                          community['visibility'] == 'private'))
                    ConstrainedBox(
                      constraints: const BoxConstraints(minHeight: 48),
                      child: TextButton.icon(
                        onPressed: () =>
                            unawaited(_manageCommunityRequests(community)),
                        icon: Icon(Icons.how_to_reg_outlined),
                        label: Text(l10n.communityRequests),
                      ),
                    ),
                  if (!masked && _canManageCommunity(community))
                    ConstrainedBox(
                      constraints: const BoxConstraints(minHeight: 48),
                      child: TextButton.icon(
                        onPressed: () => unawaited(
                          Navigator.of(context).push<void>(
                            MaterialPageRoute<void>(
                              builder: (_) => _CommunityManagementScreen(
                                client: widget.client,
                                community: asMap(community),
                                onChanged: () =>
                                    unawaited(_refreshCommunities()),
                              ),
                            ),
                          ),
                        ),
                        icon: Icon(Icons.tune_outlined),
                        label: Text(l10n.communityManage),
                      ),
                    ),
                  if (!masked && joined && _canManageCommunity(community))
                    ConstrainedBox(
                      constraints: const BoxConstraints(minHeight: 48),
                      child: TextButton.icon(
                        onPressed: () => unawaited(_editCommunity(community)),
                        icon: Icon(Icons.edit_outlined),
                        label: Text(l10n.communityEditTitle),
                      ),
                    ),
                  if (joined)
                    ConstrainedBox(
                      constraints: const BoxConstraints(minHeight: 48),
                      child: OutlinedButton.icon(
                        key: ValueKey('community-leave-$id'),
                        onPressed: () => unawaited(_leaveCommunity(community)),
                        icon: Icon(Icons.exit_to_app_rounded),
                        label: Text(l10n.communityLeave),
                      ),
                    )
                  else if (pending)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 12),
                      child: Text(
                        l10n.communityRequestPending,
                        style: TextStyle(color: AppColors.muted(context)),
                      ),
                    )
                  else
                    ConstrainedBox(
                      constraints: const BoxConstraints(minHeight: 48),
                      child: FilledButton(
                        key: ValueKey(
                          masked || _requiresApproval(community)
                              ? 'community-request-$id'
                              : 'community-join-$id',
                        ),
                        onPressed: () =>
                            unawaited(_joinOrRequestCommunity(community)),
                        child: Text(
                          masked || _requiresApproval(community)
                              ? l10n.communityRequestJoin
                              : l10n.communityJoin,
                        ),
                      ),
                    ),
                ],
              ),
              SizedBox(height: 10),
              const Divider(height: 1),
            ],
          ),
        ),
      ),
    );
  }

  Widget _inboxBody() => RefreshIndicator(
    onRefresh: _refreshConversations,
    child: ListView(
      key: const PageStorageKey<String>('social-inbox-list'),
      physics: const AlwaysScrollableScrollPhysics(),
      scrollCacheExtent: const ScrollCacheExtent.pixels(800),
      padding: EdgeInsets.fromLTRB(16, _listTopInset, 16, _listBottomInset),
      children: [
        Text(
          'Your conversations',
          style: Theme.of(context).textTheme.titleLarge
              ?.copyWith(fontWeight: FontWeight.w800),
        ),
        SizedBox(height: 10),
        if (inboxError != null && conversations.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 24, horizontal: 8),
            child: Column(
              children: [
                Text(inboxError!, textAlign: TextAlign.center),
                const SizedBox(height: 12),
                FilledButton.tonal(
                  onPressed: _refreshConversations,
                  child: const Text('Retry'),
                ),
              ],
            ),
          )
        else if (inboxLoading && conversations.isEmpty)
          const Padding(
            padding: EdgeInsets.symmetric(vertical: 40),
            child: Center(child: CircularProgressIndicator()),
          )
        else if (conversations.isEmpty)
          _emptyState(
            context,
            'Your inbox is quiet',
            'Start a conversation from a person or business profile.',
            Icons.mark_unread_chat_alt_outlined,
          ),
        ...conversations.asMap().entries.map((entry) {
          final index = entry.key;
          final conversation = asMap(entry.value);
          return Appear(
            delay: (index * 25).clamp(0, 180),
            child: Column(
              children: [
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: CircleAvatar(
                    child: Icon(
                      conversation['counterpartType'] == 'merchant'
                          ? Icons.storefront_outlined
                          : Icons.person_outline,
                    ),
                  ),
                  title: Text(
                    conversation['counterpartName']?.toString() ??
                        'Conversation',
                  ),
                  subtitle: Text(
                    conversation['latestMessage']?.toString() ??
                        'No messages yet',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  trailing: AnimatedSwitcher(
                    duration: AppMotion.fast,
                    child: conversation['status'] == 'pending'
                        ? const Chip(
                            key: ValueKey('req'),
                            label: Text('Request'),
                          )
                        : Icon(
                            Icons.chevron_right_rounded,
                            key: ValueKey('chev'),
                          ),
                  ),
                  onTap: () => _openConversation(conversation),
                ),
                const Divider(height: 1),
              ],
            ),
          );
        }),
      ],
    ),
  );

  Future<void> _openMerchant(String? id, {String? initialProductId}) async {
    if (id == null || id.isEmpty) return;
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => MerchantScreen(
          client: widget.client,
          merchantId: id,
          initialProductId: initialProductId,
        ),
      ),
    );
  }
}





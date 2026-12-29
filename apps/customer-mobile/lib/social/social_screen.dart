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
      await Navigator.of(context).push<void>(
        MaterialPageRoute<void>(
          builder: (_) => _SocialPostDetailScreen(
            client: client,
            post: post,
            onChanged: () async {},
            onMessage: (account) async {
              final id = account['id']?.toString() ?? '';
              final actorType = account['type']?.toString() ?? 'user';
              final target = switch (actorType) {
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
                      'counterpartName': account['name'] ?? 'Conversation',
                      'createdByMe': true,
                    },
                  ),
                ),
              );
            },
          ),
        ),
      );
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
    final resolved = _socialAbsoluteUrl(value);
    return ClipOval(
      child: Image.network(
        resolved ?? value,
        width: widget.radius * 2,
        height: widget.radius * 2,
        fit: BoxFit.cover,
        errorBuilder: (_, _, _) => _fallback(),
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
            separatorBuilder: (_, _) => const SizedBox(width: 8),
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
            icon: const Icon(Icons.refresh_rounded),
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
          separatorBuilder: (_, _) => const SizedBox(width: 8),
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
              semanticsLabel: l10n.communityCatalogSemantics(option.displayName),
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
  List<Map<String, dynamic>> followRequests = [];
  Map<String, dynamic> actors = {};
  final ValueNotifier<String?> _selectedCatalog = ValueNotifier<String?>(null);
  final ValueNotifier<_DiscoverCatalogsState> _catalogState =
      ValueNotifier(const _DiscoverCatalogsState());
  final ValueNotifier<_DiscoverResultsState> _discoverState =
      ValueNotifier(const _DiscoverResultsState());
  final ValueNotifier<String?> _communityCatalog = ValueNotifier<String?>(null);
  final ValueNotifier<_DiscoverCatalogsState> _communityCatalogState =
      ValueNotifier(const _DiscoverCatalogsState());
  final ValueNotifier<_CommunityListState> _communityListState =
      ValueNotifier(const _CommunityListState());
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
  String? error;
  String? selectedCommunityId;
  String? _postsCommunityId;
  String? feedNextCursor;
  bool hasMorePosts = true;
  bool loadingMorePosts = false;
  bool _feedRefreshFailed = false;
  bool _recordedFirstContent = false;
  Timer? _realtimeConnectTimer;
  final searchController = TextEditingController();
  final PageController _forYouRailController = PageController(
    viewportFraction: .82,
  );
  final PageController _nearbyRailController = PageController(
    viewportFraction: .82,
  );
  _SocialRealtime? _realtime;
  StreamSubscription<RealtimeEvent>? _realtimeSub;

  Future<void> refreshPosts() => _load(refreshDiscovery: true);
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
    PerfMonitor.instance.recordFirstContent(fromCache: fromCache, source: 'social-feed');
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
    if (posts.isNotEmpty) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _noteFirstContent(true);
      });
    }
    unawaited(_loadCatalogs());
    unawaited(_loadCommunityCatalogs());
    unawaited(_loadCommunities(reset: true));
    _realtime = _SocialRealtime(widget.client);
    _realtimeSub = _realtime!.stream.listen((event) {
      if (event.type == RealtimeEventType.socialEvent) {
        unawaited(_handleRealtime(event.data));
      }
      if (event.type == RealtimeEventType.reconnected) unawaited(_load());
      if (event.type == RealtimeEventType.communityEvent ||
          event.type == RealtimeEventType.communityResume) {
        unawaited(_load());
        unawaited(_loadCommunities(reset: true));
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
      final postSnap = _listCache.readSnapshot(_feedCacheNameFor(selectedCommunityId));
      if (postSnap != null && postSnap.items.isNotEmpty) {
        posts = postSnap.items;
        feedNextCursor = postSnap.nextCursor;
        hasMorePosts = postSnap.nextCursor != null || postSnap.items.length >= 25;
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
        _discoverState.value = _DiscoverResultsState(data: Map<String, dynamic>.from(discoverRaw));
      }
    } catch (_) {}
  }

  @override
  void dispose() {
    _realtimeConnectTimer?.cancel();
    _realtimeSub?.cancel();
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
        final previous = resolveMediaUrl(widget.client.session?.user['avatarUrl']?.toString());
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
    if (type == 'post.stats') {
      if (fromMe) return; // local card reconciles from its own API response
      setState(() {
        Map<String, dynamic> patch(dynamic raw) {
          final p = asMap(raw);
          if (p['id']?.toString() != postId) return p;
          final next = Map<String, dynamic>.from(p);
          if (event['likeCount'] != null) {
            next['likeCount'] = event['likeCount'];
          }
          if (event['commentCount'] != null) {
            next['commentCount'] = event['commentCount'];
          }
          if (event['shareCount'] != null) {
            next['shareCount'] = event['shareCount'];
          }
          if (event['repostCount'] != null) {
            next['repostCount'] = event['repostCount'];
          }
          return next;
        }

        posts = posts.map(patch).toList();
        trending = trending.map(patch).toList();
      });
      return;
    }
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
          feedNextCursor = null;
          hasMorePosts = true;
          loadingMorePosts = false;
          loading = true;
          error = null;
        }
      });
    }

    final feedPath = communityId == null
        ? '/v1/social/feed?limit=30'
        : '/v1/social/communities/$communityId/posts?limit=30';

    Future<void> loadFeed() async {
      try {
        final result = asMap(await widget.client.get(feedPath));
        if (!mounted || selectedCommunityId != communityId) return;
        final fresh = asList(result['items']);
        final nextCursor = result['nextCursor']?.toString();
        final merged = switchedCommunity || posts.isEmpty
            ? <Map<String, dynamic>>[for (final item in fresh) Map<String, dynamic>.from(item)]
            : mergeFeedItemsInPlace(posts, fresh, maxItems: 120);
        setState(() {
          posts = merged;
          feedNextCursor = (nextCursor != null && nextCursor.isNotEmpty) ? nextCursor : null;
          hasMorePosts = communityId == null
              ? (feedNextCursor != null || fresh.length >= 30)
              : fresh.length >= 30;
          loading = false;
          _feedRefreshFailed = false;
          error = posts.isEmpty ? error : null;
        });
        widget.client.realtime.seedPostStats([...posts, ...trending]);
        _noteFeedRefresh(false);
        unawaited(_listCache.saveSnapshot(
          _feedCacheNameFor(communityId),
          items: posts,
          nextCursor: feedNextCursor,
        ));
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
            final result = asMap(await widget.client.get('/v1/social/trending?limit=12'));
            if (!mounted) return;
            setState(() => trending = asList(result['items']));
            widget.client.realtime.seedPostStats([...posts, ...trending]);
            unawaited(_listCache.saveValue('trending', trending));
          } catch (_) {}
        }(),
        () async {
          try {
            final result = asMap(await widget.client.get('/v1/social/conversations?limit=30'));
            if (!mounted) return;
            setState(() => conversations = asList(result['items']));
            unawaited(_listCache.saveValue('conversations', conversations));
          } catch (_) {}
        }(),
        () async {
          try {
            final result = asMap(await widget.client.get('/v1/social/actors/me'));
            if (!mounted) return;
            setState(() => actors = asMap(result));
            unawaited(_listCache.saveValue('actors', actors));
          } catch (_) {}
        }(),
        () async {
          try {
            final result = asMap(await widget.client.get('/v1/social/follow-requests?limit=20'));
            if (!mounted) return;
            setState(() => followRequests = asList(result['items']));
            unawaited(_listCache.saveValue('followRequests', followRequests));
          } catch (_) {}
        }(),
        () async {
          try {
            final home = await _sharedData.loadHome(_sharedData.homePath, refresh: refreshDiscovery || first);
            if (!mounted) return;
            setState(() => discoveryHome = asMap(home));
            unawaited(_listCache.saveValue('discovery.home', discoveryHome));
          } catch (_) {}
        }(),
        () async {
          try {
            final nearby = await _sharedData.loadNearby(_sharedData.nearbyPath, refresh: refreshDiscovery || first);
            if (!mounted) return;
            setState(() => nearbyBusinesses = asList(nearby['items']));
            unawaited(_listCache.saveValue('discovery.nearby', nearbyBusinesses));
          } catch (_) {}
        }(),
        if (communityId != null)
          () async {
            try {
              final details = asMap(await widget.client.get('/v1/communities/$communityId'));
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
        path = '/v1/social/feed?limit=30&cursor=${Uri.encodeQueryComponent(cursor)}';
      } else {
        path = '/v1/social/communities/$communityId/posts?limit=30&offset=${posts.length}';
      }
      final result = asMap(await widget.client.get(path));
      if (!mounted || selectedCommunityId != communityId) return;
      final page = asList(result['items']);
      final nextCursor = result['nextCursor']?.toString();
      setState(() {
        posts = appendFeedPage(posts, page, maxItems: 180);
        feedNextCursor = (nextCursor != null && nextCursor.isNotEmpty) ? nextCursor : feedNextCursor;
        hasMorePosts = communityId == null
            ? ((nextCursor != null && nextCursor.isNotEmpty) && page.isNotEmpty)
            : page.length >= 30;
        loadingMorePosts = false;
      });
      widget.client.realtime.seedPostStats(posts);
      unawaited(_listCache.saveSnapshot(_feedCacheNameFor(communityId), items: posts, nextCursor: feedNextCursor));
      unawaited(_prefetchUpcomingPostMedia());
    } catch (_) {
      if (mounted) setState(() => loadingMorePosts = false);
    }
  }

  Future<void> _prefetchUpcomingPostMedia() async {
    if (!mounted || posts.isEmpty) return;
    final imageUrls = <String?>[];
    for (final post in posts.take(8)) {
      final media = asList(asMap(post)['media']);
      if (media.isEmpty) continue;
      final first = asMap(media.first);
      imageUrls.add(cardImageUrlFromMedia(first) ?? first['thumbnailUrl']?.toString() ?? first['url']?.toString());
    }
    final width = MediaQuery.maybeSizeOf(context)?.width ?? 360;
    precacheUpcomingImages(context, imageUrls, logicalWidth: width - 32, maxItems: 4, defaultTargetWidth: 720);
    for (final post in posts.take(4)) {
      final media = asList(asMap(post)['media']);
      for (final raw in media.take(1)) {
        final item = asMap(raw);
        if (!isVideoMedia(item)) continue;
        final source = selectVideoSource(
          url: item['url']?.toString() ?? '',
          hlsUrl: item['hlsUrl']?.toString(),
        );
        if (!source.isHls && source.url.isNotEmpty) {
          final resolved = resolveMediaUrl(source.url) ?? source.url;
          appVideoPrefetchQueue.enqueue(resolved, headers: widget.client.mediaHeadersForUrl(resolved));
        }
      }
    }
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
    if (stored == null || catalogs.any((option) => option.slug == stored)) return;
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
    await Future.wait([_loadCatalogs(), _searchPeople()]);
  }

  Future<void> _searchPeople() async {
    final generation = ++_discoverGeneration;
    _discoverState.value = _DiscoverResultsState(
      data: _discoverState.value.data,
      loading: _discoverState.value.data.isEmpty,
    );
    try {
      final query = Uri.encodeQueryComponent(searchController.text.trim());
      final catalog = _selectedCatalog.value;
      final catalogPart = catalog == null
          ? ''
          : '&catalog=${Uri.encodeQueryComponent(catalog)}';
      final result = await widget.client.get(
        '/v1/social/discover?limit=15&q=$query$catalogPart',
      );
      if (!mounted || generation != _discoverGeneration) return;
      final data = asMap(result);
      _discoverState.value = _DiscoverResultsState(data: data);
      final q = searchController.text.trim();
      if (q.isEmpty && catalog == null) {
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
      if (_discoverState.value.data.isEmpty && !(_discoverState.value.loading)) {
        await _searchPeople();
      }
      return;
    }
    if (next == _SocialSection.communities) {
      if (_communityListState.value.items.isEmpty && !_communityListState.value.loading) {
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
    await _selectSection(_SocialSection.discover.index);
  }

  Future<void> _refreshConversations() async {
    try {
      final result = asMap(await widget.client.get('/v1/social/conversations?limit=30'));
      if (!mounted) return;
      setState(() => conversations = asList(result['items']));
      unawaited(_listCache.saveValue('conversations', conversations));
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
                        ? const Center(
                            child: Text('You have not blocked anyone.'),
                          )
                        : ListView(
                            children: blocked
                                .map(
                                  (account) => ListTile(
                                    leading: const CircleAvatar(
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
                                      child: const Text('Unblock'),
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
          const SnackBar(content: Text('This profile is not available right now.')),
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
        managedBusinessIds
            .contains(community['ownerBusinessAccountId']?.toString());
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
            (row['displayName'] ?? row['display_name'])?.toString().trim() ?? '';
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
    if (stored == null || catalogs.any((option) => option.slug == stored)) return;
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
    const limit = 20;
    final previous = _communityListState.value;
    _communityListState.value = _CommunityListState(
      items: append ? previous.items : const [],
      loading: !append,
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
        ..sort((a, b) =>
            (_isJoinedCommunity(b) ? 1 : 0).compareTo(_isJoinedCommunity(a) ? 1 : 0));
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
      _communityListState.value = _CommunityListState(
        items: append ? previous.items : const [],
        loading: false,
        error: cause.toString(),
        offset: start,
        hasMore: append ? previous.hasMore : false,
      );
    }
  }

  Future<void> _refreshCommunities() => Future.wait<dynamic>([
        _load(),
        _loadCommunityCatalogs(),
        _loadCommunities(reset: true),
      ]);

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
      final status = result['status']?.toString() == 'pending' ? 'pending' : desired;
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
          '/v1/social/communities/$communityId/requests?limit=50',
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
                        ? const Center(
                            child: Text('No one is waiting to join.'),
                          )
                        : ListView(
                            children: requests
                                .map(
                                  (request) => ListTile(
                                    leading: const CircleAvatar(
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
                                          child: const Text('Decline'),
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
                                          child: const Text('Approve'),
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

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    final canvas = Theme.of(context).scaffoldBackgroundColor;
    return Column(
      children: [
        Material(
          color: canvas,
          child: ValueListenableBuilder<int>(
            valueListenable: widget.client.realtime.unreadMessages,
            builder: (context, unreadMessages, _) => Padding(
              padding: const EdgeInsets.fromLTRB(12, 2, 12, 0),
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
        ),
        if (homeScrolled)
          Divider(
            height: 1,
            thickness: 1,
            color: scheme.outlineVariant.withValues(alpha: .55),
          ),
        if (error != null && posts.isEmpty && section == _SocialSection.feed)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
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
        Expanded(
          child: NotificationListener<ScrollNotification>(
            onNotification: (notification) {
              if (notification.metrics.axis == Axis.vertical) {
                final next = notification.metrics.pixels > 2;
                if (next != homeScrolled) setState(() => homeScrolled = next);
              }
              return false;
            },
            child: _sectionBody(),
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
      return ConnectingLoader(message: 'Loading communities?', onRetry: _load);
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
              child: const Text('Load more'),
            ),
          ),
        ),
    ];

    final itemCount = headerWidgets.length + posts.length + footerWidgets.length;
    return RefreshIndicator(
      onRefresh: () => _load(refreshDiscovery: true),
      child: ListView.builder(
        key: const PageStorageKey<String>('social-feed-list'),
        physics: const AlwaysScrollableScrollPhysics(),
        cacheExtent: 1200,
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 22),
        itemCount: itemCount,
        itemBuilder: (context, index) {
          if (index < headerWidgets.length) return headerWidgets[index];
          final postIndex = index - headerWidgets.length;
          if (postIndex < posts.length) {
            final post = asMap(posts[postIndex]);
            final postId = post['id']?.toString() ?? 'post-$postIndex';
            return RepaintBoundary(
              key: ValueKey<String>('post-$postId'),
              child: _SocialPostCard(
                client: widget.client,
                post: post,
                onChanged: () => _load(refreshDiscovery: false),
                onMessage: _startMessage,
                onNotice: _showMessage,
                realtime: _realtime,
              ),
            );
          }
          return footerWidgets[postIndex - posts.length];
        },
      ),
    );
  }

  Widget _offlineFeedBanner() {
    return ValueListenableBuilder<ConnectionStateLabel>(
      valueListenable: widget.client.connectionState,
      builder: (context, state, _) {
        final offline = widget.client.offline || state != ConnectionStateLabel.connected;
        final label = offline ? 'Offline ? showing saved posts' : 'Saved posts ? pull to refresh';
        final icon = offline ? Icons.wifi_off_rounded : Icons.cloud_done_outlined;
        return Container(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
          decoration: BoxDecoration(
            color: Theme.of(context).colorScheme.surfaceContainerHighest.withValues(alpha: 0.7),
            borderRadius: BorderRadius.circular(12),
          ),
          child: Row(
            children: [
              Icon(icon, size: 16),
              const SizedBox(width: 8),
              Expanded(child: Text(label, style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600))),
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
          child: PageView.builder(
            controller: controller,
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
                    fallback: const ColoredBox(
                      color: Color(0xFFF0EAD9),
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
                      icon: const Icon(Icons.add_rounded, size: 18),
                      label: const Text('Add'),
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
                    style: const TextStyle(fontWeight: FontWeight.w800),
                  ),
                  const SizedBox(height: 2),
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
            leading: const Icon(Icons.groups_rounded),
            title: Text(name, style: const TextStyle(fontWeight: FontWeight.w700)),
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
              icon: const Icon(Icons.close),
            ),
          ),
          if (communityDetails['joinRequiresApproval'] == true)
            Padding(
              padding: const EdgeInsets.fromLTRB(8, 0, 8, 6),
              child: Text(
                'Joining requires approval from the owner or an admin with approve permission. '
                'Pending requests are visible to them in Requests.',
                style: const TextStyle(
                  color: Color(0xFF68716B),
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
      color: const Color(0xFFF7F1EA),
      borderRadius: BorderRadius.circular(16),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'Follow requests · ${followRequests.length}',
          style: const TextStyle(fontWeight: FontWeight.w800),
        ),
        const SizedBox(height: 6),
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
                child: const Text('Decline'),
              ),
              FilledButton.tonal(
                onPressed: () =>
                    _decideFollow(request['userId'].toString(), 'accept'),
                child: const Text('Approve'),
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
          separatorBuilder: (_, _) => const SizedBox(width: 10),
          itemBuilder: (context, index) {
            final product = trending[index];
            return SizedBox(
              width: 218,
              child: Material(
                color: const Color(0xFF20261F),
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
                          style: const TextStyle(
                            color: Colors.white,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        Text(
                          '${product['merchantName'] ?? 'Local business'} · ${money(product['priceMinor'] as num?, product['currency']?.toString())}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            color: Colors.white70,
                            fontSize: 12,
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
      const SizedBox(height: 6),
    ],
  );

  Widget _discoverBody() => RefreshIndicator(
    onRefresh: _refreshDiscover,
    child: ListView(
      key: const PageStorageKey<String>('social-discover-list'),
      cacheExtent: 1000,
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
      children: [
        TextField(
          controller: searchController,
          textInputAction: TextInputAction.search,
          onSubmitted: (_) => unawaited(_searchPeople()),
          decoration: InputDecoration(
            hintText: 'Find people, shops, and organizations',
            prefixIcon: const Icon(Icons.search_rounded),
            suffixIcon: IconButton(
              onPressed: _searchPeople,
              icon: ValueListenableBuilder<_DiscoverResultsState>(
                valueListenable: _discoverState,
                builder: (context, state, _) => state.loading
                    ? const SizedBox.square(
                        dimension: 18,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Icon(Icons.arrow_forward_rounded),
              ),
            ),
          ),
        ),
        const SizedBox(height: 12),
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
        const SizedBox(height: 12),
        ValueListenableBuilder<_DiscoverResultsState>(
          valueListenable: _discoverState,
          builder: (context, state, _) => _discoverResults(state),
        ),
      ],
    ),
  );

  Widget _discoverResults(_DiscoverResultsState state) {
    final l10n = AppLocalizations.of(context);
    if (state.loading && state.data.isEmpty) return const AppListLoading(itemCount: 3);
    if (state.error != null && state.data.isEmpty) {
      return Column(
        children: [
          Text(state.error!, textAlign: TextAlign.center),
          const SizedBox(height: 8),
          FilledButton.icon(
            key: const ValueKey('discover-results-retry'),
            onPressed: _searchPeople,
            icon: const Icon(Icons.refresh_rounded),
            label: Text(l10n.discoverRetry),
          ),
        ],
      );
    }
    final data = state.data;
    final catalog = _selectedCatalog.value;
    final children = <Widget>[
      if (catalog == null) ..._discoveryGroup(
        l10n.discoverPeople,
        asList(data['users']),
        Icons.person_outline_rounded,
        fallbackHandle: 'people',
      ),
      ..._discoveryGroup(
        l10n.discoverMerchants,
        asList(data['merchants']),
        Icons.storefront_outlined,
        fallbackHandle: 'merchants',
      ),
      ..._discoveryGroup(
        l10n.discoverOrganizations,
        asList(data['businesses']),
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
                icon: const Icon(Icons.close_rounded),
                label: Text(l10n.discoverClearFilter),
              ),
          ],
        ),
      );
    }
    return Column(children: children);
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
                style: const TextStyle(fontWeight: FontWeight.w600),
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
                    icon: const Icon(Icons.chat_bubble_outline_rounded),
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
      const SizedBox(height: 12),
    ];
  }

  Widget _communitiesBody() => RefreshIndicator(
    onRefresh: _refreshCommunities,
    child: ValueListenableBuilder<_DiscoverCatalogsState>(
      valueListenable: _communityCatalogState,
      builder: (context, catalogState, _) => ValueListenableBuilder<_CommunityListState>(
        valueListenable: _communityListState,
        builder: (context, listState, _) {
          final l10n = AppLocalizations.of(context);
          return ListView(
            key: const PageStorageKey<String>('social-communities-list'),
            cacheExtent: 1000,
            padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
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
                    icon: const Icon(Icons.add),
                    label: Text(l10n.communityCreate),
                  ),
                ],
              ),
              const SizedBox(height: 4),
              Text(l10n.communityFindSubtitle),
              const SizedBox(height: 12),
              Semantics(
                textField: true,
                label: l10n.communitySearchSemantics,
                child: TextField(
                  key: const ValueKey('community-search-field'),
                  controller: _communitySearchController,
                  onChanged: _onCommunitySearchChanged,
                  decoration: InputDecoration(
                    hintText: l10n.communitySearchHint,
                    prefixIcon: const Icon(Icons.search_rounded),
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
                    icon: const Icon(Icons.close_rounded),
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
              const SizedBox(height: 12),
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
        _emptyState(l10n.communityError, state.error!, Icons.error_outline),
        Center(
          child: FilledButton.tonalIcon(
            key: const ValueKey('community-list-retry'),
            onPressed: () => unawaited(_loadCommunities(reset: true)),
            icon: const Icon(Icons.refresh_rounded),
            label: Text(l10n.communityRetry),
          ),
        ),
      ];
    }
    if (state.items.isEmpty) {
      return [
        _emptyState(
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
            onPressed: () => unawaited(
              _loadCommunities(offset: state.offset, append: true),
            ),
            icon: const Icon(Icons.expand_more_rounded),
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
        : _communityCatalogDisplayName(
            community['catalog']?.toString(),
          );
    final avatarUrl = resolveMediaUrl(
      community['avatarUrl']?.toString(),
    );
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
                        color: const Color(0xFFE8F1EA),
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
                              fallback: const Icon(Icons.groups_rounded, size: 22),
                            )
                          : const Icon(Icons.groups_rounded, size: 22),
                    ),
                    const SizedBox(width: 10),
                  ],
                  Expanded(
                    child: Text(
                      name,
                      style: const TextStyle(
                        fontWeight: FontWeight.w800,
                        fontSize: 16,
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  Chip(
                    key: ValueKey('community-type-$id'),
                    label: Text(typeLabel),
                    visualDensity: VisualDensity.compact,
                  ),
                ],
              ),
              if (!masked) ...[
                const SizedBox(height: 6),
                Text(
                  community['description']?.toString() ?? '',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    color: Color(0xFF5F6A62),
                    height: 1.35,
                  ),
                ),
                if (catalogLabel != null) ...[
                  const SizedBox(height: 6),
                  Chip(
                    label: Text(catalogLabel),
                    visualDensity: VisualDensity.compact,
                  ),
                ],
              ],
              const SizedBox(height: 8),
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
                      style: const TextStyle(
                        color: Color(0xFF68716B),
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
                        icon: const Icon(Icons.how_to_reg_outlined),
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
                                onChanged: () => unawaited(
                                  _refreshCommunities(),
                                ),
                              ),
                            ),
                          ),
                        ),
                        icon: const Icon(Icons.tune_outlined),
                        label: Text(l10n.communityManage),
                      ),
                    ),
                  if (!masked && joined && _canManageCommunity(community))
                    ConstrainedBox(
                      constraints: const BoxConstraints(minHeight: 48),
                      child: TextButton.icon(
                        onPressed: () => unawaited(_editCommunity(community)),
                        icon: const Icon(Icons.edit_outlined),
                        label: Text(l10n.communityEditTitle),
                      ),
                    ),
                  if (joined)
                    ConstrainedBox(
                      constraints: const BoxConstraints(minHeight: 48),
                      child: OutlinedButton.icon(
                        key: ValueKey('community-leave-$id'),
                        onPressed: () => unawaited(_leaveCommunity(community)),
                        icon: const Icon(Icons.exit_to_app_rounded),
                        label: Text(l10n.communityLeave),
                      ),
                    )
                  else if (pending)
                    Padding(
                      padding: const EdgeInsets.symmetric(vertical: 12),
                      child: Text(
                        l10n.communityRequestPending,
                        style: const TextStyle(color: Color(0xFF68716B)),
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
              const SizedBox(height: 10),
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
      cacheExtent: 800,
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
      children: [
        Text(
          'Your conversations',
          style: Theme.of(context).textTheme.titleLarge
              ?.copyWith(fontWeight: FontWeight.w800),
        ),
        const SizedBox(height: 10),
        if (conversations.isEmpty)
          _emptyState(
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
                        : const Icon(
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

  Widget _emptyState(String title, String body, IconData icon) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 40, horizontal: 18),
    child: Column(
      children: [
        Icon(icon, size: 42, color: const Color(0xFF7A8379)),
        const SizedBox(height: 12),
        Text(
          title,
          style: const TextStyle(fontWeight: FontWeight.w800, fontSize: 17),
        ),
        const SizedBox(height: 5),
        Text(
          body,
          textAlign: TextAlign.center,
          style: const TextStyle(color: Color(0xFF68716B)),
        ),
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

class _SocialProfileEditor extends StatefulWidget {
  const _SocialProfileEditor({required this.client, required this.profile});
  final ApiClient client;
  final Map<String, dynamic> profile;

  @override
  State<_SocialProfileEditor> createState() => _SocialProfileEditorState();
}

class _SocialProfileEditorState extends State<_SocialProfileEditor> {
  late final displayName = TextEditingController(
    text: widget.profile['displayName']?.toString() ?? '',
  );
  late final handle = TextEditingController(
    text: widget.profile['handle']?.toString() ?? '',
  );
  late final bio = TextEditingController(
    text: widget.profile['bio']?.toString() ?? '',
  );
  late String visibility = widget.profile['visibility']?.toString() ?? 'public';
  XFile? avatarFile;
  Uint8List? avatarBytes;
  bool busy = false;

  @override
  void dispose() {
    displayName.dispose();
    handle.dispose();
    bio.dispose();
    super.dispose();
  }

  Future<void> _pickAvatar() async {
    final source = await showModalBottomSheet<ImageSource>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.camera_alt_outlined),
              title: const Text('Take a photo'),
              onTap: () => Navigator.pop(context, ImageSource.camera),
            ),
            ListTile(
              leading: const Icon(Icons.photo_library_outlined),
              title: const Text('Choose from gallery'),
              onTap: () => Navigator.pop(context, ImageSource.gallery),
            ),
          ],
        ),
      ),
    );
    if (source == null || !mounted) return;
    final picked = await ImagePicker().pickImage(
      source: source,
      maxWidth: 1024,
      maxHeight: 1024,
      imageQuality: 85,
    );
    if (picked == null || !mounted) return;
    final bytes = await picked.readAsBytes();
    if (!mounted) return;
    if (bytes.isEmpty || bytes.length > 2 * 1024 * 1024) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Choose a photo smaller than 2 MB.')),
      );
      return;
    }
    setState(() {
      avatarFile = picked;
      avatarBytes = bytes;
    });
  }

  String _mimeForName(String name) {
    final lower = name.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    return 'image/jpeg';
  }

  String? get _profileAvatarUrl {
    return _socialAbsoluteUrl(widget.profile['avatarUrl']?.toString());
  }

  Future<void> _save() async {
    setState(() => busy = true);
    try {
      final name = displayName.text.trim();
      final previousName = widget.profile['displayName']?.toString() ?? '';
      if (name.isNotEmpty && name != previousName) {
        await widget.client.patch('/v1/users/me', {'displayName': name});
      }
      if (avatarFile != null && avatarBytes != null) {
        final previousAvatar = _profileAvatarUrl;
        final updated = asMap(
          await widget.client.post('/v1/users/me/avatar', {
            'fileName': avatarFile!.name,
            'contentType': _mimeForName(avatarFile!.name),
            'dataBase64': base64Encode(avatarBytes!),
          }),
        );
        await widget.client.storage.clearApiCache();
        await evictCachedAppImage(previousAvatar);
        final nextResolved = _socialAbsoluteUrl(updated['avatarUrl']?.toString());
        await evictCachedAppImage(nextResolved);
        widget.client.session?.user['avatarUrl'] = updated['avatarUrl'];
      }
      await widget.client.post('/v1/social/profile', {
        'handle': handle.text.trim().isEmpty ? null : handle.text.trim(),
        'bio': bio.text.trim(),
        'visibility': visibility,
        if (avatarFile != null) 'avatarUrl': null,
      });
      if (mounted) Navigator.pop(context, true);
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.fromLTRB(
      20,
      12,
      20,
      MediaQuery.viewInsetsOf(context).bottom + 20,
    ),
    child: SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Edit profile',
            style: Theme.of(context).textTheme.titleLarge
                ?.copyWith(fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 14),
          Align(
            alignment: Alignment.center,
            child: Column(
              children: [
                CircleAvatar(
                  radius: 48,
                  backgroundColor: Theme.of(context)
                      .colorScheme
                      .primaryContainer,
                  backgroundImage: avatarBytes != null
                      ? MemoryImage(avatarBytes!)
                      : _profileAvatarUrl != null
                      ? appCachedImageProvider(_profileAvatarUrl!, memCacheWidth: 240)
                      : null,
                  child: avatarBytes == null && _profileAvatarUrl == null
                      ? Text(
                          displayName.text.trim().isEmpty
                              ? 'M'
                              : displayName.text
                                    .trim()
                                    .characters
                                    .first
                                    .toUpperCase(),
                          style: const TextStyle(
                            fontSize: 28,
                            fontWeight: FontWeight.w800,
                          ),
                        )
                      : null,
                ),
                const SizedBox(height: 8),
                TextButton.icon(
                  onPressed: busy ? null : _pickAvatar,
                  icon: const Icon(Icons.photo_camera_outlined),
                  label: Text(
                    avatarBytes == null
                        ? 'Change photo'
                        : 'Change selected photo',
                  ),
                ),
              ],
            ),
          ),
          TextField(
            controller: displayName,
            maxLength: 80,
            textCapitalization: TextCapitalization.words,
            decoration: const InputDecoration(labelText: 'Name'),
          ),
          TextField(
            controller: handle,
            maxLength: 30,
            decoration: const InputDecoration(
              labelText: 'Handle',
              prefixText: '@',
              helperText: '3–30 letters, numbers, or underscores',
            ),
          ),
          TextField(
            controller: bio,
            maxLength: 500,
            maxLines: 3,
            decoration: const InputDecoration(labelText: 'About you'),
          ),
          DropdownButtonFormField<String>(
            initialValue: visibility,
            decoration: const InputDecoration(labelText: 'Profile visibility'),
            items: const [
              DropdownMenuItem(
                value: 'public',
                child: Text('Public · anyone can see public posts'),
              ),
              DropdownMenuItem(
                value: 'private',
                child: Text('Private · approve followers first'),
              ),
            ],
            onChanged: (value) =>
                setState(() => visibility = value ?? 'public'),
          ),
          const SizedBox(height: 16),
          SizedBox(
            width: double.infinity,
            child: FilledButton(
              onPressed: busy ? null : _save,
              child: Text(busy ? 'Saving…' : 'Save profile'),
            ),
          ),
        ],
      ),
    ),
  );
}

class _SocialProfileScreen extends StatefulWidget {
  const _SocialProfileScreen({
    required this.client,
    required this.account,
    required this.onMessage,
  });
  final ApiClient client;
  final Map<String, dynamic> account;
  final Future<void> Function(Map<String, dynamic>) onMessage;

  @override
  State<_SocialProfileScreen> createState() => _SocialProfileScreenState();
}

class _SocialProfileScreenState extends State<_SocialProfileScreen>
    with SingleTickerProviderStateMixin {
  late final TabController tabs = TabController(length: 3, vsync: this);
  late final _SocialFollowStore _followStore;
  Map<String, dynamic> profile = {};
  List<Map<String, dynamic>> posts = [];
  List<Map<String, dynamic>> shopProducts = [];
  List<Map<String, dynamic>> shopCategories = [];
  int shopProductCount = 0;
  Map<String, dynamic> merchantDetails = {};
  String? selectedShopCategoryId;
  bool loading = true;
  bool shopLoading = false;
  String? error;

  String get id => widget.account['id']?.toString() ?? '';
  String get type => widget.account['type']?.toString() ?? 'user';
  String get profilePath => type == 'merchant'
      ? '/v1/social/merchants/$id/profile'
      : type == 'business'
      ? '/v1/social/businesses/$id/profile'
      : '/v1/social/profiles/$id';
  @override
  void initState() {
    super.initState();
    _followStore = _SocialFollowStore.forClient(widget.client);
    _followStore.addListener(_onFollowStoreChanged);
    unawaited(_load());
  }

  void _onFollowStoreChanged() {
    if (!mounted) return;
    final following =
        _followStore.read(profile, type: type, id: id)['isFollowing'] == true;
    if (profile['visibility'] == 'private' &&
        following != (profile['isFollowing'] == true) &&
        !loading) {
      unawaited(_load());
    }
    setState(() {});
  }

  @override
  void dispose() {
    _followStore.removeListener(_onFollowStoreChanged);
    tabs.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      loading = true;
      shopLoading = type == 'merchant';
      error = null;
    });
    try {
      final result = asMap(await widget.client.get(profilePath));
      if (!mounted) return;
      _followStore.seed(result, type: type, id: id);
      setState(() {
        profile = _followStore.read(result, type: type, id: id);
        posts = asList(result['posts']);
        if (type == 'merchant') {
          merchantDetails = asMap(result['merchantDetails']);
          final shop = asMap(result['shop']);
          shopCategories = asList(shop['categories']);
          shopProducts = asList(shop['topProducts']);
          shopProductCount =
              (shop['productCount'] as num?)?.toInt() ?? shopProducts.length;
        }
      });
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) {
        setState(() {
          loading = false;
          shopLoading = false;
        });
      }
    }
  }

  Future<void> _toggleFollow() async {
    try {
      await _followStore.toggle(profile, type: type, id: id);
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    }
  }

  Future<void> _openMerchantProduct(Map<String, dynamic> product) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => MerchantScreen(
          client: widget.client,
          merchantId: id,
          initialProductId: product['id']?.toString(),
        ),
      ),
    );
  }

  Widget _shopTab() {
    if (type != 'merchant') {
      final shop = asMap(profile['shop']);
      if (shop.isEmpty) {
        return Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Text(
              'This business does not have a customer shop catalog yet.',
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodyMedium,
            ),
          ),
        );
      }
      return ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Card(
            child: ListTile(
              leading: const Icon(Icons.storefront_rounded),
              title: const Text('Business shop'),
              subtitle: const Text('Browse products shared by this business.'),
            ),
          ),
        ],
      );
    }
    if (shopLoading && shopProducts.isEmpty) {
      return ConnectingLoader(message: 'Loading shop products…', onRetry: _load);
    }
    final parentCategories = shopCategories
        .where((category) => category['parentId'] == null)
        .toList();
    final children = shopCategories
        .where(
          (category) =>
              category['parentId']?.toString() == selectedShopCategoryId,
        )
        .toList();
    final childIds = children
        .map((category) => category['id']?.toString())
        .toSet();
    final visibleProducts = selectedShopCategoryId == null
        ? shopProducts
        : shopProducts.where((product) {
            final categoryId = product['categoryId']?.toString();
            return categoryId == selectedShopCategoryId ||
                childIds.contains(categoryId);
          }).toList();
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          FilledButton.icon(
            onPressed: () => Navigator.of(context).push<void>(
              MaterialPageRoute<void>(
                builder: (_) =>
                    MerchantScreen(client: widget.client, merchantId: id),
              ),
            ),
            icon: const Icon(Icons.storefront_rounded),
            label: const Text('Order from this store'),
          ),
          if (shopCategories.isNotEmpty) ...[
            const SizedBox(height: 14),
            SizedBox(
              height: 42,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: parentCategories.length + 1,
                separatorBuilder: (_, _) => const SizedBox(width: 8),
                itemBuilder: (context, index) {
                  if (index == 0) {
                    return ChoiceChip(
                      label: const Text('All'),
                      selected: selectedShopCategoryId == null,
                      onSelected: (_) =>
                          setState(() => selectedShopCategoryId = null),
                    );
                  }
                  final category = parentCategories[index - 1];
                  final categoryId = category['id']?.toString();
                  return ChoiceChip(
                    label: Text(
                      category['displayName']?.toString() ?? 'Category',
                    ),
                    selected: selectedShopCategoryId == categoryId,
                    onSelected: (_) => setState(
                      () => selectedShopCategoryId =
                          selectedShopCategoryId == categoryId
                          ? null
                          : categoryId,
                    ),
                  );
                },
              ),
            ),
            if (children.isNotEmpty) ...[
              const SizedBox(height: 8),
              SizedBox(
                height: 42,
                child: ListView.separated(
                  scrollDirection: Axis.horizontal,
                  itemCount: children.length,
                  separatorBuilder: (_, _) => const SizedBox(width: 8),
                  itemBuilder: (context, index) {
                    final category = children[index];
                    final categoryId = category['id']?.toString();
                    return ChoiceChip(
                      label: Text(
                        category['displayName']?.toString() ?? 'Category',
                      ),
                      selected: selectedShopCategoryId == categoryId,
                      onSelected: (_) => setState(
                        () => selectedShopCategoryId =
                            selectedShopCategoryId == categoryId
                            ? category['parentId']?.toString()
                            : categoryId,
                      ),
                    );
                  },
                ),
              ),
            ],
          ],
          const SizedBox(height: 12),
          for (final product in visibleProducts)
            Card(
              child: ListTile(
                leading: SizedBox(
                  width: 54,
                  height: 54,
                  child: AppNetworkImage(
                    url: product['imageUrl']?.toString(),
                    fit: BoxFit.cover,
                    fallback: const ColoredBox(
                      color: Color(0xFFF0EAD9),
                      child: Icon(Icons.shopping_bag_outlined),
                    ),
                  ),
                ),
                title: Text(
                  product['displayName']?.toString() ?? 'Product',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
                subtitle: Text(
                  '${money(product['basePriceMinor'] as num?, product['currency']?.toString())}${product['description'] == null ? '' : ' · ${product['description']}'}',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
                trailing: const Icon(Icons.add_circle_outline_rounded),
                onTap: () => _openMerchantProduct(product),
              ),
            ),
          if (visibleProducts.isEmpty)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 32),
              child: Center(
                child: Text('No products are available right now.'),
              ),
            ),
        ],
      ),
    );
  }

  Widget _postsTab({bool mediaOnly = false}) {
    final visible = mediaOnly
        ? posts.where((post) => asList(post['media']).isNotEmpty).toList()
        : posts;
    if (loading && posts.isEmpty) {
      return ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
        children: List.generate(2, (_) => _socialPostSkeleton(context)),
      );
    }
    if (error != null && posts.isEmpty) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(24),
        children: [
          Icon(
            Icons.cloud_off_outlined,
            size: 42,
            color: Theme.of(context).colorScheme.error,
          ),
          const SizedBox(height: 10),
          Text(error!, textAlign: TextAlign.center),
          Center(
            child: OutlinedButton.icon(
              onPressed: _load,
              icon: const Icon(Icons.refresh_rounded),
              label: const Text('Try again'),
            ),
          ),
        ],
      );
    }
    if (!canViewContent) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.lock_outline_rounded, size: 38),
              const SizedBox(height: 10),
              const Text('This profile is private.'),
              const SizedBox(height: 6),
              Text(
                waitingFollow
                    ? 'Your follow request is waiting for approval.'
                    : 'Follow this account to see its posts.',
              ),
            ],
          ),
        ),
      );
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
        children: [
          if (visible.isEmpty)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 38),
              child: Center(child: Text('No updates have been shared yet.')),
            ),
          ...visible.map(
            (post) => _SocialPostCard(
              key: ValueKey(post['id']),
              client: widget.client,
              post: post,
              onChanged: _load,
              onMessage: widget.onMessage,
              onNotice: (message) =>
                  ScaffoldMessenger.of(context)
                      .showSnackBar(SnackBar(content: Text(message))),
            ),
          ),
        ],
      ),
    );
  }

  bool get canViewContent =>
      profile['canViewContent'] != false &&
      !(profile['visibility'] == 'private' &&
          _followStore.read(profile, type: type, id: id)['isFollowing'] !=
              true);

  bool get waitingFollow =>
      _followStore.read(profile, type: type, id: id)['followStatus'] ==
      'pending';

  Future<void> _openConnections(String kind) async {
    if (kind == 'following' && type != 'user') return;
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => _SocialConnectionListScreen(
          client: widget.client,
          accountId: id,
          accountType: type,
          kind: kind,
        ),
      ),
    );
  }

  Widget _aboutTab(String name) {
    final isMerchant = type == 'merchant';
    final description =
        (profile['bio'] ??
                merchantDetails['description'] ??
                profile['description'])
            ?.toString();
    final hours = asList(
      isMerchant ? merchantDetails['weeklyHours'] : profile['weeklyHours'],
    );
    final latitude = (merchantDetails['latitude'] as num?)?.toDouble();
    final longitude = (merchantDetails['longitude'] as num?)?.toDouble();
    final address =
        merchantDetails['addressLine'] ??
        merchantDetails['primaryLocationName'] ??
        profile['address'] ??
        profile['locationName'];
    final phone = merchantDetails['businessPhone']?.toString();
    final email = merchantDetails['businessEmail']?.toString();
    final website = merchantDetails['websiteUrl']?.toString();
    final rating = merchantDetails['rating'] ?? profile['rating'];
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        if ((description ?? '').trim().isNotEmpty)
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.info_outline_rounded),
            title: Text(description!),
          ),
        if (rating != null)
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.star_rounded),
            title: Text('$rating rating'),
            subtitle: merchantDetails['ratingCount'] == null
                ? null
                : Text('${merchantDetails['ratingCount']} reviews'),
          ),
        if (address != null)
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.location_on_outlined),
            title: Text(address.toString()),
          ),
        if (latitude != null && longitude != null)
          _ProfilePlaceMapPreview(
            client: widget.client,
            name: name,
            address: address?.toString(),
            latitude: latitude,
            longitude: longitude,
          ),
        if ((phone ?? '').isNotEmpty)
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.call_outlined),
            title: Text(phone!),
            onTap: () => launchUrl(Uri(scheme: 'tel', path: phone)),
          ),
        if ((email ?? '').isNotEmpty)
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.email_outlined),
            title: Text(email!),
            onTap: () => launchUrl(Uri(scheme: 'mailto', path: email)),
          ),
        if ((website ?? '').isNotEmpty)
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.open_in_new_rounded),
            title: Text(website!),
            onTap: () => launchUrl(Uri.parse(website)),
          ),
        if (hours.isNotEmpty)
          ...hours.map(
            (entry) => ListTile(
              contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.schedule_outlined),
              title: Text('${entry['label'] ?? entry['day'] ?? ''}'),
              subtitle: Text(
                entry['closed'] == true
                    ? 'Closed'
                    : '${entry['open'] ?? ''} – ${entry['close'] ?? ''}',
              ),
            ),
          ),
        if ((description ?? '').trim().isEmpty &&
            hours.isEmpty &&
            address == null)
          Center(child: Text('More information about $name is coming soon.')),
      ],
    );
  }

  Widget _profileStat(String label, String count, {VoidCallback? onTap}) =>
      InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(10),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(count, style: const TextStyle(fontWeight: FontWeight.w800)),
              Text(label, style: Theme.of(context).textTheme.bodySmall),
            ],
          ),
        ),
      );

  Widget _profileAvatar(String name) {
    return _SocialAvatar(
      client: widget.client,
      url: profile['avatarUrl']?.toString(),
      name: name,
      radius: 38,
    );
  }

  Tab _iconTab(IconData icon, String label) => Tab(
    child: Tooltip(
      message: label,
      child: Semantics(
        label: label,
        button: true,
        child: SizedBox(
          width: 48,
          height: 48,
          child: Center(child: Icon(icon)),
        ),
      ),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final currentProfile = _followStore.read(profile, type: type, id: id);
    final name = currentProfile['name']?.toString() ?? 'Profile';
    final bio = currentProfile['bio']?.toString() ?? '';
    final avatar = currentProfile['avatarUrl']?.toString();
    final isFollowing = currentProfile['isFollowing'] == true;
    final isPending = currentProfile['isPending'] == true;
    final isMerchant = type == 'merchant';
    final scheme = Theme.of(context).colorScheme;

    final header = Padding(
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              _profileAvatar(name),
              const SizedBox(width: 18),
              Expanded(
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                  children: [
                    _profileStat('Posts', '${profile['postCount'] ?? posts.length}'),
                    _profileStat('Followers', '${currentProfile['followerCount'] ?? 0}', onTap: () => _openConnections('followers')),
                    if (type == 'user')
                      _profileStat('Following', '${currentProfile['followingCount'] ?? 0}', onTap: () => _openConnections('following')),
                  ],
                ),
              ),
            ],
          ),
          const SizedBox(height: 10),
          Wrap(
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: 6,
            children: [
              Text(name, style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w800)),
              if (profile['isVerified'] == true || profile['verified'] == true || merchantDetails['isVerified'] == true)
                Icon(Icons.verified_rounded, size: 18, color: scheme.primary),
              if (isMerchant || type == 'business' || profile['isBusinessAccount'] == true)
                const Icon(Icons.storefront_rounded, size: 18),
              if (profile['visibility'] == 'private')
                const Icon(Icons.lock_outline_rounded, size: 17),
            ],
          ),
          if ((profile['handle']?.toString() ?? '').isNotEmpty) Text('@${profile['handle']}'),
          if (bio.isNotEmpty) ...[const SizedBox(height: 5), Text(bio, maxLines: 3, overflow: TextOverflow.ellipsis)],
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(child: FilledButton.tonal(onPressed: _toggleFollow, child: Text(isPending ? 'Requested' : isFollowing ? 'Following' : 'Follow'))),
              const SizedBox(width: 8),
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: () => widget.onMessage({'id': id, 'type': type, 'name': name, 'avatarUrl': avatar}),
                  icon: const Icon(Icons.chat_bubble_outline_rounded),
                  label: const Text('Message'),
                ),
              ),
            ],
          ),
          if (error != null)
            Padding(padding: const EdgeInsets.only(top: 6), child: Text(error!, style: TextStyle(color: scheme.error))),
        ],
      ),
    );

    final tabBar = TabBar(
      controller: tabs,
      tabs: isMerchant || type == 'business'
          ? [_iconTab(Icons.storefront_outlined, 'Shop'), _iconTab(Icons.grid_on_rounded, 'Posts'), _iconTab(Icons.info_outline_rounded, 'About')]
          : [_iconTab(Icons.grid_on_rounded, 'Posts'), _iconTab(Icons.video_library_outlined, 'Media'), _iconTab(Icons.info_outline_rounded, 'About')],
    );

    return Scaffold(
      appBar: AppBar(title: Text(name)),
      body: loading
          ? ConnectingLoader(message: 'Loading profile…', onRetry: _load)
          : NestedScrollView(
              headerSliverBuilder: (context, innerBoxIsScrolled) => [
                SliverToBoxAdapter(child: header),
                SliverPersistentHeader(
                  pinned: true,
                  delegate: _PinnedTabBarDelegate(tabBar: tabBar, background: scheme.surface),
                ),
              ],
              body: TabBarView(
                controller: tabs,
                children: isMerchant || type == 'business'
                    ? [_shopTab(), _postsTab(), _aboutTab(name)]
                    : [_postsTab(), _postsTab(mediaOnly: true), _aboutTab(name)],
              ),
            ),
    );
  }
}

class _PinnedTabBarDelegate extends SliverPersistentHeaderDelegate {
  _PinnedTabBarDelegate({required this.tabBar, required this.background});
  final TabBar tabBar;
  final Color background;
  @override
  double get minExtent => tabBar.preferredSize.height;
  @override
  double get maxExtent => tabBar.preferredSize.height;
  @override
  Widget build(BuildContext context, double shrinkOffset, bool overlapsContent) {
    return Container(color: background, child: tabBar);
  }
  @override
  bool shouldRebuild(covariant _PinnedTabBarDelegate oldDelegate) => oldDelegate.tabBar != tabBar || oldDelegate.background != background;
}

class _PickedSocialMedia {
  const _PickedSocialMedia({
    required this.file,
    required this.contentType,
    required this.sizeBytes,
    required this.sourceContentType,
    this.preparedBytes,
  });
  final XFile file;
  final String contentType;
  final int sizeBytes;
  final String sourceContentType;
  final Uint8List? preparedBytes;
}

class _SocialComposer extends StatefulWidget {
  const _SocialComposer({
    required this.client,
    required this.actors,
    this.communityId,
  });
  final ApiClient client;
  final Map<String, dynamic> actors;
  final String? communityId;

  @override
  State<_SocialComposer> createState() => _SocialComposerState();
}

class _SocialComposerState extends State<_SocialComposer> {
  final body = TextEditingController();
  final picker = ImagePicker();
  final media = <_PickedSocialMedia>[];
  String identity = 'user';
  String visibility = 'public';
  bool busy = false;
  bool loadingTagProducts = false;
  bool recordingAudio = false;
  final AudioRecorder _audioRecorder = AudioRecorder();
  List<Map<String, dynamic>> tagProducts = [];
  String? productId;
  String? progress;
  int _tagProductsRequest = 0;

  @override
  void initState() {
    super.initState();
    unawaited(_loadTagProducts());
  }

  @override
  void dispose() {
    body.dispose();
    unawaited(_audioRecorder.dispose());
    super.dispose();
  }

  List<Map<String, dynamic>> get _identities => [
    {'id': 'user', 'name': 'Post as yourself', 'type': 'user'},
    ...asList(widget.actors['merchants']).map(
      (row) => {
        'id': 'merchant:${row['id']}',
        'name': row['name'],
        'type': 'merchant',
      },
    ),
    ...asList(widget.actors['businesses']).map(
      (row) => {
        'id': 'business:${row['id']}',
        'name': row['name'],
        'type': 'business',
      },
    ),
  ];

  Future<void> _loadTagProducts() async {
    final request = ++_tagProductsRequest;
    if (mounted) setState(() => loadingTagProducts = true);
    try {
      final selected = _identities.firstWhere(
        (row) => row['id'] == identity,
        orElse: () => _identities.first,
      );
      List<Map<String, dynamic>> products;
      if (selected['type'] == 'merchant') {
        final merchantId = identity.substring('merchant:'.length);
        final result = asMap(
          await widget.client.get(
            '/v1/merchants/$merchantId/products?limit=30',
          ),
        );
        products = asList(result['items']);
      } else if (selected['type'] == 'user') {
        final result = asMap(await widget.client.get('/v1/discovery/home'));
        products = [
          ...asList(result['recentlyOrderedProducts']),
          ...asList(result['popularProducts']),
        ];
      } else {
        products = [];
      }
      final seen = <String>{};
      products = products.where((product) {
        final id = product['id']?.toString();
        return id != null && seen.add(id);
      }).toList();
      if (mounted && request == _tagProductsRequest) {
        setState(() {
          tagProducts = products;
          if (!products.any(
            (product) => product['id']?.toString() == productId,
          )) {
            productId = null;
          }
        });
      }
    } catch (_) {
      if (mounted && request == _tagProductsRequest) {
        setState(() => tagProducts = []);
      }
    } finally {
      if (mounted && request == _tagProductsRequest) {
        setState(() => loadingTagProducts = false);
      }
    }
  }

  void _changeIdentity(String? value) {
    setState(() {
      identity = value ?? 'user';
      productId = null;
      tagProducts = [];
    });
    unawaited(_loadTagProducts());
  }

  Future<void> _addImage(ImageSource source) async {
    if (media.length >= 5) return;
    final file = await picker.pickImage(
      source: source,
      imageQuality: 85,
      maxWidth: 1920,
      maxHeight: 1920,
    );
    if (file != null) await _addFile(file, 'image/jpeg');
  }

  Future<void> _addVideo() async {
    if (media.any((entry) => entry.contentType.startsWith('video/'))) return;
    final file = await picker.pickVideo(
      source: ImageSource.gallery,
      maxDuration: const Duration(minutes: 2),
    );
    if (file != null) await _addFile(file, 'video/mp4');
  }

  Future<void> _toggleAudio() async {
    if (recordingAudio) {
      final path = await _audioRecorder.stop();
      if (mounted) setState(() => recordingAudio = false);
      if (path == null) return;
      await _addFile(
        XFile(path, name: 'voice-post.m4a', mimeType: 'audio/mp4'),
        'audio/mp4',
      );
      return;
    }
    if (media.any((entry) => entry.contentType.startsWith('audio/'))) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Only one audio attachment can be added.')),
      );
      return;
    }
    final allowed = await _audioRecorder.hasPermission();
    if (!allowed) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Microphone permission is needed to record audio.'),
          ),
        );
      }
      return;
    }
    final dir = await Directory.systemTemp.createTemp('social-audio-');
    final path =
        '${dir.path}${Platform.pathSeparator}voice-post-${DateTime.now().millisecondsSinceEpoch}.m4a';
    await _audioRecorder.start(
      const RecordConfig(
        encoder: AudioEncoder.aacLc,
        bitRate: 96000,
        sampleRate: 44100,
      ),
      path: path,
    );
    if (mounted) setState(() => recordingAudio = true);
  }

  Future<void> _cropImage(int index) async {
    final item = media[index];
    if (item.contentType.startsWith('video/')) return;
    final ratio = await showModalBottomSheet<double>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const ListTile(title: Text('Crop image')),
            ListTile(
              leading: const Icon(Icons.crop_original_rounded),
              title: const Text('Original shape'),
              onTap: () => Navigator.pop(context, 0),
            ),
            ListTile(
              leading: const Icon(Icons.crop_square_rounded),
              title: const Text('Square'),
              onTap: () => Navigator.pop(context, 1),
            ),
            ListTile(
              leading: const Icon(Icons.crop_portrait_rounded),
              title: const Text('Portrait 4:5'),
              onTap: () => Navigator.pop(context, 0.8),
            ),
            ListTile(
              leading: const Icon(Icons.crop_16_9_rounded),
              title: const Text('Landscape 16:9'),
              onTap: () => Navigator.pop(context, 16 / 9),
            ),
          ],
        ),
      ),
    );
    if (ratio == null || !mounted) return;
    if (ratio == 0) {
      final length = await item.file.length();
      setState(() {
        media[index] = _PickedSocialMedia(
          file: item.file,
          contentType: item.sourceContentType,
          sizeBytes: length,
          sourceContentType: item.sourceContentType,
        );
      });
      return;
    }
    try {
      final sourceBytes = await item.file.readAsBytes();
      final source = img.decodeImage(sourceBytes);
      if (source == null) throw const FormatException('Could not read image.');
      final sourceRatio = source.width / source.height;
      final cropWidth = sourceRatio > ratio
          ? (source.height * ratio).round()
          : source.width;
      final cropHeight = sourceRatio > ratio
          ? source.height
          : (source.width / ratio).round();
      final cropped = img.copyCrop(
        source,
        x: (source.width - cropWidth) ~/ 2,
        y: (source.height - cropHeight) ~/ 2,
        width: cropWidth,
        height: cropHeight,
      );
      final bytes = Uint8List.fromList(img.encodeJpg(cropped, quality: 88));
      if (bytes.length > 8 * 1024 * 1024) {
        throw const FormatException('Cropped image must be 8 MB or smaller.');
      }
      setState(() {
        media[index] = _PickedSocialMedia(
          file: item.file,
          contentType: 'image/jpeg',
          sizeBytes: bytes.length,
          sourceContentType: item.sourceContentType,
          preparedBytes: bytes,
        );
      });
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Could not crop this image: $cause')),
        );
      }
    }
  }

  Future<void> _addFile(XFile file, String fallbackType) async {
    final lower = file.name.toLowerCase();
    final type = (file.mimeType?.toLowerCase() ?? fallbackType).trim();
    final isVideo = type.startsWith('video/');
    final isAudio = type.startsWith('audio/') ||
        lower.endsWith('.m4a') ||
        lower.endsWith('.mp3') ||
        lower.endsWith('.wav') ||
        lower.endsWith('.ogg');
    final resolvedType = isAudio && !type.startsWith('audio/')
        ? (lower.endsWith('.mp3')
            ? 'audio/mpeg'
            : lower.endsWith('.wav')
                ? 'audio/wav'
                : lower.endsWith('.ogg')
                    ? 'audio/ogg'
                    : 'audio/mp4')
        : type;
    final maximum = isVideo
        ? 25 * 1024 * 1024
        : isAudio
            ? 10 * 1024 * 1024
            : 8 * 1024 * 1024;
    final length = await file.length();
    if (length < 1 || length > maximum) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              isVideo
                  ? 'Video must be 25 MB or smaller.'
                  : isAudio
                      ? 'Audio must be 10 MB or smaller.'
                      : 'Image must be 8 MB or smaller.',
            ),
          ),
        );
      }
      return;
    }
    if (!{
      'image/jpeg',
      'image/png',
      'image/webp',
      'video/mp4',
      'video/webm',
      'audio/mpeg',
      'audio/mp4',
      'audio/ogg',
      'audio/wav',
      'audio/webm',
    }.contains(resolvedType)) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Choose a JPEG, PNG, WebP, MP4, WebM, or audio file.',
            ),
          ),
        );
      }
      return;
    }
    if (mounted) {
      setState(
        () => media.add(
          _PickedSocialMedia(
            file: file,
            contentType: resolvedType,
            sizeBytes: length,
            sourceContentType: resolvedType,
          ),
        ),
      );
    }
  }

  Future<String> _upload(_PickedSocialMedia item, int index) async {
    final bytes = item.preparedBytes ?? await item.file.readAsBytes();
    final fileName = item.preparedBytes == null
        ? item.file.name
        : '${item.file.name.replaceFirst(RegExp(r'\.[^.]+$'), '')}.jpg';
    final started = asMap(
      await widget.client.post('/v1/social/media/uploads', {
        'fileName': fileName,
        'contentType': item.contentType,
        'sizeBytes': bytes.length,
        'checksumSha256': sha256.convert(bytes).toString(),
      }),
    );
    final uploadId = started['uploadId']?.toString() ?? '';
    try {
      const chunkSize = 512 * 1024;
      final total = (bytes.length / chunkSize).ceil();
      for (var chunkIndex = 0; chunkIndex < total; chunkIndex++) {
        final start = chunkIndex * chunkSize;
        final end = min(start + chunkSize, bytes.length);
        final chunk = bytes.sublist(start, end);
        if (mounted) {
          setState(
            () => progress =
                'Uploading media ${index + 1}/${media.length} · ${chunkIndex + 1}/$total',
          );
        }
        await widget.client.put(
          '/v1/social/media/uploads/$uploadId/chunks/$chunkIndex',
          {
            'dataBase64': base64Encode(chunk),
            'checksumSha256': sha256.convert(chunk).toString(),
          },
        );
      }
      await widget.client.post('/v1/social/media/uploads/$uploadId/complete');
      return uploadId;
    } catch (_) {
      try {
        await widget.client.delete('/v1/social/media/uploads/$uploadId');
      } catch (_) {}
      rethrow;
    }
  }

  Future<void> _publish() async {
    final text = body.text.trim();
    if (text.isEmpty && media.isEmpty && productId == null) return;
    if (text.length > 2000) return;
    setState(() {
      busy = true;
      progress = media.isEmpty ? 'Publishing…' : 'Preparing media…';
    });
    try {
      final uploadIds = <String>[];
      for (var index = 0; index < media.length; index++) {
        uploadIds.add(await _upload(media[index], index));
      }
      final selected = _identities.firstWhere(
        (row) => row['id'] == identity,
        orElse: () => _identities.first,
      );
      final route = selected['type'] == 'merchant'
          ? '/v1/social/merchants/${identity.substring('merchant:'.length)}/posts'
          : selected['type'] == 'business'
          ? '/v1/social/businesses/${identity.substring('business:'.length)}/posts'
          : '/v1/social/posts';
      await widget.client.post(route, {
        'body': text,
        'visibility': visibility,
        if (productId != null) 'productId': productId,
        if (uploadIds.isNotEmpty) 'mediaUploadIds': uploadIds,
        if (widget.communityId != null) 'communityId': widget.communityId,
      });
      if (mounted) Navigator.pop(context, true);
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    } finally {
      if (mounted) {
        setState(() {
          busy = false;
          progress = null;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.fromLTRB(
      18,
      12,
      18,
      MediaQuery.viewInsetsOf(context).bottom + 20,
    ),
    child: SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Share an update',
            style: Theme.of(context).textTheme.titleLarge
                ?.copyWith(fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            initialValue: identity,
            decoration: const InputDecoration(labelText: 'Publish as'),
            items: _identities
                .map(
                  (row) => DropdownMenuItem(
                    value: row['id'] as String,
                    child: Text(row['name']?.toString() ?? 'Account'),
                  ),
                )
                .toList(),
            onChanged: busy ? null : _changeIdentity,
          ),
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            children: [
              OutlinedButton.icon(
                onPressed: busy || media.length >= 5
                    ? null
                    : () => _addImage(ImageSource.camera),
                icon: const Icon(Icons.camera_alt_outlined),
                label: const Text('Take photo'),
              ),
              OutlinedButton.icon(
                onPressed: busy || media.length >= 5
                    ? null
                    : () => _addImage(ImageSource.gallery),
                icon: const Icon(Icons.add_photo_alternate_outlined),
                label: const Text('Choose from gallery'),
              ),
              OutlinedButton.icon(
                onPressed:
                    busy ||
                        media.length >= 5 ||
                        media.any(
                          (entry) => entry.contentType.startsWith('video/'),
                        )
                    ? null
                    : _addVideo,
                icon: const Icon(Icons.video_library_outlined),
                label: const Text('Video'),
              ),
              OutlinedButton.icon(
                onPressed:
                    busy ||
                        media.length >= 5 ||
                        media.any(
                          (entry) => entry.contentType.startsWith('audio/'),
                        )
                    ? null
                    : _toggleAudio,
                icon: Icon(
                  recordingAudio ? Icons.stop_circle_outlined : Icons.mic_none_rounded,
                ),
                label: Text(recordingAudio ? 'Stop' : 'Audio'),
              ),
            ],
          ),
          const SizedBox(height: 12),
          TextField(
            controller: body,
            maxLength: 2000,
            maxLines: 5,
            minLines: 3,
            decoration: const InputDecoration(
              hintText: 'Write a post…',
              border: OutlineInputBorder(),
            ),
          ),
          DropdownButtonFormField<String>(
            initialValue: visibility,
            decoration: const InputDecoration(
              labelText: 'Who can see this post',
            ),
            items: const [
              DropdownMenuItem(value: 'public', child: Text('Public')),
              DropdownMenuItem(
                value: 'followers',
                child: Text('Followers only'),
              ),
              DropdownMenuItem(value: 'private', child: Text('Only me')),
            ],
            onChanged: busy
                ? null
                : (value) => setState(() => visibility = value ?? 'public'),
          ),
          if (loadingTagProducts)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 8),
              child: LinearProgressIndicator(),
            )
          else if (tagProducts.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 10),
              child: DropdownButtonFormField<String?>(
                initialValue: productId,
                decoration: const InputDecoration(
                  labelText: 'Tag a product (optional)',
                  prefixIcon: Icon(Icons.shopping_bag_outlined),
                ),
                items: [
                  const DropdownMenuItem<String?>(
                    value: null,
                    child: Text('No product tag'),
                  ),
                  ...tagProducts.map(
                    (product) => DropdownMenuItem<String?>(
                      value: product['id']?.toString(),
                      child: Text(
                        product['displayName']?.toString() ?? 'Product',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  ),
                ],
                onChanged: busy
                    ? null
                    : (value) => setState(() => productId = value),
              ),
            )
          else
            const Padding(
              padding: EdgeInsets.only(top: 8),
              child: Text('No products are available to tag right now.'),
            ),
          if (media.isNotEmpty) ...[
            const SizedBox(height: 10),
            SizedBox(
              height: 92,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: media.length,
                separatorBuilder: (_, _) => const SizedBox(width: 8),
                itemBuilder: (context, index) {
                  final item = media[index];
                  final isVideo = item.contentType.startsWith('video/');
                  final isAudio = item.contentType.startsWith('audio/');
                  return Stack(
                    children: [
                      ClipRRect(
                        borderRadius: BorderRadius.circular(12),
                        child: Container(
                          width: 92,
                          height: 92,
                          color: const Color(0xFFEDEAE1),
                          child: isVideo
                              ? const Icon(
                                  Icons.videocam_rounded,
                                  color: Color(0xFF68716B),
                                )
                              : isAudio
                                  ? const Column(
                                      mainAxisAlignment:
                                          MainAxisAlignment.center,
                                      children: [
                                        Icon(
                                          Icons.graphic_eq_rounded,
                                          color: Color(0xFFE8613D),
                                        ),
                                        SizedBox(height: 4),
                                        Text(
                                          'Audio',
                                          style: TextStyle(fontSize: 11),
                                        ),
                                      ],
                                    )
                                  : (item.preparedBytes != null
                                      ? Image.memory(
                                          item.preparedBytes!,
                                          fit: BoxFit.cover,
                                        )
                                      : FutureBuilder<Uint8List>(
                                          future: item.file.readAsBytes(),
                                          builder: (context, snapshot) =>
                                              snapshot.hasData
                                                  ? Image.memory(
                                                      snapshot.data!,
                                                      fit: BoxFit.cover,
                                                    )
                                                  : const Icon(
                                                      Icons.image_outlined,
                                                      color: Color(0xFF68716B),
                                                    ),
                                        )),
                        ),
                      ),
                      Positioned(
                        right: 2,
                        top: 2,
                        child: InkWell(
                          onTap: busy ? null : () => setState(() => media.removeAt(index)),
                          child: const CircleAvatar(
                            radius: 12,
                            backgroundColor: Color(0xCC20261F),
                            child: Icon(Icons.close, size: 14, color: Colors.white),
                          ),
                        ),
                      ),
                      if (!isVideo)
                        Positioned(
                          left: 4,
                          bottom: 4,
                          child: InkWell(
                            onTap: busy ? null : () => _cropImage(index),
                            child: Container(
                              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                              decoration: BoxDecoration(color: const Color(0xCC20261F), borderRadius: BorderRadius.circular(8)),
                              child: Text(
                                item.preparedBytes == null ? 'Crop' : 'Edit',
                                style: const TextStyle(color: Colors.white, fontSize: 10, fontWeight: FontWeight.w700),
                              ),
                            ),
                          ),
                        ),
                    ],
                  );
                },
              ),
            ),
          ],
          if (progress != null)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(progress!, style: const TextStyle(color: Color(0xFF68716B))),
                  const SizedBox(height: 6),
                  const LinearProgressIndicator(minHeight: 4),
                ],
              ),
            ),
          const SizedBox(height: 8),
          SizedBox(
            width: double.infinity,
            child: FilledButton.icon(
              onPressed: busy ? null : _publish,
              icon: const Icon(Icons.send_rounded),
              label: Text(busy ? 'Publishing…' : 'Publish'),
            ),
          ),
        ],
      ),
    ),
  );
}

class SocialComposerPage extends StatefulWidget {
  const SocialComposerPage({super.key, required this.client, this.communityId});
  final ApiClient client;
  final String? communityId;

  @override
  State<SocialComposerPage> createState() => _SocialComposerPageState();
}

class _SocialComposerPageState extends State<SocialComposerPage> {
  Map<String, dynamic> actors = {};
  String? error;
  bool loading = true;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    try {
      final result = asMap(await widget.client.get('/v1/social/actors/me'));
      if (mounted) setState(() => actors = result);
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Create a post')),
    body: loading
        ? ConnectingLoader(message: 'Preparing post…', onRetry: _load)
        : error != null
        ? Center(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Text(error!),
            ),
          )
        : SafeArea(
            child: _SocialComposer(
              client: widget.client,
              actors: actors,
              communityId: widget.communityId,
            ),
          ),
  );
}

class MySocialProfileScreen extends StatefulWidget {
  const MySocialProfileScreen({
    super.key,
    required this.client,
    this.onSettings,
    this.onCompose,
  });
  final ApiClient client;
  final VoidCallback? onSettings;
  final Future<void> Function()? onCompose;

  @override
  State<MySocialProfileScreen> createState() => _MySocialProfileScreenState();
}

class _MySocialProfileScreenState extends State<MySocialProfileScreen>
    with SingleTickerProviderStateMixin {
  late final TabController tabs = TabController(length: 4, vsync: this)
    ..addListener(_onTabChanged);
  late final _SocialFollowStore _followStore;
  Map<String, dynamic> profile = {};
  List<Map<String, dynamic>> posts = [];
  List<Map<String, dynamic>> savedPosts = [];
  bool loading = true;
  bool loadingSaved = false;
  bool savedLoaded = false;
  bool bioExpanded = false;
  String? error;

  String get _userId =>
      (widget.client.session?.user['id'] ??
              widget.client.session?.user['userId'])
          ?.toString() ??
      '';

  @override
  void initState() {
    super.initState();
    _followStore = _SocialFollowStore.forClient(widget.client);
    _followStore.addListener(_onFollowStoreChanged);
    unawaited(_load());
  }

  void _onFollowStoreChanged() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    _followStore.removeListener(_onFollowStoreChanged);
    tabs.removeListener(_onTabChanged);
    tabs.dispose();
    super.dispose();
  }

  void _onTabChanged() {
    if (tabs.index == 2 && !loadingSaved && !savedLoaded) {
      unawaited(_loadSaved());
    }
  }

  Future<void> _load() async {
    if (mounted) {
      setState(() {
        loading = true;
        error = null;
      });
    }
    try {
      final result = asMap(await widget.client.get('/v1/social/profile/me'));
      if (!mounted) return;
      _followStore.seed(result, type: 'user', id: _userId);
      setState(() {
        profile = _followStore.read(result, type: 'user', id: _userId);
        posts = asList(result['posts']);
      });
      if (tabs.index == 2) await _loadSaved();
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> _loadSaved() async {
    setState(() => loadingSaved = true);
    try {
      final result = asMap(
        await widget.client.get('/v1/social/bookmarks?limit=50'),
      );
      if (mounted) {
        setState(() {
          savedPosts = asList(result['items']);
          savedLoaded = true;
        });
      }
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    } finally {
      if (mounted) setState(() => loadingSaved = false);
    }
  }

  Future<void> _editProfile() async {
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (_) =>
          _SocialProfileEditor(client: widget.client, profile: profile),
    );
    if (saved == true) await _load();
  }

  Future<void> _openPost(
    List<Map<String, dynamic>> visiblePosts,
    int index,
  ) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => _SocialPostViewerScreen(
          client: widget.client,
          posts: visiblePosts,
          initialIndex: index,
          onChanged: _load,
          onMessage: _startMessage,
        ),
      ),
    );
    await _load();
  }

  Future<void> _startMessage(Map<String, dynamic> account) async {
    final id = account['id']?.toString() ?? '';
    final type = account['type']?.toString() ?? 'user';
    if (id.isEmpty) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('This profile is not available right now.')),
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
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    }
  }

  List<Map<String, dynamic>> _postsFor(int index) {
    if (index == 1) {
      return posts
          .where((post) => asList(asMap(post)['media']).isNotEmpty)
          .toList();
    }
    if (index == 2) return savedPosts;
    if (index == 3) {
      return posts
          .where((post) => asMap(post)['visibility'] == 'private')
          .toList();
    }
    return posts;
  }

  Widget _grid(int index) {
    final isLoading = index == 2 ? loadingSaved : loading;
    final items = _postsFor(index);
    if (isLoading) {
      return GridView.builder(
        itemCount: 9,
        padding: const EdgeInsets.all(2),
        gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
          crossAxisCount: 3,
          crossAxisSpacing: 2,
          mainAxisSpacing: 2,
        ),
        itemBuilder: (_, _) => const SkeletonBox(
          width: double.infinity,
          height: double.infinity,
          borderRadius: 2,
        ),
      );
    }
    if (error != null && index != 2) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: [
          const SizedBox(height: 48),
          Icon(
            Icons.cloud_off_outlined,
            size: 42,
            color: Theme.of(context).colorScheme.error,
          ),
          const SizedBox(height: 10),
          Text(error!, textAlign: TextAlign.center),
          Center(
            child: OutlinedButton.icon(
              onPressed: _load,
              icon: const Icon(Icons.refresh_rounded),
              label: const Text('Try again'),
            ),
          ),
        ],
      );
    }
    if (items.isEmpty) {
      final emptyText = switch (index) {
        1 => 'Your photos and videos will appear here.',
        2 => 'Posts you save will appear here.',
        3 => 'Posts you make private will appear here.',
        _ => 'Your posts will appear here.',
      };
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: [
          const SizedBox(height: 70),
          Icon(
            index == 2 ? Icons.bookmark_border_rounded : Icons.grid_on_rounded,
            size: 42,
            color: const Color(0xFF778178),
          ),
          const SizedBox(height: 12),
          Center(child: Text(emptyText)),
        ],
      );
    }
    return GridView.builder(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.all(2),
      gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
        crossAxisCount: 3,
        crossAxisSpacing: 2,
        mainAxisSpacing: 2,
      ),
      itemCount: items.length,
      itemBuilder: (context, itemIndex) {
        final post = asMap(items[itemIndex]);
        final media = asList(post['media']).map(asMap).toList();
        final firstMedia = media.isEmpty ? <String, dynamic>{} : media.first;
        final firstType = firstMedia['contentType']?.toString() ?? '';
        final isVideo = firstType.startsWith('video/');
        final isAudio = firstType.startsWith('audio/');
        return GestureDetector(
          onTap: () => _openPost(items, itemIndex),
          child: Stack(
            fit: StackFit.expand,
            children: [
              if (media.isEmpty)
                Container(
                  color: const Color(0xFFF1F0E9),
                  padding: const EdgeInsets.all(10),
                  child: Align(
                    alignment: Alignment.topLeft,
                    child: Text(
                      post['body']?.toString() ?? '',
                      maxLines: 5,
                      overflow: TextOverflow.ellipsis,
                      style: const TextStyle(
                        fontSize: 12,
                        height: 1.25,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                )
              else if (isVideo)
                Hero(
                  tag: 'social-post-${post['id']}',
                  child: _SocialGridVideoThumb(
                    client: widget.client,
                    path: firstMedia['url']?.toString() ?? '',
                    thumbnailUrl: firstMedia['thumbnailUrl']?.toString(),
                  ),
                )
              else if (isAudio)
                Container(
                  color: const Color(0xFFF1F0E9),
                  child: const Center(
                    child: Icon(
                      Icons.graphic_eq_rounded,
                      color: Color(0xFFE8613D),
                      size: 34,
                    ),
                  ),
                )
              else
                Hero(
                  tag: 'social-post-${post['id']}',
                  child: _SocialImage(
                    client: widget.client,
                    path: firstMedia['url']?.toString() ?? '',
                    height: 220,
                  ),
                ),
              if (media.length > 1)
                const Positioned(
                  right: 6,
                  top: 6,
                  child: Icon(
                    Icons.layers_rounded,
                    color: Colors.white,
                    size: 17,
                  ),
                ),
              if (isVideo)
                const Positioned(
                  right: 6,
                  top: 6,
                  child: Icon(
                    Icons.play_circle_outline_rounded,
                    color: Colors.white,
                    size: 19,
                  ),
                ),
              if (post['visibility'] == 'private')
                const Positioned(
                  left: 6,
                  top: 6,
                  child: Icon(
                    Icons.lock_rounded,
                    color: Colors.white,
                    size: 16,
                  ),
                ),
              Positioned(
                left: 0,
                right: 0,
                bottom: 0,
                child: Container(
                  padding: const EdgeInsets.fromLTRB(6, 16, 6, 5),
                  decoration: const BoxDecoration(
                    gradient: LinearGradient(
                      begin: Alignment.topCenter,
                      end: Alignment.bottomCenter,
                      colors: [Colors.transparent, Color(0xB8000000)],
                    ),
                  ),
                  child: Row(
                    children: [
                      const Icon(
                        Icons.favorite_rounded,
                        color: Colors.white,
                        size: 13,
                      ),
                      const SizedBox(width: 3),
                      Text(
                        '${post['likeCount'] ?? 0}',
                        style: const TextStyle(
                          color: Colors.white,
                          fontSize: 11,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      const SizedBox(width: 9),
                      const Icon(
                        Icons.mode_comment_rounded,
                        color: Colors.white,
                        size: 12,
                      ),
                      const SizedBox(width: 3),
                      Text(
                        '${post['commentCount'] ?? 0}',
                        style: const TextStyle(
                          color: Colors.white,
                          fontSize: 11,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _avatar(String name, {double radius = 38}) {
    return _SocialAvatar(
      client: widget.client,
      url: profile['avatarUrl']?.toString(),
      name: name,
      radius: radius,
    );
  }

  Tab _profileIconTab(IconData icon, String label) => Tab(
    child: Tooltip(
      message: label,
      child: Semantics(
        label: label,
        button: true,
        child: SizedBox(
          width: 48,
          height: 48,
          child: Center(child: Icon(icon)),
        ),
      ),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final currentProfile = _followStore.read(
      profile,
      type: 'user',
      id: _userId,
    );
    final name =
        currentProfile['displayName']?.toString().trim().isNotEmpty == true
        ? currentProfile['displayName'].toString()
        : 'Member';
    final bio = (currentProfile['bio']?.toString() ?? '').trim();
    final followers = (currentProfile['followerCount'] as num?)?.toInt() ?? 0;
    final following = (currentProfile['followingCount'] as num?)?.toInt() ?? 0;
    final canvas = Theme.of(context).brightness == Brightness.dark
        ? Theme.of(context).colorScheme.surface
        : Colors.white;
    return Scaffold(
      backgroundColor: canvas,
      appBar: AppBar(
        title: null,
        backgroundColor: canvas,
        surfaceTintColor: Colors.transparent,
        leading: const BackButton(),
        actions: [
          if (widget.onCompose != null)
            IconButton(
              tooltip: 'Create a post',
              onPressed: () async {
                await widget.onCompose?.call();
                await _load();
              },
              icon: const Icon(Icons.add_rounded),
            ),
          IconButton(
            tooltip: 'Profile settings',
            onPressed: widget.onSettings,
            icon: const Icon(Icons.settings_outlined),
          ),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(18, 12, 18, 10),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.center,
                  children: [
                    GestureDetector(
                      onTap: _editProfile,
                      child: Stack(
                        clipBehavior: Clip.none,
                        children: [
                          _avatar(name, radius: 48),
                          Positioned(
                            right: -1,
                            bottom: -1,
                            child: Material(
                              color: Theme.of(context)
                                  .colorScheme
                                  .surfaceContainerHighest
                                  .withValues(alpha: .78),
                              shape: const CircleBorder(),
                              child: InkWell(
                                customBorder: const CircleBorder(),
                                onTap: _editProfile,
                                child: const SizedBox(
                                  width: 36,
                                  height: 36,
                                  child: Icon(Icons.edit_rounded, size: 18),
                                ),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: Row(
                        children: [
                          Expanded(
                            child: _profileStat(
                              (profile['postCount'] as num?)?.toInt() ??
                                  posts.length,
                              'Posts',
                              () => tabs.animateTo(0),
                            ),
                          ),
                          Expanded(
                            child: _profileStat(
                              followers,
                              'Followers',
                              () => _openConnections('followers'),
                            ),
                          ),
                          Expanded(
                            child: _profileStat(
                              following,
                              'Following',
                              () => _openConnections('following'),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 14),
                Wrap(
                  crossAxisAlignment: WrapCrossAlignment.center,
                  spacing: 6,
                  children: [
                    Text(
                      name,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: Theme.of(context).textTheme.titleLarge
                          ?.copyWith(fontWeight: FontWeight.w900),
                    ),
                    if (profile['isVerified'] == true ||
                        profile['verified'] == true)
                      Icon(
                        Icons.verified_rounded,
                        size: 19,
                        color: Theme.of(context).colorScheme.primary,
                      ),
                    if (profile['isBusinessAccount'] == true)
                      const Icon(Icons.storefront_rounded, size: 18),
                  ],
                ),
                if ((profile['handle']?.toString() ?? '').isNotEmpty)
                  Text(
                    '@${profile['handle']}',
                    style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                      color: Theme.of(context).colorScheme.onSurfaceVariant,
                    ),
                  ),
                if (bio.isNotEmpty) ...[
                  const SizedBox(height: 8),
                  Text(
                    bio,
                    maxLines: bioExpanded ? null : 3,
                    overflow: bioExpanded
                        ? TextOverflow.visible
                        : TextOverflow.ellipsis,
                  ),
                  if (bio.length > 140)
                    Align(
                      alignment: Alignment.centerLeft,
                      child: TextButton(
                        onPressed: () =>
                            setState(() => bioExpanded = !bioExpanded),
                        style: TextButton.styleFrom(
                          minimumSize: const Size(48, 48),
                          padding: EdgeInsets.zero,
                        ),
                        child: Text(bioExpanded ? 'less' : 'more'),
                      ),
                    ),
                ],
              ],
            ),
          ),
          Divider(
            height: 1,
            color: Theme.of(context).colorScheme.outlineVariant,
          ),
          TabBar(
            controller: tabs,
            isScrollable: false,
            labelColor: Theme.of(context).colorScheme.primary,
            indicatorSize: TabBarIndicatorSize.label,
            dividerColor: Colors.transparent,
            tabs: [
              _profileIconTab(Icons.grid_on_rounded, 'Posts'),
              _profileIconTab(Icons.play_circle_outline_rounded, 'Media'),
              _profileIconTab(Icons.bookmark_border_rounded, 'Saved'),
              _profileIconTab(Icons.lock_outline_rounded, 'Private'),
            ],
          ),
          Expanded(
            child: TabBarView(
              controller: tabs,
              children: List.generate(
                4,
                (index) => RefreshIndicator(
                  onRefresh: index == 2 ? _loadSaved : _load,
                  child: _grid(index),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _profileStat(int count, String label, VoidCallback onTap) => Semantics(
    button: true,
    label: '$count $label',
    child: InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(12),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 3, vertical: 8),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              '$count',
              style: Theme.of(context).textTheme.titleMedium
                  ?.copyWith(fontWeight: FontWeight.w900),
            ),
            Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.labelSmall,
            ),
          ],
        ),
      ),
    ),
  );

  Future<void> _openConnections(String kind) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => _SocialConnectionListScreen(
          client: widget.client,
          accountId: _userId,
          accountType: 'user',
          kind: kind,
        ),
      ),
    );
  }
}

class _SocialConnectionListScreen extends StatefulWidget {
  const _SocialConnectionListScreen({
    required this.client,
    required this.accountId,
    required this.accountType,
    required this.kind,
  });

  final ApiClient client;
  final String accountId;
  final String accountType;
  final String kind;

  @override
  State<_SocialConnectionListScreen> createState() =>
      _SocialConnectionListScreenState();
}

class _SocialConnectionListScreenState
    extends State<_SocialConnectionListScreen> {
  late final _SocialFollowStore _followStore;
  final ScrollController _scrollController = ScrollController();
  List<Map<String, dynamic>> accounts = [];
  String? nextCursor;
  String? error;
  bool loading = true;
  bool loadingMore = false;

  String get _path => switch (widget.accountType) {
    'merchant' => '/v1/social/merchants/${widget.accountId}/${widget.kind}',
    'business' => '/v1/social/businesses/${widget.accountId}/${widget.kind}',
    _ => '/v1/social/profiles/${widget.accountId}/${widget.kind}',
  };

  @override
  void initState() {
    super.initState();
    _followStore = _SocialFollowStore.forClient(widget.client);
    _followStore.addListener(_onFollowStoreChanged);
    _scrollController.addListener(_checkPagination);
    unawaited(_load());
  }

  void _onFollowStoreChanged() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    _followStore.removeListener(_onFollowStoreChanged);
    _scrollController.removeListener(_checkPagination);
    _scrollController.dispose();
    super.dispose();
  }

  void _checkPagination() {
    if (_scrollController.position.extentAfter < 240 &&
        nextCursor != null &&
        !loadingMore) {
      unawaited(_load(append: true));
    }
  }

  Future<void> _load({bool append = false}) async {
    if (append) {
      setState(() => loadingMore = true);
    } else {
      setState(() {
        loading = true;
        error = null;
        nextCursor = null;
      });
    }
    try {
      final query = <String, String>{'limit': '30'};
      if (append && nextCursor != null) query['cursor'] = nextCursor!;
      final suffix = Uri(queryParameters: query).query;
      final result = asMap(await widget.client.get('$_path?$suffix'));
      if (!mounted) return;
      setState(() {
        final items = asList(result['items']);
        for (final item in items) {
          final account = asMap(item);
          _followStore.seed(
            account,
            type: account['type']?.toString() ?? 'user',
            id: account['id']?.toString() ?? '',
          );
        }
        accounts = append ? [...accounts, ...items] : items;
        nextCursor = result['nextCursor']?.toString();
      });
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) {
        setState(() {
          loading = false;
          loadingMore = false;
        });
      }
    }
  }

  Future<void> _toggleFollow(int index) async {
    try {
      await _followStore.toggle(asMap(accounts[index]));
    } catch (cause) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(cause.toString())));
    }
  }

  Future<void> _openProfile(Map<String, dynamic> account) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => _SocialProfileScreen(
          client: widget.client,
          account: {
            'id': account['id'] ?? account['userId'],
            'type': account['type'] ?? 'user',
            'name': account['displayName'] ?? account['name'],
            'avatarUrl': account['avatarUrl'],
          },
          onMessage: _startMessage,
        ),
      ),
    );
  }

  Future<void> _startMessage(Map<String, dynamic> account) async {
    final id = account['id']?.toString() ?? '';
    final type = account['type']?.toString() ?? 'user';
    if (id.isEmpty) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(content: Text('This profile is not available right now.')),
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
              'counterpartName': account['displayName'] ?? account['name'],
              'createdByMe': true,
            },
          ),
        ),
      );
      await _load();
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final title = widget.kind == 'followers' ? 'Followers' : 'Following';
    return Scaffold(
      appBar: AppBar(title: Text(title)),
      body: loading && accounts.isEmpty
          ? ConnectingLoader(message: 'Loading accounts…', onRetry: _load)
          : error != null && accounts.isEmpty
          ? Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(error!, textAlign: TextAlign.center),
                  const SizedBox(height: 10),
                  OutlinedButton.icon(
                    onPressed: () => _load(),
                    icon: const Icon(Icons.refresh_rounded),
                    label: const Text('Try again'),
                  ),
                ],
              ),
            )
          : accounts.isEmpty
          ? Center(child: Text('No ${title.toLowerCase()} yet.'))
          : RefreshIndicator(
              onRefresh: () => _load(),
              child: ListView.builder(
                controller: _scrollController,
                itemCount: accounts.length + (loadingMore ? 1 : 0),
                itemBuilder: (context, index) {
                  if (index >= accounts.length) {
                    return const Padding(
                      padding: EdgeInsets.all(20),
                      child: Center(child: CircularProgressIndicator()),
                    );
                  }
                  final account = _followStore.read(asMap(accounts[index]));
                  final name =
                      account['displayName']?.toString() ??
                      account['name']?.toString() ??
                      'Account';
                  final type = account['type']?.toString() ?? 'user';
                  final following = account['isFollowing'] == true;
                  final requested = account['followStatus'] == 'pending';
                  return ListTile(
                    minVerticalPadding: 8,
                    leading: _SocialAvatar(
                      client: widget.client,
                      url: account['avatarUrl']?.toString(),
                      name: name,
                      radius: 22,
                    ),
                    title: Text(
                      name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    subtitle: Text(
                      type == 'merchant'
                          ? 'Merchant'
                          : type == 'business'
                          ? 'Business'
                          : 'Customer',
                    ),
                    onTap: () => _openProfile(account),
                    trailing: FilledButton.tonal(
                      onPressed: () => _toggleFollow(index),
                      child: Text(
                        requested
                            ? 'Requested'
                            : following
                            ? 'Following'
                            : 'Follow',
                      ),
                    ),
                  );
                },
              ),
            ),
    );
  }
}

class _SocialPostViewerScreen extends StatefulWidget {
  const _SocialPostViewerScreen({
    required this.client,
    required this.posts,
    required this.initialIndex,
    required this.onChanged,
    required this.onMessage,
  });

  final ApiClient client;
  final List<Map<String, dynamic>> posts;
  final int initialIndex;
  final Future<void> Function() onChanged;
  final Future<void> Function(Map<String, dynamic>) onMessage;

  @override
  State<_SocialPostViewerScreen> createState() =>
      _SocialPostViewerScreenState();
}

class _SocialPostViewerScreenState extends State<_SocialPostViewerScreen> {
  late final PageController _controller = PageController(
    initialPage: widget.initialIndex,
  );
  late int _index = widget.initialIndex;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text('${_index + 1} / ${widget.posts.length}')),
    body: PageView.builder(
      controller: _controller,
      itemCount: widget.posts.length,
      onPageChanged: (index) => setState(() => _index = index),
      itemBuilder: (context, index) => SingleChildScrollView(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
        child: _SocialPostCard(
          key: ValueKey(widget.posts[index]['id']),
          client: widget.client,
          post: widget.posts[index],
          onChanged: widget.onChanged,
          onMessage: widget.onMessage,
          onNotice: (message) =>
              ScaffoldMessenger.of(context)
                  .showSnackBar(SnackBar(content: Text(message))),
        ),
      ),
    ),
  );
}

class _SocialPostDetailScreen extends StatelessWidget {
  const _SocialPostDetailScreen({
    required this.client,
    required this.post,
    required this.onChanged,
    required this.onMessage,
  });
  final ApiClient client;
  final Map<String, dynamic> post;
  final Future<void> Function() onChanged;
  final Future<void> Function(Map<String, dynamic>) onMessage;

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Post')),
    body: ListView(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      children: [
        _SocialPostCard(
          key: ValueKey(post['id']),
          client: client,
          post: post,
          onChanged: onChanged,
          onMessage: onMessage,
          onNotice: (message) =>
              ScaffoldMessenger.of(context)
                  .showSnackBar(SnackBar(content: Text(message))),
        ),
      ],
    ),
  );
}

class _SocialGridVideoThumb extends StatelessWidget {
  const _SocialGridVideoThumb({
    required this.client,
    required this.path,
    this.thumbnailUrl,
  });
  final ApiClient client;
  final String path;
  final String? thumbnailUrl;

  @override
  Widget build(BuildContext context) {
    final resolved = resolveAppMediaUrl(path);
    final poster = (thumbnailUrl != null && thumbnailUrl!.trim().isNotEmpty)
        ? resolveAppMediaUrl(thumbnailUrl)
        : cloudinaryVideoPosterUrl(resolved, width: 480);
    return Stack(
      fit: StackFit.expand,
      children: [
        if (poster != null)
          CachedAppImage(
            url: poster,
            fit: BoxFit.cover,
            defaultTargetWidth: 480,
            memCacheWidth: 360,
            useBlurPlaceholder: false,
            showRetry: false,
            fallback: Container(color: const Color(0xFF20261F)),
          )
        else
          Container(color: const Color(0xFF20261F)),
        Container(color: Colors.black26),
        const Center(
          child: Icon(Icons.play_circle_outline_rounded, color: Colors.white70, size: 34),
        ),
      ],
    );
  }
}

Widget _socialPostSkeleton(BuildContext context) {
  final outline = Theme.of(context).colorScheme.outlineVariant;
  return Container(
    margin: const EdgeInsets.only(bottom: 12),
    padding: const EdgeInsets.all(14),
    decoration: BoxDecoration(
      color: Theme.of(context).colorScheme.surface,
      border: Border.all(color: outline.withValues(alpha: .65)),
      borderRadius: BorderRadius.circular(16),
    ),
    child: Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            const SkeletonBox(width: 42, height: 42, borderRadius: 24),
            const SizedBox(width: 10),
            const Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  SkeletonBox(width: 132, height: 14, borderRadius: 8),
                  SizedBox(height: 7),
                  SkeletonBox(width: 84, height: 10, borderRadius: 8),
                ],
              ),
            ),
            SkeletonBox(width: 26, height: 26, borderRadius: 20),
          ],
        ),
        const SizedBox(height: 14),
        const SkeletonBox(width: double.infinity, height: 14, borderRadius: 8),
        const SizedBox(height: 8),
        const SkeletonBox(width: 210, height: 14, borderRadius: 8),
        const SizedBox(height: 14),
        const SkeletonBox(
          width: double.infinity,
          height: 178,
          borderRadius: 12,
        ),
        const SizedBox(height: 14),
        const SkeletonBox(width: 150, height: 14, borderRadius: 8),
      ],
    ),
  );
}

class _SocialPostCard extends StatefulWidget {
  const _SocialPostCard({
    super.key,
    required this.client,
    required this.post,
    required this.onChanged,
    required this.onMessage,
    required this.onNotice,
    this.realtime,
  });
  final ApiClient client;
  final Map<String, dynamic> post;
  final Future<void> Function() onChanged;
  final Future<void> Function(Map<String, dynamic>) onMessage;
  final void Function(String) onNotice;
  final _SocialRealtime? realtime;

  @override
  State<_SocialPostCard> createState() => _SocialPostCardState();
}

class _SocialPostCardState extends State<_SocialPostCard>
    with SingleTickerProviderStateMixin {
  late Map<String, dynamic> post = Map<String, dynamic>.from(widget.post);
  late final _SocialFollowStore _followStore;
  bool _likeInFlight = false;
  bool? _queuedLike;
  bool? _likeRollback;
  int? _likeCountRollback;
  DateTime? _lastLikeConfirmedAt;
  late final AnimationController _likePulseController;
  late final Animation<double> _likePulse;
  bool busyBookmark = false;
  bool busyShare = false;

  @override
  void initState() {
    super.initState();
    _followStore = _SocialFollowStore.forClient(widget.client);
    _followStore.addListener(_onFollowStoreChanged);
    _likePulseController = AnimationController(
      vsync: this,
      duration: AppMotion.fast,
    );
    _likePulse = TweenSequence<double>([
      TweenSequenceItem(
        tween: Tween<double>(
          begin: 1,
          end: 1.25,
        ).chain(CurveTween(curve: Curves.easeOutCubic)),
        weight: 45,
      ),
      TweenSequenceItem(
        tween: Tween<double>(
          begin: 1.25,
          end: 1,
        ).chain(CurveTween(curve: Curves.easeInOut)),
        weight: 55,
      ),
    ]).animate(_likePulseController);
  }

  void _onFollowStoreChanged() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    _followStore.removeListener(_onFollowStoreChanged);
    _likePulseController.dispose();
    super.dispose();
  }

  void _animateLikeChange(bool previous, bool next) {
    if (previous == next || reduceMotionOf(context)) return;
    _likePulseController.forward(from: 0);
  }

  bool get _hasRecentLikeConfirmation {
    final confirmedAt = _lastLikeConfirmedAt;
    return confirmedAt != null &&
        DateTime.now().isBefore(confirmedAt.add(const Duration(seconds: 4)));
  }

  @override
  void didUpdateWidget(covariant _SocialPostCard oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.post != widget.post) {
      final incoming = Map<String, dynamic>.from(widget.post);
      final likeBusy = _likeInFlight || _queuedLike != null;
      final preserveLike = likeBusy || _hasRecentLikeConfirmation;
      if (likeBusy || busyBookmark || busyShare || preserveLike) {
        // Keep in-flight viewer state stable; refresh only non-action fields.
        post['body'] = incoming['body'] ?? post['body'];
        post['editedAt'] = incoming['editedAt'];
        post['commentCount'] = incoming['commentCount'] ?? post['commentCount'];
        post['shareCount'] = incoming['shareCount'] ?? post['shareCount'];
        post['repostCount'] = incoming['repostCount'] ?? post['repostCount'];
        if (!preserveLike) {
          final previousLiked = post['viewerLiked'] == true;
          post['likeCount'] = incoming['likeCount'] ?? post['likeCount'];
          if (incoming['viewerLiked'] is bool) {
            post['viewerLiked'] = incoming['viewerLiked'];
            _animateLikeChange(previousLiked, incoming['viewerLiked'] == true);
          }
        }
      } else {
        final previousLiked = post['viewerLiked'] == true;
        post = incoming;
        _animateLikeChange(previousLiked, post['viewerLiked'] == true);
      }
    }
  }

  ApiClient get client => widget.client;
  Future<void> Function() get onChanged => widget.onChanged;
  Future<void> Function(Map<String, dynamic>) get onMessage => widget.onMessage;
  void Function(String) get onNotice => widget.onNotice;

  Map<String, dynamic> get _authorAccount => {
    'id': post['authorEntityId'] ?? post['authorUserId'],
    'type': post['authorType'] ?? 'user',
    'name': post['authorName'],
    'avatarUrl': post['authorAvatarUrl'],
    'followerCount': post['authorFollowerCount'],
    'isFollowing': post['authorIsFollowing'],
    'followStatus': post['authorFollowStatus'],
    'visibility': post['authorVisibility'],
  };

  Future<void> _toggleAuthorFollow() async {
    try {
      await _followStore.toggle(_authorAccount);
    } catch (cause) {
      onNotice(cause.toString());
    }
  }

  Future<void> _openAccountProfile(Map<String, dynamic> account) async {
    final type = account['type']?.toString() ?? 'user';
    final id = account['id']?.toString() ?? '';
    if (id.isEmpty) return;
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => _SocialProfileScreen(
          client: client,
          account: {
            'id': id,
            'type': type,
            'name': account['name'],
            'avatarUrl': account['avatarUrl'],
          },
          onMessage: onMessage,
        ),
      ),
    );
  }

  Future<void> _openAuthorProfile() => _openAccountProfile({
    'id': post['authorEntityId'] ?? post['authorUserId'],
    'type': post['authorType'] ?? 'user',
    'name': post['authorName'],
    'avatarUrl': post['authorAvatarUrl'],
  });

  Future<void> _openComments(BuildContext context) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (_) => _SocialCommentsSheet(
        client: client,
        postId: post['id'].toString(),
        realtime: widget.realtime,
      ),
    );
    await onChanged();
  }

  void _applyLikeLocal(bool liked) {
    final current = post['viewerLiked'] == true;
    if (current == liked) return;
    _animateLikeChange(current, liked);
    post['viewerLiked'] = liked;
    final count = (post['likeCount'] as num? ?? 0).toInt();
    post['likeCount'] = (count + (liked ? 1 : -1)).clamp(0, 1 << 30);
  }

  void _setLikeLocal(bool liked, int likeCount) {
    _animateLikeChange(post['viewerLiked'] == true, liked);
    post['viewerLiked'] = liked;
    post['likeCount'] = likeCount.clamp(0, 1 << 30).toInt();
  }

  int _confirmedLikeCount(bool liked, int? responseCount) {
    if (responseCount != null) return responseCount.clamp(0, 1 << 30).toInt();
    final confirmedLiked = _likeRollback ?? (post['viewerLiked'] == true);
    final confirmedCount =
        _likeCountRollback ?? (post['likeCount'] as num? ?? 0).toInt();
    final delta = liked == confirmedLiked ? 0 : (liked ? 1 : -1);
    return (confirmedCount + delta).clamp(0, 1 << 30).toInt();
  }

  void _lightLikeHaptic() {
    unawaited(HapticFeedback.lightImpact().then<void>((_) {}, onError: (_) {}));
  }

  Future<void> _toggleLike() async {
    final desired = !(post['viewerLiked'] == true);
    if (!mounted) return;
    _lightLikeHaptic();
    setState(() {
      _likeRollback ??= post['viewerLiked'] == true;
      _likeCountRollback ??= (post['likeCount'] as num? ?? 0).toInt();
      _queuedLike = desired;
      _applyLikeLocal(desired);
    });
    if (_likeInFlight) return;
    _likeInFlight = true;
    final postId = post['id'];
    try {
      while (_queuedLike != null) {
        final target = _queuedLike!;
        _queuedLike = null;
        final result = target
            ? asMap(await client.post('/v1/social/posts/$postId/like'))
            : asMap(await client.delete('/v1/social/posts/$postId/like'));
        final serverLiked = result['liked'] is bool
            ? result['liked'] == true
            : target;
        final serverCount = (result['likeCount'] as num?)?.toInt();
        final confirmedCount = _confirmedLikeCount(serverLiked, serverCount);
        _likeRollback = serverLiked;
        _likeCountRollback = confirmedCount;
        _lastLikeConfirmedAt = DateTime.now();

        // The queue stores the latest desired state. If the server response
        // already satisfies it, no follow-up request is needed.
        if (_queuedLike == serverLiked) _queuedLike = null;
        final visibleLiked = _queuedLike ?? serverLiked;
        final visibleCount =
            confirmedCount +
            (visibleLiked == serverLiked ? 0 : (visibleLiked ? 1 : -1));
        if (!mounted) return;
        setState(() {
          _setLikeLocal(visibleLiked, visibleCount);
        });
      }
      _likeRollback = null;
      _likeCountRollback = null;
    } catch (cause) {
      if (!mounted) return;
      setState(() {
        _setLikeLocal(
          _likeRollback ?? (post['viewerLiked'] == true),
          _likeCountRollback ?? (post['likeCount'] as num? ?? 0).toInt(),
        );
        _queuedLike = null;
        _likeRollback = null;
        _likeCountRollback = null;
      });
      onNotice(cause.toString());
    } finally {
      _likeInFlight = false;
    }
  }

  Future<void> _toggleBookmark() async {
    if (busyBookmark) return;
    final prev = Map<String, dynamic>.from(post);
    final saved = post['viewerBookmarked'] == true;
    setState(() {
      busyBookmark = true;
      post['viewerBookmarked'] = !saved;
    });
    try {
      final postId = post['id'];
      if (saved) {
        await client.delete('/v1/social/posts/$postId/bookmark');
      } else {
        await client.post('/v1/social/posts/$postId/bookmark');
      }
      onNotice(saved ? 'Removed from saved.' : 'Saved.');
    } catch (cause) {
      if (mounted) setState(() => post = prev);
      onNotice(cause.toString());
    } finally {
      if (mounted) setState(() => busyBookmark = false);
    }
  }

  Future<void> _share() async {
    if (busyShare) return;
    final choice = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: const Icon(Icons.repeat_rounded),
              title: const Text('Repost'),
              onTap: () => Navigator.pop(context, 'repost'),
            ),
            ListTile(
              leading: const Icon(Icons.link_rounded),
              title: const Text('Copy link'),
              onTap: () => Navigator.pop(context, 'copy'),
            ),
            ListTile(
              leading: const Icon(Icons.send_outlined),
              title: const Text('Share externally'),
              onTap: () => Navigator.pop(context, 'external'),
            ),
          ],
        ),
      ),
    );
    if (choice == null) return;
    final postId = post['id'].toString();
    final link = '$apiBaseUrl/v1/social/posts/$postId';
    try {
      setState(() => busyShare = true);
      if (choice == 'repost') {
        if (post['viewerReposted'] == true) {
          await client.delete('/v1/social/posts/$postId/repost');
          if (mounted) {
            setState(() {
              post['viewerReposted'] = false;
              post['repostCount'] =
                  ((post['repostCount'] as num? ?? 0).toInt() - 1).clamp(
                    0,
                    999999,
                  );
            });
          }
          onNotice('Repost removed.');
        } else {
          if (!mounted) return;
          final caption = await showModalBottomSheet<String>(
            context: context,
            isScrollControlled: true,
            builder: (ctx) {
              final c = TextEditingController();
              return Padding(
                padding: EdgeInsets.fromLTRB(
                  16,
                  16,
                  16,
                  MediaQuery.viewInsetsOf(ctx).bottom + 16,
                ),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      'Repost',
                      style: Theme.of(ctx).textTheme.titleLarge
                          ?.copyWith(fontWeight: FontWeight.w800),
                    ),
                    const SizedBox(height: 8),
                    TextField(
                      controller: c,
                      maxLength: 500,
                      maxLines: 3,
                      decoration: const InputDecoration(
                        hintText: 'Add a comment (optional)',
                        border: OutlineInputBorder(),
                      ),
                    ),
                    const SizedBox(height: 8),
                    SizedBox(
                      width: double.infinity,
                      child: FilledButton(
                        onPressed: () => Navigator.pop(ctx, c.text.trim()),
                        child: const Text('Repost'),
                      ),
                    ),
                  ],
                ),
              );
            },
          );
          if (caption == null) return;
          await client.post('/v1/social/posts/$postId/repost', {
            'caption': caption,
          });
          if (mounted) {
            setState(() {
              post['viewerReposted'] = true;
              post['repostCount'] =
                  (post['repostCount'] as num? ?? 0).toInt() + 1;
            });
          }
          onNotice('Reposted.');
        }
        await onChanged();
        return;
      }
      if (choice == 'copy') {
        await Clipboard.setData(ClipboardData(text: link));
        await client.post('/v1/social/posts/$postId/share', const {
          'channel': 'copy_link',
        });
        if (mounted) {
          setState(
            () => post['shareCount'] =
                (post['shareCount'] as num? ?? 0).toInt() + 1,
          );
        }
        onNotice('Link copied.');
        return;
      }
      await client.post('/v1/social/posts/$postId/share', const {
        'channel': 'external',
      });
      if (mounted) {
        setState(
          () => post['shareCount'] =
              (post['shareCount'] as num? ?? 0).toInt() + 1,
        );
      }
      final uri = Uri.parse('https://wa.me/?text=${Uri.encodeComponent(link)}');
      await launchUrl(uri, mode: LaunchMode.externalApplication);
      onNotice('Share recorded.');
    } catch (cause) {
      onNotice(cause.toString());
    } finally {
      if (mounted) setState(() => busyShare = false);
    }
  }

  Future<void> _editPost(BuildContext context) async {
    final controller = TextEditingController(
      text: post['body']?.toString() ?? '',
    );
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (ctx) => Padding(
        padding: EdgeInsets.fromLTRB(
          16,
          16,
          16,
          MediaQuery.viewInsetsOf(ctx).bottom + 16,
        ),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Edit post',
              style: Theme.of(ctx).textTheme.titleLarge
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 10),
            TextField(
              controller: controller,
              maxLength: 2000,
              maxLines: 5,
              minLines: 2,
              decoration: const InputDecoration(border: OutlineInputBorder()),
            ),
            const SizedBox(height: 8),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                onPressed: () => Navigator.pop(ctx, true),
                child: const Text('Save'),
              ),
            ),
          ],
        ),
      ),
    );
    if (saved != true) return;
    final text = controller.text.trim();
    try {
      final result = asMap(
        await client.patch('/v1/social/posts/${post['id']}', {'body': text}),
      );
      if (mounted) {
        setState(() {
          post['body'] = result['body'] ?? text;
          post['editedAt'] = result['editedAt'];
        });
      }
      onNotice('Post updated.');
    } catch (cause) {
      onNotice(cause.toString());
    }
  }

  Future<void> _togglePostVisibility() async {
    final next = post['visibility'] == 'private' ? 'public' : 'private';
    try {
      final result = asMap(
        await client.patch('/v1/social/posts/${post['id']}', {
          'visibility': next,
        }),
      );
      if (mounted) {
        setState(() => post['visibility'] = result['visibility'] ?? next);
      }
      onNotice(
        next == 'private' ? 'Post is now private.' : 'Post is now public.',
      );
      await onChanged();
    } catch (cause) {
      onNotice(cause.toString());
    }
  }

  Future<void> _copyPostLink() async {
    final postId = post['id']?.toString();
    if (postId == null) return;
    final link = '$apiBaseUrl/v1/social/posts/$postId';
    try {
      await Clipboard.setData(ClipboardData(text: link));
      await client.post('/v1/social/posts/$postId/share', const {
        'channel': 'copy_link',
      });
      onNotice('Link copied.');
    } catch (cause) {
      onNotice(cause.toString());
    }
  }

  Future<void> _report(BuildContext context) async {
    final reason = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            const ListTile(
              title: Text(
                'Report this post',
                style: TextStyle(fontWeight: FontWeight.w800),
              ),
            ),
            for (final item in const {
              'spam': 'Spam',
              'harassment': 'Harassment',
              'hate': 'Hateful content',
              'misinformation': 'False information',
              'unsafe': 'Unsafe content',
              'other': 'Something else',
            }.entries)
              ListTile(
                title: Text(item.value),
                onTap: () => Navigator.pop(context, item.key),
              ),
          ],
        ),
      ),
    );
    if (reason == null) return;
    await client.post('/v1/social/posts/${post['id']}/report', {
      'reason': reason,
    });
    onNotice('Thanks. Your report was sent for review.');
  }

  Future<void> _delete(BuildContext context) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Delete this post?'),
        content: const Text('The post will be removed from feeds.'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: const Text('Delete'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    await client.delete('/v1/social/posts/${post['id']}');
    await onChanged();
  }

  @override
  Widget build(BuildContext context) {
    final media = asList(post['media']);
    final product = asMap(post['product']);
    final promotion = asMap(post['promotion']);
    final userId = client.session?.user['id']?.toString();
    final authorUserId = post['authorUserId']?.toString();
    final personalPost =
        userId != null &&
        userId == authorUserId &&
        post['authorType'] == 'user';
    final own = post['canDelete'] == true || personalPost;
    final authorName = post['authorName']?.toString() ?? 'delivery_app member';
    final authorState = _followStore.read(_authorAccount);
    final authorId = post['authorEntityId']?.toString() ?? authorUserId ?? '';
    final currentUserId = userId ?? '';
    final followingAuthor = authorState['isFollowing'] == true;
    final requestedAuthor = authorState['followStatus'] == 'pending';
    final date = DateTime.tryParse(post['createdAt']?.toString() ?? '');
    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      decoration: BoxDecoration(
        color: Theme.of(context).colorScheme.surface,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(
          color: Theme.of(context).colorScheme.outlineVariant
              .withValues(alpha: .55),
        ),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(vertical: 5),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Material(
              color: Colors.transparent,
              child: ListTile(
                contentPadding: EdgeInsets.zero,
                leading: _SocialAvatar(
                  client: client,
                  url: post['authorAvatarUrl']?.toString(),
                  name: authorName,
                  radius: 20,
                ),
                title: Text(
                  authorName,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(fontWeight: FontWeight.w800),
                ),
                subtitle: Text(
                  '${post['authorType'] == 'merchant'
                      ? 'Merchant'
                      : post['authorType'] == 'business'
                      ? 'Organization'
                      : '@${post['authorHandle'] ?? 'member'}'} · ${date == null ? 'Recently' : '${date.toLocal().month}/${date.toLocal().day}'}',
                ),
                onTap: _openAuthorProfile,
                trailing: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    if (!own && authorId != currentUserId)
                      TextButton(
                        onPressed: _toggleAuthorFollow,
                        child: Text(
                          requestedAuthor
                              ? 'Requested'
                              : followingAuthor
                              ? 'Following'
                              : 'Follow',
                        ),
                      ),
                    PopupMenuButton<String>(
                      onSelected: (value) async {
                        try {
                          if (value == 'delete') {
                            await _delete(context);
                          } else if (value == 'edit') {
                            await _editPost(context);
                          } else if (value == 'visibility') {
                            await _togglePostVisibility();
                          } else if (value == 'copy') {
                            await _copyPostLink();
                          } else if (value == 'report') {
                            await _report(context);
                          } else if (value == 'block') {
                            final authorUserId = post['authorUserId']
                                ?.toString();
                            if (authorUserId != null) {
                              await client.post(
                                '/v1/social/blocks/$authorUserId',
                              );
                              onNotice(
                                'Account blocked. Their posts and messages are hidden.',
                              );
                              await onChanged();
                            }
                          } else if (value == 'message') {
                            await onMessage({
                              'id': post['authorEntityId'],
                              'type': post['authorType'],
                              'name': authorName,
                            });
                          }
                        } catch (cause) {
                          onNotice(cause.toString());
                        }
                      },
                      itemBuilder: (_) => [
                        if (!own)
                          const PopupMenuItem(
                            value: 'message',
                            child: Text('Message author'),
                          ),
                        if (own)
                          const PopupMenuItem(
                            value: 'delete',
                            child: Text('Delete post'),
                          ),
                        if (own)
                          const PopupMenuItem(
                            value: 'edit',
                            child: Text('Edit post'),
                          ),
                        if (personalPost)
                          PopupMenuItem(
                            value: 'visibility',
                            child: Text(
                              post['visibility'] == 'private'
                                  ? 'Make public'
                                  : 'Make private',
                            ),
                          ),
                        if (own)
                          const PopupMenuItem(
                            value: 'copy',
                            child: Text('Copy link'),
                          ),
                        if (!own)
                          const PopupMenuItem(
                            value: 'report',
                            child: Text('Report'),
                          ),
                        if (!own)
                          const PopupMenuItem(
                            value: 'block',
                            child: Text('Block account'),
                          ),
                      ],
                    ),
                  ],
                ),
              ),
            ),
            if ((post['body']?.toString() ?? '').isNotEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 0, 16, 12),
                child: Text(
                  post['body'].toString(),
                  style: const TextStyle(fontSize: 15, height: 1.4),
                ),
              ),
            if (media.isNotEmpty)
              Hero(
                tag: 'social-post-${post['id']}',
                child: _SocialMediaCollage(client: client, media: media),
              ),
            if (asMap(post['repostOf']).isNotEmpty)
              _RepostPreview(
                client: client,
                original: asMap(post['repostOf']),
                onTap: () => _openComments(context),
                onAuthorTap: () => _openAccountProfile({
                  'id':
                      asMap(post['repostOf'])['authorEntityId'] ??
                      asMap(post['repostOf'])['authorUserId'],
                  'type': asMap(post['repostOf'])['authorType'] ?? 'user',
                  'name': asMap(post['repostOf'])['authorName'],
                  'avatarUrl': asMap(post['repostOf'])['authorAvatarUrl'],
                }),
              ),
            if (product.isNotEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
                child: Container(
                  decoration: BoxDecoration(
                    color: const Color(0xFFF3F1E9),
                    borderRadius: BorderRadius.circular(16),
                  ),
                  child: ListTile(
                    leading: const Icon(Icons.shopping_bag_outlined),
                    title: Text(
                      product['name']?.toString() ?? 'Featured product',
                      style: const TextStyle(fontWeight: FontWeight.w800),
                    ),
                    subtitle: Text(
                      '${product['merchantName'] ?? 'Merchant'} · ${money(product['priceMinor'] as num?, product['currency']?.toString())}',
                    ),
                    trailing: const Icon(Icons.arrow_forward_rounded),
                    onTap: () => _openMerchant(
                      context,
                      product['merchantId']?.toString(),
                      initialProductId: product['id']?.toString(),
                    ),
                  ),
                ),
              ),
            if (promotion.isNotEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 8, 12, 0),
                child: Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(
                    color: const Color(0xFFFFF1E8),
                    borderRadius: BorderRadius.circular(16),
                  ),
                  child: Row(
                    children: [
                      const Icon(Icons.sell_outlined, color: Color(0xFFE8613D)),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              promotion['name']?.toString() ?? 'Special offer',
                              style: const TextStyle(
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                            Text(
                              '${promotion['merchantName'] ?? ''}${promotion['code'] == null ? '' : ' · code ${promotion['code']}'}',
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            Padding(
              padding: const EdgeInsets.fromLTRB(12, 8, 12, 2),
              child: Row(
                children: [
                  Text(
                    '${post['likeCount'] ?? 0} likes ? ${post['commentCount'] ?? 0} comments ? ${post['shareCount'] ?? 0} shares ? ${post['repostCount'] ?? 0} reposts',
                    style: const TextStyle(
                      color: Color(0xFF6B7468),
                      fontSize: 12,
                    ),
                  ),
                  const Spacer(),
                  if (post['editedAt'] != null)
                    const Text(
                      'Edited',
                      style: TextStyle(color: Color(0xFF8A8F86), fontSize: 11),
                    ),
                ],
              ),
            ),
            const Divider(height: 1),
            Row(
              children: [
                Expanded(
                  child: TextButton.icon(
                    key: ValueKey('social-like-${post['id']}'),
                    onPressed: _toggleLike,
                    style: TextButton.styleFrom(
                      minimumSize: const Size(48, 48),
                      tapTargetSize: MaterialTapTargetSize.padded,
                    ),
                    icon: AnimatedBuilder(
                      animation: _likePulseController,
                      builder: (context, child) => Transform.scale(
                        scale: reduceMotionOf(context) ? 1 : _likePulse.value,
                        child: child,
                      ),
                      child: Icon(
                        post['viewerLiked'] == true
                            ? Icons.favorite_rounded
                            : Icons.favorite_border_rounded,
                        color: post['viewerLiked'] == true
                            ? const Color(0xFFE8613D)
                            : null,
                      ),
                    ),
                    label: Text('${post['likeCount'] ?? 0}'),
                  ),
                ),
                Expanded(
                  child: TextButton.icon(
                    onPressed: () => _openComments(context),
                    icon: const Icon(Icons.mode_comment_outlined),
                    label: Text('${post['commentCount'] ?? 0}'),
                  ),
                ),
                Expanded(
                  child: TextButton.icon(
                    onPressed: busyShare ? null : _share,
                    icon: Icon(
                      post['viewerReposted'] == true
                          ? Icons.repeat_on_rounded
                          : Icons.repeat_rounded,
                    ),
                    label: Text('${post['shareCount'] ?? 0}'),
                  ),
                ),
                IconButton(
                  tooltip: post['viewerBookmarked'] == true ? 'Saved' : 'Save',
                  onPressed: busyBookmark ? null : _toggleBookmark,
                  icon: Icon(
                    post['viewerBookmarked'] == true
                        ? Icons.bookmark_rounded
                        : Icons.bookmark_border_rounded,
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _openMerchant(
    BuildContext context,
    String? id, {
    String? initialProductId,
  }) async {
    if (id == null || id.isEmpty) return;
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => MerchantScreen(
          client: client,
          merchantId: id,
          initialProductId: initialProductId,
        ),
      ),
    );
  }
}

class _SocialMediaCollage extends StatelessWidget {
  const _SocialMediaCollage({required this.client, required this.media});
  final ApiClient client;
  final List<Map<String, dynamic>> media;

  @override
  Widget build(BuildContext context) {
    final items = media.take(5).toList();
    final extra = media.length - items.length;
    void open(int index) {
      Navigator.of(context).push<void>(
        MaterialPageRoute<void>(
          builder: (_) => _SocialMediaViewer(
            client: client,
            media: media,
            initialIndex: index,
          ),
        ),
      );
    }

    Widget tile(int index, {double? height, BorderRadius? radius}) {
      final item = asMap(items[index]);
      final isVideo = (item['contentType']?.toString() ?? '').startsWith(
        'video/',
      );
      return Expanded(
        child: Padding(
          padding: const EdgeInsets.all(2),
          child: ClipRRect(
            borderRadius: radius ?? BorderRadius.circular(10),
            child: GestureDetector(
              onTap: () => open(index),
              child: Stack(
                fit: StackFit.expand,
                children: [
                  SizedBox(
                    height: height,
                    child: isVideo
                        ? _VisibleSocialVideo(
                            client: client,
                            path: item['url']?.toString() ?? '',
                            posterUrl: item['thumbnailUrl']?.toString(),
                            hlsUrl: item['hlsUrl']?.toString(),
                            blurPlaceholderUrl: blurPlaceholderUrlFromMedia(item),
                          )
                        : _SocialImage(
                            client: client,
                            path: item['url']?.toString() ?? '',
                            height: height,
                            placeholderUrl: blurPlaceholderUrlFromMedia(item),
                            defaultTargetWidth: 720,
                          ),
                  ),
                  if (extra > 0 && index == items.length - 1)
                    Container(
                      color: const Color(0x88000000),
                      child: Center(
                        child: Text(
                          '+${extra + 1}',
                          style: const TextStyle(
                            color: Colors.white,
                            fontSize: 28,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                      ),
                    ),
                  if (isVideo)
                    const Positioned(
                      right: 8,
                      bottom: 8,
                      child: Icon(
                        Icons.videocam_rounded,
                        color: Colors.white,
                        size: 18,
                      ),
                    ),
                ],
              ),
            ),
          ),
        ),
      );
    }

    if (items.length == 1) {
      final ratio = cardAspectRatioFromMedia(asMap(items.first)) ?? (4 / 5);
      return AspectRatio(
        aspectRatio: ratio,
        child: Row(
          children: [tile(0, height: 420, radius: BorderRadius.circular(14))],
        ),
      );
    }
    if (items.length == 2) {
      return SizedBox(
        height: 260,
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [tile(0), tile(1)],
        ),
      );
    }
    if (items.length == 3) {
      return SizedBox(
        height: 280,
        child: Row(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            tile(0),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [tile(1), tile(2)],
              ),
            ),
          ],
        ),
      );
    }
    return SizedBox(
      height: 300,
      child: Column(
        children: [
          Expanded(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [tile(0), tile(1)],
            ),
          ),
          Expanded(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [tile(2), tile(items.length > 4 ? 3 : 3)],
            ),
          ),
        ],
      ),
    );
  }
}

class _SocialImage extends StatelessWidget {
  const _SocialImage({
    required this.client,
    required this.path,
    this.height,
    this.placeholderUrl,
    this.defaultTargetWidth,
  });
  final ApiClient client;
  final String path;
  final double? height;
  final String? placeholderUrl;
  final int? defaultTargetWidth;

  @override
  Widget build(BuildContext context) {
    final resolved = resolveMediaUrl(path) ?? path.trim();
    if (resolved.isEmpty) {
      return Container(
        height: height ?? 180,
        color: const Color(0xFFF2F2EF),
        alignment: Alignment.center,
        child: const Icon(Icons.broken_image_outlined, color: Color(0xFF7A8379)),
      );
    }
    return CachedAppImage(
      url: resolved,
      width: double.infinity,
      height: height,
      fit: height == null ? BoxFit.contain : BoxFit.cover,
      defaultTargetWidth: defaultTargetWidth ?? (height == null ? 1440 : 720),
      placeholderUrl: placeholderUrl,
      useBlurPlaceholder: placeholderUrl != null,
      httpHeaders: client.mediaHeadersForUrl(resolved),
      fallback: Container(
        height: height ?? 180,
        color: const Color(0xFFF2F2EF),
        alignment: Alignment.center,
        child: const Icon(Icons.broken_image_outlined, color: Color(0xFF7A8379)),
      ),
    );
  }
}

class _SocialMediaViewer extends StatefulWidget {
  const _SocialMediaViewer({
    required this.client,
    required this.media,
    required this.initialIndex,
  });
  final ApiClient client;
  final List<Map<String, dynamic>> media;
  final int initialIndex;
  @override
  State<_SocialMediaViewer> createState() => _SocialMediaViewerState();
}

class _SocialMediaViewerState extends State<_SocialMediaViewer>
    with WidgetsBindingObserver {
  late final PageController controller = PageController(
    initialPage: widget.initialIndex,
  );
  late int index = widget.initialIndex;
  bool inForeground = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final foreground = state == AppLifecycleState.resumed;
    if (foreground != inForeground) setState(() => inForeground = foreground);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      backgroundColor: Colors.black,
      appBar: AppBar(
        backgroundColor: Colors.black,
        foregroundColor: Colors.white,
        title: Text('${index + 1}/${widget.media.length}'),
      ),
      body: PageView.builder(
        controller: controller,
        itemCount: widget.media.length,
        onPageChanged: (value) => setState(() => index = value),
        itemBuilder: (context, i) {
          final item = asMap(widget.media[i]);
          final type = item['contentType']?.toString() ?? '';
          final path = item['url']?.toString() ?? '';
          final policy = SocialVideoPolicy(
            index: i,
            activeIndex: index,
            inForeground: inForeground,
          );
          if (type.startsWith('video/')) {
            return Center(
              child: _SocialVideo(
                client: widget.client,
                path: path,
                posterUrl: item['thumbnailUrl']?.toString(),
                hlsUrl: item['hlsUrl']?.toString(),
                blurPlaceholderUrl: blurPlaceholderUrlFromMedia(item),
                active: policy.active,
                preload: policy.preload,
              ),
            );
          }
          if (type.startsWith('audio/')) {
            return Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: _InlineAudioPlayer(url: path),
              ),
            );
          }
          return InteractiveViewer(
            child: Center(
              child: _SocialImage(
                client: widget.client,
                path: path,
                height: null,
                placeholderUrl: blurPlaceholderUrlFromMedia(item),
                defaultTargetWidth: 1440,
              ),
            ),
          );
        },
      ),
    );
  }
}

class _RepostPreview extends StatelessWidget {
  const _RepostPreview({
    required this.client,
    required this.original,
    required this.onTap,
    required this.onAuthorTap,
  });
  final ApiClient client;
  final Map<String, dynamic> original;
  final VoidCallback onTap;
  final VoidCallback onAuthorTap;
  @override
  Widget build(BuildContext context) {
    final media = asList(original['media']);
    return GestureDetector(
      onTap: onTap,
      child: Container(
        margin: const EdgeInsets.fromLTRB(12, 0, 12, 8),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          border: Border.all(color: const Color(0xFFE3E3DE)),
          borderRadius: BorderRadius.circular(14),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            InkWell(
              onTap: onAuthorTap,
              borderRadius: BorderRadius.circular(12),
              child: Row(
                children: [
                  _SocialAvatar(
                    client: client,
                    url: original['authorAvatarUrl']?.toString(),
                    name: original['authorName']?.toString() ?? 'Member',
                    radius: 16,
                  ),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      original['authorName']?.toString() ?? 'Original post',
                      style: const TextStyle(
                        fontWeight: FontWeight.w700,
                        fontSize: 13,
                      ),
                    ),
                  ),
                ],
              ),
            ),
            if ((original['body']?.toString() ?? '').isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Text(
                  original['body'].toString(),
                  maxLines: 4,
                  overflow: TextOverflow.ellipsis,
                ),
              ),
            if (media.isNotEmpty)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: ClipRRect(
                  borderRadius: BorderRadius.circular(10),
                  child: SizedBox(
                    height: 140,
                    width: double.infinity,
                    child: () {
                      final first = asMap(media.first);
                      final type = first['contentType']?.toString() ?? '';
                      final path = first['url']?.toString() ?? '';
                      if (type.startsWith('video/')) {
                        return _SocialVideo(
                          client: client,
                          path: path,
                          posterUrl: first['thumbnailUrl']?.toString(),
                          hlsUrl: first['hlsUrl']?.toString(),
                          blurPlaceholderUrl: blurPlaceholderUrlFromMedia(first),
                          active: false,
                          preload: false,
                        );
                      }
                      if (type.startsWith('audio/')) {
                        return Center(child: _InlineAudioPlayer(url: path));
                      }
                      return _SocialImage(
                        client: client,
                        path: path,
                        height: 140,
                      );
                    }(),
                  ),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class SocialVideoPolicy {
  const SocialVideoPolicy({
    required this.index,
    required this.activeIndex,
    required this.inForeground,
  });

  final int index;
  final int activeIndex;
  final bool inForeground;

  bool get active => inForeground && index == activeIndex;
  bool get preload => (index - activeIndex).abs() <= 1;

  static bool shouldLoop(Duration duration) =>
      duration <= const Duration(seconds: 30);

  static double volumeFor({required bool muted}) => muted ? 0 : 1;
}

class _InlineAudioPlayer extends StatefulWidget {
  const _InlineAudioPlayer({required this.url});
  final String url;

  @override
  State<_InlineAudioPlayer> createState() => _InlineAudioPlayerState();
}

class _InlineAudioPlayerState extends State<_InlineAudioPlayer> {
  final AudioPlayer _player = AudioPlayer();
  bool _playing = false;

  @override
  void dispose() {
    unawaited(_player.dispose());
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final resolved = _socialAbsoluteUrl(widget.url) ?? widget.url;
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: const Color(0xFFF4F1E8),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: const Color(0xFFE3E3DE)),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          IconButton.filledTonal(
            onPressed: () async {
              try {
                if (_playing) {
                  await _player.pause();
                  if (mounted) setState(() => _playing = false);
                } else {
                  await _player.play(UrlSource(resolved));
                  if (mounted) setState(() => _playing = true);
                  _player.onPlayerComplete.first.then((_) {
                    if (mounted) setState(() => _playing = false);
                  });
                }
              } catch (_) {}
            },
            icon: Icon(_playing ? Icons.pause_rounded : Icons.play_arrow_rounded),
          ),
          const SizedBox(width: 12),
          const Text(
            'Audio post',
            style: TextStyle(fontWeight: FontWeight.w700),
          ),
        ],
      ),
    );
  }
}

class _SocialVideoPlaybackCoordinator {
  static final _SocialVideoPlaybackCoordinator instance =
      _SocialVideoPlaybackCoordinator();
  _SocialVideoState? _active;

  void claim(_SocialVideoState player) {
    if (_active == player) return;
    _active?.pauseForCoordinator();
    _active = player;
  }

  void release(_SocialVideoState player) {
    if (_active == player) _active = null;
  }
}

class _VisibleSocialVideo extends StatefulWidget {
  const _VisibleSocialVideo({
    required this.client,
    required this.path,
    this.posterUrl,
    this.hlsUrl,
    this.blurPlaceholderUrl,
  });
  final ApiClient client;
  final String path;
  final String? posterUrl;
  final String? hlsUrl;
  final String? blurPlaceholderUrl;

  @override
  State<_VisibleSocialVideo> createState() => _VisibleSocialVideoState();
}

class _VisibleSocialVideoState extends State<_VisibleSocialVideo>
    with WidgetsBindingObserver {
  double _visibleFraction = 0;
  bool _foreground = true;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    final state = WidgetsBinding.instance.lifecycleState;
    _foreground = state == null || state == AppLifecycleState.resumed;
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final foreground = state == AppLifecycleState.resumed;
    if (foreground != _foreground) setState(() => _foreground = foreground);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final active = _foreground && _visibleFraction >= 0.55;
    final preload = _visibleFraction >= 0.2;
    return VisibilityDetector(
      key: ValueKey<String>('feed-video:${widget.path}:${widget.hlsUrl ?? ''}'),
      onVisibilityChanged: (info) {
        if (!mounted) return;
        final next = info.visibleFraction;
        if ((next - _visibleFraction).abs() < 0.05 && next != 0 && next != 1) return;
        setState(() => _visibleFraction = next);
      },
      child: _SocialVideo(
        client: widget.client,
        path: widget.path,
        posterUrl: widget.posterUrl,
        hlsUrl: widget.hlsUrl,
        blurPlaceholderUrl: widget.blurPlaceholderUrl,
        active: active,
        preload: preload,
        interactive: true,
        showProgress: false,
      ),
    );
  }
}

class _SocialVideo extends StatefulWidget {
  const _SocialVideo({
    required this.client,
    required this.path,
    this.posterUrl,
    this.hlsUrl,
    this.blurPlaceholderUrl,
    this.active = true,
    this.preload = true,
    this.interactive = true,
    this.showProgress = true,
  });
  final ApiClient client;
  final String path;
  final String? posterUrl;
  final String? hlsUrl;
  final String? blurPlaceholderUrl;
  final bool active;
  final bool preload;
  final bool interactive;
  final bool showProgress;

  @override
  State<_SocialVideo> createState() => _SocialVideoState();
}

class _SocialVideoState extends State<_SocialVideo> with WidgetsBindingObserver {
  VideoPlayerController? controller;
  String? error;
  bool muted = true;
  bool _appForeground = true;
  bool _initializing = false;
  bool _userActivated = false;
  bool _fromCache = false;
  bool _reportedFirstFrame = false;
  static int _liveControllers = 0;

  static void _setLiveCount(int delta) {
    _liveControllers = (_liveControllers + delta).clamp(0, 999);
    PerfMonitor.instance.updateVideoControllerCount(_liveControllers);
  }

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    final state = WidgetsBinding.instance.lifecycleState;
    _appForeground = state == null || state == AppLifecycleState.resumed;
    _maybeInit();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final foreground = state == AppLifecycleState.resumed;
    if (foreground == _appForeground) return;
    _appForeground = foreground;
    _syncPlayback();
  }

  @override
  void didUpdateWidget(_SocialVideo oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.path != widget.path || oldWidget.hlsUrl != widget.hlsUrl) {
      _disposeController();
      error = null;
      muted = true;
      _initializing = false;
      _userActivated = false;
      _reportedFirstFrame = false;
      _fromCache = false;
      _maybeInit();
      return;
    }
    if (!widget.preload && !widget.active && !_userActivated) {
      _disposeController();
      return;
    }
    _maybeInit();
    _syncPlayback();
  }

  String get _resolvedPath => resolveMediaUrl(widget.path) ?? widget.path;

  String? get _posterUrl {
    final explicit = widget.posterUrl?.trim();
    if (explicit != null && explicit.isNotEmpty) return resolveMediaUrl(explicit) ?? explicit;
    return cloudinaryVideoPosterUrl(_resolvedPath, width: 720);
  }

  void _maybeInit() {
    if (controller != null || _initializing || error != null) return;
    if (!(widget.preload || widget.active || _userActivated)) return;
    unawaited(_initialize());
  }

  Future<void> _initialize() async {
    if (_initializing || controller != null) return;
    _initializing = true;
    final source = selectVideoSource(url: _resolvedPath, hlsUrl: widget.hlsUrl);
    try {
      VideoPlayerController next;
      if (source.isHls) {
        next = VideoPlayerController.networkUrl(
          Uri.parse(source.url),
          httpHeaders: widget.client.mediaHeadersForUrl(source.url) ?? const <String, String>{},
        );
        _fromCache = false;
      } else {
        final cached = await VideoDiskCache.instance.getCachedPath(source.url);
        if (cached != null) {
          next = VideoPlayerController.file(File(cached));
          _fromCache = true;
          VideoDiskCache.instance.markProtected(source.url, true);
        } else {
          next = VideoPlayerController.networkUrl(
            Uri.parse(source.url),
            httpHeaders: widget.client.mediaHeadersForUrl(source.url) ?? const <String, String>{},
          );
          _fromCache = false;
          unawaited(VideoDiskCache.instance.cache(
            source.url,
            headers: widget.client.mediaHeadersForUrl(source.url),
          ));
        }
      }
      await next.initialize();
      if (!mounted) {
        await next.dispose();
        return;
      }
      controller = next;
      _setLiveCount(1);
      await next.setLooping(SocialVideoPolicy.shouldLoop(next.value.duration));
      await next.setVolume(SocialVideoPolicy.volumeFor(muted: muted));
      if (!mounted) return;
      setState(() {
        _initializing = false;
        error = null;
      });
      _syncPlayback();
      _markFirstFrameIfReady();
      next.addListener(_markFirstFrameIfReady);
    } catch (cause) {
      if (!mounted) return;
      setState(() {
        _initializing = false;
        error = cause.toString();
      });
    }
  }

  void _markFirstFrameIfReady() {
    if (_reportedFirstFrame) return;
    final player = controller;
    if (player == null || !player.value.isInitialized) return;
    if (!player.value.isPlaying && player.value.position == Duration.zero) return;
    _reportedFirstFrame = true;
    PerfMonitor.instance.recordFirstVideoFrame(fromCache: _fromCache);
  }

  void _syncPlayback() {
    final player = controller;
    if (player == null || !player.value.isInitialized) return;
    if (widget.active && _appForeground) {
      _SocialVideoPlaybackCoordinator.instance.claim(this);
      if (!player.value.isPlaying) {
        unawaited(player.play());
        _markFirstFrameIfReady();
      }
    } else {
      _SocialVideoPlaybackCoordinator.instance.release(this);
      if (player.value.isPlaying) unawaited(player.pause());
    }
  }

  void pauseForCoordinator() {
    final player = controller;
    if (player != null && player.value.isPlaying) unawaited(player.pause());
  }

  void _disposeController() {
    final player = controller;
    controller = null;
    if (player != null) {
      _SocialVideoPlaybackCoordinator.instance.release(this);
      player.removeListener(_markFirstFrameIfReady);
      _setLiveCount(-1);
      final source = selectVideoSource(url: _resolvedPath, hlsUrl: widget.hlsUrl);
      if (!source.isHls) VideoDiskCache.instance.markProtected(source.url, false);
      unawaited(player.pause().catchError((_) {}));
      unawaited(player.dispose().catchError((_) {}));
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _disposeController();
    super.dispose();
  }

  Widget _poster({bool showPlay = true}) {
    final poster = _posterUrl;
    return AspectRatio(
      aspectRatio: 16 / 9,
      child: Stack(
        fit: StackFit.expand,
        children: [
          if (poster != null)
            CachedAppImage(
              url: poster,
              fit: BoxFit.cover,
              defaultTargetWidth: 720,
              memCacheWidth: 720,
              placeholderUrl: widget.blurPlaceholderUrl,
              useBlurPlaceholder: widget.blurPlaceholderUrl != null,
              showRetry: false,
              fallback: Container(color: const Color(0xFF20261F)),
            )
          else
            Container(color: const Color(0xFF20261F)),
          Container(color: Colors.black26),
          if (showPlay)
            const Center(
              child: CircleAvatar(
                backgroundColor: Color(0xAA20261F),
                child: Icon(Icons.play_arrow_rounded, color: Colors.white, size: 34),
              ),
            ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final player = controller;
    if (error != null) {
      return GestureDetector(
        onTap: () {
          setState(() {
            error = null;
            _initializing = false;
          });
          _maybeInit();
        },
        child: Stack(
          children: [
            _poster(showPlay: false),
            const Positioned.fill(
              child: Center(
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(Icons.refresh_rounded, color: Colors.white, size: 28),
                    SizedBox(height: 6),
                    Text('Tap to retry', style: TextStyle(color: Colors.white)),
                  ],
                ),
              ),
            ),
          ],
        ),
      );
    }
    if (player == null || !player.value.isInitialized) {
      return GestureDetector(
        onTap: widget.interactive
            ? () {
                setState(() => _userActivated = true);
                _maybeInit();
              }
            : null,
        child: _poster(showPlay: true),
      );
    }
    final aspect = player.value.aspectRatio > 0 ? player.value.aspectRatio : (16 / 9);
    Widget content = AspectRatio(
      aspectRatio: aspect,
      child: Stack(
        alignment: Alignment.center,
        children: [
          VideoPlayer(player),
          if (!player.value.isPlaying && widget.interactive)
            const CircleAvatar(
              backgroundColor: Color(0xAA20261F),
              child: Icon(Icons.play_arrow_rounded, color: Colors.white, size: 34),
            ),
          if (widget.interactive) ...[
            Positioned(
              right: 12,
              top: 12,
              child: GestureDetector(
                onTap: () async {
                  final nextMuted = !muted;
                  await player.setVolume(SocialVideoPolicy.volumeFor(muted: nextMuted));
                  if (mounted) setState(() => muted = nextMuted);
                },
                child: CircleAvatar(
                  backgroundColor: const Color(0xAA20261F),
                  child: Icon(
                    muted ? Icons.volume_off_rounded : Icons.volume_up_rounded,
                    color: Colors.white,
                  ),
                ),
              ),
            ),
            if (widget.showProgress)
              Positioned(
                left: 12,
                right: 12,
                bottom: 8,
                child: VideoProgressIndicator(
                  player,
                  allowScrubbing: true,
                  colors: const VideoProgressColors(
                    playedColor: Color(0xFFE8613D),
                    bufferedColor: Colors.white54,
                    backgroundColor: Colors.black26,
                  ),
                ),
              ),
          ],
        ],
      ),
    );
    if (widget.interactive) {
      content = GestureDetector(
        onTap: () {
          if (player.value.isPlaying) {
            unawaited(player.pause());
            setState(() {});
          } else {
            setState(() => _userActivated = true);
            _SocialVideoPlaybackCoordinator.instance.claim(this);
            unawaited(player.play());
            _markFirstFrameIfReady();
            setState(() {});
          }
        },
        child: content,
      );
    }
    return content;
  }
}

class _SocialCommentsSheet extends StatefulWidget {
  const _SocialCommentsSheet({
    required this.client,
    required this.postId,
    this.realtime,
  });
  final ApiClient client;
  final String postId;
  final _SocialRealtime? realtime;
  @override
  State<_SocialCommentsSheet> createState() => _SocialCommentsSheetState();
}

class _SocialCommentsSheetState extends State<_SocialCommentsSheet> {
  final controller = TextEditingController();
  final focus = FocusNode();
  List<Map<String, dynamic>> comments = [];
  bool loading = true;
  bool sending = false;
  bool loadingMore = false;
  bool hasMore = false;
  String? replyToId;
  String? replyToName;
  String? editingId;
  bool showEmoji = false;
  bool recording = false;
  bool uploadingMedia = false;
  ({String uploadId, String contentType, String name})? pendingMedia;
  final AudioRecorder _recorder = AudioRecorder();
  final AudioPlayer _audioPlayer = AudioPlayer();
  String? _playingCommentMedia;
  static const List<String> _emojiPalette = [
    '😀', '😂', '🥰', '😍', '🤩', '😎', '🤔', '😢',
    '🙏', '👏', '👍', '❤️', '🔥', '✨', '🎉', '💯',
    '🚚', '📦', '🛍️', '🍲', '☕', '🌱', '🛡️', '🤝',
  ];

  StreamSubscription<RealtimeEvent>? _sub;
  @override
  void initState() {
    super.initState();
    _sub = widget.realtime?.stream.listen((event) {
      if (event.type != RealtimeEventType.socialEvent) return;
      final data = event.data;
      final postId = data['postId']?.toString();
      if (postId != widget.postId || !mounted) return;
      final type = data['type']?.toString();
      final myId =
          (widget.client.session?.user['id'] ??
                  widget.client.session?.user['userId'])
              ?.toString();
      final fromMe = myId != null && data['actorUserId']?.toString() == myId;
      if (type == 'comment.created') {
        if (fromMe) return;
        final c = data['comment'];
        if (c is Map) {
          final comment = Map<String, dynamic>.from(c);
          if (comments.any(
            (e) => asMap(e)['id']?.toString() == comment['id']?.toString(),
          )) {
            return;
          }
          setState(() => comments = [...comments, comment]);
        }
      } else if (type == 'comment.updated') {
        if (fromMe) return;
        setState(
          () => comments = comments.map((e) {
            final m = asMap(e);
            if (m['id']?.toString() != data['commentId']?.toString()) return e;
            return {...m, 'body': data['body'], 'editedAt': data['editedAt']};
          }).toList(),
        );
      } else if (type == 'comment.deleted') {
        setState(
          () => comments = comments
              .where(
                (e) =>
                    asMap(e)['id']?.toString() != data['commentId']?.toString(),
              )
              .toList(),
        );
      } else if (type == 'comment.reaction') {
        if (fromMe) return;
        setState(
          () => comments = comments.map((e) {
            final m = asMap(e);
            if (m['id']?.toString() != data['commentId']?.toString()) return e;
            return {...m, 'reactionCount': data['reactionCount']};
          }).toList(),
        );
      }
    });
    unawaited(_load());
  }

  @override
  void dispose() {
    _sub?.cancel();
    _recorder.dispose();
    _audioPlayer.dispose();
    controller.dispose();
    focus.dispose();
    super.dispose();
  }

  Future<void> _load({bool more = false}) async {
    if (more) setState(() => loadingMore = true);
    try {
      final offset = more ? comments.length : 0;
      final result = asMap(
        await widget.client.get(
          '/v1/social/posts/${widget.postId}/comments?limit=50&offset=$offset',
        ),
      );
      final items = asList(result['items']);
      if (mounted) {
        setState(() {
          if (more) {
            comments = [...comments, ...items];
          } else {
            comments = items;
          }
          hasMore = items.length >= 50;
        });
      }
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    } finally {
      if (mounted) {
        setState(() {
          loading = false;
          loadingMore = false;
        });
      }
    }
  }

  Future<void> _openCommentAuthor(Map<String, dynamic> item) async {
    final id = item['authorUserId']?.toString() ?? '';
    if (id.isEmpty) return;
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => _SocialProfileScreen(
          client: widget.client,
          account: {
            'id': id,
            'type': 'user',
            'name': item['authorName'],
            'avatarUrl': item['authorAvatarUrl'],
          },
          onMessage: (account) =>
              _startSocialConversation(context, widget.client, account),
        ),
      ),
    );
  }

  Future<void> _send() async {
    final text = controller.text.trim();
    if ((text.isEmpty && pendingMedia == null) || text.length > 2000 || sending) return;
    setState(() => sending = true);
    try {
      if (editingId != null) {
        await widget.client.patch('/v1/social/comments/$editingId', {
          'body': text,
        });
      } else {
        await widget.client.post('/v1/social/posts/${widget.postId}/comments', {
          'body': text,
          if (replyToId != null) 'parentCommentId': replyToId,
          if (pendingMedia != null) 'mediaUploadIds': [pendingMedia!.uploadId],
        });
      }
      controller.clear();
      setState(() {
        replyToId = null;
        replyToName = null;
        editingId = null;
        pendingMedia = null;
        showEmoji = false;
      });
      await _load();
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    } finally {
      if (mounted) setState(() => sending = false);
    }
  }

  Future<void> _pickCommentImage() async {
    final file = await ImagePicker().pickImage(source: ImageSource.gallery, imageQuality: 85);
    if (file == null) return;
    await _uploadCommentMedia(file);
  }

  Future<void> _pickCommentVideo() async {
    final file = await ImagePicker().pickVideo(source: ImageSource.gallery);
    if (file == null) return;
    await _uploadCommentMedia(file);
  }

  Future<void> _toggleVoice() async {
    if (recording) {
      final path = await _recorder.stop();
      if (mounted) setState(() => recording = false);
      if (path == null) return;
      await _uploadCommentMedia(XFile(path, name: 'voice-note.m4a', mimeType: 'audio/mp4'));
      return;
    }
    final allowed = await _recorder.hasPermission();
    if (!allowed) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Microphone permission is needed for voice comments.')));
      }
      return;
    }
    final path = '${Directory.systemTemp.path}/comment-voice-${DateTime.now().millisecondsSinceEpoch}.m4a';
    await _recorder.start(const RecordConfig(encoder: AudioEncoder.aacLc, bitRate: 96000, sampleRate: 44100), path: path);
    if (mounted) setState(() => recording = true);
  }

  Future<void> _uploadCommentMedia(XFile file) async {
    if (mounted) setState(() => uploadingMedia = true);
    String? uploadId;
    try {
      final bytes = await file.readAsBytes();
      final lower = file.name.toLowerCase();
      final contentType = file.mimeType != null &&
              (file.mimeType!.startsWith('audio/') ||
                  file.mimeType!.startsWith('video/') ||
                  file.mimeType!.startsWith('image/'))
          ? file.mimeType!
          : (lower.endsWith('.png')
              ? 'image/png'
              : lower.endsWith('.webp')
                  ? 'image/webp'
                  : lower.endsWith('.mp4')
                      ? 'video/mp4'
                      : lower.endsWith('.m4a')
                          ? 'audio/mp4'
                          : lower.endsWith('.webm')
                              ? 'video/webm'
                              : lower.endsWith('.ogg')
                                  ? 'audio/ogg'
                                  : lower.endsWith('.wav')
                                      ? 'audio/wav'
                                      : lower.endsWith('.jpg') ||
                                              lower.endsWith('.jpeg')
                                          ? 'image/jpeg'
                                          : 'audio/mpeg');
      final checksum = sha256.convert(bytes).toString();
      final upload = asMap(await widget.client.post('/v1/social/media/uploads', {
        'fileName': file.name,
        'contentType': contentType,
        'sizeBytes': bytes.length,
        'checksumSha256': checksum,
      }));
      uploadId = upload['uploadId']?.toString();
      if (uploadId == null || uploadId.isEmpty) throw Exception('Upload could not start.');
      final chunkSize = (upload['chunkSizeBytes'] as num?)?.toInt() ?? (512 * 1024);
      for (var index = 0, offset = 0; offset < bytes.length; index++, offset += chunkSize) {
        final end = (offset + chunkSize).clamp(0, bytes.length);
        final chunk = bytes.sublist(offset, end);
        await widget.client.put('/v1/social/media/uploads/$uploadId/chunks/$index', {
          'dataBase64': base64Encode(chunk),
          'checksumSha256': sha256.convert(chunk).toString(),
        });
      }
      await widget.client.post('/v1/social/media/uploads/$uploadId/complete', const {});
      if (mounted) setState(() => pendingMedia = (uploadId: uploadId!, contentType: contentType, name: file.name));
    } catch (cause) {
      if (uploadId != null) {
        try { await widget.client.delete('/v1/social/media/uploads/$uploadId'); } catch (_) {}
      }
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    } finally {
      if (mounted) setState(() => uploadingMedia = false);
    }
  }

  void _insertEmoji(String emoji) {
    final text = controller.text;
    final selection = controller.selection;
    final start = selection.start < 0 ? text.length : selection.start;
    final end = selection.end < 0 ? text.length : selection.end;
    final next = text.substring(0, start) + emoji + text.substring(end);
    if (next.length > 2000) return;
    controller.value = TextEditingValue(
      text: next,
      selection: TextSelection.collapsed(offset: start + emoji.length),
    );
  }

  Future<void> _toggleReaction(Map<String, dynamic> item) async {
    final id = item['id']?.toString() ?? '';
    final reacted = item['viewerReacted'] == true;
    final prev = Map<String, dynamic>.from(item);
    setState(() {
      item['viewerReacted'] = !reacted;
      item['reactionCount'] =
          ((item['reactionCount'] as num? ?? 0).toInt() + (reacted ? -1 : 1))
              .clamp(0, 999999);
    });
    try {
      if (reacted) {
        await widget.client.delete('/v1/social/comments/$id/reactions');
      } else {
        await widget.client.post('/v1/social/comments/$id/reactions', const {
          'reaction': 'like',
        });
      }
    } catch (cause) {
      if (mounted) {
        setState(
          () => item
            ..clear()
            ..addAll(prev),
        );
      }
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    }
  }

  Future<void> _deleteComment(Map<String, dynamic> item) async {
    try {
      await widget.client.delete('/v1/social/comments/${item['id']}');
      await _load();
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final myId = widget.client.session?.user['id']?.toString();
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final surface = scheme.surface;
    return Container(
      decoration: BoxDecoration(
        color: surface,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
      ),
      child: Padding(
        padding: EdgeInsets.fromLTRB(
          16,
          8,
          16,
          MediaQuery.viewInsetsOf(context).bottom + 12,
        ),
        child: SizedBox(
          height: MediaQuery.sizeOf(context).height * .72,
          child: Column(
            children: [
              Container(
                width: 42,
                height: 4,
                margin: const EdgeInsets.only(bottom: 10),
                decoration: BoxDecoration(
                  color: scheme.outlineVariant,
                  borderRadius: BorderRadius.circular(999),
                ),
              ),
              Text(
                'Comments',
                style: theme.textTheme.titleLarge
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
              const SizedBox(height: 8),
              Expanded(
              child: loading
                  ? ConnectingLoader(message: 'Loading comments…', onRetry: _load)
                  : comments.isEmpty
                  ? const Center(
                      child: Text('Start a thoughtful conversation.'),
                    )
                  : ListView.builder(
                      itemCount: comments.length + (hasMore ? 1 : 0),
                      itemBuilder: (_, index) {
                        if (index >= comments.length) {
                          return Padding(
                            padding: const EdgeInsets.symmetric(vertical: 8),
                            child: Center(
                              child: TextButton(
                                onPressed: loadingMore
                                    ? null
                                    : () => _load(more: true),
                                child: Text(
                                  loadingMore ? 'Loading...' : 'Load more',
                                ),
                              ),
                            ),
                          );
                        }
                        final item = asMap(comments[index]);
                        final mine =
                            myId != null &&
                            item['authorUserId']?.toString() == myId;
                        final isReply = item['parentCommentId'] != null;
                        return Padding(
                          padding: EdgeInsets.only(
                            left: isReply ? 28 : 0,
                            top: 4,
                            bottom: 4,
                          ),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              SizedBox(
                                width: 48,
                                height: 48,
                                child: InkWell(
                                  customBorder: const CircleBorder(),
                                  onTap: () => _openCommentAuthor(item),
                                  child: Center(
                                    child: _SocialAvatar(
                                      client: widget.client,
                                      url: item['authorAvatarUrl']?.toString(),
                                      name:
                                          item['authorName']?.toString() ??
                                          'Member',
                                      radius: 16,
                                    ),
                                  ),
                                ),
                              ),
                              const SizedBox(width: 10),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Row(
                                      children: [
                                        Expanded(
                                          child: InkWell(
                                            onTap: () =>
                                                _openCommentAuthor(item),
                                            child: Padding(
                                              padding:
                                                  const EdgeInsets.symmetric(
                                                    vertical: 10,
                                                  ),
                                              child: Text(
                                                item['authorName']
                                                        ?.toString() ??
                                                    'Member',
                                                style: const TextStyle(
                                                  fontWeight: FontWeight.w700,
                                                  fontSize: 13,
                                                ),
                                              ),
                                            ),
                                          ),
                                        ),
                                        if (item['editedAt'] != null)
                                          const Text(
                                            'edited ',
                                            style: TextStyle(
                                              color: Color(0xFF8A8F86),
                                              fontSize: 11,
                                            ),
                                          ),
                                        Text(
                                          _timeAgo(
                                            item['createdAt']?.toString(),
                                          ),
                                          style: const TextStyle(
                                            color: Color(0xFF8A8F86),
                                            fontSize: 11,
                                          ),
                                        ),
                                      ],
                                    ),
                                    const SizedBox(height: 2),
                                    Text(item['body']?.toString() ?? ''),
                                    if (item['media'] is List && (item['media'] as List).isNotEmpty)
                                      ...asList(item['media']).map((raw) {
                                        final media = asMap(raw);
                                        final type = media['contentType']?.toString() ?? '';
                                        final url = _socialAbsoluteUrl(media['url']?.toString()) ?? media['url']?.toString() ?? '';
                                        if (type.startsWith('image/')) {
                                          return Padding(
                                            padding: const EdgeInsets.only(top: 6),
                                            child: ClipRRect(
                                              borderRadius: BorderRadius.circular(10),
                                              child: AppNetworkImage(
                                                url: url,
                                                fit: BoxFit.cover,
                                                fallback: const SizedBox(height: 120, child: ColoredBox(color: Color(0xFFEDEAE1))),
                                              ),
                                            ),
                                          );
                                        }
                                        if (type.startsWith('video/')) {
                                          final id =
                                              media['id']?.toString() ?? url;
                                          final active =
                                              _playingCommentMedia == id;
                                          return Padding(
                                            padding: const EdgeInsets.only(
                                                top: 6),
                                            child: ClipRRect(
                                              borderRadius:
                                                  BorderRadius.circular(10),
                                              child: GestureDetector(
                                                onTap: () => setState(() =>
                                                    _playingCommentMedia =
                                                        active ? null : id),
                                                child: _SocialVideo(
                                                  client: widget.client,
                                                  path: url,
                                                  posterUrl: media['thumbnailUrl']?.toString(),
                                                  hlsUrl: media['hlsUrl']?.toString(),
                                                  blurPlaceholderUrl: blurPlaceholderUrlFromMedia(media),
                                                  active: active,
                                                  preload: active,
                                                ),
                                              ),
                                            ),
                                          );
                                        }
                                        final id = media['id']?.toString() ?? url;
                                        final playing = _playingCommentMedia == id;
                                        return Padding(
                                          padding: const EdgeInsets.only(top: 6),
                                          child: InkWell(
                                            onTap: () async {
                                              try {
                                                if (playing) {
                                                  await _audioPlayer.pause();
                                                  if (mounted) setState(() => _playingCommentMedia = null);
                                                } else {
                                                  await _audioPlayer.play(UrlSource(url));
                                                  if (mounted) setState(() => _playingCommentMedia = id);
                                                  _audioPlayer.onPlayerComplete.first.then((_) {
                                                    if (mounted && _playingCommentMedia == id) setState(() => _playingCommentMedia = null);
                                                  });
                                                }
                                              } catch (cause) {
                                                if (!context.mounted) return;
                                                ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(cause.toString())));
                                              }
                                            },
                                            child: Container(
                                              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 8),
                                              decoration: BoxDecoration(
                                                color: const Color(0xFFF4F1E8),
                                                borderRadius: BorderRadius.circular(10),
                                              ),
                                              child: Row(
                                                mainAxisSize: MainAxisSize.min,
                                                children: [
                                                  Icon(playing ? Icons.pause_circle_filled_rounded : Icons.play_circle_fill_rounded, color: const Color(0xFFE8613D)),
                                                  const SizedBox(width: 8),
                                                  Text(type.startsWith('audio/') ? 'Voice note' : 'Media'),
                                                ],
                                              ),
                                            ),
                                          ),
                                        );
                                      }),
                                    const SizedBox(height: 4),
                                    Row(
                                      children: [
                                        GestureDetector(
                                          onTap: () => _toggleReaction(item),
                                          child: Text(
                                            item['viewerReacted'] == true
                                                ? 'Liked ${item['reactionCount'] ?? 0}'
                                                : 'Like ${item['reactionCount'] ?? 0}',
                                            style: TextStyle(
                                              fontSize: 12,
                                              color:
                                                  item['viewerReacted'] == true
                                                  ? const Color(0xFFE8613D)
                                                  : const Color(0xFF68716B),
                                              fontWeight: FontWeight.w600,
                                            ),
                                          ),
                                        ),
                                        const SizedBox(width: 14),
                                        GestureDetector(
                                          onTap: () {
                                            setState(() {
                                              replyToId = item['id']
                                                  ?.toString();
                                              replyToName =
                                                  item['authorName']
                                                      ?.toString() ??
                                                  'Member';
                                              editingId = null;
                                              controller.clear();
                                            });
                                            focus.requestFocus();
                                          },
                                          child: const Text(
                                            'Reply',
                                            style: TextStyle(
                                              fontSize: 12,
                                              color: Color(0xFF68716B),
                                              fontWeight: FontWeight.w600,
                                            ),
                                          ),
                                        ),
                                        if (mine) ...[
                                          const SizedBox(width: 14),
                                          GestureDetector(
                                            onTap: () {
                                              setState(() {
                                                editingId = item['id']
                                                    ?.toString();
                                                replyToId = null;
                                                replyToName = null;
                                                controller.text =
                                                    item['body']?.toString() ??
                                                    '';
                                              });
                                              focus.requestFocus();
                                            },
                                            child: const Text(
                                              'Edit',
                                              style: TextStyle(
                                                fontSize: 12,
                                                color: Color(0xFF68716B),
                                                fontWeight: FontWeight.w600,
                                              ),
                                            ),
                                          ),
                                          const SizedBox(width: 14),
                                          GestureDetector(
                                            onTap: () => _deleteComment(item),
                                            child: const Text(
                                              'Delete',
                                              style: TextStyle(
                                                fontSize: 12,
                                                color: Color(0xFFB4543A),
                                                fontWeight: FontWeight.w600,
                                              ),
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
                        );
                      },
                    ),
            ),
            if (replyToName != null || editingId != null)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        editingId != null
                            ? 'Editing comment'
                            : 'Replying to $replyToName',
                        style: const TextStyle(
                          fontSize: 12,
                          color: Color(0xFF68716B),
                        ),
                      ),
                    ),
                    GestureDetector(
                      onTap: () => setState(() {
                        replyToId = null;
                        replyToName = null;
                        editingId = null;
                        controller.clear();
                      }),
                      child: const Icon(Icons.close, size: 18),
                    ),
                  ],
                ),
              ),
            const SizedBox(height: 8),
            if (showEmoji)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: SizedBox(
                  height: 44,
                  child: ListView.separated(
                    scrollDirection: Axis.horizontal,
                    itemCount: _emojiPalette.length,
                    separatorBuilder: (_, _) => const SizedBox(width: 4),
                    itemBuilder: (_, index) => InkWell(
                      onTap: () => _insertEmoji(_emojiPalette[index]),
                      borderRadius: BorderRadius.circular(10),
                      child: Center(
                        child: Text(
                          _emojiPalette[index],
                          style: const TextStyle(fontSize: 22),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            if (pendingMedia != null || uploadingMedia)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Row(
                  children: [
                    Icon(
                      pendingMedia?.contentType.startsWith('image/') == true
                          ? Icons.image_rounded
                          : Icons.mic_rounded,
                      size: 18,
                      color: const Color(0xFFE8613D),
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        uploadingMedia
                            ? 'Uploading attachment...'
                            : (pendingMedia?.name ?? 'Attachment ready'),
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                    if (!uploadingMedia)
                      IconButton(
                        tooltip: 'Remove attachment',
                        onPressed: () => setState(() => pendingMedia = null),
                        icon: const Icon(Icons.close_rounded, size: 18),
                      ),
                  ],
                ),
              ),
            Container(
              padding: const EdgeInsets.fromLTRB(4, 6, 4, 4),
              decoration: BoxDecoration(
                color: Theme.of(context).colorScheme.surfaceContainerHighest.withValues(alpha: 0.55),
                borderRadius: BorderRadius.circular(18),
                border: Border.all(color: Theme.of(context).colorScheme.outlineVariant.withValues(alpha: 0.7)),
              ),
              child: Row(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                IconButton(
                  tooltip: 'Attach image',
                  onPressed: uploadingMedia || recording ? null : _pickCommentImage,
                  icon: const Icon(Icons.attach_file_rounded),
                ),
                IconButton(
                  tooltip: 'Attach video',
                  onPressed: uploadingMedia || recording ? null : _pickCommentVideo,
                  icon: const Icon(Icons.videocam_outlined),
                ),
                IconButton(
                  tooltip: recording ? 'Stop recording' : 'Record voice',
                  onPressed: uploadingMedia ? null : _toggleVoice,
                  icon: Icon(
                    recording ? Icons.stop_circle_rounded : Icons.mic_none_rounded,
                    color: recording ? const Color(0xFFC62828) : null,
                  ),
                ),
                IconButton(
                  tooltip: 'Emoji',
                  onPressed: () => setState(() => showEmoji = !showEmoji),
                  icon: Icon(
                    showEmoji
                        ? Icons.keyboard_rounded
                        : Icons.emoji_emotions_outlined,
                  ),
                ),
                Expanded(
                  child: TextField(
                    controller: controller,
                    focusNode: focus,
                    maxLength: 2000,
                    minLines: 1,
                    maxLines: 4,
                    decoration: InputDecoration(
                      hintText: replyToName != null
                          ? 'Write a reply...'
                          : 'Write a comment',
                      counterText: '',
                      contentPadding: const EdgeInsets.symmetric(
                        horizontal: 14,
                        vertical: 10,
                      ),
                    ),
                  ),
                ),
                const SizedBox(width: 8),
                ValueListenableBuilder<TextEditingValue>(
                  valueListenable: controller,
                  builder: (context, value, _) => FilledButton.icon(
                    onPressed: (sending || uploadingMedia || (value.text.trim().isEmpty && pendingMedia == null))
                        ? null
                        : _send,
                    style: FilledButton.styleFrom(
                      backgroundColor: const Color(0xFFE8613D),
                      foregroundColor: Colors.white,
                      minimumSize: const Size(0, 44),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(14),
                      ),
                      padding: const EdgeInsets.symmetric(horizontal: 14),
                    ),
                    icon: sending
                        ? const SizedBox(
                            width: 16,
                            height: 16,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: Colors.white,
                            ),
                          )
                        : const Icon(Icons.send_rounded, size: 18),
                    label: Text(editingId != null ? 'Save' : 'Send'),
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
  }

  String _timeAgo(String? raw) {
    final date = DateTime.tryParse(raw ?? '');
    if (date == null) return '';
    final diff = DateTime.now().difference(date.toLocal());
    if (diff.inMinutes < 1) return 'now';
    if (diff.inHours < 1) return '${diff.inMinutes}m';
    if (diff.inDays < 1) return '${diff.inHours}h';
    return '${diff.inDays}d';
  }
}

class _SocialConversationScreen extends StatefulWidget {
  const _SocialConversationScreen({
    required this.client,
    required this.conversation,
  });
  final ApiClient client;
  final Map<String, dynamic> conversation;

  @override
  State<_SocialConversationScreen> createState() =>
      _SocialConversationScreenState();
}

class _SocialConversationScreenState extends State<_SocialConversationScreen> {
  final input = TextEditingController();
  List<Map<String, dynamic>> messages = [];
  bool loading = true;
  bool sending = false;
  String status = 'pending';
  String get id => widget.conversation['id']?.toString() ?? '';

  @override
  void initState() {
    super.initState();
    status = widget.conversation['status']?.toString() ?? 'pending';
    unawaited(_load());
  }

  @override
  void dispose() {
    input.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final result = asMap(
        await widget.client.get(
          '/v1/social/conversations/$id/messages?limit=100',
        ),
      );
      if (mounted) setState(() => messages = asList(result['items']));
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> _respond(String decision) async {
    try {
      final result = asMap(
        await widget.client.post('/v1/social/conversations/$id/respond', {
          'decision': decision,
        }),
      );
      if (mounted) {
        setState(() => status = result['status']?.toString() ?? status);
      }
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    }
  }

  Future<void> _send() async {
    final text = input.text.trim();
    if (text.isEmpty) return;
    setState(() => sending = true);
    try {
      await widget.client.post('/v1/social/conversations/$id/messages', {
        'body': text,
      });
      input.clear();
      await _load();
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    } finally {
      if (mounted) setState(() => sending = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(
        widget.conversation['counterpartName']?.toString() ?? 'Conversation',
      ),
      actions: [IconButton(onPressed: _load, icon: const Icon(Icons.refresh))],
    ),
    body: Column(
      children: [
        if (status == 'pending' && widget.conversation['createdByMe'] != true)
          Material(
            color: const Color(0xFFFFF1E8),
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Row(
                children: [
                  const Expanded(
                    child: Text('Message request · accept to reply'),
                  ),
                  TextButton(
                    onPressed: () => _respond('decline'),
                    child: const Text('Decline'),
                  ),
                  FilledButton(
                    onPressed: () => _respond('accept'),
                    child: const Text('Accept'),
                  ),
                ],
              ),
            ),
          ),
        Expanded(
          child: loading
              ? ConnectingLoader(message: 'Loading messages…', onRetry: _load)
              : messages.isEmpty
              ? const Center(child: Text('Start the conversation.'))
              : ListView.builder(
                  padding: const EdgeInsets.all(12),
                  itemCount: messages.length,
                  itemBuilder: (_, index) {
                    final message = messages[index];
                    final mine =
                        message['senderUserId']?.toString() ==
                        widget.client.session?.user['id']?.toString();
                    return Align(
                      alignment: mine
                          ? Alignment.centerRight
                          : Alignment.centerLeft,
                      child: Container(
                        margin: const EdgeInsets.symmetric(vertical: 4),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 14,
                          vertical: 10,
                        ),
                        constraints: BoxConstraints(
                          maxWidth: MediaQuery.sizeOf(context).width * .78,
                        ),
                        decoration: BoxDecoration(
                          color: mine
                              ? const Color(0xFF27392E)
                              : const Color(0xFFE8E5DB),
                          borderRadius: BorderRadius.circular(18),
                        ),
                        child: Text(
                          message['body']?.toString() ?? '',
                          style: TextStyle(
                            color: mine
                                ? Colors.white
                                : const Color(0xFF20261F),
                          ),
                        ),
                      ),
                    );
                  },
                ),
        ),
        if (status == 'active' || widget.conversation['createdByMe'] == true)
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(12, 6, 12, 10),
              child: Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: input,
                      minLines: 1,
                      maxLines: 4,
                      maxLength: 4000,
                      decoration: const InputDecoration(
                        hintText: 'Write a message',
                        counterText: '',
                      ),
                    ),
                  ),
                  IconButton(
                    onPressed: sending ? null : _send,
                    icon: const Icon(Icons.send_rounded),
                  ),
                ],
              ),
            ),
          ),
      ],
    ),
  );
}

class _ProfilePlaceMapPreview extends StatefulWidget {
  const _ProfilePlaceMapPreview({
    required this.client,
    required this.name,
    required this.latitude,
    required this.longitude,
    this.address,
  });

  final ApiClient client;
  final String name;
  final String? address;
  final double latitude;
  final double longitude;

  @override
  State<_ProfilePlaceMapPreview> createState() => _ProfilePlaceMapPreviewState();
}

class _ProfilePlaceMapPreviewState extends State<_ProfilePlaceMapPreview> {
  String? _styleJson;
  bool _failed = false;
  Brightness? _lastBrightness;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final brightness = Theme.of(context).brightness;
    if (_lastBrightness != brightness) {
      _lastBrightness = brightness;
      unawaited(_loadStyle(brightness));
    }
  }

  Future<void> _loadStyle(Brightness brightness, {bool forceRefresh = false}) async {
    final pref = MapLayerPreference.fromStorage(widget.client.storage.mapLayerMode);
    final styleId = MapStyleCache.effectiveStyleId(pref, brightness);
    try {
      final loaded = await MapStyleCache.loadStyleJson(
        client: widget.client,
        storage: widget.client.storage,
        styleId: styleId,
        forceRefresh: forceRefresh,
      );
      if (!mounted) return;
      setState(() {
        _styleJson = loaded.styleJson;
        _failed = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() => _failed = true);
    }
  }

  void _openFullScreen() {
    unawaited(
      Navigator.of(context).push<void>(
        MaterialPageRoute<void>(
          builder: (_) => AddressMapPickerScreen.viewPlace(
            client: widget.client,
            title: widget.name,
            initialLatitude: widget.latitude,
            initialLongitude: widget.longitude,
            initialAddress: widget.address,
            markers: [
              MapMarkerData(
                id: 'profile-place',
                kind: 'merchant',
                latitude: widget.latitude,
                longitude: widget.longitude,
                label: widget.name,
              ),
            ],
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final l10n = AppLocalizations.of(context);
    final styleJson = _styleJson;
    return ClipRRect(
      borderRadius: BorderRadius.circular(16),
      child: SizedBox(
        height: 156,
        child: _failed
            ? ColoredBox(
                color: theme.colorScheme.surfaceContainerHighest,
                child: Center(
                  child: TextButton.icon(
                    style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                    onPressed: () => unawaited(_loadStyle(theme.brightness, forceRefresh: true)),
                    icon: const Icon(Icons.refresh_rounded, size: 18),
                    label: Text(l10n.mapRetry),
                  ),
                ),
              )
            : styleJson == null
                ? ColoredBox(
                    color: theme.brightness == Brightness.dark
                        ? const Color(0xFF121815)
                        : const Color(0xFFEEF0E8),
                    child: const Center(child: CircularProgressIndicator(strokeWidth: 2)),
                  )
                : Semantics(
                    button: true,
                    label: l10n.mapExpandSemantics,
                    child: GestureDetector(
                      onTap: _openFullScreen,
                      child: Stack(
                        fit: StackFit.expand,
                        children: [
                          IgnorePointer(
                            child: MapLibreMap(
                              styleString: styleJson,
                              initialCameraPosition: CameraPosition(
                                target: LatLng(widget.latitude, widget.longitude),
                                zoom: 14.5,
                              ),
                              compassEnabled: false,
                              rotateGesturesEnabled: false,
                              scrollGesturesEnabled: false,
                              tiltGesturesEnabled: false,
                              zoomGesturesEnabled: false,
                            ),
                          ),
                          const Center(
                            child: Icon(
                              Icons.location_on_rounded,
                              color: Color(0xFFE8613D),
                              size: 36,
                            ),
                          ),
                          Positioned(
                            right: 8,
                            bottom: 8,
                            child: Material(
                              color: theme.colorScheme.surface.withValues(alpha: 0.92),
                              borderRadius: BorderRadius.circular(999),
                              elevation: 2,
                              child: Padding(
                                padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
                                child: Row(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    const Icon(Icons.open_in_full_rounded, size: 14),
                                    const SizedBox(width: 4),
                                    Text(
                                      l10n.mapExpandSemantics,
                                      style: theme.textTheme.labelSmall?.copyWith(fontWeight: FontWeight.w700),
                                    ),
                                  ],
                                ),
                              ),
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

part of '../main.dart';

enum _SocialSection { feed, discover, communities, inbox }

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
    if (context.mounted)
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(cause.toString())));
  }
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

class _SocialScreenState extends State<SocialScreen> {
  _SocialSection section = _SocialSection.feed;
  List<Map<String, dynamic>> posts = [];
  List<Map<String, dynamic>> trending = [];
  List<Map<String, dynamic>> communities = [];
  List<Map<String, dynamic>> conversations = [];
  List<Map<String, dynamic>> followRequests = [];
  Map<String, dynamic> actors = {};
  Map<String, dynamic> discovery = {};
  Map<String, dynamic> discoveryHome = {};
  List<Map<String, dynamic>> nearbyBusinesses = [];
  late final DiscoverySharedData _sharedData;
  late final bool _ownsSharedData;
  bool loading = true;
  bool searching = false;
  String? error;
  String? selectedCommunityId;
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

  @override
  void initState() {
    super.initState();
    _ownsSharedData = widget.sharedData == null;
    _sharedData =
        widget.sharedData ?? DiscoverySharedData.forClient(widget.client);
    _sharedData.addListener(_onDiscoveryDataChanged);
    selectedCommunityId = widget.initialCommunityId;
    if (widget.openInbox) section = _SocialSection.inbox;
    _realtime = _SocialRealtime(widget.client)..connect();
    _realtimeSub = _realtime!.stream.listen((event) {
      if (event.type == RealtimeEventType.socialEvent)
        unawaited(_handleRealtime(event.data));
      if (event.type == RealtimeEventType.reconnected) unawaited(_load());
    });
    unawaited(_load());
  }

  @override
  void dispose() {
    _realtimeSub?.cancel();
    _realtime?.dispose();
    _sharedData.removeListener(_onDiscoveryDataChanged);
    if (_ownsSharedData) _sharedData.dispose();
    _forYouRailController.dispose();
    _nearbyRailController.dispose();
    searchController.dispose();
    super.dispose();
  }

  void _onDiscoveryDataChanged() {
    if (!mounted) return;
    setState(() {
      discoveryHome = _sharedData.home;
      nearbyBusinesses = _sharedData.nearby;
    });
  }

  Future<void> _handleRealtime(Map<String, dynamic> event) async {
    final type = event['type']?.toString();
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
          if (event['likeCount'] != null)
            next['likeCount'] = event['likeCount'];
          if (event['commentCount'] != null)
            next['commentCount'] = event['commentCount'];
          if (event['shareCount'] != null)
            next['shareCount'] = event['shareCount'];
          if (event['repostCount'] != null)
            next['repostCount'] = event['repostCount'];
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
    if (mounted) {
      setState(() {
        loading = first || posts.isEmpty;
        error = null;
      });
    }
    try {
      final communityPath = selectedCommunityId == null
          ? '/v1/social/feed?limit=30'
          : '/v1/social/communities/$selectedCommunityId/posts?limit=30';
      final results = await Future.wait<dynamic>([
        widget.client.get(communityPath),
        widget.client.get('/v1/social/trending?limit=12'),
        widget.client.get('/v1/social/communities?limit=30'),
        widget.client.get('/v1/social/conversations?limit=30'),
        widget.client.get('/v1/social/actors/me'),
        widget.client.get('/v1/social/follow-requests?limit=20'),
        _sharedData
            .loadHome(_sharedData.homePath, refresh: refreshDiscovery)
            .catchError((_) => <String, dynamic>{}),
        _sharedData
            .loadNearby(_sharedData.nearbyPath, refresh: refreshDiscovery)
            .catchError((_) => <String, dynamic>{}),
      ]);
      if (!mounted) return;
      setState(() {
        posts = asList(asMap(results[0])['items']);
        trending = asList(asMap(results[1])['items']);
        communities = asList(asMap(results[2])['items']);
        conversations = asList(asMap(results[3])['items']);
        actors = asMap(results[4]);
        followRequests = asList(asMap(results[5])['items']);
        discoveryHome = asMap(results[6]);
        nearbyBusinesses = asList(asMap(results[7])['items']);
      });
      widget.client.realtime.seedPostStats([...posts, ...trending]);
      if (section == _SocialSection.discover) await _searchPeople();
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> _searchPeople() async {
    setState(() {
      searching = true;
      error = null;
    });
    try {
      final query = Uri.encodeQueryComponent(searchController.text.trim());
      final result = await widget.client.get(
        '/v1/social/discover?limit=15&q=$query',
      );
      if (mounted) setState(() => discovery = asMap(result));
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => searching = false);
    }
  }

  Future<void> _selectSection(int index) async {
    final next = _SocialSection.values[index];
    setState(() => section = next);
    if (next == _SocialSection.discover) await _searchPeople();
    if (next == _SocialSection.inbox || next == _SocialSection.communities) {
      await _load();
    }
  }

  Future<void> openInbox() async {
    await _selectSection(_SocialSection.inbox.index);
  }

  Future<void> openPeopleSearch() async {
    await _selectSection(_SocialSection.discover.index);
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
    final id = account['id']?.toString() ?? '';
    final type = account['type']?.toString() ?? 'user';
    final root = switch (type) {
      'merchant' => '/v1/social/merchants/$id/follow',
      'business' => '/v1/social/businesses/$id/follow',
      _ => '/v1/social/follow/$id',
    };
    try {
      if (account['isFollowing'] == true) {
        await widget.client.delete(root);
      } else {
        await widget.client.post(root);
      }
      await _searchPeople();
      await _load();
    } catch (cause) {
      if (mounted) _showMessage(cause.toString());
    }
  }

  Future<void> _startMessage(Map<String, dynamic> account) async {
    final id = account['id']?.toString() ?? '';
    final type = account['type']?.toString() ?? 'user';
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
    await _load();
  }

  Future<void> _createCommunity() async {
    final name = TextEditingController();
    final slug = TextEditingController();
    final description = TextEditingController();
    var visibility = 'public';
    var ownerIdentity = 'user';
    final owners = <Map<String, String>>[
      {'id': 'user', 'name': 'Create as yourself', 'type': 'user'},
      ...asList(actors['merchants']).map(
        (row) => {
          'id': row['id'].toString(),
          'name': row['name']?.toString() ?? 'Merchant',
          'type': 'merchant',
        },
      ),
      ...asList(actors['businesses']).map(
        (row) => {
          'id': row['id'].toString(),
          'name': row['name']?.toString() ?? 'Organization',
          'type': 'business',
        },
      ),
    ];
    final input = await showDialog<Map<String, String>>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          title: const Text('Create a community'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextField(
                  controller: name,
                  maxLength: 80,
                  decoration: const InputDecoration(
                    labelText: 'Community name',
                  ),
                ),
                TextField(
                  controller: slug,
                  maxLength: 60,
                  decoration: const InputDecoration(
                    labelText: 'URL name (lowercase, hyphens)',
                  ),
                ),
                TextField(
                  controller: description,
                  maxLength: 1200,
                  maxLines: 3,
                  decoration: const InputDecoration(
                    labelText: 'What brings people together?',
                  ),
                ),
                DropdownButtonFormField<String>(
                  initialValue: ownerIdentity,
                  decoration: const InputDecoration(
                    labelText: 'Community owner',
                  ),
                  items: owners
                      .map(
                        (owner) => DropdownMenuItem(
                          value: owner['id'],
                          child: Text(owner['name'] ?? 'Account'),
                        ),
                      )
                      .toList(),
                  onChanged: (value) =>
                      setDialogState(() => ownerIdentity = value ?? 'user'),
                ),
                DropdownButtonFormField<String>(
                  initialValue: visibility,
                  decoration: const InputDecoration(labelText: 'Who can join'),
                  items: const [
                    DropdownMenuItem(value: 'public', child: Text('Public')),
                    DropdownMenuItem(
                      value: 'private',
                      child: Text('Private · approval required'),
                    ),
                  ],
                  onChanged: (value) =>
                      setDialogState(() => visibility = value ?? 'public'),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () {
                final owner = owners.firstWhere(
                  (item) => item['id'] == ownerIdentity,
                );
                Navigator.pop(dialogContext, {
                  'name': name.text.trim(),
                  'slug': slug.text.trim().toLowerCase(),
                  'description': description.text.trim(),
                  'visibility': visibility,
                  if (owner['type'] == 'merchant') 'merchantId': owner['id']!,
                  if (owner['type'] == 'business')
                    'businessAccountId': owner['id']!,
                });
              },
              child: const Text('Create'),
            ),
          ],
        ),
      ),
    );
    name.dispose();
    slug.dispose();
    description.dispose();
    if (input == null) return;
    try {
      await widget.client.post('/v1/social/communities', input);
      await _load();
      if (mounted) _showMessage('Community created.');
    } catch (cause) {
      if (mounted) _showMessage(cause.toString());
    }
  }

  Future<void> _joinCommunity(Map<String, dynamic> community) async {
    try {
      final id = community['id'];
      await widget.client.post('/v1/social/communities/$id/join');
      await _load();
    } catch (cause) {
      if (mounted) _showMessage(cause.toString());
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
    final selectedIndex = section.index;
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 4, 12, 2),
          child: ValueListenableBuilder<int>(
            valueListenable: widget.client.realtime.unreadMessages,
            builder: (context, unreadMessages, _) => FloatingCategoryBar(
              semanticsLabel: 'Social sections',
              selectedIndex: selectedIndex,
              onSelected: (value) => unawaited(_selectSection(value)),
              items: [
                FloatingBarItem(
                  icon: Icons.dynamic_feed_outlined,
                  selectedIcon: Icons.dynamic_feed,
                  label: 'Feed',
                ),
                FloatingBarItem(
                  icon: Icons.travel_explore_outlined,
                  selectedIcon: Icons.travel_explore,
                  label: 'Discover',
                ),
                FloatingBarItem(
                  icon: Icons.groups_outlined,
                  selectedIcon: Icons.groups_rounded,
                  label: 'Communities',
                ),
                FloatingBarItem(
                  icon: Icons.mark_unread_chat_alt_outlined,
                  selectedIcon: Icons.mark_unread_chat_alt,
                  label: 'Messages',
                  badge: unreadMessages > 0
                      ? (unreadMessages > 99 ? '99+' : '$unreadMessages')
                      : null,
                ),
              ],
            ),
          ),
        ),
        if (error != null)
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
        Expanded(child: _sectionBody()),
      ],
    );
  }

  Widget _sectionBody() {
    if (loading && posts.isEmpty && discovery.isEmpty) {
      return const Center(child: CircularProgressIndicator());
    }
    return switch (section) {
      _SocialSection.feed => _feedBody(),
      _SocialSection.discover => _discoverBody(),
      _SocialSection.communities => _communitiesBody(),
      _SocialSection.inbox => _inboxBody(),
    };
  }

  Widget _feedBody() => RefreshIndicator(
    onRefresh: () => _load(refreshDiscovery: true),
    child: ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 22),
      children: [
        if (selectedCommunityId == null) _discoveryRails(),
        if (selectedCommunityId != null) _communityFilterHeader(),
        if (followRequests.isNotEmpty) _followRequestsCard(),
        if (selectedCommunityId == null && trending.isNotEmpty)
          _trendingStrip(),
        if (posts.isEmpty)
          _emptyState(
            'Your feed is ready for new stories.',
            'Follow people and businesses or publish your first update.',
            Icons.auto_awesome_outlined,
          ),
        ...posts.map(
          (post) => _SocialPostCard(
            key: ValueKey(post['id']),
            client: widget.client,
            post: post,
            onChanged: _load,
            onMessage: _startMessage,
            onNotice: _showMessage,
            realtime: _realtime,
          ),
        ),
      ],
    ),
  );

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
          height: 184,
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
                        isFavorite: widget.client.storage.favoriteMerchantIds
                            .contains(entry['id']?.toString()),
                        onFavoriteToggle: () => _toggleDiscoveryFavorite(
                          entry['id']?.toString() ?? '',
                        ),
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
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: ListTile(
        contentPadding: const EdgeInsets.symmetric(horizontal: 4),
        leading: const Icon(Icons.groups_rounded),
        title: Text(name, style: const TextStyle(fontWeight: FontWeight.w700)),
        subtitle: const Text('Community discussion'),
        trailing: IconButton(
          tooltip: 'Back to your feed',
          onPressed: () {
            setState(() => selectedCommunityId = null);
            unawaited(_load());
          },
          icon: const Icon(Icons.close),
        ),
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
    onRefresh: _searchPeople,
    child: ListView(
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
              icon: searching
                  ? const SizedBox.square(
                      dimension: 18,
                      child: CircularProgressIndicator(strokeWidth: 2),
                    )
                  : const Icon(Icons.arrow_forward_rounded),
            ),
          ),
        ),
        const SizedBox(height: 16),
        ..._discoveryGroup(
          'People',
          asList(discovery['users']),
          Icons.person_outline_rounded,
        ),
        ..._discoveryGroup(
          'Merchants',
          asList(discovery['merchants']),
          Icons.storefront_outlined,
        ),
        ..._discoveryGroup(
          'Organizations',
          asList(discovery['businesses']),
          Icons.apartment_rounded,
        ),
        if (asList(discovery['users']).isEmpty &&
            asList(discovery['merchants']).isEmpty &&
            asList(discovery['businesses']).isEmpty &&
            !searching)
          _emptyState(
            'No accounts found',
            'Try a different name or handle.',
            Icons.search_off_rounded,
          ),
      ],
    ),
  );

  List<Widget> _discoveryGroup(
    String title,
    List<Map<String, dynamic>> items,
    IconData icon,
  ) {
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
      ...items.map(
        (account) => Column(
          children: [
            ListTile(
              contentPadding: EdgeInsets.zero,
              leading: CircleAvatar(
                backgroundColor: const Color(0xFFE8E5DB),
                child: Icon(icon, color: const Color(0xFF20261F)),
              ),
              title: Text(
                account['name']?.toString() ?? 'Account',
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: const TextStyle(fontWeight: FontWeight.w600),
              ),
              subtitle: Text(
                '@${account['handle'] ?? title.toLowerCase()} · ${account['followerCount'] ?? 0} followers',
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
                    onPressed: account['followStatus'] == 'pending'
                        ? null
                        : () => _follow(account),
                    child: Text(
                      account['followStatus'] == 'pending'
                          ? 'Requested'
                          : account['isFollowing'] == true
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
        ),
      ),
      const SizedBox(height: 12),
    ];
  }

  Widget _communitiesBody() => RefreshIndicator(
    onRefresh: () => _load(),
    child: ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
      children: [
        Row(
          children: [
            Expanded(
              child: Text(
                'Find your people',
                style: Theme.of(context).textTheme.titleLarge
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
            ),
            FilledButton.icon(
              onPressed: _createCommunity,
              icon: const Icon(Icons.add),
              label: const Text('Create'),
            ),
          ],
        ),
        const SizedBox(height: 4),
        const Text(
          'Join public circles or request access to private communities.',
        ),
        const SizedBox(height: 12),
        if (communities.isEmpty)
          _emptyState(
            'Communities are just getting started',
            'Create an interest group for your neighborhood, hobby, or business.',
            Icons.groups_outlined,
          ),
        ...communities.map((community) {
          final joined = community['membershipStatus'] == 'active';
          final pending = community['membershipStatus'] == 'pending';
          final accountId = widget.client.session?.user['id']?.toString();
          final managedMerchantIds = asList(actors['merchants'])
              .map((row) => row['id']?.toString())
              .toSet();
          final managedBusinessIds = asList(actors['businesses'])
              .map((row) => row['id']?.toString())
              .toSet();
          final canManage =
              community['ownerUserId']?.toString() == accountId ||
              managedMerchantIds.contains(
                community['ownerMerchantId']?.toString(),
              ) ||
              managedBusinessIds.contains(
                community['ownerBusinessAccountId']?.toString(),
              );
          return Padding(
            padding: const EdgeInsets.symmetric(vertical: 10),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    const Icon(Icons.groups_rounded, size: 20),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        community['name']?.toString() ?? '',
                        style: const TextStyle(
                          fontWeight: FontWeight.w800,
                          fontSize: 16,
                        ),
                      ),
                    ),
                    Icon(
                      community['visibility'] == 'private'
                          ? Icons.lock_outline
                          : Icons.public,
                      size: 18,
                      color: const Color(0xFF7A8379),
                    ),
                  ],
                ),
                const SizedBox(height: 6),
                Text(
                  community['description']?.toString() ?? '',
                  style: const TextStyle(
                    color: Color(0xFF5F6A62),
                    height: 1.35,
                  ),
                ),
                const SizedBox(height: 8),
                Row(
                  children: [
                    Text(
                      '${community['memberCount'] ?? 0} members',
                      style: const TextStyle(
                        color: Color(0xFF68716B),
                        fontSize: 13,
                      ),
                    ),
                    const Spacer(),
                    if (canManage)
                      TextButton.icon(
                        onPressed: () => _manageCommunityRequests(community),
                        icon: const Icon(Icons.how_to_reg_outlined),
                        label: const Text('Requests'),
                      ),
                    if (joined)
                      OutlinedButton.icon(
                        onPressed: () {
                          setState(() {
                            selectedCommunityId = community['id']?.toString();
                            section = _SocialSection.feed;
                          });
                          unawaited(_load());
                        },
                        icon: const Icon(Icons.forum_outlined),
                        label: const Text('Open'),
                      )
                    else if (pending)
                      const Text(
                        'Request pending',
                        style: TextStyle(color: Color(0xFF68716B)),
                      )
                    else
                      FilledButton(
                        onPressed: () => _joinCommunity(community),
                        child: Text(
                          community['visibility'] == 'private'
                              ? 'Request to join'
                              : 'Join',
                        ),
                      ),
                  ],
                ),
                const SizedBox(height: 10),
                const Divider(height: 1),
              ],
            ),
          );
        }),
      ],
    ),
  );

  Widget _inboxBody() => RefreshIndicator(
    onRefresh: () => _load(),
    child: ListView(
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
  late final handle = TextEditingController(
    text: widget.profile['handle']?.toString() ?? '',
  );
  late final bio = TextEditingController(
    text: widget.profile['bio']?.toString() ?? '',
  );
  late String visibility = widget.profile['visibility']?.toString() ?? 'public';
  bool busy = false;

  @override
  void dispose() {
    handle.dispose();
    bio.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    setState(() => busy = true);
    try {
      await widget.client.post('/v1/social/profile', {
        'handle': handle.text.trim().isEmpty ? null : handle.text.trim(),
        'bio': bio.text.trim(),
        'visibility': visibility,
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
            'Your profile',
            style: Theme.of(context).textTheme.titleLarge
                ?.copyWith(fontWeight: FontWeight.w800),
          ),
          const SizedBox(height: 14),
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

class _SocialProfileScreenState extends State<_SocialProfileScreen> {
  Map<String, dynamic> profile = {};
  List<Map<String, dynamic>> posts = [];
  bool loading = true;
  String? error;

  String get id => widget.account['id']?.toString() ?? '';
  String get type => widget.account['type']?.toString() ?? 'user';
  String get profilePath => type == 'merchant'
      ? '/v1/social/merchants/$id/profile'
      : type == 'business'
      ? '/v1/social/businesses/$id/profile'
      : '/v1/social/profiles/$id';
  String get postsPath => type == 'merchant'
      ? '/v1/social/merchants/$id/posts?limit=30'
      : type == 'business'
      ? '/v1/social/businesses/$id/posts?limit=30'
      : '/v1/social/profiles/$id/posts?limit=30';

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final results = await Future.wait<dynamic>([
        widget.client.get(profilePath),
        widget.client.get(postsPath),
      ]);
      if (!mounted) return;
      setState(() {
        profile = asMap(results[0]);
        posts = asList(asMap(results[1])['items']);
      });
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> _toggleFollow() async {
    final path = type == 'merchant'
        ? '/v1/social/merchants/$id/follow'
        : type == 'business'
        ? '/v1/social/businesses/$id/follow'
        : '/v1/social/follow/$id';
    try {
      if (profile['isFollowing'] == true) {
        await widget.client.delete(path);
      } else {
        await widget.client.post(path);
      }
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
    final name =
        profile['displayName']?.toString() ??
        widget.account['name']?.toString() ??
        'Profile';
    final isPrivate = profile['visibility'] == 'private';
    final waiting = profile['followStatus'] == 'pending';
    final canView =
        profile['canViewContent'] != false &&
        !(isPrivate && profile['isFollowing'] != true);
    return Scaffold(
      appBar: AppBar(
        title: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis),
        actions: [
          IconButton(onPressed: _load, icon: const Icon(Icons.refresh)),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: _load,
        child: ListView(
          padding: const EdgeInsets.all(16),
          children: [
            Container(
              padding: const EdgeInsets.all(18),
              decoration: BoxDecoration(
                gradient: const LinearGradient(
                  colors: [Color(0xFF27392E), Color(0xFF20261F)],
                ),
                borderRadius: BorderRadius.circular(22),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    children: [
                      CircleAvatar(
                        radius: 28,
                        backgroundColor: const Color(0xFFE8613D),
                        child: Text(
                          name.characters.first.toUpperCase(),
                          style: const TextStyle(
                            color: Colors.white,
                            fontWeight: FontWeight.w900,
                          ),
                        ),
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              name,
                              style: const TextStyle(
                                color: Colors.white,
                                fontSize: 19,
                                fontWeight: FontWeight.w800,
                              ),
                            ),
                            Text(
                              profile['handle'] == null
                                  ? type
                                  : '@${profile['handle']}',
                              style: const TextStyle(color: Colors.white70),
                            ),
                          ],
                        ),
                      ),
                      Icon(
                        isPrivate ? Icons.lock_outline : Icons.public,
                        color: Colors.white70,
                      ),
                    ],
                  ),
                  if ((profile['bio'] ?? profile['description'])
                          ?.toString()
                          .isNotEmpty ==
                      true)
                    Padding(
                      padding: const EdgeInsets.only(top: 12),
                      child: Text(
                        (profile['bio'] ?? profile['description']).toString(),
                        style: const TextStyle(color: Colors.white),
                      ),
                    ),
                  const SizedBox(height: 12),
                  Text(
                    '${profile['followerCount'] ?? 0} followers · ${profile['postCount'] ?? 0} posts',
                    style: const TextStyle(color: Colors.white70),
                  ),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Expanded(
                        child: FilledButton.tonal(
                          onPressed: waiting ? null : _toggleFollow,
                          child: Text(
                            waiting
                                ? 'Request pending'
                                : profile['isFollowing'] == true
                                ? 'Following'
                                : 'Follow',
                          ),
                        ),
                      ),
                      const SizedBox(width: 8),
                      Expanded(
                        child: OutlinedButton.icon(
                          onPressed: () => widget.onMessage({
                            'id': id,
                            'type': type,
                            'name': name,
                          }),
                          icon: const Icon(Icons.chat_bubble_outline_rounded),
                          label: const Text('Message'),
                        ),
                      ),
                    ],
                  ),
                ],
              ),
            ),
            const SizedBox(height: 14),
            if (error != null)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.error_outline),
                title: Text(error!),
              ),
            if (loading && posts.isEmpty)
              const Padding(
                padding: EdgeInsets.all(30),
                child: Center(child: CircularProgressIndicator()),
              ),
            if (!canView)
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.lock_outline),
                title: const Text('This profile is private'),
                subtitle: Text(
                  waiting ? 'Your follow request is waiting for approval.' : 'Follow this account and wait for approval to see posts.',
                ),
              ),
            if (canView && posts.isEmpty && !loading)
              const Padding(
                padding: EdgeInsets.symmetric(vertical: 30),
                child: Center(child: Text('No updates have been shared yet.')),
              ),
            if (canView)
              ...posts.map(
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
      ),
    );
  }
}

class _PickedSocialMedia {
  const _PickedSocialMedia({
    required this.file,
    required this.contentType,
    required this.sizeBytes,
  });
  final XFile file;
  final String contentType;
  final int sizeBytes;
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
  String? progress;

  @override
  void dispose() {
    body.dispose();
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

  Future<void> _addImage() async {
    if (media.length >= 5) return;
    final file = await picker.pickImage(
      source: ImageSource.gallery,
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

  Future<void> _addFile(XFile file, String fallbackType) async {
    final type = file.mimeType?.toLowerCase() ?? fallbackType;
    final isVideo = type.startsWith('video/');
    final maximum = isVideo ? 25 * 1024 * 1024 : 8 * 1024 * 1024;
    final length = await file.length();
    if (length < 1 || length > maximum) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              isVideo
                  ? 'Video must be 25 MB or smaller.'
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
    }.contains(type)) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Choose a JPEG, PNG, WebP, MP4, or WebM file.'),
          ),
        );
      }
      return;
    }
    if (mounted) {
      setState(
        () => media.add(
          _PickedSocialMedia(file: file, contentType: type, sizeBytes: length),
        ),
      );
    }
  }

  Future<String> _upload(_PickedSocialMedia item, int index) async {
    final bytes = await item.file.readAsBytes();
    final started = asMap(
      await widget.client.post('/v1/social/media/uploads', {
        'fileName': item.file.name,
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
    if (text.isEmpty && media.isEmpty) return;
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
            onChanged: busy
                ? null
                : (value) => setState(() => identity = value ?? 'user'),
          ),
          const SizedBox(height: 10),
          TextField(
            controller: body,
            maxLength: 2000,
            maxLines: 5,
            minLines: 3,
            decoration: const InputDecoration(
              hintText: 'What would you like to share?',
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
          if (media.isNotEmpty) ...[
            const SizedBox(height: 10),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: media
                  .asMap()
                  .entries
                  .map(
                    (entry) => InputChip(
                      avatar: Icon(
                        entry.value.contentType.startsWith('video/')
                            ? Icons.videocam_outlined
                            : Icons.image_outlined,
                        size: 18,
                      ),
                      label: Text(
                        entry.value.file.name,
                        overflow: TextOverflow.ellipsis,
                      ),
                      onDeleted: busy
                          ? null
                          : () => setState(() => media.removeAt(entry.key)),
                    ),
                  )
                  .toList(),
            ),
          ],
          const SizedBox(height: 10),
          Wrap(
            spacing: 8,
            children: [
              OutlinedButton.icon(
                onPressed: busy || media.length >= 5 ? null : _addImage,
                icon: const Icon(Icons.add_photo_alternate_outlined),
                label: const Text('Photo'),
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
            ],
          ),
          if (progress != null)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Text(
                progress!,
                style: const TextStyle(color: Color(0xFF68716B)),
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
        ? const Center(child: CircularProgressIndicator())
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
  const MySocialProfileScreen({super.key, required this.client});
  final ApiClient client;

  @override
  State<MySocialProfileScreen> createState() => _MySocialProfileScreenState();
}

class _MySocialProfileScreenState extends State<MySocialProfileScreen>
    with SingleTickerProviderStateMixin {
  late final TabController tabs = TabController(length: 4, vsync: this)
    ..addListener(_onTabChanged);
  Map<String, dynamic> profile = {};
  List<Map<String, dynamic>> posts = [];
  List<Map<String, dynamic>> savedPosts = [];
  bool loading = true;
  bool loadingSaved = false;
  bool savedLoaded = false;
  String? error;

  String get _userId =>
      (widget.client.session?.user['id'] ??
              widget.client.session?.user['userId'])
          ?.toString() ??
      '';

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void dispose() {
    tabs.removeListener(_onTabChanged);
    tabs.dispose();
    super.dispose();
  }

  void _onTabChanged() {
    if (tabs.index == 2 && !loadingSaved && !savedLoaded)
      unawaited(_loadSaved());
  }

  Future<void> _load() async {
    if (mounted)
      setState(() {
        loading = true;
        error = null;
      });
    try {
      final results = await Future.wait<dynamic>([
        widget.client.get('/v1/social/profile/me'),
        widget.client.get('/v1/social/profiles/$_userId/posts?limit=50'),
      ]);
      if (!mounted) return;
      setState(() {
        profile = asMap(results[0]);
        posts = asList(asMap(results[1])['items']);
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
      if (mounted)
        setState(() {
          savedPosts = asList(result['items']);
          savedLoaded = true;
        });
    } catch (cause) {
      if (mounted)
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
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

  Future<void> _openPost(Map<String, dynamic> post) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => _SocialPostDetailScreen(
          client: widget.client,
          post: post,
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
    } catch (cause) {
      if (mounted)
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
    }
  }

  List<Map<String, dynamic>> _postsFor(int index) {
    if (index == 1)
      return posts
          .where((post) => asList(asMap(post)['media']).isNotEmpty)
          .toList();
    if (index == 2) return savedPosts;
    if (index == 3)
      return posts
          .where((post) => asMap(post)['visibility'] == 'private')
          .toList();
    return posts;
  }

  Widget _grid(int index) {
    final isLoading = index == 2 ? loadingSaved : loading;
    final items = _postsFor(index);
    if (isLoading) return const Center(child: CircularProgressIndicator());
    if (error != null && index != 2) return Center(child: Text(error!));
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
        final isVideo = (firstMedia['contentType']?.toString() ?? '')
            .startsWith('video/');
        return GestureDetector(
          onTap: () => _openPost(post),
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
                _SocialGridVideoThumb(
                  client: widget.client,
                  path: firstMedia['url']?.toString() ?? '',
                )
              else
                _SocialImage(
                  client: widget.client,
                  path: firstMedia['url']?.toString() ?? '',
                  height: 220,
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
    final url = profile['avatarUrl']?.toString();
    if (url != null && url.startsWith('/')) {
      return ClipOval(
        child: SizedBox.square(
          dimension: radius * 2,
          child: _SocialImage(
            client: widget.client,
            path: url,
            height: radius * 2,
          ),
        ),
      );
    }
    return CircleAvatar(
      radius: radius,
      backgroundColor: const Color(0xFFE8613D),
      backgroundImage: url != null && url.startsWith('http')
          ? NetworkImage(url)
          : null,
      child: url == null || !url.startsWith('http')
          ? Text(
              name.isEmpty ? 'Y' : name.characters.first.toUpperCase(),
              style: const TextStyle(
                color: Colors.white,
                fontSize: 26,
                fontWeight: FontWeight.w900,
              ),
            )
          : null,
    );
  }

  @override
  Widget build(BuildContext context) {
    final name = profile['displayName']?.toString().trim().isNotEmpty == true
        ? profile['displayName'].toString()
        : 'Your profile';
    return Scaffold(
      appBar: AppBar(title: const Text('My Profile')),
      body: Column(
        children: [
          Stack(
            clipBehavior: Clip.none,
            children: [
              Container(
                height: 112,
                decoration: const BoxDecoration(
                  gradient: LinearGradient(
                    colors: [Color(0xFF344E3F), Color(0xFF18251F)],
                  ),
                ),
                child: const Align(
                  alignment: Alignment.topRight,
                  child: Padding(
                    padding: EdgeInsets.all(16),
                    child: Icon(
                      Icons.auto_awesome_rounded,
                      color: Colors.white24,
                      size: 48,
                    ),
                  ),
                ),
              ),
              Positioned(
                left: 18,
                bottom: -42,
                child: Container(
                  padding: const EdgeInsets.all(4),
                  decoration: const BoxDecoration(
                    color: Colors.white,
                    shape: BoxShape.circle,
                  ),
                  child: _avatar(name),
                ),
              ),
            ],
          ),
          const SizedBox(height: 46),
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 18),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            name,
                            style: Theme.of(context).textTheme.titleLarge
                                ?.copyWith(fontWeight: FontWeight.w900),
                          ),
                          if ((profile['handle']?.toString() ?? '').isNotEmpty)
                            Text(
                              '@${profile['handle']}',
                              style: const TextStyle(color: Color(0xFF68716B)),
                            ),
                        ],
                      ),
                    ),
                    OutlinedButton.icon(
                      onPressed: _editProfile,
                      icon: const Icon(Icons.edit_outlined, size: 17),
                      label: const Text('Edit profile'),
                    ),
                  ],
                ),
                if ((profile['bio']?.toString() ?? '').trim().isNotEmpty) ...[
                  const SizedBox(height: 7),
                  Text(
                    profile['bio'].toString(),
                    maxLines: 3,
                    overflow: TextOverflow.ellipsis,
                  ),
                ],
                const SizedBox(height: 12),
                Row(
                  children: [
                    Text(
                      '${posts.length} posts',
                      style: const TextStyle(fontWeight: FontWeight.w700),
                    ),
                    const SizedBox(width: 18),
                    Text(
                      '${profile['followerCount'] ?? 0} followers',
                      style: const TextStyle(fontWeight: FontWeight.w700),
                    ),
                    const SizedBox(width: 18),
                    Text(
                      '${profile['followingCount'] ?? 0} following',
                      style: const TextStyle(fontWeight: FontWeight.w700),
                    ),
                  ],
                ),
                const SizedBox(height: 10),
              ],
            ),
          ),
          TabBar(
            controller: tabs,
            isScrollable: false,
            labelColor: Theme.of(context).colorScheme.primary,
            tabs: const [
              Tab(text: 'Posts'),
              Tab(text: 'Media'),
              Tab(text: 'Saved'),
              Tab(text: 'Private'),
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

class _SocialGridVideoThumb extends StatefulWidget {
  const _SocialGridVideoThumb({required this.client, required this.path});
  final ApiClient client;
  final String path;

  @override
  State<_SocialGridVideoThumb> createState() => _SocialGridVideoThumbState();
}

class _SocialGridVideoThumbState extends State<_SocialGridVideoThumb> {
  VideoPlayerController? controller;

  @override
  void initState() {
    super.initState();
    final token = widget.client.accessToken;
    final headers = token == null
        ? <String, String>{}
        : {'Authorization': 'Bearer $token'};
    final video = VideoPlayerController.networkUrl(
      Uri.parse('$apiBaseUrl${widget.path}'),
      httpHeaders: headers,
    );
    controller = video;
    video
        .initialize()
        .then((_) {
          if (mounted) setState(() {});
        })
        .catchError((_) {});
  }

  @override
  void dispose() {
    controller?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final video = controller;
    if (video == null || !video.value.isInitialized)
      return Container(color: const Color(0xFF20261F));
    return Stack(
      fit: StackFit.expand,
      children: [
        FittedBox(
          fit: BoxFit.cover,
          child: SizedBox(
            width: video.value.size.width,
            height: video.value.size.height,
            child: VideoPlayer(video),
          ),
        ),
        Container(color: Colors.black12),
      ],
    );
  }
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

  @override
  void dispose() {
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

  Future<void> _openComments(BuildContext context) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: Colors.transparent,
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
          if (mounted)
            setState(() {
              post['viewerReposted'] = false;
              post['repostCount'] =
                  ((post['repostCount'] as num? ?? 0).toInt() - 1).clamp(
                    0,
                    999999,
                  );
            });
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
          if (mounted)
            setState(() {
              post['viewerReposted'] = true;
              post['repostCount'] =
                  (post['repostCount'] as num? ?? 0).toInt() + 1;
            });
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
        if (mounted)
          setState(
            () => post['shareCount'] =
                (post['shareCount'] as num? ?? 0).toInt() + 1,
          );
        onNotice('Link copied.');
        return;
      }
      await client.post('/v1/social/posts/$postId/share', const {
        'channel': 'external',
      });
      if (mounted)
        setState(
          () => post['shareCount'] =
              (post['shareCount'] as num? ?? 0).toInt() + 1,
        );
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
      if (mounted)
        setState(() {
          post['body'] = result['body'] ?? text;
          post['editedAt'] = result['editedAt'];
        });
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
      if (mounted)
        setState(() => post['visibility'] = result['visibility'] ?? next);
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
    final date = DateTime.tryParse(post['createdAt']?.toString() ?? '');
    return Padding(
      padding: const EdgeInsets.only(bottom: 4),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: CircleAvatar(
              backgroundColor: const Color(0xFFE8613D),
              child: Text(
                authorName.characters.first.toUpperCase(),
                style: const TextStyle(
                  color: Colors.white,
                  fontWeight: FontWeight.w800,
                ),
              ),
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
            trailing: PopupMenuButton<String>(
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
                    final authorUserId = post['authorUserId']?.toString();
                    if (authorUserId != null) {
                      await client.post('/v1/social/blocks/$authorUserId');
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
                  const PopupMenuItem(value: 'edit', child: Text('Edit post')),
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
                  const PopupMenuItem(value: 'copy', child: Text('Copy link')),
                if (!own)
                  const PopupMenuItem(value: 'report', child: Text('Report')),
                if (!own)
                  const PopupMenuItem(
                    value: 'block',
                    child: Text('Block account'),
                  ),
              ],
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
            _SocialMediaCollage(client: client, media: media),
          if (asMap(post['repostOf']).isNotEmpty)
            _RepostPreview(
              client: client,
              original: asMap(post['repostOf']),
              onTap: () => _openComments(context),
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
                            style: const TextStyle(fontWeight: FontWeight.w800),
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
                        ? Container(
                            color: const Color(0xFF1F261E),
                            child: const Center(
                              child: Icon(
                                Icons.play_circle_fill_rounded,
                                color: Colors.white,
                                size: 42,
                              ),
                            ),
                          )
                        : _SocialImage(
                            client: client,
                            path: item['url']?.toString() ?? '',
                            height: height,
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
      return AspectRatio(
        aspectRatio: 4 / 5,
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

class _SocialImage extends StatefulWidget {
  const _SocialImage({required this.client, required this.path, this.height});
  final ApiClient client;
  final String path;
  final double? height;
  @override
  State<_SocialImage> createState() => _SocialImageState();
}

class _SocialImageState extends State<_SocialImage> {
  late Future<Uint8List> bytes;
  @override
  void initState() {
    super.initState();
    bytes = widget.client.getBytes(widget.path);
  }

  @override
  Widget build(BuildContext context) {
    return FutureBuilder<Uint8List>(
      future: bytes,
      builder: (context, snapshot) {
        if (snapshot.hasError)
          return Container(
            height: widget.height ?? 180,
            color: const Color(0xFFF2F2EF),
            child: const Center(child: Icon(Icons.broken_image_outlined)),
          );
        if (!snapshot.hasData)
          return Container(
            height: widget.height ?? 220,
            color: const Color(0xFFF2F2EF),
            child: const Center(
              child: CircularProgressIndicator(strokeWidth: 2),
            ),
          );
        return Image.memory(
          snapshot.data!,
          fit: BoxFit.cover,
          width: double.infinity,
          height: widget.height,
          errorBuilder: (_, _, _) => Container(
            height: widget.height ?? 180,
            color: const Color(0xFFF2F2EF),
            child: const Center(child: Icon(Icons.broken_image_outlined)),
          ),
        );
      },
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

class _SocialMediaViewerState extends State<_SocialMediaViewer> {
  late final PageController controller = PageController(
    initialPage: widget.initialIndex,
  );
  late int index = widget.initialIndex;
  @override
  void dispose() {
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
          if (type.startsWith('video/'))
            return Center(
              child: _SocialVideo(client: widget.client, path: path),
            );
          return InteractiveViewer(
            child: Center(
              child: _SocialImage(
                client: widget.client,
                path: path,
                height: null,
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
  });
  final ApiClient client;
  final Map<String, dynamic> original;
  final VoidCallback onTap;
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
            Text(
              original['authorName']?.toString() ?? 'Original post',
              style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 13),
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
                    child: _SocialImage(
                      client: client,
                      path: asMap(media.first)['url']?.toString() ?? '',
                      height: 140,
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

class _SocialMediaTile extends StatefulWidget {
  const _SocialMediaTile({required this.client, required this.media});
  final ApiClient client;
  final Map<String, dynamic> media;

  @override
  State<_SocialMediaTile> createState() => _SocialMediaTileState();
}

class _SocialMediaTileState extends State<_SocialMediaTile> {
  late Future<Uint8List> bytes;

  @override
  void initState() {
    super.initState();
    bytes = widget.client.getBytes(widget.media['url'].toString());
  }

  @override
  Widget build(BuildContext context) {
    final type = widget.media['contentType']?.toString() ?? '';
    if (type.startsWith('video/')) {
      return _SocialVideo(
        client: widget.client,
        path: widget.media['url'].toString(),
      );
    }
    return FutureBuilder<Uint8List>(
      future: bytes,
      builder: (context, snapshot) {
        if (snapshot.hasError) {
          return const SizedBox(
            height: 160,
            child: Center(child: Text('This media is unavailable.')),
          );
        }
        if (!snapshot.hasData) {
          return const SizedBox(
            height: 210,
            child: Center(child: CircularProgressIndicator()),
          );
        }
        return Image.memory(
          snapshot.data!,
          fit: BoxFit.cover,
          width: double.infinity,
          height: 260,
          errorBuilder: (_, _, _) => const SizedBox(
            height: 160,
            child: Center(child: Text('Image could not be displayed.')),
          ),
        );
      },
    );
  }
}

class _SocialVideo extends StatefulWidget {
  const _SocialVideo({required this.client, required this.path});
  final ApiClient client;
  final String path;

  @override
  State<_SocialVideo> createState() => _SocialVideoState();
}

class _SocialVideoState extends State<_SocialVideo> {
  VideoPlayerController? controller;
  String? error;

  @override
  void initState() {
    super.initState();
    final token = widget.client.accessToken;
    final headers = <String, String>{
      'x-device-id': widget.client.storage.ensureDeviceId(),
      if (token != null) 'authorization': 'Bearer $token',
    };
    controller =
        VideoPlayerController.networkUrl(
            Uri.parse('$apiBaseUrl${widget.path}'),
            httpHeaders: headers,
          )
          ..initialize()
              .then((_) {
                if (mounted) setState(() {});
              })
              .catchError((Object cause) {
                if (mounted) setState(() => error = cause.toString());
              });
  }

  @override
  void dispose() {
    controller?.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final player = controller;
    if (error != null) {
      return const SizedBox(
        height: 180,
        child: Center(child: Text('This video could not be loaded.')),
      );
    }
    if (player == null || !player.value.isInitialized) {
      return const SizedBox(
        height: 220,
        child: Center(child: CircularProgressIndicator()),
      );
    }
    return GestureDetector(
      onTap: () => setState(
        () => player.value.isPlaying ? player.pause() : player.play(),
      ),
      child: AspectRatio(
        aspectRatio: player.value.aspectRatio,
        child: Stack(
          alignment: Alignment.center,
          children: [
            VideoPlayer(player),
            if (!player.value.isPlaying)
              const CircleAvatar(
                backgroundColor: Color(0xAA20261F),
                child: Icon(
                  Icons.play_arrow_rounded,
                  color: Colors.white,
                  size: 34,
                ),
              ),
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
        ),
      ),
    );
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
          ))
            return;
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
      if (mounted)
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
    } finally {
      if (mounted)
        setState(() {
          loading = false;
          loadingMore = false;
        });
    }
  }

  Future<void> _send() async {
    final text = controller.text.trim();
    if (text.isEmpty || text.length > 2000 || sending) return;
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
        });
      }
      controller.clear();
      setState(() {
        replyToId = null;
        replyToName = null;
        editingId = null;
      });
      await _load();
    } catch (cause) {
      if (mounted)
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
    } finally {
      if (mounted) setState(() => sending = false);
    }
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
      if (mounted)
        setState(
          () => item
            ..clear()
            ..addAll(prev),
        );
      if (mounted)
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
    }
  }

  Future<void> _deleteComment(Map<String, dynamic> item) async {
    try {
      await widget.client.delete('/v1/social/comments/${item['id']}');
      await _load();
    } catch (cause) {
      if (mounted)
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
    }
  }

  @override
  Widget build(BuildContext context) {
    final myId = widget.client.session?.user['id']?.toString();
    return Padding(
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
              width: 36,
              height: 4,
              margin: const EdgeInsets.only(bottom: 10),
              decoration: BoxDecoration(
                color: const Color(0xFFD8D8D2),
                borderRadius: BorderRadius.circular(4),
              ),
            ),
            Text(
              'Comments',
              style: Theme.of(context).textTheme.titleLarge
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
            const SizedBox(height: 8),
            Expanded(
              child: loading
                  ? const Center(child: CircularProgressIndicator())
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
                              CircleAvatar(
                                radius: 16,
                                child: Text(
                                  (item['authorName']?.toString().isNotEmpty ==
                                              true
                                          ? item['authorName']
                                                .toString()
                                                .characters
                                                .first
                                          : 'M')
                                      .toUpperCase(),
                                  style: const TextStyle(fontSize: 12),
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
                                          child: Text(
                                            item['authorName']?.toString() ??
                                                'Member',
                                            style: const TextStyle(
                                              fontWeight: FontWeight.w700,
                                              fontSize: 13,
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
            Row(
              children: [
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
                    ),
                  ),
                ),
                IconButton(
                  onPressed: sending ? null : _send,
                  icon: sending
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(Icons.send_rounded),
                ),
              ],
            ),
          ],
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
              ? const Center(child: CircularProgressIndicator())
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

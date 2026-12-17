part of '../main.dart';

enum _SocialSection { feed, discover, communities, inbox }

class SocialScreen extends StatefulWidget {
  const SocialScreen({super.key, required this.client});
  final ApiClient client;

  @override
  State<SocialScreen> createState() => _SocialScreenState();
}

class _SocialScreenState extends State<SocialScreen> {
  _SocialSection section = _SocialSection.feed;
  List<Map<String, dynamic>> posts = [];
  List<Map<String, dynamic>> trending = [];
  List<Map<String, dynamic>> communities = [];
  List<Map<String, dynamic>> conversations = [];
  List<Map<String, dynamic>> followRequests = [];
  Map<String, dynamic> profile = {};
  Map<String, dynamic> actors = {};
  Map<String, dynamic> discovery = {};
  bool loading = true;
  bool searching = false;
  String? error;
  String? selectedCommunityId;
  final searchController = TextEditingController();

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void dispose() {
    searchController.dispose();
    super.dispose();
  }

  Future<void> _load({bool first = false}) async {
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
        widget.client.get('/v1/social/profile/me'),
        widget.client.get('/v1/social/actors/me'),
        widget.client.get('/v1/social/follow-requests?limit=20'),
      ]);
      if (!mounted) return;
      setState(() {
        posts = asList(asMap(results[0])['items']);
        trending = asList(asMap(results[1])['items']);
        communities = asList(asMap(results[2])['items']);
        conversations = asList(asMap(results[3])['items']);
        profile = asMap(results[4]);
        actors = asMap(results[5]);
        followRequests = asList(asMap(results[6])['items']);
      });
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

  Future<void> _editProfile() async {
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (_) =>
          _SocialProfileEditor(client: widget.client, profile: profile),
    );
    if (saved == true) await _load();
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

  Future<void> _compose() async {
    final published = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (_) => _SocialComposer(
        client: widget.client,
        actors: actors,
        communityId: selectedCommunityId,
      ),
    );
    if (published == true) await _load();
  }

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
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 6),
          child: _ProfileSummary(
            profile: profile,
            onEdit: _editProfile,
            onCompose: _compose,
            onBlocked: _manageBlockedAccounts,
          ),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12),
          child: FloatingCategoryBar(
            semanticsLabel: 'Social sections',
            selectedIndex: selectedIndex,
            onSelected: (value) => unawaited(_selectSection(value)),
            items: const [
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
              ),
            ],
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
    onRefresh: () => _load(),
    child: ListView(
      padding: const EdgeInsets.fromLTRB(16, 8, 16, 22),
      children: [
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
            client: widget.client,
            post: post,
            onChanged: _load,
            onMessage: _startMessage,
            onNotice: _showMessage,
          ),
        ),
      ],
    ),
  );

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
                  onTap: () => _openMerchant(product['merchantId']?.toString()),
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
                  conversation['counterpartName']?.toString() ?? 'Conversation',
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
                      ? const Chip(key: ValueKey('req'), label: Text('Request'))
                      : const Icon(Icons.chevron_right_rounded, key: ValueKey('chev')),
                ),
                onTap: () => _openConversation(conversation),
              ),
              const Divider(height: 1),
            ],
          ));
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

  Future<void> _openMerchant(String? id) async {
    if (id == null || id.isEmpty) return;
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => MerchantScreen(client: widget.client, merchantId: id),
      ),
    );
  }
}

class _ProfileSummary extends StatelessWidget {
  const _ProfileSummary({
    required this.profile,
    required this.onEdit,
    required this.onCompose,
    required this.onBlocked,
  });
  final Map<String, dynamic> profile;
  final VoidCallback onEdit;
  final VoidCallback onCompose;
  final VoidCallback onBlocked;

  @override
  Widget build(BuildContext context) {
    final name = profile['displayName']?.toString().trim().isNotEmpty == true
        ? profile['displayName'].toString()
        : 'Your social profile';
    return Container(
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        gradient: const LinearGradient(
          colors: [Color(0xFF27392E), Color(0xFF20261F)],
        ),
        borderRadius: BorderRadius.circular(22),
      ),
      child: Row(
        children: [
          CircleAvatar(
            radius: 24,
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
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(
                    color: Colors.white,
                    fontWeight: FontWeight.w800,
                    fontSize: 16,
                  ),
                ),
                Text(
                  profile['handle'] == null
                      ? 'Set a handle and share what you love'
                      : '@${profile['handle']} · ${profile['visibility'] ?? 'public'}',
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(color: Colors.white70, fontSize: 12),
                ),
              ],
            ),
          ),
          IconButton(
            tooltip: 'Edit social profile',
            color: Colors.white,
            onPressed: onEdit,
            icon: const Icon(Icons.tune_rounded),
          ),
          IconButton(
            tooltip: 'Manage blocked accounts',
            color: Colors.white,
            onPressed: onBlocked,
            icon: const Icon(Icons.person_off_outlined),
          ),
          IconButton(
            tooltip: 'Create a post',
            color: Colors.white,
            onPressed: onCompose,
            icon: const Icon(Icons.add_circle_outline_rounded),
          ),
        ],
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

class _SocialPostCard extends StatelessWidget {
  const _SocialPostCard({
    required this.client,
    required this.post,
    required this.onChanged,
    required this.onMessage,
    required this.onNotice,
  });
  final ApiClient client;
  final Map<String, dynamic> post;
  final Future<void> Function() onChanged;
  final Future<void> Function(Map<String, dynamic>) onMessage;
  final void Function(String) onNotice;

  Future<void> _openComments(BuildContext context) async {
    await showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      builder: (_) =>
          _SocialCommentsSheet(client: client, postId: post['id'].toString()),
    );
    await onChanged();
  }

  Future<void> _like() async {
    final postId = post['id'];
    if (post['viewerLiked'] == true) {
      await client.delete('/v1/social/posts/$postId/like');
    } else {
      await client.post('/v1/social/posts/$postId/like');
    }
    await onChanged();
  }

  Future<void> _share() async {
    await client.post('/v1/social/posts/${post['id']}/share', const {});
    onNotice('Added to your shares.');
    await onChanged();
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
    final own =
        post['canDelete'] == true ||
        (userId != null &&
            userId == authorUserId &&
            post['authorType'] == 'user');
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
            ...media.map(
              (item) => _SocialMediaTile(client: client, media: item),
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
                  onTap: () =>
                      _openMerchant(context, product['merchantId']?.toString()),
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
            padding: const EdgeInsets.fromLTRB(10, 6, 10, 4),
            child: Row(
              children: [
                Text(
                  '${post['likeCount'] ?? 0} likes · ${post['commentCount'] ?? 0} comments · ${post['shareCount'] ?? 0} shares',
                  style: const TextStyle(
                    color: Color(0xFF6B7468),
                    fontSize: 12,
                  ),
                ),
              ],
            ),
          ),
          const Divider(height: 1),
          Row(
            children: [
              Expanded(
                child: TextButton.icon(
                  onPressed: () =>
                      _like().catchError((cause) => onNotice(cause.toString())),
                  icon: Icon(
                    post['viewerLiked'] == true
                        ? Icons.favorite_rounded
                        : Icons.favorite_border_rounded,
                    color: post['viewerLiked'] == true
                        ? const Color(0xFFE8613D)
                        : null,
                  ),
                  label: const Text('Like'),
                ),
              ),
              Expanded(
                child: TextButton.icon(
                  onPressed: () => _openComments(context),
                  icon: const Icon(Icons.mode_comment_outlined),
                  label: const Text('Comment'),
                ),
              ),
              Expanded(
                child: TextButton.icon(
                  onPressed: () => _share().catchError(
                    (cause) => onNotice(cause.toString()),
                  ),
                  icon: const Icon(Icons.repeat_rounded),
                  label: const Text('Share'),
                ),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Future<void> _openMerchant(BuildContext context, String? id) async {
    if (id == null || id.isEmpty) return;
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => MerchantScreen(client: client, merchantId: id),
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
  const _SocialCommentsSheet({required this.client, required this.postId});
  final ApiClient client;
  final String postId;

  @override
  State<_SocialCommentsSheet> createState() => _SocialCommentsSheetState();
}

class _SocialCommentsSheetState extends State<_SocialCommentsSheet> {
  final controller = TextEditingController();
  List<Map<String, dynamic>> comments = [];
  bool loading = true;
  bool sending = false;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  @override
  void dispose() {
    controller.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final result = asMap(
        await widget.client.get(
          '/v1/social/posts/${widget.postId}/comments?limit=80',
        ),
      );
      if (mounted) setState(() => comments = asList(result['items']));
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> _send() async {
    final text = controller.text.trim();
    if (text.isEmpty || text.length > 2000) return;
    setState(() => sending = true);
    try {
      await widget.client.post('/v1/social/posts/${widget.postId}/comments', {
        'body': text,
      });
      controller.clear();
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
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.fromLTRB(
      16,
      12,
      16,
      MediaQuery.viewInsetsOf(context).bottom + 12,
    ),
    child: SizedBox(
      height: MediaQuery.sizeOf(context).height * .68,
      child: Column(
        children: [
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
                ? const Center(child: Text('Start a thoughtful conversation.'))
                : ListView.builder(
                    itemCount: comments.length,
                    itemBuilder: (_, index) {
                      final item = comments[index];
                      return ListTile(
                        leading: const CircleAvatar(
                          child: Icon(Icons.person_outline),
                        ),
                        title: Text(
                          item['authorName']?.toString() ?? 'Member',
                          style: const TextStyle(fontWeight: FontWeight.w700),
                        ),
                        subtitle: Text(item['body']?.toString() ?? ''),
                      );
                    },
                  ),
          ),
          Row(
            children: [
              Expanded(
                child: TextField(
                  controller: controller,
                  maxLength: 2000,
                  minLines: 1,
                  maxLines: 3,
                  decoration: const InputDecoration(
                    hintText: 'Write a comment',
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
        ],
      ),
    ),
  );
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

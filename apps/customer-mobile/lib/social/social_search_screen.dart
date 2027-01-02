part of '../main.dart';

enum _SocialSearchScope { all, posts, people, communities, merchants }

class _SocialSearchResults {
  const _SocialSearchResults({
    this.posts = const [],
    this.people = const [],
    this.communities = const [],
    this.merchants = const [],
    this.businesses = const [],
    this.loading = false,
    this.error,
  });

  final List<Map<String, dynamic>> posts;
  final List<Map<String, dynamic>> people;
  final List<Map<String, dynamic>> communities;
  final List<Map<String, dynamic>> merchants;
  final List<Map<String, dynamic>> businesses;
  final bool loading;
  final String? error;
}

class _SocialSearchScreen extends StatefulWidget {
  const _SocialSearchScreen({
    required this.client,
    required this.realtime,
    required this.onChanged,
    required this.onMessage,
    required this.onNotice,
    required this.onOpenProfile,
    required this.onOpenCommunity,
  });

  final ApiClient client;
  final _SocialRealtime? realtime;
  final Future<void> Function() onChanged;
  final Future<void> Function(Map<String, dynamic>) onMessage;
  final void Function(String) onNotice;
  final Future<void> Function(Map<String, dynamic>) onOpenProfile;
  final Future<void> Function(Map<String, dynamic>) onOpenCommunity;

  @override
  State<_SocialSearchScreen> createState() => _SocialSearchScreenState();
}

class _SocialSearchScreenState extends State<_SocialSearchScreen> {
  final _queryController = TextEditingController();
  final _focusNode = FocusNode();
  late final _SocialFollowStore _followStore;
  _SocialSearchScope _scope = _SocialSearchScope.all;
  _SocialSearchResults _results = const _SocialSearchResults(loading: true);
  Timer? _debounce;
  int _generation = 0;

  String get _query => _queryController.text.trim();

  @override
  void initState() {
    super.initState();
    _followStore = _SocialFollowStore.forClient(widget.client);
    _followStore.addListener(_onFollowChanged);
    _queryController.addListener(_onQueryChanged);
    unawaited(_runSearch());
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _queryController.removeListener(_onQueryChanged);
    _queryController.dispose();
    _focusNode.dispose();
    _followStore.removeListener(_onFollowChanged);
    super.dispose();
  }

  void _onFollowChanged() {
    if (mounted) setState(() {});
  }

  void _onQueryChanged() {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 280), () {
      unawaited(_runSearch());
    });
    if (mounted) setState(() {});
  }

  void _selectScope(_SocialSearchScope scope) {
    if (_scope == scope) return;
    setState(() => _scope = scope);
    unawaited(_runSearch());
  }

  Future<Map<String, dynamic>?> _tryGet(String path) async {
    try {
      return asMap(await widget.client.get(path));
    } catch (_) {
      return null;
    }
  }

  static List<Map<String, dynamic>> _asMaps(dynamic value) =>
      asList(value).map((e) => Map<String, dynamic>.from(asMap(e))).toList();

  Future<void> _runSearch() async {
    final generation = ++_generation;
    final query = _query;
    final encoded = Uri.encodeQueryComponent(query);
    if (!mounted) return;
    setState(() {
      _results = _SocialSearchResults(
        posts: _results.posts,
        people: _results.people,
        communities: _results.communities,
        merchants: _results.merchants,
        businesses: _results.businesses,
        loading: true,
      );
    });
    final listLimit = query.isEmpty ? 8 : 20;
    final results = await Future.wait([
      if (_scope == _SocialSearchScope.all ||
          _scope == _SocialSearchScope.posts ||
          query.isEmpty)
        _tryGet(query.isEmpty
            ? '/v1/social/trending/posts?limit=4'
            : '/v1/social/feed?limit=20&q=$encoded')
      else
        Future<Map<String, dynamic>?>.value(null),
      if (_scope != _SocialSearchScope.posts)
        _tryGet('/v1/social/discover?limit=$listLimit&q=$encoded')
      else
        Future<Map<String, dynamic>?>.value(null),
      if (_scope == _SocialSearchScope.all ||
          _scope == _SocialSearchScope.communities ||
          query.isEmpty)
        _tryGet('/v1/social/communities?limit=$listLimit&q=$encoded')
      else
        Future<Map<String, dynamic>?>.value(null),
    ]);
    if (!mounted || generation != _generation) return;
    final postData = results[0];
    final discoverData = results[1];
    final communityData = results[2];
    final anyFailed = (query.isEmpty ||
            _scope == _SocialSearchScope.all ||
            _scope == _SocialSearchScope.posts) &&
        postData == null;
    final discoverFailed = _scope != _SocialSearchScope.posts &&
        discoverData == null;
    final communityFailed = (query.isEmpty ||
            _scope == _SocialSearchScope.all ||
            _scope == _SocialSearchScope.communities) &&
        communityData == null;
    setState(() {
      _results = _SocialSearchResults(
        posts: _scope == _SocialSearchScope.people ||
                _scope == _SocialSearchScope.merchants ||
                _scope == _SocialSearchScope.communities
            ? const []
            : _asMaps(postData?['items']),
        people: _scope == _SocialSearchScope.communities ||
                _scope == _SocialSearchScope.posts ||
                _scope == _SocialSearchScope.merchants
            ? const []
            : _asMaps(discoverData?['users']),
        merchants: _scope == _SocialSearchScope.communities ||
                _scope == _SocialSearchScope.posts ||
                _scope == _SocialSearchScope.people
            ? const []
            : _asMaps(discoverData?['merchants']),
        businesses: _scope == _SocialSearchScope.communities ||
                _scope == _SocialSearchScope.posts ||
                _scope == _SocialSearchScope.people
            ? const []
            : _asMaps(discoverData?['businesses']),
        communities: _scope == _SocialSearchScope.posts ||
                _scope == _SocialSearchScope.people ||
                _scope == _SocialSearchScope.merchants
            ? const []
            : _asMaps(communityData?['items'])
                .where((c) => c['privateMasked'] != true)
                .toList(),
        error: anyFailed && discoverFailed && communityFailed
            ? 'Could not complete this search. Check your connection and try again.'
            : null,
      );
    });
  }

  Future<void> _follow(Map<String, dynamic> account) async {
    try {
      await _followStore.toggle(account);
    } catch (cause) {
      if (mounted) widget.onNotice(cause.toString());
    }
  }

  @override
  Widget build(BuildContext context) {
    final scheme = Theme.of(context).colorScheme;
    return Scaffold(
      body: SafeArea(
        child: Column(
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(8, 8, 16, 8),
              child: Row(
                children: [
                  IconButton(
                    tooltip: 'Back',
                    onPressed: () => Navigator.of(context).maybePop(),
                    icon: const Icon(Icons.arrow_back_rounded),
                  ),
                  SizedBox(width: 4),
                  Expanded(
                    child: TextField(
                      key: const ValueKey('social-search-field'),
                      controller: _queryController,
                      focusNode: _focusNode,
                      autofocus: true,
                      textInputAction: TextInputAction.search,
                      onSubmitted: (_) => unawaited(_runSearch()),
                      decoration: InputDecoration(
                        hintText: 'Search posts, people, communities, merchants',
                        prefixIcon: const Icon(Icons.search_rounded),
                        filled: true,
                        fillColor: scheme.surfaceContainerHigh,
                        contentPadding: const EdgeInsets.symmetric(
                          horizontal: 12,
                          vertical: 10,
                        ),
                        border: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(16),
                          borderSide: BorderSide.none,
                        ),
                        suffixIcon: _query.isEmpty
                            ? null
                            : IconButton(
                                tooltip: 'Clear',
                                onPressed: () {
                                  _queryController.clear();
                                  unawaited(_runSearch());
                                },
                                icon: const Icon(Icons.close_rounded),
                              ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
            SizedBox(
              height: 48,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                padding: const EdgeInsets.symmetric(horizontal: 16),
                itemCount: _SocialSearchScope.values.length,
                separatorBuilder: (context, _) => const SizedBox(width: 8),
                itemBuilder: (context, index) {
                  final scope = _SocialSearchScope.values[index];
                  final label = switch (scope) {
                    _SocialSearchScope.all => 'All',
                    _SocialSearchScope.posts => 'Posts',
                    _SocialSearchScope.people => 'People',
                    _SocialSearchScope.communities => 'Communities',
                    _SocialSearchScope.merchants => 'Merchants',
                  };
                  return ChoiceChip(
                    key: ValueKey('social-search-chip-$label'),
                    label: Text(label),
                    selected: _scope == scope,
                    showCheckmark: false,
                    onSelected: (_) => _selectScope(scope),
                  );
                },
              ),
            ),
            const SizedBox(height: 4),
            Expanded(
              child: RefreshIndicator(
                onRefresh: _runSearch,
                child: ListView(
                  key: const PageStorageKey<String>('social-search-results'),
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
                  children: _resultWidgets(),
                ),
              ),
            ),
          ],
        ),
      ),
    );
  }

  List<Widget> _resultWidgets() {
    final r = _results;
    if (r.loading &&
        r.posts.isEmpty &&
        r.people.isEmpty &&
        r.communities.isEmpty &&
        r.merchants.isEmpty &&
        r.businesses.isEmpty) {
      return [const AppListLoading(itemCount: 3)];
    }
    final widgets = <Widget>[];
    if (r.error != null) {
      widgets.add(
        Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: Row(
            children: [
              Expanded(child: Text(r.error!)),
              TextButton(
                onPressed: () => unawaited(_runSearch()),
                child: const Text('Retry'),
              ),
            ],
          ),
        ),
      );
    }
    widgets.addAll(
      r.posts.map(
        (post) => Padding(
          padding: const EdgeInsets.only(bottom: 12),
          child: _SocialPostCard(
            client: widget.client,
            post: post,
            onChanged: widget.onChanged,
            onMessage: widget.onMessage,
            onNotice: widget.onNotice,
            realtime: widget.realtime,
          ),
        ),
      ),
    );
    if (r.communities.isNotEmpty) {
      widgets.add(_sectionTitle('Communities'));
      widgets.addAll(
        r.communities.map(
          (community) => _accountTile(
            community,
            fallbackHandle: 'community',
            subtitle: '${(community['memberCount'] as num?)?.toInt() ?? 0} members',
            onTap: () => unawaited(widget.onOpenCommunity(community)),
            showFollow: false,
          ),
        ),
      );
    }
    if (r.people.isNotEmpty) {
      widgets.add(_sectionTitle('People'));
      widgets.addAll(r.people.map((person) => _accountTile(person)));
    }
    if (r.merchants.isNotEmpty || r.businesses.isNotEmpty) {
      widgets.add(_sectionTitle('Merchants and organizations'));
      widgets.addAll(
        [...r.merchants, ...r.businesses].map(
          (merchant) => _accountTile(
            merchant,
            fallbackHandle: 'merchant',
          ),
        ),
      );
    }
    if (widgets.isEmpty ||
        (widgets.length == 1 && r.error == null && !r.loading)) {
      widgets.add(
        _emptyState(
          context,
          _query.isEmpty ? 'Nothing to show yet' : 'No results for "$_query"',
          'Try another word or choose a different category.',
          Icons.search_off_rounded,
        ),
      );
    }
    return widgets;
  }

  Widget _sectionTitle(String title) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(2, 12, 2, 6),
      child: Text(
        title,
        style: Theme.of(context).textTheme.titleMedium
            ?.copyWith(fontWeight: FontWeight.w800),
      ),
    );
  }

  Widget _accountTile(
    Map<String, dynamic> account, {
    String fallbackHandle = 'people',
    String? subtitle,
    VoidCallback? onTap,
    bool showFollow = true,
  }) {
    final state = _followStore.read(account);
    final name = account['name']?.toString() ?? 'Account';
    final handle = account['handle']?.toString() ?? fallbackHandle;
    final followers = state['followerCount'] ?? 0;
    return Column(
      children: [
        ListTile(
          contentPadding: EdgeInsets.zero,
          leading: _SocialAvatar(
            client: widget.client,
            url: account['avatarUrl']?.toString(),
            name: name,
            radius: 20,
          ),
          title: Text(
            name,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: const TextStyle(fontWeight: FontWeight.w600),
          ),
          subtitle: Text(
            subtitle ?? '@$handle · $followers followers',
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
          ),
          trailing: showFollow
              ? Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    IconButton(
                      tooltip: 'Message',
                      onPressed: () => unawaited(widget.onMessage(account)),
                      icon: const Icon(Icons.chat_bubble_outline_rounded),
                    ),
                    TextButton(
                      onPressed: () => unawaited(_follow(state)),
                      child: Text(
                        state['followStatus'] == 'pending'
                            ? 'Requested'
                            : state['isFollowing'] == true
                                ? 'Following'
                                : 'Follow',
                      ),
                    ),
                  ],
                )
              : const Icon(Icons.chevron_right_rounded),
          onTap: onTap ?? () => unawaited(widget.onOpenProfile(account)),
        ),
        const Divider(height: 1),
      ],
    );
  }
}

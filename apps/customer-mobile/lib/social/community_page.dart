part of '../main.dart';

String _friendlyRequestError(Object cause, String fallback) {
  if (cause is ApiException) {
    final message = cause.message.trim();
    if (cause.statusCode == 401) {
      return 'Your session expired. Please sign in again.';
    }
    if (cause.statusCode == 403) {
      return message.isEmpty
          ? 'You do not have access to this community.'
          : message;
    }
    if (cause.statusCode == 404) {
      return message.isEmpty ? 'This community no longer exists.' : message;
    }
    if (message.isNotEmpty &&
        message != 'Something went wrong. Please try again.' &&
        message != 'Request failed. Please try again.') {
      return message;
    }
    return '$fallback (${cause.statusCode > 0 ? cause.statusCode : 'network error'}). Please try again.';
  }
  final text = cause.toString().toLowerCase();
  if (text.contains('socket') ||
      text.contains('timeout') ||
      text.contains('network') ||
      text.contains('failed host lookup')) {
    return 'No connection. Check your network and try again.';
  }
  final raw = cause.toString().trim();
  if (raw.isNotEmpty && raw != 'Exception') return raw;
  return fallback;
}

class CommunityPage extends StatefulWidget {
  const CommunityPage({
    super.key,
    required this.client,
    required this.communityId,
    this.realtime,
    this.initialCommunity,
  });

  final ApiClient client;
  final String communityId;
  final AppRealtimeService? realtime;
  final Map<String, dynamic>? initialCommunity;

  @override
  State<CommunityPage> createState() => _CommunityPageState();
}

class _CommunityPageState extends State<CommunityPage>
    with SingleTickerProviderStateMixin {
  late final TabController _tabs;
  bool _loading = true;
  String? _error;
  Map<String, dynamic> _community = {};
  List<Map<String, dynamic>> _channels = [];
  List<Map<String, dynamic>> _members = [];
  List<Map<String, dynamic>> _requests = [];
  List<Map<String, dynamic>> _posts = [];
  bool _postsLoading = false;
  String? _postsError;
  String? _selectedChannelId;
  bool _busyAction = false;
  final TextEditingController _postController = TextEditingController();

  String _ct({required String en, required String am}) {
    final code = Localizations.localeOf(context).languageCode.toLowerCase();
    return code == 'am' ? am : en;
  }

  bool get _isOwner =>
      _community['isOwner'] == true ||
      _community['memberRole']?.toString() == 'owner';
  bool get _isManager {
    final role = _community['memberRole']?.toString();
    return _isOwner || role == 'admin' || role == 'moderator';
  }

  bool get _isActiveMember =>
      _community['membershipStatus']?.toString() == 'active' || _isOwner;
  bool get _isPending =>
      _community['membershipStatus']?.toString() == 'pending';
  bool get _isPrivate => _community['visibility']?.toString() == 'private';
  bool get _restrictedPrivate => _isPrivate && !_isActiveMember && !_isOwner;

  StreamSubscription<String>? _readCacheSub;

  String get _detailPath => '/v1/communities/${widget.communityId}';
  String get _postsPath =>
      '/v1/social/communities/${Uri.encodeQueryComponent(widget.communityId)}/posts?limit=20&offset=0';

  @override
  void initState() {
    super.initState();
    _tabs = TabController(length: 4, vsync: this);
    final cachedDetail = widget.client.readCached(_detailPath);
    if (cachedDetail is Map && cachedDetail.isNotEmpty) {
      _community = Map<String, dynamic>.from(cachedDetail);
      _channels = asList(_community['channels'])
          .map((e) => Map<String, dynamic>.from(asMap(e)))
          .toList();
    }
    if (widget.initialCommunity != null) {
      _community = Map<String, dynamic>.from(widget.initialCommunity!);
    }
    if (!_restrictedPrivate) {
      final cachedPosts = widget.client.readCached(_postsPath);
      if (cachedPosts is Map) {
        final items = asList(cachedPosts['items']);
        if (items.isNotEmpty) {
          _posts = items
              .map((e) => Map<String, dynamic>.from(asMap(e)))
              .toList();
        }
      }
    }
    _loading = _community.isEmpty;
    _readCacheSub = widget.client.cacheUpdates.listen(_onReadCacheUpdated);
    unawaited(_load());
  }

  void _onReadCacheUpdated(String path) {
    if (!mounted || _busyAction) return;
    if (path == _detailPath) {
      final value = widget.client.readCached(path);
      if (value is! Map || value.isEmpty) return;
      final detail = Map<String, dynamic>.from(value);
      setState(() {
        _community = detail;
        _channels = asList(detail['channels'])
            .map((e) => Map<String, dynamic>.from(asMap(e)))
            .toList();
        _loading = false;
      });
      return;
    }
    if (path == _postsPath && !_restrictedPrivate) {
      final value = widget.client.readCached(path);
      if (value is! Map) return;
      final items = asList(value['items']);
      if (items.isEmpty && _posts.isNotEmpty) return;
      setState(() {
        _posts = mergeFeedItemsInPlace(_posts, items);
        _postsLoading = false;
      });
    }
  }

  Future<void> _refreshFromPull() async {
    widget.client.invalidateReadCache(_detailPath);
    widget.client.invalidateReadCache(_postsPath);
    await _load(quiet: _community.isNotEmpty);
  }

  @override
  void dispose() {
    _readCacheSub?.cancel();
    _tabs.dispose();
    _postController.dispose();
    super.dispose();
  }

  Future<void> _load({bool quiet = false}) async {
    if (!quiet && mounted) {
      setState(() {
        _loading = _community.isEmpty;
        _error = null;
      });
    }
    try {
      final detail = asMap(
        await widget.client.get('/v1/communities/${widget.communityId}'),
      );
      final channels = asList(detail['channels'])
          .map((e) => Map<String, dynamic>.from(asMap(e)))
          .toList();
      List<Map<String, dynamic>> members = [];
      List<Map<String, dynamic>> requests = [];
      if (!(detail['visibility']?.toString() == 'private' &&
          detail['membershipStatus']?.toString() != 'active' &&
          detail['isOwner'] != true)) {
        try {
          final memberResult = asMap(
            await widget.client.get(
              '/v1/communities/${widget.communityId}/members?limit=50&offset=0',
            ),
          );
          members = asList(memberResult['members'])
              .map((e) => Map<String, dynamic>.from(asMap(e)))
              .toList();
          requests = asList(memberResult['requests'])
              .map((e) => Map<String, dynamic>.from(asMap(e)))
              .toList();
        } catch (_) {}
      }
      if (!mounted) return;
      setState(() {
        _community = detail;
        _channels = channels;
        _members = members;
        _requests = requests;
        _loading = false;
        _error = null;
        _selectedChannelId ??= null;
      });
      await _loadPosts(quiet: true);
    } catch (cause) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = _friendlyRequestError(cause, 'Could not load community');
      });
    }
  }

  Future<void> _loadPosts({bool quiet = false}) async {
    if (_restrictedPrivate) return;
    if (!quiet && mounted) {
      setState(() {
        _postsLoading = true;
        _postsError = null;
      });
    }
    try {
      final result = asMap(await widget.client.get(_postsPath));
      final items = asList(result['items'])
          .map((e) => Map<String, dynamic>.from(asMap(e)))
          .toList();
      if (!mounted) return;
      setState(() {
        _posts = items;
        _postsLoading = false;
        _postsError = null;
      });
    } catch (cause) {
      if (!mounted) return;
      setState(() {
        _postsLoading = false;
        _postsError = _friendlyRequestError(cause, 'Could not load community posts');
      });
    }
  }

  void _snack(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
        .showSnackBar(SnackBar(content: Text(message)));
  }

  Future<void> _join() async {
    if (_busyAction) return;
    final before = Map<String, dynamic>.from(_community);
    final requiresApproval =
        _community['joinRequiresApproval'] == true || _isPrivate;
    setState(() {
      _busyAction = true;
      _community = {
        ..._community,
        'membershipStatus': requiresApproval ? 'pending' : 'active',
        'memberRole': requiresApproval
            ? _community['memberRole']
            : (_community['memberRole'] ?? 'member'),
        'memberCount':
            ((before['memberCount'] as num?)?.toInt() ?? 0) +
            (requiresApproval ? 0 : 1),
      };
    });
    try {
      final result = asMap(
        await widget.client.post(
          '/v1/social/communities/${widget.communityId}/join',
        ),
      );
      if (!mounted) return;
      final status =
          result['status']?.toString() ??
          _community['membershipStatus']?.toString();
      setState(() {
        _community = {
          ..._community,
          'membershipStatus': status,
          'memberRole': status == 'active'
              ? (_community['memberRole'] ?? 'member')
              : _community['memberRole'],
        };
      });
      await _load(quiet: true);
    } catch (cause) {
      if (!mounted) return;
      setState(() => _community = before);
      _snack(cause.toString());
    } finally {
      if (mounted) setState(() => _busyAction = false);
    }
  }

  Future<void> _leave() async {
    if (_busyAction) return;
    if (_isOwner) {
      await _transferOwnership();
      return;
    }
    final before = Map<String, dynamic>.from(_community);
    setState(() {
      _busyAction = true;
      _community = {
        ..._community,
        'membershipStatus': null,
        'memberRole': null,
        'memberCount': max(
          0,
          ((before['memberCount'] as num?)?.toInt() ?? 1) - 1,
        ),
      };
    });
    try {
      await widget.client.delete(
        '/v1/social/communities/${widget.communityId}/membership',
      );
      if (mounted) await _load(quiet: true);
    } catch (cause) {
      if (!mounted) return;
      setState(() => _community = before);
      _snack(cause.toString());
    } finally {
      if (mounted) setState(() => _busyAction = false);
    }
  }

  Future<void> _transferOwnership() async {
    final targets = _members
        .where((m) => m['role']?.toString() != 'owner')
        .toList();
    if (targets.isEmpty) {
      _snack(
        _ct(
          en: 'Add another member before transferring ownership.',
          am: 'ባለቤትነት ከማስተላለፍዎ በፊት ሌላ አባል ያክሉ።',
        ),
      );
      return;
    }
    final selected = await showDialog<String>(
      context: context,
      builder: (dialogContext) => SimpleDialog(
        title: Text(_ct(en: 'Transfer ownership', am: 'ባለቤትነት አስተላልፍ')),
        children: [
          for (final member in targets)
            SimpleDialogOption(
              onPressed: () =>
                  Navigator.pop(dialogContext, member['userId']?.toString()),
              child: Text(
                member['displayName']?.toString() ??
                    member['handle']?.toString() ??
                    _ct(en: 'Member', am: 'አባል'),
              ),
            ),
          SimpleDialogOption(
            onPressed: () => Navigator.pop(dialogContext),
            child: Text(_ct(en: 'Cancel', am: 'ሰርዝ')),
          ),
        ],
      ),
    );
    if (selected == null || selected.isEmpty) return;
    try {
      await widget.client.post(
        '/v1/social/communities/${widget.communityId}/transfer',
        {'targetUserId': selected},
      );
      _snack(_ct(en: 'Ownership transferred.', am: 'ባለቤትነት ተላልፏል።'));
      await _load(quiet: true);
    } catch (cause) {
      _snack(cause.toString());
    }
  }

  Future<void> _toggleMute() async {
    final before = Map<String, dynamic>.from(_community);
    final nextMuted = _community['muted'] != true;
    setState(() => _community = {..._community, 'muted': nextMuted});
    try {
      final result = asMap(
        await widget.client.put('/v1/communities/${widget.communityId}/mute', {
          'channelId': null,
          'muted': nextMuted,
        }),
      );
      if (!mounted) return;
      setState(
        () => _community = {..._community, 'muted': result['muted'] == true},
      );
    } catch (cause) {
      if (!mounted) return;
      setState(() => _community = before);
      _snack(cause.toString());
    }
  }

  Future<void> _shareInvite() async {
    try {
      final result = asMap(
        await widget.client.post(
          '/v1/communities/${widget.communityId}/invites',
        ),
      );
      final link = result['deepLink']?.toString() ?? result['path']?.toString();
      if (link == null || link.isEmpty) {
        throw Exception(
          _ct(en: 'Invite link unavailable', am: 'የግብዣ አገናኝ አልተገኘም'),
        );
      }
      await Clipboard.setData(ClipboardData(text: link));
      _snack(_ct(en: 'Invite link copied.', am: 'የግብዣ አገናኙ ተቀድቷል።'));
    } catch (cause) {
      _snack(cause.toString());
    }
  }

  Future<void> _reportCommunity() async {
    final reason = await _pickReason(
      context,
      title: _ct(en: 'Report community', am: 'ማህበረሰብ ሪፖርት አድርግ'),
    );
    if (reason == null) return;
    try {
      await widget.client.post(
        '/v1/communities/${widget.communityId}/reports',
        {'kind': 'community', 'reason': reason},
      );
      _snack(_ct(en: 'Report submitted.', am: 'ሪፖርቱ ተልኳል።'));
    } catch (cause) {
      _snack(cause.toString());
    }
  }

  Future<void> _reportMember(Map<String, dynamic> member) async {
    final reason = await _pickReason(
      context,
      title: _ct(en: 'Report member', am: 'አባል ሪፖርት አድርግ'),
    );
    if (reason == null) return;
    try {
      await widget.client.post(
        '/v1/communities/${widget.communityId}/reports',
        {
          'kind': 'member',
          'reportedUserId': member['userId']?.toString(),
          'reason': reason,
        },
      );
      _snack(_ct(en: 'Report submitted.', am: 'ሪፖርቱ ተልኳል።'));
    } catch (cause) {
      _snack(cause.toString());
    }
  }

  Future<void> _blockMember(Map<String, dynamic> member) async {
    final userId = member['userId']?.toString();
    if (userId == null) return;
    try {
      await widget.client.post('/v1/social/blocks/$userId', const {});
      _snack(_ct(en: 'Member blocked.', am: 'አባሉ ታግዷል።'));
      await _load(quiet: true);
    } catch (cause) {
      _snack(cause.toString());
    }
  }

  Future<void> _respondJoinRequest(
    Map<String, dynamic> request,
    bool approve,
  ) async {
    final userId = request['userId']?.toString();
    if (userId == null) return;
    final beforeReq = List<Map<String, dynamic>>.from(_requests);
    final beforeMembers = List<Map<String, dynamic>>.from(_members);
    setState(() {
      _requests = _requests
          .where((r) => r['userId']?.toString() != userId)
          .toList();
      if (approve) {
        _members = [
          ..._members,
          {...request, 'role': 'member', 'capabilities': const []},
        ];
      }
    });
    try {
      final action = approve ? 'approve' : 'reject';
      await widget.client.post(
        '/v1/communities/${widget.communityId}/join-requests/$userId/$action',
      );
      await _load(quiet: true);
    } catch (cause) {
      if (!mounted) return;
      setState(() {
        _requests = beforeReq;
        _members = beforeMembers;
      });
      _snack(cause.toString());
    }
  }

  Future<void> _setRole(Map<String, dynamic> member, String role) async {
    final userId = member['userId']?.toString();
    if (userId == null) return;
    final before = List<Map<String, dynamic>>.from(_members);
    setState(() {
      _members = _members
          .map(
            (m) => m['userId']?.toString() == userId ? {...m, 'role': role} : m,
          )
          .toList();
    });
    try {
      await widget.client.post('/v1/communities/${widget.communityId}/roles', {
        'targetUserId': userId,
        'role': role,
      });
      await _load(quiet: true);
    } catch (cause) {
      if (!mounted) return;
      setState(() => _members = before);
      _snack(cause.toString());
    }
  }

  Future<void> _removeMember(Map<String, dynamic> member) async {
    final userId = member['userId']?.toString();
    if (userId == null || member['role']?.toString() == 'owner') return;
    final before = List<Map<String, dynamic>>.from(_members);
    setState(
      () => _members = _members
          .where((m) => m['userId']?.toString() != userId)
          .toList(),
    );
    try {
      await widget.client.delete(
        '/v1/communities/${widget.communityId}/members/$userId',
      );
      await _load(quiet: true);
    } catch (cause) {
      if (!mounted) return;
      setState(() => _members = before);
      _snack(cause.toString());
    }
  }

  Future<void> _banMember(Map<String, dynamic> member) async {
    final userId = member['userId']?.toString();
    if (userId == null || member['role']?.toString() == 'owner') return;
    final before = List<Map<String, dynamic>>.from(_members);
    setState(
      () => _members = _members
          .where((m) => m['userId']?.toString() != userId)
          .toList(),
    );
    try {
      await widget.client.post('/v1/communities/${widget.communityId}/bans', {
        'targetUserId': userId,
      });
      await _load(quiet: true);
    } catch (cause) {
      if (!mounted) return;
      setState(() => _members = before);
      _snack(cause.toString());
    }
  }

  Future<void> _createPost() async {
    final body = _postController.text.trim();
    if (body.isEmpty) return;
    final temp = {
      'id': 'temp-${DateTime.now().microsecondsSinceEpoch}',
      'body': body,
      'authorName':
          widget.client.session?.user['displayName'] ??
          _ct(en: 'You', am: 'እርስዎ'),
      'createdAt': DateTime.now().toIso8601String(),
      'likeCount': 0,
      'commentCount': 0,
      'viewerLiked': false,
    };
    setState(() {
      _posts = [temp, ..._posts];
      _postController.clear();
    });
    try {
      await widget.client.post('/v1/social/posts', {
        'communityId': widget.communityId,
        'body': body,
        'visibility': _isPrivate ? 'private' : 'public',
      });
      await _loadPosts(quiet: true);
    } catch (cause) {
      if (!mounted) return;
      setState(
        () => _posts = _posts.where((p) => p['id'] != temp['id']).toList(),
      );
      _postController.text = body;
      _snack(cause.toString());
    }
  }

  void _openManage() {
    Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => _CommunityManagementScreen(
          client: widget.client,
          community: _community,
          onChanged: () => unawaited(_load(quiet: true)),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final name =
        _community['name']?.toString() ??
        widget.initialCommunity?['name']?.toString() ??
        _ct(en: 'Community', am: 'ማህበረሰብ');
    final description = _community['description']?.toString() ?? '';
    final rules = _community['rules']?.toString() ?? '';
    final cover = resolveMediaUrl(_community['coverUrl']?.toString());
    final avatar = resolveMediaUrl(_community['avatarUrl']?.toString());
    final type = _community['communityType']?.toString() ?? 'group';
    final catalog = _community['catalog']?.toString();
    final memberCount =
        (_community['memberCount'] as num?)?.toInt() ?? _members.length;
    final muted = _community['muted'] == true;

    return Scaffold(
      body: RefreshIndicator(
        onRefresh: _refreshFromPull,
        child: NestedScrollView(
          headerSliverBuilder: (context, innerBoxIsScrolled) => [
            SliverAppBar(
              pinned: true,
              expandedHeight: 220,
              title: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis),
              actions: [
                IconButton(
                  key: const Key('community-share-button'),
                  tooltip: _ct(en: 'Copy invite link', am: 'የግብዣ አገናኝ ቅዳ'),
                  onPressed: _shareInvite,
                  icon: Icon(Icons.share_outlined),
                ),
                IconButton(
                  key: const Key('community-mute-button'),
                  tooltip: muted
                      ? _ct(en: 'Unmute', am: 'ድምጽ ክፈት')
                      : _ct(en: 'Mute', am: 'ዝም አስብል'),
                  onPressed: _isActiveMember ? _toggleMute : null,
                  icon: Icon(
                    muted
                        ? Icons.notifications_off_outlined
                        : Icons.notifications_active_outlined,
                  ),
                ),
                PopupMenuButton<String>(
                  onSelected: (value) {
                    if (value == 'report') unawaited(_reportCommunity());
                  },
                  itemBuilder: (context) => [
                    PopupMenuItem<String>(
                      key: const Key('community-report-button'),
                      value: 'report',
                      child: Text(
                        _ct(en: 'Report community', am: 'ማህበረሰብ ሪፖርት አድርግ'),
                      ),
                    ),
                  ],
                ),
              ],
              flexibleSpace: FlexibleSpaceBar(
                background: Stack(
                  fit: StackFit.expand,
                  children: [
                    if (cover != null)
                      CachedAppImage(
                        url: cover,
                        fit: BoxFit.cover,
                        defaultTargetWidth: 1440,
                        fallback: _coverFallback(),
                      )
                    else
                      _coverFallback(),
                    Container(color: Colors.black.withValues(alpha: 0.25)),
                    Positioned(
                      left: 16,
                      right: 16,
                      bottom: 16,
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.end,
                        children: [
                          CircleAvatar(
                            radius: 30,
                            backgroundColor: Theme.of(context)
                                .colorScheme
                                .surface,
                            backgroundImage: avatar != null
                                ? appCachedImageProvider(
                                    avatar,
                                    memCacheWidth: 160,
                                  )
                                : null,
                            child: avatar == null
                                ? Icon(Icons.groups_outlined)
                                : null,
                          ),
                          SizedBox(width: 12),
                          Expanded(
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  name,
                                  style: Theme.of(context).textTheme.titleLarge
                                      ?.copyWith(
                                        color: Colors.white,
                                        fontWeight: FontWeight.w800,
                                      ),
                                ),
                                SizedBox(height: 4),
                                Wrap(
                                  spacing: 6,
                                  runSpacing: 6,
                                  children: [
                                    _chip(
                                      _ct(
                                        en: type == 'channel'
                                            ? 'Channel'
                                            : 'Group',
                                        am: type == 'channel' ? 'ቻናል' : 'ቡድን',
                                      ),
                                    ),
                                    if (catalog != null && catalog.isNotEmpty)
                                      _chip(catalog),
                                    _chip(
                                      '$memberCount ${_ct(en: 'members', am: 'አባላት')}',
                                    ),
                                  ],
                                ),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
            ),
            SliverToBoxAdapter(
              child: Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    if (description.isNotEmpty) Text(description),
                    if (rules.isNotEmpty) ...[
                      SizedBox(height: 6),
                      Text(
                        rules,
                        maxLines: 2,
                        overflow: TextOverflow.ellipsis,
                        style: Theme.of(context).textTheme.bodySmall,
                      ),
                    ],
                    SizedBox(height: 12),
                    Wrap(
                      spacing: 8,
                      runSpacing: 8,
                      children: [
                        if (!_isActiveMember && !_isPending)
                          FilledButton(
                            key: Key(
                              _isPrivate ||
                                      _community['joinRequiresApproval'] == true
                                  ? 'community-request-button'
                                  : 'community-join-button',
                            ),
                            onPressed: _busyAction
                                ? null
                                : () => unawaited(_join()),
                            child: Text(
                              _isPrivate ||
                                      _community['joinRequiresApproval'] == true
                                  ? _ct(en: 'Request to join', am: 'ለመቀላቀል ጠይቅ')
                                  : _ct(en: 'Join', am: 'ተቀላቀል'),
                            ),
                          ),
                        if (_isPending)
                          OutlinedButton(
                            onPressed: null,
                            child: Text(
                              _ct(en: 'Request pending', am: 'ጥያቄ በመጠባበቅ ላይ'),
                            ),
                          ),
                        if (_isActiveMember)
                          OutlinedButton(
                            key: const Key('community-leave-button'),
                            onPressed: _busyAction
                                ? null
                                : () => unawaited(_leave()),
                            child: Text(
                              _isOwner
                                  ? _ct(
                                      en: 'Transfer ownership',
                                      am: 'ባለቤትነት አስተላልፍ',
                                    )
                                  : _ct(en: 'Leave', am: 'ውጣ'),
                            ),
                          ),
                        if (_isManager)
                          FilledButton.tonal(
                            key: const Key('community-manage-button'),
                            onPressed: _openManage,
                            child: Text(_ct(en: 'Manage', am: 'አስተዳድር')),
                          ),
                      ],
                    ),
                    if (_error != null) ...[
                      SizedBox(height: 8),
                      Text(
                        _error!,
                        style: TextStyle(
                          color: Theme.of(context).colorScheme.error,
                        ),
                      ),
                      TextButton(
                        onPressed: _load,
                        child: Text(_ct(en: 'Retry', am: 'እንደገና ሞክር')),
                      ),
                    ],
                  ],
                ),
              ),
            ),
            SliverPersistentHeader(
              pinned: true,
              delegate: _TabBarDelegate(
                TabBar(
                  controller: _tabs,
                  isScrollable: true,
                  tabs: [
                    Tab(
                      text: _ct(en: 'Posts', am: 'ልጥፎች'),
                    ),
                    Tab(
                      text: _ct(en: 'Chat', am: 'ውይይት'),
                    ),
                    Tab(
                      text: _ct(en: 'Members', am: 'አባላት'),
                    ),
                    Tab(
                      text: _ct(en: 'About', am: 'ስለ'),
                    ),
                  ],
                ),
              ),
            ),
          ],
          body: _loading && _community.isEmpty
              ? Center(
                  child: Padding(
                    padding: EdgeInsets.all(24),
                    child: AppListLoading(itemCount: 1),
                  ),
                )
              : TabBarView(
                  controller: _tabs,
                  children: [
                    _postsTab(),
                    _chatTab(),
                    _membersTab(),
                    _aboutTab(),
                  ],
                ),
        ),
      ),
    );
  }

  Widget _coverFallback() {
    return Container(
      decoration: BoxDecoration(
        gradient: LinearGradient(
          colors: [
            Theme.of(context).colorScheme.primaryContainer,
            Theme.of(context).colorScheme.tertiaryContainer,
          ],
        ),
      ),
    );
  }

  Widget _chip(String label) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
    decoration: BoxDecoration(
      color: Colors.black45,
      borderRadius: BorderRadius.circular(999),
    ),
    child: Text(
      label,
      style: TextStyle(
        color: Colors.white,
        fontSize: 12,
        fontWeight: FontWeight.w600,
      ),
    ),
  );
  Widget _restrictedPlaceholder() {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.lock_outline, size: 40),
            SizedBox(height: 12),
            Text(
              _ct(en: 'This community is private.', am: 'ይህ ማህበረሰብ የግል ነው።'),
            ),
            SizedBox(height: 8),
            FilledButton(
              key: const Key('community-request-button'),
              onPressed: _busyAction ? null : () => unawaited(_join()),
              child: Text(_ct(en: 'Request to join', am: 'ለመቀላቀል ጠይቅ')),
            ),
          ],
        ),
      ),
    );
  }

  Widget _postsTab() {
    if (_restrictedPrivate) return _restrictedPlaceholder();
    if (_postsLoading && _posts.isEmpty) {
      return Center(
        child: Padding(padding: EdgeInsets.all(16), child: AppListLoading()),
      );
    }
    if (_postsError != null && _posts.isEmpty) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(_postsError!),
            SizedBox(height: 8),
            FilledButton.tonal(
              onPressed: _loadPosts,
              child: Text(_ct(en: 'Retry', am: 'እንደገና ሞክር')),
            ),
          ],
        ),
      );
    }
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        if (_isActiveMember)
          Card(
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Column(
                children: [
                  TextField(
                    key: const Key('community-post-input'),
                    controller: _postController,
                    minLines: 2,
                    maxLines: 4,
                    decoration: InputDecoration(
                      hintText: _ct(
                        en: 'Share something with the community…',
                        am: 'ለማህበረሰቡ አንድ ነገር ያጋሩ…',
                      ),
                      border: const OutlineInputBorder(),
                    ),
                  ),
                  SizedBox(height: 8),
                  Align(
                    alignment: Alignment.centerRight,
                    child: FilledButton(
                      key: const Key('community-post-submit'),
                      onPressed: _createPost,
                      child: Text(_ct(en: 'Post', am: 'ለጥፍ')),
                    ),
                  ),
                ],
              ),
            ),
          ),
        if (_posts.isEmpty)
          Padding(
            padding: const EdgeInsets.all(24),
            child: Center(
              child: Text(_ct(en: 'No posts yet.', am: 'ገና ልጥፎች የሉም።')),
            ),
          ),
        for (final post in _posts)
          Card(
            key: Key('community-post-${post['id']}'),
            child: ListTile(
              title: Text(
                post['authorName']?.toString() ?? _ct(en: 'Member', am: 'አባል'),
              ),
              subtitle: Text(post['body']?.toString() ?? ''),
            ),
          ),
      ],
    );
  }

  Widget _chatTab() {
    if (_restrictedPrivate) return _restrictedPlaceholder();
    if (!_isActiveMember) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Text(
            _ct(en: 'Join the community to chat.', am: 'ለመወያየት ማህበረሰቡን ይቀላቀሉ።'),
            textAlign: TextAlign.center,
          ),
        ),
      );
    }
    return CommunityChatWidget(
      key: const Key('community-page-chat'),
      client: widget.client,
      communityId: widget.communityId,
      channels: _channels,
      selectedChannelId: _selectedChannelId,
      onChannelChanged: (id) => setState(() => _selectedChannelId = id),
      isManager: _isManager,
      canPost: _isActiveMember,
      communityType: _community['communityType']?.toString() ?? 'group',
      realtime: widget.realtime,
    );
  }

  Widget _membersTab() {
    if (_restrictedPrivate) return _restrictedPlaceholder();
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        if (_isManager && _requests.isNotEmpty) ...[
          Text(
            _ct(en: 'Join requests', am: 'የመቀላቀል ጥያቄዎች'),
            style: Theme.of(context).textTheme.titleMedium,
          ),
          SizedBox(height: 8),
          for (final request in _requests)
            Card(
              key: Key('community-request-${request['userId']}'),
              child: ListTile(
                title: Text(
                  request['displayName']?.toString() ??
                      _ct(en: 'Member', am: 'አባል'),
                ),
                subtitle: Text('@${request['handle'] ?? ''}'),
                trailing: Wrap(
                  spacing: 8,
                  children: [
                    TextButton(
                      key: Key('community-request-reject-${request['userId']}'),
                      onPressed: () =>
                          unawaited(_respondJoinRequest(request, false)),
                      child: Text(_ct(en: 'Reject', am: 'ውድቅ')),
                    ),
                    FilledButton.tonal(
                      key: Key(
                        'community-request-approve-${request['userId']}',
                      ),
                      onPressed: () =>
                          unawaited(_respondJoinRequest(request, true)),
                      child: Text(_ct(en: 'Approve', am: 'አጽድቅ')),
                    ),
                  ],
                ),
              ),
            ),
          SizedBox(height: 16),
        ],
        Text(
          _ct(en: 'Members', am: 'አባላት'),
          style: Theme.of(context).textTheme.titleMedium,
        ),
        SizedBox(height: 8),
        if (_members.isEmpty)
          Padding(
            padding: const EdgeInsets.all(12),
            child: Text(_ct(en: 'No members found.', am: 'ምንም አባል አልተገኘም።')),
          ),
        for (final member in _members)
          Card(
            key: Key('community-member-${member['userId']}'),
            child: ListTile(
              leading: CircleAvatar(child: Icon(Icons.person_outline)),
              title: Text(
                member['displayName']?.toString() ??
                    _ct(en: 'Member', am: 'አባል'),
              ),
              subtitle: Text(
                _roleLabel(member['role']?.toString() ?? 'member'),
              ),
              trailing: _memberActions(member),
            ),
          ),
      ],
    );
  }

  String _roleLabel(String role) {
    switch (role) {
      case 'owner':
        return _ct(en: 'Owner', am: 'ባለቤት');
      case 'admin':
        return _ct(en: 'Admin', am: 'አስተዳዳሪ');
      case 'moderator':
        return _ct(en: 'Moderator', am: 'አወያይ');
      default:
        return _ct(en: 'Member', am: 'አባል');
    }
  }

  Widget? _memberActions(Map<String, dynamic> member) {
    final role = member['role']?.toString() ?? 'member';
    final userId = member['userId']?.toString() ?? '';
    final isSelf = userId == widget.client.session?.user['id']?.toString();
    final items = <PopupMenuEntry<String>>[];
    if (_isManager && role != 'owner' && !isSelf) {
      items.add(
        PopupMenuItem(
          value: 'admin',
          child: Text(_ct(en: 'Make admin', am: 'አስተዳዳሪ አድርግ')),
        ),
      );
      items.add(
        PopupMenuItem(
          value: 'moderator',
          child: Text(_ct(en: 'Make moderator', am: 'አወያይ አድርግ')),
        ),
      );
      items.add(
        PopupMenuItem(
          value: 'member',
          child: Text(_ct(en: 'Make member', am: 'አባል አድርግ')),
        ),
      );
      items.add(
        PopupMenuItem(
          value: 'remove',
          child: Text(_ct(en: 'Remove', am: 'አስወግድ')),
        ),
      );
      items.add(
        PopupMenuItem(
          value: 'ban',
          child: Text(_ct(en: 'Ban', am: 'እገድ')),
        ),
      );
    }
    if (!isSelf) {
      items.add(
        PopupMenuItem(
          value: 'report',
          child: Text(_ct(en: 'Report', am: 'ሪፖርት አድርግ')),
        ),
      );
      items.add(
        PopupMenuItem(
          value: 'block',
          child: Text(_ct(en: 'Block', am: 'አግድ')),
        ),
      );
    }
    if (items.isEmpty) return null;
    return PopupMenuButton<String>(
      key: Key('community-member-actions-$userId'),
      onSelected: (value) {
        switch (value) {
          case 'admin':
          case 'moderator':
          case 'member':
            unawaited(_setRole(member, value));
            break;
          case 'remove':
            unawaited(_removeMember(member));
            break;
          case 'ban':
            unawaited(_banMember(member));
            break;
          case 'report':
            unawaited(_reportMember(member));
            break;
          case 'block':
            unawaited(_blockMember(member));
            break;
        }
      },
      itemBuilder: (_) => items,
    );
  }

  Widget _aboutTab() {
    final description = _community['description']?.toString() ?? '';
    final rules = _community['rules']?.toString() ?? '';
    final visibility = _community['visibility']?.toString() ?? 'public';
    final joinRequiresApproval = _community['joinRequiresApproval'] == true;
    final type = _community['communityType']?.toString() ?? 'group';
    final catalog = _community['catalog']?.toString() ?? '';
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  _ct(en: 'About', am: 'ስለ'),
                  style: Theme.of(context).textTheme.titleMedium,
                ),
                SizedBox(height: 8),
                Text(
                  description.isEmpty
                      ? _ct(en: 'No description yet.', am: 'ገና መግለጫ የለም።')
                      : description,
                ),
                SizedBox(height: 12),
                Text(
                  _ct(en: 'Rules', am: 'ደንቦች'),
                  style: Theme.of(context).textTheme.titleSmall
                      ?.copyWith(fontWeight: FontWeight.w700),
                ),
                SizedBox(height: 4),
                Text(
                  rules.isEmpty
                      ? _ct(
                          en: 'No rules published yet.',
                          am: 'ገና ደንቦች አልታተሙም።',
                        )
                      : rules,
                ),
                SizedBox(height: 12),
                _aboutRow(
                  _ct(en: 'Type', am: 'አይነት'),
                  type == 'channel'
                      ? _ct(en: 'Channel', am: 'ቻናል')
                      : _ct(en: 'Group', am: 'ቡድን'),
                ),
                _aboutRow(
                  _ct(en: 'Visibility', am: 'ታይነት'),
                  visibility == 'private'
                      ? _ct(en: 'Private', am: 'የግል')
                      : _ct(en: 'Public', am: 'ይፋዊ'),
                ),
                _aboutRow(
                  _ct(en: 'Join approval', am: 'የመቀላቀል ማጽደቅ'),
                  joinRequiresApproval
                      ? _ct(en: 'Required', am: 'ያስፈልጋል')
                      : _ct(en: 'Not required', am: 'አያስፈልግም'),
                ),
                if (catalog.isNotEmpty)
                  _aboutRow(_ct(en: 'Catalog', am: 'ካታሎግ'), catalog),
                SizedBox(height: 12),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: [
                    OutlinedButton.icon(
                      key: const Key('community-copy-invite-about'),
                      onPressed: _shareInvite,
                      icon: Icon(Icons.link),
                      label: Text(
                        _ct(en: 'Copy invite link', am: 'የግብዣ አገናኝ ቅዳ'),
                      ),
                    ),
                    OutlinedButton.icon(
                      onPressed: _reportCommunity,
                      icon: Icon(Icons.flag_outlined),
                      label: Text(
                        _ct(en: 'Report community', am: 'ማህበረሰብ ሪፖርት አድርግ'),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }

  Widget _aboutRow(String label, String value) => Padding(
    padding: const EdgeInsets.symmetric(vertical: 4),
    child: Row(
      children: [
        SizedBox(
          width: 120,
          child: Text(label, style: TextStyle(fontWeight: FontWeight.w600)),
        ),
        Expanded(child: Text(value)),
      ],
    ),
  );
}

class _TabBarDelegate extends SliverPersistentHeaderDelegate {
  _TabBarDelegate(this.tabBar);
  final TabBar tabBar;
  @override
  double get minExtent => tabBar.preferredSize.height;
  @override
  double get maxExtent => tabBar.preferredSize.height;
  @override
  Widget build(
    BuildContext context,
    double shrinkOffset,
    bool overlapsContent,
  ) {
    return Material(
      color: Theme.of(context).scaffoldBackgroundColor,
      child: tabBar,
    );
  }

  @override
  bool shouldRebuild(covariant _TabBarDelegate oldDelegate) => false;
}

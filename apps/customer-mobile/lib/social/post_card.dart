part of '../main.dart';

/// Expanded post bodies survive feed recycling so scrolling away and back does
/// not collapse a post the reader opened. Keyed by post id and bounded.
final Set<String> _socialExpandedBodyIds = <String>{};
const int _socialExpandedBodyLimit = 256;

void _rememberSocialBodyExpanded(String postId, bool expanded) {
  if (postId.isEmpty) return;
  _socialExpandedBodyIds.remove(postId);
  if (expanded) {
    _socialExpandedBodyIds.add(postId);
    while (_socialExpandedBodyIds.length > _socialExpandedBodyLimit) {
      _socialExpandedBodyIds.remove(_socialExpandedBodyIds.first);
    }
  }
}

class _SocialPostBody extends StatefulWidget {
  const _SocialPostBody({required this.postId, required this.body});

  final String postId;
  final String body;

  @override
  State<_SocialPostBody> createState() => _SocialPostBodyState();
}

class _SocialPostBodyState extends State<_SocialPostBody> {
  late bool _expanded = _socialExpandedBodyIds.contains(widget.postId);

  @override
  void didUpdateWidget(covariant _SocialPostBody oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.postId != widget.postId) {
      _expanded = _socialExpandedBodyIds.contains(widget.postId);
    }
  }

  void _toggle() {
    final next = !_expanded;
    setState(() => _expanded = next);
    _rememberSocialBodyExpanded(widget.postId, next);
  }

  @override
  Widget build(BuildContext context) {
    final bodyStyle = DefaultTextStyle.of(context).style
        .merge(const TextStyle(fontSize: 15, height: 1.4));
    return Padding(
      padding: const EdgeInsets.fromLTRB(
        AppSpace.x4,
        0,
        AppSpace.x4,
        AppSpace.x3,
      ),
      child: LayoutBuilder(
        builder: (context, constraints) {
          final textDirection =
              Directionality.maybeOf(context) ?? TextDirection.ltr;
          final textScaler = MediaQuery.textScalerOf(context);
          final locale = Localizations.maybeLocaleOf(context);
          var overflows = false;
          if (constraints.maxWidth.isFinite && constraints.maxWidth > 0) {
            final painter = TextPainter(
              text: TextSpan(text: widget.body, style: bodyStyle),
              maxLines: 4,
              ellipsis: '…',
              textAlign: TextAlign.start,
              textDirection: textDirection,
              textScaler: textScaler,
              locale: locale,
            )..layout(maxWidth: constraints.maxWidth);
            overflows = painter.didExceedMaxLines;
            painter.dispose();
          }
          final expanded = _expanded;
          return Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              AnimatedSize(
                duration: reduceMotionOf(context)
                    ? Duration.zero
                    : AppMotion.fast,
                curve: AppMotion.curve,
                alignment: Alignment.topLeft,
                child: SizedBox(
                  width: double.infinity,
                  child: Text(
                    widget.body,
                    key: ValueKey('social-post-body-${widget.postId}'),
                    style: bodyStyle,
                    maxLines: expanded ? null : 4,
                    overflow: expanded
                        ? TextOverflow.visible
                        : TextOverflow.ellipsis,
                    textAlign: TextAlign.start,
                    textDirection: textDirection,
                  ),
                ),
              ),
              if (overflows || expanded)
                Padding(
                  padding: const EdgeInsets.only(top: 2),
                  child: GestureDetector(
                    key: ValueKey('social-more-${widget.postId}'),
                    behavior: HitTestBehavior.opaque,
                    onTap: _toggle,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(
                        horizontal: 4,
                        vertical: 4,
                      ),
                      child: Text(
                        expanded ? 'Less' : 'More',
                        style: TextStyle(
                          fontSize: 13,
                          height: 1.2,
                          fontWeight: FontWeight.w600,
                          color: AppColors.muted(context),
                        ),
                      ),
                    ),
                  ),
                ),
            ],
          );
        },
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

class _RepostCaptionSheet extends StatefulWidget {
  const _RepostCaptionSheet();

  @override
  State<_RepostCaptionSheet> createState() => _RepostCaptionSheetState();
}

class _RepostCaptionSheetState extends State<_RepostCaptionSheet> {
  final TextEditingController _controller = TextEditingController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.fromLTRB(
      16,
      16,
      16,
      MediaQuery.viewInsetsOf(context).bottom + 16,
    ),
    child: Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          'Repost',
          style: Theme.of(
            context,
          ).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800),
        ),
        const SizedBox(height: 8),
        TextField(
          controller: _controller,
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
            onPressed: () => Navigator.pop(context, _controller.text.trim()),
            child: const Text('Repost'),
          ),
        ),
      ],
    ),
  );
}

class _SocialPostDetailScreen extends StatelessWidget {
  const _SocialPostDetailScreen({
    required this.client,
    required this.post,
    required this.onChanged,
    required this.onMessage,
    this.realtime,
  });
  final ApiClient client;
  final Map<String, dynamic> post;
  final Future<void> Function() onChanged;
  final Future<void> Function(Map<String, dynamic>) onMessage;
  final _SocialRealtime? realtime;

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text('Post')),
    body: ListView(
      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      children: [
        _SocialPostCard(
          key: ValueKey(post['id']),
          client: client,
          post: post,
          realtime: realtime,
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
  ValueNotifier<Map<String, Map<String, dynamic>>>? _postStatsNotifier;
  Map<String, dynamic>? _lastAppliedStats;
  bool busyBookmark = false;
  bool busyRepost = false;
  bool busyShare = false;

  @override
  void initState() {
    super.initState();
    _followStore = _SocialFollowStore.forClient(widget.client);
    _followStore.addListener(_onFollowStoreChanged);
    _bindPostStats();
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

  void _bindPostStats() {
    _postStatsNotifier?.removeListener(_handlePostStatsChanged);
    _postStatsNotifier =
        widget.realtime?.service.postStats ?? widget.client.realtime.postStats;
    _postStatsNotifier!.addListener(_handlePostStatsChanged);
    final postId = post['id']?.toString();
    final stats = postId == null ? null : _postStatsNotifier!.value[postId];
    if (stats != null) {
      _lastAppliedStats = stats;
      _applyPostStats(stats);
    }
  }

  void _handlePostStatsChanged() {
    final postId = post['id']?.toString();
    if (postId == null) return;
    final stats = _postStatsNotifier?.value[postId];
    if (stats == null || identical(stats, _lastAppliedStats)) return;
    _lastAppliedStats = stats;
    if (!mounted) return;
    setState(() => _applyPostStats(stats));
  }

  void _applyPostStats(Map<String, dynamic> event) {
    if (event['likeCount'] is num) post['likeCount'] = event['likeCount'];
    if (event['commentCount'] is num) {
      post['commentCount'] = event['commentCount'];
    }
    if (event['shareCount'] is num) post['shareCount'] = event['shareCount'];
    if (event['repostCount'] is num) {
      post['repostCount'] = event['repostCount'];
    }
    final myId =
        (client.session?.user['id'] ?? client.session?.user['userId'])
            ?.toString();
    if (event['viewerReposted'] is bool &&
        myId != null &&
        event['actorUserId']?.toString() == myId) {
      post['viewerReposted'] = event['viewerReposted'];
    }
  }

  @override
  void dispose() {
    _followStore.removeListener(_onFollowStoreChanged);
    _postStatsNotifier?.removeListener(_handlePostStatsChanged);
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
    if (oldWidget.realtime != widget.realtime ||
        oldWidget.client != widget.client) {
      _bindPostStats();
    }
    if (oldWidget.post != widget.post) {
      final incoming = Map<String, dynamic>.from(widget.post);
      final likeBusy = _likeInFlight || _queuedLike != null;
      final preserveLike = likeBusy || _hasRecentLikeConfirmation;
      if (likeBusy || busyBookmark || busyRepost || busyShare || preserveLike) {
        // Keep in-flight viewer state stable; refresh only non-action fields.
        post['body'] = incoming['body'] ?? post['body'];
        post['editedAt'] = incoming['editedAt'];
        post['commentCount'] = incoming['commentCount'] ?? post['commentCount'];
        post['shareCount'] = incoming['shareCount'] ?? post['shareCount'];
        post['repostCount'] = incoming['repostCount'] ?? post['repostCount'];
        if (!busyRepost && incoming['viewerReposted'] is bool) {
          post['viewerReposted'] = incoming['viewerReposted'];
        }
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
  ButtonStyle get _postActionStyle => TextButton.styleFrom(
    minimumSize: const Size(40, 48),
    padding: const EdgeInsets.symmetric(horizontal: 2),
    tapTargetSize: MaterialTapTargetSize.padded,
    textStyle: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600),
  );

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
      useSafeArea: true,
      backgroundColor: Colors.transparent,
      builder: (_) => DraggableScrollableSheet(
        initialChildSize: 0.85,
        minChildSize: 0.5,
        maxChildSize: 1,
        expand: false,
        builder: (context, scrollController) => _SocialCommentsSheet(
          client: client,
          postId: post['id'].toString(),
          realtime: widget.realtime,
          dragScrollController: scrollController,
        ),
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

  Future<void> _toggleRepost() async {
    final postId = post['id']?.toString();
    if (postId == null) return;
    await _submitRepost(postId);
  }

  Future<void> _repostWithCaption() async {
    if (busyRepost || post['viewerReposted'] == true) return;
    final postId = post['id']?.toString();
    if (postId == null) return;
    final caption = await showModalBottomSheet<String>(
      context: context,
      isScrollControlled: true,
      builder: (_) => const _RepostCaptionSheet(),
    );
    if (caption == null) return;
    await _submitRepost(postId, caption: caption);
  }

  Future<void> _submitRepost(String postId, {String? caption}) async {
    if (busyRepost) return;
    setState(() => busyRepost = true);
    try {
      if (post['viewerReposted'] == true) {
        final result = asMap(
          await client.delete('/v1/social/posts/$postId/repost'),
        );
        if (!mounted) return;
        setState(() {
          post['viewerReposted'] = result['reposted'] is bool
              ? result['reposted'] == true
              : false;
          final count = (result['repostCount'] as num?)?.toInt();
          if (count != null) post['repostCount'] = count;
        });
        onNotice('Repost removed.');
      } else {
        final result = asMap(
          await client.post(
            '/v1/social/posts/$postId/repost',
            caption == null || caption.isEmpty
                ? const <String, dynamic>{}
                : {'caption': caption},
          ),
        );
        if (!mounted) return;
        setState(() {
          post['viewerReposted'] = result['reposted'] is bool
              ? result['reposted'] == true
              : true;
          final count = (result['repostCount'] as num?)?.toInt();
          if (count != null) post['repostCount'] = count;
        });
        onNotice('Reposted.');
      }
    } catch (cause) {
      onNotice(cause.toString());
    } finally {
      if (mounted) setState(() => busyRepost = false);
    }
  }

  Future<void> _recordShare(String postId, String channel) async {
    final result = asMap(
      await client.post('/v1/social/posts/$postId/share', {'channel': channel}),
    );
    if (!mounted) return;
    final count = (result['shareCount'] as num?)?.toInt();
    if (count != null) setState(() => post['shareCount'] = count);
  }

  Future<void> _performCopyLink(String postId) async {
    final link = socialPostPublicUrl(postId);
    await Clipboard.setData(ClipboardData(text: link));
    await _recordShare(postId, 'copy_link');
  }

  Future<void> _share() async {
    if (busyShare) return;
    final postId = post['id']?.toString();
    if (postId == null) return;
    final choice = await showModalBottomSheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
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
    if (choice == null || !mounted) return;
    final link = socialPostPublicUrl(postId);
    try {
      setState(() => busyShare = true);
      if (choice == 'copy') {
        await _performCopyLink(postId);
        onNotice('Link copied.');
        return;
      }
      await _recordShare(postId, 'external');
      if (!mounted) return;
      final box = context.findRenderObject() as RenderBox?;
      final origin = box != null && box.hasSize
          ? box.localToGlobal(Offset.zero) & box.size
          : null;
      await SharePlus.instance.share(
        ShareParams(
          text: link,
          subject: 'Post by ${post['authorName'] ?? 'Parchxa creator'}',
          sharePositionOrigin: origin,
        ),
      );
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
            SizedBox(height: 10),
            TextField(
              controller: controller,
              maxLength: 2000,
              maxLines: 5,
              minLines: 2,
              decoration: const InputDecoration(border: OutlineInputBorder()),
            ),
            SizedBox(height: 8),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                onPressed: () => Navigator.pop(ctx, true),
                child: Text('Save'),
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
    if (busyShare) return;
    final postId = post['id']?.toString();
    if (postId == null) return;
    setState(() => busyShare = true);
    try {
      await _performCopyLink(postId);
      onNotice('Link copied.');
    } catch (cause) {
      onNotice(cause.toString());
    } finally {
      if (mounted) setState(() => busyShare = false);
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
        title: Text('Delete this post?'),
        content: Text('The post will be removed from feeds.'),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context, false),
            child: Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, true),
            child: Text('Delete'),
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
    final authorType = post['authorType']?.toString();
    final authorHandle = post['authorHandle']?.toString().trim();
    final authorMeta = [
      if (authorType == 'merchant') 'Merchant',
      if (authorType == 'business') 'Organization',
      if (authorHandle != null && authorHandle.isNotEmpty) '@$authorHandle',
      date == null
          ? 'Recently'
          : '${date.toLocal().month}/${date.toLocal().day}',
      if (post['editedAt'] != null) 'Edited',
    ].join(' · ');
    return Padding(
      padding: const EdgeInsets.only(bottom: AppSpace.x2),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Material(
            color: Colors.transparent,
            child: ListTile(
              contentPadding: const EdgeInsets.symmetric(
                horizontal: AppSpace.x4,
              ),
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
                style: AppTextStyles.sectionTitle(context),
              ),
              subtitle: Text(
                authorMeta,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: AppTextStyles.metadata(context).copyWith(fontSize: 12),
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
                          final authorUserId = post['authorUserId']?.toString();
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
            _SocialPostBody(
              postId: post['id']?.toString() ?? '',
              body: post['body'].toString(),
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
              padding: const EdgeInsets.fromLTRB(
                AppSpace.x4,
                AppSpace.x2,
                AppSpace.x4,
                0,
              ),
              child: Material(
                color: Theme.of(context).colorScheme.surfaceContainerLow,
                borderRadius: BorderRadius.circular(AppRadius.control),
                child: InkWell(
                  borderRadius: BorderRadius.circular(AppRadius.control),
                  onTap: () => _openMerchant(
                    context,
                    product['merchantId']?.toString(),
                    initialProductId: product['id']?.toString(),
                  ),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(
                      horizontal: AppSpace.x3,
                      vertical: AppSpace.x2,
                    ),
                    child: Row(
                      children: [
                        Icon(
                          Icons.shopping_bag_outlined,
                          color: Theme.of(context).colorScheme.primary,
                        ),
                        const SizedBox(width: AppSpace.x2),
                        Expanded(
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Text(
                                product['name']?.toString() ??
                                    'Featured product',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: AppTextStyles.body(context)
                                    .copyWith(fontWeight: FontWeight.w700),
                              ),
                              Text(
                                '${product['merchantName'] ?? 'Merchant'} · ${money(product['priceMinor'] as num?, product['currency']?.toString())}',
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: AppTextStyles.metadata(context),
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(width: AppSpace.x2),
                        Icon(
                          Icons.arrow_forward_rounded,
                          color: Theme.of(context).colorScheme.onSurfaceVariant,
                        ),
                      ],
                    ),
                  ),
                ),
              ),
            ),
          if (promotion.isNotEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(
                AppSpace.x4,
                AppSpace.x2,
                AppSpace.x4,
                0,
              ),
              child: Material(
                color: Theme.of(context).colorScheme.primaryContainer,
                borderRadius: BorderRadius.circular(AppRadius.control),
                child: Padding(
                  padding: const EdgeInsets.all(AppSpace.x3),
                  child: Row(
                    children: [
                      Icon(
                        Icons.sell_outlined,
                        color: Theme.of(context).colorScheme.primary,
                      ),
                      const SizedBox(width: AppSpace.x2),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              promotion['name']?.toString() ?? 'Special offer',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: AppTextStyles.body(context)
                                  .copyWith(fontWeight: FontWeight.w700),
                            ),
                            Text(
                              '${promotion['merchantName'] ?? ''}${promotion['code'] == null ? '' : ' · code ${promotion['code']}'}',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: AppTextStyles.metadata(context),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          const Padding(
            padding: EdgeInsets.only(top: AppSpace.x2),
            child: Divider(height: 1),
          ),
          Row(
            children: [
              Expanded(
                child: TextButton.icon(
                  key: ValueKey('social-like-${post['id']}'),
                  onPressed: _toggleLike,
                  style: _postActionStyle,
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
                      size: 20,
                      color: post['viewerLiked'] == true
                          ? AppColors.primary(context)
                          : null,
                    ),
                  ),
                  label: Text('${post['likeCount'] ?? 0}'),
                ),
              ),
              Expanded(
                child: TextButton.icon(
                  key: ValueKey('social-comment-${post['id']}'),
                  onPressed: () => _openComments(context),
                  style: _postActionStyle,
                  icon: const Icon(Icons.mode_comment_outlined, size: 20),
                  label: Text('${post['commentCount'] ?? 0}'),
                ),
              ),
              Expanded(
                child: TextButton.icon(
                  key: ValueKey('social-repost-${post['id']}'),
                  onPressed: busyRepost ? null : _toggleRepost,
                  onLongPress: post['viewerReposted'] == true || busyRepost
                      ? null
                      : _repostWithCaption,
                  style: _postActionStyle,
                  icon: Icon(
                    post['viewerReposted'] == true
                        ? Icons.repeat_on_rounded
                        : Icons.repeat_rounded,
                    size: 20,
                    color: post['viewerReposted'] == true
                        ? AppColors.primary(context)
                        : null,
                  ),
                  label: Text('${post['repostCount'] ?? 0}'),
                ),
              ),
              Expanded(
                child: TextButton.icon(
                  key: ValueKey('social-share-${post['id']}'),
                  onPressed: busyShare ? null : _share,
                  style: _postActionStyle,
                  icon: const Icon(Icons.share_outlined, size: 20),
                  label: Text('${post['shareCount'] ?? 0}'),
                ),
              ),
              IconButton(
                key: ValueKey('social-save-${post['id']}'),
                tooltip: post['viewerBookmarked'] == true ? 'Saved' : 'Save',
                onPressed: busyBookmark ? null : _toggleBookmark,
                style: IconButton.styleFrom(
                  minimumSize: const Size(48, 48),
                  tapTargetSize: MaterialTapTargetSize.padded,
                ),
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

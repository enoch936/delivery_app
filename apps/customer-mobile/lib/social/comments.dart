part of '../main.dart';

class _SocialCommentsSheet extends StatefulWidget {
  const _SocialCommentsSheet({
    required this.client,
    required this.postId,
    this.realtime,
    this.dragScrollController,
  });
  final ApiClient client;
  final String postId;
  final _SocialRealtime? realtime;
  final ScrollController? dragScrollController;
  @override
  State<_SocialCommentsSheet> createState() => _SocialCommentsSheetState();
}

class _SocialCommentsSheetState extends State<_SocialCommentsSheet> {
  final controller = TextEditingController();
  final focus = FocusNode();
  final Map<String, GlobalKey> _commentKeys = <String, GlobalKey>{};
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
    '😀',
    '😂',
    '🥰',
    '😍',
    '🤩',
    '😎',
    '🤔',
    '😢',
    '🙏',
    '👏',
    '👍',
    '❤️',
    '🔥',
    '✨',
    '🎉',
    '💯',
    '🚚',
    '📦',
    '🛍️',
    '🍲',
    '☕',
    '🌱',
    '🛡️',
    '🤝',
  ];

  StreamSubscription<RealtimeEvent>? _sub;
  StreamSubscription<String>? _readCacheSub;

  String get _firstPagePath =>
      '/v1/social/posts/${widget.postId}/comments?limit=50&offset=0';

  @override
  void initState() {
    super.initState();
    final cached = widget.client.readCached(_firstPagePath);
    if (cached is Map) {
      final items = asList(cached['items']);
      if (items.isNotEmpty) {
        comments = items;
        loading = false;
        hasMore = items.length >= 50;
      }
    }
    _readCacheSub = widget.client.cacheUpdates.listen(_onReadCacheUpdated);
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

  void _onReadCacheUpdated(String path) {
    if (!mounted || path != _firstPagePath) return;
    if (sending || loadingMore) return;
    final cached = widget.client.readCached(path);
    if (cached is! Map) return;
    final items = asList(cached['items']);
    if (items.isEmpty && comments.isNotEmpty) return;
    setState(() {
      comments = mergeFeedItemsInPlace(comments, items, maxItems: 200);
      hasMore = items.length >= 50;
      loading = false;
    });
  }

  @override
  void dispose() {
    _sub?.cancel();
    _readCacheSub?.cancel();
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

  bool get _canSend {
    final text = controller.text.trim();
    return !sending &&
        !uploadingMedia &&
        (text.isNotEmpty || pendingMedia != null) &&
        text.length <= 2000;
  }

  Future<void> _send() async {
    final text = controller.text.trim();
    if ((text.isEmpty && pendingMedia == null) ||
        text.length > 2000 ||
        sending) {
      return;
    }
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
    final file = await ImagePicker().pickImage(
      source: ImageSource.gallery,
      imageQuality: 85,
    );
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
      await _uploadCommentMedia(
        XFile(path, name: 'voice-note.m4a', mimeType: 'audio/mp4'),
      );
      return;
    }
    final allowed = await _recorder.hasPermission();
    if (!allowed) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Microphone permission is needed for voice comments.',
            ),
          ),
        );
      }
      return;
    }
    final path =
        '${Directory.systemTemp.path}/comment-voice-${DateTime.now().millisecondsSinceEpoch}.m4a';
    await _recorder.start(
      const RecordConfig(
        encoder: AudioEncoder.aacLc,
        bitRate: 96000,
        sampleRate: 44100,
      ),
      path: path,
    );
    if (mounted) setState(() => recording = true);
  }

  Future<void> _uploadCommentMedia(XFile file) async {
    if (mounted) setState(() => uploadingMedia = true);
    String? uploadId;
    try {
      final bytes = await file.readAsBytes();
      final lower = file.name.toLowerCase();
      final contentType =
          file.mimeType != null &&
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
                : lower.endsWith('.jpg') || lower.endsWith('.jpeg')
                ? 'image/jpeg'
                : 'audio/mpeg');
      final checksum = sha256.convert(bytes).toString();
      final upload = asMap(
        await widget.client.post('/v1/social/media/uploads', {
          'fileName': file.name,
          'contentType': contentType,
          'sizeBytes': bytes.length,
          'checksumSha256': checksum,
        }),
      );
      uploadId = upload['uploadId']?.toString();
      if (uploadId == null || uploadId.isEmpty) {
        throw Exception('Upload could not start.');
      }
      final chunkSize =
          (upload['chunkSizeBytes'] as num?)?.toInt() ?? (512 * 1024);
      for (
        var index = 0, offset = 0;
        offset < bytes.length;
        index++, offset += chunkSize
      ) {
        final end = (offset + chunkSize).clamp(0, bytes.length);
        final chunk = bytes.sublist(offset, end);
        await widget.client.put(
          '/v1/social/media/uploads/$uploadId/chunks/$index',
          {
            'dataBase64': base64Encode(chunk),
            'checksumSha256': sha256.convert(chunk).toString(),
          },
        );
      }
      await widget.client.post(
        '/v1/social/media/uploads/$uploadId/complete',
        const {},
      );
      if (mounted) {
        setState(
          () => pendingMedia = (
            uploadId: uploadId!,
            contentType: contentType,
            name: file.name,
          ),
        );
      }
    } catch (cause) {
      if (uploadId != null) {
        try {
          await widget.client.delete('/v1/social/media/uploads/$uploadId');
        } catch (_) {}
      }
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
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

  void _startReply(Map<String, dynamic> item) {
    final commentId = item['id']?.toString();
    setState(() {
      replyToId = commentId;
      replyToName = item['authorName']?.toString() ?? 'Member';
      editingId = null;
      controller.clear();
    });
    focus.requestFocus();
    if (commentId == null) return;
    final key = _commentKeys[commentId];
    final ctx = key?.currentContext;
    if (ctx != null) {
      unawaited(
        Scrollable.ensureVisible(
          ctx,
          duration: reduceMotionOf(context) ? Duration.zero : AppMotion.fast,
          curve: AppMotion.curve,
          alignment: 0.2,
        ),
      );
    }
  }

  void _startEdit(Map<String, dynamic> item) {
    setState(() {
      editingId = item['id']?.toString();
      replyToId = null;
      replyToName = null;
      controller.text = item['body']?.toString() ?? '';
      controller.selection = TextSelection.collapsed(
        offset: controller.text.length,
      );
    });
    focus.requestFocus();
  }

  void _clearComposerMode() {
    setState(() {
      replyToId = null;
      replyToName = null;
      editingId = null;
      controller.clear();
    });
  }

  String get _composerHint {
    if (editingId != null) return 'Edit your comment...';
    if (replyToName != null) return 'Write a reply...';
    return 'Add a comment...';
  }

  String _myName() {
    final user = widget.client.session?.user;
    final map = asMap(user);
    if (map.isEmpty) return 'You';
    final name = (map['name'] ?? map['displayName'] ?? map['fullName'])
        ?.toString()
        .trim();
    return (name == null || name.isEmpty) ? 'You' : name;
  }

  String? _myAvatarUrl() {
    final user = widget.client.session?.user;
    final map = asMap(user);
    if (map.isEmpty) return null;
    final raw =
        (map['avatarUrl'] ?? map['photoUrl'] ?? map['avatar_url'])?.toString();
    final value = raw?.trim();
    if (value == null || value.isEmpty) return null;
    return value;
  }

  @override
  Widget build(BuildContext context) {
    final myId = widget.client.session?.user['id']?.toString();
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    final surface = scheme.surface;
    final bottomInset = MediaQuery.viewInsetsOf(context).bottom;
    return Container(
      decoration: BoxDecoration(
        color: surface,
        borderRadius: const BorderRadius.vertical(top: Radius.circular(24)),
      ),
      child: SafeArea(
        top: false,
        child: Padding(
          padding: EdgeInsets.fromLTRB(
            AppSpace.x4,
            AppSpace.x2,
            AppSpace.x4,
            bottomInset > 0 ? bottomInset + AppSpace.x2 : AppSpace.x3,
          ),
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
                style: theme.textTheme.titleLarge?.copyWith(
                  fontWeight: FontWeight.w800,
                ),
              ),
              const SizedBox(height: AppSpace.x2),
              Expanded(child: _buildCommentList(myId)),
              _buildComposer(myId),
            ],
          ),
        ),
      ),
    );
  }

  Widget _buildCommentList(String? myId) {
    if (loading) {
      return _CommentListSkeleton(controller: widget.dragScrollController);
    }
    if (comments.isEmpty) {
      return ListView(
        controller: widget.dragScrollController,
        physics: const AlwaysScrollableScrollPhysics(),
        children: [
          const SizedBox(height: 56),
          Icon(
            Icons.mode_comment_outlined,
            size: 44,
            color: AppColors.muted(context),
          ),
          const SizedBox(height: AppSpace.x3),
          Text(
            'Start the conversation',
            textAlign: TextAlign.center,
            style: AppTextStyles.sectionTitle(context),
          ),
          const SizedBox(height: AppSpace.x2),
          Text(
            'Be the first to share a kind thought.',
            textAlign: TextAlign.center,
            style: AppTextStyles.metadata(context),
          ),
        ],
      );
    }
    return ListView.builder(
      controller: widget.dragScrollController,
      keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
      padding: const EdgeInsets.only(bottom: AppSpace.x2),
      itemCount: comments.length + (hasMore ? 1 : 0),
      itemBuilder: (_, index) {
        if (index >= comments.length) {
          return Padding(
            padding: const EdgeInsets.symmetric(vertical: 8),
            child: Center(
              child: TextButton(
                onPressed: loadingMore ? null : () => _load(more: true),
                child: Text(loadingMore ? 'Loading...' : 'Load more'),
              ),
            ),
          );
        }
        final item = asMap(comments[index]);
        return _buildCommentItem(item, myId);
      },
    );
  }

  Widget _buildCommentItem(Map<String, dynamic> item, String? myId) {
    final mine = myId != null && item['authorUserId']?.toString() == myId;
    final isReply = item['parentCommentId'] != null;
    final commentId = item['id']?.toString() ?? 'idx-${item.hashCode}';
    final key = _commentKeys.putIfAbsent(commentId, () => GlobalKey());
    final name = item['authorName']?.toString() ?? 'Member';
    final body = item['body']?.toString() ?? '';
    final liked = item['viewerReacted'] == true;
    final reactionCount = (item['reactionCount'] as num? ?? 0).toInt();
    return Padding(
      key: key,
      padding: EdgeInsets.only(
        left: isReply ? 20 : 0,
        top: 6,
        bottom: 6,
      ),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (isReply)
            Container(
              width: 2,
              margin: const EdgeInsets.only(right: 10, top: 4, bottom: 4),
              decoration: BoxDecoration(
                color: AppColors.border(context),
                borderRadius: BorderRadius.circular(2),
              ),
            ),
          Semantics(
            button: true,
            label: 'Open $name profile',
            child: InkWell(
              customBorder: const CircleBorder(),
              onTap: () => _openCommentAuthor(item),
              child: Padding(
                padding: const EdgeInsets.all(2),
                child: _SocialAvatar(
                  client: widget.client,
                  url: item['authorAvatarUrl']?.toString(),
                  name: name,
                  radius: 18,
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
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: InkWell(
                        onTap: () => _openCommentAuthor(item),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(vertical: 2),
                          child: Text.rich(
                            TextSpan(
                              children: [
                                TextSpan(
                                  text: name,
                                  style: AppTextStyles.body(context).copyWith(
                                    fontWeight: FontWeight.w700,
                                    fontSize: 13,
                                    height: 1.3,
                                  ),
                                ),
                                const TextSpan(text: '  '),
                                TextSpan(
                                  text:
                                      '${item['editedAt'] != null ? 'edited · ' : ''}${_timeAgo(item['createdAt']?.toString())}',
                                  style: AppTextStyles.metadata(context)
                                      .copyWith(fontSize: 11, height: 1.3),
                                ),
                              ],
                            ),
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
                if (body.isNotEmpty) ...[
                  const SizedBox(height: 4),
                  Text(
                    body,
                    style: AppTextStyles.body(context).copyWith(
                      fontSize: 14,
                      height: 1.45,
                      color: AppColors.onSurface(context),
                    ),
                  ),
                ],
                _buildCommentMedia(item),
                const SizedBox(height: 6),
                Row(
                  children: [
                    _CommentAction(
                      key: ValueKey<String>('comment-like-$commentId'),
                      label: liked ? 'Liked $reactionCount' : 'Like $reactionCount',
                      semanticLabel: liked
                          ? 'Unlike comment, $reactionCount likes'
                          : 'Like comment, $reactionCount likes',
                      onTap: () => _toggleReaction(item),
                      color: liked
                          ? AppColors.primary(context)
                          : AppColors.muted(context),
                    ),
                    const SizedBox(width: 6),
                    _CommentAction(
                      key: ValueKey<String>('comment-reply-$commentId'),
                      label: 'Reply',
                      semanticLabel: 'Reply to $name',
                      onTap: () => _startReply(item),
                      color: AppColors.muted(context),
                    ),
                    if (mine) ...[
                      const SizedBox(width: 6),
                      _CommentAction(
                        key: ValueKey<String>('comment-edit-$commentId'),
                        label: 'Edit',
                        semanticLabel: 'Edit your comment',
                        onTap: () => _startEdit(item),
                        color: AppColors.muted(context),
                      ),
                      const SizedBox(width: 6),
                      _CommentAction(
                        key: ValueKey<String>('comment-delete-$commentId'),
                        label: 'Delete',
                        semanticLabel: 'Delete your comment',
                        onTap: () => _deleteComment(item),
                        color: AppColors.error(context),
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
  }

  Widget _buildCommentMedia(Map<String, dynamic> item) {
    final mediaList = item['media'] is List ? asList(item['media']) : const <Map<String, dynamic>>[];
    if (mediaList.isEmpty) return const SizedBox.shrink();
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: mediaList.map((raw) {
        final media = asMap(raw);
        final type = media['contentType']?.toString() ?? '';
        final url =
            _socialAbsoluteUrl(media['url']?.toString()) ??
            media['url']?.toString() ??
            '';
        if (type.startsWith('image/')) {
          return Padding(
            padding: const EdgeInsets.only(top: 8),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(12),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxHeight: 220),
                child: AppNetworkImage(
                  url: url,
                  fit: BoxFit.cover,
                  fallback: SizedBox(
                    height: 120,
                    child: ColoredBox(color: AppColors.surfaceLow(context)),
                  ),
                ),
              ),
            ),
          );
        }
        if (type.startsWith('video/')) {
          final id = media['id']?.toString() ?? url;
          final active = _playingCommentMedia == id;
          return Padding(
            padding: const EdgeInsets.only(top: 8),
            child: ClipRRect(
              borderRadius: BorderRadius.circular(12),
              child: GestureDetector(
                onTap: () => setState(
                  () => _playingCommentMedia = active ? null : id,
                ),
                child: _SocialVideo(
                  client: widget.client,
                  path: url,
                  posterUrl: media['thumbnailUrl']?.toString(),
                  hlsUrl: media['hlsUrl']?.toString(),
                  blurPlaceholderUrl: blurPlaceholderUrlFromMedia(media),
                  aspectRatio: rawMediaAspectRatio(media) ?? (16 / 9),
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
          padding: const EdgeInsets.only(top: 8),
          child: Semantics(
            button: true,
            label: playing ? 'Pause voice note' : 'Play voice note',
            child: InkWell(
              borderRadius: BorderRadius.circular(12),
              onTap: () async {
                try {
                  if (playing) {
                    await _audioPlayer.pause();
                    if (mounted) {
                      setState(() => _playingCommentMedia = null);
                    }
                  } else {
                    await _audioPlayer.play(UrlSource(url));
                    if (mounted) {
                      setState(() => _playingCommentMedia = id);
                    }
                    _audioPlayer.onPlayerComplete.first.then((_) {
                      if (mounted && _playingCommentMedia == id) {
                        setState(() => _playingCommentMedia = null);
                      }
                    });
                  }
                } catch (cause) {
                  if (!mounted) return;
                  ScaffoldMessenger.of(context).showSnackBar(
                    SnackBar(content: Text(cause.toString())),
                  );
                }
              },
              child: Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 12,
                  vertical: 10,
                ),
                decoration: BoxDecoration(
                  color: AppColors.surfaceLow(context),
                  borderRadius: BorderRadius.circular(12),
                  border: Border.all(color: AppColors.border(context)),
                ),
                child: Row(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    Icon(
                      playing
                          ? Icons.pause_circle_filled_rounded
                          : Icons.play_circle_fill_rounded,
                      color: AppColors.primary(context),
                    ),
                    const SizedBox(width: 8),
                    Text(
                      type.startsWith('audio/') ? 'Voice note' : 'Media',
                      style: AppTextStyles.body(context)
                          .copyWith(fontWeight: FontWeight.w600),
                    ),
                  ],
                ),
              ),
            ),
          ),
        );
      }).toList(),
    );
  }

  Widget _buildComposer(String? myId) {
    final nearLimit = controller.text.length >= 1800;
    final canSend = _canSend;
    final scheme = Theme.of(context).colorScheme;
    return Column(
      mainAxisSize: MainAxisSize.min,
      children: [
        if (replyToName != null || editingId != null)
          Container(
            key: const ValueKey<String>('comment-composer-mode-banner'),
            margin: const EdgeInsets.only(bottom: AppSpace.x2),
            padding: const EdgeInsets.symmetric(
              horizontal: AppSpace.x3,
              vertical: AppSpace.x2,
            ),
            decoration: BoxDecoration(
              color: AppColors.surfaceLow(context),
              borderRadius: BorderRadius.circular(AppRadius.control),
              border: Border.all(color: AppColors.border(context)),
            ),
            child: Row(
              children: [
                Icon(
                  editingId != null
                      ? Icons.edit_outlined
                      : Icons.reply_rounded,
                  size: 18,
                  color: AppColors.primary(context),
                ),
                const SizedBox(width: AppSpace.x2),
                Expanded(
                  child: Text(
                    editingId != null
                        ? 'Editing comment'
                        : 'Replying to $replyToName',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTextStyles.metadata(context).copyWith(
                      color: AppColors.onSurface(context),
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ),
                Semantics(
                  button: true,
                  label: editingId != null ? 'Cancel editing' : 'Cancel reply',
                  child: InkWell(
                    key: const ValueKey<String>('comment-composer-cancel-mode'),
                    borderRadius: BorderRadius.circular(999),
                    onTap: _clearComposerMode,
                    child: SizedBox(
                      width: 48,
                      height: 48,
                      child: Icon(
                        Icons.close_rounded,
                        size: 20,
                        color: AppColors.muted(context),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
        if (showEmoji)
          Padding(
            padding: const EdgeInsets.only(bottom: AppSpace.x2),
            child: SizedBox(
              height: 48,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: _emojiPalette.length,
                separatorBuilder: (_, _) => const SizedBox(width: 4),
                itemBuilder: (_, index) {
                  final emoji = _emojiPalette[index];
                  return Semantics(
                    button: true,
                    label: 'Insert emoji $emoji',
                    child: InkWell(
                      onTap: () => _insertEmoji(emoji),
                      borderRadius: BorderRadius.circular(12),
                      child: SizedBox(
                        width: 44,
                        height: 44,
                        child: Center(
                          child: Text(emoji, style: const TextStyle(fontSize: 24)),
                        ),
                      ),
                    ),
                  );
                },
              ),
            ),
          ),
        if (pendingMedia != null || uploadingMedia)
          Padding(
            padding: const EdgeInsets.only(bottom: AppSpace.x2),
            child: _AttachmentPreviewChip(
              name: pendingMedia?.name,
              contentType: pendingMedia?.contentType,
              uploading: uploadingMedia,
              onRemove: uploadingMedia
                  ? null
                  : () => setState(() => pendingMedia = null),
            ),
          ),
        Container(
          key: const ValueKey<String>('comment-composer-card'),
          padding: const EdgeInsets.fromLTRB(
            AppSpace.x3,
            AppSpace.x2,
            AppSpace.x3,
            AppSpace.x2,
          ),
          decoration: BoxDecoration(
            color: AppColors.surfaceLow(context),
            borderRadius: BorderRadius.circular(20),
            border: Border.all(color: AppColors.border(context)),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  Padding(
                    padding: const EdgeInsets.only(bottom: 6),
                    child: _SocialAvatar(
                      client: widget.client,
                      url: _myAvatarUrl(),
                      name: _myName(),
                      radius: 16,
                    ),
                  ),
                  const SizedBox(width: AppSpace.x2),
                  Expanded(
                    child: TextField(
                      key: const ValueKey<String>('comment-composer-field'),
                      controller: controller,
                      focusNode: focus,
                      maxLength: 2000,
                      minLines: 1,
                      maxLines: 6,
                      textInputAction: TextInputAction.newline,
                      onChanged: (_) => setState(() {}),
                      style: AppTextStyles.body(context).copyWith(
                        fontSize: 15,
                        height: 1.45,
                      ),
                      decoration: InputDecoration(
                        hintText: _composerHint,
                        hintStyle: AppTextStyles.body(context).copyWith(
                          color: AppColors.muted(context),
                          fontSize: 15,
                          height: 1.45,
                        ),
                        counterText: '',
                        isDense: true,
                        filled: true,
                        fillColor: AppColors.surface(context),
                        contentPadding: const EdgeInsets.symmetric(
                          horizontal: 16,
                          vertical: 14,
                        ),
                        border: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(16),
                          borderSide: BorderSide(color: AppColors.border(context)),
                        ),
                        enabledBorder: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(16),
                          borderSide: BorderSide(color: AppColors.border(context)),
                        ),
                        focusedBorder: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(16),
                          borderSide: BorderSide(
                            color: AppColors.primary(context),
                            width: 1.4,
                          ),
                        ),
                      ),
                    ),
                  ),
                ],
              ),
              if (nearLimit)
                Padding(
                  padding: const EdgeInsets.only(top: 6),
                  child: Align(
                    alignment: Alignment.centerRight,
                    child: Text(
                      '${controller.text.length}/2000',
                      style: AppTextStyles.metadata(context).copyWith(
                        color: controller.text.length > 2000
                            ? AppColors.error(context)
                            : AppColors.muted(context),
                      ),
                    ),
                  ),
                ),
              const SizedBox(height: AppSpace.x2),
              Row(
                children: [
                  _ComposerIconAction(
                    key: const ValueKey<String>('comment-attach-image'),
                    tooltip: 'Attach image',
                    icon: Icons.image_outlined,
                    onPressed:
                        uploadingMedia || recording ? null : _pickCommentImage,
                  ),
                  _ComposerIconAction(
                    key: const ValueKey<String>('comment-attach-video'),
                    tooltip: 'Attach video',
                    icon: Icons.videocam_outlined,
                    onPressed:
                        uploadingMedia || recording ? null : _pickCommentVideo,
                  ),
                  _ComposerIconAction(
                    key: const ValueKey<String>('comment-record-voice'),
                    tooltip: recording ? 'Stop recording' : 'Record voice note',
                    icon: recording
                        ? Icons.stop_circle_rounded
                        : Icons.mic_none_rounded,
                    color: recording ? AppColors.error(context) : null,
                    onPressed: uploadingMedia ? null : _toggleVoice,
                  ),
                  _ComposerIconAction(
                    key: const ValueKey<String>('comment-toggle-emoji'),
                    tooltip: showEmoji ? 'Hide emoji' : 'Add emoji',
                    icon: showEmoji
                        ? Icons.keyboard_alt_outlined
                        : Icons.emoji_emotions_outlined,
                    onPressed: () => setState(() => showEmoji = !showEmoji),
                  ),
                  const Spacer(),
                  Semantics(
                    button: true,
                    label: editingId != null ? 'Save comment' : 'Send comment',
                    child: SizedBox(
                      width: 48,
                      height: 48,
                      child: FilledButton(
                        key: const ValueKey<String>('comment-send'),
                        onPressed: canSend ? _send : null,
                        style: FilledButton.styleFrom(
                          padding: EdgeInsets.zero,
                          shape: const CircleBorder(),
                          backgroundColor: AppColors.primary(context),
                          foregroundColor: scheme.onPrimary,
                          disabledBackgroundColor:
                              AppColors.surfaceHigh(context),
                          disabledForegroundColor: AppColors.muted(context),
                        ),
                        child: sending
                            ? SizedBox(
                                width: 20,
                                height: 20,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: scheme.onPrimary,
                                ),
                              )
                            : const Icon(Icons.arrow_upward_rounded, size: 22),
                      ),
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
      ],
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

class _CommentAction extends StatelessWidget {
  const _CommentAction({
    super.key,
    required this.label,
    required this.semanticLabel,
    required this.onTap,
    required this.color,
  });

  final String label;
  final String semanticLabel;
  final VoidCallback onTap;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: semanticLabel,
      child: InkWell(
        borderRadius: BorderRadius.circular(10),
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 48, minWidth: 48),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 10),
            child: Align(
              alignment: Alignment.centerLeft,
              widthFactor: 1,
              child: Text(
                label,
                style: TextStyle(
                  fontSize: 12,
                  color: color,
                  fontWeight: FontWeight.w600,
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _ComposerIconAction extends StatelessWidget {
  const _ComposerIconAction({
    super.key,
    required this.tooltip,
    required this.icon,
    required this.onPressed,
    this.color,
  });

  final String tooltip;
  final IconData icon;
  final VoidCallback? onPressed;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: tooltip,
      child: IconButton(
        tooltip: tooltip,
        onPressed: onPressed,
        icon: Icon(icon),
        color: color,
        constraints: const BoxConstraints.tightFor(width: 48, height: 48),
        padding: EdgeInsets.zero,
        splashRadius: 24,
      ),
    );
  }
}

class _AttachmentPreviewChip extends StatelessWidget {
  const _AttachmentPreviewChip({
    required this.name,
    required this.contentType,
    required this.uploading,
    required this.onRemove,
  });

  final String? name;
  final String? contentType;
  final bool uploading;
  final VoidCallback? onRemove;

  @override
  Widget build(BuildContext context) {
    final type = contentType ?? '';
    final isImage = type.startsWith('image/');
    final isVideo = type.startsWith('video/');
    final icon = isImage
        ? Icons.image_rounded
        : isVideo
            ? Icons.videocam_rounded
            : Icons.mic_rounded;
    final label = uploading
        ? 'Uploading attachment...'
        : (name == null || name!.isEmpty ? 'Attachment ready' : name!);
    return Container(
      key: const ValueKey<String>('comment-attachment-preview'),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
      decoration: BoxDecoration(
        color: AppColors.surfaceLow(context),
        borderRadius: BorderRadius.circular(AppRadius.control),
        border: Border.all(color: AppColors.border(context)),
      ),
      child: Row(
        children: [
          Container(
            width: 36,
            height: 36,
            decoration: BoxDecoration(
              color: AppColors.primary(context).withValues(alpha: 0.12),
              borderRadius: BorderRadius.circular(10),
            ),
            child: uploading
                ? Padding(
                    padding: const EdgeInsets.all(8),
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: AppColors.primary(context),
                    ),
                  )
                : Icon(icon, size: 20, color: AppColors.primary(context)),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  label,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: AppTextStyles.body(context).copyWith(
                    fontWeight: FontWeight.w600,
                    fontSize: 13,
                  ),
                ),
                if (uploading) ...[
                  const SizedBox(height: 6),
                  LinearProgressIndicator(
                    minHeight: 3,
                    borderRadius: BorderRadius.circular(99),
                    color: AppColors.primary(context),
                    backgroundColor: AppColors.border(context),
                  ),
                ],
              ],
            ),
          ),
          if (!uploading)
            Semantics(
              button: true,
              label: 'Remove attachment',
              child: InkWell(
                key: const ValueKey<String>('comment-attachment-remove'),
                borderRadius: BorderRadius.circular(999),
                onTap: onRemove,
                child: SizedBox(
                  width: 48,
                  height: 48,
                  child: Icon(
                    Icons.close_rounded,
                    size: 20,
                    color: AppColors.muted(context),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}

class _CommentListSkeleton extends StatelessWidget {
  const _CommentListSkeleton({this.controller});

  final ScrollController? controller;

  @override
  Widget build(BuildContext context) {
    final base = AppColors.surfaceHigh(context);
    return ListView.builder(
      controller: controller,
      physics: const NeverScrollableScrollPhysics(),
      itemCount: 4,
      itemBuilder: (context, index) {
        return Padding(
          padding: const EdgeInsets.symmetric(vertical: 10),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              CircleAvatar(radius: 18, backgroundColor: base),
              const SizedBox(width: 10),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Container(
                      width: 120,
                      height: 10,
                      decoration: BoxDecoration(
                        color: base,
                        borderRadius: BorderRadius.circular(6),
                      ),
                    ),
                    const SizedBox(height: 8),
                    Container(
                      width: double.infinity,
                      height: 10,
                      decoration: BoxDecoration(
                        color: base,
                        borderRadius: BorderRadius.circular(6),
                      ),
                    ),
                    const SizedBox(height: 6),
                    Container(
                      width: 180,
                      height: 10,
                      decoration: BoxDecoration(
                        color: base,
                        borderRadius: BorderRadius.circular(6),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
        );
      },
    );
  }
}

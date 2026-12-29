part of '../main.dart';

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
    if ((text.isEmpty && pendingMedia == null) || text.length > 2000 || sending) {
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
                style: theme.textTheme.titleLarge?.copyWith(
                  fontWeight: FontWeight.w800,
                ),
              ),
              SizedBox(height: 8),
              Expanded(
                child: loading
                    ? ConnectingLoader(
                        message: 'Loading comments…',
                        onRetry: _load,
                      )
                    : comments.isEmpty
                    ? Center(child: Text('Start a thoughtful conversation.'))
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
                                        url: item['authorAvatarUrl']
                                            ?.toString(),
                                        name:
                                            item['authorName']?.toString() ??
                                            'Member',
                                        radius: 16,
                                      ),
                                    ),
                                  ),
                                ),
                                SizedBox(width: 10),
                                Expanded(
                                  child: Column(
                                    crossAxisAlignment:
                                        CrossAxisAlignment.start,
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
                                                  style: TextStyle(
                                                    fontWeight: FontWeight.w700,
                                                    fontSize: 13,
                                                  ),
                                                ),
                                              ),
                                            ),
                                          ),
                                          if (item['editedAt'] != null)
                                            Text(
                                              'edited ',
                                              style: TextStyle(
                                                color: AppColors.muted(context),
                                                fontSize: 11,
                                              ),
                                            ),
                                          Text(
                                            _timeAgo(
                                              item['createdAt']?.toString(),
                                            ),
                                            style: TextStyle(
                                              color: AppColors.muted(context),
                                              fontSize: 11,
                                            ),
                                          ),
                                        ],
                                      ),
                                      SizedBox(height: 2),
                                      Text(item['body']?.toString() ?? ''),
                                      if (item['media'] is List &&
                                          (item['media'] as List).isNotEmpty)
                                        ...asList(item['media']).map((raw) {
                                          final media = asMap(raw);
                                          final type =
                                              media['contentType']
                                                  ?.toString() ??
                                              '';
                                          final url =
                                              _socialAbsoluteUrl(
                                                media['url']?.toString(),
                                              ) ??
                                              media['url']?.toString() ??
                                              '';
                                          if (type.startsWith('image/')) {
                                            return Padding(
                                              padding: const EdgeInsets.only(
                                                top: 6,
                                              ),
                                              child: ClipRRect(
                                                borderRadius:
                                                    BorderRadius.circular(10),
                                                child: AppNetworkImage(
                                                  url: url,
                                                  fit: BoxFit.cover,
                                                  fallback: SizedBox(
                                                    height: 120,
                                                    child: ColoredBox(
                                                      color:
                                                          AppColors.surfaceLow(
                                                            context,
                                                          ),
                                                    ),
                                                  ),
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
                                                top: 6,
                                              ),
                                              child: ClipRRect(
                                                borderRadius:
                                                    BorderRadius.circular(10),
                                                child: GestureDetector(
                                                  onTap: () => setState(
                                                    () => _playingCommentMedia =
                                                        active ? null : id,
                                                  ),
                                                  child: _SocialVideo(
                                                    client: widget.client,
                                                    path: url,
                                                    posterUrl:
                                                        media['thumbnailUrl']
                                                            ?.toString(),
                                                    hlsUrl: media['hlsUrl']
                                                        ?.toString(),
                                                    blurPlaceholderUrl:
                                                        blurPlaceholderUrlFromMedia(
                                                          media,
                                                        ),
                                                    active: active,
                                                    preload: active,
                                                  ),
                                                ),
                                              ),
                                            );
                                          }
                                          final id =
                                              media['id']?.toString() ?? url;
                                          final playing =
                                              _playingCommentMedia == id;
                                          return Padding(
                                            padding: const EdgeInsets.only(
                                              top: 6,
                                            ),
                                            child: InkWell(
                                              onTap: () async {
                                                try {
                                                  if (playing) {
                                                    await _audioPlayer.pause();
                                                    if (mounted) {
                                                      setState(
                                                        () =>
                                                            _playingCommentMedia =
                                                                null,
                                                      );
                                                    }
                                                  } else {
                                                    await _audioPlayer.play(
                                                      UrlSource(url),
                                                    );
                                                    if (mounted) {
                                                      setState(
                                                        () =>
                                                            _playingCommentMedia =
                                                                id,
                                                      );
                                                    }
                                                    _audioPlayer
                                                        .onPlayerComplete
                                                        .first
                                                        .then((_) {
                                                          if (mounted &&
                                                              _playingCommentMedia ==
                                                                  id) {
                                                            setState(
                                                              () =>
                                                                  _playingCommentMedia =
                                                                      null,
                                                            );
                                                          }
                                                        });
                                                  }
                                                } catch (cause) {
                                                  if (!context.mounted) return;
                                                  ScaffoldMessenger.of(context)
                                                      .showSnackBar(
                                                        SnackBar(
                                                          content: Text(
                                                            cause.toString(),
                                                          ),
                                                        ),
                                                      );
                                                }
                                              },
                                              child: Container(
                                                padding:
                                                    const EdgeInsets.symmetric(
                                                      horizontal: 10,
                                                      vertical: 8,
                                                    ),
                                                decoration: BoxDecoration(
                                                  color: AppColors.surfaceLow(
                                                    context,
                                                  ),
                                                  borderRadius:
                                                      BorderRadius.circular(10),
                                                ),
                                                child: Row(
                                                  mainAxisSize:
                                                      MainAxisSize.min,
                                                  children: [
                                                    Icon(
                                                      playing
                                                          ? Icons
                                                                .pause_circle_filled_rounded
                                                          : Icons
                                                                .play_circle_fill_rounded,
                                                      color: AppColors.primary(
                                                        context,
                                                      ),
                                                    ),
                                                    SizedBox(width: 8),
                                                    Text(
                                                      type.startsWith('audio/')
                                                          ? 'Voice note'
                                                          : 'Media',
                                                    ),
                                                  ],
                                                ),
                                              ),
                                            ),
                                          );
                                        }),
                                      SizedBox(height: 4),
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
                                                    item['viewerReacted'] ==
                                                        true
                                                    ? AppColors.primary(context)
                                                    : AppColors.muted(context),
                                                fontWeight: FontWeight.w600,
                                              ),
                                            ),
                                          ),
                                          SizedBox(width: 14),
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
                                            child: Text(
                                              'Reply',
                                              style: TextStyle(
                                                fontSize: 12,
                                                color: AppColors.muted(context),
                                                fontWeight: FontWeight.w600,
                                              ),
                                            ),
                                          ),
                                          if (mine) ...[
                                            SizedBox(width: 14),
                                            GestureDetector(
                                              onTap: () {
                                                setState(() {
                                                  editingId = item['id']
                                                      ?.toString();
                                                  replyToId = null;
                                                  replyToName = null;
                                                  controller.text =
                                                      item['body']
                                                          ?.toString() ??
                                                      '';
                                                });
                                                focus.requestFocus();
                                              },
                                              child: Text(
                                                'Edit',
                                                style: TextStyle(
                                                  fontSize: 12,
                                                  color: AppColors.muted(
                                                    context,
                                                  ),
                                                  fontWeight: FontWeight.w600,
                                                ),
                                              ),
                                            ),
                                            SizedBox(width: 14),
                                            GestureDetector(
                                              onTap: () => _deleteComment(item),
                                              child: Text(
                                                'Delete',
                                                style: TextStyle(
                                                  fontSize: 12,
                                                  color: AppColors.error(
                                                    context,
                                                  ),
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
                          style: TextStyle(
                            fontSize: 12,
                            color: AppColors.muted(context),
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
                        child: Icon(Icons.close, size: 18),
                      ),
                    ],
                  ),
                ),
              SizedBox(height: 8),
              if (showEmoji)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: SizedBox(
                    height: 44,
                    child: ListView.separated(
                      scrollDirection: Axis.horizontal,
                      itemCount: _emojiPalette.length,
                      separatorBuilder: (_, _) => SizedBox(width: 4),
                      itemBuilder: (_, index) => InkWell(
                        onTap: () => _insertEmoji(_emojiPalette[index]),
                        borderRadius: BorderRadius.circular(10),
                        child: Center(
                          child: Text(
                            _emojiPalette[index],
                            style: TextStyle(fontSize: 22),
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
                        color: AppColors.primary(context),
                      ),
                      SizedBox(width: 8),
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
                          icon: Icon(Icons.close_rounded, size: 18),
                        ),
                    ],
                  ),
                ),
              Container(
                padding: const EdgeInsets.fromLTRB(4, 6, 4, 4),
                decoration: BoxDecoration(
                  color: Theme.of(context).colorScheme.surfaceContainerHighest
                      .withValues(alpha: 0.55),
                  borderRadius: BorderRadius.circular(18),
                  border: Border.all(
                    color: Theme.of(context).colorScheme.outlineVariant
                        .withValues(alpha: 0.7),
                  ),
                ),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    IconButton(
                      tooltip: 'Attach image',
                      onPressed: uploadingMedia || recording
                          ? null
                          : _pickCommentImage,
                      icon: Icon(Icons.attach_file_rounded),
                    ),
                    IconButton(
                      tooltip: 'Attach video',
                      onPressed: uploadingMedia || recording
                          ? null
                          : _pickCommentVideo,
                      icon: Icon(Icons.videocam_outlined),
                    ),
                    IconButton(
                      tooltip: recording ? 'Stop recording' : 'Record voice',
                      onPressed: uploadingMedia ? null : _toggleVoice,
                      icon: Icon(
                        recording
                            ? Icons.stop_circle_rounded
                            : Icons.mic_none_rounded,
                        color: recording ? AppColors.error(context) : null,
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
                    SizedBox(width: 8),
                    ValueListenableBuilder<TextEditingValue>(
                      valueListenable: controller,
                      builder: (context, value, _) => FilledButton.icon(
                        onPressed:
                            (sending ||
                                uploadingMedia ||
                                (value.text.trim().isEmpty &&
                                    pendingMedia == null))
                            ? null
                            : _send,
                        style: FilledButton.styleFrom(
                          backgroundColor: AppColors.primary(context),
                          foregroundColor: Colors.white,
                          minimumSize: const Size(0, 44),
                          shape: RoundedRectangleBorder(
                            borderRadius: BorderRadius.circular(14),
                          ),
                          padding: const EdgeInsets.symmetric(horizontal: 14),
                        ),
                        icon: sending
                            ? SizedBox(
                                width: 16,
                                height: 16,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                  color: Colors.white,
                                ),
                              )
                            : Icon(Icons.send_rounded, size: 18),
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

part of '../main.dart';

class CommunityChatWidget extends StatefulWidget {
  const CommunityChatWidget({
    super.key,
    required this.client,
    required this.communityId,
    required this.channels,
    this.selectedChannelId,
    this.onChannelChanged,
    this.showChannelList = true,
    this.isManager = false,
    this.memberNames = const {},
    this.canPost = true,
    this.communityType = 'group',
    this.compact = false,
    this.embeddedScrollController,
    this.realtime,
  });

  final ApiClient client;
  final String communityId;
  final List<Map<String, dynamic>> channels;
  final String? selectedChannelId;
  final ValueChanged<String?>? onChannelChanged;
  final bool showChannelList;
  final bool isManager;
  final Map<String, String> memberNames;
  final bool canPost;
  final String communityType;
  final bool compact;
  final ScrollController? embeddedScrollController;
  final AppRealtimeService? realtime;

  @override
  State<CommunityChatWidget> createState() => CommunityChatWidgetState();
}

class CommunityChatWidgetState extends State<CommunityChatWidget> {
  static const _reactions = <String>['like', 'love', 'care', 'celebrate'];
  static const _reactionEmoji = <String, String>{
    'like': '👍',
    'love': '❤️',
    'care': '🤗',
    'celebrate': '🎉',
  };

  final TextEditingController _messageController = TextEditingController();
  final FocusNode _messageFocus = FocusNode();
  final ScrollController _chatScrollController = ScrollController();
  StreamSubscription<RealtimeEvent>? _realtimeSub;
  Timer? _typingClearTimer;
  DateTime _lastTypingSent = DateTime.fromMillisecondsSinceEpoch(0);

  bool _loading = true;
  String? _error;
  List<Map<String, dynamic>> _messages = [];
  String? _selectedChannelId;
  String? _replyToId;
  Map<String, dynamic>? _replyToMessage;
  final Set<String> _typingUserIds = <String>{};
  int _lastSeq = 0;
  bool _sending = false;
  final Set<String> _busyMessageIds = <String>{};
  Map<String, int> _unread = const {};

  String get _scopeKey => _selectedChannelId ?? 'group';

  @override
  void initState() {
    super.initState();
    _selectedChannelId = widget.selectedChannelId;
    _bindRealtime();
    unawaited(_load(initial: true));
  }

  @override
  void didUpdateWidget(covariant CommunityChatWidget oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.realtime != widget.realtime ||
        oldWidget.communityId != widget.communityId) {
      _bindRealtime();
    }
    if (oldWidget.selectedChannelId != widget.selectedChannelId &&
        widget.selectedChannelId != _selectedChannelId) {
      _selectedChannelId = widget.selectedChannelId;
      unawaited(_load(initial: true));
    }
  }

  @override
  void dispose() {
    _realtimeSub?.cancel();
    _typingClearTimer?.cancel();
    _messageController.dispose();
    _messageFocus.dispose();
    _chatScrollController.dispose();
    super.dispose();
  }

  void _bindRealtime() {
    _realtimeSub?.cancel();
    final realtime = widget.realtime ?? widget.client.realtime;
    _realtimeSub = realtime.events.listen(_onRealtime);
  }

  bool _isTypingEvent(RealtimeEvent event) {
    final name = event.type.name.toLowerCase();
    if (name.contains('typing')) return true;
    final dataType = event.data['type']?.toString();
    return dataType == 'community.typing' || dataType == 'typing';
  }

  void _onRealtime(RealtimeEvent event) {
    if (!mounted) return;
    if (_isTypingEvent(event)) {
      final data = event.data;
      if (data['communityId']?.toString() != widget.communityId) return;
      final actor = data['actorUserId']?.toString();
      final channelId = data['channelId']?.toString();
      final myId = widget.client.session?.user['id']?.toString();
      if (actor == null || actor.isEmpty || actor == myId) return;
      if ((channelId ?? '') != (_selectedChannelId ?? '')) return;
      setState(() => _typingUserIds.add(actor));
      _typingClearTimer?.cancel();
      _typingClearTimer = Timer(const Duration(seconds: 3), () {
        if (!mounted) return;
        setState(() => _typingUserIds.remove(actor));
      });
      return;
    }
    if (event.type != RealtimeEventType.communityEvent &&
        event.type != RealtimeEventType.communityResume) {
      return;
    }
    final data = event.data;
    if (data['communityId']?.toString() != widget.communityId) return;
    final channelId = data['channelId']?.toString();
    if ((channelId ?? '') != (_selectedChannelId ?? '')) {
      unawaited(_refreshUnreadOnly());
      return;
    }
    if (event.type == RealtimeEventType.communityResume) {
      unawaited(_load(quiet: true));
      return;
    }
    final kind = data['type']?.toString();
    if (kind == 'message.created') {
      final message = asMap(data['message']);
      if (message.isEmpty) {
        unawaited(_load(quiet: true));
        return;
      }
      _mergeMessage(message);
      _markRead();
      return;
    }
    if (kind == 'message.updated' ||
        kind == 'message.deleted' ||
        kind == 'message.pinned') {
      final message = asMap(data['message']);
      if (message.isNotEmpty) {
        _mergeMessage(message, allowRemove: kind == 'message.deleted');
      } else {
        unawaited(_load(quiet: true));
      }
      return;
    }
    unawaited(_load(quiet: true));
  }

  void _mergeMessage(Map<String, dynamic> message, {bool allowRemove = false}) {
    final id = message['id']?.toString();
    if (id == null) return;
    final seq = (message['seq'] as num?)?.toInt() ?? 0;
    setState(() {
      final next = List<Map<String, dynamic>>.from(_messages);
      final index = next.indexWhere((m) => m['id']?.toString() == id);
      final deleted = allowRemove && message['deletedAt'] != null;
      if (deleted) {
        if (index >= 0) next.removeAt(index);
      } else if (index >= 0) {
        next[index] = {...next[index], ...message};
      } else {
        next.add(message);
      }
      next.sort(
        (a, b) => ((a['seq'] as num?)?.toInt() ?? 0).compareTo(
          (b['seq'] as num?)?.toInt() ?? 0,
        ),
      );
      _messages = next;
      if (seq > _lastSeq) _lastSeq = seq;
    });
  }

  Future<void> _refreshUnreadOnly() async {
    try {
      final result = asMap(
        await widget.client.get('/v1/communities/${widget.communityId}/read'),
      );
      final unread = asMap(result['unread']);
      if (!mounted) return;
      setState(() {
        _unread = unread.map((k, v) => MapEntry(k, (v as num?)?.toInt() ?? 0));
      });
    } catch (_) {}
  }

  Future<void> _load({bool initial = false, bool quiet = false}) async {
    if (!quiet && mounted) {
      setState(() {
        _loading = true;
        _error = null;
      });
    }
    try {
      final channelParam = _selectedChannelId == null
          ? ''
          : '&channelId=${Uri.encodeQueryComponent(_selectedChannelId!)}';
      final results = await Future.wait<dynamic>([
        widget.client.get(
          '/v1/communities/${widget.communityId}/messages?limit=50$channelParam',
        ),
        widget.client
            .get('/v1/communities/${widget.communityId}/read')
            .catchError((_) => <String, dynamic>{}),
      ]);
      final items =
          asList(asMap(results[0])['items'])
              .map((e) => Map<String, dynamic>.from(e))
              .toList()
            ..sort(
              (a, b) => ((a['seq'] as num?)?.toInt() ?? 0).compareTo(
                (b['seq'] as num?)?.toInt() ?? 0,
              ),
            );
      final nextSeq = items.isEmpty
          ? _lastSeq
          : items.map((m) => (m['seq'] as num?)?.toInt() ?? 0).reduce(max);
      if (!mounted) return;
      setState(() {
        _messages = items;
        _lastSeq = max(_lastSeq, nextSeq);
        _loading = false;
        _error = null;
        _unread = asMap(asMap(results[1])['unread'])
            .map((k, v) => MapEntry(k, (v as num?)?.toInt() ?? 0));
      });
      WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToBottom());
      final realtime = widget.realtime ?? widget.client.realtime;
      realtime.subscribeCommunity(
        widget.communityId,
        channelId: _selectedChannelId,
        sinceSeq: _lastSeq,
      );
      await _markRead();
    } catch (cause) {
      if (!mounted) return;
      setState(() {
        _loading = false;
        _error = cause.toString();
      });
    }
  }

  void _scrollToBottom({bool animated = false}) {
    final controller = widget.embeddedScrollController ?? _chatScrollController;
    if (!controller.hasClients) return;
    final target = controller.position.maxScrollExtent;
    if (animated) {
      unawaited(controller.animateTo(
        target,
        duration: const Duration(milliseconds: 220),
        curve: Curves.easeOutCubic,
      ));
    } else {
      controller.jumpTo(target);
    }
  }

  Future<void> _markRead() async {
    try {
      await widget.client.post('/v1/communities/${widget.communityId}/read', {
        'channelId': _selectedChannelId,
      });
      if (!mounted) return;
      setState(() {
        _unread = {..._unread, _scopeKey: 0};
      });
    } catch (_) {}
  }

  Future<void> _selectChannel(String? channelId) async {
    if (channelId == _selectedChannelId) return;
    setState(() {
      _selectedChannelId = channelId;
      _messages = [];
      _replyToId = null;
      _replyToMessage = null;
      _typingUserIds.clear();
    });
    widget.onChannelChanged?.call(channelId);
    await _load(initial: true);
  }

  Future<void> _sendTyping() async {
    final now = DateTime.now();
    if (now.difference(_lastTypingSent) < const Duration(seconds: 3)) return;
    _lastTypingSent = now;
    try {
      await widget.client.post('/v1/communities/${widget.communityId}/typing', {
        'channelId': _selectedChannelId,
      });
    } catch (_) {}
  }

  Future<void> _sendMessage() async {
    final body = _messageController.text.trim();
    if (body.isEmpty || _sending || !widget.canPost) return;
    _messageController.clear();
    final replyToId = _replyToId;
    setState(() {
      _sending = true;
      _replyToId = null;
      _replyToMessage = null;
    });
    try {
      final result = asMap(
        await widget.client.post(
          '/v1/communities/${widget.communityId}/messages',
          {
            'body': body,
            'channelId': _selectedChannelId,
            'replyToId': ?replyToId,
          },
        ),
      );
      if (result.isNotEmpty) _mergeMessage(result);
      WidgetsBinding.instance.addPostFrameCallback((_) => _scrollToBottom(animated: true));
      await _markRead();
    } catch (cause) {
      if (mounted) {
        _messageController.text = body;
        _messageController.selection = TextSelection.collapsed(
          offset: body.length,
        );
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  Future<void> _toggleReaction(
    Map<String, dynamic> message,
    String reaction,
  ) async {
    final id = message['id']?.toString();
    if (id == null || _busyMessageIds.contains(id)) return;
    final before = Map<String, dynamic>.from(message);
    final my = asList(message['myReactions']).map((e) => e.toString()).toSet();
    final reactions = Map<String, dynamic>.from(asMap(message['reactions']));
    final has = my.contains(reaction);
    if (has) {
      my.remove(reaction);
      reactions[reaction] = max(
        0,
        ((reactions[reaction] as num?)?.toInt() ?? 1) - 1,
      );
    } else {
      my.add(reaction);
      reactions[reaction] = ((reactions[reaction] as num?)?.toInt() ?? 0) + 1;
    }
    setState(() {
      _busyMessageIds.add(id);
      _mergeMessage({
        ...message,
        'myReactions': my.toList(),
        'reactions': reactions,
      });
    });
    try {
      final result = asMap(
        await widget.client.post(
          '/v1/communities/${widget.communityId}/messages/$id/reactions',
          {'reaction': reaction},
        ),
      );
      final reacted = result['reacted'] == true;
      final count = (result['count'] as num?)?.toInt() ?? 0;
      final nextMy = asList(before['myReactions'])
          .map((e) => e.toString())
          .toSet();
      final nextReactions = Map<String, dynamic>.from(
        asMap(before['reactions']),
      );
      if (reacted) {
        nextMy.add(reaction);
      } else {
        nextMy.remove(reaction);
      }
      nextReactions[reaction] = count;
      if (!mounted) return;
      _mergeMessage({
        ...before,
        'myReactions': nextMy.toList(),
        'reactions': nextReactions,
      });
    } catch (cause) {
      if (!mounted) return;
      _mergeMessage(before);
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(cause.toString())));
    } finally {
      if (mounted) setState(() => _busyMessageIds.remove(id));
    }
  }

  Future<void> _moderate(String action, Map<String, dynamic> message) async {
    final id = message['id']?.toString();
    if (id == null) return;
    try {
      await widget.client.post(
        '/v1/communities/${widget.communityId}/messages/$id/$action',
      );
      await _load(quiet: true);
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    }
  }

  Future<void> _reportMessage(Map<String, dynamic> message) async {
    final reason = await _pickReason(
      context,
      title: _t(context, en: 'Report message', am: 'መልዕክት ሪፖርት አድርግ'),
    );
    if (reason == null) return;
    try {
      await widget.client.post(
        '/v1/communities/${widget.communityId}/reports',
        {
          'kind': 'message',
          'messageId': message['id']?.toString(),
          'reason': reason,
        },
      );
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              _t(context, en: 'Report submitted.', am: 'ሪፖርቱ ተልኳል።'),
            ),
          ),
        );
      }
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    }
  }

  String _formatTime(String? iso) {
    if (iso == null || iso.isEmpty) return '';
    final dt = DateTime.tryParse(iso)?.toLocal();
    if (dt == null) return '';
    final h = dt.hour % 12 == 0 ? 12 : dt.hour % 12;
    final m = dt.minute.toString().padLeft(2, '0');
    final suffix = dt.hour >= 12 ? 'PM' : 'AM';
    return '$h:$m $suffix';
  }

  @override
  Widget build(BuildContext context) {
    final channels = widget.channels;
    final channel = channels
        .where((c) => c['id']?.toString() == _selectedChannelId)
        .cast<Map<String, dynamic>?>()
        .firstWhere((c) => c != null, orElse: () => null);
    final canPost =
        widget.canPost &&
        (_selectedChannelId == null ||
            channel?['readOnly'] != true ||
            widget.isManager);
    final typingLabel = _typingUserIds.isEmpty
        ? null
        : _typingUserIds.length == 1
        ? _t(context, en: 'Someone is typing…', am: 'አንድ ሰው እየጻፈ ነው…')
        : _t(context, en: 'Several people are typing…', am: 'ብዙ ሰዎች እየጻፉ ነው…');

    final scheme = Theme.of(context).colorScheme;
    Widget listContent = _loading
        ? const Center(child: Padding(padding: EdgeInsets.all(24), child: AppListLoading()))
        : _error != null
        ? Center(
            child: Padding(
              padding: const EdgeInsets.all(20),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.chat_bubble_outline_rounded, color: scheme.error),
                  SizedBox(height: 10),
                  Text(_error!, textAlign: TextAlign.center),
                  SizedBox(height: 12),
                  FilledButton.tonal(
                    key: const Key('community-chat-retry'),
                    onPressed: () => _load(initial: true),
                    child: Text(_t(context, en: 'Retry', am: 'እንደገና ሞክር')),
                  ),
                ],
              ),
            ),
          )
        : _messages.isEmpty
        ? Center(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Text(
                _t(
                  context,
                  en: 'No messages yet. Start the conversation.',
                  am: 'ገና መልዕክት የለም። ውይይቱን ይጀምሩ።',
                ),
                textAlign: TextAlign.center,
              ),
            ),
          )
        : Align(
            alignment: Alignment.topCenter,
            child: ListView.builder(
              key: const Key('community-chat-list'),
              controller: widget.embeddedScrollController ?? _chatScrollController,
              shrinkWrap: widget.embeddedScrollController != null,
              primary: false,
              physics: widget.embeddedScrollController == null
                  ? const AlwaysScrollableScrollPhysics()
                  : const NeverScrollableScrollPhysics(),
              padding: const EdgeInsets.fromLTRB(12, 8, 12, 12),
              itemCount: _messages.length,
              itemBuilder: (context, index) {
                final message = _messages[index];
                return _buildMessage(context, message);
              },
            ),
          );

    if (widget.embeddedScrollController == null) {
      listContent = Expanded(child: listContent);
    }

    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        if (widget.showChannelList)
          SizedBox(
            height: 52,
            child: ListView(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              children: [
                Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: ChoiceChip(
                    key: const Key('community-channel-group'),
                    label: Text(
                      _t(
                        context,
                        en: widget.communityType == 'channel'
                            ? 'Main'
                            : 'Group',
                        am: widget.communityType == 'channel' ? 'ዋና' : 'ቡድን',
                      ),
                    ),
                    selected: _selectedChannelId == null,
                    onSelected: (_) => unawaited(_selectChannel(null)),
                  ),
                ),
                ...channels.map((c) {
                  final id = c['id']?.toString();
                  final name =
                      c['name']?.toString() ??
                      _t(context, en: 'Channel', am: 'ቻናል');
                  final unread = _unread[id] ?? 0;
                  final readOnly = c['readOnly'] == true;
                  final announcement = c['isAnnouncement'] == true;
                  return Padding(
                    padding: const EdgeInsets.only(right: 8),
                    child: ChoiceChip(
                      key: Key('community-channel-${id ?? name}'),
                      label: Row(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          if (announcement)
                            const Padding(
                              padding: EdgeInsets.only(right: 4),
                              child: Icon(Icons.campaign, size: 16),
                            ),
                          if (readOnly)
                            const Padding(
                              padding: EdgeInsets.only(right: 4),
                              child: Icon(Icons.lock_outline, size: 16),
                            ),
                          Text(name),
                          if (unread > 0)
                            Padding(
                              padding: const EdgeInsets.only(left: 6),
                              child: CircleAvatar(
                                radius: 9,
                                child: Text(
                                  '$unread',
                                  style: TextStyle(fontSize: 10),
                                ),
                              ),
                            ),
                        ],
                      ),
                      selected: _selectedChannelId == id,
                      onSelected: (_) => unawaited(_selectChannel(id)),
                    ),
                  );
                }),
              ],
            ),
          ),
        if (typingLabel != null)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
            child: Text(
              typingLabel,
              key: const Key('community-typing-indicator'),
              style: Theme.of(context).textTheme.bodySmall,
            ),
          ),
        listContent,
        if (_replyToMessage != null)
          Container(
            key: const Key('community-reply-banner'),
            margin: const EdgeInsets.fromLTRB(12, 4, 12, 0),
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
            decoration: BoxDecoration(
              color: Theme.of(context).colorScheme.surfaceContainerHighest,
              borderRadius: BorderRadius.circular(12),
            ),
            child: Row(
              children: [
                Expanded(
                  child: Text(
                    _t(
                      context,
                      en: 'Replying to ${_replyToMessage?['senderName'] ?? 'message'}',
                      am: 'ለ${_replyToMessage?['senderName'] ?? 'መልዕክት'} መልስ በመስጠት ላይ',
                    ),
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                ),
                IconButton(
                  key: const Key('community-reply-cancel'),
                  tooltip: _t(context, en: 'Cancel reply', am: 'መልሱን ሰርዝ'),
                  onPressed: () => setState(() {
                    _replyToId = null;
                    _replyToMessage = null;
                  }),
                  icon: Icon(Icons.close),
                ),
              ],
            ),
          ),
        SafeArea(
          top: false,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 12),
            child: Row(
              children: [
                Expanded(
                  child: TextField(
                    key: const Key('community-message-input'),
                    controller: _messageController,
                    focusNode: _messageFocus,
                    enabled: canPost && !_sending,
                    minLines: 1,
                    maxLines: 4,
                    textInputAction: TextInputAction.send,
                    onChanged: (_) => unawaited(_sendTyping()),
                    onSubmitted: (_) => unawaited(_sendMessage()),
                    decoration: InputDecoration(
                      hintText: canPost
                          ? _t(
                              context,
                              en: 'Write a message…',
                              am: 'መልዕክት ይጻፉ…',
                            )
                          : _t(
                              context,
                              en: 'Only managers can post here',
                              am: 'እዚህ መለጠፍ የሚችሉት አስተዳዳሪዎች ብቻ ናቸው',
                            ),
                      border: const OutlineInputBorder(),
                      isDense: true,
                    ),
                  ),
                ),
                SizedBox(width: 8),
                SizedBox(
                  height: 48,
                  width: 48,
                  child: FilledButton(
                    key: const Key('community-message-send'),
                    onPressed: canPost && !_sending
                        ? () => unawaited(_sendMessage())
                        : null,
                    style: FilledButton.styleFrom(
                      padding: const EdgeInsets.all(12),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(14),
                      ),
                    ),
                    child: _sending
                        ? SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : Icon(Icons.send),
                  ),
                ),
              ],
            ),
          ),
        ),
      ],
    );
  }

  Widget _buildMessage(BuildContext context, Map<String, dynamic> message) {
    final id = message['id']?.toString() ?? '';
    final mine =
        message['senderUserId']?.toString() ==
        widget.client.session?.user['id']?.toString();
    final sender =
        message['senderName']?.toString() ??
        _t(context, en: 'Member', am: 'አባል');
    final body = message['body']?.toString() ?? '';
    final time = _formatTime(message['createdAt']?.toString());
    final reactions = asMap(message['reactions']);
    final myReactions = asList(message['myReactions'])
        .map((e) => e.toString())
        .toSet();
    final pinned = message['pinned'] == true;
    final deleted = message['deletedAt'] != null;
    final replyToId = message['replyToId']?.toString();
    final reply = replyToId == null
        ? null
        : _messages
              .where((m) => m['id']?.toString() == replyToId)
              .cast<Map<String, dynamic>?>()
              .firstWhere((m) => m != null, orElse: () => null);

    final bubble = Container(
      key: Key('community-message-$id'),
      margin: const EdgeInsets.symmetric(vertical: 4),
      padding: const EdgeInsets.all(10),
      decoration: BoxDecoration(
        color: mine
            ? Theme.of(context).colorScheme.primaryContainer
            : Theme.of(context).colorScheme.surfaceContainerLow,
        borderRadius: BorderRadius.circular(14),
        border: pinned
            ? Border.all(color: Theme.of(context).colorScheme.primary)
            : null,
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  sender,
                  style: Theme.of(context).textTheme.labelLarge
                      ?.copyWith(fontWeight: FontWeight.w700),
                ),
              ),
              if (pinned)
                Padding(
                  padding: const EdgeInsets.only(right: 6),
                  child: Icon(
                    Icons.push_pin,
                    size: 14,
                    semanticLabel: _t(context, en: 'Pinned', am: 'የተሰካ'),
                  ),
                ),
              Text(time, style: Theme.of(context).textTheme.bodySmall),
            ],
          ),
          if (reply != null)
            Container(
              margin: const EdgeInsets.only(top: 6),
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: Theme.of(context).colorScheme.surface
                    .withValues(alpha: 0.7),
                borderRadius: BorderRadius.circular(8),
              ),
              child: Text(
                '${reply['senderName'] ?? ''}: ${reply['body'] ?? ''}',
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: Theme.of(context).textTheme.bodySmall,
              ),
            ),
          SizedBox(height: 4),
          Text(
            deleted
                ? _t(context, en: 'Message deleted', am: 'መልዕክቱ ተሰርዟል')
                : body,
            style: TextStyle(
              fontStyle: deleted ? FontStyle.italic : FontStyle.normal,
            ),
          ),
          SizedBox(height: 8),
          Wrap(
            spacing: 6,
            runSpacing: 6,
            children: [
              for (final reaction in _reactions)
                Semantics(
                  button: true,
                  label: _t(
                    context,
                    en: 'React with $reaction',
                    am: 'በ$reaction ምላሽ ስጥ',
                  ),
                  child: InkWell(
                    key: Key('community-react-$id-$reaction'),
                    borderRadius: BorderRadius.circular(16),
                    onTap: deleted
                        ? null
                        : () => unawaited(_toggleReaction(message, reaction)),
                    child: Container(
                      constraints: const BoxConstraints(
                        minHeight: 32,
                        minWidth: 44,
                      ),
                      padding: const EdgeInsets.symmetric(
                        horizontal: 8,
                        vertical: 4,
                      ),
                      decoration: BoxDecoration(
                        color: myReactions.contains(reaction)
                            ? Theme.of(context).colorScheme.secondaryContainer
                            : Theme.of(context).colorScheme.surface,
                        borderRadius: BorderRadius.circular(16),
                        border: Border.all(
                          color: Theme.of(context).dividerColor,
                        ),
                      ),
                      child: Text(
                        '${_reactionEmoji[reaction]} ${((reactions[reaction] as num?)?.toInt() ?? 0)}',
                        style: TextStyle(fontSize: 12),
                      ),
                    ),
                  ),
                ),
              TextButton(
                key: Key('community-reply-$id'),
                onPressed: deleted
                    ? null
                    : () => setState(() {
                        _replyToId = id;
                        _replyToMessage = message;
                        _messageFocus.requestFocus();
                      }),
                child: Text(_t(context, en: 'Reply', am: 'መልስ')),
              ),
            ],
          ),
        ],
      ),
    );

    return GestureDetector(
      onLongPress: () => unawaited(_showMessageActions(message)),
      child: Semantics(
        label: _t(context, en: 'Message from $sender', am: 'ከ$sender መልዕክት'),
        child: bubble,
      ),
    );
  }

  Future<void> _showMessageActions(Map<String, dynamic> message) async {
    final id = message['id']?.toString();
    if (id == null) return;
    final pinned = message['pinned'] == true;
    await showModalBottomSheet<void>(
      context: context,
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              key: Key('community-message-report-$id'),
              leading: Icon(Icons.flag_outlined),
              title: Text(
                _t(context, en: 'Report message', am: 'መልዕክት ሪፖርት አድርግ'),
              ),
              onTap: () async {
                Navigator.pop(sheetContext);
                await _reportMessage(message);
              },
            ),
            if (widget.isManager) ...[
              ListTile(
                key: Key('community-message-pin-$id'),
                leading: Icon(
                  pinned ? Icons.push_pin_outlined : Icons.push_pin,
                ),
                title: Text(
                  pinned
                      ? _t(context, en: 'Unpin', am: 'ንቀል')
                      : _t(context, en: 'Pin', am: 'ሰካ'),
                ),
                onTap: () async {
                  Navigator.pop(sheetContext);
                  await _moderate(pinned ? 'unpin' : 'pin', message);
                },
              ),
              ListTile(
                key: Key('community-message-delete-$id'),
                leading: Icon(Icons.delete_outline),
                title: Text(_t(context, en: 'Delete', am: 'ሰርዝ')),
                onTap: () async {
                  Navigator.pop(sheetContext);
                  await _moderate('delete', message);
                },
              ),
            ],
          ],
        ),
      ),
    );
  }
}

String _t(BuildContext context, {required String en, required String am}) {
  final code = Localizations.localeOf(context).languageCode.toLowerCase();
  return code == 'am' ? am : en;
}

Future<String?> _pickReason(
  BuildContext context, {
  required String title,
}) async {
  const reasons = <Map<String, String>>[
    {'value': 'spam', 'en': 'Spam', 'am': 'ስፓም'},
    {'value': 'harassment', 'en': 'Harassment', 'am': 'ማስፈራራት'},
    {'value': 'hate', 'en': 'Hate', 'am': 'ጥላቻ'},
    {'value': 'misinformation', 'en': 'Misinformation', 'am': 'የተሳሳተ መረጃ'},
    {'value': 'unsafe', 'en': 'Unsafe', 'am': 'አደገኛ'},
    {'value': 'other', 'en': 'Other', 'am': 'ሌላ'},
  ];
  return showModalBottomSheet<String>(
    context: context,
    builder: (sheetContext) => SafeArea(
      child: ListView(
        shrinkWrap: true,
        children: [
          Padding(
            padding: const EdgeInsets.all(16),
            child: Text(
              title,
              style: Theme.of(sheetContext).textTheme.titleMedium,
            ),
          ),
          for (final reason in reasons)
            ListTile(
              key: Key('community-report-reason-${reason['value']}'),
              title: Text(_t(context, en: reason['en']!, am: reason['am']!)),
              onTap: () => Navigator.pop(sheetContext, reason['value']),
            ),
        ],
      ),
    ),
  );
}

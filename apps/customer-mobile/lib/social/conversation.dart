part of '../main.dart';

const _socialMessagesPageSize = SocialApiLimits.messagesPageSize;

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
  final _scrollController = ScrollController();
  List<Map<String, dynamic>> messages = [];
  bool loading = true;
  bool loadingOlder = false;
  bool sending = false;
  String? loadError;
  String? nextCursor;
  String status = 'pending';
  String get id => widget.conversation['id']?.toString() ?? '';

  @override
  void initState() {
    super.initState();
    status = widget.conversation['status']?.toString() ?? 'pending';
    _scrollController.addListener(_onScroll);
    unawaited(_load());
  }

  @override
  void dispose() {
    _scrollController.removeListener(_onScroll);
    _scrollController.dispose();
    input.dispose();
    super.dispose();
  }

  void _onScroll() {
    if (_scrollController.hasClients && _scrollController.position.pixels <= 72) {
      unawaited(_loadOlder());
    }
  }

  String _friendlyError(Object cause) {
    final text = cause.toString().toLowerCase();
    if (text.contains('400') || text.contains('bad request') || text.contains('validation') || text.contains('limit')) {
      return 'Could not load messages. Please try again.';
    }
    if (text.contains('socket') || text.contains('timeout') || text.contains('network') || text.contains('failed host lookup')) {
      return 'No connection. Check your network and try again.';
    }
    return 'Something went wrong. Please try again.';
  }

  Future<void> _load() async {
    setState(() {
      loading = true;
      loadError = null;
    });
    try {
      final result = asMap(
        await widget.client.get(
          '/v1/social/conversations/$id/messages?limit=$_socialMessagesPageSize',
        ),
      );
      if (!mounted) return;
      setState(() {
        messages = asList(result['items']);
        nextCursor = result['nextCursor']?.toString();
        loading = false;
        loadError = null;
      });
    } catch (cause) {
      if (!mounted) return;
      setState(() {
        loading = false;
        loadError = _friendlyError(cause);
      });
    }
  }

  Future<void> _loadOlder() async {
    if (loading || loadingOlder || loadError != null) return;
    final cursor = nextCursor;
    if (cursor == null || cursor.isEmpty) return;
    setState(() => loadingOlder = true);
    final beforeMax = _scrollController.hasClients ? _scrollController.position.maxScrollExtent : 0.0;
    final beforePixels = _scrollController.hasClients ? _scrollController.position.pixels : 0.0;
    try {
      final result = asMap(
        await widget.client.get(
          '/v1/social/conversations/$id/messages?limit=$_socialMessagesPageSize&cursor=${Uri.encodeQueryComponent(cursor)}',
        ),
      );
      final older = asList(result['items']);
      if (!mounted) return;
      setState(() {
        final existing = messages.map((m) => m['id']?.toString()).toSet();
        final merged = <Map<String, dynamic>>[
          ...older.where((m) => !existing.contains(m['id']?.toString())),
          ...messages,
        ];
        messages = merged;
        nextCursor = result['nextCursor']?.toString();
        loadingOlder = false;
      });
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!_scrollController.hasClients) return;
        final afterMax = _scrollController.position.maxScrollExtent;
        final delta = afterMax - beforeMax;
        final target = (beforePixels + (delta > 0 ? delta : 0)).clamp(
          _scrollController.position.minScrollExtent,
          _scrollController.position.maxScrollExtent,
        );
        _scrollController.jumpTo(target);
      });
    } catch (cause) {
      if (!mounted) return;
      setState(() => loadingOlder = false);
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(_friendlyError(cause))));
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
      actions: [IconButton(onPressed: _load, icon: Icon(Icons.refresh))],
    ),
    body: Column(
      children: [
        if (status == 'pending' && widget.conversation['createdByMe'] != true)
          Material(
            color: Theme.of(context).colorScheme.primaryContainer,
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Row(
                children: [
                  const Expanded(
                    child: Text('Message request · accept to reply'),
                  ),
                  TextButton(
                    onPressed: () => _respond('decline'),
                    child: Text('Decline'),
                  ),
                  FilledButton(
                    onPressed: () => _respond('accept'),
                    child: Text('Accept'),
                  ),
                ],
              ),
            ),
          ),
        Expanded(
          child: loading
              ? ConnectingLoader(message: 'Loading messages…', onRetry: _load)
              : loadError != null
              ? Center(
                  child: Padding(
                    padding: const EdgeInsets.all(24),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(loadError!, textAlign: TextAlign.center),
                        const SizedBox(height: 12),
                        FilledButton.tonal(onPressed: _load, child: const Text('Retry')),
                      ],
                    ),
                  ),
                )
              : messages.isEmpty
              ? Center(child: Text('Start the conversation.'))
              : ListView.builder(
                  controller: _scrollController,
                  padding: const EdgeInsets.all(12),
                  itemCount: messages.length + (loadingOlder ? 1 : 0),
                  itemBuilder: (_, index) {
                    if (loadingOlder && index == 0) {
                      return const Padding(
                        padding: EdgeInsets.symmetric(vertical: 8),
                        child: Center(child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))),
                      );
                    }
                    final message = messages[loadingOlder ? index - 1 : index];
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
                              ? AppColors.surfaceHigh(context)
                              : AppColors.surfaceLow(context),
                          borderRadius: BorderRadius.circular(18),
                        ),
                        child: Text(
                          message['body']?.toString() ?? '',
                          style: TextStyle(
                            color: mine
                                ? Colors.white
                                : AppColors.surfaceHigh(context),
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
                    icon: Icon(Icons.send_rounded),
                  ),
                ],
              ),
            ),
          ),
      ],
    ),
  );
}

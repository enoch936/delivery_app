import 'dart:async';

import 'package:flutter/material.dart';

import 'app_realtime.dart';
import 'main.dart';

/// In-app order chat sheet for couriers using the shared `/v1/conversations`
/// and `/v1/social/ws` (`message.new` / `message.read`) realtime channel.
class CourierOrderChatSheet extends StatefulWidget {
  const CourierOrderChatSheet({
    super.key,
    required this.client,
    required this.orderId,
    required this.orderNumber,
    this.onSmsFallback,
  });

  final ApiClient client;
  final String orderId;
  final String orderNumber;
  final Future<void> Function()? onSmsFallback;

  @override
  State<CourierOrderChatSheet> createState() => _CourierOrderChatSheetState();
}

class _CourierOrderChatSheetState extends State<CourierOrderChatSheet> {
  final TextEditingController _input = TextEditingController();
  final ScrollController _scroll = ScrollController();
  final List<Map<String, dynamic>> _messages = [];
  final Map<String, Map<String, dynamic>> _members = {};
  String? _conversationId;
  String? _error;
  bool _loading = true;
  bool _sending = false;
  StreamSubscription<CourierRealtimeEvent>? _realtime;

  String? get _currentUserId =>
      asMap(widget.client.session?.user)['id']?.toString();

  @override
  void initState() {
    super.initState();
    _realtime = widget.client.realtime.events.listen((event) {
      if (!mounted) return;
      if (event.type == CourierRealtimeEventType.reconnected &&
          _conversationId != null) {
        unawaited(_loadMessages(silent: true));
        return;
      }
      if (event.type == CourierRealtimeEventType.messageNew &&
          event.data['conversationId']?.toString() == _conversationId) {
        final rawMessage = event.data['message'];
        if (rawMessage is Map) {
          final incoming = Map<String, dynamic>.from(rawMessage);
          final id = incoming['id']?.toString();
          if (id != null && _messages.any((m) => m['id']?.toString() == id)) {
            return;
          }
          setState(() {
            _messages.add(incoming);
            _error = null;
          });
          _scrollToLatest();
          if (incoming['senderUserId']?.toString() != _currentUserId &&
              _conversationId != null) {
            unawaited(
              widget.client
                  .post('/v1/conversations/$_conversationId/read', const {})
                  .catchError((_) => null),
            );
          }
          return;
        }
        unawaited(_loadMessages(silent: true));
      }
    });
    unawaited(_open());
  }

  @override
  void dispose() {
    _realtime?.cancel();
    _input.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _open() async {
    try {
      final conversation = asMap(
        await widget.client.post(
          '/v1/conversations/orders/${widget.orderId}?channel=courier',
          const {},
        ),
      );
      final id = conversation['id']?.toString();
      if (id == null || id.isEmpty) {
        throw ApiException('Conversation is not available yet.', 0);
      }
      for (final member in asList(conversation['members'])) {
        final userId = member['userId']?.toString();
        if (userId != null) _members[userId] = member;
      }
      _conversationId = id;
      await _loadMessages();
    } catch (cause) {
      if (mounted) setState(() => _error = cause.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _loadMessages({bool silent = false}) async {
    final id = _conversationId;
    if (id == null) return;
    try {
      final result = asMap(
        await widget.client.get('/v1/conversations/$id/messages?limit=100'),
      );
      final items = asList(result['items']);
      if (!mounted) return;
      setState(() {
        _messages
          ..clear()
          ..addAll(items);
        _error = null;
      });
      _scrollToLatest();
      if (!silent) {
        unawaited(
          widget.client
              .post('/v1/conversations/$id/read', const {})
              .catchError((_) => null),
        );
      }
    } catch (cause) {
      if (mounted && !silent) setState(() => _error = cause.toString());
    }
  }

  void _scrollToLatest() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_scroll.hasClients) return;
      _scroll.animateTo(
        0,
        duration: const Duration(milliseconds: 180),
        curve: Curves.easeOut,
      );
    });
  }

  Future<void> _send() async {
    final id = _conversationId;
    final body = _input.text.trim();
    if (id == null || body.isEmpty || _sending) return;
    setState(() => _sending = true);
    _input.clear();
    try {
      final sent = asMap(
        await widget.client.post('/v1/conversations/$id/messages', {
          'body': body,
        }),
      );
      final sentId = sent['id']?.toString();
      if (sentId != null && sentId.isNotEmpty) {
        if (mounted && !_messages.any((m) => m['id']?.toString() == sentId)) {
          setState(() {
            _messages.add({
              'id': sentId,
              'senderUserId': _currentUserId,
              'body': body,
              'createdAt':
                  sent['createdAt']?.toString() ??
                  DateTime.now().toIso8601String(),
            });
            _error = null;
          });
          _scrollToLatest();
        }
      } else {
        await _loadMessages(silent: true);
      }
    } catch (cause) {
      _input.text = body;
      if (mounted) setState(() => _error = cause.toString());
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  String _senderName(Map<String, dynamic> message) {
    final userId = message['senderUserId']?.toString();
    if (userId != null && userId == _currentUserId) return 'You';
    final member = _members[userId];
    final name = member?['displayName']?.toString().trim();
    if (name != null && name.isNotEmpty) return name;
    final role = member?['role']?.toString();
    if (role == 'customer') return 'Customer';
    return 'Order participant';
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
        child: SizedBox(
          height: MediaQuery.sizeOf(context).height * 0.72,
          child: Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 8, 8),
                child: Row(
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Order chat · ${widget.orderNumber}',
                            style: theme.textTheme.titleMedium?.copyWith(
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                          Text(
                            'Live messages with the customer',
                            style: theme.textTheme.bodySmall?.copyWith(
                              color: scheme.onSurfaceVariant,
                            ),
                          ),
                        ],
                      ),
                    ),
                    if (widget.onSmsFallback != null)
                      IconButton(
                        tooltip: 'Send SMS',
                        onPressed: () => unawaited(widget.onSmsFallback!()),
                        icon: const Icon(Icons.sms_outlined),
                      ),
                    IconButton(
                      tooltip: 'Close',
                      onPressed: () => Navigator.of(context).pop(),
                      icon: const Icon(Icons.close_rounded),
                    ),
                  ],
                ),
              ),
              const Divider(height: 1),
              if (_error != null)
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                  child: Row(
                    children: [
                      Expanded(
                        child: Text(
                          _error!,
                          style: TextStyle(color: scheme.error, fontSize: 13),
                        ),
                      ),
                      TextButton(
                        onPressed: _loading ? null : () => unawaited(_open()),
                        child: const Text('Retry'),
                      ),
                    ],
                  ),
                ),
              Expanded(
                child: _loading
                    ? const Center(child: CircularProgressIndicator())
                    : _messages.isEmpty
                    ? Center(
                        child: Text(
                          'No messages yet. Say hello to the customer.',
                          style: theme.textTheme.bodyMedium?.copyWith(
                            color: scheme.onSurfaceVariant,
                          ),
                        ),
                      )
                    : ListView.builder(
                        controller: _scroll,
                        reverse: true,
                        padding: const EdgeInsets.all(14),
                        itemCount: _messages.length,
                        itemBuilder: (context, index) {
                          final msg = _messages[_messages.length - 1 - index];
                          final mine =
                              msg['senderUserId']?.toString() == _currentUserId;
                          return Align(
                            alignment: mine
                                ? Alignment.centerRight
                                : Alignment.centerLeft,
                            child: Container(
                              margin: const EdgeInsets.only(bottom: 8),
                              padding: const EdgeInsets.symmetric(
                                horizontal: 12,
                                vertical: 9,
                              ),
                              constraints: const BoxConstraints(maxWidth: 280),
                              decoration: BoxDecoration(
                                color: mine
                                    ? scheme.primaryContainer
                                    : scheme.surfaceContainerHighest,
                                borderRadius: BorderRadius.circular(14),
                              ),
                              child: Column(
                                crossAxisAlignment: CrossAxisAlignment.start,
                                children: [
                                  Text(
                                    _senderName(msg),
                                    style: theme.textTheme.labelSmall?.copyWith(
                                      color: scheme.onSurfaceVariant,
                                      fontWeight: FontWeight.w700,
                                    ),
                                  ),
                                  const SizedBox(height: 2),
                                  Text(msg['body']?.toString() ?? ''),
                                ],
                              ),
                            ),
                          );
                        },
                      ),
              ),
              const Divider(height: 1),
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 8, 12, 12),
                child: Row(
                  children: [
                    Expanded(
                      child: TextField(
                        controller: _input,
                        textInputAction: TextInputAction.send,
                        onSubmitted: (_) => unawaited(_send()),
                        decoration: const InputDecoration(
                          hintText: 'Message customer…',
                          border: OutlineInputBorder(),
                          isDense: true,
                        ),
                      ),
                    ),
                    const SizedBox(width: 8),
                    IconButton.filled(
                      onPressed: _sending ? null : () => unawaited(_send()),
                      icon: const Icon(Icons.send_rounded),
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
}

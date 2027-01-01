part of 'main.dart';

class CourierNotificationsScreen extends StatefulWidget {
  const CourierNotificationsScreen({super.key, required this.client});

  final ApiClient client;

  @override
  State<CourierNotificationsScreen> createState() =>
      _CourierNotificationsScreenState();
}

class _CourierNotificationsScreenState
    extends State<CourierNotificationsScreen> {
  List<Map<String, dynamic>> _items = [];
  StreamSubscription<CourierRealtimeEvent>? _realtime;
  bool _loading = true;
  bool _markingAll = false;
  int _listEventRevision = 0;

  @override
  void initState() {
    super.initState();
    _realtime = widget.client.realtime.events.listen((event) {
      if (event.type == CourierRealtimeEventType.notificationCreated) {
        if (!_insert(event.data)) unawaited(_load());
      } else if (event.type == CourierRealtimeEventType.notificationRead) {
        _applyRead(event.data);
      } else if (event.type == CourierRealtimeEventType.notificationReadAll) {
        _applyReadAll();
      } else if (event.type == CourierRealtimeEventType.messageRead) {
        _markConversationRead(event.data);
      } else if (event.type == CourierRealtimeEventType.reconnected) {
        unawaited(_load());
      }
    });
    unawaited(_load());
  }

  @override
  void dispose() {
    _realtime?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    final revision = _listEventRevision;
    try {
      final response = asMap(
        await widget.client.get('/v1/notifications?limit=50&offset=0'),
      );
      if (!mounted) return;
      final loaded = asList(response['items']);
      setState(() {
        final merged = <String, Map<String, dynamic>>{
          for (final item in loaded)
            if (item['id'] != null) item['id'].toString(): item,
        };
        if (_listEventRevision != revision) {
          for (final item in _items) {
            if (item['id'] != null) merged[item['id'].toString()] = item;
          }
        }
        _items = merged.values.toList()
          ..sort(
            (a, b) => (b['createdAt']?.toString() ?? '').compareTo(
              a['createdAt']?.toString() ?? '',
            ),
          );
        if (_items.length > 50) _items = _items.take(50).toList();
        _loading = false;
      });
    } catch (_) {
      if (mounted) setState(() => _loading = false);
    }
  }

  bool _insert(Map<String, dynamic> eventData) {
    final notificationId = eventData['id']?.toString();
    final category = eventData['category']?.toString() ?? 'other';
    final title = eventData['title']?.toString();
    final createdAt = eventData['createdAt']?.toString();
    if (notificationId == null || title == null || createdAt == null) {
      return false;
    }
    final id = category == 'offers' && eventData['offerId'] != null
        ? eventData['offerId'].toString()
        : notificationId;
    final item = <String, dynamic>{
      'id': id,
      'type': eventData['notificationType']?.toString() ?? 'notification',
      'category': category,
      'title': title,
      'body': eventData['body']?.toString() ?? '',
      'data': asMap(eventData['data']),
      'readAt': eventData['readAt'],
      'createdAt': createdAt,
    };
    if (!mounted) return true;
    _listEventRevision++;
    setState(() {
      _items = [item, ..._items.where((current) => current['id'] != id)];
      if (_items.length > 50) _items = _items.take(50).toList();
    });
    return true;
  }

  void _applyRead(Map<String, dynamic> data) {
    final id =
        data['notificationId']?.toString() ?? data['offerId']?.toString();
    if (id == null) return;
    _listEventRevision++;
    _updateItem(
      id,
      data['readAt']?.toString() ?? DateTime.now().toIso8601String(),
    );
  }

  void _applyReadAll() {
    _listEventRevision++;
    final now = DateTime.now().toIso8601String();
    if (mounted) {
      setState(
        () => _items = [
          for (final item in _items) {...item, 'readAt': item['readAt'] ?? now},
        ],
      );
    }
  }

  void _markConversationRead(Map<String, dynamic> data) {
    final conversationId = data['conversationId']?.toString();
    if (conversationId == null) return;
    final readerUserId = data['userId']?.toString();
    final viewer = widget.client.session?.user;
    final viewerUserId =
        viewer?['id']?.toString() ?? viewer?['userId']?.toString();
    if (readerUserId != null && readerUserId != viewerUserId) return;
    _listEventRevision++;
    final readAt =
        data['readAt']?.toString() ?? DateTime.now().toIso8601String();
    if (!mounted) return;
    setState(
      () => _items = [
        for (final item in _items)
          item['category']?.toString() == 'message' &&
                  asMap(item['data'])['conversationId']?.toString() ==
                      conversationId
              ? {...item, 'readAt': item['readAt'] ?? readAt}
              : item,
      ],
    );
  }

  void _updateItem(String id, String readAt) {
    if (!mounted) return;
    setState(
      () => _items = [
        for (final item in _items)
          item['id']?.toString() == id ? {...item, 'readAt': readAt} : item,
      ],
    );
  }

  Future<void> _markRead(Map<String, dynamic> item) async {
    if (item['readAt'] != null) return;
    final id = item['id']?.toString();
    if (id == null) return;
    final category = item['category']?.toString() ?? 'other';
    try {
      if (category == 'offers') {
        await widget.client.post(
          '/v1/notifications/offers/${Uri.encodeComponent(id)}/read',
        );
      } else {
        await widget.client.post('/v1/notifications/$id/read');
      }
      widget.client.realtime.markNotificationRead(category, notificationId: id);
      _updateItem(id, DateTime.now().toIso8601String());
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    }
  }

  Future<void> _markAllRead() async {
    if (_markingAll) return;
    setState(() => _markingAll = true);
    try {
      await widget.client.post('/v1/notifications/read-all');
      widget.client.realtime.markAllNotificationsRead();
      _applyReadAll();
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    } finally {
      if (mounted) setState(() => _markingAll = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Notifications'),
        actions: [
          ValueListenableBuilder<int>(
            valueListenable: widget.client.realtime.unreadNotificationCount,
            builder: (context, liveUnread, _) => liveUnread == 0
                ? const SizedBox.shrink()
                : IconButton(
                    tooltip: 'Mark all as read',
                    onPressed: _markingAll ? null : _markAllRead,
                    icon: _markingAll
                        ? const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Icon(Icons.done_all_rounded),
                  ),
          ),
        ],
      ),
      body: _loading && _items.isEmpty
          ? const Center(child: CircularProgressIndicator())
          : _items.isEmpty
          ? const Center(child: Text('You’re all caught up.'))
          : ListView.separated(
              padding: const EdgeInsets.all(16),
              itemCount: _items.length,
              separatorBuilder: (_, _) => const SizedBox(height: 8),
              itemBuilder: (context, index) {
                final item = _items[index];
                final unreadItem = item['readAt'] == null;
                return Card(
                  child: ListTile(
                    onTap: () => unawaited(_markRead(item)),
                    leading: Icon(
                      unreadItem
                          ? Icons.notifications_active_outlined
                          : Icons.notifications_none_rounded,
                    ),
                    title: Text(
                      item['title']?.toString() ?? 'Notification',
                      style: TextStyle(
                        fontWeight: unreadItem
                            ? FontWeight.w700
                            : FontWeight.w500,
                      ),
                    ),
                    subtitle: Text(item['body']?.toString() ?? ''),
                  ),
                );
              },
            ),
    );
  }
}

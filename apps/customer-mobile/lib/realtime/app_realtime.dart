part of '../main.dart';

enum RealtimeEventType {
  connected,
  reconnected,
  notificationCreated,
  offersChanged,
  notificationRead,
  notificationReadAll,
  messageNew,
  messageRead,
  messageDelivered,
  supportTicketCreated,
  supportMessageNew,
  supportTicketUpdated,
  supportTicketRead,
  orderCreated,
  orderStatusChanged,
  courierUpdate,
  postStats,
  socialEvent,
  communityEvent,
  communityTyping,
  communityResume,
  communityError,
  other,
}

class RealtimeEvent {
  const RealtimeEvent(this.type, this.data);
  final RealtimeEventType type;
  final Map<String, dynamic> data;
}

class AppRealtimeService {
  AppRealtimeService(this.client);

  final ApiClient client;
  final unreadMessages = ValueNotifier<int>(0);
  final UnreadNotificationCounts _notificationCounts =
      UnreadNotificationCounts();
  ValueNotifier<Map<String, int>> get unreadNotificationsByCategory =>
      _notificationCounts.value;
  final activeOrderStatuses = ValueNotifier<Map<String, String>>({});
  final postStats = ValueNotifier<Map<String, Map<String, dynamic>>>({});
  final StreamController<RealtimeEvent> _events = StreamController.broadcast();
  final Map<String, void Function(Map<String, dynamic>)> _trackingSubscribers =
      {};
  final Map<String, ({String? channelId, int sinceSeq})>
  _communitySubscriptions = {};
  final Map<String, int> _communityCursors = {};
  WebSocketChannel? _socket;
  Timer? _reconnect;
  bool _disposed = false;
  int _retry = 0;
  bool _connecting = false;
  bool _hasConnected = false;
  bool _snapshotRefreshing = false;
  bool _snapshotRefreshQueued = false;
  final Set<String> _receivedNotificationReadIds = <String>{};

  Stream<RealtimeEvent> get events => _events.stream;

  void start() {
    _disposed = false;
    _connect();
  }

  void stop() {
    _disposed = true;
    _reconnect?.cancel();
    _reconnect = null;
    _socket?.sink.close();
    _socket = null;
    _trackingSubscribers.clear();
    _communitySubscriptions.clear();
    _communityCursors.clear();
  }

  Future<void> _connect() async {
    final token = client.accessToken;
    if (_disposed ||
        _connecting ||
        _socket != null ||
        token == null ||
        token.isEmpty) {
      return;
    }
    _connecting = true;
    final base = Uri.parse(apiBaseUrl);
    final uri = base.replace(
      scheme: base.scheme == 'https' ? 'wss' : 'ws',
      path: '${base.path.replaceAll(RegExp(r'/$'), '')}/v1/social/ws',
      queryParameters: {'access_token': token},
    );
    late final WebSocketChannel socket;
    try {
      socket = WebSocketChannel.connect(uri);
      await socket.ready.timeout(const Duration(seconds: 15));
    } catch (_) {
      _connecting = false;
      _scheduleReconnect();
      return;
    }
    _connecting = false;
    if (_disposed) {
      await socket.sink.close();
      return;
    }
    _retry = 0;
    _socket = socket;
    socket.stream.listen(
      _receive,
      onDone: _scheduleReconnect,
      onError: (_) => _scheduleReconnect(),
    );
    for (final key in _trackingSubscribers.keys) {
      final split = key.split(':');
      if (split.length == 2) {
        _sendTracking('tracking.subscribe', split[0], split[1]);
      }
    }
    for (final entry in _communitySubscriptions.entries) {
      _sendCommunity(
        'community.subscribe',
        entry.key,
        entry.value.channelId,
        _communityCursors[entry.key] ?? entry.value.sinceSeq,
      );
    }
    await _refreshSnapshot();
    if (!_disposed) {
      _events.add(
        RealtimeEvent(
          _hasConnected
              ? RealtimeEventType.reconnected
              : RealtimeEventType.connected,
          const {},
        ),
      );
      _hasConnected = true;
    }
  }

  void _receive(dynamic raw) {
    if (raw is! String) return;
    try {
      final envelope = asMap(jsonDecode(raw));
      final type = envelope['type']?.toString();
      if (type == null || type == 'ready') return;
      final data = asMap(envelope['data']);
      if (type == 'social.event') {
        final social = Map<String, dynamic>.from(data);
        _events.add(RealtimeEvent(RealtimeEventType.socialEvent, social));
        final postId = social['postId']?.toString();
        if (social['type'] == 'post.stats' && postId != null) {
          postStats.value = {...postStats.value, postId: social};
          _events.add(RealtimeEvent(RealtimeEventType.postStats, social));
        }
        return;
      }
      if (type == 'community.typing') {
        _events.add(
          RealtimeEvent(
            RealtimeEventType.communityTyping,
            _typingPayload(data),
          ),
        );
        return;
      }
      if (type == 'community.resume') {
        final communityId = data['communityId']?.toString();
        if (communityId != null) {
          final events = asList(data['events']);
          final cursor = (data['cursor'] as num?)?.toInt() ?? 0;
          final previous = _communityCursors[communityId] ?? 0;
          _communityCursors[communityId] = max(previous, cursor);
          for (final item in events) {
            final event = asMap(item);
            final seq = (event['seq'] as num?)?.toInt() ?? 0;
            if (seq <= previous) continue;
            if (_isCommunityTyping(event)) {
              _events.add(
                RealtimeEvent(
                  RealtimeEventType.communityTyping,
                  _typingPayload(event),
                ),
              );
              continue;
            }
            _events.add(RealtimeEvent(RealtimeEventType.communityEvent, event));
          }
          _events.add(RealtimeEvent(RealtimeEventType.communityResume, data));
        }
        return;
      }
      if (type == 'community.event') {
        if (_isCommunityTyping(data)) {
          _events.add(
            RealtimeEvent(
              RealtimeEventType.communityTyping,
              _typingPayload(data),
            ),
          );
          return;
        }
        final communityId = data['communityId']?.toString();
        final seq =
            (envelope['seq'] as num?)?.toInt() ??
            (data['seq'] as num?)?.toInt();
        if (communityId != null && seq != null) {
          final last = _communityCursors[communityId] ?? 0;
          if (seq <= last) return;
          _communityCursors[communityId] = seq;
        }
        _events.add(RealtimeEvent(RealtimeEventType.communityEvent, data));
        return;
      }
      if (type == 'community.error') {
        _events.add(RealtimeEvent(RealtimeEventType.communityError, data));
        return;
      }
      if (type == 'tracking') {
        final key = '${data['kind']}:${data['id']}';
        final snapshot = asMap(data['snapshot']);
        _trackingSubscribers[key]?.call(snapshot);
        if (data['kind'] == 'order') {
          _setOrderStatus(
            data['id']?.toString(),
            snapshot['status']?.toString(),
          );
        }
        _events.add(RealtimeEvent(RealtimeEventType.courierUpdate, data));
        return;
      }
      if (type == 'notification.created' ||
          type == 'order.created' ||
          type == 'order.status.changed') {
        final category = type == 'notification.created'
            ? (data['category']?.toString() ?? 'other')
            : 'order';
        if (type == 'notification.created') {
          if (category == 'offers' && data['offerId'] != null) {
            _notificationCounts.noteEvent();
            unawaited(_refreshSnapshot());
          } else {
            _notificationCounts.applyCreated(category, data['id']?.toString());
          }
        }
        if (category == 'order') {
          _setOrderStatus(
            data['orderId']?.toString(),
            data['status']?.toString(),
          );
        }
      } else if (type == 'message.new') {
        final viewerUserId = asMap(client.session?.user)['id']?.toString();
        if (isUnreadChatMessageForViewer(
          data['senderUserId']?.toString(),
          viewerUserId,
        )) {
          unreadMessages.value++;
        }
      } else if (type == 'message.read' || type == 'message.delivered' ||
          type.startsWith('notification.read')) {
        if (type == 'notification.read') {
          final id =
              data['notificationId']?.toString() ?? data['offerId']?.toString();
          if (id != null && id.isNotEmpty) {
            _receivedNotificationReadIds.add(id);
            if (_receivedNotificationReadIds.length > 2048) {
              _receivedNotificationReadIds.remove(
                _receivedNotificationReadIds.first,
              );
            }
          }
        }
        unawaited(_refreshSnapshot());
      } else if (type == 'offers.changed') {
        unawaited(_refreshSnapshot());
      }
      _events.add(RealtimeEvent(_eventType(type), data));
    } catch (_) {}
  }

  bool _isCommunityTyping(Map<String, dynamic> data) {
    final nested = asMap(data['payload']);
    final eventType =
        (data['eventType'] ??
                nested['eventType'] ??
                data['type'] ??
                nested['type'])
            ?.toString();
    return eventType == 'community.typing';
  }

  Map<String, dynamic> _typingPayload(Map<String, dynamic> data) {
    final nested = asMap(data['payload']);
    return {...data, ...nested, 'type': 'community.typing'};
  }

  RealtimeEventType _eventType(String type) => switch (type) {
    'community.typing' => RealtimeEventType.communityTyping,
    'notification.created' => RealtimeEventType.notificationCreated,
    'offers.changed' => RealtimeEventType.offersChanged,
    'notification.read' => RealtimeEventType.notificationRead,
    'notification.read-all' => RealtimeEventType.notificationReadAll,
    'message.new' => RealtimeEventType.messageNew,
    'message.read' => RealtimeEventType.messageRead,
    'message.delivered' => RealtimeEventType.messageDelivered,
    'support.ticket.created' => RealtimeEventType.supportTicketCreated,
    'support.message.new' => RealtimeEventType.supportMessageNew,
    'support.ticket.updated' => RealtimeEventType.supportTicketUpdated,
    'support.ticket.read' => RealtimeEventType.supportTicketRead,
    'order.created' => RealtimeEventType.orderCreated,
    'order.status.changed' => RealtimeEventType.orderStatusChanged,
    _ => RealtimeEventType.other,
  };

  void _setOrderStatus(String? id, String? status) {
    if (id == null || status == null) return;
    final next = Map<String, String>.from(activeOrderStatuses.value);
    if (const {
      'DELIVERED',
      'CANCELLED',
      'FAILED',
      'REFUNDED',
    }.contains(status)) {
      next.remove(id);
    } else {
      next[id] = status;
    }
    activeOrderStatuses.value = next;
  }

  void seedPostStats(List<Map<String, dynamic>> posts) {
    final stats = <String, Map<String, dynamic>>{
      for (final post in posts)
        if (post['id'] != null) post['id'].toString(): post,
    };
    postStats.value = {...postStats.value, ...stats};
  }

  void markNotificationRead(String category, {String? notificationId}) {
    if (notificationId != null &&
        _receivedNotificationReadIds.contains(notificationId)) {
      return;
    }
    _notificationCounts.markRead(category);
  }

  void markAllNotificationsRead() {
    _notificationCounts.markAllRead();
  }

  Future<void> refreshSnapshot() => _refreshSnapshot();

  void subscribeTracking(
    String kind,
    String id,
    void Function(Map<String, dynamic>) onUpdate,
  ) {
    final key = '$kind:$id';
    final isNew = !_trackingSubscribers.containsKey(key);
    _trackingSubscribers[key] = onUpdate;
    if (isNew) _sendTracking('tracking.subscribe', kind, id);
  }

  void unsubscribeTracking(String kind, String id) {
    _trackingSubscribers.remove('$kind:$id');
    _sendTracking('tracking.unsubscribe', kind, id);
  }

  void _sendTracking(String type, String kind, String id) {
    final socket = _socket;
    if (socket != null) {
      socket.sink.add(
        jsonEncode({
          'type': type,
          'data': {'kind': kind, 'id': id},
        }),
      );
    }
  }

  /// Subscribe to a community's ordered event stream. On reconnect, the stored
  /// cursor is sent as `sinceSeq` so missed events are replayed without gaps.
  void subscribeCommunity(
    String communityId, {
    String? channelId,
    int sinceSeq = 0,
  }) {
    final previous = _communitySubscriptions[communityId];
    final cursor = _communityCursors[communityId] ?? sinceSeq;
    _communitySubscriptions[communityId] = (
      channelId: channelId,
      sinceSeq: sinceSeq,
    );
    _sendCommunity('community.subscribe', communityId, channelId, cursor);
    if (previous == null) _communityCursors.remove(communityId);
  }

  void unsubscribeCommunity(String communityId) {
    _communitySubscriptions.remove(communityId);
    _communityCursors.remove(communityId);
    _sendCommunity('community.unsubscribe', communityId, null, 0);
  }

  void _sendCommunity(
    String type,
    String communityId,
    String? channelId,
    int sinceSeq,
  ) {
    final socket = _socket;
    if (socket == null) return;
    socket.sink.add(
      jsonEncode({
        'type': type,
        'data': {
          'communityId': communityId,
          'channelId': ?channelId,
          'sinceSeq': sinceSeq,
        },
      }),
    );
  }

  Future<void> _refreshSnapshot() async {
    if (client.session == null || _disposed) return;
    if (_snapshotRefreshing) {
      _snapshotRefreshQueued = true;
      return;
    }
    _snapshotRefreshing = true;
    try {
      do {
        _snapshotRefreshQueued = false;
        final notificationRevision = _notificationCounts.revision;
        final snapshot = asMap(
          await client.getWithOptions(
            '/v1/realtime/snapshot',
            cacheResponse: false,
            conditional: false,
          ),
        );
        if (_disposed) return;
        if (notificationRevision == _notificationCounts.revision) {
          final rawCounts = asMap(snapshot['unreadNotificationsByCategory']);
          _notificationCounts.applySnapshot(
            rawCounts.map(
              (key, value) => MapEntry(key, (value as num?)?.toInt() ?? 0),
            ),
          );
        } else {
          // A notification or read event landed while this snapshot was in
          // flight. Keep the live value and take one fresh server snapshot.
          _snapshotRefreshQueued = true;
        }
        unreadMessages.value =
            (snapshot['unreadMessages'] as num?)?.toInt() ?? 0;
        activeOrderStatuses.value = asMap(snapshot['activeOrderStatuses'])
            .map((key, value) => MapEntry(key, value.toString()));
        postStats.value = asMap(snapshot['postStats'])
            .map((key, value) => MapEntry(key, asMap(value)));
      } while (_snapshotRefreshQueued && !_disposed);
    } catch (_) {
      // The next reconnect or read event retries the authoritative snapshot.
    } finally {
      _snapshotRefreshing = false;
      if (_snapshotRefreshQueued && !_disposed) {
        unawaited(_refreshSnapshot());
      }
    }
  }

  void _scheduleReconnect() {
    _socket = null;
    _connecting = false;
    if (_disposed) return;
    _reconnect?.cancel();
    final seconds = min(30, 1 << (_retry > 5 ? 5 : _retry));
    _retry++;
    _reconnect = Timer(Duration(seconds: seconds), _connect);
  }

  void dispose() {
    stop();
    unreadMessages.dispose();
    _notificationCounts.dispose();
    activeOrderStatuses.dispose();
    postStats.dispose();
    _events.close();
  }
}



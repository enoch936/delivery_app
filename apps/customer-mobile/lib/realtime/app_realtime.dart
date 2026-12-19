part of '../main.dart';

class RealtimeEvent {
  const RealtimeEvent(this.type, this.data);
  final String type;
  final Map<String, dynamic> data;
}

class AppRealtimeService {
  AppRealtimeService(this.client);

  final ApiClient client;
  final unreadMessages = ValueNotifier<int>(0);
  final unreadNotificationsByCategory = ValueNotifier<Map<String, int>>({
    'order': 0,
    'social': 0,
    'message': 0,
    'community': 0,
    'other': 0,
  });
  final activeOrderStatuses = ValueNotifier<Map<String, String>>({});
  final postStats = ValueNotifier<Map<String, Map<String, dynamic>>>({});
  final StreamController<RealtimeEvent> _events = StreamController.broadcast();
  final Map<String, void Function(Map<String, dynamic>)> _trackingSubscribers = {};
  WebSocket? _socket;
  Timer? _reconnect;
  bool _disposed = false;
  int _retry = 0;

  Stream<RealtimeEvent> get events => _events.stream;

  void start() {
    _disposed = false;
    _connect();
  }

  void stop() {
    _disposed = true;
    _reconnect?.cancel();
    _reconnect = null;
    _socket?.close(WebSocketStatus.normalClosure);
    _socket = null;
    _trackingSubscribers.clear();
  }

  void _connect() {
    final token = client.accessToken;
    if (_disposed || token == null || token.isEmpty) return;
    final base = Uri.parse(apiBaseUrl);
    final uri = base.replace(
      scheme: base.scheme == 'https' ? 'wss' : 'ws',
      path: '${base.path.replaceAll(RegExp(r'/$'), '')}/v1/social/ws',
      queryParameters: {'access_token': token},
    );
    WebSocket.connect(uri.toString()).then((socket) {
      if (_disposed) { socket.close(); return; }
      _retry = 0;
      _socket = socket;
      unawaited(_refreshSnapshot());
      for (final key in _trackingSubscribers.keys) {
        final split = key.split(':');
        if (split.length == 2) _sendTracking('tracking.subscribe', split[0], split[1]);
      }
      socket.listen(_receive, onDone: _scheduleReconnect, onError: (_) => _scheduleReconnect());
    }).catchError((_) => _scheduleReconnect());
  }

  void _receive(dynamic raw) {
    if (raw is! String) return;
    try {
      final envelope = asMap(jsonDecode(raw));
      final type = envelope['type']?.toString();
      if (type == null || type == 'ready') return;
      final data = asMap(envelope['data']);
      if (type == 'tracking') {
        final key = '${data['kind']}:${data['id']}';
        final snapshot = asMap(data['snapshot']);
        _trackingSubscribers[key]?.call(snapshot);
        return;
      }
      if (type == 'social.event') {
        final social = Map<String, dynamic>.from(data);
        _events.add(RealtimeEvent(type, social));
        final postId = social['postId']?.toString();
        if (social['type'] == 'post.stats' && postId != null) {
          postStats.value = {...postStats.value, postId: social};
        }
        return;
      }
      if (type == 'notification.created' || type == 'order.created') {
        final category = type == 'order.created' ? 'order' : (data['category']?.toString() ?? 'other');
        unreadNotificationsByCategory.value = {
          ...unreadNotificationsByCategory.value,
          category: (unreadNotificationsByCategory.value[category] ?? 0) + 1,
        };
      } else if (type == 'message.new') {
        unreadMessages.value++;
      } else if (type == 'message.read' || type.startsWith('notification.read')) {
        unawaited(_refreshSnapshot());
      } else if (type == 'order.status.changed') {
        final id = data['orderId']?.toString();
        final status = data['status']?.toString();
        if (id != null && status != null) activeOrderStatuses.value = {...activeOrderStatuses.value, id: status};
      }
      _events.add(RealtimeEvent(type, data));
    } catch (_) {}
  }

  void subscribeTracking(String kind, String id, void Function(Map<String, dynamic>) onUpdate) {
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
    if (socket?.readyState == WebSocket.open) {
      socket!.add(jsonEncode({'type': type, 'data': {'kind': kind, 'id': id}}));
    }
  }

  Future<void> _refreshSnapshot() async {
    if (client.session == null || _disposed) return;
    try {
      final snapshot = asMap(await client.get('/v1/realtime/snapshot'));
      final counts = asMap(snapshot['unreadNotificationsByCategory']);
      unreadNotificationsByCategory.value = counts.map((key, value) => MapEntry(key, (value as num?)?.toInt() ?? 0));
      unreadMessages.value = (snapshot['unreadMessages'] as num?)?.toInt() ?? 0;
      activeOrderStatuses.value = asMap(snapshot['activeOrderStatuses']).map((key, value) => MapEntry(key, value.toString()));
      postStats.value = asMap(snapshot['postStats']).map((key, value) => MapEntry(key, asMap(value)));
    } catch (_) {}
  }

  void _scheduleReconnect() {
    _socket = null;
    if (_disposed) return;
    _reconnect?.cancel();
    final seconds = min(30, 1 << (_retry > 5 ? 5 : _retry));
    _retry++;
    _reconnect = Timer(Duration(seconds: seconds), _connect);
  }

  void dispose() {
    stop();
    unreadMessages.dispose();
    unreadNotificationsByCategory.dispose();
    activeOrderStatuses.dispose();
    postStats.dispose();
    _events.close();
  }
}

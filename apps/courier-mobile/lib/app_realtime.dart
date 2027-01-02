import 'dart:async';
import 'dart:convert';
import 'dart:math' show min;

import 'package:flutter/foundation.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

enum CourierRealtimeEventType {
  connected,
  reconnected,
  notificationCreated,
  notificationRead,
  notificationReadAll,
  offersChanged,
  messageNew,
  messageRead,
  messageDelivered,
  supportTicketCreated,
  supportMessageNew,
  supportTicketUpdated,
  supportTicketRead,
  orderCreated,
  orderStatusChanged,
  other,
}

class CourierRealtimeEvent {
  const CourierRealtimeEvent(this.type, this.data);
  final CourierRealtimeEventType type;
  final Map<String, dynamic> data;
}

/// Shared WebSocket client for the courier app (`/v1/social/ws`).
/// Uses the same authenticated `app:realtime` event channel as customer-mobile,
/// merchant-web, and admin-web with exponential backoff and reconnect catch-up.
class CourierRealtimeService {
  CourierRealtimeService({
    required this.apiBaseUrl,
    required this.accessToken,
    required this.fetchSnapshot,
  });

  final String Function() apiBaseUrl;
  final String? Function() accessToken;
  final Future<Map<String, dynamic>> Function() fetchSnapshot;

  final StreamController<CourierRealtimeEvent> _events =
      StreamController<CourierRealtimeEvent>.broadcast();
  final ValueNotifier<bool> connected = ValueNotifier<bool>(false);
  final ValueNotifier<int> unreadNotificationCount = ValueNotifier<int>(0);
  final Map<String, int> _unreadByCategory = {};
  final Set<String> _seenNotificationIds = <String>{};
  final Set<String> _receivedNotificationReadIds = <String>{};

  WebSocketChannel? _socket;
  Timer? _reconnect;
  bool _disposed = false;
  bool _connecting = false;
  bool _hasConnected = false;
  int _retry = 0;
  int _notificationRevision = 0;
  bool _snapshotRefreshing = false;
  bool _snapshotRefreshQueued = false;

  Stream<CourierRealtimeEvent> get events => _events.stream;

  void start() {
    _disposed = false;
    unawaited(_connect());
  }

  void stop() {
    _disposed = true;
    _reconnect?.cancel();
    _reconnect = null;
    final socket = _socket;
    _socket = null;
    _connecting = false;
    connected.value = false;
    socket?.sink.close();
    unreadNotificationCount.value = 0;
    _unreadByCategory.clear();
    _seenNotificationIds.clear();
    _receivedNotificationReadIds.clear();
  }

  Future<void> _connect() async {
    final token = accessToken();
    final rawBase = apiBaseUrl().trim();
    if (_disposed ||
        _connecting ||
        _socket != null ||
        token == null ||
        token.isEmpty ||
        rawBase.isEmpty) {
      return;
    }
    _connecting = true;
    final base = Uri.parse(rawBase);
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
    connected.value = true;
    socket.stream.listen(
      _receive,
      onDone: _scheduleReconnect,
      onError: (_) => _scheduleReconnect(),
    );
    unawaited(_refreshSnapshot());
    if (!_disposed && !_events.isClosed) {
      _events.add(
        CourierRealtimeEvent(
          _hasConnected
              ? CourierRealtimeEventType.reconnected
              : CourierRealtimeEventType.connected,
          const {},
        ),
      );
      _hasConnected = true;
    }
  }

  void _receive(dynamic raw) {
    if (raw is! String || _events.isClosed) return;
    try {
      final envelope = jsonDecode(raw);
      if (envelope is! Map) return;
      final type = envelope['type']?.toString();
      if (type == null || type == 'ready') return;
      final rawData = envelope['data'];
      final data = rawData is Map
          ? Map<String, dynamic>.from(rawData)
          : const <String, dynamic>{};
      if (type == 'notification.created') {
        final id = data['id']?.toString();
        if (data['category']?.toString() == 'offers' &&
            data['offerId'] != null) {
          _notificationRevision++;
          unawaited(_refreshSnapshot());
        } else if (id == null || _seenNotificationIds.add(id)) {
          _notificationRevision++;
          final category = data['category']?.toString() ?? 'other';
          _unreadByCategory[category] = (_unreadByCategory[category] ?? 0) + 1;
          _publishUnreadCount();
          if (_seenNotificationIds.length > 2048) {
            _seenNotificationIds.remove(_seenNotificationIds.first);
          }
        }
      } else if (type == 'notification.read-all') {
        _notificationRevision++;
        _unreadByCategory.updateAll((_, _) => 0);
        _publishUnreadCount();
      } else if (type == 'notification.read' || type == 'offers.changed') {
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
        _notificationRevision++;
        unawaited(_refreshSnapshot());
      } else if (type == 'message.read' || type == 'message.delivered') {
        _notificationRevision++;
        unawaited(_refreshSnapshot());
      }
      _events.add(CourierRealtimeEvent(_eventType(type), data));
    } catch (_) {
      // Ignore malformed frames so the socket stays open.
    }
  }

  CourierRealtimeEventType _eventType(String type) => switch (type) {
    'notification.created' => CourierRealtimeEventType.notificationCreated,
    'notification.read' => CourierRealtimeEventType.notificationRead,
    'notification.read-all' => CourierRealtimeEventType.notificationReadAll,
    'offers.changed' => CourierRealtimeEventType.offersChanged,
    'message.new' => CourierRealtimeEventType.messageNew,
    'message.read' => CourierRealtimeEventType.messageRead,
    'message.delivered' => CourierRealtimeEventType.messageDelivered,
    'support.ticket.created' => CourierRealtimeEventType.supportTicketCreated,
    'support.message.new' => CourierRealtimeEventType.supportMessageNew,
    'support.ticket.updated' => CourierRealtimeEventType.supportTicketUpdated,
    'support.ticket.read' => CourierRealtimeEventType.supportTicketRead,
    'order.created' => CourierRealtimeEventType.orderCreated,
    'order.status.changed' => CourierRealtimeEventType.orderStatusChanged,
    _ => CourierRealtimeEventType.other,
  };

  Future<void> _refreshSnapshot() async {
    if (_disposed || accessToken() == null) return;
    if (_snapshotRefreshing) {
      _snapshotRefreshQueued = true;
      return;
    }
    _snapshotRefreshing = true;
    try {
      do {
        _snapshotRefreshQueued = false;
        final revision = _notificationRevision;
        final snapshot = await fetchSnapshot();
        if (_disposed) return;
        final raw = snapshot['unreadNotificationsByCategory'];
        if (raw is Map && revision == _notificationRevision) {
          _unreadByCategory
            ..clear()
            ..addAll(
              raw.map(
                (key, value) =>
                    MapEntry(key.toString(), (value as num?)?.toInt() ?? 0),
              ),
            );
          _publishUnreadCount();
        } else if (revision != _notificationRevision) {
          _snapshotRefreshQueued = true;
        }
      } while (_snapshotRefreshQueued && !_disposed);
    } catch (_) {
      // Reconnect and the next notification event retry the authoritative count.
    } finally {
      _snapshotRefreshing = false;
      if (_snapshotRefreshQueued && !_disposed) {
        unawaited(_refreshSnapshot());
      }
    }
  }

  void _publishUnreadCount() {
    unreadNotificationCount.value = _unreadByCategory.values.fold<int>(
      0,
      (sum, count) => sum + count,
    );
  }

  void markNotificationRead(String category, {String? notificationId}) {
    if (notificationId != null &&
        _receivedNotificationReadIds.contains(notificationId)) {
      return;
    }
    final count = _unreadByCategory[category] ?? 0;
    _unreadByCategory[category] = count > 0 ? count - 1 : 0;
    _notificationRevision++;
    _publishUnreadCount();
  }

  void markAllNotificationsRead() {
    _unreadByCategory.updateAll((_, _) => 0);
    _notificationRevision++;
    _publishUnreadCount();
  }

  void _scheduleReconnect() {
    _socket = null;
    _connecting = false;
    connected.value = false;
    if (_disposed) return;
    _reconnect?.cancel();
    final seconds = min(30, 1 << (_retry > 5 ? 5 : _retry));
    _retry++;
    _reconnect = Timer(Duration(seconds: seconds), () => unawaited(_connect()));
  }

  void dispose() {
    stop();
    connected.dispose();
    unreadNotificationCount.dispose();
    _events.close();
  }
}




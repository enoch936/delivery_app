import 'dart:async';
import 'dart:convert';
import 'dart:math' show min;

import 'package:flutter/foundation.dart';
import 'package:web_socket_channel/web_socket_channel.dart';

enum CourierRealtimeEventType {
  connected,
  reconnected,
  notificationCreated,
  messageNew,
  messageRead,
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
  });

  final String Function() apiBaseUrl;
  final String? Function() accessToken;

  final StreamController<CourierRealtimeEvent> _events =
      StreamController<CourierRealtimeEvent>.broadcast();
  final ValueNotifier<bool> connected = ValueNotifier<bool>(false);

  WebSocketChannel? _socket;
  Timer? _reconnect;
  bool _disposed = false;
  bool _connecting = false;
  bool _hasConnected = false;
  int _retry = 0;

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
      _events.add(CourierRealtimeEvent(_eventType(type), data));
    } catch (_) {
      // Ignore malformed frames so the socket stays open.
    }
  }

  CourierRealtimeEventType _eventType(String type) => switch (type) {
    'notification.created' => CourierRealtimeEventType.notificationCreated,
    'message.new' => CourierRealtimeEventType.messageNew,
    'message.read' => CourierRealtimeEventType.messageRead,
    'support.ticket.created' => CourierRealtimeEventType.supportTicketCreated,
    'support.message.new' => CourierRealtimeEventType.supportMessageNew,
    'support.ticket.updated' => CourierRealtimeEventType.supportTicketUpdated,
    'support.ticket.read' => CourierRealtimeEventType.supportTicketRead,
    'order.created' => CourierRealtimeEventType.orderCreated,
    'order.status.changed' => CourierRealtimeEventType.orderStatusChanged,
    _ => CourierRealtimeEventType.other,
  };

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
    _events.close();
  }
}

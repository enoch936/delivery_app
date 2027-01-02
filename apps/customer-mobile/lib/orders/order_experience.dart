part of '../main.dart';

const _oxActiveStatuses = {
  'PENDING_CONFIRMATION',
  'AWAITING_PAYMENT',
  'CONFIRMED',
  'ACCEPTED_BY_MERCHANT',
  'PREPARING',
  'READY_FOR_PICKUP',
  'COURIER_ASSIGNED',
  'COURIER_ARRIVING_PICKUP',
  'PICKED_UP',
  'IN_TRANSIT',
};

const _oxIssueCategories = {
  'missing_item': 'Missing item',
  'wrong_item': 'Wrong item',
  'damaged': 'Damaged item',
  'late_delivery': 'Late delivery',
  'never_delivered': 'Never delivered',
  'quality': 'Quality problem',
  'courier_issue': 'Courier issue',
  'merchant_issue': 'Merchant issue',
  'refund_request': 'Refund request',
  'other': 'Something else',
};

String _oxStatusText(String? status) {
  switch (status) {
    case 'PENDING_CONFIRMATION':
      return 'Awaiting confirmation';
    case 'AWAITING_PAYMENT':
      return 'Awaiting payment';
    case 'CONFIRMED':
      return 'Confirmed';
    case 'ACCEPTED_BY_MERCHANT':
      return 'Merchant accepted';
    case 'PREPARING':
      return 'Preparing your order';
    case 'READY_FOR_PICKUP':
      return 'Ready for pickup';
    case 'COURIER_ASSIGNED':
      return 'Courier assigned';
    case 'COURIER_ARRIVING_PICKUP':
      return 'Courier at pickup';
    case 'PICKED_UP':
      return 'Picked up';
    case 'IN_TRANSIT':
      return 'On the way';
    case 'DELIVERED':
      return 'Delivered';
    case 'CANCELLED':
      return 'Cancelled';
    case 'FAILED':
      return 'Delivery failed';
    case 'REFUND_PENDING':
      return 'Refund pending';
    case 'REFUNDED':
      return 'Refunded';
    default:
      return label(status);
  }
}

Color _oxStatusColor(String? status) {
  switch (status) {
    case 'DELIVERED':
    case 'REFUNDED':
      return const Color(0xFF2E7D5B);
    case 'CANCELLED':
    case 'FAILED':
      return const Color(0xFFB3261E);
    case 'REFUND_PENDING':
      return const Color(0xFFB26A00);
    case 'IN_TRANSIT':
    case 'PICKED_UP':
      return const Color(0xFF0B6E99);
    case 'COURIER_ASSIGNED':
    case 'COURIER_ARRIVING_PICKUP':
      return const Color(0xFF5B4BC4);
    case 'PREPARING':
    case 'READY_FOR_PICKUP':
      return const Color(0xFFB26A00);
    default:
      return const Color(0xFF4A5D52);
  }
}

const _oxStages = [
  'Confirmed',
  'Preparing',
  'Courier',
  'On the way',
  'Delivered',
];

int _oxStageIndex(String? status) {
  switch (status) {
    case 'PENDING_CONFIRMATION':
    case 'AWAITING_PAYMENT':
    case 'CONFIRMED':
    case 'ACCEPTED_BY_MERCHANT':
      return 0;
    case 'PREPARING':
    case 'READY_FOR_PICKUP':
      return 1;
    case 'COURIER_ASSIGNED':
    case 'COURIER_ARRIVING_PICKUP':
      return 2;
    case 'PICKED_UP':
    case 'IN_TRANSIT':
      return 3;
    case 'DELIVERED':
      return 4;
    default:
      return -1;
  }
}

String _oxStatusDetail(String? status, {String? fulfillmentType}) {
  switch (status) {
    case 'PENDING_CONFIRMATION':
      return 'We received your order and are waiting for confirmation.';
    case 'AWAITING_PAYMENT':
      return 'Complete payment to confirm this order.';
    case 'CONFIRMED':
    case 'ACCEPTED_BY_MERCHANT':
      return 'The merchant has your order and will start preparing it.';
    case 'PREPARING':
      return 'Your order is being prepared.';
    case 'READY_FOR_PICKUP':
      return fulfillmentType == 'pickup'
          ? 'Your order is ready. Show the pickup code when you collect it.'
          : 'Your order is ready. Choose a courier to start delivery.';
    case 'COURIER_ASSIGNED':
      return 'A courier accepted your order and is heading to the store.';
    case 'COURIER_ARRIVING_PICKUP':
      return 'The courier is at the store for pickup.';
    case 'PICKED_UP':
      return 'Your order was picked up and is getting ready to leave.';
    case 'IN_TRANSIT':
      return 'Your courier is on the way to you.';
    case 'DELIVERED':
      return 'Order delivered. Enjoy your meal.';
    case 'CANCELLED':
      return 'This order was cancelled.';
    case 'FAILED':
      return 'Delivery could not be completed.';
    case 'REFUND_PENDING':
      return 'A refund is being processed for this order.';
    case 'REFUNDED':
      return 'This order was refunded.';
    default:
      return 'We will show live updates here.';
  }
}

bool _oxIsTerminal(String? status) =>
    status == 'DELIVERED' ||
    status == 'CANCELLED' ||
    status == 'FAILED' ||
    status == 'REFUND_PENDING' ||
    status == 'REFUNDED';

IconData _oxStatusIcon(String? status) {
  switch (status) {
    case 'DELIVERED':
      return Icons.check_circle_rounded;
    case 'CANCELLED':
      return Icons.cancel_rounded;
    case 'FAILED':
      return Icons.error_rounded;
    case 'REFUND_PENDING':
    case 'REFUNDED':
      return Icons.currency_exchange_rounded;
    case 'IN_TRANSIT':
    case 'PICKED_UP':
    case 'COURIER_ARRIVING_PICKUP':
      return Icons.delivery_dining_rounded;
    case 'COURIER_ASSIGNED':
      return Icons.person_pin_circle_rounded;
    case 'PREPARING':
    case 'READY_FOR_PICKUP':
      return Icons.restaurant_rounded;
    default:
      return Icons.receipt_long_rounded;
  }
}

String _oxDayLabel(DateTime time) {
  final now = DateTime.now();
  final today = DateTime(now.year, now.month, now.day);
  final day = DateTime(time.year, time.month, time.day);
  final difference = today.difference(day).inDays;
  if (difference == 0) return 'Today';
  if (difference == 1) return 'Yesterday';
  return shortDate(time.toIso8601String());
}

bool _oxSameDay(DateTime? a, DateTime? b) {
  if (a == null || b == null) return false;
  return a.year == b.year && a.month == b.month && a.day == b.day;
}

DateTime? _oxDate(dynamic value) {
  if (value == null) return null;
  return DateTime.tryParse(value.toString());
}

String _oxRelative(DateTime? time) {
  if (time == null) return 'just now';
  final seconds = DateTime.now().difference(time).inSeconds;
  if (seconds < 10) return 'just now';
  if (seconds < 60) return '${seconds}s ago';
  final minutes = seconds ~/ 60;
  if (minutes < 60) return '${minutes}m ago';
  final hours = minutes ~/ 60;
  if (hours < 24) return '${hours}h ago';
  return shortDate(time.toIso8601String());
}

String _oxEtaLabel(Map<String, dynamic> eta) {
  final min = eta['minMinutes'];
  final max = eta['maxMinutes'];
  if (min is num && max is num) return '${min.round()}–${max.round()} min';
  final minutes = eta['minutes'];
  if (minutes is num) return '~${minutes.round()} min';
  return 'Calculating';
}

Color _oxEtaColor(String? confidence) {
  switch (confidence) {
    case 'high':
      return const Color(0xFF2E7D5B);
    case 'medium':
      return const Color(0xFFB26A00);
    default:
      return const Color(0xFFB3261E);
  }
}

class OrdersScreen extends StatefulWidget {
  const OrdersScreen({super.key, required this.client});

  final ApiClient client;

  @override
  State<OrdersScreen> createState() => _OrdersScreenState();
}

class _OrdersScreenState extends State<OrdersScreen> {
  static const _buckets = ['active', 'past', 'cancelled', 'failed', 'all'];

  final Map<String, String> _knownStatuses = {};
  List<Map<String, dynamic>> _orders = [];
  Map<String, dynamic> _counts = {};
  String _bucket = 'active';
  String? _error;
  bool _loading = true;
  bool _firstLoad = true;
  StreamSubscription<RealtimeEvent>? _realtime;
  StreamSubscription<String>? _readCacheSub;

  String get _ordersListPath => '/v1/orders?bucket=$_bucket&limit=50';

  @override
  void initState() {
    super.initState();
    final cached = widget.client.readCached(_ordersListPath);
    if (cached is Map && asList(cached['items']).isNotEmpty) {
      final items = asList(cached['items']);
      _orders = items;
      _counts = asMap(cached['counts']);
      _loading = false;
      for (final order in items) {
        final id = order['id']?.toString();
        final status = order['status']?.toString();
        if (id != null && status != null) _knownStatuses[id] = status;
      }
    }
    _readCacheSub = widget.client.cacheUpdates.listen(_onReadCacheUpdated);
    _load();
    _realtime = widget.client.realtime.events.listen((event) {
      final orderId = event.data['orderId']?.toString();
      final orderNotification =
          event.type == RealtimeEventType.notificationCreated &&
          event.data['category']?.toString() == 'order';
      if (event.type == RealtimeEventType.reconnected ||
          event.type == RealtimeEventType.orderCreated ||
          event.type == RealtimeEventType.orderStatusChanged ||
          (orderNotification && (orderId == null || orderId.isNotEmpty))) {
        unawaited(_load(silent: true));
      }
    });
  }

  void _onReadCacheUpdated(String path) {
    if (!mounted || path != _ordersListPath) return;
    final value = widget.client.readCached(path);
    if (value is! Map) return;
    final items = asList(value['items']);
    if (items.isEmpty && _orders.isNotEmpty) return;
    setState(() {
      _orders = items;
      _counts = asMap(value['counts']);
      _error = null;
      _loading = false;
      for (final order in items) {
        final id = order['id']?.toString();
        final status = order['status']?.toString();
        if (id != null && status != null) _knownStatuses[id] = status;
      }
    });
  }

  Future<void> _refreshOrdersFromPull() async {
    widget.client.invalidateReadCache('/v1/orders');
    await _load();
  }

  @override
  void dispose() {
    _readCacheSub?.cancel();
    _realtime?.cancel();
    super.dispose();
  }

  Future<void> _load({bool silent = false}) async {
    if (!silent) {
      setState(() {
        _loading = _orders.isEmpty;
        _error = null;
      });
    }
    try {
      final result = asMap(
        await widget.client.get('/v1/orders?bucket=$_bucket&limit=50'),
      );
      if (!mounted) return;
      final items = asList(result['items']);
      if (!_firstLoad) {
        for (final order in items) {
          final id = order['id']?.toString();
          final status = order['status']?.toString();
          final previous = id == null ? null : _knownStatuses[id];
          if (id != null &&
              status != null &&
              previous != null &&
              previous != status) {
            _showMessage(
              '${order['orderNumber'] ?? 'Your order'} is now ${_oxStatusText(status).toLowerCase()}.',
              status: status,
            );
          }
        }
      }
      _firstLoad = false;
      setState(() {
        _orders = items;
        _counts = asMap(result['counts']);
        _error = null;
        _loading = false;
        for (final order in items) {
          final id = order['id']?.toString();
          final status = order['status']?.toString();
          if (id != null && status != null) _knownStatuses[id] = status;
        }
      });
    } catch (cause) {
      if (!mounted) return;
      if (!silent) setState(() => _error = cause.toString());
      if (!silent) setState(() => _loading = false);
    }
  }

  void _showMessage(String message, {String? status}) {
    if (!mounted) return;
    final isDelivered = status == 'DELIVERED';
    final isCancelled = status == 'CANCELLED' || status == 'FAILED';
    final isRefund = status == 'REFUND_PENDING' || status == 'REFUNDED';
    final isProgress = status == 'ACCEPTED_BY_MERCHANT' || status == 'PREPARING' || status == 'COURIER_ASSIGNED' || status == 'COURIER_ARRIVING_PICKUP' || status == 'PICKED_UP' || status == 'IN_TRANSIT' || status == 'READY_FOR_PICKUP' || status == 'CONFIRMED';
    if (isDelivered) {
      HapticFeedback.mediumImpact();
      showAppCelebration(context, title: 'Delivered!', message: message, icon: Icons.celebration_rounded, color: const Color(0xFF1F6A45));
      return;
    }
    if (isCancelled) {
      HapticFeedback.mediumImpact();
      showAppCelebration(context, title: status == 'FAILED' ? 'Delivery issue' : 'Order cancelled', message: message, icon: status == 'FAILED' ? Icons.error_outline_rounded : Icons.cancel_outlined, color: const Color(0xFF8B3A3A));
      return;
    }
    if (isRefund) {
      HapticFeedback.lightImpact();
      showAppCelebration(context, title: 'Refund update', message: message, icon: Icons.account_balance_wallet_outlined, color: const Color(0xFF5C4A1E));
      return;
    }
    final color = isProgress ? const Color(0xFF1F6A45) : const Color(0xFF20261F);
    final icon = switch (status) {
      'ACCEPTED_BY_MERCHANT' || 'CONFIRMED' => Icons.storefront_rounded,
      'PREPARING' => Icons.restaurant_rounded,
      'READY_FOR_PICKUP' => Icons.shopping_bag_rounded,
      'COURIER_ASSIGNED' => Icons.delivery_dining_rounded,
      'PICKED_UP' || 'IN_TRANSIT' => Icons.local_shipping_rounded,
      _ => Icons.notifications_rounded,
    };
    if (isProgress) HapticFeedback.lightImpact();
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(
      behavior: SnackBarBehavior.floating,
      backgroundColor: color,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
      content: Row(children:[Icon(icon, color: Colors.white, size: 18), const SizedBox(width: 10), Expanded(child: Text(message))]),
    ));
  }

  int _count(String bucket) {
    final value = _counts[bucket];
    return value is num ? value.toInt() : 0;
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final bodyPadding = MediaQuery.paddingOf(context);
    const bucketStripHeight = 66.0; // 8 + 54 + 4 around the 54px category bar
    return Stack(
      fit: StackFit.expand,
      children: [
        Positioned.fill(
          child: RefreshIndicator(
            onRefresh: _refreshOrdersFromPull,
            child: ListView(
              physics: const AlwaysScrollableScrollPhysics(),
              padding: EdgeInsets.fromLTRB(
                20,
                bodyPadding.top + bucketStripHeight + 8,
                20,
                bodyPadding.bottom + 20,
              ),
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            'Your orders',
                            style: theme.textTheme.headlineSmall?.copyWith(
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            'Track deliveries, manage refunds and chat with the store.',
                            style: theme.textTheme.bodyMedium?.copyWith(
                              color: theme.colorScheme.onSurfaceVariant,
                            ),
                          ),
                        ],
                      ),
                    ),
                    IconButton(
                      tooltip: 'Refresh',
                      onPressed: _load,
                      icon: const Icon(Icons.refresh_rounded),
                    ),
                  ],
                ),
                const SizedBox(height: 14),
                if (_error != null && _error!.contains('401')) ...[
                  Card(
                    child: Padding(
                      padding: const EdgeInsets.all(24),
                      child: Column(
                        children: [
                          const Icon(
                            Icons.lock_clock_outlined,
                            size: 48,
                            color: Color(0xFFE8613D),
                          ),
                          const SizedBox(height: 12),
                          const Text(
                            'Session Expired',
                            style: TextStyle(
                              fontWeight: FontWeight.w800,
                              fontSize: 18,
                            ),
                          ),
                          const SizedBox(height: 6),
                          const Text(
                            'Please sign in again to view your active orders and delivery history.',
                            textAlign: TextAlign.center,
                            style: TextStyle(color: Color(0xFF6B7468)),
                          ),
                          const SizedBox(height: 16),
                          FilledButton(
                            onPressed: () => widget.client.signOut(),
                            child: const Text('Sign in with Phone'),
                          ),
                        ],
                      ),
                    ),
                  ),
                ] else if (_error != null) ...[
                  ErrorBanner(message: _error!, onRetry: _load),
                ],
                if (_loading && _orders.isEmpty)
                  const Padding(
                    padding: EdgeInsets.only(top: 24),
                    child: AppListLoading(itemCount: 3),
                  ),
                if (!_loading && _orders.isEmpty && _error == null)
                  EmptyState(
                    icon: Icons.receipt_long_outlined,
                    title: _bucket == 'active'
                        ? 'No active orders'
                        : 'No ${_bucket == 'all' ? '' : '${label(_bucket).toLowerCase()} '}orders yet',
                    message: _bucket == 'active'
                        ? 'Start shopping and your live delivery will appear here.'
                        : 'Your delivery history will appear here.',
                  ),
                ..._orders.map(
                  (order) => Padding(
                    padding: const EdgeInsets.only(bottom: 10),
                    child: _OxOrderCard(
                      order: order,
                      onTap: () async {
                        await Navigator.of(context).push(
                          MaterialPageRoute<void>(
                            builder: (_) => OrderDetailScreen(
                              client: widget.client,
                              orderId: order['id'] as String,
                            ),
                          ),
                        );
                        _load();
                      },
                    ),
                  ),
                ),
              ],
            ),
          ),
        ),
        FloatingSecondaryStrip(
          height: bucketStripHeight,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
            child: _ordersBucketBar(),
          ),
        ),
      ],
    );
  }

  Widget _ordersBucketBar() {
    const icons = <String, IconData>{
      'active': Icons.local_shipping_outlined,
      'past': Icons.history_rounded,
      'cancelled': Icons.cancel_outlined,
      'failed': Icons.error_outline_rounded,
      'all': Icons.receipt_long_outlined,
    };
    final selected = _buckets.indexOf(_bucket);
    return FloatingCategoryBar(
      semanticsLabel: 'Order status filters',
      selectedIndex: selected < 0 ? 0 : selected,
      minItemWidth: 86,
      frosted: true,
      onSelected: (index) {
        final bucket = _buckets[index];
        if (_bucket == bucket) return;
        setState(() {
          _bucket = bucket;
          _orders = [];
          _loading = true;
        });
        _load();
      },
      items: [
        for (final bucket in _buckets)
          FloatingBarItem(
            icon: icons[bucket] ?? Icons.receipt_long_outlined,
            label: label(bucket),
            badge: _count(bucket) > 0 ? '${_count(bucket)}' : null,
          ),
      ],
    );
  }
}

class _OxOrderCard extends StatelessWidget {
  const _OxOrderCard({required this.order, required this.onTap});

  final Map<String, dynamic> order;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final status = order['status']?.toString();
    final color = _oxStatusColor(status);
    final active = _oxActiveStatuses.contains(status);
    final currency = order['currency']?.toString();
    final eta = order['deliveryEstimateMinutes'];
    final created = _oxDate(order['createdAt']);
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(16, 14, 12, 14),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  StatusPulse(
                    color: color,
                    size: 46,
                    child: Container(
                      width: 40, height: 40,
                      decoration: BoxDecoration(color: color.withValues(alpha: 0.14), shape: BoxShape.circle),
                      child: Icon(active ? Icons.delivery_dining_rounded : Icons.storefront_rounded, color: color, size: 20),
                    ),
                  ),
                  const SizedBox(width: 12),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Text(
                          order['merchantName']?.toString() ?? 'Merchant',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: const TextStyle(
                            fontWeight: FontWeight.w800,
                            fontSize: 16,
                          ),
                        ),
                        const SizedBox(height: 2),
                        Text(
                          '${order['orderNumber']} · ${order['itemCount']} item${(order['itemCount'] as num?) == 1 ? '' : 's'}',
                          style: theme.textTheme.bodySmall?.copyWith(
                            color: theme.colorScheme.onSurfaceVariant,
                          ),
                        ),
                      ],
                    ),
                  ),
                  const Icon(Icons.chevron_right_rounded),
                ],
              ),
              const SizedBox(height: 12),
              Row(
                children: [
                  _OxStatusPill(status: status),
                  if (active && eta is num) ...[
                    const SizedBox(width: 8),
                    Icon(
                      Icons.schedule_rounded,
                      size: 15,
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                    const SizedBox(width: 3),
                    Text(
                      '~${eta.round()} min',
                      style: theme.textTheme.bodySmall,
                    ),
                  ],
                  const Spacer(),
                  Text(
                    money(order['totalMinor'] as num?, currency),
                    style: const TextStyle(fontWeight: FontWeight.w800),
                  ),
                ],
              ),
              const SizedBox(height: 6),
              Text(
                [
                  if (created != null) 'Placed ${shortDate(created.toIso8601String())}',
                  if ((order['fulfillmentType'] ?? order['orderType']) != null)
                    label((order['fulfillmentType'] ?? order['orderType']).toString()),
                ].join(' · '),
                style: theme.textTheme.bodySmall?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _OxStatusPill extends StatelessWidget {
  const _OxStatusPill({required this.status, this.compact = false});

  final String? status;
  final bool compact;

  @override
  Widget build(BuildContext context) {
    final color = _oxStatusColor(status);
    return Container(
      padding: EdgeInsets.symmetric(
        horizontal: compact ? 8 : 10,
        vertical: compact ? 3 : 5,
      ),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(999),
        border: Border.all(color: color.withValues(alpha: 0.28)),
      ),
      child: Text(
        _oxStatusText(status),
        style: TextStyle(
          color: color,
          fontSize: compact ? 11 : 12,
          fontWeight: FontWeight.w800,
        ),
      ),
    );
  }
}

class OrderDetailScreen extends StatefulWidget {
  const OrderDetailScreen({
    super.key,
    required this.client,
    required this.orderId,
  });

  final ApiClient client;
  final String orderId;

  @override
  State<OrderDetailScreen> createState() => _OrderDetailScreenState();
}

class _OrderDetailScreenState extends State<OrderDetailScreen>
    with WidgetsBindingObserver {
  Map<String, dynamic>? _order;
  Map<String, dynamic>? _tracking;
  String? _error;
  bool _loading = true;
  bool _busy = false;
  bool _firstLoad = true;
  String? _lastStatus;
  StreamSubscription<RealtimeEvent>? _realtime;
  StreamSubscription<String>? _readCacheSub;
  bool _disposed = false;
  List<Map<String, dynamic>> _selectableCouriers = const [];
  Map<String, dynamic>? _pendingCourierRequest;
  bool _courierBusy = false;
  bool _confirmingHandoff = false;

  String get _orderDetailPath => '/v1/orders/${widget.orderId}';

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    final cached = widget.client.readCached(_orderDetailPath);
    if (cached is Map && cached.isNotEmpty) {
      _order = Map<String, dynamic>.from(cached);
      _loading = false;
    }
    _readCacheSub = widget.client.cacheUpdates.listen((path) {
      if (!mounted || path != _orderDetailPath || _busy || _courierBusy) return;
      final value = widget.client.readCached(path);
      if (value is! Map || value.isEmpty) return;
      final status = value['status']?.toString();
      setState(() {
        _order = Map<String, dynamic>.from(value);
        _lastStatus = status ?? _lastStatus;
        _error = null;
        _loading = false;
      });
    });
    _load();
    _realtime = widget.client.realtime.events.listen((event) {
      final notificationForOrder =
          event.type == RealtimeEventType.notificationCreated &&
          event.data['category']?.toString() == 'order';
      final orderId = event.data['orderId']?.toString();
      if (event.type == RealtimeEventType.reconnected ||
          (orderId == widget.orderId &&
              (event.type == RealtimeEventType.orderCreated ||
                  event.type == RealtimeEventType.orderStatusChanged ||
                  notificationForOrder))) {
        unawaited(_load(silent: true));
      }
    });
    _connectLiveTracking();
  }

  @override
  void dispose() {
    _disposed = true;
    WidgetsBinding.instance.removeObserver(this);
    _readCacheSub?.cancel();
    _realtime?.cancel();
    widget.client.realtime.unsubscribeTracking('order', widget.orderId);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _load(silent: true);
      _connectLiveTracking();
    }
  }

  Future<void> _load({bool silent = false}) async {
    if (!silent) {
      setState(() {
        _loading = _order == null;
        _error = null;
      });
    }
    try {
      final detail = asMap(
        await widget.client.get('/v1/orders/${widget.orderId}'),
      );
      Map<String, dynamic>? tracking;
      try {
        tracking = asMap(
          await widget.client.get('/v1/tracking/${widget.orderId}'),
        );
      } catch (_) {
        tracking = null;
      }
      final status = detail['status']?.toString();
      var selectableCouriers = _selectableCouriers;
      Map<String, dynamic>? pendingCourierRequest = _pendingCourierRequest;
      if (status == 'READY_FOR_PICKUP' &&
          detail['fulfillmentType'] == 'delivery') {
        try {
          final selection = asMap(
            await widget.client.get('/v1/orders/${widget.orderId}/couriers'),
          );
          selectableCouriers = asList(selection['items'])
              .map((item) => asMap(item))
              .toList(growable: false);
          pendingCourierRequest = selection['pendingRequest'] is Map
              ? asMap(selection['pendingRequest'])
              : null;
        } catch (_) {
          // Keep the last known courier list when the lookup fails.
        }
      } else {
        selectableCouriers = const [];
        pendingCourierRequest = null;
      }
      if (!mounted) return;
      _handleStatus(status);
      setState(() {
        _order = detail;
        _tracking = tracking;
        _selectableCouriers = selectableCouriers;
        _pendingCourierRequest = pendingCourierRequest;
        _error = null;
        _loading = false;
      });
    } catch (cause) {
      if (!mounted) return;
      if (!silent) {
        setState(() {
          _error = cause.toString();
          _loading = false;
        });
      }
    }
  }

  void _handleStatus(String? status) {
    if (!_firstLoad &&
        status != null &&
        _lastStatus != null &&
        status != _lastStatus) {
      _showMessage('Order update: ${_oxStatusText(status)}');
    }
    if (status != null) _lastStatus = status;
    _firstLoad = false;
  }

  Future<void> _connectLiveTracking() async {
    if (_disposed) return;
    widget.client.realtime.subscribeTracking('order', widget.orderId, (data) {
      if (_disposed || !mounted) return;
      final incomingStatus = data['status']?.toString();
      if (incomingStatus != null &&
          incomingStatus != _order?['status']?.toString()) {
        unawaited(_load(silent: true));
      } else {
        _handleStatus(incomingStatus);
      }
      setState(() => _tracking = data);
    });
  }

  void _showMessage(String message) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
        .showSnackBar(SnackBar(content: Text(message)));
  }

  Future<void> _refreshOrder() async {
    await _load(silent: true);
  }

  Future<void> _refreshOrderFromPull() async {
    widget.client.invalidateReadCache(_orderDetailPath);
    await _load();
  }

  Future<void> _requestCourier(String courierId, String displayName) async {
    if (_courierBusy) return;
    setState(() => _courierBusy = true);
    try {
      await widget.client.post(
        '/v1/orders/${widget.orderId}/courier-requests',
        {'courierId': courierId},
      );
      _showMessage('Request sent to $displayName. They can accept or decline.');
      await _refreshOrder();
    } catch (cause) {
      _showMessage(cause.toString());
    } finally {
      if (mounted) setState(() => _courierBusy = false);
    }
  }

  Future<void> _confirmHandoff() async {
    if (_confirmingHandoff) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Confirm delivery'),
        content: const Text(
          'Confirm only if you have received this order. This cannot be undone.',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext, false),
            child: const Text('Not yet'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext, true),
            child: const Text('I received it'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    setState(() => _confirmingHandoff = true);
    try {
      final detail = asMap(
        await widget.client.post(
          '/v1/orders/${widget.orderId}/confirm-handoff',
        ),
      );
      if (!mounted) return;
      setState(() => _order = detail);
      _showMessage('Delivery confirmed. Thank you.');
      await _refreshOrder();
    } catch (cause) {
      _showMessage(cause.toString());
    } finally {
      if (mounted) setState(() => _confirmingHandoff = false);
    }
  }

  Future<void> _cancel() async {
    final reason = await showDialog<String>(
      context: context,
      builder: (_) => const _OxCancelDialog(),
    );
    if (reason == null) return;
    setState(() => _busy = true);
    try {
      await widget.client.postQueued('/v1/orders/${widget.orderId}/cancel', {
        'reason': reason,
      });
      _showMessage('Cancellation requested.');
      await _refreshOrder();
    } catch (cause) {
      _showMessage(cause.toString());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _requestRefund() async {
    final reason = await showDialog<String>(
      context: context,
      builder: (_) => const _OxRefundDialog(),
    );
    if (reason == null) return;
    setState(() => _busy = true);
    try {
      await widget.client.post('/v1/orders/${widget.orderId}/refunds', {
        'reason': reason,
      });
      _showMessage('Refund request submitted. We will keep you updated.');
      await _refreshOrder();
    } catch (cause) {
      _showMessage(cause.toString());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _reportIssue() async {
    final order = _order;
    if (order == null) return;
    final orderNumber = order['orderNumber']?.toString();
    final created = await Navigator.of(context).push<dynamic>(
      MaterialPageRoute<void>(
        builder: (_) => SupportNewTicketScreen(
          client: widget.client,
          orderId: widget.orderId,
          orderNumber: orderNumber,
          initialCategory: 'ORDER_ISSUE',
          initialSubject: orderNumber == null ? null : 'Help with order ',
        ),
      ),
    );
    if (created is String && created.isNotEmpty && mounted) {
      _showMessage('Support ticket created. We will keep you updated.');
      await _refreshOrder();
    }
  }
  Future<void> _rateOrder() async {
    final order = _order;
    if (order == null) return;
    final capabilities = asMap(order['capabilities']);
    if (capabilities['canReview'] != true) {
      _showMessage('This order cannot be rated yet.');
      return;
    }
    setState(() => _busy = true);
    Map<String, dynamic> reviewContext;
    try {
      reviewContext = asMap(
        await widget.client.get('/v1/reviews/order/${widget.orderId}'),
      );
    } catch (cause) {
      _showMessage(cause.toString());
      if (mounted) setState(() => _busy = false);
      return;
    }
    if (mounted) setState(() => _busy = false);
    if (!mounted) return;
    final submitted = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _OxReviewSheet(
        client: widget.client,
        orderId: widget.orderId,
        reviewContext: reviewContext,
      ),
    );
    if (submitted == true) {
      _showMessage('Thanks! Your review was submitted.');
      await _refreshOrder();
    }
  }

  Future<void> _orderAgain() async {
    final order = _order;
    if (order == null) return;
    final items = asList(order['items']);
    if (items.isEmpty) {
      _showMessage('This order has no items to reorder.');
      return;
    }
    setState(() => _busy = true);
    var added = 0;
    for (final item in items) {
      final productId = item['productId']?.toString();
      final quantity = (item['quantity'] as num?)?.toInt() ?? 1;
      if (productId == null || productId.isEmpty) continue;
      final optionIds = <String>[];
      final options = item['options'];
      if (options is List) {
        for (final option in options) {
          if (option is Map) {
            final optionId = option['optionId']?.toString();
            if (optionId != null && optionId.isNotEmpty) {
              optionIds.add(optionId);
            }
          }
        }
      }
      try {
        await widget.client.post('/v1/cart/items', {
          'productId': productId,
          'quantity': quantity,
          'optionIds': optionIds,
        });
        added++;
      } catch (_) {
        break;
      }
    }
    if (mounted) setState(() => _busy = false);
    if (added > 0) {
      _showMessage(
        'Added $added item${added == 1 ? '' : 's'} to your cart. Review fresh prices and stock before checkout.',
      );
      if (mounted) {
        await Navigator.of(context).push(
          MaterialPageRoute<void>(
            builder: (_) => CartScreen(client: widget.client),
          ),
        );
      }
    }
  }

  Future<void> _openChat({
    required String title,
    required String channel,
  }) async {
    final order = _order;
    if (order == null) return;
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => OrderChatScreen(
          client: widget.client,
          orderId: widget.orderId,
          title: title,
          subtitle: order['orderNumber']?.toString(),
          channel: channel,
        ),
      ),
    );
  }

  Future<void> _openChatChooser() async {
    final isBooking = isBookingBusinessKind(
      asMap(_order?['merchant'])['businessKind']?.toString() ??
          _order?['businessKind']?.toString(),
    );
    final choice = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (sheetContext) {
        final theme = Theme.of(sheetContext);
        return SafeArea(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
                child: Row(
                  children: [
                    Icon(Icons.forum_rounded, color: theme.colorScheme.primary),
                    const SizedBox(width: 8),
                    Text(
                      'Who do you want to message?',
                      style: theme.textTheme.titleMedium?.copyWith(
                        fontWeight: FontWeight.w800,
                      ),
                    ),
                  ],
                ),
              ),
              ListTile(
                leading: const Icon(Icons.storefront_rounded),
                title: const Text('Chat with merchant'),
                subtitle: Text(
                  isBooking
                      ? 'Booking questions, stay details and property updates'
                      : 'Order questions, substitutions and store updates',
                ),
                onTap: () => Navigator.pop(sheetContext, 'merchant'),
              ),
              if (!isBooking)
                ListTile(
                  leading: const Icon(Icons.delivery_dining_rounded),
                  title: const Text('Chat with courier'),
                  subtitle: const Text('Delivery instructions and live updates'),
                  onTap: () => Navigator.pop(sheetContext, 'courier'),
                ),
              const SizedBox(height: 8),
            ],
          ),
        );
      },
    );
    if (choice == null || !mounted) return;
    await _openChat(
      title: choice == 'merchant' ? 'Message merchant' : 'Message courier',
      channel: choice,
    );
  }

  Future<void> _callCourier(String? phone) async {
    if (phone == null || phone.isEmpty) {
      _showMessage('Courier phone number is not available yet.');
      return;
    }
    final uri = Uri(scheme: 'tel', path: phone);
    if (await canLaunchUrl(uri)) {
      await launchUrl(uri);
    } else {
      _showMessage('Calling is not available on this device.');
    }
  }

  @override
  Widget build(BuildContext context) {
    final order = _order;
    return Scaffold(
      appBar: AppBar(
        title: Text(order?['orderNumber']?.toString() ?? 'Order details'),
        actions: [
          if (order != null)
            IconButton(
              tooltip: 'Message merchant or courier',
              onPressed: _openChatChooser,
              icon: const Icon(Icons.chat_bubble_outline_rounded),
            ),
        ],
      ),
      body: _loading && order == null
          ? ConnectingLoader(message: 'Loading order details…', onRetry: _load)
          : _error != null && order == null
          ? Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Column(
                  mainAxisSize: MainAxisSize.min,
                  children: [
                    ErrorBanner(message: _error!, onRetry: _load),
                  ],
                ),
              ),
            )
          : order == null
          ? const SizedBox.shrink()
          : Column(
              children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(12, 10, 12, 2),
                  child: _floatingActions(order),
                ),
                Expanded(
                  child: RefreshIndicator(
                    onRefresh: _refreshOrderFromPull,
                    child: ListView(
                      physics: const AlwaysScrollableScrollPhysics(),
                      padding: const EdgeInsets.fromLTRB(16, 10, 16, 28),
                      children: [
                        _OxHero(order: order, tracking: _tracking),
                        const SizedBox(height: 12),
                        _OxMapCard(
                          tracking: _tracking,
                          order: order,
                          client: widget.client,
                        ),
                        const SizedBox(height: 12),
                        if (order['status'] == 'READY_FOR_PICKUP' &&
                            order['fulfillmentType'] == 'delivery' &&
                            asMap(order['delivery'])['courier'] is! Map) ...[
                          _OxCourierPicker(
                            couriers: _selectableCouriers,
                            pendingRequest: _pendingCourierRequest,
                            busy: _courierBusy,
                            onChoose: _requestCourier,
                            onRefresh: _refreshOrder,
                          ),
                          const SizedBox(height: 12),
                        ],
                        if (asMap(order['delivery'])['courier'] is Map) ...[
                          _OxCourierCard(
                            delivery: asMap(order['delivery']),
                            tracking: _tracking,
                            onChat: () => _openChat(
                              title: 'Message courier',
                              channel: 'courier',
                            ),
                            onCall: () => _callCourier(
                              asMap(
                                asMap(order['delivery'])['courier'],
                              )['phoneE164']?.toString(),
                            ),
                            onViewProfile: () => Navigator.of(context).push(
                              MaterialPageRoute<void>(
                                builder: (_) => CourierProfileScreen(
                                  client: widget.client,
                                  orderId: widget.orderId,
                                  onChat: () => _openChat(
                                    title: 'Message courier',
                                    channel: 'courier',
                                  ),
                                  onCall: _callCourier,
                                ),
                              ),
                            ),
                          ),
                          const SizedBox(height: 12),
                        ],
                        _OxItemsCard(order: order),
                        const SizedBox(height: 12),
                        if (asMap(order['capabilities'])['canReview'] ==
                            true) ...[
                          _OxReviewPrompt(busy: _busy, onRate: _rateOrder),
                          const SizedBox(height: 12),
                        ],
                        _OxTimelineCard(order: order),
                        const SizedBox(height: 12),
                        if ((order['status'] == 'IN_TRANSIT' ||
                                order['status'] == 'PICKED_UP') &&
                            (order['deliveryCode']
                                    ?.toString()
                                    .trim()
                                    .isNotEmpty ??
                                false)) ...[
                          _OxHandoffCard(
                            order: order,
                            confirming: _confirmingHandoff,
                            onConfirm:
                                (order['capabilities'] is Map &&
                                    asMap(
                                          order['capabilities'],
                                        )['canConfirmHandoff'] ==
                                        true)
                                ? _confirmHandoff
                                : null,
                          ),
                          const SizedBox(height: 12),
                        ],
                        _OxDeliveryCard(order: order),
                        if (asList(order['proofOfDelivery']).isNotEmpty) ...[
                          const SizedBox(height: 12),
                          _OxProofCard(
                            proofs: asList(order['proofOfDelivery']),
                          ),
                        ],
                        if (asList(order['issues']).isNotEmpty ||
                            asList(order['refunds']).isNotEmpty) ...[
                          const SizedBox(height: 12),
                          _OxResolutionCard(order: order),
                        ],
                      ],
                    ),
                  ),
                ),
              ],
            ),
    );
  }

  Widget _floatingActions(Map<String, dynamic> order) {
    final capabilities = asMap(order['capabilities']);
    final status = order['status']?.toString();
    final actions = <(FloatingBarItem, Future<void> Function())>[
      (
        const FloatingBarItem(icon: Icons.refresh_rounded, label: 'Refresh'),
        _refreshOrder,
      ),
      (
        const FloatingBarItem(
          icon: Icons.chat_bubble_outline_rounded,
          label: 'Message',
        ),
        () async => _openChatChooser(),
      ),
      if (capabilities['canCancel'] == true)
        (
          const FloatingBarItem(icon: Icons.close_rounded, label: 'Cancel'),
          _cancel,
        ),
      if (capabilities['canRequestRefund'] == true)
        (
          const FloatingBarItem(
            icon: Icons.currency_exchange_rounded,
            label: 'Refund',
          ),
          _requestRefund,
        ),
      if (capabilities['canReportIssue'] == true)
        (
          const FloatingBarItem(
            icon: Icons.report_problem_outlined,
            label: 'Report',
          ),
          _reportIssue,
        ),
      if (capabilities['canReview'] == true)
        (
          const FloatingBarItem(icon: Icons.star_rounded, label: 'Rate'),
          _rateOrder,
        ),
      if (status != 'CANCELLED' && status != 'FAILED')
        (
          const FloatingBarItem(
            icon: Icons.replay_rounded,
            label: 'Order again',
          ),
          _orderAgain,
        ),
    ];
    return FloatingCategoryBar(
      semanticsLabel: 'Order actions',
      selectedIndex: -1,
      minItemWidth: 88,
      onSelected: (index) {
        if (_busy) return;
        unawaited(actions[index].$2());
      },
      items: actions.map((action) => action.$1).toList(),
    );
  }
}

class _OxHero extends StatelessWidget {
  const _OxHero({required this.order, required this.tracking});

  final Map<String, dynamic> order;
  final Map<String, dynamic>? tracking;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final status = order['status']?.toString();
    final color = _oxStatusColor(status);
    final eta = tracking == null ? null : tracking!['eta'];
    final etaMap = eta is Map ? asMap(eta) : null;
    final stale = etaMap?['stale'] == true;
    final merchant = asMap(order['merchant']);
    final created = _oxDate(order['createdAt']);
    final stage = _oxStageIndex(status);
    final terminal = _oxIsTerminal(status);
    final distance = etaMap != null && etaMap['distanceMeters'] is num
        ? '${((etaMap['distanceMeters'] as num) / 1000).toStringAsFixed(1)} km remaining'
        : null;
    return Card(
      child: Container(
        padding: const EdgeInsets.fromLTRB(18, 18, 18, 16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                StatusPulse(
                  color: color,
                  size: 54,
                  child: Container(
                    width: 46, height: 46,
                    decoration: BoxDecoration(color: color.withValues(alpha: 0.16), shape: BoxShape.circle),
                    child: Icon(_oxStatusIcon(status), color: color, size: 24),
                  ),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        _oxStatusText(status),
                        style: theme.textTheme.titleLarge?.copyWith(
                          fontWeight: FontWeight.w900,
                          color: color,
                          letterSpacing: -0.4,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        merchant['displayName']?.toString() ?? 'Merchant',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                        style: theme.textTheme.bodyMedium?.copyWith(
                          color: theme.colorScheme.onSurfaceVariant,
                        ),
                      ),
                      const SizedBox(height: 4),
                      Text(
                        _oxStatusDetail(
                          status,
                          fulfillmentType: order['fulfillmentType']?.toString(),
                        ),
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: theme.colorScheme.onSurfaceVariant,
                          height: 1.35,
                        ),
                      ),
                    ],
                  ),
                ),
                AnimatedSwitcher(
                  duration: AppMotion.fast,
                  child: etaMap == null
                      ? const SizedBox.shrink()
                      : Container(
                          key: ValueKey(_oxEtaLabel(etaMap)),
                          margin: const EdgeInsets.only(left: 8),
                          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
                          decoration: BoxDecoration(
                            color: theme.colorScheme.surface,
                            borderRadius: BorderRadius.circular(14),
                            border: Border.all(color: _oxEtaColor(etaMap['confidence']?.toString()).withValues(alpha: 0.35)),
                          ),
                          child: Column(children: [
                            Text(_oxEtaLabel(etaMap), style: TextStyle(fontWeight: FontWeight.w900, color: _oxEtaColor(etaMap['confidence']?.toString()))),
                            Text(stale ? 'Stale' : 'Live ETA', style: theme.textTheme.labelSmall?.copyWith(color: theme.colorScheme.onSurfaceVariant)),
                          ]),
                        ),
                ),
              ],
            ),
            if (!terminal && stage >= 0) ...[
              const SizedBox(height: 18),
              _OxStageStepper(stage: stage, color: color),
            ],
            if (terminal) ...[
              const SizedBox(height: 14),
              ClipRRect(
                borderRadius: BorderRadius.circular(99),
                child: LinearProgressIndicator(
                  value: status == 'DELIVERED' ? 1 : 0,
                  minHeight: 6,
                  backgroundColor: color.withValues(alpha: 0.14),
                  valueColor: AlwaysStoppedAnimation<Color>(color),
                ),
              ),
            ],
            const SizedBox(height: 14),
            Row(
              children: [
                Icon(
                  Icons.schedule_rounded,
                  size: 14,
                  color: theme.colorScheme.onSurfaceVariant,
                ),
                const SizedBox(width: 5),
                Expanded(
                  child: Text(
                    created == null
                        ? ''
                        : 'Placed ${shortDate(created.toIso8601String())}',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
                ),
                if (distance != null)
                  Text(
                    distance,
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
              ],
            ),
            if (stale) ...[
              const SizedBox(height: 8),
              Text(
                'Courier signal was last received ${_oxRelative(_oxDate(etaMap?['lastLocationUpdatedAt']))}. ETA may be wider than usual.',
                style: theme.textTheme.bodySmall?.copyWith(
                  color: const Color(0xFFB26A00),
                  height: 1.35,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _OxReviewPrompt extends StatelessWidget {
  const _OxReviewPrompt({required this.busy, required this.onRate});

  final bool busy;
  final VoidCallback onRate;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: theme.colorScheme.surface,
        borderRadius: BorderRadius.circular(18),
        border: Border.all(color: theme.colorScheme.outlineVariant),
      ),
      child: Row(
        children: [
          Container(
            width: 44,
            height: 44,
            decoration: BoxDecoration(
              color: const Color(0xFFFFF3E0),
              borderRadius: BorderRadius.circular(14),
            ),
            child: const Icon(Icons.star_rounded, color: Color(0xFFD98324)),
          ),
          const SizedBox(width: 12),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'How was your order?',
                  style: theme.textTheme.titleSmall?.copyWith(
                    fontWeight: FontWeight.w900,
                  ),
                ),
                const SizedBox(height: 2),
                Text(
                  'Rate the merchant and courier to help others.',
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: theme.colorScheme.onSurfaceVariant,
                    height: 1.35,
                  ),
                ),
              ],
            ),
          ),
          const SizedBox(width: 8),
          FilledButton(
            onPressed: busy ? null : onRate,
            child: const Text('Rate'),
          ),
        ],
      ),
    );
  }
}

class _OxStageStepper extends StatelessWidget {
  const _OxStageStepper({required this.stage, required this.color});

  final int stage;
  final Color color;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final inactive = theme.colorScheme.outlineVariant;
    return Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        for (var index = 0; index < _oxStages.length; index++) ...[
          if (index > 0)
            Expanded(
              child: Padding(
                padding: const EdgeInsets.only(top: 10),
                child: AnimatedContainer(
                  duration: const Duration(milliseconds: 240),
                  height: 3,
                  margin: const EdgeInsets.symmetric(horizontal: 4),
                  decoration: BoxDecoration(
                    color: index <= stage
                        ? color
                        : inactive.withValues(alpha: 0.6),
                    borderRadius: BorderRadius.circular(99),
                  ),
                ),
              ),
            ),
          Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              AnimatedContainer(
                duration: const Duration(milliseconds: 240),
                width: 22,
                height: 22,
                decoration: BoxDecoration(
                  color: index <= stage ? color : theme.colorScheme.surface,
                  shape: BoxShape.circle,
                  border: Border.all(
                    color: index <= stage ? color : inactive,
                    width: 2,
                  ),
                ),
                child: index < stage
                    ? const Icon(
                        Icons.check_rounded,
                        size: 13,
                        color: Colors.white,
                      )
                    : index == stage
                    ? const Icon(Icons.circle, size: 8, color: Colors.white)
                    : null,
              ),
              const SizedBox(height: 6),
              Text(
                _oxStages[index],
                style: theme.textTheme.labelSmall?.copyWith(
                  color: index <= stage
                      ? theme.colorScheme.onSurface
                      : theme.colorScheme.onSurfaceVariant,
                  fontWeight: index == stage
                      ? FontWeight.w800
                      : FontWeight.w600,
                ),
              ),
            ],
          ),
        ],
      ],
    );
  }
}

class _OxMapCard extends StatelessWidget {
  const _OxMapCard({
    required this.tracking,
    required this.order,
    required this.client,
  });

  final Map<String, dynamic>? tracking;
  final Map<String, dynamic> order;
  final ApiClient client;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final destination = tracking == null ? null : tracking!['destination'];
    final pickup = tracking == null ? null : tracking!['pickup'];
    final courier = tracking == null ? null : asMap(tracking!['courier']);
    final location = courier == null ? null : courier['location'];
    final eta = tracking == null ? null : asMap(tracking!['eta']);
    final distanceMeters = eta?['distanceMeters'];
    final distanceLabel = distanceMeters is num
        ? '${(distanceMeters / 1000).toStringAsFixed(1)} km remaining'
        : null;
    final hasAnyPoint = destination is Map || pickup is Map || location is Map;
    final l10n = AppLocalizations.of(context);
    void openFullScreenMap() {
      unawaited(
        Navigator.of(context).push<void>(
          MaterialPageRoute<void>(
            builder: (_) => AddressMapPickerScreen.orderTracking(
              client: client,
              orderId: order['id']?.toString(),
              initialTracking: tracking,
              orderStatusLabel: _oxStatusText(order['status']?.toString()),
              orderSummary: distanceLabel,
              title: l10n.mapOrderTrackingTitle,
            ),
          ),
        ),
      );
    }
    return Card(
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 8, 6),
            child: Row(
              children: [
                const Icon(Icons.map_outlined, size: 20),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'Live tracking',
                    style: theme.textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                ),
                _OxStatusPill(
                  status: order['status']?.toString(),
                  compact: true,
                ),
                Semantics(
                  button: true,
                  label: l10n.mapExpandSemantics,
                  child: SizedBox(
                    width: 48,
                    height: 48,
                    child: IconButton(
                      tooltip: l10n.mapExpandSemantics,
                      onPressed: openFullScreenMap,
                      icon: const Icon(Icons.open_in_full_rounded, size: 19),
                    ),
                  ),
                ),
              ],
            ),
          ),
          SizedBox(
            height: 220,
            child: Stack(
              fit: StackFit.expand,
              children: [
                _OxLiveMap(
                  tracking: tracking,
                  client: client,
                  hasAnyPoint: hasAnyPoint,
                ),
                Positioned(
                  right: 10,
                  bottom: 10,
                  child: Material(
                    color: theme.colorScheme.surface.withValues(alpha: 0.94),
                    borderRadius: BorderRadius.circular(999),
                    elevation: 3,
                    child: InkWell(
                      borderRadius: BorderRadius.circular(999),
                      onTap: openFullScreenMap,
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(minHeight: 48, minWidth: 48),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 12),
                          child: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              const Icon(Icons.fullscreen_rounded, size: 18),
                              const SizedBox(width: 4),
                              Text(
                                l10n.mapExpandSemantics,
                                style: theme.textTheme.labelSmall?.copyWith(
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 10, 16, 14),
            child: Wrap(
              spacing: 14,
              runSpacing: 8,
              crossAxisAlignment: WrapCrossAlignment.center,
              children: [
                _OxLegendDot(color: const Color(0xFF0B6E99), text: 'Courier'),
                _OxLegendDot(color: const Color(0xFF2E7D5B), text: 'You'),
                if (pickup is Map)
                  _OxLegendDot(color: const Color(0xFFE8613D), text: 'Store'),
                if (distanceLabel != null)
                  Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Icon(Icons.near_me_outlined, size: 14,
                          color: theme.colorScheme.onSurfaceVariant),
                      const SizedBox(width: 4),
                      Text(distanceLabel,
                          style: theme.textTheme.labelSmall?.copyWith(
                              fontWeight: FontWeight.w700)),
                    ],
                  ),
                Text(
                  'OpenStreetMap · MapLibre',
                  style: theme.textTheme.labelSmall?.copyWith(
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _OxLegendDot extends StatelessWidget {
  const _OxLegendDot({required this.color, required this.text});

  final Color color;
  final String text;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Container(
          width: 8,
          height: 8,
          decoration: BoxDecoration(color: color, shape: BoxShape.circle),
        ),
        const SizedBox(width: 5),
        Text(text, style: Theme.of(context).textTheme.labelSmall),
      ],
    );
  }
}

class _OxLiveMap extends StatefulWidget {
  const _OxLiveMap({
    required this.tracking,
    required this.client,
    required this.hasAnyPoint,
  });

  final Map<String, dynamic>? tracking;
  final ApiClient client;
  final bool hasAnyPoint;

  @override
  State<_OxLiveMap> createState() => _OxLiveMapState();
}

class _OxLiveMapState extends State<_OxLiveMap> {
  MapLibreMapController? _map;
  String? _styleJson;
  bool _styleReady = false;
  bool _styleFailed = false;
  bool _fitted = false;
  bool _syncing = false;
  bool _syncQueued = false;
  int _lastSignature = 0;
  Brightness? _lastBrightness;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final brightness = Theme.of(context).brightness;
    if (_lastBrightness != brightness) {
      _lastBrightness = brightness;
      unawaited(_loadStyle(brightness));
    }
  }

  Future<void> _loadStyle(Brightness brightness, {bool forceRefresh = false}) async {
    final pref = MapLayerPreference.fromStorage(widget.client.storage.mapLayerMode);
    final styleId = MapStyleCache.effectiveStyleId(pref, brightness);
    try {
      final loaded = await MapStyleCache.loadStyleJson(
        client: widget.client,
        storage: widget.client.storage,
        styleId: styleId,
        forceRefresh: forceRefresh,
      );
      if (!mounted) return;
      final swap = _map != null && _styleReady && _styleJson != null;
      setState(() {
        _styleJson = loaded.styleJson;
        _styleFailed = false;
        _styleReady = false;
      });
      if (swap) {
        try {
          await _map!.setStyle(loaded.styleJson);
        } catch (_) {}
      }
    } catch (_) {
      if (!mounted) return;
      setState(() => _styleFailed = true);
    }
  }

  LatLng? _point(dynamic value) {
    if (value is! Map) return null;
    final data = asMap(value);
    final latitude = data['latitude'];
    final longitude = data['longitude'];
    if (latitude is num && longitude is num) {
      return LatLng(latitude.toDouble(), longitude.toDouble());
    }
    return null;
  }

  List<LatLng> _routePoints() {
    final tracking = widget.tracking;
    if (tracking == null) return const [];
    final route = <LatLng>[];
    final rawRoute = tracking['route'];
    if (rawRoute is List) {
      for (final item in rawRoute) {
        final point = _point(item);
        if (point != null) route.add(point);
      }
    }
    return route;
  }

  List<LatLng> _allPoints() {
    final points = <LatLng>[];
    final tracking = widget.tracking;
    if (tracking == null) return points;
    points.addAll(_routePoints());
    final location = _point(asMap(tracking['courier'])['location']);
    if (location != null) points.add(location);
    final pickup = _point(tracking['pickup']);
    if (pickup != null) points.add(pickup);
    final destination = _point(tracking['destination']);
    if (destination != null) points.add(destination);
    return points;
  }

  int _signature(List<LatLng> points) {
    if (points.isEmpty) return 0;
    final last = points.last;
    return Object.hash(
      points.length,
      (last.latitude * 100000).round(),
      (last.longitude * 100000).round(),
    );
  }

  @override
  void didUpdateWidget(covariant _OxLiveMap oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (identical(oldWidget.tracking, widget.tracking)) return;
    final points = _allPoints();
    final signature = _signature(points);
    if (signature == _lastSignature && !widget.hasAnyPoint) return;
    _lastSignature = signature;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _sync();
    });
  }

  Future<void> _sync() async {
    final map = _map;
    if (!_styleReady || map == null) return;
    if (_syncing) {
      _syncQueued = true;
      return;
    }
    _syncing = true;
    try {
      await map.clearCircles();
      await map.clearLines();
      final tracking = widget.tracking;
      if (tracking == null) return;
      final route = _routePoints();
      if (route.length > 1) {
        final reduce = mounted ? reduceMotionOf(context) : true;
        if (reduce || route.length < 10) {
          await map.addLine(LineOptions(geometry: route, lineColor: '#0B6E99', lineWidth: 4, lineOpacity: 0.55, lineJoin: 'round'));
        } else {
          final step = (route.length / 16).ceil().clamp(2, route.length);
          for (var i = step; i < route.length; i += step) {
            if (!mounted || _map != map) return;
            await map.clearLines();
            await map.addLine(LineOptions(geometry: route.sublist(0, i), lineColor: '#0B6E99', lineWidth: 4, lineOpacity: 0.60, lineJoin: 'round'));
            await Future<void>.delayed(const Duration(milliseconds: 24));
          }
          if (!mounted || _map != map) return;
          await map.clearLines();
          await map.addLine(LineOptions(geometry: route, lineColor: '#0B6E99', lineWidth: 4, lineOpacity: 0.55, lineJoin: 'round'));
        }
      }
      final pickup = _point(tracking['pickup']);
      if (pickup != null) {
        await map.addCircle(
          CircleOptions(
            geometry: pickup,
            circleRadius: 8,
            circleColor: '#E8613D',
            circleStrokeColor: '#FFFFFF',
            circleStrokeWidth: 2.5,
          ),
        );
      }
      final destination = _point(tracking['destination']);
      if (destination != null) {
        await map.addCircle(
          CircleOptions(
            geometry: destination,
            circleRadius: 8,
            circleColor: '#2E7D5B',
            circleStrokeColor: '#FFFFFF',
            circleStrokeWidth: 2.5,
          ),
        );
      }
      final courier = _point(asMap(tracking['courier'])['location']);
      if (courier != null) {
        await map.addCircle(
          CircleOptions(
            geometry: courier,
            circleRadius: 10,
            circleColor: '#0B6E99',
            circleStrokeColor: '#FFFFFF',
            circleStrokeWidth: 3,
          ),
        );
      }
      final points = _allPoints();
      if (!_fitted && points.isNotEmpty) {
        _fitted = true;
        await _fit(map, points);
      } else if (courier != null && points.isNotEmpty) {
        try {
          await map.animateCamera(CameraUpdate.newLatLng(courier), duration: const Duration(milliseconds: 700));
        } catch (_) {}
      }
    } catch (_) {
      // Keep the last usable map state when an annotation update fails.
    } finally {
      _syncing = false;
      if (_syncQueued && mounted) {
        _syncQueued = false;
        await _sync();
      }
    }
  }

  Future<void> _fit(MapLibreMapController map, List<LatLng> points) async {
    if (points.length == 1) {
      await map.animateCamera(
        CameraUpdate.newLatLngZoom(points.first, 15),
        duration: const Duration(milliseconds: 450),
      );
      return;
    }
    var south = points.first.latitude;
    var north = points.first.latitude;
    var west = points.first.longitude;
    var east = points.first.longitude;
    for (final point in points.skip(1)) {
      south = point.latitude < south ? point.latitude : south;
      north = point.latitude > north ? point.latitude : north;
      west = point.longitude < west ? point.longitude : west;
      east = point.longitude > east ? point.longitude : east;
    }
    await map.animateCamera(
      CameraUpdate.newLatLngBounds(
        LatLngBounds(
          southwest: LatLng(south, west),
          northeast: LatLng(north, east),
        ),
        left: 42,
        right: 42,
        top: 42,
        bottom: 42,
      ),
      duration: const Duration(milliseconds: 450),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final l10n = AppLocalizations.of(context);
    final styleJson = _styleJson;
    if (_styleFailed) {
      return ColoredBox(
        color: theme.colorScheme.surfaceContainerHighest,
        child: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.map_outlined, color: theme.colorScheme.error),
              const SizedBox(height: 6),
              Text(l10n.mapStyleLoadFailed, textAlign: TextAlign.center, style: theme.textTheme.bodySmall),
              const SizedBox(height: 6),
              TextButton.icon(
                style: TextButton.styleFrom(minimumSize: const Size(48, 48)),
                onPressed: () => unawaited(_loadStyle(theme.brightness, forceRefresh: true)),
                icon: const Icon(Icons.refresh_rounded, size: 18),
                label: Text(l10n.mapRetry),
              ),
            ],
          ),
        ),
      );
    }
    if (styleJson == null) {
      return ColoredBox(
        color: theme.brightness == Brightness.dark
            ? const Color(0xFF121815)
            : const Color(0xFFEEF0E8),
        child: const Center(child: CircularProgressIndicator(strokeWidth: 2)),
      );
    }
    final fallbackCenter = widget.client.storage.lastMapCamera != null
        ? LatLng(
            widget.client.storage.lastMapCamera!.latitude,
            widget.client.storage.lastMapCamera!.longitude,
          )
        : defaultAddisAbabaCenter;
    return Stack(
      children: [
        MapLibreMap(
          styleString: styleJson,
          initialCameraPosition: CameraPosition(
            target: fallbackCenter,
            zoom: 12,
          ),
          compassEnabled: false,
          onMapCreated: (controller) => _map = controller,
          onStyleLoadedCallback: () {
            _styleReady = true;
            _sync();
          },
        ),
        if (!widget.hasAnyPoint)
          Positioned.fill(
            child: IgnorePointer(
              child: ColoredBox(
                color: theme.colorScheme.surface.withValues(alpha: 0.74),
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Icon(
                      Icons.location_searching_rounded,
                      size: 38,
                      color: theme.colorScheme.primary,
                    ),
                    const SizedBox(height: 8),
                    const Text(
                      'Waiting for courier location',
                      style: TextStyle(fontWeight: FontWeight.w700),
                    ),
                    const SizedBox(height: 4),
                    Text(
                      'The map will update automatically once the courier starts moving.',
                      textAlign: TextAlign.center,
                      style: theme.textTheme.bodySmall,
                    ),
                  ],
                ),
              ),
            ),
          ),
      ],
    );
  }
}

class _OxCourierPicker extends StatelessWidget {
  const _OxCourierPicker({
    required this.couriers,
    required this.pendingRequest,
    required this.busy,
    required this.onChoose,
    required this.onRefresh,
  });

  final List<Map<String, dynamic>> couriers;
  final Map<String, dynamic>? pendingRequest;
  final bool busy;
  final void Function(String courierId, String displayName) onChoose;
  final Future<void> Function() onRefresh;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final pendingName = pendingRequest?['displayName']?.toString();
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(
                  Icons.person_search_rounded,
                  color: theme.colorScheme.primary,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'Choose your courier',
                    style: theme.textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                ),
                IconButton(
                  tooltip: 'Refresh couriers',
                  onPressed: busy ? null : () => onRefresh(),
                  icon: const Icon(Icons.refresh_rounded),
                ),
              ],
            ),
            const SizedBox(height: 2),
            Text(
              'Your order is ready. Pick a nearby courier and they can accept or decline.',
              style: theme.textTheme.bodySmall?.copyWith(
                color: theme.colorScheme.onSurfaceVariant,
              ),
            ),
            const SizedBox(height: 12),
            if (pendingRequest != null)
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: theme.colorScheme.primaryContainer.withValues(
                    alpha: 0.45,
                  ),
                  borderRadius: BorderRadius.circular(14),
                ),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      children: [
                        const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        ),
                        const SizedBox(width: 10),
                        Expanded(
                          child: Text(
                            pendingName == null || pendingName.isEmpty
                                ? 'Waiting for a courier to respond'
                                : 'Waiting for $pendingName to accept',
                            style: theme.textTheme.titleSmall?.copyWith(
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                        ),
                      ],
                    ),
                    const SizedBox(height: 8),
                    Text(
                      'We will update this page automatically once they respond.',
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                  ],
                ),
              )
            else if (couriers.isEmpty)
              Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    'No couriers are available right now.',
                    style: theme.textTheme.bodyMedium?.copyWith(
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    'We keep checking nearby couriers. Pull to refresh for the latest list.',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
                  const SizedBox(height: 10),
                  OutlinedButton.icon(
                    onPressed: busy ? null : () => onRefresh(),
                    icon: const Icon(Icons.refresh_rounded),
                    label: const Text('Check again'),
                  ),
                ],
              )
            else
              Column(
                children: [
                  for (var index = 0; index < couriers.length; index++) ...[
                    if (index > 0) const Divider(height: 20),
                    _OxCourierPickerRow(
                      courier: couriers[index],
                      busy: busy,
                      onChoose: onChoose,
                    ),
                  ],
                ],
              ),
          ],
        ),
      ),
    );
  }
}

class _OxCourierPickerRow extends StatelessWidget {
  const _OxCourierPickerRow({
    required this.courier,
    required this.busy,
    required this.onChoose,
  });

  final Map<String, dynamic> courier;
  final bool busy;
  final void Function(String courierId, String displayName) onChoose;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final name = courier['displayName']?.toString().trim();
    final displayName = name == null || name.isEmpty ? 'Courier' : name;
    final initial = displayName[0].toUpperCase();
    final distance = courier['distanceToPickupMeters'];
    final eta = courier['estimatedPickupMinutes'];
    final rating = courier['rating'];
    final vehicle = courier['vehicleType']?.toString();
    final meta = <String>[
      if (vehicle != null && vehicle.isNotEmpty) label(vehicle),
      if (distance is num) '${(distance / 1000).toStringAsFixed(1)} km away',
      if (eta is num) '~${eta.round()} min',
    ];
    return Row(
      children: [
        CircleAvatar(
          radius: 22,
          backgroundColor: theme.colorScheme.primaryContainer,
          child: Text(
            initial,
            style: theme.textTheme.titleMedium?.copyWith(
              fontWeight: FontWeight.w800,
              color: theme.colorScheme.onPrimaryContainer,
            ),
          ),
        ),
        const SizedBox(width: 12),
        Expanded(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Flexible(
                    child: Text(
                      displayName,
                      overflow: TextOverflow.ellipsis,
                      style: theme.textTheme.titleSmall?.copyWith(
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                  if (rating is num) ...[
                    const SizedBox(width: 6),
                    const Icon(
                      Icons.star_rounded,
                      size: 15,
                      color: Color(0xFFB26A00),
                    ),
                    Text(
                      rating.toStringAsFixed(1),
                      style: theme.textTheme.labelMedium?.copyWith(
                        color: const Color(0xFFB26A00),
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ],
                ],
              ),
              if (meta.isNotEmpty) ...[
                const SizedBox(height: 2),
                Text(
                  meta.join(' · '),
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                ),
              ],
            ],
          ),
        ),
        const SizedBox(width: 8),
        FilledButton.tonal(
          onPressed: busy
              ? null
              : () => onChoose(courier['courierId'].toString(), displayName),
          child: const Text('Ask'),
        ),
      ],
    );
  }
}

class _OxCourierCard extends StatelessWidget {
  const _OxCourierCard({
    required this.delivery,
    required this.tracking,
    required this.onChat,
    required this.onCall,
    required this.onViewProfile,
  });

  final Map<String, dynamic> delivery;
  final Map<String, dynamic>? tracking;
  final VoidCallback onChat;
  final VoidCallback onCall;
  final VoidCallback onViewProfile;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final courier = asMap(delivery['courier']);
    final live = tracking == null ? null : asMap(tracking!['courier']);
    final eta = live == null ? null : live['etaMinutes'];
    final rating = courier['rating'];
    final stale = tracking == null
        ? false
        : asMap(asMap(tracking!['eta']))['stale'] == true;
    final name = courier['displayName']?.toString() ?? 'Courier assigned';
    final trimmed = name.trim();
    final initial = trimmed.isEmpty ? 'C' : trimmed[0].toUpperCase();
    final avatarUrl = (live?['avatarUrl'] ?? courier['avatarUrl'])?.toString();
    final lastSeen = live?['location'] is Map
        ? asMap(live!['location'])['lastSeenAt']
        : null;
    final online = live != null && !stale;
    return Card(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 14),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Stack(
                  clipBehavior: Clip.none,
                  children: [
                    CircleAvatar(
                      radius: 26,
                      backgroundColor: theme.colorScheme.primaryContainer,
                      child: (() {
                        final resolved = resolveMediaUrl(avatarUrl);
                        final fallback = Text(
                          initial,
                          style: theme.textTheme.titleLarge?.copyWith(
                            fontWeight: FontWeight.w800,
                            color: theme.colorScheme.onPrimaryContainer,
                          ),
                        );
                        if (resolved == null) return fallback;
                        return ClipOval(
                          child: SizedBox(
                            width: 52,
                            height: 52,
                            child: AppNetworkImage(
                              url: resolved,
                              cacheWidth: 160,
                              fallback: fallback,
                            ),
                          ),
                        );
                      })(),
                    ),
                    Positioned(
                      right: 1,
                      bottom: 1,
                      child: Container(
                        width: 14,
                        height: 14,
                        decoration: BoxDecoration(
                          color: online
                              ? const Color(0xFF2E7D5B)
                              : theme.colorScheme.outline,
                          shape: BoxShape.circle,
                          border: Border.all(
                            color: theme.colorScheme.surface,
                            width: 2,
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        name,
                        style: theme.textTheme.titleMedium?.copyWith(
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        stale
                            ? 'Last seen ${_oxRelative(_oxDate(lastSeen))}'
                            : online
                            ? 'Online · sharing live location'
                            : 'Courier accepted · waiting for pickup updates',
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: stale
                              ? const Color(0xFFB26A00)
                              : theme.colorScheme.onSurfaceVariant,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            Wrap(
              spacing: 6,
              runSpacing: 6,
              children: [
                if (courier['vehicleType'] != null)
                  _MetaPill(
                    label: label(courier['vehicleType']?.toString()),
                    icon: Icons.two_wheeler_rounded,
                  ),
                if (rating is num)
                  _MetaPill(
                    label: rating.toStringAsFixed(1),
                    icon: Icons.star_rounded,
                    foreground: const Color(0xFFB26A00),
                    background: const Color(0xFFFFF3D6),
                  ),
                if (eta is num)
                  _MetaPill(
                    label: 'ETA ~${eta.round()} min',
                    icon: Icons.schedule_rounded,
                    foreground: const Color(0xFF0B6E99),
                    background: const Color(0xFFE3F2F8),
                  ),
              ],
            ),
            const SizedBox(height: 14),
            Row(
              children: [
                Expanded(
                  child: FilledButton.icon(
                    onPressed: onChat,
                    icon: const Icon(Icons.chat_bubble_rounded, size: 18),
                    label: const Text('Chat'),
                  ),
                ),
                const SizedBox(width: 10),
                Expanded(
                  child: OutlinedButton.icon(
                    onPressed: onCall,
                    icon: const Icon(Icons.call_rounded, size: 18),
                    label: const Text('Call'),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 4),
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(
                onPressed: onViewProfile,
                icon: const Icon(Icons.badge_outlined, size: 17),
                label: const Text('View courier profile'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _OxTimelineCard extends StatelessWidget {
  const _OxTimelineCard({required this.order});

  final Map<String, dynamic> order;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final timeline = asList(order['timeline']).reversed.toList();
    final status = order['status']?.toString();
    if (timeline.isEmpty) {
      return const SizedBox.shrink();
    }
    return Card(
      child: Theme(
        data: theme.copyWith(dividerColor: Colors.transparent),
        child: ExpansionTile(
          initiallyExpanded: false,
          leading: Icon(Icons.route_rounded, color: _oxStatusColor(status)),
          title: Text('Delivery timeline',
              style: theme.textTheme.titleMedium
                  ?.copyWith(fontWeight: FontWeight.w800)),
          subtitle: Text(
            '${timeline.length} updates · latest ${_oxRelative(_oxDate(timeline.first['createdAt']))}',
            style: theme.textTheme.bodySmall
                ?.copyWith(color: theme.colorScheme.onSurfaceVariant),
          ),
          childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 14),
          children: [
            for (var index = 0; index < timeline.length; index++)
              _OxTimelineRow(
                event: timeline[index],
                first: index == 0,
                last: index == timeline.length - 1,
                color: index == 0
                    ? _oxStatusColor(status)
                    : theme.colorScheme.outlineVariant,
                current: index == 0,
              ),
          ],
        ),
      ),
    );
  }
}

class _OxTimelineRow extends StatelessWidget {
  const _OxTimelineRow({
    required this.event,
    required this.first,
    required this.last,
    required this.color,
    required this.current,
  });

  final Map<String, dynamic> event;
  final bool first;
  final bool last;
  final Color color;
  final bool current;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final time = _oxDate(event['createdAt']);
    final note = asMap(event['metadata'])['note'];
    return IntrinsicHeight(
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          SizedBox(
            width: 24,
            child: Column(
              children: [
                Container(
                  width: current ? 14 : 10,
                  height: current ? 14 : 10,
                  margin: EdgeInsets.only(top: current ? 3 : 5),
                  decoration: BoxDecoration(
                    color: current ? color : theme.colorScheme.surface,
                    shape: BoxShape.circle,
                    border: Border.all(color: color, width: 2),
                  ),
                ),
                if (!last)
                  Expanded(
                    child: Container(
                      width: 2,
                      margin: const EdgeInsets.symmetric(vertical: 3),
                      color: theme.colorScheme.outlineVariant.withValues(
                        alpha: 0.65,
                      ),
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Padding(
              padding: EdgeInsets.only(bottom: last ? 0 : 16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    _oxStatusText(event['toStatus']?.toString()),
                    style: TextStyle(
                      fontWeight: current ? FontWeight.w800 : FontWeight.w600,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    time == null
                        ? ''
                        : '${formatClockTime(time)} · ${shortDate(time.toIso8601String())}',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
                  if (note != null && note.toString().trim().isNotEmpty)
                    Padding(
                      padding: const EdgeInsets.only(top: 3),
                      child: Text(
                        note.toString(),
                        style: theme.textTheme.bodySmall,
                      ),
                    ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _OxItemsCard extends StatelessWidget {
  const _OxItemsCard({required this.order});

  final Map<String, dynamic> order;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final items = asList(order['items']);
    final totals = asMap(order['totals']);
    final currency =
        totals['currency']?.toString() ?? order['currency']?.toString();
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(Icons.shopping_bag_outlined, size: 20),
                const SizedBox(width: 8),
                Text(
                  'Order summary',
                  style: theme.textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 12),
            for (final item in items)
              Padding(
                padding: const EdgeInsets.only(bottom: 8),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Container(
                      width: 26,
                      height: 26,
                      alignment: Alignment.center,
                      decoration: BoxDecoration(
                        color: theme.colorScheme.surfaceContainerHighest,
                        borderRadius: BorderRadius.circular(7),
                      ),
                      child: Text(
                        '${item['quantity']}',
                        style: const TextStyle(
                          fontWeight: FontWeight.w800,
                          fontSize: 12,
                        ),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        item['displayName']?.toString() ?? 'Item',
                        style: const TextStyle(fontWeight: FontWeight.w600),
                      ),
                    ),
                    Text(money(item['lineTotalMinor'] as num?, currency)),
                  ],
                ),
              ),
            const Divider(height: 20),
            _OxMoneyRow(
              label: 'Subtotal',
              value: money(totals['itemsSubtotalMinor'] as num?, currency),
            ),
            if ((totals['discountMinor'] as num?) != null &&
                (totals['discountMinor'] as num) > 0)
              _OxMoneyRow(
                label: 'Discount',
                value: '-${money(totals['discountMinor'] as num?, currency)}',
              ),
            _OxMoneyRow(
              label: 'Delivery',
              value: money(totals['deliveryFeeMinor'] as num?, currency),
            ),
            _OxMoneyRow(
              label: 'Service fee',
              value: money(totals['serviceFeeMinor'] as num?, currency),
            ),
            if ((totals['taxMinor'] as num?) != null &&
                (totals['taxMinor'] as num) > 0)
              _OxMoneyRow(
                label: 'Tax',
                value: money(totals['taxMinor'] as num?, currency),
              ),
            if ((totals['tipMinor'] as num?) != null &&
                (totals['tipMinor'] as num) > 0)
              _OxMoneyRow(
                label: 'Tip',
                value: money(totals['tipMinor'] as num?, currency),
              ),
            const Divider(height: 20),
            Row(
              children: [
                const Expanded(
                  child: Text(
                    'Total',
                    style: TextStyle(fontWeight: FontWeight.w900, fontSize: 16),
                  ),
                ),
                Text(
                  money(totals['totalMinor'] as num?, currency),
                  style: const TextStyle(
                    fontWeight: FontWeight.w900,
                    fontSize: 16,
                  ),
                ),
              ],
            ),
            if (order['paymentMethod'] != null ||
                order['paymentStatus'] != null) ...[
              const SizedBox(height: 8),
              Text(
                '${label(order['paymentMethod']?.toString())} · ${label(order['paymentStatus']?.toString())}',
                style: theme.textTheme.bodySmall?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _OxMoneyRow extends StatelessWidget {
  const _OxMoneyRow({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.only(bottom: 5),
      child: Row(
        children: [
          Expanded(child: Text(label)),
          Text(value),
        ],
      ),
    );
  }
}

class _OxHandoffCard extends StatelessWidget {
  const _OxHandoffCard({
    required this.order,
    required this.confirming,
    this.onConfirm,
  });

  final Map<String, dynamic> order;
  final bool confirming;
  final Future<void> Function()? onConfirm;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final code = order['deliveryCode']?.toString().trim() ?? '';
    final status = order['status']?.toString();
    final arriving = status == 'IN_TRANSIT';
    return Card(
      color: theme.colorScheme.primaryContainer.withValues(alpha: 0.45),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(
                  arriving
                      ? Icons.doorbell_rounded
                      : Icons.inventory_2_outlined,
                  color: theme.colorScheme.primary,
                ),
                const SizedBox(width: 8),
                Expanded(
                  child: Text(
                    arriving ? 'Your courier is arriving' : 'Order picked up',
                    style: theme.textTheme.titleMedium?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            Text(
              arriving
                  ? 'When the courier arrives, show this code to confirm you received the order.'
                  : 'Your courier has the order. Keep this code ready for handoff.',
              style: theme.textTheme.bodySmall?.copyWith(
                color: theme.colorScheme.onSurfaceVariant,
                height: 1.4,
              ),
            ),
            const SizedBox(height: 14),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
              decoration: BoxDecoration(
                color: theme.colorScheme.surface,
                borderRadius: BorderRadius.circular(14),
                border: Border.all(
                  color: theme.colorScheme.primary.withValues(alpha: 0.25),
                ),
              ),
              child: Column(
                children: [
                  Text(
                    'DELIVERY CODE',
                    style: theme.textTheme.labelSmall?.copyWith(
                      letterSpacing: 1.2,
                      color: theme.colorScheme.onSurfaceVariant,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    code,
                    style: theme.textTheme.headlineMedium?.copyWith(
                      fontWeight: FontWeight.w900,
                      letterSpacing: 6,
                      color: theme.colorScheme.primary,
                    ),
                  ),
                ],
              ),
            ),
            if (onConfirm != null) ...[
              const SizedBox(height: 14),
              SizedBox(
                width: double.infinity,
                child: FilledButton.icon(
                  onPressed: confirming ? null : () => onConfirm!(),
                  icon: confirming
                      ? const SizedBox(
                          width: 18,
                          height: 18,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Icon(Icons.check_circle_outline_rounded),
                  label: Text(
                    confirming ? 'Confirming…' : 'I received this order',
                  ),
                ),
              ),
              const SizedBox(height: 6),
              Text(
                'You can also share the code with your courier for PIN confirmation.',
                style: theme.textTheme.bodySmall?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _OxDeliveryCard extends StatelessWidget {
  const _OxDeliveryCard({required this.order});

  final Map<String, dynamic> order;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final isPickup = order['fulfillmentType'] == 'pickup';
    final isBooking = order['fulfillmentType'] == 'booking' || order['orderType'] == 'booking';
    final pickup = asMap(order['pickupLocation']);
    final address = asMap(order['deliveryAddress']);
    final lines =
        (isPickup
                ? [pickup['name'], pickup['addressLine']]
                : [
                    address['label'],
                    address['recipientName'],
                    address['addressLine'],
                    address['phoneE164'],
                  ])
            .where(
              (value) => value != null && value.toString().trim().isNotEmpty,
            )
            .map((value) => value.toString())
            .toList();
    final instructions = order['deliveryInstructions']?.toString();
    final code = order['deliveryCode']?.toString();
    final scheduled = _oxDate(order['scheduledFor']);
    final cancellation = order['cancellationReason']?.toString();
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(Icons.location_on_outlined, size: 20),
                const SizedBox(width: 8),
                Text(
                  isPickup ? 'Pickup details' : (isBooking ? 'Booking details' : 'Delivery details'),
                  style: theme.textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            if (lines.isNotEmpty)
              Text(lines.join('\n'), style: const TextStyle(height: 1.45)),
            if (instructions != null && instructions.trim().isNotEmpty) ...[
              const SizedBox(height: 8),
              Text(
                'Instructions: $instructions',
                style: theme.textTheme.bodySmall,
              ),
            ],
            if (scheduled != null) ...[
              const SizedBox(height: 8),
              Text(
                'Scheduled for ${formatSchedule(scheduled)}',
                style: theme.textTheme.bodySmall,
              ),
            ],
            if (code != null && code.trim().isNotEmpty) ...[
              const SizedBox(height: 10),
              Container(
                padding: const EdgeInsets.symmetric(
                  horizontal: 12,
                  vertical: 10,
                ),
                decoration: BoxDecoration(
                  color: theme.colorScheme.primaryContainer.withValues(
                    alpha: 0.5,
                  ),
                  borderRadius: BorderRadius.circular(10),
                ),
                child: Row(
                  children: [
                    const Icon(Icons.pin_outlined, size: 18),
                    const SizedBox(width: 8),
                    Text(
                      isPickup ? 'Pickup code: ' : (isBooking ? 'Booking reference: ' : 'Delivery code: '),
                      style: theme.textTheme.bodySmall,
                    ),
                    Text(
                      code,
                      style: const TextStyle(
                        fontWeight: FontWeight.w900,
                        letterSpacing: 2,
                      ),
                    ),
                  ],
                ),
              ),
            ],
            if (cancellation != null && cancellation.trim().isNotEmpty) ...[
              const SizedBox(height: 10),
              Text(
                'Cancellation reason: $cancellation',
                style: theme.textTheme.bodySmall?.copyWith(
                  color: theme.colorScheme.error,
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _OxProofCard extends StatelessWidget {
  const _OxProofCard({required this.proofs});

  final List<Map<String, dynamic>> proofs;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(Icons.verified_outlined, size: 20),
                const SizedBox(width: 8),
                Text(
                  'Proof of delivery',
                  style: theme.textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ],
            ),
            const SizedBox(height: 10),
            for (final proof in proofs)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Icon(
                      proof['type']?.toString().contains('photo') == true
                          ? Icons.photo_camera_outlined
                          : Icons.check_circle_outline,
                      size: 20,
                      color: const Color(0xFF2E7D5B),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            label(proof['type']?.toString()),
                            style: const TextStyle(fontWeight: FontWeight.w700),
                          ),
                          if (proof['recipientName'] != null)
                            Text(
                              'Received by ${proof['recipientName']}',
                              style: theme.textTheme.bodySmall,
                            ),
                          if (proof['notes'] != null)
                            Text(
                              proof['notes'].toString(),
                              style: theme.textTheme.bodySmall,
                            ),
                          Text(
                            _oxRelative(_oxDate(proof['createdAt'])),
                            style: theme.textTheme.labelSmall,
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}

class _OxResolutionCard extends StatelessWidget {
  const _OxResolutionCard({required this.order});

  final Map<String, dynamic> order;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final issues = asList(order['issues']);
    final refunds = asList(order['refunds']);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                const Icon(Icons.support_agent_rounded, size: 20),
                const SizedBox(width: 8),
                Text(
                  'Support & refunds',
                  style: theme.textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w800,
                  ),
                ),
              ],
            ),
            if (refunds.isNotEmpty) ...[
              const SizedBox(height: 12),
              Text('Refund requests', style: theme.textTheme.labelLarge),
              const SizedBox(height: 6),
              for (final refund in refunds)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Row(
                    children: [
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              money(
                                refund['amountMinor'] as num?,
                                order['currency']?.toString(),
                              ),
                              style: const TextStyle(
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                            Text(
                              refund['reason']?.toString() ?? '',
                              style: theme.textTheme.bodySmall,
                            ),
                          ],
                        ),
                      ),
                      _OxStatusPill(
                        status: refund['status']?.toString(),
                        compact: true,
                      ),
                    ],
                  ),
                ),
            ],
            if (issues.isNotEmpty) ...[
              const SizedBox(height: 8),
              Text('Reported issues', style: theme.textTheme.labelLarge),
              const SizedBox(height: 6),
              for (final issue in issues)
                Padding(
                  padding: const EdgeInsets.only(bottom: 10),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        children: [
                          Expanded(
                            child: Text(
                              _oxIssueCategories[issue['category']
                                      ?.toString()] ??
                                  label(issue['category']?.toString()),
                              style: const TextStyle(
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                          ),
                          _OxStatusPill(
                            status: issue['status']?.toString(),
                            compact: true,
                          ),
                        ],
                      ),
                      if (issue['description'] != null)
                        Text(
                          issue['description'].toString(),
                          style: theme.textTheme.bodySmall,
                        ),
                      if (issue['resolution'] != null)
                        Text(
                          'Resolution: ${issue['resolution']}',
                          style: theme.textTheme.bodySmall?.copyWith(
                            color: const Color(0xFF2E7D5B),
                          ),
                        ),
                    ],
                  ),
                ),
            ],
          ],
        ),
      ),
    );
  }
}

class _OxRefundDialog extends StatefulWidget {
  const _OxRefundDialog();

  @override
  State<_OxRefundDialog> createState() => _OxRefundDialogState();
}

class _OxRefundDialogState extends State<_OxRefundDialog> {
  final TextEditingController _reason = TextEditingController();
  String? _error;

  @override
  void dispose() {
    _reason.dispose();
    super.dispose();
  }

  void _submit() {
    final value = _reason.text.trim();
    if (value.length < 3) {
      setState(() => _error = 'Please tell us why you need a refund.');
      return;
    }
    Navigator.of(context).pop(value);
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Request a refund'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text(
            'Tell us what went wrong. Our team reviews refund requests and keeps you updated in the app.',
          ),
          const SizedBox(height: 12),
          TextField(
            controller: _reason,
            autofocus: true,
            maxLines: 4,
            maxLength: 500,
            decoration: InputDecoration(
              labelText: 'Reason',
              hintText: 'e.g. Items were missing from my delivery',
              errorText: _error,
              border: const OutlineInputBorder(),
            ),
            onChanged: (_) {
              if (_error != null) setState(() => _error = null);
            },
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton(onPressed: _submit, child: const Text('Submit request')),
      ],
    );
  }
}

class _OxIssueDialog extends StatefulWidget {
  const _OxIssueDialog();

  @override
  State<_OxIssueDialog> createState() => _OxIssueDialogState();
}

class _OxIssueDialogState extends State<_OxIssueDialog> {
  final TextEditingController _description = TextEditingController();
  String _category = 'missing_item';
  String _priority = 'NORMAL';
  String? _error;

  @override
  void dispose() {
    _description.dispose();
    super.dispose();
  }

  void _submit() {
    final value = _description.text.trim();
    if (value.length < 3) {
      setState(
        () => _error = 'Please describe the issue (at least 3 characters).',
      );
      return;
    }
    Navigator.of(
      context,
    ).pop({'category': _category, 'description': value, 'priority': _priority});
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Report an issue'),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Wrap(
              spacing: 8,
              runSpacing: 6,
              children: [
                for (final entry in _oxIssueCategories.entries)
                  ChoiceChip(
                    label: Text(entry.value),
                    selected: _category == entry.key,
                    onSelected: (_) => setState(() => _category = entry.key),
                  ),
              ],
            ),
            const SizedBox(height: 12),
            TextField(
              controller: _description,
              maxLines: 4,
              maxLength: 2000,
              decoration: InputDecoration(
                labelText: 'What happened?',
                errorText: _error,
                border: const OutlineInputBorder(),
              ),
              onChanged: (_) {
                if (_error != null) setState(() => _error = null);
              },
            ),
            const SizedBox(height: 6),
            DropdownButtonFormField<String>(
              initialValue: _priority,
              decoration: const InputDecoration(
                labelText: 'Priority',
                border: OutlineInputBorder(),
              ),
              items: const [
                DropdownMenuItem(value: 'LOW', child: Text('Low')),
                DropdownMenuItem(value: 'NORMAL', child: Text('Normal')),
                DropdownMenuItem(value: 'HIGH', child: Text('High')),
                DropdownMenuItem(value: 'URGENT', child: Text('Urgent')),
              ],
              onChanged: (value) =>
                  setState(() => _priority = value ?? 'NORMAL'),
            ),
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Cancel'),
        ),
        FilledButton(onPressed: _submit, child: const Text('Submit report')),
      ],
    );
  }
}

class _OxStarRating extends StatelessWidget {
  const _OxStarRating({required this.value, this.onChanged, this.size = 34});

  final int value;
  final ValueChanged<int>? onChanged;
  final double size;

  @override
  Widget build(BuildContext context) {
    final interactive = onChanged != null;
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        for (var index = 1; index <= 5; index++) ...[
          if (index > 1) const SizedBox(width: 4),
          InkWell(
            borderRadius: BorderRadius.circular(20),
            onTap: interactive ? () => onChanged!(index) : null,
            child: Padding(
              padding: const EdgeInsets.all(2),
              child: Icon(
                value >= index ? Icons.star_rounded : Icons.star_border_rounded,
                size: size,
                color: const Color(0xFFE8613D),
              ),
            ),
          ),
        ],
      ],
    );
  }
}

class _OxReviewAvatar extends StatelessWidget {
  const _OxReviewAvatar({
    required this.name,
    required this.avatarUrl,
    this.radius = 22,
  });

  final String? name;
  final String? avatarUrl;
  final double radius;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final label = (name ?? '').trim();
    final initial = label.isEmpty ? '?' : label[0].toUpperCase();
    final resolved = resolveMediaUrl(avatarUrl);
    final fallback = Text(
      initial,
      style: TextStyle(
        fontWeight: FontWeight.w800,
        color: theme.colorScheme.onPrimaryContainer,
        fontSize: radius * 0.8,
      ),
    );
    return CircleAvatar(
      radius: radius,
      backgroundColor: theme.colorScheme.primaryContainer,
      child: resolved == null
          ? fallback
          : ClipOval(
              child: SizedBox(
                width: radius * 2,
                height: radius * 2,
                child: AppNetworkImage(
                  url: resolved,
                  cacheWidth: (radius * 4).round(),
                  fallback: fallback,
                ),
              ),
            ),
    );
  }
}

class _OxReviewSheet extends StatefulWidget {
  const _OxReviewSheet({
    required this.client,
    required this.orderId,
    required this.reviewContext,
  });

  final ApiClient client;
  final String orderId;
  final Map<String, dynamic> reviewContext;

  @override
  State<_OxReviewSheet> createState() => _OxReviewSheetState();
}

class _OxReviewSheetState extends State<_OxReviewSheet> {
  final Map<String, int> _ratings = {};
  final Map<String, TextEditingController> _comments = {};
  bool _submitting = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    for (final target in asList(widget.reviewContext['targets'])) {
      final map = asMap(target);
      final type = map['subjectType']?.toString();
      if (type == null) continue;
      _ratings[type] = 0;
      _comments[type] = TextEditingController();
    }
  }

  @override
  void dispose() {
    for (final controller in _comments.values) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> _submit() async {
    final targets = asList(widget.reviewContext['targets'])
        .map(asMap)
        .where((target) => target['canReview'] == true)
        .toList();
    final selected = targets.where((target) {
      final type = target['subjectType']?.toString();
      return type != null && (_ratings[type] ?? 0) > 0;
    }).toList();
    if (selected.isEmpty) {
      setState(() => _error = 'Select a star rating before submitting.');
      return;
    }
    setState(() {
      _submitting = true;
      _error = null;
    });
    try {
      for (final target in selected) {
        final type = target['subjectType']!.toString();
        final comment = _comments[type]?.text.trim();
        await widget.client.post('/v1/reviews', {
          'orderId': widget.orderId,
          'subjectType': type,
          'rating': _ratings[type],
          'comment': (comment == null || comment.isEmpty) ? null : comment,
        });
      }
      if (mounted) Navigator.of(context).pop(true);
    } catch (cause) {
      if (mounted) {
        setState(() {
          _submitting = false;
          _error = cause.toString();
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final targets = asList(widget.reviewContext['targets']).map(asMap).toList();
    final pending = targets
        .where((target) => target['canReview'] == true)
        .toList();
    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: SafeArea(
        top: false,
        child: ConstrainedBox(
          constraints: BoxConstraints(
            maxHeight: MediaQuery.sizeOf(context).height * 0.86,
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 0, 20, 6),
                child: Row(
                  children: [
                    Icon(
                      Icons.rate_review_rounded,
                      color: theme.colorScheme.primary,
                    ),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text(
                        'Rate this order',
                        style: theme.textTheme.titleLarge?.copyWith(
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: Text(
                    pending.isEmpty
                        ? 'You have reviewed everyone on this order.'
                        : 'Share your experience with the people involved.',
                    style: theme.textTheme.bodySmall?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
                ),
              ),
              Flexible(
                child: ListView(
                  shrinkWrap: true,
                  padding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
                  children: [
                    for (final target in targets) _targetCard(target),
                    if (_error != null) ...[
                      const SizedBox(height: 8),
                      Text(
                        _error!,
                        style: TextStyle(
                          color: theme.colorScheme.error,
                          fontSize: 13,
                        ),
                      ),
                    ],
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
                child: Row(
                  children: [
                    Expanded(
                      child: OutlinedButton(
                        onPressed: _submitting
                            ? null
                            : () => Navigator.of(context).pop(),
                        child: const Text('Close'),
                      ),
                    ),
                    if (pending.isNotEmpty) ...[
                      const SizedBox(width: 12),
                      Expanded(
                        child: FilledButton(
                          onPressed: _submitting ? null : _submit,
                          child: _submitting
                              ? const SizedBox(
                                  width: 18,
                                  height: 18,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                  ),
                                )
                              : const Text('Submit'),
                        ),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  Widget _targetCard(Map<String, dynamic> target) {
    final theme = Theme.of(context);
    final type = target['subjectType']?.toString() ?? '';
    final canReview = target['canReview'] == true;
    final hasReview = target['reviewId'] != null;
    final existingRating = (target['rating'] as num?)?.toInt();
    final existingComment = target['comment']?.toString();
    final average = (target['ratingAverage'] as num?)?.toDouble() ?? 0;
    final count = (target['ratingCount'] as num?)?.toInt() ?? 0;
    return Card(
      margin: const EdgeInsets.only(bottom: 12),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(14, 14, 14, 12),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                _OxReviewAvatar(
                  name: target['name']?.toString(),
                  avatarUrl: target['avatarUrl']?.toString(),
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        target['name']?.toString() ?? label(type),
                        style: const TextStyle(
                          fontWeight: FontWeight.w800,
                          fontSize: 15,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Row(
                        children: [
                          Text(
                            label(type),
                            style: theme.textTheme.labelSmall?.copyWith(
                              color: theme.colorScheme.onSurfaceVariant,
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          if (count > 0) ...[
                            const SizedBox(width: 8),
                            const Icon(
                              Icons.star_rounded,
                              size: 14,
                              color: Color(0xFFE8613D),
                            ),
                            const SizedBox(width: 2),
                            Text(
                              '${average.toStringAsFixed(1)} ($count)',
                              style: theme.textTheme.labelSmall?.copyWith(
                                color: theme.colorScheme.onSurfaceVariant,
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
            const SizedBox(height: 10),
            if (canReview) ...[
              _OxStarRating(
                value: _ratings[type] ?? 0,
                onChanged: (value) => setState(() => _ratings[type] = value),
              ),
              const SizedBox(height: 8),
              TextField(
                controller: _comments[type],
                maxLines: 3,
                maxLength: 1000,
                textCapitalization: TextCapitalization.sentences,
                decoration: const InputDecoration(
                  labelText: 'Comment (optional)',
                  hintText: 'Tell others about your experience',
                  border: OutlineInputBorder(),
                  isDense: true,
                ),
              ),
            ] else if (hasReview) ...[
              Row(
                children: [
                  _OxStarRating(value: existingRating ?? 0, size: 22),
                  const SizedBox(width: 8),
                  Text(
                    'Reviewed',
                    style: theme.textTheme.labelMedium?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                      fontWeight: FontWeight.w700,
                    ),
                  ),
                ],
              ),
              if (existingComment != null &&
                  existingComment.trim().isNotEmpty) ...[
                const SizedBox(height: 6),
                Text(
                  '"${existingComment.trim()}"',
                  style: theme.textTheme.bodySmall?.copyWith(
                    fontStyle: FontStyle.italic,
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                ),
              ],
            ],
          ],
        ),
      ),
    );
  }
}

class _OxCancelDialog extends StatefulWidget {
  const _OxCancelDialog();

  @override
  State<_OxCancelDialog> createState() => _OxCancelDialogState();
}

class _OxCancelDialogState extends State<_OxCancelDialog> {
  static const _reasons = [
    'I changed my mind',
    'Ordered by mistake',
    'Delivery is taking too long',
    'I need to change the address',
    'Other reason',
  ];
  String _reason = _reasons.first;

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Cancel this order?'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          const Text(
            'Cancellation may not be possible once the courier has picked up your order.',
          ),
          const SizedBox(height: 12),
          Wrap(
            spacing: 8,
            runSpacing: 6,
            children: [
              for (final reason in _reasons)
                ChoiceChip(
                  label: Text(reason),
                  selected: _reason == reason,
                  onSelected: (_) => setState(() => _reason = reason),
                ),
            ],
          ),
        ],
      ),
      actions: [
        TextButton(
          onPressed: () => Navigator.of(context).pop(),
          child: const Text('Keep order'),
        ),
        FilledButton(
          style: FilledButton.styleFrom(
            backgroundColor: Theme.of(context).colorScheme.error,
          ),
          onPressed: () => Navigator.of(context).pop(_reason),
          child: const Text('Cancel order'),
        ),
      ],
    );
  }
}

class OrderChatScreen extends StatefulWidget {
  const OrderChatScreen({
    super.key,
    required this.client,
    required this.orderId,
    required this.title,
    this.subtitle,
    this.channel = 'merchant',
  });

  final ApiClient client;
  final String orderId;
  final String title;
  final String? subtitle;
  final String channel;

  @override
  State<OrderChatScreen> createState() => _OrderChatScreenState();
}

class _OrderChatScreenState extends State<OrderChatScreen> {
  final TextEditingController _input = TextEditingController();
  final ScrollController _scroll = ScrollController();
  final List<Map<String, dynamic>> _messages = [];
  final Map<String, Map<String, dynamic>> _members = {};
  Map<String, dynamic>? _context;
  String? _conversationId;
  String? _error;
  bool _loading = true;
  bool _sending = false;
  bool _uploading = false;
  double _uploadProgress = 0;
  bool _recording = false;
  Duration _recordDuration = Duration.zero;
  Timer? _recordTimer;
  final AudioRecorder _recorder = AudioRecorder();
  final AudioPlayer _audioPlayer = AudioPlayer();
  String? _playingUrl;
  bool _audioPlaying = false;
  Duration _audioPosition = Duration.zero;
  Duration _audioDuration = Duration.zero;
  StreamSubscription<Duration>? _posSub;
  StreamSubscription<Duration>? _durSub;
  StreamSubscription<PlayerState>? _stateSub;
  StreamSubscription<RealtimeEvent>? _realtime;

  String? get _currentUserId =>
      asMap(widget.client.session?.user)['id']?.toString();

  @override
  void initState() {
    super.initState();
    _posSub = _audioPlayer.onPositionChanged.listen((p) { if (mounted) setState(() => _audioPosition = p); });
    _durSub = _audioPlayer.onDurationChanged.listen((d) { if (mounted) setState(() => _audioDuration = d); });
    _stateSub = _audioPlayer.onPlayerStateChanged.listen((s) { if (mounted) setState(() => _audioPlaying = s == PlayerState.playing); });
    _realtime = widget.client.realtime.events.listen((event) {
      if (event.type == RealtimeEventType.reconnected &&
          _conversationId != null) {
        unawaited(_loadMessages(silent: true));
        return;
      }
      if (event.type == RealtimeEventType.messageNew &&
          event.data['conversationId']?.toString() == _conversationId) {
        final rawMessage = event.data['message'];
        if (rawMessage is Map) {
          final incoming = Map<String, dynamic>.from(rawMessage);
          final known = incoming['id'] != null &&
              _messages.any((message) =>
                  message['id']?.toString() == incoming['id']?.toString());
          final next = mergeChatMessages(_messages, [incoming]);
          setState(() {
            _messages
              ..clear()
              ..addAll(next);
            _error = null;
          });
          if (!known) _scrollToLatest();
          if (incoming['senderUserId']?.toString() != _currentUserId &&
              _conversationId != null) {
            unawaited(
              widget.client
                  .post('/v1/conversations/$_conversationId/delivered').catchError((_) => null));
            unawaited(
              widget.client
                  .post('/v1/conversations/$_conversationId/read')
                  .catchError((_) => null),
            );
          }
        } else {
          unawaited(_loadMessages(silent: true));
        }
      }
      if ((event.type == RealtimeEventType.messageRead || event.type == RealtimeEventType.messageDelivered) &&
          event.data['conversationId']?.toString() == _conversationId) {
        final isRead = event.type == RealtimeEventType.messageRead;
        final actor = event.data['userId']?.toString();
        final atRaw = event.data[isRead ? 'readAt' : 'deliveredAt']?.toString();
        final at = DateTime.tryParse(atRaw ?? '');
        if (mounted) {
          setState(() {
            for (var i = 0; i < _messages.length; i++) {
              final msg = _messages[i];
              if (msg['senderUserId']?.toString() != _currentUserId) continue;
              if (actor != null && actor == msg['senderUserId']?.toString()) continue;
              final created = DateTime.tryParse(msg['createdAt']?.toString() ?? '');
              if (at != null && created != null && created.isAfter(at)) continue;
              final current = msg['status']?.toString();
              if (isRead) {
                if (current != 'read') _messages[i] = {...msg, 'status': 'read'};
              } else {
                if (current != 'read' && current != 'delivered') _messages[i] = {...msg, 'status': 'delivered'};
              }
            }
          });
        }
      }
    });
    _open();
  }

  @override
  void dispose() {
    _recordTimer?.cancel();
    _realtime?.cancel();
    _posSub?.cancel();
    _durSub?.cancel();
    _stateSub?.cancel();
    _audioPlayer.dispose();
    _recorder.dispose();
    _input.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _open() async {
    try {
      final conversation = asMap(
        await widget.client.post(
          '/v1/conversations/orders/${widget.orderId}?channel=${widget.channel}',
        ),
      );
      final id = conversation['id']?.toString();
      if (id == null) throw ApiException('Conversation is not available yet.');
      for (final member in asList(conversation['members'])) {
        final userId = member['userId']?.toString();
        if (userId != null) _members[userId] = member;
      }
      final context = conversation['context'];
      _context = context is Map ? asMap(context) : null;
      _conversationId = id;
      await _loadMessages();
    } catch (cause) {
      if (mounted) setState(() => _error = _friendlyChatError(cause));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _loadMessages({bool silent = false}) async {
    final id = _conversationId;
    if (id == null) return;
    try {
      final result = asMap(
        await widget.client.get('/v1/conversations/$id/messages?limit=50'),
      );
      final items = asList(result['items']);
      if (!mounted) return;
      final changed =
          items.length != _messages.length ||
          (items.isNotEmpty &&
              _messages.isNotEmpty &&
              items.last['id'] != _messages.last['id']);
      final merged = mergeChatMessages(_messages, items.map(asMap));
      setState(() {
        _messages
          ..clear()
          ..addAll(merged);
        _error = null;
      });
      if (changed) _scrollToLatest();
      if (!silent) { unawaited(widget.client.post('/v1/conversations/$id/delivered').catchError((_) => null)); unawaited(widget.client.post('/v1/conversations/$id/read').catchError((_) => null)); }
    } catch (cause) {
      if (mounted && !silent) setState(() => _error = _friendlyChatError(cause));
    }
  }

  void _scrollToLatest() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_scroll.hasClients) return;
      _scroll.animateTo(
        0,
        duration: const Duration(milliseconds: 220),
        curve: Curves.easeOut,
      );
    });
  }

  Future<void> _send({List<Map<String, dynamic>> attachments = const []}) async {
    final id = _conversationId;
    final body = _input.text.trim();
    if (id == null || _sending) return;
    if (body.isEmpty && attachments.isEmpty) return;
    setState(() => _sending = true);
    final tempId = 'local-${DateTime.now().microsecondsSinceEpoch}';
    final optimistic = <String, dynamic>{
      'id': tempId,'senderUserId': _currentUserId,'body': body.isEmpty && attachments.isNotEmpty ? 'Attachment' : body,
      'attachments': attachments,'createdAt': DateTime.now().toIso8601String(),'status': 'sending',
    };
    if (body.isNotEmpty) _input.clear();
    setState(() { _messages.add(optimistic); _error = null; });
    _scrollToLatest();
    try {
      final sent = asMap(await widget.client.post('/v1/conversations/$id/messages', {'body': body, 'attachments': attachments}));
      final sentId = sent['id']?.toString();
      if (!mounted) return;
      final next = mergeChatMessages(_messages.where((m) => m['id'] != tempId), [
        {'id': sentId ?? tempId, 'senderUserId': _currentUserId, 'body': body.isEmpty && attachments.isNotEmpty ? (sent['body']?.toString() ?? 'Attachment') : body,
         'attachments': asList(sent['attachments']).isNotEmpty ? asList(sent['attachments']) : attachments,
         'createdAt': sent['createdAt']?.toString() ?? DateTime.now().toIso8601String(), 'status': sent['status']?.toString() ?? 'sent'},
      ]);
      setState(() { _messages..clear()..addAll(next); _error = null; });
      _scrollToLatest();
    } catch (cause) {
      if (mounted) setState(() { _messages.removeWhere((m) => m['id'] == tempId); _error = _friendlyChatError(cause); if (body.isNotEmpty && _input.text.trim().isEmpty) _input.text = body; });
    } finally {
      if (mounted) setState(() => _sending = false);
    }
  }

  String _friendlyChatError(Object error) {
    if (error is ApiException) {
      final msg = error.message.trim(); final lower = msg.toLowerCase();
      if (error.statusCode == 401) return 'Your session expired. Please sign in again.';
      if (error.statusCode == 403) return msg.isEmpty ? 'You do not have access to this chat.' : msg;
      if (error.statusCode == 404) return msg.isEmpty ? 'Conversation not found.' : msg;
      if (lower.contains('timed out')) return 'Connection timed out. Please try again.';
      if (lower.contains('socket') || lower.contains('network') || lower.contains('connection')) return 'Network problem. Check your connection and try again.';
      if (msg.isNotEmpty) return msg;
      return 'Could not send message (${error.statusCode}).';
    }
    return error.toString().replaceFirst('Exception: ', '');
  }

  String _guessContentType(String name, {required String fallback}) {
    final lower = name.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.mp4')) return 'video/mp4';
    if (lower.endsWith('.m4a')) return 'audio/mp4';
    if (lower.endsWith('.mp3')) return 'audio/mpeg';
    if (lower.endsWith('.wav')) return 'audio/wav';
    if (lower.endsWith('.pdf')) return 'application/pdf';
    return fallback;
  }

  Future<void> _pickAndSendImage() async {
    if (_uploading || _sending || _recording) return;
    final picked = await ImagePicker().pickImage(source: ImageSource.gallery, imageQuality: 85);
    if (picked == null) return;
    await _uploadAndSend(fileName: picked.name, bytes: await picked.readAsBytes(), contentType: _guessContentType(picked.name, fallback: 'image/jpeg'));
  }

  Future<void> _pickAndSendFile() async {
    if (_uploading || _sending || _recording) return;
    final file = await FilePicker.pickFile();
    if (file == null) return;
    late final List<int> bytes;
    try {
      bytes = await file.readAsBytes();
    } catch (_) {
      if (mounted) setState(() => _error = 'Could not read the selected file. Please choose another file.');
      return;
    }
    await _uploadAndSend(fileName: file.name, bytes: bytes, contentType: _guessContentType(file.name, fallback: 'application/octet-stream'));
  }

  Future<void> _uploadAndSend({required String fileName, required List<int> bytes, required String contentType}) async {
    setState(() { _uploading = true; _uploadProgress = 0; _error = null; });
    try {
      final completed = await widget.client.uploadChatAttachment(fileName: fileName, bytes: bytes, contentType: contentType, onProgress: (s, t) { if (mounted && t > 0) setState(() => _uploadProgress = s / t); });
      final storageKey = completed['uploadId']?.toString();
      if (storageKey == null || storageKey.isEmpty) throw ApiException('Upload failed. Please try again.', 0);
      await _send(attachments: [{'storageKey': storageKey, 'contentType': contentType, 'sizeBytes': bytes.length, 'fileName': fileName}]);
    } catch (cause) {
      if (!mounted) return;
      final msg = _friendlyChatError(cause);
      setState(() => _error = msg);
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg), action: SnackBarAction(label: 'Retry', onPressed: () => unawaited(_uploadAndSend(fileName: fileName, bytes: bytes, contentType: contentType)))));
    } finally {
      if (mounted) setState(() { _uploading = false; _uploadProgress = 0; });
    }
  }

  Future<void> _toggleRecord() async { if (_recording) { await _stopAndSendVoice(); } else { await _startRecord(); } }
  Future<void> _startRecord() async {
    if (_uploading || _sending) return;
    try {
      final ok = await _recorder.hasPermission();
      if (!ok) { if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Microphone permission is required to record voice.'))); return; }
      final dir = Directory.systemTemp;
      final path = '${dir.path}/voice_${DateTime.now().millisecondsSinceEpoch}.m4a';
      await _recorder.start(const RecordConfig(encoder: AudioEncoder.aacLc, bitRate: 128000, sampleRate: 44100), path: path);
      _recordTimer?.cancel();
      setState(() { _recording = true; _recordDuration = Duration.zero; });
      _recordTimer = Timer.periodic(const Duration(seconds: 1), (_) { if (mounted) setState(() => _recordDuration += const Duration(seconds: 1)); });
    } catch (cause) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Could not start recording: $cause')));
    }
  }
  Future<void> _cancelRecord() async {
    _recordTimer?.cancel();
    try { final p = await _recorder.stop(); if (p != null) { final f = File(p); if (await f.exists()) await f.delete(); } } catch (_) {}
    if (mounted) setState(() { _recording = false; _recordDuration = Duration.zero; });
  }
  Future<void> _stopAndSendVoice() async {
    _recordTimer?.cancel();
    final path = await _recorder.stop();
    if (mounted) setState(() => _recording = false);
    if (path == null) return;
    final file = File(path); if (!await file.exists()) return;
    final bytes = await file.readAsBytes();
    await _uploadAndSend(fileName: 'voice_${DateTime.now().millisecondsSinceEpoch}.m4a', bytes: bytes, contentType: 'audio/mp4');
    try { await file.delete(); } catch (_) {}
    if (mounted) setState(() => _recordDuration = Duration.zero);
  }
  String _fmtDuration(Duration d) { final m = d.inMinutes.remainder(60).toString().padLeft(2, '0'); final s = d.inSeconds.remainder(60).toString().padLeft(2, '0'); return '$m:$s'; }
  final Map<String, Uint8List> _audioBytesCache = {};
  Future<void> _openAttachment(String url, String fileName) async {
    try {
      final uri = Uri.parse(url);
      final path = uri.hasScheme ? (uri.path + (uri.hasQuery ? '?${uri.query}' : '')) : url;
      final normalized = path.startsWith('/api/') ? path.substring(4) : (path.startsWith('/') ? path : '/$path');
      final bytes = await widget.client.getBytes(normalized);
      final dir = await getTemporaryDirectory();
      final safeName = fileName.replaceAll(RegExp(r'[\\/:*?"<>|]'), '_');
      final file = File('${dir.path}/${safeName.isEmpty ? 'attachment' : safeName}');
      await file.writeAsBytes(bytes, flush: true);
      final opened = await launchUrl(Uri.file(file.path), mode: LaunchMode.externalApplication);
      if (!opened && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Saved ${file.uri.pathSegments.last}. Open it from your files.')));
      }
    } catch (cause) {
      if (!mounted) return;
      final msg = _friendlyChatError(cause);
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg), action: SnackBarAction(label: 'Retry', onPressed: () => unawaited(_openAttachment(url, fileName)))));
    }
  }

  Future<void> _toggleAudio(String url) async {
    if (_playingUrl == url && _audioPlaying) { await _audioPlayer.pause(); return; }
    if (_playingUrl == url) { await _audioPlayer.resume(); return; }
    try {
      await _audioPlayer.stop();
      setState(() { _playingUrl = url; _audioPosition = Duration.zero; _audioDuration = Duration.zero; _error = null; });
      var bytes = _audioBytesCache[url];
      if (bytes == null) {
        final uri = Uri.parse(url);
        final path = uri.hasScheme ? (uri.path + (uri.hasQuery ? '?${uri.query}' : '')) : url;
        final normalized = path.startsWith('/api/') ? path.substring(4) : (path.startsWith('/') ? path : '/$path');
        bytes = await widget.client.getBytes(normalized);
        _audioBytesCache[url] = bytes;
      }
      await _audioPlayer.play(BytesSource(bytes));
    } catch (cause) {
      if (!mounted) return;
      final msg = _friendlyChatError(cause);
      setState(() => _error = msg);
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
    }
  }

  void _sendQuick(String message) {
    if (_sending) return;
    _input.text = message;
    _input.selection = TextSelection.collapsed(offset: message.length);
    unawaited(_send());
  }

  String _senderName(Map<String, dynamic> message) {
    final userId = message['senderUserId']?.toString();
    final member = _members[userId];
    final name = member?['displayName']?.toString();
    if (name != null && name.trim().isNotEmpty) return name;
    if (userId != null && userId == _currentUserId) return 'You';
    final role = member?['role']?.toString();
    if (role != null && role != 'participant') return label(role);
    return 'Participant';
  }

  String? _senderRole(Map<String, dynamic> message) {
    final userId = message['senderUserId']?.toString();
    if (userId == _currentUserId) return null;
    final role = _members[userId]?['role']?.toString();
    return role == null ? null : label(role);
  }

  String? _senderAvatarUrl(Map<String, dynamic> message) {
    final userId = message['senderUserId']?.toString();
    final url = _members[userId]?['avatarUrl']?.toString();
    return (url == null || url.trim().isEmpty) ? null : url;
  }

  Widget _profileHeader() {
    final data = _context;
    if (data == null) return const SizedBox.shrink();
    final theme = Theme.of(context);
    final orderNumber = data['orderNumber']?.toString();
    final status = data['status']?.toString();
    final entries = <(String, Map<String, dynamic>)>[];
    final merchant = asMap(data['merchant']);
    if (merchant['id'] != null) entries.add(('merchant', merchant));
    final customer = asMap(data['customer']);
    if (customer['id'] != null) entries.add(('customer', customer));
    final courier = asMap(data['courier']);
    if (courier['id'] != null) entries.add(('courier', courier));
    if (entries.isEmpty && orderNumber == null) return const SizedBox.shrink();
    return Container(
      width: double.infinity,
      margin: const EdgeInsets.fromLTRB(12, 10, 12, 2),
      padding: const EdgeInsets.fromLTRB(12, 10, 12, 12),
      decoration: BoxDecoration(
        color: theme.colorScheme.surfaceContainerHighest.withValues(alpha: 0.5),
        borderRadius: BorderRadius.circular(16),
        border: Border.all(
          color: theme.colorScheme.outlineVariant.withValues(alpha: 0.5),
        ),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Icon(
                Icons.receipt_long_rounded,
                size: 16,
                color: theme.colorScheme.primary,
              ),
              const SizedBox(width: 6),
              Expanded(
                child: Text(
                  [
                    if (orderNumber != null && orderNumber.trim().isNotEmpty)
                      orderNumber,
                    if (status != null && status.trim().isNotEmpty)
                      _oxStatusText(status),
                  ].join(' · '),
                  style: theme.textTheme.labelMedium?.copyWith(
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ),
            ],
          ),
          if (entries.isNotEmpty) ...[
            const SizedBox(height: 10),
            SingleChildScrollView(
              scrollDirection: Axis.horizontal,
              child: Row(
                children: [
                  for (final entry in entries) ...[
                    _profileChip(entry.$1, entry.$2),
                    const SizedBox(width: 8),
                  ],
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }

  Widget _profileChip(String role, Map<String, dynamic> profile) {
    final theme = Theme.of(context);
    final name = profile['name']?.toString();
    final average = (profile['ratingAverage'] as num?)?.toDouble() ?? 0;
    final count = (profile['ratingCount'] as num?)?.toInt() ?? 0;
    return Container(
      padding: const EdgeInsets.fromLTRB(8, 6, 12, 6),
      decoration: BoxDecoration(
        color: theme.colorScheme.surface,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(
          color: theme.colorScheme.outlineVariant.withValues(alpha: 0.6),
        ),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          _OxReviewAvatar(
            name: name,
            avatarUrl: profile['avatarUrl']?.toString(),
            radius: 16,
          ),
          const SizedBox(width: 8),
          Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                (name == null || name.trim().isEmpty) ? label(role) : name,
                style: const TextStyle(
                  fontWeight: FontWeight.w700,
                  fontSize: 12,
                ),
              ),
              Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    label(role),
                    style: theme.textTheme.labelSmall?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
                  if (count > 0) ...[
                    const SizedBox(width: 6),
                    const Icon(
                      Icons.star_rounded,
                      size: 12,
                      color: Color(0xFFE8613D),
                    ),
                    const SizedBox(width: 1),
                    Text(
                      average.toStringAsFixed(1),
                      style: theme.textTheme.labelSmall?.copyWith(
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                  ],
                ],
              ),
            ],
          ),
        ],
      ),
    );
  }

  String get _chatSubtitle {
    final parts = <String>[];
    final order = widget.subtitle?.trim();
    if (order != null && order.isNotEmpty) parts.add(order);
    final participants = <String>[];
    for (final member in _members.values) {
      if (member['userId']?.toString() == _currentUserId) continue;
      final role = member['role']?.toString();
      if (role == null || role == 'participant') continue;
      final text = label(role);
      if (!participants.contains(text)) participants.add(text);
    }
    if (participants.isNotEmpty) parts.add(participants.join(' & '));
    return parts.isEmpty ? 'Order conversation' : parts.join(' · ');
  }

  Widget _attachmentWidget(Map<String, dynamic> attachment, bool mine, ThemeData theme) {
    final key = attachment['storageKey']?.toString() ?? '';
    final name = (attachment['fileName']?.toString().trim().isNotEmpty == true)
        ? attachment['fileName'].toString()
        : 'Attachment';
    final type = attachment['contentType']?.toString() ?? '';
    final url = key.isEmpty
        ? ''
        : (key.startsWith('http') ? key : '$apiBaseUrl/v1/conversations/media/$key');
    final textColor = mine
        ? theme.colorScheme.onPrimaryContainer
        : theme.colorScheme.onSurface;
    if (type.startsWith('image/')) {
      final headers = widget.client.mediaHeadersForUrl(url);
      return Padding(
        padding: const EdgeInsets.only(bottom: 6),
        child: ClipRRect(
          borderRadius: BorderRadius.circular(10),
          child: Image.network(
            url,
            headers: headers,
            width: 220,
            height: 180,
            fit: BoxFit.cover,
            errorBuilder: (context, error, stackTrace) => Container(
              width: 220,
              height: 120,
              color: theme.colorScheme.surfaceContainerHighest,
              alignment: Alignment.center,
              child: Icon(Icons.broken_image_outlined, color: textColor),
            ),
          ),
        ),
      );
    }
    if (type.startsWith('audio/')) {
      final isThis = _playingUrl == url;
      final playing = isThis && _audioPlaying;
      final pos = isThis ? _audioPosition : Duration.zero;
      final d = (isThis && _audioDuration > Duration.zero)
          ? _audioDuration
          : const Duration(seconds: 1);
      final progress = (pos.inMilliseconds / d.inMilliseconds).clamp(0.0, 1.0);
      return Row(mainAxisSize: MainAxisSize.min, children: [
        IconButton(
          icon: Icon(
            playing ? Icons.pause_circle_filled : Icons.play_circle_fill,
            color: textColor,
          ),
          onPressed: url.isEmpty ? null : () => unawaited(_toggleAudio(url)),
        ),
        SizedBox(
          width: 120,
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            LinearProgressIndicator(value: progress, minHeight: 3),
            const SizedBox(height: 2),
            Text(_fmtDuration(pos), style: TextStyle(fontSize: 10, color: textColor.withValues(alpha: 0.8))),
          ]),
        ),
      ]);
    }
    return Padding(
      padding: const EdgeInsets.only(bottom: 4),
      child: InkWell(
        onTap: url.isEmpty ? null : () => unawaited(_openAttachment(url, name)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          Icon(type.startsWith('video/') ? Icons.videocam_outlined : Icons.attach_file, size: 18, color: textColor),
          const SizedBox(width: 6),
          Flexible(child: Text(name, style: TextStyle(color: textColor, decoration: TextDecoration.underline), overflow: TextOverflow.ellipsis)),
        ]),
      ),
    );
  }

  Widget _quickReplyChip(IconData icon, String label, String message) {
    return ActionChip(
      avatar: Icon(icon, size: 16),
      label: Text(label),
      onPressed: _sending ? null : () => _sendQuick(message),
    );
  }

  Widget _composer(BuildContext context) {
    final theme = Theme.of(context);
    return Container(
      decoration: const BoxDecoration(
        color: Colors.white,
        border: Border(top: BorderSide(color: Color(0xFFE5E7EB))),
      ),
      child: SafeArea(
        top: false,
        child: Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 10),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              SingleChildScrollView(
                scrollDirection: Axis.horizontal,
                child: Row(
                  children: [
                    _quickReplyChip(
                      Icons.directions_bike_rounded,
                      'On my way',
                      'On my way',
                    ),
                    const SizedBox(width: 8),
                    _quickReplyChip(
                      Icons.phone_in_talk_outlined,
                      'Call me',
                      'Please call me when you arrive',
                    ),
                    const SizedBox(width: 8),
                    _quickReplyChip(
                      Icons.favorite_outline_rounded,
                      'Thank you',
                      'Thank you!',
                    ),
                  ],
                ),
              ),
              if (_uploading)
                Padding(padding: const EdgeInsets.only(bottom: 6), child: LinearProgressIndicator(value: _uploadProgress > 0 ? _uploadProgress : null)),
              if (_recording)
                Padding(
                  padding: const EdgeInsets.only(bottom: 6),
                  child: Row(children: [const Icon(Icons.fiber_manual_record, color: Colors.red, size: 16), const SizedBox(width: 8), Expanded(child: Text('Recording ${_fmtDuration(_recordDuration)}')), TextButton(onPressed: _cancelRecord, child: const Text('Cancel'))]),
                ),
              const SizedBox(height: 4),
              Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  IconButton(tooltip: 'Photo', onPressed: (_sending || _uploading || _recording) ? null : _pickAndSendImage, icon: const Icon(Icons.photo_outlined)),
                  IconButton(tooltip: 'Video/file', onPressed: (_sending || _uploading || _recording) ? null : _pickAndSendFile, icon: const Icon(Icons.attach_file)),
                  Expanded(
                    child: TextField(
                      controller: _input,
                      textCapitalization: TextCapitalization.sentences,
                      minLines: 1,
                      maxLines: 4,
                      textInputAction: TextInputAction.send,
                      onSubmitted: (_) => _send(),
                      decoration: InputDecoration(
                        hintText: 'Write a message…',
                        filled: true,
                        fillColor: theme.colorScheme.surfaceContainerHighest.withValues(alpha: 0.55),
                        contentPadding: const EdgeInsets.symmetric(horizontal: 18, vertical: 12),
                        border: OutlineInputBorder(borderRadius: BorderRadius.circular(24), borderSide: BorderSide.none),
                        enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(24), borderSide: BorderSide.none),
                        focusedBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(24), borderSide: BorderSide(color: theme.colorScheme.primary, width: 1.4)),
                      ),
                    ),
                  ),
                  IconButton(tooltip: _recording ? 'Send voice' : 'Record voice', onPressed: (_sending || _uploading) ? null : _toggleRecord, icon: Icon(_recording ? Icons.stop_circle_outlined : Icons.mic_none)),
                  const SizedBox(width: 4),
                  ValueListenableBuilder<TextEditingValue>(
                    valueListenable: _input,
                    builder: (context, value, _) {
                      final canSend = value.text.trim().isNotEmpty && !_sending && !_uploading && !_recording;
                      return AnimatedContainer(
                        duration: const Duration(milliseconds: 180),
                        decoration: BoxDecoration(color: canSend ? theme.colorScheme.primary : theme.colorScheme.surfaceContainerHighest, shape: BoxShape.circle),
                        child: IconButton(
                          tooltip: 'Send message',
                          onPressed: canSend ? _send : null,
                          icon: _sending
                              ? SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: theme.colorScheme.primary))
                              : Icon(Icons.arrow_upward_rounded, color: canSend ? theme.colorScheme.onPrimary : theme.colorScheme.onSurfaceVariant),
                        ),
                      );
                    },
                  ),
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final reversed = _messages.reversed.toList();
    return Scaffold(
      backgroundColor: const Color(0xFFF7F8FA),
      appBar: AppBar(
        backgroundColor: Colors.white,
        surfaceTintColor: Colors.white,
        elevation: 0,
        titleSpacing: 0,
        title: Row(
          children: [
            CircleAvatar(
              radius: 18,
              backgroundColor: theme.colorScheme.primaryContainer,
              child: Icon(
                Icons.forum_rounded,
                size: 20,
                color: theme.colorScheme.onPrimaryContainer,
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    widget.title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(
                      fontWeight: FontWeight.w800,
                      fontSize: 16,
                    ),
                  ),
                  Text(
                    _chatSubtitle,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: theme.textTheme.labelSmall?.copyWith(
                      color: theme.colorScheme.onSurfaceVariant,
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: 'Refresh messages',
            onPressed: () => _loadMessages(),
            icon: const Icon(Icons.refresh_rounded),
          ),
        ],
      ),
      body: Column(
        children: [
          _profileHeader(),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
              child: ErrorBanner(message: _error!, onRetry: _loadMessages),
            ),
          Expanded(
            child: _loading
                ? ConnectingLoader(message: 'Loading messages…', onRetry: _loadMessages)
                : reversed.isEmpty
                ? Center(
                    child: Padding(
                      padding: const EdgeInsets.all(24),
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Container(
                            width: 76,
                            height: 76,
                            decoration: BoxDecoration(
                              color: theme.colorScheme.primaryContainer,
                              shape: BoxShape.circle,
                            ),
                            child: Icon(
                              Icons.chat_bubble_rounded,
                              size: 34,
                              color: theme.colorScheme.onPrimaryContainer,
                            ),
                          ),
                          const SizedBox(height: 14),
                          const Text(
                            'Start the conversation',
                            style: TextStyle(
                              fontWeight: FontWeight.w800,
                              fontSize: 18,
                            ),
                          ),
                          const SizedBox(height: 5),
                          ConstrainedBox(
                            constraints: const BoxConstraints(maxWidth: 300),
                            child: Text(
                              'Ask about your order, substitutions or delivery updates.',
                              textAlign: TextAlign.center,
                              style: theme.textTheme.bodySmall?.copyWith(
                                color: theme.colorScheme.onSurfaceVariant,
                                height: 1.4,
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                  )
                : ListView.builder(
                    controller: _scroll,
                    reverse: true,
                    padding: const EdgeInsets.fromLTRB(14, 14, 14, 10),
                    itemCount: reversed.length,
                    itemBuilder: (context, index) {
                      final message = reversed[index];
                      final mine =
                          message['senderUserId']?.toString() == _currentUserId;
                      final previous = index + 1 < reversed.length
                          ? reversed[index + 1]
                          : null;
                      final createdAt = _oxDate(message['createdAt']);
                      final previousAt = previous == null
                          ? null
                          : _oxDate(previous['createdAt']);
                      final newDay =
                          createdAt != null &&
                          (previousAt == null ||
                              !_oxSameDay(createdAt, previousAt));
                      final showSender =
                          !mine &&
                          (newDay ||
                              previous == null ||
                              previous['senderUserId'] !=
                                  message['senderUserId']);
                      return Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          if (newDay)
                            Padding(
                              padding: const EdgeInsets.symmetric(vertical: 10),
                              child: Center(
                                child: Container(
                                  padding: const EdgeInsets.symmetric(
                                    horizontal: 12,
                                    vertical: 4,
                                  ),
                                  decoration: BoxDecoration(
                                    color: theme
                                        .colorScheme
                                        .surfaceContainerHighest,
                                    borderRadius: BorderRadius.circular(99),
                                  ),
                                  child: Text(
                                    _oxDayLabel(createdAt),
                                    style: theme.textTheme.labelSmall?.copyWith(
                                      color: theme.colorScheme.onSurfaceVariant,
                                      fontWeight: FontWeight.w700,
                                    ),
                                  ),
                                ),
                              ),
                            ),
                          _OxChatBubble(
                            message: message,
                            mine: mine,
                            sender: showSender ? _senderName(message) : null,
                            role: showSender ? _senderRole(message) : null,
                            avatarLabel: mine ? null : _senderName(message),
                            avatarUrl: mine ? null : _senderAvatarUrl(message),
                            showAvatar: showSender,
                            attachmentBuilder: (att) => _attachmentWidget(att, mine, theme),
                          ),
                        ],
                      );
                    },
                  ),
          ),
          _composer(context),
        ],
      ),
    );
  }
}

class _OxChatBubble extends StatelessWidget {
  const _OxChatBubble({
    required this.message,
    required this.mine,
    this.sender,
    this.role,
    this.avatarLabel,
    this.avatarUrl,
    this.showAvatar = false,
    this.attachmentBuilder,
  });

  final Map<String, dynamic> message;
  final bool mine;
  final String? sender;
  final String? role;
  final String? avatarLabel;
  final String? avatarUrl;
  final bool showAvatar;
  final Widget Function(Map<String, dynamic> attachment)? attachmentBuilder;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final created = _oxDate(message['createdAt']);
    final body = message['body']?.toString() ?? '';
    final bubble = Container(
      constraints: BoxConstraints(
        maxWidth: MediaQuery.sizeOf(context).width * 0.74,
      ),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(
        color: mine ? const Color(0xFF1F6F54) : Colors.white,
        border: mine ? null : Border.all(color: const Color(0xFFE5E7EB)),
        borderRadius: BorderRadius.only(
          topLeft: Radius.circular(mine ? 16 : 6),
          topRight: Radius.circular(mine ? 6 : 16),
          bottomLeft: const Radius.circular(16),
          bottomRight: const Radius.circular(16),
        ),
        boxShadow: [
          BoxShadow(color: Colors.black.withValues(alpha: 0.03), blurRadius: 6, offset: const Offset(0, 1)),
        ],
      ),
      child: Builder(builder: (context) {
        final attachments = asList(message['attachments']).map((e) => asMap(e)).where((e) => e.isNotEmpty).toList();
        final showBody = body.trim().isNotEmpty && !(body == 'Attachment' && attachments.isNotEmpty);
        return Column(crossAxisAlignment: mine ? CrossAxisAlignment.end : CrossAxisAlignment.start, children: [
          if (attachmentBuilder != null)
            for (final att in attachments) attachmentBuilder!(att),
          if (showBody || attachments.isEmpty)
            Text(body.isEmpty && attachments.isNotEmpty ? 'Attachment' : body, style: theme.textTheme.bodyMedium?.copyWith(color: mine ? Colors.white : const Color(0xFF1F2937), height: 1.35)),
        ]);
      }),
    );
    final meta = Padding(
      padding: const EdgeInsets.only(top: 3, left: 4, right: 4),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (created != null)
            Text(
              formatClockTime(created),
              style: theme.textTheme.labelSmall?.copyWith(
                color: theme.colorScheme.onSurfaceVariant,
              ),
            ),
          if (mine) ...[
            const SizedBox(width: 4),
            Icon(
              switch (message['status']?.toString()) {
                'sending' => Icons.schedule_rounded,
                'delivered' => Icons.done_all_rounded,
                'read' => Icons.done_all_rounded,
                _ => Icons.done_rounded,
              },
              size: 13,
              color: message['status']?.toString() == 'read' ? theme.colorScheme.primary : theme.colorScheme.onSurfaceVariant,
            ),
          ],
        ],
      ),
    );
    if (mine) {
      return Padding(
        padding: const EdgeInsets.only(bottom: 10, left: 40),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.end,
          children: [bubble, meta],
        ),
      );
    }
    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (showAvatar)
            _OxReviewAvatar(name: avatarLabel, avatarUrl: avatarUrl, radius: 16)
          else
            const SizedBox(width: 40),
          const SizedBox(width: 8),
          Flexible(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (sender != null)
                  Padding(
                    padding: const EdgeInsets.only(left: 2, bottom: 3),
                    child: Text(
                      role == null ? sender! : '$sender · $role',
                      style: theme.textTheme.labelSmall?.copyWith(
                        color: theme.colorScheme.onSurfaceVariant,
                        fontWeight: FontWeight.w700,
                      ),
                    ),
                  ),
                bubble,
                meta,
              ],
            ),
          ),
        ],
      ),
    );
  }
}






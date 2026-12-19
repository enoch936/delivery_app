import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../main.dart';
import '../discovery/discovery_screen.dart';
import 'account_ui.dart';

enum _NotificationFilter { all, order, social, message, community, offers }

class NotificationCenterScreen extends StatefulWidget {
  const NotificationCenterScreen({super.key, required this.client});

  final ApiClient client;

  @override
  State<NotificationCenterScreen> createState() =>
      _NotificationCenterScreenState();
}

class _NotificationCenterScreenState extends State<NotificationCenterScreen> {
  static const _pageSize = 50;
  final ScrollController _scroll = ScrollController();
  List<Map<String, dynamic>> _items = [];
  _NotificationFilter _filter = _NotificationFilter.all;
  StreamSubscription<RealtimeEvent>? _realtime;
  bool _loading = true;
  bool _loadingMore = false;
  bool _requestInFlight = false;
  bool _queuedRefresh = false;
  bool _hasMore = true;
  bool _markingAll = false;
  int _filterEpoch = 0;
  String? _error;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(_onScroll);
    _realtime = widget.client.realtime.events.listen((event) {
      if (event.type == RealtimeEventType.notificationCreated ||
          event.type == RealtimeEventType.reconnected) {
        unawaited(_load());
      }
    });
    unawaited(_load());
    unawaited(widget.client.realtime.refreshSnapshot());
  }

  @override
  void dispose() {
    _realtime?.cancel();
    _scroll.dispose();
    super.dispose();
  }

  void _onScroll() {
    if (!_scroll.hasClients || !_hasMore || _loadingMore) return;
    if (_scroll.position.extentAfter < 360) unawaited(_load(append: true));
  }

  Future<void> _load({bool append = false}) async {
    if (_requestInFlight) {
      if (!append) _queuedRefresh = true;
      return;
    }
    _requestInFlight = true;
    final requestEpoch = _filterEpoch;
    final offset = append ? _items.length : 0;
    if (mounted) {
      setState(() {
        _error = null;
        if (append) {
          _loadingMore = true;
        } else {
          _loading = _items.isEmpty;
        }
      });
    }
    try {
      final category = _filter == _NotificationFilter.all
          ? ''
          : '&category=${_filter.name}';
      final result = asMap(
        await widget.client.get(
          '/v1/notifications?limit=$_pageSize&offset=$offset$category',
        ),
      );
      final page = asList(result['items']);
      if (!mounted || requestEpoch != _filterEpoch) return;
      setState(() {
        if (append) {
          final existing = _items.map((item) => item['id']?.toString()).toSet();
          _items = [
            ..._items,
            ...page.where((item) => !existing.contains(item['id']?.toString())),
          ];
        } else {
          _items = page;
        }
        _hasMore = page.length == _pageSize;
      });
    } catch (cause) {
      if (mounted && _items.isEmpty) setState(() => _error = cause.toString());
    } finally {
      _requestInFlight = false;
      if (mounted) {
        setState(() {
          _loading = false;
          _loadingMore = false;
        });
      }
      if (_queuedRefresh && mounted) {
        _queuedRefresh = false;
        unawaited(_load());
      }
    }
  }

  Future<bool> _markRead(Map<String, dynamic> item) async {
    if (item['readAt'] != null) return true;
    final id = item['id']?.toString();
    if (id == null || id.isEmpty) return false;
    final category = item['category']?.toString() ?? 'other';
    try {
      if (category == 'offers') {
        await widget.client.post(
          '/v1/notifications/offers/${Uri.encodeComponent(id)}/read',
        );
      } else {
        await widget.client.post('/v1/notifications/$id/read');
      }
      if (!mounted) return true;
      setState(() {
        _items = _items
            .map(
              (notification) => notification['id']?.toString() == id
                  ? {
                      ...notification,
                      'readAt': DateTime.now().toIso8601String(),
                    }
                  : notification,
            )
            .toList();
      });
      widget.client.realtime.markNotificationRead(category);
      return true;
    } catch (cause) {
      if (mounted)
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      return false;
    }
  }

  Future<bool> _dismissOffer(Map<String, dynamic> item) async {
    final id = item['id']?.toString();
    if (id == null || id.isEmpty) return false;
    try {
      await widget.client.post(
        '/v1/notifications/offers/${Uri.encodeComponent(id)}/dismiss',
      );
      widget.client.realtime.markNotificationRead('offers');
      return true;
    } catch (cause) {
      if (mounted)
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      return false;
    }
  }

  Future<void> _markAllRead() async {
    if (_markingAll) return;
    setState(() => _markingAll = true);
    try {
      await widget.client.post('/v1/notifications/read-all');
      if (!mounted) return;
      final now = DateTime.now().toIso8601String();
      setState(
        () => _items = _items
            .map((item) => {...item, 'readAt': item['readAt'] ?? now})
            .toList(),
      );
      widget.client.realtime.markAllNotificationsRead();
    } catch (cause) {
      if (mounted)
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
    } finally {
      if (mounted) setState(() => _markingAll = false);
    }
  }

  Future<void> _open(Map<String, dynamic> item) async {
    if (item['readAt'] == null && !await _markRead(item)) return;
    if (!mounted) return;
    if (item['category']?.toString() == 'offers') {
      final data = asMap(item['data']);
      final merchantId = data['targetMerchantId']?.toString();
      final categorySlug = data['targetCategorySlug']?.toString();
      if (merchantId != null && merchantId.isNotEmpty) {
        await Navigator.of(context).push<void>(
          MaterialPageRoute<void>(
            builder: (_) =>
                MerchantScreen(client: widget.client, merchantId: merchantId),
          ),
        );
        return;
      }
      if (categorySlug != null && categorySlug.isNotEmpty) {
        await Navigator.of(context).push<void>(
          MaterialPageRoute<void>(
            builder: (_) => DiscoveryScreen(
              client: widget.client,
              initialCategorySlug: categorySlug,
            ),
          ),
        );
        return;
      }
      final code = data['code']?.toString();
      if (code != null && code.isNotEmpty) {
        await Clipboard.setData(ClipboardData(text: code));
        if (mounted)
          ScaffoldMessenger.of(context)
              .showSnackBar(const SnackBar(content: Text('Offer code copied')));
      }
      return;
    }
    await openNotificationDestination(context, widget.client, item);
  }

  Future<void> _openPreferences() async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => NotificationPreferencesScreen(client: widget.client),
      ),
    );
  }

  List<Map<String, dynamic>> get _visibleItems => _items.where((item) {
    if (_filter == _NotificationFilter.all) return true;
    return item['category']?.toString() == _filter.name;
  }).toList();

  int _unreadTotal(Map<String, int> counts) =>
      counts.values.fold(0, (sum, value) => sum + value);

  void _setFilter(_NotificationFilter filter) {
    if (_filter == filter) return;
    setState(() {
      _filter = filter;
      _items = [];
      _hasMore = true;
      _error = null;
      _loading = true;
      _filterEpoch++;
    });
    if (_requestInFlight) {
      _queuedRefresh = true;
    } else {
      unawaited(_load());
    }
  }

  List<Widget> _groupedRows(List<Map<String, dynamic>> items) {
    final groups = <String, List<Map<String, dynamic>>>{};
    for (final item in items) {
      final label = _dayGroup(item['createdAt']?.toString());
      groups.putIfAbsent(label, () => []).add(item);
    }
    final rows = <Widget>[];
    for (final entry in groups.entries) {
      rows.add(
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 18, 4, 8),
          child: Text(
            entry.key,
            style: Theme.of(context).textTheme.titleSmall
                ?.copyWith(fontWeight: FontWeight.w800),
          ),
        ),
      );
      rows.addAll(entry.value.map(_notificationTile));
    }
    if (_loadingMore) {
      rows.add(
        const Padding(
          padding: EdgeInsets.all(20),
          child: Center(child: CircularProgressIndicator(strokeWidth: 2)),
        ),
      );
    } else if (items.isNotEmpty && !_hasMore) {
      rows.add(
        const Padding(
          padding: EdgeInsets.symmetric(vertical: 24),
          child: Center(child: Text('You’re all caught up.')),
        ),
      );
    }
    return rows;
  }

  Widget _notificationTile(Map<String, dynamic> item) {
    final read = item['readAt'] != null;
    final category = item['category']?.toString() ?? 'other';
    final color = Theme.of(context).colorScheme;
    return Dismissible(
      key: ValueKey('notification-${item['id']}'),
      direction: read ? DismissDirection.none : DismissDirection.startToEnd,
      confirmDismiss: (_) async {
        if (category == 'offers') return _dismissOffer(item);
        await _markRead(item);
        return false;
      },
      background: Container(
        margin: const EdgeInsets.only(bottom: 9),
        alignment: Alignment.centerLeft,
        padding: const EdgeInsets.only(left: 20),
        decoration: BoxDecoration(
          color: color.primary,
          borderRadius: BorderRadius.circular(16),
        ),
        child: const Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.done_rounded, color: Colors.white),
            SizedBox(width: 8),
            Text(
              'Mark as read',
              style: TextStyle(
                color: Colors.white,
                fontWeight: FontWeight.w700,
              ),
            ),
          ],
        ),
      ),
      child: Container(
        margin: const EdgeInsets.only(bottom: 9),
        decoration: BoxDecoration(
          color: read
              ? color.surfaceContainerLow
              : color.primaryContainer.withValues(alpha: .48),
          borderRadius: BorderRadius.circular(16),
          border: Border.all(
            color: read
                ? color.outlineVariant.withValues(alpha: .5)
                : color.primary.withValues(alpha: .16),
          ),
        ),
        child: ListTile(
          onTap: () => unawaited(_open(item)),
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 14,
            vertical: 8,
          ),
          leading:
              category == 'offers' && asMap(item['data'])['imageUrl'] != null
              ? ClipRRect(
                  borderRadius: BorderRadius.circular(10),
                  child: Image.network(
                    _notificationImageUrl(
                      asMap(item['data'])['imageUrl'].toString(),
                    ),
                    width: 52,
                    height: 52,
                    fit: BoxFit.cover,
                    errorBuilder: (_, _, _) => CircleAvatar(
                      backgroundColor: color.surface,
                      child: Icon(
                        _categoryIcon(category),
                        color: color.primary,
                        size: 20,
                      ),
                    ),
                  ),
                )
              : CircleAvatar(
                  backgroundColor: color.surface,
                  child: Icon(
                    _categoryIcon(category),
                    color: color.primary,
                    size: 20,
                  ),
                ),
          title: Row(
            children: [
              Expanded(
                child: Text(
                  item['title']?.toString() ?? 'Notification',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(
                    fontWeight: read ? FontWeight.w600 : FontWeight.w800,
                  ),
                ),
              ),
              if (!read)
                Container(
                  width: 8,
                  height: 8,
                  margin: const EdgeInsets.only(left: 8),
                  decoration: BoxDecoration(
                    color: color.primary,
                    shape: BoxShape.circle,
                  ),
                ),
            ],
          ),
          subtitle: Padding(
            padding: const EdgeInsets.only(top: 5),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if ((item['body']?.toString() ?? '').isNotEmpty)
                  Text(
                    item['body'].toString(),
                    maxLines: 2,
                    overflow: TextOverflow.ellipsis,
                  ),
                const SizedBox(height: 5),
                Text(
                  category == 'offers'
                      ? '${asMap(item['data'])['sourceLabel'] ?? 'Offer'} · ${_timeLabel(context, item['createdAt']?.toString())}'
                      : '${_categoryLabel(category)} · ${_timeLabel(context, item['createdAt']?.toString())}',
                  style: TextStyle(
                    color: color.onSurfaceVariant,
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
                  ),
                ),
                if (category == 'offers' && asMap(item['data'])['code'] != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 6),
                    child: ActionChip(
                      avatar: const Icon(Icons.copy_rounded, size: 16),
                      label: Text(asMap(item['data'])['code'].toString()),
                      onPressed: () async {
                        await Clipboard.setData(
                          ClipboardData(
                            text: asMap(item['data'])['code'].toString(),
                          ),
                        );
                        if (mounted)
                          ScaffoldMessenger.of(context).showSnackBar(
                            const SnackBar(content: Text('Offer code copied')),
                          );
                      },
                    ),
                  ),
              ],
            ),
          ),
          trailing: const Icon(Icons.chevron_right_rounded),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Notifications'),
        actions: [
          ValueListenableBuilder<Map<String, int>>(
            valueListenable:
                widget.client.realtime.unreadNotificationsByCategory,
            builder: (context, counts, _) => _unreadTotal(counts) == 0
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
          IconButton(
            tooltip: 'Notification preferences',
            onPressed: _openPreferences,
            icon: const Icon(Icons.settings_outlined),
          ),
        ],
      ),
      body: Column(
        children: [
          SizedBox(
            height: 54,
            child: ValueListenableBuilder<Map<String, int>>(
              valueListenable:
                  widget.client.realtime.unreadNotificationsByCategory,
              builder: (context, counts, _) {
                final total = _unreadTotal(counts);
                return ListView(
                  scrollDirection: Axis.horizontal,
                  padding: const EdgeInsets.symmetric(
                    horizontal: 16,
                    vertical: 7,
                  ),
                  children: _NotificationFilter.values.map((filter) {
                    final count = filter == _NotificationFilter.all
                        ? total
                        : (counts[filter.name] ?? 0);
                    final label = '${_filterLabel(filter)} · $count';
                    return Padding(
                      padding: const EdgeInsets.only(right: 8),
                      child: ChoiceChip(
                        label: Text(label),
                        selected: _filter == filter,
                        onSelected: (_) => _setFilter(filter),
                      ),
                    );
                  }).toList(),
                );
              },
            ),
          ),
          Expanded(child: _buildList()),
        ],
      ),
    );
  }

  Widget _buildList() {
    if (_loading && _items.isEmpty) return const AccountLoading();
    if (_error != null && _items.isEmpty)
      return AccountEmpty(
        icon: Icons.cloud_off_outlined,
        title: 'Could not load notifications',
        message: _error!,
      );
    final visible = _visibleItems;
    return RefreshIndicator(
      onRefresh: () => _load(),
      child: ListView(
        controller: _scroll,
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 28),
        children: visible.isEmpty
            ? [
                SizedBox(
                  height: 260,
                  child: Center(
                    child: Text(
                      _items.isEmpty
                          ? 'No notifications yet.'
                          : 'No ${_filterLabel(_filter).toLowerCase()} notifications.',
                    ),
                  ),
                ),
              ]
            : _groupedRows(visible),
      ),
    );
  }
}

String _dayGroup(String? raw) {
  final date = DateTime.tryParse(raw ?? '')?.toLocal();
  if (date == null) return 'Earlier';
  final now = DateTime.now();
  final today = DateTime(now.year, now.month, now.day);
  final day = DateTime(date.year, date.month, date.day);
  final difference = today.difference(day).inDays;
  if (difference == 0) return 'Today';
  if (difference == 1) return 'Yesterday';
  return 'Earlier';
}

String _timeLabel(BuildContext context, String? raw) {
  final date = DateTime.tryParse(raw ?? '')?.toLocal();
  if (date == null) return '';
  return MaterialLocalizations.of(context)
      .formatTimeOfDay(TimeOfDay.fromDateTime(date));
}

String _categoryLabel(String category) => switch (category) {
  'order' => 'Order',
  'social' => 'Social',
  'message' => 'Message',
  'community' => 'Community',
  'offers' => 'Offer',
  _ => 'Update',
};

IconData _categoryIcon(String category) => switch (category) {
  'order' => Icons.receipt_long_outlined,
  'social' => Icons.favorite_border_rounded,
  'message' => Icons.chat_bubble_outline_rounded,
  'community' => Icons.groups_outlined,
  'offers' => Icons.local_offer_outlined,
  _ => Icons.notifications_none_rounded,
};

String _filterLabel(_NotificationFilter filter) => switch (filter) {
  _NotificationFilter.all => 'All',
  _NotificationFilter.order => 'Orders',
  _NotificationFilter.social => 'Social',
  _NotificationFilter.message => 'Messages',
  _NotificationFilter.community => 'Communities',
  _NotificationFilter.offers => 'Offers',
};

String _notificationImageUrl(String value) {
  final uri = Uri.tryParse(value);
  if (uri != null && (uri.hasScheme || uri.hasAuthority)) return value;
  final path = value.replaceFirst(RegExp(r'^/+'), '');
  final base = Uri.parse(apiBaseUrl);
  if (path.startsWith('api/')) return '${base.origin}/$path';
  return '${apiBaseUrl.replaceFirst(RegExp(r'/+$'), '')}/$path';
}

class NotificationPreferencesScreen extends StatefulWidget {
  const NotificationPreferencesScreen({super.key, required this.client});

  final ApiClient client;

  @override
  State<NotificationPreferencesScreen> createState() =>
      _NotificationPreferencesScreenState();
}

class _NotificationPreferencesScreenState
    extends State<NotificationPreferencesScreen> {
  Map<String, dynamic> preferences = {};
  bool loading = true;
  bool saving = false;
  String? error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final prefs = asMap(
        await widget.client.get('/v1/notifications/preferences'),
      );
      if (mounted) setState(() => preferences = prefs);
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  bool _value(String key, {bool fallback = false}) =>
      preferences[key] is bool ? preferences[key] as bool : fallback;

  Future<void> _toggle(String key, bool value) async {
    final previous = Map<String, dynamic>.from(preferences);
    HapticFeedback.selectionClick();
    setState(() {
      preferences[key] = value;
      saving = true;
    });
    try {
      final updated = asMap(
        await widget.client.patch('/v1/notifications/preferences', {
          key: value,
        }),
      );
      if (mounted) setState(() => preferences = updated);
    } catch (cause) {
      if (mounted) {
        setState(() => preferences = previous);
        showAccountMessage(context, cause.toString());
      }
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  Future<void> _setOfferDailyCap(int value) async {
    final previous = Map<String, dynamic>.from(preferences);
    HapticFeedback.selectionClick();
    setState(() {
      preferences['offerPushDailyCap'] = value;
      saving = true;
    });
    try {
      final updated = asMap(
        await widget.client.patch('/v1/notifications/preferences', {
          'offerPushDailyCap': value,
        }),
      );
      if (mounted) setState(() => preferences = updated);
    } catch (cause) {
      if (mounted) {
        setState(() => preferences = previous);
        showAccountMessage(context, cause.toString());
      }
    } finally {
      if (mounted) setState(() => saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(
        title: const Text('Notification preferences'),
        actions: [
          if (saving)
            const Padding(
              padding: EdgeInsets.only(right: 16),
              child: Center(
                child: SizedBox(
                  width: 18,
                  height: 18,
                  child: CircularProgressIndicator(strokeWidth: 2),
                ),
              ),
            ),
        ],
      ),
      body: Builder(
        builder: (context) {
          if (loading) return const AccountLoading();
          if (error != null)
            return AccountEmpty(
              icon: Icons.cloud_off_outlined,
              title: 'Could not load preferences',
              message: error!,
            );
          return ListView(
            padding: const EdgeInsets.fromLTRB(20, 8, 20, 32),
            children: [
              const Text(
                'Choose how we reach you about orders, security and offers. Security alerts cannot be fully disabled.',
                style: TextStyle(color: accountMuted, height: 1.45),
              ),
              const SizedBox(height: 20),
              AccountSection(
                title: 'Channels',
                children: [
                  _switch(
                    'pushEnabled',
                    'Push notifications',
                    'Order updates and alerts on this device',
                  ),
                  _switch(
                    'smsEnabled',
                    'SMS',
                    'Text messages to your phone number',
                  ),
                  _switch(
                    'emailEnabled',
                    'Email',
                    'Receipts and trip summaries by email',
                  ),
                ],
              ),
              const SizedBox(height: 20),
              AccountSection(
                title: 'What you receive',
                children: [
                  _switch(
                    'orderUpdates',
                    'Order updates',
                    'Status changes, courier arrival and delivery',
                  ),
                  _switch(
                    'promotions',
                    'Offers and promotions',
                    'Deals from merchants you follow',
                  ),
                  _switch(
                    'offerPushEnabled',
                    'Offer push alerts',
                    'Allow a small daily selection of active offers',
                  ),
                  ListTile(
                    contentPadding: const EdgeInsets.symmetric(horizontal: 16),
                    title: const Text('Daily offer alert limit'),
                    subtitle: const Text('Set to 0 to pause offer alerts.'),
                    trailing: DropdownButton<int>(
                      value:
                          (preferences['offerPushDailyCap'] as num?)?.toInt() ??
                          2,
                      onChanged: saving
                          ? null
                          : (value) {
                              if (value != null)
                                unawaited(_setOfferDailyCap(value));
                            },
                      items: List.generate(
                        6,
                        (index) => DropdownMenuItem(
                          value: index,
                          child: Text('$index'),
                        ),
                      ),
                    ),
                  ),
                  _switch(
                    'securityAlerts',
                    'Security alerts',
                    'New sign-ins and account changes',
                  ),
                ],
              ),
              const SizedBox(height: 20),
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(
                  color: accountCanvas,
                  borderRadius: BorderRadius.circular(14),
                ),
                child: const Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Icon(Icons.info_outline, size: 18, color: accountMuted),
                    SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        'Critical account and delivery notices may still be sent even when optional notifications are off.',
                        style: TextStyle(
                          color: accountMuted,
                          fontSize: 12,
                          height: 1.4,
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          );
        },
      ),
    );
  }

  Widget _switch(String key, String title, String subtitle) => SwitchListTile(
    value: _value(key),
    onChanged: saving ? null : (value) => _toggle(key, value),
    contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 2),
    title: Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
    subtitle: Text(
      subtitle,
      style: const TextStyle(color: accountMuted, fontSize: 12),
    ),
  );
}

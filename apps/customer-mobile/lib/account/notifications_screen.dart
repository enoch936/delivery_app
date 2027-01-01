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
  final Map<String, Map<String, dynamic>> _liveOverrides = {};
  _NotificationFilter _filter = _NotificationFilter.all;
  StreamSubscription<RealtimeEvent>? _realtime;
  Timer? _offerClock;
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
    _items = _cachedItems(_filter);
    _loading = _items.isEmpty;
    _hasMore = _items.length == _pageSize;
    _offerClock = Timer.periodic(const Duration(minutes: 1), (_) {
      if (mounted) setState(() {});
    });
    _realtime = widget.client.realtime.events.listen((event) {
      if (event.type == RealtimeEventType.notificationCreated) {
        if (!_insertLiveNotification(event.data)) unawaited(_load());
      } else if (event.type == RealtimeEventType.notificationRead) {
        _applyReadEvent(event.data);
      } else if (event.type == RealtimeEventType.notificationReadAll) {
        _applyReadAllEvent();
      } else if (event.type == RealtimeEventType.messageRead) {
        _markConversationNotificationsRead(event.data);
      } else if (event.type == RealtimeEventType.offersChanged ||
          event.type == RealtimeEventType.reconnected) {
        unawaited(_load());
      }
    });
    unawaited(_load());
    if (widget.client.storage.readCachedResponse(
          _requestPath(_NotificationFilter.offers),
        ) ==
        null) {
      unawaited(_warmOfferCache());
    }
    unawaited(widget.client.realtime.refreshSnapshot());
  }

  @override
  void dispose() {
    _realtime?.cancel();
    _offerClock?.cancel();
    _scroll.dispose();
    super.dispose();
  }

  String _requestPath(_NotificationFilter filter, {int offset = 0}) {
    final category = filter == _NotificationFilter.all
        ? ''
        : '&category=${filter.name}';
    return '/v1/notifications?limit=$_pageSize&offset=$offset$category';
  }

  List<Map<String, dynamic>> _cachedItems(_NotificationFilter filter) {
    final response = asMap(
      widget.client.storage.readCachedResponse(_requestPath(filter)),
    );
    return asList(response['items']);
  }

  Future<void> _warmOfferCache() async {
    try {
      await widget.client.get(_requestPath(_NotificationFilter.offers));
    } catch (_) {
      // The all-notifications request continues to own the visible error state.
    }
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
      final result = asMap(
        await widget.client.get(_requestPath(_filter, offset: offset)),
      );
      final page = asList(result['items']);
      if (!mounted || requestEpoch != _filterEpoch) return;
      setState(() {
        final loaded = page;
        if (append) {
          final existing = _items.map((item) => item['id']?.toString()).toSet();
          _items = _mergeLiveOverrides([
            ..._items,
            ...page.where((item) => !existing.contains(item['id']?.toString())),
          ]);
        } else {
          _items = _mergeLiveOverrides(loaded).take(_pageSize).toList();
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

  List<Map<String, dynamic>> _mergeLiveOverrides(
    List<Map<String, dynamic>> page,
  ) {
    final merged = <String, Map<String, dynamic>>{
      for (final item in page)
        if (item['id'] != null) item['id'].toString(): item,
    };
    for (final item in _liveOverrides.values) {
      if (_filter == _NotificationFilter.all ||
          item['category']?.toString() == _filter.name) {
        final id = item['id'].toString();
        merged[id] = {...item, ...?merged[id]};
      }
    }
    final result = merged.values.toList()
      ..sort(
        (a, b) => (b['createdAt']?.toString() ?? '').compareTo(
          a['createdAt']?.toString() ?? '',
        ),
      );
    return result;
  }

  bool _insertLiveNotification(Map<String, dynamic> eventData) {
    final notificationId = eventData['id']?.toString();
    final category = eventData['category']?.toString() ?? 'other';
    final id = category == 'offers' && eventData['offerId'] != null
        ? eventData['offerId'].toString()
        : notificationId;
    final title = eventData['title']?.toString();
    final body = eventData['body']?.toString();
    final createdAt = eventData['createdAt']?.toString();
    if (id == null || id.isEmpty || title == null || createdAt == null) {
      return false;
    }
    final item = <String, dynamic>{
      'id': id,
      'type': eventData['notificationType']?.toString() ?? 'notification',
      'category': category,
      'title': title,
      'body': body ?? '',
      'data': asMap(eventData['data']),
      'readAt': eventData['readAt'],
      'createdAt': createdAt,
    };
    _liveOverrides[id] = item;
    if (!mounted ||
        (_filter != _NotificationFilter.all &&
            item['category'] != _filter.name)) {
      return true;
    }
    setState(
      () => _items = _mergeLiveOverrides([
        item,
        ..._items.where((current) => current['id']?.toString() != id),
      ]).take(_pageSize).toList(),
    );
    return true;
  }

  void _applyReadEvent(Map<String, dynamic> eventData) {
    final category = eventData['category']?.toString() ?? 'other';
    final id =
        eventData['notificationId']?.toString() ??
        (category == 'offers' ? eventData['offerId']?.toString() : null);
    if (id == null || id.isEmpty) return;
    final index = _items.indexWhere((item) => item['id']?.toString() == id);
    if (index < 0) return;
    final current = _items[index];
    final updated = {
      ...current,
      'readAt':
          eventData['readAt']?.toString() ?? DateTime.now().toIso8601String(),
    };
    _liveOverrides[id] = updated;
    if (mounted) {
      setState(() {
        _items = [
          for (var i = 0; i < _items.length; i++)
            i == index ? updated : _items[i],
        ];
      });
    }
  }

  void _applyReadAllEvent() {
    final readAt = DateTime.now().toIso8601String();
    final updated = _items
        .map((item) => {...item, 'readAt': item['readAt'] ?? readAt})
        .toList();
    for (final item in updated) {
      _liveOverrides[item['id'].toString()] = item;
    }
    if (mounted) setState(() => _items = updated);
  }

  void _markConversationNotificationsRead(Map<String, dynamic> eventData) {
    final conversationId = eventData['conversationId']?.toString();
    if (conversationId == null || conversationId.isEmpty) return;
    final readerUserId = eventData['userId']?.toString();
    final viewerUserId = asMap(widget.client.session?.user)['id']?.toString();
    if (readerUserId != null && readerUserId != viewerUserId) return;
    final readAt =
        eventData['readAt']?.toString() ?? DateTime.now().toIso8601String();
    var changed = false;
    final updated = _items.map((item) {
      final data = asMap(item['data']);
      if (item['category']?.toString() != 'message' ||
          data['conversationId']?.toString() != conversationId ||
          item['readAt'] != null) {
        return item;
      }
      changed = true;
      final next = {...item, 'readAt': readAt};
      _liveOverrides[item['id'].toString()] = next;
      return next;
    }).toList();
    if (changed && mounted) setState(() => _items = updated);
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
      widget.client.realtime.markNotificationRead(category, notificationId: id);
      return true;
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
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
      widget.client.realtime.markNotificationRead('offers', notificationId: id);
      return true;
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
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
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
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
        if (mounted) {
          ScaffoldMessenger.of(context)
              .showSnackBar(const SnackBar(content: Text('Offer code copied')));
        }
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
    if (_filter != _NotificationFilter.all &&
        item['category']?.toString() != _filter.name) {
      return false;
    }
    if (item['category']?.toString() == 'offers') {
      final expiresAt = DateTime.tryParse(
        asMap(item['data'])['expiresAt']?.toString() ?? '',
      );
      if (expiresAt != null && !expiresAt.isAfter(DateTime.now())) return false;
    }
    return true;
  }).toList();

  int _unreadTotal(Map<String, int> counts) =>
      counts.values.fold(0, (sum, value) => sum + value);

  void _setFilter(_NotificationFilter filter) {
    if (_filter == filter) return;
    final cached = _cachedItems(filter);
    setState(() {
      _filter = filter;
      _items = cached;
      _hasMore = cached.length == _pageSize;
      _error = null;
      _loading = cached.isEmpty;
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
    final isOffer = category == 'offers';
    return Dismissible(
      key: ValueKey('notification-${item['id']}'),
      direction: isOffer
          ? DismissDirection.endToStart
          : read
          ? DismissDirection.none
          : DismissDirection.startToEnd,
      confirmDismiss: (_) async {
        if (isOffer) return _dismissOffer(item);
        await _markRead(item);
        return false;
      },
      onDismissed: (_) {
        if (isOffer && mounted) {
          setState(() {
            _items = _items
                .where(
                  (notification) =>
                      notification['id']?.toString() != item['id']?.toString(),
                )
                .toList();
          });
        }
      },
      background: Container(
        margin: const EdgeInsets.only(bottom: 8),
        alignment: isOffer ? Alignment.centerRight : Alignment.centerLeft,
        padding: EdgeInsets.only(
          left: isOffer ? 0 : 20,
          right: isOffer ? 20 : 0,
        ),
        decoration: BoxDecoration(
          color: isOffer ? color.error : color.primary,
          borderRadius: BorderRadius.circular(16),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(
              isOffer ? Icons.delete_outline_rounded : Icons.done_rounded,
              color: Colors.white,
            ),
            const SizedBox(width: 8),
            Text(
              isOffer ? 'Dismiss offer' : 'Mark as read',
              style: const TextStyle(
                color: Colors.white,
                fontWeight: FontWeight.w700,
              ),
            ),
          ],
        ),
      ),
      child: isOffer
          ? _offerNotificationCard(item, read, color)
          : _regularNotificationCard(item, read, color),
    );
  }

  Widget _regularNotificationCard(
    Map<String, dynamic> item,
    bool read,
    ColorScheme color,
  ) {
    final category = item['category']?.toString() ?? 'other';
    return Container(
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
      child: Material(
        color: Colors.transparent,
        borderRadius: BorderRadius.circular(16),
        clipBehavior: Clip.antiAlias,
        child: ListTile(
          onTap: () => unawaited(_open(item)),
          dense: true,
          visualDensity: const VisualDensity(vertical: -1),
          contentPadding: const EdgeInsets.symmetric(
            horizontal: 12,
            vertical: 4,
          ),
          leading: CircleAvatar(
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
                  '${_categoryLabel(category)} · ${_timeLabel(context, item['createdAt']?.toString())}',
                  style: TextStyle(
                    color: color.onSurfaceVariant,
                    fontSize: 12,
                    fontWeight: FontWeight.w600,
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

  Widget _offerNotificationCard(
    Map<String, dynamic> item,
    bool read,
    ColorScheme color,
  ) {
    final data = asMap(item['data']);
    final accent = _offerAccent(data['accentColor']?.toString());
    final accentIsDark =
        ThemeData.estimateBrightnessForColor(accent) == Brightness.dark;
    final accentText = accentIsDark ? accent : color.onSurface;
    final onAccent = accentIsDark ? Colors.white : color.onSurface;
    final imageUrl = data['imageUrl']?.toString();
    final merchantName = data['merchantName']?.toString();
    final code = data['code']?.toString();
    final sourceLabel = data['sourceLabel']?.toString() ?? 'Platform offer';
    final targetMerchant =
        (data['targetMerchantId']?.toString() ?? '').isNotEmpty;
    final targetCategory =
        (data['targetCategorySlug']?.toString() ?? '').isNotEmpty;
    final ctaLabel = targetMerchant
        ? 'View store'
        : targetCategory
        ? 'Browse category'
        : (data['code']?.toString() ?? '').isNotEmpty
        ? 'Copy offer code'
        : 'View offer';
    final offerKind = data['offerKind']?.toString();
    final offerValue = data['offerValue'];
    final currency = data['currency']?.toString() ?? 'ETB';
    final discountLabel = offerValue is num
        ? offerKind == 'PERCENT'
              ? '${offerValue.toStringAsFixed(0)}% off'
              : offerKind == 'FIXED'
              ? '${money(offerValue, currency)} off'
              : null
        : null;
    final minimumOrder = data['minimumOrderMinor'];
    final expiresAt = data['expiresAt']?.toString();

    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      decoration: BoxDecoration(
        color: color.surface,
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: accent.withValues(alpha: .4)),
      ),
      clipBehavior: Clip.antiAlias,
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Stack(
            children: [
              SizedBox(
                height: 110,
                width: double.infinity,
                child: imageUrl == null || imageUrl.isEmpty
                    ? ColoredBox(
                        color: accent.withValues(alpha: .14),
                        child: Icon(
                          Icons.local_offer_rounded,
                          size: 48,
                          color: accent,
                        ),
                      )
                    : AppNetworkImage(
                        url: _notificationImageUrl(imageUrl),
                        fit: BoxFit.cover,
                        fallback: ColoredBox(
                          color: accent.withValues(alpha: .14),
                          child: Icon(
                            Icons.local_offer_rounded,
                            size: 48,
                            color: accent,
                          ),
                        ),
                      ),
              ),
              if (!read)
                Positioned(
                  top: 12,
                  right: 12,
                  child: Container(
                    width: 10,
                    height: 10,
                    decoration: BoxDecoration(
                      color: accent,
                      shape: BoxShape.circle,
                      border: Border.all(color: Colors.white, width: 2),
                    ),
                  ),
                ),
            ],
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 10, 12, 12),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  padding: const EdgeInsets.symmetric(
                    horizontal: 9,
                    vertical: 5,
                  ),
                  decoration: BoxDecoration(
                    color: accent.withValues(alpha: .12),
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Text(
                    sourceLabel,
                    style: TextStyle(
                      color: accentText,
                      fontSize: 11,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                ),
                const SizedBox(height: 6),
                Text(
                  item['title']?.toString() ?? 'Special offer',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: Theme.of(context).textTheme.titleSmall
                      ?.copyWith(fontWeight: FontWeight.w800),
                ),
                if (merchantName != null && merchantName.isNotEmpty) ...[
                  const SizedBox(height: 3),
                  Text(
                    merchantName,
                    style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                      color: color.onSurfaceVariant,
                      fontWeight: FontWeight.w600,
                    ),
                  ),
                ],
                if ((item['body']?.toString() ?? '').isNotEmpty) ...[
                  const SizedBox(height: 5),
                  Text(
                    item['body'].toString(),
                    style: Theme.of(context).textTheme.bodySmall
                        ?.copyWith(color: color.onSurfaceVariant),
                  ),
                ],
                if (discountLabel != null ||
                    (code != null && code.isNotEmpty)) ...[
                  const SizedBox(height: 12),
                  Wrap(
                    spacing: 8,
                    runSpacing: 8,
                    crossAxisAlignment: WrapCrossAlignment.center,
                    children: [
                      if (discountLabel != null)
                        Container(
                          padding: const EdgeInsets.symmetric(
                            horizontal: 10,
                            vertical: 7,
                          ),
                          decoration: BoxDecoration(
                            color: accent.withValues(alpha: .11),
                            borderRadius: BorderRadius.circular(10),
                          ),
                          child: Text(
                            discountLabel,
                            style: TextStyle(
                              color: accentText,
                              fontWeight: FontWeight.w900,
                            ),
                          ),
                        ),
                      if (code != null && code.isNotEmpty)
                        OutlinedButton.icon(
                          onPressed: () async {
                            await Clipboard.setData(ClipboardData(text: code));
                            if (mounted) {
                              ScaffoldMessenger.of(context).showSnackBar(
                                const SnackBar(
                                  content: Text('Offer code copied'),
                                ),
                              );
                            }
                          },
                          icon: const Icon(Icons.copy_rounded, size: 16),
                          label: Text('Code $code'),
                          style: OutlinedButton.styleFrom(
                            foregroundColor: accentText,
                            side: BorderSide(
                              color: accent.withValues(alpha: .5),
                            ),
                          ),
                        ),
                    ],
                  ),
                ],
                if (minimumOrder is num && minimumOrder > 0) ...[
                  const SizedBox(height: 5),
                  Text(
                    'Minimum order ${money(minimumOrder, currency)}',
                    style: Theme.of(context).textTheme.labelSmall
                        ?.copyWith(color: color.onSurfaceVariant),
                  ),
                ],
                if (expiresAt != null) ...[
                  const SizedBox(height: 9),
                  Row(
                    children: [
                      Icon(Icons.schedule_rounded, size: 16, color: accentText),
                      const SizedBox(width: 5),
                      Text(
                        _offerEndsLabel(context, expiresAt),
                        style: TextStyle(
                          color: accentText,
                          fontSize: 12,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ],
                  ),
                ],
                const SizedBox(height: 13),
                SizedBox(
                  width: double.infinity,
                  child: FilledButton.icon(
                    onPressed: () => unawaited(_open(item)),
                    style: FilledButton.styleFrom(
                      backgroundColor: accent,
                      foregroundColor: onAccent,
                    ),
                    icon: const Icon(Icons.arrow_forward_rounded),
                    label: Text(ctaLabel),
                  ),
                ),
              ],
            ),
          ),
        ],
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
                        label: AnimatedSwitcher(
                          duration: const Duration(milliseconds: 180),
                          transitionBuilder: (child, animation) =>
                              FadeTransition(
                                opacity: animation,
                                child: ScaleTransition(
                                  scale: Tween<double>(
                                    begin: .9,
                                    end: 1,
                                  ).animate(animation),
                                  child: child,
                                ),
                              ),
                          child: Text(label, key: ValueKey(label)),
                        ),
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
    if (_error != null && _items.isEmpty) {
      return ListView(
        padding: const EdgeInsets.all(20),
        children: [ErrorBanner(message: _error!, onRetry: () => _load())],
      );
    }
    final visible = _visibleItems;
    return RefreshIndicator(
      onRefresh: () => _load(),
      child: ListView(
        controller: _scroll,
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.fromLTRB(16, 0, 16, 28),
        children: visible.isEmpty
            ? [
                EmptyState(
                  icon: Icons.notifications_none_rounded,
                  title: _items.isEmpty
                      ? 'No notifications yet'
                      : 'No matching notifications',
                  message: _items.isEmpty
                      ? 'Order and account updates will appear here.'
                      : 'Try another notification filter.',
                ),
              ]
            : _groupedRows(visible),
      ),
    );
  }
}

Color _offerAccent(String? raw) {
  final value = (raw ?? '').trim().replaceFirst('#', '');
  if (value.length != 6 && value.length != 8) {
    return const Color(0xFFE8613D);
  }
  final parsed = int.tryParse(value, radix: 16);
  if (parsed == null) return const Color(0xFFE8613D);
  return Color(value.length == 6 ? 0xFF000000 | parsed : parsed);
}

String _offerEndsLabel(BuildContext context, String raw) {
  final expiry = DateTime.tryParse(raw)?.toLocal();
  if (expiry == null) return '';
  final remaining = expiry.difference(DateTime.now());
  if (remaining <= Duration.zero) return 'Offer ended';
  if (remaining < const Duration(hours: 48)) {
    if (remaining < const Duration(hours: 1)) {
      return 'Ends in ${remaining.inMinutes.clamp(1, 59)}m';
    }
    final hours = remaining.inHours;
    final minutes = remaining.inMinutes.remainder(60);
    return minutes == 0 ? 'Ends in ${hours}h' : 'Ends in ${hours}h ${minutes}m';
  }
  return 'Ends ${MaterialLocalizations.of(context).formatMediumDate(expiry)}';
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
          if (loading) {
            return AccountLoadingWithRetry(
              onRetry: _load,
              message: 'Loading notification settings…',
            );
          }
          if (error != null) {
            return ListView(
              padding: const EdgeInsets.all(20),
              children: [ErrorBanner(message: error!, onRetry: _load)],
            );
          }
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
                              if (value != null) {
                                unawaited(_setOfferDailyCap(value));
                              }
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

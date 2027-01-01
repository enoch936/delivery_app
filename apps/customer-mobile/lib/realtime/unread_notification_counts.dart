import 'dart:collection';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

/// Keeps the notification badge responsive to socket events while reconciling
/// it against the server snapshot after connect, reconnect, and read actions.
class UnreadNotificationCounts {
  static const _categories = <String>{
    'order',
    'social',
    'message',
    'community',
    'offers',
    'other',
  };

  final ValueNotifier<Map<String, int>> value = ValueNotifier({
    'order': 0,
    'social': 0,
    'message': 0,
    'community': 0,
    'offers': 0,
    'other': 0,
  });
  final LinkedHashSet<String> _seenNotificationIds = LinkedHashSet();
  int revision = 0;

  bool applyCreated(String category, String? id) {
    if (id != null && id.isNotEmpty) {
      if (!_seenNotificationIds.add(id)) return false;
      if (_seenNotificationIds.length > 2048) {
        _seenNotificationIds.remove(_seenNotificationIds.first);
      }
    }
    final key = _categories.contains(category) ? category : 'other';
    value.value = {...value.value, key: (value.value[key] ?? 0) + 1};
    revision++;
    return true;
  }

  void noteEvent() => revision++;

  void applySnapshot(Map<String, int> counts) {
    value.value = {
      for (final category in _categories) category: counts[category] ?? 0,
    };
  }

  void markRead(String category) {
    final key = _categories.contains(category) ? category : 'other';
    final next = Map<String, int>.from(value.value);
    final count = next[key] ?? 0;
    next[key] = count > 0 ? count - 1 : 0;
    value.value = next;
    revision++;
  }

  void markAllRead() {
    value.value = {for (final category in _categories) category: 0};
    revision++;
  }

  void dispose() => value.dispose();
}

class RealtimeNotificationBadge extends StatelessWidget {
  const RealtimeNotificationBadge({
    super.key,
    required this.valueListenable,
    required this.child,
  });

  final ValueListenable<Map<String, int>> valueListenable;
  final Widget child;

  @override
  Widget build(BuildContext context) =>
      ValueListenableBuilder<Map<String, int>>(
        valueListenable: valueListenable,
        builder: (context, counts, _) {
          final total = counts.values.fold<int>(0, (sum, count) => sum + count);
          return AnimatedSwitcher(
            duration: const Duration(milliseconds: 180),
            transitionBuilder: (child, animation) => FadeTransition(
              opacity: animation,
              child: ScaleTransition(
                scale: Tween<double>(begin: .82, end: 1).animate(animation),
                child: child,
              ),
            ),
            child: Badge(
              key: ValueKey(total),
              isLabelVisible: total > 0,
              label: Text(total > 99 ? '99+' : '$total'),
              child: child,
            ),
          );
        },
      );
}

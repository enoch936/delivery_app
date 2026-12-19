import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../main.dart';
import 'account_ui.dart';
import '../design/motion.dart';

class NotificationPreferencesScreen extends StatefulWidget {
  const NotificationPreferencesScreen({super.key, required this.client});

  final ApiClient client;

  @override
  State<NotificationPreferencesScreen> createState() => _NotificationPreferencesScreenState();
}

class _NotificationPreferencesScreenState extends State<NotificationPreferencesScreen> {
  Map<String, dynamic> preferences = {};
  List<Map<String, dynamic>> items = [];
  int unreadCount = 0;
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
      final results = await Future.wait<dynamic>([
        widget.client.get('/v1/notifications/preferences'),
        widget.client.get('/v1/notifications?limit=30'),
      ]);
      final prefs = asMap(results[0]);
      final inbox = asMap(results[1]);
      if (mounted) {
        setState(() {
          preferences = prefs;
          items = asList(inbox['items']);
          unreadCount = (inbox['unreadCount'] as num?)?.toInt() ?? 0;
        });
      }
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> _markRead(String id) async {
    try {
      await widget.client.post('/v1/notifications/$id/read');
      if (mounted) {
        setState(() {
          items = items.map((n) => n['id']?.toString() == id ? {...n, 'readAt': DateTime.now().toIso8601String()} : n).toList();
          unreadCount = unreadCount > 0 ? unreadCount - 1 : 0;
        });
      }
    } catch (_) {}
  }

  Future<void> _markAllRead() async {
    try {
      await widget.client.post('/v1/notifications/read-all');
      if (mounted) {
        setState(() {
          items = items.map((n) => ({...n, 'readAt': n['readAt'] ?? DateTime.now().toIso8601String()})).toList();
          unreadCount = 0;
        });
      }
    } catch (_) {}
  }

  bool _value(String key, {bool fallback = false}) => preferences[key] is bool ? preferences[key] as bool : fallback;

  Future<void> _toggle(String key, bool value) async {
    final previous = Map<String, dynamic>.from(preferences);
    HapticFeedback.selectionClick();
    setState(() {
      preferences[key] = value;
      saving = true;
    });
    try {
      final updated = asMap(await widget.client.patch('/v1/notifications/preferences', {key: value}));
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
        title: const Text('Notifications'),
        actions: [
          if (saving)
            const Padding(
              padding: EdgeInsets.only(right: 16),
              child: Center(child: SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))),
            ),
        ],
      ),
      body: Builder(
        builder: (context) {
          if (loading) return const AccountLoading();
          if (error != null) {
            return AccountEmpty(icon: Icons.cloud_off_outlined, title: 'Could not load preferences', message: error!);
          }
          return AnimatedSwitcher(
            duration: AppMotion.normal,
            child: ListView(
            key: ValueKey('${preferences.length}-${items.length}-$unreadCount'),
            padding: const EdgeInsets.fromLTRB(20, 8, 20, 32),
            children: [
              Row(children: [
                const Expanded(child: Text('Inbox', style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800))),
                if (unreadCount > 0)
                  TextButton(onPressed: _markAllRead, child: const Text('Mark all read')),
              ]),
              const SizedBox(height: 8),
              if (items.isEmpty)
                Container(
                  padding: const EdgeInsets.all(16),
                  decoration: BoxDecoration(color: accountCanvas, borderRadius: BorderRadius.circular(14)),
                  child: const Text('No notifications yet.', style: TextStyle(color: accountMuted)),
                )
              else
                ...items.map((n) {
                  final read = n['readAt'] != null;
                  return Container(
                    margin: const EdgeInsets.only(bottom: 8),
                    decoration: BoxDecoration(
                      color: read ? accountCanvas : const Color(0xFFF3F8F2),
                      borderRadius: BorderRadius.circular(14),
                    ),
                    child: ListTile(
                      onTap: read ? null : () => _markRead(n['id']?.toString() ?? ''),
                      title: Text(n['title']?.toString() ?? 'Notification', style: TextStyle(fontWeight: read ? FontWeight.w600 : FontWeight.w800)),
                      subtitle: Text(n['body']?.toString() ?? '', maxLines: 2, overflow: TextOverflow.ellipsis),
                      trailing: read ? null : const Icon(Icons.circle, size: 10, color: accountInk),
                    ),
                  );
                }),
              const SizedBox(height: 24),
              const Text(
                'Choose how we reach you about orders, security and offers. Security alerts cannot be fully disabled.',
                style: TextStyle(color: accountMuted, height: 1.45),
              ),
              const SizedBox(height: 20),
              AccountSection(
                title: 'Channels',
                children: [
                  _switch('pushEnabled', 'Push notifications', 'Order updates and alerts on this device'),
                  _switch('smsEnabled', 'SMS', 'Text messages to your phone number'),
                  _switch('emailEnabled', 'Email', 'Receipts and trip summaries by email'),
                ],
              ),
              const SizedBox(height: 20),
              AccountSection(
                title: 'What you receive',
                children: [
                  _switch('orderUpdates', 'Order updates', 'Status changes, courier arrival and delivery'),
                  _switch('promotions', 'Offers and promotions', 'Deals from merchants you follow'),
                  _switch('securityAlerts', 'Security alerts', 'New sign-ins and account changes'),
                ],
              ),
              const SizedBox(height: 20),
              Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(color: accountCanvas, borderRadius: BorderRadius.circular(14)),
                child: const Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Icon(Icons.info_outline, size: 18, color: accountMuted),
                    SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        'Critical account and delivery notices may still be sent even when optional notifications are off.',
                        style: TextStyle(color: accountMuted, fontSize: 12, height: 1.4),
                      ),
                    ),
                  ],
                ),
              ),
            ],
          ),
          );
        },
      ),
    );
  }

  Widget _switch(String key, String title, String subtitle) {
    return SwitchListTile(
      value: _value(key),
      onChanged: saving ? null : (value) => _toggle(key, value),
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 2),
      title: Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
      subtitle: Text(subtitle, style: const TextStyle(color: accountMuted, fontSize: 12)),
    );
  }
}

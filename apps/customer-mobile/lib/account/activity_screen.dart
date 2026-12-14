import 'package:flutter/material.dart';

import '../main.dart';
import 'account_ui.dart';

/// Account activity history: orders, reviews written and account changes.
class ActivityScreen extends StatefulWidget {
  const ActivityScreen({super.key, required this.client});

  final ApiClient client;

  @override
  State<ActivityScreen> createState() => _ActivityScreenState();
}

class _ActivityScreenState extends State<ActivityScreen> {
  static const pageSize = 20;

  final ScrollController _scroll = ScrollController();
  List<Map<String, dynamic>> items = [];
  bool loading = true;
  bool loadingMore = false;
  bool hasMore = true;
  String? error;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(_onScroll);
    _load(reset: true);
  }

  @override
  void dispose() {
    _scroll
      ..removeListener(_onScroll)
      ..dispose();
    super.dispose();
  }

  void _onScroll() {
    if (!_scroll.hasClients || loading || loadingMore || !hasMore) return;
    if (_scroll.position.pixels >= _scroll.position.maxScrollExtent - 240) {
      _load();
    }
  }

  Future<void> _load({bool reset = false}) async {
    if (reset) {
      setState(() {
        loading = true;
        error = null;
        hasMore = true;
      });
    } else {
      setState(() => loadingMore = true);
    }
    final offset = reset ? 0 : items.length;
    try {
      final result = asMap(
        await widget.client.get(
          '/v1/users/me/activity?limit=$pageSize&offset=$offset',
        ),
      );
      if (!mounted) return;
      setState(() {
        final next = asList(result['items']);
        items = reset ? next : [...items, ...next];
        hasMore = result['hasMore'] == true && next.isNotEmpty;
        error = null;
      });
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) {
        setState(() {
          loading = false;
          loadingMore = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Activity history')),
      body: Builder(
        builder: (context) {
          if (loading && items.isEmpty) return const _ActivitySkeleton();
          if (error != null && items.isEmpty) {
            return ListView(
              padding: const EdgeInsets.fromLTRB(20, 24, 20, 32),
              children: [
                ErrorBanner(message: error!),
                const SizedBox(height: 12),
                Center(
                  child: FilledButton.tonal(
                    onPressed: () => _load(reset: true),
                    child: const Text('Try again'),
                  ),
                ),
              ],
            );
          }
          if (items.isEmpty) {
            return RefreshIndicator(
              onRefresh: () => _load(reset: true),
              child: ListView(
                children: const [
                  AccountEmpty(
                    icon: Icons.history,
                    title: 'No activity yet',
                    message:
                        'Your orders, reviews and account changes will appear here.',
                  ),
                ],
              ),
            );
          }
          return RefreshIndicator(
            onRefresh: () => _load(reset: true),
            child: ListView.separated(
              controller: _scroll,
              padding: const EdgeInsets.fromLTRB(20, 8, 20, 32),
              itemCount: items.length + (loadingMore || error != null ? 1 : 0),
              separatorBuilder: (_, _) => const Divider(height: 1, indent: 52),
              itemBuilder: (context, index) {
                if (index >= items.length) {
                  return Padding(
                    padding: const EdgeInsets.symmetric(vertical: 20),
                    child: Center(
                      child: loadingMore
                          ? const SizedBox(
                              width: 20,
                              height: 20,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : TextButton(
                              onPressed: _load,
                              child: const Text('Load more'),
                            ),
                    ),
                  );
                }
                return _ActivityTile(event: items[index]);
              },
            ),
          );
        },
      ),
    );
  }
}

class _ActivityTile extends StatelessWidget {
  const _ActivityTile({required this.event});

  final Map<String, dynamic> event;

  IconData get _icon {
    switch (event['type']?.toString()) {
      case 'order':
        return Icons.receipt_long_outlined;
      case 'review':
        return Icons.star_outline_rounded;
      default:
        return Icons.verified_user_outlined;
    }
  }

  @override
  Widget build(BuildContext context) {
    final detail = event['detail']?.toString();
    return ListTile(
      contentPadding: const EdgeInsets.symmetric(horizontal: 4, vertical: 6),
      leading: Container(
        width: 36,
        height: 36,
        decoration: BoxDecoration(
          color: accountAccent.withValues(alpha: 0.1),
          borderRadius: BorderRadius.circular(11),
        ),
        child: Icon(_icon, size: 19, color: accountAccent),
      ),
      title: Text(
        event['title']?.toString() ?? 'Account updated',
        style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 14),
      ),
      subtitle: Padding(
        padding: const EdgeInsets.only(top: 2),
        child: Text(
          detail == null || detail.isEmpty
              ? shortDate(event['occurredAt']?.toString())
              : '$detail · ${shortDate(event['occurredAt']?.toString())}',
          style: const TextStyle(color: accountMuted, fontSize: 12),
        ),
      ),
    );
  }
}

class _ActivitySkeleton extends StatelessWidget {
  const _ActivitySkeleton();

  @override
  Widget build(BuildContext context) {
    return ListView.separated(
      padding: const EdgeInsets.fromLTRB(20, 16, 20, 32),
      itemCount: 6,
      separatorBuilder: (_, _) => const SizedBox(height: 18),
      itemBuilder: (_, _) => Row(
        children: [
          Container(
            width: 36,
            height: 36,
            decoration: BoxDecoration(
              color: accountBorder,
              borderRadius: BorderRadius.circular(11),
            ),
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(height: 11, width: 160, color: accountBorder),
                const SizedBox(height: 8),
                Container(height: 9, width: 100, color: accountBorder),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

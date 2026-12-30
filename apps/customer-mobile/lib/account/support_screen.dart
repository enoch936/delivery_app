import 'dart:async';
import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../design/floating_bars.dart';
import '../main.dart';
import '../design/motion.dart';
import 'account_ui.dart';

class SupportScreen extends StatefulWidget {
  const SupportScreen({super.key, required this.client});

  final ApiClient client;

  @override
  State<SupportScreen> createState() => _SupportScreenState();
}

class _SupportScreenState extends State<SupportScreen> {
  List<Map<String, dynamic>> tickets = [];
  bool loading = true;
  bool loadingMore = false;
  bool hasMore = true;
  String? error;
  String statusFilter = 'all';
  final TextEditingController _search = TextEditingController();
  Timer? _searchDebounce;
  String _query = ''; // ignore: prefer_final_fields
  int _offset = 0;
  static const int _pageSize = 20;
  StreamSubscription<RealtimeEvent>? _realtime;

  List<Map<String, dynamic>> get filteredTickets {
    final q = _query.trim().toLowerCase();
    final base = statusFilter == 'all'
        ? tickets
        : statusFilter == 'RESOLVED'
            ? tickets.where((t) => t['status'] == 'RESOLVED' || t['status'] == 'CLOSED').toList()
            : statusFilter == 'WAITING'
                ? tickets.where((t) => const ['WAITING_FOR_CUSTOMER', 'WAITING_CUSTOMER'].contains(t['status']?.toString())).toList()
                : statusFilter == 'OPEN_ACTIVE'
                    ? tickets.where((t) => !const ['RESOLVED', 'CLOSED', 'CANCELLED'].contains(t['status']?.toString())).toList()
                    : tickets.where((ticket) => ticket['status']?.toString() == statusFilter).toList();
    if (q.isEmpty) return base;
    return base.where((t) {
      final hay = '${t['ticketNumber'] ?? ''} ${t['subject'] ?? ''} ${t['orderNumber'] ?? ''} ${t['category'] ?? ''} ${t['status'] ?? ''}'.toLowerCase();
      return hay.contains(q);
    }).toList();
  }

  @override
  void initState() {
    super.initState();
    _realtime = widget.client.realtime.events.listen((event) {
      if (!mounted) return;
      if (event.type == RealtimeEventType.reconnected) {
        unawaited(_load(reset: true));
        return;
      }
      if (event.type == RealtimeEventType.supportTicketCreated) {
        final rawTicket = event.data['ticket'];
        if (rawTicket is Map) {
          final incoming = Map<String, dynamic>.from(rawTicket);
          final id = incoming['id']?.toString();
          if (id != null && !tickets.any((t) => t['id']?.toString() == id)) {
            setState(() => tickets = [incoming, ...tickets]);
          }
        } else {
          unawaited(_load(reset: true));
        }
        return;
      }
      if (event.type == RealtimeEventType.supportTicketUpdated ||
          event.type == RealtimeEventType.supportMessageNew) {
        final ticketId = event.data['ticketId']?.toString();
        if (ticketId == null || ticketId.isEmpty) return;
        final idx = tickets.indexWhere((t) => t['id']?.toString() == ticketId);
        if (idx < 0) {
          unawaited(_load(reset: true));
          return;
        }
        setState(() {
          final updated = Map<String, dynamic>.from(tickets[idx]);
          if (event.data['status'] is String) {
            updated['status'] = event.data['status'];
          }
          if (event.data['priority'] is String) {
            updated['priority'] = event.data['priority'];
          }
          if (event.data['updatedAt'] is String) {
            updated['updatedAt'] = event.data['updatedAt'];
          }
          if (event.data['lastMessageAt'] is String) {
            updated['lastMessageAt'] = event.data['lastMessageAt'];
          }
          final message = asMap(event.data['message']);
          if (event.type == RealtimeEventType.supportMessageNew &&
              message['body'] is String) {
            updated['lastMessagePreview'] = message['body'];
          }
          final next = List<Map<String, dynamic>>.from(tickets);
          next.removeAt(idx);
          next.insert(0, updated);
          tickets = next;
        });
      }
    });
    _load();
  }

  @override
  void dispose() {
    _realtime?.cancel();
    _searchDebounce?.cancel();
    _search.dispose();
    super.dispose();
  }

  Future<void> _load({bool reset = true}) async {
    if (reset) {
      setState(() { loading = true; error = null; _offset = 0; hasMore = true; });
    } else {
      setState(() { loadingMore = true; error = null; });
    }
    try {
      final result = asMap(await widget.client.get('/v1/support/tickets?limit=$_pageSize&offset=${reset ? 0 : _offset}'));
      final items = asList(result['items']);
      if (!mounted) return;
      setState(() {
        if (reset) {
          tickets = items;
        } else {
          final seen = tickets.map((t) => t['id']?.toString()).toSet();
          tickets = [...tickets, ...items.where((t) => !seen.contains(t['id']?.toString()))];
        }
        _offset = tickets.length;
        hasMore = items.length >= _pageSize;
      });
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() { loading = false; loadingMore = false; });
    }
  }

  Future<void> _loadMore() async {
    if (loading || loadingMore || !hasMore) return;
    await _load(reset: false);
  }

  Future<void> _openTicket(String ticketId) async {
    await Navigator.of(context).push(MaterialPageRoute<void>(
      builder: (_) => SupportTicketScreen(client: widget.client, ticketId: ticketId),
    ));
    if (mounted) _load(reset: true);
  }

  Future<void> _newTicket() async {
    final created = await Navigator.of(context).push<dynamic>(MaterialPageRoute<void>(
      builder: (_) => SupportNewTicketScreen(client: widget.client, orderId: null),
    ));
    if (created is String && created.isNotEmpty && mounted) await _openTicket(created);
  }

  int _statusCount(String status) => tickets.where((ticket) => ticket['status']?.toString() == status).length;

  Widget _ticketFilterBar() {
    const values = ['all', 'OPEN', 'IN_PROGRESS', 'WAITING_CUSTOMER', 'RESOLVED'];
    final selected = values.indexOf(statusFilter);
    return FloatingCategoryBar(
      semanticsLabel: 'Support ticket filters',
      selectedIndex: selected < 0 ? 0 : selected,
      minItemWidth: 88,
      onSelected: (index) {
        if (index == values.length) { unawaited(_newTicket()); return; }
        setState(() => statusFilter = values[index]);
      },
      items: [
        FloatingBarItem(icon: Icons.inbox_outlined, label: 'All', badge: tickets.isEmpty ? null : '${tickets.length}'),
        FloatingBarItem(icon: Icons.mark_email_unread_outlined, label: 'Open', badge: _statusCount('OPEN') > 0 ? '${_statusCount('OPEN')}' : null),
        FloatingBarItem(icon: Icons.pending_actions_outlined, label: 'Active', badge: _statusCount('IN_PROGRESS') > 0 ? '${_statusCount('IN_PROGRESS')}' : null),
        FloatingBarItem(icon: Icons.reply_outlined, label: 'Waiting', badge: _statusCount('WAITING_CUSTOMER') + _statusCount('WAITING_FOR_CUSTOMER') > 0 ? '${_statusCount('WAITING_CUSTOMER') + _statusCount('WAITING_FOR_CUSTOMER')}' : null),
        FloatingBarItem(icon: Icons.task_alt_rounded, label: 'Resolved', badge: _statusCount('RESOLVED') + _statusCount('CLOSED') > 0 ? '${_statusCount('RESOLVED') + _statusCount('CLOSED')}' : null),
        const FloatingBarItem(icon: Icons.add_rounded, label: 'New ticket'),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final visible = filteredTickets;
    final openCount = tickets.where((t) => !const ['RESOLVED', 'CLOSED', 'CANCELLED'].contains(t['status']?.toString())).length;
    final waitingCount = tickets.where((t) => const ['WAITING_FOR_CUSTOMER', 'WAITING_CUSTOMER'].contains(t['status']?.toString())).length;
    return Scaffold(
      appBar: AppBar(title: const Text('Support')),
      body: Column(children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text('How can we help?', style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w800)),
            const SizedBox(height: 8),
            TextField(
              controller: _search,
              onChanged: (_) => setState(() {}),
              decoration: InputDecoration(
                hintText: 'Search ticket or order number',
                prefixIcon: const Icon(Icons.search_rounded),
                suffixIcon: _search.text.isEmpty ? null : IconButton(icon: const Icon(Icons.close_rounded), onPressed: () { _search.clear(); setState(() {}); }),
                isDense: true,
              ),
            ),
            const SizedBox(height: 8),
            Wrap(spacing: 8, runSpacing: 8, children: [
              ActionChip(label: Text('Active ($openCount)'), avatar: const Icon(Icons.inbox_outlined, size: 16), onPressed: () => setState(() => statusFilter = 'OPEN_ACTIVE')),
              ActionChip(label: Text('Waiting for you ($waitingCount)'), avatar: const Icon(Icons.reply_outlined, size: 16), onPressed: () => setState(() => statusFilter = 'WAITING')),
              ActionChip(label: const Text('New ticket'), avatar: const Icon(Icons.add_rounded, size: 16), onPressed: _newTicket),
            ]),
          ]),
        ),
        Padding(padding: const EdgeInsets.fromLTRB(12, 8, 12, 4), child: _ticketFilterBar()),
        Expanded(child: RefreshIndicator(onRefresh: _load, child: loading
          ? const AccountLoading()
          : error != null
            ? ListView(physics: const AlwaysScrollableScrollPhysics(), children: [AccountEmpty(icon: Icons.support_agent_outlined, title: 'Could not load tickets', message: error!)])
            : visible.isEmpty
              ? ListView(physics: const AlwaysScrollableScrollPhysics(), children: [AccountEmpty(icon: Icons.support_agent_outlined, title: tickets.isEmpty ? 'No support tickets yet' : 'No tickets found', message: tickets.isEmpty ? 'Open a ticket when an order needs help.' : 'Try another search or filter, or create a new ticket.'), Padding(padding: const EdgeInsets.symmetric(horizontal: 20), child: FilledButton.icon(onPressed: _newTicket, icon: const Icon(Icons.add_rounded), label: const Text('Create ticket')))])
              : ListView.separated(
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: const EdgeInsets.fromLTRB(20, 8, 20, 28),
                  itemCount: visible.length + (hasMore ? 1 : 0),
                  separatorBuilder: (_, _) => const SizedBox(height: 10),
                  itemBuilder: (context, index) {
                    if (index >= visible.length) {
                      return Center(child: loadingMore ? const Padding(padding: EdgeInsets.all(12), child: CircularProgressIndicator()) : OutlinedButton(onPressed: _loadMore, child: const Text('Load more')));
                    }
                    final ticket = visible[index];
                    return Appear(delay: (index * 20).clamp(0, 160), child: _SupportTicketCard(ticket: ticket, onOpen: () => _openTicket(ticket['id']?.toString() ?? '')));
                  },
                ))),
      ]),
    );
  }
}

class _SupportTicketCard extends StatelessWidget {
  const _SupportTicketCard({required this.ticket, required this.onOpen});
  final Map<String, dynamic> ticket;
  final VoidCallback onOpen;
  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final number = ticket['ticketNumber']?.toString();
    final subject = ticket['subject']?.toString() ?? 'Support request';
    return Card(child: ListTile(
      contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 8),
      onTap: onOpen,
      leading: Container(width: 40, height: 40, decoration: BoxDecoration(color: const Color(0xFFE8613D).withValues(alpha: 0.1), borderRadius: BorderRadius.circular(12)), child: const Icon(Icons.support_agent_outlined, color: Color(0xFFE8613D))),
      title: Text(number == null ? subject : '$number · $subject', style: theme.textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w800)),
      subtitle: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        const SizedBox(height: 2),
        Text(ticket['orderNumber']?.toString() ?? ticket['category']?.toString() ?? 'General inquiry', style: const TextStyle(fontSize: 12, color: Color(0xFF6B7468), fontWeight: FontWeight.w600)),
        const SizedBox(height: 2),
        Text(ticket['lastMessagePreview']?.toString() ?? 'Updated ${shortDate(ticket['updatedAt']?.toString())}', maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 11, color: Color(0xFF6B7468))),
      ]),
      trailing: StatusPill(label: _statusLabel(ticket['status']?.toString()), color: _supportStatusColor(ticket['status']?.toString())),
    ));
  }
}

class SupportTicketScreen extends StatefulWidget {
  const SupportTicketScreen({super.key, required this.client, required this.ticketId});
  final ApiClient client;
  final String ticketId;
  @override
  State<SupportTicketScreen> createState() => _SupportTicketScreenState();
}

class _SupportTicketScreenState extends State<SupportTicketScreen> {
  Map<String, dynamic>? _ticket;
  List<Map<String, dynamic>> messages = [];
  List<Map<String, dynamic>> attachments = [];
  List<Map<String, dynamic>> events = [];
  bool loading = true;
  bool sending = false;
  bool loadingFullHistory = false;
  bool fullHistory = false;
  String? error;
  String? _sendError;
  final TextEditingController _draft = TextEditingController();
  final List<Map<String, dynamic>> _pendingAttachments = [];
  StreamSubscription<RealtimeEvent>? _realtime;
  Timer? _draftDebounce;

  String get _draftKey => 'support_draft_${widget.ticketId}';

  @override
  void initState() {
    super.initState();
    _restoreDraft();
    _draft.addListener(_scheduleSaveDraft);
    _realtime = widget.client.realtime.events.listen((event) {
      if (!mounted) return;
      if (event.type == RealtimeEventType.reconnected) {
        unawaited(_load(silent: true));
        return;
      }
      if (event.data['ticketId']?.toString() != widget.ticketId) return;
      if (event.type == RealtimeEventType.supportMessageNew) {
        final rawMessage = event.data['message'];
        if (rawMessage is Map) {
          final incoming = Map<String, dynamic>.from(rawMessage);
          if (incoming['isInternal'] == true) return;
          final id = incoming['id']?.toString();
          if (id != null &&
              !messages.any((m) => m['id']?.toString() == id)) {
            setState(() {
              messages = [...messages, incoming];
              final status = event.data['status'];
              if (status is String && _ticket != null) {
                _ticket = {..._ticket!, 'status': status};
              }
              if (_ticket != null && incoming['body'] is String) {
                _ticket = {..._ticket!, 'lastMessagePreview': incoming['body']};
              }
            });
            unawaited(
              widget.client
                  .post('/v1/support/tickets/${widget.ticketId}/read', const {})
                  .catchError((_) => <String, dynamic>{}),
            );
          }
          return;
        }
        unawaited(_load(silent: true));
        return;
      }
      if (event.type == RealtimeEventType.supportTicketUpdated) {
        if (_ticket != null) {
          setState(() {
            final next = Map<String, dynamic>.from(_ticket!);
            for (final field in const ['status', 'priority', 'category', 'subcategory', 'resolutionNote']) {
              if (event.data.containsKey(field) && event.data[field] != null) {
                next[field] = event.data[field];
              }
            }
            _ticket = next;
          });
        }
        return;
      }
      if (event.type == RealtimeEventType.supportTicketRead) {
        if (_ticket != null && event.data['staff'] == true) {
          setState(() {
            final readAt = event.data['readAt']?.toString();
            final readState = asMap(_ticket!['readState']);
            _ticket = {
              ..._ticket!,
              'readState': {...readState, 'staffLastReadAt': ?readAt},
            };
          });
        }
      }
    });
    _load();
  }

  @override
  void dispose() {
    _realtime?.cancel();
    _draftDebounce?.cancel();
    _draft.removeListener(_scheduleSaveDraft);
    _saveDraftNow();
    _draft.dispose();
    super.dispose();
  }

  Future<void> _restoreDraft() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final text = prefs.getString(_draftKey);
      if (!mounted || text == null || text.isEmpty || _draft.text.isNotEmpty) return;
      _draft.text = text;
      _draft.selection = TextSelection.collapsed(offset: _draft.text.length);
    } catch (_) {}
  }

  void _scheduleSaveDraft() {
    _draftDebounce?.cancel();
    _draftDebounce = Timer(const Duration(milliseconds: 400), _saveDraftNow);
  }

  Future<void> _saveDraftNow() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final text = _draft.text;
      if (text.trim().isEmpty) {
        await prefs.remove(_draftKey);
      } else {
        await prefs.setString(_draftKey, text);
      }
    } catch (_) {}
  }

  Future<void> _load({bool silent = false}) async {
    if (!silent) setState(() { loading = true; error = null; });
    try {
      final limit = fullHistory ? '' : '?messageLimit=60';
      final result = asMap(await widget.client.get('/v1/support/tickets/${widget.ticketId}$limit'));
      if (!mounted) return;
      setState(() { _ticket = result; messages = asList(result['messages']); attachments = asList(result['attachments']); events = asList(result['events']); error = null; });
      unawaited(widget.client.post('/v1/support/tickets/${widget.ticketId}/read', const {}).catchError((_) => <String, dynamic>{}));
    } catch (cause) {
      if (mounted && !silent) setState(() => error = cause.toString());
    } finally {
      if (mounted && !silent) setState(() => loading = false);
    }
  }

  Future<void> _loadFullHistory() async {
    setState(() { loadingFullHistory = true; fullHistory = true; });
    await _load();
    if (mounted) setState(() => loadingFullHistory = false);
  }

  Future<void> _pickAttachment() async {
    try {
      final picker = ImagePicker();
      final file = await picker.pickImage(source: ImageSource.gallery, imageQuality: 75, maxWidth: 1600);
      if (file == null) return;
      final bytes = await file.readAsBytes();
      if (bytes.length > 5 * 1024 * 1024) {
        if (mounted) showAccountMessage(context, 'Attachment is too large after compression (max 5MB).');
        return;
      }
      await _uploadAttachment(bytes: bytes, fileName: file.name.isEmpty ? 'image.jpg' : file.name, contentType: _guessContentType(file.name, bytes));
    } catch (cause) {
      if (mounted) showAccountMessage(context, cause.toString());
    }
  }

  String _guessContentType(String name, Uint8List bytes) {
    final lower = name.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.pdf')) return 'application/pdf';
    if (lower.endsWith('.txt')) return 'text/plain';
    if (bytes.length > 3 && bytes[0] == 0xFF && bytes[1] == 0xD8) return 'image/jpeg';
    if (bytes.length > 4 && bytes[0] == 0x89 && bytes[1] == 0x50) return 'image/png';
    return 'image/jpeg';
  }

  Future<void> _uploadAttachment({required Uint8List bytes, required String fileName, required String contentType}) async {
    setState(() { sending = true; _sendError = null; });
    try {
      final result = await widget.client.uploadBytes('/v1/support/attachments', fieldName: 'file', fileName: fileName, bytes: bytes, contentType: contentType);
      if (!mounted) return;
      setState(() => _pendingAttachments.add({...result, '_localBytes': bytes, '_localName': fileName}));
      showAccountMessage(context, 'Attachment added. Send your message to attach it.');
    } catch (cause) {
      if (mounted) setState(() => _sendError = 'Upload failed. Please retry. ${cause.toString()}');
    } finally {
      if (mounted) setState(() => sending = false);
    }
  }

  Future<void> _send() async {
    final body = _draft.text.trim();
    if ((body.isEmpty && _pendingAttachments.isEmpty) || sending) return;
    if (body.isEmpty && _pendingAttachments.isNotEmpty) {
      showAccountMessage(context, 'Add a short message with your attachment.');
      return;
    }
    setState(() { sending = true; _sendError = null; });
    try {
      await widget.client.post('/v1/support/tickets/${widget.ticketId}/messages', {
        'body': body,
        'attachmentIds': _pendingAttachments.map((a) => a['id']).whereType<String>().toList(),
      });
      if (!mounted) return;
      _draft.clear();
      _pendingAttachments.clear();
      await _saveDraftNow();
      await _load(silent: true);
    } catch (cause) {
      if (mounted) setState(() => _sendError = 'Message not sent. Tap retry. ${cause.toString()}');
    } finally {
      if (mounted) setState(() => sending = false);
    }
  }

  Future<void> _reopen() async {
    final controller = TextEditingController();
    final ok = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
      title: const Text('Reopen ticket'),
      content: TextField(controller: controller, maxLines: 3, decoration: const InputDecoration(labelText: 'Reason (optional)')),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')), FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Reopen'))],
    ));
    if (ok != true) return;
    try {
      await widget.client.post('/v1/support/tickets/${widget.ticketId}/reopen', {'reason': controller.text.trim().isEmpty ? null : controller.text.trim()});
      await _load(silent: true);
    } catch (cause) {
      if (mounted) showAccountMessage(context, cause.toString());
    } finally {
      controller.dispose();
    }
  }


  Future<void> _openAttachment(Map<String, dynamic> attachment) async {
    final id = attachment['id']?.toString();
    if (id == null) return;
    final contentType = attachment['contentType']?.toString() ?? '';
    final name = attachment['fileName']?.toString() ?? 'Attachment';
    final path = '/v1/support/attachments/$id';
    final url = resolveMediaUrl(path) ?? '${apiBaseUrl.replaceAll(RegExp(r'/+$'), '')}$path';
    if (contentType.startsWith('image/')) {
      await showDialog<void>(
        context: context,
        builder: (_) => Dialog(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              AppBar(
                title: Text(name),
                automaticallyImplyLeading: false,
                actions: [IconButton(onPressed: () => Navigator.pop(context), icon: const Icon(Icons.close))],
              ),
              Flexible(
                child: InteractiveViewer(
                  child: CachedAppImage(
                    url: url,
                    fit: BoxFit.contain,
                    defaultTargetWidth: 1440,
                    httpHeaders: widget.client.mediaHeadersForUrl(url),
                    fallback: const SizedBox(height: 160, child: Center(child: Icon(Icons.broken_image_outlined))),
                  ),
                ),
              ),
            ],
          ),
        ),
      );
      return;
    }
    showDialog<void>(context: context, barrierDismissible: false, builder: (_) => const Center(child: CircularProgressIndicator()));
    try {
      final bytes = await widget.client.getBytes(path);
      if (!mounted) return;
      Navigator.of(context).pop();
      showAccountMessage(context, 'Downloaded $name (${bytes.length} bytes).');
    } catch (cause) {
      if (mounted) { Navigator.of(context).pop(); showAccountMessage(context, cause.toString()); }
    }
  }

  List<Map<String, dynamic>> _messageAttachments(Map<String, dynamic> message) {
    final nested = asList(message['attachments']);
    if (nested.isNotEmpty) return nested;
    final messageId = message['id']?.toString();
    return attachments.where((attachment) => attachment['messageId']?.toString() == messageId).toList();
  }

  Future<void> _rate() async {
    int rating = 5;
    final controller = TextEditingController();
    final ok = await showDialog<bool>(context: context, builder: (ctx) => StatefulBuilder(builder: (ctx, setLocal) => AlertDialog(
      title: const Text('Rate support'),
      content: Column(mainAxisSize: MainAxisSize.min, children: [
        Row(mainAxisAlignment: MainAxisAlignment.center, children: List.generate(5, (i) => IconButton(onPressed: () => setLocal(() => rating = i + 1), icon: Icon(i < rating ? Icons.star_rounded : Icons.star_border_rounded, color: const Color(0xFFE8613D))))),
        TextField(controller: controller, maxLines: 3, decoration: const InputDecoration(labelText: 'Comment (optional)')),
      ]),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancel')), FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Submit'))],
    )));
    if (ok != true) return;
    try {
      await widget.client.post('/v1/support/tickets/${widget.ticketId}/rating', {'rating': rating, 'comment': controller.text.trim().isEmpty ? null : controller.text.trim()});
      if (mounted) showAccountMessage(context, 'Thanks for your feedback.');
      await _load(silent: true);
    } catch (cause) {
      if (mounted) showAccountMessage(context, cause.toString());
    } finally {
      controller.dispose();
    }
  }

  @override
  Widget build(BuildContext context) {
    final ticket = _ticket;
    final canReopen = ticket?['canReopen'] == true;
    final canRate = ticket?['canRate'] == true;
    return Scaffold(
      appBar: AppBar(title: Text(ticket?['ticketNumber']?.toString() ?? ticket?['subject']?.toString() ?? 'Support ticket')),
      body: loading ? const AccountLoading() : error != null ? ListView(children: [AccountEmpty(icon: Icons.support_agent_outlined, title: 'Could not load ticket', message: error!)]) : Column(children: [
        if (ticket != null) Container(width: double.infinity, padding: const EdgeInsets.fromLTRB(20, 14, 20, 10), child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(ticket['subject']?.toString() ?? 'Support request', style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w800)),
          const SizedBox(height: 6),
          Wrap(spacing: 8, runSpacing: 8, children: [
            StatusPill(label: _statusLabel(ticket['status']?.toString()), color: _supportStatusColor(ticket['status']?.toString())),
            StatusPill(label: ticket['priority']?.toString() ?? 'NORMAL', color: _supportPriorityColor(ticket['priority']?.toString())),
            if (ticket['category'] != null) StatusPill(label: _categoryLabel(ticket['category']?.toString()), color: const Color(0xFF4A5D52)),
          ]),
          if (ticket['orderNumber'] != null) Padding(padding: const EdgeInsets.only(top: 6), child: Text('Order ${ticket['orderNumber']}', style: const TextStyle(fontSize: 12, color: Color(0xFF6B7468), fontWeight: FontWeight.w600))),
          if ((ticket['assigneeName']?.toString() ?? '').isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text('Assigned to ${ticket['assigneeName']}', style: const TextStyle(fontSize: 12, color: Color(0xFF6B7468), fontWeight: FontWeight.w600))),
          if ((ticket['resolutionNote']?.toString() ?? '').isNotEmpty) Padding(padding: const EdgeInsets.only(top: 8), child: Text('Resolution: ${ticket['resolutionNote']}', style: const TextStyle(fontSize: 12, color: Color(0xFF2E7D5B)))),
          if (canReopen || canRate) Padding(padding: const EdgeInsets.only(top: 8), child: Wrap(spacing: 8, children: [if (canRate) OutlinedButton.icon(onPressed: _rate, icon: const Icon(Icons.star_outline_rounded), label: const Text('Rate support')), if (canReopen) OutlinedButton.icon(onPressed: _reopen, icon: const Icon(Icons.refresh_rounded), label: const Text('Reopen'))])),
        ])),
        Expanded(child: RefreshIndicator(onRefresh: _load, child: ListView(physics: const AlwaysScrollableScrollPhysics(), padding: const EdgeInsets.fromLTRB(16, 8, 16, 16), children: [
          if (!fullHistory && messages.length >= 60)
            Padding(padding: const EdgeInsets.only(bottom: 8), child: Center(child: loadingFullHistory ? const CircularProgressIndicator() : OutlinedButton(onPressed: _loadFullHistory, child: const Text('Load earlier messages')))),
          if (events.isNotEmpty) ...[
            const Text('Timeline', style: TextStyle(fontWeight: FontWeight.w800)),
            const SizedBox(height: 8),
            ...events.take(6).map((e) => Padding(padding: const EdgeInsets.only(bottom: 6), child: Text('• ${_eventLabel(e)}', style: const TextStyle(fontSize: 12, color: Color(0xFF6B7468))))),
            const Divider(height: 20),
          ],
          if (messages.isEmpty) const Padding(padding: EdgeInsets.only(top: 24), child: Center(child: Text('No replies yet. Send a message and we will respond shortly.')))
          else ...messages.map((message) => _SupportMessageBubble(message: message, mine: isSupportRequesterMessage(message), attachments: _messageAttachments(message), onOpenAttachment: _openAttachment)),
          const SizedBox(height: 12),
        ]))),
        if (_sendError != null) Container(width: double.infinity, padding: const EdgeInsets.fromLTRB(12, 0, 12, 6), child: Row(children: [Expanded(child: Text(_sendError!, style: const TextStyle(color: Colors.red, fontSize: 12))), TextButton(onPressed: sending ? null : _send, child: const Text('Retry'))])),
        if (_pendingAttachments.isNotEmpty) Container(width: double.infinity, padding: const EdgeInsets.fromLTRB(12, 0, 12, 6), child: Wrap(spacing: 8, runSpacing: 8, children: _pendingAttachments.map((a) {
          final bytes = a['_localBytes'];
          return Stack(children: [
            Container(width: 72, height: 72, decoration: BoxDecoration(color: const Color(0xFFF4F1E8), borderRadius: BorderRadius.circular(12), border: Border.all(color: const Color(0xFFD8D1C0))), child: bytes is Uint8List ? ClipRRect(borderRadius: BorderRadius.circular(12), child: Image.memory(bytes, fit: BoxFit.cover)) : const Icon(Icons.attach_file_rounded)),
            Positioned(top: 0, right: 0, child: InkWell(onTap: () => setState(() => _pendingAttachments.removeWhere((x) => x['id'] == a['id'])), child: const CircleAvatar(radius: 10, backgroundColor: Colors.white, child: Icon(Icons.close, size: 14)))),
          ]);
        }).toList())),
        SafeArea(child: Container(padding: const EdgeInsets.fromLTRB(12, 8, 12, 8), child: Row(children: [
          IconButton(onPressed: sending ? null : _pickAttachment, icon: const Icon(Icons.attach_file_rounded)),
          Expanded(child: TextField(controller: _draft, textInputAction: TextInputAction.send, onSubmitted: (_) => _send(), minLines: 1, maxLines: 4, decoration: InputDecoration(hintText: 'Write a message...', border: OutlineInputBorder(borderRadius: BorderRadius.circular(14)), contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12)))),
          const SizedBox(width: 10),
          FilledButton(onPressed: sending ? null : _send, style: FilledButton.styleFrom(backgroundColor: const Color(0xFFE8613D)), child: sending ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white)) : const Icon(Icons.send_rounded)),
        ]))),
      ]),
    );
  }
}

class _SupportMessageBubble extends StatelessWidget {
  const _SupportMessageBubble({required this.message, required this.mine, required this.attachments, this.onOpenAttachment});
  final Map<String, dynamic> message;
  final bool mine;
  final List<Map<String, dynamic>> attachments;
  final void Function(Map<String, dynamic> attachment)? onOpenAttachment;
  @override
  Widget build(BuildContext context) {
    return Align(alignment: mine ? Alignment.centerRight : Alignment.centerLeft, child: Container(
      margin: const EdgeInsets.symmetric(vertical: 4), padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10), constraints: const BoxConstraints(maxWidth: 320),
      decoration: BoxDecoration(color: mine ? const Color(0xFFE8613D) : const Color(0xFFF0EAD9), borderRadius: BorderRadius.circular(16)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(message['body']?.toString() ?? '', style: TextStyle(color: mine ? Colors.white : const Color(0xFF20261F), fontSize: 13, height: 1.35)),
        if (attachments.isNotEmpty) ...[
          const SizedBox(height: 8),
          ...attachments.map((a) => InkWell(onTap: () => onOpenAttachment?.call(a), child: Padding(padding: const EdgeInsets.only(top: 2), child: Row(mainAxisSize: MainAxisSize.min, children: [Icon((a['contentType']?.toString() ?? '').startsWith('image/') ? Icons.image_outlined : Icons.attach_file_rounded, size: 14, color: mine ? Colors.white70 : const Color(0xFF6B7468)), const SizedBox(width: 4), Flexible(child: Text(a['fileName']?.toString() ?? 'Attachment', style: TextStyle(fontSize: 11, color: mine ? Colors.white70 : const Color(0xFF6B7468), decoration: TextDecoration.underline)))])))),
        ],
        const SizedBox(height: 4),
        Text(shortDate(message['createdAt']?.toString()), style: TextStyle(fontSize: 10, color: mine ? Colors.white70 : const Color(0xFF6B7468))),
      ]),
    ));
  }
}
class SupportNewTicketScreen extends StatefulWidget {
  const SupportNewTicketScreen({super.key, required this.client, required this.orderId, this.orderNumber, this.initialCategory, this.initialSubject});
  final ApiClient client;
  final String? orderId;
  final String? orderNumber;
  final String? initialCategory;
  final String? initialSubject;
  @override
  State<SupportNewTicketScreen> createState() => _SupportNewTicketScreenState();
}

class _SupportNewTicketScreenState extends State<SupportNewTicketScreen> {
  final _subjectController = TextEditingController();
  final _messageController = TextEditingController();
  final ImagePicker _picker = ImagePicker();
  List<Map<String, dynamic>> _categories = [];
  List<Map<String, dynamic>> _faqs = [];
  String _category = 'ORDER_ISSUE';
  String? _subcategory;
  String _priority = 'NORMAL';
  bool _saving = false;
  bool _loadingMeta = true;
  String? _error;
  final List<Map<String, dynamic>> _attachments = [];
  Timer? _draftDebounce;
  String get _draftKey => 'support_new_ticket_draft_${widget.orderId ?? 'general'}';

  @override
  void initState() {
    super.initState();
    _category = widget.initialCategory ?? (widget.orderId != null ? 'ORDER_ISSUE' : 'ORDER_ISSUE');
    _subjectController.text = widget.initialSubject ?? (widget.orderNumber != null ? 'Help with order ${widget.orderNumber}' : '');
    _subjectController.addListener(_scheduleSaveDraft);
    _messageController.addListener(_scheduleSaveDraft);
    _restoreDraft();
    _loadMeta();
  }

  @override
  void dispose() { _draftDebounce?.cancel(); _subjectController.removeListener(_scheduleSaveDraft); _messageController.removeListener(_scheduleSaveDraft); _saveDraftNow(); _subjectController.dispose(); _messageController.dispose(); super.dispose(); }

  Future<void> _restoreDraft() async {
    try {
      final prefs = await SharedPreferences.getInstance();
      final raw = prefs.getString(_draftKey); if (raw == null || raw.isEmpty) return;
      final map = asMap(jsonDecode(raw)); if (!mounted) return;
      if (_subjectController.text.trim().isEmpty) _subjectController.text = (map['subject'] ?? '').toString();
      if (_messageController.text.trim().isEmpty) _messageController.text = (map['message'] ?? '').toString();
      setState(() { _category = (map['category'] ?? _category).toString(); _subcategory = (map['subcategory'] as String?); _priority = (map['priority'] ?? _priority).toString(); });
    } catch (_) {}
  }
  void _scheduleSaveDraft() { _draftDebounce?.cancel(); _draftDebounce = Timer(const Duration(milliseconds: 400), _saveDraftNow); }
  Future<void> _saveDraftNow() async {
    try { final prefs = await SharedPreferences.getInstance();
      final payload = {'subject': _subjectController.text, 'message': _messageController.text, 'category': _category, 'subcategory': _subcategory, 'priority': _priority};
      final has = _subjectController.text.trim().isNotEmpty || _messageController.text.trim().isNotEmpty;
      if (!has) { await prefs.remove(_draftKey); } else { await prefs.setString(_draftKey, jsonEncode(payload)); }
    } catch (_) {}
  }

  Future<void> _loadMeta() async {
    try {
      final result = asMap(await widget.client.get('/v1/support/categories'));
      if (!mounted) return;
      final cats = asList(result['categories']);
      setState(() {
        _categories = cats;
        _faqs = asList(result['faqs']);
        if (_categories.isNotEmpty && !_categories.any((c) => c['code'] == _category)) _category = _categories.first['code']?.toString() ?? _category;
        _subcategory = null;
        _loadingMeta = false;
      });
    } catch (_) {
      if (mounted) setState(() { _loadingMeta = false; _categories = _fallbackCategories(); _faqs = []; });
    }
  }

  List<Map<String, dynamic>> _categorySubs() {
    final match = _categories.where((c) => c['code'] == _category).cast<Map<String, dynamic>?>().firstWhere((c) => c != null, orElse: () => null);
    return asList(match?['subcategories']).map((e) => asMap(e)).toList();
  }

  List<Map<String, dynamic>> _visibleFaqs() {
    final list = _faqs.where((f) => f['category'] == _category).toList();
    return (list.isEmpty ? _faqs : list).take(4).toList();
  }

  Future<void> _pickAttachment() async {
    try {
      final file = await _picker.pickImage(source: ImageSource.gallery, imageQuality: 75, maxWidth: 1600);
      if (file == null) return;
      final bytes = await file.readAsBytes();
      if (bytes.length > 5 * 1024 * 1024) { if (mounted) showAccountMessage(context, 'Attachment is too large after compression (max 5MB).'); return; }
      final name = file.name.isEmpty ? 'image.jpg' : file.name;
      final lower = name.toLowerCase();
      final type = lower.endsWith('.png') ? 'image/png' : lower.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
      setState(() => _saving = true);
      final uploaded = await widget.client.uploadBytes('/v1/support/attachments', fieldName: 'file', fileName: name, bytes: bytes, contentType: type);
      if (mounted) setState(() { _attachments.add(uploaded); _saving = false; });
    } catch (cause) {
      if (mounted) setState(() { _saving = false; _error = cause.toString(); });
    }
  }

  Future<void> _create() async {
    final subject = _subjectController.text.trim();
    final message = _messageController.text.trim();
    if (subject.length < 3 || subject.length > 160) { setState(() => _error = 'Subject must be 3–160 characters.'); return; }
    if (message.isEmpty || message.length > 4000) { setState(() => _error = 'Message must be 1–4000 characters.'); return; }
    setState(() { _saving = true; _error = null; });
    try {
      final result = asMap(await widget.client.post('/v1/support/tickets', {
        'subject': subject,
        'category': _category,
        'subcategory': _subcategory,
        'orderId': widget.orderId,
        'priority': _priority,
        'message': message,
        'attachmentIds': _attachments.map((a) => a['id']).whereType<String>().toList(),
      }));
      if (!mounted) return;
      final ticketId = result['id']?.toString();
      if (ticketId == null || ticketId.isEmpty) { setState(() => _error = 'Ticket was not created.'); return; }
      Navigator.of(context).pop<String>(ticketId);
    } catch (cause) {
      if (mounted) setState(() => _error = cause.toString());
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final subs = _categorySubs();
    final faqs = _visibleFaqs();
    return Scaffold(
      appBar: AppBar(title: const Text('New support ticket')),
      body: ListView(padding: const EdgeInsets.fromLTRB(20, 16, 20, 32), children: [
        if (widget.orderNumber != null) Padding(padding: const EdgeInsets.only(bottom: 12), child: StatusPill(label: 'Order ${widget.orderNumber}', color: const Color(0xFF0B6E99))),
        TextField(controller: _subjectController, decoration: const InputDecoration(labelText: 'Subject', hintText: 'What is this about? (3–160 characters)')),
        const SizedBox(height: 12),
        DropdownButtonFormField<String>(
          initialValue: _category,
          decoration: const InputDecoration(labelText: 'Category'),
          items: (_categories.isEmpty ? _fallbackCategories() : _categories).map((c) => DropdownMenuItem<String>(value: c['code']?.toString(), child: Text(c['label']?.toString() ?? c['code']?.toString() ?? 'Category'))).toList(),
          onChanged: _loadingMeta ? null : (value) => setState(() { _category = value ?? _category; _subcategory = null; }),
        ),
        if (subs.isNotEmpty) ...[
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            initialValue: _subcategory,
            decoration: const InputDecoration(labelText: 'Subcategory (optional)'),
            items: [const DropdownMenuItem<String>(value: null, child: Text('Select subcategory')), ...subs.map((s) => DropdownMenuItem<String>(value: s['code']?.toString(), child: Text(s['label']?.toString() ?? s['code']?.toString() ?? '')))],
            onChanged: (value) => setState(() => _subcategory = value),
          ),
        ],
        const SizedBox(height: 12),
        DropdownButtonFormField<String>(initialValue: _priority, decoration: const InputDecoration(labelText: 'Priority'), items: const [DropdownMenuItem(value: 'LOW', child: Text('Low')), DropdownMenuItem(value: 'NORMAL', child: Text('Normal')), DropdownMenuItem(value: 'HIGH', child: Text('High')), DropdownMenuItem(value: 'URGENT', child: Text('Urgent'))], onChanged: (value) => setState(() => _priority = value ?? _priority)),
        const SizedBox(height: 12),
        TextField(controller: _messageController, maxLines: 6, maxLength: 4000, decoration: const InputDecoration(labelText: 'Message', hintText: 'Describe the issue or question (1–4000 characters)')),
        const SizedBox(height: 8),
        Row(children: [OutlinedButton.icon(onPressed: _saving ? null : _pickAttachment, icon: const Icon(Icons.attach_file_rounded), label: const Text('Add photo')), const SizedBox(width: 10), Expanded(child: Text(_attachments.isEmpty ? 'Optional image (JPG/PNG/WebP), up to 5MB.' : '${_attachments.length} attachment(s) ready', style: const TextStyle(fontSize: 12, color: Color(0xFF6B7468))))]),
        if (_attachments.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 8), child: Wrap(spacing: 6, runSpacing: 6, children: _attachments.map((a) => InputChip(label: Text(a['fileName']?.toString() ?? 'Attachment'), onDeleted: _saving ? null : () => setState(() => _attachments.removeWhere((x) => x['id'] == a['id'])))).toList())),
        if (faqs.isNotEmpty) ...[
          const SizedBox(height: 18),
          Text('Helpful answers', style: Theme.of(context).textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w800)),
          const SizedBox(height: 6),
          ...faqs.map((faq) => Card(margin: const EdgeInsets.only(bottom: 8), child: ExpansionTile(tilePadding: const EdgeInsets.symmetric(horizontal: 12), childrenPadding: const EdgeInsets.fromLTRB(12, 0, 12, 12), title: Text(faq['question']?.toString() ?? '', style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w700)), children: [Align(alignment: Alignment.centerLeft, child: Text(faq['answer']?.toString() ?? '', style: const TextStyle(fontSize: 12, color: Color(0xFF5F6A60))))] ))),
        ],
        if (_error != null) ...[const SizedBox(height: 12), Text(_error!, style: const TextStyle(color: Color(0xFFA63A32), fontSize: 13))],
        const SizedBox(height: 20),
        FilledButton(onPressed: _saving ? null : _create, child: _saving ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Submit ticket')),
      ]),
    );
  }
}

List<Map<String, dynamic>> _fallbackCategories() => const [
  {'code': 'ORDER_ISSUE', 'label': 'Order issue', 'subcategories': []},
  {'code': 'PAYMENT_ISSUE', 'label': 'Payment issue', 'subcategories': []},
  {'code': 'DELIVERY_ISSUE', 'label': 'Delivery issue', 'subcategories': []},
  {'code': 'REFUND_REQUEST', 'label': 'Refund request', 'subcategories': []},
  {'code': 'ACCOUNT_ISSUE', 'label': 'Account issue', 'subcategories': []},
  {'code': 'MERCHANT_ISSUE', 'label': 'Merchant issue', 'subcategories': []},
  {'code': 'OTHER', 'label': 'Other', 'subcategories': []},
];

bool isSupportRequesterMessage(Map<String, dynamic> message) {
  final role = message['senderRole']?.toString().toLowerCase();
  return role == 'requester' || role == 'customer';
}

String _statusLabel(String? status) => switch (status) {
  'ASSIGNED' => 'Assigned',
  'OPEN' => 'Open',
  'IN_PROGRESS' => 'In progress',
  'WAITING_CUSTOMER' => 'Waiting for you',
  'WAITING_FOR_CUSTOMER' => 'Waiting for you',
  'WAITING_MERCHANT' => 'Waiting for merchant',
  'WAITING_COURIER' => 'Waiting for courier',
  'WAITING_THIRD_PARTY' => 'Waiting for reply',
  'RESOLVED' => 'Resolved',
  'CLOSED' => 'Closed',
  'CANCELLED' => 'Cancelled',
  'REOPENED' => 'Reopened',
  'ESCALATED' => 'Escalated',
  _ => status ?? 'Open',
};

String _categoryLabel(String? code) => switch (code?.toUpperCase()) {
  'ORDER_ISSUE' => 'Order',
  'PAYMENT_ISSUE' => 'Payment',
  'DELIVERY_ISSUE' => 'Delivery',
  'REFUND_REQUEST' => 'Refund',
  'ACCOUNT_ISSUE' => 'Account',
  'MERCHANT_ISSUE' => 'Merchant',
  'OTHER' => 'Other',
  _ => code ?? 'Support',
};

String _eventLabel(Map<String, dynamic> event) {
  final type = event['eventType']?.toString() ?? 'update';
  final at = shortDate(event['createdAt']?.toString());
  return switch (type) {
    'CREATED' => 'Ticket created · $at',
    'MESSAGE_ADDED' => 'Message added · $at',
    'STATUS_CHANGED' => 'Status changed · $at',
    'ASSIGNED' => 'Assigned to support · $at',
    'ESCALATED' => 'Escalated · $at',
    'REOPENED' => 'Reopened · $at',
    'RATED' => 'Rated by customer · $at',
    _ => '${label(type)} · $at',
  };
}

Color _supportStatusColor(String? status) {
  switch (status) {
    case 'OPEN': return const Color(0xFFE8613D);
    case 'ASSIGNED':
    case 'IN_PROGRESS':
    case 'WAITING_MERCHANT':
    case 'WAITING_COURIER':
    case 'WAITING_THIRD_PARTY':
    case 'WAITING_FOR_SUPPORT': return const Color(0xFF0B6E99);
    case 'WAITING_CUSTOMER':
    case 'WAITING_FOR_CUSTOMER': return const Color(0xFFB26A00);
    case 'RESOLVED': return const Color(0xFF2E7D5B);
    case 'ESCALATED': return const Color(0xFFA63A32);
    case 'CLOSED': return const Color(0xFF6B7468);
    case 'CANCELLED': return const Color(0xFF6B7468);
    case 'REOPENED': return const Color(0xFFE8613D);
    default: return const Color(0xFF6B7468);
  }
}

Color _supportPriorityColor(String? priority) {
  switch (priority) {
    case 'CRITICAL':
    case 'URGENT': return const Color(0xFFA63A32);
    case 'HIGH': return const Color(0xFFB26A00);
    case 'NORMAL': return const Color(0xFF4A5D52);
    case 'LOW': return const Color(0xFF6B7468);
    default: return const Color(0xFF6B7468);
  }
}



import 'dart:async';
import 'dart:typed_data';
import 'dart:io';

import 'package:audioplayers/audioplayers.dart';
import 'package:flutter/material.dart';
import 'package:file_picker/file_picker.dart';
import 'package:image_picker/image_picker.dart';
import 'package:path_provider/path_provider.dart';
import 'package:record/record.dart';
import 'package:url_launcher/url_launcher.dart';

import 'app_realtime.dart';
import 'main.dart';

class CourierOrderChatSheet extends StatefulWidget {
  const CourierOrderChatSheet({super.key, required this.client, required this.orderId, required this.orderNumber, this.onSmsFallback});
  final ApiClient client;
  final String orderId;
  final String orderNumber;
  final Future<void> Function()? onSmsFallback;
  @override
  State<CourierOrderChatSheet> createState() => _CourierOrderChatSheetState();
}

class _CourierOrderChatSheetState extends State<CourierOrderChatSheet> {
  final TextEditingController _input = TextEditingController();
  final ScrollController _scroll = ScrollController();
  final List<Map<String, dynamic>> _messages = [];
  final Map<String, Map<String, dynamic>> _members = {};
  String? _conversationId;
  String? _error;
  bool _loading = true;
  bool _sending = false;
  bool _uploading = false;
  double _uploadProgress = 0;
  bool _recording = false;
  Duration _recordDuration = Duration.zero;
  Timer? _recordTimer;
  StreamSubscription<CourierRealtimeEvent>? _realtime;
  final AudioRecorder _recorder = AudioRecorder();
  final AudioPlayer _player = AudioPlayer();
  String? _playingUrl;
  bool _playing = false;
  Duration _pos = Duration.zero;
  Duration _dur = Duration.zero;

  String? get _currentUserId => asMap(widget.client.session?.user)['id']?.toString();

  @override
  void initState() {
    super.initState();
    _player.onPositionChanged.listen((p) { if (mounted) setState(() => _pos = p); });
    _player.onDurationChanged.listen((d) { if (mounted) setState(() => _dur = d); });
    _player.onPlayerStateChanged.listen((s) { if (mounted) setState(() => _playing = s == PlayerState.playing); });
    _realtime = widget.client.realtime.events.listen((event) {
      if (!mounted) return;
      if (event.type == CourierRealtimeEventType.reconnected && _conversationId != null) {
        unawaited(_loadMessages(silent: true));
        return;
      }
      if (event.data['conversationId']?.toString() != _conversationId) return;
      if (event.type == CourierRealtimeEventType.messageNew) {
        final raw = event.data['message'];
        if (raw is Map) {
          final incoming = Map<String, dynamic>.from(raw);
          final id = incoming['id']?.toString();
          final idx = id == null ? -1 : _messages.indexWhere((m) => m['id']?.toString() == id);
          setState(() {
            if (idx >= 0) { _messages[idx] = {..._messages[idx], ...incoming}; } else { _messages.add(incoming); }
            _error = null;
          });
          if (idx < 0) _scrollToLatest();
          if (incoming['senderUserId']?.toString() != _currentUserId && _conversationId != null) {
            unawaited(widget.client.post('/v1/conversations/$_conversationId/read', const {}).catchError((_) => null));
          }
        } else {
          unawaited(_loadMessages(silent: true));
        }
      } else if (event.type == CourierRealtimeEventType.messageRead || event.type == CourierRealtimeEventType.messageDelivered) {
        final isRead = event.type == CourierRealtimeEventType.messageRead;
        final actor = event.data['userId']?.toString();
        final atRaw = event.data[isRead ? 'readAt' : 'deliveredAt']?.toString();
        final at = DateTime.tryParse(atRaw ?? '');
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
    });
    unawaited(_open());
  }

  @override
  void dispose() {
    _recordTimer?.cancel();
    _realtime?.cancel();
    _player.dispose();
    _recorder.dispose();
    _input.dispose();
    _scroll.dispose();
    super.dispose();
  }

  String _friendlyError(Object error) {
    if (error is ApiException) {
      final msg = error.message.trim();
      final lower = msg.toLowerCase();
      if (error.statusCode == 401) return 'Your session expired. Please sign in again.';
      if (error.statusCode == 403) return msg.isEmpty ? 'You do not have access to this chat.' : msg;
      if (error.statusCode == 404) return msg.isEmpty ? 'This conversation was not found.' : msg;
      if (error.statusCode == 408 || lower.contains('timed out')) return 'Connection timed out. Please try again.';
      if (lower.contains('socket') || lower.contains('network') || lower.contains('connection')) return 'Network problem. Check your connection and try again.';
      if (msg.isNotEmpty && !lower.contains('something went wrong')) return msg;
      if (error.statusCode >= 500) return 'Server error (${error.statusCode}). Please try again.';
      return 'Could not complete this action (${error.statusCode}).';
    }
    final text = error.toString().replaceFirst('ApiException(', '').replaceFirst('Exception: ', '').trim();
    if (text.isEmpty) return 'Something went wrong. Please try again.';
    return text;
  }

  Future<void> _open() async {
    try {
      final conversation = asMap(await widget.client.post('/v1/conversations/orders/${widget.orderId}?channel=courier', const {}));
      final id = conversation['id']?.toString();
      if (id == null || id.isEmpty) throw ApiException('Conversation is not available yet.', 0);
      for (final member in asList(conversation['members'])) {
        final userId = member['userId']?.toString();
        if (userId != null) _members[userId] = member;
      }
      _conversationId = id;
      await _loadMessages();
      await widget.client.post('/v1/conversations/$id/delivered', const {}).catchError((_) => null);
      await widget.client.post('/v1/conversations/$id/read', const {}).catchError((_) => null);
    } catch (cause) {
      if (mounted) setState(() => _error = _friendlyError(cause));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _loadMessages({bool silent = false}) async {
    final id = _conversationId;
    if (id == null) return;
    try {
      final result = asMap(await widget.client.get('/v1/conversations/$id/messages?limit=100'));
      final items = asList(result['items']).map(asMap).toList();
      if (!mounted) return;
      setState(() {
        _messages..clear()..addAll(items);
        _error = null;
      });
      _scrollToLatest();
      if (!silent) {
        unawaited(widget.client.post('/v1/conversations/$id/read', const {}).catchError((_) => null));
      }
    } catch (cause) {
      if (mounted && !silent) setState(() => _error = _friendlyError(cause));
    }
  }

  void _scrollToLatest() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!_scroll.hasClients) return;
      _scroll.animateTo(0, duration: const Duration(milliseconds: 180), curve: Curves.easeOut);
    });
  }

  Future<void> _send({String? text, List<Map<String, dynamic>> attachments = const []}) async {
    final id = _conversationId;
    final body = (text ?? _input.text).trim();
    if (id == null || _sending) return;
    if (body.isEmpty && attachments.isEmpty) return;
    setState(() => _sending = true);
    if (text == null) _input.clear();
    final tempId = 'local-${DateTime.now().microsecondsSinceEpoch}';
    final optimistic = <String, dynamic>{
      'id': tempId, 'senderUserId': _currentUserId, 'body': body.isEmpty ? (attachments.isNotEmpty ? 'Attachment' : '') : body,
      'attachments': attachments, 'createdAt': DateTime.now().toIso8601String(), 'status': 'sending',
    };
    setState(() { _messages.add(optimistic); _error = null; });
    _scrollToLatest();
    try {
      final sent = asMap(await widget.client.post('/v1/conversations/$id/messages', {'body': body, 'attachments': attachments}));
      final sentId = sent['id']?.toString();
      if (mounted) {
        setState(() {
          final idx = _messages.indexWhere((m) => m['id'] == tempId);
          final next = {...optimistic, 'id': sentId ?? tempId, 'createdAt': sent['createdAt']?.toString() ?? optimistic['createdAt'], 'status': sent['status']?.toString() ?? 'sent', 'attachments': asList(sent['attachments']).isNotEmpty ? asList(sent['attachments']) : attachments};
          if (idx >= 0) _messages[idx] = next; else _messages.add(next);
        });
      }
    } catch (cause) {
      if (mounted) {
        setState(() {
          _messages.removeWhere((m) => m['id'] == tempId);
          _error = _friendlyError(cause);
          if (text == null && body.isNotEmpty) _input.text = body;
        });
      }
    } finally {
      if (mounted) setState(() => _sending = false);
    }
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
    if (_uploading || _sending) return;
    final picked = await ImagePicker().pickImage(source: ImageSource.gallery, imageQuality: 85);
    if (picked == null) return;
    await _uploadAndSend(fileName: picked.name, bytes: await picked.readAsBytes(), contentType: _guessContentType(picked.name, fallback: 'image/jpeg'));
  }

  Future<void> _pickAndSendFile() async {
    if (_uploading || _sending) return;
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
      await _send(text: '', attachments: [{'storageKey': storageKey, 'contentType': contentType, 'sizeBytes': bytes.length, 'fileName': fileName}]);
    } catch (cause) {
      if (!mounted) return;
      final msg = _friendlyError(cause);
      setState(() => _error = msg);
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg), action: SnackBarAction(label: 'Retry', onPressed: () => unawaited(_uploadAndSend(fileName: fileName, bytes: bytes, contentType: contentType)))));
    } finally {
      if (mounted) setState(() { _uploading = false; _uploadProgress = 0; });
    }
  }

  Future<void> _toggleRecord() async {
    if (_recording) { await _stopAndSendVoice(); } else { await _startRecord(); }
  }

  Future<void> _startRecord() async {
    if (_uploading || _sending) return;
    try {
      final ok = await _recorder.hasPermission();
      if (!ok) { if (mounted) ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Microphone permission is required to record voice.'))); return; }
      final dir = await getTemporaryDirectory();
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
    final file = File(path);
    if (!await file.exists()) return;
    final bytes = await file.readAsBytes();
    await _uploadAndSend(fileName: 'voice_${DateTime.now().millisecondsSinceEpoch}.m4a', bytes: bytes, contentType: 'audio/mp4');
    try { await file.delete(); } catch (_) {}
    if (mounted) setState(() => _recordDuration = Duration.zero);
  }

  String _fmt(Duration d) { final m = d.inMinutes.remainder(60).toString().padLeft(2, '0'); final s = d.inSeconds.remainder(60).toString().padLeft(2, '0'); return '$m:$s'; }

  String _fmtTime(String? raw) {
    if (raw == null || raw.isEmpty) return '';
    final dt = DateTime.tryParse(raw)?.toLocal();
    if (dt == null) return '';
    final h = dt.hour % 12 == 0 ? 12 : dt.hour % 12;
    final m = dt.minute.toString().padLeft(2, '0');
    final ampm = dt.hour >= 12 ? 'PM' : 'AM';
    return '$h:$m $ampm';
  }

  final Map<String, Uint8List> _audioBytesCache = {};

  Future<void> _openAttachment(String url, String fileName) async {
    try {
      final uri = Uri.parse(url);
      final path = uri.hasScheme ? uri.path + (uri.hasQuery ? '?${uri.query}' : '') : url;
      final bytes = await widget.client.getBytes(path.startsWith('/api/') ? path.substring(4) : (path.startsWith('/') ? path : '/$path'));
      final dir = await getTemporaryDirectory();
      final safeName = fileName.replaceAll(RegExp(r'[\\/:*?"<>|]'), '_');
      final file = File('${dir.path}/$safeName');
      await file.writeAsBytes(bytes, flush: true);
      final opened = await launchUrl(Uri.file(file.path), mode: LaunchMode.externalApplication);
      if (!opened && mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Downloaded $safeName. Open it from your files.')));
      }
    } catch (cause) {
      if (!mounted) return;
      final msg = _friendlyError(cause);
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg), action: SnackBarAction(label: 'Retry', onPressed: () => unawaited(_openAttachment(url, fileName)))));
    }
  }

  Future<void> _toggleAudio(String url) async {
    if (_playingUrl == url && _playing) { await _player.pause(); return; }
    if (_playingUrl == url) { await _player.resume(); return; }
    try {
      await _player.stop();
      setState(() { _playingUrl = url; _pos = Duration.zero; _dur = Duration.zero; _error = null; });
      var bytes = _audioBytesCache[url];
      if (bytes == null) {
        final uri = Uri.parse(url);
        final path = uri.hasScheme ? uri.path + (uri.hasQuery ? '?${uri.query}' : '') : url;
        bytes = await widget.client.getBytes(path.startsWith('/api/') ? path.substring(4) : (path.startsWith('/') ? path : '/$path'));
        _audioBytesCache[url] = bytes;
      }
      await _player.play(BytesSource(bytes));
    } catch (cause) {
      if (!mounted) return;
      final msg = _friendlyError(cause);
      setState(() => _error = msg);
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(msg)));
    }
  }

  String _senderName(Map<String, dynamic> message) {
    final userId = message['senderUserId']?.toString();
    if (userId != null && userId == _currentUserId) return 'You';
    final member = _members[userId];
    final name = member?['displayName']?.toString().trim();
    if (name != null && name.isNotEmpty) return name;
    final role = member?['role']?.toString();
    if (role == 'customer') return 'Customer';
    if (role == 'merchant') return 'Merchant';
    return 'Participant';
  }

  Widget _statusIcon(Map<String, dynamic> message, bool mine, ColorScheme scheme) {
    if (!mine) return const SizedBox.shrink();
    final status = message['status']?.toString() ?? 'sent';
    IconData icon; Color color;
    switch (status) {
      case 'sending': icon = Icons.schedule_rounded; color = scheme.onPrimaryContainer.withValues(alpha: 0.7); break;
      case 'read': icon = Icons.done_all_rounded; color = Colors.lightBlueAccent; break;
      case 'delivered': icon = Icons.done_all_rounded; color = scheme.onPrimaryContainer.withValues(alpha: 0.8); break;
      default: icon = Icons.done_rounded; color = scheme.onPrimaryContainer.withValues(alpha: 0.8);
    }
    return Padding(padding: const EdgeInsets.only(left: 4), child: Icon(icon, size: 14, color: color));
  }

  Widget _attachmentView(Map<String, dynamic> message, Map<String, dynamic> attachment, bool mine, ColorScheme scheme) {
    final key = attachment['storageKey']?.toString() ?? '';
    final name = (attachment['fileName']?.toString().trim().isNotEmpty == true) ? attachment['fileName'].toString() : 'Attachment';
    final type = attachment['contentType']?.toString() ?? '';
    final url = key.isEmpty ? '' : (key.startsWith('http') ? key : '$apiBaseUrl/v1/conversations/media/$key');
    final textColor = mine ? scheme.onPrimaryContainer : scheme.onSurface;
    if (type.startsWith('image/')) {
      final headers = widget.client.mediaHeadersForUrl(url);
      return Padding(padding: const EdgeInsets.only(bottom: 6), child: ClipRRect(borderRadius: BorderRadius.circular(10), child: Image.network(url, headers: headers, width: 220, height: 180, fit: BoxFit.cover, errorBuilder: (context, error, stackTrace) => Container(width: 220, height: 120, color: scheme.surfaceContainerHighest, alignment: Alignment.center, child: const Icon(Icons.broken_image_outlined)))));
    }
    if (type.startsWith('audio/')) {
      final isThis = _playingUrl == url;
      final playing = isThis && _playing;
      final pos = isThis ? _pos : Duration.zero;
      final d = (isThis && _dur > Duration.zero) ? _dur : const Duration(seconds: 1);
      final progress = (pos.inMilliseconds / d.inMilliseconds).clamp(0.0, 1.0);
      return Row(mainAxisSize: MainAxisSize.min, children: [
        IconButton(onPressed: url.isEmpty ? null : () => unawaited(_toggleAudio(url)), icon: Icon(playing ? Icons.pause_circle_filled : Icons.play_circle_fill, color: textColor)),
        Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [LinearProgressIndicator(value: progress.toDouble()), const SizedBox(height: 2), Text(isThis ? '${_fmt(pos)} / ${_fmt(_dur)}' : 'Voice message', style: TextStyle(color: textColor, fontSize: 12))])),
      ]);
    }
    return InkWell(
      onTap: url.isEmpty ? null : () => unawaited(_openAttachment(url, name)),
      child: Row(mainAxisSize: MainAxisSize.min, children: [Icon(Icons.attach_file, color: textColor), const SizedBox(width: 8), Flexible(child: Text(name, style: TextStyle(color: textColor, decoration: TextDecoration.underline)))]),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final scheme = theme.colorScheme;
    return SafeArea(
      child: Padding(
        padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
        child: SizedBox(
          height: MediaQuery.sizeOf(context).height * 0.78,
          child: Column(children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(16, 12, 8, 8),
              child: Row(children: [
                Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text('Order chat', style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700)),
                  Text('#${widget.orderNumber} · customer, merchant & courier', style: theme.textTheme.bodySmall?.copyWith(color: scheme.onSurfaceVariant)),
                ])),
                if (widget.onSmsFallback != null) IconButton(tooltip: 'SMS fallback', onPressed: () => unawaited(widget.onSmsFallback!()), icon: const Icon(Icons.sms_outlined)),
                IconButton(tooltip: 'Close', onPressed: () => Navigator.of(context).maybePop(), icon: const Icon(Icons.close)),
              ]),
            ),
            const Divider(height: 1),
            if (_error != null)
              Padding(padding: const EdgeInsets.fromLTRB(16, 8, 16, 0), child: Row(children: [
                Expanded(child: Text(_error!, style: TextStyle(color: scheme.error, fontSize: 13))),
                TextButton(onPressed: _loading ? null : () { setState(() { _loading = true; _error = null; }); unawaited(_open()); }, child: const Text('Retry')),
              ])),
            Expanded(
              child: _loading
                  ? const Center(child: CircularProgressIndicator())
                  : RefreshIndicator(
                      onRefresh: () => _loadMessages(),
                      child: _messages.isEmpty
                          ? ListView(children: [SizedBox(height: 120), Center(child: Text('No messages yet. Say hello 👋', style: TextStyle(color: scheme.onSurfaceVariant)))])
                          : ListView.builder(
                              controller: _scroll,
                              reverse: true,
                              padding: const EdgeInsets.fromLTRB(12, 12, 12, 8),
                              itemCount: _messages.length,
                              itemBuilder: (context, index) {
                                final message = _messages[_messages.length - 1 - index];
                                final mine = message['senderUserId']?.toString() == _currentUserId;
                                final attachments = asList(message['attachments']).map(asMap).toList();
                                final body = message['body']?.toString() ?? '';
                                return Align(
                                  alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
                                  child: Container(
                                    constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width * 0.76),
                                    margin: const EdgeInsets.symmetric(vertical: 4),
                                    padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 9),
                                    decoration: BoxDecoration(
                                      color: mine ? scheme.primaryContainer : scheme.surfaceContainerHighest,
                                      borderRadius: BorderRadius.only(topLeft: const Radius.circular(16), topRight: const Radius.circular(16), bottomLeft: Radius.circular(mine ? 16 : 4), bottomRight: Radius.circular(mine ? 4 : 16)),
                                    ),
                                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                                      if (!mine) Padding(padding: const EdgeInsets.only(bottom: 2), child: Text(_senderName(message), style: TextStyle(fontSize: 11, fontWeight: FontWeight.w700, color: scheme.primary))),
                                      for (final a in attachments) _attachmentView(message, a, mine, scheme),
                                      if (body.isNotEmpty) Text(body, style: TextStyle(color: mine ? scheme.onPrimaryContainer : scheme.onSurface)),
                                      const SizedBox(height: 4),
                                      Row(mainAxisSize: MainAxisSize.min, children: [
                                        Text(_fmtTime(message['createdAt']?.toString()), style: TextStyle(fontSize: 10, color: mine ? scheme.onPrimaryContainer.withValues(alpha: 0.7) : scheme.onSurfaceVariant)),
                                        _statusIcon(message, mine, scheme),
                                      ]),
                                    ]),
                                  ),
                                );
                              },
                            ),
                    ),
            ),
            if (_uploading) Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 6), child: LinearProgressIndicator(value: _uploadProgress > 0 ? _uploadProgress : null)),
            if (_recording) Padding(padding: const EdgeInsets.fromLTRB(16, 0, 16, 6), child: Row(children: [const Icon(Icons.fiber_manual_record, color: Colors.red, size: 16), const SizedBox(width: 8), Expanded(child: Text('Recording ${_fmt(_recordDuration)}')), TextButton(onPressed: _cancelRecord, child: const Text('Cancel'))])),
            Padding(
              padding: const EdgeInsets.fromLTRB(8, 8, 8, 10),
              child: Row(children: [
                IconButton(tooltip: 'Photo', onPressed: (_sending || _uploading || _recording) ? null : _pickAndSendImage, icon: const Icon(Icons.photo_outlined)),
                IconButton(tooltip: 'Video/file', onPressed: (_sending || _uploading || _recording) ? null : _pickAndSendFile, icon: const Icon(Icons.attach_file)),
                Expanded(child: TextField(controller: _input, minLines: 1, maxLines: 4, textInputAction: TextInputAction.send, onSubmitted: (_) => unawaited(_send()), decoration: InputDecoration(hintText: 'Message customer or merchant…', border: OutlineInputBorder(borderRadius: BorderRadius.circular(18)), isDense: true, contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10)))),
                IconButton(tooltip: _recording ? 'Send voice' : 'Record voice', onPressed: (_sending || _uploading) ? null : _toggleRecord, icon: Icon(_recording ? Icons.stop_circle_outlined : Icons.mic_none)),
                IconButton(onPressed: (_sending || _uploading || _recording) ? null : () => unawaited(_send()), icon: _sending ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.send_rounded)),
              ]),
            ),
          ]),
        ),
      ),
    );
  }
}






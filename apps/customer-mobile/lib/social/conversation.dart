part of '../main.dart';

const _socialMessagesPageSize = SocialApiLimits.messagesPageSize;

class _MediaPayload {
  const _MediaPayload({
    required this.kind,
    required this.url,
    required this.name,
    required this.caption,
  });
  final String kind;
  final String url;
  final String name;
  final String caption;
}

class _SocialConversationScreen extends StatefulWidget {
  const _SocialConversationScreen({
    required this.client,
    required this.conversation,
  });
  final ApiClient client;
  final Map<String, dynamic> conversation;

  @override
  State<_SocialConversationScreen> createState() =>
      _SocialConversationScreenState();
}

class _SocialConversationScreenState extends State<_SocialConversationScreen> {
  final input = TextEditingController();
  final _scrollController = ScrollController();
  List<Map<String, dynamic>> messages = [];
  bool loading = true;
  bool loadingOlder = false;
  bool sending = false;
  bool uploadingAttachment = false;
  bool recordingVoice = false;
  double uploadProgress = 0;
  Duration recordDuration = Duration.zero;
  Timer? _recordTimer;
  String? loadError;
  String? nextCursor;
  String status = 'pending';
  StreamSubscription<RealtimeEvent>? _realtimeSub;
  final AudioRecorder _recorder = AudioRecorder();
  final AudioPlayer _audioPlayer = AudioPlayer();
  String? _playingUrl;
  bool _audioPlaying = false;
  Duration _audioPosition = Duration.zero;
  Duration _audioDuration = Duration.zero;
  StreamSubscription<Duration>? _posSub;
  StreamSubscription<Duration>? _durSub;
  StreamSubscription<PlayerState>? _stateSub;
  String get id => widget.conversation['id']?.toString() ?? '';

  @override
  void initState() {
    super.initState();
    status = widget.conversation['status']?.toString() ?? 'pending';
    _scrollController.addListener(_onScroll);
    _posSub = _audioPlayer.onPositionChanged.listen((p) {
      if (mounted) setState(() => _audioPosition = p);
    });
    _durSub = _audioPlayer.onDurationChanged.listen((d) {
      if (mounted) setState(() => _audioDuration = d);
    });
    _stateSub = _audioPlayer.onPlayerStateChanged.listen((s) {
      if (!mounted) return;
      setState(() => _audioPlaying = s == PlayerState.playing);
    });
    _realtimeSub = widget.client.realtime.events.listen((event) {
      final conversationId = event.data['conversationId']?.toString();
      if (conversationId != id) return;
      if (event.type == RealtimeEventType.notificationCreated ||
          event.data['type']?.toString() == 'message.created' ||
          event.data['type']?.toString() == 'message.request.accepted' ||
          event.data['type']?.toString() == 'message.request.declined') {
        unawaited(_load(silent: true));
      }
    });
    unawaited(_load());
  }

  @override
  void dispose() {
    _recordTimer?.cancel();
    _realtimeSub?.cancel();
    _posSub?.cancel();
    _durSub?.cancel();
    _stateSub?.cancel();
    _audioPlayer.dispose();
    _recorder.dispose();
    _scrollController.removeListener(_onScroll);
    _scrollController.dispose();
    input.dispose();
    super.dispose();
  }

  void _onScroll() {
    if (_scrollController.hasClients && _scrollController.position.pixels <= 72) {
      unawaited(_loadOlder());
    }
  }

  String _friendlyError(Object cause) {
    if (cause is ApiException) {
      final message = cause.message.trim();
      final lower = message.toLowerCase();
      if (cause.statusCode == 401) {
        return 'Your session expired. Please sign in again.';
      }
      if (cause.statusCode == 403) {
        return message.isEmpty
            ? 'You do not have access to this conversation.'
            : message;
      }
      if (cause.statusCode == 404) {
        return message.isEmpty ? 'Conversation not found.' : message;
      }
      final generic = message.isEmpty ||
          lower == 'internal server error' ||
          message == 'Something went wrong. Please try again.' ||
          message == 'Request failed. Please try again.';
      if (!generic) return message;
      return 'Could not load messages. Please try again.';
    }
    final text = cause.toString().toLowerCase();
    if (text.contains('socket') ||
        text.contains('timeout') ||
        text.contains('network') ||
        text.contains('failed host lookup')) {
      return 'No connection. Check your network and try again.';
    }
    final raw = cause.toString().trim();
    if (raw.isNotEmpty && raw != 'Exception') return raw;
    return 'Could not load messages. Please try again.';
  }

  Future<void> _load({bool silent = false}) async {
    if (!silent) {
      setState(() {
        loading = messages.isEmpty;
        loadError = null;
      });
    }
    try {
      final result = asMap(
        await widget.client.get(
          '/v1/social/conversations/$id/messages?limit=$_socialMessagesPageSize',
        ),
      );
      if (!mounted) return;
      setState(() {
        messages = asList(result['items']);
        nextCursor = result['nextCursor']?.toString();
        loading = false;
        loadError = null;
      });
    } catch (cause) {
      if (!mounted) return;
      setState(() {
        loading = false;
        loadError = _friendlyError(cause);
      });
    }
  }

  Future<void> _loadOlder() async {
    if (loading || loadingOlder || loadError != null) return;
    final cursor = nextCursor;
    if (cursor == null || cursor.isEmpty) return;
    setState(() => loadingOlder = true);
    final beforeMax = _scrollController.hasClients ? _scrollController.position.maxScrollExtent : 0.0;
    final beforePixels = _scrollController.hasClients ? _scrollController.position.pixels : 0.0;
    try {
      final result = asMap(
        await widget.client.get(
          '/v1/social/conversations/$id/messages?limit=$_socialMessagesPageSize&cursor=${Uri.encodeQueryComponent(cursor)}',
        ),
      );
      final older = asList(result['items']);
      if (!mounted) return;
      setState(() {
        final existing = messages.map((m) => m['id']?.toString()).toSet();
        final merged = <Map<String, dynamic>>[
          ...older.where((m) => !existing.contains(m['id']?.toString())),
          ...messages,
        ];
        messages = merged;
        nextCursor = result['nextCursor']?.toString();
        loadingOlder = false;
      });
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (!_scrollController.hasClients) return;
        final afterMax = _scrollController.position.maxScrollExtent;
        final delta = afterMax - beforeMax;
        final target = (beforePixels + (delta > 0 ? delta : 0)).clamp(
          _scrollController.position.minScrollExtent,
          _scrollController.position.maxScrollExtent,
        );
        _scrollController.jumpTo(target);
      });
    } catch (cause) {
      if (!mounted) return;
      setState(() => loadingOlder = false);
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(_friendlyError(cause))));
    }
  }

  Future<void> _respond(String decision) async {
    try {
      final result = asMap(
        await widget.client.post('/v1/social/conversations/$id/respond', {
          'decision': decision,
        }),
      );
      if (mounted) {
        setState(() => status = result['status']?.toString() ?? status);
      }
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(_friendlyError(cause))));
      }
    }
  }

  static final RegExp _mediaMarker =
      RegExp(r'^\[\[media:(image|video|audio|file)\]\](\S+)(?:\n([\s\S]*))?$');

  _MediaPayload? _parseMedia(String body) {
    final match = _mediaMarker.firstMatch(body.trim());
    if (match == null) return null;
    final kind = match.group(1)!;
    final raw = match.group(2)!;
    final caption = (match.group(3) ?? '').trim();
    final url = resolveMediaUrl(raw) ?? raw;
    final name = Uri.tryParse(raw)?.pathSegments.isNotEmpty == true
        ? Uri.parse(raw).pathSegments.last
        : 'attachment';
    return _MediaPayload(kind: kind, url: url, name: name, caption: caption);
  }

  Future<void> _sendBody(String body) async {
    await widget.client.post('/v1/social/conversations/$id/messages', {
      'body': body,
    });
  }

  Future<void> _send() async {
    final text = input.text.trim();
    if (text.isEmpty || sending || uploadingAttachment) return;
    setState(() => sending = true);
    try {
      await _sendBody(text);
      input.clear();
      await _load();
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(_friendlyError(cause))));
      }
    } finally {
      if (mounted) setState(() => sending = false);
    }
  }

  Future<void> _pickAndSendPhoto() async {
    if (uploadingAttachment || sending) return;
    final picker = ImagePicker();
    final picked = await picker.pickImage(source: ImageSource.gallery, imageQuality: 85);
    if (picked == null) return;
    await _uploadAndSendFile(
      fileName: picked.name,
      bytes: await picked.readAsBytes(),
      contentType: _guessContentType(picked.name, fallback: 'image/jpeg'),
      kind: 'image',
    );
  }

  Future<void> _pickAndSendVideo() async {
    if (uploadingAttachment || sending) return;
    final picker = ImagePicker();
    final picked = await picker.pickVideo(source: ImageSource.gallery);
    if (picked == null) return;
    await _uploadAndSendFile(
      fileName: picked.name,
      bytes: await picked.readAsBytes(),
      contentType: _guessContentType(picked.name, fallback: 'video/mp4'),
      kind: 'file',
    );
  }

  String _guessContentType(String name, {required String fallback}) {
    final lower = name.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
    if (lower.endsWith('.mp4')) return 'video/mp4';
    if (lower.endsWith('.webm')) return 'video/webm';
    if (lower.endsWith('.m4a')) return 'audio/mp4';
    if (lower.endsWith('.mp3')) return 'audio/mpeg';
    if (lower.endsWith('.wav')) return 'audio/wav';
    if (lower.endsWith('.ogg')) return 'audio/ogg';
    return fallback;
  }

  Future<void> _uploadAndSendFile({
    required String fileName,
    required List<int> bytes,
    required String contentType,
    required String kind,
    String? caption,
  }) async {
    if (mounted) {
      setState(() {
        uploadingAttachment = true;
        uploadProgress = 0;
      });
    }
    try {
      final completed = await widget.client.uploadSocialMediaBytes(
        fileName: fileName,
        bytes: bytes,
        contentType: contentType,
        onProgress: (sent, total) {
          if (!mounted || total <= 0) return;
          setState(() => uploadProgress = sent / total);
        },
      );
      final uploadId = completed['uploadId']?.toString();
      if (uploadId == null || uploadId.isEmpty) {
        throw ApiException('Upload failed. Please try again.', 0);
      }
      final mediaUrl = '/v1/social/media/$uploadId';
      final body = '[[media:$kind]]$mediaUrl${(caption != null && caption.trim().isNotEmpty) ? '\n${caption.trim()}' : ''}';
      await _sendBody(body);
      await _load();
    } catch (cause) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(_friendlyError(cause)),
          action: SnackBarAction(
            label: 'Retry',
            onPressed: () => unawaited(_uploadAndSendFile(
              fileName: fileName,
              bytes: bytes,
              contentType: contentType,
              kind: kind,
              caption: caption,
            )),
          ),
        ),
      );
    } finally {
      if (mounted) {
        setState(() {
          uploadingAttachment = false;
          uploadProgress = 0;
        });
      }
    }
  }

  Future<void> _toggleVoiceRecording() async {
    if (recordingVoice) {
      await _stopAndSendVoice();
    } else {
      await _startVoiceRecording();
    }
  }

  Future<void> _startVoiceRecording() async {
    if (uploadingAttachment || sending) return;
    try {
      final hasPermission = await _recorder.hasPermission();
      if (!hasPermission) {
        if (mounted) {
          ScaffoldMessenger.of(context).showSnackBar(
            const SnackBar(content: Text('Microphone permission is required to record voice messages.')),
          );
        }
        return;
      }
      final dir = await Directory.systemTemp.createTemp('chat_voice_');
      final path = '${dir.path}/voice_${DateTime.now().millisecondsSinceEpoch}.m4a';
      await _recorder.start(
        const RecordConfig(encoder: AudioEncoder.aacLc, bitRate: 128000, sampleRate: 44100),
        path: path,
      );
      _recordTimer?.cancel();
      setState(() {
        recordingVoice = true;
        recordDuration = Duration.zero;
      });
      _recordTimer = Timer.periodic(const Duration(seconds: 1), (_) {
        if (!mounted) return;
        setState(() => recordDuration += const Duration(seconds: 1));
      });
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Could not start recording: $cause')),
        );
      }
    }
  }

  Future<void> _cancelVoiceRecording() async {
    _recordTimer?.cancel();
    try {
      final path = await _recorder.stop();
      if (path != null) {
        final f = File(path);
        if (await f.exists()) await f.delete();
      }
    } catch (_) {}
    if (mounted) {
      setState(() {
        recordingVoice = false;
        recordDuration = Duration.zero;
      });
    }
  }

  Future<void> _stopAndSendVoice() async {
    _recordTimer?.cancel();
    final path = await _recorder.stop();
    if (mounted) {
      setState(() {
        recordingVoice = false;
      });
    }
    if (path == null) return;
    final file = File(path);
    if (!await file.exists()) return;
    final bytes = await file.readAsBytes();
    await _uploadAndSendFile(
      fileName: 'voice_${DateTime.now().millisecondsSinceEpoch}.m4a',
      bytes: bytes,
      contentType: 'audio/mp4',
      kind: 'audio',
      caption: null,
    );
    try {
      await file.delete();
    } catch (_) {}
    if (mounted) setState(() => recordDuration = Duration.zero);
  }

  String _fmtDuration(Duration d) {
    final m = d.inMinutes.remainder(60).toString().padLeft(2, '0');
    final s = d.inSeconds.remainder(60).toString().padLeft(2, '0');
    return '$m:$s';
  }

  Future<void> _toggleAudio(String url) async {
    if (_playingUrl == url && _audioPlaying) {
      await _audioPlayer.pause();
      return;
    }
    if (_playingUrl == url) {
      await _audioPlayer.resume();
      return;
    }
    await _audioPlayer.stop();
    setState(() {
      _playingUrl = url;
      _audioPosition = Duration.zero;
      _audioDuration = Duration.zero;
    });
    await _audioPlayer.play(UrlSource(url));
  }

  Widget _buildMessageBody(Map<String, dynamic> message, {required bool mine}) {
    final body = message['body']?.toString() ?? '';
    final media = _parseMedia(body);
    final textColor = mine ? Colors.white : AppColors.surfaceHigh(context);
    if (media == null) {
      return Text(body, style: TextStyle(color: textColor));
    }
    if (media.kind == 'image') {
      final headers = widget.client.mediaHeadersForUrl(media.url);
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          ClipRRect(
            borderRadius: BorderRadius.circular(10),
            child: CachedAppImage(
              url: media.url,
              httpHeaders: headers,
              width: 220,
              height: 220,
              fit: BoxFit.cover,
            ),
          ),
          if (media.caption.isNotEmpty) ...[
            const SizedBox(height: 6),
            Text(media.caption, style: TextStyle(color: textColor)),
          ],
        ],
      );
    }
    if (media.kind == 'audio') {
      final isThis = _playingUrl == media.url;
      final playing = isThis && _audioPlaying;
      final pos = isThis ? _audioPosition : Duration.zero;
      final dur = isThis && _audioDuration > Duration.zero
          ? _audioDuration
          : const Duration(seconds: 1);
      final progress = (pos.inMilliseconds / dur.inMilliseconds).clamp(0.0, 1.0);
      return Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              IconButton(
                onPressed: () => unawaited(_toggleAudio(media.url)),
                icon: Icon(playing ? Icons.pause_circle_filled : Icons.play_circle_fill, color: textColor),
              ),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    LinearProgressIndicator(value: progress.toDouble()),
                    const SizedBox(height: 4),
                    Text(
                      isThis ? '${_fmtDuration(pos)} / ${_fmtDuration(_audioDuration)}' : 'Voice message',
                      style: TextStyle(color: textColor, fontSize: 12),
                    ),
                  ],
                ),
              ),
            ],
          ),
          if (media.caption.isNotEmpty)
            Text(media.caption, style: TextStyle(color: textColor)),
        ],
      );
    }
    // file/video fallback
    return InkWell(
      onTap: () => unawaited(launchUrl(Uri.parse(media.url), mode: LaunchMode.externalApplication)),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(Icons.attach_file, color: textColor),
          const SizedBox(width: 8),
          Flexible(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(media.name, style: TextStyle(color: textColor, decoration: TextDecoration.underline)),
                Text('Tap to open', style: TextStyle(color: textColor.withValues(alpha: 0.8), fontSize: 12)),
              ],
            ),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(
        widget.conversation['counterpartName']?.toString() ?? 'Conversation',
      ),
      actions: [IconButton(onPressed: _load, icon: Icon(Icons.refresh))],
    ),
    body: Column(
      children: [
        if (status == 'pending' && widget.conversation['createdByMe'] != true)
          Material(
            color: Theme.of(context).colorScheme.primaryContainer,
            child: Padding(
              padding: const EdgeInsets.all(12),
              child: Row(
                children: [
                  const Expanded(
                    child: Text('Message request · accept to reply'),
                  ),
                  TextButton(
                    onPressed: () => _respond('decline'),
                    child: Text('Decline'),
                  ),
                  FilledButton(
                    onPressed: () => _respond('accept'),
                    child: Text('Accept'),
                  ),
                ],
              ),
            ),
          ),
        Expanded(
          child: loading
              ? ConnectingLoader(message: 'Loading messages…', onRetry: _load)
              : loadError != null
              ? Center(
                  child: Padding(
                    padding: const EdgeInsets.all(24),
                    child: Column(
                      mainAxisSize: MainAxisSize.min,
                      children: [
                        Text(loadError!, textAlign: TextAlign.center),
                        const SizedBox(height: 12),
                        FilledButton.tonal(onPressed: _load, child: const Text('Retry')),
                      ],
                    ),
                  ),
                )
              : messages.isEmpty
              ? RefreshIndicator(
                  onRefresh: () => _load(),
                  child: ListView(
                    physics: const AlwaysScrollableScrollPhysics(),
                    children: const [
                      SizedBox(height: 120),
                      Center(child: Text('Start the conversation.')),
                    ],
                  ),
                )
              : RefreshIndicator(
                  onRefresh: () => _load(),
                  child: ListView.builder(
                  controller: _scrollController,
                  physics: const AlwaysScrollableScrollPhysics(),
                  padding: const EdgeInsets.all(12),
                  itemCount: messages.length + (loadingOlder ? 1 : 0),
                  itemBuilder: (_, index) {
                    if (loadingOlder && index == 0) {
                      return const Padding(
                        padding: EdgeInsets.symmetric(vertical: 8),
                        child: Center(child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))),
                      );
                    }
                    final message = messages[loadingOlder ? index - 1 : index];
                    final mine =
                        message['senderUserId']?.toString() ==
                        widget.client.session?.user['id']?.toString();
                    return Align(
                      alignment: mine
                          ? Alignment.centerRight
                          : Alignment.centerLeft,
                      child: Container(
                        margin: const EdgeInsets.symmetric(vertical: 4),
                        padding: const EdgeInsets.symmetric(
                          horizontal: 14,
                          vertical: 10,
                        ),
                        constraints: BoxConstraints(
                          maxWidth: MediaQuery.sizeOf(context).width * .78,
                        ),
                        decoration: BoxDecoration(
                          color: mine
                              ? AppColors.surfaceHigh(context)
                              : AppColors.surfaceLow(context),
                          borderRadius: BorderRadius.circular(18),
                        ),
                        child: _buildMessageBody(message, mine: mine),
                      ),
                    );
                  },
                ),
              ),
        ),
        if (status == 'active' || widget.conversation['createdByMe'] == true)
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(8, 6, 8, 10),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  if (uploadingAttachment)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
                      child: LinearProgressIndicator(value: uploadProgress > 0 ? uploadProgress : null),
                    ),
                  if (recordingVoice)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(8, 0, 8, 6),
                      child: Row(
                        children: [
                          const Icon(Icons.fiber_manual_record, color: Colors.red, size: 16),
                          const SizedBox(width: 8),
                          Expanded(child: Text('Recording ${_fmtDuration(recordDuration)}')),
                          TextButton(onPressed: _cancelVoiceRecording, child: const Text('Cancel')),
                        ],
                      ),
                    ),
                  Row(
                    children: [
                      IconButton(
                        tooltip: 'Photo',
                        onPressed: (sending || uploadingAttachment || recordingVoice) ? null : _pickAndSendPhoto,
                        icon: const Icon(Icons.photo_outlined),
                      ),
                      IconButton(
                        tooltip: 'File',
                        onPressed: (sending || uploadingAttachment || recordingVoice) ? null : _pickAndSendVideo,
                        icon: const Icon(Icons.attach_file),
                      ),
                      Expanded(
                        child: TextField(
                          controller: input,
                          minLines: 1,
                          maxLines: 4,
                          maxLength: 4000,
                          decoration: const InputDecoration(
                            hintText: 'Write a message',
                            counterText: '',
                          ),
                        ),
                      ),
                      IconButton(
                        tooltip: recordingVoice ? 'Send voice' : 'Record voice',
                        onPressed: (sending || uploadingAttachment) ? null : _toggleVoiceRecording,
                        icon: Icon(recordingVoice ? Icons.stop_circle_outlined : Icons.mic_none),
                      ),
                      IconButton(
                        onPressed: (sending || uploadingAttachment || recordingVoice) ? null : _send,
                        icon: sending
                            ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                            : const Icon(Icons.send_rounded),
                      ),
                    ],
                  ),
                ],
              ),
            ),
          ),
      ],
    ),
  );
}

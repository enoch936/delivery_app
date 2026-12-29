part of '../main.dart';

class _PickedSocialMedia {
  const _PickedSocialMedia({
    required this.file,
    required this.contentType,
    required this.sizeBytes,
    required this.sourceContentType,
    this.preparedBytes,
  });
  final XFile file;
  final String contentType;
  final int sizeBytes;
  final String sourceContentType;
  final Uint8List? preparedBytes;
}

class _SocialComposer extends StatefulWidget {
  const _SocialComposer({
    required this.client,
    required this.actors,
    this.communityId,
  });
  final ApiClient client;
  final Map<String, dynamic> actors;
  final String? communityId;

  @override
  State<_SocialComposer> createState() => _SocialComposerState();
}

class _SocialComposerState extends State<_SocialComposer> {
  final body = TextEditingController();
  final picker = ImagePicker();
  final media = <_PickedSocialMedia>[];
  String identity = 'user';
  String visibility = 'public';
  bool busy = false;
  bool loadingTagProducts = false;
  bool recordingAudio = false;
  final AudioRecorder _audioRecorder = AudioRecorder();
  List<Map<String, dynamic>> tagProducts = [];
  String? productId;
  String? progress;
  int _tagProductsRequest = 0;

  @override
  void initState() {
    super.initState();
    unawaited(_loadTagProducts());
  }

  @override
  void dispose() {
    body.dispose();
    unawaited(_audioRecorder.dispose());
    super.dispose();
  }

  List<Map<String, dynamic>> get _identities => [
    {'id': 'user', 'name': 'Post as yourself', 'type': 'user'},
    ...asList(widget.actors['merchants']).map(
      (row) => {
        'id': 'merchant:${row['id']}',
        'name': row['name'],
        'type': 'merchant',
      },
    ),
    ...asList(widget.actors['businesses']).map(
      (row) => {
        'id': 'business:${row['id']}',
        'name': row['name'],
        'type': 'business',
      },
    ),
  ];

  Future<void> _loadTagProducts() async {
    final request = ++_tagProductsRequest;
    if (mounted) setState(() => loadingTagProducts = true);
    try {
      final selected = _identities.firstWhere(
        (row) => row['id'] == identity,
        orElse: () => _identities.first,
      );
      List<Map<String, dynamic>> products;
      if (selected['type'] == 'merchant') {
        final merchantId = identity.substring('merchant:'.length);
        final result = asMap(
          await widget.client.get(
            '/v1/merchants/$merchantId/products?limit=30',
          ),
        );
        products = asList(result['items']);
      } else if (selected['type'] == 'user') {
        final result = asMap(await widget.client.get('/v1/discovery/home'));
        products = [
          ...asList(result['recentlyOrderedProducts']),
          ...asList(result['popularProducts']),
        ];
      } else {
        products = [];
      }
      final seen = <String>{};
      products = products.where((product) {
        final id = product['id']?.toString();
        return id != null && seen.add(id);
      }).toList();
      if (mounted && request == _tagProductsRequest) {
        setState(() {
          tagProducts = products;
          if (!products.any(
            (product) => product['id']?.toString() == productId,
          )) {
            productId = null;
          }
        });
      }
    } catch (_) {
      if (mounted && request == _tagProductsRequest) {
        setState(() => tagProducts = []);
      }
    } finally {
      if (mounted && request == _tagProductsRequest) {
        setState(() => loadingTagProducts = false);
      }
    }
  }

  void _changeIdentity(String? value) {
    setState(() {
      identity = value ?? 'user';
      productId = null;
      tagProducts = [];
    });
    unawaited(_loadTagProducts());
  }

  Future<void> _addImage(ImageSource source) async {
    if (media.length >= 5) return;
    final file = await picker.pickImage(
      source: source,
      imageQuality: 85,
      maxWidth: 1920,
      maxHeight: 1920,
    );
    if (file != null) await _addFile(file, 'image/jpeg');
  }

  Future<void> _addVideo() async {
    if (media.any((entry) => entry.contentType.startsWith('video/'))) return;
    final file = await picker.pickVideo(
      source: ImageSource.gallery,
      maxDuration: const Duration(minutes: 2),
    );
    if (file != null) await _addFile(file, 'video/mp4');
  }

  Future<void> _toggleAudio() async {
    if (recordingAudio) {
      final path = await _audioRecorder.stop();
      if (mounted) setState(() => recordingAudio = false);
      if (path == null) return;
      await _addFile(
        XFile(path, name: 'voice-post.m4a', mimeType: 'audio/mp4'),
        'audio/mp4',
      );
      return;
    }
    if (media.any((entry) => entry.contentType.startsWith('audio/'))) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(
          content: Text('Only one audio attachment can be added.'),
        ),
      );
      return;
    }
    final allowed = await _audioRecorder.hasPermission();
    if (!allowed) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('Microphone permission is needed to record audio.'),
          ),
        );
      }
      return;
    }
    final dir = await Directory.systemTemp.createTemp('social-audio-');
    final path =
        '${dir.path}${Platform.pathSeparator}voice-post-${DateTime.now().millisecondsSinceEpoch}.m4a';
    await _audioRecorder.start(
      const RecordConfig(
        encoder: AudioEncoder.aacLc,
        bitRate: 96000,
        sampleRate: 44100,
      ),
      path: path,
    );
    if (mounted) setState(() => recordingAudio = true);
  }

  Future<void> _cropImage(int index) async {
    final item = media[index];
    if (item.contentType.startsWith('video/')) return;
    final ratio = await showModalBottomSheet<double>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const ListTile(title: Text('Crop image')),
            ListTile(
              leading: Icon(Icons.crop_original_rounded),
              title: Text('Original shape'),
              onTap: () => Navigator.pop(context, 0),
            ),
            ListTile(
              leading: Icon(Icons.crop_square_rounded),
              title: Text('Square'),
              onTap: () => Navigator.pop(context, 1),
            ),
            ListTile(
              leading: Icon(Icons.crop_portrait_rounded),
              title: Text('Portrait 4:5'),
              onTap: () => Navigator.pop(context, 0.8),
            ),
            ListTile(
              leading: Icon(Icons.crop_16_9_rounded),
              title: Text('Landscape 16:9'),
              onTap: () => Navigator.pop(context, 16 / 9),
            ),
          ],
        ),
      ),
    );
    if (ratio == null || !mounted) return;
    if (ratio == 0) {
      final length = await item.file.length();
      setState(() {
        media[index] = _PickedSocialMedia(
          file: item.file,
          contentType: item.sourceContentType,
          sizeBytes: length,
          sourceContentType: item.sourceContentType,
        );
      });
      return;
    }
    try {
      final sourceBytes = await item.file.readAsBytes();
      final source = img.decodeImage(sourceBytes);
      if (source == null) throw const FormatException('Could not read image.');
      final sourceRatio = source.width / source.height;
      final cropWidth = sourceRatio > ratio
          ? (source.height * ratio).round()
          : source.width;
      final cropHeight = sourceRatio > ratio
          ? source.height
          : (source.width / ratio).round();
      final cropped = img.copyCrop(
        source,
        x: (source.width - cropWidth) ~/ 2,
        y: (source.height - cropHeight) ~/ 2,
        width: cropWidth,
        height: cropHeight,
      );
      final bytes = Uint8List.fromList(img.encodeJpg(cropped, quality: 88));
      if (bytes.length > 8 * 1024 * 1024) {
        throw const FormatException('Cropped image must be 8 MB or smaller.');
      }
      setState(() {
        media[index] = _PickedSocialMedia(
          file: item.file,
          contentType: 'image/jpeg',
          sizeBytes: bytes.length,
          sourceContentType: item.sourceContentType,
          preparedBytes: bytes,
        );
      });
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Could not crop this image: $cause')),
        );
      }
    }
  }

  Future<void> _addFile(XFile file, String fallbackType) async {
    final lower = file.name.toLowerCase();
    final type = (file.mimeType?.toLowerCase() ?? fallbackType).trim();
    final isVideo = type.startsWith('video/');
    final isAudio =
        type.startsWith('audio/') ||
        lower.endsWith('.m4a') ||
        lower.endsWith('.mp3') ||
        lower.endsWith('.wav') ||
        lower.endsWith('.ogg');
    final resolvedType = isAudio && !type.startsWith('audio/')
        ? (lower.endsWith('.mp3')
              ? 'audio/mpeg'
              : lower.endsWith('.wav')
              ? 'audio/wav'
              : lower.endsWith('.ogg')
              ? 'audio/ogg'
              : 'audio/mp4')
        : type;
    final maximum = isVideo
        ? 25 * 1024 * 1024
        : isAudio
        ? 10 * 1024 * 1024
        : 8 * 1024 * 1024;
    final length = await file.length();
    if (length < 1 || length > maximum) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(
            content: Text(
              isVideo
                  ? 'Video must be 25 MB or smaller.'
                  : isAudio
                  ? 'Audio must be 10 MB or smaller.'
                  : 'Image must be 8 MB or smaller.',
            ),
          ),
        );
      }
      return;
    }
    if (!{
      'image/jpeg',
      'image/png',
      'image/webp',
      'video/mp4',
      'video/webm',
      'audio/mpeg',
      'audio/mp4',
      'audio/ogg',
      'audio/wav',
      'audio/webm',
    }.contains(resolvedType)) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text(
              'Choose a JPEG, PNG, WebP, MP4, WebM, or audio file.',
            ),
          ),
        );
      }
      return;
    }
    if (mounted) {
      setState(
        () => media.add(
          _PickedSocialMedia(
            file: file,
            contentType: resolvedType,
            sizeBytes: length,
            sourceContentType: resolvedType,
          ),
        ),
      );
    }
  }

  Future<String> _upload(_PickedSocialMedia item, int index) async {
    final bytes = item.preparedBytes ?? await item.file.readAsBytes();
    final fileName = item.preparedBytes == null
        ? item.file.name
        : '${item.file.name.replaceFirst(RegExp(r'\.[^.]+$'), '')}.jpg';
    final started = asMap(
      await widget.client.post('/v1/social/media/uploads', {
        'fileName': fileName,
        'contentType': item.contentType,
        'sizeBytes': bytes.length,
        'checksumSha256': sha256.convert(bytes).toString(),
      }),
    );
    final uploadId = started['uploadId']?.toString() ?? '';
    try {
      const chunkSize = 512 * 1024;
      final total = (bytes.length / chunkSize).ceil();
      for (var chunkIndex = 0; chunkIndex < total; chunkIndex++) {
        final start = chunkIndex * chunkSize;
        final end = min(start + chunkSize, bytes.length);
        final chunk = bytes.sublist(start, end);
        if (mounted) {
          setState(
            () => progress =
                'Uploading media ${index + 1}/${media.length} · ${chunkIndex + 1}/$total',
          );
        }
        await widget.client.put(
          '/v1/social/media/uploads/$uploadId/chunks/$chunkIndex',
          {
            'dataBase64': base64Encode(chunk),
            'checksumSha256': sha256.convert(chunk).toString(),
          },
        );
      }
      await widget.client.post('/v1/social/media/uploads/$uploadId/complete');
      return uploadId;
    } catch (_) {
      try {
        await widget.client.delete('/v1/social/media/uploads/$uploadId');
      } catch (_) {}
      rethrow;
    }
  }

  Future<void> _publish() async {
    final text = body.text.trim();
    if (text.isEmpty && media.isEmpty && productId == null) return;
    if (text.length > 2000) return;
    setState(() {
      busy = true;
      progress = media.isEmpty ? 'Publishing…' : 'Preparing media…';
    });
    try {
      final uploadIds = <String>[];
      for (var index = 0; index < media.length; index++) {
        uploadIds.add(await _upload(media[index], index));
      }
      final selected = _identities.firstWhere(
        (row) => row['id'] == identity,
        orElse: () => _identities.first,
      );
      final route = selected['type'] == 'merchant'
          ? '/v1/social/merchants/${identity.substring('merchant:'.length)}/posts'
          : selected['type'] == 'business'
          ? '/v1/social/businesses/${identity.substring('business:'.length)}/posts'
          : '/v1/social/posts';
      await widget.client.post(route, {
        'body': text,
        'visibility': visibility,
        if (productId != null) 'productId': productId,
        if (uploadIds.isNotEmpty) 'mediaUploadIds': uploadIds,
        if (widget.communityId != null) 'communityId': widget.communityId,
      });
      if (mounted) Navigator.pop(context, true);
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    } finally {
      if (mounted) {
        setState(() {
          busy = false;
          progress = null;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.fromLTRB(
      18,
      12,
      18,
      MediaQuery.viewInsetsOf(context).bottom + 20,
    ),
    child: SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Share an update',
            style: Theme.of(context).textTheme.titleLarge
                ?.copyWith(fontWeight: FontWeight.w800),
          ),
          SizedBox(height: 12),
          DropdownButtonFormField<String>(
            initialValue: identity,
            decoration: const InputDecoration(labelText: 'Publish as'),
            items: _identities
                .map(
                  (row) => DropdownMenuItem(
                    value: row['id'] as String,
                    child: Text(row['name']?.toString() ?? 'Account'),
                  ),
                )
                .toList(),
            onChanged: busy ? null : _changeIdentity,
          ),
          SizedBox(height: 10),
          Wrap(
            spacing: 8,
            children: [
              OutlinedButton.icon(
                onPressed: busy || media.length >= 5
                    ? null
                    : () => _addImage(ImageSource.camera),
                icon: Icon(Icons.camera_alt_outlined),
                label: Text('Take photo'),
              ),
              OutlinedButton.icon(
                onPressed: busy || media.length >= 5
                    ? null
                    : () => _addImage(ImageSource.gallery),
                icon: Icon(Icons.add_photo_alternate_outlined),
                label: Text('Choose from gallery'),
              ),
              OutlinedButton.icon(
                onPressed:
                    busy ||
                        media.length >= 5 ||
                        media.any(
                          (entry) => entry.contentType.startsWith('video/'),
                        )
                    ? null
                    : _addVideo,
                icon: Icon(Icons.video_library_outlined),
                label: Text('Video'),
              ),
              OutlinedButton.icon(
                onPressed:
                    busy ||
                        media.length >= 5 ||
                        media.any(
                          (entry) => entry.contentType.startsWith('audio/'),
                        )
                    ? null
                    : _toggleAudio,
                icon: Icon(
                  recordingAudio
                      ? Icons.stop_circle_outlined
                      : Icons.mic_none_rounded,
                ),
                label: Text(recordingAudio ? 'Stop' : 'Audio'),
              ),
            ],
          ),
          SizedBox(height: 12),
          TextField(
            controller: body,
            maxLength: 2000,
            maxLines: 5,
            minLines: 3,
            decoration: const InputDecoration(
              hintText: 'Write a post…',
              border: OutlineInputBorder(),
            ),
          ),
          DropdownButtonFormField<String>(
            initialValue: visibility,
            decoration: const InputDecoration(
              labelText: 'Who can see this post',
            ),
            items: const [
              DropdownMenuItem(value: 'public', child: Text('Public')),
              DropdownMenuItem(
                value: 'followers',
                child: Text('Followers only'),
              ),
              DropdownMenuItem(value: 'private', child: Text('Only me')),
            ],
            onChanged: busy
                ? null
                : (value) => setState(() => visibility = value ?? 'public'),
          ),
          if (loadingTagProducts)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 8),
              child: LinearProgressIndicator(),
            )
          else if (tagProducts.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 10),
              child: DropdownButtonFormField<String?>(
                initialValue: productId,
                decoration: const InputDecoration(
                  labelText: 'Tag a product (optional)',
                  prefixIcon: Icon(Icons.shopping_bag_outlined),
                ),
                items: [
                  const DropdownMenuItem<String?>(
                    value: null,
                    child: Text('No product tag'),
                  ),
                  ...tagProducts.map(
                    (product) => DropdownMenuItem<String?>(
                      value: product['id']?.toString(),
                      child: Text(
                        product['displayName']?.toString() ?? 'Product',
                        maxLines: 1,
                        overflow: TextOverflow.ellipsis,
                      ),
                    ),
                  ),
                ],
                onChanged: busy
                    ? null
                    : (value) => setState(() => productId = value),
              ),
            )
          else
            const Padding(
              padding: EdgeInsets.only(top: 8),
              child: Text('No products are available to tag right now.'),
            ),
          if (media.isNotEmpty) ...[
            SizedBox(height: 10),
            SizedBox(
              height: 92,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: media.length,
                separatorBuilder: (_, _) => SizedBox(width: 8),
                itemBuilder: (context, index) {
                  final item = media[index];
                  final isVideo = item.contentType.startsWith('video/');
                  final isAudio = item.contentType.startsWith('audio/');
                  return Stack(
                    children: [
                      ClipRRect(
                        borderRadius: BorderRadius.circular(12),
                        child: Container(
                          width: 92,
                          height: 92,
                          color: AppColors.surfaceLow(context),
                          child: isVideo
                              ? Icon(
                                  Icons.videocam_rounded,
                                  color: AppColors.muted(context),
                                )
                              : isAudio
                              ? Column(
                                  mainAxisAlignment: MainAxisAlignment.center,
                                  children: [
                                    Icon(
                                      Icons.graphic_eq_rounded,
                                      color: AppColors.primary(context),
                                    ),
                                    SizedBox(height: 4),
                                    Text(
                                      'Audio',
                                      style: TextStyle(fontSize: 11),
                                    ),
                                  ],
                                )
                              : (item.preparedBytes != null
                                    ? Image.memory(
                                        item.preparedBytes!,
                                        fit: BoxFit.cover,
                                      )
                                    : FutureBuilder<Uint8List>(
                                        future: item.file.readAsBytes(),
                                        builder: (context, snapshot) =>
                                            snapshot.hasData
                                            ? Image.memory(
                                                snapshot.data!,
                                                fit: BoxFit.cover,
                                              )
                                            : Icon(
                                                Icons.image_outlined,
                                                color: AppColors.muted(context),
                                              ),
                                      )),
                        ),
                      ),
                      Positioned(
                        right: 2,
                        top: 2,
                        child: InkWell(
                          onTap: busy
                              ? null
                              : () => setState(() => media.removeAt(index)),
                          child: CircleAvatar(
                            radius: 12,
                            backgroundColor: AppColors.scrim(
                              context,
                              opacity: 0.8,
                            ),
                            child: Icon(
                              Icons.close,
                              size: 14,
                              color: Colors.white,
                            ),
                          ),
                        ),
                      ),
                      if (!isVideo)
                        Positioned(
                          left: 4,
                          bottom: 4,
                          child: InkWell(
                            onTap: busy ? null : () => _cropImage(index),
                            child: Container(
                              padding: const EdgeInsets.symmetric(
                                horizontal: 6,
                                vertical: 2,
                              ),
                              decoration: BoxDecoration(
                                color: AppColors.scrim(context, opacity: 0.8),
                                borderRadius: BorderRadius.circular(8),
                              ),
                              child: Text(
                                item.preparedBytes == null ? 'Crop' : 'Edit',
                                style: TextStyle(
                                  color: Colors.white,
                                  fontSize: 10,
                                  fontWeight: FontWeight.w700,
                                ),
                              ),
                            ),
                          ),
                        ),
                    ],
                  );
                },
              ),
            ),
          ],
          if (progress != null)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 8),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    progress!,
                    style: TextStyle(color: AppColors.muted(context)),
                  ),
                  SizedBox(height: 6),
                  const LinearProgressIndicator(minHeight: 4),
                ],
              ),
            ),
          SizedBox(height: 8),
          SizedBox(
            width: double.infinity,
            child: FilledButton.icon(
              onPressed: busy ? null : _publish,
              icon: Icon(Icons.send_rounded),
              label: Text(busy ? 'Publishing…' : 'Publish'),
            ),
          ),
        ],
      ),
    ),
  );
}

class SocialComposerPage extends StatefulWidget {
  const SocialComposerPage({super.key, required this.client, this.communityId});
  final ApiClient client;
  final String? communityId;

  @override
  State<SocialComposerPage> createState() => _SocialComposerPageState();
}

class _SocialComposerPageState extends State<SocialComposerPage> {
  Map<String, dynamic> actors = {};
  String? error;
  bool loading = true;

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load() async {
    try {
      final result = asMap(await widget.client.get('/v1/social/actors/me'));
      if (mounted) setState(() => actors = result);
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text('Create a post')),
    body: loading
        ? ConnectingLoader(message: 'Preparing post…', onRetry: _load)
        : error != null
        ? Center(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Text(error!),
            ),
          )
        : SafeArea(
            child: _SocialComposer(
              client: widget.client,
              actors: actors,
              communityId: widget.communityId,
            ),
          ),
  );
}

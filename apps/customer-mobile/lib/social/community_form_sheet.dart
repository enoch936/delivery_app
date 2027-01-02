part of '../main.dart';

class CommunityFormSheet extends StatefulWidget {
  const CommunityFormSheet({
    super.key,
    required this.client,
    this.initialCommunity,
    this.merchantId,
    this.businessAccountId,
    this.initialCatalog,
  });

  final ApiClient client;
  final Map<String, dynamic>? initialCommunity;
  final String? merchantId;
  final String? businessAccountId;
  final String? initialCatalog;

  static Future<Map<String, dynamic>?> show(
    BuildContext context, {
    required ApiClient client,
    Map<String, dynamic>? initialCommunity,
    String? merchantId,
    String? businessAccountId,
    String? initialCatalog,
  }) {
    return showModalBottomSheet<Map<String, dynamic>?>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => CommunityFormSheet(
        client: client,
        initialCommunity: initialCommunity,
        merchantId: merchantId,
        businessAccountId: businessAccountId,
        initialCatalog: initialCatalog,
      ),
    );
  }

  @override
  State<CommunityFormSheet> createState() => _CommunityFormSheetState();
}

class _CommunityFormSheetState extends State<CommunityFormSheet> {
  late final TextEditingController _name;
  late final TextEditingController _slug;
  late final TextEditingController _description;
  late final TextEditingController _rules;
  late final TextEditingController _avatarUrl;
  late final TextEditingController _coverUrl;
  Timer? _slugTimer;
  int _slugGeneration = 0;
  int _catalogGeneration = 0;

  bool _slugEdited = false;
  String? _slugStatus;
  bool _slugChecking = false;
  String _communityType = 'group';
  String _visibility = 'public';
  bool _joinRequiresApproval = false;
  String? _catalog;
  List<DiscoverCatalogOption> _catalogs = const [];
  bool _catalogLoading = true;
  String? _catalogError;
  bool _submitting = false;
  bool _uploadingAvatar = false;
  bool _uploadingCover = false;
  String? _error;

  bool get _isEdit => widget.initialCommunity != null;

  bool get _canEdit {
    final community = widget.initialCommunity;
    if (community == null) return true;
    if (community['isOwner'] == true || community['canManage'] == true) {
      return true;
    }
    final role = community['memberRole']?.toString().toLowerCase();
    if (role == 'owner' || role == 'admin') return true;
    final myId = widget.client.session?.user['id']?.toString();
    return myId != null && community['ownerUserId']?.toString() == myId;
  }

  @override
  void initState() {
    super.initState();
    final initial = widget.initialCommunity ?? const <String, dynamic>{};
    _name = TextEditingController(text: initial['name']?.toString() ?? '');
    _description = TextEditingController(
      text: initial['description']?.toString() ?? '',
    );
    _rules = TextEditingController(text: initial['rules']?.toString() ?? '');
    _avatarUrl = TextEditingController(
      text: initial['avatarUrl']?.toString() ?? '',
    );
    _coverUrl = TextEditingController(
      text: initial['coverUrl']?.toString() ?? '',
    );
    _slugEdited = _isEdit;
    _slug = TextEditingController(text: initial['slug']?.toString() ?? '');
    if (!_isEdit) {
      _slug.text = _slugify(_name.text);
    }
    _communityType = initial['communityType']?.toString() == 'channel'
        ? 'channel'
        : 'group';
    _visibility = initial['visibility']?.toString() == 'private'
        ? 'private'
        : 'public';
    _joinRequiresApproval =
        initial['joinRequiresApproval'] == true || _visibility == 'private';
    _catalog = initial['catalog']?.toString();
    _name.addListener(_onNameChanged);
    _slug.addListener(_onSlugChanged);
    _avatarUrl.addListener(_onMediaUrlChanged);
    _coverUrl.addListener(_onMediaUrlChanged);
    unawaited(_loadCatalogs());
    if (_slug.text.isNotEmpty) unawaited(_checkSlug(_slug.text));
  }

  @override
  void dispose() {
    _slugTimer?.cancel();
    _name.removeListener(_onNameChanged);
    _slug.removeListener(_onSlugChanged);
    _avatarUrl.removeListener(_onMediaUrlChanged);
    _coverUrl.removeListener(_onMediaUrlChanged);
    _name.dispose();
    _slug.dispose();
    _description.dispose();
    _rules.dispose();
    _avatarUrl.dispose();
    _coverUrl.dispose();
    super.dispose();
  }

  void _onMediaUrlChanged() {
    if (mounted) setState(() {});
  }

  String _slugify(String value) {
    final cleaned = value
        .toLowerCase()
        .replaceAll(RegExp(r'[^a-z0-9]+'), '-')
        .replaceAll(RegExp(r'^-+|-+$'), '');
    if (cleaned.length <= 60) return cleaned;
    final trimmed = cleaned.substring(0, 60).replaceAll(RegExp(r'-+$'), '');
    return trimmed;
  }

  void _onNameChanged() {
    if (!_slugEdited) {
      _slug.value = TextEditingValue(
        text: _slugify(_name.text),
        selection: TextSelection.collapsed(offset: _slugify(_name.text).length),
      );
    }
  }

  void _onSlugChanged() {
    _slugTimer?.cancel();
    final slug = _slug.text.trim();
    if (slug.isEmpty) {
      if (mounted) setState(() => _slugStatus = null);
      return;
    }
    _slugTimer = Timer(const Duration(milliseconds: 400), () {
      unawaited(_checkSlug(slug));
    });
  }

  Future<void> _checkSlug(String raw) async {
    final slug = raw.trim().toLowerCase();
    if (slug.isEmpty || !RegExp(r'^[a-z0-9][a-z0-9-]{2,59}$').hasMatch(slug)) {
      if (mounted) setState(() => _slugStatus = null);
      return;
    }
    final generation = ++_slugGeneration;
    if (mounted) setState(() => _slugChecking = true);
    try {
      final result = asMap(
        await widget.client.get(
          '/v1/social/communities?q=${Uri.encodeQueryComponent(slug)}&limit=5',
        ),
      );
      if (!mounted || generation != _slugGeneration) return;
      final currentId = widget.initialCommunity?['id']?.toString();
      final taken = asList(result['items']).any((item) {
        final row = asMap(item);
        return row['slug']?.toString() == slug &&
            (currentId == null || row['id']?.toString() != currentId);
      });
      if (mounted) {
        setState(() {
          _slugChecking = false;
          _slugStatus = taken ? 'taken' : 'available';
        });
      }
    } catch (_) {
      if (!mounted || generation != _slugGeneration) return;
      if (mounted) {
        setState(() {
          _slugChecking = false;
          _slugStatus = null;
        });
      }
    }
  }

  Future<void> _loadCatalogs() async {
    final generation = ++_catalogGeneration;
    if (mounted) {
      setState(() {
        _catalogLoading = true;
        _catalogError = null;
      });
    }
    try {
      final result = asMap(await widget.client.get('/v1/catalog-categories'));
      if (!mounted || generation != _catalogGeneration) return;
      final catalogs = <DiscoverCatalogOption>[];
      final slugs = <String>{};
      for (final raw in asList(result['items'])) {
        final row = asMap(raw);
        final slug = row['slug']?.toString().trim() ?? '';
        if (slug.isEmpty || !slugs.add(slug)) continue;
        final name =
            (row['displayName'] ?? row['display_name'])?.toString().trim() ??
            '';
        catalogs.add(
          DiscoverCatalogOption(
            slug: slug,
            displayName: name.isEmpty ? slug : name,
          ),
        );
      }
      final preferred =
          widget.initialCatalog ??
          widget.initialCommunity?['catalog']?.toString();
      String? selected;
      if (preferred != null && catalogs.any((item) => item.slug == preferred)) {
        selected = preferred;
      } else if (catalogs.isNotEmpty) {
        selected = catalogs.first.slug;
      }
      if (mounted) {
        setState(() {
          _catalogs = catalogs;
          _catalog = selected;
          _catalogLoading = false;
        });
      }
    } catch (cause) {
      if (!mounted || generation != _catalogGeneration) return;
      if (mounted) {
        setState(() {
          _catalogLoading = false;
          _catalogError = cause.toString();
        });
      }
    }
  }

  String? _guessContentType(String name) {
    final lower = name.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    return 'image/jpeg';
  }

  Future<void> _pickAndUpload(bool isAvatar) async {
    final l10n = AppLocalizations.of(context);
    final file = await ImagePicker().pickImage(
      source: ImageSource.gallery,
      maxWidth: isAvatar ? 1024 : 1800,
      imageQuality: 85,
    );
    if (file == null || !mounted) return;
    final bytes = await file.readAsBytes();
    if (!mounted) return;
    final contentType = file.mimeType ?? _guessContentType(file.name);
    if (bytes.isEmpty || bytes.length > 8 * 1024 * 1024) {
      setState(() => _error = l10n.communityImageTooLarge);
      return;
    }
    if (!const {
      'image/jpeg',
      'image/png',
      'image/webp',
    }.contains(contentType)) {
      setState(() => _error = l10n.communityImageTypeError);
      return;
    }
    if (mounted) {
      setState(() {
        _error = null;
        if (isAvatar) {
          _uploadingAvatar = true;
        } else {
          _uploadingCover = true;
        }
      });
    }
    try {
      final uploaded = asMap(
        await widget.client.uploadBytes(
          '/v1/communities/media',
          fieldName: 'file',
          fileName: file.name,
          bytes: bytes,
          contentType: contentType ?? 'image/jpeg',
        ),
      );
      final url =
          (uploaded['url'] ??
                  uploaded['secureUrl'] ??
                  uploaded['imageUrl'] ??
                  uploaded['mediaUrl'])
              ?.toString();
      if (url == null || url.isEmpty) {
        throw StateError(l10n.communityUploadFailed);
      }
      if (!mounted) return;
      setState(() {
        if (isAvatar) {
          _avatarUrl.text = url;
        } else {
          _coverUrl.text = url;
        }
      });
    } catch (cause) {
      if (!mounted) return;
      final message =
          _friendlyRequestError(cause, l10n.communityUploadFailed);
      setState(() => _error = message);
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(message)));
    } finally {
      if (mounted) {
        setState(() {
          _uploadingAvatar = false;
          _uploadingCover = false;
        });
      }
    }
  }

  Future<void> _submit() async {
    if (_submitting) return;
    final l10n = AppLocalizations.of(context);
    final name = _name.text.trim();
    final description = _description.text.trim();
    if (name.isEmpty) {
      setState(() => _error = l10n.communityNameRequired);
      return;
    }
    if (description.isEmpty || description.length > 1200) {
      setState(() => _error = l10n.communityDescriptionRequired);
      return;
    }
    final slug = _slug.text.trim().toLowerCase();
    if (_slugEdited &&
        !_isEdit &&
        slug.isNotEmpty &&
        !RegExp(r'^[a-z0-9][a-z0-9-]{2,59}$').hasMatch(slug)) {
      setState(() => _error = l10n.communitySlugInvalid);
      return;
    }
    setState(() {
      _submitting = true;
      _error = null;
    });
    final body = <String, dynamic>{
      'name': name,
      'description': description,
      'visibility': _visibility,
      'communityType': _communityType,
      'joinRequiresApproval': _joinRequiresApproval,
      'rules': _rules.text.trim(),
      if (_catalog != null && _catalog!.isNotEmpty) 'catalog': _catalog,
      'avatarUrl': _avatarUrl.text.trim().isEmpty
          ? null
          : _avatarUrl.text.trim(),
      'coverUrl': _coverUrl.text.trim().isEmpty ? null : _coverUrl.text.trim(),
    };
    if (!_isEdit) {
      body.remove('avatarUrl');
      body.remove('coverUrl');
      if (_avatarUrl.text.trim().isNotEmpty) {
        body['avatarUrl'] = _avatarUrl.text.trim();
      }
      if (_coverUrl.text.trim().isNotEmpty) {
        body['coverUrl'] = _coverUrl.text.trim();
      }
      if (_slugEdited && slug.isNotEmpty) body['slug'] = slug;
      if (widget.merchantId != null) body['merchantId'] = widget.merchantId;
      if (widget.businessAccountId != null) {
        body['businessAccountId'] = widget.businessAccountId;
      }
    }
    try {
      final result = _isEdit
          ? asMap(
              await widget.client.patch(
                '/v1/communities/${widget.initialCommunity!['id']}',
                body,
              ),
            )
          : asMap(await widget.client.post('/v1/social/communities', body));
      if (!mounted) return;
      Navigator.of(context)
          .pop(_isEdit ? {...?widget.initialCommunity, ...result} : result);
    } catch (cause) {
      if (!mounted) return;
      final message = _friendlyRequestError(cause, 'Could not save this community');
      setState(() {
        _submitting = false;
        _error = message;
      });
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(message)));
    }
  }

  Widget _segment<T>({
    required String key,
    required T value,
    required T groupValue,
    required String label,
    required ValueChanged<T> onChanged,
  }) {
    final selected = value == groupValue;
    return Semantics(
      button: true,
      selected: selected,
      label: label,
      child: ConstrainedBox(
        constraints: const BoxConstraints(minHeight: 48),
        child: ChoiceChip(
          key: ValueKey(key),
          label: Text(label),
          selected: selected,
          showCheckmark: false,
          onSelected: (_) => onChanged(value),
        ),
      ),
    );
  }

  Widget _imageField({
    required Key key,
    required String label,
    required String? url,
    required TextEditingController controller,
    required bool uploading,
    required VoidCallback onUpload,
    required VoidCallback onClear,
  }) {
    final l10n = AppLocalizations.of(context);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(label, style: Theme.of(context).textTheme.titleSmall),
        SizedBox(height: 8),
        Row(
          children: [
            Container(
              width: 64,
              height: 64,
              clipBehavior: Clip.antiAlias,
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(14),
                color: Theme.of(context).colorScheme.surfaceContainerHighest,
              ),
              child: AppNetworkImage(
                url: resolveMediaUrl(url),
                fallback: Icon(
                  label == l10n.communityAvatar
                      ? Icons.groups_outlined
                      : Icons.image_outlined,
                ),
              ),
            ),
            SizedBox(width: 12),
            Expanded(
              child: Column(
                children: [
                  SizedBox(
                    width: double.infinity,
                    child: OutlinedButton.icon(
                      key: key,
                      onPressed: uploading ? null : onUpload,
                      icon: uploading
                          ? const SizedBox.square(
                              dimension: 18,
                              child: CircularProgressIndicator(strokeWidth: 2),
                            )
                          : Icon(Icons.upload_rounded),
                      label: Text(
                        uploading
                            ? l10n.communityUploading
                            : l10n.communityUploadImage,
                      ),
                    ),
                  ),
                  if (url != null && url.trim().isNotEmpty)
                    Align(
                      alignment: Alignment.centerLeft,
                      child: TextButton.icon(
                        onPressed: uploading ? null : onClear,
                        icon: Icon(Icons.close_rounded, size: 18),
                        label: Text(l10n.communityRemoveImage),
                      ),
                    ),
                ],
              ),
            ),
          ],
        ),
        SizedBox(height: 6),
        TextField(
          controller: controller,
          keyboardType: TextInputType.url,
          decoration: InputDecoration(
            labelText: l10n.communityImageUrlHint,
            isDense: true,
          ),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final theme = Theme.of(context);
    if (!_canEdit) {
      return Material(
        child: SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  l10n.communityReadOnly,
                  textAlign: TextAlign.center,
                  style: theme.textTheme.titleMedium,
                ),
                SizedBox(height: 12),
                FilledButton(
                  onPressed: () => Navigator.of(context).pop(),
                  child: Text(l10n.communityCancel),
                ),
              ],
            ),
          ),
        ),
      );
    }
    return Material(
      child: SafeArea(
        child: Padding(
          padding: EdgeInsets.fromLTRB(
            20,
            12,
            20,
            MediaQuery.viewInsetsOf(context).bottom + 20,
          ),
          child: SingleChildScrollView(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(
                  _isEdit ? l10n.communityEditTitle : l10n.communityCreateTitle,
                  style: theme.textTheme.headlineSmall,
                ),
                SizedBox(height: 16),
                TextField(
                  key: const ValueKey('community-form-name'),
                  controller: _name,
                  maxLength: 80,
                  decoration: InputDecoration(labelText: l10n.communityName),
                ),
                SizedBox(height: 4),
                Row(
                  crossAxisAlignment: CrossAxisAlignment.center,
                  children: [
                    Expanded(
                      child: TextField(
                        key: const ValueKey('community-form-slug'),
                        controller: _slug,
                        maxLength: 60,
                        enabled: !_isEdit,
                        onChanged: (_) => _slugEdited = true,
                        decoration: InputDecoration(
                          labelText: l10n.communitySlug,
                          helperText: _isEdit
                              ? null
                              : l10n.communitySlugAutoHint,
                        ),
                      ),
                    ),
                    if (!_isEdit) ...[
                      SizedBox(width: 8),
                      IconButton(
                        key: const ValueKey('community-form-slug-regenerate'),
                        tooltip: l10n.communitySlugRegenerate,
                        onPressed: () {
                          _slugEdited = false;
                          _onNameChanged();
                          unawaited(_checkSlug(_slug.text));
                        },
                        icon: Icon(Icons.autorenew_rounded),
                      ),
                    ],
                  ],
                ),
                if (_slugChecking)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 4),
                    child: Text(
                      l10n.communitySlugChecking,
                      style: theme.textTheme.bodySmall,
                    ),
                  )
                else if (_slugStatus == 'available')
                  Padding(
                    padding: const EdgeInsets.only(bottom: 4),
                    child: Text(
                      l10n.communitySlugAvailable,
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: Colors.green,
                      ),
                    ),
                  )
                else if (_slugStatus == 'taken')
                  Padding(
                    padding: const EdgeInsets.only(bottom: 4),
                    child: Text(
                      l10n.communitySlugTaken,
                      style: theme.textTheme.bodySmall?.copyWith(
                        color: theme.colorScheme.error,
                      ),
                    ),
                  ),
                SizedBox(height: 8),
                TextField(
                  key: const ValueKey('community-form-description'),
                  controller: _description,
                  maxLength: 1200,
                  maxLines: 4,
                  decoration: InputDecoration(
                    labelText: l10n.communityDescription,
                    hintText: l10n.communityDescriptionHint,
                  ),
                ),
                SizedBox(height: 8),
                Text(
                  l10n.communityTypeLabel,
                  style: theme.textTheme.titleSmall,
                ),
                SizedBox(height: 6),
                Wrap(
                  spacing: 8,
                  children: [
                    _segment<String>(
                      key: 'community-form-type-group',
                      value: 'group',
                      groupValue: _communityType,
                      label: l10n.communityGroup,
                      onChanged: (value) =>
                          setState(() => _communityType = value),
                    ),
                    _segment<String>(
                      key: 'community-form-type-channel',
                      value: 'channel',
                      groupValue: _communityType,
                      label: l10n.communityChannel,
                      onChanged: (value) =>
                          setState(() => _communityType = value),
                    ),
                  ],
                ),
                SizedBox(height: 4),
                Text(
                  _communityType == 'channel'
                      ? l10n.communityTypeChannelHint
                      : l10n.communityTypeGroupHint,
                  style: theme.textTheme.bodySmall,
                ),
                SizedBox(height: 12),
                Text(l10n.communityCatalog, style: theme.textTheme.titleSmall),
                SizedBox(height: 6),
                if (_catalogLoading)
                  SkeletonBox(width: double.infinity, height: 48)
                else if (_catalogError != null)
                  Row(
                    children: [
                      Expanded(child: Text(l10n.communityCatalogError)),
                      TextButton.icon(
                        key: const ValueKey('community-form-catalog-retry'),
                        onPressed: _loadCatalogs,
                        icon: Icon(Icons.refresh_rounded),
                        label: Text(l10n.communityRetry),
                      ),
                    ],
                  )
                else
                  DropdownButtonFormField<String?>(
                    key: const ValueKey('community-form-catalog'),
                    initialValue: _catalog,
                    decoration: InputDecoration(
                      labelText: l10n.communityCatalog,
                    ),
                    items: [
                      const DropdownMenuItem<String?>(
                        value: null,
                        child: Text('—'),
                      ),
                      ..._catalogs.map(
                        (option) => DropdownMenuItem<String?>(
                          value: option.slug,
                          child: Text(option.displayName),
                        ),
                      ),
                    ],
                    onChanged: (value) => setState(() => _catalog = value),
                  ),
                SizedBox(height: 12),
                Text(
                  l10n.communityVisibilityLabel,
                  style: theme.textTheme.titleSmall,
                ),
                SizedBox(height: 6),
                Wrap(
                  spacing: 8,
                  children: [
                    _segment<String>(
                      key: 'community-form-visibility-public',
                      value: 'public',
                      groupValue: _visibility,
                      label: l10n.communityVisibilityPublic,
                      onChanged: (value) => setState(() {
                        _visibility = value;
                        if (value == 'private') _joinRequiresApproval = true;
                      }),
                    ),
                    _segment<String>(
                      key: 'community-form-visibility-private',
                      value: 'private',
                      groupValue: _visibility,
                      label: l10n.communityVisibilityPrivate,
                      onChanged: (value) => setState(() {
                        _visibility = value;
                        if (value == 'private') _joinRequiresApproval = true;
                      }),
                    ),
                  ],
                ),
                SwitchListTile(
                  key: const ValueKey('community-form-approval'),
                  contentPadding: EdgeInsets.zero,
                  title: Text(l10n.communityJoinApproval),
                  value: _joinRequiresApproval,
                  onChanged: (value) =>
                      setState(() => _joinRequiresApproval = value),
                ),
                SizedBox(height: 8),
                TextField(
                  key: const ValueKey('community-form-rules'),
                  controller: _rules,
                  maxLength: 2000,
                  maxLines: 3,
                  decoration: InputDecoration(
                    labelText: l10n.communityRules,
                    hintText: l10n.communityRulesHint,
                  ),
                ),
                SizedBox(height: 12),
                _imageField(
                  key: const ValueKey('community-form-avatar'),
                  label: l10n.communityAvatar,
                  url: _avatarUrl.text,
                  controller: _avatarUrl,
                  uploading: _uploadingAvatar,
                  onUpload: () => unawaited(_pickAndUpload(true)),
                  onClear: () => setState(() => _avatarUrl.clear()),
                ),
                SizedBox(height: 16),
                _imageField(
                  key: const ValueKey('community-form-cover'),
                  label: l10n.communityCover,
                  url: _coverUrl.text,
                  controller: _coverUrl,
                  uploading: _uploadingCover,
                  onUpload: () => unawaited(_pickAndUpload(false)),
                  onClear: () => setState(() => _coverUrl.clear()),
                ),
                if (_error != null) ...[
                  SizedBox(height: 12),
                  Container(
                    width: double.infinity,
                    padding: const EdgeInsets.all(12),
                    decoration: BoxDecoration(
                      color: theme.colorScheme.errorContainer,
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: Text(
                      _error!,
                      style: TextStyle(
                        color: theme.colorScheme.onErrorContainer,
                      ),
                    ),
                  ),
                ],
                SizedBox(height: 20),
                Row(
                  children: [
                    Expanded(
                      child: OutlinedButton(
                        key: const ValueKey('community-form-cancel'),
                        onPressed: _submitting
                            ? null
                            : () => Navigator.of(context).pop(),
                        child: Text(l10n.communityCancel),
                      ),
                    ),
                    SizedBox(width: 12),
                    Expanded(
                      child: FilledButton(
                        key: const ValueKey('community-form-submit'),
                        onPressed: _submitting ? null : _submit,
                        child: _submitting
                            ? const SizedBox.square(
                                dimension: 20,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                ),
                              )
                            : Text(
                                _isEdit
                                    ? l10n.communitySave
                                    : l10n.communityCreate,
                              ),
                      ),
                    ),
                  ],
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

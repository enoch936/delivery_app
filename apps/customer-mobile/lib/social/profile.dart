part of '../main.dart';

class _SocialProfileEditor extends StatefulWidget {
  const _SocialProfileEditor({required this.client, required this.profile});
  final ApiClient client;
  final Map<String, dynamic> profile;

  @override
  State<_SocialProfileEditor> createState() => _SocialProfileEditorState();
}

class _SocialProfileEditorState extends State<_SocialProfileEditor> {
  late final displayName = TextEditingController(
    text: widget.profile['displayName']?.toString() ?? '',
  );
  late final handle = TextEditingController(
    text: widget.profile['handle']?.toString() ?? '',
  );
  late final bio = TextEditingController(
    text: widget.profile['bio']?.toString() ?? '',
  );
  late String visibility = widget.profile['visibility']?.toString() ?? 'public';
  XFile? avatarFile;
  Uint8List? avatarBytes;
  bool busy = false;

  @override
  void dispose() {
    displayName.dispose();
    handle.dispose();
    bio.dispose();
    super.dispose();
  }

  Future<void> _pickAvatar() async {
    final source = await showModalBottomSheet<ImageSource>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            ListTile(
              leading: Icon(Icons.camera_alt_outlined),
              title: Text('Take a photo'),
              onTap: () => Navigator.pop(context, ImageSource.camera),
            ),
            ListTile(
              leading: Icon(Icons.photo_library_outlined),
              title: Text('Choose from gallery'),
              onTap: () => Navigator.pop(context, ImageSource.gallery),
            ),
          ],
        ),
      ),
    );
    if (source == null || !mounted) return;
    final picked = await ImagePicker().pickImage(
      source: source,
      maxWidth: 1024,
      maxHeight: 1024,
      imageQuality: 85,
    );
    if (picked == null || !mounted) return;
    final bytes = await picked.readAsBytes();
    if (!mounted) return;
    if (bytes.isEmpty || bytes.length > 2 * 1024 * 1024) {
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Choose a photo smaller than 2 MB.')),
      );
      return;
    }
    setState(() {
      avatarFile = picked;
      avatarBytes = bytes;
    });
  }

  String _mimeForName(String name) {
    final lower = name.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    return 'image/jpeg';
  }

  String? get _profileAvatarUrl {
    return _socialAbsoluteUrl(widget.profile['avatarUrl']?.toString());
  }

  Future<void> _save() async {
    setState(() => busy = true);
    try {
      final name = displayName.text.trim();
      final previousName = widget.profile['displayName']?.toString() ?? '';
      if (name.isNotEmpty && name != previousName) {
        await widget.client.patch('/v1/users/me', {'displayName': name});
      }
      if (avatarFile != null && avatarBytes != null) {
        final previousAvatar = _profileAvatarUrl;
        final updated = asMap(
          await widget.client.post('/v1/users/me/avatar', {
            'fileName': avatarFile!.name,
            'contentType': _mimeForName(avatarFile!.name),
            'dataBase64': base64Encode(avatarBytes!),
          }),
        );
        await widget.client.storage.clearApiCache();
        await evictCachedAppImage(previousAvatar);
        final nextResolved = _socialAbsoluteUrl(
          updated['avatarUrl']?.toString(),
        );
        await evictCachedAppImage(nextResolved);
        widget.client.session?.user['avatarUrl'] = updated['avatarUrl'];
      }
      await widget.client.post('/v1/social/profile', {
        'handle': handle.text.trim().isEmpty ? null : handle.text.trim(),
        'bio': bio.text.trim(),
        'visibility': visibility,
        if (avatarFile != null) 'avatarUrl': null,
      });
      if (mounted) Navigator.pop(context, true);
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Padding(
    padding: EdgeInsets.fromLTRB(
      20,
      12,
      20,
      MediaQuery.viewInsetsOf(context).bottom + 20,
    ),
    child: SingleChildScrollView(
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Edit profile',
            style: Theme.of(context).textTheme.titleLarge
                ?.copyWith(fontWeight: FontWeight.w800),
          ),
          SizedBox(height: 14),
          Align(
            alignment: Alignment.center,
            child: Column(
              children: [
                CircleAvatar(
                  radius: 48,
                  backgroundColor: Theme.of(context)
                      .colorScheme
                      .primaryContainer,
                  backgroundImage: avatarBytes != null
                      ? MemoryImage(avatarBytes!)
                      : _profileAvatarUrl != null
                      ? appCachedImageProvider(
                          _profileAvatarUrl!,
                          memCacheWidth: 240,
                        )
                      : null,
                  child: avatarBytes == null && _profileAvatarUrl == null
                      ? Text(
                          displayName.text.trim().isEmpty
                              ? 'M'
                              : displayName.text
                                    .trim()
                                    .characters
                                    .first
                                    .toUpperCase(),
                          style: TextStyle(
                            fontSize: 28,
                            fontWeight: FontWeight.w800,
                          ),
                        )
                      : null,
                ),
                SizedBox(height: 8),
                TextButton.icon(
                  onPressed: busy ? null : _pickAvatar,
                  icon: Icon(Icons.photo_camera_outlined),
                  label: Text(
                    avatarBytes == null
                        ? 'Change photo'
                        : 'Change selected photo',
                  ),
                ),
              ],
            ),
          ),
          TextField(
            controller: displayName,
            maxLength: 80,
            textCapitalization: TextCapitalization.words,
            decoration: const InputDecoration(labelText: 'Name'),
          ),
          TextField(
            controller: handle,
            maxLength: 30,
            decoration: const InputDecoration(
              labelText: 'Handle',
              prefixText: '@',
              helperText: '3–30 letters, numbers, or underscores',
            ),
          ),
          TextField(
            controller: bio,
            maxLength: 500,
            maxLines: 3,
            decoration: const InputDecoration(labelText: 'About you'),
          ),
          DropdownButtonFormField<String>(
            initialValue: visibility,
            decoration: const InputDecoration(labelText: 'Profile visibility'),
            items: const [
              DropdownMenuItem(
                value: 'public',
                child: Text('Public · anyone can see public posts'),
              ),
              DropdownMenuItem(
                value: 'private',
                child: Text('Private · approve followers first'),
              ),
            ],
            onChanged: (value) =>
                setState(() => visibility = value ?? 'public'),
          ),
          SizedBox(height: 16),
          SizedBox(
            width: double.infinity,
            child: FilledButton(
              onPressed: busy ? null : _save,
              child: Text(busy ? 'Saving…' : 'Save profile'),
            ),
          ),
        ],
      ),
    ),
  );
}

class _SocialProfileScreen extends StatefulWidget {
  const _SocialProfileScreen({
    required this.client,
    required this.account,
    required this.onMessage,
  });
  final ApiClient client;
  final Map<String, dynamic> account;
  final Future<void> Function(Map<String, dynamic>) onMessage;

  @override
  State<_SocialProfileScreen> createState() => _SocialProfileScreenState();
}

class _SocialProfileScreenState extends State<_SocialProfileScreen>
    with SingleTickerProviderStateMixin {
  late final TabController tabs = TabController(length: 3, vsync: this);
  late final _SocialFollowStore _followStore;
  Map<String, dynamic> profile = {};
  List<Map<String, dynamic>> posts = [];
  List<Map<String, dynamic>> shopProducts = [];
  List<Map<String, dynamic>> shopCategories = [];
  int shopProductCount = 0;
  Map<String, dynamic> merchantDetails = {};
  String? selectedShopCategoryId;
  bool loading = true;
  bool shopLoading = false;
  String? error;

  String get id => widget.account['id']?.toString() ?? '';
  String get type => widget.account['type']?.toString() ?? 'user';
  String get profilePath => type == 'merchant'
      ? '/v1/social/merchants/$id/profile'
      : type == 'business'
      ? '/v1/social/businesses/$id/profile'
      : '/v1/social/profiles/$id';
  @override
  void initState() {
    super.initState();
    _followStore = _SocialFollowStore.forClient(widget.client);
    _followStore.addListener(_onFollowStoreChanged);
    unawaited(_load());
  }

  void _onFollowStoreChanged() {
    if (!mounted) return;
    final following =
        _followStore.read(profile, type: type, id: id)['isFollowing'] == true;
    if (profile['visibility'] == 'private' &&
        following != (profile['isFollowing'] == true) &&
        !loading) {
      unawaited(_load());
    }
    setState(() {});
  }

  @override
  void dispose() {
    _followStore.removeListener(_onFollowStoreChanged);
    tabs.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    setState(() {
      loading = true;
      shopLoading = type == 'merchant';
      error = null;
    });
    try {
      final result = asMap(await widget.client.get(profilePath));
      if (!mounted) return;
      _followStore.seed(result, type: type, id: id);
      setState(() {
        profile = _followStore.read(result, type: type, id: id);
        posts = asList(result['posts']);
        if (type == 'merchant') {
          merchantDetails = asMap(result['merchantDetails']);
          final shop = asMap(result['shop']);
          shopCategories = asList(shop['categories']);
          shopProducts = asList(shop['topProducts']);
          shopProductCount =
              (shop['productCount'] as num?)?.toInt() ?? shopProducts.length;
        }
      });
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) {
        setState(() {
          loading = false;
          shopLoading = false;
        });
      }
    }
  }

  Future<void> _toggleFollow() async {
    try {
      await _followStore.toggle(profile, type: type, id: id);
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    }
  }

  Future<void> _openMerchantProduct(Map<String, dynamic> product) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => MerchantScreen(
          client: widget.client,
          merchantId: id,
          initialProductId: product['id']?.toString(),
        ),
      ),
    );
  }

  Widget _shopTab() {
    if (type != 'merchant') {
      final shop = asMap(profile['shop']);
      if (shop.isEmpty) {
        return Center(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Text(
              'This business does not have a customer shop catalog yet.',
              textAlign: TextAlign.center,
              style: Theme.of(context).textTheme.bodyMedium,
            ),
          ),
        );
      }
      return ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Card(
            child: ListTile(
              leading: Icon(Icons.storefront_rounded),
              title: Text('Business shop'),
              subtitle: Text('Browse products shared by this business.'),
            ),
          ),
        ],
      );
    }
    if (shopLoading && shopProducts.isEmpty) {
      return ConnectingLoader(
        message: 'Loading shop products…',
        onRetry: _load,
      );
    }
    final parentCategories = shopCategories
        .where((category) => category['parentId'] == null)
        .toList();
    final children = shopCategories
        .where(
          (category) =>
              category['parentId']?.toString() == selectedShopCategoryId,
        )
        .toList();
    final childIds = children
        .map((category) => category['id']?.toString())
        .toSet();
    final visibleProducts = selectedShopCategoryId == null
        ? shopProducts
        : shopProducts.where((product) {
            final categoryId = product['categoryId']?.toString();
            return categoryId == selectedShopCategoryId ||
                childIds.contains(categoryId);
          }).toList();
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          FilledButton.icon(
            onPressed: () => Navigator.of(context).push<void>(
              MaterialPageRoute<void>(
                builder: (_) =>
                    MerchantScreen(client: widget.client, merchantId: id),
              ),
            ),
            icon: Icon(Icons.storefront_rounded),
            label: Text('Order from this store'),
          ),
          if (shopCategories.isNotEmpty) ...[
            SizedBox(height: 14),
            SizedBox(
              height: 42,
              child: ListView.separated(
                scrollDirection: Axis.horizontal,
                itemCount: parentCategories.length + 1,
                separatorBuilder: (_, _) => SizedBox(width: 8),
                itemBuilder: (context, index) {
                  if (index == 0) {
                    return ChoiceChip(
                      label: Text('All'),
                      selected: selectedShopCategoryId == null,
                      onSelected: (_) =>
                          setState(() => selectedShopCategoryId = null),
                    );
                  }
                  final category = parentCategories[index - 1];
                  final categoryId = category['id']?.toString();
                  return ChoiceChip(
                    label: Text(
                      category['displayName']?.toString() ?? 'Category',
                    ),
                    selected: selectedShopCategoryId == categoryId,
                    onSelected: (_) => setState(
                      () => selectedShopCategoryId =
                          selectedShopCategoryId == categoryId
                          ? null
                          : categoryId,
                    ),
                  );
                },
              ),
            ),
            if (children.isNotEmpty) ...[
              SizedBox(height: 8),
              SizedBox(
                height: 42,
                child: ListView.separated(
                  scrollDirection: Axis.horizontal,
                  itemCount: children.length,
                  separatorBuilder: (_, _) => SizedBox(width: 8),
                  itemBuilder: (context, index) {
                    final category = children[index];
                    final categoryId = category['id']?.toString();
                    return ChoiceChip(
                      label: Text(
                        category['displayName']?.toString() ?? 'Category',
                      ),
                      selected: selectedShopCategoryId == categoryId,
                      onSelected: (_) => setState(
                        () => selectedShopCategoryId =
                            selectedShopCategoryId == categoryId
                            ? category['parentId']?.toString()
                            : categoryId,
                      ),
                    );
                  },
                ),
              ),
            ],
          ],
          SizedBox(height: 12),
          for (final product in visibleProducts)
            Card(
              child: ListTile(
                leading: SizedBox(
                  width: 54,
                  height: 54,
                  child: AppNetworkImage(
                    url: product['imageUrl']?.toString(),
                    fit: BoxFit.cover,
                    fallback: ColoredBox(
                      color: AppColors.surfaceLow(context),
                      child: Icon(Icons.shopping_bag_outlined),
                    ),
                  ),
                ),
                title: Text(
                  product['displayName']?.toString() ?? 'Product',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
                subtitle: Text(
                  '${money(product['basePriceMinor'] as num?, product['currency']?.toString())}${product['description'] == null ? '' : ' · ${product['description']}'}',
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
                trailing: Icon(Icons.add_circle_outline_rounded),
                onTap: () => _openMerchantProduct(product),
              ),
            ),
          if (visibleProducts.isEmpty)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 32),
              child: Center(
                child: Text('No products are available right now.'),
              ),
            ),
        ],
      ),
    );
  }

  Widget _postsTab({bool mediaOnly = false}) {
    final visible = mediaOnly
        ? posts.where((post) => asList(post['media']).isNotEmpty).toList()
        : posts;
    if (loading && posts.isEmpty) {
      return ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
        children: List.generate(2, (_) => _socialPostSkeleton(context)),
      );
    }
    if (error != null && posts.isEmpty) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: const EdgeInsets.all(24),
        children: [
          Icon(
            Icons.cloud_off_outlined,
            size: 42,
            color: Theme.of(context).colorScheme.error,
          ),
          SizedBox(height: 10),
          Text(error!, textAlign: TextAlign.center),
          Center(
            child: OutlinedButton.icon(
              onPressed: _load,
              icon: Icon(Icons.refresh_rounded),
              label: Text('Try again'),
            ),
          ),
        ],
      );
    }
    if (!canViewContent) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.lock_outline_rounded, size: 38),
              SizedBox(height: 10),
              Text('This profile is private.'),
              SizedBox(height: 6),
              Text(
                waitingFollow
                    ? 'Your follow request is waiting for approval.'
                    : 'Follow this account to see its posts.',
              ),
            ],
          ),
        ),
      );
    }
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 24),
        children: [
          if (visible.isEmpty)
            const Padding(
              padding: EdgeInsets.symmetric(vertical: 38),
              child: Center(child: Text('No updates have been shared yet.')),
            ),
          ...visible.map(
            (post) => _SocialPostCard(
              key: ValueKey(post['id']),
              client: widget.client,
              post: post,
              onChanged: _load,
              onMessage: widget.onMessage,
              onNotice: (message) =>
                  ScaffoldMessenger.of(context)
                      .showSnackBar(SnackBar(content: Text(message))),
            ),
          ),
        ],
      ),
    );
  }

  bool get canViewContent =>
      profile['canViewContent'] != false &&
      !(profile['visibility'] == 'private' &&
          _followStore.read(profile, type: type, id: id)['isFollowing'] !=
              true);

  bool get waitingFollow =>
      _followStore.read(profile, type: type, id: id)['followStatus'] ==
      'pending';

  Future<void> _openConnections(String kind) async {
    if (kind == 'following' && type != 'user') return;
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => _SocialConnectionListScreen(
          client: widget.client,
          accountId: id,
          accountType: type,
          kind: kind,
        ),
      ),
    );
  }

  Widget _aboutTab(String name) {
    final isMerchant = type == 'merchant';
    final description =
        (profile['bio'] ??
                merchantDetails['description'] ??
                profile['description'])
            ?.toString();
    final hours = asList(
      isMerchant ? merchantDetails['weeklyHours'] : profile['weeklyHours'],
    );
    final latitude = (merchantDetails['latitude'] as num?)?.toDouble();
    final longitude = (merchantDetails['longitude'] as num?)?.toDouble();
    final address =
        merchantDetails['addressLine'] ??
        merchantDetails['primaryLocationName'] ??
        profile['address'] ??
        profile['locationName'];
    final phone = merchantDetails['businessPhone']?.toString();
    final email = merchantDetails['businessEmail']?.toString();
    final website = merchantDetails['websiteUrl']?.toString();
    final rating = merchantDetails['rating'] ?? profile['rating'];
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        if ((description ?? '').trim().isNotEmpty)
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: Icon(Icons.info_outline_rounded),
            title: Text(description!),
          ),
        if (rating != null)
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: Icon(Icons.star_rounded),
            title: Text('$rating rating'),
            subtitle: merchantDetails['ratingCount'] == null
                ? null
                : Text('${merchantDetails['ratingCount']} reviews'),
          ),
        if (address != null)
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: Icon(Icons.location_on_outlined),
            title: Text(address.toString()),
          ),
        if (latitude != null && longitude != null)
          _ProfilePlaceMapPreview(
            client: widget.client,
            name: name,
            address: address?.toString(),
            latitude: latitude,
            longitude: longitude,
          ),
        if ((phone ?? '').isNotEmpty)
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: Icon(Icons.call_outlined),
            title: Text(phone!),
            onTap: () => launchUrl(Uri(scheme: 'tel', path: phone)),
          ),
        if ((email ?? '').isNotEmpty)
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: Icon(Icons.email_outlined),
            title: Text(email!),
            onTap: () => launchUrl(Uri(scheme: 'mailto', path: email)),
          ),
        if ((website ?? '').isNotEmpty)
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: Icon(Icons.open_in_new_rounded),
            title: Text(website!),
            onTap: () => launchUrl(Uri.parse(website)),
          ),
        if (hours.isNotEmpty)
          ...hours.map(
            (entry) => ListTile(
              contentPadding: EdgeInsets.zero,
              leading: Icon(Icons.schedule_outlined),
              title: Text('${entry['label'] ?? entry['day'] ?? ''}'),
              subtitle: Text(
                entry['closed'] == true
                    ? 'Closed'
                    : '${entry['open'] ?? ''} – ${entry['close'] ?? ''}',
              ),
            ),
          ),
        if ((description ?? '').trim().isEmpty &&
            hours.isEmpty &&
            address == null)
          Center(child: Text('More information about $name is coming soon.')),
      ],
    );
  }

  Widget _profileStat(String label, String count, {VoidCallback? onTap}) =>
      InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(10),
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 6),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(count, style: TextStyle(fontWeight: FontWeight.w800)),
              Text(label, style: Theme.of(context).textTheme.bodySmall),
            ],
          ),
        ),
      );

  Widget _profileAvatar(String name) {
    return _SocialAvatar(
      client: widget.client,
      url: profile['avatarUrl']?.toString(),
      name: name,
      radius: 38,
    );
  }

  Tab _iconTab(IconData icon, String label) => Tab(
    child: Tooltip(
      message: label,
      child: Semantics(
        label: label,
        button: true,
        child: SizedBox(
          width: 48,
          height: 48,
          child: Center(child: Icon(icon)),
        ),
      ),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final currentProfile = _followStore.read(profile, type: type, id: id);
    final name = currentProfile['name']?.toString() ?? 'Profile';
    final bio = currentProfile['bio']?.toString() ?? '';
    final avatar = currentProfile['avatarUrl']?.toString();
    final isFollowing = currentProfile['isFollowing'] == true;
    final isPending = currentProfile['isPending'] == true;
    final isMerchant = type == 'merchant';
    final scheme = Theme.of(context).colorScheme;

    final header = Padding(
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              _profileAvatar(name),
              SizedBox(width: 18),
              Expanded(
                child: Row(
                  mainAxisAlignment: MainAxisAlignment.spaceEvenly,
                  children: [
                    _profileStat(
                      'Posts',
                      '${profile['postCount'] ?? posts.length}',
                    ),
                    _profileStat(
                      'Followers',
                      '${currentProfile['followerCount'] ?? 0}',
                      onTap: () => _openConnections('followers'),
                    ),
                    if (type == 'user')
                      _profileStat(
                        'Following',
                        '${currentProfile['followingCount'] ?? 0}',
                        onTap: () => _openConnections('following'),
                      ),
                  ],
                ),
              ),
            ],
          ),
          SizedBox(height: 10),
          Wrap(
            crossAxisAlignment: WrapCrossAlignment.center,
            spacing: 6,
            children: [
              Text(
                name,
                style: Theme.of(context).textTheme.titleMedium
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
              if (profile['isVerified'] == true ||
                  profile['verified'] == true ||
                  merchantDetails['isVerified'] == true)
                Icon(Icons.verified_rounded, size: 18, color: scheme.primary),
              if (isMerchant ||
                  type == 'business' ||
                  profile['isBusinessAccount'] == true)
                Icon(Icons.storefront_rounded, size: 18),
              if (profile['visibility'] == 'private')
                Icon(Icons.lock_outline_rounded, size: 17),
            ],
          ),
          if ((profile['handle']?.toString() ?? '').isNotEmpty)
            Text('@${profile['handle']}'),
          if (bio.isNotEmpty) ...[
            SizedBox(height: 5),
            Text(bio, maxLines: 3, overflow: TextOverflow.ellipsis),
          ],
          SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                child: FilledButton.tonal(
                  onPressed: _toggleFollow,
                  child: Text(
                    isPending
                        ? 'Requested'
                        : isFollowing
                        ? 'Following'
                        : 'Follow',
                  ),
                ),
              ),
              SizedBox(width: 8),
              Expanded(
                child: OutlinedButton.icon(
                  onPressed: () => widget.onMessage({
                    'id': id,
                    'type': type,
                    'name': name,
                    'avatarUrl': avatar,
                  }),
                  icon: Icon(Icons.chat_bubble_outline_rounded),
                  label: Text('Message'),
                ),
              ),
            ],
          ),
          if (error != null)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Text(error!, style: TextStyle(color: scheme.error)),
            ),
        ],
      ),
    );

    final tabBar = TabBar(
      controller: tabs,
      tabs: isMerchant || type == 'business'
          ? [
              _iconTab(Icons.storefront_outlined, 'Shop'),
              _iconTab(Icons.grid_on_rounded, 'Posts'),
              _iconTab(Icons.info_outline_rounded, 'About'),
            ]
          : [
              _iconTab(Icons.grid_on_rounded, 'Posts'),
              _iconTab(Icons.video_library_outlined, 'Media'),
              _iconTab(Icons.info_outline_rounded, 'About'),
            ],
    );

    return Scaffold(
      appBar: AppBar(title: Text(name)),
      body: loading
          ? ConnectingLoader(message: 'Loading profile…', onRetry: _load)
          : NestedScrollView(
              headerSliverBuilder: (context, innerBoxIsScrolled) => [
                SliverToBoxAdapter(child: header),
                SliverPersistentHeader(
                  pinned: true,
                  delegate: _PinnedTabBarDelegate(
                    tabBar: tabBar,
                    background: scheme.surface,
                  ),
                ),
              ],
              body: TabBarView(
                controller: tabs,
                children: isMerchant || type == 'business'
                    ? [_shopTab(), _postsTab(), _aboutTab(name)]
                    : [
                        _postsTab(),
                        _postsTab(mediaOnly: true),
                        _aboutTab(name),
                      ],
              ),
            ),
    );
  }
}

class _PinnedTabBarDelegate extends SliverPersistentHeaderDelegate {
  _PinnedTabBarDelegate({required this.tabBar, required this.background});
  final TabBar tabBar;
  final Color background;
  @override
  double get minExtent => tabBar.preferredSize.height;
  @override
  double get maxExtent => tabBar.preferredSize.height;
  @override
  Widget build(
    BuildContext context,
    double shrinkOffset,
    bool overlapsContent,
  ) {
    return Container(color: background, child: tabBar);
  }

  @override
  bool shouldRebuild(covariant _PinnedTabBarDelegate oldDelegate) =>
      oldDelegate.tabBar != tabBar || oldDelegate.background != background;
}

class MySocialProfileScreen extends StatefulWidget {
  const MySocialProfileScreen({
    super.key,
    required this.client,
    this.onSettings,
    this.onCompose,
  });
  final ApiClient client;
  final VoidCallback? onSettings;
  final Future<void> Function()? onCompose;

  @override
  State<MySocialProfileScreen> createState() => _MySocialProfileScreenState();
}

class _MySocialProfileScreenState extends State<MySocialProfileScreen>
    with SingleTickerProviderStateMixin {
  late final TabController tabs = TabController(length: 4, vsync: this)
    ..addListener(_onTabChanged);
  late final _SocialFollowStore _followStore;
  Map<String, dynamic> profile = {};
  List<Map<String, dynamic>> posts = [];
  List<Map<String, dynamic>> savedPosts = [];
  bool loading = true;
  bool loadingSaved = false;
  bool savedLoaded = false;
  bool bioExpanded = false;
  String? error;

  String get _userId =>
      (widget.client.session?.user['id'] ??
              widget.client.session?.user['userId'])
          ?.toString() ??
      '';

  @override
  void initState() {
    super.initState();
    _followStore = _SocialFollowStore.forClient(widget.client);
    _followStore.addListener(_onFollowStoreChanged);
    unawaited(_load());
  }

  void _onFollowStoreChanged() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    _followStore.removeListener(_onFollowStoreChanged);
    tabs.removeListener(_onTabChanged);
    tabs.dispose();
    super.dispose();
  }

  void _onTabChanged() {
    if (tabs.index == 2 && !loadingSaved && !savedLoaded) {
      unawaited(_loadSaved());
    }
  }

  Future<void> _load() async {
    if (mounted) {
      setState(() {
        loading = true;
        error = null;
      });
    }
    try {
      final result = asMap(await widget.client.get('/v1/social/profile/me'));
      if (!mounted) return;
      _followStore.seed(result, type: 'user', id: _userId);
      setState(() {
        profile = _followStore.read(result, type: 'user', id: _userId);
        posts = asList(result['posts']);
      });
      if (tabs.index == 2) await _loadSaved();
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  Future<void> _loadSaved() async {
    setState(() => loadingSaved = true);
    try {
      final result = asMap(
        await widget.client.get('/v1/social/bookmarks?limit=50'),
      );
      if (mounted) {
        setState(() {
          savedPosts = asList(result['items']);
          savedLoaded = true;
        });
      }
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    } finally {
      if (mounted) setState(() => loadingSaved = false);
    }
  }

  Future<void> _editProfile() async {
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      builder: (_) =>
          _SocialProfileEditor(client: widget.client, profile: profile),
    );
    if (saved == true) await _load();
  }

  Future<void> _openPost(
    List<Map<String, dynamic>> visiblePosts,
    int index,
  ) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => _SocialPostViewerScreen(
          client: widget.client,
          posts: visiblePosts,
          initialIndex: index,
          onChanged: _load,
          onMessage: _startMessage,
        ),
      ),
    );
    await _load();
  }

  Future<void> _startMessage(Map<String, dynamic> account) async {
    final id = account['id']?.toString() ?? '';
    final type = account['type']?.toString() ?? 'user';
    if (id.isEmpty) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('This profile is not available right now.'),
          ),
        );
      }
      return;
    }
    final target = switch (type) {
      'merchant' => {'merchantId': id},
      'business' => {'businessAccountId': id},
      _ => {'userId': id},
    };
    try {
      final result = asMap(
        await widget.client.post('/v1/social/conversations', {
          ...target,
          'body': 'Hello, I found your profile on delivery_app.',
        }),
      );
      if (!mounted) return;
      await Navigator.of(context).push<void>(
        MaterialPageRoute<void>(
          builder: (_) => _SocialConversationScreen(
            client: widget.client,
            conversation: {
              'id': result['id'],
              'status': result['status'],
              'counterpartName': account['name'] ?? 'Conversation',
              'createdByMe': true,
            },
          ),
        ),
      );
      await _load();
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    }
  }

  List<Map<String, dynamic>> _postsFor(int index) {
    if (index == 1) {
      return posts
          .where((post) => asList(asMap(post)['media']).isNotEmpty)
          .toList();
    }
    if (index == 2) return savedPosts;
    if (index == 3) {
      return posts
          .where((post) => asMap(post)['visibility'] == 'private')
          .toList();
    }
    return posts;
  }

  Widget _grid(int index) {
    final isLoading = index == 2 ? loadingSaved : loading;
    final items = _postsFor(index);
    if (isLoading) {
      return GridView.builder(
        itemCount: 9,
        padding: const EdgeInsets.all(2),
        gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
          crossAxisCount: 3,
          crossAxisSpacing: 2,
          mainAxisSpacing: 2,
        ),
        itemBuilder: (_, _) => const SkeletonBox(
          width: double.infinity,
          height: double.infinity,
          borderRadius: 2,
        ),
      );
    }
    if (error != null && index != 2) {
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: [
          SizedBox(height: 48),
          Icon(
            Icons.cloud_off_outlined,
            size: 42,
            color: Theme.of(context).colorScheme.error,
          ),
          SizedBox(height: 10),
          Text(error!, textAlign: TextAlign.center),
          Center(
            child: OutlinedButton.icon(
              onPressed: _load,
              icon: Icon(Icons.refresh_rounded),
              label: Text('Try again'),
            ),
          ),
        ],
      );
    }
    if (items.isEmpty) {
      final emptyText = switch (index) {
        1 => 'Your photos and videos will appear here.',
        2 => 'Posts you save will appear here.',
        3 => 'Posts you make private will appear here.',
        _ => 'Your posts will appear here.',
      };
      return ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        children: [
          SizedBox(height: 70),
          Icon(
            index == 2 ? Icons.bookmark_border_rounded : Icons.grid_on_rounded,
            size: 42,
            color: AppColors.muted(context),
          ),
          SizedBox(height: 12),
          Center(child: Text(emptyText)),
        ],
      );
    }
    return GridView.builder(
      physics: const AlwaysScrollableScrollPhysics(),
      padding: const EdgeInsets.all(2),
      gridDelegate: const SliverGridDelegateWithFixedCrossAxisCount(
        crossAxisCount: 3,
        crossAxisSpacing: 2,
        mainAxisSpacing: 2,
      ),
      itemCount: items.length,
      itemBuilder: (context, itemIndex) {
        final post = asMap(items[itemIndex]);
        final media = asList(post['media']).map(asMap).toList();
        final firstMedia = media.isEmpty ? <String, dynamic>{} : media.first;
        final firstType = firstMedia['contentType']?.toString() ?? '';
        final isVideo = firstType.startsWith('video/');
        final isAudio = firstType.startsWith('audio/');
        return GestureDetector(
          onTap: () => _openPost(items, itemIndex),
          child: Stack(
            fit: StackFit.expand,
            children: [
              if (media.isEmpty)
                Container(
                  color: AppColors.surfaceLow(context),
                  padding: const EdgeInsets.all(10),
                  child: Align(
                    alignment: Alignment.topLeft,
                    child: Text(
                      post['body']?.toString() ?? '',
                      maxLines: 5,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 12,
                        height: 1.25,
                        fontWeight: FontWeight.w600,
                      ),
                    ),
                  ),
                )
              else if (isVideo)
                Hero(
                  tag: 'social-post-${post['id']}',
                  child: _SocialGridVideoThumb(
                    client: widget.client,
                    path: firstMedia['url']?.toString() ?? '',
                    thumbnailUrl: firstMedia['thumbnailUrl']?.toString(),
                  ),
                )
              else if (isAudio)
                Container(
                  color: AppColors.surfaceLow(context),
                  child: Center(
                    child: Icon(
                      Icons.graphic_eq_rounded,
                      color: AppColors.primary(context),
                      size: 34,
                    ),
                  ),
                )
              else
                Hero(
                  tag: 'social-post-${post['id']}',
                  child: _SocialImage(
                    client: widget.client,
                    path: firstMedia['url']?.toString() ?? '',
                    height: 220,
                  ),
                ),
              if (media.length > 1)
                const Positioned(
                  right: 6,
                  top: 6,
                  child: Icon(
                    Icons.layers_rounded,
                    color: Colors.white,
                    size: 17,
                  ),
                ),
              if (isVideo)
                const Positioned(
                  right: 6,
                  top: 6,
                  child: Icon(
                    Icons.play_circle_outline_rounded,
                    color: Colors.white,
                    size: 19,
                  ),
                ),
              if (post['visibility'] == 'private')
                const Positioned(
                  left: 6,
                  top: 6,
                  child: Icon(
                    Icons.lock_rounded,
                    color: Colors.white,
                    size: 16,
                  ),
                ),
              Positioned(
                left: 0,
                right: 0,
                bottom: 0,
                child: Container(
                  padding: const EdgeInsets.fromLTRB(6, 16, 6, 5),
                  decoration: BoxDecoration(
                    gradient: LinearGradient(
                      begin: Alignment.topCenter,
                      end: Alignment.bottomCenter,
                      colors: [
                        Colors.transparent,
                        AppColors.scrim(context, opacity: 0.72),
                      ],
                    ),
                  ),
                  child: Row(
                    children: [
                      Icon(
                        Icons.favorite_rounded,
                        color: Colors.white,
                        size: 13,
                      ),
                      SizedBox(width: 3),
                      Text(
                        '${post['likeCount'] ?? 0}',
                        style: TextStyle(
                          color: Colors.white,
                          fontSize: 11,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                      SizedBox(width: 9),
                      Icon(
                        Icons.mode_comment_rounded,
                        color: Colors.white,
                        size: 12,
                      ),
                      SizedBox(width: 3),
                      Text(
                        '${post['commentCount'] ?? 0}',
                        style: TextStyle(
                          color: Colors.white,
                          fontSize: 11,
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ],
          ),
        );
      },
    );
  }

  Widget _avatar(String name, {double radius = 38}) {
    return _SocialAvatar(
      client: widget.client,
      url: profile['avatarUrl']?.toString(),
      name: name,
      radius: radius,
    );
  }

  Tab _profileIconTab(IconData icon, String label) => Tab(
    child: Tooltip(
      message: label,
      child: Semantics(
        label: label,
        button: true,
        child: SizedBox(
          width: 48,
          height: 48,
          child: Center(child: Icon(icon)),
        ),
      ),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final currentProfile = _followStore.read(
      profile,
      type: 'user',
      id: _userId,
    );
    final name =
        currentProfile['displayName']?.toString().trim().isNotEmpty == true
        ? currentProfile['displayName'].toString()
        : 'Member';
    final bio = (currentProfile['bio']?.toString() ?? '').trim();
    final followers = (currentProfile['followerCount'] as num?)?.toInt() ?? 0;
    final following = (currentProfile['followingCount'] as num?)?.toInt() ?? 0;
    final canvas = Theme.of(context).brightness == Brightness.dark
        ? Theme.of(context).colorScheme.surface
        : Colors.white;
    return Scaffold(
      backgroundColor: canvas,
      appBar: AppBar(
        title: null,
        backgroundColor: canvas,
        surfaceTintColor: Colors.transparent,
        leading: const BackButton(),
        actions: [
          if (widget.onCompose != null)
            IconButton(
              tooltip: 'Create a post',
              onPressed: () async {
                await widget.onCompose?.call();
                await _load();
              },
              icon: Icon(Icons.add_rounded),
            ),
          IconButton(
            tooltip: 'Profile settings',
            onPressed: widget.onSettings,
            icon: Icon(Icons.settings_outlined),
          ),
        ],
      ),
      body: Column(
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(18, 12, 18, 10),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.center,
                  children: [
                    GestureDetector(
                      onTap: _editProfile,
                      child: Stack(
                        clipBehavior: Clip.none,
                        children: [
                          _avatar(name, radius: 48),
                          Positioned(
                            right: -1,
                            bottom: -1,
                            child: Material(
                              color: Theme.of(context)
                                  .colorScheme
                                  .surfaceContainerHighest
                                  .withValues(alpha: .78),
                              shape: const CircleBorder(),
                              child: InkWell(
                                customBorder: const CircleBorder(),
                                onTap: _editProfile,
                                child: SizedBox(
                                  width: 36,
                                  height: 36,
                                  child: Icon(Icons.edit_rounded, size: 18),
                                ),
                              ),
                            ),
                          ),
                        ],
                      ),
                    ),
                    SizedBox(width: 14),
                    Expanded(
                      child: Row(
                        children: [
                          Expanded(
                            child: _profileStat(
                              (profile['postCount'] as num?)?.toInt() ??
                                  posts.length,
                              'Posts',
                              () => tabs.animateTo(0),
                            ),
                          ),
                          Expanded(
                            child: _profileStat(
                              followers,
                              'Followers',
                              () => _openConnections('followers'),
                            ),
                          ),
                          Expanded(
                            child: _profileStat(
                              following,
                              'Following',
                              () => _openConnections('following'),
                            ),
                          ),
                        ],
                      ),
                    ),
                  ],
                ),
                SizedBox(height: 14),
                Wrap(
                  crossAxisAlignment: WrapCrossAlignment.center,
                  spacing: 6,
                  children: [
                    Text(
                      name,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                      style: Theme.of(context).textTheme.titleLarge
                          ?.copyWith(fontWeight: FontWeight.w900),
                    ),
                    if (profile['isVerified'] == true ||
                        profile['verified'] == true)
                      Icon(
                        Icons.verified_rounded,
                        size: 19,
                        color: Theme.of(context).colorScheme.primary,
                      ),
                    if (profile['isBusinessAccount'] == true)
                      Icon(Icons.storefront_rounded, size: 18),
                  ],
                ),
                if ((profile['handle']?.toString() ?? '').isNotEmpty)
                  Text(
                    '@${profile['handle']}',
                    style: Theme.of(context).textTheme.bodyMedium?.copyWith(
                      color: Theme.of(context).colorScheme.onSurfaceVariant,
                    ),
                  ),
                if (bio.isNotEmpty) ...[
                  SizedBox(height: 8),
                  Text(
                    bio,
                    maxLines: bioExpanded ? null : 3,
                    overflow: bioExpanded
                        ? TextOverflow.visible
                        : TextOverflow.ellipsis,
                  ),
                  if (bio.length > 140)
                    Align(
                      alignment: Alignment.centerLeft,
                      child: TextButton(
                        onPressed: () =>
                            setState(() => bioExpanded = !bioExpanded),
                        style: TextButton.styleFrom(
                          minimumSize: const Size(48, 48),
                          padding: EdgeInsets.zero,
                        ),
                        child: Text(bioExpanded ? 'less' : 'more'),
                      ),
                    ),
                ],
              ],
            ),
          ),
          Divider(
            height: 1,
            color: Theme.of(context).colorScheme.outlineVariant,
          ),
          TabBar(
            controller: tabs,
            isScrollable: false,
            labelColor: Theme.of(context).colorScheme.primary,
            indicatorSize: TabBarIndicatorSize.label,
            dividerColor: Colors.transparent,
            tabs: [
              _profileIconTab(Icons.grid_on_rounded, 'Posts'),
              _profileIconTab(Icons.play_circle_outline_rounded, 'Media'),
              _profileIconTab(Icons.bookmark_border_rounded, 'Saved'),
              _profileIconTab(Icons.lock_outline_rounded, 'Private'),
            ],
          ),
          Expanded(
            child: TabBarView(
              controller: tabs,
              children: List.generate(
                4,
                (index) => RefreshIndicator(
                  onRefresh: index == 2 ? _loadSaved : _load,
                  child: _grid(index),
                ),
              ),
            ),
          ),
        ],
      ),
    );
  }

  Widget _profileStat(int count, String label, VoidCallback onTap) => Semantics(
    button: true,
    label: '$count $label',
    child: InkWell(
      onTap: onTap,
      borderRadius: BorderRadius.circular(12),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 3, vertical: 8),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              '$count',
              style: Theme.of(context).textTheme.titleMedium
                  ?.copyWith(fontWeight: FontWeight.w900),
            ),
            Text(
              label,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: Theme.of(context).textTheme.labelSmall,
            ),
          ],
        ),
      ),
    ),
  );

  Future<void> _openConnections(String kind) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => _SocialConnectionListScreen(
          client: widget.client,
          accountId: _userId,
          accountType: 'user',
          kind: kind,
        ),
      ),
    );
  }
}

class _SocialConnectionListScreen extends StatefulWidget {
  const _SocialConnectionListScreen({
    required this.client,
    required this.accountId,
    required this.accountType,
    required this.kind,
  });

  final ApiClient client;
  final String accountId;
  final String accountType;
  final String kind;

  @override
  State<_SocialConnectionListScreen> createState() =>
      _SocialConnectionListScreenState();
}

class _SocialConnectionListScreenState
    extends State<_SocialConnectionListScreen> {
  late final _SocialFollowStore _followStore;
  final ScrollController _scrollController = ScrollController();
  List<Map<String, dynamic>> accounts = [];
  String? nextCursor;
  String? error;
  bool loading = true;
  bool loadingMore = false;

  String get _path => switch (widget.accountType) {
    'merchant' => '/v1/social/merchants/${widget.accountId}/${widget.kind}',
    'business' => '/v1/social/businesses/${widget.accountId}/${widget.kind}',
    _ => '/v1/social/profiles/${widget.accountId}/${widget.kind}',
  };

  @override
  void initState() {
    super.initState();
    _followStore = _SocialFollowStore.forClient(widget.client);
    _followStore.addListener(_onFollowStoreChanged);
    _scrollController.addListener(_checkPagination);
    unawaited(_load());
  }

  void _onFollowStoreChanged() {
    if (mounted) setState(() {});
  }

  @override
  void dispose() {
    _followStore.removeListener(_onFollowStoreChanged);
    _scrollController.removeListener(_checkPagination);
    _scrollController.dispose();
    super.dispose();
  }

  void _checkPagination() {
    if (_scrollController.position.extentAfter < 240 &&
        nextCursor != null &&
        !loadingMore) {
      unawaited(_load(append: true));
    }
  }

  Future<void> _load({bool append = false}) async {
    if (append) {
      setState(() => loadingMore = true);
    } else {
      setState(() {
        loading = true;
        error = null;
        nextCursor = null;
      });
    }
    try {
      final query = <String, String>{'limit': '30'};
      if (append && nextCursor != null) query['cursor'] = nextCursor!;
      final suffix = Uri(queryParameters: query).query;
      final result = asMap(await widget.client.get('$_path?$suffix'));
      if (!mounted) return;
      setState(() {
        final items = asList(result['items']);
        for (final item in items) {
          final account = asMap(item);
          _followStore.seed(
            account,
            type: account['type']?.toString() ?? 'user',
            id: account['id']?.toString() ?? '',
          );
        }
        accounts = append ? [...accounts, ...items] : items;
        nextCursor = result['nextCursor']?.toString();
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

  Future<void> _toggleFollow(int index) async {
    try {
      await _followStore.toggle(asMap(accounts[index]));
    } catch (cause) {
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(cause.toString())));
    }
  }

  Future<void> _openProfile(Map<String, dynamic> account) async {
    await Navigator.of(context).push<void>(
      MaterialPageRoute<void>(
        builder: (_) => _SocialProfileScreen(
          client: widget.client,
          account: {
            'id': account['id'] ?? account['userId'],
            'type': account['type'] ?? 'user',
            'name': account['displayName'] ?? account['name'],
            'avatarUrl': account['avatarUrl'],
          },
          onMessage: _startMessage,
        ),
      ),
    );
  }

  Future<void> _startMessage(Map<String, dynamic> account) async {
    final id = account['id']?.toString() ?? '';
    final type = account['type']?.toString() ?? 'user';
    if (id.isEmpty) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          const SnackBar(
            content: Text('This profile is not available right now.'),
          ),
        );
      }
      return;
    }
    final target = switch (type) {
      'merchant' => {'merchantId': id},
      'business' => {'businessAccountId': id},
      _ => {'userId': id},
    };
    try {
      final result = asMap(
        await widget.client.post('/v1/social/conversations', {
          ...target,
          'body': 'Hello, I found your profile on delivery_app.',
        }),
      );
      if (!mounted) return;
      await Navigator.of(context).push<void>(
        MaterialPageRoute<void>(
          builder: (_) => _SocialConversationScreen(
            client: widget.client,
            conversation: {
              'id': result['id'],
              'status': result['status'],
              'counterpartName': account['displayName'] ?? account['name'],
              'createdByMe': true,
            },
          ),
        ),
      );
      await _load();
    } catch (cause) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(cause.toString())));
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final title = widget.kind == 'followers' ? 'Followers' : 'Following';
    return Scaffold(
      appBar: AppBar(title: Text(title)),
      body: loading && accounts.isEmpty
          ? ConnectingLoader(message: 'Loading accounts…', onRetry: _load)
          : error != null && accounts.isEmpty
          ? Center(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(error!, textAlign: TextAlign.center),
                  SizedBox(height: 10),
                  OutlinedButton.icon(
                    onPressed: () => _load(),
                    icon: Icon(Icons.refresh_rounded),
                    label: Text('Try again'),
                  ),
                ],
              ),
            )
          : accounts.isEmpty
          ? Center(child: Text('No ${title.toLowerCase()} yet.'))
          : RefreshIndicator(
              onRefresh: () => _load(),
              child: ListView.builder(
                controller: _scrollController,
                itemCount: accounts.length + (loadingMore ? 1 : 0),
                itemBuilder: (context, index) {
                  if (index >= accounts.length) {
                    return const Padding(
                      padding: EdgeInsets.all(20),
                      child: Center(child: CircularProgressIndicator()),
                    );
                  }
                  final account = _followStore.read(asMap(accounts[index]));
                  final name =
                      account['displayName']?.toString() ??
                      account['name']?.toString() ??
                      'Account';
                  final type = account['type']?.toString() ?? 'user';
                  final following = account['isFollowing'] == true;
                  final requested = account['followStatus'] == 'pending';
                  return ListTile(
                    minVerticalPadding: 8,
                    leading: _SocialAvatar(
                      client: widget.client,
                      url: account['avatarUrl']?.toString(),
                      name: name,
                      radius: 22,
                    ),
                    title: Text(
                      name,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                    ),
                    subtitle: Text(
                      type == 'merchant'
                          ? 'Merchant'
                          : type == 'business'
                          ? 'Business'
                          : 'Customer',
                    ),
                    onTap: () => _openProfile(account),
                    trailing: FilledButton.tonal(
                      onPressed: () => _toggleFollow(index),
                      child: Text(
                        requested
                            ? 'Requested'
                            : following
                            ? 'Following'
                            : 'Follow',
                      ),
                    ),
                  );
                },
              ),
            ),
    );
  }
}

class _ProfilePlaceMapPreview extends StatefulWidget {
  const _ProfilePlaceMapPreview({
    required this.client,
    required this.name,
    required this.latitude,
    required this.longitude,
    this.address,
  });

  final ApiClient client;
  final String name;
  final String? address;
  final double latitude;
  final double longitude;

  @override
  State<_ProfilePlaceMapPreview> createState() =>
      _ProfilePlaceMapPreviewState();
}

class _ProfilePlaceMapPreviewState extends State<_ProfilePlaceMapPreview> {
  String? _styleJson;
  bool _failed = false;
  Brightness? _lastBrightness;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final brightness = Theme.of(context).brightness;
    if (_lastBrightness != brightness) {
      _lastBrightness = brightness;
      unawaited(_loadStyle(brightness));
    }
  }

  Future<void> _loadStyle(
    Brightness brightness, {
    bool forceRefresh = false,
  }) async {
    final pref = MapLayerPreference.fromStorage(
      widget.client.storage.mapLayerMode,
    );
    final styleId = MapStyleCache.effectiveStyleId(pref, brightness);
    try {
      final loaded = await MapStyleCache.loadStyleJson(
        client: widget.client,
        storage: widget.client.storage,
        styleId: styleId,
        forceRefresh: forceRefresh,
      );
      if (!mounted) return;
      setState(() {
        _styleJson = loaded.styleJson;
        _failed = false;
      });
    } catch (_) {
      if (!mounted) return;
      setState(() => _failed = true);
    }
  }

  void _openFullScreen() {
    unawaited(
      Navigator.of(context).push<void>(
        MaterialPageRoute<void>(
          builder: (_) => AddressMapPickerScreen.viewPlace(
            client: widget.client,
            title: widget.name,
            initialLatitude: widget.latitude,
            initialLongitude: widget.longitude,
            initialAddress: widget.address,
            markers: [
              MapMarkerData(
                id: 'profile-place',
                kind: 'merchant',
                latitude: widget.latitude,
                longitude: widget.longitude,
                label: widget.name,
              ),
            ],
          ),
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final l10n = AppLocalizations.of(context);
    final styleJson = _styleJson;
    return ClipRRect(
      borderRadius: BorderRadius.circular(16),
      child: SizedBox(
        height: 156,
        child: _failed
            ? ColoredBox(
                color: theme.colorScheme.surfaceContainerHighest,
                child: Center(
                  child: TextButton.icon(
                    style: TextButton.styleFrom(
                      minimumSize: const Size(48, 48),
                    ),
                    onPressed: () => unawaited(
                      _loadStyle(theme.brightness, forceRefresh: true),
                    ),
                    icon: Icon(Icons.refresh_rounded, size: 18),
                    label: Text(l10n.mapRetry),
                  ),
                ),
              )
            : styleJson == null
            ? ColoredBox(
                color: theme.brightness == Brightness.dark
                    ? AppColors.surfaceHigh(context)
                    : AppColors.surfaceLow(context),
                child: Center(child: CircularProgressIndicator(strokeWidth: 2)),
              )
            : Semantics(
                button: true,
                label: l10n.mapExpandSemantics,
                child: GestureDetector(
                  onTap: _openFullScreen,
                  child: Stack(
                    fit: StackFit.expand,
                    children: [
                      IgnorePointer(
                        child: MapLibreMap(
                          styleString: styleJson,
                          initialCameraPosition: CameraPosition(
                            target: LatLng(widget.latitude, widget.longitude),
                            zoom: 14.5,
                          ),
                          compassEnabled: false,
                          rotateGesturesEnabled: false,
                          scrollGesturesEnabled: false,
                          tiltGesturesEnabled: false,
                          zoomGesturesEnabled: false,
                        ),
                      ),
                      Center(
                        child: Icon(
                          Icons.location_on_rounded,
                          color: AppColors.primary(context),
                          size: 36,
                        ),
                      ),
                      Positioned(
                        right: 8,
                        bottom: 8,
                        child: Material(
                          color: theme.colorScheme.surface.withValues(
                            alpha: 0.92,
                          ),
                          borderRadius: BorderRadius.circular(999),
                          elevation: 2,
                          child: Padding(
                            padding: const EdgeInsets.symmetric(
                              horizontal: 10,
                              vertical: 6,
                            ),
                            child: Row(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Icon(Icons.open_in_full_rounded, size: 14),
                                SizedBox(width: 4),
                                Text(
                                  l10n.mapExpandSemantics,
                                  style: theme.textTheme.labelSmall?.copyWith(
                                    fontWeight: FontWeight.w700,
                                  ),
                                ),
                              ],
                            ),
                          ),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
      ),
    );
  }
}

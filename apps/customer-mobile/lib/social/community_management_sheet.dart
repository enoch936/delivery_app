part of '../main.dart';

const _communityGroupCapabilities = <String>[
  'edit_info',
  'add_members',
  'remove_members',
  'approve_requests',
  'delete_messages',
  'pin_messages',
  'manage_channels',
  'manage_settings',
  'manage_permissions',
];

const _communityChannelCapabilities = <String>[
  'edit_channel',
  'boost_channel',
  'delete_messages',
  'pin_messages',
  'manage_admins',
];

String _prettyCapability(String capability) => capability
    .split('_')
    .map(
      (word) =>
          word.isEmpty ? word : '${word[0].toUpperCase()}${word.substring(1)}',
    )
    .join(' ');

/// Group/channel governance, ordered chat and channel boosts for a community.
class _CommunityManagementScreen extends StatefulWidget {
  const _CommunityManagementScreen({
    required this.client,
    required this.community,
    required this.onChanged,
  });

  final ApiClient client;
  final Map<String, dynamic> community;
  final VoidCallback onChanged;

  @override
  State<_CommunityManagementScreen> createState() =>
      _CommunityManagementScreenState();
}

class _CommunityManagementScreenState
    extends State<_CommunityManagementScreen> {
  String get communityId => widget.community['id'].toString();
  int _tab = 0;
  bool loading = true;
  String? error;
  Map<String, dynamic> details = {};
  List<Map<String, dynamic>> members = [];
  List<Map<String, dynamic>> requests = [];
  List<Map<String, dynamic>> channels = [];
  String? selectedChannelId;

  List<String> get permissions {
    if (details['isOwner'] == true) return _communityGroupCapabilities;
    return asList(details['permissions']).map((e) => e.toString()).toList();
  }

  List<String> get channelPermissions {
    final channelCaps = selectedChannelId == null
        ? <String>[]
        : asList(asMap(details['channelPermissions'])[selectedChannelId])
              .map((e) => e.toString())
              .toList();
    return {...permissions, ...channelCaps}.toList();
  }

  bool get isMember =>
      details['isOwner'] == true ||
      details['membershipStatus']?.toString() == 'active';

  bool get _isManager {
    final role = details['memberRole']?.toString();
    return details['isOwner'] == true || role == 'admin' || role == 'moderator';
  }

  @override
  void initState() {
    super.initState();
    unawaited(_load());
  }

  Future<void> _load({bool quiet = false}) async {
    if (!quiet && mounted) {
      setState(() {
        loading = true;
        error = null;
      });
    }
    try {
      final results = await Future.wait<dynamic>([
        widget.client.get('/v1/communities/$communityId'),
        widget.client.get('/v1/communities/$communityId/members?limit=100'),
        widget.client.get('/v1/communities/$communityId/channels'),
        widget.client
            .get('/v1/social/communities/$communityId/requests?limit=50')
            .catchError((_) => <String, dynamic>{'items': <dynamic>[]}),
      ]);
      if (!mounted) return;
      final nextDetails = asMap(results[0]);
      final memberResult = asMap(results[1]);
      setState(() {
        details = nextDetails;
        members = asList(memberResult['members']);
        requests = asList(memberResult['requests']).isNotEmpty
            ? asList(memberResult['requests'])
            : asList(asMap(results[3])['items']);
        channels = asList(results[2])
            .map((e) => Map<String, dynamic>.from(asMap(e)))
            .toList();
        loading = false;
        error = null;
      });
      widget.onChanged();
    } catch (cause) {
      if (mounted) {
        setState(() {
          loading = false;
          error = cause.toString();
        });
      }
    }
  }

  Future<void> _post(String path, [Map<String, dynamic>? body]) async {
    try {
      await widget.client.post(path, body ?? const {});
      await _load(quiet: true);
    } catch (cause) {
      if (mounted) _showMessage(cause.toString());
    }
  }

  Future<void> _patch(String path, Map<String, dynamic> body) async {
    try {
      await widget.client.patch(path, body);
      await _load(quiet: true);
    } catch (cause) {
      if (mounted) _showMessage(cause.toString());
    }
  }

  void _showMessage(String text) {
    if (!mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  Future<void> _createChannel() async {
    final name = TextEditingController();
    final slug = TextEditingController();
    final description = TextEditingController();
    var visibility = 'public';
    var readOnly = false;
    var isAnnouncement = false;
    final created = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          title: Text('Create a channel'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextField(
                  controller: name,
                  maxLength: 80,
                  decoration: const InputDecoration(labelText: 'Channel name'),
                ),
                TextField(
                  controller: slug,
                  maxLength: 60,
                  decoration: const InputDecoration(
                    labelText: 'URL name (lowercase, hyphens)',
                  ),
                ),
                TextField(
                  controller: description,
                  maxLength: 500,
                  maxLines: 2,
                  decoration: const InputDecoration(labelText: 'Description'),
                ),
                DropdownButtonFormField<String>(
                  initialValue: visibility,
                  decoration: const InputDecoration(labelText: 'Visibility'),
                  items: const [
                    DropdownMenuItem(value: 'public', child: Text('Public')),
                    DropdownMenuItem(
                      value: 'private',
                      child: Text('Editors only'),
                    ),
                  ],
                  onChanged: (value) =>
                      setDialogState(() => visibility = value ?? 'public'),
                ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text('Read only'),
                  subtitle: Text('Only managers can post messages'),
                  value: readOnly,
                  onChanged: (v) => setDialogState(() => readOnly = v),
                ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text('Announcement channel'),
                  subtitle: Text('Highlight as announcements'),
                  value: isAnnouncement,
                  onChanged: (v) => setDialogState(() => isAnnouncement = v),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: Text('Cancel'),
            ),
            FilledButton(
              onPressed: () {
                if (name.text.trim().length < 2 ||
                    !RegExp(r'^[a-z0-9][a-z0-9-]{2,59}$')
                        .hasMatch(slug.text.trim().toLowerCase())) {
                  _showMessage(
                    'Use a 2–80 character name and a 3–60 character lowercase URL name.',
                  );
                  return;
                }
                Navigator.pop(dialogContext, true);
              },
              child: Text('Create'),
            ),
          ],
        ),
      ),
    );
    final payload = {
      'name': name.text.trim(),
      'slug': slug.text.trim().toLowerCase(),
      'description': description.text.trim(),
      'visibility': visibility,
      'readOnly': readOnly,
      'isAnnouncement': isAnnouncement,
    };
    name.dispose();
    slug.dispose();
    description.dispose();
    if (created != true) return;
    await _post('/v1/communities/$communityId/channels', payload);
  }

  Future<void> _editChannel(Map<String, dynamic> channel) async {
    final channelId = channel['id']?.toString();
    if (channelId == null) return;
    final name = TextEditingController(text: channel['name']?.toString() ?? '');
    final description = TextEditingController(
      text: channel['description']?.toString() ?? '',
    );
    var visibility = channel['visibility']?.toString() ?? 'public';
    var readOnly = channel['readOnly'] == true;
    var isAnnouncement = channel['isAnnouncement'] == true;
    final saved = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          title: Text('Edit channel'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextField(
                  controller: name,
                  maxLength: 80,
                  decoration: const InputDecoration(labelText: 'Channel name'),
                ),
                TextField(
                  controller: description,
                  maxLength: 500,
                  maxLines: 2,
                  decoration: const InputDecoration(labelText: 'Description'),
                ),
                DropdownButtonFormField<String>(
                  initialValue: visibility,
                  decoration: const InputDecoration(labelText: 'Visibility'),
                  items: const [
                    DropdownMenuItem(value: 'public', child: Text('Public')),
                    DropdownMenuItem(
                      value: 'private',
                      child: Text('Editors only'),
                    ),
                  ],
                  onChanged: (value) =>
                      setDialogState(() => visibility = value ?? 'public'),
                ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text('Read only'),
                  value: readOnly,
                  onChanged: (v) => setDialogState(() => readOnly = v),
                ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text('Announcement channel'),
                  value: isAnnouncement,
                  onChanged: (v) => setDialogState(() => isAnnouncement = v),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(dialogContext, true),
              child: Text('Save'),
            ),
          ],
        ),
      ),
    );
    final payload = {
      'name': name.text.trim(),
      'description': description.text.trim(),
      'visibility': visibility,
      'readOnly': readOnly,
      'isAnnouncement': isAnnouncement,
    };
    name.dispose();
    description.dispose();
    if (saved != true) return;
    await _patch('/v1/communities/$communityId/channels/$channelId', payload);
  }

  Future<void> _editCommunity() async {
    final name = TextEditingController(text: details['name']?.toString() ?? '');
    final description = TextEditingController(
      text: details['description']?.toString() ?? '',
    );
    final rules = TextEditingController(
      text: details['rules']?.toString() ?? '',
    );
    var approval = details['joinRequiresApproval'] == true;
    var visibility = details['visibility']?.toString() ?? 'public';
    final saved = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          title: Text('Community settings'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                TextField(
                  controller: name,
                  maxLength: 80,
                  decoration: const InputDecoration(labelText: 'Name'),
                ),
                TextField(
                  controller: description,
                  maxLength: 1200,
                  maxLines: 3,
                  decoration: const InputDecoration(labelText: 'Description'),
                ),
                TextField(
                  controller: rules,
                  maxLength: 2000,
                  maxLines: 4,
                  decoration: const InputDecoration(
                    labelText: 'Rules',
                    hintText: 'Community guidelines shown to members',
                  ),
                ),
                SwitchListTile(
                  contentPadding: EdgeInsets.zero,
                  title: Text('Approve join requests'),
                  subtitle: Text('New members need an admin approval'),
                  value: approval,
                  onChanged: (value) => setDialogState(() => approval = value),
                ),
                DropdownButtonFormField<String>(
                  initialValue: visibility,
                  decoration: const InputDecoration(labelText: 'Visibility'),
                  items: const [
                    DropdownMenuItem(value: 'public', child: Text('Public')),
                    DropdownMenuItem(value: 'private', child: Text('Private')),
                  ],
                  onChanged: (value) =>
                      setDialogState(() => visibility = value ?? 'public'),
                ),
              ],
            ),
          ),
          actions: [
            TextButton(
              onPressed: () => Navigator.pop(dialogContext),
              child: Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(dialogContext, true),
              child: Text('Save'),
            ),
          ],
        ),
      ),
    );
    final payload = {
      'name': name.text.trim(),
      'description': description.text.trim(),
      'rules': rules.text.trim().isEmpty ? null : rules.text.trim(),
      'joinRequiresApproval': approval,
      'visibility': visibility,
    };
    name.dispose();
    description.dispose();
    rules.dispose();
    if (saved != true) return;
    await _patch('/v1/communities/$communityId', payload);
  }

  Future<void> _choosePermission(Map<String, dynamic> member) async {
    final targetId = member['userId']?.toString();
    if (targetId == null) return;
    final scope = selectedChannelId == null ? 'group' : 'channel';
    final options = scope == 'group'
        ? _communityGroupCapabilities
        : _communityChannelCapabilities;
    final granted = <String>{
      ...asList(member['capabilities']).map((e) => e.toString()),
    };
    await showModalBottomSheet<void>(
      context: context,
      builder: (sheetContext) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            Padding(
              padding: const EdgeInsets.all(16),
              child: Text(
                'Permissions · ${member['displayName'] ?? 'Member'}',
                style: Theme.of(sheetContext).textTheme.titleMedium,
              ),
            ),
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Text(
                scope == 'group'
                    ? 'Group capabilities'
                    : 'Channel capabilities · ${channels.firstWhere((c) => c['id'] == selectedChannelId, orElse: () => const {})['name'] ?? 'channel'}',
                style: Theme.of(sheetContext).textTheme.bodySmall,
              ),
            ),
            ...options.map(
              (capability) => SwitchListTile(
                title: Text(_prettyCapability(capability)),
                value: granted.contains(capability),
                onChanged: (enabled) async {
                  final path = enabled
                      ? '/v1/communities/$communityId/permissions'
                      : '/v1/communities/$communityId/permissions/revoke';
                  Navigator.pop(sheetContext);
                  await _post(path, {
                    'targetUserId': targetId,
                    'scope': scope,
                    'capability': capability,
                    if (scope == 'channel') 'channelId': selectedChannelId,
                  });
                },
              ),
            ),
          ],
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final title =
        details['name']?.toString() ??
        widget.community['name']?.toString() ??
        'Community';
    return Scaffold(
      appBar: AppBar(
        title: Text(title),
        actions: [
          IconButton(
            onPressed: () => unawaited(_load()),
            icon: Icon(Icons.refresh),
            tooltip: 'Refresh',
          ),
        ],
      ),
      body: loading
          ? ConnectingLoader(message: 'Loading community…', onRetry: _load)
          : Column(
              children: [
                if (error != null)
                  Padding(
                    padding: const EdgeInsets.all(12),
                    child: Text(
                      error!,
                      style: TextStyle(color: AppColors.error(context)),
                    ),
                  ),
                SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  padding: const EdgeInsets.symmetric(
                    horizontal: 12,
                    vertical: 8,
                  ),
                  child: Row(
                    children: [
                      for (final entry in const {
                        0: 'Chat',
                        1: 'Channels',
                        2: 'People',
                        3: 'Settings',
                      }.entries) ...[
                        ChoiceChip(
                          label: Text(entry.value),
                          selected: _tab == entry.key,
                          onSelected: (_) => setState(() => _tab = entry.key),
                        ),
                        SizedBox(width: 8),
                      ],
                    ],
                  ),
                ),
                Expanded(
                  child: switch (_tab) {
                    0 => _chatTab(),
                    1 => _channelsTab(),
                    2 => _peopleTab(),
                    _ => _settingsTab(),
                  },
                ),
              ],
            ),
    );
  }

  Widget _chatTab() {
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.only(top: 8),
        children: [
          CommunityChatWidget(
            key: const Key('community-management-chat'),
            client: widget.client,
            communityId: communityId,
            channels: channels,
            selectedChannelId: selectedChannelId,
            onChannelChanged: (id) => setState(() => selectedChannelId = id),
            isManager: _isManager,
            canPost: isMember,
            communityType: details['communityType']?.toString() ?? 'group',
            realtime: widget.client.realtime,
            memberNames: {
              for (final m in members)
                if (m['userId'] != null)
                  m['userId'].toString():
                      (m['displayName']?.toString() ?? 'Member'),
            },
          ),
        ],
      ),
    );
  }

  Widget _channelsTab() => ListView(
    padding: const EdgeInsets.all(16),
    children: [
      Row(
        children: [
          Expanded(
            child: Text(
              'Channels',
              style: Theme.of(context).textTheme.titleLarge
                  ?.copyWith(fontWeight: FontWeight.w800),
            ),
          ),
          if (permissions.contains('manage_channels'))
            FilledButton.icon(
              onPressed: _createChannel,
              icon: Icon(Icons.add),
              label: Text('New'),
            ),
        ],
      ),
      SizedBox(height: 8),
      if (channels.isEmpty)
        const Card(
          child: ListTile(
            title: Text('No channels yet'),
            subtitle: Text(
              'Create a channel for announcements, topics or boosts.',
            ),
          ),
        ),
      ...channels.map(
        (channel) => Card(
          child: ListTile(
            leading: Icon(
              channel['isAnnouncement'] == true
                  ? Icons.campaign_outlined
                  : Icons.tag,
            ),
            title: Row(
              children: [
                Expanded(child: Text(channel['name']?.toString() ?? 'Channel')),
                if (channel['readOnly'] == true)
                  const Padding(
                    padding: EdgeInsets.only(left: 6),
                    child: Icon(Icons.lock_outline, size: 16),
                  ),
                if (channel['isAnnouncement'] == true)
                  const Padding(
                    padding: EdgeInsets.only(left: 6),
                    child: Icon(Icons.campaign, size: 16),
                  ),
              ],
            ),
            subtitle: Text(
              '${channel['description']?.toString() ?? ''} · ${channel['boostCount'] ?? 0} boosts',
            ),
            isThreeLine: (channel['description']?.toString() ?? '').isNotEmpty,
            trailing: Wrap(
              children: [
                if (channelPermissions.contains('edit_channel') ||
                    details['isOwner'] == true)
                  IconButton(
                    tooltip: 'Edit channel',
                    onPressed: () => unawaited(_editChannel(channel)),
                    icon: Icon(Icons.edit_outlined),
                  ),
                IconButton(
                  tooltip: 'Boost channel',
                  onPressed:
                      channelPermissions.contains('boost_channel') ||
                          details['isOwner'] == true
                      ? () => _post(
                          '/v1/communities/$communityId/channels/${channel['id']}/boost',
                        )
                      : null,
                  icon: Icon(Icons.rocket_launch_outlined),
                ),
                TextButton(
                  onPressed: () async {
                    setState(
                      () => selectedChannelId = channel['id']?.toString(),
                    );
                    await _load(quiet: true);
                    if (mounted) setState(() => _tab = 0);
                  },
                  child: Text('Open'),
                ),
              ],
            ),
          ),
        ),
      ),
    ],
  );

  Widget _peopleTab() => ListView(
    padding: const EdgeInsets.all(16),
    children: [
      Text(
        'Members & permissions',
        style: Theme.of(context).textTheme.titleLarge
            ?.copyWith(fontWeight: FontWeight.w800),
      ),
      SizedBox(height: 6),
      Text(
        selectedChannelId == null
            ? 'Group permissions · use Permissions to assign group admins.'
            : 'Channel permissions · ${channels.firstWhere((c) => c['id'] == selectedChannelId, orElse: () => const {})['name'] ?? 'channel'}. Use Permissions to assign channel admins and boost rights.',
        style: Theme.of(context).textTheme.bodySmall,
      ),
      if (permissions.contains('approve_requests') && requests.isNotEmpty) ...[
        SizedBox(height: 12),
        Text('Pending join requests'),
        ...requests.map(
          (request) => Card(
            child: ListTile(
              title: Text(request['displayName']?.toString() ?? 'Member'),
              subtitle: Text('@${request['handle'] ?? 'member'}'),
              trailing: Wrap(
                children: [
                  TextButton(
                    onPressed: () => _post(
                      '/v1/social/communities/$communityId/requests/${request['userId']}/respond',
                      {'decision': 'decline'},
                    ),
                    child: Text('Decline'),
                  ),
                  FilledButton.tonal(
                    onPressed: () => _post(
                      '/v1/social/communities/$communityId/requests/${request['userId']}/respond',
                      {'decision': 'accept'},
                    ),
                    child: Text('Approve'),
                  ),
                ],
              ),
            ),
          ),
        ),
      ],
      SizedBox(height: 12),
      ...members.map(
        (member) => Card(
          child: ListTile(
            leading: CircleAvatar(child: Icon(Icons.person_outline)),
            title: Text(member['displayName']?.toString() ?? 'Member'),
            subtitle: Text(
              member['role']?.toString() == 'owner'
                  ? 'Owner · all permissions'
                  : (asList(member['capabilities'])
                            .map((cap) => _prettyCapability(cap.toString()))
                            .join(', ')
                            .isEmpty
                        ? 'Member'
                        : asList(member['capabilities'])
                              .map((cap) => _prettyCapability(cap.toString()))
                              .join(', ')),
            ),
            trailing:
                (permissions.contains('manage_permissions') ||
                        (selectedChannelId != null &&
                            channelPermissions.contains('manage_admins')) ||
                        details['isOwner'] == true) &&
                    member['role']?.toString() != 'owner'
                ? TextButton(
                    onPressed: () => unawaited(_choosePermission(member)),
                    child: Text('Permissions'),
                  )
                : null,
          ),
        ),
      ),
    ],
  );

  Widget _settingsTab() => ListView(
    padding: const EdgeInsets.all(16),
    children: [
      Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                'About this community',
                style: Theme.of(context).textTheme.titleMedium,
              ),
              SizedBox(height: 8),
              Text(details['description']?.toString() ?? ''),
              SizedBox(height: 12),
              Text(
                'Rules',
                style: Theme.of(context).textTheme.titleSmall
                    ?.copyWith(fontWeight: FontWeight.w800),
              ),
              SizedBox(height: 4),
              Text(
                details['rules']?.toString() ??
                    'No rules have been published yet.',
              ),
              SizedBox(height: 12),
              Row(
                children: [
                  Icon(
                    details['joinRequiresApproval'] == true
                        ? Icons.approval_outlined
                        : Icons.lock_open_outlined,
                    size: 18,
                  ),
                  SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      details['joinRequiresApproval'] == true
                          ? 'Join requests require approval by the owner or admins with approve permission.'
                          : 'Anyone can join this community.',
                    ),
                  ),
                ],
              ),
              if (permissions.contains('manage_settings') ||
                  permissions.contains('edit_info') ||
                  details['isOwner'] == true) ...[
                SizedBox(height: 12),
                FilledButton.tonalIcon(
                  onPressed: _editCommunity,
                  icon: Icon(Icons.edit_outlined),
                  label: Text('Edit community'),
                ),
              ],
            ],
          ),
        ),
      ),
    ],
  );
}

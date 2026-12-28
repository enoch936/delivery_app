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
    .map((word) => word.isEmpty ? word : '${word[0].toUpperCase()}${word.substring(1)}')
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
  List<Map<String, dynamic>> messages = [];
  String? selectedChannelId;
  final messageController = TextEditingController();
  StreamSubscription<RealtimeEvent>? _realtimeSub;
  int _lastSeq = 0;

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

  @override
  void initState() {
    super.initState();
    _realtimeSub = widget.client.realtime.events.listen(_onRealtime);
    unawaited(_load());
  }

  @override
  void dispose() {
    _realtimeSub?.cancel();
    widget.client.realtime.unsubscribeCommunity(communityId);
    messageController.dispose();
    super.dispose();
  }

  void _onRealtime(RealtimeEvent event) {
    if (event.type != RealtimeEventType.communityEvent &&
        event.type != RealtimeEventType.communityResume) {
      return;
    }
    final data = event.data;
    if (data['communityId']?.toString() != communityId) return;
    if (!mounted) return;
    unawaited(_load(quiet: true));
  }

  Future<void> _load({bool quiet = false}) async {
    if (!quiet && mounted) {
      setState(() {
        loading = true;
        error = null;
      });
    }
    try {
      final channelParam = selectedChannelId == null
          ? ''
          : '&channelId=$selectedChannelId';
      final results = await Future.wait<dynamic>([
        widget.client.get('/v1/communities/$communityId'),
        widget.client.get('/v1/communities/$communityId/members?limit=100'),
        widget.client.get('/v1/communities/$communityId/channels'),
        widget.client.get(
          '/v1/communities/$communityId/messages?limit=50$channelParam',
        ),
        widget.client
            .get('/v1/social/communities/$communityId/requests?limit=50')
            .catchError((_) => <String, dynamic>{'items': <dynamic>[]}),
      ]);
      if (!mounted) return;
      final nextDetails = asMap(results[0]);
      final memberResult = asMap(results[1]);
      final nextMessages = asList(asMap(results[3])['items']);
      final nextSeq = nextMessages.isEmpty
          ? _lastSeq
          : nextMessages
              .map((item) => (asMap(item)['seq'] as num?)?.toInt() ?? 0)
              .reduce(max);
      setState(() {
        details = nextDetails;
        members = asList(memberResult['members']);
        requests = asList(memberResult['requests']).isNotEmpty
            ? asList(memberResult['requests'])
            : asList(asMap(results[4])['items']);
        channels = asList(results[2]);
        messages = nextMessages;
        _lastSeq = max(_lastSeq, nextSeq);
        loading = false;
        error = null;
      });
      widget.client.realtime.subscribeCommunity(
        communityId,
        channelId: selectedChannelId,
        sinceSeq: _lastSeq,
      );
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

  Future<void> _sendMessage() async {
    final body = messageController.text.trim();
    if (body.isEmpty) return;
    messageController.clear();
    await _post('/v1/communities/$communityId/messages', {
      'body': body,
      if (selectedChannelId != null) 'channelId': selectedChannelId,
    });
  }

  Future<void> _createChannel() async {
    final name = TextEditingController();
    final slug = TextEditingController();
    final description = TextEditingController();
    var visibility = 'public';
    final created = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          title: const Text('Create a channel'),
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
                  decoration: const InputDecoration(
                    labelText: 'Description',
                  ),
                ),
                DropdownButtonFormField<String>(
                  initialValue: visibility,
                  decoration: const InputDecoration(labelText: 'Visibility'),
                  items: const [
                    DropdownMenuItem(value: 'public', child: Text('Public')),
                    DropdownMenuItem(
                        value: 'private', child: Text('Editors only')),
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
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () {
                if (name.text.trim().length < 2 ||
                    !RegExp(r'^[a-z0-9][a-z0-9-]{2,59}$')
                        .hasMatch(slug.text.trim().toLowerCase())) {
                  _showMessage(
                      'Use a 2–80 character name and a 3–60 character lowercase URL name.');
                  return;
                }
                Navigator.pop(dialogContext, true);
              },
              child: const Text('Create'),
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
    };
    name.dispose();
    slug.dispose();
    description.dispose();
    if (created != true) return;
    await _post('/v1/communities/$communityId/channels', payload);
  }

  Future<void> _editCommunity() async {
    final name = TextEditingController(text: details['name']?.toString() ?? '');
    final description =
        TextEditingController(text: details['description']?.toString() ?? '');
    final rules = TextEditingController(text: details['rules']?.toString() ?? '');
    var approval = details['joinRequiresApproval'] == true;
    var visibility = details['visibility']?.toString() ?? 'public';
    final saved = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => StatefulBuilder(
        builder: (context, setDialogState) => AlertDialog(
          title: const Text('Community settings'),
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
                  title: const Text('Approve join requests'),
                  subtitle: const Text('New members need an admin approval'),
                  value: approval,
                  onChanged: (value) =>
                      setDialogState(() => approval = value),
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
              child: const Text('Cancel'),
            ),
            FilledButton(
              onPressed: () => Navigator.pop(dialogContext, true),
              child: const Text('Save'),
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
    final title = details['name']?.toString() ??
        widget.community['name']?.toString() ??
        'Community';
    return Scaffold(
      appBar: AppBar(
        title: Text(title),
        actions: [
          IconButton(
            onPressed: () => unawaited(_load()),
            icon: const Icon(Icons.refresh),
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
                      style: const TextStyle(color: Color(0xFFB3261E)),
                    ),
                  ),
                SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  padding: const EdgeInsets.symmetric(
                      horizontal: 12, vertical: 8),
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
                          onSelected: (_) =>
                              setState(() => _tab = entry.key),
                        ),
                        const SizedBox(width: 8),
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
    final canPost = isMember &&
        (selectedChannelId == null ||
            channelPermissions.contains('edit_channel') ||
            channelPermissions.contains('boost_channel') ||
            details['isOwner'] == true);
    return Column(
      children: [
        SizedBox(
          height: 48,
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
            children: [
              ChoiceChip(
                label: const Text('Group'),
                selected: selectedChannelId == null,
                onSelected: (_) async {
                  setState(() => selectedChannelId = null);
                  await _load(quiet: true);
                },
              ),
              const SizedBox(width: 8),
              ...channels.map(
                (channel) => Padding(
                  padding: const EdgeInsets.only(right: 8),
                  child: ChoiceChip(
                    label: Text(channel['name']?.toString() ?? 'Channel'),
                    selected: selectedChannelId == channel['id']?.toString(),
                    onSelected: (_) async {
                      setState(
                          () => selectedChannelId = channel['id']?.toString());
                      await _load(quiet: true);
                    },
                  ),
                ),
              ),
            ],
          ),
        ),
        Expanded(
          child: messages.isEmpty
              ? const Center(child: Text('No messages in this room yet.'))
              : ListView.builder(
                  padding: const EdgeInsets.all(12),
                  itemCount: messages.length,
                  itemBuilder: (context, index) {
                    final message = messages[index];
                    final canModerate =
                        channelPermissions.contains('delete_messages') ||
                            channelPermissions.contains('pin_messages');
                    return Card(
                      child: ListTile(
                        title: Text(
                          message['senderName']?.toString() ?? 'Member',
                          style: const TextStyle(fontWeight: FontWeight.w700),
                        ),
                        subtitle: Text(message['body']?.toString() ?? ''),
                        trailing: canModerate
                            ? PopupMenuButton<String>(
                                onSelected: (action) => _post(
                                  '/v1/communities/$communityId/messages/${message['id']}/$action',
                                ),
                                itemBuilder: (_) => const [
                                  PopupMenuItem(
                                      value: 'pin', child: Text('Pin')),
                                  PopupMenuItem(
                                      value: 'unpin', child: Text('Unpin')),
                                  PopupMenuItem(
                                      value: 'delete', child: Text('Delete')),
                                ],
                              )
                            : null,
                      ),
                    );
                  },
                ),
        ),
        SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(12),
            child: Row(
              children: [
                Expanded(
                  child: TextField(
                    controller: messageController,
                    enabled: canPost,
                    maxLength: 4000,
                    decoration: const InputDecoration(
                      labelText: 'Message',
                      border: OutlineInputBorder(),
                    ),
                    onSubmitted: (_) => unawaited(_sendMessage()),
                  ),
                ),
                const SizedBox(width: 8),
                IconButton.filled(
                  onPressed: canPost ? _sendMessage : null,
                  icon: const Icon(Icons.send),
                ),
              ],
            ),
          ),
        ),
      ],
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
                  icon: const Icon(Icons.add),
                  label: const Text('New'),
                ),
            ],
          ),
          const SizedBox(height: 8),
          if (channels.isEmpty)
            const Card(
              child: ListTile(
                title: Text('No channels yet'),
                subtitle: Text(
                    'Create a channel for announcements, topics or boosts.'),
              ),
            ),
          ...channels.map(
            (channel) => Card(
              child: ListTile(
                leading: const Icon(Icons.campaign_outlined),
                title: Text(channel['name']?.toString() ?? 'Channel'),
                subtitle: Text(
                  '${channel['description']?.toString() ?? ''} · ${channel['boostCount'] ?? 0} boosts',
                ),
                trailing: Wrap(
                  children: [
                    IconButton(
                      tooltip: 'Boost channel',
                      onPressed: channelPermissions.contains('boost_channel') ||
                              details['isOwner'] == true
                          ? () => _post(
                                  '/v1/communities/$communityId/channels/${channel['id']}/boost')
                          : null,
                      icon: const Icon(Icons.rocket_launch_outlined),
                    ),
                    TextButton(
                      onPressed: () async {
                        setState(
                            () => selectedChannelId = channel['id']?.toString());
                        await _load(quiet: true);
                        if (mounted) setState(() => _tab = 0);
                      },
                      child: const Text('Open'),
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
          const SizedBox(height: 6),
          Text(
            selectedChannelId == null
                ? 'Group permissions · use Permissions to assign group admins.'
                : 'Channel permissions · ${channels.firstWhere((c) => c['id'] == selectedChannelId, orElse: () => const {})['name'] ?? 'channel'}. Use Permissions to assign channel admins and boost rights.',
            style: Theme.of(context).textTheme.bodySmall,
          ),
          if (permissions.contains('approve_requests') &&
              requests.isNotEmpty) ...[
            const SizedBox(height: 12),
            const Text('Pending join requests'),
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
                        child: const Text('Decline'),
                      ),
                      FilledButton.tonal(
                        onPressed: () => _post(
                          '/v1/social/communities/$communityId/requests/${request['userId']}/respond',
                          {'decision': 'accept'},
                        ),
                        child: const Text('Approve'),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ],
          const SizedBox(height: 12),
          ...members.map(
            (member) => Card(
              child: ListTile(
                leading: const CircleAvatar(child: Icon(Icons.person_outline)),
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
                trailing: (permissions.contains('manage_permissions') ||
                            (selectedChannelId != null &&
                                channelPermissions.contains('manage_admins')) ||
                            details['isOwner'] == true) &&
                        member['role']?.toString() != 'owner'
                    ? TextButton(
                        onPressed: () => unawaited(_choosePermission(member)),
                        child: const Text('Permissions'),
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
                  const SizedBox(height: 8),
                  Text(details['description']?.toString() ?? ''),
                  const SizedBox(height: 12),
                  Text(
                    'Rules',
                    style: Theme.of(context).textTheme.titleSmall
                        ?.copyWith(fontWeight: FontWeight.w800),
                  ),
                  const SizedBox(height: 4),
                  Text(details['rules']?.toString() ??
                      'No rules have been published yet.'),
                  const SizedBox(height: 12),
                  Row(
                    children: [
                      Icon(
                        details['joinRequiresApproval'] == true
                            ? Icons.approval_outlined
                            : Icons.lock_open_outlined,
                        size: 18,
                      ),
                      const SizedBox(width: 8),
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
                    const SizedBox(height: 12),
                    FilledButton.tonalIcon(
                      onPressed: _editCommunity,
                      icon: const Icon(Icons.edit_outlined),
                      label: const Text('Edit community'),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ],
      );
}

part of '../main.dart';

/// Order-scoped courier profile: identity, verification, experience, vehicle,
/// contact options and the courier's customer reviews.
class CourierProfileScreen extends StatefulWidget {
  const CourierProfileScreen({
    super.key,
    required this.client,
    required this.orderId,
    required this.onChat,
    required this.onCall,
  });

  final ApiClient client;
  final String orderId;
  final VoidCallback onChat;
  final ValueChanged<String?> onCall;

  @override
  State<CourierProfileScreen> createState() => _CourierProfileScreenState();
}

class _CourierProfileScreenState extends State<CourierProfileScreen> {
  bool loading = true;
  String? error;
  Map<String, dynamic>? courier;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => error = null);
    try {
      final result = asMap(
        await widget.client.get('/v1/orders/${widget.orderId}/courier'),
      );
      if (!mounted) return;
      setState(() {
        courier = result['courier'] is Map ? asMap(result['courier']) : null;
      });
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('Your courier')),
      body: Builder(
        builder: (context) {
          if (loading) {
            return const Center(child: CircularProgressIndicator());
          }
          if (error != null) {
            return ListView(
              padding: const EdgeInsets.all(24),
              children: [
                Text(
                  'Could not load the courier profile.\n$error',
                  textAlign: TextAlign.center,
                  style: const TextStyle(color: Colors.grey),
                ),
                const SizedBox(height: 12),
                Center(
                  child: FilledButton.tonal(
                    onPressed: _load,
                    child: const Text('Try again'),
                  ),
                ),
              ],
            );
          }
          if (courier == null) {
            return const Center(
              child: Padding(
                padding: EdgeInsets.all(32),
                child: Text(
                  'No courier has been assigned to this order yet.',
                  textAlign: TextAlign.center,
                  style: TextStyle(color: Colors.grey),
                ),
              ),
            );
          }
          return RefreshIndicator(
            onRefresh: _load,
            child: ListView(
              padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
              children: [
                _IdentityCard(courier: courier!),
                const SizedBox(height: 12),
                _StatsRow(courier: courier!),
                const SizedBox(height: 12),
                _VehicleCard(courier: courier!),
                const SizedBox(height: 12),
                _StatusCard(courier: courier!),
                const SizedBox(height: 16),
                Row(
                  children: [
                    Expanded(
                      child: FilledButton.icon(
                        onPressed: widget.onChat,
                        icon: const Icon(Icons.chat_bubble_rounded, size: 18),
                        label: const Text('Chat'),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: OutlinedButton.icon(
                        onPressed: () => widget.onCall(
                          asMap(courier!['contact'])['phoneE164']?.toString(),
                        ),
                        icon: const Icon(Icons.call_rounded, size: 18),
                        label: const Text('Call'),
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 24),
                _ReviewsSection(reviews: asMap(courier!['reviews'])),
              ],
            ),
          );
        },
      ),
    );
  }
}

class _IdentityCard extends StatelessWidget {
  const _IdentityCard({required this.courier});

  final Map<String, dynamic> courier;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final name = courier['displayName']?.toString().trim();
    final displayName = name == null || name.isEmpty ? 'Delivery courier' : name;
    final avatarUrl = courier['avatarUrl']?.toString();
    final rating = (courier['ratingAverage'] as num?)?.toDouble() ?? 0;
    final ratingCount = (courier['ratingCount'] as num?)?.toInt() ?? 0;
    final verification = asMap(courier['verification']);
    final verified = verification['verified'] == true;
    final memberSince = _monthYear(courier['memberSince']?.toString());
    return Column(
      children: [
        Row(
          children: [
            ClipOval(
              child: SizedBox(
                width: 76,
                height: 76,
                child: avatarUrl == null || avatarUrl.isEmpty
                    ? Container(
                        color: theme.colorScheme.primaryContainer,
                        alignment: Alignment.center,
                        child: Text(
                          displayName.characters.first.toUpperCase(),
                          style: theme.textTheme.headlineSmall?.copyWith(
                            fontWeight: FontWeight.w800,
                            color: theme.colorScheme.onPrimaryContainer,
                          ),
                        ),
                      )
                    : Image.network(
                        _assetUrl(avatarUrl),
                        fit: BoxFit.cover,
                        errorBuilder: (_, _, _) => Container(
                          color: theme.colorScheme.primaryContainer,
                          alignment: Alignment.center,
                          child: Text(
                            displayName.characters.first.toUpperCase(),
                            style: theme.textTheme.headlineSmall?.copyWith(
                              fontWeight: FontWeight.w800,
                            ),
                          ),
                        ),
                      ),
              ),
            ),
            const SizedBox(width: 16),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    displayName,
                    style: theme.textTheme.titleLarge?.copyWith(
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Row(
                    children: [
                      const Icon(
                        Icons.star_rounded,
                        size: 16,
                        color: Color(0xFFE0A15A),
                      ),
                      const SizedBox(width: 4),
                      Text(
                        ratingCount == 0
                            ? 'New courier'
                            : '${rating.toStringAsFixed(1)} · $ratingCount ${ratingCount == 1 ? 'review' : 'reviews'}',
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: theme.colorScheme.onSurfaceVariant,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 6),
                  Wrap(
                    spacing: 6,
                    runSpacing: 6,
                    children: [
                      _Badge(
                        label: verified ? 'Verified courier' : 'Verification pending',
                        icon: verified
                            ? Icons.verified_rounded
                            : Icons.hourglass_empty_rounded,
                        color: verified
                            ? const Color(0xFF2E7D5B)
                            : const Color(0xFFB26A00),
                      ),
                      if (memberSince.isNotEmpty)
                        _Badge(
                          label: 'Since $memberSince',
                          icon: Icons.calendar_today_outlined,
                          color: theme.colorScheme.onSurfaceVariant,
                        ),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
      ],
    );
  }
}

class _StatsRow extends StatelessWidget {
  const _StatsRow({required this.courier});

  final Map<String, dynamic> courier;

  @override
  Widget build(BuildContext context) {
    final completed = (courier['completedDeliveries'] as num?)?.toInt() ?? 0;
    final rating = (courier['ratingAverage'] as num?)?.toDouble() ?? 0;
    final vehicle = asMap(courier['vehicle']);
    return Row(
      children: [
        Expanded(
          child: _Stat(
            value: completed.toString(),
            label: 'Deliveries',
            icon: Icons.local_shipping_outlined,
          ),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: _Stat(
            value: completed == 0 ? '—' : rating.toStringAsFixed(1),
            label: 'Rating',
            icon: Icons.star_outline_rounded,
          ),
        ),
        const SizedBox(width: 10),
        Expanded(
          child: _Stat(
            value: _vehicleLabel(vehicle['type']?.toString()),
            label: 'Vehicle',
            icon: Icons.two_wheeler_rounded,
          ),
        ),
      ],
    );
  }
}

class _Stat extends StatelessWidget {
  const _Stat({required this.value, required this.label, required this.icon});

  final String value;
  final String label;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 14, horizontal: 10),
      decoration: BoxDecoration(
        color: theme.colorScheme.surfaceContainerHighest.withValues(alpha: 0.5),
        borderRadius: BorderRadius.circular(16),
      ),
      child: Column(
        children: [
          Icon(icon, size: 18, color: theme.colorScheme.onSurfaceVariant),
          const SizedBox(height: 6),
          Text(
            value,
            maxLines: 1,
            overflow: TextOverflow.ellipsis,
            style: theme.textTheme.titleMedium?.copyWith(
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 2),
          Text(
            label,
            style: theme.textTheme.bodySmall?.copyWith(
              color: theme.colorScheme.onSurfaceVariant,
            ),
          ),
        ],
      ),
    );
  }
}

class _VehicleCard extends StatelessWidget {
  const _VehicleCard({required this.courier});

  final Map<String, dynamic> courier;

  @override
  Widget build(BuildContext context) {
    final vehicle = asMap(courier['vehicle']);
    final type = _vehicleLabel(vehicle['type']?.toString());
    final model = vehicle['model']?.toString();
    final plate = vehicle['plate']?.toString();
    return Card(
      child: ListTile(
        contentPadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
        leading: const Icon(Icons.two_wheeler_rounded),
        title: Text(
          model == null || model.isEmpty ? type : '$type · $model',
          style: const TextStyle(fontWeight: FontWeight.w700),
        ),
        subtitle: Text(
          plate == null || plate.isEmpty
              ? 'Vehicle identification is not on file.'
              : 'Plate $plate',
        ),
      ),
    );
  }
}

class _StatusCard extends StatelessWidget {
  const _StatusCard({required this.courier});

  final Map<String, dynamic> courier;

  @override
  Widget build(BuildContext context) {
    final live = asMap(courier['live']);
    final status = live['status']?.toString() ?? '';
    final online = live['online'] == true;
    final active = live['active'] == true;
    final lastSeen = live['lastSeenAt']?.toString();
    final label = _assignmentLabel(status);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Row(
          children: [
            Container(
              width: 10,
              height: 10,
              decoration: BoxDecoration(
                color: active && online
                    ? const Color(0xFF2E7D5B)
                    : const Color(0xFFB0B7B0),
                shape: BoxShape.circle,
              ),
            ),
            const SizedBox(width: 10),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    label,
                    style: const TextStyle(fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 2),
                  Text(
                    active
                        ? online
                            ? 'Sharing live location on your order map'
                            : 'Location was last updated ${_relative(lastSeen)}'
                        : 'Live tracking is closed for this delivery',
                    style: TextStyle(
                      color: Theme.of(context).colorScheme.onSurfaceVariant,
                      fontSize: 12,
                    ),
                  ),
                ],
              ),
            ),
            const Icon(Icons.location_on_outlined, size: 18),
          ],
        ),
      ),
    );
  }
}

class _ReviewsSection extends StatelessWidget {
  const _ReviewsSection({required this.reviews});

  final Map<String, dynamic> reviews;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final items = asList(reviews['items']);
    final average = (reviews['average'] as num?)?.toDouble() ?? 0;
    final count = (reviews['count'] as num?)?.toInt() ?? 0;
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Row(
          children: [
            Text(
              'Customer reviews',
              style: theme.textTheme.titleMedium?.copyWith(
                fontWeight: FontWeight.w800,
              ),
            ),
            const Spacer(),
            if (count > 0)
              Text(
                '${average.toStringAsFixed(1)} · $count',
                style: theme.textTheme.bodySmall?.copyWith(
                  color: theme.colorScheme.onSurfaceVariant,
                  fontWeight: FontWeight.w600,
                ),
              ),
          ],
        ),
        const SizedBox(height: 10),
        if (items.isEmpty)
          Text(
            'No customer reviews yet. Couriers are rated after each completed delivery.',
            style: theme.textTheme.bodySmall?.copyWith(
              color: theme.colorScheme.onSurfaceVariant,
              height: 1.4,
            ),
          )
        else
          ...items.take(10).map((item) => _ReviewTile(review: item)),
      ],
    );
  }
}

class _ReviewTile extends StatelessWidget {
  const _ReviewTile({required this.review});

  final Map<String, dynamic> review;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final author = review['authorName']?.toString().trim();
    final name = author == null || author.isEmpty ? 'Customer' : author;
    final comment = review['comment']?.toString().trim();
    final rating = (review['rating'] as num?)?.toInt() ?? 0;
    return Padding(
      padding: const EdgeInsets.only(bottom: 14),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          CircleAvatar(
            radius: 16,
            backgroundColor: theme.colorScheme.primaryContainer,
            child: Text(
              name.characters.first.toUpperCase(),
              style: TextStyle(
                fontSize: 13,
                fontWeight: FontWeight.w700,
                color: theme.colorScheme.onPrimaryContainer,
              ),
            ),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    Expanded(
                      child: Text(
                        name,
                        style: const TextStyle(
                          fontWeight: FontWeight.w700,
                          fontSize: 13,
                        ),
                      ),
                    ),
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: List.generate(
                        5,
                        (index) => Icon(
                          index < rating
                              ? Icons.star_rounded
                              : Icons.star_border_rounded,
                          size: 13,
                          color: const Color(0xFFE0A15A),
                        ),
                      ),
                    ),
                  ],
                ),
                if (comment != null && comment.isNotEmpty) ...[
                  const SizedBox(height: 4),
                  Text(
                    comment,
                    style: theme.textTheme.bodySmall?.copyWith(height: 1.4),
                  ),
                ],
                const SizedBox(height: 4),
                Text(
                  _relative(review['createdAt']?.toString()),
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: theme.colorScheme.onSurfaceVariant,
                    fontSize: 11,
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _Badge extends StatelessWidget {
  const _Badge({required this.label, required this.icon, required this.color});

  final String label;
  final IconData icon;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.12),
        borderRadius: BorderRadius.circular(20),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 12, color: color),
          const SizedBox(width: 4),
          Text(
            label,
            style: TextStyle(
              color: color,
              fontSize: 11,
              fontWeight: FontWeight.w700,
            ),
          ),
        ],
      ),
    );
  }
}

String _assetUrl(String value) {
  if (value.startsWith('http://') || value.startsWith('https://')) {
    return value;
  }
  final base = Uri.parse(apiBaseUrl);
  final origin =
      '${base.scheme}://${base.host}${base.hasPort ? ':${base.port}' : ''}';
  return '$origin$value';
}

String _vehicleLabel(String? value) {
  switch (value) {
    case 'walking':
      return 'On foot';
    case 'bicycle':
      return 'Bicycle';
    case 'motorcycle':
      return 'Motorcycle';
    case 'car':
      return 'Car';
    case 'van':
      return 'Van';
    default:
      return 'Not specified';
  }
}

String _assignmentLabel(String? status) {
  switch (status) {
    case 'accepted':
      return 'Assigned — heading to the store';
    case 'arrived_pickup':
      return 'At the store, collecting your order';
    case 'picked_up':
      return 'Your order is on the way';
    case 'delivered':
      return 'Delivered';
    default:
      return 'Courier assigned';
  }
}

String _monthYear(String? iso) {
  if (iso == null || iso.isEmpty) return '';
  final date = DateTime.tryParse(iso)?.toLocal();
  if (date == null) return '';
  const months = [
    'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
    'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
  ];
  return '${months[date.month - 1]} ${date.year}';
}

String _relative(String? iso) {
  if (iso == null || iso.isEmpty) return 'just now';
  final date = DateTime.tryParse(iso);
  if (date == null) return 'just now';
  final diff = DateTime.now().difference(date);
  if (diff.inSeconds < 60) return 'just now';
  if (diff.inMinutes < 60) return '${diff.inMinutes} min ago';
  if (diff.inHours < 24) return '${diff.inHours} h ago';
  if (diff.inDays < 7) return '${diff.inDays} d ago';
  return '${date.day}/${date.month}/${date.year}';
}

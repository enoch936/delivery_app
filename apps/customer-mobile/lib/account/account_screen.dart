import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import '../app_localizations.dart';
import '../design/connecting_loader.dart';
import '../security/app_security.dart';
import '../main.dart';
import 'accessibility_controller.dart';
import 'accessibility_screen.dart';
import 'account_ui.dart';
import 'activity_screen.dart';
import 'address_book_screen.dart';
import 'notifications_screen.dart';
import 'personal_info_screen.dart';
import 'privacy_screen.dart';
import 'reviews_screen.dart';
import 'security_screen.dart';
import 'support_screen.dart';
import 'loyalty_screen.dart';
import 'referral_screen.dart';

class AccountScreen extends StatefulWidget {
  const AccountScreen({
    super.key,
    required this.client,
    required this.user,
    required this.onSignOut,
    required this.onLocaleChanged,
    required this.onOpenCart,
    required this.themeMode,
    required this.onThemeModeChanged,
  });

  final ApiClient client;
  final Map<String, dynamic> user;
  final Future<void> Function() onSignOut;
  final ValueChanged<String> onLocaleChanged;
  final ThemeMode themeMode;
  final ValueChanged<ThemeMode> onThemeModeChanged;
  final Future<void> Function() onOpenCart;

  @override
  State<AccountScreen> createState() => _AccountScreenState();
}

class _AccountScreenState extends State<AccountScreen> {
  late Map<String, dynamic> profile;
  bool loading = true;
  String? error;
  int addressCount = 0;
  Map<String, dynamic> socialProfile = const {};
  late final SocialFollowCounts _followCounts;
  late final String _socialUserId;

  @override
  void initState() {
    super.initState();
    profile = Map<String, dynamic>.from(widget.user);
    _followCounts = SocialFollowCounts(widget.client);
    _socialUserId =
        (widget.client.session?.user['id'] ??
                widget.client.session?.user['userId'])
            ?.toString() ??
        '';
    _followCounts.addListener(_onFollowStoreChanged);
    _load();
  }

  @override
  void dispose() {
    _followCounts.removeListener(_onFollowStoreChanged);
    _followCounts.dispose();
    super.dispose();
  }

  void _onFollowStoreChanged() {
    if (mounted) setState(() {});
  }

  Future<void> _load() async {
    setState(() => error = null);
    try {
      final results = await Future.wait([
        widget.client.get('/v1/users/me'),
        widget.client.get('/v1/addresses'),
      ]);
      final next = asMap(results[0]);
      final addresses = asList(asMap(results[1])['items']);
      Map<String, dynamic> social = const {};
      try {
        social = asMap(await widget.client.get('/v1/social/profile/me'));
      } catch (_) {
        // The account hub remains available if social profile data is offline.
      }
      if (_socialUserId.isNotEmpty && social.isNotEmpty) {
        _followCounts.seedOwnProfile(social, _socialUserId);
        social = _followCounts.readOwnProfile(social, _socialUserId);
      }
      widget.user
        ..['displayName'] = next['displayName']
        ..['email'] = next['email']
        ..['emailVerified'] = next['emailVerified']
        ..['avatarUrl'] = next['avatarUrl'];
      widget.client.session?.user['avatarUrl'] = next['avatarUrl'];
      if (!mounted) return;
      setState(() {
        profile = next;
        addressCount = addresses.length;
        socialProfile = social;
      });
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) {
        setState(() => loading = false);
        // Release-only best-effort warning for rooted/jailbroken/emulator/debugger contexts.
        // Never blocks normal use; sensitive actions can require explicit confirmation.
        // ignore: unawaited_futures
        AppSecurity.warnIfUnsafe(context, action: 'manage your account');
      }
    }
  }

  void _updateProfile(Map<String, dynamic> updated) {
    widget.user['avatarUrl'] = updated['avatarUrl'];
    widget.client.session?.user['avatarUrl'] = updated['avatarUrl'];
    setState(() {
      profile = updated;
      if (socialProfile.isNotEmpty) {
        socialProfile = {...socialProfile, 'avatarUrl': updated['avatarUrl']};
      }
    });
  }

  Future<void> _open(Widget screen) async {
    await Navigator.of(context)
        .push(MaterialPageRoute<void>(builder: (_) => screen));
    if (mounted) await _load();
  }

  String _themeModeLabel(ThemeMode mode) {
    switch (mode) {
      case ThemeMode.light:
        return 'Light';
      case ThemeMode.dark:
        return 'Dark';
      case ThemeMode.system:
        return 'System';
    }
  }

  IconData _themeModeIcon(ThemeMode mode) {
    switch (mode) {
      case ThemeMode.light:
        return Icons.light_mode_outlined;
      case ThemeMode.dark:
        return Icons.dark_mode_outlined;
      case ThemeMode.system:
        return Icons.brightness_auto_outlined;
    }
  }

  Future<void> _changeThemeMode() async {
    final selected = await showModalBottomSheet<ThemeMode>(
      context: context,
      showDragHandle: true,
      builder: (context) {
        final current = widget.themeMode;
        Widget option(ThemeMode mode, String label, IconData icon) {
          final isSelected = mode == current;
          return ListTile(
            leading: Icon(icon),
            title: Text(label),
            trailing: Icon(
              isSelected ? Icons.radio_button_checked : Icons.radio_button_off,
              color: isSelected ? Theme.of(context).colorScheme.primary : null,
            ),
            onTap: () => Navigator.pop(context, mode),
            selected: isSelected,
          );
        }

        return SafeArea(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const ListTile(
                title: Text('Appearance'),
                subtitle: Text('Choose day, dark, or system theme'),
              ),
              option(ThemeMode.light, 'Light (day)', Icons.light_mode_outlined),
              option(ThemeMode.dark, 'Dark', Icons.dark_mode_outlined),
              option(
                ThemeMode.system,
                'System default',
                Icons.brightness_auto_outlined,
              ),
              const SizedBox(height: 8),
            ],
          ),
        );
      },
    );
    if (selected != null) widget.onThemeModeChanged(selected);
  }

  Future<void> _changeLanguage() async {
    final current = Localizations.localeOf(context).languageCode == 'am'
        ? 'am'
        : 'en';
    final selected = await showModalBottomSheet<String>(
      context: context,
      showDragHandle: true,
      builder: (sheetContext) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Padding(
              padding: EdgeInsets.fromLTRB(20, 0, 20, 8),
              child: Align(
                alignment: Alignment.centerLeft,
                child: Text(
                  'App language',
                  style: TextStyle(fontSize: 18, fontWeight: FontWeight.w800),
                ),
              ),
            ),
            ListTile(
              onTap: () => Navigator.pop(sheetContext, 'en'),
              title: const Text('English'),
              subtitle: const Text('Default'),
              trailing: current == 'en'
                  ? const Icon(Icons.check_circle, color: accountAccent)
                  : const Icon(Icons.circle_outlined),
            ),
            ListTile(
              onTap: () => Navigator.pop(sheetContext, 'am'),
              title: const Text('አማርኛ'),
              subtitle: const Text('Amharic'),
              trailing: current == 'am'
                  ? const Icon(Icons.check_circle, color: accountAccent)
                  : const Icon(Icons.circle_outlined),
            ),
            const SizedBox(height: 8),
          ],
        ),
      ),
    );
    if (selected == null || selected == current || !mounted) return;
    final previous = profile['preferredLocale']?.toString();
    widget.onLocaleChanged(selected);
    setState(() => profile['preferredLocale'] = selected);
    try {
      final updated = asMap(
        await widget.client.patch('/v1/users/me', {
          'preferredLocale': selected,
        }),
      );
      if (mounted) _updateProfile(updated);
    } catch (cause) {
      if (!mounted) return;
      widget.onLocaleChanged(current);
      setState(() => profile['preferredLocale'] = previous);
      showAccountMessage(context, cause.toString());
    }
  }

  Future<void> _cancelDeletion() async {
    final confirmed = await confirmAccountAction(
      context,
      title: 'Keep your account?',
      message: 'Your scheduled deletion will be cancelled and your account will stay active.',
      confirmLabel: 'Keep account',
    );
    if (!confirmed || !mounted) return;
    try {
      await widget.client.post('/v1/users/me/deletion-request/cancel');
      await _load();
      if (mounted) showAccountMessage(context, 'Account deletion cancelled.');
    } catch (cause) {
      if (mounted) showAccountMessage(context, cause.toString());
    }
  }

  Future<void> _signOut() async {
    final confirmed = await confirmAccountAction(
      context,
      title: 'Sign out?',
      message: 'You will need to verify your phone number to sign back in.',
      confirmLabel: 'Sign out',
      destructive: true,
    );
    if (confirmed) await widget.onSignOut();
  }

  Future<void> _help() async {
    await showDialog<void>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        title: const Text('Help & support'),
        content: const Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Common topics:',
              style: TextStyle(fontWeight: FontWeight.w700),
            ),
            SizedBox(height: 8),
            Text('• Missing or late order — open the order and request help.'),
            Text(
              '• Refund status — refunds return to the original payment method.',
            ),
            Text(
              '• Address changes — update the address before the courier is assigned.',
            ),
            SizedBox(height: 12),
            Text(
              'Support hours are 08:00–20:00 (EAT), every day. Order-specific help is fastest from the Orders tab.',
              style: TextStyle(color: accountMuted, fontSize: 12, height: 1.4),
            ),
          ],
        ),
        actions: [
          TextButton(
            onPressed: () {
              Navigator.pop(dialogContext);
              widget.onOpenCart();
            },
            child: const Text('Open cart'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(dialogContext),
            child: const Text('Close'),
          ),
        ],
      ),
    );
  }

  int get _completeness {
    var score = 0;
    if ((profile['displayName']?.toString() ?? '').trim().isNotEmpty) score++;
    if (profile['emailVerified'] == true) score++;
    if (profile['phoneVerified'] == true || profile['phoneE164'] != null) {
      score++;
    }
    if (addressCount > 0) score++;
    if (profile['termsAcceptedAt'] != null) score++;
    return score;
  }

  Widget _profileCount({required String value, required String label}) =>
      Expanded(
        child: Semantics(
          button: true,
          label: '$value $label',
          child: Material(
            color: Theme.of(context).colorScheme.surfaceContainerHighest,
            borderRadius: BorderRadius.circular(14),
            child: InkWell(
              borderRadius: BorderRadius.circular(14),
              onTap: () => _open(MySocialProfileScreen(client: widget.client)),
              child: SizedBox(
                height: 58,
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Text(
                      value,
                      style: Theme.of(context).textTheme.titleMedium
                          ?.copyWith(fontWeight: FontWeight.w800),
                    ),
                    Text(label, style: Theme.of(context).textTheme.labelSmall),
                  ],
                ),
              ),
            ),
          ),
        ),
      );

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final l10n = AppLocalizations.of(context);
    final deletion = profile['deletion'];
    final pendingDeletion = deletion is Map ? asMap(deletion) : null;
    final name = profile['displayName']?.toString();
    final displayName = (name == null || name.trim().isEmpty)
        ? 'Delivery customer'
        : name;
    final phone = profile['phoneE164']?.toString() ?? '';
    final email = profile['email']?.toString();
    final ownSocialProfile = socialProfile.isEmpty || _socialUserId.isEmpty
        ? const <String, dynamic>{}
        : _followCounts.readOwnProfile(socialProfile, _socialUserId);
    final followerCount = ownSocialProfile['followerCount'] as num?;
    final followingCount =
        ownSocialProfile['followingCount'] as num? ??
        _followCounts.followingCount;
    final score = _completeness;
    final localeCode = Localizations.localeOf(context).languageCode == 'am'
        ? 'am'
        : 'en';
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        physics: const AlwaysScrollableScrollPhysics(),
        padding: EdgeInsets.fromLTRB(
          20,
          MediaQuery.paddingOf(context).top + 8,
          20,
          MediaQuery.paddingOf(context).bottom + 20,
        ),
        children: [
          Container(
            padding: const EdgeInsets.symmetric(vertical: 8),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  children: [
                    AccountAvatar(
                      name: displayName,
                      url: (socialProfile['avatarUrl'] ?? profile['avatarUrl'])
                          ?.toString(),
                      size: 60,
                      radius: BorderRadius.circular(18),
                    ),
                    const SizedBox(width: 14),
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(
                            displayName,
                            style: theme.textTheme.titleLarge?.copyWith(
                              fontWeight: FontWeight.w700,
                            ),
                          ),
                          const SizedBox(height: 4),
                          Text(
                            phone,
                            style: theme.textTheme.bodyMedium?.copyWith(
                              color: theme.colorScheme.onSurfaceVariant,
                            ),
                          ),
                          if (email != null && email.isNotEmpty) ...[
                            const SizedBox(height: 2),
                            Row(
                              children: [
                                Flexible(
                                  child: Text(
                                    email,
                                    style: theme.textTheme.bodySmall?.copyWith(
                                      color: theme.colorScheme.onSurfaceVariant,
                                    ),
                                    overflow: TextOverflow.ellipsis,
                                  ),
                                ),
                                const SizedBox(width: 6),
                                Icon(
                                  profile['emailVerified'] == true
                                      ? Icons.verified
                                      : Icons.error_outline,
                                  size: 13,
                                  color: profile['emailVerified'] == true
                                      ? const Color(0xFF9BE2A6)
                                      : const Color(0xFFF2C46B),
                                ),
                              ],
                            ),
                          ],
                        ],
                      ),
                    ),
                  ],
                ),
                if (socialProfile.isNotEmpty) ...[
                  const SizedBox(height: 14),
                  Row(
                    children: [
                      _profileCount(
                        value: followerCount?.toInt().toString() ?? '—',
                        label: 'Followers',
                      ),
                      const SizedBox(width: 12),
                      _profileCount(
                        value: followingCount?.toInt().toString() ?? '—',
                        label: 'Following',
                      ),
                    ],
                  ),
                ],
                const SizedBox(height: 18),
                Row(
                  children: [
                    Expanded(
                      child: ClipRRect(
                        borderRadius: BorderRadius.circular(6),
                        child: LinearProgressIndicator(
                          value: score / 5,
                          minHeight: 6,
                          backgroundColor:
                              theme.colorScheme.surfaceContainerHighest,
                          valueColor: AlwaysStoppedAnimation(
                            theme.colorScheme.primary,
                          ),
                        ),
                      ),
                    ),
                    const SizedBox(width: 10),
                    Text(
                      '$score/5 complete',
                      style: theme.textTheme.labelMedium?.copyWith(
                        color: theme.colorScheme.onSurfaceVariant,
                      ),
                    ),
                  ],
                ),
                const SizedBox(height: 6),
                Text(
                  score >= 5 ? 'Your account is fully set up.' : 'Finish setting up for smoother checkouts and recovery.',
                  style: theme.textTheme.bodySmall?.copyWith(
                    color: theme.colorScheme.onSurfaceVariant,
                  ),
                ),
              ],
            ),
          ),
          if (pendingDeletion != null) ...[
            const SizedBox(height: 16),
            Container(
              padding: const EdgeInsets.all(16),
              decoration: BoxDecoration(
                color: const Color(0xFFFBEAE7),
                borderRadius: BorderRadius.circular(16),
                border: Border.all(color: const Color(0xFFEFC7C1)),
              ),
              child: Row(
                children: [
                  const Icon(Icons.warning_amber_rounded, color: accountDanger),
                  const SizedBox(width: 10),
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        const Text(
                          'Deletion scheduled',
                          style: TextStyle(
                            color: accountDanger,
                            fontWeight: FontWeight.w800,
                          ),
                        ),
                        Text(
                          'Permanent deletion on ${shortDate(pendingDeletion['scheduledFor']?.toString())}.',
                          style: const TextStyle(
                            color: accountDanger,
                            fontSize: 12,
                          ),
                        ),
                      ],
                    ),
                  ),
                  TextButton(
                    onPressed: _cancelDeletion,
                    child: const Text('Cancel'),
                  ),
                ],
              ),
            ),
          ],
          if (error != null) ...[
            const SizedBox(height: 14),
            ErrorBanner(message: error!, onRetry: _load),
          ],
          if (loading) ...[const SizedBox(height: 18), const AccountLoading()],
          const SizedBox(height: 20),
          AccountSection(
            title: 'My details',
            children: [
              AccountTile(
                icon: Icons.badge_outlined,
                title: 'Personal information',
                subtitle: 'Name, phone, email and verification',
                onTap: () => _open(
                  PersonalInfoScreen(
                    client: widget.client,
                    profile: profile,
                    onUpdated: _updateProfile,
                  ),
                ),
              ),
              AccountTile(
                icon: Icons.account_circle_outlined,
                title: 'My social profile',
                subtitle: 'Posts, media, followers and following',
                onTap: () =>
                    _open(MySocialProfileScreen(client: widget.client)),
              ),
              AccountTile(
                icon: Icons.history,
                title: 'Activity history',
                subtitle: 'Orders, reviews and account changes',
                onTap: () => _open(ActivityScreen(client: widget.client)),
              ),
              AccountTile(
                icon: Icons.star_outline_rounded,
                title: 'Reviews & ratings',
                subtitle: profile['ratingCount'] == 0
                    ? 'Rate merchants, couriers and deliveries'
                    : '${profile['ratingCount']} reviews | ${(profile['ratingAverage'] as num? ?? 0).toStringAsFixed(1)} average',
                onTap: () => _open(ReviewsScreen(client: widget.client)),
              ),
            ],
          ),
          AccountSection(
            title: 'Address',
            children: [
              AccountTile(
                icon: Icons.location_on_outlined,
                title: 'Saved addresses',
                subtitle: addressCount == 0
                    ? 'No addresses yet'
                    : '$addressCount saved',
                onTap: () => _open(AddressBookScreen(client: widget.client)),
              ),
              AccountTile(
                icon: Icons.favorite_border_rounded,
                title: 'Saved businesses',
                subtitle: 'Businesses you liked and saved',
                onTap: () => _open(SavedBusinessesScreen(client: widget.client)),
              ),
              AccountTile(
                icon: Icons.calendar_month_outlined,
                title: 'My bookings',
                subtitle: 'Hotel and guest house bookings',
                onTap: () => _open(MyBookingsScreen(client: widget.client)),
              ),
            ],
          ),
          AccountSection(
            title: 'Payment',
            children: [
              AccountTile(
                icon: Icons.payments_outlined,
                title: 'Payment options',
                subtitle: 'Available secure checkout providers',
                onTap: () => _open(PaymentOptionsScreen(client: widget.client)),
              ),
            ],
          ),
          AccountSection(
            title: 'Security and privacy',
            children: [
              AccountTile(
                icon: Icons.shield_outlined,
                title: 'Security & sign-in',
                subtitle: 'Active sessions and sign-in methods',
                onTap: () => _open(
                  SecurityScreen(
                    client: widget.client,
                    profile: profile,
                    onSignedOut: widget.onSignOut,
                  ),
                ),
              ),
              AccountTile(
                icon: Icons.privacy_tip_outlined,
                title: 'Privacy & data',
                subtitle: 'Consent, export and account deletion',
                onTap: () => _open(
                  PrivacyDataScreen(
                    client: widget.client,
                    profile: profile,
                    onUpdated: _updateProfile,
                    onAccountClosed: widget.onSignOut,
                  ),
                ),
              ),
            ],
          ),
          AccountSection(
            title: 'Notifications',
            children: [
              AccountTile(
                icon: Icons.notifications_none_outlined,
                title: l10n.notificationPreferences,
                subtitle: 'Push, SMS, email and alerts',
                onTap: () =>
                    _open(NotificationPreferencesScreen(client: widget.client)),
              ),
            ],
          ),
          AccountSection(
            title: 'Loyalty and referrals',
            children: [
              AccountTile(
                icon: Icons.star_rounded,
                title: 'Loyalty rewards',
                subtitle: 'Points, tiers and redemptions',
                onTap: () => _open(LoyaltyScreen(client: widget.client)),
              ),
              AccountTile(
                icon: Icons.celebration,
                title: 'Referrals',
                subtitle: 'Share a code and earn rewards',
                onTap: () => _open(ReferralScreen(client: widget.client)),
              ),
            ],
          ),
          AccountSection(
            title: 'Help',
            children: [
              AccountTile(
                icon: Icons.support_agent,
                title: l10n.helpAndSupport,
                subtitle: l10n.helpSubtitle,
                onTap: _help,
              ),
              AccountTile(
                icon: Icons.support_agent_outlined,
                title: 'Support tickets',
                subtitle: 'Open a ticket and track its status',
                onTap: () => _open(SupportScreen(client: widget.client)),
              ),
              AccountTile(
                icon: Icons.shopping_bag_outlined,
                title: l10n.yourCart,
                subtitle: 'Review items before checkout',
                onTap: widget.onOpenCart,
              ),
              AccountTile(
                icon: Icons.logout,
                title: l10n.signOut,
                destructive: true,
                onTap: _signOut,
              ),
            ],
          ),
          AccountSection(
            title: 'App preferences',
            children: [
              AccountTile(
                icon: Icons.language,
                title: l10n.language,
                subtitle: localeCode == 'am' ? l10n.amharic : l10n.english,
                onTap: _changeLanguage,
              ),
              AccountTile(
                icon: _themeModeIcon(widget.themeMode),
                title: 'Appearance',
                subtitle: _themeModeLabel(widget.themeMode),
                onTap: _changeThemeMode,
              ),
              AccountTile(
                icon: Icons.accessibility_new,
                title: 'Accessibility',
                subtitle: accessibilityController.value.textScale == 1.0
                    ? 'Text size, motion and contrast'
                    : 'Text size ${(accessibilityController.value.textScale * 100).round()}%',
                onTap: () => _open(
                  AccessibilityScreen(
                    client: widget.client,
                    storage: widget.client.storage,
                    profile: profile,
                    onUpdated: _updateProfile,
                  ),
                ),
              ),
              AccountTile(
                icon: Icons.auto_awesome_outlined,
                title: 'Replay app introduction',
                subtitle: 'See shopping, parcels, community and security again',
                onTap: () => _open(
                  WelcomeScreen(
                    storage: widget.client.storage,
                    onComplete: () => Navigator.of(context).pop(),
                  ),
                ),
              ),
            ],
          ),
          if (kDebugMode)
            Text(
              '${l10n.connectedTo} $apiBaseUrl',
              textAlign: TextAlign.center,
              style: const TextStyle(color: accountMuted, fontSize: 11),
            ),
        ],
      ),
    );
  }
}

class PaymentOptionsScreen extends StatefulWidget {
  const PaymentOptionsScreen({super.key, required this.client});

  final ApiClient client;

  @override
  State<PaymentOptionsScreen> createState() => _PaymentOptionsScreenState();
}

class _PaymentOptionsScreenState extends State<PaymentOptionsScreen> {
  List<Map<String, dynamic>> methods = const [];
  String? error;
  bool loading = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final response = asMap(
        await widget.client.get('/v1/payments/parcels/methods'),
      );
      if (mounted) setState(() => methods = asList(response['items']));
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('Payment options')),
    body: RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          const Text(
            'Choose a payment provider during checkout. Payment details are entered securely with the provider.',
          ),
          if (loading && methods.isEmpty) const AccountLoading(),
          if (error != null) ...[
            const SizedBox(height: 12),
            ErrorBanner(message: error!, onRetry: _load),
          ],
          if (!loading && error == null && methods.isEmpty)
            const AccountEmpty(
              icon: Icons.payments_outlined,
              title: 'No providers available',
              message:
                  'Secure payment providers will appear here when enabled.',
            ),
          if (methods.isNotEmpty) ...[
            const SizedBox(height: 18),
            AccountSection(
              title: 'Available for parcel payments',
              children: [
                for (final item in methods)
                  AccountTile(
                    icon: Icons.lock_outline_rounded,
                    title: switch (item['method']?.toString()) {
                      'stripe' => 'Card',
                      'telebirr' => 'Telebirr',
                      'chapa' => 'Chapa',
                      'sandbox' => 'Test payment',
                      _ => label(item['method']?.toString()),
                    },
                    subtitle: asList(item['currencies']).join(', '),
                    onTap: null,
                    trailing: const Icon(
                      Icons.verified_user_outlined,
                      color: accountSuccess,
                    ),
                  ),
              ],
            ),
            const Padding(
              padding: EdgeInsets.only(top: 12),
              child: Text(
                'No card or wallet details are stored in your account. Select a provider when you pay for a parcel.',
              ),
            ),
          ],
        ],
      ),
    ),
  );
}

class MyBookingsScreen extends StatefulWidget {
  const MyBookingsScreen({super.key, required this.client});
  final ApiClient client;
  @override
  State<MyBookingsScreen> createState() => _MyBookingsScreenState();
}

class _MyBookingsScreenState extends State<MyBookingsScreen> {
  bool loading = true;
  String? error;
  List<Map<String, dynamic>> items = const [];

  @override
  void initState() { super.initState(); _load(); }

  Future<void> _load() async {
    setState(() { loading = true; error = null; });
    try {
      final result = asMap(await widget.client.get('/v1/bookings/mine'));
      if (!mounted) return;
      setState(() { items = asList(result['items']).map(asMap).toList(); loading = false; });
    } catch (e) {
      if (!mounted) return;
      setState(() { error = e.toString(); loading = false; });
    }
  }

  Future<void> _cancel(String id) async {
    try {
      await widget.client.patch('/v1/bookings/$id/cancel');
      await _load();
    } catch (e) {
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString())));
    }
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('My bookings')),
      body: loading ? ConnectingLoader(message: 'Loading your bookings…', onRetry: _load)
        : error != null ? Center(child: Padding(padding: const EdgeInsets.all(24), child: Column(mainAxisSize: MainAxisSize.min, children: [Text(error!, textAlign: TextAlign.center), const SizedBox(height: 12), FilledButton(onPressed: _load, child: const Text('Retry'))])))
        : items.isEmpty ? const Center(child: Padding(padding: EdgeInsets.all(24), child: Text('No bookings yet. Hotels, guest houses, and pensions use booking instead of delivery.', textAlign: TextAlign.center)))
        : RefreshIndicator(onRefresh: _load, child: ListView.separated(padding: const EdgeInsets.all(16), itemCount: items.length, separatorBuilder: (_, _) => const SizedBox(height: 10), itemBuilder: (context, index) {
            final b = items[index];
            final merchant = asMap(b['merchant']);
            final status = (b['status'] ?? '').toString();
            final canCancel = status == 'requested';
            return ListTile(
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: BorderSide(color: Theme.of(context).colorScheme.outlineVariant)),
              leading: const Icon(Icons.calendar_month_rounded),
              title: Text((merchant['displayName'] ?? 'Booking').toString()),
              subtitle: Text('Check-in: ${b['checkInDate'] ?? ''}${b['checkOutDate'] != null ? '  •  Check-out: ${b['checkOutDate']}' : ''}\n$status'),
              isThreeLine: true,
              trailing: canCancel ? TextButton(onPressed: () => _cancel((b['id'] ?? '').toString()), child: const Text('Cancel')) : null,
            );
          })),
    );
  }
}

class SavedBusinessesScreen extends StatefulWidget {
  const SavedBusinessesScreen({super.key, required this.client});
  final ApiClient client;
  @override
  State<SavedBusinessesScreen> createState() => _SavedBusinessesScreenState();
}

class _SavedBusinessesScreenState extends State<SavedBusinessesScreen> {
  bool loading = true;
  String? error;
  List<Map<String, dynamic>> businesses = const [];
  List<Map<String, dynamic>> products = const [];

  @override
  void initState() { super.initState(); _load(); }

  Future<void> _load() async {
    setState(() { loading = true; error = null; });
    try {
      final b = asList(await widget.client.get('/v1/favorites')).map(asMap).toList();
      final p = asList(asMap(await widget.client.get('/v1/favorites/products'))['items']).map(asMap).toList();
      if (!mounted) return;
      setState(() { businesses = b; products = p; loading = false; });
    } catch (e) {
      if (!mounted) return;
      setState(() { error = e.toString(); loading = false; });
    }
  }

  Future<void> _removeBusiness(String merchantId) async {
    await widget.client.delete('/v1/favorites/$merchantId');
    await _load();
  }
  Future<void> _removeProduct(String productId) async {
    await widget.client.delete('/v1/favorites/products/$productId');
    await _load();
  }

  @override
  Widget build(BuildContext context) {
    return DefaultTabController(
      length: 2,
      child: Scaffold(
        appBar: AppBar(title: const Text('Saved'), bottom: const TabBar(tabs: [Tab(text: 'Businesses'), Tab(text: 'Products')])),
        body: loading
            ? ConnectingLoader(message: 'Loading saved items…', onRetry: _load)
            : error != null
                ? Center(child: Padding(padding: const EdgeInsets.all(24), child: Column(mainAxisSize: MainAxisSize.min, children: [Text(error!, textAlign: TextAlign.center), const SizedBox(height: 12), FilledButton(onPressed: _load, child: const Text('Retry'))])))
                : TabBarView(children: [_businessesTab(context), _productsTab(context)]),
      ),
    );
  }

  Widget _businessesTab(BuildContext context) {
    if (businesses.isEmpty) return const Center(child: Padding(padding: EdgeInsets.all(24), child: Text('No saved businesses yet. Tap the heart on a business to save it here.', textAlign: TextAlign.center)));
    return RefreshIndicator(onRefresh: _load, child: ListView.separated(padding: const EdgeInsets.all(16), itemCount: businesses.length, separatorBuilder: (_, _) => const SizedBox(height: 10), itemBuilder: (context, index) {
      final merchant = businesses[index];
      final name = (merchant['displayName'] ?? merchant['name'] ?? 'Business').toString();
      final id = (merchant['id'] ?? '').toString();
      final kind = (merchant['businessKind'] ?? '').toString();
      final isBooking = isBookingBusinessKind(kind);
      return ListTile(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: BorderSide(color: Theme.of(context).colorScheme.outlineVariant)),
        leading: const Icon(Icons.storefront_outlined),
        title: Text(name),
        subtitle: Text(isBooking ? 'Booking' : 'Delivery / pickup'),
        trailing: IconButton(icon: const Icon(Icons.favorite_rounded, color: Colors.redAccent), onPressed: id.isEmpty ? null : () => _removeBusiness(id)),
        onTap: id.isEmpty ? null : () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => MerchantScreen(client: widget.client, merchantId: id))),
      );
    }));
  }

  Widget _productsTab(BuildContext context) {
    if (products.isEmpty) return const Center(child: Padding(padding: EdgeInsets.all(24), child: Text('No saved products yet. Tap the heart on a product to save it here.', textAlign: TextAlign.center)));
    return RefreshIndicator(onRefresh: _load, child: ListView.separated(padding: const EdgeInsets.all(16), itemCount: products.length, separatorBuilder: (_, _) => const SizedBox(height: 10), itemBuilder: (context, index) {
      final p = products[index];
      final name = (p['name'] ?? p['displayName'] ?? 'Product').toString();
      final id = (p['id'] ?? '').toString();
      final merchantName = (p['merchantName'] ?? '').toString();
      final merchantId = (p['merchantId'] ?? asMap(p['merchant'])['id'] ?? '').toString();
      return ListTile(
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14), side: BorderSide(color: Theme.of(context).colorScheme.outlineVariant)),
        leading: const Icon(Icons.favorite_rounded, color: Colors.redAccent),
        title: Text(name),
        subtitle: Text(merchantName.isEmpty ? 'Saved product' : merchantName),
        trailing: IconButton(icon: const Icon(Icons.delete_outline_rounded), onPressed: id.isEmpty ? null : () => _removeProduct(id)),
        onTap: merchantId.isEmpty ? null : () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => MerchantScreen(client: widget.client, merchantId: merchantId))),
      );
    }));
  }
}

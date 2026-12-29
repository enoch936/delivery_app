import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';

import '../main.dart';
import 'account_ui.dart';

class PersonalInfoScreen extends StatefulWidget {
  const PersonalInfoScreen({
    super.key,
    required this.client,
    required this.profile,
    required this.onUpdated,
  });

  final ApiClient client;
  final Map<String, dynamic> profile;
  final ValueChanged<Map<String, dynamic>> onUpdated;

  @override
  State<PersonalInfoScreen> createState() => _PersonalInfoScreenState();
}

class _PersonalInfoScreenState extends State<PersonalInfoScreen> {
  late final TextEditingController nameController;
  late final TextEditingController emailController;
  late Map<String, dynamic> profile;
  bool busy = false;
  bool photoBusy = false;
  String? photoStatus;
  String? photoError;

  @override
  void initState() {
    super.initState();
    profile = Map<String, dynamic>.from(widget.profile);
    nameController = TextEditingController(
      text: profile['displayName']?.toString() ?? '',
    );
    emailController = TextEditingController(
      text: profile['email']?.toString() ?? '',
    );
  }

  @override
  void dispose() {
    nameController.dispose();
    emailController.dispose();
    super.dispose();
  }

  bool get emailVerified => profile['emailVerified'] == true;
  String? get avatarUrl => profile['avatarUrl']?.toString();

  void _evictImage(String? rawUrl) {
    final resolved = resolveMediaUrl(rawUrl);
    if (resolved == null) return;
    PaintingBinding.instance.imageCache.evict(NetworkImage(resolved));
  }

  Future<void> changePhoto() async {
    final picker = ImagePicker();
    final picked = await picker.pickImage(
      source: ImageSource.gallery,
      maxWidth: 1024,
      maxHeight: 1024,
      imageQuality: 85,
    );
    if (picked == null || !mounted) return;
    final previousAvatarUrl = profile['avatarUrl']?.toString();
    setState(() {
      photoBusy = true;
      photoError = null;
      photoStatus = 'Uploading profile photo…';
    });
    try {
      final bytes = await picked.readAsBytes();
      if (bytes.length > 2 * 1024 * 1024) {
        if (mounted) {
          setState(() {
            photoStatus = null;
            photoError = 'Choose a photo smaller than 2 MB.';
          });
          showAccountMessage(context, 'Choose a photo smaller than 2 MB.');
        }
        return;
      }
      final mime = _mimeForName(picked.name);
      final updated = asMap(
        await widget.client.post('/v1/users/me/avatar', {
          'fileName': picked.name,
          'contentType': mime,
          'dataBase64': base64Encode(bytes),
        }),
      );
      if (!mounted) return;
      await widget.client.storage.clearApiCache();
      _evictImage(previousAvatarUrl);
      _evictImage(updated['avatarUrl']?.toString());
      widget.client.session?.user['avatarUrl'] = updated['avatarUrl'];
      if (!mounted) return;
      setState(() {
        profile = updated;
        photoStatus = 'Profile photo updated.';
        photoError = null;
      });
      widget.onUpdated(updated);
      showAccountMessage(context, 'Profile photo updated.');
    } catch (cause) {
      if (mounted) {
        final message = cause.toString();
        setState(() {
          photoStatus = null;
          photoError = message;
        });
        showAccountMessage(context, message);
      }
    } finally {
      if (mounted) setState(() => photoBusy = false);
    }
  }

  Future<void> removePhoto() async {
    final previousAvatarUrl = profile['avatarUrl']?.toString();
    setState(() {
      photoBusy = true;
      photoError = null;
      photoStatus = 'Removing profile photo…';
    });
    try {
      final updated = asMap(await widget.client.delete('/v1/users/me/avatar'));
      if (!mounted) return;
      await widget.client.storage.clearApiCache();
      _evictImage(previousAvatarUrl);
      widget.client.session?.user['avatarUrl'] = updated['avatarUrl'];
      if (!mounted) return;
      setState(() {
        profile = updated;
        photoStatus = 'Profile photo removed.';
        photoError = null;
      });
      widget.onUpdated(updated);
      showAccountMessage(context, 'Profile photo removed.');
    } catch (cause) {
      if (mounted) {
        final message = cause.toString();
        setState(() {
          photoStatus = null;
          photoError = message;
        });
        showAccountMessage(context, message);
      }
    } finally {
      if (mounted) setState(() => photoBusy = false);
    }
  }

  String _mimeForName(String name) {
    final lower = name.toLowerCase();
    if (lower.endsWith('.png')) return 'image/png';
    if (lower.endsWith('.webp')) return 'image/webp';
    return 'image/jpeg';
  }

  Future<void> save() async {
    final name = nameController.text.trim();
    final email = emailController.text.trim();
    if (name.isNotEmpty && (name.length < 2 || name.length > 80)) {
      showAccountMessage(
        context,
        'Your name must be between 2 and 80 characters.',
      );
      return;
    }
    if (email.isNotEmpty &&
        !RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$').hasMatch(email)) {
      showAccountMessage(context, 'Enter a valid email address.');
      return;
    }
    setState(() => busy = true);
    try {
      final updated = asMap(
        await widget.client.patch('/v1/users/me', {
          if (name.isNotEmpty) 'displayName': name,
          'email': email,
        }),
      );
      if (!mounted) return;
      setState(() => profile = updated);
      widget.onUpdated(updated);
      showAccountMessage(context, 'Personal information saved.');
    } catch (cause) {
      if (mounted) showAccountMessage(context, cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> changePhone() async {
    final updated = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (_) => _PhoneChangeDialog(
        client: widget.client,
        currentPhone: profile['phoneE164']?.toString() ?? '',
      ),
    );
    if (updated != null && mounted) {
      setState(() => profile = updated);
      widget.onUpdated(updated);
      showAccountMessage(context, 'Phone number updated.');
    }
  }

  Future<void> verifyEmail() async {
    final email = emailController.text.trim();
    if (email.isEmpty) {
      showAccountMessage(context, 'Add an email address first.');
      return;
    }
    final updated = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (_) =>
          _EmailVerificationDialog(client: widget.client, email: email),
    );
    if (updated != null && mounted) {
      setState(() => profile = updated);
      widget.onUpdated(updated);
      showAccountMessage(context, 'Email verified.');
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final phone = profile['phoneE164']?.toString() ?? '';
    return Scaffold(
      appBar: AppBar(title: const Text('Personal information')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 8, 20, 32),
        children: [
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 8),
            child: Row(
              children: [
                Stack(
                  children: [
                    AccountAvatar(
                      name: profile['displayName']?.toString() ?? phone,
                      url: avatarUrl,
                      size: 60,
                    ),
                    Positioned(
                      right: -4,
                      bottom: -4,
                      child: IconButton.filledTonal(
                        onPressed: (busy || photoBusy) ? null : changePhoto,
                        icon: photoBusy
                            ? const SizedBox(
                                width: 14,
                                height: 14,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                ),
                              )
                            : const Icon(Icons.photo_camera_outlined, size: 16),
                        style: IconButton.styleFrom(
                          minimumSize: const Size(48, 48),
                          tapTargetSize: MaterialTapTargetSize.padded,
                        ),
                      ),
                    ),
                  ],
                ),
                const SizedBox(width: 14),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(children: [
                        Expanded(child: Text(
                          profile['displayName']?.toString().isNotEmpty == true
                              ? profile['displayName'].toString()
                              : 'Delivery customer',
                          style: theme.textTheme.titleMedium?.copyWith(
                            fontWeight: FontWeight.w800,
                          ),
                        )),
                        if (emailVerified)
                          const Padding(
                            padding: EdgeInsets.only(left: 6),
                            child: Icon(Icons.verified_rounded, size: 18, color: accountSuccess),
                          ),
                      ]),
                      const SizedBox(height: 2),
                      Text(
                        phone,
                        style: theme.textTheme.bodySmall?.copyWith(
                          color: accountMuted,
                        ),
                      ),
                      Row(
                        children: [
                          TextButton(
                            onPressed: (busy || photoBusy) ? null : changePhoto,
                            style: TextButton.styleFrom(
                              padding: EdgeInsets.zero,
                              minimumSize: const Size(0, 48),
                            ),
                            child: const Text('Change photo'),
                          ),
                          if (avatarUrl != null && avatarUrl!.isNotEmpty)
                            TextButton(
                              onPressed: (busy || photoBusy)
                                  ? null
                                  : removePhoto,
                              style: TextButton.styleFrom(
                                padding: EdgeInsets.zero,
                                minimumSize: const Size(0, 48),
                              ),
                              child: const Text('Remove'),
                            ),
                        ],
                      ),
                      if (photoBusy) ...[
                        const SizedBox(height: 4),
                        const LinearProgressIndicator(minHeight: 3),
                      ],
                      if (photoStatus != null && photoError == null) ...[
                        const SizedBox(height: 4),
                        Text(
                          photoStatus!,
                          style: theme.textTheme.bodySmall?.copyWith(
                            color: accountSuccess,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ],
                      if (photoError != null) ...[
                        const SizedBox(height: 4),
                        Text(
                          photoError!,
                          style: theme.textTheme.bodySmall?.copyWith(
                            color: accountDanger,
                            fontWeight: FontWeight.w600,
                          ),
                        ),
                      ],
                    ],
                  ),
                ),
                const StatusPill(
                  label: 'Phone verified',
                  color: accountSuccess,
                ),
              ],
            ),
          ),
          const SizedBox(height: 22),
          TextField(
            controller: nameController,
            textInputAction: TextInputAction.next,
            decoration: const InputDecoration(
              labelText: 'Full name',
              hintText: 'e.g. Selam Bekele',
            ),
          ),
          const SizedBox(height: 18),
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(
              color: accountSurface,
              borderRadius: BorderRadius.circular(14),
              border: Border.all(color: accountBorder),
            ),
            child: Row(
              children: [
                const Icon(
                  Icons.phone_iphone_rounded,
                  size: 20,
                  color: accountAccent,
                ),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      const Text(
                        'Phone number',
                        style: TextStyle(
                          color: accountMuted,
                          fontSize: 11,
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      const SizedBox(height: 2),
                      Text(
                        phone.isEmpty ? 'Not set' : phone,
                        style: const TextStyle(
                          fontWeight: FontWeight.w600,
                          fontSize: 14,
                        ),
                      ),
                    ],
                  ),
                ),
                TextButton(
                  onPressed: busy ? null : changePhone,
                  child: const Text('Change'),
                ),
              ],
            ),
          ),
          const SizedBox(height: 16),
          TextField(
            controller: emailController,
            keyboardType: TextInputType.emailAddress,
            textInputAction: TextInputAction.done,
            onSubmitted: (_) => save(),
            decoration: InputDecoration(
              labelText: 'Email address',
              hintText: 'you@example.com',
              suffixIcon: profile['email']?.toString().isNotEmpty == true
                  ? Padding(
                      padding: const EdgeInsets.only(right: 8),
                      child: Center(
                        widthFactor: 1,
                        child: StatusPill(
                          label: emailVerified ? 'Verified' : 'Unverified',
                          color: emailVerified
                              ? accountSuccess
                              : const Color(0xFF9A6B00),
                        ),
                      ),
                    )
                  : null,
            ),
          ),
          if (profile['email']?.toString().isNotEmpty == true &&
              !emailVerified) ...[
            const SizedBox(height: 10),
            Row(
              children: [
                const Icon(Icons.info_outline, size: 16, color: accountMuted),
                const SizedBox(width: 6),
                const Expanded(
                  child: Text(
                    'Verify your email to recover your account and receive receipts.',
                    style: TextStyle(color: accountMuted, fontSize: 12),
                  ),
                ),
                TextButton(
                  onPressed: busy ? null : verifyEmail,
                  child: const Text('Verify'),
                ),
              ],
            ),
          ],
          const SizedBox(height: 18),
          Container(
            padding: const EdgeInsets.all(14),
            decoration: BoxDecoration(color: accountSurface, borderRadius: BorderRadius.circular(14), border: Border.all(color: accountBorder)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                const Icon(Icons.verified_user_outlined, color: accountSuccess),
                const SizedBox(width: 8),
                const Expanded(child: Text('Verification', style: TextStyle(fontWeight: FontWeight.w800))),
                TextButton(onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => VerificationStatusScreen(profile: profile))), child: const Text('View')),
              ]),
              const SizedBox(height: 6),
              Text(emailVerified ? 'Email verified • Phone verified' : 'Phone verified • Email not verified yet', style: const TextStyle(color: accountMuted, fontSize: 12)),
            ]),
          ),
          const SizedBox(height: 24),
          FilledButton(
            onPressed: busy ? null : save,
            child: Text(busy ? 'Saving…' : 'Save changes'),
          ),
          const SizedBox(height: 12),
          const Text(
            'Changing your phone number requires a code sent to the new number. Other devices are signed out once it changes.',
            textAlign: TextAlign.center,
            style: TextStyle(color: accountMuted, fontSize: 12, height: 1.4),
          ),
        ],
      ),
    );
  }
}

class _EmailVerificationDialog extends StatefulWidget {
  const _EmailVerificationDialog({required this.client, required this.email});

  final ApiClient client;
  final String email;

  @override
  State<_EmailVerificationDialog> createState() =>
      _EmailVerificationDialogState();
}

class _EmailVerificationDialogState extends State<_EmailVerificationDialog> {
  final codeController = TextEditingController();
  String? challengeId;
  String? developmentCode;
  String? error;
  bool busy = false;
  int seconds = 0;
  Timer? timer;

  @override
  void initState() {
    super.initState();
    unawaited(send());
  }

  @override
  void dispose() {
    timer?.cancel();
    codeController.dispose();
    super.dispose();
  }

  void startCooldown() {
    timer?.cancel();
    setState(() => seconds = 30);
    timer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) return t.cancel();
      if (seconds <= 1) {
        t.cancel();
        setState(() => seconds = 0);
      } else {
        setState(() => seconds -= 1);
      }
    });
  }

  Future<void> send() async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final result = asMap(
        await widget.client.post('/v1/users/me/email/verification/request', {
          'email': widget.email,
        }),
      );
      setState(() {
        challengeId = result['challengeId']?.toString();
        developmentCode = result['developmentCode']?.toString();
      });
      startCooldown();
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> verify() async {
    if (challengeId == null) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final profile = asMap(
        await widget.client.post('/v1/users/me/email/verification/verify', {
          'email': widget.email,
          'challengeId': challengeId,
          'code': codeController.text.trim(),
        }),
      );
      if (mounted) Navigator.pop(context, profile);
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Verify email'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Enter the six-digit code sent to ${widget.email}.',
            style: const TextStyle(color: accountMuted, fontSize: 13),
          ),
          if (developmentCode != null) ...[
            const SizedBox(height: 8),
            Text(
              'Development code: $developmentCode',
              style: const TextStyle(
                color: accountAccent,
                fontSize: 12,
                fontWeight: FontWeight.w700,
              ),
            ),
          ],
          const SizedBox(height: 16),
          TextField(
            controller: codeController,
            keyboardType: TextInputType.number,
            maxLength: 6,
            autofocus: true,
            decoration: const InputDecoration(
              labelText: 'Verification code',
              counterText: '',
            ),
            onSubmitted: (_) => verify(),
          ),
          if (error != null) ...[
            const SizedBox(height: 10),
            Text(
              error!,
              style: const TextStyle(color: accountDanger, fontSize: 12),
            ),
          ],
        ],
      ),
      actions: [
        TextButton(
          onPressed: busy || seconds > 0 ? null : send,
          child: Text(seconds > 0 ? 'Resend ${seconds}s' : 'Resend'),
        ),
        FilledButton(
          onPressed: busy ? null : verify,
          child: Text(busy ? 'Working…' : 'Verify'),
        ),
      ],
    );
  }
}

class _PhoneChangeDialog extends StatefulWidget {
  const _PhoneChangeDialog({required this.client, required this.currentPhone});

  final ApiClient client;
  final String currentPhone;

  @override
  State<_PhoneChangeDialog> createState() => _PhoneChangeDialogState();
}

class _PhoneChangeDialogState extends State<_PhoneChangeDialog> {
  final phoneController = TextEditingController();
  final codeController = TextEditingController();
  String? challengeId;
  String? developmentCode;
  String? error;
  bool busy = false;
  int seconds = 0;
  Timer? timer;

  @override
  void dispose() {
    timer?.cancel();
    phoneController.dispose();
    codeController.dispose();
    super.dispose();
  }

  void startCooldown() {
    timer?.cancel();
    setState(() => seconds = 30);
    timer = Timer.periodic(const Duration(seconds: 1), (t) {
      if (!mounted) return t.cancel();
      if (seconds <= 1) {
        t.cancel();
        setState(() => seconds = 0);
      } else {
        setState(() => seconds -= 1);
      }
    });
  }

  Future<void> send() async {
    final phone = phoneController.text.trim();
    if (!RegExp(r'^\+[1-9]\d{7,14}$').hasMatch(phone)) {
      setState(() => error = 'Use international format, e.g. +251911234567.');
      return;
    }
    if (phone == widget.currentPhone) {
      setState(() => error = 'That is already your phone number.');
      return;
    }
    setState(() {
      busy = true;
      error = null;
    });
    try {
      final result = asMap(
        await widget.client.post('/v1/auth/phone/change/request', {
          'phoneE164': phone,
        }),
      );
      setState(() {
        challengeId = result['challengeId']?.toString();
        developmentCode = result['developmentCode']?.toString();
      });
      startCooldown();
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> verify() async {
    if (challengeId == null) return;
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await widget.client.post('/v1/auth/phone/change/verify', {
        'phoneE164': phoneController.text.trim(),
        'challengeId': challengeId,
        'code': codeController.text.trim(),
      });
      final profile = asMap(await widget.client.get('/v1/users/me'));
      if (mounted) Navigator.pop(context, profile);
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      title: const Text('Change phone number'),
      content: SingleChildScrollView(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text(
              'We will send a six-digit code to the new number. Other devices are signed out after the change.',
              style: TextStyle(color: accountMuted, fontSize: 12, height: 1.4),
            ),
            const SizedBox(height: 14),
            TextField(
              controller: phoneController,
              keyboardType: TextInputType.phone,
              enabled: challengeId == null && !busy,
              decoration: const InputDecoration(
                labelText: 'New phone number',
                hintText: '+251911234567',
              ),
            ),
            if (challengeId != null) ...[
              const SizedBox(height: 14),
              TextField(
                controller: codeController,
                keyboardType: TextInputType.number,
                maxLength: 6,
                autofocus: true,
                decoration: const InputDecoration(
                  labelText: 'Verification code',
                  counterText: '',
                ),
                onSubmitted: (_) => verify(),
              ),
              if (developmentCode != null) ...[
                const SizedBox(height: 6),
                Text(
                  'Development code: $developmentCode',
                  style: const TextStyle(
                    color: accountAccent,
                    fontSize: 12,
                    fontWeight: FontWeight.w700,
                  ),
                ),
              ],
            ],
            if (error != null) ...[
              const SizedBox(height: 10),
              Text(
                error!,
                style: const TextStyle(color: accountDanger, fontSize: 12),
              ),
            ],
          ],
        ),
      ),
      actions: [
        TextButton(
          onPressed: busy ? null : () => Navigator.pop(context),
          child: const Text('Cancel'),
        ),
        if (challengeId == null)
          FilledButton(
            onPressed: busy ? null : send,
            child: Text(busy ? 'Sending…' : 'Send code'),
          )
        else
          FilledButton(
            onPressed: busy ? null : verify,
            child: Text(busy ? 'Working…' : 'Verify & change'),
          ),
      ],
    );
  }
}

class VerificationStatusScreen extends StatelessWidget {
  const VerificationStatusScreen({super.key, required this.profile});
  final Map<String, dynamic> profile;

  @override
  Widget build(BuildContext context) {
    final emailVerified = profile['emailVerified'] == true;
    final phone = (profile['phone'] ?? profile['phoneE164'] ?? '').toString();
    final email = (profile['email'] ?? '').toString();
    Widget row(String title, String subtitle, bool ok) {
      return ListTile(
        leading: Icon(ok ? Icons.verified_rounded : Icons.error_outline_rounded, color: ok ? accountSuccess : Colors.orange),
        title: Text(title),
        subtitle: Text(subtitle),
        trailing: ok ? const StatusPill(label: 'Verified', color: accountSuccess) : const StatusPill(label: 'Not verified', color: Colors.orange),
      );
    }
    return Scaffold(
      appBar: AppBar(title: const Text('Verification')),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          const Text('Verification helps keep your account secure and trusted.', style: TextStyle(color: accountMuted)),
          const SizedBox(height: 12),
          Card(child: Column(children: [
            row('Phone number', phone.isEmpty ? 'No phone number' : phone, phone.isNotEmpty),
            const Divider(height: 1),
            row('Email', email.isEmpty ? 'No email added' : email, emailVerified),
            const Divider(height: 1),
            row('Account identity', 'Use your real name and photo for a trusted profile.', (profile['displayName'] ?? '').toString().trim().isNotEmpty),
          ])),
        ],
      ),
    );
  }
}

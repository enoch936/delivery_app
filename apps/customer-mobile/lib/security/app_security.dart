import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

class AppSecurityStatus {
  const AppSecurityStatus({
    required this.isDebuggable,
    required this.isDebuggerAttached,
    required this.isEmulator,
    required this.isRootedHint,
    required this.isTestKeys,
  });

  final bool isDebuggable;
  final bool isDebuggerAttached;
  final bool isEmulator;
  final bool isRootedHint;
  final bool isTestKeys;

  bool get isCompromised => isRootedHint || isTestKeys;
  bool get needsWarning => !kDebugMode && (isCompromised || isDebuggerAttached || isEmulator);

  static const safe = AppSecurityStatus(
    isDebuggable: false,
    isDebuggerAttached: false,
    isEmulator: false,
    isRootedHint: false,
    isTestKeys: false,
  );
}

class AppSecurity {
  static const _channel = MethodChannel('delivery.app/security');
  static AppSecurityStatus? _cached;
  static bool _warningShown = false;

  static Future<AppSecurityStatus> status() async {
    if (_cached != null) return _cached!;
    if (kIsWeb) {
      _cached = AppSecurityStatus.safe;
      return _cached!;
    }
    try {
      final raw = await _channel.invokeMethod<Map<dynamic, dynamic>>('getSecurityStatus');
      final map = raw ?? const {};
      _cached = AppSecurityStatus(
        isDebuggable: map['isDebuggable'] == true,
        isDebuggerAttached: map['isDebuggerAttached'] == true,
        isEmulator: map['isEmulator'] == true,
        isRootedHint: map['isRootedHint'] == true,
        isTestKeys: map['isTestKeys'] == true,
      );
      return _cached!;
    } catch (_) {
      // Fail safe: never block the app because a platform check is unavailable.
      _cached = AppSecurityStatus(
        isDebuggable: !kReleaseMode,
        isDebuggerAttached: false,
        isEmulator: false,
        isRootedHint: false,
        isTestKeys: false,
      );
      return _cached!;
    }
  }

  static Future<bool> warnIfUnsafe(BuildContext context, {String? action}) async {
    final s = await status();
    if (!s.needsWarning) return true;
    if (_warningShown) return true;
    if (!context.mounted) return true;
    _warningShown = true;
    final reasons = <String>[
      if (s.isRootedHint) 'This device appears to be rooted or modified.',
      if (s.isTestKeys) 'This device is running a test system image.',
      if (s.isEmulator) 'This app is running on an emulator.',
      if (s.isDebuggerAttached) 'A debugger is attached.',
    ];
    final message = reasons.isEmpty
        ? 'This device may not be secure.'
        : reasons.join(' ');
    final proceed = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Security check'),
        content: Text(
          '$message\n\n${action == null ? 'For your safety, avoid sensitive actions on this device.' : 'For your safety, be careful before you $action on this device.'}',
        ),
        actions: [
          TextButton(onPressed: () => Navigator.of(ctx).pop(false), child: const Text('Cancel')),
          FilledButton(onPressed: () => Navigator.of(ctx).pop(true), child: const Text('Continue')),
        ],
      ),
    );
    return proceed == true;
  }
}

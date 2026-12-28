import 'dart:async';

import 'package:flutter/material.dart';

/// Shared loading state for every screen that waits on the server.
/// Shows a visible "Connecting…" message immediately (so a slow Render cold
/// start is never a silent spinner) and offers Retry after [timeout].
class ConnectingLoader extends StatefulWidget {
  const ConnectingLoader({
    super.key,
    this.message = 'Connecting to server…',
    this.timeout = const Duration(seconds: 12),
    this.onRetry,
  });

  final String message;
  final Duration timeout;
  final Future<void> Function()? onRetry;

  @override
  State<ConnectingLoader> createState() => _ConnectingLoaderState();
}

class _ConnectingLoaderState extends State<ConnectingLoader> {
  Timer? _timeoutTimer;
  bool _timedOut = false;

  void _startTimer() {
    _timeoutTimer?.cancel();
    _timeoutTimer = Timer(widget.timeout, () {
      if (mounted) setState(() => _timedOut = true);
    });
  }

  @override
  void initState() {
    super.initState();
    _startTimer();
  }

  @override
  void didUpdateWidget(ConnectingLoader oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.timeout != widget.timeout) _startTimer();
  }

  @override
  void dispose() {
    _timeoutTimer?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurfaceVariant;
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (!_timedOut)
              SizedBox(
                width: 24,
                height: 24,
                child: CircularProgressIndicator(
                  strokeWidth: 2.5,
                  color: theme.colorScheme.primary,
                ),
              )
            else
              Icon(Icons.wifi_tethering, color: muted, size: 32),
            const SizedBox(height: 14),
            Text(
              _timedOut
                  ? '${widget.message} Taking longer than usual.'
                  : widget.message,
              textAlign: TextAlign.center,
              style: theme.textTheme.bodyMedium?.copyWith(color: muted),
            ),
            if (_timedOut && widget.onRetry != null) ...[
              const SizedBox(height: 14),
              FilledButton.icon(
                onPressed: () async {
                  setState(() => _timedOut = false);
                  await widget.onRetry?.call();
                  if (mounted) _startTimer();
                },
                icon: const Icon(Icons.refresh),
                label: const Text('Retry'),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

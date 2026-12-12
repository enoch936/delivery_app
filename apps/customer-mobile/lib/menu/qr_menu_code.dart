String? parseMenuQrCode(String rawValue) {
  final value = rawValue.trim();
  if (value.isEmpty) return null;

  final uri = Uri.tryParse(value);
  if (uri != null && uri.hasScheme) {
    final segments = uri.pathSegments;
    for (var index = 0; index + 2 < segments.length; index++) {
      if (segments[index] == 'menu' && segments[index + 1] == 'qr') {
        return _isMenuCode(segments[index + 2]) ? segments[index + 2] : null;
      }
    }
    return null;
  }
  return _isMenuCode(value) ? value : null;
}

bool _isMenuCode(String value) =>
    RegExp(r'^[A-Za-z0-9][A-Za-z0-9_-]{5,127}$').hasMatch(value);

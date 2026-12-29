/// Pure URL helpers for Cloudinary media sizing, format negotiation and poster frames.
///
/// Non-Cloudinary URLs (e.g. `/v1/social/media/...` or arbitrary hosts) are returned
/// unchanged so API-protected media and third-party hosts keep working as before.
library;

final RegExp _cloudinaryUploadPattern = RegExp(
  r'^/([^/]+)/(image|video)/upload/(.+)$',
);
final RegExp _versionPattern = RegExp(r'^v\d+$');

const Set<String> _cloudinaryKeys = <String>{
  'ac', 'af', 'a', 'ar', 'b', 'bo', 'c', 'co', 'cs', 'd', 'dn', 'dl',
  'e', 'f', 'fl', 'g', 'h', 'if', 'io', 'l', 'o', 'p', 'pg', 'q', 'r', 's', 'so',
  'sp', 't', 'u', 'vc', 'w', 'x', 'y', 'z', 'dpr',
};

bool _isTransformToken(String token) {
  final idx = token.indexOf('_');
  if (idx <= 0 || idx == token.length - 1) return false;
  return _cloudinaryKeys.contains(token.substring(0, idx));
}

bool _looksLikeTransform(String segment) {
  if (segment.isEmpty || _versionPattern.hasMatch(segment)) return false;
  final parts = segment.split(',');
  return parts.every(_isTransformToken);
}

String _tokenKey(String token) {
  final idx = token.indexOf('_');
  return idx <= 0 ? token : token.substring(0, idx);
}

/// Rebuilds a Cloudinary delivery URL, replacing only the transform keys listed
/// in [desiredTokens] while preserving unrelated transforms, version and public id.
String? _rewriteCloudinary(
  String raw, {
  required String expectedResource,
  required List<String> desiredTokens,
  required bool stripExtension,
  String targetExtension = '',
}) {
  final trimmed = raw.trim();
  if (trimmed.isEmpty) return raw;
  final hasScheme = trimmed.startsWith('http://') || trimmed.startsWith('https://');
  final normalized = hasScheme
      ? trimmed
      : trimmed.startsWith('//')
          ? 'https:$trimmed'
          : 'https://$trimmed';
  final uri = Uri.tryParse(normalized);
  if (uri == null || uri.host.toLowerCase() != 'res.cloudinary.com') return raw;
  final match = _cloudinaryUploadPattern.firstMatch(uri.path);
  if (match == null || match[2] != expectedResource) return raw;

  final cloud = match[1]!;
  final resource = match[2]!;
  final segments = match[3]!.split('/').where((s) => s.isNotEmpty).toList();
  final overrideKeys = desiredTokens.map(_tokenKey).toSet();

  final remainingSegments = <String>[];
  var index = 0;
  while (index < segments.length && _looksLikeTransform(segments[index])) {
    final keptTokens = segments[index]
        .split(',')
        .map((t) => t.trim())
        .where((t) => t.isNotEmpty && !overrideKeys.contains(_tokenKey(t)))
        .toList();
    if (keptTokens.isNotEmpty) remainingSegments.add(keptTokens.join(','));
    index++;
  }
  var versionSegment = '';
  if (index < segments.length && _versionPattern.hasMatch(segments[index])) {
    versionSegment = '${segments[index]}/';
    index++;
  }
  if (index >= segments.length) return raw;

  var publicId = segments.sublist(index).join('/');
  if (stripExtension) {
    final slash = publicId.lastIndexOf('/');
    final lastName = slash >= 0 ? publicId.substring(slash + 1) : publicId;
    final dot = lastName.lastIndexOf('.');
    if (dot > 0) {
      publicId = slash >= 0
          ? '${publicId.substring(0, slash + 1)}${lastName.substring(0, dot)}'
          : lastName.substring(0, dot);
    }
    publicId = '$publicId$targetExtension';
  }

  final transformParts = <String>[
    desiredTokens.join(','),
    ...remainingSegments,
  ].join('/');

  return uri
      .replace(path: '/$cloud/$resource/upload/$transformParts/$versionSegment$publicId')
      .toString();
}

/// Returns a resized Cloudinary image URL using automatic format (`f_auto`) and
/// automatic quality (`q_auto`).
///
/// [width] is a maximum width (`c_limit`), so Cloudinary never upscales smaller images.
/// When [blurPlaceholder] is true, requests a tiny 32px blurred image used as an instant
/// low-cost placeholder while the full photo loads.
String? cloudinaryImageUrl(
  String? raw, {
  int? width,
  bool blurPlaceholder = false,
}) {
  if (raw == null) return null;
  if (raw.trim().isEmpty) return raw;
  final effectiveWidth = blurPlaceholder
      ? 32
      : (width != null && width > 0 ? width.clamp(16, 2560) : null);
  final tokens = <String>[
    'f_auto',
    blurPlaceholder ? 'q_auto:low' : 'q_auto',
    if (effectiveWidth != null) 'w_$effectiveWidth',
    if (effectiveWidth != null) 'c_limit',
    if (blurPlaceholder) 'e_blur:600',
  ];
  return _rewriteCloudinary(
    raw,
    expectedResource: 'image',
    desiredTokens: tokens,
    stripExtension: false,
  );
}

/// Extracts a poster frame URL from a Cloudinary video URL (`so_0` = frame at 0s).
/// Returns null when the URL is not a Cloudinary video URL.
String? cloudinaryVideoPosterUrl(String? raw, {int width = 720}) {
  if (raw == null || raw.trim().isEmpty) return null;
  final w = width.clamp(64, 1920);
  return _rewriteCloudinary(
    raw,
    expectedResource: 'video',
    desiredTokens: <String>['so_0', 'f_jpg', 'q_auto', 'w_$w', 'c_limit'],
    stripExtension: true,
    targetExtension: '.jpg',
  );
}

bool isVideoMedia(Map<String, dynamic> media) {
  final type = media['contentType']?.toString() ?? media['mediaType']?.toString() ?? '';
  return type.startsWith('video/') || type == 'video';
}

/// Reads a media map's best card image URL, preferring server-provided
/// Cloudinary variants when present and deriving them for legacy payloads.
String? cardImageUrlFromMedia(Map<String, dynamic> media) {
  if (isVideoMedia(media)) {
    final thumb = media['thumbnailUrl']?.toString();
    if (thumb != null && thumb.isNotEmpty) return thumb;
    return cloudinaryVideoPosterUrl(media['url']?.toString(), width: 720) ??
        media['url']?.toString();
  }
  final card = media['cardUrl']?.toString();
  if (card != null && card.isNotEmpty) return card;
  return cloudinaryImageUrl(media['url']?.toString(), width: 720) ??
      media['url']?.toString();
}

/// Full-resolution (but Cloudinary size-capped) URL for the full-screen viewer.
String? fullImageUrlFromMedia(Map<String, dynamic> media) {
  final full = media['fullUrl']?.toString();
  if (full != null && full.isNotEmpty) return full;
  final raw = media['url']?.toString();
  return cloudinaryImageUrl(raw, width: 1440) ?? raw;
}

String? blurPlaceholderUrlFromMedia(Map<String, dynamic> media) {
  final blur = media['blurPlaceholderUrl']?.toString();
  if (blur != null && blur.isNotEmpty) return blur;
  if (isVideoMedia(media)) {
    return cloudinaryVideoPosterUrl(media['url']?.toString(), width: 64);
  }
  return cloudinaryImageUrl(media['url']?.toString(), blurPlaceholder: true);
}

/// Aspect ratio (`width / height`) from media metadata, clamped to a card-safe
/// range so cards keep their shape before pixels arrive without extreme ratios.
double? cardAspectRatioFromMedia(Map<String, dynamic>? media) {
  if (media == null) return null;
  final w = (media['width'] as num?)?.toDouble();
  final h = (media['height'] as num?)?.toDouble();
  if (w == null || h == null || w <= 0 || h <= 0) return null;
  return (w / h).clamp(0.8, 1.91);
}

/// Discrete physical-pixel decode width buckets so pre-cached images and on-screen
/// cards share the exact same in-memory `ResizeImage` entry.
int bucketDecodeWidth(double logicalWidth, double devicePixelRatio, {int maxWidth = 1440}) {
  const buckets = <int>[96, 160, 240, 360, 540, 720, 960, 1280, 1440];
  final needed = (logicalWidth * devicePixelRatio).ceil();
  for (final bucket in buckets) {
    if (bucket >= needed) return bucket > maxWidth ? maxWidth : bucket;
  }
  return maxWidth;
}


/// Snaps an explicit physical-pixel decode hint (`cacheWidth`) to the same buckets.
int snapDecodeBucket(int physicalPixels, {int maxWidth = 1440}) {
  return bucketDecodeWidth(physicalPixels / 2, 2, maxWidth: maxWidth);
}

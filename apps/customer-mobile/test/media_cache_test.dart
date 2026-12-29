import 'package:customer_mobile/performance/cache_policy.dart';
import 'package:customer_mobile/performance/etag_cache.dart';
import 'package:customer_mobile/performance/feed_cache.dart';
import 'package:customer_mobile/performance/media_urls.dart';
import 'package:customer_mobile/performance/perf_monitor.dart';
import 'package:customer_mobile/performance/video_cache.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('BoundedPlayerPool', () {
    test('evicts least-recently-used unpinned handle and fires onEvict', () {
      final disposed = <String>[];
      final evicted = <String>[];
      final pool = BoundedPlayerPool<String>(
        maxPlayers: 3,
        dispose: disposed.add,
        onEvict: (id, handle) => evicted.add('$id:$handle'),
      );

      pool.register('v1', 'c1');
      pool.register('v2', 'c2', pinned: true);
      pool.register('v3', 'c3');
      pool.touch('v1'); // v1 is newer than v3 now.
      pool.register('v4', 'c4');

      expect(pool.length, 3);
      expect(pool.contains('v3'), isFalse);
      expect(pool.contains('v1'), isTrue);
      expect(pool.contains('v2'), isTrue);
      expect(pool.contains('v4'), isTrue);
      expect(disposed, ['c3']);
      expect(evicted, ['v3:c3']);

      pool.release('v1');
      expect(pool.length, 2);
      expect(disposed, ['c3', 'c1']);
      // Manual release does not emit onEvict.
      expect(evicted, ['v3:c3']);
    });
  });

  group('planLruEvictions', () {
    test('evicts oldest unprotected entries to stay under byte budget', () {
      final evict = planLruEvictions(
        entries: const [
          LruSizeEntry(key: 'a', sizeBytes: 50, lastUsedMs: 1),
          LruSizeEntry(key: 'b', sizeBytes: 50, lastUsedMs: 2),
          LruSizeEntry(key: 'c', sizeBytes: 50, lastUsedMs: 3),
        ],
        maxBytes: 120,
        incomingKey: 'd',
        incomingBytes: 40,
        protectedKeys: const {'a'},
      );
      expect(evict, ['b', 'c']);
    });
  });

  group('Media URL helpers', () {
    test('rewrites Cloudinary image and video URLs and leaves others untouched', () {
      const imageUrl =
          'https://res.cloudinary.com/demo/image/upload/v12/folder/photo.jpg';
      expect(
        cloudinaryImageUrl(imageUrl, width: 720),
        'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto,w_720,c_limit/v12/folder/photo.jpg',
      );
      expect(
        cloudinaryImageUrl(imageUrl, blurPlaceholder: true),
        'https://res.cloudinary.com/demo/image/upload/f_auto,q_auto:low,w_32,c_limit,e_blur:600/v12/folder/photo.jpg',
      );
      expect(
        cloudinaryVideoPosterUrl(
          'https://res.cloudinary.com/demo/video/upload/v5/folder/clip.mp4',
          width: 480,
        ),
        'https://res.cloudinary.com/demo/video/upload/so_0,f_jpg,q_auto,w_480,c_limit/v5/folder/clip.jpg',
      );
      expect(
        cloudinaryImageUrl('https://example.com/static/pic.png', width: 480),
        'https://example.com/static/pic.png',
      );
    });

    test('prefers server variants and computes clamped aspect ratio', () {
      final media = <String, dynamic>{
        'contentType': 'image/webp',
        'url': 'https://res.cloudinary.com/demo/image/upload/v1/a.webp',
        'cardUrl': 'https://cdn.example.com/card.webp',
        'fullUrl': 'https://cdn.example.com/full.webp',
        'blurPlaceholderUrl': 'https://cdn.example.com/blur.webp',
        'width': 4000,
        'height': 1000,
      };
      expect(cardImageUrlFromMedia(media), 'https://cdn.example.com/card.webp');
      expect(fullImageUrlFromMedia(media), 'https://cdn.example.com/full.webp');
      expect(blurPlaceholderUrlFromMedia(media), 'https://cdn.example.com/blur.webp');
      expect(cardAspectRatioFromMedia(media), 1.91);
      expect(bucketDecodeWidth(180, 2.0), 360);
    });

    test('selectVideoSource prefers HLS over progressive URL', () {
      final hls = selectVideoSource(
        url: 'https://cdn.example.com/clip.mp4',
        hlsUrl: 'https://cdn.example.com/clip.m3u8',
      );
      expect(hls.isHls, isTrue);
      expect(hls.url, 'https://cdn.example.com/clip.m3u8');

      final progressive = selectVideoSource(
        url: 'https://cdn.example.com/clip.mp4',
      );
      expect(progressive.isHls, isFalse);
      expect(progressive.url, 'https://cdn.example.com/clip.mp4');
    });
  });

  group('Feed cache and merging', () {
    test('persists snapshots, enforces TTL, and merges in place without jumping', () async {
      final backend = InMemoryLocalCacheBackend();
      final cache = LocalFeedCache(
        backend: backend,
        scopeId: 'user-1',
        ttl: const Duration(hours: 1),
      );
      final t0 = DateTime(2026, 12, 29, 12);
      await cache.saveSnapshot(
        'posts.global',
        items: [
          {'id': 'p1', 'body': 'Old', 'likeCount': 1, '_localDraft': 'keep'},
          {'id': 'p2', 'body': 'Second', 'likeCount': 2},
        ],
        nextCursor: 'cursor-1',
        now: t0,
      );

      final snap = cache.readSnapshot('posts.global', now: t0.add(const Duration(minutes: 10)));
      expect(snap, isNotNull);
      expect(snap!.nextCursor, 'cursor-1');
      expect(snap.items.length, 2);

      final expired = cache.readSnapshot('posts.global', now: t0.add(const Duration(hours: 2)));
      expect(expired, isNull);

      final merged = mergeFeedItemsInPlace(snap.items, [
        {'id': 'p3', 'body': 'Brand new'},
        {'id': 'p1', 'body': 'Updated', 'likeCount': 9},
      ]);
      expect(merged.map((e) => e['id']).toList(), ['p1', 'p2', 'p3']);
      expect(merged.first['likeCount'], 9);
      expect(merged.first['_localDraft'], 'keep');

      final appended = appendFeedPage(merged, [
        {'id': 'p2', 'body': 'Dup'},
        {'id': 'p4', 'body': 'Page 2'},
      ]);
      expect(appended.map((e) => e['id']).toList(), ['p1', 'p2', 'p3', 'p4']);
    });
  });

  group('EtagCache and PerfMonitor', () {
    test('stores and retrieves conditional ETag entries', () async {
      final cache = EtagCache(backend: InMemoryLocalCacheBackend());
      await cache.put('/v1/social/feed?limit=30', 'W/"abc"', '{"items":[]}');
      expect(cache.ifNoneMatchFor('/v1/social/feed?limit=30'), 'W/"abc"');
      expect(cache.get('/v1/social/feed?limit=30')?.bodyJson, '{"items":[]}');
    });

    test('PerfMonitor tracks cache hits and first content summary', () {
      final monitor = PerfMonitor.instance;
      final t0 = DateTime(2026, 12, 29, 12, 0, 0);
      monitor.markAppStart(now: t0);
      monitor.recordFirstContent(
        fromCache: true,
        source: 'test',
        now: t0.add(const Duration(milliseconds: 42)),
      );
      monitor.recordImage(fromCache: true);
      monitor.recordFirstVideoFrame(
        fromCache: false,
        now: t0.add(const Duration(milliseconds: 180)),
      );
      expect(monitor.firstContentMs, 42);
      expect(monitor.firstContentFromCache, isTrue);
      expect(monitor.firstVideoFrameMs, 180);
      expect(monitor.summaryLine(), contains('feed:42ms(cache)'));
      expect(monitor.summaryLine(), contains('vid:180ms'));
    });
  });
}

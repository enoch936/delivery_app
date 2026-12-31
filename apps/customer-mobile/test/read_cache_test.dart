import 'dart:async';
import 'dart:convert';

import 'package:customer_mobile/app_storage.dart';
import 'package:customer_mobile/main.dart';
import 'package:customer_mobile/performance/feed_cache.dart';
import 'package:customer_mobile/performance/read_cache_policy.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

Future<ApiClient> _client(
  Future<http.Response> Function(http.Request req) handler, {
  String userId = 'u1',
}) async {
  SharedPreferences.setMockInitialValues(<String, Object>{});
  final storage = AppStorage(
    await SharedPreferences.getInstance(),
    const FlutterSecureStorage(),
  );
  final client = ApiClient(
    storage,
    httpClient: MockClient(handler),
    readCacheBackend: InMemoryLocalCacheBackend(),
  );
  client.session = Session(
    accessToken: 'token-$userId',
    refreshToken: 'refresh-$userId',
    user: <String, dynamic>{'id': userId},
  );
  return client;
}

void main() {
  group('readCacheTtlForPath', () {
    test('excludes sensitive/live endpoints', () {
      const excluded = <String>[
        '/v1/auth/login',
        '/v1/payments/orders/1',
        '/v1/tracking/1',
        '/v1/realtime/snapshot',
        '/v1/conversations/1/messages',
        '/v1/social/conversations',
        '/v1/communities/c1/read',
        '/v1/users/me/sessions',
        '/v1/users/me/export',
        '/v1/social/media/abc',
      ];
      for (final path in excluded) {
        expect(readCacheTtlForPath(path), Duration.zero, reason: path);
      }
    });

    test('applies expected tiers', () {
      expect(readCacheTtlForPath('/v1/cart/reconcile'), const Duration(seconds: 5));
      expect(readCacheTtlForPath('/v1/orders?limit=50'), const Duration(seconds: 4));
      expect(readCacheTtlForPath('/v1/orders/history?limit=50'), const Duration(seconds: 15));
      expect(readCacheTtlForPath('/v1/discovery/home?lat=1&lng=2'), const Duration(seconds: 45));
      expect(readCacheTtlForPath('/v1/merchants/m1?lat=1&lng=2'), const Duration(seconds: 30));
      expect(readCacheTtlForPath('/v1/social/feed?limit=20'), const Duration(seconds: 15));
      expect(readCacheTtlForPath('/v1/social/trending?limit=20'), const Duration(seconds: 20));
      expect(readCacheTtlForPath('/v1/catalog-categories'), const Duration(seconds: 120));
      expect(readCacheTtlForPath('/v1/addresses'), const Duration(seconds: 20));
    });
  });

  group('readCacheInvalidationPrefixes', () {
    test('skips high-frequency/no-op mutations and maps domain mutations', () {
      expect(readCacheInvalidationPrefixes('GET', '/v1/cart'), isEmpty);
      expect(readCacheInvalidationPrefixes('POST', '/v1/auth/refresh'), isEmpty);
      expect(readCacheInvalidationPrefixes('POST', '/v1/location/ping'), isEmpty);

      expect(
        readCacheInvalidationPrefixes('POST', '/v1/cart/items'),
        contains('/v1/cart'),
      );
      expect(
        readCacheInvalidationPrefixes('POST', '/v1/social/posts/1/comments'),
        containsAll(<String>['/v1/social', '/v1/social/feed', '/v1/social/posts']),
      );
      expect(
        readCacheInvalidationPrefixes('POST', '/v1/orders'),
        containsAll(<String>['/v1/orders', '/v1/cart', '/v1/discovery/home']),
      );
    });
  });

  group('ApiReadCache', () {
    test('fresh hit returns without network', () async {
      var calls = 0;
      final cache = ApiReadCache(
        () => 'u1',
        () => false,
        (path, {timeout, maxAttempts, cacheResponse = true, conditional = true}) async {
          calls++;
          return <String, dynamic>{'ok': true};
        },
        InMemoryLocalCacheBackend(),
      );
      cache.ttlResolver = (_) => const Duration(minutes: 5);

      final first = await cache.get('/v1/merchants');
      final second = await cache.get('/v1/merchants');

      expect(calls, 1);
      expect(first, isA<Map>());
      expect(second, isA<Map>());
    });

    test('stale SWR returns cached immediately and updates on changed payload', () async {
      var calls = 0;
      final cache = ApiReadCache(
        () => 'u1',
        () => false,
        (path, {timeout, maxAttempts, cacheResponse = true, conditional = true}) async {
          calls++;
          return <String, dynamic>{'v': calls};
        },
        InMemoryLocalCacheBackend(),
      );
      cache.ttlResolver = (_) => const Duration(milliseconds: 1);

      final first = await cache.get('/v1/discovery/home');
      expect((first as Map)['v'], 1);

      await Future<void>.delayed(const Duration(milliseconds: 10));

      final updates = <String>[];
      final sub = cache.updates.listen(updates.add);
      dynamic onFreshValue;
      final stale = await cache.withRequestOptions(
        '/v1/discovery/home',
        onFresh: (fresh) => onFreshValue = fresh,
        run: () => cache.get('/v1/discovery/home'),
      );

      expect((stale as Map)['v'], 1, reason: 'stale value returned immediately');

      await Future<void>.delayed(const Duration(milliseconds: 50));
      await sub.cancel();

      expect(calls, 2);
      expect((onFreshValue as Map)['v'], 2);
      expect(updates, ['/v1/discovery/home']);
      expect((cache.read('/v1/discovery/home') as Map)['v'], 2);
    });

    test('stale SWR does not emit update when payload unchanged', () async {
      var calls = 0;
      final cache = ApiReadCache(
        () => 'u1',
        () => false,
        (path, {timeout, maxAttempts, cacheResponse = true, conditional = true}) async {
          calls++;
          return <String, dynamic>{'v': 1};
        },
        InMemoryLocalCacheBackend(),
      );
      cache.ttlResolver = (_) => const Duration(milliseconds: 1);
      await cache.get('/v1/discovery/home');
      await Future<void>.delayed(const Duration(milliseconds: 10));

      final updates = <String>[];
      final sub = cache.updates.listen(updates.add);
      var onFreshCalls = 0;
      final stale = await cache.withRequestOptions(
        '/v1/discovery/home',
        onFresh: (_) => onFreshCalls++,
        run: () => cache.get('/v1/discovery/home'),
      );
      expect((stale as Map)['v'], 1);
      await Future<void>.delayed(const Duration(milliseconds: 50));
      await sub.cancel();
      expect(calls, 2);
      expect(onFreshCalls, 0);
      expect(updates, isEmpty);
    });

    test('foreground miss dedupes concurrent requests', () async {
      var calls = 0;
      final completer = Completer<Map<String, dynamic>>();
      final cache = ApiReadCache(
        () => 'u1',
        () => false,
        (path, {timeout, maxAttempts, cacheResponse = true, conditional = true}) {
          calls++;
          return completer.future;
        },
        InMemoryLocalCacheBackend(),
      );
      cache.ttlResolver = (_) => const Duration(minutes: 5);

      final a = cache.get('/v1/catalog-categories');
      final b = cache.get('/v1/catalog-categories');
      expect(calls, 1);

      completer.complete(<String, dynamic>{'items': <dynamic>[]});
      final results = await Future.wait([a, b]);
      expect(identical(results[0], results[1]), isTrue);
      expect(calls, 1);
    });

    test('mutation invalidation prevents slow pre-mutation response from repopulating', () async {
      final first = Completer<Map<String, dynamic>>();
      final cache = ApiReadCache(
        () => 'u1',
        () => false,
        (path, {timeout, maxAttempts, cacheResponse = true, conditional = true}) {
          return first.future;
        },
        InMemoryLocalCacheBackend(),
      );
      cache.ttlResolver = (_) => const Duration(minutes: 5);

      final pending = cache.get('/v1/orders?limit=50');
      cache.invalidateForMutation('POST', '/v1/orders');
      expect(cache.read('/v1/orders?limit=50'), isNull);

      first.complete(<String, dynamic>{
        'items': <dynamic>[{'id': 'old'}]
      });
      await pending;

      // Must not resurrect invalidated key.
      expect(cache.read('/v1/orders?limit=50'), isNull);
    });

    test('readCached does not resurrect invalidated keys and is account-isolated', () async {
      var account = 'u1';
      final backend = InMemoryLocalCacheBackend();
      final cache = ApiReadCache(
        () => account,
        () => false,
        (path, {timeout, maxAttempts, cacheResponse = true, conditional = true}) async {
          return <String, dynamic>{'user': account, 'path': path};
        },
        backend,
      );
      cache.ttlResolver = (_) => const Duration(minutes: 5);

      await cache.get('/v1/addresses');
      expect((cache.read('/v1/addresses') as Map)['user'], 'u1');

      account = 'u2';
      expect(cache.read('/v1/addresses'), isNull,
          reason: 'must not leak another account cache');

      account = 'u1';
      cache.invalidate('/v1/addresses');
      expect(cache.read('/v1/addresses'), isNull);
    });
  });

  group('ApiClient.getCacheFirst', () {
    test('forceRefresh bypasses fresh cache and returns fresh payload', () async {
      var calls = 0;
      final client = await _client((req) async {
        calls++;
        return http.Response(jsonEncode(<String, dynamic>{'v': calls}), 200,
            headers: {'content-type': 'application/json'});
      });

      final first = await client.get('/v1/social/feed?limit=20');
      expect((first as Map)['v'], 1);
      expect(calls, 1);

      final cached = await client.get('/v1/social/feed?limit=20');
      expect((cached as Map)['v'], 1);
      expect(calls, 1, reason: 'fresh TTL hit should not hit network');

      final forced = await client.getCacheFirst('/v1/social/feed?limit=20',
          forceRefresh: true);
      expect((forced as Map)['v'], 2);
      expect(calls, 2);
      client.dispose();
    });
  });
}

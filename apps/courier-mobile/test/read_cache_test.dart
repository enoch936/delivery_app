import 'package:courier_mobile/performance/read_cache.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('courierReadCacheTtlForPath', () {
    test('applies courier TTL tiers and excludes sensitive/live endpoints', () {
      expect(courierReadCacheTtlForPath('/v1/courier/me'), const Duration(seconds: 15));
      expect(courierReadCacheTtlForPath('/v1/courier/earnings'), const Duration(seconds: 10));
      expect(courierReadCacheTtlForPath('/v1/parcel-requests/courier/history?limit=20'),
          const Duration(seconds: 15));
      expect(courierReadCacheTtlForPath('/v1/reviews/pending'), const Duration(seconds: 10));
      expect(courierReadCacheTtlForPath('/v1/maps/config'), const Duration(seconds: 60));
      expect(courierReadCacheTtlForPath('/v1/courier/deliveries/123'),
          const Duration(seconds: 3));

      expect(courierReadCacheTtlForPath('/v1/courier/offers/1'), Duration.zero);
      expect(courierReadCacheTtlForPath('/v1/courier/location'), Duration.zero);
      expect(courierReadCacheTtlForPath('/v1/tracking/1'), Duration.zero);
      expect(courierReadCacheTtlForPath('/v1/chat/threads/1'), Duration.zero);
      expect(courierReadCacheTtlForPath('/v1/payments/1'), Duration.zero);
      expect(courierReadCacheTtlForPath('/v1/auth/refresh'), Duration.zero);
    });
  });

  group('courierInvalidationPrefixesForMutation', () {
    test('skips location pings and invalidates delivery/profile mutations', () {
      expect(courierInvalidationPrefixesForMutation('POST', '/v1/courier/location'), isEmpty);
      expect(courierInvalidationPrefixesForMutation('GET', '/v1/courier/me'), isEmpty);

      expect(
        courierInvalidationPrefixesForMutation('POST', '/v1/courier/deliveries/1/accept'),
        containsAll(<String>['/v1/courier/deliveries', '/v1/courier/me', '/v1/courier/earnings']),
      );
      expect(
        courierInvalidationPrefixesForMutation('PATCH', '/v1/users/me'),
        containsAll(<String>['/v1/courier/me', '/v1/users/me']),
      );
    });
  });
}

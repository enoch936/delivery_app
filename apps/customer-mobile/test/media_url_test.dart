import 'package:flutter_test/flutter_test.dart';
import 'package:customer_mobile/main.dart';

void main() {
  test('resolves relative API media paths against the /api base', () {
    expect(
      resolveMediaUrl('/v1/social/media/123'),
      '$apiBaseUrl/v1/social/media/123',
    );
    expect(
      resolveMediaUrl('v1/merchant/profile-images/1/logo?v=2'),
      '$apiBaseUrl/v1/merchant/profile-images/1/logo?v=2',
    );
    expect(
      resolveMediaUrl('https://res.cloudinary.com/demo/image/upload/a.jpg'),
      'https://res.cloudinary.com/demo/image/upload/a.jpg',
    );
    expect(resolveMediaUrl(null), isNull);
    expect(resolveMediaUrl('   '), isNull);
  });
}

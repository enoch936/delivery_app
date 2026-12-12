import 'package:flutter_test/flutter_test.dart';
import 'package:customer_mobile/menu/qr_menu_code.dart';

void main() {
  test('accepts a generated code or the public menu URL', () {
    expect(parseMenuQrCode('QR1234567890ABCD'), 'QR1234567890ABCD');
    expect(
      parseMenuQrCode('https://merchant.example/menu/qr/QR1234567890ABCD'),
      'QR1234567890ABCD',
    );
  });

  test('rejects unrelated, malformed, and ambiguous values', () {
    expect(parseMenuQrCode(''), isNull);
    expect(
      parseMenuQrCode('https://merchant.example/store/merchant-a'),
      isNull,
    );
    expect(parseMenuQrCode('https://merchant.example/menu/qr/no'), isNull);
    expect(parseMenuQrCode('QR1234567890ABCD/extra'), isNull);
  });
}

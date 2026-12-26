import 'package:flutter_test/flutter_test.dart';
import 'package:customer_mobile/account/support_screen.dart';

void main() {
  test(
    'support message ownership recognizes requester and legacy customer roles',
    () {
      expect(isSupportRequesterMessage({'senderRole': 'requester'}), isTrue);
      expect(isSupportRequesterMessage({'senderRole': 'CUSTOMER'}), isTrue);
      expect(isSupportRequesterMessage({'senderRole': 'staff'}), isFalse);
      expect(
        isSupportRequesterMessage({'senderRole': 'staff_internal'}),
        isFalse,
      );
      expect(isSupportRequesterMessage(const {}), isFalse);
    },
  );
}

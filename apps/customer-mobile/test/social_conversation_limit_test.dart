import 'dart:io';

import 'package:flutter_test/flutter_test.dart';

void main() {
  test('conversation screen does not request messages above server cap', () {
    final limits = File('lib/social/social_api_limits.dart').readAsStringSync();
    final source = File('lib/social/conversation.dart').readAsStringSync();
    expect(limits.contains('static const int messagesPageSize = 50;'), isTrue);
    expect(limits.contains('static const int maxPageSize = 50;'), isTrue);
    expect(source.contains('limit=100'), isFalse);
    expect(source.contains(r'messages?limit=$_socialMessagesPageSize'), isTrue);
    expect(source.contains('_loadOlder()'), isTrue);
    expect(source.contains('nextCursor'), isTrue);
  });
}

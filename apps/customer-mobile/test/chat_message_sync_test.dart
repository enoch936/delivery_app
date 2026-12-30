import 'package:customer_mobile/orders/chat_message_sync.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('live order chat messages insert and sort without replacing the list', () {
    final merged = mergeChatMessages(
      [
        {
          'id': 'msg-2',
          'body': 'Second',
          'createdAt': '2026-12-30T10:00:02.000Z',
        },
      ],
      [
        {
          'id': 'msg-1',
          'body': 'First',
          'createdAt': '2026-12-30T10:00:01.000Z',
        },
      ],
    );

    expect(merged.map((message) => message['id']), ['msg-1', 'msg-2']);
  });

  test('replayed and enriched message events update the same message once', () {
    final merged = mergeChatMessages(
      [
        {
          'id': 'msg-1',
          'body': 'Photo attached',
          'createdAt': '2026-12-30T10:00:01.000Z',
        },
      ],
      [
        {
          'id': 'msg-1',
          'body': 'Photo attached',
          'attachments': [
            {'id': 'attachment-1'},
          ],
          'createdAt': '2026-12-30T10:00:01.000Z',
        },
      ],
    );

    expect(merged, hasLength(1));
    expect(merged.single['attachments'], [
      {'id': 'attachment-1'},
    ]);
  });

  test('the sender does not gain an unread count for their own chat event', () {
    expect(isUnreadChatMessageForViewer('user-1', 'user-1'), isFalse);
    expect(isUnreadChatMessageForViewer('user-2', 'user-1'), isTrue);
    expect(isUnreadChatMessageForViewer(null, 'user-1'), isTrue);
  });
}

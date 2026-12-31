import 'dart:collection';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:visibility_detector/visibility_detector.dart';

import 'package:customer_mobile/app_storage.dart';
import 'package:customer_mobile/main.dart';

class _ShareRepostApiClient extends ApiClient {
  _ShareRepostApiClient(super.storage, this.feedItems);

  List<Map<String, dynamic>> feedItems;
  final List<({String method, String path, Object? body})> requests = [];
  final Queue<int> shareCounts = Queue();
  int feedLoads = 0;
  int repostCount = 0;

  @override
  Future<dynamic> get(String path) async {
    if (path == '/v1/social/feed?limit=20') {
      feedLoads++;
      return {'items': feedItems};
    }
    if (path.startsWith('/v1/social/')) {
      if (path == '/v1/social/profile/me' || path == '/v1/social/actors/me') {
        return <String, dynamic>{};
      }
      return {'items': <Map<String, dynamic>>[]};
    }
    return <String, dynamic>{};
  }

  @override
  Future<dynamic> post(
    String path, [
    Object? body,
    Map<String, String>? headers,
  ]) async {
    requests.add((method: 'POST', path: path, body: body));
    if (path.endsWith('/share')) {
      final count = shareCounts.isNotEmpty ? shareCounts.removeFirst() : 0;
      final channel = body is Map ? body['channel'] : null;
      return {'id': 'share-1', 'channel': channel, 'shareCount': count};
    }
    if (path.endsWith('/repost')) {
      repostCount += 1;
      return {'id': 'repost-1', 'reposted': true, 'repostCount': repostCount};
    }
    return <String, dynamic>{};
  }

  @override
  Future<dynamic> delete(String path) async {
    requests.add((method: 'DELETE', path: path, body: null));
    if (path.endsWith('/repost')) {
      repostCount = repostCount > 0 ? repostCount - 1 : 0;
      return {'reposted': false, 'repostCount': repostCount};
    }
    return <String, dynamic>{};
  }

  List<({String method, String path, Object? body})> requestsTo(String path) =>
      requests.where((request) => request.path == path).toList();
}

Map<String, dynamic> _post(
  String id, {
  int repostCount = 0,
  int shareCount = 0,
  bool viewerReposted = false,
}) => {
  'id': id,
  'authorName': 'Test merchant',
  'authorType': 'merchant',
  'authorHandle': 'test',
  'createdAt': '2026-12-19T10:00:00.000Z',
  'body': 'A test post',
  'likeCount': 0,
  'viewerLiked': false,
  'commentCount': 0,
  'shareCount': shareCount,
  'repostCount': repostCount,
  'viewerReposted': viewerReposted,
  'media': <Map<String, dynamic>>[],
};

Future<_ShareRepostApiClient> _makeClient(
  List<Map<String, dynamic>> posts, {
  String? viewerId = 'viewer-1',
}) async {
  SharedPreferences.setMockInitialValues({});
  final storage = AppStorage(
    await SharedPreferences.getInstance(),
    const FlutterSecureStorage(),
  );
  final client = _ShareRepostApiClient(storage, posts);
  if (viewerId != null) {
    client.session = Session(
      accessToken: 'access',
      refreshToken: 'refresh',
      user: {'id': viewerId},
    );
  }
  return client;
}

Future<void> _showFeed(WidgetTester tester, _ShareRepostApiClient client) async {
  await tester.pumpWidget(
    MaterialApp(
      home: Scaffold(body: SocialScreen(client: client)),
    ),
  );
  await tester.pumpAndSettle();
}

Finder _button(String kind, String postId) =>
    find.byKey(ValueKey('social-$kind-$postId'));

Finder _label(String kind, String postId, String value) => find.descendant(
  of: _button(kind, postId),
  matching: find.text(value),
);

Finder _icon(String kind, String postId, IconData icon) => find.descendant(
  of: _button(kind, postId),
  matching: find.byIcon(icon),
);

void main() {
  setUpAll(() {
    VisibilityDetectorController.instance.updateInterval = Duration.zero;
  });

  test('public post link formats and deep link parsing are host-scoped', () {
    expect(
      socialPostPublicUrl('post-1'),
      'https://delivery-merchant-azure.vercel.app/p/post-1',
    );
    expect(parseSocialPostId(Uri.parse('deliveryapp://post/post-1')), 'post-1');
    expect(parseSocialPostId(Uri.parse('deliveryapp:///p/post-1')), 'post-1');
    expect(
      parseSocialPostId(
        Uri.parse('https://delivery-merchant-azure.vercel.app/p/post-1'),
      ),
      'post-1',
    );
    expect(
      parseSocialPostId(Uri.parse('https://evil.example/p/post-1')),
      isNull,
    );
    expect(
      parseSocialPostId(
        Uri.parse(
          'https://delivery-merchant-azure.vercel.app/menu/qr/code',
        ),
      ),
      isNull,
    );
  });

  testWidgets('copy link uses the public post page and server share count', (
    tester,
  ) async {
    final client = await _makeClient([_post('post-1')]);
    client.shareCounts.addAll([1, 1]);
    String? copied;
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      SystemChannels.platform,
      (call) async {
        if (call.method == 'Clipboard.setData') {
          copied = (call.arguments as Map)['text']?.toString();
        }
        return null;
      },
    );
    addTearDown(() {
      tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
        SystemChannels.platform,
        null,
      );
    });

    await _showFeed(tester, client);
    expect(client.feedLoads, 1);

    await tester.tap(_button('share', 'post-1'));
    await tester.pumpAndSettle();
    expect(find.text('Copy link'), findsOneWidget);
    expect(find.text('Share externally'), findsOneWidget);
    expect(find.text('Repost'), findsNothing);

    await tester.tap(find.text('Copy link'));
    await tester.pumpAndSettle();
    expect(
      copied,
      'https://delivery-merchant-azure.vercel.app/p/post-1',
    );
    expect(client.requestsTo('/v1/social/posts/post-1/share').length, 1);
    expect(_label('share', 'post-1', '1'), findsOneWidget);
    expect(client.feedLoads, 1);

    await tester.tap(_button('share', 'post-1'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Copy link'));
    await tester.pumpAndSettle();
    expect(client.requestsTo('/v1/social/posts/post-1/share').length, 2);
    expect(_label('share', 'post-1', '1'), findsOneWidget);
    expect(client.feedLoads, 1);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('repost button toggles state and count without reloading feed', (
    tester,
  ) async {
    final client = await _makeClient([_post('post-1')]);
    await _showFeed(tester, client);
    expect(client.feedLoads, 1);

    await tester.tap(_button('repost', 'post-1'));
    await tester.pumpAndSettle();
    expect(
      client.requestsTo('/v1/social/posts/post-1/repost').single.method,
      'POST',
    );
    expect(_icon('repost', 'post-1', Icons.repeat_on_rounded), findsOneWidget);
    expect(_label('repost', 'post-1', '1'), findsOneWidget);
    expect(client.feedLoads, 1);

    await tester.tap(_button('repost', 'post-1'));
    await tester.pumpAndSettle();
    expect(
      client.requestsTo('/v1/social/posts/post-1/repost').last.method,
      'DELETE',
    );
    expect(_icon('repost', 'post-1', Icons.repeat_rounded), findsOneWidget);
    expect(_label('repost', 'post-1', '0'), findsOneWidget);
    expect(client.feedLoads, 1);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('long pressing repost opens the optional caption composer', (
    tester,
  ) async {
    final client = await _makeClient([_post('post-1')]);
    await _showFeed(tester, client);

    await tester.longPress(_button('repost', 'post-1'));
    await tester.pumpAndSettle();
    expect(find.byType(TextField), findsOneWidget);
    await tester.enterText(find.byType(TextField), 'Worth a look');
    await tester.tap(find.widgetWithText(FilledButton, 'Repost'));
    await tester.pumpAndSettle();

    final request = client.requestsTo('/v1/social/posts/post-1/repost').single;
    expect(request.body, {'caption': 'Worth a look'});
    expect(_icon('repost', 'post-1', Icons.repeat_on_rounded), findsOneWidget);
    expect(_label('repost', 'post-1', '1'), findsOneWidget);
    expect(client.feedLoads, 1);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('realtime post stats patch counters and only own repost state', (
    tester,
  ) async {
    final client = await _makeClient([_post('post-1')]);
    await _showFeed(tester, client);
    expect(client.feedLoads, 1);

    client.realtime.postStats.value = {
      'post-1': {
        'type': 'post.stats',
        'postId': 'post-1',
        'actorUserId': 'viewer-2',
        'likeCount': 5,
        'shareCount': 2,
        'repostCount': 2,
        'viewerReposted': true,
      },
    };
    await tester.pump();
    expect(_label('like', 'post-1', '5'), findsOneWidget);
    expect(_label('share', 'post-1', '2'), findsOneWidget);
    expect(_label('repost', 'post-1', '2'), findsOneWidget);
    expect(_icon('repost', 'post-1', Icons.repeat_rounded), findsOneWidget);
    expect(client.feedLoads, 1);

    client.realtime.postStats.value = {
      'post-1': {
        'type': 'post.stats',
        'postId': 'post-1',
        'actorUserId': 'viewer-1',
        'likeCount': 5,
        'shareCount': 2,
        'repostCount': 3,
        'viewerReposted': true,
      },
    };
    await tester.pump();
    expect(_label('repost', 'post-1', '3'), findsOneWidget);
    expect(_icon('repost', 'post-1', Icons.repeat_on_rounded), findsOneWidget);
    expect(client.feedLoads, 1);
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump(const Duration(milliseconds: 400));
  });
}

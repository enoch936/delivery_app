import 'dart:io';

import 'package:customer_mobile/app_storage.dart';
import 'package:customer_mobile/main.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:visibility_detector/visibility_detector.dart';

class _CommentsClient extends ApiClient {
  _CommentsClient(super.storage);

  final List<Map<String, dynamic>> postedComments = [];
  List<Map<String, dynamic>> comments = [];

  @override
  Future<dynamic> get(String path) async {
    if (path == '/v1/social/feed?limit=20' || path.startsWith('/v1/social/feed?')) {
      return {
        'items': [
          {
            'id': 'post-1',
            'authorName': 'Test merchant',
            'authorType': 'merchant',
            'authorHandle': 'test',
            'createdAt': '2026-12-20T10:00:00.000Z',
            'body': 'A post with comments',
            'likeCount': 0,
            'viewerLiked': false,
            'commentCount': 0,
            'shareCount': 0,
            'repostCount': 0,
            'media': <Map<String, dynamic>>[],
          },
        ],
      };
    }
    if (path.startsWith('/v1/social/posts/post-1/comments')) {
      return {'items': comments, 'nextCursor': null};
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
    if (path == '/v1/social/posts/post-1/comments') {
      final map = body is Map
          ? Map<String, dynamic>.from(body)
          : <String, dynamic>{};
      postedComments.add(map);
      final created = <String, dynamic>{
        'id': 'comment-${postedComments.length}',
        'authorName': 'You',
        'authorUserId': 'me',
        'body': map['body'] ?? '',
        'createdAt': '2026-12-20T10:05:00.000Z',
        'reactionCount': 0,
        'viewerReacted': false,
        'media': <Map<String, dynamic>>[],
      };
      comments = [...comments, created];
      return created;
    }
    return <String, dynamic>{};
  }
}

Future<_CommentsClient> _makeClient() async {
  SharedPreferences.setMockInitialValues(<String, Object>{});
  final storage = AppStorage(
    await SharedPreferences.getInstance(),
    const FlutterSecureStorage(),
  );
  return _CommentsClient(storage);
}

Future<void> _pumpFeed(WidgetTester tester, _CommentsClient client) async {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = const Size(400, 800);
  addTearDown(() {
    tester.view.resetPhysicalSize();
    tester.view.resetDevicePixelRatio();
  });
  await tester.pumpWidget(
    MaterialApp(
      home: Scaffold(body: SocialScreen(client: client)),
    ),
  );
  await tester.pumpAndSettle();
}

void _setupTestEnvironment() {
  TestWidgetsFlutterBinding.ensureInitialized();
  VisibilityDetectorController.instance.updateInterval = Duration.zero;
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  messenger.setMockMethodCallHandler(
    const MethodChannel('plugins.flutter.io/path_provider'),
    (call) async {
      final dir = Directory.systemTemp.createTempSync('customer_comments_test_');
      return dir.path;
    },
  );
}

void main() {
  _setupTestEnvironment();

  testWidgets('comment sheet composer is full width and sends a long comment', (
    tester,
  ) async {
    final client = await _makeClient();
    await _pumpFeed(tester, client);

    await tester.tap(find.byKey(const ValueKey('social-comment-post-1')));
    await tester.pumpAndSettle();

    expect(find.text('Comments'), findsOneWidget);
    expect(find.text('Start the conversation'), findsOneWidget);

    final fieldFinder = find.byKey(const ValueKey('comment-composer-field'));
    expect(fieldFinder, findsOneWidget);

    final sheetWidth = tester.getSize(find.byType(BottomSheet)).width;
    final fieldWidth = tester.getSize(fieldFinder).width;
    // Field should span most of the sheet (avatar + gap takes a small fixed amount).
    expect(fieldWidth, greaterThan(sheetWidth * 0.62));
    expect(fieldWidth, lessThan(sheetWidth));

    final longComment = List<String>.filled(
      12,
      'This is a thoughtful long comment with ትኩስ እንጀራ and friendly words',
    ).join(' ');
    await tester.enterText(fieldFinder, longComment);
    await tester.pump();

    expect(find.text(longComment), findsOneWidget);

    final send = find.byKey(const ValueKey('comment-send'));
    expect(send, findsOneWidget);
    expect(tester.widget<FilledButton>(send).onPressed, isNotNull);
    expect(tester.getSize(send).width, greaterThanOrEqualTo(48));
    expect(tester.getSize(send).height, greaterThanOrEqualTo(48));

    await tester.tap(send);
    await tester.pump();
    await tester.pumpAndSettle();

    expect(client.postedComments, hasLength(1));
    expect(client.postedComments.single['body'], longComment);
    expect(find.text(longComment), findsWidgets);

    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump(const Duration(milliseconds: 600));
  });
}

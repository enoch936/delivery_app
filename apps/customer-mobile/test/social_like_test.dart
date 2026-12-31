import 'dart:async';
import 'dart:collection';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:visibility_detector/visibility_detector.dart';

import 'package:customer_mobile/app_storage.dart';
import 'package:customer_mobile/main.dart';

class _SocialLikeApiClient extends ApiClient {
  _SocialLikeApiClient(super.storage, this.feedItems);

  List<Map<String, dynamic>> feedItems;
  final List<String> likeRequests = [];
  final Queue<Completer<dynamic>> _likeResponses = Queue();
  int feedLoads = 0;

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

  Future<dynamic> _queueLikeResponse(String method) {
    likeRequests.add(method);
    final response = Completer<dynamic>();
    _likeResponses.add(response);
    return response.future;
  }

  @override
  Future<dynamic> post(
    String path, [
    Object? body,
    Map<String, String>? headers,
  ]) {
    if (path.endsWith('/like')) return _queueLikeResponse('POST');
    return Future<dynamic>.value(<String, dynamic>{});
  }

  @override
  Future<dynamic> delete(String path) {
    if (path.endsWith('/like')) return _queueLikeResponse('DELETE');
    return Future<dynamic>.value(<String, dynamic>{});
  }

  void respondNext({required bool liked, required int likeCount}) {
    _likeResponses.removeFirst().complete({
      'liked': liked,
      'likeCount': likeCount,
    });
  }

  void failNext(Object error) {
    _likeResponses.removeFirst().completeError(error);
  }
}

Map<String, dynamic> _post(String id, {bool liked = false, int count = 0}) => {
  'id': id,
  'authorName': 'Test merchant',
  'authorType': 'merchant',
  'authorHandle': 'test',
  'createdAt': '2026-12-19T10:00:00.000Z',
  'body': 'A test post',
  'likeCount': count,
  'viewerLiked': liked,
  'commentCount': 0,
  'shareCount': 0,
  'repostCount': 0,
  'media': <Map<String, dynamic>>[],
};

Future<_SocialLikeApiClient> _makeClient(
  List<Map<String, dynamic>> posts,
) async {
  SharedPreferences.setMockInitialValues({});
  final storage = AppStorage(
    await SharedPreferences.getInstance(),
    const FlutterSecureStorage(),
  );
  return _SocialLikeApiClient(storage, posts);
}

Finder _likeButton(String postId) =>
    find.byKey(ValueKey('social-like-$postId'));

Finder _likeIcon(String postId, IconData icon) =>
    find.descendant(of: _likeButton(postId), matching: find.byIcon(icon));

Future<void> _showFeed(WidgetTester tester, _SocialLikeApiClient client) async {
  await tester.pumpWidget(
    MaterialApp(
      home: Scaffold(body: SocialScreen(client: client)),
    ),
  );
  await tester.pumpAndSettle();
}

void main() {
  setUpAll(() {
    VisibilityDetectorController.instance.updateInterval = Duration.zero;
  });

  testWidgets('one tap likes and the next tap unlikes', (tester) async {
    final client = await _makeClient([_post('post-1')]);
    await _showFeed(tester, client);

    final button = _likeButton('post-1');
    expect(button, findsOneWidget);
    expect(tester.getSize(button).height, greaterThanOrEqualTo(48));

    await tester.tap(button);
    await tester.pump();
    expect(client.likeRequests, ['POST']);
    expect(_likeIcon('post-1', Icons.favorite_rounded), findsOneWidget);

    client.respondNext(liked: true, likeCount: 1);
    await tester.pumpAndSettle();
    expect(_likeIcon('post-1', Icons.favorite_rounded), findsOneWidget);

    await tester.tap(button);
    await tester.pump();
    expect(client.likeRequests, ['POST', 'DELETE']);
    expect(_likeIcon('post-1', Icons.favorite_border_rounded), findsOneWidget);

    client.respondNext(liked: false, likeCount: 0);
    await tester.pumpAndSettle();
    expect(_likeIcon('post-1', Icons.favorite_border_rounded), findsOneWidget);
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('ten rapid taps finish at the latest requested state', (
    tester,
  ) async {
    final client = await _makeClient([_post('post-1')]);
    await _showFeed(tester, client);

    final button = _likeButton('post-1');
    for (var tap = 0; tap < 10; tap++) {
      await tester.tap(button);
      await tester.pump(const Duration(milliseconds: 20));
    }

    expect(client.likeRequests, ['POST']);
    client.respondNext(liked: true, likeCount: 1);
    await tester.pumpAndSettle();
    expect(client.likeRequests, ['POST', 'DELETE']);

    client.respondNext(liked: false, likeCount: 0);
    await tester.pumpAndSettle();
    expect(_likeIcon('post-1', Icons.favorite_border_rounded), findsOneWidget);
    expect(
      find.descendant(of: button, matching: find.text('0')),
      findsOneWidget,
    );
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets('a failed queued request rolls back to the latest confirmation', (
    tester,
  ) async {
    final client = await _makeClient([_post('post-1')]);
    await _showFeed(tester, client);

    final button = _likeButton('post-1');
    await tester.tap(button);
    await tester.pump();
    await tester.tap(button);
    await tester.pump();

    client.respondNext(liked: true, likeCount: 1);
    await tester.pumpAndSettle();
    expect(client.likeRequests, ['POST', 'DELETE']);

    client.failNext(StateError('offline'));
    await tester.pumpAndSettle();
    expect(_likeIcon('post-1', Icons.favorite_rounded), findsOneWidget);
    expect(
      find.descendant(of: button, matching: find.text('1')),
      findsOneWidget,
    );
    await tester.pumpWidget(const SizedBox.shrink());
  });

  testWidgets(
    'refreshing and reordering posts preserves each post like state',
    (tester) async {
      final client = await _makeClient([_post('post-1'), _post('post-2')]);
      await _showFeed(tester, client);

      await tester.tap(_likeButton('post-1'));
      await tester.pump();
      client.respondNext(liked: true, likeCount: 1);
      await tester.pumpAndSettle();

      client.feedItems = [_post('post-2'), _post('post-1')];
      await tester.drag(find.byType(ListView).first, const Offset(0, 420));
      await tester.pumpAndSettle();

      expect(client.feedLoads, greaterThan(1));
      expect(_likeIcon('post-1', Icons.favorite_rounded), findsOneWidget);
      expect(
        _likeIcon('post-2', Icons.favorite_border_rounded),
        findsOneWidget,
      );
      await tester.pumpWidget(const SizedBox.shrink());
    },
  );

  testWidgets('post actions fit a 360px feed in light and dark themes', (
    tester,
  ) async {
    tester.view.physicalSize = const Size(360, 800);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.resetPhysicalSize);
    addTearDown(tester.view.resetDevicePixelRatio);

    for (final brightness in [Brightness.light, Brightness.dark]) {
      final post = _post('responsive-post')
        ..['editedAt'] = '2026-12-29T10:30:00.000Z';
      final client = await _makeClient([post]);
      await tester.pumpWidget(
        MaterialApp(
          theme: ThemeData(
            useMaterial3: true,
            colorScheme: ColorScheme.fromSeed(
              seedColor: const Color(0xFFE8613D),
              brightness: brightness,
            ),
          ),
          home: Scaffold(body: SocialScreen(client: client)),
        ),
      );
      await tester.pumpAndSettle();

      for (final key in [
        'social-like-responsive-post',
        'social-comment-responsive-post',
        'social-repost-responsive-post',
        'social-share-responsive-post',
        'social-save-responsive-post',
      ]) {
        expect(
          tester.getSize(find.byKey(ValueKey(key))).height,
          greaterThanOrEqualTo(48),
        );
      }
      expect(find.textContaining('Edited'), findsOneWidget);
      expect(tester.takeException(), isNull);
      await tester.pumpWidget(const SizedBox.shrink());
    }
  });
}

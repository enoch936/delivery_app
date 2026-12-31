import 'dart:io';

import 'package:customer_mobile/app_storage.dart';
import 'package:customer_mobile/main.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:visibility_detector/visibility_detector.dart';

class _FeedClient extends ApiClient {
  _FeedClient(super.storage, this.posts);

  List<Map<String, dynamic>> posts;

  @override
  Future<dynamic> get(String path) async {
    if (path == '/v1/social/feed?limit=30' ||
        path.startsWith('/v1/social/feed?')) {
      return {'items': posts};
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
    return <String, dynamic>{};
  }
}

Map<String, dynamic> _post(
  String id, {
  String body = 'Short body',
  List<Map<String, dynamic>> media = const <Map<String, dynamic>>[],
}) => {
  'id': id,
  'authorName': 'Test merchant',
  'authorType': 'merchant',
  'authorHandle': 'test',
  'createdAt': '2026-12-20T10:00:00.000Z',
  'body': body,
  'likeCount': 0,
  'viewerLiked': false,
  'commentCount': 0,
  'shareCount': 0,
  'repostCount': 0,
  'media': media,
};

Map<String, dynamic> _videoItem(int width, int height) => {
  'contentType': 'video/mp4',
  'url': 'https://cdn.example.com/media/video-$width-$height.mp4',
  'thumbnailUrl': 'https://cdn.example.com/media/poster-$width-$height.jpg',
  'width': width,
  'height': height,
};

Future<_FeedClient> _makeClient(List<Map<String, dynamic>> posts) async {
  SharedPreferences.setMockInitialValues(<String, Object>{});
  final storage = AppStorage(
    await SharedPreferences.getInstance(),
    const FlutterSecureStorage(),
  );
  return _FeedClient(storage, posts);
}

Future<void> _pumpFeed(WidgetTester tester, _FeedClient client) async {
  await tester.pumpWidget(
    MaterialApp(
      home: Scaffold(body: SocialScreen(client: client)),
    ),
  );
  await tester.pumpAndSettle();
}

void _setPhoneViewport(
  WidgetTester tester, {
  Size size = const Size(400, 800),
}) {
  tester.view.devicePixelRatio = 1;
  tester.view.physicalSize = size;
  addTearDown(() {
    tester.view.resetPhysicalSize();
    tester.view.resetDevicePixelRatio();
  });
}

Text _bodyText(WidgetTester tester, String postId) =>
    tester.widget<Text>(find.byKey(ValueKey('social-post-body-$postId')));

void _setupTestEnvironment() {
  TestWidgetsFlutterBinding.ensureInitialized();
  VisibilityDetectorController.instance.updateInterval = Duration.zero;
  final messenger =
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
  messenger.setMockMethodCallHandler(
    const MethodChannel('plugins.flutter.io/path_provider'),
    (call) async {
      final dir = Directory.systemTemp.createTempSync('customer_feed_test_');
      return dir.path;
    },
  );
}

Future<void> _teardownWidgetTree(WidgetTester tester) async {
  await tester.pumpWidget(const SizedBox.shrink());
  await tester.pump(const Duration(milliseconds: 600));
}

void main() {
  _setupTestEnvironment();

  group('single media ratio and box sizing', () {
    test('rawMediaAspectRatio keeps real ratio without 0.8 clamp', () {
      expect(
        rawMediaAspectRatio(_videoItem(1080, 1920)),
        closeTo(0.5625, 1e-6),
      );
      expect(
        rawMediaAspectRatio(_videoItem(1920, 1080)),
        closeTo(16 / 9, 1e-6),
      );
      expect(rawMediaAspectRatio(_videoItem(800, 800)), 1.0);
      expect(rawMediaAspectRatio({'width': 0, 'height': 100}), isNull);
      expect(rawMediaAspectRatio(null), isNull);
    });

    test('socialSingleMediaBoxSize caps height and width, never crops ratio', () {
      // Narrow portrait: height hits 75% of screen; contained width <= card width.
      final portraitBox = socialSingleMediaBoxSize(
        cardWidth: 380,
        screenHeight: 800,
        aspectRatio: 1080 / 1920,
      );
      expect(portraitBox.width, 380);
      expect(portraitBox.height, 600);
      final containedPortraitW = portraitBox.height * (1080 / 1920);
      expect(containedPortraitW, lessThanOrEqualTo(portraitBox.width));
      expect(containedPortraitW / portraitBox.height, closeTo(9 / 16, 1e-6));

      // Wide landscape: real ratio, full card width.
      final wideBox = socialSingleMediaBoxSize(
        cardWidth: 360,
        screenHeight: 800,
        aspectRatio: 16 / 9,
      );
      expect(wideBox.width, 360);
      expect(wideBox.height, closeTo(202.5, 1e-6));

      // Square: square box.
      final squareBox = socialSingleMediaBoxSize(
        cardWidth: 360,
        screenHeight: 800,
        aspectRatio: 1,
      );
      expect(squareBox, const Size(360, 360));

      // Ultra-tall portrait narrower than the height-capped box: never exceeds
      // 75% of screen height, and contained width fits inside box (side gaps).
      final narrowBox = socialSingleMediaBoxSize(
        cardWidth: 380,
        screenHeight: 800,
        aspectRatio: 9 / 21,
      );
      expect(narrowBox.height, 600);
      expect(narrowBox.width, 380);
      expect(narrowBox.height * (9 / 21), lessThan(narrowBox.width));
    });
  });

  group('collapsible post body', () {
    testWidgets(
      'More appears only for text over 4 lines in English and Amharic',
      (tester) async {
        _setPhoneViewport(tester);
        final longEnglish = List<String>.filled(
          40,
          'Fresh injera and kitfo delivered warm to your door today',
        ).join(' ');
        final longAmharic = List<String>.filled(
          60,
          'ዛሬ ትኩስ እንጀራ እና ቅትፎ በአዲስ አበባ ይደርስዎታል።',
        ).join(' ');
        final client = await _makeClient([
          _post('long-en', body: longEnglish),
          _post('short-en', body: 'A quick one-line update.'),
          _post('long-am', body: longAmharic),
          _post('short-am', body: 'ሰላም! እንኳን ደህና መጡ።'),
          _post('explicit-lines', body: '1\n2\n3\n4\n5'),
        ]);
        await _pumpFeed(tester, client);

        Finder moreBtn(String id) => find.byKey(ValueKey('social-more-$id'));
        Finder bodyFinder(String id) =>
            find.byKey(ValueKey('social-post-body-$id'));

        final expectations = <String, bool>{
          'long-en': true,
          'short-en': false,
          'long-am': true,
          'short-am': false,
          'explicit-lines': true,
        };
        for (final entry in expectations.entries) {
          await tester.scrollUntilVisible(
            bodyFinder(entry.key),
            240,
            scrollable: find
                .descendant(
                  of: find.byType(RefreshIndicator).first,
                  matching: find.byType(Scrollable),
                )
                .first,
          );
          await tester.pump();
          expect(bodyFinder(entry.key), findsOneWidget);
          if (entry.value) {
            expect(moreBtn(entry.key), findsOneWidget);
          } else {
            expect(moreBtn(entry.key), findsNothing);
          }
        }

        final collapsedText = _bodyText(tester, 'explicit-lines');
        expect(collapsedText.maxLines, 4);
        expect(collapsedText.overflow, TextOverflow.ellipsis);

        await _teardownWidgetTree(tester);
      },
    );

    testWidgets('More expands in place and Less collapses with animation', (
      tester,
    ) async {
      _setPhoneViewport(tester);
      final longEnglish = List<String>.filled(
        40,
        'Fresh injera and kitfo delivered warm to your door today',
      ).join(' ');
      final client = await _makeClient([
        _post('long-en', body: longEnglish),
        _post('short-en', body: 'Short'),
      ]);
      await _pumpFeed(tester, client);

      final moreBtn = find.byKey(const ValueKey('social-more-long-en'));
      final bodyFinder = find.byKey(const ValueKey('social-post-body-long-en'));

      expect(moreBtn, findsOneWidget);
      final collapsedHeight = tester.getSize(bodyFinder).height;
      expect(_bodyText(tester, 'long-en').maxLines, 4);
      expect(_bodyText(tester, 'long-en').overflow, TextOverflow.ellipsis);
      expect(find.text('More'), findsOneWidget);

      final animatedSizeFinder = find
          .ancestor(of: bodyFinder, matching: find.byType(AnimatedSize))
          .first;
      final animatedSize = tester.widget<AnimatedSize>(animatedSizeFinder);
      expect(animatedSize.duration, greaterThan(Duration.zero));
      expect(
        animatedSize.duration,
        lessThan(const Duration(milliseconds: 500)),
      );

      await tester.tap(moreBtn);
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 40));
      final midHeight = tester.getSize(bodyFinder).height;
      expect(midHeight, greaterThanOrEqualTo(collapsedHeight));
      await tester.pumpAndSettle();

      expect(_bodyText(tester, 'long-en').maxLines, isNull);
      expect(find.text('Less'), findsOneWidget);
      final expandedHeight = tester.getSize(bodyFinder).height;
      expect(expandedHeight, greaterThan(collapsedHeight));
      expect(midHeight, lessThanOrEqualTo(expandedHeight));

      await tester.ensureVisible(moreBtn);
      await tester.pumpAndSettle();
      await tester.tap(moreBtn);
      await tester.pumpAndSettle();
      expect(_bodyText(tester, 'long-en').maxLines, 4);
      expect(find.text('More'), findsOneWidget);
      expect(tester.getSize(bodyFinder).height, closeTo(collapsedHeight, 1));

      await _teardownWidgetTree(tester);
    });

    testWidgets('expanded body stays expanded after rebuild and list recycling', (
      tester,
    ) async {
      _setPhoneViewport(tester);
      final longBody = List<String>.filled(
        35,
        'Slow cooked doro wat with berbere spice and fresh bread',
      ).join(' ');
      final posts = <Map<String, dynamic>>[
        _post('persist-me', body: longBody),
        // Keep under 30 items so the single mock page has hasMorePosts == false.
        for (var i = 0; i < 24; i++)
          _post(
            'filler-$i',
            body:
                'Filler post $i with enough words to wrap onto two lines in feed',
          ),
      ];
      final client = await _makeClient(posts);
      await _pumpFeed(tester, client);

      final moreBtn = find.byKey(const ValueKey('social-more-persist-me'));
      await tester.ensureVisible(moreBtn);
      await tester.pumpAndSettle();
      await tester.tap(moreBtn);
      await tester.pumpAndSettle();
      expect(_bodyText(tester, 'persist-me').maxLines, isNull);

      // Ordinary widget rebuild keeps expanded state.
      await tester.pumpWidget(
        MaterialApp(
          home: Scaffold(body: SocialScreen(client: client)),
        ),
      );
      await tester.pumpAndSettle();
      expect(_bodyText(tester, 'persist-me').maxLines, isNull);

      // Scroll far enough away that ListView disposes the card, then return.
      final position = tester
          .state<ScrollableState>(
            find
                .descendant(
                  of: find.byKey(
                    const PageStorageKey<String>('social-feed-list'),
                  ),
                  matching: find.byType(Scrollable),
                )
                .first,
          )
          .position;
      position.jumpTo(3500);
      await tester.pumpAndSettle();
      expect(
        find.byKey(const ValueKey('social-post-body-persist-me')),
        findsNothing,
      );

      position.jumpTo(0);
      await tester.pumpAndSettle();
      expect(_bodyText(tester, 'persist-me').maxLines, isNull);
      expect(
        find.descendant(of: moreBtn, matching: find.text('Less')),
        findsOneWidget,
      );

      await _teardownWidgetTree(tester);
    });
  });

  group('single video and image frames', () {
    Future<void> expectVideoBox({
      required WidgetTester tester,
      required int w,
      required int h,
      required double expectedHeight,
    }) async {
      _setPhoneViewport(tester);
      final client = await _makeClient([
        _post('video-post', media: [_videoItem(w, h)]),
      ]);
      await _pumpFeed(tester, client);

      final boxFinder = find.byKey(const ValueKey('social-single-media-box'));
      expect(boxFinder, findsOneWidget);
      final size = tester.getSize(boxFinder);
      expect(size.width, closeTo(368, 1e-3)); // card width = 400 - 2*16
      expect(size.width, lessThanOrEqualTo(368));
      expect(size.height, lessThanOrEqualTo(0.75 * 800 + 1e-3));
      expect(size.height, closeTo(expectedHeight, 1e-3));

      // Poster before playback uses BoxFit.contain (whole frame, no face crop),
      // never the old 16:9 cover poster.
      final images = tester.widgetList<CachedAppImage>(
        find.descendant(of: boxFinder, matching: find.byType(CachedAppImage)),
      );
      expect(images.any((image) => image.fit == BoxFit.contain), isTrue);
      expect(
        find.byKey(const ValueKey('social-single-video-fullscreen')),
        findsOneWidget,
      );

      // Full-screen open control still opens the viewer.
      await tester.tap(
        find.byKey(const ValueKey('social-single-video-fullscreen')),
        warnIfMissed: false,
      );
      await tester.pumpAndSettle();
      expect(find.text('1/1'), findsOneWidget);
      await tester.pageBack();
      await tester.pumpAndSettle();

      await _teardownWidgetTree(tester);
    }

    testWidgets('single 9:16 video keeps ratio within 75% screen height', (
      tester,
    ) async {
      await expectVideoBox(
        tester: tester,
        w: 1080,
        h: 1920,
        expectedHeight: 600,
      );
    });

    testWidgets('single 16:9 video renders wide at its real ratio', (
      tester,
    ) async {
      await expectVideoBox(
        tester: tester,
        w: 1920,
        h: 1080,
        expectedHeight: 368 / (16 / 9),
      );
    });

    testWidgets('single square video renders square', (tester) async {
      await expectVideoBox(
        tester: tester,
        w: 1000,
        h: 1000,
        expectedHeight: 368,
      );
    });

    testWidgets('single portrait image keeps real ratio with BoxFit.contain', (
      tester,
    ) async {
      _setPhoneViewport(tester);
      final client = await _makeClient([
        _post(
          'img-post',
          media: [
            {
              'contentType': 'image/jpeg',
              'url': 'https://cdn.example.com/photo.jpg',
              'width': 1080,
              'height': 1920,
            },
          ],
        ),
      ]);
      await _pumpFeed(tester, client);

      final boxFinder = find.byKey(const ValueKey('social-single-media-box'));
      expect(boxFinder, findsOneWidget);
      final size = tester.getSize(boxFinder);
      expect(size.width, closeTo(368, 1e-3));
      expect(size.height, closeTo(600, 1e-3));

      final images = tester.widgetList<CachedAppImage>(
        find.descendant(of: boxFinder, matching: find.byType(CachedAppImage)),
      );
      expect(images.any((image) => image.fit == BoxFit.contain), isTrue);
      expect(images.any((image) => image.fit == BoxFit.cover), isFalse);

      await _teardownWidgetTree(tester);
    });

    testWidgets('video without backend aspect ratio keeps fixed 16:9 box', (
      tester,
    ) async {
      _setPhoneViewport(tester);
      final client = await _makeClient([
        _post(
          'video-no-ratio',
          media: [
            {
              'contentType': 'video/mp4',
              'url': 'https://cdn.example.com/video.mp4',
              // no width/height/aspectRatio on purpose
            },
          ],
        ),
      ]);
      await _pumpFeed(tester, client);

      final boxFinder = find.byKey(const ValueKey('social-single-media-box'));
      expect(boxFinder, findsOneWidget);
      final before = tester.getSize(boxFinder);
      expect(before.width, closeTo(368, 1e-3));
      expect(before.height, closeTo(368 / (16 / 9), 1e-3));

      // Simulate a few frames / state changes; box must not jump.
      await tester.pump(const Duration(milliseconds: 120));
      await tester.pump(const Duration(milliseconds: 300));
      final after = tester.getSize(boxFinder);
      expect(after.width, closeTo(before.width, 1e-3));
      expect(after.height, closeTo(before.height, 1e-3));

      await _teardownWidgetTree(tester);
    });
  });
}

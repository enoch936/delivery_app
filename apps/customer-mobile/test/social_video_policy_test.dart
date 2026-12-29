import 'package:flutter_test/flutter_test.dart';

import 'package:customer_mobile/main.dart';

void main() {
  test('social video autoplay is limited to the visible foreground item', () {
    const visible = SocialVideoPolicy(
      index: 2,
      activeIndex: 2,
      inForeground: true,
    );
    const adjacent = SocialVideoPolicy(
      index: 3,
      activeIndex: 2,
      inForeground: true,
    );
    const distant = SocialVideoPolicy(
      index: 5,
      activeIndex: 2,
      inForeground: true,
    );
    const background = SocialVideoPolicy(
      index: 2,
      activeIndex: 2,
      inForeground: false,
    );

    expect(visible.active, isTrue);
    expect(visible.preload, isTrue);
    expect(adjacent.active, isFalse);
    expect(adjacent.preload, isTrue);
    expect(distant.active, isFalse);
    expect(distant.preload, isFalse);
    expect(background.active, isFalse);
    expect(background.preload, isTrue);
  });

  test('social video loops only short clips and maps mute state to volume', () {
    expect(SocialVideoPolicy.shouldLoop(const Duration(seconds: 15)), isTrue);
    expect(SocialVideoPolicy.shouldLoop(const Duration(seconds: 45)), isFalse);
    expect(SocialVideoPolicy.volumeFor(muted: true), 0);
    expect(SocialVideoPolicy.volumeFor(muted: false), 1);
  });
}

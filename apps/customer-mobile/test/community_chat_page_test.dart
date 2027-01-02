import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:customer_mobile/app_localizations.dart';
import 'package:customer_mobile/app_storage.dart';
import 'package:customer_mobile/main.dart';

class _FakeCommunityApiClient extends ApiClient {
  _FakeCommunityApiClient(super.storage);

  Map<String, dynamic> community = {
    'id': 'c1',
    'name': 'Addis Builders',
    'description': 'Build together',
    'rules': 'Be kind',
    'visibility': 'public',
    'communityType': 'group',
    'catalog': 'tech',
    'memberCount': 12,
    'membershipStatus': null,
    'memberRole': null,
    'isOwner': false,
    'muted': false,
    'joinRequiresApproval': false,
    'channels': [
      {
        'id': 'ch1',
        'name': 'General',
        'readOnly': false,
        'isAnnouncement': false,
      },
    ],
  };

  List<Map<String, dynamic>> members = [
    {
      'userId': 'u1',
      'displayName': 'Owner One',
      'handle': 'owner1',
      'role': 'owner',
      'capabilities': const [],
    },
    {
      'userId': 'u2',
      'displayName': 'Member Two',
      'handle': 'member2',
      'role': 'member',
      'capabilities': const [],
    },
  ];
  List<Map<String, dynamic>> requests = [
    {
      'userId': 'u3',
      'displayName': 'Pending Three',
      'handle': 'pending3',
      'requestedAt': '2026-01-01T00:00:00Z',
    },
  ];

  List<Map<String, dynamic>> messages = [
    {
      'id': 'm1',
      'seq': 1,
      'channelId': null,
      'senderUserId': 'u2',
      'senderName': 'Member Two',
      'body': 'Hello',
      'reactions': {'like': 1},
      'myReactions': <String>[],
      'createdAt': '2026-01-01T00:00:00Z',
      'pinned': false,
    },
    {
      'id': 'm2',
      'seq': 2,
      'channelId': null,
      'senderUserId': 'u1',
      'senderName': 'Owner One',
      'body': 'Second',
      'reactions': <String, dynamic>{},
      'myReactions': <String>[],
      'createdAt': '2026-01-01T00:01:00Z',
      'pinned': false,
    },
  ];

  final List<String> calls = [];
  bool failJoin = false;
  bool failReact = false;
  bool failSend = false;
  bool failMessages = false;
  int sendCount = 0;

  @override
  Future<dynamic> get(String path) async {
    calls.add('GET $path');
    if (failMessages && path.contains('/messages')) throw Exception('messages failed');
    if (path == '/v1/communities/c1') return community;
    if (path.startsWith('/v1/communities/c1/members')) {
      return {'members': members, 'requests': requests};
    }
    if (path.startsWith('/v1/communities/c1/messages')) {
      return {'items': messages};
    }
    if (path == '/v1/communities/c1/read') {
      return {'unread': {'group': 0}};
    }
    if (path.startsWith('/v1/social/communities/c1/posts')) {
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
    calls.add('POST $path');
    if (path == '/v1/social/communities/c1/join') {
      if (failJoin) throw Exception('join failed');
      community = {...community, 'membershipStatus': 'active', 'memberRole': 'member'};
      return {'status': 'active'};
    }
    if (path == '/v1/communities/c1/messages') {
      if (failSend) throw Exception('send failed');
      sendCount++;
      final payload = body is Map ? Map<String, dynamic>.from(body) : <String, dynamic>{};
      final msg = {
        'id': 'm${messages.length + 1}',
        'seq': messages.length + 1,
        'channelId': payload['channelId'],
        'senderUserId': 'me',
        'senderName': 'Me',
        'body': payload['body'],
        'reactions': <String, dynamic>{},
        'myReactions': <String>[],
        'createdAt': '2026-01-01T00:02:00Z',
        'pinned': false,
      };
      messages = [...messages, msg];
      return msg;
    }
    if (path.contains('/reactions')) {
      if (failReact) throw Exception('react failed');
      return {'reaction': 'like', 'reacted': true, 'count': 2};
    }
    if (path == '/v1/communities/c1/reports') {
      return {'id': 'r1'};
    }
    if (path == '/v1/communities/c1/read') {
      return {'scopeKey': 'group', 'unreadCount': 0};
    }
    if (path == '/v1/communities/c1/typing') return {'ok': true};
    if (path == '/v1/communities/c1/invites') {
      return {'deepLink': 'deliveryapp://community/tok1', 'path': '/community/tok1'};
    }
    if (path.contains('/join-requests/') && path.endsWith('/approve')) {
      return {'ok': true};
    }
    if (path.contains('/join-requests/') && path.endsWith('/reject')) {
      return {'ok': true};
    }
    if (path.startsWith('/v1/social/blocks/')) return {'ok': true};
    if (path == '/v1/social/posts') return {'id': 'p1'};
    return <String, dynamic>{};
  }

  @override
  Future<dynamic> put(String path, [Object? body]) async {
    calls.add('PUT $path');
    if (path == '/v1/communities/c1/mute') {
      final payload = body is Map ? body : const {};
      final muted = payload['muted'] == true;
      community = {...community, 'muted': muted};
      return {'muted': muted, 'scopeKey': 'group'};
    }
    return <String, dynamic>{};
  }

  @override
  Future<dynamic> delete(String path) async {
    calls.add('DELETE $path');
    if (path == '/v1/social/communities/c1/membership') {
      community = {...community, 'membershipStatus': null, 'memberRole': null};
      return {'left': true};
    }
    return <String, dynamic>{};
  }

  @override
  Future<dynamic> patch(String path, [Object? body]) async {
    calls.add('PATCH $path');
    return <String, dynamic>{};
  }
}

Future<_FakeCommunityApiClient> _client() async {
  SharedPreferences.setMockInitialValues({});
  final storage = AppStorage(
    await SharedPreferences.getInstance(),
    const FlutterSecureStorage(),
  );
  return _FakeCommunityApiClient(storage);
}

Widget _wrap(Widget child) {
  return MaterialApp(
    locale: const Locale('en'),
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    home: child,
  );
}

void main() {
  testWidgets('CommunityPage renders header and join action then rolls back on failure', (tester) async {
    final client = await _client();
    client.failJoin = true;

    await tester.pumpWidget(_wrap(CommunityPage(client: client, communityId: 'c1')));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    expect(find.text('Addis Builders'), findsWidgets);
    expect(find.textContaining('12'), findsWidgets);
    expect(find.byKey(const Key('community-join-button')), findsOneWidget);

    await tester.tap(find.byKey(const Key('community-join-button')));
    await tester.pump();
    expect(find.text('Leave'), findsNothing);

    await tester.pump(const Duration(milliseconds: 100));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('community-join-button')), findsOneWidget);
    expect(find.textContaining('join failed'), findsOneWidget);
  });
  testWidgets('private non-member page shows Request to join only', (tester) async {
    final client = await _client();
    client.community = {...client.community, 'visibility': 'private', 'name': 'Secret Circle'};

    await tester.pumpWidget(_wrap(CommunityPage(client: client, communityId: 'c1')));
    await tester.pumpAndSettle();

    expect(find.text('Secret Circle'), findsWidgets);
    expect(find.byKey(const Key('community-request-button')), findsWidgets);
    expect(find.byKey(const Key('community-join-button')), findsNothing);
    expect(client.calls.where((c) => c.contains('/members')), isEmpty);
    expect(client.calls.where((c) => c.contains('/messages')), isEmpty);
    expect(client.calls.where((c) => c.contains('/feed')), isEmpty);
  });

  testWidgets('manager sees Manage, Members tab role badges and pending requests', (tester) async {
    final client = await _client();
    client.community = {
      ...client.community,
      'membershipStatus': 'active',
      'memberRole': 'owner',
      'isOwner': true,
      'pendingRequestCount': 1,
    };

    await tester.pumpWidget(_wrap(CommunityPage(client: client, communityId: 'c1')));
    await tester.pumpAndSettle();

    expect(find.byKey(const Key('community-manage-button')), findsOneWidget);
    await tester.tap(find.text('Members'));
    await tester.pumpAndSettle();

    expect(find.text('Owner'), findsWidgets);
    final membersList = find.byType(Scrollable).last;
    await tester.scrollUntilVisible(
      find.byKey(const Key('community-member-u2')),
      240,
      scrollable: membersList,
    );
    await tester.pumpAndSettle();
    expect(find.text('Member'), findsWidgets);
    expect(find.byKey(const Key('community-member-actions-u2')), findsOneWidget);

    await tester.tap(find.byKey(const Key('community-member-actions-u2')));
    await tester.pumpAndSettle();
    expect(find.text('Make admin'), findsOneWidget);
    expect(find.text('Ban'), findsOneWidget);
    await tester.tapAt(const Offset(20, 100));
    await tester.pumpAndSettle();

    await tester.scrollUntilVisible(
      find.byKey(const Key('community-request-approve-u3')),
      240,
      scrollable: membersList,
    );
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('community-request-approve-u3')), findsOneWidget);
    await tester.tap(find.byKey(const Key('community-request-approve-u3')));
    await tester.pumpAndSettle();
    expect(client.calls.any((c) => c.contains('/join-requests/u3/approve')), isTrue);
  });

  testWidgets('report community dialog posts a report and mute toggles optimistically', (tester) async {
    final client = await _client();
    client.community = {...client.community, 'membershipStatus': 'active', 'memberRole': 'member'};

    await tester.pumpWidget(_wrap(CommunityPage(client: client, communityId: 'c1')));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('community-mute-button')));
    await tester.pump();
    expect(client.calls.any((c) => c == 'PUT /v1/communities/c1/mute'), isTrue);

    await tester.tap(find.byType(PopupMenuButton<String>));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('community-report-button')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('community-report-reason-spam')));
    await tester.pumpAndSettle();
    expect(client.calls.any((c) => c == 'POST /v1/communities/c1/reports'), isTrue);
  });

  testWidgets('CommunityChatWidget renders channels and ordered messages, sends and reacts', (tester) async {
    final client = await _client();

    await tester.pumpWidget(_wrap(
      Scaffold(
        body: CommunityChatWidget(
          client: client,
          communityId: 'c1',
          channels: client.community['channels'] as List<Map<String, dynamic>>,
        ),
      ),
    ));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 50));

    expect(find.byKey(const Key('community-channel-ch1')), findsOneWidget);
    expect(find.text('Hello'), findsOneWidget);
    expect(find.text('Second'), findsOneWidget);

    final helloTop = tester.getTopLeft(find.text('Hello')).dy;
    final secondTop = tester.getTopLeft(find.text('Second')).dy;
    expect(helloTop, lessThan(secondTop));

    await tester.enterText(find.byKey(const Key('community-message-input')), 'Third');
    await tester.tap(find.byKey(const Key('community-message-send')));
    await tester.pumpAndSettle();
    expect(find.text('Third'), findsOneWidget);

    await tester.tap(find.byKey(const Key('community-react-m1-like')));
    await tester.pumpAndSettle();
    expect(client.calls.any((c) => c == 'POST /v1/communities/c1/messages/m1/reactions'), isTrue);
  });

  testWidgets('CommunityChatWidget shows retry on load error and rolls back failed send', (tester) async {
    final client = await _client();
    client.failSend = true;
    client.failMessages = true;

    await tester.pumpWidget(_wrap(
      Scaffold(
        body: CommunityChatWidget(
          client: client,
          communityId: 'c1',
          channels: const [],
        ),
      ),
    ));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('community-chat-retry')), findsOneWidget);

    client.failMessages = false;
    await tester.tap(find.byKey(const Key('community-chat-retry')));
    await tester.pumpAndSettle();
    expect(find.text('Hello'), findsOneWidget);

    await tester.enterText(find.byKey(const Key('community-message-input')), 'Broken');
    await tester.tap(find.byKey(const Key('community-message-send')));
    await tester.pumpAndSettle();
    expect(find.textContaining('send failed'), findsOneWidget);
    expect(find.text('Broken'), findsOneWidget);
  });
}

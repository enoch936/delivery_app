import 'dart:async';
import 'dart:convert';
import 'dart:math';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:shared_preferences/shared_preferences.dart';

class OfflineQueueItem {
  OfflineQueueItem({
    required this.id,
    required this.method,
    required this.path,
    this.body,
    this.headers,
    required this.createdAt,
  });

  final String id;
  final String method;
  final String path;
  final Object? body;
  final Map<String, String>? headers;
  final DateTime createdAt;

  Map<String, dynamic> toJson() => {
        'id': id,
        'method': method,
        'path': path,
        'body': body,
        'headers': headers,
        'createdAt': createdAt.toIso8601String(),
      };

  factory OfflineQueueItem.fromJson(Map<String, dynamic> json) => OfflineQueueItem(
        id: json['id'] as String,
        method: json['method'] as String,
        path: json['path'] as String,
        body: json['body'],
        headers: (json['headers'] as Map?)?.map((key, value) => MapEntry(key.toString(), value.toString())),
        createdAt: DateTime.tryParse(json['createdAt']?.toString() ?? '') ?? DateTime.now(),
      );
}

class AppStorage {
  AppStorage(this._preferences, this._secureStorage);

  final SharedPreferences _preferences;
  final FlutterSecureStorage _secureStorage;
  final Random _random = Random.secure();

  static const _sessionKey = 'delivery.session.v1';
  static const _queueKey = 'delivery.offline_queue.v1';
  static const _cachePrefix = 'delivery.cache.v2.';
  static const _legacyCachePrefix = 'delivery.cache.';
  static const _cacheIndexKey = 'delivery.cache.index.v2';
  static const _cacheMaxEntries = 40;
  static const _cacheMaxChars = 3000000;
  static const _cacheMaxEntryChars = 600000;
  static const _cacheTtl = Duration(days: 7);
  static const _cacheEnvelopeVersion = 2;
  static const _localeKey = 'delivery.locale.v1';
  static const _accountScopeKey = 'delivery.storage.account_scope.v1';

  List<String>? _cacheOrder;
  Future<void> _cacheWriteTail = Future<void>.value();

  static Future<AppStorage> open() async {
    final preferences = await SharedPreferences.getInstance();
    final storage = AppStorage(preferences, const FlutterSecureStorage());
    await storage._removeLegacyCache();
    return storage;
  }

  Future<void> saveSession(Map<String, dynamic> session) =>
      _secureStorage.write(key: _sessionKey, value: jsonEncode(session));

  Future<Map<String, dynamic>?> readSession() async {
    final value = await _secureStorage.read(key: _sessionKey);
    if (value == null || value.isEmpty) return null;
    try {
      final decoded = jsonDecode(value);
      return decoded is Map ? Map<String, dynamic>.from(decoded) : null;
    } catch (_) {
      await clearSession();
      return null;
    }
  }

  Future<void> clearSession() => _secureStorage.delete(key: _sessionKey);

  Future<void> bindAccount(String? accountId) async {
    final nextAccountId = accountId?.trim();
    if (nextAccountId == null || nextAccountId.isEmpty) return;
    final previousAccountId = _preferences.getString(_accountScopeKey);
    if (previousAccountId != null && previousAccountId != nextAccountId) {
      await clearApiCache();
      await clearQueued();
    }
    await _preferences.setString(_accountScopeKey, nextAccountId);
  }

  Future<void> clearAccountBinding() => _preferences.remove(_accountScopeKey);

  Future<void> cacheResponse(String path, dynamic value) => _serializeCache(() async {
        try {
          final encoded = jsonEncode({
            '_deliveryCacheVersion': _cacheEnvelopeVersion,
            'cachedAt': DateTime.now().millisecondsSinceEpoch,
            'value': value,
          });
          if (encoded.length > _cacheMaxEntryChars) return;
          final index = _cacheOrderState
            ..remove(path)
            ..add(path);
          while (index.isNotEmpty &&
              (index.length > _cacheMaxEntries ||
                  _cacheSize(index, extraPath: path, extraValue: encoded) >
                      _cacheMaxChars)) {
            final oldest = index.removeAt(0);
            await _preferences.remove('$_cachePrefix$oldest');
          }
          await _preferences.setString('$_cachePrefix$path', encoded);
          await _preferences.setStringList(_cacheIndexKey, index);
        } catch (_) {
          // Cache writes are best effort and must never fail a live request.
        }
      });

  int _cacheSize(List<String> paths, {String? extraPath, String? extraValue}) {
    var total = extraValue?.length ?? 0;
    for (final path in paths) {
      if (path == extraPath) continue;
      total += _preferences.getString('$_cachePrefix$path')?.length ?? 0;
    }
    return total;
  }

  dynamic readCachedResponse(String path) {
    final value = _preferences.getString('$_cachePrefix$path');
    if (value == null) return null;
    try {
      final decoded = jsonDecode(value);
      if (decoded is! Map || decoded['_deliveryCacheVersion'] != _cacheEnvelopeVersion) {
        unawaited(_removeCacheEntry(path));
        return null;
      }
      final cachedAt = decoded['cachedAt'];
      final age = cachedAt is num
          ? DateTime.now().millisecondsSinceEpoch - cachedAt.toInt()
          : -1;
      if (age < 0 || age > _cacheTtl.inMilliseconds) {
        unawaited(_removeCacheEntry(path));
        return null;
      }
      _cacheOrderState
        ..remove(path)
        ..add(path);
      return decoded['value'];
    } catch (_) {
      unawaited(_removeCacheEntry(path));
      return null;
    }
  }

  Future<void> clearApiCache() => _serializeCache(() async {
        final keys = _preferences
            .getKeys()
            .where((key) => key.startsWith(_cachePrefix))
            .toList();
        _cacheOrderState.clear();
        await Future.wait([
          ...keys.map(_preferences.remove),
          _preferences.remove(_cacheIndexKey),
        ]);
      });

  Future<void> _removeLegacyCache() async {
    final legacyKeys = _preferences.getKeys().where((key) =>
        key.startsWith(_legacyCachePrefix) && !key.startsWith(_cachePrefix));
    await Future.wait(legacyKeys.map(_preferences.remove));
  }

  List<String> get _cacheOrderState => _cacheOrder ??= List<String>.from(
        _preferences.getStringList(_cacheIndexKey) ?? const <String>[],
      );

  Future<void> _removeCacheEntry(String path) => _serializeCache(() async {
        _cacheOrderState.remove(path);
        await Future.wait([
          _preferences.remove('$_cachePrefix$path'),
          _preferences.setStringList(_cacheIndexKey, _cacheOrderState),
        ]);
      });

  Future<void> _serializeCache(Future<void> Function() operation) {
    final next = _cacheWriteTail.then((_) => operation());
    _cacheWriteTail = next.catchError((Object _) {});
    return next;
  }

  List<OfflineQueueItem> queue() {
    final raw = _preferences.getString(_queueKey);
    if (raw == null || raw.isEmpty) return [];
    try {
      final decoded = jsonDecode(raw);
      if (decoded is! List) return [];
      return decoded
          .whereType<Map>()
          .map((item) => OfflineQueueItem.fromJson(Map<String, dynamic>.from(item)))
          .toList();
    } catch (_) {
      return [];
    }
  }

  Future<void> enqueue({
    required String method,
    required String path,
    Object? body,
    Map<String, String>? headers,
  }) async {
    final items = queue();
    final id = '${DateTime.now().microsecondsSinceEpoch}-${_random.nextInt(1 << 32)}';
    items.add(OfflineQueueItem(
      id: id,
      method: method,
      path: path,
      body: body,
      headers: headers,
      createdAt: DateTime.now(),
    ));
    await _writeQueue(items);
  }

  Future<void> removeQueued(String id) async {
    final items = queue()..removeWhere((item) => item.id == id);
    await _writeQueue(items);
  }

  Future<void> clearQueued() async {
    await _preferences.remove(_queueKey);
  }

  Future<void> _writeQueue(List<OfflineQueueItem> items) async {
    await _preferences.setString(
      _queueKey,
      jsonEncode(items.map((item) => item.toJson()).toList()),
    );
  }

  String? get localeCode => _preferences.getString(_localeKey);

  Future<void> setLocaleCode(String? code) async {
    if (code == null || code.isEmpty) {
      await _preferences.remove(_localeKey);
    } else {
      await _preferences.setString(_localeKey, code);
    }
  }
}

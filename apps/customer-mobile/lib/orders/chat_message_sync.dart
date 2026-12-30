List<Map<String, dynamic>> mergeChatMessages(
  Iterable<Map<String, dynamic>> current,
  Iterable<Map<String, dynamic>> updates,
) {
  final merged = current.map((message) => Map<String, dynamic>.from(message)).toList();
  for (final update in updates) {
    final incoming = Map<String, dynamic>.from(update);
    final id = incoming['id']?.toString();
    final index = id == null || id.isEmpty
        ? -1
        : merged.indexWhere((message) => message['id']?.toString() == id);
    if (index < 0) {
      merged.add(incoming);
    } else {
      merged[index] = {...merged[index], ...incoming};
    }
  }
  merged.sort((left, right) =>
      (left['createdAt']?.toString() ?? '').compareTo(
        right['createdAt']?.toString() ?? '',
      ));
  return merged;
}

bool isUnreadChatMessageForViewer(String? senderUserId, String? viewerUserId) =>
    senderUserId == null || senderUserId != viewerUserId;

-- B5: indexes for paged lists, feeds and courier dispatch hot paths.
-- Apply through the migration runner; never apply manually to a hosted database.

-- Keyset/list paging for merchant order history (merchant_id, status, created_at, id).
-- The older orders_merchant_status_idx omits the tie-breaker id needed for cursors.
CREATE INDEX IF NOT EXISTS orders_merchant_status_created_id_idx
  ON orders (merchant_id, status, created_at DESC, id DESC);

-- Dispatch and availability queries filter by online flags and an active order.
CREATE INDEX IF NOT EXISTS courier_availability_active_order_idx
  ON courier_availability (active_order_id)
  WHERE active_order_id IS NOT NULL;

-- Notification lists are keyed by viewer and time, with type-based category filters;
-- unread snapshots are grouped by type. The older partial index does not include type.
CREATE INDEX IF NOT EXISTS notifications_user_type_created_idx
  ON notifications (user_id, notification_type, created_at DESC);

CREATE INDEX IF NOT EXISTS notifications_user_unread_type_idx
  ON notifications (user_id, notification_type)
  WHERE read_at IS NULL;

-- Feed/profile paging uses (author, created_at DESC, id DESC) with hidden posts excluded.
CREATE INDEX IF NOT EXISTS social_posts_visible_author_created_id_idx
  ON social_posts (author_user_id, created_at DESC, id DESC)
  WHERE is_hidden = false;

-- Own following counts and follow-state checks from the viewer side.
CREATE INDEX IF NOT EXISTS social_follows_follower_following_accepted_idx
  ON social_follows (follower_user_id, following_user_id)
  WHERE status = 'accepted';

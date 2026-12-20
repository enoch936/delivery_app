-- Performance indexes for hot read paths (B5).
-- Apply with the migration runner; do not apply manually to hosted DB without approval.

CREATE INDEX IF NOT EXISTS order_items_order_id_idx
  ON order_items (order_id);

CREATE INDEX IF NOT EXISTS notifications_user_unread_created_idx
  ON notifications (user_id, created_at DESC)
  WHERE read_at IS NULL;

CREATE INDEX IF NOT EXISTS social_follows_following_accepted_idx
  ON social_follows (following_user_id, follower_user_id)
  WHERE status = 'accepted';

CREATE INDEX IF NOT EXISTS social_posts_author_public_created_idx
  ON social_posts (author_user_id, created_at DESC)
  WHERE is_hidden = false AND author_merchant_id IS NULL AND author_business_account_id IS NULL;

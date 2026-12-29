BEGIN;

-- Store dimensions and derived URLs for instant layout reservation and fast media playback.
ALTER TABLE social_media_uploads
  ADD COLUMN IF NOT EXISTS width integer CHECK (width IS NULL OR width > 0),
  ADD COLUMN IF NOT EXISTS height integer CHECK (height IS NULL OR height > 0),
  ADD COLUMN IF NOT EXISTS thumbnail_url text,
  ADD COLUMN IF NOT EXISTS hls_url text;

-- Composite indexes for keyset feed pagination and post media joins.
CREATE INDEX IF NOT EXISTS social_posts_feed_keyset_idx
  ON social_posts (created_at DESC, id DESC)
  WHERE is_hidden = false;

CREATE INDEX IF NOT EXISTS social_posts_community_keyset_idx
  ON social_posts (community_id, created_at DESC, id DESC)
  WHERE is_hidden = false AND community_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS social_post_media_post_order_idx
  ON social_post_media (post_id, sort_order);

CREATE INDEX IF NOT EXISTS social_follows_follower_accepted_idx
  ON social_follows (follower_user_id, following_user_id)
  WHERE status = 'accepted';

CREATE INDEX IF NOT EXISTS social_entity_follows_follower_merchant_idx
  ON social_entity_follows (follower_user_id, merchant_id)
  WHERE status = 'accepted' AND merchant_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS social_entity_follows_follower_business_idx
  ON social_entity_follows (follower_user_id, business_account_id)
  WHERE status = 'accepted' AND business_account_id IS NOT NULL;

COMMIT;

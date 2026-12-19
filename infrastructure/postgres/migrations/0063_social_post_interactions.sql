BEGIN;

-- Additive social interactions: edit, repost, bookmark, comment threads/reactions, share metadata.
ALTER TABLE social_posts
  ADD COLUMN IF NOT EXISTS repost_of_post_id uuid REFERENCES social_posts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS edited_at timestamptz;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'social_posts_repost_not_self_check') THEN
    ALTER TABLE social_posts ADD CONSTRAINT social_posts_repost_not_self_check CHECK (repost_of_post_id IS NULL OR repost_of_post_id <> id);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS social_posts_repost_idx ON social_posts (repost_of_post_id, created_at DESC) WHERE repost_of_post_id IS NOT NULL AND is_hidden = false;
CREATE UNIQUE INDEX IF NOT EXISTS social_posts_plain_repost_unique
  ON social_posts (author_user_id, repost_of_post_id)
  WHERE repost_of_post_id IS NOT NULL AND COALESCE(body, '') = '' AND author_merchant_id IS NULL AND author_business_account_id IS NULL AND is_hidden = false;

CREATE TABLE IF NOT EXISTS social_post_bookmarks (
  post_id uuid NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);
CREATE INDEX IF NOT EXISTS social_post_bookmarks_user_idx ON social_post_bookmarks (user_id, created_at DESC);

ALTER TABLE social_post_comments
  ADD COLUMN IF NOT EXISTS parent_comment_id uuid REFERENCES social_post_comments(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS edited_at timestamptz;
CREATE INDEX IF NOT EXISTS social_post_comments_parent_idx ON social_post_comments (post_id, parent_comment_id, created_at ASC) WHERE deleted_at IS NULL AND is_hidden = false;

CREATE TABLE IF NOT EXISTS social_comment_reactions (
  comment_id uuid NOT NULL REFERENCES social_post_comments(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reaction text NOT NULL DEFAULT 'like' CHECK (reaction IN ('like','love','care','celebrate')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (comment_id, user_id)
);
CREATE INDEX IF NOT EXISTS social_comment_reactions_comment_idx ON social_comment_reactions (comment_id);

ALTER TABLE social_post_shares
  ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'in_app' CHECK (channel IN ('in_app','copy_link','external')),
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE social_post_shares DROP CONSTRAINT IF EXISTS social_post_shares_post_id_user_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS social_post_shares_unique_idx ON social_post_shares (post_id, user_id, channel);

COMMIT;

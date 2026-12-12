BEGIN;

-- Minimal social graph/content (additive). Moderation fields included for safety.
CREATE TABLE IF NOT EXISTS social_profiles (
  user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  handle text UNIQUE,
  bio text,
  avatar_url text,
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (handle IS NULL OR handle ~ '^[a-z0-9_]{3,30}$')
);

CREATE TABLE IF NOT EXISTS social_follows (
  follower_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  following_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (follower_user_id, following_user_id),
  CHECK (follower_user_id <> following_user_id)
);
CREATE INDEX IF NOT EXISTS social_follows_following_idx ON social_follows (following_user_id);

CREATE TABLE IF NOT EXISTS social_posts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  author_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'followers', 'private')),
  is_hidden boolean NOT NULL DEFAULT false,
  hidden_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS social_posts_author_idx ON social_posts (author_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS social_posts_public_idx ON social_posts (created_at DESC) WHERE is_hidden = false AND visibility = 'public';

DROP TRIGGER IF EXISTS social_profiles_set_updated_at ON social_profiles;
CREATE TRIGGER social_profiles_set_updated_at
  BEFORE UPDATE ON social_profiles FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS social_posts_set_updated_at ON social_posts;
CREATE TRIGGER social_posts_set_updated_at
  BEFORE UPDATE ON social_posts FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMIT;

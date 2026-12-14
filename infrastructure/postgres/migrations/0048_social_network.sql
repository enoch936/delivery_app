BEGIN;

-- Expand the existing social graph in place. User follow records also carry
-- private-profile requests; accepted legacy rows retain their old meaning.
ALTER TABLE social_follows
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'accepted',
  ADD COLUMN IF NOT EXISTS responded_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'social_follows_status_check') THEN
    ALTER TABLE social_follows ADD CONSTRAINT social_follows_status_check
      CHECK (status IN ('pending','accepted','declined'));
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS social_follows_requests_idx
  ON social_follows (following_user_id, created_at DESC) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS social_follows_accepted_idx
  ON social_follows (follower_user_id, following_user_id) WHERE status = 'accepted';

CREATE TABLE IF NOT EXISTS social_merchant_profiles (
  merchant_id uuid PRIMARY KEY REFERENCES merchants(id) ON DELETE CASCADE,
  handle text UNIQUE,
  bio text CHECK (bio IS NULL OR char_length(bio) <= 500),
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (handle IS NULL OR handle ~ '^[a-z0-9_]{3,30}$')
);

CREATE TABLE IF NOT EXISTS social_business_profiles (
  business_account_id uuid PRIMARY KEY REFERENCES business_accounts(id) ON DELETE CASCADE,
  handle text UNIQUE,
  bio text CHECK (bio IS NULL OR char_length(bio) <= 500),
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (handle IS NULL OR handle ~ '^[a-z0-9_]{3,30}$')
);

CREATE TABLE IF NOT EXISTS social_entity_follows (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  follower_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  merchant_id uuid REFERENCES merchants(id) ON DELETE CASCADE,
  business_account_id uuid REFERENCES business_accounts(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'accepted' CHECK (status IN ('pending','accepted','declined')),
  created_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,
  CHECK (num_nonnulls(merchant_id, business_account_id) = 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS social_entity_follows_merchant_unique
  ON social_entity_follows (follower_user_id, merchant_id) WHERE merchant_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS social_entity_follows_business_unique
  ON social_entity_follows (follower_user_id, business_account_id) WHERE business_account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS social_entity_follows_merchant_idx
  ON social_entity_follows (merchant_id, created_at DESC) WHERE merchant_id IS NOT NULL AND status = 'accepted';
CREATE INDEX IF NOT EXISTS social_entity_follows_business_idx
  ON social_entity_follows (business_account_id, created_at DESC) WHERE business_account_id IS NOT NULL AND status = 'accepted';

CREATE TABLE IF NOT EXISTS social_communities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,59}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  description text NOT NULL CHECK (char_length(description) BETWEEN 1 AND 1200),
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private')),
  owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  owner_merchant_id uuid REFERENCES merchants(id) ON DELETE CASCADE,
  owner_business_account_id uuid REFERENCES business_accounts(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(owner_merchant_id, owner_business_account_id) <= 1)
);
CREATE INDEX IF NOT EXISTS social_communities_discovery_idx
  ON social_communities (created_at DESC) WHERE visibility = 'public';
CREATE TABLE IF NOT EXISTS social_community_members (
  community_id uuid NOT NULL REFERENCES social_communities(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  member_role text NOT NULL DEFAULT 'member' CHECK (member_role IN ('owner','moderator','member')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('pending','active','declined')),
  created_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,
  PRIMARY KEY (community_id, user_id)
);
CREATE INDEX IF NOT EXISTS social_community_members_user_idx
  ON social_community_members (user_id, created_at DESC) WHERE status = 'active';

-- A post always records the authenticated person who submitted it. Optional
-- merchant/business identity fields are presentation and authorization context.
ALTER TABLE social_posts
  ADD COLUMN IF NOT EXISTS author_merchant_id uuid REFERENCES merchants(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS author_business_account_id uuid REFERENCES business_accounts(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS product_id uuid REFERENCES products(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS promotion_id uuid REFERENCES promotions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS community_id uuid REFERENCES social_communities(id) ON DELETE CASCADE;
ALTER TABLE social_posts ALTER COLUMN body DROP NOT NULL;
ALTER TABLE social_posts DROP CONSTRAINT IF EXISTS social_posts_body_check;
ALTER TABLE social_posts ADD CONSTRAINT social_posts_body_check
  CHECK (body IS NULL OR char_length(body) BETWEEN 1 AND 2000);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'social_posts_author_context_check') THEN
    ALTER TABLE social_posts ADD CONSTRAINT social_posts_author_context_check
      CHECK (num_nonnulls(author_merchant_id, author_business_account_id) <= 1);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS social_posts_merchant_idx
  ON social_posts (author_merchant_id, created_at DESC) WHERE author_merchant_id IS NOT NULL AND is_hidden = false;
CREATE INDEX IF NOT EXISTS social_posts_business_idx
  ON social_posts (author_business_account_id, created_at DESC) WHERE author_business_account_id IS NOT NULL AND is_hidden = false;
CREATE INDEX IF NOT EXISTS social_posts_product_idx
  ON social_posts (product_id, created_at DESC) WHERE product_id IS NOT NULL AND is_hidden = false;
CREATE INDEX IF NOT EXISTS social_posts_community_idx
  ON social_posts (community_id, created_at DESC) WHERE community_id IS NOT NULL AND is_hidden = false;

CREATE TABLE IF NOT EXISTS social_post_likes (
  post_id uuid NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, user_id)
);
CREATE INDEX IF NOT EXISTS social_post_likes_user_idx ON social_post_likes (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS social_post_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
  author_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 2000),
  is_hidden boolean NOT NULL DEFAULT false,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS social_post_comments_timeline_idx
  ON social_post_comments (post_id, created_at ASC) WHERE deleted_at IS NULL AND is_hidden = false;
CREATE TABLE IF NOT EXISTS social_post_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  caption text CHECK (caption IS NULL OR char_length(caption) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (post_id, user_id)
);
CREATE INDEX IF NOT EXISTS social_post_shares_user_idx ON social_post_shares (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS social_media_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  file_name text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 160),
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg','image/png','image/webp','video/mp4','video/webm')),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 26214400),
  checksum_sha256 char(64) NOT NULL CHECK (checksum_sha256 ~ '^[a-f0-9]{64}$'),
  total_chunks integer NOT NULL CHECK (total_chunks BETWEEN 1 AND 64),
  storage_key text,
  status text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading','ready','attached','expired')),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '24 hours',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((status IN ('uploading','expired') AND storage_key IS NULL) OR (status IN ('ready','attached') AND storage_key IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS social_media_upload_owner_idx
  ON social_media_uploads (owner_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS social_media_upload_expiry_idx
  ON social_media_uploads (expires_at) WHERE status IN ('uploading','ready');
CREATE TABLE IF NOT EXISTS social_media_upload_chunks (
  upload_id uuid NOT NULL REFERENCES social_media_uploads(id) ON DELETE CASCADE,
  chunk_index integer NOT NULL CHECK (chunk_index BETWEEN 0 AND 63),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 524288),
  checksum_sha256 char(64) NOT NULL CHECK (checksum_sha256 ~ '^[a-f0-9]{64}$'),
  storage_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (upload_id, chunk_index)
);
CREATE TABLE IF NOT EXISTS social_post_media (
  post_id uuid NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
  upload_id uuid NOT NULL UNIQUE REFERENCES social_media_uploads(id) ON DELETE RESTRICT,
  sort_order smallint NOT NULL CHECK (sort_order BETWEEN 0 AND 4),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (post_id, sort_order)
);

CREATE TABLE IF NOT EXISTS social_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  direct_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','declined','blocked')),
  created_by_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  last_message_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS social_conversation_participants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES social_conversations(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  merchant_id uuid REFERENCES merchants(id) ON DELETE CASCADE,
  business_account_id uuid REFERENCES business_accounts(id) ON DELETE CASCADE,
  last_read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(user_id, merchant_id, business_account_id) = 1)
);
CREATE UNIQUE INDEX IF NOT EXISTS social_conversation_user_participant_idx
  ON social_conversation_participants (conversation_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS social_conversation_merchant_participant_idx
  ON social_conversation_participants (conversation_id, merchant_id) WHERE merchant_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS social_conversation_business_participant_idx
  ON social_conversation_participants (conversation_id, business_account_id) WHERE business_account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS social_conversation_user_inbox_idx
  ON social_conversation_participants (user_id, conversation_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS social_conversation_merchant_inbox_idx
  ON social_conversation_participants (merchant_id, conversation_id) WHERE merchant_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS social_conversation_business_inbox_idx
  ON social_conversation_participants (business_account_id, conversation_id) WHERE business_account_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS social_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES social_conversations(id) ON DELETE CASCADE,
  sender_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  sender_merchant_id uuid REFERENCES merchants(id) ON DELETE CASCADE,
  sender_business_account_id uuid REFERENCES business_accounts(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(sender_merchant_id, sender_business_account_id) <= 1)
);
CREATE INDEX IF NOT EXISTS social_messages_timeline_idx
  ON social_messages (conversation_id, created_at DESC, id DESC);

DROP TRIGGER IF EXISTS social_merchant_profiles_set_updated_at ON social_merchant_profiles;
CREATE TRIGGER social_merchant_profiles_set_updated_at BEFORE UPDATE ON social_merchant_profiles FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS social_business_profiles_set_updated_at ON social_business_profiles;
CREATE TRIGGER social_business_profiles_set_updated_at BEFORE UPDATE ON social_business_profiles FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS social_communities_set_updated_at ON social_communities;
CREATE TRIGGER social_communities_set_updated_at BEFORE UPDATE ON social_communities FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS social_conversations_set_updated_at ON social_conversations;
CREATE TRIGGER social_conversations_set_updated_at BEFORE UPDATE ON social_conversations FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMIT;

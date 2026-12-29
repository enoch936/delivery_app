BEGIN;

ALTER TABLE social_communities
  ADD COLUMN IF NOT EXISTS community_type text NOT NULL DEFAULT 'group',
  ADD COLUMN IF NOT EXISTS catalog_slug text,
  ADD COLUMN IF NOT EXISTS avatar_url text,
  ADD COLUMN IF NOT EXISTS cover_url text;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'social_communities_community_type_check') THEN
    ALTER TABLE social_communities ADD CONSTRAINT social_communities_community_type_check
      CHECK (community_type IN ('group','channel'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'social_communities_catalog_slug_check') THEN
    ALTER TABLE social_communities ADD CONSTRAINT social_communities_catalog_slug_check
      CHECK (catalog_slug IS NULL OR catalog_slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'social_communities_media_urls_check') THEN
    ALTER TABLE social_communities ADD CONSTRAINT social_communities_media_urls_check
      CHECK ((avatar_url IS NULL OR char_length(avatar_url) <= 2048 AND avatar_url LIKE 'https://%')
         AND (cover_url IS NULL OR char_length(cover_url) <= 2048 AND cover_url LIKE 'https://%'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'social_communities_catalog_fk') THEN
    ALTER TABLE social_communities ADD CONSTRAINT social_communities_catalog_fk
      FOREIGN KEY (catalog_slug) REFERENCES catalog_categories(slug) ON DELETE SET NULL;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS social_communities_catalog_idx
  ON social_communities (catalog_slug, created_at DESC) WHERE visibility = 'public';
CREATE INDEX IF NOT EXISTS social_communities_type_idx
  ON social_communities (community_type, created_at DESC);

ALTER TABLE community_channels
  ADD COLUMN IF NOT EXISTS read_only boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_announcement boolean NOT NULL DEFAULT false;

ALTER TABLE community_messages
  ADD COLUMN IF NOT EXISTS reply_to_id uuid REFERENCES community_messages(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS mentions jsonb NOT NULL DEFAULT '[]'::jsonb;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'community_messages_mentions_check') THEN
    ALTER TABLE community_messages ADD CONSTRAINT community_messages_mentions_check
      CHECK (jsonb_typeof(mentions) = 'array' AND jsonb_array_length(mentions) <= 20);
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS community_messages_reply_idx
  ON community_messages (reply_to_id) WHERE reply_to_id IS NOT NULL;

ALTER TABLE community_permission_grants DROP CONSTRAINT IF EXISTS community_permission_grants_capability_check;
ALTER TABLE community_permission_grants ADD CONSTRAINT community_permission_grants_capability_check
  CHECK (capability IN (
    'edit_info','add_members','remove_members','approve_requests','delete_messages',
    'pin_messages','manage_channels','manage_settings','manage_permissions',
    'edit_channel','boost_channel','manage_admins',
    'manage_roles','manage_invites','send_messages'
  ));

CREATE TABLE IF NOT EXISTS community_message_reactions (
  message_id uuid NOT NULL REFERENCES community_messages(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reaction text NOT NULL CHECK (reaction IN ('like','love','care','celebrate')),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id)
);
CREATE INDEX IF NOT EXISTS community_message_reactions_message_idx
  ON community_message_reactions (message_id, reaction);

CREATE TABLE IF NOT EXISTS community_mutes (
  community_id uuid NOT NULL REFERENCES social_communities(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope_key text NOT NULL CHECK (char_length(scope_key) BETWEEN 3 AND 64),
  muted boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (community_id, user_id, scope_key)
);

CREATE TABLE IF NOT EXISTS community_unread (
  community_id uuid NOT NULL REFERENCES social_communities(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope_key text NOT NULL CHECK (char_length(scope_key) BETWEEN 3 AND 64),
  unread_count integer NOT NULL DEFAULT 0 CHECK (unread_count >= 0),
  last_read_seq bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (community_id, user_id, scope_key)
);

CREATE TABLE IF NOT EXISTS community_bans (
  community_id uuid NOT NULL REFERENCES social_communities(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  banned_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  reason text CHECK (reason IS NULL OR char_length(reason) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (community_id, user_id)
);

CREATE TABLE IF NOT EXISTS community_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id uuid NOT NULL REFERENCES social_communities(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE CHECK (char_length(token) BETWEEN 12 AND 64),
  created_by uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  max_uses integer CHECK (max_uses IS NULL OR max_uses > 0),
  use_count integer NOT NULL DEFAULT 0 CHECK (use_count >= 0),
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS community_invites_community_idx
  ON community_invites (community_id, created_at DESC);

CREATE TABLE IF NOT EXISTS community_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id uuid NOT NULL REFERENCES social_communities(id) ON DELETE CASCADE,
  reporter_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('message','community','member')),
  message_id uuid REFERENCES community_messages(id) ON DELETE SET NULL,
  reported_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  reason text NOT NULL CHECK (reason IN ('spam','harassment','hate','misinformation','unsafe','other')),
  details text CHECK (details IS NULL OR char_length(details) <= 500),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  review_note text CHECK (review_note IS NULL OR char_length(review_note) <= 500),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  CHECK ((kind = 'message' AND message_id IS NOT NULL)
      OR (kind = 'member' AND reported_user_id IS NOT NULL AND message_id IS NULL)
      OR (kind = 'community' AND message_id IS NULL AND reported_user_id IS NULL)),
  CHECK (reporter_user_id <> reported_user_id)
);
CREATE INDEX IF NOT EXISTS community_reports_queue_idx
  ON community_reports (status, created_at ASC);
CREATE INDEX IF NOT EXISTS community_reports_community_idx
  ON community_reports (community_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS community_reports_open_message_idx
  ON community_reports (community_id, reporter_user_id, message_id)
  WHERE kind = 'message' AND status = 'open' AND message_id IS NOT NULL;

DROP TRIGGER IF EXISTS community_mutes_set_updated_at ON community_mutes;
CREATE TRIGGER community_mutes_set_updated_at BEFORE UPDATE ON community_mutes
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS community_reports_set_updated_at ON community_reports;
CREATE TRIGGER community_reports_set_updated_at BEFORE UPDATE ON community_reports
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMIT;

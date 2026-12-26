BEGIN;

-- Additive Telegram-style group and channel governance. Existing community rows
-- keep their current meaning; legacy moderators receive full group grants below.
ALTER TABLE social_communities
  ADD COLUMN IF NOT EXISTS join_requires_approval boolean,
  ADD COLUMN IF NOT EXISTS rules text;
UPDATE social_communities
  SET join_requires_approval = (visibility = 'private')
  WHERE join_requires_approval IS NULL;
ALTER TABLE social_communities ALTER COLUMN join_requires_approval SET NOT NULL;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'social_communities_rules_check') THEN
    ALTER TABLE social_communities ADD CONSTRAINT social_communities_rules_check
      CHECK (rules IS NULL OR char_length(rules) <= 2000);
  END IF;
END $$;

DO $$ BEGIN
  ALTER TABLE social_community_members DROP CONSTRAINT IF EXISTS social_community_members_member_role_check;
  ALTER TABLE social_community_members ADD CONSTRAINT social_community_members_member_role_check
    CHECK (member_role IN ('owner','admin','moderator','member'));
END $$;

CREATE TABLE IF NOT EXISTS community_channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id uuid NOT NULL REFERENCES social_communities(id) ON DELETE CASCADE,
  slug text NOT NULL CHECK (slug ~ '^[a-z0-9][a-z0-9-]{2,59}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 500),
  owner_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','private')),
  boost_count integer NOT NULL DEFAULT 0 CHECK (boost_count >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (community_id, slug),
  UNIQUE (id, community_id)
);
CREATE INDEX IF NOT EXISTS community_channels_community_idx
  ON community_channels (community_id, created_at DESC);

-- One grant table for groups (channel_id NULL) and channels (channel_id set).
-- scope_key avoids nullable columns in the uniqueness constraint.
CREATE TABLE IF NOT EXISTS community_permission_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id uuid NOT NULL REFERENCES social_communities(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope_type text NOT NULL CHECK (scope_type IN ('group','channel')),
  channel_id uuid,
  scope_key text GENERATED ALWAYS AS (coalesce(channel_id::text, 'group')) STORED,
  capability text NOT NULL CHECK (capability IN (
    'edit_info','add_members','remove_members','approve_requests','delete_messages',
    'pin_messages','manage_channels','manage_settings','manage_permissions',
    'edit_channel','boost_channel','manage_admins'
  )),
  granted_by_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (community_id, user_id, scope_type, scope_key, capability),
  CONSTRAINT community_permission_grants_scope_check
    CHECK ((scope_type = 'group' AND channel_id IS NULL)
        OR (scope_type = 'channel' AND channel_id IS NOT NULL)),
  CONSTRAINT community_permission_grants_channel_fk
    FOREIGN KEY (channel_id, community_id)
    REFERENCES community_channels (id, community_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS community_permission_grants_user_idx
  ON community_permission_grants (community_id, user_id, scope_type);

-- Ordered, resumable event log for community and channel membership/permission/message changes.
CREATE TABLE IF NOT EXISTS community_events (
  seq bigserial PRIMARY KEY,
  community_id uuid NOT NULL REFERENCES social_communities(id) ON DELETE CASCADE,
  channel_id uuid REFERENCES community_channels(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 1 AND 64),
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS community_events_stream_idx
  ON community_events (community_id, seq);

CREATE TABLE IF NOT EXISTS community_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigserial UNIQUE,
  community_id uuid NOT NULL REFERENCES social_communities(id) ON DELETE CASCADE,
  channel_id uuid,
  sender_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  media_urls jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(media_urls) = 'array' AND jsonb_array_length(media_urls) <= 5),
  pinned boolean NOT NULL DEFAULT false,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz,
  CONSTRAINT community_messages_channel_fk
    FOREIGN KEY (channel_id, community_id)
    REFERENCES community_channels (id, community_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS community_messages_timeline_idx
  ON community_messages (community_id, channel_id, seq DESC) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS community_channel_boosts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id uuid NOT NULL REFERENCES community_channels(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS community_channel_boosts_channel_idx
  ON community_channel_boosts (channel_id, created_at DESC);

-- Backfill legacy moderators so the explicit capability model matches prior behavior.
INSERT INTO community_permission_grants (community_id, user_id, scope_type, capability, granted_by_user_id)
SELECT cm.community_id, cm.user_id, 'group', cap, c.owner_user_id
FROM social_community_members cm
JOIN social_communities c ON c.id = cm.community_id
CROSS JOIN (VALUES
  ('edit_info'), ('add_members'), ('remove_members'), ('approve_requests'),
  ('delete_messages'), ('pin_messages'), ('manage_channels'), ('manage_settings'),
  ('manage_permissions')
) AS caps(cap)
WHERE cm.member_role IN ('moderator', 'owner') AND cm.status = 'active'
ON CONFLICT DO NOTHING;

UPDATE social_community_members SET member_role = 'admin'
  WHERE member_role = 'moderator' AND status = 'active';

DROP TRIGGER IF EXISTS community_channels_set_updated_at ON community_channels;
CREATE TRIGGER community_channels_set_updated_at BEFORE UPDATE ON community_channels
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMIT;

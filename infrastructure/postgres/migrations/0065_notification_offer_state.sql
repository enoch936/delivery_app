CREATE TABLE IF NOT EXISTS notification_offer_state (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  offer_id text NOT NULL CHECK (offer_id ~ '^(banner|promotion):[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  read_at timestamptz,
  dismissed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, offer_id)
);

CREATE INDEX IF NOT EXISTS notification_offer_state_user_unread_idx
  ON notification_offer_state (user_id, updated_at DESC)
  WHERE read_at IS NULL AND dismissed_at IS NULL;

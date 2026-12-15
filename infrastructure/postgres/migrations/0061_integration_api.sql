BEGIN;

CREATE TABLE IF NOT EXISTS integration_api_keys (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  key_prefix      text NOT NULL UNIQUE,
  secret_hash     text NOT NULL,
  scopes          text[] NOT NULL DEFAULT '{}'::text[],
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  last_used_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  revoked_at      timestamptz,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS integration_api_keys_status_idx ON integration_api_keys (status, created_at DESC);

CREATE TABLE IF NOT EXISTS integration_webhook_subscriptions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  target_url      text NOT NULL,
  event_types     text[] NOT NULL DEFAULT '{}'::text[],
  secret          text NOT NULL,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_by      uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  last_delivered_at timestamptz,
  last_error      text,
  metadata        jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS integration_webhook_subscriptions_status_idx ON integration_webhook_subscriptions (status, created_at DESC);

CREATE TABLE IF NOT EXISTS integration_webhook_deliveries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id uuid NOT NULL REFERENCES integration_webhook_subscriptions(id) ON DELETE CASCADE,
  event_type      text NOT NULL,
  payload         jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','failed')),
  attempt_count   int NOT NULL DEFAULT 0,
  last_attempt_at timestamptz,
  delivered_at    timestamptz,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS integration_webhook_deliveries_sub_idx ON integration_webhook_deliveries (subscription_id, created_at DESC);
CREATE INDEX IF NOT EXISTS integration_webhook_deliveries_status_idx ON integration_webhook_deliveries (status, created_at DESC);

CREATE TABLE IF NOT EXISTS integration_webhook_relay (
  outbox_event_id uuid PRIMARY KEY REFERENCES outbox_events(id) ON DELETE CASCADE,
  claim_id        uuid,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processed')),
  attempts        int NOT NULL DEFAULT 0,
  claimed_at      timestamptz,
  processed_at    timestamptz,
  last_error      text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS integration_webhook_relay_pending_idx ON integration_webhook_relay (status, claimed_at) WHERE status = 'pending';

COMMIT;

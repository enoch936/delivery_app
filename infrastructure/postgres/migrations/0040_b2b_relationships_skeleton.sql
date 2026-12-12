BEGIN;

-- B2B relationships (supplier <-> buyer) skeleton (additive).
CREATE TABLE IF NOT EXISTS business_relationships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_account_id uuid NOT NULL REFERENCES business_accounts(id) ON DELETE CASCADE,
  responder_account_id uuid NOT NULL REFERENCES business_accounts(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'declined', 'blocked')),
  initiated_by_user_id uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (requester_account_id <> responder_account_id),
  UNIQUE (requester_account_id, responder_account_id)
);
CREATE INDEX IF NOT EXISTS business_relationships_responder_idx ON business_relationships (responder_account_id, status);

DROP TRIGGER IF EXISTS business_relationships_set_updated_at ON business_relationships;
CREATE TRIGGER business_relationships_set_updated_at
  BEFORE UPDATE ON business_relationships FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMIT;

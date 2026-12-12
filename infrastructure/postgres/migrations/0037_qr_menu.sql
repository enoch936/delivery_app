BEGIN;

-- QR codes for digital menu / in-store ordering contexts (additive).
CREATE TABLE IF NOT EXISTS menu_qr_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  location_id uuid REFERENCES merchant_locations(id) ON DELETE SET NULL,
  code text NOT NULL UNIQUE,
  label text,
  is_active boolean NOT NULL DEFAULT true,
  context jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (code ~ '^[a-zA-Z0-9][a-zA-Z0-9_-]{5,127}$')
);

CREATE INDEX IF NOT EXISTS menu_qr_codes_merchant_idx ON menu_qr_codes (merchant_id, is_active);
CREATE INDEX IF NOT EXISTS menu_qr_codes_location_idx ON menu_qr_codes (location_id) WHERE location_id IS NOT NULL;

DROP TRIGGER IF EXISTS menu_qr_codes_set_updated_at ON menu_qr_codes;
CREATE TRIGGER menu_qr_codes_set_updated_at
  BEFORE UPDATE ON menu_qr_codes FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Optional short-lived menu sessions (scan -> context binding). Additive scaffold.
CREATE TABLE IF NOT EXISTS menu_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  menu_qr_code_id uuid NOT NULL REFERENCES menu_qr_codes(id) ON DELETE CASCADE,
  user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS menu_sessions_qr_idx ON menu_sessions (menu_qr_code_id, created_at DESC);
CREATE INDEX IF NOT EXISTS menu_sessions_expires_idx ON menu_sessions (expires_at);

COMMIT;

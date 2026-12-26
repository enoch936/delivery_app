BEGIN;

CREATE TABLE IF NOT EXISTS business_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'requested'
    CHECK (status IN ('requested','confirmed','cancelled','completed','no_show')),
  check_in_date date NOT NULL,
  check_out_date date,
  guest_count integer NOT NULL DEFAULT 1 CHECK (guest_count >= 1 AND guest_count <= 50),
  room_type text,
  special_requests text,
  total_price_minor bigint CHECK (total_price_minor IS NULL OR total_price_minor >= 0),
  currency char(3) NOT NULL DEFAULT 'ETB' CHECK (currency = upper(currency)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS business_bookings_user_idx ON business_bookings (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS business_bookings_merchant_idx ON business_bookings (merchant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS business_bookings_status_idx ON business_bookings (status, check_in_date);

DROP TRIGGER IF EXISTS business_bookings_set_updated_at ON business_bookings;
CREATE TRIGGER business_bookings_set_updated_at
  BEFORE UPDATE ON business_bookings FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMIT;

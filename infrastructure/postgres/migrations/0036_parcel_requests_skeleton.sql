BEGIN;

-- P2P / universal parcel requests (skeleton). Separate from merchant orders to avoid state/finance coupling.
-- This is additive scaffolding only; no API behavior changes required in this migration.

CREATE TABLE IF NOT EXISTS parcel_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN (
      'draft','quoted','requested','matching','assigned','picked_up','in_transit','delivered','cancelled','expired','failed'
    )),
  pickup_address_line text,
  pickup_latitude double precision,
  pickup_longitude double precision,
  dropoff_address_line text,
  dropoff_latitude double precision,
  dropoff_longitude double precision,
  package_description text,
  package_size text NOT NULL DEFAULT 'small'
    CHECK (package_size IN ('xs','small','medium','large','xl')),
  declared_value_minor bigint CHECK (declared_value_minor IS NULL OR declared_value_minor >= 0),
  currency char(3) NOT NULL DEFAULT 'ETB' CHECK (currency = upper(currency)),
  estimated_price_minor bigint CHECK (estimated_price_minor IS NULL OR estimated_price_minor >= 0),
  scheduled_pickup_at timestamptz,
  notes text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS parcel_requests_requester_idx ON parcel_requests (requester_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS parcel_requests_status_idx ON parcel_requests (status, created_at DESC);

DROP TRIGGER IF EXISTS parcel_requests_set_updated_at ON parcel_requests;
CREATE TRIGGER parcel_requests_set_updated_at
  BEFORE UPDATE ON parcel_requests FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMIT;

BEGIN;

-- Existing requests keep their manual, courier-pull behavior. New requests use
-- sequential platform dispatch unless a future operator explicitly opens them.
ALTER TABLE parcel_requests
  ADD COLUMN IF NOT EXISTS dispatch_mode text NOT NULL DEFAULT 'open'
    CHECK (dispatch_mode IN ('open', 'automatic')),
  ADD COLUMN IF NOT EXISTS dispatch_attempt_count integer NOT NULL DEFAULT 0
    CHECK (dispatch_attempt_count BETWEEN 0 AND 12),
  ADD COLUMN IF NOT EXISTS dispatch_next_attempt_at timestamptz,
  ADD COLUMN IF NOT EXISTS dispatch_exhausted_at timestamptz;

ALTER TABLE parcel_requests ALTER COLUMN dispatch_mode SET DEFAULT 'automatic';

CREATE TABLE IF NOT EXISTS parcel_dispatch_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parcel_request_id uuid NOT NULL REFERENCES parcel_requests(id) ON DELETE CASCADE,
  courier_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  attempt_no integer NOT NULL CHECK (attempt_no BETWEEN 1 AND 12),
  distance_to_pickup_meters integer NOT NULL CHECK (distance_to_pickup_meters >= 0),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'rejected', 'expired', 'cancelled')),
  expires_at timestamptz NOT NULL,
  responded_at timestamptz,
  rejection_reason text CHECK (rejection_reason IS NULL OR char_length(rejection_reason) <= 300),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (parcel_request_id, attempt_no)
);

CREATE UNIQUE INDEX IF NOT EXISTS parcel_dispatch_one_pending_offer_idx
  ON parcel_dispatch_offers (parcel_request_id)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS parcel_dispatch_courier_pending_idx
  ON parcel_dispatch_offers (courier_user_id, expires_at)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS parcel_requests_dispatch_queue_idx
  ON parcel_requests (dispatch_next_attempt_at, created_at)
  WHERE dispatch_mode = 'automatic' AND status IN ('requested', 'matching')
    AND dispatch_attempt_count <= 12;

COMMIT;

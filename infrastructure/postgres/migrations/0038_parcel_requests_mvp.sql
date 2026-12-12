BEGIN;

-- Parcel MVP extensions (additive).
ALTER TABLE parcel_requests
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancel_reason text,
  ADD COLUMN IF NOT EXISTS assigned_courier_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS updated_by uuid REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS parcel_requests_assigned_courier_idx
  ON parcel_requests (assigned_courier_user_id)
  WHERE assigned_courier_user_id IS NOT NULL;

COMMIT;

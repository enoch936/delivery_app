BEGIN;

-- Complete the P2P parcel request lifecycle without coupling it to merchant orders.
ALTER TABLE parcel_requests
  ADD COLUMN IF NOT EXISTS recipient_name text,
  ADD COLUMN IF NOT EXISTS recipient_phone_e164 text,
  ADD COLUMN IF NOT EXISTS assigned_at timestamptz,
  ADD COLUMN IF NOT EXISTS picked_up_at timestamptz,
  ADD COLUMN IF NOT EXISTS delivered_at timestamptz,
  ADD COLUMN IF NOT EXISTS delivery_code_hash text,
  ADD COLUMN IF NOT EXISTS delivery_attempt_count integer NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS parcel_requests_active_courier_lookup_idx
  ON parcel_requests (assigned_courier_user_id)
  WHERE assigned_courier_user_id IS NOT NULL AND status IN ('assigned','picked_up','in_transit');

CREATE TABLE IF NOT EXISTS parcel_status_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parcel_request_id uuid NOT NULL REFERENCES parcel_requests(id) ON DELETE CASCADE,
  from_status text,
  to_status text NOT NULL CHECK (to_status IN ('requested','matching','assigned','picked_up','in_transit','delivered','cancelled','expired','failed')),
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS parcel_status_events_timeline_idx
  ON parcel_status_events (parcel_request_id, created_at ASC);

CREATE INDEX IF NOT EXISTS parcel_requests_available_pickup_idx
  ON parcel_requests (status, scheduled_pickup_at, created_at)
  WHERE status IN ('requested','matching') AND pickup_latitude IS NOT NULL AND pickup_longitude IS NOT NULL;

COMMIT;

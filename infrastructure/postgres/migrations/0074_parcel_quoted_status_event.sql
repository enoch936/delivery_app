BEGIN;

-- Parcel creation records an initial 'quoted' timeline event before payment.
-- Migration 0042 allowed 'quoted' on parcel_requests.status but omitted it from
-- parcel_status_events.to_status, which turned every confirmed parcel request
-- into a 500 (check constraint 23514).
ALTER TABLE parcel_status_events DROP CONSTRAINT IF EXISTS parcel_status_events_to_status_check;
ALTER TABLE parcel_status_events
  ADD CONSTRAINT parcel_status_events_to_status_check
  CHECK (to_status IN (
    'draft','quoted','requested','matching','assigned',
    'picked_up','in_transit','delivered','cancelled','expired','failed'
  ));

COMMIT;

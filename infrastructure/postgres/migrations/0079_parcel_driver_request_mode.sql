BEGIN;

ALTER TABLE parcel_requests
  ADD COLUMN IF NOT EXISTS request_mode text NOT NULL DEFAULT 'send_package'
    CHECK (request_mode IN ('send_package', 'driver_request'));

ALTER TABLE courier_profiles
  ADD COLUMN IF NOT EXISTS driver_enabled boolean NOT NULL DEFAULT false;

COMMIT;

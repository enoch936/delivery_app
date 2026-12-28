-- 0082_courier_work_area.sql
-- Additive: courier-chosen work/home area for dispatch visibility and "I work from here".

ALTER TABLE courier_profiles
  ADD COLUMN IF NOT EXISTS work_address_line text,
  ADD COLUMN IF NOT EXISTS work_area_label text,
  ADD COLUMN IF NOT EXISTS work_latitude double precision,
  ADD COLUMN IF NOT EXISTS work_longitude double precision,
  ADD COLUMN IF NOT EXISTS work_radius_meters integer,
  ADD COLUMN IF NOT EXISTS work_location geography(Point, 4326),
  ADD COLUMN IF NOT EXISTS work_area_updated_at timestamptz;

ALTER TABLE courier_profiles
  DROP CONSTRAINT IF EXISTS courier_profiles_work_lat_range_chk;
ALTER TABLE courier_profiles
  ADD CONSTRAINT courier_profiles_work_lat_range_chk
  CHECK (work_latitude IS NULL OR (work_latitude >= -90 AND work_latitude <= 90)) NOT VALID;

ALTER TABLE courier_profiles
  DROP CONSTRAINT IF EXISTS courier_profiles_work_lng_range_chk;
ALTER TABLE courier_profiles
  ADD CONSTRAINT courier_profiles_work_lng_range_chk
  CHECK (work_longitude IS NULL OR (work_longitude >= -180 AND work_longitude <= 180)) NOT VALID;

ALTER TABLE courier_profiles
  DROP CONSTRAINT IF EXISTS courier_profiles_work_radius_chk;
ALTER TABLE courier_profiles
  ADD CONSTRAINT courier_profiles_work_radius_chk
  CHECK (work_radius_meters IS NULL OR (work_radius_meters >= 100 AND work_radius_meters <= 50000)) NOT VALID;

CREATE INDEX IF NOT EXISTS courier_profiles_work_location_gix
  ON courier_profiles USING gist (work_location);

UPDATE courier_profiles
SET work_location = ST_SetSRID(ST_MakePoint(work_longitude, work_latitude), 4326)::geography
WHERE work_location IS NULL AND work_latitude IS NOT NULL AND work_longitude IS NOT NULL;

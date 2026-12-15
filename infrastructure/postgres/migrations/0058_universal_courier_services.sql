BEGIN;

INSERT INTO service_categories (slug, display_name, description, sort_order, is_active)
VALUES
  ('restaurant', 'Restaurants', 'Food businesses and restaurants', 10, true),
  ('grocery', 'Groceries', 'Grocery and supermarket deliveries', 20, true),
  ('retail', 'Retail', 'Retail products and shopping deliveries', 30, true),
  ('pharmacy', 'Pharmacy', 'Pharmacy and regulated healthcare deliveries', 40, true),
  ('parcel', 'Parcel', 'Parcel and package delivery', 50, true),
  ('courier', 'Courier', 'General courier and dispatch services', 60, true),
  ('documents', 'Documents', 'Local document and postal delivery', 70, true),
  ('business-logistics', 'Business logistics', 'Business-to-business delivery services', 80, true),
  ('personal-items', 'Personal items', 'Peer-to-peer item delivery', 90, true),
  ('local-dispatch', 'Local dispatch', 'Local pickup, drop-off and dispatch', 100, true),
  ('other-delivery', 'Other delivery', 'Other approved courier services', 110, true)
ON CONFLICT (slug) DO NOTHING;

CREATE TABLE IF NOT EXISTS courier_delivery_types (
  slug text PRIMARY KEY REFERENCES service_categories(slug) ON UPDATE CASCADE ON DELETE RESTRICT,
  display_name text NOT NULL,
  description text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  CHECK (char_length(trim(display_name)) BETWEEN 2 AND 80),
  CHECK (char_length(trim(description)) BETWEEN 2 AND 300)
);

INSERT INTO courier_delivery_types (slug, display_name, description, sort_order, is_active)
VALUES
  ('restaurant', 'Restaurant & food', 'Prepared food pickup and delivery', 10, true),
  ('grocery', 'Grocery', 'Groceries and supermarket delivery', 20, true),
  ('retail', 'Retail', 'Retail products and shopping delivery', 30, true),
  ('pharmacy', 'Pharmacy', 'Eligible pharmacy delivery', 40, true),
  ('parcel', 'Parcel', 'On-demand and scheduled package delivery', 50, true),
  ('courier', 'General courier', 'General pickup and drop-off services', 60, true),
  ('documents', 'Documents', 'Local document and postal delivery', 70, true),
  ('business-logistics', 'Business logistics', 'Business-to-business pickup and delivery', 80, true),
  ('personal-items', 'Personal items', 'Peer-to-peer personal item delivery', 90, true),
  ('local-dispatch', 'Local dispatch', 'Local pickup and dispatch requests', 100, true),
  ('other-delivery', 'Other delivery', 'Other approved courier services', 110, true)
ON CONFLICT (slug) DO UPDATE SET display_name = EXCLUDED.display_name,
  description = EXCLUDED.description, sort_order = EXCLUDED.sort_order,
  is_active = EXCLUDED.is_active, updated_at = now();

ALTER TABLE parcel_requests
  ADD COLUMN IF NOT EXISTS delivery_type_slug text NOT NULL DEFAULT 'parcel'
    REFERENCES courier_delivery_types(slug) ON UPDATE CASCADE ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS parcel_requests_type_status_idx
  ON parcel_requests (delivery_type_slug, status, created_at DESC);

CREATE TABLE IF NOT EXISTS parcel_request_media (
  parcel_request_id uuid NOT NULL REFERENCES parcel_requests(id) ON DELETE CASCADE,
  upload_id uuid NOT NULL UNIQUE REFERENCES social_media_uploads(id) ON DELETE RESTRICT,
  sort_order smallint NOT NULL CHECK (sort_order BETWEEN 0 AND 2),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (parcel_request_id, sort_order)
);
CREATE INDEX IF NOT EXISTS parcel_request_media_request_idx
  ON parcel_request_media (parcel_request_id, sort_order);

DROP TRIGGER IF EXISTS courier_delivery_types_set_updated_at ON courier_delivery_types;
CREATE TRIGGER courier_delivery_types_set_updated_at
  BEFORE UPDATE ON courier_delivery_types FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMIT;

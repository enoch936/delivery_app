BEGIN;

CREATE TABLE IF NOT EXISTS merchant_profile_images (
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('logo', 'cover')),
  image_data bytea NOT NULL,
  content_type text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (merchant_id, kind),
  CHECK (octet_length(image_data) BETWEEN 1 AND 8388608)
);

COMMIT;

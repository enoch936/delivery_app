BEGIN;

-- ---------------------------------------------------------------------------
-- Server-optimized product photos.
--
-- Product images could only be referenced by URL, and the portal tried to send
-- picked files as data URLs (which the API rejects). Uploaded bytes are now
-- optimized by the API (WebP, max 1600px, metadata stripped) and stored next to
-- the product image row, with image_url pointing at the public image route.
-- ---------------------------------------------------------------------------
ALTER TABLE product_images
  ADD COLUMN IF NOT EXISTS image_data bytea,
  ADD COLUMN IF NOT EXISTS content_type text;

ALTER TABLE product_images DROP CONSTRAINT IF EXISTS product_images_content_type_check;
ALTER TABLE product_images
  ADD CONSTRAINT product_images_content_type_check
  CHECK (content_type IS NULL OR content_type IN ('image/jpeg', 'image/png', 'image/webp'));

ALTER TABLE product_images DROP CONSTRAINT IF EXISTS product_images_payload_check;
ALTER TABLE product_images
  ADD CONSTRAINT product_images_payload_check
  CHECK (image_data IS NULL OR (content_type IS NOT NULL AND octet_length(image_data) BETWEEN 1 AND 8388608));

CREATE INDEX IF NOT EXISTS product_images_stored_idx
  ON product_images (id) WHERE image_data IS NOT NULL;

COMMIT;

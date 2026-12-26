BEGIN;

-- Cloudinary delivers optimized images, videos and voice clips. Persist the
-- returned URL, resource type and public id, and allow audio uploads.
ALTER TABLE social_media_uploads DROP CONSTRAINT IF EXISTS social_media_uploads_content_type_check;
ALTER TABLE social_media_uploads
  ADD CONSTRAINT social_media_uploads_content_type_check
  CHECK (content_type IN (
    'image/jpeg','image/png','image/webp',
    'video/mp4','video/webm',
    'audio/mpeg','audio/mp4','audio/ogg','audio/wav','audio/webm'
  ));

ALTER TABLE social_media_uploads ADD COLUMN IF NOT EXISTS media_url text;
ALTER TABLE social_media_uploads ADD COLUMN IF NOT EXISTS media_type text
  CHECK (media_type IN ('image','video','raw'));
ALTER TABLE social_media_uploads ADD COLUMN IF NOT EXISTS cloudinary_public_id text;
ALTER TABLE social_media_uploads ADD COLUMN IF NOT EXISTS cloudinary_version text;
CREATE INDEX IF NOT EXISTS social_media_upload_cloudinary_public_id_idx
  ON social_media_uploads (cloudinary_public_id)
  WHERE cloudinary_public_id IS NOT NULL;

COMMIT;

BEGIN;

-- ---------------------------------------------------------------------------
-- Durable profile photo storage.
--
-- Profile photos were written to the application's local filesystem. Hosted
-- instances are ephemeral and can scale horizontally, so a photo uploaded to
-- one instance disappeared on the next deploy and was never visible to the
-- others. The validated, size-checked bytes now live alongside the user row,
-- keeping every role's profile photo available from every instance without a
-- separate storage service. avatar_storage_key is kept for previously stored
-- files and serves as a read fallback.
-- ---------------------------------------------------------------------------
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS avatar_data bytea,
  ADD COLUMN IF NOT EXISTS avatar_content_type text;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_avatar_content_type_check;
ALTER TABLE users
  ADD CONSTRAINT users_avatar_content_type_check
  CHECK (avatar_content_type IS NULL OR avatar_content_type IN ('image/jpeg', 'image/png', 'image/webp'));

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_avatar_payload_check;
ALTER TABLE users
  ADD CONSTRAINT users_avatar_payload_check
  CHECK (avatar_data IS NULL OR (avatar_content_type IS NOT NULL AND octet_length(avatar_data) BETWEEN 64 AND 2097152));

COMMIT;

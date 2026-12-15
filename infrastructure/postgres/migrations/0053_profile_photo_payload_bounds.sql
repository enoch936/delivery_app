BEGIN;

-- ---------------------------------------------------------------------------
-- Profile photos are now re-encoded to WebP by the API. A valid, highly
-- compressible 64x64 WebP can be smaller than the previous 64-byte floor, so
-- the constraint only guards against empty payloads. The 2 MB ceiling stays.
-- ---------------------------------------------------------------------------
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_avatar_payload_check;
ALTER TABLE users
  ADD CONSTRAINT users_avatar_payload_check
  CHECK (avatar_data IS NULL OR (avatar_content_type IS NOT NULL AND octet_length(avatar_data) BETWEEN 1 AND 2097152));

COMMIT;

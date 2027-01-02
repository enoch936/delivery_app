-- Durable chat-owned attachment storage for order conversations (/v1/conversations).
-- Kept separate from social_media_uploads so social post quotas, post-attachment visibility
-- joins, and 24-hour social upload cleanup never block or expire chat photos, files, and voice notes.

CREATE TABLE IF NOT EXISTS public.chat_media_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  file_name text NOT NULL,
  content_type text NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  checksum_sha256 text,
  status text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'ready', 'aborted')),
  provider text CHECK (provider IN ('s3', 'cloudinary', 'local')),
  object_key text,
  resource_type text,
  url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours')
);

CREATE TABLE IF NOT EXISTS public.chat_media_upload_chunks (
  upload_id uuid NOT NULL REFERENCES public.chat_media_uploads(id) ON DELETE CASCADE,
  chunk_index integer NOT NULL CHECK (chunk_index >= 0),
  data bytea NOT NULL,
  sha256 text NOT NULL,
  PRIMARY KEY (upload_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS chat_media_uploads_owner_idx ON public.chat_media_uploads (owner_user_id, status);
CREATE INDEX IF NOT EXISTS chat_media_uploads_expires_idx ON public.chat_media_uploads (expires_at) WHERE status = 'uploading';

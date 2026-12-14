BEGIN;
ALTER TABLE support_message_attachments ALTER COLUMN ticket_id DROP NOT NULL;
ALTER TABLE support_message_attachments ADD COLUMN IF NOT EXISTS checksum_sha256 text;
ALTER TABLE support_message_attachments ADD COLUMN IF NOT EXISTS storage_provider text NOT NULL DEFAULT 'local_private';
COMMIT;

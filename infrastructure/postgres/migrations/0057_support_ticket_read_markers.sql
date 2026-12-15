BEGIN;
ALTER TABLE support_tickets
  ADD COLUMN IF NOT EXISTS requester_last_read_at timestamptz,
  ADD COLUMN IF NOT EXISTS staff_last_read_at timestamptz,
  ADD COLUMN IF NOT EXISTS requester_last_read_message_id uuid,
  ADD COLUMN IF NOT EXISTS staff_last_read_message_id uuid;
COMMIT;

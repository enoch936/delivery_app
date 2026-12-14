BEGIN;

ALTER TABLE support_tickets
  ADD COLUMN IF NOT EXISTS ticket_number bigint GENERATED ALWAYS AS IDENTITY,
  ADD COLUMN IF NOT EXISTS subcategory text,
  ADD COLUMN IF NOT EXISTS requester_role text NOT NULL DEFAULT 'customer',
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'app',
  ADD COLUMN IF NOT EXISTS description text,
  ADD COLUMN IF NOT EXISTS resolution_note text,
  ADD COLUMN IF NOT EXISTS resolved_at timestamptz,
  ADD COLUMN IF NOT EXISTS closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS reopened_at timestamptz,
  ADD COLUMN IF NOT EXISTS reopen_count integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS rating smallint,
  ADD COLUMN IF NOT EXISTS rating_comment text,
  ADD COLUMN IF NOT EXISTS rated_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_message_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS last_message_by uuid REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS sla_due_at timestamptz,
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'support_tickets_requester_role_chk') THEN
    ALTER TABLE support_tickets ADD CONSTRAINT support_tickets_requester_role_chk
      CHECK (requester_role IN ('customer','merchant','courier','business','admin','system'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'support_tickets_source_chk') THEN
    ALTER TABLE support_tickets ADD CONSTRAINT support_tickets_source_chk
      CHECK (source IN ('app','web','admin','system'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'support_tickets_rating_chk') THEN
    ALTER TABLE support_tickets ADD CONSTRAINT support_tickets_rating_chk
      CHECK (rating IS NULL OR rating BETWEEN 1 AND 5);
  END IF;
END $$;

UPDATE support_tickets t
SET
  description = COALESCE(t.description, t.subject),
  last_message_at = COALESCE((SELECT max(m.created_at) FROM support_messages m WHERE m.ticket_id = t.id), t.updated_at, t.created_at),
  last_message_by = (SELECT m.sender_user_id FROM support_messages m WHERE m.ticket_id = t.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1),
  resolved_at = CASE WHEN t.status IN ('RESOLVED','CLOSED') THEN COALESCE(t.resolved_at, t.updated_at) ELSE t.resolved_at END,
  closed_at = CASE WHEN t.status = 'CLOSED' THEN COALESCE(t.closed_at, t.updated_at) ELSE t.closed_at END
WHERE TRUE;

CREATE UNIQUE INDEX IF NOT EXISTS support_tickets_ticket_number_idx ON support_tickets (ticket_number);
CREATE INDEX IF NOT EXISTS support_tickets_status_priority_updated_idx ON support_tickets (status, priority, updated_at DESC);
CREATE INDEX IF NOT EXISTS support_tickets_assigned_status_idx ON support_tickets (assigned_to, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS support_tickets_last_message_idx ON support_tickets (last_message_at DESC);

CREATE TABLE IF NOT EXISTS support_message_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id uuid REFERENCES support_messages(id) ON DELETE CASCADE,
  ticket_id uuid NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  uploaded_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  storage_key text NOT NULL CHECK (char_length(storage_key) BETWEEN 3 AND 500),
  file_name text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 255),
  content_type text NOT NULL CHECK (char_length(content_type) BETWEEN 3 AND 120),
  size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 10485760),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS support_message_attachments_message_idx ON support_message_attachments (message_id, created_at ASC);
CREATE INDEX IF NOT EXISTS support_message_attachments_ticket_idx ON support_message_attachments (ticket_id, created_at DESC);

CREATE TABLE IF NOT EXISTS support_ticket_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  actor_user_id uuid REFERENCES users(id) ON DELETE SET NULL,
  event_type text NOT NULL,
  from_status text,
  to_status text,
  note text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS support_ticket_events_ticket_idx ON support_ticket_events (ticket_id, created_at ASC);

COMMIT;

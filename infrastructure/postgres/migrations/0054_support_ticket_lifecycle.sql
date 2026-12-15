BEGIN;

ALTER TABLE support_tickets DROP CONSTRAINT IF EXISTS support_tickets_status_check;
ALTER TABLE support_tickets
  ADD CONSTRAINT support_tickets_status_check
  CHECK (status IN (
    'OPEN','ASSIGNED','IN_PROGRESS','WAITING_CUSTOMER','WAITING_MERCHANT','WAITING_COURIER','WAITING_THIRD_PARTY',
    'ESCALATED','RESOLVED','CLOSED','REOPENED','CANCELLED'
  ));

ALTER TABLE support_tickets
  ADD COLUMN IF NOT EXISTS status_reason text,
  ADD COLUMN IF NOT EXISTS status_changed_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS status_changed_by uuid REFERENCES users(id) ON DELETE SET NULL;

UPDATE support_tickets SET status_changed_at = COALESCE(updated_at, created_at, now()) WHERE status_changed_at IS NULL;

CREATE INDEX IF NOT EXISTS support_tickets_status_changed_idx ON support_tickets (status_changed_at DESC);

COMMIT;

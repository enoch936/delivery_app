BEGIN;

ALTER TABLE support_tickets DROP CONSTRAINT IF EXISTS support_tickets_priority_check;
-- Keep URGENT for backward compatibility; CRITICAL is canonical.
ALTER TABLE support_tickets
  ADD CONSTRAINT support_tickets_priority_check
  CHECK (priority IN ('LOW','NORMAL','HIGH','CRITICAL','URGENT'));

UPDATE support_tickets SET priority = 'CRITICAL' WHERE priority = 'URGENT';

ALTER TABLE support_tickets
  ADD COLUMN IF NOT EXISTS first_response_at timestamptz,
  ADD COLUMN IF NOT EXISTS first_response_due_at timestamptz,
  ADD COLUMN IF NOT EXISTS resolution_due_at timestamptz,
  ADD COLUMN IF NOT EXISTS sla_breached_at timestamptz,
  ADD COLUMN IF NOT EXISTS escalated_at timestamptz,
  ADD COLUMN IF NOT EXISTS sla_policy_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS support_tickets_first_response_due_idx ON support_tickets (first_response_due_at) WHERE first_response_at IS NULL;
CREATE INDEX IF NOT EXISTS support_tickets_resolution_due_idx ON support_tickets (resolution_due_at) WHERE resolved_at IS NULL AND status NOT IN ('CLOSED','CANCELLED');
CREATE INDEX IF NOT EXISTS support_tickets_sla_breached_idx ON support_tickets (sla_breached_at) WHERE sla_breached_at IS NOT NULL;

COMMIT;

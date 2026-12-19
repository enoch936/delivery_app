BEGIN;

ALTER TABLE merchants
  ADD COLUMN IF NOT EXISTS allows_cash_at_pickup boolean NOT NULL DEFAULT true;

COMMIT;

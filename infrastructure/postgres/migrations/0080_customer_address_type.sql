BEGIN;

ALTER TABLE customer_addresses
  ADD COLUMN IF NOT EXISTS address_type text NOT NULL DEFAULT 'other';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'customer_addresses_address_type_check'
  ) THEN
    ALTER TABLE customer_addresses
      ADD CONSTRAINT customer_addresses_address_type_check
      CHECK (address_type IN ('home', 'work', 'other', 'saved_place'));
  END IF;
END $$;

COMMIT;

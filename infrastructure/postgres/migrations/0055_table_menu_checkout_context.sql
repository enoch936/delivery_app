BEGIN;

-- Keep table-service provenance immutable with the quote and resulting order.
-- Pickup QR codes continue to use a NULL table reference.
ALTER TABLE checkout_quotes
  ADD COLUMN IF NOT EXISTS table_reference text;

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS table_reference text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'checkout_quotes_table_reference_chk') THEN
    ALTER TABLE checkout_quotes ADD CONSTRAINT checkout_quotes_table_reference_chk
      CHECK (table_reference IS NULL OR char_length(trim(table_reference)) BETWEEN 1 AND 48);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_table_reference_chk') THEN
    ALTER TABLE orders ADD CONSTRAINT orders_table_reference_chk
      CHECK (table_reference IS NULL OR char_length(trim(table_reference)) BETWEEN 1 AND 48);
  END IF;
END $$;

COMMIT;

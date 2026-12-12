BEGIN;

-- Preserve QR ordering provenance across the existing quote/order flow.
-- Existing app and storefront callers remain on the default channel.
ALTER TABLE checkout_quotes
  ADD COLUMN IF NOT EXISTS checkout_channel text NOT NULL DEFAULT 'app',
  ADD COLUMN IF NOT EXISTS menu_qr_code_id uuid REFERENCES menu_qr_codes(id) ON DELETE SET NULL;

ALTER TABLE orders
  ADD COLUMN IF NOT EXISTS checkout_channel text NOT NULL DEFAULT 'app',
  ADD COLUMN IF NOT EXISTS menu_qr_code_id uuid REFERENCES menu_qr_codes(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'checkout_quotes_checkout_channel_chk') THEN
    ALTER TABLE checkout_quotes ADD CONSTRAINT checkout_quotes_checkout_channel_chk
      CHECK (checkout_channel IN ('app', 'web_storefront', 'qr_table', 'qr_pickup'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'orders_checkout_channel_chk') THEN
    ALTER TABLE orders ADD CONSTRAINT orders_checkout_channel_chk
      CHECK (checkout_channel IN ('app', 'web_storefront', 'qr_table', 'qr_pickup'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS orders_menu_qr_code_idx
  ON orders (menu_qr_code_id, created_at DESC)
  WHERE menu_qr_code_id IS NOT NULL;

COMMIT;

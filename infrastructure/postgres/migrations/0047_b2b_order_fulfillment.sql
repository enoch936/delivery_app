BEGIN;

-- Keep purchase orders as the commercial agreement while linking their
-- checkout, payment, stock reservation, and courier work to normal orders.
ALTER TABLE business_purchase_orders
  ADD COLUMN IF NOT EXISTS delivery_location_id uuid REFERENCES business_locations(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS checkout_quote_id uuid REFERENCES checkout_quotes(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS delivery_order_id uuid REFERENCES orders(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS delivery_assignment_id uuid REFERENCES delivery_assignments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS quoted_delivery_fee_minor bigint NOT NULL DEFAULT 0 CHECK (quoted_delivery_fee_minor >= 0);

ALTER TABLE business_purchase_orders DROP CONSTRAINT IF EXISTS business_purchase_orders_status_check;
ALTER TABLE business_purchase_orders ADD CONSTRAINT business_purchase_orders_status_check
  CHECK (status IN ('submitted','quoted','accepted','declined','cancelled','dispatching','shipping','fulfilled'));

ALTER TABLE checkout_quotes
  ADD COLUMN IF NOT EXISTS business_account_id uuid REFERENCES business_accounts(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS business_location_id uuid REFERENCES business_locations(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS business_purchase_order_id uuid REFERENCES business_purchase_orders(id) ON DELETE RESTRICT;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'checkout_quotes_business_context_check') THEN
    ALTER TABLE checkout_quotes ADD CONSTRAINT checkout_quotes_business_context_check
      CHECK (
        (business_account_id IS NULL AND business_location_id IS NULL AND business_purchase_order_id IS NULL)
        OR (business_account_id IS NOT NULL AND business_location_id IS NOT NULL AND business_purchase_order_id IS NOT NULL)
      );
  END IF;
END $$;

-- A B2B checkout delivers to a business location rather than a customer
-- address; retain the existing customer-address requirement for all other
-- delivery quotes.
ALTER TABLE checkout_quotes DROP CONSTRAINT IF EXISTS checkout_quotes_fulfillment_address_check;
ALTER TABLE checkout_quotes ADD CONSTRAINT checkout_quotes_fulfillment_address_check
  CHECK (fulfillment_type <> 'delivery' OR delivery_address_id IS NOT NULL OR business_location_id IS NOT NULL);

CREATE UNIQUE INDEX IF NOT EXISTS checkout_quotes_business_po_idx
  ON checkout_quotes (business_purchase_order_id) WHERE business_purchase_order_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS business_purchase_orders_checkout_quote_idx
  ON business_purchase_orders (checkout_quote_id) WHERE checkout_quote_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS business_purchase_orders_delivery_order_idx
  ON business_purchase_orders (delivery_order_id) WHERE delivery_order_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS business_purchase_orders_delivery_assignment_idx
  ON business_purchase_orders (delivery_assignment_id) WHERE delivery_assignment_id IS NOT NULL;

-- Reuse the established business order reporting and spend-limit path.
ALTER TABLE business_orders
  ADD COLUMN IF NOT EXISTS purchase_order_id uuid REFERENCES business_purchase_orders(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX IF NOT EXISTS business_orders_purchase_order_idx
  ON business_orders (purchase_order_id) WHERE purchase_order_id IS NOT NULL;

COMMIT;

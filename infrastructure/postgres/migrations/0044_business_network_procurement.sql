BEGIN;

ALTER TABLE business_accounts
  ADD COLUMN IF NOT EXISTS business_kind text NOT NULL DEFAULT 'other',
  ADD COLUMN IF NOT EXISTS public_description text,
  ADD COLUMN IF NOT EXISTS website_url text,
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS is_discoverable boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_accounts_business_kind_chk') THEN
    ALTER TABLE business_accounts ADD CONSTRAINT business_accounts_business_kind_chk
      CHECK (business_kind IN ('restaurant','grocery','retail','pharmacy','electronics','fashion','industrial','agriculture','wholesale','services','logistics','individual_seller','other'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_accounts_public_description_chk') THEN
    ALTER TABLE business_accounts ADD CONSTRAINT business_accounts_public_description_chk
      CHECK (public_description IS NULL OR char_length(public_description) <= 2000);
  END IF;
END $$;

ALTER TABLE business_relationships
  ADD COLUMN IF NOT EXISTS relationship_type text NOT NULL DEFAULT 'partner';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'business_relationships_type_chk') THEN
    ALTER TABLE business_relationships ADD CONSTRAINT business_relationships_type_chk
      CHECK (relationship_type IN ('supplier','buyer','partner','distributor','producer','service_provider'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS business_account_merchants (
  business_account_id uuid NOT NULL REFERENCES business_accounts(id) ON DELETE CASCADE,
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  trade_role text NOT NULL CHECK (trade_role IN ('supplier','buyer','both')),
  is_public boolean NOT NULL DEFAULT true,
  linked_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (business_account_id, merchant_id),
  UNIQUE (merchant_id)
);
CREATE INDEX IF NOT EXISTS business_account_merchants_directory_idx
  ON business_account_merchants (trade_role, is_public, business_account_id);

CREATE TABLE IF NOT EXISTS business_opportunities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_account_id uuid NOT NULL REFERENCES business_accounts(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES users(id),
  opportunity_type text NOT NULL CHECK (opportunity_type IN ('supply_request','supply_offer','partnership','distribution','service')),
  title text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 160),
  description text NOT NULL CHECK (char_length(description) BETWEEN 1 AND 4000),
  tags text[] NOT NULL DEFAULT '{}',
  location_label text,
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','connections')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','archived')),
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS business_opportunities_discovery_idx
  ON business_opportunities (opportunity_type, created_at DESC)
  WHERE status = 'open' AND visibility = 'public';
CREATE INDEX IF NOT EXISTS business_opportunities_account_idx
  ON business_opportunities (business_account_id, status, created_at DESC);

DROP TRIGGER IF EXISTS business_opportunities_set_updated_at ON business_opportunities;
CREATE TRIGGER business_opportunities_set_updated_at
  BEFORE UPDATE ON business_opportunities FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS business_relationship_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  relationship_id uuid NOT NULL REFERENCES business_relationships(id) ON DELETE CASCADE,
  sender_account_id uuid NOT NULL REFERENCES business_accounts(id) ON DELETE CASCADE,
  sender_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 4000),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS business_relationship_messages_timeline_idx
  ON business_relationship_messages (relationship_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS business_purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_account_id uuid NOT NULL REFERENCES business_accounts(id) ON DELETE RESTRICT,
  supplier_account_id uuid NOT NULL REFERENCES business_accounts(id) ON DELETE RESTRICT,
  supplier_merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE RESTRICT,
  relationship_id uuid NOT NULL REFERENCES business_relationships(id) ON DELETE RESTRICT,
  created_by uuid NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','quoted','accepted','declined','cancelled','fulfilled')),
  currency char(3) NOT NULL CHECK (currency = upper(currency)),
  requested_total_minor bigint NOT NULL CHECK (requested_total_minor >= 0),
  buyer_note text CHECK (buyer_note IS NULL OR char_length(buyer_note) <= 2000),
  supplier_note text CHECK (supplier_note IS NULL OR char_length(supplier_note) <= 2000),
  quoted_total_minor bigint CHECK (quoted_total_minor IS NULL OR quoted_total_minor >= 0),
  quote_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (buyer_account_id <> supplier_account_id)
);
CREATE INDEX IF NOT EXISTS business_purchase_orders_buyer_idx
  ON business_purchase_orders (buyer_account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS business_purchase_orders_supplier_idx
  ON business_purchase_orders (supplier_account_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS business_purchase_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id uuid NOT NULL REFERENCES business_purchase_orders(id) ON DELETE CASCADE,
  product_id uuid REFERENCES products(id) ON DELETE SET NULL,
  product_name_snapshot text NOT NULL,
  sku_snapshot text,
  requested_quantity integer NOT NULL CHECK (requested_quantity BETWEEN 1 AND 100000),
  request_unit_price_minor bigint NOT NULL CHECK (request_unit_price_minor >= 0),
  quoted_unit_price_minor bigint CHECK (quoted_unit_price_minor IS NULL OR quoted_unit_price_minor >= 0),
  currency char(3) NOT NULL CHECK (currency = upper(currency)),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (purchase_order_id, product_id)
);
CREATE INDEX IF NOT EXISTS business_purchase_order_items_order_idx
  ON business_purchase_order_items (purchase_order_id);

DROP TRIGGER IF EXISTS business_purchase_orders_set_updated_at ON business_purchase_orders;
CREATE TRIGGER business_purchase_orders_set_updated_at
  BEFORE UPDATE ON business_purchase_orders FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMIT;

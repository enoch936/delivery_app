BEGIN;

-- 1) Unify business kind source: keep merchants/business_accounts values aligned with shared domain.
ALTER TABLE business_accounts DROP CONSTRAINT IF EXISTS business_accounts_business_kind_chk;
ALTER TABLE business_accounts
  ADD CONSTRAINT business_accounts_business_kind_chk
  CHECK (business_kind IN ('restaurant','grocery','retail','pharmacy','electronics','fashion','industrial','agriculture','wholesale','services','logistics','individual_seller','other'));

-- 2) Merchant/business application workflow (governance).
CREATE TABLE IF NOT EXISTS business_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  applicant_user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  application_type text NOT NULL CHECK (application_type IN ('merchant','business_account')),
  merchant_id uuid REFERENCES merchants(id) ON DELETE CASCADE,
  business_account_id uuid REFERENCES business_accounts(id) ON DELETE CASCADE,
  requested_business_kind text NOT NULL CHECK (requested_business_kind IN ('restaurant','grocery','retail','pharmacy','electronics','fashion','industrial','agriculture','wholesale','services','logistics','individual_seller','other')),
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('draft','submitted','under_review','approved','rejected','cancelled')),
  submitted_data jsonb NOT NULL DEFAULT '{}'::jsonb,
  review_notes text,
  rejection_reason text,
  reviewed_by uuid REFERENCES users(id),
  submitted_at timestamptz,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((merchant_id IS NOT NULL)::int + (business_account_id IS NOT NULL)::int = 1),
  CHECK (application_type <> 'merchant' OR merchant_id IS NOT NULL),
  CHECK (application_type <> 'business_account' OR business_account_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS business_applications_status_idx ON business_applications (status, created_at DESC);
CREATE INDEX IF NOT EXISTS business_applications_merchant_idx ON business_applications (merchant_id, created_at DESC) WHERE merchant_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS business_applications_business_account_idx ON business_applications (business_account_id, created_at DESC) WHERE business_account_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS business_applications_open_merchant_idx
  ON business_applications (merchant_id) WHERE merchant_id IS NOT NULL AND status IN ('submitted','under_review');
CREATE UNIQUE INDEX IF NOT EXISTS business_applications_open_business_account_idx
  ON business_applications (business_account_id) WHERE business_account_id IS NOT NULL AND status IN ('submitted','under_review');
DROP TRIGGER IF EXISTS business_applications_set_updated_at ON business_applications;
CREATE TRIGGER business_applications_set_updated_at BEFORE UPDATE ON business_applications FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Backfill application records from existing statuses.
INSERT INTO business_applications (applicant_user_id, application_type, merchant_id, requested_business_kind, status, submitted_data, review_notes, rejection_reason, submitted_at, reviewed_at)
SELECT COALESCE(mm.user_id, u.id), 'merchant', m.id, m.business_kind,
  CASE m.status WHEN 'active' THEN 'approved' WHEN 'pending' THEN 'submitted' WHEN 'suspended' THEN 'under_review' WHEN 'closed' THEN 'rejected' ELSE 'submitted' END,
  jsonb_build_object('displayName', m.display_name, 'slug', m.slug, 'status', m.status),
  m.verification_note, m.rejection_reason, m.created_at,
  CASE WHEN m.status IN ('active','closed') THEN m.updated_at ELSE NULL END
FROM merchants m
LEFT JOIN LATERAL (SELECT user_id FROM merchant_members WHERE merchant_id = m.id ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'manager' THEN 1 ELSE 2 END, created_at LIMIT 1) mm ON true
LEFT JOIN LATERAL (SELECT id FROM users ORDER BY created_at LIMIT 1) u ON true
WHERE NOT EXISTS (SELECT 1 FROM business_applications ba WHERE ba.merchant_id = m.id);

INSERT INTO business_applications (applicant_user_id, application_type, business_account_id, requested_business_kind, status, submitted_data, review_notes, rejection_reason, submitted_at, reviewed_at)
SELECT ba.created_by, 'business_account', ba.id, ba.business_kind,
  CASE ba.status WHEN 'active' THEN 'approved' WHEN 'pending' THEN 'submitted' WHEN 'closed' THEN 'rejected' ELSE 'submitted' END,
  jsonb_build_object('displayName', ba.display_name, 'status', ba.status),
  ba.verification_notes, ba.rejection_reason, ba.created_at,
  CASE WHEN ba.status IN ('active','closed') THEN COALESCE(ba.approved_at, ba.updated_at) ELSE NULL END
FROM business_accounts ba
WHERE NOT EXISTS (SELECT 1 FROM business_applications x WHERE x.business_account_id = ba.id);

-- 3) Global catalog taxonomy (cross-business) while keeping merchant categories.
CREATE TABLE IF NOT EXISTS catalog_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parent_id uuid REFERENCES catalog_categories(id) ON DELETE SET NULL,
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  display_name text NOT NULL,
  description text,
  icon text,
  image_url text,
  business_kinds text[] NOT NULL DEFAULT '{}',
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS catalog_categories_parent_idx ON catalog_categories (parent_id, sort_order);
CREATE INDEX IF NOT EXISTS catalog_categories_active_idx ON catalog_categories (is_active, sort_order);
DROP TRIGGER IF EXISTS catalog_categories_set_updated_at ON catalog_categories;
CREATE TRIGGER catalog_categories_set_updated_at BEFORE UPDATE ON catalog_categories FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE product_categories
  ADD COLUMN IF NOT EXISTS catalog_category_id uuid REFERENCES catalog_categories(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS product_categories_catalog_category_idx ON product_categories (catalog_category_id);

-- Seed global catalog from existing service categories (cross-business entry points).
INSERT INTO catalog_categories (slug, display_name, description, sort_order, is_active)
SELECT sc.slug, sc.display_name, sc.description, sc.sort_order, sc.is_active
FROM service_categories sc
ON CONFLICT (slug) DO UPDATE SET display_name = EXCLUDED.display_name, description = EXCLUDED.description, sort_order = EXCLUDED.sort_order, is_active = EXCLUDED.is_active;

-- 4) Option configuration as explicit variant matrix (sellable SKUs), additive.
CREATE TABLE IF NOT EXISTS product_variants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  sku text,
  display_name text NOT NULL,
  option_signature text NOT NULL DEFAULT '',
  price_minor bigint NOT NULL CHECK (price_minor >= 0),
  currency char(3) NOT NULL CHECK (currency = upper(currency)),
  quantity_available integer NOT NULL DEFAULT 0 CHECK (quantity_available >= 0),
  is_available boolean NOT NULL DEFAULT true,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (product_id, option_signature),
  UNIQUE (product_id, sku)
);
CREATE INDEX IF NOT EXISTS product_variants_product_idx ON product_variants (product_id, is_available);
DROP TRIGGER IF EXISTS product_variants_set_updated_at ON product_variants;
CREATE TRIGGER product_variants_set_updated_at BEFORE UPDATE ON product_variants FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE IF NOT EXISTS product_variant_options (
  variant_id uuid NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  option_id uuid NOT NULL REFERENCES product_options(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES product_option_groups(id) ON DELETE CASCADE,
  PRIMARY KEY (variant_id, option_id),
  UNIQUE (variant_id, group_id)
);

-- Backfill a default variant for products that have no option groups.
INSERT INTO product_variants (product_id, sku, display_name, option_signature, price_minor, currency, quantity_available, is_available, is_default)
SELECT p.id, p.sku, p.display_name, '', p.base_price_minor, p.currency, COALESCE(i.quantity_available, 0), p.is_available, true
FROM products p
LEFT JOIN inventory i ON i.product_id = p.id
WHERE NOT EXISTS (SELECT 1 FROM product_option_groups g WHERE g.product_id = p.id)
ON CONFLICT (product_id, option_signature) DO NOTHING;

COMMIT;

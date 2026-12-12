BEGIN;

-- Universal business taxonomy + storefront extensibility (additive, non-breaking).
-- business_kind aligns with the "supreme" ecosystem pillars; keep values stable once adopted.

ALTER TABLE merchants
  ADD COLUMN IF NOT EXISTS business_kind text NOT NULL DEFAULT 'restaurant'
    CHECK (business_kind IN (
      'restaurant','grocery','retail','pharmacy','electronics','fashion',
      'industrial','agriculture','wholesale','services','logistics','individual_seller','other'
    )),
  ADD COLUMN IF NOT EXISTS storefront_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS storefront_slug text,
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS compliance_flags jsonb NOT NULL DEFAULT '{}'::jsonb;

-- Optional stable public slug for storefront URLs (distinct from internal slug if desired later).
CREATE UNIQUE INDEX IF NOT EXISTS merchants_storefront_slug_uq
  ON merchants (storefront_slug)
  WHERE storefront_slug IS NOT NULL;

-- Helpful filtering for discovery.
CREATE INDEX IF NOT EXISTS merchants_business_kind_idx ON merchants (business_kind);
CREATE INDEX IF NOT EXISTS merchants_storefront_enabled_idx ON merchants (storefront_enabled) WHERE storefront_enabled = true;

-- Keep storefront_slug format consistent when set.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'merchants_storefront_slug_format_chk'
  ) THEN
    ALTER TABLE merchants
      ADD CONSTRAINT merchants_storefront_slug_format_chk
      CHECK (storefront_slug IS NULL OR storefront_slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$');
  END IF;
END $$;

COMMIT;

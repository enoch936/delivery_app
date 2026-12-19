BEGIN;

ALTER TABLE product_option_groups
  ADD COLUMN IF NOT EXISTS description text;

CREATE TABLE IF NOT EXISTS merchant_option_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  merchant_id uuid NOT NULL REFERENCES merchants(id) ON DELETE CASCADE,
  display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 120),
  description text CHECK (description IS NULL OR char_length(description) <= 500),
  groups jsonb NOT NULL CHECK (jsonb_typeof(groups) = 'array' AND jsonb_array_length(groups) BETWEEN 1 AND 20),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (merchant_id, display_name)
);

CREATE INDEX IF NOT EXISTS merchant_option_templates_merchant_idx
  ON merchant_option_templates (merchant_id, display_name);

COMMIT;

BEGIN;

ALTER TABLE product_options
  ADD COLUMN IF NOT EXISTS description text CHECK (description IS NULL OR char_length(description) <= 500),
  ADD COLUMN IF NOT EXISTS is_paid_extra boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS template_option_index integer;

UPDATE product_options SET is_paid_extra = true WHERE price_delta_minor > 0 AND is_paid_extra = false;

ALTER TABLE product_option_groups
  ADD COLUMN IF NOT EXISTS template_id uuid REFERENCES merchant_option_templates(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS template_group_index integer;

CREATE INDEX IF NOT EXISTS product_option_groups_template_idx
  ON product_option_groups (template_id, template_group_index)
  WHERE template_id IS NOT NULL;

COMMIT;

BEGIN;

-- ---------------------------------------------------------------------------
-- Two-way reviews and ratings.
--
-- The original `reviews` table only let a customer rate a merchant and the
-- courier for an order (one row per order). This migration introduces a
-- normalized `party_reviews` table where any participant in an order
-- (customer, merchant, courier) can review any other participant. Legacy
-- rows are backfilled so historical ratings keep counting.
-- ---------------------------------------------------------------------------

-- Public profile photo (stored as a URL; uploads reuse the existing document
-- pipeline and only the resulting URL is persisted here).
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url text;
ALTER TABLE courier_profiles ADD COLUMN IF NOT EXISTS avatar_url text;

-- Aggregated ratings for people (customers and couriers). Merchants already
-- have rating_average/rating_count columns.
ALTER TABLE users ADD COLUMN IF NOT EXISTS rating_average numeric(3,2) NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS rating_count integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS party_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  author_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author_role text NOT NULL CHECK (author_role IN ('customer', 'merchant', 'courier')),
  subject_type text NOT NULL CHECK (subject_type IN ('customer', 'merchant', 'courier')),
  subject_user_id uuid REFERENCES users(id) ON DELETE CASCADE,
  subject_merchant_id uuid REFERENCES merchants(id) ON DELETE CASCADE,
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment text CHECK (comment IS NULL OR char_length(comment) <= 2000),
  is_hidden boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (subject_type = 'merchant' AND subject_merchant_id IS NOT NULL AND subject_user_id IS NULL)
    OR
    (subject_type IN ('customer', 'courier') AND subject_user_id IS NOT NULL)
  ),
  -- A review can never be authored by the same party it describes.
  CHECK (author_role <> subject_type)
);

-- One review per reviewer role per target per order. Using the role (instead
-- of the individual staff user id) means a merchant with several staff
-- members leaves at most one merchant review per order.
CREATE UNIQUE INDEX IF NOT EXISTS party_reviews_role_merchant_idx
  ON party_reviews (order_id, author_role, subject_type, subject_merchant_id)
  WHERE subject_type = 'merchant';
CREATE UNIQUE INDEX IF NOT EXISTS party_reviews_role_user_idx
  ON party_reviews (order_id, author_role, subject_type, subject_user_id)
  WHERE subject_type IN ('customer', 'courier');

CREATE INDEX IF NOT EXISTS party_reviews_merchant_idx
  ON party_reviews (subject_merchant_id, created_at DESC)
  WHERE subject_type = 'merchant';
CREATE INDEX IF NOT EXISTS party_reviews_user_idx
  ON party_reviews (subject_user_id, created_at DESC)
  WHERE subject_type IN ('customer', 'courier');
CREATE INDEX IF NOT EXISTS party_reviews_order_idx
  ON party_reviews (order_id, created_at DESC);

-- Backfill legacy customer reviews into the new table.
INSERT INTO party_reviews (
  order_id, author_user_id, author_role, subject_type, subject_merchant_id,
  rating, comment, created_at
)
SELECT order_id, user_id, 'customer', 'merchant', merchant_id,
       merchant_rating, comment, created_at
FROM reviews
ON CONFLICT DO NOTHING;

INSERT INTO party_reviews (
  order_id, author_user_id, author_role, subject_type, subject_user_id,
  rating, comment, created_at
)
SELECT order_id, user_id, 'customer', 'courier', courier_user_id,
       courier_rating, comment, created_at
FROM reviews
WHERE courier_user_id IS NOT NULL AND courier_rating IS NOT NULL
ON CONFLICT DO NOTHING;

-- Refresh aggregates from the canonical table.
UPDATE merchants m
SET rating_average = COALESCE((
      SELECT round(avg(pr.rating)::numeric, 2)
      FROM party_reviews pr
      WHERE pr.subject_type = 'merchant' AND pr.subject_merchant_id = m.id AND pr.is_hidden = false
    ), 0),
    rating_count = (
      SELECT count(*)::int
      FROM party_reviews pr
      WHERE pr.subject_type = 'merchant' AND pr.subject_merchant_id = m.id AND pr.is_hidden = false
    );

UPDATE courier_profiles cp
SET rating_average = COALESCE((
      SELECT round(avg(pr.rating)::numeric, 2)
      FROM party_reviews pr
      WHERE pr.subject_type = 'courier' AND pr.subject_user_id = cp.user_id AND pr.is_hidden = false
    ), 0);

UPDATE users u
SET rating_average = COALESCE((
      SELECT round(avg(pr.rating)::numeric, 2)
      FROM party_reviews pr
      WHERE pr.subject_type = 'customer' AND pr.subject_user_id = u.id AND pr.is_hidden = false
    ), 0),
    rating_count = (
      SELECT count(*)::int
      FROM party_reviews pr
      WHERE pr.subject_type = 'customer' AND pr.subject_user_id = u.id AND pr.is_hidden = false
    );

COMMIT;

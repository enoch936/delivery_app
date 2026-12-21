-- B4: instant dispatch offer delivery tracking, expiry sweep index, and geography GiST index.
ALTER TABLE dispatch_offers
  ADD COLUMN IF NOT EXISTS sent_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS seen_at timestamptz,
  ADD COLUMN IF NOT EXISTS offer_latency_ms integer CHECK (offer_latency_ms IS NULL OR offer_latency_ms >= 0);

CREATE INDEX IF NOT EXISTS dispatch_offers_pending_expires_idx
  ON dispatch_offers (expires_at ASC)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS dispatch_offers_order_courier_recent_idx
  ON dispatch_offers (order_id, courier_user_id, created_at DESC);

-- Matches ST_DWithin(ca.last_location::geography, ...) used by dispatch candidate queries.
CREATE INDEX IF NOT EXISTS courier_availability_online_geog_idx
  ON courier_availability USING gist ((last_location::geography))
  WHERE is_online = true AND accepting_offers = true AND active_order_id IS NULL AND last_location IS NOT NULL;

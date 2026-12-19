BEGIN;

ALTER TABLE notification_preferences
  ADD COLUMN IF NOT EXISTS offer_push_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS offer_push_daily_cap integer NOT NULL DEFAULT 2
    CHECK (offer_push_daily_cap BETWEEN 0 AND 5),
  ADD COLUMN IF NOT EXISTS offer_push_last_sent_at timestamptz;

ALTER TABLE notification_offer_state
  ADD COLUMN IF NOT EXISTS push_sent_at timestamptz;

COMMIT;

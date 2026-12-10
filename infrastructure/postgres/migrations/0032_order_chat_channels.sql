BEGIN;

-- ---------------------------------------------------------------------------
-- Separate customer chat threads per order: one with the merchant, one with
-- the courier. Conversations gain a channel so each thread has its own
-- membership and message history.
-- ---------------------------------------------------------------------------
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS channel text;

ALTER TABLE conversations DROP CONSTRAINT IF EXISTS conversations_order_id_key;

-- Existing order conversations were shared with every party; keep their
-- history on the merchant thread by default.
UPDATE conversations
SET channel = 'merchant'
WHERE order_id IS NOT NULL AND channel IS NULL;

ALTER TABLE conversations DROP CONSTRAINT IF EXISTS conversations_order_channel_check;
ALTER TABLE conversations
  ADD CONSTRAINT conversations_order_channel_check
  CHECK (order_id IS NULL OR channel IN ('merchant', 'courier'));

CREATE UNIQUE INDEX IF NOT EXISTS conversations_order_channel_idx
  ON conversations (order_id, channel)
  WHERE order_id IS NOT NULL;

COMMIT;

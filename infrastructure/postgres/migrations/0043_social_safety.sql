BEGIN;

-- Social block/report controls are additive and preserve the existing profile/feed contracts.
CREATE TABLE IF NOT EXISTS social_blocks (
  blocker_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker_user_id, blocked_user_id),
  CHECK (blocker_user_id <> blocked_user_id)
);
CREATE INDEX IF NOT EXISTS social_blocks_blocked_idx ON social_blocks (blocked_user_id, blocker_user_id);

CREATE TABLE IF NOT EXISTS social_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id uuid NOT NULL REFERENCES social_posts(id) ON DELETE CASCADE,
  reported_user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason text NOT NULL CHECK (reason IN ('spam','harassment','hate','misinformation','unsafe','other')),
  details text,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','dismissed')),
  reviewed_by uuid REFERENCES users(id) ON DELETE SET NULL,
  review_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  UNIQUE (reporter_user_id, post_id),
  CHECK (reporter_user_id <> reported_user_id),
  CHECK (details IS NULL OR char_length(details) <= 500),
  CHECK (review_note IS NULL OR char_length(review_note) <= 500)
);
CREATE INDEX IF NOT EXISTS social_reports_queue_idx ON social_reports (status, created_at ASC);
CREATE INDEX IF NOT EXISTS social_reports_post_idx ON social_reports (post_id, created_at DESC);

COMMIT;

BEGIN;

-- ---------------------------------------------------------------------------
-- Customer profile self-service: verified phone changes and activity history.
--
-- Phone numbers are the sign-in identity, so changing one requires a fresh
-- one-time code delivered to the new number by the existing OTP provider.
-- Challenges reuse auth_challenges and stay separate from sign-in challenges
-- through an explicit purpose and the user the change belongs to.
-- ---------------------------------------------------------------------------
ALTER TABLE auth_challenges
  ADD COLUMN IF NOT EXISTS user_id uuid REFERENCES users(id) ON DELETE CASCADE;

ALTER TABLE auth_challenges DROP CONSTRAINT IF EXISTS auth_challenges_purpose_check;
ALTER TABLE auth_challenges
  ADD CONSTRAINT auth_challenges_purpose_check CHECK (purpose IN ('phone_login', 'phone_change'));

CREATE INDEX IF NOT EXISTS auth_challenges_user_requested_idx
  ON auth_challenges (user_id, requested_at DESC) WHERE user_id IS NOT NULL;

-- The account activity feed reads recent self-service events by actor.
CREATE INDEX IF NOT EXISTS audit_log_actor_created_idx
  ON audit_log (actor_user_id, created_at DESC) WHERE actor_user_id IS NOT NULL;

COMMIT;

BEGIN;

-- Keep the existing payments table as the single payment ledger while allowing
-- a payment to belong to exactly one order or one peer-to-peer parcel.
ALTER TABLE payments ALTER COLUMN order_id DROP NOT NULL;
ALTER TABLE payments
  ADD COLUMN IF NOT EXISTS parcel_request_id uuid REFERENCES parcel_requests(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS parcel_commission_bps integer
    CHECK (parcel_commission_bps IS NULL OR parcel_commission_bps BETWEEN 0 AND 10000);

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_exactly_one_subject;
ALTER TABLE payments ADD CONSTRAINT payments_exactly_one_subject
  CHECK (num_nonnulls(order_id, parcel_request_id) = 1);

CREATE INDEX IF NOT EXISTS payments_parcel_request_idx
  ON payments (parcel_request_id, created_at DESC)
  WHERE parcel_request_id IS NOT NULL;

ALTER TABLE parcel_requests
  ADD COLUMN IF NOT EXISTS payment_status text NOT NULL DEFAULT 'UNPAID'
    CHECK (payment_status IN ('UNPAID','PENDING','PAID','FAILED','REFUNDED','PARTIALLY_REFUNDED'));

-- A paid parcel is held in escrow until recipient-code delivery is completed.
-- The unique request and payment keys make payment and earning attribution one-to-one.
CREATE TABLE IF NOT EXISTS parcel_financials (
  parcel_request_id uuid PRIMARY KEY REFERENCES parcel_requests(id) ON DELETE RESTRICT,
  payment_id uuid NOT NULL UNIQUE REFERENCES payments(id) ON DELETE RESTRICT,
  total_amount_minor bigint NOT NULL CHECK (total_amount_minor > 0),
  platform_commission_bps integer NOT NULL CHECK (platform_commission_bps BETWEEN 0 AND 10000),
  currency char(3) NOT NULL CHECK (currency = upper(currency)),
  courier_user_id uuid REFERENCES users(id) ON DELETE RESTRICT,
  platform_revenue_minor bigint CHECK (platform_revenue_minor IS NULL OR platform_revenue_minor >= 0),
  courier_earning_minor bigint CHECK (courier_earning_minor IS NULL OR courier_earning_minor >= 0),
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (courier_user_id IS NULL AND platform_revenue_minor IS NULL AND courier_earning_minor IS NULL AND delivered_at IS NULL)
    OR
    (courier_user_id IS NOT NULL AND platform_revenue_minor IS NOT NULL AND courier_earning_minor IS NOT NULL AND delivered_at IS NOT NULL
      AND platform_revenue_minor + courier_earning_minor = total_amount_minor)
  )
);
CREATE INDEX IF NOT EXISTS parcel_financials_courier_period_idx
  ON parcel_financials (courier_user_id, delivered_at DESC)
  WHERE courier_earning_minor IS NOT NULL;

CREATE TABLE IF NOT EXISTS parcel_refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  parcel_request_id uuid NOT NULL UNIQUE REFERENCES parcel_requests(id) ON DELETE RESTRICT,
  payment_id uuid NOT NULL REFERENCES payments(id) ON DELETE RESTRICT,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency char(3) NOT NULL CHECK (currency = upper(currency)),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PROCESSING','SUCCEEDED','FAILED')),
  idempotency_key text NOT NULL UNIQUE,
  provider_reference text,
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX IF NOT EXISTS parcel_refunds_status_idx
  ON parcel_refunds (status, updated_at ASC);

CREATE TABLE IF NOT EXISTS courier_payout_parcels (
  payout_id uuid NOT NULL REFERENCES courier_payouts(id) ON DELETE CASCADE,
  parcel_request_id uuid NOT NULL UNIQUE REFERENCES parcel_financials(parcel_request_id) ON DELETE RESTRICT,
  courier_earning_minor bigint NOT NULL CHECK (courier_earning_minor > 0),
  net_minor bigint NOT NULL CHECK (net_minor > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (payout_id, parcel_request_id),
  CHECK (courier_earning_minor = net_minor)
);
CREATE INDEX IF NOT EXISTS courier_payout_parcels_payout_idx
  ON courier_payout_parcels (payout_id);

INSERT INTO ledger_accounts (code, display_name, account_type, currency)
VALUES ('parcel_escrow', 'Parcel funds held pending delivery', 'liability', 'ETB')
ON CONFLICT (code) DO NOTHING;

COMMIT;

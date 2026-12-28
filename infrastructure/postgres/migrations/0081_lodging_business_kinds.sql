BEGIN;

-- Lodging businesses (hotels, guest houses, pensions) are booking-first.
-- Widen the existing business-kind checks so merchants, business accounts and
-- applications can use the same BUSINESS_KINDS taxonomy as the domain package.
ALTER TABLE merchants
  DROP CONSTRAINT IF EXISTS merchants_business_kind_check,
  ADD CONSTRAINT merchants_business_kind_check
  CHECK (business_kind IN (
    'restaurant','grocery','retail','pharmacy','electronics','fashion',
    'industrial','agriculture','wholesale','services','logistics',
    'hotel','guest_house','pension','individual_seller','other'
  ));

ALTER TABLE business_accounts
  DROP CONSTRAINT IF EXISTS business_accounts_business_kind_chk,
  ADD CONSTRAINT business_accounts_business_kind_chk
  CHECK (business_kind IN (
    'restaurant','grocery','retail','pharmacy','electronics','fashion',
    'industrial','agriculture','wholesale','services','logistics',
    'hotel','guest_house','pension','individual_seller','other'
  ));

ALTER TABLE business_applications
  DROP CONSTRAINT IF EXISTS business_applications_requested_business_kind_check,
  ADD CONSTRAINT business_applications_requested_business_kind_check
  CHECK (requested_business_kind IN (
    'restaurant','grocery','retail','pharmacy','electronics','fashion',
    'industrial','agriculture','wholesale','services','logistics',
    'hotel','guest_house','pension','individual_seller','other'
  ));

COMMIT;

-- 0051_support_admin_settings.sql
-- Additive settings storage for support SLA/config management (no existing table changes).

CREATE TABLE IF NOT EXISTS support_settings (
  key           text PRIMARY KEY,
  value_json    jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

INSERT INTO support_settings (key, value_json)
VALUES (
  'sla_policy',
  jsonb_build_object(
    'enabled', true,
    'firstResponseMinutes', jsonb_build_object('LOW', 1440, 'NORMAL', 480, 'HIGH', 120, 'URGENT', 30),
    'resolutionMinutes', jsonb_build_object('LOW', 4320, 'NORMAL', 2880, 'HIGH', 1440, 'URGENT', 480),
    'reopenWindowDays', 14,
    'maxReopens', 3
  )
)
ON CONFLICT (key) DO NOTHING;

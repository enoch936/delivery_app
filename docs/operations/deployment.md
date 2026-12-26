# Deployment

The current demo topology is Neon PostgreSQL, a Render web service for the API, and two Vercel projects for the merchant and admin portals. This is not a production release.

## Database

For a new, empty Neon branch, inspect the migration plan, then apply schema from the repository root:

```text
DATABASE_URL="postgresql://..." npm run db:migrate:plan
DATABASE_URL="postgresql://..." npm run db:migrate:remote
```

Use the direct (non-pooled) Neon host for migrations and seeds. Use the pooled host in the API's `DATABASE_URL`.

The migration runner stores the full migration filename and SHA-256 checksum in `app_schema_migrations`, serializes deploys with a database advisory lock, and stops if a recorded migration changes or has an unfinished state. `npm run db:migrate` uses the local Docker database. `npm run db:migrate:one -- infrastructure/postgres/migrations/<file>.sql` applies one migration only when every earlier migration is recorded.

An existing database with schema but no ledger is intentionally blocked. Do not point the runner at a live database and guess a baseline. Restore or clone it first, compare the clone's schema with the migrations, and only then use `DATABASE_URL="..." node scripts/apply-sql.mjs migrations --baseline <verified-full-filename>`. Baseline records checksums and does not execute historical SQL. Duplicate `0029` migrations are ordered by their full filenames. Demo seeds are a separate, explicit operation and must only be used on a development branch.

If a migration is marked `running` or `failed`, stop further deploys and inspect the migration's effects on a restored clone. The runner deliberately will not retry it. After confirming whether its schema changes committed, repair the database and ledger under a reviewed recovery procedure; only mark a migration `applied` when every statement is verified, or clear the failed row only when the migration is known to have fully rolled back. Do not remove ledger rows to make the runner proceed.

## Current demo deployment

| Component | URL |
| --- | --- |
| API | https://delivery-app-api-v2i0.onrender.com |
| API health | https://delivery-app-api-v2i0.onrender.com/api/health/ready |
| Merchant portal | https://delivery-merchant-azure.vercel.app |
| Admin portal | https://delivery-admin-kappa.vercel.app |

Hosted Neon was verified against migrations `0001`–`0031` and demo seeds `0001`–`0005` on 2026-11-11. The geospatial migration created `building_footprints`, access points, caches and address/availability metadata, but `building_footprints` is intentionally empty online until a licensed dataset is imported. The feature branch serves XYZ map tiles and glyph/sprite assets from a dedicated PostgreSQL database, separate from delivery data. It does not use Cloudflare R2. Existing Render and Vercel production deployments still use `main`; this map setup is not yet live. Stripe test checkout was previously verified end-to-end: the hosted checkout completed, the signed webhook was accepted, the payment became `SUCCEEDED`, and the order became `CONFIRMED`/`PAID`.

The 2026-11-11 verification above is historical. On 2026-12-20, the `maps-and-online-deploy-20261220` Neon Free test branch was cloned from `production`; `npm run db:migrate:plan` reported no pending migrations through `0067`. A read-only schema check on that clone confirmed `orders`, product option groups/options, social posts, QR menu codes, building footprints/matches, and delivery access points. No migration was applied to the production branch. Migrations `0041`–`0043` add QR pickup checkout, parcel lifecycle fields, and social safety tables; migration `0035` defaults existing merchant rows to `restaurant`, so verify and correct that taxonomy before enabling business-kind discovery.

## Finance operations

- `POST /v1/admin/reconciliation/payments/run` asks Chapa/Stripe for the status of pending payments older than two minutes. Amount mismatches and provider errors are reported, not auto-applied.
- `GET /v1/admin/reconciliation/summary` reports pending payments, failed/invalid webhooks, payment/order drift and open settlements.
- Failed, signature-valid webhook events can be replayed from the admin **Reconciliation** tab.
- Merchant settlements and courier payouts are generated from delivered, paid orders in a date window. Each order can enter at most one batch; a pending batch can be topped up by rerunning the same window.
- Batches move `PENDING → APPROVED → PAID` (or `FAILED`). Marking paid requires a payment reference and posts the payable release against `platform_bank` in the ledger.
- Cash orders are excluded until a cash-collection workflow exists, and partial-refund treatment in settlements is still a finance policy decision.

Demo login: phone `+251918184887`, OTP `123456`. Sign in once, then run `npm run demo:grant-access` to give the account customer, merchant-staff and admin roles plus owner membership in both seeded merchants so all three clients can be exercised. OTP requests are rate-limited; use the development code and wait if the limit is reached. Both Vercel portals were loaded in a browser against the deployed API with this session and rendered their live merchant/admin data.

## API on Render

- Build command: `npm ci --include=dev && npm run build --workspace @delivery-app/domain --workspace @delivery-app/validation --workspace @delivery-app/api-contracts && npm run build --workspace @delivery-app/api`
- Start command: `npm run start --workspace @delivery-app/api`
- Health check: `/api/health/ready`
- Runtime: Node 24

Required environment variables:

```text
NODE_ENV=development
OTP_PROVIDER=development
OTP_DEVELOPMENT_CODE=123456
OTP_REQUEST_LIMIT=100
DATABASE_URL=postgresql://...neon.tech/neondb?sslmode=require
MAP_TILES_DATABASE_URL=postgresql://map_reader:...@.../maps?sslmode=require
AUTH_TOKEN_SECRET=<at-least-32-random-characters>
PAYMENTS_PROVIDER=stripe
STRIPE_SECRET_KEY=rk_test_...
STRIPE_WEBHOOK_SECRET=whsec_...
PAYMENT_RETURN_URL=https://<api-host>/docs
PAYMENT_CANCEL_URL=https://<api-host>/docs
PUBLIC_API_BASE_URL=https://<api-host>
API_CORS_ORIGINS=https://<merchant-host>,https://<admin-host>
PUSH_PROVIDER=fcm
FIREBASE_SERVICE_ACCOUNT_JSON=<single-line service-account JSON>
```

`NODE_ENV=development` is intentionally used for the demo because no production SMS/OTP provider is integrated. Do not treat this deployment as production-ready.

Register a Stripe webhook endpoint for `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, and `checkout.session.expired`. Store its signing secret in `STRIPE_WEBHOOK_SECRET`.

To use Telebirr instead, set `PAYMENTS_PROVIDER=telebirr` and configure `TELEBIRR_ENVIRONMENT`, `TELEBIRR_FABRIC_APP_ID`, `TELEBIRR_APP_SECRET`, `TELEBIRR_MERCHANT_APP_ID`, `TELEBIRR_MERCHANT_CODE`, `TELEBIRR_PRIVATE_KEY`, and the merchant/public key in `TELEBIRR_PUBLIC_KEY`. The webhook endpoint is `https://<api-host>/api/v1/payments/webhooks/telebirr`; it must be reachable from the Telebirr gateway. The test gateway is restricted to `NODE_ENV=development` or `test`.

## Media storage

Durable media uploads currently use the private S3-compatible Neon Object Storage bucket configured by `SOCIAL_MEDIA_STORAGE_BUCKET`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, and `AWS_REGION`. Set all four `AWS_*` variables together on the API service; local development and tests use `SOCIAL_MEDIA_STORAGE_DIR` when they are absent.

To deliver optimized images, videos and audio through Cloudinary instead, set `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`, optional `CLOUDINARY_UPLOAD_PRESET`, and `CLOUDINARY_FOLDER` on the API service. The server signs uploads and deletions so the API secret never leaves the backend; delivery URLs apply `f_auto,q_auto`, responsive widths and video poster thumbnails. The returned URL, resource type and public id are saved in `social_media_uploads`. Keep secrets in the deployment environment only, never in the repository.

## Portals on Vercel

Create one project per app with `apps/merchant-web` and `apps/admin-web` as the project root directories. Set `NEXT_PUBLIC_API_BASE_URL=https://<api-host>/api` for the Production environment before building.

For a preview, set the same variable in the **Preview** environment to the preview API URL, never the production API. Keep each preview pointed at the Neon test branch. The two existing projects are `delivery-merchant` and `delivery-admin`; their production URLs are listed above.

## Map preview setup

The feature branch serves one standard street style at `/api/v1/maps/styles/standard/style.json`. Older mobile style paths remain aliases to that style. The API reads the existing MBTiles rows and generated glyph/sprite assets from a dedicated Neon PostgreSQL project. Build the assets, apply `infrastructure/geo/postgres-schema.sql`, then run `npm run geo:import-map-tiles` using the direct map database connection. Give the API a separate read-only pooled role via `MAP_TILES_DATABASE_URL`.

```text
npm run geo:build-map-assets
npm run geo:import-map-tiles
```

The preview API needs the dedicated map database connection and its own public API URL:

```text
MAP_TILES_DATABASE_URL=postgresql://map_reader:...@.../maps?sslmode=require
PUBLIC_API_BASE_URL=https://<preview-api-host>
MAP_ATTRIBUTION=© OpenStreetMap contributors
GEOCODING_PROVIDER=none
```

Leave `MAP_TILE_SERVER_URL` and `VALHALLA_URL` unset on the hosted preview. The first enables only the local development tile fallback; omitting the second keeps routes on the approximate Haversine estimate. Search stays disabled with `GEOCODING_PROVIDER=none`; the public Nominatim option requires a real app/version `NOMINATIM_USER_AGENT`, Redis caching/rate limiting, and at least 30 days of cache TTL.

Build a test APK only after the preview API is available. Both Flutter apps accept the API base at build time; run from each app directory:

```text
flutter build apk --debug --dart-define=API_BASE_URL=https://<preview-api-host>/api
```

The dedicated map project and code are being prepared on this feature branch. The preview API is not yet deployed. Do not point preview portals or test APKs at the production API while smoke tests can create or modify data.

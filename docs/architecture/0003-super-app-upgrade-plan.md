# Super App Upgrade Plan (Incremental, Non-Breaking)

Date: 2026-12-15
Status: audit complete; additive QR, parcel, social, B2B procurement, AI review, shared rate limiting, and unified finance overview slices implemented; database-backed release verification remains open
Scope: upgrade the existing delivery platform into a universal marketplace, logistics, and social ecosystem without rebuilding.

## Audit snapshot

The existing system is a substantial delivery and commerce platform, not a blank application. Keep its modular monolith, API versioning, authentication, merchant and courier boundaries, order state machine, payment ledger, and deployed client contracts. Extend those domains in place and expose each new capability only after its full workflow and authorization tests pass.

The shared worktree contains additive work for parcel requests, QR menus, social profiles/posts and safety, business relationships and purchasing, checkout metadata, and customer/courier parcel screens. Treat these as implemented slices; database and production release verification remains open.

### Existing foundations

| Area | Verified baseline |
| --- | --- |
| Backend | NestJS 12 with Fastify, versioned API routes, OpenAPI outside production, modular commerce, courier, dispatch, tracking, business, finance, notification, support, and operations modules. |
| Data | PostgreSQL 16 with PostGIS, additive SQL migrations, tenant and order scoped records, audit log, integer minor-unit money, and indexes for commerce and geospatial queries. |
| Cache and real-time | Redis supports latest courier location and caches geocoding and routes; tracking and participant WebSockets already exist. |
| Authentication | OTP sign-in, opaque bearer sessions, refresh rotation, revocation, role guards, scoped merchant/business access, and customer account privacy controls. |
| Customer app | Flutter discovery, search, favorites, cart, checkout, payment, order tracking/chat, reviews, support, addresses, loyalty/referrals, accessibility, localization, and offline-aware data. |
| Courier app | Flutter onboarding, approval, availability, offers, delivery execution, navigation/location, proof, earnings, disputes, push, and offline queueing. |
| Merchant/admin web | Next.js portals for storefront and catalog operations, order queues, dispatch, finance, settlements, courier and merchant operations, configuration, reporting, support, and audit. |
| Payments | Cash/COD and Stripe test flows, ledger, refunds, reconciliation, settlements, and courier earnings. Telebirr code is implemented but disabled pending credentials and provider verification; Chapa is inactive. |
| Operations | Docker Compose, CI, runbooks, release checklist, threat model, architecture decisions, demo deployment notes, and migration/seed scripts exist. |

### In-progress capabilities and actual gaps

| Capability | Present in shared changes | Required before it is a complete feature |
| --- | --- | --- |
| Universal merchant taxonomy | Migration 0035 adds business kind, storefront flags, tags, and compliance metadata. | Expose it consistently in discovery and merchant management; define regulated category checks before enabling pharmacies or healthcare. |
| QR menu and pickup ordering | Merchant QR management, active-location validation, native QR scanning, cart context, checkout quote/order provenance, existing payment flow, pickup location display, merchant pickup confirmation, and a customer handoff code are connected through the existing cart and order domains. Migration 0041 adds quote/order provenance without changing existing defaults. | Apply and verify migration 0041 on a restored database clone before release. Test the full payment and collection path against PostgreSQL. The browser QR fallback remains browse-only; table ordering is not enabled. |
| P2P parcel | Migrations 0036/0038/0042 and authenticated request, quote, courier accept, pickup/transit/delivery, recipient-code, tracking, cancellation, audit, notification, and customer/courier app flows. Delivery assignment is mutually exclusive with active parcels. | Payment/settlement, package image/proof flow, automated matching/offers, recipient SMS, and database-backed integration tests remain. |
| Social | Migrations 0039, 0043, and 0048; private follow approvals, user/merchant/business profiles, visibility-aware feeds, posts linked to products/promotions/communities, chunked image/video uploads, comments, likes, shares, discovery/trending, communities, DMs, blocking, reports, moderation, audit, and connected customer, merchant, and admin screens. | Validate migration 0048 and PostgreSQL-backed visibility, tenancy, media, community, and messaging workflows on a restored clone before release. Production media storage needs a persistent shared volume or object-store adapter; current implementation stores protected files on local disk. |
| B2B purchasing and fulfillment | Migrations 0040, 0044, and 0047; supplier discovery, approved relationships, purchase requests and quotes, business delivery locations, and an owner/admin-protected purchase order UI. Accepting a quote creates a normal order tied back to the purchase order. The normal order transaction validates the quote and reserves inventory; existing payment confirmation and ledger postings, merchant settlement eligibility, courier assignment, tracking, and delivery completion then update that linked flow. Cancellation/rejection returns reserved stock through the existing order lifecycle. | Validate migrations 0044 and 0047 on a restored database clone and run PostgreSQL-backed quote, inventory, payment, dispatch, and tenant-isolation tests. Cash-on-delivery stays unpaid until the platform's cash collection/reconciliation workflow is available; cash orders are therefore not eligible for paid-order settlement. B2B credit terms and supplier-specific settlement rules are not implemented. |
| AI | No AI product module or automation flow found. | Add only after product data and permissions are reliable; use validation, audit/redaction, opt-in, and human approval for consequential decisions. |

Migration 0035 gives existing merchant rows the additive default `business_kind='restaurant'`. Before using the taxonomy for customer discovery, compare that value with each existing merchant's service categories on a restored clone and add a separate corrective migration if needed. Do not edit migration 0035 or blindly relabel production merchants.

### Release blockers found in the audit

1. The old local db:migrate script stopped at migration 0021 and the old remote runner replayed every SQL file without a ledger. A tracked runner now applies the full filename-ordered chain, records checksums and in-progress/failed states, serializes deploys, and blocks unverified legacy databases. A legacy baseline still requires a verified clone and deliberate operator selection. There are two files numbered 0029; full filenames preserve their order.
2. QR pickup code is implemented across the existing app checkout and merchant order queue, but migrations 0041–0043 and PostgreSQL-backed lifecycle tests remain pending. Do not enable QR checkout on a deployment until migrations are verified on a restored clone and applied through the tracked runner.
3. Social feature code now enforces approved follow requests and follower-only content, but migration 0048 has not been validated against a restored database clone. Do not enable these routes on a deployment until its migration baseline and PostgreSQL-backed access-control tests pass.
4. Parcel request, courier lifecycle, recipient-code handoff, and tracking are implemented, but parcel payment/settlement, package image/proof, automated dispatch, and database-backed lifecycle tests remain.
5. QR, parcel, social safety, B2B procurement, dispatch policy, merchant permission, and pickup handoff have focused unit tests. Database-backed route, migration, and tenant-isolation tests require an isolated DATABASE_URL and were skipped in local verification.
6. Web portals store bearer and refresh tokens in localStorage. Preserve the current session contract while planning a reviewed web session/BFF hardening change; client-side route hiding is not an authorization boundary.
7. Rate limiting currently uses process memory. It is applied on selected routes, but it will not provide a shared limit across API instances. Move abuse-sensitive limits to Redis before horizontally scaling those routes.
8. Customer/courier mobile code has light themes but no configured dark theme. The merchant/admin portals duplicate CSS tokens and the shared design-token package is not consumed by these surfaces. New parcel copy and courier actions still need localization.

### Verification on 2026-12-13

- Workspace TypeScript typecheck: passed; API production compilation: passed.
- Workspace npm test: passed (5 migration-runner, 15 domain, 72 API unit, and 2 payment-return integration tests). The other 16 PostgreSQL-backed integration tests were skipped because no isolated test database was configured.
- Customer Flutter analyze/tests: passed (7 tests); courier Flutter analyze/tests: passed (1 test). Merchant and admin web TypeScript checks passed.
- Workspace production build: API and both web applications compile; the 2026-12-13 web build was blocked by the then-installed Next.js 16.4.2 security advisory.
- No database migration was applied. Docker PostgreSQL is unavailable in this environment, and no restored clone was provided for validating the legacy baseline or migrations 0041–0043.

### B2B fulfillment verification on 2026-12-15

- 103 API unit tests, 3 merchant-web tests, and 5 migration-runner tests passed. API and merchant-web typechecks and production builds passed.
- PostgreSQL-backed integration tests were not run because an isolated test database/restored clone was unavailable. Migrations 0044 and 0047 remain unapplied; the hosted database was not modified.

### Social workflow verification on 2026-12-15

- Social backend unit tests, including private follow requests, visibility filtering, author/tenant deletion permissions, moderation, authenticated chunked media, and oversized image-dimension rejection, passed as part of 116 API unit tests. API typecheck and production compilation passed; customer Flutter analysis/tests and merchant/admin TypeScript checks passed.
- Migration filename checks passed. Migration 0048 has not been applied or validated against PostgreSQL; social database integration, full client runtime, and deployment checks remain open.
- Uploads currently use a local directory (`SOCIAL_MEDIA_STORAGE_DIR`, defaulting to `services/api/var/social-media`). Production must mount durable shared storage for API instances or replace the storage adapter before horizontal scaling. Rate limiting currently inherits the existing process-local limiter.

### Web release verification on 2026-12-15

- Both web apps use Next.js 16.5.1. Merchant and admin production builds compile and prerender successfully; `npm audit` reports zero known vulnerabilities in each app's dependency tree.
- This clears the earlier local build failure seen with Next.js 16.4.2. Recheck security advisories and rerun builds whenever Next.js publishes a new security release.

## Principles (must hold)
- Upgrade in place: keep Nest modular monolith, Postgres+PostGIS+Redis, existing auth sessions/RBAC, money model (integer minor units), and order state machines.
- Additive only: new tables/endpoints/fields via migrations and feature-flagged behavior; no destructive column drops in the same release as code that still reads them.
- Security first: server-side authorization, object-level checks, audit logs for privileged/state changes, idempotency for mutating/external flows, strict validation.
- Performance first: indexed FKs/filters, pagination everywhere, avoid unbounded queries, Redis caching only where safe, async/outbox for fanout where appropriate.
- Clarity of domains: separate B2C merchant orders, B2B flows, P2P parcel requests, social graph/content, QR/menu sessions.

## Current baseline (verified)

The detailed verified baseline and shared in-progress features are recorded in the audit snapshot above. The API and web builds and both Flutter app checks pass, but database-backed integration remains open; this is not a production-readiness claim.

## Target pillars (mapped to code areas)
1. **Universal business taxonomy + storefronts** (WS-A): complete migration 0035's `business_kind` across merchant tools, public storefronts, and discovery; reuse existing profile, catalog, media, hours, and inventory APIs.
2. **Digital menu + QR ordering** (WS-B): complete QR management and public ordering by carrying verified table/pickup context through cart, quote, order, payment, and receipt.
3. **Universal logistics + P2P parcel** (WS-C): keep parcel requests distinct from merchant orders while reusing courier eligibility, dispatch, tracking, proof, notifications, and financial services through explicit adapters.
4. **B2B/B2C/C2C boundaries** (WS-D): extend BusinessModule for supplier discovery, relationship approval, RFQs/quotes, and purchasing with strict account tenancy and separate transaction rules.
5. **Social networking integrated** (WS-E): add profile visibility enforcement, merchant/user content, media, reactions, comments, reporting, moderation, and notification integration.
6. **AI services layer** (WS-F): introduce a provider boundary, redaction, opt-in, audit, cost limits, and reviewable suggestions; keep financial, moderation, and dispatch decisions under existing human workflows.
7. **UX/system design** (WS-G): adopt shared tokens and theme definitions incrementally across Flutter and Next.js; retain existing screen flows while improving accessibility, dark mode, responsiveness, and localization.
8. **Security/performance hardening** (WS-H/I): shared rate limits, tenant isolation, safe media storage, indexed/paginated APIs, measured cache and background work, and rollout/rollback evidence.

## Delivery phases
### Phase 0: Finish the shared foundation changes (code complete; database verification pending)

- Keep existing uncommitted files and coordinate ownership before editing the same files.
- Reconcile local and remote migration commands. The checksum ledger runner and filename ordering are implemented; verify fresh and upgrade runs against isolated PostgreSQL/PostGIS databases before release.
- Route registration, request validation, server-side merchant order permission checks, delivery/parcel mutual exclusion, and focused unit tests cover the parcel, QR, and social foundation slices. Continue adding database-backed authorization and lifecycle tests before production enablement.
- Verify the API suite against an isolated PostgreSQL/PostGIS database; never use production data for test fixtures.

### Phase 1: Merchant ecosystem and storefront discovery

- Complete `business_kind` in merchant onboarding/profile, public merchant responses, filters, and customer discovery.
- Keep the current catalog and merchant ownership model; add service/wholesale catalog behavior only where existing product and pricing contracts fit.
- Gate regulated business kinds until compliance checks, operator review, and region rules are defined.

### Phase 2: QR menu and ordering (application flow implemented; database verification pending)

- Register merchant QR endpoints and verify location ownership and staff permissions.
- Resolve active codes into a safe menu view with table or pickup context.
- Reuse the current cart, quote, order, payment, and receipt flows; persist the channel/context through additive migration 0041 and retain the current app checkout path when it is not applied.
- Require the customer pickup code before the merchant marks a pickup order collected. Courier dispatch and operator assignment reject pickup orders.
- Keep QR ordering disabled on each deployment until migration 0041 and the end-to-end PostgreSQL/payment/collection flow pass on that deployment's schema.

### Phase 3: Parcel logistics (request and courier lifecycle implemented; finance/proof pending)

- Specify allowed package categories, restricted goods, recipient contact/verification, pricing, cancellation, and proof rules.
- Implemented quote/request, manual courier availability and acceptance, pickup/transit/delivery states, customer/courier screens, tracking, audit and notifications. Delivery assignment paths now exclude couriers with active parcels and parcel acceptance excludes active order work.
- Next add package image/proof, automatic dispatch offers, settlement attribution, and payment rules using explicit adapters; keep parcel state separate from merchant orders.

### Phase 4: B2B workflows (purchase and delivery flow implemented; database verification pending)

- Build on the existing business accounts, orders, fleet, scheduling, and invoice model.
- Implemented tenant-scoped business discovery and relationship approval, supplier RFQs and quotes, purchase orders, budget checks, business delivery locations, and merchant-facing purchasing UI.
- Quote acceptance creates a standard delivery order with a stable idempotency key. Order creation validates every quoted line and reserves stock transactionally; order cancellation/rejection restores stock. Existing payment provider confirmation, ledger postings, merchant settlement eligibility, courier dispatch offers, and delivery completion are linked to the purchase order through the standard order and assignment IDs.
- Cash-on-delivery orders remain unpaid and outside paid settlement batches until cash collection/reconciliation is implemented. Separate B2B credit terms and supplier-specific settlement rules remain future work.
- Run PostgreSQL-backed cross-account, quote, inventory, payment, dispatch, and migration tests on a restored clone before rollout; migrations 0044 and 0047 have not been applied to the hosted database.

### Phase 5: Social v1 (application workflows implemented; database and deployment verification pending)

- Implemented user, merchant, and business social profiles; public/private follow approval; visibility-aware feeds; community membership requests; product/promotion-linked posts; authenticated chunked media uploads; likes, comments, shares, trending products; direct messaging; block/report/moderation; audit events; and customer, merchant, and admin interfaces.
- Validate migration 0048 and database-backed tenant/privacy/lifecycle tests on a restored clone. Configure durable shared media storage and shared rate limiting before multi-instance production deployment.

### Phase 6: AI and intelligent automation

- Start with optional product discovery and merchant writing assistance using current catalog data.
- Validate generated data against domain rules, label AI suggestions, allow human approval/rejection, log model/version and outcomes, redact sensitive data, and set per-merchant cost limits.
- Add forecasting, fraud signals, dispatch, or route suggestions only after measured baselines and human override controls exist.

### Phase 7: Experience and production hardening

- Unify reusable design tokens, themes, localization, accessibility, and responsive behavior without replacing working screens.
- Move sensitive web sessions behind reviewed server-side session handling while retaining compatibility for existing mobile sessions.
- Verify provider/webhook security, database backup and restore, observability, load targets, outage handling, rollback, and regional payment/compliance approvals.

## Operational notes

- Keep /api/v1 contracts additive; preserve current clients and order state transitions.
- Do not renumber or rewrite migrations already used by a deployed database. New changes use unique sequential names and must be recorded by the migration ledger.
- Every write must validate tenant/object ownership, emit audit events for privileged changes, and use idempotency where retries could create duplicate orders, payments, assignments, or settlements.
- Require unit tests for domain rules and database-backed integration tests for tenant isolation, lifecycle transitions, migrations, and client-visible contracts.
- The migration ledger is `app_schema_migrations`. Never infer a legacy baseline from a deployment note or highest migration filename; verify a restored clone first. Failed/running entries require manual schema inspection before retry.
- Roll out new modules behind feature flags; monitor error rate, latency, queue depth, payment reconciliation, and support volume; keep a rollback path that does not discard user data.

## Later additive verification on 2026-12-16

- API unit suite: 150 tests pass, including AI draft RBAC/redaction/fallback, high-risk route rate-limit configuration, Redis rate-limit primitive, and Redis batch-read fallback tests.
- API build and test TypeScript compilation pass; both web portal TypeScript checks and workspace lint/typecheck pass.
- Redis-backed rate limiting is now shared across API instances when `REDIS_URL` is configured, with a bounded in-memory fallback for local/unconfigured deployments. OTP, refresh, integration, and AI draft endpoints are covered.
- AI suggestions are review-only, opt-in through provider configuration, permission checked, audit logged, identifier-redacted, and validated with deterministic local fallback when no provider is configured.
- Web portals now set baseline browser security headers in addition to the API response headers.
- Admin portal adds a read-only unified finance overview composed from existing dashboard, finance report, reconciliation, payout, and refund endpoints. It does not duplicate finance domain logic or add state-changing actions.
- Latest courier location fan-out uses a single Redis batch read with per-key fallback, reducing N Redis round-trips to one on multi-courier views.

## Next implementation boundary

Next, validate migrations 0035–0049 and QR, parcel, social, and B2B lifecycle tests against isolated fresh and restored upgrade databases then reconcile the production migration ledger gaps. Complete parcel proof, B2B credit terms, supplier-specific settlement rules, durable shared media storage, provider settlement-file matching, and reviewed server-side web sessions. Configure Neon AI Gateway credentials to replace deterministic local drafts with validated model output. Do not add top-level apps or duplicate auth, catalog, courier, payment, or messaging modules.

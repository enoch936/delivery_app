# Super App Upgrade Plan (Incremental, Non-Breaking)

Date: 2026-12-12  
Status: proposed (execution in progress)  
Scope: upgrade the existing delivery platform into a universal marketplace + logistics + social ecosystem without rebuilding.

## Principles (must hold)
- Upgrade in place: keep Nest modular monolith, Postgres+PostGIS+Redis, existing auth sessions/RBAC, money model (integer minor units), and order state machines.
- Additive only: new tables/endpoints/fields via migrations and feature-flagged behavior; no destructive column drops in the same release as code that still reads them.
- Security first: server-side authorization, object-level checks, audit logs for privileged/state changes, idempotency for mutating/external flows, strict validation.
- Performance first: indexed FKs/filters, pagination everywhere, avoid unbounded queries, Redis caching only where safe, async/outbox for fanout where appropriate.
- Clarity of domains: separate B2C merchant orders, B2B flows, P2P parcel requests, social graph/content, QR/menu sessions.

## Current baseline (verified)
- API: `services/api` (Nest + Fastify), modules include `business`, `merchant`, `discovery`, `orders`, `checkout`, `courier`, `dispatch`, `tracking`, `payments`, `reviews`, `loyalty`, maps/geocoding, etc. (`services/api/src/app.module.ts`).
- Data: migrations through `0034_profiles_catalog_media.sql`; PostGIS enabled; `merchants`/`merchant_locations`/catalog tables exist.
- Clients: Flutter customer/courier, Next.js merchant/admin portals.

## Target pillars (mapped to code areas)
1. **Universal business taxonomy + storefronts** (WS-A): extend `merchants` (and related tables) with `business_category_type`, compliance flags, richer profile/media/policies (build on existing merchant profile updates).
2. **Digital menu + QR ordering** (WS-B): new tables `menu_qr_codes`, optional `menu_sessions`; checkout/cart gains `channel`/context (`app|web_storefront|qr_table|qr_pickup`) while reusing existing flows.
3. **Universal logistics + P2P parcel** (WS-C): new `parcel_requests` + lifecycle + proof refs; reuse dispatch/assignment/tracking patterns with `job_type = parcel`.
4. **B2B/B2C/C2C boundaries** (WS-D): extend `business` module (relationships, RFQs, B2B pricing/versioning) with strict tenant checks; reuse ledger/settlements carefully.
5. **Social networking integrated** (WS-E): `profiles`, `follows`, `posts`, `post_media`, `reactions`, `comments`, reports/moderation queues; notifications via existing module.
6. **AI services layer** (WS-F): `ai` module/gateway with provider abstraction, audit/redaction, feature flags; start with assist/ranking signals (no auto-financial/dispatch finalization).
7. **UX/system design** (WS-G): extend `packages/design-tokens`, incrementally upgrade Flutter themes and Next.js layouts.
8. **Security/perf hardening** (WS-H/I): permission matrix expansion, object checks in services, rate limits (Redis), indexes, caching/async patterns.

## Delivery phases
### Phase 1 (this pass): foundations & scaffolding (additive, safe)
- Add upgrade plan doc (this file).
- Add migration(s) for:
  - Merchant/business taxonomy fields (e.g. `business_kind` enum-like text with check, compliance notes) and storefront extensibility fields (if missing) — **non-destructive**.
  - Skeleton tables for **parcel requests** (minimal columns, FKs) to unblock WS-C design/implementation later (no endpoints required yet, or minimal read-only admin if safe).
  - Skeleton tables for **social** core (`social_profiles` optional extension strategy, `social_follows`, `social_posts`) — optional in this pass; prefer only if low risk. (We will prioritize parcel + taxonomy first.)
- Add `parcel` module stub (module/controller/service empty or health-like) registered in `AppModule` **only if** it compiles cleanly and adds no behavior changes (guarded). Prefer deferring wiring until endpoints exist.
- Keep all new APIs behind auth/roles and do not expose publicly until ready.

### Phase 2: Taxonomy + storefront read model
- API: expose business kind/category metadata; extend merchant public/profile responses additively.
- Merchant portal: UI to set business type and storefront fields (reuse existing patterns).
- Customer mobile/discovery: show business type badges/filter (optional, additive).

### Phase 3: QR menu + parcel MVP
- QR codes table + resolve endpoint; reuse menu/discovery + cart/checkout with `channel` context.
- Parcel requests: create/list/detail, pricing quote stub, assign via existing dispatch extension points, tracking reuse.

### Phase 4+: B2B depth, social v1, AI v1, UX overhaul, hardening
- Implement iteratively with tests and rollout flags.

## Operational notes
- Migrations: name sequentially after latest (`0035_...sql`). Always `IF NOT EXISTS` / additive `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`.
- Audit: use existing `audit_log` patterns for new mutating admin/merchant actions.
- Testing: extend API integration tests for new authorization boundaries; run `npm run typecheck`, `npm test` (API) where feasible.

## Immediate next actions (this session)
1. Add additive migration: merchant business taxonomy + storefront fields.
2. Add minimal `parcel` module scaffold (no routes) wired into `AppModule` to establish structure (compiles, no behavior).  
3. Document follow-ups in this plan.
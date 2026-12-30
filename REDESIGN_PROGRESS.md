# Redesign Progress

The repository did not contain this file at the start of the redesign. Existing worktree changes are being preserved and integrated where they support this brief.

## Ordered steps

| Step | Scope | Status |
| --- | --- | --- |
| 1 | Split the customer Social screen into Dart parts without behavior changes | Complete |
| 2 | Add shared design tokens and replace touched Social/Discover hard-coded colors | Complete |
| 3 | Redesign the Social post card | Pending |
| 4 | Redesign Social feed tabs, composer, and loading/empty/error states | Pending |
| 5 | Redesign My Profile | Pending |
| 6 | Redesign Discover | Pending |
| 7 | Redesign the parcel request screen | Pending |
| 8 | Make parcel pricing and parcel operator actions configurable and audited | Pending |
| 9 | Add parcel controls to the admin portal | Pending |
| 10 | Inventory platform-wide hard-coded controls for later work | Pending |
| 11 | Fix the courier alert and driver-mode screen lock | Complete |
| 12 | Audit and improve real-time updates by area | In progress (Audit complete; Area 1: Order & support chat) |
| 13 | Correct public post links, sharing, and repost behavior | Pending |
| 14 | Make merchant products and services use a collapsing full-screen layout | Complete |
| 15 | Add reusable scroll-aware navigation bars | Pending |

## Baseline notes

- Existing edits include customer community and map work, parcel/API work, admin parcel work, and tests. They are being kept for review and will be integrated with the matching steps.
- No files are being removed as part of the baseline setup.

## Step 1 result

- Split `social_screen.dart` into the feed shell plus `post_card.dart`, `media.dart`, `comments.dart`, `composer.dart`, `profile.dart`, and `conversation.dart`. All parts remain in the `main.dart` library, preserving private member access and widget keys.
- While validating the preserved customer-mobile work, fixed the Discover empty-result retry state and constrained the community loading skeleton to the tab viewport. Updated the community widget test to scroll to offscreen member controls.
- Migrated the touched `cacheExtent` values to the equivalent `ScrollCacheExtent.pixels` API so analysis is clean.
- Validation: `flutter analyze` passed with no issues; `flutter test` passed (49 tests).

## Step 2 result

- Added `design/tokens.dart` with the requested spacing, radii, reusable text styles, and semantic colors resolved from `Theme.of(context).colorScheme`.
- Replaced literal colors across Social, community, onboarding, media, profile, and Discover widgets with theme roles. The orange `0xFFE8613D` seed remains in the app theme.
- Migrated the loading skeleton and Discover stale-results chip to shared spacing, radius, and text tokens.
- Validation: `flutter analyze` passed with no issues; `flutter test` passed (49 tests).


## Step 11 result

- Exact blocking screen found: `apps/courier-mobile/lib/offer_alert.dart` `showOfferForegroundAlert()` (opened from `apps/courier-mobile/lib/main.dart` `_showForegroundOfferAlert()`, around the offer alert flow near line 1778). It was a full-screen dialog with `barrierDismissible: false` and `PopScope(canPop: false)`, so it could trap the courier on top of the app; Accept was also disabled from a stale one-time `canAccept` value.
- Secondary blocking UI found: `apps/courier-mobile/lib/main.dart` Today view "Driver mode (optional)" card (around line 2483-2495) had only Enable and no dismiss.
- Fixes: offer alert now has a visible Close button, allows back/pop (`canPop: true`), auto-closes when countdown reaches zero, reads accept/remaining live via callbacks, and always closes the dialog before invoking Decline/Close/Accept callbacks. Removed the Driver mode card from the home screen; driver mode remains only in Settings (`Enable driver mode` switch in `_driverView`/settings section, `main.dart` around line 4612). Made the courier Today/home page a single scrollable `RefreshIndicator + ListView` so fixed header cards no longer squeeze the list on small phones.
- Validation: `flutter analyze` (courier-mobile) and `flutter test test/offer_alert_test.dart` (added) / targeted courier tests.

## Step 12 realtime audit (per app, per screen)

Shared server transport: `services/api/src/modules/realtime/realtime.gateway.ts` exposes `/api/v1/social/ws` (authenticated `app:realtime` / `social:events` / `community:events` / `community:typing` / tracking subscriptions), `/api/v1/tracking/:id/ws`, `/api/v1/parcel-requests/:id/tracking/ws`, and `/api/v1/tracking/participants/ws`.

| App | Screen / Module | Current transport | Behavior before Step 12 | Fix order |
| --- | --- | --- | --- | --- |
| Customer | Order chat (`OrderChatScreen`, `order_experience.dart`) | `/v1/social/ws` (`AppRealtimeService`) | Live trigger, but **full-reloads** `/messages?limit=100` on `messageNew`; ignores `messageRead` | Area 1 (this session) |
| Customer | Support ticket list (`SupportScreen`, `support_screen.dart`) | None | **Loads on open only** | Area 1 (this session) |
| Customer | Support ticket chat (`SupportTicketScreen`, `support_screen.dart`) | `Timer.periodic(8s)` | **Polling timer**, no WebSocket events | Area 1 (this session) |
| Customer | Notifications (`NotificationCenterScreen`, `notifications_screen.dart`) | `/v1/social/ws` | Live trigger (`notificationCreated`/`Read`/`ReadAll`/`offersChanged`), full-reloads list; 1m offer countdown clock | Area 2 |
| Customer | Orders list & detail (`OrdersScreen`, `OrderTrackingScreen`, `order_experience.dart`) | `/v1/social/ws` + `subscribeTracking('order', ...)` | Live status/tracking events + reconnect catch-up; detail reloads on status change | Area 3 |
| Customer | Parcel screen & tracking (`parcel_screen.dart`) | `/v1/social/ws` + `subscribeTracking('parcel', ...)` | Live tracking + notification refresh | Area 4 |
| Customer | Social feed, profile, inbox (`social_screen.dart`, `post_card.dart`) | `/v1/social/ws` (`social.event`) | Live post stats/edits/deletes; `post.created` reloads feed; inbox refreshes on reconnect/visit | Area 5 |
| Customer | Community chat (`community_chat_widget.dart`) | `/v1/social/ws` (`community.subscribe`) | Ordered replay (`sinceSeq`) + live typing & messages | Area 5 |
| Customer | Discovery (`discovery_screen.dart`) | None | Loads on open / local cache | Area 6 / low priority |
| Courier | Order chat (`delivery_execution_screen.dart`) | None (`sms:` intent only) | **No in-app order chat or WebSocket** | Area 1 (this session) |
| Courier | Support tickets & chat (`CourierSupportScreen`, `main.dart`) | None | **Loads on open/action only**; no WebSocket client in app | Area 1 (this session) |
| Courier | Offers & foreground alert (`main.dart`, `offer_alert.dart`) | Push foreground listener + open/refresh | **No WebSocket**; relies on push / manual refresh | Area 3 |
| Courier | Active delivery & navigation (`delivery_execution_screen.dart`, `navigation_screen.dart`) | None (REST updates) | **Loads on open/action only** | Area 3 |
| Courier | Parcels (`main.dart` available/active/history) | None | **Loads on open/action only** | Area 4 |
| Courier | Earnings / pending returns / disputes / reviews (`main.dart`) | None | **Loads on open/action only** | Area 3 / 6 |
| Merchant web | Order chat (`OrderChatPanel`, `orders.tsx`) | `/v1/social/ws` (`lib/realtime.ts`) | Live trigger (`message.new`/`message.read`), but **full-reloads** `/messages?limit=100` | Area 1 (this session) |
| Merchant web | Support tickets & chat (`control-center.tsx`) | None | **Loads on open/action only** | Area 1 (this session) |
| Merchant web | Nav badges & incoming order alerts (`merchant-realtime-nav.tsx`) | `/v1/social/ws` (`lib/realtime.ts`) | Live snapshot + order alerts (30s fallback timer for waiting orders) | Area 2 / 3 |
| Merchant web | Orders & order detail (`orders.tsx`) | `/v1/social/ws` (`lib/realtime.ts`) | Live reload trigger on `order.created`/`order.status.changed` | Area 3 |
| Merchant web | Live map (`live-map.tsx`) | `/v1/tracking/participants/ws` | Dedicated live tracking WebSocket | Area 3 |
| Merchant web | Social studio & profile (`social-studio.tsx`, `profile-ui.tsx`) | `/v1/social/ws` (`lib/realtime.ts`) | Subscribed to social/profile events | Area 5 |
| Merchant web | Overview, sales, menu, insights, business (`overview.tsx`, `sales.tsx`, `menu.tsx`, etc.) | None (tab reload on order change via `page.tsx`) | Partial parent reload; no per-list in-place updates | Area 6 |
| Admin web | Support queue & ticket chat (`SupportPanel`, `support-section.tsx`) | None | **Loads on open / manual Refresh / action only** | Area 1 (this session) |
| Admin web | Shared nav socket (`admin-realtime-nav.tsx`) | Private `/v1/social/ws` inside nav | Only reacts to `order.created`, `order.status.changed`, and 2 `social.event` types; drops chat/support/parcel/offer events | Area 1 (this session) |
| Admin web | Operator console (`operator/page.tsx`) | `setInterval(15s)` | **Polling timer**, no WebSocket | Area 6 |
| Admin web | Live map (`live-map.tsx`) | `/v1/tracking/participants/ws` | Dedicated live tracking WebSocket | Area 3 |
| Admin web | Orders & parcels (`orders-section.tsx`, `parcels-section.tsx`) | Parent `refreshKey` (orders only) | Full reload on order events; parcels have no live event | Area 3 / 4 / 6 |
| Admin web | Approvals, merchants, couriers, users, money, audit, social moderation | Parent `refreshKey` / manual Refresh | **Load on open / manual Refresh** | Area 5 / 6 |

Note on server gaps for Area 1:
- `ChatService` (`services/api/src/modules/chat/chat.service.ts`) emitted `message.new` without the message object, forcing clients to re-GET `/messages?limit=100`, and emitted `message.read` only to the reader instead of all conversation members.
- `SupportService` (`services/api/src/modules/support/support.service.ts`) did not inject `RedisService` and emitted no direct `support.*` events (unassigned replies, internal staff notes, ticket creates/updates, and read receipts were not pushed live).

## Step 12 — Area 1 result (Order chat & support chat)

- API: `ChatService` now emits full `message` payloads on `message.new` to all conversation members (without duplicating notifications for the sender) and emits `message.read` with `{ conversationId, userId, readAt }` to all members. `SupportService` now injects optional `RedisService` and publishes permission-scoped `support.ticket.created`, `support.message.new`, `support.ticket.updated`, and `support.ticket.read` events (internal notes go strictly to `["admin", "support", "operations"]`; public events also go to requester + active merchant `support:manage`/owner/manager members).
- Customer app: `AppRealtimeService` maps `support.*` events; `OrderChatScreen` inserts `message.new` in place, shows `"Seen"` on `message.read`, and catches up silently on reconnect; `SupportScreen` updates ticket rows in place; `SupportTicketScreen` removed its 8s polling timer and updates messages/status/read state live in place with reconnect catch-up.
- Courier app: added `web_socket_channel` and shared `lib/app_realtime.dart` (`CourierRealtimeService` on `/v1/social/ws` with backoff/reconnect); wired into `ApiClient` session lifecycle; updated `CourierSupportScreen` for live in-place ticket/message updates; added `lib/order_chat_sheet.dart` (`CourierOrderChatSheet`) wired to the Chat button on `DeliveryExecutionScreen` (SMS kept as secondary fallback).
- Merchant web: `OrderChatPanel` (`orders.tsx`) inserts `message.new` in place and appends from POST response; `ControlCenter` (`control-center.tsx`) subscribes to `support.*` and updates tickets/messages in place with reconnect catch-up.
- Admin web: added shared `apps/admin-web/lib/realtime.ts` event bus mirroring `merchant-web`; refactored `AdminRealtimeNav` to consume the shared bus and refresh `openTickets` on `support.*`; updated `SupportPanel` (`support-section.tsx`) for live in-place queue and conversation updates with reconnect catch-up.
- Validation: `services/api` typecheck + build + 6/6 tests (`realtime.chat-support.test.ts` verified <1s second-client delivery — ~153 ms — and strict bystander/internal-note isolation); `apps/admin-web` typecheck clean; `apps/merchant-web` typecheck clean; `apps/customer-mobile` analyze clean + 3/3 targeted tests; `apps/courier-mobile` analyze clean + 3/3 tests. Next area: **Area 2 (Notifications)**.

## Step 14 result

- Replaced the fixed `Column` in `MerchantScreen` (`apps/customer-mobile/lib/main.dart`) with a `NestedScrollView`: `_CollapsingStoreHeroDelegate` (minExtent 0, maxExtent 322, `ClipRect` + `OverflowBox` + opacity/translate fade) collapses and scrolls away, followed by pinned `_PinnedStoreBarDelegate` bars for the frosted Shop/Posts tab bar and Shop-only category chip row.
- Category chips (`_flatCategoryChips`, `_categoryChip`) show `All`, roots, and inline sub-categories of the selected path with a selected-state highlight; breadcrumbs remain compact and non-pinned. Posts hides category chips and exposes post types via an optional `'Filter posts'` button + `_openPostTypeSheet()` bottom sheet.
- Product catalog uses 2-column `_productGridCard` (large image, favorite, `'Customisable'` badge, stock hint, price, compact action) plus full-width `_serviceCard` (image, duration chip, price, favorite, action); cart, option, favorite, booking, pull-to-refresh, skeleton, and per-category empty states are preserved. Touched widgets use Step 2 `AppSpace`/`AppRadius`/`AppColors`/`AppTextStyles` and `FrostedGlass` tokens for dark mode.
- Added `apps/customer-mobile/test/merchant_screen_test.dart` covering the 360px ≥70% product viewport, collapsing hero, pinned frosted bars, grid vs full-width service cards, Shop-only category chips, post-type filter, and dark mode.
- Validation: `flutter analyze` → `No issues found!`; `flutter test` → 77/77 passed.

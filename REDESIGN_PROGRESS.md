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
| 12 | Audit and improve real-time updates by area | In progress (Audit complete; Areas 1 and 2 complete: chat/support and notifications) |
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

Shared server transport: `services/api/src/modules/realtime/realtime.gateway.ts` exposes the authenticated `/api/v1/social/ws` app event channel used by customer mobile, courier mobile, merchant web, and admin web. Order and parcel tracking use dedicated WebSocket routes. User events are routed by `userId`; role events are routed by authenticated session roles. Order chat checks conversation membership before publishing. Support events are sent to the requester, authorized merchant members, and staff roles; internal notes are staff-only.

### Customer mobile

| Screen | Current live behavior | Reconnect / missed events |
| --- | --- | --- |
| App shell and unread badges | Shared socket applies targeted notification events to the visible badge immediately, including while the inbox is closed; duplicate IDs are ignored. | Fresh snapshot on connect/reconnect; concurrent snapshots cannot overwrite a newer socket/read update. |
| Orders list | Order/notification events trigger an API page reload. | Reloads the list on reconnect. |
| Order detail and courier tracking | Order events trigger a detail fetch; courier tracking uses the dedicated tracking socket. | Detail fetch and tracking resubscription on reconnect. |
| Order chat | Participant-scoped `message.new` / `message.read`; messages are inserted or merged in place and deduplicated. | Fetches history on reconnect and merges it with concurrent events. |
| Notifications | New notifications insert at the top of the open list; read/read-all and message-read events patch visible rows in place. The badge updates without opening this screen. | Reconnect fetches current rows and snapshot counts, merging events that arrived during the request. |
| Parcel request and detail | Matching parcel notifications trigger request/detail fetches; courier location uses tracking sockets. | Refetches on reconnect. |
| Support ticket list | Ticket creation inserts a row; message/status events patch and reorder known rows. Unknown ticket events trigger a list fetch. | Reloads the list on reconnect. |
| Support ticket chat | Public messages append in place; status/read state updates live. Internal notes are ignored by customer clients. | Fetches ticket history on reconnect. |
| Social feed, comments, and community chat | Social changes update some open views in place; other social events reload feed data. Community chat uses sequence cursors and ordered resume. | Feed reload on reconnect; community events request missed sequence history. |
| Social inbox and conversation | Messages load on open and after local sends. The open conversation and inbox do not handle `message.new`. | No conversation-level reconnect catch-up found. |
| Discovery | Loads from API/cache on entry and user actions. | No direct event subscription found. |

### Courier mobile

| Screen | Current live behavior | Reconnect / missed events |
| --- | --- | --- |
| Home, offers, and active delivery lists | A notification bell in the app bar shows a live unread count without opening the inbox. | Shared socket fetches authoritative unread counts on connect/reconnect and applies notification/read events in between. |
| Delivery execution and map | Location publishing/map behavior is separate from the app event channel; order state is API driven. | No global order-event catch-up found. |
| Order chat sheet | `message.new` inserts and deduplicates messages in place. | Fetches message history on reconnect. |
| Support tickets and support chat | Ticket creation inserts a row; status/message events patch rows and append public messages. Internal notes are skipped in courier UI. | Reloads ticket list/detail on reconnect. |
| Notifications | Bell opens a courier inbox; new items insert and read events patch in place. | Reconnect refreshes the list and unread snapshot. |
| Parcels, earnings, and reviews | Screens load through their normal API requests; parcel status events are not yet applied to these lists. | No list-specific catch-up found. |

### Merchant web

| Screen | Current live behavior | Reconnect / missed events |
| --- | --- | --- |
| Navigation, order alert, and badges | A notification panel shows a live unread count and live notification rows. Merchant order alerts stay visible in the board. | Exponential reconnect and snapshot catch-up; notification events received during a snapshot are preserved. |
| Orders board and detail | Order events trigger a full list refresh. | Event-driven fetch after connection opens. |
| Order chat | Participant-scoped `message.new` inserts in place and deduplicates. | Fetches history on connection open. |
| Control center support list and detail | Ticket events insert/patch rows; public messages update preview and append to an open thread. | Reloads control center and selected ticket on connection open. |
| Social studio and inbox | Message events refetch the inbox/selected conversation; post stats patch visible posts, while post create/update/delete refetch feed data. | Refetches social data on connection open. |
| Home, sales, menu, insights, and business pages | Shared events update some navigation/attention data; most page data loads on entry or is refreshed by the parent. | Snapshot on connection open; no per-list reconciliation in most screens. |

### Admin web

| Screen | Current live behavior | Reconnect / missed events |
| --- | --- | --- |
| Navigation and attention counts | A notification panel shows unread count and inserts targeted notification events in place; order/support events update their existing attention counts. | Snapshot and attention catch-up; notification events received during a snapshot are preserved. |
| Orders list and detail | Shell signals cause the list to reload on order create/status events; no per-row patch handler found. | No order-list catch-up on socket reconnect. |
| Support queue and ticket detail | Ticket create/update/message/read events insert or patch rows and append to open threads. | Reloads queue and selected ticket on connection open. |
| Parcel and driver request list | Loads on entry and filter changes; no parcel event subscription found. | No reconnect catch-up found. |
| Operator, fleet, finance, and social moderation lists | No per-list event subscription found; data loads on entry or explicit refresh. | No list-specific reconnect catch-up found. |
| Live map | Dedicated participants tracking socket. | Reconnect behavior handled by the tracking client. |

### Step 12 — Area 1 result: order chat and support chat

- Existing server chat events target conversation member user IDs; support events target requester/authorized merchant member IDs and staff roles. Internal support notes are sent only to staff roles. The gateway routes role/user events to matching authenticated sessions.
- Customer order chat now merges incoming WebSocket messages and send responses in place, deduplicates by message ID, and merges reconnect history. The customer unread badge no longer counts the sender's own message.
- Customer, courier, merchant, and admin support ticket rows update their latest message preview from authorized live events. Open support threads update messages/status in place and fetch current history after reconnect.
- `services/api/test/realtime.chat-support.test.ts` exercises the API services through two WebSocket clients, checks order and support delivery within one second, and verifies bystander/internal-note isolation. The existing test is now included in the API unit-test script.
- Validation: API unit suite passed (267 tests); customer chat merge Flutter test passed; Flutter analysis passed for changed customer and courier files; merchant and admin TypeScript checks passed.

## Step 12 — Area 2 result: notifications

- The server now includes stable notification IDs, titles, bodies, categories, payload data, read state, and creation time in targeted `notification.created` events. Read events include the notification or offer ID and timestamp; read-all carries its timestamp. Notification creation still routes to the owner user, and the gateway checks that user against the authenticated socket session.
- Reading a support ticket now marks that user's related support notifications read and emits targeted read events, so support chat no longer leaves stale notification counts behind.
- Customer unread badge state deduplicates event IDs, applies read actions immediately, and protects newer live updates from being overwritten by an older snapshot. The notification screen inserts event payloads and patches read state without reloading the list for each event.
- Courier now has a persistent app-bar notification badge and inbox. It uses the shared authenticated WebSocket, applies event updates in place, and reconciles on reconnect.
- Merchant and admin portals now show notification panels with unread counts and live rows. Their snapshots carry a revision so a response started before a notification/read event cannot erase that newer event.
- Chat notifications now publish the durable notification ID and complete display fields, so the badge and open notification list can update without waiting for a manual visit.
- Validation: API unit suite passed (281 tests), including targeted second-client delivery under one second and bystander isolation; customer notification tests passed (5); customer and courier Flutter analysis passed; merchant and admin TypeScript checks passed.

Next area: **orders and offers**. Subsequent rollout areas remain parcels, social feed/inbox, and admin/operator lists.
## Step 14 result

- Replaced the fixed `Column` in `MerchantScreen` (`apps/customer-mobile/lib/main.dart`) with a `NestedScrollView`: `_CollapsingStoreHeroDelegate` (minExtent 0, maxExtent 322, `ClipRect` + `OverflowBox` + opacity/translate fade) collapses and scrolls away, followed by pinned `_PinnedStoreBarDelegate` bars for the frosted Shop/Posts tab bar and Shop-only category chip row.
- Category chips (`_flatCategoryChips`, `_categoryChip`) show `All`, roots, and inline sub-categories of the selected path with a selected-state highlight; breadcrumbs remain compact and non-pinned. Posts hides category chips and exposes post types via an optional `'Filter posts'` button + `_openPostTypeSheet()` bottom sheet.
- Product catalog uses 2-column `_productGridCard` (large image, favorite, `'Customisable'` badge, stock hint, price, compact action) plus full-width `_serviceCard` (image, duration chip, price, favorite, action); cart, option, favorite, booking, pull-to-refresh, skeleton, and per-category empty states are preserved. Touched widgets use Step 2 `AppSpace`/`AppRadius`/`AppColors`/`AppTextStyles` and `FrostedGlass` tokens for dark mode.
- Added `apps/customer-mobile/test/merchant_screen_test.dart` covering the 360px ≥70% product viewport, collapsing hero, pinned frosted bars, grid vs full-width service cards, Shop-only category chips, post-type filter, and dark mode.
- Validation: `flutter analyze` → `No issues found!`; `flutter test` → 77/77 passed.

# Communities, groups and channels

## Current state (audit, 2026-12-26)

Source of truth: `infrastructure/postgres/migrations/0048_social_network.sql`,
`services/api/src/modules/social/social.service.ts` (`createCommunity`, `joinCommunity`,
`leaveCommunity`, `communityRequests`, `respondCommunityRequest`, `requireCommunityManager`,
`requireCommunityMember`, `requireCommunityReadable`),
`services/api/src/modules/social/social.controller.ts`, and
`apps/customer-mobile/lib/social/social_screen.dart` (`_createCommunity`, `_joinCommunity`,
`_manageCommunityRequests`).

| Question | Answer today |
| --- | --- |
| Who can create a community? | Any authenticated user (`createCommunity` in `social.service.ts`). The caller is inserted as `member_role='owner'`, `status='active'`. At most one optional owning merchant or business account may be attached. Name 2–80 chars, description 1–1200 chars, slug 3–60 lowercase alphanumeric/hyphens, rate-limited to 5 per hour (`CommunityDto` / `@RateLimit` on `POST /api/v1/social/communities`). |
| Who approves joins? | Public communities: join is immediately `active`. Private communities: join inserts `status='pending'`; only the `owner` or a `moderator` (`member_role IN ('owner','moderator')` in `requireCommunityManager`) can call `GET /communities/:id/requests` and `POST /communities/:id/requests/:userId/respond` with `accept`/`decline`. Owners cannot leave (`leaveCommunity` deletes only `member_role <> 'owner'`). |
| How is it governed? | Three coarse roles only (`owner`, `moderator`, `member`) from `social_community_members.member_role`. There are no granular capability permissions, no way to grant or revoke moderator powers, no channel concept, no group messaging rooms, no membership-change or permission-change realtime events, and no backend capability checks beyond `requireCommunityManager`. Customer Flutter screens show create/join/request approval; there is no admin/permission management UI. |

Realtime today: `services/api/src/modules/realtime/realtime.gateway.ts` broadcasts
`social.event` envelopes (posts, comments, likes, follows) to app-mode sockets, with Redis
fan-out and heartbeat, but no sequence numbers, resume buffer, or community/channel rooms.

## Upgraded model (implemented)

Migration `infrastructure/postgres/migrations/0077_community_permissions_and_channels.sql`
adds governance without rewriting the `0048` social tables:

- `social_communities.join_requires_approval` and `rules` add approval policy and community rules.
  Legacy private communities default to approval-required; legacy `moderator` members are
  backfilled with full group grants and promoted to `admin`.
- `community_channels` owns per-community channels (slug, name, description, visibility,
  `owner_user_id`, `boost_count`), restricted to editors for private channels.
- `community_permission_grants` is the single source of truth for group and channel
  capabilities, keyed by `(community_id, user_id, scope_type, scope_key, capability)`.
  `scope_type` is `group` or `channel`; the generated `scope_key` is `'group'` or the
  channel UUID, so uniqueness and foreign keys stay non-nullable and tenant-scoped.
- `community_messages` holds ordered group/channel chat messages (`seq bigserial`),
  attachments (HTTPS URLs), pin state and soft deletion.
- `community_channel_boosts` records one boost per `(channel_id, user_id)` and maintains
  `community_channels.boost_count`.
- `community_events.seq` (`bigserial`) is an ordered, resumable log of membership,
  permission, channel, boost and message changes for the community.

### Permission matrix

Owner authority (user owner, `social:manage` merchant admin, or business owner/admin)
is implicit and cannot be revoked. Channel owners hold every channel capability for
their channel. Delegation follows the Telegram-style rule: to grant or revoke a
capability, the actor must hold `manage_permissions` (group) / `manage_admins`
(channel) **and** hold the capability being delegated.

| Scope | Capabilities |
| --- | --- |
| Group | `edit_info`, `add_members`, `remove_members`, `approve_requests`, `delete_messages`, `pin_messages`, `manage_channels`, `manage_settings`, `manage_permissions` |
| Channel | `edit_channel`, `boost_channel`, `delete_messages`, `pin_messages`, `manage_admins` |

`services/api/src/modules/communities/community-permissions.ts` defines the sets and
`canDelegate` / `canPerform` / `isCapabilityForScope`; `CommunitiesService` enforces
them on every route in `CommunitiesController` (`/api/v1/communities`). Join-request
approval in `SocialService` delegates to `CommunitiesService.assertJoinApprover`, so
only the owner or a delegate holding `approve_requests` can approve joins. All writes
emit audit entries and notifications.

### Ordered realtime and resume

`CommunitiesService.transaction` inserts `community_events` rows inside the same
database transaction as the state change and publishes them to Redis channel
`community:events` after commit. `RealtimeGateway` subscribes to that channel and
maintains one per-client, per-community `CommunityEventOrderedQueue`
(`services/api/src/modules/realtime/community-subscriptions.ts`), a bounded reorder
buffer that emits strictly increasing `seq` values and discards stale or duplicate
events. Clients subscribe with `community.subscribe` or reconnect with
`?communityId=...&sinceSeq=...` on `/api/v1/social/ws`, receiving a
`community.resume` envelope with missed events and a cursor, followed by
`community.event` envelopes. When Redis is unavailable, the gateway polls
`GET /api/v1/communities/:id/events?sinceSeq=...` every 3 seconds as a fallback.
Because `seq` is global per community, both group and channel rooms consume the same
contiguous stream and filter by `channelId` client-side.

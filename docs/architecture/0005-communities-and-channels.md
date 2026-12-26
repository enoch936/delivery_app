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

## Upgraded model (implemented after this section)

See the `0077`+ migrations, `services/api/src/modules/communities`, and
`services/api/src/modules/channels` for the implemented capability model, and the
Sections below for the permission matrix and realtime resume semantics.

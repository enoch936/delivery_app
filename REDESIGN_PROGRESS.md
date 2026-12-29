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
| 11 | Fix the courier alert and driver-mode screen lock | Pending |
| 12 | Audit and improve real-time updates by area | Pending |
| 13 | Correct public post links, sharing, and repost behavior | Pending |
| 14 | Make merchant products and services use a collapsing full-screen layout | Pending |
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

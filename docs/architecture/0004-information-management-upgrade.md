# Information Management Upgrade

## Audit Baseline

The application already has a modular API, user and courier profiles, user avatar upload, customer addresses, merchant organizations and locations, merchant membership permissions, category hierarchies, product attributes and image galleries, order-scoped participant details, and transaction-eligible two-way party reviews.

The main gaps found in the current implementation are:

- Storefront category selection matches only products directly assigned to a category, not products in its descendants.
- Merchant category creation/editing does not consistently manage category imagery and icons; category media is not presented during storefront browsing.
- Category-specific product attributes are stored as JSON but the merchant product editor does not provide a schema-driven form or inherit parent definitions.
- Product cards expose only a primary image and do not provide a product detail/gallery experience or visible specifications.
- Party reviews cover customers, merchants, and couriers; product reviews, review photos, merchant responses, and a moderation workflow are absent.
- Profile and participant foundations exist, but profile-management and role-specific information presentation are not yet consistent across web and Flutter clients.

Existing authorization and transaction checks must remain authoritative. Personal phone numbers, addresses, identity records, and private business documents must not be added to public storefront responses.

## Implementation Phases

1. **Category hierarchy and media**: show category imagery/icons, include descendants when browsing a parent, aggregate counts through the hierarchy, and keep parent changes cycle-safe. Validate with focused tree tests and merchant-web typecheck.
2. **Dynamic product specifications**: inherit category attribute definitions, render typed product fields in merchant create/edit, validate required values on the API, and show safe public specifications.
3. **Product and storefront experience**: complete image gallery and product details, availability/discount presentation, organization information, reviews, and responsive storefront browsing.
4. **Profiles and operational visibility**: close role-specific gaps in customer/courier profile management and order participant information while retaining order assignment and permission checks.
5. **Reviews and reputation**: add product reviews and, where moderation policy is defined, photos, merchant responses, reporting/moderation, and abuse controls without weakening transaction eligibility or duplicate prevention.
6. **Cross-client verification**: API authorization and migration tests, merchant/admin web checks, customer/courier Flutter checks, and release validation against an isolated database branch before deployment.

## Current Progress

- Audit baseline documented; phase 1 is in progress.
- No schema changes or deployment actions are authorized by this plan. Add migrations only when an audited gap cannot be closed with existing schema, and verify them on an isolated database before any shared deployment.
# 0004 Comprehensive Information Upgrade

## Audit baseline

The application already contains many of the requested foundations:

- Customer profiles, email verification, preferences, addresses, account deletion/export, and local avatar upload support.
- Courier profiles, vehicle details, verification documents, availability, location sharing, completed-delivery statistics, and two-way reviews.
- Merchant profiles, locations, staff/role permissions, legal and tax fields, owner information, galleries, documents, closures, and fulfillment settings.
- Nested `product_categories` storage, category attributes, product attributes, discount prices, product option groups, and product image galleries.
- Two-way party reviews, aggregate merchant/courier/customer ratings, order eligibility checks, and role-visible order details.
- Customer and Flutter storefront product detail galleries, search, category filtering, saved addresses, and courier review flows.

## Priority gaps

1. Complete nested-category presentation and descendant filtering in merchant and customer storefront UI.
2. Expose category image/icon fields consistently in merchant category management.
3. Inherit category attribute definitions from parents and present effective attributes on products.
4. Complete secure/optimized product and profile image workflows across web and Flutter.
5. Extend public merchant and courier profiles with review distributions and privacy-safe operational data.
6. Add product review entity/UI moderation and merchant response support.
7. Strengthen RBAC and add end-to-end tests for cross-role information visibility.

## Incremental delivery order

- Phase A: nested catalog and category metadata.
- Phase B: organization and role profile presentation.
- Phase C: product reviews and reputation management.
- Phase D: cross-platform image/upload hardening and pagination.
- Phase E: privacy/authorization integration tests and deployment verification.

This upgrade extends existing modules and migrations; it does not create parallel profile, catalog, review, or storefront systems.

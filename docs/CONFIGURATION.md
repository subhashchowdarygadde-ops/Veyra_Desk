# Tenant configuration: products, categories, subcategories and teams

Status: step 1 of the build is implemented and tested (schema, migration, seeding, validation, ticket snapshots). The administration screens (including organisation overrides, sections 3c and 3d), searchable paged lists and the configuration audit are built. Assignment rules on the screen, and field settings, are **not built yet** (section 7).

## 1. Current-to-proposed mapping

| Before | After | Notes |
|---|---|---|
| `server/lib/domain.js` `PRODUCTS`, `CATEGORIES` constants | Table `tenant_products`, `tenant_categories` (per tenant, editable) | Constants removed. New tenants start empty (see §3). |
| `D.TEAMS` constant (5 names) and `rbac.js` `TEAMS` (4 keys) | Table `teams` with `tenant_id`, unique per tenant on key and name | Five starting teams per tenant, including Technical (see §6). |
| `teams` unique on `key` across all tenants | Unique on `(tenant_id, key)` and `(tenant_id, name)` | Rebuilt in place, same ids. |
| — | `tenant_subcategories` (per tenant, under a category) | Starts empty. |
| — | `product_categories` (product ↔ category per tenant) | Starts with every product offering every category. |
| `issues.product`, `issues.category`, `issues.responsible_team` (text) | Kept as name snapshots, unchanged | Never rewritten by a configuration change. |
| — | `issues.product_id`, `issues.category_id`, `issues.subcategory_id`, `issues.subcategory` | Reference to the record the ticket was raised with. |
| `issues.responsible_team_id` | Unchanged column; now resolved within the ticket's tenant | Was a global name lookup. |
| `/api/meta` products, categories, teams | Read from the signed-in person's tenant (active records only) | Same response shape, so the New Issue form needed no change. |

## 2. Rules enforced

- Every configuration record belongs to one tenant (`tenant_id`). Names are unique per tenant, case-insensitively.
- `product_categories` uses composite keys `(tenant_id, id)`, so a link to another tenant's product or category is refused by the database (tested).
- A ticket's product, category and subcategory must belong to the ticket's tenant (triggers, tested).
- A team membership or team manager row must be a team of a tenant the person belongs to (triggers, tested).
- Records are archived by setting `active = 0`. A record that a ticket references cannot be deleted (foreign key, tested).
- Renaming or deactivating a record does not change any ticket's name snapshot or reference (tested).
- New tickets are validated against the tenant's active products, categories and teams, and the category must be offered for the chosen product (tested).

## 3. Seeding (neutral)

- **A new tenant starts empty.** It has no products, categories, subcategories, teams, assignment rules or field overrides. Its administrator creates them (tested in `tests/data/onboarding.test.js`).
- Start-up never restores or recreates a renamed, deactivated or removed record, and never creates configuration (tested).
- **The legacy pilot is the only exception, and it is never automatic.** The pilot's starter configuration (`server/db/legacy/pilot.js`) is written only by the operator command in `docs/DEPLOYMENT.md`, once per tenant, with explicit authorisation and a backup first. It is never used for any other tenant.
- **The demo workspace** (`npm run seed`) creates its own sample catalogue in `server/seed.js`. It is never copied into a production tenant.
- Provisioning: `server/services/tenant-provisioning.js` creates an empty tenant. No platform route creates tenants yet.

## 3a. Administrator configuration (API)

Administrators write configuration through `/api/config/*` (see `docs/API_DOCUMENTATION.md`): teams, products, categories, subcategories, product-to-category links and assignment rules. The rules are in `server/services/catalogue-admin.js`. Every write is tenant-scoped, validated, and recorded in `configuration_audit`. A duplicate name is refused with 409. A rule needs a product, a category or both. Only the administrator may write; team leads and staff are refused.

### 3b. Rename, deactivate and offers (D)

- `PATCH /api/config/teams|products|categories|subcategories/:id` with `{ name }`, `{ active }` or both. Records are never deleted.
- **Rename** keeps the record's key, so assignment rules and links keep working. Tickets keep the name they were raised with (historical snapshot).
- **Deactivate** hides a record from new tickets; existing tickets keep it. Reactivate restores it. A team that still owns open tickets cannot be deactivated (409, with the count); reassign those tickets first. Subcategories under an inactive category are hidden.
- `PUT /api/config/product-categories` with `{ productId, categoryId, offered }` switches a product's offer of a category on or off. The link row is kept, so history is never lost.
- Only tenant default records can be changed here. An organisation-specific record is not found by these routes, and another tenant's record is not found either.
- The administration screen is the **Configuration** tab (`public/pages/configuration.js`): add, rename, deactivate and reactivate teams, products, categories and subcategories, and tick the categories each product offers.

Assignment rules on the screen are not built yet (the API exists). Organisation overrides are authored in section 3c.

## 3c. Organisation overrides (sparse)

Tenant defaults are the source of truth. An organisation stores only what it changes, and everything else inherits.

- **Storage.** `configuration_overrides` holds one row per organisation and tenant record, with a name and/or an active state. A NULL field inherits. Each product-category pair an organisation changes is one `product_categories` row with that organisation. Team availability uses `organisation_settings.restrict_teams` and `organisation_team_access`.
- **Resolution.** All reads go through `server/services/config-resolution.js`: an organisation's override first, then the tenant default. Ticket checks and the New Issue options use the same result (`configuration.js`, `effectiveCatalogue`).
- **Restore.** Restoring a default deletes only that organisation's row or pair. It does not change the tenant record, a ticket, a comment, an attachment or any history row. Each restore is recorded in `configuration_audit` with the organisation, the previous override and the administrator. Restores need `confirm: true`.
- **Subcategory moves.** A subcategory moves under another category in place: it keeps its id, so existing tickets still point at it, and each ticket keeps the category it was raised with. A move is refused while any organisation overrides that subcategory; the answer names those organisations and `GET /api/config/subcategories/:id/move-blockers` lists them. Once the overrides are restored, the move can be retried. Moves are recorded in `subcategory_moves` and `configuration_audit`, and need `confirm: true`.
- **Isolation.** Every override route checks that the organisation belongs to the caller's tenant and that the record is a tenant default of that tenant. The database triggers refuse an override of another tenant's record.
- **Who may change them.** Tenant administrators, for organisations of their tenant.

Routes: `GET /api/config/organisations/:orgId/effective`, `PUT|POST /api/config/organisations/:orgId/overrides/:entity/:id[/restore]`, `PUT|POST /api/config/organisations/:orgId/product-categories[/restore]`, `PUT|POST /api/config/organisations/:orgId/team-availability[/restore]`, `GET /api/config/subcategories/:id/move-blockers` and `POST /api/config/subcategories/:id/move`.

### 3d. Configuration screens and lists

- **Scope.** The Configuration tab starts on the tenant defaults. Choosing an organisation (searchable, paged list with the number of settings it changes) switches every tab to that organisation. A banner names the scope on every screen: "Tenant defaults" or "Organisation: <name>". Organisation edits are overrides; restoring one removes only that organisation's setting.
- **Tabs.** Products, Categories, Subcategories and Teams. Each row shows Active or Deactivated and, in an organisation scope, Overridden or Inherited. Products and categories open a panel listing the other side of the pairs (categories a product offers, or products offering a category), searchable and paged. A subcategory can be moved; the Move panel names any organisation that blocks it, with a link to review that organisation.
- **Teams.** In an organisation scope a team is made available or unavailable for that organisation only; "Restore tenant default availability" removes that organisation's team list. Membership is tenant-wide: people are added by searching for them and removed from the team, and only tenant defaults offer those actions.
- **Lists.** Search, status filters and paging run on the server over the complete dataset, before paging. Page sizes are 25 (default), 50 and 100. Filters: active, deactivated, overridden here, inherited (organisation scope only). Subcategories can be listed for one category or the whole tenant.
- **Who may use them.** `server/auth/configuration-access.js` is the one place that decides this. A tenant administrator may view and change configuration for any organisation of their own tenant; no per-organisation restriction applies to this function. Lead, staff and client users are refused, and another tenant's organisation is not found. Ordinary organisation users never receive this by default. The same module is where finer-grained permissions would be added.
- **Routes.** `GET /api/config/organisations`, `GET /api/config/lists/:kind` (kind: products, categories, subcategories, teams; query: orgId, q, status, parentId, forProduct, forCategory, page, pageSize), `PUT /api/config/organisations/:orgId/teams/:teamId` (body: available), and `GET /api/config/teams/:id/members` (now paged and searchable, with `team`, `items`, `total`, `page`, `pageCount`).
- **Limits.** Lists are built per request from the complete tenant configuration in memory. That is fine at the current catalogue sizes; a very large catalogue would need the lists to be pushed into SQL. The category and parent pickers show up to 100 active categories.

Tests: `tests/api/configuration-access.test.js` (permissions, cross-tenant, paging, filters, team availability) and `tests/ui/configuration.check.js` (browser).

## 4. Migration (already applied to a copy of the live pre-tenancy database)

Verified on a copy of the backup taken before the tenancy work:
- Teams rebuilt with the same ids, keys and names; all 5 memberships and all 18 ticket team ids preserved; 0 foreign-key violations.
- All 18 tickets linked to a product and a category by name.
- B-One has 5 teams (including Technical), 8 products, 8 categories and 64 product-category links, written by the explicit legacy pilot seed (see `docs/DEPLOYMENT.md`; tested on temporary databases).

The teams rebuild runs with foreign-key checks off, inside one transaction, and it refuses to finish if any reference is broken. The ticket team triggers are dropped inside that transaction and recreated afterwards, because SQLite refuses to rename a table that a trigger still refers to (found during this migration test).

## 5. Tests

`tests/data/catalogue.test.js` (13 tests), with `tests/data/onboarding.test.js` (11) and `tests/api/configuration.test.js` (6): tenant separation, idempotent seeding, team isolation, cross-tenant refusals, historical snapshots after rename, deactivate and delete attempts, the rename-not-resurrected rule, validation against tenant lists, and ticket display after configuration changes.

`tests/api/configuration-management.test.js` (12 tests): rename and its key, duplicate and blank names, ticket team links surviving a rename and a restart, assignment rules after renames, deactivation rules, offers, organisation and cross-tenant records not reachable, administrator-only writes, and the audit trail. `tests/ui/configuration.check.js` drives the Configuration tab in Edge (8 checks).

## 6. Changes to existing behaviour (please review)

- **Technical is now a real team** for the pilot tenant, which had four teams before and the Technical name had no team row. New tenants no longer receive it; a team exists only when an administrator creates it. Team-scoped visibility only changes for people who belong to that team, and no one does yet.
- **Team names are validated against the tenant's teams**, not the fixed list.
- **A ticket's team link survives a team rename.** Before D, the ticket team triggers and the start-up repair matched `issues.responsible_team` to a team by name on every save and every start, so a rename would have cleared the link. Now the link (`responsible_team_id`) is kept whenever the text no longer matches a team; only an unassigned ticket (NULL text) clears it. The one test that asserted the old rule (`tests/data/permissions-shadow.test.js`) was updated to the new rule and now also checks that unassigned clears the link.

## 7. Not built yet, and decisions needed

1. **Per-client scope.** Your brief asks for configuration per client organisation. The decisions so far make it per tenant. B-One's clients (for example Northbridge, Halden) are organisations inside one tenant, so today they would share one product list. Confirm whether configuration should be per organisation (a nullable `organisation_id` on each record, falling back to the tenant), or per tenant only.
2. **Administration screens** are built for the four record kinds, with server-side search and paging (see 3d).
3. **Assignment rules** (product and category → team) and the automatic suggestion on New Issue, with an unassigned state when no rule matches and manual override for authorised users.
4. **Field visibility and mandatory settings.**
5. **Configuration audit history** (each change recorded in `audit_log`).
6. **Subcategory** on New Issue and on tickets (the column exists; no screen or API yet).

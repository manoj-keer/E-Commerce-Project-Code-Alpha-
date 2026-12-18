# Database Migration Guide

Repository layout: `database/migrations/*.up.sql` + matching `*.down.sql`,
executed by `backend/src/config/migrator.js` (CLI: `backend/src/utils/migrate-cli.js`).
State lives in `schema_migrations` (version, name, SHA-256 checksum, applied_at).

## Commands

```bash
npm run migrate:status    # applied + pending, verifies checksums
npm run migrate:up        # apply pending UP scripts (each in a transaction)
npm run migrate:rollback  # roll back the latest applied migration
```

Environment required: `DATABASE_URL` (plus app secrets ≥ 32 chars because the
CLI boots the validated env). Production rollback additionally requires
`ALLOW_PRODUCTION_ROLLBACK=true`.

## Version List (current: 013)

| # | Version | Purpose |
|---|---|---|
| 001 | `initial_schema` | 11 core tables, `safe_users_view`, triggers, indexes |
| 002 | `auth_sessions` | refresh sessions, rotation/reuse detection, revocation CHECK |
| 003 | `catalog_and_inventory` | catalog admin columns, stock fields |
| 004 | `cart_price_tracking` | cart price snapshots |
| 005 | `checkout_and_order_management` | order/idempotency/cancellation columns, coupon linkage |
| 006 | `admin_audit_and_analytics` | `admin_audit_logs` + analytics helpers |
| 007 | `idempotency_and_inventory_ledger` | `inventory_history` ledger |
| 008 | `trigram_search_index` | `pg_trgm` GIN search indexes |
| 009 | `coupons_system` | per-user limits, restriction arrays, `coupon_redemptions` ledger |
| 010 | `reviews_moderation` | moderation status/note/moderated_at + verified purchase |
| 011 | `rate_limit_store` | `rate_limit_counters` (scope, sha256 key_hash, atomic windows) |
| 012 | `audit_entity_types` | audit CHECK += `COUPON`, `REVIEW` |
| 013 | `auth_password_changed_reason` | revocation CHECK += `PASSWORD_CHANGED` |

`database/schema.sql` mirrors the migrated state (001–013 combined).

## Rules

1. **Never edit an applied migration** — checksum verification will fail and
   block startup checks. Add a new numbered pair instead.
2. UP scripts must be transactional and idempotent-safe where practical
   (`IF NOT EXISTS`, `DROP CONSTRAINT IF EXISTS` before re-ADD).
3. DOWN scripts must restore the prior state without data loss; when a CHECK
   tightens, remap offending rows first (see `013…down.sql`).
4. No credentials or environment-specific values inside SQL files.
5. PG15+/18 and Neon compatible: standard DDL only, `gen_random_uuid()`,
   no `CREATE EXTENSION` beyond what008 assumes already available (`pg_trgm`
   is built into Neon).

## Fresh Environment (dev/test)

```bash
DATABASE_URL=… npm run migrate:up
DATABASE_URL=… npm run migrate:status   # expect appliedCount =13, pendingCount =0
```

Both `codealpha_dev` and `codealpha_test` currently report
`13 applied / 0 pending`, `currentVersion: 013_auth_password_changed_reason`.

## Production Order

Run migrations **before** the first application boot (Render predeploy step):
`npm ci && npm run build && npm run migrate:up` → start `npm start`.
The app itself never auto-migrates in production.

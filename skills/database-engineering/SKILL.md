---
name: database-engineering
description: Use for schema changes, backfills, transaction isolation, query plans or index selection. Distinguish production observations from isolated rehearsals. Not for service handler wiring; use backend-engineering.
---

# Database Engineering

Identify the engine, version, migration runner and transaction mode. Inspect the actual schema, constraints, tenant keys, writer versions, row counts, representative query parameters and observed contention. Use an authorized database inspector. Without access, mark estimates and derive a rehearsal from migrations and fixtures.

## Choose the investigation

- **A slow read** — separate pool wait, lock wait, query execution and transfer. Compare a common and a rare parameter. For PostgreSQL, read [plan and index checks](references/postgres-plans.md) before proposing an index.
- **An online migration** — map old and new readers, writers, background jobs and replicas. Decide which value wins during mixed versions. Read [the staged rollout](references/postgres-rollout.md) for required fields on large PostgreSQL tables.
- **A conflicting write** — describe the invariant with a two-session schedule. For one row, test a conditional update and check affected rows. For uniqueness, use an appropriately scoped constraint. For a rule over multiple rows, check whether disjoint writes can both commit after reading the same snapshot.

## Verify recovery

Exercise the competing writes in an isolated database, and run [the SQL migration probe](scripts/check-migrations.mjs) on `.sql` files to catch blocking indexes, unbounded DML, or unsafe NOT NULL additions. Keep locks short and acquire shared resources in consistent order. On a retryable serialization failure, retry the whole transaction within a bound. Account for external effects before any replay.

Report plans, invariant checks, compatibility window, observed lock time, rollback or forward-repair point and untested scale. Pause the rollout on broken invariants or breached operating limits.

Route migration/query verification to `testing-engineering` and slow-query regressions to `performance-engineering` or `diagnosing-bugs`.

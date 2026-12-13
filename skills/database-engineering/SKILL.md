---
name: database-engineering
description: Use when changing schemas, backfilling data or adjusting transaction and isolation behavior.
---

# Database Engineering

1. Inspect the live schema when authorized, migration history, row counts, access paths and old and new writers. Identify uniqueness, nullability and tenant constraints before changing data.

2. Prefer an expand, migrate and contract sequence for mixed deployments. Define a restartable backfill with stable keys, bounded batches, progress checkpoints and an end-state reconciliation query.

3. Exercise concurrent writes, partial failure, retry and lock duration on an isolated representative database. Verify plans for the real query shape. An execution plan that runs a write still has effects.

4. Check old reader compatibility and compare counts and invariants after migration. Identify when rollback requires forward repair or backup restoration. Separate rehearsal results from production status.

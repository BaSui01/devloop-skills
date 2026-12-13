# Add a required field to a busy PostgreSQL table

Suppose 20 million orders need a required `region`. New orders know the region. Historical rows must derive it from an immutable snapshot. Decide how to handle missing or ambiguous history before a production rollout. An invented default can hide data loss.

## Choose the path

- If one constant is genuinely correct for all rows, verify the exact server version and expression. PostgreSQL 11+ can add a column with a non-volatile default without rewriting every row. Rehearse lock acquisition even on that path. A volatile default may rewrite the table.
- For per-row values, add a nullable column first. Make readers tolerate old records. Deploy writers that supply the value on every applicable path, including imports and delayed jobs. Keep the old representation readable throughout the rollback window.

## Rehearse under competing writes

1. Measure lock waits, normal write latency, replication lag and available disk. Set bounded lock and statement timeouts appropriate to the maintenance window. Separate brief DDL transactions from long backfill work. If blocked, inspect the blocker and reschedule within budget.
2. For a unique, increasing ID, capture a high-water mark and process ordered key ranges up to it. In each short transaction, update rows still missing the field. Include tenant keys in joins. Persist the checkpoint with the batch commit or safely repeat the last batch on restart. Record unmatched rows separately.
3. Pause if observed lag or write latency breaches the agreed budget. Adjust batch size from measurements. Crash the rehearsal after a committed batch and before a checkpoint, then restart. Verify that an application write during replay wins. A skipped locked row or a late commit behind the cursor needs another pass.
4. After legacy writers drain, reconcile across **all** rows, including those beyond the mark. Check both missing and incorrect values per tenant. Compare an independently calculated sample. Rows remaining after a pass require investigation.

## Enforce the rule

Run these as separate migration stages against an isolated fixture. Choose a server version that supports the intended optimization.

```sql
ALTER TABLE orders ADD CONSTRAINT orders_region_present
  CHECK (region IS NOT NULL) NOT VALID;
ALTER TABLE orders VALIDATE CONSTRAINT orders_region_present;
ALTER TABLE orders ALTER COLUMN region SET NOT NULL;
ALTER TABLE orders DROP CONSTRAINT orders_region_present;
```

The check applies immediately to new and updated rows. A legacy null row can fail even an unrelated update. Validate in a separate transaction so the initial lock is released. Keep the validated check through SET NOT NULL on versions that can use it to skip another scan. Reconcile once more and exercise insert, update and restore paths.

Before enforcement, rolling back the application can leave the additive column intact. After enforcement, a writer that omits the field may fail. Test a compatible rollback binary or prepare a forward repair. Record the last safe binary and the exact preconditions for removing old read logic.

Sources include [PostgreSQL ALTER TABLE](https://www.postgresql.org/docs/current/sql-altertable.html) and [Supabase Postgres Best Practices](https://skills.sh/supabase/agent-skills/supabase-postgres-best-practices). Check the deployed major version's manual.

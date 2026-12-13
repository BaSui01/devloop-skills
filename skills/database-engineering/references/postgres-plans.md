# Read a PostgreSQL plan against a workload

Take the actual query shape including ordering, limit and tenant predicate. For a list filtered by tenant and state and sorted by newest first, a candidate B-tree is `(tenant_id, state, created_at DESC, id DESC)`. The ID breaks timestamp ties. A list across all states may need a different order. Check existing prefix overlap and write amplification first.

1. Start with plain EXPLAIN. Use ANALYZE and BUFFERS on safe, representative queries in an isolated run. ANALYZE executes the statement, including write effects.
2. Find the first large estimated/actual row mismatch. Check distribution, correlated columns, stale statistics and prepared plan parameters before attributing cost to a scan.
3. Read per-loop rows alongside loop count. A cheap inner lookup repeated many times can dominate. Parent timings include children. Inspect rows discarded, sort spill, index conditions versus filters and buffer reads.
4. Compare selective and broad cases on comparable warm caches. A sequential scan can be appropriate for a small table or a broad result. Verify deterministic pagination across equal timestamps and the effect on write latency.

For a partial index, confirm that the planner can prove the query predicate implies the index condition. For concurrent builds, check runner transaction wrapping, invalid indexes after interruption and maintenance capacity. Separate build failure from runtime plan selection.

See [Supabase Postgres Best Practices](https://skills.sh/supabase/agent-skills/supabase-postgres-best-practices) on multicolumn indexes, short transactions and plan inspection.

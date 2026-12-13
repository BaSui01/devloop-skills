# Go service review

## Audit an interrupted write

For a reservation, the handler delegates to a service that inserts the reservation and a dispatch intent. If the second insert uses the pool while the first uses a transaction, a rollback can still publish the intent. Trace the concrete receiver on every statement, including generated queries.

1. Propagate the request context and a bounded deadline through the actual storage and upstream calls. Release derived timers. Start one transaction at the owning operation and arrange rollback on early exit.
2. Keep reads and writes that establish the invariant on the same transaction handle. Check affected rows and the commit result. Distinguish a known rejection from an ambiguous transport error during commit.
3. On ambiguous completion, look up the operation through a fresh authorized read using its original identity. If unresolved, use the established pending or reconciliation path. A fresh idempotency key can produce a second charge.
4. Wrap the cause with operation context and %w when callers need to match it. Use errors.Is or errors.As at the translation boundary. Check cancellation, deadline, conflict and missing records separately. Return stable public errors and keep internal details in controlled logs.

## Check the work that may outlive the handler

Bound fan-out before launching workers. During a blocked channel send or receive, provide a cancellation path. Assign closing to the producer responsible for all sends. After the first error, stop new work and join started workers. For durable follow-up, persist a job instead of detaching a request goroutine.

With a fixture, cancel while a worker waits for a result consumer. Require all workers to return and any open transaction to release its connection. Cancel again around commit and replay the key. Assert at most one accepted reservation and intent. Run the affected Go tests uncached, repeat contention cases under the race detector when supported, and check gofmt and go vet. A clean race run covers only exercised interleavings.

Community practice — [ECC Go patterns](https://github.com/affaan-m/ecc/blob/main/skills/golang-patterns/SKILL.md) covers error wrapping, interfaces and bounded concurrency.

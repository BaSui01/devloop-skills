# Request dependencies and stale results

## Draw the data dependencies

Suppose a workspace must be resolved and access confirmed before orders and quotas may be read. Order details require the order ID. Put the authorization boundary first. Start permitted sibling reads together. Start details as soon as orders resolve, even if quota is slow.

```ts
const scope = await resolveWorkspace(route, signal)
const orders = listOrders(scope, signal)
const [rows, quota, detail] = await Promise.all([
  orders,
  readQuota(scope, signal),
  orders.then(rows => rows.length ? readOrder(scope, rows[0].id, signal) : null),
])
```

Use this shape only if the screen needs all three results. If quota is optional, render its pending/error state independently so it cannot blank the orders. A rejected promise does not cancel its siblings. Propagate the route's signal and bound fan-out on unbounded lists. Prefer a batch endpoint for many IDs.

## Check who can still publish a result

- Include account, permission scope, normalized query, sort and cursor in the cache identity when they change the response. Keep secrets out of keys. Invalidate affected list and detail entries on success.
- Cancel obsolete work when parameters change. If cancellation can race decoding or a client ignores it, guard every late update, including error and loading cleanup, against the current request identity.
- Reproduce A → B → A. Resolve the first A last. Matching only the search string lets its stale result win. Check that leaving an account also clears any retained placeholder data.
- For search input, update the visible draft immediately. Defer committing the query during IME composition, clear pending debounce work, commit the finished value once and test Enter used to select a candidate.

## Inspect what the browser downloads

Compare the production route manifest and waterfall before and after changing imports. Check package exports, shared chunks and side effects before bypassing a barrel. Defer an optional chart behind its actual trigger with a sized fallback and error recovery. Avoid deferring the initial route's critical image or controls. Verify a cold start, first open and revisit. Keep request-specific SSR data out of process-wide mutable caches.

Further reading — [Vercel React Best Practices](https://skills.sh/vercel-labs/agent-skills/vercel-react-best-practices) on partial dependencies, client caches and conditional bundles.

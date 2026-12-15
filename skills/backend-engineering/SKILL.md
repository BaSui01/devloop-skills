---
name: backend-engineering
description: Use when implementing or reviewing Go services or Java Spring Boot handlers, transactions, retries, worker lifetimes and typed errors. For database-only tuning use database-engineering.
allowed-tools:
  - filesystem-read
  - filesystem-replace_edit
  - filesystem-write
  - grep-search
  - grep-find
  - lsp-diagnostics
  - terminal-execute
---

# Backend Engineering

Trace one request from route or consumer registration through validation, authenticated scope, application service and durable effects to the response. Identify the owning module and contract. Keep transport mapping at the edge. Reuse the public client or port across modules. Keep domain decisions independent of transport and persistence frameworks.

## Design the write before wiring it

Write down the operation identity, resources that must change together and the first externally visible effect. Separate an instant from a business-local date. Follow the domain's currency precision and rounding rules.

| Failure window | Protection | Rehearsal |
| --- | --- | --- |
| Two requests read the same version | One conditional write or lock covering the invariant | Release both after the read. Check the losing request and final state. |
| The database commits but the reply is lost | Persist the result under a stable key scoped to the principal and operation | Replay identical input and reject key reuse with different input. |
| Work is committed but the broker is down | Commit a durable dispatch intent with the state change | Restart dispatch and verify duplicate delivery has one logical effect. |
| A worker loses its lease mid-call | Fence completion with the current ownership token and reconcile remote effects | Deliver the old result after a replacement claims the job. |

For a partial external success, identify the provider's lookup or idempotency contract before retrying. Keep irreversible calls outside automatic database retry loops. Do not infer rollback from a client timeout.

## Follow the active runtime

- **Go** — use [request lifetimes and storage boundaries](references/go-services.md) for cancellation, transaction handles, goroutines and typed errors.
- **Spring Boot** — use [transaction and exception boundaries](references/spring-services.md) for proxies, rollback rules, flush timing and asynchronous work.
- **Static probe** — run [the Go/Java backend probe](scripts/probe-backend.mjs) on target directories to catch interpolated SQL, unclosed rows, detached request contexts, and private `@Transactional` traps.
- **Node.js / TypeScript** — delegate to `nodejs-typescript-engineering` for ESM boundaries, SQLite transactions, and subprocess safety.
- **Python** — delegate to `python-engineering` for FastAPI async boundaries, Pydantic validation, `uv`/venv hygiene, and `pytest` suites.

Exercise the real handler and storage adapter in isolation. Check accepted, invalid, wrong-tenant, repeated and interrupted operations where applicable. Verify actual response shape and persisted effects, including events on rejection. Redact sensitive fields. Report the controlling invariant, observed results and remaining unknowns for clients, SDKs and external services.

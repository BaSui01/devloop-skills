---
name: backend-engineering
description: Use when designing, implementing, or reviewing Go or Java (Spring Boot) backend services to enforce clean module boundaries, safe transactions, idempotency, structured error handling, and concurrency safety.
enable: true
allowed-tools:
  - filesystem-read
  - filesystem-replace_edit
  - filesystem-write
  - grep-search
  - grep-find
  - lsp-diagnostics
  - terminal-execute
---

# Backend Engineering (Go & Java)

Goal: build reliable, maintainable modular-monolith and microservice backends in Go and Java with explicit boundaries, safe persistence, and reproducible verification.

Check the actual route and the owning module’s conventions first. Use `business-understanding` for state transitions, tenant rules or contract changes. Verify affected SDK, MCP and UI consumers where present.

## 1. Module & Layer Boundaries

- Keep HTTP/gRPC transport handlers thin: parse, validate external input, enforce auth/tenant scope, delegate to application/domain use cases, and map typed errors to responses.
- Keep domain logic independent of framework/ORM specifics; cross-module collaboration goes through explicit use-case or port boundaries, never by reaching into another module's private tables or infrastructure internals.
- Avoid speculative abstractions (empty factories/interfaces) unless there is a real dependency boundary or multiple implementations.

## 2. Data Consistency, Transactions & Idempotency

- Wrap multi-step state mutations in an explicit transaction / unit-of-work boundary; never leave partial writes on error.
- Protect state transitions against races with optimistic concurrency (`revision` / `version` CAS) or row-level locks (`FOR UPDATE`) where contention exists.
- Guard side-effecting mutating endpoints and async jobs with idempotency keys, outbox patterns, or lease fencing tokens.
- Store timestamps in UTC (`TIMESTAMPTZ`) and convert to display timezones explicitly at the boundary.

## 3. Error Handling, Security & Observability

- Never swallow errors (`_ = err` without justification) or return fake success on degraded fallbacks.
- **Go**: wrap errors with context (`fmt.Errorf("...: %w", err)`), check sentinel/typed errors with `errors.Is` / `errors.As`, and propagate `context.Context` for cancellation and tracing.
- **Java / Spring Boot**: use explicit exception hierarchies mapped at `@RestControllerAdvice`, constructor injection, and bounded `@Transactional` scopes.
- Redact secrets, tokens, cookies, and sensitive user payloads from logs and error responses.

## 4. Verification Gate

- **Go**: run `gofmt` check, `go vet ./...`, project architecture/lint guards, and targeted `go test -count=1` (with `-race` for concurrent code).
- **Java**: run `./mvnw test` / `./gradlew test` and compile/lint checks for affected modules.
- Verify real HTTP/DB behavior and failure boundaries, not compilation alone.

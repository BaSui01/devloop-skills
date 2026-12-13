---
name: business-understanding
description: Use when changing business workflows, access rules, state transitions or API behavior. Trace actors, invariants and failure cases from source and tests before implementation. Skip for purely visual changes.
---

# Business Understanding

Check `devloop-skills memory search "domain term"` for prior decisions. Trace `devloop-skills impact path/to/contract` back to actual consumers and verify rejection paths in runtime checks.

Read relevant entries in `.agents/knowledge/business-domain.md`, `glossary.md` and `api-contracts.md` under the same directory. Treat extracted names as leads. Check current product decisions, contract definitions, route bindings, enforcement code and tests before inferring policy.

1. Name the actor, resource owner, tenant scope, preconditions, transition, persisted effects and observable response. Distinguish identical terms with different meanings across modules.
2. Walk one accepted and one rejected request through transport, authorization, service and storage. Inspect existing validation, transaction or concurrency controls, retries, idempotency, event delivery and client error handling where relevant. A hidden button does not prove a server-side permission rule.
3. Derive a short acceptance matrix with starting state, actor, action, expected result, unchanged data on rejection and evidence path. Include cross-tenant denial, repeated requests and stale writes when applicable. Use isolated fixtures for mutations.
4. Compare the intended change with API, SDK, shared type, job and UI consumers. Identify backward compatibility constraints. Ask through `grilling` only when an unresolved policy decision affects the outcome. Preserve existing behavior elsewhere.

Report confirmed rules with source locations, conflicting evidence, unverified assumptions and the tests that distinguish the cases. Keep sensitive payloads and private identities out of shared notes.

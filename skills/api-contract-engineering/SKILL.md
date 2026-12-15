---
name: api-contract-engineering
description: Use when a wire format, public API, event schema or generated SDK changes across consumers. Verify mixed versions and specify rollout order. Not for internal-only refactoring; use refactoring instead.
---

# API Contract Engineering

Locate the actual handler or event publisher, source of truth for generation and deployed consumers. Use `devloop-skills contracts` as an index. Trace serialization, validation, permissions and error mapping. Include mobile clients, queued events and independently deployed jobs where applicable.

## Predict which version pair can fail

| Proposed change | Pair at risk | Exercise |
| --- | --- | --- |
| Optional response field | New server, strict old decoder | Deserialize the real payload using the previous client |
| Required input field | Old client, new server | Send the previous request without the field and verify the documented default or versioned rejection |
| New enum member | New producer, old consumer | Decode the value and enter the consuming switch or display path |
| New pagination cursor | Client holding a previous cursor | Resume across deployment and verify ordering for tied keys |

Check both mixed directions, both matching versions and rejection paths. Distinguish absent, null and empty values. Pin retry behavior, status, error code and side effects alongside the schema.

For a rename from `total` to `totalCents`, verify units and rounding first. If old clients tolerate extra fields, add the alias from the same calculation and test a new client falling back to the old response, including zero. If strict decoders reject the alias, migrate readers first or version the endpoint. Delay removal until supported readers and retained events have moved.

Update the authoritative definition and regenerate with pinned tools. Inspect unrelated diff noise. Report the failing pair, migration sequence, verification commands and removal condition. Mark any unavailable consumer as unverified.

Read [the contract checklist](references/checklist.md) when planning expand-migrate-contract rollouts or verifying mixed-version compatibility, and use [the contract diff probe](scripts/check-contract-diff.mjs) to detect breaking changes between contract manifests. Route schema/compatibility tests to `testing-engineering` and regressions to `diagnosing-bugs`.

Related practice — [ECC API Design](https://github.com/affaan-m/ecc/blob/main/skills/api-design/SKILL.md) on versioning, error responses and pagination.

---
name: requirement-tracing
description: Use when several acceptance criteria need implementation and verification evidence, or when auditing a completion claim. Preserve explicit exclusions and distinguish blocked from failed checks. Not for defining initial feature scope; use product-understanding.
---

# Requirement Tracing

Split compound requests into observable outcomes. Give each one an ID, a source in the request or contract and an owner in the implementation. Keep exclusions as constraints. Resolve ambiguous product intent before treating one interpretation as accepted.

## Map each claim to a discriminating check

For “export only selected rows and exclude restricted fields”, seed 84 matches with 3 selected and a known synthetic value in a restricted column.

| ID | Owner | Evidence | Insufficient proof |
| --- | --- | --- | --- |
| R1 selection | Selection state and export query | Parse the generated file and compare exact selected IDs and multiplicity | Three rows without matching identities |
| R2 projection | Export serializer | Check the allowed header set and absence of the restricted value | Column hidden in the UI |
| R3 access, if required by policy | Download handler | Another scope receives the expected denial and no file | Disabled download button |

Keep the smallest useful matrix. Include a status and evidence location for each row. A failed check contradicts a claim. A blocked check leaves it open. A valid earlier run can become stale when the serializer, query or fixture changes.

## Use tracked tasks when applicable

For a new tracked task, pass one `--accept` per outcome to `devloop-skills task start`. Use `--require` for actual artifacts. For existing work read `devloop-skills task status` and preserve the original scope. Keep a read-only audit in the report.

Inspect required files before attaching them with `devloop-skills task receipt <id> --evidence <path>`. Supply the completion observations in criterion order using repeated `--evidence` values. Recheck affected rows after the last edit and leave missing evidence explicit.

Read [the requirement tracing checklist](references/checklist.md) before final sign-off. Route missing test proof to `testing-engineering` and unfinished handoffs to `handoff`.

See [Spec-Driven Development](https://github.com/addyosmani/agent-skills/blob/main/skills/spec-driven-development/SKILL.md) for mapping objectives and constraints to verification.

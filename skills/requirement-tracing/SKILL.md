---
name: requirement-tracing
description: Use when a task spans several acceptance criteria or a completion claim needs an evidence audit.
---

# Requirement Tracing

1. Split compound requests into observable outcomes. Preserve explicit constraints and exclusions. Give each outcome a stable ID and note which user statement or contract establishes it.

2. For new tracked tasks pass repeatable `--accept` criteria to `devloop-skills task start`. Use `--require` for named artifacts. For existing tasks read `task status` and maintain any additional mapping alongside the original scope.

3. Trace each ID to the owning implementation and a check of its effect. For an export, inspect downloaded content and access restrictions. A visible button only proves rendering.

4. After passing checks attach required artifacts with `task receipt <id> --evidence <path>`. Recheck affected rows after edits. Supply observations in criterion order at completion and keep missing or contradicted evidence visibly open.

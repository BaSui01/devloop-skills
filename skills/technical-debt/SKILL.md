---
name: technical-debt
description: Use when prioritizing maintenance work or investigating long-term architecture drift.
---

# Technical Debt

1. Choose a history window and compare similar modules. Exclude generated files, bulk formatting and vendored changes. Account for moves when counting repeat edits.

2. Combine change frequency with verified defects, ownership churn, dependency impact, delivery delays and missing tests. Check sample commits before treating a keyword match as a defect.

3. Rank candidates by expected impact, confidence and effort. Preserve separate severity and frequency signals so infrequent high-impact failures stay visible. Explain uncertain estimates.

4. For each priority item propose the smallest reversible improvement, responsible boundary and a measurable follow-up such as fewer repeat fixes per change. Keep unrelated cleanup outside the current task.

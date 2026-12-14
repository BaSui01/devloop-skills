# Technical Debt Runbook

Use this checklist when prioritizing cleanup or recording intentional trade-offs.

## 1. Evidence-Based Scoring
Record concrete evidence rather than style preferences:
- **Change friction**: Files repeatedly edited together or causing merge conflicts.
- **Defect recurrence**: Repeated bugs traced to the same fragile module or missing check.
- **Blast radius**: Number of callers/tests affected (`devloop-skills impact <path>`).

## 2. Scoped Intervention
- Define the smallest safe slice that reduces recurring cost, plus a follow-up metric (e.g., test runtime, lint rule, eliminated duplication).
- Do not bundle unrelated cleanup into a bug fix or urgent feature patch.

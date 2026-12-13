---
name: code-review
description: Use when reviewing a patch for correctness, regressions or missing verification. Keep review-only requests read-only.
---

# Code Review

1. Identify the intended base and compare the full change including untracked deliverables when relevant. Separate pre-existing problems from regressions introduced by this patch.

2. Follow changed behavior from reachable callers through side effects and failure handling. Check defaults, compatibility, cancellation, retries, authorization and stale state where the diff creates exposure.

3. For each candidate finding construct a concrete input and trace the before and after outcomes. Check tests and upstream guards that might invalidate the finding. Use isolated reproduction when available.

4. Lead with defects ordered by impact and likelihood. Cite the smallest useful changed location, trigger, observed consequence and repair direction. Label unresolved assumptions and untested paths separately. State explicitly when there are no supported findings.

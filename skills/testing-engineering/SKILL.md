---
name: testing-engineering
description: Use when designing test coverage, diagnosing ineffective tests or selecting a regression suite.
---

# Testing Engineering

1. Start with `devloop-skills test-plan` and verify suggested checks against the repository scripts. Map the changed behavior to observable success, denial, boundary and recovery cases.

2. Choose the smallest layer that can detect each failure. Use real storage for transaction boundaries and real rendering for layout. Stub external effects at controlled interfaces.

3. For regressions, demonstrate failure on the old behavior or an isolated counterexample. Confirm the assertion fails for the intended reason. Control clocks, random inputs and shared state.

4. Run affected tests and any broader required gates. Report skipped environments, flaky outcomes and behaviors still uncovered. Keep retry results separate from first-pass results.

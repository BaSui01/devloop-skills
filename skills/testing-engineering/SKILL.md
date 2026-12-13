---
name: testing-engineering
description: Use to select regression coverage or design tests that distinguish correct behavior from plausible failures. For model comparisons use evaluation-engineering.
---

# Testing Engineering

Use `devloop-skills test-plan` as a starting point when available. Check scripts, fixture setup and the owning module. Express the change as an input, an observable result and a plausible implementation that gets it wrong.

## Pick the cheapest test that can fail for the right reason

| Risk | Boundary | Distinguishing observation |
| --- | --- | --- |
| Time-window calculation | Pure function with fixed clock | Exactly before, at and after expiry, including zone conversion |
| Lost update | Two independent sessions on isolated storage | Both see the same revision, one commit wins, final state is correct |
| Broken serialization | Real handler with a representative client | Omitted, null and zero round-trip according to contract |
| Dialog loses focus | Browser with actual keyboard input | Focus returns to the opener after dismissal |

Build one complete case through the public interface. For a retryable save, arrange a committed write followed by a lost reply. Retry the same logical operation. Check both the response and the count of durable effects. A mock asserting two client calls cannot prove the server saved once.

## Prove sensitivity

Run against the old behavior or a deliberate isolated counterexample. Confirm a behavioral failure before accepting a green run. Isolate clocks, seeds, identities, caches and fixtures. Coordinate races at the relevant boundary instead of sleeping. Stub only dependencies outside the property being checked.

Run the targeted case, siblings and required repository checks. Keep first-run failures distinct from retries. Report command, observed outcome, skipped environments and residual risk. When the necessary environment is unavailable, state which narrower property the available test proves.

Related practice — [Matt Pocock’s TDD skill](https://github.com/mattpocock/skills/blob/main/skills/engineering/tdd/SKILL.md) on vertical slices and stable test boundaries.

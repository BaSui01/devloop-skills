---
name: refactoring
description: Use when restructuring working code while preserving behavior across callers or deployments.
---

# Refactoring

1. Record what callers observe, including response shape, ordering, error types, side effects and cancellation. Separate intentional behavior changes from the structure change.

2. Use `devloop-skills impact <path>` and inspect runtime registration, configuration and generated consumers. Establish characterization tests at the stable boundary.

3. Move a reversible slice, redirect a consumer and compare old and new outcomes on representative inputs. Avoid replaying real writes during comparison.

4. Remove the compatibility path only after the last consumer has migrated. Run the broader regression suite and describe any observable difference and rollback point.

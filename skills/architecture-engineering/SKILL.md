---
name: architecture-engineering
description: Use when defining service boundaries, changing dependency direction or planning a cross-module migration.
---

# Architecture Engineering

1. Run `devloop-skills graph`, `impact <path>` and `audit`. Verify dynamic imports, generated code, event subscriptions and runtime wiring against source before relying on graph gaps.

2. Map who owns writes, transactions and public contracts. Identify one violated invariant or measured source of coupling. Compare a local change with moving the boundary, including deployment and rollback order.

3. Define allowed dependency directions and a check for new violations. Keep a single authoritative writer through migration. Where readers deploy independently, introduce compatibility before switching callers.

4. Verify that both transitional and final configurations work. Record remaining consumers, removal conditions, and the last reversible step.

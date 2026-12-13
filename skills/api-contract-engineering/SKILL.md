---
name: api-contract-engineering
description: Use when changing a public API, event schema, SDK or generated client across components.
---

# API Contract Engineering

1. Locate the owning route or publisher, source of schema generation and real consumers. Use `devloop-skills contracts` as an index. Verify methods, authentication, error bodies, pagination and nullable fields in source.

2. Compare old and new producers with old and new consumers. Check enum exhaustiveness, unknown fields, missing values and retry semantics. For breaking changes define the rollout order and compatibility window.

3. Update the authoritative definition first. Regenerate affected artifacts with the repository's pinned toolchain and inspect the generated diff for unrelated drift.

4. Verify serialized success and rejection payloads using a real handler and representative clients. Document any consumer still relying on the old shape and its migration check.

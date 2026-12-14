# API Contract Engineering Runbook

Use this checklist whenever an HTTP endpoint, RPC method, event schema, or CLI JSON output changes.

## 1. Consumer & Compatibility Audit
- Run `devloop-skills contracts` and `devloop-skills impact <file>` to locate all producers, schemas, generated SDKs, and consumers.
- Check mixed-version pairs:
  - **New server + Old client**: Can old strict decoders tolerate added fields or new enum values?
  - **Old client + New server**: Does omitting a new field use a safe default or return an explicit versioned error?

## 2. Safe Migration Sequence
1. **Expand**: Add new optional fields / dual-write / alias alongside legacy fields.
2. **Migrate Consumers**: Update readers, mobile clients, and background workers.
3. **Contract**: Remove deprecated fields only after old consumers are retired.

## 3. Verification Matrix
- Valid request (`2xx`) matches schema types; empty arrays serialize as `[]` (never `null`).
- Malformed / missing / out-of-range inputs return `400`/`422` (never `500`).
- Regenerate OpenAPI/SDK/types using the repo's pinned generator and verify zero unintended diff noise.

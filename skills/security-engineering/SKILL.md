---
name: security-engineering
description: Use when implementing or reviewing access control, tenant isolation or sensitive data handling.
---

# Security Engineering

1. Map trusted identity, resource ownership, permitted actions and server-side enforcement. Treat caller-provided tenant identifiers as claims requiring verification.

2. Build a policy matrix covering allowed roles, absent identity, wrong owner, wrong tenant and revoked access. Check list, detail, export, cache and asynchronous consumers affected by the change.

3. Use synthetic principals and isolated fixtures to test permitted and rejected operations. Assert the expected response, absence of unauthorized mutations and absence of sensitive data in logs and error payloads.

4. Record the policy source, tested boundaries and residual gaps without retaining secrets or real user records.

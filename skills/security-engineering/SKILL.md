---
name: security-engineering
description: Use to design or review authorization, tenant isolation and sensitive data handling. Verify the intended policy with isolated synthetic fixtures and document gaps. Not for general patch review; use code-review.
---

# Security Engineering

Identify the protected operation and data, policy source, authenticated principal, resource owner, trusted scope and side effects. Mark every handoff where one component relies on another's decision. Derive permissions from the established policy. Treat caller-supplied organization or role fields as claims.

## Work through a policy change

For an export limited to current organization administrators, distinguish permission to request, execute and retrieve. Establish whether a queued request should use a snapshot or current permissions. Check the revocation rule before choosing. Use synthetic identities in isolated tests.

| Condition | Expected observation under a current-access policy |
| --- | --- |
| Eligible member with export permission | The file contains only permitted columns and rows from that organization |
| Signed out or wrong organization | The documented denial occurs with no job or file created |
| Permission revoked before execution | The worker follows the denial path before reading protected data |
| Permission revoked after generation | Retrieval rechecks access and cached content stays isolated |

For each applicable case verify the handler or service that owns the decision. Trace list counts, detail reads, caches, background jobs and download routes. A disabled button alone cannot prove enforcement. Check that the same policy covers alternate callers and retries.

## Minimize retained data

Allowlist returned fields. Keep credentials, raw exports and private identifiers out of diagnostic output. Compare success and denial telemetry using synthetic markers. Report the rule, enforcement point and verified effects. If the authoritative policy is missing, describe the unresolved behavior and avoid inventing access grants.

Read [the security checklist](references/checklist.md) when reviewing auth endpoints, tenant isolation, webhooks, or data exports, and run [the security hygiene probe](scripts/check-security-hygiene.mjs) on changed source directories.

Related practice — [Addy Osmani’s security guidance](https://github.com/addyosmani/agent-skills/blob/main/skills/security-and-hardening/SKILL.md) on identifying assets and trust boundaries.

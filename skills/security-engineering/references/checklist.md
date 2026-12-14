# Security Engineering Runbook

Use this checklist when implementing or reviewing auth, tenant isolation, webhook signatures, or sensitive data flows.

## 1. Trust Boundary & AuthZ Matrix
Test every new/modified endpoint or background job against these 4 cases with isolated synthetic fixtures:
- **Unauthenticated (`401`)**: Missing, expired, or malformed token/session.
- **Cross-Tenant / Wrong Role (`403`/`404`)**: User A reading/mutating User B's or Org B's resource ID, including list counts, exports, and download URLs.
- **Revoked Mid-Flight**: Permissions revoked between enqueueing a background job and worker execution.
- **Replay / Forgery**: Missing/invalid CSRF token, webhook HMAC signature, or reused one-time ticket.

## 2. Data Minimization & Output Hygiene
- Allowlist response fields explicitly; never serialize raw ORM models or internal error/SQL/constraint strings.
- Redact tokens, passwords, cookies, and PII from logs, telemetry, `.agents/notes/`, and handoff memos.

## 3. Tenant Isolation Counterexample (Buggy vs Fixed)
- **Buggy**: `UPDATE orders SET status = ? WHERE id = ?` trusts the caller's `orderId` without verifying ownership.
- **Fixed**: Scope the query and mutation by `WHERE id = ? AND tenant_id = ?` (using `actor.tenantId` from verified session), returning `403`/`404` when `changes === 0`.

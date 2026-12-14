# Product Understanding Runbook

Use this checklist when an ambiguous user request must be turned into clear scope and testable acceptance criteria.

## 1. Outcome & Scope Framing
- Define the **Actor**, **Trigger**, **Observable Outcome**, and **Explicit Non-Goals** in 3–5 bullet points.
- Check existing screens, APIs, and tests to avoid reinventing or breaking current workflows.

## 2. Acceptance Criteria Matrix
For every core user flow, specify:
- **Happy path**: Exact input → expected UI/API result.
- **Empty / Edge state**: Zero items, missing optional fields, boundary values.
- **Failure / Denial state**: Unauthorized user, network/validation error, recovery path.

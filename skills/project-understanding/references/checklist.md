# Project Understanding Runbook

Use this checklist when onboarding to an unfamiliar repository or module before making edits.

## 1. Fast Topology Map
- Run `devloop-skills analyze` / `devloop-skills status` (or inspect `package.json`, `go.mod`, `Makefile`, CI workflows) to find entry points, build scripts, and test commands.
- Locate existing `.agents/rules/project-guide.md`, `.agents/knowledge/`, and `.agents/notes/implemented/`.

## 2. Call-Chain Verification
- Trace from the real entry point (CLI, HTTP route, or UI screen) to the owning service and its tests.
- Confirm which modules are active vs. legacy/deprecated before choosing where to edit.

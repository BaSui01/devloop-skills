# Documentation Engineering Runbook

Use this checklist when updating READMEs, runbooks, API docs, or changelogs alongside code changes.

## 1. Drift & Example Verification
- Check every command, flag, file path, and config key in the doc against actual CLI/source code.
- Run documented example commands in a clean shell or dry-run mode; never copy unverified output.
- Verify cross-locale consistency (e.g., `README.md` vs `README.zh-CN.md`) when both exist.

## 2. Audience & Scope Discipline
- Separate user-facing setup/usage instructions from internal architecture notes (put internal decisions in `.agents/notes/`).
- Link to canonical sources instead of duplicating schemas or long tables that will drift.

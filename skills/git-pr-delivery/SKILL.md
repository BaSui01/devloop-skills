---
name: git-pr-delivery
description: Use when preparing commits, resolving branch conflicts, verifying pull-request scope, or triaging CI check failures before merging or shipping. For versioned package releases use release-engineering.
allowed-tools:
  - filesystem-read
  - grep-search
  - grep-find
  - terminal-execute
---

# Git & PR Delivery

Deliver clean, scoped, and verified changes from working tree to pull request without losing local work or bypassing checks.

## Branch & Diff Hygiene

1. **Isolate work on a branch**: Never commit experimental work directly to `main` when a feature or fix branch is expected. Inspect `git status` and `git diff --stat` before staging.
2. **Preserve unrelated changes**: Stage only files owned by the current task. Never run `git reset --hard`, `git clean -f`, `git checkout -- .`, or `git push --force` to discard failures—fix forward or use `git revert` on pushed commits.
3. **Audit before commit**: Run [the delivery hygiene probe](scripts/check-delivery.mjs) to detect unresolved merge conflict markers, leftover `console.log`/`debugger` statements in staged diffs, oversized binaries, and accidental secret patterns.
4. **Verify after the last edit**: Re-run the repository's build, lint, and test gates after the final diff adjustment, then run `code-review` before opening or updating the PR.

## CI Failure & Conflict Recovery

- When CI fails, fetch the failing job log, reproduce the failure locally in `autonomous-development` or `nodejs-typescript-engineering` scope, fix the root cause, and re-verify before pushing.
- Follow [the PR delivery checklist](references/checklist.md) for conflict resolution, commit message clarity, container/workflow changes via `ci-cd-containers`, and handoff to `release-engineering` when tagging a release.

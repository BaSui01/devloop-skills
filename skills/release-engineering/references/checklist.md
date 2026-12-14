# Release Engineering Runbook

Use this checklist before tagging, publishing, or deploying a versioned release.

## 1. Pre-Release Gate
- Confirm clean working tree (`git status`), synced version numbers (`package.json`, `plugin.json`, `.codex-plugin/plugin.json`), and updated `CHANGELOG.md`.
- Run full build, validator, and test suite (`npm run validate`, `npm run build`, `npm test`, `npm run release:check`).

## 2. Package & Rollback Verification
- Inspect packed artifact contents (`npm pack --dry-run`) to ensure no secrets, temp files, or missing `dist/` assets.
- Record exact rollback command/tag and post-release smoke check before announcing completion.

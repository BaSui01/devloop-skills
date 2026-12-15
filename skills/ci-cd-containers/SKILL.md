---
name: ci-cd-containers
description: Use when writing or hardening Dockerfiles, Compose stacks, GitHub Actions workflows, or CI build/cache pipelines. For branch hygiene or commit prep use git-pr-delivery; for versioned publishing use release-engineering.
allowed-tools:
  - filesystem-read
  - filesystem-replace_edit
  - filesystem-write
  - grep-search
  - grep-find
  - terminal-execute
---

# CI/CD & Containers

Keep container builds reproducible and non-root, lock CI workflow permissions to least privilege, and validate pipeline changes locally before pushing.

## Container & Pipeline Guardrails

- **Least-privilege workflows**: Declare explicit `permissions:` at workflow or job level (for example `contents: read`). Never combine `pull_request_target` with checking out untrusted PR head code.
- **Reproducible builds**: Pin base images (`node:22.13-alpine`, never `:latest`), install from lockfiles (`npm ci`, `uv sync --frozen`), and separate build dependencies from runtime via multi-stage builds.
- **Non-root runtime**: Create and switch to an unprivileged `USER` in production Dockerfiles, copy `.dockerignore` exclusions (`.git`, `.env`, `node_modules`), and avoid `curl | bash` in image layers.
- **Deterministic checks**: Run [the CI/Docker hygiene probe](scripts/check-ci-docker.mjs) against `.github/workflows` and `Dockerfile*` before finalizing pipeline changes.

Read [pipeline and container patterns](references/pipeline-and-docker.md) for multi-stage caching and GitHub Actions security boundaries. Hand off branch/PR checks to `git-pr-delivery` and release tagging to `release-engineering`.

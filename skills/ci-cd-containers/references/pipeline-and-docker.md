# CI/CD & Container Patterns

## 1. GitHub Actions Security Checklist

- Always set top-level `permissions: { contents: read }` and grant elevated scopes only on the narrowest job that needs them.
- On `pull_request_target`, never check out `${{ github.event.pull_request.head.sha }}` before running build scripts or tests that read repository code.
- Pin third-party Actions or verify trust scope; pass `${{ github.event.issue.title }}` or branch names through `env:` variables rather than interpolating directly inside `run:` shell commands.

## 2. Production Dockerfile Checklist

- Use multi-stage builds: compile in a `builder` stage, copy only runtime artifacts (`dist/`, lockfile prod deps) into a slim runtime image.
- Exclude `.git`, `.env*`, and local caches in `.dockerignore`.
- Set a non-root `USER` before `CMD`/`ENTRYPOINT`.

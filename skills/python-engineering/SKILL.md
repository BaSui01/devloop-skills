---
name: python-engineering
description: Use when implementing or debugging Python services, FastAPI/async handlers, Pydantic boundaries, pytest suites, or uv/venv packaging. For Go or Spring Boot use backend-engineering.
allowed-tools:
  - filesystem-read
  - filesystem-replace_edit
  - filesystem-write
  - grep-search
  - grep-find
  - lsp-diagnostics
  - terminal-execute
---

# Python Engineering

Keep environment resolution explicit, validate untrusted boundaries with Pydantic or typed schemas, separate blocking I/O from async event loops, and never swallow exceptions silently.

## Runtime & Correctness Rules

- **Environment & packaging**: Check `pyproject.toml`, `uv.lock`, or active virtualenv before running checks (`uv run pytest` or `.venv/bin/python -m pytest`). Never assume global `python` matches project dependencies.
- **Async boundary hygiene**: Never call blocking network or disk I/O (`requests`, `time.sleep`, sync SQL drivers) inside `async def` handlers—use async clients or offload explicitly.
- **Input & subprocess safety**: Validate external payloads at the edge with Pydantic/dataclasses. Use `subprocess.run([...], shell=False, check=True, timeout=...)`, never `shell=True` with interpolated input or `os.system`.
- **Error & state safety**: Avoid mutable default arguments (`def fn(items=[]):`) and bare `except:` or `except Exception: pass` blocks.

## Deterministic Probe & References

- Run [the Python static probe](scripts/probe-python.mjs) on changed directories to flag `shell=True`, `os.system`, bare/swallowed `except`, and mutable default arguments.
- Read [Python patterns and counterexamples](references/python-patterns.md) for async, Pydantic, and `pytest` isolation examples.

Verify typing and tests (`mypy` / `pyright` and `pytest`) via `testing-engineering` before completion. Route SQL migrations to `database-engineering`, containerization to `ci-cd-containers`, and failures to `diagnosing-bugs`.

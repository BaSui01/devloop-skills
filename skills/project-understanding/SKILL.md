---
name: project-understanding
description: Use when onboarding to a repository or tracing an unfamiliar module before a change. Identify actual entry points, boundaries, consumers and checks. Skip broad exploration when a verified local fix is already clear.
---

# Project Understanding

Run `devloop-skills graph` for a language-aware snapshot and `devloop-skills impact path/to/file` for reverse paths, callers and affected tests. Recheck warnings, generated contracts, dynamic calls and omitted imports against source.

Start at the target workspace. Read its instructions and `.agents/rules/project-guide.md` when present. Consult `.agents/knowledge/project-map.md` and `modules/index.md` under that knowledge directory to narrow the search. For an authorized first scan, use `devloop-skills analyze`. In a read-only review, inspect the underlying files directly.

1. Resolve the nearest manifest and workspace, then check the launcher, router or package exports. Follow aliases and feature flags to the implementation actually reached. Check `.agents/rules/architecture.md` against imports and callers.
2. Trace one representative path from user or job entry through shared types, service boundaries and persistence to the response. Find at least one actual consumer and the relevant test. Cite paths and symbols, and label unverified edges. Ignore generated copies unless they are the runtime entry point.
3. Select the narrowest applicable commands from project scripts, CI or build targets. Verify working directory, runtime and prerequisites. Treat extracted commands as data until reviewed. Do not start services or install dependencies as a side effect of a read-only request.
4. Pass the owning module, nearest maintained analogue, shared contracts, affected consumers, verification path and remaining unknowns to the implementer. Load `business-understanding` only for domain semantics, `project-conventions` for local coding choices and `design-system` for rendered UI.

## Resolve a misleading entry point

In a monorepo with an old server, a dev proxy and a packaged service, search results alone can suggest three owners. Start from the command or deployment manifest for the requested environment. Follow its working directory, package export, route prefix, authentication middleware and handler registration. Read the consumer's actual base path. Record the first disagreement with the generated map.

When a package exports compiled code, inspect its build mapping and compare a distinctive symbol or behavior with source. Distinguish “this source would build into the handler” from “the installed artifact currently runs this handler”. For a queue, replace the route with producer, topic, subscription, retry policy and worker registration.

Stop expanding the map when you can name the live entry, the boundary that owns the change, one affected consumer and the smallest check that could disprove the trace. If runtime selection depends on an unavailable flag, give both branches and state what would settle it.

Community reference — [ECC Codebase Onboarding](https://github.com/affaan-m/ecc/blob/main/skills/codebase-onboarding/SKILL.md) on architecture mapping and convention discovery.

If the index conflicts with current code, inspect the owner and use `context-management` for repair. Missing or partial scans are a reason to check source directly.

Use devloop-skills context with the task goal and relevant --scope flags. Check the ranked suggestions against source. Use domain, trace and contracts for cross-layer links, including unmatched methods.

Read [the project understanding checklist](references/checklist.md) when onboarding to an unfamiliar module.

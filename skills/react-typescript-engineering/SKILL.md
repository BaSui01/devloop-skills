---
name: react-typescript-engineering
description: Use for React and TypeScript data loading, component APIs, state bugs, render costs or frontend bundle work. Check the installed runtime and typed client. Skip CSS-only and backend-only changes.
allowed-tools:
  - filesystem-read
  - filesystem-replace_edit
  - filesystem-write
  - grep-search
  - grep-find
  - lsp-diagnostics
  - terminal-execute
---

# React & TypeScript Engineering

Inspect the owning workspace, React version, renderer, route loader, typed client and test scripts. Distinguish a browser-only Vite app from a framework with server rendering or server components. Preserve review-only scope.

## Trace a render before changing it

1. Follow one request from route params through validation, cache, render and mutation. Narrow external JSON, storage and event data from `unknown` at the boundary. Reuse DTOs from the client. Do not suppress a broken contract with `any` or a cast.
2. For slowness, start with the request timeline and production chunks. For wrong content, trace the state owner, identity and last write. Read [request dependencies and stale results](references/data-and-rendering.md) for parallel loads, cancellation, account switches, IME input or delayed chunks.
3. Keep server data with the existing loader/cache. Keep the editable draft with its owner. Derive filter results during render. Use effects for external subscriptions with matching cleanup. Commit a user mutation in its event or action handler.
4. For incompatible modes, shared state, unnecessary renders or version changes, read [component boundaries](references/component-boundaries.md). Use the nearest shared owner and the existing component library.

## Demonstrate the result

- For a request change, force a slow first response and a fast second one. Check loading, rejected and empty paths as well as success. Preserve unsaved edits on recoverable errors.
- For performance, compare equivalent builds, payloads, first useful render and interaction cost. A smaller initial bundle can still make the first edit slower.
- Run [the React static probe](scripts/probe-react.mjs) on changed UI directories to flag unsanitized `dangerouslySetInnerHTML`, suppressed `exhaustive-deps`, array index keys, and explicit `any` casts.
- Run the owning package's type check, affected tests, production build and locale check where configured. Include workspace consumers of changed exports. Identify what ran and any unverified browser or server path.

Route web platform APIs to `modern-web-guidance` and rendered UI checks to `ui-verification` / `browser-devtools-debugging`.

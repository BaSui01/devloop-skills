---
name: react-typescript-engineering
description: Use when writing, reviewing, or refactoring React 19, TypeScript, Vite, or pnpm monorepo frontend code to enforce strict type safety, eliminate request waterfalls, optimize bundle splitting, and maintain clean component composition.
enable: true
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

Goal: write predictable, strictly typed, high-performance React 19 + TypeScript + Vite applications without over-abstraction or runtime surprises.

Use `project-conventions` for the existing client and state patterns. For a new view, apply `design-system` before selecting components and `ui-verification` after rendering.

## 1. Strict TypeScript Boundaries

- Never introduce `any` or suppress errors with `@ts-ignore` / `as any` to silence the compiler. Narrow `unknown` at API, storage, and event boundaries.
- Keep API request/response DTOs in a shared contract module or single typed client; derive view props from domain types rather than duplicating interfaces.
- Discriminated unions over boolean flag proliferation: model mutually exclusive states (`idle | loading | error | ready`) explicitly.

## 2. Eliminate Waterfalls & Manage Server State

- Start independent async fetches in parallel (`Promise.all` or parallel queries) instead of sequential `await` chains.
- Keep server state in query/cache hooks (e.g., TanStack Query) with explicit `queryKey` and invalidation rather than mirroring server data into redundant `useEffect` + `useState`.
- Pass `AbortSignal` into async loaders/fetches and handle cancellation cleanly on unmount or parameter change.
- Debounce search inputs with IME composition awareness (`isComposing` / `compositionstart` / `compositionend`) so CJK input is never prematurely submitted.

## 3. Component Composition & Re-renders

- Prefer composition (`children`, slot props, compound components) over mega-components with 10+ boolean props.
- Derive computed values during render (`useMemo` only for genuinely expensive transforms or referential stability passed to memoized children).
- Keep `useEffect` strictly for external system synchronization (DOM listeners, timers, WebSocket/SSE), never for deriving state from props.
- Preserve unsaved user form drafts on recoverable API errors; surface actionable error states instead of swallowing exceptions.

## 4. Vite, Bundle & Monorepo Hygiene

- Lazy-load heavy routes, charts, 3D stages, and rich-text editors (`React.lazy` + `Suspense`) so initial route chunks stay lean.
- Import specific icons/utilities (`lucide-react`, `@workspace/ui`) cleanly to preserve tree-shaking; avoid barrel-file re-export cycles across workspace packages.
- Keep shared UI tokens, i18n keys, and primitives in workspace packages rather than duplicating per sub-app.

## 5. Verification Gate

- Run `tsc -b` (or `tsc --noEmit`) and production `vite build` for all affected apps after edits.
- If the project enforces i18n key parity across locales, run the locale check before concluding.

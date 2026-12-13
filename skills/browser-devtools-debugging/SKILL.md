---
name: browser-devtools-debugging
description: Use when debugging live web applications, React component trees, console/network failures, authentication cookies, LCP performance, or memory leaks using Chrome DevTools MCP, React DevTools, or Playwright.
enable: true
allowed-tools:
  - browser-create
  - browser-navigate
  - browser-evaluate
  - browser-screenshot
  - browser-devtools
  - terminal-execute
  - filesystem-read
---

# Browser & React DevTools Debugging

Goal: diagnose live runtime issues in real browsers with concrete network, console, React state, and performance trace evidence rather than guessing from source code alone.

## Native Tooling by Agent

- **Antigravity**: `chrome-devtools` MCP (`list_pages`, `new_page`, `navigate_page`, `take_snapshot`, `take_screenshot`, `list_console_messages`, `list_network_requests`, `get_network_request`, `get_css_styles`, `evaluate_script`, `performance_start_trace`, `performance_stop_trace`).
- **Snow App**: inspect available browser-tab, browser-page, browser-interact, browser-inspect and browser-devtools actions.
- **Snow CLI**: `browser-create`, `browser-navigate`, `browser-evaluate`, `browser-screenshot`, `browser-devtools` (`console`, `network`, `trace`).
- **Codex**: Chrome DevTools MCP tools, Playwright (`npx playwright`), or `agent-react-devtools` CLI when installed.

## 1. Console & Network Triage

- Always reproduce the failing user flow in the live app first, then inspect:
  - **Console**: uncaught exceptions, React hydration/key warnings, failed dynamic imports, CORS/CSP blocks.
  - **Network**: non-2xx responses, stalled requests, missing CSRF/Auth headers, `Set-Cookie` `SameSite`/`Secure`/`Path` mismatches, and oversized payloads.
- For SSE/WebSocket streams, verify connection upgrade status, heartbeat frames, and clean reconnect/cancel behavior.

## 2. React Component & State Inspection

- When DOM behavior diverges from expected props/state:
  - Use React DevTools (`agent-react-devtools` if available) or runtime inspection to check the active component tree, props, and hook state.
  - Verify whether stale closures, missing `key` props, or duplicate context providers are causing unexpected state resets or skipped re-renders.

## 3. Performance, LCP & Memory Leaks

- **Slow render / LCP**: record a performance trace (`performance_start_trace` -> reload/interact -> `performance_stop_trace`), separate TTFB vs resource load vs render-blocking CSS/JS vs main-thread long tasks.
- **Memory growth**: take before/after heap snapshots around repeated open/close or navigation cycles; look for detached DOM nodes, uncleaned event listeners, or unclosed observers/intervals.

## 4. Output

- State the exact URL, reproduction steps, failing network request or console error (with status/message), root cause in source code, applied fix, and post-fix live verification result.

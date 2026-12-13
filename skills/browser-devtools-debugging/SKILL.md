---
name: browser-devtools-debugging
description: Use for live browser failures, missing requests, stale React state, streaming interruptions, slow interactions, LCP or retained memory. Use ui-verification for a purely visual mismatch.
allowed-tools:
  - browser-create
  - browser-navigate
  - browser-evaluate
  - browser-screenshot
  - browser-devtools
  - terminal-execute
  - filesystem-read
---

# Browser DevTools Debugging

## Establish a clean reproduction

1. Identify the affected tab, frame, route, build, identity class and action. Keep the user's session intact. Use an isolated fixture for state-changing reproduction. If no browser can reach the page, give source findings and state the missing runtime evidence.
2. Check the available tools. For Chrome DevTools MCP, list pages and target the correct page using the installed tool schema. With Snow browser tools or Playwright, bind the corresponding tab and frame. Take a fresh accessibility snapshot for controls and a screenshot for appearance. Refresh element handles after navigation or remount.
3. Start collecting console and network evidence before the action. Reproduce once with normal cache settings. Wait for a specific UI outcome or request. Distinguish background traffic and errors present before the action.

## Find the first disagreement

- For requests, cookies, stale data or reconnects, use [the event timeline](references/runtime-triage.md). Link a single interaction to its request, response and next render.
- If the response is correct but the view is stale, check the active component, key, provider, cache identity and state transitions in React DevTools when available. DOM text alone cannot establish the hook state.
- For slow loads, clicks or memory growth, select the corresponding recording in the same guide. Scope large traces to the failing interval.

Replay the same path after an authorized fix. For diagnosis only, stop at the finding. Report the sanitized route, steps, earliest divergent observation, source location, evidence for or against the hypothesis and any missing check. Exclude cookie values, credentials and raw payloads.

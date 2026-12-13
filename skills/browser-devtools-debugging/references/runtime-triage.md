# Follow one interaction

## Match the operation to available tools

For Chrome DevTools MCP, check the installed schema first. Some versions select an active page and others accept a page ID per call.

| Need | Tool sequence |
| --- | --- |
| Reproduce a failing action | `list_pages`, select the intended page, `take_snapshot`, interact with the current element ID, then `wait_for` the expected change |
| Inspect a blocked request | `list_console_messages` and `list_network_requests` for that interval, then `get_network_request` for the matching ID |
| Explain a style discrepancy | `get_css_styles` for the winning rule where available, then `evaluate_script` for the missing runtime value |
| Locate long work | `performance_start_trace`, reproduce once, `performance_stop_trace`, inspect the relevant insight |

On Snow App inspect available tab, page, interaction and inspection actions. On Snow CLI use the available browser navigation and `browser-devtools` actions. With Playwright register console and response observers before driving the interaction. Keep the same tab and frame throughout each comparison.

## Interpret the timeline

Use the browser's request identifier to inspect a specific request. Record relative times, method, route template, status, initiator and response shape. Keep private query values and body content out of the report.

| Observation | Next discriminating check |
| --- | --- |
| No request | Confirm the correct frame, enabled control, form validity and event. Look for an earlier exception, browser block, service worker or cache hit. |
| Redirect or sign-in HTML returned as 200 | Follow the redirect chain. Compare the final content type with the client's parser. Check browser cookie inclusion reasons, origin and credential policy without exposing values. |
| Request rejected | Compare the browser's blocked reason, preflight and actual status. Distinguish a browser policy failure from a server denial. |
| Response arrives but rows revert | Order responses and cache writes by request start and finish. Delay the older read in a fixture. Check whether a later render reuses a stale key or overwrites a newer edit. |
| Stream opens then stalls | For SSE inspect event-stream type, incremental delivery and resume cursor. For WebSocket inspect handshake and frames. Close the view and verify cleanup, then reconnect once and check for duplicate events. |

## Choose a recording

- **Slow initial content** — record a navigation trace and identify the actual LCP element. Divide time into server response, resource discovery delay, transfer and render delay. For text, inspect font blocking and main-thread work. Avoid preload recommendations until the late resource is identified.
- **Slow click** — record the interaction separately. Separate time waiting for the handler, running it and presenting the next frame. Compare animation, layout and script work on the same timeline. One local trace cannot establish field INP.
- **Suspected leak** — warm the page, repeat an identical open/close cycle, wait for cleanup and compare retained objects across equal batches under comparable collection conditions. Inspect retaining paths. Console references and intended caches can keep objects alive. A single heap spike is inconclusive.

Use the tool's snapshot for current controls, filter long request lists and inspect individual IDs. See [Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp/blob/main/skills/chrome-devtools/SKILL.md) for page targeting, snapshots and trace workflows.

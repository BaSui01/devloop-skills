# Compare two candidate patterns

Consider a new returns list. The old archive screen looks closer in a screenshot, but it uses a retired table. The current orders screen uses the same filter and selection model. Open both routes with equivalent data, check actual imports, then use orders for interaction and the brief for differences.

| Region | Trace to source | Check on the target |
| --- | --- | --- |
| Header | Page shell and action slot | Title wraps before the primary action disappears. An unavailable action follows the module's permission convention. |
| Filters | Filter group, spacing token, breakpoint | Narrow layout exposes active filters and reset. Closing the filter sheet restores focus to its trigger. |
| Rows | Table density, semantic status variant | A long identifier stays accessible. Pending, failed and completed statuses have distinct labels in both themes. |
| No rows | Query result and active filters | Explain how to add the first record or clear the current filters. A failed request offers retry and preserves the filters. |

## Resolve a token collision

1. Inspect the computed property and the rule that won. Trace the variable through component alias, semantic role and theme. Check inherited values on an overlay mounted outside the route subtree.
2. If muted text and disabled controls resolve to the same gray in light mode, switch themes and states. Pick the role that matches the interaction. A copied hex value cannot capture that contract.
3. If a shared variant is missing, compare its consumers and document where a change propagates. Keep a one-off placement constraint on the caller. Propose a shared variant when the interaction itself repeats.

Write a short handoff. For example, “Reuse the active orders list and its compact toolbar. Returns adds a reason column. At 390 px keep the reason reachable inside table scroll and the page header fixed to the viewport width. On failed retry preserve filters.” Include actual import paths and token names from the project.

Community references — [Extract Design System](https://skills.sh/arvindrk/extract-design-system/extract-design-system) for inspecting computed primitives, [Anthropic Frontend Design](https://skills.sh/anthropics/skills/frontend-design) for content-led hierarchy, and [Vercel Web Interface Guidelines](https://github.com/vercel-labs/web-interface-guidelines/blob/434b7f91364665f2f733b310ec54809bf8f37937/command.md) for interaction states.

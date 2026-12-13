# Platform decisions

| User intent | Start with | Verify before shipping |
| --- | --- | --- |
| Block the page until a decision | Existing accessible dialog or native dialog opened modally | An accessible title, sensible initial focus, no background interaction, cancel without a write, focus restored to an available control |
| Show a transient action panel while keeping the page active | Non-modal popover with a named trigger | Light dismissal and Escape work as intended. Add menu roles only with menu keyboard behavior. |
| Reveal persistent help inline | Details and summary | The summary is descriptive and keyboard reachable. Expanded content stays in the reading order. |
| Submit a form | Labelled native controls with names and appropriate autocomplete | Paste and password managers work. Enter submits once. A failed submit keeps values and points to field errors. |
| Offer navigation | Link with a real destination | Back, open in a new tab and copy link retain the intended URL |

## Reuse a card in a sidebar and on a wide page

A viewport breakpoint can put two columns into a narrow sidebar on a wide screen. Let a stable wrapper supply the query size. Keep a usable single column as the default.

```css
.slot { container-type: inline-size; }
.result { display: grid; gap: var(--space-3); }
.result > * { min-inline-size: 0; overflow-wrap: anywhere; }
@container (min-width: 36rem) {
  .result { grid-template-columns: minmax(0, 1fr) auto; }
}
```

Check that the wrapper gets its width from the parent. Inline-size containment can affect intrinsic sizing. Resize the slot at a fixed viewport and verify both sides of the transition. Try long translations and zoom, then disable the enhancement and repeat the primary action. For a data table, preserve header associations and contain intentional scrolling within a keyboard-accessible region.

Community references — [Google Chrome Modern Web Guidance](https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/SKILL.md) for intent-based lookup and compatibility, [Vercel Web Interface Guidelines](https://github.com/vercel-labs/web-interface-guidelines/blob/434b7f91364665f2f733b310ec54809bf8f37937/command.md) for forms and focus.
